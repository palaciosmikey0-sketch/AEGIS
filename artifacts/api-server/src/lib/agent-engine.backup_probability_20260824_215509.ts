import { v4 as uuidv4 } from "uuid";
import { db, agentConfigTable, agentLogsTable, ordersTable, strategiesTable, strategyWeightsTable, ibkrConfigTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient } from "./ibkr-client";
import { logger } from "./logger";
import { analyzeMarketWithAI, type AIMarketAssessment } from "./ai-market-analyst";
import { prepareAITradingPlan, OPEN_COMMISSION_USD, CLOSE_COMMISSION_USD, ROUND_TRIP_COMMISSION_USD } from "./ai-trading-orchestrator";

// Technical indicator calculations (pure math, no external library dependency issues)
function calcSMA(prices: number[], period: number): number | null {
  if (prices.length < period) return null;
  const slice = prices.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / period;
}

function calcEMA(prices: number[], period: number): number | null {
  if (prices.length < period) return null;
  const k = 2 / (period + 1);
  let ema = prices.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < prices.length; i++) {
    ema = prices[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcRSI(prices: number[], period = 14): number | null {
  if (prices.length < period + 1) return null;
  const changes = prices.slice(1).map((p, i) => p - prices[i]);
  const recent = changes.slice(-period);
  const gains = recent.filter(c => c > 0);
  const losses = recent.filter(c => c < 0).map(c => Math.abs(c));
  const avgGain = gains.reduce((a, b) => a + b, 0) / period;
  const avgLoss = losses.reduce((a, b) => a + b, 0) / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcMACD(prices: number[]): { macd: number | null; signal: number | null; histogram: number | null } {
  const ema12 = calcEMA(prices, 12);
  const ema26 = calcEMA(prices, 26);
  if (ema12 === null || ema26 === null) return { macd: null, signal: null, histogram: null };
  const macd = ema12 - ema26;
  // Simplified signal line
  const signal = macd * 0.9;
  return { macd, signal, histogram: macd - signal };
}

function calcBollinger(prices: number[], period = 20): { upper: number | null; middle: number | null; lower: number | null } {
  if (prices.length < period) return { upper: null, middle: null, lower: null };
  const slice = prices.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((acc, p) => acc + Math.pow(p - mean, 2), 0) / period;
  const std = Math.sqrt(variance);
  return { upper: mean + 2 * std, middle: mean, lower: mean - 2 * std };
}

function calcATR(highs: number[], lows: number[], closes: number[], period = 14): number | null {
  if (highs.length < period + 1) return null;
  const trs = highs.slice(1).map((h, i) =>
    Math.max(h - lows[i + 1], Math.abs(h - closes[i]), Math.abs(lows[i + 1] - closes[i]))
  );
  return trs.slice(-period).reduce((a, b) => a + b, 0) / period;
}

export interface TechnicalIndicators {
  rsi: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  ema20: number | null;
  ema50: number | null;
  sma200: number | null;
  bollingerUpper: number | null;
  bollingerMiddle: number | null;
  bollingerLower: number | null;
  atr: number | null;
  volume: number | null;
}

export function calculateIndicators(
  closes: number[],
  highs: number[],
  lows: number[],
  volume: number | null
): TechnicalIndicators {
  const macdResult = calcMACD(closes);
  const bb = calcBollinger(closes);
  return {
    rsi: calcRSI(closes),
    macd: macdResult.macd,
    macdSignal: macdResult.signal,
    macdHistogram: macdResult.histogram,
    ema20: calcEMA(closes, 20),
    ema50: calcEMA(closes, 50),
    sma200: calcSMA(closes, 200),
    bollingerUpper: bb.upper,
    bollingerMiddle: bb.middle,
    bollingerLower: bb.lower,
    atr: calcATR(highs, lows, closes),
    volume,
  };
}

// ─── Individual strategy signal functions ─────────────────────────────────

interface StrategyVote {
  name: string;
  score: number;   // positive = buy, negative = sell
  reason: string;
  weight: number;  // adaptive weight based on past performance
}

// Strategy 1: RSI Mean Reversion
function strategyRSI(ind: TechnicalIndicators): StrategyVote {
  let score = 0;
  let reason = "RSI neutral";
  if (ind.rsi !== null) {
    if (ind.rsi < 25)       { score = 3;  reason = `RSI extremadamente sobrevendido (${ind.rsi.toFixed(1)}) — señal fuerte de compra`; }
    else if (ind.rsi < 35)  { score = 2;  reason = `RSI sobrevendido (${ind.rsi.toFixed(1)}) — señal de compra`; }
    else if (ind.rsi < 45)  { score = 0.5; reason = `RSI bajo-neutral (${ind.rsi.toFixed(1)})`; }
    else if (ind.rsi > 75)  { score = -3; reason = `RSI extremadamente sobrecomprado (${ind.rsi.toFixed(1)}) — señal fuerte de venta`; }
    else if (ind.rsi > 65)  { score = -2; reason = `RSI sobrecomprado (${ind.rsi.toFixed(1)}) — señal de venta`; }
    else if (ind.rsi > 55)  { score = -0.5; reason = `RSI alto-neutral (${ind.rsi.toFixed(1)})`; }
    else                     { score = 0;  reason = `RSI en zona neutra (${ind.rsi.toFixed(1)})`; }
  }
  return { name: "RSI Mean Reversion", score, reason, weight: strategyWeights.rsi };
}

// Strategy 2: MACD Momentum
function strategyMACD(ind: TechnicalIndicators): StrategyVote {
  let score = 0;
  let reason = "MACD neutral";
  if (ind.macd !== null && ind.macdSignal !== null && ind.macdHistogram !== null) {
    const crossover = ind.macd - ind.macdSignal;
    const histMomentum = ind.macdHistogram;
    if (crossover > 0 && histMomentum > 0)       { score = 2;  reason = `MACD cruce alcista con momentum positivo`; }
    else if (crossover > 0 && histMomentum <= 0) { score = 0.5; reason = `MACD alcista pero perdiendo fuerza`; }
    else if (crossover < 0 && histMomentum < 0)  { score = -2; reason = `MACD cruce bajista con momentum negativo`; }
    else if (crossover < 0 && histMomentum >= 0) { score = -0.5; reason = `MACD bajista pero recuperándose`; }
  }
  return { name: "MACD Momentum", score, reason, weight: strategyWeights.macd };
}

// Strategy 3: Bollinger Band Breakout
function strategyBollinger(ind: TechnicalIndicators, price: number): StrategyVote {
  let score = 0;
  let reason = "Precio dentro de bandas Bollinger";
  if (ind.bollingerLower !== null && ind.bollingerUpper !== null && ind.bollingerMiddle !== null) {
    const bandWidth = ind.bollingerUpper - ind.bollingerLower;
    const posInBand = (price - ind.bollingerLower) / bandWidth;
    if (posInBand < 0.1)      { score = 2.5; reason = `Precio en banda inferior Bollinger (${(posInBand * 100).toFixed(0)}%) — rebote esperado`; }
    else if (posInBand < 0.25){ score = 1;   reason = `Precio cerca de banda inferior — posible rebote`; }
    else if (posInBand > 0.9) { score = -2.5; reason = `Precio en banda superior Bollinger (${(posInBand * 100).toFixed(0)}%) — reversión esperada`; }
    else if (posInBand > 0.75){ score = -1;  reason = `Precio cerca de banda superior — posible reversión`; }
    else                      { score = 0;   reason = `Precio en zona media Bollinger (${(posInBand * 100).toFixed(0)}%)`; }
  }
  return { name: "Bollinger Breakout", score, reason, weight: strategyWeights.bollinger };
}

// Strategy 4: EMA Trend Following
function strategyEMATrend(ind: TechnicalIndicators, price: number): StrategyVote {
  let score = 0;
  const reasons: string[] = [];
  if (ind.ema20 !== null && ind.ema50 !== null) {
    if (ind.ema20 > ind.ema50 * 1.02) { score += 1.5; reasons.push("EMA20 muy por encima de EMA50 — tendencia alcista fuerte"); }
    else if (ind.ema20 > ind.ema50)   { score += 0.8; reasons.push("EMA20 > EMA50 — tendencia alcista"); }
    else if (ind.ema20 < ind.ema50 * 0.98) { score -= 1.5; reasons.push("EMA20 muy por debajo de EMA50 — tendencia bajista fuerte"); }
    else                               { score -= 0.8; reasons.push("EMA20 < EMA50 — tendencia bajista"); }
  }
  if (ind.ema20 !== null && price > ind.ema20 * 1.01) { score += 0.5; reasons.push("Precio sobre EMA20"); }
  else if (ind.ema20 !== null && price < ind.ema20 * 0.99) { score -= 0.5; reasons.push("Precio bajo EMA20"); }
  if (ind.sma200 !== null) {
    if (price > ind.sma200) { score += 0.5; reasons.push("Sobre SMA200 (tendencia largo plazo alcista)"); }
    else { score -= 0.5; reasons.push("Bajo SMA200 (tendencia largo plazo bajista)"); }
  }
  return { name: "EMA Trend Following", score, reason: reasons.join("; ") || "Sin señal de tendencia", weight: strategyWeights.ema };
}

// Strategy 5: ATR Volatility + Volume
function strategyVolatility(ind: TechnicalIndicators, price: number): StrategyVote {
  let score = 0;
  let reason = "Volatilidad normal";
  if (ind.atr !== null) {
    const atrPct = (ind.atr / price) * 100;
    if (atrPct > 3) { score = -0.5; reason = `Alta volatilidad ATR=${atrPct.toFixed(1)}% — reduciendo exposición`; }
    else if (atrPct < 1) { score = 0.5; reason = `Baja volatilidad ATR=${atrPct.toFixed(1)}% — condiciones estables`; }
    else { reason = `Volatilidad moderada ATR=${atrPct.toFixed(1)}%`; }
  }
  return { name: "ATR Volatility Filter", score, reason, weight: strategyWeights.atr };
}

// Strategy 6: AI market context. It is neutral unless a real assessment is supplied.
function strategySentiment(symbol: string, assessment?: AIMarketAssessment): StrategyVote {
  const value = assessment ?? {
    score: 0,
    confidence: 0,
    reason: "Análisis IA pendiente — sin noticias inventadas ni señal simulada",
  };
  return {
    name: "AI Market Context",
    score: value.score * value.confidence,
    reason: `${value.reason} (confianza IA ${(value.confidence * 100).toFixed(0)}%)`,
    weight: strategyWeights.sentiment,
  };
}

// ─── Adaptive strategy weights (persisted to DB, loaded on startup) ──────────

interface StrategyWeights {
  rsi: number; macd: number; bollinger: number; ema: number; atr: number; sentiment: number;
}

const strategyWeights: StrategyWeights = {
  rsi: 1.0, macd: 1.0, bollinger: 1.0, ema: 0.8, atr: 0.6, sentiment: 1.2,
};

const strategyPerformance: Record<keyof StrategyWeights, { wins: number; losses: number }> = {
  rsi: { wins: 0, losses: 0 }, macd: { wins: 0, losses: 0 },
  bollinger: { wins: 0, losses: 0 }, ema: { wins: 0, losses: 0 },
  atr: { wins: 0, losses: 0 }, sentiment: { wins: 0, losses: 0 },
};

/** Load persisted weights from DB into memory. Called once at startup. */
export async function loadStrategyWeightsFromDB(): Promise<void> {
  try {
    const rows = await db.select().from(strategyWeightsTable).where(eq(strategyWeightsTable.id, "singleton"));
    if (rows.length === 0) {
      // First run — seed the defaults
      await db.insert(strategyWeightsTable).values({ id: "singleton" }).onConflictDoNothing();
      logger.info("Strategy weights initialized with defaults");
      return;
    }
    const row = rows[0];
    strategyWeights.rsi       = row.rsi;
    strategyWeights.macd      = row.macd;
    strategyWeights.bollinger = row.bollinger;
    strategyWeights.ema       = row.ema;
    strategyWeights.atr       = row.atr;
    strategyWeights.sentiment = row.sentiment;
    strategyPerformance.rsi       = { wins: row.rsiWins,       losses: row.rsiLosses };
    strategyPerformance.macd      = { wins: row.macdWins,      losses: row.macdLosses };
    strategyPerformance.bollinger = { wins: row.bollingerWins, losses: row.bollingerLosses };
    strategyPerformance.ema       = { wins: row.emaWins,       losses: row.emaLosses };
    strategyPerformance.atr       = { wins: row.atrWins,       losses: row.atrLosses };
    strategyPerformance.sentiment = { wins: row.sentimentWins, losses: row.sentimentLosses };
    logger.info({ weights: strategyWeights }, "Strategy weights loaded from DB (AI memory restored)");
  } catch (err) {
    logger.error({ err }, "Failed to load strategy weights from DB — using defaults");
  }
}

/** Persist current weights to DB asynchronously (fire-and-forget). */
function persistStrategyWeights(): void {
  db.update(strategyWeightsTable)
    .set({
      rsi: strategyWeights.rsi,
      macd: strategyWeights.macd,
      bollinger: strategyWeights.bollinger,
      ema: strategyWeights.ema,
      atr: strategyWeights.atr,
      sentiment: strategyWeights.sentiment,
      rsiWins: strategyPerformance.rsi.wins,
      rsiLosses: strategyPerformance.rsi.losses,
      macdWins: strategyPerformance.macd.wins,
      macdLosses: strategyPerformance.macd.losses,
      bollingerWins: strategyPerformance.bollinger.wins,
      bollingerLosses: strategyPerformance.bollinger.losses,
      emaWins: strategyPerformance.ema.wins,
      emaLosses: strategyPerformance.ema.losses,
      atrWins: strategyPerformance.atr.wins,
      atrLosses: strategyPerformance.atr.losses,
      sentimentWins: strategyPerformance.sentiment.wins,
      sentimentLosses: strategyPerformance.sentiment.losses,
      updatedAt: new Date(),
    })
    .where(eq(strategyWeightsTable.id, "singleton"))
    .catch(err => logger.error({ err }, "Failed to persist strategy weights"));
}

// Track last trade price per symbol to evaluate performance
const lastTradePrice: Map<string, { price: number; side: "buy" | "sell"; leadStrategy: keyof StrategyWeights }> = new Map();

export function updateStrategyPerformance(symbol: string, currentPrice: number): void {
  const last = lastTradePrice.get(symbol);
  if (!last) return;
  const pnl = last.side === "buy" ? currentPrice - last.price : last.price - currentPrice;
  const key = last.leadStrategy;
  if (pnl > 0) {
    strategyPerformance[key].wins++;
    strategyWeights[key] = Math.min(2.5, strategyWeights[key] * 1.05); // boost winner
  } else {
    strategyPerformance[key].losses++;
    strategyWeights[key] = Math.max(0.2, strategyWeights[key] * 0.95); // reduce loser
  }
  // Persist every 5 trades to avoid excessive DB writes
  const totalTrades = Object.values(strategyPerformance).reduce((s, v) => s + v.wins + v.losses, 0);
  if (totalTrades % 5 === 0) persistStrategyWeights();
}

export function getStrategyWeights(): StrategyWeights { return { ...strategyWeights }; }
export function getStrategyPerformance() { return { ...strategyPerformance }; }

// ─── Multi-strategy signal aggregation ────────────────────────────────────

export function generateSignal(
  indicators: TechnicalIndicators,
  currentPrice: number,
  symbol?: string,
  aiAssessment?: AIMarketAssessment,
): { type: "buy" | "sell" | "hold"; strength: number; confidence: number; reason: string; leadStrategy: keyof StrategyWeights } {
  const votes: StrategyVote[] = [
    strategyRSI(indicators),
    strategyMACD(indicators),
    strategyBollinger(indicators, currentPrice),
    strategyEMATrend(indicators, currentPrice),
    strategyVolatility(indicators, currentPrice),
    ...(symbol ? [strategySentiment(symbol, aiAssessment)] : []),
  ];

  // Weighted vote aggregation
  let weightedScore = 0;
  let totalWeight = 0;
  let leadVote: StrategyVote = votes[0];
  let maxAbsContribution = 0;

  for (const v of votes) {
    const contribution = v.score * v.weight;
    weightedScore += contribution;
    totalWeight += v.weight;
    if (Math.abs(contribution) > maxAbsContribution) {
      maxAbsContribution = Math.abs(contribution);
      leadVote = v;
    }
  }

  const avgScore = totalWeight > 0 ? weightedScore / totalWeight : 0;
  const agreementCount = votes.filter(v => Math.sign(v.score) === Math.sign(avgScore) && v.score !== 0).length;
  const confidence = Math.min(0.45 + agreementCount * 0.1, 0.97);
  const strength = Math.min(Math.abs(avgScore) / 3, 1);

  let type: "buy" | "sell" | "hold";
  if (avgScore >= 1.0) type = "buy";
  else if (avgScore <= -1.0) type = "sell";
  else type = "hold";

  // Compose reason from top 2 contributing strategies
  const topVotes = votes
    .filter(v => v.score !== 0)
    .sort((a, b) => Math.abs(b.score * b.weight) - Math.abs(a.score * a.weight))
    .slice(0, 2);
  const reason = topVotes.map(v => `[${v.name}] ${v.reason}`).join(" | ") || "Condiciones de mercado neutras";

  // Map leadVote name to weight key
  const nameToKey: Record<string, keyof StrategyWeights> = {
    "RSI Mean Reversion": "rsi", "MACD Momentum": "macd",
    "Bollinger Breakout": "bollinger", "EMA Trend Following": "ema",
    "ATR Volatility Filter": "atr", "AI Market Context": "sentiment",
  };
  const leadStrategy = nameToKey[leadVote.name] ?? "rsi";

  return { type, strength, confidence, reason, leadStrategy };
}

export async function generateSignalWithAI(
  indicators: TechnicalIndicators,
  currentPrice: number,
  symbol: string,
  context: { changePct: number; volume: number },
) {
  const aiAssessment = await analyzeMarketWithAI(symbol, {
    price: currentPrice,
    changePct: context.changePct,
    volume: context.volume,
    indicators,
  });
  return generateSignal(indicators, currentPrice, symbol, aiAssessment);
}

export async function addLog(
  level: "info" | "warning" | "error" | "trade" | "signal",
  category: "agent" | "order" | "strategy" | "risk" | "ibkr" | "command",
  message: string,
  symbol?: string,
  details?: Record<string, unknown>
): Promise<void> {
  try {
    await db.insert(agentLogsTable).values({
      id: uuidv4(),
      level,
      category,
      message,
      symbol: symbol ?? null,
      details: details ?? null,
    });
  } catch (err) {
    logger.error({ err }, "Failed to write agent log");
  }
}

export async function getAgentState(): Promise<typeof agentConfigTable.$inferSelect> {
  const rows = await db.select().from(agentConfigTable).where(eq(agentConfigTable.id, "singleton"));
  if (rows.length === 0) {
    await db.insert(agentConfigTable).values({ id: "singleton" }).onConflictDoNothing();
    return { id: "singleton", state: "stopped", mode: "paper", startedAt: null, tradesCount: 0, activeStrategiesCount: 0, errorMessage: null, updatedAt: new Date() };
  }
  return rows[0];
}

const SYMBOLS = [
  "AAPL",
  "MSFT",
  "NVDA",
  "TSLA",
  "AMZN",
  "GOOGL",
  "META",
  "SPY",
  "QQQ",
  "BRK.B",
];

export async function getMarketDataFromIBKR(symbol: string, client: IBKRClient) {
  const contract = await client.searchContract(symbol);
  if (!contract) throw new Error(`No se encontró el contrato de IBKR para ${symbol}`);

  const [bars, snapshots] = await Promise.all([
    client.getHistoricalData(contract.conid),
    client.getMarketDataSnapshot([contract.conid]),
  ]);
  if (bars.length < 30) {
    throw new Error(`IBKR devolvió histórico insuficiente para ${symbol} (${bars.length} barras)`);
  }

  const latest = bars[bars.length - 1];
  const snapshot = snapshots[0];
  const price = snapshot?.lastPrice && snapshot.lastPrice > 0 ? snapshot.lastPrice : latest.c;
  const previousClose = bars[bars.length - 2]?.c ?? latest.c;
  const indicators = calculateIndicators(
    bars.map((bar) => bar.c),
    bars.map((bar) => bar.h),
    bars.map((bar) => bar.l),
    snapshot?.volume || latest.v || null,
  );
  const change = price - previousClose;
  const signal = generateSignal(indicators, price, symbol);

  return {
    symbol,
    price,
    change,
    changePct: previousClose > 0 ? (change / previousClose) * 100 : 0,
    volume: snapshot?.volume || latest.v || 0,
    high: latest.h,
    low: latest.l,
    open: latest.o,
    previousClose,
    timestamp: new Date().toISOString(),
    indicators,
    signal: signal.type,
    conid: contract.conid,
  };
}

/**
 * Obtiene datos EXCLUSIVAMENTE desde IBKR.
 *
 * No existe fallback a precios locales, simulados o ficticios.
 * Si IBKR no está conectado/autenticado, se devuelve un error.
 */
export async function getConfiguredMarketData(symbol: string) {
  const rows = await db
    .select()
    .from(ibkrConfigTable)
    .where(eq(ibkrConfigTable.id, "singleton"));

  const config = rows[0];

  if (!config?.connected || !config.gatewayUrl) {
    throw new Error(
      "IBKR no está conectado. No existen datos de mercado simulados."
    );
  }

  const client = new IBKRClient(
    config.gatewayUrl,
    config.accountId ?? "",
  );

  const auth = await client.checkAuthStatus();

  if (
    auth.authenticated !== true ||
    auth.established !== true ||
    auth.connected !== true ||
    auth.competing === true
  ) {
    await db
      .update(ibkrConfigTable)
      .set({ connected: false })
      .where(eq(ibkrConfigTable.id, "singleton"));

    throw new Error(
      `Sesión IBKR no operable. authenticated=${auth.authenticated} established=${auth.established} connected=${auth.connected} competing=${auth.competing}`
    );
  }

  try {
    return await getMarketDataFromIBKR(symbol, client);
  } catch (error) {
    await db
      .update(ibkrConfigTable)
      .set({ connected: false })
      .where(eq(ibkrConfigTable.id, "singleton"));

    throw error;
  }
}

export function getWatchlistSymbols(): string[] {
  return SYMBOLS;
}

// Positions come exclusively from IBKR.
// All positions must come directly from the connected IBKR account.

// ─── Autonomous trading loop ───────────────────────────────────────────────

let agentLoopTimer: ReturnType<typeof setTimeout> | null = null;

function parseBrokerAmount(value: unknown): number {
  const parsed = Number(String(value ?? "0").replace(/,/g, "").replace(/[A-Z]$/i, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function pickBrokerAmount(
  summary: Record<string, { amount: number; currency: string }>,
  ...keys: string[]
): number {
  for (const key of keys) {
    const exact = summary[key];
    if (exact !== undefined) return parseBrokerAmount(exact.amount);
    const found = Object.keys(summary).find(name => name.toLowerCase() === key.toLowerCase());
    if (found && summary[found] !== undefined) return parseBrokerAmount(summary[found].amount);
  }
  return 0;
}



async function runAgentCycle(): Promise<void> {
  try {
    const state = await getAgentState();
    if (state.state !== "running") return;

    await db.update(agentConfigTable)
      .set({ updatedAt: new Date() })
      .where(eq(agentConfigTable.id, "singleton"));

    await addLog(
      "info",
      "agent",
      "Agentes IA iniciando análisis autónomo: capital → riesgo → histórico → web → estrategia → positions[] → IBKR",
    );

    /*
     * La IA devuelve TODAS las posiciones finales en positions[].
     *
     * TypeScript NO ejecuta:
     *   70 -> 60 -> 55
     *
     * TypeScript NO decide:
     *   - cantidad de posiciones;
     *   - distribución del capital;
     *   - concentración;
     *   - selección del mejor candidato;
     *   - uso del apalancamiento.
     *
     * Todo eso pertenece al agente IA.
     */
    const ibkrStatus = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
    const ibkr = ibkrStatus[0];

    if (!ibkr?.connected) {
      await addLog("warning", "ibkr", "Ciclo IA omitido: IBKR no está conectado/autenticado.");
      return;
    }

    const plan = await prepareAITradingPlan();

    const positions = Array.isArray(plan.decision.positions)
      ? plan.decision.positions
      : [];

    await addLog(
      "info",
      "risk",
      `Plan IA: capital $${plan.risk.capitalUsd.toFixed(2)} | poder de compra $${plan.risk.buyingPowerUsd.toFixed(2)} | posiciones IA ${positions.length} | apalancamiento disponible ${plan.risk.maxLeverageRatio.toFixed(2)}x`,
      undefined,
      {
        risk: plan.risk,
        positions,
      },
    );

    await addLog(
      "signal",
      "strategy",
      `Veredicto IA: ${plan.decision.decision} | posiciones seleccionadas ${positions.length}`,
      plan.decision.symbol || undefined,
      {
        decision: plan.decision,
        positions,
      },
    );

    /*
     * Si la IA no encontró oportunidades válidas >=55%,
     * no se abre ninguna operación.
     */
    if (
      plan.decision.decision !== "TRADE" ||
      positions.length === 0
    ) {
      await addLog(
        "info",
        "risk",
        `No se enviaron órdenes: ${plan.decision.reasoning}`,
      );
      return;
    }

    /*
     * Verificación REAL de IBKR inmediatamente antes de operar.
     */
    const ibkrRows = await db
      .select()
      .from(ibkrConfigTable)
      .where(eq(ibkrConfigTable.id, "singleton"));

    const ibkrCfg = ibkrRows[0];

    if (!ibkrCfg?.connected || !ibkrCfg.gatewayUrl) {
      await addLog(
        "error",
        "ibkr",
        "NO TRADE: IBKR no está conectado; no se utiliza simulación local.",
      );
      return;
    }

    const client = new IBKRClient(
      ibkrCfg.gatewayUrl,
      ibkrCfg.accountId,
    );

    const auth = await client.checkAuthStatus();

    if (
      auth.authenticated !== true ||
      auth.established !== true ||
      auth.connected !== true ||
      auth.competing === true
    ) {
      await addLog(
        "error",
        "ibkr",
        `NO TRADE: sesión IBKR no operable. authenticated=${auth.authenticated} established=${auth.established} connected=${auth.connected} competing=${auth.competing} ${auth.message ?? ""}`,
        undefined,
        { auth },
      );
      return;
    }

    /*
     * El agente IA ya calculó cuánto capital asignar a cada posición.
     *
     * El motor solamente:
     *   - respeta la asignación IA;
     *   - respeta el poder de compra real disponible;
     *   - respeta las restricciones operativas de IBKR;
     *   - calcula la cantidad fraccionaria necesaria.
     *
     * No vuelve a seleccionar posiciones.
     */
    let remainingCapital = Math.max(
      0,
      Number(plan.risk.capitalUsd),
    );

    let remainingBuyingPower = Math.max(
      0,
      Number(plan.risk.buyingPowerUsd),
    );

    let executedCount = 0;

    /*
     * Ejecutar EXACTAMENTE las posiciones entregadas por la IA,
     * en el mismo orden seleccionado por el agente.
     *
     * No se busca ningún candidato adicional.
     * No se baja de 55%.
     */
    for (const position of positions) {
      if (
        remainingCapital <= ROUND_TRIP_COMMISSION_USD ||
        remainingBuyingPower <= ROUND_TRIP_COMMISSION_USD
      ) {
        await addLog(
          "info",
          "risk",
          "STOP de ejecución: se agotó la capacidad financiera disponible.",
        );
        break;
      }

      const selected = plan.candidates.find(
        candidate => candidate.symbol === position.symbol,
      );

      if (!selected) {
        await addLog(
          "warning",
          "risk",
          `NO TRADE ${position.symbol}: la posición IA no corresponde a un candidato recibido desde IBKR.`,
          position.symbol,
        );
        continue;
      }

      if (
        position.side !== "BUY" &&
        position.side !== "SELL"
      ) {
        await addLog(
          "warning",
          "risk",
          `NO TRADE ${position.symbol}: dirección IA inválida.`,
          position.symbol,
        );
        continue;
      }

      if (
        position.side === "SELL" &&
        !plan.risk.allowShort
      ) {
        await addLog(
          "info",
          "risk",
          `NO TRADE ${position.symbol}: IBKR/cuenta no permite abrir SHORT según las restricciones operativas actuales.`,
          position.symbol,
        );
        continue;
      }

      const allocationUsd = Number(
        position.capitalAllocationUsd,
      );

      const leverageRatio = Number(
        position.leverageRatio,
      );

      if (
        !Number.isFinite(allocationUsd) ||
        allocationUsd <= 0 ||
        !Number.isFinite(leverageRatio) ||
        leverageRatio < 1
      ) {
        await addLog(
          "warning",
          "risk",
          `NO TRADE ${position.symbol}: asignación o apalancamiento IA inválido.`,
          position.symbol,
          { position },
        );
        continue;
      }

      /*
       * La asignación de capital viene de la IA.
       *
       * allocationUsd = capital propio destinado.
       * leverageRatio = multiplicador que la IA justificó.
       * notional = exposición real solicitada.
       */
      const actualCapitalAllocation = Math.min(
        allocationUsd,
        remainingCapital,
      );

      const requestedNotional =
        actualCapitalAllocation * leverageRatio;

      const actualNotional = Math.min(
        requestedNotional,
        remainingBuyingPower,
      );

      const investable =
        actualNotional - ROUND_TRIP_COMMISSION_USD;

      if (investable <= 0) {
        await addLog(
          "info",
          "risk",
          `NO TRADE ${position.symbol}: capital insuficiente después de reservar $${ROUND_TRIP_COMMISSION_USD.toFixed(2)} de comisiones.`,
          position.symbol,
        );
        continue;
      }

      const quantity =
        Math.floor(
          ((investable * 0.98) / selected.price) * 10_000,
        ) / 10_000;

      if (quantity <= 0) {
        await addLog(
          "info",
          "risk",
          `NO TRADE ${position.symbol}: no se pudo calcular cantidad fraccionaria válida.`,
          position.symbol,
        );
        continue;
      }

      const contract = await client.searchContract(
        selected.symbol,
      );

      if (!contract) {
        await addLog(
          "warning",
          "ibkr",
          `NO TRADE: no se encontró contrato para ${selected.symbol}.`,
          selected.symbol,
        );
        continue;
      }

      const entry = selected.price;
      const isBuy = position.side === "BUY";

      /*
       * Las posiciones ya vienen validadas por el orquestador.
       * No se permiten brackets sin protección.
       */
      const stopLossPct = Number(position.stopLossPct);
      const takeProfitPct = Number(position.takeProfitPct);

      if (
        !Number.isFinite(stopLossPct) ||
        stopLossPct <= 0 ||
        !Number.isFinite(takeProfitPct) ||
        takeProfitPct <= 0 ||
        takeProfitPct <= stopLossPct
      ) {
        await addLog(
          "error",
          "risk",
          `NO TRADE ${position.symbol}: SL/TP inválidos. SL=${stopLossPct}% TP=${takeProfitPct}%`,
          position.symbol,
          { position },
        );
        continue;
      }

      const stopLossPrice = Number(
        (
          isBuy
            ? entry * (1 - stopLossPct / 100)
            : entry * (1 + stopLossPct / 100)
        ).toFixed(4),
      );

      const takeProfitPrice = Number(
        (
          isBuy
            ? entry * (1 + takeProfitPct / 100)
            : entry * (1 - takeProfitPct / 100)
        ).toFixed(4),
      );

      const brokerSide = isBuy ? "BUY" : "SELL";
      const dbSide = isBuy ? "buy" : "sell";

      const result = await client.placeBracketOrder({
        conid: contract.conid,
        orderType: "MKT",
        side: brokerSide,
        quantity,
        tif: "GTC",
        referrer: "AEGIS-AI",
        takeProfitPrice,
        stopLossPrice,
      });

      let confirmedOrderId = result.orderId;

      if (result.replyId && !confirmedOrderId) {
        const confirmation =
          await client.confirmOrderReply(result.replyId);

        confirmedOrderId = confirmation.orderId;
      }

      if (!confirmedOrderId) {
        throw new Error(
          `IBKR no devolvió orderId para ${selected.symbol}.`,
        );
      }

      const orderId = String(confirmedOrderId);

      await db.insert(ordersTable).values({
        id: orderId,
        symbol: selected.symbol,
        side: dbSide,
        quantity,
        orderType: "market",
        status: "pending",
        agentGenerated: true,
        strategyId: null,
        stopPrice: stopLossPrice,
        limitPrice: takeProfitPrice,
      });

      const rawProbability = Number(position.probability);

      const probability =
        Number.isFinite(rawProbability) &&
        rawProbability > 0 &&
        rawProbability <= 1
          ? rawProbability * 100
          : rawProbability;

      const expectedNetProfit = Number(
        position.expectedNetProfitUsd,
      );

      await addLog(
        "trade",
        "order",
        `ORDEN IA ENVIADA: ${brokerSide} ${quantity} ${selected.symbol} | prob ${(probability * 100).toFixed(1)}% | asignación $${actualCapitalAllocation.toFixed(4)} | leverage ${leverageRatio.toFixed(2)}x | TP $${takeProfitPrice} | SL $${stopLossPrice} | EV neta $${expectedNetProfit.toFixed(4)}`,
        selected.symbol,
        {
          ibkrOrderId: confirmedOrderId,
          strategy: position.strategyName,
          probability,
          expectedNetProfit,
          capitalAllocationUsd: actualCapitalAllocation,
          capitalAllocationPct: position.capitalAllocationPct,
          leverageRatio,
          notionalUsd: actualNotional,
          openCommission: OPEN_COMMISSION_USD,
          closeCommission: CLOSE_COMMISSION_USD,
          quantity,
          entry,
          side: brokerSide,
          takeProfitPrice,
          stopLossPrice,
        },
      );

      /*
       * Actualizar capacidad restante para las siguientes posiciones
       * seleccionadas por la IA.
       */
      remainingCapital = Math.max(
        0,
        remainingCapital - actualCapitalAllocation,
      );

      remainingBuyingPower = Math.max(
        0,
        remainingBuyingPower - actualNotional,
      );

      executedCount += 1;

      await db.update(agentConfigTable)
        .set({
          tradesCount:
            (state.tradesCount ?? 0) + executedCount,
          updatedAt: new Date(),
        })
        .where(eq(agentConfigTable.id, "singleton"));
    }

    await addLog(
      "info",
      "agent",
      `CICLO IA FINALIZADO: ${executedCount}/${positions.length} posiciones seleccionadas por la IA fueron enviadas a IBKR.`,
      undefined,
      {
        selectedPositions: positions,
        executedCount,
        remainingCapital,
        remainingBuyingPower,
      },
    );
  } catch (err) {
    logger.error(
      { err },
      "Autonomous AI agent cycle failed",
    );

    await addLog(
      "error",
      "agent",
      `Fallo del ciclo IA: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function startAgentLoop(): void {
  const tick = async () => {
    await runAgentCycle();
    // Full autonomous scan (IBKR history + web research + AI strategy/risk) is
    // intentionally every 5 minutes. IBKR bracket orders protect open trades
    // between scans, so we do not repeatedly submit the same entry every 30s.
    agentLoopTimer = setTimeout(tick, 5 * 60_000);
  };
  if (!agentLoopTimer) {
    // Give the server a moment to finish startup; the first autonomous pass may
    // take several minutes because it deliberately performs real research.
    agentLoopTimer = setTimeout(tick, 5_000);
  }
}