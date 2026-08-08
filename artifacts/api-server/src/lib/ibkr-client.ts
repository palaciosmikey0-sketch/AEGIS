/**
 * IBKR Client Portal Gateway API client
 *
 * The IBKR Client Portal Gateway must run locally (default: https://localhost:5000).
 * It uses a self-signed certificate, so TLS verification is disabled for localhost calls.
 * All calls go through the user-configured gatewayUrl stored in ibkrConfig.
 *
 * Docs: https://www.interactivebrokers.com/api/doc.html
 */

import https from "https";
import { logger } from "./logger";

// Custom HTTPS agent that skips cert validation for the local gateway
const localAgent = new https.Agent({ rejectUnauthorized: false });

export interface IBKRAccount {
  id: string;
  type: string;
  currency: string;
  tradingPermissions: string[];
}

export interface IBKRPosition {
  conid: number;
  contractDesc: string;
  position: number;
  mktPrice: number;
  mktValue: number;
  avgCost: number;
  unrealizedPnl: number;
  realizedPnl: number;
  currency: string;
  assetClass: string;
  ticker: string;
}

export interface IBKROrder {
  orderId: number;
  conid: number;
  ticker: string;
  side: "BUY" | "SELL";
  orderType: string;
  status: string;
  filledQuantity: number;
  remainingQuantity: number;
  price?: number;
  avgPrice?: number;
  lastExecutionTime?: string;
}

export interface IBKRMarketData {
  conid: number;
  symbol: string;
  lastPrice: number;
  bidPrice: number;
  askPrice: number;
  volume: number;
  change: number;
  changePct: number;
}

export interface IBKRHistoricalBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface IBKROrderRequest {
  conid: number;
  orderType: "MKT" | "LMT" | "STP" | "STP LMT";
  side: "BUY" | "SELL";
  quantity: number;
  price?: number;        // for limit orders
  auxPrice?: number;     // for stop orders
  tif: "DAY" | "GTC";   // time in force
  referrer?: string;
}

export class IBKRClient {
  private baseUrl: string;
  private accountId: string;

  constructor(gatewayUrl: string, accountId: string) {
    // Normalize: strip trailing slash
    this.baseUrl = gatewayUrl.replace(/\/$/, "") + "/v1/api";
    this.accountId = accountId;
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST" | "DELETE" = "GET",
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const isLocal = url.includes("localhost") || url.includes("127.0.0.1");

    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json", "User-Agent": "AEGIS-TradingAgent/1.0" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12_000),
      // @ts-expect-error node-fetch agent option
      agent: isLocal ? localAgent : undefined,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`IBKR API ${method} ${path} → ${res.status}: ${text}`);
    }

    return res.json() as Promise<T>;
  }

  /** Check if the gateway session is authenticated */
  async checkAuthStatus(): Promise<{ authenticated: boolean; competing: boolean; message?: string }> {
    try {
      const data = await this.request<{ authenticated: boolean; competing: boolean; message?: string }>(
        "/iserver/auth/status",
        "POST",
      );
      return data;
    } catch (err) {
      logger.warn({ err }, "IBKR auth status check failed");
      return { authenticated: false, competing: false, message: String(err) };
    }
  }

  /** Reauthenticate the session */
  async reauthenticate(): Promise<boolean> {
    try {
      await this.request("/iserver/reauthenticate", "POST");
      return true;
    } catch {
      return false;
    }
  }

  /** Get all accounts associated with the session */
  async getAccounts(): Promise<string[]> {
    const data = await this.request<string[]>("/iserver/accounts");
    return data;
  }

  /** Get portfolio summary for an account */
  async getAccountSummary(): Promise<Record<string, { amount: number; currency: string }>> {
    const acct = this.accountId || (await this.getAccounts())[0];
    const data = await this.request<Record<string, { amount: number; currency: string }>>(
      `/portfolio/${acct}/summary`,
    );
    return data;
  }

  /** Get all open positions */
  async getPositions(): Promise<IBKRPosition[]> {
    const acct = this.accountId || (await this.getAccounts())[0];
    // Page 0 returns up to 30 positions; for more pages increment the last number
    const data = await this.request<IBKRPosition[]>(`/portfolio/${acct}/positions/0`);
    return data ?? [];
  }

  /** Get open/recent orders */
  async getOrders(): Promise<IBKROrder[]> {
    const data = await this.request<{ orders: IBKROrder[] }>("/iserver/account/orders");
    return data?.orders ?? [];
  }

  /**
   * Search for a contract by ticker symbol.
   * Returns the conid (contract ID) needed for trading.
   */
  async searchContract(symbol: string): Promise<{ conid: number; description: string } | null> {
    try {
      const data = await this.request<Array<{ conid: number; description: string; companyName: string }>>(
        `/iserver/secdef/search?symbol=${encodeURIComponent(symbol)}`,
      );
      if (!data || data.length === 0) return null;
      return { conid: data[0].conid, description: data[0].companyName ?? data[0].description };
    } catch {
      return null;
    }
  }

  /**
   * Get real-time market data snapshot for a list of contract IDs.
   * Fields: 31=lastPrice, 84=bid, 86=ask, 7295=volume, 7296=change
   */
  async getMarketDataSnapshot(conids: number[]): Promise<IBKRMarketData[]> {
    const fields = "31,55,84,86,7295,7296,7291";
    const data = await this.request<Array<Record<string, string | number>>>(
      `/iserver/marketdata/snapshot?conids=${conids.join(",")}&fields=${fields}`,
    );
    return (data ?? []).map(d => ({
      conid: Number(d.conid),
      symbol: String(d["55"] ?? ""),
      lastPrice: parseFloat(String(d["31"] ?? "0").replace("C", "").replace("H", "")) || 0,
      bidPrice: parseFloat(String(d["84"] ?? "0")) || 0,
      askPrice: parseFloat(String(d["86"] ?? "0")) || 0,
      volume: parseFloat(String(d["7295"] ?? "0")) || 0,
      change: parseFloat(String(d["7296"] ?? "0")) || 0,
      changePct: parseFloat(String(d["7291"] ?? "0")) || 0,
    }));
  }

  /** Get daily historical bars used by the indicator engine. */
  async getHistoricalData(
    conid: number,
    period = "1y",
    bar = "1d",
  ): Promise<IBKRHistoricalBar[]> {
    const data = await this.request<{ data?: Array<Record<string, unknown>> }>(
      `/iserver/marketdata/history?conid=${conid}&period=${period}&bar=${bar}&outsideRth=false`,
    );
    return (data?.data ?? []).map((item) => ({
      t: Number(item.t ?? 0),
      o: Number(item.o ?? 0),
      h: Number(item.h ?? 0),
      l: Number(item.l ?? 0),
      c: Number(item.c ?? 0),
      v: Number(item.v ?? 0),
    })).filter((item) =>
      [item.o, item.h, item.l, item.c].every((value) => Number.isFinite(value) && value > 0),
    );
  }

  /**
   * Place an order via the Client Portal API.
   * Returns the order ID or confirmation token.
   */
  async placeOrder(req: IBKROrderRequest): Promise<{ orderId?: number; message?: string; replyId?: string }> {
    const acct = this.accountId || (await this.getAccounts())[0];
    const payload = {
      orders: [{
        conid: req.conid,
        orderType: req.orderType,
        side: req.side,
        quantity: req.quantity,
        price: req.price,
        auxPrice: req.auxPrice,
        tif: req.tif,
        referrer: req.referrer ?? "AEGIS",
        useAdaptive: false,
      }],
    };

    const data = await this.request<Array<{ order_id?: number; id?: string; message?: string[] }>>(
      `/iserver/account/${acct}/orders`,
      "POST",
      payload,
    );

    const first = data?.[0] ?? {};
    return {
      orderId: first.order_id,
      replyId: first.id,
      message: first.message?.[0],
    };
  }

  /**
   * Confirm a "what-if" order reply (IBKR sometimes prompts for confirmation before executing).
   */
  async confirmOrderReply(replyId: string): Promise<{ orderId?: number }> {
    const data = await this.request<Array<{ order_id?: number }>>(
      `/iserver/reply/${replyId}`,
      "POST",
      { confirmed: true },
    );
    return { orderId: data?.[0]?.order_id };
  }

  /** Cancel an order */
  async cancelOrder(orderId: number): Promise<boolean> {
    const acct = this.accountId || (await this.getAccounts())[0];
    try {
      await this.request(`/iserver/account/${acct}/order/${orderId}`, "DELETE");
      return true;
    } catch {
      return false;
    }
  }
}

/** Build an IBKRClient from the current db config. Returns null if not configured. */
export async function getIBKRClientFromConfig(): Promise<IBKRClient | null> {
  try {
    const { db, ibkrConfigTable } = await import("@workspace/db");
    const { eq } = await import("drizzle-orm");
    const rows = await db.select().from(ibkrConfigTable).where(eq(ibkrConfigTable.id, "singleton"));
    if (!rows.length) return null;
    const cfg = rows[0];
    if (!cfg.gatewayUrl) return null;
    return new IBKRClient(cfg.gatewayUrl, cfg.accountId ?? "");
  } catch (err) {
    logger.error({ err }, "Failed to create IBKR client from config");
    return null;
  }
}
