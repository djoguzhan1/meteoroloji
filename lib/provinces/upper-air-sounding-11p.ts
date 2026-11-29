import {
  dewPointMagnus,
  relativeHumidityFromDewPoint,
  saturationVaporPressure,
  mixingRatio,
  virtualTemperatureK
} from "../thermo-cape";
import type { SoundingLevel } from "../weather-types";

/**
 * ATMOS v5.0 — DALGA 2B (`FİZİK-10`)
 * 11-İzobarik Seviyeli Üst Atmosfer Sondajı, Hipsometrik Yeraltı Basınç Süzgeci
 * & Kanonik Kalibre Donma Sınırı (`freezingLevelM`) Motoru
 *
 * KRİTİK OPEN-METEO API SÖZLEŞMESİ:
 * Open-Meteo `/v1/forecast` genel uç noktası `975 hPa` ve `750 hPa` seviyelerinde
 * `HTTP 400 Bad Request` döndürür. Bu nedenle yalnızca %100 desteklenen kanonik
 * 11 izobarik seviye (`1000, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300 hPa`)
 * kullanılır.
 *
 * Saf TypeScript modülü — hem Sunucu hem İstemci paketlerinde sıfır `node:*` bağımlılığı.
 */

const G_0 = 9.80665; // m/s^2 standart yerçekimi ivmesi
const R_D = 287.05; // J/(kg·K) kuru hava gaz sabiti
const KMH_TO_KT = 0.539957; // 1 km/s = 0.539957 knot

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

// ============================================================================
// 1. `PRESSURE_LEVEL_META_11P` & OPEN-METEO PARAMETRE ÜRETİCİLERİ
// ============================================================================

/**
 * Open-Meteo `/v1/forecast` genel uç noktasında %100 desteklenen kanonik 11 basınç seviyesi (hPa).
 * DİKKAT: `975` ve `750` hPa genel `/v1/forecast` uç noktasında HTTP 400 ürettiği için KESİNLİKLE YASAKTIR.
 */
export const CANONICAL_PRESSURE_LEVELS_11P = [
  1000,
  950,
  925,
  900,
  850,
  800,
  700,
  600,
  500,
  400,
  300
] as const;

export type CanonicalIsobaricPressureHpa =
  (typeof CANONICAL_PRESSURE_LEVELS_11P)[number];

/** Open-Meteo `/v1/forecast` genel uç noktasında HTTP 400 döndüren yasaklı seviyeler */
export const FORBIDDEN_OPEN_METEO_FORECAST_PRESSURE_LEVELS = [975, 750] as const;

export interface PressureLevelMeta11p {
  readonly hpa: CanonicalIsobaricPressureHpa;
  /** ICAO / WMO standart atmosfer yaklaşık jeopotansiyel irtifası (m MSL) */
  readonly stdAltM: number;
  readonly labelTr: string;
}

/**
 * Türkiye'nin kıyı (0–200 m), İç Anadolu / Göller (900–1200 m), Doğu Anadolu yüksek platoları
 * (Kars 1775 m, Erzurum 1890 m -> `800 hPa ~1950 m`) ve Alpin geçitleri (Ovit 2640 m -> `700/600 hPa`)
 * için optimize edilmiş 11 izobarik seviye meta tablosu.
 */
export const PRESSURE_LEVEL_META_11P: readonly PressureLevelMeta11p[] = Object.freeze([
  Object.freeze({
    hpa: 1000,
    stdAltM: 110,
    labelTr: "1000 hPa (~110 m · Deniz ve Kıyı Sınır Tabakası)"
  }),
  Object.freeze({
    hpa: 950,
    stdAltM: 540,
    labelTr: "950 hPa (~540 m · Alçak Havza ve Kıyı Yamaç Kuşağı)"
  }),
  Object.freeze({
    hpa: 925,
    stdAltM: 760,
    labelTr: "925 hPa (~760 m · Sinoptik Sınır Tabakası)"
  }),
  Object.freeze({
    hpa: 900,
    stdAltM: 990,
    labelTr: "900 hPa (~990 m · İç Anadolu ve Göller Platosu Sınır Katmanı)"
  }),
  Object.freeze({
    hpa: 850,
    stdAltM: 1460,
    labelTr: "850 hPa (~1460 m · Alt Troposfer ve Cephesel Adveksiyon)"
  }),
  Object.freeze({
    hpa: 800,
    stdAltM: 1950,
    labelTr: "800 hPa (~1950 m · Erzurum-Kars Yüksek Platosu Serbest Sınır Üstü)"
  }),
  Object.freeze({
    hpa: 700,
    stdAltM: 3010,
    labelTr: "700 hPa (~3010 m · Yüksek Plato Serbest Atmosfer ve Nem Akısı)"
  }),
  Object.freeze({
    hpa: 600,
    stdAltM: 4200,
    labelTr: "600 hPa (~4200 m · Orta Troposfer ve DGZ Kristal Büyüme Kuşağı)"
  }),
  Object.freeze({
    hpa: 500,
    stdAltM: 5570,
    labelTr: "500 hPa (~5570 m · Sinoptik Oluk ve Vortisite Seviyesi)"
  }),
  Object.freeze({
    hpa: 400,
    stdAltM: 7180,
    labelTr: "400 hPa (~7180 m · Üst Troposfer Karışık Faz Buzlanma Tepesi)"
  }),
  Object.freeze({
    hpa: 300,
    stdAltM: 9160,
    labelTr: "300 hPa (~9160 m · Kutup/Subtropikal Jet Akımı)"
  })
]);

export const UPPER_AIR_11P_FIELD_PREFIXES = [
  "temperature",
  "relative_humidity",
  "dew_point",
  "wind_speed",
  "wind_direction",
  "geopotential_height"
] as const;

export type UpperAir11pFieldPrefix = (typeof UPPER_AIR_11P_FIELD_PREFIXES)[number];

/**
 * Çok-modelli `hybridUrl` sorgusuna yüksek rakımlı platolar (`cityElevationM >= 1400 m`) ve
 * Van Gölü (`1648 m`) göl-etkisi kar (DEK) / SLR fiziği için eklenecek üst seviye değişkenleri.
 */
export const HYBRID_EXTRA_UPPER_VARS = [
  "temperature_700hPa",
  "wind_speed_700hPa",
  "wind_direction_700hPa"
] as const;

export interface BuildUpperAir11pVarsOptions {
  /** Varsayılan `true`: `dew_point_{hpa}hPa` değişkenini listeye dahil eder */
  includeDewPoint?: boolean;
}

/**
 * Verilen basınç değerinin Open-Meteo `/v1/forecast` kanonik 11 seviye listesinde olup olmadığını doğrular.
 */
export function isSupportedOpenMeteoForecastPressureHpa(
  hpa: number
): hpa is CanonicalIsobaricPressureHpa {
  return (CANONICAL_PRESSURE_LEVELS_11P as readonly number[]).includes(hpa);
}

/**
 * `lib/weather.ts` içerisindeki mevcut Open-Meteo `/v1/forecast` saatlik parametre isimlendirmesiyle
 * %100 uyumlu olarak 11 izobarik seviyenin sıcaklık, bağıl nem, çiy noktası, rüzgar hızı,
 * rüzgar yönü ve jeopotansiyel yükseklik değişken listesini (varsayılan 66 değişken) üretir.
 */
export function buildUpperAir11pHourlyVars(
  options?: BuildUpperAir11pVarsOptions
): string[] {
  const includeDewPoint = options?.includeDewPoint ?? true;
  return PRESSURE_LEVEL_META_11P.flatMap(({ hpa }) => {
    const vars: string[] = [
      `temperature_${hpa}hPa`,
      `relative_humidity_${hpa}hPa`
    ];
    if (includeDewPoint) {
      vars.push(`dew_point_${hpa}hPa`);
    }
    vars.push(
      `wind_speed_${hpa}hPa`,
      `wind_direction_${hpa}hPa`,
      `geopotential_height_${hpa}hPa`
    );
    return vars;
  });
}

/**
 * Mevcut `hybridUrl` saatlik CSV veya dizi parametrelerine `HYBRID_EXTRA_UPPER_VARS` (`temperature_700hPa`)
 * değişkenlerini tekrarsız biçimde ekler.
 */
export function appendHybridExtraUpperVars(
  baseHourlyVars: string | readonly string[]
): string {
  const baseList =
    typeof baseHourlyVars === "string"
      ? baseHourlyVars
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : [...baseHourlyVars];
  const seen = new Set<string>(baseList);
  for (const extra of HYBRID_EXTRA_UPPER_VARS) {
    if (!seen.has(extra)) {
      seen.add(extra);
      baseList.push(extra);
    }
  }
  return baseList.join(",");
}

// ============================================================================
// 2. İRTİFA-DUYARLI VE YERALTI-ARINDIRILMIŞ SONDAJ İNŞACISI
// ============================================================================

/**
 * `SoundingLevel` tipini değiştirmeden %100 geriye dönük uyumlu biçimde genişleten,
 * gerçek yerden yüksekliği (`aglM`) ve yüzey/yeraltı bayraklarını taşıyan sondaj düğümü.
 */
export interface ElevationAwareSoundingLevel extends SoundingLevel {
  /** Yerden yükseklik (Above Ground Level, m): `Math.max(0, Math.round(altitudeM - cityElevationM))` */
  aglM: number;
  /** İstasyon rakımındaki (`cityElevationM` / `pSfcHpa`) kalibre edilmiş yüzey parseli düğümü mü? */
  isSurface?: boolean;
  /** İstasyon topoğrafyasının altında kalan sanal (Shuell indirgemeli) yeraltı izobarı mı? */
  isSubterranean?: boolean;
}

export type UpperAirHourlyRawSource = Record<
  string,
  ReadonlyArray<number | null | undefined> | undefined
>;

/**
 * WMO No. 8 (CIMO) sanal sıcaklık düzeltmeli hipsometrik denklem ile
 * istasyonun gerçek yüzey basıncını ($P_{\text{sfc}}$, hPa) hesaplar:
 *
 * $$P_{\text{sfc}} = P_{\text{msl}} \exp\!\left(-\frac{g_0 \, z_{\text{sfc}}}{R_d \, \overline{T_v}}\right)$$
 *
 * Örnekler:
 * - Bursa (`100 m`, `1016 hPa`, `+8 °C`) -> `~1003.9 hPa`
 * - Kars (`1775 m`, `1018 hPa`, `+2 °C`) -> `~818.9 hPa` (`850..1000 hPa` yeraltında, `800 hPa` hemen üstte)
 * - Erzurum (`1890 m`, `1020 hPa`, `-6 °C`) -> `~805.5 hPa` (`850..1000 hPa` yeraltında, `800 hPa` hemen üstte)
 * - Ovit (`2640 m`, `1018 hPa`, `-4 °C`) -> `~733.5 hPa` (`800..1000 hPa` yeraltında, `700 hPa` hemen üstte)
 */
export function estimateStationSurfacePressureHpa(
  elevationM: number,
  mslPressureHpa?: number | null,
  surfaceTempC?: number | null,
  surfaceRhPct?: number | null
): number {
  const zSfc = Number.isFinite(elevationM) ? Math.max(0, elevationM) : 0;
  const pMsl = clamp(
    typeof mslPressureHpa === "number" && Number.isFinite(mslPressureHpa)
      ? mslPressureHpa
      : 1013.25,
    850,
    1085
  );

  if (zSfc <= 0.5) {
    return Number(pMsl.toFixed(2));
  }

  const fallbackStdTempC = 15 - 0.0065 * zSfc;
  const tSfc =
    typeof surfaceTempC === "number" && Number.isFinite(surfaceTempC)
      ? clamp(surfaceTempC, -55, 55)
      : fallbackStdTempC;
  const rhSfc = clamp(
    typeof surfaceRhPct === "number" && Number.isFinite(surfaceRhPct)
      ? surfaceRhPct
      : 65,
    1,
    100
  );

  // WMO No. 8 ilk tahmin basıncı P^(0) ve su buharı sanal sıcaklık düzeltmesi
  const denom0 = Math.max(195, tSfc + 273.15 + 0.00325 * zSfc);
  const p0 = pMsl * Math.exp((-G_0 * zSfc) / (R_D * denom0));
  const tdSfc = dewPointMagnus(tSfc, rhSfc);
  const eSfc = saturationVaporPressure(Math.min(tdSfc, tSfc));
  const wSfc = mixingRatio(eSfc, p0);
  const tvSfcK = virtualTemperatureK(tSfc, wSfc);

  // İstasyon ile ortalama deniz seviyesi arasındaki kolon ortalama sanal sıcaklığı (0.5 * 6.5 K/km)
  const meanColumnTvK = Math.max(195, tvSfcK + 0.00325 * zSfc);
  const pSfc = pMsl * Math.exp((-G_0 * zSfc) / (R_D * meanColumnTvK));

  return Number(clamp(pSfc, 450, 1080).toFixed(2));
}

export interface FilterAboveGroundSoundingOptions {
  cityElevationM: number;
  /** Doğrudan bilinen istasyon yüzey basıncı (hPa); verilmezse hypsometrik olarak hesaplanır */
  pSfcHpa?: number | null;
  mslPressureHpa?: number | null;
  surfaceTempC?: number | null;
  surfaceHumidityPct?: number | null;
  /** Varsayılan `20` m: `altitudeM < cityElevationM - 20` ise yeraltı kabul edilir */
  altitudeSubterraneanMarginM?: number;
  /** Varsayılan `3` hPa: `pressure > pSfcHpa + 3` ise yeraltı kabul edilir */
  pressureSubterraneanMarginHpa?: number;
  /** Varsayılan `false`: `true` ise yeraltı seviyeleri elenmez, `isSubterranean: true` ile işaretlenir */
  includeSubterraneanLevels?: boolean;
}

/**
 * Verilen sondaj dizisinde yeraltında kalan sanal izobarik seviyeleri
 * (`altitudeM < cityElevationM - 20` VEYA `pressure > pSfcHpa + 3`) süzer ve
 * her seviye için gerçek `aglM = Math.max(0, Math.round(altitudeM - cityElevationM))` değerini hesaplar.
 */
export function filterAboveGroundSoundingLevels(
  levels: readonly SoundingLevel[],
  options: FilterAboveGroundSoundingOptions
): ElevationAwareSoundingLevel[] {
  const elevM = Number.isFinite(options.cityElevationM)
    ? Math.max(0, options.cityElevationM)
    : 0;
  const pSfcHpa =
    typeof options.pSfcHpa === "number" && Number.isFinite(options.pSfcHpa)
      ? options.pSfcHpa
      : estimateStationSurfacePressureHpa(
          elevM,
          options.mslPressureHpa,
          options.surfaceTempC,
          options.surfaceHumidityPct
        );

  const altMarginM = options.altitudeSubterraneanMarginM ?? 20;
  const pMarginHpa = options.pressureSubterraneanMarginHpa ?? 3;
  const includeSubterranean = options.includeSubterraneanLevels === true;

  const annotated: ElevationAwareSoundingLevel[] = [];
  for (const lv of levels) {
    if (!Number.isFinite(lv.pressure) || !Number.isFinite(lv.altitudeM)) {
      continue;
    }
    const existingFlags = lv as Partial<ElevationAwareSoundingLevel>;
    const isSurfaceNode = existingFlags.isSurface === true;
    const isSubterranean =
      !isSurfaceNode &&
      (lv.altitudeM < elevM - altMarginM || lv.pressure > pSfcHpa + pMarginHpa);

    if (!includeSubterranean && isSubterranean) {
      continue;
    }

    annotated.push({
      pressure: lv.pressure,
      altitudeM: Math.round(lv.altitudeM),
      aglM: isSurfaceNode ? 0 : Math.max(0, Math.round(lv.altitudeM - elevM)),
      temperature: lv.temperature,
      dewPoint: Math.min(lv.temperature, lv.dewPoint),
      humidity: Math.round(clamp(lv.humidity, 1, 100)),
      windSpeedKt: Math.max(0, Math.round(lv.windSpeedKt)),
      windDirection: Math.round(((lv.windDirection % 360) + 360) % 360),
      ...(isSurfaceNode ? { isSurface: true } : {}),
      isSubterranean
    });
  }

  annotated.sort((a, b) => b.pressure - a.pressure);
  return annotated;
}

export interface BuildElevationAwareSounding11pInput {
  /** Open-Meteo `forecastJson.hourly` nesnesi (`temperature_800hPa`, `geopotential_height_800hPa`, vb.) */
  hourlyRaw?: UpperAirHourlyRawSource | null;
  /** `hourlyRaw` dizilerindeki saat indeksi (`idx`) */
  hourIndex?: number;
  /** İsteğe bağlı hazır ham izobarik seviyeler (`hourlyRaw` yerine doğrudan test/veri beslemek için) */
  rawIsobaricLevels?: readonly SoundingLevel[] | null;
  /** İstasyon / il / ilçe gerçek rakımı (m MSL) */
  cityElevationM: number;
  /** Kalibre edilmiş 2m yüzey sıcaklığı (°C) */
  surfaceTempC?: number | null;
  /** Kalibre edilmiş 2m bağıl nem (%) */
  surfaceHumidityPct?: number | null;
  /** Kalibre edilmiş 2m çiy noktası (°C) */
  surfaceDewPointC?: number | null;
  /** Deniz seviyesine indirgenmiş basınç QNH / MSLP (hPa) */
  mslPressureHpa?: number | null;
  /** Doğrudan bilinen istasyon yüzey basıncı `P_sfc` (hPa); verilmezse hypsometrik olarak hesaplanır */
  stationPressureHpa?: number | null;
  /** Kalibre edilmiş 10m rüzgar hızı (km/s) */
  surfaceWindSpeedKmh?: number | null;
  /** Kalibre edilmiş 10m rüzgar hızı (knot) */
  surfaceWindSpeedKt?: number | null;
  /** Kalibre edilmiş 10m rüzgar yönü (derece, 0..360) */
  surfaceWindDirectionDeg?: number | null;
  /** İsteğe bağlı 700 hPa rüzgar hızı (km/s); beslenirse 700 hPa sondaj düğümüne bağlanır */
  wind700SpeedKmh?: number | null;
  /** İsteğe bağlı 700 hPa rüzgar yönü (derece, 0..360); beslenirse 700 hPa sondaj düğümüne bağlanır */
  wind700DirDeg?: number | null;
  /** İsteğe bağlı 700 hPa sıcaklığı (°C); beslenirse 700 hPa sondaj düğümüne bağlanır */
  temp700C?: number | null;
  /**
   * Varsayılan `false`:
   * - `false`: Yeraltı izobarları elenir ve en alt düğüm olarak tam `cityElevationM` / `pSfcHpa`
   *   üzerindeki kalibre edilmiş yüzey parseli eklenir.
   * - `true`: Yeraltı izobarları `isSubterranean: true` bayrağıyla korunur.
   */
  includeSubterraneanLevels?: boolean;
  /** Varsayılan `true` (`includeSubterraneanLevels === false` iken): kalibre yüzey parselini en alta ekler */
  prependCalibratedSurfaceParcel?: boolean;
}

function readFiniteAt(
  raw: UpperAirHourlyRawSource | null | undefined,
  key: string,
  idx: number
): number | null {
  if (!raw) return null;
  const arr = raw[key];
  if (!arr || idx < 0 || idx >= arr.length) return null;
  const val = arr[idx];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

/**
 * 11 izobarik seviyeden irtifa-duyarlı ve yeraltı-arındırılmış dikey sondaj inşa eder:
 * - Eski `aglM: altitudeM` (MSL yüksekliğini AGL sanma) ve yüksek rakımlarda (`Erzurum 1890 m`,
 *   `Kars 1775 m`, `Ovit 2640 m`) yerin altındaki hayali Shuell `1000/950/925/900/850 hPa`
 *   seviyelerinin CAPE, SLR ve Bourgouin kar sınırı hesaplarını bozması hatalarını tamamen giderir.
 * - Varsayılan modda (`includeSubterraneanLevels = false`), yeraltı seviyeleri elenir ve en alt düğüm
 *   olarak tam `(cityElevationM, pSfcHpa)` noktasında kalibre edilmiş yüzey parseli eklenir.
 */
export function buildElevationAwareSounding11p(
  input: BuildElevationAwareSounding11pInput
): ElevationAwareSoundingLevel[] {
  const elevM = Number.isFinite(input.cityElevationM)
    ? Math.max(0, input.cityElevationM)
    : 0;
  const idx =
    typeof input.hourIndex === "number" && Number.isFinite(input.hourIndex)
      ? Math.max(0, Math.trunc(input.hourIndex))
      : 0;
  const raw = input.hourlyRaw ?? null;

  const rawSfcT = readFiniteAt(raw, "temperature_2m", idx);
  const rawSfcRh = readFiniteAt(raw, "relative_humidity_2m", idx);
  const rawSfcDp = readFiniteAt(raw, "dew_point_2m", idx);
  const rawMslP = readFiniteAt(raw, "pressure_msl", idx);
  const rawWs10Kmh = readFiniteAt(raw, "wind_speed_10m", idx);
  const rawWd10Deg = readFiniteAt(raw, "wind_direction_10m", idx);

  const sfcTempC =
    typeof input.surfaceTempC === "number" && Number.isFinite(input.surfaceTempC)
      ? input.surfaceTempC
      : rawSfcT ?? Number((15 - 0.0065 * elevM).toFixed(1));

  let sfcRhPct: number;
  let sfcDewPointC: number;
  if (
    typeof input.surfaceHumidityPct === "number" &&
    Number.isFinite(input.surfaceHumidityPct)
  ) {
    sfcRhPct = clamp(input.surfaceHumidityPct, 1, 100);
    sfcDewPointC =
      typeof input.surfaceDewPointC === "number" &&
      Number.isFinite(input.surfaceDewPointC)
        ? Math.min(sfcTempC, input.surfaceDewPointC)
        : dewPointMagnus(sfcTempC, sfcRhPct);
  } else if (
    typeof input.surfaceDewPointC === "number" &&
    Number.isFinite(input.surfaceDewPointC)
  ) {
    sfcDewPointC = Math.min(sfcTempC, input.surfaceDewPointC);
    sfcRhPct = relativeHumidityFromDewPoint(sfcTempC, sfcDewPointC);
  } else if (rawSfcRh !== null) {
    sfcRhPct = clamp(rawSfcRh, 1, 100);
    sfcDewPointC =
      rawSfcDp !== null
        ? Math.min(sfcTempC, rawSfcDp)
        : dewPointMagnus(sfcTempC, sfcRhPct);
  } else if (rawSfcDp !== null) {
    sfcDewPointC = Math.min(sfcTempC, rawSfcDp);
    sfcRhPct = relativeHumidityFromDewPoint(sfcTempC, sfcDewPointC);
  } else {
    sfcRhPct = 60;
    sfcDewPointC = dewPointMagnus(sfcTempC, sfcRhPct);
  }

  const mslPressureHpa =
    typeof input.mslPressureHpa === "number" && Number.isFinite(input.mslPressureHpa)
      ? input.mslPressureHpa
      : rawMslP ?? 1013.25;

  const pSfcHpa =
    typeof input.stationPressureHpa === "number" &&
    Number.isFinite(input.stationPressureHpa)
      ? clamp(input.stationPressureHpa, 450, 1080)
      : estimateStationSurfacePressureHpa(elevM, mslPressureHpa, sfcTempC, sfcRhPct);

  const explicitT700 =
    typeof input.temp700C === "number" && Number.isFinite(input.temp700C)
      ? input.temp700C
      : null;
  const explicitWs700Kmh =
    typeof input.wind700SpeedKmh === "number" && Number.isFinite(input.wind700SpeedKmh)
      ? input.wind700SpeedKmh
      : readFiniteAt(raw, "wind700SpeedKmh", idx);
  const explicitWd700Deg =
    typeof input.wind700DirDeg === "number" && Number.isFinite(input.wind700DirDeg)
      ? input.wind700DirDeg
      : readFiniteAt(raw, "wind700DirDeg", idx);

  const rawIsobaric: SoundingLevel[] =
    input.rawIsobaricLevels && input.rawIsobaricLevels.length > 0
      ? input.rawIsobaricLevels.map((lv) => {
          if (Math.abs(lv.pressure - 700) <= 2) {
            const nextTemp =
              explicitT700 !== null ? Number(explicitT700.toFixed(1)) : lv.temperature;
            const nextDp = Math.min(nextTemp, lv.dewPoint);
            return {
              ...lv,
              temperature: nextTemp,
              dewPoint: nextDp,
              windSpeedKt:
                explicitWs700Kmh !== null
                  ? Math.max(0, Math.round(explicitWs700Kmh * KMH_TO_KT))
                  : lv.windSpeedKt,
              windDirection:
                explicitWd700Deg !== null
                  ? Math.round(((explicitWd700Deg % 360) + 360) % 360)
                  : lv.windDirection
            };
          }
          return { ...lv };
        })
      : PRESSURE_LEVEL_META_11P.map(({ hpa, stdAltM }) => {
          const rawT =
            hpa === 700 && explicitT700 !== null
              ? explicitT700
              : readFiniteAt(raw, `temperature_${hpa}hPa`, idx);
          const rawRh = readFiniteAt(raw, `relative_humidity_${hpa}hPa`, idx);
          const rawDp = readFiniteAt(raw, `dew_point_${hpa}hPa`, idx);
          const rawWs =
            hpa === 700 && explicitWs700Kmh !== null
              ? explicitWs700Kmh
              : readFiniteAt(raw, `wind_speed_${hpa}hPa`, idx);
          const rawWd =
            hpa === 700 && explicitWd700Deg !== null
              ? explicitWd700Deg
              : readFiniteAt(raw, `wind_direction_${hpa}hPa`, idx);
          const rawGph = readFiniteAt(raw, `geopotential_height_${hpa}hPa`, idx);

          const altitudeM = rawGph !== null ? Math.round(rawGph) : stdAltM;
          const dzFromSfcM = altitudeM - elevM;

          const fallbackT = sfcTempC - (dzFromSfcM / 1000) * 6.2;
          const tempC = rawT !== null ? rawT : fallbackT;

          let rhPct: number;
          let dpC: number;
          if (rawRh !== null && rawDp !== null) {
            rhPct = clamp(rawRh, 1, 100);
            dpC = Math.min(tempC, rawDp);
          } else if (rawRh !== null) {
            rhPct = clamp(rawRh, 1, 100);
            dpC = dewPointMagnus(tempC, rhPct);
          } else if (rawDp !== null) {
            dpC = Math.min(tempC, rawDp);
            rhPct = relativeHumidityFromDewPoint(tempC, dpC);
          } else {
            rhPct = clamp(sfcRhPct - Math.max(0, dzFromSfcM) / 240, 15, 100);
            dpC = dewPointMagnus(tempC, rhPct);
          }

          return {
            pressure: hpa,
            altitudeM,
            temperature: Number(tempC.toFixed(1)),
            dewPoint: Number(dpC.toFixed(1)),
            humidity: Math.round(rhPct),
            windSpeedKt:
              rawWs !== null ? Math.max(0, Math.round(rawWs * KMH_TO_KT)) : 0,
            windDirection:
              rawWd !== null ? Math.round(((rawWd % 360) + 360) % 360) : 0
          };
        });

  const includeSubterranean = input.includeSubterraneanLevels === true;
  const filtered = filterAboveGroundSoundingLevels(rawIsobaric, {
    cityElevationM: elevM,
    pSfcHpa,
    includeSubterraneanLevels: includeSubterranean
  });

  if (includeSubterranean) {
    return filtered;
  }

  const shouldPrependSurface = input.prependCalibratedSurfaceParcel ?? true;
  if (!shouldPrependSurface) {
    return filtered;
  }

  const firstAbove = filtered[0];
  const sfcWindKt =
    typeof input.surfaceWindSpeedKt === "number" &&
    Number.isFinite(input.surfaceWindSpeedKt)
      ? Math.max(0, Math.round(input.surfaceWindSpeedKt))
      : typeof input.surfaceWindSpeedKmh === "number" &&
          Number.isFinite(input.surfaceWindSpeedKmh)
        ? Math.max(0, Math.round(input.surfaceWindSpeedKmh * KMH_TO_KT))
        : rawWs10Kmh !== null
          ? Math.max(0, Math.round(rawWs10Kmh * KMH_TO_KT))
          : firstAbove?.windSpeedKt ?? 0;

  const sfcWindDir =
    typeof input.surfaceWindDirectionDeg === "number" &&
    Number.isFinite(input.surfaceWindDirectionDeg)
      ? Math.round(((input.surfaceWindDirectionDeg % 360) + 360) % 360)
      : rawWd10Deg !== null
        ? Math.round(((rawWd10Deg % 360) + 360) % 360)
        : firstAbove?.windDirection ?? 0;

  const sfcPressureRounded = Number(pSfcHpa.toFixed(1));
  const sfcAltitudeRounded = Math.round(elevM);

  const surfaceParcelNode: ElevationAwareSoundingLevel = {
    pressure: sfcPressureRounded,
    altitudeM: sfcAltitudeRounded,
    aglM: 0,
    temperature: Number(sfcTempC.toFixed(1)),
    dewPoint: Number(Math.min(sfcTempC, sfcDewPointC).toFixed(1)),
    humidity: Math.round(clamp(sfcRhPct, 1, 100)),
    windSpeedKt: sfcWindKt,
    windDirection: sfcWindDir,
    isSurface: true,
    isSubterranean: false
  };

  // Yüzey parseli ile çakışan veya yüzey parselinin hemen altında/aynı basıncında kalan
  // sınır izobarını (ör. P_sfc=999 hPa iken 1000 hPa) eleyerek kesin monoton P ve Z sağla.
  const strictlyAboveSurface = filtered.filter(
    (lv) =>
      !lv.isSurface &&
      lv.pressure < sfcPressureRounded - 0.5 &&
      lv.altitudeM > sfcAltitudeRounded + 5
  );

  return [surfaceParcelNode, ...strictlyAboveSurface];
}

/**
 * İrtifa-duyarlı sondaj profilinden belirli bir izobarik seviyenin (ör. `850`, `800`, `700` hPa)
 * sıcaklığını okur; o seviye istasyonun altında kaldığı için elenmişse `null` döndürür.
 */
export function extractIsobaricTempFromSounding(
  sounding: readonly SoundingLevel[] | null | undefined,
  targetPressureHpa: number,
  maxPressureToleranceHpa = 4
): number | null {
  if (!sounding || sounding.length === 0) return null;
  let best: SoundingLevel | null = null;
  let bestDiff = Infinity;
  for (const lv of sounding) {
    const ext = lv as Partial<ElevationAwareSoundingLevel>;
    if (ext.isSurface || ext.isSubterranean) continue;
    const diff = Math.abs(lv.pressure - targetPressureHpa);
    if (
      diff <= maxPressureToleranceHpa &&
      Number.isFinite(lv.temperature) &&
      diff < bestDiff
    ) {
      bestDiff = diff;
      best = lv;
    }
  }
  return best ? best.temperature : null;
}

/**
 * Yüksek rakımlı platolarda (`cityElevationM >= 1400 m`: Kars `1775 m`, Erzurum `1890 m`,
 * Ovit `2640 m`, Van `1670 m`) yeraltındaki `850 hPa` yerine doğrudan yüzey üstü ilk serbest
 * atmosfer katmanlarını (`800 hPa` / `700 hPa` / `600 hPa`) kullanarak gerçek meteorolojik
 * sütun lapse-rate değerini ($\Gamma = -\Delta T / \Delta z$, `°C/km`) hesaplar.
 *
 * İşaret sözleşmesi (`snow-and-lightning-engine.ts` `lapseRateCPerKm` ile %100 uyumlu):
 * - **Pozitif** (`örn. +6.4 °C/km`): Yükseldikçe normal troposferik soğuma ($T_{\text{alt}} > T_{\text{üst}}$).
 * - **Negatif** (`örn. -2.5 °C/km`): Yüzey üstü sıcaklık terselmesi / soğuk havuz inversiyonu ($T_{\text{alt}} < T_{\text{üst}}$).
 */
export function resolveEffectiveColumnLapseCPerKm(
  soundingAboveGround: readonly SoundingLevel[] | null | undefined,
  surfaceTempC: number,
  cityElevationM: number
): number {
  const DEFAULT_LAPSE_C_PER_KM = 6.2;
  const elevM = Number.isFinite(cityElevationM) ? Math.max(0, cityElevationM) : 0;
  if (!Number.isFinite(surfaceTempC)) {
    return DEFAULT_LAPSE_C_PER_KM;
  }
  if (!soundingAboveGround || soundingAboveGround.length === 0) {
    return DEFAULT_LAPSE_C_PER_KM;
  }

  // Yeraltında veya tam yüzeyde kalan düğümleri dışla; serbest atmosfer düğümlerini irtifaya göre sırala
  const freeAtm = soundingAboveGround
    .filter((lv) => {
      const ext = lv as Partial<ElevationAwareSoundingLevel>;
      if (ext.isSubterranean || ext.isSurface) return false;
      return (
        Number.isFinite(lv.altitudeM) &&
        Number.isFinite(lv.temperature) &&
        lv.altitudeM >= elevM + 45 &&
        lv.pressure >= 400
      );
    })
    .sort((a, b) => a.altitudeM - b.altitudeM);

  if (freeAtm.length === 0) {
    return DEFAULT_LAPSE_C_PER_KM;
  }

  // Yüksek platolarda (>= 1400 m) 850 hPa (~1460 m) yeraltında veya yüzey sınırındadır;
  // ilk serbest atmosfer düğümü (800 hPa ~1950 m veya 700 hPa ~3010 m) ve derin kolon çıpası seçilir.
  const firstUpper = freeAtm[0];
  const dzFirstM = firstUpper.altitudeM - elevM;

  // Derin alt-troposfer çıpası: yerden en az 450 m ve en çok 2600 m yüksekteki ilk izobar
  // (Bursa 100m -> 850/900 hPa, Ankara 890m -> 800 hPa, Kars/Erzurum 1775-1890m -> 700 hPa, Ovit 2640m -> 600 hPa)
  const deepUpper =
    freeAtm.find(
      (lv) => lv.altitudeM - elevM >= 450 && lv.altitudeM - elevM <= 2600
    ) ??
    freeAtm.find((lv) => lv.altitudeM - elevM >= 250) ??
    freeAtm[freeAtm.length - 1];

  const dzDeepM = deepUpper.altitudeM - elevM;
  if (dzDeepM < 45) {
    return DEFAULT_LAPSE_C_PER_KM;
  }

  const deepLapseCPerKm = ((surfaceTempC - deepUpper.temperature) / dzDeepM) * 1000;

  // İlk serbest atmosfer katmanı (ör. Kars 1775m -> 800 hPa @ 1950m, dz=175m; Ovit 2640m -> 700 hPa @ 3010m, dz=370m)
  // derin çıpadan ayrıysa yakın-yüzey ve derin kolon gradyanlarını derinlik ağırlığıyla birleştir.
  if (
    firstUpper.pressure !== deepUpper.pressure &&
    deepUpper.altitudeM - firstUpper.altitudeM >= 250
  ) {
    if (dzFirstM >= 110) {
      const nearLapseCPerKm = clamp(
        ((surfaceTempC - firstUpper.temperature) / dzFirstM) * 1000,
        -6.0,
        9.8
      );
      const nearWeight = clamp(dzFirstM / 550, 0.22, 0.55);
      const blended =
        nearWeight * nearLapseCPerKm + (1 - nearWeight) * deepLapseCPerKm;
      return Number(clamp(blended, -4.5, 9.8).toFixed(2));
    }

    // Çok sığ ilk katman (50..109 m, ör. Erzurum 1890m -> 800 hPa @ 1950m, dz=60m):
    // 60m üzerinden gürültülü türev almak yerine 800->700 hPa serbest atmosfer eğimi ile
    // kalibre yüzey->700 hPa eğimini birleştir.
    const freeLayerDzM = deepUpper.altitudeM - firstUpper.altitudeM;
    const freeLayerLapseCPerKm =
      ((firstUpper.temperature - deepUpper.temperature) / freeLayerDzM) * 1000;
    const blendedShallow = 0.65 * deepLapseCPerKm + 0.35 * freeLayerLapseCPerKm;
    return Number(clamp(blendedShallow, -4.5, 9.8).toFixed(2));
  }

  return Number(clamp(deepLapseCPerKm, -4.5, 9.8).toFixed(2));
}

/**
 * `thermo-cape.ts` (`computeEnvironmentalLapseRateCPerM`) ve `kalman-mos.ts` (`envLapseRateCPerM`)
 * işaret sözleşmesiyle (%100 uyumlu: yükseldikçe soğuma **negatif**, örn. `-0.0065 °C/m`)
 * irtifa-duyarlı çevresel dikey sıcaklık gradyanını ($\partial T / \partial z$) döndürür.
 */
export function resolveEffectiveEnvGradientCPerM(
  soundingAboveGround: readonly SoundingLevel[] | null | undefined,
  surfaceTempC: number,
  cityElevationM: number
): number {
  const lapseCPerKm = resolveEffectiveColumnLapseCPerKm(
    soundingAboveGround,
    surfaceTempC,
    cityElevationM
  );
  return Number(clamp(-lapseCPerKm / 1000, -0.0098, 0.004).toFixed(6));
}

// ============================================================================
// 3. KANONİK KALİBRE DONMA SINIRI (`reconcileCanonicalFreezingLevelM`)
//    & TERMODİNAMİK KAR/DONMA SIRALAMASI (`enforceSnowAndFreezingOrder`)
// ============================================================================

export interface ReconcileCanonicalFreezingLevelInput {
  /** Kalibre edilmiş 2m yüzey sıcaklığı (°C) */
  surfaceTempC: number;
  /** İstasyon / il / ilçe rakımı (m MSL) */
  cityElevationM: number;
  /** Yerüstü sondaj seviyeleri (`buildElevationAwareSounding11p` çıktısı veya `SoundingLevel[]`) */
  soundingAboveGround?: readonly SoundingLevel[] | null;
  /** Ham NWP `freezing_level_height` (m MSL) — sondaj bulunmayan (>168s) saatler için yedek referans */
  rawFreezingLevelM?: number | null;
  /** Geçerli kar sınırı (m MSL, `>= 0`) — verilirse `freezingLevelM >= snowLineM` garantilenir */
  snowLineM?: number | null;
  /** Sütun lapse-rate (°C/km, pozitif = soğuma) */
  lapseRateCPerKm?: number | null;
}

/**
 * Kalibre edilmiş yüzey sıcaklığı, irtifa-duyarlı 11-seviye sondaj profili ve kar sınırı
 * arasında %100 fiziksel tutarlı kanonik donma sınırını (`freezingLevelM`, m MSL) hesaplar:
 *
 * a) Kalibre `surfaceTempC <= 0` ise `freezingLevelM = Math.round(Math.max(0, cityElevationM))`
 *    (`thermo-cape.ts:794` kuralıyla %100 uyumlu; `-4 °C` karda ham NWP `2250 m` kalıntısını önler).
 * b) `surfaceTempC > 0` ise `(cityElevationM, surfaceTempC)` yüzey düğümü ile yerüstü `sounding`
 *    düğümleri boyunca yukarı çıkarken $T(z)$'nin `0 °C`'yi kestiği irtifayı doğrusal enterpolasyonla
 *    bulur (sığ sıcak burun varsa ve üstte tekrar `0 °C` altına iniyorsa en üst erime tepesini alır).
 * c) Geçerli bir `snowLineM` (`>= 0`) verilmişse termodinamik değişmez olarak
 *    `freezingLevelM >= Math.round(snowLineM)` uyumunu garanti eder.
 */
export function reconcileCanonicalFreezingLevelM(
  input: ReconcileCanonicalFreezingLevelInput
): number {
  const elevM = Number.isFinite(input.cityElevationM)
    ? Math.max(0, input.cityElevationM)
    : 0;
  const elevRoundedM = Math.round(elevM);
  const sfcTempC = Number.isFinite(input.surfaceTempC) ? input.surfaceTempC : 0;

  // Kural (a): Kalibre yüzey sıcaklığı <= 0°C ise donma sınırı doğrudan istasyon rakımıdır.
  if (sfcTempC <= 0) {
    return elevRoundedM;
  }

  const effectiveLapseCPerKm = clamp(
    typeof input.lapseRateCPerKm === "number" &&
      Number.isFinite(input.lapseRateCPerKm) &&
      input.lapseRateCPerKm > 0
      ? input.lapseRateCPerKm
      : resolveEffectiveColumnLapseCPerKm(
          input.soundingAboveGround,
          sfcTempC,
          elevM
        ),
    4.0,
    9.5
  );
  const lapsePerM = effectiveLapseCPerKm / 1000;

  // Kural (b): Kalibre yüzey düğümü (cityElevationM, surfaceTempC) + yerüstü sondaj düğümleri boyunca
  // T(z) = 0°C izotermini doğrusal enterpolasyonla bul (üstte sıcak burun tekrar 0°C altına inerse en üst geçiş).
  const nodes: Array<{ zM: number; tempC: number }> = [
    { zM: elevM, tempC: sfcTempC }
  ];

  if (input.soundingAboveGround && input.soundingAboveGround.length > 0) {
    const aboveNodes = input.soundingAboveGround
      .filter((lv) => {
        const ext = lv as Partial<ElevationAwareSoundingLevel>;
        if (ext.isSubterranean || ext.isSurface) return false;
        return (
          Number.isFinite(lv.altitudeM) &&
          Number.isFinite(lv.temperature) &&
          lv.altitudeM > elevM + 5
        );
      })
      .sort((a, b) => a.altitudeM - b.altitudeM);

    for (const lv of aboveNodes) {
      if (lv.altitudeM > nodes[nodes.length - 1].zM + 2) {
        nodes.push({ zM: lv.altitudeM, tempC: lv.temperature });
      }
    }
  }

  let resolvedFrzM: number | null = null;

  if (nodes.length >= 2) {
    for (let i = 0; i < nodes.length - 1; i++) {
      const low = nodes[i];
      const high = nodes[i + 1];
      if (low.tempC >= 0 && high.tempC < 0) {
        const spanT = low.tempC - high.tempC;
        const frac = spanT > 1e-6 ? low.tempC / spanT : 0;
        resolvedFrzM = Math.round(low.zM + frac * (high.zM - low.zM));
      } else if (
        i === nodes.length - 2 &&
        low.tempC > 0 &&
        high.tempC === 0
      ) {
        resolvedFrzM = Math.round(high.zM);
      }
    }

    // Kısmi/sığ sondajda en üst düğüm hâlâ > 0°C ise en üst düğümden hidrostatik olarak 0°C'ye çık
    if (resolvedFrzM === null) {
      const topNode = nodes[nodes.length - 1];
      if (topNode.tempC > 0) {
        resolvedFrzM = Math.round(topNode.zM + topNode.tempC / lapsePerM);
      }
    }
  }

  // Sondaj bulunmayan saatlerde (ör. 168..360s sinoptik uzatma) hidrostatik + ham NWP uzlaştırması
  if (resolvedFrzM === null) {
    const hydrostaticFrzM = elevM + sfcTempC / lapsePerM;
    const minPhysicalFrzM = elevM + sfcTempC / 0.0095;
    const maxPhysicalFrzM = elevM + Math.max(80, sfcTempC / 0.004);

    if (
      typeof input.rawFreezingLevelM === "number" &&
      Number.isFinite(input.rawFreezingLevelM) &&
      input.rawFreezingLevelM > elevM
    ) {
      resolvedFrzM = Math.round(
        clamp(input.rawFreezingLevelM, minPhysicalFrzM, maxPhysicalFrzM)
      );
    } else {
      resolvedFrzM = Math.round(hydrostaticFrzM);
    }
  }

  let canonicalFrzM = Math.max(elevRoundedM, resolvedFrzM);

  // Kural (c): Geçerli bir `snowLineM` (>= 0) verilmişse `freezingLevelM >= snowLineM` değişmezini koru.
  if (
    typeof input.snowLineM === "number" &&
    Number.isFinite(input.snowLineM) &&
    input.snowLineM >= 0
  ) {
    canonicalFrzM = Math.max(canonicalFrzM, Math.round(input.snowLineM));
  }

  return canonicalFrzM;
}

export interface EnforceSnowAndFreezingOrderInput {
  freezingLevelM: number | null | undefined;
  snowLineM: number | null | undefined;
  wetBulbZeroM?: number | null | undefined;
  surfaceTempC?: number | null;
  cityElevationM?: number | null;
  /**
   * Çakışma çözme stratejisi (varsayılan `"auto"`):
   * - `"auto"`: Kalibre `surfaceTempC <= 0` ise `freezingLevelM` istasyon rakımında tutulur ve
   *   `snowLineM = Math.min(snowLineM, freezingLevelM)` uygulanır; `surfaceTempC > 0` (veya belirsiz) ise
   *   `freezingLevelM = Math.max(freezingLevelM, Math.round(snowLineM))` uygulanır.
   * - `"raise_freezing"`: Her zaman `freezingLevelM = Math.max(freezingLevelM, Math.round(snowLineM))`.
   * - `"clamp_snow_line"`: Her zaman `snowLineM = Math.min(Math.round(snowLineM), freezingLevelM)`.
   */
  strategy?: "auto" | "raise_freezing" | "clamp_snow_line";
}

export interface EnforceSnowAndFreezingOrderResult {
  freezingLevelM: number | null;
  snowLineM: number | null;
  wetBulbZeroM: number | null;
  wasAdjusted: boolean;
}

/**
 * Kar sınırı (`snowLineM`), ıslak termometre sıfır seviyesi (`wetBulbZeroM`) ve kuru termometre
 * donma sınırı (`freezingLevelM`) arasındaki termodinamik sıralama değişmezini garanti eder:
 *
 * $$0 \le \text{snowLineM} \le \text{wetBulbZeroM} \le \text{freezingLevelM}$$
 */
export function enforceSnowAndFreezingOrder(
  input: EnforceSnowAndFreezingOrderInput
): EnforceSnowAndFreezingOrderResult {
  const hasFrz =
    typeof input.freezingLevelM === "number" &&
    Number.isFinite(input.freezingLevelM) &&
    input.freezingLevelM >= 0;
  const hasSnow =
    typeof input.snowLineM === "number" &&
    Number.isFinite(input.snowLineM) &&
    input.snowLineM >= 0;
  const hasWb0 =
    typeof input.wetBulbZeroM === "number" &&
    Number.isFinite(input.wetBulbZeroM) &&
    input.wetBulbZeroM >= 0;

  let frzM = hasFrz ? Math.round(input.freezingLevelM!) : null;
  let snowM = hasSnow ? Math.round(input.snowLineM!) : null;
  let wb0M = hasWb0 ? Math.round(input.wetBulbZeroM!) : null;
  let wasAdjusted = false;

  // Yüzey <= 0°C ve cityElevationM verilmişse Kural (a) tabanını da koru
  const isSubFreezingSurface =
    typeof input.surfaceTempC === "number" &&
    Number.isFinite(input.surfaceTempC) &&
    input.surfaceTempC <= 0;

  if (
    isSubFreezingSurface &&
    typeof input.cityElevationM === "number" &&
    Number.isFinite(input.cityElevationM)
  ) {
    const stationM = Math.round(Math.max(0, input.cityElevationM));
    if (frzM === null || frzM !== stationM) {
      frzM = stationM;
      wasAdjusted = true;
    }
  }

  if (frzM !== null && snowM !== null && frzM < snowM) {
    const strategy = input.strategy ?? "auto";
    if (
      strategy === "clamp_snow_line" ||
      (strategy === "auto" && isSubFreezingSurface)
    ) {
      snowM = Math.min(snowM, frzM);
    } else {
      frzM = Math.max(frzM, snowM);
    }
    wasAdjusted = true;
  } else if (frzM === null && snowM !== null) {
    frzM = snowM;
    wasAdjusted = true;
  }

  if (wb0M !== null) {
    let clampedWb0 = wb0M;
    if (frzM !== null && clampedWb0 > frzM) {
      clampedWb0 = frzM;
    }
    if (snowM !== null && clampedWb0 < snowM) {
      clampedWb0 = snowM;
    }
    if (clampedWb0 !== wb0M) {
      wb0M = clampedWb0;
      wasAdjusted = true;
    }
  }

  return {
    freezingLevelM: frzM,
    snowLineM: snowM,
    wetBulbZeroM: wb0M,
    wasAdjusted
  };
}
