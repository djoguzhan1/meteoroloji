import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getWeatherRoute } from "../app/api/weather/route";
import {
  CLOUD_KV_GZIP_PREFIX,
  type CloudKvBatchWriteItem,
  cloudKvMgetJson,
  cloudKvSetManyJson,
  type CloudKvTransport,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "../lib/model-registry";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import type { LaggedModelSeries } from "../lib/run-consistency";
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
  buildSynopticLocationToken,
  buildSynopticStreamKey,
  deserializeBursaStencilMap,
  deserializeLaggedRunsMap,
  deserializeMarmaraSstBundle,
  evictSynopticCubeRamForTests,
  flushPendingSynopticWritesToCloud,
  resetSynopticCubeForTests,
  serializeBursaStencilMap,
  serializeLaggedRunsMap,
  serializeMarmaraSstBundle,
  stageSynopticStreamWrite,
  SYNOPTIC_STREAM_POLICY,
  type SynopticStreamKind
} from "../lib/synoptic-cube";
import type {
  BursaStencilHourSlice,
  MarmaraSstBundle
} from "../lib/vertical-physics";
import { DEFAULT_LOCATION, PRESET_CITIES } from "../lib/weather-client";
import type { CoreModelKey, GeoLocation } from "../lib/weather-types";
import {
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../lib/weather";

function createInMemoryBatchCloudKv() {
  const store = new Map<string, { value: string; ttlSeconds: number }>();
  const getCalls: string[] = [];
  const mgetBatches: string[][] = [];
  const msetBatches: Array<Array<{ key: string; ttlSeconds: number }>> = [];

  const transport: CloudKvTransport = {
    async get(key: string) {
      getCalls.push(key);
      return store.get(key)?.value ?? null;
    },
    async set(key: string, encodedValue: string, ttlSeconds: number) {
      store.set(key, { value: encodedValue, ttlSeconds });
      return true;
    },
    async mget(keys: string[]) {
      mgetBatches.push([...keys]);
      return keys.map((k) => {
        getCalls.push(k);
        return store.get(k)?.value ?? null;
      });
    },
    async mset(entries: CloudKvBatchWriteItem[]) {
      msetBatches.push(
        entries.map((e) => ({ key: e.key, ttlSeconds: e.ttlSeconds }))
      );
      for (const item of entries) {
        store.set(item.key, {
          value: item.encodedValue,
          ttlSeconds: item.ttlSeconds
        });
      }
      return entries.length;
    }
  };

  return { store, getCalls, mgetBatches, msetBatches, transport };
}

interface FazBMockOptions {
  /** Sinoptik küp üretiminin yapıldığı referans başlangıç zamanı (UTC ms) */
  synopticBaseUtcMs: number;
  /** Anlık duvar saati (MGM/METAR veriZamani/reportTime için, UTC ms) */
  liveWallUtcMs: number;
  /** Model temel 2m sıcaklığı (°C) */
  modelBaseTempC?: number;
  /** Canlı MGM/METAR sıcaklığına eklenecek fark (°C) */
  liveObsTempDeltaC?: number;
  /** Tüm Open-Meteo uçlarını HTTP 503 ile başarısız kıl */
  failAllOpenMeteo?: boolean;
  /** Marmara SST (°C) */
  marmaraSstC?: number;
  /** Çağrılan Open-Meteo akış türlerini kaydeden dizi */
  openMeteoStreamCalls?: SynopticStreamKind[];
}

function buildFazBMockFetch(opts: FazBMockOptions) {
  const baseFloorUtcMs =
    Math.floor(opts.synopticBaseUtcMs / 3600_000) * 3600_000;
  const liveIso = new Date(opts.liveWallUtcMs).toISOString();
  const baseT = opts.modelBaseTempC ?? 12.0;
  const obsDelta = opts.liveObsTempDeltaC ?? 0;
  const sstC = opts.marmaraSstC ?? 14.2;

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
  const min15Times = Array.from({ length: 24 }, (_, j) =>
    new Date(baseFloorUtcMs + trtOffsetMs + j * 15 * 60_000)
      .toISOString()
      .slice(0, 16)
  );

  const recordOpenMeteo = (kind: SynopticStreamKind) => {
    opts.openMeteoStreamCalls?.push(kind);
  };

  return vi.fn(async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);

    // 1. Canlı RainViewer Doppler Radar (0 Open-Meteo kotası)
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

    // 2. Canlı AviationWeather METAR Ağı (0 Open-Meteo kotası)
    if (parsed.hostname.includes("aviationweather.gov")) {
      const idsParam = (parsed.searchParams.get("ids") ?? "").toUpperCase();
      const reqSet = new Set(
        idsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
      const metars = [
        {
          icaoId: "LTFM",
          name: "Istanbul Airport",
          lat: 41.275,
          lon: 28.751,
          elev: 99,
          obsTime: Math.floor(opts.liveWallUtcMs / 1000),
          reportTime: liveIso,
          temp: Number((baseT + obsDelta).toFixed(1)),
          dewp: Number((baseT + obsDelta - 4.0).toFixed(1)),
          wdir: 35,
          wspd: 12,
          altim: 1018.4,
          rawOb: "LTFM 021020Z 03512KT 9999 FEW035 14/10 Q1018"
        },
        {
          icaoId: "LTFJ",
          name: "Istanbul Sabiha Gokcen",
          lat: 40.898,
          lon: 29.309,
          elev: 95,
          obsTime: Math.floor(opts.liveWallUtcMs / 1000),
          reportTime: liveIso,
          temp: Number((baseT + obsDelta).toFixed(1)),
          dewp: Number((baseT + obsDelta - 4.0).toFixed(1)),
          wdir: 30,
          wspd: 11,
          altim: 1018.4,
          rawOb: "LTFJ 021020Z 03011KT 9999 SCT030 14/10 Q1018"
        },
        {
          icaoId: "LTAC",
          name: "Ankara Esenboga",
          lat: 40.128,
          lon: 32.995,
          elev: 953,
          obsTime: Math.floor(opts.liveWallUtcMs / 1000),
          reportTime: liveIso,
          temp: Number((baseT + obsDelta - 1.2).toFixed(1)),
          dewp: Number((baseT + obsDelta - 5.2).toFixed(1)),
          wdir: 25,
          wspd: 9,
          altim: 1020.1,
          rawOb: "LTAC 021020Z 02509KT 9999 FEW040 11/07 Q1020"
        },
        {
          icaoId: "LTBR",
          name: "Bursa Yenisehir",
          lat: 40.255,
          lon: 29.563,
          elev: 233,
          obsTime: Math.floor(opts.liveWallUtcMs / 1000),
          reportTime: liveIso,
          temp: Number((baseT + obsDelta - 0.6).toFixed(1)),
          dewp: Number((baseT + obsDelta - 4.5).toFixed(1)),
          wdir: 40,
          wspd: 8,
          altim: 1019.0,
          rawOb: "LTBR 021020Z 04008KT 9999 FEW035 11/07 Q1019"
        },
        {
          icaoId: "LTCE",
          name: "Erzurum",
          lat: 39.953,
          lon: 41.19,
          elev: 1758,
          obsTime: Math.floor(opts.liveWallUtcMs / 1000),
          reportTime: liveIso,
          temp: -4.2,
          dewp: -8.0,
          wdir: 70,
          wspd: 5,
          altim: 1026.0,
          rawOb: "LTCE 021020Z 07005KT CAVOK M04/M08 Q1026"
        }
      ];
      return new Response(
        JSON.stringify(metars.filter((m) => reqSet.has(m.icaoId))),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 3. Canlı MGM İstasyon & ALARO Servisi (0 Open-Meteo kotası)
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
        if (ilParam.includes("ankara")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 90601,
                ilPlaka: 6,
                il: "Ankara",
                ilce: "Keçiören",
                enlem: 39.9727,
                boylam: 32.8637,
                yukseklik: 891,
                sondurumIstNo: 17130,
                saatlikTahminIstNo: 17130,
                gunlukTahminIstNo: 90601
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilParam.includes("bursa")) {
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
            parsed.searchParams.get("merkezid") ??
            0
        );
        if (istNo === 17060 || istNo === 17130 || istNo === 17116) {
          return new Response(
            JSON.stringify([
              {
                istNo,
                sicaklik: Number((baseT + obsDelta).toFixed(1)),
                nem: 66,
                aktuelBasinc: 1012,
                denizeIndirgenmisBasinc: 1018.4,
                ruzgarHiz: 12,
                ruzgarYon: 35,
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

    if (parsed.hostname.includes("opensensemap.org")) {
      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // --- Open-Meteo Sinoptik Akışları (8 Akış) ---
    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      recordOpenMeteo("marmara-sst");
      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }
      const mTimes = ensUtcTimes.slice(0, 192);
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: sstC },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => sstC)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      recordOpenMeteo("aqi");
      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 22,
            pm2_5: 7.5,
            pm10: 14.0,
            ozone: 44,
            nitrogen_dioxide: 9.2,
            sulphur_dioxide: 2.0,
            dust: 3.1
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      recordOpenMeteo("lagged");
      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }
      const lTimes = ensUtcTimes.slice(0, 360);
      const hourly: Record<string, unknown> = { time: lTimes };
      for (const k of CORE_MODEL_KEYS) {
        const apiId = CORE_MODEL_META[k].apiModel;
        hourly[`temperature_2m_${apiId}`] = lTimes.map(() => baseT);
        hourly[`temperature_2m_previous_day1_${apiId}`] = lTimes.map(
          () => baseT - 0.2
        );
        hourly[`temperature_2m_previous_day2_${apiId}`] = lTimes.map(
          () => baseT - 0.3
        );
        hourly[`temperature_2m_previous_day3_${apiId}`] = lTimes.map(
          () => baseT - 0.4
        );
        hourly[`precipitation_${apiId}`] = lTimes.map(() => 0);
        hourly[`precipitation_previous_day1_${apiId}`] = lTimes.map(() => 0);
        hourly[`precipitation_previous_day2_${apiId}`] = lTimes.map(() => 0);
      }
      return new Response(JSON.stringify({ hourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const isSubseasonal = parsed.searchParams.has("daily");
      recordOpenMeteo(isSubseasonal ? "subseasonal" : "ensemble");
      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }

      if (isSubseasonal) {
        const subDates = Array.from({ length: 31 }, (_, d) =>
          new Date(baseFloorUtcMs + d * 86_400_000).toISOString().slice(0, 10)
        );
        const daily: Record<string, unknown> = { time: subDates };
        for (let m = 1; m <= 10; m++) {
          const tag = String(m).padStart(2, "0");
          daily[`temperature_2m_max_gfs_seamless_member${tag}`] = subDates.map(
            () => baseT + 4 + m * 0.1
          );
          daily[`temperature_2m_min_gfs_seamless_member${tag}`] = subDates.map(
            () => baseT - 4 + m * 0.1
          );
          daily[`precipitation_sum_gfs_seamless_member${tag}`] = subDates.map(
            () => 0.2
          );
        }
        return new Response(JSON.stringify({ daily }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      const ensHourly: Record<string, unknown> = { time: ensUtcTimes };
      for (let m = 1; m <= 12; m++) {
        const suffix = `ecmwf_aifs025_member${String(m).padStart(2, "0")}`;
        ensHourly[`temperature_2m_${suffix}`] = ensUtcTimes.map(
          () => baseT + (m - 6) * 0.12
        );
        ensHourly[`precipitation_${suffix}`] = ensUtcTimes.map(() => 0);
        ensHourly[`wind_gusts_10m_${suffix}`] = ensUtcTimes.map(() => 18);
        ensHourly[`cape_${suffix}`] = ensUtcTimes.map(() => 30);
      }
      return new Response(JSON.stringify({ hourly: ensHourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("api.open-meteo.com")) {
      const latRaw = parsed.searchParams.get("latitude") ?? "40";
      if (latRaw.includes(",")) {
        recordOpenMeteo(
          latRaw.startsWith("40.23") ? "bursa-stencil" : "province-stencil"
        );
        if (opts.failAllOpenMeteo) {
          return new Response("Upstream 503", { status: 503 });
        }
        const sTimes = ensUtcTimes.slice(0, 192);
        const nineNodes = Array.from({ length: 9 }, (_, n) => ({
          hourly: {
            time: sTimes,
            temperature_2m: sTimes.map(() => baseT - n * 0.5),
            precipitation: sTimes.map(() => 0),
            relative_humidity_850hPa: sTimes.map(() => 64)
          }
        }));
        return new Response(JSON.stringify(nineNodes), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (parsed.searchParams.has("models")) {
        recordOpenMeteo("hybrid");
        if (opts.failAllOpenMeteo) {
          return new Response("Upstream 503", { status: 503 });
        }
        const modelIds = [
          ...Object.values(CORE_MODEL_META).map((m) => m.apiModel),
          "ecmwf_ifs025",
          "icon_global"
        ];
        const hObj: Record<string, unknown> = { time: utcTimes };
        for (const mId of modelIds) {
          hObj[`temperature_2m_${mId}`] = utcTimes.map(() => baseT);
          hObj[`dew_point_2m_${mId}`] = utcTimes.map(() => baseT - 4);
          hObj[`precipitation_${mId}`] = utcTimes.map(() => 0);
          hObj[`snowfall_${mId}`] = utcTimes.map(() => 0);
          hObj[`weather_code_${mId}`] = utcTimes.map(() => 1);
          hObj[`wind_speed_10m_${mId}`] = utcTimes.map(() => 14);
          hObj[`wind_gusts_10m_${mId}`] = utcTimes.map(() => 22);
          hObj[`wind_direction_10m_${mId}`] = utcTimes.map(() => 35);
          hObj[`pressure_msl_${mId}`] = utcTimes.map(() => 1018);
          hObj[`cloud_cover_${mId}`] = utcTimes.map(() => 25);
          hObj[`shortwave_radiation_${mId}`] = utcTimes.map(() => 220);
          hObj[`temperature_850hPa_${mId}`] = utcTimes.map(() => 4.0);
          hObj[`temperature_700hPa_${mId}`] = utcTimes.map(() => -4.5);
          hObj[`wind_speed_850hPa_${mId}`] = utcTimes.map(() => 26);
          hObj[`wind_direction_850hPa_${mId}`] = utcTimes.map(() => 35);
          hObj[`wind_speed_700hPa_${mId}`] = utcTimes.map(() => 34);
          hObj[`wind_direction_700hPa_${mId}`] = utcTimes.map(() => 35);
          hObj[`cape_${mId}`] = utcTimes.map(() => 30);
          hObj[`lifted_index_${mId}`] = utcTimes.map(() => 2);
        }
        return new Response(
          JSON.stringify({
            timezone: "GMT",
            utc_offset_seconds: 0,
            hourly: hObj
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      recordOpenMeteo("forecast");
      if (opts.failAllOpenMeteo) {
        return new Response("Upstream 503", { status: 503 });
      }
      const reqElev = Number(parsed.searchParams.get("elevation") ?? 50);
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => baseT),
        apparent_temperature: localTimes.map(() => baseT - 0.8),
        relative_humidity_2m: localTimes.map(() => 65),
        dew_point_2m: localTimes.map(() => baseT - 4),
        pressure_msl: localTimes.map(() => 1018),
        cloud_cover: localTimes.map(() => 25),
        shortwave_radiation: localTimes.map(() => 220),
        visibility: localTimes.map(() => 20000),
        uv_index: localTimes.map(() => 2),
        wind_speed_10m: localTimes.map(() => 14),
        wind_gusts_10m: localTimes.map(() => 22),
        wind_direction_10m: localTimes.map(() => 35),
        precipitation: localTimes.map(() => 0),
        precipitation_probability: localTimes.map(() => 5),
        rain: localTimes.map(() => 0),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => 1),
        cape: localTimes.map(() => 30),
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
        hourlyObj[`wind_direction_${p}hPa`] = localTimes.map(() => 35);
        hourlyObj[`geopotential_height_${p}hPa`] = localTimes.map(() => alt);
      }

      return new Response(
        JSON.stringify({
          latitude: Number(latRaw),
          longitude: Number(parsed.searchParams.get("longitude") ?? 29),
          elevation: Number.isFinite(reqElev) ? reqElev : 50,
          timezone: "Europe/Istanbul",
          utc_offset_seconds: 10800,
          current: {
            time: localTimes[0],
            temperature_2m: baseT,
            apparent_temperature: baseT - 0.8,
            relative_humidity_2m: 65,
            dew_point_2m: baseT - 4,
            pressure_msl: 1018,
            cloud_cover: 25,
            wind_speed_10m: 14,
            wind_gusts_10m: 22,
            wind_direction_10m: 35,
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
            wind_gusts_10m: min15Times.map(() => 20),
            lightning_potential: min15Times.map(() => 0),
            cape: min15Times.map(() => 20)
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
            sunrise: dailyDates.map((d) => `${d}T08:04`),
            sunset: dailyDates.map((d) => `${d}T17:39`)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("{}", { status: 404 });
  });
}

describe("ATMOS v5 — Faz B: Ayrıştırılmış Ham Sinoptik Küp (lib/synoptic-cube.ts) & 0-Kota Canlı MGM/METAR Tam Fizik Koşusu", () => {
  let tmpDataDir: string;

  const swapFreshEmptyDataDir = () => {
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-fazb-cube-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
  };

  beforeEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_ENABLE_SYNOPTIC_CUBE;
    delete process.env.ATMOS_DISABLE_SYNOPTIC_CUBE;
    delete process.env.ATMOS_SNAPSHOT_PATH;
    delete process.env.ATMOS_LEDGER_PATH;
    swapFreshEmptyDataDir();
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
    resetCloudKvForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    delete process.env.ATMOS_ENABLE_SYNOPTIC_CUBE;
    delete process.env.ATMOS_DISABLE_SYNOPTIC_CUBE;
    delete process.env.ATMOS_DATA_DIR;
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });

  it("1. cloudKvMgetJson & cloudKvSetManyJson Toplu Protokol Testi: Tek MGET ve tek /pipeline isteğiyle Gzip ('gz1:') okuma/yazma ve sıfır-fırlatma hata yalıtımı", async () => {
    // Kapalıyken sıfır ağ çağrısı
    expect(await cloudKvMgetJson(["k1", "k2"])).toEqual([null, null]);
    expect(
      await cloudKvSetManyJson([{ key: "k1", value: { a: 1 }, ttlSeconds: 60 }])
    ).toBe(0);

    process.env.UPSTASH_REDIS_REST_URL = "https://mock-fazb.upstash.io/";
    process.env.UPSTASH_REDIS_REST_TOKEN = "fazb-secret-token";

    const httpRequests: Array<{ url: string; auth: string | null; body: unknown }> =
      [];
    const remoteKv = new Map<string, string>();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const parsedBody = JSON.parse(String(init?.body ?? "null"));
        httpRequests.push({
          url,
          auth: headers.get("authorization"),
          body: parsedBody
        });

        if (url.endsWith("/pipeline") && Array.isArray(parsedBody)) {
          const results = parsedBody.map((cmd: string[]) => {
            if (cmd[0] === "SET") {
              remoteKv.set(cmd[1], cmd[2]);
              return { result: "OK" };
            }
            return { error: "Unsupported" };
          });
          return new Response(JSON.stringify(results), { status: 200 });
        }

        if (Array.isArray(parsedBody) && parsedBody[0] === "MGET") {
          const keys = parsedBody.slice(1) as string[];
          return new Response(
            JSON.stringify({ result: keys.map((k) => remoteKv.get(k) ?? null) }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({ error: "Bad request" }), {
          status: 400
        });
      })
    );

    const written = await cloudKvSetManyJson([
      {
        key: "atmos:v5:syn:forecast:TR-34:k1",
        value: { version: 5, stream: "forecast", temp: [11.2, 12.4] },
        ttlSeconds: 43200
      },
      {
        key: "atmos:v5:syn:hybrid:TR-34:k1",
        value: { version: 5, stream: "hybrid", models: 8 },
        ttlSeconds: 43200
      },
      {
        key: "atmos:v5:syn:ensemble:TR-34:k1",
        value: { version: 5, stream: "ensemble", members: 212 },
        ttlSeconds: 86400
      }
    ]);

    expect(written).toBe(3);
    // 3 anahtar TEK /pipeline HTTP isteğiyle yazıldı!
    expect(httpRequests).toHaveLength(1);
    expect(httpRequests[0].url).toBe("https://mock-fazb.upstash.io/pipeline");
    expect(httpRequests[0].auth).toBe("Bearer fazb-secret-token");
    const pipelineCmds = httpRequests[0].body as string[][];
    expect(pipelineCmds).toHaveLength(3);
    expect(pipelineCmds[0][0]).toBe("SET");
    expect(pipelineCmds[0][2].startsWith(CLOUD_KV_GZIP_PREFIX)).toBe(true);
    expect(pipelineCmds[0][3]).toBe("EX");
    expect(pipelineCmds[0][4]).toBe("43200");

    // 4 anahtar (3 mevcut + 1 eksik) TEK MGET HTTP isteğiyle okundu!
    const batchRead = await cloudKvMgetJson<{ stream?: string; members?: number }>([
      "atmos:v5:syn:forecast:TR-34:k1",
      "atmos:v5:syn:missing:TR-34:k1",
      "atmos:v5:syn:ensemble:TR-34:k1",
      "atmos:v5:syn:hybrid:TR-34:k1"
    ]);
    expect(httpRequests).toHaveLength(2);
    expect(httpRequests[1].url).toBe("https://mock-fazb.upstash.io");
    expect((httpRequests[1].body as string[])[0]).toBe("MGET");
    expect(batchRead[0]?.stream).toBe("forecast");
    expect(batchRead[1]).toBeNull();
    expect(batchRead[2]?.members).toBe(212);
    expect(batchRead[3]?.stream).toBe("hybrid");

    // Ağ çökmesi veya HTTP 500 durumunda asla hata fırlatmaz
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Upstash timeout");
      })
    );
    expect(await cloudKvMgetJson(["k1", "k2"])).toEqual([null, null]);
    expect(
      await cloudKvSetManyJson([{ key: "k1", value: { ok: 1 }, ttlSeconds: 60 }])
    ).toBe(0);
  });

  it("2. İç İçe Map Serileştirme Round-Trip Testi: LaggedModelSeries.utcTimeIndex, bursaStencilMap ve MarmaraSstBundle gerçek Map örneklerini kayıpsız geri kurar & <4 model hybrid reddedilir", () => {
    const sharedUtcIndex = new Map<string, number>([
      ["2026-12-02T09:00", 0],
      ["2026-12-02T10:00", 1],
      ["2026-12-02T11:00", 2]
    ]);
    const originalLagged = new Map<CoreModelKey, LaggedModelSeries>([
      [
        "ecmwfIfs",
        {
          modelKey: "ecmwfIfs",
          family: "ECMWF",
          utcTimeIndex: sharedUtcIndex,
          run0TempC: [12.1, 12.6, 13.0],
          runMinus1TempC: [11.9, 12.4, 12.8],
          runMinus2TempC: [11.8, 12.2, 12.7],
          run0PrecipMm: [0, 0.2, 0.4],
          initCycleUtcHour: 0
        }
      ],
      [
        "gfs",
        {
          modelKey: "gfs",
          family: "NOAA",
          utcTimeIndex: sharedUtcIndex,
          run0TempC: [12.4, 12.9, 13.2],
          runMinus1TempC: [12.0, 12.5, 13.0]
        }
      ]
    ]);

    const jsonRoundTripLagged = JSON.parse(
      JSON.stringify(serializeLaggedRunsMap(originalLagged))
    );
    const restoredLagged = deserializeLaggedRunsMap(jsonRoundTripLagged);
    expect(restoredLagged).toBeInstanceOf(Map);
    expect(restoredLagged.size).toBe(2);
    const ifsSeries = restoredLagged.get("ecmwfIfs")!;
    expect(ifsSeries.utcTimeIndex).toBeInstanceOf(Map);
    expect(ifsSeries.utcTimeIndex?.get("2026-12-02T10:00")).toBe(1);
    expect(ifsSeries.run0TempC).toEqual([12.1, 12.6, 13.0]);
    expect(ifsSeries.initCycleUtcHour).toBe(0);

    const originalStencil = new Map<string, BursaStencilHourSlice>([
      [
        "2026-12-02T10:00",
        {
          windwardSouthRh850Pct: 78,
          marineUpwindPrecipMmHr: 1.4,
          uludagSlopePrecipMmHr: 2.8,
          spatialNeighborhoodMm: [0.4, 0.6, 1.4, 2.8, 2.1, 0.5, 0.3, 1.1, 0.9],
          mudanyaTemp2mC: 13.2,
          orhaneliTemp2mC: 8.4
        }
      ]
    ]);
    const restoredStencil = deserializeBursaStencilMap(
      JSON.parse(JSON.stringify(serializeBursaStencilMap(originalStencil)))
    );
    expect(restoredStencil).toBeInstanceOf(Map);
    expect(restoredStencil.get("2026-12-02T10:00")?.uludagSlopePrecipMmHr).toBe(
      2.8
    );

    const originalSst: MarmaraSstBundle = {
      currentSstC: 14.35,
      hourlySstByUtc: new Map([
        ["2026-12-02T10:00", 14.35],
        ["2026-12-02T11:00", 14.4]
      ])
    };
    const restoredSst = deserializeMarmaraSstBundle(
      JSON.parse(JSON.stringify(serializeMarmaraSstBundle(originalSst)))
    );
    expect(restoredSst?.currentSstC).toBe(14.35);
    expect(restoredSst?.hourlySstByUtc).toBeInstanceOf(Map);
    expect(restoredSst?.hourlySstByUtc.get("2026-12-02T11:00")).toBe(14.4);

    // Doğrulama politikası ve <4 model hybrid reddi
    expect(SYNOPTIC_STREAM_POLICY.forecast.freshMs).toBe(3 * 3600_000);
    expect(SYNOPTIC_STREAM_POLICY.hybrid.freshMs).toBe(4 * 3600_000);
    expect(SYNOPTIC_STREAM_POLICY.ensemble.freshMs).toBe(6 * 3600_000);
    expect(SYNOPTIC_STREAM_POLICY.subseasonal.freshMs).toBe(24 * 3600_000);
    expect(SYNOPTIC_STREAM_POLICY.aqi.freshMs).toBe(2 * 3600_000);

    const cloud = createInMemoryBatchCloudKv();
    setCloudKvTransportForTests(cloud.transport);
    expect(
      stageSynopticStreamWrite(
        "atmos:v5:syn:hybrid:TR-34:test",
        "hybrid",
        {
          hourly: {
            time: ["2026-12-02T10:00"],
            temperature_2m_ecmwf_ifs: [12.0],
            temperature_2m_gfs_seamless: [12.2]
          }
        },
        Date.now()
      )
    ).toBe(false);
  });

  it("3. 0 Open-Meteo Kotası ile %100 Tam Fizik + Canlı MGM/METAR Yenilemesi ve Güncel Saat Hizalaması (İstanbul TR-34)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // t0 = 09:45Z (12:45 TRT) -> t0 + 25 dk = 10:10Z (13:10 TRT, hem 15dk L3 kasası doldu hem saat dilimi 12:00 -> 13:00 ilerledi!)
    const t0 = Date.parse("2026-12-02T09:45:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryBatchCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const istanbul: GeoLocation = PRESET_CITIES.find(
      (c) => c.id === "istanbul-tr"
    )!;
    const streamCalls: SynopticStreamKind[] = [];

    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 12.0,
        liveObsTempDeltaC: 0,
        openMeteoStreamCalls: streamCalls
      })
    );

    // 1) t0: Soğuk başlangıçta tüm 6 Open-Meteo akışı çekilir ve buluta flush edilir
    const initialRun = await fetchWeatherBundle(istanbul);
    expect(initialRun.freshness?.status).toBe("live");
    expect(initialRun.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);
    expect(initialRun.hourly[0].time).toBe("2026-12-02T12:00");
    expect(streamCalls.sort()).toEqual(
      [
        "aqi",
        "ensemble",
        "forecast",
        "hybrid",
        "lagged",
        "province-stencil",
        "subseasonal"
      ].sort()
    );

    const synFlushed = await flushPendingSynopticWritesToCloud();
    expect(synFlushed).toBe(7);
    expect(cloud.msetBatches).toHaveLength(1); // Tek /pipeline isteği!
    await flushPendingSnapshotsToCloud();
    await flushPendingLedgersToCloud();

    // 2) t0 + 25 dk (10:10Z = 13:10 TRT): 15 dk L3 bulut kasası dolmuş, ama 2s..24s sinoptik küp TAZE!
    // Tüm RAM ve yerel disk sıfırlanır (yeni serverless soğuk izolat). Open-Meteo tüm uçlarda 503 döner,
    // ancak canlı MGM (17060) + METAR (LTFM/LTFJ) +2.4°C daha sıcak (14.4°C) ölçüm verir!
    const t25 = t0 + 25 * 60_000;
    vi.setSystemTime(t25);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    swapFreshEmptyDataDir();
    streamCalls.length = 0;
    cloud.mgetBatches.length = 0;

    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t25,
        modelBaseTempC: 12.0,
        liveObsTempDeltaC: 2.4,
        failAllOpenMeteo: true,
        openMeteoStreamCalls: streamCalls
      })
    );

    const zeroQuotaLiveRun = await fetchWeatherBundle({
      ...istanbul,
      id: "tr-34-istanbul"
    });

    // 0 adet Open-Meteo çağrısı! Tek MGET ile 6 sinoptik akış çekildi!
    expect(streamCalls).toEqual([]);
    expect(cloud.mgetBatches).toHaveLength(1);
    expect(cloud.mgetBatches[0]).toHaveLength(7);

    expect(zeroQuotaLiveRun.freshness?.status).toBe("live");
    expect(zeroQuotaLiveRun.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);
    expect(zeroQuotaLiveRun.subseasonal).not.toBeNull();
    // Saat başlangıcı t0 (12:00) yerine t0 + 25 dk güncel saatine (13:00 TRT) hizalandı!
    expect(zeroQuotaLiveRun.hourly[0].time).toBe("2026-12-02T13:00");
    // Canlı +2.4°C MGM/METAR yüzey ölçümü tam fizik motoruna girdi!
    expect(zeroQuotaLiveRun.current.temperature).toBeGreaterThan(
      initialRun.current.temperature + 1.2
    );
  });

  it("4. Akış Bazlı Bağımsız TTL Yenileme (Kota Tasarrufu Kanıtı): t0 + 3s 30dk'da yalnızca forecast ve aqi yenilenir; hybrid, ensemble (96.9 br), lagged ve subseasonal (34.5 br) için 0 çağrı yapılır", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T08:00:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryBatchCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;
    const streamCalls: SynopticStreamKind[] = [];

    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 8.5,
        openMeteoStreamCalls: streamCalls
      })
    );

    await fetchWeatherBundle(ankara);
    await flushPendingSynopticWritesToCloud();
    await flushPendingSnapshotsToCloud();
    await flushPendingLedgersToCloud();
    expect(streamCalls).toHaveLength(6);

    // t0 + 3 saat 30 dakika: aqi (2s) ve forecast (3s) süresi doldu;
    // hybrid (4s), ensemble (6s), lagged (6s) ve subseasonal (24s) hâlâ TAZE!
    const t3h30m = t0 + (3 * 60 + 30) * 60_000;
    vi.setSystemTime(t3h30m);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    swapFreshEmptyDataDir();
    streamCalls.length = 0;

    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t3h30m,
        liveWallUtcMs: t3h30m,
        modelBaseTempC: 9.0,
        openMeteoStreamCalls: streamCalls
      })
    );

    const partialRefreshBundle = await fetchWeatherBundle(ankara, {
      forceFreshUpstream: true
    });

    expect(partialRefreshBundle.freshness?.status).toBe("live");
    expect(partialRefreshBundle.hybrid.activeModels.length).toBeGreaterThanOrEqual(
      8
    );
    expect(partialRefreshBundle.subseasonal).not.toBeNull();

    // Yalnızca forecast ve aqi Open-Meteo'ya gitti; ensemble, subseasonal, hybrid ve lagged 0 çağrı!
    expect([...streamCalls].sort()).toEqual(["aqi", "forecast"]);
    expect(streamCalls).not.toContain("ensemble");
    expect(streamCalls).not.toContain("subseasonal");
    expect(streamCalls).not.toContain("hybrid");
    expect(streamCalls).not.toContain("lagged");
  });

  it("5. Yedek Sinoptik Kurtarma (Open-Meteo 503 Kesintisinde Tam Fizik): t0 + 5 saatte L3 snapshot yokken bile <= 12s yedek sinoptik küp ile 503 fırlatılmadan tam 8-model kalibreli tahmin üretilir", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T06:00:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryBatchCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;
    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 9.4
      })
    );

    await fetchWeatherBundle(ankara);
    // Yalnızca sinoptik küpü buluta yaz, L3 snapshot kasasını yazma (tamamen boş L3 testi!)
    expect(await flushPendingSynopticWritesToCloud()).toBe(6);

    // t0 + 5 saat: forecast (3s taze / 12s yedek), hybrid (4s taze / 12s yedek) ve aqi (2s taze / 12s yedek) taze süresini geçti!
    const t5h = t0 + 5 * 3600_000;
    vi.setSystemTime(t5h);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    swapFreshEmptyDataDir();

    const attemptedStreams: SynopticStreamKind[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t5h,
        modelBaseTempC: 9.4,
        liveObsTempDeltaC: 1.8,
        failAllOpenMeteo: true,
        openMeteoStreamCalls: attemptedStreams
      })
    );

    const recovered = await fetchWeatherBundle(ankara);
    expect(Array.from(new Set(attemptedStreams)).sort()).toEqual(["aqi", "forecast", "hybrid"]);
    expect(recovered.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);
    expect(recovered.hourly[0].time).toBe("2026-12-02T14:00"); // 06:00Z + 5s = 11:00Z = 14:00 TRT
    expect(recovered.daily.length).toBe(15);
    expect(recovered.subseasonal).not.toBeNull();
  });

  it("6. Kanonik Bursa marmara-sst & bursa-stencil Sarmalama + Çapraz-İl İzolasyonu: TR-16 8 akışı 0 Open-Meteo ile geri okur; TR-34 İstanbul ve TR-25 Erzurum bursa-tr16 anahtarlarına 0 kez dokunur", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T08:00:00.000Z");
    vi.setSystemTime(t0);

    const cloud = createInMemoryBatchCloudKv();
    setCloudKvTransportForTests(cloud.transport);

    const streamCalls: SynopticStreamKind[] = [];
    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t0,
        modelBaseTempC: 11.6,
        marmaraSstC: 14.6,
        openMeteoStreamCalls: streamCalls
      })
    );

    // 1) Bursa /api/weather rotası çağrılır -> after() üzerinden tüm 8 sinoptik akış buluta yazılır
    const resBursa0 = await getWeatherRoute(
      new NextRequest("http://localhost:3006/api/weather?id=bursa-tr")
    );
    expect(resBursa0.status).toBe(200);
    await new Promise((r) => setTimeout(r, 25));

    expect(cloud.store.has("atmos:v5:syn:forecast:bursa-tr16")).toBe(true);
    expect(cloud.store.has("atmos:v5:syn:hybrid:bursa-tr16")).toBe(true);
    expect(cloud.store.has("atmos:v5:syn:marmara-sst:bursa-tr16")).toBe(true);
    expect(cloud.store.has("atmos:v5:syn:bursa-stencil:bursa-tr16")).toBe(true);

    // 2) t0 + 75 dk (> 60 dk: L3 15dk kasası VE vertical-physics.ts modül içi 10dk/60dk RAM önbellekleri tamamen doldu!)
    const t75m = t0 + 75 * 60_000;
    vi.setSystemTime(t75m);
    resetWeatherRuntimeCachesForTests();
    evictSynopticCubeRamForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    swapFreshEmptyDataDir();
    streamCalls.length = 0;

    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t0,
        liveWallUtcMs: t75m,
        modelBaseTempC: 11.6,
        failAllOpenMeteo: true,
        openMeteoStreamCalls: streamCalls
      })
    );

    const bursaColdHit = await fetchWeatherBundle(DEFAULT_LOCATION);
    expect(streamCalls).toEqual([]);
    expect(bursaColdHit.freshness?.status).toBe("live");
    expect(bursaColdHit.hybrid.engineMeta?.marmaraSstC).toBeCloseTo(14.6, 1);

    // 3) Çapraz-il ve rakım izolasyonu: TR-34 İstanbul ve TR-25 Erzurum sorguları bursa-tr16 anahtarlarına 0 kez dokunur!
    cloud.getCalls.length = 0;
    vi.stubGlobal(
      "fetch",
      buildFazBMockFetch({
        synopticBaseUtcMs: t75m,
        liveWallUtcMs: t75m,
        modelBaseTempC: 10.2,
        openMeteoStreamCalls: streamCalls
      })
    );

    const istanbul = PRESET_CITIES.find((c) => c.id === "istanbul-tr")!;
    const erzurum: GeoLocation = {
      id: "tr-25-erzurum",
      name: "Erzurum",
      admin1: "Erzurum",
      provinceCode: "TR-25",
      country: "Türkiye",
      countryCode: "TR",
      lat: 39.9058,
      lon: 41.2544,
      elevation: 1895,
      timezone: "Europe/Istanbul"
    };

    await fetchWeatherBundle(istanbul);
    await fetchWeatherBundle(erzurum);

    const touchedBursaKeys = cloud.getCalls.filter((k) =>
      k.includes("bursa-tr16")
    );
    expect(touchedBursaKeys).toEqual([]);
    expect(
      buildSynopticStreamKey("marmara-sst", {
        provinceCode: "TR-34",
        id: "istanbul-tr",
        lat: istanbul.lat,
        lon: istanbul.lon,
        elevationM: 33
      })
    ).toBeNull();

    // Aynı ilde farklı ilçe veya farklı rakım kesinlikle farklı subToken üretir
    const tokIstCenter = buildSynopticLocationToken({
      provinceCode: "TR-34",
      id: "istanbul-tr",
      lat: istanbul.lat,
      lon: istanbul.lon,
      elevationM: 33
    });
    const tokIstCatalog = buildSynopticLocationToken({
      provinceCode: "TR-34",
      id: "tr-34-istanbul",
      lat: istanbul.lat,
      lon: istanbul.lon,
      elevationM: 33
    });
    const tokIstHigherElev = buildSynopticLocationToken({
      provinceCode: "TR-34",
      id: "tr-34-istanbul",
      lat: istanbul.lat,
      lon: istanbul.lon,
      elevationM: 268
    });
    const tokKadikoy = buildSynopticLocationToken({
      provinceCode: "TR-34",
      id: "tr-34-kadikoy",
      district: "Kadıköy",
      lat: 40.9903,
      lon: 29.0292,
      elevationM: 25
    });
    expect(tokIstCenter).toBe(tokIstCatalog);
    expect(tokIstCenter).not.toBe(tokIstHigherElev);
    expect(tokIstCenter).not.toBe(tokKadikoy);
  });

  it("7. RED-05 İstemci Yalıtımı & Bursa SHA-256 Kilidi: components/** ve context/** içinde synoptic-cube %0.00 import edilir ve 11 Bursa dosyası byte-identical kalır", () => {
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

    // synoptic-cube.ts kendisi de statik node:* importu içermez
    const synCubeSpecs = extractRuntimeSpecifiers(
      path.join(repoRoot, "lib/synoptic-cube.ts")
    );
    expect(
      synCubeSpecs.filter(
        (s) =>
          s.startsWith("node:") || s === "fs" || s === "path" || s === "zlib"
      )
    ).toEqual([]);

    // components/** ve context/** doğrudan veya dolaylı olarak lib/synoptic-cube.ts'yi %0.00 import eder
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
          if (rel === "lib/synoptic-cube.ts") {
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

    // 11 SHA-256 kilitli Bursa dosyasının (lib/vertical-physics.ts dahil) 0 bayt değiştiğini doğrula
    const verifyOut = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts/verify-bursa-immutability.mjs")],
      { cwd: repoRoot, encoding: "utf8" }
    );
    expect(verifyOut).toContain("[SHA256-OK]");
  });
});
