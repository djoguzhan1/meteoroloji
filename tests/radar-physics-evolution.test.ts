import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import ts from "typescript";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getRadarRoute } from "../app/api/radar/route";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import {
  evaluateBursa2dRadarFieldForTargetAnd22Points,
  projectPointTo2x2RadarGrid,
  resetBursa2dRadarCacheForTests,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import { resetBursaRadarAdaptiveStoreForTests } from "../lib/bursa-radar-adaptive-store";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import { CANONICAL_PRESSURE_LEVELS_11P } from "../lib/provinces/upper-air-sounding-11p";
import {
  buildCoupledAtmosphericLayerSnapshots,
  evaluateMultiBrainRadarSystem,
  integrateMassLifecycle,
  synthesizeInitiationHotspots,
  type MultiBrainHourlyInput
} from "../lib/radar-multi-brain";
import {
  latLonToSlippyTilePixel,
  RAINVIEWER_HD_TILE_SIZE,
  RAINVIEWER_NATIVE_MAX_ZOOM
} from "../lib/radar-nowcast";
import { RAINVIEWER_DBZ_ANCHORS } from "../lib/radar-palette";
import {
  computePhysicalEvolutionRates,
  estimateMultiScaleOpticalFlowField,
  interpolateCoupledLayerAtTime,
  runPhysicalMultiScaleNowcast,
  trackObjectLagrangianTendency
} from "../lib/radar-physics-evolution";
import {
  analyzeRadarSystemIntelligence,
  buildFallbackSynopticContextForCoord,
  fetchLocalRadarPatchForCoord,
  resetLocalRadarPatchCacheForTests
} from "../lib/radar-system-analyzer";
import {
  resetSnapshotStoreForTests,
  saveWeatherSnapshotToDisk
} from "../lib/snapshot-store";
import { resetWeatherRuntimeCachesForTests } from "../lib/weather";
import type {
  CoupledAtmosphericLayerSnapshot,
  GeoLocation,
  HourlyPoint,
  SoundingLevel,
  WeatherBundle
} from "../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "..");
const BURSA_LEAK_RE =
  /Bursa|Osmangazi|Mudanya|Uludağ|Uludag|Nilüfer|Nilufer|Yıldırım|Yildirim|İnegöl|Inegol|Gemlik|Karacabey|Mezitler|Büyükorhan|Buyukorhan|WMO\s*17116|\b17116\b|\bLTBR\b/i;

// ---------------------------------------------------------------------------
// Black-Box Test Helpers (Scheme-2 PNG Encoder + Synthetic Grids/Soundings)
// ---------------------------------------------------------------------------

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

function dbzToScheme2Rgba(dbz: number): [number, number, number, number] {
  if (!Number.isFinite(dbz) || dbz < 10) return [0, 0, 0, 0];
  const anchors = RAINVIEWER_DBZ_ANCHORS;
  if (dbz <= anchors[0].dbz) return [anchors[0].r, anchors[0].g, anchors[0].b, 240];
  const last = anchors[anchors.length - 1];
  if (dbz >= last.dbz) return [last.r, last.g, last.b, 240];

  for (let i = 0; i < anchors.length - 1; i++) {
    const a0 = anchors[i];
    const a1 = anchors[i + 1];
    if (dbz >= a0.dbz && dbz <= a1.dbz) {
      const t = (dbz - a0.dbz) / Math.max(0.01, a1.dbz - a0.dbz);
      return [
        Math.round(a0.r + (a1.r - a0.r) * t),
        Math.round(a0.g + (a1.g - a0.g) * t),
        Math.round(a0.b + (a1.b - a0.b) * t),
        240
      ];
    }
  }
  return [last.r, last.g, last.b, 240];
}

function encodeGridTileToPng(
  grid: Float32Array,
  gridWidth: number,
  tileOffsetX: number,
  tileOffsetY: number,
  tileSize = RAINVIEWER_HD_TILE_SIZE
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, tileSize, false);
  ihdrView.setUint32(4, tileSize, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = new Uint8Array(tileSize * (1 + tileSize * 4));
  for (let y = 0; y < tileSize; y++) {
    const rowStart = y * (1 + tileSize * 4);
    raw[rowStart] = 0; // filter None
    const gy = tileOffsetY + y;
    for (let x = 0; x < tileSize; x++) {
      const gx = tileOffsetX + x;
      const dbz = grid[gy * gridWidth + gx];
      if (dbz >= 10) {
        const [r, g, b, a] = dbzToScheme2Rgba(dbz);
        const idx = rowStart + 1 + x * 4;
        raw[idx] = r;
        raw[idx + 1] = g;
        raw[idx + 2] = b;
        raw[idx + 3] = a;
      }
    }
  }

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", zlib.deflateSync(raw, { level: 1 }));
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
    windDirMidDeg = 250,
    windDirHighDeg = 260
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
      const alpha =
        Math.log(Math.max(5, rh) / 100) + (17.67 * temp) / (243.5 + temp);
      const td = (243.5 * alpha) / (17.67 - alpha);
      const spd = p >= 850 ? windLowKt : p >= 700 ? windMidKt : windHighKt;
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
    })
  );
}

function makeHourlySeries(opts: {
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
    pressureHpa = 1012,
    windSpeedKmh = 20,
    windDirectionDeg = 250,
    cape = 120,
    cin = -15,
    liftedIndex = 1.2,
    w700Ms = 0.08,
    solarElevationDeg = 25,
    precipMmHr = 0.4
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
      windGusts: Math.round(windSpeedKmh * 1.35),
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

function makeFullHourlyPoints(
  hours = 6,
  startIsoUtc = "2026-12-10T12:00:00Z",
  overrides: Partial<HourlyPoint> = {}
): HourlyPoint[] {
  const baseMs = Date.parse(startIsoUtc);
  return Array.from({ length: hours }, (_, i) => {
    const iso = new Date(baseMs + i * 3_600_000).toISOString().slice(0, 16);
    const temp = overrides.temperature ?? 18 + Math.sin((i / 3) * Math.PI) * 1.4;
    return {
      time: iso,
      hourLabel: iso.slice(11, 16),
      dayLabel: "Bugün",
      temperature: Number(temp.toFixed(1)),
      apparentTemperature: Number((temp - 0.5).toFixed(1)),
      wetBulbC: Number((temp - 2.2).toFixed(1)),
      humidity: 80,
      dewPoint: Number((temp - 3.4).toFixed(1)),
      pressure: 1012,
      windSpeed: 24,
      windGusts: 36,
      windDirection: 245,
      cloudCover: 78,
      visibilityKm: 10,
      uvIndex: 2,
      precipitation: 1.5,
      precipProbability: 75,
      precipConsensus: {
        agreeingModels: 6,
        totalModels: 8,
        minMm: 0.4,
        medianMm: 1.5,
        maxMm: 3.1
      },
      precipType: "rain",
      precipPhase: "rain",
      rainAccum: Number(((i + 1) * 1.5).toFixed(1)),
      snowAccum: 0,
      weatherCode: 61,
      condition: "Hafif Yağmur",
      isStorm: false,
      solarElevationDeg: Math.max(-10, 26 - i * 4),
      daylight: 0.5,
      cape: 650,
      cin: -15,
      liftedIndex: -2.4,
      freezingLevelM: 2500,
      temp850hPa: 7,
      verticalVelocity700Ms: 0.28,
      ...overrides
    };
  });
}

function collectRuntimeImportsAst(filePath: string): string[] {
  const code = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(
    filePath,
    code,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const specs: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const isTypeOnly =
        Boolean(clause?.isTypeOnly) ||
        (Boolean(clause?.namedBindings) &&
          ts.isNamedImports(clause!.namedBindings!) &&
          clause!.namedBindings!.elements.length > 0 &&
          clause!.namedBindings!.elements.every((el) => el.isTypeOnly));
      if (!isTypeOnly) {
        specs.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return specs;
}

// ---------------------------------------------------------------------------
// Milestone 3 Test Suites
// ---------------------------------------------------------------------------

describe("SPEC §5 Milestone 3 — Physical Multi-Scale Radar Evolution & Lifecycle Black-Box Suite", () => {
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

  // =========================================================================
  // Suite 1: No Uniform +0.35 dBZ/dk Saturation (RC-1)
  // =========================================================================
  describe("1. No Uniform +0.35 dBZ/dk Saturation (Multi-Scale Optical Flow & Lagrangian Tracking)", () => {
    it("1a. Dry-target 1024x1024 grid with 3 differentially moving/evolving cells yields distinct per-mass growthDbzPerMin without +0.35 saturation", () => {
      const lat = 41.0082;
      const lon = 28.9784;
      const { tileX, tileY, pixelX, pixelY } = latLonToSlippyTilePixel(
        lat,
        lon,
        RAINVIEWER_NATIVE_MAX_ZOOM,
        RAINVIEWER_HD_TILE_SIZE
      );
      const originTx = pixelX < 256 ? tileX - 1 : tileX;
      const originTy = pixelY < 256 ? tileY - 1 : tileY;
      const targetPx = (tileX - originTx) * 512 + pixelX;
      const targetPy = (tileY - originTy) * 512 + pixelY;

      const width = 1024;
      const height = 1024;
      const olderGrid = new Float32Array(width * height);
      const prevGrid = new Float32Array(width * height);
      const currGrid = new Float32Array(width * height);

      // Cell A (NW quadrant): intensifying 29 -> 34 -> 40 dBZ, moving (+11, +4) px / 10m
      const cellA = { cx: Math.max(120, targetPx - 140), cy: Math.max(120, targetPy - 120) };
      paintEllipseDbz(olderGrid, width, height, cellA.cx - 22, cellA.cy - 8, 12, 10, 15, 29, 20);
      paintEllipseDbz(prevGrid, width, height, cellA.cx - 11, cellA.cy - 4, 13, 11, 15, 34, 23);
      paintEllipseDbz(currGrid, width, height, cellA.cx, cellA.cy, 14, 12, 15, 40, 26);

      // Cell B (SW quadrant): decaying 46 -> 39 -> 32 dBZ, moving (+7, -8) px / 10m
      const cellB = { cx: Math.max(120, targetPx - 150), cy: Math.min(height - 120, targetPy + 150) };
      paintEllipseDbz(olderGrid, width, height, cellB.cx - 14, cellB.cy + 16, 15, 13, -10, 46, 30);
      paintEllipseDbz(prevGrid, width, height, cellB.cx - 7, cellB.cy + 8, 14, 12, -10, 39, 25);
      paintEllipseDbz(currGrid, width, height, cellB.cx, cellB.cy, 13, 11, -10, 32, 21);

      // Cell C (E quadrant): steady ~36 dBZ, moving (+15, +2) px / 10m (~42 km/h)
      const cellC = { cx: Math.min(width - 120, targetPx + 170), cy: targetPy + 20 };
      paintEllipseDbz(olderGrid, width, height, cellC.cx - 30, cellC.cy - 4, 16, 12, 5, 36, 24);
      paintEllipseDbz(prevGrid, width, height, cellC.cx - 15, cellC.cy - 2, 16, 12, 5, 36, 24);
      paintEllipseDbz(currGrid, width, height, cellC.cx, cellC.cy, 16, 12, 5, 36, 24);

      const soundings = make11LevelSoundings({
        hours: 4,
        temp2mC: 21,
        temp850C: 10,
        temp700C: 0,
        temp500C: -17,
        rhLowPct: 84,
        rhMidPct: 74,
        windLowKt: 16,
        windMidKt: 24,
        windHighKt: 34
      });
      const hourly = makeHourlySeries({
        hours: 4,
        temp2mC: 21,
        rhPct: 82,
        cape: 720,
        cin: -15,
        liftedIndex: -2.5,
        w700Ms: 0.25
      });

      // Simulate dry target (opticalAdvectionSpeedKmH=0 at target pixel)
      const intel = evaluateMultiBrainRadarSystem({
        provinceCode: "TR-34",
        targetLat: lat,
        targetLon: lon,
        targetElevationM: 40,
        targetNameTr: "İstanbul",
        radarBacked: true,
        currGrid,
        prevGrid,
        olderGrid,
        gridWidth: width,
        gridHeight: height,
        originTx,
        originTy,
        intervalMin: 10,
        opticalAdvectionSpeedKmH: 0,
        opticalAdvectionFromDeg: 0,
        hourly,
        hourlySoundings: soundings
      });

      expect(intel.extractedMasses.length).toBeGreaterThanOrEqual(3);
      const rates = intel.extractedMasses.map((m) => m.growthDbzPerMin);

      // Must NOT saturate to +0.35 dBZ/min
      for (const r of rates) {
        expect(Number.isFinite(r)).toBe(true);
        expect(Math.abs(r)).toBeLessThan(0.32);
      }

      const maxRate = Math.max(...rates);
      const minRate = Math.min(...rates);
      expect(maxRate).toBeGreaterThan(0.05); // intensifying cell
      expect(minRate).toBeLessThan(-0.05); // decaying cell
      expect(maxRate - minRate).toBeGreaterThan(0.15);

      const hasSteady = rates.some((r) => Math.abs(r) < 0.08);
      expect(hasSteady).toBe(true);
    });

    it("1b. fetchLocalRadarPatchForCoord extracts non-zero regional optical flow when target is dry but cells exist nearby", async () => {
      const lat = 41.0082;
      const lon = 28.9784;
      const { tileX, tileY, pixelX, pixelY } = latLonToSlippyTilePixel(
        lat,
        lon,
        RAINVIEWER_NATIVE_MAX_ZOOM,
        RAINVIEWER_HD_TILE_SIZE
      );
      const originTx = pixelX < 256 ? tileX - 1 : tileX;
      const originTy = pixelY < 256 ? tileY - 1 : tileY;
      const targetPx = (tileX - originTx) * 512 + pixelX;
      const targetPy = (tileY - originTy) * 512 + pixelY;

      const width = 1024;
      const height = 1024;
      const prevGrid = new Float32Array(width * height);
      const currGrid = new Float32Array(width * height);

      // Target pixel (targetPx, targetPy) stays 0 dBZ; strong cell 140 px west moves east (+14 px / 10m)
      paintEllipseDbz(prevGrid, width, height, targetPx - 154, targetPy, 18, 14, 0, 44, 26);
      paintEllipseDbz(currGrid, width, height, targetPx - 140, targetPy, 18, 14, 0, 44, 26);

      const nowSec = Math.floor(Date.now() / 1000);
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
                    { time: nowSec - 1200, path: "/v2/radar/p0" },
                    { time: nowSec - 600, path: "/v2/radar/p1" },
                    { time: nowSec, path: "/v2/radar/p2" }
                  ],
                  nowcast: []
                }
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          const match = /\/(p0|p1|p2)\/512\/7\/(\d+)\/(\d+)\//.exec(url);
          if (match) {
            const frame = match[1];
            const tx = Number(match[2]);
            const ty = Number(match[3]);
            const offX = (tx - originTx) * 512;
            const offY = (ty - originTy) * 512;
            if (offX >= 0 && offX <= 512 && offY >= 0 && offY <= 512) {
              const srcGrid = frame === "p2" ? currGrid : prevGrid;
              const png = encodeGridTileToPng(srcGrid, width, offX, offY);
              return new Response(Buffer.from(png), {
                status: 200,
                headers: { "Content-Type": "image/png" }
              });
            }
          }
          return new Response("Not Found", { status: 404 });
        })
      );

      const patch = await fetchLocalRadarPatchForCoord({
        lat,
        lon,
        provinceCode: "TR-34",
        steeringWindFromDeg: 270,
        steeringWindSpeedKt: 20
      });

      expect(patch).not.toBeNull();
      expect(patch!.radarAvailable).toBe(true);
      expect(patch!.opticalAdvectionSpeedKmH).toBeGreaterThan(10);
      expect(patch!.opticalAdvectionFromDeg).toBeGreaterThan(220);
      expect(patch!.opticalAdvectionFromDeg).toBeLessThan(320);
    });

    it("1c. Optical flow & Lagrangian tracking stay finite on small 16x16 grids and NaN/Infinity corrupted pixels", () => {
      const prevSmall = new Float32Array(16 * 16).fill(0);
      const currSmall = new Float32Array(16 * 16).fill(0);
      paintEllipseDbz(prevSmall, 16, 16, 6, 7, 3, 3, 0, 38, 22);
      paintEllipseDbz(currSmall, 16, 16, 8, 7, 3, 3, 0, 41, 24);
      currSmall[0] = Number.NaN;
      currSmall[17] = Number.POSITIVE_INFINITY;
      prevSmall[1] = Number.NEGATIVE_INFINITY;

      const field = estimateMultiScaleOpticalFlowField({
        prevGrid: prevSmall,
        currGrid: currSmall,
        width: 16,
        height: 16,
        metersPerPixel: 466,
        frameIntervalMin: 10
      });
      expect(Number.isFinite(field.consensusSpeedKmH)).toBe(true);
      expect(Number.isFinite(field.consensusFromDeg)).toBe(true);

      const track = trackObjectLagrangianTendency({
        currGrid: currSmall,
        prevGrid: prevSmall,
        width: 16,
        height: 16,
        intervalMin: 10,
        metersPerPixel: 466,
        centroidPx: 8,
        centroidPy: 7,
        peakDbz: 41,
        meanDbz: 31,
        p85Dbz: 38,
        minorAxisPx: 3,
        steerSpeedKmh: 20,
        steerFromDeg: 270,
        flowField: field
      });
      expect(Number.isFinite(track.growthDbzPerMin)).toBe(true);
      expect(Math.abs(track.growthDbzPerMin)).toBeLessThanOrEqual(0.28);
    });
  });

  // =========================================================================
  // Suite 2: No Uniform DOMAIN_EXIT 15 dk (RC-2)
  // =========================================================================
  describe("2. Physical DOMAIN_EXIT Gate (No Uniform 15 dk Exit)", () => {
    const soundings = make11LevelSoundings({
      hours: 4,
      temp2mC: 20,
      temp850C: 10,
      temp700C: 0,
      temp500C: -17,
      rhLowPct: 86,
      rhMidPct: 82,
      windLowKt: 26,
      windMidKt: 34,
      windHighKt: 44,
      windDirLowDeg: 270,
      windDirMidDeg: 270,
      windDirHighDeg: 270
    });
    const hourly = makeHourlySeries({
      hours: 4,
      temp2mC: 20,
      rhPct: 85,
      cape: 900,
      cin: -10,
      liftedIndex: -3.2,
      w700Ms: 0.3,
      windSpeedKmh: 38,
      windDirectionDeg: 270
    });

    it("2a. Cell at ~228 km west moving INWARD toward target is NOT terminated at t=15 min with DOMAIN_EXIT", () => {
      const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 50
      });
      // ~228 km west of (41.0, 29.0) -> lon ~ 26.29; westerly flow (from 270°) moves it EAST (inward!)
      const inward = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "inward-edge-cell",
        nameTr: "İçe Giren Kütle",
        startLat: 41.0,
        startLon: 26.29,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 50,
        initialDbz: 42,
        initialGrowthDbzPerMin: 0.03,
        baseRadiusKm: 12,
        startOffsetMin: 0,
        regime: "CONVECTIVE_CELLULAR",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: true,
        opticalSpeedKmh: 52,
        opticalFromDeg: 270,
        mode: "mass"
      });

      expect(inward.dissipationMinutes).not.toBe(15);
      const wp15 = inward.waypoints.find((w) => w.offsetMin === 15);
      expect(wp15).toBeDefined();
      expect(wp15!.stage).not.toBe("DISSIPATED");
      // Lon increased toward targetLon=29.0
      expect(wp15!.lon).toBeGreaterThan(26.29);
      if (inward.dissipationReasonCode === "DOMAIN_EXIT") {
        expect(inward.dissipationMinutes ?? 999).toBeGreaterThan(60);
      }
    });

    it("2b. Cell moving OUTWARD past DOMAIN_EXIT_RADIUS_KM exits at its true kinematic crossing time", () => {
      const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly,
        hourlySoundings: soundings,
        elevationM: 50
      });
      // Starts ~165 km east of (41.0, 29.0) -> lon ~ 30.96, moving EAST at 110 km/h
      const outward = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "outward-cell",
        nameTr: "Çıkan Kütle",
        startLat: 41.0,
        startLon: 30.96,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 50,
        initialDbz: 44,
        initialGrowthDbzPerMin: 0.02,
        baseRadiusKm: 10,
        startOffsetMin: 0,
        regime: "SYNOPTIC_FRONTAL_BAND",
        coupledLayers,
        hourly,
        hourlySoundings: soundings,
        radarBacked: true,
        opticalSpeedKmh: 110,
        opticalFromDeg: 270,
        mode: "mass"
      });

      expect(outward.dissipationReasonCode).toBe("DOMAIN_EXIT");
      expect(outward.dissipationMinutes).not.toBeNull();
      expect(outward.dissipationMinutes!).toBeGreaterThan(15);
      expect(outward.waypoints[outward.waypoints.length - 1]?.stage).toBe("DISSIPATED");
    });
  });

  // =========================================================================
  // Suite 3: No Uniform SHEAR_TEARING 195 dk & Differentiated Lifetimes (RC-3)
  // =========================================================================
  describe("3. No Uniform SHEAR_TEARING 195 dk & Differentiated Lifetimes", () => {
    it("3a. Stratiform, Frontal, and DEK under 42–48 kt 0–6 km shear NEVER emit SHEAR_TEARING", () => {
      const highShearSoundings = make11LevelSoundings({
        hours: 4,
        temp2mC: 8,
        temp850C: -2,
        temp700C: -11,
        temp500C: -27,
        rhLowPct: 82,
        rhMidPct: 68,
        windLowKt: 14,
        windMidKt: 34,
        windHighKt: 62, // bulkShear06 ~ 46 kt
        windDirLowDeg: 220,
        windDirMidDeg: 250,
        windDirHighDeg: 265
      });
      const baseHourly = makeHourlySeries({
        hours: 4,
        temp2mC: 8,
        rhPct: 80,
        cape: 65,
        cin: -20,
        liftedIndex: 2.0,
        w700Ms: 0.08,
        windSpeedKmh: 22,
        windDirectionDeg: 220
      });
      const layers = buildCoupledAtmosphericLayerSnapshots({
        hourly: baseHourly,
        hourlySoundings: highShearSoundings,
        elevationM: 60
      });

      const strat = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "strat-shear",
        nameTr: "Stratiform",
        startLat: 41.0,
        startLon: 29.0,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 60,
        initialDbz: 28,
        initialGrowthDbzPerMin: -0.02,
        baseRadiusKm: 18,
        startOffsetMin: 0,
        regime: "STRATIFORM_SHIELD",
        coupledLayers: layers,
        hourly: baseHourly,
        hourlySoundings: highShearSoundings,
        radarBacked: true,
        opticalSpeedKmh: 25,
        opticalFromDeg: 250,
        mode: "mass"
      });
      expect(strat.dissipationReasonCode).not.toBe("SHEAR_TEARING");

      const frontal = integrateMassLifecycle({
        provinceCode: "TR-34",
        pointId: "frontal-shear",
        nameTr: "Cephe",
        startLat: 41.0,
        startLon: 29.0,
        targetLat: 41.0,
        targetLon: 29.0,
        elevationM: 60,
        initialDbz: 32,
        initialGrowthDbzPerMin: -0.02,
        baseRadiusKm: 20,
        startOffsetMin: 0,
        regime: "SYNOPTIC_FRONTAL_BAND",
        coupledLayers: layers,
        hourly: baseHourly,
        hourlySoundings: highShearSoundings,
        radarBacked: true,
        opticalSpeedKmh: 30,
        opticalFromDeg: 250,
        mode: "mass"
      });
      expect(frontal.dissipationReasonCode).not.toBe("SHEAR_TEARING");

      const dekSoundings = make11LevelSoundings({
        hours: 4,
        temp2mC: 2,
        temp850C: -9,
        temp700C: -19,
        temp500C: -34,
        rhLowPct: 86,
        rhMidPct: 68,
        windLowKt: 16,
        windMidKt: 34,
        windHighKt: 60,
        windDirLowDeg: 20,
        windDirMidDeg: 35,
        windDirHighDeg: 45
      });
      const dekHourly = makeHourlySeries({
        hours: 4,
        temp2mC: 2,
        wetBulbC: 0.4,
        rhPct: 84,
        cape: 110,
        cin: -10,
        liftedIndex: 0.5,
        w700Ms: 0.14,
        windSpeedKmh: 24,
        windDirectionDeg: 20
      });
      const dekLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly: dekHourly,
        hourlySoundings: dekSoundings,
        elevationM: 120
      });
      const dek = integrateMassLifecycle({
        provinceCode: "TR-16",
        pointId: "dek-shear",
        nameTr: "DEK",
        startLat: 40.22,
        startLon: 29.05,
        targetLat: 40.22,
        targetLon: 29.05,
        elevationM: 120,
        initialDbz: 30,
        initialGrowthDbzPerMin: -0.01,
        baseRadiusKm: 9,
        startOffsetMin: 0,
        regime: "CRYOSPHERE_DEK_BAND",
        coupledLayers: dekLayers,
        hourly: dekHourly,
        hourlySoundings: dekSoundings,
        radarBacked: true,
        opticalSpeedKmh: 26,
        opticalFromDeg: 25,
        marmaraSstC: 9,
        seaOrLakeTempC: 9,
        dekActive: true,
        mode: "mass"
      });
      expect(dek.dissipationReasonCode).not.toBe("SHEAR_TEARING");
    });

    it("3b. Convective regimes across varied CAPE/RH/CIN/shear/radius produce differentiated lifetimes and matching reasons", () => {
      const runScenario = (opts: {
        id: string;
        initialDbz: number;
        radiusKm: number;
        cape: number;
        cin: number;
        li: number;
        rhLow: number;
        rhMid: number;
        w700: number;
        windLowKt?: number;
        windHighKt?: number;
        temp2mC?: number;
        temp850C?: number;
        temp700C?: number;
        temp500C?: number;
        solarDeg?: number;
      }) => {
        const s = make11LevelSoundings({
          hours: 4,
          temp2mC: opts.temp2mC ?? 22,
          temp850C: opts.temp850C ?? (opts.temp2mC ?? 22) - 10,
          temp700C: opts.temp700C ?? (opts.temp2mC ?? 22) - 20,
          temp500C: opts.temp500C ?? (opts.temp2mC ?? 22) - 38,
          rhLowPct: opts.rhLow,
          rhMidPct: opts.rhMid,
          windLowKt: opts.windLowKt ?? 14,
          windMidKt: 24,
          windHighKt: opts.windHighKt ?? 32
        });
        const h = makeHourlySeries({
          hours: 4,
          temp2mC: opts.temp2mC ?? 22,
          rhPct: opts.rhLow,
          cape: opts.cape,
          cin: opts.cin,
          liftedIndex: opts.li,
          w700Ms: opts.w700,
          solarElevationDeg: opts.solarDeg ?? 18
        });
        const layers = buildCoupledAtmosphericLayerSnapshots({
          hourly: h,
          hourlySoundings: s,
          elevationM: 80
        });
        return integrateMassLifecycle({
          provinceCode: "TR-34",
          pointId: opts.id,
          nameTr: opts.id,
          startLat: 41.0,
          startLon: 29.0,
          targetLat: 41.0,
          targetLon: 29.0,
          elevationM: 80,
          initialDbz: opts.initialDbz,
          initialGrowthDbzPerMin: 0.0,
          baseRadiusKm: opts.radiusKm,
          startOffsetMin: 0,
          regime: "CONVECTIVE_CELLULAR",
          coupledLayers: layers,
          hourly: h,
          hourlySoundings: s,
          radarBacked: true,
          opticalSpeedKmh: 22,
          opticalFromDeg: 250,
          mode: "mass"
        });
      };

      // 1) Dry entrainment small cell
      const dryEntrain = runScenario({
        id: "dry-entrain",
        initialDbz: 34,
        radiusKm: 5,
        cape: 380,
        cin: -20,
        li: -1.0,
        rhLow: 66,
        rhMid: 28,
        w700: 0.02
      });
      // 2) Weak-CAPE (< 220 J/kg) + extreme shear tearing
      const shearTorn = runScenario({
        id: "shear-torn",
        initialDbz: 30,
        radiusKm: 5,
        cape: 120,
        cin: -25,
        li: 0.8,
        rhLow: 66,
        rhMid: 70,
        w700: 0.02,
        windLowKt: 12,
        windHighKt: 62,
        temp2mC: 15,
        temp850C: 8,
        temp700C: 0,
        temp500C: -13
      });
      // 3) Strong CIN cap + subsidence
      const cinCapped = runScenario({
        id: "cin-cap",
        initialDbz: 28,
        radiusKm: 7,
        cape: 260,
        cin: -120,
        li: 0.2,
        rhLow: 72,
        rhMid: 65,
        w700: -0.22
      });
      // 4) Sustained high-CAPE broad supercell/cluster
      const highCape = runScenario({
        id: "high-cape",
        initialDbz: 44,
        radiusKm: 15,
        cape: 1600,
        cin: -5,
        li: -5.2,
        rhLow: 88,
        rhMid: 84,
        w700: 0.42,
        windLowKt: 16,
        windHighKt: 42
      });

      const lifetimes = [
        dryEntrain.dissipationMinutes,
        shearTorn.dissipationMinutes,
        cinCapped.dissipationMinutes,
        highCape.dissipationMinutes
      ];
      const uniqueLifetimes = new Set(lifetimes.map((v) => String(v)));
      expect(uniqueLifetimes.size).toBeGreaterThanOrEqual(3);

      expect(dryEntrain.dissipationReasonCode).toBe("DRY_ENTRAINMENT");
      expect(shearTorn.dissipationReasonCode).toBe("SHEAR_TEARING");
      expect(["CIN_CAP_SUBSIDENCE", "DRY_ENTRAINMENT", "DIURNAL_STABILIZATION"]).toContain(
        cinCapped.dissipationReasonCode
      );
      if (highCape.dissipationMinutes !== null) {
        expect(highCape.dissipationMinutes).toBeGreaterThan(
          dryEntrain.dissipationMinutes ?? 0
        );
      }
    });
  });

  // =========================================================================
  // Suite 4: No Uniform +180d Hotspot Outputs & Diurnal Fallback Curve (RC-4)
  // =========================================================================
  describe("4. Continuous Sub-Hourly Hotspot Timing (No +180d Collapse)", () => {
    it("4a. Hotspot synthesis across convective/frontal/DEK regimes produces differentiated expectedOnsetMin values instead of collapsing to 180", () => {
      // Scenario where hour 3 has peak thermodynamic support (previously collapsed ALL hotspots to +180d!)
      const soundings = make11LevelSoundings({
        hours: 4,
        temp2mC: 24,
        temp850C: 12,
        temp700C: 1,
        temp500C: -18,
        rhLowPct: 86,
        rhMidPct: 78,
        windLowKt: 16,
        windMidKt: 26,
        windHighKt: 38
      });
      const baseHourly = makeHourlySeries({
        hours: 4,
        temp2mC: 22,
        rhPct: 80,
        cape: 420,
        cin: -30,
        liftedIndex: -1.2,
        w700Ms: 0.14
      });
      // Make hour 3 strongest so old logic would hit bestHourIdx===3 -> clamp(..., 180)
      const progressiveHourly: MultiBrainHourlyInput[] = baseHourly.map((h, idx) => ({
        ...h,
        temperature: 22 + idx * 1.1,
        humidity: 78 + idx * 3,
        cape: 420 + idx * 240,
        cin: -28 + idx * 7,
        liftedIndex: -1.2 - idx * 1.0,
        verticalVelocity700Ms: 0.16 + idx * 0.11
      }));

      const coupledLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly: progressiveHourly,
        hourlySoundings: soundings,
        elevationM: 120
      });

      const hotspots = synthesizeInitiationHotspots({
        provinceCode: "TR-34",
        targetLat: 41.0082,
        targetLon: 28.9784,
        targetElevationM: 120,
        targetNameTr: "İstanbul",
        regime: "CONVECTIVE_CELLULAR",
        coupledLayers,
        hourly: progressiveHourly,
        hourlySoundings: soundings,
        extractedMasses: [],
        radarBacked: true,
        opticalSpeedKmh: 28,
        opticalFromDeg: 250,
        steeringFromDeg: 250,
        steeringToDeg: 70,
        pressureDelta3hHpa: -1.4,
        marmaraSstC: null,
        westBlackSeaSstC: null,
        seaOrLakeTempC: 16,
        dekActive: false,
        spatialTerrainCandidates: [
          { id: "tr-34-catalca", nameTr: "Çatalca Sırtı", lat: 41.14, lon: 28.46, elevationM: 320 },
          { id: "tr-34-sile", nameTr: "Şile Kıyı", lat: 41.17, lon: 29.61, elevationM: 45 },
          { id: "tr-34-beykoz", nameTr: "Beykoz Tepeleri", lat: 41.13, lon: 29.10, elevationM: 225 }
        ]
      });

      expect(hotspots.length).toBeGreaterThanOrEqual(4);
      const onsets = hotspots.map((h) => h.expectedOnsetMin);
      const distinctOnsets = new Set(onsets);
      expect(distinctOnsets.size).toBeGreaterThanOrEqual(3);
      expect(onsets.every((m) => m >= 10 && m <= 210)).toBe(true);
      expect(onsets.every((m) => m === 180)).toBe(false);
    });

    it("4b. Cold-cache buildFallbackSynopticContextForCoord emits non-flat diurnal progression while keeping nocturnal solarElevationDeg < 0", () => {
      const dayCtx = buildFallbackSynopticContextForCoord({
        lat: 39.93,
        lon: 32.86,
        provinceCode: "TR-06",
        elevationM: 890,
        nowMs: Date.UTC(2026, 6, 15, 9, 0, 0), // 12:00 TRT
        steeringWindFromDeg: 250,
        steeringSpeedKmh: 26
      });
      expect(dayCtx.hourly).toHaveLength(4);
      const temps = dayCtx.hourly.map((h) => h.temperature);
      const uniqueTemps = new Set(temps);
      expect(uniqueTemps.size).toBeGreaterThanOrEqual(2);

      const nightCtx = buildFallbackSynopticContextForCoord({
        lat: 40.19,
        lon: 29.06,
        provinceCode: "TR-16",
        nowMs: Date.UTC(2026, 11, 10, 21, 0, 0)
      });
      expect(nightCtx.hourly[0].solarElevationDeg).toBeLessThan(0);
    });
  });

  // =========================================================================
  // Suite 5: Regime Physics (Convective, Stratiform/Melting-Virga, DEK, Nowcast) & /api/radar E2E
  // =========================================================================
  describe("5. Physical Convective/Stratiform/DEK/Melting-Virga Evolution & /api/radar E2E", () => {
    it("5a. Convective physics: higher CAPE + moderate shear extends lifetime vs high-DCAPE / small-radius dry entrainment", () => {
      const makeCell = (opts: {
        cape: number;
        dcape: number;
        rhMid: number;
        shearKt: number;
        radiusKm: number;
      }) => {
        const s = make11LevelSoundings({
          hours: 4,
          temp2mC: 25,
          temp850C: 14,
          temp700C: 2,
          temp500C: -17,
          rhLowPct: 84,
          rhMidPct: opts.rhMid,
          windLowKt: 12,
          windMidKt: 22,
          windHighKt: 12 + opts.shearKt
        });
        const h = makeHourlySeries({
          hours: 4,
          temp2mC: 25,
          rhPct: 84,
          cape: opts.cape,
          cin: -10,
          liftedIndex: opts.cape > 800 ? -4.0 : -1.0,
          w700Ms: 0.3
        });
        const baseLayers = buildCoupledAtmosphericLayerSnapshots({
          hourly: h,
          hourlySoundings: s,
          elevationM: 50
        }).map((l) => ({ ...l, dcapeJkg: opts.dcape }));

        return integrateMassLifecycle({
          provinceCode: "TR-34",
          pointId: "conv-probe",
          nameTr: "Convective Probe",
          startLat: 41.0,
          startLon: 29.0,
          targetLat: 41.0,
          targetLon: 29.0,
          elevationM: 50,
          initialDbz: 40,
          initialGrowthDbzPerMin: 0,
          baseRadiusKm: opts.radiusKm,
          startOffsetMin: 0,
          regime: "CONVECTIVE_CELLULAR",
          coupledLayers: baseLayers,
          hourly: h,
          hourlySoundings: s,
          radarBacked: true,
          opticalSpeedKmh: 20,
          opticalFromDeg: 250,
          mode: "mass"
        });
      };

      const organized = makeCell({
        cape: 1450,
        dcape: 180,
        rhMid: 82,
        shearKt: 28,
        radiusKm: 14
      });
      const pulseEntrain = makeCell({
        cape: 380,
        dcape: 950,
        rhMid: 34,
        shearKt: 10,
        radiusKm: 5
      });

      const orgMaxDbz = Math.max(...organized.waypoints.map((w) => w.projectedDbz));
      const pulseMaxDbz = Math.max(...pulseEntrain.waypoints.map((w) => w.projectedDbz));
      expect(orgMaxDbz).toBeGreaterThan(pulseMaxDbz);
      if (organized.dissipationMinutes !== null && pulseEntrain.dissipationMinutes !== null) {
        expect(organized.dissipationMinutes).toBeGreaterThan(
          pulseEntrain.dissipationMinutes
        );
      }
    });

    it("5b. Stratiform physics: sub-cloud virga dry layer & melting cooling decay faster than saturated frontal lift", () => {
      const moistLayer: CoupledAtmosphericLayerSnapshot = {
        hourIdx: 0,
        timeIso: "2026-12-10T12:00",
        hourLabel: "12:00",
        surfacePressureHpa: 1012,
        temp2mC: 11,
        wetBulbC: 9.8,
        dewPointC: 9.2,
        rhPct: 90,
        windSpeedKmh: 22,
        windDirectionDeg: 240,
        precipMmHr: 2.0,
        capeJkg: 40,
        cinJkg: -15,
        liftedIndex: 2.0,
        kIndex: 26,
        bulkShear06Kt: 24,
        lapseRate700500CPerKm: 5.8,
        freezingLevelM: 2200,
        snowLineM: 1900,
        verticalVelocity700Ms: 0.25,
        lclHeightM: 380,
        lfcPressureHpa: null,
        elPressureHpa: null,
        levels: []
      };
      const moistInterp = interpolateCoupledLayerAtTime({
        coupledLayers: [moistLayer],
        hourlySoundings: [],
        tMin: 30
      });
      expect(moistInterp).not.toBeNull();

      const moistRates = computePhysicalEvolutionRates({
        regime: "STRATIFORM_SHIELD",
        dbz: 28,
        radiusKm: 16,
        elevationM: 80,
        elapsedSinceStartMin: 30,
        initialGrowthDbzPerMin: 0,
        initialCapeJkg: 40,
        capeRemainingFrac: 1,
        triggerScore: 0.6,
        rh700_500: 88,
        rh850Eff: 90,
        blSat: 0.9,
        dewPointSpreadC: 1.8,
        lclHeightM: moistInterp!.layer.lclHeightM,
        wetBulbC: moistInterp!.layer.wetBulbC,
        meltingEnergyJkg: 0,
        capeJkg: moistInterp!.layer.capeJkg,
        cinJkg: moistInterp!.layer.cinJkg,
        dcapeJkg: 0,
        bulkShear06Kt: 24,
        verticalVelocity700Ms: moistInterp!.layer.verticalVelocity700Ms,
        solarElevationDeg: 20,
        oroDbzPerMin: 0,
        deltaTSst850C: null,
        dekActive: false
      });
      const dryMeltingRates = computePhysicalEvolutionRates({
        regime: "STRATIFORM_SHIELD",
        dbz: 24,
        radiusKm: 16,
        elevationM: 80,
        elapsedSinceStartMin: 30,
        initialGrowthDbzPerMin: 0,
        initialCapeJkg: 20,
        capeRemainingFrac: 1,
        triggerScore: 0.4,
        rh700_500: 54,
        rh850Eff: 58,
        blSat: 0.45,
        dewPointSpreadC: 9.5,
        lclHeightM: 1480,
        wetBulbC: 1.2,
        meltingEnergyJkg: 38,
        capeJkg: 20,
        cinJkg: -20,
        dcapeJkg: 0,
        bulkShear06Kt: 24,
        verticalVelocity700Ms: -0.05,
        solarElevationDeg: 20,
        oroDbzPerMin: 0,
        deltaTSst850C: null,
        dekActive: false
      });

      expect(moistRates.dDbzDt).toBeGreaterThan(dryMeltingRates.dDbzDt);
      expect(dryMeltingRates.dMeltingVirga).toBeGreaterThan(0);
    });

    it("5c. DEK physics: open water (0 m, ΔT>=14°C) intensifies/sustains, flat inland (100 m) decays, coastal slope upslope boosts", () => {
      const dekSoundings = make11LevelSoundings({
        hours: 2,
        temp2mC: 2.0,
        temp850C: -8.5,
        temp700C: -18.0,
        temp500C: -34.0,
        rhLowPct: 86,
        rhMidPct: 76
      });
      const dekHourly = makeHourlySeries({
        hours: 2,
        temp2mC: 2.0,
        wetBulbC: 0.6,
        rhPct: 84,
        cape: 180,
        cin: -5,
        w700Ms: 0.14
      });
      const dekLayers = buildCoupledAtmosphericLayerSnapshots({
        hourly: dekHourly,
        hourlySoundings: dekSoundings,
        elevationM: 10
      });
      const interp = interpolateCoupledLayerAtTime({
        coupledLayers: dekLayers,
        hourlySoundings: dekSoundings,
        tMin: 30
      });
      expect(interp).not.toBeNull();

      const baseRateParams = {
        regime: "CRYOSPHERE_DEK_BAND" as const,
        dbz: 30,
        radiusKm: 8,
        elapsedSinceStartMin: 30,
        initialGrowthDbzPerMin: 0,
        initialCapeJkg: 180,
        capeRemainingFrac: 1,
        triggerScore: 0.55,
        rh700_500: 76,
        rh850Eff: 86,
        blSat: 0.84,
        dewPointSpreadC: 2.5,
        lclHeightM: interp!.layer.lclHeightM,
        wetBulbC: interp!.layer.wetBulbC,
        meltingEnergyJkg: 0,
        capeJkg: interp!.layer.capeJkg,
        cinJkg: interp!.layer.cinJkg,
        dcapeJkg: 0,
        bulkShear06Kt: 20,
        verticalVelocity700Ms: 0.14,
        solarElevationDeg: 15,
        deltaTSst850C: 17.0,
        dekActive: true
      };

      const openWater = computePhysicalEvolutionRates({
        ...baseRateParams,
        elevationM: 0,
        oroDbzPerMin: 0
      });
      const flatInland = computePhysicalEvolutionRates({
        ...baseRateParams,
        elevationM: 140,
        oroDbzPerMin: 0
      });
      const coastalUpslope = computePhysicalEvolutionRates({
        ...baseRateParams,
        elevationM: 380,
        oroDbzPerMin: 0.045
      });

      expect(openWater.dDbzDt).toBeGreaterThan(flatInland.dDbzDt);
      expect(coastalUpslope.dDbzDt).toBeGreaterThan(flatInland.dDbzDt);
      expect(coastalUpslope.gOro).toBeGreaterThan(0);
    });

    it("5d. runPhysicalMultiScaleNowcast & evaluateBursa2dRadarFieldForTargetAnd22Points preserve RadarNowcastResult contract and yield spatially differentiated 22-point forecasts", () => {
      const quad = selectBursa2x2RadarTileQuad(250);
      const width = 1024;
      const height = 1024;
      const osm = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
      const mud = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "mudanya")!;
      const ulu = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "uludag")!;
      const osmProj = projectPointTo2x2RadarGrid(osm.lat, osm.lon, quad.originTx, quad.originTy);
      const mudProj = projectPointTo2x2RadarGrid(mud.lat, mud.lon, quad.originTx, quad.originTy);

      const prevGrid = new Float32Array(width * height);
      const currGrid = new Float32Array(width * height);
      // Heavy cell approaching from Mudanya/West toward Osmangazi, nothing east
      paintEllipseDbz(prevGrid, width, height, mudProj.px - 10, mudProj.py, 18, 12, 10, 44, 24);
      paintEllipseDbz(currGrid, width, height, mudProj.px, mudProj.py, 18, 12, 10, 47, 26);

      const directNowcast = runPhysicalMultiScaleNowcast({
        currGrid,
        prevGrid,
        width,
        height,
        targetPx: osmProj.px,
        targetPy: osmProj.py,
        baseTimeMs: Date.UTC(2026, 11, 10, 12, 0, 0),
        frameIntervalMin: 10,
        metersPerPixel: 466,
        steering: {
          steeringWindFromDeg: 270,
          steeringWindSpeedKt: 24,
          surfaceTempC: 18,
          surfaceDewPointC: 14
        },
        capeJkg: 820,
        bulkShear06Kt: 28,
        rh700_500: 78
      });

      expect(directNowcast.radarAvailable).toBe(true);
      expect(directNowcast.steps5Min).toHaveLength(37);
      expect(
        directNowcast.steps5Min.every(
          (s) => Number.isFinite(s.estimatedDbz) && Number.isFinite(s.rainRateMmHr)
        )
      ).toBe(true);

      const bundle = evaluateBursa2dRadarFieldForTargetAnd22Points({
        targetLat: osm.lat,
        targetLon: osm.lon,
        quad,
        currGrid,
        prevGrid,
        width,
        height,
        baseTimeMs: Date.UTC(2026, 11, 10, 12, 0, 0),
        intervalMin: 10,
        steering: {
          steeringWindFromDeg: 270,
          steeringWindSpeedKt: 24,
          surfaceTempC: 18,
          surfaceDewPointC: 14
        },
        includeAll22Points: true
      });

      expect(bundle.targetNowcast.steps5Min).toHaveLength(37);
      expect(bundle.points22.size).toBe(22);
      const mudFc = bundle.points22.get(mud.districtKey)!;
      const uluFc = bundle.points22.get(ulu.districtKey)!;
      expect(mudFc.currentDbz).toBeGreaterThan(30);
      expect(uluFc.peakDbz3h).toBeGreaterThanOrEqual(0);
    });

    it("5e. GET /api/radar E2E with mocked 2x2 Scheme-2 PNG frames yields non-uniform growth, differentiated lifetimes/onsets, elev=1890, bare cache, and 0% TR-16 leakage", async () => {
      const istLat = 41.0082;
      const istLon = 28.9784;
      const { tileX, tileY, pixelX, pixelY } = latLonToSlippyTilePixel(
        istLat,
        istLon,
        RAINVIEWER_NATIVE_MAX_ZOOM,
        RAINVIEWER_HD_TILE_SIZE
      );
      const originTx = pixelX < 256 ? tileX - 1 : tileX;
      const originTy = pixelY < 256 ? tileY - 1 : tileY;
      const targetPx = (tileX - originTx) * 512 + pixelX;
      const targetPy = (tileY - originTy) * 512 + pixelY;

      const width = 1024;
      const height = 1024;
      const olderGrid = new Float32Array(width * height);
      const prevGrid = new Float32Array(width * height);
      const currGrid = new Float32Array(width * height);

      // Dry target center, 3 distinct cells moving at different speeds & intensity tendencies
      const c1 = { cx: Math.max(100, targetPx - 130), cy: Math.max(100, targetPy - 110) };
      paintEllipseDbz(olderGrid, width, height, c1.cx - 20, c1.cy - 6, 12, 10, 10, 30, 21);
      paintEllipseDbz(prevGrid, width, height, c1.cx - 10, c1.cy - 3, 13, 11, 10, 35, 24);
      paintEllipseDbz(currGrid, width, height, c1.cx, c1.cy, 14, 12, 10, 41, 27);

      const c2 = { cx: Math.max(100, targetPx - 145), cy: Math.min(height - 100, targetPy + 140) };
      paintEllipseDbz(olderGrid, width, height, c2.cx - 14, c2.cy + 14, 15, 13, -15, 47, 30);
      paintEllipseDbz(prevGrid, width, height, c2.cx - 7, c2.cy + 7, 14, 12, -15, 40, 26);
      paintEllipseDbz(currGrid, width, height, c2.cx, c2.cy, 13, 11, -15, 33, 22);

      const c3 = { cx: Math.min(width - 100, targetPx + 150), cy: targetPy + 25 };
      paintEllipseDbz(olderGrid, width, height, c3.cx - 28, c3.cy - 4, 16, 12, 0, 37, 24);
      paintEllipseDbz(prevGrid, width, height, c3.cx - 14, c3.cy - 2, 16, 12, 0, 37, 24);
      paintEllipseDbz(currGrid, width, height, c3.cx, c3.cy, 16, 12, 0, 37, 24);

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const nowSec = Math.floor(nowMs / 1000);

      // Seed valid snapshot for TR-34 Istanbul so /api/radar runs full 11-level thermodynamic coupling
      const istHourly = makeFullHourlyPoints(8, nowIso).map((h, idx) => ({
        ...h,
        cape: 380 + idx * 140,
        cin: -25 + idx * 4,
        liftedIndex: -1.4 - idx * 0.6,
        verticalVelocity700Ms: 0.14 + idx * 0.06
      }));
      const istSoundings = make11LevelSoundings({
        hours: 8,
        temp2mC: 21,
        temp850C: 10,
        temp700C: 0,
        temp500C: -18,
        rhLowPct: 84,
        rhMidPct: 64
      });
      const istBundle = {
        location: {
          id: "tr-34-merkez",
          name: "İstanbul",
          provinceCode: "TR-34",
          country: "Türkiye",
          countryCode: "TR",
          lat: istLat,
          lon: istLon,
          elevation: 40,
          timezone: "Europe/Istanbul"
        },
        source: "hybrid-nwp-verified",
        fetchedAt: nowIso,
        timezone: "Europe/Istanbul",
        utcOffsetSeconds: 10800,
        freshness: {
          status: "live",
          sourceTier: "live",
          fetchedAt: nowIso,
          cachedAtMs: nowMs,
          ageSeconds: 0
        },
        current: {
          time: istHourly[0].time,
          temperature: 21,
          apparentTemperature: 21,
          wetBulbC: 18.2,
          humidity: 82,
          dewPoint: 17.8,
          pressure: 1011,
          pressureDelta3h: -1.5,
          pressureTrend: "düşüyor",
          pressureTrendDetail: "Düşüş",
          windSpeed: 24,
          windGusts: 36,
          windDirection: 245,
          beaufort: { scale: 4, label: "Orta" },
          cloudCover: 78,
          visibilityKm: 10,
          uvIndex: 2,
          uvLabel: "Düşük",
          precipitation: 1.2,
          precipProbability: 75,
          precipType: "rain",
          precipPhase: "rain",
          weatherCode: 61,
          condition: "Sağanak",
          isStorm: false,
          isDay: true,
          solarElevationDeg: 26,
          daylight: 0.6,
          sunrise: "07:30",
          sunset: "17:45"
        },
        hourly: istHourly,
        hourlySoundings: istSoundings,
        daily: [],
        sounding: istSoundings[0],
        hybrid: {
          activeModels: ["ecmwfIfs", "icon"],
          confidencePct: 86,
          tempSpreadC: 0.8,
          pressureSpreadHpa: 0.9,
          currentBreakdown: {},
          verification: { mode: "wmo-prior", station: null, stations: [], matchedHours: 24, winners: {}, rows: [] },
          attributions: []
        }
      } as unknown as WeatherBundle;

      saveWeatherSnapshotToDisk(istBundle, nowMs, true, {
        provinceCode: "TR-34",
        elevationM: 40,
        id: "tr-34-merkez"
      });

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
                    { time: nowSec - 1200, path: "/v2/radar/p0" },
                    { time: nowSec - 600, path: "/v2/radar/p1" },
                    { time: nowSec, path: "/v2/radar/p2" }
                  ],
                  nowcast: []
                }
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            );
          }
          const match = /\/(p0|p1|p2)\/512\/7\/(\d+)\/(\d+)\//.exec(url);
          if (match) {
            const frame = match[1];
            const tx = Number(match[2]);
            const ty = Number(match[3]);
            const offX = (tx - originTx) * 512;
            const offY = (ty - originTy) * 512;
            if (offX >= 0 && offX <= 512 && offY >= 0 && offY <= 512) {
              const grid = frame === "p2" ? currGrid : frame === "p1" ? prevGrid : olderGrid;
              const png = encodeGridTileToPng(grid, width, offX, offY);
              return new Response(Buffer.from(png), {
                status: 200,
                headers: { "Content-Type": "image/png" }
              });
            }
          }
          return new Response("Not Found", { status: 404 });
        })
      );

      // 1. TR-34 İstanbul E2E
      const istRes = await getRadarRoute(
        new NextRequest(
          `https://atmos.local/api/radar?lat=${istLat}&lon=${istLon}&province=TR-34`
        )
      );
      expect(istRes.status).toBe(200);
      expect(istRes.headers.get("cache-control")).toContain("no-store");
      const istJson = await istRes.json();

      expect(istJson.bursaWarnings).toBeUndefined();
      expect(istJson.systemIntel).toBeDefined();
      expect(istJson.systemIntel.provinceCode).toBe("TR-34");
      expect(JSON.stringify(istJson.systemIntel)).not.toMatch(BURSA_LEAK_RE);

      const masses = istJson.systemIntel.extractedMasses as Array<{
        growthDbzPerMin: number;
        dissipationMinutes: number | null;
        dissipationReasonCode: string;
      }>;
      expect(masses.length).toBeGreaterThanOrEqual(3);
      const growths = masses.map((m) => m.growthDbzPerMin);
      expect(growths.every((g) => Math.abs(g) < 0.32)).toBe(true);
      expect(Math.max(...growths) - Math.min(...growths)).toBeGreaterThan(0.1);
      expect(masses.every((m) => m.dissipationReasonCode === "DOMAIN_EXIT" && m.dissipationMinutes === 15)).toBe(false);
      expect(masses.every((m) => m.dissipationReasonCode === "SHEAR_TEARING" && m.dissipationMinutes === 195)).toBe(false);

      const hotspots = istJson.systemIntel.initiationHotspots as Array<{
        expectedOnsetMin: number;
      }>;
      if (hotspots.length >= 2) {
        const uniqueOnsets = new Set(hotspots.map((h) => h.expectedOnsetMin));
        expect(uniqueOnsets.size).toBeGreaterThanOrEqual(2);
        expect(hotspots.every((h) => h.expectedOnsetMin === 180)).toBe(false);
      }

      // 2. TR-25 Erzurum explicit elev=1890 preservation + zero TR-16 leakage
      const erzRes = await getRadarRoute(
        new NextRequest(
          "https://atmos.local/api/radar?lat=39.90&lon=41.27&elev=1890&province=TR-25"
        )
      );
      expect(erzRes.status).toBe(200);
      const erzJson = await erzRes.json();
      expect(erzJson.bursaWarnings).toBeUndefined();
      expect(erzJson.systemIntel.provinceCode).toBe("TR-25");
      expect(erzJson.systemIntel.initiationHotspots[0].elevationM).toBe(1890);
      expect(JSON.stringify(erzJson.systemIntel)).not.toMatch(BURSA_LEAK_RE);

      // 3. Bare GET /api/radar preserves public CDN caching + no systemIntel/bursaWarnings
      const bareRes = await getRadarRoute(
        new NextRequest("https://atmos.local/api/radar")
      );
      expect(bareRes.status).toBe(200);
      expect(bareRes.headers.get("cache-control")).toContain("public");
      const bareJson = await bareRes.json();
      expect(bareJson.bursaWarnings).toBeUndefined();
      expect(bareJson.systemIntel).toBeUndefined();
    });
  });

  // =========================================================================
  // Suite 6: Immutability & RED-05 Client/Server Isolation Guards (R3)
  // =========================================================================
  describe("6. Frozen Bursa SHA-256 Vault & RED-05 Isolation Guards", () => {
    it("6a. All 11 frozen Bursa vault files (including lib/radar-nowcast.ts) remain 100% SHA-256 byte-identical", () => {
      const check = verifyBursaImmutabilityManifest(REPO_ROOT);
      expect(check.ok).toBe(true);
      expect(check.checkedCount).toBe(11);
      expect(check.violations).toEqual([]);
    });

    it("6b. lib/radar-physics-evolution.ts & lib/radar-multi-brain.ts have zero node:*/fetch/server store imports, and RED-05 client isolation holds", () => {
      const forbiddenServerRe =
        /^(node:|fs$|path$|snapshot-store|cloud-kv|synoptic-cube|open-meteo-client|prewarm-engine|province-stencil|state-ledger|catalog-1102|mgm-national-live)/;

      for (const rel of [
        "lib/radar-physics-evolution.ts",
        "lib/radar-multi-brain.ts"
      ]) {
        const abs = path.join(REPO_ROOT, rel);
        const src = fs.readFileSync(abs, "utf8");
        expect(src).not.toMatch(/\bfetch\s*\(/);
        const imports = collectRuntimeImportsAst(abs);
        for (const imp of imports) {
          const base = imp.replace(/^(\.\.?\/)+|@\//g, "");
          expect(base).not.toMatch(forbiddenServerRe);
        }
      }

      // lib/radar-intel-ui.ts exact runtime import lock
      const uiHelperImports = collectRuntimeImportsAst(
        path.join(REPO_ROOT, "lib/radar-intel-ui.ts")
      ).sort();
      expect(uiHelperImports).toEqual([
        "./location-url",
        "./radar-palette",
        "./weather-client"
      ]);

      // Client components must not import radar-physics-evolution or radar-multi-brain at runtime
      for (const rel of [
        "components/LiveRadarMap.tsx",
        "components/WorldView.tsx",
        "components/CapeLabView.tsx"
      ]) {
        const imports = collectRuntimeImportsAst(path.join(REPO_ROOT, rel));
        for (const imp of imports) {
          expect(imp).not.toMatch(/radar-physics-evolution|radar-multi-brain|radar-system-analyzer|snapshot-store|cloud-kv/);
        }
      }
    });
  });
});
