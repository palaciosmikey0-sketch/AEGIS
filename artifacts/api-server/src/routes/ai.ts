import { Router, type IRouter } from "express";
import { getAIProviderSlotStatuses } from "../lib/ai-provider-pool";

const router: IRouter = Router();

router.get("/ai/providers/status", (_req, res): void => {
  const slots = getAIProviderSlotStatuses();
  res.json({
    slots,
    activeSlots: slots.filter((slot) => slot.status === "configured").length,
  });
});

export default router;