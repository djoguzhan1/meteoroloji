import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SnowAndLightningObservatory, {
  resolveObservatoryDekBadge,
  resolveObservatoryLiveSnowpackBadge,
  resolveObservatoryReferenceBandAndRole
} from "../../components/SnowAndLightningObservatory";
import { WeatherProvider } from "../../context/WeatherContext";
import type { ProvinceClientSummary, TrProvinceCode } from "../../lib/provinces/types";
import { resolveActiveTemporalView } from "../../lib/temporal-view";
import { DEFAULT_LOCATION } from "../../lib/weather-client";
import type {
  DailyPoint,
  DekSnowStatus,
  ElevationSnowBand,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function makeSafeRadar(): LightningProximityRadar {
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
    currentCgFractionPct: 28,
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

interface BuildObservatoryFixtureOptions {
  location: GeoLocation;
  bands: ElevationSnowBand[];
  provinceSummary?: ProvinceClientSummary | null;
  waterBodyLabelTr?: string | null;
  mgmDistrictMatched?: string | null;
  dekStatus?: DekSnowStatus;
  dekDeltaTC?: number | null;
  airSnowDayCm?: number;
  groundSnowDayCm?: number;
  roadSnowDayCm?: number;
  snowProbDayPct?: number;
  precipDayMm?: number;
  popDayPct?: number;
  tempMinC?: number;
  tempMaxC?: number;
  freezingLevelM?: number;
  snowLineM?: number | null;
}

function buildObservatoryBundle(opts: BuildObservatoryFixtureOptions): WeatherBundle {
  const {
    location,
    bands,
    provinceSummary = null,
    waterBodyLabelTr,
    mgmDistrictMatched = null,
    dekStatus = "none",
    dekDeltaTC = null,
    airSnowDayCm = 4.2,
    groundSnowDayCm = 3.1,
    roadSnowDayCm = 1.8,
    snowProbDayPct = 82,
    precipDayMm = 6.4,
    popDayPct = 85,
    tempMinC = -2.4,
    tempMaxC = 1.6,
    freezingLevelM = 1350,
    snowLineM = 950
  } = opts;

  const refElev = Math.round(location.elevation ?? 100);
  const startMs = Date.parse("2026-11-29T00:00:00Z");
  const dayNames = ["Bugün", "Yarın", "Sal", "Çar", "Per"];

  const daily: DailyPoint[] = Array.from({ length: 5 }, (_, dIdx) => {
    const dtIso = new Date(startMs + dIdx * 86_400_000).toISOString().slice(0, 10);
    const isSnowDay = dIdx === 0;
    return {
      date: dtIso,
      dayName: dayNames[dIdx],
      tempMin: isSnowDay ? tempMinC : tempMinC + 2,
      tempMax: isSnowDay ? tempMaxC : tempMaxC + 3,
      weatherCode: isSnowDay && precipDayMm >= 0.1 ? 73 : 2,
      condition: isSnowDay && precipDayMm >= 0.1 ? "Kar Yağışlı" : "Parçalı Bulutlu",
      precipSum: isSnowDay ? precipDayMm : 0,
      precipProbabilityMax: isSnowDay ? popDayPct : 10,
      precipPhase: isSnowDay && precipDayMm >= 0.1 ? "snow" : "none",
      snowProbMaxPct: isSnowDay ? snowProbDayPct : 0,
      airSnowSumCm: isSnowDay ? airSnowDayCm : 0,
      groundSnowSumCm: isSnowDay ? groundSnowDayCm : 0,
      roadSnowSumCm: isSnowDay ? roadSnowDayCm : 0,
      maxSnowpackDepthCm: isSnowDay ? groundSnowDayCm : 0,
      minSnowLineM: snowLineM,
      dekStatus: isSnowDay ? dekStatus : "none",
      icingRiskMax: tempMinC <= 0 ? "low" : "none",
      blowingSnowMax: "none",
      elevationSnowBands: bands,
      windSpeedMax: 24,
      uvIndexMax: 2,
      sunrise: `${dtIso}T07:50`,
      sunset: `${dtIso}T17:30`
    };
  });

  const hourly: HourlyPoint[] = Array.from({ length: 48 }, (_, hIdx) => {
    const tIso = new Date(startMs + hIdx * 3_600_000).toISOString().slice(0, 16);
    const dIdx = Math.floor(hIdx / 24);
    const activeBurst = hIdx >= 4 && hIdx <= 9 && precipDayMm >= 0.1;
    const hrPrecip = activeBurst ? Number((precipDayMm / 4).toFixed(2)) : 0;
    const hrPop = activeBurst ? popDayPct : popDayPct < 15 ? popDayPct : 10;
    const hrAirSnow = activeBurst ? Number((airSnowDayCm / 3).toFixed(1)) : 0;
    const hrGroundSnow = activeBurst ? Number((groundSnowDayCm / 3).toFixed(1)) : 0;
    const hrRoadSnow = activeBurst ? Number((roadSnowDayCm / 3).toFixed(1)) : 0;

    return {
      time: tIso,
      hourLabel: tIso.slice(11, 16),
      dayLabel: dayNames[dIdx] ?? "Sal",
      temperature: activeBurst ? tempMinC + 0.4 : tempMaxC,
      apparentTemperature: activeBurst ? tempMinC - 2.5 : tempMaxC - 1.5,
      wetBulbC: activeBurst ? tempMinC - 0.2 : tempMaxC - 1.2,
      humidity: activeBurst ? 90 : 62,
      dewPoint: activeBurst ? tempMinC - 1.0 : tempMinC - 3.0,
      pressure: 1016,
      windSpeed: activeBurst ? 26 : 12,
      windGusts: activeBurst ? 40 : 18,
      windDirection: 25,
      cloudCover: activeBurst ? 95 : 35,
      visibilityKm: activeBurst ? 3.5 : 16,
      uvIndex: 1,
      precipitation: hrPrecip,
      precipProbability: hrPop,
      precipConsensus: {
        agreeingModels: activeBurst ? 7 : 0,
        totalModels: 8,
        minMm: activeBurst ? 0.6 : 0,
        medianMm: hrPrecip,
        maxMm: activeBurst ? hrPrecip * 1.5 : 0
      },
      precipType: activeBurst ? "snow" : "none",
      precipPhase: activeBurst ? "snow" : "none",
      snowLineElevationM: snowLineM,
      wetBulbZeroM: Math.max(0, freezingLevelM - 220),
      rainAccum: 0,
      snowAccum: activeBurst ? hrAirSnow : 0,
      airSnowCm: hrAirSnow,
      airSnowProbPct: activeBurst ? snowProbDayPct : 0,
      groundSnowCm: hrGroundSnow,
      roadSnowCm: hrRoadSnow,
      snowpackDepthCm: activeBurst ? hrGroundSnow * 1.5 : 0,
      roadSnowDepthCm: activeBurst ? hrRoadSnow : 0,
      snowSlr: activeBurst ? 13.5 : 0,
      snowQualityTr: activeBurst ? "Kuru Kar" : "Yok",
      icingRisk: tempMinC <= 0 ? "low" : "none",
      blowingSnowRisk: "none",
      dekStatus: activeBurst ? dekStatus : dekStatus === "heavy_dek" ? "watch" : "none",
      elevationSnowBands: bands,
      weatherCode: activeBurst ? 73 : 2,
      condition: activeBurst ? "Kar Yağışlı" : "Parçalı Bulutlu",
      isStorm: false,
      stormScore: 12,
      lightningProbPct: 4,
      lpiJkg: 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 28,
      isThundersnow: false,
      solarElevationDeg: 18,
      daylight: 0.6,
      cape: 30,
      cin: -5,
      liftedIndex: 2.0,
      freezingLevelM,
      temp850hPa: -6.5
    };
  });

  const radar = makeSafeRadar();

  return {
    location,
    provinceSummary,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: hourly[0].time,
      temperature: hourly[0].temperature,
      apparentTemperature: hourly[0].apparentTemperature,
      wetBulbC: hourly[0].wetBulbC,
      humidity: hourly[0].humidity,
      dewPoint: hourly[0].dewPoint,
      pressure: 1016,
      pressureDelta3h: -0.4,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit barometre",
      windSpeed: hourly[0].windSpeed,
      windGusts: hourly[0].windGusts,
      windDirection: hourly[0].windDirection,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: hourly[0].cloudCover,
      visibilityKm: hourly[0].visibilityKm,
      uvIndex: 1,
      uvLabel: "Düşük",
      precipitation: hourly[0].precipitation,
      precipProbability: hourly[0].precipProbability,
      precipConsensus: hourly[0].precipConsensus,
      precipType: hourly[0].precipType,
      precipPhase: hourly[0].precipPhase,
      snowLineElevationM: snowLineM,
      airSnowCmHr: hourly[0].airSnowCm,
      groundSnowCmHr: hourly[0].groundSnowCm,
      roadSnowCmHr: hourly[0].roadSnowCm,
      snowpackDepthCm: hourly[0].snowpackDepthCm,
      dekStatus: hourly[0].dekStatus,
      lightningProbPct: 4,
      lightningFlashesPerMin: 0,
      isThundersnow: false,
      weatherCode: hourly[0].weatherCode,
      condition: hourly[0].condition,
      isStorm: false,
      stormScore: 12,
      isDay: true,
      solarElevationDeg: 18,
      daylight: 0.6,
      sunrise: daily[0].sunrise,
      sunset: daily[0].sunset,
      temp850hPa: -6.5
    },
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "6 µg/m³",
      pm25: 6,
      pm10: 12,
      ozone: 42,
      no2: 9,
      so2: 2,
      dust: 1
    },
    hourly,
    daily,
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      cape: 30,
      cin: -5,
      liftedIndex: 2.0,
      freezingLevelM
    },
    snowAndLightning: {
      referenceElevationM: refElev,
      soilTempNowC: 0.8,
      roadTempNowC: 1.1,
      hasAnySnow15d: airSnowDayCm > 0,
      hasAnySnow30d: airSnowDayCm > 0,
      nextSnowHourIso: airSnowDayCm > 0 ? hourly[4].time : null,
      nextSnowDateYmd: airSnowDayCm > 0 ? daily[0].date : null,
      total15dAirSnowCm: airSnowDayCm,
      total15dGroundSnowCm: groundSnowDayCm,
      total15dRoadSnowCm: roadSnowDayCm,
      peak15dSnowpackCm: groundSnowDayCm,
      lowest15dSnowLineM: snowLineM,
      dekStatus15d: dekStatus,
      dekDeltaTSst850C: dekDeltaTC,
      maxIcingRisk48h: tempMinC <= 0 ? "low" : "none",
      maxBlowingSnow48h: "none",
      lightningRadar: radar,
      peak48hLightningProbPct: 8,
      peak168hLightningProbPct: 10,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      engineVersion: "5.0",
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      ensembleMembers: 162,
      confidencePct: 91,
      tempSpreadC: 0.9,
      pressureSpreadHpa: 0.8,
      currentBreakdown: {
        temperature: { ecmwfIfs: 0.5, ecmwfAifs: 0.6, icon: 0.4, ukmo: 0.5, gfs: 0.3 },
        pressure: { ecmwfIfs: 1016, ecmwfAifs: 1016, icon: 1016, ukmo: 1016, gfs: 1016 },
        windSpeed: { ecmwfIfs: 18, ecmwfAifs: 17, icon: 19, ukmo: 18, gfs: 18 },
        temp850hPa: { ecmwfIfs: -6.5, ecmwfAifs: -6.4, icon: -6.6, ukmo: -6.5, gfs: -6.5 },
        precipitation: { ecmwfIfs: 1.2, ecmwfAifs: 1.1, icon: 1.3, ukmo: 1.2, gfs: 1.2 }
      },
      verification: {
        mode: "live-mgm-mesh",
        station: null,
        matchedHours: 24,
        winners: { temperature: "ecmwfIfs", pressure: "ecmwfIfs", wind: "icon" },
        rows: []
      },
      attributions: [],
      engineMeta: {
        activeRegime: "COLD_FRONT",
        activeRegimeLabel: "Soğuk Cephe",
        verticalMechanism: "OROGRAPHIC_LIFT",
        froudeNumber: 1.1,
        stabilityPct: 92,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "Kilitli",
        radarSummaryCode: "SNOW",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        bursaTier1Online: location.provinceCode === "TR-16" ? 5 : 0,
        ltbrIsolated: true,
        provinceCode: location.provinceCode ?? "GLOBAL",
        provinceName: provinceSummary?.provinceName ?? location.admin1 ?? location.name,
        calibrationTier:
          location.provinceCode === "TR-16"
            ? "BURSA_FROZEN_V5"
            : "TIER_A_EMPIRICAL_WMO",
        waterBodyLabelTr,
        mgmDistrictMatched
      }
    }
  };
}

function makeProvinceSummary(params: {
  provinceCode: TrProvinceCode;
  plateNumber: number;
  provinceName: string;
  centerId: string;
  centerElevM: number;
  lat: number;
  lon: number;
  activeWaterBodies?: ProvinceClientSummary["activeWaterBodies"];
}): ProvinceClientSummary {
  return {
    provinceCode: params.provinceCode,
    plateNumber: params.plateNumber,
    provinceName: params.provinceName,
    climateRegion: "IC_ANADOLU",
    calibrationTier: params.provinceCode === "TR-16" ? "TIER_0_BURSA" : "TIER_A_WMO",
    canonicalCenter: {
      id: params.centerId,
      name: params.provinceName,
      stationLabel: `${params.provinceName} Merkez`,
      lat: params.lat,
      lon: params.lon,
      elevationM: params.centerElevM
    },
    mgmMeshStationCount: 12,
    activeWaterBodies: params.activeWaterBodies ?? [],
    cumulusStageId: "anadolu",
    curatedSubLocations: []
  };
}

function renderObservatoryWithProvider(
  bundle: WeatherBundle,
  extraProps: Partial<React.ComponentProps<typeof SnowAndLightningObservatory>> = {}
): string {
  const frameIdx = extraProps.selectedHourIndex ?? 0;
  const tv = resolveActiveTemporalView(bundle, frameIdx);
  return renderToStaticMarkup(
    React.createElement(
      WeatherProvider,
      { initialBundle: bundle } as React.ComponentProps<typeof WeatherProvider>,
      React.createElement(SnowAndLightningObservatory, {
        cityName: bundle.location.name,
        daily: bundle.daily,
        hourly: bundle.hourly,
        summary: bundle.snowAndLightning,
        temporalLightningRadar: tv.lightningRadar,
        selectedHourIndex: frameIdx,
        unit: "metric",
        defaultExpanded: true,
        ...extraProps
      })
    )
  );
}

describe("FE-07 — 81 İl Kar, Donma Sınırı, 4-İrtifa Hipso-Kesiti & Yıldırım Rasathanesi", () => {
  it("(a) & (b) TR-16 Bursa Merkez (100 m) ve Uludağ (1850 m) SSR paritesini ve 17676 canlı kar etiketini korur", () => {
    const bursaBands: ElevationSnowBand[] = [
      {
        id: "coast",
        labelTr: "Mudanya / Kıyı",
        elevationM: 15,
        tempMeanC: 5.8,
        wetBulbMeanC: 4.4,
        precipPhase: "rain",
        snowProbPct: 0,
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok"
      },
      {
        id: "center",
        labelTr: "Bursa Merkez (17116 · Ova)",
        elevationM: 100,
        tempMeanC: 4.9,
        wetBulbMeanC: 3.6,
        precipPhase: "rain",
        snowProbPct: 5,
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok",
        isReferenceBand: true
      },
      {
        id: "foothill",
        labelTr: "Çekirge – İnkaya Yamaç",
        elevationM: 550,
        tempMeanC: 1.8,
        wetBulbMeanC: 0.7,
        precipPhase: "sleet",
        snowProbPct: 42,
        airSnowCm: 1.2,
        groundSnowCm: 0.4,
        roadSnowCm: 0,
        maxSnowpackCm: 0.4,
        slr: 8.5,
        snowQualityTr: "Sulu Kar / Sepken"
      },
      {
        id: "summit",
        labelTr: "Uludağ Oteller / Zirve",
        elevationM: 1850,
        tempMeanC: -4.6,
        wetBulbMeanC: -5.0,
        precipPhase: "snow",
        snowProbPct: 96,
        airSnowCm: 18.4,
        groundSnowCm: 16.0,
        roadSnowCm: 13.2,
        maxSnowpackCm: 48.0,
        slr: 15.2,
        snowQualityTr: "Kristal Toz Kar"
      }
    ];

    const bursaMerkezBundle = buildObservatoryBundle({
      location: { ...DEFAULT_LOCATION, provinceCode: "TR-16", elevation: 100 },
      bands: bursaBands,
      waterBodyLabelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
      dekStatus: "moderate_dek",
      dekDeltaTC: 15.2,
      airSnowDayCm: 0,
      groundSnowDayCm: 0,
      roadSnowDayCm: 0,
      snowProbDayPct: 5,
      tempMinC: 3.4,
      tempMaxC: 7.2
    });

    const bursaCenterHtml = renderObservatoryWithProvider(bursaMerkezBundle);
    expect(bursaCenterHtml).toContain("15 Gün Seçili Merkez (100 m) Havada:");
    expect(bursaCenterHtml).toContain("Marmara Deniz Etkisi (DEK)");
    // Tek-konum kar izolasyonu: Bursa Merkez (100 m) seçiliyken başka rakım/zirve kartı (Uludağ) görünmez
    expect(bursaCenterHtml).not.toContain("Uludağ Oteller / Zirve");

    const uludagLocation: GeoLocation = {
      id: "bursa-uludag-tr",
      name: "Uludağ (Oteller / Zirve)",
      admin1: "Bursa · Zirve Kuşağı (MGM 17676)",
      district: "Uludağ",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1850,
      timezone: "Europe/Istanbul"
    };

    const uludagBands = bursaBands.map((b) => ({
      ...b,
      id: b.id === "summit" ? "uludag_summit" : b.id,
      isReferenceBand: b.elevationM === 1850
    }));

    const uludagBundle = buildObservatoryBundle({
      location: uludagLocation,
      bands: uludagBands,
      airSnowDayCm: 18.4,
      groundSnowDayCm: 16.0,
      roadSnowDayCm: 13.2,
      snowProbDayPct: 96,
      tempMinC: -6.2,
      tempMaxC: -2.4,
      freezingLevelM: 1250,
      snowLineM: 980
    });

    const uludagHtml = renderObservatoryWithProvider(uludagBundle, {
      mgmLiveSnowpackCm: 45
    });
    expect(uludagHtml).toContain("15 Gün Seçili Zirve (1850 m) Havada:");
    expect(uludagHtml).toContain("MGM Canlı Kar (Uludağ 17676): 45 cm");
  });

  it("(c) Erciyes Kayak Merkezi (TR-38, 2215 m, tr-38_band_3_summit) -> 'Seçili Zirve (2215 m)' ve sıfır Bursa/Marmara/Uludağ sızıntısı; yüksek il merkezleri 'Seçili Merkez' kalır", () => {
    const kayseriSummary = makeProvinceSummary({
      provinceCode: "TR-38",
      plateNumber: 38,
      provinceName: "Kayseri",
      centerId: "tr-38-kayseri-merkez",
      centerElevM: 1054,
      lat: 38.7312,
      lon: 35.4787,
      activeWaterBodies: []
    });

    const erciyesBands: ElevationSnowBand[] = [
      {
        id: "tr-38_band_0_low",
        labelTr: "Yeşilhisar – Sultan Sazlığı",
        elevationM: 985,
        tempMeanC: 1.4,
        wetBulbMeanC: 0.2,
        precipPhase: "sleet",
        snowProbPct: 35,
        airSnowCm: 0.8,
        groundSnowCm: 0.2,
        roadSnowCm: 0,
        maxSnowpackCm: 0.2,
        slr: 9.0,
        snowQualityTr: "Sulu Kar / Sepken"
      },
      {
        id: "tr-38_band_1_center",
        labelTr: "Kayseri Merkez",
        elevationM: 1054,
        tempMeanC: 0.9,
        wetBulbMeanC: -0.2,
        precipPhase: "snow",
        snowProbPct: 58,
        airSnowCm: 2.4,
        groundSnowCm: 1.5,
        roadSnowCm: 0.6,
        maxSnowpackCm: 1.5,
        slr: 10.8,
        snowQualityTr: "Nemli Örtü Karı"
      },
      {
        id: "tr-38_band_2_foothill",
        labelTr: "Hisarcık – Hacılar Yamaç",
        elevationM: 1620,
        tempMeanC: -2.6,
        wetBulbMeanC: -3.2,
        precipPhase: "snow",
        snowProbPct: 88,
        airSnowCm: 9.2,
        groundSnowCm: 8.1,
        roadSnowCm: 6.4,
        maxSnowpackCm: 14.0,
        slr: 13.8,
        snowQualityTr: "Kuru Kar"
      },
      {
        id: "tr-38_band_3_summit",
        labelTr: "Erciyes Kayak Merkezi (Tekir Kapı)",
        elevationM: 2215,
        tempMeanC: -6.4,
        wetBulbMeanC: -6.9,
        precipPhase: "snow",
        snowProbPct: 97,
        airSnowCm: 19.6,
        groundSnowCm: 18.2,
        roadSnowCm: 15.5,
        maxSnowpackCm: 62.0,
        slr: 16.5,
        snowQualityTr: "Kristal Toz Kar",
        isReferenceBand: true
      }
    ];

    const erciyesLoc: GeoLocation = {
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      admin1: "Kayseri",
      district: "Melikgazi",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5417,
      lon: 35.5269,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };

    const erciyesBundle = buildObservatoryBundle({
      location: erciyesLoc,
      bands: erciyesBands,
      provinceSummary: kayseriSummary,
      waterBodyLabelTr: null,
      dekStatus: "none",
      airSnowDayCm: 19.6,
      groundSnowDayCm: 18.2,
      roadSnowDayCm: 15.5,
      snowProbDayPct: 97,
      tempMinC: -8.5,
      tempMaxC: -4.1,
      freezingLevelM: 1180,
      snowLineM: 960
    });

    const erciyesHtml = renderObservatoryWithProvider(erciyesBundle, {
      mgmLiveSnowpackCm: 62
    });

    expect(erciyesHtml).toContain("15 Gün Seçili Zirve (2215 m) Havada:");
    expect(erciyesHtml).toContain("Erciyes Kayak Merkezi (2215 m)");
    expect(erciyesHtml).toContain("MGM Canlı Kar (Erciyes Kayak Merkezi): 62 cm");
    expect(erciyesHtml).not.toContain("Yeşilhisar – Sultan Sazlığı");

    // Zero Bursa / Marmara / Uludağ / 17676 leakage
    expect(erciyesHtml).not.toMatch(/Uludağ|Uludag|Marmara|Mudanya|Çekirge|17676|17116/i);

    // Dynamic MGM live snowpack labels for Palandöken, Kartalkaya, Sarıkamış, Bitlis
    for (const resort of [
      { code: "TR-25", name: "Palandöken Kayak Merkezi", cm: 78 },
      { code: "TR-14", name: "Kartalkaya", cm: 95 },
      { code: "TR-36", name: "Sarıkamış Kayak Merkezi", cm: 54 },
      { code: "TR-13", name: "Bitlis", cm: 41 }
    ]) {
      const badge = resolveObservatoryLiveSnowpackBadge({
        mgmLiveSnowpackCm: resort.cm,
        provinceCode: resort.code,
        locationName: resort.name,
        unit: "metric"
      });
      expect(badge).toBe(`MGM Canlı Kar (${resort.name}): ${resort.cm} cm`);
      expect(badge).not.toMatch(/Uludağ|17676/);
    }

    // Erzurum Merkez (1860 m) is a high-altitude PROVINCE CENTER, NOT a summit!
    const erzurumBands: ElevationSnowBand[] = [
      {
        id: "tr-25_band_0_low",
        labelTr: "İspir / Tortum Çoruh Vadisi",
        elevationM: 1180,
        tempMeanC: 2.1,
        wetBulbMeanC: 0.8,
        precipPhase: "rain",
        snowProbPct: 15,
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok"
      },
      {
        id: "tr-25_band_1_center",
        labelTr: "Erzurum Merkez (Ova)",
        elevationM: 1860,
        tempMeanC: -3.4,
        wetBulbMeanC: -4.0,
        precipPhase: "snow",
        snowProbPct: 86,
        airSnowCm: 6.5,
        groundSnowCm: 5.8,
        roadSnowCm: 4.2,
        maxSnowpackCm: 18.0,
        slr: 14.5,
        snowQualityTr: "Kuru Kar",
        isReferenceBand: true
      },
      {
        id: "tr-25_band_2_highland",
        labelTr: "Palandöken Etek / Horasan",
        elevationM: 2350,
        tempMeanC: -6.2,
        wetBulbMeanC: -6.7,
        precipPhase: "snow",
        snowProbPct: 92,
        airSnowCm: 11.0,
        groundSnowCm: 10.2,
        roadSnowCm: 8.5,
        maxSnowpackCm: 35.0,
        slr: 15.8,
        snowQualityTr: "Kristal Toz Kar"
      },
      {
        id: "tr-25_band_3_summit",
        labelTr: "Palandöken Ejder Zirve",
        elevationM: 3125,
        tempMeanC: -11.4,
        wetBulbMeanC: -11.8,
        precipPhase: "snow",
        snowProbPct: 98,
        airSnowCm: 18.0,
        groundSnowCm: 17.0,
        roadSnowCm: 14.5,
        maxSnowpackCm: 85.0,
        slr: 17.5,
        snowQualityTr: "Kristal Toz Kar"
      }
    ];

    const erzurumCenterBundle = buildObservatoryBundle({
      location: {
        id: "tr-25-erzurum-merkez",
        name: "Erzurum",
        admin1: "Erzurum",
        provinceCode: "TR-25",
        country: "Türkiye",
        countryCode: "TR",
        lat: 39.9058,
        lon: 41.2544,
        elevation: 1860
      },
      bands: erzurumBands,
      waterBodyLabelTr: null
    });

    const erzurumHtml = renderObservatoryWithProvider(erzurumCenterBundle);
    expect(erzurumHtml).toContain("15 Gün Seçili Merkez (1860 m) Havada:");
    expect(erzurumHtml).not.toContain("15 Gün Seçili Zirve (1860 m)");
    expect(erzurumHtml).not.toMatch(/Uludağ|Marmara|Mudanya|Çekirge|17676/i);
  });

  it("(d) İnegöl (TR-16, 295 m) ve Talas (TR-38, 1120 m) ilçeleri -> '15 Gün Seçili İlçe' etiketi ve kendi hipso-bantları", () => {
    const inegolBands: ElevationSnowBand[] = [
      {
        id: "tr-16_inegol_low",
        labelTr: "Yenişehir – Boğazköy Tabanı",
        elevationM: 225,
        tempMeanC: 2.1,
        wetBulbMeanC: 0.9,
        precipPhase: "sleet",
        snowProbPct: 40,
        airSnowCm: 1.0,
        groundSnowCm: 0.3,
        roadSnowCm: 0,
        maxSnowpackCm: 0.3,
        slr: 9.0,
        snowQualityTr: "Sulu Kar / Sepken"
      },
      {
        id: "tr-16_inegol_center",
        labelTr: "İnegöl Havzası (295 m)",
        elevationM: 295,
        tempMeanC: 1.2,
        wetBulbMeanC: 0.1,
        precipPhase: "snow",
        snowProbPct: 68,
        airSnowCm: 3.8,
        groundSnowCm: 2.4,
        roadSnowCm: 1.1,
        maxSnowpackCm: 2.4,
        slr: 11.2,
        snowQualityTr: "Nemli Örtü Karı",
        isReferenceBand: true
      },
      {
        id: "tr-16_inegol_foothill",
        labelTr: "Mezit Boğazı / Oylat Yamaç",
        elevationM: 760,
        tempMeanC: -1.8,
        wetBulbMeanC: -2.4,
        precipPhase: "snow",
        snowProbPct: 88,
        airSnowCm: 9.4,
        groundSnowCm: 8.2,
        roadSnowCm: 6.0,
        maxSnowpackCm: 10.5,
        slr: 13.6,
        snowQualityTr: "Kuru Kar"
      },
      {
        id: "tr-16_inegol_summit",
        labelTr: "Domaniç Dağları / Uludağ Doğu Sırtı",
        elevationM: 1650,
        tempMeanC: -6.1,
        wetBulbMeanC: -6.6,
        precipPhase: "snow",
        snowProbPct: 95,
        airSnowCm: 16.2,
        groundSnowCm: 15.0,
        roadSnowCm: 12.4,
        maxSnowpackCm: 28.0,
        slr: 15.5,
        snowQualityTr: "Kristal Toz Kar"
      }
    ];

    const inegolBundle = buildObservatoryBundle({
      location: {
        id: "tr-16-inegol",
        name: "İnegöl",
        admin1: "Bursa",
        district: "İnegöl",
        provinceCode: "TR-16",
        country: "Türkiye",
        countryCode: "TR",
        lat: 40.0781,
        lon: 29.5133,
        elevation: 295
      },
      bands: inegolBands,
      waterBodyLabelTr: null,
      mgmDistrictMatched: "İnegöl",
      airSnowDayCm: 3.8,
      groundSnowDayCm: 2.4,
      roadSnowDayCm: 1.1
    });

    const inegolHtml = renderObservatoryWithProvider(inegolBundle);
    expect(inegolHtml).toContain("15 Gün Seçili İlçe (295 m) Havada:");
    expect(inegolHtml).toContain("İnegöl (295 m)");
    expect(inegolHtml).not.toContain("Mezit Boğazı / Oylat Yamaç");
    expect(inegolHtml).not.toContain("Domaniç Dağları");

    const talasBands: ElevationSnowBand[] = [
      {
        id: "low",
        labelTr: "Yeşilhisar – Sultan Sazlığı",
        elevationM: 985,
        tempMeanC: 1.5,
        wetBulbMeanC: 0.3,
        precipPhase: "sleet",
        snowProbPct: 36,
        airSnowCm: 0.6,
        groundSnowCm: 0.1,
        roadSnowCm: 0,
        maxSnowpackCm: 0.1,
        slr: 8.8,
        snowQualityTr: "Sulu Kar / Sepken"
      },
      {
        id: "center",
        labelTr: "Talas",
        elevationM: 1120,
        tempMeanC: 0.5,
        wetBulbMeanC: -0.4,
        precipPhase: "snow",
        snowProbPct: 72,
        airSnowCm: 4.5,
        groundSnowCm: 3.2,
        roadSnowCm: 1.9,
        maxSnowpackCm: 3.2,
        slr: 11.8,
        snowQualityTr: "Nemli Örtü Karı",
        isReferenceBand: true
      },
      {
        id: "foothill",
        labelTr: "Erciyes Tekir / Hacılar Kapı",
        elevationM: 2150,
        tempMeanC: -5.4,
        wetBulbMeanC: -5.9,
        precipPhase: "snow",
        snowProbPct: 94,
        airSnowCm: 13.4,
        groundSnowCm: 12.1,
        roadSnowCm: 9.8,
        maxSnowpackCm: 22.0,
        slr: 15.2,
        snowQualityTr: "Kristal Toz Kar"
      },
      {
        id: "summit",
        labelTr: "Erciyes Yüksek Pist / Zirve Kuşağı",
        elevationM: 2950,
        tempMeanC: -10.2,
        wetBulbMeanC: -10.7,
        precipPhase: "snow",
        snowProbPct: 98,
        airSnowCm: 21.0,
        groundSnowCm: 19.5,
        roadSnowCm: 16.0,
        maxSnowpackCm: 54.0,
        slr: 17.0,
        snowQualityTr: "Kristal Toz Kar"
      }
    ];

    const talasBundle = buildObservatoryBundle({
      location: {
        id: "tr-38-talas",
        name: "Talas",
        admin1: "Kayseri",
        district: "Talas",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.6908,
        lon: 35.5539,
        elevation: 1120
      },
      bands: talasBands,
      waterBodyLabelTr: null,
      mgmDistrictMatched: "Talas",
      airSnowDayCm: 4.5,
      groundSnowDayCm: 3.2,
      roadSnowDayCm: 1.9
    });

    const talasHtml = renderObservatoryWithProvider(talasBundle);
    expect(talasHtml).toContain("15 Gün Seçili İlçe (1120 m) Havada:");
    expect(talasHtml).toContain("Talas (1120 m)");
    expect(talasHtml).not.toContain("Erciyes Tekir / Hacılar Kapı");
    expect(talasHtml).not.toMatch(/Uludağ|Marmara|Mudanya|Çekirge|17676/i);

    const roleCheck = resolveObservatoryReferenceBandAndRole({
      bands: talasBands,
      targetElevationM: 1120,
      location: talasBundle.location
    });
    expect(roleCheck.roleTitle).toBe("Seçili İlçe");
    expect(roleCheck.refBand?.elevationM).toBe(1120);
  });

  it("(e) Trabzon/Rize DEK etiketinde 'Karadeniz' ve Van'da 'Van Gölü Etkisi' görünürken; Konya/Kayseri'de sahte deniz etkisi görünmez", () => {
    const trabzonSummary = makeProvinceSummary({
      provinceCode: "TR-61",
      plateNumber: 61,
      provinceName: "Trabzon",
      centerId: "tr-61-trabzon-merkez",
      centerElevM: 45,
      lat: 41.0027,
      lon: 39.7168,
      activeWaterBodies: [
        {
          id: "east_black_sea_trabzon_shelf",
          labelTr: "Doğu Karadeniz (Yoroz Burnu – Trabzon Körfezi)",
          kind: "open_sea",
          liveTempC: 13.8,
          upperHpa: 850
        }
      ]
    });

    const trabzonBands: ElevationSnowBand[] = [
      {
        id: "low",
        labelTr: "Sahil / Akçaabat Kıyı",
        elevationM: 12,
        tempMeanC: 2.1,
        wetBulbMeanC: 0.9,
        precipPhase: "sleet",
        snowProbPct: 45,
        airSnowCm: 1.2,
        groundSnowCm: 0.3,
        roadSnowCm: 0,
        maxSnowpackCm: 0.3,
        slr: 9.2,
        snowQualityTr: "Sulu Kar / Sepken"
      },
      {
        id: "center",
        labelTr: "Trabzon Merkez / Boztepe",
        elevationM: 45,
        tempMeanC: 1.6,
        wetBulbMeanC: 0.4,
        precipPhase: "snow",
        snowProbPct: 68,
        airSnowCm: 3.4,
        groundSnowCm: 1.8,
        roadSnowCm: 0.5,
        maxSnowpackCm: 1.8,
        slr: 11.0,
        snowQualityTr: "Nemli Örtü Karı",
        isReferenceBand: true
      },
      {
        id: "foothill",
        labelTr: "Maçka / Uzungöl Yamaç",
        elevationM: 1050,
        tempMeanC: -4.2,
        wetBulbMeanC: -4.7,
        precipPhase: "snow",
        snowProbPct: 95,
        airSnowCm: 16.5,
        groundSnowCm: 15.2,
        roadSnowCm: 12.8,
        maxSnowpackCm: 28.0,
        slr: 15.5,
        snowQualityTr: "Kristal Toz Kar"
      },
      {
        id: "summit",
        labelTr: "Zigana / Çakırgöl Dağ Kuşağı",
        elevationM: 2050,
        tempMeanC: -9.8,
        wetBulbMeanC: -10.3,
        precipPhase: "snow",
        snowProbPct: 98,
        airSnowCm: 28.0,
        groundSnowCm: 26.5,
        roadSnowCm: 22.0,
        maxSnowpackCm: 65.0,
        slr: 17.2,
        snowQualityTr: "Kristal Toz Kar"
      }
    ];

    const trabzonBundle = buildObservatoryBundle({
      location: {
        id: "tr-61-trabzon-merkez",
        name: "Trabzon",
        admin1: "Trabzon",
        provinceCode: "TR-61",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0027,
        lon: 39.7168,
        elevation: 45
      },
      bands: trabzonBands,
      provinceSummary: trabzonSummary,
      waterBodyLabelTr: "Doğu Karadeniz (Yoroz Burnu – Trabzon Körfezi)",
      dekStatus: "heavy_dek",
      dekDeltaTC: 18.4
    });

    const trabzonHtml = renderObservatoryWithProvider(trabzonBundle);
    expect(trabzonHtml).toContain("Karadeniz");
    expect(trabzonHtml).toContain("Doğu Karadeniz Etkisi (DEK)");
    expect(trabzonHtml).not.toMatch(/Marmara|Uludağ|Mudanya|Çekirge|17676/i);

    const rizeDek = resolveObservatoryDekBadge({
      dek: "moderate_dek",
      deltaT: 15.8,
      unit: "metric",
      provinceCode: "TR-53",
      activeWaterBodies: [
        {
          id: "east_black_sea_rize_warm_pool",
          labelTr: "Karadeniz (Rize – Pazar Sıcak Havuz)",
          kind: "open_sea",
          liveTempC: 14.2,
          upperHpa: 850
        }
      ]
    });
    expect(rizeDek).not.toBeNull();
    expect(rizeDek!.label).toContain("Karadeniz Etkisi (DEK)");

    const vanDek = resolveObservatoryDekBadge({
      dek: "moderate_dek",
      deltaT: 14.6,
      unit: "metric",
      provinceCode: "TR-65",
      activeWaterBodies: [
        {
          id: "lake_van_east_main",
          labelTr: "Van Gölü (1.648 m Sodalı Göl)",
          kind: "alkaline_lake",
          liveTempC: 6.5,
          upperHpa: 700
        }
      ]
    });
    expect(vanDek).not.toBeNull();
    expect(vanDek!.label).toContain("Van Gölü Etkisi");
    expect(vanDek!.label).not.toContain("Deniz");

    // Konya (TR-42): has shallow freshwater Beyşehir Lake in spec, but `dekStatus === "none"` -> ZERO sea-effect badge!
    const konyaSummary = makeProvinceSummary({
      provinceCode: "TR-42",
      plateNumber: 42,
      provinceName: "Konya",
      centerId: "tr-42-konya-merkez",
      centerElevM: 1016,
      lat: 37.8716,
      lon: 32.4846,
      activeWaterBodies: [
        {
          id: "beysehir_fresh_lake",
          labelTr: "Beyşehir Gölü (Sığ Tatlı Su Gölü · 1123m)",
          kind: "fresh_lake",
          liveTempC: 4.5,
          upperHpa: 850
        }
      ]
    });

    const konyaBands: ElevationSnowBand[] = [
      {
        id: "low",
        labelTr: "Tuz Gölü Havzası (Cihanbeyli)",
        elevationM: 905,
        tempMeanC: -0.4,
        wetBulbMeanC: -1.4,
        precipPhase: "snow",
        snowProbPct: 62,
        airSnowCm: 2.1,
        groundSnowCm: 1.5,
        roadSnowCm: 0.7,
        maxSnowpackCm: 1.5,
        slr: 12.2,
        snowQualityTr: "Kuru Kar"
      },
      {
        id: "center",
        labelTr: "Konya Merkez (Ova)",
        elevationM: 1016,
        tempMeanC: -1.1,
        wetBulbMeanC: -2.0,
        precipPhase: "snow",
        snowProbPct: 74,
        airSnowCm: 3.6,
        groundSnowCm: 2.8,
        roadSnowCm: 1.6,
        maxSnowpackCm: 2.8,
        slr: 13.0,
        snowQualityTr: "Kuru Kar",
        isReferenceBand: true
      },
      {
        id: "foothill",
        labelTr: "Meram – Sille Yamaç",
        elevationM: 1350,
        tempMeanC: -3.2,
        wetBulbMeanC: -3.9,
        precipPhase: "snow",
        snowProbPct: 85,
        airSnowCm: 6.4,
        groundSnowCm: 5.8,
        roadSnowCm: 4.4,
        maxSnowpackCm: 6.0,
        slr: 14.2,
        snowQualityTr: "Kuru Kar"
      },
      {
        id: "summit",
        labelTr: "Alacabel – Erenler Orta Toros",
        elevationM: 1950,
        tempMeanC: -7.1,
        wetBulbMeanC: -7.6,
        precipPhase: "snow",
        snowProbPct: 95,
        airSnowCm: 14.5,
        groundSnowCm: 13.6,
        roadSnowCm: 11.2,
        maxSnowpackCm: 24.0,
        slr: 16.0,
        snowQualityTr: "Kristal Toz Kar"
      }
    ];

    const konyaBundle = buildObservatoryBundle({
      location: {
        id: "tr-42-konya-merkez",
        name: "Konya",
        admin1: "Konya",
        provinceCode: "TR-42",
        country: "Türkiye",
        countryCode: "TR",
        lat: 37.8716,
        lon: 32.4846,
        elevation: 1016
      },
      bands: konyaBands,
      provinceSummary: konyaSummary,
      waterBodyLabelTr: null,
      dekStatus: "none"
    });

    const konyaHtml = renderObservatoryWithProvider(konyaBundle);
    expect(konyaHtml).toContain("15 Gün Seçili Merkez (1016 m) Havada:");
    expect(konyaHtml).not.toMatch(/Deniz Etkisi|\bDEK\b|Marmara|Uludağ|Karadeniz/i);

    const kayseriDek = resolveObservatoryDekBadge({
      dek: "none",
      deltaT: null,
      unit: "metric",
      provinceCode: "TR-38",
      waterBodyLabelTr: null,
      activeWaterBodies: []
    });
    expect(kayseriDek).toBeNull();
  });

  it("(f) Zaman Makinesi (frameIndex / temporalView) %100 tutarlılığı, kuru ayazda (0.0 mm, PoP < 15%) sıfır hayalet kar ihtimali ve kaynak kilitleri", () => {
    const kayseriBands: ElevationSnowBand[] = [
      {
        id: "low",
        labelTr: "Yeşilhisar – Sultan Sazlığı",
        elevationM: 985,
        tempMeanC: -4.2,
        wetBulbMeanC: -5.5,
        precipPhase: "none",
        snowProbPct: 55, // Kuru ayazda ham gürültü bırakılmış olsa bile UI bastırmalı!
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok"
      },
      {
        id: "center",
        labelTr: "Kayseri Merkez",
        elevationM: 1054,
        tempMeanC: -5.0,
        wetBulbMeanC: -6.2,
        precipPhase: "none",
        snowProbPct: 62,
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok",
        isReferenceBand: true
      },
      {
        id: "foothill",
        labelTr: "Erciyes Tekir Kapı",
        elevationM: 2150,
        tempMeanC: -11.0,
        wetBulbMeanC: -12.1,
        precipPhase: "none",
        snowProbPct: 70,
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok"
      },
      {
        id: "summit",
        labelTr: "Erciyes Zirve Kuşağı",
        elevationM: 2950,
        tempMeanC: -16.4,
        wetBulbMeanC: -17.2,
        precipPhase: "none",
        snowProbPct: 75,
        airSnowCm: 0,
        groundSnowCm: 0,
        roadSnowCm: 0,
        maxSnowpackCm: 0,
        slr: 0,
        snowQualityTr: "Yok"
      }
    ];

    // 1. Kuru Ayaz Testi: 0.0 mm yağış, PoP = %8 (< %15), ama ham alanda yanıltıcı %64 kar ihtimali var
    const dryFrostBundle = buildObservatoryBundle({
      location: {
        id: "tr-38-kayseri-merkez",
        name: "Kayseri",
        admin1: "Kayseri",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.7312,
        lon: 35.4787,
        elevation: 1054
      },
      bands: kayseriBands,
      waterBodyLabelTr: null,
      airSnowDayCm: 0,
      groundSnowDayCm: 0,
      roadSnowDayCm: 0,
      snowProbDayPct: 64,
      precipDayMm: 0.0,
      popDayPct: 8,
      tempMinC: -7.5,
      tempMaxC: -1.5,
      freezingLevelM: 0,
      snowLineM: 0
    });
    dryFrostBundle.hourly[3] = {
      ...dryFrostBundle.hourly[3],
      temperature: -6.8,
      precipitation: 0.0,
      precipProbability: 8,
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 64,
      snowLineElevationM: 0,
      freezingLevelM: 0
    };

    const tvDry3 = resolveActiveTemporalView(dryFrostBundle, 3);
    expect(tvDry3.telemetry.airSnowProbPct).toBe(0);
    expect(tvDry3.telemetry.airSnowCm).toBe(0);
    expect(tvDry3.telemetry.showSnowLine).toBe(false);

    const dryHourHtml = renderObservatoryWithProvider(dryFrostBundle, {
      selectedHourIndex: 3
    });
    expect(dryHourHtml).toContain("İhtimal <strong class=\"text-sky-300\">%0</strong>");
    expect(dryHourHtml).toContain("Yağış Yok (Kuru Soğuk)");
    expect(dryHourHtml).not.toContain("%64");
    expect(dryHourHtml).not.toContain("%62");
    expect(dryHourHtml).not.toContain("· ❄%");

    // 2. Aktif Kar Saatinde (frameIndex = 6) temporalView.telemetry ile %100 Birebir Parite
    const wetSnowBundle = buildObservatoryBundle({
      location: {
        id: "tr-38-kayseri-merkez",
        name: "Kayseri",
        admin1: "Kayseri",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.7312,
        lon: 35.4787,
        elevation: 1054
      },
      bands: kayseriBands,
      waterBodyLabelTr: null,
      airSnowDayCm: 8.4,
      groundSnowDayCm: 6.6,
      roadSnowDayCm: 4.2,
      snowProbDayPct: 89,
      precipDayMm: 9.6,
      popDayPct: 92,
      tempMinC: -2.2,
      tempMaxC: 0.8,
      freezingLevelM: 1240,
      snowLineM: 920
    });

    const tvWet6 = resolveActiveTemporalView(wetSnowBundle, 6);
    const wetHourHtml = renderObservatoryWithProvider(wetSnowBundle, {
      selectedHourIndex: 6
    });

    expect(wetHourHtml).toContain(`${tvWet6.telemetry.airSnowCm} cm/sa`);
    expect(wetHourHtml).toContain(`${tvWet6.telemetry.groundSnowCm} cm/sa`);
    expect(wetHourHtml).toContain(`%${tvWet6.telemetry.airSnowProbPct}`);
    expect(wetHourHtml).toContain(`${tvWet6.telemetry.snowLineM} m`);
    expect(wetHourHtml).toContain(`Donma Sınırı (0°C):`);
    expect(wetHourHtml).toContain(`${tvWet6.telemetry.freezingLevelM} m`);

    // 3. Kaynak metin kilitleri ve istemci paketi saflığı kontrolü
    const obsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/SnowAndLightningObservatory.tsx"),
      "utf-8"
    );
    expect(obsSrc).toContain('"atmos:open-convective-lens"');
    expect(obsSrc).toContain("Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6");
    expect(obsSrc).not.toMatch(
      /from\s+["']@\/lib\/(?:weather["']|provinces\/(?:specs\/|emos-weights|catalog-1102|mgm-national-live|registry))/
    );
  });
});
