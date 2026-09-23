import app from "./app";
import { logger } from "./lib/logger";
import { startAgentLoop, loadStrategyWeightsFromDB } from "./lib/agent-engine";
import { startMarketSyncLoop } from "./lib/market-sync-agent";
import { startAI2UniverseLoop } from "./lib/ai-market-analyst";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  // Restore AI learning from DB before starting the agent loop
  loadStrategyWeightsFromDB().then(() => {
    startMarketSyncLoop();
    startAI2UniverseLoop();
    startAgentLoop();
  });
});
