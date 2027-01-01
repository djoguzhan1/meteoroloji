import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => "/world"
}));

import LiveRadarMap from "../components/LiveRadarMap";
import WorldView from "../components/WorldView";
import { WeatherProvider } from "../context/WeatherContext";
import {
  BURSA_PHENOMENON_IDS,
  evaluateBursaBrain7Phenomena,
  inferBursaBrainRawLogitsAndProbs,
  type BursaBrainLocationFeatures,
  type BursaPhenomenonId
} from "../lib/bursa-brain-engine";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import {
  projectPointTo2x2RadarGrid,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import {
  BURSA_RADAR_ADAPTIVE_WINDOW_MS,
  createEmptyBursaRadarAdaptiveLedger,
  updateBursa24hAdaptiveRadarState,
  type Bursa22ThermoBaselineEntry
} from "../lib/bursa-radar-adaptive";
import { resetBursaRadarAdaptiveStoreForTests } from "../lib/bursa-radar-adaptive-store";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import { DEFAULT_LOCATION } from "../lib/weather-client";
import type {
  BursaRadarWarningPayload,
  GeoLocation,
  LightningProximityRadar,
  WeatherBundle
} from "../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "..");

function paintDbzCircle(
  grid: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx: number,
  dbz: number
): void {
  const x0 = Math.max(0, Math.round(cx - radiusPx));
  const x1 = Math.min(width - 1, Math.round(cx + radiusPx));
  const y0 = Math.max(0, Math.round(cy - radiusPx));
  const y1 = Math.min(height - 1, Math.round(cy + radiusPx));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= radiusPx * radiusPx) {
        const idx = y * width + x;
        if (dbz > grid[idx]) grid[idx] = dbz;
      }
    }
  }
}

function makeConvectiveThermoBaseline22(): Record<string, Bursa22ThermoBaselineEntry> {
  const out: Record<string, Bursa22ThermoBaselineEntry> = {};
  for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
    out[pt.districtKey] = {
      pointId: pt.id,
      districtKey: pt.districtKey,
      nameTr: pt.nameTr,
      subBasin: pt.subBasin,
      lat: pt.lat,
      lon: pt.lon,
      elevationM: pt.elevationM,
      temp2mC: pt.elevationM >= 1500 ? 10.0 : 21.5,
      wetBulbC: pt.elevationM >= 1500 ? 7.4 : 18.0,
      dewPointC: pt.elevationM >= 1500 ? 5.6 : 16.0,
      rhPct: 74,
      windSpeedKmh: 22,
      windGustKmh: 50,
      windDirDeg: 270,
      pressureMslHpa: 1007,
      pressureDelta3hHpa: -2.2,
      precipMmHr: 0,
      precip3hAccumMm: 0,
      precip24hAccumMm: 2,
      snowfallCmHr: 0,
      capeJkg: 1380,
      cinJkg: -12,
      liftedIndex: -4.6,
      kIndex: 34,
      lpiJkg: 5.1,
      bulkShear06Kt: 34,
      temp850C: 12.8,
      temp700C: -7.2,
      temp500C: -19.8,
      verticalVelocity700Ms: 0.5,
      freezingLevelM: 3450,
      snowLineM: 3200,
      meltingEnergyJkg: 490,
      marmaraSstC: 21.2,
      westBlackSeaSstC: 20.0,
      dualSeaFetchKm: 35,
      dekActive: false
    };
  }
  return out;
}

function makeBrainFeatures(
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
    temp2mC: 14.0,
    wetBulbC: 10.0,
    dewPointC: 6.5,
    rhPct: 60.0,
    windSpeedKmh: 10.0,
    windGustKmh: 18.0,
    windDirDeg: 45.0,
    pressureMslHpa: 1016.0,
    pressureDelta3hHpa: 0.2,
    precipMmHr: 0.0,
    precip3hAccumMm: 0.0,
    precip24hAccumMm: 0.0,
    snowfallCmHr: 0.0,
    radarDbz: 0.0,
    radarGrowthDbzPerMin: 0.0,
    radarAdvectionSpeedKmh: 18.0,
    radarAdvectionFromDeg: 270.0,
    capeJkg: 10.0,
    cinJkg: -20.0,
    liftedIndex: 3.5,
    kIndex: 12.0,
    lpiJkg: 0.0,
    bulkShear06Kt: 14.0,
    temp850C: 5.0,
    temp700C: -4.0,
    temp500C: -20.0,
    verticalVelocity700Ms: 0.0,
    freezingLevelM: 2400.0,
    snowLineM: 2180.0,
    meltingEnergyJkg: 120.0,
    marmaraSstC: 13.5,
    westBlackSeaSstC: 12.3,
    dualSeaFetchKm: 0.0,
    dekActive: false,
    adaptiveZrMultiplier: 1.0,
    adaptiveConfidence: 0.8,
    etaMinutes: null,
    ...overrides
  };
}

function makeClearLightningRadar(): LightningProximityRadar {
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
      { ringKm: 15, labelTr: "0–15 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
      { ringKm: 40, labelTr: "15–40 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
      { ringKm: 100, labelTr: "40–100 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" }
    ],
    cells: []
  };
}

function makeMinimalBundle(
  loc: GeoLocation,
  bursaBrainWarnings?: BursaRadarWarningPayload
): WeatherBundle {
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
      ageSeconds: 5
    },
    current: {
      time: "2026-12-10T19:00",
      temperature: 14,
      apparentTemperature: 13,
      wetBulbC: 11,
      humidity: 78,
      dewPoint: 10,
      pressure: 1009,
      pressureDelta3h: -1.5,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Basınç düşüyor",
      windSpeed: 20,
      windGusts: 38,
      windDirection: 270,
      beaufort: { scale: 4, label: "Orta Rüzgar" },
      cloudCover: 80,
      visibilityKm: 8,
      uvIndex: 1,
      uvLabel: "Düşük",
      precipitation: 4,
      precipProbability: 80,
      precipConsensus: { agreeingModels: 6, totalModels: 8, minMm: 2, medianMm: 4, maxMm: 7 },
      precipType: "rain",
      precipPhase: "rain",
      weatherCode: 63,
      condition: "Yağmurlu",
      isStorm: true,
      stormScore: 60,
      isDay: false,
      solarElevationDeg: -10,
      daylight: 0,
      sunrise: "08:05",
      sunset: "17:38",
      temp850hPa: 4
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
    hourly: [],
    daily: [],
    sounding: [],
    hourlySoundings: [],
    nativeConvective: { cape: 350, cin: -10, liftedIndex: -1.2, freezingLevelM: 2200 },
    snowAndLightning: {
      referenceElevationM: loc.elevation ?? 100,
      soilTempNowC: 10,
      roadTempNowC: 9.5,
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
    ...(bursaBrainWarnings ? { bursaBrainWarnings } : {}),
    hybrid: {
      activeModels: ["ecmwfIfs", "icon"],
      confidencePct: 88,
      tempSpreadC: 0.8,
      pressureSpreadHpa: 1.0,
      currentBreakdown: {
        temperature: { ecmwfIfs: 14, ecmwfAifs: 14, icon: 14, ukmo: 14, gfs: 14 },
        pressure: { ecmwfIfs: 1009, ecmwfAifs: 1009, icon: 1009, ukmo: 1009, gfs: 1009 },
        windSpeed: { ecmwfIfs: 20, ecmwfAifs: 20, icon: 20, ukmo: 20, gfs: 20 },
        temp850hPa: { ecmwfIfs: 4, ecmwfAifs: 4, icon: 4, ukmo: 4, gfs: 4 },
        precipitation: { ecmwfIfs: 4, ecmwfAifs: 4, icon: 4, ukmo: 4, gfs: 4 }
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
        currentRadarDbz: 40,
        currentRadarRainMmHr: 4,
        bursaTier1Online: loc.provinceCode === "TR-16" ? 12 : 0,
        ltbrIsolated: true,
        provinceCode: loc.provinceCode ?? "GLOBAL",
        calibrationTier: loc.provinceCode === "TR-16" ? "BURSA_FROZEN_V5" : "TIER_A_EMPIRICAL_WMO"
      }
    }
  };
}

function renderLiveRadarMapForProvince(
  provinceCode: string,
  provinceName: string,
  lat: number,
  lon: number,
  bursaWarnings: BursaRadarWarningPayload | null
): string {
  return renderToStaticMarkup(
    React.createElement(
      WeatherProvider,
      { initialBundle: null, initialLocation: DEFAULT_LOCATION },
      React.createElement(LiveRadarMap, {
        selectedLat: lat,
        selectedLon: lon,
        selectedProvinceCode: provinceCode,
        selectedProvinceName: provinceName,
        presetCities: [],
        onPickCoords: () => {},
        onPickCity: () => {},
        bursaWarnings
      })
    )
  );
}

describe("Black-Box Acceptance — Bursa Meteorological Brain & 24h Adaptive Radar (R1–R4)", () => {
  let tmpDataDir: string | null = null;
  let prevAtmosDataDir: string | undefined;

  beforeAll(() => {
    prevAtmosDataDir = process.env.ATMOS_DATA_DIR;
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-bursa-acc-"));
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
    if (tmpDataDir) {
      try {
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  it("R1: delivers zero-hallucination research plan & volumes covering all 7 phenomena, Bursa microclimates, and AUD-03 compliance", () => {
    const researchDir = path.join(REPO_ROOT, "docs", "research", "bursa-brain");
    const expectedVolumes = [
      "00-RESEARCH-PLAN.md",
      "01-BURSA-GEOGRAPHY-MICROCLIMATES.md",
      "02-CRYOSPHERE-PHENOMENA-MECHANICS.md",
      "03-CONVECTIVE-HYDRO-PHENOMENA-MECHANICS.md",
      "04-ADAPTIVE-RADAR-AND-COLAB-ARCHITECTURE.md"
    ];

    let combinedDocs = "";
    for (const fileName of expectedVolumes) {
      const fullPath = path.join(researchDir, fileName);
      expect(fs.existsSync(fullPath), `Missing research volume: ${fileName}`).toBe(true);
      const content = fs.readFileSync(fullPath, "utf-8");
      expect(content.length).toBeGreaterThan(5000);
      combinedDocs += "\n" + content;
    }

    // Provenance tags & non-fabrication protocol
    expect(combinedDocs).toContain("[LITERATURE]");
    expect(combinedDocs).toContain("[REPO-VERIFIED]");
    expect(combinedDocs).toContain("[ENGINEERING-THRESHOLD]");

    // Every target phenomenon & Bursa topographic factor must be covered
    for (const pid of BURSA_PHENOMENON_IDS) {
      expect(combinedDocs).toContain(pid);
    }
    expect(combinedDocs).toMatch(/Uludağ/);
    expect(combinedDocs).toMatch(/Lodos/i);
    expect(combinedDocs).toMatch(/Marmara/);
    expect(combinedDocs).toMatch(/DEK/);
    expect(combinedDocs).toMatch(/Lapa Lapa/i);
    expect(combinedDocs).toMatch(/Tipi/);

    // AUD-03 compliance: no ERA5-Land / archive-api leakage in app/components/context/lib/provinces
    const auditDirs = [
      path.join(REPO_ROOT, "app"),
      path.join(REPO_ROOT, "components"),
      path.join(REPO_ROOT, "context"),
      path.join(REPO_ROOT, "lib", "provinces")
    ];
    const checkNoEra5 = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) checkNoEra5(p);
        else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) {
          const text = fs.readFileSync(p, "utf-8");
          expect(text).not.toContain("archive-api.open-meteo.com");
          expect(text).not.toContain("era5_land");
        }
      }
    };
    for (const d of auditDirs) checkNoEra5(d);
  });

  it("R2: provides standalone Google Colab notebook + 7 distinct phenomenon heads + <1e-4 Python-TS parity on out-of-sample probes", () => {
    const trainScriptPath = path.join(REPO_ROOT, "ml", "bursa-brain", "train_bursa_brain.py");
    const colabPath = path.join(REPO_ROOT, "ml", "bursa-brain", "bursa_brain_colab.ipynb");
    const weightsPath = path.join(REPO_ROOT, "lib", "bursa-brain-weights.json");

    expect(fs.existsSync(trainScriptPath)).toBe(true);
    expect(fs.existsSync(colabPath)).toBe(true);
    expect(fs.existsSync(weightsPath)).toBe(true);

    const nb = JSON.parse(fs.readFileSync(colabPath, "utf-8")) as {
      nbformat: number;
      cells: Array<{ cell_type: string; source: string[] | string }>;
    };
    expect(nb.nbformat).toBe(4);
    expect(nb.cells.length).toBeGreaterThanOrEqual(5);

    const nbText = nb.cells
      .map((c) => (Array.isArray(c.source) ? c.source.join("") : c.source))
      .join("\n");
    // Standalone Colab compatibility: no hardcoded Windows repo paths, no sklearn imports
    expect(nbText).not.toMatch(/[A-Za-z]:\\\\Users\\\\/);
    expect(nbText).not.toMatch(/\b(import\s+sklearn|from\s+sklearn)\b/);
    expect(nbText).toContain("import torch");
    for (const pid of BURSA_PHENOMENON_IDS) {
      expect(nbText).toContain(pid);
    }

    // Distinct per-phenomenon activation across 7 Bursa probes (including null-imputed upper-air)
    const probes: Record<BursaPhenomenonId, BursaBrainLocationFeatures> = {
      snow: makeBrainFeatures({
        pointId: "tr-16-keles",
        districtKey: "keles",
        nameTr: "Keles",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        elevationM: 1063,
        temp2mC: -3.5,
        wetBulbC: -4.1,
        dewPointC: -4.9,
        rhPct: 90,
        precipMmHr: 2.4,
        precip3hAccumMm: 6.0,
        snowfallCmHr: 3.1,
        radarDbz: 27,
        temp850C: -6.5,
        temp700C: -16.0,
        temp500C: -32.5,
        meltingEnergyJkg: 0,
        etaMinutes: 0
      }),
      graupel: makeBrainFeatures({
        pointId: "bursa-mudanya-tr",
        districtKey: "mudanya",
        nameTr: "Mudanya",
        subBasin: "MARMARA_COAST_GULF",
        elevationM: 15,
        temp2mC: 1.5,
        wetBulbC: 0.3,
        dewPointC: -0.7,
        rhPct: 86,
        windSpeedKmh: 24,
        windGustKmh: 38,
        precipMmHr: 3.6,
        snowfallCmHr: 2.2,
        radarDbz: 36,
        capeJkg: 140,
        temp850C: -8.5,
        temp700C: -18.8,
        temp500C: -36.0,
        verticalVelocity700Ms: 0.3,
        meltingEnergyJkg: 4.0,
        dualSeaFetchKm: 110,
        dekActive: true,
        etaMinutes: 0
      }),
      heavy_large_flake_snow: makeBrainFeatures({
        temp2mC: 0.6,
        wetBulbC: 0.1,
        dewPointC: -0.3,
        rhPct: 95,
        windSpeedKmh: 10,
        windGustKmh: 18,
        precipMmHr: 5.2,
        precip3hAccumMm: 13.0,
        precip24hAccumMm: 26.0,
        snowfallCmHr: 4.4,
        radarDbz: 33,
        temp850C: -5.4,
        temp700C: -14.8,
        temp500C: -31.0,
        verticalVelocity700Ms: 0.22,
        freezingLevelM: 420,
        snowLineM: 200,
        meltingEnergyJkg: 4.5,
        etaMinutes: 0
      }),
      blizzard: makeBrainFeatures({
        pointId: "bursa-uludag-tr",
        districtKey: "uludag",
        nameTr: "Uludağ (Oteller / Zirve)",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        elevationM: 1850,
        temp2mC: -7.2,
        wetBulbC: -7.9,
        dewPointC: -8.6,
        rhPct: 92,
        windSpeedKmh: 56,
        windGustKmh: 84,
        precipMmHr: 3.5,
        snowfallCmHr: 4.3,
        radarDbz: 32,
        temp850C: -9.0,
        temp700C: -18.2,
        temp500C: -35.0,
        meltingEnergyJkg: 0,
        dekActive: true,
        etaMinutes: 0
      }),
      extreme_rainfall: makeBrainFeatures({
        pointId: "bursa-nilufer-tr",
        districtKey: "nilufer",
        nameTr: "Nilüfer",
        elevationM: 105,
        temp2mC: 11.8,
        wetBulbC: 10.9,
        dewPointC: 10.1,
        rhPct: 91,
        precipMmHr: 17.0,
        precip3hAccumMm: 45.0,
        precip24hAccumMm: 86.0,
        radarDbz: 45,
        capeJkg: 110,
        kIndex: 25,
        meltingEnergyJkg: 270,
        etaMinutes: 0
      }),
      flash_extreme_rainfall: makeBrainFeatures({
        pointId: "bursa-inegol-tr",
        districtKey: "inegol",
        nameTr: "İnegöl",
        subBasin: "EAST_YENISEHIR_INEGOL",
        elevationM: 295,
        temp2mC: 22.5,
        wetBulbC: 18.6,
        dewPointC: 16.8,
        rhPct: 73,
        windGustKmh: 50,
        precipMmHr: 35.0,
        precip3hAccumMm: 49.0,
        radarDbz: 54,
        radarGrowthDbzPerMin: 0.13,
        capeJkg: 1480,
        liftedIndex: -4.9,
        kIndex: 35,
        lpiJkg: 5.4,
        temp850C: 13.8,
        temp700C: 2.2,
        temp500C: -17.5,
        verticalVelocity700Ms: 0.56,
        meltingEnergyJkg: 550,
        etaMinutes: 0
      }),
      thunderstorm_lightning: makeBrainFeatures({
        pointId: "tr-16-orhaneli",
        districtKey: "orhaneli",
        nameTr: "Orhaneli",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        elevationM: 522,
        temp2mC: 17.8,
        wetBulbC: 14.2,
        dewPointC: 11.9,
        rhPct: 70,
        windGustKmh: 55,
        precipMmHr: 9.0,
        radarDbz: 47,
        capeJkg: 1200,
        liftedIndex: -4.3,
        kIndex: 33,
        lpiJkg: 4.9,
        bulkShear06Kt: 36,
        temp850C: 9.5,
        temp700C: -7.5,
        temp500C: -19.5,
        verticalVelocity700Ms: 0.42,
        meltingEnergyJkg: 430,
        etaMinutes: 10
      })
    };

    for (const pid of BURSA_PHENOMENON_IDS) {
      const ev = evaluateBursaBrain7Phenomena(probes[pid]);
      expect(ev.assessments[pid].thresholdCrossed, `${pid} must cross its threshold`).toBe(true);
    }

    // Null-imputation probe (all 9 nullable fields set to null)
    const nullProbe = makeBrainFeatures({
      pointId: "bursa-uludag-tr",
      districtKey: "uludag",
      nameTr: "Uludağ (Oteller / Zirve)",
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      elevationM: 1850,
      temp2mC: -5.2,
      wetBulbC: -5.8,
      dewPointC: -6.4,
      rhPct: 91,
      windSpeedKmh: 22,
      windGustKmh: 34,
      precipMmHr: 2.6,
      precip3hAccumMm: 6.8,
      precip24hAccumMm: 18.0,
      snowfallCmHr: 3.4,
      radarDbz: 28,
      meltingEnergyJkg: 0,
      temp850C: null,
      temp700C: null,
      temp500C: null,
      verticalVelocity700Ms: null,
      freezingLevelM: null,
      snowLineM: null,
      marmaraSstC: null,
      westBlackSeaSstC: null,
      etaMinutes: null
    });
    const nullEv = evaluateBursaBrain7Phenomena(nullProbe);
    expect(nullEv.assessments.snow.thresholdCrossed).toBe(true);

    // Verify Python PyTorch <-> TypeScript parity < 1e-4 on all 7 probes + nullProbe
    const allProbes = { ...probes, nullProbe };
    const pyScript = `
import json, sys
sys.path.insert(0, r"${path.join(REPO_ROOT, "ml", "bursa-brain")}")
import train_bursa_brain as brain
with open(r"${weightsPath}", "r", encoding="utf-8") as f:
    bundle = json.load(f)
payload = json.loads(sys.stdin.read())
print(json.dumps({k: brain.infer_single_sample(bundle, v) for k, v in payload.items()}))
`;
    const pyOut = JSON.parse(
      execFileSync("python", ["-c", pyScript], {
        input: JSON.stringify(allProbes),
        encoding: "utf8"
      })
    ) as Record<string, Record<string, { logit: number; probability: number }>>;

    for (const [probeName, probe] of Object.entries(allProbes)) {
      const tsOut = inferBursaBrainRawLogitsAndProbs(probe);
      for (const head of BURSA_PHENOMENON_IDS) {
        expect(Math.abs(tsOut[head].logit - pyOut[probeName][head].logit)).toBeLessThan(1e-4);
        expect(
          Math.abs(tsOut[head].probability - pyOut[probeName][head].probability)
        ).toBeLessThan(1e-4);
      }
    }
  }, 25_000);

  it("R3: 24-hour incoming radar simulation learns adaptively and renders symbols on LiveRadarMap ONLY when thresholds are crossed", () => {
    const t0 = Date.UTC(2026, 6, 20, 12, 0, 0);
    const quad = selectBursa2x2RadarTileQuad(270);
    const w = 1024;
    const h = 1024;
    const thermo = makeConvectiveThermoBaseline22();

    const mudPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "mudanya")!;
    const osmPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
    const inePt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "inegol")!;
    const mudProj = projectPointTo2x2RadarGrid(mudPt.lat, mudPt.lon, quad.originTx, quad.originTy);
    const osmProj = projectPointTo2x2RadarGrid(osmPt.lat, osmPt.lon, quad.originTx, quad.originTy);
    const ineProj = projectPointTo2x2RadarGrid(inePt.lat, inePt.lon, quad.originTx, quad.originTy);

    const speedMetersPerMin = (36 * 1000) / 60;
    const vxPxPerMin = speedMetersPerMin / mudProj.metersPerPixel;

    // Phase A (t = 0h): Clear / sub-threshold noise -> learningActive = false, 0 symbols rendered
    const clearGrid = new Float32Array(w * h);
    paintDbzCircle(clearGrid, w, h, osmProj.px, osmProj.py, 1, 10);
    const phaseA = updateBursa24hAdaptiveRadarState({
      ledger: createEmptyBursaRadarAdaptiveLedger(t0),
      nowMs: t0,
      radarFrameTimeMs: t0,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: clearGrid,
      prevGrid: clearGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(phaseA.warnings.learningActive).toBe(false);
    expect(phaseA.warnings.symbols).toEqual([]);
    const htmlA = renderLiveRadarMapForProvince(
      "TR-16",
      "Bursa",
      DEFAULT_LOCATION.lat,
      DEFAULT_LOCATION.lon,
      phaseA.warnings
    );
    expect(htmlA).not.toContain("bursa-radar-warnings-layer");
    expect(htmlA).not.toContain("bursa-warning-symbol-");

    // Phase B (t = +1h): Weak approaching echo (25 dBZ upwind, below severe convective thresholds)
    // Learning starts immediately, yet NO threshold symbols are emitted prematurely!
    const t1 = t0 + 60 * 60_000;
    const weakUpwindGrid = new Float32Array(w * h);
    paintDbzCircle(weakUpwindGrid, w, h, mudProj.px - vxPxPerMin * 35, mudProj.py, 3, 25);
    const phaseB = updateBursa24hAdaptiveRadarState({
      ledger: phaseA.ledger,
      nowMs: t1,
      radarFrameTimeMs: t1,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: weakUpwindGrid,
      prevGrid: clearGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(phaseB.systemEntered).toBe(true);
    expect(phaseB.warnings.learningActive).toBe(true);
    expect(phaseB.warnings.learningSampleCount).toBe(1);
    expect(phaseB.warnings.symbols).toEqual([]);
    const htmlB = renderLiveRadarMapForProvince(
      "TR-16",
      "Bursa",
      DEFAULT_LOCATION.lat,
      DEFAULT_LOCATION.lon,
      phaseB.warnings
    );
    expect(htmlB).toContain('data-testid="bursa-brain-status-pill"');
    expect(htmlB).not.toContain("bursa-radar-warnings-layer");

    // Phase C (t = +1h20m): System intensifies & strikes Osmangazi (52 dBZ) and approaches İnegöl (48 dBZ)
    const t2 = t1 + 20 * 60_000;
    const severeGrid = new Float32Array(w * h);
    paintDbzCircle(severeGrid, w, h, osmProj.px, osmProj.py, 4, 52);
    paintDbzCircle(severeGrid, w, h, ineProj.px - vxPxPerMin * 20, ineProj.py, 4, 48);
    const phaseC = updateBursa24hAdaptiveRadarState({
      ledger: phaseB.ledger,
      nowMs: t2,
      radarFrameTimeMs: t2,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: severeGrid,
      prevGrid: weakUpwindGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(phaseC.warnings.learningActive).toBe(true);
    expect(phaseC.warnings.learningSampleCount).toBe(2);
    expect(phaseC.warnings.symbols.length).toBeGreaterThanOrEqual(2);
    expect(phaseC.warnings.symbols.some((s) => s.districtKey === "osmangazi" && s.status === "active")).toBe(true);
    expect(phaseC.warnings.symbols.some((s) => s.districtKey === "inegol" && s.status === "approaching")).toBe(true);
    expect(phaseC.warnings.symbols.some((s) => s.districtKey === "iznik")).toBe(false);

    const htmlC = renderLiveRadarMapForProvince(
      "TR-16",
      "Bursa",
      DEFAULT_LOCATION.lat,
      DEFAULT_LOCATION.lon,
      phaseC.warnings
    );
    expect(htmlC).toContain('data-testid="bursa-radar-warnings-layer"');
    expect(htmlC).toContain("bursa-warning-symbol-");

    // Phase D (t = +3h30m): Dry for > 90 min -> activeSystem archived, 0 symbols rendered
    const t3 = t2 + 130 * 60_000;
    const emptyGrid = new Float32Array(w * h);
    const phaseD = updateBursa24hAdaptiveRadarState({
      ledger: phaseC.ledger,
      nowMs: t3,
      radarFrameTimeMs: t3,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: emptyGrid,
      prevGrid: emptyGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(phaseD.systemCleared).toBe(true);
    expect(phaseD.warnings.learningActive).toBe(false);
    expect(phaseD.warnings.symbols).toEqual([]);
    expect(phaseD.ledger.recentSystems24h).toHaveLength(1);
    const htmlD = renderLiveRadarMapForProvince(
      "TR-16",
      "Bursa",
      DEFAULT_LOCATION.lat,
      DEFAULT_LOCATION.lon,
      phaseD.warnings
    );
    expect(htmlD).not.toContain("bursa-radar-warnings-layer");

    // Phase E (t = +26h): Beyond 24h sliding window -> recentSystems24h & pointAdaptiveBias evicted
    const t4 = t0 + BURSA_RADAR_ADAPTIVE_WINDOW_MS + 2 * 3600_000;
    const phaseE = updateBursa24hAdaptiveRadarState({
      ledger: phaseD.ledger,
      nowMs: t4,
      radarFrameTimeMs: t4,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: emptyGrid,
      prevGrid: emptyGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270
    });
    expect(phaseE.ledger.recentSystems24h).toEqual([]);
    expect(Object.keys(phaseE.ledger.pointAdaptiveBias)).toEqual([]);
  });

  it("R4: enforces 11-file SHA-256 immutability lock, RED-05 client isolation, and TR-16 zero cross-province leakage", () => {
    // 1. 11 frozen Bursa files intact
    const immutability = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(immutability.ok).toBe(true);
    expect(immutability.checkedCount).toBe(11);

    // 2. RED-05 AST check on components/** and context/**
    const forbidden = [
      "node:",
      "bursa-brain-weights",
      "bursa-brain-engine",
      "bursa-radar-adaptive",
      "bursa-radar-adaptive-store",
      "cloud-kv"
    ];
    for (const relDir of ["components", "context"]) {
      const dirAbs = path.join(REPO_ROOT, relDir);
      for (const entry of fs.readdirSync(dirAbs)) {
        if (!/\.(ts|tsx)$/.test(entry)) continue;
        const fileAbs = path.join(dirAbs, entry);
        const sf = ts.createSourceFile(
          fileAbs,
          fs.readFileSync(fileAbs, "utf-8"),
          ts.ScriptTarget.Latest,
          false
        );
        const visit = (node: ts.Node) => {
          if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            const cl = node.importClause;
            const isTypeOnly = Boolean(
              cl &&
                (cl.isTypeOnly ||
                  (!cl.name &&
                    cl.namedBindings &&
                    ts.isNamedImports(cl.namedBindings) &&
                    cl.namedBindings.elements.length > 0 &&
                    cl.namedBindings.elements.every((e) => e.isTypeOnly)))
            );
            if (!isTypeOnly) {
              for (const bad of forbidden) {
                expect(node.moduleSpecifier.text).not.toContain(bad);
              }
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
    }

    // 3. Zero TR-16 leakage in TR-34, TR-06, GLOBAL UI surfaces
    const samplePayload: BursaRadarWarningPayload = {
      generatedAtIso: "2026-12-10T16:00:00.000Z",
      modelVersion: "bursa-brain-v2.0",
      windowHours: 24,
      learningActive: true,
      learningSampleCount: 3,
      learningConfidencePct: 84,
      activeSystemId: "sys-acc-1",
      activeSystemRegime: "CONVECTIVE",
      learnedZrMultiplier: 1.12,
      symbols: [
        {
          id: "sym-acc-osm",
          pointId: "bursa-osmangazi-etek-tr",
          districtKey: "osmangazi",
          nameTr: "Osmangazi",
          lat: 40.1965,
          lon: 29.0385,
          elevationM: 205,
          phenomenon: "thunderstorm_lightning",
          labelTr: "Oraj & Yıldırım",
          shortBadgeTr: "ORAJ",
          severity: "severe",
          probabilityPct: 92,
          confidencePct: 88,
          radarDbz: 51,
          etaMinutes: 0,
          status: "active",
          driversTr: ["LPI 5.1 J/kg"]
        }
      ]
    };

    for (const [code, name, lat, lon] of [
      ["TR-34", "İstanbul", 41.0082, 28.9784],
      ["TR-06", "Ankara", 39.9334, 32.8597],
      ["GLOBAL", "London", 51.5072, -0.1276]
    ] as const) {
      const mapHtml = renderLiveRadarMapForProvince(code, name, lat, lon, samplePayload);
      expect(mapHtml).not.toContain("bursa-radar-warnings-layer");
      expect(mapHtml).not.toContain("bursa-warning-symbol-");
      expect(mapHtml).not.toMatch(/Osmangazi|Bursa/i);

      const loc: GeoLocation = {
        id: `${code.toLowerCase()}-loc`,
        name,
        admin1: name,
        provinceCode: code,
        country: code === "GLOBAL" ? "UK" : "Türkiye",
        countryCode: code === "GLOBAL" ? "GB" : "TR",
        lat,
        lon,
        elevation: 40,
        timezone: "Europe/Istanbul"
      };
      const worldHtml = renderToStaticMarkup(
        React.createElement(
          WeatherProvider,
          { initialBundle: makeMinimalBundle(loc, samplePayload), initialLocation: loc },
          React.createElement(WorldView)
        )
      );
      expect(worldHtml).not.toContain("world-bursa-brain-alerts");
      expect(worldHtml).not.toMatch(/Osmangazi|Bursa/i);
    }
  }, 25_000);
});
