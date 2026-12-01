import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

let mockedPathname = "/";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => mockedPathname
}));

import AppShell from "../components/AppShell";
import ExtendedDailyForecastPanel from "../components/ExtendedDailyForecastPanel";
import ForecastFreshnessBanner from "../components/ForecastFreshnessBanner";
import HeroSceneView, {
  formatLocalizedPrecipRate,
  resolveHeroProvinceIdentity,
  resolveWaterBodyBadge
} from "../components/HeroSceneView";
import SnowAndLightningObservatory, {
  resolveObservatoryDensityMode
} from "../components/SnowAndLightningObservatory";
import { WeatherProvider } from "../context/WeatherContext";
import { resolveActiveTemporalView } from "../lib/temporal-view";
import {
  BURSA_CURATED_LOCATIONS,
  DEFAULT_LOCATION
} from "../lib/weather-client";
import type {
  ElevationSnowBand,
  GeoLocation,
  WeatherBundle
} from "../lib/weather-types";

function makePhase2Bundle(overrides?: {
  location?: GeoLocation;
  tempC?: number;
  precipMmHr?: number;
  popPct?: number;
  precipPhase?: "none" | "rain" | "snow" | "sleet" | "freezing_rain" | "hail";
  weatherCode?: number;
  condition?: string;
  airSnowCm?: number;
  groundSnowCm?: number;
  windSpeed?: number;
  windGusts?: number;
  lightningProbPct?: number;
  stormScore?: number;
  icingRisk?: "none" | "low" | "high" | "black_ice";
  summitSnowCm?: number;
  marmaraSstC?: number;
}): WeatherBundle {
  const loc = overrides?.location ?? DEFAULT_LOCATION;
  const tempC = overrides?.tempC ?? 16.4;
  const precipMmHr = overrides?.precipMmHr ?? 0;
  const popPct = overrides?.popPct ?? 8;
  const precipPhase = overrides?.precipPhase ?? "none";
  const weatherCode = overrides?.weatherCode ?? 1;
  const condition = overrides?.condition ?? "Az Bulutlu";
  const airSnowCm = overrides?.airSnowCm ?? 0;
  const groundSnowCm = overrides?.groundSnowCm ?? 0;
  const windSpeed = overrides?.windSpeed ?? 12;
  const windGusts = overrides?.windGusts ?? 20;
  const lightningProbPct = overrides?.lightningProbPct ?? 4;
  const stormScore = overrides?.stormScore ?? 4;
  const icingRisk = overrides?.icingRisk ?? "none";
  const summitSnowCm = overrides?.summitSnowCm ?? 16.5;

  const bands: ElevationSnowBand[] = [
    {
      id: "coast",
      labelTr: "Mudanya / Kıyı",
      elevationM: 15,
      tempMeanC: tempC + 1.2,
      wetBulbMeanC: tempC - 0.5,
      precipPhase: "none",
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
      elevationM: loc.elevation ?? 100,
      tempMeanC: tempC,
      wetBulbMeanC: tempC - 1.5,
      precipPhase: precipPhase === "snow" ? "snow" : precipMmHr >= 0.05 ? "rain" : "none",
      snowProbPct: airSnowCm > 0 ? 90 : 0,
      airSnowCm,
      groundSnowCm,
      roadSnowCm: 0,
      maxSnowpackCm: groundSnowCm,
      slr: airSnowCm > 0 ? 12 : 0,
      snowQualityTr: airSnowCm > 0 ? ("Kuru Kar" as const) : ("Yok" as const),
      isReferenceBand: true
    },
    {
      id: "summit",
      labelTr: "Uludağ Oteller / Zirve",
      elevationM: 1850,
      tempMeanC: -4.8,
      wetBulbMeanC: -5.2,
      precipPhase: summitSnowCm > 0 ? "snow" : "none",
      snowProbPct: summitSnowCm > 0 ? 95 : 0,
      airSnowCm: summitSnowCm,
      groundSnowCm: summitSnowCm * 0.85,
      roadSnowCm: summitSnowCm * 0.7,
      maxSnowpackCm: summitSnowCm,
      slr: 14,
      snowQualityTr: summitSnowCm > 0 ? "Kristal Toz Kar" : "Yok"
    }
  ];

  const hourly = Array.from({ length: 24 }, (_, idx) => {
    const hh = String(idx).padStart(2, "0");
    return {
      time: `2026-12-01T${hh}:00`,
      hourLabel: `${hh}:00`,
      dayLabel: "Bugün",
      temperature: tempC,
      apparentTemperature: tempC - 1.2,
      wetBulbC: tempC - 2.1,
      humidity: 62,
      dewPoint: tempC - 5.0,
      pressure: 1018,
      windSpeed,
      windGusts,
      windDirection: 45,
      cloudCover: precipMmHr >= 0.05 ? 90 : 25,
      visibilityKm: 14,
      uvIndex: 2.4,
      precipitation: idx === 0 ? precipMmHr : 0,
      precipProbability: idx === 0 ? popPct : 5,
      precipConsensus: {
        agreeingModels: precipMmHr >= 0.05 ? 7 : 1,
        totalModels: 8,
        minMm: 0,
        medianMm: idx === 0 ? precipMmHr : 0,
        maxMm: idx === 0 ? precipMmHr * 1.3 : 0,
        p90Mm: idx === 0 ? precipMmHr * 1.25 : 0
      },
      precipType: (precipPhase === "snow"
        ? "snow"
        : precipMmHr >= 0.05
          ? "rain"
          : "none") as "none" | "rain" | "snow",
      precipPhase: idx === 0 ? precipPhase : ("none" as const),
      snowLineElevationM: airSnowCm > 0 ? 400 : 1650,
      wetBulbZeroM: 1800,
      rainAccum: precipPhase === "snow" ? 0 : precipMmHr,
      snowAccum: airSnowCm,
      airSnowCm: idx === 0 ? airSnowCm : 0,
      airSnowProbPct: idx === 0 && airSnowCm > 0 ? 90 : 0,
      groundSnowCm: idx === 0 ? groundSnowCm : 0,
      roadSnowCm: 0,
      snowpackDepthCm: groundSnowCm,
      roadSnowDepthCm: 0,
      snowSlr: airSnowCm > 0 ? 12 : 0,
      snowQualityTr: airSnowCm > 0 ? ("Kuru Kar" as const) : ("Yok" as const),
      icingRisk,
      blowingSnowRisk: "none" as const,
      dekStatus: "none" as const,
      elevationSnowBands: bands,
      weatherCode: idx === 0 ? weatherCode : 1,
      condition: idx === 0 ? condition : "Az Bulutlu",
      isStorm: stormScore >= 45,
      stormScore,
      lightningProbPct: idx === 0 ? lightningProbPct : 2,
      lpiJkg: 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 25,
      isThundersnow: false,
      solarElevationDeg: 28,
      daylight: 1,
      cape: 40,
      cin: -10,
      liftedIndex: 2,
      freezingLevelM: 2100,
      temp850hPa: 4.5
    };
  });

  const daily = [
    {
      date: "2026-12-01",
      dayName: "Bugün",
      tempMin: tempC - 4.2,
      tempMax: tempC + 2.3,
      weatherCode,
      condition,
      precipSum: precipMmHr > 0 ? precipMmHr * 3 : 0.4,
      precipProbabilityMax: popPct,
      precipPhase,
      snowProbMaxPct: airSnowCm > 0 ? 90 : 5,
      airSnowSumCm: airSnowCm * 2,
      groundSnowSumCm: groundSnowCm * 2,
      roadSnowSumCm: 0,
      maxSnowpackDepthCm: groundSnowCm * 2,
      minSnowLineM: 1650,
      dekStatus: "none" as const,
      icingRiskMax: icingRisk,
      blowingSnowMax: "none" as const,
      elevationSnowBands: bands,
      windSpeedMax: windGusts,
      uvIndexMax: 3,
      sunrise: "2026-12-01T08:02",
      sunset: "2026-12-01T17:38"
    }
  ];

  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-12-01T09:00:00.000Z",
    timezone: "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: hourly[0].time,
      temperature: tempC,
      apparentTemperature: tempC - 1.2,
      wetBulbC: tempC - 2.1,
      humidity: 62,
      dewPoint: tempC - 5.0,
      pressure: 1018,
      pressureDelta3h: 0.4,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit basınç",
      windSpeed,
      windGusts,
      windDirection: 45,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: hourly[0].cloudCover,
      visibilityKm: 14,
      uvIndex: 2.4,
      uvLabel: "Düşük",
      precipitation: precipMmHr,
      precipProbability: popPct,
      precipConsensus: hourly[0].precipConsensus,
      precipType: hourly[0].precipType,
      precipPhase,
      snowLineElevationM: hourly[0].snowLineElevationM,
      airSnowCmHr: airSnowCm,
      groundSnowCmHr: groundSnowCm,
      roadSnowCmHr: 0,
      snowpackDepthCm: groundSnowCm,
      dekStatus: "none",
      lightningProbPct,
      lightningFlashesPerMin: 0,
      isThundersnow: false,
      weatherCode,
      condition,
      isStorm: stormScore >= 45,
      stormScore,
      isDay: true,
      solarElevationDeg: 28,
      daylight: 1,
      sunrise: daily[0].sunrise,
      sunset: daily[0].sunset,
      temp850hPa: 4.5
    },
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "6 µg/m³",
      pm25: 6,
      pm10: 12,
      ozone: 40,
      no2: 8,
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
      soilTempNowC: 8.2,
      roadTempNowC: 9.5,
      // Simulates lib/weather.ts setting hasAnySnow15d=true due to Uludağ summit band even when center has 0 cm
      hasAnySnow15d: airSnowCm > 0 || summitSnowCm >= 0.5,
      hasAnySnow30d: airSnowCm > 0 || summitSnowCm >= 0.5,
      nextSnowHourIso: airSnowCm > 0 ? hourly[0].time : null,
      nextSnowDateYmd: airSnowCm > 0 ? daily[0].date : null,
      total15dAirSnowCm: airSnowCm * 2,
      total15dGroundSnowCm: groundSnowCm * 2,
      total15dRoadSnowCm: 0,
      peak15dSnowpackCm: groundSnowCm * 2,
      lowest15dSnowLineM: 1650,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: icingRisk,
      maxBlowingSnow48h: "none",
      lightningRadar: {
        updatedAtIso: "2026-12-01T09:00",
        radarBacked: true,
        metarConfirmedTs: false,
        safetyLevel: lightningProbPct >= 50 ? "caution_30_30" : "safe",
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
          { ringKm: 15, labelTr: "0–15 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 4, status: "clear" },
          { ringKm: 40, labelTr: "15–40 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 5, status: "clear" },
          { ringKm: 100, labelTr: "40–100 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 6, status: "clear" }
        ],
        cells: []
      },
      peak48hLightningProbPct: lightningProbPct,
      peak168hLightningProbPct: lightningProbPct,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      engineVersion: "5.0",
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      ensembleMembers: 212,
      confidencePct: 94,
      tempSpreadC: 0.7,
      pressureSpreadHpa: 0.6,
      currentBreakdown: {
        temperature: { ecmwfIfs: tempC, ecmwfAifs: tempC, icon: tempC, ukmo: tempC, gfs: tempC },
        pressure: { ecmwfIfs: 1018, ecmwfAifs: 1018, icon: 1018, ukmo: 1018, gfs: 1018 },
        windSpeed: { ecmwfIfs: windSpeed, ecmwfAifs: windSpeed, icon: windSpeed, ukmo: windSpeed, gfs: windSpeed },
        temp850hPa: { ecmwfIfs: 4.5, ecmwfAifs: 4.5, icon: 4.5, ukmo: 4.5, gfs: 4.5 },
        precipitation: { ecmwfIfs: precipMmHr, ecmwfAifs: precipMmHr, icon: precipMmHr, ukmo: precipMmHr, gfs: precipMmHr }
      },
      verification: {
        mode: "live-mgm-mesh",
        station: {
          icaoId: "LTBR",
          stationName: "Bursa Yenişehir",
          distanceKm: 42,
          elevationM: 233,
          obsTimeIso: "2026-12-01T08:50:00Z",
          ageMinutes: 10,
          rawOb: "LTBR",
          tempC,
          dewPointC: tempC - 5,
          windSpeedKmh: windSpeed,
          windGustKmh: windGusts,
          windDirectionDeg: 45,
          qnhHpa: 1018,
          visibilityKm: 10,
          wxString: null
        },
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
        marmaraSstC: overrides?.marmaraSstC ?? 14.1,
        activeMicroclimateTags: ["OVADA_RADYASYON", "FOEHN_WATCH"]
      }
    }
  };
}

describe("ATMOS v5 — FAZ 2: '/' Ana Ekran Karmaşa Temizliği ve Tek-Konum İzolasyonu", () => {
  afterEach(() => {
    mockedPathname = "/";
  });

  it("1. '/' rotasında AppShell alt-konum şeridi ve üst konum rozeti gizlenir; '/world' ve '/dashboard' sekmelerinde korunur", () => {
    const bursaBundle = makePhase2Bundle();

    mockedPathname = "/";
    const homeShellHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: bursaBundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(AppShell, null, React.createElement(HeroSceneView))
      )
    );

    expect(homeShellHtml).not.toContain('data-testid="province-sublocation-strip"');
    expect(homeShellHtml).not.toContain('data-testid="shell-active-location-badge"');

    for (const tabRoute of ["/world", "/dashboard", "/lab"]) {
      mockedPathname = tabRoute;
      const otherTabHtml = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: bursaBundle, initialLocation: DEFAULT_LOCATION },
          React.createElement(AppShell, null, React.createElement("div", null, "Sekme"))
        )
      );
      expect(otherTabHtml).toContain('data-testid="province-sublocation-strip"');
      expect(otherTabHtml).toContain('data-testid="shell-active-location-badge"');
      expect(otherTabHtml).toContain("lg:hidden xl:flex");
    }
  });

  it("2. Bursa Merkez (100 m) sakin havada: sıfır başka ilçe/zirve kar sızıntısı, sıfır teknik çip yığını, sıfır #hibrit tablosu ve doğrudan kıyı olmayan konumda sıfır deniz sıcaklığı", () => {
    const calmBursaBundle = makePhase2Bundle({
      location: DEFAULT_LOCATION,
      tempC: 16.4,
      precipMmHr: 0,
      popPct: 8,
      summitSnowCm: 18.5, // Uludağ bandında kar olsa bile Bursa Merkez ekranına sızmaz!
      marmaraSstC: 14.3
    });

    mockedPathname = "/";
    const html = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: calmBursaBundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(HeroSceneView)
      )
    );

    // Temiz tekil konum başlığı ve tek rakım
    expect(html).toContain("Bursa, Türkiye");
    expect(html).toContain("100 m");
    expect(html).toContain("16.4°");
    expect(html).toContain("text-5xl sm:text-7xl lg:text-[5.5rem] xl:text-[6.5rem]");

    // Kaldırılan karmaşa unsurları kesinlikle görünmez
    expect(html).not.toContain("Baz:");
    expect(html).not.toContain("WMO 17116");
    expect(html).not.toContain("İrtifa Hattı:");
    expect(html).not.toContain("Konvektif &amp; Fırtına");
    expect(html).not.toContain("Konvektif & Fırtına");
    expect(html).not.toContain("1/8 model");
    expect(html).not.toContain("850 hPa");
    expect(html).not.toContain("ATMOS v5 ·");
    expect(html).not.toContain("OVADA_RADYASYON");
    expect(html).not.toContain('id="hibrit"');
    expect(html).not.toContain("UBRMSE");
    expect(html).not.toContain("Canlı Radar &amp; Küre");
    expect(html).not.toContain("8-Model &amp; Skew-T");
    expect(html).not.toContain("Canlı Gözlem + 8-Model");
    expect(html).not.toContain("Islak Hazne");

    // 100 m iç/ova konumda Marmara Denizi sıcaklığı ve Uludağ zirve karı sızmaz!
    expect(html).not.toContain("Marmara Denizi");
    expect(html).not.toContain("Uludağ");
    expect(html).not.toContain("1850 m");
    expect(html).not.toContain('id="kar-simsek"');

    // Mudanya (15 m, doğrudan kıyı) seçildiğinde ise Marmara Denizi su sıcaklığı görünür
    const mudanyaLoc = BURSA_CURATED_LOCATIONS.find((c) => c.id === "bursa-mudanya-tr")!;
    const mudanyaBundle = makePhase2Bundle({
      location: mudanyaLoc,
      marmaraSstC: 14.3
    });
    const mudanyaId = resolveHeroProvinceIdentity(mudanyaBundle, mudanyaLoc);
    const mudanyaWb = resolveWaterBodyBadge(mudanyaBundle, mudanyaId, "metric");
    expect(mudanyaWb?.shortLabelTr).toBe("Marmara Denizi");
    expect(mudanyaWb?.tempC).toBe(14.3);

    // Günlük panelin açık çekmecesinde de başka rakım/zirve kar şeridi görünmez
    const dailyExpandedHtml = renderToStaticMarkup(
      React.createElement(ExtendedDailyForecastPanel, {
        daily: calmBursaBundle.daily,
        hourly: calmBursaBundle.hourly,
        unit: "metric",
        location: DEFAULT_LOCATION,
        baseElevationM: 100,
        defaultExpandedDate: calmBursaBundle.daily[0].date
      })
    );
    expect(dailyExpandedHtml).not.toContain("Uludağ");
    expect(dailyExpandedHtml).not.toContain("Zirvede Kar");
    expect(dailyExpandedHtml).not.toContain("yüksek irtifa bandında");

    // Sakin modda SnowAndLightningObservatory doğrudan null döner
    expect(
      resolveObservatoryDensityMode(
        calmBursaBundle.snowAndLightning!,
        calmBursaBundle.daily
      )
    ).toBe(0);
    const calmObsHtml = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Bursa",
        daily: calmBursaBundle.daily,
        hourly: calmBursaBundle.hourly,
        summary: calmBursaBundle.snowAndLightning,
        temporalLightningRadar: resolveActiveTemporalView(calmBursaBundle, 0).lightningRadar,
        selectedHourIndex: 0,
        unit: "metric"
      })
    );
    expect(calmObsHtml).toBe("");
  });

  it("3. Sağ 2x3 Kokpit sadeleştirmesi ('Anlık Durum', 'Rüzgar', 'Basınç') ve 6. kutu 'Yağış Durumu' hem yağışlı hem kuru havada ve Imperial birimde tam uyumludur", () => {
    const dryColdBundle = makePhase2Bundle({
      tempC: -12.4,
      precipMmHr: 0,
      popPct: 10,
      icingRisk: "high"
    });
    const dryHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: dryColdBundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(HeroSceneView)
      )
    );
    expect(dryHtml).toContain("-12.4°");
    expect(dryHtml).toContain("Anlık Durum");
    expect(dryHtml).toContain(">Rüzgar<");
    expect(dryHtml).toContain(">Basınç<");
    expect(dryHtml).toContain(">Yağış Durumu<");
    expect(dryHtml).toContain("Yağış Yok");
    expect(dryHtml).toContain("Don / Buzlanma Riski");

    const heavyRainBundle = makePhase2Bundle({
      tempC: 11.6,
      precipMmHr: 9.2,
      popPct: 90,
      precipPhase: "rain",
      weatherCode: 65,
      condition: "Kuvvetli Yağmur",
      windSpeed: 40,
      windGusts: 58,
      lightningProbPct: 42
    });
    const wetHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: heavyRainBundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(HeroSceneView)
      )
    );
    expect(wetHtml).toContain("Kuvvetli Sağanak");
    expect(wetHtml).toContain("9.2 mm/sa · Olasılık %90");
    expect(wetHtml).toContain("Gök Gürültüsü Riski · %42");
    expect(wetHtml).toContain("Kuvvetli Rüzgar · 58 km/s");

    const stratiformRainBundle = makePhase2Bundle({
      tempC: 11.6,
      precipMmHr: 9.2,
      popPct: 85,
      precipPhase: "rain",
      weatherCode: 63,
      condition: "Kuvvetli Yağmur",
      lightningProbPct: 10
    });
    const stratiformHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: stratiformRainBundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(HeroSceneView)
      )
    );
    expect(stratiformHtml).toContain("Kuvvetli Yağmur");
    expect(stratiformHtml).toContain("9.2 mm/sa · Olasılık %85");

    const wetTelemetry = resolveActiveTemporalView(stratiformRainBundle, 0).telemetry;
    expect(formatLocalizedPrecipRate(wetTelemetry, "imperial")).toBe("0.36 in/sa");
  });

  it("4. ForecastFreshnessBanner: degraded durumunda gizlenir ve '/' üzerinde !bundle iken çift hata kartı üretmez", () => {
    const bundle = makePhase2Bundle();
    mockedPathname = "/";
    const degradedHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: bundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(ForecastFreshnessBanner)
      )
    );
    expect(degradedHtml).toBe("");

    // !bundle durumunda '/' üzerinde ForecastFreshnessBanner null döner, yalnızca HeroSceneView tekil hata kartı basar
    mockedPathname = "/";
    const emptyHomeBannerHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: null, initialError: "Bağlantı zaman aşımı", initialLocation: DEFAULT_LOCATION },
        React.createElement(ForecastFreshnessBanner)
      )
    );
    expect(emptyHomeBannerHtml).toBe("");

    // Diğer sekmelerde (/world) !bundle hatasında sade Türkçe uyarı şeridi görünür
    mockedPathname = "/world";
    const emptyWorldBannerHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: null, initialError: "Bağlantı zaman aşımı", initialLocation: DEFAULT_LOCATION },
        React.createElement(ForecastFreshnessBanner)
      )
    );
    expect(emptyWorldBannerHtml).toContain("Veriler şu an alınamıyor");
    expect(emptyWorldBannerHtml).not.toContain("Canlı Model Servisi Kesintisi");
  });
});
