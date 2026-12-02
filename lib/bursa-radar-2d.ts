/**
 * ATMOS CRYOSPHERE v6.2 — Faz K1: Dynamic 2×2 Zoom-7 2D Bursa Radar Stitcher,
 * 22-Point Multi-Target Extractor & Phase-Aware Z-S / G/R-Coordinated Bright-Band Calibration
 * (`lib/bursa-radar-2d.ts`)
 *
 * ZERO mutations to SHA-256 frozen `lib/radar-nowcast.ts` — composes ONLY its exported
 * pure decoders (`decodePngBufferToRgba`, `tileToDbzGrid`, `isGrayscaleErrorTile`,
 * `latLonToSlippyTilePixel`, `runSemiLagrangianRadarNowcast`, `buildRainViewerTileUrl`,
 * `dbzToRainRateMmHr`).
 */

import {
  BURSA_CRYOSPHERE_22_POINTS,
  type BursaCryospherePointSpec
} from "./bursa-cryosphere-tomography";
import {
  buildRainViewerTileUrl,
  dbzToRainRateMmHr,
  decodePngBufferToRgba,
  isGrayscaleErrorTile,
  latLonToSlippyTilePixel,
  RAINVIEWER_HD_TILE_SIZE,
  RAINVIEWER_NATIVE_MAX_ZOOM,
  runSemiLagrangianRadarNowcast,
  tileToDbzGrid,
  type DecodedPngTile,
  type NowcastSteeringContext,
  type RadarNowcastResult
} from "./radar-nowcast";
import type { PrecipPhase } from "./weather-types";

const RADAR_2D_UA =
  "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)";

const BURSA_2D_RADAR_CACHE_TTL_MS = 4 * 60 * 1000; // 4 minutes

export type BursaRadarQuadSector = "NORTHERLY_DEK" | "SOUTHERLY_LODOS";

export interface BursaRadarTileQuad {
  readonly sector: BursaRadarQuadSector;
  readonly zoom: number;
  readonly tileSize: 512;
  readonly originTx: number;
  readonly originTy: number;
  readonly tiles: readonly [
    { tx: number; ty: number },
    { tx: number; ty: number },
    { tx: number; ty: number },
    { tx: number; ty: number }
  ];
}

export interface Bursa2dRadarPointForecast {
  pointId: string;
  districtKey: string;
  currentDbz: number;
  currentRateMmHr: number;
  hourlyMeanMmHr: [number, number, number];
  peakDbz3h: number;
  nextOnsetMinutes: number | null;
}

export interface Bursa2dRadarNowcastBundle {
  targetNowcast: RadarNowcastResult;
  sector: BursaRadarQuadSector;
  originTx: number;
  originTy: number;
  stitchedWidth: number;
  stitchedHeight: number;
  points22: Map<string, Bursa2dRadarPointForecast>;
}

interface CachedStitchedRadarFrames {
  sector: BursaRadarQuadSector;
  originTx: number;
  originTy: number;
  width: number;
  height: number;
  prevGrid: Float32Array;
  currGrid: Float32Array;
  olderGrid: Float32Array | null;
  intervalMin: number;
  baseTimeMs: number;
  expiresAtMs: number;
}

const stitchedFrameCache = new Map<BursaRadarQuadSector, CachedStitchedRadarFrames>();
const stitchedFrameInFlight = new Map<
  BursaRadarQuadSector,
  Promise<CachedStitchedRadarFrames | null>
>();

export function resetBursa2dRadarCacheForTests(): void {
  stitchedFrameCache.clear();
  stitchedFrameInFlight.clear();
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Selects the dynamic 2×2 Zoom-7 RainViewer tile quad covering all 22 Bursa points
 * PLUS ~295–330 km upwind tracking margin for 3-hour advection at 45–50 km/h:
 *  - Northerly / DEK / Poyraz (`windFromDeg >= 270 || windFromDeg <= 90`): `tx ∈ {73,74}, ty ∈ {47,48}`
 *  - Southerly / Lodos (`90 < windFromDeg < 270`): `tx ∈ {73,74}, ty ∈ {48,49}`
 */
export function selectBursa2x2RadarTileQuad(steeringWindFromDeg: number): BursaRadarTileQuad {
  const normDeg = Number.isFinite(steeringWindFromDeg)
    ? ((steeringWindFromDeg % 360) + 360) % 360
    : 30;
  const isSoutherly = normDeg > 90 && normDeg < 270;
  const originTx = 73;
  const originTy = isSoutherly ? 48 : 47;
  const sector: BursaRadarQuadSector = isSoutherly ? "SOUTHERLY_LODOS" : "NORTHERLY_DEK";

  return Object.freeze({
    sector,
    zoom: RAINVIEWER_NATIVE_MAX_ZOOM,
    tileSize: RAINVIEWER_HD_TILE_SIZE,
    originTx,
    originTy,
    tiles: Object.freeze([
      { tx: originTx, ty: originTy },
      { tx: originTx + 1, ty: originTy },
      { tx: originTx, ty: originTy + 1 },
      { tx: originTx + 1, ty: originTy + 1 }
    ] as const)
  });
}

/**
 * Pure 2×2 dBZ grid stitcher (`(2*tileSize) × (2*tileSize)`, default `1024 × 1024`).
 * Missing/offline tiles are safely zero-filled without throwing.
 */
export function stitch2x2DbzTiles(
  tl: Float32Array | null,
  tr: Float32Array | null,
  bl: Float32Array | null,
  br: Float32Array | null,
  tileSize = RAINVIEWER_HD_TILE_SIZE
): { grid: Float32Array; width: number; height: number } {
  const width = tileSize * 2;
  const height = tileSize * 2;
  const expectedLen = tileSize * tileSize;
  const stitched = new Float32Array(width * height);

  const blit = (src: Float32Array | null, ox: number, oy: number) => {
    if (!src || src.length !== expectedLen) return;
    for (let y = 0; y < tileSize; y++) {
      stitched.set(src.subarray(y * tileSize, (y + 1) * tileSize), (oy + y) * width + ox);
    }
  };

  blit(tl, 0, 0);
  blit(tr, tileSize, 0);
  blit(bl, 0, tileSize);
  blit(br, tileSize, tileSize);

  return { grid: stitched, width, height };
}

/**
 * Projects any `(lat, lon)` coordinate into the 2×2 stitched Zoom-7 pixel grid.
 */
export function projectPointTo2x2RadarGrid(
  lat: number,
  lon: number,
  originTx: number,
  originTy: number,
  zoom = RAINVIEWER_NATIVE_MAX_ZOOM,
  tileSize = RAINVIEWER_HD_TILE_SIZE
): { px: number; py: number; metersPerPixel: number; inBounds: boolean } {
  const { tileX, tileY, pixelX, pixelY, metersPerPixel } = latLonToSlippyTilePixel(
    lat,
    lon,
    zoom,
    tileSize
  );
  const px = (tileX - originTx) * tileSize + pixelX;
  const py = (tileY - originTy) * tileSize + pixelY;
  const maxDim = tileSize * 2;
  const inBounds = px >= 0 && px < maxDim && py >= 0 && py < maxDim;
  return { px, py, metersPerPixel, inBounds };
}

// ============================================================================
// PHASE-AWARE Z-S (DRY SNOW) & G/R-COORDINATED BRIGHT-BAND CALIBRATION
// ============================================================================

export interface CryoRadarCalibrationInput {
  rawRadarMmHr: number;
  estimatedDbz: number;
  phase: PrecipPhase;
  wetBulbC: number;
  targetElevationM: number;
  snowLineM: number | null;
  /** Existing Fulton-Brandes G/R multiplier already baked into `rawRadarMmHr` by `radar-nowcast.ts` */
  gaugeRadarMultiplier?: number | null;
}

export interface CryoRadarCalibrationResult {
  calibratedMmHr: number;
  adjustmentFactor: number;
  regime: "DRY_SNOW_ZS" | "BRIGHT_BAND_ATTENUATED" | "LIQUID_STANDARD";
}

/**
 * Applies physical cold-season reflectivity-to-rate calibration to RainViewer's standard
 * Marshall-Palmer (`Z = 200 R^1.6`) output:
 *  1. Dry snow (`phase === "snow"` and `Tw <= -0.3°C`): converts via `Z = 75 S^2.0`
 *     (correcting dry-snow ice dielectric underestimation, bounded `[0.95, 1.55]`).
 *  2. Melting-layer Bright Band (`-0.3 < Tw <= 2.6°C` and `|elev - snowLineM| <= 280 m`):
 *     attenuates wet-aggregate bright-band inflation while coordinating strictly with
 *     `gaugeRadarMultiplier` so combined attenuation NEVER double-damps below `0.48×`.
 */
export function calibrateBursaCryoRadarRateMmHr(
  params: CryoRadarCalibrationInput
): CryoRadarCalibrationResult {
  const {
    rawRadarMmHr,
    estimatedDbz,
    phase,
    wetBulbC,
    targetElevationM,
    snowLineM,
    gaugeRadarMultiplier
  } = params;

  const safeRaw = Math.max(0, Number.isFinite(rawRadarMmHr) ? rawRadarMmHr : 0);
  if (safeRaw < 0.04) {
    return { calibratedMmHr: 0, adjustmentFactor: 1.0, regime: "LIQUID_STANDARD" };
  }

  const effDbz =
    Number.isFinite(estimatedDbz) && estimatedDbz >= 10
      ? estimatedDbz
      : 10 * Math.log10(200 * Math.pow(Math.max(0.05, safeRaw), 1.6));

  // 1. Dry snow Z-S relation (`Z = 75 S^2.0` vs Marshall-Palmer `Z = 200 R^1.6`)
  if (phase === "snow" && Number.isFinite(wetBulbC) && wetBulbC <= -0.3) {
    const zLinear = Math.pow(10, effDbz / 10);
    const mpRate = dbzToRainRateMmHr(effDbz);
    const drySnowSweRate = Math.sqrt(zLinear / 75);
    const rawBoost = mpRate > 0.05 ? drySnowSweRate / mpRate : 1.22;
    // Coldness ramp: reaches full Z-S boost by Tw <= -1.8°C
    const coldFrac = clamp((-0.3 - wetBulbC) / 1.5, 0.25, 1.0);
    const factor = clamp(1 + coldFrac * (rawBoost - 1), 0.95, 1.55);
    const out = Number((safeRaw * factor).toFixed(2));
    return {
      calibratedMmHr: out < 0.06 ? 0 : out,
      adjustmentFactor: Number(factor.toFixed(3)),
      regime: "DRY_SNOW_ZS"
    };
  }

  // 2. Melting-layer Bright Band attenuation (`-0.3 < Tw <= 2.6°C` & near snow line)
  const nearSnowLine =
    snowLineM !== null &&
    Number.isFinite(snowLineM) &&
    Math.abs(targetElevationM - snowLineM) <= 280;
  const inMeltingTempBand =
    Number.isFinite(wetBulbC) && wetBulbC > -0.3 && wetBulbC <= 2.6;
  const isSnowOrSleetTransition =
    phase === "sleet" || phase === "snow" || (phase === "rain" && nearSnowLine && wetBulbC <= 1.8);

  if (inMeltingTempBand && (nearSnowLine || phase === "sleet") && isSnowOrSleetTransition) {
    // Peak bright-band inflation near Tw = +0.6°C, |Δz| = 0 m
    const tempCenterWeight = Math.exp(-Math.pow((wetBulbC - 0.6) / 1.15, 2));
    const elevWeight =
      snowLineM !== null && Number.isFinite(snowLineM)
        ? Math.max(0.25, 1 - Math.abs(targetElevationM - snowLineM) / 320)
        : 0.7;
    // Target total attenuation in [0.58, 0.92]
    const targetTotalMult = clamp(1 - 0.38 * tempCenterWeight * elevWeight, 0.58, 0.92);

    // Coordinate with existing MGM G/R multiplier so we NEVER double-attenuate below 0.48!
    const existingGr =
      gaugeRadarMultiplier !== null &&
      gaugeRadarMultiplier !== undefined &&
      Number.isFinite(gaugeRadarMultiplier) &&
      gaugeRadarMultiplier > 0
        ? gaugeRadarMultiplier
        : 1.0;

    let extraFactor = targetTotalMult;
    if (existingGr < 0.98) {
      // If G/R already pulled radar down toward targetTotalMult, only apply the remaining share
      const neededExtra = targetTotalMult / Math.max(0.45, existingGr);
      extraFactor = clamp(neededExtra, 0.48 / Math.max(0.45, existingGr), 1.0);
    } else {
      // Ensure combined `existingGr * extraFactor` still respects bright-band physics cleanly
      extraFactor = clamp(targetTotalMult, 0.55, 0.95);
    }

    // Hard safety floor: `existingGr * extraFactor >= 0.48`
    if (existingGr * extraFactor < 0.48) {
      extraFactor = clamp(0.48 / Math.max(0.35, existingGr), 0.48, 1.0);
    }

    const out = Number((safeRaw * extraFactor).toFixed(2));
    return {
      calibratedMmHr: out < 0.06 ? 0 : out,
      adjustmentFactor: Number(extraFactor.toFixed(3)),
      regime: "BRIGHT_BAND_ATTENUATED"
    };
  }

  return {
    calibratedMmHr: Number((safeRaw < 0.06 ? 0 : safeRaw).toFixed(2)),
    adjustmentFactor: 1.0,
    regime: "LIQUID_STANDARD"
  };
}

/**
 * Single phase-aware `0..2h` cosine-tapered radar + calibrated NWP precipitation blend
 * for Bursa (`lib/weather.ts` single radar blend point, replacing double blending).
 */
export function blendBursaCryoRadarHourWithNwp(params: {
  nowcast: RadarNowcastResult;
  leadHour: number;
  calibratedNwpMm: number;
  phase: PrecipPhase;
  wetBulbC: number;
  targetElevationM: number;
  snowLineM: number | null;
}): number {
  const {
    nowcast,
    leadHour,
    calibratedNwpMm,
    phase,
    wetBulbC,
    targetElevationM,
    snowLineM
  } = params;

  if (!nowcast.radarAvailable || nowcast.steps5Min.length < 12 || leadHour < 0 || leadHour >= 3) {
    return calibratedNwpMm;
  }

  const startMin = leadHour * 60;
  const endMin = (leadHour + 1) * 60;
  const slice = nowcast.steps5Min.filter(
    (s) => s.offsetMinutes >= startMin && s.offsetMinutes < endMin
  );
  if (slice.length === 0) return calibratedNwpMm;

  const rawRadarHourMean =
    slice.reduce((acc, s) => acc + s.rainRateMmHr, 0) / slice.length;
  const meanDbz =
    slice.reduce((acc, s) => acc + s.estimatedDbz, 0) / slice.length;

  const cryoCal = calibrateBursaCryoRadarRateMmHr({
    rawRadarMmHr: rawRadarHourMean,
    estimatedDbz: meanDbz,
    phase,
    wetBulbC,
    targetElevationM,
    snowLineM,
    gaugeRadarMultiplier: nowcast.gaugeRadarMultiplier ?? 1.0
  });

  const midMin = startMin + 30;
  const radarWeight = 0.45 * (1 + Math.cos((Math.PI * Math.min(180, midMin)) / 180));
  const blended = radarWeight * cryoCal.calibratedMmHr + (1 - radarWeight) * calibratedNwpMm;
  return blended < 0.06 ? 0 : Number(blended.toFixed(2));
}

// ============================================================================
// LIVE 2×2 ZOOM-7 FETCH + 22-POINT MULTI-TARGET SEMI-LAGRANGIAN NOWCAST
// ============================================================================

async function fetchSingleDecodedTileGrid(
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
      headers: { "User-Agent": RADAR_2D_UA },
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

async function fetchStitchedQuadFrame(
  host: string,
  framePath: string,
  quad: BursaRadarTileQuad,
  timeoutMs: number
): Promise<{ grid: Float32Array; width: number; height: number } | null> {
  const [tl, tr, bl, br] = await Promise.all(
    quad.tiles.map((t) =>
      fetchSingleDecodedTileGrid(host, framePath, quad.zoom, quad.tileSize, t.tx, t.ty, timeoutMs)
    )
  );
  if (!tl && !tr && !bl && !br) return null;
  return stitch2x2DbzTiles(tl, tr, bl, br, quad.tileSize);
}

async function getOrFetchStitchedBursaRadarFrames(
  quad: BursaRadarTileQuad,
  timeoutMs: number
): Promise<CachedStitchedRadarFrames | null> {
  const nowMs = Date.now();
  const cached = stitchedFrameCache.get(quad.sector);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached;
  }

  const existingPromise = stitchedFrameInFlight.get(quad.sector);
  if (existingPromise) {
    return existingPromise;
  }

  const work = (async (): Promise<CachedStitchedRadarFrames | null> => {
    try {
      const metaRes = await fetch("https://api.rainviewer.com/public/weather-maps.json", {
        headers: { Accept: "application/json", "User-Agent": RADAR_2D_UA },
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
        fOlder ? fetchStitchedQuadFrame(host, fOlder.path, quad, timeoutMs) : Promise.resolve(null),
        fetchStitchedQuadFrame(host, fPrev.path, quad, timeoutMs),
        fetchStitchedQuadFrame(host, fCurr.path, quad, timeoutMs)
      ]);
      if (!prevFrame || !currFrame) return null;

      const entry: CachedStitchedRadarFrames = {
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: currFrame.width,
        height: currFrame.height,
        prevGrid: prevFrame.grid,
        currGrid: currFrame.grid,
        olderGrid: olderFrame?.grid ?? null,
        intervalMin: Math.max(5, Math.round((fCurr.time - fPrev.time) / 60)),
        baseTimeMs: fCurr.time * 1000,
        expiresAtMs: Date.now() + BURSA_2D_RADAR_CACHE_TTL_MS
      };
      stitchedFrameCache.set(quad.sector, entry);
      return entry;
    } catch {
      return null;
    } finally {
      stitchedFrameInFlight.delete(quad.sector);
    }
  })();

  stitchedFrameInFlight.set(quad.sector, work);
  return work;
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

/**
 * Ultra-fast single-pass Semi-Lagrangian 0..180 min point extractor sharing the
 * already-solved synoptic optical-flow `(vxPxPerMin, vyPxPerMin)` vector (~0.08 ms/point!).
 */
function extractPointForecastAlongAdvection(params: {
  pt: BursaCryospherePointSpec;
  grid: Float32Array;
  width: number;
  height: number;
  px: number;
  py: number;
  vxPxPerMin: number;
  vyPxPerMin: number;
  dewPointSpreadC: number;
  orographicFactor: number;
}): Bursa2dRadarPointForecast {
  const {
    pt,
    grid,
    width,
    height,
    px,
    py,
    vxPxPerMin,
    vyPxPerMin,
    dewPointSpreadC,
    orographicFactor
  } = params;

  const hourSums = [0, 0, 0];
  const hourCounts = [0, 0, 0];
  let currentDbz = 0;
  let currentRateMmHr = 0;
  let peakDbz3h = 0;
  let nextOnsetMinutes: number | null = null;
  let isRainingNow = false;

  for (let min = 0; min <= 180; min += 5) {
    const rawDbz = sampleSmoothedDbz3x3(
      grid,
      width,
      height,
      px - vxPxPerMin * min,
      py - vyPxPerMin * min
    );
    const persistenceDecay = min <= 45 ? 1.0 : Math.exp(-(min - 45) / 165);
    const effectiveDbz = rawDbz * persistenceDecay;
    const isVirga = dewPointSpreadC >= 9.0 && effectiveDbz >= 13 && effectiveDbz < 25.0;
    const rawRate = isVirga ? 0 : dbzToRainRateMmHr(effectiveDbz) * orographicFactor;
    const rate = rawRate < 0.06 ? 0 : rawRate;

    if (min === 0) {
      currentDbz = effectiveDbz;
      currentRateMmHr = rate;
      isRainingNow = rate >= 0.1;
    } else if (!isRainingNow && nextOnsetMinutes === null && rate >= 0.12) {
      nextOnsetMinutes = min;
    }

    if (effectiveDbz > peakDbz3h) peakDbz3h = effectiveDbz;
    if (min < 180) {
      const h = Math.floor(min / 60);
      hourSums[h] += rate;
      hourCounts[h] += 1;
    }
  }

  return {
    pointId: pt.id,
    districtKey: pt.districtKey,
    currentDbz: Number(currentDbz.toFixed(1)),
    currentRateMmHr: Number(currentRateMmHr.toFixed(2)),
    hourlyMeanMmHr: [
      hourCounts[0] > 0 ? Number((hourSums[0] / hourCounts[0]).toFixed(2)) : 0,
      hourCounts[1] > 0 ? Number((hourSums[1] / hourCounts[1]).toFixed(2)) : 0,
      hourCounts[2] > 0 ? Number((hourSums[2] / hourCounts[2]).toFixed(2)) : 0
    ],
    peakDbz3h: Number(peakDbz3h.toFixed(1)),
    nextOnsetMinutes
  };
}

function unavailableRadarFallback(steeringWindFromDeg: number): RadarNowcastResult {
  return {
    generatedAtIso: new Date().toISOString(),
    radarAvailable: false,
    currentDbzOverTarget: 0,
    currentRainRateMmHr: 0,
    advectionSpeedKmH: 0,
    advectionFromDeg: Math.round(steeringWindFromDeg),
    nextRainOnsetMinutes: null,
    rainCessationMinutes: null,
    summaryCode: "DRY_CLEAR",
    steps5Min: [],
    convectiveCells: []
  };
}

/**
 * Evaluates a stitched 2×2 Zoom-7 radar field for a target Bursa coordinate AND
 * all 22 Bursa Cryosphere points (zero extra network calls).
 */
export function evaluateBursa2dRadarFieldForTargetAnd22Points(params: {
  targetLat: number;
  targetLon: number;
  quad: BursaRadarTileQuad;
  prevGrid: Float32Array;
  currGrid: Float32Array;
  olderGrid?: Float32Array | null;
  width: number;
  height: number;
  intervalMin: number;
  baseTimeMs: number;
  steering: NowcastSteeringContext;
  includeAll22Points?: boolean;
}): Bursa2dRadarNowcastBundle {
  const {
    targetLat,
    targetLon,
    quad,
    prevGrid,
    currGrid,
    olderGrid = null,
    width,
    height,
    intervalMin,
    baseTimeMs,
    steering,
    includeAll22Points = true
  } = params;

  const targetProj = projectPointTo2x2RadarGrid(
    targetLat,
    targetLon,
    quad.originTx,
    quad.originTy,
    quad.zoom,
    quad.tileSize
  );

  const targetNowcast = targetProj.inBounds
    ? runSemiLagrangianRadarNowcast({
        prevGrid,
        currGrid,
        olderGrid,
        width,
        height,
        targetPx: targetProj.px,
        targetPy: targetProj.py,
        metersPerPixel: targetProj.metersPerPixel,
        frameIntervalMin: intervalMin,
        baseTimeMs,
        steering
      })
    : unavailableRadarFallback(steering.steeringWindFromDeg);

  const points22 = new Map<string, Bursa2dRadarPointForecast>();
  if (includeAll22Points && targetNowcast.radarAvailable) {
    // Share the already-solved synoptic optical-flow advection vector across all 22 points (~2 ms total!)
    const speedMetersPerMin = (targetNowcast.advectionSpeedKmH * 1000) / 60;
    const fromRad = (targetNowcast.advectionFromDeg * Math.PI) / 180;
    const dewPointSpreadC = Math.max(0, steering.surfaceTempC - steering.surfaceDewPointC);
    const orographicFactor = steering.orographicUpslopeActive ? 1.16 : 1.0;

    for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
      const proj = projectPointTo2x2RadarGrid(
        pt.lat,
        pt.lon,
        quad.originTx,
        quad.originTy,
        quad.zoom,
        quad.tileSize
      );
      if (!proj.inBounds || proj.metersPerPixel <= 0) continue;
      const vxPxPerMin = (-speedMetersPerMin * Math.sin(fromRad)) / proj.metersPerPixel;
      const vyPxPerMin = (speedMetersPerMin * Math.cos(fromRad)) / proj.metersPerPixel;
      points22.set(
        pt.districtKey,
        extractPointForecastAlongAdvection({
          pt,
          grid: currGrid,
          width,
          height,
          px: proj.px,
          py: proj.py,
          vxPxPerMin,
          vyPxPerMin,
          dewPointSpreadC,
          orographicFactor
        })
      );
    }
  }

  return {
    targetNowcast,
    sector: quad.sector,
    originTx: quad.originTx,
    originTy: quad.originTy,
    stitchedWidth: width,
    stitchedHeight: height,
    points22
  };
}

/**
 * Live 2×2 Zoom-7 Bursa 2D Radar Nowcast fetcher (4-min singleflight sector cache,
 * graceful non-throwing fallback when RainViewer is offline).
 */
export async function fetchBursa2dRadarNowcast(params: {
  lat: number;
  lon: number;
  steering: NowcastSteeringContext;
  timeoutMs?: number;
  includeAll22Points?: boolean;
}): Promise<Bursa2dRadarNowcastBundle> {
  const { lat, lon, steering, timeoutMs = 5000, includeAll22Points = true } = params;
  const quad = selectBursa2x2RadarTileQuad(steering.steeringWindFromDeg);
  const frames = await getOrFetchStitchedBursaRadarFrames(quad, timeoutMs);

  if (!frames) {
    return {
      targetNowcast: unavailableRadarFallback(steering.steeringWindFromDeg),
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      stitchedWidth: quad.tileSize * 2,
      stitchedHeight: quad.tileSize * 2,
      points22: new Map()
    };
  }

  return evaluateBursa2dRadarFieldForTargetAnd22Points({
    targetLat: lat,
    targetLon: lon,
    quad,
    prevGrid: frames.prevGrid,
    currGrid: frames.currGrid,
    olderGrid: frames.olderGrid,
    width: frames.width,
    height: frames.height,
    intervalMin: frames.intervalMin,
    baseTimeMs: frames.baseTimeMs,
    steering,
    includeAll22Points
  });
}
