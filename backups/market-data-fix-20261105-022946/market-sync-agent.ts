import { v4 as uuidv4 } from "uuid";
import { db, agentLogsTable } from "@workspace/db";
import { logger } from "./logger";
import { getAI2ProviderAvailability } from "./ai-provider-pool";

const DEFAULT_BRIDGE_URL = "https://fraction-graduate-brewing.ngrok-free.dev";
const SYNC_INTERVAL_MS = 5 * 60_000;
const SYNC_CONCURRENCY = 2;

export interface MarketSyncStatus {
  state: "idle" | "running" | "success" | "error";
  bridgeUrl: string;
  discoveredMarkets: number;
  syncedMarkets: number;
  failedMarkets: number;
  activeAIKeys: number;
  lastStartedAt: string | null;
  lastCompletedAt: string | null;
  lastError: string | null;
}

const status: MarketSyncStatus = {
  state: "idle",
  bridgeUrl: "",
  discoveredMarkets: 0,
  syncedMarkets: 0,
  failedMarkets: 0,
  activeAIKeys: 0,
  lastStartedAt: null,
  lastCompletedAt: null,
  lastError: null,
};

let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight: Promise<MarketSyncStatus> | null = null;

function getBridgeUrl(): string {
  return String(process.env.AEGIS_BRIDGE_URL || DEFAULT_BRIDGE_URL).replace(/\/+$/, "");
}

function extractSymbols(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const value = payload as {
    universe?: { symbols?: unknown[] };
    symbols?: unknown[];
    companies?: unknown[];
    data?: unknown[];
  };
  const raw = Array.isArray(value.universe?.symbols)
    ? value.universe.symbols
    : Array.isArray(value.symbols)
      ? value.symbols
      : Array.isArray(value.companies)
        ? value.companies
        : Array.isArray(value.data)
          ? value.data
          : [];

  return [...new Set(raw.map((item) => {
    if (typeof item === "string") return item.trim().toUpperCase();
    if (item && typeof item === "object") {
      const entry = item as Record<string, unknown>;
      return String(entry.symbol || entry.ticker || "").trim().toUpperCase();
    }
    return "";
  }).filter(Boolean))];
}

async function addSyncLog(level: "info" | "warning" | "error", message: string, details?: unknown): Promise<void> {
  try {
    await db.insert(agentLogsTable).values({
      id: uuidv4(),
      level,
      category: "agent",
      message,
      details: details ?? null,
    });
  } catch (error) {
    logger.warn({ err: error }, "Could not persist market sync log");
  }
}

async function syncOneMarket(bridgeUrl: string, symbol: string): Promise<void> {
  const response = await fetch(
    `${bridgeUrl}/api/companies/${encodeURIComponent(symbol)}/sync-history`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bar: "1d" }),
      signal: AbortSignal.timeout(60_000),
    },
  );

  if (!response.ok) {
    throw new Error(`${symbol}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  }

  const payload = await response.json() as { success?: boolean; error?: string };
  if (!payload.success) {
    throw new Error(`${symbol}: ${payload.error || "el puente rechazó la sincronización"}`);
  }
}

async function runMarketSyncCycle(): Promise<MarketSyncStatus> {
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const bridgeUrl = getBridgeUrl();
    const startedAt = new Date();
    const availableKeys = getAI2ProviderAvailability();
    status.state = "running";
    status.bridgeUrl = bridgeUrl;
    status.discoveredMarkets = 0;
    status.syncedMarkets = 0;
    status.failedMarkets = 0;
    status.activeAIKeys =
      availableKeys.openai + availableKeys.gemini + availableKeys.groq;
    status.lastStartedAt = startedAt.toISOString();
    status.lastError = null;

    try {
      const universeResponse = await fetch(`${bridgeUrl}/api/universe`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!universeResponse.ok) {
        throw new Error(
          `AEGIS Bridge /api/universe respondió HTTP ${universeResponse.status}`,
        );
      }

      const symbols = extractSymbols(await universeResponse.json());
      status.discoveredMarkets = symbols.length;

      if (symbols.length === 0) {
        throw new Error("AEGIS Bridge no devolvió mercados para sincronizar");
      }

      for (let index = 0; index < symbols.length; index += SYNC_CONCURRENCY) {
        const batch = symbols.slice(index, index + SYNC_CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map((symbol) => syncOneMarket(bridgeUrl, symbol)),
        );

        for (const [resultIndex, result] of results.entries()) {
          if (result.status === "fulfilled") {
            status.syncedMarkets += 1;
          } else {
            status.failedMarkets += 1;
            logger.warn(
              { symbol: batch[resultIndex], err: result.reason },
              "Market history sync failed",
            );
          }
        }
      }

      status.state = status.failedMarkets > 0 && status.syncedMarkets === 0
        ? "error"
        : "success";
      status.lastCompletedAt = new Date().toISOString();
      await addSyncLog(
        status.state === "success" ? "info" : "error",
        `Sincronización autónoma de mercados: ${status.syncedMarkets}/${status.discoveredMarkets} actualizados`,
        {
          bridgeUrl,
          discoveredMarkets: status.discoveredMarkets,
          syncedMarkets: status.syncedMarkets,
          failedMarkets: status.failedMarkets,
          activeAIKeys: status.activeAIKeys,
        },
      );
    } catch (error) {
      status.state = "error";
      status.lastCompletedAt = new Date().toISOString();
      status.lastError = error instanceof Error ? error.message : String(error);
      await addSyncLog("error", `Sincronización autónoma fallida: ${status.lastError}`, {
        bridgeUrl,
        activeAIKeys: status.activeAIKeys,
      });
      logger.error({ err: error, bridgeUrl }, "Autonomous market sync failed");
    }

    return { ...status };
  })();

  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}

export function getMarketSyncStatus(): MarketSyncStatus {
  return { ...status, bridgeUrl: status.bridgeUrl || getBridgeUrl() };
}

export function triggerMarketSync(): Promise<MarketSyncStatus> {
  return runMarketSyncCycle();
}

export function startMarketSyncLoop(): void {
  const tick = async () => {
    await runMarketSyncCycle();
    syncTimer = setTimeout(tick, SYNC_INTERVAL_MS);
  };

  if (!syncTimer) {
    syncTimer = setTimeout(tick, 10_000);
  }
}