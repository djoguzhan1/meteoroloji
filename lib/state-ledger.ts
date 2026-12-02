/**
 * ATMOS v5.0 — Province-Sharded Persistent Observation & Calibrated Forecast Run Ledger (L4 State Tier)
 * File: lib/state-ledger.ts
 *
 * Eliminates serverless/process amnesia AND enforces 0.00% cross-province / Bursa-center state bleed:
 *  1. Canonical Bursa Merkez (`bursa-tr`) ledger: `.data/bursa-tr16/ledger.json`
 *     - Parameterless `recordStationObservationsToLedger` & `getStationHistoryFromLedger`
 *       (called by SHA-256 frozen `bursa-mesh.ts` and canonical `bursa-tr` pipeline) operate
 *       100% bit-identically and exclusively on `.data/bursa-tr16/ledger.json`.
 *  2. Physically separated Bursa District ledger: `.data/bursa-tr16/district-stations-ledger.json`
 *     - `resolveBursaDistrictLedgerShardPath`, `recordBursaDistrictStationObservationsToLedger`,
 *       `getBursaDistrictStationHistoryFromLedger`, and `"TR-16-DIST::"` target residual/extreme/run
 *       keys keep district observations (`19279` Yenişehir `46.7 km`, `17984` İnegöl, etc.) 100% out
 *       of `.data/bursa-tr16/ledger.json` so `bursa-tr`'s 48 km / 450 m assimilation window can
 *       NEVER be poisoned by district queries.
 *  3. 80 isolated provincial ledgers: `.data/provinces/TR-XX/ledger.json` (plus `.data/global/ledger.json`)
 *     via `recordProvinceStationObservationsToLedger` & `getProvinceStationHistoryFromLedger`.
 *  4. Copy-on-write & `structuredClone` isolation (zero in-place `.push`/`.sort` mutation on shared arrays).
 */

import {
  buildCloudLedgerShardKey,
  CLOUD_BURSA_DISTRICT_LEDGER_KEY,
  cloudKvGetJson,
  cloudKvSetJson,
  hasCustomCloudKvTransport,
  isCloudKvEnabled
} from "./cloud-kv";
import { resolveProvinceCode } from "./provinces/geo-adm1-resolver";
import {
  cloneIsolatedValue,
  parseProvinceFromCacheKey
} from "./provinces/isolation/namespaced-cache";
import { isValidProvinceCode, type ProvinceCode } from "./provinces/types";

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

export const BURSA_DISTRICT_LEDGER_KEY_PREFIX = "TR-16-DIST::" as const;

export interface LedgerStationPoint {
  stationId: string;
  utcHourKey: string; // "YYYY-MM-DDTHH:00"
  observedAtMs: number;
  lat: number;
  lon: number;
  elevationM: number;
  tempC: number;
  dewPointC: number | null;
  pressureMslHpa: number | null;
  windSpeedKmh: number | null;
  windDirDeg: number | null;
  precipMmHr: number;
  hasPrecip: boolean;
}

export type BursaDistrictLedgerStationInput = Omit<
  LedgerStationPoint,
  | "utcHourKey"
  | "observedAtMs"
  | "dewPointC"
  | "pressureMslHpa"
  | "windSpeedKmh"
  | "windDirDeg"
  | "precipMmHr"
  | "hasPrecip"
> & {
  utcHourKey?: string;
  observedAtMs?: number;
  dewPointC?: number | null;
  pressureMslHpa?: number | null;
  windSpeedKmh?: number | null;
  windDirDeg?: number | null;
  precipMmHr?: number;
  hasPrecip?: boolean;
};

export interface LedgerTargetResidualPoint {
  locKey: string; // legacy "lat,lon", strict "TR-XX:lat,lon:eElev", or Bursa district "TR-16-DIST::..."
  utcHourKey: string; // "YYYY-MM-DDTHH:00"
  localDateYmd: string; // "YYYY-MM-DD" in local timezone
  localHour: number; // 0..23
  observedAtMs: number;
  observedTempC: number;
  emosBaseTempC: number | null;
  residualC: number | null; // observedTempC - emosBaseTempC
  regime: string;
  precipMmHr: number;
}

export interface LedgerForecastHourLock {
  tempC: number;
  isWet: boolean;
  precipMmHr: number;
  popPct: number;
}

export interface LedgerCalibratedRun {
  cycleId: string; // e.g. "2026-11-26T12Z"
  createdAtMs: number;
  regime: string;
  /** Map from UTC hour key ("YYYY-MM-DDTHH:00") to calibrated forecast values */
  hours: Record<string, LedgerForecastHourLock>;
}

export interface LedgerLocationKeyOptions {
  provinceCode?: ProvinceCode | "TR-16-DIST";
  elevationM?: number | null;
  id?: string | null;
  locationId?: string;
  district?: string | null;
  isBursaDistrict?: boolean;
}

interface LedgerDiskSchema {
  version: 5;
  updatedAtMs: number;
  /** stationId -> utcHourKey -> observation */
  stations: Record<string, Record<string, LedgerStationPoint>>;
  /** locKey -> utcHourKey -> target residual & observed temp */
  targetHistory: Record<string, Record<string, LedgerTargetResidualPoint>>;
  /** locKey -> ordered list of calibrated synoptic runs (oldest..newest, max 6) */
  calibratedRuns: Record<string, LedgerCalibratedRun[]>;
}

interface LedgerShardRuntime {
  filePath: string;
  cloudKey: string;
  ledger: LedgerDiskSchema;
  lastDiskFlushWallMs: number;
  lastReferenceNowMs: number;
  dirty: boolean;
  pendingTimer: ReturnType<typeof setTimeout> | null;
  writeSeq: number;
  cloudHydratedAtMs: number;
  cloudDirty: boolean;
  cloudWriteSeq: number;
}

const RETENTION_MS = 96 * 3600 * 1000; // 96 hours
const MAX_RUNS_PER_LOC = 6;
const LEDGER_WRITE_THROTTLE_MS = 15_000;
const LEDGER_CLOUD_HYDRATE_TTL_MS = 180_000;
const LEDGER_CLOUD_TTL_SECONDS = 96 * 3600;
const PROVINCE_STATION_SEP = "::";

/** Non-Bursa neighbor stations that must never enter Bursa's TR-16 or TR-16-DIST ledgers */
const NON_BURSA_LEDGER_STATION_IDS = new Set([
  "LTFJ",
  "ICAO_LTFJ",
  "LTBG",
  "ICAO_LTBG",
  "LTBQ",
  "ICAO_LTBQ",
  "LTBA",
  "ICAO_LTBA",
  "LTFM",
  "ICAO_LTFM",
  "LTBY",
  "ICAO_LTBY",
  "17114",
  "WMO_17114",
  "MGM_17114",
  "17119",
  "WMO_17119",
  "MGM_17119"
]);

const ledgerShards = new Map<string, LedgerShardRuntime>();
const ledgerHydrationInFlight = new Map<string, Promise<boolean>>();
let cachedBaseDir: string | null = null;
let cachedBaseDirEnv: string | undefined;

function emptySchema(): LedgerDiskSchema {
  return {
    version: 5,
    updatedAtMs: 0,
    stations: {},
    targetHistory: {},
    calibratedRuns: {}
  };
}

function hasExplicitLegacyLedgerPath(): boolean {
  return Boolean(
    typeof process !== "undefined" &&
      process.env?.ATMOS_LEDGER_PATH &&
      process.env.ATMOS_LEDGER_PATH.trim().length > 0
  );
}

function resolveBaseDataDir(): string {
  if (!nodeFs || !nodePath) return "/tmp/atmos-v5-data";

  const envDataDir =
    typeof process !== "undefined" && process.env?.ATMOS_DATA_DIR
      ? process.env.ATMOS_DATA_DIR.trim()
      : undefined;

  if (cachedBaseDir && cachedBaseDirEnv === envDataDir) {
    return cachedBaseDir;
  }

  const candidates = envDataDir
    ? [nodePath.resolve(envDataDir), "/tmp/atmos-v5-data"]
    : [nodePath.resolve(process.cwd(), ".data"), "/tmp/atmos-v5-data"];

  for (const candidate of candidates) {
    try {
      nodeFs.mkdirSync(candidate, { recursive: true });
      nodeFs.accessSync(candidate, nodeFs.constants.W_OK);
      cachedBaseDir = candidate;
      cachedBaseDirEnv = envDataDir;
      return candidate;
    } catch {
      // Fall through to next writable directory
    }
  }

  cachedBaseDir = "/tmp/atmos-v5-data";
  cachedBaseDirEnv = envDataDir;
  return cachedBaseDir;
}

/**
 * Resolves the isolated physical disk shard path for a given `ProvinceCode`.
 *  - `TR-16` -> `<baseDir>/bursa-tr16/ledger.json`
 *  - `TR-01..TR-81` (`!= TR-16`) -> `<baseDir>/provinces/<provinceCode>/ledger.json`
 *  - `GLOBAL` -> `<baseDir>/global/ledger.json`
 */
export function resolveLedgerShardPath(provinceCode: ProvinceCode = "TR-16"): string {
  if (hasExplicitLegacyLedgerPath()) {
    return process.env.ATMOS_LEDGER_PATH!;
  }
  const baseDir = resolveBaseDataDir();
  if (!nodePath) {
    if (provinceCode === "TR-16") return `${baseDir}/bursa-tr16/ledger.json`;
    if (provinceCode === "GLOBAL") return `${baseDir}/global/ledger.json`;
    return `${baseDir}/provinces/${provinceCode}/ledger.json`;
  }
  if (provinceCode === "TR-16") {
    return nodePath.join(baseDir, "bursa-tr16", "ledger.json");
  }
  if (provinceCode === "GLOBAL") {
    return nodePath.join(baseDir, "global", "ledger.json");
  }
  return nodePath.join(baseDir, "provinces", provinceCode, "ledger.json");
}

/**
 * Resolves the physically isolated Bursa District ledger shard path:
 *  - Default / `ATMOS_DATA_DIR`: `<baseDir>/bursa-tr16/district-stations-ledger.json`
 *  - Legacy `ATMOS_LEDGER_PATH` test override: `<ATMOS_LEDGER_PATH>.district-stations.json`
 *    (never shares bytes with canonical `bursa-tr` `ledger.json`).
 */
export function resolveBursaDistrictLedgerShardPath(): string {
  if (hasExplicitLegacyLedgerPath()) {
    return `${process.env.ATMOS_LEDGER_PATH!.trim()}.district-stations.json`;
  }
  const baseDir = resolveBaseDataDir();
  if (!nodePath) {
    return `${baseDir}/bursa-tr16/district-stations-ledger.json`;
  }
  return nodePath.join(baseDir, "bursa-tr16", "district-stations-ledger.json");
}

function loadLedgerShardByFilePath(
  filePath: string,
  cloudKey: string
): LedgerShardRuntime {
  const registryKey =
    hasExplicitLegacyLedgerPath() && hasCustomCloudKvTransport()
      ? `${filePath}::${cloudKey}`
      : filePath;
  const existing = ledgerShards.get(registryKey);
  if (existing) return existing;

  let loaded: LedgerDiskSchema | null = null;
  if (nodeFs && nodePath) {
    try {
      if (nodeFs.existsSync(filePath)) {
        const raw = nodeFs.readFileSync(filePath, "utf8");
        const parsed = JSON.parse(raw) as LedgerDiskSchema;
        if (
          parsed &&
          parsed.version === 5 &&
          parsed.stations &&
          parsed.targetHistory &&
          parsed.calibratedRuns
        ) {
          loaded = parsed;
        }
      }
    } catch {
      // Corrupted or unreadable file -> start clean
    }
  }

  const ledger = loaded ?? emptySchema();
  const runtime: LedgerShardRuntime = {
    filePath,
    cloudKey,
    ledger,
    lastDiskFlushWallMs: 0,
    lastReferenceNowMs: ledger.updatedAtMs || 0,
    dirty: false,
    pendingTimer: null,
    writeSeq: 0,
    cloudHydratedAtMs: 0,
    cloudDirty: false,
    cloudWriteSeq: 0
  };
  ledgerShards.set(registryKey, runtime);
  return runtime;
}

function loadLedgerShard(provinceCode: ProvinceCode): LedgerShardRuntime {
  return loadLedgerShardByFilePath(
    resolveLedgerShardPath(provinceCode),
    buildCloudLedgerShardKey(provinceCode)
  );
}

function loadBursaDistrictLedgerShard(): LedgerShardRuntime {
  return loadLedgerShardByFilePath(
    resolveBursaDistrictLedgerShardPath(),
    CLOUD_BURSA_DISTRICT_LEDGER_KEY
  );
}

function pruneLedger(ledger: LedgerDiskSchema, referenceNowMs: number): void {
  const cutoffMs = referenceNowMs - RETENTION_MS;

  for (const [stId, hourMap] of Object.entries(ledger.stations)) {
    for (const [uKey, pt] of Object.entries(hourMap)) {
      if (pt.observedAtMs < cutoffMs) {
        delete hourMap[uKey];
      }
    }
    if (Object.keys(hourMap).length === 0) {
      delete ledger.stations[stId];
    }
  }

  for (const [locKey, hourMap] of Object.entries(ledger.targetHistory)) {
    for (const [uKey, pt] of Object.entries(hourMap)) {
      if (pt.observedAtMs < cutoffMs) {
        delete hourMap[uKey];
      }
    }
    if (Object.keys(hourMap).length === 0) {
      delete ledger.targetHistory[locKey];
    }
  }

  for (const [locKey, runs] of Object.entries(ledger.calibratedRuns)) {
    const filtered = runs
      .filter((r) => r.createdAtMs >= cutoffMs)
      .slice(-MAX_RUNS_PER_LOC);
    if (filtered.length === 0) {
      delete ledger.calibratedRuns[locKey];
    } else {
      ledger.calibratedRuns[locKey] = filtered;
    }
  }
}

function writeLedgerShardNowSync(
  shard: LedgerShardRuntime,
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

  pruneLedger(shard.ledger, referenceNowMs);
  shard.ledger.updatedAtMs = referenceNowMs;
  shard.lastReferenceNowMs = referenceNowMs;

  try {
    nodeFs.mkdirSync(nodePath.dirname(shard.filePath), { recursive: true });
    shard.writeSeq += 1;
    const tmpPath = `${shard.filePath}.${process.pid}.${shard.writeSeq}.tmp`;
    nodeFs.writeFileSync(tmpPath, JSON.stringify(shard.ledger), "utf8");
    nodeFs.renameSync(tmpPath, shard.filePath);
    shard.lastDiskFlushWallMs = Date.now();
    shard.dirty = false;
  } catch {
    // Non-fatal in read-only sandbox; in-memory ledger continues uninterrupted
  }
}

function flushLedgerShardToDisk(
  shard: LedgerShardRuntime,
  force = false,
  referenceNowMsOverride?: number
): void {
  if (!nodeFs || !nodePath) return;
  const refNowMs =
    typeof referenceNowMsOverride === "number" && Number.isFinite(referenceNowMsOverride)
      ? referenceNowMsOverride
      : Date.now();
  shard.lastReferenceNowMs = refNowMs;
  const wallNowMs = Date.now();
  const elapsed = wallNowMs - shard.lastDiskFlushWallMs;

  if (force || shard.lastDiskFlushWallMs === 0 || elapsed >= LEDGER_WRITE_THROTTLE_MS) {
    writeLedgerShardNowSync(shard, refNowMs);
    return;
  }

  shard.dirty = true;
  if (shard.pendingTimer === null) {
    const remainingMs = Math.max(25, LEDGER_WRITE_THROTTLE_MS - elapsed);
    const timer = setTimeout(() => {
      shard.pendingTimer = null;
      if (shard.dirty) {
        writeLedgerShardNowSync(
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

export function flushAllPendingLedgersSync(): void {
  for (const shard of ledgerShards.values()) {
    if (shard.dirty) {
      writeLedgerShardNowSync(
        shard,
        shard.lastReferenceNowMs > 0 ? shard.lastReferenceNowMs : Date.now()
      );
    } else if (shard.pendingTimer !== null) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
  }
}

export async function hydrateLedgerShardFromCloud(
  provinceCode: ProvinceCode,
  opts?: { includeBursaDistrict?: boolean; force?: boolean }
): Promise<boolean> {
  if (
    !isCloudKvEnabled() ||
    (hasExplicitLegacyLedgerPath() && !hasCustomCloudKvTransport())
  ) {
    return false;
  }
  if (!isValidProvinceCode(provinceCode)) {
    return false;
  }

  const isBursaDistrictTarget =
    provinceCode === "TR-16" && opts?.includeBursaDistrict === true;
  const shard = isBursaDistrictTarget
    ? loadBursaDistrictLedgerShard()
    : loadLedgerShard(provinceCode);
  const cloudKey = shard.cloudKey;
  const nowMs = Date.now();

  if (
    !opts?.force &&
    shard.cloudHydratedAtMs > 0 &&
    nowMs - shard.cloudHydratedAtMs < LEDGER_CLOUD_HYDRATE_TTL_MS
  ) {
    return true;
  }

  if (!opts?.force) {
    const existing = ledgerHydrationInFlight.get(cloudKey);
    if (existing) {
      return existing;
    }
  }

  const task = (async (): Promise<boolean> => {
    const remote = await cloudKvGetJson<LedgerDiskSchema>(cloudKey);
    if (
      !remote ||
      remote.version !== 5 ||
      typeof remote.stations !== "object" ||
      remote.stations === null ||
      typeof remote.targetHistory !== "object" ||
      remote.targetHistory === null ||
      typeof remote.calibratedRuns !== "object" ||
      remote.calibratedRuns === null
    ) {
      return false;
    }

    // 1. Non-destructive station history merge (newer observedAtMs wins; strict TR-16 / TR-16-DIST perimeter filters)
    for (const [stId, hourMap] of Object.entries(remote.stations)) {
      if (!hourMap || typeof hourMap !== "object") continue;
      if (provinceCode === "TR-16") {
        if (stId.includes(PROVINCE_STATION_SEP)) continue;
        if (NON_BURSA_LEDGER_STATION_IDS.has(stId.trim().toUpperCase())) continue;
      }
      for (const [uKey, rPt] of Object.entries(hourMap)) {
        if (
          !rPt ||
          typeof rPt.observedAtMs !== "number" ||
          !Number.isFinite(rPt.tempC)
        ) {
          continue;
        }
        if (isBursaDistrictTarget && !isStrictBursaDistrictStationPoint(rPt)) {
          continue;
        }
        if (
          provinceCode === "TR-16" &&
          !isBursaDistrictTarget &&
          !isStrictBursaTr16StationPoint(rPt)
        ) {
          continue;
        }
        const localStMap = shard.ledger.stations[stId]
          ? { ...shard.ledger.stations[stId] }
          : {};
        const localPt = localStMap[uKey];
        if (!localPt || rPt.observedAtMs > localPt.observedAtMs) {
          localStMap[uKey] = cloneIsolatedValue(rPt);
          shard.ledger.stations[stId] = localStMap;
        }
      }
    }

    // 2. Non-destructive target residual history merge (newer observedAtMs wins)
    for (const [locKey, hourMap] of Object.entries(remote.targetHistory)) {
      if (!hourMap || typeof hourMap !== "object") continue;
      if (isBursaDistrictTarget && !isBursaDistrictLedgerKey(locKey)) continue;
      if (
        provinceCode === "TR-16" &&
        !isBursaDistrictTarget &&
        isBursaDistrictLedgerKey(locKey)
      ) {
        continue;
      }
      for (const [uKey, rPt] of Object.entries(hourMap)) {
        if (!rPt || typeof rPt.observedAtMs !== "number") continue;
        const localLocMap = shard.ledger.targetHistory[locKey]
          ? { ...shard.ledger.targetHistory[locKey] }
          : {};
        const localPt = localLocMap[uKey];
        if (!localPt || rPt.observedAtMs > localPt.observedAtMs) {
          localLocMap[uKey] = cloneIsolatedValue(rPt);
          shard.ledger.targetHistory[locKey] = localLocMap;
        }
      }
    }

    // 3. Non-destructive calibratedRuns merge (cycleId dedup with newer createdAtMs, sorted, max 6)
    for (const [locKey, rRuns] of Object.entries(remote.calibratedRuns)) {
      if (!Array.isArray(rRuns)) continue;
      if (isBursaDistrictTarget && !isBursaDistrictLedgerKey(locKey)) continue;
      if (
        provinceCode === "TR-16" &&
        !isBursaDistrictTarget &&
        isBursaDistrictLedgerKey(locKey)
      ) {
        continue;
      }
      const byCycle = new Map<string, LedgerCalibratedRun>();
      for (const localRun of shard.ledger.calibratedRuns[locKey] ?? []) {
        if (localRun && typeof localRun.cycleId === "string") {
          byCycle.set(localRun.cycleId, cloneIsolatedValue(localRun));
        }
      }
      for (const remoteRun of rRuns) {
        if (
          !remoteRun ||
          typeof remoteRun.cycleId !== "string" ||
          typeof remoteRun.createdAtMs !== "number"
        ) {
          continue;
        }
        const existing = byCycle.get(remoteRun.cycleId);
        if (!existing || remoteRun.createdAtMs > existing.createdAtMs) {
          byCycle.set(remoteRun.cycleId, cloneIsolatedValue(remoteRun));
        }
      }
      const mergedRuns = [...byCycle.values()]
        .sort((a, b) => a.createdAtMs - b.createdAtMs)
        .slice(-MAX_RUNS_PER_LOC);
      if (mergedRuns.length > 0) {
        shard.ledger.calibratedRuns[locKey] = mergedRuns;
      }
    }

    const pruneRefMs = Math.max(
      Date.now(),
      shard.lastReferenceNowMs,
      typeof remote.updatedAtMs === "number" ? remote.updatedAtMs : 0
    );
    pruneLedger(shard.ledger, pruneRefMs);
    shard.ledger.updatedAtMs = pruneRefMs;
    shard.lastReferenceNowMs = pruneRefMs;
    shard.cloudHydratedAtMs = Date.now();
    return true;
  })();

  ledgerHydrationInFlight.set(cloudKey, task);
  try {
    return await task;
  } finally {
    if (ledgerHydrationInFlight.get(cloudKey) === task) {
      ledgerHydrationInFlight.delete(cloudKey);
    }
  }
}

export async function flushPendingLedgersToCloud(): Promise<number> {
  if (
    !isCloudKvEnabled() ||
    (hasExplicitLegacyLedgerPath() && !hasCustomCloudKvTransport())
  ) {
    return 0;
  }

  let flushed = 0;
  for (const shard of ledgerShards.values()) {
    if (!shard.cloudDirty) continue;
    const seqAtStart = shard.cloudWriteSeq;
    const refNow =
      shard.lastReferenceNowMs > 0 ? shard.lastReferenceNowMs : Date.now();
    pruneLedger(shard.ledger, refNow);
    shard.ledger.updatedAtMs = refNow;

    const ok = await cloudKvSetJson(
      shard.cloudKey,
      shard.ledger,
      LEDGER_CLOUD_TTL_SECONDS
    );
    if (ok) {
      shard.cloudHydratedAtMs = Date.now();
      if (shard.cloudWriteSeq === seqAtStart) {
        shard.cloudDirty = false;
      }
      flushed += 1;
    }
  }
  return flushed;
}

export function evictStateLedgerMemoryForTests(): void {
  flushAllPendingLedgersSync();
  ledgerHydrationInFlight.clear();
  ledgerShards.clear();
  cachedBaseDir = null;
}

export function resetStateLedgerForTests(): void {
  for (const shard of ledgerShards.values()) {
    if (shard.pendingTimer !== null) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
  }
  ledgerHydrationInFlight.clear();
  ledgerShards.clear();
  cachedBaseDir = null;

  if (typeof process !== "undefined" && nodeFs) {
    if (process.env?.ATMOS_LEDGER_PATH) {
      const legacyMain = process.env.ATMOS_LEDGER_PATH.trim();
      const legacyDistrictSidecar = `${legacyMain}.district-stations.json`;
      for (const target of [legacyMain, legacyDistrictSidecar]) {
        try {
          if (target && nodeFs.existsSync(target)) {
            nodeFs.unlinkSync(target);
          }
        } catch {
          // Ignore cleanup errors
        }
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
        // Ignore cleanup errors
      }
    }
  }
}

function sanitizeLedgerSegment(raw?: string | null): string | null {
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
    .replace(/[:\s|/\\]+/g, "_")
    .replace(/[^a-z0-9_.-]/g, "");
  return cleaned.length > 0 && cleaned !== "_" && cleaned !== "coord" ? cleaned : null;
}

export function isBursaDistrictLedgerKey(locKey: string): boolean {
  if (!locKey || typeof locKey !== "string") return false;
  return (
    locKey.startsWith(BURSA_DISTRICT_LEDGER_KEY_PREFIX) ||
    locKey.startsWith("TR-16-DIST:")
  );
}

/**
 * Builds a ledger location key:
 *  - Legacy 2-arg call (`opts` omitted): `${lat.toFixed(2)},${lon.toFixed(2)}` (100% backward compatible)
 *  - Standard 3-arg call (`{ provinceCode, elevationM }`): `${provinceCode}:${lat.toFixed(3)},${lon.toFixed(3)}:e${Math.round(elev)}`
 *  - Bursa district call (`isBursaDistrict: true`, `provinceCode: "TR-16-DIST"`, or `TR-16` with non-merkez `id`/`district`):
 *    `"TR-16-DIST::..."` (routes target residuals, intraday extremes, and synoptic run locks into `district-stations-ledger.json`)
 */
export function makeLedgerLocationKey(
  lat: number,
  lon: number,
  opts?: LedgerLocationKeyOptions
): string {
  if (!opts) {
    return `${lat.toFixed(2)},${lon.toFixed(2)}`;
  }

  const elevInt =
    opts.elevationM !== undefined &&
    opts.elevationM !== null &&
    Number.isFinite(opts.elevationM)
      ? Math.round(opts.elevationM)
      : 0;

  const cleanId = sanitizeLedgerSegment(opts.id ?? opts.locationId);
  const cleanDist = sanitizeLedgerSegment(opts.district);
  const rawPc = opts.provinceCode ?? "TR-16";

  const isExplicitBursaDist =
    rawPc === "TR-16-DIST" ||
    opts.isBursaDistrict === true ||
    (rawPc === "TR-16" &&
      (cleanDist !== null || (cleanId !== null && cleanId !== "bursa-tr")));

  if (isExplicitBursaDist) {
    const idTag = cleanId ?? "_";
    const distTag = cleanDist ?? "_";
    return `${BURSA_DISTRICT_LEDGER_KEY_PREFIX}${idTag}|${distTag}|${lat.toFixed(4)},${lon.toFixed(4)}:e${elevInt}`;
  }

  if (!isValidProvinceCode(rawPc)) {
    throw new Error(`[ZeroBleed] Invalid provinceCode "${String(rawPc)}" in makeLedgerLocationKey`);
  }

  if (cleanId !== null || cleanDist !== null) {
    const idPart = cleanId ? `:${cleanId}` : "";
    const distPart = cleanDist ? `:d_${cleanDist}` : "";
    return `${rawPc}${idPart}:${lat.toFixed(4)},${lon.toFixed(4)}:e${elevInt}${distPart}`;
  }

  return `${rawPc}:${lat.toFixed(3)},${lon.toFixed(3)}:e${elevInt}`;
}

function resolveShardProvinceForLocKey(locKey: string): ProvinceCode {
  return parseProvinceFromCacheKey(locKey) ?? "TR-16";
}

function loadLedgerShardForLocKey(locKey: string): LedgerShardRuntime {
  if (isBursaDistrictLedgerKey(locKey)) {
    return loadBursaDistrictLedgerShard();
  }
  const provinceCode = resolveShardProvinceForLocKey(locKey);
  return loadLedgerShard(provinceCode);
}

function isStrictBursaTr16StationPoint(pt: LedgerStationPoint): boolean {
  const idNorm = (pt.stationId ?? "").trim().toUpperCase();
  if (!idNorm || NON_BURSA_LEDGER_STATION_IDS.has(idNorm)) {
    return false;
  }
  if (idNorm.includes(PROVINCE_STATION_SEP)) {
    return false;
  }
  if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) {
    return false;
  }
  // Exclude neighbor-province coordinates (Yalova >=40.52N, Istanbul >=40.70N, Bandirma <28.18E, Kutahya/Bilecik)
  if (pt.lat < 39.65 || pt.lat > 40.52 || pt.lon < 28.18 || pt.lon > 29.80) {
    return false;
  }
  if (pt.lat < 39.85 && pt.lon > 29.50) {
    return false;
  }
  return true;
}

function isStrictBursaDistrictStationPoint(pt: LedgerStationPoint): boolean {
  if (!isStrictBursaTr16StationPoint(pt)) {
    return false;
  }
  const idUpper = pt.stationId.trim().toUpperCase();
  for (const banned of NON_BURSA_LEDGER_STATION_IDS) {
    if (idUpper === banned || idUpper.startsWith(`${banned}_`)) {
      return false;
    }
  }
  const geo = resolveProvinceCode({ lat: pt.lat, lon: pt.lon });
  return geo.provinceCode === "TR-16";
}

function materializeDistrictStationPoint(
  raw: BursaDistrictLedgerStationInput,
  fallbackNowMs: number
): LedgerStationPoint | null {
  if (!raw || !raw.stationId || !Number.isFinite(raw.tempC)) {
    return null;
  }
  if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) {
    return null;
  }
  const obsMs =
    typeof raw.observedAtMs === "number" && Number.isFinite(raw.observedAtMs)
      ? raw.observedAtMs
      : fallbackNowMs;
  const utcHourKey =
    typeof raw.utcHourKey === "string" && raw.utcHourKey.trim().length > 0
      ? raw.utcHourKey.trim()
      : new Date(Math.floor(obsMs / 3600_000) * 3600_000).toISOString().slice(0, 13) + ":00";
  const precipMmHr =
    typeof raw.precipMmHr === "number" && Number.isFinite(raw.precipMmHr)
      ? Math.max(0, raw.precipMmHr)
      : 0;
  return {
    stationId: String(raw.stationId).trim(),
    utcHourKey,
    observedAtMs: obsMs,
    lat: raw.lat,
    lon: raw.lon,
    elevationM: Number.isFinite(raw.elevationM) ? raw.elevationM : 0,
    tempC: raw.tempC,
    dewPointC:
      raw.dewPointC !== undefined && raw.dewPointC !== null && Number.isFinite(raw.dewPointC)
        ? raw.dewPointC
        : null,
    pressureMslHpa:
      raw.pressureMslHpa !== undefined &&
      raw.pressureMslHpa !== null &&
      Number.isFinite(raw.pressureMslHpa)
        ? raw.pressureMslHpa
        : null,
    windSpeedKmh:
      raw.windSpeedKmh !== undefined &&
      raw.windSpeedKmh !== null &&
      Number.isFinite(raw.windSpeedKmh)
        ? raw.windSpeedKmh
        : null,
    windDirDeg:
      raw.windDirDeg !== undefined &&
      raw.windDirDeg !== null &&
      Number.isFinite(raw.windDirDeg)
        ? raw.windDirDeg
        : null,
    precipMmHr,
    hasPrecip: typeof raw.hasPrecip === "boolean" ? raw.hasPrecip : precipMmHr >= 0.1
  };
}

/**
 * Computes the active 6-hourly synoptic NWP assimilation cycle ID ("YYYY-MM-DDT00Z" | "06Z" | "12Z" | "18Z").
 * Operational centers publish ~3.5 hours after synoptic nominal time, so we lag by 3.5h to align cycles cleanly.
 */
export function computeSynopticCycleId(nowMs = Date.now()): string {
  const shifted = new Date(nowMs - 3.5 * 3600 * 1000);
  const ymd = shifted.toISOString().slice(0, 10);
  const cyc = Math.floor(shifted.getUTCHours() / 6) * 6;
  return `${ymd}T${String(cyc).padStart(2, "0")}Z`;
}

/**
 * Records fresh QC-passed Bursa (TR-16) station observations into `.data/bursa-tr16/ledger.json`.
 * Automatically strips perimeter neighbor stations (`LTFJ`, `LTBG`, cross-border PWS) emitted by
 * SHA-256 frozen `lib/bursa-mesh.ts`.
 *
 * 100% preserved for canonical `bursa-tr` bit-identity!
 */
export function recordStationObservationsToLedger(
  points: LedgerStationPoint[],
  forceFlush = false
): void {
  if (points.length === 0) return;
  const strictTr16Points = points.filter(
    (pt) => Number.isFinite(pt.tempC) && isStrictBursaTr16StationPoint(pt)
  );
  if (strictTr16Points.length === 0) return;

  const shard = loadLedgerShard("TR-16");
  const ledger = shard.ledger;
  let maxObsMs = shard.lastReferenceNowMs;
  let wroteAny = false;

  for (const pt of strictTr16Points) {
    const clonedPt = cloneIsolatedValue(pt);
    if (Number.isFinite(clonedPt.observedAtMs) && clonedPt.observedAtMs > maxObsMs) {
      maxObsMs = clonedPt.observedAtMs;
    }
    const stMap = ledger.stations[clonedPt.stationId]
      ? { ...ledger.stations[clonedPt.stationId] }
      : {};
    const existing = stMap[clonedPt.utcHourKey];
    if (!existing || clonedPt.observedAtMs >= existing.observedAtMs) {
      stMap[clonedPt.utcHourKey] = clonedPt;
      ledger.stations[clonedPt.stationId] = stMap;
      wroteAny = true;
    }
  }

  if (wroteAny) {
    shard.cloudWriteSeq += 1;
    shard.cloudDirty = true;
  }
  flushLedgerShardToDisk(shard, forceFlush, maxObsMs > 0 ? maxObsMs : undefined);
}

/**
 * Retrieves up to `maxAgeHours` of recorded canonical Bursa (TR-16) station history from `.data/bursa-tr16/ledger.json`.
 *
 * 100% preserved for canonical `bursa-tr` bit-identity!
 */
export function getStationHistoryFromLedger(
  stationIds?: string[],
  maxAgeHours = 72,
  nowMs = Date.now()
): LedgerStationPoint[] {
  const shard = loadLedgerShard("TR-16");
  const ledger = shard.ledger;
  const minMs = nowMs - maxAgeHours * 3600 * 1000;
  const out: LedgerStationPoint[] = [];
  const keys = stationIds ?? Object.keys(ledger.stations);

  for (const id of keys) {
    if (id.includes(PROVINCE_STATION_SEP)) continue;
    if (NON_BURSA_LEDGER_STATION_IDS.has(id.trim().toUpperCase())) continue;
    const stMap = ledger.stations[id];
    if (!stMap) continue;
    for (const pt of Object.values(stMap)) {
      if (!isStrictBursaTr16StationPoint(pt)) continue;
      if (pt.observedAtMs >= minMs && pt.observedAtMs <= nowMs + 1800_000) {
        out.push(cloneIsolatedValue(pt));
      }
    }
  }
  return out.sort((a, b) => a.observedAtMs - b.observedAtMs);
}

/**
 * Records Bursa (`TR-16`) district station observations (`19279` Yenişehir, `17984` İnegöl,
 * `18385` Mudanya, `17676` Uludağ, etc.) strictly into `.data/bursa-tr16/district-stations-ledger.json`
 * so canonical `bursa-tr`'s `.data/bursa-tr16/ledger.json` is NEVER contaminated.
 */
export function recordBursaDistrictStationObservationsToLedger(
  stations: ReadonlyArray<BursaDistrictLedgerStationInput>,
  nowMs?: number,
  forceFlush?: boolean
): void;
export function recordBursaDistrictStationObservationsToLedger(
  stations: ReadonlyArray<BursaDistrictLedgerStationInput>,
  forceFlush?: boolean
): void;
export function recordBursaDistrictStationObservationsToLedger(
  provinceCode: "TR-16",
  stations: ReadonlyArray<BursaDistrictLedgerStationInput>,
  forceFlushOrNowMs?: boolean | number
): void;
export function recordBursaDistrictStationObservationsToLedger(
  arg1: ReadonlyArray<BursaDistrictLedgerStationInput> | string,
  arg2?: number | boolean | ReadonlyArray<BursaDistrictLedgerStationInput>,
  arg3?: boolean | number
): void {
  let rawStations: ReadonlyArray<BursaDistrictLedgerStationInput>;
  let explicitNowMs: number | undefined;
  let forceFlush = false;

  if (typeof arg1 === "string") {
    if (arg1 !== "TR-16") {
      throw new Error(
        `[ZeroBleed] Invalid provinceCode "${arg1}" in recordBursaDistrictStationObservationsToLedger (expected "TR-16")`
      );
    }
    rawStations = Array.isArray(arg2) ? arg2 : [];
    if (typeof arg3 === "boolean") {
      forceFlush = arg3;
    } else if (typeof arg3 === "number" && Number.isFinite(arg3)) {
      explicitNowMs = arg3;
    }
  } else {
    rawStations = Array.isArray(arg1) ? arg1 : [];
    if (typeof arg2 === "number" && Number.isFinite(arg2)) {
      explicitNowMs = arg2;
      if (typeof arg3 === "boolean") {
        forceFlush = arg3;
      }
    } else if (typeof arg2 === "boolean") {
      forceFlush = arg2;
      if (typeof arg3 === "number" && Number.isFinite(arg3)) {
        explicitNowMs = arg3;
      }
    }
  }

  if (rawStations.length === 0) return;
  const fallbackNowMs = explicitNowMs ?? Date.now();

  const validDistrictPoints: LedgerStationPoint[] = [];
  let maxObsMs = explicitNowMs ?? 0;
  for (const item of rawStations) {
    const materialized = materializeDistrictStationPoint(item, fallbackNowMs);
    if (materialized && isStrictBursaDistrictStationPoint(materialized)) {
      validDistrictPoints.push(materialized);
      if (materialized.observedAtMs > maxObsMs) {
        maxObsMs = materialized.observedAtMs;
      }
    }
  }
  if (validDistrictPoints.length === 0) return;

  const shard = loadBursaDistrictLedgerShard();
  const ledger = shard.ledger;
  let wroteAny = false;

  for (const pt of validDistrictPoints) {
    const clonedPt = cloneIsolatedValue(pt);
    const stMap = ledger.stations[clonedPt.stationId]
      ? { ...ledger.stations[clonedPt.stationId] }
      : {};
    const existing = stMap[clonedPt.utcHourKey];
    if (!existing || clonedPt.observedAtMs >= existing.observedAtMs) {
      stMap[clonedPt.utcHourKey] = clonedPt;
      ledger.stations[clonedPt.stationId] = stMap;
      wroteAny = true;
    }
  }

  if (wroteAny) {
    shard.cloudWriteSeq += 1;
    shard.cloudDirty = true;
    flushLedgerShardToDisk(
      shard,
      forceFlush,
      maxObsMs > 0 ? maxObsMs : fallbackNowMs
    );
  }
}

/**
 * Retrieves up to `maxHours` of recorded Bursa (`TR-16`) district station history
 * exclusively from `.data/bursa-tr16/district-stations-ledger.json`.
 */
export function getBursaDistrictStationHistoryFromLedger(
  stationIds?: readonly string[],
  maxHours?: number,
  nowMs?: number
): LedgerStationPoint[];
export function getBursaDistrictStationHistoryFromLedger(
  maxHours: number,
  nowMs?: number,
  stationIds?: readonly string[]
): LedgerStationPoint[];
export function getBursaDistrictStationHistoryFromLedger(
  provinceCode: "TR-16",
  maxHours?: number,
  nowMs?: number,
  stationIds?: readonly string[]
): LedgerStationPoint[];
export function getBursaDistrictStationHistoryFromLedger(
  arg1?: readonly string[] | number | string,
  arg2?: number | readonly string[],
  arg3?: number | readonly string[],
  arg4?: readonly string[]
): LedgerStationPoint[] {
  let requestedIds: readonly string[] | undefined;
  let maxAgeHours = 72;
  let effectiveNowMs = Date.now();

  if (typeof arg1 === "string") {
    if (arg1 !== "TR-16") {
      throw new Error(
        `[ZeroBleed] Invalid provinceCode "${arg1}" in getBursaDistrictStationHistoryFromLedger (expected "TR-16")`
      );
    }
    if (typeof arg2 === "number" && Number.isFinite(arg2)) maxAgeHours = arg2;
    if (typeof arg3 === "number" && Number.isFinite(arg3)) effectiveNowMs = arg3;
    if (Array.isArray(arg4)) requestedIds = arg4;
  } else if (typeof arg1 === "number") {
    if (Number.isFinite(arg1)) maxAgeHours = arg1;
    if (typeof arg2 === "number" && Number.isFinite(arg2)) effectiveNowMs = arg2;
    if (Array.isArray(arg3)) requestedIds = arg3 as readonly string[];
  } else {
    if (Array.isArray(arg1)) requestedIds = arg1;
    if (typeof arg2 === "number" && Number.isFinite(arg2)) maxAgeHours = arg2;
    if (typeof arg3 === "number" && Number.isFinite(arg3)) effectiveNowMs = arg3;
  }

  const shard = loadBursaDistrictLedgerShard();
  const ledger = shard.ledger;
  const minMs = effectiveNowMs - maxAgeHours * 3600 * 1000;
  const out: LedgerStationPoint[] = [];
  const keys = requestedIds ?? Object.keys(ledger.stations);

  for (const id of keys) {
    if (id.includes(PROVINCE_STATION_SEP)) continue;
    if (NON_BURSA_LEDGER_STATION_IDS.has(id.trim().toUpperCase())) continue;
    const stMap = ledger.stations[id];
    if (!stMap) continue;
    for (const pt of Object.values(stMap)) {
      if (!isStrictBursaDistrictStationPoint(pt)) continue;
      if (pt.observedAtMs >= minMs && pt.observedAtMs <= effectiveNowMs + 1800_000) {
        out.push(cloneIsolatedValue(pt));
      }
    }
  }
  return out.sort((a, b) => a.observedAtMs - b.observedAtMs);
}

/**
 * Records fresh QC-passed station observations strictly into that province's isolated shard
 * (`.data/provinces/TR-XX/ledger.json`, `.data/bursa-tr16/ledger.json`, or `.data/global/ledger.json`).
 */
export function recordProvinceStationObservationsToLedger(
  provinceCode: ProvinceCode,
  points: LedgerStationPoint[],
  forceFlush = false
): void {
  if (!isValidProvinceCode(provinceCode)) {
    throw new Error(
      `[ZeroBleed] Invalid provinceCode "${String(provinceCode)}" in recordProvinceStationObservationsToLedger`
    );
  }
  if (provinceCode === "TR-16") {
    recordStationObservationsToLedger(points, forceFlush);
    return;
  }
  if (points.length === 0) return;

  const shard = loadLedgerShard(provinceCode);
  const ledger = shard.ledger;
  const useSingleFilePrefix = hasExplicitLegacyLedgerPath();
  let wroteAny = false;
  let maxObsMs = shard.lastReferenceNowMs;

  for (const pt of points) {
    if (!Number.isFinite(pt.tempC) || !pt.stationId) continue;
    const clonedPt = cloneIsolatedValue(pt);
    if (Number.isFinite(clonedPt.observedAtMs) && clonedPt.observedAtMs > maxObsMs) {
      maxObsMs = clonedPt.observedAtMs;
    }
    const bucketKey = useSingleFilePrefix
      ? `${provinceCode}${PROVINCE_STATION_SEP}${clonedPt.stationId}`
      : clonedPt.stationId;
    const stMap = ledger.stations[bucketKey] ? { ...ledger.stations[bucketKey] } : {};
    const existing = stMap[clonedPt.utcHourKey];
    if (!existing || clonedPt.observedAtMs >= existing.observedAtMs) {
      stMap[clonedPt.utcHourKey] = clonedPt;
      ledger.stations[bucketKey] = stMap;
      wroteAny = true;
    }
  }

  if (wroteAny) {
    shard.cloudWriteSeq += 1;
    shard.cloudDirty = true;
    flushLedgerShardToDisk(shard, forceFlush, maxObsMs > 0 ? maxObsMs : undefined);
  }
}

/**
 * Retrieves up to `maxAgeHours` of recorded station history strictly from `provinceCode`'s isolated shard.
 */
export function getProvinceStationHistoryFromLedger(
  provinceCode: ProvinceCode,
  maxAgeHours = 72,
  nowMs = Date.now(),
  stationIds?: string[]
): LedgerStationPoint[] {
  if (!isValidProvinceCode(provinceCode)) {
    throw new Error(
      `[ZeroBleed] Invalid provinceCode "${String(provinceCode)}" in getProvinceStationHistoryFromLedger`
    );
  }
  if (provinceCode === "TR-16") {
    return getStationHistoryFromLedger(stationIds, maxAgeHours, nowMs);
  }

  const shard = loadLedgerShard(provinceCode);
  const ledger = shard.ledger;
  const minMs = nowMs - maxAgeHours * 3600 * 1000;
  const useSingleFilePrefix = hasExplicitLegacyLedgerPath();
  const prefix = `${provinceCode}${PROVINCE_STATION_SEP}`;
  const requestedSet = stationIds ? new Set(stationIds) : null;

  const out: LedgerStationPoint[] = [];
  for (const [bucketKey, stMap] of Object.entries(ledger.stations)) {
    if (!stMap) continue;
    let rawStationId = bucketKey;
    if (useSingleFilePrefix) {
      if (!bucketKey.startsWith(prefix)) continue;
      rawStationId = bucketKey.slice(prefix.length);
    } else if (bucketKey.includes(PROVINCE_STATION_SEP)) {
      continue;
    }
    if (requestedSet && !requestedSet.has(rawStationId)) continue;

    for (const pt of Object.values(stMap)) {
      if (pt.observedAtMs >= minMs && pt.observedAtMs <= nowMs + 1800_000) {
        out.push(cloneIsolatedValue(pt));
      }
    }
  }

  return out.sort((a, b) => a.observedAtMs - b.observedAtMs);
}

/**
 * Records target surface truth + EMOS base residual at exact hour into the target's isolated shard
 * (supporting `"TR-16-DIST::"` routing into `district-stations-ledger.json`).
 */
export function recordTargetResidualToLedger(
  point: LedgerTargetResidualPoint,
  forceFlush = false
): void {
  const shard = loadLedgerShardForLocKey(point.locKey);
  const ledger = shard.ledger;
  const clonedPoint = cloneIsolatedValue(point);
  const locMap = ledger.targetHistory[clonedPoint.locKey]
    ? { ...ledger.targetHistory[clonedPoint.locKey] }
    : {};
  locMap[clonedPoint.utcHourKey] = clonedPoint;
  ledger.targetHistory[clonedPoint.locKey] = locMap;
  const refMs = Math.max(shard.lastReferenceNowMs, clonedPoint.observedAtMs);
  shard.cloudWriteSeq += 1;
  shard.cloudDirty = true;
  flushLedgerShardToDisk(shard, forceFlush, refMs > 0 ? refMs : undefined);
}

/**
 * Looks up the verified residual (T_obs - T_emos) from ~24 hours ago (searching [t-25h, t-23h])
 * ONLY within the target's isolated `locKey` & synoptic regime.
 */
export function getSameHour24hResidualFromLedger(params: {
  locKey: string;
  targetUtcMs: number;
  currentRegime: string;
}): number | null {
  const shard = loadLedgerShardForLocKey(params.locKey);
  const locMap = shard.ledger.targetHistory[params.locKey];
  if (!locMap) return null;

  const offsetsHours = [-24, -23, -25, -48];
  for (const offH of offsetsHours) {
    const probeKey =
      new Date(params.targetUtcMs + offH * 3600 * 1000).toISOString().slice(0, 13) + ":00";
    const match = locMap[probeKey];
    if (
      match &&
      match.residualC !== null &&
      Number.isFinite(match.residualC) &&
      (match.regime === params.currentRegime ||
        params.currentRegime === "SYNOPTIC_TRANSITION" ||
        match.regime === "SYNOPTIC_TRANSITION")
    ) {
      return match.residualC;
    }
  }
  return null;
}

/**
 * Returns today's true observed temperature extremes and accumulated precipitation recorded so far.
 */
export function getTodayObservedExtremesFromLedger(
  locKey: string,
  localDateYmd: string
): {
  minTempC: number | null;
  maxTempC: number | null;
  precipSumMm: number;
  observedHours: number;
} {
  const shard = loadLedgerShardForLocKey(locKey);
  const locMap = shard.ledger.targetHistory[locKey];
  if (!locMap) {
    return { minTempC: null, maxTempC: null, precipSumMm: 0, observedHours: 0 };
  }

  let minT = Infinity;
  let maxT = -Infinity;
  let precipSum = 0;
  let count = 0;

  for (const pt of Object.values(locMap)) {
    if (pt.localDateYmd !== localDateYmd) continue;
    if (Number.isFinite(pt.observedTempC)) {
      if (pt.observedTempC < minT) minT = pt.observedTempC;
      if (pt.observedTempC > maxT) maxT = pt.observedTempC;
      precipSum += Math.max(0, pt.precipMmHr);
      count++;
    }
  }

  return {
    minTempC: count > 0 ? minT : null,
    maxTempC: count > 0 ? maxT : null,
    precipSumMm: Number(precipSum.toFixed(2)),
    observedHours: count
  };
}

/**
 * Retrieves deep-cloned prior calibrated forecast runs (excluding `activeCycleId`).
 */
export function getPriorCalibratedRunsFromLedger(
  locKey: string,
  activeCycleId: string
): LedgerCalibratedRun[] {
  const shard = loadLedgerShardForLocKey(locKey);
  const runs = shard.ledger.calibratedRuns[locKey] ?? [];
  return cloneIsolatedValue(runs.filter((r) => r.cycleId !== activeCycleId));
}

/**
 * Saves or updates the calibrated 168-hour trajectory for `activeCycleId` using copy-on-write
 * (zero in-place `.push` or `.sort` mutation on shared arrays).
 */
export function saveCalibratedRunToLedger(
  locKey: string,
  run: LedgerCalibratedRun,
  forceFlush = false
): void {
  const shard = loadLedgerShardForLocKey(locKey);
  const existingRuns = shard.ledger.calibratedRuns[locKey] ?? [];
  const clonedRun = cloneIsolatedValue(run);

  const nextRuns = [...existingRuns];
  const idx = nextRuns.findIndex((r) => r.cycleId === clonedRun.cycleId);
  if (idx >= 0) {
    nextRuns[idx] = clonedRun;
  } else {
    nextRuns.push(clonedRun);
  }
  nextRuns.sort((a, b) => a.createdAtMs - b.createdAtMs);

  shard.ledger.calibratedRuns[locKey] = nextRuns.slice(-MAX_RUNS_PER_LOC);
  const refMs = Math.max(shard.lastReferenceNowMs, clonedRun.createdAtMs);
  shard.cloudWriteSeq += 1;
  shard.cloudDirty = true;
  flushLedgerShardToDisk(shard, forceFlush, refMs > 0 ? refMs : undefined);
}
