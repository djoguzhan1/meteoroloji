import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORE_MODEL_META } from "../../lib/model-registry";
import * as snowLightningEngine from "../../lib/snow-and-lightning-engine";
import {
  evictSnapshotMemoryForTests,
  resetSnapshotStoreForTests
} from "../../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  resetStateLedgerForTests
} from "../../lib/state-ledger";
import * as thermoCape from "../../lib/thermo-cape";
import {
  fetchMultiModelBundle,
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../../lib/weather";

interface OrchW23MockScenario {
  windDirDeg?: number;
  windSpeedKmh?: number;
  wind850SpeedKmh?: number;
  wind700SpeedKmh?: number;
  precipMmHr?: number;
  min15SlotPrecipMm?: number | readonly number[];
  popPct?: number;
  cloudCoverPct?: number;
  relHumidityPct?: number;
  baseSeaLevelTempC?: number;
  overrideSurfaceTempC?: number;
  overrideDewPointC?: number;
  overrideRawFreezingLevelM?: number;
  /** Normal cooling > 0 (e.g. +6.2 K/km) vs strong Eastern Anatolian inversion < 0 (e.g. -2.8 K/km -> +2.8 °C/km dT/dz) */
  columnCoolingCPerKm?: number;
  ensembleWarmBiasC?: number;
  coarseForecastElevationOverrideM?: number;
  liveStationSnowDepthCm?: number;
  liveStationTempOverrideC?: number;
}

function buildHourlyIsoSeries(startUtcMs: number, count: number, offsetHours: number): string[] {
  const out: string[] = [];
  for (let h = 0; h < count; h++) {
    const d = new Date(startUtcMs + (h + offsetHours) * 3600_000);
    out.push(d.toISOString().slice(0, 16));
  }
  return out;
}

function createOrchW23MockFetch(
  nowUtcMs: number,
  recordedUrls: string[],
  scenario: OrchW23MockScenario = {}
) {
  const baseFloorUtcMs = Math.floor(nowUtcMs / 3600_000) * 3600_000;
  const nowIso = new Date(nowUtcMs).toISOString();
  const utcOffsetSec = 10800; // Europe/Istanbul (+03:00)

  const windDir = scenario.windDirDeg ?? 25;
  const windSpd = scenario.windSpeedKmh ?? 16;
  const wind850Spd = scenario.wind850SpeedKmh ?? 28;
  const wind700Spd = scenario.wind700SpeedKmh ?? 34;
  const precipMm = scenario.precipMmHr ?? 0.0;
  const popPct = scenario.popPct ?? (precipMm >= 0.2 ? 88 : 8);
  const cloudPct = scenario.cloudCoverPct ?? (precipMm >= 0.2 ? 92 : 25);
  const rhPct = scenario.relHumidityPct ?? (precipMm >= 0.2 ? 88 : 65);
  const seaLevelBaseT = scenario.baseSeaLevelTempC ?? 12.0;
  const coolingCPerKm = scenario.columnCoolingCPerKm ?? 6.2;
  const ensWarmBiasC = scenario.ensembleWarmBiasC ?? 0;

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
          current: { sea_surface_temperature: 12.8 },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => 12.8)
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
      const idsParam = (parsed.searchParams.get("ids") ?? "").toUpperCase();
      const reqSet = new Set(
        idsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
      const sfcRefErzurum = scenario.liveStationTempOverrideC ?? scenario.overrideSurfaceTempC ?? -5.2;
      const metars = [
        {
          icaoId: "LTBR",
          name: "Bursa Yenisehir",
          lat: 40.255,
          lon: 29.563,
          elev: 233,
          obsTime: Math.floor(nowUtcMs / 1000),
          reportTime: nowIso,
          temp: scenario.liveStationTempOverrideC ?? 5.4,
          dewp: scenario.overrideDewPointC ?? 2.1,
          wdir: windDir,
          wspd: Math.max(2, Math.round(windSpd / 1.852)),
          altim: 1017.5,
          rawOb: "LTBR 291000Z 02008KT 9999 SCT030 05/02 Q1018"
        },
        {
          icaoId: "LTCE",
          name: "Erzurum Airport",
          lat: 39.953,
          lon: 41.19,
          elev: 1758,
          obsTime: Math.floor(nowUtcMs / 1000),
          reportTime: nowIso,
          temp: sfcRefErzurum,
          dewp: sfcRefErzurum - 2.2,
          wdir: windDir,
          wspd: Math.max(2, Math.round(windSpd / 1.852)),
          altim: 1024.0,
          rawOb: "LTCE 291000Z 05006KT 9999 BKN025 M05/M07 Q1024"
        },
        {
          icaoId: "LTCF",
          name: "Kars Harakani",
          lat: 40.562,
          lon: 43.115,
          elev: 1795,
          obsTime: Math.floor(nowUtcMs / 1000),
          reportTime: nowIso,
          temp: scenario.liveStationTempOverrideC ?? scenario.overrideSurfaceTempC ?? -8.4,
          dewp: (scenario.liveStationTempOverrideC ?? scenario.overrideSurfaceTempC ?? -8.4) - 1.8,
          wdir: windDir,
          wspd: 4,
          altim: 1028.0,
          rawOb: "LTCF 291000Z 04004KT 9999 SCT025 M08/M10 Q1028"
        }
      ];
      return new Response(
        JSON.stringify(metars.filter((m) => reqSet.has(m.icaoId))),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;
      if (pName.endsWith("/sondurumlar/kar")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 17676,
              istAd: "Uludağ Zirve",
              il: "Bursa",
              ilce: "Osmangazi",
              enlem: 40.1069,
              boylam: 29.1292,
              karYukseklik: scenario.liveStationSnowDepthCm ?? 32,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilRaw = (parsed.searchParams.get("il") ?? "").toLocaleLowerCase("tr-TR");
        if (ilRaw.includes("erzurum")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 92501,
                ilPlaka: 25,
                il: "Erzurum",
                ilce: "Yakutiye",
                enlem: 39.9058,
                boylam: 41.2544,
                yukseklik: 1890,
                sondurumIstNo: 17095,
                saatlikTahminIstNo: 17095,
                gunlukTahminIstNo: 92501
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("kars")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 93601,
                ilPlaka: 36,
                il: "Kars",
                ilce: "Merkez",
                enlem: 40.6042,
                boylam: 43.1073,
                yukseklik: 1775,
                sondurumIstNo: 17097,
                saatlikTahminIstNo: 17097,
                gunlukTahminIstNo: 93601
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
        if (keyNum === 17095 || keyNum === 92501) {
          const tVal = scenario.liveStationTempOverrideC ?? scenario.overrideSurfaceTempC ?? -5.0;
          return new Response(
            JSON.stringify([
              {
                istNo: 17095,
                sicaklik: tVal,
                nem: rhPct,
                aktuelBasinc: 810,
                denizeIndirgenmisBasinc: 1023.5,
                ruzgarHiz: windSpd,
                ruzgarYon: windDir,
                karYukseklik: scenario.liveStationSnowDepthCm ?? 15,
                yagis1Saat: precipMm,
                yagis00Now: precipMm > 0 ? Number((precipMm * 2).toFixed(1)) : 0,
                hadiseKodu: precipMm > 0 ? "K" : "PB",
                veriZamani: nowIso
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (keyNum === 17097 || keyNum === 93601) {
          const tVal = scenario.liveStationTempOverrideC ?? scenario.overrideSurfaceTempC ?? -8.2;
          return new Response(
            JSON.stringify([
              {
                istNo: 17097,
                sicaklik: tVal,
                nem: rhPct,
                aktuelBasinc: 820,
                denizeIndirgenmisBasinc: 1027.0,
                ruzgarHiz: windSpd,
                ruzgarYon: windDir,
                karYukseklik: 20,
                yagis1Saat: precipMm,
                yagis00Now: precipMm > 0 ? Number((precipMm * 2).toFixed(1)) : 0,
                hadiseKodu: precipMm > 0 ? "K" : "PB",
                veriZamani: nowIso
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (keyNum === 17676) {
          const tVal = scenario.liveStationTempOverrideC ?? scenario.overrideSurfaceTempC ?? -4.8;
          return new Response(
            JSON.stringify([
              {
                istNo: 17676,
                sicaklik: tVal,
                nem: rhPct,
                aktuelBasinc: 812,
                denizeIndirgenmisBasinc: 1018.0,
                ruzgarHiz: windSpd,
                ruzgarYon: windDir,
                karYukseklik: scenario.liveStationSnowDepthCm ?? 32,
                yagis1Saat: precipMm,
                yagis00Now: precipMm > 0 ? Number((precipMm * 2).toFixed(1)) : 0,
                hadiseKodu: precipMm > 0 ? "K" : "PB",
                veriZamani: nowIso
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

      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 20,
            pm2_5: 6.2,
            pm10: 12.0,
            ozone: 42,
            nitrogen_dioxide: 8.0,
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
        daily[`temperature_2m_max_member0${m}`] = dates.map(() => 8 + m * 0.2);
        daily[`temperature_2m_min_member0${m}`] = dates.map(() => -1 + m * 0.2);
        daily[`precipitation_sum_member0${m}`] = dates.map(() => precipMm * 4);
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

    const hasElevParam = parsed.searchParams.has("elevation");
    const elevParam = hasElevParam ? Number(parsed.searchParams.get("elevation")) : 1054;
    const responseElevation = scenario.coarseForecastElevationOverrideM ?? elevParam;

    const baseAtElevC =
      scenario.overrideSurfaceTempC !== undefined
        ? scenario.overrideSurfaceTempC
        : Number((seaLevelBaseT - (elevParam / 1000) * 6.0).toFixed(2));
    const dewAtElevC =
      scenario.overrideDewPointC !== undefined
        ? scenario.overrideDewPointC
        : Number((baseAtElevC - Math.max(1.2, (100 - rhPct) * 0.18)).toFixed(2));

    const computeTempAtAltitudeM = (altM: number): number => {
      const dzKm = (altM - elevParam) / 1000;
      if (coolingCPerKm < 0 && altM <= elevParam + 1200) {
        // Strong lower-tropospheric cold-pool inversion (warming with height: -coolingCPerKm > 0)
        return Number((baseAtElevC - coolingCPerKm * dzKm).toFixed(2));
      }
      if (coolingCPerKm < 0) {
        const invTopTemp = baseAtElevC - coolingCPerKm * 1.2;
        return Number((invTopTemp - 6.0 * ((altM - (elevParam + 1200)) / 1000)).toFixed(2));
      }
      return Number((baseAtElevC - coolingCPerKm * dzKm).toFixed(2));
    };

    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const eTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 0);
      const hourly: Record<string, unknown> = { time: eTimes };
      for (let m = 1; m <= 16; m++) {
        const tag = String(m).padStart(2, "0");
        hourly[`temperature_2m_ecmwf_ifs025_member${tag}`] = eTimes.map(() =>
          Number((baseAtElevC + ensWarmBiasC + (m - 8.5) * 0.12).toFixed(2))
        );
        hourly[`precipitation_ecmwf_ifs025_member${tag}`] = eTimes.map(() => precipMm);
        hourly[`wind_gusts_10m_ecmwf_ifs025_member${tag}`] = eTimes.map(() => windSpd + 12);
        hourly[`cape_ecmwf_ifs025_member${tag}`] = eTimes.map(() =>
          precipMm >= 1.0 ? 180 : 20
        );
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
      const isAutoTz = parsed.searchParams.get("timezone") === "auto";
      const uTimes = buildHourlyIsoSeries(startMs, totalH, isAutoTz ? 3 : 0);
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
      const t850Val = computeTempAtAltitudeM(1460);
      const t700Val = computeTempAtAltitudeM(3010);

      for (const mKey of apiModels) {
        hourly[`temperature_2m_${mKey}`] = uTimes.map(() => baseAtElevC);
        hourly[`dew_point_2m_${mKey}`] = uTimes.map(() => dewAtElevC);
        hourly[`precipitation_${mKey}`] = uTimes.map(() => precipMm);
        hourly[`snowfall_${mKey}`] = uTimes.map(() =>
          precipMm > 0 && baseAtElevC <= 1.0 ? Number((precipMm * 0.9).toFixed(2)) : 0
        );
        hourly[`weather_code_${mKey}`] = uTimes.map(() =>
          precipMm >= 0.4 ? (baseAtElevC <= 0.8 ? 73 : 61) : precipMm > 0 ? 51 : 1
        );
        hourly[`wind_speed_10m_${mKey}`] = uTimes.map(() => windSpd);
        hourly[`wind_gusts_10m_${mKey}`] = uTimes.map(() => windSpd + 12);
        hourly[`wind_direction_10m_${mKey}`] = uTimes.map(() => windDir);
        hourly[`pressure_msl_${mKey}`] = uTimes.map(() => 1016.0);
        hourly[`cloud_cover_${mKey}`] = uTimes.map(() => cloudPct);
        hourly[`shortwave_radiation_${mKey}`] = uTimes.map((_, h) =>
          h % 24 >= 9 && h % 24 <= 16 ? 280 : 0
        );
        hourly[`temperature_850hPa_${mKey}`] = uTimes.map(() => t850Val);
        hourly[`temperature_700hPa_${mKey}`] = uTimes.map(() => t700Val);
        hourly[`wind_speed_700hPa_${mKey}`] = uTimes.map(() => wind700Spd);
        hourly[`wind_direction_700hPa_${mKey}`] = uTimes.map(() => windDir);
        hourly[`cape_${mKey}`] = uTimes.map(() => (precipMm >= 1.0 ? 180 : 20));
        hourly[`lifted_index_${mKey}`] = uTimes.map(() => (precipMm >= 1.0 ? -0.5 : 2.5));
      }

      return new Response(
        JSON.stringify({
          elevation: responseElevation,
          timezone: isAutoTz ? "Europe/Istanbul" : "GMT",
          utc_offset_seconds: isAutoTz ? utcOffsetSec : 0,
          current: {
            time: uTimes[pastDays * 24],
            temperature_2m: baseAtElevC
          },
          hourly
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const localTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 3);
    const curLocalIso = new Date(nowUtcMs + utcOffsetSec * 1000).toISOString().slice(0, 16);
    const dailyDates = Array.from({ length: 16 }, (_, d) =>
      new Date(baseFloorUtcMs + utcOffsetSec * 1000 + d * 86400_000)
        .toISOString()
        .slice(0, 10)
    );
    const quarterStartMs = Math.floor(nowUtcMs / 900_000) * 900_000;
    const min15Times = Array.from({ length: 24 }, (_, q) =>
      new Date(quarterStartMs + utcOffsetSec * 1000 + q * 900_000)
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

    const rawFrzM =
      scenario.overrideRawFreezingLevelM ??
      Math.max(0, Math.round(elevParam + Math.max(0, baseAtElevC) / 0.006));

    const hourlyPayload: Record<string, unknown> = {
      time: localTimes,
      temperature_2m: localTimes.map(() => baseAtElevC),
      apparent_temperature: localTimes.map(() => Number((baseAtElevC - 1.2).toFixed(2))),
      relative_humidity_2m: localTimes.map(() => rhPct),
      dew_point_2m: localTimes.map(() => dewAtElevC),
      pressure_msl: localTimes.map(() => 1016.0),
      cloud_cover: localTimes.map(() => cloudPct),
      shortwave_radiation: localTimes.map((_, h) => (h % 24 >= 9 && h % 24 <= 16 ? 280 : 0)),
      visibility: localTimes.map(() => (precipMm >= 1.5 ? 6000 : 18000)),
      uv_index: localTimes.map((_, h) => (h % 24 >= 10 && h % 24 <= 15 ? 3 : 0)),
      wind_speed_10m: localTimes.map(() => windSpd),
      wind_gusts_10m: localTimes.map(() => windSpd + 12),
      wind_direction_10m: localTimes.map(() => windDir),
      precipitation: localTimes.map(() => precipMm),
      precipitation_probability: localTimes.map(() => popPct),
      rain: localTimes.map(() => (baseAtElevC > 1.0 ? precipMm : 0)),
      snowfall: localTimes.map(() =>
        precipMm > 0 && baseAtElevC <= 1.0 ? Number((precipMm * 0.9).toFixed(2)) : 0
      ),
      weather_code: localTimes.map(() =>
        precipMm >= 0.4 ? (baseAtElevC <= 0.8 ? 73 : 61) : precipMm > 0 ? 51 : 1
      ),
      cape: localTimes.map(() => (precipMm >= 1.0 ? 180 : 20)),
      lifted_index: localTimes.map(() => (precipMm >= 1.0 ? -0.5 : 2.5)),
      convective_inhibition: localTimes.map(() => -10),
      freezing_level_height: localTimes.map(() => rawFrzM)
    };

    for (const hpa of pLevels11) {
      const alt = stdGph11[hpa];
      const tIso = computeTempAtAltitudeM(alt);
      const wsIso = hpa === 850 ? wind850Spd : hpa <= 700 ? wind700Spd : windSpd + 6;
      const rhIso =
        hpa === 925 && scenario.overrideDewPointC !== undefined && baseAtElevC - dewAtElevC >= 12
          ? 38
          : rhPct;
      hourlyPayload[`temperature_${hpa}hPa`] = localTimes.map(() => tIso);
      hourlyPayload[`relative_humidity_${hpa}hPa`] = localTimes.map(() => rhIso);
      hourlyPayload[`wind_speed_${hpa}hPa`] = localTimes.map(() => wsIso);
      hourlyPayload[`wind_direction_${hpa}hPa`] = localTimes.map(() => windDir);
      hourlyPayload[`geopotential_height_${hpa}hPa`] = localTimes.map(() => alt);
    }

    const defaultSlotMm = Number((precipMm / 4).toFixed(2));
    const min15PrecipArr = min15Times.map((_, q) => {
      if (Array.isArray(scenario.min15SlotPrecipMm)) {
        return scenario.min15SlotPrecipMm[q] ?? defaultSlotMm;
      }
      if (typeof scenario.min15SlotPrecipMm === "number") {
        return scenario.min15SlotPrecipMm;
      }
      return defaultSlotMm;
    });

    return new Response(
      JSON.stringify({
        elevation: responseElevation,
        timezone: "Europe/Istanbul",
        utc_offset_seconds: utcOffsetSec,
        current: {
          time: curLocalIso,
          temperature_2m: baseAtElevC,
          apparent_temperature: Number((baseAtElevC - 1.2).toFixed(2)),
          relative_humidity_2m: rhPct,
          dew_point_2m: dewAtElevC,
          pressure_msl: 1016.0,
          cloud_cover: cloudPct,
          wind_speed_10m: windSpd,
          wind_gusts_10m: windSpd + 12,
          wind_direction_10m: windDir,
          precipitation: precipMm,
          rain: baseAtElevC > 1.0 ? precipMm : 0,
          snowfall: precipMm > 0 && baseAtElevC <= 1.0 ? Number((precipMm * 0.9).toFixed(2)) : 0,
          weather_code: precipMm >= 0.4 ? (baseAtElevC <= 0.8 ? 73 : 61) : 1,
          is_day: 1
        },
        minutely_15: {
          time: min15Times,
          temperature_2m: min15Times.map(() => baseAtElevC),
          precipitation: min15PrecipArr,
          rain: min15PrecipArr.map((p) => (baseAtElevC > 1.0 ? p : 0)),
          snowfall: min15PrecipArr.map((p) =>
            p > 0 && baseAtElevC <= 1.0 ? Number((p * 0.9).toFixed(2)) : 0
          ),
          weather_code: min15PrecipArr.map((p) =>
            p >= 0.05 ? (baseAtElevC <= 0.8 ? 73 : 61) : 1
          ),
          wind_gusts_10m: min15Times.map(() => windSpd + 12),
          lightning_potential: min15Times.map(() => 0),
          cape: min15Times.map(() => 20)
        },
        hourly: hourlyPayload,
        daily: {
          time: dailyDates,
          weather_code: dailyDates.map(() =>
            precipMm >= 0.4 ? (baseAtElevC <= 0.8 ? 73 : 61) : 1
          ),
          temperature_2m_max: dailyDates.map(() => Number((baseAtElevC + 2.5).toFixed(1))),
          temperature_2m_min: dailyDates.map(() => Number((baseAtElevC - 2.5).toFixed(1))),
          precipitation_sum: dailyDates.map(() => Number((precipMm * 12).toFixed(1))),
          precipitation_probability_max: dailyDates.map(() => popPct),
          wind_speed_10m_max: dailyDates.map(() => windSpd + 8),
          uv_index_max: dailyDates.map(() => 3),
          sunrise: dailyDates.map((d) => `${d}T07:52`),
          sunset: dailyDates.map((d) => `${d}T17:36`)
        }
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

describe("ORCH-W23 — İrtifa-Duyarlı Sondaj, Ters-İşaret Kar Lapse Köprüsü, Kanonik freezingLevelM, 4-Bant Hipso-Kesit, minutely15 Kütle Korunumu & Katalog Rakım Paritesi", () => {
  let tmpVaultDir: string;
  const fixedUtcMs = Date.parse("2026-11-29T08:00:00.000Z"); // 11:00 TRT

  beforeEach(() => {
    tmpVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-orch-w23-"));
    process.env.ATMOS_DATA_DIR = tmpVaultDir;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(fixedUtcMs));
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    delete process.env.ATMOS_DATA_DIR;
    fs.rmSync(tmpVaultDir, { recursive: true, force: true });
  });

  it("1. Ters-işaret lapseRateCPerKm köprüsü: normal atmosferde (+6.2 K/km) ve Doğu Anadolu enversiyonunda (-2.8 <= 1.5 K/km) kırpılmadan iletilir; 0 <= snowLineElevationM <= freezingLevelM korunur (Kayseri 1054 m vs Erciyes 2215 m, Kars 1775 m, Erzurum 1890 m)", async () => {
    const snowSpy = vi.spyOn(snowLightningEngine, "simulateCoupledSnowTimeline");

    // 1A. Normal soğuma atmosferi (-6.2 °C/km gradyan -> snow engine +6.2 K/km pozitif)
    const normalUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, normalUrls, {
        baseSeaLevelTempC: 11.5,
        columnCoolingCPerKm: 6.2,
        precipMmHr: 1.8,
        relHumidityPct: 88
      })
    );

    const kayseriCenter = await fetchWeatherBundle({
      id: "tr-38-kayseri",
      name: "Kayseri",
      country: "Türkiye",
      lat: 38.7205,
      lon: 35.4826,
      elevation: 1054
    });
    const kayseriSnowCall = snowSpy.mock.calls[snowSpy.mock.calls.length - 1]?.[0];
    expect(kayseriSnowCall).toBeDefined();
    expect(kayseriSnowCall!.hours[0].lapseRateCPerKm).toBeGreaterThan(4.5);

    const erciyesSki = await fetchWeatherBundle({
      id: "tr-38-erciyes-kayak",
      name: "Erciyes",
      country: "Türkiye",
      lat: 38.5428,
      lon: 35.5244,
      elevation: 2215
    });
    expect(erciyesSki.hourly[0].temperature).toBeLessThan(kayseriCenter.hourly[0].temperature - 4);
    expect(erciyesSki.hourly[0].precipPhase).toBe("snow");
    expect(erciyesSki.hourly[0].airSnowCm).toBeGreaterThan(0);

    for (const h of [...kayseriCenter.hourly, ...erciyesSki.hourly]) {
      expect(h.snowLineElevationM).not.toBeNull();
      expect(h.freezingLevelM).not.toBeNull();
      expect(h.snowLineElevationM!).toBeGreaterThanOrEqual(0);
      expect(h.snowLineElevationM!).toBeLessThanOrEqual(h.freezingLevelM!);
    }

    // 1B. Güçlü Doğu Anadolu soğuk havuz enversiyonu (+2.8 °C/km ısınma -> snow engine -2.8 <= 1.5 K/km, asla pozitif tabana kırpılmaz!)
    const invUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, invUrls, {
        overrideSurfaceTempC: -8.5,
        liveStationTempOverrideC: -8.5,
        columnCoolingCPerKm: -2.8, // dT/dz = +2.8 °C/km inversion -> snowEngineLapseCPerKm ~ -2.8 <= 1.5
        precipMmHr: 1.2,
        relHumidityPct: 86,
        windSpeedKmh: 6
      })
    );

    const karsBundle = await fetchWeatherBundle({
      id: "tr-36-kars",
      name: "Kars",
      country: "Türkiye",
      lat: 40.6042,
      lon: 43.1073,
      elevation: 1775
    });
    const karsSnowCall = snowSpy.mock.calls[snowSpy.mock.calls.length - 1]?.[0];
    expect(karsSnowCall).toBeDefined();
    expect(karsSnowCall!.hours[0].lapseRateCPerKm).toBeLessThanOrEqual(1.5);
    expect(karsSnowCall!.hours[0].lapseRateCPerKm).toBeLessThan(0);

    const erzurumBundle = await fetchWeatherBundle({
      id: "tr-25-erzurum",
      name: "Erzurum",
      country: "Türkiye",
      lat: 39.9058,
      lon: 41.2544,
      elevation: 1890
    });
    const erzurumSnowCall = snowSpy.mock.calls[snowSpy.mock.calls.length - 1]?.[0];
    expect(erzurumSnowCall!.hours[0].lapseRateCPerKm).toBeLessThanOrEqual(1.5);

    for (const h of [...karsBundle.hourly, ...erzurumBundle.hourly]) {
      expect(h.snowLineElevationM).not.toBeNull();
      expect(h.freezingLevelM).not.toBeNull();
      expect(h.snowLineElevationM!).toBeGreaterThanOrEqual(0);
      expect(h.snowLineElevationM!).toBeLessThanOrEqual(h.freezingLevelM!);
    }
  });

  it("2. Yüksek rakımda (Erzurum 1890 m, Uludağ 1850 m) analyzeConvectiveProfile elevationM ile çağrılır, NaN/Infinity üretmez ve yüzey -5 °C iken 2250 m freezingLevelM hayaleti elenir; kanonik bursa-tr sıfır-sapma kilidi korunur", async () => {
    const capeSpy = vi.spyOn(thermoCape, "analyzeConvectiveProfile");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, urls, {
        overrideSurfaceTempC: -5.0,
        liveStationTempOverrideC: -5.0,
        overrideRawFreezingLevelM: 2250, // Ham NWP hayaleti!
        columnCoolingCPerKm: 6.0,
        precipMmHr: 1.4,
        relHumidityPct: 90
      })
    );

    // Kanonik Bursa Merkez (100 m) -> elevationM eklenmez!
    await fetchWeatherBundle({
      id: "bursa-tr",
      name: "Bursa",
      country: "Türkiye",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100
    });
    expect(capeSpy.mock.calls.length).toBeGreaterThan(0);
    expect(capeSpy.mock.calls[0][0].elevationM).toBeUndefined();

    capeSpy.mockClear();

    // Erzurum 1890 m -> analyzeConvectiveProfile elevationM: 1890 alır, freezingLevelM === 1890 (2250 m hayaleti yok!)
    const erzurum = await fetchWeatherBundle({
      id: "tr-25-erzurum",
      name: "Erzurum",
      country: "Türkiye",
      lat: 39.9058,
      lon: 41.2544,
      elevation: 1890
    });
    expect(capeSpy.mock.calls.length).toBeGreaterThan(0);
    expect(capeSpy.mock.calls[0][0].elevationM).toBe(1890);
    expect(typeof capeSpy.mock.calls[0][0].surfaceWindSpeedKmh).toBe("number");
    expect(typeof capeSpy.mock.calls[0][0].surfaceWindDirection).toBe("number");

    for (const res of capeSpy.mock.results) {
      if (res.type === "return" && res.value) {
        expect(Number.isFinite(res.value.cape)).toBe(true);
        expect(Number.isFinite(res.value.mucape)).toBe(true);
        expect(Number.isFinite(res.value.srh03)).toBe(true);
      }
    }
    expect(erzurum.hourly[0].temperature).toBeLessThanOrEqual(0);
    expect(erzurum.hourly[0].freezingLevelM).toBe(1890);
    expect(erzurum.hourly[0].snowLineElevationM!).toBeLessThanOrEqual(1890);

    capeSpy.mockClear();

    // Uludağ 1850 m -> analyzeConvectiveProfile elevationM: 1850 alır, freezingLevelM === 1850
    const uludag = await fetchWeatherBundle({
      id: "bursa-uludag-tr",
      name: "Uludağ",
      district: "Uludağ",
      country: "Türkiye",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1850
    });
    expect(capeSpy.mock.calls.length).toBeGreaterThan(0);
    expect(capeSpy.mock.calls[0][0].elevationM).toBe(1850);
    expect(uludag.hourly[0].temperature).toBeLessThanOrEqual(0);
    expect(uludag.hourly[0].freezingLevelM).toBe(1850);
    expect(uludag.hourly[0].snowLineElevationM!).toBeLessThanOrEqual(1850);

    capeSpy.mockClear();

    // Ovit Geçidi 2640 m (TR-53 Rize) -> analyzeConvectiveProfile elevationM: 2640 alır, yeraltı izobarları elenir
    const ovit = await fetchWeatherBundle({
      id: "tr-53-ovit-gecidi",
      name: "Ovit Geçidi",
      country: "Türkiye",
      lat: 40.6256,
      lon: 40.7819,
      elevation: 2640
    });
    expect(capeSpy.mock.calls.length).toBeGreaterThan(0);
    expect(capeSpy.mock.calls[0][0].elevationM).toBe(2640);
    expect(ovit.sounding.every((lv) => lv.altitudeM >= 2620)).toBe(true);
    expect(ovit.hourly[0].freezingLevelM).toBe(2640);
    expect(ovit.hourly[0].snowLineElevationM!).toBeLessThanOrEqual(2640);
  });

  it("3. İç/dağ ilçelerinde (Elmalı 1095 m ve İnegöl 295 m) 4-bant hipso-kesitte sahte plaj/kıyı etiketi görünmez; kanonik bursa-tr (100 m) [15, 100, 550, 1850] kesitini %100 korur", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, urls, {
        baseSeaLevelTempC: 9.0,
        precipMmHr: 1.5,
        relHumidityPct: 86
      })
    );

    const elmali = await fetchWeatherBundle({
      id: "tr-07-elmali",
      name: "Elmalı",
      district: "Elmalı",
      country: "Türkiye",
      lat: 36.7372,
      lon: 29.9121,
      elevation: 1095
    });
    const elmaliBands = elmali.hourly[0].elevationSnowBands ?? [];
    expect(elmaliBands).toHaveLength(4);
    for (const b of elmaliBands) {
      expect(b.labelTr).not.toMatch(/Konyaaltı|Lara/i);
    }
    const elmaliRef = elmaliBands.find((b) => b.isReferenceBand);
    expect(elmaliRef).toBeDefined();
    expect(elmaliRef!.elevationM).toBe(1095);
    expect(elmaliRef!.labelTr).toContain("Elmalı");

    const inegol = await fetchWeatherBundle({
      id: "tr-16-inegol",
      name: "İnegöl",
      district: "İnegöl",
      country: "Türkiye",
      lat: 40.0781,
      lon: 29.5133,
      elevation: 295
    });
    const inegolBands = inegol.hourly[0].elevationSnowBands ?? [];
    expect(inegolBands).toHaveLength(4);
    for (const b of inegolBands) {
      expect(b.labelTr).not.toMatch(/Mudanya|Kıyı|Sahil/i);
    }
    expect(inegolBands.map((b) => b.elevationM)).toEqual([200, 295, 780, 1850]);

    const bursaCenter = await fetchWeatherBundle({
      id: "bursa-tr",
      name: "Bursa",
      country: "Türkiye",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100
    });
    const bursaBands = bursaCenter.hourly[0].elevationSnowBands ?? [];
    expect(bursaBands.map((b) => b.elevationM)).toEqual([15, 100, 550, 1850]);
    expect(bursaBands[0].labelTr).toBe("Mudanya / Kıyı");
    expect(bursaBands[1].labelTr).toBe("Bursa Merkez (17116 · Ova)");
  });

  it("4. minutely15 <-> hourly[0..6] tam kütle korunumu: 4 dilimli gelecek saatlerde (k = 1..5) sum(minutely15 in H_k) === hourly[k].precipitation (0.00 mm kalıntı!) ve current.precipitation === hourly[0].precipitation", async () => {
    const midHourUtcMs = Date.parse("2026-11-29T08:30:00.000Z"); // 11:30 TRT -> subHourOffsetFrac = 0.5
    vi.setSystemTime(new Date(midHourUtcMs));

    const unevenWeights = Array.from({ length: 24 }, (_, idx) => {
      const pattern = [0.17, 0.43, 0.29, 0.61];
      return pattern[idx % 4];
    });
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(midHourUtcMs, urls, {
        baseSeaLevelTempC: 11.0,
        precipMmHr: 1.73,
        min15SlotPrecipMm: unevenWeights,
        popPct: 90,
        relHumidityPct: 90
      })
    );

    const bundle = await fetchWeatherBundle({
      id: "tr-06-ankara",
      name: "Ankara",
      country: "Türkiye",
      lat: 39.9727,
      lon: 32.8637,
      elevation: 891
    });

    expect(bundle.current.precipitation).toBe(bundle.hourly[0].precipitation);
    expect(bundle.minutely15!.length).toBe(24);

    // Tam 4 çeyrek dilime sahip gelecek saat kovalarında (k = 1..4) kalıntı tam 0.00 mm olmalı!
    for (let k = 1; k <= 4; k++) {
      const hourPrefix = bundle.hourly[k].time.slice(0, 13);
      const matchingSlots = bundle.minutely15!.filter((m) => m.time.slice(0, 13) === hourPrefix);
      expect(matchingSlots).toHaveLength(4);
      const slotSumMm = Number(
        matchingSlots.reduce((acc, s) => acc + s.precipitation, 0).toFixed(2)
      );
      expect(slotSumMm).toBe(bundle.hourly[k].precipitation);
    }
  });

  it("5. Virga veto kalkanı: Lodos kuru alt-bulut buharlaşmasında (precipMultiplier === 0) hem hourly[0..6] hem minutely15 0 mm olur, airSnowProbPct === 0 ve current.precipitation === hourly[0].precipitation === 0", async () => {
    const urls: string[] = [];
    // Güneyli Lodos (200°), kuvvetli 850 hPa akışı (48 km/s), yüzeyde yüksek T - Td farkı (14 °C) -> LCL >= 1750 m -> virga precipMultiplier === 0
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, urls, {
        windDirDeg: 200,
        windSpeedKmh: 24,
        wind850SpeedKmh: 52,
        overrideSurfaceTempC: 9.0,
        overrideDewPointC: -6.0,
        liveStationTempOverrideC: 9.0,
        precipMmHr: 0.22,
        min15SlotPrecipMm: 0.09,
        popPct: 32,
        cloudCoverPct: 75,
        relHumidityPct: 34
      })
    );

    const nilufer = await fetchWeatherBundle({
      id: "bursa-nilufer-tr",
      name: "Nilüfer",
      district: "Nilüfer",
      country: "Türkiye",
      lat: 40.2153,
      lon: 28.9384,
      elevation: 115
    });

    for (let k = 0; k <= 6; k++) {
      expect(nilufer.hourly[k].precipitation).toBe(0);
      expect(nilufer.hourly[k].airSnowProbPct).toBe(0);
      expect(nilufer.hourly[k].airSnowCm ?? 0).toBe(0);
    }
    expect(nilufer.minutely15!.every((m) => m.precipitation === 0 && m.snowfall === 0)).toBe(true);
    expect(nilufer.current.precipitation).toBe(0);
    expect(nilufer.current.precipitation).toBe(nilufer.hourly[0].precipitation);
  });

  it("6. Kalibre ensemble sıcaklık üyeleri kayması (ensTMembers shift) ve T+0 buildCanonicalNowPoint kar alanları senkronu", async () => {
    const snowSpy = vi.spyOn(snowLightningEngine, "simulateCoupledSnowTimeline");
    const urls: string[] = [];
    // Ham NWP ensemble +6.5 °C sıcak sapmalı iken kalibre sıcaklık -2.5 °C kar rejiminde!
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, urls, {
        overrideSurfaceTempC: -2.5,
        liveStationTempOverrideC: -2.5,
        ensembleWarmBiasC: 7.0, // Ham ensemble üyeleri +4.5 °C civarında!
        precipMmHr: 1.6,
        popPct: 88,
        relHumidityPct: 90
      })
    );

    const erzurum = await fetchWeatherBundle({
      id: "tr-25-erzurum",
      name: "Erzurum",
      country: "Türkiye",
      lat: 39.9058,
      lon: 41.2544,
      elevation: 1890
    });

    const lastCall = snowSpy.mock.calls[snowSpy.mock.calls.length - 1]?.[0];
    expect(lastCall).toBeDefined();
    const h0Members = lastCall!.hours[0].ensembleTempMembersC ?? [];
    expect(h0Members.length).toBeGreaterThanOrEqual(8);
    const meanMemberTempC = h0Members.reduce((a, b) => a + b, 0) / h0Members.length;
    expect(Math.abs(meanMemberTempC - erzurum.hourly[0].temperature)).toBeLessThan(1.0);
    expect(erzurum.hourly[0].airSnowProbPct).toBeGreaterThanOrEqual(70);

    // T+0 current <-> hourly[0] tam senkron doğrulaması
    expect(erzurum.current.snowLineElevationM).toBe(erzurum.hourly[0].snowLineElevationM);
    expect(erzurum.current.precipPhase).toBe(erzurum.hourly[0].precipPhase);
    expect(erzurum.current.airSnowCmHr).toBe(erzurum.hourly[0].airSnowCm);
    const refBand = erzurum.hourly[0].elevationSnowBands?.find((b) => b.isReferenceBand);
    expect(refBand?.snowProbPct).toBe(erzurum.hourly[0].airSnowProbPct);
    expect(refBand?.airSnowCm).toBe(erzurum.hourly[0].airSnowCm);
  });

  it("7. fetchMultiModelBundle katalog rakım yedeği: Erciyes (tr-38-erciyes-kayak -> 2215 m), Uludağ (1850 m), İnegöl (295 m) rakım verilmeden gerçek rakımıyla sorgulanır ve çapraz-il sahteciliği reddedilir", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW23MockFetch(fixedUtcMs, urls, {
        baseSeaLevelTempC: 12.0,
        coarseForecastElevationOverrideM: 1054 // Open-Meteo kaba ızgarası 1054 m döndürse bile katalog 2215 m korunmalı!
      })
    );

    const erciyesModels = await fetchMultiModelBundle({
      id: "tr-38-erciyes-kayak",
      name: "Erciyes",
      country: "Türkiye",
      lat: 38.5419,
      lon: 35.5297
    });
    expect(erciyesModels.provinceCode).toBe("TR-38");
    expect(erciyesModels.elevation).toBe(2215);
    const erciyesCall = urls.find((u) => u.includes("latitude=38.5419"));
    expect(erciyesCall).toBeDefined();
    expect(new URL(erciyesCall!).searchParams.get("elevation")).toBe("2215");

    const uludagModels = await fetchMultiModelBundle({
      id: "bursa-uludag-tr",
      name: "Uludağ",
      country: "Türkiye",
      lat: 40.1069,
      lon: 29.1292
    });
    expect(uludagModels.provinceCode).toBe("TR-16");
    expect(uludagModels.elevation).toBe(1850);

    const inegolModels = await fetchMultiModelBundle({
      id: "tr-16-inegol",
      name: "İnegöl",
      country: "Türkiye",
      lat: 40.0781,
      lon: 29.5133
    });
    expect(inegolModels.provinceCode).toBe("TR-16");
    expect(inegolModels.elevation).toBe(295);

    // Çapraz il sahteciliği (Kocaeli koordinatına tr-38-erciyes-kayak ID'si verilmesi) -> 2215 m sızmaz!
    const spoofedModels = await fetchMultiModelBundle({
      id: "tr-38-erciyes-kayak",
      name: "İzmit",
      country: "Türkiye",
      lat: 40.7663,
      lon: 29.9173
    });
    expect(spoofedModels.provinceCode).toBe("TR-41");
    expect(spoofedModels.elevation).not.toBe(2215);
  });
});
