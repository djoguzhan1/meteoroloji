/**
 * ATMOS v5.0 — Wave 2B (FİZİK-07): National Synoptic Regime Resolver, Local ALARO
 * Distance/Elevation Transporter & Wet-Gate, Day-0 Gauge-vs-NWP Mass Reconciler,
 * and 12-Province Custom Column Physics Hook Runner
 * File: lib/provinces/national-synoptic-bridge.ts
 *
 * Pure, side-effect-free TypeScript / ESM bridge module — ZERO `node:*` imports.
 * Built for direct invocation by `lib/weather.ts` (`ORCH-W2` in Wave 4) across all
 * 80 non-Bursa Turkish provinces (`TR-01..TR-81` excluding `TR-16`).
 */

import type { BursaSynopticRegime } from "../topographic-cressman";
import { TR81_CLIMATOLOGY_1991_2020 } from "./climatology-1991-2020";
import {
  isTrueMarineWaterBody,
  type DirectionalBarrierEffect
} from "./engine/province-cressman";
import {
  evaluateProvinceWaterBodyRegime,
  haversineDistanceKm,
  integrateProvinceVerticalDeltaC,
  type ProvinceBoundaryLayerState,
  type ProvinceEngineSpec,
  type ProvinceLiveVerticalProfile,
  type ProvinceWaterBodyRegimeAssessment
} from "./engine/province-vertical-profile";
import type {
  MgmNationalHourlyStep,
  MgmProvinceForecastBundle,
  NationalProvinceMeshSnapshot,
  NationalQcObservation
} from "./mgm-national-live";
import type {
  DonorClusterId,
  ProvinceCustomColumnPhysicsAdjustment,
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec,
  ProvinceZoneKind,
  TrProvinceCode
} from "./types";

// ============================================================================
// Internal Pure Numeric Helpers
// ============================================================================

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function normalizeDeg360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

// ============================================================================
// 1. Directional Barrier -> National Synoptic Regime Resolver
// ============================================================================

export type NationalSynopticRegime =
  | "LODOS_FOEHN"
  | "OROGRAPHIC_UPSLOPE"
  | "COLD_POOL_INVERSION"
  | "SEA_EFFECT_CONVECTIVE"
  | "NEUTRAL_SYNOPTIC";

export interface ResolveNationalSynopticRegimeInput {
  readonly spec?: ProvinceEngineSpec | null;
  readonly subBasinId?: string;
  readonly barrierEffect?: Partial<DirectionalBarrierEffect> | null;
  /** Optional direct barrier scalars when caller passes unpacked fields */
  readonly isGenuineLeeFoehn?: boolean;
  readonly isUpslopeOrographic?: boolean;
  readonly foehnTempDeltaC?: number | null;
  readonly precipMultiplier?: number | null;
  readonly foehnBlockedByColdWedge?: boolean;
  /** Boundary-layer & cold-pool diagnostics */
  readonly verticalProfile?: Pick<
    ProvinceLiveVerticalProfile,
    | "boundaryLayerState"
    | "inversionStrengthC"
    | "lowerPoolLapseCPerKm"
    | "lapseRateCPerKm"
    | "waterBodyRegime"
  > | null;
  readonly boundaryLayerState?: ProvinceBoundaryLayerState | null;
  readonly inversionStrengthC?: number | null;
  readonly radiativeNightSignal?: number | null;
  readonly stratusLockActive?: boolean;
  readonly isNight?: boolean;
  readonly cloudCoverPct?: number | null;
  readonly wind10mSpeedKmh?: number | null;
  readonly wind10mDirDeg?: number | null;
  readonly wind850DirDeg?: number | null;
  readonly wind850SpeedKmh?: number | null;
  /** Sea / deep-lake convective diagnostics */
  readonly waterBodyRegime?: Partial<ProvinceWaterBodyRegimeAssessment> | null;
  readonly dekStatus?: "none" | "watch" | "moderate_dek" | "heavy_dek" | null;
  readonly month?: number | null;
  readonly surfaceTempC?: number | null;
  readonly relHumidityPct?: number | null;
  readonly temp850C?: number | null;
  readonly temp700C?: number | null;
  readonly precipMmHr?: number | null;
  readonly liveWaterTempC?: number | null;
  readonly liveWaterTempsByIdC?: Readonly<Record<string, number>>;
}

export interface NationalSynopticRegimeResolution {
  readonly regime: NationalSynopticRegime;
  /** Adapter regime safe to pass directly into `fusePrecipitationPmqm({ regime })` */
  readonly pmqmCompatibleRegime: BursaSynopticRegime;
  /** Strictly `false` on windward upslope, sea-effect, cold-pool, and neutral regimes */
  readonly suppressFoehnDrizzle: boolean;
  readonly isGenuineLeeFoehn: boolean;
  readonly isUpslopeOrographic: boolean;
  readonly isColdPoolInversion: boolean;
  readonly isSeaEffectConvective: boolean;
  readonly effectivePrecipMultiplier: number;
}

/**
 * Resolves the physical synoptic & mesoscale regime for any national province step.
 *
 * Critical Error Shield:
 * Old `weather.ts` invoked Bursa's `classifyBursaSynopticRegime` on every province, classifying
 * any southerly flow (`170°..240°`) as `"LODOS_FOEHN"` and suppressing frontal/orographic rain
 * on windward coastal mountains (Muğla, Aydın, Antalya, Hatay, Rize, etc.).
 *
 * Here:
 * - `"OROGRAPHIC_UPSLOPE"` is selected whenever flow ascends a coastal/valley barrier
 *   (`isUpslopeOrographic === true` OR `precipMultiplier >= 1.05`) and strictly enforces
 *   `suppressFoehnDrizzle = false`.
 * - `"LODOS_FOEHN"` is selected ONLY on genuine leeward Foehn descent (`!isUpslope` AND
 *   `!foehnBlockedByColdWedge` AND (`barrierEffect.isGenuineLeeFoehn === true` OR
 *   (`foehnTempDeltaC >= 0.8 && precipMultiplier <= 0.85`))).
 * - `"SEA_EFFECT_CONVECTIVE"` is selected when marine (`open_sea | inland_sea`) or deep high-fetch
 *   lake (`>= 80 km` fetch, e.g. Lake Van) convective instability is active (`watch | moderate_dek | heavy_dek`).
 * - `"COLD_POOL_INVERSION"` is selected when basin cold-pool / radiative inversion / stratus lock /
 *   shallow cold wedge dominates.
 * - Otherwise returns `"NEUTRAL_SYNOPTIC"`.
 */
export function resolveNationalSynopticRegime(
  input: ResolveNationalSynopticRegimeInput
): NationalSynopticRegimeResolution {
  const bEff = input.barrierEffect ?? null;

  const precipMult = isFiniteNum(bEff?.precipMultiplier)
    ? bEff.precipMultiplier
    : isFiniteNum(input.precipMultiplier)
      ? input.precipMultiplier
      : 1.0;

  const foehnDeltaC = isFiniteNum(bEff?.foehnTempDeltaC)
    ? bEff.foehnTempDeltaC
    : isFiniteNum(input.foehnTempDeltaC)
      ? input.foehnTempDeltaC
      : 0;

  const blockedByWedge = Boolean(
    bEff?.foehnBlockedByColdWedge ?? input.foehnBlockedByColdWedge ?? false
  );

  // 1. Windward moist upslope check FIRST — unconditionally blocks false lee-Foehn classification
  const isUpslopeOrographic =
    Boolean(bEff?.isUpslopeOrographic ?? input.isUpslopeOrographic ?? false) ||
    bEff?.activeRegime === "UPSLOPE_OROGRAPHIC" ||
    precipMult >= 1.05;

  // 2. Genuine leeward Foehn check — never triggered by southerly wind direction alone
  const rawLeeFoehnFlag = Boolean(
    bEff?.isGenuineLeeFoehn ?? input.isGenuineLeeFoehn ?? false
  );
  const qualifiesDiagnosticLeeFoehn = foehnDeltaC >= 0.8 && precipMult <= 0.85;
  const isGenuineLeeFoehn =
    !isUpslopeOrographic &&
    !blockedByWedge &&
    (rawLeeFoehnFlag || qualifiesDiagnosticLeeFoehn);

  // 3. Sea-effect / controlled deep-lake convective check (respects Wave-2A freshwater false-DEK ban)
  let resolvedWbRegime: Partial<ProvinceWaterBodyRegimeAssessment> | null =
    input.waterBodyRegime ?? input.verticalProfile?.waterBodyRegime ?? null;

  if (
    resolvedWbRegime === null &&
    input.spec &&
    input.spec.waterBodies.length > 0 &&
    (isFiniteNum(input.temp850C) || isFiniteNum(input.temp700C))
  ) {
    resolvedWbRegime = evaluateProvinceWaterBodyRegime({
      spec: input.spec,
      subBasinId: input.subBasinId,
      month: input.month ?? null,
      windDirDeg: input.wind10mDirDeg ?? input.wind850DirDeg ?? null,
      windSpeedKmh: input.wind10mSpeedKmh ?? input.wind850SpeedKmh ?? null,
      surfaceTempC: input.surfaceTempC ?? null,
      relHumidityPct: input.relHumidityPct ?? null,
      temp850C: input.temp850C ?? null,
      temp700C: input.temp700C ?? null,
      precipMmHr: input.precipMmHr ?? null,
      liveWaterTempC: input.liveWaterTempC ?? null,
      liveWaterTempsByIdC: input.liveWaterTempsByIdC
    });
  }

  const wbDekStatus = resolvedWbRegime?.dekStatus ?? input.dekStatus ?? "none";
  const wbRegimeKind = resolvedWbRegime?.regime ?? "none";
  const wbEligibleForSeaEffect =
    resolvedWbRegime !== null
      ? (resolvedWbRegime.isTrueSeaBody === true ||
          resolvedWbRegime.isControlledDeepLakeEffect === true) &&
        resolvedWbRegime.suppressedInlandFalseDek !== true
      : input.spec
        ? input.spec.waterBodies.some(
            (wb) =>
              isTrueMarineWaterBody(wb) ||
              (wb.kind === "alkaline_lake" && wb.effectiveFetchKm >= 80)
          )
        : Boolean(input.dekStatus && input.dekStatus !== "none");

  const isSeaEffectConvective =
    wbEligibleForSeaEffect &&
    (wbDekStatus === "watch" ||
      wbDekStatus === "moderate_dek" ||
      wbDekStatus === "heavy_dek" ||
      wbRegimeKind === "watch" ||
      wbRegimeKind === "moderate_dek" ||
      wbRegimeKind === "heavy_dek");

  // 4. Basin cold-pool / thermal inversion / stratus-lock / cold-wedge check
  const bState =
    input.boundaryLayerState ?? input.verticalProfile?.boundaryLayerState ?? null;
  const invStrengthC = isFiniteNum(input.inversionStrengthC)
    ? input.inversionStrengthC
    : isFiniteNum(input.verticalProfile?.inversionStrengthC)
      ? input.verticalProfile.inversionStrengthC
      : 0;
  const lowerPoolLapse = isFiniteNum(input.verticalProfile?.lowerPoolLapseCPerKm)
    ? input.verticalProfile.lowerPoolLapseCPerKm
    : null;
  const wind10Kmh = isFiniteNum(input.wind10mSpeedKmh) ? input.wind10mSpeedKmh : null;
  const enclosureIdx = clamp(
    input.spec?.inversionAndWedgeSpec.topographicEnclosureIndex ?? 0.5,
    0,
    1
  );
  const radNight = isFiniteNum(input.radiativeNightSignal)
    ? input.radiativeNightSignal
    : 0;

  const calmEnoughForPool = wind10Kmh === null || wind10Kmh <= 22;
  const isColdPoolInversion =
    !isUpslopeOrographic &&
    !isGenuineLeeFoehn &&
    !isSeaEffectConvective &&
    (blockedByWedge ||
      input.stratusLockActive === true ||
      (calmEnoughForPool &&
        (bState === "STRONG_INVERSION" ||
          bState === "SHALLOW_INVERSION" ||
          invStrengthC >= 1.5 ||
          (lowerPoolLapse !== null && lowerPoolLapse >= 0.5))) ||
      (radNight >= 0.55 && enclosureIdx >= 0.45 && (wind10Kmh ?? 0) <= 12));

  let regime: NationalSynopticRegime = "NEUTRAL_SYNOPTIC";
  let pmqmCompatibleRegime: BursaSynopticRegime = "SYNOPTIC_TRANSITION";
  let suppressFoehnDrizzle = false;

  if (isUpslopeOrographic) {
    regime = "OROGRAPHIC_UPSLOPE";
    pmqmCompatibleRegime = "POYRAZ_KARAYEL_ADV";
    suppressFoehnDrizzle = false;
  } else if (isGenuineLeeFoehn) {
    regime = "LODOS_FOEHN";
    pmqmCompatibleRegime = "LODOS_FOEHN";
    suppressFoehnDrizzle = true;
  } else if (isSeaEffectConvective) {
    regime = "SEA_EFFECT_CONVECTIVE";
    pmqmCompatibleRegime = "CONVECTIVE_UNSTABLE";
    suppressFoehnDrizzle = false;
  } else if (isColdPoolInversion) {
    regime = "COLD_POOL_INVERSION";
    pmqmCompatibleRegime = "OVA_INVERSION_CALM";
    suppressFoehnDrizzle = false;
  }

  return Object.freeze({
    regime,
    pmqmCompatibleRegime,
    suppressFoehnDrizzle,
    isGenuineLeeFoehn,
    isUpslopeOrographic,
    isColdPoolInversion,
    isSeaEffectConvective,
    effectivePrecipMultiplier: Number(clamp(precipMult, 0.15, 2.8).toFixed(3))
  });
}

// ============================================================================
// 2. Hourly MGM ALARO Elevation & Distance-Aware Transporter
// ============================================================================

export const ALARO_HORIZ_DECAY_SCALE_KM = 48.0;
export const ALARO_VERT_DECAY_SCALE_M = 650.0;
export const ALARO_MIN_LAPSE_C_PER_KM = -9.5;
export const ALARO_MAX_LAPSE_C_PER_KM = 4.0;

export interface TransportNationalAlaroInput {
  readonly spec: Pick<
    ProvinceSpec,
    "primaryCenter" | "calibrationTier" | "qcAndMosBounds"
  >;
  readonly targetLat: number;
  readonly targetLon: number;
  readonly targetElevationM: number;
  /** Raw hourly MGM ALARO step or temperature scalar */
  readonly alaroStep?: Pick<
    MgmNationalHourlyStep,
    "tempC" | "rhPct" | "windSpeedKmh" | "isWet"
  > | null;
  readonly rawAlaroTempC?: number | null;
  /** Optional MGM forecast bundle or mesh snapshot carrying `saatlikStationLat/Lon/ElevM` */
  readonly forecastBundle?: Pick<
    MgmProvinceForecastBundle,
    "saatlikStationLat" | "saatlikStationLon" | "saatlikStationElevM"
  > | null;
  readonly meshSnapshot?: Pick<
    NationalProvinceMeshSnapshot,
    "saatlikStationLat" | "saatlikStationLon" | "saatlikStationElevM"
  > | null;
  /** Explicit station metadata overrides (take precedence if finite) */
  readonly saatlikStationLat?: number | null;
  readonly saatlikStationLon?: number | null;
  readonly saatlikStationElevM?: number | null;
  /** Vertical lapse-rate inputs */
  readonly verticalProfile?: ProvinceLiveVerticalProfile | null;
  readonly lapseRateCPerKm?: number | null;
  /** Blend weight & lead-hour scaling */
  readonly leadHours?: number;
  readonly baseAlaroBlendWeight?: number | null;
  /** Optional NWP station-level reference temperature to pre-attenuate `mosHookTempC` by `w_dist` */
  readonly nwpReferenceTempC?: number | null;
}

export interface TransportNationalAlaroResult {
  readonly hasValidAlaroTemp: boolean;
  readonly rawAlaroTempC: number | null;
  readonly referenceElevationM: number;
  readonly referenceStationLat: number;
  readonly referenceStationLon: number;
  readonly usedExactSaatlikElevation: boolean;
  readonly stationDistanceKm: number;
  readonly deltaElevationM: number;
  readonly effectiveLapseCPerKm: number;
  readonly elevationDeltaC: number;
  readonly transportedTempC: number | null;
  /** Spatial + hypsometric Gaussian decay `exp(-(d/48)^2) * exp(-(|z_t - z_ref|/650)^2)` in [0, 1] */
  readonly distanceAttenuationWeight: number;
  /** Effective ALARO blend weight after horizon ramp and `w_dist` attenuation */
  readonly effectiveAlaroBlendWeight: number;
  /**
   * Temperature suitable to pass into `evaluateProvinceCalibratedHour({ mgmAlaroHourly: { tempC } })`:
   * - If `nwpReferenceTempC` is supplied, pre-attenuates `(transportedTempC - nwpReferenceTempC)` by `w_dist`
   *   so `evaluateProvinceCalibratedHour` realizes the exact `effectiveAlaroBlendWeight`.
   * - Otherwise returns `transportedTempC` when `distanceAttenuationWeight >= 0.15`, or `null` when
   *   the ALARO station is too distant/hypsometrically decoupled to pull the target.
   */
  readonly mosHookTempC: number | null;
}

function resolveSaatlikStationGeometry(params: {
  spec: Pick<ProvinceSpec, "primaryCenter">;
  saatlikStationLat?: number | null;
  saatlikStationLon?: number | null;
  saatlikStationElevM?: number | null;
  forecastBundle?: Pick<
    MgmProvinceForecastBundle,
    "saatlikStationLat" | "saatlikStationLon" | "saatlikStationElevM"
  > | null;
  meshSnapshot?: Pick<
    NationalProvinceMeshSnapshot,
    "saatlikStationLat" | "saatlikStationLon" | "saatlikStationElevM"
  > | null;
}): {
  referenceElevationM: number;
  referenceStationLat: number;
  referenceStationLon: number;
  usedExactSaatlikElevation: boolean;
} {
  const candElev =
    params.saatlikStationElevM ??
    params.forecastBundle?.saatlikStationElevM ??
    params.meshSnapshot?.saatlikStationElevM ??
    null;
  const usedExactSaatlikElevation = isFiniteNum(candElev) && candElev >= -50;
  const referenceElevationM = usedExactSaatlikElevation
    ? candElev
    : params.spec.primaryCenter.demVerifiedElevationM;

  const candLat =
    params.saatlikStationLat ??
    params.forecastBundle?.saatlikStationLat ??
    params.meshSnapshot?.saatlikStationLat ??
    null;
  const candLon =
    params.saatlikStationLon ??
    params.forecastBundle?.saatlikStationLon ??
    params.meshSnapshot?.saatlikStationLon ??
    null;

  const hasExactCoords =
    isFiniteNum(candLat) &&
    isFiniteNum(candLon) &&
    Math.abs(candLat) <= 90 &&
    Math.abs(candLon) <= 180;

  return {
    referenceElevationM,
    referenceStationLat: hasExactCoords ? candLat : params.spec.primaryCenter.lat,
    referenceStationLon: hasExactCoords ? candLon : params.spec.primaryCenter.lon,
    usedExactSaatlikElevation
  };
}

/**
 * Transports an hourly MGM ALARO 4.5 km station forecast to `(targetLat, targetLon, targetElevationM)`
 * using the exact `saatlikStationElevM` (`refElevM = saatlikStationElevM ?? spec.primaryCenter.demVerifiedElevationM`),
 * clamped effective lapse rate `[-9.5, +4.0] °C/km`, and Gaussian distance + elevation attenuation:
 *   w_dist = exp(-(d_station / 48)^2) * exp(-(|z_t - z_ref| / 650)^2)
 *
 * Eliminates the old `+3.84 °C` Muğla (`646 m`) -> Bodrum (`26 m`) phantom warming bug when Bodrum
 * is already served by its own `~26 m` coastal `saatlik` station, while damping distant upland
 * fallback stations when a coastal/mountain district lacks a dedicated `saatlik` station.
 */
export function transportNationalAlaroToTarget(
  input: TransportNationalAlaroInput
): TransportNationalAlaroResult {
  const geom = resolveSaatlikStationGeometry(input);

  const stationDistanceKm = haversineDistanceKm(
    input.targetLat,
    input.targetLon,
    geom.referenceStationLat,
    geom.referenceStationLon
  );
  const deltaElevationM = input.targetElevationM - geom.referenceElevationM;
  const absDeltaElevM = Math.abs(deltaElevationM);

  const wHoriz = Math.exp(-((stationDistanceKm / ALARO_HORIZ_DECAY_SCALE_KM) ** 2));
  const wVert = Math.exp(-((absDeltaElevM / ALARO_VERT_DECAY_SCALE_M) ** 2));
  const distanceAttenuationWeight = clamp(wHoriz * wVert, 0, 1);

  const defaultBaseWeight =
    input.spec.calibrationTier === "TIER_A_WMO" ? 0.12 : 0.24;
  const baseWeight = clamp(
    isFiniteNum(input.baseAlaroBlendWeight)
      ? input.baseAlaroBlendWeight
      : defaultBaseWeight,
    0,
    0.5
  );

  const leadH = isFiniteNum(input.leadHours) ? Math.max(0, input.leadHours) : 0;
  const horizonRamp =
    leadH <= 36
      ? 1.0
      : leadH <= 72
        ? 0.5 * (1 + Math.cos(((leadH - 36) / 36) * Math.PI))
        : 0.0;

  // Effective lapse rate strictly clamped to [-9.5, +4.0] °C/km
  let rawEffectiveLapseCPerKm: number;
  if (input.verticalProfile && absDeltaElevM >= 1.0) {
    const rawIntegratedDeltaC = integrateProvinceVerticalDeltaC(
      geom.referenceElevationM,
      input.targetElevationM,
      input.verticalProfile
    );
    rawEffectiveLapseCPerKm = rawIntegratedDeltaC / (deltaElevationM / 1000);
  } else if (input.verticalProfile && isFiniteNum(input.verticalProfile.lapseRateCPerKm)) {
    rawEffectiveLapseCPerKm = input.verticalProfile.lapseRateCPerKm;
  } else if (isFiniteNum(input.lapseRateCPerKm)) {
    rawEffectiveLapseCPerKm = input.lapseRateCPerKm;
  } else {
    rawEffectiveLapseCPerKm = -6.2;
  }

  const effectiveLapseCPerKm = clamp(
    rawEffectiveLapseCPerKm,
    ALARO_MIN_LAPSE_C_PER_KM,
    ALARO_MAX_LAPSE_C_PER_KM
  );

  const elevationDeltaC =
    absDeltaElevM < 0.5 ? 0 : effectiveLapseCPerKm * (deltaElevationM / 1000);

  const candRawTemp = isFiniteNum(input.rawAlaroTempC)
    ? input.rawAlaroTempC
    : isFiniteNum(input.alaroStep?.tempC)
      ? input.alaroStep.tempC
      : null;

  const bounds = input.spec.qcAndMosBounds;
  const hasValidAlaroTemp =
    candRawTemp !== null &&
    candRawTemp >= bounds.minPlausibleTempC &&
    candRawTemp <= bounds.maxPlausibleTempC;

  if (!hasValidAlaroTemp || candRawTemp === null) {
    return Object.freeze({
      hasValidAlaroTemp: false,
      rawAlaroTempC: null,
      referenceElevationM: geom.referenceElevationM,
      referenceStationLat: geom.referenceStationLat,
      referenceStationLon: geom.referenceStationLon,
      usedExactSaatlikElevation: geom.usedExactSaatlikElevation,
      stationDistanceKm: Number(stationDistanceKm.toFixed(3)),
      deltaElevationM: Number(deltaElevationM.toFixed(1)),
      effectiveLapseCPerKm: Number(effectiveLapseCPerKm.toFixed(3)),
      elevationDeltaC: Number(elevationDeltaC.toFixed(3)),
      transportedTempC: null,
      distanceAttenuationWeight: Number(distanceAttenuationWeight.toFixed(4)),
      effectiveAlaroBlendWeight: 0,
      mosHookTempC: null
    });
  }

  const transportedTempC = clamp(
    candRawTemp + elevationDeltaC,
    bounds.minPlausibleTempC,
    bounds.maxPlausibleTempC
  );

  const effectiveAlaroBlendWeight =
    baseWeight * horizonRamp * distanceAttenuationWeight;

  let mosHookTempC: number | null;
  if (horizonRamp <= 0 || distanceAttenuationWeight < 0.05) {
    mosHookTempC = null;
  } else if (isFiniteNum(input.nwpReferenceTempC)) {
    mosHookTempC = Number(
      (
        input.nwpReferenceTempC +
        distanceAttenuationWeight * (transportedTempC - input.nwpReferenceTempC)
      ).toFixed(2)
    );
  } else {
    mosHookTempC =
      distanceAttenuationWeight >= 0.15
        ? Number(transportedTempC.toFixed(2))
        : null;
  }

  return Object.freeze({
    hasValidAlaroTemp: true,
    rawAlaroTempC: Number(candRawTemp.toFixed(2)),
    referenceElevationM: geom.referenceElevationM,
    referenceStationLat: geom.referenceStationLat,
    referenceStationLon: geom.referenceStationLon,
    usedExactSaatlikElevation: geom.usedExactSaatlikElevation,
    stationDistanceKm: Number(stationDistanceKm.toFixed(3)),
    deltaElevationM: Number(deltaElevationM.toFixed(1)),
    effectiveLapseCPerKm: Number(effectiveLapseCPerKm.toFixed(3)),
    elevationDeltaC: Number(elevationDeltaC.toFixed(3)),
    transportedTempC: Number(transportedTempC.toFixed(2)),
    distanceAttenuationWeight: Number(distanceAttenuationWeight.toFixed(4)),
    effectiveAlaroBlendWeight: Number(effectiveAlaroBlendWeight.toFixed(4)),
    mosHookTempC
  });
}

// ============================================================================
// 3. Local MGM ALARO Wetness Gate (`evaluateLocalNationalAlaroWetGate`)
// ============================================================================

export const COASTAL_OR_BARRIER_WET_GATE_MAX_KM = 22.0;
export const COASTAL_OR_BARRIER_WET_GATE_MAX_ELEV_DIFF_M = 280.0;
export const INLAND_PLAIN_WET_GATE_MAX_KM = 28.0;
export const INLAND_PLAIN_WET_GATE_MAX_ELEV_DIFF_M = 350.0;

const COASTAL_OR_BARRIER_DONOR_CLUSTERS: ReadonlySet<DonorClusterId> =
  new Set<DonorClusterId>([
    "MARMARA_COASTAL_TRANSITION",
    "AEGEAN_COASTAL_GRABEN",
    "MEDITERRANEAN_COASTAL_OROG",
    "WEST_MID_BLACK_SEA_DEK",
    "EAST_BLACK_SEA_STEEP_OROG",
    "VAN_LAKE_BASIN",
    "HIGH_EAST_SNOW_BASIN",
    "EAST_MICRO_DEPRESSION",
    "INLAND_PASS_PLATEAU"
  ]);

const STEEP_SOUTHEAST_BARRIER_PROVINCES: ReadonlySet<TrProvinceCode> =
  new Set<TrProvinceCode>(["TR-56", "TR-73"]);

export interface EvaluateLocalNationalAlaroWetGateInput {
  readonly spec: Pick<
    ProvinceSpec,
    "provinceCode" | "primaryCenter" | "donorCluster" | "waterBodies"
  >;
  readonly targetLat: number;
  readonly targetLon: number;
  readonly targetElevationM: number;
  readonly targetZone?: ProvinceZoneKind;
  /** Optional explicit override for coastal/mountain-barrier vs inland-plain gate class */
  readonly isCoastalOrBarrierProvince?: boolean;
  /** Hourly MGM ALARO step or direct boolean `rawAlaroIsWet` */
  readonly alaroStep?: Pick<MgmNationalHourlyStep, "isWet"> | null;
  readonly rawAlaroIsWet?: boolean | null;
  readonly forecastBundle?: Pick<
    MgmProvinceForecastBundle,
    "saatlikStationLat" | "saatlikStationLon" | "saatlikStationElevM"
  > | null;
  readonly meshSnapshot?: Pick<
    NationalProvinceMeshSnapshot,
    "saatlikStationLat" | "saatlikStationLon" | "saatlikStationElevM"
  > | null;
  readonly saatlikStationLat?: number | null;
  readonly saatlikStationLon?: number | null;
  readonly saatlikStationElevM?: number | null;
}

export interface LocalNationalAlaroWetGateResult {
  readonly hasTrustworthyLocalGate: boolean;
  /**
   * Local wet/dry signal when `hasTrustworthyLocalGate === true`; strictly `null`
   * when `hasTrustworthyLocalGate === false` so distant/mismatched ALARO stations
   * never override NWP ensemble precipitation.
   */
  readonly isWet: boolean | null;
  readonly rawAlaroIsWet: boolean | null;
  readonly terrainClass: "coastal_or_barrier" | "inland_plain";
  readonly stationDistanceKm: number;
  readonly absDeltaElevM: number;
  readonly referenceElevationM: number;
  readonly maxAllowedDistanceKm: number;
  readonly maxAllowedElevDiffM: number;
}

export function isCoastalOrBarrierWetGateDomain(
  spec: Pick<ProvinceSpec, "provinceCode" | "donorCluster" | "waterBodies">,
  targetZone?: ProvinceZoneKind
): boolean {
  if (spec.waterBodies.some(isTrueMarineWaterBody)) {
    return true;
  }
  if (COASTAL_OR_BARRIER_DONOR_CLUSTERS.has(spec.donorCluster)) {
    return true;
  }
  if (STEEP_SOUTHEAST_BARRIER_PROVINCES.has(spec.provinceCode)) {
    return true;
  }
  if (
    targetZone === "coastal_marine" ||
    targetZone === "peninsula_exposed" ||
    targetZone === "strait_corridor" ||
    targetZone === "mountain_slope" ||
    targetZone === "alpine_summit"
  ) {
    return true;
  }
  return false;
}

/**
 * Evaluates whether the province's resolved MGM `saatlik` ALARO station is sufficiently local
 * and hypsometrically compatible to act as an official wet/dry gate for the target point:
 * - Coastal / mountain-barrier domains: `d <= 22 km` AND `|Δz| <= 280 m`
 * - Inland plain / basin domains:       `d <= 28 km` AND `|Δz| <= 350 m`
 *
 * When outside those bounds (or when no hourly ALARO step exists), returns
 * `{ hasTrustworthyLocalGate: false, isWet: null }` so NWP ensemble precipitation is never crushed.
 */
export function evaluateLocalNationalAlaroWetGate(
  input: EvaluateLocalNationalAlaroWetGateInput
): LocalNationalAlaroWetGateResult {
  const geom = resolveSaatlikStationGeometry(input);

  const stationDistanceKm = haversineDistanceKm(
    input.targetLat,
    input.targetLon,
    geom.referenceStationLat,
    geom.referenceStationLon
  );
  const absDeltaElevM = Math.abs(input.targetElevationM - geom.referenceElevationM);

  const isCoastalOrBarrier =
    input.isCoastalOrBarrierProvince ??
    isCoastalOrBarrierWetGateDomain(input.spec, input.targetZone);

  const terrainClass = isCoastalOrBarrier ? "coastal_or_barrier" : "inland_plain";
  const maxAllowedDistanceKm = isCoastalOrBarrier
    ? COASTAL_OR_BARRIER_WET_GATE_MAX_KM
    : INLAND_PLAIN_WET_GATE_MAX_KM;
  const maxAllowedElevDiffM = isCoastalOrBarrier
    ? COASTAL_OR_BARRIER_WET_GATE_MAX_ELEV_DIFF_M
    : INLAND_PLAIN_WET_GATE_MAX_ELEV_DIFF_M;

  const rawAlaroIsWet =
    typeof input.rawAlaroIsWet === "boolean"
      ? input.rawAlaroIsWet
      : typeof input.alaroStep?.isWet === "boolean"
        ? input.alaroStep.isWet
        : null;

  const withinSpatialGate =
    stationDistanceKm <= maxAllowedDistanceKm &&
    absDeltaElevM <= maxAllowedElevDiffM;

  const hasTrustworthyLocalGate = rawAlaroIsWet !== null && withinSpatialGate;

  return Object.freeze({
    hasTrustworthyLocalGate,
    isWet: hasTrustworthyLocalGate ? rawAlaroIsWet : null,
    rawAlaroIsWet,
    terrainClass,
    stationDistanceKm: Number(stationDistanceKm.toFixed(3)),
    absDeltaElevM: Number(absDeltaElevM.toFixed(1)),
    referenceElevationM: geom.referenceElevationM,
    maxAllowedDistanceKm,
    maxAllowedElevDiffM
  });
}

// ============================================================================
// 4. Day-0 (`daily[0]`) Observed Gauge vs Hourly Forecast Mass Reconciler
// ============================================================================

export const DAY0_LOCAL_GAUGE_MAX_DIST_KM = 18.0;
export const DAY0_LOCAL_GAUGE_MAX_ELEV_DIFF_M = 300.0;
export const DAY0_MIN_REQUIRED_MATCHED_HOURS = 1;

export interface FlatNationalDay0GaugeStation {
  readonly stationId?: string | number;
  readonly provinceCode?: TrProvinceCode | string;
  readonly lat: number;
  readonly lon: number;
  readonly elevationM: number;
  readonly qcWeight?: number;
  readonly ageMinutes?: number;
  readonly precipToday00Mm?: number | null;
  readonly precip24HrMm?: number | null;
  readonly precip1HrMm?: number | null;
  readonly precip10MinMm?: number | null;
  readonly isPrecipitating?: boolean | null;
}

export type NationalDay0GaugeCandidate =
  | NationalQcObservation
  | FlatNationalDay0GaugeStation;

export interface ReconcileNationalDay0Input {
  readonly targetLat: number;
  readonly targetLon: number;
  readonly targetElevationM: number;
  readonly centerElevationM?: number | null;
  readonly provinceCode?: TrProvinceCode;
  /** Count of matched hourly points in `daily[0]` (can be `1` during `23:00–23:59`!) */
  readonly matchedDayHours: number;
  /** Local TRT hour `0..23` (used to bound rolling 24h SYNOP `precip24HrMm` yesterday-bleed) */
  readonly localHour?: number;
  readonly localMinute?: number;
  /** Calibrated NWP hourly precipitation total for `daily[0]` (`mm`, full day without `+` gauge addition) */
  readonly sumTodayHourlyMm: number;
  readonly sumTodayHourlyP90Mm?: number | null;
  readonly pastTodayHourlyMm?: number | null;
  readonly remainingTodayFromNowMm?: number | null;
  readonly remainingTodayFromNowP90Mm?: number | null;
  /** Live QC stations (accepts `NationalQcObservation[]` from `nationalMgmMesh.stations` or flat mocks) */
  readonly stations?: readonly NationalDay0GaugeCandidate[] | null;
  /** Optional explicit pre-verified same-day local gauge floor (`mm`) */
  readonly explicitLocalGaugeTodayFloorMm?: number | null;
  /** Same-day state-ledger accumulated precipitation (`todayLedgerExtremes`) */
  readonly ledgerTodayPrecipMm?: number | null;
  readonly ledgerObservedHours?: number;
  /** Optional yesterday daily precipitation (`mm`) to isolate today's portion of `precip24HrMm` */
  readonly yesterdayPrecipSumMm?: number | null;
  /** Optional `daily[0]` thermal, PoP, and wind summary fields for `23:00–23:59` single-hour integrity */
  readonly hourlyMinTempC?: number | null;
  readonly hourlyMaxTempC?: number | null;
  readonly currentTempC?: number | null;
  readonly ledgerMinTempC?: number | null;
  readonly ledgerMaxTempC?: number | null;
  readonly mgmTodayObservedMinC?: number | null;
  readonly mgmTodayObservedMaxC?: number | null;
  readonly rawDailyMinTempC?: number | null;
  readonly rawDailyMaxTempC?: number | null;
  readonly rawDailyPrecipSumMm?: number | null;
  readonly hourlyMaxPopPct?: number | null;
  readonly rawDailyPopMaxPct?: number | null;
  readonly hourlyMaxWindKmh?: number | null;
  readonly hourlyMaxGustKmh?: number | null;
  readonly rawDailyWindMaxKmh?: number | null;
}

export interface ReconcileNationalDay0Result {
  /** `true` whenever `matchedDayHours >= 1` (preserves `23:00–23:59` single-hour `daily[0]`!) */
  readonly hasValidDay0Hours: boolean;
  readonly minRequiredMatchedHours: 1;
  readonly matchedDayHours: number;
  readonly hasTrustworthyLocalGauge: boolean;
  readonly matchedGaugeStationId: string | number | null;
  readonly matchedGaugeDistanceKm: number | null;
  readonly matchedGaugeElevDiffM: number | null;
  /** Lower-bound floor (`mm`) from local (`<= 18 km`, `|Δz| <= 300 m`) gauge & today's ledger */
  readonly localGaugeTodayFloorMm: number;
  /** Reconciled `daily[0]` precipitation (`Math.max(sumTodayHourlyMm, localGaugeTodayFloorMm)`, rounded 0.1 mm) */
  readonly reconciledPrecipMm: number;
  readonly reconciledPrecipExactMm: number;
  readonly reconciledPrecipP90Mm: number;
  readonly reconciledPopPct: number;
  readonly reconciledWindMaxKmh: number;
  readonly reconciledWindGustMaxKmh: number | undefined;
  readonly reconciledMinTempC: number | null;
  readonly reconciledMaxTempC: number | null;
}

interface UnpackedGaugeCandidate {
  stationId: string | number;
  provinceCode: string | undefined;
  lat: number;
  lon: number;
  elevationM: number;
  qcWeight: number;
  ageMinutes: number;
  precipToday00Mm: number | null;
  precip24HrMm: number | null;
  precip1HrMm: number | null;
  precip10MinMm: number | null;
  isPrecipitating: boolean;
}

function unpackGaugeCandidate(cand: NationalDay0GaugeCandidate): UnpackedGaugeCandidate {
  if ("station" in cand && cand.station && typeof cand.station === "object") {
    return {
      stationId: cand.station.sondurumIstNo || cand.station.merkezId,
      provinceCode: cand.station.provinceCode,
      lat: cand.station.lat,
      lon: cand.station.lon,
      elevationM: cand.station.elevationM,
      qcWeight: isFiniteNum(cand.qcWeight) ? cand.qcWeight : 1.0,
      ageMinutes: isFiniteNum(cand.ageMinutes) ? cand.ageMinutes : 0,
      precipToday00Mm: isFiniteNum(cand.precipToday00Mm) ? cand.precipToday00Mm : null,
      precip24HrMm: isFiniteNum(cand.precip24HrMm) ? cand.precip24HrMm : null,
      precip1HrMm: isFiniteNum(cand.precip1HrMm) ? cand.precip1HrMm : null,
      precip10MinMm: isFiniteNum(cand.precip10MinMm) ? cand.precip10MinMm : null,
      isPrecipitating: Boolean(cand.isPrecipitating)
    };
  }
  const flat = cand as FlatNationalDay0GaugeStation;
  return {
    stationId: flat.stationId ?? "LOCAL_GAUGE",
    provinceCode: flat.provinceCode,
    lat: flat.lat,
    lon: flat.lon,
    elevationM: flat.elevationM,
    qcWeight: isFiniteNum(flat.qcWeight) ? flat.qcWeight : 1.0,
    ageMinutes: isFiniteNum(flat.ageMinutes) ? flat.ageMinutes : 0,
    precipToday00Mm: isFiniteNum(flat.precipToday00Mm) ? flat.precipToday00Mm : null,
    precip24HrMm: isFiniteNum(flat.precip24HrMm) ? flat.precip24HrMm : null,
    precip1HrMm: isFiniteNum(flat.precip1HrMm) ? flat.precip1HrMm : null,
    precip10MinMm: isFiniteNum(flat.precip10MinMm) ? flat.precip10MinMm : null,
    isPrecipitating: Boolean(flat.isPrecipitating)
  };
}

function deriveSafeSameDayStationFloorMm(params: {
  station: UnpackedGaugeCandidate;
  localHour?: number;
  localMinute?: number;
  sumTodayHourlyMm: number;
  pastTodayHourlyMm?: number | null;
  yesterdayPrecipSumMm?: number | null;
}): number {
  const { station } = params;
  const hasExplicitHour = isFiniteNum(params.localHour);
  const localH = hasExplicitHour ? clamp(Math.floor(params.localHour!), 0, 23) : 14;
  const localMin = isFiniteNum(params.localMinute) ? clamp(params.localMinute, 0, 59) : 30;
  const elapsedTodayHours = clamp(localH + localMin / 60, 0.15, 24);
  const dayWindowFrac = clamp(elapsedTodayHours / 24, 0, 1);

  let floorMm = 0;

  // 10-minute & 1-hour accumulations strictly inside today's calendar window
  if (station.precip10MinMm !== null && station.precip10MinMm > 0) {
    floorMm = Math.max(floorMm, station.precip10MinMm);
  }
  if (station.precip1HrMm !== null && station.precip1HrMm > 0) {
    const oneHrTodayShare =
      localH >= 1 ? station.precip1HrMm : station.precip1HrMm * clamp(localMin / 60, 0.15, 1);
    floorMm = Math.max(floorMm, oneHrTodayShare);
  }

  // `yagis00Now` (`precipToday00Mm`) resets at 00:00 UTC (03:00 TRT); after 03:00 TRT it is 100% today!
  const hasAuthoritativeToday00Counter =
    station.precipToday00Mm !== null && station.precipToday00Mm >= 0 && localH >= 3;
  if (hasAuthoritativeToday00Counter) {
    floorMm = Math.max(floorMm, station.precipToday00Mm!);
  }

  // Rolling 24-hour SYNOP (`precip24HrMm` = `yagis24Saat`):
  // Never added (`+`) on top of NWP hours, and never allowed to overwrite an explicit
  // post-03:00 `precipToday00Mm` counter with yesterday night's storm carryover!
  if (station.precip24HrMm !== null && station.precip24HrMm > 0) {
    if (isFiniteNum(params.yesterdayPrecipSumMm) && params.yesterdayPrecipSumMm >= 0) {
      const excessOverYesterday = Math.max(
        0,
        station.precip24HrMm - params.yesterdayPrecipSumMm
      );
      floorMm = Math.max(floorMm, excessOverYesterday);
    } else if (!hasAuthoritativeToday00Counter) {
      // Fallback ONLY when `precipToday00Mm` (`yagis00Now`) is missing (`null`) or pre-03:00 reset:
      const pastNwp = isFiniteNum(params.pastTodayHourlyMm)
        ? Math.max(0, params.pastTodayHourlyMm)
        : Math.max(0, params.sumTodayHourlyMm);
      const hasTodayWetEvidence =
        localH >= 18 ||
        station.isPrecipitating ||
        floorMm > 0 ||
        pastNwp >= 0.1 ||
        params.sumTodayHourlyMm >= 0.1;

      if (hasTodayWetEvidence) {
        floorMm = Math.max(floorMm, station.precip24HrMm * dayWindowFrac);
      }
    }
  }

  return Math.max(0, floorMm);
}

/**
 * Reconciles `daily[0]` precipitation and single-hour end-of-day (`23:00–23:59`) coverage:
 * 1. Eliminates double-counting (`+`) of MGM's rolling 24-hour `precip24HrMm` onto today's NWP hours;
 *    instead computes a safe lower-bound floor `Math.max(sumTodayHourlyMm, localGaugeTodayFloorMm)`
 *    ONLY when a QC-valid in-province station lies within `d <= 18 km` and `|Δz| <= 300 m`.
 * 2. Enforces `matchedDayHours >= 1` (`DAY0_MIN_REQUIRED_MATCHED_HOURS = 1`) rather than `>= 2` or `>= 8`,
 *    guaranteeing that between `23:00` and `23:59` local time (`matchedDayHours === 1`) `daily[0]`
 *    never collapses, drops local gauge floors, or produces inverted `minTemp > maxTemp`.
 */
export function reconcileNationalDay0PrecipAndHours(
  input: ReconcileNationalDay0Input
): ReconcileNationalDay0Result {
  const matchedDayHours = Math.max(0, Math.floor(input.matchedDayHours));
  const hasValidDay0Hours = matchedDayHours >= DAY0_MIN_REQUIRED_MATCHED_HOURS;

  const cleanSumTodayHourlyMm = isFiniteNum(input.sumTodayHourlyMm)
    ? Math.max(0, input.sumTodayHourlyMm)
    : 0;
  const cleanSumTodayP90Mm = isFiniteNum(input.sumTodayHourlyP90Mm)
    ? Math.max(cleanSumTodayHourlyMm, input.sumTodayHourlyP90Mm)
    : cleanSumTodayHourlyMm;

  // 1. Resolve trustworthy local (`d <= 18 km`, `|Δz| <= 300 m`) gauge station
  let bestLocalGauge: {
    station: UnpackedGaugeCandidate;
    distanceKm: number;
    elevDiffM: number;
    score: number;
  } | null = null;

  if (input.stations && input.stations.length > 0) {
    for (const rawCand of input.stations) {
      const s = unpackGaugeCandidate(rawCand);
      if (input.provinceCode && s.provinceCode && s.provinceCode !== input.provinceCode) {
        continue;
      }
      if (s.qcWeight <= 0.3 || s.ageMinutes > 120) {
        continue;
      }
      if (!isFiniteNum(s.lat) || !isFiniteNum(s.lon) || !isFiniteNum(s.elevationM)) {
        continue;
      }
      const hasAnyGaugeField =
        s.precipToday00Mm !== null ||
        s.precip24HrMm !== null ||
        s.precip1HrMm !== null ||
        s.precip10MinMm !== null;
      if (!hasAnyGaugeField) {
        continue;
      }

      const dKm = haversineDistanceKm(
        input.targetLat,
        input.targetLon,
        s.lat,
        s.lon
      );
      const dElevM = Math.abs(input.targetElevationM - s.elevationM);

      if (dKm <= DAY0_LOCAL_GAUGE_MAX_DIST_KM && dElevM <= DAY0_LOCAL_GAUGE_MAX_ELEV_DIFF_M) {
        const score = (dKm + dElevM * 0.035) / clamp(s.qcWeight, 0.35, 1.2);
        if (bestLocalGauge === null || score < bestLocalGauge.score) {
          bestLocalGauge = {
            station: s,
            distanceKm: dKm,
            elevDiffM: dElevM,
            score
          };
        }
      }
    }
  }

  let stationFloorMm = 0;
  if (bestLocalGauge !== null) {
    stationFloorMm = deriveSafeSameDayStationFloorMm({
      station: bestLocalGauge.station,
      localHour: input.localHour,
      localMinute: input.localMinute,
      sumTodayHourlyMm: cleanSumTodayHourlyMm,
      pastTodayHourlyMm: input.pastTodayHourlyMm,
      yesterdayPrecipSumMm: input.yesterdayPrecipSumMm
    });
  }

  const explicitFloorMm =
    isFiniteNum(input.explicitLocalGaugeTodayFloorMm) &&
    input.explicitLocalGaugeTodayFloorMm >= 0
      ? input.explicitLocalGaugeTodayFloorMm
      : 0;

  const ledgerFloorMm =
    (input.ledgerObservedHours ?? 1) > 0 &&
    isFiniteNum(input.ledgerTodayPrecipMm) &&
    input.ledgerTodayPrecipMm >= 0
      ? input.ledgerTodayPrecipMm
      : 0;

  const hasTrustworthyLocalGauge =
    bestLocalGauge !== null ||
    isFiniteNum(input.explicitLocalGaugeTodayFloorMm) ||
    ((input.ledgerObservedHours ?? 0) > 0 && isFiniteNum(input.ledgerTodayPrecipMm));

  const localGaugeTodayFloorMm = Number(
    Math.max(0, stationFloorMm, explicitFloorMm, ledgerFloorMm).toFixed(2)
  );

  const hasSplitWindow =
    isFiniteNum(input.remainingTodayFromNowMm) || isFiniteNum(input.pastTodayHourlyMm);
  const remTodayFromNowMm = isFiniteNum(input.remainingTodayFromNowMm)
    ? Math.max(0, input.remainingTodayFromNowMm)
    : isFiniteNum(input.pastTodayHourlyMm)
      ? Math.max(0, cleanSumTodayHourlyMm - Math.max(0, input.pastTodayHourlyMm))
      : 0;
  const pastTodayModelMm = isFiniteNum(input.pastTodayHourlyMm)
    ? Math.max(0, input.pastTodayHourlyMm)
    : Math.max(0, cleanSumTodayHourlyMm - remTodayFromNowMm);
  const remTodayFromNowP90Mm = isFiniteNum(input.remainingTodayFromNowP90Mm)
    ? Math.max(remTodayFromNowMm, input.remainingTodayFromNowP90Mm)
    : remTodayFromNowMm;

  const full24hModelMm = hasSplitWindow
    ? Math.max(cleanSumTodayHourlyMm, pastTodayModelMm + remTodayFromNowMm)
    : cleanSumTodayHourlyMm;

  const baseDay0PrecipMm = hasValidDay0Hours
    ? full24hModelMm
    : Math.max(0, input.rawDailyPrecipSumMm ?? 0);

  const gaugeCombinedDay0Mm =
    localGaugeTodayFloorMm > 0
      ? hasSplitWindow
        ? Math.max(
            pastTodayModelMm + remTodayFromNowMm,
            localGaugeTodayFloorMm + remTodayFromNowMm
          )
        : localGaugeTodayFloorMm
      : baseDay0PrecipMm;

  const reconciledPrecipExactMm = Number(
    Math.max(baseDay0PrecipMm, gaugeCombinedDay0Mm).toFixed(2)
  );
  const reconciledPrecipMm = Number(reconciledPrecipExactMm.toFixed(1));
  const reconciledPrecipP90Mm = Number(
    Math.max(
      reconciledPrecipMm,
      hasValidDay0Hours
        ? localGaugeTodayFloorMm > 0 && hasSplitWindow
          ? Math.max(cleanSumTodayP90Mm, localGaugeTodayFloorMm + remTodayFromNowP90Mm)
          : cleanSumTodayP90Mm
        : reconciledPrecipMm
    ).toFixed(1)
  );

  // 2. Reconcile PoP, wind, gust, and min/max temperatures safely for `matchedDayHours >= 1` (`23:15` safe)
  const rawPop = isFiniteNum(input.rawDailyPopMaxPct) ? clamp(input.rawDailyPopMaxPct, 0, 100) : 0;
  const hourlyPop = isFiniteNum(input.hourlyMaxPopPct) ? clamp(input.hourlyMaxPopPct, 0, 100) : 0;
  const gaugeImpliedPopFloor =
    localGaugeTodayFloorMm >= 1.0 ? 85 : localGaugeTodayFloorMm >= 0.2 ? 65 : 0;
  const reconciledPopPct = Math.round(
    clamp(
      hasValidDay0Hours
        ? Math.max(hourlyPop, gaugeImpliedPopFloor)
        : Math.max(rawPop, gaugeImpliedPopFloor),
      0,
      100
    )
  );

  const rawWind = isFiniteNum(input.rawDailyWindMaxKmh)
    ? Math.max(0, input.rawDailyWindMaxKmh)
    : 0;
  const hourlyWind = isFiniteNum(input.hourlyMaxWindKmh)
    ? Math.max(0, input.hourlyMaxWindKmh)
    : 0;
  const reconciledWindMaxKmh = Math.round(
    hasValidDay0Hours ? Math.max(hourlyWind, matchedDayHours < 4 ? rawWind * 0.85 : 0) : rawWind
  );

  const reconciledWindGustMaxKmh =
    hasValidDay0Hours && isFiniteNum(input.hourlyMaxGustKmh)
      ? Math.round(Math.max(reconciledWindMaxKmh, input.hourlyMaxGustKmh))
      : undefined;

  // Thermal envelope on Day-0 (`matchedDayHours >= 1`):
  // At `23:15` (`matchedDayHours === 1`), `hourlyMaxTempC` only sees `23:00` (nighttime), so we envelope
  // `currentTempC`, `ledgerMin/Max`, `mgmTodayObservedMin/Max`, and (when `< 8` hours matched and no
  // intraday ledger/MGM observation exists) `rawDailyMin/MaxTempC`.
  let minT = Infinity;
  let maxT = -Infinity;

  if (hasValidDay0Hours && isFiniteNum(input.hourlyMinTempC)) {
    minT = Math.min(minT, input.hourlyMinTempC);
  }
  if (hasValidDay0Hours && isFiniteNum(input.hourlyMaxTempC)) {
    maxT = Math.max(maxT, input.hourlyMaxTempC);
  }
  if (isFiniteNum(input.currentTempC)) {
    minT = Math.min(minT, input.currentTempC);
    maxT = Math.max(maxT, input.currentTempC);
  }
  if (isFiniteNum(input.ledgerMinTempC)) {
    minT = Math.min(minT, input.ledgerMinTempC);
  }
  if (isFiniteNum(input.ledgerMaxTempC)) {
    maxT = Math.max(maxT, input.ledgerMaxTempC);
  }

  const resolvedCenterElevM = isFiniteNum(input.centerElevationM)
    ? input.centerElevationM
    : input.provinceCode
      ? (TR81_CLIMATOLOGY_1991_2020[input.provinceCode]?.referenceElevationM ?? null)
      : null;
  const isCenterElevCompatible =
    resolvedCenterElevM !== null &&
    Math.abs(input.targetElevationM - resolvedCenterElevM) <= 250;

  const hasIntradayObsMax =
    isFiniteNum(input.ledgerMaxTempC) ||
    (isFiniteNum(input.mgmTodayObservedMaxC) && isCenterElevCompatible);
  const hasIntradayObsMin =
    isFiniteNum(input.ledgerMinTempC) ||
    (isFiniteNum(input.mgmTodayObservedMinC) && isCenterElevCompatible);

  if (matchedDayHours < 8) {
    if (!hasIntradayObsMax && isFiniteNum(input.rawDailyMaxTempC)) {
      maxT = Math.max(maxT, input.rawDailyMaxTempC);
    }
    if (!hasIntradayObsMin && isFiniteNum(input.rawDailyMinTempC)) {
      minT = Math.min(minT, input.rawDailyMinTempC);
    }
  }

  if (isFiniteNum(input.mgmTodayObservedMaxC)) {
    const mgmMax = input.mgmTodayObservedMaxC;
    if (!Number.isFinite(maxT)) {
      if (isCenterElevCompatible || resolvedCenterElevM === null) {
        maxT = mgmMax;
      }
    } else if (matchedDayHours < 8) {
      if (Math.abs(mgmMax - maxT) <= 4.0 || isCenterElevCompatible) {
        maxT = Math.max(maxT, mgmMax);
      }
    } else if (Math.abs(mgmMax - maxT) <= 3.5) {
      maxT = Math.max(maxT, 0.5 * maxT + 0.5 * mgmMax);
    }
  }
  if (isFiniteNum(input.mgmTodayObservedMinC)) {
    const mgmMin = input.mgmTodayObservedMinC;
    if (!Number.isFinite(minT)) {
      if (isCenterElevCompatible || resolvedCenterElevM === null) {
        minT = mgmMin;
      }
    } else if (matchedDayHours < 8) {
      if (Math.abs(mgmMin - minT) <= 4.0 || isCenterElevCompatible) {
        minT = Math.min(minT, mgmMin);
      }
    } else if (Math.abs(mgmMin - minT) <= 3.5) {
      minT = Math.min(minT, 0.5 * minT + 0.5 * mgmMin);
    }
  }

  if (!Number.isFinite(maxT) && isFiniteNum(input.rawDailyMaxTempC)) {
    maxT = input.rawDailyMaxTempC;
  }
  if (!Number.isFinite(minT) && isFiniteNum(input.rawDailyMinTempC)) {
    minT = input.rawDailyMinTempC;
  }

  let reconciledMinTempC: number | null = Number.isFinite(minT) ? minT : null;
  let reconciledMaxTempC: number | null = Number.isFinite(maxT) ? maxT : null;

  if (reconciledMinTempC !== null && reconciledMaxTempC !== null) {
    if (reconciledMinTempC > reconciledMaxTempC) {
      const mid = 0.5 * (reconciledMinTempC + reconciledMaxTempC);
      reconciledMinTempC = mid;
      reconciledMaxTempC = mid;
    }
    reconciledMinTempC = Number(reconciledMinTempC.toFixed(1));
    reconciledMaxTempC = Number(reconciledMaxTempC.toFixed(1));
  } else if (reconciledMinTempC !== null) {
    reconciledMinTempC = Number(reconciledMinTempC.toFixed(1));
    reconciledMaxTempC = reconciledMinTempC;
  } else if (reconciledMaxTempC !== null) {
    reconciledMaxTempC = Number(reconciledMaxTempC.toFixed(1));
    reconciledMinTempC = reconciledMaxTempC;
  }

  return Object.freeze({
    hasValidDay0Hours,
    minRequiredMatchedHours: DAY0_MIN_REQUIRED_MATCHED_HOURS,
    matchedDayHours,
    hasTrustworthyLocalGauge,
    matchedGaugeStationId: bestLocalGauge ? bestLocalGauge.station.stationId : null,
    matchedGaugeDistanceKm: bestLocalGauge
      ? Number(bestLocalGauge.distanceKm.toFixed(3))
      : null,
    matchedGaugeElevDiffM: bestLocalGauge
      ? Number(bestLocalGauge.elevDiffM.toFixed(1))
      : null,
    localGaugeTodayFloorMm,
    reconciledPrecipMm,
    reconciledPrecipExactMm,
    reconciledPrecipP90Mm,
    reconciledPopPct,
    reconciledWindMaxKmh,
    reconciledWindGustMaxKmh,
    reconciledMinTempC,
    reconciledMaxTempC
  });
}

// ============================================================================
// 5. 12-Special-Province Custom Column Physics Hook Runner
// ============================================================================

export const CUSTOM_HOOK_SAFETY_BOUNDS = Object.freeze({
  tempDeltaC: Object.freeze([-6.5, 6.5] as const),
  dewPointDeltaC: Object.freeze([-6.0, 6.0] as const),
  rhDeltaPct: Object.freeze([-35, 35] as const),
  precipMultiplier: Object.freeze([0.25, 2.4] as const),
  snowLineDeltaM: Object.freeze([-450, 450] as const),
  windMultiplier: Object.freeze([0.55, 1.85] as const),
  popDeltaPct: Object.freeze([-35, 35] as const)
});

export interface ExtendedCustomColumnPhysicsAdjustment
  extends ProvinceCustomColumnPhysicsAdjustment {
  readonly windMultiplier?: number;
  readonly popDeltaPct?: number;
}

export interface ClampedCustomColumnPhysicsResult {
  readonly hookApplied: boolean;
  readonly tempDeltaC: number;
  readonly dewPointDeltaC: number;
  readonly rhDeltaPct: number;
  readonly precipMultiplier: number;
  readonly snowLineDeltaM: number;
  readonly windMultiplier: number;
  readonly windSpeedMultiplier: number;
  readonly windGustMultiplier: number;
  readonly popDeltaPct: number;
  readonly regimeTag: string | null;
}

export const IDENTITY_CUSTOM_COLUMN_PHYSICS_RESULT: ClampedCustomColumnPhysicsResult =
  Object.freeze({
    hookApplied: false,
    tempDeltaC: 0,
    dewPointDeltaC: 0,
    rhDeltaPct: 0,
    precipMultiplier: 1.0,
    snowLineDeltaM: 0,
    windMultiplier: 1.0,
    windSpeedMultiplier: 1.0,
    windGustMultiplier: 1.0,
    popDeltaPct: 0,
    regimeTag: null
  });

export interface RunProvinceCustomColumnPhysicsHookParams {
  readonly spec?: {
    readonly customColumnPhysicsHook?: (
      ctx: ProvinceCustomColumnPhysicsContext
    ) => ExtendedCustomColumnPhysicsAdjustment | null;
  } | null;
  readonly context: ProvinceCustomColumnPhysicsContext;
}

function sanitizeCustomColumnContext(
  ctx: ProvinceCustomColumnPhysicsContext
): ProvinceCustomColumnPhysicsContext {
  return Object.freeze({
    targetLat: clamp(ctx.targetLat, -90, 90),
    targetLon: clamp(ctx.targetLon, -180, 180),
    targetElevationM: clamp(ctx.targetElevationM, -100, 6000),
    subBasinId: typeof ctx.subBasinId === "string" ? ctx.subBasinId : "",
    isCoastal: Boolean(ctx.isCoastal),
    coastalDistanceKm: isFiniteNum(ctx.coastalDistanceKm)
      ? Math.max(0, ctx.coastalDistanceKm)
      : undefined,
    localHour: clamp(Math.floor(ctx.localHour), 0, 23),
    month: clamp(Math.round(ctx.month), 1, 12),
    isNight: Boolean(ctx.isNight),
    temp2mC: clamp(ctx.temp2mC, -60, 60),
    dewPoint2mC: isFiniteNum(ctx.dewPoint2mC)
      ? clamp(ctx.dewPoint2mC, -75, 50)
      : clamp(clamp(ctx.temp2mC, -60, 60) - 4, -75, 50),
    relHumidityPct: isFiniteNum(ctx.relHumidityPct) ? clamp(ctx.relHumidityPct, 0, 100) : 55,
    wind10mSpeedKmh: Math.max(0, isFiniteNum(ctx.wind10mSpeedKmh) ? ctx.wind10mSpeedKmh : 0),
    wind10mDirDeg: normalizeDeg360(ctx.wind10mDirDeg),
    wind850SpeedKmh: Math.max(0, isFiniteNum(ctx.wind850SpeedKmh) ? ctx.wind850SpeedKmh : 0),
    wind850DirDeg: normalizeDeg360(ctx.wind850DirDeg),
    temp850C: isFiniteNum(ctx.temp850C) ? clamp(ctx.temp850C, -55, 45) : null,
    temp700C: isFiniteNum(ctx.temp700C) ? clamp(ctx.temp700C, -65, 35) : null,
    cloudCoverPct: isFiniteNum(ctx.cloudCoverPct) ? clamp(ctx.cloudCoverPct, 0, 100) : 50,
    precipMmHr: Math.max(0, isFiniteNum(ctx.precipMmHr) ? ctx.precipMmHr : 0),
    seaOrLakeTempC: isFiniteNum(ctx.seaOrLakeTempC)
      ? clamp(ctx.seaOrLakeTempC, -5, 40)
      : null,
    hasSnowpack: Boolean(ctx.hasSnowpack)
  });
}

/**
 * Safely executes `spec.customColumnPhysicsHook(context)` for the 12 special microclimate
 * provinces and clamps every returned adjustment strictly to physical safety envelopes:
 * - `tempDeltaC`:       `[-6.5, +6.5] °C`
 * - `dewPointDeltaC`:   `[-6.0, +6.0] °C`
 * - `precipMultiplier`: `[0.25, 2.40]`
 * - `snowLineDeltaM`:   `[-450, +450] m`
 * - `windMultiplier`:   `[0.55, 1.85]` (mirrored to `windSpeedMultiplier` & `windGustMultiplier`)
 * - `popDeltaPct`:      `[-35, +35] %`
 *
 * Returns a frozen zero-effect identity unit object whenever `customColumnPhysicsHook` is
 * undefined, returns `null`, or throws at runtime.
 */
export function runProvinceCustomColumnPhysicsHook(
  spec:
    | {
        readonly customColumnPhysicsHook?: (
          ctx: ProvinceCustomColumnPhysicsContext
        ) => ExtendedCustomColumnPhysicsAdjustment | null;
      }
    | null
    | undefined,
  context: ProvinceCustomColumnPhysicsContext
): ClampedCustomColumnPhysicsResult;
export function runProvinceCustomColumnPhysicsHook(
  params: RunProvinceCustomColumnPhysicsHookParams
): ClampedCustomColumnPhysicsResult;
export function runProvinceCustomColumnPhysicsHook(
  specOrParams:
    | {
        readonly customColumnPhysicsHook?: (
          ctx: ProvinceCustomColumnPhysicsContext
        ) => ExtendedCustomColumnPhysicsAdjustment | null;
      }
    | RunProvinceCustomColumnPhysicsHookParams
    | null
    | undefined,
  maybeContext?: ProvinceCustomColumnPhysicsContext
): ClampedCustomColumnPhysicsResult {
  let specObj:
    | {
        readonly customColumnPhysicsHook?: (
          ctx: ProvinceCustomColumnPhysicsContext
        ) => ExtendedCustomColumnPhysicsAdjustment | null;
      }
    | null
    | undefined;
  let rawCtx: ProvinceCustomColumnPhysicsContext | undefined;

  if (
    maybeContext === undefined &&
    specOrParams !== null &&
    specOrParams !== undefined &&
    typeof specOrParams === "object" &&
    "context" in specOrParams
  ) {
    specObj = specOrParams.spec;
    rawCtx = specOrParams.context;
  } else {
    specObj = specOrParams as
      | {
          readonly customColumnPhysicsHook?: (
            ctx: ProvinceCustomColumnPhysicsContext
          ) => ExtendedCustomColumnPhysicsAdjustment | null;
        }
      | null
      | undefined;
    rawCtx = maybeContext;
  }

  const hookFn = specObj?.customColumnPhysicsHook;
  if (typeof hookFn !== "function" || !rawCtx || !isFiniteNum(rawCtx.temp2mC)) {
    return IDENTITY_CUSTOM_COLUMN_PHYSICS_RESULT;
  }

  let rawOut: ExtendedCustomColumnPhysicsAdjustment | null | undefined;
  try {
    rawOut = hookFn.call(specObj, sanitizeCustomColumnContext(rawCtx));
  } catch {
    return IDENTITY_CUSTOM_COLUMN_PHYSICS_RESULT;
  }

  if (!rawOut || typeof rawOut !== "object") {
    return IDENTITY_CUSTOM_COLUMN_PHYSICS_RESULT;
  }

  const tempDeltaC = isFiniteNum(rawOut.tempDeltaC)
    ? Number(clamp(rawOut.tempDeltaC, -6.5, 6.5).toFixed(3))
    : 0;
  const dewPointDeltaC = isFiniteNum(rawOut.dewPointDeltaC)
    ? Number(clamp(rawOut.dewPointDeltaC, -6.0, 6.0).toFixed(3))
    : 0;
  const rhDeltaPct = isFiniteNum(rawOut.rhDeltaPct)
    ? Number(clamp(rawOut.rhDeltaPct, -35, 35).toFixed(2))
    : 0;
  const precipMultiplier = isFiniteNum(rawOut.precipMultiplier)
    ? Number(clamp(rawOut.precipMultiplier, 0.25, 2.4).toFixed(3))
    : 1.0;
  const snowLineDeltaM = isFiniteNum(rawOut.snowLineDeltaM)
    ? Math.round(clamp(rawOut.snowLineDeltaM, -450, 450))
    : 0;

  const baseWindCandidate = isFiniteNum(rawOut.windMultiplier)
    ? rawOut.windMultiplier
    : isFiniteNum(rawOut.windSpeedMultiplier)
      ? rawOut.windSpeedMultiplier
      : 1.0;
  const windMultiplier = Number(clamp(baseWindCandidate, 0.55, 1.85).toFixed(3));

  const speedCandidate = isFiniteNum(rawOut.windSpeedMultiplier)
    ? rawOut.windSpeedMultiplier
    : baseWindCandidate;
  const windSpeedMultiplier = Number(clamp(speedCandidate, 0.55, 1.85).toFixed(3));

  const gustCandidate = isFiniteNum(rawOut.windGustMultiplier)
    ? rawOut.windGustMultiplier
    : speedCandidate;
  const windGustMultiplier = Number(clamp(gustCandidate, 0.55, 1.85).toFixed(3));

  const popDeltaPct = isFiniteNum(rawOut.popDeltaPct)
    ? Math.round(clamp(rawOut.popDeltaPct, -35, 35))
    : 0;

  const regimeTag =
    typeof rawOut.regimeTag === "string" && rawOut.regimeTag.trim().length > 0
      ? rawOut.regimeTag.trim().slice(0, 64)
      : null;

  return Object.freeze({
    hookApplied: true,
    tempDeltaC,
    dewPointDeltaC,
    rhDeltaPct,
    precipMultiplier,
    snowLineDeltaM,
    windMultiplier,
    windSpeedMultiplier,
    windGustMultiplier,
    popDeltaPct,
    regimeTag
  });
}
