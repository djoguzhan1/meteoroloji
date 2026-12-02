/**
 * ATMOS v5 — Faz D: Kotaya Uyumlu Kademeli Ön-Isıtıcı (`TOP16` / `ALL_81`)
 * ve 0-Kota 81-İl Saatlik MGM L4 Kalman Toplayıcı (`lib/prewarm-engine.ts`)
 *
 * NOTE: Server-only runtime module. Must NEVER be imported by `components/**` or `context/**` (`RED-05`).
 */

import { fetchBursaObservationMesh } from "./bursa-mesh";
import { isCloudKvEnabled } from "./cloud-kv";
import { sanitizeTextForLogs } from "./open-meteo-client";
import { sanitizeBursaMeshToStrictTr16 } from "./provinces/bursa-vault-guard";
import {
  getTrCatalogEntryById,
  getTrProvinceCenterEntry
} from "./provinces/catalog-1102";
import type { ProvinceEngineSpec } from "./provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "./provinces/geo-adm1-resolver";
import { resolveTwoTierStationElevationM } from "./provinces/mgm-dem-repair";
import { fetchProvinceMgmMesh } from "./provinces/mgm-national-live";
import {
  loadProvinceSpec,
  NON_BURSA_PROVINCE_CODES
} from "./provinces/registry";
import type { ProvinceCode, TrProvinceCode } from "./provinces/types";
import {
  flushAllPendingSnapshotsSync,
  flushPendingSnapshotsToCloud,
  getWeatherSnapshotFromDisk,
  hydrateSnapshotShardFromCloud
} from "./snapshot-store";
import {
  flushAllPendingLedgersSync,
  flushPendingLedgersToCloud,
  hydrateLedgerShardFromCloud,
  type LedgerStationPoint,
  recordProvinceStationObservationsToLedger
} from "./state-ledger";
import {
  flushAllPendingBursaCryoLedgersSync,
  flushPendingBursaCryoLedgersToCloud,
  hydrateBursaCryoLedgerFromCloud,
  recordBursaCryoPrecipSample,
  recordBursaCryoSnowLineSample
} from "./bursa-cryosphere-ledger";
import { solveBursa3dSnowLineTomography } from "./bursa-cryosphere-tomography";
import { classifyBursaSynopticRegime } from "./topographic-cressman";
import {
  flushPendingSynopticWritesToCloud,
  type SynopticStreamKind
} from "./synoptic-cube";
import { dewPointMagnus } from "./thermo-cape";
import { fetchMultiModelBundle, fetchWeatherBundle } from "./weather";
import {
  computeSolarElevationDeg,
  DEFAULT_LOCATION
} from "./weather-client";
import type { DataFreshnessMeta, GeoLocation } from "./weather-types";

export type WarmTier = "TOP16" | "ALL_81";
export type WarmMode = "synoptic" | "mgm-l4";

/**
 * Ücretsiz katman varsayılanı (`TOP16`): Türkiye'nin en yoğun 16 büyük ili.
 * Faz B ayrıştırılmış sinoptik küp TTL'leriyle günde ~6.264 Open-Meteo birimi (< 10.000/gün limit) tüketir.
 */
export const TOP16_PROVINCE_CODES: readonly TrProvinceCode[] = Object.freeze([
  "TR-16", // Bursa (WMO 17116 kanonik kilit)
  "TR-34", // İstanbul
  "TR-06", // Ankara
  "TR-35", // İzmir
  "TR-07", // Antalya
  "TR-01", // Adana
  "TR-61", // Trabzon
  "TR-25", // Erzurum
  "TR-42", // Konya
  "TR-27", // Gaziantep
  "TR-55", // Samsun
  "TR-41", // Kocaeli
  "TR-33", // Mersin
  "TR-21", // Diyarbakır
  "TR-38", // Kayseri
  "TR-26" // Eskişehir
]);

/**
 * `ALL_81` ticari katmanında 81 il merkezine ek olarak ön-ısıtılan 5 ana kayak zirvesi (`81 + 5 = 86` hedef).
 */
export const MAJOR_SKI_SUMMIT_IDS: readonly string[] = Object.freeze([
  "bursa-uludag-tr",
  "tr-38-erciyes-zirve",
  "tr-25-palandoken-zirve",
  "tr-14-kartalkaya",
  "tr-41-kartepe-zirve"
]);

/**
 * Tüm 81 Türkiye ili (`TR-16` Bursa ilk sırada, ardından 80 ulusal il plaka sırasıyla).
 */
export const ALL_81_PROVINCE_CODES: readonly TrProvinceCode[] = Object.freeze([
  "TR-16",
  ...NON_BURSA_PROVINCE_CODES
]);

export interface WarmBatchSlice<T> {
  totalItems: number;
  totalBatches: number;
  batchIndex: number;
  batchSize: number;
  slice: T[];
}

export interface SynopticPrewarmOptions {
  tier?: WarmTier | string | null;
  batchIndex?: number;
  batchSize?: number;
  concurrency?: number;
  deriveModels?: boolean;
  forceSynopticStreams?: ReadonlyArray<SynopticStreamKind>;
}

export interface SynopticPrewarmTargetResult {
  id: string;
  name: string;
  provinceCode: ProvinceCode;
  ok: boolean;
  freshnessStatus?: DataFreshnessMeta["status"];
  sourceTier?: DataFreshnessMeta["sourceTier"];
  modelsDerived: boolean;
  durationMs: number;
  error?: string;
}

export interface SynopticPrewarmBatchReport {
  mode: "synoptic";
  tier: WarmTier;
  batchIndex: number;
  batchSize: number;
  totalTargets: number;
  totalBatches: number;
  processed: number;
  succeeded: number;
  failed: number;
  cloudFlushed: {
    snapshots: number;
    ledgers: number;
    synoptic: number;
  };
  durationMs: number;
  results: SynopticPrewarmTargetResult[];
}

export interface MgmL4HarvestOptions {
  batchIndex?: number;
  batchSize?: number;
  concurrency?: number;
  nowMs?: number;
}

export interface MgmL4ProvinceHarvestResult {
  provinceCode: TrProvinceCode;
  ok: boolean;
  acceptedMeshCount: number;
  stationsRecorded: number;
  durationMs: number;
  error?: string;
}

export interface MgmL4HarvestBatchReport {
  mode: "mgm-l4";
  batchIndex: number;
  batchSize: number;
  totalProvinces: number;
  totalBatches: number;
  processed: number;
  succeeded: number;
  failed: number;
  stationsRecorded: number;
  ledgersFlushed: number;
  durationMs: number;
  results: MgmL4ProvinceHarvestResult[];
}

export function resolveWarmTier(explicit?: string | null): WarmTier {
  const normExplicit = explicit?.trim().toUpperCase();
  if (normExplicit === "ALL_81") return "ALL_81";
  if (normExplicit === "TOP16") return "TOP16";

  const envTier =
    typeof process !== "undefined" && process.env?.ATMOS_WARM_TIER
      ? process.env.ATMOS_WARM_TIER.trim().toUpperCase()
      : "";
  if (envTier === "ALL_81") return "ALL_81";
  return "TOP16";
}

function buildCanonicalProvinceCenterTarget(
  provinceCode: TrProvinceCode
): GeoLocation {
  if (provinceCode === "TR-16") {
    return {
      ...DEFAULT_LOCATION,
      id: "bursa-tr",
      name: "Bursa",
      admin1: "Osmangazi · Merkez (WMO 17116)",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100,
      timezone: "Europe/Istanbul"
    };
  }

  const entry = getTrProvinceCenterEntry(provinceCode);
  if (!entry) {
    throw new Error(
      `[ATMOS-PREWARM] Katalogda il merkezi bulunamadı: ${provinceCode}`
    );
  }

  return {
    id: entry.id,
    name: entry.name,
    admin1: entry.provinceName,
    provinceCode: entry.provinceCode,
    country: "Türkiye",
    countryCode: "TR",
    lat: entry.lat,
    lon: entry.lon,
    elevation: entry.elevationM,
    timezone: "Europe/Istanbul"
  };
}

function buildSkiSummitTarget(summitId: string): GeoLocation {
  const entry = getTrCatalogEntryById(summitId);
  if (!entry) {
    throw new Error(
      `[ATMOS-PREWARM] Katalogda kayak zirvesi bulunamadı: ${summitId}`
    );
  }

  return {
    id: entry.id,
    name: entry.name,
    admin1: entry.provinceName,
    district: entry.name,
    provinceCode: entry.provinceCode,
    country: "Türkiye",
    countryCode: "TR",
    lat: entry.lat,
    lon: entry.lon,
    elevation: entry.elevationM,
    timezone: "Europe/Istanbul"
  };
}

export function buildWarmTargets(tier: WarmTier): GeoLocation[] {
  if (tier === "TOP16") {
    return TOP16_PROVINCE_CODES.map(buildCanonicalProvinceCenterTarget);
  }

  const centers = ALL_81_PROVINCE_CODES.map(buildCanonicalProvinceCenterTarget);
  const summits = MAJOR_SKI_SUMMIT_IDS.map(buildSkiSummitTarget);
  return [...centers, ...summits];
}

export function sliceWarmBatch<T>(
  items: readonly T[],
  batchIndex: number,
  batchSize: number
): WarmBatchSlice<T> {
  const safeBatchSize =
    Number.isFinite(batchSize) && Math.floor(batchSize) >= 1
      ? Math.floor(batchSize)
      : 1;
  const totalItems = items.length;
  const totalBatches =
    totalItems === 0 ? 0 : Math.ceil(totalItems / safeBatchSize);
  const safeBatchIndex = Number.isFinite(batchIndex)
    ? Math.floor(batchIndex)
    : -1;

  if (safeBatchIndex < 0 || safeBatchIndex >= totalBatches) {
    return {
      totalItems,
      totalBatches,
      batchIndex: safeBatchIndex,
      batchSize: safeBatchSize,
      slice: []
    };
  }

  const start = safeBatchIndex * safeBatchSize;
  return {
    totalItems,
    totalBatches,
    batchIndex: safeBatchIndex,
    batchSize: safeBatchSize,
    slice: items.slice(start, start + safeBatchSize)
  };
}

function clampInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function formatSafeError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "Bilinmeyen ön-ısıtma hatası";
  let cleaned = sanitizeTextForLogs(raw);
  if (typeof process !== "undefined" && process.env) {
    for (const secretKey of [
      "CRON_SECRET",
      "UPSTASH_REDIS_REST_TOKEN",
      "KV_REST_API_TOKEN",
      "KV_REST_API_READ_ONLY_TOKEN"
    ]) {
      const secretVal = process.env[secretKey]?.trim();
      if (secretVal && secretVal.length >= 4 && cleaned.includes(secretVal)) {
        cleaned = cleaned.split(secretVal).join("***");
      }
    }
  }
  return cleaned.slice(0, 220);
}

async function runWithConcurrency<TItem, TResult>(
  items: readonly TItem[],
  concurrency: number,
  worker: (item: TItem, index: number) => Promise<TResult>
): Promise<TResult[]> {
  if (items.length === 0) return [];
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<TResult>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}

const pointInProvinceHook = (
  lat: number,
  lon: number,
  expectedCode: TrProvinceCode
): boolean => resolveProvinceCode({ lat, lon }).provinceCode === expectedCode;

const demElevationHook = (
  istNo: number,
  merkezId: number,
  rawElevM: number
): number => {
  const resolved = resolveTwoTierStationElevationM({
    sondurumIstNo: istNo,
    merkezId,
    rawElevM
  });
  return resolved.elevationM > 0 ? resolved.elevationM : -1;
};

/**
 * Track 1 (`mode=synoptic`):
 * Kademeli olarak sinoptik küpü (`syn:*`), L3 bulut kasasını (`weather` + 0-kota türetilmiş `models`)
 * ve L4 Kalman defterini ön-ısıtır.
 */
export async function runSynopticPrewarmBatch(
  opts?: SynopticPrewarmOptions
): Promise<SynopticPrewarmBatchReport> {
  const startedAt = Date.now();
  const tier = resolveWarmTier(opts?.tier);
  const targets = buildWarmTargets(tier);
  const batchSize = clampInt(opts?.batchSize, 4, 1, 86);
  const batchIndex =
    opts?.batchIndex !== undefined && Number.isFinite(opts.batchIndex)
      ? Math.floor(opts.batchIndex)
      : 0;
  const concurrency = clampInt(opts?.concurrency, 2, 1, 6);
  const deriveModels = opts?.deriveModels !== false;

  const batch = sliceWarmBatch(targets, batchIndex, batchSize);

  const results = await runWithConcurrency(
    batch.slice,
    concurrency,
    async (loc): Promise<SynopticPrewarmTargetResult> => {
      const itemStart = Date.now();
      const provinceCode: ProvinceCode =
        (loc.provinceCode as ProvinceCode | undefined) ?? "GLOBAL";
      try {
        const bundle = await fetchWeatherBundle(loc, {
          forceFreshUpstream: true,
          ...(opts?.forceSynopticStreams && opts.forceSynopticStreams.length > 0
            ? { forceSynopticStreams: opts.forceSynopticStreams }
            : {})
        });

        let modelsDerived = false;
        if (deriveModels) {
          await fetchMultiModelBundle(loc);
          modelsDerived = true;
        }

        return {
          id: loc.id || `${loc.lat.toFixed(4)}_${loc.lon.toFixed(4)}`,
          name: loc.name,
          provinceCode,
          ok: true,
          freshnessStatus: bundle.freshness?.status ?? "live",
          sourceTier: bundle.freshness?.sourceTier ?? "live",
          modelsDerived,
          durationMs: Date.now() - itemStart
        };
      } catch (err) {
        return {
          id: loc.id || `${loc.lat.toFixed(4)}_${loc.lon.toFixed(4)}`,
          name: loc.name,
          provinceCode,
          ok: false,
          modelsDerived: false,
          durationMs: Date.now() - itemStart,
          error: formatSafeError(err)
        };
      }
    }
  );

  flushAllPendingSnapshotsSync();
  flushAllPendingLedgersSync();
  flushAllPendingBursaCryoLedgersSync();

  const [snapSettled, ledgerSettled, synSettled] = await Promise.allSettled([
    flushPendingSnapshotsToCloud(),
    flushPendingLedgersToCloud(),
    flushPendingSynopticWritesToCloud(),
    flushPendingBursaCryoLedgersToCloud()
  ]);

  const snapshotsFlushed =
    snapSettled.status === "fulfilled" ? snapSettled.value : 0;
  const ledgersFlushed =
    ledgerSettled.status === "fulfilled" ? ledgerSettled.value : 0;
  const synopticFlushed =
    synSettled.status === "fulfilled" ? synSettled.value : 0;

  let succeeded = 0;
  let failed = 0;
  for (const r of results) {
    if (r.ok) succeeded += 1;
    else failed += 1;
  }

  return {
    mode: "synoptic",
    tier,
    batchIndex: batch.batchIndex,
    batchSize: batch.batchSize,
    totalTargets: batch.totalItems,
    totalBatches: batch.totalBatches,
    processed: results.length,
    succeeded,
    failed,
    cloudFlushed: {
      snapshots: snapshotsFlushed,
      ledgers: ledgersFlushed,
      synoptic: synopticFlushed
    },
    durationMs: Date.now() - startedAt,
    results
  };
}

/**
 * Track 2 (`mode=mgm-l4`, **0 Open-Meteo kotası!**):
 * 81 ilin canlı MGM gözlem ağını saatlik tarayarak kalıcı Bulut L4 Kalman defterine
 * (`atmos:v5:ledger:bursa-tr16` ve `atmos:v5:ledger:TR-XX`) yazar.
 * `atmos:v5:ledger:bursa-tr16-dist` kovanına asla dokunmaz.
 */
export async function runMgmL4HarvestBatch(
  opts?: MgmL4HarvestOptions
): Promise<MgmL4HarvestBatchReport> {
  const startedAt = Date.now();
  const harvestNowMs =
    opts?.nowMs !== undefined && Number.isFinite(opts.nowMs)
      ? opts.nowMs
      : Date.now();
  const batchSize = clampInt(opts?.batchSize, 27, 1, 81);
  const batchIndex =
    opts?.batchIndex !== undefined && Number.isFinite(opts.batchIndex)
      ? Math.floor(opts.batchIndex)
      : 0;
  const concurrency = clampInt(opts?.concurrency, 6, 1, 12);

  const batch = sliceWarmBatch(ALL_81_PROVINCE_CODES, batchIndex, batchSize);

  const results = await runWithConcurrency(
    batch.slice,
    concurrency,
    async (provinceCode): Promise<MgmL4ProvinceHarvestResult> => {
      const itemStart = Date.now();
      try {
        if (provinceCode === "TR-16") {
          if (isCloudKvEnabled()) {
            await Promise.all([
              hydrateLedgerShardFromCloud("TR-16", {
                includeBursaDistrict: false
              }),
              hydrateSnapshotShardFromCloud("TR-16"),
              hydrateBursaCryoLedgerFromCloud("canonical")
            ]);
          }

          // Frozen `lib/bursa-mesh.ts` fetches live MGM/METAR/PWS (0 Open-Meteo calls)
          // and internally records strict TR-16 Tier-1/2 stations to canonical Bursa L4 ledger.
          const rawBursaMesh = await fetchBursaObservationMesh(
            DEFAULT_LOCATION.lat,
            DEFAULT_LOCATION.lon,
            { referenceElevationM: DEFAULT_LOCATION.elevation ?? 100 }
          );
          const strictMesh = sanitizeBursaMeshToStrictTr16(
            rawBursaMesh,
            (lat, lon) => resolveProvinceCode({ lat, lon }).provinceCode
          );
          const stationsRecorded = strictMesh.stations.filter(
            (s) =>
              s.qcWeight > 0 &&
              s.station.tier <= 2 &&
              s.tempC !== null &&
              Number.isFinite(s.tempC) &&
              s.station.barrierGroup !== "YENISEHIR_BASIN" &&
              Number.isFinite(Date.parse(s.observedAtIso))
          ).length;

          // Track 2 L4 Cryo Learning: pair live Bursa 19-station MGM mesh with cached v6.3 L3 forecast
          // so `flushPendingBursaCryoLedgersToCloud()` actively learns precipitation & snow-line bias hourly.
          const l3Snap = getWeatherSnapshotFromDisk(
            DEFAULT_LOCATION.lat,
            DEFAULT_LOCATION.lon,
            harvestNowMs,
            {
              provinceCode: "TR-16",
              elevationM: DEFAULT_LOCATION.elevation ?? 100,
              id: "bursa-tr"
            }
          );
          const l3Hourly = l3Snap?.bundle?.hourly;
          const isV63Snap = l3Snap?.bundle?.cryosphere?.version === "6.3";
          if (l3Snap && isV63Snap && Array.isArray(l3Hourly) && l3Hourly.length > 0) {
            const offsetSec = Number.isFinite(l3Snap.bundle.utcOffsetSeconds)
              ? l3Snap.bundle.utcOffsetSeconds
              : 10800;
            const localHourIso = new Date(
              Math.floor(harvestNowMs / 3_600_000) * 3_600_000 + offsetSec * 1000
            )
              .toISOString()
              .slice(0, 13) + ":00";
            // Exact local-hour alignment only (never fall back to l3Hourly[0] on stale/mismatched snapshots)
            const matchedHourIdx = l3Hourly.findIndex(
              (h) => h.time.slice(0, 16) === localHourIso
            );
            const matchedHour = matchedHourIdx >= 0 ? l3Hourly[matchedHourIdx] : null;
            const utcHourKey =
              new Date(Math.floor(harvestNowMs / 3_600_000) * 3_600_000)
                .toISOString()
                .slice(0, 13) + ":00";

            const ovaGauges = strictMesh.stations.filter(
              (s) =>
                s.qcWeight > 0.25 &&
                s.station.tier <= 2 &&
                s.station.barrierGroup === "BURSA_OVA"
            );
            const gaugePool =
              ovaGauges.length > 0
                ? ovaGauges
                : strictMesh.stations.filter(
                    (s) => s.qcWeight > 0.25 && s.station.barrierGroup !== "YENISEHIR_BASIN"
                  );

            if (gaugePool.length > 0 && matchedHour) {
              let gW = 0;
              let gP = 0;
              for (const g of gaugePool) {
                // Skip gauges with missing/null precipitation sensors (never coerce null -> 0 mm/h)
                const pRate =
                  g.precip1HrMm !== null && Number.isFinite(g.precip1HrMm)
                    ? g.precip1HrMm
                    : g.precip10MinMm !== null && Number.isFinite(g.precip10MinMm)
                      ? g.precip10MinMm * 6
                      : null;
                if (pRate === null) continue;
                const w =
                  g.station.id === "17116" || g.station.id === "WMO_17116"
                    ? g.qcWeight * 2.0
                    : g.qcWeight;
                gP += Math.max(0, pRate) * w;
                gW += w;
              }

              if (gW > 0) {
                const gaugeMmHr = Number((gP / gW).toFixed(2));
                const localDate = new Date(harvestNowMs + offsetSec * 1000);
                const regime = classifyBursaSynopticRegime({
                  windDir10mDeg: matchedHour.windDirection ?? 0,
                  windSpeed10mKt: (matchedHour.windSpeed ?? 0) * 0.539957,
                  pressureMslHpa: matchedHour.pressure ?? 1015,
                  cloudCoverPct: matchedHour.cloudCover ?? 50,
                  localHour: localDate.getUTCHours(),
                  month: localDate.getUTCMonth() + 1
                });

                // Undo any previously applied L4 Cryo bias on leadHour < 24 to prevent recursive bias wind-up
                const rawMatchedPredMm = Math.max(0, matchedHour.precipitation ?? 0);
                const l4Meta = l3Snap.bundle.cryosphere?.l4Cryo;
                const appliedBiasFactor =
                  l4Meta?.precipBiasActive &&
                  Number.isFinite(l4Meta.precipBiasMultiplier) &&
                  l4Meta.precipBiasMultiplier > 0.5 &&
                  matchedHourIdx < 24
                    ? 1 + (l4Meta.precipBiasMultiplier - 1) * Math.exp(-matchedHourIdx / 18)
                    : 1;
                const preCryoPredictedMmHr =
                  appliedBiasFactor > 0.5
                    ? Number((rawMatchedPredMm / appliedBiasFactor).toFixed(2))
                    : rawMatchedPredMm;

                recordBursaCryoPrecipSample("canonical", {
                  locKey: "bursa-tr",
                  utcHourKey,
                  observedAtMs: harvestNowMs,
                  regime,
                  gaugeMmHr,
                  predictedMmHr: preCryoPredictedMmHr
                });
              }

              const modelSnowLineM =
                typeof matchedHour.snowLineElevationM === "number" &&
                Number.isFinite(matchedHour.snowLineElevationM)
                  ? matchedHour.snowLineElevationM
                  : null;
              const tomo = solveBursa3dSnowLineTomography({
                meshStations: strictMesh.stations,
                metarObservations: [],
                liveSnowRows: [],
                modelBaselineSnowLineM: modelSnowLineM
              });
              if (
                tomo.hasActivePrecipBracket &&
                tomo.observedSnowLineM !== null &&
                modelSnowLineM !== null
              ) {
                recordBursaCryoSnowLineSample("canonical", {
                  locKey: "bursa-tr",
                  utcHourKey,
                  observedAtMs: harvestNowMs,
                  observedSnowLineM: tomo.observedSnowLineM,
                  predictedSnowLineM: modelSnowLineM
                });
              }
            }
          }

          return {
            provinceCode: "TR-16",
            ok: true,
            acceptedMeshCount: strictMesh.acceptedCount,
            stationsRecorded,
            durationMs: Date.now() - itemStart
          };
        }

        const [, loadedSpec] = await Promise.all([
          isCloudKvEnabled()
            ? hydrateLedgerShardFromCloud(provinceCode)
            : Promise.resolve(false),
          loadProvinceSpec(provinceCode)
        ]);
        const provinceSpec = loadedSpec as ProvinceEngineSpec | null;
        const centerEntry = getTrProvinceCenterEntry(provinceCode);
        const targetLat =
          centerEntry?.lat ?? provinceSpec?.primaryCenter.lat ?? 39.0;
        const targetLon =
          centerEntry?.lon ?? provinceSpec?.primaryCenter.lon ?? 35.0;
        const targetElevationM =
          centerEntry?.elevationM ??
          provinceSpec?.primaryCenter.demVerifiedElevationM ??
          100;

        const mesh = await fetchProvinceMgmMesh(provinceCode, {
          targetLat,
          targetLon,
          targetElevationM,
          pointInProvinceFn: pointInProvinceHook,
          demElevationResolver: demElevationHook,
          stationOverrides: provinceSpec?.stationOverrides,
          qcBounds: provinceSpec?.qcAndMosBounds,
          isNight:
            computeSolarElevationDeg(
              targetLat,
              targetLon,
              new Date(harvestNowMs)
            ) < -3,
          ...(opts?.nowMs !== undefined ? { nowMs: opts.nowMs } : {})
        });

        const ledgerPts: LedgerStationPoint[] = [];
        for (const obs of mesh.stations) {
          if (
            obs.qcWeight <= 0 ||
            obs.tempC === null ||
            !Number.isFinite(obs.tempC)
          ) {
            continue;
          }
          if (obs.station.provinceCode !== provinceCode) continue;

          const obsMs = Date.parse(obs.observedAtIso);
          const safeMs = Number.isFinite(obsMs) ? obsMs : harvestNowMs;
          const hourUtcKey =
            new Date(Math.floor(safeMs / 3600_000) * 3600_000)
              .toISOString()
              .slice(0, 13) + ":00";
          const stId =
            obs.station.sondurumIstNo > 0
              ? `MGM_${obs.station.sondurumIstNo}`
              : `MGM_${obs.station.merkezId}`;
          const rhVal =
            obs.relHumidityPct !== null && Number.isFinite(obs.relHumidityPct)
              ? obs.relHumidityPct
              : 65;
          const dewVal =
            obs.dewPointC !== null && Number.isFinite(obs.dewPointC)
              ? obs.dewPointC
              : dewPointMagnus(obs.tempC, rhVal);
          const pHr =
            obs.precip1HrMm ??
            (obs.precip10MinMm !== null ? obs.precip10MinMm * 6 : 0);

          ledgerPts.push({
            stationId: stId,
            utcHourKey: hourUtcKey,
            observedAtMs: safeMs,
            lat: obs.station.lat,
            lon: obs.station.lon,
            elevationM: obs.station.elevationM,
            tempC: obs.tempC,
            dewPointC: Number.isFinite(dewVal)
              ? Number(dewVal.toFixed(1))
              : null,
            pressureMslHpa: obs.pressureMslHpa,
            windSpeedKmh:
              obs.windSpeedKt !== null && Number.isFinite(obs.windSpeedKt)
                ? Number((obs.windSpeedKt * 1.852).toFixed(1))
                : null,
            windDirDeg: obs.windDirDeg,
            precipMmHr: Math.max(0, Number((pHr ?? 0).toFixed(2))),
            hasPrecip: obs.isPrecipitating || (pHr ?? 0) >= 0.1
          });
        }

        if (ledgerPts.length > 0) {
          recordProvinceStationObservationsToLedger(provinceCode, ledgerPts);
        }

        return {
          provinceCode,
          ok: true,
          acceptedMeshCount: mesh.acceptedCount,
          stationsRecorded: ledgerPts.length,
          durationMs: Date.now() - itemStart
        };
      } catch (err) {
        return {
          provinceCode,
          ok: false,
          acceptedMeshCount: 0,
          stationsRecorded: 0,
          durationMs: Date.now() - itemStart,
          error: formatSafeError(err)
        };
      }
    }
  );

  flushAllPendingLedgersSync();
  flushAllPendingBursaCryoLedgersSync();
  const [ledgersFlushed] = await Promise.all([
    flushPendingLedgersToCloud().catch(() => 0),
    flushPendingBursaCryoLedgersToCloud().catch(() => 0)
  ]);

  let succeeded = 0;
  let failed = 0;
  let totalStationsRecorded = 0;
  for (const r of results) {
    if (r.ok) succeeded += 1;
    else failed += 1;
    totalStationsRecorded += r.stationsRecorded;
  }

  return {
    mode: "mgm-l4",
    batchIndex: batch.batchIndex,
    batchSize: batch.batchSize,
    totalProvinces: batch.totalItems,
    totalBatches: batch.totalBatches,
    processed: results.length,
    succeeded,
    failed,
    stationsRecorded: totalStationsRecorded,
    ledgersFlushed,
    durationMs: Date.now() - startedAt,
    results
  };
}
