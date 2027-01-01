/**
 * ATMOS v5.0 — Forecast Resilience, Time-Reanchoring & Freshness Engine
 * File: lib/forecast-resilience.ts
 *
 * Pure shared client/server module (zero `node:*` imports):
 *  1. Canonical coordinate-keying & strict city equivalence checks (prevents cross-city data bleed).
 *  2. `reanchorWeatherBundleToNow`: Advances cached `hourly`, `hourlySoundings`, `minutely15`,
 *     `daily`, `snowAndLightning`, and `current` to the exact present IANA local wall-clock hour
 *     (DST-safe via `createFastZonedTimeResolver`) while strictly preserving `fetchedAt` truth
 *     and canonical equality between `nextCurrent` and `nextHourly[0]`.
 *  3. `reanchorMultiModelBundleToNow`: Advances 8-model series and recomputes `72h`/`168h`/`360h` summaries.
 *  4. Human-readable Turkish freshness age & telemetry formatters.
 */

import { CORE_MODEL_KEYS } from "./model-registry";
import { classifyHourlyPrecipIntensity } from "./precip-intensity";
import {
  buildLightningProximityRadar,
  type LightningHourPhysicsResult,
  maxBlowingSnowRisk,
  maxDekStatus,
  maxIcingRisk
} from "./snow-and-lightning-engine";
import { decayConfidenceForStaleOrDegraded } from "./accuracy-index";
import { wetBulbStullC } from "./thermo-cape";
import {
  classifyUvIndex,
  computeSolarElevationDeg,
  createFastZonedTimeResolver,
  formatRelativeDayLabelTr,
  isSnowLinePhysicallyRelevant,
  isWetActiveSample,
  mapWmoCodeToLabel,
  solarElevationToDaylight,
  windKmhToBeaufort
} from "./weather-client";
import type {
  BlowingSnowRisk,
  CoreModelKey,
  CoupledAtmosphericLayerSnapshot,
  CurrentWeather,
  DailyPoint,
  DataFreshnessMeta,
  DekSnowStatus,
  FreshnessSourceTier,
  FreshnessStatus,
  GeoLocation,
  HourlyPoint,
  LifecycleWaypoint,
  MassInitiationHotspot,
  ModelSeriesPoint,
  MultiModelBundle,
  PrecipPhase,
  PrecipType,
  RadarExtractedMass,
  RadarSystemIntelligencePayload,
  RoadIcingRisk,
  SnowAndLightningObservatorySummary,
  SubseasonalOutlookBundle,
  WeatherBundle,
  BursaRadarWarningPayload,
  BursaRadarWarningSymbol
} from "./weather-types";

type ExtendedHourlyPoint = HourlyPoint & {
  potentialPrecipPhase?: PrecipPhase;
  subHourOffsetFrac?: number;
};

export const CLOUD_FRESH_SERVE_MAX_AGE_MS = 15 * 60 * 1000;
export const LIVE_FRESHNESS_MAX_AGE_MS = 15 * 60 * 1000;
export const STALE_RETENTION_MAX_MS = 72 * 3600 * 1000; // 72 hours

export function makeLocationCacheKey(
  locOrLat: Pick<GeoLocation, "lat" | "lon"> | number,
  maybeLon?: number
): string {
  const lat = typeof locOrLat === "number" ? locOrLat : locOrLat.lat;
  const lon = typeof locOrLat === "number" ? (maybeLon ?? 0) : locOrLat.lon;
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

export function areLocationsEquivalent(
  a: (Pick<GeoLocation, "lat" | "lon"> & { id?: string; elevation?: number }) | null | undefined,
  b: (Pick<GeoLocation, "lat" | "lon"> & { id?: string; elevation?: number }) | null | undefined,
  toleranceDeg = 0.018
): boolean {
  if (!a || !b) return false;
  if (
    a.id &&
    b.id &&
    a.id.startsWith("bursa-") &&
    b.id.startsWith("bursa-") &&
    a.id !== b.id
  ) {
    return false;
  }
  if (
    typeof a.elevation === "number" &&
    typeof b.elevation === "number" &&
    Number.isFinite(a.elevation) &&
    Number.isFinite(b.elevation) &&
    Math.abs(a.elevation - b.elevation) >= 65
  ) {
    return false;
  }
  return (
    Math.abs(a.lat - b.lat) <= toleranceDeg &&
    Math.abs(a.lon - b.lon) <= toleranceDeg
  );
}

function lerpScalar(a: number, b: number, t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return a + (b - a) * clamped;
}

function resolveEffectiveSlr(snowSlr?: number): number {
  return typeof snowSlr === "number" && Number.isFinite(snowSlr) && snowSlr > 0
    ? snowSlr
    : 10;
}

function resolveThermalFallbackSlr(
  snowSlr: number | undefined,
  wetBulbC: number
): number {
  if (typeof snowSlr === "number" && Number.isFinite(snowSlr) && snowSlr > 0) {
    return snowSlr;
  }
  if (wetBulbC <= -2) return 13;
  if (wetBulbC <= 0.3) return 10;
  return 6.5;
}

function resolveCanonicalSkyCondition(params: {
  isWet: boolean;
  weatherCode: number;
  precipPhase: PrecipPhase;
  precipProbability: number;
  cloudCover: number;
  wetBulbC: number;
  lightningProbPct: number;
  isThundersnow: boolean;
  precipMm?: number;
  snowCm?: number;
  capeJkg?: number | null;
  blowingSnowRisk?: BlowingSnowRisk;
  fallbackCondition?: string;
}): { weatherCode: number; condition: string } {
  const {
    isWet,
    precipPhase,
    precipProbability,
    cloudCover,
    wetBulbC,
    lightningProbPct,
    isThundersnow
  } = params;
  let code = params.weatherCode;

  if (!isWet) {
    if (lightningProbPct >= 55 && code >= 95) {
      code = 95;
    } else if (code !== 45 && code !== 48 && code >= 51) {
      code = cloudCover >= 78 ? 3 : cloudCover >= 38 ? 2 : cloudCover >= 15 ? 1 : 0;
    }
    const drySkyLabel = mapWmoCodeToLabel(code);
    if (precipProbability >= 22) {
      const wetHint =
        wetBulbC <= 0.2
          ? "Kar İhtimali"
          : wetBulbC <= 1.6
            ? "Sulu Kar İhtimali"
            : "Yağış İhtimali";
      return { weatherCode: code, condition: `${drySkyLabel} (${wetHint})` };
    }
    return { weatherCode: code, condition: drySkyLabel };
  }

  const effMm = Math.max(0.05, params.precipMm ?? 0.2);
  const effSnowCm = Math.max(0, params.snowCm ?? 0);

  if (isThundersnow) {
    code = Math.max(code, 95);
  } else if (precipPhase === "hail") {
    code = code === 99 || effMm >= 15 ? 99 : Math.max(code, 96);
  } else if (precipPhase === "freezing_rain") {
    code = effMm >= 1.5 ? 67 : code >= 66 && code <= 67 ? code : 66;
  } else if (precipPhase === "sleet") {
    code = code >= 51 ? code : 61;
  } else if (
    precipPhase === "snow" &&
    !((code >= 71 && code <= 77) || code === 85 || code === 86 || code >= 95)
  ) {
    code = effSnowCm >= 2.0 || effMm >= 2.5 ? 75 : effSnowCm >= 0.5 || effMm >= 0.6 ? 73 : 71;
  } else if (
    precipPhase === "rain" &&
    (code < 51 || (code >= 71 && code <= 77) || code === 85 || code === 86)
  ) {
    code = effMm >= 7.5 ? 65 : effMm >= 2.5 ? 63 : effMm >= 0.4 ? 61 : 51;
  }

  const intensity = classifyHourlyPrecipIntensity({
    precipMm: effMm,
    snowCm: effSnowCm,
    precipPhase,
    weatherCode: code,
    capeJkg: params.capeJkg ?? undefined,
    lightningProbPct,
    isThundersnow,
    blowingSnowRisk: params.blowingSnowRisk,
    isWet: true
  });

  return {
    weatherCode: code,
    condition: intensity.fullLabelTr || mapWmoCodeToLabel(code)
  };
}

export interface FreshnessOverrideInput {
  status: FreshnessStatus;
  sourceTier: FreshnessSourceTier;
  cachedAtMs?: number;
  staleReason?: string;
  degradedStreams?: string[];
  modelsRespondedCount?: number;
}

export function buildFreshnessMeta(
  fetchedAtIso: string,
  nowMs: number,
  input: FreshnessOverrideInput
): DataFreshnessMeta {
  const parsedFetchMs = Date.parse(fetchedAtIso);
  const effectiveFetchMs = Number.isFinite(parsedFetchMs) ? parsedFetchMs : nowMs;
  const ageSeconds = Math.max(0, Math.round((nowMs - effectiveFetchMs) / 1000));
  return {
    status: input.status,
    sourceTier: input.sourceTier,
    fetchedAt: fetchedAtIso,
    cachedAtMs: input.cachedAtMs ?? effectiveFetchMs,
    ageSeconds,
    staleReason: input.staleReason,
    degradedStreams:
      input.degradedStreams && input.degradedStreams.length > 0
        ? input.degradedStreams
        : undefined,
    modelsRespondedCount: input.modelsRespondedCount
  };
}

export interface ReanchorSnowAndLightningContext {
  nextCurrent: CurrentWeather;
  nextHourly: HourlyPoint[];
  nextDaily: DailyPoint[];
  nextSubseasonal?: SubseasonalOutlookBundle | null;
  ageMs: number;
  hourOffset: number;
  nowMs: number;
}

export interface ReanchorSnowAndLightningParams extends ReanchorSnowAndLightningContext {
  previous?: SnowAndLightningObservatorySummary;
}

/**
 * Recomputes `SnowAndLightningObservatorySummary` when re-anchoring a cached bundle:
 *  - Updates `soilTempNowC` & `roadTempNowC` to `nextHourly[0]` / `nextCurrent`.
 *  - Re-aggregates 15–30d snow totals, snowpack peak, lowest snow line, and DEK status.
 *  - Recomputes 48h icing/blowing-snow and 48h/168h lightning risk windows.
 *  - Ages out live 3-ring Doppler/METAR radar cells into NWP convective projection when `ageMs >= 30m || hourOffset > 0`.
 */
export function reanchorSnowAndLightningSummary(
  params: ReanchorSnowAndLightningParams
): SnowAndLightningObservatorySummary | undefined;
export function reanchorSnowAndLightningSummary(
  previous: SnowAndLightningObservatorySummary | undefined,
  context: ReanchorSnowAndLightningContext
): SnowAndLightningObservatorySummary | undefined;
export function reanchorSnowAndLightningSummary(
  arg1: ReanchorSnowAndLightningParams | SnowAndLightningObservatorySummary | undefined,
  arg2?: ReanchorSnowAndLightningContext
): SnowAndLightningObservatorySummary | undefined {
  let prev: SnowAndLightningObservatorySummary | undefined;
  let ctx: ReanchorSnowAndLightningContext;

  if (arg2 !== undefined) {
    prev = arg1 as SnowAndLightningObservatorySummary | undefined;
    ctx = arg2;
  } else if (arg1 && "nextCurrent" in arg1) {
    prev = arg1.previous;
    ctx = arg1;
  } else {
    return undefined;
  }

  if (!prev) return undefined;

  const {
    nextCurrent,
    nextHourly,
    nextDaily,
    nextSubseasonal,
    ageMs,
    hourOffset,
    nowMs
  } = ctx;

  const h0 = nextHourly[0];
  const h1 = nextHourly[1];

  const soilTempNowC =
    nextCurrent.soilTempC ??
    h0?.soilTempC ??
    Number((nextCurrent.temperature * 0.85 + 0.8).toFixed(1));
  const roadTempNowC =
    nextCurrent.roadTempC ??
    h0?.roadTempC ??
    Number((nextCurrent.temperature * 0.9 + 1.4).toFixed(1));

  const total15dAirSnowCm = Number(
    nextDaily.reduce((s, d) => s + (d.airSnowSumCm ?? 0), 0).toFixed(1)
  );
  const total15dGroundSnowCm = Number(
    nextDaily.reduce((s, d) => s + (d.groundSnowSumCm ?? 0), 0).toFixed(1)
  );
  const total15dRoadSnowCm = Number(
    nextDaily.reduce((s, d) => s + (d.roadSnowSumCm ?? 0), 0).toFixed(1)
  );
  const peak15dSnowpackCm = Number(
    nextDaily.reduce((m, d) => Math.max(m, d.maxSnowpackDepthCm ?? 0), 0).toFixed(1)
  );
  const lowest15dSnowLineM = nextDaily.reduce<number | null>((best, d) => {
    if (d.minSnowLineM === null || d.minSnowLineM === undefined) return best;
    const isRelevantDay = isSnowLinePhysicallyRelevant({
      snowLineElevationM: d.minSnowLineM,
      baseElevationM: prev.referenceElevationM,
      temperatureC: d.tempMin,
      precipMmHr: d.precipSum / 6,
      precipProbabilityPct: d.precipProbabilityMax,
      airSnowProbPct: d.snowProbMaxPct,
      snowpackDepthCm: d.maxSnowpackDepthCm
    });
    if (!isRelevantDay) return best;
    return best === null ? d.minSnowLineM : Math.min(best, d.minSnowLineM);
  }, null);
  const dekStatus15d = nextDaily.reduce<DekSnowStatus>(
    (acc, d) => maxDekStatus(acc, d.dekStatus ?? "none"),
    "none"
  );
  const dekDeltaTSst850C =
    dekStatus15d === "none" && prev.dekStatus15d !== "none"
      ? null
      : prev.dekDeltaTSst850C;

  const first48Hours = nextHourly.slice(0, 48);
  const first168Hours = nextHourly.slice(0, 168);

  const maxIcingRisk48h = first48Hours.reduce<RoadIcingRisk>(
    (acc, h) => maxIcingRisk(acc, h.icingRisk ?? "none"),
    "none"
  );
  const maxBlowingSnow48h = first48Hours.reduce<BlowingSnowRisk>(
    (acc, h) => maxBlowingSnowRisk(acc, h.blowingSnowRisk ?? "none"),
    "none"
  );

  const nextSnowHour = nextHourly.find(
    (h) => (h.airSnowCm ?? 0) >= 0.1 || (h.airSnowProbPct ?? 0) >= 35
  );
  const nextSnowDay = nextDaily.find(
    (d) =>
      (d.airSnowSumCm ?? 0) >= 0.1 ||
      (d.snowProbMaxPct ?? 0) >= 30 ||
      (d.elevationSnowBands?.some((b) => b.airSnowCm >= 0.5) ?? false)
  );
  const preservedLateSnowHourIso =
    !nextSnowHour &&
    nextSnowDay &&
    prev.nextSnowHourIso &&
    (!h0 || prev.nextSnowHourIso >= h0.time)
      ? prev.nextSnowHourIso
      : null;

  const hasSubseasonalSnow = Boolean(
    nextSubseasonal?.days.some(
      (sd) => (sd.snowProbPct ?? 0) >= 25 || (sd.airSnowP90Cm ?? 0) >= 0.5
    )
  );
  const hasAnySnow15d =
    Boolean(nextSnowDay) || Boolean(nextSnowHour) || total15dAirSnowCm >= 0.1;

  const cloneRingsTuple = (
    rings: SnowAndLightningObservatorySummary["lightningRadar"]["rings"],
    clearStats = false
  ): SnowAndLightningObservatorySummary["lightningRadar"]["rings"] => [
    clearStats
      ? { ...rings[0], activeCellCount: 0, maxDbz: 0, status: "clear" as const }
      : { ...rings[0] },
    clearStats
      ? { ...rings[1], activeCellCount: 0, maxDbz: 0, status: "clear" as const }
      : { ...rings[1] },
    clearStats
      ? { ...rings[2], activeCellCount: 0, maxDbz: 0, status: "clear" as const }
      : { ...rings[2] }
  ];

  let lightningRadar: SnowAndLightningObservatorySummary["lightningRadar"] = {
    ...prev.lightningRadar,
    rings: cloneRingsTuple(prev.lightningRadar.rings, false),
    cells: prev.lightningRadar.cells.map((c) => ({ ...c }))
  };
  if ((ageMs >= 30 * 60 * 1000 || hourOffset > 0) && h0) {
    const h0Lt: LightningHourPhysicsResult = {
      lightningProbPct: nextCurrent.lightningProbPct ?? h0.lightningProbPct ?? 0,
      lpiEffectiveJkg: h0.lpiJkg ?? 0,
      flashesPerMin: nextCurrent.lightningFlashesPerMin ?? h0.lightningFlashesPerMin ?? 0,
      cgFractionPct: h0.cgFractionPct ?? 28,
      isThundersnow: Boolean(nextCurrent.isThundersnow ?? h0.isThundersnow)
    };
    const h1Lt: LightningHourPhysicsResult | null = h1
      ? {
          lightningProbPct: h1.lightningProbPct ?? 0,
          lpiEffectiveJkg: h1.lpiJkg ?? 0,
          flashesPerMin: h1.lightningFlashesPerMin ?? 0,
          cgFractionPct: h1.cgFractionPct ?? 28,
          isThundersnow: Boolean(h1.isThundersnow)
        }
      : null;

    lightningRadar = buildLightningProximityRadar({
      updatedAtIso: prev.lightningRadar.updatedAtIso || new Date(nowMs).toISOString(),
      radarAvailable: false,
      currentRadarDbz: 0,
      radarCells: [],
      metarStations: [],
      hour0Lightning: h0Lt,
      hour1Lightning: h1Lt,
      surfaceTempC: nextCurrent.temperature,
      dekStatus: nextCurrent.dekStatus ?? h0.dekStatus ?? "none"
    });
  } else if (ageMs > 90 * 60 * 1000) {
    lightningRadar = {
      ...lightningRadar,
      radarBacked: false,
      nearestCellKm: null,
      nearestBearingTr: null,
      approachingEtaMin: null,
      cells: [],
      rings: cloneRingsTuple(lightningRadar.rings, true)
    };
  }

  const peak48hLightningProbPct = first48Hours.reduce(
    (m, h) => Math.max(m, h.lightningProbPct ?? 0),
    nextCurrent.lightningProbPct ?? lightningRadar.rings[0].probabilityPct
  );
  const peak168hLightningProbPct = first168Hours.reduce(
    (m, h) => Math.max(m, h.lightningProbPct ?? 0),
    peak48hLightningProbPct
  );
  const peak168hFlashesPerMin = Number(
    first168Hours
      .reduce(
        (m, h) => Math.max(m, h.lightningFlashesPerMin ?? 0),
        lightningRadar.currentFlashesPerMin
      )
      .toFixed(1)
  );
  const hasThundersnow168h = first168Hours.some((h) => Boolean(h.isThundersnow));
  const nextLightningHour = first168Hours.find((h) => (h.lightningProbPct ?? 0) >= 28);

  return {
    referenceElevationM: prev.referenceElevationM,
    soilTempNowC,
    roadTempNowC,
    hasAnySnow15d,
    hasAnySnow30d: hasAnySnow15d || hasSubseasonalSnow,
    nextSnowHourIso: nextSnowHour?.time ?? preservedLateSnowHourIso,
    nextSnowDateYmd: nextSnowDay?.date ?? null,
    total15dAirSnowCm,
    total15dGroundSnowCm,
    total15dRoadSnowCm,
    peak15dSnowpackCm,
    lowest15dSnowLineM,
    dekStatus15d,
    dekDeltaTSst850C,
    maxIcingRisk48h,
    maxBlowingSnow48h,
    lightningRadar,
    peak48hLightningProbPct,
    peak168hLightningProbPct,
    peak168hFlashesPerMin,
    hasThundersnow168h,
    nextLightningHourIso: nextLightningHour?.time ?? null
  };
}

/**
 * Re-anchors a cached `WeatherBundle` to `nowMs` so past hours/15-min slots/days
 * are never displayed as the present, while strictly preserving `fetchedAt` truth
 * and maintaining 100% canonical equality between `current` and `hourly[0]`.
 */
export function reanchorWeatherBundleToNow(
  bundle: WeatherBundle,
  nowMs = Date.now(),
  override?: FreshnessOverrideInput
): WeatherBundle {
  const authenticFetchedAt = bundle.freshness?.fetchedAt || bundle.fetchedAt;
  const parsedFetchMs = Date.parse(authenticFetchedAt);
  const effectiveFetchMs = Number.isFinite(parsedFetchMs) ? parsedFetchMs : nowMs;
  const ageMs = Math.max(0, nowMs - effectiveFetchMs);

  const fallbackOffsetSec = Number.isFinite(bundle.utcOffsetSeconds)
    ? bundle.utcOffsetSeconds
    : 0;
  const effectiveBundleTz =
    bundle.timezone === "UTC" && fallbackOffsetSec !== 0
      ? undefined
      : bundle.timezone;
  const tzResolver = createFastZonedTimeResolver(effectiveBundleTz, fallbackOffsetSec);
  const localNowParts = tzResolver.epochMsToLocalParts(nowMs);
  const localNowIsoMin = localNowParts.isoMinute; // "YYYY-MM-DDTHH:MM"
  const localNowHourIso = localNowParts.isoHour; // "YYYY-MM-DDTHH:00"
  const localTodayYmd = localNowParts.ymd; // "YYYY-MM-DD"
  const subHourFrac = Math.max(0, Math.min(1, localNowParts.minute / 60));

  // 1. Advance `hourly` & `hourlySoundings` to current IANA local hour (including fall-back fold check)
  let hourOffset = bundle.hourly.findIndex((h) => h.time >= localNowHourIso);
  if (hourOffset < 0) {
    hourOffset = Math.max(0, bundle.hourly.length - 1);
  } else if (
    bundle.hourly[hourOffset]?.time === localNowHourIso &&
    bundle.hourly[hourOffset + 1]?.time === localNowHourIso
  ) {
    const firstFoldUtcMs = tzResolver.localIsoToUtcDate(localNowHourIso).getTime();
    const secondFoldUtcMs = tzResolver
      .localIsoToUtcDate(localNowHourIso, firstFoldUtcMs)
      .getTime();
    if (nowMs >= secondFoldUtcMs) {
      hourOffset += 1;
    }
  }

  const nextHourly: HourlyPoint[] =
    hourOffset === 0 && ageMs < 20 * 60 * 1000
      ? bundle.hourly.map((pt, idx) => (idx === 0 ? { ...pt } : pt))
      : bundle.hourly.slice(hourOffset).map((pt) => ({
          ...pt,
          dayLabel: formatRelativeDayLabelTr(
            pt.time.slice(0, 10),
            localTodayYmd,
            "weekday"
          )
        }));

  const nextHourlySoundings =
    hourOffset > 0 && bundle.hourlySoundings.length > hourOffset
      ? bundle.hourlySoundings.slice(hourOffset)
      : bundle.hourlySoundings;

  const nextSounding = nextHourlySoundings[0] ?? bundle.sounding;

  // 2. Prune expired 15-minute radar/nowcast slots (allow current 15-min window)
  const floorMin = Math.floor(localNowParts.minute / 15) * 15;
  const localNowQuarterIso = `${localNowIsoMin.slice(0, 14)}${String(floorMin).padStart(2, "0")}`;
  const nextMinutely15 = bundle.minutely15
    ? bundle.minutely15.filter((pt) => pt.time >= localNowQuarterIso)
    : undefined;

  // 3. Advance `daily` array so bygone days are trimmed cleanly
  const filteredDaily = bundle.daily.filter((d) => d.date >= localTodayYmd);
  const baseDaily =
    filteredDaily.length > 0 ? filteredDaily : bundle.daily.slice(-1);
  const nextDaily: DailyPoint[] = baseDaily.map((d) => ({
    ...d,
    dayName: formatRelativeDayLabelTr(d.date, localTodayYmd, "weekday")
  }));

  // 4. Synchronize `current` & `nextHourly[0]` canonically (T+0 anchor)
  const curSolarElev = Number(
    computeSolarElevationDeg(
      bundle.location.lat,
      bundle.location.lon,
      new Date(nowMs)
    ).toFixed(1)
  );
  const curDaylight = solarElevationToDaylight(curSolarElev);

  let nextCurrent: CurrentWeather = { ...bundle.current };
  if ((hourOffset > 0 || ageMs >= 45 * 60 * 1000) && nextHourly.length > 0) {
    const h0 = nextHourly[0] as ExtendedHourlyPoint;
    const h1 = nextHourly[1] ?? h0;
    const interpTemp = Number(
      lerpScalar(h0.temperature, h1.temperature, subHourFrac).toFixed(1)
    );
    const interpApparent = Number(
      lerpScalar(
        h0.apparentTemperature,
        h1.apparentTemperature,
        subHourFrac
      ).toFixed(1)
    );
    const interpDew = Number(
      Math.min(
        interpTemp,
        lerpScalar(h0.dewPoint, h1.dewPoint, subHourFrac)
      ).toFixed(1)
    );
    const interpHumidity = Math.round(
      lerpScalar(h0.humidity, h1.humidity, subHourFrac)
    );
    const interpWetBulb = Number(
      wetBulbStullC(interpTemp, interpHumidity).toFixed(1)
    );
    const interpPressure = Number(
      lerpScalar(h0.pressure, h1.pressure, subHourFrac).toFixed(1)
    );
    const interpWind = Number(
      lerpScalar(h0.windSpeed, h1.windSpeed, subHourFrac).toFixed(1)
    );
    const interpGusts = Number(
      Math.max(
        interpWind,
        lerpScalar(h0.windGusts, h1.windGusts, subHourFrac)
      ).toFixed(1)
    );
    const interpUv = Number(
      lerpScalar(h0.uvIndex, h1.uvIndex, subHourFrac).toFixed(1)
    );

    const cleanPrecip0 = Number(Math.max(0, h0.precipitation).toFixed(2));
    const isWet = isWetActiveSample(cleanPrecip0, h0.airSnowCm);
    const potentialPhase: PrecipPhase =
      h0.potentialPrecipPhase ??
      (h0.precipPhase && h0.precipPhase !== "none"
        ? h0.precipPhase
        : h0.precipType === "snow" || (h0.airSnowCm ?? 0) >= 0.08
          ? "snow"
          : interpWetBulb <= 0.2
            ? "snow"
            : interpWetBulb <= 1.6
              ? "sleet"
              : "rain");
    const canonPhase: PrecipPhase = !isWet
      ? "none"
      : h0.precipPhase && h0.precipPhase !== "none"
        ? h0.precipPhase
        : potentialPhase;

    let canonAirSnow = 0;
    let canonGroundSnow = 0;
    let canonRoadSnow = 0;
    let canonSnowSlr = h0.snowSlr;
    if (isWet && (canonPhase === "snow" || canonPhase === "sleet")) {
      const effSlr0 = resolveThermalFallbackSlr(h0.snowSlr, interpWetBulb);
      canonSnowSlr = h0.snowSlr && h0.snowSlr > 0 ? h0.snowSlr : effSlr0;
      if ((h0.airSnowCm ?? 0) > 0) {
        canonAirSnow = h0.airSnowCm!;
        canonGroundSnow = h0.groundSnowCm ?? 0;
        canonRoadSnow = h0.roadSnowCm ?? 0;
      } else if (h0.airSnowCm === undefined || canonPhase === "snow") {
        const snowFrac0 = canonPhase === "snow" ? 1 : 0.45;
        const rawAir0 = cleanPrecip0 * snowFrac0 * (effSlr0 / 10);
        const effSoil0 =
          h0.soilTempC ?? Number((interpTemp * 0.85 + 0.8).toFixed(1));
        const effRoad0 =
          h0.roadTempC ?? Number((interpTemp * 0.9 + 1.4).toFixed(1));
        const rawGnd0 =
          rawAir0 * (effSoil0 <= 0.2 ? 0.9 : effSoil0 <= 1.5 ? 0.45 : 0);
        const rawRd0 =
          rawAir0 * (effRoad0 <= 0.1 ? 0.85 : effRoad0 <= 1.0 ? 0.3 : 0);
        canonAirSnow = rawAir0 < 0.04 ? 0 : Number(rawAir0.toFixed(1));
        canonGroundSnow = rawGnd0 < 0.04 ? 0 : Number(rawGnd0.toFixed(1));
        canonRoadSnow = rawRd0 < 0.04 ? 0 : Number(rawRd0.toFixed(1));
      }
    }

    const canonType: PrecipType = !isWet
      ? "none"
      : canonPhase === "snow" ||
          (canonPhase === "sleet" &&
            (canonAirSnow >= 0.15 || interpWetBulb <= 0.4))
        ? "snow"
        : "rain";
    const canonLtProb = h0.lightningProbPct ?? 0;
    const canonThundersnow = Boolean(h0.isThundersnow);
    const sky = resolveCanonicalSkyCondition({
      isWet,
      weatherCode: h0.weatherCode,
      precipPhase: canonPhase,
      precipProbability: h0.precipProbability,
      cloudCover: h0.cloudCover,
      wetBulbC: interpWetBulb,
      lightningProbPct: canonLtProb,
      isThundersnow: canonThundersnow,
      precipMm: cleanPrecip0,
      snowCm: canonAirSnow,
      capeJkg: h0.cape ?? bundle.nativeConvective?.cape ?? null,
      blowingSnowRisk: h0.blowingSnowRisk,
      fallbackCondition: h0.condition
    });
    const canonStormScore = h0.stormScore ?? bundle.current.stormScore;

    nextCurrent = {
      ...bundle.current,
      time: localNowIsoMin,
      temperature: interpTemp,
      apparentTemperature: interpApparent,
      wetBulbC: interpWetBulb,
      tempBand:
        h0.tempP10 !== undefined && h0.tempP90 !== undefined
          ? {
              p10: h0.tempP10,
              p50: interpTemp,
              p90: h0.tempP90,
              members: bundle.hybrid.ensembleMembers ?? 0
            }
          : bundle.current.tempBand,
      humidity: interpHumidity,
      dewPoint: interpDew,
      pressure: interpPressure,
      windSpeed: interpWind,
      windGusts: interpGusts,
      windDirection: h0.windDirection,
      beaufort: windKmhToBeaufort(interpWind),
      cloudCover: h0.cloudCover,
      visibilityKm: h0.visibilityKm,
      uvIndex: interpUv,
      uvLabel: classifyUvIndex(interpUv),
      precipitation: cleanPrecip0,
      precipProbability: h0.precipProbability,
      precipConsensus: h0.precipConsensus,
      precipType: canonType,
      precipPhase: canonPhase,
      potentialPrecipPhase: potentialPhase,
      subHourOffsetFrac: subHourFrac,
      snowLineElevationM: h0.snowLineElevationM ?? null,
      airSnowCmHr: canonAirSnow,
      groundSnowCmHr: canonGroundSnow,
      roadSnowCmHr: canonRoadSnow,
      snowpackDepthCm: h0.snowpackDepthCm ?? 0,
      snowSlr: canonSnowSlr,
      snowQualityTr: h0.snowQualityTr,
      soilTempC: h0.soilTempC,
      roadTempC: h0.roadTempC,
      icingRisk: h0.icingRisk,
      blowingSnowRisk: h0.blowingSnowRisk,
      dekStatus: h0.dekStatus,
      lightningProbPct: canonLtProb,
      lightningFlashesPerMin: h0.lightningFlashesPerMin ?? 0,
      isThundersnow: canonThundersnow,
      weatherCode: sky.weatherCode,
      condition: sky.condition,
      isStorm: h0.isStorm,
      stormScore: canonStormScore,
      isDay: curSolarElev > 0,
      solarElevationDeg: curSolarElev,
      daylight: curDaylight,
      sunrise: nextDaily[0]?.sunrise ?? bundle.current.sunrise,
      sunset: nextDaily[0]?.sunset ?? bundle.current.sunset,
      temp850hPa: h0.temp850hPa
    };
  } else {
    const baseCur = bundle.current;
    const h0 = nextHourly[0] as ExtendedHourlyPoint | undefined;
    const curWetBulb =
      baseCur.wetBulbC ??
      Number(wetBulbStullC(baseCur.temperature, baseCur.humidity).toFixed(1));
    const cleanPrecip = Number(Math.max(0, baseCur.precipitation).toFixed(2));
    const rawAirSnow = baseCur.airSnowCmHr ?? h0?.airSnowCm ?? 0;
    const isWet = isWetActiveSample(cleanPrecip, rawAirSnow);
    const potentialPhase: PrecipPhase =
      baseCur.potentialPrecipPhase ??
      h0?.potentialPrecipPhase ??
      (baseCur.precipPhase && baseCur.precipPhase !== "none"
        ? baseCur.precipPhase
        : h0?.precipPhase && h0.precipPhase !== "none"
          ? h0.precipPhase
          : baseCur.precipType === "snow" || rawAirSnow >= 0.08
            ? "snow"
            : curWetBulb <= 0.2
              ? "snow"
              : curWetBulb <= 1.6
                ? "sleet"
                : "rain");
    const canonPhase: PrecipPhase = !isWet
      ? "none"
      : baseCur.precipPhase && baseCur.precipPhase !== "none"
        ? baseCur.precipPhase
        : potentialPhase;

    let canonAirSnow = 0;
    let canonGroundSnow = 0;
    let canonRoadSnow = 0;
    let canonSnowSlr = baseCur.snowSlr ?? h0?.snowSlr;
    if (isWet && (canonPhase === "snow" || canonPhase === "sleet")) {
      const effSlr = resolveThermalFallbackSlr(
        baseCur.snowSlr ?? h0?.snowSlr,
        curWetBulb
      );
      canonSnowSlr =
        (baseCur.snowSlr && baseCur.snowSlr > 0
          ? baseCur.snowSlr
          : h0?.snowSlr && h0.snowSlr > 0
            ? h0.snowSlr
            : undefined) ?? effSlr;
      if (baseCur.airSnowCmHr !== undefined && baseCur.airSnowCmHr > 0) {
        canonAirSnow = baseCur.airSnowCmHr;
        canonGroundSnow = baseCur.groundSnowCmHr ?? h0?.groundSnowCm ?? 0;
        canonRoadSnow = baseCur.roadSnowCmHr ?? h0?.roadSnowCm ?? 0;
      } else if (h0 && h0.precipitation >= 0.05 && (h0.airSnowCm ?? 0) > 0) {
        const scale = cleanPrecip / h0.precipitation;
        const rawAir = (h0.airSnowCm ?? 0) * scale;
        const rawGnd = (h0.groundSnowCm ?? 0) * scale;
        const rawRd = (h0.roadSnowCm ?? 0) * scale;
        canonAirSnow =
          scale === 1
            ? (h0.airSnowCm ?? 0)
            : rawAir < 0.04
              ? 0
              : Number(rawAir.toFixed(1));
        canonGroundSnow =
          scale === 1
            ? (h0.groundSnowCm ?? 0)
            : rawGnd < 0.04
              ? 0
              : Number(rawGnd.toFixed(1));
        canonRoadSnow =
          scale === 1
            ? (h0.roadSnowCm ?? 0)
            : rawRd < 0.04
              ? 0
              : Number(rawRd.toFixed(1));
      } else if (baseCur.airSnowCmHr === undefined || canonPhase === "snow") {
        const snowFrac = canonPhase === "snow" ? 1 : 0.45;
        const rawAir = cleanPrecip * snowFrac * (effSlr / 10);
        const effSoil =
          baseCur.soilTempC ??
          h0?.soilTempC ??
          Number((baseCur.temperature * 0.85 + 0.8).toFixed(1));
        const effRoad =
          baseCur.roadTempC ??
          h0?.roadTempC ??
          Number((baseCur.temperature * 0.9 + 1.4).toFixed(1));
        const rawGnd =
          rawAir * (effSoil <= 0.2 ? 0.9 : effSoil <= 1.5 ? 0.45 : 0);
        const rawRd =
          rawAir * (effRoad <= 0.1 ? 0.85 : effRoad <= 1.0 ? 0.3 : 0);
        canonAirSnow = rawAir < 0.04 ? 0 : Number(rawAir.toFixed(1));
        canonGroundSnow = rawGnd < 0.04 ? 0 : Number(rawGnd.toFixed(1));
        canonRoadSnow = rawRd < 0.04 ? 0 : Number(rawRd.toFixed(1));
      }
    }

    const canonType: PrecipType = !isWet
      ? "none"
      : canonPhase === "snow" ||
          (canonPhase === "sleet" && (canonAirSnow >= 0.15 || curWetBulb <= 0.4))
        ? "snow"
        : "rain";
    const canonLtProb = baseCur.lightningProbPct ?? h0?.lightningProbPct ?? 0;
    const canonThundersnow = Boolean(baseCur.isThundersnow ?? h0?.isThundersnow);
    const hasSkyContradiction =
      (!isWet &&
        baseCur.weatherCode >= 51 &&
        !(canonLtProb >= 55 && baseCur.weatherCode >= 95)) ||
      (isWet &&
        canonPhase === "snow" &&
        !(
          (baseCur.weatherCode >= 71 && baseCur.weatherCode <= 77) ||
          baseCur.weatherCode === 85 ||
          baseCur.weatherCode === 86 ||
          baseCur.weatherCode >= 95
        )) ||
      (isWet &&
        canonPhase === "rain" &&
        (baseCur.weatherCode < 51 ||
          (baseCur.weatherCode >= 71 && baseCur.weatherCode <= 77) ||
          baseCur.weatherCode === 85 ||
          baseCur.weatherCode === 86));
    const reconciledSky =
      hasSkyContradiction || isWet
        ? resolveCanonicalSkyCondition({
            isWet,
            weatherCode: baseCur.weatherCode,
            precipPhase: canonPhase,
            precipProbability: baseCur.precipProbability,
            cloudCover: baseCur.cloudCover,
            wetBulbC: curWetBulb,
            lightningProbPct: canonLtProb,
            isThundersnow: canonThundersnow,
            precipMm: cleanPrecip,
            snowCm: canonAirSnow,
            capeJkg: h0?.cape ?? bundle.nativeConvective?.cape ?? null,
            blowingSnowRisk: baseCur.blowingSnowRisk ?? h0?.blowingSnowRisk,
            fallbackCondition: baseCur.condition
          })
        : { weatherCode: baseCur.weatherCode, condition: baseCur.condition };

    const effSolarElev =
      ageMs >= 10 * 60 * 1000 ? curSolarElev : baseCur.solarElevationDeg;
    const effDaylight =
      ageMs >= 10 * 60 * 1000 ? curDaylight : baseCur.daylight;
    const effSubHourFrac =
      ageMs >= 2 * 60 * 1000
        ? subHourFrac
        : (baseCur.subHourOffsetFrac ?? subHourFrac);

    nextCurrent = {
      ...baseCur,
      precipitation: cleanPrecip,
      wetBulbC: curWetBulb,
      precipType: canonType,
      precipPhase: canonPhase,
      potentialPrecipPhase: potentialPhase,
      subHourOffsetFrac: effSubHourFrac,
      airSnowCmHr: canonAirSnow,
      groundSnowCmHr: canonGroundSnow,
      roadSnowCmHr: canonRoadSnow,
      snowpackDepthCm: baseCur.snowpackDepthCm ?? h0?.snowpackDepthCm ?? 0,
      snowSlr: canonSnowSlr,
      snowQualityTr: baseCur.snowQualityTr ?? h0?.snowQualityTr,
      soilTempC: baseCur.soilTempC ?? h0?.soilTempC,
      roadTempC: baseCur.roadTempC ?? h0?.roadTempC,
      icingRisk: baseCur.icingRisk ?? h0?.icingRisk,
      blowingSnowRisk: baseCur.blowingSnowRisk ?? h0?.blowingSnowRisk,
      dekStatus: baseCur.dekStatus ?? h0?.dekStatus,
      snowLineElevationM:
        baseCur.snowLineElevationM !== undefined
          ? baseCur.snowLineElevationM
          : (h0?.snowLineElevationM ?? null),
      lightningProbPct: canonLtProb,
      lightningFlashesPerMin:
        baseCur.lightningFlashesPerMin ?? h0?.lightningFlashesPerMin,
      isThundersnow: baseCur.isThundersnow ?? h0?.isThundersnow,
      weatherCode: reconciledSky.weatherCode,
      condition: reconciledSky.condition,
      stormScore: baseCur.stormScore ?? h0?.stormScore,
      isDay: ageMs >= 10 * 60 * 1000 ? curSolarElev > 0 : baseCur.isDay,
      solarElevationDeg: effSolarElev,
      daylight: effDaylight,
      temp850hPa: baseCur.temp850hPa ?? h0?.temp850hPa ?? null
    };
  }

  // Enforce 100% canonical identity between `nextCurrent` and `nextHourly[0]` ("Şimdi" column)
  if (nextHourly.length > 0) {
    const h0 = nextHourly[0] as ExtendedHourlyPoint;
    const syncedH0: ExtendedHourlyPoint = {
      ...h0,
      dayLabel: formatRelativeDayLabelTr(
        h0.time.slice(0, 10),
        localTodayYmd,
        "weekday"
      ),
      temperature: nextCurrent.temperature,
      tempP10: nextCurrent.tempBand?.p10 ?? h0.tempP10,
      tempP90: nextCurrent.tempBand?.p90 ?? h0.tempP90,
      apparentTemperature: nextCurrent.apparentTemperature,
      wetBulbC: nextCurrent.wetBulbC,
      humidity: nextCurrent.humidity,
      dewPoint: nextCurrent.dewPoint,
      pressure: nextCurrent.pressure,
      windSpeed: nextCurrent.windSpeed,
      windGusts: nextCurrent.windGusts,
      windDirection: nextCurrent.windDirection,
      cloudCover: nextCurrent.cloudCover,
      visibilityKm: nextCurrent.visibilityKm,
      uvIndex: nextCurrent.uvIndex,
      precipitation: nextCurrent.precipitation,
      precipProbability: nextCurrent.precipProbability,
      precipConsensus: nextCurrent.precipConsensus,
      precipType: nextCurrent.precipType,
      precipPhase: nextCurrent.precipPhase ?? "none",
      potentialPrecipPhase: nextCurrent.potentialPrecipPhase,
      subHourOffsetFrac: nextCurrent.subHourOffsetFrac ?? subHourFrac,
      snowLineElevationM: nextCurrent.snowLineElevationM ?? null,
      airSnowCm: nextCurrent.airSnowCmHr ?? 0,
      groundSnowCm: nextCurrent.groundSnowCmHr ?? 0,
      roadSnowCm: nextCurrent.roadSnowCmHr ?? 0,
      snowpackDepthCm: nextCurrent.snowpackDepthCm ?? h0.snowpackDepthCm ?? 0,
      snowSlr: nextCurrent.snowSlr ?? h0.snowSlr,
      snowQualityTr: nextCurrent.snowQualityTr ?? h0.snowQualityTr,
      soilTempC: nextCurrent.soilTempC ?? h0.soilTempC,
      roadTempC: nextCurrent.roadTempC ?? h0.roadTempC,
      icingRisk: nextCurrent.icingRisk ?? h0.icingRisk,
      blowingSnowRisk: nextCurrent.blowingSnowRisk ?? h0.blowingSnowRisk,
      dekStatus: nextCurrent.dekStatus ?? h0.dekStatus,
      snowAccum:
        hourOffset === 0
          ? Math.max(h0.snowAccum, nextCurrent.airSnowCmHr ?? 0)
          : h0.snowAccum,
      weatherCode: nextCurrent.weatherCode,
      condition: nextCurrent.condition,
      isStorm: nextCurrent.isStorm,
      stormScore: nextCurrent.stormScore ?? h0.stormScore,
      lightningProbPct: nextCurrent.lightningProbPct ?? 0,
      lightningFlashesPerMin:
        nextCurrent.lightningFlashesPerMin ?? h0.lightningFlashesPerMin,
      isThundersnow: nextCurrent.isThundersnow ?? h0.isThundersnow,
      solarElevationDeg: nextCurrent.solarElevationDeg,
      daylight: nextCurrent.daylight,
      temp850hPa: nextCurrent.temp850hPa ?? h0.temp850hPa ?? null,
      verticalVelocity700Ms: h0.verticalVelocity700Ms ?? null
    };
    nextHourly[0] = syncedH0;
  }

  // Recompute remaining cumulative rain/snow integrals from the canonical T+0 anchor (`nextHourly[0]`)
  if (hourOffset > 0 && nextHourly.length > 0) {
    let runningRain = 0;
    let runningSnow = 0;
    let runningGroundSnow = 0;
    for (let i = 0; i < nextHourly.length; i++) {
      const pt = nextHourly[i];
      const isPtWet = isWetActiveSample(pt.precipitation, pt.airSnowCm);
      const effSlr = resolveEffectiveSlr(pt.snowSlr);
      if (pt.airSnowCm !== undefined) {
        const effAirSnowCm = isPtWet ? Math.max(0, pt.airSnowCm) : 0;
        const effGroundSnowCm = isPtWet ? Math.max(0, pt.groundSnowCm ?? 0) : 0;
        runningSnow = Number((runningSnow + effAirSnowCm).toFixed(2));
        runningGroundSnow = Number(
          (runningGroundSnow + effGroundSnowCm).toFixed(2)
        );
        const snowSweMm =
          isPtWet && pt.airSnowCm > 0 ? (pt.airSnowCm * 10) / effSlr : 0;
        const liqPart = isPtWet ? Math.max(0, pt.precipitation - snowSweMm) : 0;
        if (liqPart > 0) {
          runningRain = Number((runningRain + liqPart).toFixed(2));
        }
      } else if (
        isPtWet &&
        (pt.precipType === "snow" || pt.precipPhase === "snow")
      ) {
        const estSnowCm = pt.precipitation * (effSlr / 10);
        runningSnow = Number((runningSnow + estSnowCm).toFixed(2));
      } else if (isPtWet && pt.precipPhase === "sleet") {
        const snowSweMm = pt.precipitation * 0.45;
        const liqPart = Math.max(0, pt.precipitation - snowSweMm);
        runningSnow = Number(
          (runningSnow + snowSweMm * (effSlr / 10)).toFixed(2)
        );
        if (liqPart > 0) {
          runningRain = Number((runningRain + liqPart).toFixed(2));
        }
      } else if (pt.precipitation > 0) {
        runningRain = Number((runningRain + pt.precipitation).toFixed(2));
      }

      nextHourly[i] = {
        ...pt,
        rainAccum: runningRain,
        snowAccum: runningSnow,
        groundAccumSnowCm:
          pt.groundAccumSnowCm !== undefined
            ? runningGroundSnow
            : pt.groundAccumSnowCm
      };
    }
  }

  if (nextDaily.length > 0) {
    const d0 = nextDaily[0];
    nextDaily[0] = {
      ...d0,
      tempMax: Math.max(d0.tempMax, nextCurrent.temperature),
      tempMin: Math.min(d0.tempMin, nextCurrent.temperature),
      precipSum: Number(
        Math.max(d0.precipSum, nextCurrent.precipitation).toFixed(2)
      ),
      airSnowSumCm:
        d0.airSnowSumCm !== undefined
          ? Number(
              Math.max(d0.airSnowSumCm, nextCurrent.airSnowCmHr ?? 0).toFixed(1)
            )
          : d0.airSnowSumCm,
      groundSnowSumCm:
        d0.groundSnowSumCm !== undefined
          ? Number(
              Math.max(
                d0.groundSnowSumCm,
                nextCurrent.groundSnowCmHr ?? 0
              ).toFixed(1)
            )
          : d0.groundSnowSumCm,
      roadSnowSumCm:
        d0.roadSnowSumCm !== undefined
          ? Number(
              Math.max(d0.roadSnowSumCm, nextCurrent.roadSnowCmHr ?? 0).toFixed(1)
            )
          : d0.roadSnowSumCm,
      maxSnowpackDepthCm:
        d0.maxSnowpackDepthCm !== undefined
          ? Number(
              Math.max(
                d0.maxSnowpackDepthCm,
                nextCurrent.snowpackDepthCm ?? 0
              ).toFixed(1)
            )
          : d0.maxSnowpackDepthCm,
      lightningProbMaxPct:
        d0.lightningProbMaxPct !== undefined ||
        nextCurrent.lightningProbPct !== undefined
          ? Math.max(d0.lightningProbMaxPct ?? 0, nextCurrent.lightningProbPct ?? 0)
          : undefined
    };
  }

  const resolvedMeta: FreshnessOverrideInput = override ?? {
    status: bundle.freshness?.status ?? "live",
    sourceTier: bundle.freshness?.sourceTier ?? "live",
    cachedAtMs: bundle.freshness?.cachedAtMs ?? effectiveFetchMs,
    staleReason: bundle.freshness?.staleReason,
    degradedStreams: bundle.freshness?.degradedStreams,
    modelsRespondedCount: bundle.freshness?.modelsRespondedCount
  };

  const freshness = buildFreshnessMeta(authenticFetchedAt, nowMs, resolvedMeta);

  const lastDailyYmd = nextDaily[nextDaily.length - 1]?.date ?? localTodayYmd;
  const nextSubseasonal = bundle.subseasonal
    ? {
        ...bundle.subseasonal,
        days: bundle.subseasonal.days.filter((d) => d.date > lastDailyYmd)
      }
    : bundle.subseasonal;

  const nextSnowAndLightning = reanchorSnowAndLightningSummary({
    previous: bundle.snowAndLightning,
    nextCurrent,
    nextHourly,
    nextDaily,
    nextSubseasonal,
    ageMs,
    hourOffset,
    nowMs
  });

  if (nextSnowAndLightning) {
    nextCurrent = {
      ...nextCurrent,
      soilTempC: nextSnowAndLightning.soilTempNowC,
      roadTempC: nextSnowAndLightning.roadTempNowC
    };
    if (nextHourly.length > 0) {
      nextHourly[0] = {
        ...nextHourly[0],
        soilTempC: nextSnowAndLightning.soilTempNowC,
        roadTempC: nextSnowAndLightning.roadTempNowC
      };
    }
  }

  const ageHours = Math.max(0, ageMs / 3600_000);
  const shouldDecayConfidence =
    freshness.status !== "live" ||
    (freshness.degradedStreams?.length ?? 0) > 0 ||
    ageHours >= 0.75;
  const decayedHybridConfidence = shouldDecayConfidence
    ? decayConfidenceForStaleOrDegraded(bundle.hybrid.confidencePct, {
        status: freshness.status,
        ageHours,
        degradedStreamCount: freshness.degradedStreams?.length ?? 0
      })
    : bundle.hybrid.confidencePct;
  const decayedDaily = shouldDecayConfidence
    ? nextDaily.map((d) =>
        d.confidencePct !== undefined
          ? {
              ...d,
              confidencePct: decayConfidenceForStaleOrDegraded(d.confidencePct, {
                status: freshness.status,
                ageHours,
                degradedStreamCount: freshness.degradedStreams?.length ?? 0
              })
            }
          : d
      )
    : nextDaily;
  const nextHybrid = shouldDecayConfidence
    ? {
        ...bundle.hybrid,
        confidencePct: decayedHybridConfidence,
        engineMeta: bundle.hybrid.engineMeta
          ? {
              ...bundle.hybrid.engineMeta,
              accuracyBreakdown: bundle.hybrid.engineMeta.accuracyBreakdown
                ? {
                    ...bundle.hybrid.engineMeta.accuracyBreakdown,
                    totalPct: decayedHybridConfidence
                  }
                : undefined
            }
          : undefined
      }
    : bundle.hybrid;

  // 5b. Re-anchor Bursa Cryosphere v6.2 timestamps, lead minutes & queried matrix22 target row on cache hit
  let nextCryosphere = bundle.cryosphere;
  if (bundle.cryosphere && hourOffset > 0) {
    const isCryoIsoExpired = (iso: string | null): boolean => {
      if (!iso) return false;
      if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(iso)) {
        const parsed = Date.parse(iso);
        return Number.isFinite(parsed) && parsed < nowMs;
      }
      return iso.slice(0, 16) < localNowIsoMin;
    };

    const prevQ = bundle.cryosphere.quantumSnow;
    const shiftMin = hourOffset * 60;
    const prevStickIso = prevQ.asphaltStickIso;
    const stickExpired = isCryoIsoExpired(prevStickIso);
    const nextStickIso = stickExpired ? null : prevStickIso;
    const nextStickLeadMin =
      stickExpired || prevQ.asphaltStickLeadMinutes === null
        ? null
        : Math.max(0, prevQ.asphaltStickLeadMinutes - shiftMin);

    const prevFlipIso = bundle.cryosphere.diabatic.rainToSnowFlipIso;
    const nextFlipIso = isCryoIsoExpired(prevFlipIso) ? null : prevFlipIso;

    const targetLocId = bundle.location.id;
    const nextMatrix22 =
      bundle.cryosphere.matrix22.length > 0 && nextHourly.length > 0
        ? bundle.cryosphere.matrix22.map((row) => {
            const isTargetRow =
              row.id === targetLocId ||
              (targetLocId === "bursa-tr" && row.districtKey === "osmangazi");
            if (!isTargetRow) return row;
            return {
              ...row,
              tempNowC: nextCurrent.temperature,
              wetBulbNowC: nextCurrent.wetBulbC ?? row.wetBulbNowC,
              precipNowMmHr: nextCurrent.precipitation,
              phaseNow: nextCurrent.precipPhase ?? row.phaseNow,
              snowLineNowM: Math.round(
                nextHourly[0].snowLineElevationM ?? row.snowLineNowM
              ),
              roadIcingRisk: nextCurrent.icingRisk ?? row.roadIcingRisk
            };
          })
        : bundle.cryosphere.matrix22;

    nextCryosphere = {
      ...bundle.cryosphere,
      diabatic: {
        ...bundle.cryosphere.diabatic,
        rainToSnowFlipIso: nextFlipIso
      },
      quantumSnow: {
        ...prevQ,
        asphaltStickIso: nextStickIso,
        asphaltStickLeadMinutes: nextStickLeadMin
      },
      matrix22: nextMatrix22
    };
  }

  const normalizeProvCode = (code?: string | null): string | null => {
    if (typeof code !== "string") return null;
    const trimmed = code.trim().toUpperCase();
    return trimmed.length > 0 ? trimmed : null;
  };
  const bPc = normalizeProvCode(bundle.location.provinceCode);

  // 5c. Re-anchor or expire Bursa Brain 24h radar warnings (strictly TR-16 only)
  let nextBursaBrainWarnings: BursaRadarWarningPayload | undefined = undefined;
  if (bundle.bursaBrainWarnings && bPc === "TR-16") {
    const prevWarnings = bundle.bursaBrainWarnings;
    const genMs = Date.parse(prevWarnings.generatedAtIso);
    const warnAgeMs = Number.isFinite(genMs) ? Math.max(0, nowMs - genMs) : ageMs;
    if (warnAgeMs > 90 * 60 * 1000) {
      nextBursaBrainWarnings = {
        ...prevWarnings,
        learningActive: false,
        learningSampleCount: 0,
        learningConfidencePct: 0,
        activeSystemId: null,
        activeSystemRegime: null,
        symbols: []
      };
    } else {
      const elapsedMin = Math.max(0, Math.round(warnAgeMs / 60_000));
      nextBursaBrainWarnings = {
        ...prevWarnings,
        symbols: prevWarnings.symbols.map((sym): BursaRadarWarningSymbol => {
          const clonedDrivers = Array.isArray(sym.driversTr) ? [...sym.driversTr] : [];
          if (sym.etaMinutes !== null && Number.isFinite(sym.etaMinutes) && sym.etaMinutes > 0 && elapsedMin > 0) {
            const nextEta = Math.max(0, sym.etaMinutes - elapsedMin);
            return {
              ...sym,
              etaMinutes: nextEta,
              status: nextEta === 0 ? ("active" as const) : ("approaching" as const),
              driversTr: clonedDrivers
            };
          }
          return {
            ...sym,
            driversTr: clonedDrivers
          };
        })
      };
    }
  }

  // 5d. Re-anchor or isolate multi-brain `radarSystemIntel`
  let nextRadarSystemIntel: RadarSystemIntelligencePayload | undefined = undefined;
  if (bundle.radarSystemIntel) {
    const prevIntel = bundle.radarSystemIntel;
    const pPc = normalizeProvCode(prevIntel.provinceCode);
    const isCrossProvinceContaminated = Boolean(bPc && pPc && bPc !== pPc);

    if (!isCrossProvinceContaminated) {
      const genMs = Date.parse(prevIntel.generatedAtIso);
      const intelAgeMs = Number.isFinite(genMs) ? Math.max(0, nowMs - genMs) : ageMs;
      const elapsedMin = Math.max(0, Math.round(intelAgeMs / 60_000));
      const nextRadarBacked = prevIntel.radarBacked && intelAgeMs < 30 * 60 * 1000;
      const isExpiredBeyond90m = intelAgeMs > 90 * 60 * 1000;

      const cloneCoupledLayer = (
        l: CoupledAtmosphericLayerSnapshot,
        overrides: Partial<CoupledAtmosphericLayerSnapshot>
      ): CoupledAtmosphericLayerSnapshot => ({
        ...l,
        ...overrides,
        levels: Array.isArray(l.levels) ? l.levels.map((row) => ({ ...row })) : []
      });

      const reanchorCoupledLayers = (
        layers: ReadonlyArray<CoupledAtmosphericLayerSnapshot>
      ): CoupledAtmosphericLayerSnapshot[] => {
        const out: CoupledAtmosphericLayerSnapshot[] = [];
        for (const l of layers) {
          if (nextHourly.length > 0) {
            const matchedIdx = l.timeIso
              ? nextHourly.findIndex((hp) => hp.time === l.timeIso)
              : -1;
            if (matchedIdx >= 0) {
              out.push(cloneCoupledLayer(l, { hourIdx: matchedIdx }));
              continue;
            }
          }
          const shiftedIdx = l.hourIdx - hourOffset;
          if (shiftedIdx >= 0) {
            if (nextHourly.length > 0) {
              const clampedIdx = Math.max(
                0,
                Math.min(
                  nextHourly.length - 1,
                  Number.isFinite(shiftedIdx) ? shiftedIdx : 0
                )
              );
              out.push(
                cloneCoupledLayer(l, {
                  hourIdx: clampedIdx,
                  timeIso: nextHourly[clampedIdx]?.time ?? l.timeIso,
                  hourLabel: nextHourly[clampedIdx]?.hourLabel ?? l.hourLabel
                })
              );
            } else {
              out.push(cloneCoupledLayer(l, { hourIdx: shiftedIdx }));
            }
          }
        }
        return out;
      };

      const reanchorWaypoints = (
        waypoints: ReadonlyArray<LifecycleWaypoint>
      ): LifecycleWaypoint[] => {
        const out: LifecycleWaypoint[] = [];
        for (const wp of waypoints) {
          const rawNextOffset = wp.offsetMin - elapsedMin;
          if (rawNextOffset < 0) continue;
          const nextOffsetMin = Math.max(
            0,
            Number.isFinite(rawNextOffset) ? rawNextOffset : 0
          );

          let nextCoupledHourIdx = wp.coupledHourIdx - hourOffset;
          let nextCoupledHourIso = wp.coupledHourIso;
          if (nextHourly.length > 0) {
            const matchedIdx = wp.coupledHourIso
              ? nextHourly.findIndex((hp) => hp.time === wp.coupledHourIso)
              : -1;
            if (matchedIdx >= 0) {
              nextCoupledHourIdx = matchedIdx;
            } else {
              nextCoupledHourIdx = Math.max(
                0,
                Math.min(
                  nextHourly.length - 1,
                  Number.isFinite(nextCoupledHourIdx) ? nextCoupledHourIdx : 0
                )
              );
              nextCoupledHourIso =
                nextHourly[nextCoupledHourIdx]?.time ?? wp.coupledHourIso;
            }
          } else if (nextCoupledHourIdx < 0) {
            nextCoupledHourIdx = 0;
          }

          out.push({
            ...wp,
            offsetMin: nextOffsetMin,
            coupledHourIdx: nextCoupledHourIdx,
            coupledHourIso: nextCoupledHourIso
          });
        }
        return out;
      };

      const nextExtractedMasses: RadarExtractedMass[] = isExpiredBeyond90m
        ? []
        : prevIntel.extractedMasses.reduce<RadarExtractedMass[]>((acc, m) => {
            if (m.dissipationMinutes !== null && elapsedMin > m.dissipationMinutes) {
              return acc;
            }
            const nextWaypoints = reanchorWaypoints(m.waypoints);
            if (m.waypoints.length > 0 && nextWaypoints.length === 0) {
              return acc;
            }
            const nextDissipMin =
              m.dissipationMinutes !== null
                ? Math.max(0, m.dissipationMinutes - elapsedMin)
                : null;
            acc.push({
              ...m,
              peakAtMin: Math.max(0, m.peakAtMin - elapsedMin),
              dissipationMinutes: nextDissipMin,
              waypoints: nextWaypoints,
              brainVotes: Array.isArray(m.brainVotes)
                ? m.brainVotes.map((bv) => ({ ...bv }))
                : [],
              coupledLayers: reanchorCoupledLayers(m.coupledLayers)
            });
            return acc;
          }, []);

      const nextInitiationHotspots: MassInitiationHotspot[] = isExpiredBeyond90m
        ? []
        : prevIntel.initiationHotspots.reduce<MassInitiationHotspot[]>((acc, h) => {
            if (h.dissipationMinutes !== null && elapsedMin > h.dissipationMinutes) {
              return acc;
            }
            const nextWaypoints = reanchorWaypoints(h.waypoints);
            if (h.waypoints.length > 0 && nextWaypoints.length === 0) {
              return acc;
            }
            const nextLayers = reanchorCoupledLayers(h.coupledLayers);
            let nextHourIdx = h.coupledHourIdx - hourOffset;
            let nextHourIso = h.coupledHourIso;
            if (nextHourly.length > 0) {
              const matchedIdx = h.coupledHourIso
                ? nextHourly.findIndex((hp) => hp.time === h.coupledHourIso)
                : -1;
              if (matchedIdx >= 0) {
                nextHourIdx = matchedIdx;
              } else if (nextHourIdx >= 0 && nextHourIdx < nextHourly.length) {
                nextHourIso = nextHourly[nextHourIdx].time;
              } else if (nextLayers.length > 0) {
                nextHourIdx = Math.max(
                  0,
                  Math.min(nextHourly.length - 1, nextLayers[0].hourIdx)
                );
                nextHourIso = nextHourly[nextHourIdx]?.time ?? nextLayers[0].timeIso;
              } else {
                nextHourIdx = Math.max(
                  0,
                  Math.min(
                    nextHourly.length - 1,
                    Number.isFinite(nextHourIdx) ? nextHourIdx : 0
                  )
                );
                nextHourIso = nextHourly[nextHourIdx]?.time ?? h.coupledHourIso;
              }
            } else if (nextHourIdx < 0) {
              nextHourIdx = nextLayers[0]?.hourIdx ?? 0;
              nextHourIso = nextLayers[0]?.timeIso ?? h.coupledHourIso;
            }

            acc.push({
              ...h,
              ...(bPc !== "TR-16" ? { dominantPhenomenon: null } : {}),
              expectedOnsetMin: Math.max(0, h.expectedOnsetMin - elapsedMin),
              dissipationMinutes:
                h.dissipationMinutes !== null
                  ? Math.max(0, h.dissipationMinutes - elapsedMin)
                  : null,
              coupledHourIdx: nextHourIdx,
              coupledHourIso: nextHourIso,
              waypoints: nextWaypoints,
              brainVotes: Array.isArray(h.brainVotes)
                ? h.brainVotes.map((bv) => ({ ...bv }))
                : [],
              coupledLayers: nextLayers
            });
            return acc;
          }, []);

      const clearedToMonitoring =
        isExpiredBeyond90m &&
        nextExtractedMasses.length === 0 &&
        prevIntel.systemRegime !== "CLEAR_MONITORING";

      nextRadarSystemIntel = {
        ...prevIntel,
        radarBacked: nextRadarBacked,
        ...(clearedToMonitoring
          ? {
              systemRegime: "CLEAR_MONITORING" as const,
              systemRegimeLabelTr: "Açık Sektör · Oluşum Taraması"
            }
          : {}),
        ...(isExpiredBeyond90m
          ? {
              decompositionSummaryTr:
                "Radar kütle takibi zaman aşımına uğradı; yeni radar taraması bekleniyor."
            }
          : {}),
        extractedMasses: nextExtractedMasses,
        initiationHotspots: nextInitiationHotspots
      };
    }
  }

  const reanchoredBundle: WeatherBundle = {
    ...bundle,
    ...(nextCryosphere !== undefined ? { cryosphere: nextCryosphere } : {}),
    fetchedAt: authenticFetchedAt,
    utcOffsetSeconds: localNowParts.offsetSeconds,
    freshness,
    hybrid: nextHybrid,
    current: nextCurrent,
    hourly: nextHourly,
    minutely15: nextMinutely15,
    daily: decayedDaily,
    subseasonal: nextSubseasonal,
    sounding: nextSounding,
    hourlySoundings: nextHourlySoundings,
    snowAndLightning: nextSnowAndLightning,
    nativeConvective:
      hourOffset > 0 && nextHourly[0]
        ? {
            cape: nextHourly[0].cape,
            cin: nextHourly[0].cin,
            liftedIndex: nextHourly[0].liftedIndex,
            freezingLevelM: nextHourly[0].freezingLevelM,
            lightningPotential: nextMinutely15?.[0]?.lightningPotential ?? null
          }
        : bundle.nativeConvective
  };
  if (nextBursaBrainWarnings !== undefined) {
    reanchoredBundle.bursaBrainWarnings = nextBursaBrainWarnings;
  } else {
    delete reanchoredBundle.bursaBrainWarnings;
  }
  if (nextRadarSystemIntel !== undefined) {
    reanchoredBundle.radarSystemIntel = nextRadarSystemIntel;
  } else {
    delete reanchoredBundle.radarSystemIntel;
  }
  return reanchoredBundle;
}

/**
 * Re-anchors an 8-model `MultiModelBundle` to `nowMs` and recomputes 72h / 168h / 360h summaries.
 */
export function reanchorMultiModelBundleToNow(
  models: MultiModelBundle,
  nowMs = Date.now(),
  override?: FreshnessOverrideInput
): MultiModelBundle {
  const authenticFetchedAt = models.freshness?.fetchedAt || models.fetchedAt;
  const parsedFetchMs = Date.parse(authenticFetchedAt);
  const effectiveFetchMs = Number.isFinite(parsedFetchMs) ? parsedFetchMs : nowMs;

  let fallbackOffsetSec =
    typeof models.utcOffsetSeconds === "number" &&
    Number.isFinite(models.utcOffsetSeconds)
      ? models.utcOffsetSeconds
      : 0;

  if (
    models.utcOffsetSeconds === undefined &&
    !models.timezone &&
    models.temp2m.length > 0
  ) {
    const firstAsUtcMs = Date.parse(`${models.temp2m[0].time}:00Z`);
    if (Number.isFinite(firstAsUtcMs)) {
      const estOffsetMs =
        Math.round((firstAsUtcMs - effectiveFetchMs) / (15 * 60 * 1000)) *
        (15 * 60 * 1000);
      fallbackOffsetSec = Math.round(estOffsetMs / 1000);
    }
  }

  const effectiveModelsTz =
    models.timezone === "UTC" && fallbackOffsetSec !== 0
      ? undefined
      : models.timezone;
  const tzResolver = createFastZonedTimeResolver(
    effectiveModelsTz,
    fallbackOffsetSec
  );
  const localNowParts = tzResolver.epochMsToLocalParts(nowMs);
  const localNowHourIso = localNowParts.isoHour;
  const localTodayYmd = localNowParts.ymd;

  const alignSeries = (series: ModelSeriesPoint[]): ModelSeriesPoint[] => {
    if (series.length === 0) return series;
    let idx = series.findIndex((p) => p.time >= localNowHourIso);
    if (idx < 0) idx = Math.max(0, series.length - 1);
    if (
      series[idx]?.time === localNowHourIso &&
      series[idx + 1]?.time === localNowHourIso
    ) {
      const firstFoldMs = tzResolver.localIsoToUtcDate(localNowHourIso).getTime();
      const secondFoldMs = tzResolver
        .localIsoToUtcDate(localNowHourIso, firstFoldMs)
        .getTime();
      if (nowMs >= secondFoldMs) idx += 1;
    }
    return series.slice(idx).map((pt) => {
      const targetYmd = pt.time.slice(0, 10);
      const relLabel = formatRelativeDayLabelTr(
        targetYmd < localTodayYmd ? localTodayYmd : targetYmd,
        localTodayYmd,
        "plusDay"
      );
      return {
        ...pt,
        dayLabel: relLabel
      };
    });
  };

  const temp2m = alignSeries(models.temp2m);
  const temp850 = alignSeries(models.temp850);
  const precip = alignSeries(models.precip);
  const wind10m = alignSeries(models.wind10m);

  const sumSlice = (arr: ModelSeriesPoint[], field: CoreModelKey) =>
    Number(arr.reduce((acc, p) => acc + (p[field] ?? 0), 0).toFixed(1));

  const minSlice = (arr: ModelSeriesPoint[], field: CoreModelKey) => {
    const vals = arr
      .map((p) => p[field])
      .filter(
        (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
      );
    return vals.length > 0 ? Math.min(...vals) : null;
  };

  let maxSpreadTemp2m = 0;
  for (const pt of temp2m) {
    const vals = CORE_MODEL_KEYS.map((k) => pt[k]).filter(
      (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
    );
    if (vals.length >= 2) {
      maxSpreadTemp2m = Math.max(
        maxSpreadTemp2m,
        Number((Math.max(...vals) - Math.min(...vals)).toFixed(1))
      );
    }
  }

  const precip72h = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, sumSlice(precip.slice(0, 72), k)])
  ) as Record<CoreModelKey, number>;

  const precip168h = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, sumSlice(precip.slice(0, 168), k)])
  ) as Record<CoreModelKey, number>;

  const precip360h = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [
      k,
      precip.slice(168).some((pt) => pt[k] !== null && pt[k] !== undefined)
        ? sumSlice(precip, k)
        : null
    ])
  ) as Record<CoreModelKey, number | null>;

  const min850hPa = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, minSlice(temp850, k)])
  ) as Record<CoreModelKey, number | null>;

  const resolvedMeta: FreshnessOverrideInput = override ?? {
    status: models.freshness?.status ?? "live",
    sourceTier: models.freshness?.sourceTier ?? "live",
    cachedAtMs: models.freshness?.cachedAtMs ?? effectiveFetchMs,
    staleReason: models.freshness?.staleReason,
    degradedStreams: models.freshness?.degradedStreams,
    modelsRespondedCount: models.freshness?.modelsRespondedCount
  };

  return {
    ...models,
    fetchedAt: authenticFetchedAt,
    utcOffsetSeconds:
      models.utcOffsetSeconds !== undefined || models.timezone !== undefined
        ? localNowParts.offsetSeconds
        : models.utcOffsetSeconds,
    freshness: buildFreshnessMeta(authenticFetchedAt, nowMs, resolvedMeta),
    temp2m,
    temp850,
    precip,
    wind10m,
    summary: {
      precip72h,
      precip168h,
      precip360h,
      maxSpreadTemp2m,
      min850hPa
    }
  };
}

/**
 * Formats an age in seconds or ISO timestamp into crisp Turkish telemetry text.
 */
export function formatFreshnessAgeTr(fetchedAtIso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(fetchedAtIso);
  if (!Number.isFinite(parsed)) return "Az önce";
  const sec = Math.max(0, Math.round((nowMs - parsed) / 1000));
  if (sec < 60) return "Az önce";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} dk önce`;
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  if (hours < 24) {
    return remMin > 0 ? `${hours} sa ${remMin} dk önce` : `${hours} saat önce`;
  }
  const days = Math.floor(hours / 60 >= 0 ? hours / 24 : 0);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} gün ${remHours} sa önce` : `${days} gün önce`;
}

export function formatClockTr(isoOrUtc: string, timezone?: string): string {
  const ms = Date.parse(isoOrUtc);
  if (!Number.isFinite(ms)) return "--:--";
  try {
    return new Intl.DateTimeFormat("tr-TR", {
      timeZone: timezone || undefined,
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

export function formatSourceTierTr(tier: FreshnessSourceTier): string {
  if (tier === "live") return "Canlı Model Havuzu";
  if (tier === "cloud-vault") return "Bulut Tahmin Kasası";
  if (tier === "memory-stale") return "Sunucu Önbelleği";
  if (tier === "disk-stale") return "Sunucu Disk Kasası";
  return "Tarayıcı Kasası";
}

export function describeFreshnessBannerTr(params: {
  freshness: DataFreshnessMeta | null | undefined;
  isOffline: boolean;
  timezone?: string;
  nowMs?: number;
}): {
  headline: string;
  detail: string;
} {
  const nowMs = params.nowMs ?? Date.now();
  const f = params.freshness;
  if (!f) {
    return {
      headline: params.isOffline
        ? "Çevrimdışı bağlantı · Kayıtlı tahmin korunuyor"
        : "Model servisine anlık erişilemiyor · Son tahmin korunuyor",
      detail: "Canlı akış yeniden sağlandığı an otomatik güncellenecek."
    };
  }

  const ageLabel = formatFreshnessAgeTr(f.fetchedAt, nowMs);
  const clockLabel = formatClockTr(f.fetchedAt, params.timezone);
  const tierLabel = formatSourceTierTr(f.sourceTier);

  if (f.status === "degraded") {
    const streamNote =
      f.degradedStreams && f.degradedStreams.length > 0
        ? ` (${f.degradedStreams.join(", ")})`
        : "";
    return {
      headline: `Kısmi model akışı${streamNote} · Kalibreli tahmin korunuyor`,
      detail: `Son tam model çekimi: ${ageLabel} (${clockLabel}) · Tam havuz geldiğinde otomatik güncellenir.`
    };
  }

  return {
    headline: params.isOffline
      ? "İnternet bağlantısı yok · Son doğrulanmış tahmin gösteriliyor"
      : "Modellere anlık erişilemiyor · Son doğrulanmış tahmin gösteriliyor",
    detail: `Son kayıt: ${ageLabel} (${clockLabel} · ${tierLabel}) · Güncel veri geldiği an otomatik yenilenir.`
  };
}
