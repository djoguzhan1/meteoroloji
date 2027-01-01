/**
 * ATMOS v5.0 — Wave 2A (`FIZIK-01`): `TR-16` Bursa 17-District + Cekirge + Uludag
 * Zero-Leakage Microclimate, Pseudo-Adiabatic Inner-Ring EMOS & Synoptic/Orographic Outer-Ring Engine
 * File: lib/provinces/bursa-district-engine.ts
 *
 * Pure TypeScript / ESM module — ZERO mutations to frozen Bursa core files (`lib/bursa-mesh.ts`,
 * `lib/bursa-trained-emos.ts`, `lib/topographic-cressman.ts`, `lib/vertical-physics.ts`,
 * `lib/emos-precip-fusion.ts`, `lib/precip-engine.ts`, `lib/radar-nowcast.ts`).
 *
 * Architecture:
 *  1. `isCanonicalBursaWmoOrigin`: Preserves 100% bit-identical execution for `bursa-tr`
 *     (WMO 17116: 40.2308N, 29.0133E, 100 m) while routing all 17 districts, Cekirge (550 m),
 *     and Uludag (1850 m) into dedicated district physics (`isBursaDistrictMode = true`).
 *  2. `BursaSubBasinId` & `resolveBursaDistrictProfile`: 6 physical sub-basins with 12-month
 *     1991-2020 normals, UHI canopy fractions, maritimity, cold-pool strength, Lodos Foehn sign,
 *     water-body coupling gates, and 4-band hypsometric cross-sections.
 *  3. `supplementUludag17676LiveAndForecast`: 15-minute in-memory singleflight collector for
 *     official MGM `17676` Uludag Summit live observation, snow depth (`/kar`), and hourly ALARO.
 *  4. `reconcileBursaDistrictMeshAndUludag` & `fetchBursaDistrictHourlyMgm`: Zero-mutation
 *     `structuredClone` mesh reconciler restoring non-plain station `qcWeight` (`0.85..1.0`) via
 *     6.0 K/km potential-temperature Huber/MAD buddy checks, dynamic eastern-basin barrier coupling,
 *     and district-scoped hourly MGM wetness isolation.
 *  5. `evaluateBursaInnerRingHourlyTemp` & `evaluateBursaInnerRingHourlyPrecip`: Eliminates double
 *     elevation cooling by reducing local NWP snapshots from `z_t -> 100 m` at `Gamma_eff = 6.0 K/km`
 *     before `predictBursaTrainedTempC`, stripping Osmangazi UHI excess, and blending smoothly via
 *     `w_emos = exp(-(d_17116 / 36)^2 - (dz / 650)^2)`.
 *  6. `evaluateBursaOuterRingHourly` & `computeBursaDistrictGaugeTodayMm`: Cancels fake lee Foehn
 *     warming on Uludag's southern windward slope (`UPSLOPE_OROGRAPHIC`, `1.12..1.45x`), applies
 *     northerly Poyraz `RAIN_SHADOW` (`0.72..0.88x`) with `waterBodies: []` (zero fake Marmara DEK),
 *     enforces `COLD_WEDGE_GUARD` in Inegol/Yenisehir/Iznik under calm inversions (`< 14 km/h`),
 *     and gates today's gauge accumulation strictly to `<= 16 km`, `|dz| <= 300 m`, same `subBasin`.
 */

import {
  ATMOS_HTTP_USER_AGENT,
  BURSA_REFERENCE_STATIONS,
  computeLiveBursaVerticalProfile,
  computeMagnusDewPointC,
  computeRelHumidityFromDewPoint,
  haversineKm,
  type BarrierGroup,
  type BursaMeshSnapshot,
  type LiveVerticalProfile,
  type MgmDailyDistrictDay,
  type MgmHourlyStep,
  type QcFlag,
  type QcStationObservation,
  type RawStationObservation,
  type StationMetadata,
  type TerrainZone
} from "../bursa-mesh";
import {
  predictBursaTrainedPrecip,
  predictBursaTrainedTempC,
  type BursaPhysicalStepDrivers
} from "../bursa-trained-emos";
import {
  fusePrecipitationPmqm,
  type HydrometeorPhaseV4
} from "../emos-precip-fusion";
import {
  classifyBursaSynopticRegime,
  inferBursaTargetZone,
  type BursaSynopticRegime,
  type TargetPointSpec
} from "../topographic-cressman";
import {
  BURSA_KNOWN_SNOW_STATION_META,
  resolveBursaScopedSnowpackCm,
  type BursaSnowObservationCandidate
} from "../bursa-cryosphere-faz0";
import type { PressureLevelSlice, VerticalPhysicsAdjustment } from "../vertical-physics";
import type { CoreModelKey, HybridModelSnapshot } from "../weather-types";
import type { ProvinceElevationBandAnchor } from "./types";

export type BursaLiveMesh = BursaMeshSnapshot;

export const BURSA_CANONICAL_WMO_17116 = Object.freeze({
  id: "bursa-tr",
  wmoId: "17116",
  mgmIstNo: 17116,
  mgmMerkezId: 91601,
  lat: 40.2308,
  lon: 29.0133,
  elevationM: 100,
  maxRadiusKm: 3.5,
  maxElevationDeltaM: 35
});

export const BURSA_DISTRICT_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const MGM_DISTRICT_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  Accept: "application/json, text/plain, */*",
  Origin: "https://www.mgm.gov.tr",
  Referer: "https://www.mgm.gov.tr/",
  "User-Agent": ATMOS_HTTP_USER_AGENT
});

const MGM_PRECIP_CODES = new Set([
  "HY",
  "Y",
  "KY",
  "SY",
  "KSY",
  "GSY",
  "KGY",
  "HHY",
  "HKY",
  "K",
  "KKY",
  "DY",
  "D",
  "YKY"
]);
const MGM_SNOW_CODES = new Set(["HKY", "K", "KKY", "YKY"]);
const MGM_STORM_CODES = new Set(["GSY", "KGY", "DY", "D"]);

export type MonthlyTuple12 = readonly [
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

export type BursaSubBasinId =
  | "CENTRAL_OVA_FOOTHILL"
  | "MARMARA_COAST_GULF"
  | "WEST_ULUABAT_CORRIDOR"
  | "NORTH_IZNIK_GRABEN"
  | "EAST_YENISEHIR_INEGOL"
  | "SOUTH_ULUDAG_MOUNTAIN";

export type BursaRingMode = "INNER_EMOS" | "OUTER_SYNOPTIC";

export type BursaWaterBodyId = "MARMARA_SEA" | "ULUABAT_LAKE" | "IZNIK_LAKE";

export type LodosFoehnSign = 1 | 0 | -1;

export type BursaDistrictMechanismTag =
  | "STANDARD_PROFILE"
  | "LODOS_DRY_FOEHN"
  | "UPSLOPE_OROGRAPHIC"
  | "RAIN_SHADOW"
  | "COLD_WEDGE_GUARD"
  | "RADIATIVE_COLD_POOL_INVERSION"
  | "MARMARA_SEA_EFFECT_DEK"
  | "POYRAZ_UPSLOPE_ENHANCEMENT"
  | "VENTURI_CORRIDOR";

export interface BursaOriginLocationInput {
  id?: string | null;
  name?: string | null;
  district?: string | null;
  lat: number;
  lon: number;
  elevation?: number | null;
}

export interface BursaResolvedHypsoBand {
  id: "coast" | "low" | "center" | "foothill" | "summit";
  labelTr: string;
  elevationM: number;
  orographicBoost: number;
  isReferenceBand: boolean;
}

export interface BursaDistrictProfile {
  readonly districtKey: string;
  readonly canonicalId: string;
  readonly nameTr: string;
  readonly districtNameTr: string;
  readonly subBasin: BursaSubBasinId;
  readonly ring: BursaRingMode;
  readonly isCanonicalWmoCenter: boolean;
  readonly lat: number;
  readonly lon: number;
  readonly referenceElevationM: number;
  readonly effectiveElevationM: number;
  readonly barrierGroup: BarrierGroup;
  readonly zone: TerrainZone;
  readonly mgmMerkezId: number;
  readonly mgmSondurumIstNo: number;
  readonly mgmSaatlikIstNo: number | null;
  readonly mgmGunlukIstNo: number;
  readonly wmoId?: string;
  readonly waterBodies: readonly BursaWaterBodyId[];
  readonly waterBodyLabelTr: string | null;
  /** Urban Heat Island canopy factor in [0..1] (WMO 17116 Osmangazi ~ 0.92, rural basins ~ 0.08..0.14) */
  readonly uhiFactor: number;
  /** Marmara / Lake maritimity index in [0..1] */
  readonly coastalMaritimity: number;
  /** Nocturnal radiative drainage / cold-wedge trapping strength in [0..1] */
  readonly coldPoolStrength: number;
  /** +1 = northern lee dry Foehn warming, -1 = southern windward upslope cooling/rain, 0 = alpine crest */
  readonly lodosFoehnSign: LodosFoehnSign;
  readonly monthlyMeanHighC: MonthlyTuple12;
  readonly monthlyMeanLowC: MonthlyTuple12;
  readonly monthlyPrecipMm: MonthlyTuple12;
  readonly hypsoProfileBands: readonly [
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor
  ];
  readonly hypsoBands: readonly [
    BursaResolvedHypsoBand,
    BursaResolvedHypsoBand,
    BursaResolvedHypsoBand,
    BursaResolvedHypsoBand
  ];
  readonly aliases: readonly string[];
}

// ============================================================================
// Normalization & Mathematical Utilities
// ============================================================================

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function cleanMgmNumber(val: unknown): number | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  if (val <= -9990) return null;
  return val;
}

export function normalizeBursaAsciiSlug(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .normalize("NFC")
    .replace(/i\u0307/gi, "i")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/[âä]/g, "a")
    .replace(/[îï]/g, "i")
    .replace(/[û]/g, "u")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeBursaCompactKey(raw: string | null | undefined): string {
  return normalizeBursaAsciiSlug(raw).replace(/-/g, "");
}

function weightedMedian(items: ReadonlyArray<{ value: number; weight: number }>): number {
  if (items.length === 0) return 0;
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const totalW = sorted.reduce((acc, x) => acc + Math.max(0, x.weight), 0);
  if (totalW <= 0) return sorted[Math.floor(sorted.length / 2)].value;
  let cumW = 0;
  for (const item of sorted) {
    cumW += Math.max(0, item.weight);
    if (cumW >= 0.5 * totalW) return item.value;
  }
  return sorted[sorted.length - 1].value;
}

function isAngleInSectorDeg(angleDeg: number, fromDeg: number, toDeg: number): boolean {
  const a = ((angleDeg % 360) + 360) % 360;
  const f = ((fromDeg % 360) + 360) % 360;
  const t = ((toDeg % 360) + 360) % 360;
  if (f <= t) return a >= f && a <= t;
  return a >= f || a <= t;
}

function sectorAlignmentCosine(angleDeg: number, centerDeg: number, halfWidthDeg: number): number {
  const rawDiff = Math.abs((((angleDeg - centerDeg) % 360) + 540) % 360 - 180);
  if (rawDiff >= halfWidthDeg) return 0;
  return Math.cos(((rawDiff / halfWidthDeg) * Math.PI) / 2);
}

// ============================================================================
// 1. Canonical WMO 17116 Origin Discriminator (`isCanonicalBursaWmoOrigin`)
// ============================================================================

const EXPLICIT_DISTRICT_OR_SUMMIT_TOKENS = new Set([
  "osmangazi",
  "yildirim",
  "nilufer",
  "gursu",
  "kestel",
  "cekirge",
  "heykel",
  "gorukle",
  "ozluce",
  "inkaya",
  "mudanya",
  "guzelyali",
  "trilye",
  "gemlik",
  "kucukkumla",
  "karacabey",
  "mustafakemalpasa",
  "mkp",
  "kemalpasa",
  "iznik",
  "orhangazi",
  "yenisehir",
  "inegol",
  "oylat",
  "orhaneli",
  "keles",
  "buyukorhan",
  "harmancik",
  "uludag",
  "sarialan",
  "oteller"
]);

const GENERIC_BURSA_CENTER_DISTRICTS = new Set([
  "",
  "bursa",
  "merkez",
  "bursa-merkez",
  "merkez-bursa",
  "osmangazi-merkez",
  "wmo-17116"
]);

/**
 * Determines whether a TR-16 query targets the frozen canonical WMO 17116 Bursa Center (`bursa-tr`)
 * vs. a concrete Bursa district / Cekirge foothill / Uludag summit (`false` -> `isBursaDistrictMode = true`).
 */
export function isCanonicalBursaWmoOrigin(loc: BursaOriginLocationInput): boolean {
  if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) {
    return false;
  }

  const normId = normalizeBursaAsciiSlug(loc.id);
  if (normId.length > 0 && normId !== "bursa-tr") {
    return false;
  }

  const normDistrict = normalizeBursaAsciiSlug(loc.district);
  if (normDistrict.length > 0 && !GENERIC_BURSA_CENTER_DISTRICTS.has(normDistrict)) {
    return false;
  }

  if (normId.length === 0 && loc.name) {
    const normName = normalizeBursaAsciiSlug(loc.name);
    if (
      normName.length > 0 &&
      !GENERIC_BURSA_CENTER_DISTRICTS.has(normName) &&
      !normName.includes("17116") &&
      !normName.endsWith("-merkez")
    ) {
      const tokens = normName.split("-");
      if (tokens.some((tok) => EXPLICIT_DISTRICT_OR_SUMMIT_TOKENS.has(tok))) {
        return false;
      }
    }
  }

  const distKm = haversineKm(
    loc.lat,
    loc.lon,
    BURSA_CANONICAL_WMO_17116.lat,
    BURSA_CANONICAL_WMO_17116.lon
  );
  if (distKm > BURSA_CANONICAL_WMO_17116.maxRadiusKm) {
    return false;
  }

  if (
    loc.elevation !== null &&
    loc.elevation !== undefined &&
    Number.isFinite(loc.elevation) &&
    Math.abs(loc.elevation - BURSA_CANONICAL_WMO_17116.elevationM) >
      BURSA_CANONICAL_WMO_17116.maxElevationDeltaM
  ) {
    return false;
  }

  return true;
}

// ============================================================================
// 2. 6 Physical Bursa Sub-Basins, 12-Month Climatology & 4-Band Hypso Profiles
// ============================================================================

const CANONICAL_BURSA_HYPSO_ANCHORS: readonly [
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor
] = Object.freeze([
  { id: "low", labelTr: "Mudanya / Kıyı", elevationM: 15, baseOroWeight: 0.92 },
  { id: "center", labelTr: "Bursa Merkez (17116 · Ova)", elevationM: 100, baseOroWeight: 1.0 },
  { id: "foothill", labelTr: "Çekirge – İnkaya Yamaç", elevationM: 550, baseOroWeight: 1.18 },
  { id: "summit", labelTr: "Uludağ Oteller / Zirve", elevationM: 1850, baseOroWeight: 1.52 }
]);

const WEST_CORRIDOR_HYPSO_ANCHORS: readonly [
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor
] = Object.freeze([
  { id: "low", labelTr: "Karacabey Boğazı / Kıyı", elevationM: 15, baseOroWeight: 0.93 },
  { id: "center", labelTr: "Uluabat – MKP Ova", elevationM: 60, baseOroWeight: 1.0 },
  { id: "foothill", labelTr: "Çataldağ Kuzey Etek", elevationM: 420, baseOroWeight: 1.16 },
  { id: "summit", labelTr: "Çataldağ / Keltepe Sırtı", elevationM: 1280, baseOroWeight: 1.42 }
]);

const IZNIK_GRABEN_HYPSO_ANCHORS: readonly [
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor
] = Object.freeze([
  { id: "low", labelTr: "Gemlik Körfez Girişi", elevationM: 15, baseOroWeight: 0.93 },
  { id: "center", labelTr: "İznik Gölü Grabeni", elevationM: 90, baseOroWeight: 1.0 },
  { id: "foothill", labelTr: "Katırlı / Samanlı Yamaç", elevationM: 480, baseOroWeight: 1.16 },
  { id: "summit", labelTr: "Samanlı / Gürle Zirve", elevationM: 1280, baseOroWeight: 1.42 }
]);

const EAST_BASIN_HYPSO_ANCHORS: readonly [
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor
] = Object.freeze([
  { id: "low", labelTr: "Göksu / Yenişehir Çanağı", elevationM: 200, baseOroWeight: 0.94 },
  { id: "center", labelTr: "İnegöl Havza Tabanı", elevationM: 295, baseOroWeight: 1.0 },
  { id: "foothill", labelTr: "Oylat / Domaniç Yamaç", elevationM: 780, baseOroWeight: 1.2 },
  { id: "summit", labelTr: "Uludağ Doğu Sırtı", elevationM: 1850, baseOroWeight: 1.5 }
]);

const SOUTH_MOUNTAIN_HYPSO_ANCHORS: readonly [
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor,
  ProvinceElevationBandAnchor
] = Object.freeze([
  { id: "low", labelTr: "Kocasu Vadisi Tabanı", elevationM: 320, baseOroWeight: 0.92 },
  { id: "center", labelTr: "Güney Dağ Etek (Orhaneli)", elevationM: 522, baseOroWeight: 1.04 },
  { id: "foothill", labelTr: "Keles – Büyükorhan Yaylası", elevationM: 1063, baseOroWeight: 1.24 },
  { id: "summit", labelTr: "Uludağ Güney Zirve Kuşağı", elevationM: 1850, baseOroWeight: 1.52 }
]);

const BURSA_MAX_PHYSICAL_PEAK_M = 2543;

function interpolateOroWeightFromAnchors(
  anchors: readonly [
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor
  ],
  elevationM: number
): number {
  const z = Number.isFinite(elevationM) ? Math.max(0, elevationM) : anchors[1].elevationM;
  if (z <= anchors[0].elevationM) {
    const span = Math.max(25, anchors[1].elevationM - anchors[0].elevationM);
    const slope = (anchors[1].baseOroWeight - anchors[0].baseOroWeight) / span;
    return clamp(anchors[0].baseOroWeight - (anchors[0].elevationM - z) * slope * 0.7, 0.78, 1.85);
  }
  for (let i = 0; i < anchors.length - 1; i++) {
    const a0 = anchors[i];
    const a1 = anchors[i + 1];
    if (z <= a1.elevationM) {
      const frac = (z - a0.elevationM) / Math.max(1, a1.elevationM - a0.elevationM);
      return a0.baseOroWeight + (a1.baseOroWeight - a0.baseOroWeight) * frac;
    }
  }
  const last = anchors[anchors.length - 1];
  return clamp(last.baseOroWeight + ((z - last.elevationM) / 1500) * 0.12, last.baseOroWeight, 1.85);
}

function buildFourHypsoBands(
  anchors: readonly [
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor
  ],
  referenceElevationM: number,
  useCanonicalBursaSlotThresholds: boolean,
  districtLabelTr?: string
): readonly [
  BursaResolvedHypsoBand,
  BursaResolvedHypsoBand,
  BursaResolvedHypsoBand,
  BursaResolvedHypsoBand
] {
  const zRef = Number.isFinite(referenceElevationM)
    ? Math.max(0, Math.round(referenceElevationM))
    : anchors[1].elevationM;
  const ceilingM = Math.max(BURSA_MAX_PHYSICAL_PEAK_M, zRef);

  let refSlot: 0 | 1 | 2 | 3;
  if (useCanonicalBursaSlotThresholds) {
    refSlot = zRef < 55 ? 0 : zRef <= 360 ? 1 : zRef <= 1150 ? 2 : 3;
  } else {
    const m01 = 0.5 * (anchors[0].elevationM + anchors[1].elevationM);
    const m12 = 0.5 * (anchors[1].elevationM + anchors[2].elevationM);
    const m23 = 0.5 * (anchors[2].elevationM + anchors[3].elevationM);
    refSlot = zRef < m01 ? 0 : zRef <= m12 ? 1 : zRef <= m23 ? 2 : 3;
  }

  if (zRef < 6) {
    refSlot = 0;
  } else if (ceilingM - zRef < 45) {
    refSlot = 3;
  } else if (ceilingM - zRef < 90 && refSlot < 2) {
    refSlot = 2;
  }

  const elevs: [number, number, number, number] = [
    anchors[0].elevationM,
    anchors[1].elevationM,
    anchors[2].elevationM,
    anchors[3].elevationM
  ];
  elevs[refSlot] = zRef;

  for (let i = refSlot - 1; i >= 0; i--) {
    const upper = elevs[i + 1];
    const minPossible = i;
    const minGap = Math.max(1, Math.min(15, Math.floor((upper - minPossible) / 2)));
    const maxAllowed = upper - minGap;
    if (elevs[i] > maxAllowed) elevs[i] = Math.max(minPossible, maxAllowed);
    if (elevs[i] < minPossible) elevs[i] = minPossible;
  }

  for (let i = refSlot + 1; i <= 3; i++) {
    const lower = elevs[i - 1];
    const slotsRemainingAfter = 3 - i;
    const maxAllowed =
      ceilingM - slotsRemainingAfter * Math.min(15, Math.floor((ceilingM - zRef) / 4));
    const hardMax = ceilingM - slotsRemainingAfter;
    const safeCap = Math.max(lower + 1, Math.min(hardMax, maxAllowed));
    const minGap = Math.max(1, Math.min(15, Math.floor((safeCap - lower) / 2)));
    const minNeeded = lower + minGap;
    if (elevs[i] < minNeeded) elevs[i] = Math.min(hardMax, minNeeded);
    else if (elevs[i] > safeCap) elevs[i] = safeCap;
  }

  const wRef = Math.max(0.1, interpolateOroWeightFromAnchors(anchors, zRef));

  const built = ([0, 1, 2, 3] as const).map((idx): BursaResolvedHypsoBand => {
    const anchor = anchors[idx];
    const isRef = idx === refSlot;
    const zBand = elevs[idx];
    let labelTr = anchor.labelTr;

    if (isRef && districtLabelTr && Math.abs(zBand - anchor.elevationM) > 25) {
      labelTr = `${districtLabelTr} (${zBand} m)`;
    }

    const id: BursaResolvedHypsoBand["id"] =
      idx === 0
        ? useCanonicalBursaSlotThresholds
          ? "coast"
          : "low"
        : anchor.id;

    return {
      id,
      labelTr,
      elevationM: zBand,
      orographicBoost: isRef
        ? 1.0
        : Number(
            clamp(interpolateOroWeightFromAnchors(anchors, zBand) / wRef, 0.55, 1.75).toFixed(4)
          ),
      isReferenceBand: isRef
    };
  });

  return Object.freeze([built[0], built[1], built[2], built[3]]);
}

interface RawBursaDistrictSeed {
  readonly districtKey: string;
  readonly canonicalId: string;
  readonly nameTr: string;
  readonly districtNameTr: string;
  readonly subBasin: BursaSubBasinId;
  readonly ring: BursaRingMode;
  readonly isCanonicalWmoCenter: boolean;
  readonly lat: number;
  readonly lon: number;
  readonly referenceElevationM: number;
  readonly barrierGroup: BarrierGroup;
  readonly zone: TerrainZone;
  readonly mgmMerkezId: number;
  readonly mgmSondurumIstNo: number;
  readonly mgmSaatlikIstNo: number | null;
  readonly mgmGunlukIstNo: number;
  readonly wmoId?: string;
  readonly waterBodies: readonly BursaWaterBodyId[];
  readonly waterBodyLabelTr: string | null;
  readonly uhiFactor: number;
  readonly coastalMaritimity: number;
  readonly coldPoolStrength: number;
  readonly lodosFoehnSign: LodosFoehnSign;
  readonly monthlyMeanHighC: MonthlyTuple12;
  readonly monthlyMeanLowC: MonthlyTuple12;
  readonly monthlyPrecipMm: MonthlyTuple12;
  readonly hypsoAnchors: readonly [
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor,
    ProvinceElevationBandAnchor
  ];
  readonly useCanonicalHypsoThresholds: boolean;
  readonly aliases: readonly string[];
}

const BURSA_DISTRICT_SEEDS: readonly RawBursaDistrictSeed[] = Object.freeze([
  // 0. Canonical WMO 17116 Bursa Center (`bursa-tr`, 100 m — 100% frozen baseline)
  {
    districtKey: "bursa-merkez",
    canonicalId: "bursa-tr",
    nameTr: "Bursa",
    districtNameTr: "Osmangazi",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: true,
    lat: 40.2308,
    lon: 29.0133,
    referenceElevationM: 100,
    barrierGroup: "BURSA_OVA",
    zone: "urban_plain",
    mgmMerkezId: 91601,
    mgmSondurumIstNo: 17116,
    mgmSaatlikIstNo: 17116,
    mgmGunlukIstNo: 91601,
    wmoId: "17116",
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.92,
    coastalMaritimity: 0.18,
    coldPoolStrength: 0.22,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.6, 11.4, 14.7, 19.6, 24.6, 29.2, 31.8, 31.8, 27.6, 21.8, 15.9, 11.2],
    monthlyMeanLowC: [1.9, 2.7, 4.7, 8.4, 12.7, 16.8, 19.3, 19.4, 15.6, 11.4, 6.5, 3.4],
    monthlyPrecipMm: [89.2, 75.8, 70.4, 62.1, 50.3, 35.4, 16.5, 16.2, 43.6, 76.8, 81.4, 96.5],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: ["bursa-tr", "tr-16-bursa", "bursa-merkez", "wmo-17116"]
  },

  // --- Sub-Basin 1: CENTRAL_OVA_FOOTHILL (`INNER_EMOS`) ---
  {
    districtKey: "osmangazi",
    canonicalId: "bursa-osmangazi-etek-tr",
    nameTr: "Osmangazi",
    districtNameTr: "Osmangazi",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.1965,
    lon: 29.0385,
    referenceElevationM: 205,
    barrierGroup: "BURSA_OVA",
    zone: "urban_foothill",
    mgmMerkezId: 91601,
    mgmSondurumIstNo: 17116,
    mgmSaatlikIstNo: 17116,
    mgmGunlukIstNo: 91601,
    wmoId: "17116",
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.9,
    coastalMaritimity: 0.16,
    coldPoolStrength: 0.1,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.0, 10.8, 14.1, 19.0, 24.0, 28.6, 31.2, 31.2, 27.0, 21.2, 15.3, 10.6],
    monthlyMeanLowC: [1.7, 2.5, 4.5, 8.2, 12.5, 16.6, 19.1, 19.2, 15.4, 11.2, 6.3, 3.2],
    monthlyPrecipMm: [94.5, 80.3, 74.6, 65.8, 53.3, 37.5, 17.5, 17.2, 46.2, 81.4, 86.3, 102.3],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: [
      "bursa-osmangazi-etek-tr",
      "tr-16-osmangazi",
      "bursa-osmangazi",
      "bursa-osmangazi-tr",
      "osmangazi",
      "heykel",
      "tophane",
      "sehrekustu"
    ]
  },
  {
    districtKey: "yildirim",
    canonicalId: "bursa-yildirim-tr",
    nameTr: "Yıldırım",
    districtNameTr: "Yıldırım",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.1919,
    lon: 29.1086,
    referenceElevationM: 147,
    barrierGroup: "BURSA_OVA",
    zone: "urban_foothill",
    mgmMerkezId: 91602,
    mgmSondurumIstNo: 18746,
    mgmSaatlikIstNo: 17116,
    mgmGunlukIstNo: 91618,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.82,
    coastalMaritimity: 0.14,
    coldPoolStrength: 0.24,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.3, 11.1, 14.4, 19.3, 24.3, 28.9, 31.5, 31.5, 27.3, 21.5, 15.6, 10.9],
    monthlyMeanLowC: [1.6, 2.4, 4.4, 8.1, 12.4, 16.5, 19.0, 19.1, 15.3, 11.1, 6.2, 3.1],
    monthlyPrecipMm: [92.8, 78.8, 73.2, 64.6, 52.3, 36.8, 17.2, 16.8, 45.3, 79.9, 84.7, 100.4],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: ["bursa-yildirim-tr", "tr-16-yildirim", "bursa-yildirim", "yildirim", "teleferik"]
  },
  {
    districtKey: "nilufer",
    canonicalId: "bursa-nilufer-tr",
    nameTr: "Nilüfer",
    districtNameTr: "Nilüfer",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.2286,
    lon: 28.8585,
    referenceElevationM: 105,
    barrierGroup: "BURSA_OVA",
    zone: "urban_plain",
    mgmMerkezId: 91617,
    mgmSondurumIstNo: 18386,
    mgmSaatlikIstNo: 17116,
    mgmGunlukIstNo: 91617,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.64,
    coastalMaritimity: 0.28,
    coldPoolStrength: 0.44,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.5, 11.3, 14.6, 19.5, 24.5, 29.0, 31.5, 31.5, 27.4, 21.7, 15.8, 11.1],
    monthlyMeanLowC: [1.3, 2.1, 4.1, 7.7, 12.0, 16.1, 18.5, 18.6, 14.8, 10.7, 5.8, 2.8],
    monthlyPrecipMm: [86.5, 73.5, 68.3, 60.2, 48.8, 34.3, 16.0, 15.7, 42.3, 74.5, 79.0, 93.6],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: [
      "bursa-nilufer-tr",
      "tr-16-nilufer",
      "bursa-nilufer",
      "nilufer",
      "gorukle",
      "ozluce"
    ]
  },
  {
    districtKey: "gursu",
    canonicalId: "bursa-gursu-tr",
    nameTr: "Gürsu",
    districtNameTr: "Gürsu",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.2153,
    lon: 29.1886,
    referenceElevationM: 105,
    barrierGroup: "BURSA_OVA",
    zone: "urban_plain",
    mgmMerkezId: 91603,
    mgmSondurumIstNo: 18745,
    mgmSaatlikIstNo: null,
    mgmGunlukIstNo: 91603,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.5,
    coastalMaritimity: 0.12,
    coldPoolStrength: 0.5,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.5, 11.3, 14.7, 19.7, 24.7, 29.3, 31.9, 31.9, 27.7, 21.8, 15.8, 11.1],
    monthlyMeanLowC: [1.0, 1.8, 3.8, 7.5, 11.8, 15.9, 18.3, 18.4, 14.6, 10.5, 5.5, 2.5],
    monthlyPrecipMm: [85.6, 72.8, 67.6, 59.6, 48.3, 34.0, 15.8, 15.6, 41.9, 73.7, 78.1, 92.6],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: ["bursa-gursu-tr", "tr-16-gursu", "bursa-gursu", "gursu"]
  },
  {
    districtKey: "kestel",
    canonicalId: "bursa-kestel-tr",
    nameTr: "Kestel",
    districtNameTr: "Kestel",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.1861,
    lon: 29.2106,
    referenceElevationM: 230,
    barrierGroup: "BURSA_OVA",
    zone: "urban_foothill",
    mgmMerkezId: 91604,
    mgmSondurumIstNo: 18384,
    mgmSaatlikIstNo: null,
    mgmGunlukIstNo: 91604,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.42,
    coastalMaritimity: 0.1,
    coldPoolStrength: 0.58,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [8.7, 10.5, 13.9, 18.8, 23.8, 28.4, 31.0, 31.0, 26.8, 21.0, 15.0, 10.3],
    monthlyMeanLowC: [0.5, 1.3, 3.3, 7.0, 11.2, 15.2, 17.6, 17.7, 13.9, 9.9, 5.0, 2.0],
    monthlyPrecipMm: [91.0, 77.3, 71.8, 63.3, 51.3, 36.1, 16.8, 16.5, 44.5, 78.3, 83.0, 98.4],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: ["bursa-kestel-tr", "tr-16-kestel", "bursa-kestel", "kestel"]
  },
  {
    districtKey: "cekirge",
    canonicalId: "bursa-cekirge-tr",
    nameTr: "Çekirge",
    districtNameTr: "Çekirge",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.1855,
    lon: 29.0185,
    referenceElevationM: 550,
    barrierGroup: "BURSA_OVA",
    zone: "mountain_slope",
    mgmMerkezId: 91601,
    mgmSondurumIstNo: 17116,
    mgmSaatlikIstNo: 17116,
    mgmGunlukIstNo: 91601,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.38,
    coastalMaritimity: 0.15,
    coldPoolStrength: 0.06,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [6.9, 8.7, 12.0, 16.9, 21.9, 26.5, 29.1, 29.1, 24.9, 19.1, 13.2, 8.5],
    monthlyMeanLowC: [0.1, 0.8, 2.6, 6.2, 10.4, 14.4, 16.9, 17.0, 13.3, 9.3, 4.6, 1.6],
    monthlyPrecipMm: [105.3, 89.4, 83.1, 73.3, 59.4, 41.8, 19.5, 19.1, 51.4, 90.6, 96.1, 113.9],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: ["bursa-cekirge-tr", "tr-16-cekirge", "bursa-cekirge", "cekirge", "inkaya"]
  },

  // --- Sub-Basin 2: MARMARA_COAST_GULF (`INNER_EMOS`, Marine MARMARA_SEA Active) ---
  {
    districtKey: "mudanya",
    canonicalId: "bursa-mudanya-tr",
    nameTr: "Mudanya",
    districtNameTr: "Mudanya",
    subBasin: "MARMARA_COAST_GULF",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.3753,
    lon: 28.8822,
    referenceElevationM: 15,
    barrierGroup: "MARMARA_COAST",
    zone: "coastal_marmara",
    mgmMerkezId: 91610,
    mgmSondurumIstNo: 18385,
    mgmSaatlikIstNo: 18385,
    mgmGunlukIstNo: 91610,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
    uhiFactor: 0.46,
    coastalMaritimity: 0.94,
    coldPoolStrength: 0.05,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.8, 11.1, 13.9, 18.2, 22.9, 27.4, 29.8, 29.9, 26.2, 21.0, 15.8, 11.5],
    monthlyMeanLowC: [3.6, 4.1, 5.8, 9.1, 13.4, 17.6, 20.2, 20.5, 16.9, 12.9, 8.3, 5.2],
    monthlyPrecipMm: [78.5, 66.4, 61.8, 52.4, 41.2, 28.6, 13.4, 13.8, 39.2, 69.4, 73.6, 86.8],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: [
      "bursa-mudanya-tr",
      "tr-16-mudanya",
      "bursa-mudanya",
      "mudanya",
      "guzelyali",
      "trilye"
    ]
  },
  {
    districtKey: "gemlik",
    canonicalId: "bursa-gemlik-tr",
    nameTr: "Gemlik",
    districtNameTr: "Gemlik",
    subBasin: "MARMARA_COAST_GULF",
    ring: "INNER_EMOS",
    isCanonicalWmoCenter: false,
    lat: 40.4325,
    lon: 29.1564,
    referenceElevationM: 15,
    barrierGroup: "MARMARA_COAST",
    zone: "coastal_marmara",
    mgmMerkezId: 91605,
    mgmSondurumIstNo: 17663,
    mgmSaatlikIstNo: 17663,
    mgmGunlukIstNo: 91605,
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara Denizi (Gemlik Körfezi)",
    uhiFactor: 0.5,
    coastalMaritimity: 0.9,
    coldPoolStrength: 0.08,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.7, 11.1, 14.0, 18.5, 23.3, 27.8, 30.2, 30.3, 26.5, 21.2, 15.9, 11.4],
    monthlyMeanLowC: [3.3, 3.9, 5.6, 8.9, 13.2, 17.4, 19.9, 20.2, 16.6, 12.6, 8.0, 4.9],
    monthlyPrecipMm: [82.4, 69.8, 64.5, 55.2, 43.8, 30.8, 14.6, 14.9, 41.0, 72.6, 76.8, 90.5],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: ["bursa-gemlik-tr", "tr-16-gemlik", "bursa-gemlik", "gemlik", "kucukkumla"]
  },

  // --- Sub-Basin 3: WEST_ULUABAT_CORRIDOR (`OUTER_SYNOPTIC`, Karacabey Bogazi Poyraz/DEK Corridor) ---
  {
    districtKey: "karacabey",
    canonicalId: "tr-16-karacabey",
    nameTr: "Karacabey",
    districtNameTr: "Karacabey",
    subBasin: "WEST_ULUABAT_CORRIDOR",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.1319,
    lon: 28.332,
    referenceElevationM: 15,
    barrierGroup: "WEST_CORRIDOR",
    zone: "open_corridor",
    mgmMerkezId: 91608,
    mgmSondurumIstNo: 17673,
    mgmSaatlikIstNo: 17673,
    mgmGunlukIstNo: 91608,
    waterBodies: ["MARMARA_SEA", "ULUABAT_LAKE"],
    waterBodyLabelTr: "Marmara Denizi – Uluabat Koridoru",
    uhiFactor: 0.34,
    coastalMaritimity: 0.62,
    coldPoolStrength: 0.38,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.5, 11.2, 14.4, 19.2, 24.2, 28.7, 31.0, 31.0, 27.2, 21.6, 15.8, 11.2],
    monthlyMeanLowC: [2.1, 2.8, 4.6, 8.1, 12.3, 16.4, 18.9, 19.1, 15.3, 11.3, 6.6, 3.7],
    monthlyPrecipMm: [80.6, 68.2, 62.4, 52.8, 42.6, 28.4, 12.8, 13.2, 36.4, 66.8, 74.2, 89.4],
    hypsoAnchors: WEST_CORRIDOR_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-karacabey", "bursa-karacabey-tr", "bursa-karacabey", "karacabey"]
  },
  {
    districtKey: "mustafakemalpasa",
    canonicalId: "tr-16-mustafakemalpasa",
    nameTr: "Mustafakemalpaşa",
    districtNameTr: "Mustafakemalpaşa",
    subBasin: "WEST_ULUABAT_CORRIDOR",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.0425,
    lon: 28.3995,
    referenceElevationM: 60,
    barrierGroup: "WEST_CORRIDOR",
    zone: "open_corridor",
    mgmMerkezId: 91611,
    mgmSondurumIstNo: 17675,
    mgmSaatlikIstNo: 17675,
    mgmGunlukIstNo: 91611,
    waterBodies: ["MARMARA_SEA", "ULUABAT_LAKE"],
    waterBodyLabelTr: "Uluabat Gölü – Karacabey Boğazı Koridoru",
    uhiFactor: 0.36,
    coastalMaritimity: 0.42,
    coldPoolStrength: 0.46,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.4, 11.3, 14.7, 19.7, 24.8, 29.4, 31.8, 31.8, 27.8, 22.0, 15.9, 11.1],
    monthlyMeanLowC: [1.6, 2.3, 4.2, 7.8, 12.0, 16.0, 18.5, 18.7, 14.8, 10.8, 6.1, 3.2],
    monthlyPrecipMm: [82.8, 70.1, 64.2, 54.6, 44.2, 29.8, 13.2, 13.4, 35.8, 65.4, 75.6, 91.8],
    hypsoAnchors: WEST_CORRIDOR_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: [
      "tr-16-mustafakemalpasa",
      "bursa-mustafakemalpasa-tr",
      "bursa-mustafakemalpasa",
      "mustafakemalpasa",
      "mkp",
      "kemalpasa"
    ]
  },

  // --- Sub-Basin 4: NORTH_IZNIK_GRABEN (`OUTER_SYNOPTIC`, Lake Graben & Cold Wedge) ---
  {
    districtKey: "iznik",
    canonicalId: "tr-16-iznik",
    nameTr: "İznik",
    districtNameTr: "İznik",
    subBasin: "NORTH_IZNIK_GRABEN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.4267,
    lon: 29.7302,
    referenceElevationM: 90,
    barrierGroup: "MARMARA_COAST",
    zone: "coastal_marmara",
    mgmMerkezId: 91607,
    mgmSondurumIstNo: 17661,
    mgmSaatlikIstNo: 17661,
    mgmGunlukIstNo: 91607,
    waterBodies: ["IZNIK_LAKE"],
    waterBodyLabelTr: "İznik Gölü Grabeni",
    uhiFactor: 0.28,
    coastalMaritimity: 0.48,
    coldPoolStrength: 0.64,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.2, 11.1, 14.6, 19.6, 24.6, 29.1, 31.6, 31.7, 27.6, 21.7, 15.6, 10.8],
    monthlyMeanLowC: [1.5, 2.2, 4.2, 7.8, 12.1, 16.1, 18.5, 18.6, 14.8, 10.8, 6.0, 3.0],
    monthlyPrecipMm: [72.4, 61.8, 58.6, 52.4, 46.8, 36.2, 18.4, 17.6, 38.6, 66.2, 68.4, 80.2],
    hypsoAnchors: IZNIK_GRABEN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-iznik", "bursa-iznik-tr", "bursa-iznik", "iznik"]
  },
  {
    districtKey: "orhangazi",
    canonicalId: "tr-16-orhangazi",
    nameTr: "Orhangazi",
    districtNameTr: "Orhangazi",
    subBasin: "NORTH_IZNIK_GRABEN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.4911,
    lon: 29.3278,
    referenceElevationM: 96,
    barrierGroup: "MARMARA_COAST",
    zone: "coastal_marmara",
    mgmMerkezId: 91613,
    mgmSondurumIstNo: 18387,
    mgmSaatlikIstNo: 18387,
    mgmGunlukIstNo: 91613,
    waterBodies: ["IZNIK_LAKE", "MARMARA_SEA"],
    waterBodyLabelTr: "İznik Gölü – Gemlik Geçidi",
    uhiFactor: 0.36,
    coastalMaritimity: 0.56,
    coldPoolStrength: 0.52,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [9.3, 11.0, 14.3, 19.1, 24.1, 28.6, 31.0, 31.1, 27.1, 21.4, 15.6, 11.0],
    monthlyMeanLowC: [1.9, 2.6, 4.5, 8.1, 12.4, 16.4, 18.9, 19.0, 15.3, 11.3, 6.5, 3.5],
    monthlyPrecipMm: [84.2, 71.4, 66.2, 57.4, 47.2, 34.8, 16.8, 16.4, 41.8, 73.4, 77.6, 91.2],
    hypsoAnchors: IZNIK_GRABEN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-orhangazi", "bursa-orhangazi-tr", "bursa-orhangazi", "orhangazi"]
  },

  // --- Sub-Basin 5: EAST_YENISEHIR_INEGOL (`OUTER_SYNOPTIC`, LTBR/19279/17984 & COLD_WEDGE_GUARD) ---
  {
    districtKey: "yenisehir",
    canonicalId: "tr-16-yenisehir",
    nameTr: "Yenişehir",
    districtNameTr: "Yenişehir",
    subBasin: "EAST_YENISEHIR_INEGOL",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.2552,
    lon: 29.5624,
    referenceElevationM: 238,
    barrierGroup: "YENISEHIR_BASIN",
    zone: "rural_closed_basin",
    mgmMerkezId: 91614,
    mgmSondurumIstNo: 19279,
    mgmSaatlikIstNo: 17118,
    mgmGunlukIstNo: 91614,
    wmoId: "17118",
    waterBodies: [],
    waterBodyLabelTr: null,
    uhiFactor: 0.14,
    coastalMaritimity: 0.05,
    coldPoolStrength: 0.94,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [8.1, 10.2, 13.9, 19.1, 24.2, 28.8, 31.5, 31.6, 27.4, 21.3, 14.9, 9.8],
    monthlyMeanLowC: [-1.1, -0.3, 1.8, 5.5, 9.6, 13.4, 15.6, 15.6, 11.8, 7.9, 3.1, 0.4],
    monthlyPrecipMm: [64.8, 55.4, 54.6, 51.2, 48.6, 36.8, 17.2, 15.4, 31.6, 56.4, 58.8, 70.2],
    hypsoAnchors: EAST_BASIN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-yenisehir", "bursa-yenisehir-tr", "bursa-yenisehir", "yenisehir", "ltbr"]
  },
  {
    districtKey: "inegol",
    canonicalId: "bursa-inegol-tr",
    nameTr: "İnegöl",
    districtNameTr: "İnegöl",
    subBasin: "EAST_YENISEHIR_INEGOL",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.0781,
    lon: 29.5133,
    referenceElevationM: 295,
    barrierGroup: "YENISEHIR_BASIN",
    zone: "rural_closed_basin",
    mgmMerkezId: 91606,
    mgmSondurumIstNo: 17984,
    mgmSaatlikIstNo: 17984,
    mgmGunlukIstNo: 91606,
    waterBodies: [],
    waterBodyLabelTr: null,
    uhiFactor: 0.42,
    coastalMaritimity: 0.04,
    coldPoolStrength: 0.86,
    lodosFoehnSign: 1,
    monthlyMeanHighC: [7.8, 9.9, 13.7, 18.9, 23.9, 28.4, 31.1, 31.2, 27.1, 21.0, 14.6, 9.5],
    monthlyMeanLowC: [-1.2, -0.4, 1.9, 5.7, 9.8, 13.5, 15.8, 15.8, 12.0, 8.1, 3.3, 0.3],
    monthlyPrecipMm: [68.4, 58.6, 57.8, 54.2, 51.4, 39.2, 18.6, 16.4, 33.8, 59.6, 62.4, 74.6],
    hypsoAnchors: EAST_BASIN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["bursa-inegol-tr", "tr-16-inegol", "bursa-inegol", "inegol", "oylat"]
  },

  // --- Sub-Basin 6: SOUTH_ULUDAG_MOUNTAIN (`OUTER_SYNOPTIC`, Windward Lodos Upslope, Poyraz Shadow, Zero DEK) ---
  {
    districtKey: "orhaneli",
    canonicalId: "tr-16-orhaneli",
    nameTr: "Orhaneli",
    districtNameTr: "Orhaneli",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 39.8967,
    lon: 28.9925,
    referenceElevationM: 522,
    barrierGroup: "ULUDAG_MASSIF",
    zone: "mountain_slope",
    mgmMerkezId: 91612,
    mgmSondurumIstNo: 18083,
    mgmSaatlikIstNo: 18083,
    mgmGunlukIstNo: 91612,
    waterBodies: [],
    waterBodyLabelTr: null,
    uhiFactor: 0.14,
    coastalMaritimity: 0.06,
    coldPoolStrength: 0.35,
    lodosFoehnSign: -1,
    monthlyMeanHighC: [6.8, 8.6, 12.2, 17.2, 22.3, 26.9, 29.8, 29.9, 25.8, 19.9, 13.7, 8.5],
    monthlyMeanLowC: [-0.8, -0.1, 2.0, 5.6, 9.7, 13.5, 16.0, 16.1, 12.3, 8.4, 3.8, 0.8],
    monthlyPrecipMm: [92.4, 79.6, 72.8, 63.4, 52.6, 34.8, 16.2, 15.4, 36.8, 68.4, 82.6, 101.2],
    hypsoAnchors: SOUTH_MOUNTAIN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-orhaneli", "bursa-orhaneli-tr", "bursa-orhaneli", "orhaneli"]
  },
  {
    districtKey: "keles",
    canonicalId: "tr-16-keles",
    nameTr: "Keles",
    districtNameTr: "Keles",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 39.915,
    lon: 29.2313,
    referenceElevationM: 1063,
    barrierGroup: "ULUDAG_MASSIF",
    zone: "mountain_slope",
    mgmMerkezId: 91609,
    mgmSondurumIstNo: 17695,
    mgmSaatlikIstNo: 17695,
    mgmGunlukIstNo: 91609,
    waterBodies: [],
    waterBodyLabelTr: null,
    uhiFactor: 0.08,
    coastalMaritimity: 0.02,
    coldPoolStrength: 0.32,
    lodosFoehnSign: -1,
    monthlyMeanHighC: [3.6, 5.2, 8.9, 13.9, 18.9, 23.4, 26.5, 26.7, 22.6, 16.8, 10.7, 5.4],
    monthlyMeanLowC: [-3.8, -3.1, -0.9, 2.8, 6.8, 10.4, 12.9, 13.0, 9.3, 5.6, 1.2, -2.0],
    monthlyPrecipMm: [104.6, 90.2, 82.4, 71.6, 61.8, 42.4, 20.4, 18.6, 41.2, 76.8, 92.4, 114.8],
    hypsoAnchors: SOUTH_MOUNTAIN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-keles", "bursa-keles-tr", "bursa-keles", "keles"]
  },
  {
    districtKey: "buyukorhan",
    canonicalId: "tr-16-buyukorhan",
    nameTr: "Büyükorhan",
    districtNameTr: "Büyükorhan",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 39.77,
    lon: 28.9014,
    referenceElevationM: 810,
    barrierGroup: "ULUDAG_MASSIF",
    zone: "mountain_slope",
    mgmMerkezId: 91615,
    mgmSondurumIstNo: 18382,
    mgmSaatlikIstNo: 18382,
    mgmGunlukIstNo: 91615,
    waterBodies: [],
    waterBodyLabelTr: null,
    uhiFactor: 0.08,
    coastalMaritimity: 0.03,
    coldPoolStrength: 0.36,
    lodosFoehnSign: -1,
    monthlyMeanHighC: [5.1, 6.8, 10.5, 15.5, 20.6, 25.1, 28.2, 28.3, 24.2, 18.3, 12.1, 6.8],
    monthlyMeanLowC: [-2.4, -1.7, 0.5, 4.1, 8.1, 11.8, 14.3, 14.4, 10.7, 6.9, 2.4, -0.7],
    monthlyPrecipMm: [98.2, 84.8, 77.6, 67.2, 56.8, 38.2, 17.8, 16.8, 38.6, 72.4, 87.2, 108.4],
    hypsoAnchors: SOUTH_MOUNTAIN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-buyukorhan", "bursa-buyukorhan-tr", "bursa-buyukorhan", "buyukorhan"]
  },
  {
    districtKey: "harmancik",
    canonicalId: "tr-16-harmancik",
    nameTr: "Harmancık",
    districtNameTr: "Harmancık",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 39.6783,
    lon: 29.1458,
    referenceElevationM: 700,
    barrierGroup: "ULUDAG_MASSIF",
    zone: "mountain_slope",
    mgmMerkezId: 91616,
    mgmSondurumIstNo: 18383,
    mgmSaatlikIstNo: 18383,
    mgmGunlukIstNo: 91616,
    waterBodies: [],
    waterBodyLabelTr: null,
    uhiFactor: 0.08,
    coastalMaritimity: 0.02,
    coldPoolStrength: 0.42,
    lodosFoehnSign: -1,
    monthlyMeanHighC: [5.7, 7.5, 11.3, 16.4, 21.5, 26.1, 29.2, 29.3, 25.2, 19.2, 12.9, 7.4],
    monthlyMeanLowC: [-2.0, -1.2, 1.0, 4.7, 8.7, 12.4, 14.9, 15.0, 11.2, 7.4, 2.8, -0.3],
    monthlyPrecipMm: [86.4, 74.2, 68.8, 60.4, 52.4, 35.6, 16.4, 15.2, 34.2, 64.8, 76.8, 95.6],
    hypsoAnchors: SOUTH_MOUNTAIN_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: false,
    aliases: ["tr-16-harmancik", "bursa-harmancik-tr", "bursa-harmancik", "harmancik"]
  },
  {
    districtKey: "uludag",
    canonicalId: "bursa-uludag-tr",
    nameTr: "Uludağ (Oteller / Zirve)",
    districtNameTr: "Uludağ",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    ring: "OUTER_SYNOPTIC",
    isCanonicalWmoCenter: false,
    lat: 40.1069,
    lon: 29.1292,
    referenceElevationM: 1850,
    barrierGroup: "ULUDAG_MASSIF",
    zone: "alpine_ridge",
    mgmMerkezId: 91618,
    mgmSondurumIstNo: 17676,
    mgmSaatlikIstNo: 17676,
    mgmGunlukIstNo: 17676,
    wmoId: "17676",
    waterBodies: ["MARMARA_SEA"],
    waterBodyLabelTr: "Marmara + Batı Karadeniz Alpin DEK",
    uhiFactor: 0.02,
    coastalMaritimity: 0.0,
    coldPoolStrength: 0.0,
    lodosFoehnSign: 0,
    monthlyMeanHighC: [-1.2, -0.4, 2.6, 7.4, 12.4, 16.8, 19.8, 20.0, 16.1, 10.8, 5.4, 0.6],
    monthlyMeanLowC: [-7.4, -7.0, -4.8, -0.8, 3.5, 7.2, 9.8, 10.0, 6.6, 2.8, -1.5, -5.4],
    monthlyPrecipMm: [168.4, 148.2, 138.6, 114.2, 88.6, 62.4, 31.2, 28.6, 68.4, 124.6, 146.8, 182.4],
    hypsoAnchors: CANONICAL_BURSA_HYPSO_ANCHORS,
    useCanonicalHypsoThresholds: true,
    aliases: [
      "bursa-uludag-tr",
      "tr-16-uludag",
      "tr-16-uludag-zirve",
      "bursa-uludag",
      "uludag",
      "uludag-zirve",
      "uludag-kayak-merkezi",
      "17676",
      "sarialan"
    ]
  }
]);

function materializeDistrictProfile(
  seed: RawBursaDistrictSeed,
  overrideElevationM?: number | null
): BursaDistrictProfile {
  const effectiveElev =
    overrideElevationM !== null &&
    overrideElevationM !== undefined &&
    Number.isFinite(overrideElevationM)
      ? Math.max(0, Math.round(overrideElevationM))
      : seed.referenceElevationM;

  const hypsoBands = buildFourHypsoBands(
    seed.hypsoAnchors,
    seed.isCanonicalWmoCenter ? 100 : effectiveElev,
    seed.useCanonicalHypsoThresholds,
    seed.isCanonicalWmoCenter ? undefined : seed.nameTr
  );

  return Object.freeze({
    districtKey: seed.districtKey,
    canonicalId: seed.canonicalId,
    nameTr: seed.nameTr,
    districtNameTr: seed.districtNameTr,
    subBasin: seed.subBasin,
    ring: seed.ring,
    isCanonicalWmoCenter: seed.isCanonicalWmoCenter,
    lat: seed.lat,
    lon: seed.lon,
    referenceElevationM: seed.referenceElevationM,
    effectiveElevationM: seed.isCanonicalWmoCenter ? 100 : effectiveElev,
    barrierGroup: seed.barrierGroup,
    zone: seed.zone,
    mgmMerkezId: seed.mgmMerkezId,
    mgmSondurumIstNo: seed.mgmSondurumIstNo,
    mgmSaatlikIstNo: seed.mgmSaatlikIstNo,
    mgmGunlukIstNo: seed.mgmGunlukIstNo,
    wmoId: seed.wmoId,
    waterBodies: seed.waterBodies,
    waterBodyLabelTr: seed.waterBodyLabelTr,
    uhiFactor: seed.uhiFactor,
    coastalMaritimity: seed.coastalMaritimity,
    coldPoolStrength: seed.coldPoolStrength,
    lodosFoehnSign: seed.lodosFoehnSign,
    monthlyMeanHighC: seed.monthlyMeanHighC,
    monthlyMeanLowC: seed.monthlyMeanLowC,
    monthlyPrecipMm: seed.monthlyPrecipMm,
    hypsoProfileBands: seed.hypsoAnchors,
    hypsoBands,
    aliases: seed.aliases
  });
}

const SEED_BY_ALIAS_MAP: ReadonlyMap<string, RawBursaDistrictSeed> = (() => {
  const m = new Map<string, RawBursaDistrictSeed>();
  for (const s of BURSA_DISTRICT_SEEDS) {
    m.set(normalizeBursaAsciiSlug(s.districtKey), s);
    m.set(normalizeBursaCompactKey(s.districtKey), s);
    m.set(normalizeBursaAsciiSlug(s.canonicalId), s);
    m.set(normalizeBursaCompactKey(s.canonicalId), s);
    for (const al of s.aliases) {
      m.set(normalizeBursaAsciiSlug(al), s);
      m.set(normalizeBursaCompactKey(al), s);
    }
  }
  return m;
})();

export const BURSA_DISTRICT_PROFILES: Readonly<Record<string, BursaDistrictProfile>> =
  Object.freeze(
    Object.fromEntries(
      BURSA_DISTRICT_SEEDS.map((s) => [s.districtKey, materializeDistrictProfile(s)])
    )
  );

function isDistrictProfileObject(
  val: BursaOriginLocationInput | BursaDistrictProfile
): val is BursaDistrictProfile {
  return "subBasin" in val && "ring" in val && "districtKey" in val;
}

/**
 * Resolves any Bursa location (canonical `bursa-tr`, any of the 17 districts, Cekirge 550 m,
 * Uludag 1850 m, or arbitrary `TR-16` coordinates) to its deterministic `BursaDistrictProfile`.
 *
 * INVARIANT: `(40.2308, 29.0133, 100)` ALWAYS resolves to `[15, 100, 550, 1850]` hypsometric bands!
 */
export function resolveBursaDistrictProfile(
  input: BursaOriginLocationInput | BursaDistrictProfile | string
): BursaDistrictProfile {
  if (typeof input === "string") {
    const slug = normalizeBursaAsciiSlug(input);
    const matched =
      SEED_BY_ALIAS_MAP.get(slug) ??
      SEED_BY_ALIAS_MAP.get(normalizeBursaCompactKey(input)) ??
      BURSA_DISTRICT_SEEDS[0];
    return materializeDistrictProfile(matched);
  }

  if (isDistrictProfileObject(input)) {
    return input;
  }

  if (isCanonicalBursaWmoOrigin(input)) {
    return materializeDistrictProfile(BURSA_DISTRICT_SEEDS[0], 100);
  }

  const elev =
    input.elevation !== null && input.elevation !== undefined && Number.isFinite(input.elevation)
      ? input.elevation
      : null;

  // 1. Exact ID lookup (`bursa-osmangazi-etek-tr` stays Osmangazi 205m, never confused with Cekirge 550m)
  const normId = normalizeBursaAsciiSlug(input.id);
  if (normId.length > 0 && normId !== "bursa-tr") {
    const byId =
      SEED_BY_ALIAS_MAP.get(normId) ?? SEED_BY_ALIAS_MAP.get(normalizeBursaCompactKey(input.id));
    if (byId && !byId.isCanonicalWmoCenter) {
      if (byId.districtKey === "osmangazi" && elev !== null && elev >= 420 && elev < 1200) {
        const cekirgeSeed = SEED_BY_ALIAS_MAP.get("cekirge")!;
        return materializeDistrictProfile(cekirgeSeed, elev);
      }
      return materializeDistrictProfile(byId, elev);
    }
  }

  // 2. Explicit `district` field lookup
  const normDist = normalizeBursaAsciiSlug(input.district);
  if (normDist.length > 0 && !GENERIC_BURSA_CENTER_DISTRICTS.has(normDist)) {
    const byDist =
      SEED_BY_ALIAS_MAP.get(normDist) ??
      SEED_BY_ALIAS_MAP.get(normalizeBursaCompactKey(input.district));
    if (byDist && !byDist.isCanonicalWmoCenter) {
      if (byDist.districtKey === "osmangazi" && elev !== null && elev >= 420 && elev < 1200) {
        return materializeDistrictProfile(SEED_BY_ALIAS_MAP.get("cekirge")!, elev);
      }
      if (byDist.districtKey === "osmangazi" && elev !== null && elev >= 1350) {
        return materializeDistrictProfile(SEED_BY_ALIAS_MAP.get("uludag")!, elev);
      }
      return materializeDistrictProfile(byDist, elev);
    }
  }

  // 3. Explicit `name` token match
  const normName = normalizeBursaAsciiSlug(input.name);
  if (normName.length > 0 && !GENERIC_BURSA_CENTER_DISTRICTS.has(normName)) {
    const directByName =
      SEED_BY_ALIAS_MAP.get(normName) ??
      SEED_BY_ALIAS_MAP.get(normalizeBursaCompactKey(input.name));
    if (directByName && !directByName.isCanonicalWmoCenter) {
      return materializeDistrictProfile(directByName, elev);
    }
    for (const s of BURSA_DISTRICT_SEEDS) {
      if (s.isCanonicalWmoCenter || s.districtKey === "osmangazi") continue;
      if (s.aliases.some((al) => normName.includes(normalizeBursaAsciiSlug(al)))) {
        return materializeDistrictProfile(s, elev);
      }
    }
    if (normName.includes("osmangazi") || normName.includes("heykel")) {
      const osmSeed = SEED_BY_ALIAS_MAP.get("osmangazi")!;
      if (elev !== null && elev >= 420 && elev < 1200) {
        return materializeDistrictProfile(SEED_BY_ALIAS_MAP.get("cekirge")!, elev);
      }
      return materializeDistrictProfile(osmSeed, elev);
    }
  }

  // 4. High-alpine elevation lock (>= 1350 m near Uludag massif)
  if (
    elev !== null &&
    elev >= 1350 &&
    haversineKm(input.lat, input.lon, 40.1069, 29.1292) <= 28
  ) {
    return materializeDistrictProfile(SEED_BY_ALIAS_MAP.get("uludag")!, elev);
  }

  // 5. 3D Topographic Nearest-District Fallback across concrete non-canonical seeds
  let bestSeed = BURSA_DISTRICT_SEEDS[1];
  let bestScore = Infinity;
  for (const s of BURSA_DISTRICT_SEEDS) {
    if (s.isCanonicalWmoCenter) continue;
    const dKm = haversineKm(input.lat, input.lon, s.lat, s.lon);
    const dElevPenKm = elev !== null ? Math.abs(elev - s.referenceElevationM) * 0.045 : 0;
    const score = dKm + dElevPenKm;
    if (score < bestScore) {
      bestScore = score;
      bestSeed = s;
    }
  }

  return materializeDistrictProfile(bestSeed, elev);
}

/**
 * Returns the 4-band hypsometric cross-section for any TR-16 query while strictly preserving
 * `[15, 100, 550, 1850]` for `(40.2308, 29.0133, 100)`.
 */
export function resolveBursaDistrictHypsometricBands(
  loc: BursaOriginLocationInput
): readonly [
  BursaResolvedHypsoBand,
  BursaResolvedHypsoBand,
  BursaResolvedHypsoBand,
  BursaResolvedHypsoBand
] {
  return resolveBursaDistrictProfile(loc).hypsoBands;
}

const MID_MONTH_DOY = [15, 45, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349] as const;
const MONTH_DAYS_AVG = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function interpolateCyclic12(monthly: MonthlyTuple12, doy: number): number {
  const wrappedDoy = ((((Math.round(doy) - 1) % 365) + 365) % 365) + 1;
  let hiIdx = 0;
  while (hiIdx < 12 && MID_MONTH_DOY[hiIdx] < wrappedDoy) hiIdx++;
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
  const cosFrac = 0.5 * (1 - Math.cos(Math.PI * linFrac));
  return monthly[idxA] * (1 - cosFrac) + monthly[idxB] * cosFrac;
}

/**
 * Computes C^1-smooth daily 1991-2020 climatology normals (`normalMaxC`, `normalMinC`,
 * `normalMeanC`, `dailyPrecipNormalMm`) for Days 8-30 (`extended-horizon.ts`) per Bursa district.
 */
export function computeBursaDistrictDailyClimatology(params: {
  profile: BursaDistrictProfile;
  dateYmdOrDoy: string | number;
  targetElevationM?: number | null;
}): {
  normalMaxC: number;
  normalMinC: number;
  normalMeanC: number;
  dailyPrecipNormalMm: number;
} {
  let doy = 180;
  if (typeof params.dateYmdOrDoy === "number" && Number.isFinite(params.dateYmdOrDoy)) {
    doy = clamp(Math.round(params.dateYmdOrDoy), 1, 366);
  } else if (typeof params.dateYmdOrDoy === "string") {
    const ms = Date.parse(`${params.dateYmdOrDoy.slice(0, 10)}T12:00:00Z`);
    if (Number.isFinite(ms)) {
      const d = new Date(ms);
      const startMs = Date.UTC(d.getUTCFullYear(), 0, 1, 12, 0, 0);
      doy = clamp(Math.round((ms - startMs) / 86_400_000) + 1, 1, 366);
    }
  }

  const elevM =
    params.targetElevationM !== null &&
    params.targetElevationM !== undefined &&
    Number.isFinite(params.targetElevationM)
      ? params.targetElevationM
      : params.profile.effectiveElevationM;
  const dzKm = (elevM - params.profile.referenceElevationM) / 1000;

  const baseMax = interpolateCyclic12(params.profile.monthlyMeanHighC, doy);
  const baseMin = interpolateCyclic12(params.profile.monthlyMeanLowC, doy);
  const dailyPrecipRates = params.profile.monthlyPrecipMm.map(
    (mm, i) => mm / MONTH_DAYS_AVG[i]
  ) as unknown as MonthlyTuple12;
  const basePrecipDay = Math.max(0, interpolateCyclic12(dailyPrecipRates, doy));

  const normalMaxC = Number((baseMax - 6.2 * dzKm).toFixed(2));
  const normalMinC = Number((baseMin - 5.2 * dzKm).toFixed(2));
  const normalMeanC = Number((0.5 * (normalMaxC + normalMinC)).toFixed(2));
  const oroPrecipFactor = clamp(1 + 0.28 * dzKm, 0.75, 1.85);
  const dailyPrecipNormalMm = Number((basePrecipDay * oroPrecipFactor).toFixed(2));

  return { normalMaxC, normalMinC, normalMeanC, dailyPrecipNormalMm };
}

// ============================================================================
// 3. `17676` Uludag Summit Live Obs + `/kar` Snowpack + Hourly ALARO Supplement
// ============================================================================

export interface Uludag17676SupplementBundle {
  readonly fetchedAtIso: string;
  readonly available: boolean;
  readonly liveObservation: RawStationObservation | null;
  readonly liveSnowpackCm: number | null;
  readonly snowObservedAtIso: string | null;
  readonly hourlyForecast: Map<string, MgmHourlyStep>;
}

export interface SupplementUludagOptions {
  nowMs?: number;
  timeoutMs?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}

let cachedUludag17676: {
  expiresAtMs: number;
  bundle: Uludag17676SupplementBundle;
} | null = null;
let inFlightUludag17676: Promise<Uludag17676SupplementBundle> | null = null;

const cachedDistrictHourlyMgm = new Map<
  string,
  { expiresAtMs: number; result: InternalDistrictHourlyCacheEntry }
>();
const inFlightDistrictHourlyMgm = new Map<string, Promise<InternalDistrictHourlyCacheEntry>>();

interface InternalDistrictHourlyCacheEntry {
  districtKey: string;
  queriedIstNo: number;
  fetchedAtIso: string;
  available: boolean;
  steps: ReadonlyArray<readonly [string, MgmHourlyStep]>;
}

export function resetBursaDistrictEngineCachesForTests(): void {
  cachedUludag17676 = null;
  inFlightUludag17676 = null;
  cachedDistrictHourlyMgm.clear();
  inFlightDistrictHourlyMgm.clear();
}

function cloneHourlyMap(src: Iterable<readonly [string, MgmHourlyStep]>): Map<string, MgmHourlyStep> {
  const out = new Map<string, MgmHourlyStep>();
  for (const [k, v] of src) {
    out.set(k, { ...v });
  }
  return out;
}

function cloneUludagBundle(b: Uludag17676SupplementBundle): Uludag17676SupplementBundle {
  return {
    fetchedAtIso: b.fetchedAtIso,
    available: b.available,
    liveObservation: b.liveObservation
      ? {
          ...b.liveObservation,
          station: { ...b.liveObservation.station }
        }
      : null,
    liveSnowpackCm: b.liveSnowpackCm,
    snowObservedAtIso: b.snowObservedAtIso,
    hourlyForecast: cloneHourlyMap(b.hourlyForecast.entries())
  };
}

function parseMgmHourlyTahminPayload(rawJson: unknown): Map<string, MgmHourlyStep> {
  const map = new Map<string, MgmHourlyStep>();
  if (!Array.isArray(rawJson) || rawJson.length === 0) return map;
  const first = rawJson[0] as { tahmin?: unknown } | null;
  const steps = Array.isArray(first?.tahmin)
    ? (first.tahmin as Array<Record<string, unknown>>)
    : [];

  const parsedNodes: Array<{ ms: number; step: MgmHourlyStep }> = [];
  for (const st of steps) {
    const iso = typeof st.tarih === "string" ? st.tarih : null;
    const t = cleanMgmNumber(st.sicaklik);
    if (!iso || t === null) continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) continue;
    const wx = typeof st.hadise === "string" ? st.hadise.trim() : "";
    const uKey = new Date(ms).toISOString().slice(0, 16);
    const wspd = cleanMgmNumber(st.ruzgarHizi) ?? 0;
    const wgst = cleanMgmNumber(st.maksimumRuzgarHizi) ?? wspd;
    const node: MgmHourlyStep = {
      utcHourKey: uKey,
      tempC: t,
      apparentTempC: cleanMgmNumber(st.hissedilenSicaklik) ?? t,
      rhPct: cleanMgmNumber(st.nem) ?? 70,
      windDirDeg: cleanMgmNumber(st.ruzgarYonu) ?? 0,
      windSpeedKmh: wspd,
      windGustKmh: Math.max(wspd, wgst),
      isWet: MGM_PRECIP_CODES.has(wx),
      isSnow: MGM_SNOW_CODES.has(wx),
      isStorm: MGM_STORM_CODES.has(wx),
      wxCode: wx
    };
    parsedNodes.push({ ms, step: node });
    map.set(uKey, node);
  }

  parsedNodes.sort((a, b) => a.ms - b.ms);
  for (let i = 0; i < parsedNodes.length - 1; i++) {
    const a = parsedNodes[i];
    const b = parsedNodes[i + 1];
    const diffH = Math.round((b.ms - a.ms) / 3_600_000);
    if (diffH >= 2 && diffH <= 6) {
      for (let h = 1; h < diffH; h++) {
        const frac = h / diffH;
        const mMs = a.ms + h * 3_600_000;
        const uKey = new Date(mMs).toISOString().slice(0, 16);
        if (!map.has(uKey)) {
          const nearest = frac < 0.5 ? a.step : b.step;
          map.set(uKey, {
            utcHourKey: uKey,
            tempC: Number((a.step.tempC + (b.step.tempC - a.step.tempC) * frac).toFixed(2)),
            apparentTempC: Number(
              (a.step.apparentTempC + (b.step.apparentTempC - a.step.apparentTempC) * frac).toFixed(
                2
              )
            ),
            rhPct: Math.round(a.step.rhPct + (b.step.rhPct - a.step.rhPct) * frac),
            windDirDeg: nearest.windDirDeg,
            windSpeedKmh: Number(
              (a.step.windSpeedKmh + (b.step.windSpeedKmh - a.step.windSpeedKmh) * frac).toFixed(1)
            ),
            windGustKmh: Number(
              (a.step.windGustKmh + (b.step.windGustKmh - a.step.windGustKmh) * frac).toFixed(1)
            ),
            isWet: a.step.isWet && b.step.isWet ? true : nearest.isWet,
            isSnow: nearest.isSnow,
            isStorm: nearest.isStorm,
            wxCode: nearest.wxCode
          });
        }
      }
    }
  }
  return map;
}

async function safeMgmJsonFetch(
  url: string,
  timeoutMs: number,
  fetchFn: typeof fetch
): Promise<{ ok: boolean; data: unknown }> {
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: { ...MGM_DISTRICT_HEADERS },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return { ok: false, data: null };
    const data = await res.json();
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

/**
 * Fetches official MGM `17676` Uludag Summit live observation (`sondurumlar?istno=17676`),
 * snow depth (`sondurumlar/kar` -> `17676`), and hourly ALARO forecast (`tahminler/saatlik?istno=17676`)
 * with a 15-minute in-memory singleflight cache. Silently returns an empty non-throwing bundle on network error.
 */
export async function supplementUludag17676LiveAndForecast(
  opts: SupplementUludagOptions = {}
): Promise<Uludag17676SupplementBundle> {
  const nowMs = opts.nowMs ?? Date.now();
  if (!opts.forceRefresh && cachedUludag17676 && cachedUludag17676.expiresAtMs > nowMs) {
    return cloneUludagBundle(cachedUludag17676.bundle);
  }

  if (!inFlightUludag17676 || opts.forceRefresh) {
    const timeoutMs = opts.timeoutMs ?? 4800;
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;

    const task = (async (): Promise<Uludag17676SupplementBundle> => {
      try {
        const [sondurumResp, karResp, saatlikResp] = await Promise.all([
          safeMgmJsonFetch(
            "https://servis.mgm.gov.tr/web/sondurumlar?istno=17676",
            timeoutMs,
            fetchFn
          ),
          safeMgmJsonFetch(
            "https://servis.mgm.gov.tr/web/sondurumlar/kar",
            timeoutMs,
            fetchFn
          ),
          safeMgmJsonFetch(
            "https://servis.mgm.gov.tr/web/tahminler/saatlik?istno=17676",
            timeoutMs,
            fetchFn
          )
        ]);

        let liveSnowpackCm: number | null = null;
        let snowObservedAtIso: string | null = null;

        if (karResp.ok && Array.isArray(karResp.data)) {
          for (const item of karResp.data as Array<Record<string, unknown>>) {
            const istNo = Number(item.istNo);
            const ilNorm = normalizeBursaAsciiSlug(typeof item.il === "string" ? item.il : "");
            const adNorm = normalizeBursaAsciiSlug(
              typeof item.istAd === "string"
                ? item.istAd
                : typeof item.ilce === "string"
                  ? item.ilce
                  : ""
            );
            const knownMeta = BURSA_KNOWN_SNOW_STATION_META[istNo];
            const isUludagHigh =
              istNo === 17676 ||
              istNo === 19915 ||
              (knownMeta !== undefined && knownMeta.elevationM >= 1500) ||
              (ilNorm === "bursa" && adNorm.includes("uludag"));
            if (!isUludagHigh) continue;
            const depth = cleanMgmNumber(item.karYukseklik);
            if (depth !== null && depth >= 0) {
              if (istNo === 17676 || liveSnowpackCm === null) {
                liveSnowpackCm = Number(depth.toFixed(1));
                snowObservedAtIso =
                  typeof item.veriZamani === "string" ? item.veriZamani : null;
              }
              if (istNo === 17676) break;
            }
          }
        }

        let liveObservation: RawStationObservation | null = null;
        if (sondurumResp.ok && Array.isArray(sondurumResp.data) && sondurumResp.data.length > 0) {
          const row = sondurumResp.data[0] as Record<string, unknown>;
          const tempC = cleanMgmNumber(row.sicaklik);
          const rhPct = cleanMgmNumber(row.nem);
          const dewPointC =
            tempC !== null && rhPct !== null ? computeMagnusDewPointC(tempC, rhPct) : null;
          const windKmh = cleanMgmNumber(row.ruzgarHiz);
          const windSpeedKt = windKmh !== null ? windKmh / 1.852 : null;
          const precip10MinMm = cleanMgmNumber(row.yagis10Dk);
          const precip1HrMm = cleanMgmNumber(row.yagis1Saat);
          const precip24HrMm = cleanMgmNumber(row.yagis24Saat);
          const precipToday00Mm = cleanMgmNumber(row.yagis00Now);
          const sondurumSnow = cleanMgmNumber(row.karYukseklik);
          if (liveSnowpackCm === null && sondurumSnow !== null && sondurumSnow >= 0) {
            liveSnowpackCm = Number(sondurumSnow.toFixed(1));
          }
          const hadise = typeof row.hadiseKodu === "string" ? row.hadiseKodu.trim() : "";
          const isPrecipitating =
            (precip10MinMm !== null && precip10MinMm > 0.04) ||
            (precip1HrMm !== null && precip1HrMm > 0.08) ||
            MGM_PRECIP_CODES.has(hadise);

          if (tempC !== null || liveSnowpackCm !== null) {
            liveObservation = {
              station: { ...BURSA_REFERENCE_STATIONS.WMO_17676_ULUDAG },
              observedAtIso:
                typeof row.veriZamani === "string"
                  ? row.veriZamani
                  : new Date(nowMs).toISOString(),
              tempC,
              dewPointC,
              relHumidityPct: rhPct,
              pressureMslHpa: cleanMgmNumber(row.denizeIndirgenmisBasinc),
              pressureStationHpa: cleanMgmNumber(row.aktuelBasinc),
              windSpeedKt,
              windGustKt: null,
              windDirDeg: cleanMgmNumber(row.ruzgarYon),
              precip10MinMm,
              precip1HrMm,
              precip24HrMm,
              precipToday00Mm,
              visibilityM: cleanMgmNumber(row.gorus),
              snowDepthCm: liveSnowpackCm ?? sondurumSnow,
              isPrecipitating,
              wxCodeRaw: hadise || undefined,
              hasTenthDegreePrecision: true,
              source: "MGM_10MIN"
            };
          }
        }

        const hourlyForecast = saatlikResp.ok
          ? parseMgmHourlyTahminPayload(saatlikResp.data)
          : new Map<string, MgmHourlyStep>();

        const anyHttpOk = sondurumResp.ok || karResp.ok || saatlikResp.ok;
        const available =
          liveObservation !== null || liveSnowpackCm !== null || hourlyForecast.size > 0;

        const bundle: Uludag17676SupplementBundle = {
          fetchedAtIso: new Date(nowMs).toISOString(),
          available,
          liveObservation,
          liveSnowpackCm,
          snowObservedAtIso,
          hourlyForecast
        };

        if (anyHttpOk) {
          cachedUludag17676 = {
            expiresAtMs: nowMs + BURSA_DISTRICT_CACHE_TTL_MS,
            bundle
          };
        }
        return bundle;
      } catch {
        return {
          fetchedAtIso: new Date(nowMs).toISOString(),
          available: false,
          liveObservation: null,
          liveSnowpackCm: null,
          snowObservedAtIso: null,
          hourlyForecast: new Map()
        };
      } finally {
        inFlightUludag17676 = null;
      }
    })();

    inFlightUludag17676 = task;
  }

  const settled = await inFlightUludag17676;
  return cloneUludagBundle(settled);
}

// ============================================================================
// 4. Deep-Cloned Re-QC, Dynamic Barrier Reconciler & District Hourly MGM Gate
// ============================================================================

const STATION_ISTNO_TO_SUBBASIN: Readonly<Record<number, BursaSubBasinId>> = Object.freeze({
  17116: "CENTRAL_OVA_FOOTHILL",
  18386: "CENTRAL_OVA_FOOTHILL",
  18746: "CENTRAL_OVA_FOOTHILL",
  18384: "CENTRAL_OVA_FOOTHILL",
  18745: "CENTRAL_OVA_FOOTHILL",
  18385: "MARMARA_COAST_GULF",
  17663: "MARMARA_COAST_GULF",
  17673: "WEST_ULUABAT_CORRIDOR",
  17675: "WEST_ULUABAT_CORRIDOR",
  17661: "NORTH_IZNIK_GRABEN",
  18387: "NORTH_IZNIK_GRABEN",
  19279: "EAST_YENISEHIR_INEGOL",
  17118: "EAST_YENISEHIR_INEGOL",
  17984: "EAST_YENISEHIR_INEGOL",
  18083: "SOUTH_ULUDAG_MOUNTAIN",
  17695: "SOUTH_ULUDAG_MOUNTAIN",
  18382: "SOUTH_ULUDAG_MOUNTAIN",
  18383: "SOUTH_ULUDAG_MOUNTAIN",
  17676: "SOUTH_ULUDAG_MOUNTAIN"
});

export function inferBursaStationSubBasin(station: StationMetadata): BursaSubBasinId {
  if (station.mgmIstNo && STATION_ISTNO_TO_SUBBASIN[station.mgmIstNo]) {
    return STATION_ISTNO_TO_SUBBASIN[station.mgmIstNo];
  }
  const icao = (station.icaoId ?? "").toUpperCase();
  const idUpper = station.id.toUpperCase();
  if (icao === "LTBR" || idUpper === "ICAO_LTBR") return "EAST_YENISEHIR_INEGOL";
  if (
    station.wmoId === "17676" ||
    idUpper.includes("ULUDAG") ||
    idUpper.includes("SARIALAN") ||
    station.elevationM >= 1300
  ) {
    return "SOUTH_ULUDAG_MOUNTAIN";
  }

  const distSlug = normalizeBursaAsciiSlug(station.district || station.name);
  if (distSlug.includes("mudanya") || distSlug.includes("gemlik")) {
    return "MARMARA_COAST_GULF";
  }
  if (distSlug.includes("karacabey") || distSlug.includes("mustafakemalpasa")) {
    return "WEST_ULUABAT_CORRIDOR";
  }
  if (distSlug.includes("iznik") || distSlug.includes("orhangazi")) {
    return "NORTH_IZNIK_GRABEN";
  }
  if (distSlug.includes("yenisehir") || distSlug.includes("inegol")) {
    return "EAST_YENISEHIR_INEGOL";
  }
  if (
    distSlug.includes("orhaneli") ||
    distSlug.includes("keles") ||
    distSlug.includes("buyukorhan") ||
    distSlug.includes("harmancik")
  ) {
    return "SOUTH_ULUDAG_MOUNTAIN";
  }

  return resolveBursaDistrictProfile({
    lat: station.lat,
    lon: station.lon,
    elevation: station.elevationM
  }).subBasin;
}

function isEastBasinCoreStation(station: StationMetadata): boolean {
  if (station.mgmIstNo === 19279 || station.mgmIstNo === 17984 || station.mgmIstNo === 17118) {
    return true;
  }
  const icao = (station.icaoId ?? "").toUpperCase();
  const idUpper = station.id.toUpperCase();
  if (
    icao === "LTBR" ||
    idUpper === "ICAO_LTBR" ||
    idUpper === "MGM_19279" ||
    idUpper === "MGM_17984" ||
    idUpper === "MGM_17118"
  ) {
    return true;
  }
  const dSlug = normalizeBursaAsciiSlug(station.district || station.name);
  return dSlug.includes("yenisehir") || dSlug.includes("inegol");
}

function isHardQcRejected(flags: readonly QcFlag[]): boolean {
  return (
    flags.includes("MISSING_TEMP") ||
    flags.includes("GROSS_LIMIT_REJECT") ||
    flags.includes("STALE_OBSERVATION") ||
    flags.includes("SOLAR_RADIATION_SPIKE")
  );
}

export interface ReconcileBursaDistrictMeshOptions {
  nowMs?: number;
  uludagSupplement?: Uludag17676SupplementBundle | null;
  targetBarrierGroup?: BarrierGroup;
  ambientContext?: {
    isNight?: boolean;
    cloudCoverPct?: number;
    wind850DirDeg?: number;
    wind850SpeedKt?: number;
  };
}

export type ReconcileBursaDistrictMeshObjectInput = {
  mesh: BursaLiveMesh;
  target: BursaOriginLocationInput | BursaDistrictProfile | string;
} & ReconcileBursaDistrictMeshOptions;

export interface ReconciledBursaDistrictMeshResult {
  readonly mesh: BursaLiveMesh;
  readonly profile: BursaDistrictProfile;
  readonly targetPointSpec: Required<TargetPointSpec>;
  readonly rescuedStationIds: readonly string[];
  readonly easternBarrierAlignedIds: readonly string[];
  readonly liveSnowpackCm: number | null;
}

function deepCloneBursaMesh(mesh: BursaLiveMesh): BursaLiveMesh {
  return structuredClone(mesh);
}

function isReconcileObjectInput(
  val: BursaLiveMesh | ReconcileBursaDistrictMeshObjectInput
): val is ReconcileBursaDistrictMeshObjectInput {
  return (
    "mesh" in val &&
    "target" in val &&
    !("stations" in val && Array.isArray(val.stations))
  );
}

/**
 * Deep-clones `BursaLiveMesh` via `structuredClone` (zero mutation to shared cache!),
 * enriches `17676` Uludag Summit if supplemented, rescues non-plain Bursa district stations
 * (`Mudanya, Gemlik, Karacabey, MKP, Iznik, Orhangazi, Keles, Orhaneli, Buyukorhan, Harmancik, Uludag 17676`)
 * via 6.0 C/km potential-temperature Huber/MAD buddy QC (`qcWeight = 0.85..1.0`), and aligns
 * `19279 / 17984 / LTBR` `barrierGroup` ONLY when `subBasin === "EAST_YENISEHIR_INEGOL"`.
 */
export function reconcileBursaDistrictMeshAndUludag(
  mesh: BursaLiveMesh,
  target: BursaOriginLocationInput | BursaDistrictProfile | string,
  opts?: ReconcileBursaDistrictMeshOptions
): ReconciledBursaDistrictMeshResult;
export function reconcileBursaDistrictMeshAndUludag(
  params: ReconcileBursaDistrictMeshObjectInput
): ReconciledBursaDistrictMeshResult;
export function reconcileBursaDistrictMeshAndUludag(
  meshOrParams: BursaLiveMesh | ReconcileBursaDistrictMeshObjectInput,
  targetArg?: BursaOriginLocationInput | BursaDistrictProfile | string,
  optsArg?: ReconcileBursaDistrictMeshOptions
): ReconciledBursaDistrictMeshResult {
  let sourceMesh: BursaLiveMesh;
  let rawTarget: BursaOriginLocationInput | BursaDistrictProfile | string;
  let opts: ReconcileBursaDistrictMeshOptions;

  if (isReconcileObjectInput(meshOrParams)) {
    sourceMesh = meshOrParams.mesh;
    rawTarget = meshOrParams.target;
    opts = meshOrParams;
  } else {
    sourceMesh = meshOrParams;
    rawTarget = targetArg ?? "bursa-tr";
    opts = optsArg ?? {};
  }

  const profile = resolveBursaDistrictProfile(rawTarget);
  const cloned = deepCloneBursaMesh(sourceMesh);
  const nowMs = opts.nowMs ?? Date.now();

  // 1. Supplement / enrich WMO 17676 Uludag observation & snowpack if provided.
  //    CRITICAL (Faz 0 H2): NEVER leak Uludag `17676` (`1877 m`) snow depth into coastal/plain
  //    Bursa districts (`|Δz| <= 250 m && dist <= 20 km && same subBasin` strictly enforced below!).
  const uludagRawSnowCm: number | null = opts.uludagSupplement?.liveSnowpackCm ?? null;
  const suppObs = opts.uludagSupplement?.liveObservation ?? null;

  const existing17676Idx = cloned.stations.findIndex(
    (s) =>
      s.station.mgmIstNo === 17676 ||
      s.station.wmoId === "17676" ||
      s.station.id === "WMO_17676_ULUDAG"
  );

  let uludagStationSnowCm: number | null = uludagRawSnowCm;
  if (existing17676Idx >= 0) {
    const st17676 = cloned.stations[existing17676Idx];
    if (uludagStationSnowCm !== null && (st17676.snowDepthCm === null || st17676.snowDepthCm < 0)) {
      st17676.snowDepthCm = uludagStationSnowCm;
    } else if (
      uludagStationSnowCm === null &&
      st17676.snowDepthCm !== null &&
      Number.isFinite(st17676.snowDepthCm) &&
      st17676.snowDepthCm >= 0
    ) {
      uludagStationSnowCm = st17676.snowDepthCm;
    }
    if (
      (st17676.tempC === null || !Number.isFinite(st17676.tempC)) &&
      suppObs?.tempC !== null &&
      suppObs?.tempC !== undefined
    ) {
      const obsMs = Date.parse(suppObs.observedAtIso);
      const ageMin = Number.isFinite(obsMs) ? Math.max(0, (nowMs - obsMs) / 60_000) : 5;
      const freshW = ageMin <= 120 ? Math.exp(-ageMin / 55) : 0;
      cloned.stations[existing17676Idx] = {
        ...suppObs,
        station: { ...suppObs.station },
        snowDepthCm: uludagStationSnowCm ?? suppObs.snowDepthCm,
        ageMinutes: ageMin,
        freshnessWeight: freshW,
        qcWeight: freshW > 0 ? clamp(freshW, 0.88, 1.0) : 0,
        qcFlags: freshW > 0 ? ["OK"] : ["STALE_OBSERVATION"],
        reducedTempAtRefC: suppObs.tempC + 6.0 * ((suppObs.station.elevationM - 100) / 1000),
        madZScore: 0
      };
    }
  } else if (suppObs && suppObs.tempC !== null && Number.isFinite(suppObs.tempC)) {
    const obsMs = Date.parse(suppObs.observedAtIso);
    const ageMin = Number.isFinite(obsMs) ? Math.max(0, (nowMs - obsMs) / 60_000) : 5;
    const freshW = ageMin <= 120 ? Math.exp(-ageMin / 55) : 0;
    if (suppObs.tempC > -32 && suppObs.tempC < 45 && freshW > 0) {
      cloned.stations.push({
        ...suppObs,
        station: { ...suppObs.station },
        snowDepthCm: uludagStationSnowCm ?? suppObs.snowDepthCm,
        ageMinutes: ageMin,
        freshnessWeight: freshW,
        qcWeight: clamp(freshW, 0.88, 1.0),
        qcFlags: ["OK"],
        reducedTempAtRefC: suppObs.tempC + 6.0 * ((suppObs.station.elevationM - 100) / 1000),
        madZScore: 0
      });
    }
  }

  // 2. Sub-basin 6.0 C/km Potential-Temperature Huber/MAD Buddy Re-QC for Official Tier 1/2 Stations
  const rescuedStationIds: string[] = [];

  interface EligibleEntry {
    obs: QcStationObservation;
    subBasin: BursaSubBasinId;
    theta100C: number;
  }

  const eligibleOfficial: EligibleEntry[] = [];
  for (const obs of cloned.stations) {
    if (obs.station.tier > 2) continue;
    if (obs.tempC === null || !Number.isFinite(obs.tempC)) continue;
    if (obs.tempC <= -32 || obs.tempC >= 49) continue;
    if (isHardQcRejected(obs.qcFlags)) continue;

    const subBasin = inferBursaStationSubBasin(obs.station);
    const theta100C = obs.tempC + 6.0 * ((obs.station.elevationM - 100) / 1000);
    eligibleOfficial.push({ obs, subBasin, theta100C });
  }

  if (eligibleOfficial.length >= 1) {
    const globalMedTheta100 = weightedMedian(
      eligibleOfficial.map((e) => ({
        value: e.theta100C,
        weight: e.obs.station.tier === 1 ? 1.5 : 1.0
      }))
    );

    for (const entry of eligibleOfficial) {
      const { obs, subBasin, theta100C } = entry;
      const isCentralCore17116 =
        obs.station.mgmIstNo === 17116 || obs.station.id === "WMO_17116";
      if (isCentralCore17116 && obs.qcWeight >= 0.85) continue;

      const sameBasinPeers = eligibleOfficial.filter((p) => p.subBasin === subBasin);
      const buddySet =
        sameBasinPeers.length >= 2
          ? sameBasinPeers
          : eligibleOfficial.filter(
              (p) =>
                Math.abs(p.obs.station.elevationM - obs.station.elevationM) <= 550 ||
                haversineKm(
                  p.obs.station.lat,
                  p.obs.station.lon,
                  obs.station.lat,
                  obs.station.lon
                ) <= 42
            );

      const activePool = buddySet.length >= 2 ? buddySet : eligibleOfficial;
      const buddyMedian = weightedMedian(
        activePool.map((p) => ({
          value: p.theta100C,
          weight: p.obs.station.tier === 1 ? 1.5 : 1.0
        }))
      );
      const madRaw = weightedMedian(
        activePool.map((p) => ({
          value: Math.abs(p.theta100C - buddyMedian),
          weight: 1.0
        }))
      );
      const minScaleC = sameBasinPeers.length >= 2 ? 1.45 : 2.25;
      const robustScaleC = Math.max(minScaleC, 1.4826 * madRaw);

      const absDiffBuddy = Math.abs(theta100C - buddyMedian);
      const absDiffGlobal = Math.abs(theta100C - globalMedTheta100);
      const zHuber = absDiffBuddy / robustScaleC;

      if (absDiffGlobal > 11.5 && zHuber > 4.8) {
        obs.qcWeight = 0;
        obs.madZScore = Number(zHuber.toFixed(2));
        if (!obs.qcFlags.includes("SPATIAL_BUDDY_OUTLIER")) {
          obs.qcFlags = ["SPATIAL_BUDDY_OUTLIER"];
        }
        continue;
      }

      const wasPenalized =
        obs.qcWeight < 0.85 ||
        obs.qcFlags.includes("SPATIAL_BUDDY_OUTLIER") ||
        obs.qcFlags.includes("SPATIAL_BUDDY_SOFT_CLIP");

      if (wasPenalized || subBasin !== "CENTRAL_OVA_FOOTHILL") {
        const huberFactor = zHuber <= 2.6 ? 1.0 : clamp(2.6 / zHuber, 0.85, 1.0);
        const tierBase = obs.station.tier === 1 ? 1.0 : 0.92;
        const freshFloor =
          obs.ageMinutes <= 65 ? Math.max(0.88, obs.freshnessWeight) : obs.freshnessWeight;
        const restoredWeight =
          obs.ageMinutes <= 90
            ? clamp(tierBase * huberFactor * Math.max(0.86, freshFloor), 0.85, 1.0)
            : clamp(tierBase * huberFactor * freshFloor, 0.35, 1.0);

        if (restoredWeight > obs.qcWeight) {
          obs.qcWeight = Number(restoredWeight.toFixed(4));
          rescuedStationIds.push(obs.station.id);
        }
        obs.reducedTempAtRefC = Number(
          (theta100C - 6.0 * ((profile.effectiveElevationM - 100) / 1000)).toFixed(2)
        );
        obs.madZScore = Number(zHuber.toFixed(2));
        obs.qcFlags = ["OK"];
      }
    }
  }

  // 3. Dynamic Barrier Alignment ONLY for `EAST_YENISEHIR_INEGOL` (`19279`, `17984`, `LTBR`)
  const targetLat =
    typeof rawTarget === "object" && !isDistrictProfileObject(rawTarget) && Number.isFinite(rawTarget.lat)
      ? rawTarget.lat
      : profile.lat;
  const targetLon =
    typeof rawTarget === "object" && !isDistrictProfileObject(rawTarget) && Number.isFinite(rawTarget.lon)
      ? rawTarget.lon
      : profile.lon;

  const inferredTargetSpec = inferBursaTargetZone(
    targetLat,
    targetLon,
    profile.effectiveElevationM
  );
  const effectiveTargetBarrierGroup: BarrierGroup =
    opts.targetBarrierGroup ??
    (profile.subBasin === "EAST_YENISEHIR_INEGOL"
      ? inferredTargetSpec.barrierGroup
      : profile.barrierGroup);

  const easternBarrierAlignedIds: string[] = [];
  if (profile.subBasin === "EAST_YENISEHIR_INEGOL") {
    for (const obs of cloned.stations) {
      if (isEastBasinCoreStation(obs.station)) {
        obs.station.barrierGroup = effectiveTargetBarrierGroup;
        obs.qcFlags = obs.qcFlags.filter((f) => f !== "RURAL_BASIN_ISOLATED");
        if (obs.qcFlags.length === 0 && obs.qcWeight > 0) {
          obs.qcFlags = ["OK"];
        }
        easternBarrierAlignedIds.push(obs.station.id);
      }
    }
  }

  // 4. Recompute accepted counts & vertical profile on the cloned mesh
  const accepted = cloned.stations.filter((s) => s.qcWeight > 0 && s.tempC !== null);
  cloned.acceptedCount = accepted.length;
  cloned.rejectedCount = cloned.stations.length - accepted.length;
  cloned.tier1OnlineCount = accepted.filter((s) => s.station.tier === 1).length;

  if (accepted.length >= 2 && (rescuedStationIds.length > 0 || suppObs !== null)) {
    cloned.verticalProfile = computeLiveBursaVerticalProfile(accepted, opts.ambientContext);
  }

  const targetPointSpec: Required<TargetPointSpec> = {
    lat: targetLat,
    lon: targetLon,
    elevationM: profile.effectiveElevationM,
    zone: profile.zone,
    barrierGroup: effectiveTargetBarrierGroup,
    urbanFraction: profile.uhiFactor
  };

  // 4b. Faz 0 H2: Resolve strictly scoped snowpack (`|Δz| <= 250 m`, `d <= 20 km`, same `subBasin`)
  //     so Uludag `17676`/`19915` (`1810-1877 m`) snow NEVER leaks into coastal/plain Bursa districts!
  const snowCandidates: BursaSnowObservationCandidate[] = cloned.stations.map((s) => ({
    istNo: s.station.mgmIstNo ?? (s.station.wmoId ? Number(s.station.wmoId) : null),
    lat: s.station.lat,
    lon: s.station.lon,
    elevationM: s.station.elevationM,
    subBasin: inferBursaStationSubBasin(s.station),
    snowDepthCm: s.snowDepthCm,
    stationName: s.station.name
  }));
  if (uludagStationSnowCm !== null && Number.isFinite(uludagStationSnowCm)) {
    snowCandidates.push({
      istNo: 17676,
      lat: BURSA_KNOWN_SNOW_STATION_META[17676].lat,
      lon: BURSA_KNOWN_SNOW_STATION_META[17676].lon,
      elevationM: BURSA_KNOWN_SNOW_STATION_META[17676].elevationM,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      snowDepthCm: uludagStationSnowCm,
      stationName: BURSA_KNOWN_SNOW_STATION_META[17676].labelTr
    });
  }
  const scopedLiveSnowpackCm = resolveBursaScopedSnowpackCm({
    targetLat,
    targetLon,
    targetElevationM: profile.effectiveElevationM,
    targetSubBasin: profile.subBasin,
    targetPreferredIstNo: profile.mgmSondurumIstNo,
    candidates: snowCandidates
  });

  return {
    mesh: cloned,
    profile,
    targetPointSpec,
    rescuedStationIds,
    easternBarrierAlignedIds,
    liveSnowpackCm: scopedLiveSnowpackCm
  };
}

export interface BursaDistrictHourlyMgmResult {
  readonly districtKey: string;
  readonly queriedIstNo: number;
  readonly fetchedAtIso: string;
  readonly available: boolean;
  readonly hourlySteps: Map<string, MgmHourlyStep>;
  /**
   * Resolves district-scoped MGM wetness for `utcHourKey` ("YYYY-MM-DDTHH:00") WITHOUT leaking
   * `17116` Osmangazi rain into Keles, Inegol, Karacabey, or other distinct districts.
   */
  readonly resolveIsLocalMgmWet: (
    utcHourKey: string,
    mgmDistrictDay?: MgmDailyDistrictDay | null
  ) => boolean | null;
}

export interface FetchBursaDistrictHourlyMgmOptions {
  nowMs?: number;
  timeoutMs?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}

export function resolveLocalMgmWetForHour(
  hourlySteps: ReadonlyMap<string, MgmHourlyStep>,
  utcHourKey: string,
  mgmDistrictDay?: MgmDailyDistrictDay | null
): boolean | null {
  const step = hourlySteps.get(utcHourKey.slice(0, 16));
  if (step) return step.isWet;
  if (mgmDistrictDay !== null && mgmDistrictDay !== undefined) {
    return mgmDistrictDay.isWet ? null : false;
  }
  return null;
}

/**
 * Fetches and caches (15-minute singleflight) the target Bursa district's OWN nearest MGM hourly
 * ALARO table (`tahminler/saatlik?istno=...`), preventing `17116` Osmangazi wetness from leaking
 * into outer or coastal districts (`Keles`, `Inegol`, `Karacabey`, `Mudanya`, `Uludag`, etc.).
 */
export async function fetchBursaDistrictHourlyMgm(
  target: BursaOriginLocationInput | BursaDistrictProfile | string,
  opts: FetchBursaDistrictHourlyMgmOptions = {}
): Promise<BursaDistrictHourlyMgmResult> {
  const profile = resolveBursaDistrictProfile(target);

  const candidateIstNos: number[] = [];
  if (
    profile.districtKey === "bursa-merkez" ||
    profile.districtKey === "osmangazi" ||
    profile.districtKey === "cekirge"
  ) {
    candidateIstNos.push(17116);
  } else {
    if (profile.mgmSaatlikIstNo && profile.mgmSaatlikIstNo !== 17116) {
      candidateIstNos.push(profile.mgmSaatlikIstNo);
    }
    if (profile.mgmSondurumIstNo && !candidateIstNos.includes(profile.mgmSondurumIstNo)) {
      candidateIstNos.push(profile.mgmSondurumIstNo);
    }
    if (profile.mgmGunlukIstNo && !candidateIstNos.includes(profile.mgmGunlukIstNo)) {
      candidateIstNos.push(profile.mgmGunlukIstNo);
    }
  }

  const primaryIstNo = candidateIstNos[0] ?? profile.mgmSondurumIstNo;
  const cacheKey = `${profile.districtKey}:${primaryIstNo}`;
  const nowMs = opts.nowMs ?? Date.now();

  const materializeResult = (
    entry: InternalDistrictHourlyCacheEntry
  ): BursaDistrictHourlyMgmResult => {
    const hourlySteps = cloneHourlyMap(entry.steps);
    return {
      districtKey: entry.districtKey,
      queriedIstNo: entry.queriedIstNo,
      fetchedAtIso: entry.fetchedAtIso,
      available: entry.available,
      hourlySteps,
      resolveIsLocalMgmWet: (utcHourKey, mgmDistrictDay) =>
        resolveLocalMgmWetForHour(hourlySteps, utcHourKey, mgmDistrictDay)
    };
  };

  const cached = cachedDistrictHourlyMgm.get(cacheKey);
  if (!opts.forceRefresh && cached && cached.expiresAtMs > nowMs) {
    return materializeResult(cached.result);
  }

  let inflight = inFlightDistrictHourlyMgm.get(cacheKey);
  if (!inflight || opts.forceRefresh) {
    const timeoutMs = opts.timeoutMs ?? 4200;
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;

    inflight = (async (): Promise<InternalDistrictHourlyCacheEntry> => {
      try {
        let resolvedMap = new Map<string, MgmHourlyStep>();
        let usedIstNo = primaryIstNo;
        let anyHttpOk = false;

        for (const istNo of candidateIstNos) {
          const resp = await safeMgmJsonFetch(
            `https://servis.mgm.gov.tr/web/tahminler/saatlik?istno=${istNo}`,
            timeoutMs,
            fetchFn
          );
          if (resp.ok) {
            anyHttpOk = true;
            const parsed = parseMgmHourlyTahminPayload(resp.data);
            if (parsed.size > 0) {
              resolvedMap = parsed;
              usedIstNo = istNo;
              break;
            }
          }
        }

        const entry: InternalDistrictHourlyCacheEntry = {
          districtKey: profile.districtKey,
          queriedIstNo: usedIstNo,
          fetchedAtIso: new Date(nowMs).toISOString(),
          available: resolvedMap.size > 0,
          steps: Object.freeze(Array.from(resolvedMap.entries()))
        };

        if (anyHttpOk) {
          cachedDistrictHourlyMgm.set(cacheKey, {
            expiresAtMs: nowMs + BURSA_DISTRICT_CACHE_TTL_MS,
            result: entry
          });
        }
        return entry;
      } catch {
        return {
          districtKey: profile.districtKey,
          queriedIstNo: primaryIstNo,
          fetchedAtIso: new Date(nowMs).toISOString(),
          available: false,
          steps: Object.freeze([])
        };
      } finally {
        inFlightDistrictHourlyMgm.delete(cacheKey);
      }
    })();

    inFlightDistrictHourlyMgm.set(cacheKey, inflight);
  }

  const settled = await inflight;
  return materializeResult(settled);
}

// ============================================================================
// 5. Inner-Ring (`INNER_EMOS`) Pseudo-Adiabatic 100m Reduction Wrapper
// ============================================================================

export function computeBursaInnerRingEmosWeight(
  lat: number,
  lon: number,
  targetElevationM: number
): number {
  const dist17116Km = haversineKm(
    lat,
    lon,
    BURSA_CANONICAL_WMO_17116.lat,
    BURSA_CANONICAL_WMO_17116.lon
  );
  const deltaZM = Math.abs(targetElevationM - 100);
  const w = Math.exp(-((dist17116Km / 36) ** 2) - ((deltaZM / 650) ** 2));
  return Number(clamp(w, 0, 1).toFixed(4));
}

function shiftTempSnapshotTo100m(
  snap: HybridModelSnapshot,
  deltaAddC: number
): HybridModelSnapshot {
  const shift = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v + deltaAddC : null;
  return {
    ecmwfIfs: shift(snap.ecmwfIfs),
    ecmwfAifs: shift(snap.ecmwfAifs),
    icon: shift(snap.icon),
    ukmo: shift(snap.ukmo),
    gfs: shift(snap.gfs),
    meteofrance: shift(snap.meteofrance),
    gem: shift(snap.gem),
    jma: shift(snap.jma)
  };
}

function computeSnapshotConsensusMedian(snap: HybridModelSnapshot, fallback: number): number {
  const vals = [
    snap.ecmwfIfs,
    snap.ecmwfAifs,
    snap.icon,
    snap.ukmo,
    snap.meteofrance,
    snap.gfs,
    snap.gem,
    snap.jma
  ].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (vals.length === 0) return fallback;
  vals.sort((a, b) => a - b);
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 === 1 ? vals[mid] : 0.5 * (vals[mid - 1] + vals[mid]);
}

function estimateOsmangazi17116UhiExcessC(params: {
  localHourTrt: number;
  isNight: boolean;
  cloudCoverPct: number;
  windSpeedKmh: number;
}): number {
  const h = ((Math.round(params.localHourTrt) % 24) + 24) % 24;
  let nocturnalPhase = 0.08;
  if (params.isNight || h >= 21 || h <= 6) {
    nocturnalPhase = h >= 22 || h <= 5 ? 1.0 : 0.82;
  } else if (h >= 18 && h < 21) {
    nocturnalPhase = 0.28 + ((h - 18) / 3) * 0.54;
  } else if (h >= 7 && h <= 9) {
    nocturnalPhase = 0.52 - ((h - 7) / 3) * 0.4;
  }

  const cloudFrac = clamp(params.cloudCoverPct / 100, 0, 1);
  const clearSkyFactor = Math.max(0.15, 1 - 0.78 * cloudFrac * cloudFrac);
  const windMs = Math.max(0, params.windSpeedKmh) / 3.6;
  const calmFactor = 1 / Math.sqrt(1 + (windMs / 2.8) ** 2);

  return 1.85 * nocturnalPhase * clearSkyFactor * calmFactor;
}

export interface BursaInnerRingHourlyTempInput {
  profile: BursaDistrictProfile;
  leadHours: number;
  utcDate: Date;
  localHourTrt: number;
  isNight?: boolean;
  /** Local NWP temperature snapshot already at target `(lat, lon, targetElevationM)` */
  tempSnapshot: HybridModelSnapshot;
  precipSnapshot: HybridModelSnapshot;
  neighborMedians: {
    minus3h: number;
    minus2h?: number;
    minus1h: number;
    plus1h: number;
    plus2h?: number;
    plus3h: number;
    min24h: number;
    max24h: number;
  };
  physicalDrivers?: BursaPhysicalStepDrivers;
  /** Local NWP consensus / Kalman fallback at `targetElevationM` */
  localNwpConsensusC?: number;
  targetElevationM?: number;
  /** Set `true` only if `tempSnapshot` was fetched at fixed 100 m instead of local `targetElevationM` */
  inputsAlreadyAt100m?: boolean;
  /** Pseudo-adiabatic reduction lapse rate in K/km (default `6.0`) */
  gammaEffKPerKm?: number;
  liveOriginResidualC?: number | null;
  originLocalHourTrt?: number | null;
  sameHour24hResidualC?: number | null;
  rollingOriginAirmassResidualC?: number | null;
  lapseRateCPerKm?: number;
  verticalProfile?: LiveVerticalProfile | null;
  mgmOfficialHourlyTempC?: number | null;
  /** Elevation (m) of `mgmOfficialHourlyTempC` (defaults to 100 for 17116, or station elev if local) */
  mgmHourlyReferenceElevationM?: number;
  marmaraSstC?: number | null;
  mgmDistrictDay?: MgmDailyDistrictDay | null;
}

export interface BursaInnerRingHourlyTempResult {
  readonly temperatureC: number;
  readonly emos100mReducedInputShiftC: number;
  readonly rawEmosAtTargetC: number;
  readonly uhiStrippedOffsetC: number;
  readonly coastalAndBasinOffsetC: number;
  readonly wEmos: number;
  readonly localNwpConsensusC: number;
  readonly gammaEffKPerKm: number;
}

/**
 * Evaluates Inner-Ring (`INNER_EMOS`: Osmangazi, Yildirim, Nilufer, Gursu, Kestel, Cekirge,
 * Mudanya, Gemlik) hourly temperature WITHOUT double-elevation cooling:
 *  1. Pseudo-adiabatically reduces local `z_t` NWP model temperatures back to `100 m`:
 *     `T_{m,100} = T_m(z_t) + Gamma_eff * (z_t - 100) / 1000` (`Gamma_eff = 6.0 K/km`).
 *  2. Invokes `predictBursaTrainedTempC` on the `100 m`-equivalent snapshot with `targetElevationM = z_t`.
 *  3. Strips Osmangazi urban heat island excess by `-(1 - uhiFactor) * deltaUhiC` and applies
 *     Marmara coastal SST / drainage basin adjustments.
 *  4. Smoothly blends with `localNwpConsensusC` via `w_emos = exp(-(d_17116/36)^2 - (dz/650)^2)`.
 */
export function evaluateBursaInnerRingHourlyTemp(
  input: BursaInnerRingHourlyTempInput
): BursaInnerRingHourlyTempResult {
  const zTarget =
    input.targetElevationM !== undefined && Number.isFinite(input.targetElevationM)
      ? input.targetElevationM
      : input.profile.effectiveElevationM;

  const gammaEff =
    input.gammaEffKPerKm !== undefined && Number.isFinite(input.gammaEffKPerKm)
      ? clamp(input.gammaEffKPerKm, 4.5, 8.5)
      : 6.0;

  const shiftTo100mC = input.inputsAlreadyAt100m
    ? 0
    : gammaEff * ((zTarget - 100) / 1000);

  const reducedTempSnap =
    shiftTo100mC === 0
      ? input.tempSnapshot
      : shiftTempSnapshotTo100m(input.tempSnapshot, shiftTo100mC);

  const nm = input.neighborMedians;
  const reducedNeighbors = {
    minus3h: nm.minus3h + shiftTo100mC,
    minus2h: nm.minus2h !== undefined ? nm.minus2h + shiftTo100mC : undefined,
    minus1h: nm.minus1h + shiftTo100mC,
    plus1h: nm.plus1h + shiftTo100mC,
    plus2h: nm.plus2h !== undefined ? nm.plus2h + shiftTo100mC : undefined,
    plus3h: nm.plus3h + shiftTo100mC,
    min24h: nm.min24h + shiftTo100mC,
    max24h: nm.max24h + shiftTo100mC
  };

  const pd = input.physicalDrivers;
  const reducedDewC =
    pd?.dewPointC !== null && pd?.dewPointC !== undefined && Number.isFinite(pd.dewPointC)
      ? pd.dewPointC + (input.inputsAlreadyAt100m ? 0 : 2.0 * ((zTarget - 100) / 1000))
      : pd?.dewPointC;

  const mgmRefElev = input.mgmHourlyReferenceElevationM ?? 100;
  const mgmAt100mC =
    input.mgmOfficialHourlyTempC !== null &&
    input.mgmOfficialHourlyTempC !== undefined &&
    Number.isFinite(input.mgmOfficialHourlyTempC)
      ? input.mgmOfficialHourlyTempC + gammaEff * ((mgmRefElev - 100) / 1000)
      : null;

  const localConsensusBaseC =
    input.localNwpConsensusC !== undefined && Number.isFinite(input.localNwpConsensusC)
      ? input.localNwpConsensusC
      : computeSnapshotConsensusMedian(
          input.tempSnapshot,
          nm.minus1h - (input.inputsAlreadyAt100m ? shiftTo100mC : 0)
        );

  const rawEmosPred = predictBursaTrainedTempC({
    leadHours: input.leadHours,
    utcDate: input.utcDate,
    localHourTrt: input.localHourTrt,
    tempSnapshot: reducedTempSnap,
    precipSnapshot: input.precipSnapshot,
    neighborMedians: reducedNeighbors,
    physicalDrivers: pd ? { ...pd, dewPointC: reducedDewC } : undefined,
    targetElevationM: zTarget,
    liveOriginResidualC: input.liveOriginResidualC,
    originLocalHourTrt: input.originLocalHourTrt,
    sameHour24hResidualC: input.sameHour24hResidualC,
    rollingOriginAirmassResidualC: input.rollingOriginAirmassResidualC,
    lapseRateCPerKm: input.lapseRateCPerKm ?? -gammaEff,
    verticalProfile: input.verticalProfile ?? null,
    mgmOfficialHourlyTempC: mgmAt100mC
  });

  const rawEmosAtTargetC = rawEmosPred ?? localConsensusBaseC;

  if (input.profile.isCanonicalWmoCenter && Math.abs(zTarget - 100) <= 1) {
    return {
      temperatureC: Number(rawEmosAtTargetC.toFixed(2)),
      emos100mReducedInputShiftC: 0,
      rawEmosAtTargetC: Number(rawEmosAtTargetC.toFixed(2)),
      uhiStrippedOffsetC: 0,
      coastalAndBasinOffsetC: 0,
      wEmos: 1,
      localNwpConsensusC: Number(localConsensusBaseC.toFixed(2)),
      gammaEffKPerKm: gammaEff
    };
  }

  const trtH = ((Math.round(input.localHourTrt) % 24) + 24) % 24;
  const inferredNight = input.isNight ?? (trtH >= 20 || trtH <= 6);
  const cloudPct = pd?.cloudCoverPct ?? 35;
  const windKmh = pd?.windSpeedKmh ?? 8.5;
  const windDir = pd?.windDirDeg ?? 0;

  const deltaUhiC = estimateOsmangazi17116UhiExcessC({
    localHourTrt: trtH,
    isNight: inferredNight,
    cloudCoverPct: cloudPct,
    windSpeedKmh: windKmh
  });
  const uhiStrippedOffsetC = -(1 - clamp(input.profile.uhiFactor, 0, 1)) * deltaUhiC;

  let coastalAndBasinOffsetC = 0;
  if (
    input.profile.subBasin === "MARMARA_COAST_GULF" &&
    input.marmaraSstC !== null &&
    input.marmaraSstC !== undefined &&
    Number.isFinite(input.marmaraSstC)
  ) {
    const airSeaDiff = input.marmaraSstC - rawEmosAtTargetC;
    const isOnshore = isAngleInSectorDeg(windDir, 300, 65);
    const onshoreGain = isOnshore ? 0.3 : 0.14;
    coastalAndBasinOffsetC += clamp(
      onshoreGain * input.profile.coastalMaritimity * airSeaDiff,
      -2.8,
      2.4
    );
  } else if (input.profile.coldPoolStrength >= 0.4 && inferredNight && windKmh < 11) {
    const clearFrac = Math.max(0.15, 1 - 0.75 * (cloudPct / 100) ** 2);
    const drainageExtra =
      -0.65 * (input.profile.coldPoolStrength - 0.25) * clearFrac * (1 - windKmh / 14);
    coastalAndBasinOffsetC += clamp(drainageExtra, -1.2, 0);
  }

  if (input.mgmDistrictDay) {
    const expectedElevDelta = -6.0 * ((zTarget - 100) / 1000);
    const resMin = input.mgmDistrictDay.deltaMinVs17116C - expectedElevDelta;
    const resMax = input.mgmDistrictDay.deltaMaxVs17116C - expectedElevDelta;
    const diurnalMix = 0.5 * (1 - Math.cos(((trtH - 5) * Math.PI) / 12));
    const mgmHoriz = clamp((1 - diurnalMix) * resMin + diurnalMix * resMax, -3.2, 2.8);
    coastalAndBasinOffsetC = 0.68 * coastalAndBasinOffsetC + 0.32 * mgmHoriz;
  }

  const emosBranchTempC = rawEmosAtTargetC + uhiStrippedOffsetC + coastalAndBasinOffsetC;

  let anchoredLocalConsensusC = localConsensusBaseC;
  if (
    input.leadHours >= 0 &&
    input.leadHours <= 24 &&
    input.liveOriginResidualC !== null &&
    input.liveOriginResidualC !== undefined &&
    Number.isFinite(input.liveOriginResidualC)
  ) {
    const origTrt = input.originLocalHourTrt ?? trtH;
    const crossesBreakup =
      (origTrt <= 8 || origTrt >= 22) && trtH >= 11 && trtH <= 17 && input.leadHours >= 3;
    const phi = crossesBreakup ? 0.78 : 0.855;
    anchoredLocalConsensusC +=
      phi ** input.leadHours * clamp(input.liveOriginResidualC, -4.5, 4.5);
  }

  const wEmos = computeBursaInnerRingEmosWeight(input.profile.lat, input.profile.lon, zTarget);
  const blendedTempC = wEmos * emosBranchTempC + (1 - wEmos) * anchoredLocalConsensusC;

  return {
    temperatureC: Number(blendedTempC.toFixed(2)),
    emos100mReducedInputShiftC: Number(shiftTo100mC.toFixed(3)),
    rawEmosAtTargetC: Number(rawEmosAtTargetC.toFixed(2)),
    uhiStrippedOffsetC: Number(uhiStrippedOffsetC.toFixed(2)),
    coastalAndBasinOffsetC: Number(coastalAndBasinOffsetC.toFixed(2)),
    wEmos,
    localNwpConsensusC: Number(anchoredLocalConsensusC.toFixed(2)),
    gammaEffKPerKm: gammaEff
  };
}

export interface BursaInnerRingHourlyPrecipInput {
  profile: BursaDistrictProfile;
  leadHours: number;
  precipSnapshot: HybridModelSnapshot;
  modelWeights?: Partial<Record<CoreModelKey, number>>;
  ensemblePopPct?: number | null;
  ensembleP75Mm?: number | null;
  windowPrecipMediansMm?: number[];
  windowMaxWetFrac?: number;
  spatialNeighborhoodMm?: number[];
  physicalDrivers?: BursaPhysicalStepDrivers;
  temp2mC: number;
  relHumidityPct: number;
  targetElevationM?: number;
  isLocalMgmWet?: boolean | null;
  marmaraSstC?: number | null;
  temp850C?: number | null;
  baseFusedPrecipMm?: number;
  virgaVetoed?: boolean;
}

export interface BursaInnerRingHourlyPrecipResult {
  readonly isWet: boolean;
  readonly popPct: number;
  readonly qpfMmHr: number;
  readonly wEmos: number;
  readonly precipMultiplier: number;
  readonly phase: HydrometeorPhaseV4;
  readonly snowLineElevationM: number;
  readonly activeMechanism: BursaDistrictMechanismTag;
}

/**
 * Evaluates Inner-Ring (`INNER_EMOS`) hourly precipitation by blending `predictBursaTrainedPrecip`
 * (`w_emos`) with local PM-QM precipitation (`1 - w_emos`), applying Marmara coastal convergence
 * / Cekirge upslope modifiers, and isolating MGM wetness to `isLocalMgmWet`.
 */
export function evaluateBursaInnerRingHourlyPrecip(
  input: BursaInnerRingHourlyPrecipInput
): BursaInnerRingHourlyPrecipResult {
  const zTarget =
    input.targetElevationM !== undefined && Number.isFinite(input.targetElevationM)
      ? input.targetElevationM
      : input.profile.effectiveElevationM;

  const wEmos = input.profile.isCanonicalWmoCenter
    ? 1.0
    : computeBursaInnerRingEmosWeight(input.profile.lat, input.profile.lon, zTarget);

  const windDir = input.physicalDrivers?.windDirDeg ?? 0;
  const windKmh = input.physicalDrivers?.windSpeedKmh ?? 10;
  const pressHpa = input.physicalDrivers?.pressureMslHpa ?? 1015;
  const cloudPct = input.physicalDrivers?.cloudCoverPct ?? 50;

  let precipMultiplier = 1.0;
  let activeMechanism: BursaDistrictMechanismTag = "STANDARD_PROFILE";

  const isOpenMarmaraDekWind = isAngleInSectorDeg(windDir, 295, 355) && windKmh >= 14;
  const isNortherlyOnshore = isAngleInSectorDeg(windDir, 315, 65) && windKmh >= 12;
  const isSoutherlyLodos = isAngleInSectorDeg(windDir, 175, 250) && windKmh >= 18;

  if (input.profile.subBasin === "MARMARA_COAST_GULF" && isOpenMarmaraDekWind) {
    const sstDiff =
      input.marmaraSstC !== null &&
      input.marmaraSstC !== undefined &&
      input.temp850C !== null &&
      input.temp850C !== undefined
        ? input.marmaraSstC - input.temp850C
        : 9.0;
    if (sstDiff >= 12.5 && input.relHumidityPct >= 75) {
      precipMultiplier = clamp(1.08 + 0.04 * (sstDiff - 12.0), 1.08, 1.28);
      activeMechanism = "MARMARA_SEA_EFFECT_DEK";
    } else {
      precipMultiplier = 1.05;
      activeMechanism = "POYRAZ_UPSLOPE_ENHANCEMENT";
    }
  } else if (
    input.profile.subBasin === "MARMARA_COAST_GULF" &&
    isNortherlyOnshore &&
    input.relHumidityPct >= 78
  ) {
    precipMultiplier = 1.05;
    activeMechanism = "POYRAZ_UPSLOPE_ENHANCEMENT";
  } else if (zTarget >= 350 && isNortherlyOnshore && input.relHumidityPct >= 75) {
    precipMultiplier = clamp(1.06 + ((zTarget - 250) / 1000) * 0.25, 1.06, 1.24);
    activeMechanism = "POYRAZ_UPSLOPE_ENHANCEMENT";
  } else if (isSoutherlyLodos && input.relHumidityPct < 55 && zTarget <= 350) {
    precipMultiplier = 0.82;
    activeMechanism = "LODOS_DRY_FOEHN";
  }

  const regime: BursaSynopticRegime = classifyBursaSynopticRegime({
    windDir10mDeg: windDir,
    windSpeed10mKt: windKmh * 0.539957,
    pressureMslHpa: pressHpa,
    cloudCoverPct: cloudPct,
    localHour: 12,
    month: 1
  });

  const modelKeys: readonly CoreModelKey[] = [
    "ecmwfIfs",
    "ecmwfAifs",
    "icon",
    "ukmo",
    "meteofrance",
    "gfs",
    "gem",
    "jma"
  ];
  const pmqm = fusePrecipitationPmqm({
    leadHours: input.leadHours,
    regime,
    modelPrecipMm: modelKeys.map((mk) => ({
      modelKey: mk,
      precipMmHr: Math.max(0, (input.precipSnapshot[mk] ?? 0) * precipMultiplier),
      weight: input.modelWeights?.[mk] ?? 0.125
    })),
    spatialNeighborhoodMm: input.spatialNeighborhoodMm,
    temporalWindowPopPct:
      input.windowMaxWetFrac !== undefined ? Math.round(input.windowMaxWetFrac * 100) : null,
    mgmOfficialWet: input.isLocalMgmWet ?? null,
    ensemblePopPct: input.ensemblePopPct ?? null,
    ensembleP75Mm: input.ensembleP75Mm ?? null,
    temp2mC: input.temp2mC,
    relHumidityPct: input.relHumidityPct,
    temp850C: input.temp850C ?? null,
    targetElevationM: zTarget
  });

  const trained = predictBursaTrainedPrecip({
    leadHours: input.leadHours,
    precipSnapshot: input.precipSnapshot,
    ensemblePopPct: input.ensemblePopPct ?? null,
    windowPrecipMediansMm: input.windowPrecipMediansMm,
    windowMaxWetFrac: input.windowMaxWetFrac,
    physicalDrivers: input.physicalDrivers,
    temp2mC: input.temp2mC
  });

  if (input.virgaVetoed) {
    return {
      isWet: false,
      popPct: Math.min(34, Math.round(wEmos * trained.popPct + (1 - wEmos) * pmqm.calibratedPopPct)),
      qpfMmHr: 0,
      wEmos,
      precipMultiplier: 0,
      phase: "none",
      snowLineElevationM: pmqm.snowLineElevationM,
      activeMechanism
    };
  }

  let blendedPop = Math.round(wEmos * trained.popPct + (1 - wEmos) * pmqm.calibratedPopPct);
  if (input.isLocalMgmWet === true && blendedPop >= 32) {
    blendedPop = Math.min(100, blendedPop + 6);
  } else if (input.isLocalMgmWet === false && blendedPop <= 46) {
    blendedPop = Math.max(0, blendedPop - 6);
  }

  const isWet =
    wEmos >= 0.72
      ? trained.isWet || (pmqm.isWetHour && blendedPop >= 48)
      : (trained.isWet && pmqm.calibratedPopPct >= 36) || pmqm.isWetHour || blendedPop >= 46;

  if (!isWet) {
    return {
      isWet: false,
      popPct: Math.min(44, blendedPop),
      qpfMmHr: 0,
      wEmos,
      precipMultiplier: Number(precipMultiplier.toFixed(3)),
      phase: "none",
      snowLineElevationM: pmqm.snowLineElevationM,
      activeMechanism
    };
  }

  const baseLocalMm = Math.max(input.baseFusedPrecipMm ?? 0, pmqm.qpfMmHr);
  const emosSideMm =
    (0.58 * trained.qpfMmHr + 0.42 * Math.max(baseLocalMm, trained.qpfMmHr)) * precipMultiplier;
  const qpfMmHr = Number(
    Math.max(0.1, wEmos * emosSideMm + (1 - wEmos) * Math.max(0.1, baseLocalMm)).toFixed(2)
  );

  return {
    isWet: true,
    popPct: Math.max(48, blendedPop),
    qpfMmHr,
    wEmos,
    precipMultiplier: Number(precipMultiplier.toFixed(3)),
    phase: pmqm.phase === "none" ? (input.temp2mC <= 0.6 ? "wet_snow" : "rain") : pmqm.phase,
    snowLineElevationM: pmqm.snowLineElevationM,
    activeMechanism
  };
}

// ============================================================================
// 6. Outer-Ring (`OUTER_SYNOPTIC` — 10 Districts + Uludag) Engine & Gauge Gate
// ============================================================================

export interface BursaOuterRingHourlyInput {
  profile: BursaDistrictProfile;
  leadHours: number;
  localHourTrt: number;
  month: number; // 1..12
  isNight: boolean;
  /** Baseline local NWP / Kalman consensus temperature at `targetElevationM` (BEFORE any `vertPhys` Foehn delta) */
  baseTemp2mC: number;
  dewPoint2mC: number;
  relHumidityPct?: number;
  pressureMslHpa: number;
  cloudCoverPct: number;
  wind10mSpeedKmh: number;
  wind10mGustKmh?: number;
  wind10mDirDeg: number;
  wind850SpeedKmh?: number | null;
  wind850DirDeg?: number | null;
  temp850C?: number | null;
  temp925C?: number | null;
  levels?: readonly PressureLevelSlice[];
  /** Optional `solveVerticalColumnPhysics` output if caller ran it — fake lee Foehn / Marmara DEK will be neutralized! */
  upstreamVertPhys?: VerticalPhysicsAdjustment | null;
  precipSnapshot?: HybridModelSnapshot | null;
  modelWeights?: Partial<Record<CoreModelKey, number>>;
  basePrecipMmHr?: number;
  ensemblePopPct?: number | null;
  ensembleP75Mm?: number | null;
  temporalWindowPopPct?: number | null;
  targetElevationM?: number;
  liveOriginResidualC?: number | null;
  liveSnowpackCm?: number | null;
  marmaraSstC?: number | null;
  isLocalMgmWet?: boolean | null;
  localMgmHourlyStep?: MgmHourlyStep | null;
  mgmHourlyReferenceElevationM?: number;
  mgmDistrictDay?: MgmDailyDistrictDay | null;
}

export interface BursaOuterRingHourlyResult {
  readonly temperatureC: number;
  readonly tempDeltaC: number;
  readonly dewPointC: number;
  readonly relHumidityPct: number;
  readonly windSpeedKmh: number;
  readonly windGustKmh: number;
  readonly windSpeedMultiplier: number;
  readonly precipMultiplier: number;
  readonly isWet: boolean;
  readonly popPct: number;
  readonly qpfMmHr: number;
  readonly phase: HydrometeorPhaseV4;
  readonly snowLineElevationM: number;
  readonly foehnCancelledOnSouthSlope: boolean;
  readonly dekSuppressedNoWaterBody: boolean;
  readonly coldWedgeGuardActive: boolean;
  readonly activeMechanism: BursaDistrictMechanismTag;
  readonly microclimateTags: readonly string[];
}

/**
 * Evaluates Outer-Ring (`OUTER_SYNOPTIC` — Karacabey, Mustafakemalpasa, Iznik, Orhangazi,
 * Yenisehir, Inegol, Orhaneli, Keles, Buyukorhan, Harmancik + Uludag 1850m) hourly physics:
 *  - `SOUTH_ULUDAG_MOUNTAIN`:
 *      * Southerly flow (`150..250 deg`): cancels Lodos dry Foehn warming & applies windward
 *        `UPSLOPE_OROGRAPHIC` precipitation multiplier (`1.12..1.45`) + moist adiabatic cooling.
 *      * Northerly Poyraz flow (`330..60 deg`): applies southern lee `RAIN_SHADOW` (`0.72..0.88`)
 *        and enforces `waterBodies: []` -> ZERO fake Marmara Sea-Effect DEK!
 *  - `EAST_YENISEHIR_INEGOL` & `NORTH_IZNIK_GRABEN`:
 *      * When surface wind is weak (`< 14 km/h`) and an inversion is present, activates
 *        `COLD_WEDGE_GUARD` to block upper-level Lodos warm air from breaking the valley cold pool.
 *  - `WEST_ULUABAT_CORRIDOR`:
 *      * Models Karacabey Bogazi gap Venturi acceleration & Marmara Poyraz/DEK corridor inflow.
 */
export function evaluateBursaOuterRingHourly(
  input: BursaOuterRingHourlyInput
): BursaOuterRingHourlyResult {
  const zTarget =
    input.targetElevationM !== undefined && Number.isFinite(input.targetElevationM)
      ? input.targetElevationM
      : input.profile.effectiveElevationM;

  const rhIn =
    input.relHumidityPct !== undefined && Number.isFinite(input.relHumidityPct)
      ? clamp(input.relHumidityPct, 2, 100)
      : computeRelHumidityFromDewPoint(input.baseTemp2mC, input.dewPoint2mC);

  const lvl925 = input.levels?.find((l) => l.pressureHpa === 925);
  const lvl850 = input.levels?.find((l) => l.pressureHpa === 850);

  const t925 =
    input.temp925C !== null && input.temp925C !== undefined
      ? input.temp925C
      : (lvl925?.tempC ?? null);
  const t850 =
    input.temp850C !== null && input.temp850C !== undefined
      ? input.temp850C
      : (lvl850?.tempC ?? null);
  const dir850 =
    input.wind850DirDeg !== null && input.wind850DirDeg !== undefined
      ? input.wind850DirDeg
      : (lvl850?.windDirDeg ?? input.wind10mDirDeg);
  const spd850Kmh =
    input.wind850SpeedKmh !== null && input.wind850SpeedKmh !== undefined
      ? input.wind850SpeedKmh
      : lvl850
        ? lvl850.windSpeedKt * 1.852
        : input.wind10mSpeedKmh * 1.45;

  const tags = new Set<string>();
  let tempDeltaC = 0;
  let precipMultiplier = 1.0;
  let windSpeedMultiplier = 1.0;
  let windGustMultiplier = 1.0;
  let foehnCancelledOnSouthSlope = false;
  let dekSuppressedNoWaterBody = false;
  let coldWedgeGuardActive = false;
  let activeMechanism: BursaDistrictMechanismTag = "STANDARD_PROFILE";

  const hasMarmaraWater = input.profile.waterBodies.includes("MARMARA_SEA");
  if (!hasMarmaraWater && input.upstreamVertPhys?.activeMechanism === "MARMARA_SEA_EFFECT_DEK") {
    dekSuppressedNoWaterBody = true;
  }

  const isSoutherlyFlow =
    isAngleInSectorDeg(input.wind10mDirDeg, 150, 250) ||
    (spd850Kmh >= 18 && isAngleInSectorDeg(dir850, 150, 250));

  const isNortherlyPoyrazFlow =
    isAngleInSectorDeg(input.wind10mDirDeg, 330, 60) ||
    (spd850Kmh >= 18 && isAngleInSectorDeg(dir850, 330, 60));

  if (input.profile.subBasin === "SOUTH_ULUDAG_MOUNTAIN") {
    if (!hasMarmaraWater) {
      dekSuppressedNoWaterBody = true;
    }

    const effSouthFlowKmh = Math.max(
      isAngleInSectorDeg(input.wind10mDirDeg, 150, 250) ? input.wind10mSpeedKmh : 0,
      isAngleInSectorDeg(dir850, 150, 250) ? spd850Kmh * 0.85 : 0
    );
    const effNorthFlowKmh = Math.max(
      isAngleInSectorDeg(input.wind10mDirDeg, 330, 60) ? input.wind10mSpeedKmh : 0,
      isAngleInSectorDeg(dir850, 330, 60) ? spd850Kmh * 0.85 : 0
    );

    if (isSoutherlyFlow && effSouthFlowKmh >= 10) {
      foehnCancelledOnSouthSlope = true;
      activeMechanism = "UPSLOPE_OROGRAPHIC";
      tags.add("UPSLOPE_OROGRAPHIC");

      const align = Math.max(
        sectorAlignmentCosine(input.wind10mDirDeg, 200, 55),
        sectorAlignmentCosine(dir850, 200, 55)
      );
      const speedNorm = clamp((effSouthFlowKmh - 8) / 36, 0.05, 1.0);
      const moistFactor = clamp((rhIn - 45) / 45, 0.25, 1.0);
      precipMultiplier = clamp(
        1.12 + 0.33 * speedNorm * (0.45 + 0.55 * align) * moistFactor,
        1.12,
        1.45
      );

      if (input.profile.lodosFoehnSign < 0) {
        tempDeltaC -= clamp(0.25 + 0.65 * speedNorm * moistFactor, 0.2, 0.9);
      }
    } else if (isNortherlyPoyrazFlow && effNorthFlowKmh >= 10) {
      if (input.profile.lodosFoehnSign < 0 || zTarget < 1550) {
        activeMechanism = "RAIN_SHADOW";
        tags.add("RAIN_SHADOW");
        const alignN = Math.max(
          sectorAlignmentCosine(input.wind10mDirDeg, 15, 50),
          sectorAlignmentCosine(dir850, 15, 50)
        );
        const speedNormN = clamp((effNorthFlowKmh - 8) / 34, 0, 1);
        precipMultiplier = clamp(0.88 - 0.16 * speedNormN * (0.5 + 0.5 * alignN), 0.72, 0.88);
      } else {
        activeMechanism = "POYRAZ_UPSLOPE_ENHANCEMENT";
        tags.add("POYRAZ_UPSLOPE_ENHANCEMENT");
        precipMultiplier = clamp(1.06 + ((effNorthFlowKmh - 10) / 45) * 0.18, 1.04, 1.24);
      }
    }
  }

  if (
    input.profile.subBasin === "EAST_YENISEHIR_INEGOL" ||
    input.profile.subBasin === "NORTH_IZNIK_GRABEN"
  ) {
    const clearSkyFrac = Math.max(0, 1 - (input.cloudCoverPct / 100) ** 2);
    const hasThermalInversion =
      (t925 !== null && t925 > input.baseTemp2mC + 0.25) ||
      (t850 !== null && t850 > input.baseTemp2mC - 3.2) ||
      (input.isNight && clearSkyFrac >= 0.35 && input.wind10mSpeedKmh < 11) ||
      ((input.liveSnowpackCm ?? 0) >= 2 && input.wind10mSpeedKmh < 12);

    if (input.wind10mSpeedKmh < 14 && hasThermalInversion) {
      coldWedgeGuardActive = true;
      activeMechanism = "COLD_WEDGE_GUARD";
      tags.add("COLD_WEDGE_GUARD");

      const calmRatio = clamp(1 - input.wind10mSpeedKmh / 14, 0.1, 1.0);
      const invExcessC = Math.max(
        0.5,
        t925 !== null
          ? t925 - input.baseTemp2mC
          : t850 !== null
            ? t850 - (input.baseTemp2mC - 5.5)
            : 1.4
      );
      const snowBoost = (input.liveSnowpackCm ?? 0) >= 2 ? 1.25 : 1.0;
      const southerlyOverrun = isSoutherlyFlow && spd850Kmh >= 20 ? 1.2 : 1.0;

      const wedgeCoolingC =
        input.profile.coldPoolStrength *
        calmRatio *
        clamp(0.65 + 0.32 * invExcessC, 0.65, 2.2) *
        snowBoost *
        southerlyOverrun;
      tempDeltaC -= clamp(wedgeCoolingC, 0.55, 3.2);

      if (input.profile.subBasin === "EAST_YENISEHIR_INEGOL" && isNortherlyPoyrazFlow) {
        precipMultiplier = 0.9;
      }
    } else if (isSoutherlyFlow && input.wind10mSpeedKmh >= 18) {
      activeMechanism = "LODOS_DRY_FOEHN";
      tags.add("LODOS_DRY_FOEHN");
      tempDeltaC += clamp(((input.wind10mSpeedKmh - 16) / 24) * 1.1, 0.15, 1.1);
      precipMultiplier = 0.86;
    }
  }

  if (input.profile.subBasin === "WEST_ULUABAT_CORRIDOR") {
    if (isAngleInSectorDeg(input.wind10mDirDeg, 340, 55) && input.wind10mSpeedKmh >= 13) {
      const gapAlign = sectorAlignmentCosine(input.wind10mDirDeg, 20, 40);
      windSpeedMultiplier = clamp(1.08 + 0.18 * gapAlign, 1.08, 1.26);
      windGustMultiplier = clamp(1.12 + 0.22 * gapAlign, 1.12, 1.34);
      tags.add("VENTURI_CORRIDOR");

      const sstDiff =
        input.marmaraSstC !== null && input.marmaraSstC !== undefined && t850 !== null
          ? input.marmaraSstC - t850
          : 9.0;
      const isWestMarmaraOpenFetch = isAngleInSectorDeg(input.wind10mDirDeg, 295, 15);
      if (isWestMarmaraOpenFetch && sstDiff >= 12.5 && rhIn >= 75) {
        activeMechanism = "MARMARA_SEA_EFFECT_DEK";
        tags.add("MARMARA_SEA_EFFECT_DEK");
        precipMultiplier = clamp(1.08 + 0.04 * (sstDiff - 12.0), 1.08, 1.28);
        tempDeltaC -= 0.3;
      } else {
        activeMechanism = "VENTURI_CORRIDOR";
      }
    } else if (
      input.marmaraSstC !== null &&
      input.marmaraSstC !== undefined &&
      Number.isFinite(input.marmaraSstC)
    ) {
      const airSea = input.marmaraSstC - input.baseTemp2mC;
      tempDeltaC += clamp(0.14 * input.profile.coastalMaritimity * airSea, -1.6, 1.4);
    }
  }

  if (
    !coldWedgeGuardActive &&
    (input.liveSnowpackCm ?? 0) >= 5 &&
    input.isNight &&
    input.cloudCoverPct <= 55 &&
    input.wind10mSpeedKmh <= 14
  ) {
    tempDeltaC -= clamp(0.45 + Math.min(1.1, (input.liveSnowpackCm ?? 0) / 40), 0.45, 1.4);
    tags.add("SNOW_ALBEDO_INVERSION");
  }

  let adjustedTempC = input.baseTemp2mC + tempDeltaC;

  if (
    input.localMgmHourlyStep &&
    input.leadHours >= 1 &&
    input.leadHours <= 42 &&
    Number.isFinite(input.localMgmHourlyStep.tempC)
  ) {
    const stElev =
      input.mgmHourlyReferenceElevationM ??
      (input.profile.districtKey === "uludag" ? 1877 : input.profile.referenceElevationM);
    const alaroTransportedC =
      input.localMgmHourlyStep.tempC - 6.0 * ((zTarget - stElev) / 1000);
    if (Math.abs(alaroTransportedC - adjustedTempC) <= 4.0) {
      adjustedTempC = 0.82 * adjustedTempC + 0.18 * alaroTransportedC;
    }
  } else if (input.mgmDistrictDay && !coldWedgeGuardActive) {
    const trtH = ((Math.round(input.localHourTrt) % 24) + 24) % 24;
    const diurnalMix = 0.5 * (1 - Math.cos(((trtH - 5) * Math.PI) / 12));
    const mgmTargetEst =
      (1 - diurnalMix) * input.mgmDistrictDay.tempMinC +
      diurnalMix * input.mgmDistrictDay.tempMaxC -
      6.0 * ((zTarget - input.profile.referenceElevationM) / 1000);
    if (Math.abs(mgmTargetEst - adjustedTempC) <= 3.5 && input.leadHours <= 96) {
      adjustedTempC = 0.88 * adjustedTempC + 0.12 * mgmTargetEst;
    }
  }

  if (
    input.leadHours >= 0 &&
    input.leadHours <= 24 &&
    input.liveOriginResidualC !== null &&
    input.liveOriginResidualC !== undefined &&
    Number.isFinite(input.liveOriginResidualC)
  ) {
    const decay = 0.85 ** input.leadHours;
    adjustedTempC += decay * clamp(input.liveOriginResidualC, -4.5, 4.5);
  }

  const finalTempC = Number(adjustedTempC.toFixed(2));
  const finalDewC = Number(Math.min(finalTempC, input.dewPoint2mC).toFixed(2));
  const finalRhPct = Math.round(computeRelHumidityFromDewPoint(finalTempC, finalDewC));

  const windSpeedKmh = Number((input.wind10mSpeedKmh * windSpeedMultiplier).toFixed(1));
  const rawGust = Math.max(input.wind10mSpeedKmh, input.wind10mGustKmh ?? input.wind10mSpeedKmh);
  const windGustKmh = Number(Math.max(windSpeedKmh, rawGust * windGustMultiplier).toFixed(1));

  const modelKeys: readonly CoreModelKey[] = [
    "ecmwfIfs",
    "ecmwfAifs",
    "icon",
    "ukmo",
    "meteofrance",
    "gfs",
    "gem",
    "jma"
  ];
  const fallbackPrecip = Math.max(0, input.basePrecipMmHr ?? 0);
  const modelEntries = input.precipSnapshot
    ? modelKeys.map((mk) => ({
        modelKey: mk,
        precipMmHr: Math.max(0, (input.precipSnapshot?.[mk] ?? fallbackPrecip) * precipMultiplier),
        weight: input.modelWeights?.[mk] ?? 0.125
      }))
    : [
        {
          modelKey: "ecmwfIfs",
          precipMmHr: fallbackPrecip * precipMultiplier,
          weight: 1.0
        }
      ];

  const effectiveRegime: BursaSynopticRegime =
    foehnCancelledOnSouthSlope || coldWedgeGuardActive
      ? "SYNOPTIC_TRANSITION"
      : classifyBursaSynopticRegime({
          windDir10mDeg: input.wind10mDirDeg,
          windSpeed10mKt: windSpeedKmh * 0.539957,
          pressureMslHpa: input.pressureMslHpa,
          cloudCoverPct: input.cloudCoverPct,
          localHour: input.localHourTrt,
          month: input.month
        });

  const resolvedLocalWet =
    input.isLocalMgmWet !== undefined
      ? input.isLocalMgmWet
      : input.localMgmHourlyStep
        ? input.localMgmHourlyStep.isWet
        : null;

  const pmqm = fusePrecipitationPmqm({
    leadHours: input.leadHours,
    regime: effectiveRegime,
    modelPrecipMm: modelEntries,
    temporalWindowPopPct: input.temporalWindowPopPct ?? null,
    mgmOfficialWet: resolvedLocalWet,
    ensemblePopPct: input.ensemblePopPct ?? null,
    ensembleP75Mm:
      input.ensembleP75Mm !== null && input.ensembleP75Mm !== undefined
        ? input.ensembleP75Mm * precipMultiplier
        : null,
    temp2mC: finalTempC,
    relHumidityPct: finalRhPct,
    temp850C: t850,
    targetElevationM: zTarget
  });

  let popPct = pmqm.calibratedPopPct;
  if (activeMechanism === "UPSLOPE_OROGRAPHIC" && fallbackPrecip >= 0.12) {
    popPct = Math.min(100, Math.round(popPct * 1.08 + 4));
  } else if (activeMechanism === "RAIN_SHADOW" && popPct <= 55) {
    popPct = Math.max(0, Math.round(popPct * 0.88));
  }

  const isWet =
    pmqm.isWetHour ||
    (activeMechanism === "UPSLOPE_OROGRAPHIC" &&
      popPct >= 44 &&
      fallbackPrecip * precipMultiplier >= 0.15);
  const qpfMmHr = isWet
    ? Number(
        Math.max(
          0.1,
          0.52 * (fallbackPrecip * precipMultiplier) + 0.48 * Math.max(0.1, pmqm.qpfMmHr)
        ).toFixed(2)
      )
    : 0;

  return {
    temperatureC: finalTempC,
    tempDeltaC: Number((finalTempC - input.baseTemp2mC).toFixed(2)),
    dewPointC: finalDewC,
    relHumidityPct: finalRhPct,
    windSpeedKmh,
    windGustKmh,
    windSpeedMultiplier: Number(windSpeedMultiplier.toFixed(3)),
    precipMultiplier: Number(precipMultiplier.toFixed(3)),
    isWet,
    popPct: isWet ? Math.max(45, popPct) : Math.min(44, popPct),
    qpfMmHr,
    phase: isWet
      ? pmqm.phase === "none"
        ? finalTempC <= 0.5
          ? "wet_snow"
          : "rain"
        : pmqm.phase
      : "none",
    snowLineElevationM: pmqm.snowLineElevationM,
    foehnCancelledOnSouthSlope,
    dekSuppressedNoWaterBody,
    coldWedgeGuardActive,
    activeMechanism,
    microclimateTags: Array.from(tags)
  };
}

// ============================================================================
// Distance-, Elevation- & SubBasin-Gated Today Gauge Accumulator
// ============================================================================

export interface BursaDistrictGaugeTodayInput {
  mesh: BursaLiveMesh | null | undefined;
  target: BursaOriginLocationInput | BursaDistrictProfile | string;
  /** Default: `16` km */
  maxDistanceKm?: number;
  /** Default: `300` m */
  maxElevationDiffM?: number;
  /** Default: `0.3` */
  minQcWeight?: number;
}

function isGaugeObjectInput(
  val: BursaLiveMesh | null | undefined | BursaDistrictGaugeTodayInput
): val is BursaDistrictGaugeTodayInput {
  return val !== null && val !== undefined && "target" in val && "mesh" in val;
}

/**
 * Eliminates province-wide unfiltered `max(precipToday00Mm)` leakage (`weather.ts:4801`):
 * Computes inverse-distance Gaussian-weighted today's gauge precipitation (`precipToday00Mm`)
 * strictly from QC-passing stations within `<= 16 km`, `|dz| <= 300 m`, and the SAME `BursaSubBasinId`.
 */
export function computeBursaDistrictGaugeTodayMm(
  input: BursaDistrictGaugeTodayInput
): number | null;
export function computeBursaDistrictGaugeTodayMm(
  mesh: BursaLiveMesh | null | undefined,
  target: BursaOriginLocationInput | BursaDistrictProfile | string,
  opts?: { maxDistanceKm?: number; maxElevationDiffM?: number; minQcWeight?: number }
): number | null;
export function computeBursaDistrictGaugeTodayMm(
  meshOrInput: BursaLiveMesh | null | undefined | BursaDistrictGaugeTodayInput,
  targetArg?: BursaOriginLocationInput | BursaDistrictProfile | string,
  optsArg?: { maxDistanceKm?: number; maxElevationDiffM?: number; minQcWeight?: number }
): number | null {
  let mesh: BursaLiveMesh | null | undefined;
  let rawTarget: BursaOriginLocationInput | BursaDistrictProfile | string;
  let maxDistKm = 16;
  let maxElevDiffM = 300;
  let minQcW = 0.3;

  if (isGaugeObjectInput(meshOrInput)) {
    mesh = meshOrInput.mesh;
    rawTarget = meshOrInput.target;
    if (meshOrInput.maxDistanceKm !== undefined) maxDistKm = meshOrInput.maxDistanceKm;
    if (meshOrInput.maxElevationDiffM !== undefined) maxElevDiffM = meshOrInput.maxElevationDiffM;
    if (meshOrInput.minQcWeight !== undefined) minQcW = meshOrInput.minQcWeight;
  } else {
    mesh = meshOrInput;
    if (targetArg === undefined) return null;
    rawTarget = targetArg;
    if (optsArg?.maxDistanceKm !== undefined) maxDistKm = optsArg.maxDistanceKm;
    if (optsArg?.maxElevationDiffM !== undefined) maxElevDiffM = optsArg.maxElevationDiffM;
    if (optsArg?.minQcWeight !== undefined) minQcW = optsArg.minQcWeight;
  }

  if (!mesh || !Array.isArray(mesh.stations) || mesh.stations.length === 0) {
    return null;
  }

  const profile = resolveBursaDistrictProfile(rawTarget);

  const targetLat =
    typeof rawTarget === "object" && !isDistrictProfileObject(rawTarget) && Number.isFinite(rawTarget.lat)
      ? rawTarget.lat
      : profile.lat;
  const targetLon =
    typeof rawTarget === "object" && !isDistrictProfileObject(rawTarget) && Number.isFinite(rawTarget.lon)
      ? rawTarget.lon
      : profile.lon;
  const targetElevM =
    typeof rawTarget === "object" &&
    !isDistrictProfileObject(rawTarget) &&
    rawTarget.elevation !== null &&
    rawTarget.elevation !== undefined &&
    Number.isFinite(rawTarget.elevation)
      ? rawTarget.elevation
      : profile.effectiveElevationM;

  let weightedPrecipSum = 0;
  let weightSum = 0;

  for (const s of mesh.stations) {
    if (s.qcWeight < minQcW) continue;
    const pToday = s.precipToday00Mm;
    if (pToday === null || pToday === undefined || !Number.isFinite(pToday) || pToday < 0) {
      continue;
    }

    const stSubBasin = inferBursaStationSubBasin(s.station);
    if (stSubBasin !== profile.subBasin) continue;

    const distKm = haversineKm(targetLat, targetLon, s.station.lat, s.station.lon);
    if (distKm > maxDistKm) continue;

    const dElevM = Math.abs(targetElevM - s.station.elevationM);
    if (dElevM > maxElevDiffM) continue;

    const wSpatial = Math.exp(-((distKm / 6.5) ** 2) - ((dElevM / 180) ** 2));
    const w = s.qcWeight * Math.max(0.02, wSpatial);
    weightedPrecipSum += w * pToday;
    weightSum += w;
  }

  if (weightSum <= 0) return null;
  return Number(Math.max(0, weightedPrecipSum / weightSum).toFixed(2));
}

export function formatBursaDistrictRegimeLabelTr(
  profile: BursaDistrictProfile,
  mechanism: BursaDistrictMechanismTag | BursaSynopticRegime
): string {
  const hasMarmaraSea = profile.waterBodies.includes("MARMARA_SEA");
  const isSouthMountain = profile.subBasin === "SOUTH_ULUDAG_MOUNTAIN";
  switch (mechanism) {
    case "UPSLOPE_OROGRAPHIC":
      return `${profile.nameTr} Orografik Yamaç Yükselimi`;
    case "RAIN_SHADOW":
      return `${profile.nameTr} Uludağ Yağış Gölgesi`;
    case "COLD_WEDGE_GUARD":
      return `${profile.nameTr} Soğuk Hava Kaması / Enversiyon Kilidi`;
    case "VENTURI_CORRIDOR":
      return `${profile.nameTr} Boğaz / Geçit Venturi Akışı`;
    case "MARMARA_SEA_EFFECT_DEK":
      return hasMarmaraSea
        ? `${profile.nameTr} Marmara Deniz Etkisi (DEK)`
        : isSouthMountain
          ? "Yüksek Dağ / Sırt Akışı"
          : "Kuzeyli Kıta Akışı";
    case "LODOS_DRY_FOEHN":
    case "LODOS_FOEHN":
      return isSouthMountain
        ? `${profile.nameTr} Orografik Yamaç Yükselimi`
        : "Uludağ Lodos Fönü";
    case "POYRAZ_UPSLOPE_ENHANCEMENT":
    case "POYRAZ_KARAYEL_ADV":
      return hasMarmaraSea
        ? "Poyraz / Karayel Marmara Akışı"
        : isSouthMountain
          ? "Yüksek Dağ / Sırt Akışı"
          : "Kuzeyli Kıta Akışı";
    case "RADIATIVE_COLD_POOL_INVERSION":
    case "OVA_INVERSION_CALM":
      return `${profile.nameTr} Radyasyonel Ayaz / Enversiyon`;
    case "MARMARA_SEA_BREEZE":
      return hasMarmaraSea
        ? "Marmara Deniz Meltemi"
        : isSouthMountain
          ? "Yüksek Dağ / Sırt Akışı"
          : "Yerel Vadi Sirkülasyonu";
    case "CONVECTIVE_UNSTABLE":
      return "Konvektif Kararsızlık";
    default:
      return isSouthMountain && !hasMarmaraSea
        ? "Yüksek Dağ / Sırt Akışı"
        : `${profile.nameTr} Sinoptik Akış`;
  }
}
