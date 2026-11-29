import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import CapeLabView from "../../components/CapeLabView";
import {
  buildCanonicalModelChartUrl,
  computeHorizonModelSummary,
  isSameModelTarget,
  shouldCommitModelResponse,
  stampModelsBundleIdentity
} from "../../components/ModelComparisonChart";
import SkewTCanvas, {
  resolveSkewTMarkerCollisions,
  resolveSkewTSurfaceClipping
} from "../../components/SkewTCanvas";
import { WeatherProvider } from "../../context/WeatherContext";
import {
  clearClientForecastSessionForTests,
  flushPendingClientCacheWritesSync,
  readCachedModelsBundleAsync,
  readCachedModelsBundleSync,
  writeCachedModelsBundle
} from "../../lib/client-forecast-cache";
import { CORE_MODEL_KEYS } from "../../lib/model-registry";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import type { ProvinceClientSummary, TrProvinceCode } from "../../lib/provinces/types";
import { resolveActiveTemporalView } from "../../lib/temporal-view";
import { analyzeConvectiveProfile } from "../../lib/thermo-cape";
import { formatElevation, formatPressure, type StorageLike } from "../../lib/weather-client";
import type {
  CoreModelKey,
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  MultiModelBundle,
  SoundingLevel,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    }
  };
}

function makeSynopticSoundingLevels(tempOffsetC = 0): SoundingLevel[] {
  return [
    {
      pressure: 1000,
      altitudeM: 135,
      temperature: 19 + tempOffsetC,
      dewPoint: 12 + tempOffsetC,
      humidity: 64,
      windSpeedKt: 10,
      windDirection: 175
    },
    {
      pressure: 950,
      altitudeM: 560,
      temperature: 16 + tempOffsetC,
      dewPoint: 10 + tempOffsetC,
      humidity: 67,
      windSpeedKt: 14,
      windDirection: 185
    },
    {
      pressure: 925,
      altitudeM: 785,
      temperature: 14.5 + tempOffsetC,
      dewPoint: 9 + tempOffsetC,
      humidity: 70,
      windSpeedKt: 18,
      windDirection: 195
    },
    {
      pressure: 850,
      altitudeM: 1495,
      temperature: 9.5 + tempOffsetC,
      dewPoint: 5 + tempOffsetC,
      humidity: 73,
      windSpeedKt: 24,
      windDirection: 215
    },
    {
      pressure: 700,
      altitudeM: 3075,
      temperature: -1.5 + tempOffsetC,
      dewPoint: -7.5 + tempOffsetC,
      humidity: 63,
      windSpeedKt: 36,
      windDirection: 235
    },
    {
      pressure: 500,
      altitudeM: 5660,
      temperature: -19.0 + tempOffsetC,
      dewPoint: -29.0 + tempOffsetC,
      humidity: 42,
      windSpeedKt: 54,
      windDirection: 255
    },
    {
      pressure: 400,
      altitudeM: 7280,
      temperature: -31.0 + tempOffsetC,
      dewPoint: -41.0 + tempOffsetC,
      humidity: 36,
      windSpeedKt: 66,
      windDirection: 262
    },
    {
      pressure: 300,
      altitudeM: 9260,
      temperature: -45.5 + tempOffsetC,
      dewPoint: -55.5 + tempOffsetC,
      humidity: 30,
      windSpeedKt: 78,
      windDirection: 270
    }
  ];
}

function makeSafeRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-11-29T12:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık Alan Güvenli",
    safetyDetailTr: "Aktif yıldırım hücresi yok.",
    nearestCellKm: null,
    nearestBearingTr: null,
    approachingEtaMin: null,
    currentFlashesPerMin: 0,
    currentLpiJkg: 0,
    currentCgFractionPct: 28,
    isThundersnowNow: false,
    rings: [
      {
        ringKm: 15,
        labelTr: "0–15 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 4,
        status: "clear"
      },
      {
        ringKm: 40,
        labelTr: "15–40 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 6,
        status: "clear"
      },
      {
        ringKm: 100,
        labelTr: "40–100 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 8,
        status: "clear"
      }
    ],
    cells: []
  };
}

function buildLabWeatherBundle(params: {
  location: GeoLocation;
  surfaceTempC: number;
  surfaceHumidity: number;
  mslpHpa?: number;
  tempOffsetC?: number;
  waterBodyLabelTr?: string | null;
  seaOrLakeTempC?: number | null;
  regimeLabel?: string;
  microclimateTags?: string[];
  precipMm?: number;
}): WeatherBundle {
  const {
    location,
    surfaceTempC,
    surfaceHumidity,
    mslpHpa = 1018,
    tempOffsetC = -4,
    waterBodyLabelTr = null,
    seaOrLakeTempC = null,
    regimeLabel = "Yüksek Plato Radyatif Soğuma",
    microclimateTags = ["Yüksek Rakım Sondajı", "Doğu Anadolu Platosu"],
    precipMm = 0.4
  } = params;

  const pc = (location.provinceCode ?? "TR-25") as TrProvinceCode;
  const levels = makeSynopticSoundingLevels(tempOffsetC);
  const hourlySoundings = Array.from({ length: 24 }, () => levels);

  const analysis0 = analyzeConvectiveProfile({
    surfaceTempC,
    surfaceHumidity,
    surfacePressureHpa: mslpHpa,
    elevationM: location.elevation ?? 0,
    surfaceWindSpeedKmh: 22,
    surfaceWindDirection: 210,
    levels
  });

  const startMs = Date.parse("2026-11-29T09:00:00Z");
  const hourly: HourlyPoint[] = Array.from({ length: 24 }, (_, idx) => {
    const localIso = new Date(startMs + (idx + 3) * 3_600_000)
      .toISOString()
      .slice(0, 16);
    return {
      time: localIso,
      hourLabel: localIso.slice(11, 16),
      dayLabel: idx < 12 ? "Bugün" : "Yarın",
      temperature: Number((surfaceTempC - idx * 0.15).toFixed(1)),
      apparentTemperature: Number((surfaceTempC - 2.2).toFixed(1)),
      humidity: surfaceHumidity,
      dewPoint: analysis0.surfaceDewPointC,
      pressure: mslpHpa,
      windSpeed: 22,
      windGusts: 34,
      windDirection: 210,
      cloudCover: 64,
      visibilityKm: 14,
      uvIndex: 2,
      precipitation: idx === 0 ? precipMm : 0,
      precipProbability: idx === 0 && precipMm > 0 ? 55 : 10,
      precipConsensus: {
        agreeingModels: idx === 0 && precipMm > 0 ? 6 : 0,
        totalModels: 8,
        minMm: 0,
        medianMm: idx === 0 ? precipMm : 0,
        maxMm: idx === 0 ? precipMm * 1.4 : 0
      },
      precipType: precipMm > 0 ? (surfaceTempC <= 1 ? "snow" : "rain") : "none",
      precipPhase: precipMm > 0 ? (surfaceTempC <= 1 ? "snow" : "rain") : "none",
      rainAccum: 0,
      snowAccum: 0,
      weatherCode: precipMm > 0 ? (surfaceTempC <= 1 ? 71 : 61) : 2,
      condition:
        precipMm > 0
          ? surfaceTempC <= 1
            ? "Hafif Kar"
            : "Hafif Yağmurlu"
          : "Parçalı Bulutlu",
      isStorm: false,
      stormScore: 14,
      lightningProbPct: 6,
      solarElevationDeg: 24,
      daylight: 0.72,
      cape: analysis0.cape,
      cin: analysis0.cin,
      liftedIndex: analysis0.liftedIndex,
      freezingLevelM: analysis0.freezingLevelM,
      temp850hPa: 4.5
    };
  });

  const daily: DailyPoint[] = [
    {
      date: "2026-11-29",
      dayName: "Bugün",
      tempMax: surfaceTempC + 2,
      tempMin: surfaceTempC - 5,
      weatherCode: 2,
      condition: "Parçalı Bulutlu",
      precipSum: precipMm,
      precipProbabilityMax: 55,
      windSpeedMax: 34,
      uvIndexMax: 2,
      sunrise: "2026-11-29T07:35",
      sunset: "2026-11-29T17:10"
    }
  ];

  const provinceSummary: ProvinceClientSummary = {
    provinceCode: pc,
    plateNumber: Number(pc.slice(3)),
    provinceName: location.admin1 ?? location.name,
    regionTr: "Anadolu",
    calibrationTier: pc === "TR-16" ? "TIER_0_BURSA" : "TIER_A_WMO",
    canonicalCenter: {
      lat: location.lat,
      lon: location.lon,
      elevationM: location.elevation ?? 0
    },
    cumulusStageId: "anadolu_platosu",
    activeWaterBodies:
      waterBodyLabelTr && seaOrLakeTempC !== null
        ? [
            {
              id: "local-water",
              labelTr: waterBodyLabelTr,
              kind: "lake",
              liveTempC: seaOrLakeTempC
            }
          ]
        : [],
    curatedSubLocations: [],
    mgmMeshStationCount: 14,
    metarIcaos:
      pc === "TR-25"
        ? ["LTCE"]
        : pc === "TR-38"
          ? ["LTAU"]
          : pc === "TR-16"
            ? ["LTBR"]
            : ["LTBJ"]
  } as unknown as ProvinceClientSummary;

  const snap = {
    ecmwfIfs: surfaceTempC,
    ecmwfAifs: surfaceTempC + 0.3,
    icon: surfaceTempC - 0.2,
    ukmo: surfaceTempC + 0.1,
    gfs: surfaceTempC - 0.4,
    meteofrance: surfaceTempC,
    gem: surfaceTempC + 0.2,
    jma: surfaceTempC - 0.1
  };

  return {
    location,
    provinceSummary,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: hourly[0].time,
      temperature: surfaceTempC,
      apparentTemperature: Number((surfaceTempC - 2.2).toFixed(1)),
      humidity: surfaceHumidity,
      dewPoint: analysis0.surfaceDewPointC,
      pressure: mslpHpa,
      pressureDelta3h: -0.4,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit barometre",
      windSpeed: 22,
      windGusts: 34,
      windDirection: 210,
      beaufort: { scale: 4, label: "Orta rüzgar" },
      cloudCover: 64,
      visibilityKm: 14,
      uvIndex: 2,
      uvLabel: "Düşük",
      precipitation: precipMm,
      precipProbability: precipMm > 0 ? 55 : 10,
      precipConsensus: hourly[0].precipConsensus,
      precipType: hourly[0].precipType,
      precipPhase: hourly[0].precipPhase,
      weatherCode: hourly[0].weatherCode,
      condition: hourly[0].condition,
      isStorm: false,
      stormScore: 14,
      isDay: true,
      solarElevationDeg: 24,
      daylight: 0.72,
      sunrise: "2026-11-29T07:35",
      sunset: "2026-11-29T17:10",
      temp850hPa: 4.5
    },
    airQuality: {
      europeanAqi: 20,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "6 µg/m³",
      pm25: 6,
      pm10: 12,
      ozone: 44,
      no2: 9,
      so2: 2,
      dust: 3
    },
    hourly,
    daily,
    sounding: levels,
    hourlySoundings,
    nativeConvective: {
      cape: analysis0.cape,
      cin: analysis0.cin,
      liftedIndex: analysis0.liftedIndex,
      freezingLevelM: analysis0.freezingLevelM
    },
    snowAndLightning: {
      referenceElevationM: location.elevation ?? 0,
      soilTempNowC: surfaceTempC - 0.5,
      roadTempNowC: surfaceTempC,
      hasAnySnow15d: surfaceTempC <= 2,
      hasAnySnow30d: surfaceTempC <= 2,
      nextSnowHourIso: null,
      nextSnowDateYmd: null,
      total15dAirSnowCm: 0,
      total15dGroundSnowCm: 0,
      total15dRoadSnowCm: 0,
      peak15dSnowpackCm: 0,
      lowest15dSnowLineM: null,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: "none",
      maxBlowingSnow48h: "none",
      lightningRadar: makeSafeRadar(),
      peak48hLightningProbPct: 6,
      peak168hLightningProbPct: 8,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      activeModels: ["ECMWF IFS", "ECMWF AIFS", "ICON", "GFS"],
      confidencePct: 91,
      tempSpreadC: 0.8,
      pressureSpreadHpa: 0.9,
      currentBreakdown: {
        temperature: snap,
        pressure: snap,
        windSpeed: snap,
        temp850hPa: snap,
        precipitation: snap
      },
      verification: {
        mode: "live-mgm-mesh",
        station: null,
        matchedHours: 24,
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon"
        },
        rows: []
      },
      attributions: [],
      engineMeta: {
        activeRegime: "HIGH_PLATEAU",
        activeRegimeLabel: regimeLabel,
        verticalMechanism: "Hipsometrik Sınır Tabakası",
        froudeNumber: 0.65,
        stabilityPct: 94,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "Kilitli",
        radarSummaryCode: "CLEAR",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        bursaTier1Online: 0,
        ltbrIsolated: true,
        provinceCode: pc,
        provinceName: location.admin1 ?? location.name,
        calibrationTier:
          pc === "TR-16" ? "BURSA_FROZEN_V5" : "TIER_A_EMPIRICAL_WMO",
        seaOrLakeTempC,
        waterBodyLabelTr,
        activeMicroclimateTags: microclimateTags
      }
    }
  };
}

function makeUnstampedServerModelsBundle(
  loc: Pick<GeoLocation, "lat" | "lon" | "elevation" | "provinceCode">,
  baseTemp2mC: number
): MultiModelBundle {
  const startMs = Date.parse("2026-11-29T09:00:00Z");
  const buildSeries = (val: number) =>
    Array.from({ length: 72 }, (_, h) => {
      const iso = new Date(startMs + (h + 3) * 3_600_000)
        .toISOString()
        .slice(0, 16);
      return {
        time: iso,
        hourLabel: iso.slice(11, 16),
        dayLabel: h < 12 ? "Bugün" : `G+${Math.floor(h / 24)}`,
        ecmwfIfs: val,
        ecmwfAifs: Number((val + 0.4).toFixed(1)),
        icon: Number((val - 0.3).toFixed(1)),
        ukmo: Number((val + 0.2).toFixed(1)),
        gfs: Number((val - 0.5).toFixed(1)),
        meteofrance: Number((val + 0.1).toFixed(1)),
        gem: Number((val + 0.3).toFixed(1)),
        jma: Number((val - 0.2).toFixed(1))
      };
    });

  const zeroMap = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, 2.4])
  ) as Record<CoreModelKey, number>;
  const min850Map = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, baseTemp2mC - 8])
  ) as Record<CoreModelKey, number | null>;

  // Dikkat: Sunucudan gelen ham pakette `id` ve `district` kasıtlı olarak YOKTUR (SK4-04 testi!)
  return {
    fetchedAt: "2026-11-29T09:00:00.000Z",
    lat: loc.lat,
    lon: loc.lon,
    elevation: loc.elevation,
    provinceCode: loc.provinceCode,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: "2026-11-29T09:00:00.000Z",
      cachedAtMs: Date.parse("2026-11-29T09:00:00.000Z"),
      ageSeconds: 10,
      modelsRespondedCount: 8
    },
    temp2m: buildSeries(baseTemp2mC),
    temp850: buildSeries(baseTemp2mC - 8),
    precip: buildSeries(0.1),
    wind10m: buildSeries(14),
    summary: {
      precip72h: zeroMap,
      precip168h: zeroMap,
      maxSpreadTemp2m: 0.9,
      min850hPa: min850Map
    }
  };
}

describe("FE-11 Dalga 5C + SK4-04: Modeller, Termodinamik CAPE Laboratuvarı ve Yüksek Rakım Skew-T Doğrulaması", () => {
  beforeEach(() => {
    clearClientForecastSessionForTests();
  });

  afterEach(() => {
    clearClientForecastSessionForTests();
  });

  it("1. (a) Kaynak-Metin Değişmezleri, İstemci Paketi Saflığı ve 11 Bursa Dosyası Dokunulmazlığı %100 korunur", () => {
    const immutability = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(immutability.ok).toBe(true);
    expect(immutability.checkedCount).toBe(11);
    expect(immutability.violations).toEqual([]);

    const capeLabSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/CapeLabView.tsx"),
      "utf-8"
    );
    const modelChartSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/ModelComparisonChart.tsx"),
      "utf-8"
    );
    const skewSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/SkewTCanvas.tsx"),
      "utf-8"
    );

    // Kırılması kesinlikle yasak readFileSync kaynak-metin kilitleri
    expect(capeLabSrc).toContain('unit === "imperial" ? "inHg" : "hPa"');
    expect(capeLabSrc).toContain('unit === "imperial" ? "ft" : "m"');
    expect(capeLabSrc).toContain('unit === "imperial" ? "32°F" : "0°C"');
    expect(capeLabSrc).toContain("formatLapseRate(analysis.lapseRate700500, unit)");
    expect(capeLabSrc).toContain("formatTempDelta(analysis.liftedIndex, unit");

    expect(skewSrc).toContain("new ResizeObserver");
    expect(skewSrc).toContain("touch-pan-y");
    expect(skewSrc).toContain('unit === "imperial" ? "inHg" : "hPa"');
    expect(skewSrc).toContain('unit === "imperial" ? "32°F" : "0°C"');
    expect(typeof resolveSkewTMarkerCollisions).toBe("function");

    expect(modelChartSrc).toContain("new ResizeObserver");
    expect(modelChartSrc).toContain("touch-pan-y");
    expect(typeof computeHorizonModelSummary).toBe("function");

    // SK4-04: ModelComparisonChart içinde yerel `function buildModelsApiUrl(` kopyası kalmamıştır
    expect(modelChartSrc).not.toContain("function buildModelsApiUrl(");
    expect(modelChartSrc).toContain("buildModelsApiUrl");

    // İstemci paketi saflığı (RED-05): sunucu modülleri kesinlikle import edilmemiştir
    const forbiddenImports = [
      /from\s+["']@\/lib\/provinces\/specs\//,
      /from\s+["']@\/lib\/provinces\/emos-weights/,
      /from\s+["']@\/lib\/provinces\/catalog-1102/,
      /from\s+["']@\/lib\/provinces\/mgm-national-live/,
      /from\s+["']@\/lib\/provinces\/registry/,
      /from\s+["']@\/lib\/weather["']/
    ];
    for (const [name, src] of [
      ["CapeLabView.tsx", capeLabSrc],
      ["ModelComparisonChart.tsx", modelChartSrc],
      ["SkewTCanvas.tsx", skewSrc]
    ] as const) {
      for (const pat of forbiddenImports) {
        expect(pat.test(src), `${name} içinde yasaklı import: ${pat.source}`).toBe(
          false
        );
      }
    }
  });

  it("2. (b) [SK4-04 KANITI] ModelComparisonChart kanonik URL'si id, district, elevation, pc taşır; Beyoğlu <-> Fatih önbellek zehirlenmesi ve eski epoch yarışı %100 engellenir", async () => {
    // İstanbul merkez (41.0082, 28.9784, 40 m) ile < 0.018° ve < 65 m yakınlıktaki iki komşu metropol ilçesi!
    const beyoglu: GeoLocation = {
      id: "tr-34-beyoglu",
      name: "Beyoğlu",
      district: "Beyoğlu",
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0225,
      lon: 28.9772,
      elevation: 68,
      timezone: "Europe/Istanbul"
    };

    const fatih: GeoLocation = {
      id: "tr-34-fatih",
      name: "Fatih",
      district: "Fatih",
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0162,
      lon: 28.9704,
      elevation: 55,
      timezone: "Europe/Istanbul"
    };

    // 1) Kanonik model URL doğrulaması: id, district, elevation, elev, pc, name, admin1, country, tz eksiksiz gider
    const beyogluUrl = buildCanonicalModelChartUrl(beyoglu);
    const beyogluQs = new URL(beyogluUrl, "https://atmos.local").searchParams;
    expect(beyogluUrl.startsWith("/api/models?")).toBe(true);
    expect(beyogluQs.get("id")).toBe("tr-34-beyoglu");
    expect(beyogluQs.get("district")).toBe("Beyoğlu");
    expect(beyogluQs.get("elevation")).toBe("68");
    expect(beyogluQs.get("elev")).toBe("68");
    expect(beyogluQs.get("pc")).toBe("TR-34");
    expect(beyogluQs.get("name")).toBe("Beyoğlu");
    expect(beyogluQs.get("admin1")).toBe("İstanbul");
    expect(beyogluQs.get("country")).toBe("Türkiye");
    expect(beyogluQs.get("tz")).toBe("Europe/Istanbul");

    const fatihUrl = buildCanonicalModelChartUrl(fatih);
    const fatihQs = new URL(fatihUrl, "https://atmos.local").searchParams;
    expect(fatihQs.get("id")).toBe("tr-34-fatih");
    expect(fatihQs.get("district")).toBe("Fatih");
    expect(fatihQs.get("elevation")).toBe("55");
    expect(fatihQs.get("pc")).toBe("TR-34");
    expect(fatihUrl).not.toBe(beyogluUrl);

    // 2) Damgalı önbellek izolasyonu: Beyoğlu verisi Fatih okumasına ASLA sızmaz!
    const storage = createMemoryStorage();
    const nowMs = Date.parse("2026-11-29T09:02:00.000Z");

    const rawBeyogluFromApi = makeUnstampedServerModelsBundle(beyoglu, 11.2);
    const stampedBeyoglu = stampModelsBundleIdentity(rawBeyogluFromApi, beyoglu);
    expect(stampedBeyoglu.id).toBe("tr-34-beyoglu");
    expect(stampedBeyoglu.district).toBe("Beyoğlu");
    expect(stampedBeyoglu.name).toBe("Beyoğlu");
    expect(stampedBeyoglu.admin1).toBe("İstanbul");
    expect(stampedBeyoglu.provinceCode).toBe("TR-34");
    expect(stampedBeyoglu.elevation).toBe(68);

    writeCachedModelsBundle(stampedBeyoglu, nowMs, storage);
    flushPendingClientCacheWritesSync();

    // Fatih sorgulandığında Beyoğlu önbelleği (< 0.018° ve < 65m olmasına rağmen!) kesinlikle reddedilir
    const fatihMissSync = readCachedModelsBundleSync(
      fatih.lat,
      fatih.lon,
      nowMs,
      {
        id: fatih.id,
        district: fatih.district,
        provinceCode: fatih.provinceCode,
        elevation: fatih.elevation,
        storage
      }
    );
    expect(fatihMissSync).toBeNull();
    expect(isSameModelTarget(stampedBeyoglu, fatih)).toBe(false);
    expect(isSameModelTarget(stampedBeyoglu, beyoglu)).toBe(true);

    const rawFatihFromApi = makeUnstampedServerModelsBundle(fatih, 14.9);
    const stampedFatih = stampModelsBundleIdentity(rawFatihFromApi, fatih);
    writeCachedModelsBundle(stampedFatih, nowMs + 1000, storage);
    flushPendingClientCacheWritesSync();

    const beyogluHit = await readCachedModelsBundleAsync(
      beyoglu.lat,
      beyoglu.lon,
      nowMs + 2000,
      {
        id: beyoglu.id,
        district: beyoglu.district,
        provinceCode: beyoglu.provinceCode,
        elevation: beyoglu.elevation,
        storage
      }
    );
    const fatihHit = await readCachedModelsBundleAsync(
      fatih.lat,
      fatih.lon,
      nowMs + 2000,
      {
        id: fatih.id,
        district: fatih.district,
        provinceCode: fatih.provinceCode,
        elevation: fatih.elevation,
        storage
      }
    );

    expect(beyogluHit).not.toBeNull();
    expect(fatihHit).not.toBeNull();
    expect(beyogluHit!.temp2m[0].ecmwfIfs).toBe(11.2);
    expect(fatihHit!.temp2m[0].ecmwfIfs).toBe(14.9);

    // 3) Epoch / AbortController yarış kilidi: konum Beyoğlu -> Fatih'e geçtiyse geciken Beyoğlu yanıtı reddedilir
    expect(
      shouldCommitModelResponse({
        aborted: false,
        requestSeq: 1,
        currentSeq: 1,
        requestEpochId: 4,
        currentEpochId: 5, // Epoch ilerledi!
        targetLocation: beyoglu,
        currentPropLocation: beyoglu,
        currentContextLocation: fatih,
        responseData: rawBeyogluFromApi
      })
    ).toBe(false);

    expect(
      shouldCommitModelResponse({
        aborted: true, // AbortController iptal etti!
        requestSeq: 2,
        currentSeq: 2,
        requestEpochId: 5,
        currentEpochId: 5,
        targetLocation: beyoglu,
        currentPropLocation: beyoglu,
        currentContextLocation: beyoglu,
        responseData: rawBeyogluFromApi
      })
    ).toBe(false);

    expect(
      shouldCommitModelResponse({
        aborted: false,
        requestSeq: 2,
        currentSeq: 2,
        requestEpochId: 5,
        currentEpochId: 5,
        targetLocation: beyoglu,
        currentPropLocation: fatih, // Prop konumu Fatih oldu!
        currentContextLocation: fatih,
        responseData: rawBeyogluFromApi
      })
    ).toBe(false);

    expect(
      shouldCommitModelResponse({
        aborted: false,
        requestSeq: 2,
        currentSeq: 2,
        requestEpochId: 5,
        currentEpochId: 5,
        targetLocation: fatih,
        currentPropLocation: fatih,
        currentContextLocation: fatih,
        responseData: rawFatihFromApi
      })
    ).toBe(true);
  });

  it("3. (c) Erzurum (1890 m), Erciyes (2215 m), Kars (1775 m) ve Van (1675 m) Yüksek Rakım Sondajı: CapeLabView SSR çıktısı (Mod · Yüksek Rakım) rozeti, dinamik shearTopPressureHpa, Hava sekmesi tutarlılığı, sıfır NaN ve sıfır Bursa/Uludağ sızıntısı üretir", () => {
    const highAltLocations: ReadonlyArray<{
      loc: GeoLocation;
      tempC: number;
      rh: number;
      waterLabel?: string | null;
      waterTempC?: number | null;
    }> = [
      {
        loc: {
          id: "tr-25-merkez",
          name: "Erzurum",
          admin1: "Erzurum",
          provinceCode: "TR-25",
          country: "Türkiye",
          countryCode: "TR",
          lat: 39.9058,
          lon: 41.2544,
          elevation: 1890,
          timezone: "Europe/Istanbul"
        },
        tempC: 3.2,
        rh: 74
      },
      {
        loc: {
          id: "tr-38-erciyes",
          name: "Erciyes Kayak Merkezi",
          district: "Melikgazi",
          admin1: "Kayseri",
          provinceCode: "TR-38",
          country: "Türkiye",
          countryCode: "TR",
          lat: 38.5417,
          lon: 35.5289,
          elevation: 2215,
          timezone: "Europe/Istanbul"
        },
        tempC: -1.8,
        rh: 82
      },
      {
        loc: {
          id: "tr-36-merkez",
          name: "Kars",
          admin1: "Kars",
          provinceCode: "TR-36",
          country: "Türkiye",
          countryCode: "TR",
          lat: 40.6013,
          lon: 43.0975,
          elevation: 1775,
          timezone: "Europe/Istanbul"
        },
        tempC: 1.4,
        rh: 78
      },
      {
        loc: {
          id: "tr-65-merkez",
          name: "Van",
          admin1: "Van",
          provinceCode: "TR-65",
          country: "Türkiye",
          countryCode: "TR",
          lat: 38.4942,
          lon: 43.38,
          elevation: 1675,
          timezone: "Europe/Istanbul"
        },
        tempC: 5.1,
        rh: 69,
        waterLabel: "Van Gölü",
        waterTempC: 9.8
      }
    ];

    for (const item of highAltLocations) {
      const bundle = buildLabWeatherBundle({
        location: item.loc,
        surfaceTempC: item.tempC,
        surfaceHumidity: item.rh,
        mslpHpa: 1019,
        tempOffsetC: -5,
        waterBodyLabelTr: item.waterLabel ?? null,
        seaOrLakeTempC: item.waterTempC ?? null
      });

      // React 19 uyumlu children prop sözleşmesi ile SSR render
      const html = renderToStaticMarkup(
        React.createElement(WeatherProvider, { 
          initialBundle: bundle,
          initialLocation: item.loc }, React.createElement(CapeLabView))
      );

      const directAnalysis = analyzeConvectiveProfile({
        surfaceTempC: bundle.current.temperature,
        surfaceHumidity: bundle.current.humidity,
        surfacePressureHpa: bundle.current.pressure,
        elevationM: item.loc.elevation ?? 0,
        surfaceWindSpeedKmh: bundle.current.windSpeed,
        surfaceWindDirection: bundle.current.windDirection,
        levels: bundle.sounding
      });

      expect(directAnalysis.isHighAltitudeModifiedIndex).toBe(true);
      expect(directAnalysis.shearTopPressureHpa).toBeLessThan(460);

      expect(html, `${item.loc.name} (Mod · Yüksek Rakım) rozeti içermeli`).toContain(
        "(Mod · Yüksek Rakım)"
      );
      expect(html).toContain("K-Index");
      expect(html).toContain("Total Totals");
      expect(html).toContain("Showalter");
      expect(html).toContain("850 hPa");
      expect(html).toContain("yüzey-tabanlı modifiye");

      // Dinamik 0-6 km Bulk Shear üst basıncı (sabit 500 hPa değil, ~350-405 hPa!)
      const expectedShearTopStr = formatPressure(
        directAnalysis.shearTopPressureHpa ?? 500,
        "metric"
      );
      expect(html).toContain(
        `${formatPressure(directAnalysis.surfacePressureHpa, "metric")} → ${expectedShearTopStr}`
      );
      expect(html).not.toContain(
        `${formatPressure(directAnalysis.surfacePressureHpa, "metric")} → ${formatPressure(500, "metric")}`
      );

      // Hava sekmesi (resolveActiveTemporalView) ile donma sınırı tutarlılığı
      const temporalView0 = resolveActiveTemporalView(bundle, 0);
      expect(html).toContain(
        formatElevation(temporalView0.telemetry.freezingLevelM, "metric")
      );

      if (item.waterLabel) {
        expect(html).toContain(item.waterLabel);
      }

      // Aktif konum adı, rakımı ve il kodu doğru gösterilir
      expect(html).toContain(item.loc.name);
      expect(html).toContain(item.loc.provinceCode!);
      expect(html).toContain(formatElevation(item.loc.elevation!, "metric"));

      // Sıfır NaN / Infinity ve sıfır Bursa / Uludağ / WMO 17116 / Marmara sızıntısı!
      expect(html).not.toContain("NaN");
      expect(html).not.toContain("Infinity");
      expect(html).not.toContain("undefined");
      expect(html).not.toMatch(/Bursa|Uludağ|Osmangazi|17116|LTBR|Marmara|TIER_0_BURSA/i);
    }

    // Alçak rakım kontrolü (İzmir 25 m, Psfc ~1012 hPa >= 860 hPa): (Mod) rozeti ÇIKMAZ ve kesme tavanı 500 hPa olur
    const izmirControlLoc: GeoLocation = {
      id: "tr-35-konak",
      name: "İzmir",
      district: "Konak",
      admin1: "İzmir",
      provinceCode: "TR-35",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.4237,
      lon: 27.1428,
      elevation: 25,
      timezone: "Europe/Istanbul"
    };
    const izmirBundle = buildLabWeatherBundle({
      location: izmirControlLoc,
      surfaceTempC: 17.5,
      surfaceHumidity: 68,
      mslpHpa: 1015,
      tempOffsetC: 2,
      waterBodyLabelTr: "Ege Denizi",
      seaOrLakeTempC: 18.4,
      regimeLabel: "Ege Kıyı Denizel Akışı",
      microclimateTags: ["Kıyı Sınır Tabakası"]
    });
    const izmirHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: izmirBundle,
        initialLocation: izmirControlLoc }, React.createElement(CapeLabView))
    );
    expect(izmirHtml).not.toContain("(Mod · Yüksek Rakım)");
    expect(izmirHtml).toContain(`→ ${formatPressure(500, "metric")}`);
    expect(izmirHtml).toContain("Ege Denizi");
    expect(izmirHtml).not.toMatch(/Bursa|Uludağ|17116|Marmara/i);
  });

  it("4. (c) SkewTCanvas Yüksek Rakım Yüzey Kesimi (surfaceP < 860 hPa: Uludağ 1850 m, Erzurum 1890 m, Erciyes 2215 m, Ovit 2640 m): yeraltı 1000/950/925/850 hPa izobarlarında sahte parsel çizilmez ve zemin etiketi irtifayla uyumludur", () => {
    for (const station of [
      { name: "Uludağ", elevationM: 1850, tempC: 4.5 },
      { name: "Erzurum", elevationM: 1890, tempC: 4.0 },
      { name: "Erciyes", elevationM: 2215, tempC: 0.5 },
      { name: "Ovit Dağı Geçidi", elevationM: 2640, tempC: -3.5 }
    ]) {
      const analysis = analyzeConvectiveProfile({
        surfaceTempC: station.tempC,
        surfaceHumidity: 76,
        surfacePressureHpa: 1018,
        elevationM: station.elevationM,
        surfaceWindSpeedKmh: 28,
        surfaceWindDirection: 225,
        levels: makeSynopticSoundingLevels(-4)
      });

      expect(analysis.surfacePressureHpa).toBeLessThan(860);

      // Kötücül/kirli girdi testi: parsel ve çevre profillerine kasıtlı olarak yeraltı 1000/950/925/850 hPa noktaları enjekte etsek bile
      // SkewTCanvas kesim motoru bunları %100 süzüp sfcP sınırında kırpmalıdır!
      const pollutedAnalysis = {
        ...analysis,
        envProfile: [
          {
            pressure: 1000,
            altitudeM: 120,
            envTempC: 18,
            envDewPointC: 12,
            envTvC: 19.2
          },
          {
            pressure: 925,
            altitudeM: 780,
            envTempC: 13,
            envDewPointC: 8,
            envTvC: 14.0
          },
          ...analysis.envProfile
        ],
        parcels: {
          ...analysis.parcels,
          sb: {
            ...analysis.parcels.sb,
            parcelProfile: [
              {
                pressure: 1000,
                envTempC: 18,
                envDewPointC: 12,
                parcelTempC: 20,
                envTvK: 292.35,
                parcelTvK: 294.5,
                envTvC: 19.2,
                parcelTvC: 21.35
              },
              {
                pressure: 950,
                envTempC: 15,
                envDewPointC: 10,
                parcelTempC: 16,
                envTvK: 289.2,
                parcelTvK: 290.4,
                envTvC: 16.05,
                parcelTvC: 17.25
              },
              {
                pressure: 925,
                envTempC: 13,
                envDewPointC: 8,
                parcelTempC: 14,
                envTvK: 287.15,
                parcelTvK: 288.2,
                envTvC: 14.0,
                parcelTvC: 15.05
              },
              ...analysis.parcels.sb.parcelProfile
            ]
          }
        }
      };

      const clipped = resolveSkewTSurfaceClipping(pollutedAnalysis, "sb", "metric");

      // Yeraltındaki 1000, 950, 925, 850 hPa izobarları görünür izobarlarda kesinlikle yoktur
      expect(clipped.visibleIsobars).not.toContain(1000);
      expect(clipped.visibleIsobars).not.toContain(950);
      expect(clipped.visibleIsobars).not.toContain(925);
      expect(clipped.visibleIsobars).not.toContain(850);
      for (const isoP of clipped.visibleIsobars) {
        expect(isoP).toBeLessThan(clipped.sfcP);
      }

      // Parsel ve çevre eğrisinde zemin basıncının altında (p > sfcP) TEK BİR NOKTA BİLE olamaz
      expect(clipped.clippedParcelProfile.length).toBeGreaterThanOrEqual(2);
      for (const pt of clipped.clippedParcelProfile) {
        expect(pt.pressure).toBeLessThanOrEqual(clipped.sfcP + 0.05);
      }
      for (const pt of clipped.clippedEnvProfile) {
        expect(pt.pressure).toBeLessThanOrEqual(clipped.sfcP + 0.05);
      }

      // Zemin etiketi istasyon basıncı ve irtifasıyla tam uyumludur
      expect(clipped.groundBannerLabel).toContain(
        formatPressure(clipped.sfcP, "metric")
      );
      expect(clipped.groundBannerLabel).toContain(
        formatElevation(station.elevationM, "metric")
      );

      // SkewTCanvas SSR çıktısı zemin basıncı ve istasyon rakımını doğru gösterir, NaN üretmez
      const skewSsr = renderToStaticMarkup(
        React.createElement(SkewTCanvas, {
          analysis,
          parcelMode: "mu",
          unit: "metric"
        })
      );
      expect(skewSsr).toContain(formatPressure(analysis.surfacePressureHpa, "metric"));
      expect(skewSsr).toContain(`(${station.elevationM} m)`);
      expect(skewSsr).toContain("touch-pan-y");
      expect(skewSsr).not.toContain("NaN");
    }
  });
});
