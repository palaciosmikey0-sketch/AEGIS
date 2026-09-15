import { Router, type IRouter } from "express";
import healthRouter from "./health";
import agentRouter from "./agent";
import accountRouter from "./account";
import marketRouter from "./market";
import strategiesRouter from "./strategies";
import configRouter from "./config";
import watchlistRouter from "./watchlist";
import performanceRouter from "./performance";
import marketSyncRouter from "./market-sync";
import aiRouter from "./ai";

const router: IRouter = Router();

router.use(healthRouter);
router.use(agentRouter);
router.use(accountRouter);
router.use(marketRouter);
router.use(strategiesRouter);
router.use(configRouter);
router.use(watchlistRouter);
router.use(performanceRouter);
router.use(marketSyncRouter);
router.use(aiRouter);

export default router;
