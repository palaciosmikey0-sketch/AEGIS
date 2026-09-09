import { logger } from "./logger";

export interface AIMarketAssessment {
  score: number;
  confidence: number;
  reason: string;
}

interface MarketContext {
  price: number;
  changePct: number;
  volume: number;
  indicators: {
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
  };
}

const CACHE_TTL_MS = 5 * 60_000;

const assessmentCache = new Map<
  string,
  { expiresAt: number; value: AIMarketAssessment }
>();

const pendingRequests = new Map<
  string,
  Promise<AIMarketAssessment>
>();

const neutralAssessment = (
  reason: string,
): AIMarketAssessment => ({
  score: 0,
  confidence: 0,
  reason,
});

function parseAssessment(content: string): AIMarketAssessment {
  let cleaned = content
    .replace(/^\s*```json\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");

  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  const parsed = JSON.parse(cleaned) as {
    score?: unknown;
    confidence?: unknown;
    reason?: unknown;
  };

  const score = Number(parsed.score);
  const confidence = Number(parsed.confidence);
  const reason =
    typeof parsed.reason === "string"
      ? parsed.reason.trim()
      : "";

  if (
    !Number.isFinite(score) ||
    !Number.isFinite(confidence) ||
    !reason
  ) {
    throw new Error("Respuesta IA inválida");
  }

  return {
    score: Math.max(-3, Math.min(3, score)),
    confidence: Math.max(0, Math.min(1, confidence)),
    reason: reason.slice(0, 400),
  };
}

function buildPrompt(
  symbol: string,
  context: MarketContext,
): string {
  return [
    "Eres un analista cuantitativo de un sistema de trading.",
    "",
    "Analiza únicamente los datos numéricos proporcionados.",
    "No inventes noticias, eventos ni información externa.",
    "",
    "Evalúa la dirección y fortaleza probable del movimiento.",
    "",
    "score:",
    "-3 = muy bajista",
    "-2 = bajista",
    "-1 = ligeramente bajista",
    "0 = neutral",
    "1 = ligeramente alcista",
    "2 = alcista",
    "3 = muy alcista",
    "",
    "confidence debe estar entre 0 y 1.",
    "",
    "Si los datos son insuficientes o contradictorios:",
    "score = 0",
    "confidence = 0",
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido.",
    "",
    `Símbolo: ${symbol}`,
    "",
    "Datos de mercado:",
    JSON.stringify(context),
  ].join("\n");
}

async function analyzeWithOpenAI(
  symbol: string,
  context: MarketContext,
  apiKey: string,
): Promise<AIMarketAssessment> {
  const response = await fetch(
    "https://api.openai.com/v1/responses",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model:
          process.env.OPENAI_AGENT_MODEL || "gpt-5.1",
        store: false,
        input: [
          {
            role: "system",
            content: [
              {
                type: "input_text",
                text:
                  "Analiza los datos cuantitativos entregados y responde exclusivamente JSON válido.",
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: buildPrompt(symbol, context),
              },
            ],
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "market_assessment",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                score: {
                  type: "number",
                },
                confidence: {
                  type: "number",
                },
                reason: {
                  type: "string",
                },
              },
              required: [
                "score",
                "confidence",
                "reason",
              ],
            },
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      `OpenAI Responses API ${response.status}: ${errorText.slice(0, 500)}`,
    );
  }

  const payload = (await response.json()) as {
    output_text?: string;
  };

  if (!payload.output_text) {
    throw new Error("OpenAI devolvió respuesta vacía");
  }

  return parseAssessment(payload.output_text);
}

async function analyzeWithGemini(
  symbol: string,
  context: MarketContext,
  apiKey: string,
): Promise<AIMarketAssessment> {
  const model =
    process.env.GEMINI_MODEL ||
    "gemini-3.1-flash-lite";

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: buildPrompt(symbol, context),
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              score: {
                type: "NUMBER",
              },
              confidence: {
                type: "NUMBER",
              },
              reason: {
                type: "STRING",
              },
            },
            required: [
              "score",
              "confidence",
              "reason",
            ],
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );

  if (!response.ok) {
    const errorText = await response.text();

    throw new Error(
      `Gemini API ${response.status}: ${errorText.slice(0, 500)}`,
    );
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
        }>;
      };
    }>;
  };

  const text = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text || "")
    .join("")
    .trim();

  if (!text) {
    throw new Error("Gemini no devolvió texto");
  }

  return parseAssessment(text);
}

export async function analyzeMarketWithAI(
  symbol: string,
  context: MarketContext,
): Promise<AIMarketAssessment> {
  const cached = assessmentCache.get(symbol);

  if (
    cached &&
    cached.expiresAt > Date.now()
  ) {
    return cached.value;
  }

  const existing = pendingRequests.get(symbol);

  if (existing) {
    return existing;
  }

  const request = (async () => {
    const geminiKey =
      process.env.GEMINI_API_KEY;

    const openAIKey =
      process.env.OPENAI_API_KEY;

    /*
     * PRIORIDAD 1: OPENAI
     */
    if (openAIKey) {
      try {
        const value =
          await analyzeWithOpenAI(
            symbol,
            context,
            openAIKey,
          );

        assessmentCache.set(symbol, {
          expiresAt:
            Date.now() + CACHE_TTL_MS,
          value,
        });

        logger.info(
          { symbol },
          "AI market assessment completed with OpenAI",
        );

        return value;
      } catch (error) {
        logger.warn(
          { err: error, symbol },
          "OpenAI market assessment failed; trying Gemini",
        );
      }
    }

    /*
     * PRIORIDAD 2: GEMINI
     */
    if (geminiKey) {
      try {
        const value =
          await analyzeWithGemini(
            symbol,
            context,
            geminiKey,
          );

        assessmentCache.set(symbol, {
          expiresAt: Date.now() + CACHE_TTL_MS,
          value,
        });

        logger.info(
          { symbol },
          "AI market assessment completed with Gemini",
        );

        return value;
      } catch (error) {
        logger.warn(
          { err: error, symbol },
          "Gemini market assessment failed; trying Groq",
        );
      }
    }

    /*
     * PRIORIDAD 3: GROQ
     */
    const groqKey = process.env.GROQ_API_KEY;

    if (groqKey) {
      try {
        const response = await fetch(
          "https://api.groq.com/openai/v1/chat/completions",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${groqKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
              messages: [
                {
                  role: "system",
                  content: "Analiza los datos cuantitativos entregados y responde exclusivamente JSON válido.",
                },
                {
                  role: "user",
                  content: buildPrompt(symbol, context),
                },
              ],
              temperature: 0.1,
              response_format: { type: "json_object" },
            }),
            signal: AbortSignal.timeout(15_000),
          },
        );

        if (!response.ok) {
          throw new Error(`Groq API ${response.status}: ${(await response.text()).slice(0, 500)}`);
        }

        const data = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };

        const text = data.choices?.[0]?.message?.content?.trim();

        if (!text) {
          throw new Error("Groq no devolvió texto");
        }

        const value = parseAssessment(text);

        assessmentCache.set(symbol, {
          expiresAt: Date.now() + CACHE_TTL_MS,
          value,
        });

        logger.info(
          { symbol },
          "AI market assessment completed with Groq",
        );

        return value;
      } catch (error) {
        logger.error(
          { err: error, symbol },
          "Groq market assessment failed",
        );
      }
    }

    console.error("NINGUNO DE LOS AGENTES TIENE CREDITOS DISPONIBLES");

    return neutralAssessment(
      "Ninguno de los agentes LLM tiene créditos disponibles",
    );
  })();

  pendingRequests.set(symbol, request);

  try {
    return await request;
  } finally {
    pendingRequests.delete(symbol);
  }
}
