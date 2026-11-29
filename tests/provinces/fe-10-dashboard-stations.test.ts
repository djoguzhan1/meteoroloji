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
  usePathname: () => "/dashboard"
}));

import DashboardView, {
  buildAlertRulePayload,
  evaluateRule,
  getSmartDefaultThreshold,
  normalizeName,
  parseAlertThresholdInput,
  resolveBundleForAlertRule,
  resolveStationTemporalTelemetry,
  sanitizeDashboardTextForProvince,
  toDisplayRuleThreshold,
  toMetricThreshold
} from "../../components/DashboardView";
import { WeatherProvider } from "../../context/WeatherContext";
import type { ProvinceClientSummary } from "../../lib/provinces/types";
import { resolveActiveTemporalView } from "../../lib/temporal-view";
import {
  formatDistance,
  formatElevation,
  formatPrecip,
  formatTempDelta,
  formatTemperature,
  formatWindSpeed
} from "../../lib/weather-client";
import type {
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  KalmanCalibrationSummary,
  MetarObservation,
  ModelVerificationRow,
  PrecipPhase,
  PrecipType,
  SoundingLevel,
  WeatherAlertRule,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function buildSoundingForElevation(
  surfaceTempC: number,
  elevationM: number,
  freezingLevelM: number
): SoundingLevel[] {
  const pSurf = elevationM >= 1800 ? 810 : elevationM >= 1000 ? 895 : 1013;
  return [
    {
      pressure: pSurf,
      altitudeM: elevationM,
      temperature: surfaceTempC,
      dewPoint: surfaceTempC - 2.4,
      humidity: 80,
      windSpeedKt: 14,
      windDirection: 30
    },
    {
      pressure: 700,
      altitudeM: Math.max(elevationM + 600, freezingLevelM + 400),
      temperature: surfaceTempC <= 0 ? surfaceTempC - 5.5 : -3.2,
      dewPoint: surfaceTempC <= 0 ? surfaceTempC - 7.5 : -5.4,
      humidity: 78,
      windSpeedKt: 24,
      windDirection: 45
    },
    {
      pressure: 500,
      altitudeM: 5540,
      temperature: -22.5,
      dewPoint: -28.0,
      humidity: 58,
      windSpeedKt: 38,
      windDirection: 60
    }
  ];
}

interface TestBundleOptions {
  location: GeoLocation;
  provinceSummary?: ProvinceClientSummary | null;
  temperatureC: number;
  windSpeedKmh?: number;
  precipitationMm?: number;
  precipProbabilityPct?: number;
  precipType?: PrecipType;
  precipPhase?: PrecipPhase;
  airSnowCm?: number;
  airSnowProbPct?: number;
  snowpackDepthCm?: number;
  snowLineElevationM?: number | null;
  freezingLevelM?: number | null;
  temp850hPa?: number;
  europeanAqi?: number;
  stations?: MetarObservation[];
  calibration?: KalmanCalibrationSummary;
  verificationRows?: ModelVerificationRow[];
  activeRegimeLabel?: string;
  microclimateTags?: string[];
  waterBodyLabelTr?: string | null;
  seaOrLakeTempC?: number | null;
  hour6Overrides?: Partial<HourlyPoint>;
}

function createScenarioBundle(opts: TestBundleOptions): WeatherBundle {
  const {
    location,
    provinceSummary = null,
    temperatureC,
    windSpeedKmh = 18,
    precipitationMm = 0,
    precipProbabilityPct = 15,
    precipType = precipitationMm > 0 ? "rain" : "none",
    precipPhase = precipitationMm > 0 ? "rain" : "none",
    airSnowCm = 0,
    airSnowProbPct = 0,
    snowpackDepthCm = 0,
    snowLineElevationM = null,
    freezingLevelM = 2200,
    temp850hPa = 2.5,
    europeanAqi = 22,
    stations = [],
    calibration,
    verificationRows = [],
    activeRegimeLabel,
    microclimateTags = [],
    waterBodyLabelTr = null,
    seaOrLakeTempC = null,
    hour6Overrides
  } = opts;

  const elevM = location.elevation ?? 100;
  const fetchedAt = "2026-11-29T09:00:00.000Z";
  const sounding = buildSoundingForElevation(
    temperatureC,
    elevM,
    freezingLevelM ?? Math.max(elevM, 1800)
  );

  const hourly: HourlyPoint[] = Array.from({ length: 12 }, (_, idx) => {
    const hourNum = (12 + idx) % 24;
    const hh = String(hourNum).padStart(2, "0");
    const basePoint: HourlyPoint = {
      time: `2026-11-29T${hh}:00`,
      hourLabel: `${hh}:00`,
      dayLabel: "Bugün",
      temperature: Number((temperatureC - idx * 0.2).toFixed(1)),
      apparentTemperature: Number((temperatureC - 2.1 - idx * 0.2).toFixed(1)),
      wetBulbC: Number((temperatureC - 1.4 - idx * 0.2).toFixed(1)),
      humidity: 76,
      dewPoint: Number((temperatureC - 3.2 - idx * 0.2).toFixed(1)),
      pressure: 1017.6,
      windSpeed: windSpeedKmh,
      windGusts: Math.round(windSpeedKmh * 1.4),
      windDirection: 35,
      cloudCover: precipitationMm > 0 ? 88 : 36,
      visibilityKm: precipitationMm > 0 ? 7.5 : 18,
      uvIndex: 1.8,
      precipitation: precipitationMm,
      precipProbability: precipProbabilityPct,
      precipConsensus: {
        agreeingModels: precipitationMm >= 0.1 ? 7 : 1,
        totalModels: 8,
        minMm: precipitationMm >= 0.1 ? Number((precipitationMm * 0.7).toFixed(1)) : 0,
        medianMm: precipitationMm,
        maxMm: Number((precipitationMm * 1.3 + 0.1).toFixed(1))
      },
      precipType,
      precipPhase,
      snowLineElevationM,
      rainAccum: precipPhase === "rain" ? Number((precipitationMm * (idx + 1)).toFixed(1)) : 0,
      snowAccum: airSnowCm > 0 ? Number((airSnowCm * (idx + 1)).toFixed(1)) : 0,
      airSnowCm,
      airSnowProbPct,
      groundSnowCm: airSnowCm > 0 ? Number((airSnowCm * 0.85).toFixed(1)) : 0,
      roadSnowCm: airSnowCm > 0 ? Number((airSnowCm * 0.6).toFixed(1)) : 0,
      snowpackDepthCm,
      snowSlr: airSnowCm > 0 ? 12 : 10,
      weatherCode:
        precipPhase === "snow"
          ? 73
          : precipitationMm >= 0.1
            ? 61
            : 2,
      condition:
        precipPhase === "snow"
          ? "Kar Yağışlı"
          : precipitationMm >= 0.1
            ? "Yağmurlu"
            : "Parçalı Bulutlu",
      isStorm: false,
      stormScore: 12,
      solarElevationDeg: 22,
      daylight: 0.68,
      cape: 35,
      cin: 0,
      liftedIndex: 2.8,
      freezingLevelM,
      temp850hPa
    };

    if (idx === 6 && hour6Overrides) {
      return { ...basePoint, ...hour6Overrides };
    }
    return basePoint;
  });

  const day0: DailyPoint = {
    date: "2026-11-29",
    dayName: "Bugün",
    tempMax: Number((temperatureC + 3.2).toFixed(1)),
    tempMin: Number((temperatureC - 4.4).toFixed(1)),
    weatherCode: hourly[0].weatherCode,
    condition: hourly[0].condition,
    precipSum: Number((precipitationMm * 6).toFixed(1)),
    precipProbabilityMax: precipProbabilityPct,
    windSpeedMax: Math.round(windSpeedKmh * 1.4),
    uvIndexMax: 2.5,
    sunrise: "2026-11-29T07:45",
    sunset: "2026-11-29T17:20"
  };

  return {
    location,
    provinceSummary,
    source: "hybrid-nwp-verified",
    fetchedAt,
    timezone: location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: location.countryCode === "GB" ? 0 : 10800,
    current: {
      time: "2026-11-29T12:00",
      temperature: temperatureC,
      apparentTemperature: Number((temperatureC - 2.1).toFixed(1)),
      wetBulbC: Number((temperatureC - 1.4).toFixed(1)),
      humidity: 76,
      dewPoint: Number((temperatureC - 3.2).toFixed(1)),
      pressure: 1017.6,
      pressureDelta3h: 0.6,
      pressureTrend: "yükseliyor",
      pressureTrendDetail: "Yavaş yükseliyor",
      windSpeed: windSpeedKmh,
      windGusts: Math.round(windSpeedKmh * 1.4),
      windDirection: 35,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: hourly[0].cloudCover,
      visibilityKm: hourly[0].visibilityKm,
      uvIndex: 1.8,
      uvLabel: "Düşük",
      precipitation: precipitationMm,
      precipProbability: precipProbabilityPct,
      precipConsensus: hourly[0].precipConsensus,
      precipType,
      precipPhase,
      snowLineElevationM,
      airSnowCmHr: airSnowCm,
      groundSnowCmHr: hourly[0].groundSnowCm,
      roadSnowCmHr: hourly[0].roadSnowCm,
      snowpackDepthCm,
      snowSlr: hourly[0].snowSlr,
      weatherCode: hourly[0].weatherCode,
      condition: hourly[0].condition,
      isStorm: false,
      stormScore: 12,
      isDay: true,
      solarElevationDeg: 22,
      daylight: 0.68,
      sunrise: day0.sunrise,
      sunset: day0.sunset,
      temp850hPa
    },
    airQuality: {
      europeanAqi,
      categoryIndex: 2,
      label: "Makul",
      dominantPollutant: "PM2.5",
      dominantValueText: "8 µg/m³",
      pm25: 8,
      pm10: 15,
      ozone: 46,
      no2: 11,
      so2: 3,
      dust: 4
    },
    hourly,
    daily: [day0],
    sounding,
    hourlySoundings: hourly.map(() => sounding),
    nativeConvective: {
      cape: 35,
      cin: 0,
      liftedIndex: 2.8,
      freezingLevelM
    },
    hybrid: {
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      confidencePct: 93,
      tempSpreadC: 0.7,
      pressureSpreadHpa: 0.4,
      currentBreakdown: {
        temperature: {
          ecmwfIfs: temperatureC,
          ecmwfAifs: Number((temperatureC - 0.2).toFixed(1)),
          icon: Number((temperatureC + 0.1).toFixed(1)),
          ukmo: temperatureC,
          gfs: Number((temperatureC + 0.3).toFixed(1))
        },
        pressure: {
          ecmwfIfs: 1017.6,
          ecmwfAifs: 1017.5,
          icon: 1017.7,
          ukmo: 1017.6,
          gfs: 1017.4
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
          ecmwfIfs: precipitationMm,
          ecmwfAifs: precipitationMm,
          icon: precipitationMm,
          ukmo: precipitationMm,
          gfs: precipitationMm
        }
      },
      verification: {
        mode: stations.length > 0 ? "live-mgm-mesh" : "wmo-prior",
        station: stations[0] ?? null,
        stations,
        matchedHours: 48,
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon",
          precipitation: "icon"
        },
        calibration,
        rows: verificationRows
      },
      attributions: [],
      engineMeta: {
        activeRegime: "SYNOPTIC_FLOW",
        activeRegimeLabel: activeRegimeLabel ?? "Sinoptik Akış Rejimi",
        verticalMechanism: "STANDARD_LAPSE",
        froudeNumber: 1.1,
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
        ltbrIsolated: false,
        provinceCode: location.provinceCode,
        provinceName: provinceSummary?.provinceName ?? location.name,
        calibrationTier:
          location.provinceCode === "GLOBAL"
            ? "GLOBAL"
            : provinceSummary?.calibrationTier === "TIER_B_DONOR_KALMAN"
              ? "TIER_B_DONOR_ALARO"
              : "TIER_A_EMPIRICAL_WMO",
        waterBodyLabelTr,
        seaOrLakeTempC,
        activeMicroclimateTags: microclimateTags
      }
    }
  };
}

describe("FE-10: DashboardView Negatif Ondalıklı Don Uyarıları, Rakım/İlçe İzolasyonu ve 81 İl + GLOBAL Sıfır Sızıntı", () => {
  it("1. (a) Zorunlu export kilitleri, readFileSync kaynak-metin kilitleri ve 'use client' istemci paketi saflığı %100 korunur", () => {
    expect(typeof evaluateRule).toBe("function");
    expect(typeof getSmartDefaultThreshold).toBe("function");
    expect(typeof normalizeName).toBe("function");
    expect(typeof resolveBundleForAlertRule).toBe("function");
    expect(typeof toDisplayRuleThreshold).toBe("function");
    expect(typeof toMetricThreshold).toBe("function");
    expect(typeof DashboardView).toBe("function");

    const dashSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/DashboardView.tsx"),
      "utf-8"
    );

    expect(dashSrc.startsWith('"use client";')).toBe(true);
    expect(dashSrc).toContain('type="text"');
    expect(dashSrc).toContain('inputMode="decimal"');
    expect(dashSrc).toContain(
      'if (alertMetric !== "temperature" && rawNumericInput < 0)'
    );
    expect(dashSrc).toContain(
      "relative z-30 flex flex-wrap items-center justify-between"
    );

    const forbiddenServerImports = [
      /from\s+["']@?\/?\.?\.?\/?lib\/provinces\/specs\//,
      /from\s+["']@?\/?\.?\.?\/?lib\/provinces\/emos-weights/,
      /from\s+["']@?\/?\.?\.?\/?lib\/provinces\/catalog-1102/,
      /from\s+["']@?\/?\.?\.?\/?lib\/provinces\/mgm-national-live/,
      /from\s+["']@?\/?\.?\.?\/?lib\/provinces\/registry/,
      /from\s+["']@?\/?\.?\.?\/?lib\/weather["']/
    ];
    for (const pattern of forbiddenServerImports) {
      expect(
        pattern.test(dashSrc),
        `DashboardView.tsx yasaklı sunucu modülü içeriyor: ${pattern.source}`
      ).toBe(false);
    }
  });

  it("2. (b) Negatif ondalıklı don uyarıları ('-0.4 °C', '-2.5 °C', '-15 °C', '-18.5 °C', '-0,4', geçici '-') hem metrik hem emperyal birimde kayıpsız ayrıştırılır ve evaluateRule ile doğrulanır", () => {
    // Geçici yazım durumları ('-', '-.', '') 0'a zorlanmaz, eksi/virgül/nokta yutulmaz
    const transientMinus = parseAlertThresholdInput("-");
    expect(transientMinus.isTransientIncomplete).toBe(true);
    expect(Number.isNaN(transientMinus.numericValue)).toBe(true);

    const transientNegDot = parseAlertThresholdInput("-.");
    expect(transientNegDot.isTransientIncomplete).toBe(true);
    expect(Number.isNaN(transientNegDot.numericValue)).toBe(true);

    // Noktalı, virgüllü ve Unicode eksi işaretli negatif ondalıklar kusursuz ayrıştırılır
    expect(parseAlertThresholdInput("-0.4").numericValue).toBe(-0.4);
    expect(parseAlertThresholdInput("-0,4").numericValue).toBe(-0.4);
    expect(parseAlertThresholdInput("−0,4").numericValue).toBe(-0.4);
    expect(parseAlertThresholdInput("-2.5").numericValue).toBe(-2.5);
    expect(parseAlertThresholdInput("-15").numericValue).toBe(-15);
    expect(parseAlertThresholdInput("-18.5").numericValue).toBe(-18.5);
    expect(parseAlertThresholdInput("-18,5").numericValue).toBe(-18.5);
    expect(Object.is(parseAlertThresholdInput("-0").numericValue, 0)).toBe(true);

    const erzurumLoc: GeoLocation = {
      id: "tr-25-erzurum-merkez",
      name: "Erzurum",
      district: "Yakutiye",
      provinceCode: "TR-25",
      country: "Türkiye",
      countryCode: "TR",
      lat: 39.9043,
      lon: 41.2679,
      elevation: 1890,
      timezone: "Europe/Istanbul"
    };

    // 1) Hafif Tarımsal Don Kuralı: < -0.4 °C (Metrik kayıt -> Metrik & Emperyal değerlendirme)
    const ruleMinus04Metric: WeatherAlertRule = {
      id: "frost-04c",
      ...buildAlertRulePayload({
        location: erzurumLoc,
        metric: "temperature",
        operator: "<",
        rawNumericInput: parseAlertThresholdInput("-0,4").numericValue,
        unit: "metric"
      })
    };

    expect(ruleMinus04Metric.threshold).toBe(-0.4);
    expect(ruleMinus04Metric.sourceValue).toBe(-0.4);
    expect(toDisplayRuleThreshold(ruleMinus04Metric, "metric")).toBe(-0.4);
    // (-0.4 * 9/5) + 32 = 31.28 -> 31.3 °F
    expect(toDisplayRuleThreshold(ruleMinus04Metric, "imperial")).toBe(31.3);

    const bundleAtMinus05C = createScenarioBundle({
      location: erzurumLoc,
      temperatureC: -0.5
    });
    const bundleAtExactMinus04C = createScenarioBundle({
      location: erzurumLoc,
      temperatureC: -0.4
    });
    const bundleAtMinus02C = createScenarioBundle({
      location: erzurumLoc,
      temperatureC: -0.2
    });

    // -0.5 °C < -0.4 °C -> tetiklenir (Metrik & Emperyal: 31.1 °F < 31.3 °F)
    const eval04TrigM = evaluateRule(ruleMinus04Metric, bundleAtMinus05C, "metric");
    expect(eval04TrigM).toEqual({
      triggered: true,
      currentVal: -0.5,
      displayThreshold: -0.4
    });
    const eval04TrigI = evaluateRule(ruleMinus04Metric, bundleAtMinus05C, "imperial");
    expect(eval04TrigI).toEqual({
      triggered: true,
      currentVal: 31.1,
      displayThreshold: 31.3
    });

    // Tam sınırda (-0.4 °C < -0.4 °C ve 31.3 °F < 31.3 °F) görsel paradoks oluşmaz -> false
    expect(evaluateRule(ruleMinus04Metric, bundleAtExactMinus04C, "metric").triggered).toBe(
      false
    );
    expect(
      evaluateRule(ruleMinus04Metric, bundleAtExactMinus04C, "imperial").triggered
    ).toBe(false);

    // -0.2 °C -> tetiklenmez
    expect(evaluateRule(ruleMinus04Metric, bundleAtMinus02C, "metric").triggered).toBe(
      false
    );
    expect(evaluateRule(ruleMinus04Metric, bundleAtMinus02C, "imperial").triggered).toBe(
      false
    );

    // 2) Şiddetli Kış Ayazı Kuralı: < -18.5 °C (Metrik kayıt -> Metrik & Emperyal değerlendirme)
    const ruleMinus185Metric: WeatherAlertRule = {
      id: "frost-185c",
      ...buildAlertRulePayload({
        location: erzurumLoc,
        metric: "temperature",
        operator: "<",
        rawNumericInput: parseAlertThresholdInput("-18.5").numericValue,
        unit: "metric"
      })
    };

    expect(ruleMinus185Metric.threshold).toBe(-18.5);
    expect(toDisplayRuleThreshold(ruleMinus185Metric, "metric")).toBe(-18.5);
    // (-18.5 * 9/5) + 32 = -1.3 °F
    expect(toDisplayRuleThreshold(ruleMinus185Metric, "imperial")).toBe(-1.3);

    const bundleMinus192C = createScenarioBundle({
      location: erzurumLoc,
      temperatureC: -19.2
    });
    const bundleMinus180C = createScenarioBundle({
      location: erzurumLoc,
      temperatureC: -18.0
    });

    expect(evaluateRule(ruleMinus185Metric, bundleMinus192C, "metric")).toEqual({
      triggered: true,
      currentVal: -19.2,
      displayThreshold: -18.5
    });
    expect(evaluateRule(ruleMinus185Metric, bundleMinus192C, "imperial")).toEqual({
      triggered: true,
      currentVal: -2.6,
      displayThreshold: -1.3
    });
    expect(evaluateRule(ruleMinus185Metric, bundleMinus180C, "metric").triggered).toBe(
      false
    );
    expect(evaluateRule(ruleMinus185Metric, bundleMinus180C, "imperial").triggered).toBe(
      false
    );

    // 3) Doğrudan Emperyal Birimde (-0.4 °F ve -18.5 °F) Kaydedilen Kurallar: Sıfır IEEE-754 Sapması
    const ruleMinus04Imperial: WeatherAlertRule = {
      id: "frost-04f",
      ...buildAlertRulePayload({
        location: erzurumLoc,
        metric: "temperature",
        operator: "<",
        rawNumericInput: -0.4,
        unit: "imperial"
      })
    };
    expect(ruleMinus04Imperial.threshold).toBeCloseTo(-18, 12);
    expect(toDisplayRuleThreshold(ruleMinus04Imperial, "imperial")).toBe(-0.4);
    expect(toDisplayRuleThreshold(ruleMinus04Imperial, "metric")).toBe(-18);

    const ruleMinus185Imperial: WeatherAlertRule = {
      id: "frost-185f",
      ...buildAlertRulePayload({
        location: erzurumLoc,
        metric: "temperature",
        operator: "<",
        rawNumericInput: -18.5,
        unit: "imperial"
      })
    };
    expect(toDisplayRuleThreshold(ruleMinus185Imperial, "imperial")).toBe(-18.5);
    expect(toDisplayRuleThreshold(ruleMinus185Imperial, "metric")).toBe(-28.1);
    expect(toDisplayRuleThreshold(ruleMinus185Imperial, "imperial")).toBe(-18.5);

    const bundleMinus29C = createScenarioBundle({
      location: erzurumLoc,
      temperatureC: -29.0 // -20.2 °F < -18.5 °F
    });
    expect(evaluateRule(ruleMinus185Imperial, bundleMinus29C, "imperial")).toEqual({
      triggered: true,
      currentVal: -20.2,
      displayThreshold: -18.5
    });
    expect(evaluateRule(ruleMinus185Imperial, bundleMinus29C, "metric")).toEqual({
      triggered: true,
      currentVal: -29,
      displayThreshold: -28.1
    });
  });

  it("3. (c) Konum / İlçe / Rakım İzolasyonu: Kayseri (1054 m) vs Erciyes (2215 m) ve Kadıköy vs Üsküdar birbirinin uyarı kuralını asla tetiklemez", () => {
    const kayseriMerkez: GeoLocation = {
      id: "tr-38-kayseri-merkez",
      name: "Kayseri",
      district: "Melikgazi",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.7205,
      lon: 35.4894,
      elevation: 1054,
      timezone: "Europe/Istanbul"
    };

    const erciyesKayak: GeoLocation = {
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      district: "Erciyes",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5419,
      lon: 35.5297,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };

    // Kayseri +4.2 °C (don yok), Erciyes -9.8 °C (sert don ve fırtına var)
    const kayseriBundle = createScenarioBundle({
      location: kayseriMerkez,
      temperatureC: 4.2,
      windSpeedKmh: 16
    });
    const erciyesBundle = createScenarioBundle({
      location: erciyesKayak,
      temperatureC: -9.8,
      windSpeedKmh: 68
    });

    const kayseriFrostPayload = buildAlertRulePayload({
      location: kayseriMerkez,
      bundle: kayseriBundle,
      metric: "temperature",
      operator: "<",
      rawNumericInput: -2.5,
      unit: "metric"
    });
    expect(kayseriFrostPayload).toMatchObject({
      cityId: "tr-38-kayseri-merkez",
      cityName: "Kayseri",
      lat: 38.7205,
      lon: 35.4894,
      elevation: 1054,
      district: "Melikgazi",
      provinceCode: "TR-38"
    });

    const kayseriFrostRule: WeatherAlertRule = {
      id: "alert-kayseri-frost",
      ...kayseriFrostPayload
    };

    const erciyesGaleRule: WeatherAlertRule = {
      id: "alert-erciyes-gale",
      ...buildAlertRulePayload({
        location: erciyesKayak,
        bundle: erciyesBundle,
        metric: "windSpeed",
        operator: ">",
        rawNumericInput: 55,
        unit: "metric"
      })
    };

    // Sadece Erciyes (2215 m) yüklüyken veya activeBundle iken Kayseri (1054 m) kuralı ASLA eşleşmez!
    expect(
      resolveBundleForAlertRule(
        kayseriFrostRule,
        [erciyesKayak],
        { [erciyesKayak.id]: erciyesBundle },
        erciyesBundle
      )
    ).toBeUndefined();

    // Kasıtlı olarak aynı "Kayseri" adı ve aynı yatay koordinatla fakat 2215 m rakımla gelen özel zirve pini bile 65 m bariyerine takılır!
    const sameNameHighPin: GeoLocation = {
      id: "custom-kayseri-summit",
      name: "Kayseri",
      provinceCode: "TR-38",
      country: "Türkiye",
      lat: 38.7205,
      lon: 35.4894,
      elevation: 2215
    };
    const sameNameHighBundle = createScenarioBundle({
      location: sameNameHighPin,
      temperatureC: -11.4
    });
    expect(
      resolveBundleForAlertRule(
        kayseriFrostRule,
        [sameNameHighPin],
        { [sameNameHighPin.id]: sameNameHighBundle },
        sameNameHighBundle
      )
    ).toBeUndefined();

    // Her iki istasyon birlikte yüklüyken her kural kendi istasyonunun paketini bulur
    const bothFavs = [kayseriMerkez, erciyesKayak];
    const bothMap = {
      [kayseriMerkez.id]: kayseriBundle,
      [erciyesKayak.id]: erciyesBundle
    };
    const resolvedKayseri = resolveBundleForAlertRule(
      kayseriFrostRule,
      bothFavs,
      bothMap,
      erciyesBundle
    );
    const resolvedErciyes = resolveBundleForAlertRule(
      erciyesGaleRule,
      bothFavs,
      bothMap,
      kayseriBundle
    );
    expect(resolvedKayseri).toBe(kayseriBundle);
    expect(resolvedErciyes).toBe(erciyesBundle);
    expect(evaluateRule(kayseriFrostRule, resolvedKayseri, "metric").triggered).toBe(
      false
    );
    expect(evaluateRule(erciyesGaleRule, resolvedErciyes, "metric").triggered).toBe(
      true
    );

    // Komşu İlçeler İzolasyonu: Kadıköy (25 m) vs Üsküdar (20 m) — < 0.018° ve < 65 m içinde bile birbirini tetiklemez!
    const kadikoyLoc: GeoLocation = {
      id: "tr-34-kadikoy",
      name: "Kadıköy",
      district: "Kadıköy",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.005,
      lon: 29.018,
      elevation: 25
    };
    const uskudarLoc: GeoLocation = {
      id: "tr-34-uskudar",
      name: "Üsküdar",
      district: "Üsküdar",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.016,
      lon: 29.015,
      elevation: 20
    };
    const uskudarStormBundle = createScenarioBundle({
      location: uskudarLoc,
      temperatureC: 11.2,
      windSpeedKmh: 62,
      precipProbabilityPct: 90
    });

    const kadikoyWindRule: WeatherAlertRule = {
      id: "alert-kadikoy-wind",
      ...buildAlertRulePayload({
        location: kadikoyLoc,
        metric: "windSpeed",
        operator: ">",
        rawNumericInput: 45,
        unit: "metric"
      })
    };

    expect(
      resolveBundleForAlertRule(
        kadikoyWindRule,
        [uskudarLoc],
        { [uskudarLoc.id]: uskudarStormBundle },
        uskudarStormBundle
      )
    ).toBeUndefined();

    // Eski tip (district alanı olmadan, özel ID ile kaydedilmiş) Kadıköy kuralı da Üsküdar paketini eşleştirmez
    const legacyKadikoyRule: WeatherAlertRule = {
      id: "legacy-kadikoy",
      cityId: "fav-kadikoy-custom",
      cityName: "Kadıköy",
      lat: 41.005,
      lon: 29.018,
      elevation: 25,
      metric: "precipProbability",
      operator: ">",
      threshold: 70,
      enabled: true
    };
    expect(
      resolveBundleForAlertRule(
        legacyKadikoyRule,
        [{ ...uskudarLoc, id: "fav-uskudar-custom" }],
        { "fav-uskudar-custom": uskudarStormBundle },
        uskudarStormBundle
      )
    ).toBeUndefined();
  });

  it("4. (c/d) Erzurum (TR-25), Trabzon (TR-61) ve Londra (GLOBAL) SSR çıktısında sıfır Bursa/Uludağ/WMO 17116/LTBR/Marmara sızıntısı ve tam istasyon/Kalman/RMSE-MAE-Brier/TemporalView paritesi sağlanır", () => {
    const leakRegex = /bursa|uludağ|uludag|17116|ltbr|marmara/i;

    const sampleRows: ModelVerificationRow[] = [
      {
        modelKey: "ecmwfIfs",
        label: "ECMWF IFS 9km",
        resolution: "9 km HRES",
        tempRmseC: 0.84,
        tempUbRmseC: 0.76,
        tempBiasC: -0.18,
        tempMaeC: 0.61,
        pressureRmseHpa: 0.5,
        windRmseKmh: 3.4,
        dewPointRmseC: 0.9,
        precipBrier: 0.048,
        matchedHours: 48,
        weightsPct: { temperature: 34, pressure: 35, wind: 28, precipitation: 31 }
      },
      {
        modelKey: "icon",
        label: "DWD ICON-EU",
        resolution: "7 km",
        tempRmseC: 0.95,
        tempUbRmseC: 0.89,
        tempBiasC: 0.12,
        tempMaeC: 0.72,
        pressureRmseHpa: 0.6,
        windRmseKmh: 3.1,
        dewPointRmseC: 1.0,
        precipBrier: 0.041,
        matchedHours: 48,
        weightsPct: { temperature: 26, pressure: 25, wind: 32, precipitation: 34 }
      }
    ];

    // SENARYO 1: ERZURUM (TR-25, 1890 m) — Çoklu MGM/METAR İstasyonu + Kar Yağışı + Kirli Sızıntı Enjeksiyonu Kalkanı
    const erzurumLoc: GeoLocation = {
      id: "tr-25-erzurum-merkez",
      name: "Erzurum",
      district: "Yakutiye",
      provinceCode: "TR-25",
      country: "Türkiye",
      countryCode: "TR",
      lat: 39.9043,
      lon: 41.2679,
      elevation: 1890,
      timezone: "Europe/Istanbul"
    };
    const erzurumSummary: ProvinceClientSummary = {
      provinceCode: "TR-25",
      plateNumber: 25,
      provinceName: "Erzurum",
      climateRegion: "DOGU_ANADOLU",
      calibrationTier: "TIER_A_WMO",
      canonicalCenter: {
        id: "tr-25-erzurum-merkez",
        name: "Erzurum",
        stationLabel: "Erzurum · Merkez (WMO 17096)",
        lat: 39.9043,
        lon: 41.2679,
        elevationM: 1890
      },
      mgmMeshStationCount: 21,
      activeWaterBodies: [],
      cumulusStageId: "anadolu",
      curatedSubLocations: []
    };
    const erzurumStations: MetarObservation[] = [
      {
        icaoId: "MGM-17096",
        stationName: "Erzurum Bölge",
        distanceKm: 1.8,
        elevationM: 1860,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "MGM 17096",
        tempC: -10.4,
        dewPointC: -12.1,
        windSpeedKmh: 19,
        windGustKmh: 28,
        windDirectionDeg: 45,
        qnhHpa: 1021,
        visibilityKm: 4.5,
        wxString: "-SN"
      },
      {
        icaoId: "LTCE",
        stationName: "Erzurum Havalimanı",
        distanceKm: 11.4,
        elevationM: 1757,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "LTCE 290850Z",
        tempC: -12.6,
        dewPointC: -14.0,
        windSpeedKmh: 22,
        windGustKmh: 34,
        windDirectionDeg: 60,
        qnhHpa: 1022,
        visibilityKm: 3.2,
        wxString: "-SN"
      },
      {
        icaoId: "MGM-18255",
        stationName: "Palandöken Ejder",
        distanceKm: 8.5,
        elevationM: 3176,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "MGM 18255",
        tempC: -18.9,
        dewPointC: -20.5,
        windSpeedKmh: 46,
        windGustKmh: 68,
        windDirectionDeg: 180,
        qnhHpa: 1018,
        visibilityKm: 1.5,
        wxString: "+SN"
      },
      // Kasıtlı kirli istasyon (savunma katmanı tarafından süzülmeli!)
      {
        icaoId: "LTBR",
        stationName: "Bursa Yenişehir",
        distanceKm: 920,
        elevationM: 233,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "LTBR",
        tempC: 9.2,
        dewPointC: 5.0,
        windSpeedKmh: 10,
        windGustKmh: 15,
        windDirectionDeg: 90,
        qnhHpa: 1016,
        visibilityKm: 10,
        wxString: null
      }
    ];

    const erzurumBundle = createScenarioBundle({
      location: erzurumLoc,
      provinceSummary: erzurumSummary,
      temperatureC: -10.4,
      windSpeedKmh: 19,
      precipitationMm: 2.6,
      precipProbabilityPct: 86,
      precipType: "snow",
      precipPhase: "snow",
      airSnowCm: 3.1,
      airSnowProbPct: 88,
      snowpackDepthCm: 24,
      snowLineElevationM: 1450,
      freezingLevelM: 1890,
      temp850hPa: -9.5,
      stations: erzurumStations,
      calibration: {
        active: true,
        stationCount: 3,
        stationIds: ["17096", "LTCE", "18255", "LTBR", "17116"],
        envLapseRateCPerKm: -5.8,
        nowcastTempDeltaC: -0.9,
        nowcastKalmanGain: 0.78,
        ensembleMembers: 51,
        meanTempBiasRemovedC: -1.1
      },
      verificationRows: sampleRows,
      // Kasıtlı kirli rejim metni enjeksiyonu da sıfır sızıntı kalkanıyla temizlenmelidir
      activeRegimeLabel: "Bursa Uludağ Marmara Akışı",
      microclimateTags: ["Palandöken Alpin Havza", "Uludağ Fön Sızıntısı"],
      hour6Overrides: {
        precipitation: 4.2,
        precipProbability: 94,
        snowLineElevationM: 1320,
        freezingLevelM: 1890,
        temperature: -13.2
      }
    });

    const erzurumHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: erzurumBundle,
        initialLocation: erzurumLoc }, React.createElement(DashboardView))
    );

    expect(leakRegex.test(erzurumHtml)).toBe(false);
    expect(erzurumHtml).toContain("TR-25 Erzurum");
    expect(erzurumHtml).toContain("Erzurum Bölge");
    expect(erzurumHtml).toContain("Erzurum Havalimanı");
    expect(erzurumHtml).toContain("Palandöken Ejder");
    expect(erzurumHtml).toContain("Palandöken Alpin Havza");
    // Çoklu istasyon rakım, mesafe, sıcaklık ve rüzgar gösterimi
    expect(erzurumHtml).toContain(formatElevation(1860, "metric"));
    expect(erzurumHtml).toContain(formatElevation(1757, "metric"));
    expect(erzurumHtml).toContain(formatElevation(3176, "metric"));
    expect(erzurumHtml).toContain(formatDistance(1.8, "metric"));
    expect(erzurumHtml).toContain(formatDistance(11.4, "metric"));
    expect(erzurumHtml).toContain(
      formatTemperature(-12.6, "metric", { decimals: 1, showUnit: true })
    );
    expect(erzurumHtml).toContain(formatWindSpeed(46, "metric"));
    // Kalman ve RMSE / MAE / Brier tablosu
    expect(erzurumHtml).toContain("Kalman Kalibrasyonu");
    expect(erzurumHtml).toContain(
      formatTempDelta(0.76, "metric", { decimals: 2, signed: false, showUnit: true })
    );
    expect(erzurumHtml).toContain(
      formatTempDelta(0.61, "metric", { decimals: 2, signed: false, showUnit: true })
    );
    expect(erzurumHtml).toContain("0.048");
    expect(erzurumHtml).toContain("0.041");

    // Hava sekmesi (resolveActiveTemporalView) ile %100 sayısal parite (frameIndex = 0 ve frameIndex = 6)
    const erzurumTv0 = resolveActiveTemporalView(erzurumBundle, 0);
    const erzurumDash0 = resolveStationTemporalTelemetry(erzurumBundle, 0);
    expect(erzurumDash0.precipitationMm).toBe(erzurumTv0.telemetry.precipitation);
    expect(erzurumDash0.precipProbabilityPct).toBe(
      Math.round(erzurumTv0.telemetry.precipProbability)
    );
    expect(erzurumDash0.snowLineM).toBe(erzurumTv0.telemetry.snowLineM);
    expect(erzurumDash0.freezingLevelM).toBe(erzurumTv0.telemetry.freezingLevelM);
    expect(erzurumHtml).toContain(formatPrecip(erzurumTv0.telemetry.precipitation, "metric"));
    expect(erzurumHtml).toContain(`%${Math.round(erzurumTv0.telemetry.precipProbability)}`);
    expect(erzurumHtml).toContain(formatElevation(erzurumTv0.telemetry.snowLineM, "metric"));
    expect(erzurumHtml).toContain(
      formatElevation(erzurumTv0.telemetry.freezingLevelM, "metric")
    );

    const erzurumTv6 = resolveActiveTemporalView(erzurumBundle, 6);
    const erzurumDash6 = resolveStationTemporalTelemetry(erzurumBundle, 6);
    expect(erzurumDash6.precipitationMm).toBe(erzurumTv6.telemetry.precipitation);
    expect(erzurumDash6.precipProbabilityPct).toBe(
      Math.round(erzurumTv6.telemetry.precipProbability)
    );
    expect(erzurumDash6.snowLineM).toBe(erzurumTv6.telemetry.snowLineM);
    expect(erzurumDash6.freezingLevelM).toBe(erzurumTv6.telemetry.freezingLevelM);

    // SENARYO 2: TRABZON (TR-61, 39 m) — Kıyı Deniz Suyu + Çoklu İstasyon + Kar/Donma Sınırı Paritesi
    const trabzonLoc: GeoLocation = {
      id: "trabzon-tr",
      name: "Trabzon",
      admin1: "Trabzon",
      provinceCode: "TR-61",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0027,
      lon: 39.7168,
      elevation: 39,
      timezone: "Europe/Istanbul"
    };
    const trabzonSummary: ProvinceClientSummary = {
      provinceCode: "TR-61",
      plateNumber: 61,
      provinceName: "Trabzon",
      climateRegion: "KARADENIZ",
      calibrationTier: "TIER_A_WMO",
      canonicalCenter: {
        id: "tr-61-trabzon-merkez",
        name: "Trabzon",
        stationLabel: "Trabzon · Merkez (WMO 17038)",
        lat: 41.0027,
        lon: 39.7168,
        elevationM: 39
      },
      mgmMeshStationCount: 16,
      activeWaterBodies: [
        {
          id: "BLACK_SEA_EAST",
          labelTr: "Doğu Karadeniz",
          kind: "open_sea",
          liveTempC: 14.8,
          upperHpa: 850
        }
      ],
      cumulusStageId: "anadolu",
      curatedSubLocations: []
    };
    const trabzonBundle = createScenarioBundle({
      location: trabzonLoc,
      provinceSummary: trabzonSummary,
      temperatureC: 7.4,
      windSpeedKmh: 26,
      precipitationMm: 3.6,
      precipProbabilityPct: 88,
      precipType: "rain",
      precipPhase: "rain",
      snowLineElevationM: 1350,
      freezingLevelM: 1620,
      temp850hPa: 0.4,
      waterBodyLabelTr: "Doğu Karadeniz",
      seaOrLakeTempC: 14.8,
      activeRegimeLabel: "Doğu Karadeniz Orografik Yamaç Yağışı",
      stations: [
        {
          icaoId: "LTCG",
          stationName: "Trabzon Havalimanı",
          distanceKm: 4.6,
          elevationM: 32,
          obsTimeIso: "2026-11-29T08:50:00Z",
          ageMinutes: 10,
          rawOb: "LTCG 290850Z",
          tempC: 7.8,
          dewPointC: 5.9,
          windSpeedKmh: 28,
          windGustKmh: 42,
          windDirectionDeg: 315,
          qnhHpa: 1016,
          visibilityKm: 8,
          wxString: "RA"
        },
        {
          icaoId: "MGM-18612",
          stationName: "Zigana Dağı Geçidi",
          distanceKm: 44,
          elevationM: 2032,
          obsTimeIso: "2026-11-29T08:50:00Z",
          ageMinutes: 10,
          rawOb: "MGM 18612",
          tempC: -3.4,
          dewPointC: -4.1,
          windSpeedKmh: 38,
          windGustKmh: 56,
          windDirectionDeg: 350,
          qnhHpa: 1015,
          visibilityKm: 2,
          wxString: "SN"
        }
      ],
      verificationRows: sampleRows
    });

    const trabzonHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: trabzonBundle,
        initialLocation: trabzonLoc }, React.createElement(DashboardView))
    );

    expect(leakRegex.test(trabzonHtml)).toBe(false);
    expect(trabzonHtml).toContain("TR-61 Trabzon");
    expect(trabzonHtml).toContain("Doğu Karadeniz");
    expect(trabzonHtml).toContain("Trabzon Havalimanı");
    expect(trabzonHtml).toContain("Zigana Dağı Geçidi");
    expect(trabzonHtml).toContain(formatDistance(4.6, "metric"));
    expect(trabzonHtml).toContain(formatElevation(2032, "metric"));

    const trabzonTv0 = resolveActiveTemporalView(trabzonBundle, 0);
    expect(trabzonHtml).toContain(formatPrecip(trabzonTv0.telemetry.precipitation, "metric"));
    expect(trabzonHtml).toContain(`%${Math.round(trabzonTv0.telemetry.precipProbability)}`);
    expect(trabzonHtml).toContain(formatElevation(trabzonTv0.telemetry.snowLineM, "metric"));
    expect(trabzonHtml).toContain(
      formatElevation(trabzonTv0.telemetry.freezingLevelM, "metric")
    );

    // SENARYO 3: LONDRA (GLOBAL, 25 m) — Küresel Şehir + Boş İstasyon ve Çoklu METAR Senaryolarında Sıfır TR/Bursa Sızıntısı
    const londonLoc: GeoLocation = {
      id: "london-gb",
      name: "Londra",
      provinceCode: "GLOBAL",
      country: "Birleşik Krallık",
      countryCode: "GB",
      lat: 51.5072,
      lon: -0.1276,
      elevation: 25,
      timezone: "Europe/London"
    };
    const londonBundleWithStations = createScenarioBundle({
      location: londonLoc,
      provinceSummary: null,
      temperatureC: 9.2,
      windSpeedKmh: 21,
      precipitationMm: 1.2,
      precipProbabilityPct: 68,
      precipType: "rain",
      precipPhase: "rain",
      snowLineElevationM: null,
      freezingLevelM: 1940,
      temp850hPa: 2.1,
      stations: [
        {
          icaoId: "EGLL",
          stationName: "London Heathrow",
          distanceKm: 23,
          elevationM: 25,
          obsTimeIso: "2026-11-29T08:50:00Z",
          ageMinutes: 10,
          rawOb: "EGLL 290850Z",
          tempC: 9.1,
          dewPointC: 6.8,
          windSpeedKmh: 22,
          windGustKmh: 33,
          windDirectionDeg: 240,
          qnhHpa: 1012,
          visibilityKm: 9,
          wxString: "-RA"
        },
        {
          icaoId: "EGLC",
          stationName: "London City",
          distanceKm: 12,
          elevationM: 6,
          obsTimeIso: "2026-11-29T08:50:00Z",
          ageMinutes: 10,
          rawOb: "EGLC 290850Z",
          tempC: 9.5,
          dewPointC: 7.0,
          windSpeedKmh: 19,
          windGustKmh: 29,
          windDirectionDeg: 235,
          qnhHpa: 1012,
          visibilityKm: 10,
          wxString: "-RA"
        }
      ],
      verificationRows: sampleRows
    });

    const londonHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: londonBundleWithStations,
        initialLocation: londonLoc }, React.createElement(DashboardView))
    );

    expect(leakRegex.test(londonHtml)).toBe(false);
    expect(londonHtml).toContain("Londra · Küresel İstasyon");
    expect(londonHtml).toContain("GLOBAL · Küresel Hibrit NWP");
    expect(londonHtml).toContain("London Heathrow");
    expect(londonHtml).toContain("London City");
    expect(londonHtml).toContain(formatDistance(23, "metric"));
    expect(londonHtml).toContain(formatDistance(12, "metric"));

    // Londra boş istasyon (wmo-prior) durumunda da sıfır sızıntı
    const londonEmptyStationsBundle = createScenarioBundle({
      location: londonLoc,
      provinceSummary: null,
      temperatureC: 9.2,
      stations: []
    });
    const londonEmptyHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: londonEmptyStationsBundle,
        initialLocation: londonLoc }, React.createElement(DashboardView))
    );
    expect(leakRegex.test(londonEmptyHtml)).toBe(false);
    expect(londonEmptyHtml).toContain(
      "Londra için anlık METAR istasyon gözlemi bulunamadı"
    );

    // sanitizeDashboardTextForProvince birim kontrolü
    expect(
      sanitizeDashboardTextForProvince("WMO 17116 Bursa Merkez", "TR-25", "Temiz")
    ).toBe("Temiz");
    expect(
      sanitizeDashboardTextForProvince("Marmara Deniz Esintisi", "TR-61", "Temiz")
    ).toBe("Temiz");
    expect(
      sanitizeDashboardTextForProvince("WMO 17116 Bursa Merkez", "TR-16", "Temiz")
    ).toBe("WMO 17116 Bursa Merkez");
  });
});
