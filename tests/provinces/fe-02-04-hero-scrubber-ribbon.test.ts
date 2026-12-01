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
  usePathname: () => "/"
}));

import HeroSceneView, {
  localizeMetricProse,
  resolveHeroProvinceIdentity,
  resolveSafeRegimeLabel,
  resolveWaterBodyBadge
} from "../../components/HeroSceneView";
import RadarNowcastRibbon, {
  formatRadarPhaseLabelTr,
  resolveRadarNowcastModel
} from "../../components/RadarNowcastRibbon";
import TimeScrubber, {
  resolveScrubberPointSemantics
} from "../../components/TimeScrubber";
import { WeatherProvider } from "../../context/WeatherContext";
import type { ProvinceClientSummary } from "../../lib/provinces/types";
import { resolveActiveTemporalView } from "../../lib/temporal-view";
import {
  formatElevation,
  formatPrecip,
  formatSnowDepth,
  formatTemperature
} from "../../lib/weather-client";
import type {
  AtmosEngineMeta,
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  Minutely15Point,
  PrecipPhase,
  SoundingLevel,
  UnitSystem,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function buildSounding(surfaceTempC: number, surfaceElevM: number): SoundingLevel[] {
  return [
    {
      pressure: surfaceElevM >= 1800 ? 780 : surfaceElevM >= 900 ? 895 : 1012,
      altitudeM: surfaceElevM,
      temperature: surfaceTempC,
      dewPoint: surfaceTempC - 2.2,
      humidity: 82,
      windSpeedKt: 12,
      windDirection: 35
    },
    {
      pressure: 700,
      altitudeM: 3010,
      temperature: surfaceTempC - 8.5,
      dewPoint: surfaceTempC - 11.0,
      humidity: 78,
      windSpeedKt: 24,
      windDirection: 40
    },
    {
      pressure: 500,
      altitudeM: 5560,
      temperature: surfaceTempC - 24.0,
      dewPoint: surfaceTempC - 30.0,
      humidity: 54,
      windSpeedKt: 38,
      windDirection: 50
    }
  ];
}

function makeClearRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-11-29T12:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık Alan Güvenli (Aktif Deşarj Yok)",
    safetyDetailTr: "0–40 km çevrede aktif yıldırım/şimşek hücresi saptanmadı.",
    nearestCellKm: null,
    nearestBearingTr: null,
    approachingEtaMin: null,
    currentFlashesPerMin: 0,
    currentLpiJkg: 0,
    currentCgFractionPct: 26,
    isThundersnowNow: false,
    rings: [
      {
        ringKm: 15,
        labelTr: "0–15 km · Acil Yakın Çember",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 4,
        status: "clear"
      },
      {
        ringKm: 40,
        labelTr: "15–40 km · Yaklaşma Çemberi",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 6,
        status: "clear"
      },
      {
        ringKm: 100,
        labelTr: "40–100 km · Erken Uyarı Ufku",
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

interface ScenarioConfig {
  location: GeoLocation;
  provinceSummary?: ProvinceClientSummary | null;
  tempC: number;
  apparentTempC: number;
  wetBulbC: number;
  humidityPct: number;
  cloudCoverPct: number;
  precipMmHr: number;
  popPct: number;
  rawCode: number;
  rawCondition: string;
  precipType: "none" | "rain" | "snow";
  precipPhase: PrecipPhase;
  airSnowCm: number;
  groundSnowCm: number;
  airSnowProbPct: number;
  snowSlr: number;
  snowLineElevationM: number | null;
  freezingLevelM: number | null;
  temp850hPa: number;
  minutely15Slots: Minutely15Point[];
  engineMetaOverrides?: Partial<AtmosEngineMeta>;
}

function buildScenarioBundle(cfg: ScenarioConfig): WeatherBundle {
  const startUtcMs = Date.parse("2026-11-29T09:00:00Z");
  const elevM = cfg.location.elevation ?? 100;
  const sounding = buildSounding(cfg.tempC, elevM);
  const isWetScenario = cfg.precipMmHr >= 0.05;

  const daily: DailyPoint[] = Array.from({ length: 3 }, (_, dIdx) => {
    const date =
      dIdx === 0
        ? "2026-11-29"
        : dIdx === 1
          ? "2026-11-30"
          : "2026-12-01";
    const dayNames = ["Bugün", "Yarın", "Sal"];
    return {
      date,
      dayName: dayNames[dIdx],
      tempMin: Number((cfg.tempC - 3.2).toFixed(1)),
      tempMax: Number((cfg.tempC + 2.8).toFixed(1)),
      weatherCode: cfg.rawCode,
      condition: cfg.rawCondition,
      precipSum: isWetScenario ? Number((cfg.precipMmHr * 6).toFixed(1)) : 0,
      precipProbabilityMax: cfg.popPct,
      precipPhase: isWetScenario ? cfg.precipPhase : "none",
      snowProbMaxPct: isWetScenario ? cfg.airSnowProbPct : 0,
      airSnowSumCm: isWetScenario ? Number((cfg.airSnowCm * 4).toFixed(1)) : 0,
      groundSnowSumCm: isWetScenario ? Number((cfg.groundSnowCm * 4).toFixed(1)) : 0,
      roadSnowSumCm: isWetScenario ? Number((cfg.groundSnowCm * 2.5).toFixed(1)) : 0,
      maxSnowpackDepthCm:
        isWetScenario && cfg.groundSnowCm > 0
          ? Number((cfg.groundSnowCm * 4).toFixed(1))
          : 0,
      minSnowLineM: isWetScenario ? cfg.snowLineElevationM : null,
      windSpeedMax: 24,
      windGustMax: 36,
      stormScoreMax: 14,
      lightningProbMaxPct: 4,
      uvIndexMax: 2,
      sunrise: `${date}T07:48`,
      sunset: `${date}T17:22`
    };
  });

  const hourly: HourlyPoint[] = Array.from({ length: 48 }, (_, i) => {
    const localMs = startUtcMs + (i + 3) * 3600_000;
    const tIso = new Date(localMs).toISOString().slice(0, 16);
    const dIdx = Math.min(2, Math.floor(i / 24));
    return {
      time: tIso,
      hourLabel: tIso.slice(11, 16),
      dayLabel: daily[dIdx].dayName,
      temperature: cfg.tempC,
      tempP10: Number((cfg.tempC - 1.2).toFixed(1)),
      tempP90: Number((cfg.tempC + 1.2).toFixed(1)),
      apparentTemperature: cfg.apparentTempC,
      wetBulbC: cfg.wetBulbC,
      humidity: cfg.humidityPct,
      dewPoint: Number((cfg.tempC - 3.0).toFixed(1)),
      pressure: 1018.4,
      windSpeed: 18,
      windGusts: 28,
      windDirection: 25,
      cloudCover: cfg.cloudCoverPct,
      visibilityKm: cfg.precipMmHr >= 2 ? 5 : 16,
      uvIndex: 1.5,
      precipitation: cfg.precipMmHr,
      precipProbability: cfg.popPct,
      precipConsensus: {
        agreeingModels: cfg.precipMmHr >= 0.1 ? 8 : 0,
        totalModels: 8,
        minMm: cfg.precipMmHr >= 0.1 ? Number((cfg.precipMmHr * 0.7).toFixed(1)) : 0,
        medianMm: cfg.precipMmHr,
        maxMm: cfg.precipMmHr >= 0.1 ? Number((cfg.precipMmHr * 1.35).toFixed(1)) : 0
      },
      precipType: cfg.precipType,
      precipPhase: cfg.precipPhase,
      snowLineElevationM: cfg.snowLineElevationM,
      rainAccum: cfg.precipPhase === "rain" ? Number(((i + 1) * cfg.precipMmHr).toFixed(1)) : 0,
      snowAccum:
        isWetScenario && cfg.airSnowCm > 0
          ? Number(((i + 1) * cfg.airSnowCm).toFixed(1))
          : 0,
      airSnowCm: cfg.airSnowCm,
      airSnowProbPct: cfg.airSnowProbPct,
      groundSnowCm: isWetScenario ? cfg.groundSnowCm : 0,
      roadSnowCm:
        isWetScenario && cfg.groundSnowCm > 0
          ? Number((cfg.groundSnowCm * 0.75).toFixed(1))
          : 0,
      snowpackDepthCm:
        isWetScenario && cfg.groundSnowCm > 0
          ? Number((cfg.groundSnowCm * 3).toFixed(1))
          : 0,
      roadSnowDepthCm: 0,
      snowSlr: cfg.snowSlr,
      snowQualityTr: isWetScenario && cfg.airSnowCm > 0 ? "Kristal Toz Kar" : "Yok",
      weatherCode: cfg.rawCode,
      condition: cfg.rawCondition,
      isStorm: false,
      stormScore: 12,
      lightningProbPct: 4,
      lpiJkg: 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 26,
      isThundersnow: false,
      solarElevationDeg: 24,
      daylight: 0.75,
      cape: 15,
      cin: 0,
      liftedIndex: 3.2,
      freezingLevelM: cfg.freezingLevelM,
      temp850hPa: cfg.temp850hPa,
      stabilityGrade: "LOCKED"
    };
  });

  const baseEngineMeta: AtmosEngineMeta = {
    activeRegime: "SYNOPTIC_TRANSITION",
    activeRegimeLabel: `${cfg.provinceSummary?.provinceName ?? cfg.location.name} Sinoptik Akış Rejimi`,
    verticalMechanism: "STANDARD_PROFILE",
    froudeNumber: 0.8,
    stabilityPct: 93,
    stabilityGrade: "LOCKED",
    meanRunLockCount: 4,
    blockedFlipFlops: 1,
    spinUpVetoes: 0,
    stabilityBadgeLabel: "4 Koşu Kilitli",
    radarSummaryCode: isWetScenario ? "STEADY_PRECIP" : "DRY_CLEAR",
    nextRainOnsetMin: null,
    rainCessationMin: null,
    bursaTier1Online: 0,
    ltbrIsolated: false,
    marmaraSstC: null,
    provinceCode: cfg.location.provinceCode ?? "GLOBAL",
    provinceName: cfg.provinceSummary?.provinceName ?? cfg.location.name,
    calibrationTier:
      cfg.location.provinceCode === "TR-16"
        ? "BURSA_FROZEN_V5"
        : cfg.location.provinceCode && cfg.location.provinceCode !== "GLOBAL"
          ? "TIER_A_EMPIRICAL_WMO"
          : "GLOBAL",
    tier1OnlineCount: 6,
    seaOrLakeTempC: null,
    waterBodyLabelTr: null,
    activeMicroclimateTags: [],
    bimodalHoursResolved: 0,
    mgmDistrictMatched: cfg.location.district ?? null,
    ...cfg.engineMetaOverrides
  };

  return {
    location: cfg.location,
    provinceSummary: cfg.provinceSummary ?? null,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: cfg.location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: hourly[0].time,
      temperature: cfg.tempC,
      apparentTemperature: cfg.apparentTempC,
      wetBulbC: cfg.wetBulbC,
      humidity: cfg.humidityPct,
      dewPoint: Number((cfg.tempC - 3.0).toFixed(1)),
      pressure: 1018.4,
      pressureDelta3h: 0.4,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit barometre",
      windSpeed: 18,
      windGusts: 28,
      windDirection: 25,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: cfg.cloudCoverPct,
      visibilityKm: cfg.precipMmHr >= 2 ? 5 : 16,
      uvIndex: 1.5,
      uvLabel: "Düşük",
      precipitation: cfg.precipMmHr,
      precipProbability: cfg.popPct,
      precipConsensus: hourly[0].precipConsensus,
      precipType: cfg.precipType,
      precipPhase: cfg.precipPhase,
      snowLineElevationM: cfg.snowLineElevationM,
      airSnowCmHr: cfg.airSnowCm,
      groundSnowCmHr: isWetScenario ? cfg.groundSnowCm : 0,
      roadSnowCmHr:
        isWetScenario && cfg.groundSnowCm > 0
          ? Number((cfg.groundSnowCm * 0.75).toFixed(1))
          : 0,
      snowpackDepthCm: hourly[0].snowpackDepthCm,
      snowSlr: cfg.snowSlr,
      snowQualityTr: hourly[0].snowQualityTr,
      lightningProbPct: 4,
      lightningFlashesPerMin: 0,
      isThundersnow: false,
      weatherCode: cfg.rawCode,
      condition: cfg.rawCondition,
      isStorm: false,
      stormScore: 12,
      isDay: true,
      solarElevationDeg: 24,
      daylight: 0.75,
      sunrise: "2026-11-29T07:48",
      sunset: "2026-11-29T17:22",
      temp850hPa: cfg.temp850hPa
    },
    airQuality: {
      europeanAqi: 24,
      categoryIndex: 2,
      label: "Makul",
      dominantPollutant: "PM10",
      dominantValueText: "18 µg/m³",
      pm25: 9,
      pm10: 18,
      ozone: 42,
      no2: 14,
      so2: 4,
      dust: 6
    },
    hourly,
    minutely15: cfg.minutely15Slots,
    daily,
    sounding,
    hourlySoundings: Array.from({ length: 12 }, () => sounding),
    nativeConvective: {
      cape: 15,
      cin: 0,
      liftedIndex: 3.2,
      freezingLevelM: cfg.freezingLevelM,
      lightningPotential: 4
    },
    snowAndLightning: {
      referenceElevationM: elevM,
      soilTempNowC: cfg.tempC + 0.8,
      roadTempNowC: cfg.tempC + 0.5,
      hasAnySnow15d: isWetScenario && cfg.airSnowCm > 0,
      hasAnySnow30d: isWetScenario && cfg.airSnowCm > 0,
      nextSnowHourIso: isWetScenario && cfg.airSnowCm > 0 ? hourly[0].time : null,
      nextSnowDateYmd: isWetScenario && cfg.airSnowCm > 0 ? "2026-11-29" : null,
      total15dAirSnowCm: isWetScenario ? Number((cfg.airSnowCm * 4).toFixed(1)) : 0,
      total15dGroundSnowCm: isWetScenario ? Number((cfg.groundSnowCm * 4).toFixed(1)) : 0,
      total15dRoadSnowCm: isWetScenario ? Number((cfg.groundSnowCm * 2.5).toFixed(1)) : 0,
      peak15dSnowpackCm: hourly[0].snowpackDepthCm ?? 0,
      lowest15dSnowLineM: isWetScenario ? cfg.snowLineElevationM : null,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: cfg.tempC <= 0 ? "high" : "none",
      maxBlowingSnow48h: "none",
      lightningRadar: makeClearRadar(),
      peak48hLightningProbPct: 4,
      peak168hLightningProbPct: 4,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      engineVersion: `ATMOS-Core v5.0 (${cfg.provinceSummary?.provinceName ?? cfg.location.name} WMO EMOS · 212-Üye)`,
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs", "meteofrance", "gem", "jma"],
      ensembleMembers: 212,
      confidencePct: 93,
      tempSpreadC: 0.8,
      pressureSpreadHpa: 0.6,
      currentBreakdown: {
        temperature: {
          ecmwfIfs: cfg.tempC,
          ecmwfAifs: cfg.tempC + 0.1,
          icon: cfg.tempC - 0.1,
          ukmo: cfg.tempC,
          gfs: cfg.tempC - 0.2
        },
        pressure: {
          ecmwfIfs: 1018,
          ecmwfAifs: 1018,
          icon: 1018,
          ukmo: 1019,
          gfs: 1018
        },
        windSpeed: {
          ecmwfIfs: 18,
          ecmwfAifs: 17,
          icon: 19,
          ukmo: 18,
          gfs: 18
        },
        temp850hPa: {
          ecmwfIfs: cfg.temp850hPa,
          ecmwfAifs: cfg.temp850hPa,
          icon: cfg.temp850hPa,
          ukmo: cfg.temp850hPa,
          gfs: cfg.temp850hPa
        },
        precipitation: {
          ecmwfIfs: cfg.precipMmHr,
          ecmwfAifs: cfg.precipMmHr,
          icon: cfg.precipMmHr,
          ukmo: cfg.precipMmHr,
          gfs: cfg.precipMmHr
        }
      },
      verification: {
        mode: "live-mgm-mesh",
        station: null,
        matchedHours: 24,
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon",
          precipitation: "ecmwfIfs"
        },
        rows: []
      },
      attributions: [],
      engineMeta: baseEngineMeta
    }
  };
}

function makeQuarterSlots(params: {
  baseHourIso: string;
  count: number;
  precipPerSlotMm: number;
  tempC: number;
  phase: PrecipPhase;
  snowfall?: number;
}): Minutely15Point[] {
  const baseUtcMs = Date.parse(`${params.baseHourIso}:00Z`);
  return Array.from({ length: params.count }, (_, idx) => {
    const iso = new Date(baseUtcMs + idx * 15 * 60_000).toISOString().slice(0, 16);
    return {
      time: iso,
      label: iso.slice(11, 16),
      temperature: params.tempC,
      precipitation: params.precipPerSlotMm,
      rain: params.phase === "rain" ? params.precipPerSlotMm : 0,
      snowfall: params.snowfall ?? (params.phase === "snow" ? params.precipPerSlotMm : 0),
      windGusts: 28,
      cape: 15,
      lightningPotential: 4,
      weatherCode: params.phase === "snow" ? 75 : params.phase === "rain" ? 61 : 2,
      precipPhase: params.phase
    };
  });
}

function renderAllThreeSurfaces(
  bundle: WeatherBundle,
  frameIndex: number,
  unit: UnitSystem = "metric"
) {
  const temporalView = resolveActiveTemporalView(bundle, frameIndex);

  const heroHtml = renderToStaticMarkup(
    React.createElement(
      WeatherProvider,
      { initialBundle: bundle } as React.ComponentProps<typeof WeatherProvider>,
      React.createElement(HeroSceneView)
    )
  );

  const scrubberHtml = renderToStaticMarkup(
    React.createElement(TimeScrubber, {
      hourly: bundle.hourly,
      frameIndex,
      onChange: () => {},
      unit,
      canonicalNow: bundle.current,
      bundle,
      temporalView,
      baseElevationM: bundle.location.elevation
    })
  );

  const ribbonHtml = renderToStaticMarkup(
    React.createElement(RadarNowcastRibbon, {
      minutely15: bundle.minutely15,
      hourly: bundle.hourly,
      engineMeta: bundle.hybrid.engineMeta,
      frameIndex,
      unit
    })
  );

  const heroCockpitOnlyHtml = heroHtml.split('<section id="saatlik"')[0] ?? heroHtml;
  const hibritOnlyHtml = heroHtml.split('<section id="hibrit"')[1] ?? "";

  return {
    temporalView,
    heroHtml,
    heroCockpitOnlyHtml,
    hibritOnlyHtml,
    scrubberHtml,
    ribbonHtml
  };
}

describe("FE-02-04: HeroSceneView, TimeScrubber ve RadarNowcastRibbon SSOT & 81-İl Sıfır Sızıntı Paritesi", () => {
  it("(a) Kayseri 1054 m Kuru Ayaz (0.0 mm, -4°C): kuru saatte HeroSceneView ve TimeScrubber birebir aynı 'Parçalı Bulutlu' durumunu ve 0.0 mm / %PoP sayılarını üretir; yapay kar sınırı, hayalet radar çubuğu ve Marmara SST asla görünmez", () => {
    const kayseriSummary: ProvinceClientSummary = {
      provinceCode: "TR-38",
      plateNumber: 38,
      provinceName: "Kayseri",
      climateRegion: "IC_ANADOLU",
      calibrationTier: "TIER_A_WMO",
      canonicalCenter: {
        id: "tr-38-merkez",
        name: "Kayseri",
        stationLabel: "Kayseri Bölge (WMO 17196 · 1093m)",
        lat: 38.7312,
        lon: 35.4787,
        elevationM: 1054
      },
      mgmMeshStationCount: 16,
      activeWaterBodies: [],
      cumulusStageId: "anadolu",
      curatedSubLocations: [
        {
          id: "tr-38-erciyes",
          name: "Erciyes Kayak Merkezi",
          role: "summit",
          lat: 38.5414,
          lon: 35.5264,
          elevationM: 2215
        }
      ]
    };

    // Ham veride kirli weatherCode=61 ("Hafif Yağmurlu"), snowLineElevationM=1150, marmaraSstC=14.2 ve <0.05 mm gürültüsü bulunsun
    const kayseriBundle = buildScenarioBundle({
      location: {
        id: "tr-38-merkez",
        name: "Kayseri",
        admin1: "Kayseri",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.7312,
        lon: 35.4787,
        elevation: 1054,
        timezone: "Europe/Istanbul"
      },
      provinceSummary: kayseriSummary,
      tempC: -4.0,
      apparentTempC: -7.6,
      wetBulbC: -5.2,
      humidityPct: 68,
      cloudCoverPct: 52, // Parçalı Bulutlu (kod 2)
      precipMmHr: 0.0,
      popPct: 6,
      rawCode: 61,
      rawCondition: "Hafif Yağmurlu",
      precipType: "rain",
      precipPhase: "rain",
      airSnowCm: 0.15, // 0.0 mm yağışta hayalet kar engellenmeli!
      groundSnowCm: 0,
      airSnowProbPct: 28, // isBoneDry kapısı 0'a kenetlemeli!
      snowSlr: 14,
      snowLineElevationM: 1150,
      freezingLevelM: 1054,
      temp850hPa: -6.5,
      minutely15Slots: makeQuarterSlots({
        baseHourIso: "2026-11-29T12:00",
        count: 12,
        precipPerSlotMm: 0.03, // her dilim < 0.05 mm -> hayalet çubuk yasak!
        tempC: -4.0,
        phase: "snow"
      }),
      engineMetaOverrides: {
        activeRegime: "COLD_POOL_INVERSION",
        activeRegimeLabel: "Uludağ Lodos Fönü", // yanlış/sızan etiket temizlenmeli!
        marmaraSstC: 14.2, // kara içi ilde asla Marmara SST basılmamalı!
        ltbrIsolated: true,
        bursaTier1Online: 9
      }
    });

    for (const frameIdx of [0, 5]) {
      const {
        temporalView,
        heroHtml,
        heroCockpitOnlyHtml,
        hibritOnlyHtml,
        scrubberHtml,
        ribbonHtml
      } = renderAllThreeSurfaces(kayseriBundle, frameIdx);

      expect(temporalView.telemetry.isWetActive).toBe(false);
      expect(temporalView.telemetry.liquidRainMm).toBe(0);
      expect(temporalView.telemetry.snowSweMm).toBe(0);
      expect(temporalView.telemetry.airSnowCm).toBe(0);
      expect(temporalView.telemetry.airSnowProbPct).toBe(0);
      expect(temporalView.telemetry.showSnowLine).toBe(false);
      expect(temporalView.telemetry.condition).toBe("Parçalı Bulutlu");
      expect(temporalView.telemetry.weatherCode).toBe(2);
      expect(temporalView.telemetry.freezingLevelM).toBe(1054);

      // TimeScrubber da HeroSceneView ile %100 aynı durumu ve sayıları gösterir
      expect(scrubberHtml).toContain("Parçalı Bulutlu");
      expect(scrubberHtml).toContain("0.0 mm · PoP %6");
      expect(scrubberHtml).not.toContain("Hafif Yağmurlu");
      expect(scrubberHtml).not.toContain("Kar Sınırı");
      expect(scrubberHtml).not.toContain("Toplam:");

      if (frameIdx === 0) {
        expect(heroCockpitOnlyHtml).toContain("Kayseri, Türkiye");
        expect(heroCockpitOnlyHtml).toContain("1054 m");
        expect(heroCockpitOnlyHtml).toContain("Parçalı Bulutlu");
        expect(heroCockpitOnlyHtml).not.toContain("Hafif Yağmurlu");
        expect(heroCockpitOnlyHtml).toContain("Yağış Durumu");
        expect(heroCockpitOnlyHtml).toContain("Yağış Yok");
        expect(heroHtml).toContain("Saatlik Hava Durumu");
        expect(heroCockpitOnlyHtml).toContain("Don / Buzlanma Riski");
        expect(heroCockpitOnlyHtml).not.toContain("Kar Sınırı");
        expect(hibritOnlyHtml).toBe("");
        expect(heroHtml).not.toContain('id="hibrit"');
        expect(heroHtml).not.toContain("Kar Sınırı:");

        // Sıfır Bursa / Uludağ / Marmara / Lodos Föhnü / LTBR sızıntısı
        expect(heroHtml).not.toMatch(/Bursa|Uludağ|Marmara|Lodos F[öo]h?n|LTBR/i);
        expect(
          resolveSafeRegimeLabel(
            kayseriBundle.hybrid.engineMeta,
            resolveHeroProvinceIdentity(kayseriBundle, kayseriBundle.location)
          )
        ).toBe("Kayseri Radyasyonel Soğuk Havuz / Enversiyon");
      }

      // Her 15dk dilimi < 0.05 mm iken RadarNowcastRibbon hayalet şerit render etmez
      expect(ribbonHtml).toBe("");
    }

    // Virga vetosu aktifken (VIRGA_ALOFT): şerit uyarı verir ama 0 ıslak çubuk üretir
    const virgaMeta: AtmosEngineMeta = {
      ...kayseriBundle.hybrid.engineMeta!,
      radarSummaryCode: "VIRGA_ALOFT"
    };
    const virgaModel = resolveRadarNowcastModel({
      minutely15: makeQuarterSlots({
        baseHourIso: "2026-11-29T12:00",
        count: 8,
        precipPerSlotMm: 0.35,
        tempC: -4.0,
        phase: "snow"
      }),
      hourly: kayseriBundle.hourly,
      engineMeta: virgaMeta
    });
    expect(virgaModel.hasPrecipInSlots).toBe(false);
    expect(virgaModel.dominantPhase).toBe("none");
    expect(virgaModel.slots.every((s) => !s.isWet && s.effectivePrecipMm === 0)).toBe(true);

    const virgaRibbonHtml = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: makeQuarterSlots({
          baseHourIso: "2026-11-29T12:00",
          count: 8,
          precipPerSlotMm: 0.35,
          tempC: -4.0,
          phase: "snow"
        }),
        hourly: kayseriBundle.hourly,
        engineMeta: virgaMeta,
        frameIndex: 0,
        unit: "metric"
      })
    );
    expect(virgaRibbonHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(virgaRibbonHtml).toContain("Yüksekte Yağış · Yere Ulaşmıyor");
    expect(virgaRibbonHtml).not.toContain("Virga");
    expect(virgaRibbonHtml).not.toContain("Faz: Kar");
    expect(virgaRibbonHtml).not.toContain("Faz: Yağmur");
    expect(virgaRibbonHtml).not.toContain("1s Toplam:");
  });

  it("(b) Erciyes 2215 m Yoğun Kar (airSnowCm > 0, snowSweMm): ilçe/zirve rakımı (2215 m), kar hızı, SWE, PoP, kar ihtimali, kar sınırı ve 15dk radar kar kütlesi %100 örtüşür", () => {
    const erciyesProvinceSummary: ProvinceClientSummary = {
      provinceCode: "TR-38",
      plateNumber: 38,
      provinceName: "Kayseri",
      climateRegion: "IC_ANADOLU",
      calibrationTier: "TIER_A_WMO",
      canonicalCenter: {
        id: "tr-38-merkez",
        name: "Kayseri",
        stationLabel: "Kayseri Bölge (WMO 17196 · 1093m)",
        lat: 38.7312,
        lon: 35.4787,
        elevationM: 1054
      },
      mgmMeshStationCount: 16,
      activeWaterBodies: [],
      cumulusStageId: "anadolu",
      curatedSubLocations: [
        {
          id: "tr-38-erciyes",
          name: "Erciyes Kayak Merkezi",
          role: "summit",
          lat: 38.5414,
          lon: 35.5264,
          elevationM: 2215
        }
      ]
    };

    const erciyesBundle = buildScenarioBundle({
      location: {
        id: "tr-38-erciyes",
        name: "Erciyes",
        district: "Melikgazi",
        admin1: "Kayseri · Zirve",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.5414,
        lon: 35.5264,
        elevation: 2215,
        timezone: "Europe/Istanbul"
      },
      provinceSummary: erciyesProvinceSummary,
      tempC: -6.4,
      apparentTempC: -12.1,
      wetBulbC: -6.9,
      humidityPct: 91,
      cloudCoverPct: 98,
      precipMmHr: 4.4,
      popPct: 95,
      rawCode: 75,
      rawCondition: "Yoğun Kar Yağışlı",
      precipType: "snow",
      precipPhase: "snow",
      airSnowCm: 5.72,
      groundSnowCm: 4.9,
      airSnowProbPct: 96,
      snowSlr: 13,
      snowLineElevationM: 1420,
      freezingLevelM: 2215,
      temp850hPa: -3.2,
      minutely15Slots: makeQuarterSlots({
        baseHourIso: "2026-11-29T12:00",
        count: 12,
        precipPerSlotMm: 0.8, // ham toplam 3.2 mm olsa bile hourly[0]=4.4 mm kütlesine hizalanır!
        tempC: -6.4,
        phase: "rain", // ham dilimde yanlış 'rain' gelse bile hourly[0] 'snow' fazına kenetlenir!
        snowfall: 0
      }),
      engineMetaOverrides: {
        activeRegime: "OROGRAPHIC_UPSLOPE",
        activeRegimeLabel: "Kayseri Orografik Yamaç Yükselimi",
        mgmDistrictMatched: "Erciyes Kayak"
      }
    });

    const { temporalView, heroHtml, scrubberHtml, ribbonHtml } =
      renderAllThreeSurfaces(erciyesBundle, 0);
    const tel = temporalView.telemetry;

    expect(tel.isWetActive).toBe(true);
    expect(tel.airSnowCm).toBeCloseTo(5.72, 2);
    expect(tel.snowSweMm).toBeGreaterThan(4.0);
    expect(tel.liquidRainMm).toBe(0);
    expect(tel.showSnowLine).toBe(true);
    expect(tel.snowLineM).toBe(1420);
    expect(tel.freezingLevelM).toBe(2215);

    // Yalın tek-konum başlığı: seçili yer + il + tek temiz rakım (2215 m) — asla 1093m veya Baz:/MGM sızmaz!
    expect(heroHtml).toContain("Erciyes · Melikgazi, Kayseri");
    expect(heroHtml).toContain("2215 m");
    expect(heroHtml).not.toContain("Baz:");
    expect(heroHtml).not.toContain('id="hibrit"');
    expect(heroHtml).not.toContain("1093m");
    expect(heroHtml).not.toMatch(/Bursa|Uludağ|Marmara|LTBR/i);

    // Sayısal telemetri paritesi: HeroSceneView <-> TimeScrubber <-> temporalView.telemetry
    const expectedAirRate = formatSnowDepth(tel.airSnowCm, "metric", { per: "hour" });
    const expectedGroundRate = formatSnowDepth(tel.groundSnowCm, "metric", { per: "hour" });
    const expectedSwe = formatPrecip(tel.snowSweMm, "metric");
    const expectedSnowLine = formatElevation(tel.snowLineM, "metric");
    const expectedFreeze = formatElevation(tel.freezingLevelM, "metric");

    expect(heroHtml).toContain("Yağış Durumu");
    expect(heroHtml).toContain("Saatlik Hava Durumu");
    expect(heroHtml).toContain(tel.precipIntensity.fullLabelTr);
    expect(heroHtml).toContain(tel.precipIntensity.shortBadgeTr);
    expect(heroHtml).toContain(`${tel.precipIntensity.rateLabelTr} · Olasılık %${tel.precipProbability}`);
    expect(heroHtml).toContain(`Kar Tutma ${expectedGroundRate}`);
    expect(heroHtml).toContain(`%${tel.precipProbability}`);
    expect(heroHtml).toContain(expectedFreeze);

    expect(scrubberHtml).toContain(tel.condition);
    expect(scrubberHtml).toContain(`Hava ${expectedAirRate}`);
    expect(scrubberHtml).toContain(`Zemin ${expectedGroundRate}`);
    expect(scrubberHtml).toContain(`SWE ${expectedSwe}`);
    expect(scrubberHtml).toContain(`PoP %${tel.precipProbability}`);
    expect(scrubberHtml).toContain(`Kar İhtimali %${tel.airSnowProbPct}`);
    expect(scrubberHtml).toContain(`Kar Sınırı: ${expectedSnowLine}`);

    // RadarNowcastRibbon: minutely15[0..3] kütlesi hourly[0]=4.4 mm ile korunur ve Faz: Kar olur
    const radarModel = resolveRadarNowcastModel({
      minutely15: erciyesBundle.minutely15,
      hourly: erciyesBundle.hourly,
      engineMeta: erciyesBundle.hybrid.engineMeta
    });
    expect(radarModel.dominantPhase).toBe("snow");
    expect(radarModel.firstHourTotalMm).toBeCloseTo(4.4, 2);
    expect(ribbonHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(ribbonHtml).toContain("Aşırı Yoğun Kar");
    expect(ribbonHtml).not.toContain("Faz:");
    expect(ribbonHtml).toContain("1s Toplam:");
    expect(ribbonHtml).toContain("4.4 mm");
    expect(ribbonHtml).toContain("Zirve Hız:");
    expect(ribbonHtml).not.toMatch(/Bursa|Uludağ|Marmara|LTBR/i);
  });

  it("(c) Trabzon 39 m Kıyı Yağmuru ('Doğu Karadeniz · 15.2°C'), Van Gölü, Ege Denizi & GLOBAL: dinamik su kütlesi rozetleri, sıfır Bursa sızıntısı ve Imperial birim saflığı", () => {
    const trabzonSummary: ProvinceClientSummary = {
      provinceCode: "TR-61",
      plateNumber: 61,
      provinceName: "Trabzon",
      climateRegion: "KARADENIZ",
      calibrationTier: "TIER_A_WMO",
      canonicalCenter: {
        id: "tr-61-merkez",
        name: "Trabzon",
        stationLabel: "Trabzon Bölge (WMO 17038)",
        lat: 41.0027,
        lon: 39.7168,
        elevationM: 39
      },
      mgmMeshStationCount: 14,
      activeWaterBodies: [
        {
          id: "black-sea-east",
          labelTr: "Doğu Karadeniz",
          kind: "open_sea",
          liveTempC: 15.2,
          upperHpa: 850
        }
      ],
      cumulusStageId: "marmara",
      curatedSubLocations: [
        {
          id: "tr-61-uzungol",
          name: "Uzungöl",
          role: "foothill",
          lat: 40.6186,
          lon: 40.2922,
          elevationM: 1090
        }
      ]
    };

    const trabzonBundle = buildScenarioBundle({
      location: {
        id: "tr-61-merkez",
        name: "Trabzon",
        admin1: "Trabzon",
        provinceCode: "TR-61",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0027,
        lon: 39.7168,
        elevation: 39,
        timezone: "Europe/Istanbul"
      },
      provinceSummary: trabzonSummary,
      tempC: 11.8,
      apparentTempC: 10.4,
      wetBulbC: 10.2,
      humidityPct: 88,
      cloudCoverPct: 95,
      precipMmHr: 3.6,
      popPct: 92,
      rawCode: 63,
      rawCondition: "Yağmurlu",
      precipType: "rain",
      precipPhase: "rain",
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 0,
      snowSlr: 10,
      snowLineElevationM: 2850, // baseElev=39 + 2200 = 2239 < 2850 ve T=11.8>9 -> showSnowLine=false!
      freezingLevelM: 3050,
      temp850hPa: 4.2,
      minutely15Slots: makeQuarterSlots({
        baseHourIso: "2026-11-29T12:00",
        count: 12,
        precipPerSlotMm: 0.9, // 4 * 0.9 = 3.6 mm
        tempC: 11.8,
        phase: "rain"
      }),
      engineMetaOverrides: {
        activeRegime: "OROGRAPHIC_UPSLOPE",
        activeRegimeLabel: "Trabzon Orografik Yamaç Yükselimi",
        waterBodyLabelTr: "Doğu Karadeniz",
        seaOrLakeTempC: 15.2,
        marmaraSstC: 13.9
      }
    });

    // Kirli Bursa METAR (LTBR) enjekte edilse bile temizlenmeli
    trabzonBundle.hybrid.verification.station = {
      icaoId: "LTBR",
      stationName: "Bursa Yenişehir",
      distanceKm: 45,
      elevationM: 233,
      obsTimeIso: "2026-11-29T08:50:00Z",
      ageMinutes: 10,
      rawOb: "LTBR",
      tempC: 11,
      dewPointC: 8,
      windSpeedKmh: 14,
      windGustKmh: null,
      windDirectionDeg: 20,
      qnhHpa: 1018,
      visibilityKm: 10,
      wxString: null
    };
    trabzonBundle.hybrid.verification.stations = [
      trabzonBundle.hybrid.verification.station,
      {
        icaoId: "LTCG",
        stationName: "Trabzon Havalimanı",
        distanceKm: 4.2,
        elevationM: 32,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "LTCG",
        tempC: 12,
        dewPointC: 10,
        windSpeedKmh: 20,
        windGustKmh: 30,
        windDirectionDeg: 310,
        qnhHpa: 1018,
        visibilityKm: 8,
        wxString: "RA"
      }
    ];

    const {
      temporalView,
      heroHtml,
      heroCockpitOnlyHtml,
      hibritOnlyHtml,
      scrubberHtml,
      ribbonHtml
    } = renderAllThreeSurfaces(trabzonBundle, 0);

    expect(temporalView.telemetry.liquidRainMm).toBeCloseTo(3.6, 2);
    expect(temporalView.telemetry.snowSweMm).toBe(0);
    expect(temporalView.telemetry.showSnowLine).toBe(false);

    expect(heroCockpitOnlyHtml).toContain("Trabzon, Türkiye");
    expect(heroCockpitOnlyHtml).toContain("39 m");
    expect(heroCockpitOnlyHtml).toContain("Doğu Karadeniz · ");
    expect(heroCockpitOnlyHtml).toContain("15.2°C");
    expect(heroCockpitOnlyHtml).toContain("Yağış Durumu");
    expect(heroCockpitOnlyHtml).toContain("Orta Şiddette Yağmur");
    expect(heroCockpitOnlyHtml).toContain("3.6 mm/sa · Olasılık %92");
    expect(heroHtml).toContain("Saatlik Hava Durumu");
    expect(heroHtml).toContain("%92");
    expect(heroHtml).toContain("3.6 mm");
    expect(heroCockpitOnlyHtml).not.toContain("Kar Sınırı");
    expect(hibritOnlyHtml).toBe("");
    expect(heroHtml).not.toMatch(/Bursa|Uludağ|Marmara|Lodos F[öo]h?n|LTBR/i);

    expect(scrubberHtml).toContain("Orta Şiddette Yağmur");
    expect(scrubberHtml).toContain("3.6 mm · PoP %92");
    expect(scrubberHtml).not.toContain("Kar Sınırı");

    expect(ribbonHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(ribbonHtml).toContain("Orta Şiddette Yağmur");
    expect(ribbonHtml).not.toContain("Faz:");
    expect(ribbonHtml).toContain("3.6 mm");
    expect(ribbonHtml).toContain("Zirve Hız: ");
    expect(ribbonHtml).not.toMatch(/Bursa|Uludağ|Marmara|LTBR/i);

    // Van Gölü (11.4°C), Ege Denizi (18.6°C) ve Sleet ("Karla Karışık") faz etiketi doğrulaması
    const vanBundle = buildScenarioBundle({
      location: {
        id: "tr-65-merkez",
        name: "Van",
        provinceCode: "TR-65",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.4942,
        lon: 43.38,
        elevation: 1675
      },
      tempC: 2.0,
      apparentTempC: -1.0,
      wetBulbC: 0.8,
      humidityPct: 80,
      cloudCoverPct: 88,
      precipMmHr: 1.6,
      popPct: 80,
      rawCode: 68,
      rawCondition: "Karla Karışık Yağmur",
      precipType: "rain",
      precipPhase: "sleet",
      airSnowCm: 0.4,
      groundSnowCm: 0.1,
      airSnowProbPct: 45,
      snowSlr: 10,
      snowLineElevationM: 1750,
      freezingLevelM: 1900,
      temp850hPa: -1.5,
      minutely15Slots: makeQuarterSlots({
        baseHourIso: "2026-11-29T12:00",
        count: 8,
        precipPerSlotMm: 0.4,
        tempC: 2.0,
        phase: "sleet"
      }),
      engineMetaOverrides: {
        waterBodyLabelTr: "Van Gölü",
        seaOrLakeTempC: 11.4
      }
    });
    const vanId = resolveHeroProvinceIdentity(vanBundle, vanBundle.location);
    const vanWb = resolveWaterBodyBadge(vanBundle, vanId, "metric");
    expect(vanWb?.shortLabelTr).toBe("Van Gölü");
    expect(vanWb?.tempC).toBe(11.4);
    expect(vanWb?.isLake).toBe(true);
    expect(formatRadarPhaseLabelTr("sleet")).toBe("Karla Karışık");

    const vanRibbonHtml = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: vanBundle.minutely15,
        hourly: vanBundle.hourly,
        engineMeta: vanBundle.hybrid.engineMeta,
        frameIndex: 0,
        unit: "metric"
      })
    );
    expect(vanRibbonHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(vanRibbonHtml).toContain("Hafif Karla Karışık");
    expect(vanRibbonHtml).not.toContain("Faz:");

    const izmirBundle = buildScenarioBundle({
      location: {
        id: "tr-35-merkez",
        name: "İzmir",
        provinceCode: "TR-35",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.4237,
        lon: 27.1428,
        elevation: 25
      },
      tempC: 17.5,
      apparentTempC: 17.2,
      wetBulbC: 13.8,
      humidityPct: 68,
      cloudCoverPct: 30,
      precipMmHr: 0,
      popPct: 8,
      rawCode: 1,
      rawCondition: "Az Bulutlu",
      precipType: "none",
      precipPhase: "none",
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 0,
      snowSlr: 10,
      snowLineElevationM: null,
      freezingLevelM: 3400,
      temp850hPa: 9.2,
      minutely15Slots: [],
      engineMetaOverrides: {
        waterBodyLabelTr: "Ege Denizi",
        seaOrLakeTempC: 18.6
      }
    });
    const izmirId = resolveHeroProvinceIdentity(izmirBundle, izmirBundle.location);
    const izmirWb = resolveWaterBodyBadge(izmirBundle, izmirId, "metric");
    expect(izmirWb?.shortLabelTr).toBe("Ege Denizi");
    expect(izmirWb?.tempC).toBe(18.6);

    // GLOBAL şehir (Londra) sıfır sızıntı ve güvenli rejim etiketi kontrolü
    const londonId = resolveHeroProvinceIdentity(
      {
        ...izmirBundle,
        location: {
          id: "london-gb",
          name: "Londra",
          country: "Birleşik Krallık",
          countryCode: "GB",
          lat: 51.5072,
          lon: -0.1276,
          provinceCode: "GLOBAL"
        },
        provinceSummary: null
      },
      {
        id: "london-gb",
        name: "Londra",
        country: "Birleşik Krallık",
        countryCode: "GB",
        lat: 51.5072,
        lon: -0.1276,
        provinceCode: "GLOBAL"
      }
    );
    expect(londonId.calibrationTier).toBe("GLOBAL");
    expect(
      resolveSafeRegimeLabel(
        {
          ...izmirBundle.hybrid.engineMeta!,
          activeRegime: "SYNOPTIC_TRANSITION",
          activeRegimeLabel: "Bursa Ovası Enversiyon / Ayaz"
        },
        londonId
      )
    ).toBe("Çoklu Model Sinoptik Rejim");

    // Imperial modda TimeScrubber ve RadarNowcastRibbon sıfır metrik sızıntı üretir
    const impScrubber = renderToStaticMarkup(
      React.createElement(TimeScrubber, {
        hourly: trabzonBundle.hourly,
        frameIndex: 0,
        onChange: () => {},
        unit: "imperial",
        bundle: trabzonBundle,
        temporalView: resolveActiveTemporalView(trabzonBundle, 0)
      })
    );
    const impRibbon = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: trabzonBundle.minutely15,
        hourly: trabzonBundle.hourly,
        engineMeta: trabzonBundle.hybrid.engineMeta,
        frameIndex: 0,
        unit: "imperial"
      })
    );
    expect(impScrubber).toContain("°F");
    expect(impScrubber).toContain("in");
    expect(impScrubber).not.toContain("°C");
    expect(impScrubber).not.toMatch(/\d+(?:\.\d+)?\s*mm\b/);
    expect(impRibbon).toContain("in");
    expect(impRibbon).not.toContain("°C");
    expect(impRibbon).not.toMatch(/\d+(?:\.\d+)?\s*mm\b/);

    expect(localizeMetricProse("Doğu Karadeniz · 15.2°C", "imperial")).toContain("°F");
    expect(formatTemperature(15.2, "metric", { decimals: 1, showUnit: true })).toBe("15.2°C");
  });

  it("Kaynak-metin sözleşmeleri ve istemci paketi saflığı (RED-05) üç bileşende %100 korunur", () => {
    const heroSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/HeroSceneView.tsx"),
      "utf-8"
    );
    const scrubberSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/TimeScrubber.tsx"),
      "utf-8"
    );
    const ribbonSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/RadarNowcastRibbon.tsx"),
      "utf-8"
    );

    expect(heroSrc).toContain("export function localizeMetricProse");
    expect(
      (heroSrc.match(/temporalLightningRadar=\{temporalView\.lightningRadar\}/g) ?? [])
        .length
    ).toBe(2);
    expect((heroSrc.match(/onSelectDate=\{setFocusedDate\}/g) ?? []).length).toBe(2);
    expect(heroSrc).toContain(
      "activeDateYmd={frameIndex > 0 ? dayContext.date : (focusedDate ?? dayContext.date)}"
    );
    expect(heroSrc).toContain('{temporalView.frameIndex > 0 ? " (Şimdi)" : ""}');
    expect(heroSrc).toContain("Yağış Durumu");
    expect(heroSrc).toContain("text-5xl sm:text-7xl lg:text-[5.5rem] xl:text-[6.5rem]");
    expect(heroSrc).not.toContain('id="hibrit"');

    expect(scrubberSrc).toContain('className="relative pt-6"');
    expect(scrubberSrc).not.toContain("-top-8");
    expect(scrubberSrc).toContain("max-w-[calc(100%-1rem)]");
    expect(scrubberSrc).toContain("whitespace-normal sm:whitespace-nowrap");

    expect(ribbonSrc).toContain("max-w-[calc(100%-1rem)]");
    expect(ribbonSrc).toContain("whitespace-normal sm:whitespace-nowrap");

    const forbiddenServerImports = [
      /from\s+["']@\/lib\/provinces\/specs\//,
      /from\s+["']@\/lib\/provinces\/emos-weights/,
      /from\s+["']@\/lib\/provinces\/catalog-1102/,
      /from\s+["']@\/lib\/provinces\/mgm-national-live/,
      /from\s+["']@\/lib\/provinces\/registry/,
      /from\s+["']@\/lib\/weather["']/
    ];
    for (const [name, src] of [
      ["HeroSceneView.tsx", heroSrc],
      ["TimeScrubber.tsx", scrubberSrc],
      ["RadarNowcastRibbon.tsx", ribbonSrc]
    ] as const) {
      for (const pat of forbiddenServerImports) {
        expect(pat.test(src), `${name} matched forbidden import ${pat.source}`).toBe(
          false
        );
      }
    }

    // Doğrudan resolveScrubberPointSemantics birim kontrolü: kuru saatte yapay kar sınırı ve 0.85 çarpanı yoktur
    const drySem = resolveScrubberPointSemantics(
      {
        time: "2026-11-29T15:00",
        hourLabel: "15:00",
        dayLabel: "Bugün",
        temperature: -3.5,
        apparentTemperature: -6.8,
        wetBulbC: -4.4,
        humidity: 66,
        dewPoint: -7.0,
        pressure: 1020,
        windSpeed: 12,
        windGusts: 18,
        windDirection: 40,
        cloudCover: 45,
        visibilityKm: 18,
        uvIndex: 1,
        precipitation: 0.02,
        precipProbability: 8,
        precipConsensus: {
          agreeingModels: 0,
          totalModels: 8,
          minMm: 0,
          medianMm: 0,
          maxMm: 0
        },
        precipType: "rain",
        precipPhase: "rain",
        snowLineElevationM: 900,
        rainAccum: 0,
        snowAccum: 0,
        airSnowCm: 0.01,
        airSnowProbPct: 30,
        groundSnowCm: 0,
        snowpackDepthCm: 0,
        weatherCode: 61,
        condition: "Hafif Yağmurlu",
        isStorm: false,
        solarElevationDeg: 18,
        daylight: 0.6,
        cape: 0,
        cin: 0,
        liftedIndex: 4,
        freezingLevelM: 1054,
        temp850hPa: -6.0
      },
      1054
    );
    expect(drySem.isWetActive).toBe(false);
    expect(drySem.condition).toBe("Parçalı Bulutlu");
    expect(drySem.showSnowLine).toBe(false);
    expect(drySem.liquidRainMm).toBe(0);
    expect(drySem.snowSweMm).toBe(0);
  });
});
