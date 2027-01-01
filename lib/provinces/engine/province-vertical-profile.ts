/**
 * ATMOS v5.0 — Wave 2A (ARC-03 / FİZİK-03): 80-Province Parametric Z_base-Relative Vertical Profile,
 * Dual-Unit `deltaPressureTopHpa` Cold-Pool Thickness Shield, Freshwater/Reservoir False-DEK Guard &
 * Step-Barrier Foehn vs. Moist Upslope Orographic Classifier
 * File: lib/provinces/engine/province-vertical-profile.ts
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports (safe for both Server and Client bundles).
 * Replaces Bursa's hardcoded `z < 400..550 m` assumption with a universal Z_base-relative
 * 3-layer hydrostatic column (`Z_i = Z_base + H_pool`), Weighted Least Squares (WLS) live station
 * lapse-rate estimation, snowpack-albedo nocturnal inversion amplification, dual-unit pressure-top
 * normalization, freshwater/dam-reservoir false `heavy_dek` prohibition, and directional Foehn vs.
 * windward upslope separation.
 */

import type { NationalQcObservation } from "../mgm-national-live";
import type {
  DirectionalBarrierRule,
  ProvinceSpec,
  ProvinceZoneKind,
  SurfaceRelativeInversionSpec,
  TrProvinceCode,
  WaterBodySpec
} from "../types";

export type ProvinceBoundaryLayerState =
  | "STRONG_INVERSION"
  | "SHALLOW_INVERSION"
  | "FOEHN_MIXED"
  | "MOIST_OROGRAPHIC"
  | "STANDARD_MIXED";

export interface ProvinceInversionAliasSpec {
  valleyFloorM?: number;
  coldPoolDepthM?: number;
  clearNightInversionLapseCPerKm?: number;
  snowpackBoostFactor?: number;
  enclosureIndex?: number;
  deltaPressureTopHpa?: number;
}

export interface ProvinceBarrierAliasRule {
  id: string;
  labelTr?: string;
  effectiveBarrierHeightM: number;
  crestPressureHpa?: 850 | 800 | 750 | 700;
  foehnWindSectorDeg?: { fromDeg: number; toDeg: number };
  upslopeWindSectorDeg?: { fromDeg: number; toDeg: number };
  rainShadowWindSectorDeg?: { fromDeg: number; toDeg: number };
  minCrossWindKmh?: number;
  minFroudeNumber?: number;
  maxFoehnWarmingC?: number;
  maxFoehnTargetElevationM?: number;
  sourcePlateauElevationM?: number;
  foehnRhDryingPct?: number;
  rainShadowMultiplier?: number;
  upslopePrecipMultiplier?: number;
  coastalConvergenceBoost?: number;
  applicableSubBasins?: readonly string[];
}

export interface ProvinceUhiAliasSpec {
  maxNocturnalUhiC?: number;
  referenceUrbanFraction?: number;
  coldBasinAirportIcaos?: readonly string[];
}

export interface ProvinceSeaBreezeAliasSpec {
  enabled?: boolean;
  activeMonths?: readonly [number, number];
  onshoreSectorDeg?: { fromDeg: number; toDeg: number };
  maxCoolingC?: number;
  inlandDecayScaleKm?: number;
  coastReferenceCoord?: { lat: number; lon: number };
}

/**
 * Supports the canonical `ProvinceSpec` from `lib/provinces/types.ts` as well as optional
 * ergonomic alias fields (`inversion`, `barriers`, `urbanHeatIsland`, `seaBreeze`, `qcBounds`).
 */
export type ProvinceEngineSpec = ProvinceSpec & {
  inversion?: ProvinceInversionAliasSpec;
  barriers?: readonly (DirectionalBarrierRule | ProvinceBarrierAliasRule)[];
  urbanHeatIsland?: ProvinceUhiAliasSpec;
  seaBreeze?: ProvinceSeaBreezeAliasSpec;
  qcBounds?: Partial<ProvinceSpec["qcAndMosBounds"]>;
};

export interface ProvinceLiveStationObs {
  stationId: string | number;
  provinceCode: TrProvinceCode | string;
  name?: string;
  icaoId?: string;
  lat: number;
  lon: number;
  elevationM: number;
  tempC: number | null;
  dewPointC?: number | null;
  relHumidityPct?: number | null;
  pressureMslHpa?: number | null;
  pressureStationHpa?: number | null;
  windSpeedKmh?: number | null;
  windGustKmh?: number | null;
  windDirDeg?: number | null;
  precip1hMm?: number | null;
  precip10MinMm?: number | null;
  snowDepthCm?: number | null;
  isPrecipitating?: boolean | null;
  ageMinutes?: number;
  qcWeight?: number;
  tier?: 1 | 2 | 3;
  subBasinId?: string;
  zone?: ProvinceZoneKind;
  stratumRole?: "basin_floor" | "coastal_or_gap" | "mid_slope" | "alpine_snow";
  urbanFraction?: number;
  coldPoolSusceptibility?: number;
  isCoastal?: boolean;
  excludeFromCenterHeadline?: boolean;
}

export interface StepBarrierFoehnVsUpslopeFlags {
  readonly isGenuineLeeFoehn: boolean;
  readonly isUpslopeOrographic: boolean;
}

export interface StepBarrierDiagnosticInput {
  precipMultiplier: number;
  foehnTempDeltaC: number;
  foehnBlockedByColdWedge?: boolean;
  activeRegime?: string;
}

export type ProvinceWaterBodyRegimeKind =
  | "none"
  | "fog_stratus"
  | "shallow_rime"
  | "watch"
  | "moderate_dek"
  | "heavy_dek";

export interface ProvinceWaterBodyRegimeAssessment {
  readonly dekStatus: "none" | "watch" | "moderate_dek" | "heavy_dek";
  readonly regime: ProvinceWaterBodyRegimeKind;
  readonly activeWaterBodyId: string | null;
  readonly isTrueSeaBody: boolean;
  readonly isControlledDeepLakeEffect: boolean;
  readonly suppressedInlandFalseDek: boolean;
  readonly deltaTSstUpperC: number | null;
  readonly precipMultiplier: number;
}

export interface EvaluateProvinceWaterBodyRegimeParams {
  waterBodies?: readonly WaterBodySpec[];
  spec?: ProvinceEngineSpec;
  subBasinId?: string;
  targetElevationM?: number | null;
  month?: number | null;
  windDirDeg?: number | null;
  windSpeedKmh?: number | null;
  wind700DirDeg?: number | null;
  wind700SpeedKmh?: number | null;
  wind700Ms?: number | null;
  surfaceTempC?: number | null;
  relHumidityPct?: number | null;
  temp850C?: number | null;
  temp700C?: number | null;
  precipMmHr?: number | null;
  liveWaterTempC?: number | null;
  liveWaterTempsByIdC?: Readonly<Record<string, number>>;
}

export interface ResolveColdPoolThicknessParams {
  deltaPressureTopHpa: number;
  pSfcEstHpa?: number | null;
  basinFloorElevationM?: number | null;
}

export interface ProvinceLiveVerticalProfile {
  readonly provinceCode: TrProvinceCode;
  /** Valley / basin floor anchor Z_base (m MSL) */
  readonly valleyFloorM: number;
  /** Cold-air pool thickness H_pool (m) */
  readonly coldPoolDepthM: number;
  /** Cold-air pool top altitude Z_i = Z_base + H_pool (m MSL, e.g. Erzurum 1758 + 380 = 2138 m) */
  readonly coldPoolTopM: number;
  /** Normalized positive cold-pool pressure thickness ΔP_pool (hPa, dual-unit safe) */
  readonly coldPoolThicknessHpa: number;
  /** Estimated isobaric pressure at cold-pool top P_top = P_sfc - ΔP_pool (hPa) */
  readonly coldPoolTopPressureHpa: number;
  /** Mid-slope transition altitude knot (m MSL) */
  readonly midSlopeTopM: number;
  /** Summit / alpine ceiling knot (m MSL) */
  readonly alpineTopM: number;
  /** Composite column lapse rate gamma (°C/km; positive = temperature increases with height = inversion) */
  readonly lapseRateCPerKm: number;
  /** Layer 1 [<= Z_i] cold-pool lapse rate (°C/km) */
  readonly lowerPoolLapseCPerKm: number;
  /** Layer 2 [Z_i .. midSlopeTopM] mid-slope lapse rate (°C/km) */
  readonly midSlopeLapseCPerKm: number;
  /** Layer 3 [> midSlopeTopM] alpine lapse rate (°C/km) */
  readonly upperAlpineLapseCPerKm: number;
  /** Raw WLS observed lapse rate across valid in-province station pairs (null when insufficient pairs) */
  readonly observedWlsLapseCPerKm: number | null;
  /** Diagnosed temperature inversion magnitude between Z_i and Z_base (°C, >= 0) */
  readonly inversionStrengthC: number;
  readonly boundaryLayerState: ProvinceBoundaryLayerState;
  readonly floorRefTempC: number | null;
  readonly mountainRefTempC: number | null;
  readonly measuredPairCount: number;
  readonly isDirectlyMeasured: boolean;
  readonly snowpackAmplified: boolean;
  readonly foehnMixedActive: boolean;
  readonly isGenuineLeeFoehn: boolean;
  readonly isUpslopeOrographic: boolean;
  readonly waterBodyRegime: ProvinceWaterBodyRegimeAssessment;
}

export interface ComputeProvinceVerticalProfileParams {
  spec: ProvinceEngineSpec;
  stations: readonly ProvinceLiveStationObs[];
  targetElevationM?: number | null;
  wind850DirDeg?: number | null;
  wind850SpeedKmh?: number | null;
  wind700DirDeg?: number | null;
  wind700SpeedKmh?: number | null;
  wind700Ms?: number | null;
  wind10mDirDeg?: number | null;
  wind10mSpeedKmh?: number | null;
  cloudCoverPct?: number | null;
  isNight?: boolean;
  hasSnowpack?: boolean;
  shortwaveRadiationWm2?: number | null;
  temp850C?: number | null;
  temp700C?: number | null;
  surfaceTempC?: number | null;
  precipMmHr?: number | null;
  month?: number | null;
  liveWaterTempsByIdC?: Readonly<Record<string, number>>;
  surfacePressureHpa?: number | null;
  targetSubBasinId?: string;
  stepBarrier?: StepBarrierDiagnosticInput | null;
}

const EARTH_RADIUS_KM = 6371.0;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Checks whether a meteorological wind direction `dirDeg` [0..360) falls inside a clockwise
 * sector `[fromDeg, toDeg]` (handles wrap-around across 360°/0°, e.g. `fromDeg=330, toDeg=45`)
 * and returns a smooth cosine alignment weight in `[0, 1]`.
 */
export function computeSectorAlignmentCos(
  dirDeg: number,
  fromDeg: number,
  toDeg: number
): { inside: boolean; alignment: number; angularOffsetDeg: number } {
  const norm = (d: number) => ((d % 360) + 360) % 360;
  const d = norm(dirDeg);
  const f = norm(fromDeg);
  const t = norm(toDeg);

  const span = (t - f + 360) % 360;
  const effectiveSpan = span === 0 ? 360 : span;
  const rel = (d - f + 360) % 360;
  const inside = rel <= effectiveSpan + 1e-9;

  const halfSpan = Math.max(5, effectiveSpan * 0.5);
  const center = norm(f + effectiveSpan * 0.5);
  const rawDiff = Math.abs(d - center) % 360;
  const angularOffsetDeg = rawDiff > 180 ? 360 - rawDiff : rawDiff;

  if (!inside) {
    return { inside: false, alignment: 0, angularOffsetDeg };
  }
  const cosVal = Math.cos(
    clamp(angularOffsetDeg / halfSpan, 0, 1) * (Math.PI * 0.5)
  );
  return {
    inside: true,
    alignment: clamp(Math.max(0.15, cosVal), 0, 1),
    angularOffsetDeg
  };
}

export function angularDifferenceDeg(aDeg: number, bDeg: number): number {
  const diff = Math.abs(aDeg - bDeg) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Standard ICAO/ISA barometric pressure estimate (hPa) from terrain elevation `elevationM` (m MSL).
 */
export function estimateStandardSurfacePressureHpa(elevationM: number): number {
  const z = clamp(elevationM, -100, 6000);
  return 1013.25 * Math.pow(1 - 2.25577e-5 * z, 5.25588);
}

/**
 * Dual-unit compatibility shield for `coldPoolConfig.deltaPressureTopHpa` /
 * `inversionAndWedgeSpec.deltaPressureTopHpa` across all 80 province specs:
 * - If `val <= 450` (e.g. `18..180 hPa`), interprets `val` directly as cold-pool layer thickness `dpTop = val`.
 * - If `val > 450` (e.g. `700..990 hPa`), interprets `val` as absolute ceiling pressure `P_top` and
 *   converts to `dpTop = Math.max(25, pSfcEstHpa - val)` so no province ever yields negative or runaway thickness.
 */
export function resolveColdPoolThicknessHpa(
  rawValOrParams: number | ResolveColdPoolThicknessParams,
  pSfcEstHpa?: number | null,
  basinFloorElevationM?: number | null
): number {
  let rawVal: number;
  let pSfcOpt: number | null | undefined = pSfcEstHpa;
  let floorElevOpt: number | null | undefined = basinFloorElevationM;

  if (typeof rawValOrParams === "object" && rawValOrParams !== null) {
    rawVal = rawValOrParams.deltaPressureTopHpa;
    pSfcOpt = rawValOrParams.pSfcEstHpa;
    floorElevOpt = rawValOrParams.basinFloorElevationM;
  } else {
    rawVal = rawValOrParams;
  }

  if (!isFiniteNum(rawVal)) {
    return 40;
  }

  if (rawVal <= 450) {
    return Number(clamp(rawVal, 10, 240).toFixed(2));
  }

  const resolvedPSfcHpa = isFiniteNum(pSfcOpt)
    ? clamp(pSfcOpt, 520, 1065)
    : isFiniteNum(floorElevOpt)
      ? estimateStandardSurfacePressureHpa(floorElevOpt)
      : 1013.25;

  const dpTop = Math.max(25, resolvedPSfcHpa - rawVal);
  return Number(clamp(dpTop, 25, 240).toFixed(2));
}

/**
 * Explicitly distinguishes genuine dry leeward Foehn descent from moist windward upslope
 * orographic ascent (`precipMultiplier > 1.02` and `foehnTempDeltaC <= 0.3`).
 */
export function classifyStepBarrierFoehnVsUpslope(
  barrier: StepBarrierDiagnosticInput
): StepBarrierFoehnVsUpslopeFlags {
  const precipMult = isFiniteNum(barrier.precipMultiplier) ? barrier.precipMultiplier : 1.0;
  const foehnDeltaC = isFiniteNum(barrier.foehnTempDeltaC) ? barrier.foehnTempDeltaC : 0;
  const blocked = Boolean(barrier.foehnBlockedByColdWedge);

  if (precipMult > 1.02 && foehnDeltaC <= 0.3) {
    return {
      isGenuineLeeFoehn: false,
      isUpslopeOrographic: true
    };
  }

  if (
    !blocked &&
    foehnDeltaC > 0.3 &&
    precipMult <= 1.02 &&
    (barrier.activeRegime === undefined || barrier.activeRegime === "FOEHN_LEE")
  ) {
    return {
      isGenuineLeeFoehn: true,
      isUpslopeOrographic: false
    };
  }

  return {
    isGenuineLeeFoehn: false,
    isUpslopeOrographic: false
  };
}

/**
 * Evaluates water-body convective vs. shallow boundary-layer response while enforcing a strict
 * prohibition on false `heavy_dek` / `moderate_dek` over inland freshwater lakes, dam reservoirs,
 * frozen high-altitude lakes, and small soda/saline lakes (`Keban, Karakaya, Atatürk, Ilısu,
 * Hirfanlı, Beyşehir, Eğirdir, Burdur, Salda, Çıldır, Hazar, Tuz Gölü, Sapanca`, etc.):
 * - `open_sea | inland_sea` (Black Sea, Marmara, Aegean, Mediterranean): full marine DEK ladder.
 * - Deep high-fetch alkaline lakes (`kind === "alkaline_lake"` with `effectiveFetchKm >= 80`, e.g.
 *   Lake Van 108–118 km fetch) AND `T_water - T_upper >= 13 °C`: controlled deep-lake LES.
 * - ALL other inland lakes & dam reservoirs: NEVER `heavy_dek` or `moderate_dek`; at most shallow
 *   `"fog_stratus"` or `"shallow_rime"` with `precipMultiplier <= 1.06`.
 */
export function evaluateProvinceWaterBodyRegime(
  params: EvaluateProvinceWaterBodyRegimeParams
): ProvinceWaterBodyRegimeAssessment {
  const waterBodies = params.waterBodies ?? params.spec?.waterBodies ?? [];
  if (waterBodies.length === 0) {
    return {
      dekStatus: "none",
      regime: "none",
      activeWaterBodyId: null,
      isTrueSeaBody: false,
      isControlledDeepLakeEffect: false,
      suppressedInlandFalseDek: false,
      deltaTSstUpperC: null,
      precipMultiplier: 1.0
    };
  }

  const monthIdx = clamp(Math.round((params.month ?? 1) - 1), 0, 11);
  const effWbWind700Kmh = isFiniteNum(params.wind700SpeedKmh)
    ? params.wind700SpeedKmh
    : isFiniteNum(params.wind700Ms)
      ? params.wind700Ms * 3.6
      : null;
  const windDir = params.windDirDeg ?? params.wind700DirDeg ?? null;
  const rawWbWindKmh = params.windSpeedKmh ?? effWbWind700Kmh;
  const windSpeedKmh = isFiniteNum(rawWbWindKmh) ? Math.max(0, rawWbWindKmh) : null;
  const sfcTempC = isFiniteNum(params.surfaceTempC) ? params.surfaceTempC : null;
  const rhPct = isFiniteNum(params.relHumidityPct) ? params.relHumidityPct : null;
  const precipMmHr = isFiniteNum(params.precipMmHr) ? Math.max(0, params.precipMmHr) : 0;

  const dekRank: Record<ProvinceWaterBodyRegimeAssessment["dekStatus"], number> = {
    none: 0,
    watch: 1,
    moderate_dek: 2,
    heavy_dek: 3
  };
  const regimeRank: Record<ProvinceWaterBodyRegimeKind, number> = {
    none: 0,
    shallow_rime: 1,
    fog_stratus: 2,
    watch: 3,
    moderate_dek: 4,
    heavy_dek: 5
  };

  let best: ProvinceWaterBodyRegimeAssessment = {
    dekStatus: "none",
    regime: "none",
    activeWaterBodyId: null,
    isTrueSeaBody: false,
    isControlledDeepLakeEffect: false,
    suppressedInlandFalseDek: false,
    deltaTSstUpperC: null,
    precipMultiplier: 1.0
  };

  for (const wb of waterBodies) {
    if (params.subBasinId) {
      const subW = wb.subBasinInfluenceWeights[params.subBasinId];
      if (subW !== undefined && subW <= 0.02) {
        continue;
      }
    }

    const kindStr = String(wb.kind);
    const isTrueSea = kindStr === "open_sea" || kindStr === "inland_sea";
    const isDeepHighFetchLake =
      !isTrueSea && kindStr === "alkaline_lake" && wb.effectiveFetchKm >= 80;

    const effWaterTempC =
      params.liveWaterTempsByIdC?.[wb.id] ??
      (isFiniteNum(params.liveWaterTempC)
        ? params.liveWaterTempC
        : wb.monthlyWaterTempNormalsC[monthIdx]);

    const uses700Upper =
      wb.surfaceElevationM >= 1200 ||
      (wb.surfaceElevationM >= 1000 && wb.convectiveInstabilityUpperHpa === 700);
    const upperTempC = uses700Upper
      ? isFiniteNum(params.temp700C)
        ? params.temp700C
        : isFiniteNum(params.temp850C)
          ? params.temp850C - ((wb.surfaceElevationM - 1450) / 1000) * 6.0 - 9.0
          : null
      : isFiniteNum(params.temp850C)
        ? params.temp850C
        : isFiniteNum(params.temp700C)
          ? params.temp700C + 9.2
          : null;

    const deltaT =
      upperTempC !== null ? Number((effWaterTempC - upperTempC).toFixed(1)) : null;

    const onshore =
      isFiniteNum(windDir)
        ? computeSectorAlignmentCos(
            windDir,
            wb.onshoreWindSectorDeg.fromDeg,
            wb.onshoreWindSectorDeg.toDeg
          )
        : { inside: false, alignment: 0, angularOffsetDeg: 180 };

    // 1. Freshwater lakes, dam reservoirs & small (<80 km fetch) inland lakes:
    //    STRICT ZERO `heavy_dek` / `moderate_dek` / `watch`! At most shallow fog/stratus or rime (<= 1.06x).
    if (!isTrueSea && !isDeepHighFetchLake) {
      const isFrozen = effWaterTempC <= wb.freezingPointC + 0.25;
      const naiveWouldTrigger =
        !isFrozen &&
        deltaT !== null &&
        deltaT >= 11.0 &&
        onshore.inside &&
        (windSpeedKmh ?? 0) >= 9 &&
        (sfcTempC === null || sfcTempC <= 4.5);

      if (isFrozen) {
        if (best.deltaTSstUpperC === null && deltaT !== null) {
          best = { ...best, deltaTSstUpperC: deltaT };
        }
        continue;
      }

      const waterWarmerThanAir =
        sfcTempC !== null ? effWaterTempC - sfcTempC >= 2.2 : false;
      const calmOrLightFlow = windSpeedKmh === null || windSpeedKmh <= 24;
      const coldHumidBasin =
        (sfcTempC !== null && sfcTempC <= 6.5 && waterWarmerThanAir && calmOrLightFlow) ||
        (sfcTempC !== null && sfcTempC <= 4.0 && (rhPct ?? 0) >= 85 && calmOrLightFlow);

      if (coldHumidBasin || naiveWouldTrigger) {
        const inlandRegime: ProvinceWaterBodyRegimeKind =
          sfcTempC !== null && sfcTempC <= -0.5 && (windSpeedKmh ?? 0) >= 8 && (rhPct ?? 80) < 90
            ? "shallow_rime"
            : "fog_stratus";
        const moistureScale = clamp(
          ((sfcTempC !== null ? Math.max(0, effWaterTempC - sfcTempC) : 3.5) / 10) *
            (onshore.inside ? 0.7 + 0.3 * onshore.alignment : 0.55),
          0.15,
          1.0
        );
        const cappedMult = Number(clamp(1.0 + 0.06 * moistureScale, 1.0, 1.06).toFixed(3));

        if (
          regimeRank[inlandRegime] > regimeRank[best.regime] ||
          (inlandRegime === best.regime && cappedMult > best.precipMultiplier)
        ) {
          best = {
            dekStatus: "none",
            regime: inlandRegime,
            activeWaterBodyId: wb.id,
            isTrueSeaBody: false,
            isControlledDeepLakeEffect: false,
            suppressedInlandFalseDek: best.suppressedInlandFalseDek || naiveWouldTrigger,
            deltaTSstUpperC: deltaT,
            precipMultiplier: cappedMult
          };
        } else if (naiveWouldTrigger && !best.suppressedInlandFalseDek) {
          best = { ...best, suppressedInlandFalseDek: true };
        }
      }
      continue;
    }

    // 2. True Marine Seas (`open_sea` | `inland_sea`) OR Deep High-Fetch Lake Van (`>= 80 km` fetch)
    if (wb.effectiveFetchKm < 25 || deltaT === null) {
      continue;
    }
    if (effWaterTempC <= wb.freezingPointC + 0.4) {
      continue;
    }

    const hasFiniteWind = windSpeedKmh !== null && Number.isFinite(windSpeedKmh);
    if (
      !onshore.inside ||
      (sfcTempC !== null && sfcTempC > 4.5) ||
      (hasFiniteWind && windSpeedKmh < 5)
    ) {
      if (best.deltaTSstUpperC === null || deltaT > best.deltaTSstUpperC) {
        best = { ...best, deltaTSstUpperC: deltaT };
      }
      continue;
    }

    const canModerateByWind = !hasFiniteWind || windSpeedKmh >= 9;
    const canHeavyByWind = !hasFiniteWind || windSpeedKmh >= 13;

    if (isDeepHighFetchLake) {
      // Controlled deep high-fetch lake effect (e.g. Lake Van >= 80 km fetch):
      // Strictly requires deltaT >= 13.0 °C for moderate_dek / heavy_dek!
      const watchThr = Math.max(10.5, wb.dekWatchDeltaTC);
      const modThr = Math.max(13.0, watchThr + 1.0);
      const heavyThr = Math.max(15.0, wb.dekHeavyDeltaTC);

      if (deltaT < watchThr) {
        if (best.deltaTSstUpperC === null || deltaT > best.deltaTSstUpperC) {
          best = { ...best, deltaTSstUpperC: deltaT };
        }
        continue;
      }

      let candStatus: ProvinceWaterBodyRegimeAssessment["dekStatus"] = "watch";
      let candMult = 1.06;
      if (
        canHeavyByWind &&
        deltaT >= heavyThr &&
        (sfcTempC === null || sfcTempC <= 2.5) &&
        (precipMmHr >= 0.25 || (windSpeedKmh ?? 0) >= 18)
      ) {
        candStatus = "heavy_dek";
        candMult = Number(clamp(1.14 + 0.08 * onshore.alignment, 1.12, 1.24).toFixed(3));
      } else if (
        canModerateByWind &&
        deltaT >= modThr &&
        (sfcTempC === null || sfcTempC <= 3.5)
      ) {
        candStatus = "moderate_dek";
        candMult = Number(clamp(1.08 + 0.06 * onshore.alignment, 1.08, 1.16).toFixed(3));
      }

      if (dekRank[candStatus] > dekRank[best.dekStatus]) {
        best = {
          dekStatus: candStatus,
          regime: candStatus,
          activeWaterBodyId: wb.id,
          isTrueSeaBody: false,
          isControlledDeepLakeEffect: true,
          suppressedInlandFalseDek: best.suppressedInlandFalseDek,
          deltaTSstUpperC: deltaT,
          precipMultiplier: candMult
        };
      }
      continue;
    }

    // True `open_sea` | `inland_sea`
    const watchThr = wb.dekWatchDeltaTC;
    const modThr = Math.max(13.0, watchThr + 1.0);
    const heavyThr = Math.max(modThr + 0.5, wb.dekHeavyDeltaTC);

    if (deltaT < watchThr) {
      if (best.deltaTSstUpperC === null || deltaT > best.deltaTSstUpperC) {
        best = { ...best, deltaTSstUpperC: deltaT };
      }
      continue;
    }

    let candStatus: ProvinceWaterBodyRegimeAssessment["dekStatus"] = "watch";
    let candMult = 1.08;
    if (
      canHeavyByWind &&
      deltaT >= heavyThr &&
      (sfcTempC === null || sfcTempC <= 2.5) &&
      (precipMmHr >= 0.25 || (windSpeedKmh ?? 0) >= 18)
    ) {
      candStatus = "heavy_dek";
      candMult = Number(
        clamp(1.22 + 0.26 * onshore.alignment * clamp(wb.effectiveFetchKm / 420, 0.45, 1.15), 1.18, 1.55).toFixed(3)
      );
    } else if (
      canModerateByWind &&
      deltaT >= modThr &&
      (sfcTempC === null || sfcTempC <= 3.5)
    ) {
      candStatus = "moderate_dek";
      candMult = Number(clamp(1.12 + 0.14 * onshore.alignment, 1.1, 1.3).toFixed(3));
    }

    if (dekRank[candStatus] > dekRank[best.dekStatus]) {
      best = {
        dekStatus: candStatus,
        regime: candStatus,
        activeWaterBodyId: wb.id,
        isTrueSeaBody: true,
        isControlledDeepLakeEffect: false,
        suppressedInlandFalseDek: best.suppressedInlandFalseDek,
        deltaTSstUpperC: deltaT,
        precipMultiplier: candMult
      };
    }
  }

  return best;
}

/**
 * Adapts a Wave-1 `NationalQcObservation` into a `ProvinceLiveStationObs` while preserving
 * strict `provinceCode` ownership and DEM-repaired elevation.
 */
export function adaptNationalQcObservationToLiveObs(
  obs: NationalQcObservation
): ProvinceLiveStationObs {
  const windKmh =
    obs.windSpeedKt !== null && Number.isFinite(obs.windSpeedKt)
      ? obs.windSpeedKt * 1.852
      : null;
  const precip1h =
    obs.precip1HrMm !== null && Number.isFinite(obs.precip1HrMm)
      ? obs.precip1HrMm
      : obs.precip10MinMm !== null && Number.isFinite(obs.precip10MinMm)
        ? obs.precip10MinMm * 6
        : null;

  return {
    stationId: obs.station.sondurumIstNo || obs.station.merkezId,
    provinceCode: obs.station.provinceCode,
    name: `${obs.station.il} / ${obs.station.ilce}`,
    lat: obs.station.lat,
    lon: obs.station.lon,
    elevationM: obs.station.elevationM,
    tempC: obs.tempC,
    dewPointC: obs.dewPointC,
    relHumidityPct: obs.relHumidityPct,
    pressureMslHpa: obs.pressureMslHpa,
    pressureStationHpa: obs.pressureStationHpa,
    windSpeedKmh: windKmh,
    windGustKmh: null,
    windDirDeg: obs.windDirDeg,
    precip1hMm: precip1h,
    precip10MinMm: obs.precip10MinMm,
    snowDepthCm: obs.snowDepthCm,
    isPrecipitating: obs.isPrecipitating,
    ageMinutes: obs.ageMinutes,
    qcWeight: obs.qcWeight,
    tier: obs.tier,
    subBasinId: obs.station.subBasinId,
    zone: obs.station.zone,
    stratumRole: obs.station.stratumRole,
    urbanFraction: obs.station.urbanFraction,
    coldPoolSusceptibility: obs.station.coldPoolSusceptibility,
    isCoastal: obs.station.zone === "coastal_marine" || obs.station.zone === "peninsula_exposed"
  };
}

interface ResolvedInversionGeometry {
  valleyFloorM: number;
  coldPoolDepthM: number;
  coldPoolTopM: number;
  coldPoolThicknessHpa: number;
  coldPoolTopPressureHpa: number;
  midSlopeTopM: number;
  alpineTopM: number;
  enclosureIndex: number;
  snowDepthTriggerCm: number;
  clearNightBaseLapseCPerKm: number;
  snowpackBoostFactor: number;
  maxSnowExtraCoolingC: number;
  shallowColdWedgeRule?: SurfaceRelativeInversionSpec["shallowColdWedgeRule"];
}

function resolveInversionGeometry(
  spec: ProvinceEngineSpec,
  surfacePressureEstHpa?: number | null
): ResolvedInversionGeometry {
  const canon = spec.inversionAndWedgeSpec;
  const alias = spec.inversion;
  const knots = spec.verticalProfileSpec?.piecewiseKnotsM ?? [0, 350, 1100, 2200];

  const valleyFloorM = Math.max(
    -50,
    alias?.valleyFloorM ?? canon?.basinFloorElevationM ?? knots[0] ?? 0
  );

  const pSfcEstHpa = isFiniteNum(surfacePressureEstHpa)
    ? clamp(surfacePressureEstHpa, 520, 1065)
    : estimateStandardSurfacePressureHpa(valleyFloorM);
  const rawDeltaPressureTop =
    alias?.deltaPressureTopHpa ?? canon?.deltaPressureTopHpa ?? 40;
  const coldPoolThicknessHpa = resolveColdPoolThicknessHpa(
    rawDeltaPressureTop,
    pSfcEstHpa,
    valleyFloorM
  );
  const coldPoolTopPressureHpa = Number(
    Math.max(480, pSfcEstHpa - coldPoolThicknessHpa).toFixed(1)
  );

  const fallbackHydrostaticDepthM = Math.max(
    180,
    knots[1] !== undefined ? knots[1] - valleyFloorM : coldPoolThicknessHpa * 9.2
  );
  const coldPoolDepthM = clamp(
    alias?.coldPoolDepthM ?? canon?.coldPoolMaxDepthM ?? fallbackHydrostaticDepthM,
    80,
    1200
  );
  const coldPoolTopM = valleyFloorM + coldPoolDepthM;
  const midSlopeTopM = Math.max(
    coldPoolTopM + 250,
    knots[2] ?? coldPoolTopM + 650
  );
  const alpineTopM = Math.max(
    midSlopeTopM + 300,
    knots[3] ?? spec.verticalProfileSpec?.maxPhysicalPeakM ?? midSlopeTopM + 900
  );

  const enclosureIndex = clamp(
    alias?.enclosureIndex ?? canon?.topographicEnclosureIndex ?? 0.45,
    0,
    1
  );
  const snowDepthTriggerCm = Math.max(
    0.5,
    canon?.snowAlbedoFeedback?.snowDepthTriggerCm ?? 3.0
  );
  const maxSnowExtraCoolingC = Math.max(
    0,
    canon?.snowAlbedoFeedback?.maxExtraRadiativeCoolingC ?? 2.5
  );

  // Physical nocturnal baseline lapse rate (°C/km) inside [Z_base, Z_i]:
  // Open coast (enclosure ~0.08) stays weakly negative (~-3.2 °C/km), while enclosed basins
  // (enclosure >= 0.75) establish positive radiative inversions (+2.5 .. +5.8 °C/km).
  const defaultClearNightLapse = -3.8 + 8.6 * enclosureIndex;
  const clearNightBaseLapseCPerKm = clamp(
    alias?.clearNightInversionLapseCPerKm ?? defaultClearNightLapse,
    -6.5,
    12.0
  );

  const defaultSnowBoost = 1 + clamp(maxSnowExtraCoolingC / 4.2, 0, 1.45);
  const snowpackBoostFactor = clamp(
    alias?.snowpackBoostFactor ?? defaultSnowBoost,
    1.0,
    2.8
  );

  return {
    valleyFloorM,
    coldPoolDepthM,
    coldPoolTopM,
    coldPoolThicknessHpa,
    coldPoolTopPressureHpa,
    midSlopeTopM,
    alpineTopM,
    enclosureIndex,
    snowDepthTriggerCm,
    clearNightBaseLapseCPerKm,
    snowpackBoostFactor,
    maxSnowExtraCoolingC,
    shallowColdWedgeRule: canon?.shallowColdWedgeRule
  };
}

function resolveEffectiveWind700Kmh(
  speedKmh?: number | null,
  speedMs?: number | null
): number | null {
  if (isFiniteNum(speedKmh)) return speedKmh;
  if (isFiniteNum(speedMs)) return speedMs * 3.6;
  return null;
}

function resolveColumnBarrierRegimeFlags(params: {
  spec: ProvinceEngineSpec;
  targetElevationM?: number | null;
  wind850DirDeg?: number | null;
  wind850SpeedKmh?: number | null;
  wind700DirDeg?: number | null;
  wind700SpeedKmh?: number | null;
  wind700Ms?: number | null;
  wind10mDirDeg?: number | null;
  shallowColdWedgeRule?: SurfaceRelativeInversionSpec["shallowColdWedgeRule"];
  targetSubBasinId?: string;
  stepBarrier?: StepBarrierDiagnosticInput | null;
}): StepBarrierFoehnVsUpslopeFlags {
  if (params.stepBarrier) {
    return classifyStepBarrierFoehnVsUpslope(params.stepBarrier);
  }

  const {
    spec,
    wind850DirDeg,
    wind850SpeedKmh,
    wind700DirDeg,
    wind10mDirDeg,
    shallowColdWedgeRule
  } = params;
  const effWind700Kmh = resolveEffectiveWind700Kmh(
    params.wind700SpeedKmh,
    params.wind700Ms
  );
  const refSubBasin = params.targetSubBasinId ?? spec.primaryCenter.subBasinId;

  const rules: readonly (DirectionalBarrierRule | ProvinceBarrierAliasRule)[] =
    spec.barriers && spec.barriers.length > 0
      ? spec.barriers
      : spec.directionalBarriers ?? [];

  const isHighPlateau1450 =
    (isFiniteNum(params.targetElevationM) && params.targetElevationM >= 1450) ||
    spec.primaryCenter.demVerifiedElevationM >= 1450 ||
    (spec.inversionAndWedgeSpec?.basinFloorElevationM ?? 0) >= 1450;

  const anyApplicableHighCrest = rules.some((r) => {
    const appBasins = r.applicableSubBasins ?? [];
    if (appBasins.length > 0 && refSubBasin && !appBasins.includes(refSubBasin)) {
      return false;
    }
    return r.crestPressureHpa !== undefined && r.crestPressureHpa <= 750;
  });

  const fallbackUpperDir = isHighPlateau1450
    ? (wind700DirDeg ?? wind850DirDeg ?? null)
    : (wind850DirDeg ?? wind700DirDeg ?? null);
  const fallbackUpperKmh = isHighPlateau1450
    ? (effWind700Kmh ?? wind850SpeedKmh ?? null)
    : (wind850SpeedKmh ?? effWind700Kmh ?? null);
  if (!isFiniteNum(fallbackUpperDir) || !isFiniteNum(fallbackUpperKmh)) {
    return { isGenuineLeeFoehn: false, isUpslopeOrographic: false };
  }

  // Shallow Balkan / continental cold-wedge guard: never trigger Foehn mixing if surface
  // cold advection shears sharply (>= minWindShearVs850Deg) against upper-level flow.
  // Above >= 1450 m or crestPressureHpa <= 750, 850 hPa is subterranean so 700 hPa is preferred.
  const wedgeUpperDir =
    (isHighPlateau1450 || anyApplicableHighCrest) && isFiniteNum(wind700DirDeg)
      ? wind700DirDeg
      : fallbackUpperDir;
  let wedgeBlocked = false;
  if (shallowColdWedgeRule && isFiniteNum(wind10mDirDeg)) {
    const inColdSfc = computeSectorAlignmentCos(
      wind10mDirDeg,
      shallowColdWedgeRule.surfaceColdSectorDeg.fromDeg,
      shallowColdWedgeRule.surfaceColdSectorDeg.toDeg
    ).inside;
    const shearDeg = angularDifferenceDeg(wind10mDirDeg, wedgeUpperDir);
    if (inColdSfc && shearDeg >= shallowColdWedgeRule.minWindShearVs850Deg) {
      wedgeBlocked = true;
    }
  }

  let matchedFoehn = false;
  let matchedUpslope = false;

  for (const r of rules) {
    const appBasins = r.applicableSubBasins ?? [];
    if (appBasins.length > 0 && refSubBasin && !appBasins.includes(refSubBasin)) {
      continue;
    }

    const prefers700 =
      isHighPlateau1450 ||
      (r.crestPressureHpa !== undefined && r.crestPressureHpa <= 750);
    const effDir =
      prefers700 && isFiniteNum(wind700DirDeg) ? wind700DirDeg : fallbackUpperDir;
    const effKmh =
      prefers700 && isFiniteNum(effWind700Kmh) ? effWind700Kmh : fallbackUpperKmh;

    if ("foehnSpec" in r) {
      const fAlign = r.foehnSpec.enabled
        ? computeSectorAlignmentCos(
            effDir,
            r.foehnSpec.windFromSectorDeg.fromDeg,
            r.foehnSpec.windFromSectorDeg.toDeg
          )
        : { inside: false, alignment: 0 };
      const uAlign = r.upslopeSpec.enabled
        ? computeSectorAlignmentCos(
            effDir,
            r.upslopeSpec.windFromSectorDeg.fromDeg,
            r.upslopeSpec.windFromSectorDeg.toDeg
          )
        : { inside: false, alignment: 0 };

      if (
        !wedgeBlocked &&
        fAlign.inside &&
        (effKmh / 3.6) * fAlign.alignment >= r.foehnSpec.minCrossCrestSpeedMs
      ) {
        matchedFoehn = true;
      }
      if (
        uAlign.inside &&
        (effKmh / 3.6) * uAlign.alignment >= r.upslopeSpec.minOnshoreOrUpslopeSpeedMs
      ) {
        matchedUpslope = true;
      }
    } else {
      if (!wedgeBlocked && r.foehnWindSectorDeg) {
        const align = computeSectorAlignmentCos(
          effDir,
          r.foehnWindSectorDeg.fromDeg,
          r.foehnWindSectorDeg.toDeg
        );
        const minKmh = r.minCrossWindKmh ?? 25;
        if (align.inside && effKmh * align.alignment >= minKmh) {
          matchedFoehn = true;
        }
      }
      if (r.upslopeWindSectorDeg) {
        const align = computeSectorAlignmentCos(
          effDir,
          r.upslopeWindSectorDeg.fromDeg,
          r.upslopeWindSectorDeg.toDeg
        );
        if (align.inside && (effKmh / 3.6) * align.alignment >= 4.0) {
          matchedUpslope = true;
        }
      }
    }
  }

  if (matchedUpslope && !matchedFoehn) {
    return { isGenuineLeeFoehn: false, isUpslopeOrographic: true };
  }
  if (matchedFoehn && !wedgeBlocked) {
    return { isGenuineLeeFoehn: true, isUpslopeOrographic: false };
  }
  return { isGenuineLeeFoehn: false, isUpslopeOrographic: false };
}

interface PairSlopeSample {
  slopeCPerKm: number;
  weight: number;
  dzKm: number;
  zLo: number;
  zHi: number;
}

function solveHuberWlsSlope(
  pairs: readonly PairSlopeSample[],
  minClamp = -10.4,
  maxClamp = 14.5
): { slopeCPerKm: number; effectiveWeight: number } | null {
  if (pairs.length === 0) return null;

  let num0 = 0;
  let den0 = 0;
  for (const p of pairs) {
    num0 += p.weight * p.slopeCPerKm;
    den0 += p.weight;
  }
  if (den0 <= 1e-9) return null;
  let est = num0 / den0;

  // 2-step IRLS Huber reweighting so a single faulty mountain/valley sensor cannot skew gamma_obs
  const huberDelta = 3.6; // °C/km
  for (let iter = 0; iter < 2; iter++) {
    let num = 0;
    let den = 0;
    for (const p of pairs) {
      const res = Math.abs(p.slopeCPerKm - est);
      const huberW = res <= huberDelta ? 1.0 : huberDelta / res;
      const w = p.weight * huberW;
      num += w * p.slopeCPerKm;
      den += w;
    }
    if (den > 1e-9) {
      est = num / den;
    }
  }

  return {
    slopeCPerKm: clamp(est, minClamp, maxClamp),
    effectiveWeight: den0
  };
}

/**
 * Solves the live 3-layer Z_base-relative vertical temperature profile for any Turkish province.
 */
export function computeProvinceLiveVerticalProfile(
  params: ComputeProvinceVerticalProfileParams
): ProvinceLiveVerticalProfile {
  const { spec } = params;
  const bounds = {
    minTempC: spec.qcBounds?.minPlausibleTempC ?? spec.qcAndMosBounds.minPlausibleTempC,
    maxTempC: spec.qcBounds?.maxPlausibleTempC ?? spec.qcAndMosBounds.maxPlausibleTempC
  };

  // Strict province firewall: zero cross-province station leakage into vertical lapse rate!
  const validStations = params.stations.filter((s) => {
    if (s.provinceCode !== spec.provinceCode) return false;
    if (!isFiniteNum(s.tempC) || !isFiniteNum(s.elevationM)) return false;
    if (s.tempC < bounds.minTempC || s.tempC > bounds.maxTempC) return false;
    if (s.qcWeight !== undefined && s.qcWeight <= 0) return false;
    if (s.ageMinutes !== undefined && s.ageMinutes > 180) return false;
    return true;
  });

  const observedStationPressure = validStations.find((s) =>
    isFiniteNum(s.pressureStationHpa)
  )?.pressureStationHpa;
  const geom = resolveInversionGeometry(
    spec,
    params.surfacePressureHpa ?? observedStationPressure ?? null
  );

  const observedSnowpack = validStations.some(
    (s) => isFiniteNum(s.snowDepthCm) && s.snowDepthCm >= geom.snowDepthTriggerCm
  );
  const snowpackActive = Boolean(params.hasSnowpack) || observedSnowpack;

  const effWind700Kmh = resolveEffectiveWind700Kmh(
    params.wind700SpeedKmh,
    params.wind700Ms
  );
  const refSubBasinForColumn = params.targetSubBasinId ?? spec.primaryCenter.subBasinId;
  const allBarrierRules: readonly (DirectionalBarrierRule | ProvinceBarrierAliasRule)[] =
    spec.barriers && spec.barriers.length > 0
      ? spec.barriers
      : spec.directionalBarriers ?? [];
  const hasHighCrestBarrier = allBarrierRules.some((r) => {
    const appBasins = r.applicableSubBasins ?? [];
    if (appBasins.length > 0 && refSubBasinForColumn && !appBasins.includes(refSubBasinForColumn)) {
      return false;
    }
    return r.crestPressureHpa !== undefined && r.crestPressureHpa <= 750;
  });
  const prefers700Upper =
    (isFiniteNum(params.targetElevationM) && params.targetElevationM >= 1450) ||
    spec.primaryCenter.demVerifiedElevationM >= 1450 ||
    geom.valleyFloorM >= 1450 ||
    hasHighCrestBarrier;

  const barrierFlags = resolveColumnBarrierRegimeFlags({
    spec,
    targetElevationM: params.targetElevationM,
    wind850DirDeg: params.wind850DirDeg,
    wind850SpeedKmh: params.wind850SpeedKmh,
    wind700DirDeg: params.wind700DirDeg,
    wind700SpeedKmh: effWind700Kmh,
    wind700Ms: params.wind700Ms,
    wind10mDirDeg: params.wind10mDirDeg,
    shallowColdWedgeRule: geom.shallowColdWedgeRule,
    targetSubBasinId: params.targetSubBasinId,
    stepBarrier: params.stepBarrier
  });
  const foehnActive = barrierFlags.isGenuineLeeFoehn && !barrierFlags.isUpslopeOrographic;

  const floorStations = validStations.filter(
    (s) => s.elevationM <= geom.coldPoolTopM + 60
  );
  const mountainStations = validStations.filter(
    (s) => s.elevationM >= geom.coldPoolTopM + 200
  );

  const floorRefTempC =
    floorStations.length > 0
      ? Number(
          (
            floorStations.reduce((acc, s) => acc + (s.tempC as number), 0) /
            floorStations.length
          ).toFixed(2)
        )
      : null;
  const mountainRefTempC =
    mountainStations.length > 0
      ? Number(
          (
            mountainStations.reduce((acc, s) => acc + (s.tempC as number), 0) /
            mountainStations.length
          ).toFixed(2)
        )
      : null;

  const meanStationRhPct = (() => {
    const rhStations = validStations.filter((s) => isFiniteNum(s.relHumidityPct));
    if (rhStations.length === 0) return null;
    return (
      rhStations.reduce((acc, s) => acc + (s.relHumidityPct as number), 0) /
      rhStations.length
    );
  })();

  const preferredUpperWindDir = prefers700Upper
    ? (params.wind700DirDeg ?? params.wind850DirDeg ?? null)
    : (params.wind850DirDeg ?? params.wind700DirDeg ?? null);
  const preferredUpperWindKmh = prefers700Upper
    ? (effWind700Kmh ?? params.wind850SpeedKmh ?? null)
    : (params.wind850SpeedKmh ?? effWind700Kmh ?? null);

  const waterBodyRegime = evaluateProvinceWaterBodyRegime({
    waterBodies: spec.waterBodies,
    subBasinId: params.targetSubBasinId ?? spec.primaryCenter.subBasinId,
    targetElevationM: params.targetElevationM,
    month: params.month ?? 1,
    windDirDeg: params.wind10mDirDeg ?? preferredUpperWindDir,
    windSpeedKmh: params.wind10mSpeedKmh ?? preferredUpperWindKmh,
    wind700DirDeg: params.wind700DirDeg,
    wind700SpeedKmh: effWind700Kmh,
    wind700Ms: params.wind700Ms,
    surfaceTempC: params.surfaceTempC ?? floorRefTempC,
    relHumidityPct: meanStationRhPct,
    temp850C: params.temp850C ?? null,
    temp700C: params.temp700C ?? null,
    precipMmHr: params.precipMmHr ?? null,
    liveWaterTempsByIdC: params.liveWaterTempsByIdC
  });

  // Physical prior lapse rates (°C/km) across [<= Z_i], [Z_i .. Z_mid], [> Z_mid]
  // At >= 1450 m (or crestPressureHpa <= 750), 850 hPa is underground so 700 hPa drives nocturnal wind damping.
  const isNight = params.isNight ?? false;
  const cloudFrac = clamp((params.cloudCoverPct ?? 35) / 100, 0, 1);
  const clearSkyFactor = Math.max(0.08, 1 - 0.84 * cloudFrac * cloudFrac);
  const upperWindMs = Math.max(0, preferredUpperWindKmh ?? 12) / 3.6;
  const wind10Ms = Math.max(0, params.wind10mSpeedKmh ?? upperWindMs * 0.55) / 3.6;
  const calmFactor = 1 / Math.sqrt(1 + (wind10Ms / 2.8) ** 2 + (upperWindMs / 8.5) ** 2);

  let priorLowerLapse = -6.2;
  let priorMidLapse = -6.1;
  let priorUpperLapse = -6.3;
  let snowpackAmplified = false;

  if (foehnActive) {
    priorLowerLapse = -9.4;
    priorMidLapse = -8.9;
    priorUpperLapse = -8.2;
  } else if (barrierFlags.isUpslopeOrographic) {
    // Moist windward orographic ascent — saturated pseudo-adiabatic column, never dry Foehn!
    priorLowerLapse = -5.3;
    priorMidLapse = -5.4;
    priorUpperLapse = -5.7;
  } else if (
    isNight ||
    (isFiniteNum(params.shortwaveRadiationWm2) &&
      params.shortwaveRadiationWm2 < 95 &&
      snowpackActive)
  ) {
    const radiativeDrive = clearSkyFactor * calmFactor;
    // Blend from neutral moist-mixed (-5.8 °C/km) under overcast/windy nights to clear-calm basin inversion
    let poolNightTarget = geom.clearNightBaseLapseCPerKm;
    if (snowpackActive) {
      snowpackAmplified = radiativeDrive >= 0.25 && geom.enclosureIndex >= 0.25;
      if (poolNightTarget > 0) {
        poolNightTarget =
          poolNightTarget * geom.snowpackBoostFactor +
          (geom.maxSnowExtraCoolingC / Math.max(0.2, geom.coldPoolDepthM / 1000)) * 0.35;
      } else {
        poolNightTarget +=
          (geom.snowpackBoostFactor - 1) * 4.5 +
          (geom.maxSnowExtraCoolingC / Math.max(0.2, geom.coldPoolDepthM / 1000)) * 0.55;
      }
    }
    poolNightTarget = clamp(poolNightTarget, -6.2, 13.5);
    priorLowerLapse = -5.8 * (1 - radiativeDrive) + poolNightTarget * radiativeDrive;
    priorMidLapse = clamp(-5.8 + 0.22 * Math.max(0, priorLowerLapse), -6.5, -2.5);
    priorUpperLapse = -6.2;
  } else {
    const highMoisture =
      validStations.some(
        (s) => (s.relHumidityPct ?? 0) >= 86 || s.isPrecipitating === true
      ) || waterBodyRegime.regime === "fog_stratus";
    priorLowerLapse = highMoisture ? -5.3 : -6.5;
    priorMidLapse = highMoisture ? -5.4 : -6.3;
    priorUpperLapse = highMoisture ? -5.7 : -6.4;
  }

  // Construct WLS station-pair slope samples
  const allPairs: PairSlopeSample[] = [];
  const poolPairs: PairSlopeSample[] = [];
  const midPairs: PairSlopeSample[] = [];
  const upperPairs: PairSlopeSample[] = [];

  const coupling = spec.barrierCouplingMatrix ?? {};

  for (let i = 0; i < validStations.length; i++) {
    for (let j = i + 1; j < validStations.length; j++) {
      const a = validStations[i];
      const b = validStations[j];
      const lo = a.elevationM <= b.elevationM ? a : b;
      const hi = a.elevationM <= b.elevationM ? b : a;

      const dzM = hi.elevationM - lo.elevationM;
      if (dzM < 140) continue;

      const distKm = haversineDistanceKm(lo.lat, lo.lon, hi.lat, hi.lon);
      if (distKm > 95) continue;

      const dzKm = dzM / 1000;
      const slopeCPerKm = ((hi.tempC as number) - (lo.tempC as number)) / dzKm;
      if (slopeCPerKm < -12.5 || slopeCPerKm > 18.0) continue;

      const wLo = clamp(lo.qcWeight ?? 1.0, 0.05, 1.5);
      const wHi = clamp(hi.qcWeight ?? 1.0, 0.05, 1.5);
      const spatialW = Math.exp(-((distKm / 52) ** 2));
      const basinCoup =
        lo.subBasinId && hi.subBasinId
          ? coupling[lo.subBasinId]?.[hi.subBasinId] ?? (lo.subBasinId === hi.subBasinId ? 1.0 : 0.45)
          : 0.7;

      // Exact WLS slope weight proportional to (dzKm)^2
      const pairWeight = wLo * wHi * dzKm * dzKm * spatialW * Math.max(0.2, basinCoup);
      const sample: PairSlopeSample = {
        slopeCPerKm,
        weight: pairWeight,
        dzKm,
        zLo: lo.elevationM,
        zHi: hi.elevationM
      };
      allPairs.push(sample);

      // Assign to layer buckets based on vertical span overlap
      const overlapPool = Math.max(
        0,
        Math.min(hi.elevationM, geom.coldPoolTopM + 150) - Math.max(lo.elevationM, geom.valleyFloorM - 100)
      );
      const overlapMid = Math.max(
        0,
        Math.min(hi.elevationM, geom.midSlopeTopM + 150) - Math.max(lo.elevationM, geom.coldPoolTopM - 100)
      );
      const overlapUpper = Math.max(
        0,
        hi.elevationM - Math.max(lo.elevationM, geom.midSlopeTopM - 100)
      );

      if (overlapPool >= 0.45 * dzM || (lo.elevationM <= geom.coldPoolTopM && hi.elevationM <= geom.midSlopeTopM)) {
        poolPairs.push({ ...sample, weight: pairWeight * Math.max(0.35, overlapPool / dzM) });
      }
      if (overlapMid >= 0.35 * dzM) {
        midPairs.push({ ...sample, weight: pairWeight * (overlapMid / dzM) });
      }
      if (overlapUpper >= 0.35 * dzM) {
        upperPairs.push({ ...sample, weight: pairWeight * (overlapUpper / dzM) });
      }
    }
  }

  const globalWls = solveHuberWlsSlope(allPairs);
  const poolWls = solveHuberWlsSlope(poolPairs);
  const midWls = solveHuberWlsSlope(midPairs);
  const upperWls = solveHuberWlsSlope(upperPairs);

  const maxSpanKm = allPairs.reduce((mx, p) => Math.max(mx, p.dzKm), 0);
  const globalObsCred =
    globalWls !== null
      ? clamp((globalWls.effectiveWeight / 0.18) * clamp(maxSpanKm / 0.35, 0.25, 1.0), 0, 0.94)
      : 0;

  let lowerPoolLapseCPerKm: number;
  let midSlopeLapseCPerKm: number;
  let upperAlpineLapseCPerKm: number;

  if (poolWls !== null) {
    const credPool = clamp(poolWls.effectiveWeight / 0.12, 0.25, 0.94);
    lowerPoolLapseCPerKm = credPool * poolWls.slopeCPerKm + (1 - credPool) * priorLowerLapse;
  } else if (globalWls !== null) {
    lowerPoolLapseCPerKm =
      globalObsCred * Math.max(globalWls.slopeCPerKm, priorLowerLapse) +
      (1 - globalObsCred) * priorLowerLapse;
  } else {
    lowerPoolLapseCPerKm = priorLowerLapse;
  }

  if (midWls !== null) {
    const credMid = clamp(midWls.effectiveWeight / 0.14, 0.25, 0.92);
    midSlopeLapseCPerKm = credMid * midWls.slopeCPerKm + (1 - credMid) * priorMidLapse;
  } else if (globalWls !== null && poolWls === null) {
    midSlopeLapseCPerKm =
      globalObsCred * globalWls.slopeCPerKm + (1 - globalObsCred) * priorMidLapse;
  } else {
    midSlopeLapseCPerKm = priorMidLapse;
  }

  if (upperWls !== null) {
    const credUp = clamp(upperWls.effectiveWeight / 0.14, 0.25, 0.92);
    upperAlpineLapseCPerKm = credUp * upperWls.slopeCPerKm + (1 - credUp) * priorUpperLapse;
  } else if (globalWls !== null && midWls === null && poolWls === null) {
    upperAlpineLapseCPerKm =
      0.65 * globalObsCred * globalWls.slopeCPerKm +
      (1 - 0.65 * globalObsCred) * priorUpperLapse;
  } else {
    upperAlpineLapseCPerKm = priorUpperLapse;
  }

  lowerPoolLapseCPerKm = clamp(lowerPoolLapseCPerKm, -10.2, 14.5);
  midSlopeLapseCPerKm = clamp(midSlopeLapseCPerKm, -10.0, 10.5);
  upperAlpineLapseCPerKm = clamp(upperAlpineLapseCPerKm, -10.0, 8.5);

  const compositePrior = 0.45 * priorLowerLapse + 0.35 * priorMidLapse + 0.2 * priorUpperLapse;
  const lapseRateCPerKm =
    globalWls !== null
      ? clamp(
          globalObsCred * globalWls.slopeCPerKm + (1 - globalObsCred) * compositePrior,
          -10.2,
          13.5
        )
      : clamp(
          0.5 * lowerPoolLapseCPerKm + 0.3 * midSlopeLapseCPerKm + 0.2 * upperAlpineLapseCPerKm,
          -10.2,
          13.5
        );

  const modeledPoolJumpC =
    lowerPoolLapseCPerKm > 0
      ? (lowerPoolLapseCPerKm * geom.coldPoolDepthM) / 1000
      : 0;
  const measuredJumpC =
    floorRefTempC !== null && mountainRefTempC !== null
      ? Math.max(0, mountainRefTempC - floorRefTempC)
      : 0;
  const inversionStrengthC = Number(Math.max(modeledPoolJumpC, measuredJumpC).toFixed(2));

  let boundaryLayerState: ProvinceBoundaryLayerState = "STANDARD_MIXED";
  if (foehnActive && lowerPoolLapseCPerKm <= -7.8) {
    boundaryLayerState = "FOEHN_MIXED";
  } else if (
    lowerPoolLapseCPerKm >= 1.5 ||
    lapseRateCPerKm >= 1.2 ||
    inversionStrengthC >= 1.5
  ) {
    boundaryLayerState = "STRONG_INVERSION";
  } else if (lowerPoolLapseCPerKm >= -1.2 || lapseRateCPerKm >= -1.5) {
    boundaryLayerState = "SHALLOW_INVERSION";
  } else if (
    barrierFlags.isUpslopeOrographic ||
    (lowerPoolLapseCPerKm >= -5.6 &&
      validStations.some((s) => (s.relHumidityPct ?? 0) >= 85 || s.isPrecipitating === true))
  ) {
    boundaryLayerState = "MOIST_OROGRAPHIC";
  }

  return {
    provinceCode: spec.provinceCode,
    valleyFloorM: Math.round(geom.valleyFloorM),
    coldPoolDepthM: Math.round(geom.coldPoolDepthM),
    coldPoolTopM: Math.round(geom.coldPoolTopM),
    coldPoolThicknessHpa: geom.coldPoolThicknessHpa,
    coldPoolTopPressureHpa: geom.coldPoolTopPressureHpa,
    midSlopeTopM: Math.round(geom.midSlopeTopM),
    alpineTopM: Math.round(geom.alpineTopM),
    lapseRateCPerKm: Number(lapseRateCPerKm.toFixed(3)),
    lowerPoolLapseCPerKm: Number(lowerPoolLapseCPerKm.toFixed(3)),
    midSlopeLapseCPerKm: Number(midSlopeLapseCPerKm.toFixed(3)),
    upperAlpineLapseCPerKm: Number(upperAlpineLapseCPerKm.toFixed(3)),
    observedWlsLapseCPerKm:
      globalWls !== null ? Number(globalWls.slopeCPerKm.toFixed(3)) : null,
    inversionStrengthC,
    boundaryLayerState,
    floorRefTempC,
    mountainRefTempC,
    measuredPairCount: allPairs.length,
    isDirectlyMeasured: globalWls !== null && allPairs.length >= 1,
    snowpackAmplified,
    foehnMixedActive: foehnActive,
    isGenuineLeeFoehn: barrierFlags.isGenuineLeeFoehn,
    isUpslopeOrographic: barrierFlags.isUpslopeOrographic,
    waterBodyRegime
  };
}

/**
 * Integrates exact piecewise vertical temperature difference ΔT(zFrom -> zTo) [°C]
 * across the Z_base-relative 3-layer profile:
 *  - Layer 1: z <= Z_i (`coldPoolTopM`) -> `lowerPoolLapseCPerKm`
 *  - Layer 2: Z_i < z <= `midSlopeTopM` -> `midSlopeLapseCPerKm`
 *  - Layer 3: z > `midSlopeTopM`        -> `upperAlpineLapseCPerKm`
 */
export function integrateProvinceVerticalDeltaC(
  zFromM: number,
  zToM: number,
  profile: ProvinceLiveVerticalProfile
): number {
  if (!Number.isFinite(zFromM) || !Number.isFinite(zToM)) return 0;
  if (Math.abs(zToM - zFromM) < 1e-6) return 0;

  const sign = zToM >= zFromM ? 1 : -1;
  const z0 = Math.min(zFromM, zToM);
  const z1 = Math.max(zFromM, zToM);

  const kPool = profile.coldPoolTopM;
  const kMid = Math.max(kPool, profile.midSlopeTopM);

  const segPoolM = Math.max(0, Math.min(z1, kPool) - Math.min(z0, kPool));
  const segMidM = Math.max(
    0,
    Math.min(z1, kMid) - Math.max(kPool, Math.min(z0, kMid))
  );
  const segUpperM = Math.max(0, z1 - Math.max(kMid, z0));

  const deltaC =
    (segPoolM * profile.lowerPoolLapseCPerKm +
      segMidM * profile.midSlopeLapseCPerKm +
      segUpperM * profile.upperAlpineLapseCPerKm) /
    1000;

  return sign * deltaC;
}
