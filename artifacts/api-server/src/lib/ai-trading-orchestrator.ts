import { db, ibkrConfigTable, riskSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient, type IBKRHistoricalBar } from "./ibkr-client";
import { logger } from "./logger";
import { addLog } from "./agent-engine";
export const OPEN_COMMISSION_USD = 0.35;
export const CLOSE_COMMISSION_USD = 0.35;
export const ROUND_TRIP_COMMISSION_USD = OPEN_COMMISSION_USD + CLOSE_COMMISSION_USD;

const DEFAULT_MODEL = process.env.OPENAI_AGENT_MODEL || "gpt-5.1";
export interface DynamicRiskPlan {
  capitalUsd: number;
  buyingPowerUsd: number;
  capitalPerCycleUsd: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxLeverageRatio: number;
  fractionalSharesEnabled: boolean;
  allowShort: boolean;
  commissionOpenUsd: number;
  commissionCloseUsd: number;
  reason: string;
}

export interface CMerdResult {
  maxMarketsToInvest: number;
  reasoning: string;
}

export interface QuantCandidate {
  symbol: string;
  price: number;
  bars: IBKRHistoricalBar[];
}

export interface AITradeDecision {
  decision: "TRADE" | "NO_TRADE";
  reasoning: string;
  riskReasoning: string;
  candidateEvaluations: AICandidateEvaluation[];
  positions: AIPositionSelection[];
}

export interface AICandidateEvaluation {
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


export interface AIPositionSelection {
  symbol: string;
  side: "BUY" | "SELL";
  probability: number;
  capitalAllocationPct: number;
  capitalAllocationUsd: number;
  leverageRatio: number;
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

function analyzeHistory(symbol: string, bars: IBKRHistoricalBar[]): QuantCandidate {
  return {
    symbol,
    price: bars.at(-1)?.c ?? 0,
    bars,
  };
}

function buildDynamicRiskPlan(
  capitalUsd: number,
  buyingPowerUsd: number,
  maxLeverageRatio: number,
  fractionalSharesEnabled: boolean,
  allowShort: boolean,
): DynamicRiskPlan {
  const capital = Math.max(
    0,
    Math.min(
      capitalUsd,
      buyingPowerUsd > 0 ? buyingPowerUsd : capitalUsd,
    ),
  );

  /*
   * IMPORTANTE:
   * El capital real de IBKR sigue siendo obligatorio para determinar
   * la capacidad financiera de la sesión.
   *
   * NO se utilizan tablas ficticias como:
   * $10 -> 1 posición
   * $25 -> 2 posiciones
   * $50 -> 3 posiciones
   * $100 -> 5/10 posiciones
   *
   * Tampoco se utilizan porcentajes fijos de asignación como
   * 100%, 50%, 33%, 25% o 15%.
   *
   * La cantidad efectiva de posiciones y la asignación del capital
   * son decisiones del agente IA basadas en el capital real,
   * poder de compra, candidatos, riesgo y condiciones del mercado.
   *
   * El valor operativo de maxOpenPositions se deja amplio para que
   * no limite artificialmente la selección de candidatos de la IA.
   */

  return {
    capitalUsd: capital,
    buyingPowerUsd,
    capitalPerCycleUsd: capital,

    // La IA determina cuántas oportunidades válidas utilizar.

    // La IA determina SL/TP según el candidato y sus condiciones.
    stopLossPct: 0,
    takeProfitPct: 0,

    // El apalancamiento NO se activa automáticamente.
    // La IA debe justificar si resulta rentable y razonable.
    maxLeverageRatio:
      Number.isFinite(maxLeverageRatio) && maxLeverageRatio >= 1
        ? maxLeverageRatio
        : 1,

    fractionalSharesEnabled,

    // La IA puede proponer SHORT únicamente si la cuenta lo permite.
    allowShort,


    commissionOpenUsd: OPEN_COMMISSION_USD,
    commissionCloseUsd: CLOSE_COMMISSION_USD,

    reason:
      "Capital y poder de compra obtenidos de IBKR. La selección de posiciones, distribución del capital, gestión del riesgo y eventual apalancamiento son decisiones del agente IA basadas en las condiciones reales del mercado.",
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

async function groqResponse(input: unknown): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("Falta GROQ_API_KEY");

  const model = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

  const response = await fetch(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          {
            role: "system",
            content:
              "Responde exactamente a la solicitud entregada. Cuando se solicite JSON, devuelve exclusivamente JSON válido.",
          },
          {
            role: "user",
            content:
              typeof input === "string" ? input : JSON.stringify(input),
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
        provider: "groq",
        model,
        status: response.status,
        errorBody: errorText.slice(0, 1000),
      },
      "GROQ_GENERATION_FAILED",
    );

    throw new Error(
      `Groq API ${response.status}: ${errorText.slice(0, 500)}`,
    );
  }

  const data = await response.json() as {
    choices?: Array<{
      message?: {
        content?: string;
      };
    }>;
  };

  const text = data.choices?.[0]?.message?.content?.trim();

  if (!text) throw new Error("Groq no devolvió texto");

  return text;
}

async function aiResponse(input: unknown): Promise<string> {
  // ============================================================
  // FALLBACK ESCALONADO DE PROVEEDORES:
  // OpenAI -> Gemini -> Groq
  // ============================================================

  const openAIKey = process.env.OPENAI_API_KEY;

  if (openAIKey) {
    try {
      const text = await openAIResponse(input);

      logger.info(
        { provider: "openai" },
        "AI response completed",
      );

      return text;
    } catch (error) {
      logger.warn(
        { provider: "openai", err: error },
        "OpenAI response failed; falling back to Gemini",
      );
    }
  } else {
    logger.warn(
      { provider: "openai" },
      "OPENAI_API_KEY no está configurada; usando Gemini",
    );
  }

  const geminiKey = process.env.GEMINI_API_KEY;

  if (geminiKey) {
    try {
      const text = await geminiResponse(input);

      logger.info(
        { provider: "gemini" },
        "AI response completed",
      );

      return text;
    } catch (error) {
      logger.warn(
        { provider: "gemini", err: error },
        "Gemini response failed; falling back to Groq",
      );
    }
  } else {
    logger.warn(
      { provider: "gemini" },
      "GEMINI_API_KEY no está configurada; usando Groq",
    );
  }

  const groqKey = process.env.GROQ_API_KEY;

  if (groqKey) {
    try {
      const text = await groqResponse(input);

      logger.info(
        {
          provider: "groq",
          model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
        },
        "AI response completed",
      );

      return text;
    } catch (error) {
      logger.error(
        { provider: "groq", err: error },
        "Groq response failed; no AI providers available",
      );

      throw error;
    }
  }

  throw new Error(
    "No hay proveedores de IA disponibles: OpenAI, Gemini y Groq",
  );
}


/**
 * PASO 3 DEL FLUJO AEGIS:
 *
 * CMerd determina ÚNICAMENTE la cantidad máxima de mercados
 * que pueden pasar posteriormente a la fase de inversión.
 *
 * NO selecciona empresas.
 * NO analiza candidatos.
 * NO genera positions[].
 * NO genera BUY/SELL/HOLD.
 * NO ejecuta órdenes.
 */
async function determineCMerd(
  capital: number,
  buyingPower: number,
): Promise<CMerdResult> {

  logger.info(
    {
      capital,
      buyingPower,
    },
    "CMERD DEBUG: starting determination",
  );

  const prompt = [
    "Eres el agente CMerd de AEGIS.",
    "",
    "TU ÚNICA RESPONSABILIDAD es determinar la CANTIDAD MÁXIMA",
    "DE MERCADOS/EMPRESAS que pueden pasar posteriormente a la",
    "fase de selección de inversión en este ciclo.",
    "",
    "NO debes seleccionar empresas.",
    "NO debes analizar símbolos.",
    "NO debes devolver BUY, SELL o HOLD.",
    "NO debes crear positions[].",
    "NO debes ejecutar órdenes.",
    "",
    "Debes usar exclusivamente la información financiera real",
    "proporcionada para determinar tu capacidad máxima.",
    "",
    `CAPITAL REAL DISPONIBLE: ${capital}`,
    `BUYING POWER REAL: ${buyingPower}`,
    "",
    "Devuelve un objeto JSON con esta estructura:",
    '{',
    '  "maxMarketsToInvest": number,',
    '  "reasoning": string',
    '}',
    "",
    "maxMarketsToInvest debe ser un número entero mayor o igual a 1.",
    "No inventes capital.",
  ].join("\n");

  logger.info(
    {
      capital,
      buyingPower,
    },
    "CMERD DEBUG: prompt prepared",
  );

  const raw = await aiResponse(prompt);

  logger.info(
    {
      raw,
      rawType: typeof raw,
      rawLength: typeof raw === "string" ? raw.length : null,
    },
    "CMERD DEBUG: raw AI response received",
  );

  const rawText = String(raw ?? "").trim();

  if (!rawText) {
    throw new Error(
      "CMerd recibió una respuesta vacía de la IA"
    );
  }

  let cleaned = rawText;

  cleaned = cleaned
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: any;
  let parsedJsonText = cleaned;

  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");

    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      logger.error(
        {
          raw: rawText,
          cleaned,
        },
        "CMERD DEBUG: no JSON object found in AI response",
      );

      throw new Error(
        "CMerd devolvió una respuesta que no contiene un objeto JSON válido"
      );
    }

    parsedJsonText = cleaned.slice(
      firstBrace,
      lastBrace + 1,
    );

    try {
      parsed = JSON.parse(parsedJsonText);
    } catch (error) {
      logger.error(
        {
          raw: rawText,
          cleaned,
          extractedJson: parsedJsonText,
          error: error instanceof Error
            ? error.message
            : String(error),
        },
        "CMERD DEBUG: JSON parsing failed",
      );

      throw new Error(
        "CMerd devolvió una respuesta que no es JSON válido"
      );
    }
  }

  logger.info(
    {
      parsed,
      parsedJson: parsedJsonText,
    },
    "CMERD DEBUG: JSON parsed successfully",
  );

  const maxMarketsToInvest = Number(
    parsed?.maxMarketsToInvest
  );

  if (
    !Number.isInteger(maxMarketsToInvest) ||
    maxMarketsToInvest < 1
  ) {
    logger.error(
      {
        parsed,
        maxMarketsToInvest,
      },
      "CMERD DEBUG: invalid maxMarketsToInvest",
    );

    throw new Error(
      "CMerd no devolvió una cantidad máxima de mercados válida"
    );
  }

  const result = {
    maxMarketsToInvest,
    reasoning: String(
      parsed?.reasoning ||
      "Cantidad máxima de mercados determinada por el agente CMerd."
    ),
  };

  logger.info(
    {
      capital,
      buyingPower,
      raw: rawText,
      maxMarketsToInvest: result.maxMarketsToInvest,
      reasoning: result.reasoning,
    },
    "CMERD DEBUG: final result",
  );

  return result;
}

function buildCompactCandidateSummary(
  candidates: QuantCandidate[],
) {
  return candidates.map((candidate) => {
    const bars = candidate.bars || [];

    const closes = bars
      .map((bar: any) => Number(bar.c))
      .filter((value) => Number.isFinite(value));

    const highs = bars
      .map((bar: any) => Number(bar.h))
      .filter((value) => Number.isFinite(value));

    const lows = bars
      .map((bar: any) => Number(bar.l))
      .filter((value) => Number.isFinite(value));

    const volumes = bars
      .map((bar: any) => Number(bar.v))
      .filter((value) => Number.isFinite(value));

    const firstClose = closes[0] ?? candidate.price;
    const lastClose = closes[closes.length - 1] ?? candidate.price;

    const change = (period: number) => {
      if (closes.length <= period) return null;

      const previous = closes[closes.length - 1 - period];

      if (!Number.isFinite(previous) || previous === 0) {
        return null;
      }

      return Number(
        (((lastClose - previous) / previous) * 100).toFixed(4),
      );
    };

    const sma = (period: number) => {
      if (closes.length < period) return null;

      const values = closes.slice(-period);
      const average =
        values.reduce((sum, value) => sum + value, 0) /
        values.length;

      return Number(average.toFixed(4));
    };

    const maxHigh =
      highs.length > 0 ? Math.max(...highs) : candidate.price;

    const minLow =
      lows.length > 0 ? Math.min(...lows) : candidate.price;

    const averageVolume =
      volumes.length > 0
        ? volumes.reduce((sum, value) => sum + value, 0) /
          volumes.length
        : null;

    const recentBars = bars.slice(-20).map((bar: any) => ({
      t: bar.t,
      o: bar.o,
      h: bar.h,
      l: bar.l,
      c: bar.c,
      v: bar.v,
    }));

    return {
      symbol: candidate.symbol,
      currentPrice: Number(candidate.price),
      historyDays: bars.length,

      performance: {
        change5dPct: change(5),
        change20dPct: change(20),
        change60dPct: change(60),
        change120dPct: change(120),
        change252dPct:
          firstClose !== 0
            ? Number(
                (((lastClose - firstClose) / firstClose) * 100)
                  .toFixed(4),
              )
            : null,
      },

      trend: {
        sma20: sma(20),
        sma50: sma(50),
        sma100: sma(100),
        sma200: sma(200),
      },

      range: {
        yearlyHigh: Number(maxHigh.toFixed(4)),
        yearlyLow: Number(minLow.toFixed(4)),
        positionInYearRangePct:
          maxHigh !== minLow
            ? Number(
                (
                  ((lastClose - minLow) /
                    (maxHigh - minLow)) *
                  100
                ).toFixed(4),
              )
            : null,
      },

      volume: {
        averageVolume:
          averageVolume !== null
            ? Number(averageVolume.toFixed(2))
            : null,
        recentVolume:
          volumes.length > 0
            ? Number(volumes[volumes.length - 1].toFixed(2))
            : null,
      },

      recentBars,
    };
  });
}


/*
 * ============================================================
 * AI MARKET SELECTION AGENT
 * ============================================================
 *
 * RESPONSABILIDAD:
 *
 * 1. Recibir TODOS los candidatos reales descubiertos por IBKR.
 * 2. Compararlos entre sí utilizando sus históricos.
 * 3. Rankearlos según su calidad como oportunidad potencial.
 * 4. Seleccionar COMO MÁXIMO la cantidad determinada por CMerd.
 *
 * NO:
 * - ejecuta órdenes;
 * - decide la operación final;
 * - crea positions[];
 * - inventa símbolos;
 * - inventa precios.
 *
 * La decisión final TRADE / NO_TRADE pertenece posteriormente
 * al agente final de trading.
 * ============================================================
 */
async function selectBestMarkets(
  candidates: QuantCandidate[],
  maxMarketsToInvest: number,
  risk: DynamicRiskPlan,
): Promise<QuantCandidate[]> {

  if (!candidates.length) {
    return [];
  }

  const maximum = Math.max(
    1,
    Math.min(
      Math.floor(Number(maxMarketsToInvest) || 1),
      candidates.length,
    ),
  );

  const compactCandidates =
    buildCompactCandidateSummary(candidates);

  const prompt = [
    "============================================================",
    "AGENTE IA AUTÓNOMO DE SELECCIÓN Y RANKING DE MERCADOS",
    "============================================================",
    "",
    "Tu responsabilidad es estudiar TODOS los candidatos reales",
    "obtenidos desde IBKR, compararlos entre sí y rankearlos.",
    "",
    "CMerd ya determinó la cantidad máxima de mercados que pueden",
    "pasar posteriormente a la fase de inversión.",
    "",
    "MAXIMUM MARKETS TO SELECT:",
    String(maximum),
    "",
    "PROCESO OBLIGATORIO:",
    "1. Estudia TODOS los candidatos recibidos.",
    "2. Compara cada candidato contra los demás.",
    "3. Analiza tendencia, momentum, volatilidad, comportamiento",
    "   histórico, volumen y contexto estadístico disponible.",
    "4. Rankea las mejores oportunidades potenciales.",
    "5. Selecciona COMO MÁXIMO los mejores X mercados.",
    "",
    "IMPORTANTE:",
    "",
    "Esta NO es la decisión final de trading.",
    "",
    "NO debes:",
    "- ejecutar órdenes;",
    "- crear positions[];",
    "- decidir la operación final TRADE / NO_TRADE;",
    "- inventar símbolos;",
    "- inventar precios;",
    "- seleccionar candidatos que no estén en la lista recibida;",
    "- seleccionar más de X mercados.",
    "",
    "Tu trabajo termina después de devolver los mejores mercados",
    "que pasarán a:",
    "",
    "HISTÓRICO COMPLETO → SELECCIÓN → NOTICIAS → IA FINAL → IBKR",
    "",
    "CAPITAL Y RIESGO REAL:",
    JSON.stringify(risk),
    "",
    "TODOS LOS CANDIDATOS REALES OBTENIDOS DE IBKR:",
    JSON.stringify(compactCandidates),
    "",
    "============================================================",
    "SALIDA OBLIGATORIA",
    "============================================================",
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido.",
    "",
    "Estructura:",
    "{",
    '  "selectedSymbols": ["SYMBOL1", "SYMBOL2"],',
    '  "reasoning": "explicación del ranking y selección"',
    "}",
    "",
    "selectedSymbols debe contener:",
    "- solamente símbolos presentes en los candidatos recibidos;",
    "- símbolos únicos;",
    `- como máximo ${maximum} símbolos.`,
    "",
    "El orden debe representar el ranking:",
    "primer símbolo = mejor candidato.",
  ].join("\n");

  logger.info(
    {
      analyzedCandidates: candidates.length,
      maxMarketsToInvest: maximum,
      symbols: candidates.map(c => c.symbol),
    },
    "AI market selection agent starting ranking",
  );

  const raw = await aiResponse(prompt);

  const rawText = String(raw ?? "").trim();

  if (!rawText) {
    throw new Error(
      "El agente de selección de mercados devolvió una respuesta vacía",
    );
  }

  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: any;

  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(
      `El agente de selección devolvió JSON inválido: ${rawText.slice(0, 500)}`,
    );
  }

  const validCandidatesBySymbol = new Map(
    candidates.map(candidate => [
      candidate.symbol.toUpperCase(),
      candidate,
    ]),
  );

  const requestedSymbols = Array.isArray(parsed?.selectedSymbols)
    ? parsed.selectedSymbols
    : [];

  const selected: QuantCandidate[] = [];
  const seen = new Set<string>();

  for (const rawSymbol of requestedSymbols) {
    const symbol = String(rawSymbol || "")
      .trim()
      .toUpperCase();

    if (!symbol || seen.has(symbol)) {
      continue;
    }

    const candidate =
      validCandidatesBySymbol.get(symbol);

    if (!candidate) {
      logger.warn(
        {
          symbol,
        },
        "AI market selector returned unknown symbol; ignored",
      );
      continue;
    }

    seen.add(symbol);
    selected.push(candidate);

    if (selected.length >= maximum) {
      break;
    }
  }

  logger.info(
    {
      analyzedCandidates: candidates.length,
      maxMarketsToInvest: maximum,
      selectedMarkets: selected.length,
      selectedSymbols: selected.map(c => c.symbol),
      reasoning: String(parsed?.reasoning || ""),
    },
    "AI market selection completed",
  );

  await addLog(
    "info",
    "agent",
    `SELECCIÓN DE MERCADOS → analizados=${candidates.length} | CMerd máximo=${maximum} | seleccionados=${selected.length} | símbolos=${selected.map(c => c.symbol).join(", ") || "ninguno"}`,
    undefined,
    {
      analyzedCandidates: candidates.length,
      maxMarketsToInvest: maximum,
      selectedMarkets: selected.length,
      selectedSymbols: selected.map(c => c.symbol),
      reasoning: String(parsed?.reasoning || ""),
    },
  );

  return selected;
}


async function researchNews(
  candidates: QuantCandidate[],
): Promise<string> {
  if (!candidates.length) {
    return "No hay candidatos disponibles para investigación de noticias.";
  }

  const symbols = candidates.map(candidate => candidate.symbol);

  const prompt = [
    "Eres el agente IA encargado EXCLUSIVAMENTE de investigación de noticias.",
    "",
    "Investiga el contexto reciente de los siguientes candidatos:",
    JSON.stringify(symbols),
    "",
    "Analiza solamente información relevante para trading:",
    "- noticias recientes",
    "- resultados empresariales",
    "- guidance",
    "- eventos corporativos",
    "- cambios regulatorios",
    "- sentimiento de mercado",
    "- riesgos extraordinarios",
    "- catalizadores positivos o negativos",
    "",
    "NO debes seleccionar operaciones.",
    "NO debes asignar probability.",
    "NO debes decidir BUY, SELL o HOLD.",
    "NO debes crear positions[].",
    "",
    "Devuelve un resumen conciso que pueda ser utilizado posteriormente",
    "por otro agente IA encargado de tomar la decisión final."
  ].join("\n");

  try {
    return await aiResponse(prompt);
  } catch (error) {
    logger.warn(
      { err: error },
      "AI news research unavailable",
    );

    return "Investigación de noticias no disponible temporalmente.";
  }
}

async function decideTrade(
  candidates: QuantCandidate[],
  risk: DynamicRiskPlan,
  researchSummary: string,
  maxMarketsToInvest: number,
): Promise<AITradeDecision> {
  const compactCandidates =
    buildCompactCandidateSummary(candidates);

  const prompt = [
    "============================================================",
    "AGENTE IA AUTÓNOMO DE DECISIÓN DE TRADING",
    "============================================================",
    "",
    "Tu trabajo es estudiar TODOS los candidatos recibidos y decidir",
    "autónomamente si existen operaciones válidas.",
    "",
    "La probabilidad NO debe ser inventada por TypeScript.",
    "La probability pertenece exclusivamente al análisis del agente IA.",
    "",
    "Debes estudiar individualmente cada candidato utilizando:",
    "- datos históricos",
    "- indicadores técnicos disponibles",
    "- comportamiento del precio",
    "- volatilidad",
    "- tendencia",
    "- momentum",
    "- volumen cuando esté disponible",
    "- factores estadísticos",
    "- expectativa matemática",
    "- noticias",
    "- riesgo",
    "- capital real",
    "- poder de compra real",
    "- comisiones",
    "",
    "MAXIMUM MARKETS ALLOWED:",
    String(maxMarketsToInvest),
    "",
    "CMerd ya determinó la capacidad máxima de mercados.",
    "NO puedes seleccionar más de maxMarketsToInvest elementos en positions[].",
    "",
    "CAPITAL REAL:",
    JSON.stringify(risk),
    "",
    "INVESTIGACIÓN DE NOTICIAS:",
    researchSummary,
    "",
    "CANDIDATOS REALES OBTENIDOS DE IBKR:",
    JSON.stringify(compactCandidates),
    "",
    "============================================================",
    "REGLAS DEL AGENTE",
    "============================================================",
    "",
    "Debes crear conceptualmente:",
    "positions = []",
    "",
    "SELECCION POR PROBABILIDAD:",
    "",
    "Analiza TODOS los candidatos utilizando toda la información disponible",
    "antes de asignar la probability de cada oportunidad.",
    "",
    "La probability pertenece exclusivamente al análisis del agente IA.",
    "No debe ser inventada ni calculada artificialmente por TypeScript.",
    "",
    "Una operación ejecutable debe tener una probability mínima de 55%.",
    "Nunca selecciones ni ejecutes una oportunidad inferior a 55%.",
    "",
    "No utilices filtros escalonados artificiales como 70% -> 60% -> 55%.",
    "Después de evaluar todos los mercados, asigna la probability real",
    "según tu análisis completo.",
    "",
    "Selecciona únicamente las mejores oportunidades disponibles.",
    "No selecciones una oportunidad solamente para llenar capacidad.",
    "Si las condiciones no justifican una operación, devuelve NO_TRADE.",
    "NO inventes candidatos.",
    "NO inventes precios.",
    "NO inventes capital.",
    "NO inventes posiciones.",
    "NO uses una cantidad fija de posiciones.",
    "NO uses una asignación fija de capital.",
    "",
    "La capacidad debe determinarse usando el riesgo real recibido,",
    "capital, poder de compra, posiciones existentes y condiciones",
    "de cada oportunidad.",
    "",
    "Si ninguna oportunidad tiene expectativa neta positiva después",
    "de comisiones y riesgo, devuelve NO_TRADE.",
    "",
    "Si una oportunidad es válida pero su allocation no permite una",
    "operación realista, no la fuerces.",
    "",
    "Si existen varias oportunidades válidas, positions[] puede contener",
    "varias posiciones.",
    "",
    "El primer elemento de positions[] será utilizado como veredicto",
    "principal únicamente por compatibilidad con la interfaz.",
    "",
    "============================================================",
    "SALIDA OBLIGATORIA",
    "============================================================",
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido.",
    "",
    "Debe contener:",
    "decision",
    "symbol",
    "side",
    "probability",
    "expectedReturnPct",
    "expectedNetProfitUsd",
    "stopLossPct",
    "takeProfitPct",
    "strategyName",
    "strategyDescription",
    "reasoning",
    "riskReasoning",
    "candidateEvaluations",
    "positions",
    "",
    "candidateEvaluations debe contener UNA evaluación para CADA candidato.",
    "",
    "Cada evaluación debe estudiar realmente el candidato y contener",
    "como mínimo:",
    "symbol, probability, decision, reasoning, riskReasoning.",
    "",
    "positions debe contener SOLAMENTE las operaciones finales elegidas.",
    "",
    "Cada position debe contener:",
    "symbol",
    "side",
    "probability",
    "capitalAllocationPct",
    "capitalAllocationUsd",
    "leverageRatio",
    "expectedReturnPct",
    "expectedNetProfitUsd",
    "stopLossPct",
    "takeProfitPct",
    "strategyName",
    "strategyDescription",
    "reasoning",
    "riskReasoning",
    "",
    "Si no existe una operación válida:",
    'decision = "NO_TRADE"',
    'symbol = ""',
    'side = "HOLD"',
    "positions = []",
    "",
    "============================================================",
    "DATOS DE LA CUENTA",
    "============================================================",
    JSON.stringify({
      risk,
      webResearch: researchSummary,
    }),
  ].join("\n");

  let text: string;

  try {
    text = await aiResponse(prompt);
  } catch (error) {
    logger.warn(
      { err: error },
      "AI providers unavailable; returning safe NO_TRADE",
    );

    return {
      decision: "NO_TRADE",
      reasoning:
        "No se inventa ninguna operación cuando los proveedores de IA no están disponibles.",
      riskReasoning:
        "Protección de capital activada.",
      candidateEvaluations: [],
      positions: [],
    };
  }

  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: any;

  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    logger.warn(
      { err: error },
      "AI returned invalid JSON; returning safe NO_TRADE",
    );

    return {
      decision: "NO_TRADE",
      reasoning:
        "La respuesta IA no es estructuralmente válida.",
      riskReasoning:
        "No se permite ejecutar una respuesta IA inválida.",
      candidateEvaluations: [],
      positions: [],
    };
  }

  const evaluations = Array.isArray(parsed.candidateEvaluations)
    ? parsed.candidateEvaluations
    : [];

  const aiPositions = Array.isArray(parsed.positions)
    ? parsed.positions
    : [];

  /*
   * Validación de seguridad.
   *
   * Esto NO selecciona posiciones.
   * Solamente elimina respuestas IA imposibles de ejecutar.
   */

  logger.info(
    {
      aiPositionsCount: aiPositions.length,
      aiPositions,
    },
    "AI positions received before validation",
  );

  const positions = aiPositions
    .map((position: any) => {
      if (!position || typeof position !== "object") {
        logger.warn(
          { position },
          "AI position rejected: invalid object",
        );
        return null;
      }

      const rawProbability = Number(position.probability);

      const probability =
        Number.isFinite(rawProbability) &&
        rawProbability > 0 &&
        rawProbability <= 1
          ? rawProbability * 100
          : rawProbability;

      return {
        ...position,
        probability,
      };
    })
    .filter((position: any) => {
      if (!position || typeof position !== "object") {
        return false;
      }

      const symbol = String(position.symbol || "").trim();
      const side = String(position.side || "").toUpperCase();

      const probability = Number(position.probability);
      const allocationPct = Number(position.capitalAllocationPct);
      const allocationUsd = Number(position.capitalAllocationUsd);
      const leverage = Number(position.leverageRatio);
      const expectedNetProfit = Number(position.expectedNetProfitUsd);
      const stopLossPct = Number(position.stopLossPct);
      const takeProfitPct = Number(position.takeProfitPct);

      const reject = (reason: string) => {
        logger.warn(
          {
            symbol,
            reason,
            position,
            probability,
            allocationPct,
            allocationUsd,
            leverage,
            expectedNetProfit,
            stopLossPct,
            takeProfitPct,
          },
          "AI position rejected during validation",
        );
        return false;
      };

      if (!symbol) return reject("missing_symbol");

      if (side !== "BUY" && side !== "SELL") {
        return reject("invalid_side");
      }

      if (!Number.isFinite(probability) || probability < 55) {
        return reject("probability_below_55_or_invalid");
      }

      if (!Number.isFinite(allocationPct) || allocationPct <= 0) {
        return reject("invalid_capitalAllocationPct");
      }

      if (!Number.isFinite(allocationUsd) || allocationUsd <= 0) {
        return reject("invalid_capitalAllocationUsd");
      }

      if (!Number.isFinite(leverage) || leverage < 1) {
        return reject("invalid_leverageRatio");
      }

      if (leverage > Number(risk.maxLeverageRatio)) {
        return reject("leverage_exceeds_maximum");
      }

      if (
        !Number.isFinite(expectedNetProfit) ||
        expectedNetProfit <= 0
      ) {
        return reject("invalid_or_nonpositive_expectedNetProfitUsd");
      }

      if (!Number.isFinite(stopLossPct) || stopLossPct <= 0) {
        return reject("invalid_stopLossPct");
      }

      if (!Number.isFinite(takeProfitPct) || takeProfitPct <= 0) {
        return reject("invalid_takeProfitPct");
      }

      if (takeProfitPct <= stopLossPct) {
        return reject("takeProfit_not_greater_than_stopLoss");
      }

      if (allocationPct > 100) {
        return reject("capitalAllocationPct_above_100");
      }

      if (allocationUsd > Number(risk.buyingPowerUsd)) {
        return reject("capitalAllocationUsd_exceeds_buyingPower");
      }

      return true;
    });

  logger.info(
    {
      receivedCount: aiPositions.length,
      validCount: positions.length,
      positions,
    },
    "AI positions validation completed",
  );


  /*
   * La decisión efectiva de ejecución se determina por las posiciones
   * válidas que sobrevivieron las validaciones estructurales.
   *
   * parsed.decision se conserva como información producida por la IA,
   * pero no puede destruir positions[] válidas por una inconsistencia
   * entre el campo decision y el contenido de positions.
   */
  if (positions.length === 0) {
    return {
      decision: "NO_TRADE",
      reasoning:
        "La decisión IA no contiene posiciones operables que superen las validaciones de seguridad.",
      riskReasoning:
        "No se ejecuta ninguna operación inválida.",
      candidateEvaluations: evaluations,
      positions: [],
    };
  }

  /*
   * La protección SL/TP pertenece a la decisión de cada posición IA.
   * El backend NO modifica los valores decididos por la IA.
   *
   * Solamente se conservaron las validaciones estructurales:
   * - SL debe existir y ser positivo.
   * - TP debe existir y ser positivo.
   * - TP debe ser superior al SL.
   */

  /*
   * CMerd es el límite máximo determinado ANTES de la selección.
   *
   * La IA decide dinámicamente cuáles son las oportunidades,
   * pero no puede superar la capacidad máxima establecida por CMerd.
   */
  if (positions.length > maxMarketsToInvest) {
    logger.warn(
      {
        positionsCount: positions.length,
        maxMarketsToInvest,
      },
      "AI positions rejected: positions exceeds CMerd maximum",
    );

    return {
      decision: "NO_TRADE",
      reasoning:
        "positions[] supera la cantidad máxima de mercados determinada antes del análisis.",
      riskReasoning:
        "La operación fue detenida porque se excedió la capacidad máxima CMerd.",
      candidateEvaluations: evaluations,
      positions: [],
    };
  }

  /*
   * La IA analiza y asigna la probability de cada candidato.
   * El backend no inventa probabilidades: únicamente ordena los
   * resultados válidos de mayor a menor para priorizar objetivamente
   * las mejores oportunidades según el análisis de la IA.
   */
  const normalizedPositions: AIPositionSelection[] = positions
    .map((position: any): AIPositionSelection => ({
      ...position,
      symbol: String(position.symbol),
      side: String(position.side).toUpperCase() as "BUY" | "SELL",
      probability: Number(position.probability),
      capitalAllocationPct: Number(position.capitalAllocationPct),
      capitalAllocationUsd: Number(position.capitalAllocationUsd),
      leverageRatio: Number(position.leverageRatio),
      expectedReturnPct: Number(position.expectedReturnPct || 0),
      expectedNetProfitUsd: Number(position.expectedNetProfitUsd),
      stopLossPct: Number(position.stopLossPct),
      takeProfitPct: Number(position.takeProfitPct),
      strategyName: String(position.strategyName || "AI_AUTONOMOUS"),
      strategyDescription: String(position.strategyDescription || ""),
      reasoning: String(position.reasoning || ""),
      riskReasoning: String(position.riskReasoning || ""),
    }))
    .sort(
      (a: AIPositionSelection, b: AIPositionSelection) =>
        b.probability - a.probability,
    );

  logger.info(
    {
      positionsCount: normalizedPositions.length,
      positions: normalizedPositions.map(position => ({
        symbol: position.symbol,
        side: position.side,
        probability: position.probability,
        capitalAllocationUsd: position.capitalAllocationUsd,
        capitalAllocationPct: position.capitalAllocationPct,
        leverageRatio: position.leverageRatio,
        expectedNetProfitUsd: position.expectedNetProfitUsd,
      })),
      evaluatedCandidates: evaluations.length,
    },
    "AI autonomous positions selected",
  );

  return {
    decision: "TRADE",
    reasoning:
      "El agente IA seleccionó una o más posiciones válidas para ejecución.",
    riskReasoning:
      "Las posiciones seleccionadas sobrevivieron las validaciones estructurales y financieras.",
    candidateEvaluations: evaluations,
    positions: normalizedPositions,
  };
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

  // El capital de la sesión es EXCLUSIVAMENTE el capital REAL
  // disponible en IBKR. No se utiliza capital configurado ni persistido.
  const capital = ibkrAvailableCapital;

  // Keep the broker buying power separately for information/risk reporting.
  /*
   * CAPITAL REAL Y BUYING POWER SON DOS CONCEPTOS DISTINTOS.
   *
   * capital:
   *   dinero/equity disponible de la cuenta.
   *
   * buyingPower:
   *   capacidad operativa que IBKR permite utilizar,
   *   incluyendo el efecto del margen cuando corresponda.
   *
   * La IA recibe ambos valores por separado.
   */
  const effectiveBuyingPower =
    buyingPower > 0
      ? Math.max(buyingPower, capital)
      : capital;

  const riskSettingsRows = await db
    .select()
    .from(riskSettingsTable)
    .where(eq(riskSettingsTable.id, "singleton"));

  const configuredMaxLeverage = Number(
    riskSettingsRows[0]?.maxLeverageRatio,
  );

  const maxLeverageRatio =
    Number.isFinite(configuredMaxLeverage) && configuredMaxLeverage >= 1
      ? configuredMaxLeverage
      : 1;
  const fractionalSharesEnabled =
    riskSettingsRows[0]?.fractionalSharesEnabled ?? true;
  const allowShort = riskSettingsRows[0]?.allowShort ?? false;

  const cmerd = await determineCMerd(
    capital,
    effectiveBuyingPower,
  );

  logger.info(
    {
      capital,
      buyingPower: effectiveBuyingPower,
      maxMarketsToInvest: cmerd.maxMarketsToInvest,
      reasoning: cmerd.reasoning,
    },
    "CMerd maximum investment markets determined",
  );

  await addLog(
    "info",
    "agent",
    `CMERD RESULTADO REAL → capital=${capital} | buyingPower=${effectiveBuyingPower} | maxMarketsToInvest=${cmerd.maxMarketsToInvest}`,
    undefined,
    {
      source: "CMerd",
      capital,
      buyingPower: effectiveBuyingPower,
      maxMarketsToInvest: cmerd.maxMarketsToInvest,
      reasoning: cmerd.reasoning,
    },
  );

  const risk = buildDynamicRiskPlan(
    capital,
    effectiveBuyingPower,
    maxLeverageRatio,
    fractionalSharesEnabled,
    allowShort,
  );
  // La gestión de riesgo pertenece únicamente a esta sesión.
  // NO se persiste en riskSettingsTable.
  
  await Promise.all(["Inicialización IA: capital leído de IBKR", `Gestión de riesgo generada: $${risk.capitalUsd.toFixed(2)}`, "Analizando histórico de mercado real de IBKR"].map(async message => logger.info(message)));

  // ============================================================
  // DESCUBRIMIENTO DINÁMICO MEDIANTE IBKR MARKET SCANNER
  // ============================================================
  // No existe un universo fijo de símbolos.
  //
  // IBKR descubre dinámicamente los instrumentos activos del mercado
  // y devuelve directamente symbol + conid.
  //
  // El conid devuelto por el scanner se reutiliza para obtener el
  // histórico. No hacemos searchContract() nuevamente.
  // ============================================================


  // ============================================================
  // AEGIS — UNIVERSO DE MERCADOS
  // ============================================================
  // El universo de análisis ya no se descubre mediante IBKR.
  // IBKR se conserva exclusivamente para:
  //   - autenticación/cuenta
  //   - capital real
  //   - buying power
  //   - ejecución posterior en agent-engine
  //
  // AEGIS es ahora la fuente de verdad del universo.
  // ============================================================

  const aegisBridgeUrl = String(
    process.env.AEGIS_BRIDGE_URL ||
    "https://fraction-graduate-brewing.ngrok-free.dev",
  ).replace(/\/$/, "");

  type AegisUniverseResponse = {
    success?: boolean;
    universe?: {
      symbols?: unknown[];
    };
    symbols?: unknown[];
    companies?: unknown[];
    data?: unknown[];
  };

  const aegisResponse = await fetch(
    `${aegisBridgeUrl}/api/universe`,
    {
      headers: {
        Accept: "application/json",
      },
    },
  );

  if (!aegisResponse.ok) {
    throw new Error(
      `AEGIS Bridge ${aegisResponse.status}: ${(
        await aegisResponse.text()
      ).slice(0, 500)}`,
    );
  }

  const aegisData =
    await aegisResponse.json() as AegisUniverseResponse;

  const rawCompanies =
    Array.isArray(aegisData.universe?.symbols)
      ? aegisData.universe.symbols
      : Array.isArray(aegisData.symbols)
        ? aegisData.symbols
        : Array.isArray(aegisData.companies)
          ? aegisData.companies
          : Array.isArray(aegisData.data)
            ? aegisData.data
            : [];

  const aegisUniverse = rawCompanies
    .map(company => {
      if (typeof company === "string") {
        return company.trim().toUpperCase();
      }

      if (company && typeof company === "object") {
        const value = company as Record<string, unknown>;
        return String(
          value.symbol ||
          value.ticker ||
          "",
        ).trim().toUpperCase();
      }

      return "";
    })
    .filter(Boolean);

  if (!aegisUniverse.length) {
    throw new Error(
      "AEGIS no devolvió ningún mercado válido para análisis.",
    );
  }

    await addLog(
      "info",
      "agent",
      `AEGIS universe loaded: ${aegisUniverse.length} markets`,
    undefined,
    {
      source: "AEGIS",
      universeSize: aegisUniverse.length,
    },
  );

  // A partir de aquí el análisis trabaja únicamente con símbolos
  // proporcionados por AEGIS.
  const scannedContracts = aegisUniverse.map(symbol => ({
    symbol,
  }));


  logger.info(
    {
      scanner: "MOST_ACTIVE",
      location: "STK.US.MAJOR",
      discovered: scannedContracts.length,
      symbols: scannedContracts.slice(0, 20).map((item) => ({
        symbol: item.symbol,
      })),
    },
    "IBKR dynamic market scanner completed",
  );

  if (!scannedContracts.length) {
    throw new Error("IBKR market scanner no devolvió candidatos");
  }

  // Limit concurrent historical-data requests to avoid overwhelming
  // IBKR Client Portal and triggering transient 500/503 responses.
  const results: Array<QuantCandidate | null> = [];

  // Analizar todos los contratos devueltos por el scanner.
  const contractsToAnalyze = scannedContracts;

  // Máximo 2 solicitudes históricas simultáneas.
  const historyConcurrency = 2;

  // Pausa entre lotes para reducir 429/503 de IBKR Client Portal.
  const historyBatchDelayMs = 750;

  for (let i = 0; i < contractsToAnalyze.length; i += historyConcurrency) {
    const batch = contractsToAnalyze.slice(i, i + historyConcurrency);

    const batchResults = await Promise.all(
      batch.map(async (contract) => {
        try {
          // const bars = await client.getHistoricalData(
          //   contract.conid,
          //   "1y",
          //   "1d",
          // );

          const bridgeUrl = String(
            process.env.AEGIS_BRIDGE_URL ||
            "https://fraction-graduate-brewing.ngrok-free.dev",
          ).replace(/\/+$/, "");

          const symbol = String(contract.symbol || "").toUpperCase();

          const syncResponse = await fetch(
            `${bridgeUrl}/api/companies/${encodeURIComponent(symbol)}/sync-history`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                bar: "1d",
              }),
              signal: AbortSignal.timeout(60_000),
            },
          );

          if (!syncResponse.ok) {
            throw new Error(
              `AEGIS Bridge no pudo sincronizar ${symbol}: ` +
              `${syncResponse.status} ${(await syncResponse.text()).slice(0, 500)}`,
            );
          }

          const syncData = await syncResponse.json() as {
            success?: boolean;
            result?: {
              firstSync?: boolean;
            };
            error?: string;
          };

          if (!syncData.success) {
            throw new Error(
              `AEGIS Bridge informó error sincronizando ${symbol}: ` +
              `${syncData.error || "error desconocido"}`,
            );
          }

          const historyResponse = await fetch(
            `${bridgeUrl}/api/companies/${encodeURIComponent(symbol)}/history?bar=1d`,
            {
              method: "GET",
              signal: AbortSignal.timeout(60_000),
            },
          );

          if (!historyResponse.ok) {
            throw new Error(
              `AEGIS Bridge no pudo leer el histórico de ${symbol}: ` +
              `${historyResponse.status} ${(await historyResponse.text()).slice(0, 500)}`,
            );
          }

          const historyData = await historyResponse.json() as {
            success?: boolean;
            exists?: boolean;
            history?: IBKRHistoricalBar[];
            error?: string;
          };

          if (
            !historyData.success ||
            !historyData.exists ||
            !Array.isArray(historyData.history)
          ) {
            throw new Error(
              `No existe histórico válido para ${symbol}: ` +
              `${historyData.error || "respuesta inválida del Bridge"}`,
            );
          }

          const bars = historyData.history;

          logger.info(
            {
              symbol,
              firstSync: syncData.result?.firstSync ?? false,
              bars: bars.length,
            },
            "AEGIS Bridge historical data loaded",
          );

          if (bars.length < 120) return null;

          return analyzeHistory(contract.symbol, bars);
        } catch (error) {
          logger.warn(
            {
              err: error,
              symbol: contract.symbol,
            },
            "AI initialization skipped scanned symbol",
          );
          return null;
        }
      }),
    );

    results.push(...batchResults);

    // Esperar antes del siguiente lote para no bombardear IBKR.
    if (i + historyConcurrency < contractsToAnalyze.length) {
      await new Promise((resolve) =>
        setTimeout(resolve, historyBatchDelayMs),
      );
    }
  }

  const candidates: QuantCandidate[] =
    results.filter((c): c is QuantCandidate => c !== null);


  if (!candidates.length) throw new Error("No hubo datos históricos suficientes de IBKR para analizar el mercado");

  // Los candidatos NO se ordenan mediante cálculos locales.
  // La IA recibe todos los candidatos y decide cuáles son mejores.

  // ============================================================
  // SELECCION AUTONOMA DE LA IA
  // ============================================================
  // Todos los candidatos reales obtenidos de IBKR se entregan a la IA.
  //
  // La IA determina dinámicamente:
  // - qué probabilidad considera suficiente;
  // - cuántas oportunidades utilizar;
  // - qué capital asignar;
  // - qué riesgo asumir;
  // - qué oportunidades descartar.
  //
  // La IA recibe en sus instrucciones el criterio mínimo de probabilidad
  // y decide autónomamente qué nivel de convicción exigir en cada ciclo.
  // TypeScript no selecciona ni impone un umbral estratégico adicional.
  // ============================================================

  // ============================================================
// ANALISIS ENTREGADO A LA IA
// ============================================================
// La aplicación no calcula ni filtra una probabilidad histórica.
// Todos los candidatos reales obtenidos desde IBKR se entregan
// directamente a los agentes de IA.
//
// La IA es responsable de:
// - análisis técnico
// - cálculos estadísticos
// - probabilidad
// - expectativa matemática
// - impacto de comisiones
// - selección de estrategia
// - decisión TRADE / NO_TRADE
//
// TypeScript solamente obtiene y transporta los datos reales.
// ============================================================

// ============================================================
// SELECCIÓN Y RANKING DE MERCADOS
// ============================================================
//
// CMerd ya determinó CUÁNTOS mercados pueden pasar a inversión.
//
// El scanner descubre el universo.
// El histórico analiza TODOS los candidatos.
// La IA selectora compara y rankea TODOS.
// Solamente los mejores X pasan a noticias y decisión final.
// ============================================================

const selectedMarkets = await selectBestMarkets(
  candidates,
  cmerd.maxMarketsToInvest,
  risk,
);

if (!selectedMarkets.length) {
  logger.info(
    {
      analyzedCandidates: candidates.length,
      maxMarketsToInvest: cmerd.maxMarketsToInvest,
    },
    "AI market selection produced no eligible markets",
  );

  throw new Error(
    "La IA no seleccionó ningún mercado elegible para continuar el análisis",
  );
}

logger.info(
  {
    analyzedCandidates: candidates.length,
    maxMarketsToInvest: cmerd.maxMarketsToInvest,
    selectedMarkets: selectedMarkets.length,
    candidates: selectedMarkets.map(candidate => ({
      symbol: candidate.symbol,
      price: candidate.price,
    })),
  },
  "CMERD market selection completed; only selected markets continue",
);

// A partir de este punto:
//
// NOTICIAS → solamente mercados seleccionados.
// IA FINAL → solamente mercados seleccionados.
// positions[] → solamente mercados seleccionados.

const top = selectedMarkets;
const aiCandidates = selectedMarkets;

let researchSummary: string;
  let decision: AITradeDecision;

  try {
    // News research is intentionally kept for eligible candidates only.
    // This prevents unnecessary AI/API usage when the quantitative model
    // has already rejected the entire universe.
    researchSummary = await researchNews(aiCandidates);
    decision = await decideTrade(
      aiCandidates,
      risk,
      researchSummary,
      cmerd.maxMarketsToInvest,
    );
  } catch (error) {
    logger.warn(
      { err: error },
      "OpenAI, Gemini and Groq unavailable; creating safe NO_TRADE plan",
    );

    researchSummary =
      "Investigación IA no disponible temporalmente. No se ejecuta ninguna operación.";

    decision = {
      decision: "NO_TRADE",
      reasoning: "OpenAI, Gemini y Groq fallaron o agotaron su cuota. El sistema no inventa una decisión.",
      riskReasoning: "Protección de capital: sin confirmación válida de IA no se permite abrir una posición.",
      candidateEvaluations: [],
      positions: [],
    };
  }

  // La IA es responsable del análisis, cálculos, probabilidad,
  // expectativa, asignación y protección de cada posición.
  //
  // El backend solamente valida que la respuesta sea estructuralmente
  // ejecutable y que respete las restricciones financieras reales.
  return { risk, candidates: top, decision, researchSummary };
}

export async function persistAIPlan(
  result: AIPrepareResult,
): Promise<void> {
  const selected = result.decision.positions.map(position => ({
    position,
    candidate: result.candidates.find(
      candidate => candidate.symbol === position.symbol,
    ),
  }));

  logger.info(
    {
      decision: result.decision,
      risk: result.risk,
      selected: selected.map(({ position, candidate }) => ({
        symbol: position.symbol,
        side: position.side,
        price: candidate?.price ?? null,
        probability: position.probability,
        capitalAllocationUsd: position.capitalAllocationUsd,
      })),
    },
    "AI trading plan prepared",
  );
}
