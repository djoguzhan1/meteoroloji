/**
 * ATMOS v5.0 — Faz C: Open-Meteo Commercial API-Key Router, Host-Scoped 429 Circuit-Breaker & Safe Telemetry
 * File: lib/open-meteo-client.ts
 *
 * Provides:
 *  1. Zero-touch commercial cutover (`rewriteOpenMeteoUrlForApiKey`):
 *     - When `process.env.OPEN_METEO_API_KEY` is unset/empty, returns the exact input URL unchanged.
 *     - When set, maps all 6 Open-Meteo hosts (`api`, `ensemble-api`, `air-quality-api`,
 *       `previous-runs-api`, `seasonal-api`, `marine-api`) to their `customer-*` counterparts
 *       and appends `apikey=...` without duplicating existing parameters.
 *  2. Zero-leak log masking (`sanitizeUrlForLogs` & `sanitizeTextForLogs`):
 *     - Masks `apikey` / `api_key` / `token` values with `***` in URLs and body snippets.
 *  3. Host-scoped short `429` circuit-breaker (`OPEN_METEO_429_COOLDOWN_MS = 25_000`):
 *     - Opens per canonical Open-Meteo host (`20s .. 60s` bounded) ONLY after final retry 429
 *       or explicit `Retry-After > 2000 ms` (preserving instant `Retry-After: 0` single-blip recovery),
 *       isolating e.g. `api.open-meteo.com` from `ensemble-api.open-meteo.com`.
 *  4. Single-line non-consuming (`res.clone()`) diagnostic logger (`logOpenMeteoUpstreamFailure`)
 *     for final `429` and `>= 500` upstream responses.
 */

export const OPEN_METEO_429_COOLDOWN_MS = 25_000;
export const OPEN_METEO_MIN_COOLDOWN_MS = 20_000;
export const OPEN_METEO_MAX_COOLDOWN_MS = 60_000;

const PUBLIC_TO_COMMERCIAL_HOST: Readonly<Record<string, string>> =
  Object.freeze({
    "api.open-meteo.com": "customer-api.open-meteo.com",
    "ensemble-api.open-meteo.com": "customer-ensemble-api.open-meteo.com",
    "air-quality-api.open-meteo.com": "customer-air-quality-api.open-meteo.com",
    "previous-runs-api.open-meteo.com":
      "customer-previous-runs-api.open-meteo.com",
    "seasonal-api.open-meteo.com": "customer-seasonal-api.open-meteo.com",
    "marine-api.open-meteo.com": "customer-marine-api.open-meteo.com"
  });

const COMMERCIAL_TO_CANONICAL_HOST: Readonly<Record<string, string>> =
  Object.freeze({
    "customer-api.open-meteo.com": "api.open-meteo.com",
    "customer-ensemble-api.open-meteo.com": "ensemble-api.open-meteo.com",
    "customer-air-quality-api.open-meteo.com": "air-quality-api.open-meteo.com",
    "customer-previous-runs-api.open-meteo.com":
      "previous-runs-api.open-meteo.com",
    "customer-seasonal-api.open-meteo.com": "seasonal-api.open-meteo.com",
    "customer-marine-api.open-meteo.com": "marine-api.open-meteo.com"
  });

const hostCircuitOpenUntilMs = new Map<string, number>();

function readConfiguredOpenMeteoApiKey(): string | null {
  if (typeof process === "undefined" || !process.env) return null;
  const raw = process.env.OPEN_METEO_API_KEY;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeOpenMeteoHost(rawUrl: string): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host in PUBLIC_TO_COMMERCIAL_HOST) return host;
    if (host in COMMERCIAL_TO_CANONICAL_HOST) {
      return COMMERCIAL_TO_CANONICAL_HOST[host];
    }
    if (host.endsWith(".open-meteo.com")) {
      return host.startsWith("customer-") ? host.slice("customer-".length) : host;
    }
    return null;
  } catch {
    return null;
  }
}

export function isOpenMeteoUrl(rawUrl: string): boolean {
  return normalizeOpenMeteoHost(rawUrl) !== null;
}

export function rewriteOpenMeteoUrlForApiKey(rawUrl: string): string {
  const apiKey = readConfiguredOpenMeteoApiKey();
  if (!apiKey) return rawUrl;

  try {
    const parsed = new URL(rawUrl);
    const lowerHost = parsed.hostname.toLowerCase();
    const mappedCommercialHost = PUBLIC_TO_COMMERCIAL_HOST[lowerHost];
    const isAlreadyCommercial = lowerHost in COMMERCIAL_TO_CANONICAL_HOST;

    if (!mappedCommercialHost && !isAlreadyCommercial) {
      return rawUrl;
    }

    if (mappedCommercialHost) {
      parsed.hostname = mappedCommercialHost;
    }
    if (!parsed.searchParams.has("apikey")) {
      parsed.searchParams.set("apikey", apiKey);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function sanitizeTextForLogs(rawText: string): string {
  if (!rawText || typeof rawText !== "string") return "";
  let masked = rawText.replace(
    /([?&](?:apikey|api_key|token)=)[^&#\s"']*/gi,
    "$1***"
  );
  const configuredKey = readConfiguredOpenMeteoApiKey();
  if (configuredKey && configuredKey.length >= 4 && masked.includes(configuredKey)) {
    masked = masked.split(configuredKey).join("***");
  }
  return masked;
}

export function sanitizeUrlForLogs(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const parsed = new URL(rawUrl);
    const sensitiveKeys: string[] = [];
    parsed.searchParams.forEach((_, k) => {
      const lower = k.toLowerCase();
      if (lower === "apikey" || lower === "api_key" || lower === "token") {
        sensitiveKeys.push(k);
      }
    });
    for (let i = 0; i < sensitiveKeys.length; i++) {
      parsed.searchParams.set(sensitiveKeys[i], "***");
    }
    // Avoid URLSearchParams encoding `***` as `%2A%2A%2A` so logs stay crisp and readable
    return sanitizeTextForLogs(parsed.toString()).replace(/%2A%2A%2A/gi, "***");
  } catch {
    return sanitizeTextForLogs(rawUrl);
  }
}

export function getOpenMeteoCircuitRemainingMs(
  url: string,
  nowMs = Date.now()
): number {
  const host = normalizeOpenMeteoHost(url);
  if (!host) return 0;
  const openUntil = hostCircuitOpenUntilMs.get(host);
  if (openUntil === undefined) return 0;
  if (openUntil <= nowMs) {
    hostCircuitOpenUntilMs.delete(host);
    return 0;
  }
  return openUntil - nowMs;
}

export function tripOpenMeteoHostCircuit(
  url: string,
  retryAfterMs?: number | null,
  nowMs = Date.now()
): void {
  const host = normalizeOpenMeteoHost(url);
  if (!host) return;
  const rawCooldown =
    typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs)
      ? Math.round(retryAfterMs)
      : OPEN_METEO_429_COOLDOWN_MS;
  const boundedCooldownMs = Math.min(
    OPEN_METEO_MAX_COOLDOWN_MS,
    Math.max(OPEN_METEO_MIN_COOLDOWN_MS, rawCooldown)
  );
  const candidateUntil = nowMs + boundedCooldownMs;
  const existingUntil = hostCircuitOpenUntilMs.get(host) ?? 0;
  if (candidateUntil > existingUntil) {
    hostCircuitOpenUntilMs.set(host, candidateUntil);
  }
}

export function clearOpenMeteoHostCircuit(url: string): void {
  const host = normalizeOpenMeteoHost(url);
  if (!host) return;
  hostCircuitOpenUntilMs.delete(host);
}

export function resetOpenMeteoClientForTests(): void {
  hostCircuitOpenUntilMs.clear();
}

export function parseOpenMeteoRetryAfterMs(
  headerVal: string | null | undefined,
  nowMs = Date.now()
): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.round(sec * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

export async function logOpenMeteoUpstreamFailure(
  url: string,
  res: Response
): Promise<void> {
  const host = normalizeOpenMeteoHost(url);
  if (!host) return;
  if (res.status !== 429 && res.status < 500) return;

  try {
    const rawText = await res
      .clone()
      .text()
      .catch(() => "");
    const singleLine = sanitizeTextForLogs(rawText)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180);
    const retryAfter = res.headers?.get?.("retry-after")?.trim() || "-";
    const rateLimitRemaining =
      (
        res.headers?.get?.("x-ratelimit-remaining") ??
        res.headers?.get?.("ratelimit-remaining") ??
        ""
      ).trim() || "-";

    console.warn(
      `[ATMOS-OM-UPSTREAM] status=${res.status} host=${host} retryAfter=${retryAfter} rateLimitRemaining=${rateLimitRemaining} snippet=${singleLine || "-"}`
    );
  } catch {
    // Never throw from diagnostic logging
  }
}
