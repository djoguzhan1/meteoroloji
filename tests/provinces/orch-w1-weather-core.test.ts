import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORE_MODEL_META } from "../../lib/model-registry";
import {
  evictSnapshotMemoryForTests,
  resetSnapshotStoreForTests
} from "../../lib/snapshot-store";
import {
  evictStateLedgerMemoryForTests,
  flushAllPendingLedgersSync,
  resetStateLedgerForTests,
  resolveBursaDistrictLedgerShardPath,
  resolveLedgerShardPath
} from "../../lib/state-ledger";
import {
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../../lib/weather";

interface OrchW1MockScenario {
  windDirDeg?: number;
  windSpeedKmh?: number;
  wind850SpeedKmh?: number;
  wind700SpeedKmh?: number;
  precipMmHr?: number;
  popPct?: number;
  cloudCoverPct?: number;
  relHumidityPct?: number;
  baseSeaLevelTempC?: number;
}

function buildHourlyIsoSeries(startUtcMs: number, count: number, offsetHours: number): string[] {
  const out: string[] = [];
  for (let h = 0; h < count; h++) {
    const d = new Date(startUtcMs + (h + offsetHours) * 3600_000);
    out.push(d.toISOString().slice(0, 16));
  }
  return out;
}

function createOrchW1MockFetch(
  nowUtcMs: number,
  recordedUrls: string[],
  scenario: OrchW1MockScenario = {}
) {
  const baseFloorUtcMs = Math.floor(nowUtcMs / 3600_000) * 3600_000;
  const nowIso = new Date(nowUtcMs).toISOString();

  const windDir = scenario.windDirDeg ?? 195;
  const windSpd = scenario.windSpeedKmh ?? 22;
  const wind850Spd = scenario.wind850SpeedKmh ?? 36;
  const wind700Spd = scenario.wind700SpeedKmh ?? 42;
  const precipMm = scenario.precipMmHr ?? 0.0;
  const popPct = scenario.popPct ?? (precipMm >= 0.2 ? 86 : 12);
  const cloudPct = scenario.cloudCoverPct ?? (precipMm >= 0.2 ? 92 : 25);
  const rhPct = scenario.relHumidityPct ?? (precipMm >= 0.2 ? 88 : 62);
  const seaLevelBaseT = scenario.baseSeaLevelTempC ?? 15.0;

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
          current: { sea_surface_temperature: 15.2 },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => 15.2)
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
      const metars = [
        {
          icaoId: "LTBR",
          name: "Bursa Yenisehir",
          lat: 40.255,
          lon: 29.563,
          elev: 233,
          obsTime: Math.floor(nowUtcMs / 1000),
          reportTime: nowIso,
          temp: 6.2,
          dewp: 4.8,
          wdir: windDir,
          wspd: Math.max(2, Math.round(windSpd / 1.852)),
          altim: 1018.4,
          rawOb: "LTBR 291050Z 19005KT 9999 SCT030 06/05 Q1018"
        },
        {
          icaoId: "LTCE",
          name: "Erzurum Airport",
          lat: 39.953,
          lon: 41.19,
          elev: 1758,
          obsTime: Math.floor(nowUtcMs / 1000),
          reportTime: nowIso,
          temp: -12.0,
          dewp: -15.0,
          wdir: 70,
          wspd: 4,
          altim: 1026.0,
          rawOb: "LTCE 291050Z 07004KT CAVOK M12/M15 Q1026"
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
              karYukseklik: 45,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/sondurumlar/denizler")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 17470,
              istAd: "Marmaris",
              il: "Muğla",
              ilce: "Marmaris",
              enlem: 36.84,
              boylam: 28.27,
              denizSicaklik: 19.4,
              veriZamani: nowIso
            },
            {
              istNo: 17300,
              istAd: "Antalya Kaleiçi Şamandıra",
              il: "Antalya",
              ilce: "Muratpaşa",
              enlem: 36.88,
              boylam: 30.7,
              denizSicaklik: 20.8,
              veriZamani: nowIso
            },
            {
              istNo: 17381,
              istAd: "Kuşadası",
              il: "Aydın",
              ilce: "Kuşadası",
              enlem: 37.86,
              boylam: 27.26,
              denizSicaklik: 21.2,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilRaw = (parsed.searchParams.get("il") ?? "").toLocaleLowerCase("tr-TR");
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
        if (ilRaw.includes("eski")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 92606,
                ilPlaka: 26,
                il: "Eskişehir",
                ilce: "Sarıcakaya",
                enlem: 40.0422,
                boylam: 30.6136,
                yukseklik: 0, // Broken 0m -> must be repaired to 220m by resolveTwoTierStationElevationM!
                sondurumIstNo: 18091,
                saatlikTahminIstNo: 18091,
                gunlukTahminIstNo: 92606
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("muğla") || ilRaw.includes("mugla")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 94801,
                ilPlaka: 48,
                il: "Muğla",
                ilce: "Menteşe",
                enlem: 37.2095,
                boylam: 28.3668,
                yukseklik: 646,
                sondurumIstNo: 17292,
                saatlikTahminIstNo: 17292,
                gunlukTahminIstNo: 94801
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("antalya")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 90701,
                ilPlaka: 7,
                il: "Antalya",
                ilce: "Muratpaşa",
                enlem: 36.8851,
                boylam: 30.7056,
                yukseklik: 47,
                sondurumIstNo: 17302,
                saatlikTahminIstNo: 17302,
                gunlukTahminIstNo: 90701
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (ilRaw.includes("ayd")) {
          return new Response(
            JSON.stringify([
              {
                merkezId: 90903,
                ilPlaka: 9,
                il: "Aydın",
                ilce: "Kuşadası",
                enlem: 37.8597,
                boylam: 27.2652,
                yukseklik: 25,
                sondurumIstNo: 17232,
                saatlikTahminIstNo: 17232,
                gunlukTahminIstNo: 90903
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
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
                yukseklik: 0, // Broken 0m -> repaired to 1895m via 17095 DEM!
                sondurumIstNo: 17095,
                saatlikTahminIstNo: 17095,
                gunlukTahminIstNo: 92501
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
        const obsMap: Record<number, Record<string, unknown>> = {
          91601: { istNo: 17116, sicaklik: 13.8, nem: rhPct, aktuelBasinc: 1004, denizeIndirgenmisBasinc: 1016.2, ruzgarHiz: windSpd, ruzgarYon: windDir, yagis00Now: precipMm > 0 ? 4.2 : 0, hadiseKodu: precipMm > 0 ? "Y" : "PB", veriZamani: nowIso },
          17116: { istNo: 17116, sicaklik: 13.8, nem: rhPct, aktuelBasinc: 1004, denizeIndirgenmisBasinc: 1016.2, ruzgarHiz: windSpd, ruzgarYon: windDir, yagis00Now: precipMm > 0 ? 4.2 : 0, hadiseKodu: precipMm > 0 ? "Y" : "PB", veriZamani: nowIso },
          91607: { istNo: 17984, sicaklik: 6.4, nem: 86, aktuelBasinc: 982, denizeIndirgenmisBasinc: 1018.4, ruzgarHiz: 6, ruzgarYon: windDir, yagis00Now: 0, hadiseKodu: "PB", veriZamani: nowIso },
          17984: { istNo: 17984, sicaklik: 6.4, nem: 86, aktuelBasinc: 982, denizeIndirgenmisBasinc: 1018.4, ruzgarHiz: 6, ruzgarYon: windDir, yagis00Now: 0, hadiseKodu: "PB", veriZamani: nowIso },
          17676: { istNo: 17676, sicaklik: 1.2, nem: 92, aktuelBasinc: 812, denizeIndirgenmisBasinc: 1015.0, ruzgarHiz: windSpd + 10, ruzgarYon: windDir, karYukseklik: 45, yagis1Saat: precipMm, yagis00Now: precipMm > 0 ? 6.5 : 0, hadiseKodu: precipMm > 0 ? "KKY" : "CB", veriZamani: nowIso },
          18091: { istNo: 18091, sicaklik: seaLevelBaseT + 1.5, nem: 46, aktuelBasinc: 990, denizeIndirgenmisBasinc: 1015.5, ruzgarHiz: windSpd, ruzgarYon: windDir, yagis00Now: 0, hadiseKodu: "A", veriZamani: nowIso },
          17292: { istNo: 17292, sicaklik: 11.4, nem: 91, aktuelBasinc: 940, denizeIndirgenmisBasinc: 1012.4, ruzgarHiz: windSpd, ruzgarYon: windDir, yagis1Saat: precipMm, yagis00Now: precipMm * 2, hadiseKodu: precipMm > 0 ? "KY" : "PB", veriZamani: nowIso },
          17302: { istNo: 17302, sicaklik: 16.5, nem: 89, aktuelBasinc: 1007, denizeIndirgenmisBasinc: 1012.8, ruzgarHiz: windSpd, ruzgarYon: windDir, yagis1Saat: precipMm, yagis00Now: precipMm * 2, hadiseKodu: precipMm > 0 ? "KY" : "PB", veriZamani: nowIso },
          17232: { istNo: 17232, sicaklik: seaLevelBaseT - 2.0, nem: 68, aktuelBasinc: 1010, denizeIndirgenmisBasinc: 1013.2, ruzgarHiz: windSpd, ruzgarYon: windDir, yagis00Now: 0, hadiseKodu: "A", veriZamani: nowIso },
          17095: { istNo: 17095, sicaklik: -5.4, nem: 72, aktuelBasinc: 812, denizeIndirgenmisBasinc: 1025.0, ruzgarHiz: 12, ruzgarYon: windDir, karYukseklik: 18, yagis00Now: 0, hadiseKodu: "PB", veriZamani: nowIso }
        };
        const hit = obsMap[keyNum];
        return new Response(JSON.stringify(hit ? [hit] : []), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/tahminler/saatlik")) {
        const istNo = Number(
          parsed.searchParams.get("istno") ?? parsed.searchParams.get("istNo") ?? 0
        );
        const stElev = istNo === 17676 ? 1877 : istNo === 17292 ? 646 : istNo === 17095 ? 1895 : 100;
        const stTemp = seaLevelBaseT - (stElev / 1000) * 6.0;
        const tahmin = Array.from({ length: 12 }, (_, idx) => ({
          tarih: new Date(baseFloorUtcMs + idx * 3 * 3600_000).toISOString(),
          sicaklik: Number(stTemp.toFixed(1)),
          hissedilenSicaklik: Number((stTemp - 1).toFixed(1)),
          nem: rhPct,
          ruzgarYon: windDir,
          ruzgarYonu: windDir,
          ruzgarHizi: windSpd,
          maksimumRuzgarHizi: windSpd + 12,
          hadise: precipMm >= 0.2 ? "Y" : "PB"
        }));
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

    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 22,
            pm2_5: 7.5,
            pm10: 14.0,
            ozone: 40,
            nitrogen_dioxide: 9.0,
            sulphur_dioxide: 1.8,
            dust: 3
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
        daily[`precipitation_sum_member0${m}`] = dates.map(() => precipMm * 6);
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

    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const eTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 0);
      const hourly: Record<string, unknown> = { time: eTimes };
      for (let m = 1; m <= 16; m++) {
        const tag = String(m).padStart(2, "0");
        hourly[`temperature_2m_ecmwf_ifs025_member${tag}`] = eTimes.map((_, h) =>
          Number((baseAtElevC + Math.sin(h / 4) * 1.5 + (m - 8) * 0.08).toFixed(2))
        );
        hourly[`precipitation_ecmwf_ifs025_member${tag}`] = eTimes.map(() => precipMm);
        hourly[`wind_gusts_10m_ecmwf_ifs025_member${tag}`] = eTimes.map(() => windSpd + 14);
        hourly[`cape_ecmwf_ifs025_member${tag}`] = eTimes.map(() =>
          precipMm >= 1.0 ? 280 : 30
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
        hourly[`precipitation_${mKey}`] = uTimes.map(() => precipMm);
        hourly[`snowfall_${mKey}`] = uTimes.map(() =>
          precipMm > 0 && baseAtElevC <= 1.0 ? Number((precipMm * 0.85).toFixed(2)) : 0
        );
        hourly[`weather_code_${mKey}`] = uTimes.map(() =>
          precipMm >= 1.5 ? 63 : precipMm > 0 ? 61 : 1
        );
        hourly[`wind_speed_10m_${mKey}`] = uTimes.map(() => windSpd);
        hourly[`wind_gusts_10m_${mKey}`] = uTimes.map(() => windSpd + 14);
        hourly[`wind_direction_10m_${mKey}`] = uTimes.map(() => windDir);
        hourly[`pressure_msl_${mKey}`] = uTimes.map(() => 1014.5);
        hourly[`cloud_cover_${mKey}`] = uTimes.map(() => cloudPct);
        hourly[`shortwave_radiation_${mKey}`] = uTimes.map((_, h) =>
          h % 24 >= 8 && h % 24 <= 16 ? 340 : 0
        );
        hourly[`temperature_850hPa_${mKey}`] = uTimes.map(() => t850Val);
        hourly[`temperature_700hPa_${mKey}`] = uTimes.map(() => t700Val);
        hourly[`wind_speed_700hPa_${mKey}`] = uTimes.map(() => wind700Spd);
        hourly[`wind_direction_700hPa_${mKey}`] = uTimes.map(() => windDir);
        hourly[`cape_${mKey}`] = uTimes.map(() => (precipMm >= 1.0 ? 260 : 30));
        hourly[`lifted_index_${mKey}`] = uTimes.map(() => (precipMm >= 1.0 ? -1.2 : 2.0));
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

    // Main forecast + 11-level sounding response
    const utcOffsetSec = 10800;
    const localTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 3);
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
      cloud_cover: localTimes.map(() => cloudPct),
      shortwave_radiation: localTimes.map((_, h) => (h % 24 >= 9 && h % 24 <= 17 ? 360 : 0)),
      visibility: localTimes.map(() => (precipMm >= 1.5 ? 7000 : 18000)),
      uv_index: localTimes.map((_, h) => (h % 24 >= 10 && h % 24 <= 15 ? 4 : 0)),
      wind_speed_10m: localTimes.map(() => windSpd),
      wind_gusts_10m: localTimes.map(() => windSpd + 14),
      wind_direction_10m: localTimes.map(() => windDir),
      precipitation: localTimes.map(() => precipMm),
      precipitation_probability: localTimes.map(() => popPct),
      rain: localTimes.map(() => (baseAtElevC > 1.0 ? precipMm : 0)),
      snowfall: localTimes.map(() =>
        precipMm > 0 && baseAtElevC <= 1.0 ? Number((precipMm * 0.85).toFixed(2)) : 0
      ),
      weather_code: localTimes.map(() =>
        precipMm >= 1.5 ? 63 : precipMm > 0 ? 61 : 1
      ),
      cape: localTimes.map(() => (precipMm >= 1.0 ? 260 : 30)),
      lifted_index: localTimes.map(() => (precipMm >= 1.0 ? -1.2 : 2.0)),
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

    return new Response(
      JSON.stringify({
        elevation: elevParam,
        timezone: "Europe/Istanbul",
        utc_offset_seconds: utcOffsetSec,
        current: {
          time: localTimes[0],
          temperature_2m: baseAtElevC,
          apparent_temperature: baseAtElevC - 1.0,
          relative_humidity_2m: rhPct,
          dew_point_2m: dewAtElevC,
          pressure_msl: 1014.5,
          cloud_cover: cloudPct,
          wind_speed_10m: windSpd,
          wind_gusts_10m: windSpd + 14,
          wind_direction_10m: windDir,
          precipitation: precipMm,
          rain: baseAtElevC > 1.0 ? precipMm : 0,
          snowfall: precipMm > 0 && baseAtElevC <= 1.0 ? Number((precipMm * 0.85).toFixed(2)) : 0,
          weather_code: precipMm >= 1.5 ? 63 : precipMm > 0 ? 61 : 1,
          is_day: 1
        },
        minutely_15: {
          time: min15Times,
          temperature_2m: min15Times.map(() => baseAtElevC),
          precipitation: min15Times.map(() => Number((precipMm * 0.25).toFixed(2))),
          rain: min15Times.map(() => (baseAtElevC > 1.0 ? Number((precipMm * 0.25).toFixed(2)) : 0)),
          snowfall: min15Times.map(() => 0),
          weather_code: min15Times.map(() => (precipMm >= 1.5 ? 63 : 1)),
          wind_gusts_10m: min15Times.map(() => windSpd + 14),
          lightning_potential: min15Times.map(() => 0),
          cape: min15Times.map(() => (precipMm >= 1.0 ? 260 : 30))
        },
        hourly: hourlyPayload,
        daily: {
          time: dailyDates,
          weather_code: dailyDates.map(() => (precipMm >= 1.0 ? 63 : 1)),
          temperature_2m_max: dailyDates.map(() => baseAtElevC + 3),
          temperature_2m_min: dailyDates.map(() => baseAtElevC - 3),
          precipitation_sum: dailyDates.map(() => Number((precipMm * 12).toFixed(1))),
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

describe("ORCH-W1 — lib/weather.ts Cerrahi Entegrasyon: Bursa 17-İlçe, 11p Sondaj, Tam Kalman & 80-İl Köprü/Kanca", () => {
  let tmpVaultDir: string;
  const fixedDaytimeUtcMs = Date.parse("2026-11-29T10:00:00.000Z"); // 13:00 TRT

  beforeEach(() => {
    tmpVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-orch-w1-"));
    process.env.ATMOS_DATA_DIR = tmpVaultDir;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(fixedDaytimeUtcMs));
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

  it("1. Kanonik Bursa Merkez (bursa-tr: 40.2308, 29.0133, 100 m) TIER_0_BURSA / BURSA_FROZEN_V5 sıfır-sapma ve 11p/700hPa URL sözleşmesini korur", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", createOrchW1MockFetch(fixedDaytimeUtcMs, urls));

    const bundle = await fetchWeatherBundle({
      id: "bursa-tr",
      name: "Bursa",
      country: "Türkiye",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100
    });

    expect(bundle.location.provinceCode).toBe("TR-16");
    expect(bundle.location.lat).toBeCloseTo(40.2308, 4);
    expect(bundle.location.lon).toBeCloseTo(29.0133, 4);
    expect(bundle.location.elevation).toBe(100);
    expect(bundle.provinceSummary?.calibrationTier).toBe("TIER_0_BURSA");
    expect(bundle.hybrid.engineMeta?.calibrationTier).toBe("BURSA_FROZEN_V5");

    const hybridCall = urls.find(
      (u) => u.includes("api.open-meteo.com/v1/forecast") && u.includes("models=")
    );
    expect(hybridCall).toBeDefined();
    expect(hybridCall).toContain("latitude=40.2308");
    expect(hybridCall).toContain("longitude=29.0133");
    expect(hybridCall).toContain("elevation=100");
    expect(hybridCall).toContain("temperature_700hPa");
    expect(hybridCall).toContain("wind_speed_700hPa");
    expect(hybridCall).toContain("wind_direction_700hPa");

    const mainForecastCall = urls.find(
      (u) => u.includes("api.open-meteo.com/v1/forecast") && !u.includes("models=")
    );
    expect(mainForecastCall).toBeDefined();
    expect(mainForecastCall).toContain("temperature_800hPa");
    expect(mainForecastCall).toContain("temperature_950hPa");
    expect(mainForecastCall).toContain("temperature_600hPa");
    expect(mainForecastCall).not.toContain("975hPa");
    expect(mainForecastCall).not.toContain("750hPa");
    expect(bundle.sounding).toHaveLength(7);
  });

  it("2. Bursa Uludağ (1850 m, SOUTH_ULUDAG_MOUNTAIN) kendi (lat, lon, 1850) hybridUrl parametrelerini kullanır, 17676 kar örtüsünü alır ve ana Merkez ledger.json'u kirletmez", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(fixedDaytimeUtcMs, urls, {
        windDirDeg: 195,
        windSpeedKmh: 28,
        wind850SpeedKmh: 44,
        precipMmHr: 2.2,
        cloudCoverPct: 95,
        relHumidityPct: 92,
        baseSeaLevelTempC: 11.5
      })
    );

    const uludag = await fetchWeatherBundle({
      id: "bursa-uludag",
      name: "Uludağ",
      district: "Uludağ",
      country: "Türkiye",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1850
    });
    flushAllPendingLedgersSync();

    const hybridCall = urls.find(
      (u) => u.includes("api.open-meteo.com/v1/forecast") && u.includes("models=")
    );
    expect(hybridCall).toBeDefined();
    expect(hybridCall).toContain("latitude=40.1069");
    expect(hybridCall).toContain("longitude=29.1292");
    expect(hybridCall).toContain("elevation=1850");
    expect(hybridCall).not.toContain("latitude=40.2308");

    // 17676 Uludağ supplement endpoints called
    expect(urls.some((u) => u.includes("sondurumlar?istno=17676"))).toBe(true);
    expect(urls.some((u) => u.includes("/sondurumlar/kar"))).toBe(true);

    // Güney yamaçta sahte Lodos Föhnü yerine UPSLOPE_OROGRAPHIC aktif ve Marmara SST etiketi izole
    expect(uludag.hybrid.engineMeta?.activeMicroclimateTags).toContain("UPSLOPE_OROGRAPHIC");
    expect(uludag.hybrid.engineMeta?.activeMicroclimateTags).not.toContain("MARMARA_SST_COUPLED");
    expect(uludag.hybrid.engineMeta?.seaOrLakeTempC).toBeNull();
    expect(uludag.snowAndLightning?.peak15dSnowpackCm).toBeGreaterThanOrEqual(40);

    // 11p sondajda 1850 m altında kalan 1000, 950, 925, 900, 850 hPa elenir
    expect(uludag.sounding.every((lv) => lv.altitudeM >= 1830)).toBe(true);

    // Ana Bursa Merkez defteri (.data/bursa-tr16/ledger.json) KESİNLİKLE oluşturulmaz / kirlenmez!
    const mainBursaLedgerPath = resolveLedgerShardPath("TR-16");
    const distBursaLedgerPath = resolveBursaDistrictLedgerShardPath();
    expect(fs.existsSync(mainBursaLedgerPath)).toBe(false);
    expect(fs.existsSync(distBursaLedgerPath)).toBe(true);
  });

  it("3. Bursa İnegöl (tr-16-inegol, 295 m, EAST_YENISEHIR_INEGOL) ve Çekirge (550 m, INNER_EMOS) kendi koordinat/rakımlarını kullanır, COLD_WEDGE_GUARD çalıştırır ve Merkez defterini kirletmez", async () => {
    const calmWinterNightMs = Date.parse("2026-11-29T00:00:00.000Z"); // 03:00 TRT
    vi.setSystemTime(new Date(calmWinterNightMs));

    const inegolUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(calmWinterNightMs, inegolUrls, {
        windDirDeg: 185,
        windSpeedKmh: 6,
        wind850SpeedKmh: 26,
        precipMmHr: 0,
        cloudCoverPct: 12,
        relHumidityPct: 84,
        baseSeaLevelTempC: 7.5
      })
    );

    const inegol = await fetchWeatherBundle({
      id: "tr-16-inegol",
      name: "İnegöl",
      district: "İnegöl",
      country: "Türkiye",
      lat: 40.0781,
      lon: 29.5133,
      elevation: 295
    });

    const inegolHybrid = inegolUrls.find(
      (u) => u.includes("api.open-meteo.com/v1/forecast") && u.includes("models=")
    );
    expect(inegolHybrid).toContain("latitude=40.0781");
    expect(inegolHybrid).toContain("longitude=29.5133");
    expect(inegolHybrid).toContain("elevation=295");
    expect(inegolUrls.some((u) => u.includes("tahminler/saatlik?istno=17984"))).toBe(true);
    expect(inegol.hybrid.engineMeta?.activeMicroclimateTags).toContain("COLD_WEDGE_GUARD");

    // İç halka yamaç: Çekirge (550 m) — Osmangazi 100 m dayatması yok & çift-soğutma yok
    const cekirgeUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(calmWinterNightMs, cekirgeUrls, {
        windDirDeg: 80,
        windSpeedKmh: 8,
        precipMmHr: 0,
        cloudCoverPct: 20,
        baseSeaLevelTempC: 12.0
      })
    );
    const cekirge = await fetchWeatherBundle({
      id: "bursa-cekirge",
      name: "Çekirge",
      district: "Çekirge",
      country: "Türkiye",
      lat: 40.2028,
      lon: 29.0125,
      elevation: 550
    });
    flushAllPendingLedgersSync();

    const cekirgeHybrid = cekirgeUrls.find(
      (u) => u.includes("api.open-meteo.com/v1/forecast") && u.includes("models=")
    );
    expect(cekirgeHybrid).toContain("latitude=40.2028");
    expect(cekirgeHybrid).toContain("elevation=550");
    expect(cekirgeHybrid).not.toContain("elevation=100");
    // 12.0°C deniz seviyesinde -> 550 m'de ~8.7°C beklenir; çift soğutma olsaydı ~5.4°C'ye çökerdi
    expect(cekirge.hourly[1].temperature).toBeGreaterThan(6.8);
    expect(cekirge.hourly[1].temperature).toBeLessThan(11.5);

    expect(fs.existsSync(resolveLedgerShardPath("TR-16"))).toBe(false);
    expect(fs.existsSync(resolveBursaDistrictLedgerShardPath())).toBe(true);
  });

  it("4. Özel kolon kancası (TR-26 Eskişehir Sarıcakaya 220 m): customColumnPhysicsHook canlı çalışır, SAKARYA_SARICAKAYA_MICRO_MED etiketi üretir ve çift sayım patlaması yapmaz", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(fixedDaytimeUtcMs, urls, {
        windDirDeg: 195,
        windSpeedKmh: 20,
        wind850SpeedKmh: 30,
        precipMmHr: 0,
        cloudCoverPct: 18,
        relHumidityPct: 48,
        baseSeaLevelTempC: 16.0
      })
    );

    const saricakaya = await fetchWeatherBundle({
      id: "tr-26-saricakaya-mihalgazi",
      name: "Sarıcakaya",
      district: "Sarıcakaya",
      country: "Türkiye",
      provinceCode: "TR-26",
      lat: 40.0422,
      lon: 30.6136,
      elevation: 220
    });

    expect(saricakaya.location.provinceCode).toBe("TR-26");
    expect(saricakaya.hybrid.engineMeta?.activeMicroclimateTags).toContain(
      "SAKARYA_SARICAKAYA_MICRO_MED"
    );

    // 16°C deniz seviyesi -> 220 m ham NWP ~14.7°C; zarf (envelope) birleştirmesi +6.5°C tavanını asla aşmaz
    const raw220Base = 16.0 - 0.22 * 6.0;
    expect(saricakaya.hourly[1].temperature).toBeGreaterThan(raw220Base + 0.5);
    expect(saricakaya.hourly[1].temperature - raw220Base).toBeLessThanOrEqual(6.5);
  });

  it("5. Özel kolon kancası (TR-09 Aydın Kuşadası İmbat 25 m): AYDIN_IMBAT_COASTAL_COOLING zarf ile birleşir ve deniz meltemiyle çift sayım soğuma patlaması yapmaz", async () => {
    const julyAfternoonUtcMs = Date.parse("2026-07-15T12:00:00.000Z"); // 15:00 TRT
    vi.setSystemTime(new Date(julyAfternoonUtcMs));

    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(julyAfternoonUtcMs, urls, {
        windDirDeg: 280,
        windSpeedKmh: 18,
        wind850SpeedKmh: 22,
        precipMmHr: 0,
        cloudCoverPct: 10,
        relHumidityPct: 52,
        baseSeaLevelTempC: 34.0
      })
    );

    const kusadasi = await fetchWeatherBundle({
      id: "tr-09-kusadasi",
      name: "Kuşadası",
      district: "Kuşadası",
      country: "Türkiye",
      provinceCode: "TR-09",
      lat: 37.8597,
      lon: 27.2652,
      elevation: 25
    });

    expect(kusadasi.location.provinceCode).toBe("TR-09");
    expect(kusadasi.hybrid.engineMeta?.activeMicroclimateTags).toContain(
      "AYDIN_IMBAT_COASTAL_COOLING"
    );
    // Zarf birleştirmesi ile İmbat serinlemesi aktif ancak -6.5°C alt sınırını patlatmaz
    expect(kusadasi.hourly[1].temperature).toBeLessThan(34.5);
    expect(kusadasi.hourly[1].temperature).toBeGreaterThan(26.5);
  });

  it("6. Güneyli (195°) cephe akışında Muğla (TR-48) ve Antalya (TR-07) kıyı/yamaç yağışı Bursa LODOS_FOEHN tarafından bastırılmaz (OROGRAPHIC_UPSLOPE)", async () => {
    const muglaUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(fixedDaytimeUtcMs, muglaUrls, {
        windDirDeg: 195,
        windSpeedKmh: 28,
        wind850SpeedKmh: 46,
        precipMmHr: 3.2,
        popPct: 92,
        cloudCoverPct: 96,
        relHumidityPct: 90,
        baseSeaLevelTempC: 16.5
      })
    );

    const mugla = await fetchWeatherBundle({
      id: "mugla-tr",
      name: "Muğla",
      country: "Türkiye",
      provinceCode: "TR-48",
      lat: 37.2095,
      lon: 28.3668,
      elevation: 646
    });

    expect(mugla.location.provinceCode).toBe("TR-48");
    expect(mugla.hybrid.engineMeta?.activeRegime).toBe("OROGRAPHIC_UPSLOPE");
    expect(mugla.hybrid.engineMeta?.activeRegime).not.toBe("LODOS_FOEHN");
    expect(mugla.hybrid.engineMeta?.activeMicroclimateTags).toContain("OROGRAPHIC_UPSLOPE");
    expect(mugla.hybrid.engineMeta?.activeMicroclimateTags).toContain(
      "MUGLA_MENTESE_OROGRAPHIC_CYCLONE"
    );
    // Çift sayım önleyici zarf: 3.2 mm/h taban yağış bastırılmaz (> 2.5 mm/h) ama karesel patlama (< 8.5 mm/h) da yapmaz!
    expect(mugla.hourly[2].precipitation).toBeGreaterThan(2.5);
    expect(mugla.hourly[2].precipitation).toBeLessThan(8.5);

    const antalyaUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(fixedDaytimeUtcMs, antalyaUrls, {
        windDirDeg: 185,
        windSpeedKmh: 26,
        wind850SpeedKmh: 44,
        precipMmHr: 2.8,
        popPct: 90,
        cloudCoverPct: 95,
        relHumidityPct: 89,
        baseSeaLevelTempC: 18.0
      })
    );

    const antalya = await fetchWeatherBundle({
      id: "antalya-tr",
      name: "Antalya",
      country: "Türkiye",
      provinceCode: "TR-07",
      lat: 36.8851,
      lon: 30.7056,
      elevation: 47
    });

    expect(antalya.location.provinceCode).toBe("TR-07");
    expect(antalya.hybrid.engineMeta?.activeRegime).toBe("OROGRAPHIC_UPSLOPE");
    expect(antalya.hybrid.engineMeta?.activeRegime).not.toBe("LODOS_FOEHN");
    expect(antalya.hybrid.engineMeta?.activeMicroclimateTags).toContain(
      "ANTALYA_GULF_TAURUS_UPSLOPE"
    );
    expect(antalya.hourly[2].precipitation).toBeGreaterThan(2.2);
  });

  it("7. Yüksek rakım (>= 1850 m Erzurum TR-25): 700 hPa rüzgâr/sıcaklık bağlantısı, İki-Katmanlı DEM onarımı ve yeraltı izobar süzgeci eksiksiz çalışır", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      createOrchW1MockFetch(fixedDaytimeUtcMs, urls, {
        windDirDeg: 215,
        windSpeedKmh: 16,
        wind850SpeedKmh: 24,
        wind700SpeedKmh: 52,
        precipMmHr: 0,
        cloudCoverPct: 30,
        baseSeaLevelTempC: 6.0
      })
    );

    const erzurum = await fetchWeatherBundle({
      id: "erzurum-tr",
      name: "Erzurum",
      country: "Türkiye",
      provinceCode: "TR-25",
      lat: 39.9058,
      lon: 41.2544,
      elevation: 1895
    });

    expect(erzurum.location.provinceCode).toBe("TR-25");
    // MGM yukseklik: 0 gelmesine rağmen resolveTwoTierStationElevationM (17095 -> 1895 m) ile istasyon rakımı onarılır!
    const st17095 = (erzurum.hybrid.verification.stations ?? []).find(
      (s) => s.icaoId === "MGM_17095"
    );
    expect(st17095?.elevationM).toBe(1895);

    // 1895 m Erzurum sondajında 1000, 950, 925, 900 ve 850 hPa (~1460 m) yeraltı seviyeleri elenmiş olmalıdır!
    expect(erzurum.sounding.every((lv) => lv.altitudeM >= 1875)).toBe(true);
    expect(erzurum.sounding.some((lv) => lv.pressure === 800)).toBe(true);
    expect(erzurum.sounding.some((lv) => lv.pressure === 700)).toBe(true);
    expect(erzurum.sounding.some((lv) => lv.pressure === 850)).toBe(false);
  });
});
