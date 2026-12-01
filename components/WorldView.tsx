"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Clock,
  CloudRain,
  Droplets,
  Gauge,
  Globe,
  MapPin,
  Mountain,
  Radio,
  RefreshCw,
  Search,
  Snowflake,
  Star,
  Thermometer,
  Waves,
  Wind
} from "lucide-react";
import { useWeatherData, useWeatherStatus } from "@/context/WeatherContext";
import {
  canonicalizeCuratedTrId,
  extractBundleProvinceCode,
  extractLocationProvinceCode,
  isClientCacheLocationCompatible,
  normalizeProvinceCodeToken,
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
import { isTrProvinceCode, type TrProvinceCode } from "@/lib/provinces/types";
import { resolveActiveTemporalView } from "@/lib/temporal-view";
import {
  ATMOS_REFRESH_ALL_EVENT,
  buildWeatherApiUrl,
  canonicalizeStationIdentity,
  formatDistance,
  formatElevation,
  formatLatLon,
  formatPrecip,
  formatPressure,
  formatPressureDelta,
  formatTemperature,
  formatWindSpeed,
  GLOBE_CITIES,
  PRESET_CITIES,
  windDirectionToCompass
} from "@/lib/weather-client";
import type {
  GeoLocation,
  MetarObservation,
  PrecipPhase,
  UnitSystem,
  WeatherBundle
} from "@/lib/weather-types";
import { atmosUiSfx } from "@/lib/ui-sfx";
import type {
  DecodedTr81Province,
  DecodedTr81Topology,
  LiveRadarFrameState,
  ReverseGeocodeResponsePayload,
  TrProvinceCenterMeta
} from "./LiveRadarMap";
import AnimatedNumber from "./AnimatedNumber";
import AnimatedWeatherIcon from "./AnimatedWeatherIcon";

const LiveRadarMap = dynamic(() => import("./LiveRadarMap"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#070c16] font-mono text-xs text-ink-muted">
      Doppler yağış radarı hazırlanıyor...
    </div>
  )
});

const GlobeScene = dynamic(() => import("./GlobeScene"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#05080f] text-xs font-mono text-ink-muted">
      3D Dünya Küresi yükleniyor...
    </div>
  )
});

const TR_PROVINCE_NAMES_BY_PLATE: readonly string[] = [
  "",
  "Adana", "Adıyaman", "Afyonkarahisar", "Ağrı", "Amasya", "Ankara", "Antalya", "Artvin", "Aydın", "Balıkesir",
  "Bilecik", "Bingöl", "Bitlis", "Bolu", "Burdur", "Bursa", "Çanakkale", "Çankırı", "Çorum", "Denizli",
  "Diyarbakır", "Edirne", "Elazığ", "Erzincan", "Erzurum", "Eskişehir", "Gaziantep", "Giresun", "Gümüşhane", "Hakkari",
  "Hatay", "Isparta", "Mersin", "İstanbul", "İzmir", "Kars", "Kastamonu", "Kayseri", "Kırklareli", "Kırşehir",
  "Kocaeli", "Konya", "Kütahya", "Malatya", "Manisa", "Kahramanmaraş", "Mardin", "Muğla", "Muş", "Nevşehir",
  "Niğde", "Ordu", "Rize", "Sakarya", "Samsun", "Siirt", "Sinop", "Sivas", "Tekirdağ", "Tokat",
  "Trabzon", "Tunceli", "Şanlıurfa", "Uşak", "Van", "Yozgat", "Zonguldak", "Aksaray", "Bayburt", "Karaman",
  "Kırıkkale", "Batman", "Şırnak", "Bartın", "Ardahan", "Iğdır", "Yalova", "Karabük", "Kilis", "Osmaniye", "Düzce"
];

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
  /bursa|uludağ|uludag|17116|17676|ltbr|mudanya|gemlik|osmangazi|nilüfer|nilufer/i;

const WORLD_PRECIP_PHASE_LABELS_TR: Readonly<Record<PrecipPhase, string>> = Object.freeze({
  none: "Yağış Yok",
  rain: "Yağmur",
  snow: "Kar",
  sleet: "Karla Karışık Yağmur",
  freezing_rain: "Donan Yağmur",
  hail: "Dolu"
});

export function formatWorldPrecipPhaseTr(phase: PrecipPhase | undefined): string {
  if (!phase) return WORLD_PRECIP_PHASE_LABELS_TR.none;
  return WORLD_PRECIP_PHASE_LABELS_TR[phase] ?? WORLD_PRECIP_PHASE_LABELS_TR.none;
}

export interface WorldPointTelemetrySummary {
  temperatureC: number;
  temperatureLabel: string;
  apparentTemperatureC: number;
  apparentTemperatureLabel: string;
  condition: string;
  weatherCode: number;
  isNight: boolean;
  isWetActive: boolean;
  precipitationMm: number;
  precipitationLabel: string;
  precipProbabilityPct: number;
  precipProbabilityLabel: string;
  precipPhase: PrecipPhase;
  precipPhaseLabelTr: string;
  airSnowProbPct: number;
  airSnowProbLabel: string | null;
  showSnowLine: boolean;
  snowLineM: number | null;
  snowLineLabel: string | null;
  freezingLevelM: number | null;
  freezingLevelTitleTr: string;
  freezingLevelLabel: string;
}

/**
 * Computes the exact SSOT point-card telemetry for `WorldView` strictly from
 * `resolveActiveTemporalView(pointBundle, 0)` (`telemetry`), guaranteeing 100%
 * decimal-for-decimal parity with the primary Weather ("Hava") tab (`HeroSceneView`).
 */
export function resolveWorldPointTelemetrySummary(
  pointBundle: WeatherBundle,
  unit: UnitSystem = "metric"
): WorldPointTelemetrySummary {
  const temporal = resolveActiveTemporalView(pointBundle, 0);
  const { telemetry, dayContext } = temporal;

  const precipitationMm = telemetry.isWetActive ? telemetry.precipitation : 0;
  const precipPhase: PrecipPhase = telemetry.isWetActive ? telemetry.precipPhase : "none";
  const rawSnowLine = telemetry.snowLineM ?? telemetry.snowLineElevationM;
  const snowLineM =
    telemetry.showSnowLine && rawSnowLine !== null && Number.isFinite(rawSnowLine)
      ? rawSnowLine
      : null;

  return {
    temperatureC: telemetry.temperature,
    temperatureLabel: formatTemperature(telemetry.temperature, unit),
    apparentTemperatureC: telemetry.apparentTemperature,
    apparentTemperatureLabel: formatTemperature(telemetry.apparentTemperature, unit),
    condition: telemetry.condition,
    weatherCode: telemetry.weatherCode,
    isNight: dayContext.isNight,
    isWetActive: telemetry.isWetActive,
    precipitationMm,
    precipitationLabel: formatPrecip(precipitationMm, unit),
    precipProbabilityPct: telemetry.precipProbability,
    precipProbabilityLabel: `PoP %${telemetry.precipProbability}`,
    precipPhase,
    precipPhaseLabelTr: formatWorldPrecipPhaseTr(precipPhase),
    airSnowProbPct: telemetry.airSnowProbPct,
    airSnowProbLabel:
      telemetry.airSnowProbPct > 0 ? `Kar İhtimali %${telemetry.airSnowProbPct}` : null,
    showSnowLine: telemetry.showSnowLine,
    snowLineM,
    snowLineLabel: snowLineM !== null ? formatElevation(snowLineM, unit) : null,
    freezingLevelM: telemetry.freezingLevelM,
    freezingLevelTitleTr: unit === "imperial" ? "32°F Sınırı" : "0°C Sınırı",
    freezingLevelLabel: formatElevation(telemetry.freezingLevelM, unit)
  };
}

function normalizeTrAsciiToken(raw: string): string {
  return raw
    .normalize("NFC")
    .trim()
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .replace(/ı/g, "i")
    .replace(/Ş/g, "s")
    .replace(/ş/g, "s")
    .replace(/Ğ/g, "g")
    .replace(/ğ/g, "g")
    .replace(/Ü/g, "u")
    .replace(/ü/g, "u")
    .replace(/Ö/g, "o")
    .replace(/ö/g, "o")
    .replace(/Ç/g, "c")
    .replace(/ç/g, "c")
    .replace(/Â/g, "a")
    .replace(/â/g, "a")
    .toLowerCase();
}

const CLIENT_ADMIN_TOKEN_TO_CODE: Readonly<Record<string, TrProvinceCode>> = (() => {
  const map: Record<string, TrProvinceCode> = {};
  for (let p = 1; p <= 81; p++) {
    const code = `TR-${String(p).padStart(2, "0")}` as TrProvinceCode;
    const norm = normalizeTrAsciiToken(TR_PROVINCE_NAMES_BY_PLATE[p]);
    map[norm] = code;
  }
  map["icel"] = "TR-33";
  map["afyon"] = "TR-03";
  map["antakya"] = "TR-31";
  map["izmit"] = "TR-41";
  map["adapazari"] = "TR-54";
  map["maras"] = "TR-46";
  map["urfa"] = "TR-63";
  map["antep"] = "TR-27";
  return Object.freeze(map);
})();

const REJECTED_GEO_REGION_NAMES = new Set([
  "marmara",
  "marmara bolgesi",
  "marmara region",
  "ege",
  "ege bolgesi",
  "aegean",
  "aegean region",
  "akdeniz",
  "akdeniz bolgesi",
  "mediterranean",
  "mediterranean region",
  "ic anadolu",
  "ic anadolu bolgesi",
  "central anatolia",
  "karadeniz",
  "karadeniz bolgesi",
  "black sea",
  "dogu anadolu",
  "dogu anadolu bolgesi",
  "guneydogu anadolu",
  "guneydogu anadolu bolgesi",
  "turkiye",
  "turkey"
]);

function inferTrProvinceCodeFromText(
  admin1?: string,
  name?: string,
  countryCode?: string
): TrProvinceCode | "GLOBAL" | null {
  if (countryCode && countryCode.toUpperCase() !== "TR") {
    return "GLOBAL";
  }
  for (const raw of [admin1, name]) {
    if (!raw) continue;
    const upper = raw.trim().toUpperCase();
    if (isTrProvinceCode(upper)) return upper;
    const parts = normalizeTrAsciiToken(raw)
      .split(/[·,/|()[\]\u2013\u2014-]+/)
      .map((s) => s.replace(/\b(?:ili|province|merkez)\b/g, "").trim())
      .filter(Boolean);
    for (const part of parts) {
      if (REJECTED_GEO_REGION_NAMES.has(part) || part.includes("bolgesi")) continue;
      const hit = CLIENT_ADMIN_TOKEN_TO_CODE[part];
      if (hit) return hit;
    }
  }
  return null;
}

function isGeographicRegionLabel(raw: string | undefined): boolean {
  if (!raw) return false;
  const norm = normalizeTrAsciiToken(raw);
  return REJECTED_GEO_REGION_NAMES.has(norm) || norm.includes("bolgesi") || norm.includes("region");
}

/**
 * Canonicalizes a location in `WorldView` while strictly preserving curated Turkish district/summit IDs
 * (`tr-XX-*`), off-center DEM coordinate IDs (`coord_*`), `district`, `provinceCode`, `elevation`, and `timezone`.
 */
export function canonicalizeWorldPointLocation(rawLoc: GeoLocation): GeoLocation {
  const canon = canonicalizeStationIdentity(rawLoc);
  const rawTrimmedId = typeof rawLoc.id === "string" ? rawLoc.id.trim() : "";
  const curatedTrId = canonicalizeCuratedTrId(rawTrimmedId);
  const derivedPc =
    normalizeProvinceCodeToken(rawLoc.provinceCode) ??
    extractLocationProvinceCode(rawLoc);

  if (
    curatedTrId &&
    curatedTrId !== "bursa-tr" &&
    !curatedTrId.startsWith("bursa-")
  ) {
    return {
      ...canon,
      id: rawTrimmedId,
      ...(rawLoc.name?.trim() ? { name: rawLoc.name.trim() } : {}),
      ...(rawLoc.admin1 && !isGeographicRegionLabel(rawLoc.admin1)
        ? { admin1: rawLoc.admin1.trim() }
        : {}),
      ...(rawLoc.district?.trim() ? { district: rawLoc.district.trim() } : {}),
      ...(derivedPc ? { provinceCode: derivedPc } : {}),
      ...(typeof rawLoc.elevation === "number" && Number.isFinite(rawLoc.elevation)
        ? { elevation: Math.round(rawLoc.elevation) }
        : {}),
      ...(rawLoc.timezone?.trim() ? { timezone: rawLoc.timezone.trim() } : {})
    };
  }

  if (
    rawTrimmedId.startsWith("coord_") &&
    canon.id !== "bursa-tr" &&
    !canon.id.startsWith("bursa-")
  ) {
    return {
      ...canon,
      id: rawTrimmedId,
      ...(rawLoc.name?.trim() ? { name: rawLoc.name.trim() } : {}),
      ...(rawLoc.admin1 && !isGeographicRegionLabel(rawLoc.admin1)
        ? { admin1: rawLoc.admin1.trim() }
        : {}),
      ...(rawLoc.district?.trim() ? { district: rawLoc.district.trim() } : {}),
      ...(derivedPc ? { provinceCode: derivedPc } : {}),
      ...(typeof rawLoc.elevation === "number" && Number.isFinite(rawLoc.elevation)
        ? { elevation: Math.round(rawLoc.elevation) }
        : {}),
      ...(rawLoc.timezone?.trim() ? { timezone: rawLoc.timezone.trim() } : {})
    };
  }

  return {
    ...canon,
    ...(rawLoc.district?.trim() && !canon.district
      ? { district: rawLoc.district.trim() }
      : {}),
    ...(derivedPc && !canon.provinceCode ? { provinceCode: derivedPc } : {}),
    ...(typeof rawLoc.elevation === "number" &&
    Number.isFinite(rawLoc.elevation) &&
    canon.elevation === undefined
      ? { elevation: Math.round(rawLoc.elevation) }
      : {}),
    ...(rawLoc.timezone?.trim() && !canon.timezone
      ? { timezone: rawLoc.timezone.trim() }
      : {})
  };
}

/**
 * Losslessly maps `/api/reverse-geocode` JSON fields (`id`, `name`, `admin1`, `district`,
 * `provinceCode`, `country`, `countryCode`, `elevation`, `timezone`) into `GeoLocation` for `WorldView`.
 */
export function mergeWorldReverseGeocodeLocation(params: {
  lat: number;
  lon: number;
  payload?: ReverseGeocodeResponsePayload | null;
  fallbackProvince?: { code: TrProvinceCode; nameTr: string } | null;
}): GeoLocation {
  const { lat, lon, payload, fallbackProvince } = params;
  const fallbackCoordLabel = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;

  const rawId =
    typeof payload?.id === "string" && payload.id.trim().length > 0
      ? payload.id.trim()
      : `coord_${lat.toFixed(4)}_${lon.toFixed(4)}`;

  const cleanName =
    typeof payload?.name === "string" &&
    payload.name.trim().length > 0 &&
    !isGeographicRegionLabel(payload.name)
      ? payload.name.trim()
      : fallbackProvince?.nameTr ?? fallbackCoordLabel;

  const cleanAdmin1 =
    typeof payload?.admin1 === "string" &&
    payload.admin1.trim().length > 0 &&
    !isGeographicRegionLabel(payload.admin1)
      ? payload.admin1.trim()
      : fallbackProvince?.nameTr;

  const cleanDistrict =
    typeof payload?.district === "string" &&
    payload.district.trim().length > 0 &&
    !isGeographicRegionLabel(payload.district)
      ? payload.district.trim()
      : undefined;

  const rawPayloadPc =
    typeof payload?.provinceCode === "string"
      ? payload.provinceCode.trim().toUpperCase()
      : "";
  const explicitPc =
    isTrProvinceCode(rawPayloadPc) || rawPayloadPc === "GLOBAL"
      ? rawPayloadPc
      : undefined;

  const rawPayloadCc =
    typeof payload?.countryCode === "string" && payload.countryCode.trim().length > 0
      ? payload.countryCode.trim().toUpperCase()
      : undefined;

  const resolvedProvinceCode =
    explicitPc ??
    fallbackProvince?.code ??
    (rawPayloadCc && rawPayloadCc !== "TR" ? "GLOBAL" : undefined);

  const resolvedCountryCode =
    rawPayloadCc ??
    (resolvedProvinceCode && isTrProvinceCode(resolvedProvinceCode) ? "TR" : undefined);

  const resolvedCountry =
    typeof payload?.country === "string" && payload.country.trim().length > 0
      ? payload.country.trim()
      : resolvedCountryCode === "TR" ||
          (resolvedProvinceCode !== undefined && isTrProvinceCode(resolvedProvinceCode))
        ? "Türkiye"
        : "Koordinat";

  const resolvedElevation =
    typeof payload?.elevation === "number" && Number.isFinite(payload.elevation)
      ? Math.round(payload.elevation)
      : undefined;

  const resolvedTimezone =
    typeof payload?.timezone === "string" && payload.timezone.trim().length > 0
      ? payload.timezone.trim()
      : resolvedCountryCode === "TR" ||
          (resolvedProvinceCode !== undefined && isTrProvinceCode(resolvedProvinceCode))
        ? "Europe/Istanbul"
        : undefined;

  return canonicalizeWorldPointLocation({
    id: rawId,
    name: cleanName,
    ...(cleanAdmin1 ? { admin1: cleanAdmin1 } : {}),
    ...(cleanDistrict ? { district: cleanDistrict } : {}),
    ...(resolvedProvinceCode ? { provinceCode: resolvedProvinceCode } : {}),
    country: resolvedCountry,
    ...(resolvedCountryCode ? { countryCode: resolvedCountryCode } : {}),
    lat,
    lon,
    ...(resolvedElevation !== undefined ? { elevation: resolvedElevation } : {}),
    ...(resolvedTimezone ? { timezone: resolvedTimezone } : {})
  });
}

/**
 * Enriches `selectedLoc` with verified `id`, `district`, `provinceCode`, `elevation`, and `timezone`
 * from a strictly compatible `pointBundle`, ensuring `"Hava Durumunda Aç"` (`promoteLocationWithBundle`
 * & `buildLocationHref("/", selectedLoc)`) never drops identity or elevation.
 */
export function enrichSelectedWorldLocation(
  baseLoc: GeoLocation,
  pointBundle: WeatherBundle | null,
  resolvedProvinceCode?: TrProvinceCode | "GLOBAL" | null
): GeoLocation {
  const bLoc = pointBundle?.location;
  const effectivePc =
    normalizeProvinceCodeToken(baseLoc.provinceCode) ??
    normalizeProvinceCodeToken(bLoc?.provinceCode) ??
    (resolvedProvinceCode ?? undefined) ??
    extractLocationProvinceCode(baseLoc);

  const effectiveDistrict = baseLoc.district?.trim() || bLoc?.district?.trim();
  const effectiveElevation =
    typeof baseLoc.elevation === "number" && Number.isFinite(baseLoc.elevation)
      ? Math.round(baseLoc.elevation)
      : typeof bLoc?.elevation === "number" && Number.isFinite(bLoc.elevation)
        ? Math.round(bLoc.elevation)
        : undefined;
  const effectiveTimezone =
    baseLoc.timezone?.trim() || bLoc?.timezone?.trim() || pointBundle?.timezone;
  const cleanAdmin1 =
    baseLoc.admin1 && !isGeographicRegionLabel(baseLoc.admin1)
      ? baseLoc.admin1
      : bLoc?.admin1 && !isGeographicRegionLabel(bLoc.admin1)
        ? bLoc.admin1
        : undefined;

  return {
    ...baseLoc,
    id: baseLoc.id || bLoc?.id || `${baseLoc.lat.toFixed(4)}_${baseLoc.lon.toFixed(4)}`,
    ...(cleanAdmin1 ? { admin1: cleanAdmin1 } : {}),
    ...(effectiveDistrict ? { district: effectiveDistrict } : {}),
    ...(effectivePc ? { provinceCode: effectivePc } : {}),
    country: baseLoc.country || bLoc?.country || "",
    ...(baseLoc.countryCode ?? bLoc?.countryCode
      ? { countryCode: baseLoc.countryCode ?? bLoc?.countryCode }
      : {}),
    ...(effectiveElevation !== undefined ? { elevation: effectiveElevation } : {}),
    ...(effectiveTimezone ? { timezone: effectiveTimezone } : {})
  };
}

export interface WorldPointSelectionSnapshot {
  seq: number;
  selectedLoc: GeoLocation;
  pointBundle: WeatherBundle | null;
  fetching: boolean;
}

/**
 * Deterministic `AbortController` + monotonic sequence coordinator for rapid consecutive
 * map coordinate picks in `WorldView`, ensuring a slower earlier response can NEVER overwrite
 * a newer selected location or bundle.
 */
export function createWorldPointSelectionCoordinator(options: {
  initialLocation: GeoLocation;
  initialBundle?: WeatherBundle | null;
  fetchImpl?: typeof fetch;
  trTopo?: DecodedTr81Topology | null;
  findProvinceAt?: (
    topo: DecodedTr81Topology | null | undefined,
    lat: number,
    lon: number
  ) => DecodedTr81Province | null;
}) {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  let seq = 0;
  let selectedLoc = canonicalizeWorldPointLocation(options.initialLocation);
  let pointBundle: WeatherBundle | null =
    options.initialBundle &&
    isClientCacheLocationCompatible(
      selectedLoc,
      options.initialBundle.location,
      extractBundleProvinceCode(options.initialBundle),
      0.04
    )
      ? options.initialBundle
      : null;
  let fetching = false;
  let activeController: AbortController | null = null;

  const getSnapshot = (): WorldPointSelectionSnapshot => ({
    seq,
    selectedLoc,
    pointBundle,
    fetching
  });

  const pickCoords = async (lat: number, lon: number): Promise<WorldPointSelectionSnapshot> => {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const mySeq = ++seq;

    const hitProv =
      options.trTopo && options.findProvinceAt
        ? options.findProvinceAt(options.trTopo, lat, lon)
        : null;
    const fallbackCoordLabel = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;

    selectedLoc = {
      id: `coord_${lat.toFixed(4)}_${lon.toFixed(4)}`,
      name: hitProv ? `${hitProv.nameTr} (${fallbackCoordLabel})` : fallbackCoordLabel,
      admin1: hitProv?.nameTr,
      provinceCode: hitProv ? hitProv.code : options.trTopo ? "GLOBAL" : undefined,
      country: hitProv ? "Türkiye" : "Koordinat",
      countryCode: hitProv ? "TR" : undefined,
      lat,
      lon,
      timezone: hitProv ? "Europe/Istanbul" : undefined
    };
    pointBundle = null;
    fetching = true;

    let geoPayload: ReverseGeocodeResponsePayload | null = null;
    try {
      const r = await fetchFn(
        `/api/reverse-geocode?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
        { signal: controller.signal }
      );
      if (r.ok) {
        geoPayload = (await r.json()) as ReverseGeocodeResponsePayload;
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return getSnapshot();
      }
    }

    if (controller.signal.aborted || mySeq !== seq) {
      return getSnapshot();
    }

    const loc = mergeWorldReverseGeocodeLocation({
      lat,
      lon,
      payload: geoPayload,
      fallbackProvince: hitProv ? { code: hitProv.code, nameTr: hitProv.nameTr } : null
    });
    selectedLoc = loc;

    try {
      const res = await fetchFn(buildWeatherApiUrl(loc), {
        signal: controller.signal,
        cache: "no-store"
      });
      if (controller.signal.aborted || mySeq !== seq) {
        return getSnapshot();
      }
      if (res.ok) {
        const data: WeatherBundle = await res.json();
        if (controller.signal.aborted || mySeq !== seq) {
          return getSnapshot();
        }
        const resolvedPc = isTrProvinceCode(data.location.provinceCode)
          ? data.location.provinceCode
          : (loc.provinceCode ?? data.location.provinceCode);
        const merged: WeatherBundle = {
          ...data,
          location: {
            ...data.location,
            id: loc.id || data.location.id,
            name: loc.name || data.location.name,
            admin1:
              loc.admin1 && !isGeographicRegionLabel(loc.admin1)
                ? loc.admin1
                : data.location.admin1,
            district: loc.district ?? data.location.district,
            provinceCode: resolvedPc,
            country: loc.country || data.location.country,
            countryCode: loc.countryCode ?? data.location.countryCode,
            elevation: loc.elevation ?? data.location.elevation,
            timezone: loc.timezone ?? data.location.timezone
          }
        };
        selectedLoc = enrichSelectedWorldLocation(merged.location, merged);
        pointBundle = merged;
      }
    } catch {
      // ignore aborted or failed network calls in coordinator snapshot
    } finally {
      if (!controller.signal.aborted && mySeq === seq) {
        fetching = false;
      }
    }

    return getSnapshot();
  };

  return {
    getSnapshot,
    pickCoords
  };
}

const BURSA_ONLY_STATION_IDS = new Set([
  "17116-OSM",
  "OSM-ETEK",
  "NILUFER",
  "YILDIRIM",
  "KESTEL",
  "GURSU",
  "MUDANYA",
  "GEMLIK",
  "KARACABEY",
  "ULUDAG",
  "SARIALAN",
  "LTBR"
]);

const TR_AIRPORT_OWNER_BY_ICAO: Readonly<Record<string, TrProvinceCode>> = Object.freeze({
  LTAF: "TR-01", LTAG: "TR-01", LTCP: "TR-02", LTAH: "TR-03", LTCO: "TR-04",
  LTAP: "TR-05", LTAC: "TR-06", LTAB: "TR-06", LTAD: "TR-06", LTAI: "TR-07",
  LTFG: "TR-07", LTBD: "TR-09", LTBF: "TR-10", LTBG: "TR-10", LTFD: "TR-10",
  LTCU: "TR-12", LTBR: "TR-16", LTBH: "TR-17", LTFK: "TR-17", LTAY: "TR-20",
  LTCC: "TR-21", LTCA: "TR-23", LTCD: "TR-24", LTCE: "TR-25", LTBY: "TR-26",
  LTBI: "TR-26", LTAJ: "TR-27", LTCW: "TR-30", LTDA: "TR-31", LTFC: "TR-32",
  LTDB: "TR-33", LTFM: "TR-34", LTFJ: "TR-34", LTBA: "TR-34", LTBJ: "TR-35",
  LTBL: "TR-35", LTCF: "TR-36", LTAL: "TR-37", LTAU: "TR-38", LTBQ: "TR-41",
  LTAN: "TR-42", LTBZ: "TR-43", LTBN: "TR-43", LTAT: "TR-44", LTBT: "TR-45",
  LTCN: "TR-46", LTCR: "TR-47", LTBS: "TR-48", LTFE: "TR-48", LTCK: "TR-49",
  LTAZ: "TR-50", LTCB: "TR-52", LTFO: "TR-53", LTFH: "TR-55", LTCL: "TR-56",
  LTCM: "TR-57", LTAR: "TR-58", LTBU: "TR-59", LTAW: "TR-60", LTCG: "TR-61",
  LTCS: "TR-63", LTBO: "TR-64", LTCI: "TR-65", LTAS: "TR-67", LTCJ: "TR-72",
  LTCV: "TR-73", LTCT: "TR-76"
});

function isStationOwnedByActiveProvince(
  st: MetarObservation,
  activeProvinceCode: TrProvinceCode | "GLOBAL" | null
): boolean {
  const code = String(st.icaoId || "").trim().toUpperCase();
  if (!code) return false;
  if (activeProvinceCode && isTrProvinceCode(activeProvinceCode)) {
    if (
      activeProvinceCode !== "TR-16" &&
      (BURSA_ONLY_STATION_IDS.has(code) ||
        BURSA_EXCLUSIVE_TOKEN_RE.test(`${code} ${st.stationName ?? ""}`))
    ) {
      return false;
    }
    const airportOwner = TR_AIRPORT_OWNER_BY_ICAO[code];
    if (airportOwner && airportOwner !== activeProvinceCode) {
      return false;
    }
    if (/^(?:LG|UG|UD|OS|OI|LB|LC)[A-Z]{2}$/.test(code)) {
      return false;
    }
    const stProv = (st as MetarObservation & { provinceCode?: string }).provinceCode;
    if (stProv && stProv !== activeProvinceCode) {
      return false;
    }
    return true;
  }
  if (activeProvinceCode === "GLOBAL") {
    return (
      !BURSA_ONLY_STATION_IDS.has(code) &&
      !BURSA_EXCLUSIVE_TOKEN_RE.test(`${code} ${st.stationName ?? ""}`)
    );
  }
  return true;
}

function buildProvinceCenterLocation(meta: TrProvinceCenterMeta): GeoLocation {
  const presetMatch = PRESET_CITIES.find(
    (c) =>
      c.countryCode === "TR" &&
      normalizeTrAsciiToken(c.name) === normalizeTrAsciiToken(meta.nameTr)
  );
  if (presetMatch) {
    return {
      ...presetMatch,
      provinceCode: meta.code
    };
  }
  const slug = normalizeTrAsciiToken(meta.nameTr).replace(/[^a-z0-9]+/g, "-");
  return canonicalizeWorldPointLocation({
    id: meta.code === "TR-16" ? "bursa-tr" : `tr-${String(meta.plateNumber).padStart(2, "0")}-${slug}`,
    name: meta.nameTr,
    admin1: meta.nameTr,
    provinceCode: meta.code,
    country: "Türkiye",
    countryCode: "TR",
    lat: meta.lat,
    lon: meta.lon,
    elevation: meta.elevationM,
    timezone: "Europe/Istanbul"
  });
}

function formatRadarNowcastSummary(meta?: {
  radarSummaryCode?: string;
  nextRainOnsetMin?: number | null;
  rainCessationMin?: number | null;
}): { badge: string; toneClass: string } {
  const code = meta?.radarSummaryCode ?? "DRY_CLEAR";
  if (code === "RAIN_ACTIVE") {
    return {
      badge: "Aktif Yağış Ekosu",
      toneClass: "border-sky-400/35 bg-sky-400/12 text-sky-200"
    };
  }
  if (code === "RAIN_ENDING") {
    const min = meta?.rainCessationMin;
    return {
      badge: min ? `Yağış Çekiliyor (~${min} dk)` : "Yağış Zayıflıyor",
      toneClass: "border-emerald-400/35 bg-emerald-400/12 text-emerald-200"
    };
  }
  if (code === "RAIN_APPROACHING") {
    const min = meta?.nextRainOnsetMin;
    return {
      badge: min ? `Yağış Yaklaşıyor (~${min} dk)` : "Yağış Yaklaşıyor",
      toneClass: "border-amber-400/35 bg-amber-400/12 text-amber-200"
    };
  }
  if (code === "VIRGA_ALOFT") {
    return {
      badge: "Virga (Alt Katmanda Buharlaşma)",
      toneClass: "border-white/15 bg-white/[0.05] text-ink-secondary"
    };
  }
  return {
    badge: "Aktif Yağış Ekosu Yok",
    toneClass: "border-white/10 bg-white/[0.04] text-ink-secondary"
  };
}

interface LazyRadarGeoModule {
  trTopo: DecodedTr81Topology | null;
  centersByCode: Readonly<Record<TrProvinceCode, TrProvinceCenterMeta>>;
  findProvinceAt: (
    topo: DecodedTr81Topology | null | undefined,
    lat: number,
    lon: number
  ) => DecodedTr81Province | null;
}

export default function WorldView() {
  const router = useRouter();
  const {
    bundle,
    activeLocation,
    promoteLocationWithBundle,
    addFavorite,
    isFavorite,
    setSearchOpen,
    unit
  } = useWeatherData();
  const { recoveryCount, isOffline } = useWeatherStatus();

  const [viewMode, setViewMode] = useState<"radar" | "globe">("radar");
  const [manualPick, setManualPick] = useState<{
    baseId: string;
    loc: GeoLocation;
    bundle: WeatherBundle | null;
  } | null>(null);
  const [fetching, setFetching] = useState(false);
  const [pointError, setPointError] = useState<string | null>(null);
  const [radarFrameState, setRadarFrameState] = useState<LiveRadarFrameState | null>(null);
  const [radarGeo, setRadarGeo] = useState<LazyRadarGeoModule | null>(null);

  const requestSeqRef = useRef(0);
  const pointAbortRef = useRef<AbortController | null>(null);
  const manualPickRef = useRef(manualPick);

  useEffect(() => {
    manualPickRef.current = manualPick;
  }, [manualPick]);

  // Abort any in-flight coordinate/city request on unmount
  useEffect(() => {
    return () => {
      pointAbortRef.current?.abort();
    };
  }, []);

  // Lazy-bind shared in-memory `tr-81-adm1-topo.json` solver from the `/world` dynamic chunk
  useEffect(() => {
    if (typeof window === "undefined") return;
    let mounted = true;
    void import("./LiveRadarMap")
      .then(async (mod) => {
        const topo = await mod.loadTr81Adm1Topology().catch(() => null);
        if (!mounted) return;
        setRadarGeo({
          trTopo: topo,
          centersByCode: mod.TR81_PROVINCE_CENTERS,
          findProvinceAt: mod.findTrProvinceAtLatLon
        });
      })
      .catch(() => null);
    return () => {
      mounted = false;
    };
  }, []);

  // When global `activeLocation` changes in header/search, abort stale manual requests & clear residual state
  useEffect(() => {
    pointAbortRef.current?.abort();
    pointAbortRef.current = null;
    queueMicrotask(() => {
      setManualPick((prev) =>
        prev && prev.baseId !== activeLocation.id ? null : prev
      );
      setFetching(false);
      setPointError(null);
    });
  }, [
    activeLocation.id,
    activeLocation.lat,
    activeLocation.lon,
    activeLocation.provinceCode
  ]);

  const isManualActive =
    manualPick !== null && manualPick.baseId === activeLocation.id;
  const rawSelectedLoc = isManualActive ? manualPick.loc : activeLocation;
  const rawCandidateBundle = isManualActive ? manualPick.bundle : bundle;

  // Strict location, district, province, and elevation (`|Δelev| <= 65 m`) firewall:
  // NEVER allow a previous city's, district's, or plain/summit's bundle to linger on screen
  const pointBundle = useMemo(() => {
    if (!rawCandidateBundle) return null;
    const bundlePc = extractBundleProvinceCode(rawCandidateBundle);
    if (
      !isClientCacheLocationCompatible(
        rawSelectedLoc,
        rawCandidateBundle.location,
        bundlePc,
        0.04
      )
    ) {
      return null;
    }
    return rawCandidateBundle;
  }, [rawCandidateBundle, rawSelectedLoc]);

  // Resolve authoritative active province code (`TR-01`..`TR-81` or `"GLOBAL"`)
  const activeProvinceCode = useMemo((): TrProvinceCode | "GLOBAL" | null => {
    if (rawSelectedLoc.countryCode && rawSelectedLoc.countryCode.toUpperCase() !== "TR") {
      return "GLOBAL";
    }
    const candidates = [
      rawSelectedLoc.provinceCode,
      extractLocationProvinceCode(rawSelectedLoc),
      pointBundle?.location.provinceCode,
      pointBundle?.hybrid.engineMeta?.provinceCode,
      pointBundle?.provinceSummary?.provinceCode
    ];
    for (const c of candidates) {
      if (isTrProvinceCode(c)) return c;
      if (c === "GLOBAL") return "GLOBAL";
    }
    if (radarGeo?.trTopo) {
      const polyHit = radarGeo.findProvinceAt(
        radarGeo.trTopo,
        rawSelectedLoc.lat,
        rawSelectedLoc.lon
      );
      if (polyHit) return polyHit.code;
      if (
        rawSelectedLoc.lon < 25.4 ||
        rawSelectedLoc.lon > 45.0 ||
        rawSelectedLoc.lat < 35.7 ||
        rawSelectedLoc.lat > 42.3
      ) {
        return "GLOBAL";
      }
    }
    return inferTrProvinceCodeFromText(
      rawSelectedLoc.admin1,
      rawSelectedLoc.name,
      rawSelectedLoc.countryCode
    );
  }, [rawSelectedLoc, pointBundle, radarGeo]);

  const selectedLoc = useMemo(
    () => enrichSelectedWorldLocation(rawSelectedLoc, pointBundle, activeProvinceCode),
    [rawSelectedLoc, pointBundle, activeProvinceCode]
  );

  const isBursaActive = activeProvinceCode === "TR-16";

  const activeProvinceName = useMemo((): string | null => {
    if (activeProvinceCode && isTrProvinceCode(activeProvinceCode)) {
      const plate = Number(activeProvinceCode.slice(3));
      const summaryName = pointBundle?.provinceSummary?.provinceName;
      const metaName = pointBundle?.hybrid.engineMeta?.provinceName;
      const safeSummary =
        summaryName && (isBursaActive || !BURSA_EXCLUSIVE_TOKEN_RE.test(summaryName))
          ? summaryName
          : undefined;
      const safeMeta =
        metaName && (isBursaActive || !BURSA_EXCLUSIVE_TOKEN_RE.test(metaName))
          ? metaName
          : undefined;
      return safeSummary || safeMeta || TR_PROVINCE_NAMES_BY_PLATE[plate] || null;
    }
    return null;
  }, [activeProvinceCode, pointBundle, isBursaActive]);

  // 100% SSOT Data Parity with Weather ("Hava") tab via resolveActiveTemporalView(pointBundle, 0)
  const temporal = useMemo(
    () => (pointBundle ? resolveActiveTemporalView(pointBundle, 0) : null),
    [pointBundle]
  );

  const pointTelemetry = useMemo(
    () => (pointBundle ? resolveWorldPointTelemetrySummary(pointBundle, unit) : null),
    [pointBundle, unit]
  );

  const fetchPoint = useCallback(
    async (
      rawLoc: GeoLocation,
      opts?: {
        forceRefresh?: boolean;
        sharedController?: AbortController;
        sharedSeq?: number;
      }
    ) => {
      const canon = canonicalizeWorldPointLocation(rawLoc);
      const polyHit =
        radarGeo?.trTopo && !canon.provinceCode
          ? radarGeo.findProvinceAt(radarGeo.trTopo, canon.lat, canon.lon)
          : null;
      const loc: GeoLocation = polyHit
        ? {
            ...canon,
            provinceCode: polyHit.code,
            admin1:
              canon.admin1 && !isGeographicRegionLabel(canon.admin1)
                ? canon.admin1
                : polyHit.nameTr,
            country: canon.country || "Türkiye",
            countryCode: canon.countryCode || "TR",
            timezone: canon.timezone || "Europe/Istanbul"
          }
        : canon;

      if (!opts?.sharedController) {
        pointAbortRef.current?.abort();
      }
      const controller = opts?.sharedController ?? new AbortController();
      pointAbortRef.current = controller;

      const seq = opts?.sharedSeq ?? ++requestSeqRef.current;
      const baseId = activeLocation.id;

      // Zero duplicate request when selecting the active location whose context bundle is already live
      const matchesActiveLive =
        !opts?.forceRefresh &&
        isClientCacheLocationCompatible(loc, activeLocation) &&
        bundle !== null &&
        isClientCacheLocationCompatible(
          loc,
          bundle.location,
          extractBundleProvinceCode(bundle)
        ) &&
        (bundle.freshness?.status ?? "live") === "live";

      if (matchesActiveLive) {
        setManualPick(null);
        setFetching(false);
        setPointError(null);
        return;
      }

      // Strict city/district/elevation isolation: only prefill if existing bundle strictly matches `loc`
      const prevPick = manualPickRef.current;
      const sameAsPrevPick =
        prevPick !== null &&
        prevPick.bundle !== null &&
        isClientCacheLocationCompatible(
          loc,
          prevPick.bundle.location,
          extractBundleProvinceCode(prevPick.bundle)
        );
      const sameAsContext =
        bundle !== null &&
        isClientCacheLocationCompatible(
          loc,
          bundle.location,
          extractBundleProvinceCode(bundle)
        );

      const initialPointBundle = sameAsPrevPick
        ? prevPick.bundle
        : sameAsContext
          ? bundle
          : readCachedWeatherBundleSync(loc, Date.now(), {
              forceStale: isOffline,
              silentRevalidate: !isOffline
            });

      setManualPick({
        baseId,
        loc,
        bundle: initialPointBundle
      });
      setFetching(true);
      setPointError(null);

      try {
        const res = await fetch(buildWeatherApiUrl(loc), {
          signal: controller.signal,
          cache: opts?.forceRefresh || initialPointBundle ? "no-store" : "default"
        });
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const data: WeatherBundle = await res.json();
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        const resolvedPc = isTrProvinceCode(data.location.provinceCode)
          ? data.location.provinceCode
          : (loc.provinceCode ?? data.location.provinceCode);
        const merged: WeatherBundle = {
          ...data,
          location: {
            ...data.location,
            id: loc.id || data.location.id,
            name: loc.name || data.location.name,
            admin1:
              loc.admin1 && !isGeographicRegionLabel(loc.admin1)
                ? loc.admin1
                : data.location.admin1,
            district: loc.district ?? data.location.district,
            provinceCode: resolvedPc,
            country: loc.country || data.location.country,
            countryCode: loc.countryCode ?? data.location.countryCode,
            elevation: loc.elevation ?? data.location.elevation,
            timezone: loc.timezone ?? data.location.timezone
          }
        };
        if ((merged.freshness?.status ?? "live") === "live") {
          writeCachedWeatherBundle(merged);
        }
        setManualPick({
          baseId,
          loc: merged.location,
          bundle: merged
        });
        setPointError(null);
      } catch (e) {
        if (
          controller.signal.aborted ||
          (e instanceof Error && e.name === "AbortError") ||
          seq !== requestSeqRef.current
        ) {
          return;
        }
        const msg =
          e instanceof Error
            ? e.message
            : "Seçili koordinat için canlı veri alınamadı.";

        if (initialPointBundle) {
          const staleCopy = reanchorWeatherBundleToNow(
            initialPointBundle,
            Date.now(),
            {
              status: "stale",
              sourceTier:
                initialPointBundle.freshness?.sourceTier === "live"
                  ? "client-cache"
                  : (initialPointBundle.freshness?.sourceTier ?? "client-cache"),
              cachedAtMs:
                initialPointBundle.freshness?.cachedAtMs ??
                Date.parse(initialPointBundle.fetchedAt),
              staleReason: msg,
              modelsRespondedCount: initialPointBundle.hybrid.activeModels.length
            }
          );
          setManualPick({ baseId, loc, bundle: staleCopy });
          setPointError(null);
        } else {
          const idbHit = await readCachedWeatherBundleAsync(loc, Date.now(), {
            forceStale: true,
            staleReason: msg
          });
          if (controller.signal.aborted || seq !== requestSeqRef.current) return;
          if (idbHit) {
            setManualPick({ baseId, loc, bundle: idbHit });
            setPointError(null);
          } else {
            setPointError(msg);
          }
        }
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setFetching(false);
        }
      }
    },
    [activeLocation, bundle, isOffline, radarGeo]
  );

  // Auto-recover manually selected coordinate/city when live connection returns
  useEffect(() => {
    if (recoveryCount <= 0) return;
    const cur = manualPickRef.current;
    if (!cur || cur.baseId !== activeLocation.id) return;
    if (!cur.bundle || (cur.bundle.freshness?.status ?? "live") !== "live") {
      queueMicrotask(() => {
        void fetchPoint(cur.loc, { forceRefresh: true });
      });
    }
  }, [recoveryCount, activeLocation.id, fetchPoint]);

  // Global refresh listener: refreshes manualPick when user triggers global refresh
  useEffect(() => {
    const onGlobalRefresh = () => {
      const cur = manualPickRef.current;
      if (cur && cur.baseId === activeLocation.id) {
        void fetchPoint(cur.loc, { forceRefresh: true });
      }
    };
    window.addEventListener(ATMOS_REFRESH_ALL_EVENT, onGlobalRefresh);
    return () => window.removeEventListener(ATMOS_REFRESH_ALL_EVENT, onGlobalRefresh);
  }, [activeLocation.id, fetchPoint]);

  const handlePickProvince = useCallback(
    (provMeta: TrProvinceCenterMeta) => {
      atmosUiSfx.playNavTick();
      const targetLoc = buildProvinceCenterLocation(provMeta);
      void fetchPoint(targetLoc);
    },
    [fetchPoint]
  );

  const handlePickCoords = useCallback(
    async (lat: number, lon: number) => {
      pointAbortRef.current?.abort();
      const controller = new AbortController();
      pointAbortRef.current = controller;

      const seq = ++requestSeqRef.current;
      const baseId = activeLocation.id;
      const hitProv = radarGeo?.trTopo
        ? radarGeo.findProvinceAt(radarGeo.trTopo, lat, lon)
        : null;

      const fallbackCoordLabel = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
      // Immediate optimistic update: clears stale markers/water-body and highlights clicked province in 0ms
      setManualPick({
        baseId,
        loc: {
          id: `coord_${lat.toFixed(4)}_${lon.toFixed(4)}`,
          name: hitProv ? `${hitProv.nameTr} (${fallbackCoordLabel})` : fallbackCoordLabel,
          admin1: hitProv?.nameTr,
          provinceCode: hitProv ? hitProv.code : radarGeo?.trTopo ? "GLOBAL" : undefined,
          country: hitProv ? "Türkiye" : "Koordinat",
          countryCode: hitProv ? "TR" : undefined,
          lat,
          lon,
          timezone: hitProv ? "Europe/Istanbul" : undefined
        },
        bundle: null
      });
      setFetching(true);
      setPointError(null);

      let geoPayload: ReverseGeocodeResponsePayload | null = null;
      try {
        const r = await fetch(
          `/api/reverse-geocode?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`,
          { signal: controller.signal }
        );
        if (r.ok) {
          geoPayload = (await r.json()) as ReverseGeocodeResponsePayload;
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
      }
      if (controller.signal.aborted || seq !== requestSeqRef.current) return;

      const loc = mergeWorldReverseGeocodeLocation({
        lat,
        lon,
        payload: geoPayload,
        fallbackProvince: hitProv ? { code: hitProv.code, nameTr: hitProv.nameTr } : null
      });
      await fetchPoint(loc, { sharedController: controller, sharedSeq: seq });
    },
    [activeLocation.id, fetchPoint, radarGeo]
  );

  const fav = isFavorite(selectedLoc);
  const isPointArchive = Boolean(
    pointBundle &&
      (isOffline || (pointBundle.freshness?.status ?? "live") === "stale")
  );
  const engineMeta = pointBundle?.hybrid.engineMeta;
  const nowcastUi = formatRadarNowcastSummary(engineMeta);

  // Strictly province-scoped active water body (`waterBodyLabelTr` & `seaOrLakeTempC`; Marmara fallback ONLY for TR-16)
  const activeWaterBody = useMemo(() => {
    if (!pointBundle) return null;
    const isMarmaraCoast =
      activeProvinceCode !== null &&
      isTrProvinceCode(activeProvinceCode) &&
      MARMARA_COASTAL_PROVINCE_CODES.has(activeProvinceCode);

    if (
      engineMeta?.waterBodyLabelTr &&
      typeof engineMeta.seaOrLakeTempC === "number" &&
      Number.isFinite(engineMeta.seaOrLakeTempC)
    ) {
      const candidateLabel = engineMeta.waterBodyLabelTr.trim();
      const illegalBursa = !isBursaActive && BURSA_EXCLUSIVE_TOKEN_RE.test(candidateLabel);
      const illegalMarmara = !isMarmaraCoast && /marmara/i.test(candidateLabel);
      const illegalGlobalTrSea =
        activeProvinceCode === "GLOBAL" &&
        /marmara|karadeniz|ege\s+denizi|van\s+gölü/i.test(candidateLabel);
      if (!illegalBursa && !illegalMarmara && !illegalGlobalTrSea) {
        return {
          labelTr: candidateLabel,
          tempC: engineMeta.seaOrLakeTempC
        };
      }
    }
    const summaryBody = pointBundle.provinceSummary?.activeWaterBodies?.find(
      (wb) =>
        typeof wb.liveTempC === "number" &&
        Number.isFinite(wb.liveTempC) &&
        (isBursaActive || !BURSA_EXCLUSIVE_TOKEN_RE.test(wb.labelTr)) &&
        (isMarmaraCoast || !/marmara/i.test(wb.labelTr))
    );
    if (
      summaryBody &&
      typeof summaryBody.liveTempC === "number" &&
      (!pointBundle.provinceSummary?.provinceCode ||
        !activeProvinceCode ||
        pointBundle.provinceSummary.provinceCode === activeProvinceCode)
    ) {
      return {
        labelTr: summaryBody.labelTr,
        tempC: summaryBody.liveTempC
      };
    }
    if (
      isBursaActive &&
      typeof engineMeta?.marmaraSstC === "number" &&
      Number.isFinite(engineMeta.marmaraSstC)
    ) {
      return {
        labelTr: "Marmara Denizi",
        tempC: engineMeta.marmaraSstC
      };
    }
    return null;
  }, [pointBundle, engineMeta, activeProvinceCode, isBursaActive]);

  // Strictly province-scoped verification stations (`bundle?.hybrid?.verification?.stations`)
  const activeVerificationStations = useMemo(() => {
    const list = pointBundle?.hybrid?.verification?.stations;
    if (!list || list.length === 0) return [];
    return list.filter((st) => isStationOwnedByActiveProvince(st, activeProvinceCode));
  }, [pointBundle, activeProvinceCode]);

  // Province-scoped curated microclimate sub-locations (coast / plain / foothill / summit)
  const activeProvinceSubLocations = useMemo(() => {
    const summary = pointBundle?.provinceSummary;
    if (!summary || !activeProvinceCode || summary.provinceCode !== activeProvinceCode) {
      return undefined;
    }
    return summary.curatedSubLocations;
  }, [pointBundle?.provinceSummary, activeProvinceCode]);

  // Reference city presets: omit hardcoded Bursa pin whenever a non-Bursa province or global city is active
  const mapPresetCities = useMemo(() => {
    if (isBursaActive) return GLOBE_CITIES;
    return GLOBE_CITIES.filter(
      (c) => c.id !== "bursa-tr" && c.provinceCode !== "TR-16"
    );
  }, [isBursaActive]);

  const quickStripCities = useMemo(() => {
    const inPreset = mapPresetCities.some((c) => areLocationsEquivalent(c, selectedLoc));
    if (inPreset) return mapPresetCities;
    return [selectedLoc, ...mapPresetCities];
  }, [mapPresetCities, selectedLoc]);

  const liveRainMmHr =
    typeof engineMeta?.currentRadarRainMmHr === "number" && engineMeta.radarAvailable
      ? engineMeta.currentRadarRainMmHr
      : (pointTelemetry?.precipitationMm ?? 0);
  const liveRadarDbz =
    typeof engineMeta?.currentRadarDbz === "number" ? engineMeta.currentRadarDbz : 0;

  // Synchronize Doppler box with timeline player frame (+5..+30m forecast steps & -120..-5m archive label)
  const syncedDopplerReadout = useMemo(() => {
    if (viewMode !== "radar" || !radarFrameState) {
      return {
        rainMmHr: liveRainMmHr,
        dbz: liveRadarDbz,
        frameNote: null as string | null,
        isForecastStep: false
      };
    }

    const { deltaMin, isForecast } = radarFrameState;
    if (isForecast || deltaMin >= 5) {
      const steps = engineMeta?.nowcastSteps5Min ?? [];
      if (steps.length > 0) {
        let best = steps[0];
        let bestDiff = Math.abs(best.offsetMin - deltaMin);
        for (let i = 1; i < steps.length; i++) {
          const diff = Math.abs(steps[i].offsetMin - deltaMin);
          if (diff < bestDiff) {
            best = steps[i];
            bestDiff = diff;
          }
        }
        return {
          rainMmHr: best.rainMmHr,
          dbz: best.dbz,
          frameNote: `+${best.offsetMin} dk Nowcast${best.virga ? " · Virga" : ""}`,
          isForecastStep: true
        };
      }
      return {
        rainMmHr: liveRainMmHr,
        dbz: liveRadarDbz,
        frameNote: `+${Math.max(5, deltaMin)} dk Tahmin`,
        isForecastStep: true
      };
    }

    if (deltaMin <= -5) {
      return {
        rainMmHr: liveRainMmHr,
        dbz: liveRadarDbz,
        frameNote: `Yüzey: Canlı · Radar: -${Math.abs(deltaMin)} dk Arşiv`,
        isForecastStep: false
      };
    }

    return {
      rainMmHr: liveRainMmHr,
      dbz: liveRadarDbz,
      frameNote: null,
      isForecastStep: false
    };
  }, [viewMode, radarFrameState, engineMeta?.nowcastSteps5Min, liveRainMmHr, liveRadarDbz]);

  const resolvedElevationM =
    selectedLoc.elevation ?? pointBundle?.location.elevation;

  const adminSubtitle = useMemo(() => {
    const rawAdmin = selectedLoc.admin1;
    const safeAdmin =
      rawAdmin &&
      !isGeographicRegionLabel(rawAdmin) &&
      (isBursaActive || !BURSA_EXCLUSIVE_TOKEN_RE.test(rawAdmin))
        ? rawAdmin
        : activeProvinceName ?? undefined;
    const rawDistrict = selectedLoc.district?.trim();
    const safeDistrict =
      rawDistrict &&
      (isBursaActive || !BURSA_EXCLUSIVE_TOKEN_RE.test(rawDistrict)) &&
      normalizeTrAsciiToken(rawDistrict) !== normalizeTrAsciiToken(selectedLoc.name) &&
      (!safeAdmin || normalizeTrAsciiToken(rawDistrict) !== normalizeTrAsciiToken(safeAdmin))
        ? rawDistrict
        : undefined;
    return [safeDistrict, safeAdmin, selectedLoc.country].filter(Boolean).join(" · ");
  }, [
    selectedLoc.admin1,
    selectedLoc.district,
    selectedLoc.name,
    selectedLoc.country,
    activeProvinceName,
    isBursaActive
  ]);

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 space-y-6">
      {/* Kompakt Üst Başlık + Görünüm Geçişi */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-ink-primary sm:text-3xl">
          Radar & Dünya Küresi
        </h1>

        {/* Mod Seçici */}
        <div
          className="inline-flex rounded-xl border border-white/10 bg-obsidian-900/90 p-1"
          role="tablist"
          aria-label="Harita görünüm modu"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "radar"}
            onClick={() => {
              atmosUiSfx.playNavTick();
              setViewMode("radar");
            }}
            className={`atmos-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium ${
              viewMode === "radar"
                ? "border border-[rgba(var(--atmos-rim-rgb),0.3)] bg-white/15 text-white"
                : "border border-transparent text-ink-secondary hover:text-ink-primary"
            }`}
          >
            <Radio className="h-3.5 w-3.5 text-[var(--atmos-accent)]" />
            <span>Yağış Radarı</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "globe"}
            onClick={() => {
              atmosUiSfx.playNavTick();
              setViewMode("globe");
            }}
            className={`atmos-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium ${
              viewMode === "globe"
                ? "border border-[rgba(var(--atmos-rim-rgb),0.3)] bg-white/15 text-white"
                : "border border-transparent text-ink-secondary hover:text-ink-primary"
            }`}
          >
            <Globe className="h-3.5 w-3.5 text-[var(--atmos-accent)]" />
            <span>3D Küre</span>
          </button>
        </div>
      </div>

      {/* Tek Satır Kaydırılabilir Hızlı İstasyon Şeridi + 81 İl / İlçe Arama Tetikleyicisi */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => {
            atmosUiSfx.playNavTick();
            setSearchOpen(true);
          }}
          className="atmos-btn inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-sky-400/30 bg-obsidian-900/95 px-2.5 py-1.5 font-mono text-xs font-medium text-sky-200 hover:border-sky-400"
        >
          <Search className="h-3.5 w-3.5 text-sky-300" />
          <span>81 İl & İlçe Seç</span>
        </button>

        {quickStripCities.map((city) => {
          const active = areLocationsEquivalent(selectedLoc, city);
          return (
            <button
              key={city.id}
              type="button"
              onClick={() => {
                atmosUiSfx.playNavTick();
                void fetchPoint(city);
              }}
              className={`atmos-btn shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                active
                  ? "border-[rgba(var(--atmos-rim-rgb),0.4)] bg-[rgba(var(--atmos-accent-rgb),0.16)] text-white"
                  : "border-white/[0.08] bg-white/[0.03] text-ink-secondary hover:text-ink-primary"
              }`}
            >
              {city.name}
            </button>
          );
        })}
      </div>

      {/* Ana Harita / Küre + Sağ Ölçüm Kartı */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,0.85fr)]">
        <div className="surface-panel relative h-[clamp(340px,calc(100svh-264px-env(safe-area-inset-bottom,0px)),460px)] sm:h-[560px] lg:h-[580px] overflow-hidden">
          {viewMode === "radar" ? (
            <LiveRadarMap
              selectedLat={selectedLoc.lat}
              selectedLon={selectedLoc.lon}
              selectedProvinceCode={activeProvinceCode}
              selectedProvinceName={activeProvinceName}
              activeWaterBody={activeWaterBody}
              verificationStations={activeVerificationStations}
              provinceSubLocations={activeProvinceSubLocations}
              presetCities={mapPresetCities}
              onPickCoords={(lat, lon) => void handlePickCoords(lat, lon)}
              onPickCity={(city) => void fetchPoint(city)}
              onPickProvince={handlePickProvince}
              unit={unit}
              timeZone={pointBundle?.timezone ?? selectedLoc.timezone}
              utcOffsetSeconds={pointBundle?.utcOffsetSeconds}
              convectiveCells={temporal?.lightningRadar.cells}
              advectionFromDeg={engineMeta?.radarAdvectionFromDeg}
              advectionSpeedKmh={engineMeta?.radarAdvectionSpeedKmh}
              onFrameStateChange={setRadarFrameState}
            />
          ) : (
            <GlobeScene
              selectedLat={selectedLoc.lat}
              selectedLon={selectedLoc.lon}
              homeLat={activeLocation.lat}
              homeLon={activeLocation.lon}
              presetCities={mapPresetCities}
              selectedCloudCover={temporal?.telemetry.cloudCover}
              onPickCoords={(lat, lon) => void handlePickCoords(lat, lon)}
              onPickCity={(city) => void fetchPoint(city)}
            />
          )}
        </div>

        {/* Sağ Seçili Nokta Telemetri Kartı */}
        <div className="surface-panel flex flex-col justify-between p-5 sm:p-6 space-y-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-ink-muted tabular">
                  <MapPin className="h-3.5 w-3.5 text-signal-sky" />
                  <span>{formatLatLon(selectedLoc.lat, selectedLoc.lon, 3)}</span>
                  {resolvedElevationM !== undefined && Number.isFinite(resolvedElevationM) && (
                    <>
                      <span>·</span>
                      <span>Rakım {formatElevation(resolvedElevationM, unit)}</span>
                    </>
                  )}
                  {activeProvinceCode && (
                    <span className="rounded border border-sky-400/35 bg-sky-400/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-200">
                      {isTrProvinceCode(activeProvinceCode) && activeProvinceName
                        ? `${activeProvinceCode} · ${activeProvinceName}`
                        : activeProvinceCode === "GLOBAL"
                          ? "KÜRESEL"
                          : activeProvinceCode}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-2xl font-semibold text-ink-primary">
                    {selectedLoc.name}
                  </h2>
                  {isPointArchive && pointBundle && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-signal-amber/35 bg-signal-amber/12 px-2 py-0.5 font-mono text-[10px] text-amber-200 tabular">
                      <Clock className="h-2.5 w-2.5 text-signal-amber" />
                      <span>Arşiv · {formatFreshnessAgeTr(pointBundle.fetchedAt)}</span>
                    </span>
                  )}
                </div>
                {adminSubtitle && (
                  <p className="text-xs text-ink-secondary">{adminSubtitle}</p>
                )}
              </div>
              {fetching && (
                <span className="rounded-md border border-white/10 bg-white/[0.05] px-2 py-1 font-mono text-[11px] text-ink-secondary">
                  Ölçülüyor...
                </span>
              )}
            </div>

            {/* Seçili İl Mikroiklim Alt Noktaları (Sahil / Ova / Etek / Zirve) */}
            {activeProvinceSubLocations && activeProvinceSubLocations.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {activeProvinceSubLocations.map((sub) => {
                  const isSubSelected =
                    selectedLoc.id === sub.id ||
                    (Math.hypot(sub.lat - selectedLoc.lat, sub.lon - selectedLoc.lon) < 0.015 &&
                      Math.abs((resolvedElevationM ?? sub.elevationM) - sub.elevationM) < 65);
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        atmosUiSfx.playNavTick();
                        void fetchPoint({
                          id: sub.id,
                          name: sub.name,
                          admin1: activeProvinceName ?? selectedLoc.admin1,
                          ...(sub.id.endsWith("-merkez") ? {} : { district: sub.name }),
                          provinceCode:
                            activeProvinceCode && isTrProvinceCode(activeProvinceCode)
                              ? activeProvinceCode
                              : undefined,
                          country: "Türkiye",
                          countryCode: "TR",
                          lat: sub.lat,
                          lon: sub.lon,
                          elevation: sub.elevationM,
                          timezone: "Europe/Istanbul"
                        });
                      }}
                      className={`rounded-md border px-2 py-1 font-mono text-[10px] transition-colors tabular ${
                        isSubSelected
                          ? "border-sky-400/45 bg-sky-400/15 text-sky-100"
                          : "border-white/10 bg-white/[0.03] text-ink-muted hover:text-ink-primary"
                      }`}
                    >
                      {sub.name} ({formatElevation(sub.elevationM, unit)})
                    </button>
                  );
                })}
              </div>
            )}

            {pointError && !pointBundle && (
              <div className="rounded-xl border border-signal-rose/35 bg-signal-rose/10 p-3 text-xs text-ink-primary flex items-center justify-between gap-2">
                <span>{pointError}</span>
                <button
                  type="button"
                  onClick={() => void fetchPoint(selectedLoc, { forceRefresh: true })}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/15 px-2 py-1 text-[11px] hover:bg-white/10"
                >
                  <RefreshCw className="h-3 w-3" /> Tekrar
                </button>
              </div>
            )}

            {pointBundle && temporal && pointTelemetry ? (
              <>
                <div className="flex items-baseline justify-between gap-3 border-y border-white/[0.08] py-4">
                  <div className="flex items-center gap-3">
                    <span className="font-display text-5xl font-semibold tracking-tight text-ink-primary tabular">
                      <AnimatedNumber
                        value={formatTemperature(temporal.telemetry.temperature, unit)}
                      />
                    </span>
                    <div>
                      <p className="flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                        <AnimatedWeatherIcon
                          code={temporal.telemetry.weatherCode}
                          isNight={temporal.dayContext.isNight}
                          precipPhase={pointTelemetry.precipPhase}
                          intensityMm={pointTelemetry.precipitationMm}
                          className="h-5 w-5"
                        />
                        <span>{temporal.telemetry.condition}</span>
                      </p>
                      <p className="text-xs text-ink-muted tabular">
                        Hissedilen{" "}
                        {formatTemperature(temporal.telemetry.apparentTemperature, unit)}
                      </p>
                    </div>
                  </div>
                  {temporal.telemetry.temp850hPa !== null && (
                    <div className="text-right font-mono text-xs tabular">
                      <span className="block text-[10px] uppercase text-ink-muted">
                        850 hPa
                      </span>
                      <span className="font-semibold text-signal-sky">
                        {formatTemperature(temporal.telemetry.temp850hPa, unit, {
                          signed: true,
                          showUnit: true
                        })}
                      </span>
                    </div>
                  )}
                </div>

                {/* Hava Sekmesiyle %100 SSOT Yağış, PoP %, Faz, Kar Sınırı & Donma Sınırı Parite Şeridi */}
                <div
                  data-testid="world-point-ssot-telemetry"
                  className="surface-tile p-3 space-y-1.5 font-mono text-xs tabular"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-ink-primary">
                      Yağış:{" "}
                      <strong
                        className={
                          pointTelemetry.isWetActive
                            ? "text-[var(--atmos-accent)]"
                            : "text-ink-primary"
                        }
                      >
                        {pointTelemetry.precipitationLabel}
                      </strong>
                      {" · "}
                      <span>{pointTelemetry.precipProbabilityLabel}</span>
                    </span>
                    <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-ink-secondary">
                      Faz: {pointTelemetry.precipPhaseLabelTr}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
                    <span className="inline-flex items-center gap-1 text-ink-secondary">
                      <Thermometer className="h-3 w-3 text-signal-sky" />
                      <span>
                        {pointTelemetry.freezingLevelTitleTr}:{" "}
                        {formatElevation(temporal.telemetry.freezingLevelM, unit)}
                      </span>
                    </span>

                    {(pointTelemetry.airSnowProbLabel !== null ||
                      pointTelemetry.snowLineLabel !== null) && (
                      <span className="inline-flex items-center gap-1 text-sky-200">
                        <Snowflake className="h-3 w-3 text-sky-300" />
                        <span>
                          {pointTelemetry.airSnowProbLabel ?? ""}
                          {pointTelemetry.airSnowProbLabel !== null &&
                          pointTelemetry.snowLineLabel !== null
                            ? " · "
                            : ""}
                          {pointTelemetry.snowLineLabel !== null
                            ? `Kar Sınırı: ${pointTelemetry.snowLineLabel}`
                            : ""}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Aktif Su Kütlesi Sıcaklığı (`waterBodyLabelTr` & `seaOrLakeTempC`) */}
                {activeWaterBody && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-cyan-400/25 bg-cyan-400/[0.07] px-3 py-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium text-cyan-100">
                      <Waves className="h-3.5 w-3.5 text-cyan-300" />
                      <span>{activeWaterBody.labelTr}</span>
                    </span>
                    <span className="font-mono font-semibold text-cyan-200 tabular">
                      Su {formatTemperature(activeWaterBody.tempC, unit)}
                    </span>
                  </div>
                )}

                {/* Canlı Doppler Radar & 180 dk Nowcast Telemetri Özeti */}
                <div className="surface-tile p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium text-ink-secondary">
                      <CloudRain className="h-3.5 w-3.5 text-signal-sky" />
                      <span>Doppler Eko & Nowcast</span>
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 font-mono text-[10px] ${nowcastUi.toneClass}`}
                    >
                      {nowcastUi.badge}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular">
                    <span className="text-ink-primary">
                      {formatPrecip(syncedDopplerReadout.rainMmHr, unit, { per: "hour" })}
                      <span className="text-ink-muted">
                        {" "}
                        ·{" "}
                        {syncedDopplerReadout.dbz > 0
                          ? `${Math.round(syncedDopplerReadout.dbz)} dBZ`
                          : "0 dBZ"}
                      </span>
                    </span>
                    <span className="text-ink-muted">
                      {typeof engineMeta?.radarAdvectionSpeedKmh === "number" &&
                      engineMeta.radarAdvectionSpeedKmh > 0 &&
                      typeof engineMeta.radarAdvectionFromDeg === "number"
                        ? `Sürüklenme ${windDirectionToCompass(
                            engineMeta.radarAdvectionFromDeg
                          )} ${formatWindSpeed(engineMeta.radarAdvectionSpeedKmh, unit)}`
                        : pointTelemetry.precipProbabilityLabel}
                    </span>
                  </div>
                  {syncedDopplerReadout.frameNote && (
                    <p
                      className={`font-mono text-[11px] tabular ${
                        syncedDopplerReadout.isForecastStep
                          ? "text-sky-300"
                          : "text-amber-200/90"
                      }`}
                    >
                      {syncedDopplerReadout.frameNote}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="surface-tile p-3 space-y-1">
                    <span className="flex items-center gap-1.5 text-ink-muted">
                      <Wind className="h-3.5 w-3.5 text-signal-sky" /> Rüzgar
                    </span>
                    <p className="font-mono text-base font-semibold text-ink-primary tabular">
                      {formatWindSpeed(temporal.telemetry.windSpeed, unit)}
                    </p>
                    <p className="text-ink-muted tabular">
                      {temporal.telemetry.windCompassTr} · Hamle{" "}
                      {formatWindSpeed(temporal.telemetry.windGusts, unit)}
                    </p>
                  </div>

                  <div className="surface-tile p-3 space-y-1">
                    <span className="flex items-center gap-1.5 text-ink-muted">
                      <Droplets className="h-3.5 w-3.5 text-signal-sky" /> Nem & Çiy
                    </span>
                    <p className="font-mono text-base font-semibold text-ink-primary tabular">
                      %{temporal.telemetry.humidity}
                    </p>
                    <p className="text-ink-muted tabular">
                      Td {formatTemperature(temporal.telemetry.dewPoint, unit)} · Bulut %
                      {temporal.telemetry.cloudCover}
                    </p>
                  </div>

                  <div className="surface-tile p-3 space-y-1">
                    <span className="flex items-center gap-1.5 text-ink-muted">
                      <Gauge className="h-3.5 w-3.5 text-ink-secondary" /> Basınç
                    </span>
                    <p className="flex items-center gap-1 font-mono text-base font-semibold text-ink-primary tabular">
                      <span>{formatPressure(temporal.telemetry.pressure, unit)}</span>
                      {temporal.telemetry.pressureTrend.includes("yükseliyor") ? (
                        <ArrowUpRight className="h-3.5 w-3.5 text-signal-emerald" />
                      ) : temporal.telemetry.pressureTrend.includes("düşüyor") ? (
                        <ArrowDownRight className="h-3.5 w-3.5 text-signal-amber" />
                      ) : (
                        <ArrowRight className="h-3.5 w-3.5 text-ink-muted" />
                      )}
                    </p>
                    <p className="text-ink-muted tabular">
                      3s: {formatPressureDelta(temporal.telemetry.pressureDelta3h, unit, false)}{" "}
                      · Görüş {formatDistance(temporal.telemetry.visibilityKm, unit)}
                    </p>
                  </div>

                  <div className="surface-tile p-3 space-y-1">
                    <span className="flex items-center gap-1.5 text-ink-muted">
                      <Mountain className="h-3.5 w-3.5 text-ink-secondary" /> Hava Kalitesi
                    </span>
                    <p className="font-mono text-base font-semibold text-ink-primary tabular">
                      EAQI {temporal.airQualityContext.data.europeanAqi}
                    </p>
                    <p className="text-ink-muted tabular">
                      {temporal.airQualityContext.data.label} · PM2.5{" "}
                      {temporal.airQualityContext.data.pm25}
                    </p>
                  </div>
                </div>

                {/* Seçili İle Kilitli Canlı Doğrulama İstasyonları (`verification.stations`) */}
                {activeVerificationStations.length > 0 && (
                  <div className="surface-tile p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-mono text-ink-muted">
                      <span>CANLI İSTASYON DOĞRULAMA AĞI</span>
                      <span className="text-emerald-300">
                        {activeVerificationStations.length} istasyon
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeVerificationStations.slice(0, 4).map((st) => (
                        <span
                          key={`${st.icaoId}-${st.elevationM}`}
                          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-ink-secondary tabular"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                          <span className="text-ink-primary">{st.icaoId}</span>
                          {typeof st.tempC === "number" && Number.isFinite(st.tempC) && (
                            <span className="text-emerald-300">
                              {formatTemperature(st.tempC, unit)}
                            </span>
                          )}
                          <span className="text-ink-muted">
                            {formatElevation(st.elevationM, unit)}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="surface-tile p-6 text-center text-xs text-ink-muted">
                {fetching
                  ? "Ölçüm verisi hazırlanıyor..."
                  : "Kayıtlı önbellek bulunamadı. Bağlantı sağlandığında otomatik güncellenecek."}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              title="Ana Hava Ekranına Taşı"
              onClick={() => {
                promoteLocationWithBundle(selectedLoc, pointBundle);
                router.push(buildLocationHref("/", selectedLoc));
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-ink-primary px-4 py-2.5 text-sm font-medium text-obsidian-950 hover:bg-white transition-colors"
            >
              <span>Hava Durumunda Aç</span>
              <ArrowUpRight className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => addFavorite(selectedLoc)}
              disabled={fav}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2.5 text-sm font-medium text-ink-primary hover:bg-white/[0.08] disabled:opacity-50 transition-colors"
            >
              <Star
                className={`h-4 w-4 ${fav ? "fill-signal-amber text-signal-amber" : "text-ink-secondary"}`}
              />
              <span>{fav ? "İstasyonlarda" : "İstasyonlara Ekle"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
