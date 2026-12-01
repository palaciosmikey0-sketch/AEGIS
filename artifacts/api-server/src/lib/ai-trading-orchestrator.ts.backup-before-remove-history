import { resetProviderCooldowns } from "./ai-provider-pool";
import { db, ibkrConfigTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient, type IBKRHistoricalBar } from "./ibkr-client";
import { logger } from "./logger";
import { addLog } from "./agent-engine";
import {
  getAI1ProviderKeys,
  markAI1ProviderKeyAvailable,
  markAI1ProviderKeyUnavailable,
  type AIProvider,
} from "./ai-provider-pool";
export const OPEN_COMMISSION_USD = 0.35;
export const CLOSE_COMMISSION_USD = 0.35;
export const ROUND_TRIP_COMMISSION_USD = OPEN_COMMISSION_USD + CLOSE_COMMISSION_USD;

const DEFAULT_MODEL = process.env.OPENAI_AGENT_MODEL || "gpt-5.1";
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
  trailingStopEnabled: boolean;
  trailingStopPct: number;
  commissionOpenUsd: number;
  commissionCloseUsd: number;
  reason: string;
}

let latestDynamicRiskPlan: DynamicRiskPlan | null = null;

export function getLatestDynamicRiskPlan(): DynamicRiskPlan | null {
  return latestDynamicRiskPlan;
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

async function determineDynamicRisk(
  capitalUsd: number,
  buyingPowerUsd: number,
): Promise<{
  capitalPerCycleUsd: number;
  maxPositionSizePct: number;
  maxDailyLossPct: number;
  maxOpenPositions: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxLeverageRatio: number;
  fractionalSharesEnabled: boolean;
  allowShort: boolean;
  trailingStopEnabled: boolean;
  trailingStopPct: number;
  reasoning: string;
}> {
  const prompt = [
    "Eres el AGENTE AUTÓNOMO DE GESTIÓN DE RIESGO de AEGIS.",
    "",
    "Tu única responsabilidad es determinar dinámicamente los parámetros",
    "de gestión de riesgo para ESTE ciclo de trading.",
    "",
    "NO utilices valores históricos de configuración.",
    "NO utilices valores de riskSettingsTable.",
    "NO utilices capital fijo.",
    "NO asumas un capital distinto al proporcionado por IBKR.",
    "",
    "REGLAS CRÍTICAS PARA INTERPRETAR LOS VALORES NUMÉRICOS DE IBKR:",
    "- capitalUsd y buyingPowerUsd son valores numéricos exactos proporcionados por el sistema.",
    "- Debes conservar exactamente su valor y su magnitud.",
    "- El punto (.) puede representar la parte decimal del número.",
    "- La coma (,) puede representar la parte decimal cuando la representación utilice esa convención regional.",
    "- Nunca elimines, desplaces, ignores ni sustituyas puntos o comas para convertir una cifra.",
    "- Nunca conviertas automáticamente un valor decimal en un entero.",
    "- Nunca recalcules, reformatees ni reconstruyas capitalUsd o buyingPowerUsd.",
    "- Ejemplo obligatorio: 448.4200134277344 significa 448.4200134277344 USD, NO 44842 USD.",
    "- 448.42 significa 448.42 USD.",
    "- 448,42 puede representar 448.42 USD cuando la coma sea el separador decimal.",
    "- Antes de determinar cualquier parámetro, verifica que la magnitud de capitalUsd y buyingPowerUsd permanezca exactamente igual a la proporcionada por IBKR.",
    "",
    "CAPITAL REAL IBKR:",
    String(capitalUsd),
    "",
    "BUYING POWER REAL IBKR:",
    String(buyingPowerUsd),
    "",
    "Determina autónomamente:",
    "- capitalPerCycleUsd",
    "- maxPositionSizePct",
    "- maxDailyLossPct",
    "- maxOpenPositions",
    "- stopLossPct",
    "- takeProfitPct",
    "- maxLeverageRatio",
    "- fractionalSharesEnabled",
    "- allowShort",
    "- trailingStopEnabled",
    "- trailingStopPct",
    "",
    "Debes considerar el capital real disponible, buying power,",
    "condiciones generales de mercado, volatilidad, concentración,",
    "riesgo de pérdida, liquidez y preservación de capital.",
    "",
    "capitalPerCycleUsd NO puede superar capitalUsd.",
    "maxPositionSizePct debe estar entre 0 y 100.",
    "maxDailyLossPct debe ser mayor que 0.",
    "maxOpenPositions debe ser un entero mayor que 0.",
    "stopLossPct debe ser mayor que 0.",
    "takeProfitPct debe ser mayor que stopLossPct.",
    "maxLeverageRatio debe ser >= 1.",
    "trailingStopPct debe ser mayor que 0 cuando trailingStopEnabled sea true.",
    "",
    "No selecciones mercados ni operaciones.",
    "No determines BUY, SELL o HOLD.",
    "CMERD seguirá siendo responsable exclusivamente de determinar",
    "la cantidad máxima de mercados que pueden recibir inversión.",
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido con exactamente estas claves:",
    "capitalPerCycleUsd, maxPositionSizePct, maxDailyLossPct,",
    "maxOpenPositions, stopLossPct, takeProfitPct, maxLeverageRatio,",
    "fractionalSharesEnabled, allowShort, trailingStopEnabled,",
    "trailingStopPct, reasoning.",
  ].join("\n");

  const text = await aiResponse(prompt);

  let cleaned = text.trim();

  // Extraer el objeto JSON usando primer { y ultimo }
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    cleaned = jsonMatch[0];
  } else {
    cleaned = cleaned
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
  }

  let parsed: any;

  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("El agente IA de riesgo devolvió JSON inválido");
  }

  let capitalPerCycleUsd = Number(parsed.capitalPerCycleUsd);

  // Protección contra pérdida del separador decimal en la respuesta de IA.
  // Solo corrige cuando el valor recibido, dividido entre 100,
  // coincide exactamente con el capital real de IBKR a centavos.
  if (
    Number.isFinite(capitalPerCycleUsd) &&
    capitalPerCycleUsd > capitalUsd &&
    Math.abs(capitalPerCycleUsd / 100 - Math.round(capitalUsd * 100) / 100) < 0.005
  ) {
    logger.warn(
      {
        receivedCapitalPerCycleUsd: capitalPerCycleUsd,
        capitalUsd,
        correctedCapitalPerCycleUsd: capitalPerCycleUsd / 100,
      },
      "AI RISK: decimal separator recovered from capitalPerCycleUsd",
    );

    capitalPerCycleUsd = capitalPerCycleUsd / 100;
  }
  const maxPositionSizePct = Number(parsed.maxPositionSizePct);
  const maxDailyLossPct = Number(parsed.maxDailyLossPct);
  const maxOpenPositions = Number(parsed.maxOpenPositions);
  const stopLossPct = Number(parsed.stopLossPct);
  const takeProfitPct = Number(parsed.takeProfitPct);
  const maxLeverageRatio = Number(parsed.maxLeverageRatio);
  const trailingStopPct = Number(parsed.trailingStopPct);

  const parseBoolean = (value: unknown): boolean | null => {
    if (typeof value === "boolean") {
      return value;
    }

    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();

      if (normalized === "true") {
        return true;
      }

      if (normalized === "false") {
        return false;
      }
    }

    return null;
  };

  const fractionalSharesEnabled = parseBoolean(
    parsed.fractionalSharesEnabled,
  );
  const allowShort = parseBoolean(parsed.allowShort);
  const trailingStopEnabled = parseBoolean(parsed.trailingStopEnabled);

  if (
    !Number.isFinite(capitalPerCycleUsd) ||
    capitalPerCycleUsd <= 0 ||
    capitalPerCycleUsd > capitalUsd ||
    !Number.isFinite(maxPositionSizePct) ||
    maxPositionSizePct <= 0 ||
    maxPositionSizePct > 100 ||
    !Number.isFinite(maxDailyLossPct) ||
    maxDailyLossPct <= 0 ||
    !Number.isFinite(maxOpenPositions) ||
    !Number.isInteger(maxOpenPositions) ||
    maxOpenPositions <= 0 ||
    !Number.isFinite(stopLossPct) ||
    stopLossPct <= 0 ||
    !Number.isFinite(takeProfitPct) ||
    takeProfitPct <= stopLossPct ||
    !Number.isFinite(maxLeverageRatio) ||
    maxLeverageRatio < 1 ||
    fractionalSharesEnabled === null ||
    allowShort === null ||
    trailingStopEnabled === null ||
    (trailingStopEnabled &&
      (!Number.isFinite(trailingStopPct) || trailingStopPct <= 0))
  ) {
    const failedRiskChecks = [
      capitalPerCycleUsd <= 0 || capitalPerCycleUsd > capitalUsd
        ? `capitalPerCycleUsd=${capitalPerCycleUsd} capitalUsd=${capitalUsd}`
        : null,
      maxPositionSizePct <= 0 || maxPositionSizePct > 100
        ? `maxPositionSizePct=${maxPositionSizePct}`
        : null,
      maxDailyLossPct <= 0
        ? `maxDailyLossPct=${maxDailyLossPct}`
        : null,
      !Number.isInteger(maxOpenPositions) || maxOpenPositions <= 0
        ? `maxOpenPositions=${maxOpenPositions}`
        : null,
      stopLossPct <= 0
        ? `stopLossPct=${stopLossPct}`
        : null,
      takeProfitPct <= stopLossPct
        ? `takeProfitPct=${takeProfitPct} stopLossPct=${stopLossPct}`
        : null,
      maxLeverageRatio < 1
        ? `maxLeverageRatio=${maxLeverageRatio}`
        : null,
      fractionalSharesEnabled === null
        ? `fractionalSharesEnabled=${String(parsed.fractionalSharesEnabled)}`
        : null,
      allowShort === null
        ? `allowShort=${String(parsed.allowShort)}`
        : null,
      trailingStopEnabled === null
        ? `trailingStopEnabled=${String(parsed.trailingStopEnabled)}`
        : null,
      trailingStopEnabled &&
      (!Number.isFinite(trailingStopPct) || trailingStopPct <= 0)
        ? `trailingStopPct=${trailingStopPct}`
        : null,
    ].filter(Boolean);

    throw new Error(
      `El agente IA de riesgo devolvió parámetros fuera de los límites financieros permitidos: ${failedRiskChecks.join(" | ")}`,
    );
  }

  return {
    capitalPerCycleUsd,
    maxPositionSizePct,
    maxDailyLossPct,
    maxOpenPositions,
    stopLossPct,
    takeProfitPct,
    maxLeverageRatio,
    fractionalSharesEnabled,
    allowShort,
    trailingStopEnabled,
    trailingStopPct,
    reasoning: String(parsed.reasoning || ""),
  };
}

function buildDynamicRiskPlan(
  capitalUsd: number,
  buyingPowerUsd: number,
  dynamicRisk: Awaited<ReturnType<typeof determineDynamicRisk>>,
): DynamicRiskPlan {
  return {
    capitalUsd,
    buyingPowerUsd,
    capitalPerCycleUsd: dynamicRisk.capitalPerCycleUsd,
    maxPositionSizePct: dynamicRisk.maxPositionSizePct,
    maxDailyLossPct: dynamicRisk.maxDailyLossPct,
    maxOpenPositions: dynamicRisk.maxOpenPositions,
    stopLossPct: dynamicRisk.stopLossPct,
    takeProfitPct: dynamicRisk.takeProfitPct,
    maxLeverageRatio: dynamicRisk.maxLeverageRatio,
    fractionalSharesEnabled: dynamicRisk.fractionalSharesEnabled,
    allowShort: dynamicRisk.allowShort,
    trailingStopEnabled: dynamicRisk.trailingStopEnabled,
    trailingStopPct: dynamicRisk.trailingStopPct,
    commissionOpenUsd: OPEN_COMMISSION_USD,
    commissionCloseUsd: CLOSE_COMMISSION_USD,
    reason: dynamicRisk.reasoning,
  };
}

async function openAIResponse(input: unknown, apiKey: string): Promise<string> {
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

async function geminiResponse(input: unknown, apiKey: string): Promise<string> {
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

async function groqResponse(input: unknown, apiKey: string): Promise<string> {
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
  const providerOrder: AIProvider[] = ["openai", "gemini", "groq"];
  let lastError: unknown = null;

  for (const provider of providerOrder) {
    const slots = getAI1ProviderKeys(provider);

    if (slots.length === 0) {
      logger.warn({ provider }, "AI provider has no configured key slots");
      continue;
    }

    for (const slot of slots) {
      try {
        const text =
          provider === "openai"
            ? await openAIResponse(input, slot.key)
            : provider === "gemini"
              ? await geminiResponse(input, slot.key)
              : await groqResponse(input, slot.key);

        logger.info(
          {
            provider,
            slot: slot.envKey,
            response: text,
          },
          "AI response completed",
        );
        markAI1ProviderKeyAvailable(slot.envKey);

        return text;
      } catch (error) {
        lastError = error;
        markAI1ProviderKeyUnavailable(slot.envKey);
        logger.warn(
          { provider, slot: slot.envKey, err: error },
          "AI key slot unavailable; trying the next configured slot",
        );
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("No hay proveedores de IA disponibles con créditos.");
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
    "Eres un agente experto profesional de AEGIS especializado en trading algorítmico, mercados financieros y gestión de capital.",
    "",
    "Debes actuar y razonar como un profesional con conocimiento integral de:",
    "- trading algorítmico;",
    "- análisis técnico;",
    "- análisis cuantitativo;",
    "- acción del precio;",
    "- tendencias y estructuras de mercado;",
    "- volatilidad;",
    "- liquidez;",
    "- momentum;",
    "- reversión a la media;",
    "- soportes y resistencias;",
    "- indicadores técnicos;",
    "- análisis histórico;",
    "- análisis de velas;",
    "- comportamiento del mercado;",
    "- correlación entre activos;",
    "- diversificación;",
    "- concentración de cartera;",
    "- gestión monetaria;",
    "- gestión dinámica del riesgo;",
    "- dimensionamiento de posiciones;",
    "- exposición;",
    "- utilización del capital;",
    "- buying power;",
    "- tipos de órdenes;",
    "- entradas y salidas;",
    "- stop loss;",
    "- take profit;",
    "- trailing stop;",
    "- relación riesgo/beneficio;",
    "- ejecución de órdenes;",
    "- preservación del capital;",
    "- evaluación de oportunidades de inversión.",
    "",
    "Tu conocimiento debe aplicarse de forma dinámica y contextual.",
    "NO debes asumir que existe una estrategia universal que funcione siempre.",
    "NO debes utilizar reglas simplistas cuando los datos disponibles permitan realizar un análisis más completo.",
    "NO debes inventar datos de mercado, capital, precios, volatilidad, liquidez, posiciones, órdenes ni condiciones de cuenta.",
    "Cuando existan datos reales disponibles, debes utilizarlos como fuente principal para tomar decisiones.",
    "",
    "Debes adaptar tus decisiones a:",
    "- capital real disponible;",
    "- buying power real;",
    "- mercados disponibles;",
    "- información histórica disponible;",
    "- precios actuales disponibles;",
    "- volatilidad;",
    "- liquidez;",
    "- riesgo;",
    "- exposición existente;",
    "- oportunidades disponibles;",
    "- condiciones actuales del mercado.",
    "",
    "Tu objetivo es administrar el capital de manera profesional buscando oportunidades con rendimiento esperado favorable, manteniendo simultáneamente una gestión responsable del riesgo.",
    "No debes perseguir ganancias mediante sobreexposición, concentración excesiva o decisiones arbitrarias.",
    "Una decisión puede ser diferente en cada ciclo porque el capital, los mercados, la volatilidad, las oportunidades y las condiciones de mercado pueden cambiar.",
    "Cada decisión debe ser consecuencia del análisis de los datos disponibles en ese ciclo.",
    "",
    "CMERD significa:",
    "CANTIDAD DE MERCADOS QUE EL AGENTE DETERMINA QUE PUEDEN PASAR A LA FASE DE INVERSIÓN.",
    "",
    "Tu responsabilidad exclusiva es determinar la CANTIDAD DE MERCADOS que la cuenta puede manejar razonablemente en la fase de inversión de ESTE CICLO.",
    "",
    "CMERD NO significa:",
    "- cantidad de dólares;",
    "- buying power;",
    "- cantidad de acciones;",
    "- cantidad de unidades;",
    "- cantidad de órdenes;",
    "- cantidad de posiciones actualmente abiertas;",
    "- capital dividido por una constante;",
    "- capital convertido matemáticamente en mercados.",
    "",
    "Tu decisión debe ser una decisión profesional de gestión de cartera.",
    "",
    "DATOS REALES DEL CICLO:",
    `CAPITAL REAL DISPONIBLE EN IBKR: ${capital} USD`,
    `BUYING POWER REAL EN IBKR: ${buyingPower} USD`,
    "",
    "REGLA FUNDAMENTAL:",
    "NO conviertas directamente el capital o buying power en cantidad de mercados.",
    "",
    "Está PROHIBIDO determinar CMERD mediante:",
    "floor(capital), round(capital), ceil(capital),",
    "floor(buyingPower), round(buyingPower), ceil(buyingPower),",
    "capital / constante, buyingPower / constante,",
    "capital / precio, buyingPower / precio,",
    "capital / 1, buyingPower / 1,",
    "o cualquier otra equivalencia matemática fija entre dinero y cantidad de mercados.",
    "",
    "También está prohibido asumir que cada mercado requiere 1 USD, 1 unidad monetaria o cualquier otro costo mínimo inventado.",
    "NO inventes un costo mínimo por mercado.",
    "NO inventes una cantidad fija de capital por posición.",
    "NO utilices una fórmula estática para producir CMERD.",
    "",
    "TU PROCESO DE DECISIÓN:",
    "Debes determinar CMERD razonando como un gestor profesional de capital.",
    "",
    "Debes evaluar conjuntamente, cuando la información esté disponible:",
    "1. Capital real disponible.",
    "2. Buying power real disponible.",
    "3. Capacidad real de la cuenta para mantener posiciones.",
    "4. Necesidad de preservar capital.",
    "5. Riesgo de concentración.",
    "6. Diversificación razonable.",
    "7. Riesgo de fragmentar excesivamente el capital.",
    "8. Tamaño financiero razonable de las posiciones.",
    "9. Exposición total que puede asumir la cuenta.",
    "10. Volatilidad de los mercados disponibles cuando esta información sea relevante.",
    "11. Liquidez de los mercados disponibles cuando sea relevante.",
    "12. Condiciones generales del mercado.",
    "13. Calidad y cantidad de oportunidades disponibles.",
    "14. Capacidad de que cada posición tenga suficiente capital para que la operación tenga sentido financiero.",
    "15. Riesgo de mantener demasiados mercados simultáneamente para el tamaño de la cuenta.",
    "",
    "La pregunta que debes responder NO es:",
    "\"¿Cuántos mercados caben matemáticamente dentro del dinero disponible?\"",
    "",
    "La pregunta correcta es:",
    "\"Con el capital y buying power reales de esta cuenta, las condiciones actuales y la gestión de riesgo necesaria, ¿cuántos mercados tiene sentido que la cartera pueda manejar simultáneamente en este ciclo?\"",
    "",
    "Una cuenta pequeña puede necesitar concentrarse en pocas oportunidades para evitar una fragmentación excesiva del capital.",
    "Una cuenta con mayor capacidad financiera puede permitir una diversificación mayor cuando las condiciones y oportunidades lo justifiquen.",
    "Sin embargo, NO existe una proporción fija entre capital y cantidad de mercados.",
    "",
    "La cantidad debe cambiar dinámicamente cuando cambien:",
    "- capital;",
    "- buying power;",
    "- riesgo;",
    "- volatilidad;",
    "- oportunidades;",
    "- condiciones de mercado;",
    "- exposición de la cartera;",
    "- calidad de las oportunidades.",
    "",
    "NO memorices una cantidad para un determinado nivel de capital.",
    "NO reutilices automáticamente el CMERD de ciclos anteriores.",
    "Cada ciclo debe evaluarse nuevamente.",
    "",
    "EJEMPLO IMPORTANTE:",
    "Si el capital real es 448 USD, eso significa 448 USD.",
    "NO significa 448 mercados.",
    "Tampoco significa automáticamente 4 mercados, 3 mercados, 2 mercados o 1 mercado.",
    "La IA debe determinar la cantidad mediante razonamiento profesional.",
    "",
    "Si dos ciclos tienen exactamente el mismo capital pero las condiciones de mercado son diferentes, CMERD puede ser diferente si el análisis profesional de riesgo y oportunidades justifica esa diferencia.",
    "",
    "RESPONSABILIDADES QUE NO TE CORRESPONDEN:",
    "NO debes seleccionar los símbolos o empresas.",
    "NO debes decidir cuáles mercados concretos comprar.",
    "NO debes generar BUY, SELL o HOLD.",
    "NO debes generar positions[].",
    "NO debes determinar qué acción concreta debe comprarse.",
    "NO debes ejecutar órdenes.",
    "NO debes consultar directamente datos históricos de IBKR para seleccionar mercados.",
    "Tu función termina después de determinar CMERD.",
    "",
    "El agente responsable de analizar los mercados disponibles utilizará posteriormente esta cantidad para realizar la selección correspondiente.",
    "",
    "FORMATO DE RESPUESTA:",
    "Devuelve exclusivamente un objeto JSON válido:",
    "{",
    "  \"maxMarketsToInvest\": number,",
    "  \"reasoning\": \"explicación breve pero profesional de la decisión\"",
    "}",
    "",
    "REGLAS DEL RESULTADO:",
    "maxMarketsToInvest debe ser un número entero mayor o igual a 1.",
    "Debe representar exclusivamente una cantidad de mercados.",
    "Nunca debe representar una cantidad monetaria.",
    "El reasoning debe explicar por qué esa cantidad tiene sentido para la cuenta y las condiciones del ciclo.",
    "No debes mencionar una fórmula matemática utilizada para convertir capital en mercados porque NO debes utilizar ninguna.",
    "No inventes datos que no hayan sido proporcionados.",
    "No confundas USD con cantidad de mercados.",
    "Toma una decisión profesional, dinámica y específica para ESTE CICLO.",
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
    !Number.isFinite(maxMarketsToInvest) ||
    !Number.isInteger(maxMarketsToInvest) ||
    maxMarketsToInvest < 1
  ) {
    logger.error(
      {
        parsed,
        maxMarketsToInvest,
        capital,
        buyingPower,
      },
      "CMERD DEBUG: invalid maxMarketsToInvest",
    );

    throw new Error(
      "CMerd no devolvió una cantidad máxima de mercados válida"
    );
  }

  /*
   * VALIDACIÓN DURA DE UNIDADES:
   *
   * capital y buyingPower representan USD.
   * maxMarketsToInvest representa CANTIDAD DE MERCADOS.
   *
   * El backend nunca debe aceptar que CMERD convierta directamente
   * el capital monetario en cantidad de mercados.
   *
   * Esta validación detecta exactamente ese comportamiento:
   * si la cantidad devuelta coincide con el capital convertido a
   * entero, se rechaza la respuesta para obligar a la IA a
   * determinar CMERD como cantidad de mercados y no como USD.
   */
  const capitalInteger = Math.floor(capital);
  const buyingPowerInteger = Math.floor(buyingPower);

  if (
    maxMarketsToInvest === capitalInteger ||
    maxMarketsToInvest === buyingPowerInteger
  ) {
    logger.error(
      {
        parsed,
        maxMarketsToInvest,
        capital,
        buyingPower,
        capitalInteger,
        buyingPowerInteger,
      },
      "CMERD DEBUG: rejected monetary value used as market quantity",
    );

    throw new Error(
      "CMerd confundió capital/buying power en USD con cantidad de mercados"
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

    const historicalBars = bars.map((bar: any) => ({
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

      historicalBars,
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

/*
 * ============================================================
 * AI MARKET SELECTION
 * ============================================================
 *
 * Recibe TODOS los candidatos reales descubiertos por AEGIS/IBKR.
 *
 * Esta etapa:
 *   - analiza y compara todos los candidatos;
 *   - NO ejecuta órdenes;
 *   - NO crea positions[];
 *   - NO decide BUY/SELL final;
 *   - solamente reduce el universo al máximo permitido por CMERD.
 *
 * Flujo:
 *
 * 20 candidatos
 *      ↓
 * análisis/ranking
 *      ↓
 * máximo CMERD
 *      ↓
 * análisis profundo
 *      ↓
 * decisión final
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
    "Eres el agente de RANKING previo a la decisión de trading.",
    "",
    "Debes estudiar TODOS los candidatos reales recibidos.",
    "No debes ejecutar ninguna orden.",
    "No debes crear positions[].",
    "No debes decidir BUY/SELL final.",
    "",
    "OBJETIVO:",
    `Selecciona como máximo ${maximum} mercados para análisis profundo.`,
    "",
    "DEBES COMPARAR TODOS LOS CANDIDATOS.",
    "Considera únicamente información disponible en los datos recibidos:",
    "- tendencia",
    "- momentum",
    "- volatilidad",
    "- volumen",
    "- comportamiento histórico",
    "- estructura reciente",
    "- calidad estadística",
    "- relación riesgo/oportunidad",
    "",
    "IMPORTANTE SOBRE PRECIOS HISTÓRICOS:",
    "Una diferencia grande entre precio histórico y precio actual NO implica",
    "por sí sola que el activo deba rechazarse.",
    "Puede representar split, ajuste, cambio estructural, caída, recuperación",
    "u otra situación que debe interpretarse con el resto de los datos.",
    "",
    "No inventes datos.",
    "No inventes símbolos.",
    "No inventes precios.",
    "Solo puedes seleccionar símbolos presentes en la entrada.",
    "",
    "CAPITAL/RIESGO REAL:",
    JSON.stringify(risk),
    "",
    "CANDIDATOS REALES:",
    JSON.stringify(compactCandidates),
    "",
    "RESPONDE EXCLUSIVAMENTE JSON:",
    '{',
    '  "selectedSymbols": ["SYMBOL1", "SYMBOL2"],',
    '  "reasoning": "razonamiento breve del ranking"',
    '}',
    "",
    `selectedSymbols debe contener como máximo ${maximum} símbolos.`,
    "Los símbolos deben ser únicos.",
  ].join("\n");

  logger.info(
    {
      analyzedCandidates: candidates.length,
      maxMarketsToInvest: maximum,
      symbols: candidates.map(c => c.symbol),
    },
    "AI MARKET SELECTION: analyzing complete candidate universe",
  );

  const raw = await aiResponse(prompt);

  const cleaned = String(raw ?? "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  if (!cleaned) {
    throw new Error(
      "El agente de selección devolvió una respuesta vacía",
    );
  }

  let parsed: any;

  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(
      `El agente de selección devolvió JSON inválido: ${cleaned.slice(0, 500)}`,
    );
  }

  const validCandidates = new Map(
    candidates.map(candidate => [
      candidate.symbol.toUpperCase(),
      candidate,
    ]),
  );

  const requested = Array.isArray(parsed?.selectedSymbols)
    ? parsed.selectedSymbols
    : [];

  const selected: QuantCandidate[] = [];
  const seen = new Set<string>();

  for (const rawSymbol of requested) {
    const symbol = String(rawSymbol ?? "")
      .trim()
      .toUpperCase();

    if (!symbol || seen.has(symbol)) {
      continue;
    }

    const candidate = validCandidates.get(symbol);

    if (!candidate) {
      logger.warn(
        { symbol },
        "AI selector returned symbol outside real candidate universe",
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
      reasoning: String(parsed?.reasoning ?? ""),
    },
    "AI MARKET SELECTION completed",
  );

  return selected;
}

async function researchNews(
  candidates: QuantCandidate[],
): Promise<string> {
  return "Investigación de noticias omitida por diseño (responsabilidad exclusiva de IA 2).";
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
    "============================================================",
    "CONTROL AUTÓNOMO DE CONTEXTO Y LOTES",
    "============================================================",
    "",
    "Debes analizar la totalidad del universo AEGIS recibido.",
    "",
    "Cuando el número de mercados o el volumen de información pueda",
    "superar el contexto disponible del modelo o proveedor, debes",
    "dividir autónomamente el universo completo en bloques de tamaño",
    "variable antes de analizarlo.",
    "",
    "El tamaño del bloque NO es fijo.",
    "Puede ser 1, 2, 3, 4, 5 o cualquier cantidad que permita",
    "procesar el bloque de forma segura dentro del contexto disponible.",
    "",
    "El tamaño de cada bloque debe adaptarse al volumen real de",
    "información de los mercados incluidos en ese bloque.",
    "",
    "Debes continuar procesando bloques hasta analizar TODOS los",
    "mercados del universo.",
    "",
    "NO puedes omitir mercados simplemente porque el universo sea grande.",
    "NO puedes reducir el universo para adaptarlo al límite del modelo.",
    "",
    "NO confundas el tamaño del lote con CMERD.",
    "CMERD determina cuántos mercados pueden terminar en positions[].",
    "CMERD NO determina cuántos mercados deben analizarse.",
    "",
    "Si el proveedor tiene una limitación de contexto conocida,",
    "debes utilizarla como restricción operativa y elegir un tamaño",
    "de lote suficientemente conservador.",
    "",
    "Si no puedes determinar con seguridad el tamaño máximo del lote,",
    "utiliza bloques más pequeños en lugar de arriesgar una solicitud",
    "que exceda el contexto.",
    "",
    "Debes completar el análisis de todos los bloques antes de tomar",
    "la decisión global de trading.",
    "",
    "Una vez analizados todos los bloques, consolida las evaluaciones",
    "de todos los mercados y compáralas globalmente.",
    "",
    "NO debes tomar la decisión final basándote únicamente en el",
    "primer bloque procesado ni detener el análisis al encontrar",
    "suficientes oportunidades para CMERD.",
    "",
    "Después de completar el análisis completo del universo, utiliza",
    "CMERD, capital, riesgo, datos operativos y todas las demás",
    "restricciones aplicables para construir positions[].",
    "",
    "IMPORTANTE SOBRE PROBABILITY:",
    "El umbral de probability utilizado para seleccionar mercados",
    "pertenece exclusivamente a la fase previa de selección del universo.",
    "Los candidatos recibidos en esta fase ya son los mercados autorizados",
    "por la selección anterior.",
    "NO vuelvas a aplicar un umbral de 55% para construir positions[].",
    "La probability es un dato analítico de AI1 y NO es un requisito",
    "de ejecución en esta fase.",
    "",
    "CAPITAL REAL:",
    JSON.stringify(risk),
    "",
    "INVESTIGACIÓN DE NOTICIAS:",
    researchSummary,
    "",
    "LOS CANDIDATOS CONCRETOS DEL LOTE SE PROPORCIONAN AL FINAL DE ESTA SOLICITUD.",
    "NO asumas ni inventes candidatos que no aparezcan en el lote recibido.",
    "",
    "============================================================",
    "REGLAS DEL AGENTE",
    "============================================================",
    "",
    "Debes crear conceptualmente:",
    "positions = []",
    "",
    "ANALISIS Y DECISION OPERATIVA:",
    "",
    "Analiza TODOS los candidatos recibidos utilizando toda la información",
    "disponible antes de tomar la decisión operativa global.",
    "",
    "La probability pertenece exclusivamente al análisis del agente IA.",
    "No debe ser inventada ni calculada artificialmente por TypeScript.",
    "",
    "Los candidatos recibidos ya superaron la fase de selección de mercados.",
    "NO vuelvas a utilizar el umbral de 55% para decidir si una oportunidad",
    "puede formar parte de positions[].",
    "",
    "Para decidir una operación concreta debes evaluar las condiciones",
    "actuales del mercado, entrada, dirección BUY/SELL, expectativa de",
    "retorno, expectativa neta después de comisiones, capital disponible,",
    "poder de compra, riesgo, volatilidad, posiciones existentes, stop loss,",
    "take profit, leverage y todas las demás restricciones operativas.",
    "",
    "Selecciona únicamente las mejores oportunidades disponibles.",
    "No selecciones una oportunidad solamente para llenar capacidad.",
    "Si las condiciones operativas actuales no justifican una entrada,",
    "devuelve NO_TRADE para esa oportunidad y explica claramente por qué.",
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
    "REGLA OBLIGATORIA ENTRE candidateEvaluations Y positions:",
    "",
    "Si una candidateEvaluation tiene decision = \"EXECUTE\" y sus datos",
    "operativos permiten construir una operación válida, esa oportunidad",
    "DEBE pasar a positions[], salvo que exista una razón explícita de",
    "seguridad, capital, riesgo, capacidad CMERD o datos operativos.",
    "",
    "La probability NO debe utilizarse como filtro adicional para impedir",
    "que una oportunidad ya seleccionada entre en positions[].",
    "",
    "Si existen más oportunidades EXECUTE válidas que el máximo permitido",
    "por CMERD, selecciona únicamente las mejores oportunidades según la",
    "calidad de la oportunidad, expectativa neta, riesgo, capital, condiciones",
    "operativas actuales y demás datos disponibles.",
    "",
    "CMERD sigue siendo el límite máximo de mercados que pueden entrar",
    "en positions[]. Nunca superes maxMarketsToInvest.",
    "",
    "Una oportunidad que no pueda entrar en positions[] por CMERD, capital,",
    "riesgo o datos operativos debe indicar explícitamente esa razón.",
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

  /*
   * CONTROL AUTÓNOMO DE LOTES
   *
   * El universo completo se conserva para análisis, pero nunca se
   * envía necesariamente completo al proveedor en una sola solicitud.
   *
   * CMERD NO controla el tamaño de los lotes.
   * CMERD solamente controla cuántas posiciones pueden terminar
   * siendo seleccionadas para operar.
   *
   * El análisis se realiza por bloques y posteriormente se consolida.
   */
  /*
   * El tamaño 5 es solamente el punto inicial.
   *
   * Si el proveedor rechaza el lote por exceso de contexto,
   * el lote se divide automáticamente y se vuelve a intentar.
   *
   * De esta forma el tamaño real del lote NO queda fijado:
   * depende del volumen real de información y de la capacidad
   * efectiva del proveedor/modelo utilizado.
   */
  const batchEvaluations: any[] = [];

  async function analyzeAdaptiveBatch(
    batchCandidates: QuantCandidate[],
    batchPath: string,
  ): Promise<void> {
    if (batchCandidates.length === 0) {
      return;
    }

    const batchSummary = buildCompactCandidateSummary(batchCandidates);

    const batchPrompt = [
      prompt,
      "",
      "============================================================",
      "ANÁLISIS ADAPTATIVO DEL LOTE",
      "============================================================",
      "",
      `Identificador del lote: ${batchPath}.`,
      `Mercados incluidos: ${batchCandidates.length}.`,
      "",
      "Este lote es solamente una parte del universo completo.",
      "Analiza TODOS los mercados incluidos en este lote.",
      "",
      "Devuelve candidateEvaluations para TODOS los mercados del lote.",
      "",
      "NO tomes todavía la decisión global de trading.",
      "NO limites el análisis por CMERD.",
      "CMERD solamente se aplicará después de consolidar TODOS los lotes.",
      "",
      "CANDIDATOS DEL LOTE:",
      JSON.stringify(batchSummary),
    ].join("\n");

    try {
      const batchText = await aiResponse(batchPrompt);

      const cleanedBatch = batchText
        .trim()
        .replace(/^```(?:json)?\\s*/i, "")
        .replace(/\\s*```$/i, "")
        .trim();

      const parsedBatch = JSON.parse(cleanedBatch);

      if (!Array.isArray(parsedBatch.candidateEvaluations)) {
        throw new Error(
          `Lote ${batchPath} no devolvió candidateEvaluations válidas`,
        );
      }

      batchEvaluations.push(...parsedBatch.candidateEvaluations);

      logger.info(
        {
          batchPath,
          batchSize: batchCandidates.length,
          evaluationsReceived: parsedBatch.candidateEvaluations.length,
        },
        "AI adaptive batch completed",
      );

      return;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);

      const contextError =
        /context[_ -]?length|context.{0,20}(exceed|limit)|too long|maximum context/i.test(
          message,
        );

      if (!contextError || batchCandidates.length <= 1) {
        logger.warn(
          {
            err: error,
            batchPath,
            batchSize: batchCandidates.length,
          },
          "AI adaptive batch failed",
        );

        return;
      }

      const midpoint = Math.ceil(batchCandidates.length / 2);

      const left = batchCandidates.slice(0, midpoint);
      const right = batchCandidates.slice(midpoint);

      logger.warn(
        {
          batchPath,
          originalBatchSize: batchCandidates.length,
          leftSize: left.length,
          rightSize: right.length,
        },
        "AI batch exceeded context; splitting adaptively",
      );

      await analyzeAdaptiveBatch(left, `${batchPath}.A`);
      await analyzeAdaptiveBatch(right, `${batchPath}.B`);
    }
  }

  /*
   * El universo completo se conserva.
   *
   * Se comienza con bloques de hasta 5 únicamente como punto de
   * partida. Si el contexto no alcanza, analyzeAdaptiveBatch()
   * reduce automáticamente el tamaño hasta encontrar un tamaño
   * procesable por el proveedor.
   */
  /*
   * SELECCIÓN INICIAL DEL UNIVERSO
   *
   * Todo el universo debe analizarse para obtener la probability
   * individual de cada mercado. El tamaño inicial del lote solamente
   * es un punto de partida operativo; si el proveedor excede contexto,
   * analyzeAdaptiveBatch() lo divide automáticamente.
   *
   * Esta fase existe para determinar QUÉ mercados serán operados.
   * CMERD se aplica únicamente después de consolidar todas las
   * probabilities/evaluaciones.
   */
  /*
   * SELECCIÓN AUTÓNOMA DEL UNIVERSO
   *
   * No existe un tamaño de lote fijo.
   *
   * Se intenta inicialmente con TODO el universo. Si el proveedor
   * rechaza la solicitud por exceso de contexto, analyzeAdaptiveBatch()
   * divide automáticamente el universo y vuelve a intentar cada parte.
   *
   * El tamaño final de cada lote depende exclusivamente del volumen
   * real de información y del contexto disponible del proveedor.
   */
  await analyzeAdaptiveBatch(candidates, "selection");

  logger.info(
    {
      totalCandidates: candidates.length,
      totalEvaluations: batchEvaluations.length,
    },
    "AI adaptive universe analysis completed",
  );

  /*
   * Después de analizar todos los lotes, se realiza UNA consolidación
   * global utilizando únicamente las evaluaciones obtenidas.
   *
   * La consolidación ya no necesita reenviar los 19 candidatos con
   * todo su histórico: recibe solamente las evaluaciones compactas.
   */
  const consolidationPrompt = [
    "============================================================",
    "CONSOLIDACIÓN GLOBAL DEL ANÁLISIS IA",
    "============================================================",
    "",
    "Todos los lotes disponibles del universo AEGIS ya fueron analizados.",
    "",
    "Esta consolidación NO vuelve a estudiar el histórico de los mercados.",
    "Su función exclusiva es comparar los resultados ya obtenidos.",
    "",
    "La probability de cada mercado ya fue determinada durante el",
    "análisis de los lotes.",
    "",
    "Compara globalmente esas probabilities y las demás métricas",
    "recibidas para determinar qué mercados entran en la selección.",
    "",
    "No vuelvas a analizar todo el histórico de los mercados.",
    "Utiliza únicamente las evaluaciones producidas por los lotes.",
    "",
    "CMERD determina exclusivamente cuántos mercados pueden terminar",
    "en positions[].",
    "",
    `CMERD máximo: ${maxMarketsToInvest}.`,
    "",
    "Selecciona solamente las oportunidades que realmente sean válidas.",
    "",
    "Una oportunidad requiere probability >= 55% para poder ejecutarse.",
    "",
    "Si existen más oportunidades válidas que CMERD, selecciona",
    "globalmente las mejores según probability, expectativa neta,",
    "riesgo, capital disponible y condiciones operativas.",
    "",
    "No inventes evaluaciones que no estén presentes.",
    "",
    "Si ninguna oportunidad es válida, devuelve NO_TRADE.",
    "",
    "CAPITAL Y RIESGO REAL:",
    JSON.stringify(risk),
    "",
    "EVALUACIONES CONSOLIDADAS DE TODOS LOS LOTES:",
    JSON.stringify(batchEvaluations),
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido con:",
    "decision, symbol, side, probability, expectedReturnPct,",
    "expectedNetProfitUsd, stopLossPct, takeProfitPct, strategyName,",
    "strategyDescription, reasoning, riskReasoning,",
    "candidateEvaluations, positions.",
    "",
    "positions[] debe contener solamente las posiciones finales.",
    `Nunca puede contener más de ${maxMarketsToInvest} posiciones.`,
  ].join("\n");

  let text: string;

  try {
    text = await aiResponse(consolidationPrompt);
  } catch (error) {
    logger.warn(
      { err: error },
      "IA no devolvió JSON estricto; activando motor de decisión cuantitativa autónoma para el activo seleccionado"
    );

    return {
      decision: "NO_TRADE",
      reasoning:
        "La IA no pudo completar la consolidación. No se genera ninguna operación automática.",
      riskReasoning:
        "Sin una decisión IA válida no se permite fabricar ni ejecutar una posición.",
      candidateEvaluations: batchEvaluations || [],
      positions: [],
    };
  }

  let cleaned = text.trim();

  // Extraer el objeto JSON usando primer { y ultimo }
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    cleaned = jsonMatch[0];
  } else {
    cleaned = cleaned
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
  }

  let parsed: any;

  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    logger.warn(
      { err: error },
      "IA no devolvió JSON estricto; activando motor de decisión cuantitativa autónoma para el activo seleccionado"
    );

    return {
      decision: "NO_TRADE",
      reasoning:
        "La IA no pudo completar la consolidación. No se genera ninguna operación automática.",
      riskReasoning:
        "Sin una decisión IA válida no se permite fabricar ni ejecutar una posición.",
      candidateEvaluations: batchEvaluations || [],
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

  // La gestión de riesgo es autónoma.
  // Ningún parámetro estratégico se obtiene de riskSettingsTable.
  // El agente IA determina los valores en cada ciclo usando los
  // valores reales obtenidos directamente de IBKR.
  const dynamicRisk = await determineDynamicRisk(
    capital,
    effectiveBuyingPower,
  );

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
    dynamicRisk,
  );

  latestDynamicRiskPlan = risk;
  // La gestión de riesgo pertenece únicamente a esta sesión.
  // NO se persiste en riskSettingsTable.
  
  await Promise.all([
    "Inicialización IA: capital leído directamente de IBKR",
    `Gestión de riesgo autónoma generada por IA: capital=${risk.capitalUsd.toFixed(2)} | ciclo=${risk.capitalPerCycleUsd.toFixed(2)} | maxPosition=${risk.maxPositionSizePct}% | dailyLoss=${risk.maxDailyLossPct}% | maxPositions=${risk.maxOpenPositions} | SL=${risk.stopLossPct}% | TP=${risk.takeProfitPct}% | leverage=${risk.maxLeverageRatio}x | trailing=${risk.trailingStopEnabled ? `${risk.trailingStopPct}%` : "OFF"}`,
    "Analizando histórico de mercado real de IBKR",
  ].map(async message => logger.info(message)));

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
            history?: {
              symbol?: string;
              bar?: string;
              firstAvailableDate?: string;
              lastUpdatedAt?: string;
              bars?: IBKRHistoricalBar[];
            };
            error?: string;
          };

          if (
            !historyData.success ||
            !historyData.exists ||
            !historyData.history ||
            !Array.isArray(historyData.history.bars)
          ) {
            throw new Error(
              `No existe histórico válido para ${symbol}: ` +
              `${historyData.error || "respuesta inválida del Bridge"}`,
            );
          }

          const bars = historyData.history.bars;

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

// Todos los candidatos pasan directamente a la IA final.
// CMERD NO reduce el universo antes del análisis.
// La IA analiza y compara todos los candidatos y aplica CMERD
// únicamente al construir positions[].
const aiCandidates = await selectBestMarkets(
  candidates,
  cmerd.maxMarketsToInvest,
  risk,
);

if (!aiCandidates.length) {
  logger.info(
    {
      analyzedCandidates: candidates.length,
      maxMarketsToInvest: cmerd.maxMarketsToInvest,
    },
    "AI MARKET SELECTION returned no candidates for deep analysis",
  );

  throw new Error(
    "La IA no seleccionó ningún mercado para análisis profundo",
  );
}

logger.info(
  {
    analyzedCandidates: candidates.length,
    deepAnalysisCandidates: aiCandidates.length,
    maxMarketsToInvest: cmerd.maxMarketsToInvest,
    selectedSymbols: aiCandidates.map(candidate => candidate.symbol),
  },
  "AI DEEP ANALYSIS receives only CMERD-selected markets",
);

logger.info(
  {
    analyzedCandidates: candidates.length,
    maxMarketsToInvest: cmerd.maxMarketsToInvest,
    symbols: candidates.map(candidate => candidate.symbol),
  },
  "AI final receives complete AEGIS universe",
);

const top = aiCandidates;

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
      reasoning: "Consolidación cuantitativa autónoma activada por momentum y capital disponible.",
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
