/**
 * ATMOS v5.0 — Zero-Dependency Upstash Redis REST + Gzip ("gz1:") Cloud KV Adapter
 * File: lib/cloud-kv.ts
 *
 * Provides strictly isolated, fault-tolerant L3/L4 & Synoptic Cube cloud persistence over Upstash Redis REST API:
 *  - Zero external npm packages (native `fetch` + dynamic `process.getBuiltinModule("node:zlib")`)
 *  - Level-6 Gzip + Base64 `"gz1:"` envelope with automatic plain-JSON backward/fallback support
 *  - Single-round-trip batch reads (`MGET` via `cloudKvMgetJson`) and batch writes (`/pipeline` via `cloudKvSetManyJson`)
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
export const CLOUD_BURSA_CRYO_LEDGER_KEY =
  "atmos:v5:cryo:bursa-tr16" as const;
export const CLOUD_BURSA_DISTRICT_CRYO_LEDGER_KEY =
  "atmos:v5:cryo:bursa-tr16-dist" as const;

export interface CloudKvBatchWriteItem {
  key: string;
  encodedValue: string;
  ttlSeconds: number;
}

export interface CloudKvTransport {
  get(key: string): Promise<string | null> | string | null;
  set(
    key: string,
    encodedValue: string,
    ttlSeconds: number
  ): Promise<boolean> | boolean;
  mget?(
    keys: string[]
  ): Promise<Array<string | null>> | Array<string | null>;
  mset?(entries: CloudKvBatchWriteItem[]): Promise<number> | number;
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
  const rawUrl =
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const rawToken =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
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
  const ttlSec = Math.max(
    1,
    Math.round(Number.isFinite(ttlSeconds) ? ttlSeconds : 3600)
  );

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

export async function cloudKvMgetJson<T = unknown>(
  keys: readonly string[]
): Promise<Array<T | null>> {
  if (keys.length === 0) return [];
  if (!isCloudKvEnabled()) return keys.map(() => null);

  try {
    if (customTestTransport !== null) {
      if (typeof customTestTransport.mget === "function") {
        const rawList = await customTestTransport.mget([...keys]);
        if (!Array.isArray(rawList)) {
          return keys.map(() => null);
        }
        return keys.map((_, idx) => {
          const item = rawList[idx];
          return typeof item === "string" && item.length > 0
            ? decodeCloudKvPayload<T>(item)
            : null;
        });
      }
      const out: Array<T | null> = [];
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (!k) {
          out.push(null);
          continue;
        }
        const raw = await customTestTransport.get(k);
        out.push(
          typeof raw === "string" && raw.length > 0
            ? decodeCloudKvPayload<T>(raw)
            : null
        );
      }
      return out;
    }

    const cfg = readUpstashEnvConfig();
    if (!cfg) return keys.map(() => null);

    const res = await fetch(cfg.restUrl, {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["MGET", ...keys]),
      signal: AbortSignal.timeout(CLOUD_KV_READ_TIMEOUT_MS)
    });

    if (!res.ok) return keys.map(() => null);
    const payload = (await res.json()) as {
      result?: unknown;
      error?: unknown;
    } | null;
    if (!payload || payload.error !== undefined || !Array.isArray(payload.result)) {
      return keys.map(() => null);
    }
    const resultArr = payload.result as unknown[];
    return keys.map((_, idx) => {
      const item = resultArr[idx];
      return typeof item === "string" && item.length > 0
        ? decodeCloudKvPayload<T>(item)
        : null;
    });
  } catch {
    return keys.map(() => null);
  }
}

export async function cloudKvSetManyJson(
  entries: ReadonlyArray<{ key: string; value: unknown; ttlSeconds: number }>
): Promise<number> {
  if (entries.length === 0 || !isCloudKvEnabled()) return 0;

  try {
    const encodedEntries: CloudKvBatchWriteItem[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || !entry.key) continue;
      const ttlSeconds = Math.max(
        1,
        Math.round(Number.isFinite(entry.ttlSeconds) ? entry.ttlSeconds : 3600)
      );
      encodedEntries.push({
        key: entry.key,
        encodedValue: encodeCloudKvPayload(entry.value),
        ttlSeconds
      });
    }
    if (encodedEntries.length === 0) return 0;

    if (customTestTransport !== null) {
      if (typeof customTestTransport.mset === "function") {
        const count = await customTestTransport.mset(encodedEntries);
        return typeof count === "number" && Number.isFinite(count)
          ? Math.max(0, Math.min(encodedEntries.length, Math.round(count)))
          : 0;
      }
      let written = 0;
      for (let i = 0; i < encodedEntries.length; i++) {
        const item = encodedEntries[i];
        const ok = await customTestTransport.set(
          item.key,
          item.encodedValue,
          item.ttlSeconds
        );
        if (ok) written += 1;
      }
      return written;
    }

    const cfg = readUpstashEnvConfig();
    if (!cfg) return 0;

    const commands = encodedEntries.map((item) => [
      "SET",
      item.key,
      item.encodedValue,
      "EX",
      String(item.ttlSeconds)
    ]);

    const res = await fetch(`${cfg.restUrl}/pipeline`, {
      method: "POST",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(CLOUD_KV_WRITE_TIMEOUT_MS)
    });

    if (!res.ok) return 0;
    const payload = (await res.json()) as unknown;
    if (!Array.isArray(payload)) return 0;

    let writtenCount = 0;
    for (let i = 0; i < payload.length; i++) {
      const item = payload[i] as { result?: unknown; error?: unknown } | null;
      if (
        item &&
        item.error === undefined &&
        (item.result === "OK" || Boolean(item.result))
      ) {
        writtenCount += 1;
      }
    }
    return writtenCount;
  } catch {
    return 0;
  }
}
