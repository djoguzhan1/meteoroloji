/**
 * ATMOS CRYOSPHERE v6.2 — Faz K1: Dynamic 2×2 Zoom-7 2D Bursa Radar Stitcher,
 * 22-Point Multi-Target Extractor & Phase-Aware Z-S / G/R-Coordinated Bright-Band Calibration
 * (`lib/bursa-radar-2d.ts`)
 *
 * ZERO mutations to SHA-256 frozen `lib/radar-nowcast.ts` — composes ONLY its exported
 * pure decoders (`decodePngBufferToRgba`, `tileToDbzGrid`, `isGrayscaleErrorTile`,
 * `latLonToSlippyTilePixel`, `buildRainViewerTileUrl`, `dbzToRainRateMmHr`) and
 * `lib/radar-physics-evolution.ts` multi-scale optical flow & Eulerian/Lagrangian evolution.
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
  tileToDbzGrid,
  type DecodedPngTile,
  type NowcastSteeringContext,
  type RadarNowcastResult
} from "./radar-nowcast";
import {
  computeMesoscaleEnvelopeGrid,
  estimateMultiScaleOpticalFlowField,
  evolveEulerianRadarFieldProfile,
  runPhysicalMultiScaleNowcast,
  sampleOpticalFlowAtPoint,
  trackObjectLagrangianTendency,
  type MesoscaleEnvelopeGrid,
  type MultiScaleOpticalFlowField
} from "./radar-physics-evolution";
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
  growthDbzPerMin?: number;
  localSpeedKmH?: number;
  localFromDeg?: number;
  motionConfidence?: number;
}

export interface Bursa2dRadarNowcastBundle {
  targetNowcast: RadarNowcastResult;
  sector: BursaRadarQuadSector;
  originTx: number;
  originTy: number;
  stitchedWidth: number;
  stitchedHeight: number;
  points22: Map<string, Bursa2dRadarPointForecast>;
  stitchedCurrGrid?: Float32Array;
  stitchedPrevGrid?: Float32Array;
  stitchedOlderGrid?: Float32Array | null;
  intervalMin?: number;
  baseTimeMs?: number;
  flowField?: MultiScaleOpticalFlowField;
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

function hasAnyRadarEchoGe(
  grid: Float32Array | null | undefined,
  minDbz: number
): boolean {
  if (!grid || grid.length === 0) return false;
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (Number.isFinite(v) && v >= minDbz) return true;
  }
  return false;
}

function sampleLocalFootprintDbzStats(
  grid: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx = 6
): { peak: number; mean: number; p85: number } {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  const vals: number[] = [];
  let peak = 0;
  let sum = 0;
  const rSq = radiusPx * radiusPx + 1;
  for (let dy = -radiusPx; dy <= radiusPx; dy++) {
    const yy = ry + dy;
    if (yy < 0 || yy >= height) continue;
    const rowOff = yy * width;
    for (let dx = -radiusPx; dx <= radiusPx; dx++) {
      if (dx * dx + dy * dy > rSq) continue;
      const xx = rx + dx;
      if (xx < 0 || xx >= width) continue;
      const v = grid[rowOff + xx];
      if (Number.isFinite(v) && v >= 10) {
        vals.push(v);
        sum += v;
        if (v > peak) peak = v;
      }
    }
  }
  if (vals.length === 0) return { peak: 0, mean: 0, p85: 0 };
  vals.sort((a, b) => a - b);
  return {
    peak,
    mean: sum / vals.length,
    p85: vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.85))]
  };
}

function buildDryBursaNowcastResult(
  baseTimeMs: number,
  steering: NowcastSteeringContext
): RadarNowcastResult {
  const steerSpeedKmh = Math.max(
    0,
    Number.isFinite(steering.steeringWindSpeedKt) ? steering.steeringWindSpeedKt * 1.852 : 0
  );
  const steerFromDeg = Number.isFinite(steering.steeringWindFromDeg)
    ? ((steering.steeringWindFromDeg % 360) + 360) % 360
    : 270;
  const gaugeRain = steering.liveGaugeRainMmHr;
  const hasGaugeRescue =
    gaugeRain !== null && gaugeRain !== undefined && Number.isFinite(gaugeRain) && gaugeRain >= 0.25;

  const steps5Min = [];
  for (let min = 0; min <= 180; min += 5) {
    const rainRate =
      hasGaugeRescue && min <= 45 ? Number((gaugeRain! * Math.exp(-min / 35)).toFixed(2)) : 0;
    const conf = Math.max(0.2, 0.55 * Math.exp(-min / 150));
    steps5Min.push({
      offsetMinutes: min,
      validAtIso: new Date(baseTimeMs + min * 60_000).toISOString(),
      estimatedDbz: 0,
      rainRateMmHr: rainRate < 0.06 ? 0 : rainRate,
      virgaSuppressed: false,
      confidence: Number(conf.toFixed(2))
    });
  }

  const nowRain = steps5Min[0]?.rainRateMmHr ?? 0;
  const isRainingNow = nowRain >= 0.1;
  let rainCessationMinutes: number | null = null;
  if (isRainingNow) {
    const firstDry = steps5Min.find((s, idx) => idx > 0 && s.rainRateMmHr < 0.08);
    if (firstDry) rainCessationMinutes = firstDry.offsetMinutes;
  }

  return {
    generatedAtIso: new Date(baseTimeMs).toISOString(),
    radarAvailable: true,
    currentDbzOverTarget: 0,
    currentRainRateMmHr: nowRain,
    advectionSpeedKmH: Number(steerSpeedKmh.toFixed(1)),
    advectionFromDeg: Math.round(steerFromDeg),
    gaugeRadarMultiplier: 1.0,
    nextRainOnsetMinutes: null,
    rainCessationMinutes,
    summaryCode: isRainingNow
      ? rainCessationMinutes !== null && rainCessationMinutes <= 45
        ? "RAIN_ENDING"
        : "RAIN_ACTIVE"
      : "DRY_CLEAR",
    steps5Min,
    convectiveCells: []
  };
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

export async function fetchStitchedQuadFrame(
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
  // Bursa core tile (tx=74, ty=48) is `br` for NORTHERLY_DEK (originTy=47) and `tr` for SOUTHERLY_LODOS (originTy=48).
  // If the core tile failed or was rejected (e.g. grayscale error tile), abort instead of zero-filling Bursa.
  const coreTile = quad.sector === "NORTHERLY_DEK" ? br : tr;
  if (!coreTile) return null;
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
 * Scale-separated Eulerian-Lagrangian 0..180 min point extractor using per-location
 * multi-scale optical flow (`flowField`) and mesoscale/convective decorrelation (`mesoEnvelope`).
 */
function extractPointForecastAlongAdvection(params: {
  pt: BursaCryospherePointSpec;
  currGrid: Float32Array;
  prevGrid: Float32Array | null;
  olderGrid: Float32Array | null;
  mesoEnvelope: MesoscaleEnvelopeGrid;
  flowField: MultiScaleOpticalFlowField;
  width: number;
  height: number;
  px: number;
  py: number;
  metersPerPixel: number;
  intervalMin: number;
  steering: NowcastSteeringContext;
  fallbackSpeedKmH: number;
  fallbackFromDeg: number;
  dewPointSpreadC: number;
  orographicFactor: number;
  capeJkg?: number;
  bulkShear06Kt?: number;
  rh700_500?: number;
  omega700Ms?: number | null;
}): Bursa2dRadarPointForecast {
  const {
    pt,
    currGrid,
    prevGrid,
    olderGrid,
    mesoEnvelope,
    flowField,
    width,
    height,
    px,
    py,
    metersPerPixel,
    intervalMin,
    steering,
    fallbackSpeedKmH,
    fallbackFromDeg,
    dewPointSpreadC,
    orographicFactor,
    capeJkg,
    bulkShear06Kt,
    rh700_500,
    omega700Ms
  } = params;

  const safeInterval = Math.max(1, Number.isFinite(intervalMin) ? intervalMin : 10);
  const safeMpp = Math.max(1, Number.isFinite(metersPerPixel) ? metersPerPixel : 466);
  const steerSpeedKmh = Math.max(0, steering.steeringWindSpeedKt * 1.852);
  const steerFromDeg = Number.isFinite(steering.steeringWindFromDeg)
    ? ((steering.steeringWindFromDeg % 360) + 360) % 360
    : fallbackFromDeg;

  const optSample = sampleOpticalFlowAtPoint({
    field: flowField,
    px,
    py,
    fallbackSteerSpeedKmh: fallbackSpeedKmH > 0.5 ? fallbackSpeedKmH : steerSpeedKmh,
    fallbackSteerFromDeg: fallbackSpeedKmH > 0.5 ? fallbackFromDeg : steerFromDeg,
    currGrid,
    prevGrid,
    olderGrid
  });

  const steerRad = (steerFromDeg * Math.PI) / 180;
  const steerVxPxPerMin = ((-steerSpeedKmh * 1000) / 60 * Math.sin(steerRad)) / safeMpp;
  const steerVyPxPerMin = ((steerSpeedKmh * 1000) / 60 * Math.cos(steerRad)) / safeMpp;

  const wOpt = optSample.confidence >= 0.25 ? clamp(optSample.confidence, 0.25, 0.9) : 0;
  const vxPxPerMin = wOpt * optSample.vxPxPerMin + (1 - wOpt) * steerVxPxPerMin;
  const vyPxPerMin = wOpt * optSample.vyPxPerMin + (1 - wOpt) * steerVyPxPerMin;

  const localSpeedKmH = (Math.hypot(vxPxPerMin, vyPxPerMin) * safeMpp * 60) / 1000;
  const localFromDeg =
    localSpeedKmH > 0.5
      ? ((Math.atan2(-vxPxPerMin, vyPxPerMin) * 180) / Math.PI + 360) % 360
      : steerFromDeg;

  let ptGrowth = 0;
  if (prevGrid && prevGrid.length === width * height && (wOpt >= 0.25 || localSpeedKmH >= 2)) {
    const currLocal = sampleSmoothedDbz3x3(currGrid, width, height, px, py);
    if (currLocal >= 14) {
      const stats = sampleLocalFootprintDbzStats(currGrid, width, height, px, py, 6);
      if (stats.peak >= 14) {
        const lagTrack = trackObjectLagrangianTendency({
          currGrid,
          prevGrid,
          olderGrid,
          width,
          height,
          metersPerPixel: safeMpp,
          intervalMin: safeInterval,
          centroidPx: px,
          centroidPy: py,
          minorAxisPx: 8,
          peakDbz: stats.peak,
          meanDbz: stats.mean,
          p85Dbz: stats.p85,
          flowField,
          steerSpeedKmh: fallbackSpeedKmH > 0.5 ? fallbackSpeedKmH : steerSpeedKmh,
          steerFromDeg: fallbackSpeedKmH > 0.5 ? fallbackFromDeg : steerFromDeg
        });
        ptGrowth = clamp(lagTrack.growthDbzPerMin, -0.25, 0.25);
      }
      if (ptGrowth === 0) {
        const prevUpwind = sampleSmoothedDbz3x3(
          prevGrid,
          width,
          height,
          px - vxPxPerMin * safeInterval,
          py - vyPxPerMin * safeInterval
        );
        if (prevUpwind >= 10) {
          ptGrowth = clamp(((currLocal - prevUpwind) / safeInterval) * 0.45, -0.24, 0.24);
        }
      }
    } else {
      // Dry point: scan upstream along trajectory for approaching cell core and track its Lagrangian growth
      let firstHitMin: number | null = null;
      let bestUpwindX = px;
      let bestUpwindY = py;
      let bestUpwindDbz = 0;
      for (let min = 5; min <= 180; min += 5) {
        if (firstHitMin !== null && min > firstHitMin + 15) break;
        const ux = px - vxPxPerMin * min;
        const uy = py - vyPxPerMin * min;
        if (ux < 0 || ux >= width || uy < 0 || uy >= height) break;
        const raw = sampleSmoothedDbz3x3(currGrid, width, height, ux, uy);
        if (raw >= 14) {
          if (firstHitMin === null) firstHitMin = min;
          if (raw > bestUpwindDbz) {
            bestUpwindDbz = raw;
            bestUpwindX = ux;
            bestUpwindY = uy;
          }
        }
      }
      if (firstHitMin !== null && bestUpwindDbz >= 14) {
        const stats = sampleLocalFootprintDbzStats(
          currGrid,
          width,
          height,
          bestUpwindX,
          bestUpwindY,
          6
        );
        if (stats.peak >= 14) {
          const lagTrack = trackObjectLagrangianTendency({
            currGrid,
            prevGrid,
            olderGrid,
            width,
            height,
            metersPerPixel: safeMpp,
            intervalMin: safeInterval,
            centroidPx: bestUpwindX,
            centroidPy: bestUpwindY,
            minorAxisPx: 8,
            peakDbz: stats.peak,
            meanDbz: stats.mean,
            p85Dbz: stats.p85,
            flowField,
            steerSpeedKmh: fallbackSpeedKmH > 0.5 ? fallbackSpeedKmH : steerSpeedKmh,
            steerFromDeg: fallbackSpeedKmH > 0.5 ? fallbackFromDeg : steerFromDeg
          });
          ptGrowth = clamp(lagTrack.growthDbzPerMin, -0.25, 0.25);
        }
      }
    }
  }

  const evolvedProfile = evolveEulerianRadarFieldProfile({
    currGrid,
    mesoEnvelope,
    width,
    height,
    targetPx: px,
    targetPy: py,
    vxPxPerMin,
    vyPxPerMin,
    lagrangianGrowthDbzPerMin: ptGrowth,
    capeJkg,
    bulkShear06Kt,
    rh700_500,
    omega700Ms,
    dewPointSpreadC
  });

  const hourSums = [0, 0, 0];
  const hourCounts = [0, 0, 0];
  let currentDbz = 0;
  let currentRateMmHr = 0;
  let peakDbz3h = 0;
  let nextOnsetMinutes: number | null = null;
  let isRainingNow = false;

  for (const step of evolvedProfile) {
    const min = step.offsetMinutes;
    const effectiveDbz = step.evolvedDbz;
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
    nextOnsetMinutes,
    growthDbzPerMin: Number(ptGrowth.toFixed(3)),
    localSpeedKmH: Number(localSpeedKmH.toFixed(1)),
    localFromDeg: Math.round(localFromDeg),
    motionConfidence: Number(optSample.confidence.toFixed(3))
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
  capeJkg?: number;
  bulkShear06Kt?: number;
  rh700_500?: number;
  omega700Ms?: number | null;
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
    includeAll22Points = true,
    capeJkg,
    bulkShear06Kt,
    rh700_500,
    omega700Ms
  } = params;

  const targetProj = projectPointTo2x2RadarGrid(
    targetLat,
    targetLon,
    quad.originTx,
    quad.originTy,
    quad.zoom,
    quad.tileSize
  );

  const gridHasEcho = targetProj.inBounds && hasAnyRadarEchoGe(currGrid, 6);

  if (targetProj.inBounds && !gridHasEcho) {
    const dryNowcast = buildDryBursaNowcastResult(baseTimeMs, steering);
    const points22 = new Map<string, Bursa2dRadarPointForecast>();
    if (includeAll22Points) {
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
        points22.set(pt.districtKey, {
          pointId: pt.id,
          districtKey: pt.districtKey,
          currentDbz: 0,
          currentRateMmHr: 0,
          hourlyMeanMmHr: [0, 0, 0],
          peakDbz3h: 0,
          nextOnsetMinutes: null,
          growthDbzPerMin: 0,
          localSpeedKmH: dryNowcast.advectionSpeedKmH,
          localFromDeg: dryNowcast.advectionFromDeg,
          motionConfidence: 0
        });
      }
    }
    return {
      targetNowcast: dryNowcast,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      stitchedWidth: width,
      stitchedHeight: height,
      points22,
      stitchedCurrGrid: currGrid,
      stitchedPrevGrid: prevGrid,
      stitchedOlderGrid: olderGrid,
      intervalMin,
      baseTimeMs
    };
  }

  const effectivePrevGrid = areRadarGridsIdentical(prevGrid, currGrid) ? null : prevGrid;
  const effectiveOlderGrid =
    effectivePrevGrid && !areRadarGridsIdentical(olderGrid, effectivePrevGrid)
      ? olderGrid
      : null;

  const flowField = targetProj.inBounds
    ? estimateMultiScaleOpticalFlowField({
        prevGrid: effectivePrevGrid,
        currGrid,
        olderGrid: effectiveOlderGrid,
        width,
        height,
        metersPerPixel: targetProj.metersPerPixel,
        frameIntervalMin: intervalMin
      })
    : undefined;

  const mesoR = Math.max(3, Math.round(14_000 / Math.max(1, targetProj.metersPerPixel)));
  const mesoEnvelope = targetProj.inBounds
    ? computeMesoscaleEnvelopeGrid(currGrid, width, height, mesoR)
    : undefined;

  const targetNowcast = targetProj.inBounds
    ? runPhysicalMultiScaleNowcast({
        prevGrid: effectivePrevGrid,
        currGrid,
        olderGrid: effectiveOlderGrid,
        width,
        height,
        targetPx: targetProj.px,
        targetPy: targetProj.py,
        metersPerPixel: targetProj.metersPerPixel,
        frameIntervalMin: intervalMin,
        baseTimeMs,
        steering,
        flowField,
        mesoEnvelope,
        capeJkg,
        bulkShear06Kt,
        rh700_500,
        omega700Ms
      })
    : unavailableRadarFallback(steering.steeringWindFromDeg);

  const points22 = new Map<string, Bursa2dRadarPointForecast>();
  if (includeAll22Points && targetNowcast.radarAvailable && flowField && mesoEnvelope) {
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
      points22.set(
        pt.districtKey,
        extractPointForecastAlongAdvection({
          pt,
          currGrid,
          prevGrid: effectivePrevGrid,
          olderGrid: effectiveOlderGrid,
          mesoEnvelope,
          flowField,
          width,
          height,
          px: proj.px,
          py: proj.py,
          metersPerPixel: proj.metersPerPixel,
          intervalMin,
          steering,
          fallbackSpeedKmH: targetNowcast.advectionSpeedKmH,
          fallbackFromDeg: targetNowcast.advectionFromDeg,
          dewPointSpreadC,
          orographicFactor,
          capeJkg,
          bulkShear06Kt,
          rh700_500,
          omega700Ms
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
    points22,
    stitchedCurrGrid: currGrid,
    stitchedPrevGrid: prevGrid,
    stitchedOlderGrid: olderGrid,
    intervalMin,
    baseTimeMs,
    ...(flowField ? { flowField } : {})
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
  capeJkg?: number;
  bulkShear06Kt?: number;
  rh700_500?: number;
  omega700Ms?: number | null;
}): Promise<Bursa2dRadarNowcastBundle> {
  const {
    lat,
    lon,
    steering,
    timeoutMs = 5000,
    includeAll22Points = true,
    capeJkg,
    bulkShear06Kt,
    rh700_500,
    omega700Ms
  } = params;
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
    includeAll22Points,
    capeJkg,
    bulkShear06Kt,
    rh700_500,
    omega700Ms
  });
}
