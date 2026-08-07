import { Router, type IRouter } from "express";
import { GetPerformanceQueryParams, GetPerformanceResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/performance", async (req, res): Promise<void> => {
  const params = GetPerformanceQueryParams.safeParse(req.query);
  const period = params.success ? (params.data.period ?? "1m") : "1m";

  const periodDays: Record<string, number> = {
    "1d": 1, "1w": 7, "1m": 30, "3m": 90, "1y": 365, "all": 180,
  };
  const days = periodDays[period] ?? 30;

  // Generate realistic P&L data
  const dailyPnl = [];
  let cumulative = 0;
  const now = new Date();
  let totalTrades = 0;
  const returns: number[] = [];

  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(now.getTime() - i * 86400000);
    const isWeekday = date.getDay() !== 0 && date.getDay() !== 6;
    if (!isWeekday) continue;

    const dailyReturn = (Math.random() - 0.44) * 0.025;
    const pnl = parseFloat((100000 * dailyReturn).toFixed(2));
    cumulative += pnl;
    const trades = Math.floor(Math.random() * 8);
    totalTrades += trades;
    returns.push(dailyReturn);

    dailyPnl.push({
      date: date.toISOString().split("T")[0],
      pnl,
      cumulativePnl: parseFloat(cumulative.toFixed(2)),
      trades,
    });
  }

  const avgReturn = returns.reduce((a, b) => a + b, 0) / Math.max(returns.length, 1);
  const stdReturn = Math.sqrt(returns.reduce((acc, r) => acc + Math.pow(r - avgReturn, 2), 0) / Math.max(returns.length, 1));
  const sharpeRatio = stdReturn > 0 ? parseFloat(((avgReturn / stdReturn) * Math.sqrt(252)).toFixed(3)) : 0;

  let peak = 0;
  let running = 0;
  let maxDrawdown = 0;
  for (const d of dailyPnl) {
    running += d.pnl;
    if (running > peak) peak = running;
    const dd = peak > 0 ? (peak - running) / peak : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  const winDays = returns.filter(r => r > 0).length;
  const winRate = returns.length > 0 ? parseFloat((winDays / returns.length).toFixed(3)) : 0;
  const totalReturn = parseFloat(cumulative.toFixed(2));
  const totalReturnPct = parseFloat(((cumulative / 100000) * 100).toFixed(3));

  res.json(GetPerformanceResponse.parse({
    period,
    totalReturn,
    totalReturnPct,
    sharpeRatio,
    maxDrawdown: parseFloat(maxDrawdown.toFixed(4)),
    winRate,
    totalTrades,
    dailyPnl,
  }));
});

export default router;
