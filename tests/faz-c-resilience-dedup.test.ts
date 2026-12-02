import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getModelsRoute } from "../app/api/models/route";
import { GET as getWindGridRoute } from "../app/api/wind-grid/route";
import {
  type CloudKvBatchWriteItem,
  type CloudKvTransport,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "../lib/model-registry";
import {
  getOpenMeteoCircuitRemainingMs,
  OPEN_METEO_429_COOLDOWN_MS,
  resetOpenMeteoClientForTests,
  rewriteOpenMeteoUrlForApiKey,
  sanitizeTextForLogs,
  sanitizeUrlForLogs
} from "../lib/open-meteo-client";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  evictSnapshotMemoryForTests,
  resetSnapshotStoreForTests
} from "../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  resetStateLedgerForTests
} from "../lib/state-ledger";
import {
  evictSynopticCubeRamForTests,
  flushPendingSynopticWritesToCloud,
  resetSynopticCubeForTests
} from "../lib/synoptic-cube";
import { PRESET_CITIES } from "../lib/weather-client";
import type { GeoLocation, MultiModelBundle, WindGridBundle } from "../lib/weather-types";
import {
  buildCloudWindGridKey,
  fetchMultiModelBundle,
  fetchWeatherBundle,
  fetchWindGrid,
  resetWeatherRuntimeCachesForTests,
  snapWindGridBounds,
  WIND_GRID_CLOUD_FRESH_MS,
  WIND_GRID_CLOUD_STALE_MS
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

interface FazCMockOptions {
  synopticBaseUtcMs: number;
  liveWallUtcMs: number;
  modelBaseTempC?: number;
  liveMgmTempC?: number | null;
  failAllOpenMeteo?: boolean;
  failForecastOnly503?: boolean;
  openMeteoRateLimit429RetryAfter?: string | null;
  openMeteoCalls?: string[];
}

function buildFazCMockFetch(opts: FazCMockOptions) {
  const baseFloorUtcMs =
    Math.floor(opts.synopticBaseUtcMs / 3600_000) * 3600_000;
  const liveIso = new Date(opts.liveWallUtcMs).toISOString();
  const baseT = opts.modelBaseTempC ?? 12.0;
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
  const dailyDates = Array.from(new Set(localTimes.map((t) => t.slice(0, 10)))).slice(
    0,
    16
  );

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
          generated: Math.floor(opts.liveWallUtcMs / 1000),
          radar: { past: [], nowcast: [] }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("aviationweather.gov")) {
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;
      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilParam = (parsed.searchParams.get("il") ?? "").toLocaleLowerCase(
          "tr-TR"
        );
        if (ilParam.includes("istanbul") || ilParam.includes("i̇stanbul")) {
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
        const istNo = Number(
          parsed.searchParams.get("istno") ??
            parsed.searchParams.get("istNo") ??
            0
        );
        if (
          istNo === 17060 &&
          opts.liveMgmTempC !== undefined &&
          opts.liveMgmTempC !== null
        ) {
          return new Response(
            JSON.stringify([
              {
                istNo: 17060,
                sicaklik: opts.liveMgmTempC,
                nem: 64,
                aktuelBasinc: 1014,
                denizeIndirgenmisBasinc: 1018.2,
                ruzgarHiz: 16,
                ruzgarYon: 40,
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

    if (parsed.hostname.endsWith("open-meteo.com")) {
      opts.openMeteoCalls?.push(rawUrl);

      if (opts.openMeteoRateLimit429RetryAfter && parsed.hostname.includes("api.open-meteo.com") && !parsed.hostname.includes("ensemble-api") && !parsed.hostname.includes("air-quality-api") && !parsed.hostname.includes("previous-runs-api")) {
        return new Response(
          JSON.stringify({
            error: true,
            reason: `Minutely API request limit exceeded for url ${rawUrl}`
          }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": opts.openMeteoRateLimit429RetryAfter,
              "X-RateLimit-Remaining": "0"
            }
          }
        );
      }

      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }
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
      const lTimes = ensUtcTimes.slice(0, 240);
      const hourly: Record<string, unknown> = { time: lTimes };
      for (const k of CORE_MODEL_KEYS) {
        const apiId = CORE_MODEL_META[k].apiModel;
        hourly[`temperature_2m_${apiId}`] = lTimes.map(() => baseT);
        hourly[`temperature_2m_previous_day1_${apiId}`] = lTimes.map(() => baseT);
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
      const latParam = parsed.searchParams.get("latitude") ?? "40";
      const curParam = parsed.searchParams.get("current") ?? "";

      // Wind-grid 25 nokta çağrısı
      if (
        latParam.includes(",") &&
        curParam !== "wind_speed_10m,wind_direction_10m"
      ) {
        const nPts = latParam.split(",").length;
        const sSlice = ensUtcTimes.slice(0, 192);
        return new Response(
          JSON.stringify(
            Array.from({ length: nPts }, () => ({
              hourly: {
                time: sSlice,
                temperature_2m: sSlice.map(() => baseT),
                precipitation: sSlice.map(() => 0),
                relative_humidity_850hPa: sSlice.map(() => 60)
              }
            }))
          ),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (
        latParam.includes(",") &&
        curParam === "wind_speed_10m,wind_direction_10m"
      ) {
        const pts = Array.from({ length: 25 }, (_, i) => ({
          current: {
            wind_speed_10m: 18 + (i % 5) * 2,
            wind_direction_10m: 45
          }
        }));
        return new Response(JSON.stringify(pts), {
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
          const mTemp = Number((baseT + (idx % 4) * 0.4).toFixed(2));
          hObj[`temperature_2m_${mId}`] = utcTimes.map(() => mTemp);
          hObj[`dew_point_2m_${mId}`] = utcTimes.map(() => mTemp - 4);
          hObj[`precipitation_${mId}`] = utcTimes.map(() => 0.2);
          hObj[`snowfall_${mId}`] = utcTimes.map(() => 0);
          hObj[`weather_code_${mId}`] = utcTimes.map(() => 1);
          hObj[`wind_speed_10m_${mId}`] = utcTimes.map(() => 15);
          hObj[`wind_gusts_10m_${mId}`] = utcTimes.map(() => 24);
          hObj[`wind_direction_10m_${mId}`] = utcTimes.map(() => 40);
          hObj[`pressure_msl_${mId}`] = utcTimes.map(() => 1018);
          hObj[`cloud_cover_${mId}`] = utcTimes.map(() => 30);
          hObj[`shortwave_radiation_${mId}`] = utcTimes.map(() => 210);
          hObj[`temperature_850hPa_${mId}`] = utcTimes.map(() => 3.5);
          hObj[`temperature_700hPa_${mId}`] = utcTimes.map(() => -5.0);
          hObj[`wind_speed_850hPa_${mId}`] = utcTimes.map(() => 28);
          hObj[`wind_direction_850hPa_${mId}`] = utcTimes.map(() => 40);
          hObj[`wind_speed_700hPa_${mId}`] = utcTimes.map(() => 36);
          hObj[`wind_direction_700hPa_${mId}`] = utcTimes.map(() => 40);
          hObj[`cape_${mId}`] = utcTimes.map(() => 25);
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

      if (opts.failForecastOnly503) {
        return new Response("Forecast 503", { status: 503 });
      }

      const reqElev = Number(parsed.searchParams.get("elevation") ?? 33);
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => baseT),
        apparent_temperature: localTimes.map(() => baseT - 0.8),
        relative_humidity_2m: localTimes.map(() => 65),
        dew_point_2m: localTimes.map(() => baseT - 4),
        pressure_msl: localTimes.map(() => 1018),
        cloud_cover: localTimes.map(() => 30),
        shortwave_radiation: localTimes.map(() => 210),
        visibility: localTimes.map(() => 20000),
        uv_index: localTimes.map(() => 2),
        wind_speed_10m: localTimes.map(() => 15),
        wind_gusts_10m: localTimes.map(() => 24),
        wind_direction_10m: localTimes.map(() => 40),
        precipitation: localTimes.map(() => 0),
        precipitation_probability: localTimes.map(() => 5),
        rain: localTimes.map(() => 0),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => 1),
        cape: localTimes.map(() => 25),
        lifted_index: localTimes.map(() => 2),
        convective_inhibition: localTimes.map(() => -10),
        freezing_level_height: localTimes.map(() => 2400)
      };
      for (const p of CANONICAL_PRESSURE_LEVELS_11P) {
        const alt = Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.1903)));
        hourlyObj[`temperature_${p}hPa`] = localTimes.map(
          () => baseT - (alt / 1000) * 6.0
        );
        hourlyObj[`relative_humidity_${p}hPa`] = localTimes.map(() => 55);
        hourlyObj[`wind_speed_${p}hPa`] = localTimes.map(() => 26);
        hourlyObj[`wind_direction_${p}hPa`] = localTimes.map(() => 40);
        hourlyObj[`geopotential_height_${p}hPa`] = localTimes.map(() => alt);
      }

      return new Response(
        JSON.stringify({
          latitude: Number(latParam),
          longitude: Number(parsed.searchParams.get("longitude") ?? 29),
          elevation: Number.isFinite(reqElev) ? reqElev : 33,
          timezone: "Europe/Istanbul",
          utc_offset_seconds: 10800,
          current: {
            time: localTimes[0],
            temperature_2m: baseT,
            apparent_temperature: baseT - 0.8,
            relative_humidity_2m: 65,
            dew_point_2m: baseT - 4,
            pressure_msl: 1018,
            cloud_cover: 30,
            wind_speed_10m: 15,
            wind_gusts_10m: 24,
            wind_direction_10m: 40,
            precipitation: 0,
            rain: 0,
            snowfall: 0,
            weather_code: 1,
            is_day: 1
          },
          hourly: hourlyObj,
          daily: {
            time: dailyDates,
            weather_code: dailyDates.map(() => 1),
            temperature_2m_max: dailyDates.map(() => baseT + 4),
            temperature_2m_min: dailyDates.map(() => baseT - 4),
            precipitation_sum: dailyDates.map(() => 0),
            precipitation_probability_max: dailyDates.map(() => 5),
            wind_speed_10m_max: dailyDates.map(() => 20),
            uv_index_max: dailyDates.map(() => 3),
            sunrise: dailyDates.map((d) => `${d}T08:05`),
            sunset: dailyDates.map((d) => `${d}T17:38`)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("{}", { status: 404 });
  });
}

describe("ATMOS v5 — Faz C: /api/models 0-Kota Türetme, /api/wind-grid Bulut Önbelleği, 429 Circuit-Breaker & OPEN_METEO_API_KEY", () => {
  let tmpDataDir: string;

  const swapFreshEmptyDataDir = () => {
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-fazc-dedup-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
  };

  beforeEach(() => {
    delete process.env.OPEN_METEO_API_KEY;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_SNAPSHOT_PATH;
    delete process.env.ATMOS_LEDGER_PATH;
    swapFreshEmptyDataDir();
    resetOpenMeteoClientForTests();
    resetCloudKvForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env.OPEN_METEO_API_KEY;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_DATA_DIR;
    resetOpenMeteoClientForTests();
    resetCloudKvForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });

  it("1. OPEN_METEO_API_KEY URL Dönüşümü & Sıfır-Sızıntı Log Maskeleme: Anahtar yokken URL değişmez; varken 6 hostun tamamı customer-* olur ve loglarda anahtar asla sızmaz", () => {
    const sixPublicUrls = [
      "https://api.open-meteo.com/v1/forecast?latitude=40.2308&longitude=29.0133",
      "https://ensemble-api.open-meteo.com/v1/ensemble?latitude=40.2308&longitude=29.0133",
      "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=40.2308&longitude=29.0133",
      "https://previous-runs-api.open-meteo.com/v1/forecast?latitude=40.2308&longitude=29.0133",
      "https://seasonal-api.open-meteo.com/v1/seasonal?latitude=40.2308&longitude=29.0133",
      "https://marine-api.open-meteo.com/v1/marine?latitude=40.42&longitude=28.90"
    ];

    // Anahtar yokken tek karakter bile değişmez
    for (const raw of sixPublicUrls) {
      expect(rewriteOpenMeteoUrlForApiKey(raw)).toBe(raw);
    }

    const secretKey = "om-commercial-secret-key-2026";
    process.env.OPEN_METEO_API_KEY = `  ${secretKey}  `;

    const expectedHosts = [
      "customer-api.open-meteo.com",
      "customer-ensemble-api.open-meteo.com",
      "customer-air-quality-api.open-meteo.com",
      "customer-previous-runs-api.open-meteo.com",
      "customer-seasonal-api.open-meteo.com",
      "customer-marine-api.open-meteo.com"
    ];

    sixPublicUrls.forEach((raw, idx) => {
      const rewritten = rewriteOpenMeteoUrlForApiKey(raw);
      const parsed = new URL(rewritten);
      expect(parsed.hostname).toBe(expectedHosts[idx]);
      expect(parsed.searchParams.get("apikey")).toBe(secretKey);
      // İkinci kez çağrıldığında idempotent kalır
      expect(rewriteOpenMeteoUrlForApiKey(rewritten)).toBe(rewritten);

      // Log maskeleme asla anahtarı sızdırmaz
      const sanitized = sanitizeUrlForLogs(rewritten);
      expect(sanitized).not.toContain(secretKey);
      expect(sanitized).toContain("apikey=***");
    });

    // Open-Meteo dışı servisler etkilenmez
    const mgmUrl = "https://servis.mgm.gov.tr/web/sondurumlar?istno=17116";
    expect(rewriteOpenMeteoUrlForApiKey(mgmUrl)).toBe(mgmUrl);
    expect(
      sanitizeTextForLogs(`Upstream failed at ${rewriteOpenMeteoUrlForApiKey(sixPublicUrls[0])}`)
    ).not.toContain(secretKey);
  });

  it("2. Host-Bazlı 429 Circuit-Breaker & Yapısal Tanı Logu: Retry-After=30 sonrası api.open-meteo.com devresi açılır, sonraki istekte 0 ağ çağrısıyla L3 kasasına düşer, ensemble-api etkilenmez ve Retry-After=0 tekil kurtarma korunur", async () => {
    const secretKey = "om-secret-429-test-key";
    process.env.OPEN_METEO_API_KEY = secretKey;

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const istanbul = PRESET_CITIES.find((c) => c.id === "istanbul-tr")!;
    const t0 = Date.now();

    // 1) Önce sağlıklı L3 snapshot oluştur
    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 13.4
      })
    );
    const healthy = await fetchWeatherBundle(istanbul);
    expect(healthy.freshness?.status).toBe("live");

    // 2) RAM temizle; api.open-meteo.com HTTP 429 + Retry-After: "30" döndürsün
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();
    const omCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0 + 60_000,
        openMeteoRateLimit429RetryAfter: "30",
        openMeteoCalls: omCalls
      })
    );

    const fallback1 = await fetchWeatherBundle(istanbul);
    expect(fallback1.freshness?.status).toBe("stale");
    expect(OPEN_METEO_429_COOLDOWN_MS).toBe(25_000);

    // api.open-meteo.com devresi ~30 sn açık, ancak ensemble-api.open-meteo.com 0 ms (etkilenmemiş)!
    const remApiMs = getOpenMeteoCircuitRemainingMs(
      "https://api.open-meteo.com/v1/forecast"
    );
    expect(remApiMs).toBeGreaterThanOrEqual(25_000);
    expect(remApiMs).toBeLessThanOrEqual(30_500);
    expect(
      getOpenMeteoCircuitRemainingMs(
        "https://ensemble-api.open-meteo.com/v1/ensemble"
      )
    ).toBe(0);

    // Tanı logu tek satırda status=429 ve host=api.open-meteo.com içerir; apikey ASLA sızmaz!
    const omLogs = warnSpy.mock.calls
      .map((args) => String(args[0] ?? ""))
      .filter((msg) => msg.includes("[ATMOS-OM-UPSTREAM]"));
    expect(omLogs.length).toBeGreaterThanOrEqual(1);
    expect(omLogs[0]).toContain("status=429");
    expect(omLogs[0]).toContain("host=api.open-meteo.com");
    expect(omLogs[0]).toContain("retryAfter=30");
    expect(omLogs.every((l) => !l.includes(secretKey))).toBe(true);

    // 3) Hemen sonraki istekte api.open-meteo.com'a 0 ağ çağrısı gider (sentetik X-Atmos-Circuit: open ile anında L3 kasasına düşer!)
    omCalls.length = 0;
    const fallback2 = await fetchWeatherBundle({
      ...istanbul,
      id: "tr-34-istanbul"
    });
    expect(fallback2.freshness?.status).toBe("stale");
    const apiHostCallsWhileOpen = omCalls.filter(
      (u) =>
        u.includes("customer-api.open-meteo.com") ||
        u.includes("//api.open-meteo.com")
    );
    expect(apiHostCallsWhileOpen).toEqual([]);

    // 4) Geriye uyumluluk: Retry-After: "0" ile ilk deneme 429, ikinci deneme 200 OK olduğunda devre AÇILMAZ!
    resetOpenMeteoClientForTests();
    let attemptCount = 0;
    const baseOkFetch = buildFazCMockFetch({
      synopticBaseUtcMs: t0,
      liveWallUtcMs: t0,
      modelBaseTempC: 14.0
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const u = String(input);
        if (
          (u.includes("customer-api.open-meteo.com") ||
            u.includes("//api.open-meteo.com")) &&
          !u.includes("models=") &&
          !(new URL(u).searchParams.get("latitude") ?? "").includes(",")
        ) {
          attemptCount += 1;
          if (attemptCount === 1) {
            return new Response(JSON.stringify({ reason: "transient 429" }), {
              status: 429,
              headers: { "Retry-After": "0" }
            });
          }
        }
        return baseOkFetch(input);
      })
    );

    const recovered = await fetchWeatherBundle(istanbul, {
      forceFreshUpstream: true
    });
    expect(attemptCount).toBe(2);
    expect(recovered.freshness?.status).toBe("live");
    expect(
      getOpenMeteoCircuitRemainingMs("https://api.open-meteo.com/v1/forecast")
    ).toBe(0);
  });

  it("3. /api/models (fetchMultiModelBundle) syn:hybrid Küpünden 0-Kota Türetme + GMT -> Europe/Istanbul (UTC+3) DST-Güvenli Saat Doğrulaması", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // t0 = 09:00Z (12:00 Europe/Istanbul UTC+3)
    const t0 = Date.parse("2026-12-02T09:00:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const istanbul = PRESET_CITIES.find((c) => c.id === "istanbul-tr")!;
    const omCalls: string[] = [];

    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 13.0,
        openMeteoCalls: omCalls
      })
    );

    // 1) fetchWeatherBundle ile syn:hybrid + syn:forecast buluta yazılır (L3 models snapshot yazılmadı!)
    await fetchWeatherBundle(istanbul);
    expect(await flushPendingSynopticWritesToCloud()).toBe(7);

    // 2) t0 + 20 dk (09:20Z = 12:20 TRT): RAM & yerel disk tamamen sıfırlanır; Open-Meteo tüm uçlarda 503 döner
    const t20m = t0 + 20 * 60_000;
    vi.setSystemTime(t20m);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    swapFreshEmptyDataDir();
    omCalls.length = 0;

    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t20m,
        failAllOpenMeteo: true,
        openMeteoCalls: omCalls
      })
    );

    const derivedModels = await fetchMultiModelBundle(
      istanbul.lat,
      istanbul.lon,
      {
        id: "tr-34-istanbul",
        provinceCode: "TR-34",
        elevation: 33
      }
    );

    // 0 Open-Meteo isteği!
    expect(omCalls).toEqual([]);
    expect(derivedModels.freshness?.status).toBe("live");
    expect(derivedModels.freshness?.sourceTier).toBe("cloud-vault");
    expect(derivedModels.timezone).toBe("Europe/Istanbul");
    expect(derivedModels.utcOffsetSeconds).toBe(10800);
    expect(derivedModels.temp2m.length).toBeGreaterThanOrEqual(168);
    // 09:00Z GMT yerine 12:00 Europe/Istanbul yerel saatine çevrildi!
    expect(derivedModels.temp2m[0].time).toBe("2026-12-02T12:00");
    expect(derivedModels.temp2m[0].ecmwfIfs).toBeCloseTo(13.0, 1);
    expect(derivedModels.temp2m[0].ecmwfAifs).toBeCloseTo(13.4, 1);
    expect(derivedModels.summary.precip72h.ecmwfIfs).toBeGreaterThan(0);

    // /api/models HTTP rotası üzerinden de 0 Open-Meteo çağrısıyla X-Atmos-Source-Tier: cloud-vault döner
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();
    swapFreshEmptyDataDir();
    omCalls.length = 0;

    const routeRes = await getModelsRoute(
      new NextRequest("http://localhost:3006/api/models?id=istanbul-tr")
    );
    expect(routeRes.status).toBe(200);
    expect(routeRes.headers.get("X-Atmos-Freshness")).toBe("live");
    expect(routeRes.headers.get("X-Atmos-Source-Tier")).toBe("cloud-vault");
    const routeData = (await routeRes.json()) as MultiModelBundle;
    expect(routeData.temp2m[0].time).toBe("2026-12-02T12:00");
    expect(omCalls).toEqual([]);

    // 3) t0 + 5 saat (> 4s freshMs, <= 12s staleMs) ve Open-Meteo 503 iken yedek syn:hybrid'den stale kurtarılır!
    const t5h = t0 + 5 * 3600_000;
    vi.setSystemTime(t5h);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    resetSnapshotStoreForTests();
    swapFreshEmptyDataDir();

    const staleDerived = await fetchMultiModelBundle(
      istanbul.lat,
      istanbul.lon,
      {
        id: "istanbul-tr",
        provinceCode: "TR-34",
        elevation: 33
      }
    );
    expect(staleDerived.freshness?.status).toBe("stale");
    expect(staleDerived.freshness?.sourceTier).toBe("cloud-vault");
    expect(staleDerived.temp2m[0].time).toBe("2026-12-02T17:00"); // 09:00Z + 5s = 14:00Z = 17:00 TRT
  });

  it("4. /api/wind-grid 0.5° Snap + 45 dk Bulut Önbelleği & 6 saat Stale Kurtarma", async () => {
    expect(WIND_GRID_CLOUD_FRESH_MS).toBe(45 * 60_000);
    expect(WIND_GRID_CLOUD_STALE_MS).toBe(6 * 3600_000);

    // Yakın iki harita kaydırması 0.5° ızgarada aynı cacheKey'e düşer
    const panA = snapWindGridBounds({
      south: 40.08,
      west: 28.62,
      north: 40.44,
      east: 29.38
    });
    const panB = snapWindGridBounds({
      south: 40.19,
      west: 28.71,
      north: 40.41,
      east: 29.29
    });
    expect(panA.cacheKey).toBe("40.00,28.50,40.50,29.50");
    expect(panB.cacheKey).toBe(panA.cacheKey);

    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T10:00:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryCloudKv();
    setCloudKvTransportForTests(cloud.transport);
    const omCalls: string[] = [];

    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        openMeteoCalls: omCalls
      })
    );

    // 1) İlk GET /api/wind-grid -> after() üzerinden buluta yazar
    const resLive = await getWindGridRoute(
      new NextRequest(
        "http://localhost:3006/api/wind-grid?south=40.08&west=28.62&north=40.44&east=29.38"
      )
    );
    expect(resLive.status).toBe(200);
    expect(resLive.headers.get("X-Atmos-Source-Tier")).toBe("live");
    expect(resLive.headers.get("Cache-Control")).toContain("s-maxage=900");

    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 20));
    expect(cloud.store.has(buildCloudWindGridKey(panA.cacheKey))).toBe(true);

    // 2) Soğuk izolat, t0 + 20 dk (<= 45 dk) ve Open-Meteo 503 -> 0 Open-Meteo çağrısıyla live + cloud-vault döner!
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(t0 + 20 * 60_000);
    resetWeatherRuntimeCachesForTests();
    omCalls.length = 0;

    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0 + 20 * 60_000,
        failAllOpenMeteo: true,
        openMeteoCalls: omCalls
      })
    );

    const resCloudFresh = await getWindGridRoute(
      new NextRequest(
        "http://localhost:3006/api/wind-grid?south=40.19&west=28.71&north=40.41&east=29.29"
      )
    );
    expect(resCloudFresh.status).toBe(200);
    expect(resCloudFresh.headers.get("X-Atmos-Freshness")).toBe("live");
    expect(resCloudFresh.headers.get("X-Atmos-Source-Tier")).toBe("cloud-vault");
    expect(omCalls).toEqual([]);
    const freshGrid = (await resCloudFresh.json()) as WindGridBundle;
    expect(freshGrid.u).toHaveLength(25);

    // 3) Soğuk izolat, t0 + 2 saat (45 dk .. 6 saat) ve Open-Meteo 503 -> 503 fırlatmadan stale + cloud-vault döner!
    vi.setSystemTime(t0 + 2 * 3600_000);
    resetWeatherRuntimeCachesForTests();

    const staleGrid = await fetchWindGrid({
      south: 40.19,
      west: 28.71,
      north: 40.41,
      east: 29.29
    });
    expect(staleGrid.freshness?.status).toBe("stale");
    expect(staleGrid.freshness?.sourceTier).toBe("cloud-vault");
    expect(staleGrid.u).toHaveLength(25);
  });

  it("5. Kademe 2 L3 Kurtarmada Canlı MGM Yüzey Bindirmesi: forecastUrl 503 ve syn:forecast boşken L3 snapshot stale döner ve current.temperature güncel MGM gözlemiyle zenginleştirilir", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T10:00:00.000Z");
    vi.setSystemTime(t0);

    const istanbul: GeoLocation = PRESET_CITIES.find(
      (c) => c.id === "istanbul-tr"
    )!;

    // 1) t0: 11.0°C canlı koşu L3 yerel diske yazılır (bulut kapalı -> syn:forecast boş!)
    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 11.0,
        liveMgmTempC: 11.0
      })
    );
    const baseBundle = await fetchWeatherBundle(istanbul);
    expect(baseBundle.freshness?.status).toBe("live");
    expect(baseBundle.current.temperature).toBeLessThan(12.0);

    // 2) t0 + 35 dk: RAM sıfırlanır; forecastUrl 503 döner, ancak canlı MGM 17060 istasyonu 16.4°C ölçer!
    const t35m = t0 + 35 * 60_000;
    vi.setSystemTime(t35m);
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();

    vi.stubGlobal(
      "fetch",
      buildFazCMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t35m,
        modelBaseTempC: 11.0,
        liveMgmTempC: 16.4,
        failForecastOnly503: true
      })
    );

    const recoveredStale = await fetchWeatherBundle(istanbul);
    expect(recoveredStale.freshness?.status).toBe("stale");
    expect(recoveredStale.freshness?.sourceTier).toBe("disk-stale");
    // Canlı 16.4°C MGM gözlemi Kademe 2 L3 paketinin current ve hourly[0] sıcaklığına güvenli biçimde işlendi!
    expect(recoveredStale.current.temperature).toBeGreaterThan(15.0);
    expect(recoveredStale.hourly[0].temperature).toBe(
      recoveredStale.current.temperature
    );
  });

  it("6. RED-05 İstemci Yalıtımı & Bursa SHA-256 Kilidi: components/** ve context/** içinde open-meteo-client %0.00 import edilir ve 11 Bursa dosyası byte-identical kalır", () => {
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
      const visited = new Set<string>();
      const queue = [entry];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const spec of extractRuntimeSpecifiers(cur)) {
          const resolved = resolveMod(cur, spec);
          if (!resolved) continue;
          const rel = path.relative(repoRoot, resolved).replace(/\\/g, "/");
          if (
            rel === "lib/open-meteo-client.ts" ||
            rel === "lib/synoptic-cube.ts"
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

    const verifyOut = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts/verify-bursa-immutability.mjs")],
      { cwd: repoRoot, encoding: "utf8" }
    );
    expect(verifyOut).toContain("[SHA256-OK]");
  });
});
