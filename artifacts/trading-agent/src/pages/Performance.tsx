import { useState } from "react";
import { useGetPerformance, getGetPerformanceQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from "recharts";
import { TrendingUp, TrendingDown } from "lucide-react";

const PERIODS = ["1d", "1w", "1m", "3m", "1y", "all"] as const;
type Period = typeof PERIODS[number];

export default function Performance() {
  const [period, setPeriod] = useState<Period>("1m");
  const qc = useQueryClient();

  const { data, isLoading } = useGetPerformance(
    { period },
    { query: { queryKey: getGetPerformanceQueryKey({ period }), refetchInterval: 60000 } }
  );

  const chartData = data?.dailyPnl?.map(d => ({
    date: d.date,
    cumulative: d.cumulativePnl,
    daily: d.pnl,
    trades: d.trades,
  })) ?? [];

  const isPositive = (data?.totalReturn ?? 0) >= 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Performance</h1>
        <div className="flex gap-1 bg-card border border-border rounded-lg p-1">
          {PERIODS.map(p => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              className={`px-3 py-1 rounded text-xs font-medium uppercase transition-colors ${
                period === p ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-24 w-full" />)}
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground mb-1">Total Return</p>
                <div className={`flex items-center gap-1.5 ${isPositive ? "text-green-500" : "text-red-500"}`}>
                  {isPositive ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                  <p className="text-xl font-mono font-bold">
                    {isPositive ? "+" : ""}${(data?.totalReturn ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                  </p>
                </div>
                <p className={`text-xs mt-0.5 ${isPositive ? "text-green-500/70" : "text-red-500/70"}`}>
                  {isPositive ? "+" : ""}{(data?.totalReturnPct ?? 0).toFixed(2)}%
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground mb-1">Sharpe Ratio</p>
                <p className={`text-xl font-mono font-bold ${(data?.sharpeRatio ?? 0) >= 1 ? "text-green-500" : (data?.sharpeRatio ?? 0) >= 0 ? "text-yellow-500" : "text-red-500"}`}>
                  {(data?.sharpeRatio ?? 0).toFixed(3)}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">risk-adjusted return</p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground mb-1">Win Rate</p>
                <p className={`text-xl font-mono font-bold ${(data?.winRate ?? 0) >= 0.5 ? "text-green-500" : "text-red-500"}`}>
                  {((data?.winRate ?? 0) * 100).toFixed(1)}%
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">{data?.totalTrades ?? 0} total trades</p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-4">
                <p className="text-xs text-muted-foreground mb-1">Max Drawdown</p>
                <p className="text-xl font-mono font-bold text-red-500">
                  -{((data?.maxDrawdown ?? 0) * 100).toFixed(2)}%
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">peak-to-trough</p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Cumulative P&L</CardTitle>
            </CardHeader>
            <CardContent>
              {chartData.length === 0 ? (
                <div className="h-48 flex items-center justify-center text-muted-foreground text-sm">No data for selected period</div>
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <AreaChart data={chartData}>
                    <defs>
                      <linearGradient id="pnlGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={isPositive ? "#22c55e" : "#ef4444"} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={isPositive ? "#22c55e" : "#ef4444"} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" tickFormatter={v => `$${(v / 1000).toFixed(0)}k`} />
                    <Tooltip
                      contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: "6px", fontSize: 12 }}
                      formatter={(v: number) => [`$${v.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, "Cumulative P&L"]}
                    />
                    <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeDasharray="3 3" />
                    <Area
                      type="monotone"
                      dataKey="cumulative"
                      stroke={isPositive ? "#22c55e" : "#ef4444"}
                      fill="url(#pnlGradient)"
                      strokeWidth={2}
                      dot={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
