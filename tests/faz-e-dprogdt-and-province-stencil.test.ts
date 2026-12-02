import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CloudKvBatchWriteItem,
  type CloudKvTransport,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import { resetMetarCacheForTests } from "../lib/metar-verify";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "../lib/model-registry";
import {
  getOpenMeteoCircuitRemainingMs,
  resetOpenMeteoClientForTests
} from "../lib/open-meteo-client";
import { TOP16_PROVINCE_CODES } from "../lib/prewarm-engine";
import { resetMgmNationalCachesForTests } from "../lib/provinces/mgm-national-live";
import {
  applyProvinceStencilPhysicsRefinement,
  buildProvinceStencilQueryCoords,
  fetchProvince9PointStencil,
  isProvinceStencilEnabledForCode,
  resetProvinceStencilCacheForTests,
  resolveProvinceStencilMode,
  TOP7_OROGRAPHIC_STENCIL_PROVINCES
} from "../lib/provinces/province-stencil";
import {
  loadProvinceSpec,
  NON_BURSA_PROVINCE_CODES
} from "../lib/provinces/registry";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  estimatePreBimodalDProgDtTrendC,
  type LaggedModelSeries
} from "../lib/run-consistency";
import {
  evictSnapshotMemoryForTests,
  flushPendingSnapshotsToCloud,
  resetSnapshotStoreForTests
} from "../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  flushPendingLedgersToCloud,
  resetStateLedgerForTests
} from "../lib/state-ledger";
import {
  buildSynopticStreamKey,
  evictSynopticCubeRamForTests,
  flushPendingSynopticWritesToCloud,
  resetSynopticCubeForTests
} from "../lib/synoptic-cube";
import { DEFAULT_LOCATION } from "../lib/weather-client";
import type { GeoLocation } from "../lib/weather-types";
import {
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../lib/weather";

function createInMemoryCloudKv() {
  const store = new Map<string, { value: string; ttlSeconds: number }>();

  const transport: CloudKvTransport = {
    async get(key: string) {
      return store.get(key)?.value ?? null;
    },
    async set(key: string, encodedValue: string, ttlSeconds: number) {
      store.set(key, { value: encodedValue, ttlSeconds });
      return true;
    },
    async mget(keys: string[]) {
      return keys.map((k) => store.get(k)?.value ?? null);
    },
    async mset(entries: CloudKvBatchWriteItem[]) {
      for (const item of entries) {
        store.set(item.key, {
          value: item.encodedValue,
          ttlSeconds: item.ttlSeconds
        });
      }
      return entries.length;
    }
  };

  return { store, transport };
}

interface FazEMockOptions {
  nowUtcMs: number;
  baseTempC?: number;
  basePrecipMmHr?: number;
  /** R0 - R-1 lagged delta (°C) injected into previous-runs-api */
  laggedDeltaC?: number;
  /** Enable 65/35 bimodal ensemble split (+4°C warm cluster / -4°C cold cluster) */
  bimodalSplit?: boolean;
  /** Precipitation (mm/h) injected into all 9 province-stencil points */
  stencilPrecipMmHr?: number;
  /** 850 hPa RH (%) injected into province-stencil points */
  stencilRh850Pct?: number;
  /** Force HTTP 503 only on 9-point province-stencil requests */
  failProvinceStencil503?: boolean;
  /** Force HTTP 503 on all Open-Meteo endpoints */
  failAllOpenMeteo?: boolean;
  /** Record raw URLs of 9-point province-stencil requests */
  provinceStencilUrls?: string[];
}

function buildFazEMockFetch(opts: FazEMockOptions) {
  const baseFloorUtcMs = Math.floor(opts.nowUtcMs / 3600_000) * 3600_000;
  const obsSec = Math.floor(opts.nowUtcMs / 1000);
  const baseT = opts.baseTempC ?? 10.0;
  const baseP = opts.basePrecipMmHr ?? 0;
  const lagDelta = opts.laggedDeltaC ?? 0;
  const stencilP = opts.stencilPrecipMmHr ?? 0;
  const stencilRh = opts.stencilRh850Pct ?? 60;
  const trtOffsetMs = 3 * 3600_000;

  const localTimes: string[] = [];
  const utcTimes: string[] = [];
  for (let h = -72; h < 384; h++) {
    const uMs = baseFloorUtcMs + h * 3600_000;
    utcTimes.push(new Date(uMs).toISOString().slice(0, 16));
    if (h >= 0) {
      localTimes.push(new Date(uMs + trtOffsetMs).toISOString().slice(0, 16));
    }
  }
  const ensUtcTimes = utcTimes.filter((_, idx) => idx >= 72);
  const dailyDates = Array.from(
    new Set(localTimes.map((t) => t.slice(0, 10)))
  ).slice(0, 16);

  return vi.fn(async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);

    if (parsed.hostname.includes("rainviewer.com")) {
      return new Response(
        JSON.stringify({
          host: "https://tilecache.rainviewer.com",
          generated: obsSec,
          radar: { past: [], nowcast: [] }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (
      parsed.hostname.includes("opensensemap.org") ||
      parsed.hostname.includes("aviationweather.gov") ||
      parsed.hostname.includes("servis.mgm.gov.tr")
    ) {
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (
      opts.failAllOpenMeteo &&
      parsed.hostname.endsWith(".open-meteo.com")
    ) {
      return new Response("Upstream 503", { status: 503 });
    }

    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: 13.5 },
          hourly: {
            time: ensUtcTimes.slice(0, 96),
            sea_surface_temperature: Array.from({ length: 96 }, () => 13.5)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 20,
            pm2_5: 7.0,
            pm10: 13.0,
            ozone: 40,
            nitrogen_dioxide: 8.5,
            sulphur_dioxide: 2.0,
            dust: 3.0
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      const lTimes = ensUtcTimes.slice(0, 360);
      const hourly: Record<string, unknown> = { time: lTimes };
      for (const k of CORE_MODEL_KEYS) {
        const apiId = CORE_MODEL_META[k].apiModel;
        hourly[`temperature_2m_${apiId}`] = lTimes.map(() => baseT);
        hourly[`temperature_2m_previous_day1_${apiId}`] = lTimes.map(
          () => Number((baseT - lagDelta).toFixed(2))
        );
        hourly[`temperature_2m_previous_day2_${apiId}`] = lTimes.map(
          () => Number((baseT - 1.5 * lagDelta).toFixed(2))
        );
        hourly[`temperature_2m_previous_day3_${apiId}`] = lTimes.map(
          () => Number((baseT - 1.8 * lagDelta).toFixed(2))
        );
        hourly[`precipitation_${apiId}`] = lTimes.map(() => baseP);
        hourly[`precipitation_previous_day1_${apiId}`] = lTimes.map(
          () => baseP
        );
      }
      return new Response(JSON.stringify({ hourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      if (parsed.searchParams.has("daily")) {
        const subDates = Array.from({ length: 31 }, (_, d) =>
          new Date(baseFloorUtcMs + d * 86_400_000).toISOString().slice(0, 10)
        );
        const daily: Record<string, unknown> = { time: subDates };
        for (let m = 1; m <= 10; m++) {
          const tag = String(m).padStart(2, "0");
          daily[`temperature_2m_max_gfs_seamless_member${tag}`] = subDates.map(
            () => baseT + 4
          );
          daily[`temperature_2m_min_gfs_seamless_member${tag}`] = subDates.map(
            () => baseT - 4
          );
          daily[`precipitation_sum_gfs_seamless_member${tag}`] = subDates.map(
            () => baseP * 6
          );
        }
        return new Response(JSON.stringify({ daily }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      // 20 ensemble members: when bimodalSplit=true -> 13 warm (+4.2°C) vs 7 cold (-4.2°C) (65/35 split)
      const ensHourly: Record<string, unknown> = { time: ensUtcTimes };
      for (let m = 1; m <= 20; m++) {
        const suffix = `ecmwf_aifs025_member${String(m).padStart(2, "0")}`;
        const memberTemp = opts.bimodalSplit
          ? m <= 13
            ? baseT + 4.2 + (m % 3) * 0.08
            : baseT - 4.2 - (m % 3) * 0.08
          : baseT + (m - 10) * 0.1;
        ensHourly[`temperature_2m_${suffix}`] = ensUtcTimes.map(() =>
          Number(memberTemp.toFixed(2))
        );
        ensHourly[`precipitation_${suffix}`] = ensUtcTimes.map(() => baseP);
        ensHourly[`wind_gusts_10m_${suffix}`] = ensUtcTimes.map(() => 20);
        ensHourly[`cape_${suffix}`] = ensUtcTimes.map(() => 30);
      }
      return new Response(JSON.stringify({ hourly: ensHourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("api.open-meteo.com")) {
      const latParam = parsed.searchParams.get("latitude") ?? "40.0";

      // 9-point stencil request (Bursa stencil starts at 40.2308; non-Bursa provinces use province-stencil)
      if (latParam.includes(",")) {
        const isProvinceStencil = !latParam.startsWith("40.23");
        if (isProvinceStencil) {
          opts.provinceStencilUrls?.push(rawUrl);
          if (opts.failProvinceStencil503) {
            return new Response("Stencil 503", { status: 503 });
          }
        }
        const count = latParam.split(",").length;
        const sTimes = ensUtcTimes.slice(0, 192);
        const arr = Array.from({ length: count }, (_, idx) => ({
          hourly: {
            time: sTimes,
            temperature_2m: sTimes.map(() => Number((baseT - idx * 0.2).toFixed(2))),
            precipitation: sTimes.map(() => stencilP),
            relative_humidity_850hPa: sTimes.map(() => stencilRh),
            pressure_msl: sTimes.map(() => 1018),
            temperature_850hPa: sTimes.map(() => 3.5),
            wind_speed_850hPa: sTimes.map(() => 28),
            wind_direction_850hPa: sTimes.map(() => 25),
            geopotential_height_850hPa: sTimes.map(() => 1490),
            geopotential_height_500hPa: sTimes.map(() => 5600)
          }
        }));
        return new Response(JSON.stringify(arr), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (parsed.searchParams.has("models")) {
        const modelIds = [
          ...Object.values(CORE_MODEL_META).map((m) => m.apiModel),
          "ecmwf_ifs025",
          "icon_global"
        ];
        const hObj: Record<string, unknown> = { time: utcTimes };
        modelIds.forEach((mId) => {
          hObj[`temperature_2m_${mId}`] = utcTimes.map(() => baseT);
          hObj[`dew_point_2m_${mId}`] = utcTimes.map(() => baseT - 2.5);
          hObj[`precipitation_${mId}`] = utcTimes.map(() => baseP);
          hObj[`snowfall_${mId}`] = utcTimes.map(() => 0);
          hObj[`weather_code_${mId}`] = utcTimes.map(() =>
            baseP >= 0.2 ? 61 : 1
          );
          hObj[`wind_speed_10m_${mId}`] = utcTimes.map(() => 20);
          hObj[`wind_gusts_10m_${mId}`] = utcTimes.map(() => 30);
          hObj[`wind_direction_10m_${mId}`] = utcTimes.map(() => 20);
          hObj[`pressure_msl_${mId}`] = utcTimes.map(() => 1018);
          hObj[`cloud_cover_${mId}`] = utcTimes.map(() =>
            baseP > 0 ? 85 : 30
          );
          hObj[`shortwave_radiation_${mId}`] = utcTimes.map(() => 180);
          hObj[`temperature_850hPa_${mId}`] = utcTimes.map(() => 2.5);
          hObj[`temperature_700hPa_${mId}`] = utcTimes.map(() => -5.5);
          hObj[`wind_speed_850hPa_${mId}`] = utcTimes.map(() => 32);
          hObj[`wind_direction_850hPa_${mId}`] = utcTimes.map(() => 20);
          hObj[`wind_speed_700hPa_${mId}`] = utcTimes.map(() => 40);
          hObj[`wind_direction_700hPa_${mId}`] = utcTimes.map(() => 20);
          hObj[`cape_${mId}`] = utcTimes.map(() => 35);
          hObj[`lifted_index_${mId}`] = utcTimes.map(() => 1);
        });
        return new Response(
          JSON.stringify({
            timezone: "GMT",
            utc_offset_seconds: 0,
            hourly: hObj
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      const reqElev = Number(parsed.searchParams.get("elevation") ?? 100);
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => baseT),
        apparent_temperature: localTimes.map(() => baseT - 0.8),
        relative_humidity_2m: localTimes.map(() => (baseP > 0 ? 82 : 65)),
        dew_point_2m: localTimes.map(() => baseT - 2.5),
        pressure_msl: localTimes.map(() => 1018),
        cloud_cover: localTimes.map(() => (baseP > 0 ? 85 : 30)),
        shortwave_radiation: localTimes.map(() => 180),
        visibility: localTimes.map(() => 18000),
        uv_index: localTimes.map(() => 3),
        wind_speed_10m: localTimes.map(() => 20),
        wind_gusts_10m: localTimes.map(() => 30),
        wind_direction_10m: localTimes.map(() => 20),
        precipitation: localTimes.map(() => baseP),
        precipitation_probability: localTimes.map(() => (baseP > 0 ? 48 : 10)),
        rain: localTimes.map(() => baseP),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => (baseP >= 0.2 ? 61 : 1)),
        cape: localTimes.map(() => 35),
        lifted_index: localTimes.map(() => 1),
        convective_inhibition: localTimes.map(() => -10),
        freezing_level_height: localTimes.map(() => 2400)
      };
      for (const p of CANONICAL_PRESSURE_LEVELS_11P) {
        const alt = Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.1903)));
        hourlyObj[`temperature_${p}hPa`] = localTimes.map(
          () => baseT - (alt / 1000) * 6.0
        );
        hourlyObj[`relative_humidity_${p}hPa`] = localTimes.map(() => 65);
        hourlyObj[`wind_speed_${p}hPa`] = localTimes.map(() => 30);
        hourlyObj[`wind_direction_${p}hPa`] = localTimes.map(() => 20);
        hourlyObj[`geopotential_height_${p}hPa`] = localTimes.map(() => alt);
      }

      return new Response(
        JSON.stringify({
          latitude: Number(latParam),
          longitude: Number(parsed.searchParams.get("longitude") ?? 29.0),
          elevation: Number.isFinite(reqElev) ? reqElev : 100,
          timezone: "Europe/Istanbul",
          utc_offset_seconds: 10800,
          current: {
            time: localTimes[0],
            temperature_2m: baseT,
            apparent_temperature: baseT - 0.8,
            relative_humidity_2m: baseP > 0 ? 82 : 65,
            dew_point_2m: baseT - 2.5,
            pressure_msl: 1018,
            cloud_cover: baseP > 0 ? 85 : 30,
            wind_speed_10m: 20,
            wind_gusts_10m: 30,
            wind_direction_10m: 20,
            precipitation: baseP,
            rain: baseP,
            snowfall: 0,
            weather_code: baseP >= 0.2 ? 61 : 1,
            is_day: 1
          },
          minutely_15: {
            time: localTimes.slice(0, 24),
            temperature_2m: Array.from({ length: 24 }, () => baseT),
            precipitation: Array.from({ length: 24 }, () => baseP / 4),
            rain: Array.from({ length: 24 }, () => baseP / 4),
            snowfall: Array.from({ length: 24 }, () => 0),
            weather_code: Array.from({ length: 24 }, () =>
              baseP >= 0.2 ? 61 : 1
            ),
            wind_gusts_10m: Array.from({ length: 24 }, () => 30),
            lightning_potential: Array.from({ length: 24 }, () => 0),
            cape: Array.from({ length: 24 }, () => 35)
          },
          hourly: hourlyObj,
          daily: {
            time: dailyDates,
            weather_code: dailyDates.map(() => (baseP >= 0.2 ? 61 : 1)),
            temperature_2m_max: dailyDates.map(() => baseT + 4),
            temperature_2m_min: dailyDates.map(() => baseT - 4),
            apparent_temperature_max: dailyDates.map(() => baseT + 3),
            apparent_temperature_min: dailyDates.map(() => baseT - 5),
            precipitation_sum: dailyDates.map(() => baseP * 12),
            rain_sum: dailyDates.map(() => baseP * 12),
            snowfall_sum: dailyDates.map(() => 0),
            precipitation_probability_max: dailyDates.map(() =>
              baseP > 0 ? 55 : 10
            ),
            wind_speed_10m_max: dailyDates.map(() => 24),
            wind_gusts_10m_max: dailyDates.map(() => 34),
            wind_direction_10m_dominant: dailyDates.map(() => 20),
            uv_index_max: dailyDates.map(() => 4),
            sunrise: dailyDates.map((d) => `${d}T06:45`),
            sunset: dailyDates.map((d) => `${d}T18:10`)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("Not Found", { status: 404 });
  });
}

describe("ATMOS v5 Faz E — Gerçek dProgDtTrendC Momentum Bağlantısı & 80-İl 9-Nokta Mekânsal Küp", () => {
  let tmpDataDir: string;
  const savedEnv: Record<string, string | undefined> = {};
  const trackedEnvKeys = [
    "ATMOS_DATA_DIR",
    "ATMOS_SNAPSHOT_PATH",
    "ATMOS_LEDGER_PATH",
    "ATMOS_DISABLE_CLOUD_KV",
    "ATMOS_DISABLE_SYNOPTIC_CUBE",
    "ATMOS_PROVINCE_STENCIL_MODE",
    "OPEN_METEO_API_KEY",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN"
  ];

  beforeEach(() => {
    for (const k of trackedEnvKeys) {
      savedEnv[k] = process.env[k];
    }
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-faze-test-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    delete process.env.ATMOS_SNAPSHOT_PATH;
    delete process.env.ATMOS_LEDGER_PATH;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_DISABLE_SYNOPTIC_CUBE;
    delete process.env.ATMOS_PROVINCE_STENCIL_MODE;
    delete process.env.OPEN_METEO_API_KEY;
    process.env.UPSTASH_REDIS_REST_URL = "https://faz-e-mock.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "faz-e-mock-token";

    resetCloudKvForTests();
    resetOpenMeteoClientForTests();
    resetSynopticCubeForTests();
    resetProvinceStencilCacheForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    resetMetarCacheForTests();
    resetMgmNationalCachesForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetCloudKvForTests();
    resetOpenMeteoClientForTests();
    resetSynopticCubeForTests();
    resetProvinceStencilCacheForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    resetMetarCacheForTests();
    resetMgmNationalCachesForTests();

    for (const k of trackedEnvKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  it("1. estimatePreBimodalDProgDtTrendC Birim & Sınır Testi: ledgerDelta, utcTimeIndex hizalı laggedDelta, 0.65/0.35 birleşim, [-4,+4] sıkıştırma ve NaN güvenliği", () => {
    // 1) Yalnız priorRun1 (ledgerDelta)
    expect(
      estimatePreBimodalDProgDtTrendC({
        candidateTempC: 12.4,
        previousLockedTempC: 10.6,
        hourIndex: 60,
        laggedModels: []
      })
    ).toBe(1.8);

    // 2) Yalnız laggedModels (soğuk başlangıçta utcTimeIndex DST/UTC hizalı ağırlıklı ortalama)
    const utcMap = new Map<string, number>([["2026-12-05T18:00", 2]]);
    const lagged: LaggedModelSeries[] = [
      {
        modelKey: "ecmwfIfs", // rel = 1.28 * 1.3 = 1.664
        family: "ECMWF",
        utcTimeIndex: utcMap,
        initCycleUtcHour: 12,
        run0TempC: [99, 99, 8.0],
        runMinus1TempC: [99, 99, 10.0] // delta = -2.0
      },
      {
        modelKey: "gfs", // rel = 0.94 * 0.82 = 0.7708
        family: "NOAA",
        utcTimeIndex: utcMap,
        initCycleUtcHour: 6,
        run0TempC: [99, 99, 9.0],
        runMinus1TempC: [99, 99, 10.0] // delta = -1.0
      }
    ];
    const expectedWeighted = Number(
      ((1.664 * -2.0 + 0.7708 * -1.0) / (1.664 + 0.7708)).toFixed(3)
    );
    expect(
      estimatePreBimodalDProgDtTrendC({
        candidateTempC: 8.5,
        previousLockedTempC: null,
        utcHourKey: "2026-12-05T18:00",
        hourIndex: 0, // utcTimeIndex (2) bu ham indeksi ezer!
        laggedModels: lagged
      })
    ).toBe(expectedWeighted);

    // 3) İkisi birden mevcut: 0.65 * ledgerDelta + 0.35 * laggedDelta
    const uniformLagged: LaggedModelSeries[] = [
      {
        modelKey: "ecmwfIfs",
        family: "ECMWF",
        run0TempC: [7.0],
        runMinus1TempC: [8.0] // laggedDelta = -1.0
      }
    ];
    // ledgerDelta = 8.0 - 10.0 = -2.0 -> 0.65*(-2.0) + 0.35*(-1.0) = -1.65
    expect(
      estimatePreBimodalDProgDtTrendC({
        candidateTempC: 8.0,
        previousLockedTempC: 10.0,
        hourIndex: 0,
        laggedModels: uniformLagged
      })
    ).toBe(-1.65);

    // 4) [-4.0, +4.0] sıkıştırma
    expect(
      estimatePreBimodalDProgDtTrendC({
        candidateTempC: 22.0,
        previousLockedTempC: 10.0,
        hourIndex: 0,
        laggedModels: []
      })
    ).toBe(4);
    expect(
      estimatePreBimodalDProgDtTrendC({
        candidateTempC: 1.0,
        previousLockedTempC: 14.0,
        hourIndex: 0,
        laggedModels: []
      })
    ).toBe(-4);

    // 5) NaN / Infinity / boş veri güvenliği (ve -0 üretmeme)
    expect(
      estimatePreBimodalDProgDtTrendC({
        candidateTempC: Number.NaN,
        previousLockedTempC: 10,
        hourIndex: 0,
        laggedModels: uniformLagged
      })
    ).toBe(0);
    const zeroVal = estimatePreBimodalDProgDtTrendC({
      candidateTempC: 10,
      previousLockedTempC: null,
      hourIndex: 5,
      laggedModels: []
    });
    expect(Object.is(zeroVal, 0)).toBe(true);
  });

  it("2. E2E 54s+ İki-Modlu Çözücü dProgDtTrendC Doğrulaması: 80 Ulusal İl (TR-06), Bursa (TR-16), Global ve 168s-360s ufuklarında gerçek momentum sapması çalışır", async () => {
    const repoRoot = path.resolve(__dirname, "..");
    const weatherSrc = fs.readFileSync(
      path.join(repoRoot, "lib/weather.ts"),
      "utf8"
    );
    expect(weatherSrc).not.toContain("dProgDtTrendC: 0");
    expect(
      (weatherSrc.match(/estimatePreBimodalDProgDtTrendC\(/g) ?? []).length
    ).toBeGreaterThanOrEqual(3);

    const { transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);
    const nowMs = Date.parse("2026-12-02T09:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(nowMs);

    const ankara: GeoLocation = {
      id: "tr-06-ankara",
      name: "Ankara",
      admin1: "Ankara",
      provinceCode: "TR-06",
      country: "Türkiye",
      countryCode: "TR",
      lat: 39.9727,
      lon: 32.8637,
      elevation: 891,
      timezone: "Europe/Istanbul"
    };
    const globalCity: GeoLocation = {
      id: "london-gb",
      name: "London",
      admin1: "England",
      country: "United Kingdom",
      countryCode: "GB",
      lat: 51.5074,
      lon: -0.1278,
      elevation: 25,
      timezone: "Europe/London"
    };

    const runWithLaggedTrend = async (loc: GeoLocation, lagDeltaC: number) => {
      const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-faze-bim-"));
      try {
        process.env.ATMOS_DATA_DIR = isoDir;
        resetWeatherRuntimeCachesForTests();
        resetSynopticCubeForTests();
        resetSnapshotStoreForTests();
        resetStateLedgerForTests();
        vi.stubGlobal(
          "fetch",
          buildFazEMockFetch({
            nowUtcMs: nowMs,
            baseTempC: 10.0,
            bimodalSplit: true,
            laggedDeltaC: lagDeltaC
          })
        );
        return await fetchWeatherBundle(loc, { forceFreshUpstream: true });
      } finally {
        fs.rmSync(isoDir, { recursive: true, force: true });
      }
    };

    // A) 80 Ulusal İl (TR-06 Ankara): 54s..167s ve 168s..300s pencerelerinde ısınan trend > soğuyan trend
    const ankCold = await runWithLaggedTrend(ankara, -3.2);
    const ankWarm = await runWithLaggedTrend(ankara, +3.2);
    const ankMidMeanDiff =
      ankWarm.hourly
        .slice(60, 120)
        .reduce((s, h, idx) => s + (h.temperature - ankCold.hourly[60 + idx].temperature), 0) /
      60;
    const ankExtMeanDiff =
      ankWarm.hourly
        .slice(180, 240)
        .reduce((s, h, idx) => s + (h.temperature - ankCold.hourly[180 + idx].temperature), 0) /
      60;
    expect(ankMidMeanDiff).toBeGreaterThan(0.15);
    expect(ankExtMeanDiff).toBeGreaterThan(0.15);

    // B) Kanonik Bursa (TR-16) & Global: resolveBimodalEnsembleCluster + 168s..360s gerçek momentum farkı
    const bursaCold = await runWithLaggedTrend(DEFAULT_LOCATION, -3.2);
    const bursaWarm = await runWithLaggedTrend(DEFAULT_LOCATION, +3.2);
    const bursaMidDiff =
      bursaWarm.hourly
        .slice(60, 120)
        .reduce((s, h, idx) => s + (h.temperature - bursaCold.hourly[60 + idx].temperature), 0) /
      60;
    expect(bursaMidDiff).toBeGreaterThan(0.15);

    const globalCold = await runWithLaggedTrend(globalCity, -3.2);
    const globalWarm = await runWithLaggedTrend(globalCity, +3.2);
    const globalMidDiff =
      globalWarm.hourly
        .slice(60, 120)
        .reduce((s, h, idx) => s + (h.temperature - globalCold.hourly[60 + idx].temperature), 0) /
      60;
    expect(globalMidDiff).toBeGreaterThan(0.15);
  }, 15_000);

  it("3. isProvinceStencilEnabledForCode & Kota Mod Anahtarı: varsayılan TOP7, ticari anahtar / ALL_80 ile 80 il, OFF kapatma anahtarı ve TR-16 mutlak izolasyonu", () => {
    // TOP7 illerinin tamamı TOP16_PROVINCE_CODES içindedir
    for (const c of TOP7_OROGRAPHIC_STENCIL_PROVINCES) {
      expect(TOP16_PROVINCE_CODES).toContain(c);
    }

    // 1) Varsayılan (API key yok, mod tanımsız) -> TOP7
    delete process.env.OPEN_METEO_API_KEY;
    delete process.env.ATMOS_PROVINCE_STENCIL_MODE;
    expect(resolveProvinceStencilMode()).toBe("TOP7");
    for (const code of TOP7_OROGRAPHIC_STENCIL_PROVINCES) {
      expect(isProvinceStencilEnabledForCode(code)).toBe(true);
    }
    const other73 = NON_BURSA_PROVINCE_CODES.filter(
      (c) => !TOP7_OROGRAPHIC_STENCIL_PROVINCES.includes(c)
    );
    expect(other73).toHaveLength(73);
    for (const code of other73) {
      expect(isProvinceStencilEnabledForCode(code)).toBe(false);
    }
    expect(isProvinceStencilEnabledForCode("TR-16")).toBe(false);
    expect(isProvinceStencilEnabledForCode("GLOBAL")).toBe(false);
    expect(isProvinceStencilEnabledForCode(null)).toBe(false);
    expect(isProvinceStencilEnabledForCode(undefined)).toBe(false);

    // 2) OPEN_METEO_API_KEY tanımlı -> otomatik ALL_80 (TR-16 hâlâ false!)
    process.env.OPEN_METEO_API_KEY = "om-commercial-test-key";
    expect(resolveProvinceStencilMode()).toBe("ALL_80");
    for (const code of NON_BURSA_PROVINCE_CODES) {
      expect(isProvinceStencilEnabledForCode(code)).toBe(true);
    }
    expect(isProvinceStencilEnabledForCode("TR-16")).toBe(false);
    expect(isProvinceStencilEnabledForCode("GLOBAL")).toBe(false);

    // 3) Açık ATMOS_PROVINCE_STENCIL_MODE=ALL_80 (API key yokken bile)
    delete process.env.OPEN_METEO_API_KEY;
    process.env.ATMOS_PROVINCE_STENCIL_MODE = "all_80";
    expect(resolveProvinceStencilMode()).toBe("ALL_80");
    expect(isProvinceStencilEnabledForCode("TR-06")).toBe(true);
    expect(isProvinceStencilEnabledForCode("TR-42")).toBe(true);
    expect(isProvinceStencilEnabledForCode("TR-16")).toBe(false);

    // 4) Acil kapatma anahtarı ATMOS_PROVINCE_STENCIL_MODE=OFF (API key varken dahi tüm iller false)
    process.env.OPEN_METEO_API_KEY = "om-commercial-test-key";
    process.env.ATMOS_PROVINCE_STENCIL_MODE = "OFF";
    expect(resolveProvinceStencilMode()).toBe("OFF");
    for (const code of NON_BURSA_PROVINCE_CODES) {
      expect(isProvinceStencilEnabledForCode(code)).toBe(false);
    }
    expect(isProvinceStencilEnabledForCode("TR-16")).toBe(false);
  });

  it("4. 9-Nokta Stencil Fetch, Faz C API Key + 429 Circuit-Breaker & Bulut Küpü İl/İlçe Paylaşım ve 12s Stale Kurtarma Testi", async () => {
    const spec34 = (await loadProvinceSpec("TR-34"))!;
    expect(spec34).toBeTruthy();

    // A) OPEN_METEO_API_KEY ile customer-api yönlendirmesi + 429 devre kesici + log maskelemesi
    const secretKey = "faz-e-super-secret-om-key";
    process.env.OPEN_METEO_API_KEY = secretKey;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const capturedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const u =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        capturedUrls.push(u);
        return new Response(
          JSON.stringify({
            error: true,
            reason: `Rate limit for ${u}`
          }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": "30"
            }
          }
        );
      })
    );

    const emptyOn429 = await fetchProvince9PointStencil(spec34, 3000);
    expect(emptyOn429.size).toBe(0);
    expect(capturedUrls).toHaveLength(1);
    const parsedReq = new URL(capturedUrls[0]);
    expect(parsedReq.hostname).toBe("customer-api.open-meteo.com");
    expect(parsedReq.searchParams.get("apikey")).toBe(secretKey);
    expect(parsedReq.searchParams.get("latitude")?.split(",")).toHaveLength(9);
    expect(parsedReq.searchParams.get("longitude")?.split(",")).toHaveLength(9);
    expect(parsedReq.searchParams.get("elevation")?.split(",")).toHaveLength(9);

    // Log içinde gizli anahtar ASLA görünmez ve devre kesici açılmıştır
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedLine = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(loggedLine).toContain("[ATMOS-OM-UPSTREAM] status=429");
    expect(loggedLine).not.toContain(secretKey);
    expect(
      getOpenMeteoCircuitRemainingMs("https://api.open-meteo.com/v1/forecast")
    ).toBeGreaterThan(20_000);

    // Devre açıkken 2. çağrı 0 HTTP isteğiyle anında boş Map döner
    const blockedByBreaker = await fetchProvince9PointStencil(spec34, 3000);
    expect(blockedByBreaker.size).toBe(0);
    expect(capturedUrls).toHaveLength(1);

    // B) Bulut Küpü Paylaşımı: tr-34-istanbul (il merkezi) -> atmos:v5:syn:province-stencil:tr-34 -> tr-34-kadikoy (ilçe) 0 stencil isteği!
    delete process.env.OPEN_METEO_API_KEY;
    resetOpenMeteoClientForTests();
    resetProvinceStencilCacheForTests();

    const t0 = Date.parse("2026-12-02T10:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(t0);

    const { store, transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    expect(
      buildSynopticStreamKey("province-stencil", {
        provinceCode: "TR-16",
        lat: 40.2308,
        lon: 29.0133
      })
    ).toBeNull();
    expect(
      buildSynopticStreamKey("province-stencil", {
        provinceCode: "GLOBAL",
        lat: 51.5,
        lon: -0.1
      })
    ).toBeNull();
    expect(
      buildSynopticStreamKey("province-stencil", {
        provinceCode: "TR-34",
        id: "tr-34-kadikoy",
        district: "Kadıköy",
        lat: 40.9903,
        lon: 29.0292,
        elevationM: 25
      })
    ).toBe("atmos:v5:syn:province-stencil:tr-34");

    const istCenter: GeoLocation = {
      id: "tr-34-istanbul",
      name: "İstanbul",
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0151,
      lon: 28.9795,
      elevation: 33,
      timezone: "Europe/Istanbul"
    };
    const kadikoyDistrict: GeoLocation = {
      id: "tr-34-kadikoy",
      name: "Kadıköy",
      admin1: "İstanbul",
      district: "Kadıköy",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9903,
      lon: 29.0292,
      elevation: 25,
      timezone: "Europe/Istanbul"
    };

    const stencilCalls1: string[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazEMockFetch({
        nowUtcMs: t0,
        baseTempC: 11.5,
        stencilPrecipMmHr: 1.8,
        provinceStencilUrls: stencilCalls1
      })
    );

    await fetchWeatherBundle(istCenter, { forceFreshUpstream: true });
    await flushPendingSynopticWritesToCloud();
    await flushPendingSnapshotsToCloud();
    await flushPendingLedgersToCloud();

    expect(stencilCalls1).toHaveLength(1);
    expect(store.has("atmos:v5:syn:province-stencil:tr-34")).toBe(true);

    // Soğuk izolat + farklı ilçe (tr-34-kadikoy): kendi forecast/hybrid akışlarını çeker ama province-stencil buluttan paylaşılır (0 stencil çağrısı!)
    vi.setSystemTime(t0 + 20 * 60_000);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();

    const stencilCalls2: string[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazEMockFetch({
        nowUtcMs: t0 + 20 * 60_000,
        baseTempC: 11.8,
        stencilPrecipMmHr: 1.8,
        provinceStencilUrls: stencilCalls2
      })
    );

    const kadikoyBundle = await fetchWeatherBundle(kadikoyDistrict);
    expect(kadikoyBundle.freshness?.status).toBe("live");
    expect(stencilCalls2).toHaveLength(0);

    // C) t0 + 5 saat (> 3s taze TTL, <= 12s stale pencere) ve province-stencil 503 kesintisi -> bulut 12s stale yedeğinden kurtarır!
    const t5h = t0 + 5 * 3600_000;
    vi.setSystemTime(t5h);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();

    const stencilCallsStale: string[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazEMockFetch({
        nowUtcMs: t5h,
        baseTempC: 8.5,
        basePrecipMmHr: 0.3,
        stencilPrecipMmHr: 3.2,
        failProvinceStencil503: true,
        provinceStencilUrls: stencilCallsStale
      })
    );

    const recoveredWithStaleStencil = await fetchWeatherBundle(kadikoyDistrict, {
      forceFreshUpstream: true
    });
    expect(stencilCallsStale).toHaveLength(1);
    expect(recoveredWithStaleStencil.hourly.length).toBeGreaterThanOrEqual(168);
  });

  it("5. Fizik İyileştirme, 80/80 Spec 9-Nokta Doğrulaması & E2E PM-QM Mekânsal Mahalle Beslemesi", async () => {
    // A) applyProvinceStencilPhysicsRefinement birim sınırları
    const noop = applyProvinceStencilPhysicsRefinement({
      slice: null,
      isGenuineLeeFoehn: true,
      foehnTempDeltaC: 2.75,
      barrierPrecipMultiplier: 1.15,
      isCoastal: true
    });
    expect(noop).toEqual({
      adjustedFoehnTempDeltaC: 2.75,
      adjustedPrecipMultiplier: 1.15,
      stencilApplied: false,
      activeSignal: "NONE"
    });

    const dampened = applyProvinceStencilPhysicsRefinement({
      slice: {
        windwardFoehnRh850Pct: 82,
        marineUpwindPrecipMmHr: 0.4,
        orographicWallPrecipMmHr: 2.5,
        leeShadowPrecipMmHr: 2.6,
        spatialNeighborhoodMm: [2.6, 2.5, 1.8, 1.4, 2.0, 1.9, 1.5, 2.2, 2.6],
        targetTemp2mC: 11,
        upwindTemp2mC: 8
      },
      isGenuineLeeFoehn: true,
      foehnTempDeltaC: 3.2,
      barrierPrecipMultiplier: 0.85,
      isCoastal: true
    });
    expect(dampened.stencilApplied).toBe(true);
    expect(dampened.activeSignal).toBe("WET_LEE_FOEHN_DAMPENED");
    expect(dampened.adjustedFoehnTempDeltaC).toBeGreaterThanOrEqual(3.2 * 0.75);
    expect(dampened.adjustedFoehnTempDeltaC).toBeLessThan(3.2);

    const confirmed = applyProvinceStencilPhysicsRefinement({
      slice: {
        windwardFoehnRh850Pct: 34,
        marineUpwindPrecipMmHr: 0,
        orographicWallPrecipMmHr: 0,
        leeShadowPrecipMmHr: 0,
        spatialNeighborhoodMm: [0, 0, 0, 0, 0, 0, 0, 0, 0],
        targetTemp2mC: 18,
        upwindTemp2mC: 12
      },
      isGenuineLeeFoehn: true,
      foehnTempDeltaC: 3.0,
      barrierPrecipMultiplier: 0.65,
      isCoastal: false
    });
    expect(confirmed).toEqual({
      adjustedFoehnTempDeltaC: 3.3,
      adjustedPrecipMultiplier: 0.65,
      stencilApplied: true,
      activeSignal: "DRY_FOEHN_CONFIRMED"
    });

    const upwindBoost = applyProvinceStencilPhysicsRefinement({
      slice: {
        windwardFoehnRh850Pct: 88,
        marineUpwindPrecipMmHr: 3.4,
        orographicWallPrecipMmHr: 4.1,
        leeShadowPrecipMmHr: 0.6,
        spatialNeighborhoodMm: [0.4, 3.4, 3.2, 1.2, 4.1, 3.8, 1.0, 1.1, 0.6],
        targetTemp2mC: 7,
        upwindTemp2mC: 6
      },
      isGenuineLeeFoehn: false,
      foehnTempDeltaC: 0,
      barrierPrecipMultiplier: 1.25,
      isCoastal: true
    });
    expect(upwindBoost.stencilApplied).toBe(true);
    expect(upwindBoost.activeSignal).toBe("UPWIND_BAND_INFLOW");
    expect(upwindBoost.adjustedPrecipMultiplier).toBeGreaterThan(1.25);
    expect(upwindBoost.adjustedPrecipMultiplier).toBeLessThanOrEqual(2.4);

    // B) 80/80 Ulusal İl Spec Taraması: tamamı geçerli 9 nokta üretir!
    expect(NON_BURSA_PROVINCE_CODES).toHaveLength(80);
    for (const code of NON_BURSA_PROVINCE_CODES) {
      const spec = await loadProvinceSpec(code);
      expect(spec).not.toBeNull();
      const q = buildProvinceStencilQueryCoords(spec!);
      expect(q).not.toBeNull();
      expect(q!.latitudeCsv.split(",")).toHaveLength(9);
      expect(q!.longitudeCsv.split(",")).toHaveLength(9);
      expect(q!.elevationCsv.split(",")).toHaveLength(9);
    }

    // C) E2E TR-61 Trabzon: Rüzgarüstü Karadeniz/orografik bant yağışı (4.2 mm/sa) spatialNeighborhoodMm + UPWIND_BAND_INFLOW ile saatlik yağışı yükseltir
    const nowMs = Date.parse("2026-12-02T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(nowMs);
    const { transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    const trabzon: GeoLocation = {
      id: "tr-61-trabzon",
      name: "Trabzon",
      admin1: "Trabzon",
      provinceCode: "TR-61",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0027,
      lon: 39.7168,
      elevation: 39,
      timezone: "Europe/Istanbul"
    };

    process.env.ATMOS_PROVINCE_STENCIL_MODE = "OFF";
    vi.stubGlobal(
      "fetch",
      buildFazEMockFetch({
        nowUtcMs: nowMs,
        baseTempC: 9.0,
        basePrecipMmHr: 0.35,
        stencilPrecipMmHr: 4.2
      })
    );
    const bundleOff = await fetchWeatherBundle(trabzon, {
      forceFreshUpstream: true
    });

    process.env.ATMOS_PROVINCE_STENCIL_MODE = "TOP7";
    resetWeatherRuntimeCachesForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    vi.stubGlobal(
      "fetch",
      buildFazEMockFetch({
        nowUtcMs: nowMs,
        baseTempC: 9.0,
        basePrecipMmHr: 0.35,
        stencilPrecipMmHr: 4.2
      })
    );
    const bundleOn = await fetchWeatherBundle(trabzon, {
      forceFreshUpstream: true
    });

    const sumPrecip24Off = bundleOff.hourly
      .slice(0, 24)
      .reduce((s, h) => s + h.precipitation, 0);
    const sumPrecip24On = bundleOn.hourly
      .slice(0, 24)
      .reduce((s, h) => s + h.precipitation, 0);
    expect(sumPrecip24On).toBeGreaterThan(sumPrecip24Off);
  });

  it("6. RED-05 (Memoized AST), package*.json 0-Bayt Değişmezlik & 11 Kilitli Bursa Dosyası SHA-256 Kilidi", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const exts = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

    const forbiddenDirectServerModules = new Set([
      "lib/cloud-kv.ts",
      "lib/synoptic-cube.ts",
      "lib/open-meteo-client.ts",
      "lib/prewarm-engine.ts",
      "lib/provinces/province-stencil.ts",
      "lib/snapshot-store.ts",
      "lib/state-ledger.ts",
      "lib/provinces/catalog-1102.ts",
      "lib/provinces/mgm-national-live.ts",
      "lib/provinces/registry.ts"
    ]);
    const forbiddenTransitiveModules = new Set([
      "lib/synoptic-cube.ts",
      "lib/open-meteo-client.ts",
      "lib/prewarm-engine.ts",
      "lib/provinces/province-stencil.ts",
      "lib/snapshot-store.ts",
      "lib/provinces/catalog-1102.ts",
      "lib/provinces/mgm-national-live.ts",
      "lib/provinces/registry.ts"
    ]);

    const walk = (relDir: string): string[] => {
      const absDir = path.join(repoRoot, relDir);
      if (!fs.existsSync(absDir)) return [];
      const out: string[] = [];
      for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
        const full = path.join(absDir, ent.name);
        if (ent.isDirectory()) {
          out.push(...walk(path.join(relDir, ent.name)));
        } else if (exts.some((e) => ent.name.endsWith(e))) {
          out.push(full);
        }
      }
      return out;
    };

    const resolveMod = (fromFile: string, spec: string): string | null => {
      let base: string | null = null;
      if (spec.startsWith("@/")) base = path.join(repoRoot, spec.slice(2));
      else if (spec.startsWith("./") || spec.startsWith("../")) {
        base = path.resolve(path.dirname(fromFile), spec);
      }
      if (!base) return null;
      if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
      for (const e of exts) {
        if (fs.existsSync(base + e) && fs.statSync(base + e).isFile()) {
          return base + e;
        }
      }
      const idxTs = path.join(base, "index.ts");
      if (fs.existsSync(idxTs) && fs.statSync(idxTs).isFile()) return idxTs;
      return base;
    };

    const specCache = new Map<string, string[]>();
    const extractRuntimeSpecifiers = (fileAbs: string): string[] => {
      const hit = specCache.get(fileAbs);
      if (hit) return hit;
      const code = fs.readFileSync(fileAbs, "utf8");
      const sf = ts.createSourceFile(
        fileAbs,
        code,
        ts.ScriptTarget.Latest,
        false
      );
      const specs: string[] = [];
      const visit = (node: ts.Node) => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const cl = node.importClause;
          const typeOnly = Boolean(
            cl &&
              (cl.isTypeOnly ||
                (!cl.name &&
                  cl.namedBindings &&
                  ts.isNamedImports(cl.namedBindings) &&
                  cl.namedBindings.elements.length > 0 &&
                  cl.namedBindings.elements.every((el) => el.isTypeOnly)))
          );
          if (!typeOnly) specs.push(node.moduleSpecifier.text);
        } else if (
          ts.isExportDeclaration(node) &&
          !node.isTypeOnly &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specs.push(node.moduleSpecifier.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      specCache.set(fileAbs, specs);
      return specs;
    };

    const clientFiles = [...walk("components"), ...walk("context")];
    const violations: string[] = [];
    for (const entry of clientFiles) {
      for (const directSpec of extractRuntimeSpecifiers(entry)) {
        const directRes = resolveMod(entry, directSpec);
        if (!directRes) continue;
        const directRel = path
          .relative(repoRoot, directRes)
          .replace(/\\/g, "/");
        if (
          forbiddenDirectServerModules.has(directRel) ||
          directRel.startsWith("lib/provinces/specs/") ||
          directRel.startsWith("lib/provinces/emos-weights/")
        ) {
          violations.push(
            `DIRECT: ${path.relative(repoRoot, entry)} -> ${directRel}`
          );
        }
      }

      const visited = new Set<string>();
      const queue = [entry];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const spec of extractRuntimeSpecifiers(cur)) {
          if (spec.startsWith("node:")) {
            violations.push(
              `NODE_BUILTIN: ${path.relative(repoRoot, cur)} -> ${spec}`
            );
            continue;
          }
          const resolved = resolveMod(cur, spec);
          if (!resolved) continue;
          const rel = path.relative(repoRoot, resolved).replace(/\\/g, "/");
          if (
            forbiddenTransitiveModules.has(rel) ||
            rel.startsWith("lib/provinces/specs/") ||
            rel.startsWith("lib/provinces/emos-weights/") ||
            rel.startsWith("lib/provinces/engine/")
          ) {
            violations.push(`${path.relative(repoRoot, entry)} -> ${rel}`);
            continue;
          }
          if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            queue.push(resolved);
          }
        }
      }
    }
    expect(violations).toEqual([]);

    // package.json ve package-lock.json 0-bayt değişmezlik kontrolü
    const pkgDiff = execFileSync(
      "git",
      ["diff", "--", "package.json", "package-lock.json"],
      { cwd: repoRoot, encoding: "utf8" }
    );
    expect(pkgDiff.trim()).toBe("");

    // 11 kilitli Bursa dosyası SHA-256 doğrulaması
    const verifyOut = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts/verify-bursa-immutability.mjs")],
      { cwd: repoRoot, encoding: "utf8" }
    );
    expect(verifyOut).toContain("[SHA256-OK]");
  });
});
