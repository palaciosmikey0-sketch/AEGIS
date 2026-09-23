import { logger } from "./logger";
import { db, ibkrConfigTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient } from "./ibkr-client";
import {
  getAI2ProviderKeySlots,
  markAI2ProviderKeyAvailable,
  markAI2ProviderKeyUnavailable,
} from "./ai-provider-pool";
import { setTimeout as scheduleTimeout } from "node:timers/promises";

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



const DEFAULT_BRIDGE_URL =
  "https://fraction-graduate-brewing.ngrok-free.dev";

const DEFAULT_MAX_MARKETS = 50;
const DEFAULT_ANALYSIS_LIMIT = 50;
const UNIVERSE_AI_INTERVAL_MS = 60 * 60_000;

export interface UniversalMarketCandidate {
  symbol: string;
  source:
    | "bridge-universe"
    | "bridge-companies"
    | "configured-candidates"
    | "ibkr-scanner";
}

export interface AI2UniverseDecision {
  symbols: string[];
  reasoning: string;
  discoveredCandidates: number;
  selectedMarkets: number;
  generatedAt: string;
}

let universeLoopStarted = false;
let universeRunInFlight: Promise<AI2UniverseDecision> | null = null;

function getBridgeUrl(): string {
  return String(
    process.env.AEGIS_BRIDGE_URL || DEFAULT_BRIDGE_URL,
  ).replace(/\/+$/, "");
}

function getMaxMarkets(): number {
  const configured = Number(
    process.env.UNIVERSAL_AI_MAX_MARKETS || DEFAULT_MAX_MARKETS,
  );

  if (!Number.isFinite(configured) || configured <= 0) {
    return DEFAULT_MAX_MARKETS;
  }

  return Math.min(Math.floor(configured), 500);
}

function extractSymbols(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") {
    return [];
  }

  const value = payload as {
    universe?: { symbols?: unknown[] };
    symbols?: unknown[];
    companies?: unknown[];
    data?: unknown[];
  };

  const raw =
    Array.isArray(value.universe?.symbols)
      ? value.universe.symbols
      : Array.isArray(value.symbols)
        ? value.symbols
        : Array.isArray(value.companies)
          ? value.companies
          : Array.isArray(value.data)
            ? value.data
            : [];

  return [
    ...new Set(
      raw
        .map((item) => {
          if (typeof item === "string") {
            return item.trim().toUpperCase();
          }

          if (item && typeof item === "object") {
            const entry = item as Record<string, unknown>;
            return String(
              entry.symbol ||
              entry.ticker ||
              "",
            ).trim().toUpperCase();
          }

          return "";
        })
        .filter(Boolean),
    ),
  ];
}

async function fetchBridgeJson(path: string): Promise<unknown> {
  const response = await fetch(
    `${getBridgeUrl()}${path}`,
    {
      headers: {
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Bridge ${path} respondió HTTP ${response.status}`,
    );
  }

  return response.json();
}

async function saveUniverseToBridge(
  symbols: string[],
): Promise<void> {
  const response = await fetch(
    `${getBridgeUrl()}/api/universe`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ symbols }),
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Bridge /api/universe respondió HTTP ${response.status}`,
    );
  }
}

async function discoverAI2Candidates(): Promise<
  UniversalMarketCandidate[]
> {
  const candidates = new Map<
    string,
    UniversalMarketCandidate
  >();

  try {
    const universe =
      await fetchBridgeJson("/api/universe");

    for (const symbol of extractSymbols(universe)) {
      candidates.set(symbol, {
        symbol,
        source: "bridge-universe",
      });
    }
  } catch (error) {
    logger.warn(
      { err: error },
      "[AI2] No se pudo leer /api/universe",
    );
  }

  try {
    const companies =
      await fetchBridgeJson("/api/companies");

    for (const symbol of extractSymbols(companies)) {
      if (!candidates.has(symbol)) {
        candidates.set(symbol, {
          symbol,
          source: "bridge-companies",
        });
      }
    }
  } catch (error) {
    logger.warn(
      { err: error },
      "[AI2] No se pudo leer /api/companies",
    );
  }

  try {
    const ibkrRows = await db
      .select()
      .from(ibkrConfigTable)
      .where(eq(ibkrConfigTable.id, "singleton"));

    const ibkr = ibkrRows[0];

    if (ibkr?.connected && ibkr.gatewayUrl && ibkr.accountId) {
      const client = new IBKRClient(
        ibkr.gatewayUrl,
        ibkr.accountId ?? "",
      );

      const auth = await client.checkAuthStatus();

      if (
        auth.established !== true ||
        auth.connected !== true ||
        auth.competing === true
      ) {
        throw new Error(
          `Sesión IBKR no operable para scanner. authenticated=${auth.authenticated} competing=${auth.competing} established=${auth.established} connected=${auth.connected}`,
        );
      }

      const scans = [
        {
          type: "MOST_ACTIVE_USD",
          label: "most-active",
        },
        {
          type: "TOP_PERC_GAIN",
          label: "top-gainers",
        },
      ];

      for (const scan of scans) {
        try {
          const contracts = await client.runMarketScanner({
            instrument: "STK",
            location: "STK.US.MAJOR",
            type: scan.type,
            filter: [
              {
                code: "priceAbove",
                value: 5,
              },
            ],
          });

          for (const contract of contracts) {
            const symbol = contract.symbol
              .trim()
              .toUpperCase();

            if (!symbol) continue;

            if (!candidates.has(symbol)) {
              candidates.set(symbol, {
                symbol,
                source: "ibkr-scanner",
              });
            }

            if (candidates.size >= 20) {
              break;
            }
          }

          if (candidates.size >= 20) {
            break;
          }
        } catch (error) {
          logger.warn(
            {
              err: error,
              scanner: scan.label,
            },
            "[AI2] Scanner IBKR no disponible para esta consulta",
          );
        }
      }

      logger.info(
        {
          candidateCount: candidates.size,
          symbols: [...candidates.keys()].slice(0, 20),
        },
        "[AI2] Candidatos descubiertos mediante IBKR Scanner",
      );
    } else {
      logger.warn(
        "[AI2] IBKR no está disponible para descubrimiento mediante scanner",
      );
    }
  } catch (error) {
    logger.warn(
      { err: error },
      "[AI2] No se pudo iniciar descubrimiento mediante IBKR Scanner",
    );
  }

  const configuredCandidates = String(
    process.env.UNIVERSAL_AI_CANDIDATE_SYMBOLS || "",
  )
    .split(",")
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean);

  for (const symbol of configuredCandidates) {
    candidates.set(symbol, {
      symbol,
      source: "configured-candidates",
    });
  }

  return [...candidates.values()];
}

function buildAI2UniversePrompt(
  candidates: UniversalMarketCandidate[],
): string {
  const symbols = candidates
    .map((candidate) => candidate.symbol)
    .slice(0, DEFAULT_ANALYSIS_LIMIT);

  return [
    "Eres el IA2 ANALISTA Y ADMINISTRADOR DEL UNIVERSO DE AEGIS.",
    "",
    "Tu única responsabilidad es determinar qué mercados deben",
    "formar parte del universo operativo para posteriores análisis.",
    "",
    "NO debes:",
    "- abrir operaciones",
    "- cerrar operaciones",
    "- decidir BUY o SELL",
    "- decidir capital",
    "- decidir leverage",
    "- decidir tamaño de posición",
    "- ejecutar órdenes",
    "",
    `Límite máximo del universo: ${getMaxMarkets()} mercados.`,
    "",
    "Evalúa los candidatos proporcionados y selecciona los mercados",
    "que consideres apropiados para permanecer en el universo.",
    "",
    "No inventes símbolos.",
    "Solo puedes seleccionar símbolos presentes en la lista.",
    "",
    "Devuelve EXCLUSIVAMENTE JSON válido:",
    '{"symbols":["AAPL","MSFT"],"reasoning":"..."}',
    "",
    "CANDIDATOS:",
    JSON.stringify(symbols),
  ].join("\\n");
}

function parseAI2UniverseDecision(
  content: string,
  allowedSymbols: Set<string>,
): {
  symbols: string[];
  reasoning: string;
} {
  let cleaned = content
    .replace(/^\\s*```json\\s*/i, "")
    .replace(/\\s*```\\s*$/i, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");

  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(
      firstBrace,
      lastBrace + 1,
    );
  }

  const parsed = JSON.parse(cleaned) as {
    symbols?: unknown;
    reasoning?: unknown;
  };

  if (!Array.isArray(parsed.symbols)) {
    throw new Error("AI2 no devolvió symbols[]");
  }

  const symbols = [
    ...new Set(
      parsed.symbols
        .map((symbol) =>
          String(symbol).trim().toUpperCase(),
        )
        .filter((symbol) =>
          allowedSymbols.has(symbol),
        ),
    ),
  ].slice(0, getMaxMarkets());

  return {
    symbols,
    reasoning:
      typeof parsed.reasoning === "string"
        ? parsed.reasoning.trim().slice(0, 2000)
        : "",
  };
}

async function updateAI2Universe(): Promise<AI2UniverseDecision> {
  if (universeRunInFlight) {
    return universeRunInFlight;
  }

  universeRunInFlight = (async () => {
    const candidates =
      await discoverAI2Candidates();

    if (candidates.length === 0) {
      throw new Error(
        "AI2 no encontró candidatos de mercado.",
      );
    }

    const allowedSymbols = new Set(
      candidates.map(
        (candidate) => candidate.symbol,
      ),
    );

    const prompt = buildAI2UniversePrompt(
      candidates,
    );

    const slots = getAI2ProviderKeySlots();

    if (slots.length === 0) {
      throw new Error(
        "No hay proveedores AI2 configurados.",
      );
    }

    let selected: {
      symbols: string[];
      reasoning: string;
    } | null = null;

    for (const slot of slots) {
      try {
        let text = "";

        if (slot.provider === "openai") {
          const response = await fetch(
            "https://api.openai.com/v1/responses",
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${slot.key}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                model:
                  process.env.OPENAI_AGENT_MODEL_2 ||
                  process.env.OPENAI_MODEL_2 ||
                  "gpt-5.1",
                store: false,
                input: prompt,
                text: {
                  format: {
                    type: "json_schema",
                    name: "ai2_universe_selection",
                    strict: true,
                    schema: {
                      type: "object",
                      additionalProperties: false,
                      properties: {
                        symbols: {
                          type: "array",
                          items: {
                            type: "string",
                          },
                        },
                        reasoning: {
                          type: "string",
                        },
                      },
                      required: [
                        "symbols",
                        "reasoning",
                      ],
                    },
                  },
                },
              }),
              signal: AbortSignal.timeout(45_000),
            },
          );

          if (!response.ok) {
            throw new Error(
              `OpenAI ${response.status}: ${(await response.text()).slice(0, 500)}`,
            );
          }

          const payload =
            await response.json() as {
              output_text?: string;
            };

          text = payload.output_text || "";
        } else if (slot.provider === "gemini") {
          const model =
            process.env.GEMINI_MODEL_2 ||
            process.env.GEMINI_AGENT_MODEL_2 ||
            "gemini-3.1-flash-lite";

          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(slot.key)}`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                contents: [
                  {
                    parts: [{ text: prompt }],
                  },
                ],
                generationConfig: {
                  temperature: 0.1,
                  responseMimeType:
                    "application/json",
                },
              }),
              signal: AbortSignal.timeout(45_000),
            },
          );

          if (!response.ok) {
            throw new Error(
              `Gemini ${response.status}: ${(await response.text()).slice(0, 500)}`,
            );
          }

          const payload =
            await response.json() as {
              candidates?: Array<{
                content?: {
                  parts?: Array<{
                    text?: string;
                  }>;
                };
              }>;
            };

          text =
            payload.candidates?.[0]?.content?.parts
              ?.map((part) => part.text || "")
              .join("")
              .trim() || "";
        } else {
          const response = await fetch(
            "https://api.groq.com/openai/v1/chat/completions",
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${slot.key}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                model:
                  process.env.GROQ_MODEL_2 ||
                  process.env.GROQ_AGENT_MODEL_2 ||
                  "openai/gpt-oss-120b",
                messages: [
                  {
                    role: "system",
                    content:
                      "Eres el IA2 de AEGIS. Responde exclusivamente JSON válido.",
                  },
                  {
                    role: "user",
                    content: prompt,
                  },
                ],
                temperature: 0.1,
                response_format: {
                  type: "json_object",
                },
              }),
              signal: AbortSignal.timeout(45_000),
            },
          );

          if (!response.ok) {
            throw new Error(
              `Groq ${response.status}: ${(await response.text()).slice(0, 500)}`,
            );
          }

          const payload =
            await response.json() as {
              choices?: Array<{
                message?: {
                  content?: string;
                };
              }>;
            };

          text =
            payload.choices?.[0]?.message?.content?.trim() ||
            "";
        }

        if (!text) {
          throw new Error(
            `${slot.provider} no devolvió respuesta`,
          );
        }

        selected =
          parseAI2UniverseDecision(
            text,
            allowedSymbols,
          );

        markAI2ProviderKeyAvailable(
          slot.envKey,
        );

        break;
      } catch (error) {
        markAI2ProviderKeyUnavailable(
          slot.envKey,
        );

        logger.warn(
          {
            err: error,
            provider: slot.provider,
            slot: slot.envKey,
          },
          "[AI2] Proveedor no disponible; intentando siguiente proveedor",
        );
      }
    }

    if (!selected) {
      throw new Error(
        "Ningún proveedor AI2 pudo actualizar el universo.",
      );
    }

    await saveUniverseToBridge(
      selected.symbols,
    );

    const decision: AI2UniverseDecision = {
      symbols: selected.symbols,
      reasoning: selected.reasoning,
      discoveredCandidates: candidates.length,
      selectedMarkets: selected.symbols.length,
      generatedAt: new Date().toISOString(),
    };

    logger.info(
      {
        discoveredCandidates:
          decision.discoveredCandidates,
        selectedMarkets:
          decision.selectedMarkets,
        symbols: decision.symbols,
        bridgeUpdated: true,
      },
      "[AI2] Universo actualizado",
    );

    return decision;
  })();

  try {
    return await universeRunInFlight;
  } finally {
    universeRunInFlight = null;
  }
}

export async function runAI2UniverseCycle(): Promise<AI2UniverseDecision> {
  return updateAI2Universe();
}

export function startAI2UniverseLoop(): void {
  if (universeLoopStarted) {
    return;
  }

  universeLoopStarted = true;

  const tick = async () => {
    try {
      await updateAI2Universe();
    } catch (error) {
      logger.error(
        { err: error },
        "[AI2] Falló la actualización autónoma del universo",
      );
    }

    await scheduleTimeout(UNIVERSE_AI_INTERVAL_MS);
    void tick();
  };

  void tick();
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

async function analyzeWithGroq(
  symbol: string,
  context: MarketContext,
  apiKey: string,
): Promise<AIMarketAssessment> {
  const response = await fetch(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
        messages: [
          {
            role: "system",
            content:
              "Analiza los datos cuantitativos entregados y responde exclusivamente JSON válido.",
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
    throw new Error(
      `Groq API ${response.status}: ${(await response.text()).slice(0, 500)}`,
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim();

  if (!text) {
    throw new Error("Groq no devolvió texto");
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
    for (const slot of getAI2ProviderKeySlots()) {
      try {
        const value =
          slot.provider === "openai"
            ? await analyzeWithOpenAI(symbol, context, slot.key)
            : slot.provider === "gemini"
              ? await analyzeWithGemini(symbol, context, slot.key)
              : await analyzeWithGroq(symbol, context, slot.key);

        assessmentCache.set(symbol, {
          expiresAt: Date.now() + CACHE_TTL_MS,
          value,
        });

        logger.info(
          { symbol, provider: slot.provider, slot: slot.envKey },
          "AI market assessment completed",
        );
        markAI2ProviderKeyAvailable(slot.envKey);

        return value;
      } catch (error) {
        markAI2ProviderKeyUnavailable(slot.envKey);
        logger.warn(
          { err: error, symbol, provider: slot.provider, slot: slot.envKey },
          "AI market assessment key slot unavailable; trying the next slot",
        );
      }
    }

    logger.warn({ symbol }, "No configured AI key slot has available credits");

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
