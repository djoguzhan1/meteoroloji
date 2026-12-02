/**
 * ATMOS CRYOSPHERE v6.2 — Faz K1: Dual-Isolated L4 Cryo Learning Ledgers
 * (`lib/bursa-cryosphere-ledger.ts`)
 *
 * Server-only persistent L4 Cryo bias store (NEVER imported by `components/**` or `context/**` — `RED-05`).
 * Physically separates canonical Bursa Merkez (`bursa-tr`) from all 19 Bursa districts/passes so:
 *  1. `.data/bursa-tr16/ledger.json` (SHA-256 tested by `RED-01` Step 3) is touched 0 bytes.
 *  2. Canonical `bursa-tr` ONLY reads/writes:
 *     - Disk:  `<baseDir>/bursa-tr16/cryo-ledger.json`
 *     - Cloud: `atmos:v5:cryo:bursa-tr16`
 *  3. All 19 Bursa districts/passes ONLY read/write:
 *     - Disk:  `<baseDir>/bursa-tr16/district-cryo-ledger.json`
 *     - Cloud: `atmos:v5:cryo:bursa-tr16-dist`
 *
 * Tracks rolling 72h entries per scope & `locKey`:
 *  - `precipSamples`: regime-gated multiplicative precipitation bias `B_precip ∈ [0.72, 1.38]`
 *    (requires `>= 3` wet samples `>= 0.2 mm/h`, Bayesian shrinkage toward `1.0`).
 *  - `snowLineSamples`: damped snow-line offset `snowLineBiasM ∈ [-250, +250] m`
 *    (requires `>= 2` unique-hour samples, shrinkage toward `0`).
 */

import {
  CLOUD_BURSA_CRYO_LEDGER_KEY,
  CLOUD_BURSA_DISTRICT_CRYO_LEDGER_KEY,
  cloudKvGetJson,
  cloudKvSetJson,
  hasCustomCloudKvTransport,
  isCloudKvEnabled
} from "./cloud-kv";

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

export type BursaCryoLedgerScope = "canonical" | "district";

export interface CryoPrecipBiasSample {
  locKey: string;
  utcHourKey: string; // "YYYY-MM-DDTHH:00"
  observedAtMs: number;
  regime: string;
  gaugeMmHr: number;
  predictedMmHr: number;
}

export interface CryoSnowLineBiasSample {
  locKey: string;
  utcHourKey: string; // "YYYY-MM-DDTHH:00"
  observedAtMs: number;
  observedSnowLineM: number;
  predictedSnowLineM: number;
}

export interface CryoLedgerDiskSchema {
  version: 1;
  scope: BursaCryoLedgerScope;
  updatedAtMs: number;
  precipSamples: Record<string, CryoPrecipBiasSample>;
  snowLineSamples: Record<string, CryoSnowLineBiasSample>;
}

interface CryoLedgerShardRuntime {
  scope: BursaCryoLedgerScope;
  filePath: string;
  cloudKey: string;
  data: CryoLedgerDiskSchema;
  dirty: boolean;
  cloudDirty: boolean;
  lastDiskFlushWallMs: number;
  pendingTimer: ReturnType<typeof setTimeout> | null;
  cloudHydratedAtMs: number;
}

const CRYO_RETENTION_MS = 72 * 3600 * 1000; // 72 hours rolling window
const CRYO_CLOUD_TTL_SECONDS = 96 * 3600; // 96 hours Redis TTL
const CRYO_DISK_THROTTLE_MS = 15_000;
const CRYO_CLOUD_HYDRATE_TTL_MS = 180_000;

const cryoShards = new Map<string, CryoLedgerShardRuntime>();
const cryoHydrationInFlight = new Map<string, Promise<boolean>>();
let cachedCryoBaseDir: string | null = null;
let cachedCryoBaseDirEnv: string | undefined;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function emptyCryoSchema(scope: BursaCryoLedgerScope): CryoLedgerDiskSchema {
  return {
    version: 1,
    scope,
    updatedAtMs: 0,
    precipSamples: {},
    snowLineSamples: {}
  };
}

function resolveCryoBaseDataDir(): string {
  if (!nodeFs || !nodePath) return "/tmp/atmos-v5-data";

  const envDataDir =
    typeof process !== "undefined" && process.env?.ATMOS_DATA_DIR
      ? process.env.ATMOS_DATA_DIR.trim()
      : undefined;

  if (cachedCryoBaseDir && cachedCryoBaseDirEnv === envDataDir) {
    return cachedCryoBaseDir;
  }

  const candidates = envDataDir
    ? [nodePath.resolve(envDataDir), "/tmp/atmos-v5-data"]
    : [nodePath.resolve(process.cwd(), ".data"), "/tmp/atmos-v5-data"];

  for (const candidate of candidates) {
    try {
      nodeFs.mkdirSync(candidate, { recursive: true });
      nodeFs.accessSync(candidate, nodeFs.constants.W_OK);
      cachedCryoBaseDir = candidate;
      cachedCryoBaseDirEnv = envDataDir;
      return candidate;
    } catch {
      // Fall through to next writable dir
    }
  }

  cachedCryoBaseDir = "/tmp/atmos-v5-data";
  cachedCryoBaseDirEnv = envDataDir;
  return cachedCryoBaseDir;
}

export function resolveBursaCryoLedgerCloudKey(scope: BursaCryoLedgerScope): string {
  return scope === "canonical"
    ? CLOUD_BURSA_CRYO_LEDGER_KEY
    : CLOUD_BURSA_DISTRICT_CRYO_LEDGER_KEY;
}

/**
 * Resolves the physically isolated disk shard path for each Cryo ledger scope:
 *  - `"canonical"` -> `<baseDir>/bursa-tr16/cryo-ledger.json`
 *  - `"district"`  -> `<baseDir>/bursa-tr16/district-cryo-ledger.json`
 */
export function resolveBursaCryoLedgerPath(scope: BursaCryoLedgerScope): string {
  const legacyPath =
    typeof process !== "undefined" && process.env?.ATMOS_LEDGER_PATH
      ? process.env.ATMOS_LEDGER_PATH.trim()
      : "";
  if (legacyPath.length > 0) {
    return scope === "canonical"
      ? `${legacyPath}.cryo-canonical.json`
      : `${legacyPath}.cryo-district.json`;
  }

  const baseDir = resolveCryoBaseDataDir();
  const fileName =
    scope === "canonical" ? "cryo-ledger.json" : "district-cryo-ledger.json";
  if (!nodePath) {
    return `${baseDir}/bursa-tr16/${fileName}`;
  }
  return nodePath.join(baseDir, "bursa-tr16", fileName);
}

function pruneCryoSchema(schema: CryoLedgerDiskSchema, referenceNowMs: number): void {
  const cutoffMs = referenceNowMs - CRYO_RETENTION_MS;
  for (const [k, sample] of Object.entries(schema.precipSamples)) {
    if (!sample || !Number.isFinite(sample.observedAtMs) || sample.observedAtMs < cutoffMs) {
      delete schema.precipSamples[k];
    }
  }
  for (const [k, sample] of Object.entries(schema.snowLineSamples)) {
    if (!sample || !Number.isFinite(sample.observedAtMs) || sample.observedAtMs < cutoffMs) {
      delete schema.snowLineSamples[k];
    }
  }
}

function loadCryoShard(scope: BursaCryoLedgerScope): CryoLedgerShardRuntime {
  const filePath = resolveBursaCryoLedgerPath(scope);
  const cloudKey = resolveBursaCryoLedgerCloudKey(scope);
  const registryKey =
    hasCustomCloudKvTransport() ? `${filePath}::${cloudKey}` : filePath;

  const existing = cryoShards.get(registryKey);
  if (existing) return existing;

  let loaded: CryoLedgerDiskSchema | null = null;
  if (nodeFs) {
    try {
      if (nodeFs.existsSync(filePath)) {
        const raw = nodeFs.readFileSync(filePath, "utf8");
        const parsed = JSON.parse(raw) as CryoLedgerDiskSchema;
        if (
          parsed &&
          parsed.version === 1 &&
          parsed.scope === scope &&
          parsed.precipSamples &&
          parsed.snowLineSamples
        ) {
          loaded = parsed;
        }
      }
    } catch {
      loaded = null;
    }
  }

  const shard: CryoLedgerShardRuntime = {
    scope,
    filePath,
    cloudKey,
    data: loaded ?? emptyCryoSchema(scope),
    dirty: false,
    cloudDirty: false,
    lastDiskFlushWallMs: 0,
    pendingTimer: null,
    cloudHydratedAtMs: 0
  };
  cryoShards.set(registryKey, shard);
  return shard;
}

function writeShardToDiskSync(shard: CryoLedgerShardRuntime): void {
  if (!nodeFs || !nodePath) return;
  try {
    const dir = nodePath.dirname(shard.filePath);
    nodeFs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${shard.filePath}.${process.pid}.tmp`;
    nodeFs.writeFileSync(tmpPath, JSON.stringify(shard.data), "utf8");
    nodeFs.renameSync(tmpPath, shard.filePath);
    shard.dirty = false;
    shard.lastDiskFlushWallMs = Date.now();
  } catch {
    // Non-fatal in read-only runtimes
  }
}

function scheduleCryoDiskFlush(shard: CryoLedgerShardRuntime): void {
  shard.dirty = true;
  shard.cloudDirty = true;
  const nowWall = Date.now();
  if (nowWall - shard.lastDiskFlushWallMs >= CRYO_DISK_THROTTLE_MS) {
    writeShardToDiskSync(shard);
    return;
  }
  if (!shard.pendingTimer) {
    const delay = Math.max(250, CRYO_DISK_THROTTLE_MS - (nowWall - shard.lastDiskFlushWallMs));
    shard.pendingTimer = setTimeout(() => {
      shard.pendingTimer = null;
      if (shard.dirty) {
        writeShardToDiskSync(shard);
      }
    }, delay);
    if (typeof shard.pendingTimer.unref === "function") {
      shard.pendingTimer.unref();
    }
  }
}

function mergeRemoteCryoSchema(
  local: CryoLedgerDiskSchema,
  remote: CryoLedgerDiskSchema
): void {
  for (const [k, s] of Object.entries(remote.precipSamples ?? {})) {
    const prev = local.precipSamples[k];
    if (!prev || s.observedAtMs > prev.observedAtMs) {
      local.precipSamples[k] = { ...s };
    }
  }
  for (const [k, s] of Object.entries(remote.snowLineSamples ?? {})) {
    const prev = local.snowLineSamples[k];
    if (!prev || s.observedAtMs > prev.observedAtMs) {
      local.snowLineSamples[k] = { ...s };
    }
  }
  local.updatedAtMs = Math.max(local.updatedAtMs, remote.updatedAtMs ?? 0);
}

/**
 * Non-destructive hydration of a single Cryo ledger scope from Upstash Redis (`gz1:`).
 * Canonical `bursa-tr` ONLY hydrates `"canonical"`; districts ONLY hydrate `"district"`.
 */
export async function hydrateBursaCryoLedgerFromCloud(
  scope: BursaCryoLedgerScope
): Promise<boolean> {
  if (!isCloudKvEnabled()) return false;
  const shard = loadCryoShard(scope);
  const nowMs = Date.now();
  if (nowMs - shard.cloudHydratedAtMs < CRYO_CLOUD_HYDRATE_TTL_MS) {
    return true;
  }

  const inflightKey = shard.cloudKey;
  const existing = cryoHydrationInFlight.get(inflightKey);
  if (existing) return existing;

  const task = (async (): Promise<boolean> => {
    try {
      const remote = await cloudKvGetJson<CryoLedgerDiskSchema>(shard.cloudKey);
      if (
        remote &&
        remote.version === 1 &&
        remote.scope === scope &&
        remote.precipSamples &&
        remote.snowLineSamples
      ) {
        mergeRemoteCryoSchema(shard.data, remote);
        const pruneRefMs =
          shard.data.updatedAtMs > 0 ? shard.data.updatedAtMs : Date.now();
        pruneCryoSchema(shard.data, pruneRefMs);
      }
      shard.cloudHydratedAtMs = Date.now();
      return remote !== null;
    } catch {
      return false;
    } finally {
      cryoHydrationInFlight.delete(inflightKey);
    }
  })();

  cryoHydrationInFlight.set(inflightKey, task);
  return task;
}

export function flushAllPendingBursaCryoLedgersSync(): void {
  for (const shard of cryoShards.values()) {
    if (shard.pendingTimer) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
    if (shard.dirty) {
      writeShardToDiskSync(shard);
    }
  }
}

export async function flushPendingBursaCryoLedgersToCloud(): Promise<number> {
  if (!isCloudKvEnabled()) return 0;
  let written = 0;
  for (const shard of cryoShards.values()) {
    if (!shard.cloudDirty) continue;
    try {
      const ok = await cloudKvSetJson(
        shard.cloudKey,
        shard.data,
        CRYO_CLOUD_TTL_SECONDS
      );
      if (ok) {
        shard.cloudDirty = false;
        written++;
      }
    } catch {
      // Non-fatal
    }
  }
  return written;
}

/**
 * Resets in-memory Cryo ledger runtime caches (called by `resetWeatherRuntimeCachesForTests()`).
 * Pass `{ clearDisk: true }` only in dedicated unit tests that want a blank slate on disk.
 */
export function resetBursaCryoLedgersForTests(options?: { clearDisk?: boolean }): void {
  for (const shard of cryoShards.values()) {
    if (shard.pendingTimer) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
  }
  if (options?.clearDisk && nodeFs) {
    for (const scope of ["canonical", "district"] as const) {
      try {
        const p = resolveBursaCryoLedgerPath(scope);
        if (nodeFs.existsSync(p)) {
          nodeFs.unlinkSync(p);
        }
      } catch {
        // Ignore cleanup errors
      }
    }
  }
  cryoShards.clear();
  cryoHydrationInFlight.clear();
  cachedCryoBaseDir = null;
  cachedCryoBaseDirEnv = undefined;
}

// ============================================================================
// RECORDING & ROLLING 72h BIAS ESTIMATORS
// ============================================================================

function normalizeScopeLocKey(scope: BursaCryoLedgerScope, locKey: string): string {
  if (scope === "canonical") return "bursa-tr";
  return locKey.trim() || "bursa-district-unknown";
}

export function recordBursaCryoPrecipSample(
  scope: BursaCryoLedgerScope,
  sample: CryoPrecipBiasSample
): void {
  if (
    !Number.isFinite(sample.observedAtMs) ||
    !Number.isFinite(sample.gaugeMmHr) ||
    !Number.isFinite(sample.predictedMmHr)
  ) {
    return;
  }
  // Only record meaningful wet observations or wet predictions (`>= 0.2 mm/h`)
  if (sample.gaugeMmHr < 0.2 && sample.predictedMmHr < 0.2) return;

  const shard = loadCryoShard(scope);
  const normLoc = normalizeScopeLocKey(scope, sample.locKey);
  const entryKey = `${normLoc}::${sample.utcHourKey}`;
  shard.data.precipSamples[entryKey] = {
    locKey: normLoc,
    utcHourKey: sample.utcHourKey,
    observedAtMs: sample.observedAtMs,
    regime: sample.regime || "UNKNOWN",
    gaugeMmHr: Number(Math.max(0, sample.gaugeMmHr).toFixed(2)),
    predictedMmHr: Number(Math.max(0, sample.predictedMmHr).toFixed(2))
  };
  shard.data.updatedAtMs = Math.max(shard.data.updatedAtMs, sample.observedAtMs);
  pruneCryoSchema(shard.data, sample.observedAtMs);
  scheduleCryoDiskFlush(shard);
}

export function recordBursaCryoSnowLineSample(
  scope: BursaCryoLedgerScope,
  sample: CryoSnowLineBiasSample
): void {
  if (
    !Number.isFinite(sample.observedAtMs) ||
    !Number.isFinite(sample.observedSnowLineM) ||
    !Number.isFinite(sample.predictedSnowLineM)
  ) {
    return;
  }

  const shard = loadCryoShard(scope);
  const normLoc = normalizeScopeLocKey(scope, sample.locKey);
  const entryKey = `${normLoc}::${sample.utcHourKey}`;
  shard.data.snowLineSamples[entryKey] = {
    locKey: normLoc,
    utcHourKey: sample.utcHourKey,
    observedAtMs: sample.observedAtMs,
    observedSnowLineM: Math.round(clamp(sample.observedSnowLineM, 0, 4500)),
    predictedSnowLineM: Math.round(clamp(sample.predictedSnowLineM, 0, 4500))
  };
  shard.data.updatedAtMs = Math.max(shard.data.updatedAtMs, sample.observedAtMs);
  pruneCryoSchema(shard.data, sample.observedAtMs);
  scheduleCryoDiskFlush(shard);
}

export interface BursaCryoPrecipBiasEstimate {
  multiplier: number;
  sampleCount: number;
  regimeMatched: boolean;
}

/**
 * Computes rolling 72h regime-gated multiplicative precipitation bias `B_precip ∈ [0.72, 1.38]`.
 * Requires `>= 3` wet samples (`>= 0.2 mm/h`) for the scoped `locKey`, with Bayesian shrinkage toward `1.0`.
 */
export function computeBursaCryoPrecipBias(
  scope: BursaCryoLedgerScope,
  params: { locKey: string; regime: string; nowMs?: number }
): BursaCryoPrecipBiasEstimate {
  const nowMs = params.nowMs ?? Date.now();
  const normLoc = normalizeScopeLocKey(scope, params.locKey);
  const shard = loadCryoShard(scope);
  const cutoffMs = nowMs - CRYO_RETENTION_MS;

  const validAll = Object.values(shard.data.precipSamples).filter(
    (s) =>
      s.locKey === normLoc &&
      s.observedAtMs >= cutoffMs &&
      s.observedAtMs <= nowMs + 600_000 &&
      (s.gaugeMmHr >= 0.2 || s.predictedMmHr >= 0.2) &&
      s.predictedMmHr >= 0.1
  );

  const validRegime = validAll.filter((s) => s.regime === params.regime);
  const useRegime = validRegime.length >= 3;
  const pool = useRegime ? validRegime : validAll;

  if (pool.length < 3) {
    return {
      multiplier: 1.0,
      sampleCount: pool.length,
      regimeMatched: false
    };
  }

  let wSum = 0;
  let logRatioSum = 0;
  for (const s of pool) {
    const ageHours = Math.max(0, (nowMs - s.observedAtMs) / 3_600_000);
    const w = Math.exp(-ageHours / 36);
    const ratio = clamp((s.gaugeMmHr + 0.15) / (s.predictedMmHr + 0.15), 0.45, 2.2);
    logRatioSum += w * Math.log(ratio);
    wSum += w;
  }

  if (wSum <= 0) {
    return { multiplier: 1.0, sampleCount: pool.length, regimeMatched: useRegime };
  }

  const rawMult = Math.exp(logRatioSum / wSum);
  const shrinkage = pool.length / (pool.length + 3.0);
  const shrunk = 1.0 + shrinkage * (rawMult - 1.0);
  return {
    multiplier: Number(clamp(shrunk, 0.72, 1.38).toFixed(3)),
    sampleCount: pool.length,
    regimeMatched: useRegime
  };
}

export interface BursaCryoSnowLineBiasEstimate {
  snowLineBiasM: number;
  sampleCount: number;
}

/**
 * Computes rolling 72h damped snow-line elevation bias (`observed - predicted`) in `[-250, +250] m`.
 * Requires `>= 2` unique-hour samples for the scoped `locKey`, with shrinkage toward `0`.
 */
export function computeBursaCryoSnowLineBias(
  scope: BursaCryoLedgerScope,
  params: { locKey: string; nowMs?: number }
): BursaCryoSnowLineBiasEstimate {
  const nowMs = params.nowMs ?? Date.now();
  const normLoc = normalizeScopeLocKey(scope, params.locKey);
  const shard = loadCryoShard(scope);
  const cutoffMs = nowMs - CRYO_RETENTION_MS;

  const pool = Object.values(shard.data.snowLineSamples).filter(
    (s) =>
      s.locKey === normLoc &&
      s.observedAtMs >= cutoffMs &&
      s.observedAtMs <= nowMs + 600_000
  );

  if (pool.length < 2) {
    return { snowLineBiasM: 0, sampleCount: pool.length };
  }

  let wSum = 0;
  let diffSum = 0;
  for (const s of pool) {
    const ageHours = Math.max(0, (nowMs - s.observedAtMs) / 3_600_000);
    const w = Math.exp(-ageHours / 36);
    const diff = clamp(s.observedSnowLineM - s.predictedSnowLineM, -450, 450);
    diffSum += w * diff;
    wSum += w;
  }

  if (wSum <= 0) {
    return { snowLineBiasM: 0, sampleCount: pool.length };
  }

  const rawBias = diffSum / wSum;
  const shrinkage = pool.length / (pool.length + 2.0);
  return {
    snowLineBiasM: Math.round(clamp(rawBias * shrinkage, -250, 250)),
    sampleCount: pool.length
  };
}

/** Read-only diagnostic snapshot of a Cryo ledger scope (for tests & observability). */
export function inspectBursaCryoLedgerSnapshot(
  scope: BursaCryoLedgerScope
): CryoLedgerDiskSchema {
  const shard = loadCryoShard(scope);
  return structuredClone(shard.data);
}
