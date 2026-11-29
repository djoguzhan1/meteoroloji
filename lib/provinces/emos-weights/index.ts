import {
  isTrProvinceCode,
  type CalibrationTier,
  type HorizonBucket,
  type ProvinceCalibrationBundle as BaseProvinceCalibrationBundle,
  type ProvinceCode,
  type ProvincePrecipEmosCell,
  type ProvinceTempEmosCell,
  type SeasonBucket,
  type SimplexModelWeightMap,
  type TrProvinceCode
} from "../types";

export type Wave4CalibrationTier = "TIER_A_EMPIRICAL_WMO" | "TIER_B_DONOR_ALARO";
export type EmosHorizonSliceKey = "short_0_72h" | "medium_73_240h";

/**
 * 6-element physical residual driver vector:
 * [diurnalSin, diurnalCos, clearNightRadIndex, upslopeOrFoehnProj, windSpeedNorm, rhNorm]
 */
export type EmosDriverBetaTuple = readonly [
  number,
  number,
  number,
  number,
  number,
  number
];

export interface DonorStationRef {
  readonly provinceCode: TrProvinceCode;
  readonly provinceName: string;
  readonly wmoStationId: string;
  readonly weight: number;
}

export interface SlicePrecipCalibration {
  readonly weights: SimplexModelWeightMap;
  readonly wetThresholdMmHr: number;
  readonly logisticIntercept: number;
  readonly logisticSlope: number;
  readonly wetFractionWeight: number;
  readonly powerEta: number;
  readonly rawBrier: number | null;
  readonly calibratedBrier: number | null;
}

export interface SliceVerificationMetrics {
  readonly sampleHours: number;
  readonly rawIfsMaeC: number | null;
  readonly rawIfsRmseC: number | null;
  readonly rawEqualMaeC: number | null;
  readonly rawEqualRmseC: number | null;
  readonly cvSimplexMaeC: number | null;
  readonly cvCalibratedMaeC: number | null;
  readonly cvCalibratedRmseC: number | null;
}

export interface SeasonalHorizonEmosSlice {
  readonly weights: SimplexModelWeightMap;
  readonly intercept: number;
  readonly betaDrivers: EmosDriverBetaTuple;
  readonly maxResidualShiftC: number;
  readonly spreadBaseC2: number;
  readonly spreadScale: number;
  readonly precip: SlicePrecipCalibration;
  readonly verification: SliceVerificationMetrics;
}

export interface ProvinceCalibrationBundle extends BaseProvinceCalibrationBundle {
  readonly provinceCode: TrProvinceCode;
  readonly provinceName: string;
  readonly plateNumber: number;
  readonly tier: Wave4CalibrationTier;
  readonly calibrationTier: CalibrationTier;
  readonly wmoStationId: string | null;
  readonly stationLat: number;
  readonly stationLon: number;
  readonly stationElevationM: number;
  readonly stationSlopeDirDeg?: number | null;
  readonly matchedHours2024_2025: number;
  readonly alaroAnchorWeight0to72h: number;
  readonly donorProvinces?: readonly TrProvinceCode[];
  readonly donorStations?: readonly DonorStationRef[];
  readonly slices: Readonly<
    Record<SeasonBucket, Readonly<Record<EmosHorizonSliceKey, SeasonalHorizonEmosSlice>>>
  >;
  readonly temperature: Readonly<
    Record<SeasonBucket, Readonly<Record<HorizonBucket, ProvinceTempEmosCell>>>
  >;
  readonly precipitation: Readonly<Record<SeasonBucket, ProvincePrecipEmosCell>>;
  readonly windWeights: SimplexModelWeightMap;
  readonly pressureWeights: SimplexModelWeightMap;
}

/**
 * Exact physical upslope / Foehn wind-from reference azimuths (`0..360` degrees) for all 60
 * Tier-A WMO SYNOP / ICAO calibration stations, matching `scripts/calibrate-tr80-honest-wmo.mjs`
 * (`upslopeOrFoehnProj = clamp((windMs / 8.0) * cos((wdirDeg - slopeDirDeg) * pi / 180), -1.5, 1.5)`).
 */
export const WMO_STATION_SLOPE_DIR_DEG: Readonly<Record<string, number>> = Object.freeze({
  "17352": 195, // TR-01 Adana
  "17265": 190, // TR-02 Adıyaman
  "17190": 210, // TR-03 Afyonkarahisar
  "17099": 180, // TR-04 Ağrı
  "17082": 195, // TR-05 Amasya
  "17130": 205, // TR-06 Ankara
  "17300": 350, // TR-07 Antalya
  "17045": 185, // TR-08 Artvin
  "17234": 265, // TR-09 Aydın
  "17150": 215, // TR-10 Balıkesir
  "17203": 190, // TR-12 Bingöl
  "17070": 215, // TR-14 Bolu
  "17241": 200, // TR-15 Burdur
  "17112": 225, // TR-17 Çanakkale
  "17080": 200, // TR-18 Çankırı
  "17084": 200, // TR-19 Çorum
  "17237": 210, // TR-20 Denizli
  "17280": 185, // TR-21 Diyarbakır
  "17050": 205, // TR-22 Edirne
  "17202": 195, // TR-23 Elazığ
  "17092": 195, // TR-24 Erzincan
  "17096": 190, // TR-25 Erzurum
  "17124": 215, // TR-26 Eskişehir
  "17260": 225, // TR-27 Gaziantep
  "17034": 185, // TR-28 Giresun
  "17088": 185, // TR-29 Gümüşhane
  "LTDA0": 235, // TR-31 Hatay
  "17240": 195, // TR-32 Isparta
  "17340": 350, // TR-33 Mersin
  "17060": 215, // TR-34 İstanbul
  "17220": 285, // TR-35 İzmir
  "17098": 200, // TR-36 Kars
  "17074": 195, // TR-37 Kastamonu
  "17195": 185, // TR-38 Kayseri
  "17160": 200, // TR-40 Kırşehir
  "LTBQ0": 205, // TR-41 Kocaeli
  "17244": 215, // TR-42 Konya
  "17155": 210, // TR-43 Kütahya
  "LTAO0": 190, // TR-44 Malatya
  "17255": 210, // TR-46 Kahramanmaraş
  "17292": 210, // TR-48 Muğla
  "17204": 185, // TR-49 Muş
  "17193": 200, // TR-50 Nevşehir
  "17250": 200, // TR-51 Niğde
  "17040": 175, // TR-53 Rize
  "17069": 205, // TR-54 Sakarya
  "17030": 190, // TR-55 Samsun
  "17210": 195, // TR-56 Siirt
  "17026": 195, // TR-57 Sinop
  "17090": 200, // TR-58 Sivas
  "17056": 215, // TR-59 Tekirdağ
  "17086": 195, // TR-60 Tokat
  "17038": 185, // TR-61 Trabzon
  "17270": 190, // TR-63 Şanlıurfa
  "17188": 215, // TR-64 Uşak
  "17170": 245, // TR-65 Van
  "17140": 200, // TR-66 Yozgat
  "17022": 195, // TR-67 Zonguldak
  "17282": 190, // TR-72 Batman
  "LTBP0": 215 // TR-77 Yalova
});

const WMO_SYNOP_NUMERIC_SLOPE_ALIAS_DEG: Readonly<Record<string, number>> = Object.freeze({
  "17372": 235, // TR-31 Hatay (LTDA0)
  "17066": 205, // TR-41 Kocaeli (LTBQ0)
  "17199": 190, // TR-44 Malatya (LTAO0)
  "17119": 215 // TR-77 Yalova (LTBP0)
});

/**
 * Resolves the calibrated reference slope azimuth (`0..360` degrees) for a Tier-A WMO / ICAO station ID.
 */
export function resolveWmoStationSlopeDirDeg(
  wmoStationId: string | null | undefined
): number | null {
  if (!wmoStationId) return null;
  if (Object.prototype.hasOwnProperty.call(WMO_STATION_SLOPE_DIR_DEG, wmoStationId)) {
    return WMO_STATION_SLOPE_DIR_DEG[wmoStationId];
  }
  if (Object.prototype.hasOwnProperty.call(WMO_SYNOP_NUMERIC_SLOPE_ALIAS_DEG, wmoStationId)) {
    return WMO_SYNOP_NUMERIC_SLOPE_ALIAS_DEG[wmoStationId];
  }
  return null;
}

/**
 * Computes the dimensionless upslope / Foehn wind projection `P_slope` in `[-1.5, +1.5]`
 * using the exact training convention from `scripts/calibrate-tr80-honest-wmo.mjs`.
 */
export function computeStationSlopeWindProjection(
  windSpeedMs: number,
  windDirFromDeg: number,
  slopeDirDeg: number
): number {
  if (
    !Number.isFinite(windSpeedMs) ||
    !Number.isFinite(windDirFromDeg) ||
    !Number.isFinite(slopeDirDeg)
  ) {
    return 0;
  }
  const proj =
    (Math.max(0, windSpeedMs) / 8.0) *
    Math.cos(((windDirFromDeg - slopeDirDeg) * Math.PI) / 180);
  return Math.max(-1.5, Math.min(1.5, proj));
}

type BundleLoader = () => Promise<{ default: ProvinceCalibrationBundle }>;

const LAZY_BUNDLE_LOADERS: Partial<Record<TrProvinceCode, BundleLoader>> = {
  "TR-01": () => import("./tr-01"),
  "TR-02": () => import("./tr-02"),
  "TR-03": () => import("./tr-03"),
  "TR-04": () => import("./tr-04"),
  "TR-05": () => import("./tr-05"),
  "TR-06": () => import("./tr-06"),
  "TR-07": () => import("./tr-07"),
  "TR-08": () => import("./tr-08"),
  "TR-09": () => import("./tr-09"),
  "TR-10": () => import("./tr-10"),
  "TR-11": () => import("./tr-11"),
  "TR-12": () => import("./tr-12"),
  "TR-13": () => import("./tr-13"),
  "TR-14": () => import("./tr-14"),
  "TR-15": () => import("./tr-15"),
  // TR-16 (Bursa) is sealed Tier-0 (`lib/bursa-trained-emos.ts`) and intentionally excluded here.
  "TR-17": () => import("./tr-17"),
  "TR-18": () => import("./tr-18"),
  "TR-19": () => import("./tr-19"),
  "TR-20": () => import("./tr-20"),
  "TR-21": () => import("./tr-21"),
  "TR-22": () => import("./tr-22"),
  "TR-23": () => import("./tr-23"),
  "TR-24": () => import("./tr-24"),
  "TR-25": () => import("./tr-25"),
  "TR-26": () => import("./tr-26"),
  "TR-27": () => import("./tr-27"),
  "TR-28": () => import("./tr-28"),
  "TR-29": () => import("./tr-29"),
  "TR-30": () => import("./tr-30"),
  "TR-31": () => import("./tr-31"),
  "TR-32": () => import("./tr-32"),
  "TR-33": () => import("./tr-33"),
  "TR-34": () => import("./tr-34"),
  "TR-35": () => import("./tr-35"),
  "TR-36": () => import("./tr-36"),
  "TR-37": () => import("./tr-37"),
  "TR-38": () => import("./tr-38"),
  "TR-39": () => import("./tr-39"),
  "TR-40": () => import("./tr-40"),
  "TR-41": () => import("./tr-41"),
  "TR-42": () => import("./tr-42"),
  "TR-43": () => import("./tr-43"),
  "TR-44": () => import("./tr-44"),
  "TR-45": () => import("./tr-45"),
  "TR-46": () => import("./tr-46"),
  "TR-47": () => import("./tr-47"),
  "TR-48": () => import("./tr-48"),
  "TR-49": () => import("./tr-49"),
  "TR-50": () => import("./tr-50"),
  "TR-51": () => import("./tr-51"),
  "TR-52": () => import("./tr-52"),
  "TR-53": () => import("./tr-53"),
  "TR-54": () => import("./tr-54"),
  "TR-55": () => import("./tr-55"),
  "TR-56": () => import("./tr-56"),
  "TR-57": () => import("./tr-57"),
  "TR-58": () => import("./tr-58"),
  "TR-59": () => import("./tr-59"),
  "TR-60": () => import("./tr-60"),
  "TR-61": () => import("./tr-61"),
  "TR-62": () => import("./tr-62"),
  "TR-63": () => import("./tr-63"),
  "TR-64": () => import("./tr-64"),
  "TR-65": () => import("./tr-65"),
  "TR-66": () => import("./tr-66"),
  "TR-67": () => import("./tr-67"),
  "TR-68": () => import("./tr-68"),
  "TR-69": () => import("./tr-69"),
  "TR-70": () => import("./tr-70"),
  "TR-71": () => import("./tr-71"),
  "TR-72": () => import("./tr-72"),
  "TR-73": () => import("./tr-73"),
  "TR-74": () => import("./tr-74"),
  "TR-75": () => import("./tr-75"),
  "TR-76": () => import("./tr-76"),
  "TR-77": () => import("./tr-77"),
  "TR-78": () => import("./tr-78"),
  "TR-79": () => import("./tr-79"),
  "TR-80": () => import("./tr-80"),
  "TR-81": () => import("./tr-81")
};

const resolvedBundleCache = new Map<TrProvinceCode, ProvinceCalibrationBundle>();
const inflightBundleCache = new Map<TrProvinceCode, Promise<ProvinceCalibrationBundle | null>>();

function enrichAndFreezeBundle(rawBundle: ProvinceCalibrationBundle): ProvinceCalibrationBundle {
  const inferredSlope =
    rawBundle.stationSlopeDirDeg === undefined && rawBundle.wmoStationId !== null
      ? resolveWmoStationSlopeDirDeg(rawBundle.wmoStationId)
      : null;

  if (inferredSlope !== null) {
    if (!Object.isFrozen(rawBundle)) {
      (rawBundle as { stationSlopeDirDeg?: number | null }).stationSlopeDirDeg = inferredSlope;
      return Object.freeze(rawBundle);
    }
    return Object.freeze({
      ...rawBundle,
      stationSlopeDirDeg: inferredSlope
    });
  }

  return Object.isFrozen(rawBundle) ? rawBundle : Object.freeze(rawBundle);
}

export function getSeasonBucketForMonth(month1To12: number): SeasonBucket {
  if (month1To12 === 12 || month1To12 === 1 || month1To12 === 2) return "DJF";
  if (month1To12 >= 3 && month1To12 <= 5) return "MAM";
  if (month1To12 >= 6 && month1To12 <= 8) return "JJA";
  return "SON";
}

/**
 * Lazily loads and freezes the calibrated EMOS bundle for any national province `TR-01..TR-81` (except `TR-16` Bursa, which returns `null`).
 */
export async function loadProvinceCalibrationBundle(
  provinceCode: TrProvinceCode
): Promise<ProvinceCalibrationBundle | null> {
  if (!isTrProvinceCode(provinceCode) || provinceCode === "TR-16") {
    return null;
  }
  const cached = resolvedBundleCache.get(provinceCode);
  if (cached) return cached;

  const inflight = inflightBundleCache.get(provinceCode);
  if (inflight) return inflight;

  const loader = LAZY_BUNDLE_LOADERS[provinceCode];
  if (!loader) return null;

  const pending = loader()
    .then((mod) => {
      const bundle = enrichAndFreezeBundle(mod.default);
      resolvedBundleCache.set(provinceCode, bundle);
      inflightBundleCache.delete(provinceCode);
      return bundle;
    })
    .catch((err) => {
      inflightBundleCache.delete(provinceCode);
      throw err;
    });

  inflightBundleCache.set(provinceCode, pending);
  return pending;
}

/**
 * Lazily loads and freezes the calibrated EMOS / donor-simplex bundle for a non-Bursa Turkish province (`TR-16` returns `null`).
 */
export async function loadProvinceCalibration(
  provinceCode: ProvinceCode | string | null | undefined
): Promise<ProvinceCalibrationBundle | null> {
  if (!isTrProvinceCode(provinceCode) || provinceCode === "TR-16") {
    return null;
  }
  return loadProvinceCalibrationBundle(provinceCode);
}
