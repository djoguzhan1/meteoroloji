import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getGeocodeRoute } from "../../app/api/geocode/route";
import { GET as getModelsRoute } from "../../app/api/models/route";
import {
  GET as getReverseGeocodeRoute,
  readReverseGeocodeCache,
  resetReverseGeocodeCacheForTests,
  writeReverseGeocodeCache
} from "../../app/api/reverse-geocode/route";
import { GET as getWeatherRoute } from "../../app/api/weather/route";
import { ATMOS_HTTP_USER_AGENT } from "../../lib/bursa-mesh";
import {
  resetGeocodeCacheForTests,
  resolveGeocodeQuery,
  resolveInitialServerLocation
} from "../../lib/geocode-server";
import { CORE_MODEL_META } from "../../lib/model-registry";
import {
  getTrCatalogEntryById,
  getTrProvinceCenterEntry
} from "../../lib/provinces/catalog-1102";
import {
  TR_PLATE_NUMBERS,
  type TrProvinceCode
} from "../../lib/provinces/types";
import { resetWeatherRuntimeCachesForTests } from "../../lib/weather";
import {
  BURSA_WMO_17116_ELEVATION_M,
  BURSA_WMO_17116_LAT,
  BURSA_WMO_17116_LON
} from "../../lib/weather-client";

interface RecordedRequest {
  url: string;
  userAgent: string | null;
}

function buildHourlyIsoSeries(
  startUtcMs: number,
  count: number,
  offsetHours: number
): string[] {
  const out: string[] = [];
  for (let h = 0; h < count; h++) {
    const d = new Date(startUtcMs + (h + offsetHours) * 3600_000);
    out.push(d.toISOString().slice(0, 16));
  }
  return out;
}

function readHeader(
  initHeaders: HeadersInit | undefined,
  input: string | URL | Request,
  name: string
): string | null {
  if (initHeaders) {
    const h = new Headers(initHeaders);
    const val = h.get(name);
    if (val !== null) return val;
  }
  if (input instanceof Request) {
    return input.headers.get(name);
  }
  return null;
}

function createDeterministicFetchStub(
  nowUtcMs: number,
  recorded: RecordedRequest[],
  overrides?: {
    demElevationM?: number | "error";
    bdcResponse?: Record<string, unknown> | "error";
    overrideForecastReturnedElevationM?: number;
  }
) {
  const baseFloorUtcMs = Math.floor(nowUtcMs / 3600_000) * 3600_000;
  const nowIso = new Date(nowUtcMs).toISOString();

  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const userAgent = readHeader(init?.headers, input, "user-agent");
    recorded.push({ url: rawUrl, userAgent });

    const parsed = new URL(rawUrl);

    // 1. Open-Meteo GLO-90 DEM Elevation API
    if (
      parsed.hostname === "api.open-meteo.com" &&
      parsed.pathname === "/v1/elevation"
    ) {
      if (overrides?.demElevationM === "error") {
        return new Response("DEM upstream failure", { status: 503 });
      }
      const elev = overrides?.demElevationM ?? 420;
      return new Response(JSON.stringify({ elevation: [elev] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 2. BigDataCloud Reverse Geocode API
    if (parsed.hostname.includes("bigdatacloud.net")) {
      if (overrides?.bdcResponse === "error") {
        return new Response("BDC upstream failure", { status: 503 });
      }
      const payload = overrides?.bdcResponse ?? {
        city: "Zürich",
        locality: "Altstadt",
        principalSubdivision: "Kanton Zürich",
        countryName: "İsviçre",
        countryCode: "CH"
      };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 3. RainViewer
    if (parsed.hostname.includes("rainviewer.com")) {
      return new Response(
        JSON.stringify({
          host: "https://tilecache.rainviewer.com",
          generated: Math.floor(nowUtcMs / 1000),
          radar: { past: [], nowcast: [] }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 4. Open-Meteo Marine
    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      const mTimes = buildHourlyIsoSeries(baseFloorUtcMs, 48, 0);
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: 14.2 },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => 14.2)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 5. AviationWeather METAR
    if (parsed.hostname.includes("aviationweather.gov")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 6. MGM Servis API
    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;
      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilParam = (parsed.searchParams.get("il") ?? "").toLowerCase();
        if (ilParam === "kayseri") {
          return new Response(
            JSON.stringify([
              {
                merkezId: 93802,
                ilPlaka: 38,
                il: "Kayseri",
                ilce: "Melikgazi",
                enlem: 38.7205,
                boylam: 35.4826,
                yukseklik: 1054,
                sondurumIstNo: 17196,
                saatlikTahminIstNo: 17196,
                gunlukTahminIstNo: 93801
              },
              {
                merkezId: 93817,
                ilPlaka: 38,
                il: "Kayseri",
                ilce: "Erciyes Kayak Merkezi",
                enlem: 38.5428,
                boylam: 35.5244,
                yukseklik: 2210,
                sondurumIstNo: 18149,
                saatlikTahminIstNo: 0,
                gunlukTahminIstNo: 18149
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
      }
      if (pName.endsWith("/sondurumlar")) {
        const istNo = Number(
          parsed.searchParams.get("istno") ??
            parsed.searchParams.get("istNo") ??
            0
        );
        if (istNo === 18149) {
          return new Response(
            JSON.stringify([
              {
                istNo: 18149,
                sicaklik: -5.4,
                nem: 84,
                aktuelBasinc: 775,
                denizeIndirgenmisBasinc: 1021.0,
                ruzgarHiz: 22,
                ruzgarYon: 350,
                karYukseklik: 58,
                yagis00Now: 0,
                hadiseKodu: "K",
                veriZamani: nowIso
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 7. Air Quality
    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 18,
            pm2_5: 5.0,
            pm10: 10.0,
            ozone: 46,
            nitrogen_dioxide: 6.0,
            sulphur_dioxide: 1.4,
            dust: 2
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 8. Seasonal API
    if (parsed.hostname.includes("seasonal-api.open-meteo.com")) {
      const dates = Array.from({ length: 34 }, (_, d) =>
        new Date(baseFloorUtcMs + d * 86400_000).toISOString().slice(0, 10)
      );
      const daily: Record<string, unknown> = { time: dates };
      for (let m = 1; m <= 6; m++) {
        daily[`temperature_2m_max_member0${m}`] = dates.map(() => 2 + m * 0.2);
        daily[`temperature_2m_min_member0${m}`] = dates.map(() => -6 + m * 0.2);
        daily[`precipitation_sum_member0${m}`] = dates.map(() => 0.6);
      }
      return new Response(JSON.stringify({ daily }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 9. Ensemble API
    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const eTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 0);
      const hourly: Record<string, unknown> = { time: eTimes };
      for (let m = 1; m <= 20; m++) {
        const tag = String(m).padStart(2, "0");
        hourly[`temperature_2m_ecmwf_ifs025_member${tag}`] = eTimes.map(
          (_, h) => Number((-4.5 + Math.sin(h / 4) * 1.8).toFixed(2))
        );
        hourly[`precipitation_ecmwf_ifs025_member${tag}`] = eTimes.map(
          () => 0.4
        );
        hourly[`wind_gusts_10m_ecmwf_ifs025_member${tag}`] = eTimes.map(
          () => 28
        );
        hourly[`cape_ecmwf_ifs025_member${tag}`] = eTimes.map(() => 20);
      }
      return new Response(JSON.stringify({ hourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 10. Previous Runs API
    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      return new Response(JSON.stringify({ hourly: { time: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 11. Open-Meteo Forecast & Multi-Model API
    const modelsParam = parsed.searchParams.get("models");
    const reqElev = parsed.searchParams.get("elevation");
    const returnedElev =
      overrides?.overrideForecastReturnedElevationM ??
      (reqElev !== null ? Number(reqElev) : 1054);
    const baseTemp = returnedElev >= 2000 ? -4.8 : 6.4;

    if (modelsParam) {
      const pastDays = Number(parsed.searchParams.get("past_days") ?? 0);
      const totalH = (pastDays + 16) * 24;
      const startMs = baseFloorUtcMs - pastDays * 86400_000;
      const uTimes = buildHourlyIsoSeries(startMs, totalH, 0);
      const hourly: Record<string, unknown> = { time: uTimes };
      const apiModels = [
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
      for (const mKey of apiModels) {
        hourly[`temperature_2m_${mKey}`] = uTimes.map((_, h) =>
          Number((baseTemp + Math.sin(h / 4) * 1.5).toFixed(2))
        );
        hourly[`dew_point_2m_${mKey}`] = uTimes.map(() => baseTemp - 2.2);
        hourly[`precipitation_${mKey}`] = uTimes.map(() => 0.5);
        hourly[`snowfall_${mKey}`] = uTimes.map(() =>
          returnedElev >= 2000 ? 0.5 : 0
        );
        hourly[`weather_code_${mKey}`] = uTimes.map(() =>
          returnedElev >= 2000 ? 73 : 1
        );
        hourly[`wind_speed_10m_${mKey}`] = uTimes.map(() => 18);
        hourly[`wind_gusts_10m_${mKey}`] = uTimes.map(() => 30);
        hourly[`wind_direction_10m_${mKey}`] = uTimes.map(() => 350);
        hourly[`pressure_msl_${mKey}`] = uTimes.map(() => 1020);
        hourly[`cloud_cover_${mKey}`] = uTimes.map(() => 75);
        hourly[`shortwave_radiation_${mKey}`] = uTimes.map(() => 140);
        hourly[`temperature_850hPa_${mKey}`] = uTimes.map(() => -3.5);
        hourly[`cape_${mKey}`] = uTimes.map(() => 25);
        hourly[`lifted_index_${mKey}`] = uTimes.map(() => 3.0);
      }
      return new Response(
        JSON.stringify({
          elevation: returnedElev,
          timezone:
            parsed.searchParams.get("timezone") === "GMT"
              ? "GMT"
              : "Europe/Istanbul",
          utc_offset_seconds:
            parsed.searchParams.get("timezone") === "GMT" ? 0 : 10800,
          current: {
            time: uTimes[pastDays * 24],
            temperature_2m: baseTemp
          },
          hourly
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const utcOffsetSec = 10800;
    const localTimes = buildHourlyIsoSeries(
      baseFloorUtcMs,
      384,
      utcOffsetSec / 3600
    );
    const dailyDates = Array.from({ length: 16 }, (_, d) =>
      new Date(baseFloorUtcMs + utcOffsetSec * 1000 + d * 86400_000)
        .toISOString()
        .slice(0, 10)
    );
    const min15Times = Array.from({ length: 24 }, (_, q) =>
      new Date(baseFloorUtcMs + utcOffsetSec * 1000 + q * 900_000)
        .toISOString()
        .slice(0, 16)
    );
    const pLevels = [1000, 925, 850, 700, 500, 400, 300];
    const stdGph: Record<number, number> = {
      1000: 120,
      925: 780,
      850: 1490,
      700: 3020,
      500: 5580,
      400: 7220,
      300: 9180
    };
    const hourlyPayload: Record<string, unknown> = {
      time: localTimes,
      temperature_2m: localTimes.map(() => baseTemp),
      apparent_temperature: localTimes.map(() => baseTemp - 2),
      relative_humidity_2m: localTimes.map(() => 80),
      dew_point_2m: localTimes.map(() => baseTemp - 2.5),
      pressure_msl: localTimes.map(() => 1020),
      cloud_cover: localTimes.map(() => 75),
      shortwave_radiation: localTimes.map(() => 140),
      visibility: localTimes.map(() => 9000),
      uv_index: localTimes.map(() => 2),
      wind_speed_10m: localTimes.map(() => 18),
      wind_gusts_10m: localTimes.map(() => 30),
      wind_direction_10m: localTimes.map(() => 350),
      precipitation: localTimes.map(() => 0.5),
      precipitation_probability: localTimes.map(() => 70),
      rain: localTimes.map(() => (returnedElev >= 2000 ? 0 : 0.5)),
      snowfall: localTimes.map(() => (returnedElev >= 2000 ? 0.5 : 0)),
      weather_code: localTimes.map(() => (returnedElev >= 2000 ? 73 : 61)),
      cape: localTimes.map(() => 25),
      lifted_index: localTimes.map(() => 3.0),
      convective_inhibition: localTimes.map(() => -10),
      freezing_level_height: localTimes.map(() => 1800)
    };
    for (const hpa of pLevels) {
      hourlyPayload[`temperature_${hpa}hPa`] = localTimes.map(
        () => baseTemp - ((stdGph[hpa] - returnedElev) / 1000) * 6.0
      );
      hourlyPayload[`relative_humidity_${hpa}hPa`] = localTimes.map(() => 75);
      hourlyPayload[`wind_speed_${hpa}hPa`] = localTimes.map(() => 26);
      hourlyPayload[`wind_direction_${hpa}hPa`] = localTimes.map(() => 350);
      hourlyPayload[`geopotential_height_${hpa}hPa`] = localTimes.map(
        () => stdGph[hpa]
      );
    }

    return new Response(
      JSON.stringify({
        elevation: returnedElev,
        timezone: "Europe/Istanbul",
        utc_offset_seconds: utcOffsetSec,
        current: {
          time: localTimes[0],
          temperature_2m: baseTemp,
          apparent_temperature: baseTemp - 2,
          relative_humidity_2m: 80,
          dew_point_2m: baseTemp - 2.5,
          pressure_msl: 1020,
          cloud_cover: 75,
          wind_speed_10m: 18,
          wind_gusts_10m: 30,
          wind_direction_10m: 350,
          precipitation: 0.5,
          rain: returnedElev >= 2000 ? 0 : 0.5,
          snowfall: returnedElev >= 2000 ? 0.5 : 0,
          weather_code: returnedElev >= 2000 ? 73 : 61,
          is_day: 1
        },
        minutely_15: {
          time: min15Times,
          temperature_2m: min15Times.map(() => baseTemp),
          precipitation: min15Times.map(() => 0.12),
          rain: min15Times.map(() => 0),
          snowfall: min15Times.map(() => (returnedElev >= 2000 ? 0.12 : 0)),
          weather_code: min15Times.map(() => (returnedElev >= 2000 ? 73 : 61)),
          wind_gusts_10m: min15Times.map(() => 28),
          lightning_potential: min15Times.map(() => 0),
          cape: min15Times.map(() => 25)
        },
        hourly: hourlyPayload,
        daily: {
          time: dailyDates,
          weather_code: dailyDates.map(() => (returnedElev >= 2000 ? 73 : 61)),
          temperature_2m_max: dailyDates.map(() => baseTemp + 2),
          temperature_2m_min: dailyDates.map(() => baseTemp - 4),
          precipitation_sum: dailyDates.map(() => 6.0),
          precipitation_probability_max: dailyDates.map(() => 75),
          wind_speed_10m_max: dailyDates.map(() => 28),
          uv_index_max: dailyDates.map(() => 2),
          sunrise: dailyDates.map((d) => `${d}T07:45`),
          sunset: dailyDates.map((d) => `${d}T17:20`)
        }
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

describe("API-GEO-05 — 81 İl API Güvenlik Duvarı, 1.102 Katalog Rakım Tamamlaması ve GLO-90 DEM Ters Coğrafi Kodlama Kalkanı", () => {
  let tmpDataDir: string;
  const fixedNowMs = Date.parse("2026-11-28T12:00:00.000Z");

  beforeEach(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-api-geo-05-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    resetGeocodeCacheForTests();
    resetReverseGeocodeCacheForTests();
    resetWeatherRuntimeCachesForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetGeocodeCacheForTests();
    resetReverseGeocodeCacheForTests();
    resetWeatherRuntimeCachesForTests();
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  });

  it("1. /api/weather & /api/models: tek eksenli koordinat -> 400, çapraz il kodu sahteciliği (?lat=40.76&lon=29.94&pc=TR-34) -> 400, geçerli id=tr-38-erciyes-kayak (rakım parametresi olmadan) -> elevation: 2215 ve X-Atmos-Province: TR-38", async () => {
    const recorded: RecordedRequest[] = [];
    const fetchStub = createDeterministicFetchStub(fixedNowMs, recorded, {
      // Open-Meteo kaba ızgarası 1054m döndürse bile katalogdan tamamlanan 2215m korunmalı
      overrideForecastReturnedElevationM: 1054
    });
    vi.stubGlobal("fetch", fetchStub);

    // 1a. Tek eksenli koordinat (?lat=41.0 yalnız başına ve ?lon=29.94 yalnız başına) -> 400
    const singleAxisWeather = await getWeatherRoute(
      new NextRequest("https://atmos.local/api/weather?lat=41.0")
    );
    expect(singleAxisWeather.status).toBe(400);
    expect(singleAxisWeather.headers.get("cache-control")).toContain(
      "no-store"
    );

    const singleAxisModels = await getModelsRoute(
      new NextRequest("https://atmos.local/api/models?lat=41.0")
    );
    expect(singleAxisModels.status).toBe(400);
    expect(singleAxisModels.headers.get("cache-control")).toContain("no-store");

    // 1b. Çapraz il kodu sahteciliği (?lat=40.76&lon=29.94&pc=TR-34 Kocaeli koordinatına İstanbul kodu) -> 400
    const crossProvinceWeather = await getWeatherRoute(
      new NextRequest(
        "https://atmos.local/api/weather?lat=40.76&lon=29.94&pc=TR-34"
      )
    );
    expect(crossProvinceWeather.status).toBe(400);
    expect(crossProvinceWeather.headers.get("cache-control")).toContain(
      "no-store"
    );
    const crossWeatherBody = await crossProvinceWeather.json();
    expect(crossWeatherBody.error).toContain("TR-34");
    expect(crossWeatherBody.error).toContain("TR-41");

    const crossProvinceModels = await getModelsRoute(
      new NextRequest(
        "https://atmos.local/api/models?lat=40.76&lon=29.94&pc=TR-34"
      )
    );
    expect(crossProvinceModels.status).toBe(400);
    expect(crossProvinceModels.headers.get("cache-control")).toContain(
      "no-store"
    );

    // Güvenlik duvarı redlerinde hiçbir yukarı akış HTTP isteği atılmamış olmalıdır
    expect(recorded).toHaveLength(0);

    // 1c. Geçerli id=tr-38-erciyes-kayak (rakım parametresi OLMADAN) -> elevation: 2215 & X-Atmos-Province: TR-38
    const erciyesWeatherRes = await getWeatherRoute(
      new NextRequest(
        "https://atmos.local/api/weather?lat=38.5428&lon=35.5244&id=tr-38-erciyes-kayak"
      )
    );
    expect(erciyesWeatherRes.status).toBe(200);
    expect(erciyesWeatherRes.headers.get("x-atmos-province")).toBe("TR-38");
    const erciyesWeatherJson = await erciyesWeatherRes.json();
    expect(erciyesWeatherJson.location.provinceCode).toBe("TR-38");
    expect(erciyesWeatherJson.location.elevation).toBe(2215);
    expect(erciyesWeatherJson.location.district).toBe("Erciyes Kayak Merkezi");

    // Open-Meteo /v1/forecast çağrısına elevation=2215 parametresi iletilmiş olmalı
    const forecastCalls = recorded.filter(
      (r) =>
        r.url.includes("api.open-meteo.com/v1/forecast") &&
        !r.url.includes("models=")
    );
    expect(forecastCalls.length).toBeGreaterThan(0);
    expect(
      new URL(forecastCalls[0].url).searchParams.get("elevation")
    ).toBe("2215");

    // /api/models rotası da aynı id=tr-38-erciyes-kayak için elevation: 2215 ve provinceCode: TR-38 döndürmeli
    const erciyesModelsRes = await getModelsRoute(
      new NextRequest(
        "https://atmos.local/api/models?lat=38.5428&lon=35.5244&id=tr-38-erciyes-kayak"
      )
    );
    expect(erciyesModelsRes.status).toBe(200);
    expect(erciyesModelsRes.headers.get("x-atmos-province")).toBe("TR-38");
    const erciyesModelsJson = await erciyesModelsRes.json();
    expect(erciyesModelsJson.provinceCode).toBe("TR-38");
    expect(erciyesModelsJson.elevation).toBe(2215);

    // 1d. Kanonik tr-38-erciyes-zirve (2210 m) ve açıkça gönderilmiş elevation (2650 m) önceliği
    const explicitElevModelsRes = await getModelsRoute(
      new NextRequest(
        "https://atmos.local/api/models?lat=38.5428&lon=35.5244&id=tr-38-erciyes-zirve&elevation=2650"
      )
    );
    expect(explicitElevModelsRes.status).toBe(200);
    const explicitElevModelsJson = await explicitElevModelsRes.json();
    expect(explicitElevModelsJson.elevation).toBe(2650);
    expect(explicitElevModelsJson.provinceCode).toBe("TR-38");

    // Çapraz il sahte katalog ID'si (?lat=40.76&lon=29.94 Kocaeli + id=tr-38-erciyes-kayak) asla Kayseri rakımını sızdırmaz!
    const spoofedCatalogIdModels = await getModelsRoute(
      new NextRequest(
        "https://atmos.local/api/models?lat=40.76&lon=29.94&id=tr-38-erciyes-kayak"
      )
    );
    expect(spoofedCatalogIdModels.status).toBe(200);
    expect(spoofedCatalogIdModels.headers.get("x-atmos-province")).toBe("TR-41");
    const spoofedCatalogIdJson = await spoofedCatalogIdModels.json();
    expect(spoofedCatalogIdJson.provinceCode).toBe("TR-41");
    expect(spoofedCatalogIdJson.elevation).not.toBe(2215);

    // Tüm dış HTTP çağrıları ATMOS_HTTP_USER_AGENT taşıdığını doğrula
    for (const req of recorded) {
      expect(req.userAgent).toBe(ATMOS_HTTP_USER_AGENT);
    }
  });

  it("2. /api/reverse-geocode: küratörlü merkez/zirve yakını (<= 2.2 km & |ΔDEM| <= 90 m) vs yüksek dağ yamacı (> 2.2 km / |ΔDEM| > 90 m -> coord_* & canlı GLO-90 DEM) vs BDC çevrimdışı TR dayanıklılığı vs GLOBAL tıklama", async () => {
    // 2a. Küratörlü ilçe/zirve üzerine doğrudan tıklama (İnegöl, Uludağ, Erciyes, Kadıköy <= 2.2 km)
    const recordedCurated: RecordedRequest[] = [];
    vi.stubGlobal(
      "fetch",
      createDeterministicFetchStub(fixedNowMs, recordedCurated, {
        demElevationM: 310 // İnegöl 295 m -> |310 - 295| = 15 m <= 90 m
      })
    );

    const inegolRes = await getReverseGeocodeRoute(
      new NextRequest(
        "https://atmos.local/api/reverse-geocode?lat=40.0786&lon=29.5140"
      )
    );
    expect(inegolRes.status).toBe(200);
    expect(inegolRes.headers.get("x-atmos-province")).toBe("TR-16");
    const inegolJson = await inegolRes.json();
    expect(inegolJson).toMatchObject({
      id: "bursa-inegol-tr",
      name: "İnegöl",
      district: "İnegöl",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      elevation: 295,
      timezone: "Europe/Istanbul"
    });
    // Küratörlü merkez yakalandığında BigDataCloud'a gereksiz çağrı yapılmaz
    expect(
      recordedCurated.some((r) => r.url.includes("bigdatacloud.net"))
    ).toBe(false);
    expect(recordedCurated[0]?.userAgent).toBe(ATMOS_HTTP_USER_AGENT);

    // Kadıköy katalog kaydı yakınına tıklama (DEM ağ hatası olsa bile katalog kimliği oturur!)
    const kadikoyEntry = getTrCatalogEntryById("tr-34-kadikoy")!;
    expect(kadikoyEntry).toBeDefined();
    vi.stubGlobal(
      "fetch",
      createDeterministicFetchStub(fixedNowMs, recordedCurated, {
        demElevationM: "error",
        bdcResponse: "error"
      })
    );
    const kadikoyRes = await getReverseGeocodeRoute(
      new NextRequest(
        `https://atmos.local/api/reverse-geocode?lat=${(kadikoyEntry.lat + 0.004).toFixed(4)}&lon=${(kadikoyEntry.lon + 0.004).toFixed(4)}`
      )
    );
    expect(kadikoyRes.status).toBe(200);
    const kadikoyJson = await kadikoyRes.json();
    expect(kadikoyJson.id).toBe("tr-34-kadikoy");
    expect(kadikoyJson.name).toBe("Kadıköy");
    expect(kadikoyJson.provinceCode).toBe("TR-34");
    expect(kadikoyJson.elevation).toBe(kadikoyEntry.elevationM);
    expect(kadikoyJson.timezone).toBe("Europe/Istanbul");

    // 2b. Yüksek dağ yamacına tıklama (> 2.2 km uzaklıkta Erciyes yüksek yamacı, DEM = 2840 m, BigDataCloud çökmüş!)
    const recordedSlope: RecordedRequest[] = [];
    vi.stubGlobal(
      "fetch",
      createDeterministicFetchStub(fixedNowMs, recordedSlope, {
        demElevationM: 2840,
        bdcResponse: "error"
      })
    );
    const erciyesFlankRes = await getReverseGeocodeRoute(
      new NextRequest(
        "https://atmos.local/api/reverse-geocode?lat=38.5720&lon=35.4780"
      )
    );
    expect(erciyesFlankRes.status).toBe(200);
    expect(erciyesFlankRes.headers.get("x-atmos-province")).toBe("TR-38");
    const erciyesFlankJson = await erciyesFlankRes.json();
    expect(erciyesFlankJson.id).toBe("coord_38.572_35.478");
    expect(erciyesFlankJson.id).not.toBe("tr-38-erciyes-zirve");
    expect(erciyesFlankJson.elevation).toBe(2840);
    expect(erciyesFlankJson.provinceCode).toBe("TR-38");
    expect(erciyesFlankJson.admin1).toBe("Kayseri");
    expect(erciyesFlankJson.country).toBe("Türkiye");
    expect(erciyesFlankJson.countryCode).toBe("TR");
    expect(erciyesFlankJson.timezone).toBe("Europe/Istanbul");
    expect(erciyesFlankJson.name).toContain("Erciyes");

    // 2c. Merkeze <= 2.2 km yakın olmasına rağmen sarp rakım farkı (|demElev - entry.elevationM| > 90 m) -> ASLA merkez ID'si atanmaz!
    vi.stubGlobal(
      "fetch",
      createDeterministicFetchStub(fixedNowMs, recordedSlope, {
        demElevationM: 1295, // Kayseri Merkez 1054 m -> |1295 - 1054| = 241 m > 90 m!
        bdcResponse: {
          city: "Kayseri",
          locality: "Kayseri",
          principalSubdivision: "İç Anadolu Bölgesi",
          countryName: "Türkiye",
          countryCode: "TR"
        }
      })
    );
    const steepNearCenterRes = await getReverseGeocodeRoute(
      new NextRequest(
        "https://atmos.local/api/reverse-geocode?lat=38.7120&lon=35.4900"
      )
    );
    expect(steepNearCenterRes.status).toBe(200);
    const steepNearCenterJson = await steepNearCenterRes.json();
    expect(steepNearCenterJson.id).toBe("coord_38.712_35.490");
    expect(steepNearCenterJson.elevation).toBe(1295);
    expect(steepNearCenterJson.provinceCode).toBe("TR-38");
    expect(steepNearCenterJson.admin1).toBe("Kayseri");
    expect(steepNearCenterJson.admin1).not.toContain("Bölgesi");

    // 2d. GLOBAL harita tıklaması (Zürih 47.3769, 8.5417 -> provinceCode: "GLOBAL" + GLO-90 DEM rakımı)
    const recordedGlobal: RecordedRequest[] = [];
    vi.stubGlobal(
      "fetch",
      createDeterministicFetchStub(fixedNowMs, recordedGlobal, {
        demElevationM: 408,
        bdcResponse: {
          city: "Zürich",
          locality: "Altstadt",
          principalSubdivision: "Kanton Zürich",
          countryName: "İsviçre",
          countryCode: "CH"
        }
      })
    );
    const zurichRes = await getReverseGeocodeRoute(
      new NextRequest(
        "https://atmos.local/api/reverse-geocode?lat=47.3769&lon=8.5417"
      )
    );
    expect(zurichRes.status).toBe(200);
    expect(zurichRes.headers.get("x-atmos-province")).toBe("GLOBAL");
    const zurichJson = await zurichRes.json();
    expect(zurichJson).toMatchObject({
      id: "coord_47.377_8.542",
      name: "Zürich",
      admin1: "Kanton Zürich",
      provinceCode: "GLOBAL",
      country: "İsviçre",
      countryCode: "CH",
      elevation: 408
    });

    // GLOBAL tam çevrimdışı hata durumunda da 200 fallback JSON + provinceCode: "GLOBAL" döner
    vi.stubGlobal(
      "fetch",
      createDeterministicFetchStub(fixedNowMs, recordedGlobal, {
        demElevationM: "error",
        bdcResponse: "error"
      })
    );
    const globalOfflineRes = await getReverseGeocodeRoute(
      new NextRequest(
        "https://atmos.local/api/reverse-geocode?lat=48.8566&lon=2.3522"
      )
    );
    expect(globalOfflineRes.status).toBe(200);
    const globalOfflineJson = await globalOfflineRes.json();
    expect(globalOfflineJson.provinceCode).toBe("GLOBAL");
    expect(globalOfflineJson.country).toBe("Koordinat");

    // Mevcut readReverseGeocodeCache / writeReverseGeocodeCache export'ları geriye dönük tam uyumludur
    writeReverseGeocodeCache(
      40.2308,
      29.0133,
      {
        id: "bursa-tr",
        name: "Bursa",
        provinceCode: "TR-16",
        country: "Türkiye",
        elevation: 100
      },
      fixedNowMs
    );
    expect(
      readReverseGeocodeCache(40.2309, 29.0131, fixedNowMs + 30_000)?.id
    ).toBe("bursa-tr");

    for (const req of [...recordedCurated, ...recordedSlope, ...recordedGlobal]) {
      expect(req.userAgent).toBe(ATMOS_HTTP_USER_AGENT);
    }
  });

  it("3. resolveGeocodeQuery, /api/geocode & resolveInitialServerLocation: Gebze, 41 Gebze, Erciyes, Yüksekova, Bursa < 1 ms deterministik katalog eşleşmesi ve URL/çerez kimlik-rakım tamamlaması", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("Should not call external network on exact TR catalog hits!");
    });
    vi.stubGlobal("fetch", fetchSpy);

    // Warm up catalog index once before sub-millisecond latency measurement
    await resolveGeocodeQuery("Ankara");
    resetGeocodeCacheForTests();

    const targetQueries: Array<{
      q: string;
      expectedProvince: TrProvinceCode;
      expectedMinElev: number;
      expectedMaxElev: number;
      expectedId?: string;
    }> = [
      {
        q: "Gebze",
        expectedProvince: "TR-41",
        expectedMinElev: 150,
        expectedMaxElev: 220,
        expectedId: "tr-41-gebze"
      },
      {
        q: "41 Gebze",
        expectedProvince: "TR-41",
        expectedMinElev: 150,
        expectedMaxElev: 220,
        expectedId: "tr-41-gebze"
      },
      {
        q: "Erciyes",
        expectedProvince: "TR-38",
        expectedMinElev: 2200,
        expectedMaxElev: 2250,
        expectedId: "tr-38-erciyes-zirve"
      },
      {
        q: "Yüksekova",
        expectedProvince: "TR-30",
        expectedMinElev: 1850,
        expectedMaxElev: 1960,
        expectedId: "tr-30-yuksekova"
      },
      {
        q: "Bursa",
        expectedProvince: "TR-16",
        expectedMinElev: BURSA_WMO_17116_ELEVATION_M,
        expectedMaxElev: BURSA_WMO_17116_ELEVATION_M,
        expectedId: "bursa-tr"
      }
    ];

    for (const item of targetQueries) {
      resetGeocodeCacheForTests();
      const t0 = performance.now();
      const hits = await resolveGeocodeQuery(item.q);
      const elapsedMs = performance.now() - t0;

      expect(elapsedMs).toBeLessThan(1.0);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].provinceCode).toBe(item.expectedProvince);
      expect(hits[0].elevation).toBeGreaterThanOrEqual(item.expectedMinElev);
      expect(hits[0].elevation).toBeLessThanOrEqual(item.expectedMaxElev);
      expect(hits[0].timezone).toBe("Europe/Istanbul");
      if (item.expectedId) {
        expect(hits[0].id).toBe(item.expectedId);
      }
    }

    // Bursa WMO 17116 koordinat kilidi sapmasız korunur
    const bursaTop = (await resolveGeocodeQuery("Bursa"))[0];
    expect(bursaTop.lat).toBe(BURSA_WMO_17116_LAT);
    expect(bursaTop.lon).toBe(BURSA_WMO_17116_LON);
    expect(bursaTop.elevation).toBe(100);

    // /api/geocode HTTP rotası da X-Atmos-Province başlığıyla deterministik döner
    const geocodeRouteRes = await getGeocodeRoute(
      new NextRequest("https://atmos.local/api/geocode?q=41%20Gebze")
    );
    expect(geocodeRouteRes.status).toBe(200);
    expect(geocodeRouteRes.headers.get("x-atmos-province")).toBe("TR-41");
    const geocodeRouteJson = await geocodeRouteRes.json();
    expect(geocodeRouteJson.results[0].id).toBe("tr-41-gebze");

    // 81 ilin tamamında il merkezi katalog kaydı ve provinceCode eşleşmesi deterministik doğrulanır
    for (const plate of TR_PLATE_NUMBERS) {
      const code = `TR-${plate}` as TrProvinceCode;
      const center = getTrProvinceCenterEntry(code);
      expect(center).toBeDefined();
      const hits = await resolveGeocodeQuery(center!.name);
      expect(hits.some((h) => h.provinceCode === code)).toBe(true);
    }

    // Hiçbir dış ağ çağrısı yapılmamış olmalı!
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3b. resolveInitialServerLocation: URL coords & çerezde katalog ID varsa eksik elevation/district/admin1/timezone tamamlanır
    const yuksekovaFromCoordsId = await resolveInitialServerLocation({
      searchStr:
        "?lat=37.5785&lon=44.2862&city=Y%C3%BCksekova&id=tr-30-yuksekova"
    });
    expect(yuksekovaFromCoordsId.fromUrl).toBe(true);
    expect(yuksekovaFromCoordsId.location.provinceCode).toBe("TR-30");
    expect(yuksekovaFromCoordsId.location.elevation).toBe(1877);
    expect(yuksekovaFromCoordsId.location.district).toBe("Yüksekova");
    expect(yuksekovaFromCoordsId.location.admin1).toContain("Hakkari");
    expect(yuksekovaFromCoordsId.location.timezone).toBe("Europe/Istanbul");

    const erciyesFromCookie = await resolveInitialServerLocation({
      searchStr: "",
      cookieVal: encodeURIComponent(
        JSON.stringify({
          id: "tr-38-erciyes-kayak",
          name: "Erciyes Kayak Merkezi",
          lat: 38.5428,
          lon: 35.5244
        })
      )
    });
    expect(erciyesFromCookie.fromUrl).toBe(false);
    expect(erciyesFromCookie.location.provinceCode).toBe("TR-38");
    expect(erciyesFromCookie.location.elevation).toBe(2215);
    expect(erciyesFromCookie.location.district).toBe("Erciyes Kayak Merkezi");
    expect(erciyesFromCookie.location.timezone).toBe("Europe/Istanbul");

    // 3c. Jenerik koordinat paylaşım linki (?lat=40.8230&lon=29.4342&city=Gebze, rakım yok, <= 2.0 km) -> katalogdan rakım ve ilçe yedeklenir
    const gebzeShareLink = await resolveInitialServerLocation({
      searchStr: "?lat=40.8230&lon=29.4342&city=Gebze"
    });
    expect(gebzeShareLink.fromUrl).toBe(true);
    expect(gebzeShareLink.location.provinceCode).toBe("TR-41");
    expect(gebzeShareLink.location.elevation).toBe(176);
    expect(gebzeShareLink.location.district).toBe("Gebze");
    expect(gebzeShareLink.location.timezone).toBe("Europe/Istanbul");
  });
});
