"use client";

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  CloudRain,
  GitBranch,
  Layers,
  MapPin,
  Mountain,
  ShieldCheck,
  Snowflake,
  Sparkles,
  Wind,
  Zap
} from "lucide-react";
import { useWeatherData } from "@/context/WeatherContext";
import {
  classifyDailyPrecipIntensity,
  type PrecipIntensityInfo
} from "@/lib/precip-intensity";
import { atmosUiSfx } from "@/lib/ui-sfx";
import {
  formatElevation,
  formatPrecip,
  formatSnowDepth,
  formatTempDelta,
  formatTemperature,
  formatWindSpeed,
  isSnowLinePhysicallyRelevant,
  PRECIP_WETNESS_CONTRACT
} from "@/lib/weather-client";
import type {
  DailyPoint,
  ElevationSnowBand,
  GeoLocation,
  HourlyPoint,
  PrecipPhase,
  SubseasonalOutlookBundle,
  SubseasonalWeekSummary,
  UnitSystem
} from "@/lib/weather-types";
import AnimatedWeatherIcon from "./AnimatedWeatherIcon";

export type DailyHorizonTab = "7d" | "15d" | "30d";
export type SubseasonalSubView = "regime" | "snow";

export type DailyPointWithSnowAliases = DailyPoint & {
  snowfallSum?: number;
  airSnowCmSum?: number;
  snowLineMinM?: number | null;
  airSnowProbMaxPct?: number;
};

const MONTH_ABBR_TR = [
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

function useOptionalWeatherData() {
  try {
    return useWeatherData();
  } catch {
    return null;
  }
}

function formatShortDateTr(dateYmd: string): string {
  const m = Number(dateYmd.slice(5, 7)) - 1;
  const d = Number(dateYmd.slice(8, 10));
  if (!Number.isFinite(d) || m < 0 || m > 11) return dateYmd.slice(5);
  return `${d} ${MONTH_ABBR_TR[m]}`;
}

function formatCompactBarDegree(celsius: number, unit: UnitSystem): string {
  return formatTemperature(celsius, unit);
}

function formatSnowCorridorRange(
  p50Cm: number | null | undefined,
  p90Cm: number | null | undefined,
  unit: UnitSystem
): string {
  const lo =
    p50Cm !== null && p50Cm !== undefined && Number.isFinite(p50Cm)
      ? Math.max(0, p50Cm)
      : 0;
  const hi =
    p90Cm !== null && p90Cm !== undefined && Number.isFinite(p90Cm)
      ? Math.max(lo, p90Cm)
      : lo;
  if (hi <= 0) {
    return formatSnowDepth(0, unit);
  }
  if (Math.abs(hi - lo) < 0.05) {
    return formatSnowDepth(hi, unit);
  }
  return `${formatSnowDepth(lo, unit, { showUnit: false })}–${formatSnowDepth(hi, unit)}`;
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

export interface ExtendedLocationDisplayMeta {
  placeLabel: string | null;
  fullLabel: string | null;
  elevationM: number | undefined;
  isBursa: boolean;
}

export function resolveExtendedLocationMeta(params: {
  location?: Partial<GeoLocation> | null;
  locationName?: string;
  districtName?: string;
  provinceCode?: string;
  baseElevationM?: number;
  unit: UnitSystem;
}): ExtendedLocationDisplayMeta {
  const { location, locationName, districtName, provinceCode, baseElevationM, unit } = params;
  const rawName = (locationName ?? location?.name ?? "").trim();
  const rawDist = (districtName ?? location?.district ?? "").trim();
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

  let placeLabel = rawName || null;
  if (rawDist) {
    const lowerName = rawName.toLocaleLowerCase("tr-TR");
    const lowerDist = rawDist.toLocaleLowerCase("tr-TR");
    if (!placeLabel) {
      placeLabel = rawDist;
    } else if (lowerName !== lowerDist && !lowerName.includes(lowerDist)) {
      placeLabel = `${rawName} · ${rawDist}`;
    }
  }

  const fullLabel = placeLabel
    ? elevM !== undefined
      ? `${placeLabel} (${formatElevation(elevM, unit)})`
      : placeLabel
    : null;

  return {
    placeLabel,
    fullLabel,
    elevationM: elevM,
    isBursa
  };
}

export function sanitizeExtendedLocationText(
  text: string | undefined | null,
  meta: ExtendedLocationDisplayMeta
): string {
  if (!text) return "";
  if (meta.isBursa || !meta.placeLabel) return text;
  const targetFull = meta.fullLabel ?? meta.placeLabel;
  return text
    .replace(/\bBursa\s*Merkez\s*\([^)]*\)/gi, targetFull)
    .replace(/\bWMO\s*17116\b/gi, targetFull)
    .replace(/\b17116\s*·\s*Ova\b/gi, targetFull)
    .replace(
      /\bUludağ(?:\s+Oteller\s*\/?\s*Zirve|\s+Zirve)?\b/gi,
      `${meta.placeLabel} Yüksek Kuşak`
    )
    .replace(/\bBursa\b/gi, meta.placeLabel);
}

/**
 * Alt-mevsimsel (16–30. gün) hafta özetini seçili birim sistemine (`metric` / `imperial`) ve
 * aktif il/ilçe kimliğine göre biçimlendirir; sabit `"Bursa"` / `"WMO 17116"` / `"Uludağ"` sızıntısını temizler.
 */
export function formatLocalizedSubseasonalWeekNoteTr(
  wk: SubseasonalWeekSummary,
  unit: UnitSystem,
  meta: ExtendedLocationDisplayMeta
): string {
  const cleanedRaw = sanitizeExtendedLocationText(wk.summaryNoteTr, meta);
  if (unit === "metric" && cleanedRaw) {
    return cleanedRaw;
  }

  if (cleanedRaw && cleanedRaw.includes("°C")) {
    return cleanedRaw.replace(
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

export interface DailySnowParityDiagnostics {
  isDryDay: boolean;
  isSnowyDay: boolean;
  precipSweMm: number;
  airSnowCm: number;
  groundSnowCm: number;
  roadSnowCm: number;
  snowpackDepthCm: number;
  snowProbMaxPct: number;
  minSnowLineM: number | null;
  showSnowLine: boolean;
  effectiveWeatherCode: number;
  effectivePrecipPhase: PrecipPhase;
  distinctSummitSnowBand: ElevationSnowBand | null;
}

/**
 * `SnowAndLightningObservatory` ile %100 pariteli günlük kar, yağış, kar ihtimali ve min kar sınırı çözücüsü.
 * Kuru günlerde (`precipSum < 0.1` ve `snowfallSum < 0.1`) sahte kar rozeti, sahte faz ikonu ve yapay kar sınırı üretmez.
 */
export function resolveDailySnowParityDiagnostics(params: {
  day: DailyPointWithSnowAliases;
  dayMinTemp850?: number | null;
  baseElevationM?: number;
}): DailySnowParityDiagnostics {
  const { day, dayMinTemp850 = null, baseElevationM } = params;
  const precipSweMm = Math.max(0, Number(day.precipSum ?? 0) || 0);
  const rawAirSnowCm = Math.max(
    0,
    Number(day.airSnowSumCm ?? day.airSnowCmSum ?? day.snowfallSum ?? 0) || 0
  );
  const isDryDay = precipSweMm < 0.1 && rawAirSnowCm < 0.1;

  const airSnowCm = isDryDay ? 0 : rawAirSnowCm;
  const groundSnowCm = isDryDay ? 0 : Math.max(0, Number(day.groundSnowSumCm ?? 0) || 0);
  const roadSnowCm = isDryDay ? 0 : Math.max(0, Number(day.roadSnowSumCm ?? 0) || 0);
  const snowpackDepthCm = Math.max(0, Number(day.maxSnowpackDepthCm ?? 0) || 0);

  const rawSnowProb = Math.max(
    0,
    Math.min(100, Math.round(Number(day.snowProbMaxPct ?? day.airSnowProbMaxPct ?? 0) || 0))
  );
  const popMax = Math.max(0, Math.min(100, Math.round(Number(day.precipProbabilityMax ?? 0) || 0)));

  // Kuru günlerde yapay kar ihtimali rozetini engelle; ıslak günlerde rasathane değerini birebir koru
  const snowProbMaxPct = isDryDay ? 0 : rawSnowProb;
  const isSnowyDay = airSnowCm >= 0.1;

  const minSnowLineM = day.minSnowLineM ?? day.snowLineMinM ?? null;

  const showSnowLine =
    isDryDay && snowpackDepthCm < 0.2
      ? false
      : isSnowLinePhysicallyRelevant({
          snowLineElevationM: minSnowLineM,
          baseElevationM: baseElevationM ?? 100,
          temperatureC: day.tempMin,
          temp850hPa: dayMinTemp850,
          precipMmHr: precipSweMm >= 0.5 ? 0.2 : isSnowyDay ? 0.12 : 0,
          precipProbabilityPct: isDryDay ? Math.min(popMax, 15) : popMax,
          airSnowProbPct: snowProbMaxPct,
          snowpackDepthCm
        });

  const ltProb = day.lightningProbMaxPct ?? 0;
  const effectiveWeatherCode = isDryDay
    ? day.weatherCode >= 95 && ltProb >= 48
      ? 95
      : day.weatherCode >= 51
        ? popMax >= 35
          ? 3
          : 2
        : day.weatherCode
    : day.weatherCode;

  const effectivePrecipPhase: PrecipPhase = isDryDay
    ? "none"
    : day.precipPhase && day.precipPhase !== "none"
      ? day.precipPhase
      : isSnowyDay
        ? "snow"
        : "rain";

  // Tek-konum kar izolasyonu: seçili konum dışında başka rakım/zirve bandı kar rozeti üretmez
  const distinctSummitSnowBand: ElevationSnowBand | null = null;

  return {
    isDryDay,
    isSnowyDay,
    precipSweMm,
    airSnowCm,
    groundSnowCm,
    roadSnowCm,
    snowpackDepthCm,
    snowProbMaxPct,
    minSnowLineM,
    showSnowLine,
    effectiveWeatherCode,
    effectivePrecipPhase,
    distinctSummitSnowBand
  };
}

interface DayHourlyPeakStats {
  maxHourlyMm: number;
  maxHourlySnowCm: number;
  maxCapeJkg: number;
  maxLightningProbPct: number;
  hasThundersnow: boolean;
  blowingSnowMax: "none" | "drifting" | "blowing" | "blizzard";
}

const BLOWING_SNOW_RANK: Readonly<
  Record<"none" | "drifting" | "blowing" | "blizzard", number>
> = {
  none: 0,
  drifting: 1,
  blowing: 2,
  blizzard: 3
};

/**
 * Günlük satır sağ rozeti için şiddet + yağış tipi etiketi üretir
 * (ör. `Yoğun Kar`, `Kuvvetli Yağmur`, `Şiddetli Sağanak`, `Hafif Yağmur`, `Karla Karışık`).
 */
export function formatDailyPrecipBadgeLabelTr(info: PrecipIntensityInfo): string {
  if (info.tier === "none") return "";
  const shortLabel = info.shortBadgeTr;
  if (shortLabel.endsWith("Oraj")) {
    return `${info.severityLabelTr} Sağanak`;
  }
  if (
    shortLabel.includes("Kar") ||
    shortLabel.includes("Dolu") ||
    shortLabel.includes("Donan") ||
    shortLabel.includes("Çiseleme") ||
    shortLabel.includes("Sağanak") ||
    shortLabel.includes("Yağmur")
  ) {
    return shortLabel;
  }
  return info.fullLabelTr || shortLabel;
}

/**
 * sm..lg (640px–1279px, özellikle 1024px 2-sütun görünümü) için kompakt şiddet etiketi
 * (ör. `Orta`, `Kuvvetli`, `Şiddetli`, `Hafif`, `Yoğun Kar`).
 */
export function formatDailyCompactPrecipBadgeLabelTr(
  info: PrecipIntensityInfo
): string {
  if (info.tier === "none") return "";
  const shortLabel = info.shortBadgeTr;
  if (shortLabel === "Orta Şiddette") return "Orta";
  if (shortLabel === "Gök Gürültülü Sağanak") return "Sağanak";
  if (shortLabel.endsWith("Oraj")) {
    const sev =
      info.severityLabelTr === "Orta Şiddette"
        ? "Orta"
        : info.severityLabelTr === "Aşırı Şiddetli"
          ? "Aşırı"
          : info.severityLabelTr;
    return sev || "Sağanak";
  }
  return shortLabel || info.severityLabelTr;
}

function resolveDailyIntensityBadgeTone(
  info: PrecipIntensityInfo,
  phase: PrecipPhase
): string {
  if (phase === "snow") {
    return "border-sky-300/30 bg-sky-400/15 text-sky-100";
  }
  if (phase === "sleet") {
    return "border-teal-300/30 bg-teal-400/15 text-teal-100";
  }
  if (phase === "freezing_rain" || phase === "hail") {
    return "border-rose-400/35 bg-rose-500/15 text-rose-100";
  }
  if (info.tier === "violent" || info.tier === "extreme") {
    return "border-rose-400/35 bg-rose-500/15 text-rose-100";
  }
  if (info.tier === "heavy" || info.tier === "very_heavy" || info.isConvective) {
    return "border-amber-400/35 bg-amber-500/14 text-amber-100";
  }
  return "border-sky-400/30 bg-sky-500/14 text-sky-100";
}

function formatLocalizedDailyIntensityRate(params: {
  info: PrecipIntensityInfo;
  snowDiag: DailySnowParityDiagnostics;
  maxHourlyMm: number;
  maxHourlySnowCm: number;
  unit: UnitSystem;
}): string {
  const { info, snowDiag, maxHourlyMm, maxHourlySnowCm, unit } = params;
  if (unit === "metric") {
    return info.rateLabelTr;
  }
  const isSnow =
    snowDiag.effectivePrecipPhase === "snow" &&
    (snowDiag.airSnowCm >= 0.1 || maxHourlySnowCm >= 0.05);
  if (maxHourlyMm >= 0.05 || maxHourlySnowCm >= 0.05) {
    if (isSnow) {
      const snowHr = maxHourlySnowCm >= 0.05 ? maxHourlySnowCm : maxHourlyMm * 0.8;
      return formatSnowDepth(snowHr, "imperial", { per: "hour" });
    }
    return formatPrecip(maxHourlyMm, "imperial", { per: "hour" });
  }
  if (isSnow) {
    return `${formatSnowDepth(snowDiag.airSnowCm, "imperial")}/gün`;
  }
  return `${formatPrecip(snowDiag.precipSweMm, "imperial")}/gün`;
}

export interface ExtendedDailyForecastPanelProps {
  daily: DailyPointWithSnowAliases[];
  subseasonal?: SubseasonalOutlookBundle | null;
  hourly: HourlyPoint[];
  ensembleMembers?: number;
  unit: UnitSystem;
  onJumpToHourIndex?: (idx: number) => void;
  onSelectDayHour?: (idx: number) => void;
  selectedHourIndex?: number;
  activeDateYmd?: string | null;
  baseElevationM?: number;
  location?: Partial<GeoLocation> | null;
  locationName?: string;
  districtName?: string;
  provinceCode?: string;
  defaultTab?: DailyHorizonTab;
  defaultSubView?: SubseasonalSubView;
  defaultExpandedDate?: string | null;
}

function ExtendedDailyForecastPanelBase({
  daily,
  subseasonal,
  hourly,
  unit,
  onJumpToHourIndex,
  onSelectDayHour,
  selectedHourIndex,
  activeDateYmd,
  baseElevationM,
  location,
  locationName,
  districtName,
  provinceCode,
  defaultTab,
  defaultSubView = "regime",
  defaultExpandedDate = null
}: ExtendedDailyForecastPanelProps) {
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
      resolveExtendedLocationMeta({
        location: ctxLocation,
        locationName,
        districtName,
        provinceCode,
        baseElevationM: resolvedBaseElevationM,
        unit
      }),
    [ctxLocation, districtName, locationName, provinceCode, resolvedBaseElevationM, unit]
  );

  const has15d = daily.length > 7;
  const has30d = Boolean(subseasonal && subseasonal.days.length > 0);
  const handleSelectDayHour = onJumpToHourIndex ?? onSelectDayHour;

  const resolvedActiveDateYmd = useMemo(() => {
    if (activeDateYmd) return activeDateYmd.slice(0, 10);
    if (
      selectedHourIndex !== undefined &&
      selectedHourIndex > 0 &&
      hourly[selectedHourIndex]
    ) {
      return hourly[selectedHourIndex].time.slice(0, 10);
    }
    return null;
  }, [activeDateYmd, selectedHourIndex, hourly]);

  const [tab, setTab] = useState<DailyHorizonTab>(() => {
    if (defaultTab) return defaultTab;
    if (resolvedActiveDateYmd && daily.length > 7) {
      const idx = daily.findIndex((d) => d.date === resolvedActiveDateYmd);
      if (idx >= 7) return "15d";
    }
    return "7d";
  });
  const [subView, setSubView] = useState<SubseasonalSubView>(defaultSubView);
  const [expandedDate, setExpandedDate] = useState<string | null>(defaultExpandedDate);

  const horizonTabRefs = useRef<Partial<Record<DailyHorizonTab, HTMLButtonElement | null>>>({});
  const subViewTabRefs = useRef<Partial<Record<SubseasonalSubView, HTMLButtonElement | null>>>({});

  // Seçili gün 8..15. gün arasındaysa (dIdx >= 7) ve sekme "7d" ise otomatik "15d" görünümüne genişlet
  const [prevActiveDateYmd, setPrevActiveDateYmd] = useState<string | null>(
    resolvedActiveDateYmd
  );
  if (prevActiveDateYmd !== resolvedActiveDateYmd) {
    setPrevActiveDateYmd(resolvedActiveDateYmd);
    if (resolvedActiveDateYmd && has15d && tab === "7d") {
      const dIdx = daily.findIndex((d) => d.date === resolvedActiveDateYmd);
      if (dIdx >= 7) {
        setTab("15d");
      }
    }
  }

  // Rasathane veya dış tetikleyicilerden gelen "atmos:open-30d-snow" özel olayını dinle
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOpen30dSnow = () => {
      setSubView("snow");
      setTab("30d");
    };
    window.addEventListener("atmos:open-30d-snow", handleOpen30dSnow);
    return () => {
      window.removeEventListener("atmos:open-30d-snow", handleOpen30dSnow);
    };
  }, []);

  const effectiveTab: DailyHorizonTab =
    tab === "30d" && !has30d
      ? has15d
        ? "15d"
        : "7d"
      : tab === "15d" && !has15d
        ? "7d"
        : tab;

  const availableHorizonTabs = useMemo<DailyHorizonTab[]>(() => {
    const items: DailyHorizonTab[] = ["7d"];
    if (has15d) items.push("15d");
    if (has30d) items.push("30d");
    return items;
  }, [has15d, has30d]);

  const handleHorizonTabKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    current: DailyHorizonTab
  ) => {
    if (
      e.key !== "ArrowRight" &&
      e.key !== "ArrowLeft" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    e.preventDefault();
    const curIdx = availableHorizonTabs.indexOf(current);
    if (curIdx < 0) return;
    const nextIdx =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? availableHorizonTabs.length - 1
          : (curIdx + (e.key === "ArrowRight" ? 1 : -1) + availableHorizonTabs.length) %
            availableHorizonTabs.length;
    const nextTab = availableHorizonTabs[nextIdx];
    atmosUiSfx.playNavTick();
    setTab(nextTab);
    horizonTabRefs.current[nextTab]?.focus();
  };

  const handleSubViewKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    current: SubseasonalSubView
  ) => {
    if (
      e.key !== "ArrowRight" &&
      e.key !== "ArrowLeft" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    e.preventDefault();
    const order: SubseasonalSubView[] = ["regime", "snow"];
    const curIdx = order.indexOf(current);
    const nextIdx =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? order.length - 1
          : (curIdx + (e.key === "ArrowRight" ? 1 : -1) + order.length) % order.length;
    const nextView = order[nextIdx];
    atmosUiSfx.playNavTick();
    setSubView(nextView);
    subViewTabRefs.current[nextView]?.focus();
  };

  const visibleDays = useMemo(() => {
    if (effectiveTab === "7d") return daily.slice(0, 7);
    return daily.slice(0, 15);
  }, [daily, effectiveTab]);

  const barScale = useMemo(() => {
    if (visibleDays.length === 0) return { min: 0, max: 20, span: 20 };
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of visibleDays) {
      const candidateLo =
        d.tempMinP10 !== undefined ? Math.min(d.tempMin, d.tempMinP10) : d.tempMin;
      const candidateHi =
        d.tempMaxP90 !== undefined ? Math.max(d.tempMax, d.tempMaxP90) : d.tempMax;
      if (candidateLo < lo) lo = candidateLo;
      if (candidateHi > hi) hi = candidateHi;
      if (d.tempNormalMin !== undefined && d.tempNormalMin < lo) lo = d.tempNormalMin;
      if (d.tempNormalMax !== undefined && d.tempNormalMax > hi) hi = d.tempNormalMax;
    }
    return {
      min: lo - 0.5,
      max: hi + 0.5,
      span: Math.max(2, hi - lo + 1)
    };
  }, [visibleDays]);

  const subScale = useMemo(() => {
    const days = subseasonal?.days ?? [];
    if (days.length === 0) return { min: 0, max: 20, span: 20 };
    let lo = Infinity;
    let hi = -Infinity;
    for (const d of days) {
      lo = Math.min(lo, d.tempMinP25, d.tempNormalMin);
      hi = Math.max(hi, d.tempMaxP90, d.tempNormalMax);
    }
    return {
      min: lo - 0.5,
      max: hi + 0.5,
      span: Math.max(2, hi - lo + 1)
    };
  }, [subseasonal]);

  const firstHourIdxByDate = useMemo(() => {
    const map = new Map<string, number>();
    hourly.forEach((h, idx) => {
      const dateStr = h.time.slice(0, 10);
      const hr = Number(h.time.slice(11, 13));
      if (!map.has(dateStr) || hr === 13) {
        map.set(dateStr, idx);
      }
    });
    return map;
  }, [hourly]);

  const minTemp850ByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of hourly) {
      const v = h.temp850hPa;
      if (v === null || v === undefined || !Number.isFinite(v)) continue;
      const dateStr = h.time.slice(0, 10);
      const prev = map.get(dateStr);
      if (prev === undefined || v < prev) {
        map.set(dateStr, v);
      }
    }
    return map;
  }, [hourly]);

  const hourlyPeaksByDate = useMemo(() => {
    const map = new Map<string, DayHourlyPeakStats>();
    for (const h of hourly) {
      const dateStr = h.time?.slice(0, 10);
      if (!dateStr) continue;
      const precipMm = Math.max(0, Number(h.precipitation ?? 0) || 0);
      const isWetHr = precipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM;
      const snowCm = isWetHr ? Math.max(0, Number(h.airSnowCm ?? 0) || 0) : 0;
      const cape = Math.max(0, Number(h.cape ?? 0) || 0);
      const ltProb = Math.max(0, Number(h.lightningProbPct ?? 0) || 0);
      const blowing = h.blowingSnowRisk ?? "none";

      const prev = map.get(dateStr);
      if (!prev) {
        map.set(dateStr, {
          maxHourlyMm: isWetHr ? precipMm : 0,
          maxHourlySnowCm: snowCm,
          maxCapeJkg: cape,
          maxLightningProbPct: ltProb,
          hasThundersnow: Boolean(isWetHr && h.isThundersnow),
          blowingSnowMax: isWetHr ? blowing : "none"
        });
      } else {
        if (isWetHr && precipMm > prev.maxHourlyMm) prev.maxHourlyMm = precipMm;
        if (snowCm > prev.maxHourlySnowCm) prev.maxHourlySnowCm = snowCm;
        if (cape > prev.maxCapeJkg) prev.maxCapeJkg = cape;
        if (ltProb > prev.maxLightningProbPct) prev.maxLightningProbPct = ltProb;
        if (isWetHr && h.isThundersnow) prev.hasThundersnow = true;
        if (
          isWetHr &&
          BLOWING_SNOW_RANK[blowing] > BLOWING_SNOW_RANK[prev.blowingSnowMax]
        ) {
          prev.blowingSnowMax = blowing;
        }
      }
    }
    return map;
  }, [hourly]);

  const pctOnScale = (val: number, scale: { min: number; span: number }) =>
    Math.max(0, Math.min(100, ((val - scale.min) / scale.span) * 100));

  const tempUnitBadge = unit === "imperial" ? "°F" : "°C";

  return (
    <div className="surface-panel p-3.5 sm:p-6 space-y-4">
      {/* Üst Başlık & 7 / 15 / 30 Gün Kademe Seçici */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base sm:text-lg font-semibold text-ink-primary">
              {effectiveTab === "7d"
                ? "7 Günlük Hava Tahmini"
                : effectiveTab === "15d"
                  ? `${visibleDays.length} Günlük Hava Tahmini`
                  : "30 Günlük Mevsimsel Eğilim"}
            </h2>
            <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary">
              {tempUnitBadge}
            </span>
            {locMeta.fullLabel && (
              <span className="inline-flex items-center gap-1 rounded-md border border-sky-400/25 bg-sky-400/10 px-2 py-0.5 font-mono text-[10px] text-sky-200 tabular">
                <MapPin aria-hidden="true" className="h-2.5 w-2.5 text-sky-300" />
                <span>{locMeta.fullLabel}</span>
              </span>
            )}
          </div>
          <p className="mt-0.5 font-mono text-[11px] text-ink-muted">
            {effectiveTab === "7d"
              ? `${locMeta.fullLabel ? `${locMeta.fullLabel} · ` : ""}7 Günlük Hava Tahmini`
              : effectiveTab === "15d"
                ? `${locMeta.fullLabel ? `${locMeta.fullLabel} · ` : ""}15 Günlük Genişletilmiş Tahmin`
                : `${locMeta.fullLabel ? `${locMeta.fullLabel} · ` : ""}30 Günlük Mevsimsel Eğilim`}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Tahmin vade kademesi"
          className="inline-flex rounded-xl border border-white/10 bg-obsidian-950/80 p-1 text-xs"
        >
          <button
            ref={(el) => {
              horizonTabRefs.current["7d"] = el;
            }}
            type="button"
            role="tab"
            aria-selected={effectiveTab === "7d"}
            tabIndex={effectiveTab === "7d" ? 0 : -1}
            onKeyDown={(e) => handleHorizonTabKeyDown(e, "7d")}
            onClick={() => {
              atmosUiSfx.playNavTick();
              setTab("7d");
            }}
            className={`rounded-lg px-2.5 py-1.5 font-medium transition-all ${
              effectiveTab === "7d"
                ? "bg-white/15 text-ink-primary shadow-sm"
                : "text-ink-secondary hover:text-ink-primary"
            }`}
          >
            7 Gün
          </button>

          {has15d && (
            <button
              ref={(el) => {
                horizonTabRefs.current["15d"] = el;
              }}
              type="button"
              role="tab"
              aria-selected={effectiveTab === "15d"}
              tabIndex={effectiveTab === "15d" ? 0 : -1}
              onKeyDown={(e) => handleHorizonTabKeyDown(e, "15d")}
              onClick={() => {
                atmosUiSfx.playNavTick();
                setTab("15d");
              }}
              className={`rounded-lg px-2.5 py-1.5 font-medium transition-all ${
                effectiveTab === "15d"
                  ? "bg-white/15 text-ink-primary shadow-sm"
                  : "text-ink-secondary hover:text-ink-primary"
              }`}
            >
              15 Gün
            </button>
          )}

          {has30d && (
            <button
              ref={(el) => {
                horizonTabRefs.current["30d"] = el;
              }}
              type="button"
              role="tab"
              aria-selected={effectiveTab === "30d"}
              tabIndex={effectiveTab === "30d" ? 0 : -1}
              onKeyDown={(e) => handleHorizonTabKeyDown(e, "30d")}
              onClick={() => {
                atmosUiSfx.playNavTick();
                setTab("30d");
              }}
              className={`rounded-lg px-2.5 py-1.5 font-medium transition-all ${
                effectiveTab === "30d"
                  ? "bg-white/15 text-ink-primary shadow-sm"
                  : "text-ink-secondary hover:text-ink-primary"
              }`}
            >
              30 Gün
            </button>
          )}
        </div>
      </div>

      {/* MOD A & B: 7 GÜNLÜK VE 15 GÜNLÜK TAHMİN GÖRÜNÜMÜ */}
      {effectiveTab !== "30d" ? (
        <div className="divide-y divide-white/[0.07] tabular">
          {visibleDays.map((d, dIdx) => {
            const isMidRangeTier = dIdx >= 7 || d.horizonTier === "synoptic";
            const isExpanded = expandedDate === d.date;
            const isSelectedDay = resolvedActiveDateYmd === d.date;

            const coreLeft = pctOnScale(d.tempMin, barScale);
            const coreRight = pctOnScale(d.tempMax, barScale);
            const coreWidth = Math.max(6, coreRight - coreLeft);

            const wingLoVal = d.tempMinP10 ?? d.tempMin;
            const wingHiVal = d.tempMaxP90 ?? d.tempMax;
            const wingLeft = pctOnScale(wingLoVal, barScale);
            const wingRight = pctOnScale(wingHiVal, barScale);
            const wingWidth = Math.max(coreWidth, wingRight - wingLeft);

            const normMean =
              d.tempNormalMax !== undefined && d.tempNormalMin !== undefined
                ? 0.5 * (d.tempNormalMax + d.tempNormalMin)
                : null;
            const normTickLeft =
              normMean !== null ? pctOnScale(normMean, barScale) : null;

            const jumpHourIdx = firstHourIdxByDate.get(d.date);
            const anom = d.tempAnomalyC ?? 0;

            const snowDiag = resolveDailySnowParityDiagnostics({
              day: d,
              dayMinTemp850: minTemp850ByDate.get(d.date) ?? null,
              baseElevationM: resolvedBaseElevationM
            });

            const dayPeaks = hourlyPeaksByDate.get(d.date);
            const maxHourlyMm = snowDiag.isDryDay ? 0 : (dayPeaks?.maxHourlyMm ?? 0);
            const maxHourlySnowCm = snowDiag.isDryDay ? 0 : (dayPeaks?.maxHourlySnowCm ?? 0);
            const effectiveBlowingMax =
              d.blowingSnowMax &&
              dayPeaks?.blowingSnowMax &&
              BLOWING_SNOW_RANK[dayPeaks.blowingSnowMax] >
                BLOWING_SNOW_RANK[d.blowingSnowMax]
                ? dayPeaks.blowingSnowMax
                : (d.blowingSnowMax ?? dayPeaks?.blowingSnowMax ?? "none");

            const dailyIntensity = classifyDailyPrecipIntensity({
              precipSumMm: snowDiag.isDryDay ? 0 : snowDiag.precipSweMm,
              snowSumCm: snowDiag.isDryDay ? 0 : snowDiag.airSnowCm,
              maxHourlyMm,
              maxHourlySnowCm,
              precipPhase: snowDiag.effectivePrecipPhase,
              weatherCode: snowDiag.effectiveWeatherCode,
              maxLightningProbPct: Math.max(
                d.lightningProbMaxPct ?? 0,
                dayPeaks?.maxLightningProbPct ?? 0
              ),
              maxCapeJkg: dayPeaks?.maxCapeJkg ?? 0,
              hasThundersnow: Boolean(dayPeaks?.hasThundersnow),
              blowingSnowMax: effectiveBlowingMax,
              isWet: !snowDiag.isDryDay
            });

            const isWetDayBadge =
              !snowDiag.isDryDay && dailyIntensity.tier !== "none";
            const rowBadgeLabelTr = isWetDayBadge
              ? formatDailyPrecipBadgeLabelTr(dailyIntensity)
              : "";
            const rowCompactBadgeLabelTr = isWetDayBadge
              ? formatDailyCompactPrecipBadgeLabelTr(dailyIntensity)
              : "";
            const rowFullBadgeLabelTr = isWetDayBadge
              ? (dailyIntensity.fullLabelTr &&
                  !dailyIntensity.fullLabelTr.includes("Oraj")
                  ? dailyIntensity.fullLabelTr
                  : rowBadgeLabelTr)
              : "";
            const isSnowDominantDay =
              snowDiag.effectivePrecipPhase === "snow" && snowDiag.airSnowCm >= 0.1;
            const rowTotalAmountStr = isSnowDominantDay
              ? formatSnowDepth(snowDiag.airSnowCm, unit)
              : formatPrecip(snowDiag.precipSweMm, unit);

            const cleanCondition = sanitizeExtendedLocationText(
              snowDiag.isDryDay &&
                /yağmur|yağış|sağanak|kar|çisenti|dolu|sulu|sepken/i.test(d.condition)
                ? d.precipProbabilityMax >= 35
                  ? "Çok Bulutlu"
                  : "Parçalı Bulutlu"
                : isWetDayBadge
                  ? dailyIntensity.fullLabelTr || d.condition
                  : d.condition,
              locMeta
            );

            const localizedDailyRateStr = isWetDayBadge
              ? formatLocalizedDailyIntensityRate({
                  info: dailyIntensity,
                  snowDiag,
                  maxHourlyMm,
                  maxHourlySnowCm,
                  unit
                })
              : "";

            const hasMeaningfulHourlyPeak =
              isWetDayBadge &&
              (maxHourlyMm >= 0.2 || maxHourlySnowCm >= 0.2);
            const peakHourlyRateText = hasMeaningfulHourlyPeak
              ? isSnowDominantDay && maxHourlySnowCm >= 0.1
                ? `Tepe ${formatSnowDepth(maxHourlySnowCm, unit, { per: "hour" })}`
                : `Tepe ${formatPrecip(maxHourlyMm, unit, { per: "hour" })}`
              : null;

            const rowWetTitle = isWetDayBadge
              ? isSnowDominantDay
                ? `${dailyIntensity.fullLabelTr} · Kar ${formatSnowDepth(snowDiag.airSnowCm, unit)} · Tutma ${formatSnowDepth(snowDiag.groundSnowCm, unit)} · Yağış ${formatPrecip(snowDiag.precipSweMm, unit)} · Kar İhtimali %${snowDiag.snowProbMaxPct}${snowDiag.showSnowLine && snowDiag.minSnowLineM !== null ? ` · Min Kar Sınırı ${formatElevation(snowDiag.minSnowLineM, unit)}` : ""}`
                : `${dailyIntensity.fullLabelTr} · Toplam Yağış ${formatPrecip(snowDiag.precipSweMm, unit)}${peakHourlyRateText ? ` · ${peakHourlyRateText}` : ""}`
              : undefined;

            return (
              <div key={d.date}>
                {/* 8. Gün Başlangıcında Yalın Orta Vadeli Ayırıcı */}
                {dIdx === 7 && (
                  <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-signal-sky/25 bg-signal-sky/[0.07] px-3 py-2 font-mono text-[11px] text-sky-200">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Layers aria-hidden="true" className="h-3.5 w-3.5 text-signal-sky" />
                      <span>
                        8–15. Gün · Orta Vadeli Tahmin
                        {locMeta.fullLabel ? ` · ${locMeta.fullLabel}` : ""}
                      </span>
                    </span>
                    <span className="text-[10px] text-ink-muted">
                      Genişleyen sıcaklık aralığı
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    atmosUiSfx.playNavTick();
                    setExpandedDate((prev) => (prev === d.date ? null : d.date));
                  }}
                  aria-expanded={isExpanded}
                  className={`w-full grid grid-cols-[56px_20px_30px_minmax(0,1fr)_auto] sm:grid-cols-[88px_28px_44px_minmax(100px,1fr)_auto] items-center gap-2 sm:gap-2.5 rounded-xl px-2 sm:px-3 py-2.5 text-left text-sm transition-colors hover:bg-white/[0.045] ${
                    isSelectedDay
                      ? "border-l-2 border-[var(--atmos-accent)] bg-white/[0.04]"
                      : ""
                  }`}
                >
                  <div className="leading-tight min-w-0">
                    <div className="flex items-center gap-1">
                      <span className="truncate font-medium text-ink-primary">
                        {d.dayName}
                      </span>
                      {d.bimodalSplit && (
                        <span
                          title="İki ayrı hava senaryosu olasılığı bulunuyor"
                          className="shrink-0 text-signal-amber"
                        >
                          <GitBranch aria-hidden="true" className="h-3 w-3" />
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10px] text-ink-muted">
                      {formatShortDateTr(d.date)}
                    </span>
                  </div>

                  <AnimatedWeatherIcon
                    code={snowDiag.effectiveWeatherCode}
                    precipPhase={snowDiag.effectivePrecipPhase}
                    intensityMm={snowDiag.isDryDay ? 0 : snowDiag.precipSweMm / 6}
                    phaseSeed={dIdx * 9 + 1}
                    className="h-5 w-5"
                  />

                  <span className="font-mono text-[11px] sm:text-xs text-[var(--atmos-accent)] whitespace-nowrap">
                    %{d.precipProbabilityMax}
                  </span>

                  {/* Sıcaklık Aralığı Çubuğu (360px–1440px Sıfır Çakışma & En Az 8px Boşluk) */}
                  <div className="flex items-center gap-1.5 xl:gap-2 min-w-0 overflow-hidden">
                    <span className="min-w-[3.05rem] sm:min-w-[3.5rem] shrink-0 whitespace-nowrap text-right font-mono text-[11px] sm:text-xs text-ink-muted">
                      {formatCompactBarDegree(d.tempMin, unit)}
                    </span>

                    <div className="relative h-2 min-w-[22px] sm:min-w-[28px] xl:min-w-[68px] flex-1 rounded-full bg-white/[0.07]">
                      {wingWidth > coreWidth + 1 && (
                        <div
                          aria-hidden="true"
                          className="absolute -top-0.5 -bottom-0.5 rounded-full border border-sky-300/20 bg-sky-400/16"
                          style={{
                            left: `${wingLeft}%`,
                            width: `${wingWidth}%`
                          }}
                        />
                      )}

                      {normTickLeft !== null && (
                        <span
                          aria-hidden="true"
                          title="Mevsim normali referansı"
                          className="absolute -top-1 -bottom-1 w-[1.5px] bg-white/35"
                          style={{ left: `${normTickLeft}%` }}
                        />
                      )}

                      <div
                        className={`absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-signal-sky via-cyan-300 to-signal-amber transition-all duration-500 ${
                          isMidRangeTier
                            ? "opacity-85"
                            : "shadow-[0_0_10px_rgba(56,189,248,0.38)]"
                        }`}
                        style={{
                          left: `${coreLeft}%`,
                          width: `${coreWidth}%`
                        }}
                      />
                    </div>

                    <span className="min-w-[3.05rem] sm:min-w-[3.5rem] shrink-0 whitespace-nowrap font-mono text-[11px] sm:text-xs font-medium text-ink-primary">
                      {formatCompactBarDegree(d.tempMax, unit)}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-1.5 font-mono text-xs">
                    {isWetDayBadge ? (
                      <span
                        title={rowWetTitle}
                        className={`hidden sm:inline-flex max-w-[140px] lg:max-w-[130px] xl:max-w-[230px] items-center gap-1 overflow-hidden rounded border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${resolveDailyIntensityBadgeTone(
                          dailyIntensity,
                          snowDiag.effectivePrecipPhase
                        )}`}
                      >
                        {isSnowDominantDay ? (
                          <Snowflake aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-sky-200" />
                        ) : dailyIntensity.isConvective &&
                          (d.lightningProbMaxPct ?? 0) >= 35 ? (
                          <Zap aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-amber-300" />
                        ) : (
                          <CloudRain aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-sky-300" />
                        )}
                        <span className="truncate xl:hidden">
                          {rowCompactBadgeLabelTr} · {rowTotalAmountStr}
                        </span>
                        <span className="hidden xl:inline truncate">
                          {rowFullBadgeLabelTr} · {rowTotalAmountStr}
                        </span>
                      </span>
                    ) : Math.abs(anom) >= 1.5 ? (
                      <span
                        className={`hidden sm:inline-block rounded px-1.5 py-0.5 text-[10px] ${
                          anom > 0
                            ? "bg-signal-amber/14 text-amber-200"
                            : "bg-signal-sky/14 text-sky-200"
                        }`}
                      >
                        {formatTempDelta(anom, unit, {
                          decimals: 1,
                          signed: true,
                          showUnit: true
                        })}
                      </span>
                    ) : (
                      <span className="hidden sm:inline-block w-14 text-right text-ink-muted">
                        {formatWindSpeed(d.windSpeedMax, unit)}
                      </span>
                    )}
                    {isExpanded ? (
                      <ChevronUp aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                    ) : (
                      <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                    )}
                  </div>
                </button>

                {/* Satır Altı Açılır Gün Detayı */}
                {isExpanded && (
                  <div className="mb-2.5 mt-1 rounded-xl border border-white/[0.08] bg-obsidian-950/70 p-3.5 text-xs space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-ink-primary">
                        {d.dayName} ({formatShortDateTr(d.date)}) · {cleanCondition}
                      </span>

                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                        <span
                          className={`rounded-md border px-2 py-0.5 ${
                            isMidRangeTier
                              ? "border-signal-sky/35 bg-signal-sky/12 text-sky-200"
                              : "border-signal-emerald/35 bg-signal-emerald/12 text-signal-emerald"
                          }`}
                        >
                          <ShieldCheck aria-hidden="true" className="mr-1 inline h-3 w-3" />
                          {isMidRangeTier ? "Orta Vadeli Tahmin" : "Yüksek Güvenilirlik"} · Güven %
                          {d.confidencePct ?? (isMidRangeTier ? 64 : 90)}
                        </span>
                      </div>
                    </div>

                    {/* Islak Günlerde Tam Türkçe Yağış Tipi + Şiddeti + Hız / Tepe Saatlik Hız Özeti */}
                    {isWetDayBadge && (
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 font-mono text-[11px] ${resolveDailyIntensityBadgeTone(
                          dailyIntensity,
                          snowDiag.effectivePrecipPhase
                        )}`}
                      >
                        <span className="inline-flex items-center gap-1.5 font-semibold">
                          {isSnowDominantDay ? (
                            <Snowflake aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-200" />
                          ) : (
                            <CloudRain aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                          )}
                          <span>
                            {dailyIntensity.fullLabelTr}
                            {localizedDailyRateStr ? ` · ${localizedDailyRateStr}` : ""}
                          </span>
                        </span>

                        <span className="text-[10px] opacity-90">
                          Toplam {rowTotalAmountStr}
                          {peakHourlyRateText ? ` · ${peakHourlyRateText}` : ""}
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-[11px] tabular">
                      <div className="surface-tile p-2.5">
                        <span className="text-[10px] text-ink-muted">Gündüz / Gece</span>
                        <p className="mt-0.5 font-semibold text-ink-primary">
                          {formatTemperature(d.daytimeTempC ?? d.tempMax, unit)} /{" "}
                          {formatTemperature(d.nighttimeTempC ?? d.tempMin, unit)}
                        </p>
                      </div>

                      <div className="surface-tile p-2.5">
                        <span className="text-[10px] text-ink-muted">Sıcaklık Aralığı</span>
                        <p className="mt-0.5 font-semibold text-sky-200">
                          {d.tempMaxP10 !== undefined && d.tempMaxP90 !== undefined
                            ? `Maks ${formatTemperature(d.tempMaxP10, unit)}..${formatTemperature(d.tempMaxP90, unit)}`
                            : `${formatTemperature(d.tempMin, unit)}..${formatTemperature(d.tempMax, unit)}`}
                        </p>
                      </div>

                      <div className="surface-tile p-2.5">
                        <span className="text-[10px] text-ink-muted">Mevsim Normali</span>
                        <p className="mt-0.5 font-semibold text-ink-primary">
                          {d.tempNormalMin !== undefined && d.tempNormalMax !== undefined
                            ? `${formatTemperature(d.tempNormalMin, unit)}..${formatTemperature(d.tempNormalMax, unit)} (${formatTempDelta(anom, unit, {
                                decimals: 1,
                                signed: true,
                                showUnit: true
                              })})`
                            : "Normal civarı"}
                        </p>
                      </div>

                      <div className="surface-tile p-2.5">
                        <span className="text-[10px] text-ink-muted">Yağış & Rüzgar</span>
                        <p className="mt-0.5 font-semibold text-ink-primary">
                          {formatPrecip(snowDiag.isDryDay ? 0 : snowDiag.precipSweMm, unit)}
                          {!snowDiag.isDryDay &&
                          d.precipP90 !== undefined &&
                          d.precipP90 > snowDiag.precipSweMm
                            ? ` (Üst sınır ${formatPrecip(d.precipP90, unit)})`
                            : ""}{" "}
                          · <Wind aria-hidden="true" className="inline h-3 w-3 text-signal-sky" />{" "}
                          {d.dominantWindCompass ? `${d.dominantWindCompass} ` : ""}
                          {formatWindSpeed(d.windSpeedMax, unit)}
                        </p>
                      </div>
                    </div>

                    {!snowDiag.isDryDay &&
                      (snowDiag.isSnowyDay ||
                        snowDiag.snowProbMaxPct >= 15 ||
                        (d.lightningProbMaxPct ?? 0) >= 20) && (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-[11px] tabular">
                          <div className="rounded-lg border border-sky-400/20 bg-sky-400/[0.07] p-2">
                            <span className="text-[10px] text-sky-200">
                              Havada Kar (%{snowDiag.snowProbMaxPct})
                            </span>
                            <p className="mt-0.5 font-semibold text-white">
                              {formatSnowDepth(snowDiag.airSnowCm, unit)}
                              {(d.airSnowP90Cm ?? 0) > snowDiag.airSnowCm + 0.1
                                ? ` (Üst sınır ${formatSnowDepth(d.airSnowP90Cm ?? 0, unit)})`
                                : ""}
                            </p>
                            {snowDiag.isSnowyDay && (
                              <p className="mt-0.5 text-[10px] text-sky-200/85">
                                Su Eşdeğeri: {formatPrecip(snowDiag.precipSweMm, unit)}
                              </p>
                            )}
                          </div>
                          <div className="rounded-lg border border-cyan-300/20 bg-cyan-400/[0.07] p-2">
                            <span className="text-[10px] text-cyan-200">Çim / Asfalt Tutan</span>
                            <p className="mt-0.5 font-semibold text-white">
                              {formatSnowDepth(snowDiag.groundSnowCm, unit, { showUnit: false })} /{" "}
                              {formatSnowDepth(snowDiag.roadSnowCm, unit)}
                            </p>
                            {snowDiag.snowpackDepthCm >= 0.2 && (
                              <p className="mt-0.5 text-[10px] text-cyan-100/85">
                                Maks Örtü: {formatSnowDepth(snowDiag.snowpackDepthCm, unit)}
                              </p>
                            )}
                          </div>
                          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2">
                            <span className="text-[10px] text-ink-muted">Min Kar Sınırı & Kalite</span>
                            <p className="mt-0.5 font-semibold text-sky-200 truncate">
                              {snowDiag.showSnowLine && snowDiag.minSnowLineM !== null
                                ? formatElevation(snowDiag.minSnowLineM, unit)
                                : "—"}{" "}
                              ·{" "}
                              {snowDiag.isSnowyDay && d.snowQualityTr && d.snowQualityTr !== "Yok"
                                ? d.snowQualityTr
                                : "Seçili Rakımda Yağmur"}
                            </p>
                          </div>
                          <div className="rounded-lg border border-white/10 bg-white/[0.03] p-2">
                            <span className="text-[10px] text-ink-muted">Şimşek İhtimali</span>
                            <p className="mt-0.5 font-semibold text-amber-200">
                              %{d.lightningProbMaxPct ?? 0}
                              {(d.lightningPeakFlashesPerMin ?? 0) > 0
                                ? ` (~${d.lightningPeakFlashesPerMin}/dk)`
                                : ""}
                            </p>
                          </div>
                        </div>
                      )}

                    {d.bimodalSplit && (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-signal-amber/35 bg-signal-amber/10 px-3 py-2 font-mono text-[11px] text-amber-100">
                        <span className="flex items-center gap-1.5">
                          <GitBranch aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-amber" />
                          <span>
                            İki Olası Hava Senaryosu: Baskın görünüm %{d.bimodalSplit.winningWeightPct} (
                            {formatTemperature(
                              d.bimodalSplit.winningMode === "warm"
                                ? d.bimodalSplit.warmModeC
                                : d.bimodalSplit.coldModeC,
                              unit
                            )}
                            ) · Alternatif görünüm (
                            {formatTemperature(
                              d.bimodalSplit.winningMode === "warm"
                                ? d.bimodalSplit.coldModeC
                                : d.bimodalSplit.warmModeC,
                              unit
                            )}
                            )
                          </span>
                        </span>
                      </div>
                    )}

                    {jumpHourIdx !== undefined && handleSelectDayHour && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            atmosUiSfx.playNavTick();
                            handleSelectDayHour(jumpHourIdx);
                            document
                              .getElementById("saatlik")
                              ?.scrollIntoView({ behavior: "smooth", block: "start" });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1 font-mono text-[11px] text-ink-primary hover:bg-white/[0.12]"
                        >
                          <span>Saatlik Tahminde İncele</span>
                          <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {effectiveTab === "7d" && has15d && (
            <div className="pt-3 flex items-center justify-between gap-2 text-xs">
              <span className="text-ink-muted">
                8–15. gün orta vadeli tahmin hazır
              </span>
              <button
                type="button"
                onClick={() => {
                  atmosUiSfx.playNavTick();
                  setTab("15d");
                }}
                className="atmos-btn inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 font-mono text-[11px] font-medium text-ink-primary hover:bg-white/[0.1]"
              >
                <Sparkles aria-hidden="true" className="h-3 w-3 text-[var(--atmos-accent)]" />
                <span>15 Güne Genişlet →</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        /* MOD C: 16–30 GÜNLÜK MEVSİMSEL EĞİLİM */
        subseasonal && (
          <div className="space-y-4 tabular">
            {/* Tüm ekran boyutlarında erişilebilir [Genel Görünüm | ❄ Kar & Sınır Koridoru] Alt-Anahtarı */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <span className="font-mono text-[11px] text-ink-secondary">
                {locMeta.fullLabel ? `${locMeta.fullLabel} · ` : ""}16–30. Gün Mevsimsel Görünüm
              </span>

              <div
                role="tablist"
                aria-label="16–30 gün alt görünüm modu"
                className="inline-flex rounded-xl border border-white/10 bg-obsidian-950/80 p-1 text-xs"
              >
                <button
                  ref={(el) => {
                    subViewTabRefs.current.regime = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={subView === "regime"}
                  tabIndex={subView === "regime" ? 0 : -1}
                  onKeyDown={(e) => handleSubViewKeyDown(e, "regime")}
                  onClick={() => {
                    atmosUiSfx.playNavTick();
                    setSubView("regime");
                  }}
                  className={`rounded-lg px-2.5 py-1 font-medium transition-all ${
                    subView === "regime"
                      ? "bg-white/15 text-ink-primary shadow-sm"
                      : "text-ink-secondary hover:text-ink-primary"
                  }`}
                >
                  Genel Görünüm
                </button>

                <button
                  ref={(el) => {
                    subViewTabRefs.current.snow = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={subView === "snow"}
                  tabIndex={subView === "snow" ? 0 : -1}
                  onKeyDown={(e) => handleSubViewKeyDown(e, "snow")}
                  onClick={() => {
                    atmosUiSfx.playNavTick();
                    setSubView("snow");
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition-all ${
                    subView === "snow"
                      ? "bg-sky-400/20 text-sky-100 shadow-sm"
                      : "text-ink-secondary hover:text-ink-primary"
                  }`}
                >
                  <Snowflake aria-hidden="true" className="h-3 w-3 text-sky-300" />
                  <span>❄ Kar & Sınır Koridoru</span>
                </button>
              </div>
            </div>

            {subView === "snow" && (
              <p className="rounded-xl border border-sky-400/20 bg-sky-400/[0.06] px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-sky-100">
                <Sparkles aria-hidden="true" className="mr-1.5 inline h-3.5 w-3.5 text-sky-300" />
                {locMeta.fullLabel ? `${locMeta.fullLabel} · ` : ""}16–30. Gün Kar & Sınır
                Koridoru: Soğuk hava dalgası olasılıkları ile yağış eğilimi birleştirilerek her
                tarih için beklenen havada/zeminde kar aralığı ve tahmini kar sınırı hesaplanır.
              </p>
            )}

            {/* 3. ve 4. Hafta Mevsimsel Eğilim Kartları */}
            <div className="grid gap-3 sm:grid-cols-2">
              {subseasonal.weeks.map((wk) => {
                const isWarm = wk.meanAnomalyC >= 0.8;
                const isCold = wk.meanAnomalyC <= -0.8;
                const cleanWeekTitle = sanitizeExtendedLocationText(wk.titleTr, locMeta)
                  .replace(/\bSinoptik\s+/gi, "")
                  .replace(/\bAlt-Mevsimsel\s+/gi, "Mevsimsel ");
                return (
                  <div
                    key={wk.weekIndex}
                    className="surface-tile p-3.5 space-y-2 border border-white/[0.08]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
                          {cleanWeekTitle} · {wk.dateRangeTr}
                        </span>
                        <p className="font-display text-sm font-semibold text-ink-primary">
                          {sanitizeExtendedLocationText(wk.dominantRegimeTr, locMeta)}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-lg border px-2 py-1 font-mono text-xs font-semibold ${
                          isWarm
                            ? "border-signal-amber/35 bg-signal-amber/12 text-amber-200"
                            : isCold
                              ? "border-signal-sky/35 bg-signal-sky/12 text-sky-200"
                              : "border-white/15 bg-white/[0.06] text-ink-primary"
                        }`}
                      >
                        {formatTempDelta(wk.meanAnomalyC, unit, {
                          decimals: 1,
                          signed: true,
                          showUnit: true
                        })}{" "}
                        Norm
                      </span>
                    </div>

                    <p className="text-[11px] leading-relaxed text-ink-secondary">
                      {formatLocalizedSubseasonalWeekNoteTr(wk, unit, locMeta)}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-[10px] text-ink-muted">
                      <span>
                        Sıcaklık Aralığı: {formatTemperature(wk.tempMaxRangeC[0], unit)}–
                        {formatTemperature(wk.tempMaxRangeC[1], unit)}
                      </span>
                      <span>Yağış Eğilimi: %{wk.meanWetProbPct}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Gün 16–30 Sıcaklık Aralığı & Kar Sınırı Tablosu */}
            <div className="divide-y divide-white/[0.06]">
              {subseasonal.days.map((sd, idx) => {
                const iqrLeft = pctOnScale(sd.tempMinP50, subScale);
                const iqrRight = pctOnScale(sd.tempMaxP75, subScale);
                const iqrWidth = Math.max(8, iqrRight - iqrLeft);

                const outerLeft = pctOnScale(sd.tempMinP25, subScale);
                const outerRight = pctOnScale(sd.tempMaxP90, subScale);
                const outerWidth = Math.max(iqrWidth, outerRight - outerLeft);

                const normMid = 0.5 * (sd.tempNormalMax + sd.tempNormalMin);
                const normLeft = pctOnScale(normMid, subScale);

                const isDrySubDay =
                  sd.precipP50Mm < 0.1 &&
                  (sd.precipP90Mm ?? 0) < 0.2 &&
                  (sd.wetProbPct ?? 0) < 18;
                const snowProb = isDrySubDay ? 0 : (sd.snowProbPct ?? 0);
                const airSnowP50 = isDrySubDay ? 0 : (sd.airSnowP50Cm ?? 0);
                const airSnowP90 = isDrySubDay ? 0 : (sd.airSnowP90Cm ?? 0);
                const groundSnowP50 = isDrySubDay ? 0 : (sd.groundSnowP50Cm ?? 0);
                const groundSnowP90 = isDrySubDay ? 0 : (sd.groundSnowP90Cm ?? 0);

                const hasSnowSignal =
                  !isDrySubDay &&
                  (snowProb >= 15 || airSnowP90 > 0 || groundSnowP90 > 0);
                const showSnowCorridorRow = subView === "snow" || hasSnowSignal;

                const showSubSnowLine = isDrySubDay
                  ? false
                  : isSnowLinePhysicallyRelevant({
                      snowLineElevationM: sd.estSnowLineM,
                      baseElevationM: resolvedBaseElevationM,
                      temperatureC: sd.tempMinP50,
                      precipMmHr: sd.precipP50Mm / 6,
                      precipProbabilityPct: sd.wetProbPct,
                      airSnowProbPct: snowProb
                    });

                const safeSubCode =
                  isDrySubDay && sd.weatherCode >= 51 ? 2 : sd.weatherCode;
                const cleanRegimeTag = sanitizeExtendedLocationText(sd.regimeTagTr, locMeta);
                const isSelectedSubDay = resolvedActiveDateYmd === sd.date;

                return (
                  <div
                    key={sd.date}
                    className={`w-full grid grid-cols-[1fr_auto] sm:grid-cols-[94px_26px_42px_minmax(120px,1fr)_auto] items-center gap-x-2 gap-y-1.5 sm:gap-2.5 rounded-lg px-2 sm:px-3 py-2.5 text-xs hover:bg-white/[0.035] ${
                      isSelectedSubDay
                        ? "border-l-2 border-[var(--atmos-accent)] bg-white/[0.04]"
                        : ""
                    }`}
                  >
                    <div className="flex items-center gap-2 sm:contents min-w-0">
                      <div className="leading-tight min-w-0">
                        <span className="font-medium text-ink-primary">{sd.dayLabel}</span>
                        <span className="ml-1.5 sm:ml-0 sm:block font-mono text-[10px] text-ink-muted">
                          +{16 + idx}. gün
                        </span>
                      </div>

                      <AnimatedWeatherIcon
                        code={safeSubCode}
                        precipPhase={isDrySubDay ? "none" : undefined}
                        intensityMm={isDrySubDay ? 0 : sd.precipP50Mm / 4}
                        phaseSeed={idx * 7 + 5}
                        className="h-4 w-4 shrink-0"
                      />

                      <span className="font-mono text-[11px] text-[var(--atmos-accent)] shrink-0">
                        {subView === "snow" ? `❄%${snowProb}` : `%${sd.wetProbPct}`}
                      </span>
                    </div>

                    <div className="justify-self-end sm:order-5">
                      {hasSnowSignal || subView === "snow" ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                            snowProb >= 25
                              ? "bg-sky-400/20 text-sky-200 font-semibold"
                              : snowProb >= 12
                                ? "bg-sky-400/12 text-sky-300"
                                : "bg-white/[0.05] text-ink-muted"
                          }`}
                        >
                          <Snowflake aria-hidden="true" className="h-2.5 w-2.5 text-sky-300" />
                          <span>
                            ❄ %{snowProb}
                            {showSubSnowLine
                              ? ` · ~${formatElevation(sd.estSnowLineM, unit)}`
                              : ""}
                          </span>
                        </span>
                      ) : (
                        <span
                          className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] ${
                            sd.anomalyC >= 1.5
                              ? "bg-signal-amber/14 text-amber-200"
                              : sd.anomalyC <= -1.5
                                ? "bg-signal-sky/14 text-sky-200"
                                : "bg-white/[0.05] text-ink-muted"
                          }`}
                        >
                          {cleanRegimeTag}
                        </span>
                      )}
                    </div>

                    <div className="col-span-2 sm:col-span-1 sm:order-4 flex items-center gap-2 min-w-0">
                      <span className="min-w-[3.05rem] sm:min-w-[3.5rem] shrink-0 whitespace-nowrap text-right font-mono text-[11px] text-ink-muted">
                        {formatCompactBarDegree(sd.tempMinP50, unit)}
                      </span>

                      <div className="relative h-2 min-w-[64px] flex-1 rounded-full bg-white/[0.06]">
                        <div
                          aria-hidden="true"
                          className="absolute -top-0.5 -bottom-0.5 rounded-full bg-purple-400/15"
                          style={{
                            left: `${outerLeft}%`,
                            width: `${outerWidth}%`
                          }}
                        />
                        <span
                          aria-hidden="true"
                          title="Mevsim normali"
                          className="absolute -top-1 -bottom-1 w-[1.5px] bg-white/35"
                          style={{ left: `${normLeft}%` }}
                        />
                        <div
                          className="absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-sky-400/80 via-indigo-300/85 to-amber-300/85"
                          style={{
                            left: `${iqrLeft}%`,
                            width: `${iqrWidth}%`
                          }}
                        />
                      </div>

                      <span className="min-w-[5.1rem] sm:min-w-[6.2rem] shrink-0 whitespace-nowrap font-mono text-[11px] font-medium text-ink-primary">
                        {formatCompactBarDegree(sd.tempMaxP25, unit)}–
                        {formatCompactBarDegree(sd.tempMaxP75, unit)}
                      </span>
                    </div>

                    {showSnowCorridorRow && (
                      <div className="col-span-2 sm:col-span-5 sm:order-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-sky-400/15 bg-sky-400/[0.05] px-2.5 py-1.5 font-mono text-[10px] text-ink-secondary">
                        <span>
                          Havada Kar:{" "}
                          <strong
                            className={
                              airSnowP90 > 0 ? "text-sky-200" : "text-ink-muted"
                            }
                          >
                            {formatSnowCorridorRange(airSnowP50, airSnowP90, unit)}
                          </strong>
                        </span>
                        <span>
                          Zeminde Kar:{" "}
                          <strong
                            className={
                              groundSnowP90 > 0 ? "text-white" : "text-ink-muted"
                            }
                          >
                            {formatSnowCorridorRange(groundSnowP50, groundSnowP90, unit)}
                          </strong>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Mountain aria-hidden="true" className="h-3 w-3 text-sky-300" />
                          <span>
                            Kar Sınırı:{" "}
                            <strong className="text-sky-200">
                              {showSubSnowLine
                                ? `~${formatElevation(sd.estSnowLineM, unit)}`
                                : "—"}
                            </strong>
                          </span>
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <p className="rounded-xl border border-white/[0.07] bg-obsidian-950/60 px-3.5 py-2.5 font-mono text-[10px] leading-relaxed text-ink-muted">
              Mevsimsel Eğilim Notu: 16–30. gün tahminleri tekil saatlik değer yerine{" "}
              <strong className="text-ink-secondary">beklenen sıcaklık aralığı</strong> ve{" "}
              {locMeta.fullLabel ? `${locMeta.fullLabel} ` : "yerel "}mevsim normali farkı (
              {formatTempDelta(subseasonal.biasShiftMaxC, unit, {
                decimals: 2,
                signed: true,
                showUnit: true
              })}
              ) olarak sunulur.
            </p>
          </div>
        )
      )}
    </div>
  );
}

const ExtendedDailyForecastPanel = memo(ExtendedDailyForecastPanelBase);
export default ExtendedDailyForecastPanel;
