import { Router, type IRouter } from "express";
import { db, ordersTable } from "@workspace/db";
import { desc } from "drizzle-orm";
import {
  GetPerformanceQueryParams,
  GetPerformanceResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/performance", async (req, res): Promise<void> => {
  const params = GetPerformanceQueryParams.safeParse(req.query);
  const period = params.success ? (params.data.period ?? "1m") : "1m";

  const periodDays: Record<string, number> = {
    "1d": 1,
    "1w": 7,
    "1m": 30,
    "3m": 90,
    "1y": 365,
    "all": 3650,
  };

  const days = periodDays[period] ?? 30;
  const since = new Date(Date.now() - days * 86400000);

  /*
   * IMPORTANTE:
   * Este endpoint ya NO genera P&L ficticio.
   *
   * El rendimiento se calcula exclusivamente a partir de órdenes
   * almacenadas por el sistema.
   *
   * Si todavía no existen operaciones reales ejecutadas por IBKR,
   * el resultado será 0 / vacío.
   */

  const orders = await db
    .select()
    .from(ordersTable)
    .orderBy(desc(ordersTable.timestamp));

  const periodOrders = orders.filter(
    (order) => order.timestamp >= since && order.status === "filled"
  );

  /*
   * El endpoint no inventa P&L.
   *
   * Para cada símbolo se emparejan ejecuciones BUY/SELL mediante
   * coste medio FIFO simplificado. Solamente se contabiliza P&L
   * realizado cuando existe una venta contra una posición previa.
   */

  type Lot = {
    quantity: number;
    price: number;
  };

  const lots = new Map<string, Lot[]>();
  const dailyMap = new Map<string, { pnl: number; trades: number }>();

  const filled = [...periodOrders].sort(
    (a, b) =>
      (a.filledAt ?? a.timestamp).getTime() -
      (b.filledAt ?? b.timestamp).getTime()
  );

  for (const order of filled) {
    const symbol = order.symbol.toUpperCase();
    const side = String(order.side).toUpperCase();
    const quantity = Number(order.quantity);
    const price = Number(order.limitPrice ?? order.stopPrice ?? 0);

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      continue;
    }

    const date = order.filledAt ?? order.timestamp;
    const dateKey = date.toISOString().split("T")[0];

    const current = dailyMap.get(dateKey) ?? {
      pnl: 0,
      trades: 0,
    };

    current.trades += 1;
    dailyMap.set(dateKey, current);

    const queue = lots.get(symbol) ?? [];

    if (side === "BUY") {
      queue.push({
        quantity,
        price,
      });
      lots.set(symbol, queue);
      continue;
    }

    if (side !== "SELL") {
      continue;
    }

    let remaining = quantity;
    let realized = 0;

    while (remaining > 0 && queue.length > 0) {
      const lot = queue[0];
      const matched = Math.min(remaining, lot.quantity);

      realized += matched * (price - lot.price);

      lot.quantity -= matched;
      remaining -= matched;

      if (lot.quantity <= 1e-10) {
        queue.shift();
      }
    }

    current.pnl += realized;
    dailyMap.set(dateKey, current);

    lots.set(symbol, queue);
  }

  const dates = Array.from(dailyMap.keys()).sort();

  let cumulative = 0;

  const dailyPnl = dates.map((date) => {
    const item = dailyMap.get(date)!;

    cumulative += item.pnl;

    return {
      date,
      pnl: item.pnl,
      cumulativePnl: cumulative,
      trades: item.trades,
    };
  });

  const totalPnl = dailyPnl.reduce(
    (sum, item) => sum + item.pnl,
    0
  );

  const totalTrades = periodOrders.length;

  res.json(
    GetPerformanceResponse.parse({
      period,
      totalReturn: totalPnl,
      totalReturnPct: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
      winRate:
        dailyPnl.length > 0
          ? (dailyPnl.filter((x) => x.pnl > 0).length /
              dailyPnl.filter((x) => x.pnl !== 0).length || 0) * 100
          : 0,
      totalTrades,
      dailyPnl,
    })
  );
});

export default router;
