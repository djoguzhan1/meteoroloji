"use client";

import { calibrationTierLabelTr, microclimateTagLabelTr } from "@/lib/labels-tr";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Bell,
  BellOff,
  Clock,
  Compass,
  Droplets,
  Gauge,
  MapPin,
  Mountain,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Snowflake,
  Thermometer,
  Trash2,
  Wind
} from "lucide-react";
import {
  useWeatherData,
  useWeatherScrub,
  useWeatherStatus
} from "@/context/WeatherContext";
import {
  canonicalizeCuratedTrId,
  isClientCacheLocationCompatible,
  readCachedWeatherBundleAsync,
  readCachedWeatherBundleSync,
  writeCachedWeatherBundle
} from "@/lib/client-forecast-cache";
import {
  areLocationsEquivalent,
  formatFreshnessAgeTr,
  reanchorWeatherBundleToNow
} from "@/lib/forecast-resilience";
import { buildLocationHref } from "@/lib/location-url";
import { CORE_MODEL_META } from "@/lib/model-registry";
import type { CalibrationTier } from "@/lib/provinces/types";
import {
  resolveActiveTemporalView,
  type ActiveTemporalView
} from "@/lib/temporal-view";
import {
  ATMOS_REFRESH_ALL_EVENT,
  buildWeatherApiUrl,
  canonicalizeStationIdentity,
  createFastZonedTimeResolver,
  formatDistance,
  formatElevation,
  formatLapseRate,
  formatPrecip,
  formatPressure,
  formatTempDelta,
  formatTemperature,
  formatWindSpeed,
  windDirectionToCompass
} from "@/lib/weather-client";
import type {
  AlertMetric,
  AtmosCalibrationTierLabel,
  GeoLocation,
  MetarObservation,
  ModelVerificationRow,
  UnitSystem,
  WeatherAlertRule,
  WeatherBundle
} from "@/lib/weather-types";
import { atmosUiSfx } from "@/lib/ui-sfx";
import CitySearch from "./CitySearch";
import AnimatedNumber from "./AnimatedNumber";
import AnimatedWeatherIcon from "./AnimatedWeatherIcon";

const MPH_PER_KMH = 0.621371;
const VALID_PROVINCE_CODE_RE = /^(?:TR-(?:0[1-9]|[1-7][0-9]|8[01])|GLOBAL)$/i;
const ELEVATION_ISOLATION_BARRIER_M = 65;

const MARMARA_COASTAL_PROVINCE_CODES = new Set<string>([
  "TR-10",
  "TR-16",
  "TR-17",
  "TR-34",
  "TR-41",
  "TR-59",
  "TR-77"
]);

const BURSA_EXCLUSIVE_LEAK_RE =
  /bursa|uludağ|uludag|wmo\s*17116|\b17116\b|\bltbr\b/i;

export type ProvinceAwareAlertRule = WeatherAlertRule & {
  district?: string;
  provinceCode?: string;
};

export interface ParsedAlertThresholdInput {
  normalizedText: string;
  numericValue: number;
  isTransientIncomplete: boolean;
}

export interface StationTemporalTelemetrySummary {
  temporalView: ActiveTemporalView;
  precipitationMm: number;
  precipProbabilityPct: number;
  snowLineM: number | null;
  showSnowLine: boolean;
  effectiveSnowLineM: number | null;
  freezingLevelM: number | null;
}

function normalizeProvinceCode(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toUpperCase();
  return VALID_PROVINCE_CODE_RE.test(trimmed) ? trimmed : undefined;
}

function inferProvinceCodeFromStationId(id?: string | null): string | undefined {
  if (!id) return undefined;
  const clean = id.trim().toLowerCase();
  const trMatch = /^tr-(0[1-9]|[1-7][0-9]|8[01])(?:-|$)/.exec(clean);
  if (trMatch) {
    return `TR-${trMatch[1]}`;
  }
  if (clean === "bursa-tr" || clean.startsWith("bursa-")) return "TR-16";
  if (clean === "istanbul-tr" || clean.startsWith("istanbul-")) return "TR-34";
  if (clean === "ankara-tr" || clean.startsWith("ankara-")) return "TR-06";
  if (clean === "izmir-tr" || clean.startsWith("izmir-")) return "TR-35";
  if (clean === "trabzon-tr" || clean.startsWith("trabzon-")) return "TR-61";
  if (clean === "erzurum-tr" || clean.startsWith("erzurum-")) return "TR-25";
  if (clean === "kayseri-tr" || clean.startsWith("kayseri-")) return "TR-38";
  return undefined;
}

function resolveLocationProvinceCode(
  loc?:
    | (Pick<GeoLocation, "id" | "provinceCode"> & {
        countryCode?: string;
        country?: string;
      })
    | null,
  bundle?: WeatherBundle | null
): string | undefined {
  const locCc = loc?.countryCode?.trim().toUpperCase();
  const bundleCc = bundle?.location.countryCode?.trim().toUpperCase();
  if ((locCc && locCc !== "TR") || (bundleCc && bundleCc !== "TR")) {
    return "GLOBAL";
  }

  return (
    normalizeProvinceCode(loc?.provinceCode) ??
    normalizeProvinceCode(bundle?.location.provinceCode) ??
    normalizeProvinceCode(bundle?.provinceSummary?.provinceCode) ??
    normalizeProvinceCode(bundle?.hybrid?.engineMeta?.provinceCode) ??
    inferProvinceCodeFromStationId(loc?.id ?? bundle?.location.id)
  );
}

function hasProvinceConflict(
  a?: string | null,
  b?: string | null
): boolean {
  const pa = normalizeProvinceCode(a);
  const pb = normalizeProvinceCode(b);
  if (!pa || !pb) return false;
  return pa !== pb;
}

function hasElevationConflict(
  elevA?: number | null,
  elevB?: number | null
): boolean {
  if (
    typeof elevA === "number" &&
    typeof elevB === "number" &&
    Number.isFinite(elevA) &&
    Number.isFinite(elevB)
  ) {
    return Math.abs(elevA - elevB) >= ELEVATION_ISOLATION_BARRIER_M;
  }
  return false;
}

function isSyntheticPinStationId(id?: string | null): boolean {
  if (!id || typeof id !== "string") return false;
  return /^(?:gps|geo|coord)[_-]/i.test(id.trim());
}

function isProvinceCenterRuleIdentity(
  rule: WeatherAlertRule,
  candidateProvinceNameNorm?: string
): boolean {
  const cleanId = (rule.cityId ?? "").trim().toLowerCase();
  if (
    cleanId === "bursa-tr" ||
    cleanId === "istanbul-tr" ||
    cleanId === "ankara-tr" ||
    cleanId === "izmir-tr" ||
    cleanId === "trabzon-tr" ||
    /-merkez$/i.test(cleanId)
  ) {
    return true;
  }
  const ruleNameNorm = normalizeName(rule.cityName);
  return Boolean(
    candidateProvinceNameNorm &&
      ruleNameNorm &&
      ruleNameNorm === candidateProvinceNameNorm
  );
}

function areStationsIsolatedEquivalent(
  a: GeoLocation,
  b: GeoLocation,
  bundleA?: WeatherBundle | null,
  bundleB?: WeatherBundle | null
): boolean {
  const pcA = resolveLocationProvinceCode(a, bundleA);
  const pcB = resolveLocationProvinceCode(b, bundleB);
  if (hasProvinceConflict(pcA, pcB)) {
    return false;
  }
  const enrichedA = pcA && !a.provinceCode ? { ...a, provinceCode: pcA } : a;
  const enrichedB = pcB && !b.provinceCode ? { ...b, provinceCode: pcB } : b;
  if (!isClientCacheLocationCompatible(enrichedA, enrichedB, pcB)) {
    return false;
  }
  return areLocationsEquivalent(a, b);
}

/**
 * `TR-16` Bursa dışındaki 80 ilde ve `GLOBAL` şehirlerde başlık, alt açıklama,
 * rejim etiketi ve istasyon metinlerinde sabit Bursa/Uludağ/WMO 17116/LTBR/Marmara sızıntısını temizler.
 */
export function sanitizeDashboardTextForProvince(
  text: string | undefined | null,
  provinceCode?: string | null,
  fallbackText = ""
): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return fallbackText;
  const pc = normalizeProvinceCode(provinceCode);
  if (pc === "TR-16") {
    return trimmed;
  }
  if (BURSA_EXCLUSIVE_LEAK_RE.test(trimmed)) {
    return fallbackText;
  }
  const isMarmaraCoastal = Boolean(
    pc && MARMARA_COASTAL_PROVINCE_CODES.has(pc)
  );
  if (!isMarmaraCoastal && /marmara/i.test(trimmed)) {
    return fallbackText;
  }
  return trimmed;
}

function localizeResolutionLabel(text: string, unit: UnitSystem): string {
  if (unit !== "imperial" || !text) return text;
  return text
    .replace(
      /(\d+(?:\.\d+)?)\s*([–-])\s*(\d+(?:\.\d+)?)\s*km\b/g,
      (_m, a: string, sep: string, b: string) => {
        const aMi = formatDistance(Number(a), "imperial").replace(/\s*mi$/, "");
        const bMi = formatDistance(Number(b), "imperial").replace(/\s*mi$/, "");
        return `${aMi}${sep}${bMi} mi`;
      }
    )
    .replace(/(\d+(?:\.\d+)?)\s*km\b/g, (_m, v: string) =>
      formatDistance(Number(v), "imperial")
    );
}

/**
 * Hava sekmesi (`HeroSceneView`) ile birebir aynı `resolveActiveTemporalView(bundle, frameIndex)`
 * telemetrisini (anlık yağış mm, PoP %, kar sınırı snowLineM ve donma sınırı freezingLevelM) çözer.
 */
export function resolveStationTemporalTelemetry(
  bundle: WeatherBundle,
  frameIndex = 0
): StationTemporalTelemetrySummary {
  const tv = resolveActiveTemporalView(bundle, frameIndex);
  const rawSnowLine =
    tv.telemetry.snowLineM ?? tv.telemetry.snowLineElevationM ?? null;
  const effectiveSnowLineM =
    tv.telemetry.showSnowLine &&
    rawSnowLine !== null &&
    Number.isFinite(rawSnowLine)
      ? rawSnowLine
      : null;

  return {
    temporalView: tv,
    precipitationMm: tv.telemetry.precipitation,
    precipProbabilityPct: Math.round(tv.telemetry.precipProbability),
    snowLineM: tv.telemetry.snowLineM,
    showSnowLine: tv.telemetry.showSnowLine,
    effectiveSnowLineM,
    freezingLevelM: tv.telemetry.freezingLevelM
  };
}

function buildDashboardWeatherApiUrl(loc: GeoLocation): string {
  const baseUrl = buildWeatherApiUrl(loc);
  const qIndex = baseUrl.indexOf("?");
  const pathPart = qIndex === -1 ? baseUrl : baseUrl.slice(0, qIndex);
  const qs = new URLSearchParams(qIndex === -1 ? "" : baseUrl.slice(qIndex + 1));

  if (loc.id?.trim() && !qs.has("id")) {
    qs.set("id", loc.id.trim());
  }
  if (loc.district?.trim() && !qs.has("district")) {
    qs.set("district", loc.district.trim());
  }
  if (loc.countryCode?.trim() && !qs.has("cc")) {
    qs.set("cc", loc.countryCode.trim().toUpperCase());
  }
  const pc = normalizeProvinceCode(loc.provinceCode);
  if (pc) {
    qs.set("pc", pc);
  }
  return `${pathPart}?${qs.toString()}`;
}

function resolveDashboardTierBadge(params: {
  provinceCode?: string | null;
  summaryTier?: CalibrationTier | null;
  engineTier?: AtmosCalibrationTierLabel | null;
}): {
  code: CalibrationTier | "GLOBAL";
  detail: string;
  className: string;
} | null {
  const pc = normalizeProvinceCode(params.provinceCode);
  const { summaryTier, engineTier } = params;

  if (
    pc === "TR-16" &&
    (summaryTier === "TIER_0_BURSA" ||
      engineTier === "BURSA_FROZEN_V5" ||
      (!summaryTier && !engineTier))
  ) {
    return {
      code: "TIER_0_BURSA",
      detail: "Dondurulmuş Referans v5",
      className: "border-emerald-400/35 bg-emerald-500/12 text-emerald-200"
    };
  }

  if (pc === "GLOBAL" || engineTier === "GLOBAL") {
    return {
      code: "GLOBAL",
      detail: "Küresel Hibrit NWP",
      className: "border-white/15 bg-white/[0.06] text-ink-secondary"
    };
  }

  if (
    summaryTier === "TIER_A_WMO" ||
    engineTier === "TIER_A_EMPIRICAL_WMO"
  ) {
    return {
      code: "TIER_A_WMO",
      detail: "Ampirik WMO + Kalman",
      className: "border-signal-sky/35 bg-signal-sky/12 text-sky-200"
    };
  }

  if (
    summaryTier === "TIER_B_DONOR_KALMAN" ||
    engineTier === "TIER_B_DONOR_ALARO"
  ) {
    return {
      code: "TIER_B_DONOR_KALMAN",
      detail: "Donör EMOS + Kalman",
      className: "border-indigo-400/35 bg-indigo-500/12 text-indigo-200"
    };
  }

  return null;
}

function resolveBundleWaterTelemetry(
  bundle: WeatherBundle,
  provinceCode?: string
): { label: string; tempC: number } | null {
  const pc = normalizeProvinceCode(provinceCode);
  const eng = bundle.hybrid?.engineMeta;
  if (
    eng?.waterBodyLabelTr &&
    eng.seaOrLakeTempC !== null &&
    eng.seaOrLakeTempC !== undefined &&
    Number.isFinite(eng.seaOrLakeTempC)
  ) {
    const safeLabel = sanitizeDashboardTextForProvince(eng.waterBodyLabelTr, pc);
    if (safeLabel) {
      return {
        label: safeLabel,
        tempC: eng.seaOrLakeTempC
      };
    }
  }
  const wb = bundle.provinceSummary?.activeWaterBodies?.find(
    (item) =>
      item.liveTempC !== null &&
      item.liveTempC !== undefined &&
      Number.isFinite(item.liveTempC)
  );
  if (wb && wb.liveTempC !== null && wb.liveTempC !== undefined) {
    const safeLabel = sanitizeDashboardTextForProvince(wb.labelTr, pc);
    if (safeLabel) {
      return {
        label: safeLabel,
        tempC: wb.liveTempC
      };
    }
  }
  if (
    pc === "TR-16" &&
    eng?.marmaraSstC !== null &&
    eng?.marmaraSstC !== undefined &&
    Number.isFinite(eng.marmaraSstC)
  ) {
    return {
      label: "Marmara Denizi",
      tempC: eng.marmaraSstC
    };
  }
  return null;
}

function collectVerificationStations(
  bundle: WeatherBundle,
  provinceCode?: string
): MetarObservation[] {
  const pc = normalizeProvinceCode(provinceCode);
  const rawList =
    Array.isArray(bundle.hybrid?.verification?.stations) &&
    bundle.hybrid.verification.stations.length > 0
      ? bundle.hybrid.verification.stations
      : bundle.hybrid?.verification?.station
        ? [bundle.hybrid.verification.station]
        : [];

  if (pc === "TR-16") {
    return rawList;
  }

  return rawList.filter((st) => {
    if (BURSA_EXCLUSIVE_LEAK_RE.test(st.icaoId)) return false;
    if (BURSA_EXCLUSIVE_LEAK_RE.test(st.stationName)) return false;
    if (
      !MARMARA_COASTAL_PROVINCE_CODES.has(pc ?? "") &&
      /marmara/i.test(st.stationName)
    ) {
      return false;
    }
    return true;
  });
}

function formatVerificationModeTr(
  mode: WeatherBundle["hybrid"]["verification"]["mode"],
  provinceCode?: string
): string {
  const pc = normalizeProvinceCode(provinceCode);
  if (mode === "live-mgm-mesh") {
    return pc === "GLOBAL" ? "Canlı METAR / SYNOP Ağı" : "Canlı MGM İstasyon Ağı";
  }
  if (mode === "live-station-48h") return "48s Canlı İstasyon Doğrulaması";
  if (mode === "live-station-24h") return "24s Canlı İstasyon Doğrulaması";
  return pc === "GLOBAL"
    ? "Küresel WMO Klimatolojik Kalibrasyon"
    : "WMO Klimatolojik Önsel Kalibrasyon";
}

function formatStationLocalClock(
  timezone: string | undefined,
  utcOffsetSeconds: number | undefined,
  nowMs: number
): string {
  const safeOffset =
    typeof utcOffsetSeconds === "number" && Number.isFinite(utcOffsetSeconds)
      ? utcOffsetSeconds
      : 0;
  const effectiveTz =
    timezone === "UTC" && safeOffset !== 0 ? undefined : timezone;
  try {
    return createFastZonedTimeResolver(effectiveTz, safeOffset).epochMsToLocalParts(
      nowMs
    ).hm;
  } catch {
    return "--:--";
  }
}

function stationAccentBorder(tv: ActiveTemporalView, isStaleCard: boolean): string {
  if (isStaleCard) return "border-t-signal-amber/55";
  if (tv.telemetry.isStorm || tv.stormChip.score >= 35) return "border-t-signal-amber/70";
  if (tv.telemetry.precipType !== "none") return "border-t-signal-sky/60";
  return "border-t-white/10";
}

function stationAmbientGlow(tv: ActiveTemporalView): string {
  if (tv.telemetry.isStorm || tv.stormChip.score >= 50) {
    return "radial-gradient(280px circle at 85% 0%, rgba(245, 158, 11, 0.16), transparent 70%)";
  }
  if (tv.telemetry.precipType === "snow" || tv.telemetry.temperature <= 1) {
    return "radial-gradient(280px circle at 85% 0%, rgba(186, 230, 253, 0.16), transparent 70%)";
  }
  if (tv.telemetry.precipType === "rain") {
    return "radial-gradient(280px circle at 85% 0%, rgba(56, 189, 248, 0.16), transparent 70%)";
  }
  if (tv.telemetry.solarElevationDeg > 4 && tv.telemetry.cloudCover < 65) {
    return "radial-gradient(280px circle at 85% 0%, rgba(251, 191, 36, 0.15), transparent 70%)";
  }
  if (tv.telemetry.solarElevationDeg < -4) {
    return "radial-gradient(280px circle at 85% 0%, rgba(129, 140, 248, 0.14), transparent 70%)";
  }
  return "radial-gradient(280px circle at 85% 0%, rgba(148, 163, 184, 0.10), transparent 70%)";
}

function MiniSpark({ temps, id }: { temps: number[]; id: string }) {
  if (temps.length < 2) return null;
  const min = Math.min(...temps) - 1;
  const max = Math.max(...temps) + 1;
  const span = Math.max(1, max - min);
  const w = 132;
  const h = 34;
  const step = w / (temps.length - 1);
  const pts = temps.map((t, i) => ({
    x: i * step,
    y: h - 5 - ((t - min) / span) * (h - 10)
  }));

  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const midX = ((prev.x + curr.x) / 2).toFixed(1);
    d += ` Q${prev.x.toFixed(1)},${prev.y.toFixed(1)} ${midX},${((prev.y + curr.y) / 2).toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L${last.x.toFixed(1)},${last.y.toFixed(1)}`;
  const area = `${d} L${w},${h} L0,${h} Z`;
  const gradId = `spark-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-9 w-24 sm:w-32 shrink-0 overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="var(--atmos-accent)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--atmos-accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradId})`} />
      <path
        d={d}
        fill="none"
        stroke="var(--atmos-accent)"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={last.x}
        cy={last.y}
        r="2.6"
        fill="#f8fbff"
        stroke="var(--atmos-accent)"
        strokeWidth="1.4"
      />
    </svg>
  );
}

function getMetricMeta(metric: AlertMetric, unit: UnitSystem): { label: string; unit: string } {
  if (metric === "temperature") {
    return { label: "Sıcaklık", unit: unit === "imperial" ? "°F" : "°C" };
  }
  if (metric === "windSpeed") {
    return { label: "Rüzgar", unit: unit === "imperial" ? " mph" : " km/s" };
  }
  if (metric === "precipProbability") {
    return { label: "Yağış Olasılığı", unit: "%" };
  }
  return { label: "Hava Kalitesi (EAQI)", unit: "" };
}

export function normalizeName(value: string | undefined | null): string {
  return (value ?? "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/\s+/g, " ");
}

/**
 * Tüm eşleşme kademelerinde (ID, koordinat+rakım, şehir adı ve activeBundle yedeği)
 * il kodu, 65 m dikey rakım bariyeri, küratörlü alt-istasyon ID'si ve komşu ilçe
 * (`Kadıköy` vs `Üsküdar`, `Kayseri 1054 m` vs `Erciyes 2215 m`, `Bursa 100 m` vs `Uludağ 1850 m`)
 * izolasyonunu zorlayan ortak uyumluluk kalkanı.
 */
function isAlertRuleCompatibleWithCandidate(
  rule: WeatherAlertRule,
  candLoc: GeoLocation,
  candBundle: WeatherBundle,
  rulePc?: string
): boolean {
  const extRule = rule as ProvinceAwareAlertRule;
  const candPc = resolveLocationProvinceCode(candLoc, candBundle);
  if (hasProvinceConflict(rulePc, candPc)) {
    return false;
  }

  const candElev = candLoc.elevation ?? candBundle.location.elevation;
  if (hasElevationConflict(rule.elevation, candElev)) {
    return false;
  }

  const canonRuleId = canonicalizeCuratedTrId(rule.cityId);
  const canonCandId =
    canonicalizeCuratedTrId(candLoc.id) ??
    canonicalizeCuratedTrId(candBundle.location.id);
  if (canonRuleId && canonCandId && canonRuleId !== canonCandId) {
    return false;
  }

  const ruleDistrictNorm = normalizeName(extRule.district);
  const candDistrictNorm = normalizeName(
    candLoc.district ?? candBundle.location.district
  );
  if (
    ruleDistrictNorm &&
    candDistrictNorm &&
    ruleDistrictNorm !== candDistrictNorm &&
    !(canonRuleId === "bursa-tr" && canonCandId === "bursa-tr")
  ) {
    return false;
  }

  const candProvNameNorm = normalizeName(
    candBundle.provinceSummary?.provinceName ??
      candBundle.hybrid?.engineMeta?.provinceName
  );
  const ruleIsProvinceCenter = isProvinceCenterRuleIdentity(
    rule,
    candProvNameNorm
  );
  const ruleNameNorm = normalizeName(rule.cityName);
  const candNameNorm = normalizeName(candLoc.name || candBundle.location.name);

  if (
    !ruleIsProvinceCenter &&
    !isSyntheticPinStationId(rule.cityId) &&
    !isSyntheticPinStationId(candLoc.id)
  ) {
    if (candDistrictNorm && ruleNameNorm && candDistrictNorm !== ruleNameNorm) {
      return false;
    }
    if (
      ruleNameNorm &&
      candNameNorm &&
      ruleNameNorm !== candNameNorm &&
      rule.cityId !== candLoc.id &&
      rule.cityId !== candBundle.location.id
    ) {
      return false;
    }
  }

  if (
    ruleDistrictNorm &&
    !isSyntheticPinStationId(candLoc.id) &&
    candNameNorm &&
    candNameNorm !== ruleDistrictNorm &&
    (!candProvNameNorm || candNameNorm !== candProvNameNorm)
  ) {
    return false;
  }

  return true;
}

/**
 * 3 kademeli kırılmaz ve il/ilçe/rakım izoleli alarm-istasyon eşleştiricisi:
 * 1) `rule.cityId === c.id` (+ rakım, il kodu, küratörlü ID ve ilçe çatışma kilidi)
 * 2) `rule.lat !== undefined && areLocationsEquivalent(rule, c)` (+ il/ilçe/rakım çatışma kilidi)
 * 3) `normalizeName(rule.cityName) === normalizeName(c.name)` (+ sesteş ilçeler ve dikey rakım kilidi)
 * Eşleşme favorilerde henüz yoksa `activeBundle` üzerinden de aynı 3 kademeyi dener.
 */
export function resolveBundleForAlertRule(
  rule: WeatherAlertRule,
  favorites: GeoLocation[],
  bundlesMap: Record<string, WeatherBundle>,
  activeBundle: WeatherBundle | null
): WeatherBundle | undefined {
  const rulePc =
    normalizeProvinceCode((rule as ProvinceAwareAlertRule).provinceCode) ??
    inferProvinceCodeFromStationId(rule.cityId);

  // Kademe 1: Doğrudan ID eşleşmesi
  const directFav = favorites.find((c) => rule.cityId === c.id);
  if (directFav && bundlesMap[directFav.id]) {
    const cand = bundlesMap[directFav.id];
    if (isAlertRuleCompatibleWithCandidate(rule, directFav, cand, rulePc)) {
      return cand;
    }
  }
  if (bundlesMap[rule.cityId]) {
    const cand = bundlesMap[rule.cityId];
    if (isAlertRuleCompatibleWithCandidate(rule, cand.location, cand, rulePc)) {
      return cand;
    }
  }

  // Kademe 2: Koordinat + rakım (< 65m) eşdeğerliği + il/ilçe uyumu
  if (
    rule.lat !== undefined &&
    rule.lon !== undefined &&
    Number.isFinite(rule.lat) &&
    Number.isFinite(rule.lon)
  ) {
    const ruleGeo = {
      id: rule.cityId,
      lat: rule.lat,
      lon: rule.lon,
      elevation: rule.elevation
    };
    const coordFav = favorites.find((c) => {
      const cand = bundlesMap[c.id];
      if (!cand) return false;
      if (!isAlertRuleCompatibleWithCandidate(rule, c, cand, rulePc)) {
        return false;
      }
      return areLocationsEquivalent(ruleGeo, c);
    });
    if (coordFav && bundlesMap[coordFav.id]) {
      return bundlesMap[coordFav.id];
    }
    for (const candidate of Object.values(bundlesMap)) {
      if (
        !isAlertRuleCompatibleWithCandidate(
          rule,
          candidate.location,
          candidate,
          rulePc
        )
      ) {
        continue;
      }
      if (areLocationsEquivalent(ruleGeo, candidate.location)) {
        return candidate;
      }
    }
  }

  // Kademe 3: Normalize şehir/ilçe adı eşleşmesi (farklı il/rakım/ilçeleri asla birbirine karıştırmaz)
  const targetName = normalizeName(rule.cityName);
  if (targetName) {
    const nameFav = favorites.find((c) => {
      const cand = bundlesMap[c.id];
      if (!cand) return false;
      if (!isAlertRuleCompatibleWithCandidate(rule, c, cand, rulePc)) {
        return false;
      }
      return normalizeName(c.name) === targetName;
    });
    if (nameFav && bundlesMap[nameFav.id]) {
      return bundlesMap[nameFav.id];
    }
    for (const candidate of Object.values(bundlesMap)) {
      if (
        !isAlertRuleCompatibleWithCandidate(
          rule,
          candidate.location,
          candidate,
          rulePc
        )
      ) {
        continue;
      }
      if (normalizeName(candidate.location.name) === targetName) {
        return candidate;
      }
    }
  }

  // Aktif bağlam paketi yedeği (istasyon favorilerden silinmiş veya henüz eklenmemiş ama aktif seçiliyse)
  if (
    activeBundle &&
    isAlertRuleCompatibleWithCandidate(
      rule,
      activeBundle.location,
      activeBundle,
      rulePc
    )
  ) {
    if (activeBundle.location.id === rule.cityId) {
      return activeBundle;
    }
    if (
      rule.lat !== undefined &&
      rule.lon !== undefined &&
      areLocationsEquivalent(
        {
          id: rule.cityId,
          lat: rule.lat,
          lon: rule.lon,
          elevation: rule.elevation
        },
        activeBundle.location
      )
    ) {
      return activeBundle;
    }
    if (targetName && normalizeName(activeBundle.location.name) === targetName) {
      return activeBundle;
    }
  }

  return undefined;
}

export function getSmartDefaultThreshold(
  metric: AlertMetric,
  operator: ">" | "<",
  unit: UnitSystem
): number {
  if (metric === "temperature") {
    if (operator === "<") {
      return unit === "imperial" ? 32 : 0;
    }
    return unit === "imperial" ? 86 : 30;
  }
  if (metric === "windSpeed") {
    if (operator === "<") {
      return unit === "imperial" ? 6 : 10;
    }
    return unit === "imperial" ? 28 : 45;
  }
  if (metric === "precipProbability") {
    return operator === "<" ? 20 : 70;
  }
  return operator === "<" ? 25 : 60;
}

/**
 * Negatif ve ondalıklı don eşiği (`"-0.4"`, `"-0,4"`, `"-18.5"`, geçici `"-"`) ayrıştırıcısı.
 * Yazım esnasındaki geçici `"-"` veya `"-0,"` dizgelerini 0'a zorlamaz; nokta/virgül ve
 * Unicode eksi (`−`) işaretlerini kayıpsız IEEE-754 sayısına çevirir.
 */
export function parseAlertThresholdInput(raw: string): ParsedAlertThresholdInput {
  const normalizedText = raw
    .trim()
    .replace(/[−–—]/g, "-")
    .replace(/,/g, ".");
  const isTransientIncomplete =
    normalizedText === "-" ||
    normalizedText === "+" ||
    normalizedText === "." ||
    normalizedText === "-." ||
    normalizedText === "+.";

  if (
    normalizedText === "" ||
    isTransientIncomplete ||
    !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalizedText)
  ) {
    return {
      normalizedText,
      numericValue: Number.NaN,
      isTransientIncomplete
    };
  }

  const parsed = Number(normalizedText);
  return {
    normalizedText,
    numericValue: parsed === 0 ? 0 : parsed,
    isTransientIncomplete: false
  };
}

/**
 * Aktif veya seçili konum için tam kimlikli (`id`, `name`, `lat`, `lon`, `elevation`,
 * `district`, `provinceCode`) uyarı kuralı yükü üreticisi.
 */
export function buildAlertRulePayload(params: {
  location: GeoLocation;
  bundle?: WeatherBundle | null;
  metric: AlertMetric;
  operator: ">" | "<";
  rawNumericInput: number;
  unit: UnitSystem;
}): Omit<ProvinceAwareAlertRule, "id"> {
  const { location, bundle, metric, operator, rawNumericInput, unit } = params;
  const canonicalCity = canonicalizeStationIdentity(location);
  const resolvedElevation =
    location.elevation ?? bundle?.location.elevation ?? canonicalCity.elevation;
  const resolvedDistrict = (
    location.district ?? bundle?.location.district
  )?.trim();
  const resolvedProvinceCode = resolveLocationProvinceCode(location, bundle);
  const cleanNumericInput = rawNumericInput === 0 ? 0 : rawNumericInput;

  return {
    cityId: location.id,
    cityName: location.name,
    lat: location.lat,
    lon: location.lon,
    ...(resolvedElevation !== undefined && Number.isFinite(resolvedElevation)
      ? { elevation: Math.round(resolvedElevation) }
      : {}),
    ...(resolvedDistrict ? { district: resolvedDistrict } : {}),
    ...(resolvedProvinceCode ? { provinceCode: resolvedProvinceCode } : {}),
    metric,
    operator,
    threshold: toMetricThreshold(metric, cleanNumericInput, unit),
    sourceUnit: unit,
    sourceValue: cleanNumericInput,
    enabled: true
  };
}

/**
 * Kayıpsız tam IEEE-754 metrik eşik dönüşümü (ara yuvarlama YOK!):
 * Örn: 76°F -> 24.444444444444443°C, -0.4°C -> -0.4°C, -18.5°F -> -28.055555555555557°C
 */
export function toMetricThreshold(
  metric: AlertMetric,
  rawNumericInput: number,
  unit: UnitSystem
): number {
  const cleanInput = rawNumericInput === 0 ? 0 : rawNumericInput;
  if (unit === "imperial") {
    if (metric === "temperature") {
      const c = ((cleanInput - 32) * 5) / 9;
      return c === 0 ? 0 : c;
    }
    if (metric === "windSpeed") {
      return cleanInput / MPH_PER_KMH;
    }
  }
  return cleanInput;
}

function convertMetricScalarToDisplay(
  metric: AlertMetric,
  metricValue: number,
  unit: UnitSystem
): number {
  if (unit === "imperial") {
    if (metric === "temperature") {
      return (metricValue * 9) / 5 + 32;
    }
    if (metric === "windSpeed") {
      return metricValue * MPH_PER_KMH;
    }
  }
  return metricValue;
}

function roundSingleStep(value: number, decimals: number): number {
  const factor = 10 ** Math.max(0, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

function resolveAlertRuleDecimals(rule: WeatherAlertRule): number {
  if (rule.metric !== "temperature") return 0;
  if (rule.sourceValue !== undefined && Number.isFinite(rule.sourceValue)) {
    if (Math.abs(rule.sourceValue - Math.round(rule.sourceValue)) <= 1e-6) {
      return 0;
    }
    if (
      Math.abs(rule.sourceValue * 10 - Math.round(rule.sourceValue * 10)) <=
      1e-6
    ) {
      return 1;
    }
    return 2;
  }
  const reconstructedSource =
    rule.sourceUnit === "imperial"
      ? convertMetricScalarToDisplay("temperature", rule.threshold, "imperial")
      : rule.threshold;
  return Math.abs(reconstructedSource - Math.round(reconstructedSource)) > 1e-6
    ? 1
    : 0;
}

export function toDisplayRuleThreshold(
  rule: WeatherAlertRule,
  unit: UnitSystem
): number {
  const decimals = resolveAlertRuleDecimals(rule);
  const rawDisplay =
    rule.sourceUnit === unit &&
    rule.sourceValue !== undefined &&
    Number.isFinite(rule.sourceValue)
      ? rule.sourceValue
      : convertMetricScalarToDisplay(rule.metric, rule.threshold, unit);
  return roundSingleStep(rawDisplay, decimals);
}

/**
 * Sıfır-sapmalı görüntü uzayı değerlendirmesi:
 * Hem `currentDisplayVal` hem `thresholdDisplayVal` aynı tek adımlı yuvarlamadan geçer;
 * böylece `6 mph > 6 mph` veya `-0.4°C < -0.4°C` paradoksu %100 imkânsızdır.
 */
export function evaluateRule(
  rule: WeatherAlertRule,
  bundle: WeatherBundle | undefined,
  unit: UnitSystem,
  precomputedTemporalView?: ActiveTemporalView
): { triggered: boolean; currentVal: number | null; displayThreshold: number } {
  const decimals = resolveAlertRuleDecimals(rule);
  const thresholdDisplayVal = toDisplayRuleThreshold(rule, unit);

  if (!bundle) {
    return { triggered: false, currentVal: null, displayThreshold: thresholdDisplayVal };
  }

  const tv = precomputedTemporalView ?? resolveActiveTemporalView(bundle, 0);
  let rawMetricVal = 0;
  if (rule.metric === "temperature") {
    rawMetricVal = tv.telemetry.temperature;
  } else if (rule.metric === "windSpeed") {
    rawMetricVal = tv.telemetry.windSpeed;
  } else if (rule.metric === "precipProbability") {
    rawMetricVal = tv.telemetry.precipProbability;
  } else {
    rawMetricVal = bundle.airQuality.europeanAqi;
  }

  const rawCurrentDisplay = convertMetricScalarToDisplay(rule.metric, rawMetricVal, unit);
  const currentDisplayVal = roundSingleStep(rawCurrentDisplay, decimals);

  if (!rule.enabled) {
    return {
      triggered: false,
      currentVal: currentDisplayVal,
      displayThreshold: thresholdDisplayVal
    };
  }

  const triggered =
    rule.operator === ">"
      ? currentDisplayVal > thresholdDisplayVal
      : currentDisplayVal < thresholdDisplayVal;

  return {
    triggered,
    currentVal: currentDisplayVal,
    displayThreshold: thresholdDisplayVal
  };
}

function mergeStationIntoBundle(data: WeatherBundle, loc: GeoLocation): WeatherBundle {
  const resolvedProvinceCode =
    normalizeProvinceCode(loc.provinceCode) ??
    normalizeProvinceCode(data.location.provinceCode) ??
    normalizeProvinceCode(data.provinceSummary?.provinceCode) ??
    normalizeProvinceCode(data.hybrid?.engineMeta?.provinceCode);

  return {
    ...data,
    location: {
      ...data.location,
      ...loc,
      admin1: loc.admin1 ?? data.location.admin1,
      district: loc.district ?? data.location.district,
      countryCode: loc.countryCode ?? data.location.countryCode,
      ...(resolvedProvinceCode ? { provinceCode: resolvedProvinceCode } : {}),
      elevation: loc.elevation ?? data.location.elevation,
      timezone: data.location.timezone ?? loc.timezone
    }
  };
}

export default function DashboardView() {
  const router = useRouter();
  const {
    bundle: activeContextBundle,
    activeLocation,
    favorites,
    addFavorite,
    removeFavorite,
    setActiveLocation,
    syncExternalBundle,
    alerts,
    addAlert,
    removeAlert,
    toggleAlert,
    unit
  } = useWeatherData();
  const { frameIndex } = useWeatherScrub();
  const { recoveryCount, isOffline } = useWeatherStatus();

  const [cityBundles, setCityBundles] = useState<Record<string, WeatherBundle>>({});
  const [failedCities, setFailedCities] = useState<Record<string, string>>({});
  const [loadingIds, setLoadingIds] = useState<Set<string>>(() => new Set());
  const [loadingMap, setLoadingMap] = useState(false);
  const [showAlertForm, setShowAlertForm] = useState(false);
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());

  const mountedRef = useRef(true);
  const inFlightCountRef = useRef(0);
  const cityAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const bundlesRef = useRef<Record<string, WeatherBundle>>({});
  const favoritesRef = useRef<GeoLocation[]>(favorites);
  const activeContextBundleRef = useRef<WeatherBundle | null>(activeContextBundle);
  const activeLocationRef = useRef<GeoLocation>(activeLocation);
  const isOfflineRef = useRef<boolean>(isOffline);

  useEffect(() => {
    bundlesRef.current = cityBundles;
  }, [cityBundles]);

  useEffect(() => {
    favoritesRef.current = favorites;
  }, [favorites]);

  useEffect(() => {
    activeContextBundleRef.current = activeContextBundle;
  }, [activeContextBundle]);

  useEffect(() => {
    activeLocationRef.current = activeLocation;
  }, [activeLocation]);

  useEffect(() => {
    isOfflineRef.current = isOffline;
  }, [isOffline]);

  // Unmount anında açık tüm ağ isteklerini iptal et
  useEffect(() => {
    mountedRef.current = true;
    const abortMap = cityAbortMapRef.current;
    return () => {
      mountedRef.current = false;
      for (const ctrl of abortMap.values()) {
        ctrl.abort();
      }
      abortMap.clear();
      inFlightCountRef.current = 0;
    };
  }, []);

  // Sayfa görünürken 30 saniyede bir canlı yerel duvar saatini ilerlet
  useEffect(() => {
    const tick = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      setClockNowMs(Date.now());
    };
    const timer = window.setInterval(tick, 30_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        setClockNowMs(Date.now());
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Favoriden silinen istasyonun devam eden isteğini iptal et ve hata/önbellek haritasından anında temizle
  useEffect(() => {
    const activeIds = new Set(favorites.map((f) => f.id));

    for (const [cityId, ctrl] of cityAbortMapRef.current.entries()) {
      if (!activeIds.has(cityId)) {
        ctrl.abort();
        cityAbortMapRef.current.delete(cityId);
      }
    }

    queueMicrotask(() => {
      setFailedCities((prev) => {
        const keys = Object.keys(prev);
        if (keys.every((k) => activeIds.has(k))) return prev;
        const next: Record<string, string> = {};
        for (const k of keys) {
          if (activeIds.has(k)) next[k] = prev[k];
        }
        return next;
      });

      setCityBundles((prev) => {
        const keys = Object.keys(prev);
        if (keys.every((k) => activeIds.has(k))) return prev;
        const next: Record<string, WeatherBundle> = {};
        for (const k of keys) {
          if (activeIds.has(k)) next[k] = prev[k];
        }
        bundlesRef.current = next;
        return next;
      });
    });
  }, [favorites]);

  // İleri Yön Senkronu: WeatherContext'teki aktif istasyon güncellendiğinde yalnızca aynı il/ilçe/rakımdaki kartı güncelle
  useEffect(() => {
    if (!activeContextBundle) return;
    const matchedFavs = favorites.filter((c) =>
      areStationsIsolatedEquivalent(
        c,
        activeContextBundle.location,
        bundlesRef.current[c.id],
        activeContextBundle
      )
    );
    if (matchedFavs.length === 0) return;

    queueMicrotask(() => {
      setCityBundles((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const fav of matchedFavs) {
          const cur = prev[fav.id];
          if (
            !cur ||
            cur.fetchedAt !== activeContextBundle.fetchedAt ||
            cur.current.time !== activeContextBundle.current.time ||
            cur.current.temperature !== activeContextBundle.current.temperature ||
            cur.freshness?.status !== activeContextBundle.freshness?.status
          ) {
            next[fav.id] = mergeStationIntoBundle(activeContextBundle, fav);
            changed = true;
          }
        }
        if (!changed) return prev;
        bundlesRef.current = next;
        return next;
      });

      setFailedCities((prev) => {
        const hasFailedMatch = matchedFavs.some((f) => f.id in prev);
        if (!hasFailedMatch) return prev;
        const next = { ...prev };
        for (const fav of matchedFavs) {
          delete next[fav.id];
        }
        return next;
      });
    });
  }, [activeContextBundle, favorites]);

  // Aktif seçili ilin doğrulanmış paketi (başka ilin veya rakımın verisi asla karışmaz)
  const activeVerifiedBundle = useMemo(() => {
    if (
      activeContextBundle &&
      areStationsIsolatedEquivalent(
        activeContextBundle.location,
        activeLocation,
        activeContextBundle,
        null
      )
    ) {
      return activeContextBundle;
    }
    for (const fav of favorites) {
      const cand = cityBundles[fav.id];
      if (
        cand &&
        areStationsIsolatedEquivalent(fav, activeLocation, cand, null)
      ) {
        return cand;
      }
    }
    return null;
  }, [activeContextBundle, activeLocation, favorites, cityBundles]);

  const activeProvinceCode = useMemo(
    () => resolveLocationProvinceCode(activeLocation, activeVerifiedBundle),
    [activeLocation, activeVerifiedBundle]
  );

  // Aktif konum favorilerde henüz yoksa bile hem kart ızgarasında hem uyarı istasyon seçicisinde ilk sırada yer alır
  const displayedStations = useMemo<GeoLocation[]>(() => {
    const alreadyInFavorites = favorites.some((fav) =>
      areStationsIsolatedEquivalent(
        fav,
        activeLocation,
        cityBundles[fav.id],
        activeVerifiedBundle
      )
    );
    if (alreadyInFavorites) {
      return favorites;
    }
    return [activeLocation, ...favorites];
  }, [favorites, activeLocation, cityBundles, activeVerifiedBundle]);

  // SSR ve istemci için birleştirilmiş, il/ilçe/rakım izoleli paket haritası
  const effectiveBundlesByCityId = useMemo<Record<string, WeatherBundle>>(() => {
    const merged: Record<string, WeatherBundle> = { ...cityBundles };
    if (activeVerifiedBundle) {
      for (const station of displayedStations) {
        if (
          !merged[station.id] &&
          areStationsIsolatedEquivalent(
            station,
            activeLocation,
            activeVerifiedBundle,
            activeVerifiedBundle
          )
        ) {
          merged[station.id] = mergeStationIntoBundle(
            activeVerifiedBundle,
            station
          );
        }
      }
    }
    return merged;
  }, [cityBundles, activeVerifiedBundle, displayedStations, activeLocation]);

  // Yeni eşik form state (metin tamponlu, negatif / ondalık dostu)
  const [alertCityId, setAlertCityId] = useState(
    activeLocation?.id ?? favorites[0]?.id ?? ""
  );
  const [alertMetric, setAlertMetric] = useState<AlertMetric>("windSpeed");
  const [alertOperator, setAlertOperator] = useState<">" | "<">(">");
  const [thresholdInput, setThresholdInput] = useState<string>(() =>
    String(getSmartDefaultThreshold("windSpeed", ">", unit))
  );
  const [isCustomThreshold, setIsCustomThreshold] = useState(false);
  const [thresholdError, setThresholdError] = useState<string | null>(null);
  const prevUnitRef = useRef<UnitSystem>(unit);
  const prevActiveLocIdRef = useRef<string>(activeLocation.id);

  useEffect(() => {
    if (prevActiveLocIdRef.current === activeLocation.id) return;
    prevActiveLocIdRef.current = activeLocation.id;
    if (!showAlertForm) {
      queueMicrotask(() => {
        setAlertCityId(activeLocation.id);
      });
    }
  }, [activeLocation.id, showAlertForm]);

  useEffect(() => {
    if (prevUnitRef.current === unit) return;
    prevUnitRef.current = unit;
    if (!isCustomThreshold) {
      queueMicrotask(() => {
        setThresholdInput(String(getSmartDefaultThreshold(alertMetric, alertOperator, unit)));
      });
    }
  }, [unit, alertMetric, alertOperator, isCustomThreshold]);

  const effectiveAlertCityId = useMemo(() => {
    if (displayedStations.some((c) => c.id === alertCityId)) {
      return alertCityId;
    }
    const activeMatch = displayedStations.find((c) =>
      areStationsIsolatedEquivalent(
        c,
        activeLocation,
        effectiveBundlesByCityId[c.id],
        activeVerifiedBundle
      )
    );
    return activeMatch?.id ?? displayedStations[0]?.id ?? "";
  }, [
    displayedStations,
    alertCityId,
    activeLocation,
    effectiveBundlesByCityId,
    activeVerifiedBundle
  ]);

  // Kilitlenmeyen (deadlock-free) ve il-izoleli istasyon yükleyici
  const fetchCityList = useCallback(
    async (list: GeoLocation[], forceAll = false) => {
      if (!mountedRef.current || list.length === 0) {
        if (mountedRef.current) {
          setLoadingMap(inFlightCountRef.current > 0);
        }
        return;
      }

      const nowMs = Date.now();
      const ctxBundle = activeContextBundleRef.current;
      const offlineNow = isOfflineRef.current;
      const hydratedSeed: Record<string, WeatherBundle> = {};

      for (const loc of list) {
        if (!forceAll && bundlesRef.current[loc.id]) continue;
        if (
          !forceAll &&
          ctxBundle &&
          areStationsIsolatedEquivalent(ctxBundle.location, loc, ctxBundle, null)
        ) {
          hydratedSeed[loc.id] = mergeStationIntoBundle(ctxBundle, loc);
          continue;
        }
        if (!forceAll) {
          const syncHit = readCachedWeatherBundleSync(loc, nowMs, {
            forceStale: offlineNow,
            silentRevalidate: !offlineNow
          });
          if (
            syncHit &&
            areStationsIsolatedEquivalent(syncHit.location, loc, syncHit, null)
          ) {
            hydratedSeed[loc.id] = mergeStationIntoBundle(syncHit, loc);
          }
        }
      }

      if (Object.keys(hydratedSeed).length > 0 && mountedRef.current) {
        setCityBundles((prev) => {
          const next = { ...prev, ...hydratedSeed };
          bundlesRef.current = next;
          return next;
        });
        setFailedCities((prev) => {
          const hasAny = Object.keys(hydratedSeed).some((id) => id in prev);
          if (!hasAny) return prev;
          const next = { ...prev };
          for (const id of Object.keys(hydratedSeed)) {
            delete next[id];
          }
          return next;
        });
      }

      const toFetch = list.filter((loc) => {
        if (forceAll) return true;
        if (cityAbortMapRef.current.has(loc.id)) return false;
        const cur = hydratedSeed[loc.id] ?? bundlesRef.current[loc.id];
        if (!cur) return true;
        return (cur.freshness?.status ?? "live") !== "live";
      });

      if (toFetch.length === 0) {
        if (mountedRef.current) {
          setLoadingMap(inFlightCountRef.current > 0);
        }
        return;
      }

      const CONCURRENCY = 2;
      let cursor = 0;

      const worker = async () => {
        while (cursor < toFetch.length) {
          if (!mountedRef.current) return;
          const loc = toFetch[cursor++];

          if (forceAll) {
            const existingCtrl = cityAbortMapRef.current.get(loc.id);
            if (existingCtrl) {
              existingCtrl.abort();
              cityAbortMapRef.current.delete(loc.id);
            }
          } else if (cityAbortMapRef.current.has(loc.id)) {
            continue;
          }

          const controller = new AbortController();
          cityAbortMapRef.current.set(loc.id, controller);
          inFlightCountRef.current += 1;

          if (mountedRef.current) {
            setLoadingMap(true);
            setLoadingIds((prev) => {
              if (prev.has(loc.id)) return prev;
              const next = new Set(prev);
              next.add(loc.id);
              return next;
            });
          }

          try {
            const res = await fetch(buildDashboardWeatherApiUrl(loc), {
              signal: controller.signal,
              cache: forceAll ? "no-store" : "default"
            });
            if (controller.signal.aborted || !mountedRef.current) return;
            if (!res.ok) {
              const errBody = await res.json().catch(() => null);
              throw new Error(errBody?.error ?? `HTTP ${res.status}`);
            }

            const data: WeatherBundle = await res.json();
            if (controller.signal.aborted || !mountedRef.current) return;

            const reqPc = resolveLocationProvinceCode(loc, null);
            const resPc = resolveLocationProvinceCode(data.location, data);
            if (hasProvinceConflict(reqPc, resPc)) {
              throw new Error(`İl kodu uyuşmazlığı (${reqPc} vs ${resPc})`);
            }

            const isStillFavorite = favoritesRef.current.some((f) => f.id === loc.id);
            const merged = mergeStationIntoBundle(data, loc);

            if ((merged.freshness?.status ?? "live") === "live") {
              writeCachedWeatherBundle(merged);
            }

            if (isStillFavorite) {
              setCityBundles((prev) => {
                const next = { ...prev, [loc.id]: merged };
                bundlesRef.current = next;
                return next;
              });
              setFailedCities((prev) => {
                if (!(loc.id in prev)) return prev;
                const next = { ...prev };
                delete next[loc.id];
                return next;
              });
            }

            // Ters Yön Senkronu: Yenilenen kart aktif istasyonla aynı il ve koordinattaysa WeatherContext'e taze paketi aktar
            if (
              areStationsIsolatedEquivalent(
                loc,
                activeLocationRef.current,
                merged,
                activeContextBundleRef.current
              )
            ) {
              syncExternalBundle(merged);
            }
          } catch (err) {
            if (
              controller.signal.aborted ||
              !mountedRef.current ||
              (err instanceof Error && err.name === "AbortError")
            ) {
              return;
            }

            const isStillFavorite = favoritesRef.current.some((f) => f.id === loc.id);
            if (!isStillFavorite) return;

            const errText = err instanceof Error ? err.message : "Bağlantı hatası";
            const existing = bundlesRef.current[loc.id];

            if (existing) {
              const reanchored = reanchorWeatherBundleToNow(
                existing,
                Date.now(),
                {
                  status: "stale",
                  sourceTier:
                    existing.freshness?.sourceTier === "live"
                      ? "client-cache"
                      : (existing.freshness?.sourceTier ?? "client-cache"),
                  cachedAtMs:
                    existing.freshness?.cachedAtMs ??
                    Date.parse(existing.fetchedAt),
                  staleReason: errText,
                  modelsRespondedCount: existing.hybrid.activeModels.length
                }
              );
              setCityBundles((prev) => {
                const next = { ...prev, [loc.id]: reanchored };
                bundlesRef.current = next;
                return next;
              });
            } else {
              const idbFallback = await readCachedWeatherBundleAsync(
                loc,
                Date.now(),
                { forceStale: true, staleReason: errText }
              );
              if (controller.signal.aborted || !mountedRef.current) return;
              if (!favoritesRef.current.some((f) => f.id === loc.id)) return;

              if (
                idbFallback &&
                areStationsIsolatedEquivalent(
                  idbFallback.location,
                  loc,
                  idbFallback,
                  null
                )
              ) {
                const mergedFallback = mergeStationIntoBundle(idbFallback, loc);
                setCityBundles((prev) => {
                  const next = { ...prev, [loc.id]: mergedFallback };
                  bundlesRef.current = next;
                  return next;
                });
                setFailedCities((prev) => {
                  if (!(loc.id in prev)) return prev;
                  const next = { ...prev };
                  delete next[loc.id];
                  return next;
                });
              } else {
                setFailedCities((prev) => ({ ...prev, [loc.id]: errText }));
              }
            }
          } finally {
            if (cityAbortMapRef.current.get(loc.id) === controller) {
              cityAbortMapRef.current.delete(loc.id);
            }
            inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
            if (mountedRef.current) {
              setLoadingIds((prev) => {
                if (!prev.has(loc.id)) return prev;
                const next = new Set(prev);
                next.delete(loc.id);
                return next;
              });
              setLoadingMap(inFlightCountRef.current > 0);
            }
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, () =>
          worker()
        )
      );
    },
    [syncExternalBundle]
  );

  // Favoriler değiştiğinde yeni istasyonları yükle
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void fetchCityList(favorites, false);
    });
    return () => {
      cancelled = true;
    };
  }, [favorites, fetchCityList]);

  // Canlı bağlantı kurtarıldığında tüm istasyonları tazele
  useEffect(() => {
    if (recoveryCount <= 0) return;
    queueMicrotask(() => {
      void fetchCityList(favoritesRef.current, true);
    });
  }, [recoveryCount, fetchCityList]);

  // Küresel `ATMOS_REFRESH_ALL_EVENT` olayını dinleyerek tüm favorileri tazele
  useEffect(() => {
    const onRefreshAll = () => {
      void fetchCityList(favoritesRef.current, true);
    };
    window.addEventListener(ATMOS_REFRESH_ALL_EVENT, onRefreshAll);
    return () => {
      window.removeEventListener(ATMOS_REFRESH_ALL_EVENT, onRefreshAll);
    };
  }, [fetchCityList]);

  const hasImpairedStation = useMemo(
    () =>
      Object.keys(failedCities).length > 0 ||
      Object.values(cityBundles).some(
        (b) => (b.freshness?.status ?? "live") !== "live"
      ),
    [cityBundles, failedCities]
  );

  useEffect(() => {
    if (isOffline || !hasImpairedStation || loadingMap) return;
    const timer = window.setTimeout(() => {
      const targetCities = favoritesRef.current.filter((c) => {
        const b = bundlesRef.current[c.id];
        return !b || (b.freshness?.status ?? "live") !== "live";
      });
      if (targetCities.length > 0) {
        void fetchCityList(targetCities, true);
      }
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [isOffline, hasImpairedStation, loadingMap, fetchCityList]);

  const activeProvinceOverview = useMemo(() => {
    if (!activeVerifiedBundle) return null;
    const provinceCode = resolveLocationProvinceCode(
      activeLocation,
      activeVerifiedBundle
    );
    const isBursa = provinceCode === "TR-16";
    const isGlobal = provinceCode === "GLOBAL";
    const rawProvinceName =
      activeVerifiedBundle.provinceSummary?.provinceName ??
      activeVerifiedBundle.hybrid?.engineMeta?.provinceName ??
      activeLocation.name;
    const provinceName = isBursa
      ? "Bursa"
      : sanitizeDashboardTextForProvince(
          rawProvinceName,
          provinceCode,
          activeLocation.name
        );

    const tierBadge = resolveDashboardTierBadge({
      provinceCode,
      summaryTier: activeVerifiedBundle.provinceSummary?.calibrationTier ?? null,
      engineTier: activeVerifiedBundle.hybrid?.engineMeta?.calibrationTier ?? null
    });
    const stations = collectVerificationStations(
      activeVerifiedBundle,
      provinceCode
    );
    const safeRegimeLabel = sanitizeDashboardTextForProvince(
      activeVerifiedBundle.hybrid?.engineMeta?.activeRegimeLabel,
      provinceCode
    );
    const safeMgmDistrict = sanitizeDashboardTextForProvince(
      activeVerifiedBundle.hybrid?.engineMeta?.mgmDistrictMatched,
      provinceCode
    );
    const microclimateTags = (
      activeVerifiedBundle.hybrid?.engineMeta?.activeMicroclimateTags ?? []
    )
      .map((tag) => sanitizeDashboardTextForProvince(tag, provinceCode))
      .filter((tag): tag is string => tag.length > 0);

    const water = resolveBundleWaterTelemetry(activeVerifiedBundle, provinceCode);
    const elevationM =
      activeLocation.elevation ??
      activeVerifiedBundle.location.elevation ??
      activeVerifiedBundle.provinceSummary?.canonicalCenter.elevationM;

    const temporalSummary = resolveStationTemporalTelemetry(
      activeVerifiedBundle,
      frameIndex
    );

    const rawCalibration = activeVerifiedBundle.hybrid?.verification?.calibration;
    const safeCalibration = rawCalibration
      ? {
          ...rawCalibration,
          stationIds: isBursa
            ? rawCalibration.stationIds
            : rawCalibration.stationIds.filter(
                (sid) => !BURSA_EXCLUSIVE_LEAK_RE.test(sid)
              )
        }
      : undefined;

    const verificationRows: ModelVerificationRow[] =
      activeVerifiedBundle.hybrid?.verification?.rows ?? [];

    const panelTitle = isBursa
      ? "TR-16 Bursa · Uludağ–Marmara Referans İstasyon Ağı & Doğrulama"
      : provinceCode && !isGlobal
        ? `${provinceCode} ${provinceName} · İl İstasyon Ağı & Mikroiklim Doğrulaması`
        : `${activeLocation.name} · Küresel İstasyon & Model Doğrulaması`;

    const panelSubtitle = isBursa
      ? "Dondurulmuş Bursa v5 sinoptik omurgası, canlı MGM istasyon gözlemleri ve Marmara–Uludağ dikey doğrulaması"
      : provinceCode && !isGlobal
        ? `${provinceName} iline özel kalibrasyon katmanı, canlı MGM gözlem ağı ve yerel topoğrafik mikroiklim sinyalleri`
        : `${activeLocation.name} için çoklu model uzlaşısı ve canlı METAR/WMO istasyon doğrulaması`;

    const emptyStationMessage = isBursa
      ? "Canlı istasyon telemetrisi bekleniyor · WMO 17116 klimatik kalibrasyon ve çoklu NWP uzlaşısı devrede."
      : provinceCode && !isGlobal
        ? `${provinceName} için anlık yer istasyonu gözlemi bekleniyor · İl kalibrasyon katmanı ve çoklu NWP uzlaşısı aktif.`
        : `${activeLocation.name} için anlık METAR istasyon gözlemi bulunamadı · Küresel çoklu model uzlaşısı aktif.`;

    return {
      bundle: activeVerifiedBundle,
      provinceCode,
      provinceName,
      isBursa,
      isGlobal,
      tierBadge,
      stations,
      safeRegimeLabel,
      safeMgmDistrict,
      microclimateTags,
      water,
      elevationM,
      temporalSummary,
      safeCalibration,
      verificationRows,
      panelTitle,
      panelSubtitle,
      emptyStationMessage
    };
  }, [activeVerifiedBundle, activeLocation, frameIndex]);

  // Her istasyon için Hava sekmesiyle %100 pariteli `resolveStationTemporalTelemetry(b, frameIndex)` önbelleği
  const temporalSummaryByCityId = useMemo<
    Record<string, StationTemporalTelemetrySummary>
  >(() => {
    const map: Record<string, StationTemporalTelemetrySummary> = {};
    for (const [id, b] of Object.entries(effectiveBundlesByCityId)) {
      map[id] = resolveStationTemporalTelemetry(b, frameIndex);
    }
    return map;
  }, [effectiveBundlesByCityId, frameIndex]);

  const loadedStations = useMemo(
    () =>
      displayedStations
        .map((city) => {
          const bundle = effectiveBundlesByCityId[city.id];
          const summary = temporalSummaryByCityId[city.id];
          return bundle && summary
            ? { city, bundle, tv: summary.temporalView, summary }
            : null;
        })
        .filter(
          (
            entry
          ): entry is {
            city: GeoLocation;
            bundle: WeatherBundle;
            tv: ActiveTemporalView;
            summary: StationTemporalTelemetrySummary;
          } => Boolean(entry)
        ),
    [displayedStations, effectiveBundlesByCityId, temporalSummaryByCityId]
  );

  const extremes = useMemo(() => {
    if (loadedStations.length === 0) return null;
    const hottest = [...loadedStations].sort(
      (a, b) => b.tv.telemetry.temperature - a.tv.telemetry.temperature
    )[0];
    const coldest = [...loadedStations].sort(
      (a, b) => a.tv.telemetry.temperature - b.tv.telemetry.temperature
    )[0];
    const windiest = [...loadedStations].sort(
      (a, b) => b.tv.telemetry.windSpeed - a.tv.telemetry.windSpeed
    )[0];
    const wettest = [...loadedStations].sort(
      (a, b) => b.tv.telemetry.precipProbability - a.tv.telemetry.precipProbability
    )[0];
    return { hottest, coldest, windiest, wettest };
  }, [loadedStations]);

  // TR-16 dışındaki illerde varsayılan tohum Bursa kuralının ("watch-wind-bursa") sızmasını engelle;
  // kullanıcının bizzat eklediği kurallar ("alert-*") her zaman korunur.
  const visibleAlerts = useMemo(
    () =>
      alerts.filter((rule) => {
        if (
          rule.id === "watch-wind-bursa" &&
          activeProvinceCode !== undefined &&
          activeProvinceCode !== "TR-16"
        ) {
          return false;
        }
        return true;
      }),
    [alerts, activeProvinceCode]
  );

  const evaluatedAlerts = useMemo(
    () =>
      visibleAlerts.map((rule) => {
        const matchedBundle = resolveBundleForAlertRule(
          rule,
          displayedStations,
          effectiveBundlesByCityId,
          activeVerifiedBundle
        );
        const precomputedTv =
          matchedBundle &&
          frameIndex === 0 &&
          effectiveBundlesByCityId[matchedBundle.location.id] === matchedBundle
            ? temporalSummaryByCityId[matchedBundle.location.id]?.temporalView
            : undefined;
        return {
          rule,
          ...evaluateRule(rule, matchedBundle, unit, precomputedTv)
        };
      }),
    [
      visibleAlerts,
      displayedStations,
      effectiveBundlesByCityId,
      activeVerifiedBundle,
      frameIndex,
      temporalSummaryByCityId,
      unit
    ]
  );

  const activeTriggered = evaluatedAlerts.filter((e) => e.triggered);

  const handleAddAlert = (e: React.FormEvent) => {
    e.preventDefault();
    const city = displayedStations.find((f) => f.id === effectiveAlertCityId);
    if (!city) return;

    const parsedInput = parseAlertThresholdInput(thresholdInput);
    const normalizedRaw = parsedInput.normalizedText;
    const rawNumericInput = parsedInput.numericValue;
    if (normalizedRaw === "" || !Number.isFinite(rawNumericInput)) {
      setThresholdError("Geçerli bir sayısal eşik girin (ör. -0.4, -5 veya 32).");
      return;
    }
    if (alertMetric !== "temperature" && rawNumericInput < 0) {
      setThresholdError("Bu parametre için eşik değeri 0 veya üzerinde olmalıdır.");
      return;
    }
    if (alertMetric === "precipProbability" && rawNumericInput > 100) {
      setThresholdError("Yağış olasılığı eşiği en fazla %100 olabilir.");
      return;
    }

    const cityBundle =
      bundlesRef.current[city.id] ?? effectiveBundlesByCityId[city.id] ?? null;
    const nextRule = buildAlertRulePayload({
      location: city,
      bundle: cityBundle,
      metric: alertMetric,
      operator: alertOperator,
      rawNumericInput,
      unit
    });

    addAlert(nextRule);

    setThresholdError(null);
    setIsCustomThreshold(false);
    setShowAlertForm(false);
  };

  const openCityOnRoute = (city: GeoLocation, route: "/" | "/lab") => {
    const cityBundle =
      bundlesRef.current[city.id] ?? effectiveBundlesByCityId[city.id] ?? null;
    const resolvedPc = resolveLocationProvinceCode(city, cityBundle);
    const enrichedCity: GeoLocation = resolvedPc
      ? { ...city, provinceCode: resolvedPc }
      : city;
    setActiveLocation(enrichedCity, cityBundle);
    router.push(buildLocationHref(route, enrichedCity));
  };

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-6">
      {/* Kompakt Üst Başlık & İstasyon Ekle (z-30 ile CitySearch menüsü tüm cam kartların üstünde açılır) */}
      <div className="relative z-30 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-ink-primary sm:text-3xl">
          İstasyonlar
        </h1>

        <div className="flex w-full max-w-sm items-center gap-2">
          <div className="flex-1">
            <CitySearch
              onSelect={(loc) => addFavorite(loc)}
              placeholder="+ Yeni istasyon ekle..."
            />
          </div>
          <button
            type="button"
            onClick={() => void fetchCityList(favorites, true)}
            disabled={loadingMap}
            aria-label="Tüm istasyonları yenile"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-obsidian-900/90 text-ink-secondary hover:text-ink-primary disabled:opacity-50 transition-colors"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loadingMap ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Seçili İl / Küresel Konum Canlı İstasyon Ağı, Kalibrasyon Katmanı, Telemetri & Model Doğrulaması */}
      {activeProvinceOverview && (
        <section className="surface-panel p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Radio aria-hidden="true" className="h-4 w-4 text-signal-sky" />
                <h2 className="font-display text-base font-semibold text-ink-primary">
                  {activeProvinceOverview.panelTitle}
                </h2>
                {activeProvinceOverview.tierBadge && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium ${activeProvinceOverview.tierBadge.className}`}
                  >
                    <ShieldCheck aria-hidden="true" className="h-3 w-3" />
                    <span>
                      {calibrationTierLabelTr(activeProvinceOverview.tierBadge.code)} ·{" "}
                      {activeProvinceOverview.tierBadge.detail}
                    </span>
                  </span>
                )}
                {activeProvinceOverview.elevationM !== undefined &&
                  Number.isFinite(activeProvinceOverview.elevationM) && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-obsidian-950/75 px-2 py-0.5 font-mono text-[11px] text-ink-secondary tabular">
                      <Mountain aria-hidden="true" className="h-3 w-3 text-signal-sky" />
                      <span>
                        Hedef {formatElevation(activeProvinceOverview.elevationM, unit)}
                      </span>
                    </span>
                  )}
                {activeProvinceOverview.water && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-signal-sky/30 bg-signal-sky/10 px-2 py-0.5 font-mono text-[11px] text-sky-200 tabular">
                    <Droplets aria-hidden="true" className="h-3 w-3 text-signal-sky" />
                    <span>
                      {activeProvinceOverview.water.label}:{" "}
                      {formatTemperature(activeProvinceOverview.water.tempC, unit, {
                        decimals: 1,
                        showUnit: true
                      })}
                    </span>
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-muted">
                {activeProvinceOverview.panelSubtitle}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-secondary tabular">
              <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-1">
                {formatVerificationModeTr(
                  activeProvinceOverview.bundle.hybrid.verification.mode,
                  activeProvinceOverview.provinceCode
                )}
                {activeProvinceOverview.bundle.provinceSummary &&
                !activeProvinceOverview.isGlobal
                  ? ` · ${activeProvinceOverview.bundle.provinceSummary.mgmMeshStationCount} MGM Noktası`
                  : ""}
              </span>
              {activeProvinceOverview.safeCalibration?.active && (
                <span className="rounded-md border border-signal-emerald/30 bg-signal-emerald/10 px-2 py-1 text-signal-emerald">
                  Kalman ΔT{" "}
                  {formatTempDelta(
                    activeProvinceOverview.safeCalibration.nowcastTempDeltaC,
                    unit,
                    { decimals: 1, signed: true, showUnit: true }
                  )}
                </span>
              )}
            </div>
          </div>

          {/* Hava Sekmesiyle %100 Pariteli Anlık Gözlem & Tahmin Özeti Şeridi */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 font-mono text-xs tabular">
            <div className="surface-tile px-3 py-2">
              <span className="flex items-center gap-1 font-sans text-[11px] text-ink-muted">
                <Thermometer aria-hidden="true" className="h-3 w-3 text-signal-sky" />
                <span>{activeProvinceOverview.temporalSummary.temporalView.telemetry.timeLabel}</span>
              </span>
              <p className="mt-0.5 font-semibold text-ink-primary">
                {formatTemperature(
                  activeProvinceOverview.temporalSummary.temporalView.telemetry
                    .temperature,
                  unit,
                  { decimals: 1, showUnit: true }
                )}{" "}
                <span className="text-[10px] font-normal text-ink-muted">
                  (Hiss.{" "}
                  {formatTemperature(
                    activeProvinceOverview.temporalSummary.temporalView.telemetry
                      .apparentTemperature,
                    unit
                  )}
                  )
                </span>
              </p>
            </div>

            <div className="surface-tile px-3 py-2">
              <span className="flex items-center gap-1 font-sans text-[11px] text-ink-muted">
                <Droplets aria-hidden="true" className="h-3 w-3 text-signal-sky" />
                <span>Anlık Yağış</span>
              </span>
              <p className="mt-0.5 font-semibold text-ink-primary">
                {formatPrecip(
                  activeProvinceOverview.temporalSummary.precipitationMm,
                  unit
                )}
              </p>
            </div>

            <div className="surface-tile px-3 py-2">
              <span className="flex items-center gap-1 font-sans text-[11px] text-ink-muted">
                <Gauge aria-hidden="true" className="h-3 w-3 text-signal-emerald" />
                <span>Yağış Olasılığı (PoP)</span>
              </span>
              <p className="mt-0.5 font-semibold text-signal-emerald">
                %{activeProvinceOverview.temporalSummary.precipProbabilityPct}
              </p>
            </div>

            <div className="surface-tile px-3 py-2">
              <span className="flex items-center gap-1 font-sans text-[11px] text-ink-muted">
                <Snowflake aria-hidden="true" className="h-3 w-3 text-sky-300" />
                <span>Kar Sınırı</span>
              </span>
              <p className="mt-0.5 font-semibold text-sky-200">
                {activeProvinceOverview.temporalSummary.effectiveSnowLineM !== null
                  ? formatElevation(
                      activeProvinceOverview.temporalSummary.effectiveSnowLineM,
                      unit
                    )
                  : "—"}
              </p>
            </div>

            <div className="surface-tile px-3 py-2">
              <span className="flex items-center gap-1 font-sans text-[11px] text-ink-muted">
                <Mountain aria-hidden="true" className="h-3 w-3 text-signal-amber" />
                <span>
                  Donma Sınırı ({unit === "imperial" ? "32°F" : "0°C"})
                </span>
              </span>
              <p className="mt-0.5 font-semibold text-ink-primary">
                {formatElevation(
                  activeProvinceOverview.temporalSummary.freezingLevelM,
                  unit
                )}
              </p>
            </div>
          </div>

          {/* Kalman Kalibrasyon Özeti */}
          {activeProvinceOverview.safeCalibration && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-white/[0.08] bg-obsidian-950/55 px-3.5 py-2 font-mono text-[11px] text-ink-secondary tabular">
              <span className="font-semibold text-ink-primary">
                Kalman Kalibrasyonu:{" "}
                <span
                  className={
                    activeProvinceOverview.safeCalibration.active
                      ? "text-signal-emerald"
                      : "text-ink-muted"
                  }
                >
                  {activeProvinceOverview.safeCalibration.active
                    ? `Aktif (${activeProvinceOverview.safeCalibration.stationCount} İstasyon)`
                    : "Klimatik Önsel"}
                </span>
              </span>
              <span>
                Kazanç K:{" "}
                <strong className="text-ink-primary">
                  %{Math.round(activeProvinceOverview.safeCalibration.nowcastKalmanGain * 100)}
                </strong>
              </span>
              <span>
                Gradyan Γ:{" "}
                <strong className="text-ink-primary">
                  {formatLapseRate(
                    activeProvinceOverview.safeCalibration.envLapseRateCPerKm,
                    unit
                  )}
                </strong>
              </span>
              <span>
                Arındırılan Sapma:{" "}
                <strong className="text-signal-sky">
                  {formatTempDelta(
                    activeProvinceOverview.safeCalibration.meanTempBiasRemovedC,
                    unit,
                    { decimals: 1, signed: true, showUnit: true }
                  )}
                </strong>
              </span>
              {activeProvinceOverview.safeCalibration.stationIds.length > 0 && (
                <span className="text-ink-muted">
                  Ağ: {activeProvinceOverview.safeCalibration.stationIds.slice(0, 5).join(", ")}
                </span>
              )}
            </div>
          )}

          {(activeProvinceOverview.safeRegimeLabel ||
            activeProvinceOverview.safeMgmDistrict ||
            activeProvinceOverview.microclimateTags.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {activeProvinceOverview.safeRegimeLabel && (
                <span className="inline-flex items-center gap-1 rounded-md border border-signal-sky/25 bg-signal-sky/10 px-2 py-0.5 font-mono text-[11px] text-sky-200">
                  <Compass aria-hidden="true" className="h-3 w-3 text-signal-sky" />
                  <span>{activeProvinceOverview.safeRegimeLabel}</span>
                </span>
              )}
              {activeProvinceOverview.safeMgmDistrict && (
                <span className="rounded-md border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-200">
                  MGM Eşleşen: {activeProvinceOverview.safeMgmDistrict}
                </span>
              )}
              {activeProvinceOverview.microclimateTags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] text-ink-secondary"
                >
                  {microclimateTagLabelTr(tag)}
                </span>
              ))}
            </div>
          )}

          {/* Canlı Yerel MGM / METAR İstasyon Ağı Kartları */}
          {activeProvinceOverview.stations.length > 0 ? (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 font-mono text-xs tabular">
              {activeProvinceOverview.stations.slice(0, 8).map((st) => (
                <div
                  key={`${st.icaoId}-${st.stationName}`}
                  className="surface-tile p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-sans text-xs font-semibold text-ink-primary">
                      {st.stationName}
                    </span>
                    <span className="shrink-0 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-ink-muted">
                      {st.icaoId}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-ink-secondary">
                    <span className="font-semibold text-signal-sky">
                      {st.tempC !== null
                        ? formatTemperature(st.tempC, unit, {
                            decimals: 1,
                            showUnit: true
                          })
                        : "—"}
                    </span>
                    <span>
                      {st.windSpeedKmh !== null
                        ? `${
                            st.windDirectionDeg !== null &&
                            Number.isFinite(st.windDirectionDeg)
                              ? `${windDirectionToCompass(st.windDirectionDeg)} `
                              : ""
                          }${formatWindSpeed(st.windSpeedKmh, unit)}`
                        : "—"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <Mountain aria-hidden="true" className="h-2.5 w-2.5 text-signal-sky" />
                      <span>{formatElevation(st.elevationM, unit)}</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin aria-hidden="true" className="h-2.5 w-2.5 text-signal-emerald" />
                      <span>{formatDistance(st.distanceKm, unit)}</span>
                    </span>
                    {st.qnhHpa !== null && (
                      <span>QNH {formatPressure(st.qnhHpa, unit)}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-xl border border-white/[0.07] bg-obsidian-950/45 px-3.5 py-2.5 text-xs text-ink-muted">
              {activeProvinceOverview.emptyStationMessage}
            </p>
          )}

          {/* Model Doğrulama (RMSE · MAE · Brier) ve Ağırlık Tablosu */}
          {activeProvinceOverview.verificationRows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-obsidian-950/55">
              <table className="w-full min-w-[600px] text-left font-mono text-xs tabular">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[11px] text-ink-muted">
                    <th className="px-3 py-2 font-medium">Model</th>
                    <th className="px-2.5 py-2 font-medium">RMSE (T)</th>
                    <th className="px-2.5 py-2 font-medium">MAE (T)</th>
                    <th className="px-2.5 py-2 font-medium">Yağış Brier</th>
                    <th className="px-3 py-2 font-medium text-right">
                      Ağırlık (T / Y)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {activeProvinceOverview.verificationRows.map((row) => {
                    const meta = CORE_MODEL_META[row.modelKey];
                    const safeModelLabel = sanitizeDashboardTextForProvince(
                      row.label,
                      activeProvinceOverview.provinceCode,
                      meta?.label ?? row.modelKey
                    );
                    const safeResolution = localizeResolutionLabel(
                      sanitizeDashboardTextForProvince(
                        row.resolution,
                        activeProvinceOverview.provinceCode,
                        meta?.resolution ?? ""
                      ),
                      unit
                    );
                    const rmseVal = row.tempUbRmseC ?? row.tempRmseC;
                    const winT =
                      activeProvinceOverview.bundle.hybrid.verification.winners
                        .temperature === row.modelKey;
                    const winP =
                      activeProvinceOverview.bundle.hybrid.verification.winners
                        .precipitation === row.modelKey;

                    return (
                      <tr key={row.modelKey} className="hover:bg-white/[0.025]">
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-2 font-semibold text-ink-primary">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: meta?.color ?? "#38bdf8"
                              }}
                            />
                            <span>{safeModelLabel}</span>
                            {safeResolution && (
                              <span className="hidden sm:inline text-[10px] font-normal text-ink-muted">
                                {safeResolution}
                              </span>
                            )}
                          </span>
                        </td>
                        <td
                          className={`px-2.5 py-2 ${
                            winT
                              ? "font-semibold text-signal-emerald"
                              : "text-ink-secondary"
                          }`}
                        >
                          {rmseVal !== null && rmseVal !== undefined
                            ? formatTempDelta(rmseVal, unit, {
                                decimals: 2,
                                signed: false,
                                showUnit: true
                              })
                            : "—"}
                        </td>
                        <td className="px-2.5 py-2 text-ink-secondary">
                          {row.tempMaeC !== null && row.tempMaeC !== undefined
                            ? formatTempDelta(row.tempMaeC, unit, {
                                decimals: 2,
                                signed: false,
                                showUnit: true
                              })
                            : "—"}
                        </td>
                        <td
                          className={`px-2.5 py-2 ${
                            winP
                              ? "font-semibold text-signal-emerald"
                              : "text-ink-secondary"
                          }`}
                        >
                          {row.precipBrier !== null &&
                          row.precipBrier !== undefined ? (
                            row.precipBrier.toFixed(3)
                          ) : (
                            <span
                              className="text-[10px] text-ink-muted"
                              title="Brier skoru için en az 10 doğrulanmış örnek gerekir"
                            >
                              yetersiz veri
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right text-ink-secondary">
                          %{row.weightsPct.temperature} / %
                          {row.weightsPct.precipitation}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tetiklenen Eşik Uyarı Bandı */}
      {activeTriggered.length > 0 && (
        <div className="rounded-2xl border border-signal-amber/40 bg-signal-amber/10 p-4 space-y-2">
          <p className="flex items-center gap-2 font-display text-sm font-semibold text-signal-amber">
            <AlertTriangle aria-hidden="true" className="h-4 w-4" />
            Eşik Aşımı Tespit Edildi ({activeTriggered.length})
          </p>
          <div className="flex flex-wrap gap-2">
            {activeTriggered.map(({ rule, currentVal, displayThreshold }) => {
              const meta = getMetricMeta(rule.metric, unit);
              const rulePc = normalizeProvinceCode(
                (rule as ProvinceAwareAlertRule).provinceCode
              );
              return (
                <span
                  key={rule.id}
                  className="rounded-lg border border-signal-amber/30 bg-obsidian-950/75 px-3 py-1.5 text-xs text-ink-primary tabular"
                >
                  <strong>
                    {rule.cityName}
                    {rulePc && rulePc !== "GLOBAL" ? ` (${rulePc})` : ""}
                  </strong>{" "}
                  · {meta.label}{" "}
                  <span className="font-mono text-signal-amber">
                    {currentVal}
                    {meta.unit}
                  </span>{" "}
                  ({rule.operator} {displayThreshold}
                  {meta.unit})
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Özet Karşılaştırma Şeridi */}
      {extremes && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="surface-panel p-4">
            <p className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
              En Sıcak
            </p>
            <p className="mt-1.5 font-display text-base font-semibold text-ink-primary tabular">
              {extremes.hottest.city.name} ·{" "}
              <span className="font-mono text-signal-amber">
                {formatTemperature(extremes.hottest.tv.telemetry.temperature, unit)}
              </span>
            </p>
          </div>
          <div className="surface-panel p-4">
            <p className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
              En Serin
            </p>
            <p className="mt-1.5 font-display text-base font-semibold text-ink-primary tabular">
              {extremes.coldest.city.name} ·{" "}
              <span className="font-mono text-signal-sky">
                {formatTemperature(extremes.coldest.tv.telemetry.temperature, unit)}
              </span>
            </p>
          </div>
          <div className="surface-panel p-4">
            <p className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
              En Rüzgarlı
            </p>
            <p className="mt-1.5 font-display text-base font-semibold text-ink-primary tabular">
              {extremes.windiest.city.name} ·{" "}
              <span className="font-mono text-ink-primary">
                {formatWindSpeed(extremes.windiest.tv.telemetry.windSpeed, unit)}
              </span>
            </p>
          </div>
          <div className="surface-panel p-4">
            <p className="text-[11px] font-mono uppercase tracking-wider text-ink-muted">
              Yağış Olasılığı
            </p>
            <p className="mt-1.5 font-display text-base font-semibold text-ink-primary tabular">
              {extremes.wettest.city.name} ·{" "}
              <span className="font-mono text-signal-emerald">
                %{Math.round(extremes.wettest.tv.telemetry.precipProbability)}
              </span>
            </p>
          </div>
        </div>
      )}

      {/* İstasyon Kartları */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {displayedStations.map((city) => {
          const b = effectiveBundlesByCityId[city.id];
          const err = failedCities[city.id];
          const isCityLoading = loadingIds.has(city.id);
          const isRemovableFavorite =
            favorites.length > 1 && favorites.some((f) => f.id === city.id);

          if (!b && err) {
            return (
              <div
                key={city.id}
                className="surface-panel min-h-[312px] p-5 flex flex-col justify-between space-y-4 border-signal-rose/30"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="font-display text-lg font-semibold text-ink-primary">
                      {city.name}
                    </h2>
                    <p className="text-xs text-ink-muted">
                      {city.country}
                      {city.elevation !== undefined
                        ? ` · ${formatElevation(city.elevation, unit)}`
                        : ""}
                    </p>
                  </div>
                  {isRemovableFavorite && (
                    <button
                      type="button"
                      onClick={() => removeFavorite(city.id)}
                      aria-label={`${city.name} istasyonunu kaldır`}
                      className="rounded-lg border border-white/10 p-1.5 text-ink-muted hover:border-signal-rose/40 hover:text-signal-rose transition-colors"
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <p className="text-xs text-ink-secondary">
                  Kayıtlı önbellek yok ({err}). Bağlantı sağlandığında otomatik yüklenecek.
                </p>
                <button
                  type="button"
                  disabled={isCityLoading}
                  onClick={() => void fetchCityList([city], true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] py-2 text-xs font-medium text-ink-primary hover:bg-white/[0.08] disabled:opacity-50"
                >
                  <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isCityLoading ? "animate-spin" : ""}`} />
                  <span>Tekrar Dene</span>
                </button>
              </div>
            );
          }

          if (!b) {
            return (
              <div
                key={city.id}
                className="surface-panel min-h-[312px] p-5 flex flex-col justify-between"
              >
                <div className="space-y-2">
                  <div className="h-5 w-32 rounded bg-white/[0.06]" />
                  <div className="h-3.5 w-48 rounded bg-white/[0.04]" />
                </div>
                <div className="space-y-2">
                  <div className="h-12 w-24 rounded bg-white/[0.06]" />
                  <div className="h-4 w-36 rounded bg-white/[0.04]" />
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  <div className="h-12 rounded bg-white/[0.04]" />
                  <div className="h-12 rounded bg-white/[0.04]" />
                  <div className="h-12 rounded bg-white/[0.04]" />
                  <div className="h-12 rounded bg-white/[0.04]" />
                </div>
                <div className="h-9 w-full rounded bg-white/[0.04]" />
              </div>
            );
          }

          const cardSummary =
            temporalSummaryByCityId[city.id] ??
            resolveStationTemporalTelemetry(b, frameIndex);
          const tv = cardSummary.temporalView;
          const isStaleCard =
            isOffline || (b.freshness?.status ?? "live") === "stale";
          const stationElev = city.elevation ?? b.location.elevation;
          const cardProvinceCode = resolveLocationProvinceCode(city, b);
          const cardTierBadge = resolveDashboardTierBadge({
            provinceCode: cardProvinceCode,
            summaryTier: b.provinceSummary?.calibrationTier ?? null,
            engineTier: b.hybrid?.engineMeta?.calibrationTier ?? null
          });
          const cardWater = resolveBundleWaterTelemetry(b, cardProvinceCode);
          const cardTags = (b.hybrid?.engineMeta?.activeMicroclimateTags ?? [])
            .map((tag) => sanitizeDashboardTextForProvince(tag, cardProvinceCode))
            .filter((tag): tag is string => tag.length > 0)
            .slice(0, 2);

          return (
            <article
              key={city.id}
              style={{ backgroundImage: stationAmbientGlow(tv) }}
              className={`surface-panel min-h-[312px] border-t-2 p-5 flex flex-col justify-between space-y-4 transition-all duration-300 hover:-translate-y-1 hover:border-white/25 ${stationAccentBorder(tv, isStaleCard)}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="font-display text-lg font-semibold text-ink-primary">
                      {city.name}
                    </h2>
                    {cardProvinceCode && cardProvinceCode !== "GLOBAL" && (
                      <span className="rounded border border-white/15 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary tabular">
                        {cardProvinceCode}
                      </span>
                    )}
                    {cardTierBadge && (
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${cardTierBadge.className}`}
                      >
                        {calibrationTierLabelTr(cardTierBadge.code)}
                      </span>
                    )}
                    {isStaleCard && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-signal-amber/35 bg-signal-amber/12 px-1.5 py-0.5 font-mono text-[10px] text-amber-200 tabular">
                        <Clock aria-hidden="true" className="h-2.5 w-2.5 text-signal-amber" />
                        <span>Arşiv · {formatFreshnessAgeTr(b.fetchedAt)}</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 font-mono text-[11px] text-ink-muted tabular">
                    {city.country}
                    {stationElev !== undefined && Number.isFinite(stationElev)
                      ? ` · ${formatElevation(stationElev, unit)}`
                      : ""}
                    {" · "}Yerel{" "}
                    {formatStationLocalClock(b.timezone, b.utcOffsetSeconds, clockNowMs)} ·{" "}
                    {formatPressure(tv.telemetry.pressure, unit)}{" "}
                    {tv.telemetry.pressureTrend.includes("yükseliyor") ? (
                      <ArrowUpRight aria-hidden="true" className="inline h-3 w-3 text-signal-emerald" />
                    ) : tv.telemetry.pressureTrend.includes("düşüyor") ? (
                      <ArrowDownRight aria-hidden="true" className="inline h-3 w-3 text-signal-amber" />
                    ) : (
                      <ArrowRight aria-hidden="true" className="inline h-3 w-3 text-ink-muted" />
                    )}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={isCityLoading}
                    onClick={() => void fetchCityList([city], true)}
                    aria-label={`${city.name} istasyonunu yenile`}
                    title="İstasyonu yenile"
                    className="atmos-btn rounded-lg border border-white/[0.08] p-1.5 text-ink-muted hover:border-white/25 hover:text-ink-primary disabled:opacity-50"
                  >
                    <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isCityLoading ? "animate-spin" : ""}`} />
                  </button>
                  {isRemovableFavorite && (
                    <button
                      type="button"
                      onClick={() => {
                        atmosUiSfx.playChime(false);
                        removeFavorite(city.id);
                      }}
                      aria-label={`${city.name} istasyonunu kaldır`}
                      className="atmos-btn rounded-lg border border-white/[0.08] p-1.5 text-ink-muted hover:border-signal-rose/40 hover:text-signal-rose"
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2.5">
                    <span className="font-display text-4xl sm:text-5xl font-semibold tracking-tight text-ink-primary tabular">
                      <AnimatedNumber value={formatTemperature(tv.telemetry.temperature, unit)} />
                    </span>
                    <span className="font-mono text-[11px] text-ink-muted tabular">
                      Min {formatTemperature(tv.dayContext.tempMin, unit)} / Maks{" "}
                      {formatTemperature(tv.dayContext.tempMax, unit)}
                    </span>
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-medium text-ink-secondary">
                    <AnimatedWeatherIcon
                      code={tv.telemetry.weatherCode}
                      isNight={tv.dayContext.isNight}
                      precipPhase={tv.telemetry.precipPhase}
                      intensityMm={tv.telemetry.precipitation}
                      className="h-4 w-4"
                    />
                    <span>{tv.telemetry.condition}</span>
                    <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                      {tv.dayContext.isNight ? "Gece" : "Gündüz"}
                    </span>
                    {b.hybrid?.engineMeta && (
                      <span className="rounded border border-signal-emerald/30 bg-signal-emerald/10 px-1.5 py-0.5 font-mono text-[10px] text-signal-emerald">
                        %{b.hybrid.engineMeta.stabilityPct} Kilitli
                      </span>
                    )}
                    {cardWater && (
                      <span className="rounded border border-signal-sky/30 bg-signal-sky/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-200 tabular">
                        {cardWater.label}{" "}
                        {formatTemperature(cardWater.tempC, unit, {
                          decimals: 1,
                          showUnit: true
                        })}
                      </span>
                    )}
                    {cardTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted"
                      >
                        {tag}
                      </span>
                    ))}
                    {tv.stormChip.score >= 35 && (
                      <span
                        className="rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                        style={{
                          color: tv.stormChip.color,
                          borderColor: `${tv.stormChip.color}55`,
                          backgroundColor: `${tv.stormChip.color}18`
                        }}
                      >
                        {tv.stormChip.label} {tv.stormChip.score}
                      </span>
                    )}
                  </p>
                </div>
                <MiniSpark
                  id={city.id}
                  temps={b.hourly.slice(0, 12).map((h) => h.temperature)}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[11px]">
                <div className="surface-tile px-2 py-2">
                  <span className="flex items-center gap-1 text-ink-muted">
                    <Wind aria-hidden="true" className="h-3 w-3 text-signal-sky" /> Rüzgar
                  </span>
                  <p className="mt-0.5 font-mono font-semibold text-ink-primary tabular">
                    {formatWindSpeed(tv.telemetry.windSpeed, unit)}
                  </p>
                </div>
                <div className="surface-tile px-2 py-2">
                  <span className="flex items-center gap-1 text-ink-muted">
                    <Droplets aria-hidden="true" className="h-3 w-3 text-signal-sky" /> Yağış · PoP
                  </span>
                  <p className="mt-0.5 font-mono font-semibold text-ink-primary tabular">
                    {formatPrecip(cardSummary.precipitationMm, unit)} · %
                    {cardSummary.precipProbabilityPct}
                  </p>
                </div>
                <div className="surface-tile px-2 py-2">
                  <span className="flex items-center gap-1 text-ink-muted">
                    <Snowflake aria-hidden="true" className="h-3 w-3 text-sky-300" /> Kar / 0°C
                  </span>
                  <p className="mt-0.5 font-mono font-semibold text-sky-200 tabular">
                    {cardSummary.effectiveSnowLineM !== null
                      ? formatElevation(cardSummary.effectiveSnowLineM, unit)
                      : "—"}{" "}
                    / {formatElevation(cardSummary.freezingLevelM, unit)}
                  </p>
                </div>
                <div className="surface-tile px-2 py-2">
                  <span className="text-ink-muted">Nem</span>
                  <p className="mt-0.5 font-mono font-semibold text-ink-primary tabular">
                    %{tv.telemetry.humidity}
                  </p>
                </div>
                <div className="surface-tile px-2 py-2">
                  <span className="text-ink-muted">850 hPa</span>
                  <p className="mt-0.5 font-mono font-semibold text-signal-sky tabular">
                    {tv.telemetry.temp850hPa !== null
                      ? formatTemperature(tv.telemetry.temp850hPa, unit, {
                          decimals: 1,
                          showUnit: true
                        })
                      : "—"}
                  </p>
                </div>
                <div className="surface-tile px-2 py-2">
                  <span className="text-ink-muted">EAQI</span>
                  <p className="mt-0.5 font-mono font-semibold text-ink-primary tabular">
                    {b.airQuality.europeanAqi}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => openCityOnRoute(city, "/")}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] py-2 text-xs font-medium text-ink-primary hover:bg-white/[0.12] transition-colors"
                >
                  <span>Hava Durumu</span>
                  <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => openCityOnRoute(city, "/lab")}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-white/[0.08] transition-colors"
                >
                  <Activity aria-hidden="true" className="h-3.5 w-3.5 text-signal-sky" />
                  <span>Sondaj</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* İzleme Eşikleri (Katlanabilir Form & Sıfır-Sapmalı IEEE-754 Motoru) */}
      <section className="surface-panel p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-display text-base font-semibold text-ink-primary">
            <Bell aria-hidden="true" className="h-4 w-4 text-signal-amber" />
            <span>İzleme Eşikleri ({visibleAlerts.length})</span>
          </h2>
          <button
            type="button"
            onClick={() => {
              setThresholdError(null);
              setShowAlertForm((v) => !v);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-white/[0.1] transition-colors"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{showAlertForm ? "Kapat" : "Yeni Kural"}</span>
          </button>
        </div>

        {showAlertForm && (
          <div className="space-y-2">
            <form
              onSubmit={handleAddAlert}
              className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-[1.2fr_1.2fr_0.75fr_0.85fr_auto]"
            >
              <select
                value={effectiveAlertCityId}
                onChange={(e) => setAlertCityId(e.target.value)}
                aria-label="Eşik istasyonu"
                className="h-10 rounded-xl border border-white/10 bg-obsidian-950/90 px-3 text-sm text-ink-primary focus:border-signal-sky/60 focus:outline-none"
              >
                {displayedStations.map((c) => {
                  const optBundle = effectiveBundlesByCityId[c.id];
                  const optPc = resolveLocationProvinceCode(c, optBundle);
                  const optElev = c.elevation ?? optBundle?.location.elevation;
                  return (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {optPc && optPc !== "GLOBAL" ? ` (${optPc})` : ""}
                      {optElev !== undefined && Number.isFinite(optElev)
                        ? ` · ${formatElevation(optElev, unit)}`
                        : ""}
                    </option>
                  );
                })}
              </select>

              <select
                value={alertMetric}
                onChange={(e) => {
                  const nextMetric = e.target.value as AlertMetric;
                  setAlertMetric(nextMetric);
                  setThresholdInput(
                    String(getSmartDefaultThreshold(nextMetric, alertOperator, unit))
                  );
                  setIsCustomThreshold(false);
                  setThresholdError(null);
                }}
                aria-label="Eşik parametresi"
                className="h-10 rounded-xl border border-white/10 bg-obsidian-950/90 px-3 text-sm text-ink-primary focus:border-signal-sky/60 focus:outline-none"
              >
                <option value="windSpeed">
                  Rüzgar Hızı ({unit === "imperial" ? "mph" : "km/s"})
                </option>
                <option value="temperature">
                  Sıcaklık ({unit === "imperial" ? "°F" : "°C"})
                </option>
                <option value="precipProbability">Yağış Olasılığı (%)</option>
                <option value="aqi">Hava Kalitesi (EAQI)</option>
              </select>

              <select
                value={alertOperator}
                onChange={(e) => {
                  const nextOp = e.target.value as ">" | "<";
                  setAlertOperator(nextOp);
                  setThresholdInput(
                    String(getSmartDefaultThreshold(alertMetric, nextOp, unit))
                  );
                  setIsCustomThreshold(false);
                  setThresholdError(null);
                }}
                aria-label="Eşik koşulu"
                className="h-10 rounded-xl border border-white/10 bg-obsidian-950/90 px-3 font-mono text-sm text-ink-primary focus:border-signal-sky/60 focus:outline-none"
              >
                <option value=">">&gt; Üstünde</option>
                <option value="<">&lt; Altında</option>
              </select>

              <input
                type="text"
                inputMode="decimal"
                value={thresholdInput}
                onChange={(e) => {
                  setThresholdInput(e.target.value);
                  setIsCustomThreshold(true);
                  if (thresholdError) setThresholdError(null);
                }}
                placeholder={String(
                  getSmartDefaultThreshold(alertMetric, alertOperator, unit)
                )}
                aria-label="Eşik değeri"
                className="h-10 rounded-xl border border-white/10 bg-obsidian-950/90 px-3 font-mono text-sm text-ink-primary tabular focus:border-signal-sky/60 focus:outline-none"
              />

              <button
                type="submit"
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-ink-primary px-4 text-sm font-medium text-obsidian-950 hover:bg-white transition-colors"
              >
                <Plus aria-hidden="true" className="h-4 w-4" />
                <span>Ekle</span>
              </button>
            </form>

            {thresholdError && (
              <p role="alert" className="text-xs text-signal-rose">
                {thresholdError}
              </p>
            )}
          </div>
        )}

        <div className="divide-y divide-white/[0.07]">
          {evaluatedAlerts.map(({ rule, triggered, currentVal, displayThreshold }) => {
            const meta = getMetricMeta(rule.metric, unit);
            const extRule = rule as ProvinceAwareAlertRule;
            const rulePc =
              normalizeProvinceCode(extRule.provinceCode) ??
              inferProvinceCodeFromStationId(rule.cityId);
            return (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      !rule.enabled
                        ? "bg-white/20"
                        : triggered
                          ? "bg-signal-amber"
                          : "bg-signal-emerald"
                    }`}
                  />
                  <span className="font-medium text-ink-primary">{rule.cityName}</span>
                  {rulePc && rulePc !== "GLOBAL" && (
                    <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted tabular">
                      {rulePc}
                    </span>
                  )}
                  {extRule.district &&
                    normalizeName(extRule.district) !== normalizeName(rule.cityName) && (
                      <span className="font-mono text-[11px] text-ink-muted">
                        {extRule.district}
                      </span>
                    )}
                  {rule.elevation !== undefined && Number.isFinite(rule.elevation) && (
                    <span className="font-mono text-[11px] text-ink-muted tabular">
                      {formatElevation(rule.elevation, unit)}
                    </span>
                  )}
                  <span className="text-xs text-ink-secondary">
                    {meta.label}{" "}
                    <strong className="font-mono text-ink-primary tabular">
                      {rule.operator} {displayThreshold}
                      {meta.unit}
                    </strong>
                  </span>
                  {currentVal !== null && (
                    <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-xs text-signal-sky tabular">
                      Güncel: {currentVal}
                      {meta.unit}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleAlert(rule.id)}
                    className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-xs text-ink-secondary hover:bg-white/[0.08] hover:text-ink-primary transition-colors"
                  >
                    {rule.enabled ? (
                      <span className="flex items-center gap-1">
                        <Bell aria-hidden="true" className="h-3.5 w-3.5 text-signal-emerald" /> Aktif
                      </span>
                    ) : (
                      <span className="flex items-center gap-1">
                        <BellOff aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" /> Pasif
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeAlert(rule.id)}
                    aria-label="Kuralı sil"
                    className="rounded-lg border border-white/[0.08] p-1.5 text-ink-muted hover:border-signal-rose/40 hover:text-signal-rose transition-colors"
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
