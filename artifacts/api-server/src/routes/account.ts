import { Router, type IRouter } from "express";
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
import { addLog } from "../lib/agent-engine";
import { IBKRClient } from "../lib/ibkr-client";

const router: IRouter = Router();

/** Returns the current IBKR configuration and connected client.
 *  Paper and live accounts both use the real IBKR Gateway.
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

  // Never fabricate account balances.
  // Paper and live accounts must both come from the real IBKR Gateway.
  res.status(503).json({
    error: "IBKR no está conectado/autenticado. No se muestran datos simulados."
  });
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

  // Never fabricate positions. Paper and live accounts must come directly from IBKR.
  res.status(503).json({
    error: "IBKR no está conectado/autenticado. No se muestran posiciones simuladas."
  });
});

// ── Orders list ──────────────────────────────────────────────────────────────

router.get("/account/orders", async (req, res): Promise<void> => {
  const params = GetOrdersQueryParams.safeParse(req.query);
  const statusFilter = params.success ? params.data.status : "all";

  const { mode, client } = await getIBKRConfig();

  // IBKR is the source of truth for real order status.
  if (client) {
    try {
      const ibkrOrders = await client.getOrders();

      const mapped = ibkrOrders.map(o => {
        const rawStatus = String(o.status ?? "").toLowerCase();

        let status: "pending" | "filled" | "partially_filled" | "cancelled" | "rejected" = "pending";

        if (rawStatus.includes("filled") && !rawStatus.includes("partial")) {
          status = "filled";
        } else if (rawStatus.includes("partial")) {
          status = "partially_filled";
        } else if (rawStatus.includes("cancel")) {
          status = "cancelled";
        } else if (rawStatus.includes("reject")) {
          status = "rejected";
        }

        return {
          id: String(o.orderId),
          symbol: o.ticker,
          side: o.side === "SELL" ? "sell" : "buy",
          quantity: Number(o.filledQuantity + o.remainingQuantity),
          orderType: String(o.orderType).toLowerCase() as "market" | "limit" | "stop",
          status,
          timestamp: o.lastExecutionTime
            ? new Date(o.lastExecutionTime).toISOString()
            : new Date().toISOString(),
          filledAt: o.lastExecutionTime
            ? new Date(o.lastExecutionTime).toISOString()
            : null,
          limitPrice: o.orderType === "LMT" ? (o.price ?? null) : null,
          stopPrice: o.orderType === "STP" ? (o.price ?? null) : null,
          filledPrice: o.avgPrice ?? null,
          filledQuantity: o.filledQuantity ?? null,
          agentGenerated: false,
          strategyId: null,
        };
      });

      const filtered = statusFilter === "all"
        ? mapped
        : mapped.filter(o => o.status === statusFilter);

      res.json(GetOrdersResponse.parse(filtered));
      return;
    } catch (err) {
      req.log.error({ err }, "IBKR orders fetch failed");

      await db.update(ibkrConfigTable)
        .set({ connected: false })
        .where(eq(ibkrConfigTable.id, "singleton"));

      res.status(503).json({
        error: `No se pudieron leer las órdenes reales de IBKR. Se desconectó la sesión para evitar mostrar datos locales: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      return;
    }
  }

  if (mode === "live") {
    res.status(503).json({
      error: "El modo LIVE está configurado pero IBKR no está conectado. No se muestran órdenes simuladas."
    });
    return;
  }

  res.status(503).json({
    error: "IBKR no está conectado/autenticado. No se muestran órdenes simuladas."
  });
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
  let market;
  try {
    const { getConfiguredMarketData } = await import("../lib/agent-engine");
    market = await getConfiguredMarketData(symbol);
  } catch (err) {
    res.status(503).json({
      error: `No se pudieron obtener datos de mercado desde IBKR: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
    return;
  }

  let filledPrice: number | null = null;
  let filledAt: Date | null = null;
  let status: "pending" | "filled" | "partially_filled" | "cancelled" | "rejected" = "pending";

  // IMPORTANT:
  // This MUST be the real orderId assigned by IBKR.
  // Never generate a local/fake order ID.
  let ibkrOrderId: number | null = null;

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

      // IBKR can require a confirmation before assigning the final orderId.
      if (result.replyId) {
        const confirmed = await client.confirmOrderReply(result.replyId);

        if (confirmed.orderId !== undefined && confirmed.orderId !== null) {
          ibkrOrderId = Number(confirmed.orderId);
        }
      } else if (result.orderId !== undefined && result.orderId !== null) {
        ibkrOrderId = Number(result.orderId);
      }

      // NEVER create a local ID when IBKR did not return one.
      if (!Number.isFinite(ibkrOrderId)) {
        throw new Error(
          `IBKR aceptó/procesó la solicitud pero no devolvió un orderId real. ` +
          `Respuesta inicial: ${JSON.stringify(result)}`
        );
      }

      status = "pending";

      await addLog(
        "trade",
        "order",
        `[${mode.toUpperCase()}] ${side.toUpperCase()} ${quantity} ${symbol} @ ${orderType} — ` +
          `orden REAL enviada a IBKR. orderId=${ibkrOrderId} conid=${contract.conid}`,
        symbol,
        {
          ibkrOrderId,
          conid: contract.conid,
          side,
          quantity,
          orderType,
          source: "IBKR",
        }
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
    // Nunca ejecutar órdenes localmente.
    // Paper y Live deben pasar siempre por IBKR.
    await addLog(
      "error",
      "order",
      `Orden rechazada: IBKR no está conectado para ${symbol}`,
      symbol
    );
    res.status(503).json({
      error: "Orden rechazada: IBKR no está conectado."
    });
    return;
  }

  // The database ID is the REAL IBKR orderId.
  // This local table mirrors IBKR; it does not invent orders.
  if (ibkrOrderId === null) {
    res.status(502).json({
      error: "IBKR no devolvió un orderId real. La orden no se registra localmente."
    });
    return;
  }

  const orderId = String(ibkrOrderId);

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
  const raw = Array.isArray(req.params.orderId)
    ? req.params.orderId[0]
    : req.params.orderId;

  const params = CancelOrderParams.safeParse({ orderId: raw });

  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const orderId = params.data.orderId;

  // The orderId MUST be the real IBKR orderId stored previously.
  const orders = await db.select().from(ordersTable);
  const order = orders.find(o => o.id === orderId);

  if (!order) {
    res.status(404).json({
      error: "Order not found. No local order exists with this IBKR orderId."
    });
    return;
  }

  const { mode, client } = await getIBKRConfig();

  // Never mark the local order as cancelled unless IBKR
  // actually receives the cancellation request.
  if (!client) {
    await addLog(
      "error",
      "order",
      `Cancelación rechazada: IBKR no está conectado para orderId=${orderId}`,
      order.symbol
    );

    res.status(503).json({
      error: "No se puede cancelar la orden: IBKR no está conectado."
    });
    return;
  }

  const numericOrderId = Number(orderId);

  if (!Number.isSafeInteger(numericOrderId) || numericOrderId <= 0) {
    res.status(400).json({
      error: `El orderId almacenado no es un orderId válido de IBKR: ${orderId}`
    });
    return;
  }

  try {
    // Cancel the REAL order in IBKR first.
    const cancelled = await client.cancelOrder(numericOrderId);

    if (!cancelled) {
      throw new Error(
        `IBKR no confirmó la cancelación del orderId=${numericOrderId}`
      );
    }

    // Only after IBKR accepts the cancellation do we mirror it locally.
    const [updated] = await db.update(ordersTable)
      .set({ status: "cancelled" })
      .where(eq(ordersTable.id, orderId))
      .returning();

    if (!updated) {
      throw new Error(
        `La orden fue cancelada en IBKR, pero no se pudo actualizar el espejo local. orderId=${orderId}`
      );
    }

    await addLog(
      "trade",
      "order",
      `[${mode.toUpperCase()}] Orden REAL cancelada en IBKR. orderId=${numericOrderId}`,
      updated.symbol,
      {
        ibkrOrderId: numericOrderId,
        source: "IBKR",
        action: "cancel",
      }
    );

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
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    req.log.error(
      { err, orderId: numericOrderId },
      "IBKR order cancellation failed"
    );

    await addLog(
      "error",
      "order",
      `Error cancelando orden REAL en IBKR [${mode}] orderId=${numericOrderId}: ${msg}`,
      order.symbol
    );

    res.status(502).json({
      error: `IBKR cancellation failed: ${msg}`
    });
  }
});

export default router;
