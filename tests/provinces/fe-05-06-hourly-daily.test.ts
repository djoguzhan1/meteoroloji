import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ExtendedDailyForecastPanel, {
  type DailyPointWithSnowAliases,
  formatLocalizedSubseasonalWeekNoteTr,
  resolveDailySnowParityDiagnostics,
  resolveExtendedLocationMeta
} from "../../components/ExtendedDailyForecastPanel";
import HourlyForecastStrip, {
  computeHourlyStripPrecipSplit,
  type HourlyPointWithSubHour,
  isHourlySnowLineRelevantConsistent,
  resolveHourlyEffectiveSnowProbPct
} from "../../components/HourlyForecastStrip";
import SnowAndLightningObservatory from "../../components/SnowAndLightningObservatory";
import { WeatherProvider } from "../../context/WeatherContext";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import {
  computeCanonicalPrecipSplit,
  resolveActiveTemporalView
} from "../../lib/temporal-view";
import {
  formatElevation,
  formatPrecip,
  formatSnowDepth
} from "../../lib/weather-client";
import type {
  GeoLocation,
  LightningProximityRadar,
  SnowAndLightningObservatorySummary,
  SubseasonalOutlookBundle,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function makeSafeRadar(iso = "2026-11-29T12:00"): LightningProximityRadar {
  return {
    updatedAtIso: iso,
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

function makeProvinceScenarioBundle(params: {
  location: GeoLocation;
  hourlyOverrides?: Partial<Record<number, Partial<HourlyPointWithSubHour>>>;
  dailyOverrides?: Partial<Record<number, Partial<DailyPointWithSnowAliases>>>;
  withSubseasonal?: boolean;
}): WeatherBundle {
  const { location, hourlyOverrides = {}, dailyOverrides = {}, withSubseasonal = true } = params;
  const startUtcMs = Date.parse("2026-11-29T00:00:00Z");
  const baseElev = location.elevation ?? 1000;
  const dayNames = [
    "Bugün",
    "Yarın",
    "Sal",
    "Çar",
    "Per",
    "Cum",
    "Cmt",
    "Paz",
    "Pzt",
    "Sal",
    "Çar",
    "Per",
    "Cum",
    "Cmt",
    "Paz"
  ];

  const daily: DailyPointWithSnowAliases[] = Array.from({ length: 15 }, (_, dIdx) => {
    const dtIso = new Date(startUtcMs + dIdx * 86_400_000).toISOString().slice(0, 10);
    const baseDay: DailyPointWithSnowAliases = {
      date: dtIso,
      dayName: dayNames[dIdx],
      horizonTier: dIdx >= 7 ? "synoptic" : "exact",
      tempMin: Number((-4.0 + (dIdx % 4) * 1.2).toFixed(1)),
      tempMax: Number((3.5 + (dIdx % 5) * 1.4).toFixed(1)),
      tempMinP10: -6.0,
      tempMaxP90: 6.5,
      tempNormalMin: -3.2,
      tempNormalMax: 4.8,
      tempAnomalyC: -0.4,
      weatherCode: 1,
      condition: "Az Bulutlu",
      precipSum: 0,
      precipProbabilityMax: 8,
      precipPhase: "none",
      snowProbMaxPct: 0,
      airSnowSumCm: 0,
      groundSnowSumCm: 0,
      roadSnowSumCm: 0,
      maxSnowpackDepthCm: 0,
      minSnowLineM: baseElev + 600,
      windSpeedMax: 16,
      windGustMax: 26,
      dominantWindCompass: "KD",
      stormScoreMax: 6,
      lightningProbMaxPct: 0,
      uvIndexMax: 3,
      sunrise: `${dtIso}T07:45`,
      sunset: `${dtIso}T17:18`,
      confidencePct: dIdx >= 7 ? 68 : 91,
      activeModelCount: dIdx >= 7 ? 4 : 8,
      ensembleMemberCount: dIdx >= 7 ? 172 : 212
    };
    return {
      ...baseDay,
      ...(dailyOverrides[dIdx] ?? {})
    };
  });

  const hourly: HourlyPointWithSubHour[] = Array.from({ length: 48 }, (_, hIdx) => {
    const tIso = new Date(startUtcMs + hIdx * 3_600_000).toISOString().slice(0, 16);
    const dIdx = Math.floor(hIdx / 24);
    const hr = hIdx % 24;
    const baseHour: HourlyPointWithSubHour = {
      time: tIso,
      hourLabel: tIso.slice(11, 16),
      dayLabel: daily[dIdx].dayName,
      temperature: Number((-1.5 + Math.sin(((hr - 8) / 24) * Math.PI * 2) * 3.0).toFixed(1)),
      tempP10: -5.0,
      tempP90: 3.0,
      apparentTemperature: -3.2,
      wetBulbC: -2.4,
      humidity: 66,
      dewPoint: -6.2,
      pressure: 1018.4,
      windSpeed: 14,
      windGusts: 22,
      windDirection: 35,
      cloudCover: 28,
      visibilityKm: 18,
      uvIndex: hr >= 9 && hr <= 15 ? 2.5 : 0,
      precipitation: 0,
      precipProbability: 8,
      precipConsensus: {
        agreeingModels: 0,
        totalModels: 8,
        minMm: 0,
        medianMm: 0,
        maxMm: 0
      },
      precipType: "none",
      precipPhase: "none",
      snowLineElevationM: baseElev + 450,
      rainAccum: 0,
      snowAccum: 0,
      airSnowCm: 0,
      airSnowProbPct: 0,
      groundSnowCm: 0,
      roadSnowCm: 0,
      snowpackDepthCm: 0,
      roadSnowDepthCm: 0,
      snowSlr: 10,
      snowQualityTr: "Yok",
      weatherCode: 1,
      condition: "Az Bulutlu",
      isStorm: false,
      stormScore: 5,
      lightningProbPct: 0,
      lpiJkg: 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 28,
      isThundersnow: false,
      solarElevationDeg: hr >= 8 && hr <= 16 ? 22 : -18,
      daylight: hr >= 8 && hr <= 16 ? 0.75 : 0,
      cape: 15,
      cin: 0,
      liftedIndex: 4,
      freezingLevelM: baseElev + 550,
      temp850hPa: -3.5,
      stabilityGrade: "LOCKED"
    };
    return {
      ...baseHour,
      ...(hourlyOverrides[hIdx] ?? {})
    };
  });

  const subseasonal: SubseasonalOutlookBundle | null = withSubseasonal
    ? {
        fetchedAt: "2026-11-29T09:00:00.000Z",
        ensembleMembers: 52,
        modelsLabel: "NOAA GEFSv12 (31) + ECCC GEPS (21)",
        biasShiftMaxC: -0.65,
        biasShiftMinC: -0.42,
        weeks: [
          {
            weekIndex: 3,
            titleTr: "3. Hafta Sinoptik Eğilim",
            dateRangeTr: "14–20 Ara",
            meanAnomalyC: -2.2,
            tempMaxRangeC: [-1, 4],
            tempMinRangeC: [-9, -3],
            wetDaysExpected: 3,
            meanWetProbPct: 48,
            confidencePct: 58,
            dominantRegimeTr: "Soğuk Oluk / Kuzeyli Akış",
            summaryNoteTr:
              "Mevsim normallerinin -2.2°C altında serin/soğuk salınım sinyali; ~3 yağışlı gün olasılığı."
          },
          {
            weekIndex: 4,
            titleTr: "4. Hafta Alt-Mevsimsel Eğilim",
            dateRangeTr: "21–28 Ara",
            meanAnomalyC: 0.4,
            tempMaxRangeC: [1, 6],
            tempMinRangeC: [-7, -2],
            wetDaysExpected: 2,
            meanWetProbPct: 30,
            confidencePct: 51,
            dominantRegimeTr: "Dengeli Mevsimsel Akış",
            summaryNoteTr:
              "Sıcaklıklar mevsim normalleri bandında (+0.4°C sapma); dönemde ~2 gün yağış geçişi bekleniyor."
          }
        ],
        days: [
          {
            date: "2026-12-14",
            dayLabel: "14 Ara Pzt",
            weekIndex: 3,
            tempMaxP10: -3.0,
            tempMaxP25: -1.2,
            tempMaxP50: 0.6,
            tempMaxP75: 2.2,
            tempMaxP90: 4.0,
            tempMinP25: -8.5,
            tempMinP50: -6.4,
            tempMinP75: -4.2,
            tempNormalMax: 3.4,
            tempNormalMin: -4.1,
            anomalyC: -2.5,
            wetProbPct: 62,
            precipP50Mm: 4.2,
            precipP90Mm: 9.6,
            snowProbPct: 58,
            airSnowP50Cm: 4.8,
            airSnowP90Cm: 11.2,
            groundSnowP50Cm: 3.6,
            groundSnowP90Cm: 8.8,
            estSnowLineM: Math.max(0, baseElev - 150),
            confidencePct: 59,
            ensembleMembers: 52,
            weatherCode: 71,
            regimeTagTr: "Soğuk & Kar İhtimali"
          },
          {
            date: "2026-12-15",
            dayLabel: "15 Ara Sal",
            weekIndex: 3,
            tempMaxP10: -1.5,
            tempMaxP25: 0.5,
            tempMaxP50: 2.4,
            tempMaxP75: 4.1,
            tempMaxP90: 5.8,
            tempMinP25: -7.0,
            tempMinP50: -5.2,
            tempMinP75: -3.1,
            tempNormalMax: 3.3,
            tempNormalMin: -4.2,
            anomalyC: -0.9,
            wetProbPct: 10,
            precipP50Mm: 0.0,
            precipP90Mm: 0.0,
            snowProbPct: 22, // Kuru günde kirli snowProbPct gelse dahi sahte kar rozeti basılmamalı!
            airSnowP50Cm: 0,
            airSnowP90Cm: 0,
            groundSnowP50Cm: 0,
            groundSnowP90Cm: 0,
            estSnowLineM: baseElev + 200,
            confidencePct: 56,
            ensembleMembers: 52,
            weatherCode: 71,
            regimeTagTr: "Mevsim Normalleri Civarı"
          }
        ]
      }
    : null;

  const h0 = hourly[0];
  const total15dAirSnow = Number(
    daily.reduce((acc, d) => acc + (d.airSnowSumCm ?? 0), 0).toFixed(1)
  );
  const total15dGroundSnow = Number(
    daily.reduce((acc, d) => acc + (d.groundSnowSumCm ?? 0), 0).toFixed(1)
  );
  const total15dRoadSnow = Number(
    daily.reduce((acc, d) => acc + (d.roadSnowSumCm ?? 0), 0).toFixed(1)
  );
  const peakSnowpack = Number(
    daily.reduce((acc, d) => Math.max(acc, d.maxSnowpackDepthCm ?? 0), 0).toFixed(1)
  );

  const summary: SnowAndLightningObservatorySummary = {
    referenceElevationM: baseElev,
    soilTempNowC: 0.8,
    roadTempNowC: 1.2,
    hasAnySnow15d: total15dAirSnow >= 0.1,
    hasAnySnow30d: total15dAirSnow >= 0.1 || Boolean(subseasonal),
    nextSnowHourIso: total15dAirSnow >= 0.1 ? hourly[0].time : null,
    nextSnowDateYmd:
      daily.find((d) => (d.airSnowSumCm ?? 0) >= 0.1)?.date ?? null,
    total15dAirSnowCm: total15dAirSnow,
    total15dGroundSnowCm: total15dGroundSnow,
    total15dRoadSnowCm: total15dRoadSnow,
    peak15dSnowpackCm: peakSnowpack,
    lowest15dSnowLineM: total15dAirSnow >= 0.1 ? baseElev : null,
    dekStatus15d: "none",
    dekDeltaTSst850C: null,
    maxIcingRisk48h: "none",
    maxBlowingSnow48h: "none",
    lightningRadar: makeSafeRadar(h0.time),
    peak48hLightningProbPct: 4,
    peak168hLightningProbPct: 6,
    peak168hFlashesPerMin: 0,
    hasThundersnow168h: false,
    nextLightningHourIso: null
  };

  return {
    location,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: h0.time,
      temperature: h0.temperature,
      apparentTemperature: h0.apparentTemperature,
      wetBulbC: h0.wetBulbC,
      humidity: h0.humidity,
      dewPoint: h0.dewPoint,
      pressure: h0.pressure,
      pressureDelta3h: -0.4,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit barometre",
      windSpeed: h0.windSpeed,
      windGusts: h0.windGusts,
      windDirection: h0.windDirection,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: h0.cloudCover,
      visibilityKm: h0.visibilityKm,
      uvIndex: h0.uvIndex,
      uvLabel: "Düşük",
      precipitation: h0.precipitation,
      precipProbability: h0.precipProbability,
      precipConsensus: h0.precipConsensus,
      precipType: h0.precipType,
      precipPhase: h0.precipPhase,
      snowLineElevationM: h0.snowLineElevationM,
      airSnowCmHr: h0.airSnowCm,
      groundSnowCmHr: h0.groundSnowCm,
      roadSnowCmHr: h0.roadSnowCm,
      snowpackDepthCm: h0.snowpackDepthCm,
      snowSlr: h0.snowSlr,
      snowQualityTr: h0.snowQualityTr,
      lightningProbPct: h0.lightningProbPct,
      lightningFlashesPerMin: h0.lightningFlashesPerMin,
      isThundersnow: h0.isThundersnow,
      weatherCode: h0.weatherCode,
      condition: h0.condition,
      isStorm: h0.isStorm,
      stormScore: h0.stormScore,
      isDay: true,
      solarElevationDeg: h0.solarElevationDeg,
      daylight: h0.daylight,
      sunrise: daily[0].sunrise,
      sunset: daily[0].sunset,
      temp850hPa: h0.temp850hPa
    },
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 2,
      label: "Makul",
      dominantPollutant: "PM10",
      dominantValueText: "15 µg/m³",
      pm25: 7,
      pm10: 15,
      ozone: 42,
      no2: 10,
      so2: 3,
      dust: 4
    },
    hourly,
    daily,
    subseasonal,
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      cape: 15,
      cin: 0,
      liftedIndex: 4,
      freezingLevelM: baseElev + 550
    },
    snowAndLightning: summary,
    hybrid: {
      engineVersion: "5.0",
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      ensembleMembers: 212,
      confidencePct: 91,
      tempSpreadC: 0.9,
      pressureSpreadHpa: 0.6,
      currentBreakdown: {
        temperature: { ecmwfIfs: h0.temperature, ecmwfAifs: h0.temperature, icon: h0.temperature, ukmo: h0.temperature, gfs: h0.temperature },
        pressure: { ecmwfIfs: 1018, ecmwfAifs: 1018, icon: 1018, ukmo: 1018, gfs: 1018 },
        windSpeed: { ecmwfIfs: 14, ecmwfAifs: 14, icon: 14, ukmo: 14, gfs: 14 },
        temp850hPa: { ecmwfIfs: -3.5, ecmwfAifs: -3.5, icon: -3.5, ukmo: -3.5, gfs: -3.5 },
        precipitation: { ecmwfIfs: h0.precipitation, ecmwfAifs: h0.precipitation, icon: h0.precipitation, ukmo: h0.precipitation, gfs: h0.precipitation }
      },
      verification: {
        mode: "live-station-24h",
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
      attributions: []
    }
  };
}

describe("FE-05-06 — Saatlik Meteogram SLR/SWE Ayrımı, Kuru Saat/Gün Kalkanı ve 15–30G İl/İlçe Paritesi", () => {
  it("(a) Kaynak-metin piksel/CSS/grid kilitlerini, istemci paketi saflığını ve 11 donmuş Bursa SHA-256 mührünü %100 korur", () => {
    const stripSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/HourlyForecastStrip.tsx"),
      "utf-8"
    );
    const dailySrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/ExtendedDailyForecastPanel.tsx"),
      "utf-8"
    );

    // 1. HourlyForecastStrip.tsx Faz 3 birleşik sıfır-çakışmalı geometri ve maske kilitleri
    expect(stripSrc).toContain("export const HOURLY_COL_W = 84;");
    expect(stripSrc).toContain("export const HOURLY_STAGE_H = 308;");
    expect(stripSrc).toContain("export const HOURLY_CURVE_TOP = 136;");
    expect(stripSrc).toContain("export const HOURLY_CURVE_FLOOR_Y = 196;");
    expect(stripSrc).toContain("top-[6px] h-[20px]");
    expect(stripSrc).toContain("top-[28px] h-[20px]");
    expect(stripSrc).toContain("top-[52px] h-[38px]");
    expect(stripSrc).toContain("top-[94px] h-[26px]");
    expect(stripSrc).toContain("top-[202px] h-[54px]");
    expect(stripSrc).toContain("top-[262px] h-[36px]");
    expect(stripSrc).not.toContain("w-12");
    expect(stripSrc).toContain("maskImage");
    expect(stripSrc).not.toContain(
      "notifySelectHour(targetIdx);\n  }, [\n    effectiveHorizon,\n    focusedDate"
    );
    // Birim-hatalı keyfi 0.85 SWE çarpanı asla bulunmamalı
    expect(stripSrc).not.toContain("* 0.85");

    // 2. ExtendedDailyForecastPanel.tsx zorunlu mobil/sm grid ve 360px taşmazlık kilitleri
    expect(dailySrc).toContain("grid-cols-[56px_20px_30px_minmax(0,1fr)_auto]");
    expect(dailySrc).toContain("sm:grid-cols-[88px_28px_44px_minmax(100px,1fr)_auto]");
    expect(dailySrc).toContain("min-w-[3.05rem] sm:min-w-[3.5rem]");
    expect(dailySrc).not.toContain("-mx-1.5");

    // 3. İstemci paketi saflığı (sıfır sunucu spec/EMOS/katalog/weather importu)
    const forbiddenClientImports = [
      /from\s+["']@\/lib\/provinces\/specs\//,
      /from\s+["']@\/lib\/provinces\/emos-weights/,
      /from\s+["']@\/lib\/provinces\/catalog-1102/,
      /from\s+["']@\/lib\/provinces\/mgm-national-live/,
      /from\s+["']@\/lib\/provinces\/registry/,
      /from\s+["']@\/lib\/weather["']/
    ];
    for (const pat of forbiddenClientImports) {
      expect(pat.test(stripSrc)).toBe(false);
      expect(pat.test(dailySrc)).toBe(false);
    }

    // 4. 11 donmuş Bursa dosyasının SHA-256 bütünlüğü
    const vaultCheck = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(vaultCheck.ok).toBe(true);
    expect(vaultCheck.checkedCount).toBe(11);
    expect(vaultCheck.violations).toEqual([]);
  });

  it("(b) HourlyForecastStrip yağmur/kar SWE ayrımı 6:1 ıslak kar, 10:1 standart kar ve 18:1 kuru toz karda temporal-view.ts ile virgülüne kadar birebir eşittir", () => {
    const kayseriErciyesLoc: GeoLocation = {
      id: "tr-38-erciyes-kayak",
      name: "Kayseri",
      district: "Erciyes Tekir Kapı",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5419,
      lon: 35.5275,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };

    const bundle = makeProvinceScenarioBundle({
      location: kayseriErciyesLoc,
      hourlyOverrides: {
        // Saat 1: 6:1 ağır ıslak sulu kar (3.60 mm toplam yağış, 1.20 cm kar -> snowSweMm = 2.00 mm, liquidRainMm = 1.60 mm)
        1: {
          temperature: 1.1,
          wetBulbC: 0.4,
          precipitation: 3.6,
          precipProbability: 92,
          precipType: "rain",
          precipPhase: "sleet",
          airSnowCm: 1.2,
          groundSnowCm: 0.7,
          snowSlr: 6,
          weatherCode: 68,
          condition: "Karla Karışık Yağmur"
        },
        // Saat 2: 6:1 saf ıslak kar (3.00 mm toplam SWE, 1.80 cm kar -> snowSweMm = 3.00 mm, liquidRainMm = 0.00 mm)
        2: {
          temperature: 0.2,
          wetBulbC: -0.2,
          precipitation: 3.0,
          precipProbability: 94,
          precipType: "snow",
          precipPhase: "snow",
          airSnowCm: 1.8,
          groundSnowCm: 1.4,
          snowSlr: 6,
          weatherCode: 73,
          condition: "Kar Yağışlı"
        },
        // Saat 3: 10:1 standart karla karışık geçiş (4.00 mm toplam yağış, 2.50 cm kar -> snowSweMm = 2.50 mm, liquidRainMm = 1.50 mm)
        3: {
          temperature: 0.9,
          wetBulbC: 0.3,
          precipitation: 4.0,
          precipProbability: 90,
          precipType: "snow",
          precipPhase: "sleet",
          airSnowCm: 2.5,
          groundSnowCm: 1.8,
          snowSlr: 10,
          weatherCode: 68,
          condition: "Karla Karışık Yağmur"
        },
        // Saat 4: 18:1 kuru kristal toz kar + KKY geçişi (2.50 mm toplam yağış, 2.70 cm kar -> snowSweMm = 1.50 mm, liquidRainMm = 1.00 mm)
        4: {
          temperature: -2.4,
          wetBulbC: -2.9,
          precipitation: 2.5,
          precipProbability: 88,
          precipType: "snow",
          precipPhase: "sleet",
          airSnowCm: 2.7,
          groundSnowCm: 2.3,
          snowSlr: 18,
          weatherCode: 68,
          condition: "Karla Karışık Yağmur"
        },
        // Saat 5: 18:1 saf kristal toz kar, snowSlrRatio + snowfall alias ile (2.00 mm toplam SWE, 3.60 cm kar -> snowSweMm = 2.00 mm, liquidRainMm = 0.00 mm)
        5: {
          temperature: -7.2,
          wetBulbC: -7.8,
          precipitation: 2.0,
          precipProbability: 95,
          precipType: "snow",
          precipPhase: "snow",
          airSnowCm: undefined,
          snowfall: 3.6,
          groundSnowCm: 3.2,
          snowSlr: undefined,
          snowSlrRatio: 18,
          snowQualityTr: "Kristal Toz Kar",
          weatherCode: 75,
          condition: "Yoğun Kar Yağışlı"
        }
      }
    });

    const expectedCases = [
      { idx: 1, label: "6:1 ıslak KKY", snowSwe: 2.0, liquidRain: 1.6 },
      { idx: 2, label: "6:1 saf ıslak kar", snowSwe: 3.0, liquidRain: 0.0 },
      { idx: 3, label: "10:1 standart KKY", snowSwe: 2.5, liquidRain: 1.5 },
      { idx: 4, label: "18:1 toz KKY", snowSwe: 1.5, liquidRain: 1.0 }
    ];

    for (const tc of expectedCases) {
      const stripSplit = computeHourlyStripPrecipSplit(bundle.hourly[tc.idx]);
      const temporalView = resolveActiveTemporalView(bundle, tc.idx);
      const canonicalDirect = computeCanonicalPrecipSplit({
        precipitationMm: bundle.hourly[tc.idx].precipitation,
        precipProbabilityPct: bundle.hourly[tc.idx].precipProbability,
        airSnowCm: bundle.hourly[tc.idx].airSnowCm,
        groundSnowCm: bundle.hourly[tc.idx].groundSnowCm,
        snowSlr: bundle.hourly[tc.idx].snowSlr,
        precipPhase: bundle.hourly[tc.idx].precipPhase
      });

      expect(stripSplit.snowSweMm, tc.label).toBe(tc.snowSwe);
      expect(stripSplit.liquidRainMm, tc.label).toBe(tc.liquidRain);
      expect(stripSplit.snowSweMm, tc.label).toBe(temporalView.telemetry.snowSweMm);
      expect(stripSplit.liquidRainMm, tc.label).toBe(temporalView.telemetry.liquidRainMm);
      expect(stripSplit).toEqual(canonicalDirect);
    }

    // Saat 5: snowSlrRatio (18:1) + snowfall (3.6 cm) alias uyumu
    const aliasSplit = computeHourlyStripPrecipSplit(bundle.hourly[5]);
    expect(aliasSplit.effectiveSlr).toBe(18);
    expect(aliasSplit.airSnowCm).toBe(3.6);
    expect(aliasSplit.snowSweMm).toBe(2.0);
    expect(aliasSplit.liquidRainMm).toBe(0);

    // SSR kokpit & SVG hyetograf doğrulaması (Saat 1: Yğm 1.6 mm · Kar SWE 2.0 mm)
    const stripHtmlIdx1 = renderToStaticMarkup(
      React.createElement(HourlyForecastStrip, {
        hourly: bundle.hourly.slice(0, 24),
        daily: bundle.daily,
        unit: "metric",
        selectedIndex: 1,
        location: kayseriErciyesLoc,
        baseElevationM: 2215
      })
    );
    expect(stripHtmlIdx1).toContain("Orta Şiddette Karla Karışık Yağmur · 3.6 mm/sa");
    expect(stripHtmlIdx1).toContain("Karla Karışık");
    expect(stripHtmlIdx1).toContain("%92");
    expect(stripHtmlIdx1).toContain("3.6 mm");
    expect(stripHtmlIdx1).toContain("Kayseri · Erciyes Tekir Kapı (2215 m)");
    expect(stripHtmlIdx1).not.toContain("SWE");
    expect(stripHtmlIdx1).not.toContain("SLR");
    expect(stripHtmlIdx1).not.toContain("Bursa");
    expect(stripHtmlIdx1).not.toContain("Uludağ");

    // Saat 5 (18:1 saf toz kar) imperial birim sızıntısızlığı
    const stripImpIdx5 = renderToStaticMarkup(
      React.createElement(HourlyForecastStrip, {
        hourly: bundle.hourly.slice(0, 24),
        daily: bundle.daily,
        unit: "imperial",
        selectedIndex: 5,
        location: kayseriErciyesLoc,
        baseElevationM: 2215
      })
    );
    expect(stripImpIdx5).toContain("Yoğun Kar Yağışı");
    expect(stripImpIdx5).toContain(formatSnowDepth(3.6, "imperial", { per: "hour" }));
    expect(stripImpIdx5).not.toContain("SWE");
    expect(stripImpIdx5).not.toContain("SLR");
    expect(stripImpIdx5).not.toContain("°C");
    expect(stripImpIdx5).not.toMatch(/\d+(?:\.\d+)?\s*mm\b/);
    expect(stripImpIdx5).not.toMatch(/\d+(?:\.\d+)?\s*cm\b/);
  });

  it("(c-1) Kayseri, Trabzon ve Erzurum senaryolarında sıfır Bursa/Uludağ/WMO 17116 sızıntısı ve kuru saat/günde sıfır sahte kar rozeti üretilir", () => {
    const scenarios: Array<{
      loc: GeoLocation;
      expectedPlaceBadge: string;
    }> = [
      {
        loc: {
          id: "tr-38-melikgazi",
          name: "Kayseri",
          district: "Melikgazi",
          provinceCode: "TR-38",
          country: "Türkiye",
          countryCode: "TR",
          lat: 38.7205,
          lon: 35.4826,
          elevation: 1054,
          timezone: "Europe/Istanbul"
        },
        expectedPlaceBadge: "Kayseri · Melikgazi (1054 m)"
      },
      {
        loc: {
          id: "tr-61-ortahisar",
          name: "Trabzon",
          district: "Ortahisar",
          provinceCode: "TR-61",
          country: "Türkiye",
          countryCode: "TR",
          lat: 41.0027,
          lon: 39.7168,
          elevation: 39,
          timezone: "Europe/Istanbul"
        },
        expectedPlaceBadge: "Trabzon · Ortahisar (39 m)"
      },
      {
        loc: {
          id: "tr-25-palandoken",
          name: "Erzurum",
          district: "Palandöken",
          provinceCode: "TR-25",
          country: "Türkiye",
          countryCode: "TR",
          lat: 39.8694,
          lon: 41.2814,
          elevation: 2420,
          timezone: "Europe/Istanbul"
        },
        expectedPlaceBadge: "Erzurum · Palandöken (2420 m)"
      }
    ];

    for (const sc of scenarios) {
      // Kuru ama soğuk saat (0.00 mm yağış, %6 PoP) ve kuru gün (0.00 mm yağış, 0.0 cm kar) üzerine
      // kasıtlı kirli ham kar olasılığı (%32), kirli weatherCode (73) ve kirli minSnowLineM verelim!
      const dryBundle = makeProvinceScenarioBundle({
        location: sc.loc,
        hourlyOverrides: {
          0: {
            temperature: -5.2,
            wetBulbC: -6.1,
            precipitation: 0.0,
            precipProbability: 6,
            precipPhase: "snow",
            precipType: "snow",
            airSnowCm: 0.25, // 0.0 mm yağışta hayalet kar elenmeli!
            airSnowProbPct: 34, // Kuru saatte (%6 PoP) sahte kar ihtimali basılmamalı!
            snowLineElevationM: 900, // Kuru saatte kar sınırı gizlenmeli!
            snowpackDepthCm: 0,
            weatherCode: 73,
            condition: "Kar Yağışlı",
            cloudCover: 22
          }
        },
        dailyOverrides: {
          0: {
            tempMin: -7.5,
            tempMax: 1.5,
            precipSum: 0.0,
            precipProbabilityMax: 8,
            precipPhase: "snow",
            snowProbMaxPct: 32,
            airSnowSumCm: 0.0,
            groundSnowSumCm: 0.0,
            roadSnowSumCm: 0.0,
            maxSnowpackDepthCm: 0,
            minSnowLineM: 850,
            weatherCode: 73,
            condition: "Kar Yağışlı"
          }
        }
      });

      // Saatlik kuru saat kontrolleri
      const split0 = computeHourlyStripPrecipSplit(dryBundle.hourly[0]);
      expect(split0.isWetActive).toBe(false);
      expect(split0.airSnowCm).toBe(0);
      expect(split0.snowSweMm).toBe(0);
      expect(resolveHourlyEffectiveSnowProbPct(dryBundle.hourly[0], split0.isWetActive)).toBe(0);
      expect(
        isHourlySnowLineRelevantConsistent(dryBundle.hourly[0], split0, sc.loc.elevation)
      ).toBe(false);

      // Günlük kuru gün kontrolleri
      const dayDiag0 = resolveDailySnowParityDiagnostics({
        day: dryBundle.daily[0],
        dayMinTemp850: -6.0,
        baseElevationM: sc.loc.elevation
      });
      expect(dayDiag0.isDryDay).toBe(true);
      expect(dayDiag0.isSnowyDay).toBe(false);
      expect(dayDiag0.snowProbMaxPct).toBe(0);
      expect(dayDiag0.showSnowLine).toBe(false);
      expect(dayDiag0.effectivePrecipPhase).toBe("none");
      expect(dayDiag0.effectiveWeatherCode).toBeLessThan(51);

      // WeatherProvider altında hem HourlyForecastStrip (synoptic + snow lens) hem ExtendedDailyForecastPanel (15d açık çekmece + 30d alt-mevsimsel) render et
      const stripSynopticHtml = renderToStaticMarkup(
        React.createElement(WeatherProvider, { 
          initialLocation: sc.loc,
          initialBundle: dryBundle }, React.createElement(HourlyForecastStrip, {
            hourly: dryBundle.hourly,
            daily: dryBundle.daily,
            unit: "metric",
            selectedIndex: 0,
            defaultLens: "synoptic"
          }))
      );
      const stripSnowLensHtml = renderToStaticMarkup(
        React.createElement(WeatherProvider, { 
          initialLocation: sc.loc,
          initialBundle: dryBundle }, React.createElement(HourlyForecastStrip, {
            hourly: dryBundle.hourly,
            daily: dryBundle.daily,
            unit: "metric",
            selectedIndex: 0,
            defaultLens: "snow"
          }))
      );
      const daily15dExpandedHtml = renderToStaticMarkup(
        React.createElement(WeatherProvider, { 
          initialLocation: sc.loc,
          initialBundle: dryBundle }, React.createElement(ExtendedDailyForecastPanel, {
            daily: dryBundle.daily,
            subseasonal: dryBundle.subseasonal,
            hourly: dryBundle.hourly,
            unit: "metric",
            defaultTab: "15d",
            defaultExpandedDate: dryBundle.daily[0].date
          }))
      );
      const daily30dHtml = renderToStaticMarkup(
        React.createElement(WeatherProvider, { 
          initialLocation: sc.loc,
          initialBundle: dryBundle }, React.createElement(ExtendedDailyForecastPanel, {
            daily: dryBundle.daily,
            subseasonal: dryBundle.subseasonal,
            hourly: dryBundle.hourly,
            unit: "metric",
            defaultTab: "30d",
            defaultSubView: "regime"
          }))
      );

      for (const html of [
        stripSynopticHtml,
        stripSnowLensHtml,
        daily15dExpandedHtml,
        daily30dHtml
      ]) {
        expect(html).toContain(sc.expectedPlaceBadge);
        expect(html).not.toContain("Bursa");
        expect(html).not.toContain("Uludağ");
        expect(html).not.toContain("WMO 17116");
      }

      // Kuru saatte sahte kar rozeti veya kar sınırı basılmamalı
      expect(stripSynopticHtml).toContain("Az Bulutlu");
      expect(stripSynopticHtml).toContain("Yağış Yok");
      expect(stripSynopticHtml).not.toContain("Kar Sınırı: 900 m");
      expect(stripSynopticHtml).not.toContain("Saatlik: %34");
      expect(stripSnowLensHtml).not.toContain("❄900 m");

      // Kuru günde (precipSum = 0.0, airSnowSumCm = 0.0) ne satırda ne çekmecede sahte kar rozeti veya 850 m kar sınırı olmamalı!
      expect(daily15dExpandedHtml).not.toContain("850 m");
      expect(daily15dExpandedHtml).not.toContain("Havada Kar (%32)");
      expect(daily15dExpandedHtml).toContain("Parçalı Bulutlu");

      // 30 günlük alt-mevsimsel görünümde 2. gün (15 Ara Sal: precipP50Mm=0, wetProbPct=10) sahte kar rozeti basmaz
      expect(daily30dHtml).not.toContain("❄ %22");
    }

    // Kirli upstream alt-mevsimsel metin sızıntısı temizleme testi
    const erzurumMeta = resolveExtendedLocationMeta({
      locationName: "Erzurum",
      districtName: "Yakutiye",
      provinceCode: "TR-25",
      baseElevationM: 1860,
      unit: "metric"
    });
    const sanitizedNote = formatLocalizedSubseasonalWeekNoteTr(
      {
        weekIndex: 3,
        titleTr: "3. Hafta",
        dateRangeTr: "14–20 Ara",
        meanAnomalyC: -1.9,
        tempMaxRangeC: [-2, 3],
        tempMinRangeC: [-11, -5],
        wetDaysExpected: 3,
        meanWetProbPct: 45,
        confidencePct: 58,
        dominantRegimeTr: "Soğuk Oluk",
        summaryNoteTr:
          "Bursa Merkez (WMO 17116) ve Uludağ Zirve kuşağında normallerin -1.9°C altında soğuk salınım."
      },
      "metric",
      erzurumMeta
    );
    expect(sanitizedNote).toContain("Erzurum · Yakutiye (1860 m)");
    expect(sanitizedNote).not.toContain("Bursa");
    expect(sanitizedNote).not.toContain("WMO 17116");
    expect(sanitizedNote).not.toContain("Uludağ");
  });

  it("(c-2) Kar yağışlı günlerde ExtendedDailyForecastPanel ile SnowAndLightningObservatory düşen kar (cm/in), toplam SWE (mm/in), min kar sınırı ve kar ihtimalinde %100 uyumludur", () => {
    const erzurumLoc: GeoLocation = {
      id: "tr-25-yakutiye",
      name: "Erzurum",
      district: "Yakutiye",
      provinceCode: "TR-25",
      country: "Türkiye",
      countryCode: "TR",
      lat: 39.9058,
      lon: 41.2678,
      elevation: 1860,
      timezone: "Europe/Istanbul"
    };

    const snowyBundle = makeProvinceScenarioBundle({
      location: erzurumLoc,
      dailyOverrides: {
        1: {
          dayName: "Yarın",
          tempMin: -6.4,
          tempMax: -1.2,
          precipSum: 9.4, // Toplam su eşdeğeri (SWE)
          precipP90: 13.8,
          precipProbabilityMax: 92,
          precipPhase: "snow",
          snowProbMaxPct: 88,
          airSnowSumCm: 14.2,
          airSnowP90Cm: 19.6,
          groundSnowSumCm: 11.8,
          roadSnowSumCm: 9.2,
          maxSnowpackDepthCm: 12.5,
          minSnowLineM: 1450,
          snowQualityTr: "Kristal Toz Kar",
          weatherCode: 75,
          condition: "Yoğun Kar Yağışlı"
        }
      }
    });

    const snowyDate = snowyBundle.daily[1].date;

    for (const unit of ["metric", "imperial"] as const) {
      const dailyHtml = renderToStaticMarkup(
        React.createElement(ExtendedDailyForecastPanel, {
          daily: snowyBundle.daily,
          subseasonal: snowyBundle.subseasonal,
          hourly: snowyBundle.hourly,
          unit,
          location: erzurumLoc,
          baseElevationM: 1860,
          defaultTab: "15d",
          defaultExpandedDate: snowyDate
        })
      );

      const obsHtml = renderToStaticMarkup(
        React.createElement(SnowAndLightningObservatory, {
          cityName: "Erzurum",
          daily: snowyBundle.daily,
          hourly: snowyBundle.hourly,
          summary: snowyBundle.snowAndLightning!,
          focusedDate: snowyDate,
          selectedHourIndex: 0,
          unit,
          defaultExpanded: true
        })
      );

      const expectedAirSnow = formatSnowDepth(14.2, unit);
      const expectedGroundSnow = formatSnowDepth(11.8, unit);
      const expectedRoadSnow = formatSnowDepth(9.2, unit);
      const expectedSwe = formatPrecip(9.4, unit);
      const expectedSnowLine = formatElevation(1450, unit);

      // ExtendedDailyForecastPanel (hem satır rozetinde hem açık çekmecede) tüm değerleri eksiksiz içerir
      expect(dailyHtml).toContain(expectedAirSnow);
      expect(dailyHtml).toContain(expectedGroundSnow);
      expect(dailyHtml).toContain(expectedRoadSnow);
      expect(dailyHtml).toContain(expectedSwe);
      expect(dailyHtml).toContain(expectedSnowLine);
      expect(dailyHtml).toContain("%88");
      expect(dailyHtml).toContain("Kristal Toz Kar");
      expect(dailyHtml).not.toContain("Bursa");
      expect(dailyHtml).not.toContain("Uludağ");

      // SnowAndLightningObservatory ile sıfır çelişki
      expect(obsHtml).toContain(expectedAirSnow);
      expect(obsHtml).toContain(expectedGroundSnow);
      expect(obsHtml).toContain(expectedRoadSnow);
      expect(obsHtml).toContain(expectedSnowLine);
      expect(obsHtml).toContain("%88");

      if (unit === "imperial") {
        expect(dailyHtml).not.toContain("°C");
        expect(dailyHtml).not.toMatch(/\d+(?:\.\d+)?\s*mm\b/);
        expect(dailyHtml).not.toMatch(/\d+(?:\.\d+)?\s*cm\b/);
      }
    }
  });
});
