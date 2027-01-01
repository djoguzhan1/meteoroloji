/**
 * ATMOS CRYOSPHERE v6.2 — Faz K1: Official 22-Point Bursa Inventory, Live 3D Snow-Line Tomography
 * & Kalman Exponential Snow-Line Assimilation (`lib/bursa-cryosphere-tomography.ts`)
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports (safe for Server & Client bundles, `RED-05` compliant).
 * ZERO mutations to the 11 SHA-256 frozen Bursa files (`lib/provinces/bursa-vault-guard.ts`).
 *
 * Implements:
 *  1. Official 22-Point Bursa Cryosphere Inventory (`BURSA_CRYOSPHERE_22_POINTS`):
 *     - 17 official Bursa districts + Uludağ (1850 m) + Çekirge (550 m)
 *     - + 3 approved winter highway passes: Mezitler D200 (~850 m), Domaniç Geçidi (~1500 m),
 *       Dürdane / Gemlik Geçidi (~450 m).
 *  2. Live 3D Vertical Snow-Line Tomography (`solveBursa3dSnowLineTomography`):
 *     - Fuses all live Bursa MGM 10-min stations (`bursaMesh.stations`), `LTBR` METAR (`wxFlags`/`wxString`),
 *       and `/sondurumlar/kar` snow rows (`19915` Teleferik 1810 m, `17676` Zirve 1877 m) to solve the
 *       observed vertical rain/sleet/snow transition elevation `observedSnowLineM`.
 *  3. Kalman Exponential Snow-Line Assimilation (`applyKalmanSnowLineAssimilation`):
 *     - Smoothly assimilates live tomography innovation `ΔZ_obs * exp(-leadHour / 6)` and L4 Cryo
 *       learned snow-line bias `ΔZ_L4 * exp(-leadHour / 24)` within `[-450, +450] m`, strictly
 *       preserving `0 <= snowLineM <= wetBulbZeroM <= freezingLevelM`.
 */

import type { QcStationObservation } from "./bursa-mesh";
import { BURSA_KNOWN_SNOW_STATION_META } from "./bursa-cryosphere-faz0";
import {
  BURSA_DISTRICT_PROFILES,
  type BursaSubBasinId
} from "./provinces/bursa-district-engine";
import type { MgmNationalSnowStation } from "./provinces/mgm-national-live";
import type { MetarObservation } from "./weather-types";

export type BursaCryospherePointKind = "district" | "summit" | "foothill" | "pass";

export interface BursaCryospherePointSpec {
  readonly id: string;
  readonly districtKey: string;
  readonly nameTr: string;
  readonly kind: BursaCryospherePointKind;
  readonly subBasin: BursaSubBasinId;
  readonly lat: number;
  readonly lon: number;
  readonly elevationM: number;
  readonly mgmIstNo: number | null;
  readonly highwayRouteTr?: string;
}

const ORDERED_19_DISTRICT_KEYS = [
  "osmangazi",
  "yildirim",
  "nilufer",
  "gursu",
  "kestel",
  "mudanya",
  "gemlik",
  "karacabey",
  "mustafakemalpasa",
  "iznik",
  "orhangazi",
  "yenisehir",
  "inegol",
  "orhaneli",
  "keles",
  "buyukorhan",
  "harmancik",
  "cekirge",
  "uludag"
] as const;

const APPROVED_BURSA_WINTER_PASSES: readonly BursaCryospherePointSpec[] = Object.freeze([
  Object.freeze({
    id: "bursa-pass-mezitler-d200",
    districtKey: "mezitler-d200",
    nameTr: "Mezitler Geçidi (D200)",
    kind: "pass" as const,
    subBasin: "EAST_YENISEHIR_INEGOL" as const,
    lat: 40.005,
    lon: 29.662,
    elevationM: 850,
    mgmIstNo: 17984,
    highwayRouteTr: "D200 Bursa – İnegöl – Bozüyük"
  }),
  Object.freeze({
    id: "bursa-pass-domanic",
    districtKey: "domanic-gecidi",
    nameTr: "Domaniç Geçidi (Kocayayla)",
    kind: "pass" as const,
    subBasin: "SOUTH_ULUDAG_MOUNTAIN" as const,
    lat: 39.885,
    lon: 29.54,
    elevationM: 1500,
    mgmIstNo: 17695,
    highwayRouteTr: "D595 İnegöl – Domaniç – Kütahya"
  }),
  Object.freeze({
    id: "bursa-pass-durdane-gemlik",
    districtKey: "durdane-gemlik-gecidi",
    nameTr: "Dürdane / Gemlik Geçidi",
    kind: "pass" as const,
    subBasin: "MARMARA_COAST_GULF" as const,
    lat: 40.328,
    lon: 29.115,
    elevationM: 450,
    mgmIstNo: 17663,
    highwayRouteTr: "D575 / O-5 Bursa – Gemlik – İstanbul"
  })
]);

/**
 * Official 22-Point Bursa Cryosphere Inventory:
 * 17 districts + Uludağ (1850 m) + Çekirge (550 m) + 3 critical winter highway passes.
 */
export const BURSA_CRYOSPHERE_22_POINTS: readonly BursaCryospherePointSpec[] = Object.freeze([
  ...ORDERED_19_DISTRICT_KEYS.map((key): BursaCryospherePointSpec => {
    const profile = BURSA_DISTRICT_PROFILES[key];
    const kind: BursaCryospherePointKind =
      key === "uludag" ? "summit" : key === "cekirge" ? "foothill" : "district";
    return Object.freeze({
      id: profile.canonicalId,
      districtKey: profile.districtKey,
      nameTr: profile.nameTr,
      kind,
      subBasin: profile.subBasin,
      lat: profile.lat,
      lon: profile.lon,
      elevationM: profile.referenceElevationM,
      mgmIstNo: profile.mgmSondurumIstNo ?? null
    });
  }),
  ...APPROVED_BURSA_WINTER_PASSES
]);

const POINT_BY_KEY_OR_ID = new Map<string, BursaCryospherePointSpec>(
  BURSA_CRYOSPHERE_22_POINTS.flatMap((pt) => [
    [pt.id, pt] as const,
    [pt.districtKey, pt] as const
  ])
);

export function findBursaCryospherePoint(keyOrId: string): BursaCryospherePointSpec | null {
  if (!keyOrId) return null;
  if (keyOrId === "bursa-tr" || keyOrId === "bursa-merkez") {
    return POINT_BY_KEY_OR_ID.get("osmangazi") ?? null;
  }
  return POINT_BY_KEY_OR_ID.get(keyOrId) ?? null;
}

// ============================================================================
// 2. LIVE 3D VERTICAL SNOW-LINE TOMOGRAPHY
// ============================================================================

const MGM_RAIN_CODES = new Set(["HY", "Y", "KY", "SY", "KSY", "GSY", "KGY", "HHY"]);
const MGM_SLEET_CODES = new Set(["KKY"]);
const MGM_SNOW_CODES = new Set(["HKY", "K", "YKY"]);

const METAR_SLEET_RE = /(^|[\s+-])(RASN|SNRA|PL|PE|FZRA|FZDZ|SHRASN)($|\s)/i;
const METAR_SNOW_RE = /(^|[\s+-])(SN|SG|SHSN|BLSN|DRSN|GS)($|\s)/i;
const METAR_RAIN_RE = /(^|[\s+-])(RA|DZ|SHRA|TSRA)($|\s)/i;

type ObservedPrecipPhaseKind = "snow" | "sleet" | "rain" | "dry";

interface TomographyStationNode {
  stationId: string;
  elevationM: number;
  tempC: number;
  wetBulbC: number;
  phase: ObservedPrecipPhaseKind;
}

export type BursaTomographyConfidence = "high" | "medium" | "low";

export type BursaTomographyMethod =
  | "phase_sleet_pin"
  | "phase_rain_snow_bracket"
  | "phase_surface_snow"
  | "phase_upslope_bracket"
  | "wetbulb_profile"
  | "wetbulb_subzero_surface"
  | "wetbulb_extrapolated"
  | "insufficient_data";

export interface Bursa3dTomographyResult {
  observedSnowLineM: number | null;
  hasActivePrecipBracket: boolean;
  confidence: BursaTomographyConfidence;
  method: BursaTomographyMethod;
  stationCountUsed: number;
  maxRainElevationM: number | null;
  minSnowElevationM: number | null;
  snowingStationIds: string[];
  rainingStationIds: string[];
  sleetStationIds: string[];
  /** Live Bursa stations reporting >= 1 cm ground snowpack (from `/sondurumlar/kar` & MGM mesh, e.g. `MGM_19915`, `MGM_17676`) */
  snowpackStationIds: string[];
  innovationM: number | null;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/** Stull (2011) wet-bulb temperature approximation (pure TS, zero deps). */
export function computeStullWetBulbC(tempC: number, rhPct: number): number {
  const rh = clamp(rhPct, 5, 100);
  const tw =
    tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tempC + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035;
  return Math.min(tempC, tw);
}

function rhFromTempAndDewC(tempC: number, dewPointC: number): number {
  const es = Math.exp((17.625 * tempC) / (243.04 + tempC));
  const e = Math.exp((17.625 * dewPointC) / (243.04 + dewPointC));
  if (!Number.isFinite(es) || es <= 0) return 75;
  return clamp((e / es) * 100, 5, 100);
}

function medianOf(nums: readonly number[]): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function classifyMgmStationPhase(
  st: QcStationObservation,
  wetBulbC: number
): ObservedPrecipPhaseKind {
  const rawCode = (st.wxCodeRaw ?? "").trim().toUpperCase();
  if (MGM_SLEET_CODES.has(rawCode)) return "sleet";
  if (MGM_SNOW_CODES.has(rawCode)) return "snow";
  if (MGM_RAIN_CODES.has(rawCode)) {
    // Physical sanity guard: MGM code "Y" at Tw <= -1.2°C is physically mis-coded snow/sleet
    if (wetBulbC <= -1.2) return "snow";
    return "rain";
  }

  const gaugeWet =
    st.isPrecipitating === true ||
    (st.precip10MinMm !== null && st.precip10MinMm >= 0.1) ||
    (st.precip1HrMm !== null && st.precip1HrMm >= 0.2);
  if (gaugeWet) {
    if (wetBulbC <= 0.1) return "snow";
    if (wetBulbC <= 1.2) return "sleet";
    return "rain";
  }
  return "dry";
}

function classifyMetarPhase(
  obs: MetarObservation,
  wetBulbC: number
): ObservedPrecipPhaseKind {
  const wx = (obs.wxString ?? "").trim();
  const raw = (obs.rawOb ?? "").trim();
  const probe = wx || raw;

  if (METAR_SLEET_RE.test(probe)) return "sleet";
  if (obs.wxFlags?.hasSnow || METAR_SNOW_RE.test(probe)) return "snow";
  if (obs.wxFlags?.hasPrecip || METAR_RAIN_RE.test(probe)) {
    if (wetBulbC <= -1.0) return "snow";
    return "rain";
  }
  return "dry";
}

function interpolateWetBulbCrossingM(
  lowNode: { elevationM: number; wetBulbC: number },
  highNode: { elevationM: number; wetBulbC: number },
  targetTwC = 0.5
): number {
  const dz = highNode.elevationM - lowNode.elevationM;
  if (dz <= 0) return lowNode.elevationM;
  const dTw = lowNode.wetBulbC - highNode.wetBulbC;
  if (dTw <= 0.15) {
    return Math.round(0.5 * (lowNode.elevationM + highNode.elevationM));
  }
  const frac = clamp((lowNode.wetBulbC - targetTwC) / dTw, 0.05, 0.95);
  return Math.round(lowNode.elevationM + frac * dz);
}

/**
 * Solves live 3D vertical snow-line elevation over Bursa from all active MGM stations,
 * `LTBR` METAR, and `/sondurumlar/kar` stations.
 */
export function solveBursa3dSnowLineTomography(params: {
  meshStations?: ReadonlyArray<QcStationObservation> | null;
  metarObservations?: ReadonlyArray<MetarObservation> | null;
  liveSnowRows?: ReadonlyArray<MgmNationalSnowStation> | null;
  modelBaselineSnowLineM?: number | null;
}): Bursa3dTomographyResult {
  const {
    meshStations = [],
    metarObservations = [],
    liveSnowRows = [],
    modelBaselineSnowLineM = null
  } = params;

  const snowpackStationIdSet = new Set<string>();
  for (const row of liveSnowRows ?? []) {
    if (
      Number.isFinite(row.istNo) &&
      typeof row.snowDepthCm === "number" &&
      Number.isFinite(row.snowDepthCm) &&
      row.snowDepthCm >= 1 &&
      BURSA_KNOWN_SNOW_STATION_META[row.istNo] !== undefined
    ) {
      snowpackStationIdSet.add(`MGM_${row.istNo}`);
    }
  }

  const nodesByKey = new Map<string, TomographyStationNode>();

  // 1. Collect all valid Bursa MGM stations (include mountain stations even when ova qcWeight=0,
  //    as long as they are Tier 1 MGM and not GROSS_LIMIT_REJECT / STALE_OBSERVATION)
  for (const st of meshStations ?? []) {
    if (st.tempC === null || !Number.isFinite(st.tempC)) continue;
    if (st.ageMinutes > 120) continue;
    const hardRejected = st.qcFlags.some(
      (f) => f === "GROSS_LIMIT_REJECT" || f === "STALE_OBSERVATION"
    );
    if (hardRejected) continue;
    const isTier1 = st.station.tier === 1 || st.source === "MGM_10MIN";
    if (!isTier1 && st.qcWeight <= 0) continue;

    // Exclude non-Bursa METARs that might appear in unfiltered mocks
    const upperId = (st.station.icaoId ?? st.station.id ?? "").toUpperCase();
    if (upperId === "LTFJ" || upperId === "LTBG" || upperId === "LTBA" || upperId === "LTFM") {
      continue;
    }

    const istNo = st.station.mgmIstNo ?? (st.station.wmoId ? Number(st.station.wmoId) : null);
    const knownMeta = istNo !== null && Number.isFinite(istNo)
      ? BURSA_KNOWN_SNOW_STATION_META[istNo]
      : undefined;
    const elevationM = Number.isFinite(st.station.elevationM)
      ? st.station.elevationM
      : (knownMeta?.elevationM ?? 100);

    const rhPct =
      st.relHumidityPct !== null && Number.isFinite(st.relHumidityPct)
        ? clamp(st.relHumidityPct, 5, 100)
        : st.dewPointC !== null && Number.isFinite(st.dewPointC)
          ? rhFromTempAndDewC(st.tempC, st.dewPointC)
          : 78;
    const wetBulbC = computeStullWetBulbC(st.tempC, rhPct);
    const phase = classifyMgmStationPhase(st, wetBulbC);
    const key = istNo !== null ? `MGM_${istNo}` : st.station.id;
    if (st.snowDepthCm !== null && Number.isFinite(st.snowDepthCm) && st.snowDepthCm >= 1) {
      snowpackStationIdSet.add(key);
    }

    nodesByKey.set(key, {
      stationId: key,
      elevationM: Math.round(elevationM),
      tempC: st.tempC,
      wetBulbC: Number(wetBulbC.toFixed(2)),
      phase
    });
  }

  // 2. Fuse strict Bursa METAR (`LTBR` Yenişehir 233 m) when fresh (<= 90 min)
  for (const met of metarObservations ?? []) {
    const icao = (met.icaoId ?? "").trim().toUpperCase();
    if (icao !== "LTBR") continue;
    if (met.ageMinutes > 90) continue;
    if (met.tempC === null || !Number.isFinite(met.tempC)) continue;
    const rhPct =
      met.dewPointC !== null && Number.isFinite(met.dewPointC)
        ? rhFromTempAndDewC(met.tempC, met.dewPointC)
        : 80;
    const wetBulbC = computeStullWetBulbC(met.tempC, rhPct);
    const phase = classifyMetarPhase(met, wetBulbC);
    nodesByKey.set("ICAO_LTBR", {
      stationId: "ICAO_LTBR",
      elevationM: Number.isFinite(met.elevationM) ? Math.round(met.elevationM) : 233,
      tempC: met.tempC,
      wetBulbC: Number(wetBulbC.toFixed(2)),
      phase
    });
  }

  const nodes = [...nodesByKey.values()].sort((a, b) => a.elevationM - b.elevationM);
  const rainNodes = nodes.filter((n) => n.phase === "rain");
  const sleetNodes = nodes.filter((n) => n.phase === "sleet");
  const snowNodes = nodes.filter((n) => n.phase === "snow");

  const maxRainNode =
    rainNodes.length > 0 ? rainNodes[rainNodes.length - 1] : null;
  const minSnowNode =
    snowNodes.length > 0 ? snowNodes[0] : null;

  const maxRainElevationM = maxRainNode ? maxRainNode.elevationM : null;
  const minSnowElevationM = minSnowNode ? minSnowNode.elevationM : null;

  const snowingStationIds = snowNodes.map((n) => n.stationId);
  const rainingStationIds = rainNodes.map((n) => n.stationId);
  const sleetStationIds = sleetNodes.map((n) => n.stationId);

  const finalize = (
    observedSnowLineM: number | null,
    hasActivePrecipBracket: boolean,
    confidence: BursaTomographyConfidence,
    method: BursaTomographyMethod
  ): Bursa3dTomographyResult => {
    const clampedObs =
      observedSnowLineM !== null && Number.isFinite(observedSnowLineM)
        ? Math.round(clamp(observedSnowLineM, 0, 4500))
        : null;
    const innovationM =
      clampedObs !== null &&
      modelBaselineSnowLineM !== null &&
      Number.isFinite(modelBaselineSnowLineM)
        ? Math.round(clampedObs - modelBaselineSnowLineM)
        : null;
    return {
      observedSnowLineM: clampedObs,
      hasActivePrecipBracket,
      confidence,
      method,
      stationCountUsed: nodes.length,
      maxRainElevationM,
      minSnowElevationM,
      snowingStationIds,
      rainingStationIds,
      sleetStationIds,
      snowpackStationIds: [...snowpackStationIdSet].sort(),
      innovationM
    };
  };

  if (nodes.length < 2) {
    return finalize(null, false, "low", "insufficient_data");
  }

  // --- TIER A: Direct Active Precipitation Phase Transition Bracket ---
  // Case A1: Direct sleet (`KKY` / `RASN`) pin!
  if (sleetNodes.length > 0) {
    const sleetElevs = sleetNodes.map((n) => n.elevationM);
    const sleetMedElev = medianOf(sleetElevs);
    const sleetMedTw = medianOf(sleetNodes.map((n) => n.wetBulbC));
    // Sleet occurs right at the snow-line transition (Tw ~ 0.5°C); slight offset by Tw
    let pinM = sleetMedElev + (sleetMedTw - 0.5) * 140;
    if (maxRainElevationM !== null) {
      pinM = Math.max(maxRainElevationM + 20, pinM);
    }
    if (minSnowElevationM !== null && (maxRainElevationM === null || minSnowElevationM > maxRainElevationM)) {
      pinM = Math.min(minSnowElevationM, pinM);
    }
    return finalize(pinM, true, "high", "phase_sleet_pin");
  }

  // Case A2: Clean rain below + snow above bracket
  if (maxRainNode && minSnowNode && minSnowNode.elevationM > maxRainNode.elevationM) {
    const crossM = interpolateWetBulbCrossingM(maxRainNode, minSnowNode, 0.5);
    return finalize(crossM, true, "high", "phase_rain_snow_bracket");
  }

  // Case A3: Pure snow observed down to valley floor (<= 150 m)
  if (minSnowNode && minSnowNode.elevationM <= 150) {
    return finalize(0, true, "high", "phase_surface_snow");
  }

  // Case A4: Snow observed aloft (> 150 m) with warm lower dry stations, OR rain below + subzero dry aloft
  if (minSnowNode && minSnowNode.elevationM > 150) {
    const warmBelow = nodes
      .filter((n) => n.elevationM < minSnowNode.elevationM && n.wetBulbC > 0.5)
      .sort((a, b) => b.elevationM - a.elevationM)[0];
    if (warmBelow) {
      const crossM = interpolateWetBulbCrossingM(warmBelow, minSnowNode, 0.5);
      return finalize(crossM, true, "medium", "phase_upslope_bracket");
    }
    // All lower stations are already <= 0.5°C wet-bulb
    return finalize(0, true, "medium", "phase_surface_snow");
  }

  if (maxRainNode) {
    const coldAloft = nodes
      .filter((n) => n.elevationM > maxRainNode.elevationM && n.wetBulbC <= 0.5)
      .sort((a, b) => a.elevationM - b.elevationM)[0];
    if (coldAloft) {
      const crossM = Math.max(
        maxRainNode.elevationM + 50,
        interpolateWetBulbCrossingM(maxRainNode, coldAloft, 0.5)
      );
      return finalize(crossM, true, "medium", "phase_upslope_bracket");
    }
  }

  // --- TIER B: Dry Thermodynamic Wet-Bulb `Tw(z) = 0.5°C` Vertical Tomography ---
  const lowestNode = nodes[0];
  const highestNode = nodes[nodes.length - 1];
  const verticalSpanM = highestNode.elevationM - lowestNode.elevationM;
  if (nodes.length < 3 || verticalSpanM < 450) {
    return finalize(null, false, "low", "insufficient_data");
  }

  // If even the lowest valley station (<= 150 m) has Tw <= 0.4°C
  if (lowestNode.elevationM <= 150 && lowestNode.wetBulbC <= 0.4) {
    return finalize(0, false, "medium", "wetbulb_subzero_surface");
  }

  // Find adjacent elevation crossing where Tw drops across 0.5°C
  for (let i = 0; i < nodes.length - 1; i++) {
    const lo = nodes[i];
    const hi = nodes[i + 1];
    if (hi.elevationM <= lo.elevationM) continue;
    if (lo.wetBulbC > 0.5 && hi.wetBulbC <= 0.5) {
      const crossM = interpolateWetBulbCrossingM(lo, hi, 0.5);
      return finalize(crossM, false, "medium", "wetbulb_profile");
    }
  }

  // If highest mountain station (>= 1400 m) is still > 0.5°C, extrapolate cleanly using measured lapse
  if (highestNode.elevationM >= 1400 && highestNode.wetBulbC > 0.5) {
    const measuredLapsePerKm = clamp(
      ((lowestNode.wetBulbC - highestNode.wetBulbC) / verticalSpanM) * 1000,
      4.5,
      8.2
    );
    const extraM = ((highestNode.wetBulbC - 0.5) / measuredLapsePerKm) * 1000;
    return finalize(
      highestNode.elevationM + Math.max(50, extraM),
      false,
      "low",
      "wetbulb_extrapolated"
    );
  }

  return finalize(null, false, "low", "insufficient_data");
}

// ============================================================================
// 3. KALMAN EXPONENTIAL SNOW-LINE ASSIMILATION (0..24h)
// ============================================================================

export interface KalmanSnowLineAssimilationInput {
  leadHour: number;
  modelSnowLineM: number;
  modelWetBulbZeroM: number;
  modelFreezingLevelM: number | null;
  observedSnowLineM: number | null;
  tomographyConfidence?: BursaTomographyConfidence;
  /** True when tomography came from an active rain/sleet/snow phase observation */
  hasActivePrecipBracket?: boolean;
  /** L4 Cryo ledger learned snow-line bias in meters (`observed - predicted`), clamped to [-250, +250] */
  learnedSnowLineBiasM?: number | null;
}

export interface KalmanSnowLineAssimilationOutput {
  assimilatedSnowLineM: number;
  assimilatedWetBulbZeroM: number;
  assimilatedFreezingLevelM: number | null;
  appliedDeltaM: number;
}

/**
 * Applies exponentially decaying Kalman innovation from live 3D Bursa snow-line tomography
 * (`τ = 6h`) plus L4 Cryo rolling snow-line bias (`τ = 24h`), bounded strictly to `[-450, +450] m`
 * and preserving thermodynamic height ordering `0 <= snowLineM <= wetBulbZeroM <= freezingLevelM`.
 */
export function applyKalmanSnowLineAssimilation(
  params: KalmanSnowLineAssimilationInput
): KalmanSnowLineAssimilationOutput {
  const {
    leadHour,
    modelSnowLineM,
    modelWetBulbZeroM,
    modelFreezingLevelM,
    observedSnowLineM,
    tomographyConfidence = "medium",
    hasActivePrecipBracket = false,
    learnedSnowLineBiasM = 0
  } = params;

  const safeLead = Math.max(0, Number.isFinite(leadHour) ? leadHour : 0);
  const safeSnowM = Math.max(0, Math.round(modelSnowLineM));
  const safeTw0M = Math.max(safeSnowM, Math.round(modelWetBulbZeroM));
  const safeFrzM =
    modelFreezingLevelM !== null && Number.isFinite(modelFreezingLevelM)
      ? Math.max(safeTw0M, Math.round(modelFreezingLevelM))
      : null;

  let obsTermM = 0;
  if (
    observedSnowLineM !== null &&
    Number.isFinite(observedSnowLineM) &&
    safeLead <= 12
  ) {
    const rawInnovation = clamp(observedSnowLineM - safeSnowM, -500, 500);
    const baseGain =
      tomographyConfidence === "high"
        ? 0.85
        : tomographyConfidence === "medium"
          ? hasActivePrecipBracket
            ? 0.65
            : 0.45
          : 0.25;
    obsTermM = rawInnovation * baseGain * Math.exp(-safeLead / 6);
  }

  let l4BiasTermM = 0;
  if (
    learnedSnowLineBiasM !== null &&
    Number.isFinite(learnedSnowLineBiasM) &&
    Math.abs(learnedSnowLineBiasM) >= 10 &&
    safeLead <= 24
  ) {
    const clampedBias = clamp(learnedSnowLineBiasM, -250, 250);
    // Avoid double-counting at t=0 when live observation innovation is already active
    const obsOverlapDiscount = Math.abs(obsTermM) > 1 ? 1 - 0.6 * Math.exp(-safeLead / 6) : 1.0;
    l4BiasTermM = clampedBias * obsOverlapDiscount * Math.exp(-safeLead / 24);
  }

  const appliedDeltaM = Math.round(clamp(obsTermM + l4BiasTermM, -450, 450));
  if (appliedDeltaM === 0) {
    return {
      assimilatedSnowLineM: safeSnowM,
      assimilatedWetBulbZeroM: safeTw0M,
      assimilatedFreezingLevelM: safeFrzM,
      appliedDeltaM: 0
    };
  }

  const assimilatedSnowLineM = Math.max(0, safeSnowM + appliedDeltaM);
  // Shift wetBulbZeroM and freezingLevelM smoothly while preserving 0 <= snowLine <= tw0 <= frz
  const assimilatedWetBulbZeroM = Math.max(
    assimilatedSnowLineM,
    Math.max(0, safeTw0M + Math.round(appliedDeltaM * 0.85))
  );
  const assimilatedFreezingLevelM =
    safeFrzM !== null
      ? Math.max(
          assimilatedWetBulbZeroM,
          Math.max(0, safeFrzM + Math.round(appliedDeltaM * 0.7))
        )
      : null;

  return {
    assimilatedSnowLineM,
    assimilatedWetBulbZeroM,
    assimilatedFreezingLevelM,
    appliedDeltaM
  };
}
