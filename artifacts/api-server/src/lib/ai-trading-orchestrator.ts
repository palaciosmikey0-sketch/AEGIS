import { db, ibkrConfigTable, riskSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient, type IBKRHistoricalBar } from "./ibkr-client";
import { logger } from "./logger";

export const OPEN_COMMISSION_USD = 0.35;
export const CLOSE_COMMISSION_USD = 0.35;
export const ROUND_TRIP_COMMISSION_USD = OPEN_COMMISSION_USD + CLOSE_COMMISSION_USD;
export const MIN_AI_PROBABILITY = 0.70;

const DEFAULT_MODEL = process.env.OPENAI_AGENT_MODEL || "gpt-5.1";
const DEFAULT_UNIVERSE = [
  "HTZ", "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META",
  "SPY", "QQQ", "IWM", "BAC", "XOM", "GLD",
];

export interface DynamicRiskPlan {
  capitalUsd: number;
  buyingPowerUsd: number;
  capitalPerCycleUsd: number;
  maxPositionSizePct: number;
  maxDailyLossPct: number;
  maxOpenPositions: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxLeverageRatio: number;
  fractionalSharesEnabled: boolean;
  allowShort: boolean;
  minimumProbability: number;
  commissionOpenUsd: number;
  commissionCloseUsd: number;
  reason: string;
}

export interface QuantCandidate {
  symbol: string;
  price: number;
  trendScore: number;
  trend: "bullish" | "bearish" | "mixed";
  return20dPct: number;
  return60dPct: number;
  high52w: number;
  low52w: number;
  distanceToHighPct: number;
  distanceToLowPct: number;
  volatility20Pct: number;
  conditionalSamples: number;
  historicalWinProbability: number;
  averageForward5dPct: number;
  averageFavorable5dPct: number;
  averageAdverse5dPct: number;
  indicators: {
    rsi: number | null;
    ema20: number | null;
    ema50: number | null;
    sma200: number | null;
    atrPct: number | null;
  };
  bars: IBKRHistoricalBar[];
}

export interface AITradeDecision {
  decision: "TRADE" | "NO_TRADE";
  symbol: string;
  side: "BUY" | "SELL" | "HOLD";
  probability: number;
  expectedReturnPct: number;
  expectedNetProfitUsd: number;
  stopLossPct: number;
  takeProfitPct: number;
  strategyName: string;
  strategyDescription: string;
  reasoning: string;
  riskReasoning: string;
}

export interface AIPrepareResult {
  risk: DynamicRiskPlan;
  candidates: QuantCandidate[];
  decision: AITradeDecision;
  researchSummary: string;
}

function pct(a: number, b: number): number {
  return b === 0 ? 0 : ((a - b) / b) * 100;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

function std(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map(v => (v - m) ** 2)));
}

function sma(values: number[], period: number, endExclusive = values.length): number | null {
  if (endExclusive < period) return null;
  return mean(values.slice(endExclusive - period, endExclusive));
}

function ema(values: number[], period: number, endExclusive = values.length): number | null {
  if (endExclusive < period) return null;
  const k = 2 / (period + 1);
  let value = mean(values.slice(0, period));
  for (let i = period; i < endExclusive; i++) value = values[i] * k + value * (1 - k);
  return value;
}

function rsi(values: number[], period = 14, endExclusive = values.length): number | null {
  if (endExclusive < period + 1) return null;
  const changes = values.slice(1, endExclusive).map((v, i) => v - values[i]);
  const recent = changes.slice(-period);
  const gains = recent.map(v => Math.max(0, v));
  const losses = recent.map(v => Math.max(0, -v));
  const avgGain = mean(gains);
  const avgLoss = mean(losses);
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function atrPct(bars: IBKRHistoricalBar[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const current = bars[i];
    const previous = bars[i - 1];
    trs.push(Math.max(
      current.h - current.l,
      Math.abs(current.h - previous.c),
      Math.abs(current.l - previous.c),
    ));
  }
  const atr = mean(trs.slice(-period));
  return bars.at(-1)!.c > 0 ? (atr / bars.at(-1)!.c) * 100 : null;
}

function regressionSlopePct(values: number[]): number {
  if (values.length < 2) return 0;
  const n = values.length;
  const xMean = (n - 1) / 2;
  const yMean = mean(values);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xMean) * (values[i] - yMean);
    den += (i - xMean) ** 2;
  }
  const slope = den ? num / den : 0;
  return yMean ? (slope * 100) / yMean : 0;
}

function analyzeHistory(symbol: string, bars: IBKRHistoricalBar[]): QuantCandidate {
  const closes = bars.map(b => b.c);
  const latest = closes.at(-1)!;
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const sma200 = sma(closes, 200);
  const currentRsi = rsi(closes);
  const currentAtrPct = atrPct(bars);
  const last20 = closes.slice(-20);
  const returns20 = last20.length > 1 ? last20.slice(1).map((v, i) => pct(v, last20[i])) : [];
  const vol20 = std(returns20) * Math.sqrt(252);
  const high52w = Math.max(...closes.slice(-252));
  const low52w = Math.min(...closes.slice(-252));
  const trendSlope = regressionSlopePct(closes.slice(-60));

  const bullishNow = ema20 !== null && ema50 !== null && latest > ema50 && ema20 > ema50;
  const bearishNow = ema20 !== null && ema50 !== null && latest < ema50 && ema20 < ema50;
  const trend: QuantCandidate["trend"] = bullishNow ? "bullish" : bearishNow ? "bearish" : "mixed";
  const trendScore = Math.max(-1, Math.min(1,
    (bullishNow ? 0.45 : bearishNow ? -0.45 : 0) +
    (sma200 !== null ? (latest > sma200 ? 0.25 : -0.25) : 0) +
    Math.max(-0.30, Math.min(0.30, trendSlope / 0.5)),
  ));

  // Historical probability is conditional on a technical setup similar
  // to the current signal, rather than only on a broad bullish/bearish regime.
  const wins: number[] = [];
  const forwardReturns: number[] = [];
  const favorable: number[] = [];
  const adverse: number[] = [];

  const currentBbMiddle = sma(closes, 20);
  const currentBbStd = std(closes.slice(-20));
  const currentBbLower = currentBbMiddle !== null
    ? currentBbMiddle - 2 * currentBbStd
    : null;
  const currentBbUpper = currentBbMiddle !== null
    ? currentBbMiddle + 2 * currentBbStd
    : null;

  const currentBbPosition =
    currentBbLower !== null && currentBbUpper !== null && currentBbUpper !== currentBbLower
      ? (latest - currentBbLower) / (currentBbUpper - currentBbLower)
      : 0.5;

  const currentOversold = currentRsi !== null && currentRsi <= 30;
  const currentOverbought = currentRsi !== null && currentRsi >= 70;
  const currentMacdProxy =
    ema20 !== null && ema50 !== null ? ema20 - ema50 : 0;

  const start = Math.max(55, closes.length - 252);

  for (let i = start; i < closes.length - 5; i++) {
    const historicalCloses = closes.slice(0, i + 1);
    const historicalBars = bars.slice(0, i + 1);

    const e20 = ema(historicalCloses, 20);
    const e50 = ema(historicalCloses, 50);
    const s200 = sma(historicalCloses, 200);
    const rsiValue = rsi(historicalCloses);
    const c = closes[i];

    if (rsiValue === null || e20 === null || e50 === null) continue;

    const historicalMiddle = sma(historicalCloses, 20);
    const historicalStd = std(historicalCloses.slice(-20));

    if (historicalMiddle === null) continue;

    const lower = historicalMiddle - 2 * historicalStd;
    const upper = historicalMiddle + 2 * historicalStd;

    const bbPosition =
      upper !== lower ? (c - lower) / (upper - lower) : 0.5;

    const historicalMacdProxy = e20 - e50;

    const bullish =
      c > e50 &&
      e20 > e50 &&
      (s200 === null || c > s200);

    const bearish =
      c < e50 &&
      e20 < e50 &&
      (s200 === null || c < s200);

    const historicalTrend: QuantCandidate["trend"] =
      bullish ? "bullish" : bearish ? "bearish" : "mixed";

    // Match the current market regime.
    if (historicalTrend !== trend) continue;

    // Match the important RSI state.
    const rsiMatch =
      currentOversold
        ? rsiValue <= 35
        : currentOverbought
          ? rsiValue >= 65
          : Math.abs(rsiValue - (currentRsi ?? 50)) <= 12;

    if (!rsiMatch) continue;

    // Match Bollinger location. Extreme lower/upper positions are treated
    // separately from neutral positions.
    const bbMatch =
      currentBbPosition <= 0.20
        ? bbPosition <= 0.30
        : currentBbPosition >= 0.80
          ? bbPosition >= 0.70
          : Math.abs(bbPosition - currentBbPosition) <= 0.20;

    if (!bbMatch) continue;

    // Match the direction of short-term momentum.
    const macdDirectionMatch =
      currentMacdProxy >= 0
        ? historicalMacdProxy >= 0
        : historicalMacdProxy <= 0;

    if (!macdDirectionMatch) continue;

    const future = closes.slice(i + 1, i + 6);
    if (future.length < 5) continue;

    const forward = pct(future.at(-1)!, c);

    wins.push(forward > 0 ? 1 : 0);
    forwardReturns.push(forward);

    const futureBars = historicalBars.length === bars.length
      ? bars.slice(i + 1, i + 6)
      : bars.slice(i + 1, i + 6);

    favorable.push(
      pct(Math.max(...futureBars.map(b => b.h)), c),
    );

    adverse.push(
      pct(Math.min(...futureBars.map(b => b.l)), c),
    );
  }

  // Bayesian-style shrinkage prevents tiny samples from producing
  // unrealistically high probabilities.
  const priorStrength = 12;
  const rawWinRate = wins.length ? mean(wins) : 0.5;
  const shrunkWinRate =
    (wins.length * rawWinRate + priorStrength * 0.5) /
    (wins.length + priorStrength);

  return {
    symbol,
    price: latest,
    trendScore,
    trend,
    return20dPct: pct(latest, closes[Math.max(0, closes.length - 21)] ?? latest),
    return60dPct: pct(latest, closes[Math.max(0, closes.length - 61)] ?? latest),
    high52w,
    low52w,
    distanceToHighPct: pct(latest, high52w),
    distanceToLowPct: pct(latest, low52w),
    volatility20Pct: vol20,
    conditionalSamples: wins.length,
    historicalWinProbability: shrunkWinRate,
    averageForward5dPct: mean(forwardReturns),
    averageFavorable5dPct: mean(favorable),
    averageAdverse5dPct: mean(adverse),
    indicators: {
      rsi: currentRsi,
      ema20,
      ema50,
      sma200,
      atrPct: currentAtrPct,
    },
    bars,
  };
}

function buildDynamicRiskPlan(capitalUsd: number, buyingPowerUsd: number): DynamicRiskPlan {
  const capital = Math.max(0, Math.min(capitalUsd, buyingPowerUsd > 0 ? buyingPowerUsd : capitalUsd));
  const maxOpenPositions = capital < 10 ? 1 : capital < 25 ? 2 : capital < 50 ? 3 : capital < 100 ? 5 : 10;
  const maxPositionSizePct = capital < 10 ? 100 : capital < 25 ? 50 : capital < 50 ? 33 : capital < 100 ? 25 : 15;
  const maxDailyLossPct = capital < 10 ? 20 : capital < 25 ? 10 : 5;
  return {
    capitalUsd: capital,
    buyingPowerUsd,
    capitalPerCycleUsd: capital,
    maxPositionSizePct,
    maxDailyLossPct,
    maxOpenPositions,
    stopLossPct: capital < 10 ? 8 : capital < 25 ? 6 : 4,
    takeProfitPct: capital < 10 ? 16 : capital < 25 ? 12 : 8,
    maxLeverageRatio: 1,
    fractionalSharesEnabled: true,
    allowShort: false,
    minimumProbability: MIN_AI_PROBABILITY,
    commissionOpenUsd: OPEN_COMMISSION_USD,
    commissionCloseUsd: CLOSE_COMMISSION_USD,
    reason: `Plan generado dinámicamente con capital actual $${capital.toFixed(2)}; no usa el antiguo límite fijo de $4.`,
  };
}

async function openAIResponse(input: unknown): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("Falta OPENAI_API_KEY");

  const model = process.env.OPENAI_AGENT_MODEL || "gpt-5.1";

  const response = await fetch(
    "https://api.openai.com/v1/responses",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        store: false,
        input: [
          {
            role: "system",
            content: [
              {
                type: "input_text",
                text: "Responde exactamente a la solicitud entregada. Cuando se solicite JSON, devuelve exclusivamente JSON válido.",
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: typeof input === "string" ? input : JSON.stringify(input),
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    },
  );

  if (!response.ok) {
    throw new Error(
      `OpenAI Responses API ${response.status}: ${(await response.text()).slice(0, 500)}`,
    );
  }

  const data = await response.json() as {
    output_text?: string;
  };

  const text = data.output_text?.trim();

  if (!text) throw new Error("OpenAI no devolvió texto");

  return text;
}

async function geminiResponse(input: unknown): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("Falta GEMINI_API_KEY");

  const model = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: typeof input === "string" ? input : JSON.stringify(input),
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();

    logger.error(
      {
        provider: "gemini",
        model,
        status: response.status,
        errorBody: errorText.slice(0, 1000),
      },
      "GEMINI_GENERATION_FAILED",
    );

    throw new Error(
      `Gemini API ${response.status}: ${errorText.slice(0, 500)}`,
    );
  }

  const data = await response.json() as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
  };

  const text = data.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "")
    .join("")
    .trim();

  if (!text) throw new Error("Gemini no devolvió texto");

  return text;
}

async function aiResponse(input: unknown): Promise<string> {
  const openAIKey = process.env.OPENAI_API_KEY;

  if (openAIKey) {
    try {
      const text = await openAIResponse(input);

      logger.info("AI response completed with OpenAI");
      return text;
    } catch (error) {
      logger.warn(
        { err: error },
        "OpenAI response failed; falling back to Gemini",
      );
    }
  } else {
    logger.warn("OPENAI_API_KEY no está configurada; usando Gemini");
  }

  return geminiResponse(input);
}

async function researchNews(candidates: QuantCandidate[]): Promise<string> {
  const compact = candidates.map(c => ({
    symbol: c.symbol,
    trend: c.trend,
    price: c.price,
    return20dPct: c.return20dPct,
    return60dPct: c.return60dPct,
    distanceToHighPct: c.distanceToHighPct,
    historicalWinProbability: c.historicalWinProbability,
  }));

  const prompt = [
    "Eres el agente de investigación de mercado de un sistema de trading.",
    "Analiza información reciente y relevante que pueda cambiar la probabilidad de una operación de corto plazo.",
    "Busca resultados, guidance, noticias corporativas, eventos, regulaciones, contratos, catalizadores y riesgos.",
    "No inventes hechos.",
    "Distingue claramente información confirmada de especulación.",
    "Devuelve un resumen breve por símbolo y una conclusión global.",
    "No decidas todavía la orden.",
    JSON.stringify(compact),
  ].join("\\n");

  return aiResponse(prompt);
}

async function decideTrade(
  candidates: QuantCandidate[],
  risk: DynamicRiskPlan,
  researchSummary: string,
): Promise<AITradeDecision> {
  const compact = candidates.map(c => ({
    symbol: c.symbol,
    price: c.price,
    trend: c.trend,
    trendScore: c.trendScore,
    return20dPct: c.return20dPct,
    return60dPct: c.return60dPct,
    high52w: c.high52w,
    low52w: c.low52w,
    distanceToHighPct: c.distanceToHighPct,
    distanceToLowPct: c.distanceToLowPct,
    volatility20Pct: c.volatility20Pct,
    conditionalSamples: c.conditionalSamples,
    historicalWinProbability: c.historicalWinProbability,
    averageForward5dPct: c.averageForward5dPct,
    averageFavorable5dPct: c.averageFavorable5dPct,
    averageAdverse5dPct: c.averageAdverse5dPct,
    indicators: c.indicators,
  }));

  const prompt = [
    "Eres el agente jefe de estrategia y riesgo de un sistema de trading autónomo.",
    `La probabilidad mínima obligatoria es ${MIN_AI_PROBABILITY * 100}%.`,
    "Nunca recomiendes operar por debajo de esa probabilidad.",
    "La probabilidad debe estar sustentada por la evidencia histórica entregada.",
    "Debes exigir expectativa matemática neta positiva después de $0.35 de apertura + $0.35 de cierre.",
    "Si la evidencia es insuficiente, devuelve NO_TRADE.",
    "No prometas certeza. probability es una estimación estadística, no una garantía.",
    `Capital disponible: $${risk.capitalUsd.toFixed(2)}.`,
    `Máximo de posiciones: ${risk.maxOpenPositions}.`,
    `Tamaño máximo por posición: ${risk.maxPositionSizePct}%.`,
    `SL de referencia: ${risk.stopLossPct}%.`,
    `TP de referencia: ${risk.takeProfitPct}%.`,
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido con exactamente estas propiedades:",
    "decision, symbol, side, probability, expectedReturnPct, expectedNetProfitUsd, stopLossPct, takeProfitPct, strategyName, strategyDescription, reasoning, riskReasoning.",
    "",
    JSON.stringify({
      risk,
      candidates: compact,
      webResearch: researchSummary,
    }),
  ].join("\\n");

  let text: string;

  try {
    text = await aiResponse(prompt);
  } catch (error) {
    logger.warn(
      { err: error },
      "OpenAI and Gemini unavailable; returning safe NO_TRADE",
    );

    return {
      decision: "NO_TRADE",
      symbol: "",
      side: "HOLD",
      probability: 0,
      expectedReturnPct: 0,
      expectedNetProfitUsd: 0,
      stopLossPct: risk.stopLossPct,
      takeProfitPct: risk.takeProfitPct,
      strategyName: "SAFE_NO_TRADE",
      strategyDescription:
        "No se ejecuta ninguna operación porque los proveedores de IA no están disponibles.",
      reasoning:
        "OpenAI y Gemini no están disponibles temporalmente. El sistema no inventa una decisión de trading.",
      riskReasoning:
        "Protección de capital activada: sin confirmación válida de IA no se permite abrir una posición.",
    };
  }

  const cleaned = text
    .trim()
    .replace(/^`(?:json)?\s*/i, "")
    .replace(/\s*`$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned) as AITradeDecision;
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");

    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(
          cleaned.slice(firstBrace, lastBrace + 1),
        ) as AITradeDecision;
      } catch {
        // continúa al error final
      }
    }

    throw new Error(
      `Gemini devolvió JSON inválido: ${cleaned.slice(0, 500)}`,
    );
  }

  try {
    return JSON.parse(cleaned) as AITradeDecision;
  } catch {
    throw new Error(`Gemini devolvió JSON inválido: ${cleaned.slice(0, 500)}`);
  }
}

async function getConnectedIBKR(): Promise<{
  client: IBKRClient;
  config: typeof ibkrConfigTable.$inferSelect;
}> {
  const rows = await db
    .select()
    .from(ibkrConfigTable)
    .where(eq(ibkrConfigTable.id, "singleton"));

  const config = rows[0];

  if (!config?.gatewayUrl) {
    throw new Error("IBKR no tiene Gateway configurado");
  }

  const client = new IBKRClient(config.gatewayUrl, config.accountId);

  // Verificación real de conectividad:
  // /iserver/accounts está respondiendo correctamente en el Gateway.
  try {
    const accounts = await client.getAccounts();

    if (!accounts || accounts.length === 0) {
      throw new Error("IBKR Gateway respondió pero no devolvió cuentas");
    }

    const accountId = config.accountId || accounts[0];

    if (!accounts.includes(accountId)) {
      throw new Error(
        `La cuenta configurada ${accountId} no está disponible en IBKR`
      );
    }
  } catch (err) {
    throw new Error(
      `IBKR Gateway no responde correctamente: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  return { client, config };
}

export async function prepareAITradingPlan(): Promise<AIPrepareResult> {
  const { client } = await getConnectedIBKR();
  const summary = await client.getAccountSummary();
  const amount = (...keys: string[]) => {
    for (const key of keys) {
      const exact = summary[key];
      const found = exact ?? summary[Object.keys(summary).find(k => k.toLowerCase() === key.toLowerCase()) ?? ""];
      if (found) {
        const n = Number(String(found.amount).replace(/,/g, "").replace(/[A-Z]$/i, ""));
        if (Number.isFinite(n)) return n;
      }
    }
    return 0;
  };
  const buyingPower = amount("buyingpower", "availablefunds");
  const cashBalance = amount("totalcashvalue", "cashbalance");
  const netLiquidation = amount(
    "netliquidation",
    "netliquidationvalue",
    "equitywithloanvalue"
  );

  // IBKR broker-side values.
  // buyingPower is NOT used as the agent's trading capital because it can
  // include margin/leverage. Cash is the safer broker-side availability value.
  const ibkrAvailableCapital =
    cashBalance > 0
      ? cashBalance
      : netLiquidation > 0
        ? netLiquidation
        : buyingPower;

  if (ibkrAvailableCapital <= 0) {
    throw new Error("IBKR no reportó capital/poder de compra disponible");
  }

  // Read the capital explicitly authorized for the AI agent from risk settings.
  // The agent MUST NOT use the complete IBKR buying power automatically.
  const riskRows = await db
    .select()
    .from(riskSettingsTable)
    .where(eq(riskSettingsTable.id, "singleton"));

  const configuredCapital =
    riskRows.length > 0 && Number(riskRows[0].capitalAllocationUsd) > 0
      ? Number(riskRows[0].capitalAllocationUsd)
      : 4;

  // The AI can never use more than:
  // 1. the capital configured for the agent, and
  // 2. the capital actually available at IBKR.
  const capital = Math.min(configuredCapital, ibkrAvailableCapital);

  // Keep the broker buying power separately for information/risk reporting.
  const risk = buildDynamicRiskPlan(capital, ibkrAvailableCapital);
  const existingRisk = await db.select().from(riskSettingsTable).where(eq(riskSettingsTable.id, "singleton"));
  if (!existingRisk.length) {
    await db.insert(riskSettingsTable).values({ id: "singleton" }).onConflictDoNothing();
  }
  await db.update(riskSettingsTable).set({
    capitalAllocationUsd: risk.capitalPerCycleUsd,
    maxPositionSizePct: risk.maxPositionSizePct,
    maxDailyLossPct: risk.maxDailyLossPct,
    maxOpenPositions: risk.maxOpenPositions,
    stopLossDefault: risk.stopLossPct,
    takeProfitDefault: risk.takeProfitPct,
    maxLeverageRatio: risk.maxLeverageRatio,
    fractionalSharesEnabled: risk.fractionalSharesEnabled,
    allowShort: risk.allowShort,
  }).where(eq(riskSettingsTable.id, "singleton"));

  await Promise.all(["Inicialización IA: capital leído de IBKR", `Gestión de riesgo generada: $${risk.capitalUsd.toFixed(2)}, ${risk.maxOpenPositions} posición(es)`, "Analizando histórico de mercado real de IBKR"].map(async message => logger.info(message)));

  // Limit concurrent historical-data requests to avoid overwhelming
  // IBKR Client Portal and triggering transient 500/503 responses.
  const results: Array<QuantCandidate | null> = [];
  const historyConcurrency = 3;

  for (let i = 0; i < DEFAULT_UNIVERSE.length; i += historyConcurrency) {
    const batch = DEFAULT_UNIVERSE.slice(i, i + historyConcurrency);

    const batchResults = await Promise.all(
      batch.map(async (symbol) => {
        try {
          const contract = await client.searchContract(symbol);
          if (!contract) return null;

          const bars = await client.getHistoricalData(
            contract.conid,
            "1y",
            "1d",
          );

          if (bars.length < 120) return null;

          return analyzeHistory(symbol, bars);
        } catch (error) {
          logger.warn(
            { err: error, symbol },
            "AI initialization skipped symbol",
          );
          return null;
        }
      }),
    );

    results.push(...batchResults);
  }
  const candidates: QuantCandidate[] = results.filter((c): c is QuantCandidate => c !== null);

  if (!candidates.length) throw new Error("No hubo datos históricos suficientes de IBKR para analizar el mercado");

  candidates.sort(
    (a, b) =>
      (b.trendScore + b.historicalWinProbability) -
      (a.trendScore + a.historicalWinProbability),
  );

  const historicalProbabilityDiagnostics = candidates
    .map(
      c =>
        `${c.symbol}: probability=${(c.historicalWinProbability * 100).toFixed(2)}%, samples=${c.conditionalSamples}, trend=${c.trend}`,
    )
    .join(" | ");

  logger.info(
    {
      candidates: candidates.map(c => ({
        symbol: c.symbol,
        historicalWinProbability: Number(
          (c.historicalWinProbability * 100).toFixed(2),
        ),
        conditionalSamples: c.conditionalSamples,
        trend: c.trend,
      })),
    },
    `AI historical probability diagnostics: ${historicalProbabilityDiagnostics}`,
  );

  const top = candidates;

  // Quantitative pre-filter:
  // Quantitative diagnostics are calculated before the AI decision,
// but they do NOT prevent the AI from analyzing the best candidates.
//
// The AI receives the strongest statistical candidates even when none
// reaches the final probability/commission gates. Final execution safety
// remains enforced below after the AI returns its decision.
top.forEach(candidate => {
  const expectedGrossProfitUsd =
    (candidate.averageForward5dPct / 100) * risk.capitalPerCycleUsd;

  const probabilityOk =
    candidate.historicalWinProbability >= MIN_AI_PROBABILITY;

  const samplesOk =
    candidate.conditionalSamples >= 20;

  const commissionOk =
    expectedGrossProfitUsd > ROUND_TRIP_COMMISSION_USD;

  logger.info(
    {
      symbol: candidate.symbol,
      historicalWinProbability: Number(
        (candidate.historicalWinProbability * 100).toFixed(2),
      ),
      conditionalSamples: candidate.conditionalSamples,
      averageForward5dPct: Number(
        candidate.averageForward5dPct.toFixed(2),
      ),
      expectedGrossProfitUsd: Number(
        expectedGrossProfitUsd.toFixed(4),
      ),
      probabilityOk,
      samplesOk,
      commissionOk,
    },
    "AI quantitative candidate diagnostics",
  );
});

// All top candidates are available to the AI.
// Final hard safety gates are applied after the AI decision.
const aiCandidates = top;

let researchSummary: string;
  let decision: AITradeDecision;

  try {
    // News research is intentionally kept for eligible candidates only.
    // This prevents unnecessary AI/API usage when the quantitative model
    // has already rejected the entire universe.
    researchSummary = await researchNews(aiCandidates);
    decision = await decideTrade(aiCandidates, risk, researchSummary);
  } catch (error) {
    logger.warn(
      { err: error },
      "OpenAI and Gemini unavailable; creating safe NO_TRADE plan",
    );

    researchSummary =
      "Investigación IA no disponible temporalmente. No se ejecuta ninguna operación.";

    decision = {
      decision: "NO_TRADE",
      symbol: "",
      side: "HOLD",
      probability: 0,
      expectedReturnPct: 0,
      expectedNetProfitUsd: 0,
      stopLossPct: risk.stopLossPct,
      takeProfitPct: risk.takeProfitPct,
      strategyName: "SAFE_NO_TRADE",
      strategyDescription:
        "No operar mientras los proveedores de IA no estén disponibles.",
      reasoning:
        "OpenAI y Gemini fallaron o agotaron su cuota. El sistema no inventa una decisión.",
      riskReasoning:
        "Protección de capital: sin confirmación válida de IA no se permite abrir una posición.",
    };
  }

  // Hard gates: the AI can choose, but it cannot override quantitative safety rules.
  if (decision.probability < MIN_AI_PROBABILITY) decision.decision = "NO_TRADE";
  if (decision.expectedNetProfitUsd <= 0) decision.decision = "NO_TRADE";
  const selected = top.find(c => c.symbol === decision.symbol);
  if (!selected || selected.conditionalSamples < 20) decision.decision = "NO_TRADE";
  decision.stopLossPct = Math.max(0.5, Math.min(decision.stopLossPct, 20));
  decision.takeProfitPct = Math.max(decision.stopLossPct * 1.5, Math.min(decision.takeProfitPct, 50));

  return { risk, candidates: top, decision, researchSummary };
}

export async function persistAIPlan(result: AIPrepareResult): Promise<void> {
  const selected = result.candidates.find(c => c.symbol === result.decision.symbol);
  logger.info({
    decision: result.decision,
    risk: result.risk,
    selected: selected ? {
      symbol: selected.symbol,
      historicalWinProbability: selected.historicalWinProbability,
      samples: selected.conditionalSamples,
      trend: selected.trend,
    } : null,
  }, "AI trading plan prepared");
}
