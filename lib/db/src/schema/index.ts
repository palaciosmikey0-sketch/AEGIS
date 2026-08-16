import { pgTable, text, boolean, real, integer, timestamp, json, pgEnum } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const agentStateEnum = pgEnum("agent_state", ["running", "paused", "stopped", "error"]);
export const agentModeEnum = pgEnum("agent_mode", ["live", "paper"]);
export const orderSideEnum = pgEnum("order_side", ["buy", "sell"]);
export const orderTypeEnum = pgEnum("order_type_enum", ["market", "limit", "stop", "stop_limit"]);
export const orderStatusEnum = pgEnum("order_status", ["pending", "filled", "partially_filled", "cancelled", "rejected"]);

export const agentConfigTable = pgTable("agent_config", {
  id: text("id").primaryKey().default("singleton"),
  state: agentStateEnum("state").notNull().default("stopped"),
  mode: agentModeEnum("mode").notNull().default("paper"),
  startedAt: timestamp("started_at"),
  tradesCount: integer("trades_count").notNull().default(0),
  activeStrategiesCount: integer("active_strategies_count").notNull().default(0),
  errorMessage: text("error_message"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const ibkrConfigTable = pgTable("ibkr_config", {
  id: text("id").primaryKey().default("singleton"),
  gatewayUrl: text("gateway_url").notNull().default("https://localhost:5000"),
  accountId: text("account_id").notNull().default(""),
  mode: agentModeEnum("mode").notNull().default("paper"),
  connected: boolean("connected").notNull().default(false),
  lastConnected: timestamp("last_connected"),
});

export const riskSettingsTable = pgTable("risk_settings", {
  id: text("id").primaryKey().default("singleton"),
  capitalAllocationUsd: real("capital_allocation_usd").notNull().default(4),
  fractionalSharesEnabled: boolean("fractional_shares_enabled").notNull().default(true),
  maxPositionSizePct: real("max_position_size_pct").notNull().default(10),
  maxDailyLossPct: real("max_daily_loss_pct").notNull().default(5),
  maxOpenPositions: integer("max_open_positions").notNull().default(10),
  stopLossDefault: real("stop_loss_default").notNull().default(2),
  takeProfitDefault: real("take_profit_default").notNull().default(4),
  allowShort: boolean("allow_short").notNull().default(false),
  maxLeverageRatio: real("max_leverage_ratio").notNull().default(1),
  trailingStopEnabled: boolean("trailing_stop_enabled").notNull().default(false),
  trailingStopPct: real("trailing_stop_pct"),
});

export const strategiesTable = pgTable("strategies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  enabled: boolean("enabled").notNull().default(false),
  symbols: json("symbols").$type<string[]>().notNull().default([]),
  indicators: json("indicators").$type<string[]>().notNull().default([]),
  rules: json("rules").$type<Array<{ id: string; condition: string; action: string; description: string }>>().notNull().default([]),
  totalTrades: integer("total_trades").notNull().default(0),
  winRate: real("win_rate").notNull().default(0),
  totalPnl: real("total_pnl").notNull().default(0),
  avgPnl: real("avg_pnl").notNull().default(0),
  sharpeRatio: real("sharpe_ratio").notNull().default(0),
  maxDrawdown: real("max_drawdown"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at"),
});

export const ordersTable = pgTable("orders", {
  id: text("id").primaryKey(),
  symbol: text("symbol").notNull(),
  side: orderSideEnum("side").notNull(),
  quantity: real("quantity").notNull(),
  orderType: orderTypeEnum("order_type").notNull(),
  status: orderStatusEnum("status").notNull().default("pending"),
  timestamp: timestamp("timestamp").defaultNow().notNull(),
  filledAt: timestamp("filled_at"),
  limitPrice: real("limit_price"),
  stopPrice: real("stop_price"),
  filledPrice: real("filled_price"),
  filledQuantity: real("filled_quantity"),
  agentGenerated: boolean("agent_generated").notNull().default(false),
  strategyId: text("strategy_id"),
});

export const agentLogsTable = pgTable("agent_logs", {
  id: text("id").primaryKey(),
  timestamp: timestamp("timestamp").defaultNow().notNull(),
  level: text("level").notNull(),
  message: text("message").notNull(),
  category: text("category").notNull(),
  symbol: text("symbol"),
  details: json("details"),
});

export const watchlistTable = pgTable("watchlist", {
  symbol: text("symbol").primaryKey(),
  addedAt: timestamp("added_at").defaultNow().notNull(),
});

export const agentMemoryTable = pgTable("agent_memory", {
  id: text("id").primaryKey(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),

  // Tipo de memoria: session, decision, outcome, lesson, etc.
  memoryType: text("memory_type").notNull(),

  // Símbolo asociado cuando corresponda.
  symbol: text("symbol"),

  // Resumen corto para recuperar contexto rápidamente.
  summary: text("summary").notNull().default(""),

  // Datos estructurados de la experiencia del agente.
  data: json("data"),

  // Prioridad/relevancia calculada por el sistema.
  importance: real("importance").notNull().default(1),

  // Permite que la memoria pueda desactivarse sin eliminarla.
  active: boolean("active").notNull().default(true),
});


export const insertStrategySchema = createInsertSchema(strategiesTable).omit({ createdAt: true, updatedAt: true });
export type InsertStrategy = z.infer<typeof insertStrategySchema>;
export type Strategy = typeof strategiesTable.$inferSelect;

export const insertOrderSchema = createInsertSchema(ordersTable).omit({ timestamp: true });
export type InsertOrder = z.infer<typeof insertOrderSchema>;
export type Order = typeof ordersTable.$inferSelect;

export const strategyWeightsTable = pgTable("strategy_weights", {
  id: text("id").primaryKey().default("singleton"),
  rsi: real("rsi").notNull().default(1.0),
  macd: real("macd").notNull().default(1.0),
  bollinger: real("bollinger").notNull().default(1.0),
  ema: real("ema").notNull().default(0.8),
  atr: real("atr").notNull().default(0.6),
  sentiment: real("sentiment").notNull().default(1.2),
  rsiWins: integer("rsi_wins").notNull().default(0),
  rsiLosses: integer("rsi_losses").notNull().default(0),
  macdWins: integer("macd_wins").notNull().default(0),
  macdLosses: integer("macd_losses").notNull().default(0),
  bollingerWins: integer("bollinger_wins").notNull().default(0),
  bollingerLosses: integer("bollinger_losses").notNull().default(0),
  emaWins: integer("ema_wins").notNull().default(0),
  emaLosses: integer("ema_losses").notNull().default(0),
  atrWins: integer("atr_wins").notNull().default(0),
  atrLosses: integer("atr_losses").notNull().default(0),
  sentimentWins: integer("sentiment_wins").notNull().default(0),
  sentimentLosses: integer("sentiment_losses").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAgentLogSchema = createInsertSchema(agentLogsTable).omit({ timestamp: true });
export type InsertAgentLog = z.infer<typeof insertAgentLogSchema>;
export type AgentLog = typeof agentLogsTable.$inferSelect;
