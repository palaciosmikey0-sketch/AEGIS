---
name: Strategy weights persistence
description: Adaptive AI strategy weights are persisted in DB, not just in-memory. Loaded at startup before agent loop starts.
---

The adaptive strategy weights (RSI, MACD, Bollinger, EMA, ATR, Sentiment) and their win/loss counters are stored in `strategyWeightsTable` (singleton row). 

**Why:** They were previously in-memory only, resetting on every server restart and losing all learned behavior.

**How to apply:**
- On server start: `loadStrategyWeightsFromDB()` must be called and awaited before `startAgentLoop()` — see `artifacts/api-server/src/index.ts`
- After each performance update: `persistStrategyWeights()` fires every 5 trades (fire-and-forget)
- Schema: `lib/db/src/schema/index.ts` — `strategyWeightsTable`
- Engine functions: `loadStrategyWeightsFromDB()`, `persistStrategyWeights()` in `artifacts/api-server/src/lib/agent-engine.ts`
