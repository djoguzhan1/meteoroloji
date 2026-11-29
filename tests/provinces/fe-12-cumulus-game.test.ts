import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => "/play"
}));

import CumulusGameView, {
  TR_PROVINCE_CUMULUS_STAGE_MAP,
  buildLiveThermodynamicBriefing,
  isBundleMatchedToActiveLocation,
  resolveAutoCumulusStageId,
  resolveHudStageDisplayName
} from "../../components/CumulusGameView";
import { WeatherProvider } from "../../context/WeatherContext";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import type {
  ClimateRegionKey,
  ProvinceClientSummary,
  TrProvinceCode
} from "../../lib/provinces/types";
import { resolveActiveTemporalView } from "../../lib/temporal-view";
import type {
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  SoundingLevel,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function makeSafeLightningRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-11-29T12:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık Alan Güvenli",
    safetyDetailTr: "Yakın çevrede aktif yıldırım saptanmadı.",
    nearestCellKm: null,
    nearestBearingTr: null,
    approachingEtaMin: null,
    currentFlashesPerMin: 0,
    currentLpiJkg: 0,
    currentCgFractionPct: 25,
    isThundersnowNow: false,
    rings: [
      {
        ringKm: 15,
        labelTr: "0–15 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 5,
        status: "clear"
      },
      {
        ringKm: 40,
        labelTr: "15–40 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 8,
        status: "clear"
      },
      {
        ringKm: 100,
        labelTr: "40–100 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 10,
        status: "clear"
      }
    ],
    cells: []
  };
}

function buildSoundingProfile(
  surfaceTempC: number,
  surfaceDewC: number,
  surfaceElevM: number
): SoundingLevel[] {
  const pSurf =
    surfaceElevM >= 2000 ? 775 : surfaceElevM >= 1500 ? 820 : 1010;
  return [
    {
      pressure: pSurf,
      altitudeM: surfaceElevM,
      temperature: surfaceTempC,
      dewPoint: surfaceDewC,
      humidity: 78,
      windSpeedKt: 14,
      windDirection: 315
    },
    {
      pressure: 700,
      altitudeM: Math.max(surfaceElevM + 650, 3010),
      temperature: surfaceTempC - 9.0,
      dewPoint: surfaceDewC - 10.5,
      humidity: 72,
      windSpeedKt: 26,
      windDirection: 300
    },
    {
      pressure: 500,
      altitudeM: 5580,
      temperature: surfaceTempC - 24.5,
      dewPoint: surfaceDewC - 29.0,
      humidity: 52,
      windSpeedKt: 42,
      windDirection: 285
    }
  ];
}

interface CumulusFixtureParams {
  location: GeoLocation;
  climateRegion?: ClimateRegionKey;
  cumulusStageId?: ProvinceClientSummary["cumulusStageId"];
  temperatureC: number;
  dewPointC: number;
  humidityPct: number;
  pressureHpa: number;
  windSpeedKmh: number;
  windDirectionDeg: number;
  capeJkg: number;
  freezingLevelM: number;
  snowLineM: number | null;
  precipMmHr: number;
  precipProbPct: number;
  airSnowProbPct?: number;
  snowpackDepthCm?: number;
  temp850hPa?: number;
}

function buildCumulusWeatherBundle(params: CumulusFixtureParams): WeatherBundle {
  const {
    location,
    climateRegion = "KARADENIZ",
    cumulusStageId = "marmara",
    temperatureC,
    dewPointC,
    humidityPct,
    pressureHpa,
    windSpeedKmh,
    windDirectionDeg,
    capeJkg,
    freezingLevelM,
    snowLineM,
    precipMmHr,
    precipProbPct,
    airSnowProbPct = 0,
    snowpackDepthCm = 0,
    temp850hPa = 2.0
  } = params;

  const provCode = location.provinceCode;
  const isTr = Boolean(provCode && provCode.startsWith("TR-"));
  const plateNumber = isTr ? Number(provCode!.slice(3)) : 0;

  const provinceSummary: ProvinceClientSummary | null = isTr
    ? {
        provinceCode: provCode as TrProvinceCode,
        plateNumber,
        provinceName: location.admin1 ?? location.name,
        climateRegion,
        calibrationTier:
          provCode === "TR-16" ? "TIER_0_BURSA" : "TIER_A_WMO",
        canonicalCenter: {
          id: location.id,
          name: location.admin1 ?? location.name,
          stationLabel: `${location.admin1 ?? location.name} Merkez`,
          lat: location.lat,
          lon: location.lon,
          elevationM: location.elevation ?? 100
        },
        mgmMeshStationCount: 14,
        activeWaterBodies: [],
        cumulusStageId,
        curatedSubLocations: []
      }
    : null;

  const startMs = Date.parse("2026-11-29T09:00:00Z");
  const sounding = buildSoundingProfile(
    temperatureC,
    dewPointC,
    location.elevation ?? 100
  );

  const hourly: HourlyPoint[] = Array.from({ length: 12 }, (_, idx) => {
    const iso = new Date(startMs + idx * 3_600_000).toISOString().slice(0, 16);
    const stepDeltaT = idx === 0 ? 0 : idx * -0.5;
    const stepTemp = Number((temperatureC + stepDeltaT).toFixed(1));
    const stepDew = Number((dewPointC + stepDeltaT * 0.8).toFixed(1));
    const stepFreeze = Math.max(0, freezingLevelM - idx * 45);
    const stepSnowLine =
      snowLineM !== null ? Math.max(0, snowLineM - idx * 40) : null;
    const stepWind = windSpeedKmh + idx * 2;
    const stepCape = Math.max(0, capeJkg + idx * 25);
    const isSnow = stepTemp <= 1.2 && precipMmHr >= 0.1;

    return {
      time: iso,
      hourLabel: iso.slice(11, 16),
      dayLabel: "Bugün",
      temperature: stepTemp,
      apparentTemperature: stepTemp - 2,
      wetBulbC: Number(((stepTemp + stepDew) * 0.5).toFixed(1)),
      humidity: humidityPct,
      dewPoint: stepDew,
      pressure: pressureHpa - idx,
      windSpeed: stepWind,
      windGusts: stepWind + 12,
      windDirection: (windDirectionDeg + idx * 5) % 360,
      cloudCover: 84,
      visibilityKm: isSnow ? 3.2 : 12,
      uvIndex: 2,
      precipitation: precipMmHr,
      precipProbability: precipProbPct,
      precipConsensus: {
        agreeingModels: precipMmHr >= 0.1 ? 7 : 1,
        totalModels: 8,
        minMm: 0,
        medianMm: precipMmHr,
        maxMm: precipMmHr * 1.4
      },
      precipType: precipMmHr < 0.05 ? "none" : isSnow ? "snow" : "rain",
      precipPhase: precipMmHr < 0.05 ? "none" : isSnow ? "snow" : "rain",
      snowLineElevationM: stepSnowLine,
      wetBulbZeroM: Math.max(0, stepFreeze - 180),
      freezingLevelM: stepFreeze,
      rainAccum: isSnow ? 0 : precipMmHr,
      snowAccum: isSnow ? precipMmHr * 1.1 : 0,
      airSnowCm: isSnow ? Number((precipMmHr * 1.1).toFixed(1)) : 0,
      groundSnowCm: isSnow ? Number((precipMmHr * 0.85).toFixed(1)) : 0,
      roadSnowCm: isSnow ? Number((precipMmHr * 0.5).toFixed(1)) : 0,
      snowpackDepthCm,
      roadSnowDepthCm: 0,
      airSnowProbPct,
      snowSlr: isSnow ? 12 : 0,
      snowQualityTr: isSnow ? "Kuru Kar" : "Yok",
      icingRisk: stepTemp <= 0 ? "low" : "none",
      blowingSnowRisk: "none",
      dekStatus: "none",
      weatherCode: precipMmHr < 0.05 ? 2 : isSnow ? 73 : 61,
      condition:
        precipMmHr < 0.05
          ? "Parçalı Bulutlu"
          : isSnow
            ? "Kar Yağışlı"
            : "Yağmurlu",
      isStorm: stepCape >= 400,
      stormScore: stepCape >= 400 ? 52 : 18,
      lightningProbPct: stepCape >= 400 ? 38 : 6,
      lpiJkg: stepCape >= 400 ? 2.4 : 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 28,
      isThundersnow: false,
      solarElevationDeg: 28,
      daylight: 0.75,
      cape: stepCape,
      cin: -18,
      liftedIndex: -2.1,
      temp850hPa
    } as HourlyPoint;
  });

  const daily: DailyPoint[] = [
    {
      date: "2026-11-29",
      dayName: "Bugün",
      tempMin: temperatureC - 3,
      tempMax: temperatureC + 2,
      weatherCode: hourly[0].weatherCode,
      condition: hourly[0].condition,
      precipSum: precipMmHr * 6,
      precipProbabilityMax: precipProbPct,
      precipPhase: hourly[0].precipPhase,
      snowProbMaxPct: airSnowProbPct,
      airSnowSumCm: (hourly[0].airSnowCm ?? 0) * 4,
      groundSnowSumCm: (hourly[0].groundSnowCm ?? 0) * 4,
      roadSnowSumCm: (hourly[0].roadSnowCm ?? 0) * 4,
      maxSnowpackDepthCm: snowpackDepthCm,
      minSnowLineM: snowLineM,
      dekStatus: "none",
      icingRiskMax: temperatureC <= 0 ? "low" : "none",
      blowingSnowMax: "none",
      elevationSnowBands: [],
      windSpeedMax: windSpeedKmh + 10,
      uvIndexMax: 3,
      sunrise: "2026-11-29T07:45",
      sunset: "2026-11-29T17:25"
    }
  ];

  return {
    location: { ...location },
    provinceSummary,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: hourly[0].time,
      temperature: temperatureC,
      apparentTemperature: temperatureC - 2,
      wetBulbC: hourly[0].wetBulbC,
      humidity: humidityPct,
      dewPoint: dewPointC,
      pressure: pressureHpa,
      pressureDelta3h: -1.1,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "-1.1 hPa/3s",
      windSpeed: windSpeedKmh,
      windGusts: windSpeedKmh + 12,
      windDirection: windDirectionDeg,
      beaufort: { scale: 4, label: "Orta Rüzgâr" },
      cloudCover: 84,
      visibilityKm: hourly[0].visibilityKm,
      uvIndex: 2,
      uvLabel: "Düşük",
      precipitation: precipMmHr,
      precipProbability: precipProbPct,
      precipConsensus: hourly[0].precipConsensus,
      precipType: hourly[0].precipType,
      precipPhase: hourly[0].precipPhase,
      snowLineElevationM: snowLineM,
      airSnowCmHr: hourly[0].airSnowCm,
      groundSnowCmHr: hourly[0].groundSnowCm,
      roadSnowCmHr: hourly[0].roadSnowCm,
      snowpackDepthCm,
      snowSlr: hourly[0].snowSlr,
      snowQualityTr: hourly[0].snowQualityTr,
      weatherCode: hourly[0].weatherCode,
      condition: hourly[0].condition,
      isStorm: hourly[0].isStorm,
      stormScore: hourly[0].stormScore,
      isDay: true,
      solarElevationDeg: 28,
      daylight: 0.75,
      sunrise: "2026-11-29T07:45",
      sunset: "2026-11-29T17:25",
      temp850hPa
    },
    airQuality: {
      europeanAqi: 22,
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
    sounding,
    hourlySoundings: hourly.map((h) =>
      buildSoundingProfile(h.temperature, h.dewPoint, location.elevation ?? 100)
    ),
    nativeConvective: {
      cape: capeJkg,
      cin: -18,
      liftedIndex: -2.1,
      freezingLevelM
    },
    snowAndLightning: {
      referenceElevationM: location.elevation ?? 100,
      soilTempNowC: temperatureC + 0.5,
      roadTempNowC: temperatureC + 0.3,
      hasAnySnow15d: snowpackDepthCm > 0 || airSnowProbPct >= 20,
      hasAnySnow30d: snowpackDepthCm > 0 || airSnowProbPct >= 20,
      nextSnowHourIso: null,
      nextSnowDateYmd: null,
      total15dAirSnowCm: (hourly[0].airSnowCm ?? 0) * 4,
      total15dGroundSnowCm: (hourly[0].groundSnowCm ?? 0) * 4,
      total15dRoadSnowCm: (hourly[0].roadSnowCm ?? 0) * 4,
      peak15dSnowpackCm: snowpackDepthCm,
      lowest15dSnowLineM: snowLineM,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: temperatureC <= 0 ? "low" : "none",
      maxBlowingSnow48h: "none",
      lightningRadar: makeSafeLightningRadar(),
      peak48hLightningProbPct: 35,
      peak168hLightningProbPct: 40,
      peak168hFlashesPerMin: 1,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      activeModels: ["ecmwf_ifs025", "icon_eu", "gfs_global"],
      confidencePct: 91,
      tempSpreadC: 0.7,
      pressureSpreadHpa: 0.9,
      currentBreakdown: {
        temperature: {
          ecmwfIfs: temperatureC,
          ecmwfAifs: temperatureC,
          icon: temperatureC,
          ukmo: temperatureC,
          gfs: temperatureC
        },
        pressure: {
          ecmwfIfs: pressureHpa,
          ecmwfAifs: pressureHpa,
          icon: pressureHpa,
          ukmo: pressureHpa,
          gfs: pressureHpa
        },
        windSpeed: {
          ecmwfIfs: windSpeedKmh,
          ecmwfAifs: windSpeedKmh,
          icon: windSpeedKmh,
          ukmo: windSpeedKmh,
          gfs: windSpeedKmh
        },
        temp850hPa: {
          ecmwfIfs: temp850hPa,
          ecmwfAifs: temp850hPa,
          icon: temp850hPa,
          ukmo: temp850hPa,
          gfs: temp850hPa
        },
        precipitation: {
          ecmwfIfs: precipMmHr,
          ecmwfAifs: precipMmHr,
          icon: precipMmHr,
          ukmo: precipMmHr,
          gfs: precipMmHr
        }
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
        activeRegime: "CONVECTIVE_ACTIVE",
        activeRegimeLabel: "Konvektif Cephe",
        verticalMechanism: "OROGRAFİK YÜKSELİM",
        froudeNumber: 1.2,
        stabilityPct: 92,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "Kilitli",
        radarSummaryCode: "CONVECTIVE",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        bursaTier1Online: provCode === "TR-16" ? 5 : 0,
        ltbrIsolated: true,
        provinceCode: provCode ?? "GLOBAL",
        provinceName: location.admin1 ?? location.name,
        calibrationTier:
          provCode === "TR-16"
            ? "BURSA_FROZEN_V5"
            : isTr
              ? "TIER_A_EMPIRICAL_WMO"
              : "GLOBAL"
      }
    }
  };
}

function renderCumulusWithProvider(
  initialBundle: WeatherBundle | null,
  initialLocation: GeoLocation,
  initialShowIntro = false
): string {
  return renderToStaticMarkup(
    React.createElement(WeatherProvider, { 
      initialBundle,
      initialLocation }, React.createElement(CumulusGameView, { initialShowIntro }))
  );
}

function stripStageSelectorSection(html: string): string {
  return html.replace(
    /<section data-testid="cumulus-stage-selector"[\s\S]*?<\/section>/g,
    ""
  );
}

describe("FE-12 — Konvektif Kümülüs Simülasyon Oyunu 81 İl + 973 İlçe + Zirve Canlı Sondaj & Sıfır Bursa Sızıntısı", () => {
  it("(a) Kaynak-metin kilitleri (wheel passive:false, 100svh-196px, sıfır onWheel={handleWheel}), istemci paketi saflığı ve 11 donmuş Bursa kilidi %100 korunur", () => {
    const src = fs.readFileSync(
      path.join(REPO_ROOT, "components/CumulusGameView.tsx"),
      "utf-8"
    );

    expect(src).toContain(
      'canvas.addEventListener("wheel", onWheel, { passive: false })'
    );
    expect(src).toContain("100svh-196px");
    expect(src).not.toContain("onWheel={handleWheel}");
    expect(src).not.toContain("useWeather()");
    expect(src).toContain("useWeatherData");
    expect(src).toContain("useWeatherScrub");
    expect(src).toContain("resolveActiveTemporalView");

    const forbiddenImports = [
      /from\s+["']@\/lib\/provinces\/specs\//,
      /from\s+["']@\/lib\/provinces\/emos-weights/,
      /from\s+["']@\/lib\/provinces\/catalog-1102/,
      /from\s+["']@\/lib\/provinces\/mgm-national-live/,
      /from\s+["']@\/lib\/provinces\/registry/,
      /from\s+["']@\/lib\/weather["']/,
      /import\(\s*["'][^"']*provinces\/(specs|emos-weights|catalog-1102|mgm-national-live|registry)/
    ];
    for (const pat of forbiddenImports) {
      expect(pat.test(src), `Yasaklı import saptandı: ${pat.source}`).toBe(
        false
      );
    }

    const rendererSrc = fs.readFileSync(
      path.join(REPO_ROOT, "lib/cumulus-renderer.ts"),
      "utf-8"
    );
    expect(rendererSrc).not.toContain("shadowBlur");

    const bursaVault = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(bursaVault.ok).toBe(true);
    expect(bursaVault.checkedCount).toBe(11);
    expect(bursaVault.violations).toEqual([]);

    expect(Object.keys(TR_PROVINCE_CUMULUS_STAGE_MAP)).toHaveLength(81);
  });

  it("(b) TR-61 Trabzon, TR-38 Erciyes (2215 m) ve TR-16 Bursa canlı sondaj parametreleri resolveActiveTemporalView(bundle, frameIndex) ile %100 eşleşir", () => {
    const trabzonLoc: GeoLocation = {
      id: "tr-61-trabzon-merkez",
      name: "Trabzon",
      district: "Ortahisar",
      admin1: "Trabzon",
      provinceCode: "TR-61",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0027,
      lon: 39.7168,
      elevation: 37,
      timezone: "Europe/Istanbul"
    };
    const trabzonBundle = buildCumulusWeatherBundle({
      location: trabzonLoc,
      climateRegion: "KARADENIZ",
      cumulusStageId: "marmara",
      temperatureC: 11.8,
      dewPointC: 8.6,
      humidityPct: 81,
      pressureHpa: 1015,
      windSpeedKmh: 28,
      windDirectionDeg: 315,
      capeJkg: 460,
      freezingLevelM: 1940,
      snowLineM: 1620,
      precipMmHr: 2.4,
      precipProbPct: 82,
      airSnowProbPct: 18,
      temp850hPa: 1.5
    });

    const erciyesLoc: GeoLocation = {
      id: "tr-38-erciyes",
      name: "Erciyes",
      district: "Melikgazi",
      admin1: "Kayseri",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5414,
      lon: 35.5269,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };
    const erciyesBundle = buildCumulusWeatherBundle({
      location: erciyesLoc,
      climateRegion: "IC_ANADOLU",
      cumulusStageId: "anadolu",
      temperatureC: -5.4,
      dewPointC: -7.2,
      humidityPct: 87,
      pressureHpa: 1019,
      windSpeedKmh: 36,
      windDirectionDeg: 270,
      capeJkg: 190,
      freezingLevelM: 1420,
      snowLineM: 1140,
      precipMmHr: 1.8,
      precipProbPct: 88,
      airSnowProbPct: 94,
      snowpackDepthCm: 48,
      temp850hPa: -4.2
    });

    const bursaLoc: GeoLocation = {
      id: "bursa-tr",
      name: "Bursa",
      district: "Osmangazi",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100,
      timezone: "Europe/Istanbul"
    };
    const bursaBundle = buildCumulusWeatherBundle({
      location: bursaLoc,
      climateRegion: "MARMARA",
      cumulusStageId: "marmara",
      temperatureC: 14.2,
      dewPointC: 9.4,
      humidityPct: 73,
      pressureHpa: 1013,
      windSpeedKmh: 22,
      windDirectionDeg: 225,
      capeJkg: 520,
      freezingLevelM: 2280,
      snowLineM: 1920,
      precipMmHr: 1.2,
      precipProbPct: 68,
      airSnowProbPct: 0,
      temp850hPa: 4.5
    });

    // 1. TR-61 Trabzon paritesi
    const tvTrabzon0 = resolveActiveTemporalView(trabzonBundle, 0);
    const briefTrabzon0 = buildLiveThermodynamicBriefing({
      activeLocation: trabzonLoc,
      matchedBundle: trabzonBundle,
      unit: "metric",
      provinceCode: "TR-61",
      provinceName: "Trabzon",
      frameIndex: 0
    });
    expect(
      resolveAutoCumulusStageId(trabzonLoc, trabzonBundle, "TR-61")
    ).toBe("marmara");
    expect(
      resolveHudStageDisplayName({
        stageId: "marmara",
        isStageManuallyLocked: false,
        provinceCode: "TR-61",
        climateRegion: "KARADENIZ"
      })
    ).toBe("Karadeniz Yamacı");
    expect(briefTrabzon0.elevationM).toBe(37);
    expect(briefTrabzon0.locationLabel).toBe("Trabzon · Ortahisar");
    expect(briefTrabzon0.temperatureC).toBe(tvTrabzon0.telemetry.temperature);
    expect(briefTrabzon0.dewPointC).toBe(tvTrabzon0.telemetry.dewPoint);
    expect(briefTrabzon0.windSpeedKmh).toBe(tvTrabzon0.telemetry.windSpeed);
    expect(briefTrabzon0.windDirDeg).toBe(tvTrabzon0.telemetry.windDirection);
    expect(briefTrabzon0.capeJkg).toBe(
      Math.round(tvTrabzon0.telemetry.cape ?? 0)
    );
    expect(briefTrabzon0.freezingLevelM).toBe(
      tvTrabzon0.telemetry.freezingLevelM
    );
    expect(briefTrabzon0.snowLineM).toBe(tvTrabzon0.telemetry.snowLineM);

    // 2. TR-38 Erciyes (2215 m) canlı + zaman makinesi (frameIndex = 4) paritesi
    const tvErciyes0 = resolveActiveTemporalView(erciyesBundle, 0);
    const briefErciyes0 = buildLiveThermodynamicBriefing({
      activeLocation: erciyesLoc,
      matchedBundle: erciyesBundle,
      unit: "metric",
      provinceCode: "TR-38",
      provinceName: "Kayseri",
      frameIndex: 0
    });
    expect(
      resolveAutoCumulusStageId(erciyesLoc, erciyesBundle, "TR-38")
    ).toBe("anadolu");
    expect(briefErciyes0.elevationM).toBe(2215);
    expect(briefErciyes0.elevationText).toBe("2215 m");
    expect(briefErciyes0.locationLabel).toBe("Erciyes · Melikgazi");
    expect(briefErciyes0.temperatureC).toBe(tvErciyes0.telemetry.temperature);
    expect(briefErciyes0.dewPointC).toBe(tvErciyes0.telemetry.dewPoint);
    expect(briefErciyes0.freezingLevelM).toBe(
      tvErciyes0.telemetry.freezingLevelM
    );
    expect(briefErciyes0.snowLineM).toBe(tvErciyes0.telemetry.snowLineM);
    expect(briefErciyes0.showSnowLine).toBe(true);
    expect(briefErciyes0.snowLineText).toBe(
      `${tvErciyes0.telemetry.snowLineM} m`
    );

    const tvErciyes4 = resolveActiveTemporalView(erciyesBundle, 4);
    const briefErciyes4 = buildLiveThermodynamicBriefing({
      activeLocation: erciyesLoc,
      matchedBundle: erciyesBundle,
      unit: "metric",
      provinceCode: "TR-38",
      provinceName: "Kayseri",
      frameIndex: 4
    });
    expect(briefErciyes4.temporalMode).toBe("FORECAST_LOCKED");
    expect(briefErciyes4.temperatureC).toBe(tvErciyes4.telemetry.temperature);
    expect(briefErciyes4.dewPointC).toBe(tvErciyes4.telemetry.dewPoint);
    expect(briefErciyes4.windSpeedKmh).toBe(tvErciyes4.telemetry.windSpeed);
    expect(briefErciyes4.freezingLevelM).toBe(
      tvErciyes4.telemetry.freezingLevelM
    );
    expect(briefErciyes4.snowLineM).toBe(tvErciyes4.telemetry.snowLineM);

    // 3. TR-16 Bursa paritesi
    const tvBursa0 = resolveActiveTemporalView(bursaBundle, 0);
    const briefBursa0 = buildLiveThermodynamicBriefing({
      activeLocation: bursaLoc,
      matchedBundle: bursaBundle,
      unit: "metric",
      provinceCode: "TR-16",
      provinceName: "Bursa",
      frameIndex: 0
    });
    expect(resolveAutoCumulusStageId(bursaLoc, bursaBundle, "TR-16")).toBe(
      "marmara"
    );
    expect(
      resolveHudStageDisplayName({
        stageId: "marmara",
        isStageManuallyLocked: false,
        provinceCode: "TR-16",
        climateRegion: "MARMARA"
      })
    ).toBe("Marmara Cephesi");
    expect(briefBursa0.elevationM).toBe(100);
    expect(briefBursa0.temperatureC).toBe(tvBursa0.telemetry.temperature);
    expect(briefBursa0.dewPointC).toBe(tvBursa0.telemetry.dewPoint);
    expect(briefBursa0.freezingLevelM).toBe(tvBursa0.telemetry.freezingLevelM);
  });

  it("(c) Bursa dışı aktif konumlarda (TR-61 Trabzon, TR-38 Erciyes 2215 m, TR-07 Antalya, TR-25 Erzurum 1890 m, Tokyo GLOBAL) HUD başlığı ve canlı atmosfer brifinginde sıfır Bursa / Uludağ / Marmara sızıntısı bulunur", () => {
    const nonBursaCases: Array<{
      loc: GeoLocation;
      climateRegion?: ClimateRegionKey;
      stage: ProvinceClientSummary["cumulusStageId"];
      expectedHudStage: string;
      tempC: number;
      dewC: number;
      freezeM: number;
      snowLineM: number | null;
      airSnowProbPct: number;
    }> = [
      {
        loc: {
          id: "tr-61-trabzon-merkez",
          name: "Trabzon",
          district: "Ortahisar",
          admin1: "Trabzon",
          provinceCode: "TR-61",
          country: "Türkiye",
          countryCode: "TR",
          lat: 41.0027,
          lon: 39.7168,
          elevation: 37
        },
        climateRegion: "KARADENIZ",
        stage: "marmara",
        expectedHudStage: "Karadeniz Yamacı",
        tempC: 11.8,
        dewC: 8.6,
        freezeM: 1940,
        snowLineM: 1620,
        airSnowProbPct: 18
      },
      {
        loc: {
          id: "tr-38-erciyes",
          name: "Kayseri",
          district: "Erciyes",
          admin1: "Kayseri",
          provinceCode: "TR-38",
          country: "Türkiye",
          countryCode: "TR",
          lat: 38.5414,
          lon: 35.5269,
          elevation: 2215
        },
        climateRegion: "IC_ANADOLU",
        stage: "anadolu",
        expectedHudStage: "Anadolu Süper Hücresi",
        tempC: -5.4,
        dewC: -7.2,
        freezeM: 1420,
        snowLineM: 1140,
        airSnowProbPct: 92
      },
      {
        loc: {
          id: "tr-07-antalya-merkez",
          name: "Antalya",
          district: "Konyaaltı",
          admin1: "Antalya",
          provinceCode: "TR-07",
          country: "Türkiye",
          countryCode: "TR",
          lat: 36.8841,
          lon: 30.7056,
          elevation: 30
        },
        climateRegion: "AKDENIZ",
        stage: "akdeniz",
        expectedHudStage: "Akdeniz Siklonu",
        tempC: 19.4,
        dewC: 14.1,
        freezeM: 3150,
        snowLineM: null,
        airSnowProbPct: 0
      },
      {
        loc: {
          id: "tr-25-erzurum-merkez",
          name: "Erzurum",
          district: "Yakutiye",
          admin1: "Erzurum",
          provinceCode: "TR-25",
          country: "Türkiye",
          countryCode: "TR",
          lat: 39.9043,
          lon: 41.2679,
          elevation: 1890
        },
        climateRegion: "DOGU_ANADOLU",
        stage: "anadolu",
        expectedHudStage: "Anadolu Süper Hücresi",
        tempC: -7.8,
        dewC: -9.5,
        freezeM: 1210,
        snowLineM: 980,
        airSnowProbPct: 88
      },
      {
        loc: {
          id: "coord_35.68_139.65",
          name: "Tokyo",
          district: "Shibuya",
          country: "Japan",
          countryCode: "JP",
          lat: 35.6762,
          lon: 139.6503,
          elevation: 40,
          timezone: "Asia/Tokyo"
        },
        stage: "akdeniz",
        expectedHudStage: "Subtropikal Siklon",
        tempC: 15.2,
        dewC: 9.8,
        freezeM: 2740,
        snowLineM: null,
        airSnowProbPct: 0
      }
    ];

    for (const item of nonBursaCases) {
      const bundle = buildCumulusWeatherBundle({
        location: item.loc,
        climateRegion: item.climateRegion,
        cumulusStageId: item.stage,
        temperatureC: item.tempC,
        dewPointC: item.dewC,
        humidityPct: 78,
        pressureHpa: 1015,
        windSpeedKmh: 26,
        windDirectionDeg: 310,
        capeJkg: 440,
        freezingLevelM: item.freezeM,
        snowLineM: item.snowLineM,
        precipMmHr: 1.5,
        precipProbPct: 75,
        airSnowProbPct: item.airSnowProbPct
      });

      // Hem varsayılan açılış (initialShowIntro = true) hem tam arena HUD (initialShowIntro = false) doğrulanır
      const introHtml = renderCumulusWithProvider(bundle, item.loc, true);
      expect(introHtml).toContain(`${item.loc.name} · ${item.loc.district}`);
      expect(introHtml).toContain(`${item.loc.elevation} m`);
      expect(introHtml).toContain(item.expectedHudStage);
      expect(introHtml).not.toMatch(/Bursa|Uludağ|Marmara/i);

      const arenaHtml = renderCumulusWithProvider(bundle, item.loc, false);
      const hudOnlyHtml = stripStageSelectorSection(arenaHtml);

      expect(hudOnlyHtml).toContain(`${item.loc.name} · ${item.loc.district}`);
      expect(hudOnlyHtml).toContain(`${item.loc.elevation} m`);
      expect(hudOnlyHtml).toContain(item.expectedHudStage);
      expect(hudOnlyHtml).toContain(`${item.tempC.toFixed(1)}°C`);
      expect(hudOnlyHtml).toContain(`Çiy Noktası:`);
      expect(hudOnlyHtml).toContain(`${item.dewC.toFixed(1)}°C`);
      expect(hudOnlyHtml).not.toMatch(/Bursa|Uludağ|Marmara/i);
    }

    // TR-16 Bursa için egemenlik ve HUD doğrulaması
    const bursaLoc: GeoLocation = {
      id: "bursa-tr",
      name: "Bursa",
      district: "Osmangazi",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100
    };
    const bursaBundle = buildCumulusWeatherBundle({
      location: bursaLoc,
      climateRegion: "MARMARA",
      cumulusStageId: "marmara",
      temperatureC: 13.6,
      dewPointC: 8.2,
      humidityPct: 72,
      pressureHpa: 1016,
      windSpeedKmh: 18,
      windDirectionDeg: 225,
      capeJkg: 380,
      freezingLevelM: 2240,
      snowLineM: 1880,
      precipMmHr: 1.1,
      precipProbPct: 65,
      airSnowProbPct: 14
    });

    const bursaArenaHtml = renderCumulusWithProvider(
      bursaBundle,
      bursaLoc,
      false
    );
    expect(bursaArenaHtml).toContain("Bursa · Osmangazi");
    expect(bursaArenaHtml).toContain("TR-16");
    expect(bursaArenaHtml).toContain("100 m");
    expect(bursaArenaHtml).toContain("Marmara Cephesi");
  });

  it("(d) Sınır komşusu iller, komşu ilçeler ve ova-zirve çiftleri (|Δelev| > 65 m) arasında %0.00 bundle sızıntısı", () => {
    const kayseriPlainLoc: GeoLocation = {
      id: "tr-38-kayseri-merkez",
      name: "Kayseri",
      district: "Kocasinan",
      admin1: "Kayseri",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.7312,
      lon: 35.4787,
      elevation: 1054
    };
    const erciyesSummitLoc: GeoLocation = {
      id: "tr-38-erciyes",
      name: "Erciyes",
      district: "Melikgazi",
      admin1: "Kayseri",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.725,
      lon: 35.482,
      elevation: 2215
    };
    const kayseriPlainBundle = buildCumulusWeatherBundle({
      location: kayseriPlainLoc,
      climateRegion: "IC_ANADOLU",
      cumulusStageId: "anadolu",
      temperatureC: 7.4,
      dewPointC: 1.2,
      humidityPct: 64,
      pressureHpa: 1018,
      windSpeedKmh: 14,
      windDirectionDeg: 240,
      capeJkg: 120,
      freezingLevelM: 2050,
      snowLineM: 1700,
      precipMmHr: 0,
      precipProbPct: 5
    });

    // Ova (1054 m) paketi, Erciyes Zirve (2215 m) seçiliyken reddedilir
    expect(
      isBundleMatchedToActiveLocation(
        kayseriPlainBundle,
        erciyesSummitLoc,
        "TR-38"
      )
    ).toBe(false);

    // Komşu ilçe (Kocasinan vs Talas, |Δelev| <= 65 m olsa bile) birbirine sızmaz
    const talasLoc: GeoLocation = {
      ...kayseriPlainLoc,
      id: "tr-38-talas",
      district: "Talas",
      elevation: 1090
    };
    expect(
      isBundleMatchedToActiveLocation(kayseriPlainBundle, talasLoc, "TR-38")
    ).toBe(false);
  });
});
