import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import {
  evaluateBursa2dRadarFieldForTargetAnd22Points,
  projectPointTo2x2RadarGrid,
  resetBursa2dRadarCacheForTests,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import {
  createEmptyBursaRadarAdaptiveLedger,
  updateBursa24hAdaptiveRadarState,
  type Bursa22ThermoBaselineEntry
} from "../lib/bursa-radar-adaptive";
import { resetBursaRadarAdaptiveStoreForTests } from "../lib/bursa-radar-adaptive-store";
import {
  latLonToSlippyTilePixel,
  RAINVIEWER_HD_TILE_SIZE,
  RAINVIEWER_NATIVE_MAX_ZOOM
} from "../lib/radar-nowcast";
import { RAINVIEWER_DBZ_ANCHORS } from "../lib/radar-palette";
import {
  fetchLocalRadarPatchForCoord,
  resetLocalRadarPatchCacheForTests
} from "../lib/radar-system-analyzer";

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
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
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
  ihdr[8] = 8;
  ihdr[9] = 6;

  const raw = new Uint8Array(tileSize * (1 + tileSize * 4));
  for (let y = 0; y < tileSize; y++) {
    const rowStart = y * (1 + tileSize * 4);
    raw[rowStart] = 0;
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
  peakDbz: number,
  edgeDbz: number
): void {
  const bound = Math.ceil(Math.max(rx, ry)) + 2;
  const x0 = Math.max(0, Math.floor(cx - bound));
  const x1 = Math.min(width - 1, Math.ceil(cx + bound));
  const y0 = Math.max(0, Math.floor(cy - bound));
  const y1 = Math.min(height - 1, Math.ceil(cy + bound));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const n2 = ((x - cx) ** 2) / (rx * rx) + ((y - cy) ** 2) / (ry * ry);
      if (n2 <= 1) {
        const val = peakDbz - (peakDbz - edgeDbz) * Math.sqrt(n2);
        const idx = y * width + x;
        if (val > grid[idx]) grid[idx] = val;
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
      temp2mC: 21,
      wetBulbC: 17.5,
      dewPointC: 15.6,
      rhPct: 76,
      windSpeedKmh: 24,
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
      temp700C: -7,
      temp500C: -19.5,
      verticalVelocity700Ms: 0.48,
      freezingLevelM: 3400,
      snowLineM: 3150,
      meltingEnergyJkg: 480,
      marmaraSstC: 21,
      westBlackSeaSstC: 19.8,
      dualSeaFetchKm: 40,
      dekActive: false
    };
  }
  return out;
}

describe("Gate 2 Challenger Shard 2 — Grid Stride Aliasing & Adaptive 22-Point Regressions", () => {
  beforeEach(() => {
    resetLocalRadarPatchCacheForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaRadarAdaptiveStoreForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetLocalRadarPatchCacheForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaRadarAdaptiveStoreForTests();
  });

  it("1. fetchLocalRadarPatchForCoord detects optical flow for storms located strictly between 256-px columns (no stride-256 aliasing)", async () => {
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
    const w = 1024;
    const h = 1024;
    const prev = new Float32Array(w * h);
    const curr = new Float32Array(w * h);

    // Storm stays strictly inside x in [326, 388], never crossing columns 0, 256, 512, 768
    paintEllipseDbz(prev, w, h, 350, 400, 24, 24, 44, 22);
    paintEllipseDbz(curr, w, h, 364, 404, 24, 24, 48, 22);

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
                  { time: nowSec - 600, path: "/v2/radar/p1" },
                  { time: nowSec, path: "/v2/radar/p2" }
                ],
                nowcast: []
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        const m = /\/(p1|p2)\/512\/7\/(\d+)\/(\d+)\//.exec(url);
        if (m) {
          const ox = (Number(m[2]) - originTx) * 512;
          const oy = (Number(m[3]) - originTy) * 512;
          if (ox >= 0 && ox <= 512 && oy >= 0 && oy <= 512) {
            const png = encodeGridTileToPng(m[1] === "p2" ? curr : prev, w, ox, oy);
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
    expect(patch!.flowField?.nodes.length ?? 0).toBeGreaterThan(0);
    expect(patch!.flowField?.consensusConfidence ?? 0).toBeGreaterThan(0.25);
    expect(patch!.opticalAdvectionSpeedKmH).toBeGreaterThan(15);
  });

  it("2. evaluateBursa2dRadarFieldForTargetAnd22Points preserves prevGrid optical flow for Mudanya cells between 256-px columns", () => {
    const quad = selectBursa2x2RadarTileQuad(270);
    const osmPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
    const mudPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "mudanya")!;
    const mudProj = projectPointTo2x2RadarGrid(mudPt.lat, mudPt.lon, quad.originTx, quad.originTy);

    const w = 1024;
    const h = 1024;
    const prev = new Float32Array(w * h);
    const curr = new Float32Array(w * h);

    // Mudanya is at px=649 (strictly between cols 512 and 768)
    paintEllipseDbz(prev, w, h, mudProj.px - 10, mudProj.py, 13, 11, 36, 23);
    paintEllipseDbz(curr, w, h, mudProj.px, mudProj.py, 14, 12, 43, 26);

    const bundle = evaluateBursa2dRadarFieldForTargetAnd22Points({
      targetLat: osmPt.lat,
      targetLon: osmPt.lon,
      quad,
      prevGrid: prev,
      currGrid: curr,
      width: w,
      height: h,
      intervalMin: 10,
      baseTimeMs: Date.now(),
      steering: {
        steeringWindFromDeg: 270,
        steeringWindSpeedKt: 22,
        surfaceTempC: 21,
        surfaceDewPointC: 15.6
      },
      includeAll22Points: true
    });

    const mudFc = bundle.points22.get("mudanya");
    expect(mudFc).toBeDefined();
    expect(mudFc!.motionConfidence ?? 0).toBeGreaterThan(0.25);
    expect(mudFc!.growthDbzPerMin ?? 0).toBeGreaterThan(0.05);
    expect(mudFc!.localSpeedKmH ?? 0).toBeLessThan(35);
  });

  it("3. Adaptive 22-point evaluation propagates approaching intensifying cell growth and honors virga/dry decay suppression", () => {
    const quad = selectBursa2x2RadarTileQuad(270);
    const osmPt = BURSA_CRYOSPHERE_22_POINTS.find((p) => p.districtKey === "osmangazi")!;
    const osmProj = projectPointTo2x2RadarGrid(osmPt.lat, osmPt.lon, quad.originTx, quad.originTy);
    const w = 1024;
    const h = 1024;
    const t0 = Date.now();
    const thermo = makeConvectiveThermoBaseline22();

    // 3a. Intensifying cell 28 px upwind of dry Osmangazi (32 -> 44 dBZ / 10 min)
    const pPrev = new Float32Array(w * h);
    const pCurr = new Float32Array(w * h);
    paintEllipseDbz(pPrev, w, h, osmProj.px - 38, osmProj.py, 16, 14, 32, 20);
    paintEllipseDbz(pCurr, w, h, osmProj.px - 28, osmProj.py, 16, 14, 44, 26);
    paintEllipseDbz(pPrev, w, h, 512, 300, 10, 10, 30, 20);
    paintEllipseDbz(pCurr, w, h, 522, 300, 10, 10, 30, 20);

    const bundleInt = evaluateBursa2dRadarFieldForTargetAnd22Points({
      targetLat: osmPt.lat,
      targetLon: osmPt.lon,
      quad,
      prevGrid: pPrev,
      currGrid: pCurr,
      width: w,
      height: h,
      intervalMin: 10,
      baseTimeMs: t0,
      steering: {
        steeringWindFromDeg: 270,
        steeringWindSpeedKt: 22,
        surfaceTempC: 21,
        surfaceDewPointC: 15.6
      },
      capeJkg: 1350,
      bulkShear06Kt: 34,
      rh700_500: 76,
      omega700Ms: 0.48,
      includeAll22Points: true
    });

    const adapInt = updateBursa24hAdaptiveRadarState({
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
      currGrid: pCurr,
      prevGrid: pPrev,
      advectionSpeedKmH: bundleInt.targetNowcast.advectionSpeedKmH,
      advectionFromDeg: bundleInt.targetNowcast.advectionFromDeg,
      points22Radar: bundleInt.points22,
      thermoBaseline22: thermo
    });

    expect(adapInt.ledger.pointKinematics22?.[osmPt.id]?.growthDbzPerMin ?? 0).toBeGreaterThan(0.05);

    // 3b. Virga / dry decay cell 45 px upwind where points22Radar predicts nextOnsetMinutes=null & peakDbz3h < 15
    const vPrev = new Float32Array(w * h);
    const vCurr = new Float32Array(w * h);
    paintEllipseDbz(vPrev, w, h, osmProj.px - 55, osmProj.py, 10, 10, 27, 18);
    paintEllipseDbz(vCurr, w, h, osmProj.px - 45, osmProj.py, 10, 10, 24.5, 16);
    paintEllipseDbz(vPrev, w, h, 512, 300, 10, 10, 28, 18);
    paintEllipseDbz(vCurr, w, h, 522, 300, 10, 10, 28, 18);

    const bundleVirga = evaluateBursa2dRadarFieldForTargetAnd22Points({
      targetLat: osmPt.lat,
      targetLon: osmPt.lon,
      quad,
      prevGrid: vPrev,
      currGrid: vCurr,
      width: w,
      height: h,
      intervalMin: 10,
      baseTimeMs: t0,
      steering: {
        steeringWindFromDeg: 270,
        steeringWindSpeedKt: 24,
        surfaceTempC: 24,
        surfaceDewPointC: 11
      },
      capeJkg: 50,
      rh700_500: 35,
      includeAll22Points: true
    });

    const osmVirgaFc = bundleVirga.points22.get("osmangazi");
    expect(osmVirgaFc?.nextOnsetMinutes).toBeNull();
    expect(osmVirgaFc?.peakDbz3h ?? 99).toBeLessThan(15);

    const adapVirga = updateBursa24hAdaptiveRadarState({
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
      currGrid: vCurr,
      prevGrid: vPrev,
      advectionSpeedKmH: bundleVirga.targetNowcast.advectionSpeedKmH,
      advectionFromDeg: bundleVirga.targetNowcast.advectionFromDeg,
      points22Radar: bundleVirga.points22,
      thermoBaseline22: thermo
    });

    expect(adapVirga.ledger.pointKinematics22?.[osmPt.id]?.etaMinutes ?? null).toBeNull();
  });
});
