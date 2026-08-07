import { Router, type IRouter } from "express";
import { GetMarketDataParams, GetMarketDataResponse } from "@workspace/api-zod";
import { getMarketDataForSymbol } from "../lib/agent-engine";

const router: IRouter = Router();

router.get("/market/:symbol", async (req, res): Promise<void> => {
  const raw = Array.isArray(req.params.symbol) ? req.params.symbol[0] : req.params.symbol;
  const params = GetMarketDataParams.safeParse({ symbol: raw });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const data = getMarketDataForSymbol(params.data.symbol.toUpperCase());
  res.json(GetMarketDataResponse.parse(data));
});

export default router;
