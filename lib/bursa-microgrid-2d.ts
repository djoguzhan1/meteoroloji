/**
 * ATMOS CRYOSPHERE v6.2 — Faz K2: Real 2D 16-Node Bursa Sub-Basin & Winter-Pass Microgrid
 * (`lib/bursa-microgrid-2d.ts`)
 *
 * Solves live MGM's gap (16/19 Bursa centers have `saatlikTahminIstNo: null` and zero hourly `mm`)
 * with ONE SINGLE multi-point Open-Meteo call (`ICON-EU 7 km + ECMWF IFS 9 km`, 120h, 6 vars)
 * cached under ONE shared Upstash Redis key (`atmos:v5:syn:bursa-microgrid-2d:bursa-tr16`, 3h TTL)
 * so ALL 22 Bursa points share ~134–154 units/day total!
 *
 * ZERO mutations to the 11 SHA-256 frozen Bursa files (`lib/provinces/bursa-vault-guard.ts`).
 */

import { haversineKm, type MgmDailyDistrictDay } from "./bursa-mesh";
import {
  getOpenMeteoCircuitRemainingMs,
  logOpenMeteoUpstreamFailure,
  parseOpenMeteoRetryAfterMs,
  rewriteOpenMeteoUrlForApiKey,
  tripOpenMeteoHostCircuit
} from "./open-meteo-client";
import type { BursaSubBasinId } from "./provinces/bursa-district-engine";

export interface BursaMicrogridNodeSpec {
  readonly id: string;
  readonly nameTr: string;
  readonly subBasin: BursaSubBasinId;
  readonly lat: number;
  readonly lon: number;
  readonly elevationM: number;
}

/**
 * 16 strategic 2D nodes covering all 6 Bursa sub-basins + Uludağ + all 3 approved winter highway passes.
 * Node 0 is canonical Bursa WMO 17116 (`40.2308, 29.0133`) for seamless multi-point prefix parity.
 */
export const BURSA_MICROGRID_16_NODES: readonly BursaMicrogridNodeSpec[] = Object.freeze([
  Object.freeze({ id: "osmangazi-ova", nameTr: "Osmangazi Ova (17116)", subBasin: "CENTRAL_OVA_FOOTHILL", lat: 40.2308, lon: 29.0133, elevationM: 100 }),
  Object.freeze({ id: "cekirge-etek", nameTr: "Çekirge Etek", subBasin: "CENTRAL_OVA_FOOTHILL", lat: 40.198, lon: 29.015, elevationM: 550 }),
  Object.freeze({ id: "kestel-gursu", nameTr: "Kestel / Gürsu", subBasin: "CENTRAL_OVA_FOOTHILL", lat: 40.198, lon: 29.212, elevationM: 175 }),
  Object.freeze({ id: "nilufer-gorukle", nameTr: "Nilüfer / Görükle", subBasin: "CENTRAL_OVA_FOOTHILL", lat: 40.228, lon: 28.865, elevationM: 115 }),
  Object.freeze({ id: "mudanya-kiyi", nameTr: "Mudanya Kıyı", subBasin: "MARMARA_COAST_GULF", lat: 40.375, lon: 28.882, elevationM: 15 }),
  Object.freeze({ id: "gemlik-korfez", nameTr: "Gemlik Körfez", subBasin: "MARMARA_COAST_GULF", lat: 40.432, lon: 29.156, elevationM: 20 }),
  Object.freeze({ id: "durdane-gecidi", nameTr: "Dürdane / Gemlik Geçidi", subBasin: "MARMARA_COAST_GULF", lat: 40.328, lon: 29.115, elevationM: 450 }),
  Object.freeze({ id: "karacabey-ova", nameTr: "Karacabey Ova", subBasin: "WEST_ULUABAT_CORRIDOR", lat: 40.213, lon: 28.361, elevationM: 25 }),
  Object.freeze({ id: "mkp-havza", nameTr: "Mustafakemalpaşa", subBasin: "WEST_ULUABAT_CORRIDOR", lat: 40.036, lon: 28.41, elevationM: 65 }),
  Object.freeze({ id: "orhangazi-bati", nameTr: "Orhangazi", subBasin: "NORTH_IZNIK_GRABEN", lat: 40.489, lon: 29.308, elevationM: 120 }),
  Object.freeze({ id: "iznik-dogu", nameTr: "İznik", subBasin: "NORTH_IZNIK_GRABEN", lat: 40.429, lon: 29.721, elevationM: 95 }),
  Object.freeze({ id: "yenisehir-havza", nameTr: "Yenişehir Havzası", subBasin: "EAST_YENISEHIR_INEGOL", lat: 40.264, lon: 29.653, elevationM: 233 }),
  Object.freeze({ id: "inegol-merkez", nameTr: "İnegöl", subBasin: "EAST_YENISEHIR_INEGOL", lat: 40.078, lon: 29.513, elevationM: 295 }),
  Object.freeze({ id: "mezitler-d200", nameTr: "Mezitler Geçidi (D200)", subBasin: "EAST_YENISEHIR_INEGOL", lat: 40.005, lon: 29.662, elevationM: 850 }),
  Object.freeze({ id: "keles-domanic-guney", nameTr: "Keles / Domaniç Güney", subBasin: "SOUTH_ULUDAG_MOUNTAIN", lat: 39.914, lon: 29.235, elevationM: 1063 }),
  Object.freeze({ id: "uludag-zirve", nameTr: "Uludağ Zirve", subBasin: "SOUTH_ULUDAG_MOUNTAIN", lat: 40.1069, lon: 29.1292, elevationM: 1850 })
]);

export interface BursaMicrogridNodeSeries {
  id: string;
  subBasin: BursaSubBasinId;
  lat: number;
  lon: number;
  elevationM: number;
  temp2mC: number[];
  dewPoint2mC: number[];
  precipMmHr: number[];
  snowfallCmHr: number[];
  windSpeedKmh: number[];
  windDirDeg: number[];
}

export interface BursaMicrogrid2dPayload {
  version: 1;
  fetchedAtMs: number;
  modelsUsed: string[];
  timesUtc: string[]; // "YYYY-MM-DDTHH:00"
  nodes: BursaMicrogridNodeSeries[];
}

export interface BursaMicrogridPointSample {
  utcHourKey: string;
  temp2mC: number;
  dewPoint2mC: number;
  precipMmHr: number;
  snowfallCmHr: number;
  windSpeedKmh: number;
  windDirDeg: number;
  sourceNodeIds: string[];
  /** Number of microgrid nodes (within 35 km) predicting >= 0.15 mm/h */
  spatialWetNodeCount: number;
  spatialMaxPrecipMmHr: number;
}

const MICROGRID_RAM_TTL_MS = 3 * 3600_000; // 3 hours
let cachedMicrogridRam: { payload: BursaMicrogrid2dPayload; expiresAtMs: number } | null = null;
let inFlightMicrogrid: Promise<BursaMicrogrid2dPayload | null> | null = null;

export function resetBursaMicrogrid2dCacheForTests(): void {
  cachedMicrogridRam = null;
  inFlightMicrogrid = null;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function toFinite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function blendIconAndIfs(iconVal: number | null, ifsVal: number | null, fallbackVal: number | null, defaultVal: number): number {
  if (iconVal !== null && ifsVal !== null) {
    return 0.58 * iconVal + 0.42 * ifsVal;
  }
  if (iconVal !== null) return iconVal;
  if (ifsVal !== null) return ifsVal;
  if (fallbackVal !== null) return fallbackVal;
  return defaultVal;
}

function blendWindDir(iconDeg: number | null, ifsDeg: number | null, fallbackDeg: number | null): number {
  if (iconDeg !== null && ifsDeg !== null) {
    const r1 = (iconDeg * Math.PI) / 180;
    const r2 = (ifsDeg * Math.PI) / 180;
    const sx = 0.58 * Math.sin(r1) + 0.42 * Math.sin(r2);
    const cx = 0.58 * Math.cos(r1) + 0.42 * Math.cos(r2);
    return Math.round(((Math.atan2(sx, cx) * 180) / Math.PI + 360) % 360);
  }
  const single = iconDeg ?? ifsDeg ?? fallbackDeg ?? 0;
  return Math.round(((single % 360) + 360) % 360);
}

/**
 * Pure parser for Open-Meteo multi-point `ICON-EU 7km + ECMWF IFS 9km` response
 * (also gracefully parses unprefixed single-model fallback payloads in unit tests).
 */
export function parseBursaMicrogrid2dResponse(
  rawJson: unknown,
  fetchedAtMs = Date.now()
): BursaMicrogrid2dPayload | null {
  const items = Array.isArray(rawJson) ? rawJson : rawJson && typeof rawJson === "object" ? [rawJson] : [];
  if (items.length === 0) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const firstHourly = (items[0] as any)?.hourly;
  if (!firstHourly || !Array.isArray(firstHourly.time) || firstHourly.time.length === 0) {
    return null;
  }

  const maxHours = Math.min(120, firstHourly.time.length);
  const timesUtc: string[] = [];
  for (let h = 0; h < maxHours; h++) {
    timesUtc.push(String(firstHourly.time[h]).slice(0, 16));
  }

  const modelsFound = new Set<string>();
  const nodes: BursaMicrogridNodeSeries[] = [];
  const count = Math.min(items.length, BURSA_MICROGRID_16_NODES.length);

  for (let idx = 0; idx < count; idx++) {
    const spec = BURSA_MICROGRID_16_NODES[idx];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hObj = (items[idx] as any)?.hourly;
    if (!hObj || typeof hObj !== "object") continue;

    if (Array.isArray(hObj.temperature_2m_icon_eu)) modelsFound.add("icon_eu");
    if (Array.isArray(hObj.temperature_2m_ecmwf_ifs025)) modelsFound.add("ecmwf_ifs025");

    const temp2mC: number[] = [];
    const dewPoint2mC: number[] = [];
    const precipMmHr: number[] = [];
    const snowfallCmHr: number[] = [];
    const windSpeedKmh: number[] = [];
    const windDirDeg: number[] = [];

    for (let h = 0; h < maxHours; h++) {
      const t = blendIconAndIfs(
        toFinite(hObj.temperature_2m_icon_eu?.[h]),
        toFinite(hObj.temperature_2m_ecmwf_ifs025?.[h]),
        toFinite(hObj.temperature_2m?.[h]),
        8
      );
      const td = Math.min(
        t,
        blendIconAndIfs(
          toFinite(hObj.dew_point_2m_icon_eu?.[h]),
          toFinite(hObj.dew_point_2m_ecmwf_ifs025?.[h]),
          toFinite(hObj.dew_point_2m?.[h]),
          t - 3
        )
      );
      const p = Math.max(
        0,
        blendIconAndIfs(
          toFinite(hObj.precipitation_icon_eu?.[h]),
          toFinite(hObj.precipitation_ecmwf_ifs025?.[h]),
          toFinite(hObj.precipitation?.[h]),
          0
        )
      );
      const s = Math.max(
        0,
        blendIconAndIfs(
          toFinite(hObj.snowfall_icon_eu?.[h]),
          toFinite(hObj.snowfall_ecmwf_ifs025?.[h]),
          toFinite(hObj.snowfall?.[h]),
          0
        )
      );
      const w = Math.max(
        0,
        blendIconAndIfs(
          toFinite(hObj.wind_speed_10m_icon_eu?.[h]),
          toFinite(hObj.wind_speed_10m_ecmwf_ifs025?.[h]),
          toFinite(hObj.wind_speed_10m?.[h]),
          10
        )
      );
      const wd = blendWindDir(
        toFinite(hObj.wind_direction_10m_icon_eu?.[h]),
        toFinite(hObj.wind_direction_10m_ecmwf_ifs025?.[h]),
        toFinite(hObj.wind_direction_10m?.[h])
      );

      temp2mC.push(Number(t.toFixed(1)));
      dewPoint2mC.push(Number(td.toFixed(1)));
      precipMmHr.push(Number(p.toFixed(2)));
      snowfallCmHr.push(Number(s.toFixed(2)));
      windSpeedKmh.push(Number(w.toFixed(1)));
      windDirDeg.push(wd);
    }

    nodes.push({
      id: spec.id,
      subBasin: spec.subBasin,
      lat: spec.lat,
      lon: spec.lon,
      elevationM: spec.elevationM,
      temp2mC,
      dewPoint2mC,
      precipMmHr,
      snowfallCmHr,
      windSpeedKmh,
      windDirDeg
    });
  }

  if (nodes.length === 0) return null;

  return {
    version: 1,
    fetchedAtMs,
    modelsUsed: modelsFound.size > 0 ? [...modelsFound] : ["fallback"],
    timesUtc,
    nodes
  };
}

/** Builds the single multi-point Open-Meteo URL for the 16-node Bursa 2D Microgrid (`ICON-EU + ECMWF IFS`, 120h). */
export function buildBursaMicrogrid2dUrl(): string {
  const lats = BURSA_MICROGRID_16_NODES.map((n) => n.lat.toFixed(4)).join(",");
  const lons = BURSA_MICROGRID_16_NODES.map((n) => n.lon.toFixed(4)).join(",");
  const params = new URLSearchParams({
    latitude: lats,
    longitude: lons,
    models: "icon_eu,ecmwf_ifs025",
    hourly:
      "temperature_2m,dew_point_2m,precipitation,snowfall,wind_speed_10m,wind_direction_10m",
    forecast_days: "5",
    timezone: "GMT"
  });
  return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
}

/**
 * Fetches the 16-node Bursa 2D Microgrid (`ICON-EU 7 km + ECMWF IFS 9 km`, 120h) with
 * singleflight in-memory caching (3h TTL) and graceful non-throwing fallback.
 */
export async function fetchBursaMicrogrid2d(
  timeoutMs = 5200,
  bypassCache = false
): Promise<BursaMicrogrid2dPayload | null> {
  const nowMs = Date.now();
  if (!bypassCache && cachedMicrogridRam && cachedMicrogridRam.expiresAtMs > nowMs) {
    return cachedMicrogridRam.payload;
  }
  if (!bypassCache && inFlightMicrogrid) {
    return inFlightMicrogrid;
  }

  const work = (async (): Promise<BursaMicrogrid2dPayload | null> => {
    try {
      const rawUrl = buildBursaMicrogrid2dUrl();
      if (getOpenMeteoCircuitRemainingMs(rawUrl) > 0) return null;
      const url = rewriteOpenMeteoUrlForApiKey(rawUrl);
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) {
        await logOpenMeteoUpstreamFailure(rawUrl, res);
        if (res.status === 429 || res.status >= 500) {
          tripOpenMeteoHostCircuit(
            rawUrl,
            res.status,
            parseOpenMeteoRetryAfterMs(res.headers.get("retry-after")) ?? undefined
          );
        }
        return null;
      }
      const raw = await res.json();
      const parsed = parseBursaMicrogrid2dResponse(raw, Date.now());
      if (!parsed) return null;
      cachedMicrogridRam = {
        payload: parsed,
        expiresAtMs: Date.now() + MICROGRID_RAM_TTL_MS
      };
      return parsed;
    } catch {
      return null;
    } finally {
      inFlightMicrogrid = null;
    }
  })();

  inFlightMicrogrid = work;
  return work;
}

export function isValidBursaMicrogrid2dPayload(val: unknown): val is BursaMicrogrid2dPayload {
  if (!val || typeof val !== "object") return false;
  const obj = val as Partial<BursaMicrogrid2dPayload>;
  return (
    obj.version === 1 &&
    Array.isArray(obj.timesUtc) &&
    obj.timesUtc.length > 0 &&
    Array.isArray(obj.nodes) &&
    obj.nodes.length > 0
  );
}

/**
 * Samples the 16-node 2D Bursa Microgrid at ANY of the 22 Bursa points using
 * sub-basin-aware inverse-distance weighting + 6.0 K/km elevation lapse reduction.
 */
export function sampleBursaMicrogrid2dAtPoint(params: {
  grid: BursaMicrogrid2dPayload | null | undefined;
  lat: number;
  lon: number;
  elevationM: number;
  subBasin?: BursaSubBasinId | null;
  utcHourKey: string; // "YYYY-MM-DDTHH:00"
}): BursaMicrogridPointSample | null {
  const { grid, lat, lon, elevationM, subBasin = null, utcHourKey } = params;
  if (!grid || grid.nodes.length === 0 || grid.timesUtc.length === 0) return null;

  const normKey = utcHourKey.slice(0, 16);
  const hourIdx = grid.timesUtc.indexOf(normKey);
  if (hourIdx < 0) return null;

  const ranked = grid.nodes
    .map((node) => {
      const distKm = haversineKm(lat, lon, node.lat, node.lon);
      const elevDiffM = Math.abs(elevationM - node.elevationM);
      const sameBasinBonus = subBasin && node.subBasin === subBasin ? 0.55 : 1.0;
      const effDistKm = (distKm + elevDiffM / 220) * sameBasinBonus;
      return { node, distKm, effDistKm };
    })
    .sort((a, b) => a.effDistKm - b.effDistKm);

  const selected = ranked.slice(0, Math.min(3, ranked.length));
  if (selected.length === 0) return null;

  let wSum = 0;
  let tSum = 0;
  let tdSum = 0;
  let pSum = 0;
  let sSum = 0;
  let wsSum = 0;
  let wdSin = 0;
  let wdCos = 0;

  for (const item of selected) {
    const w = 1 / Math.pow(Math.max(1.5, item.effDistKm), 1.6);
    const n = item.node;
    const dzKm = (elevationM - n.elevationM) / 1000;
    const adjT = (n.temp2mC[hourIdx] ?? 8) - 6.0 * dzKm;
    const adjTd = Math.min(adjT, (n.dewPoint2mC[hourIdx] ?? adjT - 3) - 2.0 * dzKm);
    const p = Math.max(0, n.precipMmHr[hourIdx] ?? 0);
    const s = Math.max(0, n.snowfallCmHr[hourIdx] ?? 0);
    const ws = Math.max(0, n.windSpeedKmh[hourIdx] ?? 10);
    const wdRad = ((n.windDirDeg[hourIdx] ?? 0) * Math.PI) / 180;

    tSum += w * adjT;
    tdSum += w * adjTd;
    pSum += w * p;
    sSum += w * s;
    wsSum += w * ws;
    wdSin += w * Math.sin(wdRad);
    wdCos += w * Math.cos(wdRad);
    wSum += w;
  }

  if (wSum <= 0) return null;

  // Neighborhood wetness scan across all nodes within 35 km
  let spatialWetNodeCount = 0;
  let spatialMaxPrecipMmHr = 0;
  for (const item of ranked) {
    if (item.distKm <= 35) {
      const p = Math.max(0, item.node.precipMmHr[hourIdx] ?? 0);
      if (p >= 0.15) spatialWetNodeCount++;
      if (p > spatialMaxPrecipMmHr) spatialMaxPrecipMmHr = p;
    }
  }

  return {
    utcHourKey: normKey,
    temp2mC: Number((tSum / wSum).toFixed(1)),
    dewPoint2mC: Number((tdSum / wSum).toFixed(1)),
    precipMmHr: Number((pSum / wSum).toFixed(2)),
    snowfallCmHr: Number((sSum / wSum).toFixed(2)),
    windSpeedKmh: Number((wsSum / wSum).toFixed(1)),
    windDirDeg: Math.round(((Math.atan2(wdSin, wdCos) * 180) / Math.PI + 360) % 360),
    sourceNodeIds: selected.map((x) => x.node.id),
    spatialWetNodeCount,
    spatialMaxPrecipMmHr: Number(spatialMaxPrecipMmHr.toFixed(2))
  };
}

/**
 * Fuses 2D microgrid hourly precipitation with official MGM 17-district daily `hadise`
 * wetness/snow consensus (softly lifting false dry hours or damping isolated phantom drizzle).
 */
export function fuseMicrogridWithMgmDistrictConsensus(params: {
  microgridPrecipMmHr: number;
  baseNwpPrecipMmHr: number;
  mgmDailyDay?: MgmDailyDistrictDay | null;
  spatialWetNodeCount: number;
}): { fusedPrecipMmHr: number; mgmAligned: boolean } {
  const { microgridPrecipMmHr, baseNwpPrecipMmHr, mgmDailyDay, spatialWetNodeCount } = params;
  const micro = Math.max(0, Number.isFinite(microgridPrecipMmHr) ? microgridPrecipMmHr : 0);
  const base = Math.max(0, Number.isFinite(baseNwpPrecipMmHr) ? baseNwpPrecipMmHr : 0);

  // Conservative blend favoring local 7–9 km microgrid spatial structure without breaking base calibration
  let fused = 0.65 * base + 0.35 * micro;
  let mgmAligned = false;

  if (mgmDailyDay) {
    if (mgmDailyDay.isWet && (micro >= 0.15 || spatialWetNodeCount >= 2)) {
      fused = Math.max(fused, 0.55 * base + 0.45 * micro);
      mgmAligned = true;
    } else if (!mgmDailyDay.isWet && micro < 0.1 && base < 0.25 && spatialWetNodeCount === 0) {
      fused = Number((fused * 0.72).toFixed(2));
      mgmAligned = true;
    }
  }

  return {
    fusedPrecipMmHr: Number(clamp(fused, 0, 120).toFixed(2)),
    mgmAligned
  };
}
