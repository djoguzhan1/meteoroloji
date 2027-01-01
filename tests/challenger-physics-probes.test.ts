import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BURSA_REFERENCE_STATIONS,
  fetchMgmBursaStations,
  mapMeshToMetarObservations,
  runBursaObservationQC
} from "../lib/bursa-mesh";
import { solveBursa3dSnowLineTomography } from "../lib/bursa-cryosphere-tomography";
import { resetBursaCryoLedgersForTests } from "../lib/bursa-cryosphere-ledger";
import { resetBursa2dRadarCacheForTests } from "../lib/bursa-radar-2d";
import {
  fetchBursaDistrictHourlyMgm,
  resetBursaDistrictEngineCachesForTests,
  supplementUludag17676LiveAndForecast
} from "../lib/provinces/bursa-district-engine";
import { evaluateProvinceWaterBodyRegime } from "../lib/provinces/engine/province-vertical-profile";
import {
  fetchProvinceMgmForecasts,
  fetchProvinceMgmMesh,
  resetMgmNationalCachesForTests
} from "../lib/provinces/mgm-national-live";
import { loadProvinceSpec } from "../lib/provinces/registry";
import { resetSnapshotStoreForTests } from "../lib/snapshot-store";
import {
  evaluateHourLightningPhysics,
  evaluateSeaEffectSnow
} from "../lib/snow-and-lightning-engine";
import { resetStateLedgerForTests } from "../lib/state-ledger";
import {
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../lib/weather";
import type { GeoLocation, SoundingLevel } from "../lib/weather-types";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function makeEmptyPng(): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, 512, false);
  v.setUint32(4, 512, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = new Uint8Array(512 * (1 + 512 * 4));
  const chunks = [
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", zlib.deflateSync(raw)),
    makePngChunk("IEND", new Uint8Array(0))
  ];
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const out = new Uint8Array(sig.length + chunks.reduce((s, c) => s + c.length, 0));
  let p = 0;
  out.set(sig, p);
  p += sig.length;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

const EMPTY_PNG = makeEmptyPng();

function buildProbeMockFetch(fJsonElevation: unknown, mgmWxCode = "HHY") {
  const nowMs = Date.parse("2026-12-10T11:30:00.000Z");
  const utcOffsetSec = 10800;
  const localDayStartMs = Date.parse("2026-12-10T00:00:00.000Z");
  const localHour0Ms = Date.parse("2026-12-10T14:00:00.000Z");
  const utcHour0Ms = Date.parse("2026-12-10T11:00:00.000Z");

  const localTimes = Array.from({ length: 384 }, (_, i) =>
    new Date(localDayStartMs + i * 3_600_000).toISOString().slice(0, 16)
  );
  const utcTimes = Array.from({ length: 456 }, (_, i) =>
    new Date(utcHour0Ms + (i - 72) * 3_600_000).toISOString().slice(0, 16)
  );
  const min15Times = Array.from({ length: 24 }, (_, i) =>
    new Date(localHour0Ms + i * 900_000).toISOString().slice(0, 16)
  );
  const dailyDates = Array.from({ length: 16 }, (_, d) =>
    new Date(localDayStartMs + d * 86_400_000).toISOString().slice(0, 10)
  );
  const modelIds = [
    "ecmwf_ifs025",
    "ecmwf_aifs025_single",
    "icon_seamless",
    "ukmo_seamless",
    "meteofrance_seamless",
    "gfs_seamless",
    "gem_seamless",
    "jma_seamless"
  ];

  return vi.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.includes("api.rainviewer.com")) {
      const tSec = Math.floor(nowMs / 1000);
      return new Response(
        JSON.stringify({
          host: "https://tilecache.rainviewer.com",
          radar: { past: [{ time: tSec, path: `/v2/radar/${tSec}` }] }
        }),
        { status: 200 }
      );
    }
    if (url.includes("tilecache.rainviewer.com")) {
      return new Response(new Uint8Array(EMPTY_PNG), {
        status: 200,
        headers: { "Content-Type": "image/png" }
      });
    }
    if (url.includes("servis.mgm.gov.tr/web/merkezler/ililcesi")) {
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
            merkezId: 91618,
            ilPlaka: 16,
            il: "Bursa",
            ilce: "Uludağ",
            enlem: 40.1075,
            boylam: 29.1292,
            yukseklik: 1877,
            sondurumIstNo: 17676,
            saatlikTahminIstNo: 17676,
            gunlukTahminIstNo: 91618
          },
          {
            merkezId: 90601,
            ilPlaka: 6,
            il: "Ankara",
            ilce: "Çankaya",
            enlem: 39.9334,
            boylam: 32.8597,
            yukseklik: 891,
            sondurumIstNo: 17130,
            saatlikTahminIstNo: 17130,
            gunlukTahminIstNo: 90601
          }
        ]),
        { status: 200 }
      );
    }
    if (url.includes("servis.mgm.gov.tr/web/sondurumlar")) {
      const obsIso = new Date(nowMs - 5 * 60_000).toISOString();
      return new Response(
        JSON.stringify([
          {
            istNo: url.includes("17676") ? 17676 : url.includes("17130") ? 17130 : 17116,
            veriZamani: obsIso,
            sicaklik: 2.5,
            nem: 88,
            ruzgarHiz: 12,
            ruzgarYon: 25,
            denizeIndirgenmisBasinc: 1017,
            aktuelBasinc: 1005,
            yagis00Now: 0,
            yagis10Dk: 0,
            yagis1Saat: 0,
            yagis6Saat: 0,
            yagis24Saat: 0,
            gorus: 6000,
            hadiseKodu: mgmWxCode
          }
        ]),
        { status: 200 }
      );
    }
    if (url.includes("servis.mgm.gov.tr/web/tahminler/saatlik")) {
      return new Response(
        JSON.stringify([
          {
            istNo: 17116,
            tahmin: [
              {
                tarih: new Date(utcHour0Ms + 3_600_000).toISOString(),
                sicaklik: 2.2,
                hissedilenSicaklik: 0.5,
                nem: 88,
                ruzgarYonu: 25,
                ruzgarHizi: 12,
                maksimumRuzgarHizi: 20,
                hadise: mgmWxCode
              }
            ]
          }
        ]),
        { status: 200 }
      );
    }
    if (url.includes("servis.mgm.gov.tr/web/denizler")) {
      return new Response(
        JSON.stringify([{ istNo: 17663, il: "Bursa", ilce: "Gemlik", denizSicaklik: 11.5 }]),
        { status: 200 }
      );
    }
    if (url.includes("marine-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          hourly: {
            time: utcTimes,
            sea_surface_temperature: utcTimes.map(() => 11.5)
          }
        }),
        { status: 200 }
      );
    }
    if (url.includes("api.open-meteo.com/v1/forecast") && url.includes("models=")) {
      const isGmt = url.includes("timezone=GMT");
      const tArr = isGmt ? utcTimes : localTimes;
      const hourlyObj: Record<string, unknown> = { time: tArr };
      for (const m of modelIds) {
        hourlyObj[`temperature_2m_${m}`] = tArr.map(() => 2.5);
        hourlyObj[`dew_point_2m_${m}`] = tArr.map(() => 1.0);
        hourlyObj[`precipitation_${m}`] = tArr.map(() => 0.4);
        hourlyObj[`snowfall_${m}`] = tArr.map(() => 0);
        hourlyObj[`weather_code_${m}`] = tArr.map(() => 61);
        hourlyObj[`wind_speed_10m_${m}`] = tArr.map(() => 12);
        hourlyObj[`wind_gusts_10m_${m}`] = tArr.map(() => 18);
        hourlyObj[`wind_direction_10m_${m}`] = tArr.map(() => 25);
        hourlyObj[`pressure_msl_${m}`] = tArr.map(() => 1017);
        hourlyObj[`cloud_cover_${m}`] = tArr.map(() => 90);
        hourlyObj[`shortwave_radiation_${m}`] = tArr.map(() => 40);
        hourlyObj[`temperature_850hPa_${m}`] = tArr.map(() => -3.5);
        hourlyObj[`cape_${m}`] = tArr.map(() => 0);
        hourlyObj[`lifted_index_${m}`] = tArr.map(() => 2);
      }
      return new Response(
        JSON.stringify({
          elevation: fJsonElevation,
          utc_offset_seconds: isGmt ? 0 : utcOffsetSec,
          hourly: hourlyObj
        }),
        { status: 200 }
      );
    }
    if (url.includes("api.open-meteo.com/v1/forecast")) {
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => 2.5),
        apparent_temperature: localTimes.map(() => 0.5),
        relative_humidity_2m: localTimes.map(() => 88),
        dew_point_2m: localTimes.map(() => 1.0),
        pressure_msl: localTimes.map(() => 1017),
        cloud_cover: localTimes.map(() => 90),
        cloud_cover_low: localTimes.map(() => 85),
        shortwave_radiation: localTimes.map(() => 40),
        visibility: localTimes.map(() => 8000),
        uv_index: localTimes.map(() => 1),
        wind_speed_10m: localTimes.map(() => 12),
        wind_gusts_10m: localTimes.map(() => 18),
        wind_direction_10m: localTimes.map(() => 25),
        precipitation: localTimes.map(() => 0.4),
        precipitation_probability: localTimes.map(() => 80),
        rain: localTimes.map(() => 0.4),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => 61),
        cape: localTimes.map(() => 0),
        lifted_index: localTimes.map(() => 2),
        convective_inhibition: localTimes.map(() => 0),
        freezing_level_height: localTimes.map(() => 900),
        vertical_velocity_700hPa: localTimes.map(() => 0.01),
        snow_depth: localTimes.map(() => 0),
        soil_temperature_0cm: localTimes.map(() => 2.0)
      };
      const altByHpa: Record<number, number> = {
        1000: 110,
        925: 760,
        850: 1450,
        700: 2960,
        500: 5450,
        400: 7100,
        300: 9100
      };
      const tempByHpa: Record<number, number> = {
        1000: 2.5,
        925: -0.5,
        850: -3.5,
        700: -12.0,
        500: -27.5,
        400: -38.5,
        300: -49.5
      };
      for (const hpa of [1000, 925, 850, 700, 500, 400, 300]) {
        hourlyObj[`temperature_${hpa}hPa`] = localTimes.map(() => tempByHpa[hpa]);
        hourlyObj[`relative_humidity_${hpa}hPa`] = localTimes.map(() => 86);
        hourlyObj[`wind_speed_${hpa}hPa`] = localTimes.map(() => 22);
        hourlyObj[`wind_direction_${hpa}hPa`] = localTimes.map(() => 25);
        hourlyObj[`geopotential_height_${hpa}hPa`] = localTimes.map(() => altByHpa[hpa]);
      }
      return new Response(
        JSON.stringify({
          ...(fJsonElevation === undefined ? {} : { elevation: fJsonElevation }),
          timezone: "Europe/Istanbul",
          utc_offset_seconds: utcOffsetSec,
          current: {
            time: "2026-12-10T14:30",
            temperature_2m: 2.5,
            apparent_temperature: 0.5,
            relative_humidity_2m: 88,
            dew_point_2m: 1.0,
            pressure_msl: 1017,
            cloud_cover: 90,
            wind_speed_10m: 12,
            wind_gusts_10m: 18,
            wind_direction_10m: 25,
            precipitation: 0.4,
            rain: 0.4,
            snowfall: 0,
            weather_code: 61,
            is_day: 1
          },
          minutely_15: {
            time: min15Times,
            temperature_2m: min15Times.map(() => 2.5),
            precipitation: min15Times.map(() => 0.1),
            rain: min15Times.map(() => 0.1),
            snowfall: min15Times.map(() => 0),
            weather_code: min15Times.map(() => 61),
            wind_gusts_10m: min15Times.map(() => 18),
            lightning_potential: min15Times.map(() => 0),
            cape: min15Times.map(() => 0)
          },
          hourly: hourlyObj,
          daily: {
            time: dailyDates,
            temperature_2m_max: dailyDates.map(() => 5),
            temperature_2m_min: dailyDates.map(() => 0),
            precipitation_sum: dailyDates.map(() => 2),
            precipitation_probability_max: dailyDates.map(() => 80),
            wind_speed_10m_max: dailyDates.map(() => 16),
            uv_index_max: dailyDates.map(() => 1),
            weather_code: dailyDates.map(() => 61),
            sunrise: dailyDates.map((d) => `${d}T08:10`),
            sunset: dailyDates.map((d) => `${d}T17:35`)
          }
        }),
        { status: 200 }
      );
    }
    return new Response("{}", { status: 200 });
  });
}

describe("Challenger Physics, DEK, Elevation & MGM Boundary Probes", () => {
  let isolatedDir = "";

  beforeEach(() => {
    isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-challenger-"));
    process.env.ATMOS_DATA_DIR = isolatedDir;
    resetWeatherRuntimeCachesForTests();
    resetBursaCryoLedgersForTests({ clearDisk: true });
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaDistrictEngineCachesForTests();
    resetMgmNationalCachesForTests();
    vi.useFakeTimers({
      now: Date.parse("2026-12-10T11:30:00.000Z"),
      shouldAdvanceTime: false
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetWeatherRuntimeCachesForTests();
    resetBursa2dRadarCacheForTests();
    try {
      fs.rmSync(isolatedDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup race
    }
  });

  it("Probe 1A: evaluateHourLightningPhysics with soundingLevels stays continuous across CAPE 0..250, temp500 -4..-14°C, and rawLpi 0..2.0", () => {
    const sounding: SoundingLevel[] = [
      { pressure: 850, altitudeM: 1450, temperature: -7.5, dewPoint: -8.2, humidity: 92, windSpeedKt: 22, windDirection: 25 },
      { pressure: 700, altitudeM: 2960, temperature: -16.8, dewPoint: -17.8, humidity: 88, windSpeedKt: 26, windDirection: 20 },
      { pressure: 500, altitudeM: 5450, temperature: -32.7, dewPoint: -36.0, humidity: 78, windSpeedKt: 38, windDirection: 15 }
    ];
    const base = {
      temp2mC: 0.4,
      wetBulbC: -0.2,
      precipMmHr: 1.2,
      precipProbPct: 85,
      precipPhase: "snow" as const,
      liftedIndex: 1.5,
      lpiJkg: 0,
      stormLightningProbPct: 0,
      wmoCode: 73,
      temp850hPa: -7.5,
      dekStatus: "heavy_dek" as const,
      dekDeltaTC: 17.5,
      windGustsKmh: 38,
      soundingLevels: sounding
    };

    let prev = evaluateHourLightningPhysics({ ...base, capeJkg: 0 });
    for (let c = 1; c <= 250; c++) {
      const cur = evaluateHourLightningPhysics({ ...base, capeJkg: c });
      expect(Math.abs(cur.lightningProbPct - prev.lightningProbPct)).toBeLessThanOrEqual(2);
      expect(Math.abs(cur.lpiEffectiveJkg - prev.lpiEffectiveJkg)).toBeLessThanOrEqual(0.1);
      prev = cur;
    }

    const r40 = evaluateHourLightningPhysics({ ...base, capeJkg: 40 });
    const r44 = evaluateHourLightningPhysics({ ...base, capeJkg: 44 });
    expect(Math.abs(r44.lightningProbPct - r40.lightningProbPct)).toBeLessThanOrEqual(3);
    expect(Math.abs(r44.lpiEffectiveJkg - r40.lpiEffectiveJkg)).toBeLessThanOrEqual(0.1);

    let prevT = evaluateHourLightningPhysics({
      temp2mC: 18,
      wetBulbC: 14,
      precipMmHr: 3.0,
      precipProbPct: 85,
      precipPhase: "rain",
      capeJkg: 450,
      liftedIndex: -1.5,
      lpiJkg: 0,
      stormLightningProbPct: 28,
      wmoCode: 61,
      temp850hPa: 11,
      dekStatus: "none",
      dekDeltaTC: null,
      windGustsKmh: 30,
      soundingLevels: [
        { pressure: 850, altitudeM: 1500, temperature: 11, dewPoint: 9, humidity: 88, windSpeedKt: 15, windDirection: 210 },
        { pressure: 700, altitudeM: 3080, temperature: -1.5, dewPoint: -3, humidity: 85, windSpeedKt: 20, windDirection: 220 },
        { pressure: 500, altitudeM: 5720, temperature: -4, dewPoint: -7, humidity: 82, windSpeedKt: 30, windDirection: 240 }
      ]
    });
    for (let i = 1; i <= 50; i++) {
      const t500 = Number((-4 - i * 0.2).toFixed(1));
      const cur = evaluateHourLightningPhysics({
        temp2mC: 18,
        wetBulbC: 14,
        precipMmHr: 3.0,
        precipProbPct: 85,
        precipPhase: "rain",
        capeJkg: 450,
        liftedIndex: -1.5,
        lpiJkg: 0,
        stormLightningProbPct: 28,
        wmoCode: 61,
        temp850hPa: 11,
        dekStatus: "none",
        dekDeltaTC: null,
        windGustsKmh: 30,
        soundingLevels: [
          { pressure: 850, altitudeM: 1500, temperature: 11, dewPoint: 9, humidity: 88, windSpeedKt: 15, windDirection: 210 },
          { pressure: 700, altitudeM: 3080, temperature: -1.5, dewPoint: -3, humidity: 85, windSpeedKt: 20, windDirection: 220 },
          { pressure: 500, altitudeM: 5720, temperature: t500, dewPoint: t500 - 3, humidity: 82, windSpeedKt: 30, windDirection: 240 }
        ]
      });
      expect(Math.abs(cur.lightningProbPct - prevT.lightningProbPct)).toBeLessThanOrEqual(3);
      expect(Math.abs(cur.lpiEffectiveJkg - prevT.lpiEffectiveJkg)).toBeLessThanOrEqual(0.2);
      prevT = cur;
    }

    let prevLpi = evaluateHourLightningPhysics({ ...base, capeJkg: 50, lpiJkg: 0 });
    for (let i = 1; i <= 100; i++) {
      const lpi = Number((i * 0.02).toFixed(2));
      const cur = evaluateHourLightningPhysics({ ...base, capeJkg: 50, lpiJkg: lpi });
      expect(Math.abs(cur.lightningProbPct - prevLpi.lightningProbPct)).toBeLessThanOrEqual(5);
      expect(Math.abs(cur.lpiEffectiveJkg - prevLpi.lpiEffectiveJkg)).toBeLessThanOrEqual(0.2);
      prevLpi = cur;
    }
  });

  it("Probe 1B (BUG REPRO): evaluateHourLightningPhysics without soundingLevels must not jump +29% at CAPE=249 -> 250 in warm lower-troposphere fallback", () => {
    const warmSpringNoSounding = {
      temp2mC: 16,
      wetBulbC: 13,
      precipMmHr: 1.0,
      precipProbPct: 80,
      precipPhase: "rain" as const,
      liftedIndex: -1.0,
      lpiJkg: 0,
      stormLightningProbPct: 35,
      wmoCode: 80,
      temp850hPa: 6.0,
      dekStatus: "none" as const,
      dekDeltaTC: null,
      windGustsKmh: 28
    };

    let prev = evaluateHourLightningPhysics({ ...warmSpringNoSounding, capeJkg: 0 });
    let maxStepLtg = 0;
    let maxStepLpi = 0;
    for (let c = 1; c <= 250; c++) {
      const cur = evaluateHourLightningPhysics({ ...warmSpringNoSounding, capeJkg: c });
      maxStepLtg = Math.max(maxStepLtg, Math.abs(cur.lightningProbPct - prev.lightningProbPct));
      maxStepLpi = Math.max(maxStepLpi, Math.abs(cur.lpiEffectiveJkg - prev.lpiEffectiveJkg));
      prev = cur;
    }

    expect(maxStepLtg).toBeLessThanOrEqual(5);
    expect(maxStepLpi).toBeLessThanOrEqual(0.35);
  });

  it("Probe 2: evaluateSeaEffectSnow & evaluateProvinceWaterBodyRegime have max rank jump <= 1 across 0..25 km/h (0.1 steps) and preserve null wind", async () => {
    const rankMap: Record<string, number> = {
      none: 0,
      watch: 1,
      moderate_dek: 2,
      heavy_dek: 3
    };
    const tr67Spec = await loadProvinceSpec("TR-67");
    expect(tr67Spec).not.toBeNull();

    const scenarios: Array<(w: number) => string> = [
      (w) =>
        evaluateSeaEffectSnow({
          lat: 40.2308,
          lon: 29.0133,
          elevationM: 100,
          provinceCode: "TR-16",
          seaSurfaceTempC: 12.5,
          temp850hPa: -5.5,
          surfaceTempC: 1.0,
          windSpeedKmh: w,
          windDirDeg: 25,
          precipMmHr: 1.5
        }).status,
      (w) =>
        evaluateSeaEffectSnow({
          lat: 40.1075,
          lon: 29.1278,
          elevationM: 1850,
          provinceCode: "TR-16",
          seaSurfaceTempC: 12.5,
          temp850hPa: -5.5,
          temp700hPa: -11.0,
          surfaceTempC: -2.0,
          windSpeedKmh: w,
          windDirDeg: 25,
          precipMmHr: 1.5
        }).status,
      (w) =>
        evaluateSeaEffectSnow({
          lat: 41.4564,
          lon: 31.7987,
          elevationM: 20,
          provinceCode: "TR-67",
          seaSurfaceTempC: 11.5,
          temp850hPa: -6.5,
          temp700hPa: -15.5,
          surfaceTempC: 0.8,
          windSpeedKmh: w,
          windDirDeg: 15,
          precipMmHr: 1.8
        }).status,
      (w) =>
        evaluateProvinceWaterBodyRegime({
          waterBodies: tr67Spec!.waterBodies,
          month: 1,
          surfaceTempC: 0.8,
          relHumidityPct: 88,
          temp850C: -6.5,
          temp700C: -15.5,
          windSpeedKmh: w,
          windDirDeg: 15,
          precipMmHr: 1.8,
          liveWaterTempC: 11.5
        }).dekStatus
    ];

    for (const evalFn of scenarios) {
      let prevRank = rankMap[evalFn(0)];
      for (let i = 1; i <= 250; i++) {
        const w = Number((i * 0.1).toFixed(1));
        const nextRank = rankMap[evalFn(w)];
        expect(Math.abs(nextRank - prevRank)).toBeLessThanOrEqual(1);
        prevRank = nextRank;
      }
    }

    const nullWind = evaluateProvinceWaterBodyRegime({
      waterBodies: tr67Spec!.waterBodies,
      month: 1,
      surfaceTempC: 0.8,
      relHumidityPct: 88,
      temp850C: -6.5,
      temp700C: -15.5,
      windSpeedKmh: null,
      windDirDeg: 15,
      precipMmHr: 1.8,
      liveWaterTempC: 11.5
    });
    expect(nullWind.dekStatus).toBe("heavy_dek");
  });

  it("Probe 3A: fetchWeatherBundle handles location.elevation = 0, 420, 1850, NaN, Infinity, undefined cleanly over conflicting fJson.elevation", async () => {
    const cases: Array<{ loc: GeoLocation; fJsonElev: number | null; expectedElev: number }> = [
      {
        loc: { id: "probe-elev-0", name: "Coast", country: "AT", countryCode: "AT", lat: 47.2, lon: 11.4, elevation: 0 },
        fJsonElev: 910,
        expectedElev: 0
      },
      {
        loc: { id: "probe-elev-420", name: "Hill", country: "AT", countryCode: "AT", lat: 47.2, lon: 11.4, elevation: 420 },
        fJsonElev: 910,
        expectedElev: 420
      },
      {
        loc: { id: "bursa-uludag-tr", name: "Uludağ", admin1: "Bursa", country: "Türkiye", countryCode: "TR", lat: 40.1075, lon: 29.1278, elevation: 1850 },
        fJsonElev: 250,
        expectedElev: 1850
      },
      {
        loc: { id: "probe-elev-nan", name: "NaN", country: "AT", countryCode: "AT", lat: 47.2, lon: 11.4, elevation: Number.NaN },
        fJsonElev: 640,
        expectedElev: 640
      },
      {
        loc: { id: "probe-elev-inf", name: "Inf", country: "AT", countryCode: "AT", lat: 47.2, lon: 11.4, elevation: Number.POSITIVE_INFINITY },
        fJsonElev: 640,
        expectedElev: 640
      },
      {
        loc: { id: "probe-elev-undef", name: "Undef", country: "AT", countryCode: "AT", lat: 47.2, lon: 11.4, elevation: undefined },
        fJsonElev: 640,
        expectedElev: 640
      }
    ];

    for (const c of cases) {
      resetWeatherRuntimeCachesForTests();
      vi.stubGlobal("fetch", buildProbeMockFetch(c.fJsonElev));
      const bundle = await fetchWeatherBundle(c.loc, { forceFreshUpstream: true });
      expect(bundle.location.elevation).toBe(c.expectedElev);
      expect(bundle.snowAndLightning?.referenceElevationM).toBe(c.expectedElev);
    }
  });

  it("Probe 3B: MGM 'HHY' and 'KKY' codes are consistent across bursa-mesh, bursa-district-engine, mgm-national-live, tomography, and weather.ts", async () => {
    for (const [code, expectSnow] of [
      ["HHY", false],
      ["KKY", true]
    ] as const) {
      resetWeatherRuntimeCachesForTests();
      resetBursaDistrictEngineCachesForTests();
      resetMgmNationalCachesForTests();
      vi.stubGlobal("fetch", buildProbeMockFetch(100, code));

      const rawBursa = await fetchMgmBursaStations(2000);
      expect(rawBursa[0]?.isPrecipitating).toBe(true);
      const qcBursa = runBursaObservationQC(rawBursa, {
        nowMs: Date.parse("2026-12-10T11:30:00.000Z"),
        isNight: false
      });
      const metarBursa = mapMeshToMetarObservations(
        {
          fetchedAtIso: "2026-12-10T11:30:00.000Z",
          isBursaRegion: true,
          stations: qcBursa.stations,
          acceptedCount: qcBursa.stations.filter((s) => s.qcWeight > 0).length,
          rejectedCount: qcBursa.stations.filter((s) => s.qcWeight === 0).length,
          tier1OnlineCount: qcBursa.stations.filter((s) => s.qcWeight > 0 && s.station.tier === 1).length,
          verticalProfile: qcBursa.verticalProfile
        },
        40.2308,
        29.0133
      );
      expect(metarBursa[0]?.wxFlags?.hasPrecip).toBe(true);
      expect(metarBursa[0]?.wxFlags?.hasSnow).toBe(expectSnow);

      const uludagSupp = await supplementUludag17676LiveAndForecast({
        timeoutMs: 2000,
        forceRefresh: true
      });
      expect(uludagSupp.liveObservation?.isPrecipitating).toBe(true);
      const districtHourly = await fetchBursaDistrictHourlyMgm("osmangazi", { timeoutMs: 2000 });
      const firstDistrictStep = Array.from(districtHourly.hourlySteps.values())[0];
      expect(firstDistrictStep?.isWet).toBe(true);
      expect(firstDistrictStep?.isSnow).toBe(expectSnow);

      const natMesh = await fetchProvinceMgmMesh("TR-06", {
        timeoutMs: 2000,
        targetLat: 39.9334,
        targetLon: 32.8597,
        targetElevationM: 891
      });
      expect(natMesh?.stations[0]?.isPrecipitating).toBe(true);
      const natFcst = await fetchProvinceMgmForecasts("TR-06", {
        timeoutMs: 2000,
        targetLat: 39.9334,
        targetLon: 32.8597,
        targetElevationM: 891
      });
      const firstNatStep = natFcst ? Array.from(natFcst.hourlyAlaro.values())[0] : undefined;
      expect(firstNatStep?.isWet).toBe(true);
      expect(firstNatStep?.isSnow).toBe(expectSnow);

      const tomo = solveBursa3dSnowLineTomography({
        meshStations: [
          ...qcBursa.stations,
          {
            station: { ...BURSA_REFERENCE_STATIONS.WMO_17676_ULUDAG },
            observedAtIso: "2026-12-10T11:25:00.000Z",
            ageMinutes: 5,
            freshnessWeight: 1,
            tempC: -3.2,
            dewPointC: -4.0,
            relHumidityPct: 92,
            pressureMslHpa: 1017,
            pressureStationHpa: 810,
            windSpeedKt: 15,
            windGustKt: null,
            windDirDeg: 25,
            precip10MinMm: 0.4,
            precip1HrMm: 1.5,
            precip24HrMm: 5.0,
            precipToday00Mm: 5.0,
            visibilityM: 1200,
            snowDepthCm: 45,
            isPrecipitating: true,
            wxCodeRaw: "K",
            hasTenthDegreePrecision: true,
            source: "MGM_10MIN",
            qcWeight: 1,
            qcFlags: [],
            reducedTempAtRefC: -3.2,
            madZScore: 0
          }
        ],
        metarObservations: metarBursa,
        modelBaselineSnowLineM: 1200
      });
      expect(tomo.method).toBe(code === "KKY" ? "phase_sleet_pin" : "phase_rain_snow_bracket");

      resetWeatherRuntimeCachesForTests();
      const ankaraBundle = await fetchWeatherBundle(
        {
          id: "ankara-tr",
          name: "Ankara",
          admin1: "Ankara",
          country: "Türkiye",
          countryCode: "TR",
          lat: 39.9334,
          lon: 32.8597,
          elevation: 891
        },
        { forceFreshUpstream: true }
      );
      expect(ankaraBundle.hybrid.verification.station?.wxString).toBe(code);
      expect(ankaraBundle.hybrid.verification.station?.wxFlags?.hasPrecip).toBe(true);
      expect(ankaraBundle.hybrid.verification.station?.wxFlags?.hasSnow).toBe(expectSnow);
    }
  });
});
