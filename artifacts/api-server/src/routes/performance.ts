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

  const dailyMap = new Map<
    string,
    { pnl: number; trades: number }
  >();

  /*
   * Para no inventar P&L, solamente podemos contabilizar operaciones
   * que tengan precio de ejecución real.
   *
   * El cálculo completo de P&L por posición se hará posteriormente
   * cuando el motor de posiciones/ejecuciones de IBKR esté conectado.
   */

  for (const order of periodOrders) {
    const date = order.filledAt ?? order.timestamp;
    const dateKey = date.toISOString().split("T")[0];

    const current = dailyMap.get(dateKey) ?? {
      pnl: 0,
      trades: 0,
    };

    current.trades += 1;
    dailyMap.set(dateKey, current);
  }

  const dates = Array.from(dailyMap.keys()).sort();

  let cumulative = 0;

  const dailyPnl = dates.map((date) => {
    const item = dailyMap.get(date)!;

    cumulative += item.pnl;

    return {
      date,
      pnl: 0,
      cumulativePnl: 0,
      trades: item.trades,
    };
  });

  const totalTrades = periodOrders.length;

  res.json(
    GetPerformanceResponse.parse({
      period,
      totalReturn: 0,
      totalReturnPct: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
      winRate: 0,
      totalTrades,
      dailyPnl,
    })
  );
});

export default router;
