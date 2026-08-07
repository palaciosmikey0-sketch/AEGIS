import { Router, type IRouter } from "express";
import { v4 as uuidv4 } from "uuid";
import { db, strategiesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  GetStrategiesResponse,
  CreateStrategyBody,
  CreateStrategyResponse,
  GetStrategyParams,
  GetStrategyResponse,
  UpdateStrategyParams,
  UpdateStrategyBody,
  UpdateStrategyResponse,
  DeleteStrategyParams,
  RunBacktestParams,
  RunBacktestBody,
  RunBacktestResponse,
} from "@workspace/api-zod";
import { addLog, getMarketDataForSymbol } from "../lib/agent-engine";

const router: IRouter = Router();

function mapStrategy(s: typeof strategiesTable.$inferSelect) {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    enabled: s.enabled,
    symbols: s.symbols as string[],
    indicators: s.indicators as string[],
    rules: s.rules as Array<{ id: string; condition: string; action: string; description: string }>,
    performance: {
      totalTrades: s.totalTrades,
      winRate: s.winRate,
      totalPnl: s.totalPnl,
      avgPnl: s.avgPnl,
      sharpeRatio: s.sharpeRatio,
      maxDrawdown: s.maxDrawdown,
    },
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt?.toISOString() ?? null,
  };
}

async function seedDefaultStrategies() {
  const existing = await db.select().from(strategiesTable);
  if (existing.length > 0) return;

  const defaults = [
    {
      id: uuidv4(),
      name: "RSI Mean Reversion",
      description: "Buy when RSI < 30 (oversold), sell when RSI > 70 (overbought). Classic mean reversion strategy.",
      enabled: true,
      symbols: ["AAPL", "MSFT", "NVDA"],
      indicators: ["RSI", "EMA20", "Volume"],
      rules: [
        { id: uuidv4(), condition: "RSI < 30", action: "BUY 5% portfolio", description: "Buy on oversold RSI signal" },
        { id: uuidv4(), condition: "RSI > 70", action: "SELL all position", description: "Sell on overbought RSI signal" },
        { id: uuidv4(), condition: "STOP_LOSS 2%", action: "SELL emergency", description: "Risk management stop-loss" },
      ],
      totalTrades: 47,
      winRate: 0.638,
      totalPnl: 3824.5,
      avgPnl: 81.37,
      sharpeRatio: 1.42,
      maxDrawdown: -0.085,
    },
    {
      id: uuidv4(),
      name: "MACD Momentum",
      description: "Trade MACD crossovers — buy on bullish crossover, sell on bearish crossover. Trend-following strategy.",
      enabled: false,
      symbols: ["SPY", "QQQ", "TSLA"],
      indicators: ["MACD", "EMA50", "ATR"],
      rules: [
        { id: uuidv4(), condition: "MACD > Signal line (crossover up)", action: "BUY 3% portfolio", description: "Bullish MACD crossover entry" },
        { id: uuidv4(), condition: "MACD < Signal line (crossover down)", action: "SELL all position", description: "Bearish MACD crossover exit" },
        { id: uuidv4(), condition: "ATR > 2%", action: "REDUCE position 50%", description: "Reduce size in high volatility" },
      ],
      totalTrades: 31,
      winRate: 0.581,
      totalPnl: 2140.0,
      avgPnl: 69.03,
      sharpeRatio: 1.18,
      maxDrawdown: -0.112,
    },
    {
      id: uuidv4(),
      name: "Bollinger Breakout",
      description: "Buy when price bounces off lower Bollinger Band, sell at middle band. Statistical volatility strategy.",
      enabled: true,
      symbols: ["AMZN", "GOOGL", "META"],
      indicators: ["Bollinger Bands", "RSI", "Volume"],
      rules: [
        { id: uuidv4(), condition: "Price < Lower Bollinger AND RSI < 35", action: "BUY 4% portfolio", description: "Double confirmation entry signal" },
        { id: uuidv4(), condition: "Price > Middle Bollinger", action: "SELL 50% position", description: "Partial profit at mean" },
        { id: uuidv4(), condition: "Price > Upper Bollinger", action: "SELL remaining", description: "Full exit at upper band" },
      ],
      totalTrades: 28,
      winRate: 0.714,
      totalPnl: 4512.75,
      avgPnl: 161.17,
      sharpeRatio: 1.87,
      maxDrawdown: -0.064,
    },
  ];

  for (const s of defaults) {
    await db.insert(strategiesTable).values(s).onConflictDoNothing();
  }
}

router.get("/strategies", async (req, res): Promise<void> => {
  await seedDefaultStrategies();
  const strategies = await db.select().from(strategiesTable);
  res.json(GetStrategiesResponse.parse(strategies.map(mapStrategy)));
});

router.post("/strategies", async (req, res): Promise<void> => {
  const parsed = CreateStrategyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [strategy] = await db.insert(strategiesTable).values({
    id: uuidv4(),
    name: parsed.data.name,
    description: parsed.data.description,
    enabled: parsed.data.enabled ?? false,
    symbols: parsed.data.symbols,
    indicators: parsed.data.indicators,
    rules: parsed.data.rules ?? [],
  }).returning();

  await addLog("info", "strategy", `Strategy created: ${strategy.name}`);
  res.status(201).json(CreateStrategyResponse.parse(mapStrategy(strategy)));
});

router.get("/strategies/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = GetStrategyParams.safeParse({ id: raw });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [strategy] = await db.select().from(strategiesTable).where(eq(strategiesTable.id, params.data.id));
  if (!strategy) {
    res.status(404).json({ error: "Strategy not found" });
    return;
  }

  res.json(GetStrategyResponse.parse(mapStrategy(strategy)));
});

router.patch("/strategies/:id", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = UpdateStrategyParams.safeParse({ id: rawId });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdateStrategyBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const updateData: Partial<typeof strategiesTable.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (body.data.name !== undefined) updateData.name = body.data.name;
  if (body.data.description !== undefined) updateData.description = body.data.description;
  if (body.data.enabled !== undefined) updateData.enabled = body.data.enabled;
  if (body.data.symbols !== undefined) updateData.symbols = body.data.symbols;
  if (body.data.indicators !== undefined) updateData.indicators = body.data.indicators;
  if (body.data.rules !== undefined) updateData.rules = body.data.rules;

  const [updated] = await db.update(strategiesTable).set(updateData).where(eq(strategiesTable.id, params.data.id)).returning();
  if (!updated) {
    res.status(404).json({ error: "Strategy not found" });
    return;
  }

  if (body.data.enabled !== undefined) {
    await addLog("info", "strategy", `Strategy ${updated.enabled ? "enabled" : "disabled"}: ${updated.name}`);
  }

  res.json(UpdateStrategyResponse.parse(mapStrategy(updated)));
});

router.delete("/strategies/:id", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = DeleteStrategyParams.safeParse({ id: raw });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  await db.delete(strategiesTable).where(eq(strategiesTable.id, params.data.id));
  res.sendStatus(204);
});

router.post("/strategies/:id/backtest", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const params = RunBacktestParams.safeParse({ id: rawId });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = RunBacktestBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const [strategy] = await db.select().from(strategiesTable).where(eq(strategiesTable.id, params.data.id));
  if (!strategy) {
    res.status(404).json({ error: "Strategy not found" });
    return;
  }

  const initialCapital = body.data.initialCapital ?? 100000;
  const startDate = new Date(body.data.startDate);
  const endDate = new Date(body.data.endDate);
  const daysDiff = Math.max(1, Math.floor((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)));

  // Simulate backtest with realistic-ish numbers based on strategy performance
  const trades: Array<{
    symbol: string; side: string; entryDate: string; exitDate: string;
    entryPrice: number; exitPrice: number; quantity: number; pnl: number; pnlPct: number;
  }> = [];

  const numTrades = Math.min(Math.floor(daysDiff / 5), 50);
  let capital = initialCapital;
  const symbols = (strategy.symbols as string[]).length > 0 ? strategy.symbols as string[] : ["SPY"];

  for (let i = 0; i < numTrades; i++) {
    const symbol = symbols[i % symbols.length];
    const market = getMarketDataForSymbol(symbol);
    const entryPrice = market.price * (0.95 + Math.random() * 0.1);
    const isWin = Math.random() < (strategy.winRate || 0.6);
    const pnlPct = isWin
      ? 0.01 + Math.random() * 0.08
      : -(0.01 + Math.random() * 0.04);
    const exitPrice = entryPrice * (1 + pnlPct);
    const quantity = Math.floor((capital * 0.05) / entryPrice);
    const pnl = quantity * (exitPrice - entryPrice);
    capital += pnl;

    const entryDayOffset = Math.floor((i / numTrades) * daysDiff);
    const entryTradeDate = new Date(startDate.getTime() + entryDayOffset * 86400000);
    const exitTradeDate = new Date(entryTradeDate.getTime() + (2 + Math.floor(Math.random() * 5)) * 86400000);

    trades.push({
      symbol,
      side: "buy",
      entryDate: entryTradeDate.toISOString(),
      exitDate: exitTradeDate.toISOString(),
      entryPrice: parseFloat(entryPrice.toFixed(2)),
      exitPrice: parseFloat(exitPrice.toFixed(2)),
      quantity,
      pnl: parseFloat(pnl.toFixed(2)),
      pnlPct: parseFloat((pnlPct * 100).toFixed(3)),
    });
  }

  const winTrades = trades.filter(t => t.pnl > 0).length;
  const totalReturn = capital - initialCapital;
  const totalReturnPct = (totalReturn / initialCapital) * 100;
  const returns = trades.map(t => t.pnlPct / 100);
  const avgReturn = returns.reduce((a, b) => a + b, 0) / Math.max(returns.length, 1);
  const stdReturn = Math.sqrt(returns.reduce((acc, r) => acc + Math.pow(r - avgReturn, 2), 0) / Math.max(returns.length, 1));
  const sharpeRatio = stdReturn > 0 ? (avgReturn / stdReturn) * Math.sqrt(252) : 0;

  // Calculate max drawdown
  let peak = initialCapital;
  let runningCapital = initialCapital;
  let maxDrawdown = 0;
  for (const trade of trades) {
    runningCapital += trade.pnl;
    if (runningCapital > peak) peak = runningCapital;
    const dd = (peak - runningCapital) / peak;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  res.json(RunBacktestResponse.parse({
    strategyId: params.data.id,
    startDate: body.data.startDate,
    endDate: body.data.endDate,
    initialCapital,
    finalCapital: parseFloat(capital.toFixed(2)),
    totalReturn: parseFloat(totalReturn.toFixed(2)),
    totalReturnPct: parseFloat(totalReturnPct.toFixed(3)),
    totalTrades: trades.length,
    winRate: trades.length > 0 ? parseFloat((winTrades / trades.length).toFixed(3)) : 0,
    sharpeRatio: parseFloat(sharpeRatio.toFixed(3)),
    maxDrawdown: parseFloat(maxDrawdown.toFixed(4)),
    calmarRatio: maxDrawdown > 0 ? parseFloat((totalReturnPct / 100 / maxDrawdown).toFixed(3)) : null,
    trades,
  }));
});

export default router;
