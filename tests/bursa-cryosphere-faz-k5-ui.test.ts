import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SnowAndLightningObservatory, {
  BursaCryosphereObservatoryPanel
} from "../components/SnowAndLightningObservatory";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import type {
  BursaCryosphereSummary,
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  SnowAndLightningObservatorySummary
} from "../lib/weather-types";

function makeCryosphereFixture(): BursaCryosphereSummary {
  return {
    version: "6.2",
    marmaraSstC: 11.4,
    westBlackSeaSstC: 9.8,
    tomography: {
      observedSnowLineM: 420,
      hasActivePrecipBracket: true,
      confidence: "high",
      method: "precip_bracket",
      stationCountUsed: 14,
      maxRainElevationM: 210,
      minSnowElevationM: 630,
      snowpackStationIds: ["17676", "19915"]
    },
    radar2d: {
      available: true,
      sector: "NORTHERLY_DEK",
      currentDbz: 36,
      currentRateMmHr: 2.8
    },
    l4Cryo: {
      scope: "canonical",
      precipBiasMultiplier: 1.09,
      precipBiasActive: true,
      snowLineBiasM: -85,
      snowLineBiasActive: true
    },
    diabatic: {
      diabaticSnowLineDropM: 240,
      sweFlipMm: 3.1,
      rainToSnowFlipIso: "2026-01-20T04:20"
    },
    quantumSnow: {
      matchedMemberCount: 212,
      horizon24h: {
        p10Cm: 3.4,
        p50Cm: 8.6,
        p90Cm: 16.2,
        probGe1CmPct: 96,
        probGe5CmPct: 78,
        probGe15CmPct: 22,
        probGe30CmPct: 4
      },
      horizon72h: {
        p10Cm: 7.2,
        p50Cm: 15.8,
        p90Cm: 29.5,
        probGe1CmPct: 99,
        probGe5CmPct: 91,
        probGe15CmPct: 54,
        probGe30CmPct: 12
      },
      horizon168h: {
        p10Cm: 8.0,
        p50Cm: 18.4,
        p90Cm: 34.0,
        probGe1CmPct: 99,
        probGe5CmPct: 92,
        probGe15CmPct: 60,
        probGe30CmPct: 18
      },
      knifeEdge72h: {
        snowAtMinus05Cm: 24.5,
        snowAtBaseCm: 15.8,
        snowAtPlus05Cm: 6.1,
        deltaCmPerDegC: 18.4,
        isKnifeEdge: true
      },
      dominantCrystalHabit: {
        habit: "dendrite",
        labelTr: "Dendrit (Yıldız Kristali — Toz Kar)",
        typicalSlrRange: [13, 18]
      },
      maxWetSnowLoadKgM2: 14.6,
      wetSnowLoadRisk: "high",
      asphaltStickIso: "2026-01-20T05:15",
      asphaltStickLeadMinutes: 135,
      uludagPowderScore: 88,
      uludagPowderLabelTr: "Mükemmel Toz Kar (DGZ)"
    },
    matrix22: BURSA_CRYOSPHERE_22_POINTS.map((pt) => ({
      id: pt.id,
      districtKey: pt.districtKey,
      nameTr: pt.nameTr,
      kind: pt.kind,
      subBasin: pt.subBasin,
      elevationM: pt.elevationM,
      ...(pt.highwayRouteTr ? { highwayRouteTr: pt.highwayRouteTr } : {}),
      tempNowC: pt.elevationM >= 800 ? -3.4 : 0.6,
      wetBulbNowC: pt.elevationM >= 800 ? -4.1 : -0.1,
      precipNowMmHr: 2.2,
      radarDbzNow: 34,
      phaseNow: pt.elevationM >= 350 ? "snow" : "sleet",
      snow24hCm: pt.elevationM >= 800 ? 18.5 : 6.2,
      snow72hCm: pt.elevationM >= 800 ? 36.0 : 12.4,
      groundSnow72hCm: pt.elevationM >= 800 ? 33.2 : 8.5,
      snowLineNowM: 380,
      roadIcingRisk: pt.elevationM >= 450 ? "black_ice" : "high",
      dekTier: pt.districtKey === "uludag" || pt.districtKey === "mudanya" ? "strong" : "none"
    }))
  };
}

function makeHourlyAndDaily(): {
  hourly: HourlyPoint[];
  daily: DailyPoint[];
  summary: SnowAndLightningObservatorySummary;
} {
  const hourly: HourlyPoint[] = Array.from({ length: 24 }, (_, idx) => {
    const hh = String(idx).padStart(2, "0");
    return {
      time: `2026-01-20T${hh}:00`,
      hourLabel: `${hh}:00`,
      dayLabel: "Bugün",
      temperature: 0.4,
      apparentTemperature: -3.2,
      wetBulbC: -0.2,
      humidity: 91,
      dewPoint: -0.9,
      pressure: 1011,
      windSpeed: 24,
      windGusts: 38,
      windDirection: 330,
      cloudCover: 98,
      visibilityKm: 2.2,
      uvIndex: 1,
      precipitation: 2.1,
      precipProbability: 92,
      precipConsensus: {
        agreeingModels: 7,
        totalModels: 8,
        minMm: 1.4,
        medianMm: 2.1,
        maxMm: 3.0
      },
      precipType: "snow",
      precipPhase: "snow",
      snowLineElevationM: 380,
      wetBulbZeroM: 320,
      rainAccum: 0,
      snowAccum: 2.4,
      airSnowCm: 2.4,
      airSnowProbPct: 88,
      groundSnowCm: 1.9,
      roadSnowCm: 1.4,
      snowpackDepthCm: 6.5,
      roadSnowDepthCm: 2.8,
      snowSlr: 13.5,
      snowQualityTr: "Kuru Kar",
      icingRisk: "high",
      blowingSnowRisk: "drifting",
      dekStatus: "heavy_dek",
      weatherCode: 73,
      condition: "Kar Yağışlı",
      isStorm: false,
      stormScore: 10,
      lightningProbPct: 4,
      lpiJkg: 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 25,
      isThundersnow: false,
      solarElevationDeg: 10,
      daylight: 0.4,
      cape: 40,
      cin: 0,
      liftedIndex: 1.5,
      freezingLevelM: 520,
      temp850hPa: -9.8
    };
  });

  const daily: DailyPoint[] = [
    {
      date: "2026-01-20",
      dayName: "Bugün",
      tempMin: -1.8,
      tempMax: 1.4,
      weatherCode: 73,
      condition: "Yoğun Kar Yağışlı",
      precipSum: 22.4,
      precipProbabilityMax: 94,
      precipPhase: "snow",
      snowProbMaxPct: 92,
      airSnowSumCm: 15.8,
      groundSnowSumCm: 11.2,
      roadSnowSumCm: 7.4,
      maxSnowpackDepthCm: 12.0,
      minSnowLineM: 320,
      dekStatus: "heavy_dek",
      icingRiskMax: "black_ice",
      blowingSnowMax: "drifting",
      windSpeedMax: 34,
      uvIndexMax: 2,
      sunrise: "2026-01-20T08:12",
      sunset: "2026-01-20T18:05"
    }
  ];

  const summary: SnowAndLightningObservatorySummary = {
    referenceElevationM: 100,
    soilTempNowC: 0.2,
    roadTempNowC: -0.4,
    hasAnySnow15d: true,
    hasAnySnow30d: true,
    nextSnowHourIso: "2026-01-20T00:00",
    nextSnowDateYmd: "2026-01-20",
    total15dAirSnowCm: 22.0,
    total15dGroundSnowCm: 14.8,
    total15dRoadSnowCm: 7.4,
    peak15dSnowpackCm: 12.0,
    lowest15dSnowLineM: 320,
    dekStatus15d: "heavy_dek",
    dekDeltaTSst850C: 21.2,
    maxIcingRisk48h: "black_ice",
    maxBlowingSnow48h: "drifting",
    peak48hLightningProbPct: 4,
    peak168hLightningProbPct: 4,
    peak168hFlashesPerMin: 0,
    hasThundersnow168h: false,
    nextLightningHourIso: null,
    lightningRadar: {
      updatedAtIso: "2026-01-20T02:00",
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
        {
          ringKm: 15,
          labelTr: "0–15 km",
          activeCellCount: 0,
          maxDbz: 0,
          estFlashesPerMin: 0,
          probabilityPct: 2,
          status: "clear"
        },
        {
          ringKm: 40,
          labelTr: "15–40 km",
          activeCellCount: 0,
          maxDbz: 0,
          estFlashesPerMin: 0,
          probabilityPct: 3,
          status: "clear"
        },
        {
          ringKm: 100,
          labelTr: "40–100 km",
          activeCellCount: 0,
          maxDbz: 0,
          estFlashesPerMin: 0,
          probabilityPct: 4,
          status: "clear"
        }
      ],
      cells: []
    }
  };

  return { hourly, daily, summary };
}

describe("ATMOS CRYOSPHERE v6.2 — Faz K5 Observatory UI & Zero-Bleed Contract", () => {
  it("1. renders the full Bursa Cryosphere v6.2 panel (P10/P50/P90, knife-edge, crystal, Uludağ powder, 22-point matrix + 3 passes) for TR-16", () => {
    const { hourly, daily, summary } = makeHourlyAndDaily();
    const cryosphere = makeCryosphereFixture();
    const bursaLoc: GeoLocation = {
      id: "bursa-tr",
      name: "Bursa",
      admin1: "Bursa",
      country: "Türkiye",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100,
      timezone: "Europe/Istanbul",
      provinceCode: "TR-16"
    };

    const html = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Bursa",
        location: bursaLoc,
        daily,
        hourly,
        summary,
        cryosphere,
        unit: "metric",
        defaultExpanded: true
      })
    );

    expect(html).toContain('data-testid="bursa-cryosphere-v62-panel"');
    expect(html).toContain("BURSA CRYOSPHERE v6.2");
    expect(html).toContain("212 Eşleşmiş Ensemble Üyesi");
    expect(html).toContain("Marmara SST:");
    expect(html).toContain("Batı Karadeniz SST:");
    expect(html).toContain("3D Gözlem Sınırı:");
    expect(html).toContain("Kuzeyli DEK");
    expect(html).toContain("L4 Cryo");
    expect(html).toContain("P10 (Alt Sınır)");
    expect(html).toContain("P50 (Medyan)");
    expect(html).toContain("P90 (Üst Senaryo)");
    expect(html).toContain("±0.5°C Bıçak Sırtı");
    expect(html).toContain("KRİTİK EŞİK");
    expect(html).toContain("Dendrit");
    expect(html).toContain("14.6 kg/m²");
    expect(html).toContain("Kara Dönüş: ~04:20");
    expect(html).toContain("Asfalt Tutma: 05:15 (+135 dk)");
    expect(html).toContain("88/100");
    expect(html).toContain("Mükemmel Toz Kar (DGZ)");
    expect(html).toContain("Tümü (22)");
    expect(html).toContain("Kış Geçitleri (3)");
    expect(html).toContain("Mezitler Geçidi (D200)");
    expect(html).toContain("Domaniç Geçidi");
    expect(html).toContain("Dürdane / Gemlik Geçidi");
    expect(html).toContain("Uludağ");
  });

  it("2. enforces 0% UI bleed on non-Bursa provinces even if a cryosphere payload were passed", () => {
    const { hourly, daily, summary } = makeHourlyAndDaily();
    const cryosphere = makeCryosphereFixture();
    const erciyesLoc: GeoLocation = {
      id: "kayseri-erciyes-tr",
      name: "Erciyes",
      admin1: "Kayseri",
      country: "Türkiye",
      lat: 38.54,
      lon: 35.53,
      elevation: 2215,
      timezone: "Europe/Istanbul",
      provinceCode: "TR-38"
    };

    const html = renderToStaticMarkup(
      React.createElement(SnowAndLightningObservatory, {
        cityName: "Erciyes",
        location: erciyesLoc,
        daily,
        hourly,
        summary,
        cryosphere,
        unit: "metric",
        defaultExpanded: true
      })
    );

    expect(html).not.toContain("bursa-cryosphere-v62-panel");
    expect(html).not.toContain("BURSA CRYOSPHERE");
    expect(html).not.toContain("Mezitler Geçidi");
    expect(html).not.toContain("Domaniç Geçidi");
  });

  it("3. supports imperial units cleanly (localized thresholds & ±0.9°F knife-edge), renders (Şimdi) at 0-min lead, and satisfies RED-05 zero server-module import invariant", () => {
    const cryosphere = makeCryosphereFixture();
    cryosphere.quantumSnow.asphaltStickLeadMinutes = 0;
    const imperialHtml = renderToStaticMarkup(
      React.createElement(BursaCryosphereObservatoryPanel, {
        cryosphere,
        unit: "imperial"
      })
    );
    expect(imperialHtml).toContain("°F");
    expect(imperialHtml).toContain("ft");
    expect(imperialHtml).toContain("±0.9°F Bıçak Sırtı");
    expect(imperialHtml).toContain("/°F");
    expect(imperialHtml).toContain("(Şimdi)");

    const obsSrc = fs.readFileSync(
      path.join(process.cwd(), "components", "SnowAndLightningObservatory.tsx"),
      "utf8"
    );
    expect(obsSrc).not.toMatch(/from\s+["']node:/);
    expect(obsSrc).not.toContain("bursa-cryosphere-ledger");
    expect(obsSrc).not.toContain("bursa-microgrid-2d");
    expect(obsSrc).not.toContain("cloud-kv");

    const weatherSrc = fs.readFileSync(
      path.join(process.cwd(), "lib", "weather.ts"),
      "utf8"
    );
    expect(weatherSrc).toContain(
      '(!isBursaDomain || cloudDiskHit.bundle.cryosphere?.version === "6.2")'
    );
  });
});
