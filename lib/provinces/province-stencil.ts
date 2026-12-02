/**
 * ATMOS v5 — Faz E: 80-İl 9-Noktalı Mekânsal Stencil (`stencil9Points`) Motoru &
 * Sınırlı Orografik / DEK / Fön Fizik İyileştirmesi (`lib/provinces/province-stencil.ts`)
 *
 * NOTE: Server-only runtime module. Must NEVER be imported by `components/**` or `context/**` (`RED-05`).
 * Bursa (`TR-16`) is 100% isolated to its SHA-256 frozen `bursa-stencil` path and never enters here.
 */

import { ATMOS_HTTP_USER_AGENT } from "../bursa-mesh";
import {
  clearOpenMeteoHostCircuit,
  getOpenMeteoCircuitRemainingMs,
  logOpenMeteoUpstreamFailure,
  OPEN_METEO_429_COOLDOWN_MS,
  parseOpenMeteoRetryAfterMs,
  rewriteOpenMeteoUrlForApiKey,
  tripOpenMeteoHostCircuit
} from "../open-meteo-client";
import type { ProvinceEngineSpec } from "./engine/province-vertical-profile";
import { cloneIsolatedValue } from "./isolation/namespaced-cache";
import {
  isTrProvinceCode,
  type ProvinceCode,
  type TrProvinceCode
} from "./types";

/**
 * Ücretsiz katman varsayılanı (`TOP7`): `TOP16_PROVINCE_CODES` içindeki en yüksek
 * DEK, orografik duvar ve fön hassasiyetine sahip 7 il (`7 × 9 × 4 = +252 birim/gün`).
 */
export const TOP7_OROGRAPHIC_STENCIL_PROVINCES: readonly TrProvinceCode[] =
  Object.freeze([
    "TR-34", // İstanbul (Karadeniz DEK + Boğaz + Aydos/Çatalca)
    "TR-07", // Antalya (Beydağları/Toros fön + deniz konveksiyonu)
    "TR-61", // Trabzon (Doğu Karadeniz dik orografik duvar)
    "TR-25", // Erzurum (Palandöken / Karasu yüksek plato havzası)
    "TR-55", // Samsun (Orta Karadeniz DEK + Canik sırtı)
    "TR-35", // İzmir (Ege denizel giriş + Yamanlar/Nif graben)
    "TR-01" // Adana (Toros Gülek fön + Çukurova denizel giriş)
  ]);

const TOP7_PROVINCE_SET: ReadonlySet<string> = new Set<string>(
  TOP7_OROGRAPHIC_STENCIL_PROVINCES
);

export type ProvinceStencilMode = "OFF" | "TOP7" | "ALL_80";

export interface ProvinceStencilHourSlice {
  windwardFoehnRh850Pct: number | null;
  marineUpwindPrecipMmHr: number;
  orographicWallPrecipMmHr: number;
  leeShadowPrecipMmHr: number;
  spatialNeighborhoodMm: number[];
  targetTemp2mC: number | null;
  upwindTemp2mC: number | null;
}

export interface ProvinceStencilQueryCoords {
  provinceCode: TrProvinceCode;
  latitudeCsv: string;
  longitudeCsv: string;
  elevationCsv: string;
  targetIndex: number;
  foehnWindwardIndices: number[];
  marineUpwindIndices: number[];
  orographicWallIndices: number[];
  leeShadowIndices: number[];
  corridorIndices: number[];
}

export type ProvinceStencilSignal =
  | "NONE"
  | "DRY_FOEHN_CONFIRMED"
  | "WET_LEE_FOEHN_DAMPENED"
  | "UPWIND_BAND_INFLOW";

export interface ProvinceStencilRefinementInput {
  slice: ProvinceStencilHourSlice | null;
  isGenuineLeeFoehn: boolean;
  foehnTempDeltaC: number;
  barrierPrecipMultiplier: number;
  isCoastal: boolean;
}

export interface ProvinceStencilRefinementResult {
  adjustedFoehnTempDeltaC: number;
  adjustedPrecipMultiplier: number;
  stencilApplied: boolean;
  activeSignal: ProvinceStencilSignal;
}

const PROVINCE_STENCIL_RAM_TTL_MS = 10 * 60_000;
const MAX_PROVINCE_STENCIL_RAM_ENTRIES = 96;

interface CachedProvinceStencilEntry {
  expiresAtMs: number;
  slices: Map<string, ProvinceStencilHourSlice>;
}

const provinceStencilRamCache = new Map<string, CachedProvinceStencilEntry>();

export function resetProvinceStencilCacheForTests(): void {
  provinceStencilRamCache.clear();
}

export function resolveProvinceStencilMode(): ProvinceStencilMode {
  const rawMode =
    typeof process !== "undefined" && process.env?.ATMOS_PROVINCE_STENCIL_MODE
      ? process.env.ATMOS_PROVINCE_STENCIL_MODE.trim().toUpperCase()
      : "";

  if (rawMode === "OFF") return "OFF";
  if (rawMode === "ALL_80") return "ALL_80";
  if (rawMode === "TOP7") return "TOP7";

  const hasCommercialKey = Boolean(
    typeof process !== "undefined" &&
      process.env?.OPEN_METEO_API_KEY &&
      process.env.OPEN_METEO_API_KEY.trim().length > 0
  );
  return hasCommercialKey ? "ALL_80" : "TOP7";
}

export function isProvinceStencilEnabledForCode(
  provinceCode: ProvinceCode | string | null | undefined
): boolean {
  if (!provinceCode || typeof provinceCode !== "string") {
    return false;
  }
  const normalized = provinceCode.trim().toUpperCase();
  if (
    normalized === "TR-16" ||
    normalized === "GLOBAL" ||
    !isTrProvinceCode(normalized)
  ) {
    return false;
  }

  const mode = resolveProvinceStencilMode();
  if (mode === "OFF") return false;
  if (mode === "ALL_80") return true;
  return TOP7_PROVINCE_SET.has(normalized);
}

function extractSpecProvinceCode(
  spec: ProvinceEngineSpec | null | undefined
): string {
  if (!spec || typeof spec !== "object") return "";
  const raw =
    spec.provinceCode ?? (spec as unknown as { code?: string }).code ?? "";
  return typeof raw === "string" ? raw.trim().toUpperCase() : "";
}

export function buildProvinceStencilQueryCoords(
  spec: ProvinceEngineSpec
): ProvinceStencilQueryCoords | null {
  const provCode = extractSpecProvinceCode(spec);
  if (
    !provCode ||
    provCode === "TR-16" ||
    !isTrProvinceCode(provCode) ||
    !Array.isArray(spec.stencil9Points) ||
    spec.stencil9Points.length !== 9
  ) {
    return null;
  }

  const lats: string[] = [];
  const lons: string[] = [];
  const elevs: string[] = [];
  let targetIndex = -1;
  const foehnWindwardIndices: number[] = [];
  const marineUpwindIndices: number[] = [];
  const orographicWallIndices: number[] = [];
  const leeShadowIndices: number[] = [];
  const corridorIndices: number[] = [];

  for (let i = 0; i < 9; i++) {
    const pt = spec.stencil9Points[i];
    if (
      !pt ||
      typeof pt.lat !== "number" ||
      !Number.isFinite(pt.lat) ||
      typeof pt.lon !== "number" ||
      !Number.isFinite(pt.lon) ||
      typeof pt.elevationM !== "number" ||
      !Number.isFinite(pt.elevationM)
    ) {
      return null;
    }

    lats.push(pt.lat.toFixed(4));
    lons.push(pt.lon.toFixed(4));
    elevs.push(String(Math.round(pt.elevationM)));

    switch (pt.role) {
      case "target":
        if (targetIndex < 0) targetIndex = i;
        break;
      case "foehn_windward":
        foehnWindwardIndices.push(i);
        break;
      case "marine_upwind":
        marineUpwindIndices.push(i);
        break;
      case "orographic_wall":
        orographicWallIndices.push(i);
        break;
      case "lee_shadow":
        leeShadowIndices.push(i);
        break;
      case "corridor":
        corridorIndices.push(i);
        break;
    }
  }

  return {
    provinceCode: provCode,
    latitudeCsv: lats.join(","),
    longitudeCsv: lons.join(","),
    elevationCsv: elevs.join(","),
    targetIndex: targetIndex >= 0 ? targetIndex : 0,
    foehnWindwardIndices,
    marineUpwindIndices,
    orographicWallIndices,
    leeShadowIndices,
    corridorIndices
  };
}

function cloneStencilMap(
  source: ReadonlyMap<string, ProvinceStencilHourSlice>
): Map<string, ProvinceStencilHourSlice> {
  const out = new Map<string, ProvinceStencilHourSlice>();
  for (const [k, v] of source.entries()) {
    out.set(k, cloneIsolatedValue(v));
  }
  return out;
}

interface RawStencilNodePayload {
  hourly?: {
    time?: Array<string | null>;
    temperature_2m?: Array<number | null>;
    precipitation?: Array<number | null>;
    relative_humidity_850hPa?: Array<number | null>;
  };
}

function meanAtIndices(
  nodes: ReadonlyArray<RawStencilNodePayload>,
  indices: readonly number[],
  field: "temperature_2m" | "precipitation" | "relative_humidity_850hPa",
  hourIdx: number,
  nonNegative = false
): number | null {
  if (indices.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (let k = 0; k < indices.length; k++) {
    const arr = nodes[indices[k]]?.hourly?.[field];
    const val = Array.isArray(arr) ? arr[hourIdx] : null;
    if (typeof val === "number" && Number.isFinite(val)) {
      sum += nonNegative ? Math.max(0, val) : val;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

function maxNonNegAtIndices(
  nodes: ReadonlyArray<RawStencilNodePayload>,
  indices: readonly number[],
  field: "precipitation",
  hourIdx: number
): number {
  if (indices.length === 0) return 0;
  let maxVal = 0;
  for (let k = 0; k < indices.length; k++) {
    const arr = nodes[indices[k]]?.hourly?.[field];
    const val = Array.isArray(arr) ? arr[hourIdx] : null;
    if (typeof val === "number" && Number.isFinite(val)) {
      const clean = Math.max(0, val);
      if (clean > maxVal) maxVal = clean;
    }
  }
  return maxVal;
}

export async function fetchProvince9PointStencil(
  spec: ProvinceEngineSpec,
  timeoutMs = 4800,
  bypassCache = false
): Promise<Map<string, ProvinceStencilHourSlice>> {
  const provCode = extractSpecProvinceCode(spec);
  if (
    !spec ||
    provCode === "TR-16" ||
    !Array.isArray(spec.stencil9Points) ||
    spec.stencil9Points.length < 9
  ) {
    return new Map();
  }

  const coords = buildProvinceStencilQueryCoords(spec);
  if (!coords) {
    return new Map();
  }

  const nowMs = Date.now();
  const ramKey = `${coords.provinceCode}:${coords.latitudeCsv}:${coords.longitudeCsv}:${coords.elevationCsv}`;
  const cached = !bypassCache ? provinceStencilRamCache.get(ramKey) : undefined;
  if (cached && cached.expiresAtMs > nowMs) {
    return cloneStencilMap(cached.slices);
  }

  const rawUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${coords.latitudeCsv}` +
    `&longitude=${coords.longitudeCsv}&elevation=${coords.elevationCsv}` +
    `&hourly=temperature_2m,precipitation,relative_humidity_850hPa&forecast_days=8&timezone=GMT`;

  if (getOpenMeteoCircuitRemainingMs(rawUrl, nowMs) > 0) {
    return new Map();
  }

  const requestUrl = rewriteOpenMeteoUrlForApiKey(rawUrl);

  try {
    const res = await fetch(requestUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent": ATMOS_HTTP_USER_AGENT
      },
      signal: AbortSignal.timeout(Math.max(500, timeoutMs))
    });

    if (!res.ok) {
      if (res.status === 429) {
        const parsedRetryMs = parseOpenMeteoRetryAfterMs(
          res.headers?.get?.("retry-after")
        );
        const effectiveCooldownMs = parsedRetryMs ?? OPEN_METEO_429_COOLDOWN_MS;
        if (effectiveCooldownMs > 2000) {
          tripOpenMeteoHostCircuit(rawUrl, parsedRetryMs);
        }
      }
      if (res.status === 429 || res.status >= 500) {
        await logOpenMeteoUpstreamFailure(rawUrl, res);
      }
      return new Map();
    }

    clearOpenMeteoHostCircuit(rawUrl);

    const arr = (await res.json()) as unknown;
    if (!Array.isArray(arr) || arr.length !== 9) {
      return new Map();
    }

    const nodes = arr as RawStencilNodePayload[];
    const primaryTimes =
      nodes[coords.targetIndex]?.hourly?.time ?? nodes[0]?.hourly?.time;
    if (!Array.isArray(primaryTimes) || primaryTimes.length === 0) {
      return new Map();
    }

    const out = new Map<string, ProvinceStencilHourSlice>();
    for (let i = 0; i < primaryTimes.length; i++) {
      const rawTime = primaryTimes[i];
      if (!rawTime) continue;
      const utcKey = String(rawTime).slice(0, 16);
      if (!utcKey) continue;

      const foehnRhMean = meanAtIndices(
        nodes,
        coords.foehnWindwardIndices,
        "relative_humidity_850hPa",
        i
      );
      const marineMaxMm = maxNonNegAtIndices(
        nodes,
        coords.marineUpwindIndices,
        "precipitation",
        i
      );
      const orographicMaxMm = maxNonNegAtIndices(
        nodes,
        coords.orographicWallIndices,
        "precipitation",
        i
      );
      const leeMeanMm =
        meanAtIndices(
          nodes,
          coords.leeShadowIndices,
          "precipitation",
          i,
          true
        ) ?? 0;

      const spatialNeighborhoodMm: number[] = [];
      for (let pIdx = 0; pIdx < 9; pIdx++) {
        const pArr = nodes[pIdx]?.hourly?.precipitation;
        const pVal = Array.isArray(pArr) ? pArr[i] : null;
        if (typeof pVal === "number" && Number.isFinite(pVal) && pVal >= 0) {
          spatialNeighborhoodMm.push(Number(pVal.toFixed(2)));
        }
      }

      const targetTempArr = nodes[coords.targetIndex]?.hourly?.temperature_2m;
      const rawTargetTemp = Array.isArray(targetTempArr)
        ? targetTempArr[i]
        : null;
      const targetTemp2mC =
        typeof rawTargetTemp === "number" && Number.isFinite(rawTargetTemp)
          ? Number(rawTargetTemp.toFixed(2))
          : null;

      const foehnUpwindTemp = meanAtIndices(
        nodes,
        coords.foehnWindwardIndices,
        "temperature_2m",
        i
      );
      const fallbackMarineUpwindTemp =
        foehnUpwindTemp === null
          ? meanAtIndices(
              nodes,
              coords.marineUpwindIndices,
              "temperature_2m",
              i
            )
          : null;
      const rawUpwindTemp = foehnUpwindTemp ?? fallbackMarineUpwindTemp;

      out.set(utcKey, {
        windwardFoehnRh850Pct:
          foehnRhMean !== null && Number.isFinite(foehnRhMean)
            ? Number(foehnRhMean.toFixed(2))
            : null,
        marineUpwindPrecipMmHr: Number(marineMaxMm.toFixed(2)),
        orographicWallPrecipMmHr: Number(orographicMaxMm.toFixed(2)),
        leeShadowPrecipMmHr: Number(leeMeanMm.toFixed(2)),
        spatialNeighborhoodMm,
        targetTemp2mC,
        upwindTemp2mC:
          rawUpwindTemp !== null && Number.isFinite(rawUpwindTemp)
            ? Number(rawUpwindTemp.toFixed(2))
            : null
      });
    }

    if (out.size > 0) {
      while (provinceStencilRamCache.size >= MAX_PROVINCE_STENCIL_RAM_ENTRIES) {
        const oldestKey = provinceStencilRamCache.keys().next().value;
        if (oldestKey === undefined) break;
        provinceStencilRamCache.delete(oldestKey);
      }
      provinceStencilRamCache.set(ramKey, {
        expiresAtMs: Date.now() + PROVINCE_STENCIL_RAM_TTL_MS,
        slices: cloneStencilMap(out)
      });
    }

    return out;
  } catch {
    return new Map();
  }
}

/**
 * 9-noktalı mekânsal stencil diliminden sınırlı fizik iyileştirmesi üretir:
 * - `slice === null` ise tam no-op (girdileri tek bit değiştirmeden döndürür).
 * - Lee gölge yağışı `>= 1.2 mm/sa` ise fön ısınmasını en fazla %25 sönümler (`WET_LEE_FOEHN_DAMPENED`).
 * - Rüzgarüstü 850 hPa bağıl nemi `<= %45` ise fön ısınmasını en fazla %10 (`+0.65°C` tavan) doğrular (`DRY_FOEHN_CONFIRMED`).
 * - Fön dışı rejimde rüzgarüstü deniz/orografik bant yağışı `>= 0.5 mm/sa` ise yağış çarpanını `[0.25, 2.4]` zarfında güçlendirir (`UPWIND_BAND_INFLOW`).
 */
export function applyProvinceStencilPhysicsRefinement(
  input: ProvinceStencilRefinementInput
): ProvinceStencilRefinementResult {
  const {
    slice,
    isGenuineLeeFoehn,
    foehnTempDeltaC,
    barrierPrecipMultiplier,
    isCoastal
  } = input;

  if (!slice) {
    return {
      adjustedFoehnTempDeltaC: foehnTempDeltaC,
      adjustedPrecipMultiplier: barrierPrecipMultiplier,
      stencilApplied: false,
      activeSignal: "NONE"
    };
  }

  if (isGenuineLeeFoehn && foehnTempDeltaC > 0) {
    if (
      typeof slice.leeShadowPrecipMmHr === "number" &&
      Number.isFinite(slice.leeShadowPrecipMmHr) &&
      slice.leeShadowPrecipMmHr >= 1.2
    ) {
      const ramp = Math.min(1, (slice.leeShadowPrecipMmHr - 1.2) / 2.8);
      const factor = Math.max(0.75, Math.min(1.0, 0.9 - 0.15 * ramp));
      return {
        adjustedFoehnTempDeltaC: Number((foehnTempDeltaC * factor).toFixed(3)),
        adjustedPrecipMultiplier: barrierPrecipMultiplier,
        stencilApplied: true,
        activeSignal: "WET_LEE_FOEHN_DAMPENED"
      };
    }

    if (
      slice.windwardFoehnRh850Pct !== null &&
      Number.isFinite(slice.windwardFoehnRh850Pct) &&
      slice.windwardFoehnRh850Pct <= 45
    ) {
      const boosted = Math.min(foehnTempDeltaC * 1.1, foehnTempDeltaC + 0.65);
      return {
        adjustedFoehnTempDeltaC: Number(boosted.toFixed(3)),
        adjustedPrecipMultiplier: barrierPrecipMultiplier,
        stencilApplied: true,
        activeSignal: "DRY_FOEHN_CONFIRMED"
      };
    }

    return {
      adjustedFoehnTempDeltaC: foehnTempDeltaC,
      adjustedPrecipMultiplier: barrierPrecipMultiplier,
      stencilApplied: false,
      activeSignal: "NONE"
    };
  }

  if (!isGenuineLeeFoehn) {
    const marineMm = Number.isFinite(slice.marineUpwindPrecipMmHr)
      ? slice.marineUpwindPrecipMmHr
      : 0;
    const orographicMm = Number.isFinite(slice.orographicWallPrecipMmHr)
      ? slice.orographicWallPrecipMmHr
      : 0;
    const upwindMax = Math.max(marineMm, orographicMm);

    if (upwindMax >= 0.5) {
      const boost =
        1 +
        Math.min(0.16, (upwindMax - 0.4) * (isCoastal ? 0.06 : 0.045));
      const adjustedMult = Math.max(
        0.25,
        Math.min(2.4, barrierPrecipMultiplier * boost)
      );
      return {
        adjustedFoehnTempDeltaC: foehnTempDeltaC,
        adjustedPrecipMultiplier: Number(adjustedMult.toFixed(4)),
        stencilApplied: true,
        activeSignal: "UPWIND_BAND_INFLOW"
      };
    }
  }

  return {
    adjustedFoehnTempDeltaC: foehnTempDeltaC,
    adjustedPrecipMultiplier: barrierPrecipMultiplier,
    stencilApplied: false,
    activeSignal: "NONE"
  };
}
