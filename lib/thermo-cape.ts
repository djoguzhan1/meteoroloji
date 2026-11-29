import type { SoundingLevel } from "./weather-types";

// WMO / Bolton (1980) fiziksel sabitler
const R_D = 287.05; // J/(kg·K) kuru hava gaz sabiti
const C_P = 1004.0; // J/(kg·K) sabit basınçta özgül ısı
const L_V = 2.501e6; // J/kg 0°C buharlaşma gizli ısısı
const G_0 = 9.80665; // m/s² standart yerçekimi
const KAPPA = R_D / C_P; // ~0.2859
const EPSILON = 0.622; // Mw / Md
const KT_TO_MS = 0.514444;
const KMH_TO_KT = 0.539957;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return Math.max(lo, Math.min(hi, 1013.25));
  return Math.max(lo, Math.min(hi, v));
}

function safeFinite(v: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clampFinite(v: number, lo: number, hi: number, fallback: number): number {
  const base = safeFinite(v, fallback);
  return Math.max(lo, Math.min(hi, base));
}

function roundFixed(v: number, digits: number, fallback = 0): number {
  const n = Number(safeFinite(v, fallback).toFixed(digits));
  return n === 0 ? 0 : n;
}

function roundInt(v: number, fallback = 0): number {
  const n = Math.round(safeFinite(v, fallback));
  return n === 0 ? 0 : n;
}

function standardBarometricAltitudeM(pressureHpa: number): number {
  const p = clampFinite(pressureHpa, 50, 1085, 1013.25);
  return Math.max(0, Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.190284))));
}

/**
 * Bolton (1980, Monthly Weather Review, Vol. 108, Eq. 10)
 * Doygunluk buhar basıncı e_s(T) [hPa]. -30°C..+35°C aralığında <%0.1 hata.
 */
export function saturationVaporPressure(tempC: number): number {
  const t = clampFinite(tempC, -90, 65, 0);
  return 6.112 * Math.exp((17.67 * t) / (t + 243.5));
}

/**
 * Bolton (1980) Eq. 10 tam tersi: sıcaklık ve bağıl nemden çiy noktası [°C].
 */
export function dewPointMagnus(tempC: number, rhPercent: number): number {
  const t = clampFinite(tempC, -90, 65, 15);
  const rh = clampFinite(rhPercent, 1, 100, 60);
  const beta = 17.67;
  const gamma = 243.5;
  const lnRh = Math.log(rh / 100);
  const alpha = lnRh + (beta * t) / (gamma + t);
  return (gamma * alpha) / (beta - alpha);
}

export function relativeHumidityFromDewPoint(tempC: number, dewPointC: number): number {
  const t = clampFinite(tempC, -90, 65, 15);
  const td = clampFinite(dewPointC, -100, 65, t);
  const es = saturationVaporPressure(t);
  const e = saturationVaporPressure(Math.min(td, t));
  return Math.max(1, Math.min(100, (e / es) * 100));
}

/**
 * Stull (2011, Journal of Applied Meteorology and Climatology, Vol. 50, Eq. 1)
 * Islak Termometre Sıcaklığı Tw [°C]. Kar / sulu kar / yağmur faz ayrımı ve ısı stresi için altın standart.
 */
export function wetBulbStullC(tempC: number, rhPercent: number): number {
  const t = clampFinite(tempC, -90, 65, 15);
  const rh = clampFinite(rhPercent, 5, 100, 60);
  const tw =
    t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(t + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035;
  return Math.min(t, tw);
}

export function mixingRatio(vaporPressureHpa: number, pressureHpa: number): number {
  const e = Math.max(0, safeFinite(vaporPressureHpa, 0));
  const p = Math.max(1, safeFinite(pressureHpa, 1000));
  const denom = Math.max(1, p - e);
  return (EPSILON * e) / denom;
}

export function virtualTemperatureK(tempC: number, w: number): number {
  const tK = clampFinite(tempC, -100, 65, 0) + 273.15;
  const safeW = Math.max(0, safeFinite(w, 0));
  return tK * ((1 + safeW / EPSILON) / (1 + safeW));
}

export function potentialTemperatureK(tempC: number, pressureHpa: number): number {
  const tK = clampFinite(tempC, -100, 65, 0) + 273.15;
  const p = Math.max(50, safeFinite(pressureHpa, 1000));
  return tK * Math.pow(1000 / p, KAPPA);
}

/**
 * Bolton (1980, Eq. 22) — Yoğunlaşma Seviyesi Sıcaklığı T_LCL [K] (< 0.1 K hata)
 */
export function computeLclTempK(tempC: number, dewPointC: number): number {
  const t = clampFinite(tempC, -95, 65, 15);
  const td = clampFinite(dewPointC, -105, 65, t);
  const tK = Math.max(170, t + 273.15);
  const tdK = Math.max(160, Math.min(td, t) + 273.15);
  return 1 / (1 / Math.max(150, tdK - 56) + Math.log(tK / tdK) / 800) + 56;
}

/**
 * Bolton (1980, Monthly Weather Review, Vol. 108, Eq. 43) — Eşdeğer Potansiyel Sıcaklık θ_e [K].
 */
export function equivalentPotentialTemperatureK(
  tempC: number,
  pressureHpa: number,
  w: number,
  dewPointC?: number
): number {
  const t = clampFinite(tempC, -95, 65, 15);
  const p = Math.max(50, safeFinite(pressureHpa, 1000));
  const safeW = Math.max(0, safeFinite(w, 0));
  const tK = t + 273.15;
  const e = (safeW * p) / (EPSILON + safeW);

  let tdC = dewPointC !== undefined && Number.isFinite(dewPointC) ? dewPointC : undefined;
  if (tdC === undefined) {
    const clampedE = Math.max(0.05, e);
    const lnRatio = Math.log(clampedE / 6.112);
    tdC = Math.min(t, (243.5 * lnRatio) / (17.67 - lnRatio));
  }

  const tLclK = computeLclTempK(t, tdC);
  const thetaM = tK * Math.pow(1000 / p, 0.2854 * (1 - 0.28 * safeW));
  return thetaM * Math.exp(safeW * (1 + 0.81 * safeW) * (3376 / Math.max(180, tLclK) - 2.54));
}

function moistAdiabaticDtdP(tempC: number, pressureHpa: number): number {
  const t = clampFinite(tempC, -100, 65, 0);
  const p = Math.max(50, safeFinite(pressureHpa, 700));
  const tK = Math.max(170, t + 273.15);
  const es = saturationVaporPressure(t);
  const ws = mixingRatio(es, p);
  const numerator = (R_D * tK) / C_P + (L_V * ws) / C_P;
  const denominator = 1 + (L_V * L_V * ws * EPSILON) / (C_P * R_D * tK * tK);
  return numerator / (p * denominator);
}

/**
 * Bolton (1980, Eq. 22) + Hipsometrik denklem ile LCL basıncı, sıcaklığı ve yüksekliği.
 */
export function computeLCL(
  surfaceTempC: number,
  surfaceDewPointC: number,
  surfacePressureHpa: number
): { lclHeightM: number; lclTempC: number; lclPressureHpa: number } {
  const t = clampFinite(surfaceTempC, -95, 65, 15);
  const td = clampFinite(surfaceDewPointC, -105, 65, t);
  const pSfc = clampFinite(surfacePressureHpa, 300, 1085, 1013.25);
  const tK = Math.max(170, t + 273.15);
  const lclTempK = computeLclTempK(t, td);
  const lclTempC = Math.min(t, lclTempK - 273.15);
  const lclPressureHpa = Math.max(
    300,
    Math.min(pSfc, pSfc * Math.pow(lclTempK / tK, 1 / KAPPA))
  );

  const tMeanK = 0.5 * (tK + lclTempK);
  const lclHeightM = Math.max(
    0,
    ((R_D * tMeanK) / G_0) * Math.log(pSfc / Math.max(1, lclPressureHpa))
  );

  return {
    lclHeightM: safeFinite(lclHeightM, 0),
    lclTempC: safeFinite(lclTempC, t),
    lclPressureHpa: safeFinite(lclPressureHpa, pSfc)
  };
}

/**
 * WMO No. 8 (CIMO) sanal sıcaklık düzeltmeli hipsometrik indirgeme + NWP jeopotansiyel kuşatma
 * ile gerçek istasyon yüzey basıncı P_sfc [hPa].
 * Çift-İndirgeme Kalkanı: `isStationPressure === true` veya `elevationM >= 350 && surfacePressureHpa < 955`
 * ise geçirilen basınç zaten istasyon basıncıdır (QFE / surface_pressure); tekrar indirgeme yapılmaz.
 */
export function computeStationSurfacePressureHpa(input: {
  surfaceTempC: number;
  surfaceHumidity: number;
  surfacePressureHpa: number;
  elevationM?: number;
  isStationPressure?: boolean;
  levels?: SoundingLevel[];
}): number {
  const { elevationM } = input;
  const hasValidElevation =
    elevationM !== undefined && Number.isFinite(elevationM);
  const alreadyStationPressure =
    input.isStationPressure === true ||
    ((hasValidElevation ? elevationM : 0) >= 350 &&
      Number.isFinite(input.surfacePressureHpa) &&
      input.surfacePressureHpa < 955);

  if (
    !hasValidElevation ||
    elevationM <= 5 ||
    alreadyStationPressure
  ) {
    return clamp(input.surfacePressureHpa, 500, 1060);
  }

  const pMsl = clamp(input.surfacePressureHpa, 500, 1085);
  const zSfc = elevationM;
  const tSfc = Number.isFinite(input.surfaceTempC) ? input.surfaceTempC : 15;
  const rhSfc = clamp(Number.isFinite(input.surfaceHumidity) ? input.surfaceHumidity : 60, 1, 100);

  // WMO No. 8 ilk tahmin P^(0) ve sanal sıcaklık düzeltmeli P_sfc,hyp
  const denom0 = Math.max(180, tSfc + 273.15 + 0.00325 * zSfc);
  const p0 = pMsl * Math.exp((-G_0 * zSfc) / (R_D * denom0));
  const tdSfc = dewPointMagnus(tSfc, rhSfc);
  const eSfc = saturationVaporPressure(Math.min(tdSfc, tSfc));
  const wSfc = mixingRatio(eSfc, p0);
  const tvSfcK = virtualTemperatureK(tSfc, wSfc);
  const meanTvK = Math.max(180, tvSfcK + 0.5 * 0.0065 * zSfc);
  const pSfcHyp = pMsl * Math.exp((-G_0 * zSfc) / (R_D * meanTvK));

  let pSfc = pSfcHyp;

  // NWP kolonu Z_low <= z_sfc <= Z_high kuşatması varsa log-basınç enterpolasyonu ile uyumlu bağla
  if (input.levels && input.levels.length >= 2) {
    const sorted = [...input.levels].sort((a, b) => b.pressure - a.pressure);
    for (let i = 0; i < sorted.length - 1; i++) {
      const low = sorted[i];
      const high = sorted[i + 1];
      if (
        low.pressure > high.pressure &&
        high.altitudeM > low.altitudeM + 5 &&
        low.altitudeM <= zSfc &&
        zSfc <= high.altitudeM
      ) {
        const frac = (zSfc - low.altitudeM) / (high.altitudeM - low.altitudeM);
        const pSfcGph = low.pressure * Math.pow(high.pressure / low.pressure, frac);
        if (Number.isFinite(pSfcGph) && Math.abs(pSfcGph - pSfcHyp) <= 25) {
          pSfc = clamp(0.5 * pSfcHyp + 0.5 * pSfcGph, high.pressure, low.pressure);
        }
        break;
      }
    }
  }

  return roundFixed(clamp(pSfc, 500, 1060), 2, 1013.25);
}

/**
 * Rüzgar (hız kt, yön derece) -> meteorolojik (u, v) bileşenleri [m/s].
 */
function windKtToUVMs(speedKt: number, dirDeg: number): { u: number; v: number } {
  const spd = Math.max(0, safeFinite(speedKt, 0));
  const dir = safeFinite(dirDeg, 0);
  const rad = (dir * Math.PI) / 180;
  const ms = spd * KT_TO_MS;
  return {
    u: -ms * Math.sin(rad),
    v: -ms * Math.cos(rad)
  };
}

function uvMsToWindKtDir(u: number, v: number): { windSpeedKt: number; windDirection: number } {
  const su = safeFinite(u, 0);
  const sv = safeFinite(v, 0);
  const windSpeedKt = Math.hypot(su, sv) / KT_TO_MS;
  const windDirection =
    windSpeedKt > 1e-4 ? ((Math.atan2(-su, -sv) * 180) / Math.PI + 360) % 360 : 0;
  return { windSpeedKt, windDirection };
}

/**
 * 0–6 km (1000 hPa → 500 hPa veya istasyon yüzeyi → +6 km AGL) vektörel rüzgar kırılması (knots)
 */
export function computeBulkWindShearKt(
  lowSpeedKt: number,
  lowDirDeg: number,
  highSpeedKt: number,
  highDirDeg: number
): number {
  const s1 = Math.max(0, safeFinite(lowSpeedKt, 0));
  const d1 = safeFinite(lowDirDeg, 0);
  const s2 = Math.max(0, safeFinite(highSpeedKt, 0));
  const d2 = safeFinite(highDirDeg, 0);
  const r1 = (d1 * Math.PI) / 180;
  const r2 = (d2 * Math.PI) / 180;
  const u1 = -s1 * Math.sin(r1);
  const v1 = -s1 * Math.cos(r1);
  const u2 = -s2 * Math.sin(r2);
  const v2 = -s2 * Math.cos(r2);
  return roundInt(Math.hypot(u2 - u1, v2 - v1), 0);
}

/**
 * Canlı sondaj profilinden gerçek çevresel sıcaklık gradyanı dT/dz [°C/m].
 * Kışın sıcaklık terselmesi (inversiyon) olduğunda sabit -0.0065 °C/m hatasını önler.
 * Yüksek platoda (`minElevationM` verildiğinde veya `850 hPa` yeraltında / çok yakınsa)
 * `800 / 700 / 600 hPa` seviyelerini seçer (`dz >= 200 m`).
 */
export function computeEnvironmentalLapseRateCPerM(
  levels: SoundingLevel[],
  minElevationM?: number
): number {
  if (!levels || levels.length < 2) return -0.0065;
  const valid = levels.filter(
    (l) =>
      Number.isFinite(l.pressure) &&
      Number.isFinite(l.altitudeM) &&
      Number.isFinite(l.temperature)
  );
  if (valid.length < 2) return -0.0065;

  const sorted = [...valid].sort((a, b) => b.pressure - a.pressure);
  const hasMinElev =
    typeof minElevationM === "number" &&
    Number.isFinite(minElevationM) &&
    minElevationM > 5;

  // Klasik alçak/orta irtifa yolu (P_sfc >= 860 hPa geriye dönük bit-özdeşlik kilidi)
  if (!hasMinElev && sorted[0].pressure >= 860) {
    const low = sorted.find((l) => l.pressure >= 925) ?? sorted[0];
    const classicHigh =
      sorted.find((l) => l.pressure <= 850 && l.pressure >= 700) ??
      sorted[sorted.length - 1];
    const classicDz = classicHigh.altitudeM - low.altitudeM;
    if (Number.isFinite(classicDz) && classicDz >= 250) {
      const grad = (classicHigh.temperature - low.temperature) / classicDz;
      return Math.max(-0.0098, Math.min(0.004, grad));
    }

    const fallbackHigh =
      sorted.find(
        (l) =>
          l.pressure < low.pressure &&
          l.pressure <= 850 &&
          l.pressure >= 600 &&
          l.altitudeM - low.altitudeM >= 200
      ) ??
      sorted.find(
        (l) => l.pressure < low.pressure && l.altitudeM - low.altitudeM >= 200
      );
    if (!fallbackHigh) return -0.0065;
    const dz = fallbackHigh.altitudeM - low.altitudeM;
    if (!Number.isFinite(dz) || dz < 200) return -0.0065;
    const grad = (fallbackHigh.temperature - low.temperature) / dz;
    return Math.max(-0.0098, Math.min(0.004, grad));
  }

  // Yüksek plato & minElevationM yeraltı izobar süzgeçli yol
  const aboveGround = hasMinElev
    ? sorted.filter((l) => l.altitudeM >= minElevationM - 20)
    : sorted;
  if (aboveGround.length < 2) return -0.0065;

  const low =
    (!hasMinElev || minElevationM < 350) && aboveGround[0].pressure >= 925
      ? (aboveGround.find((l) => l.pressure >= 925) ?? aboveGround[0])
      : aboveGround[0];

  const high =
    aboveGround.find(
      (l) =>
        l.pressure < low.pressure &&
        l.pressure <= 850 &&
        l.pressure >= 600 &&
        l.altitudeM - low.altitudeM >= 200
    ) ??
    aboveGround.find(
      (l) => l.pressure < low.pressure && l.altitudeM - low.altitudeM >= 200
    ) ??
    aboveGround[aboveGround.length - 1];

  const dz = high.altitudeM - low.altitudeM;
  if (!Number.isFinite(dz) || dz < 200) return -0.0065;
  const grad = (high.temperature - low.temperature) / dz;
  // Fiziksel troposfer sınırı: kuru adyabat (-9.8°C/km) ile güçlü inversiyon (+4.0°C/km) arası
  return Math.max(-0.0098, Math.min(0.004, grad));
}

export type ParcelMode = "mu" | "sb" | "ml";

export type EnvProfilePoint = {
  pressure: number;
  altitudeM: number;
  envTempC: number;
  envDewPointC: number;
  envTvC: number;
};

export type ComputedLevelMetrics = {
  pressure: number;
  altitudeM: number;
  temperature: number;
  dewPoint: number;
  humidity: number;
  windSpeedKt: number;
  windDirection: number;
  mixingRatioGKg: number;
  virtualTempK: number;
  potentialTempK: number;
  equivPotentialTempK: number;
  isSurface?: boolean;
};

export type ParcelPoint = {
  pressure: number;
  envTempC: number;
  envDewPointC: number;
  parcelTempC: number;
  envTvK: number;
  parcelTvK: number;
  envTvC: number;
  parcelTvC: number;
};

export type ParcelTrajectory = {
  mode: ParcelMode;
  labelTr: string;
  startPressureHpa: number;
  startTempC: number;
  startDewPointC: number;
  cape: number;
  cin: number;
  lclHeightM: number;
  lclPressureHpa: number;
  lfcPressureHpa: number | null;
  elPressureHpa: number | null;
  parcelProfile: ParcelPoint[];
};

export type RiskLevel = {
  label: "Düşük" | "Orta" | "Yüksek" | "Şiddetli" | "Ekstrem";
  color: string;
  badgeClass: string;
};

export type CapeAnalysisResult = {
  cape: number; // Yüzey tabanlı SBCAPE (J/kg)
  cin: number; // SBCIN (J/kg)
  mucape: number; // En kararsız parsel MUCAPE (J/kg)
  mucin: number;
  muParcelPressureHpa: number;
  mlcape: number; // 0–100 hPa karışım tabakası MLCAPE (J/kg)
  mlcin: number; // 0–100 hPa karışım tabakası MLCIN (J/kg)
  dcape: number; // Downdraft CAPE — kuru tabakalı microburst rüzgar hamlesi enerjisi (J/kg)
  srh01: number; // 0–1 km AGL Storm-Relative Helicity (m²/s², Bunkers Right-Mover)
  srh03: number; // 0–3 km AGL Storm-Relative Helicity (m²/s², Bunkers Right-Mover)
  scp: number; // Supercell Composite Parameter
  stp: number; // SPC Thompson et al. Sabit-Tabaka Significant Tornado Parameter
  sigSevere: number; // Craven-Brooks Significant Severe (MUCAPE * Shear_06_ms)
  wetBulbC: number; // Stull (2011) yüzey ıslak termometre sıcaklığı (°C)
  lclHeightM: number;
  lclPressureHpa: number;
  lfcPressureHpa: number | null;
  elPressureHpa: number | null;
  liftedIndex: number;
  showalterIndex: number;
  kIndex: number;
  totalTotals: number;
  sweatIndex: number;
  bulkShear06Kt: number;
  shearTopPressureHpa?: number; // 0–6 km AGL tepesine karşılık gelen yuvarlanmış basınç seviyesi (hPa)
  isHighAltitudeModifiedIndex?: boolean; // surfaceP < 860 hPa için yüksek-plato modifiye kararsızlık indeksleri aktif mi
  lapseRate700500: number;
  thickness5001000Dam: number;
  surfaceDewPointC: number;
  surfacePressureHpa: number;
  stationElevationM: number;
  freezingLevelM: number | null;
  freezingPressureHpa: number | null;
  capeRisk: RiskLevel;
  liRisk: RiskLevel;
  kRisk: RiskLevel;
  levels: ComputedLevelMetrics[];
  envProfile: EnvProfilePoint[];
  parcelProfile: ParcelPoint[];
  parcels: Record<ParcelMode, ParcelTrajectory>;
};

export function classifyCapeRisk(cape: number): RiskLevel {
  const c = safeFinite(cape, 0);
  if (c < 300) {
    return {
      label: "Düşük",
      color: "#10b981",
      badgeClass: "text-emerald-300 border-emerald-500/35 bg-emerald-500/10"
    };
  }
  if (c < 1000) {
    return {
      label: "Orta",
      color: "#eab308",
      badgeClass: "text-amber-300 border-amber-500/35 bg-amber-500/10"
    };
  }
  if (c < 2500) {
    return {
      label: "Yüksek",
      color: "#f97316",
      badgeClass: "text-orange-300 border-orange-500/35 bg-orange-500/10"
    };
  }
  if (c < 4000) {
    return {
      label: "Şiddetli",
      color: "#ef4444",
      badgeClass: "text-red-300 border-red-500/35 bg-red-500/10"
    };
  }
  return {
    label: "Ekstrem",
    color: "#e11d48",
    badgeClass: "text-rose-200 border-rose-500/40 bg-rose-500/15"
  };
}

export function classifyLiftedIndexRisk(li: number): RiskLevel {
  const v = safeFinite(li, 2);
  if (v > 0) return classifyCapeRisk(100);
  if (v > -2) return classifyCapeRisk(500);
  if (v > -4) return classifyCapeRisk(1500);
  if (v > -6) return classifyCapeRisk(3000);
  return classifyCapeRisk(4500);
}

export function classifyKIndexRisk(k: number): RiskLevel {
  const v = safeFinite(k, 0);
  if (v < 20) return classifyCapeRisk(100);
  if (v <= 25) return classifyCapeRisk(500);
  if (v <= 30) return classifyCapeRisk(1500);
  if (v <= 35) return classifyCapeRisk(3000);
  return classifyCapeRisk(4500);
}

type InternalSoundingLevel = SoundingLevel & {
  isSurface?: boolean;
};

function interpolateProfile(
  sortedLevels: SoundingLevel[],
  pressureHpa: number
): {
  tempC: number;
  dewPointC: number;
  altitudeM: number;
  windSpeedKt: number;
  windDirection: number;
} {
  if (sortedLevels.length === 0) {
    return {
      tempC: 15,
      dewPointC: 8,
      altitudeM: 0,
      windSpeedKt: 0,
      windDirection: 0
    };
  }
  if (pressureHpa >= sortedLevels[0].pressure) {
    const first = sortedLevels[0];
    return {
      tempC: first.temperature,
      dewPointC: first.dewPoint,
      altitudeM: first.altitudeM,
      windSpeedKt: first.windSpeedKt,
      windDirection: first.windDirection
    };
  }
  const last = sortedLevels[sortedLevels.length - 1];
  if (pressureHpa <= last.pressure) {
    return {
      tempC: last.temperature,
      dewPointC: last.dewPoint,
      altitudeM: last.altitudeM,
      windSpeedKt: last.windSpeedKt,
      windDirection: last.windDirection
    };
  }

  for (let i = 0; i < sortedLevels.length - 1; i++) {
    const low = sortedLevels[i];
    const high = sortedLevels[i + 1];
    if (pressureHpa <= low.pressure && pressureHpa >= high.pressure) {
      const logSpan = Math.log(low.pressure) - Math.log(high.pressure);
      const frac =
        logSpan > 0 ? (Math.log(low.pressure) - Math.log(pressureHpa)) / logSpan : 0;
      // Vektörel rüzgar enterpolasyonu (350° -> 10° geçişinde hata yapmaz)
      const uv1 = windKtToUVMs(low.windSpeedKt, low.windDirection);
      const uv2 = windKtToUVMs(high.windSpeedKt, high.windDirection);
      const u = uv1.u + (uv2.u - uv1.u) * frac;
      const v = uv1.v + (uv2.v - uv1.v) * frac;
      const { windSpeedKt: spdKt, windDirection: dir } = uvMsToWindKtDir(u, v);

      return {
        tempC: low.temperature + (high.temperature - low.temperature) * frac,
        dewPointC: low.dewPoint + (high.dewPoint - low.dewPoint) * frac,
        altitudeM: low.altitudeM + (high.altitudeM - low.altitudeM) * frac,
        windSpeedKt: spdKt,
        windDirection: dir
      };
    }
  }

  return {
    tempC: last.temperature,
    dewPointC: last.dewPoint,
    altitudeM: last.altitudeM,
    windSpeedKt: last.windSpeedKt,
    windDirection: last.windDirection
  };
}

function interpolateUvAtAltitudeM(
  sortedLevels: SoundingLevel[],
  targetAltM: number
): { u: number; v: number } {
  if (sortedLevels.length === 0 || !Number.isFinite(targetAltM)) return { u: 0, v: 0 };
  const first = sortedLevels[0];
  if (targetAltM <= first.altitudeM) {
    return windKtToUVMs(first.windSpeedKt, first.windDirection);
  }
  const last = sortedLevels[sortedLevels.length - 1];
  if (targetAltM >= last.altitudeM) {
    return windKtToUVMs(last.windSpeedKt, last.windDirection);
  }
  for (let i = 0; i < sortedLevels.length - 1; i++) {
    const low = sortedLevels[i];
    const high = sortedLevels[i + 1];
    if (targetAltM >= low.altitudeM && targetAltM <= high.altitudeM) {
      const dz = high.altitudeM - low.altitudeM;
      const frac = dz > 0 ? (targetAltM - low.altitudeM) / dz : 0;
      const uv1 = windKtToUVMs(low.windSpeedKt, low.windDirection);
      const uv2 = windKtToUVMs(high.windSpeedKt, high.windDirection);
      return {
        u: uv1.u + (uv2.u - uv1.u) * frac,
        v: uv1.v + (uv2.v - uv1.v) * frac
      };
    }
  }
  return windKtToUVMs(last.windSpeedKt, last.windDirection);
}

function interpolatePressureAtAltitudeM(
  sortedLevels: SoundingLevel[],
  targetAltM: number
): number {
  if (sortedLevels.length === 0 || !Number.isFinite(targetAltM)) return 500;
  const first = sortedLevels[0];
  if (targetAltM <= first.altitudeM) {
    return first.pressure;
  }
  const last = sortedLevels[sortedLevels.length - 1];
  if (targetAltM >= last.altitudeM) {
    return last.pressure;
  }
  for (let i = 0; i < sortedLevels.length - 1; i++) {
    const low = sortedLevels[i];
    const high = sortedLevels[i + 1];
    if (targetAltM >= low.altitudeM && targetAltM <= high.altitudeM) {
      const dz = high.altitudeM - low.altitudeM;
      const frac = dz > 0 ? (targetAltM - low.altitudeM) / dz : 0;
      if (low.pressure > 0 && high.pressure > 0) {
        return low.pressure * Math.pow(high.pressure / low.pressure, frac);
      }
      return low.pressure + (high.pressure - low.pressure) * frac;
    }
  }
  return last.pressure;
}

function liftParcelToPressure(
  startTempC: number,
  startDewPointC: number,
  startPressureHpa: number,
  targetPressureHpa: number
): number {
  const safeStartP = clampFinite(startPressureHpa, 300, 1085, 1000);
  const safeTargetP = clampFinite(targetPressureHpa, 100, 1085, 500);
  const { lclPressureHpa, lclTempC } = computeLCL(
    startTempC,
    startDewPointC,
    safeStartP
  );

  if (safeTargetP >= lclPressureHpa) {
    const tK =
      (startTempC + 273.15) *
      Math.pow(safeTargetP / Math.max(50, safeStartP), KAPPA);
    return tK - 273.15;
  }

  let p = lclPressureHpa;
  let t = lclTempC;
  const step = 5;
  while (p > safeTargetP) {
    const dp = Math.min(step, p - safeTargetP);
    const k1 = moistAdiabaticDtdP(t, p);
    const k2 = moistAdiabaticDtdP(t - k1 * dp * 0.5, p - dp * 0.5);
    t -= k2 * dp;
    p -= dp;
  }
  return safeFinite(t, -20);
}

/**
 * Herhangi bir başlangıç parselinden (yüzey, karışım tabakası veya yükseltilmiş tabaka)
 * 300 hPa'ya kadar CAPE, CIN, LFC, EL ve tam parsel eğrisi entegrasyonu.
 * Kararlı kış profilinde LFC oluşmadığında sahte negatif alanı CIN olarak raporlamaz (CIN === 0).
 * Termodinamik Kalkan: `p_LFC <= p_LCL + 2` değişmezini kesin olarak korur (LFC asla LCL altında çıkmaz).
 */
function integrateParcelCape(
  sortedLevels: SoundingLevel[],
  startTempC: number,
  startDewPointC: number,
  startPressureHpa: number,
  pStep = 10
): {
  cape: number;
  cin: number;
  lcl: { lclHeightM: number; lclTempC: number; lclPressureHpa: number };
  lfcPressureHpa: number | null;
  elPressureHpa: number | null;
  parcelProfile: ParcelPoint[];
} {
  const safeStartT = clampFinite(startTempC, -95, 65, 15);
  const safeTd = Math.min(safeStartT, clampFinite(startDewPointC, -105, 65, safeStartT));
  const safeStartP = clampFinite(startPressureHpa, 300, 1085, 1000);
  const lcl = computeLCL(safeStartT, safeTd, safeStartP);
  const startE = saturationVaporPressure(safeTd);
  const startW = mixingRatio(startE, safeStartP);

  const parcelProfile: ParcelPoint[] = [];
  let currentP = safeStartP;
  let parcelT = safeStartT;

  const pushPoint = (p: number, pTemp: number) => {
    const env = interpolateProfile(sortedLevels, p);
    const envE = saturationVaporPressure(Math.min(env.dewPointC, env.tempC));
    const envW = mixingRatio(envE, p);
    const parcelW =
      p >= lcl.lclPressureHpa
        ? startW
        : mixingRatio(saturationVaporPressure(pTemp), p);
    const envTvK = virtualTemperatureK(env.tempC, envW);
    const parcelTvK = virtualTemperatureK(pTemp, parcelW);
    const rawEnvTvC = envTvK - 273.15;
    const rawParcelTvC = parcelTvK - 273.15;
    parcelProfile.push({
      pressure: p === 0 ? 0 : p,
      envTempC: env.tempC === 0 ? 0 : env.tempC,
      envDewPointC: env.dewPointC === 0 ? 0 : env.dewPointC,
      parcelTempC: pTemp === 0 ? 0 : pTemp,
      envTvK,
      parcelTvK,
      envTvC: rawEnvTvC === 0 ? 0 : rawEnvTvC,
      parcelTvC: rawParcelTvC === 0 ? 0 : rawParcelTvC
    });
  };

  pushPoint(currentP, parcelT);

  while (currentP > 300) {
    const nextP = Math.max(300, currentP - pStep);
    if (nextP >= lcl.lclPressureHpa) {
      parcelT =
        (safeStartT + 273.15) * Math.pow(nextP / safeStartP, KAPPA) - 273.15;
    } else if (currentP > lcl.lclPressureHpa && nextP < lcl.lclPressureHpa) {
      const dpMoist = lcl.lclPressureHpa - nextP;
      const k1 = moistAdiabaticDtdP(lcl.lclTempC, lcl.lclPressureHpa);
      const k2 = moistAdiabaticDtdP(
        lcl.lclTempC - k1 * dpMoist * 0.5,
        lcl.lclPressureHpa - dpMoist * 0.5
      );
      parcelT = lcl.lclTempC - k2 * dpMoist;
    } else {
      const dp = currentP - nextP;
      const k1 = moistAdiabaticDtdP(parcelT, currentP);
      const k2 = moistAdiabaticDtdP(parcelT - k1 * dp * 0.5, currentP - dp * 0.5);
      parcelT -= k2 * dp;
    }
    currentP = nextP;
    pushPoint(currentP, parcelT);
  }

  let lfcPressureHpa: number | null = null;
  let elPressureHpa: number | null = null;
  let cape = 0;
  let pendingNegEnergy = 0;
  let cinBeforeLfc = 0;

  for (let i = 0; i < parcelProfile.length - 1; i++) {
    const a = parcelProfile[i];
    const b = parcelProfile[i + 1];
    const diffA = a.parcelTvK - a.envTvK;
    const diffB = b.parcelTvK - b.envTvK;
    const avgDiff = 0.5 * (diffA + diffB);
    const dLnP = Math.log(a.pressure / b.pressure);
    const dE = R_D * avgDiff * dLnP;

    if (dE < 0 && lfcPressureHpa === null) {
      pendingNegEnergy += dE;
    }

    if (lfcPressureHpa === null && b.pressure <= lcl.lclPressureHpa + 20 && diffB > 0) {
      if (diffA <= 0 && diffB > diffA) {
        const crossFrac = (0 - diffA) / (diffB - diffA);
        lfcPressureHpa = a.pressure + (b.pressure - a.pressure) * crossFrac;
      } else {
        lfcPressureHpa = b.pressure;
      }
      cinBeforeLfc = pendingNegEnergy;
    }

    if (dE > 0 && (lfcPressureHpa !== null || a.pressure <= lcl.lclPressureHpa)) {
      if (lfcPressureHpa === null) {
        lfcPressureHpa = a.pressure;
        cinBeforeLfc = pendingNegEnergy;
      }
      cape += dE;
      elPressureHpa = b.pressure;
    }
  }

  // Termodinamik koruma: p_LFC asla LCL'nin altında (p_LFC > p_LCL) olamaz
  if (lfcPressureHpa !== null) {
    lfcPressureHpa = Math.min(lfcPressureHpa, lcl.lclPressureHpa);
  }

  const validConvection =
    lfcPressureHpa !== null &&
    elPressureHpa !== null &&
    elPressureHpa <= lfcPressureHpa + 2 &&
    Number.isFinite(cape) &&
    cape >= 1;
  const cin =
    validConvection && Number.isFinite(cinBeforeLfc) ? roundInt(cinBeforeLfc, 0) : 0;

  return {
    cape: validConvection ? Math.max(0, cape) : 0,
    cin,
    lcl,
    lfcPressureHpa: validConvection ? lfcPressureHpa : null,
    elPressureHpa: validConvection ? elPressureHpa : null,
    parcelProfile
  };
}

/**
 * Bunkers et al. (2000) Right-Mover Fırtına Hareket Vektörü ile tutarlı
 * 0–1 km AGL ve 0–3 km AGL Storm-Relative Helicity [m²/s²].
 * Yüksek platoda istasyon yüksekliği (`baseAltM`) üzerinden gerçek AGL (`+1000 m / +3000 m`) alır.
 */
function computeBunkersSrh(
  sortedLevels: SoundingLevel[],
  baseElevationM?: number
): {
  srh01: number;
  srh03: number;
} {
  if (sortedLevels.length < 2) return { srh01: 0, srh03: 0 };

  const baseAltM =
    typeof baseElevationM === "number" && Number.isFinite(baseElevationM)
      ? baseElevationM
      : safeFinite(sortedLevels[0].altitudeM, 0);

  // 0–6 km AGL ağırlıksız ortalama rüzgar (500 m adımlarla 13 seviye)
  let sumU = 0;
  let sumV = 0;
  const meanSteps = 13;
  for (let i = 0; i < meanSteps; i++) {
    const uv = interpolateUvAtAltitudeM(sortedLevels, baseAltM + i * 500);
    sumU += uv.u;
    sumV += uv.v;
  }
  const meanU = sumU / meanSteps;
  const meanV = sumV / meanSteps;

  // Bunkers 0–0.5 km kuyruk ve 5.5–6.0 km baş rüzgar farkı vektörü
  const uv0 = interpolateUvAtAltitudeM(sortedLevels, baseAltM);
  const uv05 = interpolateUvAtAltitudeM(sortedLevels, baseAltM + 500);
  const uv55 = interpolateUvAtAltitudeM(sortedLevels, baseAltM + 5500);
  const uv60 = interpolateUvAtAltitudeM(sortedLevels, baseAltM + 6000);
  const shU = 0.5 * (uv55.u + uv60.u) - 0.5 * (uv0.u + uv05.u);
  const shV = 0.5 * (uv55.v + uv60.v) - 0.5 * (uv0.v + uv05.v);
  const shMag = Math.hypot(shU, shV);

  // Bunkers sapma büyüklüğü D = 7.5 m/s (kırılma vektörünün 90° sağına)
  const D = 7.5;
  const rmU = shMag > 1e-3 ? meanU + (D * shV) / shMag : meanU;
  const rmV = shMag > 1e-3 ? meanV - (D * shU) / shMag : meanV;

  const aglGrid01 = [0, 200, 400, 600, 800, 1000];
  let srh01Raw = 0;
  for (let i = 0; i < aglGrid01.length - 1; i++) {
    const a = interpolateUvAtAltitudeM(sortedLevels, baseAltM + aglGrid01[i]);
    const b = interpolateUvAtAltitudeM(sortedLevels, baseAltM + aglGrid01[i + 1]);
    srh01Raw += (b.u - rmU) * (a.v - rmV) - (a.u - rmU) * (b.v - rmV);
  }

  const aglGrid13 = [1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000];
  let srh13Raw = 0;
  for (let i = 0; i < aglGrid13.length - 1; i++) {
    const a = interpolateUvAtAltitudeM(sortedLevels, baseAltM + aglGrid13[i]);
    const b = interpolateUvAtAltitudeM(sortedLevels, baseAltM + aglGrid13[i + 1]);
    srh13Raw += (b.u - rmU) * (a.v - rmV) - (a.u - rmU) * (b.v - rmV);
  }

  const srh01 = Number.isFinite(srh01Raw) ? Math.max(0, roundInt(srh01Raw, 0)) : 0;
  const srh03 = Number.isFinite(srh01Raw + srh13Raw)
    ? Math.max(0, roundInt(srh01Raw + srh13Raw, 0))
    : 0;
  return {
    srh01,
    srh03
  };
}

/**
 * Downdraft CAPE (DCAPE, J/kg): 700 hPa (veya P_sfc - 80 hPa) ıslak termometre parselinin
 * nemli adyabatla yüzeye inerken ürettiği negatif yüzdürme enerjisi -> microburst göstergesi.
 */
function computeDcape(sortedLevels: SoundingLevel[], surfaceP: number): number {
  if (sortedLevels.length === 0 || !Number.isFinite(surfaceP)) return 0;
  const startP = Math.min(surfaceP - 80, 700);
  if (startP <= 500 || startP >= surfaceP) return 0;
  const env700 = interpolateProfile(sortedLevels, startP);
  const rh700 = relativeHumidityFromDewPoint(env700.tempC, env700.dewPointC);
  let parcelT = wetBulbStullC(env700.tempC, rh700);

  let p = startP;
  const step = 15;
  let dcape = 0;

  while (p < surfaceP) {
    const nextP = Math.min(surfaceP, p + step);
    const dp = nextP - p;
    if (dp <= 0) break;
    const midP = p + dp * 0.5;
    const k1 = moistAdiabaticDtdP(parcelT, p);
    const k2 = moistAdiabaticDtdP(parcelT + k1 * dp * 0.5, midP);
    const nextT = parcelT + k2 * dp;

    const envMid = interpolateProfile(sortedLevels, midP);
    const tMid = 0.5 * (parcelT + nextT);
    const diffK = envMid.tempC - tMid; // pozitifse parsel çevreden soğuk -> hızlanarak aşağı iner!
    if (diffK > 0 && nextP > 0 && p > 0) {
      dcape += R_D * diffK * Math.log(nextP / p);
    }
    parcelT = nextT;
    p = nextP;
  }

  return Number.isFinite(dcape) ? Math.max(0, roundInt(dcape, 0)) : 0;
}

/**
 * effectiveLevels üzerinde en üstteki T >= 0 -> T < 0 donma seviyesi (0°C izotermi) hesabı.
 * Tüm profil <= 0°C ise istasyon rakımı ve P_sfc döner (KESİN KİLİT 2).
 */
function computeFreezingLevel(
  effectiveLevels: SoundingLevel[],
  stationElevationM: number,
  surfaceP: number,
  surfaceTempC?: number
): { freezingLevelM: number | null; freezingPressureHpa: number | null } {
  if (effectiveLevels.length === 0) {
    if (typeof surfaceTempC === "number" && surfaceTempC <= 0) {
      return {
        freezingLevelM: roundInt(stationElevationM, 0),
        freezingPressureHpa: roundFixed(surfaceP, 1, 1013.2)
      };
    }
    return { freezingLevelM: null, freezingPressureHpa: null };
  }

  const allSubFreezing = effectiveLevels.every((lvl) => lvl.temperature <= 0);
  if (allSubFreezing) {
    return {
      freezingLevelM: roundInt(stationElevationM, 0),
      freezingPressureHpa: roundFixed(surfaceP, 1, 1013.2)
    };
  }

  // En üstteki (en düşük basınç / en yüksek irtifa) T >= 0 -> T < 0 geçişini bul
  let foundAltM: number | null = null;
  let foundPressureHpa: number | null = null;

  for (let i = 0; i < effectiveLevels.length - 1; i++) {
    const low = effectiveLevels[i];
    const high = effectiveLevels[i + 1];
    if (low.temperature >= 0 && high.temperature < 0) {
      const spanT = low.temperature - high.temperature;
      const frac = spanT > 1e-6 ? low.temperature / spanT : 0;
      foundAltM = Math.max(
        roundInt(stationElevationM, 0),
        roundInt(low.altitudeM + frac * (high.altitudeM - low.altitudeM), 0)
      );
      foundPressureHpa = roundFixed(
        low.pressure * Math.pow(high.pressure / low.pressure, frac),
        1,
        700
      );
    }
  }

  if (
    foundAltM === null &&
    typeof surfaceTempC === "number" &&
    surfaceTempC <= 0
  ) {
    return {
      freezingLevelM: roundInt(stationElevationM, 0),
      freezingPressureHpa: roundFixed(surfaceP, 1, 1013.2)
    };
  }

  return {
    freezingLevelM: foundAltM,
    freezingPressureHpa: foundPressureHpa
  };
}

/**
 * P_sfc -> 300 hPa kesintisiz çevre T, Td, Tv profili.
 * MU yükseltilmiş parsel seçildiğinde bile SkewTCanvas alt atmosfer çevre eğrisini eksiksiz çizer.
 */
function buildEnvProfile(
  effectiveLevels: SoundingLevel[],
  surfaceP: number,
  surfaceTempC: number,
  surfaceDewPointC: number,
  stationElevationM: number
): EnvProfilePoint[] {
  const topP = 300;
  const startP = Math.max(topP, Math.round(surfaceP * 10) / 10);

  // Eğer effectiveLevels[0] yüzey basıncının belirgin altındaysa (örn. deniz seviyesinde P_sfc=1015, ilk izobar=1000),
  // çevre eğrisinin tam P_sfc noktasında yüzey T/Td ile başlaması için geçici referans dizisi oluştur.
  const curveLevels: SoundingLevel[] =
    effectiveLevels.length > 0 && startP > effectiveLevels[0].pressure + 1.5
      ? [
          {
            pressure: startP,
            altitudeM: stationElevationM,
            temperature: surfaceTempC,
            dewPoint: surfaceDewPointC,
            humidity: relativeHumidityFromDewPoint(surfaceTempC, surfaceDewPointC),
            windSpeedKt: effectiveLevels[0].windSpeedKt,
            windDirection: effectiveLevels[0].windDirection
          },
          ...effectiveLevels
        ]
      : effectiveLevels;

  const rawPressures: number[] = [startP, topP];
  for (const lvl of curveLevels) {
    if (lvl.pressure <= startP && lvl.pressure >= topP) {
      rawPressures.push(Math.round(lvl.pressure * 10) / 10);
    }
  }
  for (let p = Math.floor(startP / 10) * 10; p >= topP; p -= 10) {
    if (p <= startP && p >= topP) rawPressures.push(p);
  }

  rawPressures.sort((a, b) => b - a);

  const uniquePressures: number[] = [];
  for (const p of rawPressures) {
    if (
      uniquePressures.length === 0 ||
      uniquePressures[uniquePressures.length - 1] - p >= 0.25
    ) {
      uniquePressures.push(p);
    }
  }
  if (uniquePressures[uniquePressures.length - 1] !== topP) {
    if (uniquePressures[uniquePressures.length - 1] - topP < 0.25) {
      uniquePressures[uniquePressures.length - 1] = topP;
    } else {
      uniquePressures.push(topP);
    }
  }

  return uniquePressures.map((p) => {
    const env = interpolateProfile(curveLevels, p);
    const e = saturationVaporPressure(Math.min(env.dewPointC, env.tempC));
    const w = mixingRatio(e, p);
    const tvC = virtualTemperatureK(env.tempC, w) - 273.15;
    return {
      pressure: roundFixed(p, 1, topP),
      altitudeM: Math.max(0, roundInt(env.altitudeM, stationElevationM)),
      envTempC: roundFixed(env.tempC, 2, surfaceTempC),
      envDewPointC: roundFixed(env.dewPointC, 2, surfaceDewPointC),
      envTvC: roundFixed(tvC, 2, surfaceTempC)
    };
  });
}

export type SoundingAnalysisInput = {
  surfaceTempC: number;
  surfaceHumidity: number;
  surfacePressureHpa: number;
  elevationM?: number;
  isStationPressure?: boolean;
  surfaceWindSpeedKmh?: number;
  surfaceWindSpeedKt?: number;
  surfaceWindDirection?: number;
  levels: SoundingLevel[];
};

function sanitizeRawSoundingLevels(rawLevels: SoundingLevel[]): SoundingLevel[] {
  const valid = (rawLevels ?? []).filter(
    (lvl) => lvl && typeof lvl.pressure === "number" && Number.isFinite(lvl.pressure) && lvl.pressure > 0
  );
  return valid
    .sort((a, b) => b.pressure - a.pressure)
    .map((lvl) => {
      const temp = clampFinite(lvl.temperature, -95, 65, 0);
      const dp = Math.min(temp, clampFinite(lvl.dewPoint, -105, 65, temp - 4));
      const alt =
        typeof lvl.altitudeM === "number" && Number.isFinite(lvl.altitudeM)
          ? lvl.altitudeM
          : standardBarometricAltitudeM(lvl.pressure);
      return {
        pressure: lvl.pressure,
        altitudeM: alt,
        temperature: temp,
        dewPoint: dp,
        humidity: clampFinite(
          lvl.humidity,
          1,
          100,
          Math.round(relativeHumidityFromDewPoint(temp, dp))
        ),
        windSpeedKt: Math.max(0, safeFinite(lvl.windSpeedKt, 0)),
        windDirection: ((safeFinite(lvl.windDirection, 0) % 360) + 360) % 360
      };
    });
}

export function analyzeConvectiveProfile(
  input: SoundingAnalysisInput
): CapeAnalysisResult {
  const surfaceTempC = clampFinite(input.surfaceTempC, -80, 60, 15);
  const clampedRh = clamp(safeFinite(input.surfaceHumidity, 60), 1, 100);
  const surfaceDewPointC = dewPointMagnus(surfaceTempC, clampedRh);
  const wetBulbC = roundFixed(wetBulbStullC(surfaceTempC, clampedRh), 1, surfaceTempC);

  const surfaceP = computeStationSurfacePressureHpa({
    ...input,
    surfaceTempC,
    surfaceHumidity: clampedRh
  });
  const hasElevatedSurface =
    input.elevationM !== undefined &&
    Number.isFinite(input.elevationM) &&
    input.elevationM > 5;
  const stationElevationM =
    input.elevationM !== undefined && Number.isFinite(input.elevationM)
      ? Math.max(0, roundInt(input.elevationM, 0))
      : 0;

  // Ham sinoptik seviyeler (1000 hPa mutasyonu YOK; 500–1000 dam kalınlık hesabı için korunur)
  const sanitizedLevels = sanitizeRawSoundingLevels(input.levels);
  const rawSortedLevels: SoundingLevel[] =
    sanitizedLevels.length > 0
      ? sanitizedLevels
      : [
          {
            pressure: Math.round(surfaceP * 10) / 10,
            altitudeM: stationElevationM,
            temperature: surfaceTempC,
            dewPoint: surfaceDewPointC,
            humidity: roundInt(clampedRh, 60),
            windSpeedKt: 0,
            windDirection: 0
          }
        ];

  // Yeraltı filtreleme (`lvl.pressure > surfaceP + 2` veya `hasElevatedSurface && lvl.altitudeM < stationElevationM - 20` elenir)
  // ve yüksek irtifa gerçek yüzey düğümü
  let effectiveLevels: InternalSoundingLevel[];
  if (hasElevatedSurface) {
    const elevM = Math.max(0, input.elevationM!);
    const aboveGroundRaw = rawSortedLevels.filter(
      (lvl) =>
        !(lvl.pressure > surfaceP + 2) &&
        !(lvl.altitudeM < stationElevationM - 20) &&
        lvl.pressure < surfaceP - 1.5 &&
        lvl.altitudeM > elevM + 8
    );

    // Yüksek rakımda monoton artan irtifa garantisi (bozuk NWP jeopotansiyel çakışmalarına karşı kalkan)
    let prevAlt = roundInt(elevM, 0);
    const aboveGround = aboveGroundRaw.map((lvl) => {
      const fixedAlt = lvl.altitudeM > prevAlt ? lvl.altitudeM : prevAlt + 10;
      prevAlt = fixedAlt;
      return fixedAlt === lvl.altitudeM ? lvl : { ...lvl, altitudeM: fixedAlt };
    });

    const interpAtSfc = interpolateProfile(rawSortedLevels, surfaceP);
    const sfcWindKt =
      typeof input.surfaceWindSpeedKt === "number" && Number.isFinite(input.surfaceWindSpeedKt)
        ? Math.max(0, input.surfaceWindSpeedKt)
        : typeof input.surfaceWindSpeedKmh === "number" && Number.isFinite(input.surfaceWindSpeedKmh)
          ? Math.max(0, input.surfaceWindSpeedKmh * KMH_TO_KT)
          : aboveGround[0]?.windSpeedKt ?? interpAtSfc.windSpeedKt ?? 0;
    const sfcWindDir =
      typeof input.surfaceWindDirection === "number" && Number.isFinite(input.surfaceWindDirection)
        ? ((input.surfaceWindDirection % 360) + 360) % 360
        : aboveGround[0]?.windDirection ?? interpAtSfc.windDirection ?? 0;

    const sfcNode: InternalSoundingLevel = {
      pressure: Math.round(surfaceP * 10) / 10,
      altitudeM: roundInt(elevM, 0),
      temperature: surfaceTempC,
      dewPoint: surfaceDewPointC,
      humidity: roundInt(clampedRh, 60),
      windSpeedKt: sfcWindKt,
      windDirection: sfcWindDir,
      isSurface: true
    };
    effectiveLevels = [sfcNode, ...aboveGround];
  } else {
    const filtered = rawSortedLevels.filter((lvl) => !(lvl.pressure > surfaceP + 2));
    effectiveLevels =
      filtered.length > 0
        ? filtered.map((lvl) =>
            lvl.altitudeM < 0 ? { ...lvl, altitudeM: 0 } : lvl
          )
        : rawSortedLevels.map((lvl) =>
            lvl.altitudeM < 0 ? { ...lvl, altitudeM: 0 } : lvl
          );
  }

  // `elevationM` geçirilmeden yüksek-rakım `surfacePressureHpa < 860` verildiyse parsel yolunun
  // 850 hPa yeraltı izobarına veya 700 hPa tavanına yapışmasını önleyen parsel çevre profili
  const parcelEnvLevels: SoundingLevel[] =
    !hasElevatedSurface &&
    surfaceP < 860 &&
    effectiveLevels.length > 0 &&
    surfaceP > effectiveLevels[0].pressure + 2
      ? [
          {
            pressure: Math.round(surfaceP * 10) / 10,
            altitudeM: Math.max(
              0,
              Math.min(
                effectiveLevels[0].altitudeM - 20,
                standardBarometricAltitudeM(surfaceP)
              )
            ),
            temperature: surfaceTempC,
            dewPoint: surfaceDewPointC,
            humidity: roundInt(clampedRh, 60),
            windSpeedKt: effectiveLevels[0].windSpeedKt,
            windDirection: effectiveLevels[0].windDirection
          },
          ...effectiveLevels
        ]
      : effectiveLevels;

  // 1. Yüzey Tabanlı SBCAPE & Tam Parsel Eğrisi
  const sbRaw = integrateParcelCape(
    parcelEnvLevels,
    surfaceTempC,
    surfaceDewPointC,
    surfaceP,
    10
  );
  const roundedSbCape = Math.max(0, roundInt(sbRaw.cape, 0));
  const sbLclPressureHpa = roundInt(sbRaw.lcl.lclPressureHpa, 850);
  const sbLfcPressureHpa =
    sbRaw.lfcPressureHpa !== null
      ? Math.min(sbLclPressureHpa, roundInt(sbRaw.lfcPressureHpa, sbLclPressureHpa))
      : null;
  const sbTrajectory: ParcelTrajectory = {
    mode: "sb",
    labelTr: "Yüzey Tabanlı (SB)",
    startPressureHpa: roundFixed(surfaceP, 1, 1013.2),
    startTempC: roundFixed(surfaceTempC, 1, 15),
    startDewPointC: roundFixed(surfaceDewPointC, 1, 8),
    cape: roundedSbCape,
    cin: sbRaw.cin,
    lclHeightM: Math.max(0, roundInt(sbRaw.lcl.lclHeightM, 0)),
    lclPressureHpa: sbLclPressureHpa,
    lfcPressureHpa: sbLfcPressureHpa,
    elPressureHpa: sbRaw.elPressureHpa !== null ? roundInt(sbRaw.elPressureHpa, 300) : null,
    parcelProfile: sbRaw.parcelProfile
  };

  // 2. Mixed-Layer MLCAPE (en alt 0–100 hPa ortalama potansiyel sıcaklık θ ve karışım oranı w)
  const mlDepthHpa = Math.min(100, Math.max(20, surfaceP - 400));
  const mlSteps = 11;
  let sumThetaK = 0;
  let sumW = 0;
  for (let i = 0; i < mlSteps; i++) {
    const p = surfaceP - (mlDepthHpa * i) / (mlSteps - 1);
    const env =
      i === 0
        ? { tempC: surfaceTempC, dewPointC: surfaceDewPointC }
        : interpolateProfile(parcelEnvLevels, p);
    const e = saturationVaporPressure(Math.min(env.dewPointC, env.tempC));
    sumThetaK += potentialTemperatureK(env.tempC, p);
    sumW += mixingRatio(e, p);
  }
  const meanThetaK = sumThetaK / mlSteps;
  const meanW = sumW / mlSteps;
  const mlStartTempC = meanThetaK * Math.pow(surfaceP / 1000, KAPPA) - 273.15;
  const mlStartE = Math.max(0.05, (meanW * surfaceP) / (EPSILON + meanW));
  const mlLnRatio = Math.log(mlStartE / 6.112);
  const mlStartDewPointC = Math.min(
    mlStartTempC,
    (243.5 * mlLnRatio) / (17.67 - mlLnRatio)
  );

  const mlRaw = integrateParcelCape(
    parcelEnvLevels,
    mlStartTempC,
    mlStartDewPointC,
    surfaceP,
    10
  );
  const mlcape = Math.max(0, roundInt(mlRaw.cape, 0));
  const mlcin = mlRaw.cin;
  const mlLclAglM = Math.max(0, roundInt(mlRaw.lcl.lclHeightM, 0));
  const mlLclPressureHpa = roundInt(mlRaw.lcl.lclPressureHpa, 850);
  const mlLfcPressureHpa =
    mlRaw.lfcPressureHpa !== null
      ? Math.min(mlLclPressureHpa, roundInt(mlRaw.lfcPressureHpa, mlLclPressureHpa))
      : null;

  const mlTrajectory: ParcelTrajectory = {
    mode: "ml",
    labelTr: "Karışım Tabakası (ML)",
    startPressureHpa: roundFixed(surfaceP, 1, 1013.2),
    startTempC: roundFixed(mlStartTempC, 1, 15),
    startDewPointC: roundFixed(mlStartDewPointC, 1, 8),
    cape: mlcape,
    cin: mlcin,
    lclHeightM: mlLclAglM,
    lclPressureHpa: mlLclPressureHpa,
    lfcPressureHpa: mlLfcPressureHpa,
    elPressureHpa: mlRaw.elPressureHpa !== null ? roundInt(mlRaw.elPressureHpa, 300) : null,
    parcelProfile: mlRaw.parcelProfile
  };

  // 3. Most-Unstable MUCAPE
  // P_sfc >= 860 hPa iken klasik min(700, P_sfc - 250); derin alpin platoda (P_sfc < 860 hPa)
  // Math.min(surfaceP - 20, Math.max(450, surfaceP - 280)) ile 4-düğümlü [sfc, 700, 500, 300] profillerini tam tarar.
  const muTopP =
    surfaceP >= 860
      ? Math.max(450, Math.min(700, surfaceP - 250))
      : Math.min(surfaceP - 20, Math.max(450, surfaceP - 280));
  const candidateSet = new Set<number>([surfaceP]);
  const pressureGrid =
    surfaceP >= 860
      ? [975, 950, 925, 900, 875, 850, 825, 800, 775, 750, 725, 700, 650, 600]
      : [850, 825, 800, 775, 750, 725, 700, 650, 600, 550, 500, 475, 450];
  for (const p of pressureGrid) {
    if (p <= surfaceP && p >= muTopP) candidateSet.add(p);
  }
  for (const lvl of parcelEnvLevels) {
    if (lvl.pressure <= surfaceP && lvl.pressure >= muTopP) candidateSet.add(lvl.pressure);
  }
  const candidatePs = [...candidateSet].sort((a, b) => b - a);

  let bestThetaE = -Infinity;
  let muStart = { p: surfaceP, t: surfaceTempC, td: surfaceDewPointC };
  for (const p of candidatePs) {
    const env =
      Math.abs(p - surfaceP) < 0.2
        ? { tempC: surfaceTempC, dewPointC: surfaceDewPointC }
        : interpolateProfile(parcelEnvLevels, p);
    const e = saturationVaporPressure(Math.min(env.dewPointC, env.tempC));
    const w = mixingRatio(e, p);
    const thE = equivalentPotentialTemperatureK(env.tempC, p, w, env.dewPointC);
    if (thE > bestThetaE) {
      bestThetaE = thE;
      muStart = { p, t: env.tempC, td: env.dewPointC };
    }
  }

  const muCandidate =
    Math.abs(muStart.p - surfaceP) < 0.2
      ? sbRaw
      : integrateParcelCape(parcelEnvLevels, muStart.t, muStart.td, muStart.p, 10);

  // MUCAPE >= max(SBCAPE, MLCAPE) fiziksel değişmezini garanti et
  let muChosen = muCandidate;
  let muOrigin = muStart;
  if (roundedSbCape > Math.round(muChosen.cape)) {
    muChosen = sbRaw;
    muOrigin = { p: surfaceP, t: surfaceTempC, td: surfaceDewPointC };
  }
  if (mlcape > Math.round(muChosen.cape)) {
    muChosen = mlRaw;
    muOrigin = { p: surfaceP, t: mlStartTempC, td: mlStartDewPointC };
  }

  const baseAltForAgl = hasElevatedSurface
    ? stationElevationM
    : interpolateProfile(parcelEnvLevels, surfaceP).altitudeM;
  const muOriginAltM =
    Math.abs(muOrigin.p - surfaceP) < 0.2
      ? baseAltForAgl
      : interpolateProfile(parcelEnvLevels, muOrigin.p).altitudeM;
  const muLclAglM = Math.max(
    0,
    roundInt(muOriginAltM - baseAltForAgl + muChosen.lcl.lclHeightM, 0)
  );

  const mucape = Math.max(0, roundInt(muChosen.cape, 0));
  const mucin = muChosen.cin;
  const muLclPressureHpa = roundInt(muChosen.lcl.lclPressureHpa, 850);
  const muLfcPressureHpa =
    muChosen.lfcPressureHpa !== null
      ? Math.min(muLclPressureHpa, roundInt(muChosen.lfcPressureHpa, muLclPressureHpa))
      : null;

  const muTrajectory: ParcelTrajectory = {
    mode: "mu",
    labelTr: "En Kararsız (MU)",
    startPressureHpa: roundFixed(muOrigin.p, 1, 850),
    startTempC: roundFixed(muOrigin.t, 1, 15),
    startDewPointC: roundFixed(muOrigin.td, 1, 8),
    cape: mucape,
    cin: mucin,
    lclHeightM: muLclAglM,
    lclPressureHpa: muLclPressureHpa,
    lfcPressureHpa: muLfcPressureHpa,
    elPressureHpa: muChosen.elPressureHpa !== null ? roundInt(muChosen.elPressureHpa, 300) : null,
    parcelProfile: muChosen.parcelProfile
  };

  const env700 = interpolateProfile(parcelEnvLevels, 700);
  const env500 = interpolateProfile(parcelEnvLevels, 500);

  const parcel500FromSfc = liftParcelToPressure(
    surfaceTempC,
    surfaceDewPointC,
    surfaceP,
    500
  );
  const liftedIndex = env500.tempC - parcel500FromSfc;

  // 4. Kararsızlık İndeksleri:
  // P_sfc >= 860 hPa iken klasik 850 hPa tabanlı SI, K, TT, SWEAT %100 bit-özdeş korunur.
  // P_sfc < 860 hPa yüksek platoda (Erzurum, Kars, Van, Ardahan, Uludağ, Sarıkamış, Başkale, Ovit)
  // yeraltındaki 850 hPa hayaleti yerine min(surfaceP, 800 hPa) taban parseli ve 700/600 + 500 hPa kullanılır.
  let isHighAltitudeModifiedIndex = false;
  let showalterIndex: number;
  let kIndex: number;
  let totalTotals: number;
  let sweatIndex: number;

  if (surfaceP >= 860) {
    const env850 = interpolateProfile(effectiveLevels, 850);
    const showalterStartP = Math.min(surfaceP, 850);
    const envShowalter = interpolateProfile(effectiveLevels, showalterStartP);
    const parcel500From850 = liftParcelToPressure(
      envShowalter.tempC,
      envShowalter.dewPointC,
      showalterStartP,
      500
    );
    showalterIndex = env500.tempC - parcel500From850;

    kIndex =
      env850.tempC - env500.tempC + env850.dewPointC - (env700.tempC - env700.dewPointC);

    totalTotals = env850.tempC + env850.dewPointC - 2 * env500.tempC;

    const td850Term = env850.dewPointC > 0 ? 12 * env850.dewPointC : 0;
    const ttTerm = totalTotals > 49 ? 20 * (totalTotals - 49) : 0;
    const windTerm = 2 * env850.windSpeedKt + env500.windSpeedKt;
    const dirDiffDeg = env500.windDirection - env850.windDirection;
    const shearValid =
      env850.windDirection >= 130 &&
      env850.windDirection <= 250 &&
      env500.windDirection >= 210 &&
      env500.windDirection <= 310 &&
      dirDiffDeg > 0 &&
      env850.windSpeedKt >= 15 &&
      env500.windSpeedKt >= 15;
    const shearTerm = shearValid
      ? 125 * (Math.sin((dirDiffDeg * Math.PI) / 180) + 0.2)
      : 0;
    sweatIndex = Math.max(0, td850Term + ttTerm + windTerm + shearTerm);
  } else {
    isHighAltitudeModifiedIndex = true;
    const pLow = Math.min(surfaceP, 800);
    const envLow =
      Math.abs(pLow - surfaceP) < 0.2
        ? {
            tempC: surfaceTempC,
            dewPointC: surfaceDewPointC,
            windSpeedKt: parcelEnvLevels[0]?.windSpeedKt ?? 0,
            windDirection: parcelEnvLevels[0]?.windDirection ?? 0
          }
        : interpolateProfile(parcelEnvLevels, pLow);
    const tLow = envLow.tempC;
    const tdLow = Math.min(tLow, envLow.dewPointC);

    const pMid = pLow < 730 ? 600 : 700;
    const envMid = interpolateProfile(parcelEnvLevels, pMid);
    const midDepression = Math.max(0, envMid.tempC - Math.min(envMid.tempC, envMid.dewPointC));

    // SI_mod: taban parselini (T_low, Td_low, p_low) doğrudan 500 hPa'ya kaldırır
    const parcel500FromLow = liftParcelToPressure(tLow, tdLow, pLow, 500);
    showalterIndex = env500.tempC - parcel500FromLow;

    // K_mod & TT_mod: hipsometrik katman kalınlığı + su buharı karışım oranı (w_low) korunumlu
    // eşdeğer taban dönüşümü (p_low -> 850 hPa sınırında klasik K ve TT ile tam sürekli birleşir;
    // kararlı kış soğuğunda sahte TT şişmesi yapmaz).
    const eLow = saturationVaporPressure(tdLow);
    const wLow = mixingRatio(eLow, pLow);
    const dzTo850M =
      pLow < 850
        ? ((R_D * Math.max(220, tLow + 273.15 + 3)) / G_0) *
          Math.log(850 / Math.max(500, pLow))
        : 0;
    const tLowEq = tLow + 0.0065 * dzTo850M;
    const eLowEq = Math.max(0.05, (wLow * Math.max(pLow, 850)) / (EPSILON + wLow));
    const lnRatioEq = Math.log(eLowEq / 6.112);
    const tdLowEq = Math.min(tLowEq, (243.5 * lnRatioEq) / (17.67 - lnRatioEq));

    kIndex = tLowEq - env500.tempC + tdLowEq - midDepression;
    totalTotals = tLowEq + tdLowEq - 2 * env500.tempC;

    const tdLowTerm = tdLowEq > 0 ? 12 * tdLowEq : 0;
    const ttTerm = totalTotals > 49 ? 20 * (totalTotals - 49) : 0;
    const windTerm = 2 * envLow.windSpeedKt + env500.windSpeedKt;
    const dirDiffDeg = env500.windDirection - envLow.windDirection;
    const shearValid =
      envLow.windDirection >= 130 &&
      envLow.windDirection <= 250 &&
      env500.windDirection >= 210 &&
      env500.windDirection <= 310 &&
      dirDiffDeg > 0 &&
      envLow.windSpeedKt >= 15 &&
      env500.windSpeedKt >= 15;
    const shearTerm = shearValid
      ? 125 * (Math.sin((dirDiffDeg * Math.PI) / 180) + 0.2)
      : 0;
    sweatIndex = Math.max(0, tdLowTerm + ttTerm + windTerm + shearTerm);
  }

  // 0–6 km Bulk Wind Shear (yüksek rakımda istasyon yüzeyinden stationElevationM + 6000 m ASL'ye;
  // deniz seviyesinde klasik 1000 -> 500 hPa)
  let bulkShear06Kt: number;
  let shearTopPressureHpa: number;
  if (hasElevatedSurface) {
    const baseAlt = stationElevationM;
    const uvLow = interpolateUvAtAltitudeM(parcelEnvLevels, baseAlt);
    const uvHigh = interpolateUvAtAltitudeM(parcelEnvLevels, baseAlt + 6000);
    const lowW = uvMsToWindKtDir(uvLow.u, uvLow.v);
    const highW = uvMsToWindKtDir(uvHigh.u, uvHigh.v);
    bulkShear06Kt = computeBulkWindShearKt(
      lowW.windSpeedKt,
      lowW.windDirection,
      highW.windSpeedKt,
      highW.windDirection
    );
    if (stationElevationM < 500 && surfaceP >= 950) {
      shearTopPressureHpa = 500;
    } else {
      const rawTopP = interpolatePressureAtAltitudeM(parcelEnvLevels, baseAlt + 6000);
      shearTopPressureHpa = Math.round(clampFinite(rawTopP, 300, 500, 400) / 5) * 5;
    }
  } else if (surfaceP < 860) {
    const baseAlt = safeFinite(parcelEnvLevels[0]?.altitudeM, standardBarometricAltitudeM(surfaceP));
    const uvLow = interpolateUvAtAltitudeM(parcelEnvLevels, baseAlt);
    const uvHigh = interpolateUvAtAltitudeM(parcelEnvLevels, baseAlt + 6000);
    const lowW = uvMsToWindKtDir(uvLow.u, uvLow.v);
    const highW = uvMsToWindKtDir(uvHigh.u, uvHigh.v);
    bulkShear06Kt = computeBulkWindShearKt(
      lowW.windSpeedKt,
      lowW.windDirection,
      highW.windSpeedKt,
      highW.windDirection
    );
    const rawTopP = interpolatePressureAtAltitudeM(parcelEnvLevels, baseAlt + 6000);
    shearTopPressureHpa = Math.round(clampFinite(rawTopP, 300, 500, 400) / 5) * 5;
  } else {
    const env1000 = interpolateProfile(effectiveLevels, 1000);
    bulkShear06Kt = computeBulkWindShearKt(
      env1000.windSpeedKt,
      env1000.windDirection,
      env500.windSpeedKt,
      env500.windDirection
    );
    shearTopPressureHpa = 500;
  }
  const bulkShear06Ms = bulkShear06Kt * KT_TO_MS;

  // 5. Bunkers 0–1 km & 0–3 km AGL SRH, SPC SCP, SPC Sabit-Tabaka STP, Craven-Brooks ve DCAPE
  const srhBaseAlt = hasElevatedSurface
    ? stationElevationM
    : safeFinite(parcelEnvLevels[0]?.altitudeM, 0);
  const { srh01, srh03 } = computeBunkersSrh(parcelEnvLevels, srhBaseAlt);
  const effectiveShearTerm =
    bulkShear06Ms < 10 ? 0 : Math.min(1.5, bulkShear06Ms / 20);
  const scpCinTerm =
    mucin >= -40 ? 1 : mucin <= -180 ? 0 : Math.max(0, Math.min(1, -40 / mucin));
  const scp =
    mucape >= 450 && scpCinTerm > 0
      ? roundFixed(
          Math.max(
            0,
            (mucape / 1000) * (srh03 / 50) * effectiveShearTerm * scpCinTerm
          ),
          2,
          0
        )
      : 0;

  // SPC Thompson et al. Sabit-Tabaka Significant Tornado Parameter (STP) — Z_mllcl AGL metredir!
  const lclTerm =
    mlLclAglM < 1000
      ? 1
      : mlLclAglM > 2000
        ? 0
        : (2000 - mlLclAglM) / 1000;
  const bwdTerm =
    bulkShear06Ms < 12.5 ? 0 : Math.min(1.5, bulkShear06Ms / 20);
  const cinTerm =
    mlcin >= -50 ? 1 : mlcin <= -200 ? 0 : (200 + mlcin) / 150;
  const stp =
    mlcape > 0
      ? roundFixed(
          Math.max(
            0,
            (mlcape / 1500) *
              lclTerm *
              (Math.max(0, srh01) / 150) *
              bwdTerm *
              cinTerm
          ),
          2,
          0
        )
      : 0;

  const sigSevere = Math.max(0, roundInt(mucape * bulkShear06Ms, 0));
  const dcape = computeDcape(parcelEnvLevels, surfaceP);

  // Gerçek dinamik jeopotansiyel yükseklik farkından 700–500 hPa lapse rate (°C/km)
  const rawDz700500Km = (env500.altitudeM - env700.altitudeM) / 1000;
  const dz700500Km = Math.max(1.5, safeFinite(rawDz700500Km, 2.5));
  const rawLapse700500 = (env700.tempC - env500.tempC) / dz700500Km;
  const lapseRate700500 = roundFixed(rawLapse700500, 1, 6.5);

  // Sinoptik 500–1000 hPa jeopotansiyel kalınlık (filtreleme öncesi ham rawSortedLevels üzerinden!)
  const rawEnv1000 = interpolateProfile(rawSortedLevels, 1000);
  const rawEnv500 = interpolateProfile(rawSortedLevels, 500);
  const rawThicknessDam = (rawEnv500.altitudeM - rawEnv1000.altitudeM) / 10;
  const thickness5001000Dam = roundFixed(rawThicknessDam, 1, 540);

  // 0°C Donma Sınırı (effectiveLevels üzerinde en üstteki T >= 0 -> T < 0 geçişi)
  const { freezingLevelM, freezingPressureHpa } = computeFreezingLevel(
    effectiveLevels,
    stationElevationM,
    surfaceP,
    surfaceTempC
  );

  // Kesintisiz P_sfc -> 300 hPa çevre T, Td, Tv profili
  const envProfile = buildEnvProfile(
    effectiveLevels,
    surfaceP,
    surfaceTempC,
    surfaceDewPointC,
    stationElevationM
  );

  const levels: ComputedLevelMetrics[] = effectiveLevels.map((lvl) => {
    const e = saturationVaporPressure(Math.min(lvl.dewPoint, lvl.temperature));
    const w = mixingRatio(e, lvl.pressure);
    const row: ComputedLevelMetrics = {
      pressure: lvl.pressure === 0 ? 0 : lvl.pressure,
      altitudeM: Math.max(0, roundInt(lvl.altitudeM, stationElevationM)),
      temperature: roundFixed(lvl.temperature, 1, surfaceTempC),
      dewPoint: roundFixed(lvl.dewPoint, 1, surfaceDewPointC),
      humidity: roundInt(relativeHumidityFromDewPoint(lvl.temperature, lvl.dewPoint), 60),
      windSpeedKt: Math.max(0, roundInt(lvl.windSpeedKt, 0)),
      windDirection: roundInt(((safeFinite(lvl.windDirection, 0) % 360) + 360) % 360, 0),
      mixingRatioGKg: roundFixed(w * 1000, 2, 0),
      virtualTempK: roundFixed(virtualTemperatureK(lvl.temperature, w), 2, 273.15),
      potentialTempK: roundFixed(potentialTemperatureK(lvl.temperature, lvl.pressure), 1, 288.15),
      equivPotentialTempK: roundFixed(
        equivalentPotentialTemperatureK(
          lvl.temperature,
          lvl.pressure,
          w,
          lvl.dewPoint
        ),
        1,
        295
      )
    };
    if (lvl.isSurface) {
      row.isSurface = true;
    }
    return row;
  });

  const safeLi = roundFixed(liftedIndex, 1, 0);
  const safeSi = roundFixed(showalterIndex, 1, 0);
  const safeKi = roundFixed(kIndex, 1, 0);
  const safeTt = roundFixed(totalTotals, 1, 0);
  const safeSweat = Math.max(0, roundInt(sweatIndex, 0));

  return {
    cape: sbTrajectory.cape,
    cin: sbTrajectory.cin,
    mucape,
    mucin,
    muParcelPressureHpa: roundInt(muTrajectory.startPressureHpa, 850),
    mlcape,
    mlcin,
    dcape,
    srh01,
    srh03,
    scp: safeFinite(scp, 0),
    stp: safeFinite(stp, 0),
    sigSevere,
    wetBulbC,
    lclHeightM: sbTrajectory.lclHeightM,
    lclPressureHpa: sbTrajectory.lclPressureHpa,
    lfcPressureHpa: sbTrajectory.lfcPressureHpa,
    elPressureHpa: sbTrajectory.elPressureHpa,
    liftedIndex: safeLi,
    showalterIndex: safeSi,
    kIndex: safeKi,
    totalTotals: safeTt,
    sweatIndex: safeSweat,
    bulkShear06Kt,
    shearTopPressureHpa,
    isHighAltitudeModifiedIndex,
    lapseRate700500,
    thickness5001000Dam,
    surfaceDewPointC: roundFixed(surfaceDewPointC, 1, 0),
    surfacePressureHpa: roundFixed(surfaceP, 1, 1013.2),
    stationElevationM,
    freezingLevelM,
    freezingPressureHpa,
    capeRisk: classifyCapeRisk(Math.max(sbTrajectory.cape, mucape)),
    liRisk: classifyLiftedIndexRisk(safeLi),
    kRisk: classifyKIndexRisk(safeKi),
    levels,
    envProfile,
    parcelProfile: sbTrajectory.parcelProfile,
    parcels: {
      mu: muTrajectory,
      sb: sbTrajectory,
      ml: mlTrajectory
    }
  };
}
