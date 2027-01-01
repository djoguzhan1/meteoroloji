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

import HeroSceneView from "../components/HeroSceneView";
import HourlyForecastStrip, {
  HOURLY_COL_W,
  HOURLY_CURVE_BOT,
  HOURLY_CURVE_FLOOR_Y,
  HOURLY_CURVE_TOP,
  HOURLY_STAGE_H,
  computeHourlyStripPrecipSplit,
  isHourlySnowLineRelevantConsistent,
  resolveHourlyEffectiveSnowProbPct,
  type HourlyPointWithSubHour,
  type MeteogramLens
} from "../components/HourlyForecastStrip";
import TimeScrubber from "../components/TimeScrubber";
import { WeatherProvider } from "../context/WeatherContext";
import { DEFAULT_LOCATION } from "../lib/weather-client";
import type {
  DailyPoint,
  ElevationSnowBand,
  GeoLocation,
  WeatherBundle
} from "../lib/weather-types";

function makeFaz3Bundle(overrides?: {
  location?: GeoLocation;
  currentTempC?: number;
  hour0TempC?: number;
  currentPrecipMmHr?: number;
  currentPopPct?: number;
  currentPhase?: "none" | "rain" | "snow" | "sleet" | "freezing_rain" | "hail";
  currentWeatherCode?: number;
  currentCondition?: string;
}): WeatherBundle {
  const loc = overrides?.location ?? DEFAULT_LOCATION;
  const currentTempC = overrides?.currentTempC ?? 14.6;
  const hour0TempC = overrides?.hour0TempC ?? 14.6;

  const bands: ElevationSnowBand[] = [
    {
      id: "center",
      labelTr: "Seçili Nokta",
      elevationM: loc.elevation ?? 100,
      tempMeanC: currentTempC,
      wetBulbMeanC: currentTempC - 1.4,
      precipPhase: "none",
      snowProbPct: 0,
      airSnowCm: 0,
      groundSnowCm: 0,
      roadSnowCm: 0,
      maxSnowpackCm: 0,
      slr: 0,
      snowQualityTr: "Yok",
      isReferenceBand: true
    }
  ];

  const hourly: HourlyPointWithSubHour[] = Array.from({ length: 48 }, (_, idx) => {
    const totalHour = 7 + idx; // 07:00 başlangıç -> idx=1 (08:00) gün doğumu, idx=10 (17:00) gün batımı, idx=17 (00:00) Yarın!
    const dayOffset = Math.floor(totalHour / 24);
    const hhNum = totalHour % 24;
    const dateYmd =
      dayOffset === 0 ? "2026-12-01" : dayOffset === 1 ? "2026-12-02" : "2026-12-03";
    const dayLabel = dayOffset === 0 ? "Bugün" : dayOffset === 1 ? "Yarın" : "Çarşamba";
    const hh = String(hhNum).padStart(2, "0");

    // Saat bazlı zengin arketip profilleri:
    // idx 0 (08:00): Şimdi / Kuru ya da override
    // idx 1 (09:00): Kuru ama %28 olasılık (sakin %28, sahte yağmur ikonu YOK)
    // idx 2 (10:00): Kuvvetli Sağanak (8.4 mm/sa, %88, KB 18 km/s)
    // idx 3 (11:00): Yoğun Kar (-2.3°C, 3.8 mm SWE, 4.6 cm havada, 3.9 cm zeminde, %94)
    // idx 4 (12:00): Şiddetli Gök Gürültülü Sağanak (16.5 mm/sa, %95, Şimşek %62)
    // diğer saatler: Tam kuru (< %20 olasılık, minimal '·', sıfır '0.0 mm')
    const isRainHour = idx === 2;
    const isSnowHour = idx === 3;
    const isStormHour = idx === 4;
    const isGhostDryHour = idx === 1;

    const temp =
      idx === 0
        ? hour0TempC
        : isSnowHour
          ? -2.3
          : isRainHour
            ? 11.4
            : isStormHour
              ? 15.8
              : Number((13.2 + Math.sin(idx / 3.8) * 3.1).toFixed(1));

    const precipMm = isRainHour
      ? 8.4
      : isSnowHour
        ? 2.4
        : isStormHour
          ? 16.5
          : 0.01; // gürültü eşiği altı kuru (0.01 < 0.05 mm)

    const popPct = isRainHour
      ? 88
      : isSnowHour
        ? 94
        : isStormHour
          ? 95
          : isGhostDryHour
            ? 28
            : 6;

    const phase = isSnowHour
      ? ("snow" as const)
      : isRainHour || isStormHour
        ? ("rain" as const)
        : ("none" as const);

    const weatherCode = isStormHour
      ? 95
      : isSnowHour
        ? 75
        : isRainHour
          ? 81
          : isGhostDryHour
            ? 61 // Model 61 verse bile precip < 0.05 iken kuru-saat kalkanı sahte yağmur ikonunu engellemeli!
            : 1;

    return {
      time: `${dateYmd}T${hh}:00`,
      hourLabel: `${hh}:00`,
      dayLabel,
      temperature: temp,
      apparentTemperature: Number((temp - 1.5).toFixed(1)),
      wetBulbC: Number((temp - 1.1).toFixed(1)),
      humidity: isRainHour || isSnowHour || isStormHour ? 89 : 58,
      dewPoint: Number((temp - 4.0).toFixed(1)),
      pressure: 1016,
      windSpeed: isRainHour ? 18 : isStormHour ? 34 : 14,
      windGusts: isRainHour ? 31 : isStormHour ? 56 : 22,
      windDirection: isRainHour ? 315 : 45, // 315 -> KB
      cloudCover: isRainHour || isSnowHour || isStormHour ? 95 : 30,
      visibilityKm: isSnowHour ? 2.4 : 14,
      uvIndex: 2.2,
      precipitation: precipMm,
      precipProbability: popPct,
      precipConsensus: {
        agreeingModels: precipMm >= 0.05 ? 8 : 0,
        totalModels: 10,
        minMm: 0,
        medianMm: precipMm >= 0.05 ? precipMm : 0,
        maxMm: precipMm >= 0.05 ? precipMm * 1.25 : 0,
        p90Mm: precipMm >= 0.05 ? precipMm * 1.2 : 0
      },
      precipType: isSnowHour ? "snow" : isRainHour || isStormHour ? "rain" : "none",
      precipPhase: phase,
      snowLineElevationM: isSnowHour ? 350 : 1750,
      wetBulbZeroM: isSnowHour ? 500 : 1900,
      rainAccum: isRainHour || isStormHour ? precipMm : 0,
      snowAccum: isSnowHour ? 2.8 : 0,
      airSnowCm: isSnowHour ? 2.8 : 0,
      airSnowProbPct: isSnowHour ? 94 : 0,
      groundSnowCm: isSnowHour ? 2.2 : 0,
      roadSnowCm: isSnowHour ? 2.8 : 0,
      snowpackDepthCm: isSnowHour ? 2.2 : 0,
      roadSnowDepthCm: isSnowHour ? 2.8 : 0,
      snowSlr: isSnowHour ? 12 : 10,
      snowQualityTr: isSnowHour ? "Kuru Kar" : "Yok",
      icingRisk: isSnowHour ? "high" : "none",
      blowingSnowRisk: "none",
      dekStatus: "none",
      elevationSnowBands: bands,
      weatherCode,
      condition: isStormHour
        ? "Kuvvetli Gök Gürültülü Sağanak"
        : isSnowHour
          ? "Yoğun Kar Yağışlı"
          : isRainHour
            ? "Kuvvetli Sağanak Yağış"
            : "Az Bulutlu",
      isStorm: isStormHour,
      stormScore: isStormHour ? 68 : 6,
      lightningProbPct: isStormHour ? 62 : 3,
      lpiJkg: isStormHour ? 6.4 : 0,
      lightningFlashesPerMin: isStormHour ? 2.4 : 0,
      cgFractionPct: 25,
      isThundersnow: false,
      solarElevationDeg: hhNum >= 8 && hhNum <= 17 ? 24 : -12,
      daylight: hhNum >= 8 && hhNum <= 17 ? 1 : 0,
      cape: isStormHour ? 1150 : 40,
      cin: -12,
      liftedIndex: isStormHour ? -4 : 2,
      freezingLevelM: isSnowHour ? 450 : 2100,
      temp850hPa: isSnowHour ? -6.2 : 4.2
    };
  });

  const daily: DailyPoint[] = [
    {
      date: "2026-12-01",
      dayName: "Bugün",
      tempMin: -2.3,
      tempMax: 16.3,
      weatherCode: 81,
      condition: "Kuvvetli Sağanak Yağış",
      precipSum: 28.7,
      precipProbabilityMax: 95,
      precipPhase: "rain",
      snowProbMaxPct: 94,
      airSnowSumCm: 4.6,
      groundSnowSumCm: 3.9,
      roadSnowSumCm: 2.8,
      maxSnowpackDepthCm: 3.9,
      minSnowLineM: 350,
      dekStatus: "none",
      icingRiskMax: "high",
      blowingSnowMax: "none",
      elevationSnowBands: bands,
      windSpeedMax: 56,
      uvIndexMax: 3.1,
      sunrise: "2026-12-01T08:02",
      sunset: "2026-12-01T17:38"
    },
    {
      date: "2026-12-02",
      dayName: "Yarın",
      tempMin: 6.4,
      tempMax: 15.9,
      weatherCode: 1,
      condition: "Az Bulutlu",
      precipSum: 0,
      precipProbabilityMax: 10,
      precipPhase: "none",
      snowProbMaxPct: 0,
      airSnowSumCm: 0,
      groundSnowSumCm: 0,
      roadSnowSumCm: 0,
      maxSnowpackDepthCm: 0,
      minSnowLineM: 1850,
      dekStatus: "none",
      icingRiskMax: "none",
      blowingSnowMax: "none",
      elevationSnowBands: bands,
      windSpeedMax: 22,
      uvIndexMax: 3.4,
      sunrise: "2026-12-02T08:03",
      sunset: "2026-12-02T17:38"
    }
  ];

  const curPrecip = overrides?.currentPrecipMmHr ?? 0;
  const curPop = overrides?.currentPopPct ?? 8;
  const curPhase = overrides?.currentPhase ?? "none";
  const curCode = overrides?.currentWeatherCode ?? 1;
  const curCond = overrides?.currentCondition ?? "Az Bulutlu";

  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-12-01T08:00:00.000Z",
    timezone: "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: hourly[0].time,
      temperature: currentTempC,
      apparentTemperature: Number((currentTempC - 1.2).toFixed(1)),
      wetBulbC: Number((currentTempC - 1.8).toFixed(1)),
      humidity: 58,
      dewPoint: Number((currentTempC - 4.5).toFixed(1)),
      pressure: 1016,
      pressureDelta3h: 0.3,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit basınç",
      windSpeed: 18,
      windGusts: 31,
      windDirection: 315, // KB
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: curPrecip >= 0.05 ? 92 : 25,
      visibilityKm: 14,
      uvIndex: 2.2,
      uvLabel: "Düşük",
      precipitation: curPrecip,
      precipProbability: curPop,
      precipConsensus: hourly[0].precipConsensus,
      precipType: curPhase === "snow" ? "snow" : curPrecip >= 0.05 ? "rain" : "none",
      precipPhase: curPhase,
      snowLineElevationM: 1750,
      airSnowCmHr: 0,
      groundSnowCmHr: 0,
      roadSnowCmHr: 0,
      snowpackDepthCm: 0,
      dekStatus: "none",
      lightningProbPct: 3,
      lightningFlashesPerMin: 0,
      isThundersnow: false,
      weatherCode: curCode,
      condition: curCond,
      isStorm: false,
      stormScore: 6,
      isDay: true,
      solarElevationDeg: 24,
      daylight: 1,
      sunrise: daily[0].sunrise,
      sunset: daily[0].sunset,
      temp850hPa: 4.2
    },
    airQuality: {
      europeanAqi: 20,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "5 µg/m³",
      pm25: 5,
      pm10: 11,
      ozone: 42,
      no2: 7,
      so2: 2,
      dust: 1
    },
    hourly,
    daily,
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      cape: 40,
      cin: -10,
      liftedIndex: 2,
      freezingLevelM: 2100
    },
    snowAndLightning: {
      referenceElevationM: loc.elevation ?? 100,
      soilTempNowC: 8.4,
      roadTempNowC: 9.2,
      hasAnySnow15d: false,
      hasAnySnow30d: false,
      nextSnowHourIso: null,
      nextSnowDateYmd: null,
      total15dAirSnowCm: 0,
      total15dGroundSnowCm: 0,
      total15dRoadSnowCm: 0,
      peak15dSnowpackCm: 0,
      lowest15dSnowLineM: 1750,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: "none",
      maxBlowingSnow48h: "none",
      lightningRadar: {
        updatedAtIso: "2026-12-01T08:00",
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
        currentCgFractionPct: 25,
        isThundersnowNow: false,
        rings: [
          { ringKm: 15, labelTr: "0–15 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 3, status: "clear" },
          { ringKm: 40, labelTr: "15–40 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 4, status: "clear" },
          { ringKm: 100, labelTr: "40–100 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 5, status: "clear" }
        ],
        cells: []
      },
      peak48hLightningProbPct: 8,
      peak168hLightningProbPct: 8,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      engineVersion: "5.0",
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      ensembleMembers: 212,
      confidencePct: 94,
      tempSpreadC: 0.6,
      pressureSpreadHpa: 0.5,
      currentBreakdown: {
        temperature: { ecmwfIfs: currentTempC, ecmwfAifs: currentTempC, icon: currentTempC, ukmo: currentTempC, gfs: currentTempC },
        pressure: { ecmwfIfs: 1016, ecmwfAifs: 1016, icon: 1016, ukmo: 1016, gfs: 1016 },
        windSpeed: { ecmwfIfs: 18, ecmwfAifs: 18, icon: 18, ukmo: 18, gfs: 18 },
        temp850hPa: { ecmwfIfs: 4.2, ecmwfAifs: 4.2, icon: 4.2, ukmo: 4.2, gfs: 4.2 },
        precipitation: { ecmwfIfs: curPrecip, ecmwfAifs: curPrecip, icon: curPrecip, ukmo: curPrecip, gfs: curPrecip }
      },
      verification: {
        mode: "live-mgm-mesh",
        station: null,
        matchedHours: 48,
        winners: { temperature: "ecmwfIfs", pressure: "ecmwfIfs", wind: "icon" },
        rows: []
      },
      attributions: [],
      engineMeta: {
        activeRegime: "SYNOPTIC_TRANSITION",
        activeRegimeLabel: "Sakin Akış",
        verticalMechanism: "NEUTRAL",
        froudeNumber: 1.0,
        stabilityPct: 94,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 5,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "Kilitli",
        radarSummaryCode: "CLEAR",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        bursaTier1Online: 19,
        ltbrIsolated: true,
        marmaraSstC: 14.1,
        activeMicroclimateTags: []
      }
    }
  };
}

describe("ATMOS v5 — FAZ 3: İkonlu, Jargonsuz & 3D-Senkron Birleşik Saatlik Hava Gösterimi", () => {
  it("1. `/` (HeroSceneView) çift saatlik şerit (<TimeScrubber />) üretmez; tekil Saatlik Hava Durumu doğrudan Hero altında ve bundle.current (canonicalNow) ile 1-e-1 senkron çalışır", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const heroSrc = fs.readFileSync(
      path.join(repoRoot, "components/HeroSceneView.tsx"),
      "utf-8"
    );
    // TimeScrubber diskten silinmemiştir (birim testi uyumu korunur) ama HeroSceneView içinden kaldırılmıştır
    expect(TimeScrubber).toBeTruthy();
    expect(fs.existsSync(path.join(repoRoot, "components/TimeScrubber.tsx"))).toBe(true);
    expect(heroSrc).not.toContain("TimeScrubber");

    // Ham hourly[0] sıcaklığı 11.2°C olsa bile bundle.current (14.6°C) ilk sütun ('Şimdi') ile birebir senkrondur
    const bundle = makeFaz3Bundle({
      currentTempC: 14.6,
      hour0TempC: 11.2
    });

    const html = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialLocation: DEFAULT_LOCATION, initialBundle: bundle },
        React.createElement(HeroSceneView)
      )
    );

    expect(html).toContain('id="saatlik"');
    expect(html).toContain('data-testid="unified-hourly-forecast"');
    expect(html).toContain("Saatlik Hava Durumu");
    expect(html).not.toContain("Saatlik Zaman Çizelgesi");
    expect(html).not.toContain("Saatlik Sinoptik Meteogram");

    // Birleşik şeritte yalnızca 1 adet saatlik zaman çizelgesi listbox'ı bulunur
    const listboxCount = (
      html.match(/aria-label="Saatlik hava durumu zaman çizelgesi"/g) ?? []
    ).length;
    expect(listboxCount).toBe(1);

    // Şimdi (idx = 0) sütunu Hero ile birebir aynı 14.6° küsüratlı sıcaklığı ve KB 18 km/s rüzgarı gösterir
    expect(html).toContain("Şimdi");
    expect(html).toContain("14.6°");
    expect(html).toContain("KB 18 km/sa");
  });

  it("2. HourlyForecastStrip çıktısında rasathane/model jargonu, çakışan w-12 Y-ekseni ve koyu opak kenar maskesi (%0) bulunmaz; şeffaf CSS mask-image kullanılır", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const stripSrc = fs.readFileSync(
      path.join(repoRoot, "components/HourlyForecastStrip.tsx"),
      "utf-8"
    );

    // Çakışan sol eksen ve opak koyu maske sınıfları kaldırılmıştır; CSS maskImage kullanılır
    expect(stripSrc).not.toContain("left-0 top-0 bottom-0 z-20 w-12");
    expect(stripSrc).not.toContain("from-[#0b101d]");
    expect(stripSrc).not.toContain("bg-[#060a13]/92");
    expect(stripSrc).toContain("maskImage");
    expect(stripSrc).toContain("WebkitMaskImage");

    // Geometri sabitleri: 84px sütun ve 136..196px ayrılmış sıcaklık eğrisi kanalı
    expect(HOURLY_COL_W).toBe(84);
    expect(HOURLY_STAGE_H).toBe(308);
    expect(HOURLY_CURVE_TOP).toBe(136);
    expect(HOURLY_CURVE_BOT).toBe(188);
    expect(HOURLY_CURVE_FLOOR_Y).toBe(196);

    const bundle = makeFaz3Bundle();
    const indicesToTest = [0, 1, 2, 3, 4];

    const bannedJargonTokens = [
      "Saatlik Sinoptik Meteogram",
      "8-ŞERİTLİ",
      "EMOS",
      "AI/Ensemble",
      "P10–P90",
      "CAPE",
      "LPI",
      "SWE",
      "SLR",
      "KOŞU UZLAŞISI",
      "0.0 mm"
    ];

    for (const selIdx of indicesToTest) {
      const stripHtml = renderToStaticMarkup(
        React.createElement(HourlyForecastStrip, {
          hourly: bundle.hourly,
          daily: bundle.daily,
          unit: "metric",
          selectedIndex: selIdx,
          canonicalNow: bundle.current,
          location: bundle.location
        })
      );

      for (const token of bannedJargonTokens) {
        expect(
          stripHtml,
          `selectedIndex=${selIdx} çıktısında yasaklı '${token}' jargonu bulundu`
        ).not.toContain(token);
      }
      expect(stripHtml).not.toMatch(/\bTw\b/);
      expect(stripHtml).not.toMatch(/>\s*iz\s*</i);
      expect(stripHtml).toContain("mask-image:linear-gradient");
    }
  });

  it("3. Küsüratlı sıcaklık (14.6°, -2.3°), canlı h-8 w-8 ikonlar, yağış şiddeti rozetleri, kuru saat kalkanı, rüzgar oku, ufuk sekmeleri, Oynat/Şimdi'ye dön ve tek satır özet eksiksiz çalışır", () => {
    const bundle = makeFaz3Bundle();

    // Durum A: selectedIndex = 0 (Şimdi · Kuru) -> Şimdi'ye dön gizli, Oynat ve 24/48/7 Gün görünür
    const htmlNow = renderToStaticMarkup(
      React.createElement(HourlyForecastStrip, {
        hourly: bundle.hourly,
        daily: bundle.daily,
        unit: "metric",
        selectedIndex: 0,
        horizonHours: 24,
        canonicalNow: bundle.current,
        location: bundle.location
      })
    );

    expect(htmlNow).toContain("24 Saat");
    expect(htmlNow).toContain("48 Saat");
    expect(htmlNow).toContain("7 Gün");
    expect(htmlNow).toContain("Oynat");
    expect(htmlNow).not.toContain("Şimdi&#x27;ye dön");
    expect(htmlNow).not.toContain("Şimdi'ye dön");

    // Küsüratlı sıcaklıklar ve h-8 w-8 canlı hava ikonları
    expect(htmlNow).toContain("14.6°");
    expect(htmlNow).toContain("-2.3°");
    expect(htmlNow).toContain("h-8 w-8");

    // Gün ayracı ve gün doğumu / batımı işaretçileri
    expect(htmlNow).toContain("Bugün");
    expect(htmlNow).toContain("Yarın");
    expect(htmlNow).toContain("08:02");
    expect(htmlNow).toContain("17:38");

    // Sütun bazlı yağış şiddeti & kuru-saat kalkanı:
    // idx 1 (%28 olasılık ama 0.01 mm < 0.05 mm kuru) -> sakin %28 gösterir, sahte yağmur/0.0 mm göstermez
    expect(htmlNow).toContain("%28");
    // idx 2 (8.4 mm/sa yağmur) -> Kuvvetli + %88 + 8.4 mm
    expect(htmlNow).toContain("Kuvvetli");
    expect(htmlNow).toContain("%88");
    expect(htmlNow).toContain("8.4 mm");
    // idx 3 (4.6 cm kar, -2.3°C) -> Yoğun Kar + %94 + 4.6 cm
    expect(htmlNow).toContain("Yoğun Kar");
    expect(htmlNow).toContain("%94");
    expect(htmlNow).toContain("2.8 cm");
    // idx 4 (16.5 mm/sa fırtına) -> Şiddetli Oraj + %95 + 16.5 mm
    expect(htmlNow).toContain("Şiddetli Oraj");
    expect(htmlNow).toContain("%95");
    expect(htmlNow).toContain("16.5 mm");

    // Rüzgar yön oku + Türkçe yön kısaltması + hız
    expect(htmlNow).toContain("transform:rotate(135deg)"); // (315 + 180) % 360 = 135deg
    expect(htmlNow).toContain("KB 18 km/sa");

    // Durum B: selectedIndex = 3 (Yoğun Kar saati seçili) -> Şimdi'ye dön görünür + tek satır özet + Kar Tutma rozeti
    const htmlSnowSelected = renderToStaticMarkup(
      React.createElement(HourlyForecastStrip, {
        hourly: bundle.hourly,
        daily: bundle.daily,
        unit: "metric",
        selectedIndex: 3,
        horizonHours: 48,
        canonicalNow: bundle.current,
        location: bundle.location
      })
    );

    expect(htmlSnowSelected).toContain("Şimdi&#x27;ye dön");
    expect(htmlSnowSelected).toContain('data-testid="hourly-selected-summary"');
    expect(htmlSnowSelected).toContain("Bugün 10:00");
    expect(htmlSnowSelected).toContain("Hissedilen");
    expect(htmlSnowSelected).toContain("-3.8°C");
    expect(htmlSnowSelected).toContain("Nem");
    expect(htmlSnowSelected).toContain("%89");
    expect(htmlSnowSelected).toContain("Yoğun Kar");
    expect(htmlSnowSelected).toContain("2.8 cm/sa");
    expect(htmlSnowSelected).toContain("KD 14 km/sa · Hamle 22 km/sa");
    expect(htmlSnowSelected).toContain("Kar Tutma 2.2 cm/sa");

    // Durum C: selectedIndex = 4 (Şimşekli fırtına saati seçili) -> Şimşek Riski %62 rozeti görünür
    const htmlStormSelected = renderToStaticMarkup(
      React.createElement(HourlyForecastStrip, {
        hourly: bundle.hourly,
        daily: bundle.daily,
        unit: "metric",
        selectedIndex: 4,
        horizonHours: 48,
        canonicalNow: bundle.current,
        location: bundle.location
      })
    );
    expect(htmlStormSelected).toContain("Şimşek Riski %62");
    expect(htmlStormSelected).toContain("KD 34 km/sa · Hamle 56 km/sa");

    // Durum D: Imperial birim sisteminde sıfır metrik sızıntı (°F, mph, in)
    const htmlImperial = renderToStaticMarkup(
      React.createElement(HourlyForecastStrip, {
        hourly: bundle.hourly,
        daily: bundle.daily,
        unit: "imperial",
        selectedIndex: 2,
        horizonHours: 24,
        canonicalNow: bundle.current,
        location: bundle.location
      })
    );
    expect(htmlImperial).toContain("mph");
    expect(htmlImperial).toContain("in/sa");
    expect(htmlImperial).toContain("°F");
    expect(htmlImperial).not.toContain("km/sa");
    expect(htmlImperial).not.toContain("mm/sa");
    expect(htmlImperial).not.toContain("°C");

    // Korunması zorunlu yardımcı export'ların doğrulaması
    const lensCheck: MeteogramLens = "synoptic";
    expect(lensCheck).toBe("synoptic");
    const splitSnow = computeHourlyStripPrecipSplit(bundle.hourly[3]);
    expect(splitSnow.isWetActive).toBe(true);
    expect(splitSnow.airSnowCm).toBe(2.8);
    expect(resolveHourlyEffectiveSnowProbPct(bundle.hourly[3], true)).toBe(94);
    expect(
      isHourlySnowLineRelevantConsistent(bundle.hourly[3], splitSnow, 100)
    ).toBe(true);

    const splitDry = computeHourlyStripPrecipSplit(bundle.hourly[5]);
    expect(splitDry.isWetActive).toBe(false);
    expect(resolveHourlyEffectiveSnowProbPct(bundle.hourly[5], false)).toBe(0);
  });
});
