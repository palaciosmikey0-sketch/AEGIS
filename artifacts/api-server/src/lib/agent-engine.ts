import { v4 as uuidv4 } from "uuid";
import { db, agentConfigTable, agentLogsTable, ordersTable, strategiesTable, strategyWeightsTable, ibkrConfigTable, riskSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient } from "./ibkr-client";
import { logger } from "./logger";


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

// Strategy 6: Simulated News Sentiment (rotates based on time + symbol)
function strategySentiment(symbol: string): StrategyVote {
  const sentimentScenarios: Record<string, { score: number; reason: string }[]> = {
    AAPL:  [{ score: 1.5, reason: "Noticias positivas: iPhone ventas récord en Asia" }, { score: -1, reason: "Noticias: Competencia china en smartphones" }, { score: 0.5, reason: "Servicios Apple creciendo 18% anual" }],
    MSFT:  [{ score: 2, reason: "Azure cloud ganando cuota a AWS — crecimiento 29%" }, { score: 1, reason: "Copilot IA integrado en Office 365 — adopción masiva" }, { score: -0.5, reason: "Regulación antimonopolio EU en proceso" }],
    NVDA:  [{ score: 3, reason: "Demanda de chips IA disparada — backlog 18 meses" }, { score: -1.5, reason: "Restricciones exportación chips a China" }, { score: 2, reason: "Nuevos contratos datacenter con Amazon y Google" }],
    TSLA:  [{ score: -1, reason: "Bajada precios Tesla en China — márgenes bajo presión" }, { score: 1.5, reason: "Cybertruck entregas superan expectativas" }, { score: -0.5, reason: "Competencia BYD creciendo en Europa" }],
    AMZN:  [{ score: 1, reason: "Prime Day batió récord — $12B en 48 horas" }, { score: 1.5, reason: "AWS AI services crecimiento acelerado" }, { score: 0, reason: "Costos logísticos estables tras reestructuración" }],
    GOOGL: [{ score: 1, reason: "Gemini IA ganando usuarios — competencia a ChatGPT" }, { score: -1, reason: "Juicio antimonopolio buscador — riesgo regulatorio" }, { score: 0.5, reason: "YouTube Shorts monetización superando expectativas" }],
    SPY:   [{ score: 1, reason: "Fed señala pausa en alzas de tasas — mercado optimista" }, { score: -1, reason: "Datos inflación CPI por encima de lo esperado" }, { score: 0.5, reason: "Empleo sólido — soft landing en progreso" }],
    QQQ:   [{ score: 1.5, reason: "Rally tech — IA impulsa valuaciones al alza" }, { score: -1, reason: "Rendimientos bonos suben — presión en growth stocks" }, { score: 0, reason: "Earnings season mixta — sector tecnológico dividido" }],
  };
  const scenarios = sentimentScenarios[symbol] ?? [{ score: 0, reason: "Sin noticias relevantes" }];
  const idx = Math.floor(Date.now() / 120_000) % scenarios.length; // rotates every 2 min
  const { score, reason } = scenarios[idx];
  return { name: "News Sentiment Analysis", score, reason, weight: strategyWeights.sentiment };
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
  symbol?: string
): { type: "buy" | "sell" | "hold"; strength: number; confidence: number; reason: string; leadStrategy: keyof StrategyWeights } {
  const votes: StrategyVote[] = [
    strategyRSI(indicators),
    strategyMACD(indicators),
    strategyBollinger(indicators, currentPrice),
    strategyEMATrend(indicators, currentPrice),
    strategyVolatility(indicators, currentPrice),
    ...(symbol ? [strategySentiment(symbol)] : []),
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
    "ATR Volatility Filter": "atr", "News Sentiment Analysis": "sentiment",
  };
  const leadStrategy = nameToKey[leadVote.name] ?? "rsi";

  return { type, strength, confidence, reason, leadStrategy };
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

// Simulated market data store (in-memory cache)
const marketDataCache: Map<string, { closes: number[]; highs: number[]; lows: number[]; volume: number; lastPrice: number; open: number }> = new Map();

const SYMBOLS = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "SPY", "QQQ", "BRK.B"];

// Asset registry: all symbols the platform knows about, with category and realistic base price
export const ASSET_REGISTRY: Record<string, { category: string; label: string; basePrice: number; volatility: number; decimals: number }> = {
  // ── US Stocks ──────────────────────────────────────────────────────────
  AAPL:    { category: "Acciones EEUU", label: "Apple Inc.",               basePrice: 213,    volatility: 0.022, decimals: 2 },
  MSFT:    { category: "Acciones EEUU", label: "Microsoft Corp.",          basePrice: 415,    volatility: 0.020, decimals: 2 },
  NVDA:    { category: "Acciones EEUU", label: "NVIDIA Corp.",             basePrice: 125,    volatility: 0.035, decimals: 2 },
  TSLA:    { category: "Acciones EEUU", label: "Tesla Inc.",               basePrice: 245,    volatility: 0.042, decimals: 2 },
  AMZN:    { category: "Acciones EEUU", label: "Amazon.com Inc.",          basePrice: 195,    volatility: 0.025, decimals: 2 },
  GOOGL:   { category: "Acciones EEUU", label: "Alphabet Inc.",            basePrice: 175,    volatility: 0.022, decimals: 2 },
  META:    { category: "Acciones EEUU", label: "Meta Platforms",           basePrice: 560,    volatility: 0.028, decimals: 2 },
  "BRK.B": { category: "Acciones EEUU", label: "Berkshire Hathaway B",    basePrice: 445,    volatility: 0.015, decimals: 2 },
  JPM:     { category: "Acciones EEUU", label: "JPMorgan Chase",           basePrice: 210,    volatility: 0.020, decimals: 2 },
  BAC:     { category: "Acciones EEUU", label: "Bank of America",          basePrice: 42,     volatility: 0.025, decimals: 2 },
  JNJ:     { category: "Acciones EEUU", label: "Johnson & Johnson",        basePrice: 155,    volatility: 0.014, decimals: 2 },
  XOM:     { category: "Acciones EEUU", label: "ExxonMobil Corp.",         basePrice: 112,    volatility: 0.025, decimals: 2 },
  // ── ETFs & Indices ─────────────────────────────────────────────────────
  SPY:     { category: "ETFs e Índices", label: "S&P 500 ETF",            basePrice: 545,    volatility: 0.012, decimals: 2 },
  QQQ:     { category: "ETFs e Índices", label: "Nasdaq 100 ETF",         basePrice: 475,    volatility: 0.015, decimals: 2 },
  DIA:     { category: "ETFs e Índices", label: "Dow Jones ETF",          basePrice: 390,    volatility: 0.011, decimals: 2 },
  IWM:     { category: "ETFs e Índices", label: "Russell 2000 ETF",       basePrice: 205,    volatility: 0.018, decimals: 2 },
  VTI:     { category: "ETFs e Índices", label: "Vanguard Total Market",  basePrice: 245,    volatility: 0.012, decimals: 2 },
  GLD:     { category: "ETFs e Índices", label: "Gold ETF (SPDR)",        basePrice: 225,    volatility: 0.012, decimals: 2 },
  // ── Forex ──────────────────────────────────────────────────────────────
  EURUSD:  { category: "Forex",         label: "Euro / Dólar USD",        basePrice: 1.0850, volatility: 0.004, decimals: 5 },
  GBPUSD:  { category: "Forex",         label: "Libra / Dólar USD",       basePrice: 1.2700, volatility: 0.005, decimals: 5 },
  USDJPY:  { category: "Forex",         label: "Dólar USD / Yen Japón",   basePrice: 149.50, volatility: 0.004, decimals: 3 },
  USDCHF:  { category: "Forex",         label: "Dólar USD / Franco Suizo",basePrice: 0.8980, volatility: 0.004, decimals: 5 },
  AUDUSD:  { category: "Forex",         label: "Dólar AUS / Dólar USD",   basePrice: 0.6520, volatility: 0.005, decimals: 5 },
  USDCAD:  { category: "Forex",         label: "Dólar USD / Dólar CAD",   basePrice: 1.3650, volatility: 0.004, decimals: 5 },
  EURGBP:  { category: "Forex",         label: "Euro / Libra",            basePrice: 0.8540, volatility: 0.003, decimals: 5 },
  USDBRL:  { category: "Forex",         label: "Dólar USD / Real Brasil", basePrice: 4.9800, volatility: 0.007, decimals: 4 },
  USDMXN:  { category: "Forex",         label: "Dólar USD / Peso México", basePrice: 17.150, volatility: 0.006, decimals: 4 },
  USDCOP:  { category: "Forex",         label: "Dólar USD / Peso Colombia",basePrice: 3980.0, volatility: 0.006, decimals: 2 },
  // ── Commodities / Metales ──────────────────────────────────────────────
  XAUUSD:  { category: "Materias Primas", label: "Oro (Gold Spot)",       basePrice: 2320,   volatility: 0.010, decimals: 2 },
  XAGUSD:  { category: "Materias Primas", label: "Plata (Silver Spot)",   basePrice: 27.50,  volatility: 0.018, decimals: 3 },
  XPTUSD:  { category: "Materias Primas", label: "Platino (Platinum)",    basePrice: 980,    volatility: 0.015, decimals: 2 },
  CL:      { category: "Materias Primas", label: "Petróleo Crudo (WTI)",  basePrice: 78.50,  volatility: 0.020, decimals: 2 },
  NG:      { category: "Materias Primas", label: "Gas Natural",           basePrice: 2.85,   volatility: 0.030, decimals: 3 },
  HG:      { category: "Materias Primas", label: "Cobre (Copper)",        basePrice: 4.20,   volatility: 0.018, decimals: 4 },
  // ── Crypto ─────────────────────────────────────────────────────────────
  BTCUSD:  { category: "Criptomonedas",  label: "Bitcoin / USD",          basePrice: 64000,  volatility: 0.045, decimals: 2 },
  ETHUSD:  { category: "Criptomonedas",  label: "Ethereum / USD",         basePrice: 3400,   volatility: 0.050, decimals: 2 },
  SOLUSD:  { category: "Criptomonedas",  label: "Solana / USD",           basePrice: 145,    volatility: 0.060, decimals: 2 },
  XRPUSD:  { category: "Criptomonedas",  label: "Ripple XRP / USD",       basePrice: 0.52,   volatility: 0.055, decimals: 5 },
};

export function getAssetInfo(symbol: string) {
  return ASSET_REGISTRY[symbol] ?? { category: "Otro", label: symbol, basePrice: 100, volatility: 0.025, decimals: 2 };
}

function initMarketData(symbol: string): void {
  if (marketDataCache.has(symbol)) return;

  const asset = getAssetInfo(symbol);
  const base = asset.basePrice;
  const vol = asset.volatility;

  // Generate 200 days of simulated price history
  const closes: number[] = [];
  const highs: number[] = [];
  const lows: number[] = [];
  let price = base * (0.80 + Math.random() * 0.15);
  for (let i = 0; i < 200; i++) {
    const change = (Math.random() - 0.48) * price * vol;
    price = Math.max(0.0001, price + change);
    const high = price * (1 + Math.random() * vol * 0.5);
    const low  = price * (1 - Math.random() * vol * 0.5);
    closes.push(price);
    highs.push(high);
    lows.push(low);
  }

  marketDataCache.set(symbol, {
    closes,
    highs,
    lows,
    volume: Math.floor(500_000 + Math.random() * 50_000_000),
    lastPrice: closes[closes.length - 1],
    open: closes[closes.length - 2] ?? closes[closes.length - 1],
  });
}

export function getMarketDataForSymbol(symbol: string) {
  initMarketData(symbol);
  const data = marketDataCache.get(symbol)!;

  // Tick price slightly each call
  const tick = (Math.random() - 0.49) * data.lastPrice * 0.001;
  data.lastPrice = Math.max(1, data.lastPrice + tick);
  data.closes[data.closes.length - 1] = data.lastPrice;
  if (data.lastPrice > data.highs[data.highs.length - 1]) {
    data.highs[data.highs.length - 1] = data.lastPrice;
  }
  if (data.lastPrice < data.lows[data.lows.length - 1]) {
    data.lows[data.lows.length - 1] = data.lastPrice;
  }

  const prevClose = data.closes[data.closes.length - 2] ?? data.open;
  const change = data.lastPrice - prevClose;
  const changePct = (change / prevClose) * 100;

  const indicators = calculateIndicators(data.closes, data.highs, data.lows, data.volume);
  const signal = generateSignal(indicators, data.lastPrice);

  return {
    symbol,
    price: parseFloat(data.lastPrice.toFixed(2)),
    change: parseFloat(change.toFixed(2)),
    changePct: parseFloat(changePct.toFixed(3)),
    volume: data.volume,
    high: parseFloat(Math.max(...data.closes.slice(-1), data.highs[data.highs.length - 1]).toFixed(2)),
    low: parseFloat(Math.min(...data.closes.slice(-1), data.lows[data.lows.length - 1]).toFixed(2)),
    open: parseFloat(data.open.toFixed(2)),
    previousClose: parseFloat(prevClose.toFixed(2)),
    timestamp: new Date().toISOString(),
    indicators,
    signal: signal.type,
  };
}

export function getWatchlistSymbols(): string[] {
  return SYMBOLS;
}

// Simulated positions store
const positionsCache: Map<string, {
  id: string; symbol: string; quantity: number; avgCost: number; assetType: "STK";
}> = new Map();

export function getSimulatedPositions() {
  // Initialize some paper trading positions if empty
  if (positionsCache.size === 0) {
    const defaultPositions = [
      { symbol: "AAPL", quantity: 50, avgCost: 198.5 },
      { symbol: "MSFT", quantity: 20, avgCost: 400.25 },
      { symbol: "NVDA", quantity: 80, avgCost: 115.0 },
      { symbol: "SPY", quantity: 30, avgCost: 530.0 },
    ];
    for (const p of defaultPositions) {
      positionsCache.set(p.symbol, { id: uuidv4(), ...p, assetType: "STK" });
    }
  }

  return Array.from(positionsCache.values()).map(pos => {
    const market = getMarketDataForSymbol(pos.symbol);
    const marketValue = pos.quantity * market.price;
    const cost = pos.quantity * pos.avgCost;
    const unrealizedPnl = marketValue - cost;
    const unrealizedPnlPct = (unrealizedPnl / cost) * 100;
    return {
      ...pos,
      currentPrice: market.price,
      marketValue: parseFloat(marketValue.toFixed(2)),
      unrealizedPnl: parseFloat(unrealizedPnl.toFixed(2)),
      unrealizedPnlPct: parseFloat(unrealizedPnlPct.toFixed(3)),
      currency: "USD",
      dayPnl: parseFloat((market.change * pos.quantity).toFixed(2)),
    };
  });
}

export function addPosition(symbol: string, quantity: number, price: number): void {
  const existing = positionsCache.get(symbol);
  if (existing) {
    const newQty = existing.quantity + quantity;
    const newCost = (existing.avgCost * existing.quantity + price * quantity) / newQty;
    existing.quantity = newQty;
    existing.avgCost = newCost;
  } else {
    positionsCache.set(symbol, { id: uuidv4(), symbol, quantity, avgCost: price, assetType: "STK" });
  }
}

export function removePosition(symbol: string, quantity: number): void {
  const existing = positionsCache.get(symbol);
  if (!existing) return;
  existing.quantity -= quantity;
  if (existing.quantity <= 0) positionsCache.delete(symbol);
}

// ─── Autonomous trading loop ───────────────────────────────────────────────

const TRADE_SYMBOLS = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "SPY", "QQQ"];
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

function calculateOrderQuantity(capital: number, price: number, fractional: boolean): number {
  if (!Number.isFinite(capital) || capital <= 0 || !Number.isFinite(price) || price <= 0) return 0;
  // Leave a small buffer for market movement and commissions. Never use Math.max(1):
  // that was the bug that turned a $4 account into 100+ share orders.
  const raw = (capital * 0.95) / price;
  if (fractional) return Math.floor(raw * 10_000) / 10_000;
  return Math.floor(raw);
}

async function runAgentCycle(): Promise<void> {
  try {
    const state = await getAgentState();
    if (state.state !== "running") return;

    // Get active strategies
    const strategies = await db.select().from(strategiesTable).where(eq(strategiesTable.enabled, true));
    if (strategies.length === 0) {
      await addLog("info", "agent", "No active strategies — enable a strategy to start trading");
      return;
    }

    const [riskRows, ibkrRows] = await Promise.all([
      db.select().from(riskSettingsTable).where(eq(riskSettingsTable.id, "singleton")),
      db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton")),
    ]);
    const risk = riskRows[0];
    const ibkrCfg = ibkrRows[0];
    const capitalLimit = Number(risk?.capitalAllocationUsd ?? 4);
    const fractionalShares = risk?.fractionalSharesEnabled ?? true;

    if (!Number.isFinite(capitalLimit) || capitalLimit <= 0) {
      await addLog("warning", "risk", "Agente detenido: el capital objetivo debe ser mayor que $0");
      return;
    }

    const isBrokerConnected = !!(
      ibkrCfg?.connected &&
      ibkrCfg.gatewayUrl &&
      (ibkrCfg.mode === "live" || ibkrCfg.gatewayUrl !== "https://localhost:5000")
    );
    const isLiveMode = ibkrCfg?.mode === "live";
    let ibkrClient: IBKRClient | null = null;
    let cycleBudget = capitalLimit;
    const brokerPositions = new Map<string, number>();

    if (isBrokerConnected) {
      try {
        ibkrClient = new IBKRClient(ibkrCfg.gatewayUrl, ibkrCfg.accountId);
        const [summary, positions] = await Promise.all([
          ibkrClient.getAccountSummary(),
          ibkrClient.getPositions(),
        ]);
        const buyingPower = pickBrokerAmount(summary, "buyingpower", "availablefunds", "totalcashvalue");
        if (buyingPower <= 0) {
          await addLog("warning", "risk", "Operación omitida: IBKR no reportó poder de compra disponible");
          return;
        }
        cycleBudget = Math.min(capitalLimit, buyingPower);
        for (const position of positions) {
          const symbol = position.ticker ?? position.contractDesc;
          if (symbol) brokerPositions.set(symbol, Number(position.position) || 0);
        }
      } catch (err) {
        logger.error({ err }, "Unable to read IBKR account before agent cycle");
        await addLog("error", "ibkr", `Operación omitida: no se pudo leer saldo o posiciones de IBKR — ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    } else if (isLiveMode) {
      // LIVE must never silently fall back to the local paper simulator.
      await addLog("error", "ibkr", "Operación omitida: el modo LIVE no está conectado al gateway de IBKR");
      return;
    }

    // Analyze 2 random symbols per cycle, sharing one capital budget.
    const shuffled = [...TRADE_SYMBOLS].sort(() => Math.random() - 0.5).slice(0, 2);
    let remainingBudget = cycleBudget;

    for (const symbol of shuffled) {
      const market = getMarketDataForSymbol(symbol);

      // Evaluate past trade performance before generating new signal
      updateStrategyPerformance(symbol, market.price);

      const signal = generateSignal(market.indicators, market.price, symbol);
      const weights = getStrategyWeights();
      const topWeight = Math.max(...Object.values(weights));
      const leadKey = (Object.entries(weights).find(([, v]) => v === topWeight)?.[0] ?? "rsi") as keyof typeof weights;

      await addLog("signal", "strategy",
        `[${signal.leadStrategy.toUpperCase()}] ${symbol}: ${signal.type.toUpperCase()} — ${signal.reason}`,
        symbol, { confidence: signal.confidence, strength: signal.strength, weights }
      );

      // Execute trade if signal is actionable
      if (signal.type !== "hold" && signal.confidence >= 0.6) {
        const strategy = strategies[Math.floor(Math.random() * strategies.length)];
        const side = signal.type;

        const brokerPosition = brokerPositions.get(symbol);
        const simulatedPosition = positionsCache.get(symbol)?.quantity ?? 0;
        const availablePosition = isBrokerConnected ? (brokerPosition ?? 0) : simulatedPosition;
        if (side === "sell" && availablePosition <= 0) {
          await addLog("info", "risk", `Sin posición en ${symbol} — venta omitida`, symbol);
          continue;
        }

        const quantity = side === "sell"
          ? (fractionalShares
            ? Math.abs(availablePosition)
            : Math.floor(Math.abs(availablePosition)))
          : calculateOrderQuantity(remainingBudget, market.price, fractionalShares);
        const tradeQty = side === "sell"
          ? Math.min(quantity, Math.abs(availablePosition))
          : quantity;
        if (tradeQty <= 0) continue;

        let orderStatus: "filled" | "pending" = "pending";
        let ibkrOrderId: number | undefined;

        if (ibkrClient && ibkrCfg) {
          try {
            const contract = await ibkrClient.searchContract(symbol);
            if (contract) {
              const result = await ibkrClient.placeOrder({
                conid: contract.conid,
                orderType: "MKT",
                side: side === "buy" ? "BUY" : "SELL",
                quantity: tradeQty,
                tif: "DAY",
                referrer: "AEGIS-Agent",
              });
              if (result.replyId && !result.orderId) {
                await ibkrClient.confirmOrderReply(result.replyId);
              }
              ibkrOrderId = result.orderId;
              orderStatus = "pending"; // IBKR fills asynchronously
              await addLog("trade", "order",
                `LIVE ${side === "buy" ? "COMPRA" : "VENTA"} ${tradeQty} ${symbol} @ mercado — enviado a IBKR [confianza: ${(signal.confidence * 100).toFixed(0)}%]`,
                symbol, { ibkrOrderId, side, quantity: tradeQty, strategyId: strategy.id, leadStrategy: signal.leadStrategy }
              );
              if (side === "buy") remainingBudget = Math.max(0, remainingBudget - tradeQty * market.price);
            } else {
              await addLog("info", "agent", `Contrato no encontrado en IBKR para ${symbol} — orden omitida`, symbol);
              continue;
            }
          } catch (err) {
            logger.error({ err, symbol }, "IBKR live order placement failed in agent loop");
            await addLog("error", "order", `Error al enviar orden LIVE a IBKR para ${symbol}: ${err instanceof Error ? err.message : String(err)}`, symbol);
            continue;
          }
        } else {
          // Paper mode: simulate immediate fill
          orderStatus = "filled";
          const orderId = uuidv4();
          await db.insert(ordersTable).values({
            id: orderId, symbol, side, quantity: tradeQty, orderType: "market",
            status: "filled", filledPrice: market.price, filledQuantity: tradeQty,
            filledAt: new Date(), agentGenerated: true, strategyId: strategy.id,
          });
          if (side === "buy") addPosition(symbol, tradeQty, market.price);
          else removePosition(symbol, tradeQty);
          if (side === "buy") remainingBudget = Math.max(0, remainingBudget - tradeQty * market.price);
          await addLog("trade", "order",
            `[PAPER] ${side === "buy" ? "COMPRA" : "VENTA"} ${tradeQty} ${symbol} @ $${market.price.toFixed(2)} — ${strategy.name} [confianza: ${(signal.confidence * 100).toFixed(0)}%]`,
            symbol, { side, quantity: tradeQty, price: market.price, strategyId: strategy.id, leadStrategy: signal.leadStrategy }
          );
        }

        // Track trade for performance evaluation
        lastTradePrice.set(symbol, { price: market.price, side, leadStrategy: signal.leadStrategy });

        await db.update(agentConfigTable)
          .set({ tradesCount: (state.tradesCount ?? 0) + 1, updatedAt: new Date() })
          .where(eq(agentConfigTable.id, "singleton"));
      }
    }
  } catch (err) {
    logger.error({ err }, "Agent cycle error");
  }
}

export function startAgentLoop(): void {
  const tick = async () => {
    await runAgentCycle();
    agentLoopTimer = setTimeout(tick, 30_000); // every 30 seconds
  };
  if (!agentLoopTimer) {
    agentLoopTimer = setTimeout(tick, 5_000); // first run after 5s
  }
}
