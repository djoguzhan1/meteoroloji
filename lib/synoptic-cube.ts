/**
 * ATMOS v5.0 — Faz B: Decoupled Raw Synoptic Cube (RAM + Upstash Redis MGET/Pipeline)
 * File: lib/synoptic-cube.ts
 *
 * Decouples the 8 heavy Open-Meteo synoptic streams (`forecast`, `hybrid`, `ensemble`,
 * `subseasonal`, `lagged`, `aqi`, plus Bursa-only `marmara-sst` & `bursa-stencil`) at their
 * true meteorological publication cadences while keeping 0-quota live MGM, METAR, and
 * Doppler Radar executing fresh on every 5-minute physical solver pass:
 *  - Strictly province-, district-, curated-ID-, coordinate-, and elevation-isolated keys
 *  - Physical separation of Bursa domain (`bursa-tr16` for `marmara-sst` / `bursa-stencil`)
 *    so none of the other 80 provinces or `GLOBAL` ever touch Bursa synoptic keys
 *  - Lossless nested `Map` serialization for `LaggedModelSeries.utcTimeIndex`,
 *    `bursaStencilMap`, and `MarmaraSstBundle.hourlySstByUtc`
 *  - Zero-compromise validation shield (`hybrid` with `< 4` models or empty `hourly.time`
 *    is NEVER staged to RAM or Upstash)
 */

import {
  cloudKvMgetJson,
  cloudKvSetManyJson,
  isCloudKvEnabled
} from "./cloud-kv";
import type { RawSubseasonalDailyPayload } from "./extended-horizon";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "./model-registry";
import { cloneIsolatedValue } from "./provinces/isolation/namespaced-cache";
import type { ProvinceCode } from "./provinces/types";
import type { LaggedModelSeries } from "./run-consistency";
import {
  canonicalizeProvinceCenterIdAlias,
  isCanonicalProvinceCenterId
} from "./snapshot-store";
import type {
  BursaStencilHourSlice,
  MarmaraSstBundle
} from "./vertical-physics";
import type { CoreModelKey } from "./weather-types";

export type SynopticStreamKind =
  | "forecast"
  | "hybrid"
  | "ensemble"
  | "subseasonal"
  | "lagged"
  | "aqi"
  | "marmara-sst"
  | "bursa-stencil";

export interface SynopticStreamEnvelope<T> {
  version: 5;
  stream: SynopticStreamKind;
  savedAtMs: number;
  payload: T;
  fromCloud?: boolean;
}

export interface SynopticStreamPolicy {
  readonly freshMs: number;
  readonly staleMs: number;
  readonly bursaOnly: boolean;
}

export const SYNOPTIC_STREAM_POLICY: Readonly<
  Record<SynopticStreamKind, SynopticStreamPolicy>
> = Object.freeze({
  forecast: {
    freshMs: 3 * 3600_000,
    staleMs: 12 * 3600_000,
    bursaOnly: false
  },
  hybrid: {
    freshMs: 4 * 3600_000,
    staleMs: 12 * 3600_000,
    bursaOnly: false
  },
  ensemble: {
    freshMs: 6 * 3600_000,
    staleMs: 24 * 3600_000,
    bursaOnly: false
  },
  subseasonal: {
    freshMs: 24 * 3600_000,
    staleMs: 48 * 3600_000,
    bursaOnly: false
  },
  lagged: {
    freshMs: 6 * 3600_000,
    staleMs: 24 * 3600_000,
    bursaOnly: false
  },
  aqi: {
    freshMs: 2 * 3600_000,
    staleMs: 12 * 3600_000,
    bursaOnly: false
  },
  "marmara-sst": {
    freshMs: 6 * 3600_000,
    staleMs: 24 * 3600_000,
    bursaOnly: true
  },
  "bursa-stencil": {
    freshMs: 3 * 3600_000,
    staleMs: 12 * 3600_000,
    bursaOnly: true
  }
});

const STANDARD_SYNOPTIC_STREAMS: ReadonlyArray<SynopticStreamKind> = [
  "forecast",
  "hybrid",
  "ensemble",
  "subseasonal",
  "lagged",
  "aqi"
];

const BURSA_DOMAIN_SYNOPTIC_STREAMS: ReadonlyArray<SynopticStreamKind> = [
  ...STANDARD_SYNOPTIC_STREAMS,
  "marmara-sst",
  "bursa-stencil"
];

export const MAX_SYNOPTIC_RAM_ENTRIES = 256;

const synopticRamCache = new Map<string, SynopticStreamEnvelope<unknown>>();
const pendingCloudSynopticWrites = new Map<
  string,
  { value: SynopticStreamEnvelope<unknown>; ttlSeconds: number }
>();

let synopticCubeForceEnabledForTests: boolean | null = null;

export function setSynopticCubeEnabledForTests(enabled: boolean | null): void {
  synopticCubeForceEnabledForTests = enabled;
}

export function isSynopticCubeEnabled(): boolean {
  if (synopticCubeForceEnabledForTests !== null) {
    return synopticCubeForceEnabledForTests;
  }
  if (typeof process !== "undefined" && process.env) {
    if (process.env.ATMOS_DISABLE_SYNOPTIC_CUBE === "1") return false;
    if (process.env.ATMOS_ENABLE_SYNOPTIC_CUBE === "1") return true;
  }
  return isCloudKvEnabled();
}

export interface SynopticLocationIdentity {
  provinceCode: ProvinceCode;
  id?: string | null;
  district?: string | null;
  lat: number;
  lon: number;
  elevationM?: number | null;
  isCanonicalBursaCenter?: boolean;
  isBursaDomain?: boolean;
}

function normalizeSynopticToken(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/İ/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/â/g, "a")
    .replace(/î/g, "i")
    .replace(/û/g, "u")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || cleaned === "_" || cleaned === "coord") {
    return null;
  }
  return cleaned;
}

function isResolvedCanonicalBursa(params: SynopticLocationIdentity): boolean {
  if (params.provinceCode !== "TR-16") return false;
  if (params.isCanonicalBursaCenter === true) return true;
  if (params.isCanonicalBursaCenter === false) return false;

  const canonId = canonicalizeProvinceCenterIdAlias(
    params.id,
    params.provinceCode,
    params.district
  );
  const normDist = normalizeSynopticToken(params.district);
  if (canonId !== "bursa-tr") return false;
  if (normDist && normDist !== "merkez") return false;
  const nearWmo17116 =
    Math.abs(params.lat - 40.2308) <= 0.008 &&
    Math.abs(params.lon - 29.0133) <= 0.008;
  const elevMatches100 =
    params.elevationM === undefined ||
    params.elevationM === null ||
    Math.round(params.elevationM) === 100;
  return nearWmo17116 && elevMatches100;
}

export function buildSynopticLocationToken(
  params: SynopticLocationIdentity
): string {
  if (isResolvedCanonicalBursa(params)) {
    return "bursa-tr16";
  }

  const canonId = canonicalizeProvinceCenterIdAlias(
    params.id,
    params.provinceCode,
    params.district
  );
  const normDist = normalizeSynopticToken(params.district);
  const effectiveDist =
    isCanonicalProvinceCenterId(canonId, params.provinceCode) &&
    normDist === "merkez"
      ? "_"
      : (normDist ?? "_");
  const idTok = normalizeSynopticToken(canonId ?? params.id) ?? "coord";
  const coordTok = `${params.lat.toFixed(4)},${params.lon.toFixed(4)}`;
  const elevTok =
    typeof params.elevationM === "number" && Number.isFinite(params.elevationM)
      ? String(Math.round(params.elevationM))
      : "auto";

  return `${params.provinceCode}:id=${idTok}|d=${effectiveDist}|c=${coordTok}|z=${elevTok}`;
}

export function buildSynopticStreamKey(
  stream: SynopticStreamKind,
  params: SynopticLocationIdentity
): string | null {
  if (stream === "marmara-sst" || stream === "bursa-stencil") {
    const inBursa =
      params.provinceCode === "TR-16" && params.isBursaDomain !== false;
    if (!inBursa) return null;
    return `atmos:v5:syn:${stream}:bursa-tr16`;
  }
  const locToken = buildSynopticLocationToken(params);
  return `atmos:v5:syn:${stream}:${locToken}`;
}

// ============================================================================
// NESTED MAP SERIALIZATION SHIELDS
// ============================================================================

export interface SerializedLaggedModelSeries {
  modelKey: CoreModelKey | string;
  family: string;
  utcTimeIndex?: Array<[string, number]>;
  run0TempC: Array<number | null>;
  runMinus1TempC?: Array<number | null>;
  runMinus2TempC?: Array<number | null>;
  runMinus3TempC?: Array<number | null>;
  run0PrecipMm?: Array<number | null>;
  runMinus1PrecipMm?: Array<number | null>;
  runMinus2PrecipMm?: Array<number | null>;
  initCycleUtcHour?: number;
}

export type SerializedLaggedRunsMap = Array<
  [CoreModelKey, SerializedLaggedModelSeries]
>;

export function serializeLaggedRunsMap(
  map: ReadonlyMap<CoreModelKey, LaggedModelSeries>
): SerializedLaggedRunsMap {
  const out: SerializedLaggedRunsMap = [];
  for (const [coreKey, series] of map.entries()) {
    const utcEntries =
      series.utcTimeIndex instanceof Map
        ? Array.from(series.utcTimeIndex.entries())
        : undefined;
    out.push([
      coreKey,
      {
        modelKey: series.modelKey,
        family: series.family,
        ...(utcEntries ? { utcTimeIndex: utcEntries } : {}),
        run0TempC: [...series.run0TempC],
        ...(series.runMinus1TempC
          ? { runMinus1TempC: [...series.runMinus1TempC] }
          : {}),
        ...(series.runMinus2TempC
          ? { runMinus2TempC: [...series.runMinus2TempC] }
          : {}),
        ...(series.runMinus3TempC
          ? { runMinus3TempC: [...series.runMinus3TempC] }
          : {}),
        ...(series.run0PrecipMm
          ? { run0PrecipMm: [...series.run0PrecipMm] }
          : {}),
        ...(series.runMinus1PrecipMm
          ? { runMinus1PrecipMm: [...series.runMinus1PrecipMm] }
          : {}),
        ...(series.runMinus2PrecipMm
          ? { runMinus2PrecipMm: [...series.runMinus2PrecipMm] }
          : {}),
        ...(series.initCycleUtcHour !== undefined
          ? { initCycleUtcHour: series.initCycleUtcHour }
          : {})
      }
    ]);
  }
  return out;
}

export function deserializeLaggedRunsMap(
  raw: unknown
): Map<CoreModelKey, LaggedModelSeries> {
  const result = new Map<CoreModelKey, LaggedModelSeries>();
  if (raw instanceof Map) {
    for (const [k, v] of raw.entries()) {
      const series = v as LaggedModelSeries;
      result.set(k as CoreModelKey, {
        ...series,
        utcTimeIndex:
          series.utcTimeIndex instanceof Map
            ? new Map(series.utcTimeIndex)
            : undefined,
        run0TempC: Array.isArray(series.run0TempC) ? [...series.run0TempC] : []
      });
    }
    return result;
  }

  if (!Array.isArray(raw)) return result;

  for (let i = 0; i < raw.length; i++) {
    const pair = raw[i];
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const coreKey = pair[0] as CoreModelKey;
    const item = pair[1] as SerializedLaggedModelSeries | null;
    if (!coreKey || !item || !Array.isArray(item.run0TempC)) continue;

    let restoredUtcMap: Map<string, number> | undefined;
    if (Array.isArray(item.utcTimeIndex)) {
      restoredUtcMap = new Map<string, number>();
      for (let j = 0; j < item.utcTimeIndex.length; j++) {
        const entry = item.utcTimeIndex[j];
        if (
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          typeof entry[1] === "number" &&
          Number.isFinite(entry[1])
        ) {
          restoredUtcMap.set(entry[0], entry[1]);
        }
      }
    }

    result.set(coreKey, {
      modelKey: item.modelKey ?? coreKey,
      family: String(item.family ?? ""),
      ...(restoredUtcMap ? { utcTimeIndex: restoredUtcMap } : {}),
      run0TempC: [...item.run0TempC],
      ...(Array.isArray(item.runMinus1TempC)
        ? { runMinus1TempC: [...item.runMinus1TempC] }
        : {}),
      ...(Array.isArray(item.runMinus2TempC)
        ? { runMinus2TempC: [...item.runMinus2TempC] }
        : {}),
      ...(Array.isArray(item.runMinus3TempC)
        ? { runMinus3TempC: [...item.runMinus3TempC] }
        : {}),
      ...(Array.isArray(item.run0PrecipMm)
        ? { run0PrecipMm: [...item.run0PrecipMm] }
        : {}),
      ...(Array.isArray(item.runMinus1PrecipMm)
        ? { runMinus1PrecipMm: [...item.runMinus1PrecipMm] }
        : {}),
      ...(Array.isArray(item.runMinus2PrecipMm)
        ? { runMinus2PrecipMm: [...item.runMinus2PrecipMm] }
        : {}),
      ...(typeof item.initCycleUtcHour === "number"
        ? { initCycleUtcHour: item.initCycleUtcHour }
        : {})
    });
  }
  return result;
}

export type SerializedBursaStencilMap = Array<[string, BursaStencilHourSlice]>;

export function serializeBursaStencilMap(
  map: ReadonlyMap<string, BursaStencilHourSlice>
): SerializedBursaStencilMap {
  const out: SerializedBursaStencilMap = [];
  for (const [utcKey, slice] of map.entries()) {
    out.push([
      utcKey,
      {
        windwardSouthRh850Pct: slice.windwardSouthRh850Pct,
        marineUpwindPrecipMmHr: slice.marineUpwindPrecipMmHr,
        uludagSlopePrecipMmHr: slice.uludagSlopePrecipMmHr,
        spatialNeighborhoodMm: Array.isArray(slice.spatialNeighborhoodMm)
          ? [...slice.spatialNeighborhoodMm]
          : [],
        mudanyaTemp2mC: slice.mudanyaTemp2mC,
        orhaneliTemp2mC: slice.orhaneliTemp2mC
      }
    ]);
  }
  return out;
}

export function deserializeBursaStencilMap(
  raw: unknown
): Map<string, BursaStencilHourSlice> {
  const out = new Map<string, BursaStencilHourSlice>();
  if (raw instanceof Map) {
    for (const [k, v] of raw.entries()) {
      out.set(String(k), cloneIsolatedValue(v as BursaStencilHourSlice));
    }
    return out;
  }
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < raw.length; i++) {
    const pair = raw[i];
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const k = pair[0];
    const v = pair[1] as BursaStencilHourSlice | null;
    if (typeof k !== "string" || !v || typeof v !== "object") continue;
    out.set(k, {
      windwardSouthRh850Pct:
        typeof v.windwardSouthRh850Pct === "number" &&
        Number.isFinite(v.windwardSouthRh850Pct)
          ? v.windwardSouthRh850Pct
          : null,
      marineUpwindPrecipMmHr: Number(v.marineUpwindPrecipMmHr ?? 0),
      uludagSlopePrecipMmHr: Number(v.uludagSlopePrecipMmHr ?? 0),
      spatialNeighborhoodMm: Array.isArray(v.spatialNeighborhoodMm)
        ? [...v.spatialNeighborhoodMm]
        : [],
      mudanyaTemp2mC:
        typeof v.mudanyaTemp2mC === "number" && Number.isFinite(v.mudanyaTemp2mC)
          ? v.mudanyaTemp2mC
          : null,
      orhaneliTemp2mC:
        typeof v.orhaneliTemp2mC === "number" &&
        Number.isFinite(v.orhaneliTemp2mC)
          ? v.orhaneliTemp2mC
          : null
    });
  }
  return out;
}

export interface SerializedMarmaraSstBundle {
  currentSstC: number;
  hourlySstEntries: Array<[string, number]>;
}

export function serializeMarmaraSstBundle(
  bundle: MarmaraSstBundle
): SerializedMarmaraSstBundle {
  return {
    currentSstC: bundle.currentSstC,
    hourlySstEntries:
      bundle.hourlySstByUtc instanceof Map
        ? Array.from(bundle.hourlySstByUtc.entries())
        : []
  };
}

export function deserializeMarmaraSstBundle(
  raw: unknown
): MarmaraSstBundle | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<
    MarmaraSstBundle & SerializedMarmaraSstBundle
  >;
  if (
    typeof candidate.currentSstC !== "number" ||
    !Number.isFinite(candidate.currentSstC)
  ) {
    return null;
  }
  if (candidate.hourlySstByUtc instanceof Map) {
    return {
      currentSstC: candidate.currentSstC,
      hourlySstByUtc: new Map(candidate.hourlySstByUtc)
    };
  }
  const hourlyMap = new Map<string, number>();
  if (Array.isArray(candidate.hourlySstEntries)) {
    for (let i = 0; i < candidate.hourlySstEntries.length; i++) {
      const pair = candidate.hourlySstEntries[i];
      if (
        Array.isArray(pair) &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "number" &&
        Number.isFinite(pair[1])
      ) {
        hourlyMap.set(pair[0], pair[1]);
      }
    }
  }
  return {
    currentSstC: candidate.currentSstC,
    hourlySstByUtc: hourlyMap
  };
}

// ============================================================================
// PAYLOAD VALIDATION & ENVELOPE CODEC
// ============================================================================

function hasAtLeastOneFinite(arr: unknown): boolean {
  if (!Array.isArray(arr) || arr.length === 0) return false;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (typeof v === "number" && Number.isFinite(v)) return true;
  }
  return false;
}

export function countValidHybridModelsInRawJson(rawHybrid: unknown): number {
  if (!rawHybrid || typeof rawHybrid !== "object") return 0;
  const hourly = (rawHybrid as { hourly?: Record<string, unknown> }).hourly;
  if (!hourly || typeof hourly !== "object") return 0;
  const times = hourly.time;
  if (!Array.isArray(times) || times.length === 0) return 0;

  let count = 0;
  for (let i = 0; i < CORE_MODEL_KEYS.length; i++) {
    const key = CORE_MODEL_KEYS[i];
    const apiModel = CORE_MODEL_META[key].apiModel;
    const primaryArr = hourly[`temperature_2m_${apiModel}`];
    const fallbackArr =
      key === "ecmwfIfs"
        ? hourly.temperature_2m_ecmwf_ifs025
        : key === "icon"
          ? hourly.temperature_2m_icon_global
          : undefined;
    if (hasAtLeastOneFinite(primaryArr) || hasAtLeastOneFinite(fallbackArr)) {
      count += 1;
    }
  }
  return count;
}

export function isValidSynopticPayload(
  stream: SynopticStreamKind,
  payload: unknown
): boolean {
  if (payload === null || payload === undefined) return false;

  switch (stream) {
    case "forecast": {
      if (typeof payload !== "object") return false;
      const obj = payload as {
        hourly?: { time?: unknown; temperature_2m?: unknown };
        daily?: { time?: unknown };
      };
      return (
        Array.isArray(obj.hourly?.time) &&
        obj.hourly.time.length > 0 &&
        hasAtLeastOneFinite(obj.hourly?.temperature_2m) &&
        Array.isArray(obj.daily?.time) &&
        obj.daily.time.length > 0
      );
    }
    case "hybrid": {
      return countValidHybridModelsInRawJson(payload) >= 4;
    }
    case "ensemble": {
      if (typeof payload !== "object") return false;
      const hourly = (payload as { hourly?: Record<string, unknown> }).hourly;
      if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
        return false;
      }
      let tempMemberCols = 0;
      for (const [colKey, colVal] of Object.entries(hourly)) {
        if (colKey.startsWith("temperature_2m_") && hasAtLeastOneFinite(colVal)) {
          tempMemberCols += 1;
          if (tempMemberCols >= 4) return true;
        }
      }
      return false;
    }
    case "subseasonal": {
      if (typeof payload !== "object") return false;
      const sub = payload as Partial<RawSubseasonalDailyPayload>;
      return (
        Array.isArray(sub.dates) &&
        sub.dates.length >= 18 &&
        Array.isArray(sub.maxCols) &&
        sub.maxCols.length >= 8 &&
        Array.isArray(sub.minCols) &&
        sub.minCols.length >= 8
      );
    }
    case "lagged": {
      if (payload instanceof Map) {
        return payload.size > 0;
      }
      return Array.isArray(payload) && payload.length > 0;
    }
    case "aqi": {
      if (typeof payload !== "object") return false;
      const cur = (payload as { current?: Record<string, unknown> }).current;
      if (!cur || typeof cur !== "object") return false;
      return Object.values(cur).some(
        (v) => typeof v === "number" && Number.isFinite(v)
      );
    }
    case "marmara-sst": {
      const parsed = deserializeMarmaraSstBundle(payload);
      return parsed !== null;
    }
    case "bursa-stencil": {
      if (payload instanceof Map) {
        return payload.size > 0;
      }
      return Array.isArray(payload) && payload.length > 0;
    }
  }
}

function encodeStreamPayloadForStorage(
  stream: SynopticStreamKind,
  payload: unknown
): unknown {
  switch (stream) {
    case "lagged":
      return payload instanceof Map
        ? serializeLaggedRunsMap(
            payload as ReadonlyMap<CoreModelKey, LaggedModelSeries>
          )
        : cloneIsolatedValue(payload);
    case "bursa-stencil":
      return payload instanceof Map
        ? serializeBursaStencilMap(
            payload as ReadonlyMap<string, BursaStencilHourSlice>
          )
        : cloneIsolatedValue(payload);
    case "marmara-sst":
      return serializeMarmaraSstBundle(payload as MarmaraSstBundle);
    default:
      return cloneIsolatedValue(payload);
  }
}

function decodeStreamPayloadFromStorage(
  stream: SynopticStreamKind,
  storedPayload: unknown
): unknown {
  switch (stream) {
    case "lagged": {
      const map = deserializeLaggedRunsMap(storedPayload);
      return map.size > 0 ? map : null;
    }
    case "bursa-stencil": {
      const map = deserializeBursaStencilMap(storedPayload);
      return map.size > 0 ? map : null;
    }
    case "marmara-sst": {
      return deserializeMarmaraSstBundle(storedPayload);
    }
    default: {
      if (!isValidSynopticPayload(stream, storedPayload)) return null;
      return cloneIsolatedValue(storedPayload);
    }
  }
}

// ============================================================================
// BOUNDED RAM CACHE + QUEUED CLOUD WRITES + SINGLE-MGET LOCATION CUBE READER
// ============================================================================

function putSynopticRamEnvelope(
  key: string,
  envelope: SynopticStreamEnvelope<unknown>
): void {
  if (synopticRamCache.has(key)) {
    synopticRamCache.delete(key);
  } else {
    while (synopticRamCache.size >= MAX_SYNOPTIC_RAM_ENTRIES) {
      const oldestKey = synopticRamCache.keys().next().value;
      if (oldestKey === undefined) break;
      synopticRamCache.delete(oldestKey);
    }
  }
  synopticRamCache.set(key, envelope);
}

function getSynopticRamEnvelope(
  key: string
): SynopticStreamEnvelope<unknown> | null {
  const hit = synopticRamCache.get(key);
  if (!hit) return null;
  // Touch LRU order
  synopticRamCache.delete(key);
  synopticRamCache.set(key, hit);
  return hit;
}

export interface SynopticStreamSlot<T> {
  fresh: T | null;
  stale: T | null;
  savedAtMs: number | null;
  fromCloud: boolean;
}

function emptySlot<T>(): SynopticStreamSlot<T> {
  return { fresh: null, stale: null, savedAtMs: null, fromCloud: false };
}

export interface SynopticCubeSnapshot {
  forecast: SynopticStreamSlot<Record<string, any>>;
  hybrid: SynopticStreamSlot<Record<string, any>>;
  ensemble: SynopticStreamSlot<Record<string, any>>;
  subseasonal: SynopticStreamSlot<RawSubseasonalDailyPayload>;
  lagged: SynopticStreamSlot<Map<CoreModelKey, LaggedModelSeries>>;
  aqi: SynopticStreamSlot<Record<string, any>>;
  marmaraSst: SynopticStreamSlot<MarmaraSstBundle>;
  bursaStencil: SynopticStreamSlot<Map<string, BursaStencilHourSlice>>;
}

function createEmptyCubeSnapshot(): SynopticCubeSnapshot {
  return {
    forecast: emptySlot(),
    hybrid: emptySlot(),
    ensemble: emptySlot(),
    subseasonal: emptySlot(),
    lagged: emptySlot(),
    aqi: emptySlot(),
    marmaraSst: emptySlot(),
    bursaStencil: emptySlot()
  };
}

export async function readSynopticCubeForLocation(
  params: SynopticLocationIdentity,
  nowMs = Date.now(),
  requestedStreams?: ReadonlyArray<SynopticStreamKind>
): Promise<SynopticCubeSnapshot> {
  const snapshot = createEmptyCubeSnapshot();
  if (!isSynopticCubeEnabled()) {
    return snapshot;
  }

  const inBursaDomain =
    params.provinceCode === "TR-16" && params.isBursaDomain !== false;
  const baseStreams = inBursaDomain
    ? BURSA_DOMAIN_SYNOPTIC_STREAMS
    : STANDARD_SYNOPTIC_STREAMS;
  const activeStreams =
    Array.isArray(requestedStreams) && requestedStreams.length > 0
      ? baseStreams.filter((s) => requestedStreams.includes(s))
      : baseStreams;

  const streamKeys: Array<{ stream: SynopticStreamKind; key: string }> = [];
  for (let i = 0; i < activeStreams.length; i++) {
    const stream = activeStreams[i];
    const key = buildSynopticStreamKey(stream, params);
    if (key) {
      streamKeys.push({ stream, key });
    }
  }

  const resolvedEnvelopes = new Map<
    SynopticStreamKind,
    SynopticStreamEnvelope<unknown>
  >();
  const cloudFetchTargets: Array<{ stream: SynopticStreamKind; key: string }> =
    [];

  for (let i = 0; i < streamKeys.length; i++) {
    const { stream, key } = streamKeys[i];
    const policy = SYNOPTIC_STREAM_POLICY[stream];
    const ramHit = getSynopticRamEnvelope(key);
    if (
      ramHit &&
      ramHit.version === 5 &&
      ramHit.stream === stream &&
      typeof ramHit.savedAtMs === "number" &&
      Number.isFinite(ramHit.savedAtMs)
    ) {
      if (nowMs - ramHit.savedAtMs <= policy.staleMs) {
        resolvedEnvelopes.set(stream, ramHit);
      }
      if (nowMs - ramHit.savedAtMs <= policy.freshMs) {
        continue;
      }
    }
    cloudFetchTargets.push({ stream, key });
  }

  if (cloudFetchTargets.length > 0 && isCloudKvEnabled()) {
    const cloudEnvelopes = await cloudKvMgetJson<
      SynopticStreamEnvelope<unknown>
    >(cloudFetchTargets.map((t) => t.key));

    for (let i = 0; i < cloudFetchTargets.length; i++) {
      const { stream, key } = cloudFetchTargets[i];
      const policy = SYNOPTIC_STREAM_POLICY[stream];
      const remoteEnv = cloudEnvelopes[i];
      if (
        !remoteEnv ||
        remoteEnv.version !== 5 ||
        remoteEnv.stream !== stream ||
        typeof remoteEnv.savedAtMs !== "number" ||
        !Number.isFinite(remoteEnv.savedAtMs)
      ) {
        continue;
      }
      if (nowMs - remoteEnv.savedAtMs > policy.staleMs) {
        continue;
      }

      const existing = resolvedEnvelopes.get(stream);
      if (!existing || remoteEnv.savedAtMs >= existing.savedAtMs) {
        const taggedRemote: SynopticStreamEnvelope<unknown> = {
          ...remoteEnv,
          fromCloud: true
        };
        resolvedEnvelopes.set(stream, taggedRemote);
        putSynopticRamEnvelope(key, taggedRemote);
      }
    }
  }

  const assignSlot = <T>(
    stream: SynopticStreamKind
  ): SynopticStreamSlot<T> => {
    const env = resolvedEnvelopes.get(stream);
    if (!env) return emptySlot<T>();
    const policy = SYNOPTIC_STREAM_POLICY[stream];
    const ageMs = Math.max(0, nowMs - env.savedAtMs);
    if (ageMs > policy.staleMs) return emptySlot<T>();

    const decoded = decodeStreamPayloadFromStorage(stream, env.payload) as T | null;
    if (decoded === null || decoded === undefined) {
      return emptySlot<T>();
    }
    return {
      fresh: ageMs <= policy.freshMs ? decoded : null,
      stale: decoded,
      savedAtMs: env.savedAtMs,
      fromCloud: Boolean(env.fromCloud)
    };
  };

  snapshot.forecast = assignSlot("forecast");
  snapshot.hybrid = assignSlot("hybrid");
  snapshot.ensemble = assignSlot("ensemble");
  snapshot.subseasonal = assignSlot("subseasonal");
  snapshot.lagged = assignSlot("lagged");
  snapshot.aqi = assignSlot("aqi");
  if (inBursaDomain) {
    snapshot.marmaraSst = assignSlot("marmara-sst");
    snapshot.bursaStencil = assignSlot("bursa-stencil");
  }

  return snapshot;
}

export function stageSynopticStreamWrite(
  keyOrLocation: string | SynopticLocationIdentity,
  stream: SynopticStreamKind,
  payload: unknown,
  savedAtMs = Date.now()
): boolean {
  if (!isSynopticCubeEnabled()) return false;
  if (!isValidSynopticPayload(stream, payload)) return false;

  const key =
    typeof keyOrLocation === "string"
      ? keyOrLocation.trim()
      : buildSynopticStreamKey(stream, keyOrLocation);
  if (!key) return false;

  const policy = SYNOPTIC_STREAM_POLICY[stream];
  const encodedPayload = encodeStreamPayloadForStorage(stream, payload);
  const cloudEnvelope: SynopticStreamEnvelope<unknown> = {
    version: 5,
    stream,
    savedAtMs,
    payload: encodedPayload
  };
  const ramEnvelope: SynopticStreamEnvelope<unknown> = {
    ...cloudEnvelope,
    fromCloud: false
  };

  const existingRam = synopticRamCache.get(key);
  if (!existingRam || savedAtMs >= existingRam.savedAtMs) {
    putSynopticRamEnvelope(key, ramEnvelope);
  }

  if (isCloudKvEnabled()) {
    const ttlSeconds = Math.max(60, Math.round(policy.staleMs / 1000));
    pendingCloudSynopticWrites.set(key, {
      value: cloudEnvelope,
      ttlSeconds
    });
  }
  return true;
}

export async function flushPendingSynopticWritesToCloud(): Promise<number> {
  if (pendingCloudSynopticWrites.size === 0) return 0;
  if (!isCloudKvEnabled()) {
    pendingCloudSynopticWrites.clear();
    return 0;
  }

  const batch: Array<{
    key: string;
    value: SynopticStreamEnvelope<unknown>;
    ttlSeconds: number;
  }> = [];
  for (const [key, item] of pendingCloudSynopticWrites.entries()) {
    batch.push({
      key,
      value: item.value,
      ttlSeconds: item.ttlSeconds
    });
  }
  pendingCloudSynopticWrites.clear();

  const written = await cloudKvSetManyJson(batch);
  if (written === 0 && isCloudKvEnabled()) {
    for (let i = 0; i < batch.length; i++) {
      if (pendingCloudSynopticWrites.size >= MAX_SYNOPTIC_RAM_ENTRIES) break;
      const item = batch[i];
      if (!pendingCloudSynopticWrites.has(item.key)) {
        pendingCloudSynopticWrites.set(item.key, {
          value: item.value,
          ttlSeconds: item.ttlSeconds
        });
      }
    }
  }
  return written;
}

export function evictSynopticCubeRamForTests(): void {
  synopticRamCache.clear();
  pendingCloudSynopticWrites.clear();
}

export function resetSynopticCubeForTests(): void {
  synopticRamCache.clear();
  pendingCloudSynopticWrites.clear();
  synopticCubeForceEnabledForTests = null;
}
