/**
 * ATMOS CRYOSPHERE v6.2 — Faz 0 Core Helpers (`lib/bursa-cryosphere-faz0.ts`)
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports (safe for Server & Client bundles, `RED-05` compliant).
 * ZERO mutations to the 11 SHA-256 frozen Bursa files (`lib/provinces/bursa-vault-guard.ts`).
 *
 * Implements:
 *  - H1: Age-filtered (<= 3h) + Huber/MAD outlier-rejected (`|T - median| > 2.0°C` rejected)
 *        live MGM `/sondurumlar/denizler` SST anchoring for Marmara Sea (`17489` Mudanya primary,
 *        eliminating `17388` Silivri hot-outlier & `+3.4..+4.6°C` Open-Meteo Marine warm bias)
 *        plus West Black Sea (`17455` Rumeli Feneri, `17449` Kefken) for Dual-Sea DEK.
 *  - H2: Static `istNo -> (elevationM, subBasin)` snow-station registry (including `19915` Uludağ
 *        Teleferik `1810 m` which live MGM `/kar` reports under `ilce: "Osmangazi"` without `yukseklik`)
 *        and strict `|Δz| <= 250 m && distKm <= 20 && sameSubBasin` snowpack scoping so Uludağ snow
 *        NEVER leaks into coastal/plain Bursa districts while `bursa-tr` reads its own `17116` snowpack.
 *  - H6: Hourly dynamic sounding lapse-rate resolver (`+ = normal cooling aloft`, `- = inversion`).
 */

import type { MgmNationalMarineStation, MgmNationalSnowStation } from "./provinces/mgm-national-live";
import type { BursaSubBasinId } from "./provinces/bursa-district-engine";
import type { MarmaraSstBundle } from "./vertical-physics";
import type { SoundingLevel } from "./weather-types";

const EARTH_RADIUS_KM = 6371.0;

function haversineKmLocal(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 * Math.PI) / 180;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
}

function clampLocal(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

// ============================================================================
// H1. HUBER/MAD LIVE MGM MARMARA & WEST BLACK SEA BUOY SST ANCHORING
// ============================================================================

const MARMARA_BUOY_WEIGHTS: Readonly<Record<number, number>> = Object.freeze({
  17489: 2.4, // Bursa / Mudanya Güzelyalı Şamandırası (birincil)
  18385: 2.0, // Bursa / Mudanya (test/legacy uyumlu ID)
  17454: 1.2, // İstanbul / Fatih Kumkapı
  17451: 1.0, // Tekirdağ / Marmaraereğlisi
  17452: 1.0, // Yalova
  17388: 0.7 // İstanbul / Silivri TPAO (yalnız medyan ±2.0°C içindeyse kabul!)
});

const WEST_BLACK_SEA_BUOY_WEIGHTS: Readonly<Record<number, number>> = Object.freeze({
  17455: 1.6, // İstanbul / Sarıyer Rumeli Feneri (canlı saatlik)
  17449: 1.6, // Kocaeli / Kandıra Kefken (canlı saatlik)
  17015: 0.8, // Düzce / Akçakoca (06Z günlük)
  17059: 0.8, // İstanbul / Şile-Kumköy (06Z günlük)
  17498: 0.8 // Zonguldak / Çaycuma
});

const DAILY_06Z_BLACK_SEA_IDS = new Set<number>([17015, 17059, 17498]);

export interface BursaLiveMarineSstResult {
  marmaraSstC: number | null;
  westBlackSeaSstC: number | null;
  marmaraBuoyCount: number;
  westBlackSeaBuoyCount: number;
  rejectedOutlierIds: number[];
}

function computeMedian(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function parseStationAgeMinutes(observedAtIso: string | undefined, nowMs: number): number | null {
  if (!observedAtIso || typeof observedAtIso !== "string") return null;
  const parsed = Date.parse(observedAtIso);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, (nowMs - parsed) / 60_000);
}

function solveHuberMadWeightedSst(
  candidates: ReadonlyArray<{ istNo: number; tempC: number; weight: number; ageMin: number | null }>,
  maxFreshAgeMin: number,
  rejectedOutlierIds: number[]
): { sstC: number | null; count: number } {
  if (candidates.length === 0) return { sstC: null, count: 0 };

  // Prefer fresh stations (<= maxFreshAgeMin); fall back to all valid candidates if timestamps are unparseable
  const fresh = candidates.filter((c) => c.ageMin === null || c.ageMin <= maxFreshAgeMin);
  const pool = fresh.length > 0 ? fresh : candidates.filter((c) => c.ageMin === null || c.ageMin <= 24 * 60);
  if (pool.length === 0) return { sstC: null, count: 0 };

  if (pool.length === 1) {
    return { sstC: Number(pool[0].tempC.toFixed(2)), count: 1 };
  }

  // Compute robust median & MAD; reject any buoy deviating > 2.0°C from median (or > 2.5 * MAD when MAD >= 0.4)
  const temps = pool.map((c) => c.tempC);
  const med = computeMedian(temps);
  const absDevs = temps.map((t) => Math.abs(t - med));
  const mad = computeMedian(absDevs);
  const hardThresholdC = Math.min(2.0, Math.max(1.35, mad * 2.5));

  const kept: typeof pool = [];
  for (const c of pool) {
    const dev = Math.abs(c.tempC - med);
    if (pool.length >= 3 && dev > hardThresholdC) {
      rejectedOutlierIds.push(c.istNo);
      continue;
    }
    if (pool.length === 2 && dev > 2.0) {
      // With 2 buoys diverging > 2°C, keep the higher-weight primary buoy (e.g. Mudanya 17489)
      const other = pool.find((x) => x.istNo !== c.istNo)!;
      if (c.weight < other.weight) {
        rejectedOutlierIds.push(c.istNo);
        continue;
      }
    }
    kept.push(c);
  }

  const finalPool = kept.length > 0 ? kept : pool;
  let wSum = 0;
  let tSum = 0;
  for (const c of finalPool) {
    // Huber soft downweighting for moderate deviations (0.8..2.0°C)
    const dev = Math.abs(c.tempC - med);
    const huberScale = dev <= 0.8 ? 1.0 : 0.8 / dev;
    const w = c.weight * huberScale;
    tSum += c.tempC * w;
    wSum += w;
  }

  if (wSum <= 0) return { sstC: null, count: 0 };
  return { sstC: Number((tSum / wSum).toFixed(2)), count: finalPool.length };
}

export function resolveBursaLiveMarineSst(
  stations: ReadonlyArray<MgmNationalMarineStation>,
  nowMs = Date.now()
): BursaLiveMarineSstResult {
  const rejectedOutlierIds: number[] = [];
  if (!Array.isArray(stations) || stations.length === 0) {
    return {
      marmaraSstC: null,
      westBlackSeaSstC: null,
      marmaraBuoyCount: 0,
      westBlackSeaBuoyCount: 0,
      rejectedOutlierIds
    };
  }

  const marmaraCandidates: Array<{ istNo: number; tempC: number; weight: number; ageMin: number | null }> = [];
  const blackSeaCandidates: Array<{ istNo: number; tempC: number; weight: number; ageMin: number | null }> = [];

  for (const st of stations) {
    if (
      !st ||
      typeof st.waterTempC !== "number" ||
      !Number.isFinite(st.waterTempC) ||
      st.waterTempC < -2 ||
      st.waterTempC > 34
    ) {
      continue;
    }

    const ageMin = parseStationAgeMinutes(st.observedAtIso, nowMs);
    const marmaraW = MARMARA_BUOY_WEIGHTS[st.istNo];
    if (marmaraW !== undefined) {
      marmaraCandidates.push({
        istNo: st.istNo,
        tempC: st.waterTempC,
        weight: marmaraW,
        ageMin
      });
      continue;
    }

    const blackSeaW = WEST_BLACK_SEA_BUOY_WEIGHTS[st.istNo];
    if (blackSeaW !== undefined) {
      // Allow 06Z daily Black Sea stations up to 24h old; live buoys prefer <= 3h
      const effectiveAge =
        DAILY_06Z_BLACK_SEA_IDS.has(st.istNo) && ageMin !== null && ageMin <= 24 * 60
          ? Math.min(ageMin, 150)
          : ageMin;
      blackSeaCandidates.push({
        istNo: st.istNo,
        tempC: st.waterTempC,
        weight: blackSeaW,
        ageMin: effectiveAge
      });
      continue;
    }

    // Geographic fallback for Bursa/Marmara buoys if MGM renumbers an istNo
    if (
      st.provinceCode === "TR-16" ||
      (st.lat >= 40.25 && st.lat <= 41.05 && st.lon >= 27.4 && st.lon <= 29.45)
    ) {
      const distToMudanya = haversineKmLocal(st.lat, st.lon, 40.356, 28.934);
      if (distToMudanya <= 110) {
        marmaraCandidates.push({
          istNo: st.istNo,
          tempC: st.waterTempC,
          weight: distToMudanya <= 35 ? 1.8 : 0.8,
          ageMin
        });
      }
    }
  }

  const marmara = solveHuberMadWeightedSst(marmaraCandidates, 180, rejectedOutlierIds);
  const westBlackSea = solveHuberMadWeightedSst(blackSeaCandidates, 180, rejectedOutlierIds);

  return {
    marmaraSstC: marmara.sstC,
    westBlackSeaSstC: westBlackSea.sstC,
    marmaraBuoyCount: marmara.count,
    westBlackSeaBuoyCount: westBlackSea.count,
    rejectedOutlierIds
  };
}

/**
 * Anchors the Open-Meteo Marine `MarmaraSstBundle` to the real live MGM Mudanya/Marmara buoy SST
 * while preserving Open-Meteo's relative hourly forecast trajectory.
 * When `liveBuoySstC === null` (e.g. unit test mocks with empty `/denizler`), returns `bundle` untouched!
 */
export function anchorMarmaraSstBundleWithLiveBuoy(
  bundle: MarmaraSstBundle | null,
  liveBuoySstC: number | null
): MarmaraSstBundle | null {
  if (liveBuoySstC === null || !Number.isFinite(liveBuoySstC)) {
    return bundle;
  }
  const cleanLive = Number(liveBuoySstC.toFixed(2));
  if (!bundle) {
    return {
      currentSstC: cleanLive,
      hourlySstByUtc: new Map<string, number>()
    };
  }
  const delta = cleanLive - bundle.currentSstC;
  const shiftedHourly = new Map<string, number>();
  for (const [k, v] of bundle.hourlySstByUtc.entries()) {
    if (Number.isFinite(v)) {
      shiftedHourly.set(k, Number(clampLocal(v + delta, 2.0, 32.0).toFixed(2)));
    }
  }
  return {
    currentSstC: cleanLive,
    hourlySstByUtc: shiftedHourly
  };
}

// ============================================================================
// H2. STRICT BURSA SNOW-STATION REGISTRY (`19915` / `17676` ISOLATION)
// ============================================================================

export interface BursaSnowStationMeta {
  readonly istNo: number;
  readonly elevationM: number;
  readonly subBasin: BursaSubBasinId;
  readonly lat: number;
  readonly lon: number;
  readonly labelTr: string;
}

/**
 * Static `istNo -> (elevationM, subBasin)` registry for Bursa snow stations.
 * Critically maps `19915 ULUDAĞ TELEFERİK` (`1810 m`, `SOUTH_ULUDAG_MOUNTAIN`) because live MGM
 * `/sondurumlar/kar` reports it with `ilce: "Osmangazi"` and NO `yukseklik` field!
 */
export const BURSA_KNOWN_SNOW_STATION_META: Readonly<Record<number, BursaSnowStationMeta>> =
  Object.freeze({
    17676: {
      istNo: 17676,
      elevationM: 1877,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      lat: 40.1069,
      lon: 29.1292,
      labelTr: "Uludağ Zirve / Oteller"
    },
    19915: {
      istNo: 19915,
      elevationM: 1810,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      lat: 40.1116,
      lon: 29.1421,
      labelTr: "Uludağ Teleferik"
    },
    17116: {
      istNo: 17116,
      elevationM: 100,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      lat: 40.2308,
      lon: 29.0133,
      labelTr: "Bursa Merkez (Osmangazi)"
    },
    18386: {
      istNo: 18386,
      elevationM: 122,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      lat: 40.221,
      lon: 28.948,
      labelTr: "Nilüfer"
    },
    18746: {
      istNo: 18746,
      elevationM: 215,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      lat: 40.183,
      lon: 29.091,
      labelTr: "Yıldırım"
    },
    18384: {
      istNo: 18384,
      elevationM: 165,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      lat: 40.194,
      lon: 29.212,
      labelTr: "Kestel"
    },
    18745: {
      istNo: 18745,
      elevationM: 112,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      lat: 40.214,
      lon: 29.19,
      labelTr: "Gürsu"
    },
    18385: {
      istNo: 18385,
      elevationM: 18,
      subBasin: "MARMARA_COAST_GULF",
      lat: 40.375,
      lon: 28.882,
      labelTr: "Mudanya"
    },
    17663: {
      istNo: 17663,
      elevationM: 14,
      subBasin: "MARMARA_COAST_GULF",
      lat: 40.432,
      lon: 29.156,
      labelTr: "Gemlik"
    },
    17673: {
      istNo: 17673,
      elevationM: 24,
      subBasin: "WEST_ULUABAT_CORRIDOR",
      lat: 40.214,
      lon: 28.361,
      labelTr: "Karacabey"
    },
    17675: {
      istNo: 17675,
      elevationM: 32,
      subBasin: "WEST_ULUABAT_CORRIDOR",
      lat: 40.036,
      lon: 28.41,
      labelTr: "Mustafakemalpaşa"
    },
    17661: {
      istNo: 17661,
      elevationM: 92,
      subBasin: "NORTH_IZNIK_GRABEN",
      lat: 40.429,
      lon: 29.721,
      labelTr: "İznik"
    },
    18387: {
      istNo: 18387,
      elevationM: 120,
      subBasin: "NORTH_IZNIK_GRABEN",
      lat: 40.489,
      lon: 29.309,
      labelTr: "Orhangazi"
    },
    19279: {
      istNo: 19279,
      elevationM: 295,
      subBasin: "EAST_YENISEHIR_INEGOL",
      lat: 40.078,
      lon: 29.513,
      labelTr: "İnegöl"
    },
    17118: {
      istNo: 17118,
      elevationM: 233,
      subBasin: "EAST_YENISEHIR_INEGOL",
      lat: 40.255,
      lon: 29.562,
      labelTr: "Yenişehir Havalimanı"
    },
    17984: {
      istNo: 17984,
      elevationM: 230,
      subBasin: "EAST_YENISEHIR_INEGOL",
      lat: 40.264,
      lon: 29.653,
      labelTr: "Yenişehir"
    },
    18083: {
      istNo: 18083,
      elevationM: 490,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      lat: 39.903,
      lon: 28.991,
      labelTr: "Orhaneli"
    },
    17695: {
      istNo: 17695,
      elevationM: 1050,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      lat: 39.914,
      lon: 29.236,
      labelTr: "Keles"
    },
    18382: {
      istNo: 18382,
      elevationM: 760,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      lat: 39.774,
      lon: 28.887,
      labelTr: "Büyükorhan"
    },
    18383: {
      istNo: 18383,
      elevationM: 720,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      lat: 39.678,
      lon: 29.152,
      labelTr: "Harmancık"
    }
  });

export interface BursaSnowObservationCandidate {
  istNo?: number | null;
  lat: number;
  lon: number;
  elevationM?: number | null;
  subBasin?: BursaSubBasinId | null;
  snowDepthCm: number | null;
  stationName?: string | null;
}

export interface ResolveBursaScopedSnowpackParams {
  targetLat: number;
  targetLon: number;
  targetElevationM: number;
  targetSubBasin: BursaSubBasinId;
  targetPreferredIstNo?: number | null;
  candidates: ReadonlyArray<BursaSnowObservationCandidate>;
  /** Maximum elevation mismatch (m) allowed between station and target (default: 250 m) */
  maxElevDeltaM?: number;
  /** Maximum horizontal distance (km) allowed between station and target (default: 20 km) */
  maxDistKm?: number;
}

/**
 * Resolves live snowpack depth (cm) strictly scoped to the target's elevation band (`|Δz| <= 250 m`),
 * horizontal radius (`<= 20 km`), and `subBasin`, preventing high-altitude Uludağ (`17676` / `19915`)
 * snowpacks from ever contaminating coastal or plain Bursa districts!
 */
export function resolveBursaScopedSnowpackCm(
  params: ResolveBursaScopedSnowpackParams
): number | null {
  const maxElevDeltaM = params.maxElevDeltaM ?? 250;
  const maxDistKm = params.maxDistKm ?? 20;

  let bestScore = Number.POSITIVE_INFINITY;
  let bestDepth: number | null = null;

  for (const c of params.candidates) {
    if (c.snowDepthCm === null || c.snowDepthCm === undefined || !Number.isFinite(c.snowDepthCm) || c.snowDepthCm < 0) {
      continue;
    }

    const known =
      typeof c.istNo === "number" && Number.isFinite(c.istNo)
        ? BURSA_KNOWN_SNOW_STATION_META[c.istNo]
        : undefined;

    // Infer mountain/Uludağ metadata from name even if MGM adds a new Uludağ telemetry ID
    const nameNorm = (c.stationName ?? "").toLocaleLowerCase("tr-TR");
    const looksUludag = nameNorm.includes("uludağ") || nameNorm.includes("uludag") || nameNorm.includes("teleferik");

    const stElevM =
      known?.elevationM ??
      (typeof c.elevationM === "number" && Number.isFinite(c.elevationM)
        ? c.elevationM
        : looksUludag
          ? 1810
          : null);
    const stSubBasin =
      known?.subBasin ??
      c.subBasin ??
      (looksUludag ? "SOUTH_ULUDAG_MOUNTAIN" : null);

    // If station elevation is unknown for a raw `/kar` row, refuse to accept unless it is an exact target `istNo` match
    const isExactIstNo =
      typeof params.targetPreferredIstNo === "number" &&
      typeof c.istNo === "number" &&
      params.targetPreferredIstNo === c.istNo;

    if (stElevM === null && !isExactIstNo) {
      continue;
    }

    const stLat = Number.isFinite(c.lat) ? c.lat : (known?.lat ?? params.targetLat);
    const stLon = Number.isFinite(c.lon) ? c.lon : (known?.lon ?? params.targetLon);
    const distKm = haversineKmLocal(params.targetLat, params.targetLon, stLat, stLon);
    const elevDeltaM = stElevM !== null ? Math.abs(stElevM - params.targetElevationM) : 0;

    if (!isExactIstNo) {
      if (stSubBasin !== null && stSubBasin !== params.targetSubBasin) continue;
      if (elevDeltaM > maxElevDeltaM) continue;
      if (distKm > maxDistKm) continue;
    } else if (stElevM !== null && elevDeltaM > Math.max(maxElevDeltaM, 300)) {
      continue;
    }

    // Prefer exact preferred station, then closest elevation + horizontal distance
    const score = (isExactIstNo ? -1000 : 0) + elevDeltaM * 0.05 + distKm;
    if (score < bestScore) {
      bestScore = score;
      bestDepth = Number(c.snowDepthCm.toFixed(1));
    }
  }

  return bestDepth;
}

export function mapMgmSnowRowsToBursaCandidates(
  rows: ReadonlyArray<MgmNationalSnowStation>
): BursaSnowObservationCandidate[] {
  const out: BursaSnowObservationCandidate[] = [];
  for (const r of rows) {
    const known = BURSA_KNOWN_SNOW_STATION_META[r.istNo];
    if (!known && r.provinceCode !== "TR-16") continue;
    out.push({
      istNo: r.istNo,
      lat: known?.lat ?? r.lat,
      lon: known?.lon ?? r.lon,
      elevationM: known?.elevationM ?? null,
      subBasin: known?.subBasin ?? null,
      snowDepthCm: r.snowDepthCm,
      stationName: r.stationName
    });
  }
  return out;
}

// ============================================================================
// H6. HOURLY DYNAMIC SOUNDING LAPSE RATE (`+` = COOLING ALOFT, `-` = INVERSION)
// ============================================================================

/**
 * Computes hourly dynamic column lapse rate (`K/km`, positive = normal cooling aloft,
 * negative = nocturnal/cold-pool inversion) from the hour's elevation-aware 11p sounding.
 * Preserves the exact `orch-w23` sign convention (`> 4.5` normal, `< 0` inversion).
 */
export function computeDynamicHourlySoundingLapseCPerKm(
  levels: readonly SoundingLevel[] | undefined,
  surfaceTempC: number,
  surfaceElevM: number,
  fallbackLapseCPerKm: number
): number {
  if (!levels || levels.length === 0 || !Number.isFinite(surfaceTempC)) {
    return fallbackLapseCPerKm;
  }

  const above = levels
    .filter(
      (lv) =>
        lv &&
        Number.isFinite(lv.altitudeM) &&
        Number.isFinite(lv.temperature) &&
        lv.altitudeM >= surfaceElevM + 250 &&
        lv.altitudeM <= surfaceElevM + 2400
    )
    .sort((a, b) => a.altitudeM - b.altitudeM);

  if (above.length === 0) {
    return fallbackLapseCPerKm;
  }

  // Prefer a mid-lower tropospheric node ~600..1600 m above surface (e.g. 925/850 hPa for plain, 700 hPa for summit)
  const targetNode =
    above.find((lv) => lv.altitudeM - surfaceElevM >= 550 && lv.altitudeM - surfaceElevM <= 1700) ??
    above[0];

  const dzKm = (targetNode.altitudeM - surfaceElevM) / 1000;
  if (dzKm < 0.25) return fallbackLapseCPerKm;

  const rawLapse = (surfaceTempC - targetNode.temperature) / dzKm;
  if (!Number.isFinite(rawLapse)) return fallbackLapseCPerKm;

  return Number(clampLocal(rawLapse, -8.0, 9.8).toFixed(2));
}
