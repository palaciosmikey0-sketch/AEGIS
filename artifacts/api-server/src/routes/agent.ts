import { Router, type IRouter } from "express";
import { v4 as uuidv4 } from "uuid";
import { openai } from "../lib/openai-client";
import { db, agentConfigTable, agentLogsTable, ordersTable, ibkrConfigTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";
import {
  GetAgentStatusResponse,
  StartAgentResponse,
  StopAgentResponse,
  PauseAgentResponse,
  GetAgentLogsResponse,
  GetAgentSignalsResponse,
  SendCommandBody,
  SendCommandResponse,
  GetAgentLogsQueryParams,
} from "@workspace/api-zod";
import {
  getAgentState,
  addLog,
  getConfiguredMarketData,
  generateSignalWithAI,
  startAgentLoop,
} from "../lib/agent-engine";
import { IBKRClient } from "../lib/ibkr-client";
import { prepareAITradingPlan } from "../lib/ai-trading-orchestrator";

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
  const ibkrRows = await db
    .select()
    .from(ibkrConfigTable)
    .where(eq(ibkrConfigTable.id, "singleton"));

  const agentMode =
    (ibkrRows[0]?.mode === "live" && ibkrRows[0]?.connected)
      ? "live"
      : "paper";

  await db
    .update(agentConfigTable)
    .set({
      state: "running",
      mode: agentMode,
      startedAt: new Date(),
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(agentConfigTable.id, "singleton"));

  await addLog(
    "info",
    "agent",
    `Agente IA iniciado en modo ${agentMode.toUpperCase()} — comenzando análisis autónomo`
  );

  // Start the real autonomous AI trading loop.
  // The loop itself verifies that the agent is in "running" state
  // before performing any analysis or operation.
  startAgentLoop();

  const state = await getAgentState();
  const uptime = state.startedAt
    ? Math.floor((Date.now() - state.startedAt.getTime()) / 1000)
    : null;

  res.json(
    StartAgentResponse.parse({
      state: state.state,
      mode: state.mode,
      uptime,
      tradesCount: state.tradesCount,
      lastActivity: state.updatedAt?.toISOString() ?? null,
      errorMessage: null,
      activeStrategiesCount: state.activeStrategiesCount,
    })
  );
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

  const supportedCategories = new Set([
    "agent",
    "order",
    "strategy",
    "risk",
    "ibkr",
    "command",
  ]);

  res.json(GetAgentLogsResponse.parse(logs.map(l => ({
    id: l.id,
    timestamp: l.timestamp.toISOString(),
    level: l.level,
    message: l.message,
    category: supportedCategories.has(l.category) ? l.category : "agent",
    symbol: l.symbol,
    details: l.details,
  }))));
});

router.get("/agent/signals", async (_req, res): Promise<void> => {
  const logs = await db
    .select()
    .from(agentLogsTable)
    .where(eq(agentLogsTable.level, "signal"))
    .orderBy(desc(agentLogsTable.timestamp))
    .limit(50);

  const signals = logs.flatMap((log) => {
    const details =
      log.details && typeof log.details === "object"
        ? log.details as Record<string, unknown>
        : {};
    const planDetails =
      details.plan && typeof details.plan === "object"
        ? details.plan as Record<string, unknown>
        : {};
    const planDecision =
      planDetails.decision && typeof planDetails.decision === "object"
        ? planDetails.decision as Record<string, unknown>
        : {};
    const positions = Array.isArray(details.positions)
      ? details.positions
      : Array.isArray(planDecision.positions)
        ? planDecision.positions
        : [];
    const position =
      positions[0] && typeof positions[0] === "object"
        ? positions[0] as Record<string, unknown>
        : {};
    const symbol = String(log.symbol || position.symbol || "").toUpperCase();

    const decision = String(position.side || details.decision || "").toLowerCase();
    const type =
      decision === "sell" || decision === "short"
        ? "sell"
        : decision === "buy" || decision === "long"
          ? "buy"
          : "hold";

    if (positions.length === 0) {
      return [];
    }

    return positions
      .filter((item): item is Record<string, unknown> =>
        !!item && typeof item === "object"
      )
      .map((position) => {
        const positionSymbol = String(
          position.symbol || log.symbol || ""
        ).toUpperCase();

        const positionDecision = String(
          position.side || details.decision || ""
        ).toLowerCase();

        const positionType =
          positionDecision === "sell" || positionDecision === "short"
            ? "sell"
            : positionDecision === "buy" || positionDecision === "long"
              ? "buy"
              : "hold";

        const source =
          position.indicators && typeof position.indicators === "object"
            ? position.indicators as Record<string, unknown>
            : details.indicators && typeof details.indicators === "object"
              ? details.indicators as Record<string, unknown>
              : {};

        return {
          id: log.id,
          symbol: positionSymbol || null,
          type: positionType,
          strength: Number(position.strength || 0),
          confidence: Number(position.confidence || 0),
          timestamp: log.timestamp.toISOString(),
          price: Number(position.entryPrice || position.price || 0),
          indicators: {
            rsi: source.rsi ?? null,
            macd: source.macd ?? null,
            macdSignal: source.macdSignal ?? null,
            macdHistogram: source.macdHistogram ?? null,
            ema20: source.ema20 ?? null,
            ema50: source.ema50 ?? null,
            sma200: source.sma200 ?? null,
            bollingerUpper: source.bollingerUpper ?? null,
            bollingerMiddle: source.bollingerMiddle ?? null,
            bollingerLower: source.bollingerLower ?? null,
            atr: source.atr ?? null,
            volume: source.volume ?? null,
          },
          reason: log.message,
          strategyId: typeof position.strategyId === "string"
            ? position.strategyId
            : null,
        };
      });
  });

  res.json(GetAgentSignalsResponse.parse(signals));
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
        let ibkrOrderId = result.orderId;
        if (result.replyId && !ibkrOrderId) {
          const confirmed = await client.confirmOrderReply(result.replyId);
          ibkrOrderId = confirmed.orderId;
        }
        if (!ibkrOrderId) {
          throw new Error("IBKR no devolvió un orderId después de enviar/confirmar la orden.");
        }
        const orderId = String(ibkrOrderId);
        await db.insert(ordersTable).values({ id: orderId, symbol, side: "buy", quantity: qty, orderType: "market", status: "pending", agentGenerated: false });
        actions.push(`Orden de COMPRA enviada a IBKR: ${qty} x ${symbol} @ mercado`);
        status = "pending";
        await addLog("trade", "command", `Comando: COMPRA ${qty} ${symbol} enviado a IBKR`, symbol, { command: text, ibkrOrderId });
      } else {
        throw new Error("IBKR no está conectado/autenticado. No se ejecutan órdenes simuladas.");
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
        let ibkrOrderId = result.orderId;
        if (result.replyId && !ibkrOrderId) {
          const confirmed = await client.confirmOrderReply(result.replyId);
          ibkrOrderId = confirmed.orderId;
        }
        if (!ibkrOrderId) {
          throw new Error("IBKR no devolvió un orderId después de enviar/confirmar la orden.");
        }
        const orderId = String(ibkrOrderId);
        await db.insert(ordersTable).values({ id: orderId, symbol, side: "sell", quantity: qty, orderType: "market", status: "pending", agentGenerated: false });
        actions.push(`Orden de VENTA enviada a IBKR: ${qty} x ${symbol} @ mercado`);
        status = "pending";
        await addLog("trade", "command", `Comando: VENTA ${qty} ${symbol} enviado a IBKR`, symbol, { command: text, ibkrOrderId });
      } else {
        throw new Error("IBKR no está conectado/autenticado. No se ejecutan órdenes simuladas.");
      }
    }
    // AI FULL PLAN — el panel ya no se limita a comandos regex; puede pedir al
    // agente que reconstruya riesgo + estrategia + investigación + veredicto.
    else if (/(plan|estrategia|oportunidad|mercado completo|preparar|prepara|mejor operación|mejor oportunidad)/.test(lower)) {
      interpretation = "Ejecutar análisis autónomo completo de los agentes IA";
      actions.push("Consultando capital y poder de compra actuales de IBKR");
      const plan = await prepareAITradingPlan();
      actions.push(`Gestión de riesgo: $${plan.risk.capitalUsd.toFixed(2)} | SL ${plan.risk.stopLossPct}% | TP ${plan.risk.takeProfitPct}%`);
      const positions = plan.decision.positions;

      actions.push(
        `Veredicto IA: ${plan.decision.decision} | posiciones seleccionadas: ${positions.length}`,
      );

      for (const position of positions) {
        actions.push(
          `${position.symbol} ${position.side} | estrategia ${position.strategyName} | probabilidad ${position.probability.toFixed(1)}%`,
        );
      }

      actions.push(plan.decision.reasoning);

      const symbols = positions.map(position => position.symbol);

      await addLog(
        "signal",
        "command",
        `Plan autónomo solicitado: ${plan.decision.decision} | ${symbols.join(", ") || "sin posiciones"}`,
        positions.length === 1 ? positions[0].symbol : undefined,
        { plan },
      );
    }
    // START — iniciar, start, correr, activar
      else if (/iniciar|start|correr|activar|empezar/.test(lower)) {
        interpretation = "Iniciar el agente autónomo de trading";

        await db
          .update(agentConfigTable)
          .set({
            state: "running",
            startedAt: new Date(),
            updatedAt: new Date(),
            errorMessage: null,
          })
          .where(eq(agentConfigTable.id, "singleton"));

        startAgentLoop();

        actions.push(
          "Agente IA activado — iniciando análisis autónomo de capital, riesgo, mercado, estrategia y órdenes"
        );

        await addLog(
          "info",
          "command",
          "Agente IA iniciado desde el panel de comandos",
          undefined,
          { command: text }
        );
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
      interpretation = "Consultando al agente IA...";

      const response = await openai.responses.create({
        model: "gpt-5.5",
        instructions: `
    Eres el agente IA de una plataforma de trading.

    Tu función en esta etapa es conversar con el usuario y comprender sus
    solicitudes relacionadas con el mercado, análisis, estrategias y trading.

    IMPORTANTE:
    - No inventes precios, posiciones, saldos ni datos de mercado.
    - Todavía no tienes autorización para ejecutar una operación desde este bloque.
    - Si el usuario solicita una operación, explica que primero debe pasar por
      el sistema de análisis, riesgo y aprobación.
    - Responde en español salvo que el usuario escriba en otro idioma.
    - Sé claro y conciso.
    `,
        input: text,
      });

      const aiText = response.output_text?.trim();

      if (!aiText) {
        throw new Error("El agente IA no devolvió una respuesta.");
      }

      actions.push(aiText);
      status = "executed";

      await addLog(
        "info",
        "command",
        `Agente IA respondió al comando: ${text}`,
        undefined,
        {
          command: text,
          aiResponse: aiText,
          openaiResponseId: response.id,
        },
      );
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


export default router;
