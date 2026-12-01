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

export interface IBKRScannerContract {
  conid: number;
  symbol: string;
  description: string;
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

  // IBKR Client Portal Gateway brokerage session.
  // IBKR requires this value as: Cookie: api=<session>
  private session: string | null = null;
  private sessionPromise: Promise<string | null> | null = null;

  // constructor(gatewayUrl: string, accountId: string) {
  //   // Normalize: strip trailing slash
  //   this.baseUrl = gatewayUrl.replace(/\/$/, "") + "/v1/api";
  //   this.accountId = accountId;
  // }

  private async fetchIBKR(
    url: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("ngrok-skip-browser-warning", "true");
    return fetch(url, { ...init, headers });
  }


  constructor(
    gatewayUrl: string,
    accountId: string,
    initialSession?: string,
  ) {
    this.baseUrl = gatewayUrl.replace(/\/$/, "") + "/v1/api";
    this.accountId = accountId;

    if (initialSession) {
      this.session = initialSession;
    }
  }
  /**
   * Obtain or refresh the IBKR brokerage session.
   *
   * POST /tickle returns a "session" value.
   * That value must be sent on subsequent requests as:
   *
   * Cookie: api=<session>
   */
  private async refreshSession(): Promise<string | null> {
    if (this.sessionPromise) {
      return this.sessionPromise;
    }

    this.sessionPromise = (async () => {
      try {
        const url = `${this.baseUrl}/tickle`;
        const isLocal = url.includes("localhost") || url.includes("127.0.0.1");

        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "User-Agent": "AEGIS-TradingAgent/1.0",
        };

        if (this.session) {
          headers.Cookie = `api=${this.session}`;
        }

        const res = await this.fetchIBKR(url, {
          method: "POST",
          headers,
          body: "{}",
          signal: AbortSignal.timeout(12_000),
          // @ts-expect-error node/https agent compatibility
          agent: isLocal ? localAgent : undefined,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");

          logger.warn(
            { status: res.status, text },
            "IBKR /tickle failed while refreshing brokerage session",
          );

          this.session = null;
          return null;
        }

        const data = await res.json() as {
          session?: string;
          iserver?: {
            authStatus?: {
              authenticated?: boolean;
              established?: boolean;
              connected?: boolean;
              competing?: boolean;
              message?: string;
            };
          };
        };

        if (!data.session) {
          logger.warn({ data }, "IBKR /tickle returned no brokerage session");
          this.session = null;
          return null;
        }

        this.session = data.session;

        logger.info(
          {
            authenticated: data.iserver?.authStatus?.authenticated,
            established: data.iserver?.authStatus?.established,
            connected: data.iserver?.authStatus?.connected,
            competing: data.iserver?.authStatus?.competing,
          },
          "IBKR brokerage session refreshed",
        );

        return this.session;
      } catch (err) {
        logger.warn({ err }, "IBKR brokerage session refresh failed");
        this.session = null;
        return null;
      } finally {
        this.sessionPromise = null;
      }
    })();

    return this.sessionPromise;
  }

  /**
   * Ensure that an IBKR brokerage session exists.
   */
  private async ensureSession(): Promise<string | null> {
    if (this.session) {
      return this.session;
    }

    return this.refreshSession();
  }

  /**
   * Make an authenticated IBKR API request.
   *
   * All authenticated endpoints receive:
   * Cookie: api=<session>
   *
   * If IBKR returns 401, the cached session is discarded,
   * /tickle obtains a fresh session, and the request is retried once.
   */
  private async request<T>(
    path: string,
    method: "GET" | "POST" | "DELETE" = "GET",
    body?: unknown,
    retry = true,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const isLocal = url.includes("localhost") || url.includes("127.0.0.1");

    // /tickle is the endpoint used to obtain the session itself.
    const isTickle = path === "/tickle";

    let session: string | null = null;

    if (!isTickle) {
      session = await this.ensureSession();

      if (!session) {
        throw new Error(
          `IBKR API ${method} ${path} → no brokerage session available`,
        );
      }
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "AEGIS-TradingAgent/1.0",
    };

    if (session) {
      headers.Cookie = `api=${session}`;
    }

    const res = await this.fetchIBKR(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12_000),
      // @ts-expect-error node/https agent compatibility
      agent: isLocal ? localAgent : undefined,
    });

    if (res.status === 401 && retry && !isTickle) {
      logger.warn(
        { path, method },
        "IBKR returned 401; refreshing brokerage session and retrying",
      );

      this.session = null;

      const newSession = await this.refreshSession();

      if (!newSession) {
        throw new Error(
          `IBKR API ${method} ${path} → 401 Unauthorized and session refresh failed`,
        );
      }

      return this.request<T>(path, method, body, false);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");

      throw new Error(
        `IBKR API ${method} ${path} → ${res.status}: ${text}`,
      );
    }

    return res.json() as Promise<T>;
  }

  /** Check IBKR authentication without requiring a brokerage API cookie first */
  async checkAuthStatus(): Promise<{
    authenticated: boolean;
    competing: boolean;
    message?: string;
    connected?: boolean;
    established?: boolean;
  }> {
    const url = `${this.baseUrl}/iserver/auth/status`;
    const isLocal = url.includes("localhost") || url.includes("127.0.0.1");

    try {
      const res = await this.fetchIBKR(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "AEGIS-TradingAgent/1.0",
        },
        body: "{}",
        signal: AbortSignal.timeout(12_000),
        // @ts-expect-error node/https agent compatibility
        agent: isLocal ? localAgent : undefined,
      });

      if (res.status === 401) {
        return {
          authenticated: false,
          competing: false,
          connected: false,
          established: false,
          message: "IBKR Gateway respondió 401 Unauthorized",
        };
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        return {
          authenticated: false,
          competing: false,
          connected: false,
          established: false,
          message: `IBKR auth status → ${res.status}: ${text}`,
        };
      }

      const data = await res.json() as {
        authenticated?: boolean;
        competing?: boolean;
        message?: string;
        connected?: boolean;
        established?: boolean;
      };

      return {
        authenticated: data.authenticated === true,
        competing: data.competing === true,
        message: data.message,
        connected: data.connected,
        established: data.established,
      };
    } catch (err) {
      logger.warn({ err }, "IBKR auth status check failed");

      return {
        authenticated: false,
        competing: false,
        connected: false,
        established: false,
        message: String(err),
      };
    }
  }

  /**
   * Initialize the IBKR brokerage session.
   *
   * IBKR's current endpoint is /iserver/auth/ssodh/init.
   * The old /iserver/reauthenticate endpoint is not used.
   */
  async reauthenticate(): Promise<boolean> {
    const url = `${this.baseUrl}/iserver/auth/ssodh/init`;
    const isLocal = url.includes("localhost") || url.includes("127.0.0.1");

    try {
      const res = await this.fetchIBKR(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "AEGIS-TradingAgent/1.0",
        },
        body: JSON.stringify({
          publish: true,
          compete: false,
        }),
        signal: AbortSignal.timeout(12_000),
        // @ts-expect-error node/https agent compatibility
        agent: isLocal ? localAgent : undefined,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        logger.warn(
          { status: res.status, text },
          "IBKR brokerage session initialization failed",
        );
        return false;
      }

      const data = await res.json() as {
        authenticated?: boolean;
        competing?: boolean;
        connected?: boolean;
        established?: boolean;
        message?: string;
      };

      if (data.authenticated === true) {
        logger.info(
          {
            authenticated: data.authenticated,
            established: data.established,
            connected: data.connected,
            competing: data.competing,
          },
          "IBKR brokerage session authenticated",
        );
        return true;
      }

      logger.warn({ data }, "IBKR brokerage session is not authenticated");
      return false;
    } catch (err) {
      logger.warn(
        { err },
        "IBKR brokerage session initialization failed",
      );
      return false;
    }
  }

  /** Get all accounts associated with the session */
  async getAccounts(): Promise<string[]> {
  const data = await this.request<
    string[] | { accounts?: string[]; acctIds?: string[] }
  >("/iserver/accounts");

  if (Array.isArray(data)) {
    return data;
  }

  if (data && Array.isArray(data.accounts)) {
    return data.accounts;
  }

  if (data && Array.isArray(data.acctIds)) {
    return data.acctIds;
  }

  logger.warn({ data }, "IBKR /iserver/accounts devolvió un formato inesperado");
  return [];
}

  /** Get portfolio summary for an account */
  async getAccountSummary(): Promise<Record<string, { amount: number; currency: string }>> {
    const acct = this.accountId || (await this.getAccounts())[0];
    const data = await this.request<Record<string, { amount: number; currency: string }>>(
      `/portfolio/${acct}/summary`,
    );
    return data;
  }

  /** Get all open positions, reading every IBKR page. */
  async getPositions(): Promise<IBKRPosition[]> {
    const acct = this.accountId || (await this.getAccounts())[0];

    if (!acct) {
      throw new Error("IBKR no devolvió una cuenta para consultar posiciones.");
    }

    const allPositions: IBKRPosition[] = [];
    const seenConids = new Set<number>();
    const pageSize = 30;
    const maxPages = 100;

    for (let page = 0; page < maxPages; page++) {
      const data = await this.request<unknown>(
        `/portfolio/${acct}/positions/${page}`
      );

      if (!Array.isArray(data)) {
        throw new Error(
          `IBKR devolvió un formato inválido en la página ${page} de posiciones.`
        );
      }

      const positions = data as IBKRPosition[];

      for (const position of positions) {
        if (
          !position ||
          !Number.isSafeInteger(position.conid) ||
          typeof position.position !== "number" ||
          !Number.isFinite(position.position)
        ) {
          throw new Error(
            `IBKR devolvió una posición inválida en la página ${page}.`
          );
        }

        if (!seenConids.has(position.conid)) {
          seenConids.add(position.conid);
          allPositions.push(position);
        }
      }

      if (positions.length < pageSize) {
        return allPositions;
      }
    }

    throw new Error(
      `IBKR superó el límite de seguridad de ${maxPages} páginas de posiciones.`
    );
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
  /**
   * Discover market candidates dynamically through the IBKR Market Scanner.
   *
   * No fixed symbol universe is used here.
   * IBKR decides which contracts belong to the requested scan.
   */
  async runMarketScanner(params: {
    instrument: string;
    location: string;
    type: string;
    filter?: Array<{ code: string; value: string | number }>;
  }): Promise<IBKRScannerContract[]> {
    const response = await this.request<unknown>(
      "/iserver/scanner/run",
      "POST",
      {
        instrument: params.instrument,
        location: params.location,
        type: params.type,
        filter: params.filter ?? [],
      },
    );

    logger.info(
      {
        scannerRequest: {
          instrument: params.instrument,
          location: params.location,
          type: params.type,
          filter: params.filter ?? [],
        },
        responseType: Array.isArray(response)
          ? "array"
          : typeof response,
        rawResponse: response,
      },
      "IBKR MARKET SCANNER RAW RESPONSE",
    );

    const rows = Array.isArray(response)
      ? response
      : (
          response &&
          typeof response === "object" &&
          Array.isArray((response as { contracts?: unknown[] }).contracts)
            ? (response as { contracts: unknown[] }).contracts
            : []
        );

    const contracts: IBKRScannerContract[] = rows
      .map((item: unknown): IBKRScannerContract | null => {
        if (!item || typeof item !== "object") return null;

        const row = item as Record<string, unknown>;

        const rawConid =
          row.conid ??
          row.con_id ??
          row.contractId ??
          row.contract_id;

        const rawSymbol =
          row.symbol ??
          row.ticker;

        const conid = Number(rawConid);
        const symbol =
          typeof rawSymbol === "string"
            ? rawSymbol.trim()
            : "";

        if (!Number.isFinite(conid) || conid <= 0 || !symbol) {
          return null;
        }

        const rawDescription =
          row.description ??
          row.contractDesc ??
          row.companyName ??
          symbol;

        return {
          conid,
          symbol,
          description:
            typeof rawDescription === "string"
              ? rawDescription
              : symbol,
        };
      })
      .filter(
        (item): item is IBKRScannerContract =>
          item !== null,
      );

    logger.info(
      {
        instrument: params.instrument,
        location: params.location,
        type: params.type,
        discovered: contracts.length,
        symbols: contracts.slice(0, 20).map(c => ({
          symbol: c.symbol,
          conid: c.conid,
        })),
      },
      "IBKR market scanner completed",
    );

    return contracts;
  }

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
    const path =
      `/iserver/marketdata/history?conid=${conid}&period=${period}&bar=${bar}&outsideRth=false`;

    // Client Portal can temporarily return 500/503 while its market-data
    // service is warming up or throttling requests. Retry those transient
    // failures before giving up on the symbol.
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const data = await this.request<{
          data?: Array<Record<string, unknown>>;
        }>(path);

        return (data?.data ?? [])
          .map((item) => ({
            t: Number(item.t ?? 0),
            o: Number(item.o ?? 0),
            h: Number(item.h ?? 0),
            l: Number(item.l ?? 0),
            c: Number(item.c ?? 0),
            v: Number(item.v ?? 0),
          }))
          .filter((item) =>
            [item.o, item.h, item.l, item.c].every(
              (value) => Number.isFinite(value) && value > 0,
            ),
          );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const transient =
          message.includes("→ 500:") ||
          message.includes("→ 503:") ||
          message.includes("500:") ||
          message.includes("503:");

        if (!transient || attempt === maxAttempts) {
          throw error;
        }

        const delayMs = attempt * 1500;

        logger.warn(
          {
            conid,
            period,
            bar,
            attempt,
            maxAttempts,
            delayMs,
            err: error,
          },
          "IBKR historical data temporarily unavailable; retrying",
        );

        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    return [];
  }

  /**
   * Submit a market/limit entry together with an attached take-profit and stop-loss.
   * IBKR supports bracket orders by sending the parent with a cOID and the two
   * children with parentId set to that same cOID. This keeps exits server-side.
   */
  async placeBracketOrder(
    req: IBKROrderRequest & {
      takeProfitPrice: number;
      stopLossPrice: number;
    },
  ): Promise<{
    orderId?: number;
    message?: string;
    replyId?: string;
  }> {
    const acct = this.accountId || (await this.getAccounts())[0];

    if (!acct) {
      throw new Error("IBKR no devolvió una cuenta operable");
    }

    if (!Number.isFinite(req.quantity) || req.quantity <= 0) {
      throw new Error(`Cantidad inválida para bracket IBKR: ${req.quantity}`);
    }

    if (
      !Number.isFinite(req.takeProfitPrice) ||
      !Number.isFinite(req.stopLossPrice)
    ) {
      throw new Error(
        `Precios de protección inválidos: TP=${req.takeProfitPrice}, SL=${req.stopLossPrice}`,
      );
    }

    const cOID = `AEGIS-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 10)}`;

    const exitSide = req.side === "BUY" ? "SELL" : "BUY";

    /*
     * IBKR Client Portal API bracket:
     * - parent carries cOID
     * - children carry parentId equal to parent's cOID
     * - children do NOT carry their own cOID
     * - STP trigger price is sent in `price`
     */
    const orders = [
      {
        acctId: acct,
        conid: req.conid,
        cOID,
        orderType: req.orderType,
        side: req.side,
        quantity: req.quantity,
        ...(req.price !== undefined ? { price: req.price } : {}),
        tif: req.tif,
        referrer: req.referrer ?? "AEGIS-Agent",
      },
      {
        acctId: acct,
        conid: req.conid,
        parentId: cOID,
        orderType: "LMT",
        side: exitSide,
        quantity: req.quantity,
        price: req.takeProfitPrice,
        tif: "GTC",
        referrer: req.referrer ?? "AEGIS-Agent-TP",
      },
      {
        acctId: acct,
        conid: req.conid,
        parentId: cOID,
        orderType: "STP",
        side: exitSide,
        quantity: req.quantity,
        price: req.stopLossPrice,
        tif: "GTC",
        referrer: req.referrer ?? "AEGIS-Agent-SL",
      },
    ];

    logger.info(
      {
        accountId: acct,
        conid: req.conid,
        cOID,
        side: req.side,
        quantity: req.quantity,
        entryOrderType: req.orderType,
        takeProfitPrice: req.takeProfitPrice,
        stopLossPrice: req.stopLossPrice,
        orders,
      },
      "Submitting real IBKR bracket order",
    );

    const data = await this.request<
      Array<{
        order_id?: number;
        id?: string;
        message?: string[];
        order_status?: string;
      }>
    >(
      `/iserver/account/${acct}/orders`,
      "POST",
      { orders },
    );

    const first = data?.[0] ?? {};

    const replyId = first.id;
    const message = first.message?.[0];

    if (replyId) {
      logger.warn(
        {
          accountId: acct,
          cOID,
          replyId,
          message,
        },
        "IBKR requested order confirmation for bracket",
      );

      return {
        orderId: first.order_id,
        replyId,
        message,
      };
    }

    if (!first.order_id) {
      throw new Error(
        `IBKR no devolvió orderId para bracket cOID=${cOID}. Respuesta: ${JSON.stringify(data)}`,
      );
    }

    logger.info(
      {
        accountId: acct,
        cOID,
        orderId: first.order_id,
        orderStatus: first.order_status,
      },
      "Real IBKR bracket order accepted",
    );

    return {
      orderId: first.order_id,
      message,
    };
  }

  /**
   * Place an order via the Client Portal API.
   * Returns the order ID or confirmation token.
   */
  async placeOrder(req: IBKROrderRequest): Promise<{ orderId?: number; message?: string; replyId?: string }> {
    const acct = this.accountId || (await this.getAccounts())[0];
    const order: Record<string, unknown> = {
      conid: req.conid,
      orderType: req.orderType,
      side: req.side,
      quantity: req.quantity,
      tif: req.tif,
    };

    if (req.orderType === "LMT" && req.price !== undefined) {
      order.price = req.price;
    }

    if ((req.orderType === "STP" || req.orderType === "STP LMT") && req.auxPrice !== undefined) {
      order.auxPrice = req.auxPrice;
    }

    if (req.orderType === "STP LMT" && req.price !== undefined) {
      order.price = req.price;
    }

    if (req.referrer) {
      order.referrer = req.referrer;
    }

    const payload = {
      orders: [order],
    };

    logger.info(
      {
        accountId: acct,
        payload,
        payloadTypes: {
          conid: typeof order.conid,
          orderType: typeof order.orderType,
          side: typeof order.side,
          quantity: typeof order.quantity,
          price: typeof order.price,
          auxPrice: typeof order.auxPrice,
          tif: typeof order.tif,
          referrer: typeof order.referrer,
        },
      },
      "IBKR order payload before POST",
    );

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
  async confirmOrderReply(replyId: string): Promise<{
    orderId?: number;
    orderStatus?: string;
    replyId?: string;
    message?: string;
  }> {
    const data = await this.request<
      Array<{
        order_id?: string | number;
        id?: string;
        message?: string[];
        order_status?: string;
      }>
    >(
      `/iserver/reply/${replyId}`,
      "POST",
      { confirmed: true },
    );

    const first = data?.[0] ?? {};

    const normalizedOrderId =
      first.order_id !== undefined &&
      Number.isFinite(Number(first.order_id))
        ? Number(first.order_id)
        : undefined;

    logger.info(
      {
        replyId,
        orderId: normalizedOrderId,
        orderStatus: first.order_status,
        nextReplyId: first.id,
        message: first.message?.[0],
      },
      "IBKR order confirmation reply processed",
    );

    return {
      orderId: normalizedOrderId,
      orderStatus: first.order_status,
      replyId: first.id,
      message: first.message?.[0],
    };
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
