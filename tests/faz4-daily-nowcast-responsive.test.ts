import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ExtendedDailyForecastPanel from "../components/ExtendedDailyForecastPanel";
import HeroSceneView from "../components/HeroSceneView";
import RadarNowcastRibbon from "../components/RadarNowcastRibbon";
import SnowAndLightningObservatory, {
  resolveObservatoryDensityMode
} from "../components/SnowAndLightningObservatory";
import { WeatherProvider } from "../context/WeatherContext";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import type {
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  Minutely15Point,
  PrecipPhase,
  SubseasonalOutlookBundle,
  WeatherBundle
} from "../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "..");

const TEST_LOCATION: GeoLocation = {
  id: "tr-38-erciyes",
  name: "Erciyes",
  district: "Melikgazi",
  admin1: "Kayseri",
  provinceCode: "TR-38",
  country: "Türkiye",
  countryCode: "TR",
  lat: 38.5414,
  lon: 35.5264,
  elevation: 2215,
  timezone: "Europe/Istanbul"
};

function makeHourlyPoint(
  iso: string,
  overrides: Partial<HourlyPoint> = {}
): HourlyPoint {
  return {
    time: iso,
    hourLabel: iso.slice(11, 16),
    dayLabel: "Bugün",
    temperature: 8.4,
    apparentTemperature: 6.2,
    wetBulbC: 5.8,
    dewPoint: 4.1,
    humidity: 72,
    precipitation: 0,
    precipProbability: 8,
    precipConsensus: {
      agreeingModels: 0,
      totalModels: 8,
      minMm: 0,
      medianMm: 0,
      maxMm: 0
    },
    weatherCode: 1,
    condition: "Az Bulutlu",
    isStorm: false,
    solarElevationDeg: 24,
    daylight: 0.75,
    windSpeed: 14,
    windGusts: 22,
    windDirection: 210,
    pressure: 1015,
    cloudCover: 24,
    visibilityKm: 18,
    uvIndex: 3,
    precipType: "none",
    precipPhase: "none",
    rainAccum: 0,
    snowAccum: 0,
    airSnowCm: 0,
    groundSnowCm: 0,
    roadSnowCm: 0,
    airSnowProbPct: 0,
    snowSlr: 10,
    snowLineElevationM: null,
    freezingLevelM: 2600,
    temp850hPa: 2.5,
    cape: 40,
    cin: 0,
    liftedIndex: 2.5,
    ...overrides
  };
}

function makeDailyPoint(
  date: string,
  dayName: string,
  overrides: Partial<DailyPoint> = {}
): DailyPoint {
  return {
    date,
    dayName,
    weatherCode: 1,
    condition: "Az Bulutlu",
    tempMax: 14.6,
    tempMin: -12.4,
    precipSum: 0,
    precipProbabilityMax: 8,
    precipPhase: "none",
    snowProbMaxPct: 0,
    airSnowSumCm: 0,
    groundSnowSumCm: 0,
    roadSnowSumCm: 0,
    maxSnowpackDepthCm: 0,
    minSnowLineM: null,
    elevationSnowBands: [],
    windSpeedMax: 18,
    windGustMax: 29,
    dominantWindCompass: "GB",
    uvIndexMax: 4,
    sunrise: `${date}T07:42`,
    sunset: `${date}T17:34`,
    confidencePct: 86,
    activeModelCount: 10,
    ensembleMemberCount: 212,
    tempMinP10: -14.1,
    tempMaxP90: 16.3,
    tempNormalMin: -6.0,
    tempNormalMax: 9.2,
    ...overrides
  };
}

function makeFaz4DailyAndHourlyFixture(): {
  daily: DailyPoint[];
  hourly: HourlyPoint[];
  subseasonal: SubseasonalOutlookBundle;
} {
  const dates = Array.from({ length: 15 }, (_, idx) => {
    const dayNum = String(idx + 1).padStart(2, "0");
    return `2026-12-${dayNum}`;
  });
  const dayNames = ["Sal", "Çar", "Per", "Cum", "Cmt", "Paz", "Pzt"];

  // Gün 0: Yoğun Kar (toplam 14.8 cm kar, tepe saatlik 3.8 cm/sa, 11.4 mm SWE)
  // Gün 1: Kuvvetli Yağmur (toplam 22.4 mm, tepe saatlik 8.6 mm/sa)
  // Gün 2: Şiddetli Sağanak (toplam 38.0 mm, tepe saatlik 28.4 mm/sa)
  // Gün 3: Hafif Yağmur (toplam 2.4 mm, tepe saatlik 1.2 mm/sa)
  // Gün 4..14: Kuru / Az Bulutlu (0 mm, %6 PoP, sahte minSnowLineM = 950 enjekte edilse bile gizlenmeli)
  const daily: DailyPoint[] = dates.map((date, idx) => {
    const label = idx === 0 ? "Bugün" : idx === 1 ? "Yarın" : dayNames[idx % 7];
    if (idx === 0) {
      return makeDailyPoint(date, label, {
        weatherCode: 75,
        condition: "Yoğun Kar Yağışlı",
        tempMin: -12.4,
        tempMax: -2.8,
        precipSum: 11.4,
        precipProbabilityMax: 94,
        precipPhase: "snow",
        snowProbMaxPct: 96,
        airSnowSumCm: 14.8,
        groundSnowSumCm: 12.2,
        roadSnowSumCm: 9.4,
        maxSnowpackDepthCm: 12.2,
        snowSlrMean: 13,
        snowQualityTr: "Kristal Toz Kar",
        minSnowLineM: 1250,
        elevationSnowBands: [
          {
            id: "band-1050",
            labelTr: "Kayseri Merkez (1050 m)",
            elevationM: 1050,
            tempMeanC: -0.4,
            wetBulbMeanC: -0.8,
            precipPhase: "snow",
            snowProbPct: 82,
            airSnowCm: 3.4,
            groundSnowCm: 2.1,
            roadSnowCm: 1.0,
            maxSnowpackCm: 2.1,
            slr: 11,
            snowQualityTr: "Ağır Islak Kar"
          },
          {
            id: "band-2215",
            labelTr: "Erciyes Zirve (2215 m)",
            elevationM: 2215,
            tempMeanC: -6.4,
            wetBulbMeanC: -6.9,
            precipPhase: "snow",
            snowProbPct: 96,
            airSnowCm: 14.8,
            groundSnowCm: 12.2,
            roadSnowCm: 9.4,
            maxSnowpackCm: 12.2,
            slr: 13,
            snowQualityTr: "Kristal Toz Kar",
            isReferenceBand: true
          }
        ]
      });
    }
    if (idx === 1) {
      return makeDailyPoint(date, label, {
        weatherCode: 63,
        condition: "Kuvvetli Yağmurlu",
        tempMin: 6.3,
        tempMax: 14.6,
        precipSum: 22.4,
        precipProbabilityMax: 91,
        precipPhase: "rain",
        minSnowLineM: 2450
      });
    }
    if (idx === 2) {
      return makeDailyPoint(date, label, {
        weatherCode: 95,
        condition: "Gök Gürültülü Sağanak",
        tempMin: 11.2,
        tempMax: 21.7,
        precipSum: 38.0,
        precipProbabilityMax: 95,
        precipPhase: "rain",
        lightningProbMaxPct: 76
      });
    }
    if (idx === 3) {
      return makeDailyPoint(date, label, {
        weatherCode: 61,
        condition: "Hafif Yağmurlu",
        tempMin: 5.4,
        tempMax: 12.9,
        precipSum: 2.4,
        precipProbabilityMax: 68,
        precipPhase: "rain"
      });
    }
    return makeDailyPoint(date, label, {
      tempMin: idx === 8 ? -9.7 : 2.3,
      tempMax: idx === 8 ? 4.8 : 13.7,
      precipSum: 0,
      precipProbabilityMax: 6,
      precipPhase: "none",
      snowProbMaxPct: 4,
      airSnowSumCm: 0,
      groundSnowSumCm: 0,
      minSnowLineM: 950,
      bimodalSplit:
        idx === 8
          ? {
              coldModeC: -1.4,
              warmModeC: 7.6,
              winningMode: "warm",
              winningWeightPct: 58,
              separationC: 9.0
            }
          : null
    });
  });

  const hourly: HourlyPoint[] = [];
  for (let d = 0; d < 4; d++) {
    const date = dates[d];
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, "0");
      const iso = `${date}T${hh}:00`;
      if (d === 0 && h === 14) {
        hourly.push(
          makeHourlyPoint(iso, {
            temperature: -5.4,
            wetBulbC: -5.9,
            precipitation: 3.1,
            precipProbability: 95,
            weatherCode: 75,
            precipType: "snow",
            precipPhase: "snow",
            airSnowCm: 3.8,
            groundSnowCm: 3.2,
            airSnowProbPct: 96,
            snowSlr: 12,
            snowLineElevationM: 1250
          })
        );
      } else if (d === 1 && h === 15) {
        hourly.push(
          makeHourlyPoint(iso, {
            temperature: 11.4,
            wetBulbC: 9.8,
            precipitation: 8.6,
            precipProbability: 92,
            weatherCode: 65,
            precipType: "rain",
            precipPhase: "rain"
          })
        );
      } else if (d === 2 && h === 16) {
        hourly.push(
          makeHourlyPoint(iso, {
            temperature: 18.5,
            wetBulbC: 16.1,
            precipitation: 28.4,
            precipProbability: 96,
            weatherCode: 95,
            precipType: "rain",
            precipPhase: "rain",
            cape: 1420,
            lightningProbPct: 78
          })
        );
      } else if (d === 3 && h === 12) {
        hourly.push(
          makeHourlyPoint(iso, {
            temperature: 9.2,
            wetBulbC: 7.5,
            precipitation: 1.2,
            precipProbability: 70,
            weatherCode: 61,
            precipType: "rain",
            precipPhase: "rain"
          })
        );
      } else {
        hourly.push(makeHourlyPoint(iso));
      }
    }
  }

  const subseasonal: SubseasonalOutlookBundle = {
    fetchedAt: "2026-12-01T09:00:00Z",
    ensembleMembers: 101,
    modelsLabel: "ECMWF S2S + GEFSv12",
    biasShiftMaxC: -0.4,
    biasShiftMinC: -0.3,
    weeks: [
      {
        weekIndex: 3,
        titleTr: "3. Hafta Görünümü",
        dateRangeTr: "16–22 Ara",
        meanAnomalyC: -1.8,
        tempMaxRangeC: [-1.4, 5.6],
        tempMinRangeC: [-11.8, -4.2],
        wetDaysExpected: 4,
        meanWetProbPct: 62,
        confidencePct: 64,
        dominantRegimeTr: "Soğuk ve Yağışlı Eğilim",
        summaryNoteTr: "Bölge genelinde mevsim normallerinin altında soğuk hava dalgası bekleniyor."
      },
      {
        weekIndex: 4,
        titleTr: "4. Hafta Görünümü",
        dateRangeTr: "23–30 Ara",
        meanAnomalyC: 1.2,
        tempMaxRangeC: [3.2, 9.4],
        tempMinRangeC: [-5.6, -0.8],
        wetDaysExpected: 2,
        meanWetProbPct: 38,
        confidencePct: 52,
        dominantRegimeTr: "Mevsim Normallerine Yakın",
        summaryNoteTr: "Sıcaklıkların kademeli olarak normallere dönmesi öngörülüyor."
      }
    ],
    days: [
      {
        date: "2026-12-16",
        dayLabel: "Çar",
        weekIndex: 3,
        tempMaxP10: -3.2,
        tempMaxP25: -1.1,
        tempMaxP50: 1.4,
        tempMaxP75: 3.8,
        tempMaxP90: 6.1,
        tempMinP25: -11.4,
        tempMinP50: -8.6,
        tempMinP75: -5.9,
        tempNormalMax: 3.2,
        tempNormalMin: -6.4,
        anomalyC: -1.8,
        wetProbPct: 68,
        precipP50Mm: 6.4,
        precipP90Mm: 15.8,
        snowProbPct: 74,
        airSnowP50Cm: 7.2,
        airSnowP90Cm: 16.5,
        groundSnowP50Cm: 5.4,
        groundSnowP90Cm: 13.0,
        estSnowLineM: 1320,
        confidencePct: 66,
        ensembleMembers: 101,
        weatherCode: 73,
        regimeTagTr: "Karlı Sistem"
      },
      {
        date: "2026-12-24",
        dayLabel: "Per",
        weekIndex: 4,
        tempMaxP10: 1.5,
        tempMaxP25: 3.4,
        tempMaxP50: 5.8,
        tempMaxP75: 7.9,
        tempMaxP90: 9.8,
        tempMinP25: -5.2,
        tempMinP50: -3.1,
        tempMinP75: -1.0,
        tempNormalMax: 4.5,
        tempNormalMin: -4.8,
        anomalyC: 1.3,
        wetProbPct: 22,
        precipP50Mm: 0,
        precipP90Mm: 1.2,
        snowProbPct: 8,
        airSnowP50Cm: 0,
        airSnowP90Cm: 0,
        groundSnowP50Cm: 0,
        groundSnowP90Cm: 0,
        estSnowLineM: null,
        confidencePct: 54,
        ensembleMembers: 101,
        weatherCode: 2,
        regimeTagTr: "Sakin Seyir"
      }
    ]
  };

  return { daily, hourly, subseasonal };
}

function makeQuarterSlots(params: {
  baseHourIso: string;
  count: number;
  precipPerSlotMm: number;
  tempC: number;
  phase: PrecipPhase;
}): Minutely15Point[] {
  const baseMs = Date.parse(`${params.baseHourIso}:00Z`);
  return Array.from({ length: params.count }, (_, idx) => {
    const slotDate = new Date(baseMs + idx * 15 * 60_000);
    const iso = slotDate.toISOString().slice(0, 16);
    const isSnow = params.phase === "snow";
    return {
      time: iso,
      label: iso.slice(11, 16),
      temperature: params.tempC,
      precipitation: params.precipPerSlotMm,
      rain: isSnow ? 0 : params.precipPerSlotMm,
      snowfall: isSnow ? params.precipPerSlotMm * 1.2 : 0,
      windGusts: 24,
      cape: 40,
      lightningPotential: 4,
      weatherCode:
        params.precipPerSlotMm <= 0
          ? 1
          : isSnow
            ? 73
            : params.phase === "sleet"
              ? 68
              : 63,
      precipPhase: params.precipPerSlotMm <= 0 ? "none" : params.phase
    };
  });
}

describe("ATMOS v5 — FAZ 4: Günlük Tahmin, 15dk Yağış Takibi ve 360px–1440px Responsive Doğrulaması", () => {
  it("1. ExtendedDailyForecastPanel (7d / 15d / 30d + Açılır Detay): sıfır AI/model jargonu, 0.1° küsüratlı sıcaklık, yağış tipi+şiddeti rozeti ve 360px sıfır negatif marj taşması", () => {
    const { daily, hourly, subseasonal } = makeFaz4DailyAndHourlyFixture();

    const html7d = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "7d"
      })
    );

    // 7d alt başlık sadeleştirilmiş ve seçili konuma kilitli
    expect(html7d).toContain("7 Günlük Hava Tahmini");
    expect(html7d).toContain("Erciyes");
    // Küsüratlı min/max sıcaklıklar (0.1°C)
    expect(html7d).toContain("-12.4°");
    expect(html7d).toContain("-2.8°");
    expect(html7d).toContain("14.6°");
    expect(html7d).toContain("21.7°");
    // Yağışlı günlerde net Türkçe tip + şiddet rozetleri
    expect(html7d).toContain("Yoğun Kar");
    expect(html7d).toContain("Kuvvetli Yağmur");
    expect(html7d).toContain("Şiddetli Gök Gürültülü Sağanak");
    expect(html7d).toContain("Şiddetli · 38.0 mm");
    expect(html7d).toContain("Hafif Yağmur");

    // 15d görünümü + 8. gün ayırıcısı + Gün 0 (kar), Gün 1 (yağmur) ve Gün 8 (senaryo ayrışması + kuru) açılır çekmeceleri
    const html15dSnowExpanded = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "15d",
        defaultExpandedDate: "2026-12-01"
      })
    );
    const html15dRainExpanded = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "15d",
        defaultExpandedDate: "2026-12-02"
      })
    );
    const html15dBimodalExpanded = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "15d",
        defaultExpandedDate: "2026-12-09"
      })
    );

    expect(html15dSnowExpanded).toContain("15 Günlük Genişletilmiş Tahmin");
    expect(html15dSnowExpanded).toContain("8–15. Gün · Orta Vadeli Tahmin");
    expect(html15dSnowExpanded).toContain("Genişleyen sıcaklık aralığı");
    expect(html15dSnowExpanded).toContain("Çim / Asfalt Tutan");
    expect(html15dSnowExpanded).toContain("Su Eşdeğeri: 11.4 mm");
    expect(html15dSnowExpanded).toContain("Yoğun Kar Yağışı · 3.8 cm/sa");
    expect(html15dSnowExpanded).toContain("Toplam 15 cm · Tepe 3.8 cm/sa");
    expect(html15dRainExpanded).toContain("Tepe 8.6 mm/sa");
    expect(html15dBimodalExpanded).toContain("İki Olası Hava Senaryosu");
    // Kuru 9. günde sahte kar sınırı (950 m) basılmaz
    expect(html15dBimodalExpanded).not.toContain("950 m");

    // 30d görünümü (hem Sıcaklık & Yağış hem Kar Görünümü alt görünümü)
    const html30dRegime = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "30d",
        defaultSubView: "regime"
      })
    );
    const html30dSnow = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "30d",
        defaultSubView: "snow"
      })
    );

    expect(html30dRegime).toContain("30 Günlük Mevsimsel Eğilim");
    expect(html30dRegime).toContain("16–30. Gün Mevsimsel Görünüm");
    expect(html30dRegime).toContain("Sıcaklık Aralığı: -1.4°–5.6°");
    expect(html30dRegime).toContain("Yağış Eğilimi: %62");
    expect(html30dSnow).toContain("Havada Kar");
    expect(html30dSnow).toContain("Zeminde Kar");

    // YASAKLI AI / MODEL JARGONU HİÇBİR UFUKTA ASLA GÖRÜNMEZ
    const allDailyHtml = [
      html7d,
      html15dSnowExpanded,
      html15dRainExpanded,
      html15dBimodalExpanded,
      html30dRegime,
      html30dSnow
    ].join("\n");

    const bannedTokens = [
      "10-Model",
      "P10–P90",
      "P25–P75",
      "P50–P90",
      "EMOS",
      "Kaos-Dengeli",
      "172-Üye",
      "Ensemble",
      "GEFSv12",
      "ECMWF S2S",
      "Dikişsiz Kenetli",
      "SWE",
      "SLR",
      "EPS",
      "Bimodal Senaryo",
      "Kalibrasyon Ofseti"
    ];
    for (const token of bannedTokens) {
      expect(allDailyHtml).not.toContain(token);
    }
    expect(allDailyHtml).not.toMatch(/\bH\s+\d+(?:\.\d+)?\s*(?:cm|in)\s*·\s*Y\b/);

    // 360px mobil taşma / negatif kenar boşluğu kaynak kilitleri
    const dailySrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/ExtendedDailyForecastPanel.tsx"),
      "utf-8"
    );
    expect(dailySrc).not.toContain("-mx-1.5");
    expect(dailySrc).not.toContain("w-[calc(100%+0.75rem)]");
    expect(dailySrc).toContain("min-w-[3.05rem] sm:min-w-[3.5rem]");
    expect(dailySrc).toContain("grid-cols-[56px_20px_30px_minmax(0,1fr)_auto]");
    expect(dailySrc).toContain("sm:grid-cols-[88px_28px_44px_minmax(100px,1fr)_auto]");
  });

  it("2. RadarNowcastRibbon: tamamen kuru 0–6s penceresinde null döner; yağışta '15 Dakikalık Yağış Takibi', şiddet rozeti ve 0.1° sıcaklık gösterir; virga metnini sadeleştirir", () => {
    const drySlots = makeQuarterSlots({
      baseHourIso: "2026-12-01T12:00",
      count: 24,
      precipPerSlotMm: 0,
      tempC: 14.6,
      phase: "none"
    });
    const dryHourly = [
      makeHourlyPoint("2026-12-01T12:00", { precipitation: 0, precipProbability: 4 })
    ];

    // Tamamen kuru 0–6s penceresi (bayat rainCessationMin olsa bile totalMm=0 -> null!)
    const dryHtml = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: drySlots,
        hourly: dryHourly,
        engineMeta: {
          activeRegime: "SYNOPTIC_NEUTRAL",
          activeRegimeLabel: "Sakin",
          rainCessationMin: 30
        } as never,
        frameIndex: 0,
        unit: "metric"
      })
    );
    expect(dryHtml).toBe("");

    // Kuvvetli yağmur (2.4 mm / 15dk -> 9.6 mm/sa -> Kuvvetli Yağmur) + 14.6°C küsüratlı sıcaklık
    const wetRainSlots = makeQuarterSlots({
      baseHourIso: "2026-12-01T12:00",
      count: 24,
      precipPerSlotMm: 2.4,
      tempC: 14.6,
      phase: "rain"
    });
    const wetRainHourly = [
      makeHourlyPoint("2026-12-01T12:00", {
        temperature: 14.6,
        wetBulbC: 12.8,
        precipitation: 9.6,
        precipProbability: 94,
        weatherCode: 65,
        precipType: "rain",
        precipPhase: "rain"
      })
    ];
    const wetRainHtml = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: wetRainSlots,
        hourly: wetRainHourly,
        frameIndex: 0,
        unit: "metric"
      })
    );
    expect(wetRainHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(wetRainHtml).toContain("15 dakikalık canlı yağış akışı (detay için dokun)");
    expect(wetRainHtml).toContain("Kuvvetli Yağmur");
    expect(wetRainHtml).toContain("14.6°");

    // Orta Kar (0.25 mm / 15dk -> 1.0 mm/sa, 1.2 cm/sa -> Orta Kar) + -3.7°C küsüratlı sıcaklık
    const wetSnowSlots = makeQuarterSlots({
      baseHourIso: "2026-12-01T12:00",
      count: 16,
      precipPerSlotMm: 0.25,
      tempC: -3.7,
      phase: "snow"
    });
    const wetSnowHourly = [
      makeHourlyPoint("2026-12-01T12:00", {
        temperature: -3.7,
        wetBulbC: -4.2,
        precipitation: 1.0,
        precipProbability: 90,
        weatherCode: 73,
        precipType: "snow",
        precipPhase: "snow",
        airSnowCm: 1.2,
        groundSnowCm: 0.9,
        airSnowProbPct: 95,
        snowSlr: 12
      })
    ];
    const wetSnowHtml = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: wetSnowSlots,
        hourly: wetSnowHourly,
        frameIndex: 0,
        unit: "metric"
      })
    );
    expect(wetSnowHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(wetSnowHtml).toContain("Orta Kar");
    expect(wetSnowHtml).toContain("-3.7°");

    // Virga senaryosu: anlaşılır Türkçe "Yüksekte Yağış · Yere Ulaşmıyor"
    const drySixHours = Array.from({ length: 6 }, (_, h) =>
      makeHourlyPoint(`2026-12-01T${String(12 + h).padStart(2, "0")}:00`, {
        precipitation: 0,
        precipProbability: 4
      })
    );
    const virgaHtml = renderToStaticMarkup(
      React.createElement(RadarNowcastRibbon, {
        minutely15: wetSnowSlots,
        hourly: drySixHours,
        engineMeta: {
          activeRegime: "SYNOPTIC_TRANSITION",
          activeRegimeLabel: "Yüksekte Buharlaşma",
          verticalMechanism: "VIRGA_EVAPORATION",
          radarSummaryCode: "VIRGA_ALOFT"
        } as never,
        frameIndex: 0,
        unit: "metric"
      })
    );
    expect(virgaHtml).toContain("15 Dakikalık Yağış Takibi");
    expect(virgaHtml).toContain("Yüksekte Yağış · Yere Ulaşmıyor");

    // Yasaklı teknik terimler asla görünmez
    const allRibbonHtml = [wetRainHtml, wetSnowHtml, virgaHtml].join("\n");
    for (const banned of [
      "15dk Radar Nowcast",
      "0–6s",
      "24 Dilim",
      "NWP",
      "Tavan:",
      "Virga",
      "Faz:"
    ]) {
      expect(allRibbonHtml).not.toContain(banned);
    }
  });

  it("3. HeroSceneView 360px 2×3 kokpit koruması, globals.css #hibrit temizliği, AppShell/RouteTransitionStage koruma kilitleri ve 11 Bursa dosyası SHA-256 bütünlüğü", () => {
    const heroSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/HeroSceneView.tsx"),
      "utf-8"
    );
    const globalsCss = fs.readFileSync(
      path.join(REPO_ROOT, "app/globals.css"),
      "utf-8"
    );
    const appShellSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/AppShell.tsx"),
      "utf-8"
    );
    const routeStageSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/RouteTransitionStage.tsx"),
      "utf-8"
    );

    // HeroSceneView: 360px–1279px (özellikle 1024px lg) aralığında mini pusula ve barometre kadranı hidden xl:block ile gizlenir; 6. Yağış Durumu kutusu line-clamp-2 ile kesilmeden sığar
    expect(heroSrc).toContain(
      'className="hidden xl:block h-10 w-10 shrink-0"'
    );
    expect(heroSrc).toContain(
      'className="hidden xl:block h-9 w-11 shrink-0"'
    );
    expect(
      (heroSrc.match(/<div className="hidden xl:block shrink-0">/g) ?? []).length
    ).toBe(2);
    expect(heroSrc).toContain(
      "font-display text-sm sm:text-base font-semibold leading-snug line-clamp-2 break-words"
    );

    // Uzun şiddet başlığı ("Aşırı Şiddetli Sağanak") HeroSceneView SSR çıktısında kesilmeden tam metinle yer alır
    const { daily, hourly } = makeFaz4DailyAndHourlyFixture();
    const stormHour = makeHourlyPoint("2026-12-01T12:00", {
      temperature: 19.4,
      apparentTemperature: 20.1,
      wetBulbC: 17.2,
      dewPoint: 16.4,
      humidity: 84,
      precipitation: 56.0,
      precipProbability: 98,
      weatherCode: 99,
      condition: "Şiddetli Gök Gürültülü Sağanak",
      windSpeed: 38,
      windGusts: 64,
      pressure: 1004,
      precipType: "rain",
      precipPhase: "rain",
      cape: 1850,
      lightningProbPct: 92
    });
    const stormBundle: WeatherBundle = {
      location: {
        id: "tr-07-merkez",
        name: "Antalya",
        provinceCode: "TR-07",
        country: "Türkiye",
        countryCode: "TR",
        lat: 36.8969,
        lon: 30.7133,
        elevation: 42,
        timezone: "Europe/Istanbul"
      },
      source: "hybrid-nwp-verified",
      fetchedAt: "2026-12-01T09:00:00Z",
      timezone: "Europe/Istanbul",
      utcOffsetSeconds: 10800,
      current: {
        time: stormHour.time,
        temperature: stormHour.temperature,
        apparentTemperature: stormHour.apparentTemperature,
        wetBulbC: stormHour.wetBulbC,
        dewPoint: stormHour.dewPoint,
        humidity: stormHour.humidity,
        pressure: stormHour.pressure,
        pressureDelta3h: -2.4,
        pressureTrend: "düşüyor",
        pressureTrendDetail: "Hızlı düşüş",
        windSpeed: stormHour.windSpeed,
        windGusts: stormHour.windGusts,
        windDirection: 185,
        beaufort: { scale: 5, label: "Sert rüzgar" },
        cloudCover: 98,
        visibilityKm: 4.5,
        uvIndex: 2,
        uvLabel: "Düşük",
        precipitation: stormHour.precipitation,
        precipProbability: stormHour.precipProbability,
        precipConsensus: stormHour.precipConsensus,
        precipType: "rain",
        precipPhase: "rain",
        snowLineElevationM: null,
        airSnowCmHr: 0,
        groundSnowCmHr: 0,
        roadSnowCmHr: 0,
        snowpackDepthCm: 0,
        snowSlr: 10,
        snowQualityTr: "Yok",
        lightningProbPct: 92,
        lightningFlashesPerMin: 6,
        isThundersnow: false,
        weatherCode: stormHour.weatherCode,
        condition: stormHour.condition,
        isStorm: true,
        stormScore: 84,
        isDay: true,
        solarElevationDeg: 28,
        daylight: 0.72,
        sunrise: "2026-12-01T07:52",
        sunset: "2026-12-01T17:38",
        temp850hPa: 11.2
      },
      airQuality: {
        europeanAqi: 24,
        categoryIndex: 2,
        label: "Makul",
        dominantPollutant: "PM10",
        dominantValueText: "14 µg/m³",
        pm25: 6.2,
        pm10: 14.1,
        ozone: 54.0,
        no2: 9.0,
        so2: 2.1,
        dust: 4
      },
      hourly: [stormHour, ...hourly.slice(1, 24)],
      minutely15: makeQuarterSlots({
        baseHourIso: "2026-12-01T12:00",
        count: 16,
        precipPerSlotMm: 14.0,
        tempC: 19.4,
        phase: "rain"
      }),
      daily: daily.slice(0, 10),
      sounding: [],
      hourlySoundings: [[]],
      nativeConvective: {
        cape: 1850,
        cin: -15,
        liftedIndex: -6.2,
        freezingLevelM: 3400,
        lightningPotential: 92
      },
      hybrid: {
        engineVersion: "ATMOS-Core v5.0",
        activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
        ensembleMembers: 212,
        confidencePct: 90,
        tempSpreadC: 0.6,
        pressureSpreadHpa: 0.5,
        currentBreakdown: {
          temperature: { ecmwfIfs: 19.4, ecmwfAifs: 19.3, icon: 19.5, ukmo: 19.2, gfs: 19.6, meteofrance: 19.4, gem: 19.3, jma: 19.5 },
          pressure: { ecmwfIfs: 1004, ecmwfAifs: 1004, icon: 1004, ukmo: 1004, gfs: 1004, meteofrance: 1004, gem: 1004, jma: 1004 },
          windSpeed: { ecmwfIfs: 38, ecmwfAifs: 38, icon: 38, ukmo: 38, gfs: 38, meteofrance: 38, gem: 38, jma: 38 },
          temp850hPa: { ecmwfIfs: 11.2, ecmwfAifs: 11.2, icon: 11.2, ukmo: 11.2, gfs: 11.2, meteofrance: 11.2, gem: 11.2, jma: 11.2 },
          precipitation: { ecmwfIfs: 56, ecmwfAifs: 55, icon: 57, ukmo: 54, gfs: 56, meteofrance: 58, gem: 53, jma: 55 }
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
        attributions: []
      }
    };

    const stormHeroHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        {
          initialBundle: stormBundle,
          initialLocation: stormBundle.location
        },
        React.createElement(HeroSceneView)
      )
    );
    expect(stormHeroHtml).toContain("Yağış Durumu");
    expect(stormHeroHtml).toContain("Aşırı Şiddetli Sağanak");
    expect(stormHeroHtml).toContain("38 km/sa");
    expect(stormHeroHtml).toContain("1004 hPa");

    // globals.css: ölü #hibrit kaldırılmış, 4 aktif bölüm ankrajı korunmuş
    expect(globalsCss).not.toContain("#hibrit");
    expect(globalsCss).toContain("#kar-simsek");
    expect(globalsCss).toContain("#saatlik");
    expect(globalsCss).toContain("#haftalik");
    expect(globalsCss).toContain("#hava-kalitesi");

    // AppShell ve RouteTransitionStage mevcut güvenli üst boşluk kilitleri korunmuş
    expect(appShellSrc).toContain("pt-[110px] sm:pt-[74px]");
    expect(routeStageSrc).toContain("top-[98px] sm:top-[53px]");

    // 11 kilitli Bursa dosyasının SHA-256 bütünlüğü %100 korunmuş
    const vaultCheck = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(vaultCheck.ok).toBe(true);
    expect(vaultCheck.checkedCount).toBe(11);
    expect(vaultCheck.violations).toEqual([]);
  });

  it("4. FAZ 5 (Final Piksel Polish): 1024px Sıcaklık–Yağış rozeti çakışma kalkanı, 1024px Hero kokpit xl:block koruması ve Gözlemevi son jargon/4-rakım temizliği", () => {
    const dailySrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/ExtendedDailyForecastPanel.tsx"),
      "utf-8"
    );
    const heroSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/HeroSceneView.tsx"),
      "utf-8"
    );
    const obsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/SnowAndLightningObservatory.tsx"),
      "utf-8"
    );

    // 1) DÜZELTME 1: ExtendedDailyForecastPanel sm..lg kompakt shortBadgeTr + xl:inline fullLabelTr + max-w sınırları + min-w-0 overflow-hidden + >=8px gap
    expect(dailySrc).toContain(
      "max-w-[140px] lg:max-w-[130px] xl:max-w-[230px]"
    );
    expect(dailySrc).toContain('className="truncate xl:hidden"');
    expect(dailySrc).toContain('className="hidden xl:inline truncate"');
    expect(dailySrc).toContain(
      'className="flex items-center gap-1.5 xl:gap-2 min-w-0 overflow-hidden"'
    );
    expect(dailySrc).toContain("items-center gap-2 sm:gap-2.5");

    const { daily, hourly, subseasonal } = makeFaz4DailyAndHourlyFixture();
    // Orta şiddette yağmur günü (6.0 mm) eklenerek `Orta · 6.0 mm` (sm..lg) ve `Orta Şiddette Yağmur · 6.0 mm` (xl+) çift kademeli rozet doğrulanır
    const modRainDay: DailyPoint = {
      ...daily[1],
      date: "2026-12-05",
      dayName: "Cmt",
      weatherCode: 61,
      condition: "Orta Şiddette Yağmur",
      tempMin: 7.4,
      tempMax: 13.4,
      precipSum: 6.0,
      precipProbabilityMax: 84,
      precipPhase: "rain"
    };
    const dailyWithModRain = [
      daily[0],
      daily[1],
      daily[2],
      daily[3],
      modRainDay,
      ...daily.slice(5)
    ];
    const dailyHtml = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily: dailyWithModRain,
        hourly,
        subseasonal,
        unit: "metric",
        location: TEST_LOCATION,
        baseElevationM: 2215,
        defaultTab: "7d"
      })
    );
    expect(dailyHtml).toContain("Orta · 6.0 mm");
    expect(dailyHtml).toContain("Orta Şiddette Yağmur · 6.0 mm");
    expect(dailyHtml).toContain("Kuvvetli · 22.4 mm");
    expect(dailyHtml).toContain("Kuvvetli Yağmur · 22.4 mm");
    expect(dailyHtml).toContain("Yoğun Kar · 15 cm");

    // 2) DÜZELTME 2: HeroSceneView WindCompassMini/BarometerDialMini `hidden xl:block` + kompakt `0.9 mm/sa · %91` alt satırı
    expect(heroSrc).not.toContain("hidden sm:block h-9 w-9");
    expect(heroSrc).not.toContain("hidden sm:block h-8 w-9");
    expect(heroSrc).not.toContain("· Olasılık %");
    expect(heroSrc).toContain(
      "${formatLocalizedPrecipRate(telemetry, unit)} · %${telemetry.precipProbability}"
    );

    // 3) DÜZELTME 3: SnowAndLightningObservatory densityMode === 1 iken kapalı kar şeridi hiç render edilmez; aktif modlarda tüm teknik jargon temizlenmiştir
    for (const bannedObsToken of [
      "4-Rakım Zemin Bütçesi",
      "Kar Mikrofiziği",
      "KAR MİKROFİZİĞİ",
      "BUZ-GRAUPEL",
      "Buz-Akısı LPI",
      "Bulut-Yer (%CG)",
      "1–30G Kar Modülünü Yan Yana Aç",
      "7g Zirve:"
    ]) {
      expect(obsSrc).not.toContain(bannedObsToken);
    }

    const baseSafeRings = [
      {
        ringKm: 15 as const,
        labelTr: "0–15 km · Acil Yakın Çember",
        activeCellCount: 1,
        maxDbz: 48,
        estFlashesPerMin: 2.4,
        probabilityPct: 62,
        status: "active" as const
      },
      {
        ringKm: 40 as const,
        labelTr: "15–40 km · Yaklaşma Çemberi",
        activeCellCount: 2,
        maxDbz: 44,
        estFlashesPerMin: 1.5,
        probabilityPct: 48,
        status: "watch" as const
      },
      {
        ringKm: 100 as const,
        labelTr: "40–100 km · Erken Uyarı Ufku",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 18,
        status: "clear" as const
      }
    ] as [
      {
        ringKm: 15;
        labelTr: string;
        activeCellCount: number;
        maxDbz: number;
        estFlashesPerMin: number;
        probabilityPct: number;
        status: "active";
      },
      {
        ringKm: 40;
        labelTr: string;
        activeCellCount: number;
        maxDbz: number;
        estFlashesPerMin: number;
        probabilityPct: number;
        status: "watch";
      },
      {
        ringKm: 100;
        labelTr: string;
        activeCellCount: number;
        maxDbz: number;
        estFlashesPerMin: number;
        probabilityPct: number;
        status: "clear";
      }
    ];

    // Mod 1 senaryosu: 15 günlük kar = 0 cm, buzlanma = "none", şimşek aktif
    const warmNoSnowDaily = daily.slice(4, 11).map((d) => ({
      ...d,
      tempMin: 12.4,
      tempMax: 22.8,
      airSnowSumCm: 0,
      groundSnowSumCm: 0,
      roadSnowSumCm: 0,
      maxSnowpackDepthCm: 0,
      snowProbMaxPct: 0,
      icingRiskMax: "none" as const
    }));
    const mode1Summary = {
      referenceElevationM: 42,
      soilTempNowC: 16.4,
      roadTempNowC: 18.2,
      hasAnySnow15d: false,
      hasAnySnow30d: false,
      nextSnowHourIso: null,
      nextSnowDateYmd: null,
      total15dAirSnowCm: 0,
      total15dGroundSnowCm: 0,
      total15dRoadSnowCm: 0,
      peak15dSnowpackCm: 0,
      lowest15dSnowLineM: null,
      dekStatus15d: "none" as const,
      dekDeltaTSst850C: null,
      maxIcingRisk48h: "none" as const,
      maxBlowingSnow48h: "none" as const,
      lightningRadar: {
        updatedAtIso: "2026-12-01T12:00",
        radarBacked: true,
        metarConfirmedTs: false,
        safetyLevel: "caution_30_30" as const,
        safetyTitleTr: "Yakın Çevrede Aktif Şimşek Hücresi",
        safetyDetailTr: "0–15 km içinde yıldırım riski bulunuyor.",
        nearestCellKm: 11,
        nearestBearingTr: "GB",
        approachingEtaMin: 14,
        currentFlashesPerMin: 2.4,
        currentLpiJkg: 6.8,
        currentCgFractionPct: 34,
        isThundersnowNow: false,
        rings: baseSafeRings,
        cells: []
      },
      peak48hLightningProbPct: 62,
      peak168hLightningProbPct: 0,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: "2026-12-01T12:00"
    };

    expect(resolveObservatoryDensityMode(mode1Summary, warmNoSnowDaily)).toBe(1);

    const mode1Html = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Antalya",
        daily: warmNoSnowDaily,
        hourly: hourly.slice(0, 24),
        summary: mode1Summary,
        selectedHourIndex: 0,
        unit: "metric"
      })
    );
    expect(mode1Html).toContain("ŞİMŞEK &amp; FIRTINA TAKİBİ");
    expect(mode1Html).toContain("Fırtına Enerjisi");
    expect(mode1Html).toContain("Yere Düşen Yıldırım Oranı");
    expect(mode1Html).not.toContain("15g Kar:");
    expect(mode1Html).not.toContain("4-Rakım Zemin Bütçesi");
    expect(mode1Html).not.toContain("Kar Mikrofiziği");
    expect(mode1Html).not.toContain("BUZ-GRAUPEL");
    expect(mode1Html).not.toContain("Buz-Akısı LPI");
    expect(mode1Html).not.toContain("Bulut-Yer (%CG)");
    expect(mode1Html).not.toContain("7g Zirve: %0");

    // Mod 3 senaryosu (hem kar hem şimşek aktif): "Kar & Buzlanma Takibi" başlığı görünür
    const mode3Summary = {
      ...mode1Summary,
      referenceElevationM: 2215,
      hasAnySnow15d: true,
      total15dAirSnowCm: 14.8,
      total15dGroundSnowCm: 12.2,
      total15dRoadSnowCm: 9.4,
      peak15dSnowpackCm: 12.2,
      lowest15dSnowLineM: 1250,
      maxIcingRisk48h: "high" as const,
      peak168hLightningProbPct: 68
    };
    expect(resolveObservatoryDensityMode(mode3Summary, daily)).toBe(3);

    const mode3Html = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Erciyes",
        daily,
        hourly,
        summary: mode3Summary,
        selectedHourIndex: 0,
        unit: "metric"
      })
    );
    expect(mode3Html).toContain("Kar &amp; Buzlanma Takibi");
    expect(mode3Html).toContain("ŞİMŞEK &amp; FIRTINA TAKİBİ");
    expect(mode3Html).toContain("Fırtına Enerjisi");
    expect(mode3Html).toContain("Yere Düşen Yıldırım Oranı");
    expect(mode3Html).not.toContain("4-Rakım Zemin Bütçesi");
    expect(mode3Html).not.toContain("Kar Mikrofiziği");
    expect(mode3Html).not.toContain("BUZ-GRAUPEL");
  });
});
