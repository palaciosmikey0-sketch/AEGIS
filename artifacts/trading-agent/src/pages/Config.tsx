import { useState, useEffect } from "react";
import {
  useGetIBKRConfig, useUpdateIBKRConfig, useTestIBKRConnection,
  useGetRiskSettings, useUpdateRiskSettings,
  getGetIBKRConfigQueryKey, getGetRiskSettingsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { CheckCircle, XCircle, Zap, Shield, AlertTriangle, Info, ExternalLink, Monitor, Bot } from "lucide-react";

type AISlotStatus = "configured" | "not_configured" | "temporarily_unavailable";
type AISlot = { provider: "openai" | "gemini" | "groq"; slot: 1 | 2; status: AISlotStatus };

export default function Config() {
  const qc = useQueryClient();
  const { data: ibkr, isLoading: ibkrLoading } = useGetIBKRConfig();
  const { data: risk, isLoading: riskLoading } = useGetRiskSettings({
    query: {
      queryKey: getGetRiskSettingsQueryKey(),
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
    },
  });
  const updateIBKR = useUpdateIBKRConfig();
  const testConnection = useTestIBKRConnection();
  const updateRisk = useUpdateRiskSettings();

  const [ibkrForm, setIbkrForm] = useState({ gatewayUrl: "", accountId: "", mode: "paper" as "paper" | "live" });
  const [riskForm, setRiskForm] = useState({
    capitalAllocationUsd: 0, fractionalSharesEnabled: true,
    maxPositionSizePct: 100, maxDailyLossPct: 5, maxOpenPositions: 100,
    stopLossDefault: 2, takeProfitDefault: 4, allowShort: false,
    maxLeverageRatio: 1, trailingStopEnabled: false, trailingStopPct: 2,
  });
  const [testResult, setTestResult] = useState<{ success: boolean; message: string; latencyMs?: number } | null>(null);
  const [showLiveGuide, setShowLiveGuide] = useState(false);
  const [aiSlots, setAISlots] = useState<AISlot[]>([]);

  useEffect(() => {
    if (ibkr) setIbkrForm({ gatewayUrl: ibkr.gatewayUrl, accountId: ibkr.accountId, mode: ibkr.mode as "paper" | "live" });
  }, [ibkr]);

  useEffect(() => {
    if (risk) setRiskForm({
      capitalAllocationUsd: risk.capitalAllocationUsd,
      fractionalSharesEnabled: risk.fractionalSharesEnabled,
      maxPositionSizePct: risk.maxPositionSizePct,
      maxDailyLossPct: risk.maxDailyLossPct,
      maxOpenPositions: risk.maxOpenPositions,
      stopLossDefault: risk.stopLossDefault,
      takeProfitDefault: risk.takeProfitDefault,
      allowShort: risk.allowShort,
      maxLeverageRatio: risk.maxLeverageRatio,
      trailingStopEnabled: risk.trailingStopEnabled,
      trailingStopPct: risk.trailingStopPct ?? 2,
    });
  }, [risk]);

  useEffect(() => {
    let cancelled = false;
    const loadAISlotStatus = async () => {
      try {
        const response = await fetch("/api/ai/providers/status");
        if (!response.ok) return;
        const data = await response.json() as { slots?: AISlot[] };
        if (!cancelled) setAISlots(data.slots ?? []);
      } catch {
        // The status card remains neutral if the API is temporarily unavailable.
      }
    };

    void loadAISlotStatus();
    const timer = window.setInterval(loadAISlotStatus, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  function handleSaveIBKR() {
    updateIBKR.mutate(
      { data: ibkrForm },
      { onSuccess: () => qc.invalidateQueries({ queryKey: getGetIBKRConfigQueryKey() }) }
    );
  }

  function handleTest() {
    setTestResult(null);
    testConnection.mutate(undefined, {
      onSuccess: data => {
        setTestResult({ success: data.success, message: data.message, latencyMs: data.latencyMs ?? undefined });
        qc.invalidateQueries({ queryKey: getGetIBKRConfigQueryKey() });
      },
      onError: () => setTestResult({ success: false, message: "Error al probar la conexión" }),
    });
  }

  function handleSaveRisk() {
    updateRisk.mutate(
      { data: riskForm },
      { onSuccess: () => qc.invalidateQueries({ queryKey: getGetRiskSettingsQueryKey() }) }
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight">Configuración</h1>

      {/* Live Trading Guide */}
      <Card className="border-amber-500/30 bg-amber-500/5">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-amber-400">
              <Monitor className="h-5 w-5" />
              Cómo operar con dinero real (modo LIVE)
            </CardTitle>
            <Button variant="ghost" size="sm" className="text-amber-400 hover:text-amber-300" onClick={() => setShowLiveGuide(v => !v)}>
              {showLiveGuide ? "Cerrar" : "Ver guía"}
            </Button>
          </div>
        </CardHeader>
        {showLiveGuide && (
          <CardContent className="space-y-4 pt-0">
            <Alert className="border-amber-500/30 bg-amber-500/10">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              <AlertDescription className="text-amber-300 text-sm">
                <strong>Importante:</strong> Para operar con dinero real, necesitas instalar el <strong>IBKR Client Portal Gateway</strong> en tu computador. Esta app se conecta a ese programa, que a su vez se conecta a IBKR. El gateway debe estar corriendo siempre que quieras que el agente opere.
              </AlertDescription>
            </Alert>

            <div className="space-y-3">
              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-teal-400 text-sm font-bold">1</div>
                <div>
                  <p className="text-sm font-medium text-foreground">Descarga el Client Portal Gateway de IBKR</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Ve a <span className="font-mono text-teal-400">interactivebrokers.com</span> → Tecnología → API → Client Portal Gateway. Descarga la versión para tu sistema operativo (Windows, Mac o Linux).</p>
                  <a
                    href="https://www.interactivebrokers.com/en/trading/ibkr-api.php"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-teal-400 hover:text-teal-300 mt-1"
                  >
                    Ir a la descarga <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>

              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-teal-400 text-sm font-bold">2</div>
                <div>
                  <p className="text-sm font-medium text-foreground">Configura y arranca el gateway</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Descomprime, abre una terminal y ejecuta: <span className="font-mono text-xs bg-muted px-1 rounded">bin/run.sh root/conf.yaml</span> (Mac/Linux) o <span className="font-mono text-xs bg-muted px-1 rounded">bin\run.bat root\conf.yaml</span> (Windows). Se inicia en <span className="font-mono text-teal-400">https://localhost:5000</span>.</p>
                </div>
              </div>

              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-teal-400 text-sm font-bold">3</div>
                <div>
                  <p className="text-sm font-medium text-foreground">Autentícate DIRECTAMENTE en localhost (no a través de ngrok)</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Abre <span className="font-mono text-teal-400">https://localhost:5000</span> en el navegador de tu computador. Acepta el certificado autofirmado y entra con tus credenciales de IBKR. <strong className="text-amber-400">⚠ Importante:</strong> haz este paso en localhost, no a través de la URL de ngrok — las cookies de sesión solo funcionan en localhost y si intentas autenticarte vía ngrok quedarás en bucle.</p>
                </div>
              </div>

              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-teal-400 text-sm font-bold">4</div>
                <div>
                  <p className="text-sm font-medium text-foreground">Abre el túnel ngrok CON reescritura de host</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Una vez autenticado en localhost, abre una terminal y ejecuta exactamente:</p>
                  <div className="font-mono text-xs bg-muted/70 border border-border rounded px-3 py-2 mt-1 text-foreground">
                    ngrok http https://localhost:5000 --host-header=localhost:5000
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">El parámetro <span className="font-mono text-teal-400">--host-header=localhost:5000</span> es crucial — sin él el gateway rechaza las peticiones de la app aunque hayas iniciado sesión.</p>
                </div>
              </div>

              <div className="flex gap-3">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-teal-400 text-sm font-bold">5</div>
                <div>
                  <p className="text-sm font-medium text-foreground">Configura esta app en modo LIVE</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Abajo, en "Conexión IBKR", activa el switch a <strong>LIVE</strong>, pega la URL de ngrok (ej. <span className="font-mono text-teal-400">https://abc123.ngrok.io</span>) como Gateway URL, pon tu Account ID real (empieza con <span className="font-mono">U</span>) y pulsa "Guardar". Luego pulsa "Probar Conexión" — debe aparecer en verde.</p>
                </div>
              </div>
            </div>

            <Alert className="border-blue-500/30 bg-blue-500/10">
              <Info className="h-4 w-4 text-blue-400" />
              <AlertDescription className="text-blue-300 text-sm">
                <strong>Alternativa más simple:</strong> Despliega esta app en un servidor VPS (ej. DigitalOcean, AWS) e instala el gateway en ese mismo servidor. Así el gateway y la app están juntos y no necesitas túnel.
              </AlertDescription>
            </Alert>
          </CardContent>
        )}
      </Card>

      {/* IBKR Config */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2"><Zap className="h-5 w-5" /> Conexión IBKR</CardTitle>
            {ibkr && (
              <Badge className={ibkr.connected ? "bg-green-500/15 text-green-400 border-green-500/30" : "bg-red-500/15 text-red-400 border-red-500/30"}>
                {ibkr.connected ? "Conectado" : "Desconectado"}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {ibkrLoading ? (
            <div className="space-y-3">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : (
            <>
              {/* Mode toggle */}
              <div className="flex items-center gap-3 p-3 rounded-lg border border-border bg-muted/30">
                <Label className="shrink-0">Modo de operación</Label>
                <div className="flex items-center gap-2">
                  <span className={`text-sm ${ibkrForm.mode === "paper" ? "text-foreground font-medium" : "text-muted-foreground"}`}>Paper (simulado)</span>
                  <Switch
                    checked={ibkrForm.mode === "live"}
                    onCheckedChange={v => setIbkrForm(f => ({ ...f, mode: v ? "live" : "paper" }))}
                  />
                  <span className={`text-sm font-medium ${ibkrForm.mode === "live" ? "text-red-400" : "text-muted-foreground"}`}>
                    LIVE (dinero real)
                  </span>
                </div>
                {ibkrForm.mode === "live" && (
                  <Badge className="bg-red-500/15 text-red-400 border-red-500/30 text-xs ml-auto">Dinero real en riesgo</Badge>
                )}
              </div>

              {ibkrForm.mode === "live" && (
                <Alert className="border-red-500/30 bg-red-500/10">
                  <AlertTriangle className="h-4 w-4 text-red-400" />
                  <AlertDescription className="text-red-300 text-sm">
                    Modo LIVE activo. Todas las órdenes se ejecutarán con dinero real en tu cuenta de IBKR. Revisa los parámetros de riesgo abajo antes de iniciar el agente.
                  </AlertDescription>
                </Alert>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label>Gateway URL</Label>
                  <Input
                    value={ibkrForm.gatewayUrl}
                    onChange={e => setIbkrForm(f => ({ ...f, gatewayUrl: e.target.value }))}
                    placeholder="https://localhost:5000  o  https://abc123.ngrok.io"
                  />
                  <p className="text-xs text-muted-foreground mt-1">URL del Client Portal Gateway. Para acceso remoto usa un túnel ngrok.</p>
                </div>
                <div>
                  <Label>Account ID</Label>
                  <Input
                    value={ibkrForm.accountId}
                    onChange={e => setIbkrForm(f => ({ ...f, accountId: e.target.value }))}
                    placeholder="U1234567  (live) o  DU1234567  (paper)"
                  />
                  <p className="text-xs text-muted-foreground mt-1">Tu número de cuenta IBKR. Empieza con U (real) o DU (demo).</p>
                </div>
              </div>

              {testResult && (
                <div className={`flex items-start gap-2 p-3 rounded-lg text-sm border ${testResult.success ? "bg-green-500/10 border-green-500/30 text-green-400" : "bg-red-500/10 border-red-500/30 text-red-400"}`}>
                  {testResult.success ? <CheckCircle className="h-4 w-4 shrink-0 mt-0.5" /> : <XCircle className="h-4 w-4 shrink-0 mt-0.5" />}
                  <span className="flex-1">{testResult.message}</span>
                  {testResult.latencyMs && <span className="ml-auto font-mono text-xs shrink-0">{testResult.latencyMs}ms</span>}
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <Button variant="outline" onClick={handleTest} disabled={testConnection.isPending}>
                  {testConnection.isPending ? "Probando..." : "Probar Conexión"}
                </Button>
                <Button onClick={handleSaveIBKR} disabled={updateIBKR.isPending}>
                  {updateIBKR.isPending ? "Guardando..." : "Guardar"}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="h-5 w-5" />
            Agentes IA y espacios seguros
            <Badge className="ml-2 bg-teal-500/15 text-teal-400 border-teal-500/30">SOLO BACKEND</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Las keys permanecen en Secrets y nunca se muestran aquí. Cada agente usa únicamente los espacios disponibles; una key temporalmente no disponible queda en pausa antes de probarla otra vez.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(["openai", "gemini", "groq"] as const).map(provider => (
              <div key={provider} className="rounded-md border border-border/60 p-3">
                <p className="text-sm font-medium capitalize mb-2">{provider}</p>
                <div className="space-y-2">
                  {[1, 2].map(slotNumber => {
                    const slot = aiSlots.find(item => item.provider === provider && item.slot === slotNumber);
                    const status = slot?.status ?? "not_configured";
                    const label = status === "configured"
                      ? "Disponible"
                      : status === "temporarily_unavailable"
                        ? "En pausa temporal"
                        : "No configurada";
                    const color = status === "configured"
                      ? "text-emerald-400"
                      : status === "temporarily_unavailable"
                        ? "text-amber-400"
                        : "text-muted-foreground";
                    return (
                      <div key={slotNumber} className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Espacio {slotNumber}</span>
                        <span className={color}>{label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Risk Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Shield className="h-5 w-5" /> Gestión de Riesgo <Badge className="ml-2 bg-blue-500/15 text-blue-400 border-blue-500/30">CONTROL IA AUTOMÁTICO</Badge></CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert className="border-blue-500/30 bg-blue-500/10">
            <Info className="h-4 w-4 text-blue-400" />
            <AlertDescription className="text-blue-300 text-sm">Los agentes recalculan esta tabla al iniciar y después de cada ciclo usando el capital y poder de compra actuales de IBKR. El valor histórico de $4 ya no limita la cuenta.</AlertDescription>
          </Alert>
          {riskLoading ? (
            <div className="space-y-3">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <Label>Capital administrado por IA (USD)</Label>
                  <Input type="number" value={riskForm.capitalAllocationUsd} readOnly min="0.70" step="0.01" />
                  <p className="text-xs text-muted-foreground mt-1">Se toma automáticamente del capital/poder de compra actual de IBKR</p>
                </div>
                <div>
                  <Label>Tamaño máximo de posición (%)</Label>
                  <Input type="number" value={riskForm.maxPositionSizePct} readOnly min="1" max="100" step="0.5" />
                  <p className="text-xs text-muted-foreground mt-1">% del portafolio por posición</p>
                </div>
                <div>
                  <Label>Pérdida máxima diaria (%)</Label>
                  <Input type="number" value={riskForm.maxDailyLossPct} readOnly min="0.5" max="50" step="0.5" />
                  <p className="text-xs text-muted-foreground mt-1">El agente se para si supera este límite</p>
                </div>
                <div>
                  <Label>Máximo de posiciones abiertas</Label>
                  <Input type="number" value={riskForm.maxOpenPositions} readOnly min="1" max="100" />
                  <p className="text-xs text-muted-foreground mt-1">Número de posiciones simultáneas</p>
                </div>
                <div>
                  <Label>Stop Loss por defecto (%)</Label>
                  <Input type="number" value={riskForm.stopLossDefault} readOnly min="0.5" max="20" step="0.25" />
                </div>
                <div>
                  <Label>Take Profit por defecto (%)</Label>
                  <Input type="number" value={riskForm.takeProfitDefault} readOnly min="0.5" max="50" step="0.25" />
                </div>
                <div>
                  <Label>Apalancamiento máximo</Label>
                  <Input type="number" value={riskForm.maxLeverageRatio} readOnly min="1" max="4" step="0.25" />
                  <p className="text-xs text-muted-foreground mt-1">1 = sin apalancamiento</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-6 pt-1">
                <div className="flex items-center gap-3">
                  <Switch checked={riskForm.fractionalSharesEnabled} onCheckedChange={v => setRiskForm(f => ({ ...f, fractionalSharesEnabled: v }))} />
                  <Label>Permitir acciones fraccionarias</Label>
                </div>
                <div className="flex items-center gap-3">
                  <Switch checked={riskForm.allowShort} onCheckedChange={v => setRiskForm(f => ({ ...f, allowShort: v }))} />
                  <Label>Permitir ventas en corto</Label>
                </div>
                <div className="flex items-center gap-3">
                  <Switch checked={riskForm.trailingStopEnabled} onCheckedChange={v => setRiskForm(f => ({ ...f, trailingStopEnabled: v }))} />
                  <Label>Trailing Stop</Label>
                  {riskForm.trailingStopEnabled && (
                    <div className="flex items-center gap-2">
                      <Input type="number" value={riskForm.trailingStopPct} onChange={e => setRiskForm(f => ({ ...f, trailingStopPct: parseFloat(e.target.value) }))} min="0.5" max="20" step="0.25" className="w-20 h-7 text-sm" />
                      <span className="text-sm text-muted-foreground">%</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2 text-xs text-muted-foreground">
                Esta tabla es de solo lectura: el agente IA la recalcula con cada análisis de cuenta.
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );

}
