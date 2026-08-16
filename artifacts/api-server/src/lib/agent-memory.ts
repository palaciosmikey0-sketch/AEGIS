import { desc, eq } from "drizzle-orm";
import { db, agentMemoryTable } from "@workspace/db";
import { logger } from "./logger";

export interface AgentMemoryItem {
  id: string;
  createdAt?: Date;
  updatedAt?: Date;
  memoryType: string;
  symbol?: string | null;
  summary: string;
  data?: Record<string, unknown> | null;
  importance?: number;
  active?: boolean;
}

export interface AgentMemoryLoadOptions {
  limit?: number;
  memoryType?: string;
  symbol?: string;
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

function safeLimit(value?: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LIMIT;

  return Math.min(
    MAX_LIMIT,
    Math.max(1, Math.floor(value as number)),
  );
}

/**
 * Persistent memory for autonomous trading agents.
 *
 * IMPORTANT:
 * Memory is advisory context only.
 * Failure to load/save memory must NEVER stop the trading agent.
 */
export const agentMemory = {
  async load(
    options: AgentMemoryLoadOptions = {},
  ): Promise<AgentMemoryItem[]> {
    try {
      const limit = safeLimit(options.limit);

      const rows = await db
        .select()
        .from(agentMemoryTable)
        .where(eq(agentMemoryTable.active, true))
        .orderBy(
          desc(agentMemoryTable.importance),
          desc(agentMemoryTable.createdAt),
        )
        .limit(limit);

      let filtered = rows;

      if (options.memoryType) {
        filtered = filtered.filter(
          row => row.memoryType === options.memoryType,
        );
      }

      if (options.symbol) {
        const symbol = options.symbol.toUpperCase();

        filtered = filtered.filter(
          row =>
            !row.symbol ||
            row.symbol.toUpperCase() === symbol,
        );
      }

      return filtered.map(row => ({
        id: row.id,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        memoryType: row.memoryType,
        symbol: row.symbol,
        summary: row.summary,
        data:
          row.data && typeof row.data === "object"
            ? (row.data as Record<string, unknown>)
            : null,
        importance: row.importance,
        active: row.active,
      }));
    } catch (error) {
      logger.warn(
        { err: error },
        "Agent memory load failed; continuing without persistent memory",
      );

      return [];
    }
  },

  async save(
    memory: Omit<AgentMemoryItem, "id" | "createdAt" | "updatedAt"> & {
      id?: string;
    },
  ): Promise<AgentMemoryItem | null> {
    try {
      const id = memory.id ?? crypto.randomUUID();

      const values = {
        id,
        memoryType: memory.memoryType,
        symbol: memory.symbol ?? null,
        summary: memory.summary ?? "",
        data: memory.data ?? null,
        importance:
          Number.isFinite(memory.importance)
            ? Number(memory.importance)
            : 1,
        active: memory.active ?? true,
      };

      const [saved] = await db
        .insert(agentMemoryTable)
        .values(values)
        .onConflictDoUpdate({
          target: agentMemoryTable.id,
          set: {
            memoryType: values.memoryType,
            symbol: values.symbol,
            summary: values.summary,
            data: values.data,
            importance: values.importance,
            active: values.active,
            updatedAt: new Date(),
          },
        })
        .returning();

      return saved
        ? {
            id: saved.id,
            createdAt: saved.createdAt,
            updatedAt: saved.updatedAt,
            memoryType: saved.memoryType,
            symbol: saved.symbol,
            summary: saved.summary,
            data:
              saved.data && typeof saved.data === "object"
                ? (saved.data as Record<string, unknown>)
                : null,
            importance: saved.importance,
            active: saved.active,
          }
        : null;
    } catch (error) {
      logger.warn(
        { err: error },
        "Agent memory save failed; trading continues without persistent memory",
      );

      return null;
    }
  },
};
