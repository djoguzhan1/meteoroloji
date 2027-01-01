"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  Cloud,
  Compass,
  Droplets,
  Eye,
  Gauge,
  RefreshCw,
  Share2,
  Snowflake,
  Star,
  Sunrise,
  Sunset,
  Waves,
  Wind,
  Zap
} from "lucide-react";
import {
  useWeatherData,
  useWeatherRetryCountdown,
  useWeatherScrub,
  useWeatherStatus
} from "@/context/WeatherContext";
import { formatClockTr, formatFreshnessAgeTr } from "@/lib/forecast-resilience";
import { buildLocationHref } from "@/lib/location-url";
import {
  resolveActiveTemporalView,
  type TemporalDayContext,
  type TemporalTelemetry
} from "@/lib/temporal-view";
import { atmosUiSfx } from "@/lib/ui-sfx";
import {
  classifyUvIndex,
  formatDistance,
  formatElevation,
  formatLapseRate,
  formatPrecip,
  formatPressure,
  formatPressureDelta,
  formatSnowDepth,
  formatTempDelta,
  formatTemperature,
  formatWindSpeed,
  windDirectionToCompass
} from "@/lib/weather-client";
import type {
  AtmosEngineMeta,
  GeoLocation,
  PrecipPhase,
  UnitSystem,
  WeatherBundle
} from "@/lib/weather-types";
import AnimatedNumber from "./AnimatedNumber";
import AnimatedWeatherIcon from "./AnimatedWeatherIcon";
import ExtendedDailyForecastPanel from "./ExtendedDailyForecastPanel";
import HourlyForecastStrip from "./HourlyForecastStrip";
import RadarNowcastRibbon from "./RadarNowcastRibbon";
import SnowAndLightningObservatory from "./SnowAndLightningObservatory";

export function localizeMetricProse(text: string, unit: UnitSystem): string {
  if (unit !== "imperial" || !text) return text;
  let out = text;

  // 1) Lapse rate (°C/km -> °F/kft)
  out = out.replace(/(-?\d+(?:\.\d+)?)\s*°C\/km\b/g, (_m, v: string) =>
    formatLapseRate(Number(v), "imperial")
  );

  // 2) Temperature deltas (±X°C and ΔT X°C)
  out = out.replace(/±\s*(\d+(?:\.\d+)?)\s*°C/g, (_m, v: string) => {
    const fDelta = (Number(v) * 1.8).toFixed(1).replace(/\.0$/, "");
    return `±${fDelta}°F`;
  });
  out = out.replace(/(ΔT\s*)([+-]?\d+(?:\.\d+)?)\s*°C/g, (_m, prefix: string, v: string) => {
    const signed = v.startsWith("+") || v.startsWith("-");
    return `${prefix}${formatTempDelta(Number(v), "imperial", {
      decimals: 1,
      signed,
      showUnit: true
    })}`;
  });

  // 3) Absolute temperature ranges & standalone °C (1 ondalık hassasiyet korunur)
  const formatF1 = (rawC: string): string => {
    const f = Number(rawC) * 1.8 + 32;
    const rounded = Math.round(f * 10) / 10;
    const clean = Math.abs(rounded) < 1e-9 ? 0 : rounded;
    return clean.toFixed(1);
  };
  out = out.replace(
    /(-?\d+(?:\.\d+)?)\s*(\.\.|[–-])\s*(-?\d+(?:\.\d+)?)\s*°C/g,
    (_m, a: string, sep: string, b: string) =>
      `${formatF1(a)}${sep}${formatF1(b)}°F`
  );
  out = out.replace(/([+-]?\d+(?:\.\d+)?)\s*°C/g, (_m, v: string) => {
    return `${formatF1(v)}°F`;
  });

  // 4) Wind speed (km/s or km/h -> mph)
  out = out.replace(/(\d+(?:\.\d+)?)\s*km\/(?:s|h)\b/g, (_m, v: string) =>
    formatWindSpeed(Number(v), "imperial")
  );

  // 5) Distance ranges & standalone km (e.g. 9 km / 9km -> 5.6 mi, 2–7 km -> 1.2–4.3 mi)
  out = out.replace(
    /(\d+(?:\.\d+)?)\s*([–-])\s*(\d+(?:\.\d+)?)\s*km\b/g,
    (_m, a: string, sep: string, b: string) => {
      const aMi = formatDistance(Number(a), "imperial").replace(/\s*mi$/, "");
      const bMi = formatDistance(Number(b), "imperial").replace(/\s*mi$/, "");
      return `${aMi}${sep}${bMi} mi`;
    }
  );
  out = out.replace(/(\d+(?:\.\d+)?)\s*km\b/g, (_m, v: string) =>
    formatDistance(Number(v), "imperial")
  );

  // 6) Precipitation & snow depth (mm -> in, cm -> in)
  out = out.replace(/(\d+(?:\.\d+)?)\s*mm\/sa\b/g, (_m, v: string) =>
    formatPrecip(Number(v), "imperial", { per: "hour" })
  );
  out = out.replace(/(\d+(?:\.\d+)?)\s*mm\b/g, (_m, v: string) =>
    formatPrecip(Number(v), "imperial")
  );
  out = out.replace(/(\d+(?:\.\d+)?)\s*cm\/sa\b/g, (_m, v: string) =>
    formatSnowDepth(Number(v), "imperial", { per: "hour" })
  );
  out = out.replace(/(\d+(?:\.\d+)?)\s*cm\b/g, (_m, v: string) =>
    formatSnowDepth(Number(v), "imperial")
  );

  // 7) Elevation / meter ranges & standalone m (e.g. 0–550m -> 0–1804 ft, 2m -> 6.5 ft)
  out = out.replace(
    /\b(\d+(?:\.\d+)?)\s*([–-])\s*(\d+(?:\.\d+)?)\s*m\b/g,
    (_m, a: string, sep: string, b: string) =>
      `${Math.round(Number(a) * 3.28084)}${sep}${Math.round(Number(b) * 3.28084)} ft`
  );
  out = out.replace(/\b(\d+(?:\.\d+)?)\s*m\b/g, (_m, v: string) => {
    const mVal = Number(v);
    if (mVal === 2) return "6.5 ft";
    if (mVal > 0 && mVal < 10) {
      return `${(mVal * 3.28084).toFixed(1).replace(/\.0$/, "")} ft`;
    }
    return `${Math.round(mVal * 3.28084)} ft`;
  });

  return out;
}

type ProvinceSummaryPayload = NonNullable<WeatherBundle["provinceSummary"]>;
type ResolvedHeroCalibrationTier = "BURSA" | "TIER_A" | "TIER_B" | "GLOBAL";

const MARMARA_COASTAL_PROVINCE_CODES = new Set<string>([
  "TR-10",
  "TR-16",
  "TR-17",
  "TR-34",
  "TR-41",
  "TR-59",
  "TR-77"
]);

const BURSA_EXCLUSIVE_TOKEN_RE =
  /bursa|uludağ|uludag|17116|ltbr|mudanya|gemlik|osmangazi|nilüfer|nilufer/i;

export interface HeroProvinceIdentity {
  isBursaProvince: boolean;
  isTrNonBursaProvince: boolean;
  isMarmaraCoastalProvince: boolean;
  provinceCode: string | null;
  provinceName: string;
  calibrationTier: ResolvedHeroCalibrationTier;
}

function isTrPlateProvinceCode(code: unknown): code is string {
  return typeof code === "string" && /^TR-(?:0[1-9]|[1-7][0-9]|8[01])$/.test(code);
}

export function resolveHeroProvinceIdentity(
  bundle: WeatherBundle,
  activeLocation: GeoLocation
): HeroProvinceIdentity {
  const provinceSummary = bundle.provinceSummary ?? null;
  const engineMeta = bundle.hybrid?.engineMeta;
  const locCc = bundle.location.countryCode?.trim().toUpperCase();
  const isNonTrCountry = Boolean(locCc && locCc !== "TR");

  const isExplicitGlobal =
    isNonTrCountry ||
    bundle.location.provinceCode === "GLOBAL" ||
    activeLocation.provinceCode === "GLOBAL" ||
    (!provinceSummary && !bundle.location.provinceCode && engineMeta?.calibrationTier === "GLOBAL");

  const rawCode = isExplicitGlobal
    ? "GLOBAL"
    : (provinceSummary?.provinceCode ??
      bundle.location.provinceCode ??
      engineMeta?.provinceCode ??
      activeLocation.provinceCode);

  const hasTrCode = !isExplicitGlobal && isTrPlateProvinceCode(rawCode);

  const isBursaProvince = hasTrCode
    ? rawCode === "TR-16"
    : isExplicitGlobal
      ? false
      : provinceSummary?.calibrationTier === "TIER_0_BURSA" ||
        engineMeta?.calibrationTier === "BURSA_FROZEN_V5" ||
        Boolean(bundle.location.id?.startsWith("bursa-")) ||
        Boolean(bundle.location.admin1?.includes("WMO 17116")) ||
        ((locCc === "TR" || bundle.location.country === "Türkiye") &&
          bundle.location.name.trim().toLocaleLowerCase("tr-TR") === "bursa");

  const isTrNonBursaProvince =
    !isBursaProvince &&
    !isExplicitGlobal &&
    (hasTrCode ||
      Boolean(provinceSummary) ||
      engineMeta?.calibrationTier === "TIER_A_EMPIRICAL_WMO" ||
      engineMeta?.calibrationTier === "TIER_B_DONOR_ALARO" ||
      locCc === "TR" ||
      bundle.location.country === "Türkiye");

  let calibrationTier: ResolvedHeroCalibrationTier;
  if (isBursaProvince) {
    calibrationTier = "BURSA";
  } else if (isExplicitGlobal || !isTrNonBursaProvince) {
    calibrationTier = "GLOBAL";
  } else if (
    engineMeta?.calibrationTier === "TIER_A_EMPIRICAL_WMO" ||
    provinceSummary?.calibrationTier === "TIER_A_WMO"
  ) {
    calibrationTier = "TIER_A";
  } else if (
    engineMeta?.calibrationTier === "TIER_B_DONOR_ALARO" ||
    provinceSummary?.calibrationTier === "TIER_B_DONOR_KALMAN"
  ) {
    calibrationTier = "TIER_B";
  } else {
    const vMode = bundle.hybrid?.verification?.mode;
    calibrationTier =
      vMode === "live-mgm-mesh" ||
      vMode === "live-station-48h" ||
      vMode === "live-station-24h"
        ? "TIER_A"
        : "TIER_B";
  }

  const provinceCode = isBursaProvince
    ? "TR-16"
    : hasTrCode
      ? rawCode
      : null;

  const isMarmaraCoastalProvince =
    isBursaProvince ||
    (provinceCode !== null && MARMARA_COASTAL_PROVINCE_CODES.has(provinceCode));

  const cleanEngineProvinceName =
    !isExplicitGlobal &&
    engineMeta?.provinceName &&
    (isBursaProvince || !BURSA_EXCLUSIVE_TOKEN_RE.test(engineMeta.provinceName))
      ? engineMeta.provinceName.trim()
      : null;

  const cleanAdminRoot =
    isTrNonBursaProvince &&
    bundle.location.admin1 &&
    !BURSA_EXCLUSIVE_TOKEN_RE.test(bundle.location.admin1)
      ? bundle.location.admin1.split("·")[0]?.trim() || null
      : null;

  const provinceName = isBursaProvince
    ? "Bursa"
    : isExplicitGlobal
      ? (bundle.location.name || activeLocation.name)
      : (provinceSummary?.provinceName ??
        cleanEngineProvinceName ??
        cleanAdminRoot ??
        (bundle.location.name || activeLocation.name));

  return {
    isBursaProvince,
    isTrNonBursaProvince,
    isMarmaraCoastalProvince,
    provinceCode,
    provinceName,
    calibrationTier
  };
}

function isFoehnMechanismActive(engineMeta?: AtmosEngineMeta): boolean {
  if (!engineMeta) return false;
  return (
    /FOEHN/i.test(engineMeta.activeRegime ?? "") ||
    /FOEHN/i.test(engineMeta.verticalMechanism ?? "")
  );
}

export function resolveSafeRegimeLabel(
  engineMeta: AtmosEngineMeta | undefined,
  identity: HeroProvinceIdentity
): string {
  if (!engineMeta) {
    return identity.calibrationTier === "GLOBAL"
      ? "Çoklu Model Sinoptik Rejim"
      : `${identity.provinceName} Mikroiklim & Fiziksel İrtifa Ağı`;
  }

  const rawLabel = (engineMeta.activeRegimeLabel ?? "").trim();
  const foehnActive = isFoehnMechanismActive(engineMeta);
  const hasFalseLodosFoehn =
    !foehnActive && /lodos\s+f[öo]h?n/i.test(rawLabel);

  if (identity.isBursaProvince) {
    if (hasFalseLodosFoehn) return "Sinoptik Akış Rejimi";
    return rawLabel || "Sinoptik Akış Rejimi";
  }

  if (identity.calibrationTier === "GLOBAL") {
    const hasTrOrBursaLeak =
      BURSA_EXCLUSIVE_TOKEN_RE.test(rawLabel) ||
      /marmara|anadolu|karadeniz|ege|toros|ltbr|yenişehir/i.test(rawLabel) ||
      hasFalseLodosFoehn;
    if (!rawLabel || hasTrOrBursaLeak) {
      return "Çoklu Model Sinoptik Rejim";
    }
    return rawLabel;
  }

  const hasBursaLeak =
    BURSA_EXCLUSIVE_TOKEN_RE.test(rawLabel) ||
    /ltbr\s+yenişehir|yenişehir\s+izole/i.test(rawLabel);
  const hasMarmaraLeak =
    !identity.isMarmaraCoastalProvince && /marmara/i.test(rawLabel);

  if (!rawLabel || hasBursaLeak || hasMarmaraLeak || hasFalseLodosFoehn) {
    const regimeCode = `${engineMeta.activeRegime ?? ""} ${engineMeta.verticalMechanism ?? ""}`;
    if (foehnActive) {
      return `${identity.provinceName} Fön / Rüzgaraltı Isınması`;
    }
    if (/INVERSION|COLD_POOL|FROST/i.test(regimeCode)) {
      return `${identity.provinceName} Radyasyonel Soğuk Havuz / Enversiyon`;
    }
    if (/UPSLOPE|OROGRAPHIC/i.test(regimeCode)) {
      return `${identity.provinceName} Orografik Yamaç Yükselimi`;
    }
    if (/SEA_EFFECT|DEK|LES/i.test(regimeCode)) {
      return `${identity.provinceName} Deniz / Göl Etkisi Konveksiyonu`;
    }
    if (/VENTURI/i.test(regimeCode)) {
      return `${identity.provinceName} Geçit / Venturi Akışı`;
    }
    return `${identity.provinceName} Sinoptik Akış Rejimi`;
  }

  return rawLabel;
}

export interface WaterBodyBadgeModel {
  shortLabelTr: string;
  tooltipTr: string;
  tempC: number;
  isLake: boolean;
}

function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Seçili konumun kendisinin doğrudan kıyı veya göl kenarında (<= 5 km ve kıyı kotunda)
 * olup olmadığını denetler. Bursa Osmangazi (100 m) veya İnegöl (295 m) gibi iç/ova
 * konumlarda başka ilçenin deniz/göl sıcaklığı kesinlikle gösterilmez.
 */
function isLocationDirectlyOnWaterShore(
  bundle: WeatherBundle,
  identity: HeroProvinceIdentity,
  isLake: boolean,
  baseName: string
): boolean {
  const { lat, lon } = bundle.location;
  const elevM =
    typeof bundle.location.elevation === "number" &&
    Number.isFinite(bundle.location.elevation)
      ? bundle.location.elevation
      : 0;
  const curated = bundle.provinceSummary?.curatedSubLocations ?? [];
  const normLabel = baseName.toLocaleLowerCase("tr-TR");

  if (isLake) {
    if (/van/.test(normLabel)) {
      return (
        lat >= 38.28 &&
        lat <= 39.04 &&
        lon >= 42.2 &&
        lon <= 43.43 &&
        elevM >= 1640 &&
        elevM <= 1695
      );
    }
    if (/iznik/.test(normLabel)) {
      return (
        lat >= 40.39 &&
        lat <= 40.51 &&
        lon >= 29.36 &&
        lon <= 29.74 &&
        elevM >= 80 &&
        elevM <= 130
      );
    }
    if (/ulubat|uluabat/.test(normLabel)) {
      return (
        lat >= 40.12 &&
        lat <= 40.23 &&
        lon >= 28.42 &&
        lon <= 28.72 &&
        elevM >= 5 &&
        elevM <= 55
      );
    }
    if (/sapanca/.test(normLabel)) {
      return (
        lat >= 40.68 &&
        lat <= 40.76 &&
        lon >= 30.13 &&
        lon <= 30.33 &&
        elevM >= 28 &&
        elevM <= 80
      );
    }
    if (/eğirdir|egirdir/.test(normLabel)) {
      return (
        lat >= 37.82 &&
        lat <= 38.3 &&
        lon >= 30.74 &&
        lon <= 30.96 &&
        elevM >= 912 &&
        elevM <= 965
      );
    }
    if (/beyşehir|beysehir/.test(normLabel)) {
      return (
        lat >= 37.6 &&
        lat <= 37.98 &&
        lon >= 31.3 &&
        lon <= 31.76 &&
        elevM >= 1118 &&
        elevM <= 1165
      );
    }
    if (/burdur/.test(normLabel)) {
      return (
        lat >= 37.65 &&
        lat <= 37.88 &&
        lon >= 30.02 &&
        lon <= 30.33 &&
        elevM >= 840 &&
        elevM <= 895
      );
    }
    if (/hazar/.test(normLabel)) {
      return (
        lat >= 38.44 &&
        lat <= 38.55 &&
        lon >= 39.2 &&
        lon <= 39.53 &&
        elevM >= 1240 &&
        elevM <= 1295
      );
    }
    if (/çıldır|cildir/.test(normLabel)) {
      return (
        lat >= 40.98 &&
        lat <= 41.18 &&
        lon >= 43.15 &&
        lon <= 43.36 &&
        elevM >= 1955 &&
        elevM <= 2005
      );
    }
    return curated.some(
      (sub) =>
        sub.role === "coast" &&
        haversineDistanceKm(lat, lon, sub.lat, sub.lon) <= 5
    );
  }

  // Deniz kıyısı kuralı: Kıyı yerleşimi alçak rakımlı (<= 85 m) olmalı ve kıyı hattına <= 5 km mesafede bulunmalıdır.
  if (elevM > 85) {
    return false;
  }

  const pCode = identity.provinceCode;
  if (identity.isBursaProvince || pCode === "TR-16") {
    // Bursa'da Marmara kıyısı (Mudanya, Gemlik, Karacabey Boğaz) lat >= 40.34 kuşağındadır;
    // Osmangazi (100 m), Nilüfer (105 m), Mustafakemalpaşa ve Karacabey ilçe merkezi iç ovadır.
    return lat >= 40.34;
  }
  if (pCode === "TR-01") return lat <= 36.82;
  if (pCode === "TR-09") return lon <= 27.34;
  if (pCode === "TR-10") return lat >= 40.28 || lon <= 27.08;
  if (pCode === "TR-17") return !(lon > 26.75 && lat < 40.32);
  if (pCode === "TR-22") return lat <= 40.75;
  if (pCode === "TR-31") {
    return (lon <= 36.01 && lat <= 36.16) || (lat >= 36.38 && lon <= 36.23);
  }
  if (pCode === "TR-33") return !(lat >= 36.9 && lon >= 34.85);
  if (pCode === "TR-35") return lon < 27.32;
  if (pCode === "TR-45") return false;
  if (pCode === "TR-54") return lat >= 41.06;
  if (pCode === "TR-59") {
    if (lat >= 41.08 && lon >= 27.65) return false;
    if (lon < 27.4 && lat > 40.9) return false;
    return true;
  }

  if (curated.length > 0) {
    const matchedNonCoast = curated.find(
      (sub) =>
        sub.role !== "coast" &&
        haversineDistanceKm(lat, lon, sub.lat, sub.lon) <= 4
    );
    const hasDistantCoast = curated.some(
      (sub) =>
        sub.role === "coast" &&
        haversineDistanceKm(lat, lon, sub.lat, sub.lon) > 5
    );
    if (matchedNonCoast && hasDistantCoast) {
      return false;
    }
  }

  return true;
}

export function resolveWaterBodyBadge(
  bundle: WeatherBundle,
  identity: HeroProvinceIdentity,
  unit: UnitSystem
): WaterBodyBadgeModel | null {
  const engineMeta = bundle.hybrid?.engineMeta;
  const activeBodies = bundle.provinceSummary?.activeWaterBodies ?? [];

  let rawLabel: string | null = null;
  let tempC: number | null = null;
  let bodyKind: ProvinceSummaryPayload["activeWaterBodies"][number]["kind"] | undefined;

  if (
    typeof engineMeta?.seaOrLakeTempC === "number" &&
    Number.isFinite(engineMeta.seaOrLakeTempC) &&
    engineMeta.waterBodyLabelTr?.trim()
  ) {
    const candidateLabel = engineMeta.waterBodyLabelTr.trim();
    const illegalMarmara =
      !identity.isMarmaraCoastalProvince && /marmara/i.test(candidateLabel);
    const illegalBursa =
      !identity.isBursaProvince && /mudanya|gemlik|bursa/i.test(candidateLabel);
    if (!illegalMarmara && !illegalBursa) {
      tempC = engineMeta.seaOrLakeTempC;
      rawLabel = candidateLabel;
      const matched = activeBodies.find(
        (wb) =>
          wb.labelTr === rawLabel ||
          rawLabel
            ?.toLocaleLowerCase("tr-TR")
            .includes(wb.labelTr.slice(0, 12).toLocaleLowerCase("tr-TR"))
      );
      bodyKind = (matched ?? activeBodies[0])?.kind;
    }
  } else if (activeBodies.length > 0) {
    const liveWb = activeBodies.find(
      (wb) =>
        typeof wb.liveTempC === "number" &&
        Number.isFinite(wb.liveTempC) &&
        (identity.isMarmaraCoastalProvince || !/marmara/i.test(wb.labelTr))
    );
    if (liveWb && typeof liveWb.liveTempC === "number") {
      tempC = liveWb.liveTempC;
      rawLabel = liveWb.labelTr;
      bodyKind = liveWb.kind;
    }
  } else if (
    identity.isBursaProvince &&
    typeof engineMeta?.marmaraSstC === "number" &&
    Number.isFinite(engineMeta.marmaraSstC)
  ) {
    tempC = engineMeta.marmaraSstC;
    rawLabel = "Marmara Denizi";
    bodyKind = "inland_sea";
  }

  if (tempC === null || !rawLabel) return null;

  const baseName =
    rawLabel
      .replace(/\s*\([^)]*\)/g, "")
      .split(/\s+—\s+/)[0]
      .trim() || rawLabel;

  const isLake =
    bodyKind === "alkaline_lake" ||
    bodyKind === "fresh_lake" ||
    /göl|baraj|rezervuar/i.test(baseName);

  if (!isLocationDirectlyOnWaterShore(bundle, identity, isLake, baseName)) {
    return null;
  }

  return {
    shortLabelTr: localizeMetricProse(baseName, unit),
    tooltipTr: localizeMetricProse(rawLabel, unit),
    tempC,
    isLake
  };
}

interface HeroActiveHazardChip {
  id: string;
  label: string;
  tone: "amber" | "sky" | "rose";
  kind: "precip" | "snow" | "lightning" | "wind" | "frost" | "uv";
}

export function formatLocalizedPrecipRate(
  telemetry: TemporalTelemetry,
  unit: UnitSystem
): string {
  const rawRate = telemetry.precipIntensity.rateLabelTr;
  if (unit === "imperial") {
    if (rawRate) return localizeMetricProse(rawRate, "imperial");
    if (telemetry.precipPhase === "snow" || (telemetry.airSnowCm > 0 && telemetry.liquidRainMm <= 0)) {
      return formatSnowDepth(telemetry.airSnowCm, "imperial", { per: "hour" });
    }
    return formatPrecip(telemetry.precipitation, "imperial", { per: "hour" });
  }
  if (rawRate) return rawRate;
  if (telemetry.precipPhase === "snow" || (telemetry.airSnowCm > 0 && telemetry.liquidRainMm <= 0)) {
    return formatSnowDepth(telemetry.airSnowCm, "metric", { per: "hour" });
  }
  return formatPrecip(telemetry.precipitation, "metric", { per: "hour" });
}

function buildActiveHeroHazardChips(params: {
  telemetry: TemporalTelemetry;
  stormScore: number;
  unit: UnitSystem;
}): HeroActiveHazardChip[] {
  const { telemetry, stormScore, unit } = params;
  const chips: HeroActiveHazardChip[] = [];

  const tier = telemetry.precipIntensity.tier;
  const isSignificantSnow =
    telemetry.isWetActive &&
    (telemetry.precipPhase === "snow" ||
      telemetry.airSnowCm >= 0.3 ||
      telemetry.groundSnowCm >= 0.1);
  const isHazardousPrecip =
    telemetry.isWetActive &&
    (tier === "heavy" ||
      tier === "very_heavy" ||
      tier === "violent" ||
      tier === "extreme" ||
      telemetry.precipPhase === "freezing_rain" ||
      telemetry.precipPhase === "hail" ||
      isSignificantSnow);

  if (isHazardousPrecip) {
    const labelBase =
      telemetry.precipIntensity.fullLabelTr ||
      telemetry.precipIntensity.shortBadgeTr ||
      telemetry.condition;
    const rateText = formatLocalizedPrecipRate(telemetry, unit);
    chips.push({
      id: "precip-hazard",
      label: rateText ? `${labelBase} · ${rateText}` : labelBase,
      tone:
        tier === "violent" ||
        tier === "extreme" ||
        telemetry.precipPhase === "hail" ||
        telemetry.precipPhase === "freezing_rain"
          ? "rose"
          : isSignificantSnow
            ? "sky"
            : "amber",
      kind: isSignificantSnow ? "snow" : "precip"
    });
  }

  if (
    telemetry.isThundersnow ||
    telemetry.lightningProbPct >= 35 ||
    (telemetry.isStorm && stormScore >= 45)
  ) {
    chips.push({
      id: "lightning-hazard",
      label: telemetry.isThundersnow
        ? "Gök Gürültülü Kar Uyarısı"
        : `Gök Gürültüsü Riski · %${telemetry.lightningProbPct}`,
      tone: telemetry.lightningProbPct >= 60 || telemetry.isThundersnow ? "rose" : "amber",
      kind: "lightning"
    });
  }

  if (telemetry.windGusts >= 50 || telemetry.windSpeed >= 38) {
    const peakKmh = Math.max(telemetry.windSpeed, telemetry.windGusts);
    chips.push({
      id: "wind-hazard",
      label: `${telemetry.windGusts >= 70 ? "Fırtına Hamlesi" : "Kuvvetli Rüzgar"} · ${formatWindSpeed(peakKmh, unit)}`,
      tone: telemetry.windGusts >= 70 ? "rose" : "amber",
      kind: "wind"
    });
  }

  if (
    telemetry.icingRisk === "high" ||
    telemetry.icingRisk === "black_ice" ||
    (!isSignificantSnow && telemetry.temperature <= 0.5)
  ) {
    chips.push({
      id: "frost-hazard",
      label:
        telemetry.icingRisk === "high" || telemetry.icingRisk === "black_ice"
          ? "Yolda Buzlanma Riski"
          : "Don ve Buzlanma Riski",
      tone: "sky",
      kind: "frost"
    });
  }

  if (telemetry.uvIndex >= 6) {
    chips.push({
      id: "uv-hazard",
      label: `Yüksek UV İndeksi (${telemetry.uvIndex.toFixed(1)})`,
      tone: "amber",
      kind: "uv"
    });
  }

  return chips.slice(0, 3);
}

function stripTechnicalStationNoise(label: string): string {
  return label
    .replace(/\s*\((?:WMO|MGM)[^)]*\)/gi, "")
    .replace(/\b(?:WMO|MGM)\s*\d+\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatCleanHeroHeadingTitle(params: {
  bundle: WeatherBundle;
  activeLocation: GeoLocation;
  identity: HeroProvinceIdentity;
}): string {
  const { bundle, activeLocation, identity } = params;
  const rawName = stripTechnicalStationNoise(
    (bundle.location.name || activeLocation.name || "").trim()
  );
  const rawDistrict = stripTechnicalStationNoise(
    (bundle.location.district || activeLocation.district || "").trim()
  );
  const country = (bundle.location.country || activeLocation.country || "").trim();

  if (identity.calibrationTier === "GLOBAL") {
    return country ? `${rawName}, ${country}` : rawName;
  }

  const provinceName = stripTechnicalStationNoise(identity.provinceName.trim());
  const normName = rawName.toLocaleLowerCase("tr-TR");
  const normDistrict = rawDistrict.toLocaleLowerCase("tr-TR");
  const normProvince = provinceName.toLocaleLowerCase("tr-TR");

  const hasSubName = Boolean(rawName && normName !== normProvince);
  const hasSubDistrict = Boolean(
    rawDistrict &&
      normDistrict !== normProvince &&
      normDistrict !== normName &&
      !normName.includes(normDistrict)
  );

  if (hasSubName && hasSubDistrict) {
    return `${rawName} · ${rawDistrict}, ${provinceName}`;
  }
  if (hasSubName) {
    return `${rawName}, ${provinceName}`;
  }
  if (rawDistrict && normDistrict !== normProvince) {
    return `${rawDistrict}, ${provinceName}`;
  }

  return country ? `${provinceName}, ${country}` : provinceName;
}

function WeatherGlyph({
  code,
  isNight = false,
  precipPhase,
  intensityMm = 0,
  phaseSeed = 0,
  className = "h-5 w-5"
}: {
  code: number;
  isNight?: boolean;
  precipPhase?: PrecipPhase;
  intensityMm?: number;
  phaseSeed?: number;
  className?: string;
}) {
  return (
    <AnimatedWeatherIcon
      code={code}
      isNight={isNight}
      precipPhase={precipPhase}
      intensityMm={intensityMm}
      phaseSeed={phaseSeed}
      className={className}
    />
  );
}

function WindCompassMini({ deg, beaufort = 2 }: { deg: number; beaufort?: number }) {
  const arcLen = Math.min(100, Math.max(12, (beaufort / 10) * 100));
  return (
    <svg viewBox="0 0 42 42" className="hidden xl:block h-10 w-10 shrink-0" aria-hidden="true">
      <circle
        cx="21"
        cy="21"
        r="17.5"
        fill="none"
        stroke="rgba(255,255,255,0.10)"
        strokeWidth="1.4"
      />
      <circle
        cx="21"
        cy="21"
        r="17.5"
        fill="none"
        stroke="var(--atmos-accent)"
        strokeOpacity="0.45"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray={`${arcLen * 1.1} 120`}
        transform="rotate(-90 21 21)"
      />
      <text x="21" y="8.5" textAnchor="middle" fill="rgba(186,210,235,0.8)" fontSize="5.8" fontFamily="monospace">
        K
      </text>
      <text x="34.5" y="23" textAnchor="middle" fill="rgba(167,180,200,0.45)" fontSize="5.2" fontFamily="monospace">
        D
      </text>
      <text x="21" y="36.8" textAnchor="middle" fill="rgba(167,180,200,0.45)" fontSize="5.2" fontFamily="monospace">
        G
      </text>
      <text x="7.2" y="23" textAnchor="middle" fill="rgba(167,180,200,0.45)" fontSize="5.2" fontFamily="monospace">
        B
      </text>
      <g
        style={{
          transformOrigin: "21px 21px",
          transform: `rotate(${deg}deg)`,
          transition: "transform 680ms cubic-bezier(0.22, 1, 0.36, 1)"
        }}
      >
        <line
          x1="21"
          y1="28.5"
          x2="21"
          y2="11.5"
          stroke="var(--atmos-accent)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <polygon points="21,8.5 18,14.5 24,14.5" fill="var(--atmos-accent)" />
        <circle cx="21" cy="21" r="2.1" fill="#090d16" stroke="var(--atmos-accent)" strokeWidth="1.3" />
      </g>
    </svg>
  );
}

function BarometerDialMini({
  pressure,
  delta3h = 0
}: {
  pressure: number;
  delta3h?: number;
}) {
  const clamped = Math.max(980, Math.min(1040, pressure));
  const frac = (clamped - 980) / 60;
  const angleDeg = -115 + frac * 230;
  const trendColor =
    delta3h >= 0.8 ? "#10b981" : delta3h <= -0.8 ? "#f59e0b" : "var(--atmos-accent)";

  return (
    <svg viewBox="0 0 46 38" className="hidden xl:block h-9 w-11 shrink-0" aria-hidden="true">
      <path
        d="M 7.5 30 A 16.5 16.5 0 1 1 38.5 30"
        fill="none"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 15.5 10.5 A 16.5 16.5 0 0 1 30.5 10.5"
        fill="none"
        stroke={trendColor}
        strokeOpacity="0.65"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <g
        style={{
          transformOrigin: "23px 22px",
          transform: `rotate(${angleDeg}deg)`,
          transition: "transform 680ms cubic-bezier(0.22, 1, 0.36, 1)"
        }}
      >
        <line
          x1="23"
          y1="22"
          x2="23"
          y2="8.5"
          stroke="#f3f6fb"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </g>
      <circle cx="23" cy="22" r="2.6" fill={trendColor} />
    </svg>
  );
}

const SunAndUvCard = memo(function SunAndUvCard({
  dayContext,
  isForecastLocked,
  timeLabel
}: {
  dayContext: TemporalDayContext;
  isForecastLocked: boolean;
  timeLabel: string;
}) {
  const progress = Math.max(0, Math.min(1, dayContext.solarArcProgress));
  const angle = Math.PI * (1 - progress);
  const cx = 110 + Math.cos(angle) * 84;
  const cy = 90 - Math.sin(angle) * 72;
  const isUp = !dayContext.isNight;
  const arcTotal = 250;
  const elevRounded = Math.round(dayContext.solarElevationDeg * 10) / 10;

  return (
    <div className="surface-panel p-5 flex flex-col justify-between gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-display text-sm font-semibold text-ink-primary">
            Güneş & UV
          </span>
          <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary tabular">
            {isForecastLocked ? timeLabel : dayContext.dayName}
          </span>
        </div>
        <span className="font-mono text-xs text-ink-muted tabular">
          {elevRounded > 0 ? `+${elevRounded}°` : `${elevRounded}°`} ·{" "}
          {dayContext.dayDurationLabelTr}
        </span>
      </div>

      <svg viewBox="0 0 220 102" className="h-24 w-full overflow-visible" aria-hidden="true">
        <defs>
          <linearGradient id="solarArcGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#fb923c" />
            <stop offset="50%" stopColor="#fcd34d" />
            <stop offset="100%" stopColor="#f59e0b" />
          </linearGradient>
          <radialGradient id="sunCorona" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={isUp ? "rgba(251,191,36,0.75)" : "rgba(147,197,253,0.5)"} />
            <stop offset="100%" stopColor="rgba(251,191,36,0)" />
          </radialGradient>
        </defs>
        <line
          x1="14"
          y1="90"
          x2="206"
          y2="90"
          stroke="rgba(255,255,255,0.14)"
          strokeDasharray="3 3"
        />
        <path
          d="M 26 90 A 84 72 0 0 1 194 90"
          fill="none"
          stroke="rgba(255, 255, 255, 0.12)"
          strokeWidth="2"
          strokeDasharray="4 4"
        />
        <path
          d="M 26 90 A 84 72 0 0 1 194 90"
          fill="none"
          stroke="url(#solarArcGrad)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray={`${(progress * arcTotal).toFixed(1)} ${arcTotal}`}
        />
        <circle cx={cx} cy={cy} r="16" fill="url(#sunCorona)" />
        <circle
          cx={cx}
          cy={cy}
          r="5.8"
          fill={isUp ? "#fbbf24" : "#93c5fd"}
          stroke="#f8fbff"
          strokeWidth="1.6"
        />
      </svg>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-xs tabular">
          <span className="flex items-center gap-1.5 text-ink-secondary">
            <Sunrise aria-hidden="true" className="h-3.5 w-3.5 text-signal-amber" />
            <span className="font-mono text-ink-primary">{dayContext.sunriseClock}</span>
          </span>
          <span className="font-mono text-[11px] text-ink-secondary text-center">
            UV <strong className="text-ink-primary">{dayContext.uvCurrent.toFixed(1)}</strong> · Maks{" "}
            <strong className="text-ink-primary">{dayContext.uvDayMax.toFixed(1)}</strong> (
            {classifyUvIndex(dayContext.uvDayMax)})
          </span>
          <span className="flex items-center gap-1.5 text-ink-secondary">
            <Sunset aria-hidden="true" className="h-3.5 w-3.5 text-signal-amber" />
            <span className="font-mono text-ink-primary">{dayContext.sunsetClock}</span>
          </span>
        </div>
        <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500">
          <div
            aria-hidden="true"
            className="absolute top-0 bottom-0 w-0.5 bg-white/55 transition-all duration-500"
            style={{ left: `${Math.min(97, (dayContext.uvDayMax / 11) * 100)}%` }}
          />
          <div
            className="h-full w-2 rounded-full bg-white shadow-[0_0_8px_#fff] transition-all duration-500"
            style={{ marginLeft: `${Math.min(94, (dayContext.uvCurrent / 11) * 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
});

function EmptyHeroRetryStatus({ isOffline }: { isOffline: boolean }) {
  const retryCountdownSec = useWeatherRetryCountdown();
  return (
    <p className="font-mono text-xs text-ink-muted tabular">
      {isOffline
        ? "İnternet bağlantısı geldiğinde otomatik olarak yüklenecek."
        : retryCountdownSec !== null && retryCountdownSec > 0
          ? `${retryCountdownSec} sn içinde otomatik olarak yeniden denenecek.`
          : "Arka planda bağlantı bekleniyor."}
    </p>
  );
}

export default function HeroSceneView() {
  const {
    bundle,
    activeLocation,
    isFavorite,
    addFavorite,
    removeFavorite,
    unit
  } = useWeatherData();
  const {
    frameIndex,
    setFrameIndex,
    hourlyHorizon,
    setHourlyHorizon,
    focusedDate,
    setFocusedDate,
    temporalView: scrubTemporalView
  } = useWeatherScrub();
  const {
    loading,
    isRevalidating,
    error,
    isStale,
    isOffline,
    refreshWeather
  } = useWeatherStatus();

  const [copiedLink, setCopiedLink] = useState(false);

  const temporalView = useMemo(
    () => (bundle ? (scrubTemporalView ?? resolveActiveTemporalView(bundle, frameIndex)) : null),
    [bundle, scrubTemporalView, frameIndex]
  );

  const provinceIdentity = useMemo(
    () => (bundle ? resolveHeroProvinceIdentity(bundle, activeLocation) : null),
    [bundle, activeLocation]
  );

  const waterBodyBadge = useMemo(
    () =>
      bundle && provinceIdentity
        ? resolveWaterBodyBadge(bundle, provinceIdentity, unit)
        : null,
    [bundle, provinceIdentity, unit]
  );

  const activeHazardChips = useMemo(
    () =>
      temporalView
        ? buildActiveHeroHazardChips({
            telemetry: temporalView.telemetry,
            stormScore: temporalView.stormChip.score,
            unit
          })
        : [],
    [temporalView, unit]
  );

  // Paylaşım zamanlayıcısı (hook'lar erken dönüşlerden önce tanımlanmalı)
  const shareTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
    };
  }, []);

  if (!bundle || !temporalView || !provinceIdentity) {
    if (loading && !error) {
      return (
        <div className="mx-auto max-w-xl px-4 py-24 text-center space-y-4">
          <div className="surface-panel p-8 space-y-3">
            <RefreshCw aria-hidden="true" className="mx-auto h-6 w-6 animate-spin text-[var(--atmos-accent)]" />
            <h1 className="font-display text-xl font-semibold text-ink-primary">
              {activeLocation.name} Verileri Hazırlanıyor
            </h1>
            <p className="text-sm text-ink-secondary">
              Hava durumu verileri yükleniyor...
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="mx-auto max-w-xl px-4 py-24 text-center space-y-4">
        <div className="surface-panel p-8 space-y-4">
          <h1 className="font-display text-xl font-semibold text-ink-primary">
            {activeLocation.name} Verileri Şu An Alınamıyor
          </h1>
          <p className="text-sm text-ink-secondary">
            {error ?? "İnternet bağlantınızı kontrol edip yeniden deneyin."}
          </p>
          <EmptyHeroRetryStatus isOffline={isOffline} />
          <button
            type="button"
            onClick={() => void refreshWeather()}
            className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-sm font-medium text-ink-primary hover:bg-white/15"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading || isRevalidating ? "animate-spin" : ""}`} />
            Yeniden Dene
          </button>
        </div>
      </div>
    );
  }

  const { telemetry, dayContext } = temporalView;
  const engineMeta = bundle.hybrid?.engineMeta;

  const locElevM =
    typeof bundle.location.elevation === "number" &&
    Number.isFinite(bundle.location.elevation)
      ? bundle.location.elevation
      : activeLocation.elevation;

  const cleanHeroTitle = formatCleanHeroHeadingTitle({
    bundle,
    activeLocation,
    identity: provinceIdentity
  });

  const isObservatoryPromoted = Boolean(
    bundle.snowAndLightning &&
      ((bundle.storm?.score ?? 0) >= 35 ||
        (bundle.daily[0]?.airSnowSumCm ?? 0) >= 0.5 ||
        (bundle.snowAndLightning.peak48hLightningProbPct ?? 0) >= 25 ||
        bundle.snowAndLightning.lightningRadar.safetyLevel === "shelter_now" ||
        bundle.snowAndLightning.lightningRadar.safetyLevel === "caution_30_30")
  );

  const handleJumpToDayHour = (idx: number) => {
    setFrameIndex(idx);
    const ymd = bundle.hourly[idx]?.time.slice(0, 10);
    if (ymd) setFocusedDate(ymd);
  };

  const handleShareStation = async () => {
    const shareHref = buildLocationHref("/", bundle.location);
    const url = `${window.location.origin}${shareHref}`;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: bundle.location.name, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      if (shareTimerRef.current !== null) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => setCopiedLink(false), 2000);
    } catch (err) {
      // Paylaşımı kullanıcı iptal ettiyse sessiz geç; diğer hatalarda bildir.
      if (err instanceof DOMException && err.name === "AbortError") return;
      window.alert("Bağlantı kopyalanamadı. Adresi tarayıcı çubuğundan kopyalayabilirsiniz.");
    }
  };

  const fav = isFavorite(activeLocation);

  const isArchiveMode = isStale || isOffline;
  const statusPillBorder = isArchiveMode
    ? "border-signal-amber/40 bg-[#171107]/80 text-amber-100"
    : "border-white/15 bg-[#080d18]/[0.88] text-ink-primary";
  const statusBeaconColor = isArchiveMode ? "#f59e0b" : "var(--atmos-accent)";
  const statusTimeText = isArchiveMode
    ? temporalView.frameIndex === 0
      ? `Son kayıt · ${formatClockTr(bundle.fetchedAt, bundle.timezone)} (${formatFreshnessAgeTr(bundle.fetchedAt)})`
      : telemetry.timeLabel
    : telemetry.timeLabel;

  const isWetTile =
    telemetry.isWetActive && telemetry.precipIntensity.tier !== "none";
  const precipTileTitle = isWetTile
    ? telemetry.precipIntensity.fullLabelTr ||
      telemetry.precipIntensity.shortBadgeTr ||
      telemetry.condition
    : "Yağış Yok";
  const precipTileSubline = isWetTile
    ? `${formatLocalizedPrecipRate(telemetry, unit)} · %${telemetry.precipProbability}`
    : telemetry.precipProbability >= 15
      ? `Yağış İhtimali %${telemetry.precipProbability}`
      : telemetry.temperature <= 1.0 ||
          (telemetry.icingRisk && telemetry.icingRisk !== "none")
        ? "Don / Buzlanma Riski"
        : "Kuru";

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-8">
      {/* KATMAN 1: HERO ÜST KOKPİT & ZAMAN KAYDIRICISI */}
      <section className="py-2">
        <div className="grid gap-7 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-end">
          {/* Sol: Seçili Konum, Küsüratlı Odometre Sıcaklık ve Aktif Hava Uyarıları */}
          <div className="atmos-enter-1 min-w-0 space-y-4">
            {/* Kompakt Saat & Aksiyon Şeridi */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
              <span className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 font-mono tabular ${statusPillBorder}`}>
                <span className="relative flex h-2 w-2">
                  {!isArchiveMode && (
                    <span
                      className="atmos-beacon-ring absolute inline-flex h-full w-full rounded-full"
                      style={{ backgroundColor: statusBeaconColor }}
                    />
                  )}
                  <span
                    className="relative inline-flex h-2 w-2 rounded-full"
                    style={{ backgroundColor: statusBeaconColor }}
                  />
                </span>
                <span>{statusTimeText}</span>
              </span>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    atmosUiSfx.playChime(!fav);
                    if (fav) removeFavorite(activeLocation.id);
                    else addFavorite(activeLocation);
                  }}
                  title={fav ? "Favorilerden çıkar" : "Favorilere kaydet"}
                  aria-label={fav ? "Favorilerden çıkar" : "Favorilere kaydet"}
                  className={`atmos-btn flex h-7 w-7 items-center justify-center rounded-lg border ${
                    fav
                      ? "border-signal-amber/45 bg-signal-amber/15 text-amber-200"
                      : "border-white/10 bg-[#080d18]/[0.86] text-ink-secondary hover:text-ink-primary"
                  }`}
                >
                  <Star aria-hidden="true" className={`h-3.5 w-3.5 transition-transform ${fav ? "fill-amber-300 text-amber-300 scale-110" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    atmosUiSfx.playNavTick();
                    void refreshWeather();
                  }}
                  disabled={loading || isRevalidating}
                  aria-busy={loading || isRevalidating}
                  title="Verileri güncelle"
                  aria-label="Verileri güncelle"
                  className="atmos-btn flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-[#080d18]/[0.86] text-ink-secondary hover:text-ink-primary"
                >
                  <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading || isRevalidating ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    atmosUiSfx.playChime(true);
                    void handleShareStation();
                  }}
                  title={copiedLink ? "Bağlantı kopyalandı" : "Konum bağlantısını paylaş"}
                  aria-label="Konum bağlantısını paylaş"
                  className={`atmos-btn flex h-7 w-7 items-center justify-center rounded-lg border ${
                    copiedLink
                      ? "border-signal-emerald/45 bg-signal-emerald/15 text-signal-emerald"
                      : "border-white/10 bg-[#080d18]/[0.86] text-ink-secondary hover:text-ink-primary"
                  }`}
                >
                  {copiedLink ? <Check aria-hidden="true" className="h-3.5 w-3.5" /> : <Share2 aria-hidden="true" className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h1 className="font-display text-2xl font-semibold tracking-tight text-ink-primary sm:text-3xl drop-shadow-[0_2px_18px_rgba(0,0,0,0.5)]">
                  {cleanHeroTitle}
                </h1>
                {locElevM !== undefined && (
                  <span className="rounded-lg border border-white/12 bg-[#080d18]/80 px-2.5 py-0.5 font-mono text-xs text-ink-secondary tabular">
                    {formatElevation(locElevM, unit)}
                  </span>
                )}
              </div>

              <div className="mt-2.5 flex flex-wrap items-baseline gap-4 sm:gap-5">
                <span
                  className="font-display text-5xl sm:text-7xl lg:text-[5.5rem] xl:text-[6.5rem] font-bold tracking-tight text-ink-primary tabular leading-none whitespace-nowrap"
                  style={{
                    textShadow: "0 10px 42px rgba(var(--atmos-accent-rgb), 0.22)"
                  }}
                >
                  <AnimatedNumber value={formatTemperature(telemetry.temperature, unit)} />
                </span>
                <div className="min-w-0 space-y-1.5">
                  <p className="flex items-center gap-2.5 font-display text-xl font-medium text-ink-primary sm:text-2xl">
                    <WeatherGlyph
                      code={telemetry.weatherCode}
                      isNight={dayContext.isNight}
                      precipPhase={telemetry.isWetActive ? telemetry.precipPhase : "none"}
                      intensityMm={telemetry.isWetActive ? telemetry.precipitation : 0}
                      phaseSeed={temporalView.frameIndex}
                      className="h-8 w-8 shrink-0"
                    />
                    <span>{telemetry.condition}</span>
                  </p>
                  <p className="text-sm text-ink-secondary tabular">
                    Hissedilen{" "}
                    <strong className="font-mono font-medium text-ink-primary">
                      <AnimatedNumber value={formatTemperature(telemetry.apparentTemperature, unit)} />
                    </strong>
                    {" · "}
                    <span className="font-mono text-ink-primary">
                      {dayContext.dayName} · Min {formatTemperature(dayContext.tempMin, unit)} / Maks{" "}
                      {formatTemperature(dayContext.tempMax, unit)}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* Yalnızca gerçek aktif hava tehlikesi veya doğrudan kıyı/göl su sıcaklığı varsa görünen sade çipler */}
            {(waterBodyBadge || activeHazardChips.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 text-xs tabular">
                {waterBodyBadge && (
                  <span
                    title={waterBodyBadge.tooltipTr}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-[#08121f]/[0.88] px-3 py-1.5 font-mono text-cyan-100"
                  >
                    <Waves aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                    <span>
                      {waterBodyBadge.shortLabelTr} ·{" "}
                      <strong className="text-white">
                        {formatTemperature(waterBodyBadge.tempC, unit, {
                          decimals: 1,
                          showUnit: true
                        })}
                      </strong>
                    </span>
                  </span>
                )}

                {activeHazardChips.map((chip) => {
                  const chipToneCls =
                    chip.tone === "rose"
                      ? "border-rose-400/40 bg-rose-500/14 text-rose-100"
                      : chip.tone === "amber"
                        ? "border-signal-amber/40 bg-signal-amber/14 text-amber-100"
                        : "border-sky-400/35 bg-sky-500/12 text-sky-100";
                  return (
                    <span
                      key={chip.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium ${chipToneCls}`}
                    >
                      {chip.kind === "snow" || chip.kind === "frost" ? (
                        <Snowflake aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                      ) : chip.kind === "lightning" ? (
                        <Zap aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-amber" />
                      ) : chip.kind === "wind" ? (
                        <Wind aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-amber" />
                      ) : chip.kind === "precip" ? (
                        <Droplets aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                      ) : (
                        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-amber" />
                      )}
                      <span>{chip.label}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          {/* Sağ: 2x3 Zaman-Duyarlı Durum Özeti Paneli */}
          <div className="atmos-enter-2 surface-panel p-3.5 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-secondary">
                {temporalView.cockpitTitleTr}
              </h2>
              <span className="font-mono text-xs text-ink-secondary tabular">
                {temporalView.frameIndex === 0 ? "Anlık Durum" : telemetry.timeLabel}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:gap-2.5 sm:grid-cols-3 tabular">
              <div className="surface-tile min-w-0 p-2.5 sm:p-3 space-y-1">
                <div className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                  <span className="truncate">Rüzgar</span>
                  <Wind aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                </div>
                <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-base sm:text-lg font-semibold tracking-tight sm:tracking-normal text-ink-primary whitespace-nowrap truncate">
                      <AnimatedNumber value={formatWindSpeed(telemetry.windSpeed, unit)} />
                    </p>
                    <p className="flex items-center gap-1 text-[11px] text-ink-muted">
                      <Compass aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--atmos-accent)]" />
                      <span className="min-w-0 break-words">
                        {windDirectionToCompass(telemetry.windDirection)} · Hamle{" "}
                        {formatWindSpeed(telemetry.windGusts, unit)}
                      </span>
                    </p>
                  </div>
                  <div className="hidden xl:block shrink-0">
                    <WindCompassMini
                      deg={telemetry.windDirection}
                      beaufort={telemetry.beaufort.scale}
                    />
                  </div>
                </div>
              </div>

              <div className="surface-tile min-w-0 p-2.5 sm:p-3 space-y-1">
                <div className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                  <span className="truncate">Nem & Çiy</span>
                  <Droplets aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                </div>
                <div className="min-w-0">
                  <p className="font-mono text-base sm:text-lg font-semibold tracking-tight sm:tracking-normal text-ink-primary">
                    <AnimatedNumber value={`%${telemetry.humidity}`} />
                  </p>
                  <p className="text-xs text-ink-muted truncate">
                    Çiy {formatTemperature(telemetry.dewPoint, unit)}
                  </p>
                </div>
              </div>

              <div className="surface-tile min-w-0 p-2.5 sm:p-3 space-y-1">
                <div className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                  <span className="min-w-0 break-words" title="Basınç, bölgedeki en yakın istasyonun deniz seviyesine indirgenmiş değeridir">Basınç (deniz seviyesi)</span>
                  <Gauge aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-base sm:text-lg font-semibold tracking-tight sm:tracking-normal text-ink-primary whitespace-nowrap truncate">
                      <AnimatedNumber value={formatPressure(telemetry.pressure, unit)} />
                    </p>
                    <p
                      className="flex items-center gap-1 text-[11px] text-ink-muted"
                      title={telemetry.pressureTrendDetail}
                    >
                      {telemetry.pressureTrend.includes("yükseliyor") ? (
                        <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-emerald" />
                      ) : telemetry.pressureTrend.includes("düşüyor") ? (
                        <ArrowDownRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-amber" />
                      ) : (
                        <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                      )}
                      <span className="min-w-0 break-words">{formatPressureDelta(telemetry.pressureDelta3h, unit)}</span>
                    </p>
                  </div>
                  <div className="hidden xl:block shrink-0">
                    <BarometerDialMini
                      pressure={telemetry.pressure}
                      delta3h={telemetry.pressureDelta3h}
                    />
                  </div>
                </div>
              </div>

              <div className="surface-tile min-w-0 p-2.5 sm:p-3 space-y-1">
                <div className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                  <span className="truncate">Bulut & UV</span>
                  <Cloud aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                </div>
                <div className="min-w-0">
                  <p className="font-mono text-base sm:text-lg font-semibold tracking-tight sm:tracking-normal text-ink-primary">
                    <AnimatedNumber value={`%${telemetry.cloudCover}`} />
                  </p>
                  <p className="text-xs text-ink-muted truncate">
                    UV {telemetry.uvIndex.toFixed(1)} · {telemetry.uvLabel}
                  </p>
                </div>
              </div>

              <div className="surface-tile min-w-0 p-2.5 sm:p-3 space-y-1">
                <div className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                  <span className="truncate">Görüş</span>
                  <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                </div>
                <div className="min-w-0">
                  <p className="font-mono text-base sm:text-lg font-semibold tracking-tight sm:tracking-normal text-ink-primary truncate">
                    <AnimatedNumber value={formatDistance(telemetry.visibilityKm, unit)} />
                  </p>
                  <p className="text-xs text-ink-muted truncate">
                    {telemetry.visibilityKm >= 10
                      ? "Açık"
                      : telemetry.visibilityKm >= 4
                        ? "Puslu"
                        : "Kısıtlı"}
                  </p>
                </div>
              </div>

              <div className="surface-tile min-w-0 p-2.5 sm:p-3 space-y-1">
                <div className="flex items-center justify-between gap-1 text-xs text-ink-muted">
                  <span className="truncate">Yağış Durumu</span>
                  {telemetry.precipPhase === "snow" || telemetry.airSnowCm > 0 ? (
                    <Snowflake aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                  ) : (
                    <Droplets aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]" />
                  )}
                </div>
                <div className="min-w-0">
                  <p
                    className={`font-display text-sm sm:text-base font-semibold leading-snug line-clamp-2 break-words ${
                      isWetTile ? "text-[var(--atmos-accent)]" : "text-ink-primary"
                    }`}
                    title={
                      isWetTile
                        ? telemetry.precipIntensity.fullLabelTr || precipTileTitle
                        : precipTileTitle
                    }
                  >
                    {precipTileTitle}
                  </p>
                  <p className="font-mono text-[11px] text-ink-muted truncate">
                    {precipTileSubline}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

      </section>

      {/* KATMAN 2: BİRLEŞİK SAATLİK HAVA DURUMU & 3D ZAMAN OYNATICISI */}
      <section id="saatlik" className="atmos-enter-3 scroll-mt-28 sm:scroll-mt-20 atmos-cv-auto">
        <HourlyForecastStrip
          hourly={bundle.hourly}
          daily={bundle.daily}
          minutely15={bundle.minutely15}
          unit={unit}
          selectedIndex={frameIndex}
          onSelectIndex={setFrameIndex}
          onSelectHour={setFrameIndex}
          horizonHours={hourlyHorizon}
          onHorizonChange={setHourlyHorizon}
          canonicalNow={bundle.current}
          focusedDate={focusedDate}
          onFocusDate={setFocusedDate}
          baseElevationM={locElevM}
          subHourOffsetFrac={bundle.current.subHourOffsetFrac}
          location={bundle.location}
        />
      </section>

      {/* KATMAN 3: TEKİL KANONİK 15DK RADAR NOWCAST ŞERİDİ */}
      <RadarNowcastRibbon
        minutely15={bundle.minutely15}
        hourly={bundle.hourly}
        engineMeta={engineMeta}
        frameIndex={frameIndex}
        unit={unit}
      />

      {/* AKTİF ALARM TERFİSİ: Seçili konumda aktif fırtına/kar/şimşek varsa Günlük Tahmin üstüne çıkar */}
      {isObservatoryPromoted && bundle.snowAndLightning && (
        <SnowAndLightningObservatory
          cityName={bundle.location.name}
          location={bundle.location}
          daily={bundle.daily}
          hourly={bundle.hourly}
          subseasonal={bundle.subseasonal}
          summary={bundle.snowAndLightning}
          cryosphere={bundle.cryosphere}
          temporalLightningRadar={temporalView.lightningRadar}
          focusedDate={focusedDate}
          onSelectDate={setFocusedDate}
          selectedHourIndex={frameIndex}
          onSelectHourIndex={setFrameIndex}
          unit={unit}
        />
      )}

      {/* KATMAN 4: 7–30 GÜNLÜK TAHMİN + GÜNEŞ/UV & HAVA KALİTESİ */}
      <section
        id="haftalik"
        className="scroll-mt-28 sm:scroll-mt-20 atmos-cv-auto grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)]"
      >
        <ExtendedDailyForecastPanel
          daily={bundle.daily}
          subseasonal={bundle.subseasonal}
          hourly={bundle.hourly}
          ensembleMembers={bundle.hybrid.ensembleMembers}
          unit={unit}
          selectedHourIndex={frameIndex}
          activeDateYmd={frameIndex > 0 ? dayContext.date : (focusedDate ?? dayContext.date)}
          baseElevationM={locElevM}
          onJumpToHourIndex={handleJumpToDayHour}
        />

        <div className="flex flex-col gap-5">
          <SunAndUvCard
            dayContext={dayContext}
            isForecastLocked={temporalView.frameIndex > 0}
            timeLabel={telemetry.timeLabel}
          />

          <div
            id="hava-kalitesi"
            className="scroll-mt-28 sm:scroll-mt-20 surface-panel flex-1 p-5 flex flex-col justify-between space-y-3 tabular"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-display text-sm font-semibold text-ink-primary">
                Hava Kalitesi
              </span>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                <span className="text-ink-secondary">
                  EAQI {bundle.airQuality.europeanAqi} · {bundle.airQuality.label}
                  {temporalView.frameIndex > 0 ? " (Şimdi)" : ""}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="surface-tile p-2.5">
                <span className="text-ink-muted">PM2.5</span>
                <p className="font-mono font-medium text-ink-primary">
                  {bundle.airQuality.pm25} µg/m³
                </p>
              </div>
              <div className="surface-tile p-2.5">
                <span className="text-ink-muted">PM10</span>
                <p className="font-mono font-medium text-ink-primary">
                  {bundle.airQuality.pm10} µg/m³
                </p>
              </div>
              <div className="surface-tile p-2.5">
                <span className="text-ink-muted">Ozon (O₃)</span>
                <p className="font-mono font-medium text-ink-primary">
                  {bundle.airQuality.ozone} µg/m³
                </p>
              </div>
              <div className="surface-tile p-2.5">
                <span className="text-ink-muted">NO₂ / Toz</span>
                <p className="font-mono font-medium text-ink-primary">
                  {bundle.airQuality.no2} / {bundle.airQuality.dust} µg/m³
                </p>
              </div>
            </div>
            <p className="font-mono text-[11px] text-ink-muted">
              Baskın kirletici:{" "}
              <strong className="text-ink-secondary">
                {bundle.airQuality.dominantPollutant}
              </strong>{" "}
              ({bundle.airQuality.dominantValueText})
            </p>
          </div>
        </div>
      </section>

      {/* KATMAN 5: SEÇİLİ KONUM AKTİF KAR & ŞİMŞEK RASATHANESİ (Sakin modda otomatik gizlenir) */}
      {!isObservatoryPromoted && bundle.snowAndLightning && (
        <SnowAndLightningObservatory
          cityName={bundle.location.name}
          location={bundle.location}
          daily={bundle.daily}
          hourly={bundle.hourly}
          subseasonal={bundle.subseasonal}
          summary={bundle.snowAndLightning}
          cryosphere={bundle.cryosphere}
          temporalLightningRadar={temporalView.lightningRadar}
          focusedDate={focusedDate}
          onSelectDate={setFocusedDate}
          selectedHourIndex={frameIndex}
          onSelectHourIndex={setFrameIndex}
          unit={unit}
        />
      )}
    </div>
  );
}
