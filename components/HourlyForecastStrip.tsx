"use client";

import {
  CSSProperties,
  KeyboardEvent,
  memo,
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  Droplets,
  Pause,
  Play,
  RotateCcw,
  Snowflake,
  Sunrise,
  Sunset,
  Thermometer,
  Wind,
  Zap
} from "lucide-react";
import { useWeatherData } from "@/context/WeatherContext";
import {
  buildSmoothCurvePath,
  buildSolarMarkers,
  computeAdaptiveMeteogramScale,
  detectDiurnalExtrema,
  resolveHourlyDisplaySemantics,
  type HourlyDisplaySemantics,
  type SolarTimelineMarker
} from "@/lib/hourly-meteogram";
import { computeVirtualHourWindow } from "@/lib/perf-budgets";
import {
  computeCanonicalPrecipSplit,
  type CanonicalPrecipSplit
} from "@/lib/temporal-view";
import { atmosUiSfx } from "@/lib/ui-sfx";
import {
  convertTempValue,
  formatElevation,
  formatPrecip,
  formatSnowDepth,
  formatTemperature,
  formatWindSpeed,
  isSnowLinePhysicallyRelevant,
  isWetActiveSample,
  PRECIP_WETNESS_CONTRACT,
  windDirectionToCompass,
  type HourlyHorizonHours
} from "@/lib/weather-client";
import type {
  CurrentWeather,
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  Minutely15Point,
  PrecipPhase,
  UnitSystem
} from "@/lib/weather-types";
import AnimatedWeatherIcon from "./AnimatedWeatherIcon";

export type MeteogramLens = "synoptic" | "snow" | "thermo" | "wind" | "convective";

export type HourlyPointWithSubHour = HourlyPoint & {
  subHourOffsetFrac?: number;
  snowSlrRatio?: number;
  snowfall?: number;
};

export type StripHorizonHours = 24 | 48 | 168 | 240;

// Sıfır-Çakışmalı Birleşik Saatlik Şerit Geometri Sabitleri (ATMOS v5 Faz 3)
export const HOURLY_COL_W = 84;
export const HOURLY_STAGE_H = 308;
export const HOURLY_CURVE_TOP = 136;
export const HOURLY_CURVE_BOT = 188;
export const HOURLY_CURVE_FLOOR_Y = 196;

const PLAYBACK_INTERVAL_MS = 1100;

const HORIZON_TABS: ReadonlyArray<{ hours: 24 | 48 | 168; label: string }> = [
  { hours: 24, label: "24 Saat" },
  { hours: 48, label: "48 Saat" },
  { hours: 168, label: "7 Gün" }
];

function useOptionalWeatherData() {
  try {
    return useWeatherData();
  } catch {
    return null;
  }
}

function resolveEffectiveSlr(pt: {
  snowSlr?: number | null;
  snowSlrRatio?: number | null;
}): number {
  if (
    pt.snowSlr !== undefined &&
    pt.snowSlr !== null &&
    Number.isFinite(pt.snowSlr) &&
    pt.snowSlr > 0
  ) {
    return Number(pt.snowSlr);
  }
  if (
    pt.snowSlrRatio !== undefined &&
    pt.snowSlrRatio !== null &&
    Number.isFinite(pt.snowSlrRatio) &&
    pt.snowSlrRatio > 0
  ) {
    return Number(pt.snowSlrRatio);
  }
  return 10;
}

function resolveRawSnowCm(pt: {
  airSnowCm?: number | null;
  snowfall?: number | null;
}): number {
  const raw = pt.airSnowCm ?? pt.snowfall ?? 0;
  return Number.isFinite(raw) ? Math.max(0, Number(raw)) : 0;
}

/**
 * `lib/temporal-view.ts` (`resolveActiveTemporalView` / `computeCanonicalPrecipSplit`) ile
 * virgülüne kadar birebir özdeş yağmur (`liquidRainMm`) ve kar su eşdeğeri (`snowSweMm`) ayrıştırıcısı.
 */
export function computeHourlyStripPrecipSplit(
  pt: Pick<
    HourlyPointWithSubHour,
    | "precipitation"
    | "precipProbability"
    | "airSnowCm"
    | "snowfall"
    | "groundSnowCm"
    | "roadSnowCm"
    | "snowSlr"
    | "snowSlrRatio"
    | "precipPhase"
    | "precipType"
    | "wetBulbC"
    | "temperature"
  >
): CanonicalPrecipSplit {
  const slr = resolveEffectiveSlr(pt);
  const rawSnowCm = resolveRawSnowCm(pt);
  const precipMm = Math.max(0, Number(pt.precipitation ?? 0) || 0);
  const popPct = Math.max(0, Math.min(100, Math.round(Number(pt.precipProbability ?? 100) || 0)));
  const isBoneDry =
    precipMm < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && popPct < 15;
  const prelimWet = !isBoneDry && isWetActiveSample(precipMm, rawSnowCm);

  const tw = pt.wetBulbC ?? pt.temperature;
  let effectivePhase: PrecipPhase = "none";
  if (prelimWet) {
    if (pt.precipPhase && pt.precipPhase !== "none") {
      effectivePhase = pt.precipPhase;
    } else if (
      pt.precipType === "snow" ||
      (rawSnowCm >= PRECIP_WETNESS_CONTRACT.SNOW_FLURRY_ACTIVE_CM && pt.precipType !== "rain")
    ) {
      effectivePhase = "snow";
    } else if (pt.precipType === "rain") {
      effectivePhase = "rain";
    } else {
      effectivePhase = tw <= 0.4 ? "snow" : "rain";
    }
  }

  return computeCanonicalPrecipSplit({
    precipitationMm: precipMm,
    precipProbabilityPct: popPct,
    airSnowCm: rawSnowCm,
    groundSnowCm: pt.groundSnowCm,
    roadSnowCm: pt.roadSnowCm,
    snowSlr: slr,
    precipPhase: effectivePhase
  });
}

export function resolveHourlyEffectiveSnowProbPct(
  pt: Pick<HourlyPointWithSubHour, "precipitation" | "precipProbability" | "airSnowProbPct">,
  isWetActive: boolean
): number {
  const precipMm = Math.max(0, Number(pt.precipitation ?? 0) || 0);
  const popPct = Math.max(0, Math.min(100, Math.round(Number(pt.precipProbability ?? 0) || 0)));
  const rawSnowProb = Math.max(0, Math.min(100, Math.round(Number(pt.airSnowProbPct ?? 0) || 0)));
  const isBoneDry =
    precipMm < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && popPct < 15;
  if (isBoneDry) return 0;
  if (!isWetActive) return Math.min(rawSnowProb, popPct);
  return rawSnowProb;
}

export function isHourlySnowLineRelevantConsistent(
  pt: Pick<
    HourlyPointWithSubHour,
    | "snowLineElevationM"
    | "temperature"
    | "temp850hPa"
    | "precipitation"
    | "precipProbability"
    | "airSnowProbPct"
    | "snowpackDepthCm"
  >,
  split: CanonicalPrecipSplit,
  baseElevationM?: number
): boolean {
  const precipMm = Math.max(0, Number(pt.precipitation ?? 0) || 0);
  const popPct = Math.max(0, Math.min(100, Math.round(Number(pt.precipProbability ?? 0) || 0)));
  const isBoneDry =
    precipMm < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && popPct < 15;
  if (isBoneDry && (pt.snowpackDepthCm ?? 0) < 0.2) {
    return false;
  }
  const effectiveAirSnowProbPct = resolveHourlyEffectiveSnowProbPct(pt, split.isWetActive);
  return isSnowLinePhysicallyRelevant({
    snowLineElevationM: pt.snowLineElevationM,
    baseElevationM,
    temperatureC: pt.temperature,
    temp850hPa: pt.temp850hPa,
    precipMmHr: split.isWetActive ? precipMm : 0,
    precipProbabilityPct: popPct,
    airSnowProbPct: effectiveAirSnowProbPct,
    snowpackDepthCm: pt.snowpackDepthCm
  });
}

function mergeCanonicalNowIntoHour0(
  hour0: HourlyPointWithSubHour,
  now: CurrentWeather
): HourlyPointWithSubHour {
  const nowHourLabel =
    now.time && now.time.length >= 16 ? now.time.slice(11, 16) : hour0.hourLabel;
  return {
    ...hour0,
    hourLabel: nowHourLabel,
    subHourOffsetFrac: now.subHourOffsetFrac ?? hour0.subHourOffsetFrac,
    temperature: now.temperature,
    apparentTemperature: now.apparentTemperature,
    wetBulbC: now.wetBulbC ?? hour0.wetBulbC,
    humidity: now.humidity,
    dewPoint: now.dewPoint,
    pressure: now.pressure,
    windSpeed: now.windSpeed,
    windGusts: now.windGusts,
    windDirection: now.windDirection,
    cloudCover: now.cloudCover,
    visibilityKm: now.visibilityKm,
    uvIndex: now.uvIndex,
    precipitation: now.precipitation,
    precipProbability: now.precipProbability,
    precipConsensus: now.precipConsensus,
    precipType: now.precipType,
    precipPhase: now.precipPhase ?? hour0.precipPhase,
    snowLineElevationM:
      now.snowLineElevationM !== undefined
        ? now.snowLineElevationM
        : hour0.snowLineElevationM,
    airSnowCm: now.airSnowCmHr !== undefined ? now.airSnowCmHr : hour0.airSnowCm,
    groundSnowCm:
      now.groundSnowCmHr !== undefined ? now.groundSnowCmHr : hour0.groundSnowCm,
    roadSnowCm:
      now.roadSnowCmHr !== undefined ? now.roadSnowCmHr : hour0.roadSnowCm,
    snowpackDepthCm:
      now.snowpackDepthCm !== undefined
        ? now.snowpackDepthCm
        : hour0.snowpackDepthCm,
    snowSlr: now.snowSlr ?? hour0.snowSlr,
    snowQualityTr: now.snowQualityTr ?? hour0.snowQualityTr,
    icingRisk: now.icingRisk ?? hour0.icingRisk,
    blowingSnowRisk: now.blowingSnowRisk ?? hour0.blowingSnowRisk,
    dekStatus: now.dekStatus ?? hour0.dekStatus,
    weatherCode: now.weatherCode,
    condition: now.condition,
    isStorm: now.isStorm,
    stormScore: now.stormScore ?? hour0.stormScore,
    lightningProbPct:
      now.lightningProbPct !== undefined
        ? now.lightningProbPct
        : hour0.lightningProbPct,
    lightningFlashesPerMin:
      now.lightningFlashesPerMin !== undefined
        ? now.lightningFlashesPerMin
        : hour0.lightningFlashesPerMin,
    isThundersnow:
      now.isThundersnow !== undefined ? now.isThundersnow : hour0.isThundersnow,
    solarElevationDeg: now.solarElevationDeg,
    daylight: now.daylight,
    temp850hPa: now.temp850hPa
  };
}

function isBursaLocationIdentity(loc: {
  id?: string | null;
  name?: string | null;
  provinceCode?: string | null;
  admin1?: string | null;
}): boolean {
  const pc = loc.provinceCode?.trim().toUpperCase();
  if (pc && pc.length > 0) return pc === "TR-16";
  if (loc.id?.trim().toLowerCase().startsWith("bursa-")) return true;
  if (loc.admin1?.includes("WMO 17116")) return true;
  const n = (loc.name ?? "").trim().toLocaleLowerCase("tr-TR");
  return n === "bursa" || n.startsWith("bursa ") || n === "uludağ" || n.startsWith("uludağ ");
}

function stripStationCodeNoise(raw: string): string {
  return raw
    .replace(/\s*\((?:WMO|MGM)[^)]*\)/gi, "")
    .replace(/\b(?:WMO|MGM)\s*\d+\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatCleanHourlyLocationBadge(params: {
  location?: Partial<GeoLocation> | null;
  locationName?: string;
  districtName?: string;
  provinceCode?: string;
  baseElevationM?: number;
  unit: UnitSystem;
}): { label: string | null; isBursa: boolean } {
  const { location, locationName, districtName, provinceCode, baseElevationM, unit } = params;
  const rawName = stripStationCodeNoise((locationName ?? location?.name ?? "").trim());
  const rawDist = stripStationCodeNoise((districtName ?? location?.district ?? "").trim());
  const elevM =
    baseElevationM !== undefined && Number.isFinite(baseElevationM)
      ? baseElevationM
      : location?.elevation !== undefined && Number.isFinite(location.elevation)
        ? location.elevation
        : undefined;

  const isBursa = isBursaLocationIdentity({
    id: location?.id,
    name: rawName,
    provinceCode: provinceCode ?? location?.provinceCode,
    admin1: location?.admin1
  });

  let placePart = rawName;
  if (rawDist) {
    const lowerName = rawName.toLocaleLowerCase("tr-TR");
    const lowerDist = rawDist.toLocaleLowerCase("tr-TR");
    if (!placePart) {
      placePart = rawDist;
    } else if (lowerName !== lowerDist && !lowerName.includes(lowerDist)) {
      placePart = `${rawName} · ${rawDist}`;
    }
  }

  if (!placePart) {
    return { label: null, isBursa };
  }

  const elevPart = elevM !== undefined ? ` (${formatElevation(elevM, unit)})` : "";
  return {
    label: `${placePart}${elevPart}`,
    isBursa
  };
}

function sanitizeForeignBursaLeakText(
  text: string,
  isBursa: boolean,
  fallbackLocationLabel: string | null
): string {
  if (!text || isBursa || !fallbackLocationLabel) return text;
  return text
    .replace(/\bBursa\s*Merkez\s*\([^)]*\)/gi, fallbackLocationLabel)
    .replace(/\bWMO\s*17116\b/gi, fallbackLocationLabel)
    .replace(/\bUludağ(?:\s+Oteller\s*\/?\s*Zirve|\s+Zirve)?\b/gi, `${fallbackLocationLabel} Zirve`)
    .replace(/\bBursa\b/gi, fallbackLocationLabel);
}

const WEEKDAY_SHORT_MAP: Readonly<Record<string, string>> = {
  pazartesi: "Pzt",
  salı: "Sal",
  sali: "Sal",
  çarşamba: "Çar",
  carsamba: "Çar",
  perşembe: "Per",
  persembe: "Per",
  cuma: "Cum",
  cumartesi: "Cmt",
  pazar: "Paz"
};

function shortenDayDividerLabel(rawDayName: string): string {
  const trimmed = rawDayName.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLocaleLowerCase("tr-TR");
  if (lower === "bugün" || lower === "bugun") return "Bugün";
  if (lower === "yarın" || lower === "yarin") return "Yarın";
  for (const [full, abbr] of Object.entries(WEEKDAY_SHORT_MAP)) {
    if (lower.startsWith(full)) return abbr;
  }
  return trimmed.length > 6 ? trimmed.slice(0, 3) : trimmed;
}

function requiredHorizonForIndex(idx: number): StripHorizonHours {
  if (idx >= 168) return 240;
  if (idx >= 48) return 168;
  if (idx >= 24) return 48;
  return 24;
}

function resolvePrecipBadgeClass(sem: HourlyDisplaySemantics): string {
  const phase = sem.iconPhase;
  const tier = sem.precipIntensity.tier;
  if (phase === "snow") {
    return "bg-slate-100/14 text-slate-100 border border-slate-200/25";
  }
  if (phase === "sleet") {
    return "bg-teal-400/14 text-teal-100 border border-teal-300/30";
  }
  if (phase === "freezing_rain") {
    return "bg-amber-400/16 text-amber-100 border border-amber-300/35";
  }
  if (phase === "hail" || tier === "violent" || tier === "extreme") {
    return "bg-rose-500/16 text-rose-100 border border-rose-400/35";
  }
  if (tier === "heavy" || tier === "very_heavy" || sem.precipIntensity.isConvective) {
    return "bg-amber-500/15 text-amber-100 border border-amber-400/35";
  }
  return "bg-sky-500/14 text-sky-100 border border-sky-400/30";
}

function formatColumnPrecipAmount(
  pt: HourlyPointWithSubHour,
  sem: HourlyDisplaySemantics,
  split: CanonicalPrecipSplit,
  unit: UnitSystem
): string {
  if (sem.iconPhase === "snow" || (split.airSnowCm >= 0.05 && split.liquidRainMm <= 0)) {
    const snowCm = split.airSnowCm > 0 ? split.airSnowCm : Math.max(0.05, pt.precipitation * 0.8);
    return formatSnowDepth(snowCm, unit);
  }
  return formatPrecip(Math.max(0.05, pt.precipitation), unit);
}

function formatSelectedHourlyRate(
  pt: HourlyPointWithSubHour,
  sem: HourlyDisplaySemantics,
  split: CanonicalPrecipSplit,
  unit: UnitSystem
): string {
  const isSnowDominant =
    sem.iconPhase === "snow" || (split.airSnowCm >= 0.05 && split.liquidRainMm <= 0);
  if (unit === "imperial") {
    if (isSnowDominant) {
      const snowCm = split.airSnowCm > 0 ? split.airSnowCm : Math.max(0.05, pt.precipitation * 0.8);
      return formatSnowDepth(snowCm, "imperial", { per: "hour" });
    }
    return formatPrecip(Math.max(0.05, pt.precipitation), "imperial", { per: "hour" });
  }
  if (sem.precipIntensity.rateLabelTr) {
    return sem.precipIntensity.rateLabelTr;
  }
  if (isSnowDominant) {
    const snowCm = split.airSnowCm > 0 ? split.airSnowCm : Math.max(0.05, pt.precipitation * 0.8);
    return formatSnowDepth(snowCm, "metric", { per: "hour" });
  }
  return formatPrecip(Math.max(0.05, pt.precipitation), "metric", { per: "hour" });
}

function windToneClasses(windKmh: number, gustKmh: number, isSelected: boolean): {
  arrowCls: string;
  textCls: string;
} {
  if (gustKmh >= 55 || windKmh >= 39) {
    return { arrowCls: "text-rose-300", textCls: "font-semibold text-rose-200" };
  }
  if (gustKmh >= 40 || windKmh >= 28) {
    return { arrowCls: "text-signal-amber", textCls: "font-semibold text-amber-200" };
  }
  if (windKmh >= 18) {
    return { arrowCls: "text-sky-300", textCls: "text-sky-100" };
  }
  return {
    arrowCls: isSelected ? "text-[var(--atmos-accent)]" : "text-ink-muted",
    textCls: isSelected ? "text-ink-primary" : "text-ink-secondary"
  };
}

export interface HourlyForecastStripProps {
  hourly: HourlyPointWithSubHour[];
  daily?: DailyPoint[];
  minutely15?: Minutely15Point[];
  unit: UnitSystem;
  selectedIndex: number;
  onSelectIndex?: (idx: number) => void;
  onSelectHour?: (idx: number) => void;
  horizonDays?: 7 | 10;
  onHorizonDaysChange?: (d: 7 | 10) => void;
  horizonHours?: HourlyHorizonHours | 24;
  onHorizonChange?: (h: HourlyHorizonHours) => void;
  canonicalNow?: CurrentWeather;
  focusedDate?: string | null;
  onFocusDate?: (ymd: string) => void;
  baseElevationM?: number;
  subHourOffsetFrac?: number;
  location?: Partial<GeoLocation> | null;
  locationName?: string;
  districtName?: string;
  provinceCode?: string;
  defaultLens?: MeteogramLens;
}

function HourlyForecastStripBase({
  hourly: fullHourly,
  daily = [],
  unit,
  selectedIndex,
  onSelectIndex,
  onSelectHour,
  horizonDays,
  onHorizonDaysChange,
  horizonHours,
  onHorizonChange,
  canonicalNow,
  focusedDate,
  baseElevationM,
  subHourOffsetFrac,
  location,
  locationName,
  districtName,
  provinceCode
}: HourlyForecastStripProps) {
  const weatherCtx = useOptionalWeatherData();
  const ctxLocation = location ?? weatherCtx?.bundle?.location ?? weatherCtx?.activeLocation ?? null;
  const resolvedBaseElevationM =
    baseElevationM !== undefined && Number.isFinite(baseElevationM)
      ? baseElevationM
      : ctxLocation?.elevation !== undefined && Number.isFinite(ctxLocation.elevation)
        ? ctxLocation.elevation
        : undefined;

  const locMeta = useMemo(
    () =>
      formatCleanHourlyLocationBadge({
        location: ctxLocation,
        locationName,
        districtName,
        provinceCode,
        baseElevationM: resolvedBaseElevationM,
        unit
      }),
    [ctxLocation, districtName, locationName, provinceCode, resolvedBaseElevationM, unit]
  );

  const initialHorizon: StripHorizonHours =
    horizonDays === 10
      ? 240
      : horizonHours !== undefined
        ? horizonHours
        : 48;

  const [preferredHorizon, setPreferredHorizon] = useState<StripHorizonHours>(initialHorizon);
  const [prevExternalHorizon, setPrevExternalHorizon] = useState<
    HourlyHorizonHours | 24 | undefined
  >(horizonHours);
  const [prevExternalDays, setPrevExternalDays] = useState<7 | 10 | undefined>(horizonDays);
  const [playing, setPlaying] = useState(false);
  const [scrollMetrics, setScrollMetrics] = useState<{
    scrollLeft: number;
    viewportWidth: number;
  }>({
    scrollLeft: 0,
    viewportWidth: 1120
  });

  const userPinned24Ref = useRef(horizonHours === 24);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number>(0);
  const programmaticScrollUntilRef = useRef<number>(0);
  const suppressExternalScrollRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startScrollLeft: number;
    pointerId: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startScrollLeft: 0,
    pointerId: -1
  });

  if (horizonDays !== prevExternalDays) {
    setPrevExternalDays(horizonDays);
    if (horizonDays === 10) {
      userPinned24Ref.current = false;
      setPreferredHorizon(240);
    } else if (horizonDays === 7 && preferredHorizon === 240) {
      setPreferredHorizon(168);
    }
  }

  if (horizonHours !== prevExternalHorizon) {
    setPrevExternalHorizon(horizonHours);
    if (horizonHours !== undefined) {
      if (horizonHours === 48 && userPinned24Ref.current) {
        // Kullanıcı 24 Saat sekmesini seçtiğinde üst bağlam 48 tutsa bile 24 Saat görünümünü koru
      } else {
        userPinned24Ref.current = horizonHours === 24;
        setPreferredHorizon(horizonHours);
      }
    }
  }

  const notifySelectHour = useCallback(
    (idx: number) => {
      if (onSelectHour) onSelectHour(idx);
      if (onSelectIndex && onSelectIndex !== onSelectHour) onSelectIndex(idx);
      else if (!onSelectHour && onSelectIndex) onSelectIndex(idx);
    },
    [onSelectHour, onSelectIndex]
  );

  const normalizedFullHourly: ReadonlyArray<HourlyPointWithSubHour> = useMemo(() => {
    if (fullHourly.length === 0) return fullHourly;
    return fullHourly.map((pt, idx) => {
      const merged =
        idx === 0 && canonicalNow ? mergeCanonicalNowIntoHour0(pt, canonicalNow) : pt;
      const effSlr = resolveEffectiveSlr(merged);
      const effAirSnow = resolveRawSnowCm(merged);
      if (merged.snowSlr === effSlr && merged.airSnowCm === effAirSnow) {
        return merged;
      }
      return {
        ...merged,
        snowSlr: effSlr,
        airSnowCm: effAirSnow
      };
    });
  }, [canonicalNow, fullHourly]);

  const minNeededHorizon = requiredHorizonForIndex(selectedIndex);
  const effectiveHorizon: StripHorizonHours =
    minNeededHorizon > preferredHorizon ? minNeededHorizon : preferredHorizon;

  const visibleHours: ReadonlyArray<HourlyPointWithSubHour> = useMemo(
    () =>
      normalizedFullHourly.slice(
        0,
        Math.min(effectiveHorizon, normalizedFullHourly.length)
      ),
    [effectiveHorizon, normalizedFullHourly]
  );

  const count = visibleHours.length;
  const clampedSelected = Math.max(0, Math.min(selectedIndex, Math.max(0, count - 1)));

  const dailyByDate = useMemo(() => {
    const map = new Map<string, DailyPoint>();
    for (const d of daily) map.set(d.date, d);
    return map;
  }, [daily]);

  const solarMarkers = useMemo(
    () => buildSolarMarkers(visibleHours, daily),
    [visibleHours, daily]
  );

  const solarByHourIdx = useMemo(() => {
    const map = new Map<number, SolarTimelineMarker>();
    for (const m of solarMarkers) {
      const hourIdx = Math.max(0, Math.min(count - 1, Math.floor(m.fractionalIndex)));
      if (!map.has(hourIdx)) {
        map.set(hourIdx, m);
      }
    }
    return map;
  }, [count, solarMarkers]);

  const diurnalExtrema = useMemo(
    () => detectDiurnalExtrema(visibleHours),
    [visibleHours]
  );
  const precipSplits = useMemo(
    () => visibleHours.map((h) => computeHourlyStripPrecipSplit(h)),
    [visibleHours]
  );
  const semanticsList = useMemo(
    () => visibleHours.map((h) => resolveHourlyDisplaySemantics(h)),
    [visibleHours]
  );

  // Dışarıdan focusedDate verildiğinde yalnızca yatay kaydırma yap; notifySelectHour çağırıp tarih modunu bozma!
  const lastHandledFocusedDateRef = useRef<string | null | undefined>(focusedDate);
  useEffect(() => {
    if (!focusedDate || focusedDate === lastHandledFocusedDateRef.current) return;
    lastHandledFocusedDateRef.current = focusedDate;

    const currentSelectedYmd = fullHourly[selectedIndex]?.time.slice(0, 10);
    if (selectedIndex > 0 && currentSelectedYmd === focusedDate) return;

    const targetIdx = fullHourly.findIndex((h) => h.time.slice(0, 10) === focusedDate);
    if (targetIdx < 0) return;

    const needed = requiredHorizonForIndex(targetIdx);
    if (needed > effectiveHorizon) {
      userPinned24Ref.current = false;
      setPreferredHorizon(needed);
      if (needed === 240) {
        onHorizonDaysChange?.(10);
        onHorizonChange?.(240);
      } else if (needed === 168) {
        onHorizonDaysChange?.(7);
        onHorizonChange?.(168);
      } else {
        onHorizonChange?.(48);
      }
    }
    programmaticScrollUntilRef.current = performance.now() + 460;

    const targetScrollLeft =
      targetIdx === 0 ? 0 : Math.max(0, targetIdx * HOURLY_COL_W - HOURLY_COL_W * 1.1);
    const applyScroll = () => {
      const el = scrollerRef.current;
      if (!el) return;
      suppressExternalScrollRef.current = true;
      el.scrollTo({
        left: targetScrollLeft,
        behavior: "smooth"
      });
    };

    applyScroll();
    if (needed > effectiveHorizon && typeof window !== "undefined") {
      const raf = window.requestAnimationFrame(applyScroll);
      return () => window.cancelAnimationFrame(raf);
    }
  }, [
    effectiveHorizon,
    focusedDate,
    fullHourly,
    onHorizonChange,
    onHorizonDaysChange,
    selectedIndex
  ]);

  // SnowAndLightningObservatory saatlik şimşek geçişi olayı ile tam uyum
  useEffect(() => {
    const handleOpenConvective = (ev: Event) => {
      setPlaying(false);
      const detail = (ev as CustomEvent<{ hourIndex?: number } | undefined>).detail;
      if (detail && typeof detail.hourIndex === "number" && Number.isFinite(detail.hourIndex)) {
        const targetIdx = Math.max(
          0,
          Math.min(Math.trunc(detail.hourIndex), Math.max(0, fullHourly.length - 1))
        );
        const needed = requiredHorizonForIndex(targetIdx);
        if (needed > preferredHorizon) {
          userPinned24Ref.current = false;
          setPreferredHorizon(needed);
          onHorizonChange?.(needed === 24 ? 48 : needed);
        }
        programmaticScrollUntilRef.current = performance.now() + 420;
        notifySelectHour(targetIdx);
      }
      const targetSection = document.getElementById("saatlik") ?? rootRef.current;
      targetSection?.scrollIntoView({ behavior: "smooth", block: "start" });
      scrollerRef.current?.focus({ preventScroll: true });
    };

    window.addEventListener("atmos:open-convective-lens", handleOpenConvective);
    return () => {
      window.removeEventListener("atmos:open-convective-lens", handleOpenConvective);
    };
  }, [fullHourly.length, notifySelectHour, onHorizonChange, preferredHorizon]);

  // 3D StormScene + Hero saat saat akıcı oynatma zamanlayıcısı (~1100 ms)
  useEffect(() => {
    if (!playing || count <= 1) return;
    if (clampedSelected >= count - 1) {
      const stopTimer = window.setTimeout(() => setPlaying(false), 0);
      return () => window.clearTimeout(stopTimer);
    }
    const timer = window.setInterval(() => {
      const next = clampedSelected + 1;
      if (next >= count) {
        setPlaying(false);
        return;
      }
      atmosUiSfx.playScrubTick(next / Math.max(1, count - 1));
      notifySelectHour(next);
      if (next >= count - 1) {
        setPlaying(false);
      }
    }, PLAYBACK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [clampedSelected, count, notifySelectHour, playing]);

  // Seçili saat değiştiğinde görünür pencerede yumuşakça ortala
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (suppressExternalScrollRef.current) {
      suppressExternalScrollRef.current = false;
      return;
    }
    const targetCenter = clampedSelected * HOURLY_COL_W + HOURLY_COL_W / 2;
    const viewLeft = el.scrollLeft;
    const viewRight = viewLeft + el.clientWidth;
    const margin = HOURLY_COL_W * 1.4;

    if (targetCenter < viewLeft + margin || targetCenter > viewRight - margin) {
      const nextScroll =
        clampedSelected === 0
          ? 0
          : Math.max(0, targetCenter - el.clientWidth * 0.36);
      programmaticScrollUntilRef.current = performance.now() + 420;
      el.scrollTo({ left: nextScroll, behavior: "smooth" });
    }
  }, [clampedSelected]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () => {
      const vw = el.clientWidth || 1120;
      const sl = el.scrollLeft || 0;
      setScrollMetrics((prev) =>
        Math.abs(prev.scrollLeft - sl) < 8 && Math.abs(prev.viewportWidth - vw) < 8
          ? prev
          : { scrollLeft: sl, viewportWidth: vw }
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, [effectiveHorizon]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const el = scrollerRef.current;
      if (!el) return;
      const sl = el.scrollLeft;
      const vw = el.clientWidth || 1120;
      setScrollMetrics((prev) =>
        Math.abs(prev.scrollLeft - sl) < HOURLY_COL_W * 0.35 && prev.viewportWidth === vw
          ? prev
          : { scrollLeft: sl, viewportWidth: vw }
      );
    });
  }, []);

  const virtWin = useMemo(
    () =>
      computeVirtualHourWindow({
        scrollLeft: scrollMetrics.scrollLeft,
        viewportWidth: scrollMetrics.viewportWidth,
        totalCount: count,
        colWidth: HOURLY_COL_W,
        overscan: 6
      }),
    [scrollMetrics.scrollLeft, scrollMetrics.viewportWidth, count]
  );

  const visibleIndices = useMemo(() => {
    const set = new Set<number>();
    for (let i = virtWin.startIdx; i <= virtWin.endIdx; i++) {
      if (i >= 0 && i < count) set.add(i);
    }
    if (count > 0) {
      set.add(clampedSelected);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [clampedSelected, count, virtWin.endIdx, virtWin.startIdx]);

  const totalW = count * HOURLY_COL_W;

  const curveGeometry = useMemo(() => {
    if (count === 0) {
      return {
        ys: [] as number[],
        linePath: "",
        areaPath: "",
        zeroTempY: null as number | null
      };
    }

    const tempVals = visibleHours.map((h) => convertTempValue(h.temperature, unit));
    if (count === 1) {
      const midY = (HOURLY_CURVE_TOP + HOURLY_CURVE_BOT) / 2;
      return {
        ys: [midY],
        linePath: "",
        areaPath: "",
        zeroTempY: null as number | null
      };
    }

    const freezingThreshold = unit === "imperial" ? 32 : 0;
    const scale = computeAdaptiveMeteogramScale({
      allValues: tempVals,
      visibleStartIdx: virtWin.startIdx,
      visibleEndIdx: virtWin.endIdx,
      curveTopY: HOURLY_CURVE_TOP,
      curveBotY: HOURLY_CURVE_BOT,
      minSpan: unit === "imperial" ? 13 : 7.5,
      clampZeroFloor: false,
      unitSuffix: "°",
      zeroThreshold: freezingThreshold
    });

    const safeY = (val: number) =>
      Math.max(HOURLY_CURVE_TOP - 4, Math.min(HOURLY_CURVE_BOT + 4, scale.yOf(val)));

    const pts = tempVals.map((v, i) => ({
      x: i * HOURLY_COL_W + HOURLY_COL_W / 2,
      y: safeY(v)
    }));

    const firstSegmentSpanHours =
      1 - (visibleHours[0]?.subHourOffsetFrac ?? subHourOffsetFrac ?? 0);
    const linePath = buildSmoothCurvePath(pts, 0.22, firstSegmentSpanHours);
    const firstPt = pts[0];
    const lastPt = pts[pts.length - 1];
    const areaPath = linePath
      ? `${linePath} L${lastPt.x.toFixed(1)},${HOURLY_CURVE_FLOOR_Y} L${firstPt.x.toFixed(1)},${HOURLY_CURVE_FLOOR_Y} Z`
      : "";

    const zeroTempY =
      scale.minVal < freezingThreshold && scale.maxVal > freezingThreshold
        ? safeY(freezingThreshold)
        : null;

    return {
      ys: pts.map((p) => p.y),
      linePath,
      areaPath,
      zeroTempY
    };
  }, [count, subHourOffsetFrac, unit, virtWin.endIdx, virtWin.startIdx, visibleHours]);

  const handleHorizonTabClick = (targetHours: 24 | 48 | 168) => {
    atmosUiSfx.playNavTick();
    userPinned24Ref.current = targetHours === 24;
    setPreferredHorizon(targetHours);
    if (targetHours === 24) {
      onHorizonDaysChange?.(7);
      onHorizonChange?.(48);
      if (clampedSelected >= 24) {
        notifySelectHour(0);
      }
    } else if (targetHours === 48) {
      onHorizonDaysChange?.(7);
      onHorizonChange?.(48);
      if (clampedSelected >= 48) {
        notifySelectHour(0);
      }
    } else {
      onHorizonDaysChange?.(7);
      onHorizonChange?.(168);
      if (clampedSelected >= 168) {
        notifySelectHour(0);
      }
    }
  };

  const handleTogglePlay = () => {
    if (count <= 1) return;
    atmosUiSfx.playNavTick();
    if (playing) {
      setPlaying(false);
      return;
    }
    if (clampedSelected >= count - 1) {
      notifySelectHour(0);
    }
    setPlaying(true);
  };

  const handleResetToNow = () => {
    setPlaying(false);
    atmosUiSfx.playNavTick();
    const el = scrollerRef.current;
    if (el) {
      suppressExternalScrollRef.current = true;
      el.scrollTo({ left: 0, behavior: "smooth" });
    }
    notifySelectHour(0);
  };

  const scrollByColumns = (deltaCols: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    atmosUiSfx.playNavTick();
    el.scrollBy({
      left: deltaCols * HOURLY_COL_W,
      behavior: "smooth"
    });
  };

  const handleColumnClick = (idx: number) => {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    setPlaying(false);
    atmosUiSfx.playScrubTick(idx / Math.max(1, count - 1));
    notifySelectHour(idx);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setPlaying(false);
      const next = Math.min(count - 1, clampedSelected + 1);
      atmosUiSfx.playScrubTick(next / Math.max(1, count - 1));
      notifySelectHour(next);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setPlaying(false);
      const prev = Math.max(0, clampedSelected - 1);
      atmosUiSfx.playScrubTick(prev / Math.max(1, count - 1));
      notifySelectHour(prev);
    } else if (e.key === "Home") {
      e.preventDefault();
      handleResetToNow();
    } else if (e.key === "End") {
      e.preventDefault();
      setPlaying(false);
      notifySelectHour(count - 1);
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const el = scrollerRef.current;
    if (!el) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      pointerId: e.pointerId
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state.active || state.pointerId !== e.pointerId) return;
    const el = scrollerRef.current;
    if (!el) return;
    const dx = e.clientX - state.startX;
    if (!state.moved && Math.abs(dx) > 6) {
      state.moved = true;
    }
    if (state.moved) {
      el.scrollLeft = state.startScrollLeft - dx;
    }
  };

  const handlePointerUpOrCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current.pointerId === e.pointerId) {
      dragRef.current.active = false;
    }
  };

  if (count === 0) {
    return null;
  }

  const activePt = visibleHours[clampedSelected];
  const activeSem = semanticsList[clampedSelected];
  const activeSplit = precipSplits[clampedSelected];
  const activeDateYmd = activePt.time.slice(0, 10);
  const activeMatchedDay = dailyByDate.get(activeDateYmd);
  const activeDayTitleTr = sanitizeForeignBursaLeakText(
    activeMatchedDay?.dayName ?? activePt.dayLabel,
    locMeta.isBursa,
    locMeta.label
  );

  const headerSubtitleText =
    clampedSelected === 0
      ? `Şimdi · ${activePt.hourLabel}${locMeta.label ? ` · ${locMeta.label}` : ""}`
      : `${activeDayTitleTr} · ${activePt.hourLabel}${locMeta.label ? ` · ${locMeta.label}` : ""}`;

  const canScrollLeft = scrollMetrics.scrollLeft > 6;
  const canScrollRight =
    totalW - (scrollMetrics.scrollLeft + scrollMetrics.viewportWidth) > 6;

  // Tema-duyarlı şeffaf CSS mask-image kenar yumuşatması (gündüz/gece 0 koyu blok kalıntısı)
  const maskGradient =
    canScrollLeft && canScrollRight
      ? "linear-gradient(to right, transparent 0px, #000 24px, #000 calc(100% - 24px), transparent 100%)"
      : canScrollRight
        ? "linear-gradient(to right, #000 0px, #000 calc(100% - 24px), transparent 100%)"
        : canScrollLeft
          ? "linear-gradient(to right, transparent 0px, #000 24px, #000 100%)"
          : undefined;

  const scrollerMaskStyle: CSSProperties | undefined = maskGradient
    ? {
        maskImage: maskGradient,
        WebkitMaskImage: maskGradient
      }
    : undefined;

  const activeIsNight =
    activePt.solarElevationDeg !== undefined
      ? activePt.solarElevationDeg <= -0.8
      : activePt.daylight !== undefined
        ? activePt.daylight <= 0.05
        : false;

  const activeConditionClean = sanitizeForeignBursaLeakText(
    activeSem.isWetActive
      ? activeSem.precipIntensity.fullLabelTr || activeSem.statusLabelTr
      : activeSem.isProbabilisticGhost
        ? activeSem.statusLabelTr.split(" · ")[0] || activeSem.statusLabelTr
        : activeSem.statusLabelTr,
    locMeta.isBursa,
    locMeta.label
  );

  const activePopPct = Math.max(0, Math.min(100, Math.round(activePt.precipProbability ?? 0)));
  const activePrecipSummary = activeSem.isWetActive
    ? `${activeSem.precipIntensity.fullLabelTr || activeConditionClean} · ${formatSelectedHourlyRate(
        activePt,
        activeSem,
        activeSplit,
        unit
      )}`
    : activePopPct >= 15
      ? `Yağış Yok · İhtimal %${activePopPct}`
      : "Yağış Yok";

  const activeGroundSnowActive =
    activeSem.isWetActive && activeSplit.groundSnowCm >= 0.1;
  const activeLightningRiskPct = Math.round(activePt.lightningProbPct ?? 0);
  const showActiveLightningBadge = !activeGroundSnowActive && activeLightningRiskPct >= 35;

  const activeHorizonTab: 24 | 48 | 168 =
    effectiveHorizon <= 24 ? 24 : effectiveHorizon <= 48 ? 48 : 168;

  const selectedCenterX = clampedSelected * HOURLY_COL_W + HOURLY_COL_W / 2;
  const selectedCurveY = curveGeometry.ys[clampedSelected] ?? (HOURLY_CURVE_TOP + HOURLY_CURVE_BOT) / 2;

  return (
    <div
      ref={rootRef}
      data-testid="unified-hourly-forecast"
      className="surface-panel p-4 sm:p-5 space-y-4"
    >
      {/* Üst Başlık ve Yalın Kontroller */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base sm:text-lg font-semibold tracking-tight text-ink-primary">
            Saatlik Hava Durumu
          </h2>
          <p className="font-mono text-xs text-ink-secondary tabular truncate">
            {headerSubtitleText}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Ufuk Seçici: 24 Saat / 48 Saat / 7 Gün */}
          <div
            role="tablist"
            aria-label="Saatlik tahmin süresi"
            className="inline-flex items-center rounded-xl border border-white/10 bg-white/[0.03] p-0.5 text-xs"
          >
            {HORIZON_TABS.map((tab) => {
              const isTabActive = activeHorizonTab === tab.hours;
              return (
                <button
                  key={tab.hours}
                  type="button"
                  role="tab"
                  aria-selected={isTabActive}
                  onClick={() => handleHorizonTabClick(tab.hours)}
                  className={`rounded-lg px-2.5 py-1 font-medium transition-colors tabular ${
                    isTabActive
                      ? "bg-[var(--atmos-accent)]/20 text-ink-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]"
                      : "text-ink-secondary hover:text-ink-primary"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Kompakt Oynat / Duraklat Düğmesi */}
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-pressed={playing}
            aria-label={playing ? "Saatlik oynatmayı duraklat" : "Saatlik tahmini oynat"}
            className={`atmos-btn inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium tabular ${
              playing
                ? "border-[var(--atmos-accent)]/50 bg-[var(--atmos-accent)]/20 text-ink-primary"
                : "border-white/12 bg-white/[0.04] text-ink-primary hover:bg-white/[0.08]"
            }`}
          >
            {playing ? (
              <Pause aria-hidden="true" className="h-3.5 w-3.5 text-[var(--atmos-accent)]" />
            ) : (
              <Play aria-hidden="true" className="h-3.5 w-3.5 text-[var(--atmos-accent)]" />
            )}
            <span>{playing ? "Duraklat" : "Oynat"}</span>
          </button>

          {/* Şimdi'ye Dön Düğmesi (yalnızca seçili saat > 0 iken görünür) */}
          {clampedSelected > 0 && (
            <button
              type="button"
              onClick={handleResetToNow}
              className="atmos-btn inline-flex items-center gap-1.5 rounded-xl border border-[var(--atmos-accent)]/35 bg-[var(--atmos-accent)]/[0.12] px-2.5 py-1.5 text-xs font-medium text-ink-primary hover:bg-[var(--atmos-accent)]/20"
            >
              <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 text-[var(--atmos-accent)]" />
              <span>Şimdi&apos;ye dön</span>
            </button>
          )}

          {/* Masaüstü Sol / Sağ Kaydırma Okları */}
          <div className="hidden sm:inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => scrollByColumns(-6)}
              disabled={!canScrollLeft}
              aria-label="Önceki saatlere kaydır"
              className="atmos-btn flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-ink-secondary hover:text-ink-primary disabled:opacity-35 disabled:pointer-events-none"
            >
              <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollByColumns(6)}
              disabled={!canScrollRight}
              aria-label="Sonraki saatlere kaydır"
              className="atmos-btn flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-ink-secondary hover:text-ink-primary disabled:opacity-35 disabled:pointer-events-none"
            >
              <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Saatlik Sütun Kartları & Pürüzsüz Sıcaklık Eğrisi (Sıfır Çakışma Mimarisi) */}
      <div className="relative" style={scrollerMaskStyle}>
        <div
          ref={scrollerRef}
          role="listbox"
          tabIndex={0}
          aria-label="Saatlik hava durumu zaman çizelgesi"
          onScroll={handleScroll}
          onKeyDown={handleKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          className="overflow-x-auto overscroll-x-contain select-none focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--atmos-accent)]/50 rounded-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden cursor-grab active:cursor-grabbing"
        >
          <div
            className="relative"
            style={{
              width: `${totalW}px`,
              height: `${HOURLY_STAGE_H}px`
            }}
          >
            {/* Ayrı Dikey Kanalda (136px..196px) Pürüzsüz Sıcaklık Eğrisi — Yazı ve İkonlarla Sıfır Çakışma */}
            <svg
              width={totalW}
              height={HOURLY_STAGE_H}
              viewBox={`0 0 ${totalW} ${HOURLY_STAGE_H}`}
              role="img"
              aria-label={(() => {
                const vals = visibleHours.map((h) => convertTempValue(h.temperature, unit));
                if (!vals || vals.length === 0) return "Saatlik sıcaklık grafiği";
                const u = unit === "imperial" ? "°F" : "°C";
                const lo = Math.round(Math.min(...vals));
                const hi = Math.round(Math.max(...vals));
                return `Saatlik sıcaklık grafiği: en düşük ${lo}${u}, en yüksek ${hi}${u}`;
              })()}
              className="pointer-events-none absolute inset-0 z-10"
            >
              <defs>
                <linearGradient id="atmosHourlyTempArea" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop
                    offset="0%"
                    stopColor="var(--atmos-accent)"
                    stopOpacity="0.24"
                  />
                  <stop
                    offset="100%"
                    stopColor="var(--atmos-accent)"
                    stopOpacity="0.0"
                  />
                </linearGradient>
              </defs>

              {curveGeometry.zeroTempY !== null && (
                <line
                  x1={0}
                  y1={curveGeometry.zeroTempY}
                  x2={totalW}
                  y2={curveGeometry.zeroTempY}
                  stroke="rgba(186, 230, 253, 0.22)"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                />
              )}

              {curveGeometry.areaPath && (
                <path d={curveGeometry.areaPath} fill="url(#atmosHourlyTempArea)" />
              )}

              {curveGeometry.linePath && (
                <path
                  d={curveGeometry.linePath}
                  fill="none"
                  stroke="var(--atmos-accent)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* Seçili saat dikey kılavuz çizgisi ve parlayan aktif düğüm */}
              <line
                x1={selectedCenterX}
                y1={50}
                x2={selectedCenterX}
                y2={HOURLY_CURVE_FLOOR_Y}
                stroke="var(--atmos-accent)"
                strokeOpacity="0.32"
                strokeWidth="1.2"
                strokeDasharray="3 3"
              />

              {visibleIndices.map((idx) => {
                if (idx === clampedSelected) return null;
                const y = curveGeometry.ys[idx];
                if (y === undefined) return null;
                return (
                  <circle
                    key={`node-${idx}`}
                    cx={idx * HOURLY_COL_W + HOURLY_COL_W / 2}
                    cy={y}
                    r="2.4"
                    fill="rgba(241, 245, 249, 0.72)"
                  />
                );
              })}

              <circle
                cx={selectedCenterX}
                cy={selectedCurveY}
                r="8.5"
                fill="var(--atmos-accent)"
                fillOpacity="0.22"
              />
              <circle
                cx={selectedCenterX}
                cy={selectedCurveY}
                r="4.5"
                fill="#f8fafc"
                stroke="var(--atmos-accent)"
                strokeWidth="2.2"
              />
            </svg>

            {/* Sanallaştırılmış Saatlik Sütun Kartları (COL_W = 84px) */}
            {visibleIndices.map((idx) => {
              const pt = visibleHours[idx];
              const sem = semanticsList[idx];
              const split = precipSplits[idx];
              const isSelected = idx === clampedSelected;
              const curDate = pt.time.slice(0, 10);
              const prevDate = idx > 0 ? visibleHours[idx - 1].time.slice(0, 10) : curDate;
              const isMidnightDivider = idx > 0 && (curDate !== prevDate || pt.hourLabel === "00:00");

              const solarMarker = solarByHourIdx.get(idx) ?? null;
              const matchedDaily = dailyByDate.get(curDate);
              const dividerDayLabel = isMidnightDivider
                ? shortenDayDividerLabel(matchedDaily?.dayName ?? pt.dayLabel)
                : idx === 0 && !solarMarker
                  ? "Bugün"
                  : null;

              const isNight =
                pt.solarElevationDeg !== undefined
                  ? pt.solarElevationDeg <= -0.8
                  : pt.daylight !== undefined
                    ? pt.daylight <= 0.05
                    : false;

              const extrema = diurnalExtrema.get(idx);
              const popRounded = Math.max(
                0,
                Math.min(100, Math.round(pt.precipProbability ?? 0))
              );
              const isWet = sem.isWetActive && sem.precipIntensity.tier !== "none";
              const windTone = windToneClasses(pt.windSpeed, pt.windGusts, isSelected);
              const compass = windDirectionToCompass(pt.windDirection);

              return (
                <button
                  key={pt.time || idx}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleColumnClick(idx)}
                  style={{
                    left: `${idx * HOURLY_COL_W}px`,
                    width: `${HOURLY_COL_W}px`,
                    height: `${HOURLY_STAGE_H}px`
                  }}
                  className={`group absolute top-0 rounded-xl border transition-colors tabular focus:outline-none ${
                    isSelected
                      ? "z-20 border-[var(--atmos-accent)]/50 bg-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]"
                      : "border-transparent hover:border-white/10 hover:bg-white/[0.03]"
                  } ${isMidnightDivider && !isSelected ? "border-l-white/[0.12] rounded-l-none" : ""}`}
                >
                  {/* Katman 1 (top-[6px]): Gece Yarısı Gün Ayracı ve Gün Doğumu / Batımı İşaretçisi */}
                  <div className="absolute inset-x-1 top-[6px] h-[20px] flex items-center justify-center gap-1">
                    {dividerDayLabel && (
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold leading-none tracking-tight ${
                          idx === 0
                            ? "bg-[var(--atmos-accent)]/[0.18] text-[var(--atmos-accent)]"
                            : "bg-white/[0.08] text-ink-primary"
                        }`}
                      >
                        {dividerDayLabel}
                      </span>
                    )}
                    {solarMarker && !dividerDayLabel && (
                      <span
                        title={
                          solarMarker.kind === "sunrise"
                            ? `Gün doğumu ${solarMarker.timeLabel}`
                            : `Gün batımı ${solarMarker.timeLabel}`
                        }
                        className="inline-flex items-center gap-0.5 font-mono text-[10px] leading-none text-amber-200/90"
                      >
                        {solarMarker.kind === "sunrise" ? (
                          <Sunrise aria-hidden="true" className="h-3 w-3 shrink-0 text-amber-300" />
                        ) : (
                          <Sunset aria-hidden="true" className="h-3 w-3 shrink-0 text-orange-300" />
                        )}
                        <span>{solarMarker.timeLabel}</span>
                      </span>
                    )}
                  </div>

                  {/* Katman 2 (top-[28px]): Saat Etiketi */}
                  <div className="absolute inset-x-1 top-[28px] h-[20px] flex items-center justify-center">
                    <span
                      className={`font-mono text-xs leading-none ${
                        idx === 0
                          ? "font-semibold text-[var(--atmos-accent)]"
                          : isSelected
                            ? "font-semibold text-ink-primary"
                            : "text-ink-secondary"
                      }`}
                    >
                      {idx === 0 ? "Şimdi" : pt.hourLabel}
                    </span>
                  </div>

                  {/* Katman 3 (top-[52px]): Canlı Hava İkonu (h-8 w-8) */}
                  <div className="absolute inset-x-0 top-[52px] h-[38px] flex items-center justify-center">
                    <AnimatedWeatherIcon
                      code={sem.effectiveCode}
                      isNight={isNight}
                      precipPhase={sem.iconPhase}
                      intensityMm={isWet ? pt.precipitation : 0}
                      windSpeedKmh={pt.windSpeed}
                      phaseSeed={idx}
                      className="h-8 w-8"
                    />
                  </div>

                  {/* Katman 4 (top-[94px]): Küsüratlı Sıcaklık (14.6°, -2.3°) */}
                  <div className="absolute inset-x-1 top-[94px] h-[26px] flex items-center justify-center">
                    <span
                      title={
                        extrema === "max"
                          ? "Günün en yüksek sıcaklığı"
                          : extrema === "min"
                            ? "Günün en düşük sıcaklığı"
                            : undefined
                      }
                      className={`font-display text-[15px] font-semibold leading-none whitespace-nowrap ${
                        extrema === "max"
                          ? "text-amber-200"
                          : extrema === "min"
                            ? "text-sky-200"
                            : "text-ink-primary"
                      }`}
                    >
                      {formatTemperature(pt.temperature, unit)}
                    </span>
                  </div>

                  {/* Katman 5 (top-[202px]): Yağış Tipi & Şiddeti + Olasılık / Miktar */}
                  <div className="absolute inset-x-1 top-[202px] h-[54px] flex flex-col items-center justify-center gap-0.5">
                    {isWet ? (
                      <>
                        <span
                          title={sem.precipIntensity.fullLabelTr}
                          className={`max-w-full truncate rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${resolvePrecipBadgeClass(
                            sem
                          )}`}
                        >
                          {sem.precipIntensity.shortBadgeTr}
                        </span>
                        <span className="font-mono text-[10px] font-semibold leading-tight text-sky-200">
                          %{popRounded}
                        </span>
                        <span className="font-mono text-[10px] leading-tight text-ink-secondary whitespace-nowrap">
                          {formatColumnPrecipAmount(pt, sem, split, unit)}
                        </span>
                      </>
                    ) : popRounded >= 20 ? (
                      <span className="inline-flex items-center gap-0.5 font-mono text-[11px] font-medium text-sky-300/85">
                        {sem.potentialPhase === "snow" ? (
                          <Snowflake aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-sky-200/80" />
                        ) : (
                          <Droplets aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-sky-300/80" />
                        )}
                        <span>%{popRounded}</span>
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        className="font-mono text-[11px] text-white/20"
                      >
                        ·
                      </span>
                    )}
                  </div>

                  {/* Katman 6 (top-[262px]): Rüzgar Yön Oku + Kısaltma + Hız */}
                  <div className="absolute inset-x-0.5 top-[262px] h-[36px] flex items-center justify-center gap-1">
                    <svg
                      viewBox="0 0 12 12"
                      aria-hidden="true"
                      className={`h-3 w-3 shrink-0 ${windTone.arrowCls}`}
                      style={{
                        transform: `rotate(${(pt.windDirection + 180) % 360}deg)`
                      }}
                    >
                      <path
                        d="M6 1.5L9.2 9.5L6 7.7L2.8 9.5L6 1.5Z"
                        fill="currentColor"
                      />
                    </svg>
                    <span
                      className={`font-mono text-[10px] leading-tight tracking-tighter break-words text-center ${windTone.textCls}`}
                    >
                      {compass} {formatWindSpeed(pt.windSpeed, unit)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Seçili Saat İçin Tek Satır Yalın Detay Özeti */}
      <div
        data-testid="hourly-selected-summary"
        className="surface-tile px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs tabular"
      >
        <div className="flex items-center gap-2 font-medium text-ink-primary">
          <AnimatedWeatherIcon
            code={activeSem.effectiveCode}
            isNight={activeIsNight}
            precipPhase={activeSem.iconPhase}
            intensityMm={activeSem.isWetActive ? activePt.precipitation : 0}
            windSpeedKmh={activePt.windSpeed}
            phaseSeed={clampedSelected}
            className="h-5 w-5 shrink-0"
          />
          <span>
            <strong className="font-mono text-[var(--atmos-accent)]">
              {clampedSelected === 0
                ? `Şimdi (${activePt.hourLabel})`
                : `${activeDayTitleTr} ${activePt.hourLabel}`}
            </strong>{" "}
            · {activeConditionClean}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ink-secondary">
          <span className="inline-flex items-center gap-1">
            <Thermometer aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
            <span>
              Hissedilen{" "}
              <strong className="font-mono text-ink-primary">
                {formatTemperature(activePt.apparentTemperature, unit, {
                  showUnit: true
                })}
              </strong>
            </span>
          </span>

          <span className="inline-flex items-center gap-1">
            <Droplets aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
            <span>
              Nem{" "}
              <strong className="font-mono text-ink-primary">
                %{Math.round(activePt.humidity)}
              </strong>
            </span>
          </span>

          <span className="inline-flex items-center gap-1">
            {activeSem.iconPhase === "snow" ? (
              <Snowflake aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-200" />
            ) : (
              <Droplets aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-300" />
            )}
            <strong className="font-mono text-ink-primary">{activePrecipSummary}</strong>
          </span>

          <span className="inline-flex items-center gap-1">
            <Wind aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
            <span className="font-mono text-ink-primary">
              {windDirectionToCompass(activePt.windDirection)}{" "}
              {formatWindSpeed(activePt.windSpeed, unit)} · Hamle{" "}
              {formatWindSpeed(activePt.windGusts, unit)}
            </span>
          </span>

          {activeGroundSnowActive && (
            <span className="inline-flex items-center gap-1 rounded-md border border-sky-300/30 bg-sky-400/12 px-2 py-0.5 font-mono text-[11px] text-sky-100">
              <Snowflake aria-hidden="true" className="h-3 w-3 shrink-0 text-sky-200" />
              <span>
                Kar Tutma {formatSnowDepth(activeSplit.groundSnowCm, unit, { per: "hour" })}
              </span>
            </span>
          )}

          {showActiveLightningBadge && (
            <span className="inline-flex items-center gap-1 rounded-md border border-signal-amber/35 bg-signal-amber/12 px-2 py-0.5 font-mono text-[11px] text-amber-100">
              <Zap aria-hidden="true" className="h-3 w-3 shrink-0 text-signal-amber" />
              <span>Şimşek Riski %{activeLightningRiskPct}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

const HourlyForecastStrip = memo(HourlyForecastStripBase);
export default HourlyForecastStrip;
