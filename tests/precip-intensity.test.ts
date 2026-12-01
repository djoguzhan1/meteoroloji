import { describe, expect, it } from "vitest";
import { reanchorWeatherBundleToNow } from "@/lib/forecast-resilience";
import { resolveHourlyDisplaySemantics } from "@/lib/hourly-meteogram";
import {
  classifyDailyPrecipIntensity,
  classifyHourlyPrecipIntensity
} from "@/lib/precip-intensity";
import { resolveActiveTemporalView } from "@/lib/temporal-view";
import { DEFAULT_LOCATION } from "@/lib/weather-client";
import type { HourlyPoint, WeatherBundle } from "@/lib/weather-types";

function makeWetTestBundle(overrides?: Partial<HourlyPoint>): WeatherBundle {
  const baseHour: HourlyPoint = {
    time: "2026-12-01T12:00",
    hourLabel: "12:00",
    dayLabel: "Bugün",
    temperature: 8.4,
    apparentTemperature: 6.2,
    wetBulbC: 7.1,
    humidity: 88,
    dewPoint: 6.5,
    pressure: 1009.5,
    windSpeed: 24,
    windGusts: 38,
    windDirection: 40,
    cloudCover: 94,
    shortwaveRadiationWm2: 65,
    visibilityKm: 7.5,
    uvIndex: 1.2,
    precipitation: 9.2,
    precipProbability: 92,
    precipConsensus: {
      minMm: 6.0,
      medianMm: 9.2,
      maxMm: 14.5,
      p90Mm: 12.8,
      agreeingModels: 8,
      totalModels: 8
    },
    precipType: "rain",
    precipPhase: "rain",
    snowLineElevationM: 1650,
    rainAccum: 9.2,
    snowAccum: 0,
    airSnowCm: 0,
    groundSnowCm: 0,
    roadSnowCm: 0,
    weatherCode: 81,
    condition: "Kuvvetli Sağanak",
    isStorm: false,
    stormScore: 34,
    lightningProbPct: 28,
    isThundersnow: false,
    blowingSnowRisk: "none",
    solarElevationDeg: 24,
    daylight: 0.72,
    cape: 420,
    cin: -15,
    liftedIndex: -1.4,
    freezingLevelM: 1950,
    temp850hPa: 2.1,
    ...overrides
  };

  const hour1: HourlyPoint = {
    ...baseHour,
    time: "2026-12-01T13:00",
    hourLabel: "13:00"
  };

  return {
    location: { ...DEFAULT_LOCATION },
    timezone: "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    fetchedAt: "2026-12-01T09:00:00.000Z",
    source: "hybrid-nwp-verified",
    current: {
      time: "2026-12-01T12:00",
      temperature: baseHour.temperature,
      apparentTemperature: baseHour.apparentTemperature,
      wetBulbC: baseHour.wetBulbC,
      humidity: baseHour.humidity,
      dewPoint: baseHour.dewPoint,
      pressure: baseHour.pressure,
      pressureDelta3h: -1.8,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Belirgin düşüş",
      windSpeed: baseHour.windSpeed,
      windGusts: baseHour.windGusts,
      windDirection: baseHour.windDirection,
      beaufort: { scale: 4, label: "Orta rüzgar" },
      cloudCover: baseHour.cloudCover,
      visibilityKm: baseHour.visibilityKm,
      uvIndex: baseHour.uvIndex,
      uvLabel: "Düşük",
      precipitation: baseHour.precipitation,
      precipProbability: baseHour.precipProbability,
      precipConsensus: baseHour.precipConsensus,
      precipType: baseHour.precipType,
      precipPhase: baseHour.precipPhase,
      snowLineElevationM: baseHour.snowLineElevationM,
      airSnowCmHr: baseHour.airSnowCm,
      groundSnowCmHr: baseHour.groundSnowCm,
      roadSnowCmHr: baseHour.roadSnowCm,
      blowingSnowRisk: baseHour.blowingSnowRisk,
      lightningProbPct: baseHour.lightningProbPct,
      isThundersnow: baseHour.isThundersnow,
      weatherCode: baseHour.weatherCode,
      condition: baseHour.condition,
      isStorm: baseHour.isStorm,
      stormScore: baseHour.stormScore,
      isDay: true,
      solarElevationDeg: baseHour.solarElevationDeg,
      daylight: baseHour.daylight,
      sunrise: "2026-12-01T08:04",
      sunset: "2026-12-01T17:39",
      temp850hPa: baseHour.temp850hPa
    },
    hourly: [baseHour, hour1],
    daily: [
      {
        date: "2026-12-01",
        dayName: "Bugün",
        tempMax: 11.4,
        tempMin: 5.2,
        weatherCode: baseHour.weatherCode,
        condition: baseHour.condition,
        precipSum: 18.4,
        precipProbabilityMax: 92,
        precipPhase: baseHour.precipPhase,
        windSpeedMax: 32,
        uvIndexMax: 2.1,
        sunrise: "2026-12-01T08:04",
        sunset: "2026-12-01T17:39"
      }
    ],
    sounding: [],
    hourlySoundings: [],
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 1,
      label: "İyi",
      pm25: 6,
      pm10: 12,
      ozone: 44,
      no2: 10,
      so2: 2,
      dust: 3,
      dominantPollutant: "PM10",
      dominantValueText: "12 µg/m³"
    },
    nativeConvective: {
      cape: baseHour.cape,
      cin: baseHour.cin,
      liftedIndex: baseHour.liftedIndex,
      freezingLevelM: baseHour.freezingLevelM
    },
    storm: {
      score: 34,
      level: "watch",
      label: "Konvektif İzleme",
      color: "#38bdf8",
      headline: "Kuvvetli yağış geçişi",
      drivers: [],
      peakHourLabel: "12:00"
    },
    hybrid: {
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      confidencePct: 90,
      tempSpreadC: 0.7,
      pressureSpreadHpa: 0.5,
      currentBreakdown: {
        temperature: { ecmwfIfs: 8.4, ecmwfAifs: 8.3, icon: 8.5, ukmo: 8.4, gfs: 8.2 },
        precipitation: { ecmwfIfs: 9.2, ecmwfAifs: 9.0, icon: 9.5, ukmo: 9.1, gfs: 9.2 },
        windSpeed: { ecmwfIfs: 24, ecmwfAifs: 23, icon: 25, ukmo: 24, gfs: 24 },
        pressure: { ecmwfIfs: 1009.5, ecmwfAifs: 1009.5, icon: 1009.5, ukmo: 1009.5, gfs: 1009.5 },
        temp850hPa: { ecmwfIfs: 2.1, ecmwfAifs: 2.0, icon: 2.2, ukmo: 2.1, gfs: 2.1 }
      },
      verification: {
        mode: "wmo-prior",
        matchedHours: 0,
        station: null,
        rows: [],
        winners: { temperature: "ecmwfIfs", wind: "icon", pressure: "ecmwfIfs" }
      },
      attributions: []
    }
  } as unknown as WeatherBundle;
}

describe("ATMOS v5 Faz 1 — Şehir Bazlı Yağış Tipi & Şiddeti Sınıflandırıcısı (lib/precip-intensity.ts)", () => {
  it("1. Kuru saat (< 0.05 mm veya isWet: false) için tier: 'none' ve tüm etiketleri boş ('') döner", () => {
    const subThreshold = classifyHourlyPrecipIntensity({
      precipMm: 0.04,
      snowCm: 0.02,
      precipPhase: "rain",
      weatherCode: 61
    });
    expect(subThreshold.tier).toBe("none");
    expect(subThreshold.fullLabelTr).toBe("");
    expect(subThreshold.shortBadgeTr).toBe("");
    expect(subThreshold.severityLabelTr).toBe("");
    expect(subThreshold.rateLabelTr).toBe("");
    expect(subThreshold.isConvective).toBe(false);

    const forcedDry = classifyHourlyPrecipIntensity({
      precipMm: 2.4,
      precipPhase: "rain",
      weatherCode: 63,
      isWet: false
    });
    expect(forcedDry.tier).toBe("none");
    expect(forcedDry.fullLabelTr).toBe("");
  });

  it("2. Çiseleme ile stratiform Yağmur ve konvektif Sağanak kademelerini WMO + MGM ölçeğine göre ayırır", () => {
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 0.15, weatherCode: 51 }).fullLabelTr
    ).toBe("Hafif Çiseleme");
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 0.32, weatherCode: 53 }).fullLabelTr
    ).toBe("Yoğun Çiseleme");
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 0.75, weatherCode: 55 }).fullLabelTr
    ).toBe("Yoğun Çiseleme");

    // Stratiform (Yağmur) vs Konvektif (Sağanak)
    const lightRain = classifyHourlyPrecipIntensity({
      precipMm: 1.2,
      precipPhase: "rain",
      weatherCode: 61
    });
    expect(lightRain.tier).toBe("light");
    expect(lightRain.fullLabelTr).toBe("Hafif Yağmur");
    expect(lightRain.isConvective).toBe(false);

    const modShower = classifyHourlyPrecipIntensity({
      precipMm: 4.8,
      precipPhase: "rain",
      weatherCode: 80
    });
    expect(modShower.tier).toBe("moderate");
    expect(modShower.fullLabelTr).toBe("Orta Şiddette Sağanak");
    expect(modShower.isConvective).toBe(true);

    const heavyRain = classifyHourlyPrecipIntensity({
      precipMm: 10.5,
      precipPhase: "rain",
      weatherCode: 65
    });
    expect(heavyRain.tier).toBe("heavy");
    expect(heavyRain.fullLabelTr).toBe("Kuvvetli Yağmur");

    const heavyCapeShower = classifyHourlyPrecipIntensity({
      precipMm: 10.5,
      precipPhase: "rain",
      weatherCode: 65,
      capeJkg: 450
    });
    expect(heavyCapeShower.tier).toBe("heavy");
    expect(heavyCapeShower.fullLabelTr).toBe("Kuvvetli Sağanak");
    expect(heavyCapeShower.isConvective).toBe(true);

    const violentRain = classifyHourlyPrecipIntensity({
      precipMm: 22.0,
      precipPhase: "rain",
      weatherCode: 65
    });
    expect(violentRain.tier).toBe("violent");
    expect(violentRain.fullLabelTr).toBe("Şiddetli Yağmur");

    const extremeShower = classifyHourlyPrecipIntensity({
      precipMm: 34.0,
      precipPhase: "rain",
      weatherCode: 82
    });
    expect(extremeShower.tier).toBe("extreme");
    expect(extremeShower.fullLabelTr).toBe("Aşırı Şiddetli Sağanak");
    expect(extremeShower.shortBadgeTr).toBe("Aşırı Şiddetli");
  });

  it("3. Kar, Tipi ve Gök Gürültülü Kar sınıflamasında Türkçe etiket üretir ve İngilizce '(Thundersnow)' içermez", () => {
    expect(
      classifyHourlyPrecipIntensity({
        precipMm: 0.3,
        snowCm: 0.3,
        precipPhase: "snow",
        weatherCode: 71
      })
    ).toMatchObject({
      tier: "light",
      fullLabelTr: "Hafif Kar Yağışı",
      shortBadgeTr: "Hafif Kar"
    });

    expect(
      classifyHourlyPrecipIntensity({
        precipMm: 1.2,
        snowCm: 1.2,
        precipPhase: "snow",
        weatherCode: 73
      })
    ).toMatchObject({
      tier: "moderate",
      fullLabelTr: "Orta Şiddette Kar Yağışı",
      shortBadgeTr: "Orta Kar"
    });

    expect(
      classifyHourlyPrecipIntensity({
        precipMm: 2.8,
        snowCm: 2.8,
        precipPhase: "snow",
        weatherCode: 75
      })
    ).toMatchObject({
      tier: "heavy",
      fullLabelTr: "Yoğun Kar Yağışı",
      shortBadgeTr: "Yoğun Kar"
    });

    expect(
      classifyHourlyPrecipIntensity({
        precipMm: 1.5,
        snowCm: 1.5,
        precipPhase: "snow",
        blowingSnowRisk: "blizzard"
      })
    ).toMatchObject({
      tier: "extreme",
      fullLabelTr: "Aşırı Yoğun Kar / Tipi",
      shortBadgeTr: "Aşırı Yoğun Kar"
    });

    const thundersnow = classifyHourlyPrecipIntensity({
      precipMm: 2.4,
      snowCm: 2.9,
      precipPhase: "snow",
      weatherCode: 95,
      isThundersnow: true
    });
    expect(thundersnow.tier).toBe("violent");
    expect(thundersnow.fullLabelTr).toBe("Gök Gürültülü Yoğun Kar");
    expect(thundersnow.shortBadgeTr).toBe("Gök Gürültülü Kar");
    expect(thundersnow.isConvective).toBe(true);
    expect(thundersnow.fullLabelTr).not.toContain("Thundersnow");
    expect(thundersnow.shortBadgeTr).not.toContain("Thundersnow");
  });

  it("4. Karla Karışık Yağmur (sleet), Donan Yağmur (freezing_rain), Dolu (hail) ve Gök Gürültülü Sağanak eşiklerini doğrular", () => {
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 1.2, precipPhase: "sleet" }).fullLabelTr
    ).toBe("Hafif Karla Karışık Yağmur");
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 3.5, precipPhase: "sleet" }).fullLabelTr
    ).toBe("Orta Şiddette Karla Karışık Yağmur");
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 6.5, precipPhase: "sleet" }).fullLabelTr
    ).toBe("Yoğun Karla Karışık Yağmur");

    expect(
      classifyHourlyPrecipIntensity({ precipMm: 0.9, precipPhase: "freezing_rain" })
    ).toMatchObject({
      tier: "light",
      fullLabelTr: "Hafif Donan Yağmur"
    });
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 2.1, weatherCode: 67 })
    ).toMatchObject({
      tier: "heavy",
      fullLabelTr: "Şiddetli Donan Yağmur"
    });

    expect(
      classifyHourlyPrecipIntensity({ precipMm: 6.0, precipPhase: "hail", weatherCode: 96 })
    ).toMatchObject({
      tier: "heavy",
      fullLabelTr: "Dolulu Sağanak",
      shortBadgeTr: "Dolu"
    });
    expect(
      classifyHourlyPrecipIntensity({ precipMm: 16.0, precipPhase: "hail", weatherCode: 99 })
    ).toMatchObject({
      tier: "extreme",
      fullLabelTr: "Şiddetli Dolulu Fırtına",
      shortBadgeTr: "Şiddetli Dolu"
    });

    expect(
      classifyHourlyPrecipIntensity({
        precipMm: 18.0,
        precipPhase: "rain",
        weatherCode: 95,
        lightningProbPct: 72
      })
    ).toMatchObject({
      tier: "violent",
      fullLabelTr: "Şiddetli Gök Gürültülü Sağanak",
      isConvective: true
    });
  });

  it("5. Günlük sınıflama 24s MGM toplamı ile en yüksek saatlik hızı birleştirerek daha şiddetli kademeyi seçer", () => {
    // 24s toplam 18 mm (5-20 mm -> Orta), ancak 1 saatte 16 mm/sa tepe fırtına -> Şiddetli Sağanak!
    const shortBurstDay = classifyDailyPrecipIntensity({
      precipSumMm: 18,
      maxHourlyMm: 16,
      precipPhase: "rain",
      weatherCode: 81
    });
    expect(shortBurstDay.tier).toBe("violent");
    expect(shortBurstDay.fullLabelTr).toBe("Şiddetli Sağanak");
    expect(shortBurstDay.isConvective).toBe(true);

    // Uzun süreli cephesel yağmur: saatlik en fazla 4 mm/sa (Orta), fakat 24s toplam 58 mm (50-75 -> Çok Kuvvetli)
    const frontalAllDay = classifyDailyPrecipIntensity({
      precipSumMm: 58,
      maxHourlyMm: 4.0,
      precipPhase: "rain",
      weatherCode: 63
    });
    expect(frontalAllDay.tier).toBe("very_heavy");
    expect(frontalAllDay.fullLabelTr).toBe("Çok Kuvvetli Yağmur");
    expect(frontalAllDay.isConvective).toBe(false);
  });

  it("6. reanchorWeatherBundleToNow, TemporalTelemetry ve resolveHourlyDisplaySemantics katmanlarında şiddet etiketi korunur", () => {
    // Eski düz 'Yağmurlu' metni ile gelen ıslak önbellek paketi reanchor edildiğinde bile şiddet etiketini korur/yükseltir
    const legacyWetBundle = makeWetTestBundle({
      precipitation: 9.2,
      precipPhase: "rain",
      weatherCode: 81,
      cape: 420,
      condition: "Yağmurlu"
    });
    legacyWetBundle.current.condition = "Yağmurlu";

    const reanchoredSameHour = reanchorWeatherBundleToNow(
      legacyWetBundle,
      Date.parse("2026-12-01T09:20:00.000Z")
    );
    expect(reanchoredSameHour.current.condition).toBe("Kuvvetli Sağanak");
    expect(reanchoredSameHour.hourly[0].condition).toBe("Kuvvetli Sağanak");

    const reanchoredNextHour = reanchorWeatherBundleToNow(
      legacyWetBundle,
      Date.parse("2026-12-01T10:15:00.000Z")
    );
    expect(reanchoredNextHour.current.condition).toBe("Kuvvetli Sağanak");

    const activeView = resolveActiveTemporalView(reanchoredSameHour, 0);
    expect(activeView.telemetry.condition).toBe("Kuvvetli Sağanak");
    expect(activeView.telemetry.precipIntensity.tier).toBe("heavy");
    expect(activeView.telemetry.precipIntensity.isConvective).toBe(true);

    const wetSem = resolveHourlyDisplaySemantics(reanchoredSameHour.hourly[0]);
    expect(wetSem.precipIntensity.tier).toBe("heavy");
    expect(wetSem.statusLabelTr).toBe("Kuvvetli Sağanak");

    // Thundersnow reanchor: asla İngilizce '(Thundersnow)' sızdırmaz
    const tsnowBundle = makeWetTestBundle({
      temperature: -0.6,
      wetBulbC: -1.1,
      precipitation: 2.6,
      airSnowCm: 3.1,
      precipType: "snow",
      precipPhase: "snow",
      weatherCode: 95,
      isThundersnow: true,
      lightningProbPct: 64,
      condition: "Gökgürültülü Kar (Thundersnow)"
    });
    tsnowBundle.current.condition = "Gökgürültülü Kar (Thundersnow)";
    const reanchoredTsnow = reanchorWeatherBundleToNow(
      tsnowBundle,
      Date.parse("2026-12-01T09:10:00.000Z")
    );
    expect(reanchoredTsnow.current.condition).toBe("Gök Gürültülü Yoğun Kar");
    expect(reanchoredTsnow.current.condition).not.toContain("Thundersnow");
  });
});
