/**
 * ATMOS v5 — Server Radar System Analyzer, 2×2 Zoom-7 Patch Decoder & Layer Coupling Orchestrator
 * File: lib/radar-system-analyzer.ts
 *
 * Server-side module:
 *  1. `fetchLocalRadarPatchForCoord`:
 *     - For `TR-16` (Bursa): delegates to `fetchBursa2dRadarNowcast` (`lib/bursa-radar-2d.ts`, sharing
 *       its 4-min singleflight sector cache without modifying `lib/bursa-radar-2d.ts`).
 *     - For non-`TR-16`: fetches RainViewer `weather-maps.json` + 2×2 Zoom-7 (512px) tile quad
 *       centered around `(lat, lon)` using `lib/radar-nowcast.ts` decoders with a 4-min
 *       in-memory cache & singleflight deduplication.
 *  2. `buildCoupledLayerSnapshots`:
 *     - Wraps `buildCoupledAtmosphericLayerSnapshots` (`lib/radar-multi-brain.ts`) so server
 *       callers share the exact `Psfc -> 300 hPa` hourly atmospheric coupling contract.
 *  3. `analyzeRadarSystemIntelligence`:
 *     - Orchestrates `evaluateMultiBrainRadarSystem` (`lib/radar-multi-brain.ts`) with strict
 *       `TR-16` vs non-`TR-16` isolation and graceful clear-monitoring fallback.
 */

import type { BursaMicrogrid2dPayload } from "./bursa-microgrid-2d";
import {
  fetchBursa2dRadarNowcast,
  type Bursa2dRadarNowcastBundle,
  type BursaRadarQuadSector
} from "./bursa-radar-2d";
import type { Bursa22ThermoBaselineEntry } from "./bursa-radar-adaptive";
import { resolveProvinceCode } from "./provinces/geo-adm1-resolver";
import { CANONICAL_PRESSURE_LEVELS_11P } from "./provinces/upper-air-sounding-11p";
import {
  buildCoupledAtmosphericLayerSnapshots,
  evaluateMultiBrainRadarSystem,
  type MicrogridSpatialNodeInput,
  type MultiBrainHourlyInput,
  type MultiBrainWaterBodyContext,
  type SpatialTerrainCandidateInput
} from "./radar-multi-brain";
import {
  buildRainViewerTileUrl,
  decodePngBufferToRgba,
  isGrayscaleErrorTile,
  latLonToSlippyTilePixel,
  RAINVIEWER_HD_TILE_SIZE,
  RAINVIEWER_NATIVE_MAX_ZOOM,
  tileToDbzGrid,
  type DecodedPngTile
} from "./radar-nowcast";
import {
  estimateMultiScaleOpticalFlowField,
  sampleOpticalFlowAtPoint,
  type MultiScaleOpticalFlowField
} from "./radar-physics-evolution";
import {
  dewPointMagnus,
  relativeHumidityFromDewPoint,
  wetBulbStullC
} from "./thermo-cape";
import { computeSolarElevationDeg } from "./weather-client";
import type {
  CoupledAtmosphericLayerSnapshot,
  HourlyPoint,
  RadarSystemIntelligencePayload,
  SoundingLevel
} from "./weather-types";

const RADAR_PATCH_UA =
  "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)";

const LOCAL_RADAR_PATCH_TTL_MS = 4 * 60 * 1000; // 4 minutes
export const MAX_LOCAL_RADAR_PATCH_CACHE = 24; // ~12 MiB per 2x2 Zoom-7 tile quad

export interface LocalRadarPatchResult {
  radarAvailable: boolean;
  provinceCode: string;
  sector?: BursaRadarQuadSector;
  originTx: number;
  originTy: number;
  zoom: number;
  tileSize: number;
  width: number;
  height: number;
  currGrid: Float32Array;
  prevGrid: Float32Array;
  olderGrid: Float32Array | null;
  intervalMin: number;
  baseTimeMs: number;
  opticalAdvectionSpeedKmH: number;
  opticalAdvectionFromDeg: number;
  flowField?: MultiScaleOpticalFlowField | null;
}

interface CachedLocalRadarPatch {
  originTx: number;
  originTy: number;
  zoom: number;
  tileSize: number;
  width: number;
  height: number;
  currGrid: Float32Array;
  prevGrid: Float32Array;
  olderGrid: Float32Array | null;
  intervalMin: number;
  baseTimeMs: number;
  expiresAtMs: number;
}

const localRadarPatchCache = new Map<string, CachedLocalRadarPatch>();
const localRadarPatchInFlight = new Map<string, Promise<CachedLocalRadarPatch | null>>();

export function resetLocalRadarPatchCacheForTests(): void {
  localRadarPatchCache.clear();
  localRadarPatchInFlight.clear();
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function areRadarGridsIdentical(
  a: Float32Array | null | undefined,
  b: Float32Array | null | undefined
): boolean {
  if (!a || !b || a.length !== b.length) return false;
  if (a === b) return true;
  let step = Math.max(1, Math.floor(a.length / 8192));
  if (step > 1 && step % 2 === 0) step += 1;
  for (let i = 0; i < a.length; i += step) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isBursaProvinceCoord(lat: number, lon: number, explicitProvinceCode?: string): boolean {
  if (explicitProvinceCode) {
    return explicitProvinceCode === "TR-16";
  }
  return resolveProvinceCode({ lat, lon }).provinceCode === "TR-16";
}

export function localRadarPatchFromBursaBundle(
  bundle: Bursa2dRadarNowcastBundle | null | undefined
): LocalRadarPatchResult | null {
  if (
    !bundle ||
    !bundle.targetNowcast.radarAvailable ||
    !bundle.stitchedCurrGrid ||
    !bundle.stitchedPrevGrid
  ) {
    return null;
  }
  return {
    radarAvailable: true,
    provinceCode: "TR-16",
    sector: bundle.sector,
    originTx: bundle.originTx,
    originTy: bundle.originTy,
    zoom: RAINVIEWER_NATIVE_MAX_ZOOM,
    tileSize: RAINVIEWER_HD_TILE_SIZE,
    width: bundle.stitchedWidth,
    height: bundle.stitchedHeight,
    currGrid: bundle.stitchedCurrGrid,
    prevGrid: bundle.stitchedPrevGrid,
    olderGrid: bundle.stitchedOlderGrid ?? null,
    intervalMin: bundle.intervalMin ?? 10,
    baseTimeMs: bundle.baseTimeMs ?? Date.now(),
    opticalAdvectionSpeedKmH: bundle.targetNowcast.advectionSpeedKmH,
    opticalAdvectionFromDeg: bundle.targetNowcast.advectionFromDeg,
    ...(bundle.flowField ? { flowField: bundle.flowField } : {})
  };
}

async function fetchSingleTileGrid(
  host: string,
  framePath: string,
  zoom: number,
  tileSize: 512,
  tx: number,
  ty: number,
  timeoutMs: number
): Promise<Float32Array | null> {
  const numTiles = 2 ** zoom;
  if (ty < 0 || ty >= numTiles) return null;
  const wrappedTx = ((tx % numTiles) + numTiles) % numTiles;
  try {
    const url = buildRainViewerTileUrl(host, framePath, tileSize, zoom, wrappedTx, ty);
    const res = await fetch(url, {
      headers: { "User-Agent": RADAR_PATCH_UA },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    const decoded: DecodedPngTile | null = decodePngBufferToRgba(
      new Uint8Array(await res.arrayBuffer())
    );
    if (!decoded || isGrayscaleErrorTile(decoded)) return null;
    if (decoded.width !== tileSize || decoded.height !== tileSize) return null;
    return tileToDbzGrid(decoded);
  } catch {
    return null;
  }
}

async function fetchStitchedGeneric2x2Frame(params: {
  host: string;
  framePath: string;
  zoom: number;
  tileSize: 512;
  originTx: number;
  originTy: number;
  targetTileX: number;
  targetTileY: number;
  timeoutMs: number;
}): Promise<{ grid: Float32Array; width: number; height: number } | null> {
  const { host, framePath, zoom, tileSize, originTx, originTy, targetTileX, targetTileY, timeoutMs } = params;
  const coords = [
    { tx: originTx, ty: originTy, ox: 0, oy: 0 },
    { tx: originTx + 1, ty: originTy, ox: tileSize, oy: 0 },
    { tx: originTx, ty: originTy + 1, ox: 0, oy: tileSize },
    { tx: originTx + 1, ty: originTy + 1, ox: tileSize, oy: tileSize }
  ] as const;

  const grids = await Promise.all(
    coords.map((c) => fetchSingleTileGrid(host, framePath, zoom, tileSize, c.tx, c.ty, timeoutMs))
  );

  const numTiles = 2 ** zoom;
  const wrappedTargetTx = ((targetTileX % numTiles) + numTiles) % numTiles;
  const targetIdx = coords.findIndex(
    (c) => ((c.tx % numTiles) + numTiles) % numTiles === wrappedTargetTx && c.ty === targetTileY
  );
  if (targetIdx >= 0 && !grids[targetIdx]) {
    return null;
  }
  if (grids.every((g) => g === null)) {
    return null;
  }

  const width = tileSize * 2;
  const height = tileSize * 2;
  const stitched = new Float32Array(width * height);
  const expectedLen = tileSize * tileSize;

  for (let i = 0; i < coords.length; i++) {
    const src = grids[i];
    if (!src || src.length !== expectedLen) continue;
    const { ox, oy } = coords[i];
    for (let y = 0; y < tileSize; y++) {
      stitched.set(src.subarray(y * tileSize, (y + 1) * tileSize), (oy + y) * width + ox);
    }
  }

  return { grid: stitched, width, height };
}

async function getOrFetchGeneric2x2Patch(params: {
  originTx: number;
  originTy: number;
  targetTileX: number;
  targetTileY: number;
  timeoutMs: number;
}): Promise<CachedLocalRadarPatch | null> {
  const { originTx, originTy, targetTileX, targetTileY, timeoutMs } = params;
  const zoom = RAINVIEWER_NATIVE_MAX_ZOOM;
  const tileSize = RAINVIEWER_HD_TILE_SIZE;
  const cacheKey = `${originTx},${originTy},${zoom}`;
  const nowMs = Date.now();

  const cached = localRadarPatchCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAtMs > nowMs) {
      // Refresh LRU insertion order on cache hit
      localRadarPatchCache.delete(cacheKey);
      localRadarPatchCache.set(cacheKey, cached);
      return cached;
    }
    localRadarPatchCache.delete(cacheKey);
  }

  const existingInFlight = localRadarPatchInFlight.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const work = (async (): Promise<CachedLocalRadarPatch | null> => {
    try {
      const metaRes = await fetch("https://api.rainviewer.com/public/weather-maps.json", {
        headers: { Accept: "application/json", "User-Agent": RADAR_PATCH_UA },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!metaRes.ok) return null;

      const meta = (await metaRes.json()) as {
        host?: string;
        radar?: { past?: Array<{ time: number; path: string }> };
      };
      const host = meta.host || "https://tilecache.rainviewer.com";
      const pastFrames = meta.radar?.past ?? [];
      if (pastFrames.length < 2) return null;

      const fOlder = pastFrames.length >= 3 ? pastFrames[pastFrames.length - 3] : null;
      const fPrev = pastFrames[pastFrames.length - 2];
      const fCurr = pastFrames[pastFrames.length - 1];

      const [olderFrame, prevFrame, currFrame] = await Promise.all([
        fOlder
          ? fetchStitchedGeneric2x2Frame({
              host,
              framePath: fOlder.path,
              zoom,
              tileSize,
              originTx,
              originTy,
              targetTileX,
              targetTileY,
              timeoutMs
            })
          : Promise.resolve(null),
        fetchStitchedGeneric2x2Frame({
          host,
          framePath: fPrev.path,
          zoom,
          tileSize,
          originTx,
          originTy,
          targetTileX,
          targetTileY,
          timeoutMs
        }),
        fetchStitchedGeneric2x2Frame({
          host,
          framePath: fCurr.path,
          zoom,
          tileSize,
          originTx,
          originTy,
          targetTileX,
          targetTileY,
          timeoutMs
        })
      ]);

      if (!prevFrame || !currFrame) return null;

      const insertNowMs = Date.now();
      const entry: CachedLocalRadarPatch = {
        originTx,
        originTy,
        zoom,
        tileSize,
        width: currFrame.width,
        height: currFrame.height,
        prevGrid: prevFrame.grid,
        currGrid: currFrame.grid,
        olderGrid: olderFrame?.grid ?? null,
        intervalMin: Math.max(5, Math.round((fCurr.time - fPrev.time) / 60)),
        baseTimeMs: fCurr.time * 1000,
        expiresAtMs: insertNowMs + LOCAL_RADAR_PATCH_TTL_MS
      };
      for (const [k, v] of localRadarPatchCache) {
        if (v.expiresAtMs <= insertNowMs) {
          localRadarPatchCache.delete(k);
        }
      }
      localRadarPatchCache.delete(cacheKey);
      while (localRadarPatchCache.size >= MAX_LOCAL_RADAR_PATCH_CACHE) {
        const oldestKey = localRadarPatchCache.keys().next().value;
        if (oldestKey === undefined) break;
        localRadarPatchCache.delete(oldestKey);
      }
      localRadarPatchCache.set(cacheKey, entry);
      return entry;
    } catch {
      return null;
    } finally {
      localRadarPatchInFlight.delete(cacheKey);
    }
  })();

  localRadarPatchInFlight.set(cacheKey, work);
  return work;
}

export interface FetchLocalRadarPatchParams {
  lat: number;
  lon: number;
  provinceCode?: string;
  steeringWindFromDeg?: number;
  steeringWindSpeedKt?: number;
  surfaceTempC?: number;
  surfaceDewPointC?: number;
  timeoutMs?: number;
}

/**
 * Fetches a 2×2 Zoom-7 (1024×1024) RainViewer reflectivity patch around `(lat, lon)`.
 * - For `TR-16`, reuses `fetchBursa2dRadarNowcast` (`lib/bursa-radar-2d.ts`) and its 4-min cache.
 * - For non-`TR-16`, fetches & stitches the centered 2×2 quad with 4-min singleflight caching.
 * - Gracefully returns `null` when RainViewer is offline or times out.
 */
export async function fetchLocalRadarPatchForCoord(
  params: FetchLocalRadarPatchParams
): Promise<LocalRadarPatchResult | null> {
  const {
    lat,
    lon,
    provinceCode,
    steeringWindFromDeg = 270,
    steeringWindSpeedKt = 16,
    surfaceTempC = 14,
    surfaceDewPointC = 8,
    timeoutMs = 4500
  } = params;

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const resolvedProvince =
    provinceCode ?? resolveProvinceCode({ lat, lon }).provinceCode;

  if (isBursaProvinceCoord(lat, lon, resolvedProvince)) {
    const bursaBundle = await fetchBursa2dRadarNowcast({
      lat,
      lon,
      steering: {
        steeringWindFromDeg,
        steeringWindSpeedKt,
        surfaceTempC,
        surfaceDewPointC
      },
      timeoutMs,
      includeAll22Points: true
    }).catch(() => null);
    return localRadarPatchFromBursaBundle(bursaBundle);
  }

  const zoom = RAINVIEWER_NATIVE_MAX_ZOOM;
  const tileSize = RAINVIEWER_HD_TILE_SIZE;
  const numTiles = 2 ** zoom;
  const { tileX, tileY, pixelX, pixelY, metersPerPixel } = latLonToSlippyTilePixel(
    clamp(lat, -85, 85),
    lon,
    zoom,
    tileSize
  );

  const originTx = pixelX < tileSize / 2 ? tileX - 1 : tileX;
  const originTy = Math.max(
    0,
    Math.min(numTiles - 2, pixelY < tileSize / 2 ? tileY - 1 : tileY)
  );

  const frames = await getOrFetchGeneric2x2Patch({
    originTx,
    originTy,
    targetTileX: tileX,
    targetTileY: tileY,
    timeoutMs
  });
  if (!frames) return null;

  const targetPx = (tileX - originTx) * tileSize + pixelX;
  const targetPy = (tileY - originTy) * tileSize + pixelY;
  const effectivePrevGrid = areRadarGridsIdentical(frames.prevGrid, frames.currGrid)
    ? null
    : frames.prevGrid;
  const effectiveOlderGrid =
    effectivePrevGrid && !areRadarGridsIdentical(frames.olderGrid, effectivePrevGrid)
      ? frames.olderGrid
      : null;

  const flowField = estimateMultiScaleOpticalFlowField({
    prevGrid: effectivePrevGrid,
    currGrid: frames.currGrid,
    olderGrid: effectiveOlderGrid,
    width: frames.width,
    height: frames.height,
    metersPerPixel,
    frameIntervalMin: frames.intervalMin
  });

  const optSample = sampleOpticalFlowAtPoint({
    field: flowField,
    px: targetPx,
    py: targetPy,
    fallbackSteerSpeedKmh: steeringWindSpeedKt * 1.852,
    fallbackSteerFromDeg: steeringWindFromDeg,
    currGrid: frames.currGrid,
    prevGrid: effectivePrevGrid,
    olderGrid: effectiveOlderGrid
  });

  const hasLocalOpt = optSample.confidence >= 0.2 && optSample.speedKmH > 2;
  const hasSectorOpt =
    flowField.consensusConfidence >= 0.2 && flowField.consensusSpeedKmH > 2;
  const opticalAdvectionSpeedKmH = hasLocalOpt
    ? optSample.speedKmH
    : hasSectorOpt
      ? flowField.consensusSpeedKmH
      : 0;
  const opticalAdvectionFromDeg = hasLocalOpt
    ? optSample.fromDeg
    : hasSectorOpt
      ? flowField.consensusFromDeg
      : steeringWindFromDeg;

  return {
    radarAvailable: true,
    provinceCode: resolvedProvince,
    originTx: frames.originTx,
    originTy: frames.originTy,
    zoom: frames.zoom,
    tileSize: frames.tileSize,
    width: frames.width,
    height: frames.height,
    currGrid: frames.currGrid,
    prevGrid: frames.prevGrid,
    olderGrid: frames.olderGrid,
    intervalMin: frames.intervalMin,
    baseTimeMs: frames.baseTimeMs,
    opticalAdvectionSpeedKmH,
    opticalAdvectionFromDeg,
    flowField
  };
}

/**
 * Exact server-caller wrapper for `buildCoupledAtmosphericLayerSnapshots` (`lib/radar-multi-brain.ts`).
 */
export function buildCoupledLayerSnapshots(params: {
  hourly: ReadonlyArray<MultiBrainHourlyInput | HourlyPoint>;
  hourlySoundings: ReadonlyArray<ReadonlyArray<SoundingLevel>>;
  elevationM: number;
  maxHours?: number;
}): CoupledAtmosphericLayerSnapshot[] {
  return buildCoupledAtmosphericLayerSnapshots(params);
}

function convertBursaMicrogridToSpatialNodes(
  microgrid: BursaMicrogrid2dPayload | null | undefined,
  startUtcKey?: string
): MicrogridSpatialNodeInput[] | null {
  if (!microgrid || microgrid.nodes.length === 0 || microgrid.modelsUsed[0] === "fallback") {
    return null;
  }
  const startIdx =
    startUtcKey && microgrid.timesUtc.length > 0
      ? Math.max(0, microgrid.timesUtc.indexOf(startUtcKey.slice(0, 16)))
      : 0;
  return microgrid.nodes.map((node) => ({
    id: node.id,
    lat: node.lat,
    lon: node.lon,
    elevationM: node.elevationM,
    temp2mC: node.temp2mC.slice(startIdx, startIdx + 6),
    dewPoint2mC: node.dewPoint2mC.slice(startIdx, startIdx + 6),
    precipMmHr: node.precipMmHr.slice(startIdx, startIdx + 6),
    windSpeedKmh: node.windSpeedKmh.slice(startIdx, startIdx + 6),
    windDirDeg: node.windDirDeg.slice(startIdx, startIdx + 6)
  }));
}

function resolveHourlyIsoToUtcMs(
  timeIso: string,
  utcOffsetSeconds: number
): number | null {
  if (typeof timeIso !== "string") return null;
  const trimmed = timeIso.trim();
  if (!trimmed) return null;
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(
    trimmed
  );
  if (!m) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] ? Number(m[4]) : 0;
  const min = m[5] ? Number(m[5]) : 0;
  const sec = m[6] ? Number(m[6]) : 0;
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(min) ||
    !Number.isFinite(sec)
  ) {
    return null;
  }
  return Date.UTC(year, month - 1, day, hour, min, sec) - utcOffsetSeconds * 1000;
}

function resolveFallbackUtcOffsetSeconds(params: {
  lat: number;
  lon: number;
  provinceCode?: string;
  utcOffsetSeconds?: number;
}): number {
  if (
    typeof params.utcOffsetSeconds === "number" &&
    Number.isFinite(params.utcOffsetSeconds)
  ) {
    return Math.round(params.utcOffsetSeconds);
  }
  const normProvince = params.provinceCode?.trim().toUpperCase() ?? "";
  const inTurkeyBbox =
    params.lat >= 35.5 &&
    params.lat <= 42.5 &&
    params.lon >= 25.5 &&
    params.lon <= 45.0;
  if (normProvince.startsWith("TR-") || (normProvince !== "GLOBAL" && inTurkeyBbox)) {
    return 10800; // Europe/Istanbul (UTC+3)
  }
  const lonOffset = Math.round(params.lon / 15) * 3600;
  return lonOffset === 0 ? 0 : lonOffset;
}

/**
 * Synthesizes a valid 4-hour `hourly` + canonical 11-level `hourlySoundings` context
 * when `/api/radar` runs on cold cache without full `/api/weather` payload.
 * Never uses `975` or `750 hPa` (`CANONICAL_PRESSURE_LEVELS_11P`).
 */
export function buildFallbackSynopticContextForCoord(params: {
  lat: number;
  lon: number;
  provinceCode?: string;
  utcOffsetSeconds?: number;
  elevationM?: number;
  nowMs?: number;
  steeringWindFromDeg?: number;
  steeringSpeedKmh?: number;
  thermoBaselineEntry?: Bursa22ThermoBaselineEntry | null;
}): {
  hourly: MultiBrainHourlyInput[];
  hourlySoundings: SoundingLevel[][];
  pressureDelta3hHpa: number;
  marmaraSstC: number | null;
  westBlackSeaSstC: number | null;
  dekActive: boolean;
} {
  const {
    elevationM = params.thermoBaselineEntry?.elevationM ?? 100,
    nowMs = Date.now(),
    steeringWindFromDeg = params.thermoBaselineEntry?.windDirDeg ?? 270,
    steeringSpeedKmh = params.thermoBaselineEntry?.windSpeedKmh ?? 22,
    thermoBaselineEntry = null
  } = params;

  const baseEntry = thermoBaselineEntry;
  const temp2mC = baseEntry?.temp2mC ?? clamp(14 - (elevationM / 1000) * 6.0, -15, 36);
  const rhPct = baseEntry?.rhPct ?? 68;
  const dewPointC =
    baseEntry?.dewPointC ?? Number(dewPointMagnus(temp2mC, rhPct).toFixed(1));
  const wetBulbC =
    baseEntry?.wetBulbC ?? Number(wetBulbStullC(temp2mC, rhPct).toFixed(1));
  const pressure = baseEntry?.pressureMslHpa ?? 1013;
  const windSpeed = baseEntry?.windSpeedKmh ?? Math.max(8, steeringSpeedKmh * 0.65);
  const windDirection = baseEntry?.windDirDeg ?? steeringWindFromDeg;
  const cape = baseEntry?.capeJkg ?? 80;
  const cin = baseEntry?.cinJkg ?? -20;
  const liftedIndex = baseEntry?.liftedIndex ?? 1.5;
  const w700 = baseEntry?.verticalVelocity700Ms ?? 0.05;
  const temp850 = baseEntry?.temp850C ?? Number((temp2mC - 8.5).toFixed(1));
  const temp700 = baseEntry?.temp700C ?? Number((temp850 - 9.0).toFixed(1));
  const temp500 = baseEntry?.temp500C ?? Number((temp700 - 15.5).toFixed(1));

  const utcOffsetSec = resolveFallbackUtcOffsetSeconds({
    lat: params.lat,
    lon: params.lon,
    provinceCode: params.provinceCode,
    utcOffsetSeconds: params.utcOffsetSeconds
  });
  const nowLocalFloorMs =
    Math.floor((nowMs + utcOffsetSec * 1000) / 3600_000) * 3600_000;
  const hourly: MultiBrainHourlyInput[] = [];
  const hourlySoundings: SoundingLevel[][] = [];

  const pDelta3h = baseEntry?.pressureDelta3hHpa ?? 0;

  const solarElevs: number[] = [];
  for (let h = 0; h < 4; h++) {
    const slotLocalMs = nowLocalFloorMs + h * 3600_000;
    const slotUtcMs = slotLocalMs - utcOffsetSec * 1000;
    const rawSolarElev = computeSolarElevationDeg(
      params.lat,
      params.lon,
      new Date(slotUtcMs)
    );
    solarElevs.push(
      Number.isFinite(rawSolarElev) ? Number(rawSolarElev.toFixed(1)) : 0
    );
  }

  let curTemp2m = temp2mC;
  let curRh = rhPct;
  let curCape = cape;
  let curCin = cin;
  let curW700 = w700;

  for (let h = 0; h < 4; h++) {
    const slotLocalMs = nowLocalFloorMs + h * 3600_000;
    const iso = `${new Date(slotLocalMs).toISOString().slice(0, 13)}:00`;
    const solarElevationDeg = solarElevs[h];

    if (h > 0) {
      const prevSolar = solarElevs[h - 1];
      const stepSolar = solarElevationDeg - prevSolar;
      let tempStep = 0;
      if (solarElevationDeg > 5) {
        tempStep =
          stepSolar >= 0
            ? clamp(0.28 + (solarElevationDeg / 65) * 0.48, 0.25, 0.75)
            : clamp(-0.15 + (solarElevationDeg / 85) * 0.22, -0.22, 0.2);
      } else {
        tempStep =
          solarElevationDeg < 0
            ? clamp(-0.24 - (Math.abs(solarElevationDeg) / 65) * 0.34, -0.58, -0.22)
            : -0.2;
      }

      curTemp2m = Number(clamp(curTemp2m + tempStep, -30, 46).toFixed(1));
      const pressureMoistBias = pDelta3h < -1.5 ? 1.5 : pDelta3h > 1.5 ? -1.2 : 0;
      curRh = Math.round(clamp(curRh - tempStep * 2.8 + pressureMoistBias, 20, 98));

      if (solarElevationDeg > 8 && tempStep > 0.1) {
        curCape = Math.round(clamp(curCape + 35 + (solarElevationDeg / 60) * 45, 0, 2200));
        curCin = Math.round(Math.min(0, curCin + 5));
      } else if (solarElevationDeg < 0) {
        curCape = Math.round(curCape * 0.84);
        curCin = Math.round(clamp(curCin - 6, -260, 0));
      } else {
        curCape = Math.round(curCape * 0.94);
      }

      const pLiftBias = pDelta3h < -1.2 ? 0.04 : pDelta3h > 1.5 ? -0.03 : 0;
      const diurnalLift = solarElevationDeg > 12 ? 0.015 : -0.01;
      curW700 = Number(clamp(curW700 + pLiftBias + diurnalLift, -0.5, 0.8).toFixed(3));
    }

    const hTemp2m = h === 0 ? temp2mC : curTemp2m;
    const hRh = h === 0 ? rhPct : curRh;
    const hDewPt =
      h === 0 ? dewPointC : Number(dewPointMagnus(hTemp2m, hRh).toFixed(1));
    const hWetBulb =
      h === 0 ? wetBulbC : Number(wetBulbStullC(hTemp2m, hRh).toFixed(1));
    const hCape = h === 0 ? cape : curCape;
    const hCin = h === 0 ? cin : curCin;
    const hLi =
      h === 0
        ? liftedIndex
        : Number(clamp(liftedIndex - (hCape - cape) / 280, -10, 12).toFixed(1));
    const hW700 = h === 0 ? w700 : curW700;
    const hPressure = Number(clamp(pressure + (pDelta3h / 3) * h, 960, 1045).toFixed(1));
    const hTemp850 =
      h === 0
        ? temp850
        : Number((temp850 + (hTemp2m - temp2mC) * 0.35).toFixed(1));
    const hTemp700 =
      h === 0
        ? temp700
        : Number((temp700 + (hTemp2m - temp2mC) * 0.15).toFixed(1));
    const hTemp500 = temp500;

    hourly.push({
      time: iso,
      hourLabel: iso.slice(11, 16),
      temperature: hTemp2m,
      humidity: hRh,
      dewPoint: hDewPt,
      wetBulbC: hWetBulb,
      pressure: hPressure,
      windSpeed,
      windGusts: baseEntry?.windGustKmh ?? Math.round(windSpeed * 1.4),
      windDirection,
      precipitation: baseEntry?.precipMmHr ?? 0,
      snowfallCmHr: baseEntry?.snowfallCmHr ?? 0,
      cape: hCape,
      cin: hCin,
      liftedIndex: hLi,
      freezingLevelM: baseEntry?.freezingLevelM ?? null,
      snowLineElevationM: baseEntry?.snowLineM ?? null,
      solarElevationDeg,
      verticalVelocity700Ms: hW700,
      temp850hPa: hTemp850
    });

    const levels: SoundingLevel[] = CANONICAL_PRESSURE_LEVELS_11P.map((p) => {
      const altM = Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.1903)));
      let t = hTemp2m - (Math.max(0, altM - elevationM) / 1000) * 6.3;
      if (p === 850) t = hTemp850;
      else if (p === 700) t = hTemp700;
      else if (p === 500) t = hTemp500;
      else if (p > 850) {
        const frac = clamp((1000 - p) / 150, 0, 1);
        t = hTemp2m + (hTemp850 - hTemp2m) * frac;
      } else if (p < 850 && p > 700) {
        const frac = (850 - p) / 150;
        t = hTemp850 + (hTemp700 - hTemp850) * frac;
      } else if (p < 700 && p > 500) {
        const frac = (700 - p) / 200;
        t = hTemp700 + (hTemp500 - hTemp700) * frac;
      } else {
        const frac = (500 - p) / 200;
        t = hTemp500 - 15 * frac;
      }

      const lvlRh = clamp(p >= 700 ? hRh : hRh - 12, 20, 98);
      const dp = Number(dewPointMagnus(t, lvlRh).toFixed(1));
      const spdKt = Number(
        (Math.max(6, steeringSpeedKmh * 0.539957) * (0.7 + ((1000 - p) / 700) * 0.7)).toFixed(1)
      );
      return {
        pressure: p,
        altitudeM: altM,
        temperature: Number(t.toFixed(1)),
        dewPoint: dp,
        humidity: Math.round(relativeHumidityFromDewPoint(t, dp)),
        windSpeedKt: spdKt,
        windDirection
      };
    });

    hourlySoundings.push(levels);
  }

  return {
    hourly,
    hourlySoundings,
    pressureDelta3hHpa: baseEntry?.pressureDelta3hHpa ?? 0,
    marmaraSstC: baseEntry?.marmaraSstC ?? null,
    westBlackSeaSstC: baseEntry?.westBlackSeaSstC ?? null,
    dekActive: Boolean(baseEntry?.dekActive)
  };
}

export interface AnalyzeRadarSystemInput {
  generatedAtIso?: string;
  utcOffsetSeconds?: number;
  provinceCode: string;
  targetLat: number;
  targetLon: number;
  targetElevationM?: number;
  targetNameTr?: string;
  radarPatch?: LocalRadarPatchResult | null;
  radarBacked?: boolean;
  currGrid?: Float32Array | null;
  prevGrid?: Float32Array | null;
  olderGrid?: Float32Array | null;
  gridWidth?: number;
  gridHeight?: number;
  originTx?: number;
  originTy?: number;
  zoom?: number;
  tileSize?: number;
  intervalMin?: number;
  opticalAdvectionSpeedKmH?: number;
  opticalAdvectionFromDeg?: number;
  pressureDelta3hHpa?: number;
  hourly: ReadonlyArray<MultiBrainHourlyInput | HourlyPoint>;
  hourlySoundings: ReadonlyArray<ReadonlyArray<SoundingLevel>>;
  waterBody?: MultiBrainWaterBodyContext | null;
  marmaraSstC?: number | null;
  westBlackSeaSstC?: number | null;
  seaOrLakeTempC?: number | null;
  dekActive?: boolean;
  thermoBaseline22?: Readonly<Record<string, Bursa22ThermoBaselineEntry>> | null;
  microgridNodes?: ReadonlyArray<MicrogridSpatialNodeInput> | null;
  bursaMicrogrid?: BursaMicrogrid2dPayload | null;
  microgridStartUtcKey?: string;
  maxForecastHours?: number;
  flowField?: MultiScaleOpticalFlowField | null;
  spatialTerrainCandidates?: ReadonlyArray<SpatialTerrainCandidateInput> | null;
}

/**
 * Orchestrates 5-brain continuous 2D radar system decomposition, initiation hotspot scanning,
 * lifecycle route-to-dissipation integration, and `Psfc -> 300 hPa` hourly layer coupling.
 * Enforces strict `TR-16` vs non-`TR-16` isolation.
 */
export function analyzeRadarSystemIntelligence(
  input: AnalyzeRadarSystemInput
): RadarSystemIntelligencePayload {
  const isTr16 = input.provinceCode === "TR-16";
  const patch = input.radarPatch ?? null;

  const hasExplicitGrid = Boolean(
    input.currGrid && (input.gridWidth ?? 0) > 0 && (input.gridHeight ?? 0) > 0
  );
  const currGrid = hasExplicitGrid ? input.currGrid! : (patch?.currGrid ?? null);
  const prevGrid = hasExplicitGrid ? (input.prevGrid ?? null) : (patch?.prevGrid ?? null);
  const olderGrid = hasExplicitGrid ? (input.olderGrid ?? null) : (patch?.olderGrid ?? null);
  const gridWidth = hasExplicitGrid ? input.gridWidth! : (patch?.width ?? 0);
  const gridHeight = hasExplicitGrid ? input.gridHeight! : (patch?.height ?? 0);
  const originTx = hasExplicitGrid ? (input.originTx ?? 0) : (patch?.originTx ?? 0);
  const originTy = hasExplicitGrid ? (input.originTy ?? 0) : (patch?.originTy ?? 0);
  const zoom = hasExplicitGrid ? (input.zoom ?? RAINVIEWER_NATIVE_MAX_ZOOM) : (patch?.zoom ?? RAINVIEWER_NATIVE_MAX_ZOOM);
  const tileSize = hasExplicitGrid ? (input.tileSize ?? RAINVIEWER_HD_TILE_SIZE) : (patch?.tileSize ?? RAINVIEWER_HD_TILE_SIZE);
  const intervalMin = hasExplicitGrid ? (input.intervalMin ?? 10) : (patch?.intervalMin ?? 10);
  const opticalAdvectionSpeedKmH =
    input.opticalAdvectionSpeedKmH ?? patch?.opticalAdvectionSpeedKmH ?? 0;
  const opticalAdvectionFromDeg =
    input.opticalAdvectionFromDeg ?? patch?.opticalAdvectionFromDeg ?? 0;
  const radarBacked = Boolean(
    (input.radarBacked ?? patch?.radarAvailable ?? false) && currGrid && gridWidth > 0 && gridHeight > 0
  );

  const utcOffsetSec = resolveFallbackUtcOffsetSeconds({
    lat: input.targetLat,
    lon: input.targetLon,
    provinceCode: input.provinceCode,
    utcOffsetSeconds: input.utcOffsetSeconds
  });
  const parsedGenMs = input.generatedAtIso ? Date.parse(input.generatedAtIso) : NaN;
  const hasExplicitValidGenIso = Boolean(
    input.generatedAtIso && Number.isFinite(parsedGenMs)
  );
  const genMs = hasExplicitValidGenIso ? parsedGenMs : Date.now();
  const effectiveGeneratedAtIso = input.generatedAtIso ?? new Date(genMs).toISOString();

  const fallbackCtx =
    input.hourly.length === 0
      ? buildFallbackSynopticContextForCoord({
          lat: input.targetLat,
          lon: input.targetLon,
          provinceCode: input.provinceCode,
          utcOffsetSeconds: utcOffsetSec,
          elevationM: input.targetElevationM,
          nowMs: genMs
        })
      : null;

  let alignedHourly = input.hourly;
  let alignedSoundings = input.hourlySoundings;
  if (input.hourly.length > 0 && hasExplicitValidGenIso) {
    const localGenHourFloorMs =
      Math.floor((genMs + utcOffsetSec * 1000) / 3600_000) * 3600_000 -
      utcOffsetSec * 1000;
    const startHourIdx = input.hourly.findIndex((hr) => {
      const tMs = resolveHourlyIsoToUtcMs(hr.time, utcOffsetSec);
      return tMs !== null && tMs >= localGenHourFloorMs;
    });
    if (startHourIdx > 0) {
      alignedHourly = input.hourly.slice(startHourIdx);
      if (input.hourlySoundings.length > startHourIdx) {
        alignedSoundings = input.hourlySoundings.slice(startHourIdx);
      }
    }
  }

  const rawEffectiveHourly =
    alignedHourly.length > 0 ? alignedHourly : (fallbackCtx?.hourly ?? []);
  const effectiveHourly = rawEffectiveHourly.map((hr) => {
    if (
      "solarElevationDeg" in hr &&
      typeof hr.solarElevationDeg === "number" &&
      Number.isFinite(hr.solarElevationDeg)
    ) {
      return hr;
    }
    const utcMs = resolveHourlyIsoToUtcMs(hr.time, utcOffsetSec);
    if (utcMs === null) return hr;
    const rawSolar = computeSolarElevationDeg(
      input.targetLat,
      input.targetLon,
      new Date(utcMs)
    );
    if (!Number.isFinite(rawSolar)) return hr;
    return {
      ...hr,
      solarElevationDeg: Number(rawSolar.toFixed(1))
    };
  });
  const effectiveSoundings =
    alignedSoundings.length > 0
      ? alignedSoundings
      : (fallbackCtx?.hourlySoundings ?? []);

  const coupledLayers = buildCoupledLayerSnapshots({
    hourly: effectiveHourly,
    hourlySoundings: effectiveSoundings,
    elevationM: input.targetElevationM ?? 100,
    maxHours: input.maxForecastHours ?? 4
  });

  const waterBody: MultiBrainWaterBodyContext = {
    ...(isTr16
      ? {
          marmaraSstC: input.waterBody?.marmaraSstC ?? input.marmaraSstC ?? null,
          westBlackSeaSstC: input.waterBody?.westBlackSeaSstC ?? input.westBlackSeaSstC ?? null
        }
      : {}),
    seaOrLakeTempC: input.waterBody?.seaOrLakeTempC ?? input.seaOrLakeTempC ?? null,
    dekActive: Boolean(input.waterBody?.dekActive ?? input.dekActive)
  };

  let effectiveMicrogridStartUtcKey = input.microgridStartUtcKey;
  if (!effectiveMicrogridStartUtcKey && effectiveHourly[0]?.time) {
    const h0UtcMs = resolveHourlyIsoToUtcMs(effectiveHourly[0].time, utcOffsetSec);
    if (h0UtcMs !== null) {
      const nearestHourMs = Math.round(h0UtcMs / 3600_000) * 3600_000;
      effectiveMicrogridStartUtcKey = new Date(nearestHourMs).toISOString().slice(0, 16);
    }
  }

  const microgridNodes = isTr16
    ? (input.microgridNodes ??
      convertBursaMicrogridToSpatialNodes(
        input.bursaMicrogrid,
        effectiveMicrogridStartUtcKey
      ))
    : null;

  const rawResult = evaluateMultiBrainRadarSystem({
    generatedAtIso: effectiveGeneratedAtIso,
    provinceCode: input.provinceCode,
    targetLat: input.targetLat,
    targetLon: input.targetLon,
    targetElevationM: input.targetElevationM,
    targetNameTr: input.targetNameTr,
    radarBacked,
    currGrid,
    prevGrid,
    olderGrid,
    gridWidth,
    gridHeight,
    originTx,
    originTy,
    zoom,
    tileSize,
    intervalMin,
    opticalAdvectionSpeedKmH,
    opticalAdvectionFromDeg,
    pressureDelta3hHpa: input.pressureDelta3hHpa ?? fallbackCtx?.pressureDelta3hHpa ?? 0,
    hourly: effectiveHourly,
    hourlySoundings: effectiveSoundings,
    waterBody,
    thermoBaseline22: isTr16 ? (input.thermoBaseline22 ?? null) : null,
    microgridNodes,
    precomputedCoupledLayers: coupledLayers,
    maxForecastHours: input.maxForecastHours ?? 4,
    flowField: input.flowField ?? patch?.flowField ?? null,
    spatialTerrainCandidates: isTr16 ? null : (input.spatialTerrainCandidates ?? null)
  });

  const massById = new Map<string, (typeof rawResult.extractedMasses)[number]>();
  for (const mass of rawResult.extractedMasses) {
    const existing = massById.get(mass.id);
    if (!existing || mass.peakDbz > existing.peakDbz) {
      massById.set(mass.id, mass);
    }
  }
  const normalizedMasses = Array.from(massById.values()).sort(
    (a, b) => b.peakDbz - a.peakDbz || a.id.localeCompare(b.id)
  );

  const hotspotById = new Map<string, (typeof rawResult.initiationHotspots)[number]>();
  for (const hs of rawResult.initiationHotspots) {
    const clampedConf = Math.round(
      clamp(Number.isFinite(hs.initiationConfidencePct) ? hs.initiationConfidencePct : 0, 0, 100)
    );
    const normalizedHs =
      clampedConf === hs.initiationConfidencePct
        ? hs
        : { ...hs, initiationConfidencePct: clampedConf };
    const existing = hotspotById.get(normalizedHs.id);
    if (
      !existing ||
      normalizedHs.initiationConfidencePct > existing.initiationConfidencePct
    ) {
      hotspotById.set(normalizedHs.id, normalizedHs);
    }
  }
  const normalizedHotspots = Array.from(hotspotById.values()).sort(
    (a, b) =>
      b.initiationConfidencePct - a.initiationConfidencePct ||
      a.expectedOnsetMin - b.expectedOnsetMin ||
      a.id.localeCompare(b.id)
  );

  const systemConfidencePct = Math.round(
    clamp(
      Number.isFinite(rawResult.systemConfidencePct) ? rawResult.systemConfidencePct : 0,
      0,
      100
    )
  );

  return {
    ...rawResult,
    systemConfidencePct,
    extractedMasses: normalizedMasses,
    initiationHotspots: normalizedHotspots
  };
}
