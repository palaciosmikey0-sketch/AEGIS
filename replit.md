# AEGIS Trading — AI Trading Agent

An autonomous AI trading agent that connects to Interactive Brokers (IBKR) via their Client Portal API, executes trades using quantitative strategies (RSI, MACD, Bollinger Bands, EMAs, ATR), and provides a full Bloomberg-style dashboard UI.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run typecheck:libs` — rebuild lib declarations (run after DB schema changes)
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string, `SESSION_SECRET` — session signing

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)
- Frontend: React + Vite, Tailwind CSS (dark mode forced), Recharts, Lucide icons, shadcn/ui

## Where things live

- `lib/api-spec/openapi.yaml` — OpenAPI spec (source of truth for all API contracts)
- `lib/api-client-react/src/generated/api.ts` — generated React Query hooks
- `lib/api-zod/src/generated/api.ts` — generated Zod schemas for backend validation
- `lib/db/src/schema/index.ts` — DB schema (all tables, enums, types)
- `artifacts/api-server/src/` — Express 5 API server
  - `src/lib/agent-engine.ts` — technical indicators (RSI, MACD, EMA, SMA, BB, ATR), signal generation, IBKR market data selection, paper simulator, risk gates
  - `src/lib/ai-market-analyst.ts` — optional advisory OpenAI quantitative assessment; never has order tools
  - `src/routes/agent.ts` — agent control (start/stop/pause), logs, signals, commands
  - `src/routes/account.ts` — account summary, positions, orders
  - `src/routes/market.ts` — market data by symbol
  - `src/routes/strategies.ts` — strategy CRUD + backtesting
  - `src/routes/config.ts` — IBKR connection config + risk settings
  - `src/routes/watchlist.ts` — symbol watchlist
  - `src/routes/performance.ts` — P&L performance report
- `artifacts/trading-agent/src/pages/` — all frontend pages

## Architecture decisions

- Singleton pattern for config tables: `agentConfig`, `ibkrConfig`, `riskSettings` all use `id = "singleton"` PK
- Pure-math technical indicators (no external library) to avoid build issues — all in `agent-engine.ts`
- Paper mode without a gateway uses in-memory simulated data; connected paper and live modes use authenticated IBKR snapshots and historical bars
- After any DB schema changes, run `pnpm run typecheck:libs` to rebuild declarations before typechecking leaf packages
- Never use `console.log` in server — use `req.log` in route handlers, `logger` elsewhere

## Product

- Dashboard: live agent status with start/pause/stop controls, portfolio value + P&L, live signals feed, activity log
- Positions: open positions table with unrealized P&L colored green/red
- Orders: order history with status badges; manual order placement form
- Strategies: list of RSI/MACD/Bollinger strategies with metrics, enable/disable toggle, create new strategy, run backtests
- Watchlist: symbol watchlist with live prices, % change, signal badges
- Performance: cumulative P&L chart with period selector, Sharpe ratio, max drawdown, win rate
- Market detail: all technical indicators for any symbol (RSI, MACD, Bollinger, EMAs)
- Config: IBKR gateway connection settings (paper/live mode), risk management parameters
- Command: natural language command interface (type "buy 10 AAPL", "start agent", etc.)

## User preferences

- Dark theme, information-dense UI (Bloomberg terminal aesthetic)
- Deep teal/cyan (`#00b5b5` range) as primary color on near-black backgrounds
- Monospace fonts for all financial numbers

## Gotchas

- After DB schema changes, always run `pnpm run typecheck:libs` before `pnpm run typecheck`
- `technicalindicators` and `uuid` + `@types/uuid` are installed in `@workspace/api-server`
- Market data is simulated only when paper mode has no active gateway; the agent never falls back to simulation in LIVE
- The optional OpenAI analyst is neutral during missing-key, authentication, or credit failures and uses a temporary cooldown
- Query hooks require explicit `queryKey` in options — omitting it causes type errors

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- OpenAPI spec at `lib/api-spec/openapi.yaml` is the source of truth — run codegen after any changes
