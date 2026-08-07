import { useParams } from "wouter";
import { useGetMarketData, getGetMarketDataQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { TrendingUp, TrendingDown, Minus } from "lucide-react";

function IndicatorRow({ label, value, format = "number", highlight }: { label: string; value: number | null | undefined; format?: "number" | "pct"; highlight?: "high" | "low" | "neutral" }) {
  if (value === null || value === undefined) return null;
  const display = format === "pct" ? `${value.toFixed(2)}%` : value.toFixed(4);
  const colorClass = highlight === "high" ? "text-green-400" : highlight === "low" ? "text-red-400" : "text-foreground";
  return (
    <div className="flex items-center justify-between py-2 border-b border-border/50 last:border-0">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className={`font-mono text-sm font-medium ${colorClass}`}>{display}</span>
    </div>
  );
}

const signalConfig = {
  buy: { label: "BUY SIGNAL", class: "bg-green-500/15 text-green-400 border-green-500/30", icon: TrendingUp },
  sell: { label: "SELL SIGNAL", class: "bg-red-500/15 text-red-400 border-red-500/30", icon: TrendingDown },
  hold: { label: "HOLD", class: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30", icon: Minus },
};

export default function Market() {
  const params = useParams<{ symbol: string }>();
  const symbol = (params.symbol ?? "AAPL").toUpperCase();

  const { data, isLoading, isError } = useGetMarketData(
    symbol,
    { query: { queryKey: getGetMarketDataQueryKey(symbol), refetchInterval: 5000, enabled: !!symbol } }
  );

  if (isError) {
    return (
      <div className="h-64 flex items-center justify-center text-muted-foreground">
        Failed to load market data for {symbol}
      </div>
    );
  }

  const sig = data?.signal ? signalConfig[data.signal as keyof typeof signalConfig] ?? signalConfig.hold : null;
  const SigIcon = sig?.icon ?? Minus;
  const isPositive = (data?.change ?? 0) >= 0;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-3xl font-bold font-mono tracking-tight">{symbol}</h1>
          {isLoading ? <Skeleton className="h-5 w-32 mt-1" /> : (
            <div className={`flex items-center gap-2 mt-1 ${isPositive ? "text-green-500" : "text-red-500"}`}>
              {isPositive ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
              <span className="font-mono text-sm font-medium">
                {isPositive ? "+" : ""}{data?.change.toFixed(2)} ({isPositive ? "+" : ""}{data?.changePct.toFixed(2)}%)
              </span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-4">
          {isLoading ? <Skeleton className="h-10 w-32" /> : (
            <div className="text-right">
              <div className="text-3xl font-mono font-bold">${data?.price.toFixed(2)}</div>
              <div className="text-xs text-muted-foreground">Last price</div>
            </div>
          )}
          {sig && (
            <Badge className={`text-sm border font-medium px-3 py-1.5 gap-1.5 ${sig.class}`}>
              <SigIcon className="h-4 w-4" />
              {sig.label}
            </Badge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          { label: "Open", value: data?.open, loading: isLoading },
          { label: "High", value: data?.high, loading: isLoading },
          { label: "Low", value: data?.low, loading: isLoading },
          { label: "Volume", value: data?.volume ? `${(data.volume / 1_000_000).toFixed(1)}M` : null, loading: isLoading, raw: true },
        ].map(item => (
          <Card key={item.label}>
            <CardContent className="pt-4">
              <p className="text-xs text-muted-foreground mb-1">{item.label}</p>
              {item.loading ? <Skeleton className="h-6 w-24" /> : (
                <p className="text-lg font-mono font-bold">
                  {item.raw ? item.value : item.value != null ? `$${(item.value as number).toFixed(2)}` : "—"}
                </p>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-base">Momentum Indicators</CardTitle></CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-8 w-full" />)}</div>
            ) : (
              <>
                <IndicatorRow
                  label="RSI (14)"
                  value={data?.indicators?.rsi}
                  highlight={
                    (data?.indicators?.rsi ?? 50) > 70 ? "high" :
                    (data?.indicators?.rsi ?? 50) < 30 ? "low" : "neutral"
                  }
                />
                <IndicatorRow label="MACD" value={data?.indicators?.macd} highlight={(data?.indicators?.macd ?? 0) > 0 ? "high" : "low"} />
                <IndicatorRow label="MACD Signal" value={data?.indicators?.macdSignal} />
                <IndicatorRow label="MACD Histogram" value={data?.indicators?.macdHistogram} highlight={(data?.indicators?.macdHistogram ?? 0) > 0 ? "high" : "low"} />
                <IndicatorRow label="ATR (14)" value={data?.indicators?.atr} />
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Trend Indicators</CardTitle></CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-2">{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className="h-8 w-full" />)}</div>
            ) : (
              <>
                <IndicatorRow label="EMA 20" value={data?.indicators?.ema20} />
                <IndicatorRow label="EMA 50" value={data?.indicators?.ema50} />
                <IndicatorRow label="SMA 200" value={data?.indicators?.sma200} />
                <IndicatorRow label="BB Upper" value={data?.indicators?.bollingerUpper} />
                <IndicatorRow label="BB Middle" value={data?.indicators?.bollingerMiddle} />
                <IndicatorRow label="BB Lower" value={data?.indicators?.bollingerLower} />
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
