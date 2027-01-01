import { execFileSync } from "node:child_process";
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
import { resetBursaCryoLedgersForTests } from "../lib/bursa-cryosphere-ledger";
import { resetBursa2dRadarCacheForTests } from "../lib/bursa-radar-2d";
import { evaluateProvinceWaterBodyRegime } from "../lib/provinces/engine/province-vertical-profile";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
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
import { DEFAULT_LOCATION } from "../lib/weather-client";
import type { GeoLocation, SoundingLevel } from "../lib/weather-types";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodeSyntheticPng(
  width: number,
  height: number,
  fillPixel: (x: number, y: number) => [number, number, number, number],
  bitDepth = 8,
  colorType = 6
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  let raw: Uint8Array;
  const chunks: Uint8Array[] = [makePngChunk("IHDR", ihdr)];

  if (colorType === 3 && bitDepth === 4) {
    // Valid 4-bit indexed PNG (mimics RainViewer z=8 error tile)
    const rowBytes = Math.ceil(width / 2);
    raw = new Uint8Array(height * (1 + rowBytes));
    for (let y = 0; y < height; y++) {
      raw[y * (1 + rowBytes)] = 0;
    }
    const plte = new Uint8Array([120, 120, 120, 255, 220, 235]);
    chunks.push(makePngChunk("PLTE", plte));
  } else {
    raw = new Uint8Array(height * (1 + width * 4));
    for (let y = 0; y < height; y++) {
      const rowStart = y * (1 + width * 4);
      raw[rowStart] = 0;
      for (let x = 0; x < width; x++) {
        const [r, g, b, a] = fillPixel(x, y);
        const idx = rowStart + 1 + x * 4;
        raw[idx] = r;
        raw[idx + 1] = g;
        raw[idx + 2] = b;
        raw[idx + 3] = a;
      }
    }
  }

  const idat = zlib.deflateSync(raw);
  chunks.push(makePngChunk("IDAT", idat));
  chunks.push(makePngChunk("IEND", new Uint8Array(0)));

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const totalLen = sig.length + chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  out.set(sig, pos);
  pos += sig.length;
  for (const part of chunks) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

interface IntegrationMockOptions {
  nowUtcMs?: number;
  fJsonElevation?: number | null;
  radarTileBytes?: Uint8Array;
  capeJkg?: number;
  temp2mC?: number;
  temp850C?: number;
  temp700C?: number;
  temp500C?: number;
  precipMmHr?: number;
  windSpeedKmh?: number;
  windDirDeg?: number;
  weatherCode?: number;
  marmaraSstC?: number;
  mgmWxCode?: string;
  mgmTempC?: number;
  mgmPrecip10MinMm?: number;
  mgmPrecip1HrMm?: number;
}

function buildIntegrationMockFetch(opts: IntegrationMockOptions = {}) {
  const nowUtcMs = opts.nowUtcMs ?? Date.parse("2026-12-10T11:30:00.000Z");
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

  const temp2m = opts.temp2mC ?? 3.5;
  const temp850 = opts.temp850C ?? -3.5;
  const temp700 = opts.temp700C ?? -12.0;
  const temp500 = opts.temp500C ?? -27.5;
  const precip = opts.precipMmHr ?? 0;
  const windSpd = opts.windSpeedKmh ?? 12;
  const windDir = opts.windDirDeg ?? 25;
  const cape = opts.capeJkg ?? 0;
  const wmoCode = opts.weatherCode ?? (precip > 0 ? 73 : 3);
  const sstC = opts.marmaraSstC ?? 11.5;

  const emptyPng = encodeSyntheticPng(512, 512, () => [0, 0, 0, 0]);
  const radarTileBytes = opts.radarTileBytes ?? emptyPng;

  return vi.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.includes("api.rainviewer.com/public/weather-maps.json")) {
      const tSec = Math.floor(nowUtcMs / 1000);
      return new Response(
        JSON.stringify({
          host: "https://tilecache.rainviewer.com",
          radar: {
            past: [
              { time: tSec - 1200, path: `/v2/radar/${tSec - 1200}` },
              { time: tSec - 600, path: `/v2/radar/${tSec - 600}` },
              { time: tSec, path: `/v2/radar/${tSec}` }
            ]
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("tilecache.rainviewer.com")) {
      return new Response(new Uint8Array(radarTileBytes), {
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
            merkezId: 91617,
            ilPlaka: 16,
            il: "Bursa",
            ilce: "Nilüfer",
            enlem: 40.2286,
            boylam: 28.8585,
            yukseklik: 105,
            sondurumIstNo: 18386,
            saatlikTahminIstNo: 17116,
            gunlukTahminIstNo: 91617
          },
          {
            merkezId: 91606,
            ilPlaka: 16,
            il: "Bursa",
            ilce: "İnegöl",
            enlem: 40.0657,
            boylam: 29.5619,
            yukseklik: 290,
            sondurumIstNo: 17984,
            saatlikTahminIstNo: 17116,
            gunlukTahminIstNo: 91606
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
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("servis.mgm.gov.tr/web/sondurumlar")) {
      const obsIso = new Date(nowUtcMs - 5 * 60_000).toISOString();
      const mgmT = opts.mgmTempC ?? temp2m;
      const p10 = opts.mgmPrecip10MinMm ?? 0;
      const p1h = opts.mgmPrecip1HrMm ?? 0;
      const wx = opts.mgmWxCode ?? "";
      return new Response(
        JSON.stringify([
          {
            istNo: url.includes("91606") ? 17984 : 17116,
            veriZamani: obsIso,
            sicaklik: mgmT,
            nem: 88,
            ruzgarHiz: windSpd,
            ruzgarYon: windDir,
            denizeIndirgenmisBasinc: 1017.2,
            aktuelBasinc: 1005.0,
            yagis00Now: p1h,
            yagis10Dk: p10,
            yagis1Saat: p1h,
            yagis6Saat: p1h,
            yagis24Saat: p1h,
            gorus: 6000,
            hadiseKodu: wx
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("servis.mgm.gov.tr/web/denizler")) {
      return new Response(
        JSON.stringify([
          { istNo: 17663, il: "Bursa", ilce: "Gemlik", denizSicaklik: sstC },
          { istNo: 18385, il: "Bursa", ilce: "Mudanya", denizSicaklik: sstC }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("marine-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          hourly: {
            time: utcTimes,
            sea_surface_temperature: utcTimes.map(() => sstC)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("api.open-meteo.com/v1/forecast") && url.includes("models=")) {
      const isGmt = url.includes("timezone=GMT");
      const tArr = isGmt ? utcTimes : localTimes;
      const hourlyObj: Record<string, unknown> = { time: tArr };
      for (const m of modelIds) {
        hourlyObj[`temperature_2m_${m}`] = tArr.map(() => temp2m);
        hourlyObj[`dew_point_2m_${m}`] = tArr.map(() => temp2m - 1.5);
        hourlyObj[`precipitation_${m}`] = tArr.map(() => precip);
        hourlyObj[`snowfall_${m}`] = tArr.map(() => (temp2m <= 1.5 && precip > 0 ? precip : 0));
        hourlyObj[`weather_code_${m}`] = tArr.map(() => wmoCode);
        hourlyObj[`wind_speed_10m_${m}`] = tArr.map(() => windSpd);
        hourlyObj[`wind_gusts_10m_${m}`] = tArr.map(() => Math.round(windSpd * 1.4));
        hourlyObj[`wind_direction_10m_${m}`] = tArr.map(() => windDir);
        hourlyObj[`pressure_msl_${m}`] = tArr.map(() => 1017);
        hourlyObj[`cloud_cover_${m}`] = tArr.map(() => 90);
        hourlyObj[`shortwave_radiation_${m}`] = tArr.map(() => 40);
        hourlyObj[`temperature_850hPa_${m}`] = tArr.map(() => temp850);
        hourlyObj[`cape_${m}`] = tArr.map(() => cape);
        hourlyObj[`lifted_index_${m}`] = tArr.map(() => 2.0);
      }
      return new Response(
        JSON.stringify({
          elevation: opts.fJsonElevation ?? 100,
          utc_offset_seconds: isGmt ? 0 : utcOffsetSec,
          hourly: hourlyObj
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.includes("api.open-meteo.com/v1/forecast")) {
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => temp2m),
        apparent_temperature: localTimes.map(() => temp2m - 2.0),
        relative_humidity_2m: localTimes.map(() => 88),
        dew_point_2m: localTimes.map(() => temp2m - 1.5),
        pressure_msl: localTimes.map(() => 1017),
        cloud_cover: localTimes.map(() => 90),
        cloud_cover_low: localTimes.map(() => 85),
        shortwave_radiation: localTimes.map(() => 40),
        visibility: localTimes.map(() => 8000),
        uv_index: localTimes.map(() => 1),
        wind_speed_10m: localTimes.map(() => windSpd),
        wind_gusts_10m: localTimes.map(() => Math.round(windSpd * 1.4)),
        wind_direction_10m: localTimes.map(() => windDir),
        precipitation: localTimes.map(() => precip),
        precipitation_probability: localTimes.map(() => (precip > 0 ? 85 : 10)),
        rain: localTimes.map(() => (temp2m > 1.5 ? precip : 0)),
        snowfall: localTimes.map(() => (temp2m <= 1.5 && precip > 0 ? precip : 0)),
        weather_code: localTimes.map(() => wmoCode),
        cape: localTimes.map(() => cape),
        lifted_index: localTimes.map(() => 2.0),
        convective_inhibition: localTimes.map(() => 0),
        freezing_level_height: localTimes.map(() => 900),
        vertical_velocity_700hPa: localTimes.map(() => 0.01),
        snow_depth: localTimes.map(() => 0),
        soil_temperature_0cm: localTimes.map(() => Math.max(0, temp2m - 0.5))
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
        1000: temp2m,
        925: (temp2m + temp850) / 2,
        850: temp850,
        700: temp700,
        500: temp500,
        400: temp500 - 11,
        300: temp500 - 22
      };
      for (const hpa of [1000, 925, 850, 700, 500, 400, 300]) {
        hourlyObj[`temperature_${hpa}hPa`] = localTimes.map(() => tempByHpa[hpa]);
        hourlyObj[`relative_humidity_${hpa}hPa`] = localTimes.map(() => 86);
        hourlyObj[`wind_speed_${hpa}hPa`] = localTimes.map(() => 22);
        hourlyObj[`wind_direction_${hpa}hPa`] = localTimes.map(() => windDir);
        hourlyObj[`geopotential_height_${hpa}hPa`] = localTimes.map(() => altByHpa[hpa]);
      }

      return new Response(
        JSON.stringify({
          ...(opts.fJsonElevation === undefined ? {} : { elevation: opts.fJsonElevation }),
          timezone: "Europe/Istanbul",
          utc_offset_seconds: utcOffsetSec,
          current: {
            time: "2026-12-10T14:30",
            temperature_2m: temp2m,
            apparent_temperature: temp2m - 2.0,
            relative_humidity_2m: 88,
            dew_point_2m: temp2m - 1.5,
            pressure_msl: 1017,
            cloud_cover: 90,
            wind_speed_10m: windSpd,
            wind_gusts_10m: Math.round(windSpd * 1.4),
            wind_direction_10m: windDir,
            precipitation: precip,
            rain: temp2m > 1.5 ? precip : 0,
            snowfall: temp2m <= 1.5 && precip > 0 ? precip : 0,
            weather_code: wmoCode,
            is_day: 1
          },
          minutely_15: {
            time: min15Times,
            temperature_2m: min15Times.map(() => temp2m),
            precipitation: min15Times.map(() => precip / 4),
            rain: min15Times.map(() => (temp2m > 1.5 ? precip / 4 : 0)),
            snowfall: min15Times.map(() => (temp2m <= 1.5 && precip > 0 ? precip / 4 : 0)),
            weather_code: min15Times.map(() => wmoCode),
            wind_gusts_10m: min15Times.map(() => Math.round(windSpd * 1.4)),
            lightning_potential: min15Times.map(() => 0),
            cape: min15Times.map(() => cape)
          },
          hourly: hourlyObj,
          daily: {
            time: dailyDates,
            temperature_2m_max: dailyDates.map(() => temp2m + 2),
            temperature_2m_min: dailyDates.map(() => temp2m - 2),
            precipitation_sum: dailyDates.map(() => precip * 6),
            precipitation_probability_max: dailyDates.map(() => (precip > 0 ? 85 : 10)),
            wind_speed_10m_max: dailyDates.map(() => windSpd + 4),
            uv_index_max: dailyDates.map(() => 1),
            weather_code: dailyDates.map(() => wmoCode),
            sunrise: dailyDates.map((d) => `${d}T08:10`),
            sunset: dailyDates.map((d) => `${d}T17:35`)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });
}

describe("Black-Box Regression Suite — Radar Error-Tile, Lightning/DEK Continuity, Elevation Precedence & MGM Codes (R1–R3)", () => {
  let isolatedDir = "";

  beforeEach(() => {
    isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-r1-r3-reg-"));
    process.env.ATMOS_DATA_DIR = isolatedDir;
    resetWeatherRuntimeCachesForTests();
    resetBursaCryoLedgersForTests({ clearDisk: true });
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetBursa2dRadarCacheForTests();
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

  it("R3-1: fetchWeatherBundle preserves explicit caller location.elevation over conflicting Open-Meteo fJson.elevation and handles NaN/non-finite fallbacks safely", async () => {
    // Case A: TR-16 Uludağ explicit elevation 1850m vs conflicting Open-Meteo gridcell fJson.elevation = 250m
    vi.stubGlobal("fetch", buildIntegrationMockFetch({ fJsonElevation: 250 }));
    const uludagLoc: GeoLocation = {
      id: "bursa-uludag-tr",
      name: "Uludağ",
      admin1: "Bursa",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.1075,
      lon: 29.1278,
      elevation: 1850
    };
    const uludagBundle = await fetchWeatherBundle(uludagLoc, { forceFreshUpstream: true });
    expect(uludagBundle.location.elevation).toBe(1850);
    expect(uludagBundle.snowAndLightning).toBeDefined();
    expect(uludagBundle.snowAndLightning!.referenceElevationM).toBe(1850);
    const uludagRefBand = uludagBundle.hourly[0]?.elevationSnowBands?.find(
      (b) => b.isReferenceBand
    );
    expect(uludagRefBand?.elevationM).toBe(1850);

    // Case B: Uncataloged global location with explicit elevation 420m vs conflicting fJson.elevation = 910m
    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal("fetch", buildIntegrationMockFetch({ fJsonElevation: 910 }));
    const ridgeLoc: GeoLocation = {
      id: "innsbruck-ridge-420",
      name: "Ridge Station",
      country: "Austria",
      countryCode: "AT",
      lat: 47.2692,
      lon: 11.4041,
      elevation: 420
    };
    const ridgeBundle = await fetchWeatherBundle(ridgeLoc, { forceFreshUpstream: true });
    expect(ridgeBundle.location.elevation).toBe(420);
    expect(ridgeBundle.snowAndLightning).toBeDefined();
    expect(ridgeBundle.snowAndLightning!.referenceElevationM).toBe(420);
    const ridgeRefBand = ridgeBundle.hourly[0]?.elevationSnowBands?.find(
      (b) => b.isReferenceBand
    );
    expect(ridgeRefBand?.elevationM).toBe(420);

    // Case C: Non-finite caller elevation (NaN) gracefully falls back to finite fJson.elevation without producing NaN
    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal("fetch", buildIntegrationMockFetch({ fJsonElevation: 640 }));
    const nanCallerBundle = await fetchWeatherBundle(
      { ...ridgeLoc, id: "nan-caller-elev", elevation: Number.NaN },
      { forceFreshUpstream: true }
    );
    expect(Number.isFinite(nanCallerBundle.location.elevation)).toBe(true);
    expect(nanCallerBundle.location.elevation).toBe(640);
    expect(nanCallerBundle.snowAndLightning).toBeDefined();
    expect(Number.isFinite(nanCallerBundle.snowAndLightning!.referenceElevationM)).toBe(true);
    expect(
      nanCallerBundle.hourly[0]?.elevationSnowBands?.every((b) => Number.isFinite(b.elevationM))
    ).toBe(true);

    // Case D: Both caller elevation (NaN) and fJson.elevation (null/missing) fall back to 0 without NaN
    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal("fetch", buildIntegrationMockFetch({ fJsonElevation: null }));
    const nanBothBundle = await fetchWeatherBundle(
      { ...ridgeLoc, id: "nan-both-elev", elevation: Number.NaN },
      { forceFreshUpstream: true }
    );
    expect(Number.isFinite(nanBothBundle.location.elevation)).toBe(true);
    expect(nanBothBundle.location.elevation).toBe(0);
    expect(nanBothBundle.snowAndLightning).toBeDefined();
    expect(Number.isFinite(nanBothBundle.snowAndLightning!.referenceElevationM)).toBe(true);
  });

  it("R1: fetchWeatherBundle rejects RainViewer 8-bit grayscale error banners (with pale pink (255,220,235) anti-aliased text) and 4-bit z=8 PNGs with 0 convective cells and <15% lightning", async () => {
    // 8-bit 512x512 gray error banner containing anti-aliased pale pink (255, 220, 235) text (~0.6% of pixels)
    const tintedGrayBannerPng = encodeSyntheticPng(512, 512, (x, y) => {
      if (y >= 240 && y < 246 && x >= 100 && x < 360) {
        return [255, 220, 235, 255];
      }
      return [120, 120, 124, 210];
    });

    // 4-bit indexed 512x512 PNG (mimicking RainViewer z=8 error response)
    const fourBitZ8ErrorPng = encodeSyntheticPng(
      512,
      512,
      () => [120, 120, 120, 255],
      4,
      3
    );

    const testLocations: GeoLocation[] = [
      DEFAULT_LOCATION, // TR-16 Bursa -> exercises fetchBursa2dRadarNowcast + fetchStitchedQuadFrame
      {
        id: "ankara-tr",
        name: "Ankara",
        admin1: "Ankara",
        country: "Türkiye",
        countryCode: "TR",
        lat: 39.9334,
        lon: 32.8597,
        elevation: 891
      } // Non-Bursa -> exercises fetchRadarNowcast + fetchDecodedFrameGrid
    ];

    for (const tileBytes of [tintedGrayBannerPng, fourBitZ8ErrorPng]) {
      for (const loc of testLocations) {
        resetWeatherRuntimeCachesForTests();
        resetBursa2dRadarCacheForTests();
        vi.stubGlobal(
          "fetch",
          buildIntegrationMockFetch({
            radarTileBytes: tileBytes,
            capeJkg: 0,
            precipMmHr: 0,
            weatherCode: 3
          })
        );

        const bundle = await fetchWeatherBundle(loc, { forceFreshUpstream: true });
        expect(bundle.snowAndLightning).toBeDefined();
        const radar = bundle.snowAndLightning!.lightningRadar;

        expect(radar.radarBacked).toBe(false);
        expect(radar.cells).toEqual([]);
        expect(radar.safetyLevel).toBe("safe");
        expect(radar.safetyTitleTr).not.toContain("30-30 KURALI AKTİF");
        expect(radar.rings.every((r) => r.activeCellCount === 0 && r.probabilityPct < 15)).toBe(
          true
        );
        expect(bundle.current.lightningProbPct ?? 0).toBeLessThan(15);
        expect(bundle.hourly[0]?.lightningProbPct ?? 0).toBeLessThan(15);
        expect(bundle.hybrid.engineMeta?.radarAvailable).toBe(false);
        expect(bundle.hybrid.engineMeta?.currentRadarDbz ?? 0).toBe(0);
      }
    }
  });

  it("R2: Eliminates CAPE=44 vs CAPE=40 adjacent-station lightning cliff and smooths DEK wind progression across 4.9 -> 5.0 -> 8.9 -> 9.0 -> 12.9 -> 13.0 km/h", async () => {
    // 1. Direct physics evaluation for weak-instability winter DEK (CAPE=44 vs CAPE=40)
    const weakDekSounding: SoundingLevel[] = [
      { pressure: 850, altitudeM: 1450, temperature: -7.5, dewPoint: -8.2, humidity: 92, windSpeedKt: 22, windDirection: 25 },
      { pressure: 700, altitudeM: 2960, temperature: -16.8, dewPoint: -17.8, humidity: 88, windSpeedKt: 26, windDirection: 20 },
      { pressure: 500, altitudeM: 5450, temperature: -32.7, dewPoint: -36.0, humidity: 78, windSpeedKt: 38, windDirection: 15 }
    ];
    const commonPhysicsInput = {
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
      soundingLevels: weakDekSounding
    };

    const ltg40 = evaluateHourLightningPhysics({ ...commonPhysicsInput, capeJkg: 40 });
    const ltg44 = evaluateHourLightningPhysics({ ...commonPhysicsInput, capeJkg: 44 });

    expect(Math.abs(ltg44.lightningProbPct - ltg40.lightningProbPct)).toBeLessThanOrEqual(3);
    expect(ltg40.lightningProbPct).toBeLessThan(15);
    expect(ltg44.lightningProbPct).toBeLessThan(15);
    expect(ltg40.lpiEffectiveJkg).toBeLessThan(0.5);
    expect(ltg44.lpiEffectiveJkg).toBeLessThan(0.5);
    expect(ltg40.isThundersnow).toBe(false);
    expect(ltg44.isThundersnow).toBe(false);

    // 2. End-to-end fetchWeatherBundle hourly outputs for two adjacent Bursa locations (~4 km apart)
    const winterDekMockBase: IntegrationMockOptions = {
      temp2mC: 0.4,
      temp850C: -7.5,
      temp700C: -16.8,
      temp500C: -32.7,
      precipMmHr: 1.2,
      windSpeedKmh: 22,
      windDirDeg: 25,
      weatherCode: 73,
      marmaraSstC: 10.5
    };

    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal("fetch", buildIntegrationMockFetch({ ...winterDekMockBase, capeJkg: 44 }));
    const bundleCenter44 = await fetchWeatherBundle(DEFAULT_LOCATION, {
      forceFreshUpstream: true
    });

    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal("fetch", buildIntegrationMockFetch({ ...winterDekMockBase, capeJkg: 40 }));
    const bundleYenibaglar40 = await fetchWeatherBundle(
      {
        id: "bursa-yenibaglar-test",
        name: "Yenibağlar",
        district: "Osmangazi",
        admin1: "Bursa",
        country: "Türkiye",
        countryCode: "TR",
        lat: 40.219,
        lon: 28.972,
        elevation: 105
      },
      { forceFreshUpstream: true }
    );

    const h0Center = bundleCenter44.hourly[0];
    const h0Yenibaglar = bundleYenibaglar40.hourly[0];
    expect(h0Center).toBeDefined();
    expect(h0Yenibaglar).toBeDefined();
    expect(h0Center.dekStatus).toBe("heavy_dek");
    expect(h0Yenibaglar.dekStatus).toBe("heavy_dek");
    expect(
      Math.abs((h0Center.lightningProbPct ?? 0) - (h0Yenibaglar.lightningProbPct ?? 0))
    ).toBeLessThanOrEqual(3);
    expect(h0Center.lightningProbPct ?? 0).toBeLessThan(15);
    expect(h0Yenibaglar.lightningProbPct ?? 0).toBeLessThan(15);
    expect(h0Center.lpiJkg ?? 0).toBeLessThan(0.5);
    expect(h0Yenibaglar.lpiJkg ?? 0).toBeLessThan(0.5);
    expect(Boolean(h0Center.isThundersnow)).toBe(false);
    expect(Boolean(h0Yenibaglar.isThundersnow)).toBe(false);

    // 3. Smooth DEK progression across windSpeedKmh = 4.9 -> 5.0 -> 8.9 -> 9.0 -> 12.9 -> 13.0
    const windSteps: Array<[number, "none" | "watch" | "moderate_dek" | "heavy_dek"]> = [
      [4.9, "none"],
      [5.0, "watch"],
      [8.9, "watch"],
      [9.0, "moderate_dek"],
      [12.9, "moderate_dek"],
      [13.0, "heavy_dek"]
    ];

    const tr67Spec = await loadProvinceSpec("TR-67");
    expect(tr67Spec).not.toBeNull();

    for (const [windSpeedKmh, expectedStatus] of windSteps) {
      const seaDek = evaluateSeaEffectSnow({
        lat: 40.2308,
        lon: 29.0133,
        elevationM: 100,
        provinceCode: "TR-16",
        seaSurfaceTempC: 12.5,
        temp850hPa: -5.5,
        surfaceTempC: 1.0,
        windSpeedKmh,
        windDirDeg: 25,
        precipMmHr: 1.5
      });
      expect(seaDek.status).toBe(expectedStatus);

      const wbRegime = evaluateProvinceWaterBodyRegime({
        waterBodies: tr67Spec!.waterBodies,
        month: 1,
        surfaceTempC: 0.8,
        relHumidityPct: 88,
        temp850C: -6.5,
        temp700C: -15.5,
        windSpeedKmh,
        windDirDeg: 15,
        precipMmHr: 1.8,
        liveWaterTempC: 11.5
      });
      expect(wbRegime.dekStatus).toBe(expectedStatus);
    }
  });

  it("R3-2: MGM 'HHY' sets isPrecipitating: true and 'KKY' sets hasSnow: true across bursa-mesh and fetchWeatherBundle verification", async () => {
    const nowIso = "2026-12-10T11:25:00.000Z";

    // 1. Direct fetchMgmBursaStations + runBursaObservationQC + mapMeshToMetarObservations for HHY & KKY
    for (const [hadiseKodu, expectSnow] of [
      ["HHY", false],
      ["KKY", true]
    ] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes("merkezler/ililcesi")) {
            return new Response(
              JSON.stringify([
                {
                  merkezId: 91601,
                  sondurumIstNo: 17116,
                  gunlukTahminIstNo: 91601,
                  saatlikTahminIstNo: 17116,
                  ilce: "Osmangazi",
                  enlem: 40.2308,
                  boylam: 29.0133,
                  yukseklik: 100
                }
              ]),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return new Response(
            JSON.stringify([
              {
                istNo: 17116,
                veriZamani: nowIso,
                sicaklik: 2.6,
                nem: 90,
                ruzgarHiz: 10,
                ruzgarYon: 30,
                yagis10Dk: 0,
                yagis1Saat: 0,
                hadiseKodu
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        })
      );

      const rawStations = await fetchMgmBursaStations(2000);
      expect(rawStations.length).toBeGreaterThanOrEqual(1);
      expect(rawStations[0].wxCodeRaw).toBe(hadiseKodu);
      expect(rawStations[0].isPrecipitating).toBe(true);

      const qc = runBursaObservationQC(rawStations, {
        nowMs: Date.parse(nowIso),
        isNight: false
      });
      const metars = mapMeshToMetarObservations(
        {
          fetchedAtIso: nowIso,
          isBursaRegion: true,
          stations: qc.stations,
          acceptedCount: qc.stations.filter((s) => s.qcWeight > 0).length,
          rejectedCount: qc.stations.filter((s) => s.qcWeight === 0).length,
          tier1OnlineCount: qc.stations.filter((s) => s.qcWeight > 0 && s.station.tier === 1).length,
          verticalProfile: qc.verticalProfile
        },
        40.2308,
        29.0133
      );
      expect(metars.length).toBeGreaterThanOrEqual(1);
      expect(metars[0].wxString).toBe(hadiseKodu);
      expect(metars[0].wxFlags?.hasPrecip).toBe(true);
      expect(metars[0].wxFlags?.hasSnow).toBe(expectSnow);
    }

    // 2. End-to-end fetchWeatherBundle for Bursa eastern-basin district (exercises mapBursaDistrictMeshToMetarObservations)
    const inegolLoc: GeoLocation = {
      id: "bursa-inegol-tr",
      name: "İnegöl",
      district: "İnegöl",
      admin1: "Bursa",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.0657,
      lon: 29.5619,
      elevation: 290
    };

    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal(
      "fetch",
      buildIntegrationMockFetch({
        mgmWxCode: "HHY",
        mgmTempC: 3.1,
        mgmPrecip10MinMm: 0,
        mgmPrecip1HrMm: 0
      })
    );
    const hhyBundle = await fetchWeatherBundle(inegolLoc, { forceFreshUpstream: true });
    expect(hhyBundle.hybrid.verification.station?.wxString).toBe("HHY");
    expect(hhyBundle.hybrid.verification.station?.wxFlags?.hasPrecip).toBe(true);

    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal(
      "fetch",
      buildIntegrationMockFetch({
        mgmWxCode: "KKY",
        mgmTempC: 2.4,
        mgmPrecip10MinMm: 0,
        mgmPrecip1HrMm: 0
      })
    );
    const kkyBundle = await fetchWeatherBundle(inegolLoc, { forceFreshUpstream: true });
    expect(kkyBundle.hybrid.verification.station?.wxString).toBe("KKY");
    expect(kkyBundle.hybrid.verification.station?.wxFlags?.hasPrecip).toBe(true);
    expect(kkyBundle.hybrid.verification.station?.wxFlags?.hasSnow).toBe(true);
  });

  it("Dual Vault Immutability: verifyBursaImmutabilityManifest() and scripts/verify-bursa-immutability.mjs pass across all 11 frozen files", () => {
    const manifestCheck = verifyBursaImmutabilityManifest(process.cwd());
    expect(manifestCheck.checkedCount).toBe(11);
    expect(manifestCheck.violations).toEqual([]);
    expect(manifestCheck.ok).toBe(true);

    const scriptStdout = execFileSync(
      process.execPath,
      [path.join(process.cwd(), "scripts", "verify-bursa-immutability.mjs")],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    expect(scriptStdout).toContain("[SHA256-OK]");
    expect(scriptStdout).toContain("11");
  });
});
