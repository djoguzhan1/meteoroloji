import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => "/world"
}));

import LiveRadarMap, {
  latToWorldY,
  lonToWorldX,
  worldXToLon,
  worldYToLat
} from "../components/LiveRadarMap";
import WorldView from "../components/WorldView";
import { WeatherProvider } from "../context/WeatherContext";
import {
  BURSA_PHENOMENON_IDS,
  BURSA_PHENOMENON_VISUALS,
  BURSA_SEVERITY_PALETTES,
  declutterBursaWarningSymbols,
  getBursaPhenomenonVisualSpec,
  mergeBursaRadarWarnings,
  type BursaPhenomenonId
} from "../lib/bursa-radar-warning-ui";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import { DEFAULT_LOCATION } from "../lib/weather-client";
import type {
  BursaRadarWarningPayload,
  BursaRadarWarningSymbol,
  GeoLocation,
  LightningProximityRadar,
  WeatherBundle
} from "../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "..");

const DISPERSED_SEVEN_PHENOMENON_SYMBOLS: BursaRadarWarningSymbol[] = [
  {
    id: "sym-snow-karacabey",
    pointId: "bursa-karacabey",
    districtKey: "karacabey",
    nameTr: "Karacabey",
    lat: 40.2111,
    lon: 28.3612,
    elevationM: 25,
    phenomenon: "snow",
    labelTr: "Kar Yağışı",
    shortBadgeTr: "KAR",
    severity: "watch",
    probabilityPct: 68,
    confidencePct: 74,
    radarDbz: 24,
    etaMinutes: 25,
    status: "approaching",
    driversTr: ["Tw 0.4°C", "Kar 1.2 cm/sa"]
  },
  {
    id: "sym-graupel-mudanya",
    pointId: "bursa-mudanya",
    districtKey: "mudanya",
    nameTr: "Mudanya",
    lat: 40.3755,
    lon: 28.8825,
    elevationM: 18,
    phenomenon: "graupel",
    labelTr: "Bulgur Kar (Graupel)",
    shortBadgeTr: "BULGUR",
    severity: "warning",
    probabilityPct: 76,
    confidencePct: 79,
    radarDbz: 34,
    etaMinutes: 0,
    status: "active",
    driversTr: ["700 hPa -15.0°C", "Marmara DEK konveksiyonu"]
  },
  {
    id: "sym-lapa-osmangazi",
    pointId: "bursa-osmangazi",
    districtKey: "osmangazi",
    nameTr: "Osmangazi",
    lat: 40.1965,
    lon: 29.0385,
    elevationM: 155,
    phenomenon: "heavy_large_flake_snow",
    labelTr: "Lapa Lapa Yoğun Kar",
    shortBadgeTr: "LAPA",
    severity: "warning",
    probabilityPct: 82,
    confidencePct: 84,
    radarDbz: 32,
    etaMinutes: 0,
    status: "active",
    driversTr: ["İzotermal Tw 0.1°C", "Bright-band 32 dBZ"]
  },
  {
    id: "sym-blizzard-harmancik",
    pointId: "bursa-harmancik",
    districtKey: "harmancik",
    nameTr: "Harmancık",
    lat: 39.6795,
    lon: 29.1515,
    elevationM: 710,
    phenomenon: "blizzard",
    labelTr: "Tipi (Kar Fırtınası)",
    shortBadgeTr: "TİPİ",
    severity: "severe",
    probabilityPct: 88,
    confidencePct: 86,
    radarDbz: 36,
    etaMinutes: 0,
    status: "active",
    driversTr: ["Hamle 68 km/sa", "Tw -3.2°C"]
  },
  {
    id: "sym-extreme-rain-iznik",
    pointId: "bursa-iznik",
    districtKey: "iznik",
    nameTr: "İznik",
    lat: 40.4285,
    lon: 29.7215,
    elevationM: 96,
    phenomenon: "extreme_rainfall",
    labelTr: "Şiddetli Yağış",
    shortBadgeTr: "ŞİDDETLİ",
    severity: "warning",
    probabilityPct: 80,
    confidencePct: 81,
    radarDbz: 44,
    etaMinutes: 15,
    status: "approaching",
    driversTr: ["Yağış 19.0 mm/sa", "44 dBZ"]
  },
  {
    id: "sym-flash-rain-mezitler",
    pointId: "bursa-pass-mezitler-d200",
    districtKey: "mezitler-d200",
    nameTr: "Mezitler Geçidi (D200)",
    lat: 40.005,
    lon: 29.662,
    elevationM: 850,
    phenomenon: "flash_extreme_rainfall",
    labelTr: "Ani Ekstrem Sağanak",
    shortBadgeTr: "ANİ SEL",
    severity: "severe",
    probabilityPct: 91,
    confidencePct: 89,
    radarDbz: 52,
    etaMinutes: 0,
    status: "active",
    driversTr: ["Sağanak 31.0 mm/sa", "52 dBZ pik"]
  },
  {
    id: "sym-thunder-buyukorhan",
    pointId: "bursa-buyukorhan",
    districtKey: "buyukorhan",
    nameTr: "Büyükorhan",
    lat: 39.772,
    lon: 28.885,
    elevationM: 760,
    phenomenon: "thunderstorm_lightning",
    labelTr: "Oraj ve Şimşek/Yıldırım",
    shortBadgeTr: "ORAJ",
    severity: "severe",
    probabilityPct: 93,
    confidencePct: 90,
    radarDbz: 50,
    etaMinutes: 10,
    status: "approaching",
    driversTr: ["LPI 5.4 J/kg", "CAPE 1350 J/kg"]
  }
];

function buildWarningPayload(
  symbols: BursaRadarWarningSymbol[] = DISPERSED_SEVEN_PHENOMENON_SYMBOLS,
  generatedAtIso = "2026-12-10T16:00:00.000Z"
): BursaRadarWarningPayload {
  return {
    generatedAtIso,
    modelVersion: "bursa-brain-v5-2026",
    windowHours: 24,
    learningActive: true,
    learningSampleCount: 5,
    learningConfidencePct: 86,
    activeSystemId: "sys-bursa-test-01",
    activeSystemRegime: "MIXED_TRANSITION",
    learnedZrMultiplier: 1.18,
    symbols
  };
}

function makeClearRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-12-10T16:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık Alan Güvenli",
    safetyDetailTr: "Yakında deşarj yok.",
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
        labelTr: "0–15 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 0,
        status: "clear"
      },
      {
        ringKm: 40,
        labelTr: "15–40 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 0,
        status: "clear"
      },
      {
        ringKm: 100,
        labelTr: "40–100 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 0,
        status: "clear"
      }
    ],
    cells: []
  };
}

function buildMinimalBundle(
  loc: GeoLocation,
  bursaBrainWarnings?: BursaRadarWarningPayload
): WeatherBundle {
  const elev = loc.elevation ?? 100;
  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-12-10T16:00:00.000Z",
    timezone: loc.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: "2026-12-10T16:00:00.000Z",
      cachedAtMs: Date.UTC(2026, 11, 10, 16, 0, 0),
      ageSeconds: 10
    },
    current: {
      time: "2026-12-10T19:00",
      temperature: 4.2,
      apparentTemperature: 1.5,
      wetBulbC: 2.1,
      humidity: 88,
      dewPoint: 1.8,
      pressure: 1009,
      pressureDelta3h: -1.8,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Basınç düşüyor",
      windSpeed: 22,
      windGusts: 42,
      windDirection: 320,
      beaufort: { scale: 4, label: "Orta Rüzgar" },
      cloudCover: 92,
      visibilityKm: 6,
      uvIndex: 0,
      uvLabel: "Düşük",
      precipitation: 4.5,
      precipProbability: 85,
      precipConsensus: {
        agreeingModels: 7,
        totalModels: 8,
        minMm: 2.5,
        medianMm: 4.5,
        maxMm: 7.0
      },
      precipType: "rain",
      precipPhase: "rain",
      weatherCode: 63,
      condition: "Yağmurlu",
      isStorm: true,
      stormScore: 62,
      isDay: false,
      solarElevationDeg: -10,
      daylight: 0,
      sunrise: "08:05",
      sunset: "17:38",
      temp850hPa: -4.2
    },
    airQuality: {
      europeanAqi: 24,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "8 µg/m³",
      pm25: 8,
      pm10: 14,
      ozone: 42,
      no2: 12,
      so2: 3,
      dust: 2
    },
    hourly: [
      {
        time: "2026-12-10T19:00",
        hourLabel: "19:00",
        dayLabel: "Bugün",
        temperature: 4.2,
        apparentTemperature: 1.5,
        wetBulbC: 2.1,
        humidity: 88,
        dewPoint: 1.8,
        pressure: 1009,
        windSpeed: 22,
        windGusts: 42,
        windDirection: 320,
        cloudCover: 92,
        visibilityKm: 6,
        uvIndex: 0,
        precipitation: 4.5,
        precipProbability: 85,
        precipConsensus: {
          agreeingModels: 7,
          totalModels: 8,
          minMm: 2.5,
          medianMm: 4.5,
          maxMm: 7.0
        },
        precipType: "rain",
        precipPhase: "rain",
        rainAccum: 4.5,
        snowAccum: 0,
        weatherCode: 63,
        condition: "Yağmurlu",
        isStorm: true,
        stormScore: 62,
        solarElevationDeg: -10,
        daylight: 0,
        cape: 220,
        cin: -10,
        liftedIndex: 0.4,
        freezingLevelM: 1250,
        temp850hPa: -4.2
      }
    ],
    daily: [
      {
        date: "2026-12-10",
        dayName: "Bugün",
        tempMax: 8,
        tempMin: 2,
        weatherCode: 63,
        condition: "Yağmurlu",
        precipSum: 18,
        precipProbabilityMax: 90,
        precipPhase: "rain",
        windSpeedMax: 28,
        uvIndexMax: 2,
        sunrise: "2026-12-10T08:05",
        sunset: "2026-12-10T17:38"
      }
    ],
    sounding: [
      {
        pressure: 1000,
        altitudeM: elev,
        temperature: 4.2,
        dewPoint: 1.8,
        humidity: 88,
        windSpeedKt: 12,
        windDirection: 320
      },
      {
        pressure: 850,
        altitudeM: 1480,
        temperature: -4.2,
        dewPoint: -6.0,
        humidity: 85,
        windSpeedKt: 24,
        windDirection: 330
      }
    ],
    hourlySoundings: [],
    nativeConvective: {
      cape: 220,
      cin: -10,
      liftedIndex: 0.4,
      freezingLevelM: 1250
    },
    snowAndLightning: {
      referenceElevationM: elev,
      soilTempNowC: 5.0,
      roadTempNowC: 4.5,
      hasAnySnow15d: false,
      hasAnySnow30d: false,
      nextSnowHourIso: null,
      nextSnowDateYmd: null,
      total15dAirSnowCm: 0,
      total15dGroundSnowCm: 0,
      total15dRoadSnowCm: 0,
      peak15dSnowpackCm: 0,
      lowest15dSnowLineM: null,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: "none",
      maxBlowingSnow48h: "none",
      lightningRadar: makeClearRadar(),
      peak48hLightningProbPct: 12,
      peak168hLightningProbPct: 18,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    ...(bursaBrainWarnings ? { bursaBrainWarnings } : {}),
    hybrid: {
      activeModels: ["ecmwfIfs", "icon"],
      confidencePct: 88,
      tempSpreadC: 0.9,
      pressureSpreadHpa: 1.1,
      currentBreakdown: {
        temperature: { ecmwfIfs: 4.2, ecmwfAifs: 4.1, icon: 4.3, ukmo: 4.0, gfs: 4.4 },
        pressure: { ecmwfIfs: 1009, ecmwfAifs: 1009, icon: 1009, ukmo: 1009, gfs: 1010 },
        windSpeed: { ecmwfIfs: 22, ecmwfAifs: 21, icon: 23, ukmo: 20, gfs: 22 },
        temp850hPa: { ecmwfIfs: -4.2, ecmwfAifs: -4.0, icon: -4.3, ukmo: -4.1, gfs: -4.5 },
        precipitation: { ecmwfIfs: 4.5, ecmwfAifs: 4.2, icon: 4.8, ukmo: 4.1, gfs: 4.0 }
      },
      verification: {
        mode: "wmo-prior",
        station: null,
        stations: [],
        matchedHours: 24,
        winners: { temperature: "ecmwfIfs", pressure: "icon", wind: "ecmwfIfs" },
        rows: []
      },
      attributions: [],
      engineMeta: {
        activeRegime: "MIXED_TRANSITION",
        activeRegimeLabel: "Karışık Geçiş",
        verticalMechanism: "Frontal",
        froudeNumber: 1.1,
        stabilityPct: 86,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "KİLİTLİ",
        radarSummaryCode: "RAIN_ACTIVE",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        radarAvailable: true,
        currentRadarDbz: 42,
        currentRadarRainMmHr: 4.5,
        bursaTier1Online: loc.provinceCode === "TR-16" ? 12 : 0,
        ltbrIsolated: true,
        provinceCode: loc.provinceCode ?? "GLOBAL",
        calibrationTier:
          loc.provinceCode === "TR-16"
            ? "BURSA_FROZEN_V5"
            : loc.provinceCode && loc.provinceCode !== "GLOBAL"
              ? "TIER_A_EMPIRICAL_WMO"
              : "GLOBAL"
      }
    }
  };
}

function renderLiveRadarMapHtml(
  props: Partial<React.ComponentProps<typeof LiveRadarMap>> & {
    selectedLat: number;
    selectedLon: number;
  }
): string {
  return renderToStaticMarkup(
    React.createElement(
      WeatherProvider,
      {
        initialBundle: null,
        initialLocation: DEFAULT_LOCATION
      },
      React.createElement(LiveRadarMap, {
        presetCities: [],
        onPickCoords: () => {},
        onPickCity: () => {},
        ...props
      })
    )
  );
}

describe("ATMOS v5 M4 — Live Radar Map Threshold Warning Symbols UI & RED-05 Isolation", () => {
  it("1. Maps all 7 BursaPhenomenonId values to distinct glyphs, SVG specs, severity palettes, and Turkish labels", () => {
    expect(BURSA_PHENOMENON_IDS).toHaveLength(7);

    const expectedLabels: Record<BursaPhenomenonId, string> = {
      snow: "Kar",
      graupel: "Bulgur Kar / Graupel",
      heavy_large_flake_snow: "Lapa Lapa Kar",
      blizzard: "Tipi",
      extreme_rainfall: "Şiddetli Yağış",
      flash_extreme_rainfall: "Ani Ekstrem Sağanak",
      thunderstorm_lightning: "Oraj & Yıldırım"
    };

    const glyphIds = new Set<string>();
    const shortBadges = new Set<string>();

    for (const id of BURSA_PHENOMENON_IDS) {
      const spec = getBursaPhenomenonVisualSpec(id);
      expect(spec.id).toBe(id);
      expect(spec.labelTr).toBe(expectedLabels[id]);
      expect(BURSA_PHENOMENON_VISUALS[id]).toBe(spec);
      expect(glyphIds.has(spec.glyphId)).toBe(false);
      expect(shortBadges.has(spec.shortBadgeTr)).toBe(false);
      glyphIds.add(spec.glyphId);
      shortBadges.add(spec.shortBadgeTr);

      const geomCount =
        spec.svg.paths.length +
        (spec.svg.circles?.length ?? 0) +
        (spec.svg.lines?.length ?? 0) +
        (spec.svg.polygons?.length ?? 0);
      expect(geomCount).toBeGreaterThan(0);
    }

    expect(BURSA_SEVERITY_PALETTES.severe.rank).toBeGreaterThan(
      BURSA_SEVERITY_PALETTES.warning.rank
    );
    expect(BURSA_SEVERITY_PALETTES.warning.rank).toBeGreaterThan(
      BURSA_SEVERITY_PALETTES.watch.rank
    );
  });

  it("2. Renders all 7 distinct warning symbols cleanly on LiveRadarMap for TR-16 when threshold symbols exist", () => {
    const payload = buildWarningPayload(DISPERSED_SEVEN_PHENOMENON_SYMBOLS);
    const html = renderLiveRadarMapHtml({
      selectedLat: DEFAULT_LOCATION.lat,
      selectedLon: DEFAULT_LOCATION.lon,
      selectedProvinceCode: "TR-16",
      selectedProvinceName: "Bursa",
      bursaWarnings: payload
    });

    expect(html).toContain('data-testid="bursa-radar-warnings-layer"');
    expect(html).toContain('data-testid="bursa-brain-status-pill"');
    expect(html).toContain("Bursa 24s Beyin");
    expect(html).toContain("5 kare");
    expect(html).toContain("%86 güven");
    expect(html).toContain("7 uyarı");

    for (const pid of BURSA_PHENOMENON_IDS) {
      expect(html).toContain(`data-testid="bursa-warning-symbol-${pid}"`);
    }
  });

  it("3. Renders 0 warning symbols when symbols is empty, showRadar is false, or selectedProvinceCode !== TR-16 (TR-34, TR-06, GLOBAL)", () => {
    const payload = buildWarningPayload(DISPERSED_SEVEN_PHENOMENON_SYMBOLS);

    // A) Empty symbols -> 0 markers
    const emptyHtml = renderLiveRadarMapHtml({
      selectedLat: DEFAULT_LOCATION.lat,
      selectedLon: DEFAULT_LOCATION.lon,
      selectedProvinceCode: "TR-16",
      selectedProvinceName: "Bursa",
      bursaWarnings: buildWarningPayload([])
    });
    expect(emptyHtml).not.toContain("bursa-radar-warnings-layer");
    expect(emptyHtml).not.toContain("bursa-warning-symbol-");
    // Learning pill still visible when learningActive === true, with 0 markers
    expect(emptyHtml).toContain("bursa-brain-status-pill");

    // B) showRadar === false (overlayMode="wind") -> 0 markers & 0 Bursa brain pill
    const windOnlyHtml = renderLiveRadarMapHtml({
      selectedLat: DEFAULT_LOCATION.lat,
      selectedLon: DEFAULT_LOCATION.lon,
      selectedProvinceCode: "TR-16",
      selectedProvinceName: "Bursa",
      initialOverlayMode: "wind",
      bursaWarnings: payload
    });
    expect(windOnlyHtml).not.toContain("bursa-radar-warnings-layer");
    expect(windOnlyHtml).not.toContain("bursa-warning-symbol-");
    expect(windOnlyHtml).not.toContain("bursa-brain-status-pill");

    // C) Non-TR-16 provinces (even if mistakenly passed bursaWarnings prop) -> 0 markers & 0 Bursa bleed!
    const nonBursaCases: Array<{
      code: string;
      name: string;
      lat: number;
      lon: number;
    }> = [
      { code: "TR-34", name: "İstanbul", lat: 41.0082, lon: 28.9784 },
      { code: "TR-06", name: "Ankara", lat: 39.9334, lon: 32.8597 },
      { code: "GLOBAL", name: "Tokyo", lat: 35.6762, lon: 139.6503 }
    ];

    for (const c of nonBursaCases) {
      const html = renderLiveRadarMapHtml({
        selectedLat: c.lat,
        selectedLon: c.lon,
        selectedProvinceCode: c.code,
        selectedProvinceName: c.name,
        bursaWarnings: payload
      });
      expect(html).not.toContain("bursa-radar-warnings-layer");
      expect(html).not.toContain("bursa-warning-symbol-");
      expect(html).not.toContain("bursa-brain-status-pill");
      expect(html).not.toMatch(/Bursa|Osmangazi|Karacabey|Mezitler/i);
    }
  });

  it("4. WorldView renders Bursa alerts in right-hand panel only when isBursaActive && symbols > 0, with 0% bleed for TR-34 / TR-06 / GLOBAL", () => {
    const payload = buildWarningPayload(DISPERSED_SEVEN_PHENOMENON_SYMBOLS);

    // TR-16 Bursa -> renders right-hand alert card
    const bursaBundle = buildMinimalBundle(DEFAULT_LOCATION, payload);
    const bursaHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: bursaBundle, initialLocation: DEFAULT_LOCATION },
        React.createElement(WorldView)
      )
    );
    expect(bursaHtml).toContain('data-testid="world-bursa-brain-alerts"');
    expect(bursaHtml).toContain("Bursa 24s Adaptif Beyin Uyarıları");
    expect(bursaHtml).toContain("Mezitler Geçidi (D200)");
    expect(bursaHtml).toContain("+2 konumda daha eşik uyarısı aktif");

    // TR-34 İstanbul poisoned with bursaBrainWarnings -> 0% Bursa bleed
    const istLoc: GeoLocation = {
      id: "tr-34-merkez",
      name: "İstanbul",
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0082,
      lon: 28.9784,
      elevation: 39,
      timezone: "Europe/Istanbul"
    };
    const poisonedIstBundle = buildMinimalBundle(istLoc, payload);
    const istHtml = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: poisonedIstBundle, initialLocation: istLoc },
        React.createElement(WorldView)
      )
    );
    expect(istHtml).not.toContain("world-bursa-brain-alerts");
    expect(istHtml).not.toMatch(/Bursa|Osmangazi|Mezitler|Büyükorhan/i);
  });

  it("5. Screen-space de-cluttering preserves higher-severity/closer symbols in dense Osmangazi/Nilüfer/Yıldırım clusters", () => {
    const zoom = 7;
    const width = 760;
    const height = 540;
    const cwx = lonToWorldX(29.0133, zoom);
    const cwy = latToWorldY(40.2308, zoom);
    const project = (lat: number, lon: number) => ({
      x: width / 2 + (lonToWorldX(lon, zoom) - cwx),
      y: height / 2 + (latToWorldY(lat, zoom) - cwy)
    });

    const denseCluster: BursaRadarWarningSymbol[] = [
      {
        ...DISPERSED_SEVEN_PHENOMENON_SYMBOLS[0],
        id: "cluster-nilufer",
        pointId: "bursa-nilufer",
        districtKey: "nilufer",
        nameTr: "Nilüfer",
        lat: 40.2145,
        lon: 28.943,
        severity: "watch",
        etaMinutes: 20,
        status: "approaching"
      },
      {
        ...DISPERSED_SEVEN_PHENOMENON_SYMBOLS[5],
        id: "cluster-osmangazi-severe",
        pointId: "bursa-osmangazi",
        districtKey: "osmangazi",
        nameTr: "Osmangazi",
        lat: 40.1965,
        lon: 29.0385,
        severity: "severe",
        etaMinutes: 0,
        status: "active"
      },
      {
        ...DISPERSED_SEVEN_PHENOMENON_SYMBOLS[2],
        id: "cluster-yildirim-warning",
        pointId: "bursa-yildirim",
        districtKey: "yildirim",
        nameTr: "Yıldırım",
        lat: 40.184,
        lon: 29.106,
        severity: "warning",
        etaMinutes: 10,
        status: "approaching"
      },
      // Farther dispersed point that must survive de-cluttering
      DISPERSED_SEVEN_PHENOMENON_SYMBOLS[4]
    ];

    const decluttered = declutterBursaWarningSymbols({
      symbols: denseCluster,
      projectToScreen: project,
      viewportWidth: width,
      viewportHeight: height,
      zoom
    });

    expect(decluttered.visible.map((v) => v.symbol.id)).toContain(
      "cluster-osmangazi-severe"
    );
    expect(decluttered.visible.map((v) => v.symbol.id)).toContain(
      "sym-extreme-rain-iznik"
    );
    expect(decluttered.suppressed.length).toBeGreaterThanOrEqual(2);
    expect(worldXToLon(cwx, zoom)).toBeCloseTo(29.0133, 3);
    expect(worldYToLat(cwy, zoom)).toBeCloseTo(40.2308, 3);
  });

  it("6. Merges prop vs /api/radar?province=TR-16 polled warnings by fresher generatedAtIso & preserves LiveRadarMap layout locks", () => {
    const older = buildWarningPayload(
      [DISPERSED_SEVEN_PHENOMENON_SYMBOLS[0]],
      "2026-12-10T15:50:00.000Z"
    );
    const newer = buildWarningPayload(
      [DISPERSED_SEVEN_PHENOMENON_SYMBOLS[5]],
      "2026-12-10T16:02:00.000Z"
    );

    expect(mergeBursaRadarWarnings(older, newer, "TR-16")?.generatedAtIso).toBe(
      "2026-12-10T16:02:00.000Z"
    );
    expect(mergeBursaRadarWarnings(newer, older, "TR-16")?.generatedAtIso).toBe(
      "2026-12-10T16:02:00.000Z"
    );
    expect(mergeBursaRadarWarnings(newer, null, "TR-16")?.generatedAtIso).toBe(
      "2026-12-10T16:02:00.000Z"
    );
    expect(mergeBursaRadarWarnings(null, newer, "TR-16")?.generatedAtIso).toBe(
      "2026-12-10T16:02:00.000Z"
    );
    expect(mergeBursaRadarWarnings(newer, newer, "TR-34")).toBeNull();
    expect(mergeBursaRadarWarnings(newer, newer, "GLOBAL")).toBeNull();

    const liveRadarSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/LiveRadarMap.tsx"),
      "utf-8"
    );
    expect(liveRadarSrc).toContain('"/api/radar?province=TR-16"');
    expect(liveRadarSrc).toContain(
      "inset-x-3 top-3 z-20 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
    );
    expect(liveRadarSrc).toContain("{ passive: false }");
    expect(liveRadarSrc).toContain("180_000");
    expect(liveRadarSrc).toContain("computeRadarTileLayout");
    expect(liveRadarSrc).not.toContain("viewRef.current.zoom <= 6");
  });

  it("7. RED-05 AST isolation & immutability guard: zero node:*/server/brain-weights runtime imports in client files", () => {
    const extractRuntimeSpecifiers = (fileAbs: string): string[] => {
      const code = fs.readFileSync(fileAbs, "utf-8");
      const sf = ts.createSourceFile(fileAbs, code, ts.ScriptTarget.Latest, false);
      const specs: string[] = [];
      const visit = (node: ts.Node) => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const cl = node.importClause;
          const typeOnly = Boolean(
            cl &&
              (cl.isTypeOnly ||
                (!cl.name &&
                  cl.namedBindings &&
                  ts.isNamedImports(cl.namedBindings) &&
                  cl.namedBindings.elements.length > 0 &&
                  cl.namedBindings.elements.every((el) => el.isTypeOnly)))
          );
          if (!typeOnly) specs.push(node.moduleSpecifier.text);
        } else if (
          ts.isExportDeclaration(node) &&
          !node.isTypeOnly &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specs.push(node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node)) {
          if (
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length > 0 &&
            ts.isStringLiteralLike(node.arguments[0])
          ) {
            specs.push(node.arguments[0].text);
          } else if (
            ts.isIdentifier(node.expression) &&
            node.expression.text === "require" &&
            node.arguments.length > 0 &&
            ts.isStringLiteralLike(node.arguments[0])
          ) {
            specs.push(node.arguments[0].text);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      return specs;
    };

    // 1. lib/bursa-radar-warning-ui.ts MUST have 0 runtime imports
    const uiHelperPath = path.join(REPO_ROOT, "lib/bursa-radar-warning-ui.ts");
    expect(extractRuntimeSpecifiers(uiHelperPath)).toEqual([]);

    // 2. components/** MUST NOT runtime-import weights, brain engine, adaptive engine, or adaptive store
    const forbiddenTokens = [
      "bursa-brain-weights",
      "bursa-brain-engine",
      "bursa-radar-adaptive",
      "bursa-radar-adaptive-store",
      "node:"
    ];
    const componentDir = path.join(REPO_ROOT, "components");
    for (const entry of fs.readdirSync(componentDir)) {
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      const runtimeSpecs = extractRuntimeSpecifiers(path.join(componentDir, entry));
      for (const spec of runtimeSpecs) {
        for (const bad of forbiddenTokens) {
          expect(spec).not.toContain(bad);
        }
      }
    }

    const immutability = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(immutability.ok).toBe(true);
    expect(immutability.checkedCount).toBe(11);
  });
});
