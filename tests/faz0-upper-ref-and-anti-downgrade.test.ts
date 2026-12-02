import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORE_MODEL_META } from "../lib/model-registry";
import {
  loadProvinceSpec,
  NON_BURSA_PROVINCE_CODES
} from "../lib/provinces/registry";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  evictSnapshotMemoryForTests,
  flushAllPendingSnapshotsSync,
  getWeatherSnapshotFromDisk,
  resetSnapshotStoreForTests,
  saveWeatherSnapshotToDisk
} from "../lib/snapshot-store";
import {
  flushAllPendingLedgersSync,
  resetStateLedgerForTests
} from "../lib/state-ledger";
import { PRESET_CITIES } from "../lib/weather-client";
import type { GeoLocation } from "../lib/weather-types";
import {
  expireWeatherRuntimeCachesForTests,
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests,
  shouldUse700UpperRef
} from "../lib/weather";

interface Faz0MockUpstreamOptions {
  nowUtcMs: number;
  singleModelTempC?: number;
  hybridModelTempC?: number;
  failHybridOnly?: boolean;
  failHybridAndEnsemble?: boolean;
  activeHybridModelCount?: number;
  wind10mDirDeg?: number;
  wind10mSpeedKmh?: number;
  wind850DirDeg?: number;
  wind850SpeedKmh?: number;
  wind700DirDeg?: number;
  wind700SpeedKmh?: number;
  cloudCoverPct?: number;
  relHumidityPct?: number;
  elevationM?: number;
}

function buildFaz0MockFetch(opts: Faz0MockUpstreamOptions) {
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

  const singleT = opts.singleModelTempC ?? 14.0;
  const hybridT = opts.hybridModelTempC ?? 14.0;
  const wind10Dir = opts.wind10mDirDeg ?? 45;
  const wind10Spd = opts.wind10mSpeedKmh ?? 11;
  const wind850Dir = opts.wind850DirDeg ?? 50;
  const wind850Spd = opts.wind850SpeedKmh ?? 20;
  const wind700Dir = opts.wind700DirDeg ?? 50;
  const wind700Spd = opts.wind700SpeedKmh ?? 22;
  const cloudPct = opts.cloudCoverPct ?? 30;
  const rhPct = opts.relHumidityPct ?? 66;
  const elevM = opts.elevationM ?? 155;

  const allCoreApiModels = [
    CORE_MODEL_META.ecmwfIfs.apiModel,
    CORE_MODEL_META.ecmwfAifs.apiModel,
    CORE_MODEL_META.icon.apiModel,
    CORE_MODEL_META.ukmo.apiModel,
    CORE_MODEL_META.meteofrance.apiModel,
    CORE_MODEL_META.gfs.apiModel,
    CORE_MODEL_META.gem.apiModel,
    CORE_MODEL_META.jma.apiModel
  ];
  const activeModelsList =
    opts.activeHybridModelCount !== undefined
      ? allCoreApiModels.slice(0, opts.activeHybridModelCount)
      : [...allCoreApiModels, "ecmwf_ifs025", "icon_global"];

  return vi.fn(async (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    // 1. Multi-model hybrid stream (`models=` query on `/v1/forecast`)
    if (url.includes("api.open-meteo.com/v1/forecast") && url.includes("models=")) {
      if (opts.failHybridOnly || opts.failHybridAndEnsemble) {
        return new Response("Service Unavailable", { status: 503 });
      }
      const isGmt = url.includes("timezone=GMT");
      const tArr = isGmt ? utcTimes : localTimes;
      const hourlyObj: Record<string, unknown> = { time: tArr };
      for (const m of activeModelsList) {
        hourlyObj[`temperature_2m_${m}`] = tArr.map(() => hybridT);
        hourlyObj[`dew_point_2m_${m}`] = tArr.map(() => hybridT - 5);
        hourlyObj[`precipitation_${m}`] = tArr.map(() => 0);
        hourlyObj[`snowfall_${m}`] = tArr.map(() => 0);
        hourlyObj[`weather_code_${m}`] = tArr.map(() => 1);
        hourlyObj[`wind_speed_10m_${m}`] = tArr.map(() => wind10Spd);
        hourlyObj[`wind_gusts_10m_${m}`] = tArr.map(() => Math.max(16, wind10Spd * 1.5));
        hourlyObj[`wind_direction_10m_${m}`] = tArr.map(() => wind10Dir);
        hourlyObj[`pressure_msl_${m}`] = tArr.map(() => 1017);
        hourlyObj[`cloud_cover_${m}`] = tArr.map(() => cloudPct);
        hourlyObj[`shortwave_radiation_${m}`] = tArr.map(() => 180);
        hourlyObj[`temperature_850hPa_${m}`] = tArr.map(() => hybridT - 8);
        hourlyObj[`temperature_700hPa_${m}`] = tArr.map(() => hybridT - 15);
        hourlyObj[`wind_speed_700hPa_${m}`] = tArr.map(() => wind700Spd);
        hourlyObj[`wind_direction_700hPa_${m}`] = tArr.map(() => wind700Dir);
        hourlyObj[`cape_${m}`] = tArr.map(() => 40);
        hourlyObj[`lifted_index_${m}`] = tArr.map(() => 3);
      }
      return new Response(
        JSON.stringify({
          utc_offset_seconds: isGmt ? 0 : utcOffsetSec,
          hourly: hourlyObj
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 2. Primary single-model forecast (`/v1/forecast` without `models=`)
    if (url.includes("api.open-meteo.com/v1/forecast")) {
      const hourlyObj: Record<string, unknown> = {
        time: localTimes,
        temperature_2m: localTimes.map(() => singleT),
        apparent_temperature: localTimes.map(() => singleT - 0.6),
        relative_humidity_2m: localTimes.map(() => rhPct),
        dew_point_2m: localTimes.map(() => singleT - 5),
        pressure_msl: localTimes.map(() => 1017),
        cloud_cover: localTimes.map(() => cloudPct),
        shortwave_radiation: localTimes.map(() => 180),
        visibility: localTimes.map(() => 18000),
        uv_index: localTimes.map(() => 2),
        wind_speed_10m: localTimes.map(() => wind10Spd),
        wind_gusts_10m: localTimes.map(() => Math.max(16, wind10Spd * 1.5)),
        wind_direction_10m: localTimes.map(() => wind10Dir),
        precipitation: localTimes.map(() => 0),
        precipitation_probability: localTimes.map(() => 5),
        rain: localTimes.map(() => 0),
        snowfall: localTimes.map(() => 0),
        weather_code: localTimes.map(() => 1),
        cape: localTimes.map(() => 40),
        lifted_index: localTimes.map(() => 3),
        convective_inhibition: localTimes.map(() => -5),
        freezing_level_height: localTimes.map(() => 2400)
      };

      for (const hpa of CANONICAL_PRESSURE_LEVELS_11P) {
        const lvlSpd =
          hpa === 850 ? wind850Spd : hpa === 700 ? wind700Spd : wind10Spd + 8;
        const lvlDir =
          hpa === 850 ? wind850Dir : hpa === 700 ? wind700Dir : wind10Dir;
        hourlyObj[`temperature_${hpa}hPa`] = localTimes.map(
          () => singleT - (1000 - hpa) * 0.05
        );
        hourlyObj[`relative_humidity_${hpa}hPa`] = localTimes.map(() =>
          hpa === 850 ? 45 : 58
        );
        hourlyObj[`wind_speed_${hpa}hPa`] = localTimes.map(() => lvlSpd);
        hourlyObj[`wind_direction_${hpa}hPa`] = localTimes.map(() => lvlDir);
        hourlyObj[`geopotential_height_${hpa}hPa`] = localTimes.map(
          () => (1000 - hpa) * 10 + 110
        );
      }

      return new Response(
        JSON.stringify({
          elevation: elevM,
          timezone: "Europe/Istanbul",
          utc_offset_seconds: utcOffsetSec,
          current: {
            time: localTimes[0],
            temperature_2m: singleT,
            apparent_temperature: singleT - 0.6,
            relative_humidity_2m: rhPct,
            dew_point_2m: singleT - 5,
            pressure_msl: 1017,
            cloud_cover: cloudPct,
            wind_speed_10m: wind10Spd,
            wind_gusts_10m: Math.max(16, wind10Spd * 1.5),
            wind_direction_10m: wind10Dir,
            precipitation: 0,
            rain: 0,
            snowfall: 0,
            weather_code: 1,
            is_day: 1
          },
          minutely_15: {
            time: min15Times,
            temperature_2m: min15Times.map(() => singleT),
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
            temperature_2m_max: dailyDates.map(() => singleT + 4),
            temperature_2m_min: dailyDates.map(() => singleT - 4),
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

    // 3. 212-Member Ensemble API
    if (url.includes("ensemble-api.open-meteo.com")) {
      if (opts.failHybridAndEnsemble) {
        return new Response("Gateway Timeout", { status: 504 });
      }
      const ensHourly: Record<string, unknown> = { time: ensUtcTimes };
      for (let m = 0; m < 8; m++) {
        const suffix = `ecmwf_aifs025_member0${m + 1}`;
        ensHourly[`temperature_2m_${suffix}`] = ensUtcTimes.map(
          () => hybridT + (m - 4) * 0.2
        );
        ensHourly[`precipitation_${suffix}`] = ensUtcTimes.map(() => 0);
        ensHourly[`wind_gusts_10m_${suffix}`] = ensUtcTimes.map(() => 18);
        ensHourly[`cape_${suffix}`] = ensUtcTimes.map(() => 40);
      }
      return new Response(JSON.stringify({ hourly: ensHourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 4. Air Quality API
    if (url.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 22,
            pm2_5: 8,
            pm10: 15,
            ozone: 40,
            nitrogen_dioxide: 10,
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

describe("ATMOS v5 — Faz 0: 850/700 hPa Canlı Fizik & Anti-Downgrade / L4 Defter Koruması", () => {
  const tmpSnapshotPath = path.join(
    os.tmpdir(),
    `atmos-v5-faz0-snapshots-${process.pid}.json`
  );
  const tmpLedgerPath = path.join(
    os.tmpdir(),
    `atmos-v5-faz0-ledger-${process.pid}.json`
  );

  const cleanupTempFiles = () => {
    for (const p of [
      tmpSnapshotPath,
      tmpLedgerPath,
      `${tmpLedgerPath}.district-stations.json`
    ]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore cleanup error
      }
    }
  };

  beforeEach(() => {
    process.env.ATMOS_SNAPSHOT_PATH = tmpSnapshotPath;
    process.env.ATMOS_LEDGER_PATH = tmpLedgerPath;
    cleanupTempFiles();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetWeatherRuntimeCachesForTests();
    cleanupTempFiles();
    delete process.env.ATMOS_SNAPSHOT_PATH;
    delete process.env.ATMOS_LEDGER_PATH;
  });

  it("1. 80 İl shouldUse700UpperRef Tam Tarama Testi: 9 yüksek plato true, 31 ΔP ili false, 40 alçak/orta izobar ili false, Saklıkent/Ovit zirveleri true", async () => {
    expect(NON_BURSA_PROVINCE_CODES).toHaveLength(80);

    const specs = await Promise.all(
      NON_BURSA_PROVINCE_CODES.map(async (code) => {
        const spec = await loadProvinceSpec(code);
        expect(spec).not.toBeNull();
        return spec!;
      })
    );

    const expectedHighPlateauCodes = [
      "TR-04",
      "TR-13",
      "TR-25",
      "TR-30",
      "TR-36",
      "TR-65",
      "TR-69",
      "TR-73",
      "TR-75"
    ];

    const trueAtCenterCodes: string[] = [];
    const deltaPProvinceCodes: string[] = [];
    const highIsobarProvinceCodes: string[] = [];

    for (const spec of specs) {
      const dp = spec.inversionAndWedgeSpec.deltaPressureTopHpa;
      const centerElevM = spec.primaryCenter.demVerifiedElevationM;
      const uses700 = shouldUse700UpperRef(dp, centerElevM);

      if (uses700) {
        trueAtCenterCodes.push(spec.provinceCode);
      }

      if (dp < 500) {
        deltaPProvinceCodes.push(spec.provinceCode);
        expect(
          uses700,
          `ΔP ili ${spec.provinceCode} (dp=${dp}, elev=${centerElevM}m) merkezde false olmalı`
        ).toBe(false);
      } else if (dp > 750) {
        highIsobarProvinceCodes.push(spec.provinceCode);
        expect(
          uses700,
          `Alçak/orta izobar ili ${spec.provinceCode} (dp=${dp}, elev=${centerElevM}m) merkezde false olmalı`
        ).toBe(false);
      } else {
        expect(dp).toBeGreaterThanOrEqual(500);
        expect(dp).toBeLessThanOrEqual(750);
        expect(
          uses700,
          `Yüksek plato ili ${spec.provinceCode} (dp=${dp}, elev=${centerElevM}m) merkezde true olmalı`
        ).toBe(true);
      }
    }

    // Tam 9 yüksek plato ili merkezde true
    expect(trueAtCenterCodes.sort()).toEqual(expectedHighPlateauCodes);
    // Tam 31 ΔP (< 500 hPa) ili merkezde false
    expect(deltaPProvinceCodes).toHaveLength(31);
    for (const sampleDeltaPCode of [
      "TR-34",
      "TR-07",
      "TR-61",
      "TR-53",
      "TR-55",
      "TR-42",
      "TR-41",
      "TR-48",
      "TR-33"
    ]) {
      expect(deltaPProvinceCodes).toContain(sampleDeltaPCode);
    }
    // Tam 40 alçak/orta mutlak basınç (> 750 hPa) ili merkezde false
    expect(highIsobarProvinceCodes).toHaveLength(40);

    // Yüksek zirve koruma testi: Antalya Saklıkent (1900 m) ve Rize Ovit (2640 m) -> true
    const antalyaSpec = (await loadProvinceSpec("TR-07"))!;
    const rizeSpec = (await loadProvinceSpec("TR-53"))!;
    expect(antalyaSpec.inversionAndWedgeSpec.deltaPressureTopHpa).toBe(35);
    expect(rizeSpec.inversionAndWedgeSpec.deltaPressureTopHpa).toBe(18);
    expect(
      shouldUse700UpperRef(antalyaSpec.inversionAndWedgeSpec.deltaPressureTopHpa, 1900)
    ).toBe(true);
    expect(
      shouldUse700UpperRef(rizeSpec.inversionAndWedgeSpec.deltaPressureTopHpa, 2640)
    ).toBe(true);
    expect(shouldUse700UpperRef(35, 1349)).toBe(false);
    expect(shouldUse700UpperRef(35, 1350)).toBe(true);
  });

  it("2. E2E Antalya (TR-07) 850 hPa vs 700 hPa Fön Ayrımı ve ΔP Telemetri Etiketi Testi", async () => {
    const nowUtcMs = Date.parse("2026-12-02T09:00:00.000Z");
    const antalyaLoc: GeoLocation = {
      id: "antalya-tr",
      name: "Antalya",
      country: "Türkiye",
      provinceCode: "TR-07",
      lat: 36.8851,
      lon: 30.7056,
      elevation: 47
    };

    // 850 hPa = 15° / 45 km/h (Kuzeyli Toros Poyraz Fön sektörü)
    // 700 hPa = 195° / 45 km/h (Güney, fön dışı; hem forecastUrl hem hybridUrl üzerinde 195°/45 km/h)
    // 10m = 90° / 10 km/h
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        singleModelTempC: 16.0,
        hybridModelTempC: 16.0,
        wind10mDirDeg: 90,
        wind10mSpeedKmh: 10,
        wind850DirDeg: 15,
        wind850SpeedKmh: 45,
        wind700DirDeg: 195,
        wind700SpeedKmh: 45,
        cloudCoverPct: 60,
        relHumidityPct: 64,
        elevationM: 47
      })
    );

    const antalyaBundle = await fetchWeatherBundle(antalyaLoc);

    expect(antalyaBundle.location.provinceCode).toBe("TR-07");
    // 850 hPa kuzeyli akış sayesinde Antalya Poyraz Fön mekanizması aktif olmalı ve 700 hPa güneyli rüzgarla bastırılmamalı
    expect(antalyaBundle.hybrid.engineMeta?.activeMicroclimateTags).toContain(
      "ANTALYA_POYRAZ_FOEHN_DRYING"
    );
    expect(antalyaBundle.hybrid.engineMeta?.activeMicroclimateTags).not.toContain(
      "ANTALYA_GULF_TAURUS_UPSLOPE"
    );

    // Telemetri birim etiketi dp < 500 için ΔP 35 hPa olmalı, P_üst 35 hPa yazmamalı
    const verticalAttr = antalyaBundle.hybrid.attributions.find((a) =>
      a.parameter.includes("Z_base Dikey Profil")
    );
    expect(verticalAttr).toBeDefined();
    expect(verticalAttr?.weightsLabel).toContain("ΔP 35 hPa");
    expect(verticalAttr?.weightsLabel).not.toContain("P_üst 35 hPa");

    // Karşılaştırma: mutlak basınçlı yüksek plato ili (Erzurum TR-25, dp=700 >= 500) P_üst 700 hPa etiketini korur
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        singleModelTempC: 2.0,
        hybridModelTempC: 2.0,
        elevationM: 1895
      })
    );
    const erzurumBundle = await fetchWeatherBundle({
      id: "erzurum-tr",
      name: "Erzurum",
      country: "Türkiye",
      provinceCode: "TR-25",
      lat: 39.9058,
      lon: 41.2544,
      elevation: 1895
    });
    const erzurumVertAttr = erzurumBundle.hybrid.attributions.find((a) =>
      a.parameter.includes("Z_base Dikey Profil")
    );
    expect(erzurumVertAttr?.weightsLabel).toContain("P_üst 700 hPa");
  });

  it("3. Tekil hybridFailed (Ensemble 200 OK iken) ve <4 Model Anti-Downgrade Koruması (RAM + L3 Disk)", async () => {
    const nowUtcMs = Date.now();
    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;

    // 1) Sağlıklı 8-model + ensemble koşusu (11.0°C)
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        singleModelTempC: 11.0,
        hybridModelTempC: 11.0,
        elevationM: 891
      })
    );
    const calibrated = await fetchWeatherBundle(ankara);
    expect(calibrated.freshness?.status).toBe("live");
    expect(calibrated.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);

    // 2) TTL dolduktan sonra YALNIZCA hybridUrl HTTP 503 döner; forecastUrl +6.0°C sapmalı (17.0°C) ve ensembleUrl 200 OK!
    expireWeatherRuntimeCachesForTests();
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        failHybridOnly: true,
        singleModelTempC: 17.0,
        hybridModelTempC: 11.0,
        elevationM: 891
      })
    );

    // elevation alanı tanımsız (undefined) gelen sorguda da effectiveLocForMem ({ ...location, elevation: cityElevationM }) ile RAM eşleşmesi korunur
    const protectedFromRam = await fetchWeatherBundle({
      ...ankara,
      elevation: undefined
    });
    expect(protectedFromRam.freshness?.status).toBe("degraded");
    expect(protectedFromRam.freshness?.sourceTier).toBe("memory-stale");
    expect(protectedFromRam.freshness?.degradedStreams).toContain("8-Model NWP Havuzu");
    expect(protectedFromRam.freshness?.degradedStreams).not.toContain("212-Üye Ensemble");
    expect(protectedFromRam.freshness?.staleReason).toBe(
      "8-model NWP havuzu geçici yanıt vermedi; önceki 8-model kalibreli koşu korundu"
    );
    expect(protectedFromRam.freshness?.modelsRespondedCount).toBe(1);
    expect(
      Math.abs(protectedFromRam.hourly[2].temperature - calibrated.hourly[2].temperature)
    ).toBeLessThan(0.5);

    // 3) RAM temizlendiğinde sağlıklı L3 Disk snapshot'ı gölgelenmeden devreye girer
    resetWeatherRuntimeCachesForTests();
    evictSnapshotMemoryForTests();

    const protectedFromDisk = await fetchWeatherBundle(ankara);
    expect(protectedFromDisk.freshness?.status).toBe("degraded");
    expect(protectedFromDisk.freshness?.sourceTier).toBe("disk-stale");
    expect(protectedFromDisk.freshness?.degradedStreams).toContain("8-Model NWP Havuzu");
    expect(protectedFromDisk.freshness?.degradedStreams).not.toContain("212-Üye Ensemble");
    expect(protectedFromDisk.freshness?.staleReason).toBe(
      "8-model NWP havuzu geçici yanıt vermedi; önceki 8-model kalibreli koşu korundu"
    );
    expect(
      Math.abs(protectedFromDisk.hourly[2].temperature - calibrated.hourly[2].temperature)
    ).toBeLessThan(0.5);

    // 4) Eksik model (<4 model, örn. 2 model) yanıtında da Anti-Downgrade Guard koruma sağlar
    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        activeHybridModelCount: 2,
        singleModelTempC: 17.5,
        hybridModelTempC: 17.5,
        elevationM: 891
      })
    );
    const protectedPartialModels = await fetchWeatherBundle(ankara);
    expect(protectedPartialModels.freshness?.status).toBe("degraded");
    expect(protectedPartialModels.freshness?.degradedStreams).toEqual([
      "8-Model NWP Havuzu (<4 Model)"
    ]);
    expect(protectedPartialModels.freshness?.staleReason).toBe(
      "Çoklu model havuzu eksik yanıt verdi; önceki 8-model kalibreli koşu korundu"
    );
    expect(protectedPartialModels.freshness?.modelsRespondedCount).toBe(2);
    expect(
      Math.abs(
        protectedPartialModels.hourly[2].temperature - calibrated.hourly[2].temperature
      )
    ).toBeLessThan(0.5);
  });

  it("4. Sağlıksız/Süresi Dolmuş memPrior -> Sağlıklı diskPrior Gölgeleme Düzeltmesi Testi", async () => {
    const istanbul = PRESET_CITIES.find((c) => c.id === "istanbul-tr")!;

    // Senaryo 4A: RAM'de <4 modelli (2 model) sağlıksız kayıt varken diskte sağlıklı 8-model kayıt bulunması
    const baseNowMs = Date.now();
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: baseNowMs,
        singleModelTempC: 11.5,
        hybridModelTempC: 11.5,
        elevationM: 48
      })
    );
    const healthyReference = await fetchWeatherBundle(istanbul);
    expect(healthyReference.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);

    // Önce RAM ve Diski temizle; soğuk başlangıçta 2 modelli (18.5°C) eksik yanıt ile yalnızca RAM'i doldur
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    cleanupTempFiles();

    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: baseNowMs,
        activeHybridModelCount: 2,
        singleModelTempC: 18.5,
        hybridModelTempC: 18.5,
        elevationM: 48
      })
    );
    const unhealthyRamRun = await fetchWeatherBundle(istanbul);
    expect(unhealthyRamRun.hybrid.activeModels).toHaveLength(2);

    // Diske sağlıklı (<= 3 saat, >= 8 model) 11.5°C kaydını yaz; RAM'de hâlâ 2 modelli sağlıksız memPrior duruyor!
    saveWeatherSnapshotToDisk(healthyReference, baseNowMs - 15 * 60 * 1000, true, {
      provinceCode: "TR-34",
      elevationM: healthyReference.location.elevation,
      id: istanbul.id
    });

    expireWeatherRuntimeCachesForTests();
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: baseNowMs,
        failHybridOnly: true,
        singleModelTempC: 19.5,
        elevationM: 48
      })
    );

    const rescuedFromUnhealthyMem = await fetchWeatherBundle(istanbul);
    expect(rescuedFromUnhealthyMem.freshness?.status).toBe("degraded");
    expect(rescuedFromUnhealthyMem.freshness?.sourceTier).toBe("disk-stale");
    expect(
      Math.abs(
        rescuedFromUnhealthyMem.hourly[2].temperature -
          healthyReference.hourly[2].temperature
      )
    ).toBeLessThan(0.5);

    // Senaryo 4B: RAM'de süresi dolmuş (> 3 saat) kayıt varken diskte taze (20 dk önce) sağlıklı 8-model kayıt bulunması
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    cleanupTempFiles();

    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T08:00:00.000Z");
    const t1 = t0 + (3 * 60 + 25) * 60 * 1000;
    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;

    // t1 - 20 dk için sağlıklı 8-model referans paketini üret (13.0°C) ve tüm önbellekleri sıfırla
    vi.setSystemTime(t1 - 20 * 60 * 1000);
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: t1 - 20 * 60 * 1000,
        singleModelTempC: 13.0,
        hybridModelTempC: 13.0,
        elevationM: 891
      })
    );
    const freshHealthyAnkara = await fetchWeatherBundle(ankara);
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    cleanupTempFiles();

    // t0 anında Ankara için eski (8.0°C) kaydı RAM'e sok
    vi.setSystemTime(t0);
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: t0,
        singleModelTempC: 8.0,
        hybridModelTempC: 8.0,
        elevationM: 891
      })
    );
    await fetchWeatherBundle(ankara);

    // Saati t1'e (+3s 25dk) sar -> RAM'deki memPrior artık >3 saat (fakat 24s staleUntil içinde olduğu için döner!)
    // Diske ise t1 - 20 dk damgalı sağlıklı 13.0°C kaydını yaz
    vi.setSystemTime(t1);
    saveWeatherSnapshotToDisk(freshHealthyAnkara, t1 - 20 * 60 * 1000, true, {
      provinceCode: "TR-06",
      elevationM: freshHealthyAnkara.location.elevation,
      id: ankara.id
    });
    expireWeatherRuntimeCachesForTests();

    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: t1,
        failHybridOnly: true,
        singleModelTempC: 21.0,
        elevationM: 891
      })
    );

    const rescuedFromExpiredMem = await fetchWeatherBundle(ankara);
    expect(rescuedFromExpiredMem.freshness?.status).toBe("degraded");
    expect(rescuedFromExpiredMem.freshness?.sourceTier).toBe("disk-stale");
    expect(
      Math.abs(
        rescuedFromExpiredMem.hourly[2].temperature -
          freshHealthyAnkara.hourly[2].temperature
      )
    ).toBeLessThan(0.5);
  });

  it("5. L4 Defter (calibratedRuns) Zehirlenme Koruması Testi: tekil hybridFailed koşusu diskteki sağlıklı 8-model kilitlerini ezmez", async () => {
    const nowUtcMs = Date.parse("2026-12-02T10:00:00.000Z");
    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;

    // 1) Sağlıklı 8-model koşusu -> ledger.json içine calibratedRuns yazar
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        singleModelTempC: 11.0,
        hybridModelTempC: 11.0,
        elevationM: 891
      })
    );
    await fetchWeatherBundle(ankara);
    flushAllPendingLedgersSync();

    const beforeRaw = JSON.parse(fs.readFileSync(tmpLedgerPath, "utf8")) as {
      calibratedRuns: Record<string, Array<{ cycleId: string; hours: Record<string, { tempC: number }> }>>;
    };
    const locKeysBefore = Object.keys(beforeRaw.calibratedRuns);
    expect(locKeysBefore.length).toBeGreaterThan(0);
    const baselineCalibratedRuns = structuredClone(beforeRaw.calibratedRuns);

    // 2) RAM ve L3 snapshot temiz (soğuk başlangıç / >3 saat sonrası); aynı sinoptik döngüde +7°C sapmalı (18.0°C) tekil hybridFailed koşusu
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();

    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        failHybridOnly: true,
        singleModelTempC: 18.0,
        elevationM: 891
      })
    );
    const degradedColdRun = await fetchWeatherBundle(ankara);
    expect(degradedColdRun.freshness?.status).toBe("degraded");
    flushAllPendingLedgersSync();

    const afterRaw = JSON.parse(fs.readFileSync(tmpLedgerPath, "utf8")) as {
      calibratedRuns: Record<string, Array<{ cycleId: string; hours: Record<string, { tempC: number }> }>>;
    };
    expect(afterRaw.calibratedRuns).toEqual(baselineCalibratedRuns);
  });

  it("6. Bozuk Cold-Start Paketinin L3 Diske Yazılmama Testi: boş disk/RAM ile tekil hybridFailed veya <4 model koşusu diske yazılmaz", async () => {
    const nowUtcMs = Date.now();
    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;

    // 1) Boş disk/RAM + tekil hybridFailed (ensemble 200 OK)
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        failHybridOnly: true,
        singleModelTempC: 16.5,
        elevationM: 891
      })
    );
    const degradedBundle = await fetchWeatherBundle(ankara);
    expect(degradedBundle.freshness?.status).toBe("degraded");
    flushAllPendingSnapshotsSync();

    expect(
      getWeatherSnapshotFromDisk(ankara.lat, ankara.lon, Date.now(), {
        provinceCode: "TR-06",
        elevationM: 891,
        id: ankara.id
      })
    ).toBeNull();
    expect(fs.existsSync(tmpSnapshotPath)).toBe(false);

    // 2) Boş disk/RAM + eksik model (<4 model: 2 model) soğuk başlangıç koşusu da L3 diske yazılmaz
    resetWeatherRuntimeCachesForTests();
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs,
        activeHybridModelCount: 2,
        singleModelTempC: 16.5,
        hybridModelTempC: 16.5,
        elevationM: 891
      })
    );
    const twoModelColdBundle = await fetchWeatherBundle(ankara);
    expect(twoModelColdBundle.freshness?.status).toBe("live");
    flushAllPendingSnapshotsSync();

    expect(
      getWeatherSnapshotFromDisk(ankara.lat, ankara.lon, Date.now(), {
        provinceCode: "TR-06",
        elevationM: 891,
        id: ankara.id
      })
    ).toBeNull();
    expect(fs.existsSync(tmpSnapshotPath)).toBe(false);
  });

  it("7. Sıfır-Güven Ek Kalkanları: <4 model koşusu L4 calibratedRuns defterini ezmez ve >3s sağlıklı 8-model L2 RAM kaydı tekil hybridFailed ile silinmez", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.parse("2026-12-02T08:00:00.000Z");
    const tLater = t0 + (3 * 60 + 30) * 60 * 1000; // +3s 30dk (>3s Anti-Downgrade, <24s staleUntil)
    const ankara = PRESET_CITIES.find((c) => c.id === "ankara-tr")!;

    // 1) t0 anında sağlıklı 8-model koşusu (11.0°C) -> L2 RAM + L4 ledger doldur
    vi.setSystemTime(t0);
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: t0,
        singleModelTempC: 11.0,
        hybridModelTempC: 11.0,
        elevationM: 891
      })
    );
    const baseline = await fetchWeatherBundle(ankara);
    expect(baseline.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);
    flushAllPendingLedgersSync();
    const ledgerBefore = JSON.parse(fs.readFileSync(tmpLedgerPath, "utf8")) as {
      calibratedRuns: Record<string, unknown>;
    };

    // 2) Diski sil (sadece L2 RAM'de 3.5s eski sağlıklı 8-model kayıt kalsın), +3s 30dk'da 2 modelli (+8°C sapmalı) koşu yap
    resetSnapshotStoreForTests();
    cleanupTempFiles();
    // Ledger'ı geri yazıp 2-model korumasını da aynı anda test et
    fs.writeFileSync(tmpLedgerPath, JSON.stringify(ledgerBefore), "utf8");
    resetStateLedgerForTests();
    fs.writeFileSync(tmpLedgerPath, JSON.stringify(ledgerBefore), "utf8");

    vi.setSystemTime(tLater);
    vi.stubGlobal(
      "fetch",
      buildFaz0MockFetch({
        nowUtcMs: tLater,
        activeHybridModelCount: 2,
        singleModelTempC: 19.0,
        hybridModelTempC: 19.0,
        elevationM: 891
      })
    );
    const twoModelRun = await fetchWeatherBundle(ankara);
    expect(twoModelRun.hybrid.activeModels).toHaveLength(2);
    flushAllPendingLedgersSync();

    // L4 calibratedRuns 2 modelli koşu tarafından ezilmemiş olmalı
    const ledgerAfter = JSON.parse(fs.readFileSync(tmpLedgerPath, "utf8")) as {
      calibratedRuns: Record<string, unknown>;
    };
    expect(ledgerAfter.calibratedRuns).toEqual(ledgerBefore.calibratedRuns);

    // 3) 2 dk sonra tam 503 kesintisi -> L2 RAM hâlâ 8-model sağlıklı baseline kaydını korumuş olmalı!
    vi.setSystemTime(tLater + 2 * 60 * 1000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service Unavailable", { status: 503 }))
    );
    const recoveredFromMem = await fetchWeatherBundle(ankara);
    expect(recoveredFromMem.freshness?.status).toBe("stale");
    expect(recoveredFromMem.freshness?.sourceTier).toBe("memory-stale");
    expect(recoveredFromMem.hybrid.activeModels.length).toBeGreaterThanOrEqual(8);
  });
});
