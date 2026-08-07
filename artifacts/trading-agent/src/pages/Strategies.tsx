import { useState } from "react";
import { useGetStrategies, useUpdateStrategy, useCreateStrategy, useDeleteStrategy, getGetStrategiesQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "wouter";
import { Plus, Trash2, FlaskConical, TrendingUp, TrendingDown, Target, Minus } from "lucide-react";

export default function Strategies() {
  const qc = useQueryClient();
  const { data: strategies, isLoading } = useGetStrategies({ query: { queryKey: getGetStrategiesQueryKey(), refetchInterval: 30000 } });
  const updateStrategy = useUpdateStrategy();
  const createStrategy = useCreateStrategy();
  const deleteStrategy = useDeleteStrategy();

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", symbols: "", indicators: "" });

  function handleToggle(id: string, enabled: boolean) {
    updateStrategy.mutate(
      { id, data: { enabled } },
      { onSuccess: () => qc.invalidateQueries({ queryKey: getGetStrategiesQueryKey() }) }
    );
  }

  function handleCreate() {
    createStrategy.mutate(
      {
        data: {
          name: form.name,
          description: form.description,
          enabled: false,
          symbols: form.symbols.split(",").map(s => s.trim().toUpperCase()).filter(Boolean),
          indicators: form.indicators.split(",").map(s => s.trim()).filter(Boolean),
          rules: [],
        },
      },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetStrategiesQueryKey() });
          setOpen(false);
          setForm({ name: "", description: "", symbols: "", indicators: "" });
        },
      }
    );
  }

  function handleDelete(id: string) {
    deleteStrategy.mutate({ id }, { onSuccess: () => qc.invalidateQueries({ queryKey: getGetStrategiesQueryKey() }) });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Strategies</h1>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" className="gap-2"><Plus className="h-4 w-4" /> New Strategy</Button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Create Strategy</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <div>
                <Label>Name</Label>
                <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="RSI Mean Reversion" />
              </div>
              <div>
                <Label>Description</Label>
                <Textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="Describe the trading logic..." rows={3} />
              </div>
              <div>
                <Label>Symbols (comma-separated)</Label>
                <Input value={form.symbols} onChange={e => setForm(f => ({ ...f, symbols: e.target.value }))} placeholder="AAPL, MSFT, NVDA" />
              </div>
              <div>
                <Label>Indicators (comma-separated)</Label>
                <Input value={form.indicators} onChange={e => setForm(f => ({ ...f, indicators: e.target.value }))} placeholder="RSI, MACD, EMA20" />
              </div>
              <Button className="w-full" onClick={handleCreate} disabled={!form.name || createStrategy.isPending}>
                {createStrategy.isPending ? "Creating..." : "Create Strategy"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          {[0, 1, 2].map(i => <Skeleton key={i} className="h-40 w-full" />)}
        </div>
      ) : !strategies || strategies.length === 0 ? (
        <Card>
          <CardContent className="h-48 flex flex-col items-center justify-center gap-3 text-muted-foreground">
            <Target className="h-8 w-8" />
            <p className="text-sm">No strategies yet. Create one to start automated trading.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {strategies.map(strategy => {
            const perf = strategy.performance;
            return (
              <Card key={strategy.id} className={`border transition-colors ${strategy.enabled ? "border-primary/30 bg-primary/5" : "border-border"}`}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 mb-1">
                        <CardTitle className="text-base">{strategy.name}</CardTitle>
                        <Badge variant={strategy.enabled ? "default" : "secondary"} className="shrink-0">
                          {strategy.enabled ? "ACTIVE" : "INACTIVE"}
                        </Badge>
                      </div>
                      <p className="text-sm text-muted-foreground">{strategy.description}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Switch
                        checked={strategy.enabled}
                        onCheckedChange={v => handleToggle(strategy.id, v)}
                        disabled={updateStrategy.isPending}
                      />
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                    <div className="text-center">
                      <p className="text-xs text-muted-foreground mb-0.5">Total Trades</p>
                      <p className="text-lg font-mono font-bold">{perf?.totalTrades ?? 0}</p>
                    </div>
                    <div className="text-center">
                      <p className="text-xs text-muted-foreground mb-0.5">Win Rate</p>
                      <p className={`text-lg font-mono font-bold ${(perf?.winRate ?? 0) >= 0.5 ? "text-green-500" : "text-red-500"}`}>
                        {(((perf?.winRate ?? 0) * 100)).toFixed(1)}%
                      </p>
                    </div>
                    <div className="text-center">
                      <p className="text-xs text-muted-foreground mb-0.5">Total P&L</p>
                      <p className={`text-lg font-mono font-bold ${(perf?.totalPnl ?? 0) >= 0 ? "text-green-500" : "text-red-500"}`}>
                        {(perf?.totalPnl ?? 0) >= 0 ? "+" : ""}${(perf?.totalPnl ?? 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                      </p>
                    </div>
                    <div className="text-center">
                      <p className="text-xs text-muted-foreground mb-0.5">Sharpe Ratio</p>
                      <p className={`text-lg font-mono font-bold ${(perf?.sharpeRatio ?? 0) >= 1 ? "text-green-500" : (perf?.sharpeRatio ?? 0) >= 0 ? "text-yellow-500" : "text-red-500"}`}>
                        {(perf?.sharpeRatio ?? 0).toFixed(2)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 mb-4">
                    {(strategy.symbols as string[]).map(s => (
                      <Badge key={s} variant="outline" className="text-xs font-mono">{s}</Badge>
                    ))}
                    {(strategy.indicators as string[]).map(ind => (
                      <Badge key={ind} variant="secondary" className="text-xs">{ind}</Badge>
                    ))}
                  </div>

                  {(strategy.rules as Array<{ id: string; condition: string; action: string; description: string }>).length > 0 && (
                    <div className="space-y-1.5 mb-4">
                      {(strategy.rules as Array<{ id: string; condition: string; action: string; description: string }>).slice(0, 3).map(rule => (
                        <div key={rule.id} className="flex items-start gap-2 text-xs text-muted-foreground">
                          <span className="font-mono text-primary mt-0.5">IF</span>
                          <span>{rule.condition}</span>
                          <span className="font-mono text-amber-500 mt-0">THEN</span>
                          <span>{rule.action}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex gap-2 pt-2 border-t border-border">
                    <Link href={`/strategies/${strategy.id}/backtest`}>
                      <Button size="sm" variant="outline" className="gap-1.5 text-xs">
                        <FlaskConical className="h-3.5 w-3.5" /> Backtest
                      </Button>
                    </Link>
                    <Button size="sm" variant="ghost" className="gap-1.5 text-xs text-red-500 hover:text-red-400 ml-auto" onClick={() => handleDelete(strategy.id)}>
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
