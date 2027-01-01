import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => "/lab"
}));

import { GET as getRadarRoute } from "../app/api/radar/route";
import { resolveLabHourIndex } from "../components/CapeLabView";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import {
  projectPointTo2x2RadarGrid,
  resetBursa2dRadarCacheForTests,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import {
  BURSA_RADAR_DRY_RESET_MS,
  createEmptyBursaRadarAdaptiveLedger,
  reconcileBursaWarningsWithLedger,
  updateBursa24hAdaptiveRadarState,
  type Bursa22ThermoBaselineEntry
} from "../lib/bursa-radar-adaptive";
import {
  resetBursaRadarAdaptiveStoreForTests,
  saveBursaRadarAdaptiveLedger
} from "../lib/bursa-radar-adaptive-store";
import {
  declutterBursaWarningSymbols,
  sortBursaWarningSymbols
} from "../lib/bursa-radar-warning-ui";
import { reanchorWeatherBundleToNow } from "../lib/forecast-resilience";
import { syncLocationToBrowserUrlAndCookie } from "../lib/location-url";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  isPolledCoordCompatible,
  mergeRadarSystemIntel
} from "../lib/radar-intel-ui";
import {
  buildCoupledAtmosphericLayerSnapshots,
  evaluateFiveBrainsAtPoint,
  evaluateMultiBrainRadarSystem,
  inferProjectedPhase,
  integrateMassLifecycle,
  synthesizeInitiationHotspots,
  type MultiBrainHourlyInput
} from "../lib/radar-multi-brain";
import {
  analyzeRadarSystemIntelligence,
  buildFallbackSynopticContextForCoord,
  resetLocalRadarPatchCacheForTests
} from "../lib/radar-system-analyzer";
import { resetSnapshotStoreForTests } from "../lib/snapshot-store";
import { resetWeatherRuntimeCachesForTests } from "../lib/weather";
import type {
  BursaRadarWarningPayload,
  BursaRadarWarningSymbol,
  CoupledAtmosphericLayerSnapshot,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  MassInitiationHotspot,
  RadarSystemIntelligencePayload,
  SoundingLevel,
  WeatherBundle
} from "../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "..");

function makeSoundings11p(opts: {
  hours?: number;
  temp2mC?: number;
  temp850C?: number;
  temp700C?: number;
  temp500C?: number;
  rhLowPct?: number;
  rhMidPct?: number;
  windLowKt?: number;
  windMidKt?: number;
  windHighKt?: number;
  windDirLowDeg?: number;
  windDirMidDeg?: number;
  windDirHighDeg?: number;
} = {}): SoundingLevel[][] {
  const {
    hours = 4,
    temp2mC = 14,
    temp850C = 4,
    temp700C = -6,
    temp500C = -22,
    rhLowPct = 86,
    rhMidPct = 76,
    windLowKt = 16,
    windMidKt = 24,
    windHighKt = 34,
    windDirLowDeg = 20,
    windDirMidDeg = 25,
    windDirHighDeg = 35
  } = opts;

  const altMap: Record<number, number> = {
    1000: 110,
    950: 540,
    925: 760,
    900: 990,
    850: 1460,
    800: 1950,
    700: 3010,
    600: 4200,
    500: 5570,
    400: 7180,
    300: 9160
  };

  return Array.from({ length: hours }, () =>
    CANONICAL_PRESSURE_LEVELS_11P.map((p) => {
      let temp: number;
      if (p >= 850) {
        temp = temp2mC + (temp850C - temp2mC) * ((1000 - p) / 150);
      } else if (p >= 700) {
        temp = temp850C + (temp700C - temp850C) * ((850 - p) / 150);
      } else if (p >= 500) {
        temp = temp700C + (temp500C - temp700C) * ((700 - p) / 200);
      } else {
        temp = temp500C - 24 * ((500 - p) / 200);
      }
      const rh = p >= 800 ? rhLowPct : rhMidPct;
      const alpha = Math.log(Math.max(5, rh) / 100) + (17.67 * temp) / (243.5 + temp);
      const td = (243.5 * alpha) / (17.67 - alpha);
      const spd = p >= 850 ? windLowKt : p >= 700 ? windMidKt : windHighKt;
      const dir = p >= 850 ? windDirLowDeg : p >= 700 ? windDirMidDeg : windDirHighDeg;
      return {
        pressure: p,
        altitudeM: altMap[p] ?? 1500,
        temperature: Number(temp.toFixed(1)),
        dewPoint: Number(td.toFixed(1)),
        humidity: Math.round(rh),
        windSpeedKt: spd,
        windDirection: dir
      };
    })
  );
}

function makeHourlyInput(opts: {
  hours?: number;
  startIsoUtc?: string;
  temp2mC?: number;
  rhPct?: number;
  dewPointC?: number;
  wetBulbC?: number;
  pressureHpa?: number;
  windSpeedKmh?: number;
  windDirectionDeg?: number;
  cape?: number;
  cin?: number;
  liftedIndex?: number;
  w700Ms?: number;
  solarElevationDeg?: number;
  precipMmHr?: number;
} = {}): MultiBrainHourlyInput[] {
  const {
    hours = 4,
    startIsoUtc = "2026-12-10T12:00:00Z",
    temp2mC = 14,
    rhPct = 88,
    dewPointC,
    wetBulbC,
    pressureHpa = 1011,
    windSpeedKmh = 24,
    windDirectionDeg = 20,
    cape = 450,
    cin = -10,
    liftedIndex = -1.5,
    w700Ms = 0.25,
    solarElevationDeg = 22,
    precipMmHr = 1.0
  } = opts;
  const baseMs = Date.parse(startIsoUtc);
  return Array.from({ length: hours }, (_, h) => {
    const iso = new Date(baseMs + h * 3_600_000).toISOString().slice(0, 16);
    return {
      time: iso,
      hourLabel: iso.slice(11, 16),
      temperature: temp2mC,
      humidity: rhPct,
      ...(dewPointC !== undefined ? { dewPoint: dewPointC } : {}),
      ...(wetBulbC !== undefined ? { wetBulbC } : {}),
      pressure: pressureHpa,
      windSpeed: windSpeedKmh,
      windGusts: Math.round(windSpeedKmh * 1.4),
      windDirection: windDirectionDeg,
      precipitation: precipMmHr,
      cape,
      cin,
      liftedIndex,
      solarElevationDeg,
      verticalVelocity700Ms: w700Ms
    };
  });
}

function makeFullHourlyPoints(opts: {
  hours?: number;
  startLocalIso?: string;
  temp2mC?: number;
  rhPct?: number;
  pressureHpa?: number;
  w700Ms?: number;
} = {}): HourlyPoint[] {
  const {
    hours = 6,
    startLocalIso = "2026-12-10T15:00",
    temp2mC = 15,
    rhPct = 82,
    pressureHpa = 1012,
    w700Ms = 0.35
  } = opts;
  const startMs = Date.parse(`${startLocalIso}:00Z`);
  return Array.from({ length: hours }, (_, i) => {
    const iso = new Date(startMs + i * 3_600_000).toISOString().slice(0, 16);
    return {
      time: iso,
      hourLabel: iso.slice(11, 16),
      dayLabel: "Bugün",
      temperature: temp2mC,
      apparentTemperature: temp2mC - 0.5,
      wetBulbC: temp2mC - 2.0,
      humidity: rhPct,
      dewPoint: temp2mC - 3.0,
      pressure: pressureHpa,
      windSpeed: 22,
      windGusts: 34,
      windDirection: 250,
      cloudCover: 75,
      visibilityKm: 10,
      uvIndex: 1,
      precipitation: 1.5,
      precipProbability: 75,
      precipConsensus: {
        agreeingModels: 6,
        totalModels: 8,
        minMm: 0.4,
        medianMm: 1.5,
        maxMm: 3.0
      },
      precipType: "rain",
      precipPhase: "rain",
      rainAccum: Number(((i + 1) * 1.5).toFixed(1)),
      snowAccum: 0,
      weatherCode: 61,
      condition: "Yağmur",
      isStorm: false,
      solarElevationDeg: 18,
      daylight: 0.5,
      cape: 500,
      cin: -15,
      liftedIndex: -2.0,
      freezingLevelM: 2100,
      temp850hPa: 5,
      verticalVelocity700Ms: w700Ms
    };
  });
}

function makeThermoBaseline22(mode: "convective" | "winter_cryo"): Record<string, Bursa22ThermoBaselineEntry> {
  const out: Record<string, Bursa22ThermoBaselineEntry> = {};
  for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
    if (mode === "convective") {
      out[pt.districtKey] = {
        pointId: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        subBasin: pt.subBasin,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        temp2mC: pt.elevationM >= 1500 ? 9 : 21,
        wetBulbC: pt.elevationM >= 1500 ? 7 : 17.5,
        dewPointC: pt.elevationM >= 1500 ? 5.5 : 15.5,
        rhPct: 76,
        windSpeedKmh: 22,
        windGustKmh: 48,
        windDirDeg: 270,
        pressureMslHpa: 1008,
        pressureDelta3hHpa: -2.0,
        precipMmHr: 0,
        precip3hAccumMm: 0,
        precip24hAccumMm: 4,
        snowfallCmHr: 0,
        capeJkg: 1200,
        cinJkg: -15,
        liftedIndex: -4,
        kIndex: 33,
        lpiJkg: 4.5,
        bulkShear06Kt: 32,
        temp850C: 11,
        temp700C: -7,
        temp500C: -20,
        verticalVelocity700Ms: 0.42,
        freezingLevelM: 3200,
        snowLineM: 2950,
        meltingEnergyJkg: 420,
        marmaraSstC: 20,
        westBlackSeaSstC: 19,
        dualSeaFetchKm: 40,
        dekActive: false
      };
    } else {
      const isHigh = pt.elevationM >= 900;
      out[pt.districtKey] = {
        pointId: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        subBasin: pt.subBasin,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        temp2mC: isHigh ? -5.5 : 1.0,
        wetBulbC: isHigh ? -6.0 : 0.2,
        dewPointC: isHigh ? -6.5 : -0.4,
        rhPct: 92,
        windSpeedKmh: 28,
        windGustKmh: 46,
        windDirDeg: 20,
        pressureMslHpa: 1007,
        pressureDelta3hHpa: -1.8,
        precipMmHr: 0,
        precip3hAccumMm: 0,
        precip24hAccumMm: 6,
        snowfallCmHr: 0,
        capeJkg: 80,
        cinJkg: -10,
        liftedIndex: 0.5,
        kIndex: 22,
        lpiJkg: 0,
        bulkShear06Kt: 24,
        temp850C: -7.5,
        temp700C: -16.5,
        temp500C: -32.0,
        verticalVelocity700Ms: 0.25,
        freezingLevelM: 400,
        snowLineM: 180,
        meltingEnergyJkg: 2.0,
        marmaraSstC: 11.5,
        westBlackSeaSstC: 10.5,
        dualSeaFetchKm: 95,
        dekActive: true
      };
    }
  }
  return out;
}

function paintDbzBlock(
  grid: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx: number,
  dbzValue: number
): void {
  const x0 = Math.max(0, Math.round(cx - radiusPx));
  const x1 = Math.min(width - 1, Math.round(cx + radiusPx));
  const y0 = Math.max(0, Math.round(cy - radiusPx));
  const y1 = Math.min(height - 1, Math.round(cy + radiusPx));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= radiusPx * radiusPx) {
        const idx = y * width + x;
        if (dbzValue > grid[idx]) grid[idx] = dbzValue;
      }
    }
  }
}

function makeClearLightningRadar(): LightningProximityRadar {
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

function makeBundleWithIntel(
  loc: GeoLocation,
  intel: RadarSystemIntelligencePayload,
  generatedAtIso: string
): WeatherBundle {
  const hourly = makeFullHourlyPoints({ hours: 8, startLocalIso: "2026-12-10T15:00" });
  const hourlySoundings = makeSoundings11p({ hours: 8 });
  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt: generatedAtIso,
    timezone: loc.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: generatedAtIso,
      cachedAtMs: Date.parse(generatedAtIso),
      ageSeconds: 0
    },
    current: {
      time: "2026-12-10T15:00",
      temperature: hourly[0].temperature,
      apparentTemperature: hourly[0].apparentTemperature,
      wetBulbC: hourly[0].wetBulbC,
      humidity: hourly[0].humidity,
      dewPoint: hourly[0].dewPoint,
      pressure: hourly[0].pressure,
      pressureDelta3h: -1.0,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Düşüş",
      windSpeed: hourly[0].windSpeed,
      windGusts: hourly[0].windGusts,
      windDirection: hourly[0].windDirection,
      beaufort: { scale: 4, label: "Orta" },
      cloudCover: 75,
      visibilityKm: 10,
      uvIndex: 1,
      uvLabel: "Düşük",
      precipitation: hourly[0].precipitation,
      precipProbability: 75,
      precipConsensus: hourly[0].precipConsensus,
      precipType: "rain",
      precipPhase: "rain",
      weatherCode: 61,
      condition: "Yağmur",
      isStorm: false,
      isDay: true,
      solarElevationDeg: 18,
      daylight: 0.5,
      sunrise: "08:05",
      sunset: "17:38",
      temp850hPa: 5
    },
    airQuality: {
      europeanAqi: 20,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "6 µg/m³",
      pm25: 6,
      pm10: 12,
      ozone: 40,
      no2: 10,
      so2: 3,
      dust: 2
    },
    hourly,
    daily: [
      {
        date: "2026-12-10",
        dayName: "Bugün",
        tempMax: 17,
        tempMin: 10,
        weatherCode: 61,
        condition: "Yağmur",
        precipSum: 6,
        precipProbabilityMax: 75,
        windSpeedMax: 28,
        uvIndexMax: 2,
        sunrise: "2026-12-10T08:05",
        sunset: "2026-12-10T17:38"
      }
    ],
    sounding: hourlySoundings[0],
    hourlySoundings,
    nativeConvective: { cape: 500, cin: -15, liftedIndex: -2, freezingLevelM: 2100 },
    snowAndLightning: {
      referenceElevationM: loc.elevation ?? 100,
      soilTempNowC: 11,
      roadTempNowC: 10,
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
      lightningRadar: makeClearLightningRadar(),
      peak48hLightningProbPct: 10,
      peak168hLightningProbPct: 15,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    radarSystemIntel: intel,
    hybrid: {
      activeModels: ["ecmwfIfs", "icon"],
      confidencePct: 88,
      tempSpreadC: 0.8,
      pressureSpreadHpa: 1.0,
      currentBreakdown: {
        temperature: { ecmwfIfs: 15, ecmwfAifs: 15, icon: 15, ukmo: 15, gfs: 15 },
        pressure: { ecmwfIfs: 1012, ecmwfAifs: 1012, icon: 1012, ukmo: 1012, gfs: 1012 },
        windSpeed: { ecmwfIfs: 22, ecmwfAifs: 22, icon: 22, ukmo: 22, gfs: 22 },
        temp850hPa: { ecmwfIfs: 5, ecmwfAifs: 5, icon: 5, ukmo: 5, gfs: 5 },
        precipitation: { ecmwfIfs: 1.5, ecmwfAifs: 1.5, icon: 1.5, ukmo: 1.5, gfs: 1.5 }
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
        activeRegimeLabel: "Karma Geçiş",
        verticalMechanism: "Frontal",
        froudeNumber: 1.0,
        stabilityPct: 85,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "KİLİTLİ",
        radarSummaryCode: "RAIN_ACTIVE",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        bursaTier1Online: loc.provinceCode === "TR-16" ? 10 : 0,
        ltbrIsolated: true,
        provinceCode: loc.provinceCode ?? "GLOBAL"
      }
    }
  };
}

function extractRuntimeImportsAst(filePath: string): string[] {
  const src = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, src, ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = Boolean(
        clause &&
          (clause.isTypeOnly ||
            (!clause.name &&
              clause.namedBindings &&
              ts.isNamedImports(clause.namedBindings) &&
              clause.namedBindings.elements.length > 0 &&
              clause.namedBindings.elements.every((el) => el.isTypeOnly)))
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
}

describe("SPEC §4.2 — Radar, Multi-Brain, Bursa Adaptive & /lab Coupling Audit Regressions (BUG-01..15)", () => {
  beforeEach(() => {
    resetLocalRadarPatchCacheForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaRadarAdaptiveStoreForTests();
    resetSnapshotStoreForTests();
    resetWeatherRuntimeCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetLocalRadarPatchCacheForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaRadarAdaptiveStoreForTests();
    resetSnapshotStoreForTests();
    resetWeatherRuntimeCachesForTests();
  });

  describe("1. BUG-01 — Marine 0 m anchor vs mountain ridge orographic forcing", () => {
    it("TR-16 tr16-anchor-marmara-west (0 m) under northerly maritime convergence NEVER emits 'Orografik', while ridge (>= 900 m) emits 'Orografik tırmanış'", () => {
      const hourly = makeHourlyInput({
        hours: 4,
        temp2mC: 8,
        rhPct: 93,
        dewPointC: 6.9,
        wetBulbC: 7.3,
        windSpeedKmh: 30,
        windDirectionDeg: 15,
        cape: 320,
        cin: -5,
        liftedIndex: -1.2,
        w700Ms: 0.28,
        precipMmHr: 1.5
      });
      const soundings = makeSoundings11p({
        hours: 4,
        temp2mC: 8,
        temp850C: -3,
        temp700C: -13,
        temp500C: -30,
        rhLowPct: 92,
        rhMidPct: 80,
        windLowKt: 18,
        windMidKt: 26,
        windHighKt: 36,
        windDirLowDeg: 15,
        windDirMidDeg: 18,
        windDirHighDeg: 22
      });
      const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100,
        maxHours: 4
      });

      const marineEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "tr16-anchor-marmara-west",
        nameTr: "Marmara Açıkları (Batı)",
        lat: 40.58,
        lon: 28.45,
        elevationM: 0,
        regime: "MIXED_TRANSITION",
        layer: coupledLayers[0],
        soundingLevels: soundings[0],
        solarElevationDeg: 20,
        radarDbz: 0,
        growthDbzPerMin: 0,
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 0,
        mode: "hotspot",
        expectedOnsetMin: 15,
        marmaraSstC: 14.5,
        westBlackSeaSstC: 13.0
      });
      expect(marineEval.pureOroDbzPerMin).toBe(0);
      expect(marineEval.coastalConvergenceBoost).toBeGreaterThan(0);

      const hotspots = synthesizeInitiationHotspots({
        provinceCode: "TR-16",
        targetLat: 40.1885,
        targetLon: 29.061,
        targetElevationM: 100,
        targetNameTr: "Bursa",
        regime: "MIXED_TRANSITION",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        extractedMasses: [],
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 0,
        steeringFromDeg: 18,
        steeringToDeg: 198,
        pressureDelta3hHpa: -1.6,
        marmaraSstC: 14.5,
        westBlackSeaSstC: 13.0,
        seaOrLakeTempC: 14.5,
        dekActive: true
      });

      const marineHotspot = hotspots.find(
        (h) => h.id === "hotspot-tr16-anchor-marmara-west" || h.elevationM === 0
      );
      expect(marineHotspot).toBeDefined();
      expect(marineHotspot!.elevationM).toBe(0);
      expect(marineHotspot!.triggerMechanismTr).not.toMatch(/Orografik/i);

      const ridgeHotspot = hotspots.find((h) => h.elevationM >= 900);
      expect(ridgeHotspot).toBeDefined();
      expect(ridgeHotspot!.triggerMechanismTr).toContain("Orografik tırmanış");
    });
  });

  describe("2. BUG-02 — inferProjectedPhase warm-nose freezing_rain reachability", () => {
    it("returns 'freezing_rain' when temp2mC <= 0 with warm 850 hPa or meltingEnergyJkg >= 18, while cold column returns 'snow'", () => {
      expect(
        inferProjectedPhase({
          dbz: 34,
          wetBulbC: -1.6,
          temp2mC: -1.0,
          capeJkg: 50,
          freezingLevelM: 900,
          elevationM: 120,
          temp850C: 2.5,
          meltingEnergyJkg: 24
        })
      ).toBe("freezing_rain");

      expect(
        inferProjectedPhase({
          dbz: 32,
          wetBulbC: -1.2,
          temp2mC: -0.4,
          capeJkg: 20,
          freezingLevelM: 700,
          elevationM: 100,
          temp850C: 2.2,
          meltingEnergyJkg: 0
        })
      ).toBe("freezing_rain");

      expect(
        inferProjectedPhase({
          dbz: 34,
          wetBulbC: -1.8,
          temp2mC: -1.2,
          capeJkg: 40,
          freezingLevelM: 100,
          elevationM: 120,
          temp850C: -6.5,
          meltingEnergyJkg: 0
        })
      ).toBe("snow");

      // End-to-end check inside integrateMassLifecycle with warm 850 hPa in layer.levels
      const hourly = makeHourlyInput({
        hours: 4,
        temp2mC: -1.0,
        rhPct: 90,
        dewPointC: -2.2,
        wetBulbC: -1.5,
        windDirectionDeg: 35,
        cape: 20,
        cin: -20,
        liftedIndex: 3,
        w700Ms: 0.2
      });
      const soundings = makeSoundings11p({
        hours: 4,
        temp2mC: -1.0,
        temp850C: 3.0,
        temp700C: -4.0,
        temp500C: -19.0
      });
      const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100,
        maxHours: 4
      }).map((l) => ({
        ...l,
        temp2mC: -1.0,
        wetBulbC: -1.5,
        levels: l.levels.map((row) =>
          row.pressureHpa === 850 ? { ...row, tempC: 3.0 } : row
        )
      }));

      const lifecycle = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "warm-nose-test",
        nameTr: "Sıcak Burun Testi",
        startLat: 41.01,
        startLon: 28.98,
        targetLat: 41.01,
        targetLon: 28.98,
        elevationM: 100,
        initialDbz: 34,
        initialGrowthDbzPerMin: 0.01,
        baseRadiusKm: 8,
        startOffsetMin: 0,
        regime: "STRATIFORM_SHIELD",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: true,
        opticalSpeedKmh: 20,
        opticalFromDeg: 30,
        mode: "mass"
      });
      expect(lifecycle.waypoints.length).toBeGreaterThan(0);
      expect(lifecycle.waypoints[0].projectedPhase).toBe("freezing_rain");
    });
  });

  describe("3. BUG-03 — meltingEnergyJkg fallback & spatial elevation stability adjustment", () => {
    it("computes positive meltingEnergyJkg when thermoBaselineEntry is missing and wetBulbC > 0, and coherently adapts CAPE/CIN/LCL between 0 m and 1420–1850 m", () => {
      const hourly = makeHourlyInput({
        hours: 4,
        temp2mC: 19,
        rhPct: 86,
        dewPointC: 16.5,
        wetBulbC: 17.4,
        windSpeedKmh: 22,
        windDirectionDeg: 20,
        cape: 950,
        cin: -25,
        liftedIndex: -3.2,
        w700Ms: 0.3,
        precipMmHr: 3.0
      });
      const soundings = makeSoundings11p({
        hours: 4,
        temp2mC: 19,
        temp850C: 8,
        temp700C: -3,
        temp500C: -19,
        rhLowPct: 88,
        rhMidPct: 78,
        windDirLowDeg: 20,
        windDirMidDeg: 25,
        windDirHighDeg: 30
      });
      const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100,
        maxHours: 4
      });

      // Missing thermoBaselineEntry with warm marginal wetBulbC=1.0 vs freezing wetBulbC=-1.5:
      // With positive meltingEnergy fallback (~18 J/kg), warm marginal snow/heavy_large_flake_snow must NOT trigger.
      const warmMarginalLayer: CoupledAtmosphericLayerSnapshot = {
        ...coupledLayers[0],
        temp2mC: 1.8,
        dewPointC: 0.4,
        wetBulbC: 1.0,
        precipMmHr: 4.0
      };
      const evalWarmMarginal = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "osmangazi",
        districtKey: "osmangazi",
        nameTr: "Osmangazi",
        lat: 40.1885,
        lon: 29.061,
        elevationM: 150,
        regime: "MIXED_TRANSITION",
        layer: warmMarginalLayer,
        soundingLevels: soundings[0],
        solarElevationDeg: 20,
        radarDbz: 31,
        growthDbzPerMin: 0.02,
        radarBacked: true,
        opticalSpeedKmh: 20,
        opticalFromDeg: 20,
        mode: "mass",
        expectedOnsetMin: 0,
        thermoBaselineEntry: null
      });
      expect(evalWarmMarginal.dominantPhenomenon).not.toBe("heavy_large_flake_snow");
      expect(evalWarmMarginal.dominantPhenomenon).not.toBe("snow");

      // Spatial node adjustment across 0 m sea anchor vs 1420–1850 m mountain ridge (without thermoBaseline22):
      const hotspots = synthesizeInitiationHotspots({
        provinceCode: "TR-16",
        targetLat: 40.1885,
        targetLon: 29.061,
        targetElevationM: 100,
        targetNameTr: "Bursa",
        regime: "SYNOPTIC_FRONTAL_BAND",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        extractedMasses: [],
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 0,
        steeringFromDeg: 20,
        steeringToDeg: 200,
        pressureDelta3hHpa: -1.5,
        marmaraSstC: 18,
        westBlackSeaSstC: 17,
        seaOrLakeTempC: 18,
        dekActive: false,
        thermoBaseline22: null
      });

      const seaHs = hotspots.find((h) => h.elevationM === 0);
      const mtnHs = hotspots.find((h) => h.elevationM >= 1400);
      expect(seaHs).toBeDefined();
      expect(mtnHs).toBeDefined();

      const seaL0 = seaHs!.coupledLayers[0];
      const mtnL0 = mtnHs!.coupledLayers[0];
      expect(mtnL0.temp2mC).toBeLessThan(seaL0.temp2mC - 5);
      expect(mtnL0.surfacePressureHpa).toBeLessThan(seaL0.surfacePressureHpa - 100);
      expect(mtnL0.capeJkg).toBeLessThan(seaL0.capeJkg);
      expect(mtnL0.lclHeightM).not.toBe(seaL0.lclHeightM);
      expect(mtnL0.cinJkg).toBeLessThanOrEqual(0);
      expect(mtnL0.cinJkg).toBeGreaterThanOrEqual(-500);
      expect(mtnL0.levels.every((lvl) => lvl.pressureHpa <= mtnL0.surfacePressureHpa)).toBe(true);
    });
  });

  describe("4. BUG-04 & BUG-05 — Sea fetch steering alignment & lifecycle DISSIPATED invariants", () => {
    it("aligns dualSeaFetchKm with steeringFromDeg under directional shear, preserves active 12–17 dBZ stratiform precip inside t <= 180, and emits DISSIPATED at t > 180 && dbz < 18", () => {
      // BUG-04: directional shear (surface wind from 180° S, steering wind aloft from 20° NNE vs 180° S)
      const hourlyShear = makeHourlyInput({
        hours: 4,
        temp2mC: 2.0,
        rhPct: 84,
        dewPointC: -0.4,
        wetBulbC: 0.7,
        windSpeedKmh: 16,
        windDirectionDeg: 180,
        cape: 120,
        cin: -10,
        liftedIndex: 0.5,
        w700Ms: 0.18
      });
      const soundingsNorthSteer = makeSoundings11p({
        hours: 4,
        temp2mC: 2.0,
        temp850C: -7.5,
        temp700C: -17.0,
        temp500C: -32.0,
        rhLowPct: 86,
        rhMidPct: 76,
        windLowKt: 18,
        windMidKt: 26,
        windHighKt: 34,
        windDirLowDeg: 20,
        windDirMidDeg: 20,
        windDirHighDeg: 25
      });
      const soundingsSouthSteer = makeSoundings11p({
        hours: 4,
        temp2mC: 2.0,
        temp850C: -7.5,
        temp700C: -17.0,
        temp500C: -32.0,
        rhLowPct: 86,
        rhMidPct: 76,
        windLowKt: 18,
        windMidKt: 26,
        windHighKt: 34,
        windDirLowDeg: 180,
        windDirMidDeg: 180,
        windDirHighDeg: 185
      });
      const layerShear = buildCoupledAtmosphericLayerSnapshots({
        hourly: hourlyShear,
        hourlySoundings: soundingsNorthSteer,
        elevationM: 20,
        maxHours: 4
      })[0];

      const evalNorthSteer = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "mudanya",
        districtKey: "mudanya",
        nameTr: "Mudanya",
        lat: 40.376,
        lon: 28.882,
        elevationM: 15,
        regime: "CRYOSPHERE_DEK_BAND",
        layer: layerShear,
        soundingLevels: soundingsNorthSteer[0],
        solarElevationDeg: 12,
        radarDbz: 24,
        growthDbzPerMin: 0.01,
        radarBacked: true,
        opticalSpeedKmh: 0,
        opticalFromDeg: 0,
        mode: "hotspot",
        expectedOnsetMin: 15,
        marmaraSstC: 11.5,
        westBlackSeaSstC: 10.5,
        dekActive: true
      });
      const evalSouthSteer = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "mudanya",
        districtKey: "mudanya",
        nameTr: "Mudanya",
        lat: 40.376,
        lon: 28.882,
        elevationM: 15,
        regime: "CRYOSPHERE_DEK_BAND",
        layer: layerShear,
        soundingLevels: soundingsSouthSteer[0],
        solarElevationDeg: 12,
        radarDbz: 24,
        growthDbzPerMin: 0.01,
        radarBacked: true,
        opticalSpeedKmh: 0,
        opticalFromDeg: 0,
        mode: "hotspot",
        expectedOnsetMin: 15,
        marmaraSstC: 11.5,
        westBlackSeaSstC: 10.5,
        dekActive: true
      });
      expect(evalNorthSteer.triggerScore).toBeGreaterThan(evalSouthSteer.triggerScore);
      expect(evalNorthSteer.coastalConvergenceBoost).toBeGreaterThan(0);

      // BUG-05: 12–17 dBZ stratiform precip active for t <= 180, then terminates with DISSIPATED at t > 180 && dbz < 18
      const stratHourly = makeHourlyInput({
        hours: 5,
        temp2mC: 11,
        rhPct: 72,
        dewPointC: 6.1,
        wetBulbC: 8.6,
        windSpeedKmh: 16,
        windDirectionDeg: 250,
        cape: 30,
        cin: -20,
        liftedIndex: 3.5,
        w700Ms: 0.02,
        precipMmHr: 0.5
      });
      const stratSoundings = makeSoundings11p({
        hours: 5,
        temp2mC: 11,
        temp850C: 2,
        temp700C: -7,
        temp500C: -22,
        rhLowPct: 74,
        rhMidPct: 58,
        windLowKt: 8,
        windMidKt: 12,
        windHighKt: 18,
        windDirLowDeg: 250,
        windDirMidDeg: 255,
        windDirHighDeg: 260
      });
      const stratLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly: stratHourly,
        hourlySoundings: stratSoundings,
        elevationM: 100,
        maxHours: 5
      });

      const stratLifecycle = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "strat-cell",
        nameTr: "Stratiform Kalkan",
        startLat: 41.0,
        startLon: 28.9,
        targetLat: 41.0,
        targetLon: 28.9,
        elevationM: 100,
        initialDbz: 17.0,
        initialGrowthDbzPerMin: 0,
        baseRadiusKm: 12,
        startOffsetMin: 0,
        regime: "STRATIFORM_SHIELD",
        coupledLayers: stratLayers,
        hourly: stratHourly,
        hourlySoundings: stratSoundings,
        radarBacked: true,
        opticalSpeedKmh: 12,
        opticalFromDeg: 250,
        mode: "mass"
      });

      const activeInsideBase = stratLifecycle.waypoints.filter(
        (wp) => wp.offsetMin <= 180 && wp.projectedDbz >= 12
      );
      expect(activeInsideBase.length).toBeGreaterThan(0);
      expect(activeInsideBase.every((wp) => wp.stage !== "DISSIPATED")).toBe(true);

      const dissipatedWp = stratLifecycle.waypoints.find((wp) => wp.stage === "DISSIPATED");
      expect(dissipatedWp).toBeDefined();
      expect(stratLifecycle.dissipationMinutes).not.toBeNull();
      expect(stratLifecycle.dissipationMinutes).toBe(dissipatedWp!.offsetMin);
      expect(dissipatedWp!.offsetMin).toBeGreaterThan(180);

      // Strictly ascending unique offsetMin
      for (let i = 1; i < stratLifecycle.waypoints.length; i++) {
        expect(stratLifecycle.waypoints[i].offsetMin).toBeGreaterThan(
          stratLifecycle.waypoints[i - 1].offsetMin
        );
      }

      // Independent 0..99 brainVotes & polarity coherence
      const votes = stratLifecycle.initialBrainEval.brainVotes;
      expect(votes).toHaveLength(5);
      const sumVotes = votes.reduce((s, v) => s + v.scorePct, 0);
      expect(sumVotes).not.toBe(100);
      for (const v of votes) {
        expect(v.scorePct).toBeGreaterThanOrEqual(0);
        expect(v.scorePct).toBeLessThanOrEqual(99);
        if (v.brain === "thermo_moisture_trigger") {
          if (v.scorePct >= 60) expect(v.polarity).toBe("amplifying");
          if (v.scorePct <= 35) expect(v.polarity).toBe("suppressing");
        }
      }

      // Hotspots sorted descending by initiationConfidencePct
      const fullSys = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-16",
        targetLat: 40.1885,
        targetLon: 29.061,
        targetElevationM: 100,
        targetNameTr: "Bursa",
        radarBacked: false,
        hourly: makeHourlyInput({ hours: 4, temp2mC: 18, cape: 750, w700Ms: 0.35 }),
        hourlySoundings: makeSoundings11p({ hours: 4, temp2mC: 18, temp850C: 7 }),
        waterBody: { marmaraSstC: 19 }
      });
      expect(fullSys.systemConfidencePct).toBeGreaterThanOrEqual(0);
      expect(fullSys.systemConfidencePct).toBeLessThanOrEqual(100);
      for (let i = 1; i < fullSys.initiationHotspots.length; i++) {
        expect(fullSys.initiationHotspots[i - 1].initiationConfidencePct).toBeGreaterThanOrEqual(
          fullSys.initiationHotspots[i].initiationConfidencePct
        );
      }
    });
  });

  describe("5. BUG-06 & BUG-08 — Adaptive bias guard, dry pointKinematics22 clear, ghost reconciliation & warning UI", () => {
    it("does NOT erode pointAdaptiveBias when gaugeMm === undefined, clears pointKinematics22 on live dry scan while keeping 90m activeSystem, and prevents ghost symbol resurrection", () => {
      const t0 = Date.UTC(2026, 6, 15, 14, 0, 0);
      const quad = selectBursa2x2RadarTileQuad(270);
      const w = 1024;
      const h = 1024;
      const thermo = makeThermoBaseline22("convective");
      const osmPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
      const osmProj = projectPointTo2x2RadarGrid(osmPt.lat, osmPt.lon, quad.originTx, quad.originTy);

      const wetGrid = new Float32Array(w * h);
      paintDbzBlock(wetGrid, w, h, osmProj.px, osmProj.py, 5, 50);

      const ledger = createEmptyBursaRadarAdaptiveLedger(t0);
      ledger.pointAdaptiveBias["osmangazi"] = {
        emaRatio: 1.48,
        sampleCount: 4,
        lastDbz: 46,
        lastUpdatedAtMs: t0 - 10 * 60_000
      };

      // Unmeasured rain (gaugeMmHrByDistrict: undefined) -> emaRatio and sampleCount must NOT erode/inflate
      const rWetUnmeasured = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: t0,
        radarFrameTimeMs: t0,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: w,
        height: h,
        intervalMin: 10,
        currGrid: wetGrid,
        prevGrid: wetGrid,
        advectionSpeedKmH: 24,
        advectionFromDeg: 270,
        gaugeMmHrByDistrict: undefined,
        thermoBaseline22: thermo
      });
      expect(rWetUnmeasured.ledger.pointAdaptiveBias["osmangazi"].emaRatio).toBe(1.48);
      expect(rWetUnmeasured.ledger.pointAdaptiveBias["osmangazi"].sampleCount).toBe(4);
      expect(Object.keys(rWetUnmeasured.ledger.pointKinematics22 ?? {}).length).toBeGreaterThan(0);
      expect(rWetUnmeasured.warnings.symbols.length).toBeGreaterThan(0);

      // Live dry radar scan at t0 + 25m (inside 90-min window)
      const tDry = t0 + 25 * 60_000;
      const dryFrameMs = t0 + 18 * 60_000; // RainViewer lag behind wall clock!
      const dryGrid = new Float32Array(w * h);
      const rDry = updateBursa24hAdaptiveRadarState({
        ledger: rWetUnmeasured.ledger,
        nowMs: tDry,
        radarFrameTimeMs: dryFrameMs,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: w,
        height: h,
        intervalMin: 10,
        currGrid: dryGrid,
        prevGrid: dryGrid,
        advectionSpeedKmH: 24,
        advectionFromDeg: 270,
        thermoBaseline22: thermo
      });

      // pointKinematics22 cleared immediately, activeSystem kept for 90-min hysteresis, symbols = []
      expect(rDry.ledger.pointKinematics22).toEqual({});
      expect(rDry.ledger.activeSystem).not.toBeNull();
      expect(rDry.warnings.symbols).toEqual([]);

      // Ghost resurrection test: existing warnings stamped at t0 + 20m (newer than dryFrameMs=t0+18m, older than ledger.updatedAtMs=t0+25m)
      const staleExisting: BursaRadarWarningPayload = {
        ...rWetUnmeasured.warnings,
        generatedAtIso: new Date(t0 + 20 * 60_000).toISOString()
      };
      const reconciled = reconcileBursaWarningsWithLedger({
        existing: staleExisting,
        ledger: rDry.ledger,
        nowMs: tDry + 60_000
      });
      expect(reconciled).toBeDefined();
      expect(reconciled!.symbols).toEqual([]);

      // Brief outage hysteresis check: if radarAvailable was NOT confirmed dry (pointKinematics22 non-empty, <= 90m)
      expect(BURSA_RADAR_DRY_RESET_MS).toBe(90 * 60 * 1000);
    });

    it("BUG-08: deterministically sorts/deduplicates Bursa warning symbols and enforces 0 runtime imports in lib/bursa-radar-warning-ui.ts", () => {
      const mkSym = (
        id: string,
        pointId: string,
        lat: number,
        lon: number,
        severity: BursaRadarWarningSymbol["severity"],
        status: BursaRadarWarningSymbol["status"],
        probabilityPct: number,
        etaMinutes: number | null
      ): BursaRadarWarningSymbol => ({
        id,
        pointId,
        districtKey: pointId,
        nameTr: pointId,
        lat,
        lon,
        elevationM: 150,
        phenomenon: "thunderstorm_lightning",
        labelTr: "Oraj",
        shortBadgeTr: "ORAJ",
        severity,
        probabilityPct,
        confidencePct: 80,
        radarDbz: 48,
        etaMinutes,
        status,
        driversTr: ["CAPE 1100 J/kg"]
      });

      const sorted = sortBursaWarningSymbols([
        mkSym("w1", "nilufer", 40.21, 28.94, "watch", "approaching", 75, 15),
        mkSym("w2", "osmangazi", 40.19, 29.06, "severe", "active", 82, 0),
        mkSym("w2-dup", "osmangazi", 40.19, 29.06, "warning", "active", 70, 0),
        mkSym("w3", "inegol", 40.08, 29.51, "severe", "approaching", 95, 20)
      ]);
      expect(sorted.map((s) => s.id)).toEqual(["w2", "w3", "w1"]);

      const decluttered = declutterBursaWarningSymbols({
        symbols: sorted,
        projectToScreen: (lat, lon) => ({ x: 200 + (lon - 28.8) * 300, y: 200 - (lat - 40.0) * 300 }),
        viewportWidth: 800,
        viewportHeight: 600,
        zoom: 8
      });
      expect(decluttered.visible.length).toBeGreaterThanOrEqual(2);

      expect(extractRuntimeImportsAst(path.join(REPO_ROOT, "lib/bursa-radar-warning-ui.ts"))).toEqual(
        []
      );
    });
  });

  describe("6. BUG-09 & BUG-10 — /api/radar cross-province, elev, caching, degraded fallback, solar elevation & TZ alignment", () => {
    it("blocks TR-16 bursaWarnings leakage on Istanbul coords, propagates elev=1890m for TR-25, preserves public cache on bare GET, and computes nocturnal solarElevationDeg < 0", async () => {
      // Seed Bursa adaptive ledger so any accidental TR-16 leak would have non-empty symbols
      const nowMs = Date.now();
      const quad = selectBursa2x2RadarTileQuad(270);
      const osmPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
      const osmProj = projectPointTo2x2RadarGrid(osmPt.lat, osmPt.lon, quad.originTx, quad.originTy);
      const wetGrid = new Float32Array(1024 * 1024);
      paintDbzBlock(wetGrid, 1024, 1024, osmProj.px, osmProj.py, 5, 50);
      const seeded = updateBursa24hAdaptiveRadarState({
        ledger: createEmptyBursaRadarAdaptiveLedger(nowMs),
        nowMs,
        radarFrameTimeMs: nowMs,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: 1024,
        height: 1024,
        intervalMin: 10,
        currGrid: wetGrid,
        prevGrid: wetGrid,
        advectionSpeedKmH: 25,
        advectionFromDeg: 270,
        thermoBaseline22: makeThermoBaseline22("convective")
      });
      saveBursaRadarAdaptiveLedger(seeded.ledger, { flushSync: true });

      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            host: "https://tilecache.rainviewer.com",
            generated: Math.floor(nowMs / 1000),
            radar: {
              past: [{ time: Math.floor(nowMs / 1000) - 300, path: "/v2/radar/past" }],
              nowcast: []
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

      // 1. Cross-province TR-16 + Istanbul coords
      const crossRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar?province=TR-16&lat=41.0082&lon=28.9784")
      );
      expect(crossRes.status).toBe(200);
      expect(crossRes.headers.get("cache-control")).toContain("no-store");
      const crossJson = await crossRes.json();
      expect(crossJson.bursaWarnings).toBeUndefined();
      expect(crossJson.systemIntel.provinceCode).toBe("TR-34");

      // 2. Explicit elev=1890 for Erzurum TR-25 + valid degraded fallback + stripped levels
      const erzRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar?lat=39.90&lon=41.27&elev=1890&province=TR-25")
      );
      expect(erzRes.status).toBe(200);
      expect(erzRes.headers.get("cache-control")).toContain("no-store");
      const erzJson = await erzRes.json();
      expect(erzJson.bursaWarnings).toBeUndefined();
      expect(erzJson.freshness?.status).toBe("degraded");
      expect(erzJson.systemIntel.provinceCode).toBe("TR-25");
      expect(erzJson.systemIntel.initiationHotspots.length).toBeGreaterThan(0);
      expect(erzJson.systemIntel.initiationHotspots[0].elevationM).toBe(1890);
      expect(erzJson.systemIntel.initiationHotspots[0].coupledLayers[0].surfacePressureHpa).toBeLessThan(900);
      expect(erzJson.systemIntel.initiationHotspots[0].coupledLayers[0].levels).toEqual([]);

      // 3. Invalid elev -> 400 no-store
      const badElevRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar?lat=39.90&lon=41.27&elev=invalid")
      );
      expect(badElevRes.status).toBe(400);
      expect(badElevRes.headers.get("cache-control")).toContain("no-store");

      // 4. Bare GET /api/radar preserves public caching when live
      const bareRes = await getRadarRoute(new NextRequest("https://atmos.local/api/radar"));
      expect(bareRes.status).toBe(200);
      const bareCc = bareRes.headers.get("cache-control") ?? "";
      expect(bareCc).toContain("public");
      expect(bareCc).toContain("s-maxage=120");

      // 5. Nocturnal solarElevationDeg < 0 (00:00 TRT = 21:00 UTC)
      const nightCtx = buildFallbackSynopticContextForCoord({
        lat: 40.19,
        lon: 29.06,
        provinceCode: "TR-16",
        nowMs: Date.UTC(2026, 11, 10, 21, 0, 0)
      });
      expect(nightCtx.hourly[0].solarElevationDeg).toBeLessThan(0);

      // 6. BUG-10: analyzeRadarSystemIntelligence aligns naive hourly with utcOffsetSeconds
      const naiveHourly = makeFullHourlyPoints({ hours: 6, startLocalIso: "2026-12-10T15:00" });
      const alignedIntel = analyzeRadarSystemIntelligence({
        generatedAtIso: "2026-12-10T13:00:00.000Z", // 16:00 TRT (UTC+3)
        utcOffsetSeconds: 10800,
        provinceCode: "TR-34",
        targetLat: 41.0082,
        targetLon: 28.9784,
        targetElevationM: 40,
        targetNameTr: "İstanbul",
        hourly: naiveHourly,
        hourlySoundings: makeSoundings11p({ hours: 6 })
      });
      expect(alignedIntel.initiationHotspots.length).toBeGreaterThan(0);
      expect(alignedIntel.initiationHotspots[0].coupledLayers[0].timeIso).toBe("2026-12-10T16:00");
    });
  });

  describe("7. BUG-11 — reanchorWeatherBundleToNow general province guard, deep-clone & >90m prune", () => {
    it("strips cross-province TR-34 intel from TR-06 bundle, deep-clones without source mutation, and prunes past 90 min", () => {
      const ankLoc: GeoLocation = {
        id: "tr-06-ankara",
        name: "Ankara",
        admin1: "Ankara",
        provinceCode: "TR-06",
        country: "Türkiye",
        countryCode: "TR",
        lat: 39.9334,
        lon: 32.8597,
        elevation: 890,
        timezone: "Europe/Istanbul"
      };
      const genIso = "2026-12-10T12:00:00.000Z";
      const validAnkIntel = evaluateMultiBrainRadarSystem({
        generatedAtIso: genIso,
        provinceCode: "TR-06",
        targetLat: ankLoc.lat,
        targetLon: ankLoc.lon,
        targetElevationM: 890,
        targetNameTr: "Ankara",
        radarBacked: true,
        hourly: makeHourlyInput({ hours: 6, startIsoUtc: "2026-12-10T15:00:00Z", cape: 600, w700Ms: 0.3 }),
        hourlySoundings: makeSoundings11p({ hours: 6 })
      });

      const crossPoisonBundle = makeBundleWithIntel(
        ankLoc,
        { ...validAnkIntel, provinceCode: "TR-34" },
        genIso
      );
      const stripped = reanchorWeatherBundleToNow(
        crossPoisonBundle,
        Date.parse("2026-12-10T12:30:00.000Z")
      );
      expect(stripped.radarSystemIntel).toBeUndefined();

      // Deep-clone guarantee
      const cleanBundle = makeBundleWithIntel(ankLoc, validAnkIntel, genIso);
      const reanchored = reanchorWeatherBundleToNow(
        cleanBundle,
        Date.parse("2026-12-10T12:30:00.000Z")
      );
      expect(reanchored.radarSystemIntel).toBeDefined();
      if (reanchored.radarSystemIntel && reanchored.radarSystemIntel.initiationHotspots.length > 0) {
        const origName = cleanBundle.radarSystemIntel!.initiationHotspots[0].nameTr;
        reanchored.radarSystemIntel.initiationHotspots[0].nameTr = "MUTATED";
        expect(cleanBundle.radarSystemIntel!.initiationHotspots[0].nameTr).toBe(origName);
      }

      // Prune past 90 min
      const expired = reanchorWeatherBundleToNow(
        cleanBundle,
        Date.parse("2026-12-10T13:45:00.000Z")
      );
      expect(expired.radarSystemIntel?.extractedMasses).toEqual([]);
      expect(expired.radarSystemIntel?.initiationHotspots).toEqual([]);
      expect(expired.radarSystemIntel?.systemRegime).toBe("CLEAR_MONITORING");
    });
  });

  describe("8. BUG-12 — rehydrateEntityLayers, isPolledCoordCompatible, location-url hygiene & RED-05", () => {
    it("preserves rich 8-model donor thermodynamics over fresher fallback polledIntel, rejects Uludag vs Bursa Merkez, and strips lab* params only on city switch", () => {
      const hourly = makeFullHourlyPoints({ hours: 4 });
      const soundings = makeSoundings11p({ hours: 4 });
      const donorLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100,
        maxHours: 4
      }).map((l) => ({
        ...l,
        temp2mC: 3.4,
        capeJkg: 740,
        freezingLevelM: 1480
      }));

      const makeEntity = (id: string, layers: CoupledAtmosphericLayerSnapshot[]): MassInitiationHotspot => ({
        id,
        nameTr: "Merkez",
        lat: 40.19,
        lon: 29.06,
        elevationM: 100,
        provinceCode: "TR-16",
        initiationConfidencePct: 78,
        expectedOnsetMin: 15,
        peakDbzExpected: 42,
        expectedPhase: "rain",
        dominantPhenomenon: null,
        regime: "CONVECTIVE_CELLULAR",
        triggerMechanismTr: "CAPE",
        dissipationMinutes: 150,
        dissipationReasonCode: "DRY_ENTRAINMENT",
        dissipationReasonTr: "Dry",
        coupledHourIdx: 0,
        coupledHourIso: hourly[0].time,
        waypoints: [],
        brainVotes: [],
        coupledLayers: layers
      });

      const bundleIntel: RadarSystemIntelligencePayload = {
        generatedAtIso: "2026-12-10T12:00:00.000Z",
        provinceCode: "TR-16",
        targetLat: 40.19,
        targetLon: 29.06,
        radarBacked: true,
        systemRegime: "CONVECTIVE_CELLULAR",
        systemRegimeLabelTr: "Konvektif",
        systemConfidencePct: 82,
        steeringSpeedKmh: 28,
        steeringFromDeg: 240,
        steeringToDeg: 60,
        decompositionSummaryTr: "Test",
        extractedMasses: [],
        initiationHotspots: [makeEntity("hs-1", donorLayers)]
      };

      const syntheticFallbackLayers = donorLayers.map((l) => ({
        ...l,
        temp2mC: 14.0,
        capeJkg: 80,
        freezingLevelM: null,
        levels: []
      }));
      const polledIntel: RadarSystemIntelligencePayload = {
        ...bundleIntel,
        generatedAtIso: "2026-12-10T12:12:00.000Z",
        initiationHotspots: [makeEntity("hs-1", syntheticFallbackLayers)]
      };

      const merged = mergeRadarSystemIntel(bundleIntel, polledIntel, undefined, undefined, "TR-16");
      expect(merged).not.toBeNull();
      const mergedLayer0 = merged!.initiationHotspots[0].coupledLayers[0];
      expect(mergedLayer0.temp2mC).toBe(3.4);
      expect(mergedLayer0.capeJkg).toBe(740);
      expect(mergedLayer0.freezingLevelM).toBe(1480);
      expect(mergedLayer0.levels.length).toBe(donorLayers[0].levels.length);

      // isPolledCoordCompatible rejects Uludağ (1850 m) vs Bursa Merkez (100 m) inside TR-16
      expect(
        isPolledCoordCompatible(
          { targetLat: 40.1885, targetLon: 29.061, provinceCode: "TR-16" },
          40.0706,
          29.2214,
          "TR-16",
          1850,
          100
        )
      ).toBe(false);
      // Accepts compatible TR-16 coord & elevation
      expect(
        isPolledCoordCompatible(
          { targetLat: 40.1885, targetLon: 29.061, provinceCode: "TR-16" },
          40.195,
          29.065,
          "TR-16",
          110,
          100
        )
      ).toBe(true);

      // syncLocationToBrowserUrlAndCookie: preserve lab* on same-location rewrite, strip on city switch
      const replaceCalls: string[] = [];
      let currentSearch =
        "?lat=40.1885&lon=29.0610&name=Bursa&elev=100&labHour=2026-12-10T15%3A00&labSource=radar&labMass=m1&labLayer=850";
      vi.stubGlobal("window", {
        location: {
          pathname: "/lab",
          get search() {
            return currentSearch;
          },
          hash: ""
        },
        history: {
          state: null,
          replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
            const s = String(url ?? "");
            replaceCalls.push(s);
            const qIdx = s.indexOf("?");
            currentSearch = qIdx >= 0 ? s.slice(qIdx) : "";
          }
        },
        localStorage: { setItem: vi.fn() }
      });
      vi.stubGlobal("document", { cookie: "" });

      syncLocationToBrowserUrlAndCookie({
        id: "bursa-tr",
        name: "Bursa",
        provinceCode: "TR-16",
        country: "Türkiye",
        countryCode: "TR",
        lat: 40.1885,
        lon: 29.061,
        elevation: 100
      });
      expect(replaceCalls[0]).toContain("labHour=");
      expect(replaceCalls[0]).toContain("labSource=radar");
      expect(replaceCalls[0]).toContain("labMass=m1");
      expect(replaceCalls[0]).toContain("labLayer=850");

      syncLocationToBrowserUrlAndCookie({
        id: "istanbul-tr",
        name: "İstanbul",
        provinceCode: "TR-34",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0082,
        lon: 28.9784,
        elevation: 40
      });
      expect(replaceCalls[1]).not.toContain("labHour=");
      expect(replaceCalls[1]).not.toContain("labSource=");
      expect(replaceCalls[1]).not.toContain("labMass=");
      expect(replaceCalls[1]).not.toContain("labLayer=");

      // RED-05 strict runtime import signature for lib/radar-intel-ui.ts
      const intelUiRuntime = extractRuntimeImportsAst(path.join(REPO_ROOT, "lib/radar-intel-ui.ts")).sort();
      expect(intelUiRuntime).toEqual([
        "./location-url",
        "./radar-palette",
        "./weather-client"
      ]);
    });
  });

  describe("9. BUG-13, BUG-14, BUG-15 — CapeLabView resolveLabHourIndex & LiveRadarMap/WorldView structural regressions", () => {
    it("BUG-15: resolveLabHourIndex maps 2026-12-10T12:00:00Z to 15:00 with utcOffsetSeconds=10800 regardless of host TZ", () => {
      const hourly = [
        { time: "2026-12-10T12:00" },
        { time: "2026-12-10T13:00" },
        { time: "2026-12-10T14:00" },
        { time: "2026-12-10T15:00" },
        { time: "2026-12-10T16:00" }
      ];
      expect(resolveLabHourIndex(hourly, "2026-12-10T12:00:00Z", 10800)).toBe(3);
      expect(resolveLabHourIndex(hourly, "2026-12-10T15:00:00+03:00", 10800)).toBe(3);
      expect(resolveLabHourIndex(hourly, "2026-12-10T14:00", 10800)).toBe(2);
    });

    it("BUG-13 & BUG-14: verifies LiveRadarMap & WorldView regressions + RED-05 isolation + 11 SHA-256 frozen files", () => {
      const liveRadarSrc = fs.readFileSync(
        path.join(REPO_ROOT, "components/LiveRadarMap.tsx"),
        "utf8"
      );
      const worldViewSrc = fs.readFileSync(
        path.join(REPO_ROOT, "components/WorldView.tsx"),
        "utf8"
      );

      // BUG-13 LiveRadarMap invariants
      expect(liveRadarSrc).toContain('qs.set("elev", String(reqElev))');
      expect(liveRadarSrc).toContain("`${bursaBaseEndpoint}&${qs.toString()}`");
      expect(liveRadarSrc).toContain("setRadar(null);");
      expect(liveRadarSrc).toContain("hoveredWarningId");
      expect(liveRadarSrc).toContain("selectedWarningId ?? hoveredWarningId");
      expect(liveRadarSrc).toContain("onBursaWarningsPolled");
      expect(liveRadarSrc).toContain("visibleHotspotIdSet");
      expect(liveRadarSrc).toContain("isPolledCoordCompatible");

      // BUG-14 WorldView invariants
      expect(worldViewSrc).toContain("handleBursaWarningsPolled");
      expect(worldViewSrc).toContain("isPolledCoordCompatible");
      expect(worldViewSrc).toMatch(/if \(masses\.length > 0\) return \{ kind: "mass", item: masses\[0\] \}/);
      expect(worldViewSrc).toContain("isGenericCorridor");

      // RED-05 component isolation
      const forbidden = [
        "node:",
        "bursa-brain-weights",
        "bursa-brain-engine",
        "bursa-radar-adaptive",
        "bursa-radar-adaptive-store",
        "bursa-radar-2d",
        "radar-multi-brain",
        "radar-system-analyzer",
        "lib/weather"
      ];
      for (const comp of ["components/LiveRadarMap.tsx", "components/WorldView.tsx", "components/CapeLabView.tsx"]) {
        const specs = extractRuntimeImportsAst(path.join(REPO_ROOT, comp));
        for (const spec of specs) {
          for (const bad of forbidden) {
            if (bad === "lib/weather") {
              expect(/(?:^|\/)lib\/weather(?:\.ts)?$/.test(spec)).toBe(false);
            } else {
              expect(spec).not.toContain(bad);
            }
          }
        }
      }

      // 11 SHA-256 frozen files
      const immutability = verifyBursaImmutabilityManifest(REPO_ROOT);
      expect(immutability.ok).toBe(true);
      expect(immutability.checkedCount).toBe(11);
    });
  });
});
