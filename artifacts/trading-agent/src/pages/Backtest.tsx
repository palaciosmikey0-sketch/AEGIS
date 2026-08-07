import { useState } from "react";
import { useParams } from "wouter";
import { useGetStrategy, useRunBacktest } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from "recharts";
import { ArrowLeft, FlaskConical, TrendingUp } from "lucide-react";
import { Link } from "wouter";

export default function Backtest() {
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";

  const { data: strategy, isLoading: strategyLoading } = useGetStrategy(id, { query: { queryKey: ["strategy", id], enabled: !!id } });
  const runBacktest = useRunBacktest();

  const today = new Date().toISOString().split("T")[0];
  const oneYearAgo = new Date(Date.now() - 365 * 86400000).toISOString().split("T")[0];

  const [startDate, setStartDate] = useState(oneYearAgo);
  const [endDate, setEndDate] = useState(today);
  const [capital, setCapital] = useState("100000");
  const [result, setResult] = useState<NonNullable<ReturnType<typeof useRunBacktest>["data"]> | null>(null);

  function handleRun() {
    runBacktest.mutate(
      { id, data: { startDate, endDate, initialCapital: parseFloat(capital) } },
      { onSuccess: data => setResult(data) }
    );
  }

  const equityCurve = result?.trades
    ? (() => {
        let cap = result.initialCapital;
        return result.trades.map((t, i) => {
          cap += t.pnl;
          return { trade: i + 1, equity: parseFloat(cap.toFixed(2)), pnl: t.pnl, symbol: t.symbol };
        });
      })()
    : [];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/strategies">
          <Button size="sm" variant="ghost" className="gap-1.5"><ArrowLeft className="h-4 w-4" /> Back</Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Backtest</h1>
          {strategy && <p className="text-sm text-muted-foreground mt-0.5">{strategy.name}</p>}
        </div>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Parameters</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <Label>Start Date</Label>
              <Input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
            </div>
            <div>
              <Label>End Date</Label>
              <Input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
            </div>
            <div>
              <Label>Initial Capital ($)</Label>
              <Input type="number" value={capital} onChange={e => setCapital(e.target.value)} min="1000" step="1000" />
            </div>
          </div>
          <Button className="mt-4 gap-2" onClick={handleRun} disabled={runBacktest.isPending || !id}>
            <FlaskConical className="h-4 w-4" />
            {runBacktest.isPending ? "Running backtest..." : "Run Backtest"}
          </Button>
        </CardContent>
      </Card>

      {runBacktest.isPending && (
        <div className="space-y-4">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      )}

      {result && !runBacktest.isPending && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[
              { label: "Total Return", value: `${result.totalReturn >= 0 ? "+" : ""}$${result.totalReturn.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, pct: `${result.totalReturnPct >= 0 ? "+" : ""}${result.totalReturnPct.toFixed(2)}%`, pos: result.totalReturn >= 0 },
              { label: "Sharpe Ratio", value: result.sharpeRatio.toFixed(3), pct: result.sharpeRatio >= 1 ? "Good" : result.sharpeRatio >= 0 ? "Fair" : "Poor", pos: result.sharpeRatio >= 1 },
              { label: "Win Rate", value: `${(result.winRate * 100).toFixed(1)}%`, pct: `${result.totalTrades} trades`, pos: result.winRate >= 0.5 },
              { label: "Max Drawdown", value: `-${(result.maxDrawdown * 100).toFixed(2)}%`, pct: result.calmarRatio != null ? `Calmar: ${result.calmarRatio.toFixed(2)}` : "—", pos: result.maxDrawdown < 0.1 },
            ].map(metric => (
              <Card key={metric.label}>
                <CardContent className="pt-4">
                  <p className="text-xs text-muted-foreground mb-1">{metric.label}</p>
                  <p className={`text-2xl font-mono font-bold ${metric.pos ? "text-green-500" : "text-red-500"}`}>{metric.value}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{metric.pct}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {equityCurve.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base flex items-center gap-2"><TrendingUp className="h-4 w-4" /> Equity Curve</CardTitle></CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart data={equityCurve}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="trade" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" tickFormatter={v => `$${(v / 1000).toFixed(0)}k`} />
                    <Tooltip
                      contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: "6px", fontSize: 12 }}
                      formatter={(v: number) => [`$${v.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, "Portfolio"]}
                      labelFormatter={l => `Trade #${l}`}
                    />
                    <ReferenceLine y={parseFloat(capital)} stroke="hsl(var(--muted-foreground))" strokeDasharray="3 3" />
                    <Line type="monotone" dataKey="equity" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          )}

          {result.trades && result.trades.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">Trade History</CardTitle></CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs text-muted-foreground">
                        <th className="text-left py-2 pr-4">Symbol</th>
                        <th className="text-left py-2 pr-4">Entry</th>
                        <th className="text-left py-2 pr-4">Exit</th>
                        <th className="text-right py-2 pr-4">Entry $</th>
                        <th className="text-right py-2 pr-4">Exit $</th>
                        <th className="text-right py-2 pr-4">Qty</th>
                        <th className="text-right py-2">P&L</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.trades.slice(0, 20).map((t, i) => (
                        <tr key={i} className="border-b border-border/50 hover:bg-muted/30">
                          <td className="py-1.5 pr-4 font-mono font-medium">{t.symbol}</td>
                          <td className="py-1.5 pr-4 text-muted-foreground text-xs">{t.entryDate?.slice(0, 10)}</td>
                          <td className="py-1.5 pr-4 text-muted-foreground text-xs">{t.exitDate?.slice(0, 10)}</td>
                          <td className="py-1.5 pr-4 text-right font-mono">${t.entryPrice.toFixed(2)}</td>
                          <td className="py-1.5 pr-4 text-right font-mono">${t.exitPrice.toFixed(2)}</td>
                          <td className="py-1.5 pr-4 text-right font-mono">{t.quantity}</td>
                          <td className={`py-1.5 text-right font-mono font-medium ${t.pnl >= 0 ? "text-green-500" : "text-red-500"}`}>
                            {t.pnl >= 0 ? "+" : ""}${t.pnl.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
