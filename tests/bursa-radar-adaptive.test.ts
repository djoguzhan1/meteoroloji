import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getRadarRoute } from "../app/api/radar/route";
import { GET as getWeatherRoute } from "../app/api/weather/route";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import {
  evaluateBursa2dRadarFieldForTargetAnd22Points,
  projectPointTo2x2RadarGrid,
  resetBursa2dRadarCacheForTests,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import {
  BURSA_RADAR_ADAPTIVE_WINDOW_MS,
  BURSA_RADAR_DRY_RESET_MS,
  computeBursaLearningConfidence,
  createEmptyBursaRadarAdaptiveLedger,
  updateBursa24hAdaptiveRadarState,
  type Bursa22ThermoBaselineEntry
} from "../lib/bursa-radar-adaptive";
import {
  CLOUD_BURSA_RADAR_ADAPTIVE_KEY,
  flushAllPendingBursaRadarAdaptiveSync,
  flushPendingBursaRadarAdaptiveToCloud,
  hydrateBursaRadarAdaptiveFromCloud,
  loadBursaRadarAdaptiveLedger,
  resetBursaRadarAdaptiveStoreForTests,
  resolveBursaRadarAdaptiveCloudKey,
  resolveBursaRadarAdaptivePath,
  saveBursaRadarAdaptiveLedger
} from "../lib/bursa-radar-adaptive-store";
import {
  type CloudKvBatchWriteItem,
  type CloudKvTransport,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import { reanchorWeatherBundleToNow } from "../lib/forecast-resilience";
import { resetMetarCacheForTests } from "../lib/metar-verify";
import { CORE_MODEL_META } from "../lib/model-registry";
import { resetOpenMeteoClientForTests } from "../lib/open-meteo-client";
import { resetMgmNationalCachesForTests } from "../lib/provinces/mgm-national-live";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import { resetSnapshotStoreForTests } from "../lib/snapshot-store";
import { resetStateLedgerForTests } from "../lib/state-ledger";
import { resetSynopticCubeForTests } from "../lib/synoptic-cube";
import {
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../lib/weather";

function createInMemoryCloudKv() {
  const store = new Map<string, { value: string; ttlSeconds: number }>();
  const transport: CloudKvTransport = {
    async get(key: string) {
      return store.get(key)?.value ?? null;
    },
    async set(key: string, encodedValue: string, ttlSeconds: number) {
      store.set(key, { value: encodedValue, ttlSeconds });
      return true;
    },
    async mget(keys: string[]) {
      return keys.map((k) => store.get(k)?.value ?? null);
    },
    async mset(entries: CloudKvBatchWriteItem[]) {
      for (const item of entries) {
        store.set(item.key, {
          value: item.encodedValue,
          ttlSeconds: item.ttlSeconds
        });
      }
      return entries.length;
    }
  };
  return { store, transport };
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
        temp2mC: pt.elevationM >= 1500 ? 9.5 : 21.0,
        wetBulbC: pt.elevationM >= 1500 ? 7.2 : 17.5,
        dewPointC: pt.elevationM >= 1500 ? 5.5 : 15.6,
        rhPct: 74,
        windSpeedKmh: 22,
        windGustKmh: 52,
        windDirDeg: 270,
        pressureMslHpa: 1008,
        pressureDelta3hHpa: -2.4,
        precipMmHr: 0,
        precip3hAccumMm: 0,
        precip24hAccumMm: 4,
        snowfallCmHr: 0,
        capeJkg: 1350,
        cinJkg: -15,
        liftedIndex: -4.5,
        kIndex: 34,
        lpiJkg: 5.0,
        bulkShear06Kt: 34,
        temp850C: 12.5,
        temp700C: -7.0,
        temp500C: -19.5,
        verticalVelocity700Ms: 0.48,
        freezingLevelM: 3400,
        snowLineM: 3150,
        meltingEnergyJkg: 480,
        marmaraSstC: 21.0,
        westBlackSeaSstC: 19.8,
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
        windDirDeg: 20,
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
        if (dbzValue > grid[idx]) {
          grid[idx] = dbzValue;
        }
      }
    }
  }
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodeSyntheticRgbaPng(
  width: number,
  height: number,
  fillPixel: (x: number, y: number) => [number, number, number, number]
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fillPixel(x, y);
      const idx = rowStart + 1 + x * 4;
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }
  const idat = zlib.deflateSync(raw);
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", idat);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(
    sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  for (const part of [sig, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

describe("ATMOS v5 M3 — 24-Hour Adaptive Radar Learning State Engine & Backend Integration", () => {
  let suiteTmpDir = "";
  let tmpDataDir = "";
  const savedSuiteEnv: Record<string, string | undefined> = {};
  const savedEnv: Record<string, string | undefined> = {};
  const trackedKeys = [
    "ATMOS_DATA_DIR",
    "ATMOS_DISABLE_CLOUD_KV",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN"
  ];

  beforeAll(() => {
    for (const k of trackedKeys) savedSuiteEnv[k] = process.env[k];
    suiteTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-m3-suite-"));
    process.env.ATMOS_DATA_DIR = suiteTmpDir;
  });

  afterAll(() => {
    for (const k of trackedKeys) {
      if (savedSuiteEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedSuiteEnv[k];
    }
    try {
      if (suiteTmpDir) fs.rmSync(suiteTmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  beforeEach(() => {
    for (const k of trackedKeys) savedEnv[k] = process.env[k];
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-m3-adaptive-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    delete process.env.ATMOS_DISABLE_CLOUD_KV;
    process.env.UPSTASH_REDIS_REST_URL = "https://m3-mock.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "m3-mock-token";

    resetCloudKvForTests();
    resetOpenMeteoClientForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaRadarAdaptiveStoreForTests();
    resetWeatherRuntimeCachesForTests();
    resetMetarCacheForTests();
    resetMgmNationalCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetCloudKvForTests();
    resetOpenMeteoClientForTests();
    resetSynopticCubeForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaRadarAdaptiveStoreForTests();
    resetWeatherRuntimeCachesForTests();
    resetMetarCacheForTests();
    resetMgmNationalCachesForTests();
    for (const k of trackedKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("1. Immediate entry on Frame 1 (Bursa core >= 18 dBZ >= 6 px AND upwind >= 24 dBZ >= 4 px with ETA <= 120m) + clutter rejection", () => {
    const t0 = Date.UTC(2026, 6, 15, 14, 0, 0);
    const quad = selectBursa2x2RadarTileQuad(270); // westerly flow
    const w = 1024;
    const h = 1024;
    const thermo = makeThermoBaseline22("convective");

    // Case A: Clutter-only (3 isolated pixels inside Bursa) -> must NOT trigger system entry
    const clutterGrid = new Float32Array(w * h);
    const osmProj = projectPointTo2x2RadarGrid(40.1965, 29.0385, quad.originTx, quad.originTy);
    const ox = Math.round(osmProj.px);
    const oy = Math.round(osmProj.py);
    clutterGrid[oy * w + ox] = 28;
    clutterGrid[oy * w + ox + 1] = 28;
    clutterGrid[(oy + 1) * w + ox] = 28; // only 3 pixels

    const clutterRes = updateBursa24hAdaptiveRadarState({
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
      currGrid: clutterGrid,
      prevGrid: clutterGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(clutterRes.systemEntered).toBe(false);
    expect(clutterRes.ledger.activeSystem).toBeNull();
    expect(clutterRes.warnings.symbols).toEqual([]);

    // Case B: Upwind cell (>= 24 dBZ, >= 4 pixels) ~30 min west of Mudanya (eta <= 120 min) -> immediate Frame 1 entry!
    const mudanyaPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "mudanya")!;
    const mudProj = projectPointTo2x2RadarGrid(
      mudanyaPt.lat,
      mudanyaPt.lon,
      quad.originTx,
      quad.originTy
    );
    const speedMetersPerMin = (36 * 1000) / 60; // 600 m/min
    const vxPxPerMin = speedMetersPerMin / mudProj.metersPerPixel; // fromDeg=270 -> moving East (+x)
    const upwindX = mudProj.px - vxPxPerMin * 30; // 30 min upwind!
    const upwindY = mudProj.py;

    const upwindGrid = new Float32Array(w * h);
    paintDbzBlock(upwindGrid, w, h, upwindX, upwindY, 4, 48);

    const upwindRes = updateBursa24hAdaptiveRadarState({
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
      currGrid: upwindGrid,
      prevGrid: upwindGrid,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });

    expect(upwindRes.systemEntered).toBe(true);
    expect(upwindRes.ledger.activeSystem).not.toBeNull();
    expect(upwindRes.ledger.activeSystem!.sampleCount).toBe(1);
    expect(upwindRes.ledger.activeSystem!.learningConfidence).toBeCloseTo(
      computeBursaLearningConfidence(1, 48),
      3
    );
    expect(upwindRes.warnings.learningActive).toBe(true);
    const mudSymbol = upwindRes.warnings.symbols.find((s) => s.districtKey === "mudanya");
    expect(mudSymbol).toBeDefined();
    expect(mudSymbol!.status).toBe("approaching");
    expect(mudSymbol!.etaMinutes).toBeGreaterThan(0);
    expect(mudSymbol!.etaMinutes).toBeLessThanOrEqual(40);

    // Case C: Inside Bursa core (>= 18 dBZ over >= 6 clustered pixels) -> immediate Frame 1 entry!
    const coreGrid = new Float32Array(w * h);
    paintDbzBlock(coreGrid, w, h, ox, oy, 3, 22);
    const coreRes = updateBursa24hAdaptiveRadarState({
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
      currGrid: coreGrid,
      prevGrid: coreGrid,
      advectionSpeedKmH: 20,
      advectionFromDeg: 270,
      thermoBaseline22: makeThermoBaseline22("winter_cryo")
    });
    expect(coreRes.systemEntered).toBe(true);
    expect(coreRes.ledger.activeSystem!.sampleCount).toBe(1);
    expect(coreRes.ledger.activeSystem!.regime).toBe("CRYOSPHERE_DEK");
  });

  it("2. Progressive 24h online learning updates (sampleCount, learnedZrMultiplier, learningConfidence) + idempotency + dry > 90m & > 24h eviction", () => {
    const t0 = Date.UTC(2026, 6, 15, 14, 0, 0);
    const quad = selectBursa2x2RadarTileQuad(270);
    const w = 1024;
    const h = 1024;
    const thermo = makeThermoBaseline22("convective");
    const osmProj = projectPointTo2x2RadarGrid(40.1965, 29.0385, quad.originTx, quad.originTy);

    const prevGrid = new Float32Array(w * h);
    paintDbzBlock(prevGrid, w, h, osmProj.px - 4, osmProj.py, 5, 42);
    const currGrid = new Float32Array(w * h);
    paintDbzBlock(currGrid, w, h, osmProj.px, osmProj.py, 6, 50);

    const gauges = new Map<string, number>([["osmangazi", 95.0]]);
    let ledger = createEmptyBursaRadarAdaptiveLedger(t0);

    // Frame 1
    const r1 = updateBursa24hAdaptiveRadarState({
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
      currGrid,
      prevGrid,
      advectionSpeedKmH: 24,
      advectionFromDeg: 270,
      gaugeMmHrByDistrict: gauges,
      thermoBaseline22: thermo
    });
    expect(r1.ledger.activeSystem!.sampleCount).toBe(1);
    const conf1 = r1.ledger.activeSystem!.learningConfidence;
    const zr1 = r1.ledger.activeSystem!.learnedZrMultiplier;
    expect(zr1).toBeGreaterThan(1.0);
    expect(zr1).toBeLessThanOrEqual(1.85);

    // Duplicate same frame timestamp -> idempotent (sampleCount remains 1!)
    const rDup = updateBursa24hAdaptiveRadarState({
      ledger: r1.ledger,
      nowMs: t0 + 60_000,
      radarFrameTimeMs: t0,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid,
      prevGrid,
      advectionSpeedKmH: 24,
      advectionFromDeg: 270,
      gaugeMmHrByDistrict: gauges,
      thermoBaseline22: thermo
    });
    expect(rDup.ledger.activeSystem!.sampleCount).toBe(1);

    // Frames 2 & 3 -> progressive sampleCount, increasing learningConfidence, refined Z-R multiplier
    ledger = rDup.ledger;
    for (let step = 1; step <= 2; step++) {
      const fMs = t0 + step * 10 * 60_000;
      const nxt = updateBursa24hAdaptiveRadarState({
        ledger,
        nowMs: fMs,
        radarFrameTimeMs: fMs,
        radarAvailable: true,
        sector: quad.sector,
        originTx: quad.originTx,
        originTy: quad.originTy,
        width: w,
        height: h,
        intervalMin: 10,
        currGrid,
        prevGrid,
        advectionSpeedKmH: 24,
        advectionFromDeg: 270,
        gaugeMmHrByDistrict: gauges,
        thermoBaseline22: thermo
      });
      ledger = nxt.ledger;
    }
    expect(ledger.activeSystem!.sampleCount).toBe(3);
    expect(ledger.activeSystem!.learningConfidence).toBeGreaterThan(conf1);
    expect(ledger.activeSystem!.learnedZrMultiplier).toBeGreaterThan(zr1);
    expect(ledger.pointAdaptiveBias["osmangazi"].sampleCount).toBe(3);

    // Dry frame at +40 min (<= 90 min grace window): activeSystem kept, but symbols = []
    const dryGrid = new Float32Array(w * h);
    const tDry40 = t0 + 60 * 60_000;
    const rDry40 = updateBursa24hAdaptiveRadarState({
      ledger,
      nowMs: tDry40,
      radarFrameTimeMs: tDry40,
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
    expect(rDry40.ledger.activeSystem).not.toBeNull();
    expect(rDry40.warnings.symbols).toEqual([]);

    // Dry frame at +115 min (> 90 min since lastUpdatedAtMs = t0 + 20m): activeSystem transitions to recentSystems24h
    const tDryClear = t0 + 115 * 60_000;
    const rCleared = updateBursa24hAdaptiveRadarState({
      ledger: rDry40.ledger,
      nowMs: tDryClear,
      radarFrameTimeMs: tDryClear,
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
    expect(rCleared.systemCleared).toBe(true);
    expect(rCleared.ledger.activeSystem).toBeNull();
    expect(rCleared.ledger.recentSystems24h.length).toBe(1);
    expect(rCleared.warnings.learningActive).toBe(false);
    expect(rCleared.warnings.symbols).toEqual([]);

    // Frozen-frame > 90 min check: stalled identical radarFrameTimeMs with valid grid still resets after > 90m
    const rStalledReset = updateBursa24hAdaptiveRadarState({
      ledger,
      nowMs: t0 + 115 * 60_000,
      radarFrameTimeMs: t0 + 20 * 60_000, // identical to lastRadarFrameTimeMs!
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid,
      prevGrid,
      advectionSpeedKmH: 24,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(rStalledReset.systemCleared).toBe(true);
    expect(rStalledReset.ledger.activeSystem).toBeNull();

    // Cross-system stale pointAdaptiveBias guard: System 2 over İnegöl must NOT emit ghost Osmangazi warning from System 1's bias
    const tSys2 = t0 + 130 * 60_000;
    const ineProj2 = projectPointTo2x2RadarGrid(40.0781, 29.5133, quad.originTx, quad.originTy);
    const sys2Grid = new Float32Array(w * h);
    paintDbzBlock(sys2Grid, w, h, ineProj2.px, ineProj2.py, 5, 50);
    const rSys2 = updateBursa24hAdaptiveRadarState({
      ledger: rStalledReset.ledger,
      nowMs: tSys2,
      radarFrameTimeMs: tSys2,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: sys2Grid,
      prevGrid: sys2Grid,
      advectionSpeedKmH: 24,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(rSys2.systemEntered).toBe(true);
    const rSys2Offline = updateBursa24hAdaptiveRadarState({
      ledger: rSys2.ledger,
      nowMs: tSys2 + 60_000,
      radarFrameTimeMs: tSys2 + 60_000,
      radarAvailable: false,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: null,
      prevGrid: null,
      advectionSpeedKmH: 24,
      advectionFromDeg: 270,
      thermoBaseline22: thermo
    });
    expect(rSys2Offline.warnings.symbols.some((s) => s.districtKey === "osmangazi")).toBe(false);
    expect(rSys2Offline.warnings.symbols.some((s) => s.districtKey === "inegol")).toBe(true);

    // > 24h rolling window eviction (last pointAdaptiveBias sample was at t0 + 20m)
    const tAfter24h = t0 + BURSA_RADAR_ADAPTIVE_WINDOW_MS + 30 * 60_000;
    const rExpired = updateBursa24hAdaptiveRadarState({
      ledger: rCleared.ledger,
      nowMs: tAfter24h,
      radarFrameTimeMs: tAfter24h,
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
      advectionFromDeg: 270
    });
    expect(rExpired.ledger.recentSystems24h).toEqual([]);
    expect(Object.keys(rExpired.ledger.pointAdaptiveBias)).toEqual([]);
  });

  it("3. Location-specific threshold symbols: active over Osmangazi, approaching İnegöl, dry suppression over Karacabey/İznik", () => {
    const t0 = Date.UTC(2026, 6, 15, 15, 0, 0);
    const quad = selectBursa2x2RadarTileQuad(270);
    const w = 1024;
    const h = 1024;
    const thermo = makeThermoBaseline22("convective");

    const osmPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
    const inegolPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "inegol")!;
    const osmProj = projectPointTo2x2RadarGrid(osmPt.lat, osmPt.lon, quad.originTx, quad.originTy);
    const ineProj = projectPointTo2x2RadarGrid(inegolPt.lat, inegolPt.lon, quad.originTx, quad.originTy);

    const speedMetersPerMin = (36 * 1000) / 60;
    const vxPxPerMin = speedMetersPerMin / ineProj.metersPerPixel;

    const currGrid = new Float32Array(w * h);
    // Active 52 dBZ storm cell centered right over Osmangazi
    paintDbzBlock(currGrid, w, h, osmProj.px, osmProj.py, 4, 52);
    // Approaching 48 dBZ cell 25 min West of İnegöl
    paintDbzBlock(currGrid, w, h, ineProj.px - vxPxPerMin * 25, ineProj.py, 4, 48);

    // Confirm evaluateBursa2dRadarFieldForTargetAnd22Points exposes stitchedCurrGrid/prevGrid/baseTimeMs
    const eval2d = evaluateBursa2dRadarFieldForTargetAnd22Points({
      targetLat: osmPt.lat,
      targetLon: osmPt.lon,
      quad,
      prevGrid: currGrid,
      currGrid,
      width: w,
      height: h,
      intervalMin: 10,
      baseTimeMs: t0,
      steering: {
        steeringWindFromDeg: 270,
        steeringWindSpeedKt: 20,
        surfaceTempC: 21,
        surfaceDewPointC: 15.6
      },
      includeAll22Points: true
    });
    expect(eval2d.stitchedCurrGrid).toBe(currGrid);
    expect(eval2d.stitchedPrevGrid).toBe(currGrid);
    expect(eval2d.baseTimeMs).toBe(t0);

    const res = updateBursa24hAdaptiveRadarState({
      ledger: createEmptyBursaRadarAdaptiveLedger(t0),
      nowMs: t0,
      radarFrameTimeMs: eval2d.baseTimeMs!,
      radarAvailable: true,
      sector: quad.sector,
      originTx: quad.originTx,
      originTy: quad.originTy,
      width: w,
      height: h,
      intervalMin: eval2d.intervalMin!,
      currGrid: eval2d.stitchedCurrGrid!,
      prevGrid: eval2d.stitchedPrevGrid!,
      advectionSpeedKmH: 36,
      advectionFromDeg: 270,
      points22Radar: eval2d.points22,
      thermoBaseline22: thermo
    });

    const byDistrict = new Map(res.warnings.symbols.map((s) => [s.districtKey, s]));
    expect(byDistrict.get("osmangazi")?.status).toBe("active");
    expect(byDistrict.get("osmangazi")?.etaMinutes).toBe(0);
    expect(byDistrict.get("inegol")?.status).toBe("approaching");
    expect(byDistrict.get("inegol")?.etaMinutes).toBeGreaterThan(0);

    // Dry points off the storm trajectory must be suppressed!
    expect(byDistrict.has("karacabey")).toBe(false);
    expect(byDistrict.has("iznik")).toBe(false);

    // Winter cryosphere DEK / Blizzard check over Uludağ while coastal lowland is dry
    const cryoQuad = selectBursa2x2RadarTileQuad(20);
    const uludagPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "uludag")!;
    const uluProj = projectPointTo2x2RadarGrid(
      uludagPt.lat,
      uludagPt.lon,
      cryoQuad.originTx,
      cryoQuad.originTy
    );
    const cryoGrid = new Float32Array(w * h);
    paintDbzBlock(cryoGrid, w, h, uluProj.px, uluProj.py, 4, 34);
    const cryoRes = updateBursa24hAdaptiveRadarState({
      ledger: createEmptyBursaRadarAdaptiveLedger(t0),
      nowMs: t0,
      radarFrameTimeMs: t0,
      radarAvailable: true,
      sector: cryoQuad.sector,
      originTx: cryoQuad.originTx,
      originTy: cryoQuad.originTy,
      width: w,
      height: h,
      intervalMin: 10,
      currGrid: cryoGrid,
      prevGrid: cryoGrid,
      advectionSpeedKmH: 28,
      advectionFromDeg: 20,
      thermoBaseline22: makeThermoBaseline22("winter_cryo")
    });
    const uluSym = cryoRes.warnings.symbols.find((s) => s.districtKey === "uludag");
    expect(uluSym).toBeDefined();
    expect(["blizzard", "snow", "heavy_large_flake_snow"]).toContain(uluSym!.phenomenon);
    expect(cryoRes.warnings.symbols.some((s) => s.districtKey === "mudanya")).toBe(false);
  });

  it("4. Store disk + Cloud KV persistence & shard isolation (never touches ledger.json / cryo-ledger.json)", async () => {
    const { store, transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    const t0 = Date.now() - 10 * 60_000;
    const adaptivePath = resolveBursaRadarAdaptivePath();
    expect(adaptivePath).toContain(path.join("bursa-tr16", "radar-adaptive-24h.json"));
    expect(resolveBursaRadarAdaptiveCloudKey()).toBe(CLOUD_BURSA_RADAR_ADAPTIVE_KEY);
    expect(CLOUD_BURSA_RADAR_ADAPTIVE_KEY).toBe("atmos:v5:radar24:bursa-tr16");

    const ledger = createEmptyBursaRadarAdaptiveLedger(t0);
    ledger.lastRadarFrameTimeMs = t0;
    ledger.activeSystem = {
      systemId: "bursa-sys-test",
      enteredAtMs: t0,
      lastUpdatedAtMs: t0,
      expiresAtMs: t0 + BURSA_RADAR_ADAPTIVE_WINDOW_MS,
      regime: "CONVECTIVE",
      sampleCount: 4,
      learnedZrMultiplier: 1.18,
      learnedZsMultiplier: 1.0,
      emaGrowthDbzPerMin: 0.05,
      trackedAdvectionSpeedKmh: 30,
      trackedAdvectionFromDeg: 260,
      peakSectorDbz: 51,
      learningConfidence: computeBursaLearningConfidence(4, 51)
    };
    ledger.thermoBaseline22 = {
      savedAtMs: t0,
      expiresAtMs: t0 + 3 * 3600_000,
      points: makeThermoBaseline22("convective")
    };

    saveBursaRadarAdaptiveLedger(ledger, { flushSync: true });
    flushAllPendingBursaRadarAdaptiveSync();
    const writtenCount = await flushPendingBursaRadarAdaptiveToCloud();
    expect(writtenCount).toBe(1);
    expect(fs.existsSync(adaptivePath)).toBe(true);
    expect(store.has(CLOUD_BURSA_RADAR_ADAPTIVE_KEY)).toBe(true);

    // Ensure legacy/cryo shards remain untouched
    expect(
      fs.existsSync(path.join(tmpDataDir, "bursa-tr16", "ledger.json"))
    ).toBe(false);
    expect(
      fs.existsSync(path.join(tmpDataDir, "bursa-tr16", "cryo-ledger.json"))
    ).toBe(false);

    // Simulate cold serverless instance hydrating solely from Cloud KV
    resetBursaRadarAdaptiveStoreForTests({ clearDisk: true });
    expect(fs.existsSync(adaptivePath)).toBe(false);
    const hydrated = await hydrateBursaRadarAdaptiveFromCloud(true);
    expect(hydrated).toBe(true);
    const restored = loadBursaRadarAdaptiveLedger(t0 + 60_000);
    expect(restored.activeSystem?.systemId).toBe("bursa-sys-test");
    expect(restored.activeSystem?.sampleCount).toBe(4);
    expect(restored.thermoBaseline22?.points["osmangazi"]?.capeJkg).toBe(1350);
  });

  it("5. TR-16 vs TR-34 isolation in fetchWeatherBundle + /api/radar vs /api/radar?province=TR-16 + RED-05 cleanliness", async () => {
    const { store, transport } = createInMemoryCloudKv();
    setCloudKvTransportForTests(transport);

    const nowMs = Date.UTC(2026, 6, 15, 14, 0, 0);
    vi.spyOn(Date, "now").mockReturnValue(nowMs);
    const nowSec = Math.floor(nowMs / 1000);
    const baseFloorUtcMs = Math.floor(nowMs / 3600_000) * 3600_000;

    const utcTimes: string[] = [];
    const localTimes: string[] = [];
    for (let h = -72; h < 384; h++) {
      const uMs = baseFloorUtcMs + h * 3600_000;
      utcTimes.push(new Date(uMs).toISOString().slice(0, 16));
      if (h >= 0) {
        localTimes.push(new Date(uMs + 3 * 3600_000).toISOString().slice(0, 16));
      }
    }
    const ensUtcTimes = utcTimes.filter((_, idx) => idx >= 72);
    const dailyDates = Array.from(new Set(localTimes.map((t) => t.slice(0, 10)))).slice(0, 16);

    const stormTilePng = encodeSyntheticRgbaPng(512, 512, (x, y) => {
      // Paint a dense convective storm core across Bursa core & surrounding pixels
      if (x >= 180 && x <= 320 && y >= 150 && y <= 320) {
        return [239, 68, 68, 255]; // ~48 dBZ red core
      }
      return [0, 0, 0, 0];
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const parsed = new URL(rawUrl);

        if (parsed.hostname.includes("rainviewer.com")) {
          if (parsed.pathname.endsWith("weather-maps.json")) {
            return new Response(
              JSON.stringify({
                host: "https://tilecache.rainviewer.com",
                generated: nowSec,
                radar: {
                  past: [
                    { time: nowSec - 1200, path: `/v2/radar/${nowSec - 1200}` },
                    { time: nowSec - 600, path: `/v2/radar/${nowSec - 600}` },
                    { time: nowSec, path: `/v2/radar/${nowSec}` }
                  ],
                  nowcast: []
                }
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          return new Response(new Uint8Array(stormTilePng), { status: 200 });
        }

        if (parsed.hostname.includes("opensensemap.org")) {
          return new Response("[]", { status: 200 });
        }
        if (parsed.hostname.includes("aviationweather.gov")) {
          return new Response("[]", { status: 200 });
        }
        if (parsed.hostname.includes("servis.mgm.gov.tr")) {
          return new Response("[]", { status: 200 });
        }
        if (parsed.hostname.includes("marine-api.open-meteo.com")) {
          return new Response(
            JSON.stringify({
              current: { sea_surface_temperature: 21.0 },
              hourly: {
                time: utcTimes.slice(72, 120),
                sea_surface_temperature: Array.from({ length: 48 }, () => 21.0)
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
          return new Response(
            JSON.stringify({
              current: {
                european_aqi: 20,
                pm2_5: 6,
                pm10: 12,
                ozone: 40,
                nitrogen_dioxide: 8,
                sulphur_dioxide: 2,
                dust: 2
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
          const lTimes = ensUtcTimes.slice(0, 240);
          const hourly: Record<string, unknown> = { time: lTimes };
          for (const m of Object.values(CORE_MODEL_META)) {
            hourly[`temperature_2m_${m.apiModel}`] = lTimes.map(() => 21);
            hourly[`temperature_2m_previous_day1_${m.apiModel}`] = lTimes.map(() => 21);
            hourly[`precipitation_${m.apiModel}`] = lTimes.map(() => 8);
          }
          return new Response(JSON.stringify({ hourly }), { status: 200 });
        }
        if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
          if (parsed.searchParams.has("daily")) {
            const subDates = Array.from({ length: 31 }, (_, d) =>
              new Date(baseFloorUtcMs + d * 86_400_000).toISOString().slice(0, 10)
            );
            const daily: Record<string, unknown> = { time: subDates };
            for (let m = 1; m <= 10; m++) {
              const tag = String(m).padStart(2, "0");
              daily[`temperature_2m_max_gfs_seamless_member${tag}`] = subDates.map(() => 25);
              daily[`temperature_2m_min_gfs_seamless_member${tag}`] = subDates.map(() => 15);
              daily[`precipitation_sum_gfs_seamless_member${tag}`] = subDates.map(() => 2);
            }
            return new Response(JSON.stringify({ daily }), { status: 200 });
          }
          const ensHourly: Record<string, unknown> = { time: ensUtcTimes };
          for (let m = 1; m <= 10; m++) {
            const suffix = `ecmwf_aifs025_member${String(m).padStart(2, "0")}`;
            ensHourly[`temperature_2m_${suffix}`] = ensUtcTimes.map(() => 21);
            ensHourly[`precipitation_${suffix}`] = ensUtcTimes.map(() => 8);
            ensHourly[`wind_gusts_10m_${suffix}`] = ensUtcTimes.map(() => 48);
            ensHourly[`cape_${suffix}`] = ensUtcTimes.map(() => 1200);
          }
          return new Response(JSON.stringify({ hourly: ensHourly }), { status: 200 });
        }
        if (parsed.hostname.includes("api.open-meteo.com")) {
          const latParam = parsed.searchParams.get("latitude") ?? "40.2308";
          if (latParam.includes(",")) {
            const count = latParam.split(",").length;
            const stencilSlice = utcTimes.slice(72, 168);
            const arr = Array.from({ length: count }, () => ({
              hourly: {
                time: stencilSlice,
                pressure_msl: stencilSlice.map(() => 1008),
                temperature_850hPa: stencilSlice.map(() => 11.5),
                wind_speed_850hPa: stencilSlice.map(() => 26),
                wind_direction_850hPa: stencilSlice.map(() => 265),
                geopotential_height_850hPa: stencilSlice.map(() => 1480),
                geopotential_height_500hPa: stencilSlice.map(() => 5600),
                temperature_2m_icon_eu: stencilSlice.map(() => 21),
                dew_point_2m_icon_eu: stencilSlice.map(() => 15.5),
                precipitation_icon_eu: stencilSlice.map(() => 10),
                snowfall_icon_eu: stencilSlice.map(() => 0),
                wind_speed_10m_icon_eu: stencilSlice.map(() => 24),
                wind_direction_10m_icon_eu: stencilSlice.map(() => 270)
              }
            }));
            return new Response(JSON.stringify(arr), { status: 200 });
          }
          if (parsed.searchParams.has("models")) {
            const modelIds = [
              ...Object.values(CORE_MODEL_META).map((m) => m.apiModel),
              "ecmwf_ifs025",
              "icon_global"
            ];
            const hObj: Record<string, unknown> = { time: utcTimes };
            modelIds.forEach((mId) => {
              hObj[`temperature_2m_${mId}`] = utcTimes.map(() => 21);
              hObj[`dew_point_2m_${mId}`] = utcTimes.map(() => 15.5);
              hObj[`precipitation_${mId}`] = utcTimes.map(() => 12);
              hObj[`snowfall_${mId}`] = utcTimes.map(() => 0);
              hObj[`weather_code_${mId}`] = utcTimes.map(() => 95);
              hObj[`wind_speed_10m_${mId}`] = utcTimes.map(() => 22);
              hObj[`wind_gusts_10m_${mId}`] = utcTimes.map(() => 48);
              hObj[`wind_direction_10m_${mId}`] = utcTimes.map(() => 270);
              hObj[`pressure_msl_${mId}`] = utcTimes.map(() => 1008);
              hObj[`cloud_cover_${mId}`] = utcTimes.map(() => 85);
              hObj[`shortwave_radiation_${mId}`] = utcTimes.map(() => 120);
              hObj[`temperature_850hPa_${mId}`] = utcTimes.map(() => 11.5);
              hObj[`temperature_700hPa_${mId}`] = utcTimes.map(() => -7.5);
              hObj[`wind_speed_850hPa_${mId}`] = utcTimes.map(() => 28);
              hObj[`wind_direction_850hPa_${mId}`] = utcTimes.map(() => 265);
              hObj[`wind_speed_700hPa_${mId}`] = utcTimes.map(() => 36);
              hObj[`wind_direction_700hPa_${mId}`] = utcTimes.map(() => 265);
              hObj[`cape_${mId}`] = utcTimes.map(() => 1350);
              hObj[`lifted_index_${mId}`] = utcTimes.map(() => -4.5);
            });
            return new Response(
              JSON.stringify({ timezone: "GMT", utc_offset_seconds: 0, hourly: hObj }),
              { status: 200 }
            );
          }
          const hourlyObj: Record<string, unknown> = {
            time: localTimes,
            temperature_2m: localTimes.map(() => 21),
            apparent_temperature: localTimes.map(() => 21),
            relative_humidity_2m: localTimes.map(() => 74),
            dew_point_2m: localTimes.map(() => 15.5),
            pressure_msl: localTimes.map(() => 1008),
            cloud_cover: localTimes.map(() => 85),
            shortwave_radiation: localTimes.map(() => 120),
            visibility: localTimes.map(() => 8000),
            uv_index: localTimes.map(() => 2),
            wind_speed_10m: localTimes.map(() => 22),
            wind_gusts_10m: localTimes.map(() => 48),
            wind_direction_10m: localTimes.map(() => 270),
            precipitation: localTimes.map(() => 12),
            precipitation_probability: localTimes.map(() => 90),
            rain: localTimes.map(() => 12),
            snowfall: localTimes.map(() => 0),
            weather_code: localTimes.map(() => 95),
            cape: localTimes.map(() => 1350),
            lifted_index: localTimes.map(() => -4.5),
            convective_inhibition: localTimes.map(() => -10),
            freezing_level_height: localTimes.map(() => 3400)
          };
          for (const p of CANONICAL_PRESSURE_LEVELS_11P) {
            const alt = Math.round(44330 * (1 - Math.pow(p / 1013.25, 0.1903)));
            const tempVal =
              p === 700 ? -7.5 : p === 500 ? -20.5 : 21 - (alt / 1000) * 6.5;
            hourlyObj[`temperature_${p}hPa`] = localTimes.map(() => tempVal);
            hourlyObj[`relative_humidity_${p}hPa`] = localTimes.map(() => 75);
            hourlyObj[`wind_speed_${p}hPa`] = localTimes.map(() => (p === 500 ? 45 : 24));
            hourlyObj[`wind_direction_${p}hPa`] = localTimes.map(() => 265);
            hourlyObj[`geopotential_height_${p}hPa`] = localTimes.map(() => alt);
          }
          return new Response(
            JSON.stringify({
              latitude: Number(latParam),
              longitude: Number(parsed.searchParams.get("longitude") ?? 29.0133),
              elevation: 100,
              timezone: "Europe/Istanbul",
              utc_offset_seconds: 10800,
              current: {
                time: localTimes[0],
                temperature_2m: 21,
                apparent_temperature: 21,
                relative_humidity_2m: 74,
                dew_point_2m: 15.5,
                pressure_msl: 1008,
                cloud_cover: 85,
                wind_speed_10m: 22,
                wind_gusts_10m: 48,
                wind_direction_10m: 270,
                precipitation: 12,
                rain: 12,
                snowfall: 0,
                weather_code: 95,
                is_day: 1
              },
              minutely_15: {
                time: localTimes.slice(0, 24),
                temperature_2m: Array.from({ length: 24 }, () => 21),
                precipitation: Array.from({ length: 24 }, () => 3),
                rain: Array.from({ length: 24 }, () => 3),
                snowfall: Array.from({ length: 24 }, () => 0),
                weather_code: Array.from({ length: 24 }, () => 95),
                wind_gusts_10m: Array.from({ length: 24 }, () => 48),
                lightning_potential: Array.from({ length: 24 }, () => 5.0),
                cape: Array.from({ length: 24 }, () => 1350)
              },
              hourly: hourlyObj,
              daily: {
                time: dailyDates,
                weather_code: dailyDates.map(() => 95),
                temperature_2m_max: dailyDates.map(() => 24),
                temperature_2m_min: dailyDates.map(() => 15),
                precipitation_sum: dailyDates.map(() => 24),
                precipitation_probability_max: dailyDates.map(() => 90),
                wind_speed_10m_max: dailyDates.map(() => 24),
                uv_index_max: dailyDates.map(() => 4),
                sunrise: dailyDates.map((d) => `${d}T05:45`),
                sunset: dailyDates.map((d) => `${d}T20:30`)
              }
            }),
            { status: 200 }
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    // 1. Live TR-16 fetch via /api/weather route (also triggers after() flush)
    const bursaRes = await getWeatherRoute(
      new NextRequest("http://localhost/api/weather?id=bursa-tr")
    );
    expect(bursaRes.status).toBe(200);
    const bursaBundle = await bursaRes.json();
    expect(bursaBundle.cryosphere?.version).toBe("6.3");
    expect(bursaBundle.bursaBrainWarnings).toBeDefined();
    expect(bursaBundle.bursaBrainWarnings.learningActive).toBe(true);
    expect(bursaBundle.bursaBrainWarnings.learningSampleCount).toBe(1);
    expect(bursaBundle.bursaBrainWarnings.symbols.length).toBeGreaterThan(0);

    // 2. RAM cache hit preserves bursaBrainWarnings
    const bursaRamHit = await fetchWeatherBundle({
      id: "bursa-tr",
      name: "Bursa",
      admin1: "Bursa",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100,
      timezone: "Europe/Istanbul"
    });
    expect(bursaRamHit.cryosphere?.version).toBe("6.3");
    expect(bursaRamHit.bursaBrainWarnings?.learningActive).toBe(true);

    // 3. Reanchor expiry check (> 90 min clears stale symbols cleanly)
    const expiredReanchor = reanchorWeatherBundleToNow(
      bursaRamHit,
      nowMs + BURSA_RADAR_DRY_RESET_MS + 120_000
    );
    expect(expiredReanchor.bursaBrainWarnings?.learningActive).toBe(false);
    expect(expiredReanchor.bursaBrainWarnings?.symbols).toEqual([]);

    // 4. Non-Bursa TR-34 (İstanbul) MUST receive undefined for bursaBrainWarnings
    const istBundle = await fetchWeatherBundle({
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
    });
    expect(istBundle.bursaBrainWarnings).toBeUndefined();

    // 5. /api/radar isolation: default & TR-34 omit bursaWarnings and keep public CDN headers
    const defaultRadarRes = await getRadarRoute(
      new NextRequest("http://localhost/api/radar")
    );
    expect(defaultRadarRes.status).toBe(200);
    expect(defaultRadarRes.headers.get("Cache-Control")).toContain("public, s-maxage=120");
    const defaultRadarBody = await defaultRadarRes.json();
    expect(defaultRadarBody.bursaWarnings).toBeUndefined();

    const istRadarRes = await getRadarRoute(
      new NextRequest("http://localhost/api/radar?province=TR-34")
    );
    expect(istRadarRes.status).toBe(200);
    expect(istRadarRes.headers.get("Cache-Control")).toContain("public, s-maxage=120");
    const istRadarBody = await istRadarRes.json();
    expect(istRadarBody.bursaWarnings).toBeUndefined();

    // 6. /api/radar?province=TR-16 returns bursaWarnings with private, no-store,
    //    and ingests a newer RainViewer frame cleanly using persisted thermoBaseline22!
    const tNextSec = nowSec + 600;
    vi.spyOn(Date, "now").mockReturnValue(nowMs + 600_000);
    resetWeatherRuntimeCachesForTests();
    resetBursa2dRadarCacheForTests();
    // Re-seed thermoBaseline22 & prior frame in Cloud KV (simulating prior /api/weather flush)
    expect(store.has(CLOUD_BURSA_RADAR_ADAPTIVE_KEY)).toBe(true);

    // Mock newer RainViewer frame at tNextSec
    const origFetch = globalThis.fetch as ReturnType<typeof vi.fn>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (rawUrl.includes("weather-maps.json")) {
          return new Response(
            JSON.stringify({
              host: "https://tilecache.rainviewer.com",
              generated: tNextSec,
              radar: {
                past: [
                  { time: nowSec - 600, path: `/v2/radar/${nowSec - 600}` },
                  { time: nowSec, path: `/v2/radar/${nowSec}` },
                  { time: tNextSec, path: `/v2/radar/${tNextSec}` }
                ],
                nowcast: []
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return origFetch(input);
      })
    );

    const bursaRadarRes = await getRadarRoute(
      new NextRequest("http://localhost/api/radar?province=TR-16")
    );
    expect(bursaRadarRes.status).toBe(200);
    expect(bursaRadarRes.headers.get("Cache-Control")).toBe("private, no-store");
    const bursaRadarBody = await bursaRadarRes.json();
    expect(bursaRadarBody.bursaWarnings).toBeDefined();
    expect(bursaRadarBody.bursaWarnings.learningActive).toBe(true);
    expect(bursaRadarBody.bursaWarnings.learningSampleCount).toBe(2);
    expect(bursaRadarBody.bursaWarnings.symbols.length).toBeGreaterThan(0);

    // 7. RED-05 cleanliness check: pure domain & types have zero node:* / store imports
    const adaptiveSrc = fs.readFileSync(
      path.join(process.cwd(), "lib", "bursa-radar-adaptive.ts"),
      "utf8"
    );
    expect(adaptiveSrc).not.toMatch(/from\s+["']node:/);
    expect(adaptiveSrc).not.toMatch(/require\s*\(\s*["']node:/);
    expect(adaptiveSrc).not.toContain("bursa-radar-adaptive-store");
    expect(adaptiveSrc).not.toContain("cloud-kv");

    const weatherTypesSrc = fs.readFileSync(
      path.join(process.cwd(), "lib", "weather-types.ts"),
      "utf8"
    );
    expect(weatherTypesSrc).not.toMatch(/from\s+["']node:/);
    expect(weatherTypesSrc).not.toMatch(/require\s*\(\s*["']node:/);
    expect(weatherTypesSrc).not.toContain("bursa-radar-adaptive-store");
  }, 15_000);
});
