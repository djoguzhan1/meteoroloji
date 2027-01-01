/**
 * ATMOS v5 — Multi-Brain Radar System Decomposition, Initiation-to-Dissipation Lifecycle
 * & Modeller (/lab) Hourly Layer Coupling Physics Engine
 * File: lib/radar-multi-brain.ts
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports, ZERO server store/fetch imports.
 * Composes `evaluateBursaBrain7Phenomena` (`lib/bursa-brain-engine.ts`),
 * `analyzeConvectiveProfile`, `computeBulkWindShearKt`, `computeEnvironmentalLapseRateCPerM`,
 * `wetBulbStullC` (`lib/thermo-cape.ts`), and `dbzToRainRateMmHr` (`lib/radar-palette.ts`).
 */

import {
  evaluateBursaBrain7Phenomena,
  type BursaBrainLocationFeatures
} from "./bursa-brain-engine";
import { computeBursaDualSeaFetchKm } from "./bursa-cryosphere-physics";
import {
  BURSA_CRYOSPHERE_22_POINTS,
  type BursaCryospherePointSpec
} from "./bursa-cryosphere-tomography";
import type { Bursa22ThermoBaselineEntry } from "./bursa-radar-adaptive";
import {
  computePhysicalEvolutionRates,
  estimateMultiScaleOpticalFlowField,
  interpolateCoupledLayerAtTime,
  trackObjectLagrangianTendency,
  type MultiScaleOpticalFlowField
} from "./radar-physics-evolution";
import { dbzToRainRateMmHr } from "./radar-palette";
import {
  analyzeConvectiveProfile,
  dewPointMagnus,
  relativeHumidityFromDewPoint,
  wetBulbStullC,
  type CapeAnalysisResult
} from "./thermo-cape";
import type {
  BrainVoteSummary,
  BursaRadarWarningSymbol,
  CoupledAtmosphericLayerSnapshot,
  CoupledLayerLevelRow,
  DissipationReasonCode,
  HourlyPoint,
  LifecycleWaypoint,
  MassInitiationHotspot,
  MassLifecycleStage,
  PrecipPhase,
  RadarExtractedMass,
  RadarSystemIntelligencePayload,
  RadarSystemRegime,
  SoundingLevel
} from "./weather-types";

const EARTH_RADIUS_KM = 6371.0;
const EARTH_DEG_LAT_KM = 111.195;
const KT_TO_KMH = 1.852;
const DOMAIN_EXIT_RADIUS_KM = 240;

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const NEIGHBOR_DY = [-1, -1, -1, 0, 0, 1, 1, 1] as const;

export interface SpatialTerrainCandidateInput {
  id: string;
  nameTr: string;
  lat: number;
  lon: number;
  elevationM: number;
  provinceCode?: string;
  kind?: string;
}

export interface RadarGridDecomposeInput {
  currGrid: Float32Array;
  prevGrid?: Float32Array | null;
  olderGrid?: Float32Array | null;
  width: number;
  height: number;
  originTx: number;
  originTy: number;
  zoom?: number;
  tileSize?: number;
  intervalMin?: number;
  opticalAdvectionSpeedKmH?: number;
  opticalAdvectionFromDeg?: number;
  minDbzThreshold?: number;
  minClusterPixels?: number;
  maxObjects?: number;
  flowField?: MultiScaleOpticalFlowField | null;
}

export interface DecomposedRadarObject {
  id: string;
  pixelCount: number;
  areaKm2: number;
  centroidPx: number;
  centroidPy: number;
  centroidLat: number;
  centroidLon: number;
  majorAxisKm: number;
  minorAxisKm: number;
  aspectRatio: number;
  orientationDeg: number;
  meanDbz: number;
  peakDbz: number;
  coreFractionGe35: number;
  gradientSharpnessDbzPerKm: number;
  growthDbzPerMin: number;
  echotopProxyKm: number;
  rankScore: number;
  localSpeedKmH?: number;
  localFromDeg?: number;
  motionConfidence?: number;
}

export interface MicrogridSpatialNodeInput {
  id: string;
  lat: number;
  lon: number;
  elevationM: number;
  temp2mC: number[];
  dewPoint2mC: number[];
  precipMmHr: number[];
  windSpeedKmh: number[];
  windDirDeg: number[];
}

export interface MultiBrainHourlyInput {
  time: string;
  hourLabel?: string;
  temperature: number;
  humidity: number;
  dewPoint?: number;
  wetBulbC?: number;
  pressure: number;
  windSpeed: number;
  windGusts?: number;
  windDirection: number;
  precipitation?: number;
  snowfallCmHr?: number;
  cape?: number | null;
  cin?: number | null;
  liftedIndex?: number | null;
  freezingLevelM?: number | null;
  snowLineElevationM?: number | null;
  solarElevationDeg?: number;
  verticalVelocity700Ms?: number | null;
  temp850hPa?: number | null;
}

export interface MultiBrainWaterBodyContext {
  seaOrLakeTempC?: number | null;
  marmaraSstC?: number | null;
  westBlackSeaSstC?: number | null;
  dekActive?: boolean;
  labelTr?: string | null;
}

export interface MultiBrainEvaluationInput {
  generatedAtIso?: string;
  provinceCode: string;
  targetLat: number;
  targetLon: number;
  targetElevationM?: number;
  targetNameTr?: string;
  radarBacked: boolean;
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
  thermoBaseline22?: Readonly<Record<string, Bursa22ThermoBaselineEntry>> | null;
  microgridNodes?: ReadonlyArray<MicrogridSpatialNodeInput> | null;
  precomputedCoupledLayers?: ReadonlyArray<CoupledAtmosphericLayerSnapshot> | null;
  maxForecastHours?: number;
  flowField?: MultiScaleOpticalFlowField | null;
  spatialTerrainCandidates?: ReadonlyArray<SpatialTerrainCandidateInput> | null;
}

export interface RegimeClassificationContext {
  extractedMasses: ReadonlyArray<DecomposedRadarObject>;
  sounding0?: ReadonlyArray<SoundingLevel> | null;
  surfacePressureHpa: number;
  temp2mC: number;
  dewPointC: number;
  wetBulbC: number;
  capeJkg: number;
  bulkShear06Kt: number;
  pressureDelta3hHpa: number;
  elevationM: number;
  steeringSpeedKmh: number;
  upslopeVerticalMs: number;
  marmaraSstC: number | null;
  seaOrLakeTempC: number | null;
  dekActive: boolean;
}

export interface FiveBrainsPointEvaluation {
  triggerScore: number;
  neuralScorePct: number;
  thermoScorePct: number;
  kinematicScorePct: number;
  orographicScorePct: number;
  lifecycleScorePct: number;
  steeringSpeedKmh: number;
  steeringFromDeg: number;
  steeringToDeg: number;
  uKmh: number;
  vKmh: number;
  oroDbzPerMin: number;
  pureOroDbzPerMin: number;
  coastalDbzPerMin: number;
  rainShadowActive: boolean;
  coastalConvergenceBoost: number;
  shearTearingPenalty: number;
  shearSupportBonus: number;
  rh700_500: number;
  rh850Eff: number;
  blSat: number;
  omegaLift: number;
  dominantPhenomenon: BursaRadarWarningSymbol["phenomenon"] | null;
  driversTr: string[];
  brainVotes: BrainVoteSummary[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function normDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

function angularDiffDeg(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

function offsetLatLonKm(
  lat: number,
  lon: number,
  bearingToDeg: number,
  distKm: number
): { lat: number; lon: number } {
  const rad = (normDeg(bearingToDeg) * Math.PI) / 180;
  const dLat = (Math.cos(rad) * distKm) / EARTH_DEG_LAT_KM;
  const cosLat = Math.max(0.25, Math.cos((lat * Math.PI) / 180));
  const dLon = (Math.sin(rad) * distKm) / (EARTH_DEG_LAT_KM * cosLat);
  const nextLat = clamp(lat + dLat, -89.5, 89.5);
  const nextLon = ((((lon + dLon + 180) % 360) + 360) % 360) - 180;
  return { lat: nextLat, lon: nextLon };
}

function addMinutesToIso(isoStr: string, addMinutes: number): string {
  const safeMin = Math.round(addMinutes);
  const hasExplicitTz = /(?:Z|[+-]\d{2}:\d{2})$/i.test(isoStr);
  if (hasExplicitTz) {
    const baseMs = Date.parse(isoStr);
    if (Number.isFinite(baseMs)) {
      return new Date(baseMs + safeMin * 60_000).toISOString();
    }
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(isoStr);
  if (m) {
    const utcFakeMs = Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5])
    );
    const shifted = new Date(utcFakeMs + safeMin * 60_000);
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(shifted.getUTCDate()).padStart(2, "0");
    const hh = String(shifted.getUTCHours()).padStart(2, "0");
    const mi = String(shifted.getUTCMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
  }
  return isoStr;
}

export function slippyPixelToLatLon(
  px: number,
  py: number,
  originTx: number,
  originTy: number,
  zoom = 7,
  tileSize = 512
): { lat: number; lon: number; metersPerPixel: number } {
  const n = 2 ** zoom;
  const xTile = originTx + (px + 0.5) / tileSize;
  const yTile = originTy + (py + 0.5) / tileSize;
  const rawLon = (xTile / n) * 360 - 180;
  const wrappedLon = ((((rawLon + 180) % 360) + 360) % 360) - 180;
  const lon = rawLon === 180 ? 180 : wrappedLon;
  const mercY = Math.PI - (2 * Math.PI * yTile) / n;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(mercY));
  const latRad = (lat * Math.PI) / 180;
  const metersPerPixel = ((156543.03392 * (256 / tileSize)) * Math.cos(latRad)) / n;
  return { lat, lon, metersPerPixel };
}

function latLonToSlippyPixel(
  lat: number,
  lon: number,
  originTx: number,
  originTy: number,
  zoom = 7,
  tileSize = 512
): { px: number; py: number } {
  const n = 2 ** zoom;
  const safeLat = clamp(lat, -85, 85);
  const latRad = (safeLat * Math.PI) / 180;
  const xFloat = ((lon + 180) / 360) * n;
  const yFloat =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return {
    px: (xFloat - originTx) * tileSize - 0.5,
    py: (yFloat - originTy) * tileSize - 0.5
  };
}

// ============================================================================
// 1. CONTINUOUS 2D RADAR FIELD DISSECTION (`decomposeRadarGridObjects`)
// ============================================================================

export function decomposeRadarGridObjects(
  input: RadarGridDecomposeInput
): DecomposedRadarObject[] {
  const {
    currGrid,
    prevGrid = null,
    olderGrid = null,
    width,
    height,
    originTx,
    originTy,
    zoom = 7,
    tileSize = 512,
    intervalMin = 10,
    opticalAdvectionSpeedKmH = 0,
    opticalAdvectionFromDeg = 0,
    minDbzThreshold = 18,
    minClusterPixels = 4,
    maxObjects = 6,
    flowField: providedFlowField = null
  } = input;

  const total = width * height;
  if (width <= 0 || height <= 0 || currGrid.length !== total) return [];

  let hasAnyEcho = false;
  for (let i = 0; i < total; i++) {
    const v = currGrid[i];
    if (Number.isFinite(v) && v >= minDbzThreshold) {
      hasAnyEcho = true;
      break;
    }
  }
  if (!hasAnyEcho) return [];

  const visited = new Uint8Array(total);
  const rawClusters: Array<{
    obj: Omit<DecomposedRadarObject, "growthDbzPerMin" | "localSpeedKmH" | "localFromDeg" | "motionConfidence">;
    minorAxisPx: number;
    p85Dbz: number;
    metersPerPixel: number;
  }> = [];

  const safeInterval = Math.max(1, finiteOr(intervalMin, 10));
  const safeOptSpeedKmh = Math.max(0, finiteOr(opticalAdvectionSpeedKmH, 0));

  let compSeq = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const startIdx = rowOff + x;
      const startVal = currGrid[startIdx];
      if (visited[startIdx] || !Number.isFinite(startVal) || startVal < minDbzThreshold) continue;

      const queue: number[] = [startIdx];
      visited[startIdx] = 1;
      let head = 0;

      while (head < queue.length) {
        const curIdx = queue[head++];
        const cx = curIdx % width;
        const cy = (curIdx / width) | 0;

        for (let k = 0; k < 8; k++) {
          const nx = cx + NEIGHBOR_DX[k];
          const ny = cy + NEIGHBOR_DY[k];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const nIdx = ny * width + nx;
          const nVal = currGrid[nIdx];
          if (!visited[nIdx] && Number.isFinite(nVal) && nVal >= minDbzThreshold) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }

      if (queue.length < minClusterPixels) continue;

      let wSum = 0;
      let wxSum = 0;
      let wySum = 0;
      let dbzSum = 0;
      let peakDbz = 0;
      let coreGe35Count = 0;
      const clusterDbzs: number[] = [];

      for (let i = 0; i < queue.length; i++) {
        const idx = queue[i];
        const dbz = currGrid[idx];
        const px = idx % width;
        const py = (idx / width) | 0;
        const w = Math.max(1, dbz - 12);
        wSum += w;
        wxSum += w * px;
        wySum += w * py;
        dbzSum += dbz;
        clusterDbzs.push(dbz);
        if (dbz > peakDbz) peakDbz = dbz;
        if (dbz >= 35) coreGe35Count++;
      }

      clusterDbzs.sort((a, b) => a - b);
      const p85Dbz = clusterDbzs[Math.min(clusterDbzs.length - 1, Math.floor(clusterDbzs.length * 0.85))];

      const centroidPx = wxSum / wSum;
      const centroidPy = wySum / wSum;
      const meanDbz = dbzSum / queue.length;
      const coreFractionGe35 = coreGe35Count / queue.length;

      let cxx = 0;
      let cyy = 0;
      let cxy = 0;
      for (let i = 0; i < queue.length; i++) {
        const idx = queue[i];
        const dbz = currGrid[idx];
        const px = idx % width;
        const py = (idx / width) | 0;
        const w = Math.max(1, dbz - 12);
        const dx = px - centroidPx;
        const dy = py - centroidPy;
        cxx += w * dx * dx;
        cyy += w * dy * dy;
        cxy += w * dx * dy;
      }

      const varX = cxx / wSum + 1 / 12;
      const varY = cyy / wSum + 1 / 12;
      const covXY = cxy / wSum;

      const trace = varX + varY;
      const disc = Math.sqrt((varX - varY) * (varX - varY) + 4 * covXY * covXY);
      const lambda1 = 0.5 * (trace + disc);
      const lambda2 = Math.max(1e-4, 0.5 * (trace - disc));
      const aspectRatio = Math.sqrt(lambda1 / Math.max(lambda2, 1e-4));

      // Principal eigenvector angle in image coords -> compass axis orientation [0..180)
      const thetaMath = 0.5 * Math.atan2(2 * covXY, varX - varY);
      const vx = Math.cos(thetaMath);
      const vy = Math.sin(thetaMath);
      const orientationDeg = Number(
        (((Math.atan2(vx, -vy) * 180) / Math.PI + 360) % 180).toFixed(1)
      );

      const { lat: centroidLat, lon: centroidLon, metersPerPixel } =
        slippyPixelToLatLon(centroidPx, centroidPy, originTx, originTy, zoom, tileSize);
      const kmPerPixel = Math.max(0.05, metersPerPixel / 1000);
      const areaKm2 = queue.length * kmPerPixel * kmPerPixel;
      const majorAxisKm = Math.max(kmPerPixel, 4 * Math.sqrt(lambda1) * kmPerPixel);
      const minorAxisKm = Math.max(kmPerPixel, 4 * Math.sqrt(lambda2) * kmPerPixel);

      // Edge gradient sharpness |∇dBZ| over in-bounds boundary-adjacent pixels (finite values only)
      let gradSum = 0;
      let gradCount = 0;
      for (let i = 0; i < queue.length; i++) {
        const idx = queue[i];
        const centerVal = currGrid[idx];
        const px = idx % width;
        const py = (idx / width) | 0;

        const leftVal = px > 0 ? currGrid[idx - 1] : NaN;
        const rightVal = px + 1 < width ? currGrid[idx + 1] : NaN;
        const upVal = py > 0 ? currGrid[idx - width] : NaN;
        const downVal = py + 1 < height ? currGrid[idx + width] : NaN;

        const hasLeft = Number.isFinite(leftVal);
        const hasRight = Number.isFinite(rightVal);
        const hasUp = Number.isFinite(upVal);
        const hasDown = Number.isFinite(downVal);

        const isBoundary =
          (hasLeft && leftVal < minDbzThreshold) ||
          (hasRight && rightVal < minDbzThreshold) ||
          (hasUp && upVal < minDbzThreshold) ||
          (hasDown && downVal < minDbzThreshold);
        if (!isBoundary) continue;

        let dzDx = 0;
        if (hasLeft && hasRight) {
          dzDx = (rightVal - leftVal) / (2 * kmPerPixel);
        } else if (hasRight) {
          dzDx = (rightVal - centerVal) / kmPerPixel;
        } else if (hasLeft) {
          dzDx = (centerVal - leftVal) / kmPerPixel;
        }

        let dzDy = 0;
        if (hasUp && hasDown) {
          dzDy = (downVal - upVal) / (2 * kmPerPixel);
        } else if (hasDown) {
          dzDy = (downVal - centerVal) / kmPerPixel;
        } else if (hasUp) {
          dzDy = (centerVal - upVal) / kmPerPixel;
        }

        gradSum += Math.hypot(dzDx, dzDy);
        gradCount++;
      }
      const gradientSharpnessDbzPerKm =
        gradCount > 0 ? Number((gradSum / gradCount).toFixed(2)) : 0;

      const echotopProxyKm = Number(
        clamp(3.0 + (peakDbz - 18) * 0.22 + coreFractionGe35 * 2.5, 2.5, 16.5).toFixed(1)
      );
      const rankScore = peakDbz * 1.4 + Math.sqrt(areaKm2) * 0.9;

      compSeq++;
      rawClusters.push({
        minorAxisPx: Math.max(2, 2 * Math.sqrt(lambda2)),
        p85Dbz,
        metersPerPixel,
        obj: {
          id: `mass-${compSeq}`,
          pixelCount: queue.length,
          areaKm2: Number(areaKm2.toFixed(1)),
          centroidPx: Number(centroidPx.toFixed(2)),
          centroidPy: Number(centroidPy.toFixed(2)),
          centroidLat: Number(centroidLat.toFixed(4)),
          centroidLon: Number(centroidLon.toFixed(4)),
          majorAxisKm: Number(majorAxisKm.toFixed(1)),
          minorAxisKm: Number(minorAxisKm.toFixed(1)),
          aspectRatio: Number(aspectRatio.toFixed(2)),
          orientationDeg,
          meanDbz: Number(meanDbz.toFixed(1)),
          peakDbz: Number(peakDbz.toFixed(1)),
          coreFractionGe35: Number(coreFractionGe35.toFixed(3)),
          gradientSharpnessDbzPerKm,
          echotopProxyKm,
          rankScore: Number(rankScore.toFixed(2))
        }
      });
    }
  }

  if (rawClusters.length === 0) return [];

  rawClusters.sort((a, b) => b.obj.rankScore - a.obj.rankScore);
  const topClusters = rawClusters.slice(0, maxObjects);

  const flowField =
    providedFlowField ??
    (prevGrid && prevGrid.length === total
      ? estimateMultiScaleOpticalFlowField({
          prevGrid,
          currGrid,
          olderGrid,
          width,
          height,
          metersPerPixel: topClusters[0].metersPerPixel,
          frameIntervalMin: safeInterval
        })
      : null);

  return topClusters.map((item, idx) => {
    const track = trackObjectLagrangianTendency({
      currGrid,
      prevGrid,
      olderGrid,
      width,
      height,
      metersPerPixel: item.metersPerPixel,
      intervalMin: safeInterval,
      centroidPx: item.obj.centroidPx,
      centroidPy: item.obj.centroidPy,
      minorAxisPx: item.minorAxisPx,
      peakDbz: item.obj.peakDbz,
      meanDbz: item.obj.meanDbz,
      p85Dbz: item.p85Dbz,
      flowField,
      steerSpeedKmh: safeOptSpeedKmh,
      steerFromDeg: opticalAdvectionFromDeg
    });

    return {
      ...item.obj,
      id: `mass-${idx + 1}`,
      growthDbzPerMin: track.growthDbzPerMin,
      localSpeedKmH: track.localSpeedKmH,
      localFromDeg: track.localFromDeg,
      motionConfidence: track.motionConfidence
    };
  });
}

// ============================================================================
// 2. SOUNDING COLUMN & SUBTERRANEAN LEVEL FILTERING HELPERS
// ============================================================================

export function filterAboveGroundSoundingLevels(
  levels: ReadonlyArray<SoundingLevel> | null | undefined,
  surfacePressureHpa: number
): SoundingLevel[] {
  if (!levels || levels.length === 0) return [];
  const safePsfc = clamp(finiteOr(surfacePressureHpa, 1013.25), 400, 1070);
  return [...levels]
    .filter(
      (l) =>
        l &&
        Number.isFinite(l.pressure) &&
        l.pressure > 0 &&
        l.pressure <= safePsfc &&
        Number.isFinite(l.temperature)
    )
    .sort((a, b) => b.pressure - a.pressure);
}

function interpolateSoundingAtPressure(
  aboveGround: ReadonlyArray<SoundingLevel>,
  targetP: number
): SoundingLevel | null {
  if (aboveGround.length === 0) return null;
  if (targetP >= aboveGround[0].pressure) return aboveGround[0];
  const last = aboveGround[aboveGround.length - 1];
  if (targetP <= last.pressure) return last;

  for (let i = 0; i < aboveGround.length - 1; i++) {
    const lo = aboveGround[i];
    const hi = aboveGround[i + 1];
    if (targetP <= lo.pressure && targetP >= hi.pressure) {
      const logSpan = Math.log(lo.pressure) - Math.log(hi.pressure);
      const frac =
        logSpan > 0 ? (Math.log(lo.pressure) - Math.log(targetP)) / logSpan : 0;
      const r1 = (normDeg(lo.windDirection) * Math.PI) / 180;
      const r2 = (normDeg(hi.windDirection) * Math.PI) / 180;
      const u1 = -lo.windSpeedKt * Math.sin(r1);
      const v1 = -lo.windSpeedKt * Math.cos(r1);
      const u2 = -hi.windSpeedKt * Math.sin(r2);
      const v2 = -hi.windSpeedKt * Math.cos(r2);
      const u = u1 + (u2 - u1) * frac;
      const v = v1 + (v2 - v1) * frac;
      const spd = Math.hypot(u, v);
      const dir = spd > 1e-4 ? normDeg((Math.atan2(-u, -v) * 180) / Math.PI) : lo.windDirection;

      const temp = lo.temperature + (hi.temperature - lo.temperature) * frac;
      const dp = lo.dewPoint + (hi.dewPoint - lo.dewPoint) * frac;
      const rh =
        Number.isFinite(lo.humidity) && Number.isFinite(hi.humidity)
          ? lo.humidity + (hi.humidity - lo.humidity) * frac
          : relativeHumidityFromDewPoint(temp, dp);

      return {
        pressure: targetP,
        altitudeM: lo.altitudeM + (hi.altitudeM - lo.altitudeM) * frac,
        temperature: temp,
        dewPoint: dp,
        humidity: clamp(rh, 1, 100),
        windSpeedKt: spd,
        windDirection: dir
      };
    }
  }
  return last;
}

export interface SteeringWindResult {
  uKmh: number;
  vKmh: number;
  speedKmh: number;
  fromDeg: number;
  toDeg: number;
  usedPressuresHpa: number[];
}

/**
 * Computes pressure-weighted steering wind `(u, v)` across `[850, 700, 500 hPa]`
 * strictly skipping subterranean pressure levels (`pressureHpa > surfacePressureHpa`),
 * falling back to the lowest above-ground level when `850 hPa` is underground, and
 * re-normalizing the `[0.35, 0.40, 0.25]` weights across available levels.
 */
export function computeAboveGroundSteeringWind(params: {
  levels: ReadonlyArray<SoundingLevel> | null | undefined;
  surfacePressureHpa: number;
  surfaceWindSpeedKmh?: number;
  surfaceWindDirectionDeg?: number;
}): SteeringWindResult {
  const safePsfc = clamp(finiteOr(params.surfacePressureHpa, 1013.25), 400, 1070);
  const aboveGround = filterAboveGroundSoundingLevels(params.levels, safePsfc);

  if (aboveGround.length === 0) {
    const spd = Math.max(0, finiteOr(params.surfaceWindSpeedKmh, 15));
    const fromDeg = normDeg(finiteOr(params.surfaceWindDirectionDeg, 240));
    const rad = (fromDeg * Math.PI) / 180;
    const uKmh = -spd * Math.sin(rad);
    const vKmh = -spd * Math.cos(rad);
    return {
      uKmh,
      vKmh,
      speedKmh: spd,
      fromDeg: Math.round(fromDeg),
      toDeg: Math.round(normDeg(fromDeg + 180)),
      usedPressuresHpa: []
    };
  }

  const slotDefs: Array<{ targetP: number; weight: number }> = [
    { targetP: 850, weight: 0.35 },
    { targetP: 700, weight: 0.40 },
    { targetP: 500, weight: 0.25 }
  ];

  const entries: Array<{ level: SoundingLevel; weight: number }> = [];
  const usedPressuresHpa: number[] = [];

  for (const slot of slotDefs) {
    if (slot.targetP <= safePsfc) {
      const interp = interpolateSoundingAtPressure(aboveGround, slot.targetP);
      if (interp) {
        entries.push({ level: interp, weight: slot.weight });
        usedPressuresHpa.push(Math.round(interp.pressure));
      }
    } else if (slot.targetP === 850) {
      // 850 hPa is underground -> fall back to lowest above-ground level
      const lowestAbove = aboveGround[0];
      if (lowestAbove) {
        entries.push({ level: lowestAbove, weight: slot.weight });
        usedPressuresHpa.push(Math.round(lowestAbove.pressure));
      }
    }
  }

  if (entries.length === 0) {
    const lowestAbove = aboveGround[0];
    entries.push({ level: lowestAbove, weight: 1.0 });
    usedPressuresHpa.push(Math.round(lowestAbove.pressure));
  }

  let wSum = 0;
  let uSum = 0;
  let vSum = 0;
  for (const { level, weight } of entries) {
    const spdKmh = Math.max(0, finiteOr(level.windSpeedKt, 0)) * KT_TO_KMH;
    const fromRad = (normDeg(level.windDirection) * Math.PI) / 180;
    uSum += weight * (-spdKmh * Math.sin(fromRad));
    vSum += weight * (-spdKmh * Math.cos(fromRad));
    wSum += weight;
  }

  const uKmh = wSum > 0 ? uSum / wSum : 0;
  const vKmh = wSum > 0 ? vSum / wSum : 0;
  const speedKmh = Math.hypot(uKmh, vKmh);
  const toDeg = speedKmh > 0.2 ? normDeg((Math.atan2(uKmh, vKmh) * 180) / Math.PI) : 90;
  const fromDeg = normDeg(toDeg + 180);

  return {
    uKmh,
    vKmh,
    speedKmh: Number(speedKmh.toFixed(1)),
    fromDeg: Math.round(fromDeg),
    toDeg: Math.round(toDeg),
    usedPressuresHpa
  };
}

function computeLayerMoistureSummary(params: {
  levels: ReadonlyArray<SoundingLevel> | null | undefined;
  surfacePressureHpa: number;
  surfaceRhPct: number;
  temp2mC: number;
  dewPointC: number;
}): {
  rh700_500: number;
  rh850Eff: number;
  temp850Eff: number | null;
  temp700Eff: number | null;
  temp500Eff: number | null;
} {
  const safePsfc = clamp(finiteOr(params.surfacePressureHpa, 1013.25), 400, 1070);
  const aboveGround = filterAboveGroundSoundingLevels(params.levels, safePsfc);
  const safeSfcRh = clamp(finiteOr(params.surfaceRhPct, 70), 5, 100);

  if (aboveGround.length === 0) {
    return {
      rh700_500: safeSfcRh,
      rh850Eff: safeSfcRh,
      temp850Eff: null,
      temp700Eff: null,
      temp500Eff: null
    };
  }

  const lvl850 = safePsfc >= 850 ? interpolateSoundingAtPressure(aboveGround, 850) : null;
  const lowestAbove = aboveGround[0];
  const rh850Eff = lvl850
    ? clamp(lvl850.humidity, 1, 100)
    : lowestAbove
      ? clamp(lowestAbove.humidity, 1, 100)
      : safeSfcRh;

  const lvl700 = safePsfc >= 700 ? interpolateSoundingAtPressure(aboveGround, 700) : lowestAbove;
  const lvl500 = interpolateSoundingAtPressure(aboveGround, 500);
  const rh700 = lvl700 ? clamp(lvl700.humidity, 1, 100) : safeSfcRh;
  const rh500 = lvl500 ? clamp(lvl500.humidity, 1, 100) : rh700;
  const rh700_500 = 0.5 * (rh700 + rh500);

  return {
    rh700_500: Number(rh700_500.toFixed(1)),
    rh850Eff: Number(rh850Eff.toFixed(1)),
    temp850Eff: lvl850 ? lvl850.temperature : lowestAbove ? lowestAbove.temperature : null,
    temp700Eff: lvl700 ? lvl700.temperature : null,
    temp500Eff: lvl500 ? lvl500.temperature : null
  };
}

// ============================================================================
// 3. SYSTEM REGIME CLASSIFIER (`classifyRadarSystemRegime`)
// ============================================================================

export function getSystemRegimeLabelTr(regime: RadarSystemRegime): string {
  switch (regime) {
    case "SYNOPTIC_FRONTAL_BAND":
      return "Sinoptik Cephesel Bant";
    case "STRATIFORM_SHIELD":
      return "Stratiform Yayılı Yağış Kalkanı";
    case "CONVECTIVE_CELLULAR":
      return "Hücresel Konvektif Sistem";
    case "SQUALL_LINE_BOW":
      return "Squall Line / Bora Hattı";
    case "CRYOSPHERE_DEK_BAND":
      return "Kriyosfer / Deniz Etkisi (DEK) Bandı";
    case "OROGRAPHIC_SLOPE_CELL":
      return "Orografik Yamaç Konveksiyonu";
    case "MIXED_TRANSITION":
      return "Karma Geçiş Sistemi";
    case "CLEAR_MONITORING":
      return "Açık Sektör · Oluşum Taraması";
  }
}

export function classifyRadarSystemRegime(
  ctx: RegimeClassificationContext
): RadarSystemRegime {
  const {
    extractedMasses,
    sounding0,
    surfacePressureHpa,
    wetBulbC,
    capeJkg,
    bulkShear06Kt,
    pressureDelta3hHpa,
    elevationM,
    steeringSpeedKmh,
    upslopeVerticalMs,
    marmaraSstC,
    seaOrLakeTempC,
    dekActive
  } = ctx;

  if (extractedMasses.length === 0) {
    return "CLEAR_MONITORING";
  }

  const moisture = computeLayerMoistureSummary({
    levels: sounding0,
    surfacePressureHpa,
    surfaceRhPct: 70,
    temp2mC: ctx.temp2mC,
    dewPointC: ctx.dewPointC
  });
  const temp850 = moisture.temp850Eff;
  const effSst = marmaraSstC ?? seaOrLakeTempC;
  const deltaTSst850 =
    effSst !== null && temp850 !== null ? effSst - temp850 : null;

  let peakDbz = 0;
  let maxAreaKm2 = 0;
  let totalAreaKm2 = 0;
  let maxAspectRatio = 1;
  let maxGradientSharpness = 0;

  for (const m of extractedMasses) {
    if (m.peakDbz > peakDbz) peakDbz = m.peakDbz;
    if (m.areaKm2 > maxAreaKm2) maxAreaKm2 = m.areaKm2;
    totalAreaKm2 += m.areaKm2;
    if (m.aspectRatio > maxAspectRatio) maxAspectRatio = m.aspectRatio;
    if (m.gradientSharpnessDbzPerKm > maxGradientSharpness) {
      maxGradientSharpness = m.gradientSharpnessDbzPerKm;
    }
  }

  const topMass = extractedMasses[0];
  const areaMetricKm2 = Math.max(maxAreaKm2, totalAreaKm2);

  // 1. Cryosphere DEK Band
  if (
    (dekActive ||
      (deltaTSst850 !== null && temp850 !== null && temp850 <= -4 && deltaTSst850 >= 12.5)) &&
    wetBulbC <= 2.5
  ) {
    return "CRYOSPHERE_DEK_BAND";
  }

  // 2. Squall Line / Bow Echo
  if (
    peakDbz >= 44 &&
    maxAspectRatio >= 2.5 &&
    bulkShear06Kt >= 28 &&
    capeJkg >= 300
  ) {
    return "SQUALL_LINE_BOW";
  }

  // 3. Convective Cellular
  if (
    (peakDbz >= 38 && maxGradientSharpness >= 2.4 && topMass.aspectRatio < 2.5) ||
    (capeJkg >= 400 && peakDbz >= 30 && maxAspectRatio < 2.6)
  ) {
    return "CONVECTIVE_CELLULAR";
  }

  // 4. Synoptic Frontal Band
  if (
    maxAspectRatio >= 2.6 &&
    areaMetricKm2 >= 750 &&
    (pressureDelta3hHpa <= -1.0 || bulkShear06Kt >= 22)
  ) {
    return "SYNOPTIC_FRONTAL_BAND";
  }

  // 5. Orographic Slope Cell
  if (upslopeVerticalMs >= 0.08 && steeringSpeedKmh <= 22 && elevationM >= 450) {
    return "OROGRAPHIC_SLOPE_CELL";
  }

  // 6. Stratiform Shield
  if (areaMetricKm2 >= 900 && peakDbz < 38 && capeJkg < 250) {
    return "STRATIFORM_SHIELD";
  }

  // 7. Mixed Transition
  return "MIXED_TRANSITION";
}

// ============================================================================
// 4. COUPLED ATMOSPHERIC LAYER SNAPSHOTS (Psfc -> 300 hPa)
// ============================================================================

export function buildCoupledAtmosphericLayerSnapshots(params: {
  hourly: ReadonlyArray<MultiBrainHourlyInput | HourlyPoint>;
  hourlySoundings: ReadonlyArray<ReadonlyArray<SoundingLevel>>;
  elevationM: number;
  maxHours?: number;
}): CoupledAtmosphericLayerSnapshot[] {
  const { hourly, hourlySoundings, elevationM, maxHours = 4 } = params;
  const count = Math.min(maxHours, hourly.length);
  const snapshots: CoupledAtmosphericLayerSnapshot[] = [];

  for (let h = 0; h < count; h++) {
    const hr = hourly[h];
    const rawLevels = hourlySoundings[h] ?? hourlySoundings[0] ?? [];
    const temp2mC = finiteOr(hr.temperature, 12);
    const rhPct = clamp(finiteOr(hr.humidity, 70), 1, 100);
    const dewPointC =
      typeof hr.dewPoint === "number" && Number.isFinite(hr.dewPoint)
        ? hr.dewPoint
        : Number(dewPointMagnus(temp2mC, rhPct).toFixed(1));
    const wetBulbC =
      typeof hr.wetBulbC === "number" && Number.isFinite(hr.wetBulbC)
        ? hr.wetBulbC
        : Number(wetBulbStullC(temp2mC, rhPct).toFixed(1));
    const surfaceWindKmh = Math.max(0, finiteOr(hr.windSpeed, 10));
    const surfaceWindDir = normDeg(finiteOr(hr.windDirection, 0));
    const rawPressure = clamp(finiteOr(hr.pressure, 1013.25), 500, 1060);

    const capeRes: CapeAnalysisResult = analyzeConvectiveProfile({
      surfaceTempC: temp2mC,
      surfaceHumidity: rhPct,
      surfacePressureHpa: rawPressure,
      elevationM,
      surfaceWindSpeedKmh: surfaceWindKmh,
      surfaceWindDirection: surfaceWindDir,
      levels: [...rawLevels]
    });

    const pSfc = capeRes.surfacePressureHpa;
    const filteredLevels: CoupledLayerLevelRow[] = capeRes.levels
      .filter((lvl) => lvl.pressure <= pSfc && lvl.pressure >= 300)
      .map((lvl) => ({
        pressureHpa: lvl.pressure,
        altitudeM: lvl.altitudeM,
        tempC: lvl.temperature,
        dewPointC: lvl.dewPoint,
        rhPct: lvl.humidity,
        windSpeedKt: lvl.windSpeedKt,
        windDirectionDeg: lvl.windDirection,
        mixingRatioGKg: lvl.mixingRatioGKg,
        equivPotentialTempK: lvl.equivPotentialTempK
      }));

    const timeIso = hr.time;
    const hourLabel =
      hr.hourLabel && hr.hourLabel.trim().length > 0
        ? hr.hourLabel
        : timeIso.slice(11, 16) || `+${h}s`;

    const w700 =
      "verticalVelocity700Ms" in hr &&
      typeof hr.verticalVelocity700Ms === "number" &&
      Number.isFinite(hr.verticalVelocity700Ms)
        ? hr.verticalVelocity700Ms
        : null;

    snapshots.push({
      hourIdx: h,
      timeIso,
      hourLabel,
      surfacePressureHpa: pSfc,
      temp2mC: Number(temp2mC.toFixed(1)),
      wetBulbC: Number(wetBulbC.toFixed(1)),
      dewPointC: Number(dewPointC.toFixed(1)),
      rhPct: Math.round(rhPct),
      windSpeedKmh: Number(surfaceWindKmh.toFixed(1)),
      windDirectionDeg: Math.round(surfaceWindDir),
      precipMmHr: Math.max(0, finiteOr(hr.precipitation, 0)),
      capeJkg:
        typeof hr.cape === "number" && Number.isFinite(hr.cape)
          ? Math.max(Math.round(hr.cape), capeRes.mucape)
          : capeRes.mucape,
      muCapeJkg: capeRes.mucape,
      sbCapeJkg: capeRes.cape,
      mlCapeJkg: capeRes.mlcape,
      cinJkg:
        typeof hr.cin === "number" && Number.isFinite(hr.cin)
          ? Math.min(hr.cin, capeRes.cin)
          : capeRes.cin,
      dcapeJkg: capeRes.dcape,
      srh01M2s2: capeRes.srh01,
      srh03M2s2: capeRes.srh03,
      scp: capeRes.scp,
      stp: capeRes.stp,
      liftedIndex:
        typeof hr.liftedIndex === "number" && Number.isFinite(hr.liftedIndex)
          ? Number(hr.liftedIndex.toFixed(1))
          : capeRes.liftedIndex,
      showalterIndex: capeRes.showalterIndex,
      kIndex: capeRes.kIndex,
      totalTotals: capeRes.totalTotals,
      sweatIndex: capeRes.sweatIndex,
      thickness5001000Dam: capeRes.thickness5001000Dam,
      bulkShear06Kt: capeRes.bulkShear06Kt,
      lapseRate700500CPerKm: capeRes.lapseRate700500,
      freezingLevelM:
        hr.freezingLevelM !== undefined && hr.freezingLevelM !== null
          ? hr.freezingLevelM
          : capeRes.freezingLevelM,
      snowLineM:
        hr.snowLineElevationM !== undefined ? hr.snowLineElevationM : null,
      verticalVelocity700Ms: w700,
      lclHeightM: capeRes.lclHeightM,
      lfcPressureHpa: capeRes.lfcPressureHpa,
      elPressureHpa: capeRes.elPressureHpa,
      levels: filteredLevels
    });
  }

  return snapshots;
}

// ============================================================================
// 5. BRAIN 4 — TOPOGRAPHIC & MESOSCALE FORCING (ISOLATED TR-16 vs GENERAL)
// ============================================================================

interface BursaTerrainSample {
  elevationM: number;
  slopeAlongFlowMPerKm: number;
  upslopeScore: number;
  downslopeScore: number;
  coastalConvergenceBoost: number;
  pureOroDbzPerMin: number;
  coastalDbzPerMin: number;
  marmaraFetchKm: number;
  rainShadowActive: boolean;
  mechanismLabelTr: string;
}

const TR16_RIDGE_ANCHORS: ReadonlyArray<{
  lat: number;
  lon: number;
  elevationM: number;
  sigmaKm: number;
}> = [
  ...BURSA_CRYOSPHERE_22_POINTS.map((p) => ({
    lat: p.lat,
    lon: p.lon,
    elevationM: p.elevationM,
    sigmaKm: p.kind === "summit" ? 13 : p.kind === "pass" ? 11 : 14
  })),
  { lat: 40.125, lon: 29.15, elevationM: 1760, sigmaKm: 12 },
  { lat: 40.355, lon: 29.35, elevationM: 620, sigmaKm: 13 }
];

function isTr16MarmaraSeaPoint(lat: number, lon: number): boolean {
  if (lon < 27.15 || lon > 29.15 || lat < 40.4 || lat > 41.0) {
    return false;
  }
  // Armutlu Peninsula land mask
  if (lat >= 40.44 && lat <= 40.66 && lon >= 28.76 && lon <= 29.42) {
    if (lon < 28.92) {
      const frac = (lon - 28.76) / 0.16;
      const halfLat = 0.03 + 0.07 * frac;
      if (Math.abs(lat - 40.54) <= halfLat) return false;
    } else {
      return false;
    }
  }
  // Kapıdağ Peninsula & Marmara/İmralı Islands
  if (lat >= 40.37 && lat <= 40.53 && lon >= 27.72 && lon <= 28.08) return false;
  if (lat >= 40.47 && lat <= 40.68 && lon >= 27.48 && lon <= 27.78) return false;
  if (lat >= 40.51 && lat <= 40.56 && lon >= 28.5 && lon <= 28.57) return false;

  const southCoastLat =
    lon < 28.08 ? 40.38 : lon < 28.75 ? 40.41 : lon < 29.02 ? 40.39 : 40.41;
  const northCoastLat =
    lon < 28.0 ? 40.97 : lon < 28.95 ? 41.01 : 40.98 - (lon - 28.95) * 0.45;
  return lat >= southCoastLat && lat <= northCoastLat;
}

function sampleTr16TerrainElevationM(lat: number, lon: number): number {
  if (isTr16MarmaraSeaPoint(lat, lon)) {
    return 0;
  }
  let wSum = 0;
  let zSum = 0;
  for (const node of TR16_RIDGE_ANCHORS) {
    const dKm = haversineKm(lat, lon, node.lat, node.lon);
    const w = Math.exp(-(dKm * dKm) / (2 * node.sigmaKm * node.sigmaKm)) + 1e-4;
    wSum += w;
    zSum += w * node.elevationM;
  }
  return wSum > 0 ? zSum / wSum : 120;
}

function evaluateTr16OrographicAndCoastalForcing(params: {
  lat: number;
  lon: number;
  elevationM?: number;
  steeringToDeg: number;
  steeringFromDeg: number;
  steeringSpeedKmh: number;
  blSat: number;
  rh850Eff: number;
  deltaTSst850: number | null;
}): BursaTerrainSample {
  const {
    lat,
    lon,
    elevationM,
    steeringToDeg,
    steeringFromDeg,
    steeringSpeedKmh,
    blSat,
    rh850Eff,
    deltaTSst850
  } = params;

  const dLatDeg = 0.025; // ~2.78 km
  const cosLat = Math.max(0.4, Math.cos((lat * Math.PI) / 180));
  const dLonDeg = dLatDeg / cosLat;

  const sampledElevC = sampleTr16TerrainElevationM(lat, lon);
  const elevC =
    typeof elevationM === "number" && Number.isFinite(elevationM) && elevationM <= 5
      ? elevationM
      : sampledElevC;
  const isFlatSea = elevC <= 5;

  const elevN = sampleTr16TerrainElevationM(lat + dLatDeg, lon);
  const elevS = sampleTr16TerrainElevationM(lat - dLatDeg, lon);
  const elevE = sampleTr16TerrainElevationM(lat, lon + dLonDeg);
  const elevW = sampleTr16TerrainElevationM(lat, lon - dLonDeg);

  const stepKm = 2 * dLatDeg * EARTH_DEG_LAT_KM;
  const dzDx = (elevE - elevW) / stepKm; // m/km Eastward
  const dzDy = (elevN - elevS) / stepKm; // m/km Northward

  const toRad = (normDeg(steeringToDeg) * Math.PI) / 180;
  const ux = Math.sin(toRad);
  const uy = Math.cos(toRad);
  const slopeAlongFlowMPerKm = isFlatSea ? 0 : ux * dzDx + uy * dzDy;

  const upslopeScore = isFlatSea ? 0 : clamp(slopeAlongFlowMPerKm / 34, 0, 1);
  const downslopeScore = isFlatSea ? 0 : clamp(-slopeAlongFlowMPerKm / 28, 0, 1);

  const isLodos = steeringFromDeg >= 150 && steeringFromDeg <= 230 && steeringSpeedKmh >= 24;
  const isPoyraz = steeringFromDeg >= 10 && steeringFromDeg <= 75 && steeringSpeedKmh >= 18;
  const inBursaOvaNorthOfUludag = lat >= 40.17 && lat <= 40.32 && lon >= 28.82 && lon <= 29.30;
  const inEastLeeBasin = lat >= 40.02 && lat <= 40.38 && lon >= 29.35 && lon <= 29.85;

  const extraLodosLeePenalty = !isFlatSea && isLodos && inBursaOvaNorthOfUludag ? 0.35 : 0;
  const extraPoyrazLeePenalty = !isFlatSea && isPoyraz && inEastLeeBasin ? 0.25 : 0;
  const effDownslope = isFlatSea
    ? 0
    : clamp(downslopeScore + extraLodosLeePenalty + extraPoyrazLeePenalty, 0, 1);

  let marmaraFetchKm = 0;
  let coastalConvergenceBoost = 0;
  if (lat >= 39.75 && lat <= 40.65 && lon >= 27.95 && lon <= 29.95) {
    const fetchRes = computeBursaDualSeaFetchKm(lat, lon, steeringFromDeg);
    marmaraFetchKm = fetchRes.marmaraFetchKm;
    const isNearCoast = lat >= 40.28 && lon >= 28.15 && lon <= 29.30;
    if (
      marmaraFetchKm >= 20 &&
      isNearCoast &&
      ((deltaTSst850 !== null && deltaTSst850 >= 11) || blSat >= 0.75 || rh850Eff >= 78)
    ) {
      coastalConvergenceBoost = clamp(
        0.08 + 0.1 * clamp(marmaraFetchKm / 80, 0, 1),
        0,
        0.18
      );
    }
  }

  const rainShadowActive = !isFlatSea && effDownslope >= 0.35 && upslopeScore < 0.2;
  let pureOroDbzPerMin = 0;
  if (!isFlatSea && upslopeScore >= 0.22 && (rh850Eff >= 60 || blSat >= 0.52)) {
    pureOroDbzPerMin += 0.03 + upslopeScore * 0.09;
  }
  if (rainShadowActive) {
    pureOroDbzPerMin -= 0.05 + effDownslope * 0.09;
  }
  const coastalDbzPerMin = coastalConvergenceBoost > 0 ? coastalConvergenceBoost * 0.25 : 0;

  let mechanismLabelTr = isFlatSea
    ? "Açık deniz / kıyı sınır tabakası"
    : "Düz ova / nötr topoğrafya";
  if (!isFlatSea && upslopeScore >= 0.3) {
    mechanismLabelTr =
      elevC >= 900
        ? "Uludağ / yüksek sırt rüzgarüstü yamaç yükselmesi"
        : "Samanlı / etek rüzgarüstü orografik zorlama";
  } else if (rainShadowActive) {
    mechanismLabelTr = isLodos
      ? "Lodos rüzgaraltı fön / yağış gölgesi"
      : "Sırt arkası rüzgaraltı alçalma (yağış gölgesi)";
  } else if (coastalConvergenceBoost > 0.05) {
    mechanismLabelTr = "Kıyı / körfez nem yakınsama kuşağı";
  }

  return {
    elevationM: Math.round(elevC),
    slopeAlongFlowMPerKm: Number(slopeAlongFlowMPerKm.toFixed(1)),
    upslopeScore,
    downslopeScore: effDownslope,
    coastalConvergenceBoost,
    pureOroDbzPerMin: Number(pureOroDbzPerMin.toFixed(4)),
    coastalDbzPerMin: Number(coastalDbzPerMin.toFixed(4)),
    marmaraFetchKm,
    rainShadowActive,
    mechanismLabelTr
  };
}

function evaluateGeneralLocationOrographicForcing(params: {
  elevationM: number;
  verticalVelocity700Ms: number | null;
  blSat: number;
  rh850Eff: number;
  seaOrLakeTempC: number | null;
  temp850C: number | null;
  steeringSpeedKmh: number;
}): {
  oroDbzPerMin: number;
  pureOroDbzPerMin: number;
  coastalDbzPerMin: number;
  coastalConvergenceBoost: number;
  rainShadowActive: boolean;
  mechanismLabelTr: string;
} {
  const {
    elevationM,
    verticalVelocity700Ms,
    blSat,
    rh850Eff,
    seaOrLakeTempC,
    temp850C,
    steeringSpeedKmh
  } = params;

  const w700 = verticalVelocity700Ms ?? 0;
  let pureOroDbzPerMin = 0;
  let coastalDbzPerMin = 0;
  let coastalConvergenceBoost = 0;
  let rainShadowActive = false;
  let mechanismLabelTr =
    elevationM <= 5 ? "Deniz / alçak kıyı sınır tabakası" : "Nötr sınır tabaka topoğrafyası";

  if (elevationM > 5 && elevationM >= 450 && w700 >= 0.05 && (rh850Eff >= 65 || blSat >= 0.6)) {
    const factor = clamp((elevationM - 400) / 1200, 0.2, 1.0);
    pureOroDbzPerMin += clamp(0.03 + factor * 0.07 * clamp(w700 / 0.35, 0.3, 1.0), 0.02, 0.09);
    mechanismLabelTr = "Yüksek rakım yamaç yükselmesi ve zorlanmış tırmanış";
  } else if (elevationM > 5 && elevationM >= 650 && w700 <= -0.08 && steeringSpeedKmh >= 20) {
    pureOroDbzPerMin -= clamp(Math.abs(w700) * 0.35, 0.05, 0.11);
    rainShadowActive = true;
    mechanismLabelTr = "Rüzgaraltı alçalma ve yağış gölgesi";
  }

  const deltaTSst =
    seaOrLakeTempC !== null && temp850C !== null ? seaOrLakeTempC - temp850C : null;
  if (deltaTSst !== null && deltaTSst >= 11) {
    coastalConvergenceBoost = clamp(0.06 + ((deltaTSst - 11) / 8) * 0.12, 0.06, 0.18);
    coastalDbzPerMin = 0.025;
    if (elevationM <= 5 || pureOroDbzPerMin <= 0) {
      mechanismLabelTr = "Deniz/göl yüzeyi termal nem beslemesi";
    }
  } else if (seaOrLakeTempC !== null && blSat >= 0.78) {
    coastalConvergenceBoost = 0.07;
    if (elevationM <= 5 || pureOroDbzPerMin <= 0) {
      mechanismLabelTr = "Kıyı sınır tabaka nem yakınsaması";
    }
  }

  const oroDbzPerMin = Number((pureOroDbzPerMin + coastalDbzPerMin).toFixed(4));

  return {
    oroDbzPerMin,
    pureOroDbzPerMin: Number(pureOroDbzPerMin.toFixed(4)),
    coastalDbzPerMin: Number(coastalDbzPerMin.toFixed(4)),
    coastalConvergenceBoost,
    rainShadowActive,
    mechanismLabelTr
  };
}

// ============================================================================
// 6. THE 5 COUPLED BRAINS EVALUATOR
// ============================================================================

export function evaluateFiveBrainsAtPoint(params: {
  provinceCode: string;
  pointId: string;
  districtKey?: string;
  nameTr: string;
  subBasin?: string;
  lat: number;
  lon: number;
  elevationM: number;
  regime: RadarSystemRegime;
  layer: CoupledAtmosphericLayerSnapshot;
  soundingLevels: ReadonlyArray<SoundingLevel>;
  solarElevationDeg: number;
  radarDbz: number;
  growthDbzPerMin: number;
  radarBacked: boolean;
  opticalSpeedKmh: number;
  opticalFromDeg: number;
  mode: "mass" | "hotspot";
  expectedOnsetMin: number;
  pressureDelta3hHpa?: number;
  marmaraSstC?: number | null;
  westBlackSeaSstC?: number | null;
  seaOrLakeTempC?: number | null;
  dekActive?: boolean;
  thermoBaselineEntry?: Bursa22ThermoBaselineEntry | null;
}): FiveBrainsPointEvaluation {
  const {
    provinceCode,
    pointId,
    districtKey = pointId,
    nameTr,
    subBasin = "CENTRAL_OVA_FOOTHILL",
    lat,
    lon,
    elevationM,
    regime,
    layer,
    soundingLevels,
    radarDbz,
    growthDbzPerMin,
    radarBacked,
    opticalSpeedKmh,
    opticalFromDeg,
    mode,
    expectedOnsetMin,
    pressureDelta3hHpa = 0,
    marmaraSstC = null,
    westBlackSeaSstC = null,
    seaOrLakeTempC = null,
    dekActive = false,
    thermoBaselineEntry = null
  } = params;

  const isTr16 = provinceCode === "TR-16";

  // --- Moisture & Thermodynamic Diagnostics (Brain 2) ---
  const moisture = computeLayerMoistureSummary({
    levels: soundingLevels,
    surfacePressureHpa: layer.surfacePressureHpa,
    surfaceRhPct: layer.rhPct,
    temp2mC: layer.temp2mC,
    dewPointC: layer.dewPointC
  });

  const dewPointSpread = Math.max(0, layer.temp2mC - layer.dewPointC);
  const blSat = clamp(1 - dewPointSpread / 10, 0, 1);
  const omegaLift = clamp((layer.verticalVelocity700Ms ?? 0) / 0.45, -0.5, 1.0);
  const cape = Math.max(0, layer.muCapeJkg ?? layer.capeJkg);
  const cin = Math.min(0, layer.cinJkg);
  const li = layer.liftedIndex;
  const kIndex = layer.kIndex;

  const instab =
    clamp(cape / 1200, 0, 1) * 0.55 +
    clamp((-li + 1) / 7, 0, 1) * 0.25 +
    clamp((kIndex - 15) / 22, 0, 1) * 0.2;
  const cinPenalty = clamp(Math.abs(cin) / 180, 0, 1);

  const effSst = isTr16 ? marmaraSstC : seaOrLakeTempC;
  const deltaTSst850 =
    effSst !== null && moisture.temp850Eff !== null
      ? effSst - moisture.temp850Eff
      : 0;

  // --- Brain 3: Kinematic Shear & Steering (computed first so sea fetch aligns with steeringFromDeg) ---
  const safeLayerWindSpeedKmh = Math.max(0, finiteOr(layer.windSpeedKmh, 12));
  const safeLayerWindDirDeg = normDeg(finiteOr(layer.windDirectionDeg, 240));
  const steer = computeAboveGroundSteeringWind({
    levels: soundingLevels,
    surfacePressureHpa: finiteOr(layer.surfacePressureHpa, 1013.25),
    surfaceWindSpeedKmh: safeLayerWindSpeedKmh,
    surfaceWindDirectionDeg: safeLayerWindDirDeg
  });
  const steerUKmh = finiteOr(steer.uKmh, 0);
  const steerVKmh = finiteOr(steer.vKmh, 0);
  const steerToDeg = normDeg(finiteOr(steer.toDeg, normDeg(safeLayerWindDirDeg + 180)));

  const safeOptSpeed = Number.isFinite(opticalSpeedKmh) ? Math.max(0, opticalSpeedKmh) : 0;
  const safeOptFromDeg = Number.isFinite(opticalFromDeg)
    ? normDeg(opticalFromDeg)
    : normDeg(steerToDeg + 180);
  const optValid =
    Boolean(radarBacked) &&
    Number.isFinite(opticalSpeedKmh) &&
    opticalSpeedKmh > 2 &&
    Number.isFinite(opticalFromDeg);
  let wOpt = 0.0;
  let wSteer = 1.0;
  if (optValid) {
    if (mode === "mass") {
      wOpt = 0.62;
      wSteer = 0.38;
    } else {
      wOpt = 0.30;
      wSteer = 0.70;
    }
  }

  let uKmh = wSteer * steerUKmh;
  let vKmh = wSteer * steerVKmh;
  if (optValid && wOpt > 0) {
    const optFromRad = (safeOptFromDeg * Math.PI) / 180;
    const optUKmh = -safeOptSpeed * Math.sin(optFromRad);
    const optVKmh = -safeOptSpeed * Math.cos(optFromRad);
    if (Number.isFinite(optUKmh) && Number.isFinite(optVKmh)) {
      uKmh += wOpt * optUKmh;
      vKmh += wOpt * optVKmh;
    }
  }
  if (!Number.isFinite(uKmh)) uKmh = steerUKmh;
  if (!Number.isFinite(vKmh)) vKmh = steerVKmh;

  let steeringSpeedKmh = Math.hypot(uKmh, vKmh);
  if (!Number.isFinite(steeringSpeedKmh)) steeringSpeedKmh = 0;
  let steeringToDeg =
    steeringSpeedKmh > 0.2
      ? normDeg((Math.atan2(uKmh, vKmh) * 180) / Math.PI)
      : steerToDeg;

  const safeBulkShear06Kt = Math.max(0, finiteOr(layer.bulkShear06Kt, 0));

  // Convective right-mover propagation offset
  if (
    (regime === "CONVECTIVE_CELLULAR" || regime === "SQUALL_LINE_BOW") &&
    safeBulkShear06Kt >= 22 &&
    cape >= 350 &&
    steeringSpeedKmh > 1
  ) {
    const devDeg = 15 + clamp((safeBulkShear06Kt - 22) / 28, 0, 1) * 10;
    const speedScale = clamp(0.85 + clamp((cape - 350) / 2000, 0, 1) * 0.2, 0.85, 1.05);
    steeringToDeg = normDeg(steeringToDeg + devDeg);
    steeringSpeedKmh = steeringSpeedKmh * speedScale;
    const rad = (steeringToDeg * Math.PI) / 180;
    uKmh = steeringSpeedKmh * Math.sin(rad);
    vKmh = steeringSpeedKmh * Math.cos(rad);
  }
  const steeringFromDeg = normDeg(steeringToDeg + 180);

  let shearSupportBonus = 0;
  let shearTearingPenalty = 0;
  if ((regime === "CONVECTIVE_CELLULAR" || regime === "SQUALL_LINE_BOW") && safeBulkShear06Kt >= 18 && cape >= 350) {
    shearSupportBonus = clamp(0.028 + ((safeBulkShear06Kt - 18) / 30) * 0.022, 0.028, 0.05);
  } else if (
    (regime === "CONVECTIVE_CELLULAR" ||
      regime === "MIXED_TRANSITION" ||
      regime === "OROGRAPHIC_SLOPE_CELL") &&
    safeBulkShear06Kt >= 38 &&
    cape < 220
  ) {
    shearTearingPenalty = clamp(0.08 + ((safeBulkShear06Kt - 38) / 22) * 0.08, 0.08, 0.16);
  }

  let dualSeaFetchKm = 0;
  if (isTr16) {
    dualSeaFetchKm = computeBursaDualSeaFetchKm(
      lat,
      lon,
      steeringFromDeg
    ).effectiveDualSeaFetchKm;
  }

  let triggerScore: number;
  if (regime === "CRYOSPHERE_DEK_BAND" || (dekActive && layer.wetBulbC <= 2.5)) {
    triggerScore =
      0.4 * clamp((deltaTSst850 - 10) / 8, 0, 1) +
      0.35 * (moisture.rh850Eff / 100) +
      0.25 * clamp((isTr16 ? dualSeaFetchKm : 70) / 120, 0, 1);
  } else if (
    regime === "SYNOPTIC_FRONTAL_BAND" ||
    regime === "STRATIFORM_SHIELD"
  ) {
    triggerScore =
      0.35 * blSat +
      0.35 * (moisture.rh700_500 / 100) +
      0.3 * Math.max(0, omegaLift);
  } else {
    triggerScore =
      0.38 * instab +
      0.28 * blSat +
      0.22 * Math.max(0, omegaLift) +
      0.12 * (moisture.rh700_500 / 100) -
      0.3 * cinPenalty;
  }
  triggerScore = clamp(triggerScore, 0, 1);

  // --- Brain 4: Topographic & Mesoscale Forcing ---
  let pureOroDbzPerMin = 0;
  let coastalDbzPerMin = 0;
  let coastalConvergenceBoost = 0;
  let rainShadowActive = false;
  let oroMechanismLabelTr = "";

  if (isTr16) {
    const oro = evaluateTr16OrographicAndCoastalForcing({
      lat,
      lon,
      elevationM,
      steeringToDeg,
      steeringFromDeg,
      steeringSpeedKmh,
      blSat,
      rh850Eff: moisture.rh850Eff,
      deltaTSst850: effSst !== null && moisture.temp850Eff !== null ? deltaTSst850 : null
    });
    pureOroDbzPerMin = oro.pureOroDbzPerMin;
    coastalDbzPerMin = oro.coastalDbzPerMin;
    coastalConvergenceBoost = oro.coastalConvergenceBoost;
    rainShadowActive = oro.rainShadowActive;
    oroMechanismLabelTr = oro.mechanismLabelTr;
  } else {
    const genOro = evaluateGeneralLocationOrographicForcing({
      elevationM,
      verticalVelocity700Ms: layer.verticalVelocity700Ms,
      blSat,
      rh850Eff: moisture.rh850Eff,
      seaOrLakeTempC,
      temp850C: moisture.temp850Eff,
      steeringSpeedKmh
    });
    pureOroDbzPerMin = genOro.pureOroDbzPerMin;
    coastalDbzPerMin = genOro.coastalDbzPerMin;
    coastalConvergenceBoost = genOro.coastalConvergenceBoost;
    rainShadowActive = genOro.rainShadowActive;
    oroMechanismLabelTr = genOro.mechanismLabelTr;
  }
  const oroDbzPerMin = Number((pureOroDbzPerMin + coastalDbzPerMin).toFixed(4));

  const boostedTriggerScore = clamp(
    triggerScore + coastalConvergenceBoost - (rainShadowActive ? 0.14 : 0),
    0,
    1
  );

  // --- Brain 1: Neural Phenomenon Brain (TR-16 vs Non-TR-16) ---
  let neuralScorePct = 0;
  let dominantPhenomenon: BursaRadarWarningSymbol["phenomenon"] | null = null;
  let driversTr: string[] = [];

  if (isTr16) {
    const probeDbz =
      radarDbz >= 15
        ? radarDbz
        : boostedTriggerScore >= 0.48
          ? 24 + boostedTriggerScore * 16
          : 0;
    const probeEta = radarDbz >= 15 ? 0 : Math.max(0, Math.round(expectedOnsetMin));
    const probePrecip = Math.max(
      layer.precipMmHr,
      probeDbz >= 15 ? dbzToRainRateMmHr(probeDbz) : 0
    );
    const baseSnowCmHr =
      layer.wetBulbC <= 1.2 && probePrecip > 0.1 ? Number((probePrecip * 1.05).toFixed(2)) : 0;

    const baseline0 = layer.hourIdx === 0 ? thermoBaselineEntry : null;
    const features: BursaBrainLocationFeatures = {
      pointId,
      districtKey,
      nameTr,
      subBasin: baseline0?.subBasin ?? subBasin,
      lat,
      lon,
      elevationM,
      temp2mC: layer.temp2mC,
      wetBulbC: layer.wetBulbC,
      dewPointC: layer.dewPointC,
      rhPct: layer.rhPct,
      windSpeedKmh: layer.windSpeedKmh,
      windGustKmh: baseline0?.windGustKmh ?? Math.round(layer.windSpeedKmh * 1.35),
      windDirDeg: layer.windDirectionDeg,
      pressureMslHpa: baseline0?.pressureMslHpa ?? layer.surfacePressureHpa,
      pressureDelta3hHpa: baseline0?.pressureDelta3hHpa ?? pressureDelta3hHpa,
      precipMmHr: probePrecip,
      precip3hAccumMm: baseline0?.precip3hAccumMm ?? probePrecip * 1.8,
      precip24hAccumMm: baseline0?.precip24hAccumMm ?? probePrecip * 3.0,
      snowfallCmHr: baseline0?.snowfallCmHr ?? baseSnowCmHr,
      radarDbz: probeDbz,
      radarGrowthDbzPerMin: growthDbzPerMin,
      radarAdvectionSpeedKmh: steeringSpeedKmh,
      radarAdvectionFromDeg: steeringFromDeg,
      capeJkg: cape,
      cinJkg: cin,
      liftedIndex: li,
      kIndex,
      lpiJkg:
        baseline0?.lpiJkg ??
        (cape >= 300 ? Number((cape / 450).toFixed(2)) : 0),
      bulkShear06Kt: layer.bulkShear06Kt,
      temp850C: moisture.temp850Eff,
      temp700C: moisture.temp700Eff,
      temp500C: moisture.temp500Eff,
      verticalVelocity700Ms: layer.verticalVelocity700Ms,
      freezingLevelM: layer.freezingLevelM,
      snowLineM: layer.snowLineM,
      meltingEnergyJkg:
        baseline0?.meltingEnergyJkg ??
        (layer.wetBulbC > 0 ? Math.min(280, Math.round(layer.wetBulbC * 18)) : 0),
      marmaraSstC,
      westBlackSeaSstC,
      dualSeaFetchKm,
      dekActive,
      adaptiveZrMultiplier: 1.0,
      adaptiveConfidence: radarBacked ? 0.72 : 0.56,
      etaMinutes: probeEta
    };

    const evalRes = evaluateBursaBrain7Phenomena(features);
    dominantPhenomenon = evalRes.dominantPhenomenon;
    let bestProb = 0;
    let bestSev = 0;
    for (const key of Object.keys(evalRes.assessments) as Array<
      keyof typeof evalRes.assessments
    >) {
      const a = evalRes.assessments[key];
      if (a.probability > bestProb) bestProb = a.probability;
      if (a.severityScore > bestSev) bestSev = a.severityScore;
    }
    if (dominantPhenomenon) {
      const domAss = evalRes.assessments[dominantPhenomenon];
      neuralScorePct = Math.round(
        clamp(domAss.severityScore * 0.55 + domAss.probability * 45, 25, 99)
      );
      driversTr = domAss.driversTr;
    } else {
      neuralScorePct = Math.round(clamp(bestSev * 0.5 + bestProb * 50, 15, 92));
      driversTr = [
        `Tw ${layer.wetBulbC.toFixed(1)}°C`,
        cape >= 200 ? `CAPE ${Math.round(cape)} J/kg` : `RH850 %${Math.round(moisture.rh850Eff)}`
      ];
    }
  } else {
    // Non-TR-16 deterministic physics hazard score (ZERO Bursa imports or weights)
    const coldHazard =
      layer.wetBulbC <= 1.2 && (radarDbz >= 16 || boostedTriggerScore >= 0.5)
        ? clamp((1.5 - layer.wetBulbC) * 18 + boostedTriggerScore * 45, 25, 92)
        : 0;
    const convHazard = clamp(
      (cape / 1600) * 42 +
        clamp(-li / 7, 0, 1) * 22 +
        (layer.bulkShear06Kt / 45) * 18 +
        clamp((radarDbz - 20) / 35, 0, 1) * 24,
      0,
      98
    );
    const rainHazard = clamp(
      (layer.precipMmHr / 18) * 45 + boostedTriggerScore * 45,
      0,
      92
    );
    neuralScorePct = Math.round(clamp(Math.max(coldHazard, convHazard, rainHazard), 12, 97));
    driversTr = [
      cape >= 250 ? `CAPE ${Math.round(cape)} J/kg` : `BL Doygunluk %${Math.round(blSat * 100)}`,
      `700hPa ω ${(layer.verticalVelocity700Ms ?? 0).toFixed(2)} m/s`,
      `0-6km Shear ${Math.round(layer.bulkShear06Kt)} kt`
    ];
  }

  const thermoScorePct = Math.round(clamp(boostedTriggerScore * 100, 0, 99));
  const kinematicScorePct = Math.round(
    clamp(
      45 +
        (shearSupportBonus > 0 ? 32 : 0) -
        shearTearingPenalty * 220 +
        clamp(steeringSpeedKmh / 65, 0, 1) * 18,
      8,
      98
    )
  );
  const orographicScorePct = Math.round(
    clamp(50 + oroDbzPerMin * 320 + coastalConvergenceBoost * 90, 5, 98)
  );

  // Instantaneous decay/maintenance score (Brain 5 preliminary)
  const entrainPreview =
    (Math.max(0, 65 - moisture.rh700_500) / 100) * 0.18 +
    Math.max(0, dewPointSpread - 6) * 0.025;
  const netRatePreview =
    growthDbzPerMin * 0.6 +
    (boostedTriggerScore - 0.45) * 0.24 +
    oroDbzPerMin +
    shearSupportBonus -
    entrainPreview -
    shearTearingPenalty;
  const lifecycleScorePct = Math.round(clamp(55 + netRatePreview * 240, 8, 98));

  const brainVotes: BrainVoteSummary[] = [
    {
      brain: "neural_phenomenon",
      labelTr: isTr16 ? "Nöral Hadise Beyni (v2.0)" : "Fiziksel Hadise Beyni",
      scorePct: neuralScorePct,
      polarity:
        neuralScorePct >= 62
          ? "amplifying"
          : neuralScorePct <= 35
            ? "suppressing"
            : "neutral",
      summaryTr: driversTr.slice(0, 2).join(" · ") || "Sınıflandırma aktif"
    },
    {
      brain: "thermo_moisture_trigger",
      labelTr: "Termodinamik & Nem Tetikleme",
      scorePct: thermoScorePct,
      polarity:
        thermoScorePct >= 60
          ? "amplifying"
          : thermoScorePct <= 35
            ? "suppressing"
            : "neutral",
      summaryTr: `RH700-500 %${Math.round(moisture.rh700_500)} · BL %${Math.round(blSat * 100)} · ω ${(layer.verticalVelocity700Ms ?? 0).toFixed(2)}`
    },
    {
      brain: "kinematic_shear_steering",
      labelTr: "Shear & Yönlendirme Kinematiği",
      scorePct: kinematicScorePct,
      polarity:
        shearTearingPenalty > 0
          ? "suppressing"
          : shearSupportBonus > 0
            ? "amplifying"
            : "neutral",
      summaryTr: `${Math.round(steeringSpeedKmh)} km/sa → ${Math.round(steeringToDeg)}° · Shear ${Math.round(safeBulkShear06Kt)} kt`
    },
    {
      brain: "orographic_mesoscale",
      labelTr: "Topoğrafya & Mezo-Ölçek",
      scorePct: orographicScorePct,
      polarity:
        oroDbzPerMin >= 0.02
          ? "amplifying"
          : oroDbzPerMin <= -0.03
            ? "suppressing"
            : "neutral",
      summaryTr: oroMechanismLabelTr
    },
    {
      brain: "lifecycle_decay",
      labelTr: "Yaşam Döngüsü & Bozulma",
      scorePct: lifecycleScorePct,
      polarity:
        netRatePreview >= 0.02
          ? "amplifying"
          : netRatePreview <= -0.03
            ? "suppressing"
            : "neutral",
      summaryTr:
        netRatePreview >= 0
          ? "Kütle kendini besleyip koruyor"
          : "Sürüklenme / zayıflama eğilimi baskın"
    }
  ];

  return {
    triggerScore: boostedTriggerScore,
    neuralScorePct,
    thermoScorePct,
    kinematicScorePct,
    orographicScorePct,
    lifecycleScorePct,
    steeringSpeedKmh: Number(steeringSpeedKmh.toFixed(1)),
    steeringFromDeg: Math.round(steeringFromDeg),
    steeringToDeg: Math.round(steeringToDeg),
    uKmh,
    vKmh,
    oroDbzPerMin,
    pureOroDbzPerMin,
    coastalDbzPerMin,
    rainShadowActive,
    coastalConvergenceBoost,
    shearTearingPenalty,
    shearSupportBonus,
    rh700_500: moisture.rh700_500,
    rh850Eff: moisture.rh850Eff,
    blSat,
    omegaLift,
    dominantPhenomenon,
    driversTr,
    brainVotes
  };
}

// ============================================================================
// 7. BRAIN 5 — LIFECYCLE & DISSIPATION ODE INTEGRATOR
// ============================================================================

function extractTemp850FromLayer(
  layer: CoupledAtmosphericLayerSnapshot | null | undefined
): number | null {
  if (!layer || !Array.isArray(layer.levels)) return null;
  const row850 = layer.levels.find((l) => l.pressureHpa === 850);
  return row850 && Number.isFinite(row850.tempC) ? row850.tempC : null;
}

function resolveLayerMeltingEnergyJkg(
  layer: CoupledAtmosphericLayerSnapshot,
  thermoBaselineEntry: Bursa22ThermoBaselineEntry | null | undefined,
  temp850C?: number | null
): number {
  if (
    layer.hourIdx === 0 &&
    thermoBaselineEntry &&
    Number.isFinite(thermoBaselineEntry.meltingEnergyJkg)
  ) {
    return Math.max(0, thermoBaselineEntry.meltingEnergyJkg);
  }
  if (layer.wetBulbC > 0) {
    return Math.min(280, Math.round(layer.wetBulbC * 18));
  }
  const t850 = temp850C !== undefined ? temp850C : extractTemp850FromLayer(layer);
  if (t850 !== null && Number.isFinite(t850) && t850 > 0) {
    return Math.min(280, Math.round(t850 * 12));
  }
  return 0;
}

export function inferProjectedPhase(params: {
  dbz: number;
  wetBulbC: number;
  temp2mC: number;
  capeJkg: number;
  freezingLevelM: number | null;
  elevationM: number;
  temp850C?: number | null;
  meltingEnergyJkg?: number;
}): PrecipPhase {
  const {
    dbz,
    wetBulbC,
    temp2mC,
    capeJkg,
    freezingLevelM,
    elevationM,
    temp850C = null,
    meltingEnergyJkg = 0
  } = params;
  if (dbz < 13) return "none";

  const safeMelt = Number.isFinite(meltingEnergyJkg) ? Math.max(0, meltingEnergyJkg) : 0;
  const hasWarmNoseAloft = temp850C !== null && Number.isFinite(temp850C) && temp850C >= 1.5;

  // Evaluate warm-nose freezing rain / sleet BEFORE cold-surface snow fallback
  if (temp2mC <= 0.3 && (safeMelt >= 18 || (hasWarmNoseAloft && temp2mC <= 0))) {
    return "freezing_rain";
  }
  if (
    temp2mC <= 0.3 &&
    safeMelt >= 8 &&
    safeMelt < 18 &&
    ((temp850C !== null && Number.isFinite(temp850C) && temp850C > -0.5) || safeMelt >= 12)
  ) {
    return "sleet";
  }

  if (wetBulbC <= 0.6) return "snow";
  if (wetBulbC <= 1.8 && (freezingLevelM === null || freezingLevelM <= elevationM + 350)) {
    return "sleet";
  }
  if (temp2mC <= 0 && wetBulbC > 0.6) return "freezing_rain";
  if (dbz >= 52 && capeJkg >= 800 && wetBulbC > 1.5) return "hail";
  return "rain";
}

function resolveDissipationReasonTr(code: DissipationReasonCode): string {
  switch (code) {
    case "DRY_ENTRAINMENT":
      return "Orta katman kuru hava sürüklenmesi (700–500 hPa kuru hava çekirdeği bozuyor)";
    case "CIN_CAP_SUBSIDENCE":
      return "Konvektif inhibisyon kapağı (CIN) ve sinoptik alçalma ile sönümlenme";
    case "OROGRAPHIC_RAIN_SHADOW":
      return "Rüzgaraltı yamaç alçalması ve orografik yağış gölgesinde dağılma";
    case "SHEAR_TEARING":
      return "Aşırı dikey rüzgar kırılması (0–6 km shear) altında çekirdek parçalanması";
    case "CAPE_EXHAUSTION":
      return "Kararsızlık enerjisinin (CAPE) tükenmesiyle hücre çöküşü";
    case "DIURNAL_STABILIZATION":
      return "Gün batımı sonrası sınır tabaka soğuması ve diurnal kararlılaşma";
    case "DOMAIN_EXIT":
      return `Sistem ${DOMAIN_EXIT_RADIUS_KM} km radar sektör sınırından çıkarak alanı terk ediyor`;
    case "SUSTAINED_ACTIVE":
      return "Sistem tahmin ufku boyunca aktif yapısını koruyor";
  }
}

export interface LifecycleIntegrationResult {
  waypoints: LifecycleWaypoint[];
  stage: MassLifecycleStage;
  peakProjectedDbz: number;
  peakAtMin: number;
  dissipationMinutes: number | null;
  dissipationReasonCode: DissipationReasonCode;
  dissipationReasonTr: string;
  evolutionDriversTr: string[];
  dissipationHorizonNoteTr: string;
  initialBrainEval: FiveBrainsPointEvaluation;
}

function sampleGeneralTrajectoryElevationM(
  lat: number,
  lon: number,
  fallbackElevationM: number,
  terrainCandidates?: ReadonlyArray<SpatialTerrainCandidateInput> | null
): number {
  if (!terrainCandidates || terrainCandidates.length === 0) return fallbackElevationM;
  let wSum = 0;
  let zSum = 0;
  for (const cand of terrainCandidates) {
    if (!Number.isFinite(cand.lat) || !Number.isFinite(cand.lon) || !Number.isFinite(cand.elevationM)) {
      continue;
    }
    const dKm = haversineKm(lat, lon, cand.lat, cand.lon);
    if (dKm > 55) continue;
    const w = Math.exp(-(dKm * dKm) / (2 * 14 * 14));
    wSum += w;
    zSum += w * cand.elevationM;
  }
  if (wSum < 0.08) return fallbackElevationM;
  return Math.round(zSum / wSum);
}

export function integrateMassLifecycle(params: {
  provinceCode: string;
  pointId: string;
  districtKey?: string;
  nameTr: string;
  subBasin?: string;
  startLat: number;
  startLon: number;
  targetLat: number;
  targetLon: number;
  elevationM: number;
  currentElevationM?: number;
  initialDbz: number;
  initialGrowthDbzPerMin: number;
  baseRadiusKm: number;
  startOffsetMin: number;
  regime: RadarSystemRegime;
  coupledLayers: ReadonlyArray<CoupledAtmosphericLayerSnapshot>;
  hourly: ReadonlyArray<MultiBrainHourlyInput | HourlyPoint>;
  hourlySoundings: ReadonlyArray<ReadonlyArray<SoundingLevel>>;
  radarBacked: boolean;
  opticalSpeedKmh: number;
  opticalFromDeg: number;
  mode: "mass" | "hotspot";
  pressureDelta3hHpa?: number;
  marmaraSstC?: number | null;
  westBlackSeaSstC?: number | null;
  seaOrLakeTempC?: number | null;
  dekActive?: boolean;
  thermoBaselineEntry?: Bursa22ThermoBaselineEntry | null;
  spatialTerrainCandidates?: ReadonlyArray<SpatialTerrainCandidateInput> | null;
}): LifecycleIntegrationResult {
  const {
    provinceCode,
    pointId,
    districtKey,
    nameTr,
    subBasin,
    startLat,
    startLon,
    targetLat,
    targetLon,
    elevationM,
    currentElevationM,
    initialDbz,
    initialGrowthDbzPerMin,
    baseRadiusKm,
    startOffsetMin,
    regime,
    coupledLayers,
    hourly,
    hourlySoundings,
    radarBacked,
    opticalSpeedKmh,
    opticalFromDeg,
    mode,
    pressureDelta3hHpa = 0,
    marmaraSstC = null,
    westBlackSeaSstC = null,
    seaOrLakeTempC = null,
    dekActive = false,
    thermoBaselineEntry = null,
    spatialTerrainCandidates = null
  } = params;

  const isTr16 = provinceCode === "TR-16";
  const waypoints: LifecycleWaypoint[] = [];
  const stepMin = 15;
  const baseHorizonMin = 180;
  const maxExtendedHorizonMin = 240;

  let lat = startLat;
  let lon = startLon;
  let dbz = clamp(initialDbz, 0, 75);
  let peakProjectedDbz = dbz;
  let peakAtMin = startOffsetMin;
  let dissipationMinutes: number | null = null;
  let dissipationReasonCode: DissipationReasonCode = "SUSTAINED_ACTIVE";
  let initialBrainEval: FiveBrainsPointEvaluation | null = null;

  const negContrib: Record<
    Exclude<DissipationReasonCode, "DOMAIN_EXIT" | "SUSTAINED_ACTIVE">,
    number
  > = {
    DRY_ENTRAINMENT: 0,
    CIN_CAP_SUBSIDENCE: 0,
    OROGRAPHIC_RAIN_SHADOW: 0,
    SHEAR_TEARING: 0,
    CAPE_EXHAUSTION: 0,
    DIURNAL_STABILIZATION: 0
  };

  const resolveDominantNegReason = (): DissipationReasonCode => {
    let maxKey: keyof typeof negContrib = "DRY_ENTRAINMENT";
    let maxVal = -1;
    for (const k of Object.keys(negContrib) as Array<keyof typeof negContrib>) {
      if (negContrib[k] > maxVal) {
        maxVal = negContrib[k];
        maxKey = k;
      }
    }
    return maxVal > 0.01 ? maxKey : "DRY_ENTRAINMENT";
  };

  const maxLayerIdx = Math.max(0, coupledLayers.length - 1);
  const baseTimeIso = coupledLayers[0]?.timeIso ?? hourly[0]?.time ?? new Date().toISOString();
  const initialCape = Math.max(0, coupledLayers[0]?.muCapeJkg ?? coupledLayers[0]?.capeJkg ?? 0);
  const startDistKm = haversineKm(startLat, startLon, targetLat, targetLon);
  const hourlySolarElevations = hourly.map((hr) =>
    hr && "solarElevationDeg" in hr && typeof hr.solarElevationDeg === "number"
      ? finiteOr(hr.solarElevationDeg, 15)
      : 15
  );

  let capeConsumedFrac = 0;
  const driverSet = new Set<string>();
  let lastDDbzDt = initialGrowthDbzPerMin;
  let lastSteeringSpeedKmh = Number.isFinite(opticalSpeedKmh) ? Math.max(0, opticalSpeedKmh) : 0;

  let t = startOffsetMin;
  while (t <= maxExtendedHorizonMin) {
    const hourIdx = clamp(Math.floor(t / 60), 0, maxLayerIdx);
    const interpState = interpolateCoupledLayerAtTime({
      coupledLayers,
      hourlySoundings,
      hourlySolarElevations,
      tMin: t
    });
    const baseStepLayer = interpState?.layer ?? coupledLayers[hourIdx] ?? coupledLayers[0];
    const sounding = interpState?.soundingLevels ?? hourlySoundings[hourIdx] ?? hourlySoundings[0] ?? [];
    const solarElevDeg = interpState?.solarElevationDeg ?? hourlySolarElevations[hourIdx] ?? 15;

    const stepElevM =
      t === startOffsetMin &&
      currentElevationM !== undefined &&
      Number.isFinite(currentElevationM)
        ? currentElevationM
        : isTr16
          ? Math.max(0, Math.round(sampleTr16TerrainElevationM(lat, lon)))
          : sampleGeneralTrajectoryElevationM(lat, lon, elevationM, spatialTerrainCandidates);

    const layer =
      Math.abs(stepElevM - elevationM) >= 15
        ? adjustLayerForSpatialNode(
            baseStepLayer,
            elevationM,
            {
              id: pointId,
              nameTr,
              lat,
              lon,
              elevationM: stepElevM,
              convergenceBonus: 0,
              thermoBaselineEntry: hourIdx === 0 ? thermoBaselineEntry : null
            },
            null,
            hourIdx
          )
        : baseStepLayer;

    if (t > baseHorizonMin && dbz < 18) {
      if (
        dissipationMinutes === null &&
        t > startOffsetMin &&
        (dbz < peakProjectedDbz || lastDDbzDt < 0)
      ) {
        dissipationMinutes = t;
        dissipationReasonCode = resolveDominantNegReason();
        const t850 = extractTemp850FromLayer(layer);
        waypoints.push({
          offsetMin: t,
          validAtIso: addMinutesToIso(baseTimeIso, t),
          lat: Number(lat.toFixed(4)),
          lon: Number(lon.toFixed(4)),
          projectedDbz: Number(dbz.toFixed(1)),
          projectedRateMmHr:
            dbz >= 13 ? Number(dbzToRainRateMmHr(dbz).toFixed(2)) : 0,
          projectedPhase: inferProjectedPhase({
            dbz,
            wetBulbC: layer.wetBulbC,
            temp2mC: layer.temp2mC,
            capeJkg: Math.max(0, layer.muCapeJkg ?? layer.capeJkg),
            freezingLevelM: layer.freezingLevelM,
            elevationM: stepElevM,
            temp850C: t850,
            meltingEnergyJkg: resolveLayerMeltingEnergyJkg(layer, thermoBaselineEntry, t850)
          }),
          corridorRadiusKm: Number(
            (baseRadiusKm + (t / 60) * (3.5 + 0.08 * lastSteeringSpeedKmh)).toFixed(1)
          ),
          stage: "DISSIPATED",
          coupledHourIdx: layer.hourIdx,
          coupledHourIso: layer.timeIso
        });
      }
      break;
    }

    const capeRemainingFrac = clamp(1 - capeConsumedFrac, 0.15, 1);
    const effectiveLayer: CoupledAtmosphericLayerSnapshot =
      capeRemainingFrac < 0.99
        ? {
            ...layer,
            capeJkg: Math.round(finiteOr(layer.capeJkg, 0) * capeRemainingFrac),
            muCapeJkg:
              layer.muCapeJkg !== undefined
                ? Math.round(finiteOr(layer.muCapeJkg, 0) * capeRemainingFrac)
                : undefined
          }
        : layer;

    const brainEval = evaluateFiveBrainsAtPoint({
      provinceCode,
      pointId,
      districtKey,
      nameTr,
      subBasin,
      lat,
      lon,
      elevationM: stepElevM,
      regime,
      layer: effectiveLayer,
      soundingLevels: sounding,
      solarElevationDeg: solarElevDeg,
      radarDbz: dbz,
      growthDbzPerMin: t === startOffsetMin ? initialGrowthDbzPerMin : 0,
      radarBacked,
      opticalSpeedKmh,
      opticalFromDeg,
      mode,
      expectedOnsetMin: startOffsetMin,
      pressureDelta3hHpa,
      marmaraSstC,
      westBlackSeaSstC,
      seaOrLakeTempC,
      dekActive,
      thermoBaselineEntry: hourIdx === 0 ? thermoBaselineEntry : null
    });

    if (!initialBrainEval) {
      initialBrainEval = brainEval;
    }
    lastSteeringSpeedKmh = brainEval.steeringSpeedKmh;

    // Physical radial domain boundary exit (> 240 km AND moving outward)
    const distKm = haversineKm(lat, lon, targetLat, targetLon);
    const dLatKm = (lat - targetLat) * EARTH_DEG_LAT_KM;
    const rawDLon = lon - targetLon;
    const wrappedDLon = ((((rawDLon + 180) % 360) + 360) % 360) - 180;
    const dLonKm =
      wrappedDLon * EARTH_DEG_LAT_KM * Math.max(0.25, Math.cos((targetLat * Math.PI) / 180));
    const outwardDot = dLatKm * brainEval.vKmh + dLonKm * brainEval.uKmh;
    if (
      t > startOffsetMin &&
      distKm > DOMAIN_EXIT_RADIUS_KM &&
      dbz >= 12 &&
      outwardDot > 0 &&
      (t >= startOffsetMin + 30 || distKm > startDistKm + 12)
    ) {
      dissipationMinutes = t;
      dissipationReasonCode = "DOMAIN_EXIT";
      const t850Exit = extractTemp850FromLayer(layer);
      waypoints.push({
        offsetMin: t,
        validAtIso: addMinutesToIso(baseTimeIso, t),
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        projectedDbz: Number(dbz.toFixed(1)),
        projectedRateMmHr: Number(dbzToRainRateMmHr(dbz).toFixed(2)),
        projectedPhase: inferProjectedPhase({
          dbz,
          wetBulbC: layer.wetBulbC,
          temp2mC: layer.temp2mC,
          capeJkg: layer.capeJkg,
          freezingLevelM: layer.freezingLevelM,
          elevationM: stepElevM,
          temp850C: t850Exit,
          meltingEnergyJkg: resolveLayerMeltingEnergyJkg(layer, thermoBaselineEntry, t850Exit)
        }),
        corridorRadiusKm: Number(
          (baseRadiusKm + (t / 60) * (3.5 + 0.08 * brainEval.steeringSpeedKmh)).toFixed(1)
        ),
        stage: "DISSIPATED",
        coupledHourIdx: layer.hourIdx,
        coupledHourIso: layer.timeIso
      });
      break;
    }

    const elapsedSinceStart = Math.max(0, t - startOffsetMin);
    const dewPointSpread = Math.max(0, finiteOr(layer.temp2mC, 12) - finiteOr(layer.dewPointC, 8));
    const t850Step = extractTemp850FromLayer(layer);
    const meltingEnergyStep = resolveLayerMeltingEnergyJkg(layer, thermoBaselineEntry, t850Step);
    const effSst = isTr16 ? marmaraSstC : seaOrLakeTempC;
    const deltaTSst850 =
      effSst !== null && t850Step !== null ? effSst - t850Step : null;

    const curCape = Math.max(0, finiteOr(layer.muCapeJkg ?? layer.capeJkg, 0));
    const rates = computePhysicalEvolutionRates({
      regime,
      dbz,
      radiusKm: baseRadiusKm,
      elevationM: stepElevM,
      elapsedSinceStartMin: elapsedSinceStart,
      initialGrowthDbzPerMin,
      initialCapeJkg: initialCape,
      capeRemainingFrac,
      triggerScore: brainEval.triggerScore,
      rh700_500: brainEval.rh700_500,
      rh850Eff: brainEval.rh850Eff,
      blSat: brainEval.blSat,
      dewPointSpreadC: dewPointSpread,
      lclHeightM: finiteOr(layer.lclHeightM, 700),
      wetBulbC: finiteOr(layer.wetBulbC, 10),
      meltingEnergyJkg: meltingEnergyStep,
      capeJkg: curCape,
      cinJkg: finiteOr(layer.cinJkg, 0),
      dcapeJkg: finiteOr(layer.dcapeJkg, 0),
      bulkShear06Kt: finiteOr(layer.bulkShear06Kt, 0),
      verticalVelocity700Ms: layer.verticalVelocity700Ms,
      solarElevationDeg: solarElevDeg,
      oroDbzPerMin: brainEval.oroDbzPerMin,
      deltaTSst850C: deltaTSst850,
      dekActive
    });

    const dDbzDt = rates.dDbzDt;
    lastDDbzDt = dDbzDt;
    for (const d of rates.driversTr) {
      if (driverSet.size < 4) driverSet.add(d);
    }

    if (t > startOffsetMin) {
      negContrib.DRY_ENTRAINMENT +=
        rates.dEntrain + rates.dMeltingVirga * 0.85 + rates.dDekInland * 0.7;
      negContrib.OROGRAPHIC_RAIN_SHADOW += rates.dOro;
      negContrib.SHEAR_TEARING += rates.dShear;
      negContrib.CIN_CAP_SUBSIDENCE += rates.dCinCap;
      negContrib.DIURNAL_STABILIZATION += rates.dDiurnal;
      negContrib.CAPE_EXHAUSTION += rates.dCapeExh + rates.dColdPool;
    }

    if (dbz > peakProjectedDbz) {
      peakProjectedDbz = dbz;
      peakAtMin = t;
    }

    let wpStage: MassLifecycleStage;
    if (t > startOffsetMin && dbz < 12) {
      wpStage = "DISSIPATED";
    } else if (t === startOffsetMin && mode === "hotspot") {
      wpStage = "INITIATION";
    } else if (dDbzDt > 0.025) {
      wpStage = "INTENSIFYING";
    } else if (dDbzDt < -0.035 && t > peakAtMin) {
      wpStage = "WEAKENING";
    } else {
      wpStage = "MATURE";
    }

    waypoints.push({
      offsetMin: t,
      validAtIso: addMinutesToIso(baseTimeIso, t),
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      projectedDbz: Number(dbz.toFixed(1)),
      projectedRateMmHr:
        dbz >= 13 ? Number(dbzToRainRateMmHr(dbz).toFixed(2)) : 0,
      projectedPhase: inferProjectedPhase({
        dbz,
        wetBulbC: layer.wetBulbC,
        temp2mC: layer.temp2mC,
        capeJkg: Math.round(curCape * capeRemainingFrac),
        freezingLevelM: layer.freezingLevelM,
        elevationM: stepElevM,
        temp850C: t850Step,
        meltingEnergyJkg: meltingEnergyStep
      }),
      corridorRadiusKm: Number(
        (baseRadiusKm + (t / 60) * (3.5 + 0.08 * brainEval.steeringSpeedKmh)).toFixed(1)
      ),
      stage: wpStage,
      coupledHourIdx: layer.hourIdx,
      coupledHourIso: layer.timeIso
    });

    if (t > startOffsetMin && dbz < 12) {
      dissipationMinutes = t;
      dissipationReasonCode = resolveDominantNegReason();
      break;
    }

    // Advance 15 minutes
    const isConv =
      regime === "CONVECTIVE_CELLULAR" ||
      regime === "SQUALL_LINE_BOW" ||
      regime === "MIXED_TRANSITION";
    if (isConv && dbz >= 30 && initialCape >= 250) {
      const rateScale = regime === "SQUALL_LINE_BOW" ? 0.45 : 0.85;
      capeConsumedFrac = clamp(
        capeConsumedFrac + (stepMin / 60) * clamp((dbz - 26) / 30, 0.05, 0.4) * rateScale,
        0,
        0.82
      );
    }

    const dtHours = stepMin / 60;
    const nextPos = {
      lat: clamp(lat + (brainEval.vKmh * dtHours) / EARTH_DEG_LAT_KM, -89.5, 89.5),
      lon:
        lon +
        (brainEval.uKmh * dtHours) /
          (EARTH_DEG_LAT_KM * Math.max(0.25, Math.cos((lat * Math.PI) / 180)))
    };
    lat = nextPos.lat;
    lon = ((((nextPos.lon + 180) % 360) + 360) % 360) - 180;
    dbz = clamp(dbz + dDbzDt * stepMin, 0, 75);
    t += stepMin;
  }

  // Fallback initialBrainEval if loop somehow exited immediately
  if (!initialBrainEval) {
    const layer0 = coupledLayers[0];
    const initElevM =
      currentElevationM !== undefined && Number.isFinite(currentElevationM)
        ? currentElevationM
        : elevationM;
    initialBrainEval = evaluateFiveBrainsAtPoint({
      provinceCode,
      pointId,
      districtKey,
      nameTr,
      subBasin,
      lat: startLat,
      lon: startLon,
      elevationM: initElevM,
      regime,
      layer: layer0,
      soundingLevels: hourlySoundings[0] ?? [],
      solarElevationDeg: 15,
      radarDbz: initialDbz,
      growthDbzPerMin: initialGrowthDbzPerMin,
      radarBacked,
      opticalSpeedKmh,
      opticalFromDeg,
      mode,
      expectedOnsetMin: startOffsetMin,
      pressureDelta3hHpa,
      marmaraSstC,
      westBlackSeaSstC,
      seaOrLakeTempC,
      dekActive,
      thermoBaselineEntry
    });
  }

  waypoints.sort((a, b) => a.offsetMin - b.offsetMin);
  const dedupedWaypoints: LifecycleWaypoint[] = [];
  const seenWaypointKeys = new Set<string>();
  for (const wp of waypoints) {
    const wpKey = `${wp.offsetMin}:${wp.stage}`;
    if (seenWaypointKeys.has(wpKey)) continue;
    seenWaypointKeys.add(wpKey);
    dedupedWaypoints.push(wp);
  }

  let overallStage: MassLifecycleStage = dedupedWaypoints[0]?.stage ?? "MATURE";
  if (dissipationMinutes !== null && dissipationMinutes <= startOffsetMin + 30) {
    overallStage = "WEAKENING";
  } else if (mode === "hotspot" && startOffsetMin > 0) {
    overallStage = "INITIATION";
  } else if (initialGrowthDbzPerMin >= 0.04) {
    overallStage = "INTENSIFYING";
  } else if (initialGrowthDbzPerMin <= -0.04) {
    overallStage = "WEAKENING";
  }

  const dissipationReasonTr = resolveDissipationReasonTr(dissipationReasonCode);
  const evolutionDriversTr =
    driverSet.size > 0
      ? Array.from(driverSet)
      : initialBrainEval.driversTr.slice(0, 3);
  const dissipationHorizonNoteTr =
    dissipationMinutes !== null
      ? `~${dissipationMinutes} dk (${dissipationReasonTr})`
      : "Ufuk boyunca aktif (> 240 dk)";

  return {
    waypoints: dedupedWaypoints,
    stage: overallStage,
    peakProjectedDbz: Number(peakProjectedDbz.toFixed(1)),
    peakAtMin,
    dissipationMinutes,
    dissipationReasonCode,
    dissipationReasonTr,
    evolutionDriversTr,
    dissipationHorizonNoteTr,
    initialBrainEval
  };
}

// ============================================================================
// 8. INITIATION HOTSPOT SYNTHESIS (`synthesizeInitiationHotspots`)
// ============================================================================

interface SpatialCandidateNode {
  id: string;
  pointId?: string;
  districtKey?: string;
  nameTr: string;
  subBasin?: string;
  lat: number;
  lon: number;
  elevationM: number;
  convergenceBonus: number;
  thermoBaselineEntry?: Bursa22ThermoBaselineEntry | null;
}

const TR16_CONVERGENCE_ANCHORS: ReadonlyArray<SpatialCandidateNode> = [
  {
    id: "tr16-anchor-marmara-west",
    nameTr: "Marmara Açıkları (Batı)",
    lat: 40.58,
    lon: 28.45,
    elevationM: 0,
    convergenceBonus: 0.08
  },
  {
    id: "tr16-anchor-gemlik-mouth",
    nameTr: "Gemlik Körfez Ağzı",
    lat: 40.44,
    lon: 28.88,
    elevationM: 0,
    convergenceBonus: 0.09
  },
  {
    id: "tr16-anchor-mudanya-offshore",
    nameTr: "Mudanya Kuzey Açıkları",
    lat: 40.47,
    lon: 28.78,
    elevationM: 0,
    convergenceBonus: 0.08
  },
  {
    id: "tr16-anchor-uludag-north-flank",
    nameTr: "Uludağ Kuzey Yamacı (Bakacak)",
    lat: 40.145,
    lon: 29.115,
    elevationM: 1420,
    convergenceBonus: 0.10
  },
  {
    id: "tr16-anchor-uludag-south-saddle",
    nameTr: "Uludağ Güney Eyer",
    lat: 40.02,
    lon: 29.18,
    elevationM: 1280,
    convergenceBonus: 0.08
  },
  {
    id: "tr16-anchor-karacabey-bogaz",
    nameTr: "Karacabey Boğaz Konverjansı",
    lat: 40.395,
    lon: 28.38,
    elevationM: 15,
    convergenceBonus: 0.07
  }
];

function buildSpatialCandidateNodes(params: {
  provinceCode: string;
  targetLat: number;
  targetLon: number;
  targetElevationM: number;
  targetNameTr: string;
  steeringFromDeg: number;
  steeringToDeg: number;
  thermoBaseline22?: Readonly<Record<string, Bursa22ThermoBaselineEntry>> | null;
  spatialTerrainCandidates?: ReadonlyArray<SpatialTerrainCandidateInput> | null;
}): SpatialCandidateNode[] {
  const {
    provinceCode,
    targetLat,
    targetLon,
    targetElevationM,
    targetNameTr,
    steeringFromDeg,
    steeringToDeg,
    thermoBaseline22,
    spatialTerrainCandidates = null
  } = params;

  if (provinceCode === "TR-16") {
    const nodes22: SpatialCandidateNode[] = BURSA_CRYOSPHERE_22_POINTS.map(
      (pt: BursaCryospherePointSpec) => ({
        id: pt.id,
        pointId: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        subBasin: pt.subBasin,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        convergenceBonus: pt.kind === "summit" || pt.kind === "pass" ? 0.05 : 0.02,
        thermoBaselineEntry: thermoBaseline22?.[pt.districtKey] ?? null
      })
    );
    return [...nodes22, ...TR16_CONVERGENCE_ANCHORS];
  }

  // Strictly generic 9 local spatial nodes for non-TR-16 (ZERO Bursa names/constants)
  const nodes: SpatialCandidateNode[] = [
    {
      id: "sector-center",
      nameTr: targetNameTr || "Merkez Sektör",
      lat: targetLat,
      lon: targetLon,
      elevationM: targetElevationM,
      convergenceBonus: 0.06
    }
  ];

  const radialSpecs: Array<{
    id: string;
    nameTr: string;
    bearingDeg: number;
    distKm: number;
    bonus: number;
  }> = [
    {
      id: "sector-upwind-25",
      nameTr: "Rüzgarüstü Giriş Hattı (25 km)",
      bearingDeg: steeringFromDeg,
      distKm: 25,
      bonus: 0.08
    },
    {
      id: "sector-downwind-25",
      nameTr: "Rüzgaraltı Gelişim Hattı (25 km)",
      bearingDeg: steeringToDeg,
      distKm: 25,
      bonus: 0.04
    },
    {
      id: "sector-flank-left-25",
      nameTr: "Sol Kanat Yakınsama (25 km)",
      bearingDeg: normDeg(steeringToDeg - 90),
      distKm: 25,
      bonus: 0.05
    },
    {
      id: "sector-flank-right-25",
      nameTr: "Sağ Kanat Yakınsama (25 km)",
      bearingDeg: normDeg(steeringToDeg + 90),
      distKm: 25,
      bonus: 0.05
    },
    {
      id: "sector-upwind-left-45",
      nameTr: "Rüzgarüstü Sol Sektör (45 km)",
      bearingDeg: normDeg(steeringFromDeg - 35),
      distKm: 45,
      bonus: 0.06
    },
    {
      id: "sector-upwind-right-45",
      nameTr: "Rüzgarüstü Sağ Sektör (45 km)",
      bearingDeg: normDeg(steeringFromDeg + 35),
      distKm: 45,
      bonus: 0.06
    },
    {
      id: "sector-downwind-left-45",
      nameTr: "İleri Sol Sektör (45 km)",
      bearingDeg: normDeg(steeringToDeg - 35),
      distKm: 45,
      bonus: 0.02
    },
    {
      id: "sector-downwind-right-45",
      nameTr: "İleri Sağ Sektör (45 km)",
      bearingDeg: normDeg(steeringToDeg + 35),
      distKm: 45,
      bonus: 0.02
    }
  ];

  for (const spec of radialSpecs) {
    const pos = offsetLatLonKm(targetLat, targetLon, spec.bearingDeg, spec.distKm);
    nodes.push({
      id: spec.id,
      nameTr: spec.nameTr,
      lat: Number(pos.lat.toFixed(4)),
      lon: Number(pos.lon.toFixed(4)),
      elevationM: targetElevationM,
      convergenceBonus: spec.bonus
    });
  }

  // Optional same-province catalog relief candidates (omitted when explicit elev is supplied)
  if (spatialTerrainCandidates && spatialTerrainCandidates.length > 0) {
    for (const tc of spatialTerrainCandidates) {
      if (tc.provinceCode && tc.provinceCode !== provinceCode) continue;
      if (!Number.isFinite(tc.lat) || !Number.isFinite(tc.lon) || !Number.isFinite(tc.elevationM)) {
        continue;
      }
      const dTarget = haversineKm(targetLat, targetLon, tc.lat, tc.lon);
      if (dTarget < 5 || dTarget > 80) continue;
      const isElevated = tc.kind === "summit" || tc.kind === "pass" || tc.elevationM >= targetElevationM + 250;
      nodes.push({
        id: tc.id,
        nameTr: tc.nameTr,
        lat: Number(tc.lat.toFixed(4)),
        lon: Number(tc.lon.toFixed(4)),
        elevationM: Math.round(tc.elevationM),
        convergenceBonus: isElevated ? 0.06 : 0.03
      });
    }
  }

  return nodes;
}

function adjustLayerForSpatialNode(
  baseLayer: CoupledAtmosphericLayerSnapshot,
  targetElevationM: number,
  node: SpatialCandidateNode,
  microgridNodes: ReadonlyArray<MicrogridSpatialNodeInput> | null | undefined,
  hourIdx: number
): CoupledAtmosphericLayerSnapshot {
  const dzKm = (node.elevationM - targetElevationM) / 1000;
  const rawLapseTempC = baseLayer.temp2mC - 6.0 * dzKm;
  let temp2mC = rawLapseTempC;
  let dewPointC = baseLayer.dewPointC - 1.5 * dzKm;
  let windSpeedKmh = baseLayer.windSpeedKmh;
  let windDirectionDeg = baseLayer.windDirectionDeg;
  let precipMmHr = baseLayer.precipMmHr;
  let usedBaselineOverride = false;
  let usedMicrogridOverride = false;

  if (node.thermoBaselineEntry && hourIdx === 0) {
    temp2mC = node.thermoBaselineEntry.temp2mC;
    dewPointC = node.thermoBaselineEntry.dewPointC;
    windSpeedKmh = node.thermoBaselineEntry.windSpeedKmh;
    windDirectionDeg = node.thermoBaselineEntry.windDirDeg;
    precipMmHr = Math.max(precipMmHr, node.thermoBaselineEntry.precipMmHr);
    usedBaselineOverride = true;
  } else if (microgridNodes && microgridNodes.length > 0) {
    let bestNode: MicrogridSpatialNodeInput | null = null;
    let bestDist = Infinity;
    for (const mn of microgridNodes) {
      const d = haversineKm(node.lat, node.lon, mn.lat, mn.lon);
      if (d < bestDist) {
        bestDist = d;
        bestNode = mn;
      }
    }
    if (bestNode && bestDist <= 28 && hourIdx < bestNode.temp2mC.length) {
      temp2mC = bestNode.temp2mC[hourIdx] ?? temp2mC;
      dewPointC = bestNode.dewPoint2mC[hourIdx] ?? dewPointC;
      precipMmHr = Math.max(precipMmHr, bestNode.precipMmHr[hourIdx] ?? 0);
      windSpeedKmh = bestNode.windSpeedKmh[hourIdx] ?? windSpeedKmh;
      windDirectionDeg = bestNode.windDirDeg[hourIdx] ?? windDirectionDeg;
      usedMicrogridOverride = true;
    }
  }

  const roundedTemp2mC = Number(temp2mC.toFixed(1));
  const clampedDewPointC = Number(Math.min(dewPointC, temp2mC).toFixed(1));
  const rhPct = Math.round(relativeHumidityFromDewPoint(temp2mC, Math.min(dewPointC, temp2mC)));
  const wetBulbC = Number(wetBulbStullC(temp2mC, rhPct).toFixed(1));
  const nextPsfc = Number(
    clamp(
      baseLayer.surfacePressureHpa *
        Math.exp(
          (-9.80665 * (node.elevationM - targetElevationM)) /
            (287.05 * Math.max(220, temp2mC + 273.15))
        ),
      550,
      1055
    ).toFixed(1)
  );
  const filteredLevels = baseLayer.levels.filter((l) => l.pressureHpa <= nextPsfc);

  const sameElevNoOverride =
    !usedBaselineOverride && !usedMicrogridOverride && Math.abs(dzKm) < 0.005;

  const spreadC = Math.max(0, roundedTemp2mC - clampedDewPointC);
  const nextLclHeightM = sameElevNoOverride
    ? baseLayer.lclHeightM
    : Math.round(clamp(125 * spreadC, 0, 5000));

  const thermoAnomC =
    (roundedTemp2mC - baseLayer.temp2mC) * 0.4 +
    (clampedDewPointC - baseLayer.dewPointC) * 0.6;
  const capeFactor = sameElevNoOverride
    ? 1
    : clamp(Math.exp(thermoAnomC * 0.22 - Math.max(0, dzKm) * 0.25), 0.12, 1.45);
  const scaleCape = (val: number | undefined): number | undefined =>
    typeof val === "number" && Number.isFinite(val)
      ? Math.round(Math.max(0, val * capeFactor))
      : val;

  const baselineEntry = usedBaselineOverride ? node.thermoBaselineEntry : null;
  const nextCapeJkg =
    baselineEntry && Number.isFinite(baselineEntry.capeJkg)
      ? Math.round(Math.max(0, baselineEntry.capeJkg))
      : Math.round(Math.max(0, baseLayer.capeJkg * capeFactor));
  const nextMuCapeJkg =
    baselineEntry && Number.isFinite(baselineEntry.capeJkg)
      ? nextCapeJkg
      : scaleCape(baseLayer.muCapeJkg);
  const nextSbCapeJkg =
    baselineEntry && Number.isFinite(baselineEntry.capeJkg)
      ? nextCapeJkg
      : scaleCape(baseLayer.sbCapeJkg);
  const nextMlCapeJkg =
    baselineEntry && Number.isFinite(baselineEntry.capeJkg)
      ? Math.round(nextCapeJkg * 0.85)
      : scaleCape(baseLayer.mlCapeJkg);

  const nextCinJkg =
    baselineEntry && Number.isFinite(baselineEntry.cinJkg)
      ? Math.round(clamp(baselineEntry.cinJkg, -500, 0))
      : sameElevNoOverride
        ? baseLayer.cinJkg
        : Math.round(
            clamp(
              baseLayer.cinJkg * clamp(1 - dzKm * 0.28, 0.3, 1.15) -
                (dzKm > 0 ? Math.max(0, spreadC - 4) * 2 : 0),
              -500,
              0
            )
          );

  const nextKIndex =
    baselineEntry && Number.isFinite(baselineEntry.kIndex)
      ? Math.round(clamp(baselineEntry.kIndex, -20, 45))
      : sameElevNoOverride
        ? baseLayer.kIndex
        : Math.round(
            clamp(baseLayer.kIndex + thermoAnomC * 1.2 - Math.max(0, dzKm) * 2.5, -20, 45)
          );

  const localTempAnomC = roundedTemp2mC - rawLapseTempC;
  let nextFreezingLevelM =
    baselineEntry && baselineEntry.freezingLevelM !== null && Number.isFinite(baselineEntry.freezingLevelM)
      ? baselineEntry.freezingLevelM
      : baseLayer.freezingLevelM;

  if (typeof nextFreezingLevelM === "number" && Number.isFinite(nextFreezingLevelM)) {
    if (!baselineEntry) {
      nextFreezingLevelM = Math.max(0, Math.round(nextFreezingLevelM + localTempAnomC / 0.0065));
    }
    if (roundedTemp2mC > 0.2) {
      nextFreezingLevelM = Math.max(
        nextFreezingLevelM,
        Math.max(0, Math.round(node.elevationM + roundedTemp2mC / 0.0065))
      );
    } else if (roundedTemp2mC <= 0) {
      const t850 = extractTemp850FromLayer({ ...baseLayer, levels: filteredLevels });
      if (t850 === null || t850 <= 0) {
        nextFreezingLevelM = Math.max(
          0,
          Math.min(nextFreezingLevelM, Math.round(node.elevationM))
        );
      }
    }
  } else if (!sameElevNoOverride && roundedTemp2mC <= 0) {
    nextFreezingLevelM = Math.max(0, Math.round(node.elevationM));
  }

  let nextSnowLineM =
    baselineEntry && baselineEntry.snowLineM !== null && Number.isFinite(baselineEntry.snowLineM)
      ? baselineEntry.snowLineM
      : baseLayer.snowLineM;
  if (typeof nextSnowLineM === "number" && Number.isFinite(nextSnowLineM)) {
    if (!baselineEntry) {
      nextSnowLineM = Math.max(0, Math.round(nextSnowLineM + localTempAnomC / 0.0065));
    }
    if (typeof nextFreezingLevelM === "number" && Number.isFinite(nextFreezingLevelM)) {
      nextSnowLineM = Math.min(nextSnowLineM, nextFreezingLevelM);
    }
  }

  return {
    ...baseLayer,
    surfacePressureHpa: nextPsfc,
    temp2mC: roundedTemp2mC,
    dewPointC: clampedDewPointC,
    wetBulbC,
    rhPct,
    windSpeedKmh: Number(windSpeedKmh.toFixed(1)),
    windDirectionDeg: Math.round(windDirectionDeg),
    precipMmHr: Number(precipMmHr.toFixed(2)),
    capeJkg: nextCapeJkg,
    muCapeJkg: nextMuCapeJkg,
    sbCapeJkg: nextSbCapeJkg,
    mlCapeJkg: nextMlCapeJkg,
    cinJkg: nextCinJkg,
    kIndex: nextKIndex,
    lclHeightM: nextLclHeightM,
    freezingLevelM: nextFreezingLevelM,
    snowLineM: nextSnowLineM,
    levels: filteredLevels
  };
}

export function synthesizeInitiationHotspots(params: {
  provinceCode: string;
  targetLat: number;
  targetLon: number;
  targetElevationM: number;
  targetNameTr: string;
  regime: RadarSystemRegime;
  coupledLayers: ReadonlyArray<CoupledAtmosphericLayerSnapshot>;
  hourly: ReadonlyArray<MultiBrainHourlyInput | HourlyPoint>;
  hourlySoundings: ReadonlyArray<ReadonlyArray<SoundingLevel>>;
  extractedMasses: ReadonlyArray<RadarExtractedMass>;
  radarBacked: boolean;
  opticalSpeedKmh: number;
  opticalFromDeg: number;
  steeringFromDeg: number;
  steeringToDeg: number;
  pressureDelta3hHpa: number;
  marmaraSstC: number | null;
  westBlackSeaSstC: number | null;
  seaOrLakeTempC: number | null;
  dekActive: boolean;
  thermoBaseline22?: Readonly<Record<string, Bursa22ThermoBaselineEntry>> | null;
  microgridNodes?: ReadonlyArray<MicrogridSpatialNodeInput> | null;
  currGrid?: Float32Array | null;
  gridWidth?: number;
  gridHeight?: number;
  originTx?: number;
  originTy?: number;
  zoom?: number;
  tileSize?: number;
  prevGrid?: Float32Array | null;
  flowField?: MultiScaleOpticalFlowField | null;
  spatialTerrainCandidates?: ReadonlyArray<SpatialTerrainCandidateInput> | null;
}): MassInitiationHotspot[] {
  const {
    provinceCode,
    targetLat,
    targetLon,
    targetElevationM,
    targetNameTr,
    regime,
    coupledLayers,
    hourly,
    hourlySoundings,
    extractedMasses,
    radarBacked,
    opticalSpeedKmh,
    opticalFromDeg,
    steeringFromDeg,
    steeringToDeg,
    pressureDelta3hHpa,
    marmaraSstC,
    westBlackSeaSstC,
    seaOrLakeTempC,
    dekActive,
    thermoBaseline22,
    microgridNodes,
    currGrid = null,
    prevGrid = null,
    gridWidth = 0,
    gridHeight = 0,
    originTx = 0,
    originTy = 0,
    zoom = 7,
    tileSize = 512,
    spatialTerrainCandidates = null
  } = params;

  if (coupledLayers.length === 0) return [];

  const candidates = buildSpatialCandidateNodes({
    provinceCode,
    targetLat,
    targetLon,
    targetElevationM,
    targetNameTr,
    steeringFromDeg,
    steeringToDeg,
    thermoBaseline22,
    spatialTerrainCandidates
  });

  const hasValidCurrGrid = Boolean(currGrid && gridWidth > 0 && gridHeight > 0 && currGrid.length === gridWidth * gridHeight);
  const hasValidPrevGrid = Boolean(hasValidCurrGrid && prevGrid && prevGrid.length === gridWidth * gridHeight);
  const hourlySolarElevations = hourly.map((hr) =>
    hr && "solarElevationDeg" in hr && typeof hr.solarElevationDeg === "number"
      ? finiteOr(hr.solarElevationDeg, 15)
      : 15
  );

  const sampleLocalNodeRadar = (nodeLat: number, nodeLon: number): { peakDbz: number; trendDbz: number } => {
    if (!hasValidCurrGrid || !currGrid) return { peakDbz: 0, trendDbz: 0 };
    const { px, py } = latLonToSlippyPixel(nodeLat, nodeLon, originTx, originTy, zoom, tileSize);
    const cx = Math.round(px);
    const cy = Math.round(py);
    if (cx < 0 || cx >= gridWidth || cy < 0 || cy >= gridHeight) return { peakDbz: 0, trendDbz: 0 };
    const r = 5;
    let currPeak = 0;
    let prevPeak = 0;
    for (let dy = -r; dy <= r; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= gridHeight) continue;
      const rowOff = yy * gridWidth;
      for (let dx = -r; dx <= r; dx++) {
        const xx = cx + dx;
        if (xx < 0 || xx >= gridWidth) continue;
        const cv = currGrid[rowOff + xx];
        if (Number.isFinite(cv) && cv > currPeak) currPeak = cv;
        if (hasValidPrevGrid && prevGrid) {
          const pv = prevGrid[rowOff + xx];
          if (Number.isFinite(pv) && pv > prevPeak) prevPeak = pv;
        }
      }
    }
    return { peakDbz: currPeak, trendDbz: currPeak - prevPeak };
  };

  const maxEvalHours = Math.min(4, coupledLayers.length);
  const scoredCandidates: Array<{
    hotspot: MassInitiationHotspot;
    confidence: number;
  }> = [];

  for (const node of candidates) {
    let bestHourIdx = 0;
    let bestConf = 0;
    let bestEval: FiveBrainsPointEvaluation | null = null;
    let bestLayer: CoupledAtmosphericLayerSnapshot = coupledLayers[0];

    // Check if an extracted radar mass is already within 65 km upwind
    let upwindMassProxBonus = 0;
    let nearestUpwindEta: number | null = null;
    for (const m of extractedMasses) {
      const d = haversineKm(m.centroidLat, m.centroidLon, node.lat, node.lon);
      if (d <= 65 && m.steeringSpeedKmh > 2) {
        const rawDLon = node.lon - m.centroidLon;
        const wrappedDLon = ((((rawDLon + 180) % 360) + 360) % 360) - 180;
        const bearingToNode = normDeg(
          (Math.atan2(
            wrappedDLon * Math.cos((m.centroidLat * Math.PI) / 180),
            node.lat - m.centroidLat
          ) *
            180) /
            Math.PI
        );
        const align = angularDiffDeg(bearingToNode, m.steeringToDeg);
        if (align <= 45) {
          upwindMassProxBonus = Math.max(upwindMassProxBonus, (1 - d / 65) * 0.14);
          const eta = Math.round((d / Math.max(4, m.steeringSpeedKmh)) * 60);
          if (nearestUpwindEta === null || eta < nearestUpwindEta) {
            nearestUpwindEta = eta;
          }
        }
      }
    }

    const localRadar = sampleLocalNodeRadar(node.lat, node.lon);
    const nascentEchoBonus =
      localRadar.peakDbz >= 6 && localRadar.peakDbz < 18
        ? clamp((localRadar.peakDbz - 5) / 15, 0, 1) * 0.09 +
          (localRadar.trendDbz > 1.5 ? 0.05 : 0)
        : 0;

    for (let h = 0; h < maxEvalHours; h++) {
      const baseLayer = coupledLayers[h];
      const nodeLayer = adjustLayerForSpatialNode(
        baseLayer,
        targetElevationM,
        node,
        microgridNodes,
        h
      );
      const sounding = hourlySoundings[h] ?? hourlySoundings[0] ?? [];
      const hrMeta = hourly[h] ?? hourly[0];
      const solarElevDeg =
        hrMeta && "solarElevationDeg" in hrMeta && typeof hrMeta.solarElevationDeg === "number"
          ? hrMeta.solarElevationDeg
          : 15;

      const evalH = evaluateFiveBrainsAtPoint({
        provinceCode,
        pointId: node.pointId ?? node.id,
        districtKey: node.districtKey ?? node.id,
        nameTr: node.nameTr,
        subBasin: node.subBasin,
        lat: node.lat,
        lon: node.lon,
        elevationM: node.elevationM,
        regime,
        layer: nodeLayer,
        soundingLevels: sounding,
        solarElevationDeg: solarElevDeg,
        radarDbz: localRadar.peakDbz >= 6 && localRadar.peakDbz < 18 ? localRadar.peakDbz : 0,
        growthDbzPerMin: localRadar.trendDbz > 1 ? clamp(localRadar.trendDbz / 10, 0, 0.12) : 0,
        radarBacked,
        opticalSpeedKmh,
        opticalFromDeg,
        mode: "hotspot",
        expectedOnsetMin: h === 0 ? 15 : h * 60,
        pressureDelta3hHpa,
        marmaraSstC,
        westBlackSeaSstC,
        seaOrLakeTempC,
        dekActive,
        thermoBaselineEntry: node.thermoBaselineEntry
      });

      const rawScore =
        evalH.triggerScore * 0.56 +
        (evalH.neuralScorePct / 100) * 0.22 +
        (evalH.orographicScorePct / 100) * 0.12 +
        node.convergenceBonus +
        (h === 0 ? upwindMassProxBonus + nascentEchoBonus : upwindMassProxBonus * 0.4);
      const confPct = Math.round(clamp(rawScore * 100, 0, 99));

      if (confPct > bestConf) {
        bestConf = confPct;
        bestHourIdx = h;
        bestEval = evalH;
        bestLayer = nodeLayer;
      }
    }

    if (!bestEval || bestConf < 38) continue;

    const nodeCoupledLayers = coupledLayers.map((cl, idx) =>
      adjustLayerForSpatialNode(cl, targetElevationM, node, microgridNodes, idx)
    );

    // Continuous sub-hourly onset scanning (t = 10..210 min at 5-min steps) — eliminates +180d collapse
    const dFromTargetKm = haversineKm(targetLat, targetLon, node.lat, node.lon);
    const rawDLonNode = node.lon - targetLon;
    const wrappedDLonNode = ((((rawDLonNode + 180) % 360) + 360) % 360) - 180;
    const bearingFromTarget =
      dFromTargetKm > 0.5
        ? normDeg(
            (Math.atan2(
              wrappedDLonNode * Math.cos((targetLat * Math.PI) / 180),
              node.lat - targetLat
            ) *
              180) /
              Math.PI
          )
        : steeringFromDeg;
    // Upwind nodes trigger slightly earlier than downwind nodes along the steering corridor
    const alongFlowProjKm =
      dFromTargetKm * Math.cos(((bearingFromTarget - steeringToDeg) * Math.PI) / 180);
    const advectivePhaseShiftMin =
      (alongFlowProjKm / Math.max(12, bestEval.steeringSpeedKmh)) * 42;
    const oroLeadMin =
      (node.elevationM > targetElevationM + 200 || bestEval.pureOroDbzPerMin >= 0.03 ? -10 : 0) -
      Math.round(node.convergenceBonus * 110);

    const evalOnsetPotentialAt = (tProbe: number): number => {
      const interp = interpolateCoupledLayerAtTime({
        coupledLayers: nodeCoupledLayers,
        hourlySoundings,
        hourlySolarElevations,
        tMin: tProbe,
        includeLevels: false
      });
      if (!interp) return -1;
      const l = interp.layer;
      const spread = Math.max(0, finiteOr(l.temp2mC, 12) - finiteOr(l.dewPointC, 8));
      const blSatStep = clamp(1 - spread / 10, 0, 1);
      const w700Step = clamp((l.verticalVelocity700Ms ?? 0) / 0.45, -0.4, 1.0);
      const capeStep = Math.max(0, l.muCapeJkg ?? l.capeJkg);
      const cinPenStep = clamp(Math.abs(Math.min(0, l.cinJkg)) / 180, 0, 1);
      const instabStep =
        clamp(capeStep / 1200, 0, 1) * 0.55 +
        clamp((-l.liftedIndex + 1) / 7, 0, 1) * 0.25 +
        clamp((l.kIndex - 15) / 22, 0, 1) * 0.2;

      const moistureStep = computeLayerMoistureSummary({
        levels: interp.soundingLevels,
        surfacePressureHpa: l.surfacePressureHpa,
        surfaceRhPct: l.rhPct,
        temp2mC: l.temp2mC,
        dewPointC: l.dewPointC
      });

      let pot: number;
      if (regime === "CRYOSPHERE_DEK_BAND" || (dekActive && l.wetBulbC <= 2.5)) {
        const effSst = provinceCode === "TR-16" ? marmaraSstC : seaOrLakeTempC;
        const dtSst =
          effSst !== null && moistureStep.temp850Eff !== null
            ? effSst - moistureStep.temp850Eff
            : 0;
        pot =
          0.42 * clamp((dtSst - 10) / 8, 0, 1) +
          0.36 * (moistureStep.rh850Eff / 100) +
          0.22 * blSatStep;
      } else if (regime === "SYNOPTIC_FRONTAL_BAND" || regime === "STRATIFORM_SHIELD") {
        pot =
          0.35 * blSatStep +
          0.35 * (moistureStep.rh700_500 / 100) +
          0.3 * Math.max(0, w700Step);
      } else {
        pot =
          0.38 * instabStep +
          0.28 * blSatStep +
          0.22 * Math.max(0, w700Step) +
          0.12 * (moistureStep.rh700_500 / 100) -
          0.3 * cinPenStep;
      }
      pot +=
        node.convergenceBonus * 0.65 +
        (bestEval.pureOroDbzPerMin > 0 ? bestEval.pureOroDbzPerMin * 1.4 : 0) +
        (tProbe <= 45 ? nascentEchoBonus * 0.8 + upwindMassProxBonus * 0.5 : 0);
      return pot;
    };

    // Coarse-to-fine sub-hourly onset scan (30-min coarse -> 5-min fine refinement)
    let coarseFirstCrossing: number | null = null;
    let coarsePeakMin = bestHourIdx * 60 + 20;
    let coarsePeakVal = -1;
    const coarseTimes = [10, 40, 70, 100, 130, 160, 190, 210];
    for (const tc of coarseTimes) {
      const pot = evalOnsetPotentialAt(tc);
      if (pot > coarsePeakVal) {
        coarsePeakVal = pot;
        coarsePeakMin = tc;
      }
      if (coarseFirstCrossing === null && pot >= 0.52) {
        coarseFirstCrossing = tc;
      }
    }

    let firstCrossingMin: number | null = null;
    let peakPotMin = coarsePeakMin;
    let peakPotVal = coarsePeakVal;

    if (coarseFirstCrossing !== null) {
      const fineStart = Math.max(10, coarseFirstCrossing - 25);
      for (let tProbe = fineStart; tProbe <= coarseFirstCrossing; tProbe += 5) {
        const pot = evalOnsetPotentialAt(tProbe);
        if (pot > peakPotVal) {
          peakPotVal = pot;
          peakPotMin = tProbe;
        }
        if (pot >= 0.52) {
          firstCrossingMin = tProbe;
          break;
        }
      }
    } else {
      const fineStart = Math.max(10, coarsePeakMin - 25);
      const fineEnd = Math.min(210, coarsePeakMin + 25);
      for (let tProbe = fineStart; tProbe <= fineEnd; tProbe += 5) {
        const pot = evalOnsetPotentialAt(tProbe);
        if (pot > peakPotVal) {
          peakPotVal = pot;
          peakPotMin = tProbe;
        }
        if (firstCrossingMin === null && pot >= 0.52) {
          firstCrossingMin = tProbe;
        }
      }
    }

    const baseTriggerMin =
      firstCrossingMin !== null
        ? firstCrossingMin
        : clamp(
            peakPotMin + Math.round((1 - clamp(bestEval.triggerScore, 0, 1)) * 35),
            15,
            195
          );
    let rawOnset = baseTriggerMin + advectivePhaseShiftMin + oroLeadMin;
    if (localRadar.peakDbz >= 8 && localRadar.peakDbz < 18 && localRadar.trendDbz > 1) {
      const nascentLead = clamp(Math.round((18 - localRadar.peakDbz) / Math.max(0.15, localRadar.trendDbz / 10)), 15, 45);
      rawOnset = Math.min(rawOnset, nascentLead);
    }
    if (nearestUpwindEta !== null && nearestUpwindEta >= 15 && nearestUpwindEta < rawOnset) {
      rawOnset = nearestUpwindEta;
    }
    const expectedOnsetMin = clamp(Math.round(rawOnset / 5) * 5, 15, 210);

    const peakDbzExpected = Number(
      clamp(
        24 +
          bestEval.triggerScore * 26 +
          clamp((bestLayer.capeJkg ?? 0) / 1400, 0, 1) * 10,
        22,
        58
      ).toFixed(1)
    );

    const lifecycle = integrateMassLifecycle({
      provinceCode,
      pointId: node.pointId ?? node.id,
      districtKey: node.districtKey ?? node.id,
      nameTr: node.nameTr,
      subBasin: node.subBasin,
      startLat: node.lat,
      startLon: node.lon,
      targetLat,
      targetLon,
      elevationM: node.elevationM,
      initialDbz: Math.min(peakDbzExpected, 34),
      initialGrowthDbzPerMin: clamp(bestEval.triggerScore * 0.14 - 0.02, 0.01, 0.12),
      baseRadiusKm: 6.5,
      startOffsetMin: expectedOnsetMin,
      regime,
      coupledLayers: nodeCoupledLayers,
      hourly,
      hourlySoundings,
      radarBacked,
      opticalSpeedKmh,
      opticalFromDeg,
      mode: "hotspot",
      pressureDelta3hHpa,
      marmaraSstC,
      westBlackSeaSstC,
      seaOrLakeTempC,
      dekActive,
      thermoBaselineEntry: node.thermoBaselineEntry,
      spatialTerrainCandidates
    });

    const onsetHourIdx = clamp(
      Math.floor(expectedOnsetMin / 60),
      0,
      Math.max(0, nodeCoupledLayers.length - 1)
    );
    const onsetLayer = nodeCoupledLayers[onsetHourIdx] ?? bestLayer;

    const bestLayerTemp850C = extractTemp850FromLayer(onsetLayer);
    const expectedPhase = inferProjectedPhase({
      dbz: peakDbzExpected,
      wetBulbC: onsetLayer.wetBulbC,
      temp2mC: onsetLayer.temp2mC,
      capeJkg: onsetLayer.capeJkg,
      freezingLevelM: onsetLayer.freezingLevelM,
      elevationM: node.elevationM,
      temp850C: bestLayerTemp850C,
      meltingEnergyJkg: resolveLayerMeltingEnergyJkg(
        onsetLayer,
        node.thermoBaselineEntry,
        bestLayerTemp850C
      )
    });

    const triggerParts: string[] = [];
    if (onsetLayer.capeJkg >= 300) triggerParts.push(`CAPE ${Math.round(onsetLayer.capeJkg)} J/kg`);
    if (bestEval.blSat >= 0.68) triggerParts.push(`BL Doygunluk %${Math.round(bestEval.blSat * 100)}`);
    if ((onsetLayer.verticalVelocity700Ms ?? 0) >= 0.08) {
      triggerParts.push(`700hPa ω +${(onsetLayer.verticalVelocity700Ms ?? 0).toFixed(2)} m/s`);
    }
    if (node.elevationM > 5 && bestEval.pureOroDbzPerMin >= 0.03) {
      triggerParts.push("Orografik tırmanış");
    }
    if (bestEval.coastalConvergenceBoost >= 0.06) triggerParts.push("Kıyı nem yakınsaması");
    const triggerMechanismTr =
      triggerParts.length > 0
        ? triggerParts.slice(0, 3).join(" · ")
        : "Sınır tabaka nem ve yükselme tetiklemesi";

    scoredCandidates.push({
      confidence: bestConf,
      hotspot: {
        id: `hotspot-${node.id}`,
        ...(node.pointId ? { pointId: node.pointId } : {}),
        ...(node.districtKey ? { districtKey: node.districtKey } : {}),
        nameTr: node.nameTr,
        lat: node.lat,
        lon: node.lon,
        elevationM: node.elevationM,
        provinceCode,
        initiationConfidencePct: bestConf,
        expectedOnsetMin,
        peakDbzExpected,
        expectedPhase,
        dominantPhenomenon: provinceCode === "TR-16" ? bestEval.dominantPhenomenon : null,
        regime,
        triggerMechanismTr,
        dissipationMinutes: lifecycle.dissipationMinutes,
        dissipationReasonCode: lifecycle.dissipationReasonCode,
        dissipationReasonTr: lifecycle.dissipationReasonTr,
        evolutionDriversTr: lifecycle.evolutionDriversTr,
        dissipationHorizonNoteTr: lifecycle.dissipationHorizonNoteTr,
        coupledHourIdx: onsetLayer.hourIdx,
        coupledHourIso: onsetLayer.timeIso,
        waypoints: lifecycle.waypoints,
        brainVotes: lifecycle.initialBrainEval.brainVotes,
        coupledLayers: nodeCoupledLayers
      }
    });
  }

  // Sort by highest confidence (deterministic tie-breakers) and deduplicate within 10 km
  scoredCandidates.sort(
    (a, b) =>
      b.confidence - a.confidence ||
      a.hotspot.expectedOnsetMin - b.hotspot.expectedOnsetMin ||
      a.hotspot.id.localeCompare(b.hotspot.id)
  );
  const selected: MassInitiationHotspot[] = [];
  for (const cand of scoredCandidates) {
    const tooClose = selected.some(
      (s) => haversineKm(s.lat, s.lon, cand.hotspot.lat, cand.hotspot.lon) < 10
    );
    if (tooClose) continue;
    selected.push(cand.hotspot);
    if (selected.length >= 8) break;
  }

  return selected;
}

// ============================================================================
// 9. MAIN ORCHESTRATOR (`evaluateMultiBrainRadarSystem`)
// ============================================================================

export function evaluateMultiBrainRadarSystem(
  input: MultiBrainEvaluationInput
): RadarSystemIntelligencePayload {
  const {
    generatedAtIso = new Date().toISOString(),
    provinceCode,
    targetLat,
    targetLon,
    targetElevationM = 100,
    targetNameTr = "Hedef Konum",
    radarBacked,
    currGrid = null,
    prevGrid = null,
    olderGrid = null,
    gridWidth = 0,
    gridHeight = 0,
    originTx = 0,
    originTy = 0,
    zoom = 7,
    tileSize = 512,
    intervalMin = 10,
    opticalAdvectionSpeedKmH = 0,
    opticalAdvectionFromDeg = 0,
    pressureDelta3hHpa = 0,
    hourly,
    hourlySoundings,
    waterBody = null,
    thermoBaseline22 = null,
    microgridNodes = null,
    precomputedCoupledLayers = null,
    maxForecastHours = 4,
    flowField: providedFlowField = null,
    spatialTerrainCandidates = null
  } = input;

  const coupledLayers =
    precomputedCoupledLayers && precomputedCoupledLayers.length > 0
      ? [...precomputedCoupledLayers]
      : buildCoupledAtmosphericLayerSnapshots({
          hourly,
          hourlySoundings,
          elevationM: targetElevationM,
          maxHours: maxForecastHours
        });

  const layer0 = coupledLayers[0] ?? {
    hourIdx: 0,
    timeIso: generatedAtIso,
    hourLabel: "00:00",
    surfacePressureHpa: 1013.25,
    temp2mC: 15,
    wetBulbC: 12,
    dewPointC: 9,
    rhPct: 68,
    windSpeedKmh: 12,
    windDirectionDeg: 240,
    precipMmHr: 0,
    capeJkg: 0,
    cinJkg: 0,
    liftedIndex: 2,
    kIndex: 15,
    bulkShear06Kt: 18,
    lapseRate700500CPerKm: 6.2,
    freezingLevelM: 2400,
    snowLineM: null,
    verticalVelocity700Ms: 0,
    lclHeightM: 900,
    lfcPressureHpa: null,
    elPressureHpa: null,
    levels: []
  };

  const sounding0 = hourlySoundings[0] ?? [];
  const safeLayer0WindSpeedKmh = Math.max(0, finiteOr(layer0.windSpeedKmh, 12));
  const safeLayer0WindDirDeg = normDeg(finiteOr(layer0.windDirectionDeg, 240));
  const rawSteer0 = computeAboveGroundSteeringWind({
    levels: sounding0,
    surfacePressureHpa: finiteOr(layer0.surfacePressureHpa, 1013.25),
    surfaceWindSpeedKmh: safeLayer0WindSpeedKmh,
    surfaceWindDirectionDeg: safeLayer0WindDirDeg
  });
  const rawSteer0UKmh = finiteOr(rawSteer0.uKmh, 0);
  const rawSteer0VKmh = finiteOr(rawSteer0.vKmh, 0);
  const rawSteer0ToDeg = normDeg(finiteOr(rawSteer0.toDeg, normDeg(safeLayer0WindDirDeg + 180)));

  const hasValidCurr = Boolean(
    radarBacked && currGrid && gridWidth > 0 && gridHeight > 0 && currGrid.length === gridWidth * gridHeight
  );
  const hasValidPrev = Boolean(
    hasValidCurr && prevGrid && prevGrid.length === gridWidth * gridHeight
  );
  const centerSample = slippyPixelToLatLon(
    gridWidth * 0.5,
    gridHeight * 0.5,
    originTx,
    originTy,
    zoom,
    tileSize
  );
  const flowField: MultiScaleOpticalFlowField | null =
    providedFlowField ??
    (hasValidPrev && currGrid && prevGrid
      ? estimateMultiScaleOpticalFlowField({
          prevGrid,
          currGrid,
          olderGrid,
          width: gridWidth,
          height: gridHeight,
          metersPerPixel: centerSample.metersPerPixel,
          frameIntervalMin: Math.max(1, finiteOr(intervalMin, 10))
        })
      : null);

  const callerOptSpeed = Number.isFinite(opticalAdvectionSpeedKmH)
    ? Math.max(0, opticalAdvectionSpeedKmH)
    : 0;
  const useFieldConsensus =
    callerOptSpeed <= 2 &&
    flowField !== null &&
    flowField.consensusConfidence >= 0.28 &&
    flowField.consensusSpeedKmH > 2;
  const safeGlobalOptSpeed = useFieldConsensus ? flowField!.consensusSpeedKmH : callerOptSpeed;
  const safeGlobalOptFromDeg = useFieldConsensus
    ? flowField!.consensusFromDeg
    : Number.isFinite(opticalAdvectionFromDeg)
      ? normDeg(opticalAdvectionFromDeg)
      : normDeg(rawSteer0ToDeg + 180);

  // Decompose 2D radar field if grid is available
  const rawMasses: DecomposedRadarObject[] =
    hasValidCurr && currGrid
      ? decomposeRadarGridObjects({
          currGrid,
          prevGrid,
          olderGrid,
          width: gridWidth,
          height: gridHeight,
          originTx,
          originTy,
          zoom,
          tileSize,
          intervalMin,
          opticalAdvectionSpeedKmH: safeGlobalOptSpeed,
          opticalAdvectionFromDeg: safeGlobalOptFromDeg,
          flowField
        })
      : [];

  const isTr16 = provinceCode === "TR-16";
  const marmaraSstC = isTr16 ? (waterBody?.marmaraSstC ?? null) : null;
  const westBlackSeaSstC = isTr16 ? (waterBody?.westBlackSeaSstC ?? null) : null;
  const seaOrLakeTempC = waterBody?.seaOrLakeTempC ?? null;
  const dekActive = Boolean(waterBody?.dekActive);

  // Compute global steering vector blending optical flow & above-ground steering
  const optValid =
    Boolean(radarBacked) &&
    safeGlobalOptSpeed > 2 &&
    Number.isFinite(safeGlobalOptFromDeg);
  const wOptGlobal = optValid ? 0.62 : 0.0;
  const wSteerGlobal = optValid ? 0.38 : 1.0;
  let globalUKmh = wSteerGlobal * rawSteer0UKmh;
  let globalVKmh = wSteerGlobal * rawSteer0VKmh;
  if (optValid && wOptGlobal > 0) {
    const optFromRad = (safeGlobalOptFromDeg * Math.PI) / 180;
    const optUKmh = -safeGlobalOptSpeed * Math.sin(optFromRad);
    const optVKmh = -safeGlobalOptSpeed * Math.cos(optFromRad);
    if (Number.isFinite(optUKmh) && Number.isFinite(optVKmh)) {
      globalUKmh += wOptGlobal * optUKmh;
      globalVKmh += wOptGlobal * optVKmh;
    }
  }
  if (!Number.isFinite(globalUKmh)) globalUKmh = rawSteer0UKmh;
  if (!Number.isFinite(globalVKmh)) globalVKmh = rawSteer0VKmh;

  const rawSteeringSpeed = Math.hypot(globalUKmh, globalVKmh);
  const steeringSpeedKmh = Number((Number.isFinite(rawSteeringSpeed) ? rawSteeringSpeed : 0).toFixed(1));
  const steeringToDeg = Math.round(
    steeringSpeedKmh > 0.2
      ? normDeg((Math.atan2(globalUKmh, globalVKmh) * 180) / Math.PI)
      : rawSteer0ToDeg
  );
  const steeringFromDeg = Math.round(normDeg(steeringToDeg + 180));

  const systemRegime = classifyRadarSystemRegime({
    extractedMasses: rawMasses,
    sounding0,
    surfacePressureHpa: layer0.surfacePressureHpa,
    temp2mC: layer0.temp2mC,
    dewPointC: layer0.dewPointC,
    wetBulbC: layer0.wetBulbC,
    capeJkg: Math.max(0, layer0.muCapeJkg ?? layer0.capeJkg),
    bulkShear06Kt: layer0.bulkShear06Kt,
    pressureDelta3hHpa,
    elevationM: targetElevationM,
    steeringSpeedKmh,
    upslopeVerticalMs: layer0.verticalVelocity700Ms ?? 0,
    marmaraSstC,
    seaOrLakeTempC,
    dekActive
  });

  const systemRegimeLabelTr = getSystemRegimeLabelTr(systemRegime);
  const effectiveCoupledLayers = coupledLayers.length > 0 ? coupledLayers : [layer0];

  // Integrate full initiation-to-dissipation lifecycle for each extracted radar mass
  const extractedMasses: RadarExtractedMass[] = rawMasses.map((obj, idx) => {
    const cellLocalElevationM = isTr16
      ? Math.max(0, Math.round(sampleTr16TerrainElevationM(obj.centroidLat, obj.centroidLon)))
      : sampleGeneralTrajectoryElevationM(
          obj.centroidLat,
          obj.centroidLon,
          targetElevationM,
          spatialTerrainCandidates
        );
    const objOptSpeed =
      (obj.motionConfidence ?? 0) >= 0.25 && obj.localSpeedKmH !== undefined
        ? obj.localSpeedKmH
        : safeGlobalOptSpeed;
    const objOptFromDeg =
      (obj.motionConfidence ?? 0) >= 0.25 && obj.localFromDeg !== undefined
        ? obj.localFromDeg
        : safeGlobalOptFromDeg;

    const lifecycle = integrateMassLifecycle({
      provinceCode,
      pointId: obj.id,
      nameTr: `${systemRegimeLabelTr} #${idx + 1}`,
      startLat: obj.centroidLat,
      startLon: obj.centroidLon,
      targetLat,
      targetLon,
      elevationM: targetElevationM,
      currentElevationM: cellLocalElevationM,
      initialDbz: obj.peakDbz,
      initialGrowthDbzPerMin: obj.growthDbzPerMin,
      baseRadiusKm: Math.max(3.5, Math.min(25, obj.minorAxisKm * 0.5)),
      startOffsetMin: 0,
      regime: systemRegime,
      coupledLayers: effectiveCoupledLayers,
      hourly,
      hourlySoundings,
      radarBacked,
      opticalSpeedKmh: objOptSpeed,
      opticalFromDeg: objOptFromDeg,
      mode: "mass",
      pressureDelta3hHpa,
      marmaraSstC,
      westBlackSeaSstC,
      seaOrLakeTempC,
      dekActive,
      spatialTerrainCandidates
    });

    const morphLabel =
      obj.aspectRatio >= 2.5
        ? `Bant Kütle #${idx + 1} (${Math.round(obj.peakDbz)} dBZ)`
        : obj.peakDbz >= 40
          ? `Konvektif Çekirdek #${idx + 1} (${Math.round(obj.peakDbz)} dBZ)`
          : `Yağış Kütlesi #${idx + 1} (${Math.round(obj.peakDbz)} dBZ)`;

    return {
      id: obj.id,
      labelTr: morphLabel,
      regime: systemRegime,
      centroidLat: obj.centroidLat,
      centroidLon: obj.centroidLon,
      areaKm2: obj.areaKm2,
      majorAxisKm: obj.majorAxisKm,
      minorAxisKm: obj.minorAxisKm,
      aspectRatio: obj.aspectRatio,
      orientationDeg: obj.orientationDeg,
      meanDbz: obj.meanDbz,
      peakDbz: obj.peakDbz,
      echotopProxyKm: obj.echotopProxyKm,
      growthDbzPerMin: obj.growthDbzPerMin,
      steeringSpeedKmh: lifecycle.initialBrainEval.steeringSpeedKmh,
      steeringToDeg: lifecycle.initialBrainEval.steeringToDeg,
      stage: lifecycle.stage,
      peakProjectedDbz: lifecycle.peakProjectedDbz,
      peakAtMin: lifecycle.peakAtMin,
      dissipationMinutes: lifecycle.dissipationMinutes,
      dissipationReasonCode: lifecycle.dissipationReasonCode,
      dissipationReasonTr: lifecycle.dissipationReasonTr,
      evolutionDriversTr: lifecycle.evolutionDriversTr,
      localMotionConfidence: obj.motionConfidence,
      dissipationHorizonNoteTr: lifecycle.dissipationHorizonNoteTr,
      waypoints: lifecycle.waypoints,
      brainVotes: lifecycle.initialBrainEval.brainVotes,
      coupledLayers: effectiveCoupledLayers
    };
  });

  // Synthesize potential mass initiation hotspots (even in clear monitoring!)
  const initiationHotspots = synthesizeInitiationHotspots({
    provinceCode,
    targetLat,
    targetLon,
    targetElevationM,
    targetNameTr,
    regime: systemRegime,
    coupledLayers: effectiveCoupledLayers,
    hourly,
    hourlySoundings,
    extractedMasses,
    radarBacked,
    opticalSpeedKmh: safeGlobalOptSpeed,
    opticalFromDeg: safeGlobalOptFromDeg,
    steeringFromDeg,
    steeringToDeg,
    pressureDelta3hHpa,
    marmaraSstC,
    westBlackSeaSstC,
    seaOrLakeTempC,
    dekActive,
    thermoBaseline22,
    microgridNodes,
    currGrid,
    prevGrid,
    gridWidth,
    gridHeight,
    originTx,
    originTy,
    zoom,
    tileSize,
    flowField,
    spatialTerrainCandidates
  });

  const topHotspotConf = initiationHotspots[0]?.initiationConfidencePct ?? 0;
  const systemConfidencePct = Math.round(
    clamp(
      (radarBacked && extractedMasses.length > 0 ? 64 : 42) +
        (extractedMasses.length > 0 ? 18 : topHotspotConf * 0.25) +
        (coupledLayers.length >= 3 ? 10 : 0),
      30,
      98
    )
  );

  const systemDriversSet = new Set<string>();
  for (const m of extractedMasses) {
    for (const d of m.evolutionDriversTr ?? []) {
      if (systemDriversSet.size < 4) systemDriversSet.add(d);
    }
  }
  for (const hs of initiationHotspots) {
    for (const d of hs.evolutionDriversTr ?? []) {
      if (systemDriversSet.size < 4) systemDriversSet.add(d);
    }
  }

  const decompositionSummaryTr =
    extractedMasses.length > 0
      ? `${systemRegimeLabelTr}: ${extractedMasses.length} aktif kütle ve ${initiationHotspots.length} olası oluşum odağı 5-beyin fizik motoruyla ayrıştırıldı (${steeringSpeedKmh.toFixed(0)} km/sa → ${steeringToDeg}°).`
      : initiationHotspots.length > 0
        ? `Radarda aktif ekonun bulunmadığı sektörde termodinamik/kinematik tarama ${initiationHotspots.length} olası kütle oluşum noktası saptadı.`
        : `${systemRegimeLabelTr}: Sektörde aktif kütle veya yakın oluşum odağı saptanmadı.`;

  return {
    generatedAtIso,
    provinceCode,
    targetLat,
    targetLon,
    radarBacked,
    systemRegime,
    systemRegimeLabelTr,
    systemConfidencePct,
    steeringSpeedKmh,
    steeringFromDeg,
    steeringToDeg,
    decompositionSummaryTr,
    ...(systemDriversSet.size > 0 ? { evolutionDriversTr: Array.from(systemDriversSet) } : {}),
    extractedMasses,
    initiationHotspots
  };
}
