/**
 * ATMOS v5.0 — Zero-Dependency Upstash Redis REST + Gzip ("gz1:") Cloud KV Adapter
 * File: lib/cloud-kv.ts
 *
 * Provides strictly isolated, fault-tolerant L3/L4 cloud persistence over Upstash Redis REST API:
 *  - Zero external npm packages (native `fetch` + dynamic `process.getBuiltinModule("node:zlib")`)
 *  - Level-6 Gzip + Base64 `"gz1:"` envelope with automatic plain-JSON backward/fallback support
 *  - Bounded `AbortSignal.timeout` (`1800 ms` read / `3000 ms` write) and zero-throw error isolation
 *  - Dedicated physical shard keys separating canonical Bursa (`TR-16`), Bursa districts (`TR-16-DIST`),
 *    all 80 national provinces (`TR-XX`), and `GLOBAL`
 */

import type { ProvinceCode } from "./provinces/types";

type NodeZlibSubset = typeof import("node:zlib");

function getNodeBuiltin<T>(specifier: string): T | null {
  if (typeof process === "undefined" || !process.versions?.node) return null;
  const procAny = process as unknown as {
    getBuiltinModule?: (id: string) => T | undefined;
  };
  if (typeof procAny.getBuiltinModule === "function") {
    return procAny.getBuiltinModule(specifier) ?? null;
  }
  try {
    const dynReq = Function("m", "return require(m)") as (id: string) => T;
    return dynReq(specifier);
  } catch {
    return null;
  }
}

const nodeZlib = getNodeBuiltin<NodeZlibSubset>("node:zlib");

export const CLOUD_KV_READ_TIMEOUT_MS = 1800;
export const CLOUD_KV_WRITE_TIMEOUT_MS = 3000;
export const CLOUD_KV_GZIP_PREFIX = "gz1:" as const;
export const CLOUD_BURSA_DISTRICT_LEDGER_KEY =
  "atmos:v5:ledger:bursa-tr16-dist" as const;

export interface CloudKvTransport {
  get(key: string): Promise<string | null> | string | null;
  set(
    key: string,
    encodedValue: string,
    ttlSeconds: number
  ): Promise<boolean> | boolean;
}

let customTestTransport: CloudKvTransport | null = null;

export function setCloudKvTransportForTests(
  transport: CloudKvTransport | null
): void {
  customTestTransport = transport;
}

export function resetCloudKvForTests(): void {
  customTestTransport = null;
}

export function hasCustomCloudKvTransport(): boolean {
  return customTestTransport !== null;
}

function readUpstashEnvConfig(): { restUrl: string; token: string } | null {
  if (typeof process === "undefined" || !process.env) return null;
  if (process.env.ATMOS_DISABLE_CLOUD_KV === "1") return null;
  const rawUrl = process.env.UPSTASH_REDIS_REST_URL;
  const rawToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (typeof rawUrl !== "string" || typeof rawToken !== "string") return null;
  const restUrl = rawUrl.trim().replace(/\/+$/, "");
  const token = rawToken.trim();
  if (!restUrl || !token) return null;
  return { restUrl, token };
}

export function isCloudKvEnabled(): boolean {
  if (customTestTransport !== null) {
    return true;
  }
  return readUpstashEnvConfig() !== null;
}

export function buildCloudSnapshotShardKey(provinceCode: ProvinceCode): string {
  if (provinceCode === "TR-16") {
    return "atmos:v5:snap:bursa-tr16";
  }
  if (provinceCode === "GLOBAL") {
    return "atmos:v5:snap:global";
  }
  return `atmos:v5:snap:tr:${provinceCode}`;
}

export function buildCloudLedgerShardKey(provinceCode: ProvinceCode): string {
  if (provinceCode === "TR-16") {
    return "atmos:v5:ledger:bursa-tr16";
  }
  if (provinceCode === "GLOBAL") {
    return "atmos:v5:ledger:global";
  }
  return `atmos:v5:ledger:tr:${provinceCode}`;
}

export function encodeCloudKvPayload(value: unknown): string {
  const jsonText = JSON.stringify(value);
  if (nodeZlib && typeof Buffer !== "undefined") {
    try {
      const inputBuf = Buffer.from(jsonText, "utf8");
      const gzBuf = nodeZlib.gzipSync(inputBuf, { level: 6 });
      return `${CLOUD_KV_GZIP_PREFIX}${gzBuf.toString("base64")}`;
    } catch {
      return jsonText;
    }
  }
  return jsonText;
}

export function decodeCloudKvPayload<T>(raw: string): T | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    if (raw.startsWith(CLOUD_KV_GZIP_PREFIX)) {
      if (!nodeZlib || typeof Buffer === "undefined") {
        return null;
      }
      const b64 = raw.slice(CLOUD_KV_GZIP_PREFIX.length);
      const gzBuf = Buffer.from(b64, "base64");
      const plainJson = nodeZlib.gunzipSync(gzBuf).toString("utf8");
      return JSON.parse(plainJson) as T;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function cloudKvGetJson<T>(key: string): Promise<T | null> {
  if (!key || !isCloudKvEnabled()) return null;

  try {
    if (customTestTransport !== null) {
      const raw = await customTestTransport.get(key);
      if (typeof raw !== "string" || raw.length === 0) return null;
      return decodeCloudKvPayload<T>(raw);
    }

    const cfg = readUpstashEnvConfig();
    if (!cfg) return null;

    const res = await fetch(cfg.restUrl, {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["GET", key]),
      signal: AbortSignal.timeout(CLOUD_KV_READ_TIMEOUT_MS)
    });

    if (!res.ok) return null;
    const payload = (await res.json()) as {
      result?: unknown;
      error?: unknown;
    } | null;
    if (!payload || payload.error !== undefined) return null;
    if (typeof payload.result !== "string" || payload.result.length === 0) {
      return null;
    }
    return decodeCloudKvPayload<T>(payload.result);
  } catch {
    return null;
  }
}

export async function cloudKvSetJson<T>(
  key: string,
  value: T,
  ttlSeconds: number
): Promise<boolean> {
  if (!key || !isCloudKvEnabled()) return false;
  const ttlSec = Math.max(1, Math.round(Number.isFinite(ttlSeconds) ? ttlSeconds : 3600));

  try {
    const encoded = encodeCloudKvPayload(value);

    if (customTestTransport !== null) {
      const ok = await customTestTransport.set(key, encoded, ttlSec);
      return Boolean(ok);
    }

    const cfg = readUpstashEnvConfig();
    if (!cfg) return false;

    const res = await fetch(cfg.restUrl, {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["SET", key, encoded, "EX", String(ttlSec)]),
      signal: AbortSignal.timeout(CLOUD_KV_WRITE_TIMEOUT_MS)
    });

    if (!res.ok) return false;
    const payload = (await res.json()) as {
      result?: unknown;
      error?: unknown;
    } | null;
    if (!payload || payload.error !== undefined) return false;
    return payload.result === "OK" || Boolean(payload.result);
  } catch {
    return false;
  }
}
