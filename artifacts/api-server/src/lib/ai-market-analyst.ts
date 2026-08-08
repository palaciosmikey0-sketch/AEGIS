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
const PROVIDER_COOLDOWN_MS = 15 * 60_000;
const assessmentCache = new Map<string, { expiresAt: number; value: AIMarketAssessment }>();
const pendingRequests = new Map<string, Promise<AIMarketAssessment>>();
let providerCooldownUntil = 0;
let providerCooldownReason = "";

const neutralAssessment = (reason: string): AIMarketAssessment => ({
  score: 0,
  confidence: 0,
  reason,
});

function parseAssessment(content: string): AIMarketAssessment {
  const jsonText = content.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  const parsed = JSON.parse(jsonText) as Partial<AIMarketAssessment>;
  const score = Number(parsed.score);
  const confidence = Number(parsed.confidence);
  const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";

  if (!Number.isFinite(score) || !Number.isFinite(confidence) || !reason) {
    throw new Error("La respuesta de IA no contiene un análisis válido");
  }

  return {
    score: Math.max(-3, Math.min(3, score)),
    confidence: Math.max(0, Math.min(1, confidence)),
    reason: reason.slice(0, 400),
  };
}

/**
 * Uses the user's OpenAI key only to score the supplied market context.
 * The model receives no trading tools and can never place or modify orders.
 * It must not invent news: this is a quantitative context assessment, not a
 * news feed. A missing key or failed request produces a neutral contribution.
 */
export async function analyzeMarketWithAI(
  symbol: string,
  context: MarketContext,
): Promise<AIMarketAssessment> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return neutralAssessment("Análisis IA no disponible: falta OPENAI_API_KEY");
  if (providerCooldownUntil > Date.now()) {
    return neutralAssessment(providerCooldownReason || "Análisis IA en pausa temporal");
  }

  const cached = assessmentCache.get(symbol);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const existingRequest = pendingRequests.get(symbol);
  if (existingRequest) return existingRequest;

  const request = (async (): Promise<AIMarketAssessment> => {
    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-5-mini",
          max_completion_tokens: 220,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: [
                "Eres un analista cuantitativo conservador.",
                "Analiza únicamente los datos numéricos proporcionados; no inventes noticias, eventos ni precios.",
                "Devuelve exclusivamente JSON con score entre -3 y 3, confidence entre 0 y 1 y reason breve en español.",
                "score positivo favorece compra, negativo favorece venta. Si los datos son insuficientes o contradictorios, usa score 0 y confidence baja.",
              ].join(" "),
            },
            {
              role: "user",
              content: JSON.stringify({ symbol, ...context }),
            },
          ],
        }),
        signal: AbortSignal.timeout(8_000),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        if (response.status === 401 || response.status === 429) {
          providerCooldownUntil = Date.now() + PROVIDER_COOLDOWN_MS;
          providerCooldownReason = response.status === 429
            ? "Análisis IA pausado 15 minutos: OpenAI no tiene créditos disponibles"
            : "Análisis IA pausado 15 minutos: la clave de OpenAI no fue aceptada";
        }
        throw new Error(`OpenAI respondió ${response.status}: ${body.slice(0, 180)}`);
      }

      const payload = await response.json() as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = payload.choices?.[0]?.message?.content;
      if (!content) throw new Error("OpenAI devolvió una respuesta vacía");

      const value = parseAssessment(content);
      assessmentCache.set(symbol, { expiresAt: Date.now() + CACHE_TTL_MS, value });
      return value;
    } catch (error) {
      logger.warn({ err: error, symbol }, "AI market assessment unavailable; using neutral score");
      return neutralAssessment("Análisis IA temporalmente no disponible; se mantiene una postura neutral");
    } finally {
      pendingRequests.delete(symbol);
    }
  })();

  pendingRequests.set(symbol, request);
  return request;
}