import { Router, type IRouter } from "express";
import { db, watchlistTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  GetWatchlistResponse,
  AddToWatchlistBody,
  AddToWatchlistResponse,
  RemoveFromWatchlistParams,
} from "@workspace/api-zod";
import { getMarketDataForSymbol, generateSignal } from "../lib/agent-engine";

const router: IRouter = Router();

async function seedWatchlist() {
  const existing = await db.select().from(watchlistTable);
  if (existing.length > 0) return;
  const defaults = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "SPY"];
  for (const symbol of defaults) {
    await db.insert(watchlistTable).values({ symbol }).onConflictDoNothing();
  }
}

router.get("/watchlist", async (req, res): Promise<void> => {
  await seedWatchlist();
  const items = await db.select().from(watchlistTable);

  const enriched = items.map(item => {
    const market = getMarketDataForSymbol(item.symbol);
    const sig = generateSignal(market.indicators, market.price);
    return {
      symbol: item.symbol,
      addedAt: item.addedAt.toISOString(),
      currentPrice: market.price,
      change: market.change,
      changePct: market.changePct,
      signal: sig.type,
    };
  });

  res.json(GetWatchlistResponse.parse(enriched));
});

router.post("/watchlist", async (req, res): Promise<void> => {
  const parsed = AddToWatchlistBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const symbol = parsed.data.symbol.toUpperCase();
  await db.insert(watchlistTable).values({ symbol }).onConflictDoNothing();

  const market = getMarketDataForSymbol(symbol);
  const sig = generateSignal(market.indicators, market.price);

  res.status(201).json(AddToWatchlistResponse.parse({
    symbol,
    addedAt: new Date().toISOString(),
    currentPrice: market.price,
    change: market.change,
    changePct: market.changePct,
    signal: sig.type,
  }));
});

router.delete("/watchlist/:symbol", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.symbol) ? req.params.symbol[0] : req.params.symbol;
  const params = RemoveFromWatchlistParams.safeParse({ symbol: raw });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  await db.delete(watchlistTable).where(eq(watchlistTable.symbol, params.data.symbol.toUpperCase()));
  res.sendStatus(204);
});

export default router;
