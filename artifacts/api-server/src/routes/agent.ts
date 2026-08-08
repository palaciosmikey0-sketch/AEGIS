import { Router, type IRouter } from "express";
import { v4 as uuidv4 } from "uuid";
import { db, agentConfigTable, agentLogsTable, ordersTable, ibkrConfigTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import {
  GetAgentStatusResponse,
  StartAgentResponse,
  StopAgentResponse,
  PauseAgentResponse,
  GetAgentLogsResponse,
  SendCommandBody,
  SendCommandResponse,
  GetAgentSignalsResponse,
  GetAgentLogsQueryParams,
} from "@workspace/api-zod";
import { getAgentState, addLog, getConfiguredMarketData, generateSignal, generateSignalWithAI, addPosition, removePosition } from "../lib/agent-engine";
import { IBKRClient } from "../lib/ibkr-client";

const router: IRouter = Router();

async function ensureAgentConfig() {
  const rows = await db.select().from(agentConfigTable).where(eq(agentConfigTable.id, "singleton"));
  if (rows.length === 0) {
    await db.insert(agentConfigTable).values({ id: "singleton" }).onConflictDoNothing();
  }
}

router.get("/agent/status", async (req, res): Promise<void> => {
  await ensureAgentConfig();
  const state = await getAgentState();
  const uptime = state.startedAt ? Math.floor((Date.now() - state.startedAt.getTime()) / 1000) : null;
  res.json(GetAgentStatusResponse.parse({
    state: state.state,
    mode: state.mode,
    uptime,
    tradesCount: state.tradesCount,
    lastActivity: state.updatedAt?.toISOString() ?? null,
    errorMessage: state.errorMessage,
    activeStrategiesCount: state.activeStrategiesCount,
  }));
});

router.post("/agent/start", async (req, res): Promise<void> => {
  await ensureAgentConfig();
  // Sync agent mode from IBKR config so the dashboard badge reflects the real mode
  const ibkrRows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
  const agentMode = (ibkrRows[0]?.mode === "live" && ibkrRows[0]?.connected) ? "live" : "paper";
  await db.update(agentConfigTable)
    .set({ state: "running", mode: agentMode, startedAt: new Date(), errorMessage: null, updatedAt: new Date() })
    .where(eq(agentConfigTable.id, "singleton"));
  await addLog("info", "agent", `Agent started in ${agentMode.toUpperCase()} mode — scanning markets and executing strategies`);
  const state = await getAgentState();
  const uptime = state.startedAt ? Math.floor((Date.now() - state.startedAt.getTime()) / 1000) : null;
  res.json(StartAgentResponse.parse({ state: state.state, mode: state.mode, uptime, tradesCount: state.tradesCount, lastActivity: state.updatedAt?.toISOString() ?? null, errorMessage: null, activeStrategiesCount: state.activeStrategiesCount }));
});

router.post("/agent/stop", async (req, res): Promise<void> => {
  await ensureAgentConfig();
  await db.update(agentConfigTable)
    .set({ state: "stopped", startedAt: null, updatedAt: new Date() })
    .where(eq(agentConfigTable.id, "singleton"));
  await addLog("info", "agent", "Agent stopped by user");
  const state = await getAgentState();
  res.json(StopAgentResponse.parse({ state: state.state, mode: state.mode, uptime: null, tradesCount: state.tradesCount, lastActivity: state.updatedAt?.toISOString() ?? null, errorMessage: null, activeStrategiesCount: state.activeStrategiesCount }));
});

router.post("/agent/pause", async (req, res): Promise<void> => {
  await ensureAgentConfig();
  await db.update(agentConfigTable)
    .set({ state: "paused", updatedAt: new Date() })
    .where(eq(agentConfigTable.id, "singleton"));
  await addLog("info", "agent", "Agent paused — holding current positions");
  const state = await getAgentState();
  const uptime = state.startedAt ? Math.floor((Date.now() - state.startedAt.getTime()) / 1000) : null;
  res.json(PauseAgentResponse.parse({ state: state.state, mode: state.mode, uptime, tradesCount: state.tradesCount, lastActivity: state.updatedAt?.toISOString() ?? null, errorMessage: null, activeStrategiesCount: state.activeStrategiesCount }));
});

router.get("/agent/logs", async (req, res): Promise<void> => {
  const params = GetAgentLogsQueryParams.safeParse(req.query);
  const limit = params.success ? (params.data.limit ?? 100) : 100;
  const offset = params.success ? (params.data.offset ?? 0) : 0;

  const logs = await db.select().from(agentLogsTable)
    .orderBy(desc(agentLogsTable.timestamp))
    .limit(limit)
    .offset(offset);

  res.json(GetAgentLogsResponse.parse(logs.map(l => ({
    id: l.id,
    timestamp: l.timestamp.toISOString(),
    level: l.level,
    message: l.message,
    category: l.category,
    symbol: l.symbol,
    details: l.details,
  }))));
});

router.post("/agent/command", async (req, res): Promise<void> => {
  const parsed = SendCommandBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { text } = parsed.data;
  const cmdId = uuidv4();
  const actions: string[] = [];
  let status: "executed" | "pending" | "rejected" | "error" = "executed";
  let interpretation = "";
  let errorMessage: string | null = null;

  const lower = text.toLowerCase();

  // Helper: extract symbol from command
  function extractSymbol(pattern: RegExp): string | null {
    const m = lower.match(pattern);
    return m ? m[1].toUpperCase() : null;
  }

  try {
    // BUY — English and Spanish
    const buyMatch = lower.match(/(?:comprar?|buy)\s+(\d+(?:\.\d+)?)\s+([a-z.]+)/);
    if (buyMatch) {
      const qty = parseFloat(buyMatch[1]);
      const symbol = buyMatch[2].toUpperCase();
      const market = await getConfiguredMarketData(symbol);
      interpretation = `Comprar ${qty} acciones de ${symbol} al precio de mercado ($${market.price.toFixed(2)})`;
      const ibkrRows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
      const ibkrConfig = ibkrRows[0];
      const usesBroker = !!(
        ibkrConfig?.connected &&
        ibkrConfig.gatewayUrl &&
        (ibkrConfig.mode === "live" || ibkrConfig.gatewayUrl !== "https://localhost:5000")
      );
      if (usesBroker) {
        const client = new IBKRClient(ibkrConfig.gatewayUrl, ibkrConfig.accountId);
        const contract = await client.searchContract(symbol);
        if (!contract) throw new Error(`No se encontró el contrato de IBKR para ${symbol}`);
        const result = await client.placeOrder({ conid: contract.conid, orderType: "MKT", side: "BUY", quantity: qty, tif: "DAY", referrer: "AEGIS-Command" });
        if (result.replyId && !result.orderId) await client.confirmOrderReply(result.replyId);
        const orderId = String(result.orderId ?? uuidv4());
        await db.insert(ordersTable).values({ id: orderId, symbol, side: "buy", quantity: qty, orderType: "market", status: "pending", agentGenerated: false });
        actions.push(`Orden de COMPRA enviada a IBKR: ${qty} x ${symbol} @ mercado`);
        status = "pending";
        await addLog("trade", "command", `Comando: COMPRA ${qty} ${symbol} enviado a IBKR`, symbol, { command: text, ibkrOrderId: result.orderId });
      } else {
        actions.push(`Orden de COMPRA ejecutada en PAPER: ${qty} x ${symbol} @ $${market.price.toFixed(2)}`);
        await db.insert(ordersTable).values({ id: uuidv4(), symbol, side: "buy", quantity: qty, orderType: "market", status: "filled", filledPrice: market.price, filledQuantity: qty, filledAt: new Date(), agentGenerated: false });
        addPosition(symbol, qty, market.price);
        await addLog("trade", "command", `Comando: COMPRA PAPER ${qty} ${symbol} @ $${market.price.toFixed(2)}`, symbol, { command: text });
      }
    }
    // SELL — English and Spanish
    else if (lower.match(/(?:vender?|sell)\s+(\d+(?:\.\d+)?)\s+([a-z.]+)/)) {
      const sellMatch = lower.match(/(?:vender?|sell)\s+(\d+(?:\.\d+)?)\s+([a-z.]+)/)!;
      const qty = parseFloat(sellMatch[1]);
      const symbol = sellMatch[2].toUpperCase();
      const market = await getConfiguredMarketData(symbol);
      interpretation = `Vender ${qty} acciones de ${symbol} al precio de mercado ($${market.price.toFixed(2)})`;
      const ibkrRows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
      const ibkrConfig = ibkrRows[0];
      const usesBroker = !!(
        ibkrConfig?.connected &&
        ibkrConfig.gatewayUrl &&
        (ibkrConfig.mode === "live" || ibkrConfig.gatewayUrl !== "https://localhost:5000")
      );
      if (usesBroker) {
        const client = new IBKRClient(ibkrConfig.gatewayUrl, ibkrConfig.accountId);
        const contract = await client.searchContract(symbol);
        if (!contract) throw new Error(`No se encontró el contrato de IBKR para ${symbol}`);
        const result = await client.placeOrder({ conid: contract.conid, orderType: "MKT", side: "SELL", quantity: qty, tif: "DAY", referrer: "AEGIS-Command" });
        if (result.replyId && !result.orderId) await client.confirmOrderReply(result.replyId);
        const orderId = String(result.orderId ?? uuidv4());
        await db.insert(ordersTable).values({ id: orderId, symbol, side: "sell", quantity: qty, orderType: "market", status: "pending", agentGenerated: false });
        actions.push(`Orden de VENTA enviada a IBKR: ${qty} x ${symbol} @ mercado`);
        status = "pending";
        await addLog("trade", "command", `Comando: VENTA ${qty} ${symbol} enviado a IBKR`, symbol, { command: text, ibkrOrderId: result.orderId });
      } else {
        actions.push(`Orden de VENTA ejecutada en PAPER: ${qty} x ${symbol} @ $${market.price.toFixed(2)}`);
        await db.insert(ordersTable).values({ id: uuidv4(), symbol, side: "sell", quantity: qty, orderType: "market", status: "filled", filledPrice: market.price, filledQuantity: qty, filledAt: new Date(), agentGenerated: false });
        removePosition(symbol, qty);
        await addLog("trade", "command", `Comando: VENTA PAPER ${qty} ${symbol} @ $${market.price.toFixed(2)}`, symbol, { command: text });
      }
    }
    // START — iniciar, start, correr, activar
    else if (/iniciar|start|correr|activar|empezar/.test(lower)) {
      interpretation = "Iniciar el agente de trading";
      actions.push("Agente activado — escaneando mercados");
      await db.update(agentConfigTable).set({ state: "running", startedAt: new Date(), updatedAt: new Date() }).where(eq(agentConfigTable.id, "singleton"));
      await addLog("info", "command", `Comando: Iniciar agente`, undefined, { command: text });
    }
    // STOP — detener, parar, stop, halt
    else if (/detener|parar|stop|halt|matar/.test(lower)) {
      interpretation = "Detener el agente de trading";
      actions.push("Agente detenido");
      await db.update(agentConfigTable).set({ state: "stopped", updatedAt: new Date() }).where(eq(agentConfigTable.id, "singleton"));
      await addLog("info", "command", `Comando: Detener agente`, undefined, { command: text });
    }
    // PAUSE — pausar, pause
    else if (/pausar|pause/.test(lower)) {
      interpretation = "Pausar el agente de trading";
      actions.push("Agente en pausa — posiciones activas mantenidas");
      await db.update(agentConfigTable).set({ state: "paused", updatedAt: new Date() }).where(eq(agentConfigTable.id, "singleton"));
      await addLog("info", "command", `Comando: Pausar agente`, undefined, { command: text });
    }
    // ANALYZE — analizar, escanear, revisar, analyze, scan, check
    else if (/analizar|escanear|revisar|analyze|scan|check/.test(lower)) {
      const sym = extractSymbol(/(?:analizar|escanear|revisar|analyze|scan|check)\s+([a-z.]+)/) ?? "MERCADO";
      const market = sym !== "MERCADO" ? await getConfiguredMarketData(sym) : null;
      const signal = market ? await generateSignalWithAI(market.indicators, market.price, sym, { changePct: market.changePct, volume: market.volume }) : null;
      interpretation = `Análisis técnico de ${sym}`;
      if (market && signal) {
        actions.push(`Precio actual: $${market.price.toFixed(2)}`);
        actions.push(`RSI: ${market.indicators.rsi?.toFixed(1) ?? "N/A"} | MACD: ${market.indicators.macd?.toFixed(2) ?? "N/A"}`);
        actions.push(`Señal: ${signal.type.toUpperCase()} — ${signal.reason}`);
        actions.push(`Confianza: ${(signal.confidence * 100).toFixed(0)}%`);
      } else {
        actions.push("Análisis de mercado completo solicitado");
      }
      await addLog("signal", "command", `Análisis solicitado: ${sym}`, sym === "MERCADO" ? undefined : sym, { command: text });
    }
    else {
      interpretation = `Comando recibido: "${text}" — procesando...`;
      actions.push("Comando registrado en el log del agente");
      status = "pending";
      await addLog("info", "command", `Comando: ${text}`, undefined, { command: text });
    }
  } catch (err) {
    status = "error";
    errorMessage = err instanceof Error ? err.message : "Unknown error";
    interpretation = "Command failed to execute";
  }

  res.json(SendCommandResponse.parse({
    id: cmdId,
    command: text,
    interpretation: interpretation || `Interpreted command: "${text}"`,
    actions,
    status,
    timestamp: new Date().toISOString(),
    errorMessage,
  }));
});

router.get("/agent/signals", async (req, res): Promise<void> => {
  const symbols = ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "AMZN"];
  const signals = await Promise.all(symbols.map(async (symbol) => {
    const market = await getConfiguredMarketData(symbol);
    const sig = await generateSignalWithAI(market.indicators, market.price, symbol, { changePct: market.changePct, volume: market.volume });
    return {
      id: uuidv4(),
      symbol,
      type: sig.type,
      strength: sig.strength,
      confidence: sig.confidence,
      timestamp: new Date().toISOString(),
      price: market.price,
      indicators: market.indicators,
      reason: sig.reason,
      strategyId: null,
    };
  }));

  res.json(GetAgentSignalsResponse.parse(signals));
});

export default router;
