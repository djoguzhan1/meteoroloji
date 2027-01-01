import { describe, expect, it } from "vitest";
import { reanchorWeatherBundleToNow } from "../lib/forecast-resilience";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  buildCoupledAtmosphericLayerSnapshots,
  decomposeRadarGridObjects,
  evaluateMultiBrainRadarSystem,
  slippyPixelToLatLon,
  synthesizeInitiationHotspots,
  type MultiBrainHourlyInput
} from "../lib/radar-multi-brain";
import { analyzeRadarSystemIntelligence } from "../lib/radar-system-analyzer";
import type {
  HourlyPoint,
  RadarExtractedMass,
  SoundingLevel,
  WeatherBundle
} from "../lib/weather-types";

function makeCanonicalSounding(rhMid = 75): SoundingLevel[] {
  return CANONICAL_PRESSURE_LEVELS_11P.map((p) => {
    const altM = Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.1903)));
    const temp = Number((6 - ((altM - 1450) / 1000) * 6.2).toFixed(1));
    const rh = p <= 700 && p >= 500 ? rhMid : 78;
    const dp = Number((temp - (100 - rh) / 5).toFixed(1));
    return {
      pressure: p,
      altitudeM: altM,
      temperature: temp,
      dewPoint: dp,
      humidity: rh,
      windSpeedKt: 22,
      windDirection: 270
    };
  });
}

function makeHourly(count = 6, startIso = "2026-12-10T10:00:00Z"): MultiBrainHourlyInput[] {
  const baseMs = Date.parse(startIso);
  const out: MultiBrainHourlyInput[] = [];
  for (let i = 0; i < count; i++) {
    const iso = new Date(baseMs + i * 3600_000).toISOString().slice(0, 16);
    out.push({
      time: iso,
      hourLabel: iso.slice(11, 16),
      temperature: 17,
      humidity: 76,
      dewPoint: 12.8,
      wetBulbC: 14.5,
      pressure: 1011,
      windSpeed: 18,
      windGusts: 28,
      windDirection: 270,
      precipitation: 0.2,
      cape: 320,
      cin: -25,
      liftedIndex: -1.2,
      solarElevationDeg: 25,
      verticalVelocity700Ms: 0.22
    });
  }
  return out;
}

describe("Gate 2 Challenger Regression Probes", () => {
  it("wraps antimeridian longitudes into [-180, 180] in slippyPixelToLatLon", () => {
    const eastCross = slippyPixelToLatLon(600, 256, 127, 60, 7, 512);
    expect(eastCross.lon).toBeGreaterThanOrEqual(-180);
    expect(eastCross.lon).toBeLessThanOrEqual(180);

    const westCross = slippyPixelToLatLon(200, 256, -1, 60, 7, 512);
    expect(westCross.lon).toBeGreaterThanOrEqual(-180);
    expect(westCross.lon).toBeLessThanOrEqual(180);
  });

  it("computes consistent upwind mass proximity across the antimeridian in synthesizeInitiationHotspots", () => {
    const hourly = makeHourly(4);
    const soundings = Array.from({ length: 4 }, () => makeCanonicalSounding());
    const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
      hourly,
      hourlySoundings: soundings,
      elevationM: 5,
      maxHours: 4
    });

    const makeMass = (centroidLon: number): RadarExtractedMass => ({
      id: "mass-1",
      labelTr: "Test",
      regime: "MIXED_TRANSITION",
      centroidLat: 10,
      centroidLon,
      areaKm2: 120,
      majorAxisKm: 14,
      minorAxisKm: 10,
      aspectRatio: 1.4,
      orientationDeg: 90,
      meanDbz: 32,
      peakDbz: 40,
      echotopProxyKm: 8,
      growthDbzPerMin: 0.05,
      steeringSpeedKmh: 40,
      steeringToDeg: 90,
      stage: "MATURE",
      peakProjectedDbz: 42,
      peakAtMin: 30,
      dissipationMinutes: 120,
      dissipationReasonCode: "DRY_ENTRAINMENT",
      dissipationReasonTr: "test",
      waypoints: [],
      brainVotes: [],
      coupledLayers
    });

    const hsAnti = synthesizeInitiationHotspots({
      provinceCode: "GLOBAL",
      targetLat: 10,
      targetLon: 179.9,
      targetElevationM: 5,
      targetNameTr: "Antimeridian",
      regime: "MIXED_TRANSITION",
      coupledLayers,
      hourly,
      hourlySoundings: soundings,
      extractedMasses: [makeMass(179.95)],
      radarBacked: true,
      opticalSpeedKmh: 40,
      opticalFromDeg: 270,
      steeringFromDeg: 270,
      steeringToDeg: 90,
      pressureDelta3hHpa: 0,
      marmaraSstC: null,
      westBlackSeaSstC: null,
      seaOrLakeTempC: null,
      dekActive: false
    });

    const hsShifted = synthesizeInitiationHotspots({
      provinceCode: "GLOBAL",
      targetLat: 10,
      targetLon: 79.9,
      targetElevationM: 5,
      targetNameTr: "Shifted",
      regime: "MIXED_TRANSITION",
      coupledLayers,
      hourly,
      hourlySoundings: soundings,
      extractedMasses: [makeMass(79.95)],
      radarBacked: true,
      opticalSpeedKmh: 40,
      opticalFromDeg: 270,
      steeringFromDeg: 270,
      steeringToDeg: 90,
      pressureDelta3hHpa: 0,
      marmaraSstC: null,
      westBlackSeaSstC: null,
      seaOrLakeTempC: null,
      dekActive: false
    });

    const dwAnti = hsAnti.find((h) => h.id === "hotspot-sector-downwind-25");
    const dwShifted = hsShifted.find((h) => h.id === "hotspot-sector-downwind-25");
    expect(dwAnti).toBeDefined();
    expect(dwShifted).toBeDefined();
    expect(dwAnti!.initiationConfidencePct).toBe(dwShifted!.initiationConfidencePct);
  });

  it("ignores non-finite Infinity pixels and avoids artificial border gradients on uniform grids", () => {
    const gMixedInf = new Float32Array(16 * 16).fill(0);
    gMixedInf[2 * 16 + 2] = 45;
    gMixedInf[2 * 16 + 3] = Number.POSITIVE_INFINITY;
    gMixedInf[3 * 16 + 2] = 42;
    gMixedInf[3 * 16 + 3] = 40;

    const resInf = decomposeRadarGridObjects({
      currGrid: gMixedInf,
      width: 16,
      height: 16,
      originTx: 74,
      originTy: 48
    });
    for (const obj of resInf) {
      expect(Number.isFinite(obj.centroidLat)).toBe(true);
      expect(Number.isFinite(obj.centroidLon)).toBe(true);
      expect(Number.isFinite(obj.peakDbz)).toBe(true);
      expect(Number.isFinite(obj.rankScore)).toBe(true);
    }

    const gUniform = new Float32Array(128 * 128).fill(20);
    const resUniform = decomposeRadarGridObjects({
      currGrid: gUniform,
      width: 128,
      height: 128,
      originTx: 73,
      originTy: 47
    });
    expect(resUniform.length).toBe(1);
    expect(resUniform[0].gradientSharpnessDbzPerKm).toBe(0);
  });

  it("does not throw when evaluateMultiBrainRadarSystem receives empty hourly with active radar grid", () => {
    const gCell = new Float32Array(64 * 64).fill(0);
    for (let y = 20; y < 30; y++) {
      for (let x = 20; x < 30; x++) {
        gCell[y * 64 + x] = 42;
      }
    }

    expect(() =>
      evaluateMultiBrainRadarSystem({
        provinceCode: "TR-34",
        targetLat: 41.01,
        targetLon: 28.97,
        targetElevationM: 40,
        radarBacked: true,
        currGrid: gCell,
        gridWidth: 64,
        gridHeight: 64,
        originTx: 74,
        originTy: 47,
        hourly: [],
        hourlySoundings: []
      })
    ).not.toThrow();
  });

  it("clamps out-of-bounds coupledHourIdx when coupledHourIso is missing and updates summaryTr on >90m expiration", () => {
    const baseFetchIso = "2026-12-10T10:30:00Z";
    const baseFetchMs = Date.parse(baseFetchIso);
    const hourly = makeHourly(12, "2026-12-10T10:00:00Z").map((h, idx) => ({
      ...h,
      temperature: 22,
      humidity: 88,
      dewPoint: 20,
      wetBulbC: 20.5,
      cape: 1200,
      cin: -10,
      liftedIndex: -4.2,
      verticalVelocity700Ms: 0.4,
      dayLabel: "Bugün",
      apparentTemperature: 22,
      windSpeed: h.windSpeed,
      windGusts: h.windGusts ?? 25,
      cloudCover: 60,
      visibilityKm: 10,
      uvIndex: 2,
      precipProbability: 70,
      precipConsensus: { agreeingModels: 5, totalModels: 8, minMm: 0, medianMm: 0.5, maxMm: 2 },
      precipType: "rain" as const,
      precipPhase: "rain" as const,
      weatherCode: 61,
      condition: "Yağmur",
      rainAccum: idx * 0.5,
      snowAccum: 0,
      isDay: true,
      isStorm: false
    })) as unknown as HourlyPoint[];
    const soundings = Array.from({ length: 12 }, () => makeCanonicalSounding(85));
    const gCell = new Float32Array(64 * 64).fill(0);
    for (let y = 25; y < 35; y++) {
      for (let x = 25; x < 35; x++) {
        gCell[y * 64 + x] = 38;
      }
    }

    const intel = analyzeRadarSystemIntelligence({
      generatedAtIso: baseFetchIso,
      provinceCode: "TR-34",
      targetLat: 41.0082,
      targetLon: 28.9784,
      targetElevationM: 100,
      radarBacked: true,
      currGrid: gCell,
      gridWidth: 64,
      gridHeight: 64,
      originTx: 74,
      originTy: 48,
      opticalAdvectionSpeedKmH: 25,
      opticalAdvectionFromDeg: 240,
      hourly,
      hourlySoundings: soundings
    });

    const mutatedIntel = structuredClone(intel);
    if (mutatedIntel.extractedMasses[0]) {
      for (const wp of mutatedIntel.extractedMasses[0].waypoints) {
        wp.coupledHourIso = "";
        wp.coupledHourIdx = 99;
      }
    }

    const baseBundle = {
      location: {
        id: "istanbul-tr",
        name: "İstanbul",
        provinceCode: "TR-34",
        country: "Türkiye",
        lat: 41.0082,
        lon: 28.9784,
        elevation: 100,
        timezone: "UTC"
      },
      source: "hybrid-nwp",
      fetchedAt: baseFetchIso,
      timezone: "UTC",
      utcOffsetSeconds: 0,
      freshness: {
        status: "live",
        sourceTier: "live",
        fetchedAt: baseFetchIso,
        cachedAtMs: baseFetchMs,
        ageSeconds: 0
      },
      current: {
        time: "2026-12-10T10:30",
        temperature: 17,
        apparentTemperature: 17,
        humidity: 76,
        dewPoint: 12.8,
        pressure: 1011,
        pressureDelta3h: 0,
        pressureTrend: "sabit",
        pressureTrendDetail: "Sabit",
        windSpeed: 18,
        windGusts: 28,
        windDirection: 270,
        beaufort: { scale: 3, label: "Hafif" },
        cloudCover: 60,
        visibilityKm: 10,
        uvIndex: 2,
        uvLabel: "Düşük",
        precipitation: 0.2,
        precipProbability: 70,
        precipType: "rain",
        precipPhase: "rain",
        weatherCode: 61,
        condition: "Yağmur",
        isStorm: false,
        stormScore: 20,
        isDay: true,
        solarElevationDeg: 25,
        daylight: "Gündüz",
        sunrise: "07:30",
        sunset: "17:30"
      },
      hourly,
      daily: [
        {
          date: "2026-12-10",
          dayName: "Bugün",
          tempMax: 18,
          tempMin: 12,
          precipSum: 4,
          precipProbabilityMax: 70,
          windSpeedMax: 25,
          windGustsMax: 35,
          weatherCode: 61,
          condition: "Yağmur",
          sunrise: "07:30",
          sunset: "17:30",
          uvIndexMax: 2
        }
      ],
      sounding: soundings[0],
      hourlySoundings: soundings,
      storm: {
        score: 20,
        level: "calm",
        label: "Sakin",
        color: "#10b981",
        lightningProbPct: 10,
        hailRisk: "Yok",
        flashFloodRisk: "Yok",
        expectedPeakGustP50: 25,
        expectedPeakGustP90: 35,
        components: { convective: 20, wind: 20, rainfall: 20, synoptic: 20 },
        nextWindow: null,
        drivers: []
      },
      radarSystemIntel: mutatedIntel,
      hybrid: {
        confidencePct: 85,
        activeModels: ["ecmwfIfs", "icon"],
        modelCount: 2,
        degradedModels: [],
        biasApplied: false,
        stationVerification: "verified"
      }
    } as unknown as WeatherBundle;

    const re30 = reanchorWeatherBundleToNow(baseBundle, baseFetchMs + 30 * 60_000);
    const wp0 = re30.radarSystemIntel?.extractedMasses[0]?.waypoints[0];
    expect(wp0).toBeDefined();
    expect(wp0!.coupledHourIdx).toBeGreaterThanOrEqual(0);
    expect(wp0!.coupledHourIdx).toBeLessThan(re30.hourly.length);
    expect(wp0!.coupledHourIso.length).toBeGreaterThan(0);

    const re95 = reanchorWeatherBundleToNow(baseBundle, baseFetchMs + 95 * 60_000);
    expect(re95.radarSystemIntel?.systemRegime).toBe("CLEAR_MONITORING");
    expect(re95.radarSystemIntel?.extractedMasses).toHaveLength(0);
    expect(re95.radarSystemIntel?.initiationHotspots).toHaveLength(0);
    expect(re95.radarSystemIntel?.decompositionSummaryTr).not.toMatch(/1 aktif kütle/);
  });
});
