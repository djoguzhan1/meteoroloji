import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => "/world"
}));

import { GET as getRadarRoute } from "../app/api/radar/route";
import LiveRadarMap from "../components/LiveRadarMap";
import WorldView from "../components/WorldView";
import { WeatherProvider } from "../context/WeatherContext";
import {
  BURSA_PHENOMENON_IDS,
  evaluateBursaBrain7Phenomena,
  type BursaBrainLocationFeatures
} from "../lib/bursa-brain-engine";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import { projectPointTo2x2RadarGrid, selectBursa2x2RadarTileQuad } from "../lib/bursa-radar-2d";
import {
  BURSA_RADAR_ADAPTIVE_WINDOW_MS,
  BURSA_RADAR_DRY_RESET_MS,
  createEmptyBursaRadarAdaptiveLedger,
  evaluateBursaRadarWarningPayloadFromLedger,
  reconcileBursaWarningsWithLedger,
  updateBursa24hAdaptiveRadarState,
  type Bursa22ThermoBaselineEntry
} from "../lib/bursa-radar-adaptive";
import {
  resetBursaRadarAdaptiveStoreForTests,
  saveBursaRadarAdaptiveLedger
} from "../lib/bursa-radar-adaptive-store";
import { mergeBursaRadarWarnings } from "../lib/bursa-radar-warning-ui";
import { reanchorWeatherBundleToNow } from "../lib/forecast-resilience";
import * as weatherModule from "../lib/weather";
import type {
  BursaRadarWarningPayload,
  GeoLocation,
  LightningProximityRadar,
  WeatherBundle
} from "../lib/weather-types";

function makeBaseFeatures(
  overrides: Partial<BursaBrainLocationFeatures> = {}
): BursaBrainLocationFeatures {
  return {
    pointId: "bursa-osmangazi-etek-tr",
    districtKey: "osmangazi",
    nameTr: "Osmangazi",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    lat: 40.1965,
    lon: 29.0385,
    elevationM: 205,
    temp2mC: 12.0,
    wetBulbC: 8.5,
    dewPointC: 5.0,
    rhPct: 65,
    windSpeedKmh: 12,
    windGustKmh: 20,
    windDirDeg: 320,
    pressureMslHpa: 1014,
    pressureDelta3hHpa: -0.4,
    precipMmHr: 0,
    precip3hAccumMm: 0,
    precip24hAccumMm: 0,
    snowfallCmHr: 0,
    radarDbz: 0,
    radarGrowthDbzPerMin: 0,
    radarAdvectionSpeedKmh: 25,
    radarAdvectionFromDeg: 315,
    capeJkg: 10,
    cinJkg: -20,
    liftedIndex: 3.0,
    kIndex: 12,
    lpiJkg: 0,
    bulkShear06Kt: 16,
    temp850C: 3.0,
    temp700C: -6.0,
    temp500C: -22.0,
    verticalVelocity700Ms: 0.05,
    freezingLevelM: 2200,
    snowLineM: 1980,
    meltingEnergyJkg: 80,
    marmaraSstC: 12.0,
    westBlackSeaSstC: 10.8,
    dualSeaFetchKm: 0,
    dekActive: false,
    adaptiveZrMultiplier: 1.0,
    adaptiveConfidence: 0.78,
    etaMinutes: null,
    ...overrides
  };
}

function makeThermoBaseline22(
  mode: "convective" | "winter_cryo" | "dry_clear"
): Record<string, Bursa22ThermoBaselineEntry> {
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
        temp2mC: pt.elevationM >= 1500 ? 11.0 : 22.0,
        wetBulbC: pt.elevationM >= 1500 ? 8.5 : 18.0,
        dewPointC: pt.elevationM >= 1500 ? 6.5 : 16.0,
        rhPct: 74,
        windSpeedKmh: 22,
        windGustKmh: 54,
        windDirDeg: 315,
        pressureMslHpa: 1007,
        pressureDelta3hHpa: -2.4,
        precipMmHr: 0,
        precip3hAccumMm: 0,
        precip24hAccumMm: 4,
        snowfallCmHr: 0,
        capeJkg: 1450,
        cinJkg: -15,
        liftedIndex: -4.8,
        kIndex: 35,
        lpiJkg: 5.5,
        bulkShear06Kt: 34,
        temp850C: 12.5,
        temp700C: -7.5,
        temp500C: -20.5,
        verticalVelocity700Ms: 0.5,
        freezingLevelM: 3400,
        snowLineM: 3150,
        meltingEnergyJkg: 500,
        marmaraSstC: 21.5,
        westBlackSeaSstC: 20.3,
        dualSeaFetchKm: 40,
        dekActive: false
      };
    } else if (mode === "winter_cryo") {
      const isHigh = pt.elevationM >= 900;
      out[pt.districtKey] = {
        pointId: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        subBasin: pt.subBasin,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        temp2mC: isHigh ? -5.8 : 0.4,
        wetBulbC: isHigh ? -6.4 : -0.1,
        dewPointC: isHigh ? -7.0 : -0.6,
        rhPct: 93,
        windSpeedKmh: pt.districtKey === "uludag" ? 56 : 16,
        windGustKmh: pt.districtKey === "uludag" ? 84 : 26,
        windDirDeg: 325,
        pressureMslHpa: 1006,
        pressureDelta3hHpa: -2.1,
        precipMmHr: 0,
        precip3hAccumMm: 0,
        precip24hAccumMm: 10,
        snowfallCmHr: 0,
        capeJkg: 60,
        cinJkg: -10,
        liftedIndex: 0.5,
        kIndex: 20,
        lpiJkg: 0,
        bulkShear06Kt: 22,
        temp850C: -8.2,
        temp700C: -17.5,
        temp500C: -34.0,
        verticalVelocity700Ms: 0.24,
        freezingLevelM: 350,
        snowLineM: 120,
        meltingEnergyJkg: 1.5,
        marmaraSstC: 9.2,
        westBlackSeaSstC: 8.0,
        dualSeaFetchKm: 95,
        dekActive: true
      };
    } else {
      out[pt.districtKey] = {
        pointId: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        subBasin: pt.subBasin,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        temp2mC: 16.0,
        wetBulbC: 11.0,
        dewPointC: 6.5,
        rhPct: 54,
        windSpeedKmh: 10,
        windGustKmh: 16,
        windDirDeg: 45,
        pressureMslHpa: 1020,
        pressureDelta3hHpa: 0.4,
        precipMmHr: 0,
        precip3hAccumMm: 0,
        precip24hAccumMm: 0,
        snowfallCmHr: 0,
        capeJkg: 15,
        cinJkg: -40,
        liftedIndex: 4.5,
        kIndex: 10,
        lpiJkg: 0,
        bulkShear06Kt: 12,
        temp850C: 7.0,
        temp700C: -2.5,
        temp500C: -18.5,
        verticalVelocity700Ms: -0.05,
        freezingLevelM: 2800,
        snowLineM: 2580,
        meltingEnergyJkg: 180,
        marmaraSstC: 15.0,
        westBlackSeaSstC: 13.8,
        dualSeaFetchKm: 0,
        dekActive: false
      };
    }
  }
  return out;
}

function paintDbzCircle(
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

describe("Gate 2 Challenger — Adversarial Boundary, Adaptive Sequence & Isolation Probes", () => {
  let tmpDataDir = "";
  let prevAtmosDataDir: string | undefined;

  beforeAll(() => {
    prevAtmosDataDir = process.env.ATMOS_DATA_DIR;
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-bursa-challenger-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    resetBursaRadarAdaptiveStoreForTests({ clearDisk: true });
  });

  afterAll(() => {
    resetBursaRadarAdaptiveStoreForTests({ clearDisk: true });
    if (prevAtmosDataDir === undefined) {
      delete process.env.ATMOS_DATA_DIR;
    } else {
      process.env.ATMOS_DATA_DIR = prevAtmosDataDir;
    }
    if (tmpDataDir && fs.existsSync(tmpDataDir)) {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });

  describe("1. Boundary & Decoy Probes (7 Phenomena)", () => {
    it("enforces sharp wetBulbC boundaries for snow (<= 1.2) vs extreme_rainfall (> 1.2)", () => {
      const snowBoundary = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 1.9,
          wetBulbC: 1.2,
          dewPointC: 0.4,
          rhPct: 90,
          precipMmHr: 12.0,
          precip3hAccumMm: 26.0,
          snowfallCmHr: 3.0,
          radarDbz: 42,
          meltingEnergyJkg: 9.0,
          etaMinutes: 0
        })
      );
      expect(snowBoundary.assessments.snow.physicsGatePassed).toBe(true);
      expect(snowBoundary.assessments.extreme_rainfall.physicsGatePassed).toBe(false);

      const rainBoundary = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 2.0,
          wetBulbC: 1.21,
          dewPointC: 0.5,
          rhPct: 90,
          precipMmHr: 12.0,
          precip3hAccumMm: 26.0,
          snowfallCmHr: 0.0,
          radarDbz: 42,
          meltingEnergyJkg: 14.0,
          etaMinutes: 0
        })
      );
      expect(rainBoundary.assessments.snow.physicsGatePassed).toBe(false);
      expect(rainBoundary.assessments.extreme_rainfall.physicsGatePassed).toBe(true);
    });

    it("enforces blizzard wetBulbC <= 0.6 vs 0.61 and heavy_large_flake_snow [-1.2, 1.1] bounds", () => {
      const tipiAt060 = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          pointId: "bursa-uludag-tr",
          districtKey: "uludag",
          subBasin: "SOUTH_ULUDAG_MOUNTAIN",
          elevationM: 1850,
          temp2mC: 0.9,
          wetBulbC: 0.6,
          dewPointC: 0.1,
          rhPct: 94,
          windSpeedKmh: 38,
          windGustKmh: 58,
          precipMmHr: 2.5,
          snowfallCmHr: 2.2,
          radarDbz: 28,
          meltingEnergyJkg: 4.0,
          etaMinutes: 0
        })
      );
      expect(tipiAt060.assessments.blizzard.physicsGatePassed).toBe(true);
      expect(tipiAt060.assessments.heavy_large_flake_snow.physicsGatePassed).toBe(true);

      const tipiAt061 = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          pointId: "bursa-uludag-tr",
          districtKey: "uludag",
          subBasin: "SOUTH_ULUDAG_MOUNTAIN",
          elevationM: 1850,
          temp2mC: 0.9,
          wetBulbC: 0.61,
          dewPointC: 0.1,
          rhPct: 94,
          windSpeedKmh: 38,
          windGustKmh: 58,
          precipMmHr: 2.5,
          snowfallCmHr: 2.2,
          radarDbz: 28,
          meltingEnergyJkg: 4.0,
          etaMinutes: 0
        })
      );
      expect(tipiAt061.assessments.blizzard.physicsGatePassed).toBe(false);

      const lapaLow = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: -0.9,
          wetBulbC: -1.2,
          dewPointC: -1.6,
          rhPct: 95,
          precipMmHr: 3.5,
          snowfallCmHr: 3.2,
          radarDbz: 30,
          meltingEnergyJkg: 1.0,
          etaMinutes: 0
        })
      );
      expect(lapaLow.assessments.heavy_large_flake_snow.physicsGatePassed).toBe(true);

      const lapaTooCold = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: -1.0,
          wetBulbC: -1.21,
          dewPointC: -1.6,
          rhPct: 95,
          precipMmHr: 3.5,
          snowfallCmHr: 3.2,
          radarDbz: 30,
          meltingEnergyJkg: 1.0,
          etaMinutes: 0
        })
      );
      expect(lapaTooCold.assessments.heavy_large_flake_snow.physicsGatePassed).toBe(false);

      const lapaHigh = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 1.6,
          wetBulbC: 1.1,
          dewPointC: 0.5,
          rhPct: 92,
          precipMmHr: 3.5,
          snowfallCmHr: 3.2,
          radarDbz: 30,
          meltingEnergyJkg: 8.0,
          etaMinutes: 0
        })
      );
      expect(lapaHigh.assessments.heavy_large_flake_snow.physicsGatePassed).toBe(true);

      const lapaTooWarm = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 1.6,
          wetBulbC: 1.11,
          dewPointC: 0.5,
          rhPct: 92,
          precipMmHr: 3.5,
          snowfallCmHr: 3.2,
          radarDbz: 30,
          meltingEnergyJkg: 8.0,
          etaMinutes: 0
        })
      );
      expect(lapaTooWarm.assessments.heavy_large_flake_snow.physicsGatePassed).toBe(false);
    });

    it("suppresses virga / dry sub-cloud echo (radarDbz=35, precipMmHr=0.0, dewPointSpreadC=14)", () => {
      const virga = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 18.0,
          wetBulbC: 9.5,
          dewPointC: 4.0, // dewPointSpreadC = 14
          rhPct: 39,
          precipMmHr: 0.0,
          precip3hAccumMm: 0.0,
          precip24hAccumMm: 0.0,
          radarDbz: 35,
          capeJkg: 40,
          kIndex: 18,
          lpiJkg: 0,
          temp850C: 8.0,
          temp700C: -2.0,
          temp500C: -14.0,
          meltingEnergyJkg: 190,
          etaMinutes: 0
        })
      );
      for (const p of BURSA_PHENOMENON_IDS) {
        expect(virga.assessments[p].thresholdCrossed).toBe(false);
      }
      expect(virga.dominantPhenomenon).toBeNull();
    });

    it("gates graupel properly across temp700C = null vs -5.0 vs -12.0", () => {
      // With temp850C = 4.0 and temp700C = null -> temp700Eff = 4.0 - 9.2 = -5.2 (> -7.0 -> gate fails)
      const graupelNullWarm = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 2.2,
          wetBulbC: 1.3,
          dewPointC: 0.2,
          rhPct: 86,
          precipMmHr: 2.5,
          radarDbz: 34,
          capeJkg: 110,
          temp850C: 4.0,
          temp700C: null,
          temp500C: -22.0,
          verticalVelocity700Ms: 0.25,
          etaMinutes: 0
        })
      );
      expect(graupelNullWarm.assessments.graupel.physicsGatePassed).toBe(false);

      // Explicit temp700C = -5.0 -> gate fails (must be <= -7.0)
      const graupelWarm700 = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 2.2,
          wetBulbC: 1.3,
          dewPointC: 0.2,
          rhPct: 86,
          precipMmHr: 2.5,
          radarDbz: 34,
          capeJkg: 110,
          temp850C: -4.0,
          temp700C: -5.0,
          temp500C: -22.0,
          verticalVelocity700Ms: 0.25,
          etaMinutes: 0
        })
      );
      expect(graupelWarm700.assessments.graupel.physicsGatePassed).toBe(false);

      // Explicit temp700C = -12.0 -> gate passes and model triggers
      const graupelCold700 = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          temp2mC: 2.2,
          wetBulbC: 1.3,
          dewPointC: 0.2,
          rhPct: 86,
          precipMmHr: 2.5,
          radarDbz: 34,
          capeJkg: 110,
          temp850C: -6.0,
          temp700C: -12.0,
          temp500C: -28.0,
          verticalVelocity700Ms: 0.25,
          freezingLevelM: null,
          snowLineM: null,
          meltingEnergyJkg: 4,
          dekActive: true,
          dualSeaFetchKm: 90,
          etaMinutes: 0
        })
      );
      expect(graupelCold700.assessments.graupel.physicsGatePassed).toBe(true);
      expect(graupelCold700.assessments.graupel.thresholdCrossed).toBe(true);
    });

    it("triggers cold-season DEK thundersnow (CAPE=60, dekActive=true, temp700C=-15, radarDbz=32)", () => {
      const thundersnow = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          pointId: "bursa-mudanya-tr",
          districtKey: "mudanya",
          subBasin: "MARMARA_COAST_GULF",
          elevationM: 15,
          temp2mC: -0.4,
          wetBulbC: -0.9,
          dewPointC: -1.5,
          rhPct: 92,
          windSpeedKmh: 28,
          windGustKmh: 46,
          precipMmHr: 4.0,
          snowfallCmHr: 4.4,
          radarDbz: 32,
          radarGrowthDbzPerMin: 0.05,
          capeJkg: 60,
          lpiJkg: 0.65,
          temp850C: -9.5,
          temp700C: -15.0,
          temp500C: -33.0,
          verticalVelocity700Ms: 0.35,
          meltingEnergyJkg: 0,
          marmaraSstC: 9.5,
          dualSeaFetchKm: 115,
          dekActive: true,
          adaptiveConfidence: 0.78,
          etaMinutes: 0
        })
      );
      expect(thundersnow.assessments.thunderstorm_lightning.physicsGatePassed).toBe(true);
      expect(thundersnow.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);
    });

    it("remains finite and bounded under NaN / Infinity / extreme out-of-range inputs", () => {
      const extreme = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          elevationM: Number.NaN,
          temp2mC: Number.POSITIVE_INFINITY,
          wetBulbC: Number.NaN,
          dewPointC: Number.NEGATIVE_INFINITY,
          rhPct: 999,
          windSpeedKmh: -50,
          windGustKmh: Number.NaN,
          pressureMslHpa: 200,
          pressureDelta3hHpa: -999,
          precipMmHr: Number.NaN,
          precip3hAccumMm: Number.POSITIVE_INFINITY,
          precip24hAccumMm: -10,
          snowfallCmHr: Number.NaN,
          radarDbz: Number.POSITIVE_INFINITY,
          radarGrowthDbzPerMin: Number.NaN,
          radarAdvectionSpeedKmh: Number.NaN,
          capeJkg: 999999,
          cinJkg: -99999,
          liftedIndex: -999,
          kIndex: Number.NaN,
          lpiJkg: Number.POSITIVE_INFINITY,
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
          adaptiveZrMultiplier: Number.NaN,
          adaptiveConfidence: Number.NaN,
          etaMinutes: Number.NaN
        })
      );

      for (const p of BURSA_PHENOMENON_IDS) {
        const s = extreme.assessments[p];
        expect(Number.isFinite(s.probability)).toBe(true);
        expect(Number.isFinite(s.confidence)).toBe(true);
        expect(Number.isFinite(s.severityScore)).toBe(true);
        expect(s.probability).toBeGreaterThanOrEqual(0);
        expect(s.probability).toBeLessThanOrEqual(1);
        expect(s.confidence).toBeGreaterThanOrEqual(0);
        expect(s.confidence).toBeLessThanOrEqual(0.99);
        expect(s.severityScore).toBeGreaterThanOrEqual(0);
        expect(s.severityScore).toBeLessThanOrEqual(100);
      }
    });

    it("PROBE: negative etaMinutes (-5) should still obey hard dry suppression when precip=0 and dbz=0", () => {
      const dryNegEta = evaluateBursaBrain7Phenomena(
        makeBaseFeatures({
          precipMmHr: 0,
          radarDbz: 0,
          capeJkg: 400,
          lpiJkg: 1.5,
          temp700C: -10,
          temp500C: -22,
          etaMinutes: -5
        })
      );
      // Negative etaMinutes is invalid/non-approaching; all 7 phenomena must be suppressed
      for (const p of BURSA_PHENOMENON_IDS) {
        expect(dryNegEta.assessments[p].thresholdCrossed).toBe(false);
      }
      expect(dryNegEta.dominantPhenomenon).toBeNull();
    });
  });

  describe("2. 24-Hour Adaptive Radar Sequence Probes", () => {
    const quad = selectBursa2x2RadarTileQuad(315);
    const width = 1024;
    const height = 1024;
    const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
    const mudanyaProj = projectPointTo2x2RadarGrid(
      40.3753,
      28.8822,
      quad.originTx,
      quad.originTy,
      7,
      512
    );
    const osmangaziProj = projectPointTo2x2RadarGrid(
      40.1965,
      29.0385,
      quad.originTx,
      quad.originTy,
      7,
      512
    );
    const inegolProj = projectPointTo2x2RadarGrid(
      40.0781,
      29.5133,
      quad.originTx,
      quad.originTy,
      7,
      512
    );

    it("executes full 24h lifecycle: dry -> upwind entry -> overhead learning -> duplicate frame -> 95m dry reset -> >24h eviction", () => {
      const thermo = makeThermoBaseline22("convective");
      let ledger = createEmptyBursaRadarAdaptiveLedger(t0);

      // (a) Dry hours 0..3 -> 0 symbols, no activeSystem
      for (let m = 0; m <= 180; m += 60) {
        const dryGrid = new Float32Array(width * height);
        const res = updateBursa24hAdaptiveRadarState({
          ledger,
          nowMs: t0 + m * 60_000,
          radarFrameTimeMs: t0 + m * 60_000,
          radarAvailable: true,
          sector: quad.sector,
          originTx: quad.originTx,
          originTy: quad.originTy,
          width,
          height,
          intervalMin: 10,
          currGrid: dryGrid,
          prevGrid: null,
          advectionSpeedKmH: 36,
          advectionFromDeg: 315,
          thermoBaseline22: thermo
        });
        ledger = res.ledger;
        expect(ledger.activeSystem).toBeNull();
        expect(res.warnings.symbols).toHaveLength(0);
      }

      // (b) Approaching 48 dBZ storm upwind over Marmara (eta ~ 30-50 min, NW 315 deg at 36 km/h)
      const speedKmh = 36;
      const fromRad = (315 * Math.PI) / 180;
      const vxPxPerMin =
        ((-(speedKmh * 1000) / 60) * Math.sin(fromRad)) / mudanyaProj.metersPerPixel;
      const vyPxPerMin =
        (((speedKmh * 1000) / 60) * Math.cos(fromRad)) / mudanyaProj.metersPerPixel;

      const tUpwind = t0 + 190 * 60_000;
      const upwindGrid = new Float32Array(width * height);
      paintDbzCircle(
        upwindGrid,
        width,
        height,
        mudanyaProj.px - vxPxPerMin * 45,
        mudanyaProj.py - vyPxPerMin * 45,
        6,
        48
      );

      const resEnter = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: tUpwind,
        radarFrameTimeMs: tUpwind,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: upwindGrid,
        prevGrid: null,
        advectionSpeedKmH: speedKmh,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      ledger = resEnter.ledger;
      expect(resEnter.systemEntered).toBe(true);
      expect(ledger.activeSystem).not.toBeNull();
      expect(ledger.activeSystem!.sampleCount).toBe(1);
      expect(resEnter.warnings.symbols.length).toBeGreaterThan(0);
      const approachingSymbols = resEnter.warnings.symbols.filter(
        (s) => s.status === "approaching" && s.etaMinutes !== null && s.etaMinutes > 0 && s.etaMinutes <= 120
      );
      expect(approachingSymbols.length).toBeGreaterThan(0);

      // (c) Core overhead intensification + gauge mismatch -> learnedZrMultiplier adapts in [0.55, 1.85], confidence monotonic
      let prevConf = ledger.activeSystem!.learningConfidence;
      let prevZr = ledger.activeSystem!.learnedZrMultiplier;
      for (let step = 1; step <= 4; step++) {
        const frameTime = tUpwind + step * 10 * 60_000;
        const prevCoreGrid = new Float32Array(width * height);
        paintDbzCircle(prevCoreGrid, width, height, osmangaziProj.px - 2, osmangaziProj.py - 2, 7, 46 + step);
        const coreGrid = new Float32Array(width * height);
        paintDbzCircle(coreGrid, width, height, osmangaziProj.px, osmangaziProj.py, 7, 48 + step * 2);

        const gaugeMap = new Map<string, number>([
          ["osmangazi", 55],
          ["nilufer", 48]
        ]);
        const resStep = updateBursa24hAdaptiveRadarState({
          ledger,
          nowMs: frameTime,
          radarFrameTimeMs: frameTime,
          radarAvailable: true,
          sector: quad.sector,
          originTx: quad.originTx,
          originTy: quad.originTy,
          width,
          height,
          intervalMin: 10,
          currGrid: coreGrid,
          prevGrid: prevCoreGrid,
          advectionSpeedKmH: speedKmh,
          advectionFromDeg: 315,
          gaugeMmHrByDistrict: gaugeMap,
          thermoBaseline22: thermo
        });
        ledger = resStep.ledger;
        expect(ledger.activeSystem!.sampleCount).toBe(1 + step);
        expect(ledger.activeSystem!.learnedZrMultiplier).toBeGreaterThanOrEqual(0.55);
        expect(ledger.activeSystem!.learnedZrMultiplier).toBeLessThanOrEqual(1.85);
        expect(ledger.activeSystem!.learningConfidence).toBeGreaterThanOrEqual(prevConf);
        prevConf = ledger.activeSystem!.learningConfidence;
        prevZr = ledger.activeSystem!.learnedZrMultiplier;
      }
      expect(prevZr).not.toBe(1.0);

      // (d) Duplicate identical frame timestamp -> idempotent sampleCount
      const dupFrameTime = ledger.lastRadarFrameTimeMs;
      const dupGrid = new Float32Array(width * height);
      paintDbzCircle(dupGrid, width, height, osmangaziProj.px, osmangaziProj.py, 7, 54);
      const resDup = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: dupFrameTime + 30_000,
        radarFrameTimeMs: dupFrameTime,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: dupGrid,
        prevGrid: null,
        advectionSpeedKmH: speedKmh,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      ledger = resDup.ledger;
      expect(resDup.systemUpdated).toBe(false);
      expect(ledger.activeSystem!.sampleCount).toBe(5);

      // (e) 95 min dry gap -> activeSystem transitions to recentSystems24h and symbols drop to []
      const tDry95 = dupFrameTime + 95 * 60_000;
      expect(95 * 60_000).toBeGreaterThan(BURSA_RADAR_DRY_RESET_MS);
      const dryAfterGrid = new Float32Array(width * height);
      const resClear = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: tDry95,
        radarFrameTimeMs: tDry95,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: dryAfterGrid,
        prevGrid: null,
        advectionSpeedKmH: speedKmh,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      ledger = resClear.ledger;
      expect(resClear.systemCleared).toBe(true);
      expect(ledger.activeSystem).toBeNull();
      expect(ledger.recentSystems24h).toHaveLength(1);
      expect(resClear.warnings.symbols).toHaveLength(0);

      // (f) > 24h timestamp jump -> old systems evicted
      const tPast24h = tUpwind + BURSA_RADAR_ADAPTIVE_WINDOW_MS + 60_000;
      const resEvict = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: tPast24h,
        radarFrameTimeMs: tPast24h,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: dryAfterGrid,
        prevGrid: null,
        advectionSpeedKmH: speedKmh,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      expect(resEvict.ledger.activeSystem).toBeNull();
      expect(resEvict.ledger.recentSystems24h).toHaveLength(0);
    });

    it("PROBE: approaching upwind 48 dBZ squall line preceded by leading 20 dBZ anvil still detects upwind120Hit", () => {
      const thermo = makeThermoBaseline22("convective");
      const ledger = createEmptyBursaRadarAdaptiveLedger(t0);
      const speedKmh = 36;
      const fromRad = (315 * Math.PI) / 180;
      const vxPxPerMin =
        ((-(speedKmh * 1000) / 60) * Math.sin(fromRad)) / mudanyaProj.metersPerPixel;
      const vyPxPerMin =
        (((speedKmh * 1000) / 60) * Math.cos(fromRad)) / mudanyaProj.metersPerPixel;

      const grid = new Float32Array(width * height);
      // Wide 20 dBZ leading anvil band across Mudanya's NW upwind ray (~25 min upwind)
      for (let offset = -40; offset <= 40; offset += 4) {
        paintDbzCircle(
          grid,
          width,
          height,
          mudanyaProj.px - vxPxPerMin * 25 + offset,
          mudanyaProj.py - vyPxPerMin * 25 - offset,
          5,
          20
        );
      }
      // Severe 48 dBZ convective core behind it (~65 min upwind of Mudanya)
      paintDbzCircle(
        grid,
        width,
        height,
        mudanyaProj.px - vxPxPerMin * 65,
        mudanyaProj.py - vyPxPerMin * 65,
        6,
        48
      );

      const res = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: t0 + 60_000,
        radarFrameTimeMs: t0 + 60_000,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: grid,
        prevGrid: null,
        advectionSpeedKmH: speedKmh,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });

      expect(res.systemEntered).toBe(true);
      expect(res.ledger.activeSystem).not.toBeNull();
      const mudanyaSym = res.warnings.symbols.find((s) => s.districtKey === "mudanya");
      expect(mudanyaSym).toBeDefined();
      expect(mudanyaSym!.radarDbz).toBeGreaterThanOrEqual(40);
      expect(mudanyaSym!.etaMinutes).toBeGreaterThanOrEqual(50);
      expect(mudanyaSym!.etaMinutes).toBeLessThanOrEqual(120);
    });

    it("PROBE: cross-system stale pointAdaptiveBias isolation prevents System 1 ghost warnings during System 2", () => {
      const thermo = makeThermoBaseline22("convective");
      let ledger = createEmptyBursaRadarAdaptiveLedger(t0);

      // System 1 hits Inegol overhead (populates pointAdaptiveBias["inegol"])
      const sys1Grid = new Float32Array(width * height);
      paintDbzCircle(sys1Grid, width, height, inegolProj.px, inegolProj.py, 6, 48);
      const res1 = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: t0 + 60_000,
        radarFrameTimeMs: t0 + 60_000,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: sys1Grid,
        prevGrid: null,
        advectionSpeedKmH: 30,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      ledger = res1.ledger;
      expect(ledger.pointAdaptiveBias["inegol"]).toBeDefined();
      expect(res1.warnings.symbols.some((s) => s.districtKey === "inegol")).toBe(true);

      // Clear System 1 via 95 min dry frame (bias remains in 24h ledger)
      const tClear = t0 + 97 * 60_000;
      const resClear = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: tClear,
        radarFrameTimeMs: tClear,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: new Float32Array(width * height),
        prevGrid: null,
        advectionSpeedKmH: 30,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      ledger = resClear.ledger;
      expect(resClear.systemCleared).toBe(true);
      expect(ledger.pointAdaptiveBias["inegol"]).toBeDefined();

      // System 2 enters 15 min later over Mudanya ONLY (Inegol is dry)
      const tSys2 = tClear + 15 * 60_000;
      const sys2Grid = new Float32Array(width * height);
      paintDbzCircle(sys2Grid, width, height, mudanyaProj.px, mudanyaProj.py, 6, 50);
      const res2 = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: tSys2,
        radarFrameTimeMs: tSys2,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: sys2Grid,
        prevGrid: null,
        advectionSpeedKmH: 30,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      expect(res2.systemEntered).toBe(true);
      expect(res2.warnings.symbols.some((s) => s.districtKey === "inegol")).toBe(false);

      // Cold/ledger-only evaluation (radarAvailable=false path) must ALSO emit zero ghost warnings for Inegol
      const ledgerWarnings = evaluateBursaRadarWarningPayloadFromLedger({
        ledger: res2.ledger,
        nowMs: tSys2 + 30_000
      });
      expect(ledgerWarnings.symbols.some((s) => s.districtKey === "mudanya")).toBe(true);
      expect(ledgerWarnings.symbols.some((s) => s.districtKey === "inegol")).toBe(false);
    });

    it("PROBE: frozen-frame > 90 min dry reset clears activeSystem even when hasValidGrid=true and isNewFrame=false", () => {
      const thermo = makeThermoBaseline22("convective");
      const frameGrid = new Float32Array(width * height);
      paintDbzCircle(frameGrid, width, height, osmangaziProj.px, osmangaziProj.py, 6, 48);

      const tFrame = t0 + 60_000;
      const resEnter = updateBursa24hAdaptiveRadarState({
        ledger: createEmptyBursaRadarAdaptiveLedger(tFrame),
        nowMs: tFrame,
        radarFrameTimeMs: tFrame,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: frameGrid,
        prevGrid: null,
        advectionSpeedKmH: 30,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      expect(resEnter.systemEntered).toBe(true);
      expect(resEnter.ledger.activeSystem).not.toBeNull();

      // Same frozen radarFrameTimeMs repeated > 90 min later (hasValidGrid === true && isNewFrame === false)
      const tStalled = tFrame + 95 * 60_000;
      const resStalled = updateBursa24hAdaptiveRadarState({
        ledger: resEnter.ledger,
        nowMs: tStalled,
        radarFrameTimeMs: tFrame, // identical frame timestamp!
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: frameGrid,
        prevGrid: null,
        advectionSpeedKmH: 30,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });
      expect(resStalled.systemUpdated).toBe(false);
      expect(resStalled.systemCleared).toBe(true);
      expect(resStalled.ledger.activeSystem).toBeNull();
      expect(resStalled.ledger.recentSystems24h).toHaveLength(1);
      expect(resStalled.warnings.symbols).toHaveLength(0);
    });

    it("PROBE: evaluateBursaRadarWarningPayloadFromLedger & /api/radar?province=TR-16 on same frame preserve approaching upwind symbols", async () => {
      resetBursaRadarAdaptiveStoreForTests({ clearDisk: true });
      const thermo = makeThermoBaseline22("convective");
      const speedKmh = 36;
      const fromRad = (315 * Math.PI) / 180;
      const vxPxPerMin =
        ((-(speedKmh * 1000) / 60) * Math.sin(fromRad)) / mudanyaProj.metersPerPixel;
      const vyPxPerMin =
        (((speedKmh * 1000) / 60) * Math.cos(fromRad)) / mudanyaProj.metersPerPixel;

      const upwindGrid = new Float32Array(width * height);
      paintDbzCircle(
        upwindGrid,
        width,
        height,
        mudanyaProj.px - vxPxPerMin * 45,
        mudanyaProj.py - vyPxPerMin * 45,
        6,
        48
      );

      const frameMs = Date.now() - 120_000;
      const frameSec = Math.floor(frameMs / 1000);
      const exactFrameMs = frameSec * 1000;
      const res = updateBursa24hAdaptiveRadarState({
        ledger: createEmptyBursaRadarAdaptiveLedger(exactFrameMs),
        nowMs: exactFrameMs,
        radarFrameTimeMs: exactFrameMs,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width,
        height,
        intervalMin: 10,
        currGrid: upwindGrid,
        prevGrid: null,
        advectionSpeedKmH: speedKmh,
        advectionFromDeg: 315,
        thermoBaseline22: thermo
      });

      expect(res.warnings.symbols.length).toBeGreaterThan(0);
      saveBursaRadarAdaptiveLedger(res.ledger, { flushSync: true });

      // Simulate /api/radar?province=TR-16 called 5s later for the SAME frame timestamp
      vi.spyOn(weatherModule, "fetchRadarMetadata").mockResolvedValue({
        host: "https://tilecache.rainviewer.com",
        generated: frameSec,
        lastPastIndex: 0,
        frames: [{ time: frameSec, path: `/v2/radar/${frameSec}`, isForecast: false }],
        freshness: {
          status: "live",
          sourceTier: "live",
          fetchedAt: new Date(exactFrameMs).toISOString(),
          cachedAtMs: exactFrameMs,
          ageSeconds: 5
        }
      });

      const radarResp = await getRadarRoute(
        new NextRequest("http://localhost/api/radar?province=TR-16")
      );
      const radarJson = await radarResp.json();
      expect(radarJson.bursaWarnings?.learningActive).toBe(true);

      // Direct ledger evaluation & LiveRadarMap merge
      const fromLedger = evaluateBursaRadarWarningPayloadFromLedger({
        ledger: res.ledger,
        nowMs: exactFrameMs + 5_000
      });
      const merged = mergeBursaRadarWarnings(res.warnings, radarJson.bursaWarnings, "TR-16");
      expect(fromLedger.symbols.length).toBeGreaterThan(0);
      expect(radarJson.bursaWarnings.symbols.length).toBeGreaterThan(0);
      expect(merged?.symbols.length).toBeGreaterThan(0);

      resetBursaRadarAdaptiveStoreForTests({ clearDisk: true });
    });
  });

  describe("3. Cross-Province Isolation & Client Safety Probes", () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("never leaks Bursa warnings for TR-34, TR-06, TR-38, or GLOBAL in reanchor, UI, or /api/radar", async () => {
      const fakeWarnings: BursaRadarWarningPayload = {
        generatedAtIso: "2026-12-10T16:00:00.000Z",
        modelVersion: "bursa-brain-v2.0",
        windowHours: 24,
        learningActive: true,
        learningSampleCount: 4,
        learningConfidencePct: 82,
        activeSystemId: "bursa-sys-test",
        activeSystemRegime: "CONVECTIVE",
        learnedZrMultiplier: 1.12,
        symbols: [
          {
            id: "bursa-osmangazi-etek-tr::thunderstorm_lightning",
            pointId: "bursa-osmangazi-etek-tr",
            districtKey: "osmangazi",
            nameTr: "Osmangazi",
            lat: 40.1965,
            lon: 29.0385,
            elevationM: 205,
            phenomenon: "thunderstorm_lightning",
            labelTr: "Oraj ve Şimşek/Yıldırım",
            shortBadgeTr: "ORAJ",
            severity: "severe",
            probabilityPct: 91,
            confidencePct: 88,
            radarDbz: 50,
            etaMinutes: 0,
            status: "active",
            driversTr: ["LPI 5.0 J/kg", "CAPE 1400 J/kg"]
          }
        ]
      };

      const nonBursaLocs: Array<{ code: string; loc: GeoLocation }> = [
        {
          code: "TR-34",
          loc: {
            id: "tr-34-istanbul",
            name: "İstanbul",
            admin1: "İstanbul",
            provinceCode: "TR-34",
            country: "Türkiye",
            countryCode: "TR",
            lat: 41.0082,
            lon: 28.9784,
            elevation: 40,
            timezone: "Europe/Istanbul"
          }
        },
        {
          code: "TR-06",
          loc: {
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
          }
        },
        {
          code: "TR-38",
          loc: {
            id: "tr-38-erciyes",
            name: "Erciyes",
            admin1: "Kayseri",
            provinceCode: "TR-38",
            country: "Türkiye",
            countryCode: "TR",
            lat: 38.5312,
            lon: 35.4486,
            elevation: 2200,
            timezone: "Europe/Istanbul"
          }
        },
        {
          code: "GLOBAL",
          loc: {
            id: "gb-london",
            name: "London",
            admin1: "Greater London",
            provinceCode: "GLOBAL",
            country: "United Kingdom",
            countryCode: "GB",
            lat: 51.5072,
            lon: -0.1276,
            elevation: 20,
            timezone: "Europe/London"
          }
        }
      ];

      for (const { code, loc } of nonBursaLocs) {
        // LiveRadarMap SSR isolation even if bursaWarnings prop is forcefully passed
        const mapHtml = renderToStaticMarkup(
          React.createElement(
            WeatherProvider,
            null,
            React.createElement(LiveRadarMap, {
              selectedLat: loc.lat,
              selectedLon: loc.lon,
              selectedProvinceCode: loc.provinceCode,
              selectedProvinceName: loc.name,
              presetCities: [],
              onPickCoords: () => {},
              onPickCity: () => {},
              bursaWarnings: fakeWarnings
            })
          )
        );
        expect(mapHtml).not.toContain("bursa-radar-warnings-layer");
        expect(mapHtml).not.toContain("bursa-brain-status-pill");
        expect(mapHtml).not.toContain("bursa-warning-symbol-");

        // Reanchor isolation even if a contaminated bundle carried bursaBrainWarnings
        const contaminated = {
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
            ageSeconds: 5
          },
          current: {
            time: "2026-12-10T19:00",
            temperature: 12,
            apparentTemperature: 11,
            wetBulbC: 8,
            humidity: 60,
            dewPoint: 5,
            pressure: 1015,
            pressureDelta3h: 0,
            pressureTrend: "sabit",
            pressureTrendDetail: "Sabit",
            windSpeed: 10,
            windGusts: 16,
            windDirection: 270,
            beaufort: { scale: 2, label: "Hafif" },
            cloudCover: 20,
            visibilityKm: 10,
            uvIndex: 0,
            uvLabel: "Düşük",
            precipitation: 0,
            precipProbability: 0,
            precipType: "none",
            precipPhase: "none",
            weatherCode: 1,
            condition: "Az Bulutlu",
            isStorm: false,
            stormScore: 0,
            cape: 0,
            liftedIndex: 3,
            cin: 0,
            freezingLevelM: 2500,
            snowLineElevationM: 2200,
            isDay: false
          },
          airQuality: null,
          hourly: [],
          minutely15: [],
          daily: [],
          subseasonal: null,
          sounding: [],
          hourlySoundings: [],
          nativeConvective: { cape: 0, cin: 0, liftedIndex: 3, freezingLevelM: 2500, lightningPotential: 0 },
          storm: {
            severity: "none",
            score: 0,
            title: "Sakin",
            summary: "Sakin",
            drivers: [],
            cape: 0,
            cin: 0,
            liftedIndex: 3,
            lightningPotential: 0,
            peakWindGusts: 16,
            peakPrecipRate: 0,
            hasHailRisk: false,
            hasConvectiveThreat: false
          },
          hybrid: {
            activeModels: ["ecmwf_ifs"],
            weights: {
              ecmwf_ifs: 1,
              ecmwf_aifs: 0,
              icon_seamless: 0,
              gfs_seamless: 0,
              gem_seamless: 0,
              meteofrance_seamless: 0,
              jma_seamless: 0,
              ukmo_seamless: 0
            },
            weightsLabel: "ECMWF",
            confidenceScore: 90,
            confidenceLabel: "Yüksek",
            tempSpreadC: 0.5,
            precipSpreadMm: 0.1,
            windSpreadKmh: 2,
            leadTimeHour: 0,
            verdict: "Normal",
            modelSnapshots: []
          },
          bursaBrainWarnings: fakeWarnings
        } as unknown as WeatherBundle;

        const reanchored = reanchorWeatherBundleToNow(
          contaminated,
          Date.UTC(2026, 11, 10, 16, 1, 0)
        );
        expect(reanchored.bursaBrainWarnings).toBeUndefined();

        // /api/radar without ?province=TR-16 never emits bursaWarnings
        vi.spyOn(weatherModule, "fetchRadarMetadata").mockResolvedValue({
          host: "https://tilecache.rainviewer.com",
          generated: 1796918400,
          lastPastIndex: 0,
          frames: [{ time: 1796918400, path: "/v2/radar/1796918400", isForecast: false }],
          freshness: {
            status: "live",
            sourceTier: "live",
            fetchedAt: "2026-12-10T16:00:00.000Z",
            cachedAtMs: Date.UTC(2026, 11, 10, 16, 0, 0),
            ageSeconds: 0
          }
        });

        const req = new NextRequest(`http://localhost/api/radar?province=${code}`);
        const resp = await getRadarRoute(req);
        const json = await resp.json();
        expect(json.bursaWarnings).toBeUndefined();
      }

      // Default /api/radar without query parameter
      const defaultResp = await getRadarRoute(new NextRequest("http://localhost/api/radar"));
      const defaultJson = await defaultResp.json();
      expect(defaultJson.bursaWarnings).toBeUndefined();
    });

    it("enforces RED-05 client bundle isolation across warning UI & map components", () => {
      const repoRoot = path.resolve(__dirname, "..");
      const files = [
        "lib/bursa-radar-warning-ui.ts",
        "components/LiveRadarMap.tsx",
        "components/WorldView.tsx"
      ];

      for (const relPath of files) {
        const src = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
        const pre = ts.preProcessFile(src, true, true);
        for (const imp of pre.importedFiles) {
          expect(imp.fileName).not.toMatch(/^node:/);
          expect(imp.fileName).not.toMatch(/bursa-brain-engine/);
          expect(imp.fileName).not.toMatch(/bursa-brain-weights\.json/);
          expect(imp.fileName).not.toMatch(/bursa-radar-adaptive/);
        }
      }
      // Verify WorldView doesn't crash on non-Bursa location
      expect(typeof WorldView).toBe("function");
    });
  });
});
