import { Router, type IRouter } from "express";
import { GetMarketDataParams, GetMarketDataResponse } from "@workspace/api-zod";
import { getConfiguredMarketData } from "../lib/agent-engine";
import { db, ibkrConfigTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { IBKRClient } from "../lib/ibkr-client";

const router: IRouter = Router();

router.get("/market/scanner", async (_req, res): Promise<void> => {
  try {
      const rows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
      const config = rows[0];
      if (!config?.connected || !config.gatewayUrl) {
        throw new Error("IBKR no está conectado");
      }
      const client = new IBKRClient(config.gatewayUrl, config.accountId ?? "");

    const contracts = await client.runMarketScanner({
      instrument: "STK",
      location: "STK.US.MAJOR",
      type: "MOST_ACTIVE",
      filter: [],
    });

    res.json({
      count: contracts.length,
      contracts,
    });
  } catch (error) {
    res.status(503).json({
      error: `Market Scanner no disponible: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
  }
});

router.get("/market/:symbol", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.symbol) ? req.params.symbol[0] : req.params.symbol;
  const params = GetMarketDataParams.safeParse({ symbol: raw });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  try {
    const data = await getConfiguredMarketData(params.data.symbol.toUpperCase());
    res.json(GetMarketDataResponse.parse(data));
  } catch (error) {
    res.status(503).json({
      error: `Datos de mercado no disponibles: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
});

export default router;
