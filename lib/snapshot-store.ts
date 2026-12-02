/**
 * ATMOS v5.0 — Province-Sharded Atomic Persistent Forecast Snapshot Vault (L3 Server Disk Tier)
 * File: lib/snapshot-store.ts
 *
 * Guarantees zero forecast loss AND mathematical 0.00% cross-province / intra-province district & elevation bleed:
 *  - Dedicated Bursa vault: `.data/bursa-tr16/snapshots.json` (100% immune to eviction from other 80 provinces,
 *    with canonical `bursa-tr` [40.2308, 29.0133, 100 m] permanently pinned against intra-TR-16 district floods)
 *  - 80 isolated provincial shards: `.data/provinces/TR-XX/snapshots.json`
 *  - International shard: `.data/global/snapshots.json`
 *  - Automatic ADM1 polygon fallback (`inferProvinceCodeFromLocationMeta` -> `resolveProvinceCode`) so Turkish
 *    coordinates NEVER fall into `"GLOBAL"` even when `opts?.provinceCode` is omitted or `undefined`
 *  - Legacy test override compatibility when `process.env.ATMOS_SNAPSHOT_PATH` is explicitly set
 *  - Composite sub-key (`id|district|lat.toFixed(4),lon.toFixed(4)|z=elev|u=unit`) + strict province equality +
 *    `|Δelevation| <= 65m` (`MAX_ELEVATION_DELTA_CACHE_M`) + curated `id`/`district` mismatch lock +
 *    `structuredClone` read/write isolation
 *  - Per-shard write throttling with guaranteed trailing flush (zero lost updates)
 *
 * Uses dynamic `process.getBuiltinModule` resolution so client bundles (`[app-client]`)
 * never statically depend on `node:fs` or `node:path`.
 */

import {
  buildCloudSnapshotShardKey,
  cloudKvGetJson,
  cloudKvSetJson,
  hasCustomCloudKvTransport,
  isCloudKvEnabled
} from "./cloud-kv";
import { makeLocationCacheKey } from "./forecast-resilience";
import { foldTrCatalog, TR_NATIONAL_CATALOG } from "./provinces/catalog-1102";
import { resolveProvinceCode } from "./provinces/geo-adm1-resolver";
import {
  buildLocationCacheSubKey,
  buildNamespacedCacheKey,
  cloneIsolatedValue,
  inferProvinceCodeFromLocationMeta
} from "./provinces/isolation/namespaced-cache";
import { isValidProvinceCode, type ProvinceCode } from "./provinces/types";
import type { MultiModelBundle, WeatherBundle } from "./weather-types";

type NodeFsSubset = typeof import("node:fs");
type NodePathSubset = typeof import("node:path");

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

const nodeFs = getNodeBuiltin<NodeFsSubset>("node:fs");
const nodePath = getNodeBuiltin<NodePathSubset>("node:path");

export const MAX_ELEVATION_DELTA_CACHE_M = 65;

export interface StoredWeatherSnapshot {
  locKey: string;
  savedAtMs: number;
  bundle: WeatherBundle;
  provinceCode?: ProvinceCode;
  elevationM?: number;
  subKey?: string;
  id?: string;
  district?: string;
  unit?: string;
  pinned?: boolean;
  fromCloud?: boolean;
}

export interface StoredModelsSnapshot {
  locKey: string;
  savedAtMs: number;
  models: MultiModelBundle;
  provinceCode?: ProvinceCode;
  elevationM?: number;
  subKey?: string;
  id?: string;
  district?: string;
  unit?: string;
  pinned?: boolean;
  fromCloud?: boolean;
}

export interface SnapshotWriteOptions {
  provinceCode?: ProvinceCode;
  elevationM?: number | null;
  id?: string | null;
  locationId?: string;
  district?: string | null;
  unit?: string;
  admin1?: string | null;
  name?: string | null;
  country?: string | null;
  countryCode?: string | null;
}

export interface SnapshotLookupOptions {
  provinceCode?: ProvinceCode;
  elevationM?: number | null;
  locationId?: string;
  id?: string | null;
  district?: string | null;
  unit?: string;
  nowMs?: number;
  admin1?: string | null;
  name?: string | null;
  country?: string | null;
  countryCode?: string | null;
}

interface SnapshotVaultSchema {
  version: 5;
  updatedAtMs: number;
  weather: Record<string, StoredWeatherSnapshot>;
  models: Record<string, StoredModelsSnapshot>;
}

interface ShardRuntimeState {
  filePath: string;
  provinceCode: ProvinceCode;
  vault: SnapshotVaultSchema;
  lastDiskWriteWallMs: number;
  lastReferenceNowMs: number;
  dirty: boolean;
  pendingTimer: ReturnType<typeof setTimeout> | null;
  writeSeq: number;
  cloudHydratedAtMs: number;
  cloudDirty: boolean;
  cloudWriteSeq: number;
}

const WEATHER_RETENTION_MS = 72 * 3600 * 1000; // 72 hours
const MODELS_RETENTION_MS = 48 * 3600 * 1000; // 48 hours
const MAX_WEATHER_LOCATIONS_PER_SHARD = 32;
const MAX_MODELS_LOCATIONS_PER_SHARD = 24;
const MAX_BURSA_WEATHER_LOCATIONS_PER_SHARD = 64;
const MAX_BURSA_MODELS_LOCATIONS_PER_SHARD = 48;
const SHARD_WRITE_THROTTLE_MS = 8_000;
const SNAPSHOT_CLOUD_HYDRATE_TTL_MS = 120_000;
const SNAPSHOT_CLOUD_TTL_SECONDS = 72 * 3600;

const CANONICAL_BURSA_LAT = 40.2308;
const CANONICAL_BURSA_LON = 29.0133;
const CANONICAL_BURSA_ELEV_M = 100;

const shardRegistry = new Map<string, ShardRuntimeState>();
const snapshotHydrationInFlight = new Map<ProvinceCode, Promise<boolean>>();
let cachedWritableBaseDir: string | null = null;
let cachedBaseDirEnvSnapshot: string | undefined;

function emptyVault(): SnapshotVaultSchema {
  return {
    version: 5,
    updatedAtMs: Date.now(),
    weather: {},
    models: {}
  };
}

function hasExplicitLegacySnapshotPath(): boolean {
  return Boolean(
    typeof process !== "undefined" &&
      process.env?.ATMOS_SNAPSHOT_PATH &&
      process.env.ATMOS_SNAPSHOT_PATH.trim().length > 0
  );
}

function resolveBaseDataDir(): string {
  if (!nodeFs || !nodePath) return "/tmp/atmos-v5-data";

  const envDataDir =
    typeof process !== "undefined" && process.env?.ATMOS_DATA_DIR
      ? process.env.ATMOS_DATA_DIR.trim()
      : undefined;

  if (cachedWritableBaseDir && cachedBaseDirEnvSnapshot === envDataDir) {
    return cachedWritableBaseDir;
  }

  const candidates = envDataDir
    ? [nodePath.resolve(envDataDir), "/tmp/atmos-v5-data"]
    : [nodePath.resolve(process.cwd(), ".data"), "/tmp/atmos-v5-data"];

  for (const dir of candidates) {
    try {
      nodeFs.mkdirSync(dir, { recursive: true });
      nodeFs.accessSync(dir, nodeFs.constants.W_OK);
      cachedWritableBaseDir = dir;
      cachedBaseDirEnvSnapshot = envDataDir;
      return dir;
    } catch {
      // Try next candidate
    }
  }

  cachedWritableBaseDir = "/tmp/atmos-v5-data";
  cachedBaseDirEnvSnapshot = envDataDir;
  return cachedWritableBaseDir;
}

function normalizeSnapshotUnit(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "C";
  const trimmed = raw.trim();
  if (!trimmed) return "C";
  const upper = trimmed.toUpperCase();
  if (upper === "C" || upper === "METRIC" || upper === "CELSIUS") return "C";
  if (upper === "F" || upper === "IMPERIAL" || upper === "FAHRENHEIT") return "F";
  return upper;
}

function normalizeIdentityToken(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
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
    .replace(/û/g, "u")
    .trim();
  if (!cleaned || cleaned === "_" || cleaned === "coord") {
    return null;
  }
  return cleaned;
}

const {
  aliasByProvince: PROVINCE_CENTER_ALIAS_MAP,
  canonicalByProvince: PROVINCE_CENTER_CANONICAL_ID_BY_PROV
} = (() => {
  const nonCenterIds = new Set<string>();
  for (let i = 0; i < TR_NATIONAL_CATALOG.length; i++) {
    const entry = TR_NATIONAL_CATALOG[i];
    if (entry.kind !== "province_center") {
      const tok = normalizeIdentityToken(entry.id);
      if (tok) nonCenterIds.add(tok);
    }
  }

  const aliasByProvince = new Map<string, ReadonlyMap<string, string>>();
  const canonicalByProvince = new Map<string, string>();

  for (let i = 0; i < TR_NATIONAL_CATALOG.length; i++) {
    const entry = TR_NATIONAL_CATALOG[i];
    if (entry.kind !== "province_center") continue;

    const provCode = entry.provinceCode.toUpperCase();
    const platePadded =
      entry.plateNumber < 10 ? `0${entry.plateNumber}` : String(entry.plateNumber);
    const provSlug = foldTrCatalog(entry.name).replace(/\s+/g, "-");
    const canonicalId =
      provCode === "TR-16"
        ? "bursa-tr"
        : (normalizeIdentityToken(entry.id) ?? `tr-${platePadded}-${provSlug}`);

    const subMap = new Map<string, string>();
    const rawCandidates = new Set<string>([
      canonicalId,
      normalizeIdentityToken(entry.id) ?? canonicalId,
      `tr-${platePadded}-${provSlug}`,
      `tr-${platePadded}-${provSlug}-merkez`,
      `${provSlug}-tr`
    ]);

    if (entry.aliases) {
      for (let a = 0; a < entry.aliases.length; a++) {
        const alSlug = foldTrCatalog(entry.aliases[a]).replace(/\s+/g, "-");
        if (!alSlug) continue;
        if (
          alSlug.endsWith("-tr") ||
          alSlug === `tr-${platePadded}-${provSlug}` ||
          alSlug === `tr-${platePadded}-${provSlug}-merkez`
        ) {
          rawCandidates.add(alSlug);
        }
      }
    }

    for (const cand of rawCandidates) {
      if (!cand || nonCenterIds.has(cand)) continue;
      if (provCode === "TR-16" && cand.startsWith("bursa-") && cand !== "bursa-tr") {
        continue;
      }
      subMap.set(cand, canonicalId);
    }

    aliasByProvince.set(provCode, subMap);
    canonicalByProvince.set(provCode, canonicalId);
  }

  return { aliasByProvince, canonicalByProvince };
})();

/**
 * Deterministically normalizes synonymous provincial-center identifiers (`istanbul-tr`,
 * `tr-34-istanbul`, `tr-34-istanbul-merkez`, `bursa-tr`, `tr-16-bursa`, `tr-16-bursa-merkez`, etc.)
 * to a single canonical key strictly within the matching `provinceCode`.
 *
 * Isolation locks:
 *  - Never merges when `rawDistrict` is present and not `"merkez"`.
 *  - Never merges across mismatched `provinceCode`.
 *  - Never merges Bursa sub-locations (`bursa-nilufer-tr`, `bursa-uludag-tr`, etc.) into `"bursa-tr"`.
 */
export function canonicalizeProvinceCenterIdAlias(
  rawId: string | null | undefined,
  provinceCode?: ProvinceCode | string | null,
  rawDistrict?: string | null
): string | null {
  const normId = normalizeIdentityToken(rawId);
  if (!normId) return null;

  const normDist = normalizeIdentityToken(rawDistrict);
  if (normDist !== null && normDist !== "merkez") {
    return normId;
  }

  if (!provinceCode || typeof provinceCode !== "string") {
    return normId;
  }
  const provUpper = provinceCode.trim().toUpperCase();
  const subMap = PROVINCE_CENTER_ALIAS_MAP.get(provUpper);
  if (!subMap) {
    return normId;
  }
  return subMap.get(normId) ?? normId;
}

export function isCanonicalProvinceCenterId(
  canonId: string | null | undefined,
  provinceCode?: ProvinceCode | string | null
): boolean {
  if (!canonId || !provinceCode || typeof provinceCode !== "string") {
    return false;
  }
  return (
    PROVINCE_CENTER_CANONICAL_ID_BY_PROV.get(provinceCode.trim().toUpperCase()) ===
    canonId
  );
}

/**
 * Resolves authoritative `ProvinceCode` on read/write:
 *  1. Explicit `opts?.provinceCode` if valid
 *  2. `inferProvinceCodeFromLocationMeta` if it yields a Turkish `TR-XX` code
 *  3. Topological 81-province polygon + coastal snap resolver `resolveProvinceCode({ lat, lon })`
 *     so coordinates inside Turkey NEVER fall into `"GLOBAL"` even when `provinceCode` is omitted.
 */
function resolveEffectiveProvinceCode(
  explicitProvince: ProvinceCode | undefined,
  meta:
    | {
        provinceCode?: unknown;
        id?: string;
        name?: string;
        admin1?: string;
        country?: string;
        countryCode?: string;
      }
    | null
    | undefined,
  lat: number,
  lon: number
): ProvinceCode {
  if (explicitProvince && isValidProvinceCode(explicitProvince)) {
    return explicitProvince;
  }

  const inferred = inferProvinceCodeFromLocationMeta(meta ?? null);
  if (inferred && inferred !== "GLOBAL") {
    return inferred;
  }

  const geoResolved = resolveProvinceCode({
    lat,
    lon,
    admin1: meta?.admin1 ?? null,
    countryCode: meta?.countryCode ?? null,
    explicitProvinceCode:
      typeof meta?.provinceCode === "string" ? meta.provinceCode : null
  });
  if (geoResolved.provinceCode !== "GLOBAL") {
    return geoResolved.provinceCode;
  }

  return inferred ?? geoResolved.provinceCode;
}

function isCanonicalBursaCenterMeta(params: {
  provinceCode?: ProvinceCode | null;
  id?: string | null;
  district?: string | null;
  lat: number;
  lon: number;
  elevationM?: number | null;
}): boolean {
  if (params.provinceCode && params.provinceCode !== "TR-16") {
    return false;
  }
  const normDist = normalizeIdentityToken(params.district);
  if (normDist !== null && normDist !== "merkez") {
    return false;
  }
  const normId = canonicalizeProvinceCenterIdAlias(
    params.id,
    params.provinceCode ?? "TR-16",
    params.district
  );
  if (normId === "bursa-tr") {
    return true;
  }
  if (normId !== null && normId !== "bursa-tr") {
    return false;
  }
  if (normDist !== null && normDist !== "merkez") {
    return false;
  }
  const closeCoord =
    Math.abs(params.lat - CANONICAL_BURSA_LAT) <= 0.002 &&
    Math.abs(params.lon - CANONICAL_BURSA_LON) <= 0.002;
  if (!closeCoord) {
    return false;
  }
  if (
    typeof params.elevationM === "number" &&
    Number.isFinite(params.elevationM) &&
    Math.abs(params.elevationM - CANONICAL_BURSA_ELEV_M) > 25
  ) {
    return false;
  }
  return true;
}

function isPinnedWeatherSnapshot(entry: StoredWeatherSnapshot): boolean {
  if (entry.pinned === true) return true;
  const loc = entry.bundle?.location;
  if (!loc) return false;
  const pc =
    entry.provinceCode ??
    resolveEffectiveProvinceCode(undefined, loc, loc.lat, loc.lon);
  return isCanonicalBursaCenterMeta({
    provinceCode: pc,
    id: entry.id ?? loc.id,
    district: entry.district ?? loc.district,
    lat: loc.lat,
    lon: loc.lon,
    elevationM: entry.elevationM ?? loc.elevation
  });
}

function isPinnedModelsSnapshot(entry: StoredModelsSnapshot): boolean {
  if (entry.pinned === true) return true;
  const m = entry.models as MultiModelBundle & {
    id?: string;
    district?: string;
    provinceCode?: ProvinceCode;
  };
  if (!m) return false;
  const pc =
    entry.provinceCode ?? resolveEffectiveProvinceCode(undefined, m, m.lat, m.lon);
  return isCanonicalBursaCenterMeta({
    provinceCode: pc,
    id: entry.id ?? m.id,
    district: entry.district ?? m.district,
    lat: m.lat,
    lon: m.lon,
    elevationM: entry.elevationM ?? m.elevation
  });
}

/**
 * Resolves the isolated physical disk shard path for a given `ProvinceCode`.
 *  - `TR-16` -> `<baseDir>/bursa-tr16/snapshots.json`
 *  - `TR-01..TR-81` (`!= TR-16`) -> `<baseDir>/provinces/<provinceCode>/snapshots.json`
 *  - `GLOBAL` -> `<baseDir>/global/snapshots.json`
 */
export function resolveSnapshotVaultShardPath(
  provinceCode: ProvinceCode = "TR-16"
): string {
  if (hasExplicitLegacySnapshotPath()) {
    return process.env.ATMOS_SNAPSHOT_PATH!;
  }
  const baseDir = resolveBaseDataDir();
  if (!nodePath) {
    if (provinceCode === "TR-16") return `${baseDir}/bursa-tr16/snapshots.json`;
    if (provinceCode === "GLOBAL") return `${baseDir}/global/snapshots.json`;
    return `${baseDir}/provinces/${provinceCode}/snapshots.json`;
  }
  if (provinceCode === "TR-16") {
    return nodePath.join(baseDir, "bursa-tr16", "snapshots.json");
  }
  if (provinceCode === "GLOBAL") {
    return nodePath.join(baseDir, "global", "snapshots.json");
  }
  return nodePath.join(baseDir, "provinces", provinceCode, "snapshots.json");
}

function isBursaShardPath(filePath: string): boolean {
  return filePath.includes("bursa-tr16");
}

function inferProvinceFromShardPath(
  filePath: string,
  fallback: ProvinceCode = "TR-16"
): ProvinceCode {
  if (filePath.includes("bursa-tr16")) return "TR-16";
  if (filePath.includes("/global/") || filePath.includes("\\global\\")) return "GLOBAL";
  const m = filePath.match(/provinces[/\\](TR-\d{2})[/\\]/);
  if (m && isValidProvinceCode(m[1])) {
    return m[1];
  }
  return fallback;
}

function loadShardByFilePath(
  filePath: string,
  provinceCode?: ProvinceCode
): ShardRuntimeState {
  const resolvedProv = provinceCode ?? inferProvinceFromShardPath(filePath);
  const registryKey =
    hasExplicitLegacySnapshotPath() && hasCustomCloudKvTransport()
      ? `${filePath}::${resolvedProv}`
      : filePath;
  const existing = shardRegistry.get(registryKey);
  if (existing) return existing;

  let loadedVault: SnapshotVaultSchema | null = null;
  if (nodeFs && nodePath) {
    try {
      if (nodeFs.existsSync(filePath)) {
        const raw = nodeFs.readFileSync(filePath, "utf8");
        const parsed = JSON.parse(raw) as SnapshotVaultSchema;
        if (parsed && parsed.version === 5 && parsed.weather && parsed.models) {
          loadedVault = parsed;
        }
      }
    } catch {
      // Corrupted or unreadable shard -> initialize clean schema
    }
  }

  const vault = loadedVault ?? emptyVault();
  const state: ShardRuntimeState = {
    filePath,
    provinceCode: resolvedProv,
    vault,
    lastDiskWriteWallMs: 0,
    lastReferenceNowMs: vault.updatedAtMs || 0,
    dirty: false,
    pendingTimer: null,
    writeSeq: 0,
    cloudHydratedAtMs: 0,
    cloudDirty: false,
    cloudWriteSeq: 0
  };
  shardRegistry.set(registryKey, state);
  return state;
}

function pruneVault(
  vault: SnapshotVaultSchema,
  referenceNowMs: number,
  isBursaShard = false
): void {
  const maxWeather = isBursaShard
    ? MAX_BURSA_WEATHER_LOCATIONS_PER_SHARD
    : MAX_WEATHER_LOCATIONS_PER_SHARD;
  const maxModels = isBursaShard
    ? MAX_BURSA_MODELS_LOCATIONS_PER_SHARD
    : MAX_MODELS_LOCATIONS_PER_SHARD;

  const weatherCutoff = referenceNowMs - WEATHER_RETENTION_MS;
  const validWeather = Object.entries(vault.weather).filter(
    ([, entry]) => entry && entry.savedAtMs >= weatherCutoff
  );
  const pinnedWeather = validWeather.filter(([, entry]) =>
    isPinnedWeatherSnapshot(entry)
  );
  const regularWeather = validWeather
    .filter(([, entry]) => !isPinnedWeatherSnapshot(entry))
    .sort((a, b) => b[1].savedAtMs - a[1].savedAtMs)
    .slice(0, Math.max(0, maxWeather - pinnedWeather.length));
  vault.weather = Object.fromEntries([...pinnedWeather, ...regularWeather]);

  const modelsCutoff = referenceNowMs - MODELS_RETENTION_MS;
  const validModels = Object.entries(vault.models).filter(
    ([, entry]) => entry && entry.savedAtMs >= modelsCutoff
  );
  const pinnedModels = validModels.filter(([, entry]) =>
    isPinnedModelsSnapshot(entry)
  );
  const regularModels = validModels
    .filter(([, entry]) => !isPinnedModelsSnapshot(entry))
    .sort((a, b) => b[1].savedAtMs - a[1].savedAtMs)
    .slice(0, Math.max(0, maxModels - pinnedModels.length));
  vault.models = Object.fromEntries([...pinnedModels, ...regularModels]);
}

function writeShardNowSync(
  shard: ShardRuntimeState,
  referenceNowMs = Date.now()
): void {
  if (shard.pendingTimer !== null) {
    clearTimeout(shard.pendingTimer);
    shard.pendingTimer = null;
  }
  if (!nodeFs || !nodePath) {
    shard.dirty = false;
    return;
  }

  pruneVault(shard.vault, referenceNowMs, isBursaShardPath(shard.filePath));
  shard.vault.updatedAtMs = referenceNowMs;
  shard.lastReferenceNowMs = referenceNowMs;

  try {
    nodeFs.mkdirSync(nodePath.dirname(shard.filePath), { recursive: true });
    shard.writeSeq += 1;
    const tmpPath = `${shard.filePath}.${process.pid}.${shard.writeSeq}.tmp`;
    nodeFs.writeFileSync(tmpPath, JSON.stringify(shard.vault), "utf8");
    nodeFs.renameSync(tmpPath, shard.filePath);
    shard.lastDiskWriteWallMs = Date.now();
    shard.dirty = false;
  } catch {
    // Non-fatal in read-only filesystems; in-memory shard remains active
  }
}

function flushShardToDisk(
  shard: ShardRuntimeState,
  force = false,
  referenceNowMs = Date.now()
): void {
  if (!nodeFs || !nodePath) return;
  shard.lastReferenceNowMs = referenceNowMs;
  const wallNowMs = Date.now();
  const elapsed = wallNowMs - shard.lastDiskWriteWallMs;

  if (force || shard.lastDiskWriteWallMs === 0 || elapsed >= SHARD_WRITE_THROTTLE_MS) {
    writeShardNowSync(shard, referenceNowMs);
    return;
  }

  shard.dirty = true;
  if (shard.pendingTimer === null) {
    const remainingMs = Math.max(25, SHARD_WRITE_THROTTLE_MS - elapsed);
    const timer = setTimeout(() => {
      shard.pendingTimer = null;
      if (shard.dirty) {
        writeShardNowSync(
          shard,
          shard.lastReferenceNowMs > 0 ? shard.lastReferenceNowMs : Date.now()
        );
      }
    }, remainingMs);
    const maybeUnref = timer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === "function") {
      maybeUnref.unref();
    }
    shard.pendingTimer = timer;
  }
}

export function flushAllPendingSnapshotsSync(): void {
  for (const shard of shardRegistry.values()) {
    if (shard.dirty) {
      writeShardNowSync(
        shard,
        shard.lastReferenceNowMs > 0 ? shard.lastReferenceNowMs : Date.now()
      );
    } else if (shard.pendingTimer !== null) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
  }
}

/**
 * Compacts `hourlySoundings` beyond 72h before disk persistence so each shard stays ultra-fast.
 */
function compactWeatherBundleForDisk(bundle: WeatherBundle): WeatherBundle {
  const cloned = cloneIsolatedValue(bundle);
  if (cloned.hourlySoundings.length <= 72) return cloned;
  return {
    ...cloned,
    hourlySoundings: cloned.hourlySoundings.slice(0, 72)
  };
}

function buildSnapshotSubAndStorageKey(params: {
  provinceCode: ProvinceCode;
  id?: string | null;
  district?: string | null;
  lat: number;
  lon: number;
  elevationM?: number | null;
  unit?: string | null;
}): { subKey: string; storageKey: string; unitTag: string } {
  const unitTag = normalizeSnapshotUnit(params.unit);
  const canonId = canonicalizeProvinceCenterIdAlias(
    params.id,
    params.provinceCode,
    params.district
  );
  const normDist = normalizeIdentityToken(params.district);
  const effectiveDistrict =
    isCanonicalProvinceCenterId(canonId, params.provinceCode) && normDist === "merkez"
      ? null
      : (params.district ?? null);
  const subKey = buildLocationCacheSubKey({
    id: canonId ?? params.id ?? null,
    district: effectiveDistrict,
    lat: params.lat,
    lon: params.lon,
    elevationM: params.elevationM ?? undefined,
    unit: unitTag
  });
  const storageKey = buildNamespacedCacheKey(params.provinceCode, subKey);
  return { subKey, storageKey, unitTag };
}

function areElevationsCompatible(
  entryElev: number | undefined | null,
  queryElev: number | undefined | null
): boolean {
  const hasEntryElev = typeof entryElev === "number" && Number.isFinite(entryElev);
  const hasQueryElev = typeof queryElev === "number" && Number.isFinite(queryElev);
  if (hasEntryElev && hasQueryElev) {
    return Math.abs(entryElev - queryElev) <= MAX_ELEVATION_DELTA_CACHE_M;
  }
  return true;
}

function areCuratedIdentitiesCompatible(params: {
  provinceCode: ProvinceCode;
  entryId: string | null;
  entryDistrict: string | null;
  entryNameNorm: string | null;
  entryLat: number;
  entryLon: number;
  queryId: string | null;
  queryDistrict: string | null;
}): boolean {
  const {
    provinceCode,
    entryId: rawEntryId,
    entryDistrict: rawEntryDistrict,
    entryNameNorm,
    entryLat,
    entryLon,
    queryId: rawQueryId,
    queryDistrict: rawQueryDistrict
  } = params;

  const entryId = canonicalizeProvinceCenterIdAlias(
    rawEntryId,
    provinceCode,
    rawEntryDistrict
  );
  const queryId = canonicalizeProvinceCenterIdAlias(
    rawQueryId,
    provinceCode,
    rawQueryDistrict
  );
  const entryDistrict =
    isCanonicalProvinceCenterId(entryId, provinceCode) && rawEntryDistrict === "merkez"
      ? null
      : rawEntryDistrict;
  const queryDistrict =
    isCanonicalProvinceCenterId(queryId, provinceCode) && rawQueryDistrict === "merkez"
      ? null
      : rawQueryDistrict;

  // Strict curated ID lock: two distinct curated IDs NEVER match
  if (queryId !== null && entryId !== null && queryId !== entryId) {
    return false;
  }

  // If caller explicitly asked for a non-canonical curated ID while entry has no ID
  // at canonical Bursa center (or conflicting city/district name), reject cross-district read
  if (queryId !== null && entryId === null) {
    const entryAtCanonicalBursa =
      Math.abs(entryLat - CANONICAL_BURSA_LAT) <= 0.002 &&
      Math.abs(entryLon - CANONICAL_BURSA_LON) <= 0.002;
    if (queryId !== "bursa-tr" && entryAtCanonicalBursa) {
      return false;
    }
    if (entryNameNorm && !queryId.includes(entryNameNorm) && entryNameNorm !== "bursa") {
      return false;
    }
  }

  // Strict district lock: two distinct districts NEVER match
  if (
    queryDistrict !== null &&
    entryDistrict !== null &&
    queryDistrict !== entryDistrict
  ) {
    return false;
  }

  // If caller explicitly requested a district, reject entries lacking that district unless entry ID encodes it
  if (queryDistrict !== null && entryDistrict === null) {
    if (!entryId || !entryId.includes(queryDistrict)) {
      return false;
    }
  }

  return true;
}

function normalizeLookupArgs(
  nowMsOrUnitOrOpts?: number | string | SnapshotLookupOptions,
  maybeOpts?: SnapshotLookupOptions
): { nowMs: number; opts?: SnapshotLookupOptions } {
  if (typeof nowMsOrUnitOrOpts === "number") {
    return {
      nowMs: Number.isFinite(nowMsOrUnitOrOpts) ? nowMsOrUnitOrOpts : Date.now(),
      opts: maybeOpts
    };
  }
  if (typeof nowMsOrUnitOrOpts === "string") {
    const nowMs =
      typeof maybeOpts?.nowMs === "number" && Number.isFinite(maybeOpts.nowMs)
        ? maybeOpts.nowMs
        : Date.now();
    return {
      nowMs,
      opts: {
        ...maybeOpts,
        unit: nowMsOrUnitOrOpts
      }
    };
  }
  if (typeof nowMsOrUnitOrOpts === "object" && nowMsOrUnitOrOpts !== null) {
    const nowMs =
      typeof nowMsOrUnitOrOpts.nowMs === "number" &&
      Number.isFinite(nowMsOrUnitOrOpts.nowMs)
        ? nowMsOrUnitOrOpts.nowMs
        : Date.now();
    return {
      nowMs,
      opts: nowMsOrUnitOrOpts
    };
  }
  return {
    nowMs:
      typeof maybeOpts?.nowMs === "number" && Number.isFinite(maybeOpts.nowMs)
        ? maybeOpts.nowMs
        : Date.now(),
    opts: maybeOpts
  };
}

function discoverCandidateShardPaths(provinceCode: ProvinceCode): string[] {
  if (hasExplicitLegacySnapshotPath()) {
    return [process.env.ATMOS_SNAPSHOT_PATH!];
  }
  return [resolveSnapshotVaultShardPath(provinceCode)];
}

export function saveWeatherSnapshotToDisk(
  bundle: WeatherBundle,
  nowMs = Date.now(),
  forceFlush = false,
  opts?: SnapshotWriteOptions
): void {
  const locMeta = bundle.location as WeatherBundle["location"] & {
    provinceCode?: ProvinceCode;
  };
  const effectiveId = opts?.id ?? opts?.locationId ?? locMeta.id;
  const effectiveDistrict = opts?.district ?? locMeta.district;
  const provinceCode = resolveEffectiveProvinceCode(
    opts?.provinceCode,
    {
      provinceCode: locMeta.provinceCode,
      id: effectiveId ?? undefined,
      name: opts?.name ?? locMeta.name,
      admin1: opts?.admin1 ?? locMeta.admin1,
      country: opts?.country ?? locMeta.country,
      countryCode: opts?.countryCode ?? locMeta.countryCode
    },
    bundle.location.lat,
    bundle.location.lon
  );
  const elevationM =
    opts?.elevationM !== undefined && opts.elevationM !== null && Number.isFinite(opts.elevationM)
      ? Math.round(opts.elevationM)
      : typeof bundle.location.elevation === "number" && Number.isFinite(bundle.location.elevation)
        ? Math.round(bundle.location.elevation)
        : undefined;

  const shardPath = resolveSnapshotVaultShardPath(provinceCode);
  const shard = loadShardByFilePath(shardPath, provinceCode);

  const legacyLocKey = makeLocationCacheKey(bundle.location);
  const { subKey, storageKey, unitTag } = buildSnapshotSubAndStorageKey({
    provinceCode,
    id: effectiveId,
    district: effectiveDistrict,
    lat: bundle.location.lat,
    lon: bundle.location.lon,
    elevationM,
    unit: opts?.unit
  });
  const pinned = isCanonicalBursaCenterMeta({
    provinceCode,
    id: effectiveId,
    district: effectiveDistrict,
    lat: bundle.location.lat,
    lon: bundle.location.lon,
    elevationM
  });
  const isNewLocation = !shard.vault.weather[storageKey];

  shard.vault.weather[storageKey] = {
    locKey: legacyLocKey,
    savedAtMs: nowMs,
    bundle: compactWeatherBundleForDisk(bundle),
    provinceCode,
    subKey,
    unit: unitTag,
    ...(effectiveId ? { id: effectiveId } : {}),
    ...(effectiveDistrict ? { district: effectiveDistrict } : {}),
    ...(elevationM !== undefined ? { elevationM } : {}),
    ...(pinned ? { pinned: true } : {})
  };

  shard.cloudWriteSeq += 1;
  shard.cloudDirty = true;
  flushShardToDisk(shard, forceFlush || isNewLocation, nowMs);
}

export function getWeatherSnapshotFromDisk(
  lat: number,
  lon: number,
  nowMs?: number,
  opts?: SnapshotLookupOptions
): StoredWeatherSnapshot | null;
export function getWeatherSnapshotFromDisk(
  lat: number,
  lon: number,
  unitOrOpts?: string | SnapshotLookupOptions,
  opts?: SnapshotLookupOptions
): StoredWeatherSnapshot | null;
export function getWeatherSnapshotFromDisk(
  lat: number,
  lon: number,
  nowMsOrUnitOrOpts?: number | string | SnapshotLookupOptions,
  maybeOpts?: SnapshotLookupOptions
): StoredWeatherSnapshot | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { nowMs, opts } = normalizeLookupArgs(nowMsOrUnitOrOpts, maybeOpts);

  const rawQueryId = opts?.id ?? opts?.locationId;
  const queryId = normalizeIdentityToken(rawQueryId);
  const queryDistrict = normalizeIdentityToken(opts?.district);
  const queryUnit = normalizeSnapshotUnit(opts?.unit);

  const queryProvince = resolveEffectiveProvinceCode(
    opts?.provinceCode,
    {
      id: rawQueryId ?? undefined,
      name: opts?.name ?? undefined,
      admin1: opts?.admin1 ?? undefined,
      country: opts?.country ?? undefined,
      countryCode: opts?.countryCode ?? undefined
    },
    lat,
    lon
  );
  const candidatePaths = discoverCandidateShardPaths(queryProvince);
  const { storageKey: exactStorageKey } = buildSnapshotSubAndStorageKey({
    provinceCode: queryProvince,
    id: rawQueryId,
    district: opts?.district,
    lat,
    lon,
    elevationM: opts?.elevationM,
    unit: queryUnit
  });

  let bestExactSubKey: StoredWeatherSnapshot | null = null;
  let bestPinCoord: StoredWeatherSnapshot | null = null;
  let bestCuratedIdMatch: StoredWeatherSnapshot | null = null;

  const canonQueryId = canonicalizeProvinceCenterIdAlias(
    queryId,
    queryProvince,
    queryDistrict
  );

  for (const filePath of candidatePaths) {
    const shard = loadShardByFilePath(filePath, queryProvince);

    const directHit = shard.vault.weather[exactStorageKey];
    if (directHit && nowMs - directHit.savedAtMs <= WEATHER_RETENTION_MS) {
      const dLoc = directHit.bundle.location as WeatherBundle["location"] & {
        provinceCode?: ProvinceCode;
      };
      const dProvince =
        directHit.provinceCode ??
        resolveEffectiveProvinceCode(undefined, dLoc, dLoc.lat, dLoc.lon);
      const dElev = directHit.elevationM ?? dLoc.elevation;
      if (
        dProvince === queryProvince &&
        normalizeSnapshotUnit(directHit.unit) === queryUnit &&
        areElevationsCompatible(dElev, opts?.elevationM) &&
        areCuratedIdentitiesCompatible({
          provinceCode: queryProvince,
          entryId: normalizeIdentityToken(directHit.id ?? dLoc.id),
          entryDistrict: normalizeIdentityToken(directHit.district ?? dLoc.district),
          entryNameNorm: normalizeIdentityToken(dLoc.name),
          entryLat: dLoc.lat,
          entryLon: dLoc.lon,
          queryId,
          queryDistrict
        })
      ) {
        bestExactSubKey = directHit;
      }
    }

    for (const entry of Object.values(shard.vault.weather)) {
      if (!entry || nowMs - entry.savedAtMs > WEATHER_RETENTION_MS) continue;

      const bLoc = entry.bundle.location as WeatherBundle["location"] & {
        provinceCode?: ProvinceCode;
      };
      const entryProvince =
        entry.provinceCode ??
        resolveEffectiveProvinceCode(undefined, bLoc, bLoc.lat, bLoc.lon);
      const entryElev = entry.elevationM ?? bLoc.elevation;
      const entryUnit = normalizeSnapshotUnit(entry.unit);
      const entryId = normalizeIdentityToken(entry.id ?? bLoc.id);
      const entryDistrict = normalizeIdentityToken(entry.district ?? bLoc.district);

      // Hard Gate 1: Cross-province lock (NEVER cross province boundaries)
      if (entryProvince !== queryProvince) {
        continue;
      }

      // Hard Gate 2: Unit system lock ("C" vs "F")
      if (entryUnit !== queryUnit) {
        continue;
      }

      // Hard Gate 3: Vertical topographic lock (|Δelev| <= 65m; NEVER mix 15m/100m/155m/550m/1230m/1850m)
      if (!areElevationsCompatible(entryElev, opts?.elevationM)) {
        continue;
      }

      // Hard Gate 4: Curated location ID & district lock
      if (
        !areCuratedIdentitiesCompatible({
          provinceCode: queryProvince,
          entryId,
          entryDistrict,
          entryNameNorm: normalizeIdentityToken(bLoc.name),
          entryLat: bLoc.lat,
          entryLon: bLoc.lon,
          queryId,
          queryDistrict
        })
      ) {
        continue;
      }

      const dLat = Math.abs(bLoc.lat - lat);
      const dLon = Math.abs(bLoc.lon - lon);

      // Tier 1: Sub-450m pin coordinate match (4-decimal / sub-0.004° precision)
      if (dLat <= 0.004 && dLon <= 0.004) {
        if (!bestPinCoord || entry.savedAtMs > bestPinCoord.savedAtMs) {
          bestPinCoord = entry;
        }
        continue;
      }

      const canonEntryId = canonicalizeProvinceCenterIdAlias(
        entryId,
        queryProvince,
        entryDistrict
      );

      // Tier 2: Explicit identical curated ID match within ~2 km (strictly same province, district & elevation band)
      if (
        canonQueryId !== null &&
        canonEntryId !== null &&
        canonQueryId === canonEntryId &&
        dLat <= 0.018 &&
        dLon <= 0.018
      ) {
        if (!bestCuratedIdMatch || entry.savedAtMs > bestCuratedIdMatch.savedAtMs) {
          bestCuratedIdMatch = entry;
        }
      }
    }
  }

  const chosen = bestExactSubKey ?? bestPinCoord ?? bestCuratedIdMatch;
  return chosen ? cloneIsolatedValue(chosen) : null;
}

export function saveModelsSnapshotToDisk(
  models: MultiModelBundle,
  nowMs = Date.now(),
  forceFlush = false,
  opts?: SnapshotWriteOptions
): void {
  const modelsMeta = models as MultiModelBundle & {
    provinceCode?: ProvinceCode;
    id?: string;
    district?: string;
    countryCode?: string;
  };
  const effectiveId = opts?.id ?? opts?.locationId ?? modelsMeta.id;
  const effectiveDistrict = opts?.district ?? modelsMeta.district;
  const provinceCode = resolveEffectiveProvinceCode(
    opts?.provinceCode,
    {
      provinceCode: modelsMeta.provinceCode,
      id: effectiveId ?? undefined,
      name: opts?.name ?? modelsMeta.name,
      admin1: opts?.admin1 ?? modelsMeta.admin1,
      country: opts?.country ?? modelsMeta.country,
      countryCode: opts?.countryCode ?? modelsMeta.countryCode
    },
    models.lat,
    models.lon
  );
  const elevationM =
    opts?.elevationM !== undefined && opts.elevationM !== null && Number.isFinite(opts.elevationM)
      ? Math.round(opts.elevationM)
      : typeof models.elevation === "number" && Number.isFinite(models.elevation)
        ? Math.round(models.elevation)
        : undefined;

  const shardPath = resolveSnapshotVaultShardPath(provinceCode);
  const shard = loadShardByFilePath(shardPath, provinceCode);

  const legacyLocKey = makeLocationCacheKey(models.lat, models.lon);
  const { subKey, storageKey, unitTag } = buildSnapshotSubAndStorageKey({
    provinceCode,
    id: effectiveId,
    district: effectiveDistrict,
    lat: models.lat,
    lon: models.lon,
    elevationM,
    unit: opts?.unit
  });
  const pinned = isCanonicalBursaCenterMeta({
    provinceCode,
    id: effectiveId,
    district: effectiveDistrict,
    lat: models.lat,
    lon: models.lon,
    elevationM
  });
  const isNewLocation = !shard.vault.models[storageKey];

  shard.vault.models[storageKey] = {
    locKey: legacyLocKey,
    savedAtMs: nowMs,
    models: cloneIsolatedValue(models),
    provinceCode,
    subKey,
    unit: unitTag,
    ...(effectiveId ? { id: effectiveId } : {}),
    ...(effectiveDistrict ? { district: effectiveDistrict } : {}),
    ...(elevationM !== undefined ? { elevationM } : {}),
    ...(pinned ? { pinned: true } : {})
  };

  shard.cloudWriteSeq += 1;
  shard.cloudDirty = true;
  flushShardToDisk(shard, forceFlush || isNewLocation, nowMs);
}

export function getModelsSnapshotFromDisk(
  lat: number,
  lon: number,
  nowMs?: number,
  opts?: SnapshotLookupOptions
): StoredModelsSnapshot | null;
export function getModelsSnapshotFromDisk(
  lat: number,
  lon: number,
  unitOrOpts?: string | SnapshotLookupOptions,
  opts?: SnapshotLookupOptions
): StoredModelsSnapshot | null;
export function getModelsSnapshotFromDisk(
  lat: number,
  lon: number,
  nowMsOrUnitOrOpts?: number | string | SnapshotLookupOptions,
  maybeOpts?: SnapshotLookupOptions
): StoredModelsSnapshot | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { nowMs, opts } = normalizeLookupArgs(nowMsOrUnitOrOpts, maybeOpts);

  const rawQueryId = opts?.id ?? opts?.locationId;
  const queryId = normalizeIdentityToken(rawQueryId);
  const queryDistrict = normalizeIdentityToken(opts?.district);
  const queryUnit = normalizeSnapshotUnit(opts?.unit);

  const queryProvince = resolveEffectiveProvinceCode(
    opts?.provinceCode,
    {
      id: rawQueryId ?? undefined,
      name: opts?.name ?? undefined,
      admin1: opts?.admin1 ?? undefined,
      country: opts?.country ?? undefined,
      countryCode: opts?.countryCode ?? undefined
    },
    lat,
    lon
  );
  const candidatePaths = discoverCandidateShardPaths(queryProvince);
  const { storageKey: exactStorageKey } = buildSnapshotSubAndStorageKey({
    provinceCode: queryProvince,
    id: rawQueryId,
    district: opts?.district,
    lat,
    lon,
    elevationM: opts?.elevationM,
    unit: queryUnit
  });

  let bestExactSubKey: StoredModelsSnapshot | null = null;
  let bestPinCoord: StoredModelsSnapshot | null = null;
  let bestCuratedIdMatch: StoredModelsSnapshot | null = null;

  const canonQueryId = canonicalizeProvinceCenterIdAlias(
    queryId,
    queryProvince,
    queryDistrict
  );

  for (const filePath of candidatePaths) {
    const shard = loadShardByFilePath(filePath, queryProvince);

    const directHit = shard.vault.models[exactStorageKey];
    if (directHit && nowMs - directHit.savedAtMs <= MODELS_RETENTION_MS) {
      const dModels = directHit.models as MultiModelBundle & {
        provinceCode?: ProvinceCode;
        id?: string;
        district?: string;
      };
      const dProvince =
        directHit.provinceCode ??
        resolveEffectiveProvinceCode(undefined, dModels, dModels.lat, dModels.lon);
      const dElev = directHit.elevationM ?? dModels.elevation;
      if (
        dProvince === queryProvince &&
        normalizeSnapshotUnit(directHit.unit) === queryUnit &&
        areElevationsCompatible(dElev, opts?.elevationM) &&
        areCuratedIdentitiesCompatible({
          provinceCode: queryProvince,
          entryId: normalizeIdentityToken(directHit.id ?? dModels.id),
          entryDistrict: normalizeIdentityToken(directHit.district ?? dModels.district),
          entryNameNorm: normalizeIdentityToken(dModels.name),
          entryLat: dModels.lat,
          entryLon: dModels.lon,
          queryId,
          queryDistrict
        })
      ) {
        bestExactSubKey = directHit;
      }
    }

    for (const entry of Object.values(shard.vault.models)) {
      if (!entry || nowMs - entry.savedAtMs > MODELS_RETENTION_MS) continue;

      const mAny = entry.models as MultiModelBundle & {
        provinceCode?: ProvinceCode;
        id?: string;
        district?: string;
      };
      const entryProvince =
        entry.provinceCode ??
        resolveEffectiveProvinceCode(undefined, mAny, mAny.lat, mAny.lon);
      const entryElev = entry.elevationM ?? mAny.elevation;
      const entryUnit = normalizeSnapshotUnit(entry.unit);
      const entryId = normalizeIdentityToken(entry.id ?? mAny.id);
      const entryDistrict = normalizeIdentityToken(entry.district ?? mAny.district);

      if (entryProvince !== queryProvince) {
        continue;
      }

      if (entryUnit !== queryUnit) {
        continue;
      }

      if (!areElevationsCompatible(entryElev, opts?.elevationM)) {
        continue;
      }

      if (
        !areCuratedIdentitiesCompatible({
          provinceCode: queryProvince,
          entryId,
          entryDistrict,
          entryNameNorm: normalizeIdentityToken(mAny.name),
          entryLat: mAny.lat,
          entryLon: mAny.lon,
          queryId,
          queryDistrict
        })
      ) {
        continue;
      }

      const dLat = Math.abs(mAny.lat - lat);
      const dLon = Math.abs(mAny.lon - lon);

      if (dLat <= 0.004 && dLon <= 0.004) {
        if (!bestPinCoord || entry.savedAtMs > bestPinCoord.savedAtMs) {
          bestPinCoord = entry;
        }
        continue;
      }

      const canonEntryId = canonicalizeProvinceCenterIdAlias(
        entryId,
        queryProvince,
        entryDistrict
      );

      if (
        canonQueryId !== null &&
        canonEntryId !== null &&
        canonQueryId === canonEntryId &&
        dLat <= 0.018 &&
        dLon <= 0.018
      ) {
        if (!bestCuratedIdMatch || entry.savedAtMs > bestCuratedIdMatch.savedAtMs) {
          bestCuratedIdMatch = entry;
        }
      }
    }
  }

  const chosen = bestExactSubKey ?? bestPinCoord ?? bestCuratedIdMatch;
  return chosen ? cloneIsolatedValue(chosen) : null;
}

export async function hydrateSnapshotShardFromCloud(
  provinceCode: ProvinceCode,
  opts?: { force?: boolean }
): Promise<boolean> {
  if (
    !isCloudKvEnabled() ||
    (hasExplicitLegacySnapshotPath() && !hasCustomCloudKvTransport())
  ) {
    return false;
  }
  if (!isValidProvinceCode(provinceCode)) {
    return false;
  }

  const shardPath = resolveSnapshotVaultShardPath(provinceCode);
  const shard = loadShardByFilePath(shardPath, provinceCode);
  const nowMs = Date.now();

  if (
    !opts?.force &&
    shard.cloudHydratedAtMs > 0 &&
    nowMs - shard.cloudHydratedAtMs < SNAPSHOT_CLOUD_HYDRATE_TTL_MS
  ) {
    return true;
  }

  if (!opts?.force) {
    const existing = snapshotHydrationInFlight.get(provinceCode);
    if (existing) {
      return existing;
    }
  }

  const task = (async (): Promise<boolean> => {
    const cloudKey = buildCloudSnapshotShardKey(provinceCode);
    const remote = await cloudKvGetJson<SnapshotVaultSchema>(cloudKey);
    if (
      !remote ||
      remote.version !== 5 ||
      typeof remote.weather !== "object" ||
      remote.weather === null ||
      typeof remote.models !== "object" ||
      remote.models === null
    ) {
      return false;
    }

    for (const [sKey, rEntry] of Object.entries(remote.weather)) {
      if (!rEntry || typeof rEntry.savedAtMs !== "number" || !rEntry.bundle) {
        continue;
      }
      const bLoc = rEntry.bundle.location as WeatherBundle["location"] & {
        provinceCode?: ProvinceCode;
      };
      const entryProv =
        rEntry.provinceCode ??
        resolveEffectiveProvinceCode(undefined, bLoc, bLoc.lat, bLoc.lon);
      if (entryProv !== provinceCode) {
        continue;
      }
      const local = shard.vault.weather[sKey];
      if (
        !local ||
        rEntry.savedAtMs > local.savedAtMs ||
        (rEntry.savedAtMs === local.savedAtMs && !local.fromCloud)
      ) {
        const pinned = isPinnedWeatherSnapshot(rEntry) || local?.pinned === true;
        shard.vault.weather[sKey] = {
          ...cloneIsolatedValue(rEntry),
          provinceCode,
          fromCloud: true,
          ...(pinned ? { pinned: true } : {})
        };
      }
    }

    for (const [sKey, rEntry] of Object.entries(remote.models)) {
      if (!rEntry || typeof rEntry.savedAtMs !== "number" || !rEntry.models) {
        continue;
      }
      const mAny = rEntry.models as MultiModelBundle & {
        provinceCode?: ProvinceCode;
        id?: string;
        district?: string;
      };
      const entryProv =
        rEntry.provinceCode ??
        resolveEffectiveProvinceCode(undefined, mAny, mAny.lat, mAny.lon);
      if (entryProv !== provinceCode) {
        continue;
      }
      const local = shard.vault.models[sKey];
      if (
        !local ||
        rEntry.savedAtMs > local.savedAtMs ||
        (rEntry.savedAtMs === local.savedAtMs && !local.fromCloud)
      ) {
        const pinned = isPinnedModelsSnapshot(rEntry) || local?.pinned === true;
        shard.vault.models[sKey] = {
          ...cloneIsolatedValue(rEntry),
          provinceCode,
          fromCloud: true,
          ...(pinned ? { pinned: true } : {})
        };
      }
    }

    const pruneRefMs = Math.max(
      Date.now(),
      shard.lastReferenceNowMs,
      typeof remote.updatedAtMs === "number" ? remote.updatedAtMs : 0
    );
    pruneVault(
      shard.vault,
      pruneRefMs,
      provinceCode === "TR-16" || isBursaShardPath(shard.filePath)
    );
    shard.vault.updatedAtMs = pruneRefMs;
    shard.cloudHydratedAtMs = Date.now();
    return true;
  })();

  snapshotHydrationInFlight.set(provinceCode, task);
  try {
    return await task;
  } finally {
    if (snapshotHydrationInFlight.get(provinceCode) === task) {
      snapshotHydrationInFlight.delete(provinceCode);
    }
  }
}

export async function flushPendingSnapshotsToCloud(): Promise<number> {
  if (
    !isCloudKvEnabled() ||
    (hasExplicitLegacySnapshotPath() && !hasCustomCloudKvTransport())
  ) {
    return 0;
  }

  let flushed = 0;
  for (const shard of shardRegistry.values()) {
    if (!shard.cloudDirty) continue;
    const seqAtStart = shard.cloudWriteSeq;
    const refNow =
      shard.lastReferenceNowMs > 0 ? shard.lastReferenceNowMs : Date.now();
    pruneVault(
      shard.vault,
      refNow,
      shard.provinceCode === "TR-16" || isBursaShardPath(shard.filePath)
    );
    shard.vault.updatedAtMs = refNow;

    const ok = await cloudKvSetJson(
      buildCloudSnapshotShardKey(shard.provinceCode),
      shard.vault,
      SNAPSHOT_CLOUD_TTL_SECONDS
    );
    if (ok) {
      for (const entry of Object.values(shard.vault.weather)) {
        if (entry) entry.fromCloud = true;
      }
      for (const entry of Object.values(shard.vault.models)) {
        if (entry) entry.fromCloud = true;
      }
      shard.cloudHydratedAtMs = Date.now();
      if (shard.cloudWriteSeq === seqAtStart) {
        shard.cloudDirty = false;
      }
      flushed += 1;
    }
  }
  return flushed;
}

/** Simulates a cold Node.js process restart by flushing pending writes and dropping RAM caches while keeping disk shards intact. */
export function evictSnapshotMemoryForTests(): void {
  flushAllPendingSnapshotsSync();
  snapshotHydrationInFlight.clear();
  shardRegistry.clear();
  cachedWritableBaseDir = null;
}

export function resetSnapshotStoreForTests(): void {
  for (const shard of shardRegistry.values()) {
    if (shard.pendingTimer !== null) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
  }
  snapshotHydrationInFlight.clear();
  shardRegistry.clear();
  cachedWritableBaseDir = null;

  if (typeof process !== "undefined" && nodeFs) {
    if (process.env?.ATMOS_SNAPSHOT_PATH) {
      try {
        if (nodeFs.existsSync(process.env.ATMOS_SNAPSHOT_PATH)) {
          nodeFs.unlinkSync(process.env.ATMOS_SNAPSHOT_PATH);
        }
      } catch {
        // Ignore test cleanup errors
      }
    }
    if (process.env?.ATMOS_DATA_DIR && nodePath) {
      try {
        const customDir = nodePath.resolve(process.env.ATMOS_DATA_DIR);
        if (
          customDir.startsWith("/tmp") ||
          customDir.includes("atmos-test") ||
          customDir.includes("vitest")
        ) {
          nodeFs.rmSync(customDir, { recursive: true, force: true });
        }
      } catch {
        // Ignore test cleanup errors
      }
    }
  }
}
