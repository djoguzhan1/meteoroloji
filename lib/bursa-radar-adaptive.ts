/**
 * ATMOS v5 — 24-Hour Adaptive Radar Learning State Engine & Symbol Synthesizer (M3)
 * File: lib/bursa-radar-adaptive.ts
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports, ZERO server-module imports (`RED-05` safe).
 * Implements:
 *  - Immediate precipitation system entry detection (inside Bursa core `>= 18 dBZ` >= 6 clustered pixels,
 *    OR upwind `>= 24 dBZ` >= 4 clustered pixels projecting onto any of the 22 Bursa points with `eta <= 120 min`)
 *  - Online exponentially-weighted RLS/Bayesian Z-R & Z-S learning (`learnedZrMultiplier`,
 *    `learnedZsMultiplier`, `emaGrowthDbzPerMin`, `pointAdaptiveBias`, `learningConfidence`)
 *  - 24-hour rolling window (`24 * 3600_000 ms`) & > 90 min dry-radar system reset
 *  - 22-point location-by-location warning symbol synthesis via `evaluateBursaBrainForMatrix22()`
 */

import {
  BURSA_BRAIN_MODEL_VERSION,
  evaluateBursaBrainForMatrix22,
  type BursaBrainLocationFeatures,
  type BursaPhenomenonId
} from "./bursa-brain-engine";
import {
  BURSA_CRYOSPHERE_22_POINTS,
  type BursaCryospherePointSpec
} from "./bursa-cryosphere-tomography";
import type {
  Bursa2dRadarPointForecast,
  BursaRadarQuadSector
} from "./bursa-radar-2d";
import { dbzToRainRateMmHr } from "./radar-palette";

export const BURSA_RADAR_ADAPTIVE_WINDOW_MS = 24 * 3600_000;
export const BURSA_RADAR_DRY_RESET_MS = 90 * 60_000;
export const BURSA_THERMO_BASELINE_TTL_MS = 3 * 3600_000;

export const BURSA_CORE_GEO_BOUNDS = {
  minLat: 39.55,
  maxLat: 40.75,
  minLon: 27.95,
  maxLon: 29.95
} as const;

export interface Bursa22ThermoBaselineEntry {
  pointId: string;
  districtKey: string;
  nameTr: string;
  subBasin: string;
  lat: number;
  lon: number;
  elevationM: number;
  temp2mC: number;
  wetBulbC: number;
  dewPointC: number;
  rhPct: number;
  windSpeedKmh: number;
  windGustKmh: number;
  windDirDeg: number;
  pressureMslHpa: number;
  pressureDelta3hHpa: number;
  precipMmHr: number;
  precip3hAccumMm: number;
  precip24hAccumMm: number;
  snowfallCmHr: number;
  capeJkg: number;
  cinJkg: number;
  liftedIndex: number;
  kIndex: number;
  lpiJkg: number;
  bulkShear06Kt: number;
  temp850C: number | null;
  temp700C: number | null;
  temp500C: number | null;
  verticalVelocity700Ms: number | null;
  freezingLevelM: number | null;
  snowLineM: number | null;
  meltingEnergyJkg: number;
  marmaraSstC: number | null;
  westBlackSeaSstC: number | null;
  dualSeaFetchKm: number;
  dekActive: boolean;
}

export interface BursaAdaptiveRadarSystemState {
  systemId: string;
  enteredAtMs: number;
  lastUpdatedAtMs: number;
  expiresAtMs: number; // enteredAtMs + 24 * 3600_000
  regime:
    | "CONVECTIVE"
    | "CRYOSPHERE_DEK"
    | "STRATIFORM_FRONTAL"
    | "MIXED_TRANSITION";
  sampleCount: number;
  learnedZrMultiplier: number; // bounded [0.55, 1.85]
  learnedZsMultiplier: number; // bounded [0.75, 1.65]
  emaGrowthDbzPerMin: number;
  trackedAdvectionSpeedKmh: number;
  trackedAdvectionFromDeg: number;
  peakSectorDbz: number;
  learningConfidence: number; // [0.42, 0.98]
}

export interface BursaPointKinematicsSnapshot {
  effectiveDbz: number;
  etaMinutes: number | null;
  growthDbzPerMin: number;
  advectionSpeedKmh: number;
  advectionFromDeg: number;
  capturedAtMs: number;
  systemId: string;
}

export interface BursaRadarAdaptiveLedgerSchema {
  version: 1;
  updatedAtMs: number;
  lastRadarFrameTimeMs: number;
  activeSystem: BursaAdaptiveRadarSystemState | null;
  recentSystems24h: BursaAdaptiveRadarSystemState[];
  pointAdaptiveBias: Record<
    string,
    {
      emaRatio: number;
      sampleCount: number;
      lastDbz: number;
      lastUpdatedAtMs: number;
    }
  >;
  pointKinematics22?: Record<string, BursaPointKinematicsSnapshot>;
  /** Bounded-TTL (3h) 22-point thermo baseline so /api/radar?province=TR-16 can run on cold starts */
  thermoBaseline22?: {
    savedAtMs: number;
    expiresAtMs: number;
    points: Record<string, Bursa22ThermoBaselineEntry>;
  } | null;
}

export interface BursaRadarWarningSymbol {
  id: string;
  pointId: string;
  districtKey: string;
  nameTr: string;
  lat: number;
  lon: number;
  elevationM: number;
  phenomenon: BursaPhenomenonId;
  labelTr: string;
  shortBadgeTr: string;
  severity: "watch" | "warning" | "severe";
  probabilityPct: number; // 0..99
  confidencePct: number; // 0..99
  radarDbz: number;
  etaMinutes: number | null; // 0 = active overhead, >0 = approaching, null = none
  status: "active" | "approaching";
  driversTr: string[];
}

export interface BursaRadarWarningPayload {
  generatedAtIso: string;
  modelVersion: string;
  windowHours: 24;
  learningActive: boolean;
  learningSampleCount: number;
  learningConfidencePct: number;
  activeSystemId: string | null;
  activeSystemRegime: BursaAdaptiveRadarSystemState["regime"] | null;
  learnedZrMultiplier: number;
  symbols: BursaRadarWarningSymbol[];
}

export interface UpdateBursaAdaptiveRadarInput {
  ledger: BursaRadarAdaptiveLedgerSchema;
  nowMs: number;
  radarFrameTimeMs: number;
  radarAvailable: boolean;
  sector: BursaRadarQuadSector;
  originTx: number;
  originTy: number;
  width: number;
  height: number;
  intervalMin: number;
  currGrid: Float32Array | null;
  prevGrid: Float32Array | null;
  olderGrid?: Float32Array | null;
  advectionSpeedKmH: number;
  advectionFromDeg: number;
  points22Radar?: ReadonlyMap<string, Bursa2dRadarPointForecast> | null;
  gaugeMmHrByDistrict?: ReadonlyMap<string, number> | null;
  thermoBaseline22?: Record<string, Bursa22ThermoBaselineEntry> | null;
}

export interface UpdateBursaAdaptiveRadarResult {
  ledger: BursaRadarAdaptiveLedgerSchema;
  warnings: BursaRadarWarningPayload;
  systemEntered: boolean;
  systemUpdated: boolean;
  systemCleared: boolean;
}

const SHORT_BADGE_TR: Record<BursaPhenomenonId, string> = {
  snow: "KAR",
  graupel: "BULGUR",
  heavy_large_flake_snow: "LAPA",
  blizzard: "TİPİ",
  extreme_rainfall: "ŞİDDETLİ",
  flash_extreme_rainfall: "ANİ SEL",
  thunderstorm_lightning: "ORAJ"
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/**
 * Exact SPEC.md §4.1 online learning confidence formula:
 *   sampleScore = 1 - exp(-sampleCount / 3.0)
 *   intensityCoherence = clamp((peakSectorDbz - 18) / 28, 0, 1)
 *   learningConfidence = clamp(0.42 + 0.42 * sampleScore + 0.14 * intensityCoherence, 0.42, 0.98)
 */
export function computeBursaLearningConfidence(
  sampleCount: number,
  peakSectorDbz: number
): number {
  const safeCount = Math.max(0, finiteOr(sampleCount, 0));
  const safePeak = finiteOr(peakSectorDbz, 18);
  const sampleScore = 1 - Math.exp(-safeCount / 3.0);
  const intensityCoherence = clamp((safePeak - 18) / 28, 0, 1);
  return Number(
    clamp(0.42 + 0.42 * sampleScore + 0.14 * intensityCoherence, 0.42, 0.98).toFixed(4)
  );
}

export function createEmptyBursaRadarAdaptiveLedger(
  nowMs = Date.now()
): BursaRadarAdaptiveLedgerSchema {
  return {
    version: 1,
    updatedAtMs: nowMs,
    lastRadarFrameTimeMs: 0,
    activeSystem: null,
    recentSystems24h: [],
    pointAdaptiveBias: {},
    pointKinematics22: {},
    thermoBaseline22: null
  };
}

/**
 * Prunes `recentSystems24h`, `pointAdaptiveBias`, expired `activeSystem` (> 24h),
 * and expired `thermoBaseline22` (> 3h).
 */
export function pruneBursaRadarAdaptiveLedger(
  ledger: BursaRadarAdaptiveLedgerSchema,
  nowMs: number
): void {
  const cutoff24h = nowMs - BURSA_RADAR_ADAPTIVE_WINDOW_MS;

  if (ledger.activeSystem) {
    if (
      !Number.isFinite(ledger.activeSystem.expiresAtMs) ||
      ledger.activeSystem.expiresAtMs <= nowMs ||
      ledger.activeSystem.enteredAtMs < cutoff24h
    ) {
      if (ledger.activeSystem.enteredAtMs >= cutoff24h) {
        archiveSystemToRecent24h(ledger, ledger.activeSystem, nowMs);
      }
      ledger.activeSystem = null;
    }
  }

  ledger.recentSystems24h = (ledger.recentSystems24h ?? []).filter(
    (s) =>
      s &&
      Number.isFinite(s.enteredAtMs) &&
      Number.isFinite(s.expiresAtMs) &&
      s.enteredAtMs >= cutoff24h &&
      s.expiresAtMs > nowMs
  );

  const nextBias: BursaRadarAdaptiveLedgerSchema["pointAdaptiveBias"] = {};
  for (const [k, entry] of Object.entries(ledger.pointAdaptiveBias ?? {})) {
    if (
      entry &&
      Number.isFinite(entry.lastUpdatedAtMs) &&
      entry.lastUpdatedAtMs >= cutoff24h &&
      entry.lastUpdatedAtMs <= nowMs + 600_000
    ) {
      nextBias[k] = {
        emaRatio: Number(clamp(finiteOr(entry.emaRatio, 1.0), 0.55, 1.85).toFixed(3)),
        sampleCount: Math.max(0, Math.round(finiteOr(entry.sampleCount, 0))),
        lastDbz: clamp(finiteOr(entry.lastDbz, 0), 0, 80),
        lastUpdatedAtMs: entry.lastUpdatedAtMs
      };
    }
  }
  ledger.pointAdaptiveBias = nextBias;

  if (ledger.pointKinematics22) {
    const nextKin: Record<string, BursaPointKinematicsSnapshot> = {};
    for (const [k, snap] of Object.entries(ledger.pointKinematics22)) {
      if (
        snap &&
        Number.isFinite(snap.capturedAtMs) &&
        snap.capturedAtMs >= cutoff24h &&
        nowMs - snap.capturedAtMs <= BURSA_RADAR_DRY_RESET_MS &&
        (!ledger.activeSystem || snap.systemId === ledger.activeSystem.systemId)
      ) {
        nextKin[k] = snap;
      }
    }
    ledger.pointKinematics22 = nextKin;
  }

  if (
    ledger.thermoBaseline22 &&
    (!Number.isFinite(ledger.thermoBaseline22.expiresAtMs) ||
      ledger.thermoBaseline22.expiresAtMs <= nowMs)
  ) {
    ledger.thermoBaseline22 = null;
  }
}

function archiveSystemToRecent24h(
  ledger: BursaRadarAdaptiveLedgerSchema,
  sys: BursaAdaptiveRadarSystemState,
  nowMs: number
): void {
  const cutoff24h = nowMs - BURSA_RADAR_ADAPTIVE_WINDOW_MS;
  if (sys.enteredAtMs < cutoff24h) return;
  const filtered = (ledger.recentSystems24h ?? []).filter(
    (item) => item.systemId !== sys.systemId && item.enteredAtMs >= cutoff24h
  );
  filtered.push({ ...sys });
  ledger.recentSystems24h = filtered.slice(-16);
}

function projectLatLonToGrid(
  lat: number,
  lon: number,
  originTx: number,
  originTy: number,
  zoom = 7,
  tileSize = 512
): { px: number; py: number; metersPerPixel: number; inBounds: boolean } {
  const n = 2 ** zoom;
  const xFloat = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const yFloat =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tileX = Math.floor(xFloat);
  const tileY = Math.floor(yFloat);
  const pixelX = Math.min(
    tileSize - 1,
    Math.max(0, Math.floor((xFloat - tileX) * tileSize))
  );
  const pixelY = Math.min(
    tileSize - 1,
    Math.max(0, Math.floor((yFloat - tileY) * tileSize))
  );
  const px = (tileX - originTx) * tileSize + pixelX;
  const py = (tileY - originTy) * tileSize + pixelY;
  const metersPerPixel = ((156543.03392 * (256 / tileSize)) * Math.cos(latRad)) / n;
  const maxDim = tileSize * 2;
  const inBounds = px >= 0 && px < maxDim && py >= 0 && py < maxDim;
  return { px, py, metersPerPixel, inBounds };
}

function sampleSmoothedDbz3x3(
  grid: Float32Array,
  width: number,
  height: number,
  fx: number,
  fy: number
): number {
  if (fx < 0 || fx >= width || fy < 0 || fy >= height) return 0;
  const x0 = Math.round(fx);
  const y0 = Math.round(fy);
  let sum = 0;
  let wSum = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const yy = Math.min(height - 1, Math.max(0, y0 + dy));
    for (let dx = -1; dx <= 1; dx++) {
      const xx = Math.min(width - 1, Math.max(0, x0 + dx));
      const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
      sum += w * grid[yy * width + xx];
      wSum += w;
    }
  }
  return wSum > 0 ? sum / wSum : 0;
}

interface GridClusterScanResult {
  hasBursaCoreEcho: boolean;
  upwindClusterMask: Uint8Array;
  sectorClusterMask: Uint8Array;
  peakBursaDbz: number;
  peakSectorDbz: number;
}

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const NEIGHBOR_DY = [-1, -1, -1, 0, 0, 1, 1, 1];

/**
 * Scans the stitched 2×2 Zoom-7 grid for:
 *  1. Clustered `>= 18 dBZ` echoes (`>= 6` 8-connected pixels) inside Bursa (`39.55°N..40.75°N, 27.95°E..29.95°E`)
 *  2. Clustered `>= 24 dBZ` echoes (`>= 4` 8-connected pixels) anywhere in the 2×2 sector (for upwind trajectory projection)
 *  3. Clustered `>= 15 dBZ` echoes (`>= 4` 8-connected pixels) across the sector (for clutter-free point evaluation)
 */
function scanGridClusters(params: {
  grid: Float32Array;
  width: number;
  height: number;
  originTx: number;
  originTy: number;
}): GridClusterScanResult {
  const { grid, width, height, originTx, originTy } = params;
  const total = width * height;
  const upwindClusterMask = new Uint8Array(total);
  const sectorClusterMask = new Uint8Array(total);

  if (grid.length !== total) {
    return {
      hasBursaCoreEcho: false,
      upwindClusterMask,
      sectorClusterMask,
      peakBursaDbz: 0,
      peakSectorDbz: 0
    };
  }

  const nw = projectLatLonToGrid(
    BURSA_CORE_GEO_BOUNDS.maxLat,
    BURSA_CORE_GEO_BOUNDS.minLon,
    originTx,
    originTy,
    7,
    Math.round(width / 2)
  );
  const se = projectLatLonToGrid(
    BURSA_CORE_GEO_BOUNDS.minLat,
    BURSA_CORE_GEO_BOUNDS.maxLon,
    originTx,
    originTy,
    7,
    Math.round(width / 2)
  );

  const bxMin = Math.max(0, Math.min(width - 1, Math.floor(nw.px)));
  const bxMax = Math.max(0, Math.min(width - 1, Math.ceil(se.px)));
  const byMin = Math.max(0, Math.min(height - 1, Math.floor(nw.py)));
  const byMax = Math.max(0, Math.min(height - 1, Math.ceil(se.py)));

  // Pass 1: Connected components >= 15 dBZ across full sector (for >= 4 px support & >= 6 px Bursa core)
  const visited = new Uint8Array(total);
  let hasBursaCoreEcho = false;
  let peakBursaDbz = 0;
  let peakSectorDbz = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const startIdx = rowOff + x;
      if (visited[startIdx] || grid[startIdx] < 15) continue;

      const queue: number[] = [startIdx];
      visited[startIdx] = 1;
      let head = 0;
      let bursaGe18Count = 0;
      let sectorGe24Count = 0;
      let compMaxDbz = 0;
      let compBursaMaxDbz = 0;

      while (head < queue.length) {
        const curIdx = queue[head++];
        const val = grid[curIdx];
        if (val > compMaxDbz) compMaxDbz = val;

        const cx = curIdx % width;
        const cy = (curIdx / width) | 0;
        const inBursa =
          cx >= bxMin && cx <= bxMax && cy >= byMin && cy <= byMax;
        if (inBursa && val > compBursaMaxDbz) compBursaMaxDbz = val;
        if (inBursa && val >= 18) bursaGe18Count++;
        if (val >= 24) sectorGe24Count++;

        for (let k = 0; k < 8; k++) {
          const nx = cx + NEIGHBOR_DX[k];
          const ny = cy + NEIGHBOR_DY[k];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          if (!visited[nIdx] && grid[nIdx] >= 15) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }

      if (queue.length >= 4) {
        for (let i = 0; i < queue.length; i++) {
          sectorClusterMask[queue[i]] = 1;
        }
        if (compMaxDbz > peakSectorDbz) peakSectorDbz = compMaxDbz;
        if (compBursaMaxDbz > peakBursaDbz) peakBursaDbz = compBursaMaxDbz;
      }

      if (bursaGe18Count >= 6) {
        hasBursaCoreEcho = true;
      }

      // Also verify >= 4 connected pixels specifically >= 24 dBZ for upwind detection
      if (sectorGe24Count >= 4) {
        const visited24 = new Set<number>();
        for (let i = 0; i < queue.length; i++) {
          const idx24 = queue[i];
          if (grid[idx24] < 24 || visited24.has(idx24)) continue;
          const q24: number[] = [idx24];
          visited24.add(idx24);
          let h24 = 0;
          while (h24 < q24.length) {
            const c24 = q24[h24++];
            const cx = c24 % width;
            const cy = (c24 / width) | 0;
            for (let k = 0; k < 8; k++) {
              const nx = cx + NEIGHBOR_DX[k];
              const ny = cy + NEIGHBOR_DY[k];
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
              const nIdx = ny * width + nx;
              if (!visited24.has(nIdx) && grid[nIdx] >= 24) {
                visited24.add(nIdx);
                q24.push(nIdx);
              }
            }
          }
          if (q24.length >= 4) {
            for (let j = 0; j < q24.length; j++) {
              upwindClusterMask[q24[j]] = 1;
            }
          }
        }
      }
    }
  }

  return {
    hasBursaCoreEcho,
    upwindClusterMask,
    sectorClusterMask,
    peakBursaDbz,
    peakSectorDbz
  };
}

interface PointRadarKinematic {
  point: BursaCryospherePointSpec;
  effectiveDbz: number;
  localDbz: number;
  etaMinutes: number | null;
  growthDbzPerMin: number;
  upwind120Hit: boolean;
  localSpeedKmH?: number;
  localFromDeg?: number;
}

function evaluate22PointsAgainstRadarGrid(params: {
  currGrid: Float32Array;
  prevGrid: Float32Array | null;
  clusterScan: GridClusterScanResult;
  originTx: number;
  originTy: number;
  width: number;
  height: number;
  intervalMin: number;
  advectionSpeedKmH: number;
  advectionFromDeg: number;
  points22Radar?: ReadonlyMap<string, Bursa2dRadarPointForecast> | null;
}): PointRadarKinematic[] {
  const {
    currGrid,
    prevGrid,
    clusterScan,
    originTx,
    originTy,
    width,
    height,
    intervalMin,
    advectionSpeedKmH,
    advectionFromDeg,
    points22Radar
  } = params;

  const tileSize = Math.max(256, Math.round(width / 2));
  const safeSpeedKmh = Math.max(0, finiteOr(advectionSpeedKmH, 0));
  const fromRad = ((finiteOr(advectionFromDeg, 0) % 360) * Math.PI) / 180;
  const speedMetersPerMin = (safeSpeedKmh * 1000) / 60;
  const safeIntervalMin = Math.max(1, finiteOr(intervalMin, 10));

  return BURSA_CRYOSPHERE_22_POINTS.map((pt) => {
    const proj = projectLatLonToGrid(
      pt.lat,
      pt.lon,
      originTx,
      originTy,
      7,
      tileSize
    );
    const radarPt = points22Radar?.get(pt.districtKey) ?? null;

    if (!proj.inBounds || proj.metersPerPixel <= 0) {
      return {
        point: pt,
        effectiveDbz: radarPt?.currentDbz ?? 0,
        localDbz: radarPt?.currentDbz ?? 0,
        etaMinutes:
          radarPt && radarPt.currentDbz >= 15
            ? 0
            : radarPt?.nextOnsetMinutes ?? null,
        growthDbzPerMin:
          radarPt && typeof radarPt.growthDbzPerMin === "number" && Number.isFinite(radarPt.growthDbzPerMin)
            ? clamp(radarPt.growthDbzPerMin, -0.25, 0.25)
            : 0,
        upwind120Hit: Boolean(
          radarPt &&
            radarPt.nextOnsetMinutes !== null &&
            radarPt.nextOnsetMinutes <= 120 &&
            radarPt.peakDbz3h >= 24
        ),
        localSpeedKmH: radarPt?.localSpeedKmH,
        localFromDeg: radarPt?.localFromDeg
      };
    }

    const useLocalPointFlow = Boolean(
      radarPt &&
        typeof radarPt.localSpeedKmH === "number" &&
        Number.isFinite(radarPt.localSpeedKmH) &&
        radarPt.localSpeedKmH > 2 &&
        typeof radarPt.localFromDeg === "number" &&
        Number.isFinite(radarPt.localFromDeg) &&
        (radarPt.motionConfidence ?? 0) >= 0.45
    );
    const ptSpeedKmh = useLocalPointFlow ? Math.max(0, radarPt!.localSpeedKmH!) : safeSpeedKmh;
    const ptFromRad = useLocalPointFlow
      ? ((radarPt!.localFromDeg! % 360) * Math.PI) / 180
      : fromRad;
    const ptSpeedMetersPerMin = (ptSpeedKmh * 1000) / 60;
    const vxPxPerMin = (-ptSpeedMetersPerMin * Math.sin(ptFromRad)) / proj.metersPerPixel;
    const vyPxPerMin = (ptSpeedMetersPerMin * Math.cos(ptFromRad)) / proj.metersPerPixel;

    // 1. Check overhead / within <= 5 km radius for clustered >= 15 dBZ echoes
    const radius5KmPx = Math.max(
      2,
      Math.min(12, Math.round(5000 / proj.metersPerPixel))
    );
    const cx0 = Math.round(proj.px);
    const cy0 = Math.round(proj.py);
    let maxClusteredNear5Km = 0;
    let centerClustered = false;

    for (let dy = -radius5KmPx; dy <= radius5KmPx; dy++) {
      const yy = cy0 + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -radius5KmPx; dx <= radius5KmPx; dx++) {
        if (dx * dx + dy * dy > radius5KmPx * radius5KmPx) continue;
        const xx = cx0 + dx;
        if (xx < 0 || xx >= width) continue;
        const idx = yy * width + xx;
        if (clusterScan.sectorClusterMask[idx] === 1) {
          const v = currGrid[idx];
          if (v > maxClusteredNear5Km) maxClusteredNear5Km = v;
          if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2 && v >= 15) {
            centerClustered = true;
          }
        }
      }
    }

    const smoothedCenter = sampleSmoothedDbz3x3(
      currGrid,
      width,
      height,
      proj.px,
      proj.py
    );
    const localDbz =
      centerClustered || maxClusteredNear5Km >= 15
        ? Math.max(smoothedCenter, maxClusteredNear5Km)
        : 0;

    if (localDbz >= 15) {
      let growth = 0;
      const hasEvolvedGrowth = Boolean(
        radarPt &&
          typeof radarPt.growthDbzPerMin === "number" &&
          Number.isFinite(radarPt.growthDbzPerMin) &&
          (Math.abs(radarPt.growthDbzPerMin) > 0.002 || (radarPt.motionConfidence ?? 0) >= 0.25)
      );
      if (hasEvolvedGrowth) {
        growth = clamp(radarPt!.growthDbzPerMin!, -0.25, 0.25);
      } else if (prevGrid && prevGrid.length === currGrid.length) {
        const prevUpwind = sampleSmoothedDbz3x3(
          prevGrid,
          width,
          height,
          proj.px - vxPxPerMin * safeIntervalMin,
          proj.py - vyPxPerMin * safeIntervalMin
        );
        if (prevUpwind >= 10) {
          growth = clamp(
            ((localDbz - prevUpwind) / safeIntervalMin) * 0.45,
            -0.25,
            0.25
          );
        }
      }
      const effOverheadDbz =
        radarPt && radarPt.currentDbz >= 15
          ? Math.max(localDbz, radarPt.currentDbz)
          : localDbz;
      return {
        point: pt,
        effectiveDbz: Number(effOverheadDbz.toFixed(1)),
        localDbz: Number(localDbz.toFixed(1)),
        etaMinutes: 0,
        growthDbzPerMin: Number(growth.toFixed(3)),
        upwind120Hit: false,
        localSpeedKmH: useLocalPointFlow ? radarPt!.localSpeedKmH : undefined,
        localFromDeg: useLocalPointFlow ? radarPt!.localFromDeg : undefined
      };
    }

    // 2. Scan upwind advection trajectory (`5..180 min`) for approaching cells
    let etaMinutes: number | null = null;
    let arrivingDbz = 0;
    let upwind120Hit = false;
    let bestSrcX = proj.px;
    let bestSrcY = proj.py;
    let firstAnvilHit: { t: number; dbz: number; sx: number; sy: number } | null = null;

    if (ptSpeedKmh >= 2.0) {
      for (let t = 5; t <= 180; t += 5) {
        const sx = proj.px - vxPxPerMin * t;
        const sy = proj.py - vyPxPerMin * t;
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;

        const sxRound = Math.round(sx);
        const syRound = Math.round(sy);
        let maxWinClusterDbz = 0;
        let hasUpwind24Cluster = false;

        for (let dy = -2; dy <= 2; dy++) {
          const yy = syRound + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = sxRound + dx;
            if (xx < 0 || xx >= width) continue;
            const idx = yy * width + xx;
            if (clusterScan.sectorClusterMask[idx] === 1) {
              const v = currGrid[idx];
              if (v > maxWinClusterDbz) maxWinClusterDbz = v;
            }
            if (t <= 120 && clusterScan.upwindClusterMask[idx] === 1) {
              hasUpwind24Cluster = true;
            }
          }
        }

        if (maxWinClusterDbz >= 18 && !firstAnvilHit) {
          firstAnvilHit = { t, dbz: maxWinClusterDbz, sx, sy };
        }

        if (hasUpwind24Cluster) {
          etaMinutes = t;
          arrivingDbz = maxWinClusterDbz;
          bestSrcX = sx;
          bestSrcY = sy;
          upwind120Hit = true;
          break;
        }

        if (t > 120 && firstAnvilHit) {
          break;
        }
      }

      if (!upwind120Hit && firstAnvilHit) {
        etaMinutes = firstAnvilHit.t;
        arrivingDbz = firstAnvilHit.dbz;
        bestSrcX = firstAnvilHit.sx;
        bestSrcY = firstAnvilHit.sy;
      }
    }

    // Honor evolved Eulerian-Lagrangian `points22Radar` when supplied and sector has real radar echoes
    const radarPtSuppressedDry = Boolean(
      radarPt &&
        radarPt.nextOnsetMinutes === null &&
        radarPt.peakDbz3h < 15 &&
        radarPt.currentDbz < 15
    );
    if (radarPtSuppressedDry) {
      etaMinutes = null;
      arrivingDbz = 0;
      upwind120Hit = false;
    } else if (
      radarPt &&
      clusterScan.peakSectorDbz >= 15 &&
      radarPt.nextOnsetMinutes !== null &&
      radarPt.nextOnsetMinutes >= 5 &&
      radarPt.nextOnsetMinutes <= 180 &&
      radarPt.peakDbz3h >= 15
    ) {
      if (etaMinutes !== null || radarPt.peakDbz3h >= 18) {
        etaMinutes = radarPt.nextOnsetMinutes;
        arrivingDbz = Math.max(arrivingDbz, radarPt.peakDbz3h);
        if (etaMinutes <= 120 && arrivingDbz >= 24) {
          upwind120Hit = true;
        }
      }
    }

    let growth = 0;
    const hasEvolvedApproachingGrowth = Boolean(
      !radarPtSuppressedDry &&
        etaMinutes !== null &&
        radarPt &&
        typeof radarPt.growthDbzPerMin === "number" &&
        Number.isFinite(radarPt.growthDbzPerMin) &&
        (Math.abs(radarPt.growthDbzPerMin) > 0.002 || (radarPt.motionConfidence ?? 0) >= 0.25)
    );
    if (hasEvolvedApproachingGrowth) {
      growth = clamp(radarPt!.growthDbzPerMin!, -0.25, 0.25);
    } else if (
      etaMinutes !== null &&
      prevGrid &&
      prevGrid.length === currGrid.length
    ) {
      const prevUpwind = sampleSmoothedDbz3x3(
        prevGrid,
        width,
        height,
        bestSrcX - vxPxPerMin * safeIntervalMin,
        bestSrcY - vyPxPerMin * safeIntervalMin
      );
      if (prevUpwind >= 10) {
        growth = clamp(
          ((arrivingDbz - prevUpwind) / safeIntervalMin) * 0.45,
          -0.25,
          0.25
        );
      }
    }

    return {
      point: pt,
      effectiveDbz: Number(arrivingDbz.toFixed(1)),
      localDbz: Number(smoothedCenter.toFixed(1)),
      etaMinutes,
      growthDbzPerMin: Number(growth.toFixed(3)),
      upwind120Hit,
      localSpeedKmH: useLocalPointFlow ? radarPt!.localSpeedKmH : undefined,
      localFromDeg: useLocalPointFlow ? radarPt!.localFromDeg : undefined
    };
  });
}

function classifySystemRegime(
  thermoPoints: Record<string, Bursa22ThermoBaselineEntry> | null | undefined,
  peakSectorDbz: number
): BursaAdaptiveRadarSystemState["regime"] {
  if (!thermoPoints) {
    return peakSectorDbz >= 40 ? "CONVECTIVE" : "MIXED_TRANSITION";
  }
  const entries = Object.values(thermoPoints);
  if (entries.length === 0) {
    return peakSectorDbz >= 40 ? "CONVECTIVE" : "MIXED_TRANSITION";
  }
  const anyDek = entries.some((e) => e.dekActive);
  const coldCount = entries.filter((e) => e.wetBulbC <= 1.2).length;
  const maxCape = entries.reduce((m, e) => Math.max(m, e.capeJkg), 0);
  const maxLpi = entries.reduce((m, e) => Math.max(m, e.lpiJkg), 0);

  if (maxCape >= 250 || maxLpi >= 0.4 || (peakSectorDbz >= 42 && coldCount === 0)) {
    return "CONVECTIVE";
  }
  if (anyDek || coldCount >= Math.ceil(entries.length * 0.5)) {
    return "CRYOSPHERE_DEK";
  }
  if (coldCount > 0) {
    return "MIXED_TRANSITION";
  }
  return "STRATIFORM_FRONTAL";
}

function buildMatrix22FeaturesForEval(params: {
  nowMs: number;
  thermoPoints: Record<string, Bursa22ThermoBaselineEntry>;
  kinematics: PointRadarKinematic[] | null;
  activeSystem: BursaAdaptiveRadarSystemState | null;
  lastRadarFrameTimeMs?: number;
  pointAdaptiveBias: BursaRadarAdaptiveLedgerSchema["pointAdaptiveBias"];
  pointKinematics22?: Record<string, BursaPointKinematicsSnapshot> | null;
  radarAvailable: boolean;
  advectionSpeedKmH: number;
  advectionFromDeg: number;
}): {
  features: BursaBrainLocationFeatures[];
  etaByDistrict: Map<string, number | null>;
  dbzByDistrict: Map<string, number>;
} {
  const {
    nowMs,
    thermoPoints,
    kinematics,
    activeSystem,
    lastRadarFrameTimeMs = 0,
    pointAdaptiveBias,
    pointKinematics22,
    radarAvailable,
    advectionSpeedKmH,
    advectionFromDeg
  } = params;

  const kinMap = new Map<string, PointRadarKinematic>();
  if (kinematics) {
    for (const k of kinematics) {
      kinMap.set(k.point.districtKey, k);
    }
  }

  const etaByDistrict = new Map<string, number | null>();
  const dbzByDistrict = new Map<string, number>();
  const features: BursaBrainLocationFeatures[] = [];

  const systemWithinDryWindow = Boolean(
    activeSystem && nowMs - activeSystem.lastUpdatedAtMs <= BURSA_RADAR_DRY_RESET_MS
  );
  const hasPointKinematics = Object.keys(pointKinematics22 ?? {}).length > 0;
  const lastScanConfirmedDry = Boolean(
    activeSystem &&
      lastRadarFrameTimeMs > activeSystem.lastUpdatedAtMs &&
      !hasPointKinematics
  );

  for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
    const base = thermoPoints[pt.districtKey];
    if (!base) continue;

    const kin = kinMap.get(pt.districtKey);
    const bias = pointAdaptiveBias[pt.districtKey];
    const snap = pointKinematics22?.[pt.id] ?? pointKinematics22?.[pt.districtKey];
    const zrMult = activeSystem
      ? clamp(finiteOr(activeSystem.learnedZrMultiplier, 1.0), 0.55, 1.85)
      : 1.0;
    const zsMult = activeSystem
      ? clamp(finiteOr(activeSystem.learnedZsMultiplier, 1.0), 0.75, 1.65)
      : 1.0;
    const adaptConf = activeSystem
      ? clamp(finiteOr(activeSystem.learningConfidence, 0.42), 0.42, 0.98)
      : 0.42;

    let effectiveDbz = 0;
    let etaMinutes: number | null = null;
    let growth = activeSystem
      ? clamp(finiteOr(activeSystem.emaGrowthDbzPerMin, 0), -0.25, 0.25)
      : 0;
    let ptAdvSpeed = finiteOr(advectionSpeedKmH, 0);
    let ptAdvFromDeg = finiteOr(advectionFromDeg, base.windDirDeg);

    if (radarAvailable && kin) {
      effectiveDbz = kin.effectiveDbz;
      etaMinutes = kin.etaMinutes;
      growth = kin.growthDbzPerMin !== 0 ? kin.growthDbzPerMin : growth;
      if (kin.localSpeedKmH !== undefined && Number.isFinite(kin.localSpeedKmH)) {
        ptAdvSpeed = kin.localSpeedKmH;
      }
      if (kin.localFromDeg !== undefined && Number.isFinite(kin.localFromDeg)) {
        ptAdvFromDeg = kin.localFromDeg;
      }
    } else if (
      !radarAvailable &&
      activeSystem &&
      systemWithinDryWindow &&
      !lastScanConfirmedDry
    ) {
      if (
        snap &&
        snap.systemId === activeSystem.systemId &&
        snap.capturedAtMs >= activeSystem.enteredAtMs &&
        nowMs - snap.capturedAtMs <= BURSA_RADAR_DRY_RESET_MS
      ) {
        effectiveDbz = finiteOr(snap.effectiveDbz, 0);
        growth = snap.growthDbzPerMin !== 0 ? finiteOr(snap.growthDbzPerMin, growth) : growth;
        ptAdvSpeed = finiteOr(snap.advectionSpeedKmh, ptAdvSpeed);
        ptAdvFromDeg = finiteOr(snap.advectionFromDeg, ptAdvFromDeg);
        const elapsedMin = Math.max(0, nowMs - snap.capturedAtMs) / 60_000;
        etaMinutes =
          snap.etaMinutes === null || !Number.isFinite(snap.etaMinutes)
            ? null
            : Math.max(0, Math.round(snap.etaMinutes - elapsedMin));
      } else if (
        bias &&
        bias.lastDbz >= 15 &&
        bias.lastUpdatedAtMs >= activeSystem.enteredAtMs &&
        nowMs - bias.lastUpdatedAtMs <= BURSA_RADAR_DRY_RESET_MS
      ) {
        effectiveDbz = finiteOr(bias.lastDbz, 0);
        etaMinutes = 0;
      }
    }

    etaByDistrict.set(pt.districtKey, etaMinutes);
    dbzByDistrict.set(pt.districtKey, effectiveDbz);

    // If radar shows an active or approaching cell, ensure precip rate reflects radar intensity
    const radarImpliedMmHr =
      etaMinutes !== null && effectiveDbz >= 15
        ? dbzToRainRateMmHr(effectiveDbz) * zrMult
        : 0;
    const effPrecipMmHr =
      (radarAvailable || (!radarAvailable && activeSystem)) &&
      etaMinutes === null &&
      effectiveDbz < 12
        ? Math.min(base.precipMmHr, 0.04)
        : Math.max(base.precipMmHr, Number(radarImpliedMmHr.toFixed(2)));
    const effSnowfallCmHr =
      base.wetBulbC <= 1.2 && etaMinutes !== null && effectiveDbz >= 16
        ? Math.max(
            base.snowfallCmHr,
            Number((radarImpliedMmHr * zsMult * 1.05).toFixed(2))
          )
        : (radarAvailable || (!radarAvailable && activeSystem)) &&
            etaMinutes === null &&
            effectiveDbz < 12
          ? 0
          : base.snowfallCmHr;

    features.push({
      pointId: base.pointId,
      districtKey: base.districtKey,
      nameTr: base.nameTr,
      subBasin: base.subBasin,
      lat: base.lat,
      lon: base.lon,
      elevationM: base.elevationM,
      temp2mC: base.temp2mC,
      wetBulbC: base.wetBulbC,
      dewPointC: base.dewPointC,
      rhPct: base.rhPct,
      windSpeedKmh: base.windSpeedKmh,
      windGustKmh: base.windGustKmh,
      windDirDeg: base.windDirDeg,
      pressureMslHpa: base.pressureMslHpa,
      pressureDelta3hHpa: base.pressureDelta3hHpa,
      precipMmHr: effPrecipMmHr,
      precip3hAccumMm: Math.max(base.precip3hAccumMm, effPrecipMmHr),
      precip24hAccumMm: Math.max(base.precip24hAccumMm, effPrecipMmHr),
      snowfallCmHr: effSnowfallCmHr,
      radarDbz: effectiveDbz,
      radarGrowthDbzPerMin: growth,
      radarAdvectionSpeedKmh: ptAdvSpeed,
      radarAdvectionFromDeg: ptAdvFromDeg,
      capeJkg: base.capeJkg,
      cinJkg: base.cinJkg,
      liftedIndex: base.liftedIndex,
      kIndex: base.kIndex,
      lpiJkg: base.lpiJkg,
      bulkShear06Kt: base.bulkShear06Kt,
      temp850C: base.temp850C,
      temp700C: base.temp700C,
      temp500C: base.temp500C,
      verticalVelocity700Ms: base.verticalVelocity700Ms,
      freezingLevelM: base.freezingLevelM,
      snowLineM: base.snowLineM,
      meltingEnergyJkg: base.meltingEnergyJkg,
      marmaraSstC: base.marmaraSstC,
      westBlackSeaSstC: base.westBlackSeaSstC,
      dualSeaFetchKm: base.dualSeaFetchKm,
      dekActive: base.dekActive,
      adaptiveZrMultiplier: zrMult,
      adaptiveConfidence: adaptConf,
      etaMinutes
    });
  }

  return { features, etaByDistrict, dbzByDistrict };
}

function buildWarningPayloadFromEvaluations(params: {
  nowMs: number;
  ledger: BursaRadarAdaptiveLedgerSchema;
  features: BursaBrainLocationFeatures[];
  etaByDistrict: Map<string, number | null>;
  dbzByDistrict: Map<string, number>;
}): BursaRadarWarningPayload {
  const { nowMs, ledger, features, etaByDistrict, dbzByDistrict } = params;
  const active = ledger.activeSystem;

  if (!active || features.length === 0) {
    return {
      generatedAtIso: new Date(nowMs).toISOString(),
      modelVersion: BURSA_BRAIN_MODEL_VERSION,
      windowHours: 24,
      learningActive: Boolean(active),
      learningSampleCount: active?.sampleCount ?? 0,
      learningConfidencePct: active
        ? Math.round(active.learningConfidence * 100)
        : 0,
      activeSystemId: active?.systemId ?? null,
      activeSystemRegime: active?.regime ?? null,
      learnedZrMultiplier: active
        ? Number(active.learnedZrMultiplier.toFixed(3))
        : 1.0,
      symbols: []
    };
  }

  const evaluations = evaluateBursaBrainForMatrix22(features);
  const symbols: BursaRadarWarningSymbol[] = [];

  for (const ev of evaluations) {
    const dom = ev.dominantPhenomenon;
    if (!dom) continue;
    const score = ev.assessments[dom];
    if (!score || !score.thresholdCrossed) continue;

    const etaMinutes = etaByDistrict.get(ev.districtKey) ?? null;
    if (etaMinutes === null) continue;
    const radarDbz = dbzByDistrict.get(ev.districtKey) ?? 0;

    symbols.push({
      id: `${ev.pointId}::${dom}`,
      pointId: ev.pointId,
      districtKey: ev.districtKey,
      nameTr: ev.nameTr,
      lat: ev.lat,
      lon: ev.lon,
      elevationM: ev.elevationM,
      phenomenon: dom,
      labelTr: score.labelTr,
      shortBadgeTr: SHORT_BADGE_TR[dom],
      severity: score.warningTier === "none" ? "watch" : score.warningTier,
      probabilityPct: Math.min(99, Math.max(0, Math.round(score.probability * 100))),
      confidencePct: Math.min(99, Math.max(0, Math.round(score.confidence * 100))),
      radarDbz: Number(radarDbz.toFixed(1)),
      etaMinutes,
      status: etaMinutes > 0 ? "approaching" : "active",
      driversTr: score.driversTr
    });
  }

  return {
    generatedAtIso: new Date(nowMs).toISOString(),
    modelVersion: BURSA_BRAIN_MODEL_VERSION,
    windowHours: 24,
    learningActive: true,
    learningSampleCount: active.sampleCount,
    learningConfidencePct: Math.round(active.learningConfidence * 100),
    activeSystemId: active.systemId,
    activeSystemRegime: active.regime,
    learnedZrMultiplier: Number(active.learnedZrMultiplier.toFixed(3)),
    symbols
  };
}

/**
 * Updates the 24-hour adaptive radar learning state from an incoming 2×2 stitched Zoom-7 radar frame
 * and synthesizes location-by-location warning symbols across the 22 Bursa Cryosphere points.
 */
export function updateBursa24hAdaptiveRadarState(
  input: UpdateBursaAdaptiveRadarInput
): UpdateBursaAdaptiveRadarResult {
  const nextLedger: BursaRadarAdaptiveLedgerSchema = structuredClone(input.ledger);
  const nowMs = finiteOr(input.nowMs, Date.now());

  if (input.thermoBaseline22) {
    nextLedger.thermoBaseline22 = {
      savedAtMs: nowMs,
      expiresAtMs: nowMs + BURSA_THERMO_BASELINE_TTL_MS,
      points: structuredClone(input.thermoBaseline22)
    };
  }

  pruneBursaRadarAdaptiveLedger(nextLedger, nowMs);

  const effectiveThermoPoints =
    input.thermoBaseline22 ??
    (nextLedger.thermoBaseline22 && nextLedger.thermoBaseline22.expiresAtMs > nowMs
      ? nextLedger.thermoBaseline22.points
      : null);

  let systemEntered = false;
  let systemUpdated = false;
  let systemCleared = false;
  let kinematics: PointRadarKinematic[] | null = null;

  const hasValidGrid =
    input.radarAvailable &&
    input.currGrid !== null &&
    input.currGrid.length === input.width * input.height &&
    input.width > 0 &&
    input.height > 0;

  if (hasValidGrid && input.currGrid) {
    const clusterScan = scanGridClusters({
      grid: input.currGrid,
      width: input.width,
      height: input.height,
      originTx: input.originTx,
      originTy: input.originTy
    });

    kinematics = evaluate22PointsAgainstRadarGrid({
      currGrid: input.currGrid,
      prevGrid: input.prevGrid,
      clusterScan,
      originTx: input.originTx,
      originTy: input.originTy,
      width: input.width,
      height: input.height,
      intervalMin: input.intervalMin,
      advectionSpeedKmH: input.advectionSpeedKmH,
      advectionFromDeg: input.advectionFromDeg,
      points22Radar: input.points22Radar
    });

    const hasUpwindApproaching = kinematics.some((k) => k.upwind120Hit);
    const systemDetected = clusterScan.hasBursaCoreEcho || hasUpwindApproaching;
    const frameTimeMs =
      input.radarFrameTimeMs > 0 ? input.radarFrameTimeMs : nowMs;
    const isNewFrame = frameTimeMs > nextLedger.lastRadarFrameTimeMs;

    if (isNewFrame) {
      nextLedger.lastRadarFrameTimeMs = frameTimeMs;

      if (systemDetected) {
        const regime = classifySystemRegime(
          effectiveThermoPoints,
          clusterScan.peakSectorDbz
        );

        if (!nextLedger.activeSystem) {
          const isoCompact = new Date(frameTimeMs)
            .toISOString()
            .replace(/\D/g, "")
            .slice(0, 14);
          nextLedger.activeSystem = {
            systemId: `bursa-sys-${isoCompact}`,
            enteredAtMs: frameTimeMs,
            lastUpdatedAtMs: frameTimeMs,
            expiresAtMs: frameTimeMs + BURSA_RADAR_ADAPTIVE_WINDOW_MS,
            regime,
            sampleCount: 0,
            learnedZrMultiplier: 1.0,
            learnedZsMultiplier: 1.0,
            emaGrowthDbzPerMin: 0,
            trackedAdvectionSpeedKmh: Number(
              Math.max(0, finiteOr(input.advectionSpeedKmH, 0)).toFixed(1)
            ),
            trackedAdvectionFromDeg: Math.round(
              ((finiteOr(input.advectionFromDeg, 0) % 360) + 360) % 360
            ),
            peakSectorDbz: Number(clusterScan.peakSectorDbz.toFixed(1)),
            learningConfidence: 0.42
          };
          systemEntered = true;
        }

        const sys = nextLedger.activeSystem;
        sys.sampleCount = Math.max(0, Math.round(finiteOr(sys.sampleCount, 0))) + 1;
        sys.lastUpdatedAtMs = frameTimeMs;
        sys.regime = regime;
        const prevPeak = Math.max(0, finiteOr(sys.peakSectorDbz, 0));
        const currPeak = Math.max(0, finiteOr(clusterScan.peakSectorDbz, 0));
        sys.peakSectorDbz = Number(Math.max(prevPeak * 0.85, currPeak).toFixed(1));
        sys.trackedAdvectionSpeedKmh = Number(
          Math.max(0, finiteOr(input.advectionSpeedKmH, finiteOr(sys.trackedAdvectionSpeedKmh, 0))).toFixed(1)
        );
        sys.trackedAdvectionFromDeg = Math.round(
          ((finiteOr(input.advectionFromDeg, finiteOr(sys.trackedAdvectionFromDeg, 0)) % 360) + 360) % 360
        );

        // Online exponentially-weighted growth update across active points
        const prevGrowth = clamp(finiteOr(sys.emaGrowthDbzPerMin, 0), -0.25, 0.25);
        const activeGrowths = kinematics
          .filter((k) => k.etaMinutes !== null && Number.isFinite(k.growthDbzPerMin))
          .map((k) => k.growthDbzPerMin);
        if (activeGrowths.length > 0) {
          const meanGrowth =
            activeGrowths.reduce((a, b) => a + b, 0) / activeGrowths.length;
          const nextGrowth = Number.isFinite(meanGrowth)
            ? 0.65 * prevGrowth + 0.35 * meanGrowth
            : prevGrowth;
          sys.emaGrowthDbzPerMin = Number(
            clamp(finiteOr(nextGrowth, prevGrowth), -0.25, 0.25).toFixed(4)
          );
        } else {
          sys.emaGrowthDbzPerMin = prevGrowth;
        }

        // Online RLS / Bayesian Z-R & Z-S calibration from live gauges or regime-radar coherence
        const zrObsRatios: number[] = [];
        const zsObsRatios: number[] = [];

        for (const kin of kinematics) {
          const dKey = kin.point.districtKey;
          if (kin.localDbz >= 15 && Number.isFinite(kin.localDbz)) {
            const gaugeMm = input.gaugeMmHrByDistrict?.get(dKey);
            const mpRate = dbzToRainRateMmHr(kin.localDbz);
            const hasMeasuredGauge =
              gaugeMm !== undefined &&
              Number.isFinite(gaugeMm) &&
              gaugeMm >= 0.1 &&
              Number.isFinite(mpRate) &&
              mpRate >= 0.1;

            const prevBias = nextLedger.pointAdaptiveBias[dKey];
            const prevEma = clamp(finiteOr(prevBias?.emaRatio, 1.0), 0.55, 1.85);
            const prevSamples = Math.max(0, Math.round(finiteOr(prevBias?.sampleCount, 0)));
            const safeLocalDbz = clamp(finiteOr(kin.localDbz, 0), 0, 80);

            if (hasMeasuredGauge && gaugeMm !== undefined) {
              const targetRatio = clamp(
                finiteOr((gaugeMm + 0.2) / (mpRate + 0.2), 1.0),
                0.55,
                1.85
              );
              const tw = finiteOr(effectiveThermoPoints?.[dKey]?.wetBulbC, 10);
              if (tw <= 1.2) {
                zsObsRatios.push(targetRatio);
              } else {
                zrObsRatios.push(targetRatio);
              }

              const nextEmaRaw = 0.7 * prevEma + 0.3 * targetRatio;
              const nextEma = Number(
                clamp(finiteOr(nextEmaRaw, prevEma), 0.55, 1.85).toFixed(3)
              );
              nextLedger.pointAdaptiveBias[dKey] = {
                emaRatio: nextEma,
                sampleCount: prevSamples + 1,
                lastDbz: safeLocalDbz,
                lastUpdatedAtMs: frameTimeMs
              };
            } else if (prevBias) {
              // Do not erode calibrated emaRatio toward 1.0 or inflate sampleCount on unmeasured rain
              nextLedger.pointAdaptiveBias[dKey] = {
                emaRatio: Number(prevEma.toFixed(3)),
                sampleCount: prevSamples,
                lastDbz: safeLocalDbz,
                lastUpdatedAtMs: frameTimeMs
              };
            } else {
              nextLedger.pointAdaptiveBias[dKey] = {
                emaRatio: 1.0,
                sampleCount: 0,
                lastDbz: safeLocalDbz,
                lastUpdatedAtMs: frameTimeMs
              };
            }
          }
        }

        const prevZr = clamp(finiteOr(sys.learnedZrMultiplier, 1.0), 0.55, 1.85);
        if (zrObsRatios.length > 0) {
          const meanZr =
            zrObsRatios.reduce((a, b) => a + b, 0) / zrObsRatios.length;
          const nextZr = Number.isFinite(meanZr) ? 0.7 * prevZr + 0.3 * meanZr : prevZr;
          sys.learnedZrMultiplier = Number(
            clamp(finiteOr(nextZr, prevZr), 0.55, 1.85).toFixed(3)
          );
        } else {
          // Radar-only regime adaptation when gauges are not co-located under core yet
          const regimePrior =
            regime === "CONVECTIVE"
              ? 1.0 +
                clamp((sys.peakSectorDbz - 36) / 60, 0, 0.18) +
                clamp(sys.emaGrowthDbzPerMin * 0.4, -0.05, 0.08)
              : regime === "CRYOSPHERE_DEK"
                ? 1.06
                : 1.0;
          const nextZr = 0.75 * prevZr + 0.25 * finiteOr(regimePrior, 1.0);
          sys.learnedZrMultiplier = Number(
            clamp(finiteOr(nextZr, prevZr), 0.55, 1.85).toFixed(3)
          );
        }

        const prevZs = clamp(finiteOr(sys.learnedZsMultiplier, 1.0), 0.75, 1.65);
        if (zsObsRatios.length > 0) {
          const meanZs =
            zsObsRatios.reduce((a, b) => a + b, 0) / zsObsRatios.length;
          const nextZs = Number.isFinite(meanZs) ? 0.7 * prevZs + 0.3 * meanZs : prevZs;
          sys.learnedZsMultiplier = Number(
            clamp(finiteOr(nextZs, prevZs), 0.75, 1.65).toFixed(3)
          );
        } else if (regime === "CRYOSPHERE_DEK") {
          const nextZs = 0.75 * prevZs + 0.25 * 1.15;
          sys.learnedZsMultiplier = Number(
            clamp(finiteOr(nextZs, prevZs), 0.75, 1.65).toFixed(3)
          );
        } else {
          sys.learnedZsMultiplier = prevZs;
        }

        sys.learningConfidence = computeBursaLearningConfidence(
          sys.sampleCount,
          sys.peakSectorDbz
        );

        // Persist 22-point kinematics snapshot (active overhead OR approaching upwind)
        const nextKin22: Record<string, BursaPointKinematicsSnapshot> = {};
        const safeSpeed = Number(
          Math.max(0, finiteOr(input.advectionSpeedKmH, sys.trackedAdvectionSpeedKmh)).toFixed(1)
        );
        const safeFromDeg = Math.round(
          ((finiteOr(input.advectionFromDeg, sys.trackedAdvectionFromDeg) % 360) + 360) % 360
        );
        for (const kin of kinematics) {
          if (kin.localDbz >= 15 || kin.etaMinutes !== null) {
            nextKin22[kin.point.id] = {
              effectiveDbz: kin.effectiveDbz,
              etaMinutes: kin.etaMinutes,
              growthDbzPerMin: kin.growthDbzPerMin,
              advectionSpeedKmh:
                kin.localSpeedKmH !== undefined && Number.isFinite(kin.localSpeedKmH)
                  ? Number(kin.localSpeedKmH.toFixed(1))
                  : safeSpeed,
              advectionFromDeg:
                kin.localFromDeg !== undefined && Number.isFinite(kin.localFromDeg)
                  ? Math.round(((kin.localFromDeg % 360) + 360) % 360)
                  : safeFromDeg,
              capturedAtMs: frameTimeMs,
              systemId: sys.systemId
            };
          }
        }
        nextLedger.pointKinematics22 = nextKin22;
        systemUpdated = true;
      } else {
        // Live radar confirmed dry: clear stale cell kinematics immediately,
        // while preserving activeSystem for the 90-min hysteresis grace window.
        nextLedger.pointKinematics22 = {};
        if (nextLedger.activeSystem) {
          const dryDurationMs = frameTimeMs - nextLedger.activeSystem.lastUpdatedAtMs;
          if (dryDurationMs > BURSA_RADAR_DRY_RESET_MS) {
            archiveSystemToRecent24h(nextLedger, nextLedger.activeSystem, nowMs);
            nextLedger.activeSystem = null;
            systemCleared = true;
          }
        }
      }
    }
  }

  // Unconditional 90-min dry/stalled-frame reset guard (covers stalled identical frameTimeMs too!)
  if (
    nextLedger.activeSystem &&
    nowMs - nextLedger.activeSystem.lastUpdatedAtMs > BURSA_RADAR_DRY_RESET_MS
  ) {
    archiveSystemToRecent24h(nextLedger, nextLedger.activeSystem, nowMs);
    nextLedger.activeSystem = null;
    nextLedger.pointKinematics22 = {};
    systemCleared = true;
  }

  nextLedger.updatedAtMs = nowMs;

  if (!effectiveThermoPoints || !nextLedger.activeSystem) {
    return {
      ledger: nextLedger,
      warnings: buildWarningPayloadFromEvaluations({
        nowMs,
        ledger: nextLedger,
        features: [],
        etaByDistrict: new Map(),
        dbzByDistrict: new Map()
      }),
      systemEntered,
      systemUpdated,
      systemCleared
    };
  }

  // If radar was completely dry on this frame (even within <= 90 min grace window),
  // kinematics has all etaMinutes = null -> symbols will be []
  const built = buildMatrix22FeaturesForEval({
    nowMs,
    thermoPoints: effectiveThermoPoints,
    kinematics,
    activeSystem: nextLedger.activeSystem,
    lastRadarFrameTimeMs: nextLedger.lastRadarFrameTimeMs,
    pointAdaptiveBias: nextLedger.pointAdaptiveBias,
    pointKinematics22: nextLedger.pointKinematics22,
    radarAvailable: hasValidGrid,
    advectionSpeedKmH: input.advectionSpeedKmH,
    advectionFromDeg: input.advectionFromDeg
  });

  const warnings = buildWarningPayloadFromEvaluations({
    nowMs,
    ledger: nextLedger,
    features: built.features,
    etaByDistrict: built.etaByDistrict,
    dbzByDistrict: built.dbzByDistrict
  });

  return {
    ledger: nextLedger,
    warnings,
    systemEntered,
    systemUpdated,
    systemCleared
  };
}

/**
 * Evaluates a `BursaRadarWarningPayload` directly from a hydrated ledger
 * (used when no new RainViewer frame has arrived yet or on cache-hit reattachment).
 */
export function evaluateBursaRadarWarningPayloadFromLedger(params: {
  ledger: BursaRadarAdaptiveLedgerSchema;
  nowMs?: number;
}): BursaRadarWarningPayload {
  const nowMs = params.nowMs ?? Date.now();
  const working: BursaRadarAdaptiveLedgerSchema = structuredClone(params.ledger);
  pruneBursaRadarAdaptiveLedger(working, nowMs);

  if (
    working.activeSystem &&
    nowMs - working.activeSystem.lastUpdatedAtMs > BURSA_RADAR_DRY_RESET_MS
  ) {
    working.activeSystem = null;
  }

  const thermoPoints =
    working.thermoBaseline22 && working.thermoBaseline22.expiresAtMs > nowMs
      ? working.thermoBaseline22.points
      : null;

  if (!working.activeSystem || !thermoPoints) {
    return buildWarningPayloadFromEvaluations({
      nowMs,
      ledger: working,
      features: [],
      etaByDistrict: new Map(),
      dbzByDistrict: new Map()
    });
  }

  const built = buildMatrix22FeaturesForEval({
    nowMs,
    thermoPoints,
    kinematics: null,
    activeSystem: working.activeSystem,
    lastRadarFrameTimeMs: working.lastRadarFrameTimeMs,
    pointAdaptiveBias: working.pointAdaptiveBias,
    pointKinematics22: working.pointKinematics22,
    radarAvailable: false,
    advectionSpeedKmH: working.activeSystem.trackedAdvectionSpeedKmh,
    advectionFromDeg: working.activeSystem.trackedAdvectionFromDeg
  });

  return buildWarningPayloadFromEvaluations({
    nowMs,
    ledger: working,
    features: built.features,
    etaByDistrict: built.etaByDistrict,
    dbzByDistrict: built.dbzByDistrict
  });
}

/**
 * Reconciles cached/reanchored `WeatherBundle.bursaBrainWarnings` against a fresher
 * adaptive radar store state on RAM / `cloudDiskHit` cache-hit paths.
 */
export function reconcileBursaWarningsWithLedger(params: {
  existing: BursaRadarWarningPayload | undefined;
  ledger: BursaRadarAdaptiveLedgerSchema;
  nowMs: number;
}): BursaRadarWarningPayload | undefined {
  const { existing, ledger, nowMs } = params;
  const working: BursaRadarAdaptiveLedgerSchema = structuredClone(ledger);
  pruneBursaRadarAdaptiveLedger(working, nowMs);

  if (
    working.activeSystem &&
    nowMs - working.activeSystem.lastUpdatedAtMs > BURSA_RADAR_DRY_RESET_MS
  ) {
    working.activeSystem = null;
    working.pointKinematics22 = {};
  }

  const existingGenMs = existing ? Date.parse(existing.generatedAtIso) : NaN;
  const ledgerIsNewer =
    Number.isFinite(working.updatedAtMs) &&
    working.updatedAtMs > 0 &&
    (!Number.isFinite(existingGenMs) || working.updatedAtMs > existingGenMs);

  const liveRadarConfirmedDry =
    working.lastRadarFrameTimeMs > 0 &&
    Object.keys(working.pointKinematics22 ?? {}).length === 0;

  const evaluated = evaluateBursaRadarWarningPayloadFromLedger({
    ledger: working,
    nowMs
  });

  if (
    !existing ||
    ledgerIsNewer ||
    (existing.symbols.length === 0 && evaluated.symbols.length > 0) ||
    (!working.activeSystem && working.lastRadarFrameTimeMs > 0 && existing.symbols.length > 0) ||
    (evaluated.symbols.length === 0 &&
      liveRadarConfirmedDry &&
      existing.symbols.length > 0 &&
      Number.isFinite(working.updatedAtMs) &&
      working.updatedAtMs >= existingGenMs)
  ) {
    if (!working.activeSystem) {
      return evaluated;
    }
    if (
      evaluated.symbols.length === 0 &&
      !liveRadarConfirmedDry &&
      existing &&
      existing.symbols.length > 0 &&
      Number.isFinite(existingGenMs) &&
      nowMs - existingGenMs <= BURSA_RADAR_DRY_RESET_MS
    ) {
      return {
        ...existing,
        learningActive: true,
        learningSampleCount: working.activeSystem.sampleCount,
        learningConfidencePct: Math.round(working.activeSystem.learningConfidence * 100),
        activeSystemId: working.activeSystem.systemId,
        activeSystemRegime: working.activeSystem.regime,
        learnedZrMultiplier: Number(
          working.activeSystem.learnedZrMultiplier.toFixed(3)
        )
      };
    }
    return evaluated;
  }

  return existing;
}
