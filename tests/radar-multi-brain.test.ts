import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as getRadarRoute } from "../app/api/radar/route";
import {
  projectPointTo2x2RadarGrid,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import { reanchorWeatherBundleToNow } from "../lib/forecast-resilience";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  classifyRadarSystemRegime,
  computeAboveGroundSteeringWind,
  decomposeRadarGridObjects,
  evaluateMultiBrainRadarSystem,
  filterAboveGroundSoundingLevels,
  integrateMassLifecycle,
  type MultiBrainHourlyInput
} from "../lib/radar-multi-brain";
import {
  analyzeRadarSystemIntelligence,
  buildCoupledLayerSnapshots,
  resetLocalRadarPatchCacheForTests
} from "../lib/radar-system-analyzer";
import type {
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  RadarSystemIntelligencePayload,
  SoundingLevel,
  WeatherBundle
} from "../lib/weather-types";

const BURSA_LEAK_RE =
  /Bursa|Osmangazi|Mudanya|Uludağ|Uludag|Nilüfer|Nilufer|Yıldırım|Yildirim|İnegöl|Inegol|Gemlik|Karacabey|Mezitler|Büyükorhan|Buyukorhan|WMO\s*17116|\b17116\b|\bLTBR\b/i;

function paintEllipseDbz(
  grid: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angleDeg: number,
  peakDbz: number,
  edgeDbz: number
): void {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const bound = Math.ceil(Math.max(rx, ry)) + 2;
  const x0 = Math.max(0, Math.floor(cx - bound));
  const x1 = Math.min(width - 1, Math.ceil(cx + bound));
  const y0 = Math.max(0, Math.floor(cy - bound));
  const y1 = Math.min(height - 1, Math.ceil(cy + bound));

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      const normSq = (u * u) / (rx * rx) + (v * v) / (ry * ry);
      if (normSq <= 1) {
        const val = peakDbz - (peakDbz - edgeDbz) * Math.sqrt(normSq);
        const idx = y * width + x;
        if (val > grid[idx]) grid[idx] = val;
      }
    }
  }
}

function make11LevelSoundings(opts: {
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
    temp2mC = 18,
    temp850C = 8,
    temp700C = -2,
    temp500C = -18,
    rhLowPct = 82,
    rhMidPct = 72,
    windLowKt = 14,
    windMidKt = 24,
    windHighKt = 38,
    windDirLowDeg = 240,
    windDirMidDeg = 255,
    windDirHighDeg = 265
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

  const out: SoundingLevel[][] = [];
  for (let h = 0; h < hours; h++) {
    const levels: SoundingLevel[] = CANONICAL_PRESSURE_LEVELS_11P.map((p) => {
      let temp: number;
      if (p >= 850) {
        const frac = (1000 - p) / 150;
        temp = temp2mC + (temp850C - temp2mC) * frac;
      } else if (p >= 700) {
        const frac = (850 - p) / 150;
        temp = temp850C + (temp700C - temp850C) * frac;
      } else if (p >= 500) {
        const frac = (700 - p) / 200;
        temp = temp700C + (temp500C - temp700C) * frac;
      } else {
        const frac = (500 - p) / 200;
        temp = temp500C - 26 * frac;
      }

      const rh = p >= 800 ? rhLowPct : rhMidPct;
      const alpha = Math.log(Math.max(5, rh) / 100) + (17.67 * temp) / (243.5 + temp);
      const td = (243.5 * alpha) / (17.67 - alpha);

      const spd =
        p >= 850 ? windLowKt : p >= 700 ? windMidKt : windHighKt;
      const dir =
        p >= 850 ? windDirLowDeg : p >= 700 ? windDirMidDeg : windDirHighDeg;

      return {
        pressure: p,
        altitudeM: altMap[p] ?? 1500,
        temperature: Number(temp.toFixed(1)),
        dewPoint: Number(td.toFixed(1)),
        humidity: Math.round(rh),
        windSpeedKt: spd,
        windDirection: dir
      };
    });
    out.push(levels);
  }
  return out;
}

function makeMultiBrainHourly(opts: {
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
    temp2mC = 18,
    rhPct = 82,
    dewPointC,
    wetBulbC,
    pressureHpa = 1010,
    windSpeedKmh = 20,
    windDirectionDeg = 250,
    cape = 120,
    cin = -15,
    liftedIndex = 1.2,
    w700Ms = 0.08,
    solarElevationDeg = 25,
    precipMmHr = 0
  } = opts;

  const baseMs = Date.parse(startIsoUtc);
  const out: MultiBrainHourlyInput[] = [];
  for (let h = 0; h < hours; h++) {
    const iso = new Date(baseMs + h * 3_600_000).toISOString().slice(0, 16);
    out.push({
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
    });
  }
  return out;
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
    temp2mC = 16,
    rhPct = 78,
    pressureHpa = 1012,
    w700Ms = 0.34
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
      wetBulbC: temp2mC - 2.2,
      humidity: rhPct,
      dewPoint: temp2mC - 3.5,
      pressure: pressureHpa,
      windSpeed: 22,
      windGusts: 36,
      windDirection: 250,
      cloudCover: 75,
      visibilityKm: 10,
      uvIndex: 1,
      precipitation: 1.2,
      precipProbability: 70,
      precipConsensus: {
        agreeingModels: 6,
        totalModels: 8,
        minMm: 0.4,
        medianMm: 1.2,
        maxMm: 2.5
      },
      precipType: "rain",
      precipPhase: "rain",
      rainAccum: Number(((i + 1) * 1.2).toFixed(1)),
      snowAccum: 0,
      weatherCode: 61,
      condition: "Hafif Yağmur",
      isStorm: false,
      solarElevationDeg: 18,
      daylight: 0.5,
      cape: 420,
      cin: -12,
      liftedIndex: -1.5,
      freezingLevelM: 2200,
      temp850hPa: 5,
      verticalVelocity700Ms: w700Ms
    };
  });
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

function makeSampleBundleForReanchor(
  loc: GeoLocation,
  intel: RadarSystemIntelligencePayload,
  generatedAtIso: string
): WeatherBundle {
  const hourly = makeFullHourlyPoints({
    hours: 8,
    startLocalIso: "2026-12-10T15:00",
    w700Ms: 0.42
  });
  const hourlySoundings = make11LevelSoundings({ hours: 8 });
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
      pressureDelta3h: -1.2,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Düşüş eğilimi",
      windSpeed: hourly[0].windSpeed,
      windGusts: hourly[0].windGusts,
      windDirection: hourly[0].windDirection,
      beaufort: { scale: 4, label: "Orta" },
      cloudCover: 75,
      visibilityKm: 10,
      uvIndex: 1,
      uvLabel: "Düşük",
      precipitation: hourly[0].precipitation,
      precipProbability: 70,
      precipConsensus: hourly[0].precipConsensus,
      precipType: "rain",
      precipPhase: "rain",
      weatherCode: 61,
      condition: "Hafif Yağmur",
      isStorm: false,
      isDay: true,
      solarElevationDeg: 18,
      daylight: 0.5,
      sunrise: "08:05",
      sunset: "17:38",
      temp850hPa: 5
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
        tempMax: 18,
        tempMin: 11,
        weatherCode: 61,
        condition: "Hafif Yağmur",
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
    nativeConvective: { cape: 420, cin: -12, liftedIndex: -1.5, freezingLevelM: 2200 },
    snowAndLightning: {
      referenceElevationM: loc.elevation ?? 40,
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
      tempSpreadC: 0.9,
      pressureSpreadHpa: 1.0,
      currentBreakdown: {
        temperature: { ecmwfIfs: 16, ecmwfAifs: 16, icon: 16, ukmo: 16, gfs: 16 },
        pressure: { ecmwfIfs: 1012, ecmwfAifs: 1012, icon: 1012, ukmo: 1012, gfs: 1012 },
        windSpeed: { ecmwfIfs: 22, ecmwfAifs: 22, icon: 22, ukmo: 22, gfs: 22 },
        temp850hPa: { ecmwfIfs: 5, ecmwfAifs: 5, icon: 5, ukmo: 5, gfs: 5 },
        precipitation: { ecmwfIfs: 1.2, ecmwfAifs: 1.2, icon: 1.2, ukmo: 1.2, gfs: 1.2 }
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

describe("SPEC §8 — Multi-Brain Radar System Decomposition, Lifecycle & TR-16 Isolation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetLocalRadarPatchCacheForTests();
  });

  describe("1. System Regime Decomposition Accuracy", () => {
    const quad = selectBursa2x2RadarTileQuad(270);
    const width = 1024;
    const height = 1024;
    const projCenter = projectPointTo2x2RadarGrid(
      40.2308,
      29.0133,
      quad.originTx,
      quad.originTy
    );

    it("1a. Classifies elongated 28–36 dBZ band with pressureDelta3h=-2.2 hPa & 32 kt shear as SYNOPTIC_FRONTAL_BAND", () => {
      const grid = new Float32Array(width * height);
      paintEllipseDbz(grid, width, height, projCenter.px, projCenter.py, 115, 11, 25, 35, 28);

      const soundings = make11LevelSoundings({
        temp2mC: 15,
        temp850C: 6,
        temp700C: -3,
        temp500C: -19,
        windLowKt: 10,
        windMidKt: 24,
        windHighKt: 40,
        windDirLowDeg: 210,
        windDirMidDeg: 235,
        windDirHighDeg: 245
      });
      const hourly = makeMultiBrainHourly({
        temp2mC: 15,
        rhPct: 80,
        windSpeedKmh: 18,
        windDirectionDeg: 210,
        cape: 120,
        cin: -15,
        liftedIndex: 1.5,
        w700Ms: 0.25
      });

      const res = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-16",
        targetLat: 40.2308,
        targetLon: 29.0133,
        targetElevationM: 100,
        radarBacked: true,
        currGrid: grid,
        gridWidth: width,
        gridHeight: height,
        originTx: quad.originTx,
        originTy: quad.originTy,
        opticalAdvectionSpeedKmH: 38,
        opticalAdvectionFromDeg: 245,
        pressureDelta3hHpa: -2.2,
        hourly,
        hourlySoundings: soundings
      });

      expect(res.extractedMasses.length).toBeGreaterThanOrEqual(1);
      expect(res.extractedMasses[0].aspectRatio).toBeGreaterThanOrEqual(2.6);
      expect(res.extractedMasses[0].areaKm2).toBeGreaterThanOrEqual(750);
      expect(res.extractedMasses[0].peakDbz).toBeLessThan(38);
      expect(res.systemRegime).toBe("SYNOPTIC_FRONTAL_BAND");
    });

    it("1b. Classifies broad 22–32 dBZ shield with CAPE=40 J/kg as STRATIFORM_SHIELD", () => {
      const grid = new Float32Array(width * height);
      paintEllipseDbz(grid, width, height, projCenter.px, projCenter.py, 46, 42, 0, 31, 22);

      const soundings = make11LevelSoundings({
        temp2mC: 12,
        temp850C: 5,
        temp700C: -3,
        temp500C: -17,
        windLowKt: 12,
        windMidKt: 16,
        windHighKt: 22,
        windDirLowDeg: 250,
        windDirMidDeg: 255,
        windDirHighDeg: 260
      });
      const hourly = makeMultiBrainHourly({
        temp2mC: 12,
        rhPct: 86,
        cape: 40,
        cin: -25,
        liftedIndex: 3.0,
        w700Ms: 0.04
      });

      const res = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-34",
        targetLat: 41.0082,
        targetLon: 28.9784,
        targetElevationM: 39,
        radarBacked: true,
        currGrid: grid,
        gridWidth: width,
        gridHeight: height,
        originTx: quad.originTx,
        originTy: quad.originTy,
        opticalAdvectionSpeedKmH: 24,
        opticalAdvectionFromDeg: 255,
        pressureDelta3hHpa: -0.2,
        hourly,
        hourlySoundings: soundings
      });

      expect(res.extractedMasses.length).toBeGreaterThanOrEqual(1);
      expect(res.extractedMasses[0].areaKm2).toBeGreaterThanOrEqual(900);
      expect(res.extractedMasses[0].peakDbz).toBeLessThan(38);
      expect(res.systemRegime).toBe("STRATIFORM_SHIELD");
    });

    it("1c. Classifies compact 48–54 dBZ high-gradient core with CAPE=1400 & LI=-4.5 as CONVECTIVE_CELLULAR, and elongated high-shear high-CAPE band as SQUALL_LINE_BOW", () => {
      // Compact convective cell
      const cellGrid = new Float32Array(width * height);
      paintEllipseDbz(cellGrid, width, height, projCenter.px, projCenter.py, 9, 8, 10, 53, 46);

      const convSoundings = make11LevelSoundings({
        temp2mC: 27,
        temp850C: 14,
        temp700C: 1,
        temp500C: -18,
        rhLowPct: 80,
        rhMidPct: 68,
        windLowKt: 12,
        windMidKt: 26,
        windHighKt: 44,
        windDirLowDeg: 190,
        windDirMidDeg: 230,
        windDirHighDeg: 255
      });
      const convHourly = makeMultiBrainHourly({
        temp2mC: 27,
        rhPct: 76,
        cape: 1400,
        cin: -10,
        liftedIndex: -4.5,
        w700Ms: 0.4
      });

      const cellRes = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-06",
        targetLat: 39.9334,
        targetLon: 32.8597,
        targetElevationM: 890,
        radarBacked: true,
        currGrid: cellGrid,
        gridWidth: width,
        gridHeight: height,
        originTx: quad.originTx,
        originTy: quad.originTy,
        opticalAdvectionSpeedKmH: 34,
        opticalAdvectionFromDeg: 235,
        hourly: convHourly,
        hourlySoundings: convSoundings
      });

      expect(cellRes.extractedMasses[0].peakDbz).toBeGreaterThanOrEqual(48);
      expect(cellRes.extractedMasses[0].aspectRatio).toBeLessThan(2.5);
      expect(cellRes.systemRegime).toBe("CONVECTIVE_CELLULAR");

      // Elongated high-shear high-CAPE squall line
      const squallGrid = new Float32Array(width * height);
      paintEllipseDbz(squallGrid, width, height, projCenter.px, projCenter.py, 95, 8, 15, 52, 42);

      const squallRes = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-06",
        targetLat: 39.9334,
        targetLon: 32.8597,
        targetElevationM: 890,
        radarBacked: true,
        currGrid: squallGrid,
        gridWidth: width,
        gridHeight: height,
        originTx: quad.originTx,
        originTy: quad.originTy,
        opticalAdvectionSpeedKmH: 48,
        opticalAdvectionFromDeg: 245,
        hourly: convHourly,
        hourlySoundings: convSoundings
      });

      expect(squallRes.extractedMasses[0].aspectRatio).toBeGreaterThanOrEqual(2.5);
      expect(squallRes.extractedMasses[0].peakDbz).toBeGreaterThanOrEqual(44);
      expect(squallRes.systemRegime).toBe("SQUALL_LINE_BOW");
    });

    it("1d. Classifies cold-season T850=-8.5°C, deltaTSst850=15.5°C, Tw=0.2°C as CRYOSPHERE_DEK_BAND", () => {
      const dekGrid = new Float32Array(width * height);
      paintEllipseDbz(dekGrid, width, height, projCenter.px, projCenter.py, 32, 7, 30, 36, 22);

      const dekSoundings = make11LevelSoundings({
        temp2mC: 1.1,
        temp850C: -8.5,
        temp700C: -18.5,
        temp500C: -35.0,
        rhLowPct: 88,
        rhMidPct: 76,
        windLowKt: 18,
        windMidKt: 26,
        windHighKt: 36,
        windDirLowDeg: 25,
        windDirMidDeg: 35,
        windDirHighDeg: 40
      });
      const dekHourly = makeMultiBrainHourly({
        temp2mC: 1.1,
        rhPct: 86,
        wetBulbC: 0.2,
        cape: 160,
        cin: -5,
        liftedIndex: 0.5,
        w700Ms: 0.24,
        windDirectionDeg: 30
      });

      const dekRes = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-16",
        targetLat: 40.2308,
        targetLon: 29.0133,
        targetElevationM: 100,
        radarBacked: true,
        currGrid: dekGrid,
        gridWidth: width,
        gridHeight: height,
        originTx: quad.originTx,
        originTy: quad.originTy,
        opticalAdvectionSpeedKmH: 32,
        opticalAdvectionFromDeg: 30,
        waterBody: {
          marmaraSstC: 7.0, // 7.0 - (-8.5) = 15.5°C
          seaOrLakeTempC: 7.0,
          dekActive: false
        },
        hourly: dekHourly,
        hourlySoundings: dekSoundings
      });

      expect(dekRes.systemRegime).toBe("CRYOSPHERE_DEK_BAND");

      // Direct classifier check with pre-extracted objects as well
      const objects = decomposeRadarGridObjects({
        currGrid: dekGrid,
        width,
        height,
        originTx: quad.originTx,
        originTy: quad.originTy
      });
      expect(
        classifyRadarSystemRegime({
          extractedMasses: objects,
          sounding0: dekSoundings[0],
          surfacePressureHpa: 1010,
          temp2mC: 1.1,
          dewPointC: -1.0,
          wetBulbC: 0.2,
          capeJkg: 160,
          bulkShear06Kt: 22,
          pressureDelta3hHpa: 0,
          elevationM: 100,
          steeringSpeedKmh: 30,
          upslopeVerticalMs: 0.1,
          marmaraSstC: 7.0,
          seaOrLakeTempC: 7.0,
          dekActive: false
        })
      ).toBe("CRYOSPHERE_DEK_BAND");
    });
  });

  describe("2. Initiation Before Echo & Route-to-Dissipation", () => {
    it("2a. Clear sector (0 dBZ) with high BL moisture, CIN=-10, CAPE=950, omega700=+0.42 emits initiationHotspots with w_opt=0/w_steer=1 and DRY_ENTRAINMENT dissipation under RH_700_500=28%", () => {
      const clearGrid = new Float32Array(512 * 512);
      const baseSoundings = make11LevelSoundings({
        hours: 4,
        temp2mC: 24,
        temp850C: 13,
        temp700C: 1,
        temp500C: -17,
        rhLowPct: 90,
        rhMidPct: 28,
        windLowKt: 18,
        windMidKt: 22,
        windHighKt: 28,
        windDirLowDeg: 240,
        windDirMidDeg: 240,
        windDirHighDeg: 240
      });
      // Hour 0 has high BL moisture + CAPE=950 + omega=+0.42; downstream hours 1..3 encounter RH_700_500=28% dry entrainment
      const hourly = [
        ...makeMultiBrainHourly({
          hours: 1,
          startIsoUtc: "2026-12-10T12:00:00Z",
          temp2mC: 24,
          rhPct: 88,
          dewPointC: 21.8,
          pressureHpa: 1014,
          cape: 950,
          cin: -10,
          liftedIndex: -3.2,
          w700Ms: 0.42,
          windSpeedKmh: 22,
          windDirectionDeg: 240
        }),
        ...makeMultiBrainHourly({
          hours: 3,
          startIsoUtc: "2026-12-10T13:00:00Z",
          temp2mC: 24,
          rhPct: 62,
          dewPointC: 16.2,
          pressureHpa: 1014,
          cape: 380,
          cin: -30,
          liftedIndex: -0.5,
          w700Ms: 0.05,
          windSpeedKmh: 22,
          windDirectionDeg: 240
        })
      ];

      const intel = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-06",
        targetLat: 39.9334,
        targetLon: 32.8597,
        targetElevationM: 0,
        targetNameTr: "Ankara",
        radarBacked: false,
        currGrid: clearGrid,
        gridWidth: 512,
        gridHeight: 512,
        opticalAdvectionSpeedKmH: 0,
        opticalAdvectionFromDeg: 0,
        hourly,
        hourlySoundings: baseSoundings
      });

      const expectedSteer = computeAboveGroundSteeringWind({
        levels: baseSoundings[0],
        surfacePressureHpa: 1014,
        surfaceWindSpeedKmh: 22,
        surfaceWindDirectionDeg: 240
      });

      expect(intel.systemRegime).toBe("CLEAR_MONITORING");
      expect(intel.extractedMasses).toEqual([]);
      expect(intel.initiationHotspots.length).toBeGreaterThan(0);

      // Speed must NOT be damped to 70% when radarBacked=false (w_opt=0, w_steer=1)
      expect(intel.steeringSpeedKmh).toBeCloseTo(expectedSteer.speedKmh, 1);

      // Ranked descending by confidence
      for (let i = 1; i < intel.initiationHotspots.length; i++) {
        expect(intel.initiationHotspots[i - 1].initiationConfidencePct).toBeGreaterThanOrEqual(
          intel.initiationHotspots[i].initiationConfidencePct
        );
      }

      const topHotspot = intel.initiationHotspots[0];
      expect(topHotspot.expectedOnsetMin).toBeGreaterThan(0);
      expect(topHotspot.coupledHourIdx).toBeGreaterThanOrEqual(0);
      expect(topHotspot.coupledLayers.length).toBe(4);
      const topLevels = topHotspot.coupledLayers[0].levels.map((l) => l.pressureHpa);
      expect(topLevels).toContain(500);
      expect(topLevels).toContain(1000);
      expect(topLevels.every((p) => p <= topHotspot.coupledLayers[0].surfacePressureHpa)).toBe(true);
      expect(topHotspot.brainVotes).toHaveLength(5);

      const lastWp = topHotspot.waypoints[topHotspot.waypoints.length - 1];
      expect(lastWp.stage).toBe("DISSIPATED");
      expect(topHotspot.dissipationMinutes).not.toBeNull();
      expect(topHotspot.dissipationReasonCode).toBe("DRY_ENTRAINMENT");
    });

    it("2b. Strong Lodos lee descent over Bursa plain triggers OROGRAPHIC_RAIN_SHADOW dissipation", () => {
      const soundings = make11LevelSoundings({
        temp2mC: 16,
        temp850C: 7,
        temp700C: -2,
        temp500C: -17,
        rhLowPct: 72,
        rhMidPct: 72,
        windLowKt: 15,
        windMidKt: 16,
        windHighKt: 18,
        windDirLowDeg: 185,
        windDirMidDeg: 185,
        windDirHighDeg: 185
      });
      const hourly = makeMultiBrainHourly({
        temp2mC: 16,
        rhPct: 70,
        cape: 60,
        cin: -20,
        liftedIndex: 2.0,
        w700Ms: 0.0,
        windSpeedKmh: 28,
        windDirectionDeg: 185
      });
      const coupledLayers = buildCoupledLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100
      });

      // Bursa plain north of Uludağ under southerly Lodos (185°)
      const lifecycle = integrateMassLifecycle({
        provinceCode: "TR-16",
        pointId: "bursa-osmangazi-tr",
        districtKey: "osmangazi",
        nameTr: "Osmangazi",
        startLat: 40.18,
        startLon: 29.04,
        targetLat: 40.2308,
        targetLon: 29.0133,
        elevationM: 100,
        initialDbz: 17,
        initialGrowthDbzPerMin: 0,
        baseRadiusKm: 6,
        startOffsetMin: 0,
        regime: "STRATIFORM_SHIELD",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 0,
        mode: "mass"
      });

      expect(lifecycle.dissipationReasonCode).toBe("OROGRAPHIC_RAIN_SHADOW");
      expect(lifecycle.dissipationMinutes).not.toBeNull();
      expect(lifecycle.waypoints[lifecycle.waypoints.length - 1]?.stage).toBe("DISSIPATED");
    });

    it("2c. Fast-moving sustained core (>220 km within horizon) terminates cleanly with DOMAIN_EXIT", () => {
      const soundings = make11LevelSoundings({
        temp2mC: 20,
        temp850C: 11,
        temp700C: 0,
        temp500C: -17,
        rhLowPct: 92,
        rhMidPct: 90,
        windLowKt: 60,
        windMidKt: 72,
        windHighKt: 82,
        windDirLowDeg: 250,
        windDirMidDeg: 255,
        windDirHighDeg: 260
      });
      const hourly = makeMultiBrainHourly({
        temp2mC: 20,
        rhPct: 90,
        cape: 1100,
        cin: -5,
        liftedIndex: -3.5,
        w700Ms: 0.35,
        windSpeedKmh: 55,
        windDirectionDeg: 250
      });
      const coupledLayers = buildCoupledLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 50
      });

      const lifecycle = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "mass-fast",
        nameTr: "Hızlı Cephe Kütlesi",
        startLat: 41.0,
        startLon: 29.0,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 50,
        initialDbz: 44,
        initialGrowthDbzPerMin: 0.05,
        baseRadiusKm: 10,
        startOffsetMin: 0,
        regime: "SYNOPTIC_FRONTAL_BAND",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: true,
        opticalSpeedKmh: 120,
        opticalFromDeg: 250,
        mode: "mass"
      });

      expect(lifecycle.dissipationReasonCode).toBe("DOMAIN_EXIT");
      expect(lifecycle.dissipationMinutes).not.toBeNull();
      expect(lifecycle.waypoints[lifecycle.waypoints.length - 1]?.stage).toBe("DISSIPATED");
    });

    it("2d. Stalled radar echo (radarBacked: true && opticalAdvectionSpeedKmH <= 2) uses w_opt=0, w_steer=1 without 62% zero damping, and rising trajectories emit INTENSIFYING waypoints", () => {
      const quad = selectBursa2x2RadarTileQuad(250);
      const width = 1024;
      const height = 1024;
      const proj = projectPointTo2x2RadarGrid(41.0082, 28.9784, quad.originTx, quad.originTy);

      // Paint prevGrid (24 dBZ) and currGrid (30 dBZ) at same pixel -> stalled optical speed <= 2 km/h, positive growth
      const prevGrid = new Float32Array(width * height);
      const currGrid = new Float32Array(width * height);
      paintEllipseDbz(prevGrid, width, height, proj.px, proj.py, 14, 10, 20, 24, 19);
      paintEllipseDbz(currGrid, width, height, proj.px, proj.py, 14, 10, 20, 30, 22);

      const risingSoundings = make11LevelSoundings({
        temp2mC: 25,
        temp850C: 14,
        temp700C: 2,
        temp500C: -18,
        rhLowPct: 88,
        rhMidPct: 84,
        windLowKt: 20,
        windMidKt: 30,
        windHighKt: 42,
        windDirLowDeg: 245,
        windDirMidDeg: 250,
        windDirHighDeg: 255
      });
      const risingHourly = makeMultiBrainHourly({
        temp2mC: 25,
        rhPct: 86,
        dewPointC: 22.5,
        pressureHpa: 1012,
        cape: 1350,
        cin: -5,
        liftedIndex: -4.2,
        w700Ms: 0.45,
        windSpeedKmh: 25,
        windDirectionDeg: 245
      });

      const expectedSteer = computeAboveGroundSteeringWind({
        levels: risingSoundings[0],
        surfacePressureHpa: 1012,
        surfaceWindSpeedKmh: 25,
        surfaceWindDirectionDeg: 245
      });

      const intel = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-34",
        targetLat: 41.0082,
        targetLon: 28.9784,
        targetElevationM: 39,
        targetNameTr: "İstanbul",
        radarBacked: true,
        currGrid,
        prevGrid,
        gridWidth: width,
        gridHeight: height,
        originTx: quad.originTx,
        originTy: quad.originTy,
        opticalAdvectionSpeedKmH: 1.5,
        opticalAdvectionFromDeg: 0,
        hourly: risingHourly,
        hourlySoundings: risingSoundings
      });

      expect(intel.extractedMasses.length).toBeGreaterThanOrEqual(1);
      // w_opt=0, w_steer=1 -> steeringSpeedKmh matches pure upper-air steering (no 62% optical-zero damping)
      expect(intel.steeringSpeedKmh).toBeCloseTo(expectedSteer.speedKmh, 1);
      expect(intel.steeringSpeedKmh).toBeGreaterThan(expectedSteer.speedKmh * 0.8);

      const mass = intel.extractedMasses[0];
      expect(mass.growthDbzPerMin).toBeGreaterThan(0.025);
      expect(mass.waypoints.some((wp) => wp.stage === "INTENSIFYING")).toBe(true);
    });
  });

  describe("3. Subterranean Level Filtering (High-Altitude Station)", () => {
    it("Filters out 1000/950/925/900/850 hPa on Erzurum (1890 m, Psfc ~810 hPa) and computes finite non-zero steering wind", () => {
      const soundings = make11LevelSoundings({
        temp2mC: 4,
        temp850C: 2,
        temp700C: -6,
        temp500C: -22,
        windLowKt: 18,
        windMidKt: 30,
        windHighKt: 45,
        windDirLowDeg: 225,
        windDirMidDeg: 245,
        windDirHighDeg: 260
      });
      const hourly = makeMultiBrainHourly({
        temp2mC: 4,
        rhPct: 84,
        pressureHpa: 1014,
        cape: 380,
        cin: -10,
        liftedIndex: -1.8,
        w700Ms: 0.3
      });

      const snapshots = buildCoupledLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 1890,
        maxHours: 4
      });

      expect(snapshots).toHaveLength(4);
      for (const snap of snapshots) {
        expect(snap.surfacePressureHpa).toBeLessThan(830);
        expect(snap.surfacePressureHpa).toBeGreaterThan(780);
        const pressures = snap.levels.map((l) => l.pressureHpa);
        for (const subP of [1000, 950, 925, 900, 850]) {
          expect(pressures).not.toContain(subP);
        }
        expect(pressures.every((p) => p <= snap.surfacePressureHpa && p >= 300)).toBe(true);
        expect(pressures).toContain(800);
        expect(pressures).toContain(700);
        expect(pressures).toContain(500);
        expect(pressures).toContain(300);
      }

      const psfc = snapshots[0].surfacePressureHpa;
      const aboveGround = filterAboveGroundSoundingLevels(soundings[0], psfc);
      expect(aboveGround.every((l) => l.pressure <= psfc)).toBe(true);

      const steer = computeAboveGroundSteeringWind({
        levels: soundings[0],
        surfacePressureHpa: psfc,
        surfaceWindSpeedKmh: 20,
        surfaceWindDirectionDeg: 225
      });
      expect(Number.isFinite(steer.speedKmh)).toBe(true);
      expect(steer.speedKmh).toBeGreaterThan(20);
      expect(Number.isFinite(steer.fromDeg)).toBe(true);
      expect(Number.isFinite(steer.toDeg)).toBe(true);
      expect(steer.usedPressuresHpa.every((p) => p <= psfc)).toBe(true);
      expect(steer.usedPressuresHpa).not.toContain(850);
    });
  });

  describe("4. Re-anchoring & TR-16 Zero Cross-Province Leakage", () => {
    it("4a. reanchorWeatherBundleToNow preserves verticalVelocity700Ms, shifts coupledHourIdx & offsetMin, ages radarBacked >= 30m, and strips TR-16 leakage", () => {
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

      const soundings = make11LevelSoundings({ hours: 8, rhMidPct: 75 });
      const hourly = makeFullHourlyPoints({ hours: 8, startLocalIso: "2026-12-10T15:00", w700Ms: 0.42 });
      const genIso = "2026-12-10T12:00:00.000Z"; // 15:00 TRT (UTC+3)

      const validIstIntel = evaluateMultiBrainRadarSystem({
        generatedAtIso: genIso,
        provinceCode: "TR-34",
        targetLat: istLoc.lat,
        targetLon: istLoc.lon,
        targetElevationM: 39,
        targetNameTr: "İstanbul",
        radarBacked: true,
        hourly,
        hourlySoundings: soundings
      });
      expect(validIstIntel.initiationHotspots.length).toBeGreaterThan(0);

      // Force predictable onset/waypoints for exact shifting check
      const firstHs = validIstIntel.initiationHotspots[0];
      firstHs.expectedOnsetMin = 45;
      firstHs.dissipationMinutes = 165;
      firstHs.coupledHourIdx = 2;
      firstHs.coupledHourIso = hourly[2].time;
      firstHs.waypoints = [
        {
          offsetMin: 15,
          validAtIso: "2026-12-10T15:15",
          lat: 41.01,
          lon: 28.98,
          projectedDbz: 28,
          projectedRateMmHr: 2.1,
          projectedPhase: "rain",
          corridorRadiusKm: 7,
          stage: "INITIATION",
          coupledHourIdx: 1,
          coupledHourIso: hourly[1].time
        },
        {
          offsetMin: 75,
          validAtIso: "2026-12-10T16:15",
          lat: 41.08,
          lon: 29.09,
          projectedDbz: 36,
          projectedRateMmHr: 6.5,
          projectedPhase: "rain",
          corridorRadiusKm: 11,
          stage: "MATURE",
          coupledHourIdx: 2,
          coupledHourIso: hourly[2].time
        }
      ];

      const bundle = makeSampleBundleForReanchor(istLoc, validIstIntel, genIso);

      // Advance +60 minutes (hourOffset = 1, ageMs = 60 min >= 30m)
      const nowPlus60m = Date.parse("2026-12-10T13:00:00.000Z"); // 16:00 TRT
      const shifted = reanchorWeatherBundleToNow(bundle, nowPlus60m);

      expect(shifted.hourly[0].time).toBe("2026-12-10T16:00");
      expect(shifted.hourly[0].verticalVelocity700Ms).toBe(0.42);
      expect(shifted.radarSystemIntel).toBeDefined();
      expect(shifted.radarSystemIntel?.radarBacked).toBe(false);

      const shiftedHs = shifted.radarSystemIntel!.initiationHotspots[0];
      // Waypoint at offsetMin=15 expired (<0 after -60m), waypoint at 75 -> 15
      expect(shiftedHs.waypoints).toHaveLength(1);
      expect(shiftedHs.waypoints[0].offsetMin).toBe(15);
      expect(shiftedHs.waypoints[0].coupledHourIdx).toBe(1);
      expect(shiftedHs.waypoints[0].coupledHourIso).toBe("2026-12-10T17:00");
      expect(shiftedHs.coupledHourIdx).toBe(1);
      expect(shiftedHs.coupledHourIso).toBe("2026-12-10T17:00");
      expect(shiftedHs.coupledLayers[0].hourIdx).toBe(0);

      // Advance +100 minutes (> 90m expiry) -> clears active masses/hotspots to CLEAR_MONITORING
      const nowPlus100m = Date.parse("2026-12-10T13:40:00.000Z");
      const expired = reanchorWeatherBundleToNow(bundle, nowPlus100m);
      expect(expired.radarSystemIntel?.extractedMasses).toEqual([]);
      expect(expired.radarSystemIntel?.initiationHotspots).toEqual([]);

      // Cross-province contamination guard: TR-16 intel attached to TR-34 bundle must be stripped!
      const poisonedIntel: RadarSystemIntelligencePayload = {
        ...validIstIntel,
        provinceCode: "TR-16"
      };
      const poisonedBundle = makeSampleBundleForReanchor(istLoc, poisonedIntel, genIso);
      const cleaned = reanchorWeatherBundleToNow(poisonedBundle, nowPlus60m);
      expect(cleaned.radarSystemIntel).toBeUndefined();
    });

    it("4b. TR-34 (İstanbul), TR-06 (Ankara), and GLOBAL payloads contain ZERO Bursa names, and GET /api/radar without ?province=TR-16 leaves bursaWarnings undefined", async () => {
      const soundings = make11LevelSoundings({ hours: 4, rhLowPct: 86, rhMidPct: 78 });
      const hourly = makeMultiBrainHourly({
        hours: 4,
        temp2mC: 19,
        rhPct: 86,
        cape: 720,
        cin: -10,
        liftedIndex: -2.6,
        w700Ms: 0.35
      });

      const targets = [
        { provinceCode: "TR-34", lat: 41.0082, lon: 28.9784, elev: 39, nameTr: "İstanbul" },
        { provinceCode: "TR-06", lat: 39.9334, lon: 32.8597, elev: 890, nameTr: "Ankara" },
        { provinceCode: "GLOBAL", lat: 35.6762, lon: 139.6503, elev: 40, nameTr: "Tokyo" }
      ];

      for (const tgt of targets) {
        const intel = analyzeRadarSystemIntelligence({
          provinceCode: tgt.provinceCode,
          targetLat: tgt.lat,
          targetLon: tgt.lon,
          targetElevationM: tgt.elev,
          targetNameTr: tgt.nameTr,
          hourly,
          hourlySoundings: soundings,
          marmaraSstC: 14.5, // even if passed, must be ignored for non-TR-16
          dekActive: false
        });
        expect(intel.provinceCode).toBe(tgt.provinceCode);
        expect(JSON.stringify(intel)).not.toMatch(BURSA_LEAK_RE);
        for (const hs of intel.initiationHotspots) {
          expect(hs.dominantPhenomenon).toBeNull();
        }
      }

      // Mock RainViewer fetch for /api/radar checks (deterministic offline-safe)
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            host: "https://tilecache.rainviewer.com",
            generated: 1765382400,
            radar: {
              past: [
                { time: 1765381800, path: "/v2/radar/1765381800" },
                { time: 1765382400, path: "/v2/radar/1765382400" }
              ],
              nowcast: []
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

      // Bare /api/radar
      const bareRes = await getRadarRoute(new NextRequest("https://atmos.local/api/radar"));
      expect(bareRes.status).toBe(200);
      const bareJson = await bareRes.json();
      expect(bareJson.bursaWarnings).toBeUndefined();
      expect(bareJson.systemIntel).toBeUndefined();

      // /api/radar?lat=41.0082&lon=28.9784 (TR-34 İstanbul)
      const istRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar?lat=41.0082&lon=28.9784")
      );
      expect(istRes.status).toBe(200);
      expect(istRes.headers.get("cache-control")).toContain("no-store");
      const istJson = await istRes.json();
      expect(istJson.bursaWarnings).toBeUndefined();
      expect(istJson.systemIntel).toBeDefined();
      expect(istJson.systemIntel.provinceCode).toBe("TR-34");
      expect(JSON.stringify(istJson.systemIntel)).not.toMatch(BURSA_LEAK_RE);

      // Franken-coordinate guard: single lat without lon -> 400 no-store
      const frankenRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar?lat=41.0082")
      );
      expect(frankenRes.status).toBe(400);
      expect(frankenRes.headers.get("cache-control")).toContain("no-store");
    });
  });
});
