import { Router, type IRouter } from "express";
import { getMarketSyncStatus, triggerMarketSync } from "../lib/market-sync-agent";

const router: IRouter = Router();

router.get("/market-sync/status", (_req, res): void => {
  res.json(getMarketSyncStatus());
});

router.post("/market-sync/run", async (_req, res): Promise<void> => {
  const result = await triggerMarketSync();
  res.json(result);
});

export default router;