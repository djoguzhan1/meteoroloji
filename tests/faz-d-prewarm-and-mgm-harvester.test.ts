import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as getWarmRoute,
  POST as postWarmRoute
} from "../app/api/internal/warm/route";
import { GET as getModelsRoute } from "../app/api/models/route";
import {
  type CloudKvBatchWriteItem,
  type CloudKvTransport,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import { resetMetarCacheForTests } from "../lib/metar-verify";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "../lib/model-registry";
import { resetOpenMeteoClientForTests } from "../lib/open-meteo-client";
import {
  ALL_81_PROVINCE_CODES,
  buildWarmTargets,
  MAJOR_SKI_SUMMIT_IDS,
  resolveWarmTier,
  runMgmL4HarvestBatch,
  runSynopticPrewarmBatch,
  sliceWarmBatch,
  TOP16_PROVINCE_CODES
} from "../lib/prewarm-engine";
import { getTrCatalogEntryById } from "../lib/provinces/catalog-1102";
import { resetMgmNationalCachesForTests } from "../lib/provinces/mgm-national-live";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  evictSnapshotMemoryForTests,
  resetSnapshotStoreForTests
} from "../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  getBursaDistrictStationHistoryFromLedger,
  getProvinceStationHistoryFromLedger,
  getStationHistoryFromLedger,
  hydrateLedgerShardFromCloud,
  recordBursaDistrictStationObservationsToLedger,
  flushAllPendingLedgersSync,
  flushPendingLedgersToCloud,
  resetStateLedgerForTests
} from "../lib/state-ledger";
import {
  evictSynopticCubeRamForTests,
  resetSynopticCubeForTests
} from "../lib/synoptic-cube";
import type { MultiModelBundle } from "../lib/weather-types";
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

interface FazDMockOptions {
  nowUtcMs: number;
  baseTempC?: number;
  failAllOpenMeteo?: boolean;
  failOpenMeteoForLatPredicate?: (lat: number) => boolean;
  openMeteoCalls?: string[];
}

function buildFazDMockFetch(opts: FazDMockOptions) {
  const baseFloorUtcMs = Math.floor(opts.nowUtcMs / 3600_000) * 3600_000;
  const liveIso = new Date(opts.nowUtcMs).toISOString();
  const obsSec = Math.floor(opts.nowUtcMs / 1000);
  const baseT = opts.baseTempC ?? 14.0;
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

    if (parsed.hostname.includes("opensensemap.org")) {
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("aviationweather.gov")) {
      // Return perimeter METARs including neighbor LTFJ (Istanbul) & LTBG (Balıkesir) + LTBR (Yenişehir)
      // to prove strict TR-16 canonical ledger filtering strips non-Bursa & Yenişehir stations!
      return new Response(
        JSON.stringify([
          {
            icaoId: "LTFJ",
            name: "Sabiha Gokcen",
            lat: 40.8986,
            lon: 29.3092,
            elev: 95,
            temp: 16.5,
            dewp: 9.0,
            wspd: 10,
            wdir: 40,
            altim: 1017,
            obsTime: obsSec,
            rawOb: "LTFJ 021050Z 04010KT CAVOK 17/09 Q1017 RMK T01650090"
          },
          {
            icaoId: "LTBG",
            name: "Bandirma",
            lat: 40.318,
            lon: 27.9777,
            elev: 51,
            temp: 15.2,
            dewp: 10.1,
            wspd: 12,
            wdir: 35,
            altim: 1018,
            obsTime: obsSec,
            rawOb: "LTBG 021050Z 03512KT CAVOK 15/10 Q1018 RMK T01520101"
          },
          {
            icaoId: "LTBR",
            name: "Bursa Yenisehir",
            lat: 40.2552,
            lon: 29.5626,
            elev: 233,
            temp: 12.1,
            dewp: 7.4,
            wspd: 6,
            wdir: 80,
            altim: 1018,
            obsTime: obsSec,
            rawOb: "LTBR 021050Z 08006KT CAVOK 12/07 Q1018 RMK T01210074"
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;

      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilRaw = (parsed.searchParams.get("il") ?? "")
          .normalize("NFC")
          .toLocaleLowerCase("tr-TR");
        if (ilRaw.includes("bursa")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 91601,
                ilPlaka: 16,
                il: "Bursa",
                ilce: "Osmangazi",
                enlem: 40.2308,
                boylam: 29.0133,
                yukseklik: 100,
                sondurumIstNo: 17116,
                saatlikTahminIstNo: 17116,
                gunlukTahminIstNo: 91601
              },
              {
                merkezId: 91602,
                ilPlaka: 16,
                il: "Bursa",
                ilce: "Nilüfer",
                enlem: 40.2286,
                boylam: 28.8585,
                yukseklik: 105,
                sondurumIstNo: 18386,
                saatlikTahminIstNo: 17116,
                gunlukTahminIstNo: 91602
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("adana")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 90101,
                ilPlaka: 1,
                il: "Adana",
                ilce: "Seyhan",
                enlem: 36.9838,
                boylam: 35.298,
                yukseklik: 23,
                sondurumIstNo: 19272,
                saatlikTahminIstNo: 17352,
                gunlukTahminIstNo: 90101
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("adiyaman") || ilRaw.includes("adıyaman")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 90201,
                ilPlaka: 2,
                il: "Adıyaman",
                ilce: "Merkez",
                enlem: 37.7553,
                boylam: 38.2775,
                yukseklik: 672,
                sondurumIstNo: 17265,
                saatlikTahminIstNo: 17265,
                gunlukTahminIstNo: 90201
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("istanbul") || ilRaw.includes("i̇stanbul")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 93401,
                ilPlaka: 34,
                il: "İstanbul",
                ilce: "Bakırköy",
                enlem: 40.9819,
                boylam: 28.8208,
                yukseklik: 33,
                sondurumIstNo: 17060,
                saatlikTahminIstNo: 17060,
                gunlukTahminIstNo: 93401
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/sondurumlar")) {
        const merkezId = Number(
          parsed.searchParams.get("merkezid") ??
            parsed.searchParams.get("merkezId") ??
            0
        );
        const merkezToIst: Record<number, number> = {
          91601: 17116,
          91602: 18386
        };
        const istNo =
          merkezToIst[merkezId] ??
          Number(
            parsed.searchParams.get("istno") ??
              parsed.searchParams.get("istNo") ??
              0
          );
        const tempByIstNo: Record<number, number> = {
          17116: 14.2, // Bursa Osmangazi WMO 17116
          18386: 13.8, // Bursa Nilüfer
          19272: 19.6, // Adana Merkez
          17265: 11.4, // Adıyaman Merkez
          17060: 15.1  // İstanbul Bakırköy
        };
        if (tempByIstNo[istNo] !== undefined) {
          return new Response(
            JSON.stringify([
              {
                istNo,
                sicaklik: tempByIstNo[istNo],
                nem: 62,
                aktuelBasinc: 1005,
                denizeIndirgenmisBasinc: 1018.0,
                ruzgarHiz: 14,
                ruzgarYon: 45,
                yagis00Now: 0,
                hadiseKodu: "PB",
                veriZamani: liveIso
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (
      parsed.hostname.endsWith("open-meteo.com") ||
      parsed.hostname.includes("marine-api.open-meteo.com")
    ) {
      opts.openMeteoCalls?.push(rawUrl);

      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }

      const latFirst = Number(
        (parsed.searchParams.get("latitude") ?? "40").split(",")[0]
      );
      if (
        opts.failOpenMeteoForLatPredicate &&
        Number.isFinite(latFirst) &&
        opts.failOpenMeteoForLatPredicate(latFirst)
      ) {
        return new Response("Targeted Upstream 503", { status: 503 });
      }
    }

    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: 13.5 },
          hourly: {
            time: utcTimes.slice(72, 120),
            sea_surface_temperature: Array.from({ length: 48 }, () => 13.5)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 22,
            pm2_5: 7.5,
            pm10: 14.0,
            ozone: 42,
            nitrogen_dioxide: 9.0,
            sulphur_dioxide: 2.0,
            dust: 3.0
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      const lTimes = ensUtcTimes.slice(0, 240);
      const hourly: Record<string, unknown> = { time: lTimes };
      for (const k of CORE_MODEL_KEYS) {
        const apiId = CORE_MODEL_META[k].apiModel;
        hourly[`temperature_2m_${apiId}`] = lTimes.map(() => baseT);
        hourly[`temperature_2m_previous_day1_${apiId}`] = lTimes.map(
          () => baseT
        );
        hourly[`precipitation_${apiId}`] = lTimes.map(() => 0);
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
            () => 0
          );
        }
        return new Response(JSON.stringify({ daily }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      const ensHourly: Record<string, unknown> = { time: ensUtcTimes };
      for (let m = 1; m <= 10; m++) {
        const suffix = `ecmwf_aifs025_member${String(m).padStart(2, "0")}`;
        ensHourly[`temperature_2m_${suffix}`] = ensUtcTimes.map(() => baseT);
        ensHourly[`precipitation_${suffix}`] = ensUtcTimes.map(() => 0);
        ensHourly[`wind_gusts_10m_${suffix}`] = ensUtcTimes.map(() => 18);
        ensHourly[`cape_${suffix}`] = ensUtcTimes.map(() => 25);
      }
      return new Response(JSON.stringify({ hourly: ensHourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("api.open-meteo.com")) {
      const latParam = parsed.searchParams.get("latitude") ?? "40.2308";

      // 9-point Bursa stencil multi-coord call
      if (latParam.includes(",")) {
        const count = latParam.split(",").length;
        const stencilSlice = utcTimes.slice(72, 168);
        const arr = Array.from({ length: count }, () => ({
          hourly: {
            time: stencilSlice,
            pressure_msl: stencilSlice.map(() => 1018),
            temperature_850hPa: stencilSlice.map(() => 4.5),
            wind_speed_850hPa: stencilSlice.map(() => 24),
            wind_direction_850hPa: stencilSlice.map(() => 40),
            geopotential_height_850hPa: stencilSlice.map(() => 1500),
            geopotential_height_500hPa: stencilSlice.map(() => 5620)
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
        modelIds.forEach((mId, idx) => {
          const mTemp = Number((baseT + (idx % 4) * 0.3).toFixed(2));
          hObj[`temperature_2m_${mId}`] = utcTimes.map(() => mTemp);
          hObj[`dew_point_2m_${mId}`] = utcTimes.map(() => mTemp - 4);
          hObj[`precipitation_${mId}`] = utcTimes.map(() => 0.1);
          hObj[`snowfall_${mId}`] = utcTimes.map(() => 0);
          hObj[`weather_code_${mId}`] = utcTimes.map(() => 1);
          hObj[`wind_speed_10m_${mId}`] = utcTimes.map(() => 14);
          hObj[`wind_gusts_10m_${mId}`] = utcTimes.map(() => 22);
          hObj[`wind_direction_10m_${mId}`] = utcTimes.map(() => 45);
          hObj[`pressure_msl_${mId}`] = utcTimes.map(() => 1018);
          hObj[`cloud_cover_${mId}`] = utcTimes.map(() => 25);
          hObj[`shortwave_radiation_${mId}`] = utcTimes.map(() => 220);
          hObj[`temperature_850hPa_${mId}`] = utcTimes.map(() => 4.0);
          hObj[`temperature_700hPa_${mId}`] = utcTimes.map(() => -4.5);
          hObj[`wind_speed_850hPa_${mId}`] = utcTimes.map(() => 26);
          hObj[`wind_direction_850hPa_${mId}`] = utcTimes.map(() => 45);
          hObj[`wind_speed_700hPa_${mId}`] = utcTimes.map(() => 34);
          hObj[`wind_direction_700hPa_${mId}`] = utcTimes.map(() => 45);
          hObj[`cape_${mId}`] = utcTimes.map(() => 20);
          hObj[`lifted_index_${mId}`] = utcTimes.map(() => 2);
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
        apparent_temperature: localTimes.map(() => baseT - 0.6),
        relative_humidity_2m: localTimes.map(() => 62),
        dew_point_2m: localTimes.map(() => baseT - 4),
        pressure_msl: localTimes.map(() => 1018),
        cloud_cover: localTimes.map(() => 25),
        shortwave_radiation: localTimes.map(() => 220),
        visibility: localTimes.map(() => 20000),
        uv_index: localTimes.map(() => 3),
        wind_speed_10m: localTimes.map(() => 14),
        wind_gusts_10m: localTimes.map(() => 22),
        wind_direction_10m: localTimes.map(() => 45),
        precipitation: localTimes.map(() => 0),
        precipitation_probability: localTimes.map(() => 5),
        rain: localTimes.map(() => 0),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => 1),
        cape: localTimes.map(() => 20),
        lifted_index: localTimes.map(() => 2),
        convective_inhibition: localTimes.map(() => -10),
        freezing_level_height: localTimes.map(() => 2500)
      };
      for (const p of CANONICAL_PRESSURE_LEVELS_11P) {
        const alt = Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.1903)));
        hourlyObj[`temperature_${p}hPa`] = localTimes.map(
          () => baseT - (alt / 1000) * 6.0
        );
        hourlyObj[`relative_humidity_${p}hPa`] = localTimes.map(() => 55);
        hourlyObj[`wind_speed_${p}hPa`] = localTimes.map(() => 24);
        hourlyObj[`wind_direction_${p}hPa`] = localTimes.map(() => 45);
        hourlyObj[`geopotential_height_${p}hPa`] = localTimes.map(() => alt);
      }

      return new Response(
        JSON.stringify({
          latitude: Number(latParam),
          longitude: Number(parsed.searchParams.get("longitude") ?? 29.0133),
          elevation: Number.isFinite(reqElev) ? reqElev : 100,
          timezone: "Europe/Istanbul",
          utc_offset_seconds: 10800,
          current: {
            time: localTimes[0],
            temperature_2m: baseT,
            apparent_temperature: baseT - 0.6,
            relative_humidity_2m: 62,
            dew_point_2m: baseT - 4,
            pressure_msl: 1018,
            cloud_cover: 25,
            wind_speed_10m: 14,
            wind_gusts_10m: 22,
            wind_direction_10m: 45,
            precipitation: 0,
            rain: 0,
            snowfall: 0,
            weather_code: 1,
            is_day: 1
          },
          minutely_15: {
            time: localTimes.slice(0, 24),
            temperature_2m: Array.from({ length: 24 }, () => baseT),
            precipitation: Array.from({ length: 24 }, () => 0),
            rain: Array.from({ length: 24 }, () => 0),
            snowfall: Array.from({ length: 24 }, () => 0),
            weather_code: Array.from({ length: 24 }, () => 1),
            wind_gusts_10m: Array.from({ length: 24 }, () => 22),
            lightning_potential: Array.from({ length: 24 }, () => 0),
            cape: Array.from({ length: 24 }, () => 20)
          },
          hourly: hourlyObj,
          daily: {
            time: dailyDates,
            weather_code: dailyDates.map(() => 1),
            temperature_2m_max: dailyDates.map(() => baseT + 4),
            temperature_2m_min: dailyDates.map(() => baseT - 4),
            apparent_temperature_max: dailyDates.map(() => baseT + 3),
            apparent_temperature_min: dailyDates.map(() => baseT - 5),
            precipitation_sum: dailyDates.map(() => 0),
            rain_sum: dailyDates.map(() => 0),
            snowfall_sum: dailyDates.map(() => 0),
            precipitation_probability_max: dailyDates.map(() => 10),
            wind_speed_10m_max: dailyDates.map(() => 18),
            wind_gusts_10m_max: dailyDates.map(() => 28),
            wind_direction_10m_dominant: dailyDates.map(() => 45),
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

describe("ATMOS v5 Faz D — Kademeli Ön-Isıtıcı, 0-Kota 81-İl MGM L4 Toplayıcı & Güvenlik Kalkanları", () => {
  let tmpDataDir: string;
  const savedEnv: Record<string, string | undefined> = {};
  const trackedEnvKeys = [
    "ATMOS_DATA_DIR",
    "ATMOS_SNAPSHOT_PATH",
    "ATMOS_LEDGER_PATH",
    "ATMOS_DISABLE_CLOUD_KV",
    "ATMOS_DISABLE_SYNOPTIC_CUBE",
    "ATMOS_WARM_TIER",
    "CRON_SECRET",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "OPEN_METEO_API_KEY"
  ];

  beforeEach(() => {
    for (const k of trackedEnvKeys) {
      savedEnv[k] = process.env[k];
    }
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-fazd-test-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    delete process.env.ATMOS_SNAPSHOT_PATH;
    delete process.env.ATMOS_LEDGER_PATH;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_DISABLE_SYNOPTIC_CUBE;
    delete process.env.ATMOS_WARM_TIER;
    delete process.env.CRON_SECRET;
    delete process.env.OPEN_METEO_API_KEY;
    process.env.UPSTASH_REDIS_REST_URL = "https://faz-d-mock.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "faz-d-mock-token";

    resetCloudKvForTests();
    resetOpenMeteoClientForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    resetMetarCacheForTests();
    resetMgmNationalCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetCloudKvForTests();
    resetOpenMeteoClientForTests();
    resetSynopticCubeForTests();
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

  it("1. Hedef Katalog Bütünlüğü & Batch Dilimleme: TOP16 (16 il), ALL_81 (81 il + 5 zirve = 86 hedef) ve sliceWarmBatch sınırları tamdır", () => {
    expect(resolveWarmTier()).toBe("TOP16");
    process.env.ATMOS_WARM_TIER = "ALL_81";
    expect(resolveWarmTier()).toBe("ALL_81");
    expect(resolveWarmTier("TOP16")).toBe("TOP16");
    process.env.ATMOS_WARM_TIER = "TOP16";
    expect(resolveWarmTier("ALL_81")).toBe("ALL_81");

    const top16Targets = buildWarmTargets("TOP16");
    expect(top16Targets).toHaveLength(16);
    expect(top16Targets.map((t) => t.provinceCode)).toEqual([
      ...TOP16_PROVINCE_CODES
    ]);
    // Bursa (TR-16) kanonik WMO 17116 kilidi
    expect(top16Targets[0]).toMatchObject({
      id: "bursa-tr",
      name: "Bursa",
      provinceCode: "TR-16",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100,
      timezone: "Europe/Istanbul"
    });
    expect(top16Targets[0].district).toBeUndefined();

    const all81Targets = buildWarmTargets("ALL_81");
    expect(all81Targets).toHaveLength(86);
    expect(ALL_81_PROVINCE_CODES).toHaveLength(81);
    expect(new Set(all81Targets.map((t) => t.id)).size).toBe(86);
    expect(new Set(all81Targets.slice(0, 81).map((t) => t.provinceCode)).size).toBe(
      81
    );

    const summits = all81Targets.slice(81);
    expect(summits.map((s) => s.id)).toEqual([...MAJOR_SKI_SUMMIT_IDS]);
    for (const s of summits) {
      const catEntry = getTrCatalogEntryById(s.id!);
      expect(catEntry).toBeDefined();
      expect(s.district).toBe(catEntry!.name);
      expect(s.elevation).toBe(catEntry!.elevationM);
      expect(s.timezone).toBe("Europe/Istanbul");
    }

    // TOP16 dilimleme: 16 / 4 = 4 batch
    const reassembledTop16: string[] = [];
    for (let b = 0; b < 4; b++) {
      const sl = sliceWarmBatch(top16Targets, b, 4);
      expect(sl.totalBatches).toBe(4);
      expect(sl.slice).toHaveLength(4);
      reassembledTop16.push(...sl.slice.map((x) => x.id!));
    }
    expect(reassembledTop16).toEqual(top16Targets.map((x) => x.id));

    // ALL_81 dilimleme: 86 / 4 = 22 batch (son batch 2 öğe, batch=22 ve batch=-1 boş dizi döner)
    const batch21 = sliceWarmBatch(all81Targets, 21, 4);
    expect(batch21.totalBatches).toBe(22);
    expect(batch21.slice).toHaveLength(2);
    expect(sliceWarmBatch(all81Targets, 22, 4).slice).toEqual([]);
    expect(sliceWarmBatch(all81Targets, -1, 4).slice).toEqual([]);

    // MGM L4 dilimleme: 81 / 27 = 3 batch
    for (let b = 0; b < 3; b++) {
      const mgmSlice = sliceWarmBatch(ALL_81_PROVINCE_CODES, b, 27);
      expect(mgmSlice.totalBatches).toBe(3);
      expect(mgmSlice.slice).toHaveLength(27);
    }
  });

  it("2. /api/internal/warm Güvenlik Duvarı: CRON_SECRET yoksa 503, geçersiz/farklı uzunlukta tokenda 401, Bearer ve x-cron-secret ile 200 döner ve sır sızdırmaz", async () => {
    const { transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    // 1) CRON_SECRET tanımsız -> Fail-Closed 503
    delete process.env.CRON_SECRET;
    const unconfRes = await getWarmRoute(
      new NextRequest("http://localhost/api/internal/warm?mode=synoptic&batch=0")
    );
    expect(unconfRes.status).toBe(503);
    expect(unconfRes.headers.get("Cache-Control")).toBe(
      "no-store, must-revalidate"
    );
    const unconfBody = await unconfRes.json();
    expect(unconfBody.error).toContain("CRON_SECRET");

    // 2) CRON_SECRET tanımlı -> Eksik veya yanlış uzunlukta ya da aynı uzunlukta hatalı token -> 401
    const secret = "faz-d-ultra-secret-token-2026";
    process.env.CRON_SECRET = secret;

    const noAuthRes = await getWarmRoute(
      new NextRequest("http://localhost/api/internal/warm?mode=synoptic&batch=0")
    );
    expect(noAuthRes.status).toBe(401);

    const shortTokenRes = await getWarmRoute(
      new NextRequest("http://localhost/api/internal/warm?mode=synoptic&batch=0", {
        headers: { Authorization: "Bearer short" }
      })
    );
    expect(shortTokenRes.status).toBe(401);

    const sameLenWrongRes = await getWarmRoute(
      new NextRequest("http://localhost/api/internal/warm?mode=synoptic&batch=0", {
        headers: { Authorization: "Bearer faz-d-ultra-secret-token-9999" }
      })
    );
    expect(sameLenWrongRes.status).toBe(401);
    const wrongText = await sameLenWrongRes.text();
    expect(wrongText).not.toContain(secret);

    // 3) Geçerli Authorization: Bearer (GET) ve x-cron-secret (POST JSON) -> 200
    const okGetRes = await getWarmRoute(
      new NextRequest(
        "http://localhost/api/internal/warm?mode=synoptic&tier=TOP16&batch=99&batchSize=4",
        { headers: { Authorization: `Bearer ${secret}` } }
      )
    );
    expect(okGetRes.status).toBe(200);
    expect(okGetRes.headers.get("Cache-Control")).toBe(
      "no-store, must-revalidate"
    );
    const okGetJson = await okGetRes.json();
    expect(okGetJson).toMatchObject({
      mode: "synoptic",
      tier: "TOP16",
      processed: 0,
      totalTargets: 16
    });
    expect(JSON.stringify(okGetJson)).not.toContain(secret);

    const okPostRes = await postWarmRoute(
      new NextRequest("http://localhost/api/internal/warm", {
        method: "POST",
        headers: {
          "x-cron-secret": secret,
          "content-type": "application/json"
        },
        body: JSON.stringify({ mode: "mgm-l4", batch: 99, batchSize: 27 })
      })
    );
    expect(okPostRes.status).toBe(200);
    const okPostJson = await okPostRes.json();
    expect(okPostJson).toMatchObject({
      mode: "mgm-l4",
      processed: 0,
      totalProvinces: 81
    });

    // 4) Geçersiz mode -> 400
    const badModeRes = await getWarmRoute(
      new NextRequest("http://localhost/api/internal/warm?mode=invalid", {
        headers: { Authorization: `Bearer ${secret}` }
      })
    );
    expect(badModeRes.status).toBe(400);
  });

  it("3. Track 1 (mode=synoptic): Ön-ısıtma sonrası soğuk başlatma + tam Open-Meteo 503 çöküşünde hem /api/weather hem /api/models 0 Open-Meteo çağrısıyla servis verir", async () => {
    const { store, transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);
    process.env.CRON_SECRET = "faz-d-warm-secret";

    const nowMs = Date.now();
    vi.stubGlobal(
      "fetch",
      buildFazDMockFetch({
        nowUtcMs: nowMs,
        baseTempC: 15.0
      })
    );

    // Batch 0, batchSize 2 -> TR-16 Bursa (bursa-tr) + TR-34 İstanbul (tr-34-istanbul)
    const warmRes = await getWarmRoute(
      new NextRequest(
        "http://localhost/api/internal/warm?mode=synoptic&tier=TOP16&batch=0&batchSize=2&deriveModels=1",
        { headers: { Authorization: "Bearer faz-d-warm-secret" } }
      )
    );
    expect(warmRes.status).toBe(200);
    const report = await warmRes.json();
    expect(report).toMatchObject({
      mode: "synoptic",
      tier: "TOP16",
      processed: 2,
      succeeded: 2,
      failed: 0
    });
    expect(report.cloudFlushed.snapshots).toBeGreaterThanOrEqual(2);
    expect(report.cloudFlushed.synoptic).toBeGreaterThanOrEqual(12);

    // Bulut kasasında L3 snapshot ve ayrıştırılmış sinoptik küp anahtarları hazır
    expect(store.has("atmos:v5:snap:bursa-tr16")).toBe(true);
    expect(store.has("atmos:v5:snap:tr:TR-34")).toBe(true);
    expect(store.has("atmos:v5:syn:hybrid:bursa-tr16")).toBe(true);

    // Vercel soğuk başlatma simülasyonu: tüm RAM + yerel disk önbellekleri silinir, Open-Meteo %100 503 çöker!
    const freshEmptyDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "atmos-fazd-cold-")
    );
    try {
      process.env.ATMOS_DATA_DIR = freshEmptyDir;
      resetWeatherRuntimeCachesForTests();
      evictSnapshotMemoryForTests();
      evictStateLedgerMemoryForTests();
      evictSynopticCubeRamForTests();
      resetOpenMeteoClientForTests();

      const coldOpenMeteoCalls: string[] = [];
      vi.stubGlobal(
        "fetch",
        buildFazDMockFetch({
          nowUtcMs: nowMs + 60_000,
          failAllOpenMeteo: true,
          openMeteoCalls: coldOpenMeteoCalls
        })
      );

      const [bursaTarget, istanbulTarget] = buildWarmTargets("TOP16").slice(0, 2);

      const bursaWeather = await fetchWeatherBundle(bursaTarget);
      expect(bursaWeather.freshness?.status).toBe("live");
      expect(bursaWeather.freshness?.sourceTier).toBe("cloud-vault");

      const istWeather = await fetchWeatherBundle(istanbulTarget);
      expect(istWeather.freshness?.status).toBe("live");
      expect(istWeather.freshness?.sourceTier).toBe("cloud-vault");

      const bursaModelsRes = await getModelsRoute(
        new NextRequest(
          "http://localhost/api/models?id=bursa-tr&name=Bursa&lat=40.2308&lon=29.0133&elevation=100&pc=TR-16&cc=TR"
        )
      );
      expect(bursaModelsRes.status).toBe(200);
      const bursaModels = (await bursaModelsRes.json()) as MultiModelBundle;
      expect(bursaModels.temp2m.length).toBeGreaterThan(0);
      expect(Object.keys(bursaModels.summary.precip72h)).toHaveLength(8);

      const istModelsRes = await getModelsRoute(
        new NextRequest(
          `http://localhost/api/models?id=${encodeURIComponent(istanbulTarget.id!)}&name=${encodeURIComponent(istanbulTarget.name)}&lat=${istanbulTarget.lat}&lon=${istanbulTarget.lon}&elevation=${istanbulTarget.elevation}&pc=TR-34&cc=TR`
        )
      );
      expect(istModelsRes.status).toBe(200);
      const istModels = (await istModelsRes.json()) as MultiModelBundle;
      expect(istModels.temp2m.length).toBeGreaterThan(0);
      expect(Object.keys(istModels.summary.precip72h)).toHaveLength(8);

      // L3 bulut kasası ve sinoptik küp ön-ısıtıldığı için 0 Open-Meteo isteği atıldı!
      expect(coldOpenMeteoCalls).toHaveLength(0);
    } finally {
      fs.rmSync(freshEmptyDir, { recursive: true, force: true });
    }
  });

  it("4. Track 2 (mode=mgm-l4): 0 Open-Meteo çağrısıyla TR-16 + TR-01 + TR-02 L4 Kalman defterlerini toplar ve il/ilçe izolasyonunu %100 korur", async () => {
    const { store, transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    const nowMs = Date.now();

    // Önceden bursa-tr16-dist kovanına bir ilçe kaydı yazıp buluta flush edelim ki Track 2'nin bu kovana 0 bayt dokunduğunu kanıtlayalım
    recordBursaDistrictStationObservationsToLedger(
      [
        {
          stationId: "MGM_17676",
          lat: 40.1069,
          lon: 29.1292,
          elevationM: 1850,
          tempC: 2.4
        }
      ],
      nowMs,
      true
    );
    flushAllPendingLedgersSync();
    await flushPendingLedgersToCloud();
    const distSentinelBefore = store.get("atmos:v5:ledger:bursa-tr16-dist")?.value;
    expect(distSentinelBefore).toBeTruthy();

    evictStateLedgerMemoryForTests();

    const openMeteoCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazDMockFetch({
        nowUtcMs: nowMs,
        failAllOpenMeteo: true,
        openMeteoCalls
      })
    );

    // ALL_81_PROVINCE_CODES ilk 3 ili: TR-16 (Bursa), TR-01 (Adana), TR-02 (Adıyaman)
    const report = await runMgmL4HarvestBatch({
      batchIndex: 0,
      batchSize: 3,
      concurrency: 3,
      nowMs
    });

    expect(openMeteoCalls).toHaveLength(0);
    expect(report).toMatchObject({
      mode: "mgm-l4",
      batchIndex: 0,
      batchSize: 3,
      totalProvinces: 81,
      totalBatches: 27,
      processed: 3,
      succeeded: 3,
      failed: 0
    });
    expect(report.stationsRecorded).toBeGreaterThanOrEqual(4);
    expect(report.ledgersFlushed).toBe(3);

    expect(store.has("atmos:v5:ledger:bursa-tr16")).toBe(true);
    expect(store.has("atmos:v5:ledger:tr:TR-01")).toBe(true);
    expect(store.has("atmos:v5:ledger:tr:TR-02")).toBe(true);
    // bursa-tr16-dist kovanı tek bayt bile değişmedi!
    expect(store.get("atmos:v5:ledger:bursa-tr16-dist")?.value).toBe(
      distSentinelBefore
    );

    // Soğuk başlatma sonrası buluttan geri yükleyip çapraz il ve sınır dışı istasyon sızıntısı olmadığını doğrula
    const coldLedgerDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "atmos-fazd-l4cold-")
    );
    try {
      process.env.ATMOS_DATA_DIR = coldLedgerDir;
      evictStateLedgerMemoryForTests();

      await hydrateLedgerShardFromCloud("TR-16", {
        includeBursaDistrict: false
      });
      await hydrateLedgerShardFromCloud("TR-16", {
        includeBursaDistrict: true
      });
      await hydrateLedgerShardFromCloud("TR-01");
      await hydrateLedgerShardFromCloud("TR-02");

      const tr16Pts = getStationHistoryFromLedger(undefined, 72, nowMs + 1000);
      const tr16Ids = tr16Pts.map((p) => p.stationId);
      expect(tr16Ids).toContain("17116-OSM");
      expect(tr16Ids).toContain("NİLÜFER");
      // Sınır dışı LTFJ, LTBG, Yenişehir LTBR ve diğer iller kanonik Bursa L4 defterine ASLA giremez!
      expect(tr16Ids).not.toContain("LTFJ");
      expect(tr16Ids).not.toContain("LTBG");
      expect(tr16Ids).not.toContain("LTBR");
      expect(tr16Ids).not.toContain("MGM_19272");
      expect(tr16Ids).not.toContain("MGM_17265");

      const tr16DistPts = getBursaDistrictStationHistoryFromLedger(
        72,
        nowMs + 1000
      );
      expect(tr16DistPts.map((p) => p.stationId)).toEqual(["MGM_17676"]);

      const tr01Pts = getProvinceStationHistoryFromLedger(
        "TR-01",
        72,
        nowMs + 1000
      );
      expect(tr01Pts.map((p) => p.stationId)).toEqual(["MGM_19272"]);
      expect(tr01Pts[0].tempC).toBe(19.6);

      const tr02Pts = getProvinceStationHistoryFromLedger(
        "TR-02",
        72,
        nowMs + 1000
      );
      expect(tr02Pts.map((p) => p.stationId)).toEqual(["MGM_17265"]);
      expect(tr02Pts[0].tempC).toBe(11.4);
    } finally {
      fs.rmSync(coldLedgerDir, { recursive: true, force: true });
    }
  });

  it("5. Kısmi Hata Yalıtımı: Batch içindeki tek bir il çöktüğünde diğer iller tamamlanır ve buluta yazılır", async () => {
    const { store, transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    const nowMs = Date.now();
    // İstanbul (~41.01°K) için tüm Open-Meteo çağrıları 503 çöksün, Bursa (40.2308°K) sağlıklı çalışsın
    vi.stubGlobal(
      "fetch",
      buildFazDMockFetch({
        nowUtcMs: nowMs,
        failOpenMeteoForLatPredicate: (lat) => lat > 40.85
      })
    );

    const report = await runSynopticPrewarmBatch({
      tier: "TOP16",
      batchIndex: 0,
      batchSize: 2,
      concurrency: 2
    });

    expect(report.processed).toBe(2);
    expect(report.succeeded).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.results[0]).toMatchObject({
      id: "bursa-tr",
      provinceCode: "TR-16",
      ok: true,
      modelsDerived: true
    });
    expect(report.results[1]).toMatchObject({
      provinceCode: "TR-34",
      ok: false,
      modelsDerived: false
    });
    expect(report.results[1].error).toBeTruthy();

    // Sağlıklı tamamlanan Bursa kasası ve sinoptik küpü buluta eksiksiz yazıldı
    expect(store.has("atmos:v5:snap:bursa-tr16")).toBe(true);
    expect(store.has("atmos:v5:syn:forecast:bursa-tr16")).toBe(true);
  });

  it("6. RED-05 (Memoized AST), GitHub Actions İş Akışı Kontratı & 11 Kilitli Bursa Dosyası SHA-256 Kilidi", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const exts = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
    const forbiddenDirectServerModules = new Set([
      "lib/prewarm-engine.ts",
      "lib/open-meteo-client.ts",
      "lib/synoptic-cube.ts",
      "lib/cloud-kv.ts",
      "lib/snapshot-store.ts",
      "lib/state-ledger.ts",
      "lib/provinces/catalog-1102.ts",
      "lib/provinces/mgm-national-live.ts",
      "app/api/internal/warm/route.ts"
    ]);
    const forbiddenTransitiveModules = new Set([
      "lib/prewarm-engine.ts",
      "lib/open-meteo-client.ts",
      "lib/synoptic-cube.ts",
      "lib/snapshot-store.ts",
      "lib/provinces/catalog-1102.ts",
      "lib/provinces/mgm-national-live.ts",
      "app/api/internal/warm/route.ts"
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
        const directRel = path.relative(repoRoot, directRes).replace(/\\/g, "/");
        if (forbiddenDirectServerModules.has(directRel)) {
          violations.push(`DIRECT: ${path.relative(repoRoot, entry)} -> ${directRel}`);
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
            violations.push(`NODE_BUILTIN: ${path.relative(repoRoot, cur)} -> ${spec}`);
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

    // GitHub Actions zamanlayıcı kontratı (.github/workflows veya ops/workflows şablonu)
    const activeWorkflowPath = path.join(
      repoRoot,
      ".github/workflows/atmos-prewarm.yml"
    );
    const templateWorkflowPath = path.join(
      repoRoot,
      "ops/workflows/atmos-prewarm.yml"
    );
    const workflowPath = fs.existsSync(activeWorkflowPath)
      ? activeWorkflowPath
      : templateWorkflowPath;
    expect(fs.existsSync(workflowPath)).toBe(true);
    const wfText = fs.readFileSync(workflowPath, "utf8");
    expect(wfText).toContain('cron: "10 * * * *"');
    expect(wfText).toContain("workflow_dispatch:");
    expect(wfText).toContain("cancel-in-progress: false");
    expect(wfText).toContain("set +x");
    expect(wfText).toContain("CRON_SECRET");
    expect(wfText).toContain("VERCEL_AUTOMATION_BYPASS_SECRET");
    expect(wfText).toContain("x-vercel-protection-bypass");
    expect(wfText).toContain("mode=mgm-l4&batch=${batch}&batchSize=27");
    expect(wfText).toContain(
      "mode=synoptic&tier=${TIER}&batch=${batch}&batchSize=4&deriveModels=1"
    );

    // 11 kilitli Bursa dosyası SHA-256 doğrulaması
    const verifyOut = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts/verify-bursa-immutability.mjs")],
      { cwd: repoRoot, encoding: "utf8" }
    );
    expect(verifyOut).toContain("[SHA256-OK]");
  });
});
