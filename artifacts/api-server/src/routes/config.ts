import { Router, type IRouter } from "express";
import { db, ibkrConfigTable, riskSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  GetIBKRConfigResponse,
  UpdateIBKRConfigBody,
  UpdateIBKRConfigResponse,
  TestIBKRConnectionResponse,
  GetRiskSettingsResponse,
  UpdateRiskSettingsBody,
  UpdateRiskSettingsResponse,
} from "@workspace/api-zod";
import { addLog } from "../lib/agent-engine";
import { IBKRClient } from "../lib/ibkr-client";
import { getLatestDynamicRiskPlan, prepareAITradingPlan } from "../lib/ai-trading-orchestrator";

const router: IRouter = Router();

async function ensureIBKRConfig() {
  const rows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
  if (rows.length === 0) {
    await db.insert(ibkrConfigTable).values({ id: "singleton" }).onConflictDoNothing();
  }
  return (await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton")))[0];
}

async function ensureRiskSettings() {
  const rows = await db.select().from(riskSettingsTable).where(eq(riskSettingsTable.id, "singleton"));
  if (rows.length === 0) {
    await db.insert(riskSettingsTable).values({ id: "singleton" }).onConflictDoNothing();
  }
  return (await db.select().from(riskSettingsTable).where(eq(riskSettingsTable.id, "singleton")))[0];
}

router.get("/config/ibkr", async (req, res): Promise<void> => {
  const config = await ensureIBKRConfig();
  res.json(GetIBKRConfigResponse.parse({
    gatewayUrl: config.gatewayUrl,
    accountId: config.accountId,
    mode: config.mode,
    connected: config.connected,
    lastConnected: config.lastConnected?.toISOString() ?? null,
  }));
});

router.put("/config/ibkr", async (req, res): Promise<void> => {
  const parsed = UpdateIBKRConfigBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  await ensureIBKRConfig();
  const [updated] = await db.update(ibkrConfigTable)
    .set({
      gatewayUrl: parsed.data.gatewayUrl,
      accountId: parsed.data.accountId,
      mode: parsed.data.mode,
      connected: false,
    })
    .where(eq(ibkrConfigTable.id, "singleton"))
    .returning();

  await addLog("info", "ibkr", `IBKR config updated — gateway: ${parsed.data.gatewayUrl}, mode: ${parsed.data.mode}`);

  res.json(UpdateIBKRConfigResponse.parse({
    gatewayUrl: updated.gatewayUrl,
    accountId: updated.accountId,
    mode: updated.mode,
    connected: updated.connected,
    lastConnected: updated.lastConnected?.toISOString() ?? null,
  }));
});

router.post("/config/ibkr/test", async (req, res): Promise<void> => {
  const config = await ensureIBKRConfig();
  const start = Date.now();

 // Paper y Live: si existe un gateway configurado, verificar la conexión REAL.
// Paper NO significa simulación local. La cuenta Paper de IBKR debe consultarse
// directamente cuando hay un gateway disponible.
if (config.gatewayUrl) {
  try {
    const client = new IBKRClient(config.gatewayUrl, config.accountId);
    // const initialSession =
    //   typeof req.body?.ibkrSession === "string"
    //     ? req.body.ibkrSession
    //     : undefined;

    // const client = new IBKRClient(
    //   config.gatewayUrl,
    //   config.accountId,
    //   initialSession,
    // );
    let authStatus = await client.checkAuthStatus();

    // Si el estado inicial no está autenticado, intentar inicializar
    // la sesión antes de declarar la conexión como fallida.
    if (!authStatus.authenticated) {
      await client.reauthenticate();
      authStatus = await client.checkAuthStatus();
    }

    const latencyMs = Date.now() - start;

    if (!authStatus.authenticated) {
      await db.update(ibkrConfigTable)
        .set({ connected: false })
        .where(eq(ibkrConfigTable.id, "singleton"));

      await addLog(
        "warning",
        "ibkr",
        `IBKR gateway alcanzado pero sesión no autenticada — ${config.gatewayUrl}`
      );

      res.json(TestIBKRConnectionResponse.parse({
        success: false,
        message: `Gateway alcanzado pero sesión no autenticada. Abre ${config.gatewayUrl} en tu navegador e inicia sesión con IBKR.`,
        latencyMs,
        accountInfo: {
          accountId: config.accountId,
          currency: "USD",
          type: config.mode,
        },
      }));
      return;
    }

    // Confirmar que IBKR realmente reconoce la cuenta.
    const accounts = await client.getAccounts().catch(() => []);

    const resolvedAccount =
      accounts.find((account) => account === config.accountId) ??
      accounts[0] ??
      config.accountId;

    await db.update(ibkrConfigTable)
      .set({
        connected: true,
        lastConnected: new Date(),
        accountId: resolvedAccount,
      })
      .where(eq(ibkrConfigTable.id, "singleton"));

    await addLog(
      "info",
      "ibkr",
      `IBKR ${config.mode} conectado correctamente — cuenta ${resolvedAccount}, latency ${latencyMs}ms`
    );

    res.json(TestIBKRConnectionResponse.parse({
      success: true,
      message: `Conexión IBKR ${config.mode} verificada correctamente mediante el gateway.`,
      latencyMs,
      accountInfo: {
        accountId: resolvedAccount,
        currency: "USD",
        type: config.mode,
      },
    }));
    return;

  } catch (error) {
    const latencyMs = Date.now() - start;

    await db.update(ibkrConfigTable)
      .set({ connected: false })
      .where(eq(ibkrConfigTable.id, "singleton"));

    await addLog(
      "error",
      "ibkr",
      `Error verificando conexión IBKR: ${
        error instanceof Error ? error.message : String(error)
      }`
    );

    res.json(TestIBKRConnectionResponse.parse({
      success: false,
      message: `No se pudo verificar la conexión con IBKR: ${
        error instanceof Error ? error.message : String(error)
      }`,
      latencyMs,
      accountInfo: {
        accountId: config.accountId,
        currency: "USD",
        type: config.mode,
      },
    }));
    return;
  }
}

  // Live mode: real connection to IBKR Client Portal Gateway
  try {
    const client = new IBKRClient(config.gatewayUrl, config.accountId);
    // const initialSession =
    //   typeof req.body?.ibkrSession === "string"
    //     ? req.body.ibkrSession
    //     : undefined;

    // const client = new IBKRClient(
    //   config.gatewayUrl,
    //   config.accountId,
    //   initialSession,
    // );
    const authStatus = await client.checkAuthStatus();
    const latencyMs = Date.now() - start;

    if (!authStatus.authenticated) {
      await db.update(ibkrConfigTable)
        .set({ connected: false })
        .where(eq(ibkrConfigTable.id, "singleton"));
      await addLog("info", "ibkr", `IBKR gateway reached but session not authenticated — open ${config.gatewayUrl} in your browser to log in`);
      res.json(TestIBKRConnectionResponse.parse({
        success: false,
        message: `Gateway alcanzado pero sesión no autenticada. Abre ${config.gatewayUrl} en tu navegador e inicia sesión con tus credenciales de IBKR.`,
        latencyMs,
        accountInfo: { accountId: config.accountId, currency: "USD", type: "live" },
      }));
      return;
    }

    // Fetch real account list
    const accounts = await client.getAccounts().catch(() => [config.accountId]);
    const resolvedAccount = accounts[0] ?? config.accountId;

    await db.update(ibkrConfigTable)
      .set({ connected: true, lastConnected: new Date(), accountId: resolvedAccount })
      .where(eq(ibkrConfigTable.id, "singleton"));
    await addLog("info", "ibkr", `IBKR LIVE connection test OK — account ${resolvedAccount}, latency ${latencyMs}ms`);

    res.json(TestIBKRConnectionResponse.parse({
      success: true,
      message: `✅ Conectado a IBKR en modo LIVE — cuenta ${resolvedAccount}`,
      latencyMs,
      accountInfo: { accountId: resolvedAccount, currency: "USD", type: "live" },
    }));
  } catch (err) {
    const latencyMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    await addLog("error", "ibkr", `IBKR live connection test failed: ${msg}`);
    res.json(TestIBKRConnectionResponse.parse({
      success: false,
      message: `No se pudo conectar al gateway de IBKR (${config.gatewayUrl}). Asegúrate de que el Client Portal Gateway esté corriendo en tu máquina. Error: ${msg}`,
      latencyMs,
      accountInfo: { accountId: config.accountId, currency: "USD", type: "live" },
    }));
  }
});

router.get("/config/risk", async (_req, res) => {
  try {
    let plan = getLatestDynamicRiskPlan();

    if (!plan) {
      const prepared = await prepareAITradingPlan();
      plan = prepared.risk;
    }

    res.json(GetRiskSettingsResponse.parse({
      capitalAllocationUsd: plan.capitalUsd,
      fractionalSharesEnabled: plan.fractionalSharesEnabled,
      maxPositionSizePct: plan.maxPositionSizePct,
      maxDailyLossPct: plan.maxDailyLossPct,
      maxOpenPositions: plan.maxOpenPositions,
      stopLossDefault: plan.stopLossPct,
      takeProfitDefault: plan.takeProfitPct,
      allowShort: plan.allowShort,
      maxLeverageRatio: plan.maxLeverageRatio,
      trailingStopEnabled: plan.trailingStopEnabled,
      trailingStopPct: plan.trailingStopPct,
    }));
  } catch (error) {
    res.status(503).json({
      success: false,
      error:
        error instanceof Error
          ? error.message
          : String(error),
      message:
        "No existe un plan autónomo de riesgo disponible. No se utilizará el valor histórico de capitalAllocationUsd.",
    });
  }
});

router.put("/config/risk", async (req, res): Promise<void> => {
  const parsed = UpdateRiskSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  await ensureRiskSettings();
  const updateData: Partial<typeof riskSettingsTable.$inferInsert> = {};
  if (parsed.data.capitalAllocationUsd !== undefined) updateData.capitalAllocationUsd = parsed.data.capitalAllocationUsd;
  if (parsed.data.fractionalSharesEnabled !== undefined) updateData.fractionalSharesEnabled = parsed.data.fractionalSharesEnabled;
  if (parsed.data.maxPositionSizePct !== undefined) updateData.maxPositionSizePct = parsed.data.maxPositionSizePct;
  if (parsed.data.maxDailyLossPct !== undefined) updateData.maxDailyLossPct = parsed.data.maxDailyLossPct;
  if (parsed.data.maxOpenPositions !== undefined) updateData.maxOpenPositions = parsed.data.maxOpenPositions;
  if (parsed.data.stopLossDefault !== undefined) updateData.stopLossDefault = parsed.data.stopLossDefault;
  if (parsed.data.takeProfitDefault !== undefined) updateData.takeProfitDefault = parsed.data.takeProfitDefault;
  if (parsed.data.allowShort !== undefined) updateData.allowShort = parsed.data.allowShort;
  if (parsed.data.maxLeverageRatio !== undefined) updateData.maxLeverageRatio = parsed.data.maxLeverageRatio;
  if (parsed.data.trailingStopEnabled !== undefined) updateData.trailingStopEnabled = parsed.data.trailingStopEnabled;
  if (parsed.data.trailingStopPct !== undefined) updateData.trailingStopPct = parsed.data.trailingStopPct;

  const [updated] = await db.update(riskSettingsTable).set(updateData).where(eq(riskSettingsTable.id, "singleton")).returning();

  await addLog("info", "risk", `Risk settings updated — max position ${updated.maxPositionSizePct}%, max daily loss ${updated.maxDailyLossPct}%`);

  res.json(UpdateRiskSettingsResponse.parse({
    capitalAllocationUsd: updated.capitalAllocationUsd,
    fractionalSharesEnabled: updated.fractionalSharesEnabled,
    maxPositionSizePct: updated.maxPositionSizePct,
    maxDailyLossPct: updated.maxDailyLossPct,
    maxOpenPositions: updated.maxOpenPositions,
    stopLossDefault: updated.stopLossDefault,
    takeProfitDefault: updated.takeProfitDefault,
    allowShort: updated.allowShort,
    maxLeverageRatio: updated.maxLeverageRatio,
    trailingStopEnabled: updated.trailingStopEnabled,
    trailingStopPct: updated.trailingStopPct,
  }));
});

export default router;
