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
import { evaluateBursaBrain7Phenomena } from "../lib/bursa-brain-engine";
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
  buildFallbackSynopticContextForCoord,
  resetLocalRadarPatchCacheForTests
} from "../lib/radar-system-analyzer";
import {
  resetSnapshotStoreForTests,
  saveWeatherSnapshotToDisk
} from "../lib/snapshot-store";
import { resetWeatherRuntimeCachesForTests } from "../lib/weather";
import type {
  BursaRadarWarningPayload,
  BursaRadarWarningSymbol,
  CoupledAtmosphericLayerSnapshot,
  HourlyPoint,
  RadarSystemIntelligencePayload,
  SoundingLevel,
  WeatherBundle
} from "../lib/weather-types";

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
    rhLowPct = 88,
    rhMidPct = 78,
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

function makeHourly(opts: {
  hours?: number;
  startIso?: string;
  temp?: number;
  dewPoint?: number;
  wetBulbC?: number;
  humidity?: number;
  pressure?: number;
  windSpeed?: number;
  windDirection?: number;
  cape?: number;
  cin?: number;
  liftedIndex?: number;
  w700?: number;
  solarElevationDeg?: number;
  temp850hPa?: number;
} = {}): MultiBrainHourlyInput[] {
  const {
    hours = 4,
    startIso = "2026-12-10T12:00",
    temp = 12,
    dewPoint = 10,
    wetBulbC = 10.8,
    humidity = 88,
    pressure = 1014,
    windSpeed = 24,
    windDirection = 10,
    cape = 450,
    cin = -10,
    liftedIndex = -1.5,
    w700 = 0.25,
    solarElevationDeg = 18,
    temp850hPa = 2
  } = opts;
  const baseMs = Date.parse(`${startIso}:00Z`);
  return Array.from({ length: hours }, (_, i) => {
    const iso = new Date(baseMs + i * 3600_000).toISOString().slice(0, 16);
    return {
      time: iso,
      hourLabel: iso.slice(11, 16),
      temperature: temp,
      humidity,
      dewPoint,
      wetBulbC,
      pressure,
      windSpeed,
      windGusts: Math.round(windSpeed * 1.4),
      windDirection,
      precipitation: 0.4,
      cape,
      cin,
      liftedIndex,
      freezingLevelM: temp > 0 ? Math.round(temp * 150) : 0,
      solarElevationDeg,
      verticalVelocity700Ms: w700,
      temp850hPa
    };
  });
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(val);
    }
  }
  return obj;
}

describe("Gate 2 Challenger — Empirical Adversarial Probes", () => {
  beforeEach(() => {
    resetBursaRadarAdaptiveStoreForTests();
    resetBursa2dRadarCacheForTests();
    resetLocalRadarPatchCacheForTests();
    resetSnapshotStoreForTests();
    resetWeatherRuntimeCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // ===========================================================================
  // 1. Marine vs Mountain & Elevation Edges
  // ===========================================================================
  describe("1. Marine vs Mountain & Elevation Edges", () => {
    it("1a. TR-16 sea anchors (marmara-west, gemlik-mouth, mudanya-offshore, 0m) vs Uludag (1850m) vs Erzurum (1890m) vs coastal -5m/0m", () => {
      const soundings = makeSoundings11p({
        temp2mC: 8,
        temp850C: -6,
        temp700C: -16,
        temp500C: -32,
        rhLowPct: 92,
        rhMidPct: 84,
        windLowKt: 24,
        windMidKt: 30,
        windHighKt: 38,
        windDirLowDeg: 10,
        windDirMidDeg: 15,
        windDirHighDeg: 20
      });
      const hourly = makeHourly({
        temp: 8,
        dewPoint: 6.8,
        wetBulbC: 7.2,
        humidity: 92,
        windSpeed: 28,
        windDirection: 10,
        cape: 380,
        w700: 0.25,
        temp850hPa: -6
      });
      const layers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100,
        maxHours: 4
      });

      const hotspots = synthesizeInitiationHotspots({
        provinceCode: "TR-16",
        targetLat: 40.23,
        targetLon: 29.01,
        targetElevationM: 100,
        targetNameTr: "Bursa",
        regime: "CRYOSPHERE_DEK_BAND",
        coupledLayers: layers,
        hourly,
        hourlySoundings: soundings,
        extractedMasses: [],
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 15,
        steeringFromDeg: 15,
        steeringToDeg: 195,
        pressureDelta3hHpa: -2,
        marmaraSstC: 12.5,
        westBlackSeaSstC: 11.5,
        seaOrLakeTempC: 12.5,
        dekActive: true
      });

      const seaHotspots = hotspots.filter((h) => h.elevationM <= 5);
      expect(seaHotspots.length).toBeGreaterThan(0);
      for (const seaHs of seaHotspots) {
        expect(seaHs.triggerMechanismTr).not.toContain("Orografik");
      }

      // Direct probe of Gemlik mouth & -5m coastal depression in TR-16 and general Erzurum 1890m vs coastal -5m
      const gemlikEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "tr16-anchor-gemlik-mouth",
        nameTr: "Gemlik Körfez Ağzı",
        lat: 40.44,
        lon: 28.88,
        elevationM: 0,
        regime: "CRYOSPHERE_DEK_BAND",
        layer: layers[0],
        soundingLevels: soundings[0],
        solarElevationDeg: 10,
        radarDbz: 0,
        growthDbzPerMin: 0,
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 15,
        mode: "hotspot",
        expectedOnsetMin: 15,
        marmaraSstC: 12.5,
        westBlackSeaSstC: 11.5,
        dekActive: true
      });
      expect(gemlikEval.pureOroDbzPerMin).toBe(0);

      const negCoastalEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-34",
        pointId: "coastal-neg5",
        nameTr: "Kıyı -5m",
        lat: 41.2,
        lon: 29.0,
        elevationM: -5,
        regime: "CONVECTIVE_CELLULAR",
        layer: layers[0],
        soundingLevels: soundings[0],
        solarElevationDeg: 10,
        radarDbz: 0,
        growthDbzPerMin: 0,
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 15,
        mode: "hotspot",
        expectedOnsetMin: 15,
        seaOrLakeTempC: 12.5
      });
      expect(negCoastalEval.pureOroDbzPerMin).toBe(0);

      const erzurumEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-25",
        pointId: "erzurum-1890",
        nameTr: "Erzurum",
        lat: 39.9,
        lon: 41.27,
        elevationM: 1890,
        regime: "SYNOPTIC_FRONTAL_BAND",
        layer: layers[0],
        soundingLevels: soundings[0],
        solarElevationDeg: 10,
        radarDbz: 0,
        growthDbzPerMin: 0,
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 15,
        mode: "hotspot",
        expectedOnsetMin: 15
      });
      expect(erzurumEval.pureOroDbzPerMin).toBeGreaterThanOrEqual(0.03);

      const uludagEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "uludag-1850",
        nameTr: "Uludağ",
        lat: 40.1,
        lon: 29.13,
        elevationM: 1850,
        regime: "SYNOPTIC_FRONTAL_BAND",
        layer: layers[0],
        soundingLevels: soundings[0],
        solarElevationDeg: 10,
        radarDbz: 0,
        growthDbzPerMin: 0,
        radarBacked: false,
        opticalSpeedKmh: 0,
        opticalFromDeg: 15,
        mode: "hotspot",
        expectedOnsetMin: 15
      });
      expect(uludagEval.pureOroDbzPerMin).toBeGreaterThanOrEqual(0.03);
    });

    it("1b. Warm-nose freezing_rain vs sleet vs sub-zero cold snow (direct & lifecycle end-to-end)", () => {
      // Freezing rain warm nose
      expect(
        inferProjectedPhase({
          dbz: 30,
          temp2mC: -1.5,
          wetBulbC: -2.0,
          capeJkg: 20,
          freezingLevelM: 0,
          elevationM: 100,
          temp850C: 2.5,
          meltingEnergyJkg: 22
        })
      ).toBe("freezing_rain");

      // Sleet (marginal melting energy 12 J/kg)
      expect(
        inferProjectedPhase({
          dbz: 30,
          temp2mC: -0.5,
          wetBulbC: -1.2,
          capeJkg: 10,
          freezingLevelM: 0,
          elevationM: 100,
          temp850C: 0.5,
          meltingEnergyJkg: 12
        })
      ).toBe("sleet");

      // Cold snow (-6C at 850 hPa, 0 melting energy)
      expect(
        inferProjectedPhase({
          dbz: 30,
          temp2mC: -3.0,
          wetBulbC: -3.5,
          capeJkg: 10,
          freezingLevelM: 0,
          elevationM: 100,
          temp850C: -6.0,
          meltingEnergyJkg: 0
        })
      ).toBe("snow");

      // End-to-end integrateMassLifecycle with warm-nose 850hPa = +2.5C inside layer.levels (no baseline)
      const warmNoseSoundings = makeSoundings11p({
        temp2mC: -1.5,
        temp850C: 2.5,
        temp700C: -5,
        temp500C: -20,
        rhLowPct: 92,
        rhMidPct: 86
      });
      const warmNoseHourly = makeHourly({
        temp: -1.5,
        dewPoint: -2.5,
        wetBulbC: -2.0,
        humidity: 92,
        cape: 10,
        temp850hPa: 2.5
      });
      const warmNoseLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly: warmNoseHourly,
        hourlySoundings: warmNoseSoundings,
        elevationM: 100,
        maxHours: 4
      });
      const lc = integrateMassLifecycle({
        provinceCode: "TR-16",
        pointId: "warm-nose-cell",
        nameTr: "Warm Nose Cell",
        startLat: 40.23,
        startLon: 29.01,
        targetLat: 40.23,
        targetLon: 29.01,
        elevationM: 100,
        initialDbz: 32,
        initialGrowthDbzPerMin: 0.02,
        baseRadiusKm: 8,
        startOffsetMin: 0,
        regime: "STRATIFORM_SHIELD",
        coupledLayers: warmNoseLayers,
        hourly: warmNoseHourly,
        hourlySoundings: warmNoseSoundings,
        radarBacked: true,
        opticalSpeedKmh: 20,
        opticalFromDeg: 250,
        mode: "mass"
      });
      expect(lc.waypoints.length).toBeGreaterThan(0);
      expect(lc.waypoints[0].projectedPhase).toBe("freezing_rain");
    });

    it("1c. dualSeaFetchKm aligns with steeringFromDeg under backed wind (surface 90 E vs steering 350 N)", () => {
      const soundingsBacked = makeSoundings11p({
        temp2mC: 4,
        temp850C: -8,
        temp700C: -18,
        temp500C: -34,
        rhLowPct: 86,
        rhMidPct: 80,
        windLowKt: 22,
        windMidKt: 34,
        windHighKt: 42,
        windDirLowDeg: 350, // 850 hPa NNW
        windDirMidDeg: 350, // 700 hPa NNW
        windDirHighDeg: 350
      });
      const hourlySurfaceEast = makeHourly({
        temp: 4,
        dewPoint: 2.2,
        wetBulbC: 3.1,
        windSpeed: 14,
        windDirection: 90, // Surface Easterly (land fetch!)
        cape: 220,
        temp850hPa: -8
      });
      const layers = buildCoupledAtmosphericLayerSnapshots({
        hourly: hourlySurfaceEast,
        hourlySoundings: soundingsBacked,
        elevationM: 100,
        maxHours: 4
      });

      const backedEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "osmangazi",
        nameTr: "Osmangazi",
        lat: 40.23,
        lon: 29.01,
        elevationM: 100,
        regime: "CRYOSPHERE_DEK_BAND",
        layer: layers[0],
        soundingLevels: soundingsBacked[0],
        solarElevationDeg: 10,
        radarDbz: 25,
        growthDbzPerMin: 0.02,
        radarBacked: true,
        opticalSpeedKmh: 28,
        opticalFromDeg: 350,
        mode: "mass",
        expectedOnsetMin: 0,
        marmaraSstC: 12.5,
        westBlackSeaSstC: 11.5,
        dekActive: true
      });
      // Steering from ~350° gives long Black Sea + Marmara fetch -> triggerScore significantly > pure easterly
      expect(backedEval.steeringFromDeg).toBeGreaterThan(330);
      expect(backedEval.triggerScore).toBeGreaterThan(0.55);

      // Compare against truly Easterly steering (no sea fetch)
      const soundingsEast = makeSoundings11p({
        temp2mC: 4,
        temp850C: -8,
        temp700C: -18,
        temp500C: -34,
        rhLowPct: 86,
        rhMidPct: 80,
        windLowKt: 22,
        windMidKt: 34,
        windHighKt: 42,
        windDirLowDeg: 90,
        windDirMidDeg: 90,
        windDirHighDeg: 90
      });
      const eastEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-16",
        pointId: "osmangazi",
        nameTr: "Osmangazi",
        lat: 40.23,
        lon: 29.01,
        elevationM: 100,
        regime: "CRYOSPHERE_DEK_BAND",
        layer: layers[0],
        soundingLevels: soundingsEast[0],
        solarElevationDeg: 10,
        radarDbz: 25,
        growthDbzPerMin: 0.02,
        radarBacked: true,
        opticalSpeedKmh: 28,
        opticalFromDeg: 90,
        mode: "mass",
        expectedOnsetMin: 0,
        marmaraSstC: 12.5,
        westBlackSeaSstC: 11.5,
        dekActive: true
      });
      expect(backedEval.triggerScore).toBeGreaterThan(eastEval.triggerScore);
    });

    it("1d. Mass lifecycle: 12-17 dBZ active inside <=180m, weakening <18 dBZ at t>180m, DOMAIN_EXIT, brainVotes polarity, and NaN/extreme inputs", () => {
      const soundings = makeSoundings11p({
        temp2mC: 12,
        temp850C: 3,
        temp700C: -7,
        temp500C: -22,
        rhLowPct: 82,
        rhMidPct: 68, // slightly above 65 -> slight positive or neutral
        windLowKt: 12,
        windMidKt: 16,
        windHighKt: 20,
        windDirLowDeg: 240,
        windDirMidDeg: 240,
        windDirHighDeg: 240
      });
      const hourly = makeHourly({
        temp: 12,
        dewPoint: 9.5,
        wetBulbC: 10.6,
        humidity: 84,
        windSpeed: 18,
        windDirection: 240,
        cape: 120,
        cin: -20,
        w700: 0.08
      });
      const layers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 100,
        maxHours: 4
      });

      // 15 dBZ steady/gently weakening stratiform -> stays active through t=180, then dissipates at t=195 (< 18 dBZ after t > 180)
      const gentleLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly: makeHourly({
          temp: 12,
          dewPoint: 6.5,
          wetBulbC: 9.2,
          humidity: 70,
          windSpeed: 18,
          windDirection: 240,
          cape: 40,
          cin: -20,
          w700: 0.01
        }),
        hourlySoundings: makeSoundings11p({
          temp2mC: 12,
          temp850C: 3,
          temp700C: -7,
          temp500C: -22,
          rhLowPct: 70,
          rhMidPct: 60, // slight dry entrainment -> gentle decay ~ -0.02 dBZ/min
          windLowKt: 12,
          windMidKt: 16,
          windHighKt: 20,
          windDirLowDeg: 240,
          windDirMidDeg: 240,
          windDirHighDeg: 240
        }),
        elevationM: 100,
        maxHours: 4
      });
      const gentleDecay = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "strat-15",
        nameTr: "Stratiform 15 dBZ",
        startLat: 41.0,
        startLon: 29.0,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 50,
        initialDbz: 17.5,
        initialGrowthDbzPerMin: 0.0,
        baseRadiusKm: 10,
        startOffsetMin: 0,
        regime: "STRATIFORM_SHIELD",
        coupledLayers: gentleLayers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: true,
        opticalSpeedKmh: 15,
        opticalFromDeg: 240,
        mode: "mass"
      });
      const wpAt180 = gentleDecay.waypoints.find((w) => w.offsetMin === 180);
      expect(wpAt180).toBeDefined();
      expect(wpAt180!.projectedDbz).toBeGreaterThanOrEqual(12);
      expect(wpAt180!.projectedDbz).toBeLessThan(18);
      expect(wpAt180!.stage).not.toBe("DISSIPATED");

      // At t=195 (> 180) with dbz < 18 and weakening, emits terminal DISSIPATED waypoint
      const lastWp = gentleDecay.waypoints[gentleDecay.waypoints.length - 1];
      expect(gentleDecay.dissipationMinutes).toBe(195);
      expect(lastWp.stage).toBe("DISSIPATED");
      expect(lastWp.offsetMin).toBe(195);
      // Strictly ascending unique offsetMin
      for (let i = 1; i < gentleDecay.waypoints.length; i++) {
        expect(gentleDecay.waypoints[i].offsetMin).toBeGreaterThan(
          gentleDecay.waypoints[i - 1].offsetMin
        );
      }

      // DOMAIN_EXIT check with fast advection (130 km/h)
      const fastExit = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "fast-cell",
        nameTr: "Fast Cell",
        startLat: 41.0,
        startLon: 29.0,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 50,
        initialDbz: 44,
        initialGrowthDbzPerMin: 0.02,
        baseRadiusKm: 8,
        startOffsetMin: 0,
        regime: "SQUALL_LINE_BOW",
        coupledLayers: layers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: true,
        opticalSpeedKmh: 140,
        opticalFromDeg: 270,
        mode: "mass"
      });
      expect(fastExit.dissipationReasonCode).toBe("DOMAIN_EXIT");
      expect(fastExit.dissipationMinutes).not.toBeNull();
      expect(fastExit.waypoints[fastExit.waypoints.length - 1].stage).toBe("DISSIPATED");

      // brainVotes polarity & non-normalized independent scores
      for (const bv of gentleDecay.initialBrainEval.brainVotes) {
        expect(Number.isFinite(bv.scorePct)).toBe(true);
        expect(bv.scorePct).toBeGreaterThanOrEqual(0);
        expect(bv.scorePct).toBeLessThanOrEqual(99);
        if (bv.brain === "thermo_moisture_trigger") {
          if (bv.scorePct >= 60) expect(bv.polarity).toBe("amplifying");
          else if (bv.scorePct <= 35) expect(bv.polarity).toBe("suppressing");
          else expect(bv.polarity).toBe("neutral");
        }
      }

      // NaN / extreme resilience probe
      const nanLayer: CoupledAtmosphericLayerSnapshot = {
        ...layers[0],
        temp2mC: Number.NaN,
        dewPointC: Number.NaN,
        wetBulbC: Number.NaN,
        rhPct: Number.NaN,
        windSpeedKmh: Number.NaN,
        windDirectionDeg: Number.NaN,
        capeJkg: Number.POSITIVE_INFINITY,
        cinJkg: Number.NEGATIVE_INFINITY,
        liftedIndex: Number.NaN,
        kIndex: Number.NaN,
        bulkShear06Kt: Number.NaN
      };
      const nanEval = evaluateFiveBrainsAtPoint({
        provinceCode: "TR-34",
        pointId: "nan-probe",
        nameTr: "NaN Probe",
        lat: 41.0,
        lon: 29.0,
        elevationM: -50,
        regime: "MIXED_TRANSITION",
        layer: nanLayer,
        soundingLevels: soundings[0],
        solarElevationDeg: Number.NaN,
        radarDbz: Number.NaN,
        growthDbzPerMin: Number.NaN,
        radarBacked: false,
        opticalSpeedKmh: Number.NaN,
        opticalFromDeg: Number.NaN,
        mode: "mass",
        expectedOnsetMin: 0
      });
      expect(Number.isFinite(nanEval.triggerScore)).toBe(true);
      expect(Number.isFinite(nanEval.neuralScorePct)).toBe(true);
      expect(Number.isFinite(nanEval.thermoScorePct)).toBe(true);
      expect(Number.isFinite(nanEval.kinematicScorePct)).toBe(true);
      expect(Number.isFinite(nanEval.orographicScorePct)).toBe(true);
      expect(Number.isFinite(nanEval.lifecycleScorePct)).toBe(true);
      expect(Number.isFinite(nanEval.steeringSpeedKmh)).toBe(true);
      for (const bv of nanEval.brainVotes) {
        expect(Number.isFinite(bv.scorePct)).toBe(true);
      }

      // evaluateMultiBrainRadarSystem with NaN opticalAdvectionSpeedKmH
      const nanSys = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-34",
        targetLat: 41.0,
        targetLon: 29.0,
        targetElevationM: 50,
        radarBacked: false,
        opticalAdvectionSpeedKmH: Number.NaN,
        opticalAdvectionFromDeg: Number.NaN,
        hourly,
        hourlySoundings: soundings
      });
      expect(Number.isFinite(nanSys.steeringSpeedKmh)).toBe(true);
    });
  });

  // ===========================================================================
  // 2. Bursa Adaptive Ledger & Ghost Warning Probes
  // ===========================================================================
  describe("2. Bursa Adaptive Ledger & Ghost Warning Probes", () => {
    function makeThermo22(): Record<string, Bursa22ThermoBaselineEntry> {
      return {
        osmangazi: {
          pointId: "osmangazi",
          districtKey: "osmangazi",
          nameTr: "Osmangazi",
          subBasin: "CENTRAL_OVA_FOOTHILL",
          lat: 40.1965,
          lon: 29.0385,
          elevationM: 155,
          temp2mC: 11,
          wetBulbC: 9.5,
          dewPointC: 8.5,
          rhPct: 86,
          windSpeedKmh: 20,
          windGustKmh: 30,
          windDirDeg: 250,
          pressureMslHpa: 1011,
          pressureDelta3hHpa: -2.0,
          precipMmHr: 16.5,
          precip3hAccumMm: 28,
          precip24hAccumMm: 40,
          snowfallCmHr: 0,
          capeJkg: 550,
          cinJkg: -10,
          liftedIndex: -2.5,
          kIndex: 30,
          lpiJkg: 1.5,
          bulkShear06Kt: 28,
          temp850C: 2,
          temp700C: -8,
          temp500C: -24,
          verticalVelocity700Ms: 0.25,
          freezingLevelM: 1850,
          snowLineM: 1550,
          meltingEnergyJkg: 80,
          marmaraSstC: 13.0,
          westBlackSeaSstC: 12.0,
          dualSeaFetchKm: 40,
          dekActive: false
        }
      };
    }

    function paintBlob(
      grid: Float32Array,
      w: number,
      h: number,
      cx: number,
      cy: number,
      radiusPx: number,
      dbz: number
    ) {
      for (let dy = -radiusPx; dy <= radiusPx; dy++) {
        for (let dx = -radiusPx; dx <= radiusPx; dx++) {
          if (dx * dx + dy * dy <= radiusPx * radiusPx) {
            const x = Math.round(cx + dx);
            const y = Math.round(cy + dy);
            if (x >= 0 && x < w && y >= 0 && y < h) {
              grid[y * w + x] = dbz;
            }
          }
        }
      }
    }

    it("2a. Wet scan -> unmeasured rain preserves bias -> dry live scan clears pointKinematics22 -> reconcileBursaWarningsWithLedger kills ghosts even with 12-min older RainViewer frame", () => {
      const t0 = Date.parse("2026-12-10T18:00:00.000Z");
      const quad = selectBursa2x2RadarTileQuad(250);
      const w = 1024;
      const h = 1024;
      const thermo22 = makeThermo22();
      const ledger = createEmptyBursaRadarAdaptiveLedger(t0);
      ledger.thermoBaseline22 = {
        savedAtMs: t0,
        expiresAtMs: t0 + 4 * 3600_000,
        points: thermo22
      };
      // Seed calibrated bias for osmangazi
      ledger.pointAdaptiveBias["osmangazi"] = {
        emaRatio: 1.42,
        sampleCount: 5,
        lastDbz: 40,
        lastUpdatedAtMs: t0 - 600_000
      };

      const wetGrid = new Float32Array(w * h);
      const osmProj = projectPointTo2x2RadarGrid(40.1965, 29.0385, quad.originTx, quad.originTy);
      paintBlob(wetGrid, w, h, osmProj.px, osmProj.py, 5, 45);

      const wetScan = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: t0,
        radarFrameTimeMs: t0 - 12 * 60_000, // 12 min older than wall clock!
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: w,
        height: h,
        intervalMin: 10,
        currGrid: wetGrid,
        prevGrid: wetGrid,
        advectionSpeedKmH: 25,
        advectionFromDeg: 250,
        thermoBaseline22: thermo22,
        gaugeMmHrByDistrict: undefined // unmeasured!
      });

      // Bias must NOT erode toward 1.0 or inflate sampleCount
      expect(wetScan.ledger.pointAdaptiveBias["osmangazi"].emaRatio).toBe(1.42);
      expect(wetScan.ledger.pointAdaptiveBias["osmangazi"].sampleCount).toBe(5);
      expect(Object.keys(wetScan.ledger.pointKinematics22 ?? {}).length).toBeGreaterThan(0);

      // Simulate existing cached warning payload created at t0
      const existingWarnings: BursaRadarWarningPayload = {
        ...wetScan.warnings,
        generatedAtIso: new Date(t0).toISOString(),
        symbols:
          wetScan.warnings.symbols.length > 0
            ? wetScan.warnings.symbols
            : [
                {
                  id: "sym-osmangazi",
                  pointId: "osmangazi",
                  districtKey: "osmangazi",
                  nameTr: "Osmangazi",
                  lat: 40.1965,
                  lon: 29.0385,
                  elevationM: 155,
                  phenomenon: "extreme_rainfall",
                  labelTr: "Şiddetli Yağış",
                  shortBadgeTr: "ŞİDDETLİ",
                  severity: "warning",
                  probabilityPct: 82,
                  confidencePct: 78,
                  etaMinutes: 0,
                  status: "active",
                  radarDbz: 45,
                  driversTr: ["45 dBZ"]
                }
              ]
      };

      // Dry live scan arrives 10 min later (RainViewer frame time still 12 min behind wall clock!)
      const t1 = t0 + 10 * 60_000;
      const dryGrid = new Float32Array(w * h);
      const dryScan = updateBursa24hAdaptiveRadarState({
        ledger: wetScan.ledger,
        nowMs: t1,
        radarFrameTimeMs: t1 - 12 * 60_000, // t0 - 2 min (older than existingWarnings.generatedAtIso!)
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: w,
        height: h,
        intervalMin: 10,
        currGrid: dryGrid,
        prevGrid: wetGrid,
        advectionSpeedKmH: 25,
        advectionFromDeg: 250,
        thermoBaseline22: thermo22
      });

      // pointKinematics22 cleared immediately, activeSystem preserved within 90-min hysteresis
      expect(Object.keys(dryScan.ledger.pointKinematics22 ?? {})).toHaveLength(0);
      expect(dryScan.ledger.activeSystem).not.toBeNull();
      expect(dryScan.warnings.symbols).toHaveLength(0);

      // Reconcile against stale existingWarnings -> ZERO resurrected ghost symbols!
      const reconciledAfterDry = reconcileBursaWarningsWithLedger({
        existing: existingWarnings,
        ledger: dryScan.ledger,
        nowMs: t1 + 5_000
      });
      expect(reconciledAfterDry?.symbols).toHaveLength(0);

      // Contrast: brief radar dropout (radarAvailable: false) inside 90-min hysteresis preserves existing symbols!
      const tDropout = t0 + 15 * 60_000;
      const dropoutScan = updateBursa24hAdaptiveRadarState({
        ledger: wetScan.ledger,
        nowMs: tDropout,
        radarFrameTimeMs: wetScan.ledger.lastRadarFrameTimeMs,
        radarAvailable: false,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: w,
        height: h,
        intervalMin: 10,
        currGrid: null,
        prevGrid: null,
        advectionSpeedKmH: 25,
        advectionFromDeg: 250,
        thermoBaseline22: thermo22
      });
      expect(Object.keys(dropoutScan.ledger.pointKinematics22 ?? {}).length).toBeGreaterThan(0);
      expect(dropoutScan.ledger.activeSystem).not.toBeNull();
      const reconciledDropout = reconcileBursaWarningsWithLedger({
        existing: existingWarnings,
        ledger: dropoutScan.ledger,
        nowMs: tDropout
      });
      expect(reconciledDropout).toBeDefined();
      expect(reconciledDropout!.symbols.length).toBeGreaterThan(0);
      expect(tDropout - wetScan.ledger.activeSystem!.lastUpdatedAtMs).toBeLessThan(
        BURSA_RADAR_DRY_RESET_MS
      );
    });

    it("2b. Malformed NaN / Infinity gauge & radar dBZ inputs never poison adaptive ledger or 7-phenomena brain", () => {
      const t0 = Date.parse("2026-12-10T18:00:00.000Z");
      const quad = selectBursa2x2RadarTileQuad(250);
      const w = 1024;
      const h = 1024;
      const thermo22 = makeThermo22();
      const ledger = createEmptyBursaRadarAdaptiveLedger(t0);
      ledger.thermoBaseline22 = {
        savedAtMs: t0,
        expiresAtMs: t0 + 4 * 3600_000,
        points: thermo22
      };

      const weirdGrid = new Float32Array(w * h);
      const osmProj = projectPointTo2x2RadarGrid(40.1965, 29.0385, quad.originTx, quad.originTy);
      paintBlob(weirdGrid, w, h, osmProj.px, osmProj.py, 4, 42);
      weirdGrid[0] = Number.NaN;
      weirdGrid[1] = Number.POSITIVE_INFINITY;

      const res = updateBursa24hAdaptiveRadarState({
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
        currGrid: weirdGrid,
        prevGrid: weirdGrid,
        advectionSpeedKmH: Number.NaN,
        advectionFromDeg: Number.POSITIVE_INFINITY,
        thermoBaseline22: thermo22,
        gaugeMmHrByDistrict: new Map([
          ["osmangazi", Number.NaN],
          ["nilufer", Number.POSITIVE_INFINITY]
        ])
      });

      expect(JSON.stringify(res.ledger)).not.toContain("NaN");
      expect(Number.isFinite(res.ledger.activeSystem?.learnedZrMultiplier ?? 1)).toBe(true);
      expect(Number.isFinite(res.ledger.activeSystem?.learnedZsMultiplier ?? 1)).toBe(true);

      const brainRes = evaluateBursaBrain7Phenomena({
        pointId: "osmangazi",
        districtKey: "osmangazi",
        nameTr: "Osmangazi",
        subBasin: "CENTRAL_OVA_FOOTHILL",
        lat: 40.183,
        lon: 29.06,
        elevationM: 155,
        temp2mC: Number.NaN,
        wetBulbC: Number.NaN,
        dewPointC: Number.NaN,
        rhPct: Number.NaN,
        windSpeedKmh: Number.POSITIVE_INFINITY,
        windGustKmh: Number.NaN,
        windDirDeg: Number.NaN,
        pressureMslHpa: Number.NaN,
        pressureDelta3hHpa: Number.NaN,
        precipMmHr: Number.NaN,
        precip3hAccumMm: Number.NaN,
        precip24hAccumMm: Number.NaN,
        snowfallCmHr: Number.NaN,
        radarDbz: Number.POSITIVE_INFINITY,
        radarGrowthDbzPerMin: Number.NaN,
        radarAdvectionSpeedKmh: Number.NaN,
        radarAdvectionFromDeg: Number.NaN,
        capeJkg: Number.POSITIVE_INFINITY,
        cinJkg: Number.NEGATIVE_INFINITY,
        liftedIndex: Number.NaN,
        kIndex: Number.NaN,
        lpiJkg: Number.NaN,
        bulkShear06Kt: Number.NaN,
        temp850C: Number.NaN,
        temp700C: Number.NaN,
        temp500C: Number.NaN,
        verticalVelocity700Ms: Number.NaN,
        freezingLevelM: Number.NaN,
        snowLineM: Number.NaN,
        meltingEnergyJkg: Number.NaN,
        marmaraSstC: Number.NaN,
        westBlackSeaSstC: Number.NaN,
        dualSeaFetchKm: Number.NaN,
        dekActive: false,
        adaptiveZrMultiplier: Number.NaN,
        adaptiveConfidence: Number.NaN,
        etaMinutes: Number.NaN
      });
      for (const a of Object.values(brainRes.assessments)) {
        expect(Number.isFinite(a.probability)).toBe(true);
        expect(Number.isFinite(a.confidence)).toBe(true);
        expect(Number.isFinite(a.severityScore)).toBe(true);
        expect(a.probability).toBeGreaterThanOrEqual(0);
        expect(a.probability).toBeLessThanOrEqual(1);
      }
    });

    it("2c. sortBursaWarningSymbols & declutterBursaWarningSymbols deterministic severity-first & coord dedup", () => {
      const baseSym: BursaRadarWarningSymbol = {
        id: "w1",
        pointId: "osmangazi",
        districtKey: "osmangazi",
        nameTr: "Osmangazi",
        lat: 40.183,
        lon: 29.06,
        elevationM: 155,
        phenomenon: "snow",
        labelTr: "Kar",
        shortBadgeTr: "KAR",
        severity: "watch",
        probabilityPct: 60,
        confidencePct: 65,
        etaMinutes: 25,
        status: "approaching",
        radarDbz: 28,
        driversTr: ["Tw 0.2°C"]
      };
      const sorted = sortBursaWarningSymbols([
        baseSym,
        { ...baseSym, id: "w2", pointId: "osmangazi", severity: "severe", status: "active", etaMinutes: 0 },
        { ...baseSym, id: "w3", pointId: "uludag", lat: 40.1, lon: 29.13, severity: "severe", status: "approaching", etaMinutes: 15 },
        { ...baseSym, id: "w4", pointId: "nilufer", lat: 40.21, lon: 28.98, severity: "warning", status: "active", etaMinutes: 0 }
      ]);
      // osmangazi deduplicated (severe w2 kept over watch w1); severe+active > severe+approaching > warning
      expect(sorted.map((s) => s.id)).toEqual(["w2", "w3", "w4"]);

      const decluttered = declutterBursaWarningSymbols({
        symbols: sorted,
        projectToScreen: (lat, lon) => ({
          x: 200 + (lon - 29.0) * 50,
          y: 200 - (lat - 40.18) * 50
        }),
        viewportWidth: 800,
        viewportHeight: 600,
        zoom: 7,
        minDistPx: 25
      });
      expect(decluttered.visible[0].symbol.id).toBe("w2");
    });
  });

  // ===========================================================================
  // 3. /api/radar Adversarial Query Probes
  // ===========================================================================
  describe("3. /api/radar Adversarial Query Probes", () => {
    function stubRainViewerLive(nowSec: number) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.includes("weather-maps.json")) {
            return new Response(
              JSON.stringify({
                host: "https://tilecache.rainviewer.com",
                generated: nowSec,
                radar: {
                  past: [
                    { time: nowSec - 1200, path: "/v2/radar/p1" },
                    { time: nowSec - 600, path: "/v2/radar/p2" }
                  ],
                  nowcast: [{ time: nowSec + 600, path: "/v2/radar/f1" }]
                }
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          // Return 404 for tile images -> clean radarAvailable=false without real network calls
          return new Response("Not Found", { status: 404 });
        })
      );
    }

    it("3a. Cross-province attack ?province=TR-16&lat=41.0082&lon=28.9784 -> NO bursaWarnings, TR-34, no-store", async () => {
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      stubRainViewerLive(nowSec);

      // Seed active Bursa ledger with symbols to prove zero leak!
      const ledger = createEmptyBursaRadarAdaptiveLedger(nowMs);
      ledger.activeSystem = {
        systemId: "sys-bursa-leak-test",
        enteredAtMs: nowMs - 600_000,
        lastUpdatedAtMs: nowMs - 60_000,
        expiresAtMs: nowMs - 600_000 + 24 * 3600_000,
        regime: "CONVECTIVE",
        sampleCount: 4,
        learnedZrMultiplier: 1.12,
        learnedZsMultiplier: 1.0,
        emaGrowthDbzPerMin: 0.05,
        trackedAdvectionSpeedKmh: 28,
        trackedAdvectionFromDeg: 250,
        peakSectorDbz: 46,
        learningConfidence: 0.72
      };
      saveBursaRadarAdaptiveLedger(ledger, { flushSync: true });

      const res = await getRadarRoute(
        new NextRequest(
          "https://atmos.local/api/radar?province=TR-16&lat=41.0082&lon=28.9784"
        )
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("no-store");
      const json = await res.json();
      expect(json.bursaWarnings).toBeUndefined();
      expect(json.systemIntel?.provinceCode).toBe("TR-34");
    });

    it("3b. Erzurum elev=1890 vs invalid elev=abc (400) vs Uludag 1850m rejecting 100m Bursa disk snapshot", async () => {
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      stubRainViewerLive(nowSec);

      // Invalid elev=abc -> 400 no-store
      const badElev = await getRadarRoute(
        new NextRequest(
          "https://atmos.local/api/radar?lat=39.90&lon=41.27&elev=abc"
        )
      );
      expect(badElev.status).toBe(400);
      expect(badElev.headers.get("cache-control")).toContain("no-store");

      // Erzurum 1890m -> cold fallback reflects 1890m, status degraded, levels []
      const erzRes = await getRadarRoute(
        new NextRequest(
          "https://atmos.local/api/radar?lat=39.90&lon=41.27&elev=1890&province=TR-25"
        )
      );
      expect(erzRes.status).toBe(200);
      expect(erzRes.headers.get("cache-control")).toContain("no-store");
      const erzJson = await erzRes.json();
      expect(erzJson.freshness?.status).toBe("degraded");
      const erzLayers =
        erzJson.systemIntel?.initiationHotspots?.[0]?.coupledLayers ?? [];
      expect(erzLayers.length).toBeGreaterThan(0);
      // At 1890 m, lapse temp = 14 - 1.89*6 = ~2.66 C (NOT 14 C!), levels stripped to []
      expect(erzLayers[0].temp2mC).toBeLessThan(6);
      expect(erzLayers[0].levels).toEqual([]);

      // Seed Bursa Merkez 100m disk snapshot with hot 22C marker -> Uludag 1850m MUST reject it (|Δelev| > 65m)
      const hourly100 = makeHourly({
        temp: 22.0,
        dewPoint: 15.0,
        wetBulbC: 17.5,
        humidity: 65,
        pressure: 1015
      }).map((h) => ({
        time: h.time,
        hourLabel: h.hourLabel ?? "12:00",
        dayLabel: "Per",
        temperature: h.temperature,
        apparentTemperature: h.temperature,
        humidity: h.humidity,
        dewPoint: h.dewPoint ?? 15,
        pressure: h.pressure,
        cloudCover: 30,
        precipitation: 0,
        precipitationProbability: 10,
        precipProbability: 10,
        precipConsensus: 10,
        rain: 0,
        snowfall: 0,
        windSpeed: h.windSpeed,
        windGusts: 20,
        windDirection: h.windDirection,
        weatherCode: 1,
        uvIndex: 2,
        visibility: 10000,
        visibilityKm: 10,
        cape: 100,
        cin: -10,
        liftedIndex: 1,
        freezingLevelM: 3200,
        solarElevationDeg: 20,
        verticalVelocity700Ms: 0.02
      })) as unknown as HourlyPoint[];
      const soundings100 = makeSoundings11p({ temp2mC: 22, temp850C: 12 });
      const bursa100Bundle = {
        location: {
          id: "bursa-tr",
          name: "Bursa",
          provinceCode: "TR-16",
          country: "Türkiye",
          countryCode: "TR",
          lat: 40.18,
          lon: 29.06,
          elevation: 100
        },
        fetchedAt: new Date(nowMs).toISOString(),
        utcOffsetSeconds: 10800,
        current: {
          time: hourly100[0].time,
          temperature: 22,
          apparentTemperature: 22,
          humidity: 65,
          dewPoint: 15,
          pressure: 1015,
          pressureDelta3h: 0,
          cloudCover: 30,
          windSpeed: 12,
          windGusts: 20,
          windDirection: 240,
          precipitation: 0,
          rain: 0,
          snowfall: 0,
          weatherCode: 1,
          isDay: true
        },
        hourly: hourly100,
        hourlySoundings: soundings100,
        daily: [],
        sounding: soundings100[0],
        hybrid: {
          mode: "BURSA_8MODEL",
          modelsUsed: ["ECMWF"],
          notes: []
        },
        airQuality: null,
        alerts: []
      } as unknown as WeatherBundle;
      saveWeatherSnapshotToDisk(bursa100Bundle, nowMs, true, {
        provinceCode: "TR-16",
        elevationM: 100,
        id: "bursa-tr"
      });

      const uludagRes = await getRadarRoute(
        new NextRequest(
          "https://atmos.local/api/radar?lat=40.18&lon=29.06&elev=1850&province=TR-16"
        )
      );
      expect(uludagRes.status).toBe(200);
      const uludagJson = await uludagRes.json();
      expect(uludagJson.freshness?.status).toBe("degraded");
      const uludagLayers =
        uludagJson.systemIntel?.initiationHotspots?.[0]?.coupledLayers ?? [];
      if (uludagLayers.length > 0) {
        // Must NOT inherit 22C 100m snapshot!
        expect(uludagLayers[0].temp2mC).toBeLessThan(10);
      }
    });

    it("3c. Bare GET /api/radar preserves public CDN caching + nighttime fallback solarElevationDeg < 0", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      stubRainViewerLive(nowSec);

      const bareRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar")
      );
      expect(bareRes.status).toBe(200);
      expect(bareRes.headers.get("cache-control")).toBe(
        "public, s-maxage=120, stale-while-revalidate=300"
      );

      // Nighttime UTC 22:00 (01:00 TRT) in Bursa -> solarElevationDeg must be negative!
      const nightMs = Date.parse("2026-12-10T22:00:00.000Z");
      const nightCtx = buildFallbackSynopticContextForCoord({
        lat: 40.18,
        lon: 29.06,
        provinceCode: "TR-16",
        elevationM: 100,
        nowMs: nightMs
      });
      expect(nightCtx.hourly[0].solarElevationDeg).toBeLessThan(-20);
    });
  });

  // ===========================================================================
  // 4. Client Coupling & Timezone Probes
  // ===========================================================================
  describe("4. Client Coupling & Timezone Probes", () => {
    it("4a. mergeRadarSystemIntel preserves 8-model thermodynamics when fresher degraded /api/radar fallback has levels: []", () => {
      const nwpLevels = makeSoundings11p({ temp2mC: 3.2, temp850C: -6.5 })[0].map(
        (s) => ({
          pressureHpa: s.pressure,
          altitudeM: s.altitudeM,
          tempC: s.temperature,
          dewPointC: s.dewPoint,
          rhPct: s.humidity,
          windSpeedKt: s.windSpeedKt,
          windDirectionDeg: s.windDirection
        })
      );

      const richLayer: CoupledAtmosphericLayerSnapshot = {
        hourIdx: 0,
        timeIso: "2026-12-10T15:00",
        hourLabel: "15:00",
        surfacePressureHpa: 1004,
        temp2mC: 3.2,
        wetBulbC: 1.8,
        dewPointC: 0.4,
        rhPct: 82,
        windSpeedKmh: 28,
        windDirectionDeg: 350,
        precipMmHr: 4.5,
        capeJkg: 680,
        muCapeJkg: 720,
        cinJkg: -12,
        liftedIndex: -2.4,
        kIndex: 31,
        bulkShear06Kt: 34,
        lapseRate700500CPerKm: 6.9,
        freezingLevelM: 1120,
        snowLineM: 820,
        verticalVelocity700Ms: 0.32,
        lclHeightM: 350,
        lfcPressureHpa: 880,
        elPressureHpa: 380,
        levels: nwpLevels
      };

      const bundleIntel: RadarSystemIntelligencePayload = {
        generatedAtIso: "2026-12-10T12:00:00.000Z",
        provinceCode: "TR-16",
        targetLat: 40.18,
        targetLon: 29.06,
        radarBacked: true,
        systemRegime: "CRYOSPHERE_DEK_BAND",
        systemRegimeLabelTr: "DEK",
        systemConfidencePct: 86,
        steeringSpeedKmh: 30,
        steeringFromDeg: 350,
        steeringToDeg: 170,
        decompositionSummaryTr: "NWP rich",
        extractedMasses: [
          {
            id: "mass-1",
            labelTr: "Kütle #1",
            regime: "CRYOSPHERE_DEK_BAND",
            centroidLat: 40.3,
            centroidLon: 28.9,
            areaKm2: 180,
            majorAxisKm: 18,
            minorAxisKm: 12,
            aspectRatio: 1.5,
            orientationDeg: 170,
            meanDbz: 34,
            peakDbz: 42,
            echotopProxyKm: 6.5,
            growthDbzPerMin: 0.04,
            steeringSpeedKmh: 30,
            steeringToDeg: 170,
            stage: "INTENSIFYING",
            peakProjectedDbz: 45,
            peakAtMin: 30,
            dissipationMinutes: null,
            dissipationReasonCode: "SUSTAINED_ACTIVE",
            dissipationReasonTr: "Aktif",
            waypoints: [],
            brainVotes: [],
            coupledLayers: [richLayer]
          }
        ],
        initiationHotspots: []
      };

      const syntheticPolledIntel: RadarSystemIntelligencePayload = {
        ...bundleIntel,
        generatedAtIso: "2026-12-10T12:05:00.000Z", // fresher!
        extractedMasses: [
          {
            ...bundleIntel.extractedMasses[0],
            coupledLayers: [
              {
                ...richLayer,
                surfacePressureHpa: 1013,
                temp2mC: 14.0,
                wetBulbC: 11.2,
                dewPointC: 8.5,
                capeJkg: 0,
                muCapeJkg: undefined,
                freezingLevelM: 2400,
                snowLineM: null,
                levels: [] // stripped synthetic fallback!
              }
            ]
          },
          {
            ...bundleIntel.extractedMasses[0],
            id: "mass-new-from-radar",
            coupledLayers: [
              {
                ...richLayer,
                surfacePressureHpa: 1013,
                temp2mC: 14.0,
                wetBulbC: 11.2,
                dewPointC: 8.5,
                capeJkg: 0,
                muCapeJkg: undefined,
                freezingLevelM: 2400,
                snowLineM: null,
                levels: [] // stripped synthetic fallback!
              }
            ]
          }
        ]
      };

      const merged = mergeRadarSystemIntel(
        bundleIntel,
        syntheticPolledIntel,
        undefined,
        undefined,
        "TR-16"
      );
      expect(merged).not.toBeNull();
      const mergedLayer = merged!.extractedMasses[0].coupledLayers[0];
      expect(mergedLayer.temp2mC).toBe(3.2);
      expect(mergedLayer.capeJkg).toBe(680);
      expect(mergedLayer.freezingLevelM).toBe(1120);
      expect(mergedLayer.levels).toHaveLength(11);
      // Even a brand-new mass discovered only by /api/radar inherits NWP donor thermodynamics
      const newMassLayer = merged!.extractedMasses[1].coupledLayers[0];
      expect(newMassLayer.temp2mC).toBe(3.2);
      expect(newMassLayer.capeJkg).toBe(680);
      expect(newMassLayer.levels).toHaveLength(11);
    });

    it("4b. isPolledCoordCompatible: 100m vs 1850m rejected in TR-16; |Δelev|=65 pass vs 66 fail", () => {
      const polled = {
        targetLat: 40.18,
        targetLon: 29.06,
        provinceCode: "TR-16"
      };
      expect(
        isPolledCoordCompatible(polled, 40.18, 29.06, "TR-16", 1850, 100)
      ).toBe(false);
      expect(
        isPolledCoordCompatible(polled, 40.18, 29.06, "TR-16", 165, 100)
      ).toBe(true);
      expect(
        isPolledCoordCompatible(polled, 40.18, 29.06, "TR-16", 166, 100)
      ).toBe(false);
      // Cross-province rejected even if close
      expect(
        isPolledCoordCompatible(polled, 40.18, 29.06, "TR-34", 100, 100)
      ).toBe(false);
      // Distance > 0.25° rejected
      expect(
        isPolledCoordCompatible(polled, 40.45, 29.06, "TR-16", 100, 100)
      ).toBe(false);
    });

    it("4c. resolveLabHourIndex under UTC+3 (Europe/Istanbul), UTC-5 (America/New_York), Z vs +03:00 vs naive", () => {
      const hourlyIst = [
        { time: "2026-12-10T14:00" },
        { time: "2026-12-10T15:00" },
        { time: "2026-12-10T16:00" }
      ];
      expect(resolveLabHourIndex(hourlyIst, "2026-12-10T12:00:00Z", 10800)).toBe(1);
      expect(resolveLabHourIndex(hourlyIst, "2026-12-10T15:00:00+03:00", 10800)).toBe(1);
      expect(resolveLabHourIndex(hourlyIst, "2026-12-10T15:00", 10800)).toBe(1);

      const hourlyNyc = [
        { time: "2026-12-10T11:00" },
        { time: "2026-12-10T12:00" },
        { time: "2026-12-10T13:00" }
      ];
      // 17:00Z == 12:00 EST (UTC-5, -18000s)
      expect(resolveLabHourIndex(hourlyNyc, "2026-12-10T17:00:00Z", -18000)).toBe(1);
      expect(resolveLabHourIndex(hourlyNyc, "2026-12-10T12:00:00-05:00", -18000)).toBe(1);
      expect(resolveLabHourIndex(hourlyNyc, "2026-12-10T12:00", -18000)).toBe(1);
    });

    it("4d. reanchorWeatherBundleToNow deep-freeze immutability + TR-06 vs TR-34 cross-province strip + >90 min pruning + syncLocationToBrowserUrlAndCookie", () => {
      const t0 = Date.parse("2026-12-10T12:00:00.000Z");
      const hourly = Array.from({ length: 6 }, (_, i) => {
        const ms = t0 + 10800_000 + i * 3600_000;
        const iso = new Date(ms).toISOString().slice(0, 16);
        return {
          time: iso,
          hourLabel: iso.slice(11, 16),
          dayLabel: "Per",
          temperature: 10,
          apparentTemperature: 9,
          humidity: 75,
          dewPoint: 6,
          pressure: 1015,
          cloudCover: 40,
          precipitation: 0.2,
          precipProbability: 30,
          precipConsensus: 30,
          snowfall: 0,
          windSpeed: 15,
          windGusts: 22,
          windDirection: 220,
          weatherCode: 61,
          uvIndex: 1,
          visibilityKm: 9,
          cape: 100,
          cin: -10,
          liftedIndex: 1,
          freezingLevelM: 1800
        };
      }) as unknown as HourlyPoint[];

      const baseBundle = {
        location: {
          id: "ankara-tr",
          name: "Ankara",
          provinceCode: "TR-06",
          country: "Türkiye",
          countryCode: "TR",
          lat: 39.93,
          lon: 32.86,
          elevation: 891
        },
        fetchedAt: new Date(t0).toISOString(),
        utcOffsetSeconds: 10800,
        current: {
          time: hourly[0].time,
          temperature: 10,
          apparentTemperature: 9,
          humidity: 75,
          dewPoint: 6,
          pressure: 1015,
          cloudCover: 40,
          windSpeed: 15,
          windGusts: 22,
          windDirection: 220,
          precipitation: 0.2,
          weatherCode: 61,
          isDay: true
        },
        hourly,
        daily: [],
        sounding: makeSoundings11p()[0],
        hourlySoundings: makeSoundings11p({ hours: 6 }),
        hybrid: {
          modelsUsed: ["ECMWF"],
          notes: []
        },
        alerts: [],
        radarSystemIntel: {
          generatedAtIso: new Date(t0).toISOString(),
          provinceCode: "TR-34", // Cross-province contaminated!
          targetLat: 41.01,
          targetLon: 28.98,
          radarBacked: true,
          systemRegime: "SYNOPTIC_FRONTAL_BAND",
          systemRegimeLabelTr: "Cephe",
          systemConfidencePct: 80,
          steeringSpeedKmh: 24,
          steeringFromDeg: 240,
          steeringToDeg: 60,
          decompositionSummaryTr: "Istanbul leak",
          extractedMasses: [
            {
              id: "m-ist",
              labelTr: "Ist Mass",
              regime: "SYNOPTIC_FRONTAL_BAND",
              centroidLat: 41.01,
              centroidLon: 28.98,
              areaKm2: 120,
              majorAxisKm: 15,
              minorAxisKm: 10,
              aspectRatio: 1.5,
              orientationDeg: 60,
              meanDbz: 35,
              peakDbz: 40,
              echotopProxyKm: 6,
              growthDbzPerMin: 0.01,
              steeringSpeedKmh: 24,
              steeringToDeg: 60,
              stage: "MATURE",
              peakProjectedDbz: 40,
              peakAtMin: 0,
              dissipationMinutes: 120,
              dissipationReasonCode: "DRY_ENTRAINMENT",
              dissipationReasonTr: "Dry",
              waypoints: [
                {
                  offsetMin: 0,
                  validAtIso: new Date(t0).toISOString(),
                  lat: 41.01,
                  lon: 28.98,
                  projectedDbz: 40,
                  projectedRateMmHr: 11,
                  projectedPhase: "rain",
                  corridorRadiusKm: 8,
                  stage: "MATURE",
                  coupledHourIdx: 0,
                  coupledHourIso: hourly[0].time
                },
                {
                  offsetMin: 60,
                  validAtIso: new Date(t0 + 60 * 60_000).toISOString(),
                  lat: 41.08,
                  lon: 29.05,
                  projectedDbz: 36,
                  projectedRateMmHr: 7,
                  projectedPhase: "rain",
                  corridorRadiusKm: 10,
                  stage: "WEAKENING",
                  coupledHourIdx: 1,
                  coupledHourIso: hourly[1].time
                }
              ],
              brainVotes: [
                {
                  brain: "neural_phenomenon",
                  labelTr: "Test",
                  scorePct: 70,
                  polarity: "amplifying",
                  summaryTr: "ok"
                }
              ],
              coupledLayers: []
            }
          ],
          initiationHotspots: []
        }
      } as unknown as WeatherBundle;

      deepFreeze(baseBundle);
      const reanchoredCross = reanchorWeatherBundleToNow(baseBundle, t0 + 15 * 60_000);
      expect(reanchoredCross.radarSystemIntel).toBeUndefined();

      // Same-province frozen bundle reanchor within 20 min vs > 90 min
      const sameProvBundle = deepFreeze({
        ...baseBundle,
        location: {
          ...baseBundle.location,
          id: "istanbul-tr",
          name: "İstanbul",
          provinceCode: "TR-34",
          lat: 41.01,
          lon: 28.98,
          elevation: 33
        }
      });
      const reanchored20m = reanchorWeatherBundleToNow(sameProvBundle, t0 + 20 * 60_000);
      expect(reanchored20m.radarSystemIntel?.extractedMasses).toHaveLength(1);
      expect(reanchored20m.radarSystemIntel?.extractedMasses[0].dissipationMinutes).toBe(100);

      const reanchored100m = reanchorWeatherBundleToNow(sameProvBundle, t0 + 100 * 60_000);
      expect(reanchored100m.radarSystemIntel?.extractedMasses).toHaveLength(0);
      expect(reanchored100m.radarSystemIntel?.radarBacked).toBe(false);
      expect(reanchored100m.radarSystemIntel?.systemRegime).toBe("CLEAR_MONITORING");

      // syncLocationToBrowserUrlAndCookie: cross-city strips lab* params, same-city preserves
      const replacedUrls: string[] = [];
      let currentSearch =
        "?lat=39.9300&lon=32.8600&name=Ankara&labHour=2026-12-10T15%3A00&labSource=radar&labMass=m1&labLayer=850";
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
          replaceState: (_s: unknown, _t: string, url: string) => {
            replacedUrls.push(url);
            const qIdx = url.indexOf("?");
            currentSearch = qIdx >= 0 ? url.slice(qIdx) : "";
          }
        },
        localStorage: { setItem: vi.fn() }
      });
      vi.stubGlobal("document", { cookie: "" });

      // Same-location canonical rewrite preserves lab*
      syncLocationToBrowserUrlAndCookie({
        id: "ankara-tr",
        name: "Ankara",
        provinceCode: "TR-06",
        country: "Türkiye",
        countryCode: "TR",
        lat: 39.93,
        lon: 32.86,
        elevation: 891
      });
      expect(replacedUrls[0]).toContain("labHour=");
      expect(replacedUrls[0]).toContain("labMass=m1");
      expect(replacedUrls[0]).toContain("labLayer=850");

      // Cross-city switch to Bursa Uludag strips lab*
      syncLocationToBrowserUrlAndCookie({
        id: "bursa-uludag-tr",
        name: "Uludağ",
        provinceCode: "TR-16",
        country: "Türkiye",
        countryCode: "TR",
        lat: 40.1,
        lon: 29.13,
        elevation: 1850
      });
      expect(replacedUrls[1]).not.toContain("labHour=");
      expect(replacedUrls[1]).not.toContain("labSource=");
      expect(replacedUrls[1]).not.toContain("labMass=");
      expect(replacedUrls[1]).not.toContain("labLayer=");
    });
  });
});
