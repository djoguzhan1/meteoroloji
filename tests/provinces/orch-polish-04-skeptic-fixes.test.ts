import { NextRequest } from "next/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getModelsRoute } from "../../app/api/models/route";
import { doesActiveLocationMatchCityOnlyQuery } from "../../context/WeatherContext";
import {
  clearClientForecastSessionForTests,
  isClientCacheLocationCompatible,
  readCachedModelsBundleSync,
  readCachedWeatherBundleSync,
  writeCachedModelsBundle,
  writeCachedWeatherBundle
} from "../../lib/client-forecast-cache";
import * as extendedHorizon from "../../lib/extended-horizon";
import { enrichGeoLocationWithTrCatalog } from "../../lib/geocode-server";
import { CORE_MODEL_META } from "../../lib/model-registry";
import {
  formatBursaDistrictRegimeLabelTr,
  resolveBursaDistrictProfile
} from "../../lib/provinces/bursa-district-engine";
import { getTrCatalogEntryById } from "../../lib/provinces/catalog-1102";
import * as provinceMosEngine from "../../lib/provinces/engine/province-mos-engine";
import * as hypsoBands from "../../lib/provinces/hypsometric-bands-tr81";
import { reconcileNationalDay0PrecipAndHours } from "../../lib/provinces/national-synoptic-bridge";
import {
  evictSnapshotMemoryForTests,
  resetSnapshotStoreForTests,
  saveModelsSnapshotToDisk
} from "../../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  resetStateLedgerForTests
} from "../../lib/state-ledger";
import {
  fetchMultiModelBundle,
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../../lib/weather";
import type { GeoLocation, MultiModelBundle, WeatherBundle } from "../../lib/weather-types";

interface PolishMockScenario {
  windDirDeg?: number;
  windSpeedKmh?: number;
  wind850SpeedKmh?: number;
  wind700SpeedKmh?: number;
  precipMmHr?: number;
  morningPastPrecipMmHr?: number;
  currentHourPrecipMmHr?: number;
  afternoonPrecipMmHr?: number;
  pastDaysInMainForecast?: number;
  min15SlotPrecipMm?: readonly number[];
  popPct?: number;
  cloudCoverPct?: number;
  relHumidityPct?: number;
  baseSeaLevelTempC?: number;
  mgmTodayPrecipByIstNo?: Record<number, number>;
  mgmTempByIstNo?: Record<number, number>;
  failMainOpenMeteo?: boolean;
}

function buildHourlyIsoSeries(startUtcMs: number, count: number, offsetHours: number): string[] {
  const out: string[] = [];
  for (let h = 0; h < count; h++) {
    const d = new Date(startUtcMs + (h + offsetHours) * 3600_000);
    out.push(d.toISOString().slice(0, 16));
  }
  return out;
}

function createPolishMockFetch(
  nowUtcMs: number,
  recordedUrls: string[],
  scenario: PolishMockScenario = {}
) {
  const baseFloorUtcMs = Math.floor(nowUtcMs / 3600_000) * 3600_000;
  const nowIso = new Date(nowUtcMs).toISOString();
  const utcOffsetSec = 10800; // Europe/Istanbul (+03:00)

  const windDir = scenario.windDirDeg ?? 205;
  const windSpd = scenario.windSpeedKmh ?? 20;
  const wind850Spd = scenario.wind850SpeedKmh ?? 34;
  const wind700Spd = scenario.wind700SpeedKmh ?? 40;
  const defaultPrecipMm = scenario.precipMmHr ?? 0.0;
  const popPct = scenario.popPct ?? (defaultPrecipMm >= 0.2 ? 86 : 15);
  const cloudPct = scenario.cloudCoverPct ?? (defaultPrecipMm >= 0.2 ? 90 : 30);
  const rhPct = scenario.relHumidityPct ?? (defaultPrecipMm >= 0.2 ? 88 : 64);
  const seaLevelBaseT = scenario.baseSeaLevelTempC ?? 15.0;

  const todayLocalDate = new Date(baseFloorUtcMs + utcOffsetSec * 1000)
    .toISOString()
    .slice(0, 10);
  const currentLocalHour = Number(
    new Date(baseFloorUtcMs + utcOffsetSec * 1000).toISOString().slice(11, 13)
  );

  return vi.fn(async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    recordedUrls.push(rawUrl);
    const parsed = new URL(rawUrl);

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

    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      const mTimes = buildHourlyIsoSeries(baseFloorUtcMs, 48, 0);
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: 15.0 },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => 15.0)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("opensensemap.org")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("aviationweather.gov")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;

      if (pName.endsWith("/sondurumlar/kar")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/sondurumlar/denizler")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 17063,
              istAd: "Kumköy / Kilyos",
              il: "İstanbul",
              ilce: "Sarıyer",
              enlem: 41.25,
              boylam: 29.04,
              denizSicaklik: 14.6,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilRaw = (parsed.searchParams.get("il") ?? "").toLocaleLowerCase("tr-TR");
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
              },
              {
                merkezId: 93425,
                ilPlaka: 34,
                il: "İstanbul",
                ilce: "Şile",
                enlem: 41.1764,
                boylam: 29.6133,
                yukseklik: 83,
                sondurumIstNo: 17610,
                saatlikTahminIstNo: 17610,
                gunlukTahminIstNo: 93425
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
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
                merkezId: 91607,
                ilPlaka: 16,
                il: "Bursa",
                ilce: "İnegöl",
                enlem: 40.0781,
                boylam: 29.5133,
                yukseklik: 295,
                sondurumIstNo: 17984,
                saatlikTahminIstNo: 17984,
                gunlukTahminIstNo: 91607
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
                sondurumIstNo: 17351,
                saatlikTahminIstNo: 17351,
                gunlukTahminIstNo: 90101
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/sondurumlar")) {
        const keyNum = Number(
          parsed.searchParams.get("istno") ??
            parsed.searchParams.get("istNo") ??
            parsed.searchParams.get("merkezid") ??
            0
        );
        const gaugeMap = scenario.mgmTodayPrecipByIstNo ?? {};
        const tempMap = scenario.mgmTempByIstNo ?? {};
        const obsByKey: Record<number, Record<string, unknown>> = {
          17060: {
            istNo: 17060,
            sicaklik: tempMap[17060] ?? 16.2,
            nem: rhPct,
            aktuelBasinc: 1011,
            denizeIndirgenmisBasinc: 1015.0,
            ruzgarHiz: windSpd,
            ruzgarYon: windDir,
            yagis00Now: gaugeMap[17060] ?? 0,
            yagis24Saat: gaugeMap[17060] ?? 0,
            hadiseKodu: (gaugeMap[17060] ?? 0) > 0 ? "Y" : "PB",
            veriZamani: nowIso
          },
          17610: {
            istNo: 17610,
            sicaklik: tempMap[17610] ?? 13.4,
            nem: rhPct,
            aktuelBasinc: 1005,
            denizeIndirgenmisBasinc: 1015.2,
            ruzgarHiz: windSpd + 4,
            ruzgarYon: windDir,
            yagis00Now: gaugeMap[17610] ?? 0,
            yagis24Saat: gaugeMap[17610] ?? 0,
            hadiseKodu: (gaugeMap[17610] ?? 0) > 0 ? "Y" : "PB",
            veriZamani: nowIso
          },
          17116: {
            istNo: 17116,
            sicaklik: tempMap[17116] ?? 13.8,
            nem: rhPct,
            aktuelBasinc: 1004,
            denizeIndirgenmisBasinc: 1016.0,
            ruzgarHiz: windSpd,
            ruzgarYon: windDir,
            yagis00Now: gaugeMap[17116] ?? 0,
            yagis24Saat: gaugeMap[17116] ?? 0,
            hadiseKodu: (gaugeMap[17116] ?? 0) > 0 ? "Y" : "PB",
            veriZamani: nowIso
          },
          91601: {
            istNo: 17116,
            sicaklik: tempMap[17116] ?? 13.8,
            nem: rhPct,
            aktuelBasinc: 1004,
            denizeIndirgenmisBasinc: 1016.0,
            ruzgarHiz: windSpd,
            ruzgarYon: windDir,
            yagis00Now: gaugeMap[17116] ?? 0,
            yagis24Saat: gaugeMap[17116] ?? 0,
            hadiseKodu: (gaugeMap[17116] ?? 0) > 0 ? "Y" : "PB",
            veriZamani: nowIso
          },
          17984: {
            istNo: 17984,
            sicaklik: tempMap[17984] ?? 10.2,
            nem: rhPct,
            aktuelBasinc: 982,
            denizeIndirgenmisBasinc: 1017.2,
            ruzgarHiz: 8,
            ruzgarYon: windDir,
            yagis1Saat:
              (gaugeMap[17984] ?? 0) > 0
                ? (scenario.currentHourPrecipMmHr ?? defaultPrecipMm)
                : 0,
            yagis00Now: gaugeMap[17984] ?? 0,
            yagis24Saat: gaugeMap[17984] ?? 0,
            hadiseKodu: (gaugeMap[17984] ?? 0) > 0 ? "KY" : "PB",
            veriZamani: nowIso
          },
          91607: {
            istNo: 17984,
            sicaklik: tempMap[17984] ?? 10.2,
            nem: rhPct,
            aktuelBasinc: 982,
            denizeIndirgenmisBasinc: 1017.2,
            ruzgarHiz: 8,
            ruzgarYon: windDir,
            yagis1Saat:
              (gaugeMap[17984] ?? 0) > 0
                ? (scenario.currentHourPrecipMmHr ?? defaultPrecipMm)
                : 0,
            yagis00Now: gaugeMap[17984] ?? 0,
            yagis24Saat: gaugeMap[17984] ?? 0,
            hadiseKodu: (gaugeMap[17984] ?? 0) > 0 ? "KY" : "PB",
            veriZamani: nowIso
          },
          17351: {
            istNo: 17351,
            sicaklik: tempMap[17351] ?? 19.4,
            nem: rhPct,
            aktuelBasinc: 1012,
            denizeIndirgenmisBasinc: 1015.0,
            ruzgarHiz: windSpd,
            ruzgarYon: windDir,
            yagis00Now: gaugeMap[17351] ?? 0,
            yagis24Saat: gaugeMap[17351] ?? 0,
            hadiseKodu: (gaugeMap[17351] ?? 0) > 0 ? "Y" : "PB",
            veriZamani: nowIso
          }
        };
        const hit = obsByKey[keyNum];
        return new Response(JSON.stringify(hit ? [hit] : []), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/tahminler/saatlik")) {
        const istNo = Number(
          parsed.searchParams.get("istno") ?? parsed.searchParams.get("istNo") ?? 0
        );
        const stElev = istNo === 17984 ? 295 : istNo === 17610 ? 83 : 40;
        const stTemp = seaLevelBaseT - (stElev / 1000) * 6.0;
        const tahmin = Array.from({ length: 12 }, (_, idx) => {
          const stepUtcMs = baseFloorUtcMs + idx * 3 * 3600_000;
          const stepLocalIso = new Date(stepUtcMs + utcOffsetSec * 1000).toISOString().slice(0, 16);
          const dPart = stepLocalIso.slice(0, 10);
          const hPart = Number(stepLocalIso.slice(11, 13));
          let stepP = defaultPrecipMm;
          if (dPart === todayLocalDate) {
            if (hPart < currentLocalHour && scenario.morningPastPrecipMmHr !== undefined) {
              stepP = scenario.morningPastPrecipMmHr;
            } else if (hPart === currentLocalHour && scenario.currentHourPrecipMmHr !== undefined) {
              stepP = scenario.currentHourPrecipMmHr;
            } else if (hPart >= currentLocalHour && scenario.afternoonPrecipMmHr !== undefined) {
              stepP = scenario.afternoonPrecipMmHr;
            }
          }
          return {
            tarih: new Date(stepUtcMs).toISOString(),
            sicaklik: Number(stTemp.toFixed(1)),
            hissedilenSicaklik: Number((stTemp - 1).toFixed(1)),
            nem: rhPct,
            ruzgarYon: windDir,
            ruzgarYonu: windDir,
            ruzgarHizi: windSpd,
            maksimumRuzgarHizi: windSpd + 10,
            hadise: stepP >= 2.0 ? "KY" : stepP >= 0.2 ? "Y" : "PB"
          };
        });
        return new Response(JSON.stringify([{ merkezId: istNo, tahmin }]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/tahminler/gunluk")) {
        return new Response(JSON.stringify([{}]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (scenario.failMainOpenMeteo && parsed.hostname.includes("open-meteo.com")) {
      return new Response("Upstream Unavailable", { status: 400 });
    }

    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 20,
            pm2_5: 7.0,
            pm10: 13.0,
            ozone: 42,
            nitrogen_dioxide: 8.5,
            sulphur_dioxide: 1.5,
            dust: 2
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("seasonal-api.open-meteo.com")) {
      const dates = Array.from({ length: 34 }, (_, d) =>
        new Date(baseFloorUtcMs + d * 86400_000).toISOString().slice(0, 10)
      );
      const daily: Record<string, unknown> = { time: dates };
      for (let m = 1; m <= 6; m++) {
        daily[`temperature_2m_max_member0${m}`] = dates.map(() => 14 + m * 0.2);
        daily[`temperature_2m_min_member0${m}`] = dates.map(() => 5 + m * 0.2);
        daily[`precipitation_sum_member0${m}`] = dates.map(() => defaultPrecipMm * 6);
      }
      return new Response(JSON.stringify({ daily }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      return new Response(JSON.stringify({ hourly: { time: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    const elevParam = Number(parsed.searchParams.get("elevation") ?? 100);
    const baseAtElevC = Number((seaLevelBaseT - (elevParam / 1000) * 6.0).toFixed(2));
    const dewAtElevC = Number(
      (baseAtElevC - Math.max(1.2, (100 - rhPct) * 0.18)).toFixed(2)
    );

    const resolveHourPrecip = (localIsoTime: string): number => {
      const dPart = localIsoTime.slice(0, 10);
      const hPart = Number(localIsoTime.slice(11, 13));
      if (dPart === todayLocalDate) {
        if (hPart < currentLocalHour && scenario.morningPastPrecipMmHr !== undefined) {
          return scenario.morningPastPrecipMmHr;
        }
        if (hPart === currentLocalHour && scenario.currentHourPrecipMmHr !== undefined) {
          return scenario.currentHourPrecipMmHr;
        }
        if (hPart >= currentLocalHour && scenario.afternoonPrecipMmHr !== undefined) {
          return scenario.afternoonPrecipMmHr;
        }
      }
      return defaultPrecipMm;
    };

    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const eTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 0);
      const hourly: Record<string, unknown> = { time: eTimes };
      for (let m = 1; m <= 16; m++) {
        const tag = String(m).padStart(2, "0");
        hourly[`temperature_2m_ecmwf_ifs025_member${tag}`] = eTimes.map((_, h) =>
          Number((baseAtElevC + Math.sin(h / 4) * 1.5 + (m - 8) * 0.08).toFixed(2))
        );
        hourly[`precipitation_ecmwf_ifs025_member${tag}`] = eTimes.map((utcIso) => {
          const localIso = new Date(Date.parse(`${utcIso}:00Z`) + utcOffsetSec * 1000)
            .toISOString()
            .slice(0, 16);
          return resolveHourPrecip(localIso);
        });
        hourly[`wind_gusts_10m_ecmwf_ifs025_member${tag}`] = eTimes.map(() => windSpd + 12);
        hourly[`cape_ecmwf_ifs025_member${tag}`] = eTimes.map(() => 40);
      }
      return new Response(JSON.stringify({ hourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    const modelsParam = parsed.searchParams.get("models");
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
      const t850Val = Number((seaLevelBaseT - 1.46 * 6.0).toFixed(1));
      const t700Val = Number((seaLevelBaseT - 3.01 * 6.0).toFixed(1));

      for (const mKey of apiModels) {
        hourly[`temperature_2m_${mKey}`] = uTimes.map((_, h) =>
          Number((baseAtElevC + Math.sin(h / 4) * 1.5).toFixed(2))
        );
        hourly[`dew_point_2m_${mKey}`] = uTimes.map(() => dewAtElevC);
        hourly[`precipitation_${mKey}`] = uTimes.map((utcIso) => {
          const localIso = new Date(Date.parse(`${utcIso}:00Z`) + utcOffsetSec * 1000)
            .toISOString()
            .slice(0, 16);
          return resolveHourPrecip(localIso);
        });
        hourly[`snowfall_${mKey}`] = uTimes.map(() => 0);
        hourly[`weather_code_${mKey}`] = uTimes.map((utcIso) => {
          const localIso = new Date(Date.parse(`${utcIso}:00Z`) + utcOffsetSec * 1000)
            .toISOString()
            .slice(0, 16);
          return resolveHourPrecip(localIso) > 0 ? 61 : 1;
        });
        hourly[`wind_speed_10m_${mKey}`] = uTimes.map(() => windSpd);
        hourly[`wind_gusts_10m_${mKey}`] = uTimes.map(() => windSpd + 12);
        hourly[`wind_direction_10m_${mKey}`] = uTimes.map(() => windDir);
        hourly[`pressure_msl_${mKey}`] = uTimes.map(() => 1014.5);
        hourly[`cloud_cover_${mKey}`] = uTimes.map(() => cloudPct);
        hourly[`shortwave_radiation_${mKey}`] = uTimes.map((_, h) =>
          h % 24 >= 8 && h % 24 <= 16 ? 320 : 0
        );
        hourly[`temperature_850hPa_${mKey}`] = uTimes.map(() => t850Val);
        hourly[`temperature_700hPa_${mKey}`] = uTimes.map(() => t700Val);
        hourly[`wind_speed_700hPa_${mKey}`] = uTimes.map(() => wind700Spd);
        hourly[`wind_direction_700hPa_${mKey}`] = uTimes.map(() => windDir);
        hourly[`cape_${mKey}`] = uTimes.map(() => 40);
        hourly[`lifted_index_${mKey}`] = uTimes.map(() => 1.5);
      }

      return new Response(
        JSON.stringify({
          elevation: elevParam,
          timezone: "GMT",
          utc_offset_seconds: 0,
          current: {
            time: uTimes[pastDays * 24],
            temperature_2m: baseAtElevC
          },
          hourly
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Main Open-Meteo forecast (includes morning hours of Day-0 from 00:00 local so pastTodayModelMm is tested!)
    const day0MidnightUtcMs =
      Date.parse(`${todayLocalDate}T00:00:00Z`) - utcOffsetSec * 1000;
    const extraPastDays = scenario.pastDaysInMainForecast ?? 0;
    const mainStartUtcMs = day0MidnightUtcMs - extraPastDays * 86400_000;
    const totalLocalHours = (extraPastDays + 16) * 24;
    const localTimes = buildHourlyIsoSeries(mainStartUtcMs, totalLocalHours, 3);

    const dailyDates = Array.from({ length: 16 }, (_, d) =>
      new Date(day0MidnightUtcMs + utcOffsetSec * 1000 + d * 86400_000)
        .toISOString()
        .slice(0, 10)
    );
    const min15Times = Array.from({ length: 24 }, (_, q) =>
      new Date(baseFloorUtcMs + utcOffsetSec * 1000 + q * 900_000)
        .toISOString()
        .slice(0, 16)
    );

    const pLevels11 = [1000, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300];
    const stdGph11: Record<number, number> = {
      1000: 110,
      950: 540,
      925: 760,
      900: 990,
      850: 1460,
      800: 1950,
      700: 3010,
      600: 4200,
      500: 5570,
      400: 7180,
      300: 9160
    };

    const hourlyPrecipSeries = localTimes.map((t) => resolveHourPrecip(t));
    const currentLocalIso = new Date(nowUtcMs + utcOffsetSec * 1000)
      .toISOString()
      .slice(0, 16);
    const currentPrecipNow = resolveHourPrecip(currentLocalIso);

    const hourlyPayload: Record<string, unknown> = {
      time: localTimes,
      temperature_2m: localTimes.map((_, h) =>
        Number((baseAtElevC + Math.sin(h / 4) * 1.5).toFixed(2))
      ),
      apparent_temperature: localTimes.map((_, h) =>
        Number((baseAtElevC - 1.0 + Math.sin(h / 4) * 1.5).toFixed(2))
      ),
      relative_humidity_2m: localTimes.map(() => rhPct),
      dew_point_2m: localTimes.map(() => dewAtElevC),
      pressure_msl: localTimes.map(() => 1014.5),
      cloud_cover: localTimes.map((_, i) => (hourlyPrecipSeries[i] > 0 ? 92 : cloudPct)),
      shortwave_radiation: localTimes.map((_, h) => (h % 24 >= 9 && h % 24 <= 17 ? 350 : 0)),
      visibility: localTimes.map((_, i) => (hourlyPrecipSeries[i] >= 1.0 ? 8000 : 18000)),
      uv_index: localTimes.map((_, h) => (h % 24 >= 10 && h % 24 <= 15 ? 4 : 0)),
      wind_speed_10m: localTimes.map(() => windSpd),
      wind_gusts_10m: localTimes.map(() => windSpd + 12),
      wind_direction_10m: localTimes.map(() => windDir),
      precipitation: hourlyPrecipSeries,
      precipitation_probability: localTimes.map((_, i) =>
        hourlyPrecipSeries[i] >= 0.2 ? 88 : popPct
      ),
      rain: localTimes.map((_, i) => (baseAtElevC > 1.0 ? hourlyPrecipSeries[i] : 0)),
      snowfall: localTimes.map((_, i) =>
        hourlyPrecipSeries[i] > 0 && baseAtElevC <= 1.0
          ? Number((hourlyPrecipSeries[i] * 0.85).toFixed(2))
          : 0
      ),
      weather_code: localTimes.map((_, i) =>
        hourlyPrecipSeries[i] >= 1.5 ? 63 : hourlyPrecipSeries[i] > 0 ? 61 : 1
      ),
      cape: localTimes.map(() => 40),
      lifted_index: localTimes.map(() => 1.5),
      convective_inhibition: localTimes.map(() => -12),
      freezing_level_height: localTimes.map(() =>
        Math.max(400, Math.round((seaLevelBaseT / 6.0) * 1000))
      )
    };

    for (const hpa of pLevels11) {
      const alt = stdGph11[hpa];
      const tIso = Number((seaLevelBaseT - (alt / 1000) * 6.0).toFixed(1));
      const wsIso = hpa === 850 ? wind850Spd : hpa <= 700 ? wind700Spd : windSpd + 8;
      hourlyPayload[`temperature_${hpa}hPa`] = localTimes.map(() => tIso);
      hourlyPayload[`relative_humidity_${hpa}hPa`] = localTimes.map(() => rhPct);
      hourlyPayload[`wind_speed_${hpa}hPa`] = localTimes.map(() => wsIso);
      hourlyPayload[`wind_direction_${hpa}hPa`] = localTimes.map(() => windDir);
      hourlyPayload[`geopotential_height_${hpa}hPa`] = localTimes.map(() => alt);
    }

    const day0Sum = hourlyPrecipSeries
      .slice(extraPastDays * 24, (extraPastDays + 1) * 24)
      .reduce((acc, v) => acc + v, 0);

    return new Response(
      JSON.stringify({
        elevation: elevParam,
        timezone: "Europe/Istanbul",
        utc_offset_seconds: utcOffsetSec,
        current: {
          time: currentLocalIso,
          temperature_2m: baseAtElevC,
          apparent_temperature: baseAtElevC - 1.0,
          relative_humidity_2m: rhPct,
          dew_point_2m: dewAtElevC,
          pressure_msl: 1014.5,
          cloud_cover: currentPrecipNow > 0 ? 92 : cloudPct,
          wind_speed_10m: windSpd,
          wind_gusts_10m: windSpd + 12,
          wind_direction_10m: windDir,
          precipitation: currentPrecipNow,
          rain: baseAtElevC > 1.0 ? currentPrecipNow : 0,
          snowfall:
            currentPrecipNow > 0 && baseAtElevC <= 1.0
              ? Number((currentPrecipNow * 0.85).toFixed(2))
              : 0,
          weather_code: currentPrecipNow >= 1.5 ? 63 : currentPrecipNow > 0 ? 61 : 1,
          is_day: 1
        },
        minutely_15: {
          time: min15Times,
          temperature_2m: min15Times.map(() => baseAtElevC),
          precipitation: min15Times.map((_, q) =>
            scenario.min15SlotPrecipMm && q < scenario.min15SlotPrecipMm.length
              ? scenario.min15SlotPrecipMm[q]
              : Number((currentPrecipNow * 0.25).toFixed(2))
          ),
          rain: min15Times.map((_, q) => {
            const slotP =
              scenario.min15SlotPrecipMm && q < scenario.min15SlotPrecipMm.length
                ? scenario.min15SlotPrecipMm[q]
                : Number((currentPrecipNow * 0.25).toFixed(2));
            return baseAtElevC > 1.0 ? slotP : 0;
          }),
          snowfall: min15Times.map(() => 0),
          weather_code: min15Times.map(() => (currentPrecipNow > 0 ? 61 : 1)),
          wind_gusts_10m: min15Times.map(() => windSpd + 12),
          lightning_potential: min15Times.map(() => 0),
          cape: min15Times.map(() => 40)
        },
        hourly: hourlyPayload,
        daily: {
          time: dailyDates,
          weather_code: dailyDates.map((_, d) =>
            (d === 0 ? day0Sum : defaultPrecipMm * 12) >= 1.0 ? 63 : 1
          ),
          temperature_2m_max: dailyDates.map(() => baseAtElevC + 3),
          temperature_2m_min: dailyDates.map(() => baseAtElevC - 3),
          precipitation_sum: dailyDates.map((_, d) =>
            Number((d === 0 ? day0Sum : defaultPrecipMm * 12).toFixed(1))
          ),
          precipitation_probability_max: dailyDates.map(() => popPct),
          wind_speed_10m_max: dailyDates.map(() => windSpd + 8),
          uv_index_max: dailyDates.map(() => 4),
          sunrise: dailyDates.map((d) => `${d}T07:50`),
          sunset: dailyDates.map((d) => `${d}T17:38`)
        }
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

describe("ORCH-POLISH-04 — QA-SKEPTIC-04 Bulgularının Eksiksiz Kapatılması ([SK4-01..SK4-12])", () => {
  let tmpVaultDir: string;
  const fixedDaytimeUtcMs = Date.parse("2026-11-29T10:00:00.000Z"); // 13:00 TRT

  beforeEach(() => {
    tmpVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-orch-polish04-"));
    process.env.ATMOS_DATA_DIR = tmpVaultDir;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(fixedDaytimeUtcMs));
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    clearClientForecastSessionForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    try {
      fs.rmSync(tmpVaultDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup error
    }
  });

  it("[SK4-01] 80 ulusal ilde evaluateProvinceCalibratedHour 4 çağrı noktasında tam uzamsal ve fiziksel parametreleri alır; Şile (~70 km) vs Bakırköy (merkez) gamma_0 sönümlemesi canlı çalışır", async () => {
    const spyEval = vi.spyOn(provinceMosEngine, "evaluateProvinceCalibratedHour");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createPolishMockFetch(fixedDaytimeUtcMs, urls, {
        windDirDeg: 205,
        windSpeedKmh: 26,
        precipMmHr: 0.4,
        popPct: 74,
        mgmTempByIstNo: { 17060: 17.5, 17610: 13.0 }
      })
    );

    const bakirkoyLoc: GeoLocation = {
      id: "tr-34-istanbul-merkez",
      name: "İstanbul",
      admin1: "İstanbul · Merkez (WMO 17060)",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9819,
      lon: 28.8208,
      elevation: 33,
      timezone: "Europe/Istanbul"
    };

    const bakirkoyBundle = await fetchWeatherBundle(bakirkoyLoc);
    expect(bakirkoyBundle.location.provinceCode).toBe("TR-34");

    const bakirkoyCalls = spyEval.mock.calls.map(([arg], idx) => ({
      arg,
      res: spyEval.mock.results[idx]?.value
    }));
    expect(bakirkoyCalls.length).toBeGreaterThan(50);

    // Dört çağrı tipinin tamamında (leadHour=0 baseEval0, ana saatlik 0..47, extended >=48, geçmiş saatler)
    // targetPoint, centerElevationM ve targetMetadata iletilmiş olmalıdır
    for (const c of bakirkoyCalls) {
      expect(c.arg.targetPoint).toEqual({
        lat: 40.9819,
        lon: 28.8208,
        elevationM: 33
      });
      expect(c.arg.centerElevationM).toBe(33);
      expect(c.arg.targetMetadata).toBeDefined();
      expect(typeof c.arg.distFromCenterKm).toBe("number");
      expect(c.arg.distFromCenterKm!).toBeLessThan(2.0);
    }

    // Ana saatlik döngü çağrılarında drivers, ensemblePopPct ve externalFoehnDeltaC dolu olmalıdır
    const mainHourlyCall = bakirkoyCalls.find(
      (c) => c.arg.leadHours === 6 && c.arg.ensemblePopPct !== undefined
    );
    expect(mainHourlyCall).toBeDefined();
    expect(mainHourlyCall!.arg.drivers).toBeDefined();
    expect(typeof mainHourlyCall!.arg.drivers!.windDirDeg).toBe("number");
    expect(typeof mainHourlyCall!.arg.drivers!.windSpeedKmh).toBe("number");
    expect(typeof mainHourlyCall!.arg.drivers!.relHumidityPct).toBe("number");
    expect(typeof mainHourlyCall!.arg.drivers!.cloudCoverPct).toBe("number");
    expect(typeof mainHourlyCall!.arg.drivers!.solarElevationDeg).toBe("number");
    expect(typeof mainHourlyCall!.arg.externalFoehnDeltaC).toBe("number");
    expect(mainHourlyCall!.res.centerLocalityGamma).toBeGreaterThan(0.95);

    // T+0 baseEval0 ve ana saatlik T+0 (localHour === 13) çağrılarında drivers ve mgmAlaroHourly tutarlı geçirilmelidir (çift ofset önlemi)
    const originLead0Calls = bakirkoyCalls.filter(
      (c) => c.arg.leadHours === 0 && c.arg.localHour === 13
    );
    expect(originLead0Calls.length).toBe(2);
    for (const l0 of originLead0Calls) {
      expect(l0.arg.drivers).toBeDefined();
      expect(l0.arg.mgmAlaroHourly).toBeDefined();
    }

    // Şimdi Şile (~70 km uzakta, Karadeniz kıyısı alt-havzası) için çalıştır ve gamma_0 sönümlemesini doğrula!
    spyEval.mockClear();
    const sileEntry = getTrCatalogEntryById("tr-34-sile")!;
    expect(sileEntry).toBeDefined();

    const sileLoc: GeoLocation = {
      id: sileEntry.id,
      name: sileEntry.name,
      district: sileEntry.name,
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: sileEntry.lat,
      lon: sileEntry.lon,
      elevation: sileEntry.elevationM,
      timezone: "Europe/Istanbul"
    };

    await fetchWeatherBundle(sileLoc);
    const sileCalls = spyEval.mock.calls.map(([arg], idx) => ({
      arg,
      res: spyEval.mock.results[idx]?.value
    }));
    expect(sileCalls.length).toBeGreaterThan(50);

    const sileLead6 = sileCalls.find(
      (c) => c.arg.leadHours === 6 && c.arg.ensemblePopPct !== undefined
    );
    expect(sileLead6).toBeDefined();
    expect(sileLead6!.arg.centerElevationM).toBe(33);
    expect(sileLead6!.arg.distFromCenterKm).toBeGreaterThan(55);
    // Bakırköy'de > 0.95 olan gamma_0, Şile'de (~70 km + farklı alt-havza) güçlü biçimde sönümlenir!
    expect(sileLead6!.res.centerLocalityGamma).toBeLessThan(0.15);
  });

  it("[SK4-02] 80 ulusal ilde kuru istasyon (0 mm) sabah yağışını silmez; gerçek istasyon birikimi ise kalan saatlerin yağışıyla toplanır", async () => {
    // Senaryo A: Sabah (00:00..12:00 TRT, 13 saat) saatte 1.5 mm yağış yağmış (toplam ~19.5 mm),
    // öğleden sonra (13:00..23:00 TRT, 11 saat) saatte 1.0 mm bekleniyor (~11 mm).
    // Kuru/arızalı MGM istasyonu yagis00Now: 0 raporlasa bile sabah yağışı sıfırlanmamalıdır!
    const urlsDryGauge: string[] = [];
    vi.stubGlobal(
      "fetch",
      createPolishMockFetch(fixedDaytimeUtcMs, urlsDryGauge, {
        morningPastPrecipMmHr: 1.5,
        afternoonPrecipMmHr: 1.0,
        mgmTodayPrecipByIstNo: { 17060: 0 }
      })
    );

    const istLoc: GeoLocation = {
      id: "tr-34-istanbul-merkez",
      name: "İstanbul",
      admin1: "İstanbul · Merkez (WMO 17060)",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9819,
      lon: 28.8208,
      elevation: 33,
      timezone: "Europe/Istanbul"
    };

    const dryGaugeBundle = await fetchWeatherBundle(istLoc);
    const remainingOnlySum = dryGaugeBundle.hourly
      .filter((h) => h.time.startsWith("2026-11-29"))
      .reduce((acc, h) => acc + h.precipitation, 0);

    // Kalan 11 saatin toplamı ~8-13 mm iken, tam 24 saatlik daily[0].precipSum sabahki ~19.5 mm'yi de korumalıdır!
    expect(dryGaugeBundle.daily[0].precipSum).toBeGreaterThan(remainingOnlySum + 10.0);

    // Senaryo B: Yerel istasyon (|Δz| <= 300 m, yakın mesafe) sabah 14.0 mm gerçek yağış ölçmüş +
    // öğleden sonra 6.5 mm model yağışı kalan saatlerde bekleniyor -> toplam ~20.5 mm olmalıdır!
    const reconciledWetGauge = reconcileNationalDay0PrecipAndHours({
      targetLat: 40.9819,
      targetLon: 28.8208,
      targetElevationM: 33,
      provinceCode: "TR-34",
      centerElevationM: 33,
      localHour: 13,
      localMinute: 0,
      matchedDayHours: 11,
      sumTodayHourlyMm: 10.5, // model sabah 4.0 + kalan 6.5 tahmin etmiş olsun
      pastTodayHourlyMm: 4.0,
      remainingTodayFromNowMm: 6.5,
      sumTodayHourlyP90Mm: 14.0,
      remainingTodayFromNowP90Mm: 9.0,
      explicitLocalGaugeTodayFloorMm: 14.0,
      rawDailyPrecipSumMm: 10.5,
      rawDailyPopMaxPct: 85,
      hourlyMaxPopPct: 88,
      rawDailyWindMaxKmh: 28,
      hourlyMaxWindKmh: 26,
      rawDailyMinTempC: 9.0,
      rawDailyMaxTempC: 15.0,
      hourlyMinTempC: 10.0,
      hourlyMaxTempC: 14.8,
      currentTempC: 13.5
    });

    // Sabahki gerçek 14.0 mm + günün kalan 6.5 mm yağışı = 20.5 mm (eski Math.max(14.0, 10.5) = 14.0 hatası kapalı!)
    expect(reconciledWetGauge.reconciledPrecipMm).toBeCloseTo(20.5, 1);
  });

  it("[SK4-02] Bursa ilçelerinde (isBursaDistrictMode) saat ortasında (13:30 TRT) hasLiveTodayRain aktifken geçen çeyrek saatler çift sayılmaz; kanonik bursa-tr sıfır-sapma korunur", async () => {
    const midHourUtcMs = Date.parse("2026-11-29T10:30:00.000Z"); // 13:30 TRT (slot 0 ve 1 geçmiş, slot 2 ve 3 kalan)
    vi.setSystemTime(new Date(midHourUtcMs));

    const urls: string[] = [];
    // 13:00 saatindeki 4 adet 15-dk diliminde her biri 2.0 mm (geçen 30 dk = 4.0 mm, kalan 30 dk = 4.0 mm);
    // sonraki saatlerde 0 mm yağış olsun ve İnegöl MGM istasyonu (17984) sabah+13:30'a kadar 6.0 mm ölçmüş olsun.
    const min15Slots = Array.from({ length: 24 }, (_, q) => (q < 4 ? 2.0 : 0.0));
    vi.stubGlobal(
      "fetch",
      createPolishMockFetch(midHourUtcMs, urls, {
        windDirDeg: 25,
        relHumidityPct: 95,
        cloudCoverPct: 96,
        popPct: 92,
        morningPastPrecipMmHr: 0.0,
        currentHourPrecipMmHr: 8.0,
        afternoonPrecipMmHr: 0.0,
        min15SlotPrecipMm: min15Slots,
        mgmTodayPrecipByIstNo: { 17984: 6.0, 17116: 6.0 }
      })
    );

    const inegolLoc: GeoLocation = {
      id: "bursa-inegol-tr",
      name: "İnegöl",
      district: "İnegöl",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.0781,
      lon: 29.5133,
      elevation: 295,
      timezone: "Europe/Istanbul"
    };

    const inegolBundle = await fetchWeatherBundle(inegolLoc);
    const fullHour13Min15Sum = inegolBundle.minutely15!
      .filter((m) => m.time.startsWith("2026-11-29T13:"))
      .reduce((acc, m) => acc + m.precipitation, 0);
    const remHour13Min15Sum = inegolBundle.minutely15!
      .filter((m) => m.time >= "2026-11-29T13:30" && m.time < "2026-11-29T14:00")
      .reduce((acc, m) => acc + m.precipitation, 0);
    expect(fullHour13Min15Sum).toBeGreaterThanOrEqual(7.0);
    // 13:00 saatinin tam saatlik hızı ~8.0 mm/sa iken, 13:30 itibarıyla kalan 2 çeyrek saatin (13:30 ve 13:45)
    // toplam kütlesi remHour13Min15Sum (~3.5-4.5 mm)'dir.
    // daily[0].precipSum = 6.0 mm (istasyon birikimi) + remHour13Min15Sum (~10.0 mm) olmalı;
    // tam saatlik ~8.0 mm eklenip ~14.0 mm'ye çift sayılmamalıdır!
    const futureAfternoonSum = inegolBundle.hourly
      .filter((h) => h.time >= "2026-11-29T14:00" && h.time <= "2026-11-29T23:00")
      .reduce((acc, h) => acc + h.precipitation, 0);
    expect(remHour13Min15Sum).toBeGreaterThanOrEqual(3.0);
    expect(remHour13Min15Sum).toBeLessThanOrEqual(5.0);
    // Kütle korunumu özdeşliği: istasyon (6.0) + 13:30..14:00 kalan yarım saat + 14:00..23:00 gelecek saatler!
    expect(inegolBundle.daily[0].precipSum).toBeCloseTo(
      6.0 + remHour13Min15Sum + futureAfternoonSum,
      1
    );
    // Geçen 13:00..13:30 dilimleri (~4.0 mm) kesinlikle çift sayılmamıştır!
    expect(inegolBundle.daily[0].precipSum).toBeLessThan(
      6.0 + fullHour13Min15Sum + futureAfternoonSum - 3.0
    );
  });

  it("[SK4-03 & SK4-09] L3 disk snapshot <= 65 m rakım kalkanı (eski 150 m açığı kapatıldı) ve /api/models id/district izolasyonu eksiksiz çalışır", async () => {
    // 1) L3 Models disk snapshot: 100 m için kaydedilen paket, 190 m (|Δz| = 90 m > 65 m) sorgusunda reddedilmelidir!
    const fakeSavedModels100m: MultiModelBundle = {
      fetchedAt: new Date(fixedDaytimeUtcMs).toISOString(),
      lat: 37.8715,
      lon: 32.4846,
      elevation: 100,
      provinceCode: "TR-42",
      id: "coord_37.8715_32.4846_100",
      temp2m: [],
      temp850: [],
      precip: [],
      wind10m: [],
      summary: {
        precip72h: {} as MultiModelBundle["summary"]["precip72h"],
        precip168h: {} as MultiModelBundle["summary"]["precip168h"],
        precip360h: {} as MultiModelBundle["summary"]["precip360h"],
        maxSpreadTemp2m: 1.1,
        min850hPa: {} as MultiModelBundle["summary"]["min850hPa"]
      }
    };

    saveModelsSnapshotToDisk(fakeSavedModels100m, fixedDaytimeUtcMs, true, {
      provinceCode: "TR-42",
      elevationM: 100,
      id: "coord_37.8715_32.4846_100"
    });

    const failUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createPolishMockFetch(fixedDaytimeUtcMs, failUrls, {
        failMainOpenMeteo: true
      })
    );

    // 130 m (|Δz| = 30 m <= 65 m) aynı kimliksiz koordinatta L3 snapshot'tan dönebilir,
    // ancak 190 m (|Δz| = 90 m > 65 m) kesinlikle reddedilip hata fırlatmalıdır!
    await expect(
      fetchMultiModelBundle(37.8715, 32.4846, {
        provinceCode: "TR-42",
        elevation: 190,
        id: "coord_37.8715_32.4846_190"
      })
    ).rejects.toThrow();

    // 2) /api/models route: Adana Merkez (district yok) vs Seyhan (district="Seyhan") kimlik ve yanıt izolasyonu
    const liveUrls: string[] = [];
    vi.stubGlobal("fetch", createPolishMockFetch(fixedDaytimeUtcMs, liveUrls));

    const adanaReq = new NextRequest(
      "http://localhost:3000/api/models?lat=36.9838&lon=35.2980&elev=23&pc=TR-01&id=tr-01-adana-merkez&name=Adana"
    );
    const seyhanReq = new NextRequest(
      "http://localhost:3000/api/models?lat=36.9962&lon=35.3142&elev=24&pc=TR-01&id=tr-01-seyhan&district=Seyhan&name=Seyhan"
    );

    const adanaRes = await getModelsRoute(adanaReq);
    const adanaJson = (await adanaRes.json()) as MultiModelBundle;
    expect(adanaRes.status).toBe(200);
    expect(adanaJson.id).toBe("tr-01-adana-merkez");
    expect(adanaJson.district).toBeUndefined();

    const seyhanRes = await getModelsRoute(seyhanReq);
    const seyhanJson = (await seyhanRes.json()) as MultiModelBundle;
    expect(seyhanRes.status).toBe(200);
    expect(seyhanJson.id).toBe("tr-01-seyhan");
    expect(seyhanJson.district).toBe("Seyhan");
    expect(seyhanJson.lat).toBeCloseTo(36.9962, 4);
  });

  it("[SK4-04 & SK4-11] Yakın katalog çiftlerinde (Beyoğlu vs Fatih, Ilgaz Zirve vs Yurduntepe, Adana vs Seyhan) istemci önbelleği sızdırmaz; F5 sentetik lat_lon kimliği tekil katalog ID'sini geri yükler", () => {
    // 1) Beyoğlu vs Fatih (<= 0.018°, <= 65 m, farklı Türkçe-normalize name)
    expect(
      isClientCacheLocationCompatible(
        {
          lat: 41.0311,
          lon: 28.9744,
          provinceCode: "TR-34",
          elevation: 52,
          name: "Beyoğlu"
        },
        {
          lat: 41.0186,
          lon: 28.9603,
          provinceCode: "TR-34",
          elevation: 38,
          name: "Fatih"
        }
      )
    ).toBe(false);

    // 2) Ilgaz Zirve vs Ilgaz Yurduntepe (<= 0.018°, <= 65 m, farklı name)
    expect(
      isClientCacheLocationCompatible(
        {
          lat: 41.0715,
          lon: 33.732,
          provinceCode: "TR-18",
          elevation: 2010,
          name: "Ilgaz Zirve"
        },
        {
          lat: 41.0645,
          lon: 33.724,
          provinceCode: "TR-18",
          elevation: 1985,
          name: "Ilgaz Yurduntepe"
        }
      )
    ).toBe(false);

    // 3) Adana Merkez (district: undefined) vs Seyhan (district: "Seyhan") (Δlat=0.0124°, Δlon=0.0162°, Δz=1 m)
    expect(
      isClientCacheLocationCompatible(
        {
          lat: 36.9838,
          lon: 35.298,
          provinceCode: "TR-01",
          elevation: 23,
          district: undefined,
          name: "Adana"
        },
        {
          lat: 36.9962,
          lon: 35.3142,
          provinceCode: "TR-01",
          elevation: 24,
          district: "Seyhan",
          name: "Seyhan"
        }
      )
    ).toBe(false);

    // Kanonik Bursa Merkez ("bursa-tr", "Bursa") <-> "tr-16-bursa-merkez" ("Bursa Merkez") korunmalıdır!
    expect(
      isClientCacheLocationCompatible(
        {
          lat: 40.2308,
          lon: 29.0133,
          provinceCode: "TR-16",
          elevation: 100,
          id: "bursa-tr",
          name: "Bursa"
        },
        {
          lat: 40.2308,
          lon: 29.0133,
          provinceCode: "TR-16",
          elevation: 100,
          id: "tr-16-bursa-merkez",
          name: "Bursa Merkez"
        }
      )
    ).toBe(true);

    // Gerçek L1/L2 client cache okuma/yazma izolasyon testi (Beyoğlu yaz -> Fatih oku = null!)
    const beyogluWeatherStub = {
      location: {
        id: "coord_beyoglu",
        name: "Beyoğlu",
        provinceCode: "TR-34",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0311,
        lon: 28.9744,
        elevation: 52,
        timezone: "Europe/Istanbul"
      },
      generatedAt: new Date(fixedDaytimeUtcMs).toISOString(),
      current: { tempC: 14.2 } as unknown as WeatherBundle["current"],
      minutely15: [],
      hourly: [],
      daily: []
    } as unknown as WeatherBundle;

    writeCachedWeatherBundle(beyogluWeatherStub, fixedDaytimeUtcMs);
    const fatihRead = readCachedWeatherBundleSync(
      {
        id: "coord_fatih",
        name: "Fatih",
        provinceCode: "TR-34",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0186,
        lon: 28.9603,
        elevation: 38,
        timezone: "Europe/Istanbul"
      },
      fixedDaytimeUtcMs
    );
    expect(fatihRead).toBeNull();

    const adanaModelsStub: MultiModelBundle = {
      fetchedAt: new Date(fixedDaytimeUtcMs).toISOString(),
      lat: 36.9838,
      lon: 35.298,
      elevation: 23,
      provinceCode: "TR-01",
      name: "Adana",
      temp2m: [],
      temp850: [],
      precip: [],
      wind10m: [],
      summary: {
        precip72h: {} as MultiModelBundle["summary"]["precip72h"],
        precip168h: {} as MultiModelBundle["summary"]["precip168h"],
        precip360h: {} as MultiModelBundle["summary"]["precip360h"],
        maxSpreadTemp2m: 1.0,
        min850hPa: {} as MultiModelBundle["summary"]["min850hPa"]
      }
    };
    writeCachedModelsBundle(adanaModelsStub, fixedDaytimeUtcMs);
    const seyhanModelsRead = readCachedModelsBundleSync(
      36.9962,
      35.3142,
      fixedDaytimeUtcMs,
      {
        provinceCode: "TR-01",
        elevation: 24,
        district: "Seyhan",
        name: "Seyhan"
      }
    );
    expect(seyhanModelsRead).toBeNull();

    // [SK4-11] F5 sonrası sentetik lat_lon kimliğinde URL'de elev varken bile <= 0.5 km ve |Δelev| <= 25 m tekil katalog ID'sini geri yükle (elevation'ı bozmadan!)
    const f5SeyhanReload = enrichGeoLocationWithTrCatalog({
      id: "36.9962_35.3142",
      name: "Seyhan",
      district: "Seyhan",
      country: "Türkiye",
      countryCode: "TR",
      lat: 36.9962,
      lon: 35.3142,
      elevation: 28, // katalogda 24 m (|Δelev| = 4 m <= 25 m); açık 28 m korunmalı, id ise tr-01-seyhan olmalı!
      timezone: "Europe/Istanbul"
    });
    expect(f5SeyhanReload.id).toBe("tr-01-seyhan");
    expect(f5SeyhanReload.elevation).toBe(28);
    expect(f5SeyhanReload.district).toBe("Seyhan");
  });

  it("[SK4-05] ?city= ilk yüklemesinde Kadıköy aktifken ?city=İstanbul ve Osmangazi aktifken ?city=Bursa false döndürerek il merkezine geçişi tetikler", () => {
    const activeKadikoy: GeoLocation = {
      id: "tr-34-kadikoy",
      name: "Kadıköy",
      district: "Kadıköy",
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9901,
      lon: 29.0292,
      elevation: 26,
      timezone: "Europe/Istanbul"
    };

    const activeOsmangazi: GeoLocation = {
      id: "bursa-osmangazi-tr",
      name: "Osmangazi",
      district: "Osmangazi",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.195,
      lon: 29.06,
      elevation: 155,
      timezone: "Europe/Istanbul"
    };

    const activeIstanbulCenter: GeoLocation = {
      id: "tr-34-istanbul-merkez",
      name: "İstanbul",
      admin1: "İstanbul · Merkez (WMO 17060)",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9819,
      lon: 28.8208,
      elevation: 33,
      timezone: "Europe/Istanbul"
    };

    expect(doesActiveLocationMatchCityOnlyQuery(activeKadikoy, "İstanbul")).toBe(false);
    expect(doesActiveLocationMatchCityOnlyQuery(activeKadikoy, "istanbul")).toBe(false);
    expect(doesActiveLocationMatchCityOnlyQuery(activeOsmangazi, "Bursa")).toBe(false);
    expect(doesActiveLocationMatchCityOnlyQuery(activeKadikoy, "Kadıköy")).toBe(true);
    expect(doesActiveLocationMatchCityOnlyQuery(activeIstanbulCenter, "İstanbul")).toBe(true);
  });

  it("[SK4-06, SK4-07, SK4-08] Bursa iç/dağ ilçelerinde (Uludağ/İnegöl/Keles) Marmara SST ve 17472s EMOS sızıntısı yoktur; rejim etiketleri ve extended-horizon kimlik iletimi tam uyumludur", async () => {
    // 1) formatBursaDistrictRegimeLabelTr iç/dağ vs kıyı ilçeleri
    const inegolProf = resolveBursaDistrictProfile("İnegöl");
    const kelesProf = resolveBursaDistrictProfile("Keles");
    const mudanyaProf = resolveBursaDistrictProfile("Mudanya");

    expect(inegolProf.waterBodies).toEqual([]);
    expect(formatBursaDistrictRegimeLabelTr(inegolProf, "MARMARA_SEA_BREEZE")).toBe(
      "Yerel Vadi Sirkülasyonu"
    );
    expect(formatBursaDistrictRegimeLabelTr(inegolProf, "POYRAZ_KARAYEL_ADV")).toBe(
      "Kuzeyli Kıta Akışı"
    );
    expect(formatBursaDistrictRegimeLabelTr(kelesProf, "MARMARA_SEA_BREEZE")).toBe(
      "Yüksek Dağ / Sırt Akışı"
    );
    expect(formatBursaDistrictRegimeLabelTr(kelesProf, "POYRAZ_KARAYEL_ADV")).toBe(
      "Yüksek Dağ / Sırt Akışı"
    );
    expect(formatBursaDistrictRegimeLabelTr(mudanyaProf, "MARMARA_SEA_BREEZE")).toBe(
      "Marmara Deniz Meltemi"
    );
    expect(formatBursaDistrictRegimeLabelTr(mudanyaProf, "POYRAZ_KARAYEL_ADV")).toBe(
      "Poyraz / Karayel Marmara Akışı"
    );

    // 2) Uludağ / İnegöl tam fetchWeatherBundle: attributions, hybrid.engineVersion, provinceSummary ve extended-horizon casusları
    const spySubseasonalRaw = vi.spyOn(extendedHorizon, "fetchRawSubseasonalEnsemble");
    const spyCalibExtHour = vi.spyOn(extendedHorizon, "calibrateExtendedSynopticHour");
    const spyBuildSubseasonal = vi.spyOn(extendedHorizon, "buildCalibratedSubseasonalOutlook");

    const urls: string[] = [];
    vi.stubGlobal("fetch", createPolishMockFetch(fixedDaytimeUtcMs, urls));

    const uludagLoc: GeoLocation = {
      id: "bursa-uludag-tr",
      name: "Uludağ",
      district: "Uludağ",
      admin1: "Bursa · Zirve / Kayak (MGM 17676)",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1877,
      timezone: "Europe/Istanbul"
    };

    const uludagBundle = await fetchWeatherBundle(uludagLoc);

    // Uludağ (1850 m): 17472s Merkez EMOS sızıntısı kesinlikle yasak;
    // Cryosphere v6.2 Karar 1A gereği Alpin Çift-Deniz DEK (`MARMARA_SEA`) aktiftir.
    const allAttrText = JSON.stringify(uludagBundle.hybrid.attributions);
    expect(allAttrText).not.toContain("17,472s");
    expect(allAttrText).not.toContain("17472s");
    expect(uludagBundle.hybrid.engineVersion).toContain("Sinoptik+Orografik");
    expect(uludagBundle.hybrid.engineVersion).not.toContain("17472s");
    expect(uludagBundle.provinceSummary?.activeWaterBodies[0]?.id).toBe("MARMARA_BURSA_COAST");
    expect(uludagBundle.provinceSummary?.calibrationTier).toBe("TIER_A_WMO");

    const inegolSummaryBundle = await fetchWeatherBundle({
      id: "bursa-inegol-tr",
      name: "İnegöl",
      district: "İnegöl",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.0781,
      lon: 29.5133,
      elevation: 295,
      timezone: "Europe/Istanbul"
    });
    expect(inegolSummaryBundle.provinceSummary?.activeWaterBodies).toEqual([]);
    expect(inegolSummaryBundle.provinceSummary?.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(JSON.stringify(inegolSummaryBundle.hybrid.attributions)).not.toContain("Marmara");
    expect(JSON.stringify(inegolSummaryBundle.hybrid.attributions)).not.toContain("17472s");

    // SK4-08: extended-horizon fonksiyonlarının üçüne de provinceCode, id, district ve name iletilmiş olmalıdır!
    expect(spySubseasonalRaw).toHaveBeenCalledWith(
      expect.objectContaining({
        lat: 40.1069,
        lon: 29.1292,
        elevationM: 1877,
        provinceCode: "TR-16",
        id: "bursa-uludag-tr",
        district: "Uludağ",
        name: "Uludağ"
      })
    );
    expect(spyCalibExtHour).toHaveBeenCalled();
    expect(spyCalibExtHour.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        provinceCode: "TR-16",
        id: "bursa-uludag-tr",
        district: "Uludağ",
        name: "Uludağ"
      })
    );
    expect(spyBuildSubseasonal).toHaveBeenCalled();
    expect(spyBuildSubseasonal.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        provinceCode: "TR-16",
        id: "bursa-uludag-tr",
        district: "Uludağ",
        name: "Uludağ"
      })
    );

    // Kanonik bursa-tr (40.2308, 29.0133, 100 m) ise TIER_0_BURSA, Marmara Denizi ve 17,472s EMOS kimliğini %100 korur!
    resetWeatherRuntimeCachesForTests();
    const canonicalBursaBundle = await fetchWeatherBundle({
      id: "bursa-tr",
      name: "Bursa",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100,
      timezone: "Europe/Istanbul"
    });
    expect(canonicalBursaBundle.hybrid.engineVersion).toBe("ATMOS-Core v5.0 (Bursa Zero-Drift · 17472s EMOS · 212-Üye)");
    expect(canonicalBursaBundle.provinceSummary?.calibrationTier).toBe("TIER_0_BURSA");
    expect(canonicalBursaBundle.provinceSummary?.activeWaterBodies.length).toBe(1);
    expect(canonicalBursaBundle.provinceSummary?.activeWaterBodies[0].labelTr).toContain("Marmara");
  });

  it("[SK4-10 & SK4-12] Hipso-bant çözümleyicisine districtName iletilir ve Kayseri merkez +9°C MGM maksimumu akşam saatinde Erciyes 2215 m (-2°C) maksimumunu ezmez", async () => {
    // 1) [SK4-10] resolveProvinceElevationBandSpecs çağrısına districtName iletimi
    const spyHypso = vi.spyOn(hypsoBands, "resolveProvinceElevationBandSpecs");
    const urls: string[] = [];
    vi.stubGlobal("fetch", createPolishMockFetch(fixedDaytimeUtcMs, urls));

    resetWeatherRuntimeCachesForTests();
    await fetchWeatherBundle({
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      district: "Melikgazi",
      admin1: "Kayseri · Zirve / Kayak",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5425,
      lon: 35.5275,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    });

    expect(spyHypso).toHaveBeenCalled();
    const withDistrictCall = spyHypso.mock.calls.find(
      ([opts]) => opts?.districtName === "Melikgazi"
    );
    expect(withDistrictCall).toBeDefined();

    // 2) [SK4-12] Akşam 21:00 TRT (matchedDayHours = 3 < 8):
    // Kayseri merkez (1054 m) MGM günlük en yüksek +9.4°C iken Erciyes 2215 m (-2°C) ezilmemelidir!
    const erciyesEvening = reconcileNationalDay0PrecipAndHours({
      targetLat: 38.5425,
      targetLon: 35.5275,
      targetElevationM: 2215,
      provinceCode: "TR-38",
      centerElevationM: 1054,
      localHour: 21,
      localMinute: 0,
      matchedDayHours: 3,
      sumTodayHourlyMm: 0,
      sumTodayHourlyP90Mm: 0,
      rawDailyPrecipSumMm: 0,
      rawDailyPopMaxPct: 10,
      hourlyMaxPopPct: 10,
      rawDailyWindMaxKmh: 30,
      hourlyMaxWindKmh: 28,
      rawDailyMinTempC: -7.5,
      rawDailyMaxTempC: -1.8,
      hourlyMinTempC: -5.2,
      hourlyMaxTempC: -2.6,
      currentTempC: -3.4,
      mgmTodayObservedMaxC: 9.4,
      mgmTodayObservedMinC: 1.2
    });
    expect(erciyesEvening.reconciledMaxTempC).toBeCloseTo(-1.8, 1);
    expect(erciyesEvening.reconciledMaxTempC!).toBeLessThan(0);

    // Kayseri merkezinde (1054 m, |Δz| = 0 <= 250 m) ise akşam saatinde MGM +9.4°C gerçek maksimumu korunmalıdır!
    const kayseriCenterEvening = reconcileNationalDay0PrecipAndHours({
      targetLat: 38.7205,
      targetLon: 35.4826,
      targetElevationM: 1054,
      provinceCode: "TR-38",
      centerElevationM: 1054,
      localHour: 21,
      localMinute: 0,
      matchedDayHours: 3,
      sumTodayHourlyMm: 0,
      sumTodayHourlyP90Mm: 0,
      rawDailyPrecipSumMm: 0,
      rawDailyPopMaxPct: 10,
      hourlyMaxPopPct: 10,
      rawDailyWindMaxKmh: 20,
      hourlyMaxWindKmh: 18,
      rawDailyMinTempC: 0.5,
      rawDailyMaxTempC: 8.2,
      hourlyMinTempC: 2.1,
      hourlyMaxTempC: 4.0,
      currentTempC: 3.5,
      mgmTodayObservedMaxC: 9.4,
      mgmTodayObservedMinC: 0.8
    });
    expect(kayseriCenterEvening.reconciledMaxTempC).toBeCloseTo(9.4, 1);
  });
});
