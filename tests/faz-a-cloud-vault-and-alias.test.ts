import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getModelsRoute } from "../app/api/models/route";
import { GET as getWeatherRoute } from "../app/api/weather/route";
import {
  buildCloudLedgerShardKey,
  buildCloudSnapshotShardKey,
  CLOUD_BURSA_DISTRICT_LEDGER_KEY,
  CLOUD_KV_GZIP_PREFIX,
  cloudKvGetJson,
  cloudKvSetJson,
  type CloudKvTransport,
  decodeCloudKvPayload,
  encodeCloudKvPayload,
  isCloudKvEnabled,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import {
  clearClientForecastSessionForTests,
  readCachedModelsBundleSync,
  readCachedWeatherBundleSync,
  writeCachedModelsBundle,
  writeCachedWeatherBundle
} from "../lib/client-forecast-cache";
import {
  CLOUD_FRESH_SERVE_MAX_AGE_MS,
  formatSourceTierTr,
  LIVE_FRESHNESS_MAX_AGE_MS
} from "../lib/forecast-resilience";
import { CORE_MODEL_META } from "../lib/model-registry";
import { foldTrCatalog, TR_NATIONAL_CATALOG } from "../lib/provinces/catalog-1102";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  canonicalizeProvinceCenterIdAlias,
  evictSnapshotMemoryForTests,
  flushPendingSnapshotsToCloud,
  getModelsSnapshotFromDisk,
  getWeatherSnapshotFromDisk,
  hydrateSnapshotShardFromCloud,
  resetSnapshotStoreForTests,
  saveModelsSnapshotToDisk,
  saveWeatherSnapshotToDisk
} from "../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  flushPendingLedgersToCloud,
  getBursaDistrictStationHistoryFromLedger,
  getPriorCalibratedRunsFromLedger,
  getSameHour24hResidualFromLedger,
  getStationHistoryFromLedger,
  hydrateLedgerShardFromCloud,
  makeLedgerLocationKey,
  recordBursaDistrictStationObservationsToLedger,
  recordStationObservationsToLedger,
  recordTargetResidualToLedger,
  resetStateLedgerForTests,
  saveCalibratedRunToLedger
} from "../lib/state-ledger";
import { DEFAULT_LOCATION, PRESET_CITIES } from "../lib/weather-client";
import type { GeoLocation } from "../lib/weather-types";
import {
  fetchMultiModelBundle,
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../lib/weather";

function createInMemoryCloudKv() {
  const store = new Map<string, { value: string; ttlSeconds: number }>();
  const getCalls: string[] = [];
  const setCalls: Array<{ key: string; ttlSeconds: number; byteLen: number }> = [];

  const transport: CloudKvTransport = {
    async get(key: string) {
      getCalls.push(key);
      return store.get(key)?.value ?? null;
    },
    async set(key: string, encodedValue: string, ttlSeconds: number) {
      setCalls.push({ key, ttlSeconds, byteLen: encodedValue.length });
      store.set(key, { value: encodedValue, ttlSeconds });
      return true;
    }
  };

  return { store, getCalls, setCalls, transport };
}

function buildFazAMockUpstream(opts: {
  nowUtcMs: number;
  tempC?: number;
  failAll?: boolean;
  openMeteoCounter?: { count: number };
}) {
  const utcOffsetSec = 10800;
  const localStartMs =
    Math.floor((opts.nowUtcMs + utcOffsetSec * 1000) / 3600_000) * 3600_000;
  const utcStartMs = Math.floor(opts.nowUtcMs / 3600_000) * 3600_000;

  const localTimes = Array.from({ length: 192 }, (_, i) =>
    new Date(localStartMs + i * 3600_000).toISOString().slice(0, 16)
  );
  const utcTimes = Array.from({ length: 264 }, (_, i) =>
    new Date(utcStartMs + (i - 72) * 3600_000).toISOString().slice(0, 16)
  );
  const ensUtcTimes = Array.from({ length: 192 }, (_, i) =>
    new Date(utcStartMs + i * 3600_000).toISOString().slice(0, 16)
  );
  const min15Times = Array.from({ length: 24 }, (_, i) =>
    new Date(localStartMs + i * 900_000).toISOString().slice(0, 16)
  );
  const dailyDates = Array.from({ length: 8 }, (_, d) =>
    new Date(localStartMs + d * 86_400_000).toISOString().slice(0, 10)
  );

  const baseT = opts.tempC ?? 13.5;
  const modelIds = [
    CORE_MODEL_META.ecmwfIfs.apiModel,
    CORE_MODEL_META.ecmwfAifs.apiModel,
    CORE_MODEL_META.icon.apiModel,
    CORE_MODEL_META.ukmo.apiModel,
    CORE_MODEL_META.meteofrance.apiModel,
    CORE_MODEL_META.gfs.apiModel,
    CORE_MODEL_META.gem.apiModel,
    CORE_MODEL_META.jma.apiModel,
    "ecmwf_ifs025",
    "icon_global"
  ];

  return vi.fn(async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.includes("open-meteo.com")) {
      if (opts.openMeteoCounter) {
        opts.openMeteoCounter.count += 1;
      }
      if (opts.failAll) {
        return new Response("Service Unavailable", { status: 503 });
      }
    }

    const parsedUrl = new URL(url);
    const reqElev = Number(parsedUrl.searchParams.get("elevation") ?? 80);

    if (url.includes("api.open-meteo.com/v1/forecast") && url.includes("models=")) {
      const isGmt = url.includes("timezone=GMT");
      const tArr = isGmt ? utcTimes : localTimes;
      const hourlyObj: Record<string, unknown> = { time: tArr };
      for (const m of modelIds) {
        hourlyObj[`temperature_2m_${m}`] = tArr.map(() => baseT);
        hourlyObj[`dew_point_2m_${m}`] = tArr.map(() => baseT - 4);
        hourlyObj[`precipitation_${m}`] = tArr.map(() => 0);
        hourlyObj[`snowfall_${m}`] = tArr.map(() => 0);
        hourlyObj[`weather_code_${m}`] = tArr.map(() => 1);
        hourlyObj[`wind_speed_10m_${m}`] = tArr.map(() => 12);
        hourlyObj[`wind_gusts_10m_${m}`] = tArr.map(() => 19);
        hourlyObj[`wind_direction_10m_${m}`] = tArr.map(() => 45);
        hourlyObj[`pressure_msl_${m}`] = tArr.map(() => 1017);
        hourlyObj[`cloud_cover_${m}`] = tArr.map(() => 25);
        hourlyObj[`shortwave_radiation_${m}`] = tArr.map(() => 160);
        hourlyObj[`temperature_850hPa_${m}`] = tArr.map(() => baseT - 8);
        hourlyObj[`temperature_700hPa_${m}`] = tArr.map(() => baseT - 15);
        hourlyObj[`wind_speed_700hPa_${m}`] = tArr.map(() => 24);
        hourlyObj[`wind_direction_700hPa_${m}`] = tArr.map(() => 50);
        hourlyObj[`cape_${m}`] = tArr.map(() => 35);
        hourlyObj[`lifted_index_${m}`] = tArr.map(() => 3);
      }
      return new Response(
        JSON.stringify({
          elevation: reqElev,
          timezone: isGmt ? "GMT" : "Europe/Istanbul",
          utc_offset_seconds: isGmt ? 0 : utcOffsetSec,
          current: { time: tArr[0], temperature_2m: baseT },
          hourly: hourlyObj
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("api.open-meteo.com/v1/forecast")) {
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => baseT),
        apparent_temperature: localTimes.map(() => baseT - 0.7),
        relative_humidity_2m: localTimes.map(() => 64),
        dew_point_2m: localTimes.map(() => baseT - 4),
        pressure_msl: localTimes.map(() => 1017),
        cloud_cover: localTimes.map(() => 25),
        shortwave_radiation: localTimes.map(() => 160),
        visibility: localTimes.map(() => 18000),
        uv_index: localTimes.map(() => 2),
        wind_speed_10m: localTimes.map(() => 12),
        wind_gusts_10m: localTimes.map(() => 19),
        wind_direction_10m: localTimes.map(() => 45),
        precipitation: localTimes.map(() => 0),
        precipitation_probability: localTimes.map(() => 5),
        rain: localTimes.map(() => 0),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => 1),
        cape: localTimes.map(() => 35),
        lifted_index: localTimes.map(() => 3),
        convective_inhibition: localTimes.map(() => -5),
        freezing_level_height: localTimes.map(() => 2400)
      };
      for (const hpa of CANONICAL_PRESSURE_LEVELS_11P) {
        hourlyObj[`temperature_${hpa}hPa`] = localTimes.map(
          () => baseT - (1000 - hpa) * 0.05
        );
        hourlyObj[`relative_humidity_${hpa}hPa`] = localTimes.map(() => 58);
        hourlyObj[`wind_speed_${hpa}hPa`] = localTimes.map(() => 22);
        hourlyObj[`wind_direction_${hpa}hPa`] = localTimes.map(() => 50);
        hourlyObj[`geopotential_height_${hpa}hPa`] = localTimes.map(
          () => (1000 - hpa) * 10 + 110
        );
      }
      return new Response(
        JSON.stringify({
          elevation: reqElev,
          timezone: "Europe/Istanbul",
          utc_offset_seconds: utcOffsetSec,
          current: {
            time: localTimes[0],
            temperature_2m: baseT,
            apparent_temperature: baseT - 0.7,
            relative_humidity_2m: 64,
            dew_point_2m: baseT - 4,
            pressure_msl: 1017,
            cloud_cover: 25,
            wind_speed_10m: 12,
            wind_gusts_10m: 19,
            wind_direction_10m: 45,
            precipitation: 0,
            rain: 0,
            snowfall: 0,
            weather_code: 1,
            is_day: 1
          },
          minutely_15: {
            time: min15Times,
            temperature_2m: min15Times.map(() => baseT),
            precipitation: min15Times.map(() => 0),
            rain: min15Times.map(() => 0),
            snowfall: min15Times.map(() => 0),
            weather_code: min15Times.map(() => 1),
            wind_gusts_10m: min15Times.map(() => 16),
            lightning_potential: min15Times.map(() => 0),
            cape: min15Times.map(() => 30)
          },
          hourly: hourlyObj,
          daily: {
            time: dailyDates,
            weather_code: dailyDates.map(() => 1),
            temperature_2m_max: dailyDates.map(() => baseT + 4),
            temperature_2m_min: dailyDates.map(() => baseT - 4),
            precipitation_sum: dailyDates.map(() => 0),
            precipitation_probability_max: dailyDates.map(() => 5),
            wind_speed_10m_max: dailyDates.map(() => 18),
            uv_index_max: dailyDates.map(() => 3),
            sunrise: dailyDates.map((d) => `${d}T08:02`),
            sunset: dailyDates.map((d) => `${d}T17:41`)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("ensemble-api.open-meteo.com")) {
      const ensHourly: Record<string, unknown> = { time: ensUtcTimes };
      for (let m = 0; m < 8; m++) {
        const suffix = `ecmwf_aifs025_member0${m + 1}`;
        ensHourly[`temperature_2m_${suffix}`] = ensUtcTimes.map(
          () => baseT + (m - 4) * 0.15
        );
        ensHourly[`precipitation_${suffix}`] = ensUtcTimes.map(() => 0);
        ensHourly[`wind_gusts_10m_${suffix}`] = ensUtcTimes.map(() => 18);
        ensHourly[`cape_${suffix}`] = ensUtcTimes.map(() => 35);
      }
      return new Response(JSON.stringify({ hourly: ensHourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (url.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 20,
            pm2_5: 7,
            pm10: 14,
            ozone: 42,
            nitrogen_dioxide: 9,
            sulphur_dioxide: 2,
            dust: 3
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("{}", { status: 404 });
  });
}

describe("ATMOS v5 — Faz A: Upstash Redis L3/L4 Bulut Kasası, Next.js 16 after(), İl-Merkezi Alias & Tazelik Hizalaması", () => {
  let tmpDataDir: string;

  const swapFreshEmptyDataDir = () => {
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-faza-vault-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
  };

  beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_SNAPSHOT_PATH;
    delete process.env.ATMOS_LEDGER_PATH;
    swapFreshEmptyDataDir();
    resetCloudKvForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetCloudKvForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_DATA_DIR;
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });

  it("1. lib/cloud-kv.ts: Upstash REST JSON protokolü, gz1: Gzip sıkıştırma, shard anahtar şeması ve sıfır-çökme hata yalıtımı", async () => {
    // Ortam değişkenleri yokken kapalı
    expect(isCloudKvEnabled()).toBe(false);
    expect(await cloudKvGetJson("atmos:test")).toBeNull();
    expect(await cloudKvSetJson("atmos:test", { ok: true }, 60)).toBe(false);

    // Shard anahtar adlandırması
    expect(buildCloudSnapshotShardKey("TR-16")).toBe("atmos:v5:snap:bursa-tr16");
    expect(buildCloudSnapshotShardKey("GLOBAL")).toBe("atmos:v5:snap:global");
    expect(buildCloudSnapshotShardKey("TR-34")).toBe("atmos:v5:snap:tr:TR-34");

    expect(buildCloudLedgerShardKey("TR-16")).toBe("atmos:v5:ledger:bursa-tr16");
    expect(buildCloudLedgerShardKey("GLOBAL")).toBe("atmos:v5:ledger:global");
    expect(buildCloudLedgerShardKey("TR-06")).toBe("atmos:v5:ledger:tr:TR-06");
    expect(CLOUD_BURSA_DISTRICT_LEDGER_KEY).toBe(
      "atmos:v5:ledger:bursa-tr16-dist"
    );

    // Gzip + Base64 ("gz1:") sıkıştırma ve düz JSON fallback okuma
    const sampleObj = {
      version: 5,
      city: "Bursa",
      series: Array.from({ length: 240 }, (_, i) => ({ h: i, t: 12.4 }))
    };
    const rawJsonLen = JSON.stringify(sampleObj).length;
    const encoded = encodeCloudKvPayload(sampleObj);
    expect(encoded.startsWith(CLOUD_KV_GZIP_PREFIX)).toBe(true);
    expect(encoded.length).toBeLessThan(rawJsonLen * 0.35);
    expect(decodeCloudKvPayload<typeof sampleObj>(encoded)).toEqual(sampleObj);
    expect(
      decodeCloudKvPayload<{ plain: number }>(JSON.stringify({ plain: 42 }))
    ).toEqual({ plain: 42 });
    expect(decodeCloudKvPayload("gz1:!!!bozuk-base64!!!")).toBeNull();

    // Gerçek Upstash REST fetch protokolü (POST ["SET", key, val, "EX", ttl] & ["GET", key])
    process.env.UPSTASH_REDIS_REST_URL = "https://mock-upstash.upstash.io/";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret-upstash-token";
    expect(isCloudKvEnabled()).toBe(true);

    process.env.ATMOS_DISABLE_CLOUD_KV = "1";
    expect(isCloudKvEnabled()).toBe(false);
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    expect(isCloudKvEnabled()).toBe(true);

    const restCommands: Array<{ url: string; auth: string | null; cmd: unknown }> = [];
    const remoteMap = new Map<string, string>();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const cmd = JSON.parse(String(init?.body ?? "[]")) as string[];
        restCommands.push({
          url,
          auth: headers.get("authorization"),
          cmd
        });
        if (cmd[0] === "SET") {
          remoteMap.set(cmd[1], cmd[2]);
          return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
        }
        if (cmd[0] === "GET") {
          return new Response(
            JSON.stringify({ result: remoteMap.get(cmd[1]) ?? null }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ error: "Unknown command" }), {
          status: 400
        });
      })
    );

    const setOk = await cloudKvSetJson("atmos:v5:snap:tr:TR-34", sampleObj, 259200);
    expect(setOk).toBe(true);
    expect(restCommands[0].url).toBe("https://mock-upstash.upstash.io");
    expect(restCommands[0].auth).toBe("Bearer secret-upstash-token");
    expect((restCommands[0].cmd as string[])[0]).toBe("SET");
    expect((restCommands[0].cmd as string[])[1]).toBe("atmos:v5:snap:tr:TR-34");
    expect((restCommands[0].cmd as string[])[2].startsWith("gz1:")).toBe(true);
    expect((restCommands[0].cmd as string[])[3]).toBe("EX");
    expect((restCommands[0].cmd as string[])[4]).toBe("259200");

    const loaded = await cloudKvGetJson<typeof sampleObj>("atmos:v5:snap:tr:TR-34");
    expect(loaded).toEqual(sampleObj);

    // Ağ hatası veya HTTP 500 durumunda asla fırlatmaz
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Socket hang up");
      })
    );
    expect(await cloudKvGetJson("atmos:v5:snap:tr:TR-34")).toBeNull();
    expect(await cloudKvSetJson("atmos:v5:snap:tr:TR-34", sampleObj, 60)).toBe(false);
  });

  it("2. 81 İl-Merkezi Alias Normalizasyonu (canonicalizeProvinceCenterIdAlias) & İlçe / Bursa Alt-Lokasyon / Rakım İzolasyon Kilidi", async () => {
    const centers = TR_NATIONAL_CATALOG.filter((e) => e.kind === "province_center");
    expect(centers).toHaveLength(81);

    for (const c of centers) {
      const platePadded =
        c.plateNumber < 10 ? `0${c.plateNumber}` : String(c.plateNumber);
      const slug = foldTrCatalog(c.name).replace(/\s+/g, "-");
      const expectedCanon =
        c.provinceCode === "TR-16" ? "bursa-tr" : c.id.toLowerCase();

      expect(canonicalizeProvinceCenterIdAlias(c.id, c.provinceCode)).toBe(
        expectedCanon
      );
      expect(
        canonicalizeProvinceCenterIdAlias(
          `tr-${platePadded}-${slug}`,
          c.provinceCode
        )
      ).toBe(expectedCanon);
      expect(
        canonicalizeProvinceCenterIdAlias(
          `tr-${platePadded}-${slug}-merkez`,
          c.provinceCode
        )
      ).toBe(expectedCanon);
      expect(
        canonicalizeProvinceCenterIdAlias(`${slug}-tr`, c.provinceCode)
      ).toBe(expectedCanon);
    }

    // İzolasyon kilitleri: ilçe doluysa, il kodu farklıysa veya Bursa alt-lokasyonuysa ASLA birleşmez
    expect(
      canonicalizeProvinceCenterIdAlias("istanbul-tr", "TR-34", "Kadıköy")
    ).toBe("istanbul-tr");
    expect(canonicalizeProvinceCenterIdAlias("istanbul-tr", "TR-41")).toBe(
      "istanbul-tr"
    );
    expect(canonicalizeProvinceCenterIdAlias("bursa-nilufer-tr", "TR-16")).toBe(
      "bursa-nilufer-tr"
    );
    expect(
      canonicalizeProvinceCenterIdAlias("bursa-osmangazi-etek-tr", "TR-16")
    ).toBe("bursa-osmangazi-etek-tr");
    expect(canonicalizeProvinceCenterIdAlias("bursa-uludag-tr", "TR-16")).toBe(
      "bursa-uludag-tr"
    );
    // Adana "Çukurova", Kocaeli "İzmit", Sakarya "Adapazarı", Hatay "Antakya" gerçek ilçeleri merkezle birleşmez
    expect(canonicalizeProvinceCenterIdAlias("tr-01-cukurova", "TR-01")).toBe(
      "tr-01-cukurova"
    );
    expect(canonicalizeProvinceCenterIdAlias("tr-41-izmit", "TR-41")).toBe(
      "tr-41-izmit"
    );
    expect(canonicalizeProvinceCenterIdAlias("tr-02-merkez", "TR-02", "Adıyaman Merkez")).toBe(
      "tr-02-merkez"
    );

    // E2E L3 Snapshot: istanbul-tr olarak kaydedilen paket tr-34-istanbul ve tr-34-istanbul-merkez ile okunur; Kadıköy ve +90m rakım reddedilir
    const nowMs = Date.parse("2026-12-02T09:00:00.000Z");
    vi.stubGlobal("fetch", buildFazAMockUpstream({ nowUtcMs: nowMs, tempC: 14.4 }));
    const istanbulPreset = PRESET_CITIES.find((c) => c.id === "istanbul-tr")!;
    const savedBundle = await fetchWeatherBundle(istanbulPreset);
    const savedModels = await fetchMultiModelBundle(
      istanbulPreset.lat,
      istanbulPreset.lon,
      {
        id: "istanbul-tr",
        provinceCode: "TR-34",
        elevation: 33
      }
    );

    saveWeatherSnapshotToDisk(savedBundle, nowMs, true, {
      provinceCode: "TR-34",
      elevationM: 33,
      id: "istanbul-tr"
    });
    saveModelsSnapshotToDisk(savedModels, nowMs, true, {
      provinceCode: "TR-34",
      elevationM: 33,
      id: "istanbul-tr"
    });

    const hitCatalogId = getWeatherSnapshotFromDisk(
      istanbulPreset.lat,
      istanbulPreset.lon,
      nowMs + 60_000,
      { provinceCode: "TR-34", elevationM: 33, id: "tr-34-istanbul" }
    );
    const hitMerkezAlias = getWeatherSnapshotFromDisk(
      istanbulPreset.lat,
      istanbulPreset.lon,
      nowMs + 60_000,
      {
        provinceCode: "TR-34",
        elevationM: 33,
        id: "tr-34-istanbul-merkez",
        district: "Merkez"
      }
    );
    const hitModelsAlias = getModelsSnapshotFromDisk(
      istanbulPreset.lat,
      istanbulPreset.lon,
      nowMs + 60_000,
      { provinceCode: "TR-34", elevationM: 33, id: "tr-34-istanbul" }
    );
    expect(hitCatalogId).not.toBeNull();
    expect(hitMerkezAlias).not.toBeNull();
    expect(hitModelsAlias).not.toBeNull();

    // İlçe kilidi (Kadıköy) ve dikey rakım kilidi (|Δelev| > 65m) sızıntıyı %100 reddeder
    expect(
      getWeatherSnapshotFromDisk(
        istanbulPreset.lat,
        istanbulPreset.lon,
        nowMs + 60_000,
        {
          provinceCode: "TR-34",
          elevationM: 33,
          id: "tr-34-kadikoy",
          district: "Kadıköy"
        }
      )
    ).toBeNull();
    expect(
      getWeatherSnapshotFromDisk(
        istanbulPreset.lat,
        istanbulPreset.lon,
        nowMs + 60_000,
        { provinceCode: "TR-34", elevationM: 130, id: "tr-34-istanbul" }
      )
    ).toBeNull();
  });

  it("3. Bulut L3 Kasası Cold-Start 0-Kota Okuma (cloud-vault), 15 dk Tazelik Hizalaması, Stale Bulut Kurtarma ve Pinned bursa-tr Koruması", async () => {
    expect(LIVE_FRESHNESS_MAX_AGE_MS).toBe(15 * 60 * 1000);
    expect(CLOUD_FRESH_SERVE_MAX_AGE_MS).toBe(15 * 60 * 1000);
    expect(formatSourceTierTr("cloud-vault")).toBe("Bulut Tahmin Kasası");

    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T09:00:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;
    const counter = { count: 0 };
    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: t0,
        tempC: 11.2,
        openMeteoCounter: counter
      })
    );

    // 1) İlk örnekte canlı çekim yapılır ve Bulut L3 kasasına flush edilir
    const liveWeather = await fetchWeatherBundle(ankara);
    const liveModels = await fetchMultiModelBundle(ankara.lat, ankara.lon, {
      id: "ankara-tr",
      provinceCode: "TR-06",
      elevation: 891
    });
    expect(liveWeather.freshness?.sourceTier).toBe("live");
    expect(liveModels.freshness?.sourceTier).toBe("live");
    expect(await flushPendingSnapshotsToCloud()).toBeGreaterThanOrEqual(1);
    expect(cloud.store.has("atmos:v5:snap:tr:TR-06")).toBe(true);

    // 2) Tamamen yeni sunucusuz (serverless) soğuk başlangıç: RAM + yerel disk silinir; 8 dk sonra (< 15 dk) tr-06-ankara alias'ı ile sorgulanır
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();
    swapFreshEmptyDataDir();
    vi.setSystemTime(t0 + 8 * 60 * 1000);
    counter.count = 0;

    const ankaraCatalogLoc: GeoLocation = {
      ...ankara,
      id: "tr-06-ankara",
      name: "Ankara Merkez"
    };
    const coldStartCloudWeather = await fetchWeatherBundle(ankaraCatalogLoc);
    const coldStartCloudModels = await fetchMultiModelBundle(
      ankara.lat,
      ankara.lon,
      {
        id: "tr-06-ankara",
        provinceCode: "TR-06",
        elevation: 891
      }
    );

    // 0 Open-Meteo çağrısı ile ~anında Bulut Tahmin Kasası'ndan döner!
    expect(counter.count).toBe(0);
    expect(coldStartCloudWeather.freshness?.status).toBe("live");
    expect(coldStartCloudWeather.freshness?.sourceTier).toBe("cloud-vault");
    expect(coldStartCloudWeather.location.id).toBe("tr-06-ankara");
    expect(coldStartCloudWeather.location.name).toBe("Ankara Merkez");
    expect(
      Math.abs(
        coldStartCloudWeather.hourly[2].temperature -
          liveWeather.hourly[2].temperature
      )
    ).toBeLessThan(0.5);
    expect(coldStartCloudModels.freshness?.status).toBe("live");
    expect(coldStartCloudModels.freshness?.sourceTier).toBe("cloud-vault");

    // 3) Singleflight + 120 sn Warm TTL doğrulaması (eşzamanlı 5 çağrı tek Redis GET yapar)
    resetSnapshotStoreForTests();
    swapFreshEmptyDataDir();
    const beforeGetCount = cloud.getCalls.length;
    const parallelHydrations = await Promise.all([
      hydrateSnapshotShardFromCloud("TR-06"),
      hydrateSnapshotShardFromCloud("TR-06"),
      hydrateSnapshotShardFromCloud("TR-06"),
      hydrateSnapshotShardFromCloud("TR-06"),
      hydrateSnapshotShardFromCloud("TR-06")
    ]);
    expect(parallelHydrations.every(Boolean)).toBe(true);
    expect(cloud.getCalls.length - beforeGetCount).toBe(1);
    // Warm TTL içinde ikinci çağrı 0 ek GET yapar
    expect(await hydrateSnapshotShardFromCloud("TR-06")).toBe(true);
    expect(cloud.getCalls.length - beforeGetCount).toBe(1);

    // 4) 25 dk sonra (> 15 dk CLOUD_FRESH_SERVE_MAX_AGE_MS) ve Open-Meteo 503 kesintisinde sourceTier: "cloud-vault" + status: "stale" döner
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();
    swapFreshEmptyDataDir();
    vi.setSystemTime(t0 + 25 * 60 * 1000);
    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: t0 + 25 * 60 * 1000,
        failAll: true,
        openMeteoCounter: counter
      })
    );

    const staleCloudWeather = await fetchWeatherBundle(ankara);
    const staleCloudModels = await fetchMultiModelBundle(ankara.lat, ankara.lon, {
      id: "ankara-tr",
      provinceCode: "TR-06",
      elevation: 891
    });
    expect(staleCloudWeather.freshness?.status).toBe("stale");
    expect(staleCloudWeather.freshness?.sourceTier).toBe("cloud-vault");
    expect(staleCloudModels.freshness?.status).toBe("stale");
    expect(staleCloudModels.freshness?.sourceTier).toBe("cloud-vault");

    // 5) Kanonik bursa-tr pinned koruması: TR-16 bulut kasasında pinned giriş asla elenmez
    vi.setSystemTime(t0);
    vi.stubGlobal("fetch", buildFazAMockUpstream({ nowUtcMs: t0, tempC: 12.8 }));
    const bursaCanonical = await fetchWeatherBundle(DEFAULT_LOCATION);
    saveWeatherSnapshotToDisk(bursaCanonical, t0, true, {
      provinceCode: "TR-16",
      elevationM: 100,
      id: "bursa-tr"
    });
    await flushPendingSnapshotsToCloud();
    expect(cloud.store.has("atmos:v5:snap:bursa-tr16")).toBe(true);

    // 6) İstemci Tazelik Hizalaması (15 dk LIVE_FRESHNESS_MAX_AGE_MS): 12. dakikada live, 18. dakikada stale
    clearClientForecastSessionForTests();
    writeCachedWeatherBundle(liveWeather, t0);
    writeCachedModelsBundle(liveModels, t0);

    const clientHit12m = readCachedWeatherBundleSync(
      ankaraCatalogLoc,
      t0 + 12 * 60 * 1000
    );
    const clientModels12m = readCachedModelsBundleSync(
      ankara.lat,
      ankara.lon,
      t0 + 12 * 60 * 1000,
      { id: "tr-06-ankara", provinceCode: "TR-06", elevation: 891 }
    );
    expect(clientHit12m?.freshness?.status).toBe("live");
    expect(clientModels12m?.freshness?.status).toBe("live");

    const clientHit18m = readCachedWeatherBundleSync(
      ankaraCatalogLoc,
      t0 + 18 * 60 * 1000
    );
    const clientModels18m = readCachedModelsBundleSync(
      ankara.lat,
      ankara.lon,
      t0 + 18 * 60 * 1000,
      { id: "tr-06-ankara", provinceCode: "TR-06", elevation: 891 }
    );
    expect(clientHit18m?.freshness?.status).toBe("stale");
    expect(clientModels18m?.freshness?.status).toBe("stale");
    clearClientForecastSessionForTests();
  });

  it("4. Bulut L4 Defter (state-ledger) Hidrasyonu ve Kanonik bursa-tr <-> Bursa İlçeleri Fiziksel Ayrımı", async () => {
    const nowMs = Date.parse("2026-12-02T10:00:00.000Z");
    const hourUtcKey = "2026-12-02T10:00";
    const cloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    // 1) Kanonik bursa-tr gözlemi (17116), hedef rezidüeli ve calibratedRuns kaydı + LTFJ komşu istasyon filtresi
    recordStationObservationsToLedger([
      {
        stationId: "17116",
        utcHourKey: hourUtcKey,
        observedAtMs: nowMs,
        lat: 40.2308,
        lon: 29.0133,
        elevationM: 100,
        tempC: 11.4,
        dewPointC: 6.2,
        pressureMslHpa: 1018.2,
        windSpeedKmh: 9.0,
        windDirDeg: 45,
        precipMmHr: 0,
        hasPrecip: false
      },
      {
        stationId: "LTFJ",
        utcHourKey: hourUtcKey,
        observedAtMs: nowMs,
        lat: 40.8986,
        lon: 29.3092,
        elevationM: 99,
        tempC: 99.9,
        dewPointC: 10,
        pressureMslHpa: 1015,
        windSpeedKmh: 20,
        windDirDeg: 180,
        precipMmHr: 0,
        hasPrecip: false
      }
    ]);

    const canonBursaKey = makeLedgerLocationKey(40.2308, 29.0133, {
      provinceCode: "TR-16",
      elevationM: 100
    });
    recordTargetResidualToLedger({
      locKey: canonBursaKey,
      utcHourKey: "2026-12-01T10:00",
      localDateYmd: "2026-12-01",
      localHour: 13,
      observedAtMs: nowMs - 24 * 3600 * 1000,
      observedTempC: 11.8,
      emosBaseTempC: 10.6,
      residualC: 1.2,
      regime: "OVA_INVERSION_CALM",
      precipMmHr: 0
    });
    saveCalibratedRunToLedger(canonBursaKey, {
      cycleId: "2026-12-02T00Z",
      createdAtMs: nowMs - 6 * 3600 * 1000,
      regime: "OVA_INVERSION_CALM",
      hours: {
        [hourUtcKey]: { tempC: 11.5, isWet: false, precipMmHr: 0, popPct: 5 }
      }
    });

    // 2) Bursa ilçesi (İnegöl 17984) gözlemi ve ilçe calibratedRuns kaydı -> ayrı fiziksel bulut anahtarına gider
    recordBursaDistrictStationObservationsToLedger(
      [
        {
          stationId: "17984",
          utcHourKey: hourUtcKey,
          observedAtMs: nowMs,
          lat: 40.0781,
          lon: 29.5133,
          elevationM: 295,
          tempC: 7.3
        }
      ],
      nowMs
    );
    const inegolKey = makeLedgerLocationKey(40.0781, 29.5133, {
      provinceCode: "TR-16",
      id: "tr-16-inegol",
      district: "İnegöl",
      elevationM: 295,
      isBursaDistrict: true
    });
    saveCalibratedRunToLedger(inegolKey, {
      cycleId: "2026-12-02T00Z",
      createdAtMs: nowMs - 6 * 3600 * 1000,
      regime: "COLD_POOL_INVERSION",
      hours: {
        [hourUtcKey]: { tempC: 7.1, isWet: false, precipMmHr: 0, popPct: 5 }
      }
    });

    const flushedLedgers = await flushPendingLedgersToCloud();
    expect(flushedLedgers).toBe(2);
    expect(cloud.store.has("atmos:v5:ledger:bursa-tr16")).toBe(true);
    expect(cloud.store.has("atmos:v5:ledger:bursa-tr16-dist")).toBe(true);

    // 3) Soğuk sunucu başlangıcı: bellek ve yerel disk tamamen sıfırlanır
    evictStateLedgerMemoryForTests();
    resetStateLedgerForTests();
    swapFreshEmptyDataDir();
    cloud.getCalls.length = 0;

    // Yalnızca Bursa İlçesi hidrate edildiğinde kanonik bursa-tr defterine DOKUNULMAZ!
    expect(
      await hydrateLedgerShardFromCloud("TR-16", { includeBursaDistrict: true })
    ).toBe(true);
    expect(cloud.getCalls).toEqual(["atmos:v5:ledger:bursa-tr16-dist"]);
    expect(getStationHistoryFromLedger(undefined, 72, nowMs)).toHaveLength(0);
    const distStations = getBursaDistrictStationHistoryFromLedger(undefined, 72, nowMs);
    expect(distStations).toHaveLength(1);
    expect(distStations[0].stationId).toBe("17984");
    expect(
      getPriorCalibratedRunsFromLedger(inegolKey, "2026-12-02T06Z")
    ).toHaveLength(1);

    // Şimdi kanonik TR-16 defterini hidrate et -> 17116, 24s rezidüel ve calibratedRuns geri gelir; LTFJ ve İnegöl sızmaz!
    expect(await hydrateLedgerShardFromCloud("TR-16")).toBe(true);
    const canonStations = getStationHistoryFromLedger(undefined, 72, nowMs);
    expect(canonStations.map((s) => s.stationId)).toEqual(["17116"]);
    expect(
      getSameHour24hResidualFromLedger({
        locKey: canonBursaKey,
        targetUtcMs: nowMs,
        currentRegime: "OVA_INVERSION_CALM"
      })
    ).toBeCloseTo(1.2, 2);
    expect(
      getPriorCalibratedRunsFromLedger(canonBursaKey, "2026-12-02T06Z")
    ).toHaveLength(1);
  });

  it("5. /api/weather ve /api/models Next.js 16 after() Arka Plan Bulut Flush ve Cold-Start X-Atmos-Source-Tier: cloud-vault E2E Testi", async () => {
    const nowMs = Date.now();
    const cloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const counter = { count: 0 };
    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: nowMs,
        tempC: 15.1,
        openMeteoCounter: counter
      })
    );

    // 1) /api/weather ve /api/models izmir-tr ile çağrılır -> after() fallback'i üzerinden buluta otomatik flush yapılır
    const resLiveW = await getWeatherRoute(
      new NextRequest("http://localhost:3006/api/weather?id=izmir-tr")
    );
    expect(resLiveW.status).toBe(200);
    expect(resLiveW.headers.get("X-Atmos-Source-Tier")).toBe("live");
    expect(resLiveW.headers.get("X-Atmos-Province")).toBe("TR-35");

    const resLiveM = await getModelsRoute(
      new NextRequest("http://localhost:3006/api/models?id=izmir-tr")
    );
    expect(resLiveM.status).toBe(200);
    expect(resLiveM.headers.get("X-Atmos-Source-Tier")).toBe("live");

    // Arka plan Promise.allSettled flush tamamlanmasını bekle
    await new Promise((r) => setTimeout(r, 25));
    expect(cloud.store.has("atmos:v5:snap:tr:TR-35")).toBe(true);
    expect(cloud.store.has("atmos:v5:ledger:tr:TR-35")).toBe(true);

    // 2) Soğuk sunucusuz başlangıç: tüm RAM ve yerel disk temizlenir; tr-35-izmir kanonik katalog kimliğiyle 0 Open-Meteo çağrısıyla okunur
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    swapFreshEmptyDataDir();
    counter.count = 0;

    const resCloudW = await getWeatherRoute(
      new NextRequest("http://localhost:3006/api/weather?id=tr-35-izmir")
    );
    expect(resCloudW.status).toBe(200);
    expect(resCloudW.headers.get("X-Atmos-Freshness")).toBe("live");
    expect(resCloudW.headers.get("X-Atmos-Source-Tier")).toBe("cloud-vault");
    expect(resCloudW.headers.get("X-Atmos-Province")).toBe("TR-35");

    const resCloudM = await getModelsRoute(
      new NextRequest("http://localhost:3006/api/models?id=tr-35-izmir")
    );
    expect(resCloudM.status).toBe(200);
    expect(resCloudM.headers.get("X-Atmos-Freshness")).toBe("live");
    expect(resCloudM.headers.get("X-Atmos-Source-Tier")).toBe("cloud-vault");

    expect(counter.count).toBe(0);
  });

  it("6. forceFreshUpstream: true L1/Bulut Short-Circuit'i Atlayıp L4 Defteri Yine Hidrate Eder & Yıkıcı Olmayan Bulut Birleştirmesi Eski Kayıtla Yeniyi Ezmez", async () => {
    const t0 = Date.parse("2026-12-02T09:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(t0);

    const cloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const trabzon = PRESET_CITIES.find((c) => c.id === "trabzon-tr")!;
    const counter = { count: 0 };
    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: t0,
        tempC: 12.0,
        openMeteoCounter: counter
      })
    );

    await fetchWeatherBundle(trabzon);
    await flushPendingSnapshotsToCloud();
    await flushPendingLedgersToCloud();

    // Soğuk başlangıçta forceFreshUpstream: true verilirse taze bulut kasası atlanır ve canlı Open-Meteo çekilir
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    swapFreshEmptyDataDir();
    counter.count = 0;

    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: t0 + 3 * 60 * 1000,
        tempC: 16.5,
        openMeteoCounter: counter
      })
    );
    vi.setSystemTime(t0 + 3 * 60 * 1000);

    const forcedLive = await fetchWeatherBundle(
      { ...trabzon, id: "tr-61-trabzon" },
      { forceFreshUpstream: true }
    );
    expect(counter.count).toBeGreaterThan(0);
    expect(forcedLive.freshness?.sourceTier).toBe("live");
    expect(forcedLive.hourly[2].temperature).toBeGreaterThan(14.5);

    // Yıkıcı olmayan birleştirme: yerel bellekte daha yeni (t0+3dk, 16.5°C) kayıt varken buluttaki eski (t0, 12.0°C) kayıt yeniyi ezmez!
    await hydrateSnapshotShardFromCloud("TR-61", { force: true });
    const afterMerge = getWeatherSnapshotFromDisk(
      trabzon.lat,
      trabzon.lon,
      t0 + 4 * 60 * 1000,
      { provinceCode: "TR-61", elevationM: 39, id: "trabzon-tr" }
    );
    expect(afterMerge).not.toBeNull();
    expect(afterMerge?.savedAtMs).toBe(t0 + 3 * 60 * 1000);
    expect(afterMerge?.bundle.hourly[2].temperature).toBeGreaterThan(14.5);
  });

  it("7. RED-05 İstemci Yalıtımı: components/** ve context/** sunucu modüllerini doğrudan import etmez ve dolaylı grafikte snapshot-store, catalog-1102, specs veya statik node:* %0.00 bulunur", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const exts = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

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
        if (fs.existsSync(base + e) && fs.statSync(base + e).isFile()) return base + e;
      }
      for (const e of exts) {
        const idxFile = path.join(base, "index" + e);
        if (fs.existsSync(idxFile) && fs.statSync(idxFile).isFile()) return idxFile;
      }
      return base;
    };

    const specCache = new Map<string, string[]>();
    const extractRuntimeSpecifiers = (fileAbs: string): string[] => {
      const hit = specCache.get(fileAbs);
      if (hit) return hit;
      const code = fs.readFileSync(fileAbs, "utf8");
      const sf = ts.createSourceFile(fileAbs, code, ts.ScriptTarget.Latest, false);
      const specs: string[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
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

    // 1) cloud-kv.ts, snapshot-store.ts ve state-ledger.ts statik node:* importu içermez
    for (const serverSafeMod of [
      "lib/cloud-kv.ts",
      "lib/snapshot-store.ts",
      "lib/state-ledger.ts"
    ]) {
      const modSpecs = extractRuntimeSpecifiers(path.join(repoRoot, serverSafeMod));
      expect(
        modSpecs.filter(
          (s) => s.startsWith("node:") || s === "fs" || s === "path" || s === "zlib"
        )
      ).toEqual([]);
    }

    // 2) components/** ve context/** doğrudan yasaklı sunucu modüllerini import etmez
    const directForbiddenRelPatterns = [
      /^lib\/cloud-kv\.ts$/,
      /^lib\/snapshot-store\.ts$/,
      /^lib\/state-ledger\.ts$/,
      /^lib\/weather\.ts$/,
      /^lib\/provinces\/specs\//,
      /^lib\/provinces\/emos-weights\//,
      /^lib\/provinces\/catalog-1102\.ts$/,
      /^lib\/provinces\/mgm-national-live\.ts$/,
      /^lib\/provinces\/registry\.ts$/
    ];

    // 3) Dolaylı (transitive) grafikte snapshot-store, weather, specs, emos-weights, catalog-1102, mgm-national-live, registry ve statik node:* %0.00 bulunur
    const transitiveForbiddenRelPatterns = [
      /^lib\/snapshot-store\.ts$/,
      /^lib\/weather\.ts$/,
      /^lib\/provinces\/specs\//,
      /^lib\/provinces\/emos-weights\//,
      /^lib\/provinces\/catalog-1102\.ts$/,
      /^lib\/provinces\/mgm-national-live\.ts$/,
      /^lib\/provinces\/registry\.ts$/
    ];

    const clientRoots = [...walk("components"), ...walk("context")];
    expect(clientRoots.length).toBeGreaterThan(10);

    const violations: string[] = [];
    for (const entryFile of clientRoots) {
      for (const directSpec of extractRuntimeSpecifiers(entryFile)) {
        const directResolved = resolveMod(entryFile, directSpec);
        if (!directResolved) continue;
        const directRel = path.relative(repoRoot, directResolved).replace(/\\/g, "/");
        if (directForbiddenRelPatterns.some((re) => re.test(directRel))) {
          violations.push(`DIRECT: ${path.relative(repoRoot, entryFile)} -> ${directRel}`);
        }
      }

      const visited = new Set<string>();
      const queue = [entryFile];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const spec of extractRuntimeSpecifiers(cur)) {
          if (
            spec.startsWith("node:") ||
            spec === "fs" ||
            spec === "path" ||
            spec === "zlib"
          ) {
            violations.push(
              `NODE_BUILTIN: ${path.relative(repoRoot, entryFile)} -> ${spec}`
            );
            continue;
          }
          const resolved = resolveMod(cur, spec);
          if (!resolved) continue;
          const rel = path.relative(repoRoot, resolved).replace(/\\/g, "/");
          if (transitiveForbiddenRelPatterns.some((re) => re.test(rel))) {
            violations.push(
              `TRANSITIVE: ${path.relative(repoRoot, entryFile)} -> ${rel}`
            );
            continue;
          }
          if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            queue.push(resolved);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("8. Sıfır-Güven Birim Kalkanları: Sıcak izolat flush sonrası L1 RAM süresi dolunca 0 Open-Meteo & 0 gereksiz Redis GET ile döner + WeatherContext 5 dk canlı yenileme soğuma kilidi", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T10:00:00.000Z");
    vi.setSystemTime(t0);

    const memCloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(memCloud.transport);

    const omCounter = { count: 0 };
    const istanbul = PRESET_CITIES.find((c) => c.id === "istanbul-tr")!;

    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: t0,
        tempC: 14.2,
        openMeteoCounter: omCounter
      })
    );

    const warmInitial = await fetchWeatherBundle(istanbul);
    expect(warmInitial.freshness?.status).toBe("live");
    expect(omCounter.count).toBeGreaterThan(0);

    const flushed = await flushPendingSnapshotsToCloud();
    expect(flushed).toBeGreaterThan(0);
    await flushPendingLedgersToCloud();

    // L1 RAM 5 dk sonra düşsün ama aynı sıcak izolat 6. dakikada tekrar istek alsın (15 dk bulut penceresi içinde!)
    const t6m = t0 + 6 * 60 * 1000;
    vi.setSystemTime(t6m);
    const omBeforeWarmReuse = omCounter.count;
    const getsBeforeWarmReuse = memCloud.getCalls.length;

    vi.stubGlobal(
      "fetch",
      buildFazAMockUpstream({
        nowUtcMs: t6m,
        failAll: true,
        openMeteoCounter: omCounter
      })
    );

    const warmReused = await fetchWeatherBundle(istanbul);
    expect(warmReused.freshness?.status).toBe("live");
    expect(warmReused.freshness?.sourceTier).toBe("cloud-vault");
    // Aynı sıcak izolat 0 ekstra Open-Meteo çağrısı yapmalı
    expect(omCounter.count).toBe(omBeforeWarmReuse);
    // Warm TTL içinde gereksiz Redis GET çağrısı yapılmamalı (6 dk > 2 dk olduğu için max 1 snapshot GET olabilir, ama hemen 10 sn sonra 0 GET)
    expect(memCloud.getCalls.length - getsBeforeWarmReuse).toBeLessThanOrEqual(2);

    // Hemen 10 sn sonra tekrar çağrıldığında L1 RAM yeniden 15 dk kalan ömürle dolduğu için 0 GET + 0 Open-Meteo
    vi.setSystemTime(t6m + 10_000);
    const getsAfterFill = memCloud.getCalls.length;
    const cachedAgain = await fetchWeatherBundle(istanbul);
    expect(cachedAgain.freshness?.status).toBe("live");
    expect(cachedAgain.freshness?.sourceTier).toBe("cloud-vault");
    expect(omCounter.count).toBe(omBeforeWarmReuse);
    expect(memCloud.getCalls.length).toBe(getsAfterFill);

    // WeatherContext 5 dk arka plan canlı yenileme soğuma kilidi sözleşme doğrulaması
    const ctxPath = path.resolve(process.cwd(), "context/WeatherContext.tsx");
    const ctxSrc = fs.readFileSync(ctxPath, "utf8");
    expect(ctxSrc).toContain("lastLiveBackgroundRefreshMsRef");
    expect(ctxSrc).toContain("lastLiveBackgroundRefreshMsRef.current = 0");
    expect(ctxSrc).toContain("nowMs - lastLiveBackgroundRefreshMsRef.current >= 5 * 60 * 1000");
  });
});
