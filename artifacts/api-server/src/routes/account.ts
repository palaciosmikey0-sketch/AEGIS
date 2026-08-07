import { Router, type IRouter } from "express";
import { v4 as uuidv4 } from "uuid";
import { db, ordersTable, ibkrConfigTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import {
  GetAccountSummaryResponse,
  GetPositionsResponse,
  GetOrdersResponse,
  GetOrdersQueryParams,
  PlaceOrderBody,
  PlaceOrderResponse,
  CancelOrderParams,
  CancelOrderResponse,
} from "@workspace/api-zod";
import { getSimulatedPositions, getMarketDataForSymbol, addLog } from "../lib/agent-engine";
import { IBKRClient } from "../lib/ibkr-client";

const router: IRouter = Router();

/** Returns the current IBKR config (mode + client).
 *  A client is created whenever the gateway is connected — both paper and live
 *  IBKR accounts are real accounts with real (paper) balances.
 *  The "pure simulation" fallback only fires when there is no gateway connection at all.
 */
async function getIBKRConfig(): Promise<{ mode: "live" | "paper"; client: IBKRClient | null; accountId: string; gatewayConnected: boolean }> {
  const rows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
  if (!rows.length) return { mode: "paper", client: null, accountId: "", gatewayConnected: false };
  const cfg = rows[0];
  const mode = (cfg.mode ?? "paper") as "live" | "paper";
  // If gateway is connected, use real IBKR data regardless of paper/live mode
  if (cfg.connected && cfg.gatewayUrl) {
    const client = new IBKRClient(cfg.gatewayUrl, cfg.accountId);
    return { mode, client, accountId: cfg.accountId, gatewayConnected: true };
  }
  return { mode, client: null, accountId: cfg.accountId, gatewayConnected: false };
}

// ── Account summary ──────────────────────────────────────────────────────────

router.get("/account/summary", async (req, res): Promise<void> => {
  const { mode, client, accountId } = await getIBKRConfig();

  if (client) {
    try {
      const summary = await client.getAccountSummary();

      // Log all keys for diagnostics (helps detect IBKR field name differences)
      req.log.info({ summaryKeys: Object.keys(summary) }, "IBKR account summary keys");

      // Helper: look up a field by multiple possible names (case-insensitive)
      const pick = (...keys: string[]): number => {
        const parseAmount = (value: unknown): number => {
          const parsed = Number(String(value ?? "0").replace(/,/g, "").replace(/[A-Z]$/i, ""));
          return Number.isFinite(parsed) ? parsed : 0;
        };
        for (const k of keys) {
          // exact match
          if (summary[k] !== undefined) return parseAmount(summary[k].amount);
          // case-insensitive match
          const found = Object.keys(summary).find(sk => sk.toLowerCase() === k.toLowerCase());
          if (found && summary[found] !== undefined) return parseAmount(summary[found].amount);
        }
        return 0;
      };

      // IBKR Client Portal /portfolio/{acct}/summary field names
      // Main keys: netliquidation, totalcashvalue, buyingpower, unrealizedpnl, realizedpnl
      const totalValue    = pick("netliquidation", "NetLiquidation", "netliquidationvalue", "equitywithloanvalue");
      const cashBalance   = pick("totalcashvalue", "TotalCashValue", "cashbalance", "availablefunds");
      const buyingPower   = pick("buyingpower", "BuyingPower", "availablefunds");
      const unrealizedPnl = pick("unrealizedpnl", "UnrealizedPnL", "unrealizedpnlmtm");
      const realizedPnl   = pick("realizedpnl", "RealizedPnL");
      const dayPnl        = pick("daypnl", "DayPnL", "todaypnl");

      res.json(GetAccountSummaryResponse.parse({
        accountId,
        totalValue: parseFloat(totalValue.toFixed(2)),
        cashBalance: parseFloat(cashBalance.toFixed(2)),
        buyingPower: parseFloat(buyingPower.toFixed(2)),
        dayPnl: parseFloat(dayPnl.toFixed(2)),
        totalPnl: parseFloat((unrealizedPnl + realizedPnl).toFixed(2)),
        dayPnlPct: 0,
        totalPnlPct: totalValue > 0 ? parseFloat((((unrealizedPnl + realizedPnl) / totalValue) * 100).toFixed(3)) : 0,
        currency: "USD",
        connected: true,
        marginUsed: parseFloat((pick("maintenancemargin", "MaintenanceMargin") ?? 0).toFixed(2)),
      }));
      return;
    } catch (err) {
      req.log.error({ err }, "IBKR account summary fetch failed");
      await db.update(ibkrConfigTable)
        .set({ connected: false })
        .where(eq(ibkrConfigTable.id, "singleton"));
      res.status(503).json({
        error: `No se pudo leer la cuenta de IBKR. Se desconectó la sesión para evitar mostrar datos simulados: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  }

  if (mode === "live") {
    res.status(503).json({ error: "El modo LIVE está configurado pero IBKR no está conectado. No se muestran datos simulados." });
    return;
  }

  // Pure local paper simulation, only when no IBKR gateway is configured.
  const positions = getSimulatedPositions();
  const totalMarketValue = positions.reduce((sum, p) => sum + p.marketValue, 0);
  const cashBalance = 1_000_000.00;
  const totalValue = cashBalance + totalMarketValue;
  const totalPnl = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
  const dayPnl = positions.reduce((sum, p) => sum + (p.dayPnl ?? 0), 0);

  res.json(GetAccountSummaryResponse.parse({
    accountId: accountId || "DU_PAPER",
    totalValue: parseFloat(totalValue.toFixed(2)),
    cashBalance: parseFloat(cashBalance.toFixed(2)),
    buyingPower: parseFloat((cashBalance * 4).toFixed(2)),
    dayPnl: parseFloat(dayPnl.toFixed(2)),
    totalPnl: parseFloat(totalPnl.toFixed(2)),
    dayPnlPct: parseFloat(((dayPnl / (totalValue - dayPnl || 1)) * 100).toFixed(3)),
    totalPnlPct: parseFloat(((totalPnl / (totalValue - totalPnl || 1)) * 100).toFixed(3)),
    currency: "USD",
    connected: true,
    marginUsed: parseFloat((totalMarketValue * 0.3).toFixed(2)),
  }));
});

// ── Positions ────────────────────────────────────────────────────────────────

router.get("/account/positions", async (req, res): Promise<void> => {
  const { mode, client } = await getIBKRConfig();

  if (client) {
    try {
      const ibkrPositions = await client.getPositions();
      const mapped = ibkrPositions
        .filter(p => p.position !== 0)
        .map(p => ({
          id: String(p.conid),
          symbol: p.ticker ?? p.contractDesc,
          quantity: p.position,
          avgCost: parseFloat(Number(p.avgCost).toFixed(2)),
          currentPrice: parseFloat(Number(p.mktPrice).toFixed(2)),
          marketValue: parseFloat(Number(p.mktValue).toFixed(2)),
          unrealizedPnl: parseFloat(Number(p.unrealizedPnl).toFixed(2)),
          unrealizedPnlPct: p.mktValue !== 0
            ? parseFloat(((p.unrealizedPnl / (p.mktValue - p.unrealizedPnl || 1)) * 100).toFixed(3))
            : 0,
          currency: p.currency ?? "USD",
          assetType: (p.assetClass ?? "STK") as "STK",
          dayPnl: 0,
        }));
      res.json(GetPositionsResponse.parse(mapped));
      return;
    } catch (err) {
      req.log.error({ err }, "IBKR positions fetch failed");
      await db.update(ibkrConfigTable)
        .set({ connected: false })
        .where(eq(ibkrConfigTable.id, "singleton"));
      res.status(503).json({
        error: `No se pudieron leer las posiciones de IBKR. Se desconectó la sesión para evitar mostrar posiciones simuladas: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  }

  if (mode === "live") {
    res.status(503).json({ error: "El modo LIVE está configurado pero IBKR no está conectado. No se muestran posiciones simuladas." });
    return;
  }

  // Pure local paper simulation, only when no IBKR gateway is configured.
  res.json(GetPositionsResponse.parse(getSimulatedPositions()));
});

// ── Orders list ──────────────────────────────────────────────────────────────

router.get("/account/orders", async (req, res): Promise<void> => {
  const params = GetOrdersQueryParams.safeParse(req.query);
  const statusFilter = params.success ? params.data.status : "all";
  const orders = await db.select().from(ordersTable).orderBy(desc(ordersTable.timestamp)).limit(100);
  const filtered = statusFilter === "all" ? orders : orders.filter(o => o.status === statusFilter);

  res.json(GetOrdersResponse.parse(filtered.map(o => ({
    id: o.id,
    symbol: o.symbol,
    side: o.side,
    quantity: o.quantity,
    orderType: o.orderType,
    status: o.status,
    timestamp: o.timestamp.toISOString(),
    filledAt: o.filledAt?.toISOString() ?? null,
    limitPrice: o.limitPrice,
    stopPrice: o.stopPrice,
    filledPrice: o.filledPrice,
    filledQuantity: o.filledQuantity,
    agentGenerated: o.agentGenerated,
    strategyId: o.strategyId,
  }))));
});

// ── Place order ──────────────────────────────────────────────────────────────

router.post("/orders", async (req, res): Promise<void> => {
  const parsed = PlaceOrderBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { symbol, side, quantity, orderType, limitPrice, stopPrice } = parsed.data;
  const { mode, client } = await getIBKRConfig();
  const market = getMarketDataForSymbol(symbol);

  let filledPrice: number | null = null;
  let filledAt: Date | null = null;
  let status: "pending" | "filled" | "partially_filled" | "cancelled" | "rejected" = "pending";

  if (client) {
    // Send order to IBKR (paper or live account — both are real IBKR accounts)
    try {
      const contract = await client.searchContract(symbol);
      if (!contract) throw new Error(`Contract not found for symbol: ${symbol}`);

      const ibkrOrderType = orderType === "market" ? "MKT"
        : orderType === "limit" ? "LMT"
        : orderType === "stop" ? "STP"
        : "MKT";

      const result = await client.placeOrder({
        conid: contract.conid,
        orderType: ibkrOrderType,
        side: side === "buy" ? "BUY" : "SELL",
        quantity,
        price: limitPrice ?? undefined,
        auxPrice: stopPrice ?? undefined,
        tif: "DAY",
      });

      // Handle confirmation reply if IBKR requires it
      if (result.replyId && !result.orderId) {
        await client.confirmOrderReply(result.replyId);
      }

      status = "pending"; // IBKR will fill asynchronously
      await addLog("trade", "order",
        `[${mode.toUpperCase()}] ${side.toUpperCase()} ${quantity} ${symbol} @ ${orderType} — enviado a IBKR (conid: ${contract.conid})`,
        symbol, { ibkrOrderId: result.orderId, side, quantity, orderType }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      req.log.error({ err }, "IBKR order placement failed");
      await addLog("error", "order", `Error al enviar orden a IBKR [${mode}]: ${msg}`, symbol);
      res.status(502).json({ error: `IBKR order failed: ${msg}` });
      return;
    }
  } else if (mode === "live") {
    await addLog("error", "order", `Orden LIVE rechazada: IBKR no está conectado para ${symbol}`, symbol);
    res.status(503).json({ error: "Orden rechazada: el modo LIVE está configurado pero IBKR no está conectado." });
    return;
  } else {
    // No gateway connection — pure local simulation, fill market orders immediately
    if (orderType === "market") {
      filledPrice = market.price;
      filledAt = new Date();
      status = "filled";
    }
  }

  const orderId = uuidv4();
  const [order] = await db.insert(ordersTable).values({
    id: orderId,
    symbol,
    side,
    quantity,
    orderType,
    status,
    limitPrice: limitPrice ?? null,
    stopPrice: stopPrice ?? null,
    filledPrice,
    filledQuantity: filledAt ? quantity : null,
    filledAt,
    agentGenerated: false,
  }).returning();

  if (mode === "paper") {
    await addLog("trade", "order",
      `Manual ${side.toUpperCase()} ${quantity} ${symbol} @ ${orderType === "market" ? `$${market.price.toFixed(2)}` : "limit"} [PAPER]`,
      symbol, { orderId, side, quantity, orderType }
    );
  }

  res.status(201).json(PlaceOrderResponse.parse({
    id: order.id,
    symbol: order.symbol,
    side: order.side,
    quantity: order.quantity,
    orderType: order.orderType,
    status: order.status,
    timestamp: order.timestamp.toISOString(),
    filledAt: order.filledAt?.toISOString() ?? null,
    limitPrice: order.limitPrice,
    stopPrice: order.stopPrice,
    filledPrice: order.filledPrice,
    filledQuantity: order.filledQuantity,
    agentGenerated: order.agentGenerated,
    strategyId: order.strategyId,
  }));
});

// ── Cancel order ─────────────────────────────────────────────────────────────

router.post("/orders/:orderId/cancel", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.orderId) ? req.params.orderId[0] : req.params.orderId;
  const params = CancelOrderParams.safeParse({ orderId: raw });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const orders = await db.select().from(ordersTable);
  const order = orders.find(o => o.id === params.data.orderId);
  if (!order) {
    res.status(404).json({ error: "Order not found" });
    return;
  }

  const [updated] = await db.update(ordersTable)
    .set({ status: "cancelled" })
    .where(eq(ordersTable.id, params.data.orderId))
    .returning();

  res.json(CancelOrderResponse.parse({
    id: updated.id,
    symbol: updated.symbol,
    side: updated.side,
    quantity: updated.quantity,
    orderType: updated.orderType,
    status: "cancelled",
    timestamp: updated.timestamp.toISOString(),
    filledAt: updated.filledAt?.toISOString() ?? null,
    limitPrice: updated.limitPrice,
    stopPrice: updated.stopPrice,
    filledPrice: updated.filledPrice,
    filledQuantity: updated.filledQuantity,
    agentGenerated: updated.agentGenerated,
    strategyId: updated.strategyId,
  }));
});

export default router;
