/**
 * ATMOS v5 — Server-Only 24-Hour Adaptive Radar State Persistent Store (M3)
 * File: lib/bursa-radar-adaptive-store.ts
 *
 * Server-only persistent store (NEVER imported by `components/**` or `context/**` — `RED-05`).
 * Physically isolated from `.data/bursa-tr16/ledger.json` and `cryo-ledger.json`:
 *  - Disk:  `<baseDir>/bursa-tr16/radar-adaptive-24h.json` (atomic tmp + rename)
 *  - Cloud: `atmos:v5:radar24:bursa-tr16` (Upstash Redis gzip envelope via `lib/cloud-kv.ts`)
 */

import {
  BURSA_RADAR_ADAPTIVE_WINDOW_MS,
  createEmptyBursaRadarAdaptiveLedger,
  pruneBursaRadarAdaptiveLedger,
  type BursaRadarAdaptiveLedgerSchema
} from "./bursa-radar-adaptive";
import {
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

export const CLOUD_BURSA_RADAR_ADAPTIVE_KEY =
  "atmos:v5:radar24:bursa-tr16" as const;

const ADAPTIVE_CLOUD_TTL_SECONDS = 36 * 3600; // 36h TTL for 24h rolling window
const ADAPTIVE_DISK_THROTTLE_MS = 5_000;
const ADAPTIVE_CLOUD_HYDRATE_TTL_MS = 90_000;

interface AdaptiveRadarShardRuntime {
  filePath: string;
  cloudKey: string;
  data: BursaRadarAdaptiveLedgerSchema;
  dirty: boolean;
  cloudDirty: boolean;
  lastDiskFlushWallMs: number;
  pendingTimer: ReturnType<typeof setTimeout> | null;
  cloudHydratedAtMs: number;
}

const adaptiveShards = new Map<string, AdaptiveRadarShardRuntime>();
const adaptiveHydrationInFlight = new Map<string, Promise<boolean>>();
let cachedBaseDir: string | null = null;
let cachedBaseDirEnv: string | undefined;

function resolveAdaptiveBaseDataDir(): string {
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
      // Fall through to next writable dir
    }
  }

  cachedBaseDir = "/tmp/atmos-v5-data";
  cachedBaseDirEnv = envDataDir;
  return cachedBaseDir;
}

export function resolveBursaRadarAdaptiveCloudKey(): string {
  return CLOUD_BURSA_RADAR_ADAPTIVE_KEY;
}

export function resolveBursaRadarAdaptivePath(): string {
  const baseDir = resolveAdaptiveBaseDataDir();
  if (!nodePath) {
    return `${baseDir}/bursa-tr16/radar-adaptive-24h.json`;
  }
  return nodePath.join(baseDir, "bursa-tr16", "radar-adaptive-24h.json");
}

function isValidAdaptiveSchema(val: unknown): val is BursaRadarAdaptiveLedgerSchema {
  if (!val || typeof val !== "object") return false;
  const obj = val as Partial<BursaRadarAdaptiveLedgerSchema>;
  return (
    obj.version === 1 &&
    typeof obj.updatedAtMs === "number" &&
    typeof obj.lastRadarFrameTimeMs === "number" &&
    Array.isArray(obj.recentSystems24h) &&
    Boolean(obj.pointAdaptiveBias) &&
    typeof obj.pointAdaptiveBias === "object"
  );
}

function getOrLoadAdaptiveShard(nowMs = Date.now()): AdaptiveRadarShardRuntime {
  const filePath = resolveBursaRadarAdaptivePath();
  const cloudKey = CLOUD_BURSA_RADAR_ADAPTIVE_KEY;
  const registryKey = hasCustomCloudKvTransport()
    ? `${filePath}::${cloudKey}`
    : filePath;

  const existing = adaptiveShards.get(registryKey);
  if (existing) return existing;

  let loaded: BursaRadarAdaptiveLedgerSchema | null = null;
  if (nodeFs) {
    try {
      if (nodeFs.existsSync(filePath)) {
        const raw = nodeFs.readFileSync(filePath, "utf8");
        const parsed = JSON.parse(raw) as unknown;
        if (isValidAdaptiveSchema(parsed)) {
          loaded = parsed;
        }
      }
    } catch {
      loaded = null;
    }
  }

  const data = loaded ?? createEmptyBursaRadarAdaptiveLedger(nowMs);
  pruneBursaRadarAdaptiveLedger(data, nowMs);

  const shard: AdaptiveRadarShardRuntime = {
    filePath,
    cloudKey,
    data,
    dirty: false,
    cloudDirty: false,
    lastDiskFlushWallMs: 0,
    pendingTimer: null,
    cloudHydratedAtMs: 0
  };
  adaptiveShards.set(registryKey, shard);
  return shard;
}

function writeAdaptiveShardToDiskSync(shard: AdaptiveRadarShardRuntime): void {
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

function scheduleAdaptiveDiskFlush(
  shard: AdaptiveRadarShardRuntime,
  flushSync = false
): void {
  shard.dirty = true;
  shard.cloudDirty = true;
  const nowWall = Date.now();
  if (flushSync || nowWall - shard.lastDiskFlushWallMs >= ADAPTIVE_DISK_THROTTLE_MS) {
    if (shard.pendingTimer) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
    writeAdaptiveShardToDiskSync(shard);
    return;
  }
  if (!shard.pendingTimer) {
    const delay = Math.max(
      150,
      ADAPTIVE_DISK_THROTTLE_MS - (nowWall - shard.lastDiskFlushWallMs)
    );
    shard.pendingTimer = setTimeout(() => {
      shard.pendingTimer = null;
      if (shard.dirty) {
        writeAdaptiveShardToDiskSync(shard);
      }
    }, delay);
    if (typeof shard.pendingTimer.unref === "function") {
      shard.pendingTimer.unref();
    }
  }
}

function mergeRemoteAdaptiveSchema(
  local: BursaRadarAdaptiveLedgerSchema,
  remote: BursaRadarAdaptiveLedgerSchema,
  nowMs: number
): void {
  const remoteNewerFrame =
    remote.lastRadarFrameTimeMs > local.lastRadarFrameTimeMs;

  if (remoteNewerFrame) {
    local.lastRadarFrameTimeMs = remote.lastRadarFrameTimeMs;
    local.activeSystem = remote.activeSystem
      ? { ...remote.activeSystem }
      : null;
    local.pointKinematics22 = remote.pointKinematics22
      ? structuredClone(remote.pointKinematics22)
      : {};
  } else if (
    remote.lastRadarFrameTimeMs === local.lastRadarFrameTimeMs &&
    remote.activeSystem &&
    (!local.activeSystem ||
      remote.activeSystem.sampleCount > local.activeSystem.sampleCount ||
      remote.activeSystem.lastUpdatedAtMs > local.activeSystem.lastUpdatedAtMs)
  ) {
    local.activeSystem = { ...remote.activeSystem };
    if (remote.pointKinematics22) {
      local.pointKinematics22 = structuredClone(remote.pointKinematics22);
    }
  }

  // Merge recentSystems24h by systemId
  const sysMap = new Map<string, (typeof local.recentSystems24h)[number]>();
  for (const s of local.recentSystems24h ?? []) {
    if (s && s.systemId) sysMap.set(s.systemId, s);
  }
  for (const s of remote.recentSystems24h ?? []) {
    if (!s || !s.systemId) continue;
    const prev = sysMap.get(s.systemId);
    if (!prev || s.lastUpdatedAtMs > prev.lastUpdatedAtMs) {
      sysMap.set(s.systemId, { ...s });
    }
  }
  local.recentSystems24h = Array.from(sysMap.values());

  // Merge pointAdaptiveBias
  for (const [k, entry] of Object.entries(remote.pointAdaptiveBias ?? {})) {
    const prev = local.pointAdaptiveBias[k];
    if (!prev || entry.lastUpdatedAtMs > prev.lastUpdatedAtMs) {
      local.pointAdaptiveBias[k] = { ...entry };
    }
  }

  // Merge thermoBaseline22 (keep freshest non-expired)
  if (
    remote.thermoBaseline22 &&
    remote.thermoBaseline22.expiresAtMs > nowMs &&
    (!local.thermoBaseline22 ||
      remote.thermoBaseline22.savedAtMs > local.thermoBaseline22.savedAtMs)
  ) {
    local.thermoBaseline22 = structuredClone(remote.thermoBaseline22);
  }

  local.updatedAtMs = Math.max(local.updatedAtMs, remote.updatedAtMs ?? 0);
  const pruneRef = Math.max(nowMs, local.updatedAtMs - BURSA_RADAR_ADAPTIVE_WINDOW_MS * 0 + 0);
  pruneBursaRadarAdaptiveLedger(local, pruneRef);
}

/**
 * Non-destructive hydration of the 24h adaptive radar ledger from Cloud KV.
 */
export async function hydrateBursaRadarAdaptiveFromCloud(
  force = false
): Promise<boolean> {
  if (!isCloudKvEnabled()) return false;
  const nowMs = Date.now();
  const shard = getOrLoadAdaptiveShard(nowMs);
  if (!force && nowMs - shard.cloudHydratedAtMs < ADAPTIVE_CLOUD_HYDRATE_TTL_MS) {
    return true;
  }

  const inflightKey = `${shard.filePath}::${shard.cloudKey}`;
  const existing = adaptiveHydrationInFlight.get(inflightKey);
  if (existing) return existing;

  const task = (async (): Promise<boolean> => {
    try {
      const remote = await cloudKvGetJson<BursaRadarAdaptiveLedgerSchema>(
        shard.cloudKey
      );
      if (remote && isValidAdaptiveSchema(remote)) {
        mergeRemoteAdaptiveSchema(shard.data, remote, Date.now());
      }
      shard.cloudHydratedAtMs = Date.now();
      return remote !== null;
    } catch {
      return false;
    } finally {
      adaptiveHydrationInFlight.delete(inflightKey);
    }
  })();

  adaptiveHydrationInFlight.set(inflightKey, task);
  return task;
}

export function loadBursaRadarAdaptiveLedger(
  nowMs = Date.now()
): BursaRadarAdaptiveLedgerSchema {
  const shard = getOrLoadAdaptiveShard(nowMs);
  pruneBursaRadarAdaptiveLedger(shard.data, nowMs);
  return structuredClone(shard.data);
}

export function saveBursaRadarAdaptiveLedger(
  ledger: BursaRadarAdaptiveLedgerSchema,
  options?: { flushSync?: boolean }
): void {
  const nowMs = Number.isFinite(ledger.updatedAtMs) ? ledger.updatedAtMs : Date.now();
  const shard = getOrLoadAdaptiveShard(nowMs);
  const nextData = structuredClone(ledger);
  pruneBursaRadarAdaptiveLedger(nextData, nowMs);
  shard.data = nextData;
  scheduleAdaptiveDiskFlush(shard, Boolean(options?.flushSync));
}

export function flushAllPendingBursaRadarAdaptiveSync(): void {
  for (const shard of adaptiveShards.values()) {
    if (shard.pendingTimer) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
    if (shard.dirty) {
      writeAdaptiveShardToDiskSync(shard);
    }
  }
}

export async function flushPendingBursaRadarAdaptiveToCloud(): Promise<number> {
  if (!isCloudKvEnabled()) return 0;
  let written = 0;
  for (const shard of adaptiveShards.values()) {
    if (!shard.cloudDirty) continue;
    try {
      const ok = await cloudKvSetJson(
        shard.cloudKey,
        shard.data,
        ADAPTIVE_CLOUD_TTL_SECONDS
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

export function resetBursaRadarAdaptiveStoreForTests(options?: {
  clearDisk?: boolean;
}): void {
  for (const shard of adaptiveShards.values()) {
    if (shard.pendingTimer) {
      clearTimeout(shard.pendingTimer);
      shard.pendingTimer = null;
    }
  }
  if (options?.clearDisk && nodeFs) {
    try {
      const p = resolveBursaRadarAdaptivePath();
      if (nodeFs.existsSync(p)) {
        nodeFs.unlinkSync(p);
      }
    } catch {
      // Ignore cleanup errors
    }
  }
  adaptiveShards.clear();
  adaptiveHydrationInFlight.clear();
  cachedBaseDir = null;
  cachedBaseDirEnv = undefined;
}
