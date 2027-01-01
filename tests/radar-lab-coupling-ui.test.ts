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
  usePathname: () => "/lab"
}));

import CapeLabView, {
  parseLabDeepLinkSearch,
  resolveLabHourIndex,
  type CapeLabViewProps
} from "../components/CapeLabView";
import LiveRadarMap, {
  latToWorldY,
  lonToWorldX
} from "../components/LiveRadarMap";
import WorldView from "../components/WorldView";
import { WeatherProvider } from "../context/WeatherContext";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  buildModellerDeepLinkHref,
  computeIncomingMassesForLocation,
  declutterInitiationHotspots,
  interpolateMassAlongWaypoints,
  mergeRadarSystemIntel
} from "../lib/radar-intel-ui";
import { DEFAULT_LOCATION } from "../lib/weather-client";
import type {
  CoupledAtmosphericLayerSnapshot,
  GeoLocation,
  HourlyPoint,
  LifecycleWaypoint,
  LightningProximityRadar,
  MassInitiationHotspot,
  RadarSystemIntelligencePayload,
  SoundingLevel,
  WeatherBundle
} from "../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "..");
const CODE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs"] as const;

const BURSA_LEAK_RE =
  /Bursa|Osmangazi|Mudanya|Uludağ|Uludag|Nilüfer|Nilufer|Yıldırım|Yildirim|İnegöl|Inegol|Gemlik|Karacabey|Mezitler|WMO\s*17116|\b17116\b|\bLTBR\b/i;

function makeSoundings11p(hours = 6): SoundingLevel[][] {
  const altMap: Record<number, number> = {
    1000: 110,
    950: 540,
    925: 760,
    900: 990,
    850: 1460,
    800: 1950,
    700: 3020,
    600: 4220,
    500: 5600,
    400: 7220,
    300: 9200
  };
  return Array.from({ length: hours }, (_, h) =>
    CANONICAL_PRESSURE_LEVELS_11P.map((p) => {
      const tBase = 20 - ((1000 - p) / 700) * 58 + (h === 2 ? -1.5 : 0);
      const tdBase = tBase - (p >= 700 ? 3.5 : 8.5);
      return {
        pressure: p,
        altitudeM: altMap[p] ?? 1500,
        temperature: Number(tBase.toFixed(1)),
        dewPoint: Number(tdBase.toFixed(1)),
        humidity: p >= 700 ? 80 : 54,
        windSpeedKt: Math.round(12 + ((1000 - p) / 700) * 34),
        windDirection: Math.round(220 + ((1000 - p) / 700) * 35)
      };
    })
  );
}

function makeHourlyPoints(hours = 6, startLocalIso = "2026-12-10T15:00"): HourlyPoint[] {
  const baseMs = Date.parse(`${startLocalIso}:00Z`);
  return Array.from({ length: hours }, (_, h) => {
    const iso = new Date(baseMs + h * 3_600_000).toISOString().slice(0, 16);
    return {
      time: iso,
      hourLabel: iso.slice(11, 16),
      dayLabel: "Bugün",
      temperature: 18 - h * 0.4,
      apparentTemperature: 17.5 - h * 0.4,
      wetBulbC: 14.5 - h * 0.3,
      humidity: 78,
      dewPoint: 14.0 - h * 0.3,
      pressure: 1011,
      windSpeed: 22,
      windGusts: 36,
      windDirection: 240,
      cloudCover: 72,
      visibilityKm: 11,
      uvIndex: 1,
      precipitation: h === 2 ? 4.2 : 0.4,
      precipProbability: h === 2 ? 85 : 35,
      precipConsensus: {
        agreeingModels: 6,
        totalModels: 8,
        minMm: 0.2,
        medianMm: h === 2 ? 4.2 : 0.4,
        maxMm: h === 2 ? 7.0 : 1.0
      },
      precipType: "rain",
      precipPhase: "rain",
      rainAccum: Number(((h + 1) * 0.6).toFixed(1)),
      snowAccum: 0,
      weatherCode: h === 2 ? 63 : 61,
      condition: h === 2 ? "Orta Şiddette Yağmur" : "Hafif Yağmur",
      isStorm: h === 2,
      solarElevationDeg: 20,
      daylight: 0.6,
      cape: h === 2 ? 1150 : 420,
      cin: -12,
      liftedIndex: h === 2 ? -3.8 : -1.2,
      freezingLevelM: 2800,
      temp850hPa: 9.2,
      verticalVelocity700Ms: h === 2 ? 0.38 : 0.12
    };
  });
}

function makeClearRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-12-10T15:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık",
    safetyDetailTr: "Deşarj yok",
    nearestCellKm: null,
    nearestBearingTr: null,
    approachingEtaMin: null,
    currentFlashesPerMin: 0,
    currentLpiJkg: 0,
    currentCgFractionPct: 26,
    isThundersnowNow: false,
    rings: [
      { ringKm: 15, labelTr: "0-15 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
      { ringKm: 40, labelTr: "15-40 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
      { ringKm: 100, labelTr: "40-100 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" }
    ],
    cells: []
  };
}

function makeSampleCoupledLayers(hourly: HourlyPoint[]): CoupledAtmosphericLayerSnapshot[] {
  return hourly.slice(0, 4).map((hr, idx) => ({
    hourIdx: idx,
    timeIso: hr.time,
    hourLabel: hr.hourLabel,
    surfacePressureHpa: 1011,
    temp2mC: hr.temperature,
    wetBulbC: hr.wetBulbC ?? 14,
    dewPointC: hr.dewPoint,
    rhPct: hr.humidity,
    windSpeedKmh: hr.windSpeed,
    windDirectionDeg: hr.windDirection,
    precipMmHr: hr.precipitation,
    capeJkg: hr.cape ?? 400,
    muCapeJkg: hr.cape ?? 400,
    sbCapeJkg: hr.cape ?? 400,
    mlCapeJkg: Math.round((hr.cape ?? 400) * 0.8),
    cinJkg: hr.cin ?? -12,
    dcapeJkg: 480,
    srh01M2s2: 110,
    srh03M2s2: 190,
    scp: 1.4,
    stp: 0.5,
    liftedIndex: hr.liftedIndex ?? -2,
    showalterIndex: -1.5,
    kIndex: 31,
    totalTotals: 50,
    sweatIndex: 280,
    thickness5001000Dam: 556,
    bulkShear06Kt: 34,
    lapseRate700500CPerKm: 6.8,
    freezingLevelM: hr.freezingLevelM,
    snowLineM: null,
    verticalVelocity700Ms: hr.verticalVelocity700Ms ?? 0.25,
    lclHeightM: 520,
    lfcPressureHpa: 880,
    elPressureHpa: 320,
    levels: [
      { pressureHpa: 1000, altitudeM: 110, tempC: 18, dewPointC: 15, rhPct: 82, windSpeedKt: 14, windDirectionDeg: 225 },
      { pressureHpa: 850, altitudeM: 1460, tempC: 9, dewPointC: 5, rhPct: 78, windSpeedKt: 24, windDirectionDeg: 240 },
      { pressureHpa: 700, altitudeM: 3020, tempC: -2, dewPointC: -5, rhPct: 78, windSpeedKt: 32, windDirectionDeg: 250 },
      { pressureHpa: 500, altitudeM: 5600, tempC: -18, dewPointC: -24, rhPct: 60, windSpeedKt: 44, windDirectionDeg: 260 },
      { pressureHpa: 300, altitudeM: 9200, tempC: -44, dewPointC: -53, rhPct: 40, windSpeedKt: 58, windDirectionDeg: 265 }
    ]
  }));
}

function makeSampleIntel(
  loc: GeoLocation,
  generatedAtIso: string,
  withLevels = true
): RadarSystemIntelligencePayload {
  const hourly = makeHourlyPoints(4);
  const layers = makeSampleCoupledLayers(hourly).map((l) =>
    withLevels ? l : { ...l, levels: [] }
  );
  const waypoints: LifecycleWaypoint[] = [
    {
      offsetMin: 0,
      validAtIso: "2026-12-10T15:00",
      lat: loc.lat,
      lon: loc.lon,
      projectedDbz: 42,
      projectedRateMmHr: 12.5,
      projectedPhase: "rain",
      corridorRadiusKm: 8,
      stage: "INTENSIFYING",
      coupledHourIdx: 0,
      coupledHourIso: hourly[0].time
    },
    {
      offsetMin: 60,
      validAtIso: "2026-12-10T16:00",
      lat: loc.lat + 0.14,
      lon: loc.lon + 0.22,
      projectedDbz: 48,
      projectedRateMmHr: 24.0,
      projectedPhase: "rain",
      corridorRadiusKm: 13,
      stage: "MATURE",
      coupledHourIdx: 1,
      coupledHourIso: hourly[1].time
    },
    {
      offsetMin: 120,
      validAtIso: "2026-12-10T17:00",
      lat: loc.lat + 0.28,
      lon: loc.lon + 0.44,
      projectedDbz: 10,
      projectedRateMmHr: 0,
      projectedPhase: "none",
      corridorRadiusKm: 18,
      stage: "DISSIPATED",
      coupledHourIdx: 2,
      coupledHourIso: hourly[2].time
    }
  ];

  const hotspots: MassInitiationHotspot[] = [
    {
      id: "hotspot-alpha",
      nameTr: loc.provinceCode === "TR-16" ? "Mudanya Kuzey Açıkları" : "Merkez Yakınsama Odağı",
      lat: loc.lat + 0.45,
      lon: loc.lon - 0.55,
      elevationM: loc.elevation ?? 40,
      provinceCode: loc.provinceCode ?? "GLOBAL",
      initiationConfidencePct: 82,
      expectedOnsetMin: 30,
      peakDbzExpected: 45,
      expectedPhase: "rain",
      dominantPhenomenon: loc.provinceCode === "TR-16" ? "thunderstorm_lightning" : null,
      regime: "CONVECTIVE_CELLULAR",
      triggerMechanismTr: "CAPE 1150 J/kg · 700hPa ω +0.38 m/s",
      dissipationMinutes: 150,
      dissipationReasonCode: "DRY_ENTRAINMENT",
      dissipationReasonTr: "Orta katman kuru hava sürüklenmesi",
      coupledHourIdx: 2,
      coupledHourIso: hourly[2].time,
      waypoints,
      brainVotes: [
        { brain: "neural_phenomenon", labelTr: "Fiziksel Hadise Beyni", scorePct: 80, polarity: "amplifying", summaryTr: "CAPE 1150 J/kg" },
        { brain: "thermo_moisture_trigger", labelTr: "Termodinamik & Nem Tetikleme", scorePct: 78, polarity: "amplifying", summaryTr: "BL %82" },
        { brain: "kinematic_shear_steering", labelTr: "Shear & Yönlendirme Kinematiği", scorePct: 75, polarity: "amplifying", summaryTr: "34 kt shear" },
        { brain: "orographic_mesoscale", labelTr: "Topoğrafya & Mezo-Ölçek", scorePct: 58, polarity: "neutral", summaryTr: "Nötr eğim" },
        { brain: "lifecycle_decay", labelTr: "Yaşam Döngüsü & Bozulma", scorePct: 45, polarity: "suppressing", summaryTr: "Orta katman sürüklenmesi" }
      ],
      coupledLayers: layers
    }
  ];

  return {
    generatedAtIso,
    provinceCode: loc.provinceCode ?? "GLOBAL",
    targetLat: loc.lat,
    targetLon: loc.lon,
    radarBacked: true,
    systemRegime: "CONVECTIVE_CELLULAR",
    systemRegimeLabelTr: "Hücresel Konvektif Sistem",
    systemConfidencePct: 86,
    steeringSpeedKmh: 36,
    steeringFromDeg: 240,
    steeringToDeg: 60,
    decompositionSummaryTr: "Hücresel Konvektif Sistem: 1 aktif kütle ve 1 olası oluşum odağı ayrıştırıldı.",
    extractedMasses: [
      {
        id: "mass-1",
        labelTr: "Konvektif Çekirdek #1 (48 dBZ)",
        regime: "CONVECTIVE_CELLULAR",
        centroidLat: loc.lat,
        centroidLon: loc.lon,
        areaKm2: 320,
        majorAxisKm: 24,
        minorAxisKm: 17,
        aspectRatio: 1.4,
        orientationDeg: 55,
        meanDbz: 38,
        peakDbz: 48,
        echotopProxyKm: 11.2,
        growthDbzPerMin: 0.08,
        steeringSpeedKmh: 36,
        steeringToDeg: 60,
        stage: "INTENSIFYING",
        peakProjectedDbz: 48,
        peakAtMin: 60,
        dissipationMinutes: 120,
        dissipationReasonCode: "DRY_ENTRAINMENT",
        dissipationReasonTr: "Orta katman kuru hava sürüklenmesi",
        waypoints,
        brainVotes: hotspots[0].brainVotes,
        coupledLayers: layers
      }
    ],
    initiationHotspots: hotspots
  };
}

function makeLabTestBundle(loc: GeoLocation): WeatherBundle {
  const hourly = makeHourlyPoints(6);
  const hourlySoundings = makeSoundings11p(6);
  const intel = makeSampleIntel(loc, "2026-12-10T12:00:00.000Z", true);
  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-12-10T12:00:00.000Z",
    timezone: loc.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: "2026-12-10T12:00:00.000Z",
      cachedAtMs: Date.UTC(2026, 11, 10, 12, 0, 0),
      ageSeconds: 10
    },
    current: {
      time: hourly[0].time,
      temperature: hourly[0].temperature,
      apparentTemperature: hourly[0].apparentTemperature,
      wetBulbC: hourly[0].wetBulbC,
      humidity: hourly[0].humidity,
      dewPoint: hourly[0].dewPoint,
      pressure: hourly[0].pressure,
      pressureDelta3h: -1.6,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Düşüş",
      windSpeed: hourly[0].windSpeed,
      windGusts: hourly[0].windGusts,
      windDirection: hourly[0].windDirection,
      beaufort: { scale: 4, label: "Orta" },
      cloudCover: 72,
      visibilityKm: 11,
      uvIndex: 1,
      uvLabel: "Düşük",
      precipitation: hourly[0].precipitation,
      precipProbability: 35,
      precipConsensus: hourly[0].precipConsensus,
      precipType: "rain",
      precipPhase: "rain",
      weatherCode: 61,
      condition: "Hafif Yağmur",
      isStorm: false,
      isDay: true,
      solarElevationDeg: 20,
      daylight: 0.6,
      sunrise: "08:05",
      sunset: "17:38",
      temp850hPa: 9.2
    },
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "7 µg/m³",
      pm25: 7,
      pm10: 13,
      ozone: 40,
      no2: 11,
      so2: 3,
      dust: 2
    },
    hourly,
    daily: [
      {
        date: "2026-12-10",
        dayName: "Bugün",
        tempMax: 19,
        tempMin: 12,
        weatherCode: 63,
        condition: "Yağmurlu",
        precipSum: 8,
        precipProbabilityMax: 85,
        windSpeedMax: 28,
        uvIndexMax: 2,
        sunrise: "2026-12-10T08:05",
        sunset: "2026-12-10T17:38"
      }
    ],
    sounding: hourlySoundings[0],
    hourlySoundings,
    nativeConvective: { cape: 420, cin: -12, liftedIndex: -1.2, freezingLevelM: 2800 },
    snowAndLightning: {
      referenceElevationM: loc.elevation ?? 40,
      soilTempNowC: 12,
      roadTempNowC: 11,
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
    radarSystemIntel: intel,
    hybrid: {
      activeModels: ["ecmwfIfs", "icon"],
      confidencePct: 88,
      tempSpreadC: 0.9,
      pressureSpreadHpa: 1.0,
      currentBreakdown: {
        temperature: { ecmwfIfs: 18, ecmwfAifs: 18, icon: 18, ukmo: 18, gfs: 18 },
        pressure: { ecmwfIfs: 1011, ecmwfAifs: 1011, icon: 1011, ukmo: 1011, gfs: 1011 },
        windSpeed: { ecmwfIfs: 22, ecmwfAifs: 22, icon: 22, ukmo: 22, gfs: 22 },
        temp850hPa: { ecmwfIfs: 9.2, ecmwfAifs: 9.1, icon: 9.3, ukmo: 9.0, gfs: 9.4 },
        precipitation: { ecmwfIfs: 0.4, ecmwfAifs: 0.4, icon: 0.4, ukmo: 0.4, gfs: 0.4 }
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
        activeRegime: "CONVECTIVE_CELLULAR",
        activeRegimeLabel: "Hücresel Konvektif",
        verticalMechanism: "Konvektif",
        froudeNumber: 1.0,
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
        currentRadarRainMmHr: 4.2,
        bursaTier1Online: loc.provinceCode === "TR-16" ? 12 : 0,
        ltbrIsolated: true,
        provinceCode: loc.provinceCode ?? "GLOBAL",
        calibrationTier:
          loc.provinceCode === "TR-16" ? "BURSA_FROZEN_V5" : "TIER_A_EMPIRICAL_WMO"
      }
    }
  };
}

describe("SPEC §8 — Radar-to-Modeller (/lab) Coupling UI, RED-05 AST & 11-File Immutability", () => {
  describe("1. lib/radar-intel-ui.ts Pure UI Helpers", () => {
    it("1a. interpolateMassAlongWaypoints interpolates position, dBZ, radius, stage, and antimeridian lon wrap smoothly", () => {
      const waypoints: LifecycleWaypoint[] = [
        {
          offsetMin: 30,
          validAtIso: "2026-12-10T15:30",
          lat: 40.0,
          lon: 179.9,
          projectedDbz: 30,
          projectedRateMmHr: 2.7,
          projectedPhase: "rain",
          corridorRadiusKm: 6,
          stage: "INITIATION",
          coupledHourIdx: 0,
          coupledHourIso: "2026-12-10T15:00"
        },
        {
          offsetMin: 90,
          validAtIso: "2026-12-10T16:30",
          lat: 40.6,
          lon: -179.9,
          projectedDbz: 50,
          projectedRateMmHr: 48.6,
          projectedPhase: "rain",
          corridorRadiusKm: 14,
          stage: "MATURE",
          coupledHourIdx: 1,
          coupledHourIso: "2026-12-10T16:00"
        }
      ];

      expect(interpolateMassAlongWaypoints([], 30)).toBeNull();

      // Pre-onset (t = 15 < first.offsetMin = 30)
      const pre = interpolateMassAlongWaypoints(waypoints, 15)!;
      expect(pre.active).toBe(false);
      expect(pre.stage).toBe("INITIATION");
      expect(pre.progressFrac).toBe(0);

      // Midpoint (t = 60 -> frac = 0.5) crosses antimeridian cleanly (+179.9 -> -179.9 => 180.0 / -180.0)
      const mid = interpolateMassAlongWaypoints(waypoints, 60)!;
      expect(mid.active).toBe(true);
      expect(mid.lat).toBeCloseTo(40.3, 3);
      expect(Math.abs(mid.lon)).toBeCloseTo(180, 2);
      expect(mid.dbz).toBeCloseTo(40, 1);
      expect(mid.radiusKm).toBeCloseTo(10, 1);
      expect(mid.progressFrac).toBeCloseTo(0.5, 3);
      expect(mid.coupledHourIdx).toBe(1);

      // Post-end clamp
      const post = interpolateMassAlongWaypoints(waypoints, 150)!;
      expect(post.progressFrac).toBe(1);
      expect(post.dbz).toBe(50);
    });

    it("1b. mergeRadarSystemIntel selects fresher payload and preserves/rehydrates full coupledLayers when fresher poll lacks levels", () => {
      const istLoc: GeoLocation = {
        id: "tr-34-merkez",
        name: "İstanbul",
        provinceCode: "TR-34",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0082,
        lon: 28.9784,
        elevation: 39,
        timezone: "Europe/Istanbul"
      };

      const bundleOlderWithLayers = makeSampleIntel(
        istLoc,
        "2026-12-10T12:00:00.000Z",
        true
      );
      const polledFresherWithoutLayers = makeSampleIntel(
        istLoc,
        "2026-12-10T12:05:00.000Z",
        false
      );

      const merged = mergeRadarSystemIntel(
        bundleOlderWithLayers,
        polledFresherWithoutLayers,
        null,
        null,
        "TR-34"
      )!;
      expect(merged.generatedAtIso).toBe("2026-12-10T12:05:00.000Z");
      expect(merged.extractedMasses[0].coupledLayers[0].levels.length).toBe(5);
      expect(merged.initiationHotspots[0].coupledLayers[0].levels.length).toBe(5);

      // Rehydrate strictly from fallbackHourlySoundings when bundleIntel is null
      const hourly = makeHourlyPoints(4);
      const soundings = makeSoundings11p(4);
      const fromSoundings = mergeRadarSystemIntel(
        null,
        polledFresherWithoutLayers,
        soundings,
        hourly,
        "TR-34"
      )!;
      expect(fromSoundings.extractedMasses[0].coupledLayers[0].levels.length).toBe(11);

      // Block TR-16 cross-province contamination when expectedProvinceCode is TR-34
      const bursaIntel = makeSampleIntel(DEFAULT_LOCATION, "2026-12-10T12:06:00.000Z", true);
      const blocked = mergeRadarSystemIntel(null, bursaIntel, null, null, "TR-34");
      expect(blocked).toBeNull();
    });

    it("1c. declutterInitiationHotspots removes collisions with occupied warning symbols and nearby lower-confidence hotspots", () => {
      const zoom = 7;
      const width = 760;
      const height = 540;
      const cwx = lonToWorldX(29.0133, zoom);
      const cwy = latToWorldY(40.2308, zoom);
      const project = (lat: number, lon: number) => ({
        x: width / 2 + (lonToWorldX(lon, zoom) - cwx),
        y: height / 2 + (latToWorldY(lat, zoom) - cwy)
      });

      const baseIntel = makeSampleIntel(DEFAULT_LOCATION, "2026-12-10T12:00:00.000Z", true);
      const baseHs = baseIntel.initiationHotspots[0];

      const hsHigh: MassInitiationHotspot = {
        ...baseHs,
        id: "hs-high",
        lat: 40.23,
        lon: 29.01,
        initiationConfidencePct: 88
      };
      const hsNearOverlap: MassInitiationHotspot = {
        ...baseHs,
        id: "hs-overlap",
        lat: 40.232,
        lon: 29.015,
        initiationConfidencePct: 62
      };
      const hsOccupiedCollision: MassInitiationHotspot = {
        ...baseHs,
        id: "hs-collides-warning",
        lat: 40.55,
        lon: 28.45,
        initiationConfidencePct: 95
      };
      const hsFarClean: MassInitiationHotspot = {
        ...baseHs,
        id: "hs-far",
        lat: 40.42,
        lon: 29.55,
        initiationConfidencePct: 74
      };

      const occPt = project(40.55, 28.45);
      const res = declutterInitiationHotspots({
        hotspots: [hsNearOverlap, hsHigh, hsOccupiedCollision, hsFarClean],
        projectToScreen: project,
        viewportWidth: width,
        viewportHeight: height,
        zoom,
        occupiedPoints: [occPt]
      });

      const visibleIds = res.visible.map((v) => v.hotspot.id);
      const suppressedIds = res.suppressed.map((s) => s.hotspot.id);
      expect(visibleIds).toContain("hs-high");
      expect(visibleIds).toContain("hs-far");
      expect(suppressedIds).toContain("hs-overlap");
      expect(suppressedIds).toContain("hs-collides-warning");
    });

    it("1d. buildModellerDeepLinkHref preserves canonical location params + labHour + labSource=radar + labMass + optional labLayer without leaking pc", () => {
      const loc: GeoLocation = {
        id: "tr-34-kadikoy",
        name: "İstanbul",
        district: "Kadıköy",
        provinceCode: "TR-34",
        country: "Türkiye",
        countryCode: "TR",
        lat: 40.9901,
        lon: 29.0292,
        elevation: 28,
        timezone: "Europe/Istanbul"
      };

      const href = buildModellerDeepLinkHref(
        loc,
        "2026-12-10T17:00",
        "hotspot-alpha",
        700
      );
      expect(href.startsWith("/lab?")).toBe(true);
      const sp = new URLSearchParams(href.slice("/lab?".length));
      expect(sp.get("city")).toBe("İstanbul");
      expect(sp.get("district")).toBe("Kadıköy");
      expect(sp.get("lat")).toBe("40.9901");
      expect(sp.get("lon")).toBe("29.0292");
      expect(sp.get("elev")).toBe("28");
      expect(sp.get("tz")).toBe("Europe/Istanbul");
      expect(sp.get("labHour")).toBe("2026-12-10T17:00");
      expect(sp.get("labSource")).toBe("radar");
      expect(sp.get("labMass")).toBe("hotspot-alpha");
      expect(sp.get("labLayer")).toBe("700");
      expect(sp.has("pc")).toBe(false);
      expect(sp.has("provinceCode")).toBe(false);
    });
  });

  describe("2. Modeller (/lab) & Radar SSR Coupling", () => {
    it("2a. CapeLabView SSR with initialLabHour, initialLabSource='radar', initialLabMass, initialLabLayer=700 renders coupling banner, clean Radara Dön link, auto-expanded table, and highlighted 700 hPa row", () => {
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
      const bundle = makeLabTestBundle(istLoc);
      const targetHourIso = bundle.hourly[2].time; // "2026-12-10T17:00"

      const parsed = parseLabDeepLinkSearch(
        `?city=%C4%B0stanbul&labHour=${encodeURIComponent(targetHourIso)}&labSource=radar&labMass=hotspot-alpha&labLayer=700`
      );
      expect(parsed).toEqual({
        labHour: targetHourIso,
        labSource: "radar",
        labMass: "hotspot-alpha",
        labLayer: 700
      });
      expect(resolveLabHourIndex(bundle.hourly, targetHourIso)).toBe(2);

      const html = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: bundle, initialLocation: istLoc },
          React.createElement<CapeLabViewProps>(CapeLabView, {
            initialLabHour: targetHourIso,
            initialLabSource: "radar",
            initialLabMass: "hotspot-alpha",
            initialLabLayer: 700
          })
        )
      );

      // 1. Coupling banner present with location, hour, mass, and layer
      expect(html).toContain('data-testid="lab-radar-coupling-banner"');
      expect(html).toContain("Radar Kütle Bağlantısı");
      expect(html).toContain("İstanbul");
      expect(html).toContain("17:00");
      expect(html).toContain("hotspot-alpha");
      expect(html).toContain("700 hPa");

      // 2. Back-to-radar link (/world?...) has ZERO lab* params and ZERO pc leak
      const linkMatch = /href="(\/world\?[^"]+)"/.exec(html);
      expect(linkMatch).not.toBeNull();
      const backHref = linkMatch![1].replace(/&amp;/g, "&");
      const backParams = new URLSearchParams(backHref.slice("/world?".length));
      expect(backParams.has("labHour")).toBe(false);
      expect(backParams.has("labSource")).toBe(false);
      expect(backParams.has("labMass")).toBe(false);
      expect(backParams.has("labLayer")).toBe(false);
      expect(backParams.has("pc")).toBe(false);
      expect(html).toContain("Radara Dön (/world)");

      // 3. Coupled hour +2s pre-selected (CAPE 1150 J/kg from hourly[2] / hourlySoundings[2])
      expect(html).toContain("+2s · Bugün 17:00");

      // 4. Vertical layer table auto-expanded & 700 hPa row highlighted
      expect(html).toContain("Gizle");
      expect(html).toContain('data-lab-layer-highlighted="true"');
      expect(html).toContain("Radar Odağı");
    });

    it("2b. LiveRadarMap & WorldView SSR render multi-brain trajectory layer, HUD pill, and Instant Layer Inspector with zero Bursa bleed on TR-34", () => {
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
      const istBundle = makeLabTestBundle(istLoc);
      const istIntel = istBundle.radarSystemIntel!;

      const radarHtml = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: istBundle, initialLocation: istLoc },
          React.createElement(LiveRadarMap, {
            selectedLat: istLoc.lat,
            selectedLon: istLoc.lon,
            selectedProvinceCode: "TR-34",
            selectedProvinceName: "İstanbul",
            presetCities: [],
            onPickCoords: () => {},
            onPickCity: () => {},
            systemIntel: istIntel,
            selectedIntelEntityId: "mass-1"
          })
        )
      );

      expect(radarHtml).toContain('data-testid="radar-system-intel-pill"');
      expect(radarHtml).toContain("Kütle Beyni");
      expect(radarHtml).toContain('data-testid="radar-multi-brain-layer"');
      expect(radarHtml).toContain('data-testid="radar-mass-marker-mass-1"');
      expect(radarHtml).toContain('data-testid="radar-hotspot-marker-hotspot-alpha"');
      expect(radarHtml).not.toMatch(BURSA_LEAK_RE);

      const worldHtml = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: istBundle, initialLocation: istLoc },
          React.createElement(WorldView)
        )
      );

      expect(worldHtml).toContain('data-testid="world-intel-selector-and-inspector"');
      expect(worldHtml).toContain('data-testid="world-intel-layer-inspector"');
      expect(worldHtml).toContain('data-testid="world-coupled-layer-profile"');
      expect(worldHtml).toContain('data-testid="open-in-modeller-cta"');
      expect(worldHtml).toContain("Modeller Sekmesinde Aç (/lab)");
      expect(worldHtml).not.toMatch(BURSA_LEAK_RE);
    });

    it("2c. Elongated RadarExtractedMass (aspectRatio >= 2.2, majorAxisKm=40, minorAxisKm=12) renders <ellipse> with vertical major axis (ry > rx) and exact rotate(0.0/45.0) transforms", () => {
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
      const baseBundle = makeLabTestBundle(istLoc);
      const baseIntel = baseBundle.radarSystemIntel!;
      const baseMass = baseIntel.extractedMasses[0];

      const renderElongatedForOrientation = (orientationDeg: number): string => {
        const intel: RadarSystemIntelligencePayload = {
          ...baseIntel,
          extractedMasses: [
            {
              ...baseMass,
              aspectRatio: 3.33,
              majorAxisKm: 40,
              minorAxisKm: 12,
              orientationDeg
            }
          ],
          initiationHotspots: []
        };
        return renderToStaticMarkup(
          React.createElement(
            WeatherProvider,
            { initialBundle: { ...baseBundle, radarSystemIntel: intel }, initialLocation: istLoc },
            React.createElement(LiveRadarMap, {
              selectedLat: istLoc.lat,
              selectedLon: istLoc.lon,
              selectedProvinceCode: "TR-34",
              selectedProvinceName: "İstanbul",
              presetCities: [],
              onPickCoords: () => {},
              onPickCity: () => {},
              systemIntel: intel
            })
          )
        );
      };

      const html0 = renderElongatedForOrientation(0);
      const match0 = /<ellipse[^>]*\brx="([^"]+)"[^>]*\bry="([^"]+)"[^>]*\btransform="([^"]+)"/.exec(
        html0
      );
      expect(match0).not.toBeNull();
      expect(Number(match0![2])).toBeGreaterThan(Number(match0![1]));
      expect(match0![3].startsWith("rotate(0.0 ")).toBe(true);

      const html45 = renderElongatedForOrientation(45);
      const match45 = /<ellipse[^>]*\brx="([^"]+)"[^>]*\bry="([^"]+)"[^>]*\btransform="([^"]+)"/.exec(
        html45
      );
      expect(match45).not.toBeNull();
      expect(Number(match45![2])).toBeGreaterThan(Number(match45![1]));
      expect(match45![3].startsWith("rotate(45.0 ")).toBe(true);
    });
  });

  describe("3. RED-05 Transitive Client Bundle Isolation & 11-File Immutability", () => {
    function extractRuntimeSpecifiers(fileAbs: string): string[] {
      const code = fs.readFileSync(fileAbs, "utf-8");
      const sf = ts.createSourceFile(fileAbs, code, ts.ScriptTarget.Latest, false);
      const specs: string[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const clause = node.importClause;
          const isTypeOnly = Boolean(
            clause &&
              (clause.isTypeOnly ||
                (!clause.name &&
                  clause.namedBindings &&
                  ts.isNamedImports(clause.namedBindings) &&
                  clause.namedBindings.elements.length > 0 &&
                  clause.namedBindings.elements.every((el) => el.isTypeOnly)))
          );
          if (!isTypeOnly) {
            specs.push(node.moduleSpecifier.text);
          }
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
    }

    function resolveLocalImport(fromFile: string, specifier: string): string | null {
      let base: string | null = null;
      if (specifier.startsWith("@/")) {
        base = path.join(REPO_ROOT, specifier.slice(2));
      } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
        base = path.resolve(path.dirname(fromFile), specifier);
      }
      if (!base) return null;
      if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
      for (const ext of CODE_EXTS) {
        if (fs.existsSync(`${base}${ext}`) && fs.statSync(`${base}${ext}`).isFile()) {
          return `${base}${ext}`;
        }
      }
      for (const ext of CODE_EXTS) {
        const idx = path.join(base, `index${ext}`);
        if (fs.existsSync(idx) && fs.statSync(idx).isFile()) return idx;
      }
      return base;
    }

    it("3a. Transitive AST scan finds ZERO server/node/brain-engine runtime imports in radar-intel-ui, LiveRadarMap, WorldView, CapeLabView, and context/**", () => {
      const transitiveForbiddenTokens = [
        "node:",
        "bursa-brain-engine",
        "bursa-brain-weights",
        "bursa-radar-adaptive",
        "bursa-radar-adaptive-store",
        "bursa-radar-2d",
        "radar-multi-brain",
        "radar-system-analyzer",
        "snapshot-store",
        "open-meteo-client",
        "synoptic-cube",
        "lib/weather",
        "lib/geocode-server",
        "lib/provinces/specs/",
        "lib/provinces/emos-weights",
        "lib/provinces/catalog-1102",
        "lib/provinces/mgm-national-live",
        "lib/provinces/registry"
      ];
      const directOnlyForbiddenTokens = ["cloud-kv", "state-ledger"];

      const entryFiles = [
        path.join(REPO_ROOT, "lib/radar-intel-ui.ts"),
        path.join(REPO_ROOT, "components/LiveRadarMap.tsx"),
        path.join(REPO_ROOT, "components/WorldView.tsx"),
        path.join(REPO_ROOT, "components/CapeLabView.tsx"),
        ...fs
          .readdirSync(path.join(REPO_ROOT, "context"))
          .filter((f) => /\.(ts|tsx)$/.test(f))
          .map((f) => path.join(REPO_ROOT, "context", f))
      ];

      const visited = new Set<string>();
      const queue = [...entryFiles];

      while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current) || !fs.existsSync(current)) continue;
        visited.add(current);

        const runtimeSpecs = extractRuntimeSpecifiers(current);
        const relFrom = path.relative(REPO_ROOT, current).replace(/\\/g, "/");

        for (const spec of runtimeSpecs) {
          const resolved = resolveLocalImport(current, spec);
          const relTarget = resolved
            ? path.relative(REPO_ROOT, resolved).replace(/\\/g, "/")
            : spec;

          for (const bad of transitiveForbiddenTokens) {
            const matched =
              bad === "lib/weather"
                ? relTarget === "lib/weather.ts" ||
                  spec === "@/lib/weather" ||
                  /(?:^|\/)lib\/weather(?:\.ts)?$/.test(spec)
                : spec.includes(bad) || relTarget.includes(bad);
            expect(
              matched,
              `RED-05 violation: ${relFrom} runtime-imports "${spec}" (${relTarget})`
            ).toBe(false);
          }

          if (entryFiles.includes(current)) {
            for (const bad of directOnlyForbiddenTokens) {
              expect(
                spec.includes(bad) || relTarget.includes(bad),
                `RED-05 direct violation: ${relFrom} runtime-imports "${spec}" (${relTarget})`
              ).toBe(false);
            }
          }

          if (resolved && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
            if (CODE_EXTS.some((ext) => resolved.endsWith(ext))) {
              queue.push(resolved);
            }
          }
        }
      }

      // Also verify lib/radar-intel-ui.ts runtime imports strictly stay within allowed client helpers
      const uiHelperRuntime = extractRuntimeSpecifiers(
        path.join(REPO_ROOT, "lib/radar-intel-ui.ts")
      );
      expect(uiHelperRuntime.sort()).toEqual([
        "./location-url",
        "./radar-palette",
        "./weather-client"
      ]);
    });

    it("3b. All 11 SHA-256 frozen Bursa vault files remain 100% byte-identical", () => {
      const immutability = verifyBursaImmutabilityManifest(REPO_ROOT);
      expect(immutability.ok).toBe(true);
      expect(immutability.checkedCount).toBe(11);
    });
  });

  describe("4. Selected-Location Incoming Mass ETA Card (computeIncomingMassesForLocation & WorldView SSR)", () => {
    it("4a. Computes accurate corridor-entry ETA (dk), overhead, near-miss, and excludes off-track masses", () => {
      const targetLat = 40.2535;
      const targetLon = 28.9766;
      const bursaLoc: GeoLocation = {
        id: "tr-bursa-osmangazi",
        name: "Bursa",
        admin1: "Bursa",
        country: "Türkiye",
        countryCode: "TR",
        lat: targetLat,
        lon: targetLon,
        elevation: 150
      };
      const baseIntel = makeSampleIntel(bursaLoc, "2026-12-10T12:00:00Z", true);
      const overheadMass = {
        ...baseIntel.extractedMasses[0],
        id: "mass-overhead",
        labelTr: "Osmangazi Üstü Kütle"
      };
      const directMass = {
        ...baseIntel.extractedMasses[0],
        id: "mass-direct",
        labelTr: "Batı Cephe Kütlesi",
        centroidLat: targetLat,
        centroidLon: targetLon - 0.35,
        waypoints: [
          {
            ...baseIntel.extractedMasses[0].waypoints[0],
            offsetMin: 0,
            lat: targetLat,
            lon: targetLon - 0.35,
            projectedDbz: 36,
            corridorRadiusKm: 10,
            stage: "MATURE" as const
          },
          {
            ...baseIntel.extractedMasses[0].waypoints[1],
            offsetMin: 60,
            lat: targetLat,
            lon: targetLon + 0.15,
            projectedDbz: 44,
            corridorRadiusKm: 10,
            stage: "MATURE" as const
          }
        ]
      };
      const offTrackMass = {
        ...baseIntel.extractedMasses[0],
        id: "mass-far",
        labelTr: "Uzak Kütle",
        centroidLat: 40.95,
        centroidLon: 28.5,
        waypoints: [
          {
            ...baseIntel.extractedMasses[0].waypoints[0],
            offsetMin: 0,
            lat: 40.95,
            lon: 28.5,
            projectedDbz: 45,
            stage: "MATURE" as const
          },
          {
            ...baseIntel.extractedMasses[0].waypoints[1],
            offsetMin: 120,
            lat: 41.05,
            lon: 29.5,
            projectedDbz: 42,
            stage: "MATURE" as const
          }
        ]
      };

      const intel: RadarSystemIntelligencePayload = {
        ...baseIntel,
        provinceCode: "TR-16",
        extractedMasses: [directMass, offTrackMass, overheadMass],
        initiationHotspots: []
      };

      const etas = computeIncomingMassesForLocation({
        targetLat,
        targetLon,
        intel,
        maxHorizonMin: 180
      });

      expect(etas.some((e) => e.selectableIntelId === "mass-far")).toBe(false);
      expect(etas[0]?.selectableIntelId).toBe("mass-overhead");
      expect(etas[0]?.hitStatus).toBe("overhead");
      expect(etas[0]?.etaMinutes).toBe(0);

      const directEta = etas.find((e) => e.selectableIntelId === "mass-direct");
      expect(directEta).toBeDefined();
      expect(directEta?.hitStatus).toBe("direct_hit");
      expect(directEta!.etaMinutes).toBeGreaterThanOrEqual(20);
      expect(directEta!.etaMinutes).toBeLessThanOrEqual(45);
      expect(directEta?.projectedDbzAtArrival).toBeGreaterThanOrEqual(36);
    });

    it("4b. WorldView SSR renders world-incoming-mass-eta-card with ETA for Bursa and zero Bursa bleed on TR-34", () => {
      const bursaLoc: GeoLocation = {
        ...DEFAULT_LOCATION,
        provinceCode: "TR-16"
      };
      const bursaBundle = makeLabTestBundle(bursaLoc);
      const baseIntel = bursaBundle.radarSystemIntel!;
      const directMass = {
        ...baseIntel.extractedMasses[0],
        id: "mass-eta-1",
        labelTr: "Marmara Cephe Bandı",
        centroidLat: bursaLoc.lat,
        centroidLon: bursaLoc.lon - 0.3,
        waypoints: [
          {
            ...baseIntel.extractedMasses[0].waypoints[0],
            offsetMin: 0,
            lat: bursaLoc.lat,
            lon: bursaLoc.lon - 0.3,
            projectedDbz: 38,
            corridorRadiusKm: 12,
            stage: "MATURE" as const
          },
          {
            ...baseIntel.extractedMasses[0].waypoints[1],
            offsetMin: 45,
            lat: bursaLoc.lat,
            lon: bursaLoc.lon,
            projectedDbz: 45,
            corridorRadiusKm: 12,
            stage: "MATURE" as const
          }
        ]
      };
      bursaBundle.radarSystemIntel = {
        ...baseIntel,
        provinceCode: "TR-16",
        extractedMasses: [directMass],
        initiationHotspots: []
      };

      const bursaHtml = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: bursaBundle, initialLocation: bursaLoc },
          React.createElement(WorldView)
        )
      );
      expect(bursaHtml).toContain('data-testid="world-incoming-mass-eta-card"');
      expect(bursaHtml).toContain("Konuma Kütle Gelişi");
      expect(bursaHtml).toContain("Marmara Cephe Bandı");
      expect(bursaHtml).toContain("dk");

      const istanbulLoc: GeoLocation = {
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
      const istanbulBundle = makeLabTestBundle(istanbulLoc);
      // Deliberately inject mismatched TR-16 intel to verify strict province isolation
      istanbulBundle.radarSystemIntel = bursaBundle.radarSystemIntel;
      const istanbulHtml = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: istanbulBundle, initialLocation: istanbulLoc },
          React.createElement(WorldView)
        )
      );
      expect(istanbulHtml).toContain('data-testid="world-incoming-mass-eta-card"');
      expect(istanbulHtml).toContain("180 dk Temiz");
      expect(istanbulHtml).not.toMatch(/Bursa|Osmangazi|Marmara Cephe Bandı/i);
    });
  });
});
