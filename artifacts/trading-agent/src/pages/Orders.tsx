import { useState } from "react";
import { useGetOrders, usePlaceOrder, getGetOrdersQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ShoppingCart, ArrowDownLeft, CheckCircle, AlertCircle, Clock } from "lucide-react";
import { format } from "date-fns";

const POPULAR = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "SPY", "QQQ"];

export default function Orders() {
  const qc = useQueryClient();
  const { data: orders, isLoading } = useGetOrders({}, {
    query: { queryKey: getGetOrdersQueryKey(), refetchInterval: 8000 },
  });
  const placeOrder = usePlaceOrder();

  const [side, setSide]     = useState<"buy" | "sell">("buy");
  const [symbol, setSymbol] = useState("AAPL");
  const [qty, setQty]       = useState("10");
  const [toast, setToast]   = useState<{ ok: boolean; msg: string } | null>(null);

  function showToast(ok: boolean, msg: string) {
    setToast({ ok, msg });
    setTimeout(() => setToast(null), 5000);
  }

  function handleSubmit() {
    const q = parseInt(qty, 10);
    const sym = symbol.trim().toUpperCase();
    if (!sym || !q || q <= 0) return;
    placeOrder.mutate(
      { data: { symbol: sym, side, quantity: q, orderType: "market" } },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetOrdersQueryKey() });
          showToast(true, `✅ Orden ${side === "buy" ? "de compra" : "de venta"} de ${q} ${sym} ejecutada al mercado`);
          setQty("10");
        },
        onError: () => showToast(false, "❌ Error al enviar la orden. Intenta de nuevo."),
      },
    );
  }

  const isBuy = side === "buy";

  return (
    <div className="space-y-6">
      {toast && (
        <div className={`fixed top-4 right-4 z-50 flex items-center gap-3 px-4 py-3 rounded-lg border shadow-lg text-sm font-medium
          ${toast.ok ? "bg-green-950 border-green-500/40 text-green-300" : "bg-red-950 border-red-500/40 text-red-300"}`}>
          {toast.ok ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          {toast.msg}
        </div>
      )}

      <h1 className="text-2xl font-bold tracking-tight">Órdenes</h1>

      {/* ── Nueva Orden (prominent) ─────────────────────────────────────── */}
      <Card className={`border-2 transition-colors ${isBuy ? "border-green-500/40" : "border-red-500/40"}`}>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            {isBuy
              ? <ShoppingCart className="h-5 w-5 text-green-400" />
              : <ArrowDownLeft className="h-5 w-5 text-red-400" />}
            Enviar Orden Manual al Mercado
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Buy / Sell toggle */}
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setSide("buy")}
              className={`py-3 rounded-lg font-bold text-sm transition-all border-2 ${isBuy
                ? "bg-green-600 border-green-500 text-white shadow-lg shadow-green-900/40"
                : "bg-transparent border-border text-muted-foreground hover:border-green-500/50"}`}
            >
              🟢 COMPRAR
            </button>
            <button
              onClick={() => setSide("sell")}
              className={`py-3 rounded-lg font-bold text-sm transition-all border-2 ${!isBuy
                ? "bg-red-600 border-red-500 text-white shadow-lg shadow-red-900/40"
                : "bg-transparent border-border text-muted-foreground hover:border-red-500/50"}`}
            >
              🔴 VENDER
            </button>
          </div>

          {/* Symbol */}
          <div>
            <label className="text-xs text-muted-foreground block mb-1.5">Símbolo (ticker)</label>
            <Input
              value={symbol}
              onChange={e => setSymbol(e.target.value.toUpperCase())}
              placeholder="Ej: AAPL, TSLA, NVDA..."
              className="font-mono text-lg h-12 uppercase tracking-widest"
              onKeyDown={e => e.key === "Enter" && handleSubmit()}
            />
            <div className="flex flex-wrap gap-1.5 mt-2">
              {POPULAR.map(s => (
                <button key={s} onClick={() => setSymbol(s)}
                  className={`px-2.5 py-1 rounded text-xs font-mono font-medium border transition-colors
                    ${symbol === s
                      ? isBuy ? "bg-green-600 text-white border-green-600" : "bg-red-600 text-white border-red-600"
                      : "border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground"}`}>
                  {s}
                </button>
              ))}
            </div>
          </div>

          {/* Quantity */}
          <div>
            <label className="text-xs text-muted-foreground block mb-1.5">Cantidad de acciones</label>
            <Input
              type="number"
              min="1"
              value={qty}
              onChange={e => setQty(e.target.value)}
              className="font-mono text-2xl h-14 text-center font-bold"
              onKeyDown={e => e.key === "Enter" && handleSubmit()}
            />
            <div className="flex gap-2 mt-2">
              {["1", "5", "10", "25", "50", "100"].map(q => (
                <button key={q} onClick={() => setQty(q)}
                  className={`flex-1 py-1.5 rounded text-xs font-mono font-medium border transition-colors
                    ${qty === q
                      ? isBuy ? "bg-green-600 text-white border-green-600" : "bg-red-600 text-white border-red-600"
                      : "border-border text-muted-foreground hover:border-primary"}`}>
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Submit */}
          <Button
            className={`w-full h-13 text-base font-bold py-4 transition-all ${isBuy
              ? "bg-green-600 hover:bg-green-500 text-white"
              : "bg-red-600 hover:bg-red-500 text-white"}`}
            onClick={handleSubmit}
            disabled={placeOrder.isPending || !symbol.trim() || !qty || parseInt(qty) <= 0}
          >
            {placeOrder.isPending
              ? "Enviando orden..."
              : `${isBuy ? "COMPRAR" : "VENDER"} ${qty || "?"} ${symbol || "?"} al mercado`}
          </Button>

          <p className="text-xs text-center text-muted-foreground">
            Tipo: Mercado · Cuenta: DUR162749 Paper · Ejecución inmediata
          </p>
        </CardContent>
      </Card>

      {/* ── Historial de Órdenes ─────────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-muted-foreground" />
            Historial de Órdenes
            {orders && <Badge variant="secondary" className="ml-auto font-mono">{orders.length} órdenes</Badge>}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2">
              {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-10 w-full" />)}
            </div>
          ) : !orders || orders.length === 0 ? (
            <div className="h-32 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <p className="text-sm">No hay órdenes todavía.</p>
              <p className="text-xs">Usa el formulario de arriba para enviar tu primera orden.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Hora</TableHead>
                  <TableHead>Símbolo</TableHead>
                  <TableHead>Operación</TableHead>
                  <TableHead className="text-right">Cantidad</TableHead>
                  <TableHead className="text-right">Precio</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Origen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.map((order) => {
                  const price = order.filledPrice ?? order.limitPrice ?? 0;
                  const total = price * (order.filledQuantity ?? order.quantity ?? 0);
                  return (
                    <TableRow key={order.id}>
                      <TableCell className="text-muted-foreground text-xs">
                        {format(new Date(order.timestamp), "dd/MM HH:mm:ss")}
                      </TableCell>
                      <TableCell className="font-mono font-bold">{order.symbol}</TableCell>
                      <TableCell>
                        <Badge className={order.side === "buy"
                          ? "bg-green-500/15 text-green-400 border border-green-500/30"
                          : "bg-red-500/15 text-red-400 border border-red-500/30"}>
                          {order.side === "buy" ? "COMPRA" : "VENTA"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono">{order.filledQuantity ?? order.quantity}</TableCell>
                      <TableCell className="text-right font-mono">
                        {price ? `$${price.toFixed(2)}` : "MKT"}
                      </TableCell>
                      <TableCell className="text-right font-mono font-medium">
                        {total ? `$${total.toLocaleString("es", { minimumFractionDigits: 2 })}` : "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={
                          order.status === "filled"  ? "border-green-500/50 text-green-400" :
                          order.status === "pending" ? "border-yellow-500/50 text-yellow-400" :
                          "border-gray-500/50 text-gray-400"}>
                          {order.status === "filled" ? "Ejecutada" : order.status === "pending" ? "Pendiente" : order.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {order.agentGenerated ? "🤖 IA" : "👤 Manual"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
