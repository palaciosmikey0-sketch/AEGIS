import { useState } from "react";
import {
  useGetWatchlist, useAddToWatchlist, useRemoveFromWatchlist,
  usePlaceOrder, getGetWatchlistQueryKey, getGetOrdersQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "wouter";
import {
  Plus, X, TrendingUp, TrendingDown, Minus, Eye,
  ShoppingCart, ArrowDownLeft, CheckCircle, AlertCircle,
} from "lucide-react";

const signalConfig = {
  buy:  { label: "COMPRA", class: "bg-green-500/15 text-green-400 border-green-500/30", icon: TrendingUp },
  sell: { label: "VENTA",  class: "bg-red-500/15 text-red-400 border-red-500/30",     icon: TrendingDown },
  hold: { label: "ESPERA", class: "bg-yellow-500/15 text-yellow-400 border-yellow-500/30", icon: Minus },
};

interface TradePanel {
  symbol: string;
  price: number;
  side: "buy" | "sell";
}

export default function Watchlist() {
  const qc = useQueryClient();
  const { data: items, isLoading } = useGetWatchlist({
    query: { queryKey: getGetWatchlistQueryKey(), refetchInterval: 10000 },
  });
  const addToWatchlist     = useAddToWatchlist();
  const removeFromWatchlist = useRemoveFromWatchlist();
  const placeOrder          = usePlaceOrder();

  const [symbol, setSymbol]       = useState("");
  const [panel, setPanel]         = useState<TradePanel | null>(null);
  const [qty, setQty]             = useState("10");
  const [toast, setToast]         = useState<{ ok: boolean; msg: string } | null>(null);

  function showToast(ok: boolean, msg: string) {
    setToast({ ok, msg });
    setTimeout(() => setToast(null), 4000);
  }

  function handleAdd() {
    const sym = symbol.trim().toUpperCase();
    if (!sym) return;
    addToWatchlist.mutate(
      { data: { symbol: sym } },
      { onSuccess: () => { qc.invalidateQueries({ queryKey: getGetWatchlistQueryKey() }); setSymbol(""); } },
    );
  }

  function handleRemove(sym: string) {
    removeFromWatchlist.mutate(
      { symbol: sym },
      { onSuccess: () => qc.invalidateQueries({ queryKey: getGetWatchlistQueryKey() }) },
    );
  }

  function openPanel(symbol: string, price: number, side: "buy" | "sell") {
    setPanel({ symbol, price, side });
    setQty("10");
  }

  function handleTrade() {
    if (!panel) return;
    const q = parseInt(qty, 10);
    if (!q || q <= 0) return;
    placeOrder.mutate(
      { data: { symbol: panel.symbol, side: panel.side, quantity: q, orderType: "market" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetOrdersQueryKey() });
          showToast(true, `✅ ${panel.side === "buy" ? "Compra" : "Venta"} de ${q} ${panel.symbol} ejecutada @ $${panel.price.toFixed(2)}`);
          setPanel(null);
        },
        onError: () => showToast(false, "Error al ejecutar la orden"),
      },
    );
  }

  const cost = panel ? parseFloat(qty || "0") * panel.price : 0;

  return (
    <div className="space-y-6">
      {/* Toast notification */}
      {toast && (
        <div className={`fixed top-4 right-4 z-50 flex items-center gap-3 px-4 py-3 rounded-lg border shadow-lg text-sm font-medium transition-all
          ${toast.ok ? "bg-green-950 border-green-500/40 text-green-300" : "bg-red-950 border-red-500/40 text-red-300"}`}>
          {toast.ok ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          {toast.msg}
        </div>
      )}

      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Watchlist</h1>
        <div className="flex gap-2">
          <Input
            value={symbol}
            onChange={e => setSymbol(e.target.value)}
            onKeyDown={e => e.key === "Enter" && handleAdd()}
            placeholder="Añadir símbolo..."
            className="w-40 font-mono uppercase text-sm"
          />
          <Button size="sm" onClick={handleAdd} disabled={!symbol.trim() || addToWatchlist.isPending} className="gap-1.5">
            <Plus className="h-4 w-4" /> Añadir
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="pt-0">
          {isLoading ? (
            <div className="space-y-3 pt-6">
              {[0, 1, 2, 3, 4, 5].map(i => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
          ) : !items || items.length === 0 ? (
            <div className="h-48 flex flex-col items-center justify-center gap-3 text-muted-foreground">
              <Eye className="h-8 w-8" />
              <p className="text-sm">No hay símbolos. Añade uno arriba.</p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {items.map(item => {
                const sig = signalConfig[item.signal as keyof typeof signalConfig] ?? signalConfig.hold;
                const SigIcon = sig.icon;
                const isActive = panel?.symbol === item.symbol;
                return (
                  <div key={item.symbol} className="group">
                    {/* Main row */}
                    <div className="flex items-center gap-3 py-3">
                      <div className="w-16 shrink-0">
                        <Link href={`/market/${item.symbol}`}>
                          <span className="font-mono font-bold text-base hover:text-primary cursor-pointer transition-colors">
                            {item.symbol}
                          </span>
                        </Link>
                      </div>

                      <div className="flex-1 text-right">
                        <div className="font-mono font-bold text-base">${(item.currentPrice ?? 0).toFixed(2)}</div>
                      </div>

                      <div className={`w-24 text-right ${(item.changePct ?? 0) >= 0 ? "text-green-500" : "text-red-500"}`}>
                        <div className="font-mono text-sm font-medium">
                          {(item.changePct ?? 0) >= 0 ? "+" : ""}{(item.changePct ?? 0).toFixed(2)}%
                        </div>
                      </div>

                      <div className="w-22 flex justify-center">
                        <Badge className={`text-xs border font-medium gap-1 ${sig.class}`}>
                          <SigIcon className="h-3 w-3" /> {sig.label}
                        </Badge>
                      </div>

                      {/* Trade buttons — always visible */}
                      <div className="flex gap-1.5">
                        <Button
                          size="sm"
                          className="h-8 px-3 bg-green-600 hover:bg-green-500 text-white text-xs font-bold gap-1"
                          onClick={() => openPanel(item.symbol, item.currentPrice ?? 0, "buy")}
                        >
                          <ShoppingCart className="h-3 w-3" /> COMPRAR
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          className="h-8 px-3 text-xs font-bold gap-1"
                          onClick={() => openPanel(item.symbol, item.currentPrice ?? 0, "sell")}
                        >
                          <ArrowDownLeft className="h-3 w-3" /> VENDER
                        </Button>
                      </div>

                      <Button
                        size="sm" variant="ghost"
                        className="h-7 w-7 p-0 opacity-0 group-hover:opacity-60 hover:opacity-100 text-muted-foreground hover:text-red-400 transition-all"
                        onClick={() => handleRemove(item.symbol)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>

                    {/* Inline trade panel */}
                    {isActive && panel && (
                      <div className={`mb-3 rounded-lg border p-4 ${panel.side === "buy"
                        ? "bg-green-950/40 border-green-500/30"
                        : "bg-red-950/40 border-red-500/30"}`}>
                        <div className="flex items-center justify-between mb-3">
                          <span className={`font-bold text-base ${panel.side === "buy" ? "text-green-400" : "text-red-400"}`}>
                            {panel.side === "buy" ? "🟢 COMPRAR" : "🔴 VENDER"} {panel.symbol}
                          </span>
                          <span className="font-mono text-sm text-muted-foreground">Precio: ${panel.price.toFixed(2)}</span>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="flex-1">
                            <label className="text-xs text-muted-foreground mb-1 block">Cantidad de acciones</label>
                            <Input
                              type="number"
                              min="1"
                              value={qty}
                              onChange={e => setQty(e.target.value)}
                              className="font-mono text-lg h-11"
                              autoFocus
                              onKeyDown={e => e.key === "Enter" && handleTrade()}
                            />
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-xs text-muted-foreground mb-1">Total estimado</div>
                            <div className="font-mono font-bold text-lg">${cost.toLocaleString("es", { minimumFractionDigits: 2 })}</div>
                          </div>
                        </div>

                        {/* Quick qty buttons */}
                        <div className="flex gap-2 mt-2">
                          {["1", "5", "10", "25", "50", "100"].map(q => (
                            <button key={q} onClick={() => setQty(q)}
                              className={`px-2 py-1 rounded text-xs font-mono border transition-colors
                                ${qty === q ? "bg-primary text-primary-foreground border-primary" : "border-border hover:border-primary text-muted-foreground"}`}>
                              {q}
                            </button>
                          ))}
                        </div>

                        <div className="flex gap-2 mt-3">
                          <Button
                            className={`flex-1 font-bold text-sm ${panel.side === "buy"
                              ? "bg-green-600 hover:bg-green-500 text-white"
                              : "bg-red-600 hover:bg-red-500 text-white"}`}
                            onClick={handleTrade}
                            disabled={placeOrder.isPending || !qty || parseInt(qty) <= 0}
                          >
                            {placeOrder.isPending ? "Enviando..." : `Confirmar ${panel.side === "buy" ? "Compra" : "Venta"}`}
                          </Button>
                          <Button variant="ghost" onClick={() => setPanel(null)} className="px-4">
                            Cancelar
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
