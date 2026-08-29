import { db, ibkrConfigTable, riskSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient, type IBKRHistoricalBar } from "./ibkr-client";
import { logger } from "./logger";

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

export interface QuantCandidate {
  symbol: string;
  price: number;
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
  candidateEvaluations?: AICandidateEvaluation[];
  positions?: AIPositionSelection[];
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

function buildDynamicRiskPlan(capitalUsd: number, buyingPowerUsd: number, maxLeverageRatio: number): DynamicRiskPlan {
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

    fractionalSharesEnabled: true,

    // No se fuerza short selling.
    allowShort: false,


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

  const model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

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
          model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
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
): Promise<AITradeDecision> {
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
    "CAPITAL REAL:",
    JSON.stringify(risk),
    "",
    "INVESTIGACIÓN DE NOTICIAS:",
    researchSummary,
    "",
    "CANDIDATOS REALES OBTENIDOS DE IBKR:",
    JSON.stringify(candidates),
    "",
    "============================================================",
    "REGLAS DEL AGENTE",
    "============================================================",
    "",
    "Debes crear conceptualmente:",
    "positions = []",
    "",
    "SELECCION AUTONOMA DE PROBABILIDAD:",
    "",
    "",
    "La probabilidad mínima aceptable de una oportunidad es 55%.",
    "Nunca selecciones ni ejecutes una oportunidad inferior a 55%.",
    "",
    "Dentro de ese límite, determina AUTONOMAMENTE el nivel de",
    "probabilidad que debe exigirse en este ciclo.",
    "",
    "Puedes exigir una probabilidad alta cuando las condiciones sean",
    "favorables y solamente seleccionar las oportunidades de mayor",
    "convicción.",
    "",
    "Puedes aceptar oportunidades desde 55% cuando el análisis conjunto",
    "de expectativa matemática, riesgo, capital disponible, volatilidad,",
    "noticias y condiciones del mercado justifique hacerlo.",
    "",
    "El umbral utilizado NO debe ser estático ni predeterminado.",
    "Debe ser una decisión del agente IA para este ciclo concreto.",
    "",
    "NO reduzcas artificialmente la probability de ningún candidato.",
    "NO aumentes artificialmente la probability de ningún candidato.",
    "NO selecciones una oportunidad solamente para llenar capacidad.",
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
      candidates,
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
      symbol: "",
      side: "HOLD",
      probability: 0,
      expectedReturnPct: 0,
      expectedNetProfitUsd: 0,
      stopLossPct: Number(risk.stopLossPct),
      takeProfitPct: Number(risk.takeProfitPct),
      strategyName: "SAFE_NO_TRADE",
      strategyDescription:
        "Los agentes IA no pudieron producir una decisión válida.",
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
      symbol: "",
      side: "HOLD",
      probability: 0,
      expectedReturnPct: 0,
      expectedNetProfitUsd: 0,
      stopLossPct: Number(risk.stopLossPct),
      takeProfitPct: Number(risk.takeProfitPct),
      strategyName: "INVALID_AI_RESPONSE",
      strategyDescription:
        "La respuesta del agente IA no pudo interpretarse como JSON válido.",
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

  const positions = aiPositions
    .map((position: any) => {
      if (!position || typeof position !== "object") return null;

      const rawProbability = Number(position.probability);

      /*
       * La IA puede devolver probability como:
       *   0.70 -> 70%
       *   70   -> 70%
       *
       * Internamente utilizamos porcentaje 0-100.
       */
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
      if (!position || typeof position !== "object") return false;

      const symbol = String(position.symbol || "").trim();
      const side = String(position.side || "").toUpperCase();

      const probability = Number(position.probability);
      const allocationPct = Number(position.capitalAllocationPct);
      const allocationUsd = Number(position.capitalAllocationUsd);
      const leverage = Number(position.leverageRatio);
      const expectedNetProfit = Number(position.expectedNetProfitUsd);

      const stopLossPct = Number(position.stopLossPct);
      const takeProfitPct = Number(position.takeProfitPct);

      if (!symbol) return false;

      if (side !== "BUY" && side !== "SELL") return false;

      /*
       * 55% es el límite inferior absoluto de seguridad.
       *
       * NO significa que la IA deba buscar exactamente 55%.
       * La IA decide dinámicamente qué nivel de convicción exige
       * en cada ciclo.
       */
      if (!Number.isFinite(probability) || probability < 55) return false;

      if (!Number.isFinite(allocationPct) || allocationPct <= 0) {
        return false;
      }

      if (!Number.isFinite(allocationUsd) || allocationUsd <= 0) {
        return false;
      }

      if (!Number.isFinite(leverage) || leverage < 1) {
        return false;
      }

      if (leverage > Number(risk.maxLeverageRatio)) {
        logger.warn(
          {
            symbol,
            leverage,
            maxLeverageRatio: risk.maxLeverageRatio,
          },
          "AI position rejected: leverage exceeds configured maximum",
        );
        return false;
      }

      if (
        !Number.isFinite(expectedNetProfit) ||
        expectedNetProfit <= 0
      ) {
        return false;
      }

      /*
       * Toda posición ejecutable DEBE traer protección explícita.
       */
      if (!Number.isFinite(stopLossPct) || stopLossPct <= 0) {
        return false;
      }

      if (!Number.isFinite(takeProfitPct) || takeProfitPct <= 0) {
        return false;
      }

      if (takeProfitPct <= stopLossPct) {
        return false;
      }

      if (allocationPct > 100) return false;

      if (allocationUsd > Number(risk.buyingPowerUsd)) {
        return false;
      }

      return true;
    });


  if (String(parsed.decision || "").toUpperCase() !== "TRADE" ||
      positions.length === 0) {
    return {
      decision: "NO_TRADE",
      symbol: "",
      side: "HOLD",
      probability: 0,
      expectedReturnPct: 0,
      expectedNetProfitUsd: 0,
      stopLossPct: Number(risk.stopLossPct),
      takeProfitPct: Number(risk.takeProfitPct),
      strategyName: "NO_VALID_AI_POSITIONS",
      strategyDescription:
        "El agente IA no produjo posiciones válidas para ejecución.",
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
  const normalizedPositions = positions.map((position: any) => ({
    ...position,
    probability: Number(position.probability),
    stopLossPct: Number(position.stopLossPct),
    takeProfitPct: Number(position.takeProfitPct),
  }));

  const primary = normalizedPositions[0];

  const selectedEvaluation = evaluations.find(
    (evaluation: any) =>
      String(evaluation?.symbol || "").toUpperCase() ===
      String(primary.symbol || "").toUpperCase(),
  );

  logger.info(
    {
      positionsCount: positions.length,
      positions: positions.map((position: any) => ({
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
    symbol: String(primary.symbol),
    side: String(primary.side).toUpperCase() as "BUY" | "SELL",
    probability: Number(primary.probability),
    expectedReturnPct: Number(primary.expectedReturnPct || 0),
    expectedNetProfitUsd: Number(primary.expectedNetProfitUsd || 0),
    stopLossPct: Number(primary.stopLossPct ?? risk.stopLossPct),
    takeProfitPct: Number(primary.takeProfitPct ?? risk.takeProfitPct),
    strategyName: String(primary.strategyName || "AI_AUTONOMOUS"),
    strategyDescription:
      String(
        primary.strategyDescription ||
        selectedEvaluation?.strategyDescription ||
        "Estrategia seleccionada autónomamente por el agente IA.",
      ),
    reasoning: String(
      primary.reasoning ||
      selectedEvaluation?.reasoning ||
      "Decisión generada por el agente IA.",
    ),
    riskReasoning: String(
      primary.riskReasoning ||
      selectedEvaluation?.riskReasoning ||
      "Evaluación de riesgo realizada por el agente IA.",
    ),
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

  const risk = buildDynamicRiskPlan(
    capital,
    effectiveBuyingPower,
    maxLeverageRatio,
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

  const scannedContracts = await client.runMarketScanner({
    instrument: "STK",
    location: "STK.US.MAJOR",
    type: "MOST_ACTIVE",
    filter: [],
  });

  logger.info(
    {
      scanner: "MOST_ACTIVE",
      location: "STK.US.MAJOR",
      discovered: scannedContracts.length,
      symbols: scannedContracts.slice(0, 20).map((item) => ({
        symbol: item.symbol,
        conid: item.conid,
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
  const historyConcurrency = 3;

  for (let i = 0; i < scannedContracts.length; i += historyConcurrency) {
    const batch = scannedContracts.slice(i, i + historyConcurrency);

    const batchResults = await Promise.all(
      batch.map(async (contract) => {
        try {
          const bars = await client.getHistoricalData(
            contract.conid,
            "1y",
            "1d",
          );

          if (bars.length < 120) return null;

          return analyzeHistory(contract.symbol, bars);
        } catch (error) {
          logger.warn(
            {
              err: error,
              symbol: contract.symbol,
              conid: contract.conid,
            },
            "AI initialization skipped scanned symbol",
          );
          return null;
        }
      }),
    );

    results.push(...batchResults);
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
  // 55% es solamente el límite inferior absoluto de seguridad.
  // TypeScript NO decide el umbral dinámico de probability de la IA.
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

const top = candidates;

logger.info(
  {
    candidates: top.map(candidate => ({
      symbol: candidate.symbol,
      price: candidate.price,
    })),
  },
  "AI candidates sent to autonomous strategy agent",
);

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
      "OpenAI, Gemini and Groq unavailable; creating safe NO_TRADE plan",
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
        "OpenAI, Gemini y Groq fallaron o agotaron su cuota. El sistema no inventa una decisión.",
      riskReasoning:
        "Protección de capital: sin confirmación válida de IA no se permite abrir una posición.",
    };
  }

  // La IA es responsable del análisis, cálculos, probabilidad,
  // expectativa, asignación y protección de cada posición.
  //
  // El backend solamente valida que la respuesta sea estructuralmente
  // ejecutable y que respete las restricciones financieras reales.
  return { risk, candidates: top, decision, researchSummary };
}

export async function persistAIPlan(result: AIPrepareResult): Promise<void> {
  const selected = result.candidates.find(c => c.symbol === result.decision.symbol);
  logger.info({
    decision: result.decision,
    risk: result.risk,
    selected: selected ? {
      symbol: selected.symbol,
      price: selected.price,
    } : null,
  }, "AI trading plan prepared");
}
