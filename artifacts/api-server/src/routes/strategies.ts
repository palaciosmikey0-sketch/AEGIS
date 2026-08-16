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
} from "@workspace/api-zod";
import { addLog } from "../lib/agent-engine";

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
      totalTrades: 0,
      winRate: 0,
      totalPnl: 0,
      avgPnl: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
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
      totalTrades: 0,
      winRate: 0,
      totalPnl: 0,
      avgPnl: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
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
      totalTrades: 0,
      winRate: 0,
      totalPnl: 0,
      avgPnl: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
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

export default router;
