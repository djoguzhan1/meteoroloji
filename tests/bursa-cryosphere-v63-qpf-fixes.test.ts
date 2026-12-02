import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import SnowAndLightningObservatory from "../components/SnowAndLightningObservatory";
import {
  inspectBursaCryoLedgerSnapshot,
  resetBursaCryoLedgersForTests
} from "../lib/bursa-cryosphere-ledger";
import { evaluateBursaDualSeaDekAndSeederFeeder } from "../lib/bursa-cryosphere-physics";
import { predictBursaTrainedPrecip } from "../lib/bursa-trained-emos";
import {
  clearClientForecastSessionForTests,
  readCachedModelsBundleSync,
  readCachedWeatherBundleSync,
  writeCachedModelsBundle,
  writeCachedWeatherBundle
} from "../lib/client-forecast-cache";
import { fusePrecipitationPmqm as fuseEmosPmqm } from "../lib/emos-precip-fusion";
import { WMO_PRIOR_WEIGHTS } from "../lib/model-registry";
import { fusePrecipitationHour, fusePrecipitationPmqm } from "../lib/precip-engine";
import { runMgmL4HarvestBatch } from "../lib/prewarm-engine";
import {
  resetSnapshotStoreForTests,
  saveWeatherSnapshotToDisk
} from "../lib/snapshot-store";
import { resetStateLedgerForTests } from "../lib/state-ledger";
import { solveVerticalColumnPhysics } from "../lib/vertical-physics";
import { fetchWeatherBundle } from "../lib/weather";
import { ATMOS_STORAGE_KEYS, DEFAULT_LOCATION, type StorageLike } from "../lib/weather-client";
import type {
  BursaCryosphereSummary,
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  MultiModelBundle,
  SnowAndLightningObservatorySummary,
  WeatherBundle
} from "../lib/weather-types";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    }
  };
}

describe("ATMOS Cryosphere v6.3 — Root QPF/DEK, Cache Invalidation & UI Visibility Regression Suite", () => {
  it("1. Eliminates false-positive MARMARA_SEA_EFFECT_DEK on overland ENE winds (53°–70°) while preserving genuine open-Marmara Karayel DEK (295°–355°)", () => {
    for (const eneDir of [53, 62, 70]) {
      const eneRes = solveVerticalColumnPhysics({
        targetElevationM: 100,
        rawModelTemp2mC: 5.5,
        rawModelDew2mC: 4.5,
        rawModelPrecipMmHr: 0.7,
        rawModelVisibilityM: 9000,
        cloudCoverLowPct: 90,
        shortwaveRadiationWm2: 90,
        isNight: false,
        marmaraSstC: 13.5,
        uludagSlopePrecipMmHr: 2.8,
        levels: [
          { pressureHpa: 1000, geopotentialHeightM: 110, tempC: 5.8, relHumidityPct: 86, windSpeedKt: 12, windDirDeg: eneDir },
          { pressureHpa: 925, geopotentialHeightM: 760, tempC: 1.0, relHumidityPct: 84, windSpeedKt: 18, windDirDeg: eneDir },
          { pressureHpa: 850, geopotentialHeightM: 1440, tempC: -2.0, relHumidityPct: 80, windSpeedKt: 22, windDirDeg: eneDir },
          { pressureHpa: 700, geopotentialHeightM: 2980, tempC: -11.0, relHumidityPct: 72, windSpeedKt: 26, windDirDeg: eneDir }
        ]
      });
      expect(eneRes.activeMechanism).not.toBe("MARMARA_SEA_EFFECT_DEK");
      expect(eneRes.precipMultiplier).toBeLessThanOrEqual(1.22);
    }

    // Genuine open-Marmara Karayel across full 295°–355° corridor (300°, 315° Feb 2025, 320° Jan 2022, 325°)
    for (const karayelDir of [300, 315, 320, 325]) {
      const karayelRes = solveVerticalColumnPhysics({
        targetElevationM: 100,
        rawModelTemp2mC: 1.5,
        rawModelDew2mC: 0.8,
        rawModelPrecipMmHr: 1.4,
        rawModelVisibilityM: 6000,
        cloudCoverLowPct: 95,
        shortwaveRadiationWm2: 60,
        isNight: false,
        marmaraSstC: 10.5,
        marineUpwindPrecipMmHr: 2.2,
        levels: [
          { pressureHpa: 1000, geopotentialHeightM: 110, tempC: 1.8, relHumidityPct: 88, windSpeedKt: 16, windDirDeg: karayelDir },
          { pressureHpa: 925, geopotentialHeightM: 750, tempC: -3.5, relHumidityPct: 86, windSpeedKt: 22, windDirDeg: karayelDir },
          { pressureHpa: 850, geopotentialHeightM: 1420, tempC: -8.5, relHumidityPct: 82, windSpeedKt: 26, windDirDeg: karayelDir + 5 },
          { pressureHpa: 700, geopotentialHeightM: 2920, tempC: -16.5, relHumidityPct: 74, windSpeedKt: 30, windDirDeg: karayelDir + 10 }
        ]
      });
      expect(karayelRes.activeMechanism).toBe("MARMARA_SEA_EFFECT_DEK");
      expect(karayelRes.precipMultiplier).toBeGreaterThan(1.1);
      expect(karayelRes.precipMultiplier).toBeLessThanOrEqual(1.42);
    }

    // Weak open-Marmara wind (< 5.5 m/s ≈ 10.7 kt) must NOT trigger DEK
    const weakKarayel = solveVerticalColumnPhysics({
      targetElevationM: 100,
      rawModelTemp2mC: 1.5,
      rawModelDew2mC: 0.8,
      rawModelPrecipMmHr: 1.0,
      rawModelVisibilityM: 6000,
      cloudCoverLowPct: 90,
      shortwaveRadiationWm2: 60,
      isNight: false,
      marmaraSstC: 10.5,
      levels: [
        { pressureHpa: 1000, geopotentialHeightM: 110, tempC: 1.8, relHumidityPct: 88, windSpeedKt: 6, windDirDeg: 320 },
        { pressureHpa: 925, geopotentialHeightM: 750, tempC: -3.5, relHumidityPct: 86, windSpeedKt: 8, windDirDeg: 320 },
        { pressureHpa: 850, geopotentialHeightM: 1420, tempC: -8.5, relHumidityPct: 82, windSpeedKt: 10, windDirDeg: 325 },
        { pressureHpa: 700, geopotentialHeightM: 2920, tempC: -16.5, relHumidityPct: 74, windSpeedKt: 12, windDirDeg: 330 }
      ]
    });
    expect(weakKarayel.activeMechanism).not.toBe("MARMARA_SEA_EFFECT_DEK");
  });

  it("2. fusePrecipitationHour uses monotonic quantile (no inverted low-PoP tail spike) and outputs valid p75Mm <= p90Mm >= precipitationMm", () => {
    const skewedEns = [
      ...Array(70).fill(0),
      ...Array(20).fill(0.3),
      ...Array(10).fill(3.5)
    ];
    const lowPop = fusePrecipitationHour({
      detSnapshot: {
        ecmwfIfs: 0.2,
        ecmwfAifs: 0.2,
        icon: 0.1,
        ukmo: 0.2,
        meteofrance: 0.0,
        gfs: 0.4,
        gem: 0.1,
        jma: 0.1
      },
      detWeights: WMO_PRIOR_WEIGHTS.precipitation,
      ensembleMembersMm: skewedEns,
      rawPrecipFallbackMm: 0.2,
      rawPopFallbackPct: 28,
      leadHour: 24
    });

    // Old inverted matchedQ pushed 30% PoP to P85 (3.5 mm) — now stays cleanly anchored < 0.4 mm!
    expect(lowPop.precipitationMm).toBeLessThan(0.4);
    expect(lowPop.consensus.p75Mm).toBeDefined();
    expect(lowPop.consensus.p75Mm!).toBeLessThanOrEqual(lowPop.consensus.p90Mm!);
    expect(lowPop.consensus.p90Mm!).toBeGreaterThanOrEqual(lowPop.precipitationMm);
  });

  it("3. fusePrecipitationPmqm (both engines) prevents light-rain & Uludağ stencil inflation while preserving convective cores", () => {
    const lightRainArgs = {
      leadHours: 24,
      regime: "POYRAZ_KARAYEL_ADV" as const,
      modelPrecipMm: [
        { modelKey: "ecmwfIfs", precipMmHr: 0.4, weight: 0.25 },
        { modelKey: "ecmwfAifs", precipMmHr: 0.3, weight: 0.22 },
        { modelKey: "icon", precipMmHr: 0.5, weight: 0.18 },
        { modelKey: "ukmo", precipMmHr: 0.4, weight: 0.15 },
        { modelKey: "gfs", precipMmHr: 1.6, weight: 0.10 },
        { modelKey: "gem", precipMmHr: 1.4, weight: 0.10 }
      ],
      // Uludağ high-altitude nodes inflate top of 9-point stencil
      spatialNeighborhoodMm: [0.3, 0.4, 0.4, 0.5, 0.6, 1.8, 2.4, 3.2, 3.8],
      ensemblePopPct: 78,
      temp2mC: 5.5,
      relHumidityPct: 86,
      targetElevationM: 100
    };

    const resMain = fusePrecipitationPmqm(lightRainArgs);
    const resEmos = fuseEmosPmqm(lightRainArgs);
    expect(resMain.isWetHour).toBe(true);
    // Weighted mean is 0.60 mm/h; must stay realistic (< 0.85 mm/h), NOT jump to 1.4+ mm/h!
    expect(resMain.qpfMmHr).toBeLessThan(0.85);
    expect(resEmos.qpfMmHr).toBeCloseTo(resMain.qpfMmHr, 2);
    expect(resMain.qpfP90MmHr).toBeGreaterThanOrEqual(resMain.qpfMmHr);
  });

  it("4. predictBursaTrainedPrecip uses skill-weighted QPF instead of unweighted 2nd-wettest model (index 6/8)", () => {
    // High-skill models (IFS/AIFS/ICON/UKMO) agree on light 0.35-0.45 mm/h; low-weight GFS/GEM spike to 2.6-3.0 mm/h
    const res = predictBursaTrainedPrecip({
      leadHours: 18,
      precipSnapshot: {
        ecmwfIfs: 0.35,
        ecmwfAifs: 0.40,
        icon: 0.45,
        ukmo: 0.35,
        meteofrance: 0.40,
        gfs: 2.8,
        gem: 3.1,
        jma: 0.40
      },
      ensemblePopPct: 82,
      windowPrecipMediansMm: [0.4, 0.4, 0.4, 0.4, 0.4],
      windowMaxWetFrac: 0.88,
      temp2mC: 6.0
    });
    expect(res.isWet).toBe(true);
    // Old code picked unweighted sp[6] = 2.80 mm/h! Skill-weighted mean is ~0.71 mm/h.
    expect(res.qpfMmHr).toBeLessThan(1.0);
  });

  it("5. Client forecast cache rejects pre-v6.3 stale Bursa snapshots on live read while preserving forceStale offline fallback", () => {
    clearClientForecastSessionForTests();
    const storage = makeMemoryStorage();
    const nowMs = Date.parse("2026-12-02T12:00:00Z");

    const baseBundle = {
      location: { ...DEFAULT_LOCATION, provinceCode: "TR-16" },
      source: "hybrid-nwp-verified",
      fetchedAt: new Date(nowMs - 60_000).toISOString(),
      timezone: "Europe/Istanbul",
      utcOffsetSeconds: 10800,
      current: {
        time: "2026-12-02T15:00",
        temperature: 8.5,
        apparentTemperature: 7.0,
        humidity: 80,
        dewPoint: 5.2,
        pressure: 1018,
        cloudCover: 75,
        windSpeed: 12,
        windGusts: 20,
        windDirection: 60,
        precipitation: 0.4,
        weatherCode: 61,
        condition: "Hafif Yağmur",
        isDay: true,
        sunrise: "2026-12-02T08:05",
        sunset: "2026-12-02T17:38",
        uvIndex: 1
      },
      airQuality: {
        europeanAqi: 24,
        categoryIndex: 1,
        label: "İyi",
        dominantPollutant: "PM2.5",
        dominantValueText: "8 µg/m³",
        pm25: 8,
        pm10: 14,
        ozone: 32,
        no2: 12,
        so2: 4,
        dust: 2
      },
      hourly: [],
      daily: [],
      sounding: [],
      hourlySoundings: [],
      nativeConvective: { cape: 0, cin: 0, liftedIndex: 4, freezingLevelM: 1800 },
      cryosphere: { version: "6.2" } as unknown as BursaCryosphereSummary,
      hybrid: {
        activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo"],
        modelCount: 4,
        weightsLabel: "v6.2",
        sources: []
      }
    } as unknown as WeatherBundle;

    // Simulate legacy browser localStorage vault without schemaVersion / with v6.2 cryosphere
    storage.setItem(
      ATMOS_STORAGE_KEYS.bundleCache,
      JSON.stringify({
        version: 5,
        pinnedBursaEntry: {
          locKey: "TR-16|id:bursa-tr|40.23,29.01|z100",
          savedAtMs: nowMs - 60_000,
          bundle: baseBundle
        },
        pinnedBursaSubEntries: {},
        entries: {}
      })
    );

    // Live read MUST reject legacy pre-v6.3 Bursa cache!
    expect(readCachedWeatherBundleSync(DEFAULT_LOCATION, nowMs, { storage })).toBeNull();
    // Offline fallback (forceStale) MUST still work
    const offlineFallback = readCachedWeatherBundleSync(DEFAULT_LOCATION, nowMs, {
      storage,
      forceStale: true
    });
    expect(offlineFallback).not.toBeNull();

    // Fresh v6.3 bundle written via writeCachedWeatherBundle MUST be served cleanly
    const v63Bundle = {
      ...baseBundle,
      cryosphere: { version: "6.3" } as unknown as BursaCryosphereSummary
    } as WeatherBundle;
    writeCachedWeatherBundle(v63Bundle, nowMs, storage);
    const liveHit = readCachedWeatherBundleSync(DEFAULT_LOCATION, nowMs, { storage });
    expect(liveHit).not.toBeNull();
    expect(liveHit?.cryosphere?.version).toBe("6.3");
  });

  it("6. Bursa Mode-0 Observatory renders compact BURSA CRYOSPHERE v6.3 strip while non-Bursa provinces stay 100% blank (0% bleed)", () => {
    const calmSummary: SnowAndLightningObservatorySummary = {
      referenceElevationM: 100,
      soilTempNowC: 8.0,
      roadTempNowC: 8.5,
      hasAnySnow15d: false,
      hasAnySnow30d: false,
      nextSnowHourIso: null,
      nextSnowDateYmd: null,
      total15dAirSnowCm: 0,
      total15dGroundSnowCm: 0,
      total15dRoadSnowCm: 0,
      peak15dSnowpackCm: 0,
      lowest15dSnowLineM: 1850,
      dekStatus15d: "none",
      dekDeltaTSst850C: 8,
      maxIcingRisk48h: "none",
      maxBlowingSnow48h: "none",
      peak48hLightningProbPct: 0,
      peak168hLightningProbPct: 0,
      peak168hFlashesPerMin: 0,
      nextLightningHourIso: null,
      hasThundersnow168h: false,
      lightningRadar: {
        updatedAtIso: "2026-12-02T12:00:00Z",
        radarBacked: false,
        metarConfirmedTs: false,
        safetyLevel: "safe",
        safetyTitleTr: "Temiz",
        safetyDetailTr: "Risk yok",
        nearestCellKm: null,
        nearestBearingTr: null,
        approachingEtaMin: null,
        currentFlashesPerMin: 0,
        currentLpiJkg: 0,
        currentCgFractionPct: 0,
        isThundersnowNow: false,
        rings: [
          { ringKm: 15, labelTr: "0-15 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
          { ringKm: 40, labelTr: "15-40 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
          { ringKm: 100, labelTr: "40-100 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" }
        ],
        cells: []
      }
    };
    const calmDaily: DailyPoint[] = [
      {
        date: "2026-12-02",
        dayName: "Bugün",
        tempMax: 11,
        tempMin: 6,
        weatherCode: 61,
        condition: "Hafif Yağmur",
        precipSum: 3.2,
        precipP90: 4.8,
        precipProbabilityMax: 75,
        windSpeedMax: 18,
        uvIndexMax: 2,
        sunrise: "2026-12-02T08:05",
        sunset: "2026-12-02T17:38",
        airSnowSumCm: 0,
        groundSnowSumCm: 0,
        roadSnowSumCm: 0,
        maxSnowpackDepthCm: 0,
        snowProbMaxPct: 0
      }
    ];
    const calmHourly = [
      {
        time: "2026-12-02T15:00",
        hourLabel: "15:00",
        dayLabel: "Bugün",
        temperature: 9.0,
        apparentTemperature: 8.0,
        humidity: 82,
        dewPoint: 6.1,
        pressure: 1016,
        cloudCover: 85,
        windSpeed: 14,
        windGusts: 22,
        windDirection: 60,
        precipitation: 0.4,
        precipProbability: 70,
        precipPhase: "rain",
        weatherCode: 61,
        condition: "Hafif Yağmur",
        uvIndex: 1,
        precipConsensus: {
          agreeingModels: 6,
          totalModels: 8,
          minMm: 0.1,
          medianMm: 0.4,
          maxMm: 0.9,
          p10Mm: 0.1,
          p50Mm: 0.4,
          p75Mm: 0.6,
          p90Mm: 0.8
        }
      }
    ] as unknown as HourlyPoint[];
    const cryoV63: BursaCryosphereSummary = {
      version: "6.3",
      marmaraSstC: 13.4,
      westBlackSeaSstC: 12.1,
      tomography: {
        observedSnowLineM: 1750,
        hasActivePrecipBracket: true,
        confidence: "medium",
        method: "mgm_bracket",
        stationCountUsed: 14,
        maxRainElevationM: 1120,
        minSnowElevationM: 1877,
        snowpackStationIds: ["ULU_1877"]
      },
      radar2d: { available: true, sector: "NORTHERLY_DEK", currentDbz: 24, currentRateMmHr: 0.5 },
      l4Cryo: {
        scope: "canonical",
        precipBiasMultiplier: 0.92,
        precipBiasActive: true,
        snowLineBiasM: 0,
        snowLineBiasActive: false
      },
      diabatic: { diabaticSnowLineDropM: 80, sweFlipMm: null, rainToSnowFlipIso: null },
      quantumSnow: {
        matchedMemberCount: 212,
        horizon24h: { p10Cm: 0, p50Cm: 0, p90Cm: 0, probGe1CmPct: 0, probGe5CmPct: 0, probGe15CmPct: 0, probGe30CmPct: 0 },
        horizon72h: { p10Cm: 0, p50Cm: 0, p90Cm: 0, probGe1CmPct: 0, probGe5CmPct: 0, probGe15CmPct: 0, probGe30CmPct: 0 },
        horizon168h: { p10Cm: 0, p50Cm: 0, p90Cm: 0, probGe1CmPct: 0, probGe5CmPct: 0, probGe15CmPct: 0, probGe30CmPct: 0 },
        knifeEdge72h: { snowAtMinus05Cm: 0, snowAtBaseCm: 0, snowAtPlus05Cm: 0, deltaCmPerDegC: 0, isKnifeEdge: false },
        dominantCrystalHabit: { habit: "wet_aggregate", labelTr: "Islak Kar", typicalSlrRange: [6, 9] },
        maxWetSnowLoadKgM2: 0,
        wetSnowLoadRisk: "low",
        asphaltStickIso: null,
        asphaltStickLeadMinutes: null,
        uludagPowderScore: 55,
        uludagPowderLabelTr: "Orta Zirve Karı"
      },
      matrix22: [
        {
          id: "bursa-uludag-tr",
          districtKey: "uludag",
          nameTr: "Uludağ (Oteller / Zirve)",
          kind: "summit",
          subBasin: "SOUTH_ULUDAG_MOUNTAIN",
          elevationM: 1850,
          tempNowC: -1.2,
          wetBulbNowC: -1.5,
          precipNowMmHr: 0.9,
          radarDbzNow: 24,
          phaseNow: "snow",
          snow24hCm: 8.5,
          snow72hCm: 14.0,
          groundSnow72hCm: 12.0,
          snowLineNowM: 1650,
          roadIcingRisk: "high",
          dekTier: "none"
        }
      ]
    };

    // Bursa TR-16 with Cryosphere v6.3 shows compact telemetry strip even in Mode 0!
    const bursaHtml = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Bursa",
        location: { ...DEFAULT_LOCATION, provinceCode: "TR-16" },
        daily: calmDaily,
        hourly: calmHourly,
        summary: calmSummary,
        cryosphere: cryoV63,
        unit: "metric"
      })
    );
    expect(bursaHtml).toContain('data-testid="bursa-cryosphere-compact-strip"');
    expect(bursaHtml).toContain("BURSA CRYOSPHERE v6.3");
    expect(bursaHtml).toContain("13.4°");
    expect(bursaHtml).toContain("1 noktada kış/buz sinyali");

    // Non-Bursa province (TR-06 Ankara) stays 100% blank (0% bleed!)
    const ankaraLoc: GeoLocation = {
      id: "tr-06-ankara",
      name: "Ankara",
      admin1: "Ankara",
      country: "Türkiye",
      lat: 39.93,
      lon: 32.86,
      elevation: 890,
      provinceCode: "TR-06"
    };
    const ankaraHtml = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Ankara",
        location: ankaraLoc,
        daily: calmDaily,
        hourly: calmHourly,
        summary: calmSummary,
        cryosphere: cryoV63,
        unit: "metric"
      })
    );
    expect(ankaraHtml).toBe("");
  });

  it("7. Static source invariants: zero p90Mm-as-p75Mm bugs, canonical Bursa nominalHour0 proration, CDN TTLs & Track 2 L4 Cryo recording", () => {
    const weatherSrc = fs.readFileSync(path.join(process.cwd(), "lib", "weather.ts"), "utf8");
    const weatherRouteSrc = fs.readFileSync(
      path.join(process.cwd(), "app", "api", "weather", "route.ts"),
      "utf8"
    );
    const modelsRouteSrc = fs.readFileSync(
      path.join(process.cwd(), "app", "api", "models", "route.ts"),
      "utf8"
    );
    const prewarmSrc = fs.readFileSync(
      path.join(process.cwd(), "lib", "prewarm-engine.ts"),
      "utf8"
    );

    expect(weatherSrc).not.toContain("ensembleP75Mm: baseFusedPrecip.consensus.p90Mm");
    expect(weatherSrc).toContain(
      "if (dIdx === 0 && isBursaDomain && hasLiveTodayRain && hh === startLocalHour)"
    );
    expect(weatherSrc).toContain(
      '(!isBursaDomain || cloudDiskHit.bundle.cryosphere?.version === "6.3")'
    );
    expect(weatherSrc).toContain('cloudModelsHit.models.calibrationVersion === "6.3"');
    expect(weatherRouteSrc).toContain("public, s-maxage=60, stale-while-revalidate=120");
    expect(modelsRouteSrc).toContain("public, s-maxage=120, stale-while-revalidate=240");
    expect(prewarmSrc).toContain("recordBursaCryoPrecipSample(");
    expect(prewarmSrc).toContain("recordBursaCryoSnowLineSample(");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetBursaCryoLedgersForTests({ clearDisk: true });
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    delete process.env.ATMOS_DATA_DIR;
  });

  it("8. Track 2 runMgmL4HarvestBatch actively records canonical Bursa L4 Cryo precipitation sample from live MGM mesh vs L3 snapshot", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-v63-l4-cryo-"));
    process.env.ATMOS_DATA_DIR = tmpDir;
    resetBursaCryoLedgersForTests({ clearDisk: true });
    resetSnapshotStoreForTests();

    const harvestNowMs = Date.now();
    const utcHourKey =
      new Date(Math.floor(harvestNowMs / 3_600_000) * 3_600_000)
        .toISOString()
        .slice(0, 13) + ":00";
    const localHourIso =
      new Date(Math.floor(harvestNowMs / 3_600_000) * 3_600_000 + 10800 * 1000)
        .toISOString()
        .slice(0, 13) + ":00";
    const obsTimeIso = new Date(harvestNowMs - 5 * 60_000).toISOString();

    // Seed L3 cached Bursa bundle matching current local TRT hour
    const seededBundle = {
      location: { ...DEFAULT_LOCATION, provinceCode: "TR-16" },
      source: "hybrid-nwp-verified",
      fetchedAt: new Date(harvestNowMs - 60_000).toISOString(),
      timezone: "Europe/Istanbul",
      utcOffsetSeconds: 10800,
      current: {
        time: localHourIso,
        temperature: 6.4,
        apparentTemperature: 5.0,
        humidity: 86,
        dewPoint: 4.2,
        pressure: 1015,
        cloudCover: 90,
        windSpeed: 15,
        windGusts: 24,
        windDirection: 330,
        precipitation: 1.4,
        weatherCode: 61,
        condition: "Yağmur",
        isDay: true,
        sunrise: "2026-12-02T08:05",
        sunset: "2026-12-02T17:38",
        uvIndex: 1
      },
      airQuality: {
        europeanAqi: 20,
        categoryIndex: 1,
        label: "İyi",
        dominantPollutant: "PM2.5",
        dominantValueText: "6 µg/m³",
        pm25: 6,
        pm10: 10,
        ozone: 30,
        no2: 10,
        so2: 3,
        dust: 2
      },
      hourly: [
        {
          time: localHourIso,
          hourLabel: localHourIso.slice(11, 16),
          dayLabel: "Bugün",
          temperature: 6.4,
          apparentTemperature: 5.0,
          humidity: 86,
          dewPoint: 4.2,
          pressure: 1015,
          cloudCover: 90,
          windSpeed: 15,
          windGusts: 24,
          windDirection: 330,
          precipitation: 1.4,
          precipProbability: 82,
          precipPhase: "rain",
          snowLineElevationM: 1550,
          weatherCode: 61,
          condition: "Yağmur",
          uvIndex: 1,
          precipConsensus: {
            agreeingModels: 7,
            totalModels: 8,
            minMm: 0.6,
            medianMm: 1.3,
            maxMm: 2.2,
            p10Mm: 0.6,
            p50Mm: 1.3,
            p75Mm: 1.7,
            p90Mm: 2.1
          }
        }
      ],
      daily: [],
      sounding: [],
      hourlySoundings: [],
      nativeConvective: { cape: 0, cin: 0, liftedIndex: 4, freezingLevelM: 1750 },
      cryosphere: { version: "6.3" },
      hybrid: {
        activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo"],
        modelCount: 4,
        weightsLabel: "v6.3",
        sources: []
      }
    } as unknown as WeatherBundle;

    saveWeatherSnapshotToDisk(seededBundle, harvestNowMs, true, {
      provinceCode: "TR-16",
      elevationM: 100,
      id: "bursa-tr"
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("servis.mgm.gov.tr/web/sondurumlar")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 17116,
              veriZamani: obsTimeIso,
              sicaklik: 6.2,
              nem: 88,
              ruzgarHiz: 12,
              ruzgarYon: 330,
              denizeIndirgenmisBasinc: 1015.4,
              aktuelBasinc: 1003.2,
              yagis00Now: 2.1,
              yagis10Dk: 0.15,
              yagis1Saat: 0.9,
              yagis6Saat: 2.1,
              yagis24Saat: 2.1,
              gorus: 8000
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    const report = await runMgmL4HarvestBatch({
      batchSize: 1,
      batchIndex: 0,
      nowMs: harvestNowMs
    });

    expect(report.succeeded).toBe(1);
    const cryoSnap = inspectBursaCryoLedgerSnapshot("canonical");
    const recordedKey = `bursa-tr::${utcHourKey}`;
    expect(cryoSnap.precipSamples[recordedKey]).toBeDefined();
    expect(cryoSnap.precipSamples[recordedKey].predictedMmHr).toBeCloseTo(1.4, 2);
    expect(cryoSnap.precipSamples[recordedKey].gaugeMmHr).toBeCloseTo(0.9, 2);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("9. evaluateBursaDualSeaDekAndSeederFeeder blocks overland ENE (53°–70°) DEK while preserving open-Marmara Karayel (315°–325°)", () => {
    for (const eneDir of [53, 62, 70]) {
      const res = evaluateBursaDualSeaDekAndSeederFeeder({
        lat: 40.1885,
        lon: 29.061,
        elevationM: 100,
        subBasin: "CENTRAL_OVA_FOOTHILL",
        allowDek: true,
        wind850DirDeg: eneDir,
        wind850SpeedKt: 22,
        temp850C: -6.0,
        temp700C: -15.0,
        marmaraSstC: 13.5,
        westBlackSeaSstC: 12.0,
        rh850Pct: 82,
        basePrecipMmHr: 0.8
      });
      expect(res.dekTier).toBe("none");
      expect(res.dekPrecipMultiplier).toBe(1.0);
    }

    const karayel = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: 40.1885,
      lon: 29.061,
      elevationM: 100,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      allowDek: true,
      wind850DirDeg: 320,
      wind850SpeedKt: 24,
      temp850C: -8.5,
      temp700C: -16.0,
      marmaraSstC: 11.0,
      westBlackSeaSstC: 9.8,
      rh850Pct: 86,
      basePrecipMmHr: 1.4
    });
    expect(["strong", "extreme"]).toContain(karayel.dekTier);
    expect(karayel.dekPrecipMultiplier).toBeGreaterThan(1.2);
  });

  it("10. Track 2 runMgmL4HarvestBatch rejects null rain gauges, legacy v6.2 snapshots, and mismatched forecast hours, and undoes prior L4 bias", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-v63-l4-guards-"));
    process.env.ATMOS_DATA_DIR = tmpDir;
    resetBursaCryoLedgersForTests({ clearDisk: true });
    resetSnapshotStoreForTests();

    const harvestNowMs = Date.now();
    const utcHourKey =
      new Date(Math.floor(harvestNowMs / 3_600_000) * 3_600_000)
        .toISOString()
        .slice(0, 13) + ":00";
    const localHourIso =
      new Date(Math.floor(harvestNowMs / 3_600_000) * 3_600_000 + 10800 * 1000)
        .toISOString()
        .slice(0, 13) + ":00";
    const wrongHourIso =
      new Date(Math.floor(harvestNowMs / 3_600_000) * 3_600_000 + (10800 - 7200) * 1000)
        .toISOString()
        .slice(0, 13) + ":00";
    const obsTimeIso = new Date(harvestNowMs - 5 * 60_000).toISOString();

    const makeSeed = (version: "6.2" | "6.3", hourIso: string, precipMm: number, biasActive = false) =>
      ({
        location: { ...DEFAULT_LOCATION, provinceCode: "TR-16" },
        source: "hybrid-nwp-verified",
        fetchedAt: new Date(harvestNowMs - 60_000).toISOString(),
        timezone: "Europe/Istanbul",
        utcOffsetSeconds: 10800,
        current: { time: hourIso, temperature: 6.4, precipitation: precipMm },
        hourly: [
          {
            time: hourIso,
            hourLabel: hourIso.slice(11, 16),
            dayLabel: "Bugün",
            temperature: 6.4,
            humidity: 86,
            pressure: 1015,
            cloudCover: 90,
            windSpeed: 15,
            windDirection: 330,
            precipitation: precipMm,
            precipProbability: 82,
            snowLineElevationM: 1550
          }
        ],
        daily: [],
        sounding: [],
        hourlySoundings: [],
        cryosphere: {
          version,
          l4Cryo: {
            scope: "canonical",
            precipBiasMultiplier: biasActive ? 0.8 : 1.0,
            precipBiasActive: biasActive,
            snowLineBiasM: 0,
            snowLineBiasActive: false
          }
        },
        hybrid: { activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo"], modelCount: 4 }
      }) as unknown as WeatherBundle;

    let mgmPrecip1Hr: number = -9999;
    let mgmPrecip10Min: number = -9999;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("servis.mgm.gov.tr/web/sondurumlar")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 17116,
              veriZamani: obsTimeIso,
              sicaklik: 6.2,
              nem: 88,
              ruzgarHiz: 12,
              ruzgarYon: 330,
              denizeIndirgenmisBasinc: 1015.4,
              aktuelBasinc: 1003.2,
              yagis00Now: -9999,
              yagis10Dk: mgmPrecip10Min,
              yagis1Saat: mgmPrecip1Hr,
              yagis6Saat: -9999,
              yagis24Saat: -9999,
              gorus: 8000
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    // Case A: Missing rain sensor (-9999 -> null) MUST NOT coerce null to 0 mm/h!
    saveWeatherSnapshotToDisk(makeSeed("6.3", localHourIso, 1.6), harvestNowMs, true, {
      provinceCode: "TR-16",
      elevationM: 100,
      id: "bursa-tr"
    });
    await runMgmL4HarvestBatch({ batchSize: 1, batchIndex: 0, nowMs: harvestNowMs });
    expect(Object.keys(inspectBursaCryoLedgerSnapshot("canonical").precipSamples)).toHaveLength(0);

    // Case B: Legacy v6.2 L3 snapshot MUST be ignored even with valid rain gauge!
    mgmPrecip1Hr = 1.1;
    mgmPrecip10Min = 0.2;
    saveWeatherSnapshotToDisk(makeSeed("6.2", localHourIso, 2.5), harvestNowMs + 1000, true, {
      provinceCode: "TR-16",
      elevationM: 100,
      id: "bursa-tr"
    });
    await runMgmL4HarvestBatch({ batchSize: 1, batchIndex: 0, nowMs: harvestNowMs });
    expect(Object.keys(inspectBursaCryoLedgerSnapshot("canonical").precipSamples)).toHaveLength(0);

    // Case C: Mismatched-hour v6.3 snapshot MUST NOT fall back to hourly[0]!
    saveWeatherSnapshotToDisk(makeSeed("6.3", wrongHourIso, 2.5), harvestNowMs + 2000, true, {
      provinceCode: "TR-16",
      elevationM: 100,
      id: "bursa-tr"
    });
    await runMgmL4HarvestBatch({ batchSize: 1, batchIndex: 0, nowMs: harvestNowMs });
    expect(Object.keys(inspectBursaCryoLedgerSnapshot("canonical").precipSamples)).toHaveLength(0);

    // Case D: Valid v6.3 snapshot with active L4 bias 0.8x recovers pre-bias NWP (0.80 / 0.8 = 1.00 mm/h)
    saveWeatherSnapshotToDisk(makeSeed("6.3", localHourIso, 0.8, true), harvestNowMs + 3000, true, {
      provinceCode: "TR-16",
      elevationM: 100,
      id: "bursa-tr"
    });
    await runMgmL4HarvestBatch({ batchSize: 1, batchIndex: 0, nowMs: harvestNowMs });
    const snap = inspectBursaCryoLedgerSnapshot("canonical");
    const rec = snap.precipSamples[`bursa-tr::${utcHourKey}`];
    expect(rec).toBeDefined();
    expect(rec.gaugeMmHr).toBeCloseTo(1.1, 2);
    expect(rec.predictedMmHr).toBeCloseTo(1.0, 2);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("11. Client models cache rejects legacy and pre-v6.3 TR-16 entries on live read while serving v6.3 and preserving forceStale", () => {
    clearClientForecastSessionForTests();
    const storage = makeMemoryStorage();
    const nowMs = Date.parse("2026-12-02T12:00:00Z");

    const baseModels: MultiModelBundle = {
      fetchedAt: new Date(nowMs - 60_000).toISOString(),
      calibrationVersion: "6.2",
      lat: DEFAULT_LOCATION.lat,
      lon: DEFAULT_LOCATION.lon,
      id: DEFAULT_LOCATION.id,
      name: DEFAULT_LOCATION.name,
      provinceCode: "TR-16",
      elevation: 100,
      timezone: "Europe/Istanbul",
      utcOffsetSeconds: 10800,
      temp2m: [],
      temp850: [],
      precip: [],
      wind10m: [],
      summaries: []
    } as unknown as MultiModelBundle;

    // Legacy v6.2 calibrationVersion stamped under schemaVersion 6.3 MUST still be rejected on live read
    writeCachedModelsBundle(baseModels, nowMs, storage);
    expect(
      readCachedModelsBundleSync(DEFAULT_LOCATION.lat, DEFAULT_LOCATION.lon, nowMs, {
        storage,
        id: DEFAULT_LOCATION.id,
        provinceCode: "TR-16",
        elevation: 100
      })
    ).toBeNull();
    // forceStale offline fallback MUST still work
    expect(
      readCachedModelsBundleSync(DEFAULT_LOCATION.lat, DEFAULT_LOCATION.lon, nowMs, {
        storage,
        id: DEFAULT_LOCATION.id,
        provinceCode: "TR-16",
        elevation: 100,
        forceStale: true
      })
    ).not.toBeNull();

    // Fresh v6.3 models bundle MUST be served cleanly
    writeCachedModelsBundle({ ...baseModels, calibrationVersion: "6.3" }, nowMs, storage);
    const liveModels = readCachedModelsBundleSync(DEFAULT_LOCATION.lat, DEFAULT_LOCATION.lon, nowMs, {
      storage,
      id: DEFAULT_LOCATION.id,
      provinceCode: "TR-16",
      elevation: 100
    });
    expect(liveModels).not.toBeNull();
    expect(liveModels?.calibrationVersion).toBe("6.3");
  });

  it("12. E2E fetchWeatherBundle for canonical bursa-tr: isolates 17116 gauge from Uludağ Zirve, prorates nominalHour0, and enforces p90 >= precip on every hourly & daily row", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-v63-e2e-bursa-"));
    process.env.ATMOS_DATA_DIR = tmpDir;
    resetBursaCryoLedgersForTests({ clearDisk: true });
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();

    // Fixed time: 2026-12-02T11:30:00Z = 14:30 TRT (mid-hour -> 50% remainingHour0Fraction)
    const nowUtcMs = Date.parse("2026-12-02T11:30:00.000Z");
    vi.useFakeTimers({ now: nowUtcMs, shouldAdvanceTime: false });

    const utcOffsetSec = 10800;
    const localDayStartMs = Date.parse("2026-12-02T00:00:00.000Z"); // Local wall-clock 00:00
    const localHour0Ms = Date.parse("2026-12-02T14:00:00.000Z"); // 14:00 TRT
    const utcHour0Ms = Date.parse("2026-12-02T11:00:00.000Z"); // 11:00 UTC

    // Local hourly array starting from 00:00 TRT (384h = 16 days)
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

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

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
              merkezId: 91619,
              ilPlaka: 16,
              il: "Bursa",
              ilce: "Uludağ",
              enlem: 40.1075,
              boylam: 29.1292,
              yukseklik: 1877,
              sondurumIstNo: 17676,
              saatlikTahminIstNo: 17676,
              gunlukTahminIstNo: 91619
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("servis.mgm.gov.tr/web/sondurumlar")) {
        // Uludağ Zirve (1877m) is 1 min FRESHER (higher qcWeight!) with 24.5 mm mountain rain,
        // while Bursa Merkez 17116 (100m) has 2.1 mm! Bursa Merkez MUST use 2.1 mm, NEVER 24.5 mm!
        return new Response(
          JSON.stringify([
            {
              istNo: 17116,
              veriZamani: new Date(nowUtcMs - 6 * 60_000).toISOString(),
              sicaklik: 7.4,
              nem: 86,
              ruzgarHiz: 14,
              ruzgarYon: 62,
              denizeIndirgenmisBasinc: 1016.2,
              aktuelBasinc: 1004.0,
              yagis00Now: 2.1,
              yagis10Dk: 0.1,
              yagis1Saat: 0.6,
              yagis6Saat: 2.1,
              yagis24Saat: 2.1,
              gorus: 8000
            },
            {
              istNo: 17676,
              veriZamani: new Date(nowUtcMs - 2 * 60_000).toISOString(),
              sicaklik: -2.4,
              nem: 96,
              ruzgarHiz: 30,
              ruzgarYon: 62,
              denizeIndirgenmisBasinc: 1016.5,
              aktuelBasinc: 810.0,
              yagis00Now: 24.5,
              yagis10Dk: 0.9,
              yagis1Saat: 4.2,
              yagis6Saat: 18.0,
              yagis24Saat: 24.5,
              gorus: 1200
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Multi-model NWP forecast
      if (url.includes("api.open-meteo.com/v1/forecast") && url.includes("models=")) {
        const isGmt = url.includes("timezone=GMT");
        const tArr = isGmt ? utcTimes : localTimes;
        const pastPad = isGmt ? 72 : 14;
        const hourlyObj: Record<string, unknown> = { time: tArr };
        for (const m of modelIds) {
          hourlyObj[`temperature_2m_${m}`] = tArr.map(() => 7.5);
          hourlyObj[`dew_point_2m_${m}`] = tArr.map(() => 5.5);
          // Steady 0.6 mm/h across today afternoon (hours 0..3 from 14:00 TRT), dry afterwards
          hourlyObj[`precipitation_${m}`] = tArr.map((_, idx) => {
            const lead = idx - pastPad;
            return lead >= 0 && lead <= 3 ? 0.6 : 0;
          });
          hourlyObj[`snowfall_${m}`] = tArr.map(() => 0);
          hourlyObj[`weather_code_${m}`] = tArr.map((_, idx) => {
            const lead = idx - pastPad;
            return lead >= 0 && lead <= 3 ? 61 : 3;
          });
          hourlyObj[`wind_speed_10m_${m}`] = tArr.map(() => 14);
          hourlyObj[`wind_gusts_10m_${m}`] = tArr.map(() => 22);
          hourlyObj[`wind_direction_10m_${m}`] = tArr.map(() => 62);
          hourlyObj[`pressure_msl_${m}`] = tArr.map(() => 1016);
          hourlyObj[`cloud_cover_${m}`] = tArr.map(() => 88);
          hourlyObj[`shortwave_radiation_${m}`] = tArr.map(() => 90);
          hourlyObj[`temperature_850hPa_${m}`] = tArr.map(() => -1.5);
          hourlyObj[`cape_${m}`] = tArr.map(() => 20);
          hourlyObj[`lifted_index_${m}`] = tArr.map(() => 4);
        }
        return new Response(
          JSON.stringify({ utc_offset_seconds: isGmt ? 0 : utcOffsetSec, hourly: hourlyObj }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // Primary Open-Meteo single-model + minutely_15 (with a live 15-min burst exceeding NWP p90!)
      if (url.includes("api.open-meteo.com/v1/forecast")) {
        const hourlyObj: Record<string, unknown> = {
          time: localTimes,
          temperature_2m: localTimes.map(() => 7.5),
          apparent_temperature: localTimes.map(() => 6.2),
          relative_humidity_2m: localTimes.map(() => 86),
          dew_point_2m: localTimes.map(() => 5.5),
          pressure_msl: localTimes.map(() => 1016),
          cloud_cover: localTimes.map(() => 88),
          cloud_cover_low: localTimes.map(() => 85),
          shortwave_radiation: localTimes.map(() => 90),
          visibility: localTimes.map(() => 9000),
          uv_index: localTimes.map(() => 1),
          wind_speed_10m: localTimes.map(() => 14),
          wind_gusts_10m: localTimes.map(() => 22),
          wind_direction_10m: localTimes.map(() => 62),
          precipitation: localTimes.map((_, i) => (i >= 14 && i <= 17 ? 0.6 : 0)),
          precipitation_probability: localTimes.map((_, i) => (i >= 14 && i <= 17 ? 75 : 10)),
          rain: localTimes.map((_, i) => (i >= 14 && i <= 17 ? 0.6 : 0)),
          snowfall: localTimes.map(() => 0),
          weather_code: localTimes.map((_, i) => (i >= 14 && i <= 17 ? 61 : 3)),
          cape: localTimes.map(() => 20),
          lifted_index: localTimes.map(() => 4),
          convective_inhibition: localTimes.map(() => 0),
          freezing_level_height: localTimes.map(() => 1500),
          vertical_velocity_700hPa: localTimes.map(() => 0.02),
          snow_depth: localTimes.map(() => 0),
          soil_temperature_0cm: localTimes.map(() => 7.0)
        };
        for (const hpa of [1000, 925, 850, 700, 500, 400, 300]) {
          hourlyObj[`temperature_${hpa}hPa`] = localTimes.map(() =>
            hpa === 850 ? -1.5 : hpa === 925 ? 2.0 : 7.5 - (1000 - hpa) * 0.055
          );
          hourlyObj[`relative_humidity_${hpa}hPa`] = localTimes.map(() => 84);
          hourlyObj[`wind_speed_${hpa}hPa`] = localTimes.map(() => 18);
          hourlyObj[`wind_direction_${hpa}hPa`] = localTimes.map(() => 62);
          hourlyObj[`geopotential_height_${hpa}hPa`] = localTimes.map(() => (1000 - hpa) * 11 + 110);
        }

        // Inject a strong 15-min burst on hour 1 (15:00..15:45 = 4 * 0.55 = 2.2 mm) exceeding 0.6 mm NWP p90!
        const min15Precip = min15Times.map((_, idx) =>
          idx < 4 ? 0.15 : idx < 8 ? 0.55 : 0.1
        );

        return new Response(
          JSON.stringify({
            elevation: 100,
            timezone: "Europe/Istanbul",
            utc_offset_seconds: utcOffsetSec,
            current: {
              time: "2026-12-02T14:30",
              temperature_2m: 7.4,
              apparent_temperature: 6.1,
              relative_humidity_2m: 86,
              dew_point_2m: 5.5,
              pressure_msl: 1016,
              cloud_cover: 88,
              wind_speed_10m: 14,
              wind_gusts_10m: 22,
              wind_direction_10m: 62,
              precipitation: 0.6,
              rain: 0.6,
              snowfall: 0,
              weather_code: 61,
              is_day: 1
            },
            minutely_15: {
              time: min15Times,
              temperature_2m: min15Times.map(() => 7.4),
              precipitation: min15Precip,
              rain: min15Precip,
              snowfall: min15Times.map(() => 0),
              weather_code: min15Times.map(() => 61),
              wind_gusts_10m: min15Times.map(() => 22),
              lightning_potential: min15Times.map(() => 0),
              cape: min15Times.map(() => 20)
            },
            hourly: hourlyObj,
            daily: {
              time: dailyDates,
              temperature_2m_max: dailyDates.map(() => 9.5),
              temperature_2m_min: dailyDates.map(() => 5.5),
              precipitation_sum: dailyDates.map((_, d) => (d === 0 ? 4.5 : 0)),
              precipitation_probability_max: dailyDates.map((_, d) => (d === 0 ? 75 : 10)),
              wind_speed_10m_max: dailyDates.map(() => 18),
              uv_index_max: dailyDates.map(() => 1),
              weather_code: dailyDates.map((_, d) => (d === 0 ? 61 : 3)),
              sunrise: dailyDates.map((d) => `${d}T08:05`),
              sunset: dailyDates.map((d) => `${d}T17:38`)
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

    const bundle = await fetchWeatherBundle(DEFAULT_LOCATION, { forceFreshUpstream: true });

    expect(bundle.cryosphere?.version).toBe("6.3");
    // Uludağ Zirve 24.5 mm MUST NOT contaminate canonical Bursa Merkez daily[0].precipSum!
    // Expected: ~2.1 mm (17116 today00) + ~0.3 mm (remaining half of hour 0) + ~2.2 mm (hour 1 burst) + ~1.2 mm (h2+h3) < 10 mm!
    expect(bundle.daily[0].precipSum).toBeGreaterThanOrEqual(2.1);
    expect(bundle.daily[0].precipSum).toBeLessThan(10.0);

    // Zero hourly p90 < precipitation OR maxMm < p90Mm inversions anywhere!
    for (const h of bundle.hourly) {
      if (h.precipConsensus.p90Mm !== undefined) {
        expect(h.precipConsensus.p90Mm).toBeGreaterThanOrEqual(h.precipitation);
        expect(h.precipConsensus.maxMm).toBeGreaterThanOrEqual(h.precipConsensus.p90Mm);
        if (h.precipConsensus.p75Mm !== undefined) {
          expect(h.precipConsensus.p75Mm).toBeLessThanOrEqual(h.precipConsensus.p90Mm);
          expect(h.precipConsensus.p75Mm).toBeGreaterThanOrEqual(h.precipitation);
        }
      }
    }

    // Zero daily precipP90 < precipSum inversions anywhere across all 15 days!
    for (const d of bundle.daily) {
      if (d.precipP90 !== undefined) {
        expect(d.precipP90).toBeGreaterThanOrEqual(d.precipSum);
      }
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
