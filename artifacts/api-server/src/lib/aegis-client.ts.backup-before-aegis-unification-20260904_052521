/**
 * Aegis Bridge HTTP client.
 *
 * The client is intentionally minimal – it only exposes the four endpoints
 * required by the project and performs basic error handling.
 *
 * The base URL is read from the `AEGIS_BRIDGE_URL` environment variable.
 * If the variable is not set it falls back to the public demo URL.
 *
 * All requests have a configurable timeout (default 10 s) and throw
 * descriptive errors for non‑2xx responses or invalid JSON.
 */

const DEFAULT_BASE_URL = "https://fraction-graduate-brewing.ngrok-free.dev";
const DEFAULT_TIMEOUT_MS = 10_000; // 10 seconds

// Resolve the base URL at import time – this mirrors the behaviour of other
// services that use environment variables.
const baseUrl = process.env["AEGIS_BRIDGE_URL"] ?? DEFAULT_BASE_URL;

/**
 * Perform a fetch request with a timeout using AbortController.
 *
 * @param url - The request URL (absolute or relative to the base URL).
 * @param options - Fetch options.
 * @param timeoutMs - Timeout in milliseconds.
 * @returns The response object.
 * @throws Error if the request times out or fetch fails.
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(id);
  }
}

/**
 * Parse a JSON response and throw a descriptive error if the body is not
 * valid JSON.
 * @param response The fetch Response object.
 * @returns The parsed JSON.
 */
async function parseJson<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err) {
    throw new Error(`Invalid JSON response from ${response.url}: ${err}`);
  }
}

/**
 * Build a full URL from a relative path, ensuring no double slashes.
 */
function buildUrl(path: string): string {
  const trimmedBase = baseUrl.replace(/\/*$/, "");
  const trimmedPath = path.replace(/^\/*/, "");
  return `${trimmedBase}/${trimmedPath}`;
}

/**
 * Fetch JSON from the Aegis Bridge and throw an error if the response is not
 * OK or contains invalid JSON.
 */
async function getJson<T>(path: string, timeoutMs?: number): Promise<T> {
  const url = buildUrl(path);
  const response = await fetchWithTimeout(url, {}, timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!response.ok) {
    const errorText = await response.text().catch(() => "<no body>");
    throw new Error(`HTTP ${response.status} ${response.statusText} for ${url}: ${errorText}`);
  }
  return parseJson<T>(response);
}

/**
 * List all companies available in the Aegis Bridge.
 */
export async function listCompanies(): Promise<any> {
  return getJson<any>("/api/companies");
}

/**
 * Get the historical data for a specific symbol.
 * @param symbol Stock symbol (e.g., "AAPL").
 * @param bar Bar interval (e.g., "1d").
 */
export async function getHistory(symbol: string, bar: string): Promise<any> {
  const encodedSymbol = encodeURIComponent(symbol);
  const encodedBar = encodeURIComponent(bar);
  return getJson<any>(`/api/companies/${encodedSymbol}/history?bar=${encodedBar}`);
}

/**
 * Retrieve the AI memory for a specific symbol.
 * @param symbol Stock symbol.
 */
export async function getAIMemory(symbol: string): Promise<any> {
  const encodedSymbol = encodeURIComponent(symbol);
  return getJson<any>(`/api/companies/${encodedSymbol}/ai-memory`);
}

/**
 * Retrieve the universe configuration.
 */
export async function getUniverse(): Promise<any> {
  return getJson<any>("/api/universe");
}
