import { useState } from "react";
import { useGetPositions, usePlaceOrder, getGetOrdersQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ShoppingCart, ArrowDownLeft, ArrowUpRight, X, CheckCircle, AlertCircle, TrendingUp, TrendingDown } from "lucide-react";

interface ClosePanel { symbol: string; price: number; maxQty: number; direction: "long" | "short" }
interface AddPanel   { symbol: string; price: number; direction: "long" | "short" }

export default function Positions() {
  const qc = useQueryClient();
  const { data: positions, isLoading, refetch } = useGetPositions({
    query: { queryKey: ["positions"], refetchInterval: 10_000 },
  });
  const placeOrder = usePlaceOrder();

  const [closePanel, setClosePanel] = useState<ClosePanel | null>(null);
  const [addPanel,   setAddPanel]   = useState<AddPanel | null>(null);
  const [qty, setQty]               = useState("10");
  const [toast, setToast]           = useState<{ ok: boolean; msg: string } | null>(null);

  function showToast(ok: boolean, msg: string) {
    setToast({ ok, msg });
    setTimeout(() => setToast(null), 4000);
  }

  /** To CLOSE a position: long → sell, short → buy */
  function handleClose() {
    if (!closePanel) return;
    const q = Math.min(parseInt(qty, 10) || 0, closePanel.maxQty);
    if (q <= 0) return;
    const closingSide = closePanel.direction === "long" ? "sell" : "buy";
    placeOrder.mutate(
      { data: { symbol: closePanel.symbol, side: closingSide, quantity: q, orderType: "market" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetOrdersQueryKey() });
          refetch();
          const verb = closingSide === "sell" ? "Vendidas" : "Compradas";
          showToast(true, `✅ ${verb} ${q} acciones de ${closePanel.symbol} — posición cerrada`);
          setClosePanel(null);
        },
        onError: () => showToast(false, "Error al cerrar posición"),
      },
    );
  }

  /** To ADD to a position: long → buy more, short → sell more */
  function handleAdd() {
    if (!addPanel) return;
    const q = parseInt(qty, 10) || 0;
    if (q <= 0) return;
    const addSide = addPanel.direction === "long" ? "buy" : "sell";
    placeOrder.mutate(
      { data: { symbol: addPanel.symbol, side: addSide, quantity: q, orderType: "market" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetOrdersQueryKey() });
          refetch();
          showToast(true, `✅ ${q} ${addPanel.symbol} añadidas a posición ${addPanel.direction === "long" ? "LARGO" : "CORTO"}`);
          setAddPanel(null);
        },
        onError: () => showToast(false, "Error al ampliar posición"),
      },
    );
  }

  // Separate longs and shorts
  const longs  = (positions ?? []).filter(p => p.quantity > 0);
  const shorts = (positions ?? []).filter(p => p.quantity < 0);

  const renderTable = (rows: typeof positions, direction: "long" | "short") => {
    if (!rows || rows.length === 0) return null;
    const isLong  = direction === "long";
    const absQty  = (q: number) => Math.abs(q);
    const closeLabel  = isLong ? "Cerrar (vender)" : "Cerrar (comprar)";
    const addLabel    = isLong ? "+ Comprar más" : "− Vender más";
    const headerColor = isLong ? "text-green-400" : "text-red-400";
    const sectionTitle = isLong
      ? <><TrendingUp className="h-4 w-4 text-green-400" /> Posiciones LARGO — cierras vendiendo</>
      : <><TrendingDown className="h-4 w-4 text-red-400" /> Posiciones CORTO — cierras comprando</>;

    return (
      <div className="space-y-2">
        <div className={`flex items-center gap-2 text-sm font-semibold px-1 ${headerColor}`}>
          {sectionTitle}
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Símbolo</TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead className="text-right">Acciones</TableHead>
              <TableHead className="text-right">Precio promedio</TableHead>
              <TableHead className="text-right">Precio actual</TableHead>
              <TableHead className="text-right">Valor de mercado</TableHead>
              <TableHead className="text-right">Ganancia / Pérdida</TableHead>
              <TableHead className="text-right">Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((pos) => {
              const isClosing = closePanel?.symbol === pos.symbol && closePanel?.direction === direction;
              const isAdding  = addPanel?.symbol === pos.symbol && addPanel?.direction === direction;
              const qty_abs   = absQty(pos.quantity);

              return (
                <>
                  <TableRow key={pos.id} className={isClosing || isAdding ? "bg-muted/20" : ""}>
                    <TableCell>
                      <span className="font-mono font-bold text-base">{pos.symbol}</span>
                    </TableCell>
                    <TableCell>
                      {isLong
                        ? <Badge className="bg-green-900/60 text-green-300 border-green-500/30 text-xs font-bold">▲ LARGO</Badge>
                        : <Badge className="bg-red-900/60 text-red-300 border-red-500/30 text-xs font-bold">▼ CORTO</Badge>
                      }
                    </TableCell>
                    <TableCell className="text-right font-mono font-medium">
                      {isLong ? "+" : "−"}{qty_abs}
                    </TableCell>
                    <TableCell className="text-right font-mono text-muted-foreground">${pos.avgCost.toFixed(2)}</TableCell>
                    <TableCell className="text-right font-mono">${pos.currentPrice.toFixed(2)}</TableCell>
                    <TableCell className="text-right font-mono">${Math.abs(pos.marketValue).toLocaleString("es", { minimumFractionDigits: 2 })}</TableCell>
                    <TableCell className={`text-right font-mono font-bold ${pos.unrealizedPnl >= 0 ? "text-green-400" : "text-red-400"}`}>
                      <div>{pos.unrealizedPnl >= 0 ? "+" : ""}${pos.unrealizedPnl.toFixed(2)}</div>
                      <div className="text-xs font-normal opacity-80">
                        {pos.unrealizedPnlPct >= 0 ? "+" : ""}{pos.unrealizedPnlPct.toFixed(2)}%
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex gap-1.5 justify-end">
                        {/* Add to position */}
                        <Button
                          size="sm"
                          className={`h-7 px-2 text-white text-xs font-bold gap-1 ${isLong ? "bg-green-600 hover:bg-green-500" : "bg-red-700 hover:bg-red-600"}`}
                          onClick={() => { setAddPanel({ symbol: pos.symbol, price: pos.currentPrice, direction }); setClosePanel(null); setQty("10"); }}
                        >
                          {isLong
                            ? <><ShoppingCart className="h-3 w-3" /> + Comprar</>
                            : <><ArrowDownLeft className="h-3 w-3" /> − Vender</>
                          }
                        </Button>
                        {/* Close position */}
                        <Button
                          size="sm"
                          className={`h-7 px-2 text-white text-xs font-bold gap-1 ${isLong ? "bg-orange-700 hover:bg-orange-600" : "bg-blue-700 hover:bg-blue-600"}`}
                          onClick={() => { setClosePanel({ symbol: pos.symbol, price: pos.currentPrice, maxQty: qty_abs, direction }); setAddPanel(null); setQty(String(qty_abs)); }}
                        >
                          {isLong
                            ? <><ArrowDownLeft className="h-3 w-3" /> Cerrar</>
                            : <><ArrowUpRight className="h-3 w-3" /> Cerrar</>
                          }
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>

                  {/* Close panel */}
                  {isClosing && closePanel && (
                    <TableRow key={`${pos.id}-close`}>
                      <TableCell colSpan={8} className="p-0">
                        <div className={`border-t border-b px-4 py-4 ${isLong ? "bg-orange-950/30 border-orange-500/20" : "bg-blue-950/30 border-blue-500/20"}`}>
                          <div className="flex items-center gap-4 flex-wrap">
                            <div className={`font-bold text-sm ${isLong ? "text-orange-400" : "text-blue-400"}`}>
                              {isLong ? "🔴 CERRAR LARGO" : "🟢 CERRAR CORTO"} — {pos.symbol}
                            </div>
                            <div className="text-muted-foreground text-xs">
                              {isLong ? "Vendiendo" : "Comprando"} {qty_abs} acciones · Precio: ${closePanel.price.toFixed(2)}
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-muted-foreground">Cantidad:</span>
                              <Input type="number" min="1" max={qty_abs} value={qty}
                                onChange={e => setQty(e.target.value)}
                                className="w-24 h-8 font-mono text-sm" autoFocus />
                            </div>
                            <div className="flex gap-1">
                              {["1", String(Math.floor(qty_abs / 4)), String(Math.floor(qty_abs / 2)), String(qty_abs)].map((q, i) =>
                                <button key={i} onClick={() => setQty(q)}
                                  className={`px-2 py-0.5 rounded text-xs font-mono border transition-colors
                                    ${qty === q
                                      ? isLong ? "bg-orange-600 text-white border-orange-600" : "bg-blue-600 text-white border-blue-600"
                                      : "border-border hover:border-muted-foreground text-muted-foreground"}`}>
                                  {i === 3 ? "Todo" : q}
                                </button>
                              )}
                            </div>
                            <div className="font-mono text-sm text-muted-foreground">
                              Valor: <span className="text-white font-bold">${(parseInt(qty || "0") * closePanel.price).toFixed(2)}</span>
                            </div>
                            <div className="flex gap-2 ml-auto">
                              <Button size="sm" onClick={handleClose} disabled={placeOrder.isPending}
                                className={`font-bold text-white ${isLong ? "bg-orange-700 hover:bg-orange-600" : "bg-blue-700 hover:bg-blue-600"}`}>
                                {placeOrder.isPending ? "Enviando..." : isLong ? "Confirmar Venta" : "Confirmar Compra"}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setClosePanel(null)}>
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}

                  {/* Add panel */}
                  {isAdding && addPanel && (
                    <TableRow key={`${pos.id}-add`}>
                      <TableCell colSpan={8} className="p-0">
                        <div className={`border-t border-b px-4 py-4 ${isLong ? "bg-green-950/30 border-green-500/20" : "bg-red-950/30 border-red-500/20"}`}>
                          <div className="flex items-center gap-4 flex-wrap">
                            <div className={`font-bold text-sm ${isLong ? "text-green-400" : "text-red-400"}`}>
                              {isLong ? "🟢 COMPRAR MÁS" : "🔴 VENDER MÁS"} — {pos.symbol}
                            </div>
                            <div className="text-muted-foreground text-xs">
                              Precio actual: ${addPanel.price.toFixed(2)} · Ampliar posición {isLong ? "LARGO" : "CORTO"}
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-muted-foreground">Cantidad:</span>
                              <Input type="number" min="1" value={qty}
                                onChange={e => setQty(e.target.value)}
                                className="w-24 h-8 font-mono text-sm" autoFocus />
                            </div>
                            <div className="flex gap-1">
                              {["1", "5", "10", "25", "50"].map(q =>
                                <button key={q} onClick={() => setQty(q)}
                                  className={`px-2 py-0.5 rounded text-xs font-mono border transition-colors
                                    ${qty === q
                                      ? isLong ? "bg-green-600 text-white border-green-600" : "bg-red-600 text-white border-red-600"
                                      : "border-border hover:border-muted-foreground text-muted-foreground"}`}>
                                  {q}
                                </button>
                              )}
                            </div>
                            <div className="font-mono text-sm text-muted-foreground">
                              Total: <span className="text-white font-bold">${(parseInt(qty || "0") * addPanel.price).toFixed(2)}</span>
                            </div>
                            <div className="flex gap-2 ml-auto">
                              <Button size="sm" onClick={handleAdd} disabled={placeOrder.isPending}
                                className={`font-bold text-white ${isLong ? "bg-green-600 hover:bg-green-500" : "bg-red-700 hover:bg-red-600"}`}>
                                {placeOrder.isPending ? "Enviando..." : isLong ? "Confirmar Compra" : "Confirmar Venta"}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setAddPanel(null)}>
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </>
              );
            })}
          </TableBody>
        </Table>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 flex items-center gap-3 px-4 py-3 rounded-lg border shadow-lg text-sm font-medium
          ${toast.ok ? "bg-green-950 border-green-500/40 text-green-300" : "bg-red-950 border-red-500/40 text-red-300"}`}>
          {toast.ok ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          {toast.msg}
        </div>
      )}

      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Mis Posiciones</h1>
        <div className="flex items-center gap-2">
          {longs.length  > 0 && <Badge className="bg-green-900/60 text-green-300 border-green-500/30">▲ {longs.length} LARGO</Badge>}
          {shorts.length > 0 && <Badge className="bg-red-900/60 text-red-300 border-red-500/30">▼ {shorts.length} CORTO</Badge>}
          {(positions?.length ?? 0) === 0 && <Badge variant="outline" className="font-mono">Sin posiciones</Badge>}
        </div>
      </div>

      {/* Legend */}
      <div className="flex gap-4 text-xs text-muted-foreground bg-muted/10 border border-border/40 rounded-lg px-4 py-3">
        <div className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-green-700 inline-block"/><strong className="text-green-400">LARGO</strong> = compraste acciones. Para cerrar: <span className="text-orange-400 font-semibold">Cerrar (vende)</span></div>
        <div className="mx-2 text-border">|</div>
        <div className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-red-800 inline-block"/><strong className="text-red-400">CORTO</strong> = vendiste en corto. Para cerrar: <span className="text-blue-400 font-semibold">Cerrar (compra)</span></div>
      </div>

      <Card>
        <CardContent className="pt-4">
          {isLoading ? (
            <div className="space-y-2">
              {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : !positions || positions.length === 0 ? (
            <div className="h-32 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <p className="text-sm">No tienes posiciones abiertas.</p>
              <p className="text-xs">Ve a la Watchlist para comprar acciones.</p>
            </div>
          ) : (
            <div className="space-y-6">
              {renderTable(longs,  "long")}
              {renderTable(shorts, "short")}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
