/**
 * ATMOS v5.0 — Extended Synoptic (Days 8–15) & Subseasonal (Days 16–30) Calibration Engine
 * Wave 2B (`FIZIK-09`): 81-Province + 973-District + 48-Summit Altitude- & Maritimity-Aware Horizon Engine
 * File: lib/extended-horizon.ts
 *
 * Extends forecast predictability beyond 7 days WITHOUT sacrificing Days 1–7 (<1°C) accuracy
 * and WITHOUT presenting fake deterministic hour-by-hour precision in the chaotic tail:
 *  1. 3-Tier 1991–2020 Climatology Backbone:
 *     - Tier 1 (`bursa-tr` WMO `17116`, `40.2308, 29.0133, 100 m`): 100% bit-identical frozen baseline.
 *     - Tier 2 (`TR-16` 17 Districts + Cekirge + Uludag): District-specific 12-month normals via
 *       `resolveBursaDistrictProfile` / `computeBursaDistrictDailyClimatology` + `-5.8 / -4.8 °C/km` residual lapse.
 *     - Tier 3 (Other 80 Provinces + 956 Districts + 47 Summits & `GLOBAL`): Full 81-province WMO/MGM
 *       12-month table (`meanHighC`, `meanLowC`, `meanPrecipMm`, `wetDayProb`), asymmetric altitude
 *       transport (`-6.0 °C/km` daytime max, `-4.8 °C/km` nighttime min), coastal/plateau maritimity
 *       differential (`delta_maritime`), and orographic precipitation scaling (`clamp(1 + 0.18 * dzKm, 0.75, 1.55)`).
 *  2. Days 8–15 (`+168h .. +360h`) Chaos-Damped Synoptic Calibrator:
 *     - Dynamic Active-Model Renormalization as regional/medium-range models reach their native cutoffs
 *       (AROME +114h, UKMO +168h, ICON +192h, GEM +252h, JMA +270h -> ECMWF AIFS + IFS lead).
 *     - Lead-Dependent Ensemble Dominance Ramp (`w_ens`: 0.42 at +168h -> 0.78 at +360h) over 154–172
 *       live AI+Physics ensemble members (`51 AIFS-ENS + 51 IFS-ENS + 31 GEFS + 21 GEPS + 18 MOGREPS-G`).
 *     - Ashman-D Bimodal Frontal Split Detection + Climatological Variance Shrinkage (`0% -> 12%`).
 *     - `±6h` Windowed Synoptic Precipitation Probability, PM-QM Quantile Mapping & Orographic Scaling.
 *  3. Days 16–30 (`52`-Member `NOAA GEFSv12 + ECCC GEPS`) Subseasonal Probabilistic Regime Engine:
 *     - Relief-Aware Seamless Bias Stitching against calibrated Days 1–7 (`daily[0..6]`) to eliminate
 *       coarse-grid orographic step-jumps at Day 15 -> Day 16 across high peaks and coastal peninsulas.
 *     - Produces P10/P25/P50/P75/P90 corridors, altitude-true climate anomalies (`ΔNorm`), and Week 3 & Week 4 summaries.
 */

import {
  computeCalibratedWeightedSpread,
  computeIntrinsicAccuracyIndex
} from "./accuracy-index";
import { ATMOS_HTTP_USER_AGENT, haversineKm } from "./bursa-mesh";
import {
  clearOpenMeteoHostCircuit,
  getOpenMeteoCircuitRemainingMs,
  logOpenMeteoUpstreamFailure,
  parseOpenMeteoRetryAfterMs,
  rewriteOpenMeteoUrlForApiKey,
  tripOpenMeteoHostCircuit
} from "./open-meteo-client";
import {
  type BimodalEnsembleClusterResult,
  resolveBimodalEnsembleCluster
} from "./bursa-trained-emos";
import type { KalmanMosModel } from "./kalman-mos";
import {
  CORE_MODEL_KEYS,
  EXTENDED_SYNOPTIC_PRIOR_WEIGHTS
} from "./model-registry";
import { quantileSorted } from "./precip-engine";
import {
  BURSA_CANONICAL_WMO_17116,
  computeBursaDistrictDailyClimatology,
  isCanonicalBursaWmoOrigin,
  resolveBursaDistrictProfile
} from "./provinces/bursa-district-engine";
import { TR81_CLIMATOLOGY_1991_2020 } from "./provinces/climatology-1991-2020";
import { resolveProvinceCode } from "./provinces/geo-adm1-resolver";
import {
  isTrProvinceCode,
  isValidProvinceCode,
  TR_PLATE_NUMBERS,
  type ProvinceCode,
  type TrProvinceCode
} from "./provinces/types";
import { formatTempDelta } from "./weather-client";
import type {
  DailyBimodalSplit,
  DailyPoint,
  HybridModelSnapshot,
  PrecipitationConsensus,
  SubseasonalDayPoint,
  SubseasonalOutlookBundle,
  SubseasonalWeekSummary,
  UnitSystem
} from "./weather-types";

const MONTH_NAMES_SHORT_TR = [
  "Oca",
  "Şub",
  "Mar",
  "Nis",
  "May",
  "Haz",
  "Tem",
  "Ağu",
  "Eyl",
  "Eki",
  "Kas",
  "Ara"
] as const;

const DAY_NAMES_TR = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"] as const;

export type MonthlyNormalsTuple12 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number
];

// Official WMO 17116 (Bursa Osmangazi, 100 m, 1991–2020) monthly normals (Jan..Dec)
const BURSA_17116_TMAX_NORMALS_C: MonthlyNormalsTuple12 = [
  9.6, 11.4, 14.7, 19.6, 24.6, 29.2, 31.8, 31.8, 27.6, 21.8, 15.9, 11.2
] as const;
const BURSA_17116_TMIN_NORMALS_C: MonthlyNormalsTuple12 = [
  1.9, 2.7, 4.7, 8.4, 12.7, 16.8, 19.3, 19.4, 15.6, 11.4, 6.5, 3.4
] as const;
const MID_MONTH_DOY = [15, 45, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349] as const;
const AVG_MONTH_DAYS = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * All 28 Turkish provinces with direct marine coastlines (Black Sea, Marmara, Aegean, Mediterranean).
 * Strictly landlocked 53 provinces have `hasSeaCoast = false` (`delta_maritime === 0`).
 */
const SEA_COASTAL_TR_PROVINCES: ReadonlySet<TrProvinceCode> = new Set<TrProvinceCode>([
  // Black Sea belt
  "TR-39",
  "TR-34",
  "TR-41",
  "TR-54",
  "TR-81",
  "TR-67",
  "TR-74",
  "TR-37",
  "TR-57",
  "TR-55",
  "TR-52",
  "TR-28",
  "TR-61",
  "TR-53",
  "TR-08",
  // Marmara & Turkish Straits
  "TR-22",
  "TR-59",
  "TR-17",
  "TR-10",
  "TR-16",
  "TR-77",
  // Aegean belt
  "TR-35",
  "TR-09",
  "TR-48",
  // Mediterranean belt
  "TR-07",
  "TR-33",
  "TR-01",
  "TR-31"
]);

/**
 * Compact 4-Sea Turkish Coastline Polylines (`[lat, lon]` vertices) for fast (`< 0.002 ms`)
 * coastal maritimity resolution across plateau-center vs. coastal-district provinces
 * (e.g. `TR-48` Mugla 646 m -> Bodrum/Marmaris/Fethiye 15–30 m, `TR-08` Artvin 613 m -> Hopa 15 m,
 * `TR-37` Kastamonu 800 m -> Inebolu/Cide, `TR-07` Antalya 64 m -> Elmali 1100 m).
 */
const TURKISH_SEA_COASTLINE_POLYLINES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> =
  Object.freeze([
    // 1. Black Sea Coast (Igneada -> Sarp/Hopa)
    [
      [41.88, 27.99],
      [41.64, 28.09],
      [41.25, 29.02],
      [41.18, 29.61],
      [41.16, 30.2],
      [41.1, 30.69],
      [41.09, 31.12],
      [41.28, 31.42],
      [41.45, 31.78],
      [41.75, 32.39],
      [41.89, 33.0],
      [41.97, 33.76],
      [41.95, 34.34],
      [42.03, 35.15],
      [41.73, 35.95],
      [41.34, 36.26],
      [41.21, 36.97],
      [41.13, 37.28],
      [41.03, 37.5],
      [40.98, 37.89],
      [40.92, 38.39],
      [41.02, 38.9],
      [41.06, 39.4],
      [41.0, 39.76],
      [40.95, 40.27],
      [41.04, 40.5],
      [41.19, 40.99],
      [41.35, 41.31],
      [41.4, 41.43],
      [41.51, 41.55]
    ],
    // 2a. Northern Marmara & Dardanelles (Istanbul -> Tekirdag -> Gelibolu -> Canakkale)
    [
      [41.02, 29.0],
      [40.98, 28.82],
      [41.07, 28.25],
      [40.96, 27.5],
      [40.61, 27.11],
      [40.41, 26.67],
      [40.15, 26.41]
    ],
    // 2b. Eastern & Southern Marmara (Tuzla/Izmit -> Yalova -> Gemlik -> Mudanya -> Bandirma -> Erdek -> Canakkale)
    [
      [40.82, 29.3],
      [40.76, 29.92],
      [40.72, 29.8],
      [40.66, 29.28],
      [40.43, 29.16],
      [40.38, 28.88],
      [40.39, 28.4],
      [40.35, 27.98],
      [40.4, 27.79],
      [40.4, 27.3],
      [40.34, 26.68],
      [40.15, 26.41]
    ],
    // 3. Aegean Coast (Enez/Saros -> Edremit -> Izmir -> Kusadasi -> Didim -> Bodrum -> Datca -> Marmaris -> Fethiye)
    [
      [40.72, 26.08],
      [40.61, 26.44],
      [40.05, 26.2],
      [39.83, 26.07],
      [39.48, 26.07],
      [39.55, 26.61],
      [39.58, 26.93],
      [39.5, 26.93],
      [39.32, 26.7],
      [39.07, 26.89],
      [38.8, 26.93],
      [38.67, 26.75],
      [38.45, 27.12],
      [38.39, 27.05],
      [38.32, 26.3],
      [38.15, 26.83],
      [37.86, 27.27],
      [37.37, 27.26],
      [37.24, 27.6],
      [37.11, 27.29],
      [37.03, 27.43],
      [37.05, 28.32],
      [36.73, 27.69],
      [36.85, 28.27],
      [36.68, 28.78],
      [36.75, 28.94],
      [36.62, 29.12]
    ],
    // 4. Mediterranean Coast (Fethiye -> Kas -> Finike -> Kemer -> Antalya -> Alanya -> Anamur -> Mersin -> Iskenderun -> Samandag)
    [
      [36.62, 29.12],
      [36.27, 29.41],
      [36.2, 29.65],
      [36.24, 29.98],
      [36.3, 30.15],
      [36.36, 30.3],
      [36.6, 30.57],
      [36.89, 30.7],
      [36.85, 31.05],
      [36.79, 31.44],
      [36.55, 31.98],
      [36.27, 32.3],
      [36.08, 32.83],
      [36.15, 33.35],
      [36.38, 33.93],
      [36.6, 34.31],
      [36.8, 34.62],
      [36.58, 35.39],
      [36.77, 35.79],
      [36.85, 36.17],
      [36.59, 36.17],
      [36.41, 35.89],
      [36.08, 35.97]
    ]
  ]);

export interface ProvinceHorizonClimatologyEntry {
  readonly provinceCode: TrProvinceCode;
  readonly provinceName: string;
  readonly stationWmoOrMgmId: string;
  readonly lat: number;
  readonly lon: number;
  readonly centerElevationM: number;
  readonly isCoastalCenter: boolean;
  readonly hasSeaCoast: boolean;
  readonly meanHighC: MonthlyNormalsTuple12;
  readonly meanLowC: MonthlyNormalsTuple12;
  readonly meanPrecipMm: MonthlyNormalsTuple12;
  /** Monthly wet-day probability in [0, 1] (`wetDays / daysInMonth`) */
  readonly wetDayProb: MonthlyNormalsTuple12;
}

/**
 * Complete 81-Province (`TR-01` .. `TR-81`) Official WMO/MGM 1991–2020 Monthly Climatology Table
 * (`meanHighC`, `meanLowC`, `meanPrecipMm`, `wetDayProb`, `centerElevationM`).
 */
export const TR81_HORIZON_CLIMATOLOGY_TABLE: Readonly<
  Record<TrProvinceCode, ProvinceHorizonClimatologyEntry>
> = (() => {
  const table = {} as Record<TrProvinceCode, ProvinceHorizonClimatologyEntry>;
  for (const plate of TR_PLATE_NUMBERS) {
    const code = `TR-${plate}` as TrProvinceCode;
    const src = TR81_CLIMATOLOGY_1991_2020[code];
    const wetProbTuple = src.wetDays.map((wd, idx) =>
      Number(clamp(wd / AVG_MONTH_DAYS[idx], 0.005, 0.96).toFixed(4))
    ) as unknown as MonthlyNormalsTuple12;
    table[code] = Object.freeze({
      provinceCode: code,
      provinceName: src.provinceName,
      stationWmoOrMgmId: src.stationWmoOrMgmId,
      lat: src.lat,
      lon: src.lon,
      centerElevationM: src.referenceElevationM,
      isCoastalCenter: src.isCoastal,
      hasSeaCoast: SEA_COASTAL_TR_PROVINCES.has(code),
      meanHighC: src.tmaxC,
      meanLowC: src.tminC,
      meanPrecipMm: src.precipMm,
      wetDayProb: Object.freeze(wetProbTuple) as MonthlyNormalsTuple12
    });
  }
  return Object.freeze(table);
})();

export interface MonthlyClimatologyOverride {
  meanHighC?: readonly number[];
  meanLowC?: readonly number[];
  meanPrecipMm?: readonly number[];
  /** Monthly wet-day probability (`0..1` or `0..100` %) or wet-day count (`0..31` if `> 1` and `<= 31`) */
  wetDayProb?: readonly number[];
  /** Optional aliases for seamless interoperability with ProvinceSpec / BursaDistrictProfile */
  tmaxC?: readonly number[];
  tminC?: readonly number[];
  precipMm?: readonly number[];
  wetDays?: readonly number[];
  monthlyMeanHighC?: readonly number[];
  monthlyMeanLowC?: readonly number[];
  monthlyPrecipMm?: readonly number[];
  referenceElevationM?: number;
  isCoastal?: boolean;
}

export interface ExtendedHorizonLocationContext {
  provinceCode?: ProvinceCode | null;
  id?: string | null;
  district?: string | null;
  name?: string | null;
  lat?: number;
  lon?: number;
  elevationM?: number | null;
  centerElevationM?: number | null;
  monthlyClimoOverride?: MonthlyClimatologyOverride | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function dayOfYearFromYmd(dateYmd: string): number {
  const ms = Date.parse(`${dateYmd}T12:00:00Z`);
  if (!Number.isFinite(ms)) return 180;
  const d = new Date(ms);
  const startMs = Date.UTC(d.getUTCFullYear(), 0, 1, 12, 0, 0);
  return clamp(Math.round((ms - startMs) / 86_400_000) + 1, 1, 366);
}

function interpolateCyclicMonthly(monthly: readonly number[], doy: number): number {
  const wrappedDoy = (((doy - 1) % 365) + 365) % 365 + 1;
  let hiIdx = 0;
  while (hiIdx < 12 && MID_MONTH_DOY[hiIdx] < wrappedDoy) {
    hiIdx++;
  }
  const idxB = hiIdx % 12;
  const idxA = (idxB + 11) % 12;

  const doyA = MID_MONTH_DOY[idxA];
  let doyB = MID_MONTH_DOY[idxB];
  let probe = wrappedDoy;
  if (doyB <= doyA) {
    doyB += 365;
    if (probe < doyA) probe += 365;
  }

  const linFrac = clamp((probe - doyA) / Math.max(1, doyB - doyA), 0, 1);
  // Smooth cosine C1 interpolation across months
  const cosFrac = 0.5 * (1 - Math.cos(Math.PI * linFrac));
  return monthly[idxA] * (1 - cosFrac) + monthly[idxB] * cosFrac;
}

function pointToSegmentDistKm(
  lat: number,
  lon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
  cosLat: number
): number {
  const px = lon * cosLat * 111.32;
  const py = lat * 110.574;
  const ax = aLon * cosLat * 111.32;
  const ay = aLat * 110.574;
  const bx = bLon * cosLat * 111.32;
  const by = bLat * 110.574;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 1e-9) {
    t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  }
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function minDistanceToTurkishSeaCoastKm(lat: number, lon: number): number {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let minKm = Infinity;
  for (let p = 0; p < TURKISH_SEA_COASTLINE_POLYLINES.length; p++) {
    const line = TURKISH_SEA_COASTLINE_POLYLINES[p];
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i];
      const b = line[i + 1];
      const d = pointToSegmentDistKm(lat, lon, a[0], a[1], b[0], b[1], cosLat);
      if (d < minKm) minKm = d;
    }
  }
  return minKm;
}

function hasAlpineSummitKeyword(
  id?: string | null,
  district?: string | null,
  name?: string | null
): boolean {
  const raw = `${id ?? ""} ${district ?? ""} ${name ?? ""}`
    .toLowerCase()
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
  return /\b(?:zirve|kayak|yayla|gecit|gecidi|dagi|tepe)\b/.test(raw);
}

/**
 * Computes continuous marine boundary layer influence `m in [0, 1]` for Turkish coastal provinces.
 * Returns `1.0` for low-lying coastal districts (`<= 4 km` from sea, `<= 80 m` elevation)
 * and `0.0` for high escarpments / inland basins (`>= 22 km` inland or `>= 340 m` elevation).
 */
function computeTurkishSeaMaritimity(
  lat: number,
  lon: number,
  elevationM: number,
  id?: string | null,
  district?: string | null,
  name?: string | null
): number {
  if (elevationM >= 340) return 0;
  if (elevationM >= 220 && hasAlpineSummitKeyword(id, district, name)) return 0;
  const dSeaKm = minDistanceToTurkishSeaCoastKm(lat, lon);
  if (dSeaKm >= 22) return 0;
  const distFactor = clamp(1 - (dSeaKm - 4) / 18, 0, 1);
  const elevFactor = clamp(1 - (elevationM - 80) / 260, 0, 1);
  return distFactor * elevFactor;
}

function computeMaritimeThermalDelta(params: {
  deltaMaritimity: number;
  lat: number;
  doy: number;
}): { deltaMaxC: number; deltaMinC: number } {
  const { deltaMaritimity, lat, doy } = params;
  if (Math.abs(deltaMaritimity) < 1e-4) {
    return { deltaMaxC: 0, deltaMinC: 0 };
  }
  const summerCos = Math.cos(((2 * Math.PI) / 365.25) * (doy - 202));
  const seaFactor = lat < 39.2 ? 1.12 : 0.92;
  // Sea breeze caps extreme summer daytime maxima while moderating winter afternoons;
  // marine thermal inertia keeps coastal nights warmer year-round (narrowing diurnal range).
  const deltaMaxC = deltaMaritimity * seaFactor * (-0.55 - 1.55 * summerCos);
  const deltaMinC = deltaMaritimity * seaFactor * (2.15 - 0.75 * summerCos);
  return { deltaMaxC, deltaMinC };
}

/**
 * Orographic precipitation multiplier relative to the provincial/reference center elevation:
 * `clamp(1 + 0.18 * dzKm, 0.75, 1.55)`
 */
export function computeOrographicPrecipScale(dzKm: number): number {
  if (!Number.isFinite(dzKm) || Math.abs(dzKm) < 1e-6) return 1;
  return clamp(1 + 0.18 * dzKm, 0.75, 1.55);
}

export interface DailyClimatologyNormal {
  normalMaxC: number;
  normalMinC: number;
  normalMeanC: number;
}

export interface ExtendedDailyClimatologyDiagnostics extends DailyClimatologyNormal {
  dailyPrecipNormalMm: number;
  wetDayProbPct: number;
  oroPrecipScale: number;
  referenceElevationM: number;
  targetElevationM: number;
  dzKm: number;
  isCanonicalBursa: boolean;
}

function resolveEffectiveHorizonProvince(
  lat: number,
  lon: number,
  provinceCode?: ProvinceCode | null
): ProvinceCode {
  if (provinceCode && isValidProvinceCode(provinceCode)) {
    return provinceCode;
  }
  return resolveProvinceCode({ lat, lon }).provinceCode;
}

function hasExplicitSubLocationMetadata(ctx: {
  id?: string | null;
  district?: string | null;
  name?: string | null;
}): boolean {
  const hasId = Boolean(ctx.id && ctx.id.trim().length > 0);
  const hasDist = Boolean(ctx.district && ctx.district.trim().length > 0);
  const hasName = Boolean(ctx.name && ctx.name.trim().length > 0);
  return hasId || hasDist || hasName;
}

/**
 * Determines whether a `TR-16` call must execute the 100% frozen canonical WMO `17116` (`100 m`)
 * code path (`bursa-tr` or legacy untagged Bursa center calls).
 */
function isFrozenCanonicalBursaCall(params: {
  effectiveProvince: ProvinceCode;
  lat: number;
  lon: number;
  elevationM?: number | null;
  id?: string | null;
  district?: string | null;
  name?: string | null;
  centerElevationM?: number | null;
  monthlyClimoOverride?: MonthlyClimatologyOverride | null;
}): boolean {
  if (params.effectiveProvince !== "TR-16") return false;
  if (params.monthlyClimoOverride) return false;

  const finiteElev =
    params.elevationM !== null &&
    params.elevationM !== undefined &&
    Number.isFinite(params.elevationM)
      ? params.elevationM
      : null;

  if (
    isCanonicalBursaWmoOrigin({
      id: params.id,
      name: params.name,
      district: params.district,
      lat: params.lat,
      lon: params.lon,
      elevation: finiteElev ?? 100
    })
  ) {
    return true;
  }

  // Legacy untagged synthetic column calls directly at WMO 17116 (40.2308, 29.0133)
  // or legacy v4 Bursa center pin (40.1885, 29.061 @ ~100 m) without district/id metadata
  if (!hasExplicitSubLocationMetadata(params) && params.centerElevationM === undefined) {
    if (
      haversineKm(
        params.lat,
        params.lon,
        BURSA_CANONICAL_WMO_17116.lat,
        BURSA_CANONICAL_WMO_17116.lon
      ) <= 0.5
    ) {
      return true;
    }
    const checkElev = finiteElev ?? 100;
    if (
      haversineKm(params.lat, params.lon, 40.1885, 29.061) <= 1.0 &&
      Math.abs(checkElev - 100) <= 15
    ) {
      return true;
    }
  }

  return false;
}

function extractValidMonthly12(
  ...candidates: Array<readonly number[] | undefined>
): readonly number[] | null {
  for (const arr of candidates) {
    if (
      Array.isArray(arr) &&
      arr.length === 12 &&
      arr.every((v) => typeof v === "number" && Number.isFinite(v))
    ) {
      return arr;
    }
  }
  return null;
}

/**
 * Full 3-Tier Altitude- & Maritimity-Aware Daily Climatology Diagnostics (`Days 8–30`):
 *  1. Canonical Bursa (`bursa-tr`, WMO 17116, `100 m`): 100% bit-identical frozen baseline.
 *  2. Other 18 Bursa Locations (`TR-16` districts + Cekirge + Uludag): `resolveBursaDistrictProfile`
 *     + `computeBursaDistrictDailyClimatology` + `-5.8 °C/km` daytime / `-4.8 °C/km` nighttime residual lapse.
 *  3. Other 80 Provinces + 956 Districts + 47 Summits (`TR-01..TR-81`) & `GLOBAL`:
 *     `TR81_HORIZON_CLIMATOLOGY_TABLE` + `-6.0 / -4.8 °C/km` altitude transport + coastal maritimity
 *     differential + `clamp(1 + 0.18 * dzKm, 0.75, 1.55)` orographic precipitation scaling.
 */
export function computeExtendedDailyClimatologyDiagnostics(
  params: {
    lat: number;
    lon: number;
    elevationM?: number;
    dateYmd: string;
    provinceCode?: ProvinceCode | null;
    id?: string | null;
    district?: string | null;
    name?: string | null;
    centerElevationM?: number | null;
    monthlyClimoOverride?: MonthlyClimatologyOverride | null;
  },
  context?: ExtendedHorizonLocationContext
): ExtendedDailyClimatologyDiagnostics {
  const lat = Number.isFinite(context?.lat) ? (context!.lat as number) : params.lat;
  const lon = Number.isFinite(context?.lon) ? (context!.lon as number) : params.lon;
  const rawElev =
    context?.elevationM !== undefined && context.elevationM !== null && Number.isFinite(context.elevationM)
      ? context.elevationM
      : params.elevationM;
  const rawCenterElev =
    context?.centerElevationM !== undefined &&
    context.centerElevationM !== null &&
    Number.isFinite(context.centerElevationM)
      ? context.centerElevationM
      : params.centerElevationM !== undefined &&
          params.centerElevationM !== null &&
          Number.isFinite(params.centerElevationM)
        ? params.centerElevationM
        : undefined;
  const id = context?.id ?? params.id;
  const district = context?.district ?? params.district;
  const name = context?.name ?? params.name;
  const override = context?.monthlyClimoOverride ?? params.monthlyClimoOverride ?? null;

  const doy = dayOfYearFromYmd(params.dateYmd);
  const effectiveProvince = resolveEffectiveHorizonProvince(
    lat,
    lon,
    context?.provinceCode ?? params.provinceCode
  );

  // 0. Explicit `monthlyClimoOverride` path (if caller supplies custom 12-month normals)
  if (override) {
    const high12 = extractValidMonthly12(
      override.meanHighC,
      override.tmaxC,
      override.monthlyMeanHighC
    );
    const low12 = extractValidMonthly12(
      override.meanLowC,
      override.tminC,
      override.monthlyMeanLowC
    );
    if (high12 && low12) {
      const precip12 = extractValidMonthly12(
        override.meanPrecipMm,
        override.precipMm,
        override.monthlyPrecipMm
      );
      const wetRaw12 = extractValidMonthly12(override.wetDayProb, override.wetDays);

      const refElevM =
        override.referenceElevationM !== undefined && Number.isFinite(override.referenceElevationM)
          ? override.referenceElevationM
          : rawCenterElev ?? (Number.isFinite(rawElev) ? (rawElev as number) : 100);
      const elevM = Number.isFinite(rawElev) ? (rawElev as number) : refElevM;
      const dzKm = (elevM - refElevM) / 1000;

      const baseMax = interpolateCyclicMonthly(high12, doy);
      const baseMin = interpolateCyclicMonthly(low12, doy);

      let deltaMaritimeMax = 0;
      let deltaMaritimeMin = 0;
      if (
        isTrProvinceCode(effectiveProvince) &&
        SEA_COASTAL_TR_PROVINCES.has(effectiveProvince)
      ) {
        const mTarget = computeTurkishSeaMaritimity(lat, lon, elevM, id, district, name);
        const mCenter =
          override.isCoastal !== undefined
            ? override.isCoastal
              ? 1
              : 0
            : mTarget;
        const mDelta = computeMaritimeThermalDelta({
          deltaMaritimity: mTarget - mCenter,
          lat,
          doy
        });
        deltaMaritimeMax = mDelta.deltaMaxC;
        deltaMaritimeMin = mDelta.deltaMinC;
      }

      const normalMaxC = Number((baseMax - 6.0 * dzKm + deltaMaritimeMax).toFixed(1));
      const rawMin = baseMin - 4.8 * dzKm + deltaMaritimeMin;
      const normalMinC = Number(Math.min(normalMaxC - 1.8, rawMin).toFixed(1));
      const normalMeanC = Number(((normalMaxC + normalMinC) * 0.5).toFixed(1));
      const oroPrecipScale = computeOrographicPrecipScale(dzKm);

      let dailyPrecipNormalMm = 1.5;
      if (precip12) {
        const dailyRates = precip12.map((mm, idx) => Math.max(0, mm) / AVG_MONTH_DAYS[idx]);
        dailyPrecipNormalMm = Number(
          (Math.max(0, interpolateCyclicMonthly(dailyRates, doy)) * oroPrecipScale).toFixed(2)
        );
      }

      let wetDayProbPct = 25;
      if (wetRaw12) {
        const maxVal = Math.max(...wetRaw12);
        const wetPct12 = wetRaw12.map((v, idx) =>
          maxVal <= 1.001
            ? clamp(v * 100, 0.5, 96)
            : maxVal <= 31.5 && override.wetDays
              ? clamp((v / AVG_MONTH_DAYS[idx]) * 100, 0.5, 96)
              : clamp(v > 1 ? (v <= 31 ? (v / AVG_MONTH_DAYS[idx]) * 100 : v) : v * 100, 0.5, 96)
        );
        const oroWetScale = clamp(1 + 0.08 * dzKm, 0.82, 1.24);
        wetDayProbPct = Number(
          clamp(interpolateCyclicMonthly(wetPct12, doy) * oroWetScale, 0.5, 96).toFixed(1)
        );
      }

      return {
        normalMaxC,
        normalMinC,
        normalMeanC,
        dailyPrecipNormalMm,
        wetDayProbPct,
        oroPrecipScale,
        referenceElevationM: refElevM,
        targetElevationM: elevM,
        dzKm,
        isCanonicalBursa: false
      };
    }
  }

  // 1. Tier 1 — Frozen Canonical Bursa WMO 17116 (`bursa-tr`, `100 m` — 100% bit-identical)
  if (
    isFrozenCanonicalBursaCall({
      effectiveProvince,
      lat,
      lon,
      elevationM: rawElev,
      id,
      district,
      name,
      centerElevationM: rawCenterElev,
      monthlyClimoOverride: override
    })
  ) {
    const elevM = Number.isFinite(rawElev) ? (rawElev as number) : 100;
    const baseMax100 = interpolateCyclicMonthly(BURSA_17116_TMAX_NORMALS_C, doy);
    const baseMin100 = interpolateCyclicMonthly(BURSA_17116_TMIN_NORMALS_C, doy);
    const dzKm = (elevM - 100) / 1000;
    const normalMaxC = Number((baseMax100 - 6.0 * dzKm).toFixed(1));
    const normalMinC = Number((baseMin100 - 5.1 * dzKm).toFixed(1));
    const bursaEntry = TR81_HORIZON_CLIMATOLOGY_TABLE["TR-16"];
    const dailyRates = bursaEntry.meanPrecipMm.map((mm, idx) => mm / AVG_MONTH_DAYS[idx]);
    const wetPct12 = bursaEntry.wetDayProb.map((p) => p * 100);
    const oroPrecipScale = computeOrographicPrecipScale(dzKm);
    return {
      normalMaxC,
      normalMinC,
      normalMeanC: Number(((normalMaxC + normalMinC) * 0.5).toFixed(1)),
      dailyPrecipNormalMm: Number(
        (Math.max(0, interpolateCyclicMonthly(dailyRates, doy)) * oroPrecipScale).toFixed(2)
      ),
      wetDayProbPct: Number(clamp(interpolateCyclicMonthly(wetPct12, doy), 0.5, 96).toFixed(1)),
      oroPrecipScale,
      referenceElevationM: 100,
      targetElevationM: elevM,
      dzKm,
      isCanonicalBursa: true
    };
  }

  // 2. Tier 2 — Bursa's Other 18 Points (`TR-16` 17 Districts + Cekirge + Uludag)
  if (effectiveProvince === "TR-16") {
    const profile = resolveBursaDistrictProfile({
      id,
      name,
      district,
      lat,
      lon,
      elevation: Number.isFinite(rawElev) ? (rawElev as number) : null
    });
    const elevM = Number.isFinite(rawElev) ? (rawElev as number) : profile.referenceElevationM;
    const baseDistrictClim = computeBursaDistrictDailyClimatology({
      profile,
      dateYmdOrDoy: doy,
      targetElevationM: profile.referenceElevationM
    });

    // Residual elevation offset relative to the district's own reference station (-5.8 / -4.8 °C/km)
    const dzDistrictKm = (elevM - profile.referenceElevationM) / 1000;
    const normalMaxC = Number((baseDistrictClim.normalMaxC - 5.8 * dzDistrictKm).toFixed(1));
    const rawDistrictMinC = baseDistrictClim.normalMinC - 4.8 * dzDistrictKm;
    const normalMinC = Number(Math.min(normalMaxC - 1.5, rawDistrictMinC).toFixed(1));
    const normalMeanC = Number(((normalMaxC + normalMinC) * 0.5).toFixed(1));

    const centerRefM = rawCenterElev ?? BURSA_CANONICAL_WMO_17116.elevationM;
    const dzCenterKm = (elevM - centerRefM) / 1000;
    const oroPrecipScale = computeOrographicPrecipScale(dzCenterKm);
    const residualOroFactor = computeOrographicPrecipScale(dzDistrictKm);
    const dailyPrecipNormalMm = Number(
      (baseDistrictClim.dailyPrecipNormalMm * residualOroFactor).toFixed(2)
    );
    const bursaWetPct12 = TR81_HORIZON_CLIMATOLOGY_TABLE["TR-16"].wetDayProb.map((p) => p * 100);
    const wetDayProbPct = Number(
      clamp(
        interpolateCyclicMonthly(bursaWetPct12, doy) * clamp(1 + 0.08 * dzCenterKm, 0.82, 1.24),
        0.5,
        96
      ).toFixed(1)
    );

    return {
      normalMaxC,
      normalMinC,
      normalMeanC,
      dailyPrecipNormalMm,
      wetDayProbPct,
      oroPrecipScale,
      referenceElevationM: profile.referenceElevationM,
      targetElevationM: elevM,
      dzKm: dzCenterKm,
      isCanonicalBursa: false
    };
  }

  // 3. Tier 3a — Other 80 Turkish Provinces + 956 Districts + 47 Summits (`TR-01..TR-81`, `!== "TR-16"`)
  if (isTrProvinceCode(effectiveProvince)) {
    const provEntry = TR81_HORIZON_CLIMATOLOGY_TABLE[effectiveProvince];
    const centerRefM = rawCenterElev ?? provEntry.centerElevationM;
    const elevM = Number.isFinite(rawElev) ? (rawElev as number) : centerRefM;
    const dzKm = (elevM - centerRefM) / 1000;

    const tMaxCenter = interpolateCyclicMonthly(provEntry.meanHighC, doy);
    const tMinCenter = interpolateCyclicMonthly(provEntry.meanLowC, doy);

    let deltaMaritimeMax = 0;
    let deltaMaritimeMin = 0;
    if (provEntry.hasSeaCoast) {
      const mTarget = computeTurkishSeaMaritimity(lat, lon, elevM, id, district, name);
      const mCenter = computeTurkishSeaMaritimity(
        provEntry.lat,
        provEntry.lon,
        centerRefM
      );
      const mDelta = computeMaritimeThermalDelta({
        deltaMaritimity: mTarget - mCenter,
        lat,
        doy
      });
      deltaMaritimeMax = mDelta.deltaMaxC;
      deltaMaritimeMin = mDelta.deltaMinC;
    }

    const rawMaxDist = tMaxCenter - 6.0 * dzKm + deltaMaritimeMax;
    const rawMinDist = tMinCenter - 4.8 * dzKm + deltaMaritimeMin;

    const normalMaxC = Number(rawMaxDist.toFixed(1));
    const normalMinC = Number(Math.min(normalMaxC - 1.8, rawMinDist).toFixed(1));
    const normalMeanC = Number(((normalMaxC + normalMinC) * 0.5).toFixed(1));

    const oroPrecipScale = computeOrographicPrecipScale(dzKm);
    const dailyPrecipRates = provEntry.meanPrecipMm.map((mm, idx) => mm / AVG_MONTH_DAYS[idx]);
    const baseDailyPrecipMm = Math.max(0, interpolateCyclicMonthly(dailyPrecipRates, doy));
    const dailyPrecipNormalMm = Number((baseDailyPrecipMm * oroPrecipScale).toFixed(2));

    const wetPct12 = provEntry.wetDayProb.map((p) => p * 100);
    const oroWetScale = clamp(1 + 0.08 * dzKm, 0.82, 1.24);
    const wetDayProbPct = Number(
      clamp(interpolateCyclicMonthly(wetPct12, doy) * oroWetScale, 0.5, 96).toFixed(1)
    );

    return {
      normalMaxC,
      normalMinC,
      normalMeanC,
      dailyPrecipNormalMm,
      wetDayProbPct,
      oroPrecipScale,
      referenceElevationM: centerRefM,
      targetElevationM: elevM,
      dzKm,
      isCanonicalBursa: false
    };
  }

  // 3b. `GLOBAL` Locations: Latitude, Hemisphere Phase & Altitude Harmonic Curve
  const elevM = Number.isFinite(rawElev) ? (rawElev as number) : 100;
  const centerRefM = rawCenterElev ?? 0;
  const absLat = Math.abs(lat);
  const peakSummerDoy = lat >= 0 ? 202 : 20; // ~July 21 NH, ~Jan 20 SH
  const seasonalPhase = Math.cos(((2 * Math.PI) / 365.25) * (doy - peakSummerDoy));

  // Sea-level annual mean & seasonal amplitude by latitude
  const seaLevelAnnualMean = 28.5 - 0.52 * absLat;
  const seasonalAmp = clamp(1.8 + 0.24 * absLat, 2.0, 15.5);
  const diurnalHalfSpan = clamp(5.2 - 0.03 * absLat, 3.2, 6.2);

  let normalMaxC: number;
  let normalMinC: number;
  let normalMeanC: number;
  if (rawCenterElev !== undefined) {
    const centerMeanC = seaLevelAnnualMean + seasonalAmp * seasonalPhase - 6.0 * (centerRefM / 1000);
    const dzGlobalKm = (elevM - centerRefM) / 1000;
    normalMaxC = Number((centerMeanC + diurnalHalfSpan - 6.0 * dzGlobalKm).toFixed(1));
    normalMinC = Number(
      Math.min(normalMaxC - 1.8, centerMeanC - diurnalHalfSpan - 4.8 * dzGlobalKm).toFixed(1)
    );
    normalMeanC = Number(((normalMaxC + normalMinC) * 0.5).toFixed(1));
  } else {
    const lapseShift = -6.0 * (elevM / 1000);
    const meanC = seaLevelAnnualMean + seasonalAmp * seasonalPhase + lapseShift;
    normalMaxC = Number((meanC + diurnalHalfSpan).toFixed(1));
    normalMinC = Number((meanC - diurnalHalfSpan).toFixed(1));
    normalMeanC = Number(meanC.toFixed(1));
  }

  const dzKm = (elevM - centerRefM) / 1000;
  const oroPrecipScale = computeOrographicPrecipScale(dzKm);
  return {
    normalMaxC,
    normalMinC,
    normalMeanC,
    dailyPrecipNormalMm: Number((2.0 * oroPrecipScale).toFixed(2)),
    wetDayProbPct: 28,
    oroPrecipScale,
    referenceElevationM: centerRefM,
    targetElevationM: elevM,
    dzKm,
    isCanonicalBursa: false
  };
}

/**
 * Computes daily climatological normal (`normalMaxC`, `normalMinC`, `normalMeanC`) for any date:
 *  - Canonical `bursa-tr` (`TR-16` WMO 17116, `100 m`): exact 1991–2020 normals (100% bit-identical).
 *  - Other 18 Bursa locations (`TR-16` districts + Cekirge + Uludag): district 12-month normals + `-5.8/-4.8 °C/km`.
 *  - Other 80 Turkish provinces + 956 districts + 47 summits (`TR-01..TR-81`): WMO/MGM 1991–2020 normals
 *    + `-6.0/-4.8 °C/km` altitude transport + coastal maritimity moderation.
 *  - `"GLOBAL"` locations: latitude, hemisphere phase, and elevation-adjusted harmonic seasonal curve.
 */
export function computeDailyClimatologyNormals(
  params: {
    lat: number;
    lon: number;
    elevationM?: number;
    dateYmd: string;
    provinceCode?: ProvinceCode | null;
    id?: string | null;
    district?: string | null;
    name?: string | null;
    centerElevationM?: number | null;
    monthlyClimoOverride?: MonthlyClimatologyOverride | null;
  },
  context?: ExtendedHorizonLocationContext
): DailyClimatologyNormal {
  const diag = computeExtendedDailyClimatologyDiagnostics(params, context);
  return {
    normalMaxC: diag.normalMaxC,
    normalMinC: diag.normalMinC,
    normalMeanC: diag.normalMeanC
  };
}

function diurnalClimatologyAtHour(
  normal: DailyClimatologyNormal,
  localHour: number
): number {
  // Minimum near 05:00 local, maximum near 15:00 local
  const h = ((localHour % 24) + 24) % 24;
  const wave = 0.5 * (1 - Math.cos(((h - 5) / 24) * 2 * Math.PI));
  return normal.normalMinC + (normal.normalMaxC - normal.normalMinC) * wave;
}

function weightedQuantilePairs(
  sorted: Array<{ v: number; w: number }>,
  q: number
): number {
  if (sorted.length === 0) return 0;
  const totalW = sorted.reduce((acc, p) => acc + p.w, 0);
  if (totalW <= 0) return sorted[Math.floor(sorted.length * q)]?.v ?? 0;
  const target = clamp(q, 0, 1) * totalW;
  let cum = 0;
  for (const item of sorted) {
    cum += item.w;
    if (cum >= target) return item.v;
  }
  return sorted[sorted.length - 1].v;
}

export interface ExtendedSynopticHourInput {
  leadHour: number;
  localHour: number;
  dateYmd: string;
  lat: number;
  lon: number;
  elevationM: number;
  provinceCode?: ProvinceCode | null;
  id?: string | null;
  district?: string | null;
  name?: string | null;
  centerElevationM?: number | null;
  monthlyClimoOverride?: MonthlyClimatologyOverride | null;
  tempSnapshot: HybridModelSnapshot;
  dewSnapshot: HybridModelSnapshot;
  pressSnapshot: HybridModelSnapshot;
  windSnapshot: HybridModelSnapshot;
  precipSnapshot: HybridModelSnapshot;
  mos: KalmanMosModel;
  bursaEmosCandidateC: number | null;
  ensembleTempRow: { values: number[]; weights: number[] } | null;
  ensemblePrecipValues: number[] | null;
  windowEnsembleWetProbsPct: number[];
  dProgDtTrendC: number;
  rawFallback: {
    tempC: number;
    dewC: number;
    pressHpa: number;
    windKmh: number;
    precipMm: number;
    popPct: number;
  };
}

export interface ExtendedSynopticHourOutput {
  temperatureC: number;
  tempP10C?: number;
  tempP90C?: number;
  dewPointC: number;
  pressureHpa: number;
  windSpeedKmh: number;
  precipitationMm: number;
  precipProbabilityPct: number;
  precipConsensus: PrecipitationConsensus;
  activeModelCount: number;
  ensembleMemberCount: number;
  confidencePct: number;
  bimodal: BimodalEnsembleClusterResult | null;
}

/**
 * Calibrates a single forecast hour in the Extended Synoptic Horizon (`+168h .. +360h`, Days 8–15):
 *  - Dynamically renormalizes weights across ONLY models that still emit non-null values at `leadHour`
 *  - Ramps AI+Physics Ensemble weight from `42%` (`+168h`) up to `78%` (`+360h`)
 *  - Preserves 100% bit-identical execution for canonical `bursa-tr` (`100 m`), while isolating
 *    high-altitude / coastal districts from plain-UHI leakage and scaling orographic QPF
 *  - Applies altitude- & maritimity-aware climatological shrinkage (`0% -> 12%`) and `±6h` windowed PM-QM.
 */
export function calibrateExtendedSynopticHour(
  input: ExtendedSynopticHourInput,
  context?: ExtendedHorizonLocationContext
): ExtendedSynopticHourOutput {
  const { leadHour, localHour } = input;
  const effLat = Number.isFinite(context?.lat) ? (context!.lat as number) : input.lat;
  const effLon = Number.isFinite(context?.lon) ? (context!.lon as number) : input.lon;
  const effElevM =
    context?.elevationM !== undefined && context.elevationM !== null && Number.isFinite(context.elevationM)
      ? context.elevationM
      : input.elevationM;
  const effId = context?.id ?? input.id;
  const effDistrict = context?.district ?? input.district;
  const effName = context?.name ?? input.name;
  const effCenterElevM = context?.centerElevationM ?? input.centerElevationM;
  const effOverride = context?.monthlyClimoOverride ?? input.monthlyClimoOverride;

  const bin = clamp(Math.floor((((localHour % 24) + 24) % 24) / 6), 0, 3);
  const persistDecay = Math.exp(-Math.max(0, leadHour) / 96);
  const diurnalDecay = Math.exp(-Math.max(0, leadHour) / 120);

  const fuseDynamicScalar = (
    snap: HybridModelSnapshot,
    domain: "temperature" | "pressure" | "wind",
    fallback: number,
    isDew = false
  ): { corrected: number; rawMean: number; count: number } => {
    const priors = EXTENDED_SYNOPTIC_PRIOR_WEIGHTS[domain];
    let corrNum = 0;
    let rawNum = 0;
    let wDen = 0;
    let count = 0;

    for (const k of CORE_MODEL_KEYS) {
      const val = snap[k];
      if (val === null || val === undefined || !Number.isFinite(val)) continue;
      // Even if a regional model happens to still emit near its boundary, give at least small positive weight
      const baseW = Math.max(0.03, priors[k] ?? 0.05);
      const biasProfile = input.mos.biases[k];
      let corr = val;
      if (isDew) {
        corr = val - biasProfile.dewKalmanBiasC * Math.exp(-leadHour / 48);
      } else if (domain === "temperature") {
        corr =
          val -
          (biasProfile.tempPersistentBiasC * persistDecay +
            0.55 * biasProfile.tempDiurnalBiasC[bin] * diurnalDecay);
      } else if (domain === "pressure") {
        corr = val - biasProfile.pressKalmanBiasHpa * Math.exp(-leadHour / 36);
      } else if (domain === "wind") {
        corr = Math.max(0, val - biasProfile.windKalmanBiasKmh * Math.exp(-leadHour / 24));
      }

      corrNum += corr * baseW;
      rawNum += val * baseW;
      wDen += baseW;
      count++;
    }

    if (wDen <= 0 || count === 0) {
      return { corrected: fallback, rawMean: fallback, count: 0 };
    }
    return {
      corrected: corrNum / wDen,
      rawMean: rawNum / wDen,
      count
    };
  };

  const detTemp = fuseDynamicScalar(
    input.tempSnapshot,
    "temperature",
    input.rawFallback.tempC
  );
  const detDew = fuseDynamicScalar(
    input.dewSnapshot,
    "temperature",
    input.rawFallback.dewC,
    true
  );
  const detPress = fuseDynamicScalar(
    input.pressSnapshot,
    "pressure",
    input.rawFallback.pressHpa
  );
  const detWind = fuseDynamicScalar(
    input.windSnapshot,
    "wind",
    input.rawFallback.windKmh
  );

  const effectiveProvince = resolveEffectiveHorizonProvince(
    effLat,
    effLon,
    context?.provinceCode ?? input.provinceCode
  );
  const climDiag = computeExtendedDailyClimatologyDiagnostics({
    lat: effLat,
    lon: effLon,
    elevationM: effElevM,
    dateYmd: input.dateYmd,
    provinceCode: effectiveProvince,
    id: effId,
    district: effDistrict,
    name: effName,
    centerElevationM: effCenterElevM,
    monthlyClimoOverride: effOverride
  });
  const isCanonicalBursa = climDiag.isCanonicalBursa;

  // Blend Bursa EMOS topographic/diurnal backbone with dynamically renormalized active-model consensus:
  //  - Canonical `bursa-tr` (`100 m`): 100% exact original blend weights (0.65 <=240h, 0.45 >240h).
  //  - Non-canonical `TR-16` districts / Uludag: spatial-hypsometric inner-ring decay `w_emos` prevents
  //    Osmangazi 100 m UHI EMOS or double-elevation cooling from contaminating mountain / outer-basin points.
  let safeBursaCandidateC: number | null = null;
  let bursaBackboneBlend = detTemp.corrected;

  if (
    effectiveProvince === "TR-16" &&
    input.bursaEmosCandidateC !== null &&
    Number.isFinite(input.bursaEmosCandidateC)
  ) {
    if (isCanonicalBursa) {
      safeBursaCandidateC = input.bursaEmosCandidateC;
      bursaBackboneBlend =
        leadHour <= 240
          ? 0.65 * safeBursaCandidateC + 0.35 * detTemp.corrected
          : 0.45 * safeBursaCandidateC + 0.55 * detTemp.corrected;
    } else {
      const dist17116Km = haversineKm(
        effLat,
        effLon,
        BURSA_CANONICAL_WMO_17116.lat,
        BURSA_CANONICAL_WMO_17116.lon
      );
      const dz17116M = Math.abs(effElevM - BURSA_CANONICAL_WMO_17116.elevationM);
      const wInnerRing = Math.exp(
        -Math.pow(dist17116Km / 36, 2) - Math.pow(dz17116M / 650, 2)
      );
      if (wInnerRing >= 0.08) {
        const guardedCandidate = clamp(
          input.bursaEmosCandidateC,
          detTemp.corrected - 3.6,
          detTemp.corrected + 3.6
        );
        const leadW = (leadHour <= 240 ? 0.65 : 0.45) * wInnerRing;
        safeBursaCandidateC = guardedCandidate;
        bursaBackboneBlend = leadW * guardedCandidate + (1 - leadW) * detTemp.corrected;
      }
    }
  }

  const localBiasShiftC = clamp(bursaBackboneBlend - detTemp.rawMean, -3.8, 3.8);

  let tempP10C: number | undefined;
  let tempP90C: number | undefined;
  let bimodalResult: BimodalEnsembleClusterResult | null = null;
  let ensMemberCount = 0;

  let candidateTempC = bursaBackboneBlend;

  if (input.ensembleTempRow && input.ensembleTempRow.values.length >= 12) {
    const { values, weights } = input.ensembleTempRow;
    ensMemberCount = values.length;
    const rawSorted = values
      .map((v, i) => ({ v, w: weights[i] ?? 1 }))
      .filter((p) => Number.isFinite(p.v) && p.w > 0)
      .sort((a, b) => a.v - b.v);

    if (rawSorted.length >= 12) {
      const ensRawP50 = weightedQuantilePairs(rawSorted, 0.5);
      const ensAlignedP50 = ensRawP50 + localBiasShiftC;

      // Lorenz chaos-aware ramp: 42% at +168h (Day 7) -> 78% at +360h (Day 15)
      const ensDominanceW = clamp(
        0.42 + ((leadHour - 168) / 192) * 0.36,
        0.42,
        0.78
      );
      const baseEnsembleBlended =
        (1 - ensDominanceW) * bursaBackboneBlend + ensDominanceW * ensAlignedP50;

      // Detect frontal airmass bifurcations across the 154–172 active members
      const cluster = resolveBimodalEnsembleCluster({
        leadHours: leadHour,
        emosTempC: baseEnsembleBlended,
        ensembleMembersC: values,
        ensembleWeights: weights,
        dProgDtTrendC: input.dProgDtTrendC
      });
      bimodalResult = cluster.isBimodal ? cluster : null;
      candidateTempC = cluster.adjustedTempC;

      const shiftFromRawEns = candidateTempC - ensRawP50;
      const rawP10 = weightedQuantilePairs(rawSorted, 0.1);
      const rawP90 = weightedQuantilePairs(rawSorted, 0.9);
      tempP10C = Number(Math.min(candidateTempC - 0.8, rawP10 + shiftFromRawEns).toFixed(1));
      tempP90C = Number(Math.max(candidateTempC + 0.8, rawP90 + shiftFromRawEns).toFixed(1));
    }
  }

  // Gentle climatological variance regularization (0% at +168h -> 12% at +360h)
  const climHourTempC = diurnalClimatologyAtHour(climDiag, localHour);
  const climShrinkW = clamp(((leadHour - 168) / 192) * 0.12, 0, 0.12);
  const finalTempC = Number(
    ((1 - climShrinkW) * candidateTempC + climShrinkW * climHourTempC).toFixed(2)
  );

  if (!isCanonicalBursa && tempP10C !== undefined && tempP90C !== undefined) {
    const climShift = finalTempC - candidateTempC;
    if (Math.abs(climShift) > 0.25) {
      tempP10C = Number(Math.min(finalTempC - 0.8, tempP10C + climShift).toFixed(1));
      tempP90C = Number(Math.max(finalTempC + 0.8, tempP90C + climShift).toFixed(1));
    }
  }

  // Windowed Synoptic Precipitation Calibration (±6h window PoP + PM-QM + Orographic QPF Scaling)
  const oroQpfScale = isCanonicalBursa ? 1.0 : climDiag.oroPrecipScale;

  const detPrecipVals = CORE_MODEL_KEYS.map((k) => input.precipSnapshot[k])
    .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
    .map((v) => Math.max(0, v))
    .sort((a, b) => a - b);

  const detAgreeing = detPrecipVals.filter((v) => v >= 0.15).length;
  const detTotal = detPrecipVals.length;
  const detWetPct = detTotal > 0 ? (detAgreeing / detTotal) * 100 : input.rawFallback.popPct;
  const detMedMm = detTotal > 0 ? quantileSorted(detPrecipVals, 0.5) : input.rawFallback.precipMm;

  const cleanEnsP = (input.ensemblePrecipValues ?? [])
    .filter((v) => Number.isFinite(v))
    .map((v) => Math.max(0, v))
    .sort((a, b) => a - b);

  const instantEnsPop =
    cleanEnsP.length >= 10
      ? (cleanEnsP.filter((v) => v >= 0.15).length / cleanEnsP.length) * 100
      : detWetPct;

  const winProbs =
    input.windowEnsembleWetProbsPct.length > 0
      ? input.windowEnsembleWetProbsPct
      : [instantEnsPop];
  const winMeanPop = winProbs.reduce((a, b) => a + b, 0) / winProbs.length;
  const winMaxPop = Math.max(...winProbs);

  // Blend instant + ±6h synoptic envelope so 6h frontal timing jitter doesn't erase real rain fronts
  const synopticPop = clamp(
    Math.round(0.46 * instantEnsPop + 0.34 * winMeanPop + 0.12 * winMaxPop + 0.08 * detWetPct),
    0,
    95
  );

  let finalPrecipMm = 0;
  if (synopticPop >= 26) {
    if (cleanEnsP.length >= 10) {
      const qTarget = clamp(0.54 + (synopticPop - 26) * 0.0045, 0.54, 0.84);
      const epsQpf = quantileSorted(cleanEnsP, qTarget);
      const scale = clamp((synopticPop - 18) / 48, 0.25, 1.0);
      const baseQpf = scale * (0.72 * epsQpf + 0.28 * detMedMm);
      finalPrecipMm = Number(
        Math.max(0, isCanonicalBursa ? baseQpf : baseQpf * oroQpfScale).toFixed(2)
      );
    } else {
      finalPrecipMm = Number(
        Math.max(0, isCanonicalBursa ? detMedMm : detMedMm * oroQpfScale).toFixed(2)
      );
    }
    if (finalPrecipMm < 0.12 && synopticPop < 45) {
      finalPrecipMm = 0;
    }
  }

  const p10Mm =
    cleanEnsP.length >= 10
      ? Number((quantileSorted(cleanEnsP, 0.1) * oroQpfScale).toFixed(1))
      : 0;
  const p50Mm =
    cleanEnsP.length >= 10
      ? Number((quantileSorted(cleanEnsP, 0.5) * oroQpfScale).toFixed(1))
      : Number((detMedMm * oroQpfScale).toFixed(1));
  const p90Mm =
    cleanEnsP.length >= 10
      ? Number((quantileSorted(cleanEnsP, 0.9) * oroQpfScale).toFixed(1))
      : detPrecipVals.length > 0
        ? Number((detPrecipVals[detPrecipVals.length - 1] * oroQpfScale).toFixed(1))
        : 0;

  const epsIqrC =
    tempP10C !== undefined && tempP90C !== undefined
      ? Math.max(0, (tempP90C - tempP10C) * 0.52)
      : null;
  const calibratedTempSpreadC = computeCalibratedWeightedSpread({
    snapshot: input.tempSnapshot,
    weights: EXTENDED_SYNOPTIC_PRIOR_WEIGHTS.temperature,
    biases: Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [
        k,
        input.mos.biases[k].tempPersistentBiasC * persistDecay +
          0.6 * input.mos.biases[k].tempDiurnalBiasC[bin] * diurnalDecay
      ])
    ),
    ensembleIqr: epsIqrC
  });
  const calibratedPressSpreadHpa = computeCalibratedWeightedSpread({
    snapshot: input.pressSnapshot,
    weights: EXTENDED_SYNOPTIC_PRIOR_WEIGHTS.pressure
  });
  const bestUbRmse = CORE_MODEL_KEYS.reduce<number | null>((best, k) => {
    const r = input.mos.biases[k].tempUbRmseC;
    if (r === null || !Number.isFinite(r)) return best;
    return best === null ? r : Math.min(best, r);
  }, null);

  const confidencePct = computeIntrinsicAccuracyIndex({
    leadHours: leadHour,
    activeModelCount: Math.max(1, detTemp.count),
    ensembleMemberCount: ensMemberCount,
    verificationMode: input.mos.report.mode,
    verifiedStationCount: input.mos.summary.stationCount,
    matchedVerificationHours: input.mos.report.matchedHours,
    nowcastKalmanGain: input.mos.summary.nowcastKalmanGain,
    bestTempUbRmseC: bestUbRmse,
    isBursaEmosActive: safeBursaCandidateC !== null,
    calibratedTempSpreadC,
    calibratedPressureSpreadHpa: calibratedPressSpreadHpa,
    wetModelFraction: detTotal > 0 ? detAgreeing / detTotal : null,
    precipProbPct: synopticPop,
    precipSpreadMmHr: Math.max(0, p90Mm - p10Mm),
    bimodalSeparationC: bimodalResult?.isBimodal ? bimodalResult.separationC : 0
  }).totalPct;

  return {
    temperatureC: finalTempC,
    tempP10C,
    tempP90C,
    dewPointC: Number(Math.min(finalTempC, detDew.corrected).toFixed(1)),
    pressureHpa: Number(detPress.corrected.toFixed(1)),
    windSpeedKmh: Number(Math.max(0, detWind.corrected).toFixed(1)),
    precipitationMm: finalPrecipMm,
    precipProbabilityPct: synopticPop,
    precipConsensus: {
      agreeingModels: detAgreeing,
      totalModels: detTotal,
      minMm:
        detPrecipVals.length > 0
          ? Number((detPrecipVals[0] * oroQpfScale).toFixed(1))
          : 0,
      medianMm: Number((detMedMm * oroQpfScale).toFixed(1)),
      maxMm:
        detPrecipVals.length > 0
          ? Number((detPrecipVals[detPrecipVals.length - 1] * oroQpfScale).toFixed(1))
          : 0,
      p10Mm,
      p50Mm,
      p90Mm,
      heavyProbPct:
        cleanEnsP.length >= 10
          ? Math.round(
              (cleanEnsP.filter((v) => v * oroQpfScale >= 5).length / cleanEnsP.length) * 100
            )
          : 0,
      extremeProbPct:
        cleanEnsP.length >= 10
          ? Math.round(
              (cleanEnsP.filter((v) => v * oroQpfScale >= 15).length / cleanEnsP.length) * 100
            )
          : 0,
      ensembleMembers: cleanEnsP.length
    },
    activeModelCount: Math.max(1, detTemp.count),
    ensembleMemberCount: ensMemberCount,
    confidencePct,
    bimodal: bimodalResult
  };
}

export function summarizeDailyBimodalSplits(
  splits: Array<BimodalEnsembleClusterResult | null | undefined>
): DailyBimodalSplit | null {
  const valid = splits.filter(
    (s): s is BimodalEnsembleClusterResult => Boolean(s && s.isBimodal)
  );
  if (valid.length < 3) return null;

  let peak = valid[0];
  for (const item of valid) {
    if (item.separationC > peak.separationC) peak = item;
  }
  const distToWarm = Math.abs(peak.adjustedTempC - peak.warmModeC);
  const distToCold = Math.abs(peak.adjustedTempC - peak.coldModeC);
  return {
    coldModeC: Math.round(peak.coldModeC * 10) / 10,
    warmModeC: Math.round(peak.warmModeC * 10) / 10,
    winningMode: distToWarm <= distToCold ? "warm" : "cold",
    winningWeightPct: Math.round(peak.winningClusterWeight * 100),
    separationC: Math.round(peak.separationC * 10) / 10
  };
}

// ============================================================================
// SUBSEASONAL (DAYS 16–30) 52-MEMBER GEFSv12 + ECCC GEPS PROBABILISTIC ENGINE
// ============================================================================

export interface RawSubseasonalDailyPayload {
  fetchedAt: string;
  dates: string[];
  maxCols: Array<{ values: Array<number | null>; weight: number }>;
  minCols: Array<{ values: Array<number | null>; weight: number }>;
  precipCols: Array<Array<number | null>>;
}

type SubseasonalCacheItem = {
  payload: RawSubseasonalDailyPayload;
  expiresAtMs: number;
  staleUntilMs: number;
};

const subseasonalCache = new Map<string, SubseasonalCacheItem>();
const SUBSEASONAL_TTL_MS = 60 * 60 * 1000; // 60 minutes (subseasonal runs update 1–4x/day)
const SUBSEASONAL_STALE_MS = 48 * 60 * 60 * 1000; // 48 hours stale fallback

export function resetSubseasonalCacheForTests(): void {
  subseasonalCache.clear();
}

export async function fetchRawSubseasonalEnsemble(params: {
  lat: number;
  lon: number;
  elevationM?: number;
  provinceCode?: ProvinceCode | null;
  id?: string | null;
  district?: string | null;
  timeoutMs?: number;
  bypassCache?: boolean;
}): Promise<RawSubseasonalDailyPayload | null> {
  const elevSuffix =
    params.elevationM !== undefined && Number.isFinite(params.elevationM)
      ? `:${Math.round(params.elevationM)}`
      : "";
  const provPrefix =
    params.provinceCode && isValidProvinceCode(params.provinceCode)
      ? `${params.provinceCode}:`
      : "";
  const key = `${provPrefix}${params.lat.toFixed(3)},${params.lon.toFixed(3)}${elevSuffix}`;
  const nowMs = Date.now();
  const cached = subseasonalCache.get(key);
  if (!params.bypassCache && cached && cached.expiresAtMs > nowMs) {
    return cached.payload;
  }

  try {
    const url = new URL("https://ensemble-api.open-meteo.com/v1/ensemble");
    url.searchParams.set("latitude", params.lat.toFixed(4));
    url.searchParams.set("longitude", params.lon.toFixed(4));
    if (params.elevationM !== undefined && Number.isFinite(params.elevationM)) {
      url.searchParams.set("elevation", String(Math.round(params.elevationM)));
    }
    url.searchParams.set("forecast_days", "31");
    url.searchParams.set("timezone", "auto");
    url.searchParams.set("models", "gfs_seamless,gem_global");
    url.searchParams.set(
      "daily",
      "temperature_2m_max,temperature_2m_min,precipitation_sum"
    );

    const effectiveSubUrl = rewriteOpenMeteoUrlForApiKey(url.toString());
    if (getOpenMeteoCircuitRemainingMs(effectiveSubUrl, nowMs) > 0) {
      if (cached && cached.staleUntilMs > nowMs) return cached.payload;
      return null;
    }

    const res = await fetch(effectiveSubUrl, {
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": ATMOS_HTTP_USER_AGENT },
      signal: AbortSignal.timeout(Math.min(5500, params.timeoutMs ?? 5200))
    });

    if (!res.ok) {
      if (res.status === 429) {
        const raMs = parseOpenMeteoRetryAfterMs(
          res.headers?.get?.("retry-after"),
          nowMs
        );
        tripOpenMeteoHostCircuit(effectiveSubUrl, raMs, nowMs);
      }
      if (res.status === 429 || res.status >= 500) {
        await logOpenMeteoUpstreamFailure(effectiveSubUrl, res);
      }
      if (cached && cached.staleUntilMs > nowMs) return cached.payload;
      return null;
    }
    clearOpenMeteoHostCircuit(effectiveSubUrl);

    const json = (await res.json()) as {
      daily?: Record<string, unknown>;
    };
    const daily = json?.daily;
    const dates = Array.isArray(daily?.time) ? (daily.time as string[]) : [];
    if (!daily || dates.length < 18) {
      if (cached && cached.staleUntilMs > nowMs) return cached.payload;
      return null;
    }

    const maxCols: Array<{ values: Array<number | null>; weight: number }> = [];
    const minCols: Array<{ values: Array<number | null>; weight: number }> = [];
    const precipCols: Array<Array<number | null>> = [];

    for (const [colKey, colVal] of Object.entries(daily)) {
      if (!Array.isArray(colVal)) continue;
      const w = colKey.includes("gem_global") ? 1.06 : 0.96;
      if (colKey.startsWith("temperature_2m_max_")) {
        maxCols.push({ values: colVal as Array<number | null>, weight: w });
      } else if (colKey.startsWith("temperature_2m_min_")) {
        minCols.push({ values: colVal as Array<number | null>, weight: w });
      } else if (colKey.startsWith("precipitation_sum_")) {
        precipCols.push(colVal as Array<number | null>);
      }
    }

    if (maxCols.length < 8 || minCols.length < 8) {
      if (cached && cached.staleUntilMs > nowMs) return cached.payload;
      return null;
    }

    const payload: RawSubseasonalDailyPayload = {
      fetchedAt: new Date(nowMs).toISOString(),
      dates,
      maxCols,
      minCols,
      precipCols
    };

    subseasonalCache.set(key, {
      payload,
      expiresAtMs: nowMs + SUBSEASONAL_TTL_MS,
      staleUntilMs: nowMs + SUBSEASONAL_STALE_MS
    });
    return payload;
  } catch {
    if (cached && cached.staleUntilMs > nowMs) {
      return cached.payload;
    }
    return null;
  }
}

function formatDayMonthTr(dateYmd: string): string {
  const monthIdx = Number(dateYmd.slice(5, 7)) - 1;
  const dayNum = Number(dateYmd.slice(8, 10));
  const mLabel = MONTH_NAMES_SHORT_TR[monthIdx] ?? dateYmd.slice(5, 7);
  const d = new Date(`${dateYmd}T12:00:00Z`);
  const dow = Number.isFinite(d.getTime()) ? DAY_NAMES_TR[d.getUTCDay()] : "";
  return `${dayNum} ${mLabel}${dow ? ` ${dow}` : ""}`;
}

function formatShortRangeTr(startYmd: string, endYmd: string): string {
  const sDay = Number(startYmd.slice(8, 10));
  const sMonth = MONTH_NAMES_SHORT_TR[Number(startYmd.slice(5, 7)) - 1] ?? "";
  const eDay = Number(endYmd.slice(8, 10));
  const eMonth = MONTH_NAMES_SHORT_TR[Number(endYmd.slice(5, 7)) - 1] ?? "";
  return sMonth === eMonth ? `${sDay}–${eDay} ${sMonth}` : `${sDay} ${sMonth} – ${eDay} ${eMonth}`;
}

/**
 * Alt-mevsimsel hafta özet metnini seçili birim sistemine (`metric` / `imperial`) göre biçimlendirir;
 * `wk.summaryNoteTr` alanını değiştirmeden anomali farkını `formatTempDelta` (`1.8 * ΔT`, `+32` yok!) ile üretir.
 */
export function formatSubseasonalWeekNoteTr(
  wk: SubseasonalWeekSummary,
  unit: UnitSystem = "metric"
): string {
  if (unit === "metric" && wk.summaryNoteTr) {
    return wk.summaryNoteTr;
  }

  if (wk.summaryNoteTr && wk.summaryNoteTr.includes("°C")) {
    return wk.summaryNoteTr.replace(
      /([+-]?\d+(?:\.\d+)?)\s*°C/g,
      (_full, rawNumStr: string) => {
        const parsed = Number(rawNumStr);
        const deltaC =
          Math.abs(parsed - wk.meanAnomalyC) < 0.05 ? wk.meanAnomalyC : parsed;
        return formatTempDelta(deltaC, unit, {
          decimals: 1,
          signed: true,
          showUnit: true
        });
      }
    );
  }

  const anomLabel = formatTempDelta(wk.meanAnomalyC, unit, {
    decimals: 1,
    signed: true,
    showUnit: true
  });
  if (wk.meanAnomalyC >= 1.8) {
    return `Mevsim normallerinin ortalama ${anomLabel} üzerinde ılık hava kütlesi olasılığı önde; ~${wk.wetDaysExpected} yağışlı gün sinyali.`;
  }
  if (wk.meanAnomalyC <= -1.8) {
    return `Mevsim normallerinin ${anomLabel} altında serin/soğuk salınım sinyali; ~${wk.wetDaysExpected} yağışlı gün olasılığı.`;
  }
  return `Sıcaklıklar mevsim normalleri bandında (${anomLabel} sapma); dönemde ~${wk.wetDaysExpected} gün yağış geçişi bekleniyor.`;
}

/**
 * Calibrates Days 16–30 (`SubseasonalOutlookBundle`) by stitching the 52-member
 * `GEFSv12 + GEPS` ensemble onto our calibrated `daily[0..6]` baseline (removing local
 * coarse-grid orographic/coastal bias) and computing anomalies relative to altitude- &
 * maritimity-aware local seasonal normals.
 */
export function buildCalibratedSubseasonalOutlook(
  params: {
    raw: RawSubseasonalDailyPayload | null;
    calibratedDaily: DailyPoint[];
    lat: number;
    lon: number;
    elevationM: number;
    provinceCode?: ProvinceCode | null;
    id?: string | null;
    district?: string | null;
    name?: string | null;
    centerElevationM?: number | null;
    monthlyClimoOverride?: MonthlyClimatologyOverride | null;
  },
  context?: ExtendedHorizonLocationContext
): SubseasonalOutlookBundle | null {
  const { raw, calibratedDaily } = params;
  if (!raw || raw.dates.length < 18 || calibratedDaily.length < 7) {
    return null;
  }

  const effLat = Number.isFinite(context?.lat) ? (context!.lat as number) : params.lat;
  const effLon = Number.isFinite(context?.lon) ? (context!.lon as number) : params.lon;
  const effElevM =
    context?.elevationM !== undefined && context.elevationM !== null && Number.isFinite(context.elevationM)
      ? context.elevationM
      : params.elevationM;
  const effId = context?.id ?? params.id;
  const effDistrict = context?.district ?? params.district;
  const effName = context?.name ?? params.name;
  const effCenterElevM = context?.centerElevationM ?? params.centerElevationM;
  const effOverride = context?.monthlyClimoOverride ?? params.monthlyClimoOverride;

  const effectiveProvince = resolveEffectiveHorizonProvince(
    effLat,
    effLon,
    context?.provinceCode ?? params.provinceCode
  );
  const anchorClim = computeExtendedDailyClimatologyDiagnostics({
    lat: effLat,
    lon: effLon,
    elevationM: effElevM,
    dateYmd: calibratedDaily[0]?.date ?? raw.dates[0],
    provinceCode: effectiveProvince,
    id: effId,
    district: effDistrict,
    name: effName,
    centerElevationM: effCenterElevM,
    monthlyClimoOverride: effOverride
  });
  const isCanonicalBursa = anchorClim.isCanonicalBursa;

  const dateToIdx = new Map<string, number>();
  raw.dates.forEach((d, idx) => dateToIdx.set(d, idx));

  const readWeightedRow = (
    cols: Array<{ values: Array<number | null>; weight: number }>,
    idx: number
  ): Array<{ v: number; w: number }> => {
    const out: Array<{ v: number; w: number }> = [];
    for (const c of cols) {
      const val = c.values[idx];
      if (typeof val === "number" && Number.isFinite(val)) {
        out.push({ v: val, w: c.weight });
      }
    }
    return out.sort((a, b) => a.v - b.v);
  };

  // 1. Measure local coarse-grid bias over Days 1..7 (`calibratedDaily[0..6]`) for seamless stitching!
  const maxDeltas: number[] = [];
  const minDeltas: number[] = [];
  for (let i = 0; i < Math.min(7, calibratedDaily.length); i++) {
    const refDay = calibratedDaily[i];
    const rIdx = dateToIdx.get(refDay.date);
    if (rIdx === undefined) continue;
    const maxRow = readWeightedRow(raw.maxCols, rIdx);
    const minRow = readWeightedRow(raw.minCols, rIdx);
    if (maxRow.length >= 8) {
      maxDeltas.push(refDay.tempMax - weightedQuantilePairs(maxRow, 0.5));
    }
    if (minRow.length >= 8) {
      minDeltas.push(refDay.tempMin - weightedQuantilePairs(minRow, 0.5));
    }
  }

  const meanTrimmed = (arr: number[]): number => {
    if (arr.length === 0) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    if (sorted.length >= 5) {
      const inner = sorted.slice(1, -1);
      return inner.reduce((a, b) => a + b, 0) / inner.length;
    }
    return sorted.reduce((a, b) => a + b, 0) / sorted.length;
  };

  // Relief-aware stitch cap: canonical Bursa stays locked at ±5.5°C, while high peaks
  // (e.g. Uludag 1850 m, Erciyes 2215 m, Ovit 2640 m) and deep coastal drops (Mugla -> Bodrum)
  // allow full coarse-orography step removal without clipping.
  const stitchBiasCapC = isCanonicalBursa
    ? 5.5
    : 5.5 + Math.min(9.5, Math.abs(anchorClim.dzKm) * 6.0);

  const biasShiftMaxC = Number(clamp(meanTrimmed(maxDeltas), -stitchBiasCapC, stitchBiasCapC).toFixed(2));
  const biasShiftMinC = Number(clamp(meanTrimmed(minDeltas), -stitchBiasCapC, stitchBiasCapC).toFixed(2));

  // 2. Build calibrated SubseasonalDayPoint entries strictly AFTER `calibratedDaily` ends (Days 16..30)
  const lastSynopticDate = calibratedDaily[calibratedDaily.length - 1]?.date ?? "";
  const days: SubseasonalDayPoint[] = [];
  let maxMembersObserved = 0;

  for (let idx = 0; idx < raw.dates.length; idx++) {
    const dateStr = raw.dates[idx];
    if (dateStr <= lastSynopticDate) continue;
    if (days.length >= 15) break; // Cap cleanly at Day 30 (15 synoptic + 15 subseasonal = 30 total days)

    const maxRow = readWeightedRow(raw.maxCols, idx);
    const minRow = readWeightedRow(raw.minCols, idx);
    if (maxRow.length < 8 || minRow.length < 8) continue;

    maxMembersObserved = Math.max(maxMembersObserved, maxRow.length);
    const normal = computeExtendedDailyClimatologyDiagnostics({
      lat: effLat,
      lon: effLon,
      elevationM: effElevM,
      dateYmd: dateStr,
      provinceCode: effectiveProvince,
      id: effId,
      district: effDistrict,
      name: effName,
      centerElevationM: effCenterElevM,
      monthlyClimoOverride: effOverride
    });

    const subDayOffset = days.length; // 0..14 -> Day 16..30
    const weekIndex: 3 | 4 = subDayOffset < 7 ? 3 : 4;
    // Progressive climatological shrinkage in Week 3–4 (15% at Day 16 -> 32% at Day 30)
    const climW = clamp(0.15 + (subDayOffset / 14) * 0.17, 0.15, 0.32);

    const stitchMax = (q: number) => {
      const rawQ = weightedQuantilePairs(maxRow, q) + biasShiftMaxC;
      return rawQ * (1 - climW) + (normal.normalMaxC + (q - 0.5) * 4.2) * climW;
    };
    const stitchMin = (q: number) => {
      const rawQ = weightedQuantilePairs(minRow, q) + biasShiftMinC;
      return rawQ * (1 - climW) + (normal.normalMinC + (q - 0.5) * 3.6) * climW;
    };

    const tempMaxP10 = Math.round(stitchMax(0.1) * 10) / 10;
    const tempMaxP25 = Math.round(stitchMax(0.25) * 10) / 10;
    const tempMaxP50 = Math.round(stitchMax(0.5) * 10) / 10;
    const tempMaxP75 = Math.round(stitchMax(0.75) * 10) / 10;
    const tempMaxP90 = Math.round(stitchMax(0.9) * 10) / 10;

    let tempMinP25 = Math.round(stitchMin(0.25) * 10) / 10;
    let tempMinP50 = Math.round(stitchMin(0.5) * 10) / 10;
    let tempMinP75 = Math.round(stitchMin(0.75) * 10) / 10;
    if (tempMinP50 > tempMaxP50 - 1.5) {
      tempMinP50 = Number((tempMaxP50 - 2.5).toFixed(1));
      tempMinP25 = Math.min(tempMinP25, Number((tempMinP50 - 1.2).toFixed(1)));
      tempMinP75 = Math.min(tempMaxP50 - 0.8, Number((tempMinP50 + 1.2).toFixed(1)));
    }

    const dayMeanP50 = 0.5 * (tempMaxP50 + tempMinP50);
    const anomalyC = Number((dayMeanP50 - normal.normalMeanC).toFixed(1));

    const oroQpfScale = isCanonicalBursa ? 1.0 : normal.oroPrecipScale;
    const precipVals = raw.precipCols
      .map((col) => col[idx])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      .map((v) => Math.max(0, isCanonicalBursa ? v : v * oroQpfScale))
      .sort((a, b) => a - b);

    const wetMembers = precipVals.filter((v) => v >= 1.0).length;
    const wetProbPct =
      precipVals.length > 0
        ? clamp(Math.round((wetMembers / precipVals.length) * 100), 5, 90)
        : 25;
    const precipP50Mm =
      precipVals.length > 0 ? Number(quantileSorted(precipVals, 0.5).toFixed(1)) : 0;
    const precipP90Mm =
      precipVals.length > 0 ? Number(quantileSorted(precipVals, 0.9).toFixed(1)) : 0;

    let weatherCode = 2;
    if (wetProbPct >= 55) {
      weatherCode = tempMaxP50 <= 2.0 ? 71 : 61;
    } else if (wetProbPct >= 38) {
      weatherCode = 3;
    } else if (wetProbPct <= 20) {
      weatherCode = 1;
    }

    const regimeTagTr =
      anomalyC >= 2.0
        ? wetProbPct >= 45
          ? "Ilık & Cepheli"
          : "Normallerin Üzerinde Ilık"
        : anomalyC <= -2.0
          ? wetProbPct >= 45
            ? tempMaxP50 <= 3
              ? "Soğuk & Kar İhtimali"
              : "Soğuk & Yağışlı"
            : "Normallerin Altında Serin"
          : wetProbPct >= 48
            ? "Yağışlı Sinoptik Eğilim"
            : "Mevsim Normalleri Civarı";

    const iqrMax = Math.max(0, tempMaxP75 - tempMaxP25);
    const subLeadHours = (15 + subDayOffset) * 24;
    const confidencePct = computeIntrinsicAccuracyIndex({
      leadHours: subLeadHours,
      activeModelCount: 2,
      ensembleMemberCount: maxRow.length,
      verificationMode: "wmo-prior",
      calibratedTempSpreadC: iqrMax * 1.35,
      precipProbPct: wetProbPct,
      precipSpreadMmHr: Math.max(0, precipP90Mm - precipP50Mm) / 6
    }).totalPct;

    // Subseasonal probabilistic snow diagnostics (52-member thermal cold-tail x precipitation corridor)
    const memberColdCount = minRow.filter((m, mIdx) => {
      const mx = maxRow[Math.min(mIdx, maxRow.length - 1)]?.v ?? tempMaxP50;
      const stitchedMaxM = isCanonicalBursa
        ? mx + biasShiftMaxC
        : (mx + biasShiftMaxC) * (1 - climW) + normal.normalMaxC * climW;
      const stitchedMinM = isCanonicalBursa
        ? m.v + biasShiftMinC
        : (m.v + biasShiftMinC) * (1 - climW) + normal.normalMinC * climW;
      const stitchedMean = 0.5 * (stitchedMaxM + stitchedMinM);
      return stitchedMean <= 2.4 || stitchedMinM <= 0.4;
    }).length;
    const coldMemberFrac = minRow.length > 0 ? memberColdCount / minRow.length : 0;
    const snowProbPct = Math.round(
      clamp((wetProbPct / 100) * coldMemberFrac * 100, 0, 88)
    );

    const p50SnowSlr = dayMeanP50 <= -1.5 ? 13.0 : dayMeanP50 <= 1.2 ? 9.5 : dayMeanP50 <= 2.6 ? 5.5 : 0;
    const p10MeanCold = 0.5 * (tempMaxP10 + (tempMinP25 - 1.1));
    const p90SnowSlr = p10MeanCold <= -2.0 ? 14.2 : p10MeanCold <= 1.2 ? 10.2 : p10MeanCold <= 2.8 ? 6.0 : 0;

    const airSnowP50Cm =
      snowProbPct >= 10 && p50SnowSlr > 0
        ? Number((precipP50Mm * clamp((2.8 - dayMeanP50) / 3.2, 0.12, 1) * (p50SnowSlr / 10)).toFixed(1))
        : 0;
    const airSnowP90Cm =
      snowProbPct >= 8 && p90SnowSlr > 0
        ? Number(
            Math.max(
              airSnowP50Cm,
              precipP90Mm * clamp((3.0 - p10MeanCold) / 3.4, 0.15, 1) * (p90SnowSlr / 10) * Math.min(1, coldMemberFrac * 1.45)
            ).toFixed(1)
          )
        : 0;

    const subGroundStickP50 = dayMeanP50 <= 0.2 ? 0.76 : dayMeanP50 <= 1.6 ? 0.42 : 0.12;
    const subGroundStickP90 = p10MeanCold <= 0.0 ? 0.82 : p10MeanCold <= 1.6 ? 0.48 : 0.18;
    const groundSnowP50Cm = Number((airSnowP50Cm * subGroundStickP50).toFixed(1));
    const groundSnowP90Cm = Number(Math.max(groundSnowP50Cm, airSnowP90Cm * subGroundStickP90).toFixed(1));
    const estSnowLineM = Math.max(
      0,
      Math.round((effElevM ?? 100) + (dayMeanP50 - 0.8) / 0.006)
    );

    days.push({
      date: dateStr,
      dayLabel: formatDayMonthTr(dateStr),
      weekIndex,
      tempMaxP10,
      tempMaxP25,
      tempMaxP50,
      tempMaxP75,
      tempMaxP90,
      tempMinP25,
      tempMinP50,
      tempMinP75,
      tempNormalMax: normal.normalMaxC,
      tempNormalMin: normal.normalMinC,
      anomalyC,
      wetProbPct,
      precipP50Mm,
      precipP90Mm,
      snowProbPct,
      airSnowP50Cm,
      airSnowP90Cm,
      groundSnowP50Cm,
      groundSnowP90Cm,
      estSnowLineM,
      confidencePct,
      ensembleMembers: maxRow.length,
      weatherCode: snowProbPct >= 42 && weatherCode === 61 ? 71 : weatherCode,
      regimeTagTr
    });
  }

  if (days.length === 0) return null;

  const buildWeekCard = (wIdx: 3 | 4): SubseasonalWeekSummary | null => {
    const slice = days.filter((d) => d.weekIndex === wIdx);
    if (slice.length === 0) return null;

    const meanAnomalyC = Number(
      (slice.reduce((a, d) => a + d.anomalyC, 0) / slice.length).toFixed(1)
    );
    const minMaxP25 = Math.round(Math.min(...slice.map((d) => d.tempMaxP25)));
    const maxMaxP75 = Math.round(Math.max(...slice.map((d) => d.tempMaxP75)));
    const minMinP25 = Math.round(Math.min(...slice.map((d) => d.tempMinP25)));
    const maxMinP75 = Math.round(Math.max(...slice.map((d) => d.tempMinP75)));
    const meanWetProbPct = Math.round(
      slice.reduce((a, d) => a + d.wetProbPct, 0) / slice.length
    );
    const wetDaysExpected = Math.max(
      0,
      Math.min(slice.length, Math.round((meanWetProbPct / 100) * slice.length))
    );
    const confidencePct = Math.round(
      slice.reduce((a, d) => a + d.confidencePct, 0) / slice.length
    );

    const dominantRegimeTr =
      meanAnomalyC >= 1.8
        ? "Sıcak / Sırt Baskın Rejim"
        : meanAnomalyC <= -1.8
          ? "Soğuk Oluk / Kuzeyli Akış"
          : meanWetProbPct >= 46
            ? "Aktif Cephe Geçişleri"
            : "Dengeli Mevsimsel Akış";

    const anomSign = meanAnomalyC > 0 ? `+${meanAnomalyC}` : `${meanAnomalyC}`;
    const summaryNoteTr =
      meanAnomalyC >= 1.8
        ? `Mevsim normallerinin ortalama ${anomSign}°C üzerinde ılık hava kütlesi olasılığı önde; ~${wetDaysExpected} yağışlı gün sinyali.`
        : meanAnomalyC <= -1.8
          ? `Mevsim normallerinin ${anomSign}°C altında serin/soğuk salınım sinyali; ~${wetDaysExpected} yağışlı gün olasılığı.`
          : `Sıcaklıklar mevsim normalleri bandında (${anomSign}°C sapma); dönemde ~${wetDaysExpected} gün yağış geçişi bekleniyor.`;

    return {
      weekIndex: wIdx,
      titleTr: wIdx === 3 ? "3. Hafta Sinoptik Eğilim" : "4. Hafta Alt-Mevsimsel Eğilim",
      dateRangeTr: formatShortRangeTr(slice[0].date, slice[slice.length - 1].date),
      meanAnomalyC,
      tempMaxRangeC: [minMaxP25, maxMaxP75],
      tempMinRangeC: [minMinP25, maxMinP75],
      wetDaysExpected,
      meanWetProbPct,
      confidencePct,
      dominantRegimeTr,
      summaryNoteTr
    };
  };

  const weeks = ([buildWeekCard(3), buildWeekCard(4)] as const).filter(
    (w): w is SubseasonalWeekSummary => w !== null
  );

  return {
    fetchedAt: raw.fetchedAt,
    ensembleMembers: maxMembersObserved,
    modelsLabel: "NOAA GEFSv12 (31) + ECCC GEPS (21)",
    biasShiftMaxC,
    biasShiftMinC,
    weeks,
    days
  };
}
