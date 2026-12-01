import { computeVirtualHourWindow, type VirtualHourWindow } from "./perf-budgets";
import {
  classifyHourlyPrecipIntensity,
  NONE_PRECIP_INTENSITY,
  type PrecipIntensityInfo
} from "./precip-intensity";
import { formatTempDelta, formatWindSpeed } from "./weather-client";
import {
  isWetActiveSample,
  PRECIP_WETNESS_CONTRACT,
  type DailyPoint,
  type HourlyPoint,
  type PrecipPhase,
  type PrecipType,
  type UnitSystem
} from "./weather-types";

export { computeVirtualHourWindow, type VirtualHourWindow };

export type WeatherGlyphKind =
  | "clear-day"
  | "clear-night"
  | "mainly-clear-day"
  | "mainly-clear-night"
  | "partly-cloudy-day"
  | "partly-cloudy-night"
  | "overcast"
  | "fog"
  | "drizzle"
  | "rain"
  | "heavy-rain"
  | "freezing-rain"
  | "sleet"
  | "snow"
  | "heavy-snow"
  | "thunderstorm"
  | "hail-storm";

export interface ResolveGlyphInput {
  code: number;
  isNight?: boolean;
  precipPhase?: PrecipPhase;
  intensityMm?: number;
  windSpeedKmh?: number;
}

function normalizeZeroNum(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function boundSubThresholdSnowCm(
  precipMm: number,
  rawAirSnowCm: number,
  snowSlr?: number
): number {
  if (precipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM) {
    return rawAirSnowCm;
  }
  if (precipMm <= 0) return 0;
  const slr =
    snowSlr !== undefined && Number.isFinite(snowSlr) && snowSlr > 0
      ? snowSlr
      : 12;
  return Math.min(rawAirSnowCm, precipMm * (slr / 10) * 1.25);
}

/**
 * WMO hava kodu, gece/gündüz durumu, hidrometeor fazı ve yağış şiddetinden
 * 17 ayrık fiziksel ikon durumundan birini deterministik olarak çözümler.
 */
export function resolveWeatherGlyphKind({
  code,
  isNight = false,
  precipPhase,
  intensityMm = 0
}: ResolveGlyphInput): WeatherGlyphKind {
  if (precipPhase === "hail" || code === 96 || code === 99) {
    return "hail-storm";
  }
  if (code >= 95) {
    return "thunderstorm";
  }
  if (
    precipPhase === "freezing_rain" ||
    code === 56 ||
    code === 57 ||
    code === 66 ||
    code === 67
  ) {
    return "freezing-rain";
  }
  if (precipPhase === "sleet") {
    return "sleet";
  }
  const isSnowCode = (code >= 71 && code <= 77) || code === 85 || code === 86;
  if (precipPhase === "snow" || isSnowCode) {
    if (code === 75 || code === 86 || intensityMm >= 2.2) {
      return "heavy-snow";
    }
    return "snow";
  }

  const isRainCode = (code >= 51 && code <= 65) || (code >= 80 && code <= 82);
  if (precipPhase === "rain" || isRainCode) {
    if (code === 65 || code === 82 || intensityMm >= 3.5) {
      return "heavy-rain";
    }
    if ((code >= 51 && code <= 55) || (intensityMm > 0 && intensityMm < 0.45 && code < 61)) {
      return "drizzle";
    }
    return "rain";
  }

  if (code === 45 || code === 48) {
    return "fog";
  }
  if (code === 3) {
    return "overcast";
  }
  if (code === 2) {
    return isNight ? "partly-cloudy-night" : "partly-cloudy-day";
  }
  if (code === 1) {
    return isNight ? "mainly-clear-night" : "mainly-clear-day";
  }
  return isNight ? "clear-night" : "clear-day";
}

export interface HourlyRainSnowSweSplit {
  liquidRainMm: number;
  snowSweMm: number;
}

/**
 * `TimeScrubber`, `HourlyForecastStrip` ve `ActiveTemporalView` için ortak SLR-tabanlı
 * (`snowSweMm = (airSnowCm * 10) / slr`) sıvı yağmur ve kar su eşdeğeri ayrıştırıcısı.
 */
export function splitHourlyRainAndSnowSwe(params: {
  precipitationMm: number;
  airSnowCm?: number;
  snowSlr?: number;
  precipPhase?: PrecipPhase;
  isWetActive: boolean;
}): HourlyRainSnowSweSplit {
  if (!params.isWetActive) {
    return { liquidRainMm: 0, snowSweMm: 0 };
  }
  const precip = Math.max(0, Number(params.precipitationMm) || 0);
  const airSnow = Math.max(0, Number(params.airSnowCm ?? 0) || 0);
  const slr =
    params.snowSlr !== undefined && Number.isFinite(params.snowSlr) && params.snowSlr > 0
      ? params.snowSlr
      : 10;
  const rawSnowSwe = airSnow > 0 ? (airSnow * 10) / slr : 0;
  const snowSweMm = normalizeZeroNum(Number(rawSnowSwe.toFixed(2)));
  const liquidRainMm =
    params.precipPhase === "snow" && airSnow > 0
      ? 0
      : normalizeZeroNum(Number(Math.max(0, precip - rawSnowSwe).toFixed(2)));
  return { liquidRainMm, snowSweMm };
}

export interface HourlyDisplaySemantics {
  /** Gerçek ölçülebilir yağış düşüyor mu (`>= 0.05 mm` veya `>= 0.08 cm` havada kar, `mm > 0`) */
  isWetActive: boolean;
  /** Miktar `0.0 mm` iken kayda değer yağış olasılığı (`>= GHOST_POP_MIN_PCT`) var mı (kesikli hayalet bar) */
  isProbabilisticGhost: boolean;
  /** İkonda kullanılacak dürüst faz (`0.0 mm` iken yanıltıcı yağış damlası/kar tanesi çizmez) */
  iconPhase: PrecipPhase;
  /** Olasılık barının faz rengi için potansiyel faz (`sleet`, `snow`, `rain` vb.) */
  potentialPhase: PrecipPhase;
  /** İkonda kullanılacak dürüst WMO kodu */
  effectiveCode: number;
  /** Kullanıcıya gösterilecek tutarlı Türkçe durum metni */
  statusLabelTr: string;
  /** Kanonik SLR-tabanlı sıvı yağmur bileşeni (mm) */
  liquidRainMm: number;
  /** Kanonik SLR-tabanlı kar su eşdeğeri SWE bileşeni (mm) */
  snowSweMm: number;
  /** Saatlik yağış tipi ve şiddeti sınıflandırması (`!isWetActive` iken `tier: "none"`) */
  precipIntensity: PrecipIntensityInfo;
}

/**
 * `0.0 mm` yağışlı saatlerde `"Karla Karışık Yağmur · 0.0 mm"` gibi çelişkili durum/ikon üretimini önler;
 * gerçek aktif yağış ile kuru olasılık izini (ghost bar) `PRECIP_WETNESS_CONTRACT` üzerinden ayırır
 * ve `ActiveTemporalView.telemetry` ile %100 aynı kuru-gökyüzü kod/etiket eşlemesini kullanır.
 */
export function resolveHourlyDisplaySemantics(
  hour: Pick<
    HourlyPoint,
    | "precipitation"
    | "precipProbability"
    | "precipPhase"
    | "precipType"
    | "airSnowCm"
    | "cloudCover"
    | "weatherCode"
    | "condition"
    | "wetBulbC"
    | "temperature"
    | "lightningProbPct"
    | "isThundersnow"
  > &
    Partial<Pick<HourlyPoint, "snowSlr" | "cape" | "blowingSnowRisk">>
): HourlyDisplaySemantics {
  const mm = Math.max(0, hour.precipitation ?? 0);
  const airSnow = boundSubThresholdSnowCm(
    mm,
    Math.max(0, hour.airSnowCm ?? 0),
    hour.snowSlr
  );
  const pop = Math.max(0, Math.min(100, Math.round(hour.precipProbability ?? 0)));
  const tw = hour.wetBulbC ?? hour.temperature;

  // Potansiyel termodinamik faz (yağış düşerse hangi fazda düşeceği)
  const potentialPhase: PrecipPhase =
    hour.precipPhase && hour.precipPhase !== "none"
      ? hour.precipPhase
      : hour.precipType === "snow"
        ? "snow"
        : hour.precipType === "rain"
          ? "rain"
          : tw <= 0.2
            ? "snow"
            : tw <= 1.6
              ? "sleet"
              : "rain";

  const isBoneDry =
    mm < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && pop < 15;
  const isWetActive = !isBoneDry && isWetActiveSample(mm, airSnow);

  if (isWetActive) {
    const sweSplit = splitHourlyRainAndSnowSwe({
      precipitationMm: mm,
      airSnowCm: airSnow,
      snowSlr: hour.snowSlr,
      precipPhase: potentialPhase,
      isWetActive: true
    });

    let effectiveWetCode = hour.weatherCode;
    if (hour.isThundersnow) {
      effectiveWetCode = Math.max(effectiveWetCode, 95);
    } else if (effectiveWetCode >= 0 && effectiveWetCode <= 3) {
      if (potentialPhase === "snow") {
        effectiveWetCode = airSnow >= 2.0 || mm >= 2.2 ? 75 : 71;
      } else if (potentialPhase === "sleet") {
        effectiveWetCode = 68;
      } else if (potentialPhase === "freezing_rain") {
        effectiveWetCode = mm >= 1.5 ? 67 : 66;
      } else if (potentialPhase === "hail") {
        effectiveWetCode = mm >= 15 ? 99 : 96;
      } else {
        effectiveWetCode = mm >= 7.5 ? 65 : mm < 0.4 ? 51 : 61;
      }
    }

    const precipIntensity = classifyHourlyPrecipIntensity({
      precipMm: Math.max(0.05, mm),
      snowCm: airSnow,
      precipPhase: potentialPhase,
      weatherCode: effectiveWetCode,
      capeJkg: hour.cape ?? undefined,
      lightningProbPct: hour.lightningProbPct,
      isThundersnow: hour.isThundersnow,
      blowingSnowRisk: hour.blowingSnowRisk,
      isWet: true
    });
    const statusLabelTr = precipIntensity.fullLabelTr || hour.condition;

    return {
      isWetActive: true,
      isProbabilisticGhost: false,
      iconPhase: potentialPhase,
      potentialPhase,
      effectiveCode: effectiveWetCode,
      statusLabelTr,
      liquidRainMm: sweSplit.liquidRainMm,
      snowSweMm: sweSplit.snowSweMm,
      precipIntensity
    };
  }

  // Miktar aktif eşiğin altında: ActiveTemporalView.sanitizeDryWeatherSky ile özdeş gökyüzü kodu ve metni!
  const skyCode =
    hour.weatherCode === 45 || hour.weatherCode === 48
      ? hour.weatherCode
      : (hour.lightningProbPct ?? 0) >= 48 && hour.weatherCode >= 95
        ? 95
        : hour.weatherCode >= 0 && hour.weatherCode <= 3
          ? hour.weatherCode
          : hour.cloudCover >= 78
            ? 3
            : hour.cloudCover >= 38
              ? 2
              : hour.cloudCover >= 15
                ? 1
                : 0;

  const skyBaseTr =
    skyCode === 45 || skyCode === 48
      ? "Sisli"
      : skyCode === 95
        ? "Konvektif Kararsızlık"
        : skyCode === 3
          ? "Çok Bulutlu"
          : skyCode === 2
            ? "Parçalı Bulutlu"
            : skyCode === 1
              ? "Az Bulutlu"
              : "Açık";

  if (pop >= PRECIP_WETNESS_CONTRACT.GHOST_POP_MIN_PCT) {
    const potentialTr =
      potentialPhase === "snow"
        ? "Kar İhtimali"
        : potentialPhase === "sleet"
          ? "Sulu Kar İhtimali"
          : potentialPhase === "freezing_rain"
            ? "Donan Yağmur İhtimali"
            : "Yağış İhtimali";

    return {
      isWetActive: false,
      isProbabilisticGhost: true,
      iconPhase: "none",
      potentialPhase,
      effectiveCode: skyCode,
      statusLabelTr: `${skyBaseTr} · ${potentialTr} (%${pop})`,
      liquidRainMm: 0,
      snowSweMm: 0,
      precipIntensity: { ...NONE_PRECIP_INTENSITY }
    };
  }

  return {
    isWetActive: false,
    isProbabilisticGhost: false,
    iconPhase: "none",
    potentialPhase: "none",
    effectiveCode: skyCode,
    statusLabelTr: skyBaseTr,
    liquidRainMm: 0,
    snowSweMm: 0,
    precipIntensity: { ...NONE_PRECIP_INTENSITY }
  };
}

/**
 * Yan yana dizilen saatlik ikonların robotik eşzamanlı hareketini kırmak için
 * asal çarpanlı deterministik negatif animasyon gecikmesi üretir.
 */
export function computeIconPhaseDelaySec(seed: number): string {
  const safe = Math.abs(Math.trunc(seed));
  const offset = ((safe * 1.37) % 4.1).toFixed(2);
  return `-${offset}s`;
}

export interface Point2D {
  x: number;
  y: number;
}

function fmtCoord(v: number): string {
  const clean = normalizeZeroNum(v);
  const str = clean.toFixed(1);
  return str === "-0.0" ? "0.0" : str;
}

/**
 * Monoton-sınırlı (Fritsch-Carlson / konveks zarf garantili) Catmull-Rom -> Kübik Bezier SVG eğrisi:
 * - Tüm saat düğümlerinden tam geçer ve keskin cephe düşüşlerinde sıfır aşım (0 overshoot) yapar.
 * - `firstSegmentSpanHours` (`0.05..1`) verildiğinde `"Şimdi"` alt-saatlik ofsetine göre `i === 1` düğümünün
 *   teğet eğimini gerçek zaman aralığıyla (`2 / (1 + dt0)`) ağırlıklandırır.
 */
export function buildSmoothCurvePath(
  points: ReadonlyArray<Point2D>,
  tension = 0.22,
  firstSegmentSpanHours = 1
): string {
  if (points.length === 0) return "";
  if (points.length === 1) {
    return `M${fmtCoord(points[0].x)},${fmtCoord(points[0].y)}`;
  }
  if (points.length === 2) {
    return `M${fmtCoord(points[0].x)},${fmtCoord(points[0].y)} L${fmtCoord(points[1].x)},${fmtCoord(points[1].y)}`;
  }

  const dt0 = Number.isFinite(firstSegmentSpanHours)
    ? Math.max(0.05, Math.min(1, firstSegmentSpanHours))
    : 1;
  // i === 1 düğümünde toplam zaman açıklığı (dt0 + 1) = (2 - f_sub) saat olduğundan teğet ölçeği:
  const node1SlopeScale = 2 / (1 + dt0);

  let d = `M${fmtCoord(points[0].x)},${fmtCoord(points[0].y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const minSegY = Math.min(p1.y, p2.y);
    const maxSegY = Math.max(p1.y, p2.y);
    const minSegX = Math.min(p1.x, p2.x);
    const maxSegX = Math.max(p1.x, p2.x);

    const cp1SlopeWeight = i === 1 ? node1SlopeScale : 1;
    const cp2SlopeWeight = i === 0 ? node1SlopeScale * dt0 : 1;

    const rawCp1x = p1.x + (p2.x - p0.x) * tension;
    const cp1x = Math.max(minSegX, Math.min(maxSegX, rawCp1x));
    const rawCp1y = p1.y + (p2.y - p0.y) * tension * cp1SlopeWeight;
    const cp1y = Math.max(minSegY, Math.min(maxSegY, rawCp1y));

    const rawCp2x = p2.x - (p3.x - p1.x) * tension;
    const cp2x = Math.max(minSegX, Math.min(maxSegX, rawCp2x));
    const rawCp2y = p2.y - (p3.y - p1.y) * tension * cp2SlopeWeight;
    const cp2y = Math.max(minSegY, Math.min(maxSegY, rawCp2y));

    d += ` C${fmtCoord(cp1x)},${fmtCoord(cp1y)} ${fmtCoord(cp2x)},${fmtCoord(cp2y)} ${fmtCoord(p2.x)},${fmtCoord(p2.y)}`;
  }
  return d;
}

export interface BandNode2D {
  x: number;
  yHigh: number;
  yLow: number;
}

/**
 * 212-üye P10–P90 belirsizlik zarfı için pürüzsüz kapalı SVG alan yolu üretir.
 */
export function buildConfidenceBandPath(
  nodes: ReadonlyArray<BandNode2D>,
  tension = 0.22,
  firstSegmentSpanHours = 1
): string {
  if (nodes.length < 2) return "";
  const upper: Point2D[] = nodes.map((n) => ({ x: n.x, y: n.yHigh }));
  const lowerReversed: Point2D[] = [...nodes]
    .reverse()
    .map((n) => ({ x: n.x, y: n.yLow }));

  const topPath = buildSmoothCurvePath(upper, tension, firstSegmentSpanHours);
  const botCurve = buildSmoothCurvePath(lowerReversed, tension);
  const botContinuation = botCurve.replace(/^M/, "L");
  return `${topPath} ${botContinuation} Z`;
}

export type DayMicroPhaseSlot =
  | "none"
  | "prob"
  | "rain"
  | "sleet"
  | "snow"
  | "freezing_rain"
  | "storm";

export interface HourlyDayGroup {
  date: string;
  dayName: string;
  shortDate: string;
  startIndex: number;
  endIndex: number;
  hourCount: number;
  tempMin: number;
  tempMax: number;
  maxPopPct: number;
  precipSumMm: number;
  snowAirSumCm: number;
  snowGroundSumCm: number;
  maxLightningProbPct: number;
  dominantCode: number;
  dominantPhase: PrecipPhase;
  microSlots: DayMicroPhaseSlot[];
}

const MONTHS_SHORT_TR = [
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
];

export function formatShortDateTr(ymd: string): string {
  const parts = ymd.split("-");
  if (parts.length < 3) return ymd;
  const monthIdx = Number(parts[1]) - 1;
  const dayNum = Number(parts[2]);
  if (!Number.isFinite(dayNum) || monthIdx < 0 || monthIdx > 11) return ymd;
  return `${dayNum} ${MONTHS_SHORT_TR[monthIdx]}`;
}

function classifyMicroSlot(h: HourlyPoint): DayMicroPhaseSlot {
  const sem = resolveHourlyDisplaySemantics(h);
  if ((h.lightningProbPct ?? 0) >= 35 || sem.effectiveCode >= 95) return "storm";
  if (!sem.isWetActive) {
    return sem.isProbabilisticGhost ? "prob" : "none";
  }
  if (sem.iconPhase === "freezing_rain") return "freezing_rain";
  if (sem.iconPhase === "snow") return "snow";
  if (sem.iconPhase === "sleet") return "sleet";
  return "rain";
}

/**
 * 168–240 saatlik diziyi günlük hızlı atlama gruplarına ve 24-dilimli mikro-faz imzasına ayırır.
 */
export function buildHourlyDayGroups(
  hourly: ReadonlyArray<HourlyPoint>,
  daily: ReadonlyArray<DailyPoint> = []
): HourlyDayGroup[] {
  if (hourly.length === 0) return [];
  const dailyByDate = new Map<string, DailyPoint>();
  for (const d of daily) dailyByDate.set(d.date, d);

  const groups: HourlyDayGroup[] = [];
  for (let i = 0; i < hourly.length; i++) {
    const h = hourly[i];
    const sem = resolveHourlyDisplaySemantics(h);
    const date = h.time.slice(0, 10);
    const prev = groups[groups.length - 1];
    const slot = classifyMicroSlot(h);
    const effectivePrecip = sem.isWetActive ? Math.max(0, h.precipitation) : 0;
    const effectiveAirSnow = sem.isWetActive
      ? boundSubThresholdSnowCm(
          Math.max(0, h.precipitation),
          Math.max(0, h.airSnowCm ?? 0),
          h.snowSlr
        )
      : 0;
    const effectiveGroundSnow = sem.isWetActive ? Math.max(0, h.groundSnowCm ?? 0) : 0;
    const effectivePhase: PrecipPhase = sem.isWetActive ? sem.iconPhase : "none";
    const effectiveCode = sem.effectiveCode;

    if (!prev || prev.date !== date) {
      const matchedDaily = dailyByDate.get(date);
      groups.push({
        date,
        dayName: matchedDaily?.dayName ?? h.dayLabel,
        shortDate: formatShortDateTr(date),
        startIndex: i,
        endIndex: i,
        hourCount: 1,
        tempMin: h.temperature,
        tempMax: h.temperature,
        maxPopPct: h.precipProbability,
        precipSumMm: effectivePrecip,
        snowAirSumCm: effectiveAirSnow,
        snowGroundSumCm: effectiveGroundSnow,
        maxLightningProbPct: h.lightningProbPct ?? 0,
        dominantCode: effectiveCode,
        dominantPhase: effectivePhase,
        microSlots: [slot]
      });
    } else {
      prev.endIndex = i;
      prev.hourCount++;
      prev.microSlots.push(slot);
      if (h.temperature < prev.tempMin) prev.tempMin = h.temperature;
      if (h.temperature > prev.tempMax) prev.tempMax = h.temperature;
      if (h.precipProbability > prev.maxPopPct) prev.maxPopPct = h.precipProbability;
      prev.precipSumMm += effectivePrecip;
      prev.snowAirSumCm += effectiveAirSnow;
      prev.snowGroundSumCm += effectiveGroundSnow;
      if ((h.lightningProbPct ?? 0) > prev.maxLightningProbPct) {
        prev.maxLightningProbPct = h.lightningProbPct ?? 0;
      }
      if (effectiveCode > prev.dominantCode) {
        prev.dominantCode = effectiveCode;
      }
      if (effectivePhase === "hail") prev.dominantPhase = "hail";
      else if (effectivePhase === "freezing_rain" && prev.dominantPhase !== "hail")
        prev.dominantPhase = "freezing_rain";
      else if (
        effectivePhase === "snow" &&
        prev.dominantPhase !== "hail" &&
        prev.dominantPhase !== "freezing_rain"
      )
        prev.dominantPhase = "snow";
      else if (effectivePhase === "sleet" && prev.dominantPhase === "none")
        prev.dominantPhase = "sleet";
      else if (effectivePhase === "rain" && prev.dominantPhase === "none")
        prev.dominantPhase = "rain";
    }
  }

  for (const g of groups) {
    g.precipSumMm = normalizeZeroNum(Number(g.precipSumMm.toFixed(1)));
    g.snowAirSumCm = normalizeZeroNum(Number(g.snowAirSumCm.toFixed(1)));
    g.snowGroundSumCm = normalizeZeroNum(Number(g.snowGroundSumCm.toFixed(1)));

    const d = dailyByDate.get(g.date);
    if (d) {
      g.tempMin = d.tempMin;
      g.tempMax = d.tempMax;
      g.dominantCode = d.weatherCode;
      if (d.precipPhase) g.dominantPhase = d.precipPhase;
      g.precipSumMm = normalizeZeroNum(
        Number(Math.max(g.precipSumMm, d.precipSum).toFixed(1))
      );
      g.maxPopPct = Math.max(g.maxPopPct, d.precipProbabilityMax);
      if (d.airSnowSumCm !== undefined) g.snowAirSumCm = d.airSnowSumCm;
      if (d.groundSnowSumCm !== undefined) g.snowGroundSumCm = d.groundSnowSumCm;
      if (d.lightningProbMaxPct !== undefined) {
        g.maxLightningProbPct = Math.max(g.maxLightningProbPct, d.lightningProbMaxPct);
      }
    }
  }

  return groups;
}

export interface SolarTimelineMarker {
  id: string;
  kind: "sunrise" | "sunset";
  timeLabel: string;
  fractionalIndex: number;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const baseMs = Date.parse(`${ymd.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(baseMs)) return ymd.slice(0, 10);
  return new Date(baseMs + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function normalizeSolarIso(raw: string, fallbackYmd: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length >= 16 && trimmed.includes("T")) {
    return trimmed.slice(0, 16);
  }
  if (/^\d{2}:\d{2}$/.test(trimmed) && fallbackYmd.length >= 10) {
    return `${fallbackYmd.slice(0, 10)}T${trimmed}`;
  }
  return null;
}

/**
 * Günlük sunrise/sunset ISO dizgelerini saatlik eksende kesirli sütun konumlarına eşler.
 * Gece yarısını aşan yüksek enlem günbatımlarında (`ssHour < srHour`) doğru ertesi gün sütununa yerleştirir.
 */
export function buildSolarMarkers(
  hourly: ReadonlyArray<HourlyPoint>,
  daily: ReadonlyArray<DailyPoint>
): SolarTimelineMarker[] {
  if (hourly.length < 2 || daily.length === 0) return [];

  const hourPrefixToIndex = new Map<string, number>();
  hourly.forEach((h, idx) => {
    const prefix = h.time.slice(0, 13);
    if (!hourPrefixToIndex.has(prefix)) {
      hourPrefixToIndex.set(prefix, idx);
    }
  });

  const markers: SolarTimelineMarker[] = [];
  const seenIds = new Set<string>();

  for (const d of daily) {
    const srIso = normalizeSolarIso(d.sunrise, d.date);
    let ssIso = normalizeSolarIso(d.sunset, d.date);

    if (srIso && ssIso) {
      const srYmd = srIso.slice(0, 10);
      const ssYmd = ssIso.slice(0, 10);
      const srHour = Number(srIso.slice(11, 13));
      const srMin = Number(srIso.slice(14, 16));
      const ssHour = Number(ssIso.slice(11, 13));
      const ssMin = Number(ssIso.slice(14, 16));
      const srTotalMin = srHour * 60 + srMin;
      const ssTotalMin = ssHour * 60 + ssMin;

      // Kutup gündüzü/gecesinde özdeş saat damgası sahte işaretçi üretmesin
      if (srYmd === ssYmd && srTotalMin === ssTotalMin) {
        continue;
      }

      // Gece yarısı sonrası günbatımı aynı takvim günüyle yazılmışsa ertesi güne kaydır
      if (ssYmd === srYmd && (ssHour < srHour || ssTotalMin < srTotalMin)) {
        const nextYmd = addDaysYmd(ssYmd, 1);
        ssIso = `${nextYmd}${ssIso.slice(10, 16)}`;
      }
    }

    const pairs: Array<{ kind: "sunrise" | "sunset"; iso: string | null }> = [
      { kind: "sunrise", iso: srIso },
      { kind: "sunset", iso: ssIso }
    ];

    for (const { kind, iso } of pairs) {
      if (!iso || iso.length < 16) continue;
      const hourPrefix = iso.slice(0, 13);
      const baseIdx = hourPrefixToIndex.get(hourPrefix);
      if (baseIdx === undefined) continue;
      const mins = Number(iso.slice(14, 16));
      const frac = Number.isFinite(mins) ? Math.max(0, Math.min(0.98, mins / 60)) : 0;
      const fractionalIndex = Math.min(hourly.length - 1, baseIdx + frac);
      const id = `${kind}-${iso.slice(0, 16)}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      markers.push({
        id,
        kind,
        timeLabel: iso.slice(11, 16),
        fractionalIndex
      });
    }
  }
  return markers.sort((a, b) => a.fractionalIndex - b.fractionalIndex);
}

/**
 * Gün içi gerçek yerel maksimum ve minimum saat indekslerini (gürültüsüz, >=1.2°C belirginlikli) bulur.
 */
export function detectDiurnalExtrema(
  hourly: ReadonlyArray<HourlyPoint>
): Map<number, "max" | "min"> {
  const result = new Map<number, "max" | "min">();
  if (hourly.length < 7) return result;

  const radius = 4;
  for (let i = 2; i < hourly.length - 2; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(hourly.length - 1, i + radius);
    const cur = hourly[i].temperature;

    let isMax = true;
    let isMin = true;
    let windowMin = cur;
    let windowMax = cur;

    for (let j = lo; j <= hi; j++) {
      if (j === i) continue;
      const v = hourly[j].temperature;
      if (v < windowMin) windowMin = v;
      if (v > windowMax) windowMax = v;
      if (v > cur || (v === cur && j < i)) isMax = false;
      if (v < cur || (v === cur && j < i)) isMin = false;
    }

    if (isMax && cur - windowMin >= 1.2) {
      result.set(i, "max");
    } else if (isMin && windowMax - cur >= 1.2) {
      result.set(i, "min");
    }
  }
  return result;
}

export type SynopticEventKind =
  | "rain_to_snow"
  | "cold_front"
  | "freeze_cross"
  | "peak_storm"
  | "peak_gust";

export interface SynopticTimelineEvent {
  id: string;
  hourIndex: number;
  kind: SynopticEventKind;
  labelTr: string;
  badgeClass: string;
  lineStroke: string;
  priority: number;
}

function angularDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Saatlik seride önemli sinoptik kırılma anlarını (Yağmur->Kar geçişi / Kar başlangıcı, Soğuk Cephe,
 * 0°C/32°F Don/Buzlanma eşiği, Oraj zirvesi, Fırtına hamlesi) çakışmasız (en az 5 saat aralıklı) bulur.
 * `PRECIP_WETNESS_CONTRACT` uyarınca `< 0.05 mm` kuru saatlerde asla sahte kar veya kış orajı rozeti üretmez.
 */
export function detectSynopticEvents(
  hourly: ReadonlyArray<HourlyPoint>,
  unit: UnitSystem = "metric"
): SynopticTimelineEvent[] {
  if (hourly.length < 4) return [];

  const candidates: SynopticTimelineEvent[] = [];

  for (let i = 1; i < hourly.length; i++) {
    const prev = hourly[i - 1];
    const cur = hourly[i];
    const prevSem = resolveHourlyDisplaySemantics(prev);
    const curSem = resolveHourlyDisplaySemantics(cur);
    const hasMeasurablePrecip =
      curSem.isWetActive &&
      (cur.precipitation ?? 0) >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM;

    // 1. Yağmurdan Kara / Sulu Kara Aktif Geçiş veya Kuru Havadan Aktif Kar Başlangıcı
    // PRECIP_WETNESS_CONTRACT kilidi: < 0.05 mm kuru saatlerde asla kar rozeti üretilmez!
    if (
      hasMeasurablePrecip &&
      (curSem.iconPhase === "snow" ||
        (curSem.iconPhase === "sleet" && (cur.airSnowCm ?? 0) >= 0.2)) &&
      (!prevSem.isWetActive ||
        (prev.precipitation ?? 0) < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM ||
        prevSem.iconPhase === "rain")
    ) {
      const wasWetRain =
        prevSem.isWetActive &&
        (prev.precipitation ?? 0) >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM &&
        prevSem.iconPhase === "rain";
      const snowLabelTr =
        curSem.iconPhase === "snow"
          ? wasWetRain
            ? "❄ Kara Dönüş"
            : "❄ Kar Başlangıcı"
          : "❄ KKY Geçiş";
      candidates.push({
        id: `snow-turn-${cur.time}`,
        hourIndex: i,
        kind: "rain_to_snow",
        labelTr: snowLabelTr,
        badgeClass: "border-sky-300/50 bg-[#081526]/95 text-sky-100",
        lineStroke: "#7dd3fc",
        priority: 100
      });
      continue;
    }

    // 2. Keskin Soğuk Cephe Girişi (3 saatte >= 2.8°C düşüş + rüzgar dönüşü veya hamle)
    if (i >= 3) {
      const prev3 = hourly[i - 3];
      const dT3h = cur.temperature - prev3.temperature;
      const windShift = angularDiffDeg(cur.windDirection, prev3.windDirection);
      if (dT3h <= -2.8 && (windShift >= 35 || cur.windGusts >= 32)) {
        candidates.push({
          id: `front-${cur.time}`,
          hourIndex: i,
          kind: "cold_front",
          labelTr: `▼ Cephe (${formatTempDelta(dT3h, unit, { decimals: 1, signed: true, showUnit: true })})`,
          badgeClass: "border-cyan-400/45 bg-[#081424]/95 text-cyan-200",
          lineStroke: "#38bdf8",
          priority: 88
        });
        continue;
      }
    }

    // 3. 0°C / 32°F Donma / Gizli Buzlanma Geçişi (yalnızca donma eşiğinde veya soğuk zeminde)
    const isFreezeCross = prev.temperature > 0.2 && cur.temperature <= 0.0;
    const isValidBlackIce =
      prev.icingRisk !== "black_ice" &&
      cur.icingRisk === "black_ice" &&
      cur.temperature <= 2.0;

    if (isFreezeCross || isValidBlackIce) {
      const freezeLabel = isValidBlackIce
        ? "⚠ Gizli Buz"
        : unit === "imperial"
          ? "32°F Don"
          : "0°C Don";
      candidates.push({
        id: `freeze-${cur.time}`,
        hourIndex: i,
        kind: "freeze_cross",
        labelTr: freezeLabel,
        badgeClass: isValidBlackIce
          ? "border-rose-400/50 bg-[#1f0b14]/95 text-rose-200"
          : "border-indigo-300/40 bg-[#0b1326]/95 text-indigo-200",
        lineStroke: isValidBlackIce ? "#fb7185" : "#a5b4fc",
        priority: 82
      });
    }

    // 4. Konvektif Oraj / Şimşek Zirvesi (>= %45 ve +-5 saat içinde yerel zirve)
    // Sıfır-altı veya yüksek rakımlı kuru (< 0.05 mm) saatlerde sahte Oraj / Kış Orajı üretilmez!
    const ltProb = cur.lightningProbPct ?? 0;
    const canTriggerConvectiveBadge =
      ltProb >= 45 &&
      (hasMeasurablePrecip ||
        (cur.temperature > 2.0 &&
          !cur.isThundersnow &&
          (ltProb >= 55 || (cur.lightningFlashesPerMin ?? 0) >= 0.25)));

    if (canTriggerConvectiveBadge) {
      let isLocalPeak = true;
      for (let j = Math.max(0, i - 5); j <= Math.min(hourly.length - 1, i + 5); j++) {
        if (j !== i && (hourly[j].lightningProbPct ?? 0) > ltProb) {
          isLocalPeak = false;
          break;
        }
      }
      if (isLocalPeak) {
        const isActiveThundersnow = Boolean(cur.isThundersnow) && hasMeasurablePrecip;
        candidates.push({
          id: `storm-${cur.time}`,
          hourIndex: i,
          kind: "peak_storm",
          labelTr: isActiveThundersnow ? "⚡ Kış Orajı" : `⚡ Oraj %${ltProb}`,
          badgeClass: "border-amber-400/50 bg-[#1c1306]/95 text-amber-200",
          lineStroke: "#fbbf24",
          priority: 85
        });
      }
    }

    // 5. Kuvvetli Fırtına Hamlesi Zirvesi (>= 50 km/s ve +-6 saat yerel zirve)
    if (cur.windGusts >= 50) {
      let isGustPeak = true;
      for (let j = Math.max(0, i - 6); j <= Math.min(hourly.length - 1, i + 6); j++) {
        if (j !== i && hourly[j].windGusts > cur.windGusts) {
          isGustPeak = false;
          break;
        }
      }
      if (isGustPeak) {
        candidates.push({
          id: `gust-${cur.time}`,
          hourIndex: i,
          kind: "peak_gust",
          labelTr: `⚑ ${formatWindSpeed(cur.windGusts, unit)}`,
          badgeClass: "border-orange-400/45 bg-[#1c1008]/95 text-orange-200",
          lineStroke: "#fb923c",
          priority: 72
        });
      }
    }
  }

  // En az 5 sütun (~340px) mesafe garantisiyle en yüksek öncelikli olayları seç (sıfır çakışma!)
  candidates.sort((a, b) => b.priority - a.priority || a.hourIndex - b.hourIndex);
  const selected: SynopticTimelineEvent[] = [];
  for (const cand of candidates) {
    if (selected.every((s) => Math.abs(s.hourIndex - cand.hourIndex) >= 5)) {
      selected.push(cand);
    }
  }
  return selected.sort((a, b) => a.hourIndex - b.hourIndex);
}

export interface AdaptiveScaleAxisTick {
  value: number;
  y: number;
  label: string;
  isZero?: boolean;
}

export interface AdaptiveMeteogramScaleResult {
  minVal: number;
  maxVal: number;
  span: number;
  yOf: (v: number) => number;
  ticks: AdaptiveScaleAxisTick[];
}

/**
 * Görünür 24-36 saatlik pencereyi (%82 ağırlık) ile tüm seri bağlamını (%18 ağırlık) birleştirerek
 * 3°..6° gibi dar aralıklarda eğrinin dümdüz çizgiye ezilmesini engeller ve Y-ekseni kılavuzlarını üretir.
 */
export function computeAdaptiveMeteogramScale(params: {
  allValues: ReadonlyArray<number>;
  visibleStartIdx: number;
  visibleEndIdx: number;
  curveTopY: number;
  curveBotY: number;
  minSpan?: number;
  clampZeroFloor?: boolean;
  unitSuffix?: string;
  zeroThreshold?: number | null;
}): AdaptiveMeteogramScaleResult {
  const {
    allValues,
    visibleStartIdx,
    visibleEndIdx,
    curveTopY,
    curveBotY,
    minSpan = 7.5,
    clampZeroFloor = false,
    unitSuffix = "°",
    zeroThreshold = 0
  } = params;

  const heightPx = Math.max(24, curveBotY - curveTopY);
  if (allValues.length === 0) {
    return {
      minVal: 0,
      maxVal: 10,
      span: 10,
      yOf: () => (curveTopY + curveBotY) / 2,
      ticks: []
    };
  }

  const globMin = Math.min(...allValues);
  const globMax = Math.max(...allValues);

  const winLo = Math.max(0, visibleStartIdx - 4);
  const winHi = Math.min(allValues.length - 1, visibleEndIdx + 6);
  let locMin = Infinity;
  let locMax = -Infinity;
  for (let i = winLo; i <= winHi; i++) {
    const v = allValues[i];
    if (Number.isFinite(v)) {
      if (v < locMin) locMin = v;
      if (v > locMax) locMax = v;
    }
  }
  if (!Number.isFinite(locMin) || !Number.isFinite(locMax)) {
    locMin = globMin;
    locMax = globMax;
  }

  // %82 yerel görünür pencere + %18 genel seri dengesi: kaydırırken yumuşak, yerel dalgalara duyarlı!
  let rawLo = 0.82 * locMin + 0.18 * globMin;
  let rawHi = 0.82 * locMax + 0.18 * globMax;

  // Görünür penceredeki hiçbir gerçek nokta eğri tavan/tabanından taşmasın!
  rawLo = Math.min(rawLo, locMin - 0.8);
  rawHi = Math.max(rawHi, locMax + 0.8);

  const curSpan = rawHi - rawLo;
  if (curSpan < minSpan) {
    const pad = (minSpan - curSpan) * 0.5;
    rawLo -= pad;
    rawHi += pad;
  } else {
    const pad = curSpan * 0.1;
    rawLo -= pad;
    rawHi += pad;
  }

  if (clampZeroFloor) {
    rawLo = Math.max(0, rawLo);
    if (rawHi - rawLo < minSpan) {
      rawHi = rawLo + minSpan;
    }
  }

  const span = Math.max(1, rawHi - rawLo);
  const yOf = (v: number): number => {
    const clamped = Math.max(rawLo - span * 0.25, Math.min(rawHi + span * 0.25, v));
    return curveBotY - ((clamped - rawLo) / span) * heightPx;
  };

  // Temiz yuvarlanmış Y-ekseni adımı (1, 2, 5, 10, 20, 50, 100, 250...)
  const rawStep = span / 3.2;
  const niceSteps = [1, 2, 3, 5, 10, 15, 20, 25, 50, 100, 200, 500];
  const step = niceSteps.find((s) => s >= rawStep) ?? Math.ceil(rawStep / 100) * 100;

  const firstTick = Math.ceil(rawLo / step) * step;
  const ticks: AdaptiveScaleAxisTick[] = [];
  for (let tv = firstTick; tv <= rawHi; tv += step) {
    const cleanTv = normalizeZeroNum(tv);
    const roundedTv = normalizeZeroNum(Math.round(cleanTv));
    const y = yOf(cleanTv);
    if (y >= curveTopY - 4 && y <= curveBotY + 4) {
      const isZero = zeroThreshold !== null && Math.abs(cleanTv - zeroThreshold) < 0.01;
      ticks.push({
        value: cleanTv,
        y,
        label: `${roundedTv}${unitSuffix}`,
        isZero
      });
    }
  }

  return {
    minVal: normalizeZeroNum(rawLo),
    maxVal: normalizeZeroNum(rawHi),
    span,
    yOf,
    ticks
  };
}

export interface PrecipPhaseVisual {
  label: string;
  stroke: string;
  barFill: string;
  barFocusFill: string;
  badgeTextClass: string;
}

export function getPrecipPhaseVisual(
  phase?: PrecipPhase,
  fallbackType: PrecipType = "none"
): PrecipPhaseVisual {
  const effectivePhase: PrecipPhase =
    phase && phase !== "none"
      ? phase
      : fallbackType === "snow"
        ? "snow"
        : fallbackType === "rain"
          ? "rain"
          : "none";

  switch (effectivePhase) {
    case "hail":
      return {
        label: "Dolu",
        stroke: "#fb7185",
        barFill: "rgba(251, 113, 133, 0.54)",
        barFocusFill: "#fb7185",
        badgeTextClass: "text-rose-300"
      };
    case "freezing_rain":
      return {
        label: "Donan Yğm",
        stroke: "#fbbf24",
        barFill: "rgba(251, 191, 36, 0.54)",
        barFocusFill: "#fbbf24",
        badgeTextClass: "text-amber-300"
      };
    case "sleet":
      return {
        label: "K.Karışık",
        stroke: "#2dd4bf",
        barFill: "rgba(45, 212, 191, 0.50)",
        barFocusFill: "#2dd4bf",
        badgeTextClass: "text-teal-200"
      };
    case "snow":
      return {
        label: "Kar",
        stroke: "#e2e8f0",
        barFill: "rgba(226, 232, 240, 0.52)",
        barFocusFill: "#f8fafc",
        badgeTextClass: "text-slate-100"
      };
    case "rain":
      return {
        label: "Yağmur",
        stroke: "#38bdf8",
        barFill: "rgba(56, 189, 248, 0.48)",
        barFocusFill: "#38bdf8",
        badgeTextClass: "text-sky-300"
      };
    default:
      return {
        label: "Kuru",
        stroke: "rgba(148, 163, 184, 0.35)",
        barFill: "rgba(148, 163, 184, 0.16)",
        barFocusFill: "rgba(186, 230, 253, 0.45)",
        badgeTextClass: "text-ink-muted"
      };
  }
}
