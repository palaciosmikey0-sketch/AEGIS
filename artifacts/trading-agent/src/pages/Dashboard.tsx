import {
  useGetAgentStatus, useStartAgent, useStopAgent, usePauseAgent,
  useGetAccountSummary, useGetAgentLogs, useGetAgentSignals,
  getGetAgentStatusQueryKey, getGetAgentLogsQueryKey, getGetAgentSignalsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "wouter";
import {
  Activity, DollarSign, Percent, Briefcase, Play, Square, Pause,
  TrendingUp, TrendingDown, Minus, AlertCircle, Info, Zap,
} from "lucide-react";

const stateConfig: Record<string, { label: string; dot: string; badge: string }> = {
  running: { label: "RUNNING", dot: "bg-green-500 animate-pulse", badge: "bg-green-500/15 text-green-400 border-green-500/30" },
  paused: { label: "PAUSED", dot: "bg-yellow-500 animate-pulse", badge: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30" },
  stopped: { label: "STOPPED", dot: "bg-muted", badge: "bg-muted text-muted-foreground border-border" },
  error: { label: "ERROR", dot: "bg-red-500 animate-pulse", badge: "bg-red-500/15 text-red-400 border-red-500/30" },
};

const signalConfig = {
  buy: { label: "BUY", class: "bg-green-500/15 text-green-400 border-green-500/30", icon: TrendingUp },
  sell: { label: "SELL", class: "bg-red-500/15 text-red-400 border-red-500/30", icon: TrendingDown },
  hold: { label: "HOLD", class: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30", icon: Minus },
};

const logLevelConfig: Record<string, { icon: typeof Info; class: string }> = {
  info: { icon: Info, class: "text-blue-400" },
  warning: { icon: AlertCircle, class: "text-yellow-400" },
  error: { icon: AlertCircle, class: "text-red-400" },
  trade: { icon: Zap, class: "text-green-400" },
  signal: { icon: Activity, class: "text-primary" },
};

function formatUptime(secs: number | null | undefined): string {
  if (!secs) return "—";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export default function Dashboard() {
  const qc = useQueryClient();
  const { data: status, isLoading: statusLoading } = useGetAgentStatus({ query: { refetchInterval: 5000, queryKey: getGetAgentStatusQueryKey() } });
  const { data: summary, isLoading: summaryLoading } = useGetAccountSummary({ query: { queryKey: ["account-summary"], refetchInterval: 10000 } });
  const { data: logs, isLoading: logsLoading } = useGetAgentLogs(
    { limit: 20, offset: 0 },
    { query: { queryKey: getGetAgentLogsQueryKey({ limit: 20, offset: 0 }), refetchInterval: 8000 } }
  );
  const { data: signals, isLoading: signalsLoading } = useGetAgentSignals({ query: { queryKey: getGetAgentSignalsQueryKey(), refetchInterval: 15000 } });

  const startAgent = useStartAgent();
  const stopAgent = useStopAgent();
  const pauseAgent = usePauseAgent();

  const state = status?.state ?? "stopped";
  const cfg = stateConfig[state] ?? stateConfig.stopped;

  function handleStart() {
    startAgent.mutate(undefined, { onSuccess: () => qc.invalidateQueries({ queryKey: getGetAgentStatusQueryKey() }) });
  }
  function handleStop() {
    stopAgent.mutate(undefined, { onSuccess: () => qc.invalidateQueries({ queryKey: getGetAgentStatusQueryKey() }) });
  }
  function handlePause() {
    pauseAgent.mutate(undefined, { onSuccess: () => qc.invalidateQueries({ queryKey: getGetAgentStatusQueryKey() }) });
  }

  return (
    <div className="space-y-6">
      {/* Header row */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
        <div className="flex items-center gap-2">
          <span className={`h-2.5 w-2.5 rounded-full ${cfg.dot}`} />
          <Badge className={`text-xs border font-medium ${cfg.badge}`}>{cfg.label}</Badge>
          <Badge variant="outline" className="text-xs font-mono uppercase">{status?.mode ?? "paper"}</Badge>
        </div>
      </div>

      {/* Agent control panel */}
      <Card className={`border ${state === "running" ? "border-primary/30 bg-primary/5" : "border-border"}`}>
        <CardContent className="pt-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={handleStart}
                disabled={state === "running" || startAgent.isPending}
                className="gap-1.5 bg-green-600 hover:bg-green-500 text-white"
              >
                <Play className="h-3.5 w-3.5" /> Start
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handlePause}
                disabled={state !== "running" || pauseAgent.isPending}
                className="gap-1.5"
              >
                <Pause className="h-3.5 w-3.5" /> Pause
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleStop}
                disabled={state === "stopped" || stopAgent.isPending}
                className="gap-1.5 text-red-400 border-red-500/30 hover:bg-red-500/10"
              >
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            </div>
            <div className="flex items-center gap-6 ml-2 text-sm text-muted-foreground">
              <span>Uptime: <span className="font-mono text-foreground">{formatUptime(status?.uptime)}</span></span>
              <span>Trades: <span className="font-mono text-foreground">{status?.tradesCount ?? 0}</span></span>
              <span>Active Strategies: <span className="font-mono text-foreground">{status?.activeStrategiesCount ?? 0}</span></span>
            </div>
            {status?.errorMessage && (
              <div className="flex items-center gap-1.5 text-red-400 text-sm ml-auto">
                <AlertCircle className="h-4 w-4" />
                {status.errorMessage}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Metric cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Account Value</CardTitle>
            <DollarSign className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            {summaryLoading ? <Skeleton className="h-7 w-32" /> : (
              <>
                <div className="text-2xl font-bold font-mono">
                  ${(summary?.totalValue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Cash: ${(summary?.cashBalance ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Day P&L</CardTitle>
            <Percent className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            {summaryLoading ? <Skeleton className="h-7 w-24" /> : (
              <>
                <div className={`text-2xl font-bold font-mono ${(summary?.dayPnl ?? 0) >= 0 ? "text-green-500" : "text-red-500"}`}>
                  {(summary?.dayPnl ?? 0) >= 0 ? "+" : ""}${(summary?.dayPnl ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <p className={`text-xs mt-1 ${(summary?.dayPnlPct ?? 0) >= 0 ? "text-green-500/70" : "text-red-500/70"}`}>
                  {(summary?.dayPnlPct ?? 0) >= 0 ? "+" : ""}{(summary?.dayPnlPct ?? 0).toFixed(2)}% today
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Total P&L</CardTitle>
            <TrendingUp className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            {summaryLoading ? <Skeleton className="h-7 w-24" /> : (
              <>
                <div className={`text-2xl font-bold font-mono ${(summary?.totalPnl ?? 0) >= 0 ? "text-green-500" : "text-red-500"}`}>
                  {(summary?.totalPnl ?? 0) >= 0 ? "+" : ""}${(summary?.totalPnl ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <p className={`text-xs mt-1 ${(summary?.totalPnlPct ?? 0) >= 0 ? "text-green-500/70" : "text-red-500/70"}`}>
                  {(summary?.totalPnlPct ?? 0) >= 0 ? "+" : ""}{(summary?.totalPnlPct ?? 0).toFixed(2)}% all time
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Buying Power</CardTitle>
            <Briefcase className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            {summaryLoading ? <Skeleton className="h-7 w-28" /> : (
              <>
                <div className="text-2xl font-bold font-mono">
                  ${(summary?.buyingPower ?? 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Margin: ${(summary?.marginUsed ?? 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })} used
                </p>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Activity log + Signals */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3 border-b border-border">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium">Activity Log</CardTitle>
              <Badge variant="outline" className="text-xs">Live</Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-3">
            {logsLoading ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-8 w-full" />)}
              </div>
            ) : !logs || logs.length === 0 ? (
              <div className="h-40 flex items-center justify-center text-muted-foreground text-sm">
                No activity yet. Start the agent to see logs.
              </div>
            ) : (
              <div className="space-y-0 max-h-72 overflow-y-auto">
                {logs.map(log => {
                  const lvl = logLevelConfig[log.level] ?? logLevelConfig.info;
                  const LvlIcon = lvl.icon;
                  return (
                    <div key={log.id} className="flex items-start gap-2 py-1.5 border-b border-border/40 last:border-0">
                      <LvlIcon className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${lvl.class}`} />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-foreground leading-snug truncate">{log.message}</p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(log.timestamp).toLocaleTimeString()}
                          {log.symbol && <span className="ml-1 font-mono text-primary">{log.symbol}</span>}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3 border-b border-border">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-medium">Live Signals</CardTitle>
              <Badge variant="outline" className="text-xs">15s refresh</Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-3">
            {signalsLoading ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-10 w-full" />)}
              </div>
            ) : !signals || signals.length === 0 ? (
              <div className="h-40 flex items-center justify-center text-muted-foreground text-sm">
                No signals generated yet.
              </div>
            ) : (
              <div className="space-y-0 max-h-72 overflow-y-auto">
                {signals.map(signal => {
                  const sig = signalConfig[signal.type as keyof typeof signalConfig] ?? signalConfig.hold;
                  const SigIcon = sig.icon;
                  return (
                    <Link key={signal.id} href={`/market/${signal.symbol}`}>
                      <div className="flex items-center gap-3 py-2 border-b border-border/40 last:border-0 hover:bg-muted/30 rounded cursor-pointer px-1 -mx-1 transition-colors">
                        <span className="font-mono font-bold text-sm w-14 shrink-0">{signal.symbol}</span>
                        <Badge className={`text-xs border gap-1 shrink-0 ${sig.class}`}>
                          <SigIcon className="h-3 w-3" />
                          {sig.label}
                        </Badge>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-muted-foreground truncate">{signal.reason}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-mono font-medium">${signal.price.toFixed(2)}</p>
                          <p className="text-xs text-muted-foreground">{((signal.confidence ?? 0) * 100).toFixed(0)}% conf</p>
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
