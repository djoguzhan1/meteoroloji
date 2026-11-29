/**
 * ATMOS v5.0 — Province-Namespaced Singleflight & Deep-Isolated Server Cache
 * File: lib/provinces/isolation/namespaced-cache.ts
 *
 * Enforces mathematical 0.00% cross-province and intra-province (district/elevation) data bleed:
 *  1. Deterministic sub-key builder (`buildLocationCacheSubKey`) isolating `id`, Turkish-locale
 *     `district`, 4-decimal `(lat, lon)`, integer `elevationM` (`auto` vs meters), `unit`, and `extra`.
 *  2. Exact-boundary composite key verification (`assertProvinceKeyMatch` on `${ns}::${subKey}`,
 *     legacy `${ns}:${rest}`, or bare `${ns}`), rejecting partial prefixes (`TR-1` vs `TR-16`,
 *     `TR-16` vs `TR-160`) and cross-namespace accesses (`TR-16` vs `TR-XX` / `GLOBAL`).
 *  3. Strictly independent per-namespace LRU buckets (`Map<ProvinceCode, Map<string, Entry>>`)
 *     guaranteeing 0.00% cross-province LRU eviction (querying all 39 districts in `TR-34` Istanbul
 *     never evicts a single entry from `TR-16` Bursa or `TR-06` Ankara).
 *  4. Deep `structuredClone` + internal `Object.freeze` vault protection (with optional `"shallow"`
 *     or `"deep-freeze"` modes) and payload `provinceCode` cross-bleed locks.
 *  5. Per-province + per-subkey `singleflight` request coalescing for concurrent millisecond bursts.
 */

import {
  isTrProvinceCode,
  isValidProvinceCode,
  type ProvinceCode,
  type TrProvinceCode
} from "../types";

export const NAMESPACE_CACHE_DELIMITER = "::" as const;

export type CacheIsolationCloneMode =
  | "structured"
  | "deep-freeze"
  | "shallow"
  | "none";

export interface StrictProvinceCacheKeyParams {
  provinceCode: ProvinceCode;
  locationId?: string;
  district?: string | null;
  lat: number;
  lon: number;
  elevationM?: number | null;
  unit?: string;
  extra?: string;
}

export interface LocationCacheSubKeyParams {
  id?: string | null;
  district?: string | null;
  lat: number;
  lon: number;
  elevationM?: number | null;
  unit?: string;
  extra?: string;
}

export interface CacheEntryMetadata<T> {
  value: T;
  isStale: boolean;
  cachedAtMs: number;
  expiresAtMs: number;
  staleUntilMs: number;
  provinceCode: ProvinceCode;
  key: string;
  subKey?: string;
}

interface InternalCacheRecord<T> {
  value: T;
  cachedAtMs: number;
  expiresAtMs: number;
  staleUntilMs: number;
  provinceCode: ProvinceCode;
  key: string;
  subKey: string;
}

export interface BoundedSingleflightCacheOptions {
  /** Maximum entries per non-pinned province LRU bucket (default: 64) */
  maxEntriesPerProvince?: number;
  /** Alias for maxEntriesPerProvince */
  maxEntriesPerNamespace?: number;
  /** Dedicated capacity for pinned TR-16 Bursa LRU bucket (default: 128) */
  bursaMaxEntries?: number;
  /** Retained for 100% backward compatibility; independent buckets never cross-evict */
  maxTotalNonPinnedEntries?: number;
  /** Default live TTL in milliseconds (default: 5 minutes) */
  defaultTtlMs?: number;
  /** Alias for defaultTtlMs */
  ttlMs?: number;
  /** Default stale retention window in milliseconds (default: 24 hours) */
  defaultStaleMs?: number;
  /** Alias for defaultStaleMs */
  staleMs?: number;
  /** Pinned namespaces (default: ["TR-16"]) */
  pinnedProvinces?: readonly ProvinceCode[];
  /** Value isolation strategy on read/write (default: "structured") */
  cloneMode?: CacheIsolationCloneMode;
  /** When true, freezes returned clones on read in addition to internal storage (default: false) */
  freezeReturnedValues?: boolean;
}

export type NamespacedMemoryCacheOptions = BoundedSingleflightCacheOptions;

/**
 * Safe 1-level shallow copy for callers opting into `"shallow"` clone mode.
 */
export function shallowCloneValue<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.slice() as unknown as T;
  }
  if (value instanceof Map) {
    return new Map(value.entries()) as unknown as T;
  }
  if (value instanceof Set) {
    return new Set(value.values()) as unknown as T;
  }
  if (ArrayBuffer.isView(value)) {
    const ctor = value.constructor as new (buf: ArrayBufferLike) => T;
    return new ctor(
      value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    );
  }
  return { ...(value as Record<string, unknown>) } as T;
}

/**
 * Cycle-safe recursive `Object.freeze` skipping TypedArrays / DataViews (which cannot be frozen in V8).
 */
export function deepFreezeValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) {
    return value;
  }
  if (
    ArrayBuffer.isView(obj) ||
    obj instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== "undefined" && obj instanceof SharedArrayBuffer)
  ) {
    return value;
  }
  seen.add(obj);

  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      deepFreezeValue(obj[i], seen);
    }
  } else if (obj instanceof Map) {
    for (const [k, v] of obj.entries()) {
      deepFreezeValue(k, seen);
      deepFreezeValue(v, seen);
    }
  } else if (obj instanceof Set) {
    for (const v of obj.values()) {
      deepFreezeValue(v, seen);
    }
  } else if (!(obj instanceof Date) && !(obj instanceof RegExp)) {
    for (const k of Object.keys(obj)) {
      deepFreezeValue((obj as Record<string, unknown>)[k], seen);
    }
  }

  try {
    Object.freeze(obj);
  } catch {
    // Non-extensible host exotic objects remain untouched
  }
  return value;
}

function structuredOrFallbackDeepClone<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (typeof globalThis.structuredClone === "function") {
    try {
      return globalThis.structuredClone(value);
    } catch {
      return fallbackDeepClone(value);
    }
  }
  return fallbackDeepClone(value);
}

/**
 * Deeply clones any structured value so shared reference mutations (`sort`, `push`, property writes)
 * are mathematically impossible between concurrent requests and cached entries.
 */
export function cloneIsolatedValue<T>(
  value: T,
  mode: CacheIsolationCloneMode = "structured"
): T {
  if (value === null || typeof value !== "object" || mode === "none") {
    return value;
  }
  if (mode === "shallow") {
    return shallowCloneValue(value);
  }
  const cloned = structuredOrFallbackDeepClone(value);
  if (mode === "deep-freeze") {
    return deepFreezeValue(cloned);
  }
  return cloned;
}

function fallbackDeepClone<T>(val: T): T {
  if (val === null || typeof val !== "object") return val;
  if (val instanceof Date) return new Date(val.getTime()) as unknown as T;
  if (Array.isArray(val)) {
    return val.map((item) => fallbackDeepClone(item)) as unknown as T;
  }
  if (val instanceof Map) {
    const out = new Map();
    for (const [k, v] of val.entries()) {
      out.set(fallbackDeepClone(k), fallbackDeepClone(v));
    }
    return out as unknown as T;
  }
  if (val instanceof Set) {
    const out = new Set();
    for (const v of val.values()) {
      out.add(fallbackDeepClone(v));
    }
    return out as unknown as T;
  }
  if (ArrayBuffer.isView(val)) {
    const ctor = val.constructor as new (buf: ArrayBufferLike) => T;
    return new ctor(val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength));
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    copy[k] = fallbackDeepClone(v);
  }
  return copy as T;
}

function normalizeTrToken(input: string): string {
  return input
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/â/g, "a")
    .replace(/î/g, "i")
    .replace(/û/g, "u");
}

function sanitizeKeySegment(raw?: string | null): string {
  if (!raw) return "coord";
  const cleaned = normalizeTrToken(raw)
    .replace(/[:\s/\\]+/g, "_")
    .replace(/[^a-z0-9_.-]/g, "");
  return cleaned.length > 0 ? cleaned : "coord";
}

/**
 * Deterministic sub-key builder guaranteeing intra-province district & elevation isolation:
 * `${normId}|${normDist}|${lat4},${lon4}|z=${elevTag}|u=${unitTag}${extraTag}`
 */
export function buildLocationCacheSubKey(params: LocationCacheSubKeyParams): string {
  const latNum = Number(params.lat);
  const lonNum = Number(params.lon);
  if (!Number.isFinite(latNum) || !Number.isFinite(lonNum)) {
    throw new Error("[ZeroBleed] Non-finite coordinates in buildLocationCacheSubKey");
  }
  const normId = (params.id ?? "").trim().toLowerCase() || "_";
  const normDist = (params.district ?? "").trim().toLocaleLowerCase("tr-TR") || "_";
  const lat4 = latNum.toFixed(4);
  const lon4 = lonNum.toFixed(4);
  const elevTag = Number.isFinite(params.elevationM)
    ? String(Math.round(Number(params.elevationM)))
    : "auto";
  const unitTag = params.unit ?? "C";
  const extraTag = params.extra ? "::" + params.extra : "";
  return `${normId}|${normDist}|${lat4},${lon4}|z=${elevTag}|u=${unitTag}${extraTag}`;
}

/**
 * Constructs a composite `${provinceCode}::${subKey}` cache key with strict boundary validation.
 */
export function buildNamespacedCacheKey(
  provinceCode: ProvinceCode,
  subKey: string
): string {
  if (!isValidProvinceCode(provinceCode)) {
    throw new Error(
      `[ZeroBleed] Invalid provinceCode "${String(provinceCode)}" in buildNamespacedCacheKey`
    );
  }
  if (typeof subKey !== "string" || subKey.trim().length === 0) {
    throw new Error(
      `[ZeroBleed] Empty subKey for province "${provinceCode}" in buildNamespacedCacheKey`
    );
  }
  if (subKey.startsWith(`${provinceCode}${NAMESPACE_CACHE_DELIMITER}`)) {
    return subKey;
  }
  const head = subKey.split("|")[0] ?? subKey;
  if (head.includes(":")) {
    assertProvinceKeyMatch(provinceCode, subKey);
    return subKey;
  }
  assertSubKeyHasNoConflictingProvinceTag(provinceCode, head, subKey);
  return `${provinceCode}${NAMESPACE_CACHE_DELIMITER}${subKey}`;
}

/**
 * Convenience builder combining `provinceCode` + `buildLocationCacheSubKey` into `${ns}::${subKey}`.
 */
export function buildStrictLocationNamespacedKey(
  params: LocationCacheSubKeyParams & { provinceCode: ProvinceCode }
): string {
  if (!isValidProvinceCode(params.provinceCode)) {
    throw new Error(
      `[ZeroBleed] Invalid provinceCode "${String(params.provinceCode)}" in buildStrictLocationNamespacedKey`
    );
  }
  const subKey = buildLocationCacheSubKey(params);
  return buildNamespacedCacheKey(params.provinceCode, subKey);
}

/**
 * Constructs a canonical, collision-proof cache key strictly namespaced by `ProvinceCode` and elevation:
 * `${provinceCode}:${cleanId}:${lat.toFixed(4)},${lon.toFixed(4)}:e${Math.round(elevationM ?? 0)}`
 * (Preserves 100% legacy format when optional `district`/`unit`/`extra` are omitted.)
 */
export function makeStrictProvinceCacheKey(params: StrictProvinceCacheKeyParams): string {
  if (!isValidProvinceCode(params.provinceCode)) {
    throw new Error(
      `[ZeroBleed] Invalid provinceCode "${String(params.provinceCode)}" in makeStrictProvinceCacheKey`
    );
  }
  if (!Number.isFinite(params.lat) || !Number.isFinite(params.lon)) {
    throw new Error("[ZeroBleed] Non-finite coordinates in makeStrictProvinceCacheKey");
  }
  const cleanId = sanitizeKeySegment(params.locationId);
  const elevInt =
    params.elevationM !== undefined &&
    params.elevationM !== null &&
    Number.isFinite(params.elevationM)
      ? Math.round(params.elevationM)
      : 0;
  let base = `${params.provinceCode}:${cleanId}:${params.lat.toFixed(4)},${params.lon.toFixed(4)}:e${elevInt}`;
  if (params.district && params.district.trim().length > 0) {
    base += `:d_${sanitizeKeySegment(params.district)}`;
  }
  if (params.unit && params.unit.trim().length > 0) {
    base += `:u_${params.unit.trim()}`;
  }
  if (params.extra && params.extra.trim().length > 0) {
    base += `:${params.extra.trim()}`;
  }
  return base;
}

/**
 * Extracts a leading `ProvinceCode` (`TR-01`..`TR-81` or `GLOBAL`) from a namespaced key
 * (`${ns}::${subKey}`, `${ns}:${rest}`, or exact `${ns}`) using strict delimiter boundaries.
 * Partial or invalid prefixes (`TR-1`, `TR-160`, `TR-99`, `GLOBAL_X`) always return `null`.
 */
export function parseProvinceFromCacheKey(key: string): ProvinceCode | null {
  if (!key || typeof key !== "string") return null;
  if (isValidProvinceCode(key)) return key;

  const pipeIdx = key.indexOf("|");
  const head = pipeIdx >= 0 ? key.slice(0, pipeIdx) : key;

  const dblIdx = head.indexOf(NAMESPACE_CACHE_DELIMITER);
  if (dblIdx > 0) {
    const prefix = head.slice(0, dblIdx);
    return isValidProvinceCode(prefix) ? prefix : null;
  }

  const colonIdx = head.indexOf(":");
  if (colonIdx > 0) {
    const prefix = head.slice(0, colonIdx);
    return isValidProvinceCode(prefix) ? prefix : null;
  }

  return null;
}

/**
 * Splits a valid composite cache key into `{ provinceCode, subKey, delimiter }` or returns `null`.
 */
export function splitNamespacedCacheKey(key: string): {
  provinceCode: ProvinceCode;
  subKey: string;
  delimiter: "::" | ":" | "";
} | null {
  if (!key || typeof key !== "string") return null;
  if (isValidProvinceCode(key)) {
    return { provinceCode: key, subKey: "", delimiter: "" };
  }

  const pipeIdx = key.indexOf("|");
  const head = pipeIdx >= 0 ? key.slice(0, pipeIdx) : key;

  const dblIdx = head.indexOf(NAMESPACE_CACHE_DELIMITER);
  if (dblIdx > 0) {
    const prefix = head.slice(0, dblIdx);
    if (!isValidProvinceCode(prefix)) return null;
    return {
      provinceCode: prefix,
      subKey: key.slice(dblIdx + NAMESPACE_CACHE_DELIMITER.length),
      delimiter: "::"
    };
  }

  const colonIdx = head.indexOf(":");
  if (colonIdx > 0) {
    const prefix = head.slice(0, colonIdx);
    if (!isValidProvinceCode(prefix)) return null;
    return {
      provinceCode: prefix,
      subKey: key.slice(colonIdx + 1),
      delimiter: ":"
    };
  }

  return null;
}

function isExactNamespaceKeyBoundaryMatch(ns: ProvinceCode, key: string): boolean {
  if (key === ns) return true;
  if (key.startsWith(`${ns}${NAMESPACE_CACHE_DELIMITER}`)) return true;
  if (key.startsWith(`${ns}:`) && !key.startsWith(`${ns}${NAMESPACE_CACHE_DELIMITER}`)) {
    return true;
  }
  return false;
}

/**
 * Strictly verifies that a composite cache key (`${namespace}::${subKey}`, `${namespace}:${rest}`,
 * or exact `${namespace}`) belongs to the expected `ProvinceCode` (`TR-01`..`TR-81` or `GLOBAL`)
 * along an exact prefix boundary (`key === ns || key.startsWith(ns + "::")` / `ns + ":"`).
 *
 * 100% rejects partial prefix collisions (`TR-1` vs `TR-16`, `TR-16` vs `TR-160`), malformed
 * namespaces (`TR-00`, `TR-82`), and cross-province / `TR-16` <-> `GLOBAL` accesses.
 */
export function assertProvinceKeyMatch(
  provinceCode: ProvinceCode,
  key: string
): void;
export function assertProvinceKeyMatch(
  key: string,
  provinceCode: ProvinceCode
): void;
export function assertProvinceKeyMatch(
  provinceCodeOrKey: ProvinceCode | string,
  keyOrProvinceCode: string
): void;
export function assertProvinceKeyMatch(a: string, b: string): void {
  if (typeof a !== "string" || typeof b !== "string") {
    throw new Error("[ZeroBleed] Invalid provinceCode or cache key type in assertProvinceKeyMatch");
  }

  const aIsProvince = isValidProvinceCode(a);
  const bIsProvince = isValidProvinceCode(b);

  if (!aIsProvince && !bIsProvince) {
    throw new Error(
      `[ZeroBleed] Invalid provinceCode "${String(a)}" in assertProvinceKeyMatch`
    );
  }

  if (aIsProvince && bIsProvince) {
    if (a !== b) {
      throw new Error(
        `[ZeroBleed] Cross-province key mismatch: key "${b}" cannot access partition "${a}"`
      );
    }
    return;
  }

  const ns: ProvinceCode = aIsProvince ? (a as ProvinceCode) : (b as ProvinceCode);
  const key: string = aIsProvince ? b : a;

  if (key.trim().length === 0) {
    throw new Error(`[ZeroBleed] Empty cache key cannot access partition "${ns}"`);
  }

  if (!isExactNamespaceKeyBoundaryMatch(ns, key)) {
    throw new Error(
      `[ZeroBleed] Cross-province key mismatch: key "${key}" cannot access partition "${ns}"`
    );
  }

  // Also ensure the subKey portion itself doesn't smuggle another province's curated ID (e.g. `TR-16::tr-34-kadikoy|...`)
  const split = splitNamespacedCacheKey(key);
  if (split && split.subKey.length > 0) {
    const subHead = split.subKey.split("|")[0] ?? split.subKey;
    assertSubKeyHasNoConflictingProvinceTag(ns, subHead, key);
  }
}

function assertSubKeyHasNoConflictingProvinceTag(
  provinceCode: ProvinceCode,
  subHead: string,
  fullKeyForError: string
): void {
  const trimmedHead = subHead.trim();
  if (!trimmedHead) return;

  // Reject malformed/partial uppercase/lowercase TR plate tokens like "TR-1", "TR-160", "TR-99"
  if (/^tr-\d+$/i.test(trimmedHead) && trimmedHead.toUpperCase() !== provinceCode) {
    throw new Error(
      `[ZeroBleed] Cross-province key mismatch: key "${fullKeyForError}" cannot access partition "${provinceCode}"`
    );
  }

  // Reject curated `tr-XX-*` location IDs belonging to a different province
  const curatedMatch = trimmedHead.match(/^tr-(0[1-9]|[1-7][0-9]|8[01])(?:-|$)/i);
  if (curatedMatch) {
    const embeddedPc = `TR-${curatedMatch[1]}` as ProvinceCode;
    if (embeddedPc !== provinceCode) {
      throw new Error(
        `[ZeroBleed] Cross-province key mismatch: key "${fullKeyForError}" (tagged ${embeddedPc}) cannot access partition "${provinceCode}"`
      );
    }
  }

  // Lock curated `bursa-tr` / `bursa-*` location IDs exclusively to `TR-16`
  const lowerHead = trimmedHead.toLowerCase();
  if (
    (lowerHead === "bursa-tr" || lowerHead.startsWith("bursa-")) &&
    provinceCode !== "TR-16"
  ) {
    throw new Error(
      `[ZeroBleed] Cross-province key mismatch: Bursa key "${fullKeyForError}" cannot access partition "${provinceCode}"`
    );
  }
}

function extractEmbeddedPayloadProvince(value: unknown): ProvinceCode | null {
  if (value === null || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (isValidProvinceCode(rec.provinceCode)) {
    return rec.provinceCode;
  }
  const loc = rec.location;
  if (loc !== null && typeof loc === "object") {
    const locPc = (loc as Record<string, unknown>).provinceCode;
    if (isValidProvinceCode(locPc)) {
      return locPc;
    }
  }
  const summary = rec.provinceSummary;
  if (summary !== null && typeof summary === "object") {
    const sumPc = (summary as Record<string, unknown>).provinceCode;
    if (isValidProvinceCode(sumPc)) {
      return sumPc;
    }
  }
  return null;
}

const TR_PROVINCE_NAME_TO_CODE: Readonly<Record<string, TrProvinceCode>> = Object.freeze({
  adana: "TR-01",
  adiyaman: "TR-02",
  afyonkarahisar: "TR-03",
  afyon: "TR-03",
  agri: "TR-04",
  amasya: "TR-05",
  ankara: "TR-06",
  antalya: "TR-07",
  artvin: "TR-08",
  aydin: "TR-09",
  balikesir: "TR-10",
  bilecik: "TR-11",
  bingol: "TR-12",
  bitlis: "TR-13",
  bolu: "TR-14",
  burdur: "TR-15",
  bursa: "TR-16",
  canakkale: "TR-17",
  cankiri: "TR-18",
  corum: "TR-19",
  denizli: "TR-20",
  diyarbakir: "TR-21",
  edirne: "TR-22",
  elazig: "TR-23",
  erzincan: "TR-24",
  erzurum: "TR-25",
  eskisehir: "TR-26",
  gaziantep: "TR-27",
  giresun: "TR-28",
  gumushane: "TR-29",
  hakkari: "TR-30",
  hatay: "TR-31",
  isparta: "TR-32",
  mersin: "TR-33",
  icel: "TR-33",
  istanbul: "TR-34",
  izmir: "TR-35",
  kars: "TR-36",
  kastamonu: "TR-37",
  kayseri: "TR-38",
  kirklareli: "TR-39",
  kirsehir: "TR-40",
  kocaeli: "TR-41",
  izmit: "TR-41",
  konya: "TR-42",
  kutahya: "TR-43",
  malatya: "TR-44",
  manisa: "TR-45",
  kahramanmaras: "TR-46",
  maras: "TR-46",
  mardin: "TR-47",
  mugla: "TR-48",
  mus: "TR-49",
  nevsehir: "TR-50",
  nigde: "TR-51",
  ordu: "TR-52",
  rize: "TR-53",
  sakarya: "TR-54",
  adapazari: "TR-54",
  samsun: "TR-55",
  siirt: "TR-56",
  sinop: "TR-57",
  sivas: "TR-58",
  tekirdag: "TR-59",
  tokat: "TR-60",
  trabzon: "TR-61",
  tunceli: "TR-62",
  sanliurfa: "TR-63",
  urfa: "TR-63",
  usak: "TR-64",
  van: "TR-65",
  yozgat: "TR-66",
  zonguldak: "TR-67",
  aksaray: "TR-68",
  bayburt: "TR-69",
  karaman: "TR-70",
  kirikkale: "TR-71",
  batman: "TR-72",
  sirnak: "TR-73",
  bartin: "TR-74",
  ardahan: "TR-75",
  igdir: "TR-76",
  yalova: "TR-77",
  karabuk: "TR-78",
  kilis: "TR-79",
  osmaniye: "TR-80",
  duzce: "TR-81"
});

/**
 * Infers a canonical `ProvinceCode` from location metadata when an explicit `provinceCode`
 * is present or derivable from `id`, `admin1`, `name`, or `countryCode`.
 * Returns `null` if the Turkish province cannot be unambiguously determined from metadata alone.
 */
export function inferProvinceCodeFromLocationMeta(
  loc?: {
    provinceCode?: unknown;
    id?: string;
    name?: string;
    admin1?: string;
    country?: string;
    countryCode?: string;
  } | null
): ProvinceCode | null {
  if (!loc) return null;
  if (isValidProvinceCode(loc.provinceCode)) {
    return loc.provinceCode;
  }

  if (loc.id) {
    const idPrefix = parseProvinceFromCacheKey(loc.id);
    if (idPrefix) return idPrefix;

    const idNorm = normalizeTrToken(loc.id);
    const trPlateMatch = idNorm.match(
      /(?:^|[^a-z0-9])tr[-_](0[1-9]|[1-7][0-9]|8[01])(?=$|[^0-9a-z])/
    );
    if (trPlateMatch) {
      const candidate = `TR-${trPlateMatch[1]}` as ProvinceCode;
      if (isTrProvinceCode(candidate)) return candidate;
    }
    if (idNorm === "bursa-tr" || idNorm.startsWith("bursa-")) {
      return "TR-16";
    }
    const idFirstToken = idNorm.split(/[-_]/)[0] ?? "";
    if (idFirstToken && TR_PROVINCE_NAME_TO_CODE[idFirstToken] && idNorm.endsWith("-tr")) {
      return TR_PROVINCE_NAME_TO_CODE[idFirstToken];
    }
  }

  const cc = (loc.countryCode ?? "").trim().toUpperCase();
  if (cc.length > 0 && cc !== "TR") {
    return "GLOBAL";
  }

  if (loc.country) {
    const cNorm = normalizeTrToken(loc.country);
    if (
      cNorm.length > 0 &&
      cNorm !== "turkiye" &&
      cNorm !== "turkey" &&
      cNorm !== "tr" &&
      cNorm !== "koordinat"
    ) {
      return "GLOBAL";
    }
  }

  if (loc.admin1) {
    const adminNorm = normalizeTrToken(loc.admin1);
    if (adminNorm.includes("wmo 17116") || adminNorm.includes("bursa")) {
      return "TR-16";
    }
    const tokens = adminNorm.split(/[^a-z0-9]+/).filter(Boolean);
    for (const tok of tokens) {
      const mapped = TR_PROVINCE_NAME_TO_CODE[tok];
      if (mapped) return mapped;
    }
  }

  if (loc.name) {
    const nameNorm = normalizeTrToken(loc.name);
    if (TR_PROVINCE_NAME_TO_CODE[nameNorm]) {
      return TR_PROVINCE_NAME_TO_CODE[nameNorm];
    }
  }

  return null;
}

/**
 * Province-partitioned (`Map<ProvinceCode, Map<SubKey, Entry>>`), singleflight-coalesced,
 * clone-on-read/write server memory cache with zero cross-province LRU eviction.
 *
 * Guarantees:
 *  - Every `ProvinceCode` (`TR-01`..`TR-81` and `GLOBAL`) has its own completely independent
 *    LRU bucket. Querying 39 districts in `TR-34` Istanbul (or flooding all 80 provinces)
 *    NEVER evicts a single entry from `TR-16` Bursa, `TR-06` Ankara, or any other province.
 *  - `TR-16` (Bursa) has dedicated pinned capacity (`bursaMaxEntries`) plus key-level and
 *    payload-level cross-province locks preventing `TR-XX` / `GLOBAL` contamination.
 *  - Internal records are deep-cloned and `Object.freeze`-sealed on write; reads return
 *    fresh isolated clones (`structuredClone` by default, or `"shallow"` / `"deep-freeze"`).
 *  - Concurrent identical requests share a single upstream execution (`singleflight`) while
 *    each awaiting caller receives an independent isolated copy.
 */
export class BoundedSingleflightCache<T> {
  private readonly partitions = new Map<ProvinceCode, Map<string, InternalCacheRecord<T>>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly maxEntriesPerProvince: number;
  private readonly bursaMaxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly defaultStaleMs: number;
  private readonly pinnedProvinces: ReadonlySet<ProvinceCode>;
  private readonly cloneMode: CacheIsolationCloneMode;
  private readonly freezeReturnedValues: boolean;

  constructor(options: BoundedSingleflightCacheOptions = {}) {
    const perNsCap = options.maxEntriesPerProvince ?? options.maxEntriesPerNamespace ?? 64;
    this.maxEntriesPerProvince = Math.max(1, perNsCap);
    this.bursaMaxEntries = Math.max(1, options.bursaMaxEntries ?? 128);
    const liveTtl = options.defaultTtlMs ?? options.ttlMs ?? 5 * 60 * 1000;
    this.defaultTtlMs = Math.max(1, liveTtl);
    const staleWindow = options.defaultStaleMs ?? options.staleMs ?? 24 * 3600 * 1000;
    this.defaultStaleMs = Math.max(this.defaultTtlMs, staleWindow);
    this.pinnedProvinces = new Set<ProvinceCode>(options.pinnedProvinces ?? ["TR-16"]);
    this.cloneMode = options.cloneMode ?? "structured";
    this.freezeReturnedValues =
      options.freezeReturnedValues === true || this.cloneMode === "deep-freeze";
  }

  private assertProvince(provinceCode: ProvinceCode): void {
    if (!isValidProvinceCode(provinceCode)) {
      throw new Error(`[ZeroBleed] Invalid provinceCode "${String(provinceCode)}"`);
    }
  }

  private assertPayloadMatchesProvince(provinceCode: ProvinceCode, value: T): void {
    const embeddedPc = extractEmbeddedPayloadProvince(value);
    if (embeddedPc !== null && embeddedPc !== provinceCode) {
      throw new Error(
        `[ZeroBleed] Cross-province payload mismatch: value tagged "${embeddedPc}" cannot enter/leave partition "${provinceCode}"`
      );
    }
  }

  /**
   * Validates that `rawKey` is allowed in `provinceCode` and extracts the canonical `subKey`
   * stored inside `partitions.get(provinceCode)` (`Map<SubKey, InternalCacheRecord<T>>`).
   */
  private resolveValidatedKey(
    provinceCode: ProvinceCode,
    rawKey: string
  ): { subKey: string; externalKey: string } {
    this.assertProvince(provinceCode);

    if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
      throw new Error(
        `[ZeroBleed] Empty or invalid cache key cannot access partition "${provinceCode}"`
      );
    }

    if (rawKey === provinceCode) {
      return { subKey: "__root__", externalKey: rawKey };
    }

    if (isValidProvinceCode(rawKey)) {
      throw new Error(
        `[ZeroBleed] Cross-province key mismatch: key "${rawKey}" cannot access partition "${provinceCode}"`
      );
    }

    const pipeIdx = rawKey.indexOf("|");
    const head = pipeIdx >= 0 ? rawKey.slice(0, pipeIdx) : rawKey;

    // 1. Composite `${ns}::${subKey}` key -> enforce exact boundary via `assertProvinceKeyMatch`
    if (head.includes(NAMESPACE_CACHE_DELIMITER)) {
      assertProvinceKeyMatch(provinceCode, rawKey);
      const subKey = rawKey.slice(provinceCode.length + NAMESPACE_CACHE_DELIMITER.length);
      return {
        subKey: subKey.length > 0 ? subKey : "__root__",
        externalKey: rawKey
      };
    }

    // 2. Single-colon key: either legacy `${ns}:${rest}` or potential malformed/foreign prefix
    const colonIdx = head.indexOf(":");
    if (colonIdx >= 0) {
      const prefix = head.slice(0, colonIdx);
      if (prefix === provinceCode) {
        assertProvinceKeyMatch(provinceCode, rawKey);
        const subKey = rawKey.slice(provinceCode.length + 1);
        return {
          subKey: subKey.length > 0 ? subKey : "__root__",
          externalKey: rawKey
        };
      }
      if (
        colonIdx === 0 ||
        isValidProvinceCode(prefix) ||
        /^(?:tr[-_]?\d*|global(?:[_-].*)?|bursa(?:[_-].*)?)$/i.test(prefix)
      ) {
        throw new Error(
          `[ZeroBleed] Cross-province key mismatch: key "${rawKey}" cannot access partition "${provinceCode}"`
        );
      }
      // Generic unprefixed subKey containing a non-province colon (e.g. "tile:8/148/96")
      return {
        subKey: rawKey,
        externalKey: `${provinceCode}${NAMESPACE_CACHE_DELIMITER}${rawKey}`
      };
    }

    // 3. Unprefixed `subKey` (e.g. from `buildLocationCacheSubKey`)
    assertSubKeyHasNoConflictingProvinceTag(provinceCode, head, rawKey);
    return {
      subKey: rawKey,
      externalKey: `${provinceCode}${NAMESPACE_CACHE_DELIMITER}${rawKey}`
    };
  }

  private maxCapFor(provinceCode: ProvinceCode): number {
    return provinceCode === "TR-16" ? this.bursaMaxEntries : this.maxEntriesPerProvince;
  }

  private prepareStoredValue(value: T): T {
    const cloned = cloneIsolatedValue(value, this.cloneMode);
    if (this.cloneMode !== "none") {
      deepFreezeValue(cloned);
    }
    return cloned;
  }

  private prepareReturnedValue(storedValue: T): T {
    const out = cloneIsolatedValue(storedValue, this.cloneMode);
    if (this.freezeReturnedValues) {
      return deepFreezeValue(out);
    }
    return out;
  }

  private sweepExpiredInBucket(
    subMap: Map<string, InternalCacheRecord<T>>,
    nowMs: number
  ): void {
    for (const [k, rec] of subMap.entries()) {
      if (rec.staleUntilMs <= nowMs) {
        subMap.delete(k);
      }
    }
  }

  get(provinceCode: ProvinceCode, key: string, nowMs = Date.now()): T | null {
    const meta = this.getWithMeta(provinceCode, key, nowMs, false);
    return meta ? meta.value : null;
  }

  getWithMeta(
    provinceCode: ProvinceCode,
    key: string,
    nowMs = Date.now(),
    allowStale = false
  ): CacheEntryMetadata<T> | null {
    const { subKey } = this.resolveValidatedKey(provinceCode, key);

    const subMap = this.partitions.get(provinceCode);
    if (!subMap) return null;

    const record = subMap.get(subKey);
    if (!record) return null;

    if (record.provinceCode !== provinceCode) {
      subMap.delete(subKey);
      throw new Error(
        `[ZeroBleed] Partition integrity violation in "${provinceCode}" for subKey "${subKey}"`
      );
    }
    this.assertPayloadMatchesProvince(provinceCode, record.value);

    if (record.staleUntilMs <= nowMs) {
      subMap.delete(subKey);
      if (subMap.size === 0 && !this.pinnedProvinces.has(provinceCode)) {
        this.partitions.delete(provinceCode);
      }
      return null;
    }

    const isFresh = record.expiresAtMs > nowMs;
    if (!isFresh && !allowStale) {
      return null;
    }

    // Refresh LRU order strictly within this province's isolated bucket (zero cross-province touch)
    subMap.delete(subKey);
    subMap.set(subKey, record);

    return {
      value: this.prepareReturnedValue(record.value),
      isStale: !isFresh,
      cachedAtMs: record.cachedAtMs,
      expiresAtMs: record.expiresAtMs,
      staleUntilMs: record.staleUntilMs,
      provinceCode: record.provinceCode,
      key: record.key,
      subKey: record.subKey
    };
  }

  set(
    provinceCode: ProvinceCode,
    key: string,
    value: T,
    opts?: { ttlMs?: number; staleMs?: number; nowMs?: number }
  ): void {
    const { subKey, externalKey } = this.resolveValidatedKey(provinceCode, key);
    this.assertPayloadMatchesProvince(provinceCode, value);

    const nowMs = opts?.nowMs ?? Date.now();
    const ttlMs = Math.max(1, opts?.ttlMs ?? this.defaultTtlMs);
    const staleMs = Math.max(ttlMs, opts?.staleMs ?? this.defaultStaleMs);

    let subMap = this.partitions.get(provinceCode);
    if (!subMap) {
      subMap = new Map<string, InternalCacheRecord<T>>();
      this.partitions.set(provinceCode, subMap);
    }

    if (subMap.has(subKey)) {
      subMap.delete(subKey);
    }

    const cap = this.maxCapFor(provinceCode);
    if (subMap.size >= cap) {
      this.sweepExpiredInBucket(subMap, nowMs);
    }
    // Evict strictly inside THIS province's independent LRU bucket (zero cross-province eviction!)
    while (subMap.size >= cap) {
      const oldestSubKey = subMap.keys().next().value;
      if (oldestSubKey === undefined) break;
      subMap.delete(oldestSubKey);
    }

    subMap.set(subKey, {
      value: this.prepareStoredValue(value),
      cachedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      staleUntilMs: nowMs + staleMs,
      provinceCode,
      key: externalKey,
      subKey
    });
  }

  async getOrFetch(
    provinceCode: ProvinceCode,
    key: string,
    fetcher: () => Promise<T>,
    opts?: {
      ttlMs?: number;
      staleMs?: number;
      nowMs?: number;
      bypassCache?: boolean;
    }
  ): Promise<T> {
    const { subKey, externalKey } = this.resolveValidatedKey(provinceCode, key);

    if (!opts?.bypassCache) {
      const hit = this.get(provinceCode, externalKey, opts?.nowMs ?? Date.now());
      if (hit !== null) {
        return hit;
      }
    }

    const flightKey = `${provinceCode}${NAMESPACE_CACHE_DELIMITER}${subKey}`;
    const existingFlight = this.inFlight.get(flightKey);
    if (existingFlight) {
      const shared = await existingFlight;
      return this.prepareReturnedValue(shared);
    }

    const promise = (async () => {
      const freshValue = await fetcher();
      this.assertPayloadMatchesProvince(provinceCode, freshValue);
      this.set(provinceCode, externalKey, freshValue, {
        ttlMs: opts?.ttlMs,
        staleMs: opts?.staleMs,
        nowMs: opts?.nowMs ?? Date.now()
      });
      return freshValue;
    })();

    this.inFlight.set(flightKey, promise);
    try {
      const resolved = await promise;
      return this.prepareReturnedValue(resolved);
    } finally {
      this.inFlight.delete(flightKey);
    }
  }

  getByLocation(
    provinceCode: ProvinceCode,
    params: LocationCacheSubKeyParams,
    nowMs = Date.now()
  ): T | null {
    const compositeKey = buildStrictLocationNamespacedKey({
      ...params,
      provinceCode
    });
    return this.get(provinceCode, compositeKey, nowMs);
  }

  setByLocation(
    provinceCode: ProvinceCode,
    params: LocationCacheSubKeyParams,
    value: T,
    opts?: { ttlMs?: number; staleMs?: number; nowMs?: number }
  ): string {
    const compositeKey = buildStrictLocationNamespacedKey({
      ...params,
      provinceCode
    });
    this.set(provinceCode, compositeKey, value, opts);
    return compositeKey;
  }

  async getOrFetchByLocation(
    provinceCode: ProvinceCode,
    params: LocationCacheSubKeyParams,
    fetcher: () => Promise<T>,
    opts?: {
      ttlMs?: number;
      staleMs?: number;
      nowMs?: number;
      bypassCache?: boolean;
    }
  ): Promise<T> {
    const compositeKey = buildStrictLocationNamespacedKey({
      ...params,
      provinceCode
    });
    return this.getOrFetch(provinceCode, compositeKey, fetcher, opts);
  }

  has(provinceCode: ProvinceCode, key: string, nowMs = Date.now()): boolean {
    this.assertProvince(provinceCode);
    const subMap = this.partitions.get(provinceCode);
    if (!subMap) return false;
    try {
      const { subKey } = this.resolveValidatedKey(provinceCode, key);
      const rec = subMap.get(subKey);
      return Boolean(rec && rec.expiresAtMs > nowMs);
    } catch {
      return false;
    }
  }

  delete(provinceCode: ProvinceCode, key: string): boolean {
    const { subKey } = this.resolveValidatedKey(provinceCode, key);
    const subMap = this.partitions.get(provinceCode);
    if (!subMap) return false;
    const deleted = subMap.delete(subKey);
    if (subMap.size === 0 && !this.pinnedProvinces.has(provinceCode)) {
      this.partitions.delete(provinceCode);
    }
    return deleted;
  }

  clearProvince(provinceCode: ProvinceCode): void {
    this.assertProvince(provinceCode);
    this.partitions.delete(provinceCode);
  }

  clearNamespace(provinceCode: ProvinceCode): void {
    this.clearProvince(provinceCode);
  }

  clearAll(opts?: { preservePinned?: boolean }): void {
    if (opts?.preservePinned) {
      for (const pc of Array.from(this.partitions.keys())) {
        if (!this.pinnedProvinces.has(pc)) {
          this.partitions.delete(pc);
        }
      }
      return;
    }
    this.partitions.clear();
    this.inFlight.clear();
  }

  sizeForProvince(provinceCode: ProvinceCode): number {
    this.assertProvince(provinceCode);
    return this.partitions.get(provinceCode)?.size ?? 0;
  }

  sizeForNamespace(provinceCode: ProvinceCode): number {
    return this.sizeForProvince(provinceCode);
  }

  totalSize(): number {
    let total = 0;
    for (const subMap of this.partitions.values()) {
      total += subMap.size;
    }
    return total;
  }

  keysForProvince(provinceCode: ProvinceCode): string[] {
    this.assertProvince(provinceCode);
    const subMap = this.partitions.get(provinceCode);
    if (!subMap) return [];
    return Array.from(subMap.values(), (rec) => rec.key);
  }

  activeProvinces(): ProvinceCode[] {
    return Array.from(this.partitions.keys());
  }

  inFlightCount(): number {
    return this.inFlight.size;
  }
}

/**
 * Alias class for `BoundedSingleflightCache` providing identical per-namespace LRU bucket
 * isolation, `subKey` district/elevation separation, and `TR-16` Bursa vault protection.
 */
export class NamespacedMemoryCache<T> extends BoundedSingleflightCache<T> {}
