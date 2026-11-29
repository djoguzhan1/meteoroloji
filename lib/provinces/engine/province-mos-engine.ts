/**
 * ATMOS v5.0 — Wave 2B (`FİZİK-06`): 80-Province District-Localized EMOS,
 * Empirical-Bayes Regularized Logistic PoP & Drizzle-Protected C^1 Hermite Q_MOS Engine
 * File: lib/provinces/engine/province-mos-engine.ts
 *
 * Pure TypeScript / ESM module — ZERO server-only filesystem or OS imports.
 * Enforces five strict physical-statistical guarantees across all 80 non-Bursa provinces:
 *  1) Center -> District Anisotropic Gaussian Locality Damping `gamma_0(r, r_0)`:
 *       - Synoptic `modelWeights` simplex (`sum(w_m) === 1, w_m >= 0`) remains active province-wide.
 *       - Station-specific additive residuals (`intercept` + `betaDrivers` linear shift) decay via
 *         `C_basin * exp(-(d_H / 38)^2 - (|dz| / 420)^2 - (|dm_sea| / 0.35)^2)` for the 60 Tier-A
 *         provinces (`gamma_0 === 1` at the provincial center; `gamma_0 < 0.04` across steep
 *         coastal-mountain or plateau-coast transitions) and `gamma_0 === 0` for all 20 Tier-B provinces.
 *         Urban density difference `|du|` is intentionally excluded so intra-metropolitan districts
 *         retain full EMOS skill.
 *  2) Exact 6-Element Training-Aligned `betaDrivers` (`[sin, cos, rad, slope, wind, rh]`),
 *     `computeStationSlopeWindProjection` (`WMO_STATION_SLOPE_DIR_DEG`), Foehn Double-Counting
 *     Shield (`max(0, 1 - externalFoehnDeltaC / 2.0)` when `externalFoehnDeltaC > 0.25` and
 *     `beta_slope * P_slope > 0`), and Double-Count-Free NWP Grid Elevation `deltaT_grid`.
 *  3) Unit-Consistent Kilometer Hypsometric Orographic Precipitation Multiplier `M_eff` (`[0.18, 2.35]`).
 *  4) Bühlmann-Fisher Empirical-Bayes Shrinkage Logistic PoP (`K_EB = 35.0` effective wet hours)
 *     paired with a C^1 Dry-Consensus Gate `g_dry` eliminating phantom summer/arid PoP.
 *  5) Drizzle-Protected C^1 Cubic Hermite Power Transform `Q_MOS(P_eff)` (`P_trace = 0.02`,
 *     `P_wet = 0.08`, `P_knot = 1.20 mm/h`, `c_0 = 0.35`).
 */

import type { KalmanMosModel } from "../../kalman-mos";
import { relativeHumidityFromDewPoint } from "../../thermo-cape";
import type { CoreModelKey, HybridModelSnapshot } from "../../weather-types";
import {
  computeStationSlopeWindProjection,
  resolveWmoStationSlopeDirDeg,
  WMO_STATION_SLOPE_DIR_DEG,
  type EmosDriverBetaTuple,
  type EmosHorizonSliceKey,
  type ProvinceCalibrationBundle as Wave4ProvinceCalibrationBundle,
  type SeasonalHorizonEmosSlice,
  type SlicePrecipCalibration
} from "../emos-weights";
import {
  normalizeSimplexWeights,
  type CalibrationTier,
  type HorizonBucket,
  type ProvinceCalibrationBundle as BaseProvinceCalibrationBundle,
  type ProvincePrecipEmosCell,
  type ProvinceTempEmosCell,
  type RegionalQcAndMosBounds,
  type SeasonBucket,
  type SimplexModelWeightMap
} from "../types";
import {
  resolveProvinceTargetMetadata,
  type ProvinceTargetPoint,
  type ResolvedProvinceTargetMetadata
} from "./province-cressman";
import {
  haversineDistanceKm,
  integrateProvinceVerticalDeltaC,
  type ProvinceEngineSpec,
  type ProvinceLiveVerticalProfile
} from "./province-vertical-profile";
import {
  computeRegimeGateFactor,
  resolveRegimeGatedBimodalCluster,
  type RegimeGatedBimodalResult,
  type TargetSynopticContext,
  type TrainingRegimeSummary
} from "./regime-bimodal-solver";

export type ProvinceMosTier =
  | CalibrationTier
  | "TIER_A_EMPIRICAL_WMO"
  | "TIER_B_DONOR_ALARO";

export type PartialModelSnapshot = Partial<HybridModelSnapshot>;

export type AnyProvinceCalibrationBundle =
  | Wave4ProvinceCalibrationBundle
  | BaseProvinceCalibrationBundle;

export interface ProvincePhysicalDriverValues {
  /** Clear-night radiative cooling index in [0, 1] (`d_rad` in 6-element EMOS & slot 0 in legacy 4-tuple) */
  radiativeClearNight?: number;
  /** Alias for training-exact clear-night radiative cooling index in [0, 1] */
  clearNightRadIndex?: number;
  /** Daytime shortwave solar heating index in [0, 1.2] (legacy 4-tuple compatibility) */
  solarHeating?: number;
  /** Cross-barrier / station-slope wind projection (`P_slope` in [-1.5, +1.5] or legacy projection) */
  foehnProjection?: number;
  /** Explicit training-scale upslope/Foehn projection `P_slope` in [-1.5, +1.5] */
  upslopeOrFoehnProj?: number;
  /** Onshore water-air temperature differential (legacy 4-tuple compatibility) */
  onshoreSstDeltaC?: number;
  /** Training-scale normalized wind speed `min(2.0, windMs / 6.0) - 0.5` in [-0.5, +1.5] */
  windSpeedNorm?: number;
  /** Training-scale normalized relative humidity `(rhPct - 60) / 40` in [-1.375, +1.0] */
  rhNorm?: number;
  /** Raw 10 m wind speed (km/h) for exact 6-driver construction */
  windSpeedKmh?: number | null;
  /** Raw 10 m wind speed (m/s) for exact 6-driver construction */
  windSpeedMs?: number | null;
  /** Raw 10 m or representative flow wind-from azimuth (0..360 deg) for `computeStationSlopeWindProjection` */
  windDirDeg?: number | null;
  /** Raw 2 m relative humidity (0..100%) for exact `rhNorm` & `clearNightRadIndex` */
  relHumidityPct?: number | null;
  /** Alias for 2 m relative humidity (0..100%) */
  rhPct?: number | null;
  /** Total cloud cover (0..100%) for training-exact `clearNightRadIndex` when explicit index is omitted */
  cloudCoverPct?: number | null;
  /** Solar elevation sine `sin(E)` in [-1, 1] for training-exact `clearNightRadIndex` */
  solarSinElevation?: number | null;
  /** Solar elevation angle `E` in degrees (-90..+90) for training-exact `clearNightRadIndex` */
  solarElevationDeg?: number | null;
  /** Already-applied external barrier Foehn warming (`stepBarrier.foehnTempDeltaC`, °C) for deduplication */
  externalFoehnDeltaC?: number | null;
}

export interface DirectProvinceMosPackage {
  tier: ProvinceMosTier;
  weights: Partial<SimplexModelWeightMap>;
  wmoStationId?: string | null;
  stationSlopeDirDeg?: number | null;
  interceptC?: number;
  diurnalHarmonicsC?: readonly [number, number, number, number];
  /**
   * Supports both:
   *  - 6-element Wave-4 training vector `[diurnalSin, diurnalCos, clearNightRadIndex, upslopeOrFoehnProj, windSpeedNorm, rhNorm]`
   *  - 4-element legacy tuple `[radiativeClearNight, solarHeating, foehnProjection, onshoreSstDelta]` or named map
   */
  betaDrivers?:
    | EmosDriverBetaTuple
    | readonly [number, number, number, number]
    | Partial<Record<keyof ProvincePhysicalDriverValues, number>>;
  driverBetasC?: readonly [number, number, number, number];
  maxResidualShiftC?: number;
  alaroBlendMaxWeight?: number;
  stationElevationM?: number;
  spreadBaseC2?: number;
  spreadScale?: number;
  precipCell?: Partial<ProvincePrecipEmosCell>;
  precipSlice?: Partial<SlicePrecipCalibration>;
  sampleHours?: number;
  windWeights?: Partial<SimplexModelWeightMap>;
  pressureWeights?: Partial<SimplexModelWeightMap>;
}

export interface EvaluateProvinceCalibratedHourInput {
  leadHours: number;
  localHour: number;
  month?: number; // 1..12 (for SeasonBucket resolution when `bundle` is provided)
  spec?: ProvinceEngineSpec;
  qcAndMos?: RegionalQcAndMosBounds;
  /** Either a full `ProvinceCalibrationBundle` or a direct `DirectProvinceMosPackage` */
  bundle?: AnyProvinceCalibrationBundle;
  mosPackage?: DirectProvinceMosPackage;
  tempSnapshot: PartialModelSnapshot;
  dewSnapshot?: PartialModelSnapshot;
  precipSnapshot?: PartialModelSnapshot;
  windSnapshot?: PartialModelSnapshot;
  pressureSnapshot?: PartialModelSnapshot;
  /** Physical drivers feeding Tier-A `betaDrivers` */
  drivers?: ProvincePhysicalDriverValues;
  /** Official MGM ALARO 4.5 km mesoscale hourly forecast hook (active on 0..72h) */
  mgmAlaroHourly?: {
    tempC?: number | null;
    rhPct?: number | null;
    windSpeedKmh?: number | null;
    isWet?: boolean | null;
  } | null;
  /** Target spatial metadata (resolved from `province-cressman` or raw `targetPoint`) for `gamma_0(r, r_0)` */
  targetMetadata?: ResolvedProvinceTargetMetadata | null;
  targetPoint?: ProvinceTargetPoint | null;
  distFromCenterKm?: number;
  centerElevationM?: number;
  centerSeaMaritimityIndex?: number;
  targetSeaMaritimityIndex?: number;
  targetSubBasinId?: string;
  centerSubBasinId?: string;
  basinCoupling?: number;
  stationSlopeDirDeg?: number | null;
  /** Already-applied external directional barrier Foehn warming (`stepBarrier.foehnTempDeltaC`, °C) */
  externalFoehnDeltaC?: number;
  /** Target elevation transport from calibration reference station elevation */
  targetElevationM?: number;
  referenceElevationM?: number;
  /** Optional native NWP model grid elevation (m) for double-count-free `deltaT_grid` correction */
  modelGridElevationM?: number;
  /** True when NWP `tempSnapshot` was already standard-lapse-adjusted (`-6.5°C/km`) from `modelGridElevationM` to `targetElevationM` */
  gridAlreadyLapseAdjustedToTarget?: boolean;
  verticalProfile?: ProvinceLiveVerticalProfile | null;
  lapseRateCPerKm?: number;
  /** Additional local microclimate offset (e.g. UHI, sea-breeze, directional Foehn) */
  microclimateOffsetC?: number;
  orographicPrecipMultiplier?: number;
  /** Live rolling Kalman-MOS model or explicit Kalman shift + synoptic regime gate inputs */
  liveKalmanMos?: KalmanMosModel | null;
  explicitKalmanShiftC?: number;
  trainingRegimeSummary?: TrainingRegimeSummary | null;
  targetSynopticContext?: TargetSynopticContext | null;
  /** Multi-center ensemble members for [0.45, 0.55] C^1 bimodal solver & spread calibration */
  ensembleTempMembersC?: readonly number[] | null;
  ensembleTempWeights?: readonly number[] | null;
  ensemblePopPct?: number | null;
  dProgDtTrendC?: number;
  /** Intraday live station origin residual for short-range AR(1) sensor anchoring (0..18h) */
  liveOriginResidualC?: number | null;
}

export interface ProvinceCalibratedHourResult {
  tier: "TIER_A_EMPIRICAL_WMO" | "TIER_B_DONOR_ALARO";
  temperatureC: number;
  simplexBackboneTempC: number;
  activeWeights: SimplexModelWeightMap;
  weightSum: number;
  activeModelCount: number;
  centerLocalityGamma: number;
  appliedInterceptC: number;
  appliedDriverShiftC: number;
  appliedGridElevationDeltaC: number;
  appliedAlaroBlendWeight: number;
  appliedKalmanShiftC: number;
  regimeGate: number;
  tempSigmaC: number;
  tempP10C: number;
  tempP90C: number;
  dewPointC: number | null;
  windSpeedKmh: number | null;
  pressureMslHpa: number | null;
  precipitationMm: number;
  precipProbabilityPct: number;
  effectiveOrographicPrecipMult: number;
  empiricalBayesPopShrinkageLambda: number;
  dryConsensusGate: number;
  bimodal: RegimeGatedBimodalResult | null;
}

export interface CenterToDistrictGammaInput {
  wmoStationId?: string | null;
  tier?: ProvinceMosTier;
  spec?: ProvinceEngineSpec;
  targetMetadata?: ResolvedProvinceTargetMetadata | null;
  targetPoint?: ProvinceTargetPoint | null;
  distHorizontalKm?: number;
  targetElevationM?: number;
  centerElevationM?: number;
  deltaElevationM?: number;
  targetSeaMaritimityIndex?: number;
  centerSeaMaritimityIndex?: number;
  deltaSeaMaritimity?: number;
  targetSubBasinId?: string;
  centerSubBasinId?: string;
  basinCoupling?: number;
}

export interface EmpiricalBayesPoPInput {
  pEffMmHr: number;
  wetModelFraction: number;
  leadHours: number;
  sliceKey?: EmosHorizonSliceKey;
  wmoStationId?: string | null;
  logisticIntercept?: number;
  logisticSlope?: number;
  wetFractionWeight?: number;
  sampleHours?: number;
  rawBrier?: number | null;
  calibratedBrier?: number | null;
  effectiveWetHours?: number;
  ensemblePopPct?: number | null;
  mgmAlaroIsWet?: boolean | null;
  alaroBlendWeight0To36h?: number;
}

export interface EmpiricalBayesPoPResult {
  popPct: number;
  rawLogisticProb: number;
  shrinkageLambda: number;
  effectiveWetHours: number;
  dryConsensusGate: number;
  regularizedTheta: readonly [number, number, number];
}

const ALL_CORE_MODEL_KEYS: readonly CoreModelKey[] = [
  "ecmwfIfs",
  "ecmwfAifs",
  "icon",
  "ukmo",
  "meteofrance",
  "gfs",
  "gem",
  "jma"
];

/** Horizontal e-folding scale (km) for center-station additive EMOS locality damping */
export const GAMMA_HORIZ_SCALE_KM = 38.0;
/** Vertical e-folding scale (m) for center-station additive EMOS locality damping */
export const GAMMA_VERT_SCALE_M = 420.0;
/** True-sea maritimity difference scale (`open_sea | inland_sea` only) for `gamma_0(r, r_0)` */
export const GAMMA_MARITIMITY_SCALE = 0.35;

/** Bühlmann-Fisher Empirical-Bayes logistic PoP priors & credibility constant (`K_EB = 35` wet hours) */
export const EMPIRICAL_BAYES_POP_PRIOR_SHORT: readonly [number, number, number] = [
  -2.85,
  3.2,
  2.1
];
export const EMPIRICAL_BAYES_POP_PRIOR_MED: readonly [number, number, number] = [
  -2.45,
  2.6,
  1.8
];
export const EMPIRICAL_BAYES_POP_K_WET_HOURS = 35.0;

/** Drizzle-protected C^1 Hermite power transform constants for `Q_MOS(P_eff)` */
export const QMOS_P_TRACE_MM_HR = 0.02;
export const QMOS_P_WET_MM_HR = 0.08;
export const QMOS_P_KNOT_MM_HR = 1.2;
export const QMOS_DRIZZLE_SLOPE_C0 = 0.35;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function roundClean(v: number, digits: number): number {
  const r = Number(v.toFixed(digits));
  return r === 0 ? 0 : r;
}

function hermiteSmoothstep01(u: number): number {
  const t = clamp(u, 0, 1);
  return t * t * (3 - 2 * t);
}

export function resolveSeasonBucket(month1To12: number): SeasonBucket {
  const m = clamp(Math.round(month1To12), 1, 12);
  if (m === 12 || m === 1 || m === 2) return "DJF";
  if (m >= 3 && m <= 5) return "MAM";
  if (m >= 6 && m <= 8) return "JJA";
  return "SON";
}

export function resolveHorizonBucket(leadHours: number): HorizonBucket {
  if (leadHours <= 42) return "d0_1";
  if (leadHours <= 108) return "d2_4";
  return "d5_7";
}

export function resolveEmosSliceHorizonKey(leadHours: number): EmosHorizonSliceKey {
  return leadHours <= 72 ? "short_0_72h" : "medium_73_240h";
}

function canonicalizeTier(
  rawTier: ProvinceMosTier | undefined
): "TIER_A_EMPIRICAL_WMO" | "TIER_B_DONOR_ALARO" {
  if (rawTier === "TIER_A_EMPIRICAL_WMO" || rawTier === "TIER_A_WMO") {
    return "TIER_A_EMPIRICAL_WMO";
  }
  return "TIER_B_DONOR_ALARO";
}

function lookupStationSlopeAzimuthDeg(
  explicitDeg: number | null | undefined,
  wmoStationId: string | null | undefined,
  specWmoId?: string | null
): number | null {
  if (isFiniteNum(explicitDeg)) {
    return ((explicitDeg % 360) + 360) % 360;
  }
  const fromPrimary = resolveWmoStationSlopeDirDeg(wmoStationId);
  if (fromPrimary !== null) return fromPrimary;
  if (specWmoId && Object.prototype.hasOwnProperty.call(WMO_STATION_SLOPE_DIR_DEG, specWmoId)) {
    return WMO_STATION_SLOPE_DIR_DEG[specWmoId];
  }
  return resolveWmoStationSlopeDirDeg(specWmoId);
}

/**
 * Equation (1): Center -> District Anisotropic Gaussian Locality Damping `gamma_0(r, r_0)`
 *
 *   - If `wmoStationId === null` or Tier-B (`TIER_B_DONOR_ALARO` / `TIER_B_DONOR_KALMAN`):
 *       gamma_0(r, r_0) === 0
 *   - For the 60 Tier-A WMO provinces:
 *       gamma_0(r, r_0) = C_basin * exp(-(d_H / 38.0)^2 - (|dz| / 420.0)^2 - (|dm_sea| / 0.35)^2)
 *
 * Note: Urban fraction difference `|du|` is strictly excluded from the exponent so metropolitan
 * intra-basin districts (e.g. İstanbul Şişli/Çekmeköy, Ankara Çankaya/Yenimahalle) preserve
 * full EMOS residual skill, while cross-topographic coastal-mountain or plateau-coast transitions
 * (e.g. Rize -> Çamlıhemşin/Ovit, Antalya -> Elmalı, Muğla -> Bodrum) damp below `0.04`.
 */
export function computeCenterToDistrictGamma(input: CenterToDistrictGammaInput): number {
  if (input.wmoStationId === null) {
    return 0;
  }
  if (input.tier !== undefined && canonicalizeTier(input.tier) === "TIER_B_DONOR_ALARO") {
    return 0;
  }

  let resolvedMeta: ResolvedProvinceTargetMetadata | null = input.targetMetadata ?? null;
  if (!resolvedMeta && input.spec && input.targetPoint) {
    resolvedMeta = resolveProvinceTargetMetadata(input.spec, input.targetPoint);
  }

  const dHorizontalKm = Math.max(
    0,
    isFiniteNum(input.distHorizontalKm)
      ? input.distHorizontalKm
      : resolvedMeta
        ? resolvedMeta.distFromPrimaryCenterKm
        : input.spec && input.targetPoint
          ? haversineDistanceKm(
              input.targetPoint.lat,
              input.targetPoint.lon,
              input.spec.primaryCenter.lat,
              input.spec.primaryCenter.lon
            )
          : 0
  );

  const centerElevM = isFiniteNum(input.centerElevationM)
    ? input.centerElevationM
    : input.spec?.primaryCenter.demVerifiedElevationM;
  const targetElevM = isFiniteNum(input.targetElevationM)
    ? input.targetElevationM
    : resolvedMeta?.elevationM ?? input.targetPoint?.elevationM;

  const deltaElevM = isFiniteNum(input.deltaElevationM)
    ? Math.abs(input.deltaElevationM)
    : isFiniteNum(targetElevM) && isFiniteNum(centerElevM)
      ? Math.abs(targetElevM - centerElevM)
      : 0;

  const centerSeaM = isFiniteNum(input.centerSeaMaritimityIndex)
    ? clamp(input.centerSeaMaritimityIndex, 0, 1)
    : resolvedMeta?.centerSeaMaritimityIndex;
  const targetSeaM = isFiniteNum(input.targetSeaMaritimityIndex)
    ? clamp(input.targetSeaMaritimityIndex, 0, 1)
    : resolvedMeta?.targetSeaMaritimityIndex;

  const deltaSeaMaritimity = isFiniteNum(input.deltaSeaMaritimity)
    ? clamp(Math.abs(input.deltaSeaMaritimity), 0, 1)
    : isFiniteNum(targetSeaM) && isFiniteNum(centerSeaM)
      ? Math.abs(targetSeaM - centerSeaM)
      : 0;

  let cBasin = 1.0;
  if (isFiniteNum(input.basinCoupling)) {
    cBasin = clamp(input.basinCoupling, 0, 1);
  } else if (input.spec) {
    const centerSubBasin = input.centerSubBasinId ?? input.spec.primaryCenter.subBasinId;
    const targetSubBasin = input.targetSubBasinId ?? resolvedMeta?.subBasinId;
    if (centerSubBasin && targetSubBasin && targetSubBasin !== centerSubBasin) {
      const forward = input.spec.barrierCouplingMatrix[centerSubBasin]?.[targetSubBasin];
      const reverse = input.spec.barrierCouplingMatrix[targetSubBasin]?.[centerSubBasin];
      const rawCoup = isFiniteNum(forward) ? forward : isFiniteNum(reverse) ? reverse : 1.0;
      cBasin = clamp(rawCoup, 0, 1);
    }
  }

  const horTerm = (dHorizontalKm / GAMMA_HORIZ_SCALE_KM) ** 2;
  const vertTerm = (deltaElevM / GAMMA_VERT_SCALE_M) ** 2;
  const seaTerm = (deltaSeaMaritimity / GAMMA_MARITIMITY_SCALE) ** 2;

  return clamp(cBasin * Math.exp(-horTerm - vertTerm - seaTerm), 0, 1);
}

/**
 * Computes strictly non-negative simplex weights over the currently available finite models
 * in `snapshot`, guaranteeing exact convex combination (`w_m >= 0` and `sum(w_m) === 1.0`)
 * for scale-equivariance across all extreme temperatures (`-45°C` to `+52°C`).
 */
export function evaluateSimplexCombination(
  snapshot: PartialModelSnapshot,
  rawWeights: Partial<SimplexModelWeightMap>
): {
  value: number | null;
  weights: SimplexModelWeightMap;
  weightSum: number;
  activeCount: number;
  weightedStd: number;
} {
  const availableKeys = ALL_CORE_MODEL_KEYS.filter((k) => isFiniteNum(snapshot[k]));
  if (availableKeys.length === 0) {
    const fallbackW = normalizeSimplexWeights(rawWeights);
    return {
      value: null,
      weights: fallbackW,
      weightSum: 1,
      activeCount: 0,
      weightedStd: 0
    };
  }

  const weights = normalizeSimplexWeights(rawWeights, availableKeys);
  let mean = 0;
  let weightSum = 0;
  for (const k of availableKeys) {
    const w = weights[k];
    mean += w * (snapshot[k] as number);
    weightSum += w;
  }

  let variance = 0;
  for (const k of availableKeys) {
    const diff = (snapshot[k] as number) - mean;
    variance += weights[k] * diff * diff;
  }

  return {
    value: mean,
    weights,
    weightSum,
    activeCount: availableKeys.length,
    weightedStd: Math.sqrt(Math.max(0, variance))
  };
}

function resolveRepresentativeWindMs(
  drivers: ProvincePhysicalDriverValues | undefined,
  windSnapshot: PartialModelSnapshot | undefined
): number | null {
  if (drivers && isFiniteNum(drivers.windSpeedMs)) {
    return Math.max(0, drivers.windSpeedMs);
  }
  if (drivers && isFiniteNum(drivers.windSpeedKmh)) {
    return Math.max(0, drivers.windSpeedKmh) / 3.6;
  }
  if (windSnapshot) {
    if (isFiniteNum(windSnapshot.ecmwfIfs)) {
      return Math.max(0, windSnapshot.ecmwfIfs) / 3.6;
    }
    const vals = ALL_CORE_MODEL_KEYS.map((k) => windSnapshot[k])
      .filter((v): v is number => isFiniteNum(v))
      .map((v) => Math.max(0, v))
      .sort((a, b) => a - b);
    if (vals.length > 0) {
      const mid = Math.floor(vals.length / 2);
      const medKmh =
        vals.length % 2 === 1 ? vals[mid] : 0.5 * (vals[mid - 1] + vals[mid]);
      return medKmh / 3.6;
    }
  }
  return null;
}

function resolveRepresentativeRhPct(params: {
  drivers?: ProvincePhysicalDriverValues;
  simplexBackboneTempC: number;
  dewSnapshot?: PartialModelSnapshot;
  tempWeights: SimplexModelWeightMap;
  leadHours: number;
  mgmAlaroRhPct?: number | null;
}): number | null {
  const { drivers, simplexBackboneTempC, dewSnapshot, tempWeights, leadHours, mgmAlaroRhPct } =
    params;
  if (drivers && isFiniteNum(drivers.relHumidityPct)) {
    return clamp(drivers.relHumidityPct, 5, 100);
  }
  if (drivers && isFiniteNum(drivers.rhPct)) {
    return clamp(drivers.rhPct, 5, 100);
  }
  if (dewSnapshot) {
    const dewComb = evaluateSimplexCombination(dewSnapshot, tempWeights);
    if (dewComb.value !== null) {
      return clamp(relativeHumidityFromDewPoint(simplexBackboneTempC, dewComb.value), 5, 100);
    }
  }
  if (leadHours <= 72 && isFiniteNum(mgmAlaroRhPct)) {
    return clamp(mgmAlaroRhPct, 5, 100);
  }
  return null;
}

/**
 * Equation (2A): Constructs the exact 6-element physical driver vector matching
 * `scripts/calibrate-tr80-honest-wmo.mjs` (`lines 1235-1265`):
 *   [diurnalSin, diurnalCos, clearNightRadIndex, upslopeOrFoehnProj, windSpeedNorm, rhNorm]
 */
export function buildTrainingAlignedSixDriverVector(params: {
  localHour: number;
  drivers?: ProvincePhysicalDriverValues;
  windSnapshot?: PartialModelSnapshot;
  dewSnapshot?: PartialModelSnapshot;
  simplexBackboneTempC: number;
  tempWeights: SimplexModelWeightMap;
  stationSlopeDirDeg: number | null;
  leadHours: number;
  mgmAlaroRhPct?: number | null;
}): EmosDriverBetaTuple {
  const localH = ((params.localHour % 24) + 24) % 24;
  const d = params.drivers;

  const diurnalSin = Math.sin((2 * Math.PI * localH) / 24);
  const diurnalCos = Math.cos((2 * Math.PI * localH) / 24);

  const windMs = resolveRepresentativeWindMs(d, params.windSnapshot);

  let clearNightRadIndex = 0;
  if (d && isFiniteNum(d.clearNightRadIndex)) {
    clearNightRadIndex = clamp(d.clearNightRadIndex, 0, 1);
  } else if (d && isFiniteNum(d.radiativeClearNight)) {
    clearNightRadIndex = clamp(d.radiativeClearNight, 0, 1);
  } else if (d && (isFiniteNum(d.solarSinElevation) || isFiniteNum(d.solarElevationDeg))) {
    const sinE = isFiniteNum(d.solarSinElevation)
      ? clamp(d.solarSinElevation, -1, 1)
      : Math.sin((clamp(d.solarElevationDeg!, -90, 90) * Math.PI) / 180);
    if (sinE < 0) {
      const cloudFrac = clamp((d.cloudCoverPct ?? 40) / 100, 0, 1);
      const effWindMs = windMs ?? 2.4;
      const calmFactor = 1 / Math.sqrt(1 + (effWindMs / 2.4) ** 2);
      clearNightRadIndex = clamp(
        Math.min(1, -sinE * 1.4) * (1 - 0.8 * cloudFrac * cloudFrac) * calmFactor,
        0,
        1
      );
    }
  }

  let upslopeOrFoehnProj = 0;
  if (d && isFiniteNum(d.upslopeOrFoehnProj)) {
    upslopeOrFoehnProj = clamp(d.upslopeOrFoehnProj, -1.5, 1.5);
  } else if (
    d &&
    isFiniteNum(d.windDirDeg) &&
    params.stationSlopeDirDeg !== null &&
    windMs !== null
  ) {
    upslopeOrFoehnProj = computeStationSlopeWindProjection(
      windMs,
      d.windDirDeg,
      params.stationSlopeDirDeg
    );
  } else if (d && isFiniteNum(d.foehnProjection)) {
    upslopeOrFoehnProj = clamp(d.foehnProjection, -1.5, 1.5);
  }

  let windSpeedNorm = 0;
  if (d && isFiniteNum(d.windSpeedNorm)) {
    windSpeedNorm = clamp(d.windSpeedNorm, -0.5, 1.5);
  } else if (windMs !== null) {
    windSpeedNorm = Math.min(2.0, Math.max(0, windMs) / 6.0) - 0.5;
  }

  let rhNorm = 0;
  if (d && isFiniteNum(d.rhNorm)) {
    rhNorm = clamp(d.rhNorm, -1.375, 1.0);
  } else {
    const rhPct = resolveRepresentativeRhPct({
      drivers: d,
      simplexBackboneTempC: params.simplexBackboneTempC,
      dewSnapshot: params.dewSnapshot,
      tempWeights: params.tempWeights,
      leadHours: params.leadHours,
      mgmAlaroRhPct: params.mgmAlaroRhPct
    });
    if (rhPct !== null) {
      rhNorm = (rhPct - 60.0) / 40.0;
    }
  }

  return [
    diurnalSin,
    diurnalCos,
    clearNightRadIndex,
    upslopeOrFoehnProj,
    windSpeedNorm,
    rhNorm
  ];
}

/**
 * Equation (2B): Evaluates the 6-element `betaDrivers` residual shift with the
 * Foehn Double-Counting Shield (`max(0, 1 - externalFoehnDeltaC / 2.0)` whenever
 * `externalFoehnDeltaC > 0.25` and `beta_slope * P_slope > 0`).
 */
export function evaluateSixElementDriverLinearTermC(params: {
  betaDrivers: EmosDriverBetaTuple;
  driverVector: EmosDriverBetaTuple;
  externalFoehnDeltaC?: number;
}): number {
  const { betaDrivers, driverVector } = params;
  const extFoehnC = Math.max(0, params.externalFoehnDeltaC ?? 0);

  let slopeTermC = betaDrivers[3] * driverVector[3];
  if (extFoehnC > 0.25 && slopeTermC > 0) {
    slopeTermC *= Math.max(0, 1 - extFoehnC / 2.0);
  }

  return (
    betaDrivers[0] * driverVector[0] +
    betaDrivers[1] * driverVector[1] +
    betaDrivers[2] * driverVector[2] +
    slopeTermC +
    betaDrivers[4] * driverVector[4] +
    betaDrivers[5] * driverVector[5]
  );
}

function computeLegacyFourDriverLinearTermC(
  drivers: ProvincePhysicalDriverValues | undefined,
  betaTuple: readonly [number, number, number, number] | undefined,
  betaNamed:
    | readonly [number, number, number, number]
    | Partial<Record<keyof ProvincePhysicalDriverValues, number>>
    | undefined,
  externalFoehnDeltaC: number
): number {
  if (!drivers) return 0;
  const x0 = clamp(drivers.radiativeClearNight ?? drivers.clearNightRadIndex ?? 0, -1, 2);
  const x1 = clamp(drivers.solarHeating ?? 0, -1, 2);
  const x2 = clamp(drivers.foehnProjection ?? drivers.upslopeOrFoehnProj ?? 0, -15, 25);
  const x3 = clamp(drivers.onshoreSstDeltaC ?? 0, -25, 25);

  const dampPositiveFoehn = (term: number) =>
    externalFoehnDeltaC > 0.25 && term > 0
      ? term * Math.max(0, 1 - externalFoehnDeltaC / 2.0)
      : term;

  if (Array.isArray(betaNamed)) {
    return (
      betaNamed[0] * x0 +
      betaNamed[1] * x1 +
      dampPositiveFoehn(betaNamed[2] * x2) +
      betaNamed[3] * x3
    );
  }
  if (betaNamed && typeof betaNamed === "object") {
    const map = betaNamed as Partial<Record<keyof ProvincePhysicalDriverValues, number>>;
    return (
      (map.radiativeClearNight ?? 0) * x0 +
      (map.solarHeating ?? 0) * x1 +
      dampPositiveFoehn((map.foehnProjection ?? 0) * x2) +
      (map.onshoreSstDeltaC ?? 0) * x3
    );
  }
  if (betaTuple) {
    return (
      betaTuple[0] * x0 +
      betaTuple[1] * x1 +
      dampPositiveFoehn(betaTuple[2] * x2) +
      betaTuple[3] * x3
    );
  }
  return 0;
}

/**
 * Equation (3): Unit-Consistent Kilometer Orographic Precipitation Multiplier `M_eff`
 *
 *   dz_km = (z_target - z_center) / 1000
 *   M_eff = clamp_[0.18, 2.35]( M_barrier * clamp_[0.78, 1.45](1 + alpha_hypso * dz_km) )
 *
 * `orographicAlpha` (`alpha_hypso`) is strictly per-kilometer (never multiplied by raw meters or
 * directly onto `M_barrier`; enclosed rain-shadow troughs with `orographicAlpha === 0` such as
 * Iğdır `TR-76` evaluate cleanly to `1.0`).
 */
export function computeOrographicPrecipMultiplierMeff(params: {
  barrierMultiplier?: number;
  orographicAlpha?: number;
  targetElevationM: number;
  centerElevationM: number;
}): number {
  const mBarrier = isFiniteNum(params.barrierMultiplier) ? params.barrierMultiplier : 1.0;
  const alphaHypso = isFiniteNum(params.orographicAlpha)
    ? clamp(params.orographicAlpha, -0.5, 0.6)
    : 0.0;
  const dzKm = (params.targetElevationM - params.centerElevationM) / 1000.0;
  const hypsoMult = clamp(1.0 + alphaHypso * dzKm, 0.78, 1.45);
  return clamp(mBarrier * hypsoMult, 0.18, 2.35);
}

/**
 * Equation (4): Bühlmann-Fisher Empirical-Bayes Regularized Logistic PoP + Dry Consensus Gate `g_dry`
 *
 * Regularizes small-sample summer/arid logistic coefficients (`logisticIntercept`, `logisticSlope`,
 * `wetFractionWeight`) toward horizon-aware priors (`theta_prior,short = (-2.85, 3.20, 2.10)`,
 * `theta_prior,med = (-2.45, 2.60, 1.80)`) with credibility constant `K_EB = 35.0` effective wet
 * hours. Applies a C^1 dry-consensus gate `g_dry` that prevents phantom `20%+` PoP when
 * `P_eff < 0.03 mm/h` and `wetModelFraction === 0`, while allowing frontal and orographic storms
 * to reach `80-98%`.
 */
export function computeEmpiricalBayesProvincePoP(
  input: EmpiricalBayesPoPInput
): EmpiricalBayesPoPResult {
  const pEff = Math.max(0, isFiniteNum(input.pEffMmHr) ? input.pEffMmHr : 0);
  const wetFrac = clamp(isFiniteNum(input.wetModelFraction) ? input.wetModelFraction : 0, 0, 1);
  const sliceKey = input.sliceKey ?? resolveEmosSliceHorizonKey(input.leadHours);
  const prior =
    sliceKey === "short_0_72h"
      ? EMPIRICAL_BAYES_POP_PRIOR_SHORT
      : EMPIRICAL_BAYES_POP_PRIOR_MED;

  const rawTheta0 = isFiniteNum(input.logisticIntercept) ? input.logisticIntercept : prior[0];
  const rawTheta1 = isFiniteNum(input.logisticSlope) ? input.logisticSlope : prior[1];
  const rawTheta2 = isFiniteNum(input.wetFractionWeight) ? input.wetFractionWeight : prior[2];

  let nWetEff = 0;
  if (isFiniteNum(input.effectiveWetHours)) {
    nWetEff = Math.max(0, input.effectiveWetHours);
  } else if (
    input.wmoStationId !== null &&
    isFiniteNum(input.sampleHours) &&
    input.sampleHours > 0 &&
    isFiniteNum(input.rawBrier) &&
    input.rawBrier > 0
  ) {
    const cvGainPenalty =
      isFiniteNum(input.calibratedBrier) && input.calibratedBrier >= input.rawBrier - 1e-6
        ? 0.65
        : 1.0;
    nWetEff = Math.max(0, input.sampleHours * input.rawBrier * cvGainPenalty);
  } else if (
    input.wmoStationId === null &&
    (Math.abs(rawTheta0 - -2.85) > 0.05 || Math.abs(rawTheta1 - 3.2) > 0.25)
  ) {
    // Bespoke donor-convex-blended Tier-B precipitation calibration (e.g. TR-75 Ardahan, TR-76 Iğdır)
    nWetEff = 14.0;
  }

  const lambdaEb = nWetEff / (nWetEff + EMPIRICAL_BAYES_POP_K_WET_HOURS);
  const regTheta: readonly [number, number, number] = [
    lambdaEb * rawTheta0 + (1 - lambdaEb) * prior[0],
    Math.max(0.4, lambdaEb * rawTheta1 + (1 - lambdaEb) * prior[1]),
    Math.max(0.2, lambdaEb * rawTheta2 + (1 - lambdaEb) * prior[2])
  ];

  const z = clamp(
    regTheta[0] + regTheta[1] * Math.sqrt(pEff) + regTheta[2] * wetFrac,
    -12,
    12
  );
  const rawLogisticProb = 1 / (1 + Math.exp(-z));
  let popPct = rawLogisticProb * 100;

  if (isFiniteNum(input.ensemblePopPct)) {
    const ensW = clamp(0.22 + (Math.max(0, input.leadHours) / 168) * 0.36, 0.22, 0.58);
    popPct = (1 - ensW) * popPct + ensW * clamp(input.ensemblePopPct, 0, 100);
  }

  const alaroActive =
    input.leadHours <= 36 && input.mgmAlaroIsWet !== null && input.mgmAlaroIsWet !== undefined;
  if (alaroActive) {
    const alaroNudge = clamp(input.alaroBlendWeight0To36h ?? 0.16, 0, 0.5) * 50;
    popPct = input.mgmAlaroIsWet
      ? Math.min(98, popPct + alaroNudge)
      : Math.max(0, popPct - alaroNudge * 0.65);
  }

  // Smooth C^1 Dry-Consensus Gate g_dry:
  // Blocks phantom >=20% PoP when P_eff < 0.03 mm/h and wetModelFraction === 0,
  // while rapidly opening to 1.0 as soon as models indicate genuine precipitation.
  const uPrecip = hermiteSmoothstep01((pEff - 0.025) / 0.135);
  const uWetVote = hermiteSmoothstep01(wetFrac / 0.18);
  let dryConsensusGate = 1 - (1 - uPrecip) * (1 - uWetVote);
  if (alaroActive && input.mgmAlaroIsWet === true) {
    dryConsensusGate = Math.max(dryConsensusGate, 0.85);
  }

  const gatedPopPct = Math.round(clamp(popPct * dryConsensusGate, 0, 98));

  return {
    popPct: gatedPopPct === 0 ? 0 : gatedPopPct,
    rawLogisticProb,
    shrinkageLambda: roundClean(lambdaEb, 4),
    effectiveWetHours: roundClean(nWetEff, 2),
    dryConsensusGate: roundClean(dryConsensusGate, 4),
    regularizedTheta: regTheta
  };
}

/**
 * Equation (5): Drizzle-Protected C^1 Cubic Hermite Power Transform `Q_MOS(P_eff)`
 *
 *   - `P_eff <= 0.02 mm/h` => `0`
 *   - `[0.02, P_wet = 0.08]`: C^1 smoothstep onset into cubic Hermite `H(P_eff)`
 *   - `[0, P_knot = 1.20 mm/h]`: Cubic Hermite `H(P_eff)` with `H(0) = 0`, `H'(0) = c_0 = 0.35`,
 *     `H(P_knot) = P_knot`, `H'(P_knot) = eta`, preventing `x^eta` (`eta < 1`) from inflating
 *     `0.05 mm/h` trace drizzle into `0.16 mm/h`.
 *   - `P_eff > P_knot`: Smoothly joins `P_knot * (P_eff / P_knot)^eta` with exact C^1 continuity
 *     in both value (`P_knot`) and slope (`eta`).
 */
export function computeHermiteProtectedQmosMmHr(
  pEffMmHr: number,
  powerEta = 1.0
): number {
  if (!isFiniteNum(pEffMmHr) || pEffMmHr <= QMOS_P_TRACE_MM_HR) {
    return 0;
  }
  const eta = clamp(isFiniteNum(powerEta) ? powerEta : 1.0, 0.55, 1.35);

  if (pEffMmHr > QMOS_P_KNOT_MM_HR) {
    return QMOS_P_KNOT_MM_HR * Math.pow(pEffMmHr / QMOS_P_KNOT_MM_HR, eta);
  }

  const t = pEffMmHr / QMOS_P_KNOT_MM_HR;
  const t2 = t * t;
  const t3 = t2 * t;

  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const hermiteVal =
    QMOS_P_KNOT_MM_HR * (h10 * QMOS_DRIZZLE_SLOPE_C0 + h01 + h11 * eta);

  if (pEffMmHr < QMOS_P_WET_MM_HR) {
    const s = (pEffMmHr - QMOS_P_TRACE_MM_HR) / (QMOS_P_WET_MM_HR - QMOS_P_TRACE_MM_HR);
    return hermiteSmoothstep01(s) * Math.max(0, hermiteVal);
  }

  return Math.max(0, hermiteVal);
}

interface NestedSliceTempCompat {
  readonly weights?: SimplexModelWeightMap;
  readonly intercept?: number;
  readonly interceptC?: number;
  readonly betaDrivers?: EmosDriverBetaTuple;
  readonly maxResidualShiftC?: number;
  readonly spreadBaseC2?: number;
  readonly spreadScale?: number;
}

function extractWave4Slice(
  bundle: AnyProvinceCalibrationBundle,
  season: SeasonBucket,
  sliceKey: EmosHorizonSliceKey
): (SeasonalHorizonEmosSlice & { readonly temp?: NestedSliceTempCompat }) | null {
  if ("slices" in bundle && bundle.slices?.[season]?.[sliceKey]) {
    return bundle.slices[season][sliceKey] as SeasonalHorizonEmosSlice & {
      readonly temp?: NestedSliceTempCompat;
    };
  }
  return null;
}

function integrateElevationSpanC(
  fromElevM: number,
  toElevM: number,
  verticalProfile: ProvinceLiveVerticalProfile | null | undefined,
  lapseRateCPerKm: number | undefined
): number {
  if (Math.abs(toElevM - fromElevM) < 1) {
    return 0;
  }
  if (verticalProfile) {
    return integrateProvinceVerticalDeltaC(fromElevM, toElevM, verticalProfile);
  }
  const lapsePerKm = lapseRateCPerKm ?? -6.2;
  return lapsePerKm * ((toElevM - fromElevM) / 1000);
}

/**
 * Evaluates a single calibrated forecast hour across any of the 80 non-Bursa provinces.
 */
export function evaluateProvinceCalibratedHour(
  input: EvaluateProvinceCalibratedHourInput
): ProvinceCalibratedHourResult {
  const leadHours = Math.max(0, input.leadHours);
  const localH = ((input.localHour % 24) + 24) % 24;
  const season = resolveSeasonBucket(input.month ?? 11);
  const horizon = resolveHorizonBucket(leadHours);
  const sliceKey = resolveEmosSliceHorizonKey(leadHours);

  const bounds: RegionalQcAndMosBounds = input.qcAndMos ??
    input.spec?.qcAndMosBounds ?? {
      minPlausibleTempC: -48,
      maxPlausibleTempC: 52,
      minPlausibleMslpHpa: 955,
      maxPlausibleMslpHpa: 1068,
      kalmanTempBiasCapC: 6.5
    };

  let resolvedTargetMeta: ResolvedProvinceTargetMetadata | null = input.targetMetadata ?? null;
  if (!resolvedTargetMeta && input.spec && input.targetPoint) {
    resolvedTargetMeta = resolveProvinceTargetMetadata(input.spec, input.targetPoint);
  }

  let resolvedTier: "TIER_A_EMPIRICAL_WMO" | "TIER_B_DONOR_ALARO" = "TIER_B_DONOR_ALARO";
  let resolvedWmoStationId: string | null | undefined = undefined;
  let resolvedSlopeDirDeg: number | null = null;
  let rawTempWeights: Partial<SimplexModelWeightMap> = {
    ecmwfIfs: 0.26,
    ecmwfAifs: 0.2,
    icon: 0.22,
    ukmo: 0.1,
    meteofrance: 0.1,
    gfs: 0.04,
    gem: 0.04,
    jma: 0.04
  };
  let rawInterceptC = 0;
  let sixElementBetas: EmosDriverBetaTuple | null = null;
  let diurnalHarmonics: readonly [number, number, number, number] = [0, 0, 0, 0];
  let tupleBetas: readonly [number, number, number, number] | undefined;
  let namedBetas:
    | readonly [number, number, number, number]
    | Partial<Record<keyof ProvincePhysicalDriverValues, number>>
    | undefined;
  let maxResidualShiftC = 2.8;
  let alaroMaxWeight = 0.24;
  let refStationElevM =
    input.referenceElevationM ?? input.spec?.primaryCenter.demVerifiedElevationM ?? 100;
  let spreadBaseC2 = 0.55;
  let spreadScale = 1.08;
  let precipCell: ProvincePrecipEmosCell | undefined;
  let precipSlice: Partial<SlicePrecipCalibration> | undefined;
  let sliceSampleHours = 0;
  let windWeights: Partial<SimplexModelWeightMap> | undefined;
  let pressureWeights: Partial<SimplexModelWeightMap> | undefined;

  if (input.mosPackage) {
    const pkg = input.mosPackage;
    resolvedTier = canonicalizeTier(pkg.tier);
    resolvedWmoStationId = pkg.wmoStationId;
    resolvedSlopeDirDeg = lookupStationSlopeAzimuthDeg(
      input.stationSlopeDirDeg ?? pkg.stationSlopeDirDeg,
      pkg.wmoStationId,
      input.spec?.primaryCenter.wmoId
    );
    rawTempWeights = pkg.weights;
    rawInterceptC = pkg.interceptC ?? 0;
    diurnalHarmonics = pkg.diurnalHarmonicsC ?? [0, 0, 0, 0];
    tupleBetas = pkg.driverBetasC;
    if (Array.isArray(pkg.betaDrivers) && pkg.betaDrivers.length === 6) {
      sixElementBetas = pkg.betaDrivers as unknown as EmosDriverBetaTuple;
    } else {
      namedBetas = pkg.betaDrivers as
        | readonly [number, number, number, number]
        | Partial<Record<keyof ProvincePhysicalDriverValues, number>>
        | undefined;
    }
    maxResidualShiftC = Math.max(
      0,
      pkg.maxResidualShiftC ?? (resolvedTier === "TIER_A_EMPIRICAL_WMO" ? 3.2 : 1.8)
    );
    alaroMaxWeight = clamp(
      pkg.alaroBlendMaxWeight ?? (resolvedTier === "TIER_B_DONOR_ALARO" ? 0.24 : 0.12),
      0,
      0.5
    );
    if (isFiniteNum(pkg.stationElevationM)) refStationElevM = pkg.stationElevationM;
    if (isFiniteNum(pkg.spreadBaseC2)) spreadBaseC2 = Math.max(0.05, pkg.spreadBaseC2);
    if (isFiniteNum(pkg.spreadScale)) spreadScale = Math.max(0.1, pkg.spreadScale);
    if (pkg.precipCell) {
      precipCell = {
        weights: normalizeSimplexWeights(pkg.precipCell.weights ?? rawTempWeights),
        wetThresholdMmHr: pkg.precipCell.wetThresholdMmHr ?? 0.2,
        orographicAlpha: pkg.precipCell.orographicAlpha ?? 0.0,
        powerEta: pkg.precipCell.powerEta ?? 1.0,
        alaroBlendWeight0To36h: pkg.precipCell.alaroBlendWeight0To36h ?? 0.18
      };
    }
    precipSlice = pkg.precipSlice;
    sliceSampleHours = pkg.sampleHours ?? 0;
    windWeights = pkg.windWeights;
    pressureWeights = pkg.pressureWeights;
  } else if (input.bundle) {
    const b = input.bundle;
    resolvedTier = canonicalizeTier(
      "tier" in b && b.tier ? b.tier : b.calibrationTier
    );
    resolvedWmoStationId = b.wmoStationId;
    resolvedSlopeDirDeg = lookupStationSlopeAzimuthDeg(
      input.stationSlopeDirDeg ?? b.stationSlopeDirDeg,
      b.wmoStationId,
      input.spec?.primaryCenter.wmoId
    );
    alaroMaxWeight = clamp(
      "alaroAnchorWeight0to72h" in b && isFiniteNum(b.alaroAnchorWeight0to72h)
        ? b.alaroAnchorWeight0to72h
        : resolvedTier === "TIER_B_DONOR_ALARO"
          ? 0.24
          : 0.12,
      0,
      0.5
    );
    refStationElevM = input.referenceElevationM ?? b.stationElevationM;
    precipCell = b.precipitation[season];
    windWeights = b.windWeights;
    pressureWeights = b.pressureWeights;

    const wave4Slice = extractWave4Slice(b, season, sliceKey);
    if (wave4Slice) {
      const nestedTemp = wave4Slice.temp;
      rawTempWeights = nestedTemp?.weights ?? wave4Slice.weights;
      rawInterceptC =
        nestedTemp?.intercept ?? nestedTemp?.interceptC ?? wave4Slice.intercept;
      sixElementBetas = nestedTemp?.betaDrivers ?? wave4Slice.betaDrivers;
      maxResidualShiftC = Math.max(
        0,
        nestedTemp?.maxResidualShiftC ?? wave4Slice.maxResidualShiftC
      );
      spreadBaseC2 = Math.max(
        0.05,
        nestedTemp?.spreadBaseC2 ?? wave4Slice.spreadBaseC2
      );
      spreadScale = Math.max(0.1, nestedTemp?.spreadScale ?? wave4Slice.spreadScale);
      precipSlice = wave4Slice.precip;
      sliceSampleHours = wave4Slice.verification?.sampleHours ?? 0;
    } else {
      const tempCell: ProvinceTempEmosCell = b.temperature[season][horizon];
      rawTempWeights = tempCell.weights;
      rawInterceptC = tempCell.interceptC;
      diurnalHarmonics = tempCell.diurnalHarmonicsC;
      tupleBetas = tempCell.driverBetasC;
      maxResidualShiftC = resolvedTier === "TIER_A_EMPIRICAL_WMO" ? 3.2 : 0;
      spreadBaseC2 = Math.max(0.05, tempCell.spreadBaseC2);
      spreadScale = Math.max(0.1, tempCell.spreadScale);
      sliceSampleHours = tempCell.sampleHours;
    }
  } else if (input.spec) {
    resolvedTier = canonicalizeTier(input.spec.calibrationTier);
    resolvedSlopeDirDeg = lookupStationSlopeAzimuthDeg(
      input.stationSlopeDirDeg,
      null,
      input.spec.primaryCenter.wmoId
    );
    alaroMaxWeight = resolvedTier === "TIER_B_DONOR_ALARO" ? 0.24 : 0.12;
  }

  // 1. Scale-Equivariant Non-Negative Simplex Combination (sum(w_m) === 1.000000)
  const tempSimplex = evaluateSimplexCombination(input.tempSnapshot, rawTempWeights);
  const simplexBackboneTempC = tempSimplex.value ?? 15.0;

  // Resolve target & center elevations for `gamma_0(r, r_0)`, vertical transport, and `M_eff`
  const targetElevM =
    resolvedTargetMeta?.elevationM ??
    input.targetPoint?.elevationM ??
    input.targetElevationM ??
    refStationElevM;

  const hasSpatialOrElevTarget =
    resolvedTargetMeta !== null ||
    input.targetPoint !== undefined ||
    isFiniteNum(input.distFromCenterKm) ||
    isFiniteNum(input.targetElevationM) ||
    isFiniteNum(input.centerElevationM) ||
    isFiniteNum(input.targetSeaMaritimityIndex) ||
    isFiniteNum(input.centerSeaMaritimityIndex);

  const centerElevForLocalityM = isFiniteNum(input.centerElevationM)
    ? input.centerElevationM
    : isFiniteNum(input.referenceElevationM) &&
        isFiniteNum(input.targetElevationM) &&
        Math.abs(input.targetElevationM - input.referenceElevationM) >= 1
      ? input.referenceElevationM
      : input.spec?.primaryCenter.demVerifiedElevationM ??
        input.bundle?.stationElevationM ??
        refStationElevM;

  // 2. Center -> District Anisotropic Gaussian Locality Damping `gamma_0(r, r_0)`
  //    & Exact 6-Element `betaDrivers` + Foehn Double-Counting Shield
  const centerLocalityGamma =
    resolvedTier === "TIER_B_DONOR_ALARO" || resolvedWmoStationId === null
      ? 0
      : hasSpatialOrElevTarget
        ? computeCenterToDistrictGamma({
            wmoStationId: resolvedWmoStationId,
            tier: resolvedTier,
            spec: input.spec,
            targetMetadata: resolvedTargetMeta,
            targetPoint: input.targetPoint,
            distHorizontalKm: input.distFromCenterKm,
            targetElevationM: targetElevM,
            centerElevationM: centerElevForLocalityM,
            targetSeaMaritimityIndex: input.targetSeaMaritimityIndex,
            centerSeaMaritimityIndex: input.centerSeaMaritimityIndex,
            targetSubBasinId: input.targetSubBasinId,
            centerSubBasinId: input.centerSubBasinId,
            basinCoupling: input.basinCoupling
          })
        : 1.0;

  const externalFoehnDeltaC = Math.max(
    0,
    isFiniteNum(input.externalFoehnDeltaC)
      ? input.externalFoehnDeltaC
      : isFiniteNum(input.drivers?.externalFoehnDeltaC)
        ? input.drivers!.externalFoehnDeltaC!
        : 0
  );

  let appliedInterceptC = 0;
  let appliedDriverShiftC = 0;
  let totalEmosResidualC = 0;

  if (centerLocalityGamma > 0 && maxResidualShiftC > 0) {
    const centerClampedInterceptC = clamp(
      rawInterceptC,
      -maxResidualShiftC,
      maxResidualShiftC
    );

    let centerDriverLinearC = 0;
    if (sixElementBetas) {
      const sixDriverVec = buildTrainingAlignedSixDriverVector({
        localHour: localH,
        drivers: input.drivers,
        windSnapshot: input.windSnapshot,
        dewSnapshot: input.dewSnapshot,
        simplexBackboneTempC,
        tempWeights: tempSimplex.weights,
        stationSlopeDirDeg: resolvedSlopeDirDeg,
        leadHours,
        mgmAlaroRhPct: input.mgmAlaroHourly?.rhPct
      });
      centerDriverLinearC = evaluateSixElementDriverLinearTermC({
        betaDrivers: sixElementBetas,
        driverVector: sixDriverVec,
        externalFoehnDeltaC
      });
    } else {
      const rad1 = (2 * Math.PI * localH) / 24;
      const rad2 = (4 * Math.PI * localH) / 24;
      const diurnalTermC =
        diurnalHarmonics[0] * Math.sin(rad1) +
        diurnalHarmonics[1] * Math.cos(rad1) +
        diurnalHarmonics[2] * Math.sin(rad2) +
        diurnalHarmonics[3] * Math.cos(rad2);
      const legacyDriverC = computeLegacyFourDriverLinearTermC(
        input.drivers,
        tupleBetas,
        namedBetas,
        externalFoehnDeltaC
      );
      centerDriverLinearC = diurnalTermC + legacyDriverC;
    }

    const centerTotalResidualC = clamp(
      centerClampedInterceptC + centerDriverLinearC,
      -maxResidualShiftC,
      maxResidualShiftC
    );

    appliedInterceptC = centerLocalityGamma * centerClampedInterceptC;
    totalEmosResidualC = centerLocalityGamma * centerTotalResidualC;
    appliedDriverShiftC = totalEmosResidualC - appliedInterceptC;
  }

  let stationLevelTempC = simplexBackboneTempC + totalEmosResidualC;

  // 3. Official MGM ALARO 4.5 km Mesoscale Hook (0..72h)
  let appliedAlaroBlendWeight = 0;
  const alaroTempC = input.mgmAlaroHourly?.tempC;
  if (
    isFiniteNum(alaroTempC) &&
    leadHours <= 72 &&
    alaroMaxWeight > 0 &&
    alaroTempC >= bounds.minPlausibleTempC &&
    alaroTempC <= bounds.maxPlausibleTempC
  ) {
    const horizonRamp =
      leadHours <= 36
        ? 1.0
        : 0.5 * (1 + Math.cos(((leadHours - 36) / 36) * Math.PI));
    const diffAlaro = alaroTempC - stationLevelTempC;
    const softGain = Math.abs(diffAlaro) <= 3.8 ? 1.0 : 3.8 / Math.abs(diffAlaro);
    appliedAlaroBlendWeight = alaroMaxWeight * horizonRamp * softGain;
    stationLevelTempC += appliedAlaroBlendWeight * diffAlaro;
  }

  // 4. Vertical Transport (`refStationElevM -> targetElevM`), Double-Count-Free NWP Grid
  //    Elevation Correction (`deltaT_grid`), and Microclimate Offset
  let elevationTransportDeltaC = 0;
  let appliedGridElevationDeltaC = 0;

  if (isFiniteNum(input.modelGridElevationM)) {
    const gridElevM = input.modelGridElevationM;
    if (input.gridAlreadyLapseAdjustedToTarget) {
      // NWP already applied naive -6.5°C/km from `gridElevM` to `targetElevM`: replace only
      // the sub-grid vertical profile discrepancy (e.g. cold-pool inversion) without double counting.
      if (input.verticalProfile && Math.abs(targetElevM - gridElevM) >= 1) {
        const profDeltaC = integrateProvinceVerticalDeltaC(
          gridElevM,
          targetElevM,
          input.verticalProfile
        );
        const naiveLapseDeltaC = -6.5 * ((targetElevM - gridElevM) / 1000);
        appliedGridElevationDeltaC = clamp(profDeltaC - naiveLapseDeltaC, -16, 16);
      }
      if (isFiniteNum(input.referenceElevationM) && Math.abs(targetElevM - refStationElevM) >= 1) {
        elevationTransportDeltaC = integrateElevationSpanC(
          refStationElevM,
          targetElevM,
          input.verticalProfile,
          input.lapseRateCPerKm
        );
      }
    } else if (input.referenceElevationM !== undefined) {
      // Path-consistent telescopic split: `(gridElevM -> refStationElevM) + (refStationElevM -> targetElevM)`
      elevationTransportDeltaC = integrateElevationSpanC(
        refStationElevM,
        targetElevM,
        input.verticalProfile,
        input.lapseRateCPerKm
      );
      const rawGridGapC = integrateElevationSpanC(
        gridElevM,
        refStationElevM,
        input.verticalProfile,
        input.lapseRateCPerKm
      );
      appliedGridElevationDeltaC = clamp(
        (1 - appliedAlaroBlendWeight) * rawGridGapC,
        -24,
        24
      );
    } else {
      // `tempSnapshot` sits natively on `gridElevM` with no separate `referenceElevationM` transport
      const rawGridToTargetC = integrateElevationSpanC(
        gridElevM,
        targetElevM,
        input.verticalProfile,
        input.lapseRateCPerKm
      );
      appliedGridElevationDeltaC = clamp(
        (1 - appliedAlaroBlendWeight) * rawGridToTargetC,
        -24,
        24
      );
    }
  } else {
    elevationTransportDeltaC = integrateElevationSpanC(
      refStationElevM,
      targetElevM,
      input.verticalProfile,
      input.lapseRateCPerKm
    );
  }

  const microOffsetC = clamp(input.microclimateOffsetC ?? 0, -5.5, 5.5);
  const topoTotalOffsetC =
    elevationTransportDeltaC + appliedGridElevationDeltaC + microOffsetC;

  let deterministicCalibratedC = stationLevelTempC + topoTotalOffsetC;

  // 5. Regime-Guarded Rolling Kalman-MOS Shift (`kalmanTempBiasCapC` + `G_regime(h)`)
  let rawKalmanShiftC = 0;
  const effectiveTrainingSummary =
    input.trainingRegimeSummary ?? input.liveKalmanMos?.trainingRegimeSummary ?? null;

  if (isFiniteNum(input.explicitKalmanShiftC)) {
    rawKalmanShiftC = clamp(
      input.explicitKalmanShiftC,
      -bounds.kalmanTempBiasCapC,
      bounds.kalmanTempBiasCapC
    );
  } else if (input.liveKalmanMos && input.liveKalmanMos.active) {
    const bin = clamp(Math.floor(localH / 6), 0, 3);
    const persistDecay = Math.exp(-leadHours / 60);
    const transDecay = Math.exp(-leadHours / 10);
    const diurDecay = Math.exp(-leadHours / 72);
    let weightedBiasRemove = 0;
    for (const k of ALL_CORE_MODEL_KEYS) {
      const w = tempSimplex.weights[k];
      if (w <= 0) continue;
      const b = input.liveKalmanMos.biases[k];
      const biasRemove =
        b.tempPersistentBiasC * persistDecay +
        b.tempTransientBiasC * transDecay +
        0.72 * b.tempDiurnalBiasC[bin] * diurDecay;
      weightedBiasRemove += w * biasRemove;
    }
    rawKalmanShiftC = clamp(
      -weightedBiasRemove,
      -bounds.kalmanTempBiasCapC,
      bounds.kalmanTempBiasCapC
    );
  }

  const regimeGate = computeRegimeGateFactor({
    trainingRegimeSummary: effectiveTrainingSummary,
    targetSynopticContext: input.targetSynopticContext,
    kalmanShiftC: rawKalmanShiftC
  });
  const appliedKalmanShiftC = rawKalmanShiftC * regimeGate;
  deterministicCalibratedC += appliedKalmanShiftC;

  // Short-range intraday sensor origin residual decay (0..18h)
  if (leadHours <= 18 && isFiniteNum(input.liveOriginResidualC)) {
    const clampedOrigin = clamp(
      input.liveOriginResidualC,
      -bounds.kalmanTempBiasCapC,
      bounds.kalmanTempBiasCapC
    );
    deterministicCalibratedC += Math.pow(0.84, leadHours) * clampedOrigin * regimeGate;
  }

  // 6. Regime-Guarded C^1-Continuous [0.45, 0.55] Bimodal Cluster Solver (54h+)
  let bimodal: RegimeGatedBimodalResult | null = null;
  let finalTempC = deterministicCalibratedC;
  const members = input.ensembleTempMembersC ?? null;

  if (members && members.length >= 16 && leadHours >= 54) {
    const cluster = resolveRegimeGatedBimodalCluster({
      leadHours,
      baseTempC: deterministicCalibratedC,
      ensembleMembersC: members,
      ensembleWeights: input.ensembleTempWeights ?? undefined,
      dProgDtTrendC: input.dProgDtTrendC ?? 0,
      topoOffsetC: topoTotalOffsetC + totalEmosResidualC,
      kalmanShiftC: rawKalmanShiftC,
      regimeGate,
      trainingRegimeSummary: effectiveTrainingSummary,
      targetSynopticContext: input.targetSynopticContext
    });
    bimodal = cluster;
    if (cluster.isBimodal) {
      finalTempC = cluster.adjustedTempC;
    }
  }

  finalTempC = clamp(finalTempC, bounds.minPlausibleTempC, bounds.maxPlausibleTempC);

  // 7. Calibrated Predictive Spread & P10 / P90 Bounds
  let ensStdC = tempSimplex.weightedStd;
  if (members && members.length >= 8) {
    const cleanM = members.filter((v) => Number.isFinite(v));
    if (cleanM.length >= 8) {
      const mu = cleanM.reduce((a, b) => a + b, 0) / cleanM.length;
      const v = cleanM.reduce((a, b) => a + (b - mu) ** 2, 0) / cleanM.length;
      ensStdC = 0.5 * ensStdC + 0.5 * Math.sqrt(Math.max(0, v));
    }
  }
  const tempSigmaC = Math.sqrt(spreadBaseC2 + spreadScale * ensStdC * ensStdC);
  const tempP10C = clamp(
    finalTempC - 1.2816 * tempSigmaC,
    bounds.minPlausibleTempC,
    finalTempC
  );
  const tempP90C = clamp(
    finalTempC + 1.2816 * tempSigmaC,
    finalTempC,
    bounds.maxPlausibleTempC
  );

  // 8. Companion Dew Point, Wind, Pressure & Calibrated Precipitation (M_eff + EB PoP + C^1 Q_MOS)
  let dewPointC: number | null = null;
  if (input.dewSnapshot) {
    const dewSimplex = evaluateSimplexCombination(input.dewSnapshot, tempSimplex.weights);
    if (dewSimplex.value !== null) {
      const dzDewKm =
        isFiniteNum(input.modelGridElevationM) && input.referenceElevationM === undefined
          ? (targetElevM - input.modelGridElevationM) / 1000
          : (targetElevM - refStationElevM) / 1000;
      dewPointC = roundClean(Math.min(finalTempC, dewSimplex.value - 2.0 * dzDewKm), 2);
    }
  }

  let windSpeedKmh: number | null = null;
  if (input.windSnapshot) {
    const wSimplex = evaluateSimplexCombination(
      input.windSnapshot,
      windWeights ?? rawTempWeights
    );
    if (wSimplex.value !== null) {
      let wVal = Math.max(0, wSimplex.value);
      if (leadHours <= 48 && isFiniteNum(input.mgmAlaroHourly?.windSpeedKmh)) {
        const wAlaro = Math.max(0, input.mgmAlaroHourly!.windSpeedKmh!);
        const blend = 0.18 * Math.max(0, 1 - leadHours / 48);
        wVal = (1 - blend) * wVal + blend * wAlaro;
      }
      windSpeedKmh = roundClean(wVal, 1);
    }
  }

  let pressureMslHpa: number | null = null;
  if (input.pressureSnapshot) {
    const pSimplex = evaluateSimplexCombination(
      input.pressureSnapshot,
      pressureWeights ?? rawTempWeights
    );
    if (pSimplex.value !== null) {
      pressureMslHpa = roundClean(
        clamp(pSimplex.value, bounds.minPlausibleMslpHpa, bounds.maxPlausibleMslpHpa),
        1
      );
    }
  }

  const effectiveOrographicPrecipMult = computeOrographicPrecipMultiplierMeff({
    barrierMultiplier: input.orographicPrecipMultiplier ?? 1.0,
    orographicAlpha: precipCell?.orographicAlpha ?? 0.0,
    targetElevationM: targetElevM,
    centerElevationM: centerElevForLocalityM
  });

  let precipitationMm = 0;
  let precipProbabilityPct = 0;
  let empiricalBayesPopShrinkageLambda = 0;
  let dryConsensusGate = 0;

  if (input.precipSnapshot) {
    const pWeights = precipSlice?.weights ?? precipCell?.weights ?? rawTempWeights;
    const pSimplex = evaluateSimplexCombination(input.precipSnapshot, pWeights);
    const wetThr = precipSlice?.wetThresholdMmHr ?? precipCell?.wetThresholdMmHr ?? 0.2;

    let wetVoteWeight = 0;
    for (const k of ALL_CORE_MODEL_KEYS) {
      const v = input.precipSnapshot[k];
      const w = pSimplex.weights[k];
      if (isFiniteNum(v) && w > 0 && Math.max(0, v) * effectiveOrographicPrecipMult >= wetThr) {
        wetVoteWeight += w;
      }
    }

    const pEffMmHr =
      pSimplex.value !== null ? Math.max(0, pSimplex.value) * effectiveOrographicPrecipMult : 0;

    const ebPop = computeEmpiricalBayesProvincePoP({
      pEffMmHr,
      wetModelFraction: wetVoteWeight,
      leadHours,
      sliceKey,
      wmoStationId: resolvedWmoStationId,
      logisticIntercept: precipSlice?.logisticIntercept,
      logisticSlope: precipSlice?.logisticSlope,
      wetFractionWeight: precipSlice?.wetFractionWeight,
      sampleHours: sliceSampleHours,
      rawBrier: precipSlice?.rawBrier,
      calibratedBrier: precipSlice?.calibratedBrier,
      ensemblePopPct: input.ensemblePopPct,
      mgmAlaroIsWet: input.mgmAlaroHourly?.isWet,
      alaroBlendWeight0To36h: precipCell?.alaroBlendWeight0To36h ?? 0.16
    });

    precipProbabilityPct = ebPop.popPct;
    empiricalBayesPopShrinkageLambda = ebPop.shrinkageLambda;
    dryConsensusGate = ebPop.dryConsensusGate;

    if (pSimplex.value !== null && precipProbabilityPct >= 8) {
      const powerEta = precipSlice?.powerEta ?? precipCell?.powerEta ?? 1.0;
      const qMosMmHr = computeHermiteProtectedQmosMmHr(pEffMmHr, powerEta);
      precipitationMm = qMosMmHr >= 0.01 ? roundClean(qMosMmHr, 2) : 0;
    }
  }

  return {
    tier: resolvedTier,
    temperatureC: roundClean(finalTempC, 2),
    simplexBackboneTempC: roundClean(simplexBackboneTempC, 3),
    activeWeights: tempSimplex.weights,
    weightSum: roundClean(tempSimplex.weightSum, 6),
    activeModelCount: tempSimplex.activeCount,
    centerLocalityGamma: roundClean(centerLocalityGamma, 4),
    appliedInterceptC: roundClean(appliedInterceptC, 3),
    appliedDriverShiftC: roundClean(appliedDriverShiftC, 3),
    appliedGridElevationDeltaC: roundClean(appliedGridElevationDeltaC, 3),
    appliedAlaroBlendWeight: roundClean(appliedAlaroBlendWeight, 3),
    appliedKalmanShiftC: roundClean(appliedKalmanShiftC, 3),
    regimeGate: roundClean(regimeGate, 4),
    tempSigmaC: roundClean(tempSigmaC, 2),
    tempP10C: roundClean(tempP10C, 1),
    tempP90C: roundClean(tempP90C, 1),
    dewPointC,
    windSpeedKmh,
    pressureMslHpa,
    precipitationMm,
    precipProbabilityPct,
    effectiveOrographicPrecipMult: roundClean(effectiveOrographicPrecipMult, 4),
    empiricalBayesPopShrinkageLambda,
    dryConsensusGate,
    bimodal
  };
}
