/**
 * ATMOS v5 — Physical Multi-Scale Radar Evolution Engine
 * File: lib/radar-physics-evolution.ts
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports, ZERO `fetch`,
 * ZERO server cache/store/catalog imports.
 *
 * Provides:
 *  1. Multi-scale coarse-to-fine optical-flow field estimation (`estimateMultiScaleOpticalFlowField`)
 *     with dry-tile skipping and small/non-finite grid safety guards.
 *  2. Per-object Lagrangian structure-preserving tracking (`trackObjectLagrangianTendency`)
 *     eliminating constant `+0.35 dBZ/min` clamp saturation.
 *  3. O(W×H) separable box-filtered mesoscale/convective scale separation (`computeMesoscaleEnvelopeGrid`)
 *     and local-trajectory 37-step Eulerian evolution (`evolveEulerianRadarFieldProfile` / `runPhysicalMultiScaleNowcast`).
 *  4. Continuous sub-hourly atmospheric layer interpolation (`interpolateCoupledLayerAtTime`)
 *     and regime-specific convective/stratiform/DEK/orographic/melting-virga/DCAPE rates (`computePhysicalEvolutionRates`).
 */

import type {
  NowcastSteeringContext,
  RadarMinuteStep,
  RadarNowcastResult
} from "./radar-nowcast";
import { dbzToRainRateMmHr } from "./radar-palette";
import type { RadarConvectiveCellSample } from "./snow-and-lightning-engine";
import type {
  CoupledAtmosphericLayerSnapshot,
  CoupledLayerLevelRow,
  RadarSystemRegime,
  SoundingLevel
} from "./weather-types";

const KT_TO_MS = 0.514444;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function normDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

function lerpNum(a: number, b: number, frac: number): number {
  return a + (b - a) * frac;
}

function lerpNullableNum(
  a: number | null | undefined,
  b: number | null | undefined,
  frac: number
): number | null {
  const aOk = typeof a === "number" && Number.isFinite(a);
  const bOk = typeof b === "number" && Number.isFinite(b);
  if (aOk && bOk) return lerpNum(a as number, b as number, frac);
  if (aOk) return a as number;
  if (bOk) return b as number;
  return null;
}

function lerpAngleDeg(aDeg: number, bDeg: number, frac: number): number {
  const a = normDeg(aDeg);
  const b = normDeg(bDeg);
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return normDeg(a + diff * frac);
}

function hasWetEchoInGrid(
  grid: Float32Array | null | undefined,
  minDbz = 6
): boolean {
  if (!grid || grid.length === 0) return false;
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (Number.isFinite(v) && v >= minDbz) return true;
  }
  return false;
}

// ============================================================================
// 1. MULTI-SCALE COARSE-TO-FINE OPTICAL-FLOW FIELD
// ============================================================================

export interface LocalOpticalFlowEstimate {
  dxPx: number;
  dyPx: number;
  confidence: number;
  activeEchoCount: number;
}

export interface OpticalFlowNode {
  cx: number;
  cy: number;
  dxPx: number;
  dyPx: number;
  vxPxPerMin: number;
  vyPxPerMin: number;
  speedKmH: number;
  fromDeg: number;
  confidence: number;
  activeEchoCount: number;
}

export interface MultiScaleOpticalFlowField {
  width: number;
  height: number;
  metersPerPixel: number;
  frameIntervalMin: number;
  gridCols: number;
  gridRows: number;
  nodes: OpticalFlowNode[];
  consensusVxPxPerMin: number;
  consensusVyPxPerMin: number;
  consensusSpeedKmH: number;
  consensusFromDeg: number;
  consensusConfidence: number;
  activeTileCount: number;
}

export interface PointOpticalFlowSample {
  vxPxPerMin: number;
  vyPxPerMin: number;
  speedKmH: number;
  fromDeg: number;
  toDeg: number;
  confidence: number;
}

function estimateTwoFrameMultiScaleFlow(
  prevGrid: Float32Array,
  currGrid: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  maxHalfOverride?: number
): LocalOpticalFlowEstimate {
  const total = width * height;
  if (
    width <= 2 ||
    height <= 2 ||
    prevGrid.length !== total ||
    currGrid.length !== total ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy)
  ) {
    return { dxPx: 0, dyPx: 0, confidence: 0, activeEchoCount: 0 };
  }

  const centerX = clamp(Math.round(cx), 0, width - 1);
  const centerY = clamp(Math.round(cy), 0, height - 1);
  const minDim = Math.min(width, height);

  const coarseHalf = Math.max(
    2,
    Math.min(
      36,
      Math.floor(minDim / 3),
      maxHalfOverride !== undefined ? Math.max(2, Math.round(maxHalfOverride)) : 36
    )
  );
  const rawMaxShift = Math.max(1, Math.min(30, Math.floor(minDim / 3)));
  const coarseShiftStep = rawMaxShift >= 9 ? 3 : 1;
  const coarseMaxShift = Math.max(
    coarseShiftStep,
    Math.floor(rawMaxShift / coarseShiftStep) * coarseShiftStep
  );
  const fineHalf = Math.max(2, Math.min(16, Math.floor(minDim / 3)));
  const fineRadius = Math.max(1, Math.min(6, Math.floor(minDim / 4)));

  const x0 = Math.max(0, centerX - coarseHalf);
  const x1 = Math.min(width - 1, centerX + coarseHalf);
  const y0 = Math.max(0, centerY - coarseHalf);
  const y1 = Math.min(height - 1, centerY + coarseHalf);

  let activeEchoCount = 0;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const idx = rowOff + x;
      const cv = currGrid[idx];
      const pv = prevGrid[idx];
      if ((Number.isFinite(cv) && cv >= 12) || (Number.isFinite(pv) && pv >= 12)) {
        activeEchoCount++;
      }
    }
  }

  if (activeEchoCount < 6) {
    return { dxPx: 0, dyPx: 0, confidence: 0, activeEchoCount };
  }

  const coarsePatchStep = coarseHalf >= 12 ? 3 : 1;
  const minSamplesCoarse = Math.max(4, Math.min(20, Math.floor((coarseHalf / coarsePatchStep) ** 2)));

  let coarseBestSad = Infinity;
  let coarseBestDx = 0;
  let coarseBestDy = 0;

  for (let dy = -coarseMaxShift; dy <= coarseMaxShift; dy += coarseShiftStep) {
    for (let dx = -coarseMaxShift; dx <= coarseMaxShift; dx += coarseShiftStep) {
      let sad = 0;
      let count = 0;
      for (let py = -coarseHalf; py <= coarseHalf; py += coarsePatchStep) {
        const yCurr = centerY + py;
        const yPrev = yCurr - dy;
        if (yCurr < 0 || yCurr >= height || yPrev < 0 || yPrev >= height) continue;
        const rowCurr = yCurr * width;
        const rowPrev = yPrev * width;
        for (let px = -coarseHalf; px <= coarseHalf; px += coarsePatchStep) {
          const xCurr = centerX + px;
          const xPrev = xCurr - dx;
          if (xCurr < 0 || xCurr >= width || xPrev < 0 || xPrev >= width) continue;
          const vc = currGrid[rowCurr + xCurr];
          const vp = prevGrid[rowPrev + xPrev];
          if (!Number.isFinite(vc) || !Number.isFinite(vp)) continue;
          sad += Math.abs(vc - vp);
          count++;
        }
      }
      if (count < minSamplesCoarse) continue;
      const normSad = sad / count;
      // Radial aperture tiebreaker prefers smaller cross-axis drift when SAD nearly ties
      const tieSad = normSad + 2e-4 * Math.hypot(dx, dy);
      if (tieSad < coarseBestSad) {
        coarseBestSad = tieSad;
        coarseBestDx = dx;
        coarseBestDy = dy;
      }
    }
  }

  // Fine-scale refinement around coarse optimum
  const finePatchStep = fineHalf >= 8 ? 2 : 1;
  const fineMinSamples = Math.max(4, Math.min(18, Math.floor((fineHalf / finePatchStep) ** 2)));
  const dxMin = Math.max(-coarseMaxShift, coarseBestDx - fineRadius);
  const dxMax = Math.min(coarseMaxShift, coarseBestDx + fineRadius);
  const dyMin = Math.max(-coarseMaxShift, coarseBestDy - fineRadius);
  const dyMax = Math.min(coarseMaxShift, coarseBestDy + fineRadius);
  const spanX = dxMax - dxMin + 1;
  const spanY = dyMax - dyMin + 1;
  const sadSurface = new Float64Array(spanX * spanY).fill(Infinity);

  let bestSad = Infinity;
  let bestTieSad = Infinity;
  let bestDx = coarseBestDx;
  let bestDy = coarseBestDy;

  const evalShiftSad = (dx: number, dy: number): number => {
    let sad = 0;
    let count = 0;
    for (let py = -fineHalf; py <= fineHalf; py += finePatchStep) {
      const yCurr = centerY + py;
      const yPrev = yCurr - dy;
      if (yCurr < 0 || yCurr >= height || yPrev < 0 || yPrev >= height) continue;
      const rowCurr = yCurr * width;
      const rowPrev = yPrev * width;
      for (let px = -fineHalf; px <= fineHalf; px += finePatchStep) {
        const xCurr = centerX + px;
        const xPrev = xCurr - dx;
        if (xCurr < 0 || xCurr >= width || xPrev < 0 || xPrev >= width) continue;
        const vc = currGrid[rowCurr + xCurr];
        const vp = prevGrid[rowPrev + xPrev];
        if (!Number.isFinite(vc) || !Number.isFinite(vp)) continue;
        sad += Math.abs(vc - vp);
        count++;
      }
    }
    return count >= fineMinSamples ? sad / count : Infinity;
  };

  for (let dy = dyMin; dy <= dyMax; dy++) {
    for (let dx = dxMin; dx <= dxMax; dx++) {
      const normSad = evalShiftSad(dx, dy);
      sadSurface[(dy - dyMin) * spanX + (dx - dxMin)] = normSad;
      const tieSad = normSad + 2e-4 * Math.hypot(dx, dy);
      if (tieSad < bestTieSad) {
        bestTieSad = tieSad;
        bestSad = normSad;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  if (!Number.isFinite(bestSad)) {
    return { dxPx: 0, dyPx: 0, confidence: 0, activeEchoCount };
  }

  const zeroShiftSad =
    0 >= dxMin && 0 <= dxMax && 0 >= dyMin && 0 <= dyMax
      ? sadSurface[(0 - dyMin) * spanX + (0 - dxMin)]
      : evalShiftSad(0, 0);

  let subDx = bestDx;
  let subDy = bestDy;
  const ix = bestDx - dxMin;
  const iy = bestDy - dyMin;
  if (ix > 0 && ix < spanX - 1) {
    const sLeft = sadSurface[iy * spanX + (ix - 1)];
    const sRight = sadSurface[iy * spanX + (ix + 1)];
    if (Number.isFinite(sLeft) && Number.isFinite(sRight)) {
      const denom = 2 * (sLeft - 2 * bestSad + sRight);
      if (Number.isFinite(denom) && denom > 1e-4) {
        subDx += clamp((sLeft - sRight) / denom, -0.45, 0.45);
      }
    }
  }
  if (iy > 0 && iy < spanY - 1) {
    const sUp = sadSurface[(iy - 1) * spanX + ix];
    const sDown = sadSurface[(iy + 1) * spanX + ix];
    if (Number.isFinite(sUp) && Number.isFinite(sDown)) {
      const denom = 2 * (sUp - 2 * bestSad + sDown);
      if (Number.isFinite(denom) && denom > 1e-4) {
        subDy += clamp((sUp - sDown) / denom, -0.45, 0.45);
      }
    }
  }

  const improvement =
    Number.isFinite(zeroShiftSad) && zeroShiftSad > 0.2
      ? Math.max(0, (zeroShiftSad - bestSad) / zeroShiftSad)
      : 0;
  const dispMag = Math.hypot(subDx, subDy);
  const confidence =
    dispMag < 0.25 && improvement < 0.05
      ? 0.15
      : clamp(0.28 + 0.72 * improvement, 0, 0.96);

  return {
    dxPx: Number(subDx.toFixed(2)),
    dyPx: Number(subDy.toFixed(2)),
    confidence: Number(confidence.toFixed(3)),
    activeEchoCount
  };
}

export function estimateLocalMultiScaleOpticalFlow(params: {
  prevGrid: Float32Array | null | undefined;
  currGrid: Float32Array;
  olderGrid?: Float32Array | null;
  width: number;
  height: number;
  cx: number;
  cy: number;
  maxHalfOverride?: number;
}): LocalOpticalFlowEstimate {
  const { prevGrid, currGrid, olderGrid = null, width, height, cx, cy, maxHalfOverride } = params;
  if (!prevGrid || prevGrid.length !== width * height || currGrid.length !== width * height) {
    return { dxPx: 0, dyPx: 0, confidence: 0, activeEchoCount: 0 };
  }

  const opt1 = estimateTwoFrameMultiScaleFlow(
    prevGrid,
    currGrid,
    width,
    height,
    cx,
    cy,
    maxHalfOverride
  );
  if (opt1.activeEchoCount < 6 || !olderGrid || olderGrid.length !== width * height) {
    return opt1;
  }

  // Estimate older->prev around the back-projected center so 3-frame tracking follows the cell
  const prevCx = clamp(cx - opt1.dxPx, 0, width - 1);
  const prevCy = clamp(cy - opt1.dyPx, 0, height - 1);
  const opt2 = estimateTwoFrameMultiScaleFlow(
    olderGrid,
    prevGrid,
    width,
    height,
    prevCx,
    prevCy,
    maxHalfOverride
  );

  if (opt2.confidence > 0.3 && opt2.activeEchoCount >= 6) {
    const w1 = 0.68;
    const w2 = 0.32 * clamp(opt2.confidence / Math.max(0.3, opt1.confidence), 0.4, 1.0);
    const wSum = w1 + w2;
    return {
      dxPx: Number(((w1 * opt1.dxPx + w2 * opt2.dxPx) / wSum).toFixed(2)),
      dyPx: Number(((w1 * opt1.dyPx + w2 * opt2.dyPx) / wSum).toFixed(2)),
      confidence: Number(clamp(0.72 * opt1.confidence + 0.28 * opt2.confidence, 0, 0.96).toFixed(3)),
      activeEchoCount: opt1.activeEchoCount
    };
  }
  return opt1;
}

export function estimateMultiScaleOpticalFlowField(params: {
  prevGrid: Float32Array | null | undefined;
  currGrid: Float32Array;
  olderGrid?: Float32Array | null;
  width: number;
  height: number;
  metersPerPixel: number;
  frameIntervalMin: number;
  latticeCols?: number;
  latticeRows?: number;
}): MultiScaleOpticalFlowField {
  const {
    prevGrid,
    currGrid,
    olderGrid = null,
    width,
    height,
    metersPerPixel,
    frameIntervalMin,
    latticeCols = 8,
    latticeRows = 8
  } = params;

  const safeInterval = Math.max(1, finiteOr(frameIntervalMin, 10));
  const safeMpp = Math.max(1, finiteOr(metersPerPixel, 466));
  const total = width * height;

  if (
    !prevGrid ||
    width <= 2 ||
    height <= 2 ||
    currGrid.length !== total ||
    prevGrid.length !== total ||
    !hasWetEchoInGrid(currGrid, 12) ||
    !hasWetEchoInGrid(prevGrid, 12)
  ) {
    return {
      width,
      height,
      metersPerPixel: safeMpp,
      frameIntervalMin: safeInterval,
      gridCols: 0,
      gridRows: 0,
      nodes: [],
      consensusVxPxPerMin: 0,
      consensusVyPxPerMin: 0,
      consensusSpeedKmH: 0,
      consensusFromDeg: 0,
      consensusConfidence: 0,
      activeTileCount: 0
    };
  }

  const cols = clamp(Math.round(latticeCols), 1, Math.max(1, Math.floor(width / 8)));
  const rows = clamp(Math.round(latticeRows), 1, Math.max(1, Math.floor(height / 8)));
  const tileW = width / cols;
  const tileH = height / rows;
  const scanStride = tileW > 128 ? 2 : 1;

  const nodes: OpticalFlowNode[] = [];
  let activeTileCount = 0;

  for (let r = 0; r < rows; r++) {
    const ty0 = Math.floor(r * tileH);
    const ty1 = Math.min(height - 1, Math.floor((r + 1) * tileH) - 1);

    for (let c = 0; c < cols; c++) {
      const tx0 = Math.floor(c * tileW);
      const tx1 = Math.min(width - 1, Math.floor((c + 1) * tileW) - 1);

      // Fast dry-tile pre-filter (< 6 pixels >= 12 dBZ) + echo centroid accumulation
      let tileEchoCount = 0;
      let wSum = 0;
      let wxSum = 0;
      let wySum = 0;
      for (let y = ty0; y <= ty1; y += scanStride) {
        const rowOff = y * width;
        for (let x = tx0; x <= tx1; x += scanStride) {
          const cv = currGrid[rowOff + x];
          if (Number.isFinite(cv) && cv >= 12) {
            tileEchoCount++;
            const w = Math.max(1, cv - 10);
            wSum += w;
            wxSum += w * x;
            wySum += w * y;
          }
        }
      }
      if (tileEchoCount < 6 || wSum <= 0) continue;
      activeTileCount++;

      const echoCx = clamp(Math.round(wxSum / wSum), tx0, tx1);
      const echoCy = clamp(Math.round(wySum / wSum), ty0, ty1);

      const est = estimateLocalMultiScaleOpticalFlow({
        prevGrid,
        currGrid,
        olderGrid,
        width,
        height,
        cx: echoCx,
        cy: echoCy
      });
      if (est.activeEchoCount < 6 || est.confidence < 0.2) continue;

      const vxPxPerMin = est.dxPx / safeInterval;
      const vyPxPerMin = est.dyPx / safeInterval;
      const speedKmH = (Math.hypot(vxPxPerMin, vyPxPerMin) * safeMpp * 60) / 1000;
      const fromDeg =
        speedKmH > 0.5
          ? normDeg((Math.atan2(-vxPxPerMin, vyPxPerMin) * 180) / Math.PI)
          : 0;

      nodes.push({
        cx: echoCx,
        cy: echoCy,
        dxPx: est.dxPx,
        dyPx: est.dyPx,
        vxPxPerMin,
        vyPxPerMin,
        speedKmH: Number(speedKmH.toFixed(1)),
        fromDeg: Math.round(fromDeg),
        confidence: est.confidence,
        activeEchoCount: est.activeEchoCount
      });
    }
  }

  if (nodes.length === 0) {
    return {
      width,
      height,
      metersPerPixel: safeMpp,
      frameIntervalMin: safeInterval,
      gridCols: cols,
      gridRows: rows,
      nodes: [],
      consensusVxPxPerMin: 0,
      consensusVyPxPerMin: 0,
      consensusSpeedKmH: 0,
      consensusFromDeg: 0,
      consensusConfidence: 0,
      activeTileCount
    };
  }

  let wSum = 0;
  let vxSum = 0;
  let vySum = 0;
  let confSum = 0;
  for (const n of nodes) {
    const w = n.confidence * n.confidence * (1 + Math.min(3, n.activeEchoCount / 80));
    wSum += w;
    vxSum += w * n.vxPxPerMin;
    vySum += w * n.vyPxPerMin;
    confSum += w * n.confidence;
  }

  const consensusVxPxPerMin = wSum > 0 ? vxSum / wSum : 0;
  const consensusVyPxPerMin = wSum > 0 ? vySum / wSum : 0;
  const consensusSpeedKmH =
    (Math.hypot(consensusVxPxPerMin, consensusVyPxPerMin) * safeMpp * 60) / 1000;
  const consensusFromDeg =
    consensusSpeedKmH > 0.5
      ? normDeg((Math.atan2(-consensusVxPxPerMin, consensusVyPxPerMin) * 180) / Math.PI)
      : 0;
  const consensusConfidence = wSum > 0 ? confSum / wSum : 0;

  return {
    width,
    height,
    metersPerPixel: safeMpp,
    frameIntervalMin: safeInterval,
    gridCols: cols,
    gridRows: rows,
    nodes,
    consensusVxPxPerMin,
    consensusVyPxPerMin,
    consensusSpeedKmH: Number(consensusSpeedKmH.toFixed(1)),
    consensusFromDeg: Math.round(consensusFromDeg),
    consensusConfidence: Number(clamp(consensusConfidence, 0, 0.96).toFixed(3)),
    activeTileCount
  };
}

export function sampleOpticalFlowAtPoint(params: {
  field: MultiScaleOpticalFlowField | null | undefined;
  px: number;
  py: number;
  fallbackSteerSpeedKmh?: number;
  fallbackSteerFromDeg?: number;
  currGrid?: Float32Array | null;
  prevGrid?: Float32Array | null;
  olderGrid?: Float32Array | null;
}): PointOpticalFlowSample {
  const {
    field,
    px,
    py,
    fallbackSteerSpeedKmh = 0,
    fallbackSteerFromDeg = 0,
    currGrid = null,
    prevGrid = null,
    olderGrid = null
  } = params;

  const safeSteerSpd = Math.max(0, finiteOr(fallbackSteerSpeedKmh, 0));
  const safeSteerFrom = normDeg(finiteOr(fallbackSteerFromDeg, 0));
  const steerRad = (safeSteerFrom * Math.PI) / 180;
  const safeMpp = field && field.metersPerPixel > 0 ? field.metersPerPixel : 466;
  const steerVxPxPerMin = ((-safeSteerSpd * 1000) / 60 * Math.sin(steerRad)) / safeMpp;
  const steerVyPxPerMin = ((safeSteerSpd * 1000) / 60 * Math.cos(steerRad)) / safeMpp;

  if (!field || field.width <= 0 || field.height <= 0) {
    return {
      vxPxPerMin: steerVxPxPerMin,
      vyPxPerMin: steerVyPxPerMin,
      speedKmH: Number(safeSteerSpd.toFixed(1)),
      fromDeg: Math.round(safeSteerFrom),
      toDeg: Math.round(normDeg(safeSteerFrom + 180)),
      confidence: 0
    };
  }

  let optVx = field.consensusVxPxPerMin;
  let optVy = field.consensusVyPxPerMin;
  let optConf = field.consensusConfidence;

  // Prefer on-demand local multi-scale estimation if grids are supplied and echoes exist locally
  if (
    currGrid &&
    prevGrid &&
    currGrid.length === field.width * field.height &&
    prevGrid.length === field.width * field.height
  ) {
    const localEst = estimateLocalMultiScaleOpticalFlow({
      prevGrid,
      currGrid,
      olderGrid,
      width: field.width,
      height: field.height,
      cx: px,
      cy: py
    });
    if (localEst.activeEchoCount >= 6 && localEst.confidence >= 0.28) {
      optVx = localEst.dxPx / field.frameIntervalMin;
      optVy = localEst.dyPx / field.frameIntervalMin;
      optConf = localEst.confidence;
    }
  } else if (field.nodes.length > 0) {
    // Inverse-distance weighting over nearby active optical flow nodes
    const radiusPx = Math.max(48, Math.min(field.width, field.height) * 0.25);
    let wSum = 0;
    let vxSum = 0;
    let vySum = 0;
    let cSum = 0;
    for (const node of field.nodes) {
      const dist = Math.hypot(node.cx - px, node.cy - py);
      if (dist > radiusPx * 2.2) continue;
      const w = (node.confidence * node.confidence) / (1 + (dist / radiusPx) ** 2);
      wSum += w;
      vxSum += w * node.vxPxPerMin;
      vySum += w * node.vyPxPerMin;
      cSum += w * node.confidence;
    }
    if (wSum > 0) {
      optVx = vxSum / wSum;
      optVy = vySum / wSum;
      optConf = cSum / wSum;
    }
  }

  if (optConf < 0.2) {
    return {
      vxPxPerMin: steerVxPxPerMin,
      vyPxPerMin: steerVyPxPerMin,
      speedKmH: Number(safeSteerSpd.toFixed(1)),
      fromDeg: Math.round(safeSteerFrom),
      toDeg: Math.round(normDeg(safeSteerFrom + 180)),
      confidence: Number(optConf.toFixed(3))
    };
  }

  const speedKmH = (Math.hypot(optVx, optVy) * safeMpp * 60) / 1000;
  const fromDeg =
    speedKmH > 0.5
      ? normDeg((Math.atan2(-optVx, optVy) * 180) / Math.PI)
      : safeSteerFrom;

  return {
    vxPxPerMin: optVx,
    vyPxPerMin: optVy,
    speedKmH: Number(speedKmH.toFixed(1)),
    fromDeg: Math.round(fromDeg),
    toDeg: Math.round(normDeg(fromDeg + 180)),
    confidence: Number(clamp(optConf, 0, 0.96).toFixed(3))
  };
}

// ============================================================================
// 2. MULTI-SCALE LAGRANGIAN OBJECT TRACKING
// ============================================================================

export interface LagrangianTrackInput {
  currGrid: Float32Array;
  prevGrid: Float32Array | null;
  olderGrid?: Float32Array | null;
  width: number;
  height: number;
  metersPerPixel: number;
  intervalMin: number;
  centroidPx: number;
  centroidPy: number;
  minorAxisPx: number;
  peakDbz: number;
  meanDbz: number;
  p85Dbz: number;
  flowField?: MultiScaleOpticalFlowField | null;
  steerSpeedKmh?: number;
  steerFromDeg?: number;
}

export interface LagrangianTrackResult {
  growthDbzPerMin: number;
  matchQuality: number;
  localSpeedKmH: number;
  localFromDeg: number;
  motionConfidence: number;
}

function sampleFootprintStats(
  grid: Float32Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx: number
): { peak: number; mean: number; p85: number; validCount: number } {
  const rx = Math.round(cx);
  const ry = Math.round(cy);
  const r = Math.max(1, Math.round(radiusPx));
  if (rx < 0 || rx >= width || ry < 0 || ry >= height) {
    return { peak: 0, mean: 0, p85: 0, validCount: 0 };
  }

  const vals: number[] = [];
  let peak = 0;
  let sum = 0;
  const rSq = r * r + 1;

  for (let dy = -r; dy <= r; dy++) {
    const yy = ry + dy;
    if (yy < 0 || yy >= height) continue;
    const rowOff = yy * width;
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > rSq) continue;
      const xx = rx + dx;
      if (xx < 0 || xx >= width) continue;
      const v = grid[rowOff + xx];
      if (!Number.isFinite(v)) continue;
      if (v >= 10) {
        vals.push(v);
        sum += v;
        if (v > peak) peak = v;
      }
    }
  }

  if (vals.length === 0) {
    return { peak: 0, mean: 0, p85: 0, validCount: 0 };
  }
  vals.sort((a, b) => a - b);
  const p85Idx = Math.min(vals.length - 1, Math.floor(vals.length * 0.85));
  return {
    peak,
    mean: sum / vals.length,
    p85: vals[p85Idx],
    validCount: vals.length
  };
}

function findBestBacktrackedStructure(params: {
  currGrid: Float32Array;
  refGrid: Float32Array;
  width: number;
  height: number;
  currCx: number;
  currCy: number;
  predRefX: number;
  predRefY: number;
  searchRadiusPx: number;
  sampleRadiusPx: number;
  currPeak: number;
  currMean: number;
}): {
  bestX: number;
  bestY: number;
  peak: number;
  mean: number;
  p85: number;
  matchQuality: number;
} {
  const {
    currGrid,
    refGrid,
    width,
    height,
    currCx,
    currCy,
    predRefX,
    predRefY,
    searchRadiusPx,
    sampleRadiusPx,
    currPeak,
    currMean
  } = params;

  const predRoundX = Math.round(predRefX);
  const predRoundY = Math.round(predRefY);
  if (
    predRoundX < -searchRadiusPx ||
    predRoundX >= width + searchRadiusPx ||
    predRoundY < -searchRadiusPx ||
    predRoundY >= height + searchRadiusPx
  ) {
    return { bestX: predRefX, bestY: predRefY, peak: 0, mean: 0, p85: 0, matchQuality: 0 };
  }

  const step = searchRadiusPx > 10 ? 2 : 1;
  const r = Math.max(2, Math.round(sampleRadiusPx));
  const rCurr = Math.round(currCx);
  const cCurr = Math.round(currCy);

  let bestScore = -1;
  let bestX = predRoundX;
  let bestY = predRoundY;
  let bestStats = { peak: 0, mean: 0, p85: 0, validCount: 0 };

  for (let sy = -searchRadiusPx; sy <= searchRadiusPx; sy += step) {
    const cy = predRoundY + sy;
    if (cy < 0 || cy >= height) continue;
    for (let sx = -searchRadiusPx; sx <= searchRadiusPx; sx += step) {
      const cx = predRoundX + sx;
      if (cx < 0 || cx >= width) continue;
      if (sx * sx + sy * sy > searchRadiusPx * searchRadiusPx + 2) continue;

      const stats = sampleFootprintStats(refGrid, width, height, cx, cy, r);
      if (stats.peak < 10 || stats.validCount < 2) continue;

      // Footprint SAD between curr around (currCx, currCy) and ref around (cx, cy)
      let sad = 0;
      let sadCnt = 0;
      for (let dy = -r; dy <= r; dy += 2) {
        const y1 = cCurr + dy;
        const y2 = cy + dy;
        if (y1 < 0 || y1 >= height || y2 < 0 || y2 >= height) continue;
        for (let dx = -r; dx <= r; dx += 2) {
          const x1 = rCurr + dx;
          const x2 = cx + dx;
          if (x1 < 0 || x1 >= width || x2 < 0 || x2 >= width) continue;
          const v1 = currGrid[y1 * width + x1];
          const v2 = refGrid[y2 * width + x2];
          if (!Number.isFinite(v1) || !Number.isFinite(v2)) continue;
          sad += Math.abs(v1 - v2);
          sadCnt++;
        }
      }
      const meanSad = sadCnt > 0 ? sad / sadCnt : 25;
      const distNorm = Math.hypot(sx, sy) / Math.max(1, searchRadiusPx);
      const intensityMismatch =
        (Math.abs(currPeak - stats.peak) * 0.5 + Math.abs(currMean - stats.mean) * 0.5) / 28;

      const score =
        1.0 -
        0.32 * distNorm -
        0.38 * clamp(meanSad / 20, 0, 1) -
        0.30 * clamp(intensityMismatch, 0, 1);

      if (score > bestScore) {
        bestScore = score;
        bestX = cx;
        bestY = cy;
        bestStats = stats;
      }
    }
  }

  return {
    bestX,
    bestY,
    peak: bestStats.peak,
    mean: bestStats.mean,
    p85: bestStats.p85,
    matchQuality: clamp(bestScore, 0, 1)
  };
}

export function trackObjectLagrangianTendency(
  input: LagrangianTrackInput
): LagrangianTrackResult {
  const {
    currGrid,
    prevGrid,
    olderGrid = null,
    width,
    height,
    metersPerPixel,
    intervalMin,
    centroidPx,
    centroidPy,
    minorAxisPx,
    peakDbz,
    meanDbz,
    p85Dbz,
    flowField = null,
    steerSpeedKmh = 0,
    steerFromDeg = 0
  } = input;

  const safeSteerSpd = Math.max(0, finiteOr(steerSpeedKmh, 0));
  const safeSteerFrom = normDeg(finiteOr(steerFromDeg, 0));
  const safeInterval = Math.max(1, finiteOr(intervalMin, 10));
  const safeMpp = Math.max(1, finiteOr(metersPerPixel, 466));
  const total = width * height;

  if (
    !prevGrid ||
    prevGrid.length !== total ||
    currGrid.length !== total ||
    width <= 2 ||
    height <= 2 ||
    !Number.isFinite(centroidPx) ||
    !Number.isFinite(centroidPy)
  ) {
    return {
      growthDbzPerMin: 0,
      matchQuality: 0,
      localSpeedKmH: Number(safeSteerSpd.toFixed(1)),
      localFromDeg: Math.round(safeSteerFrom),
      motionConfidence: 0
    };
  }

  // Local multi-scale optical flow right at the object's centroid
  const localEst = estimateLocalMultiScaleOpticalFlow({
    prevGrid,
    currGrid,
    olderGrid,
    width,
    height,
    cx: centroidPx,
    cy: centroidPy
  });

  let optVxPxPerMin = localEst.dxPx / safeInterval;
  let optVyPxPerMin = localEst.dyPx / safeInterval;
  let optConf = localEst.confidence;

  if (optConf < 0.2 && flowField && flowField.nodes.length > 0) {
    const fieldSample = sampleOpticalFlowAtPoint({
      field: flowField,
      px: centroidPx,
      py: centroidPy,
      fallbackSteerSpeedKmh: safeSteerSpd,
      fallbackSteerFromDeg: safeSteerFrom
    });
    if (fieldSample.confidence > optConf) {
      optVxPxPerMin = fieldSample.vxPxPerMin;
      optVyPxPerMin = fieldSample.vyPxPerMin;
      optConf = fieldSample.confidence;
    }
  }

  const steerRad = (safeSteerFrom * Math.PI) / 180;
  const steerVxPxPerMin = ((-safeSteerSpd * 1000) / 60 * Math.sin(steerRad)) / safeMpp;
  const steerVyPxPerMin = ((safeSteerSpd * 1000) / 60 * Math.cos(steerRad)) / safeMpp;

  const wLoc =
    optConf >= 0.2
      ? safeSteerSpd <= 0.5
        ? 1.0
        : clamp(optConf, 0.35, 0.88)
      : 0.0;
  const vxPxPerMin = wLoc * optVxPxPerMin + (1 - wLoc) * steerVxPxPerMin;
  const vyPxPerMin = wLoc * optVyPxPerMin + (1 - wLoc) * steerVyPxPerMin;

  const localSpeedKmH = (Math.hypot(vxPxPerMin, vyPxPerMin) * safeMpp * 60) / 1000;
  const localFromDeg =
    localSpeedKmH > 0.5
      ? normDeg((Math.atan2(-vxPxPerMin, vyPxPerMin) * 180) / Math.PI)
      : safeSteerFrom;

  const searchR = clamp(
    Math.round(3 + (1 - wLoc) * 8 + clamp(finiteOr(minorAxisPx, 6), 2, 40) * 0.25),
    4,
    14
  );
  const sampleR = clamp(Math.round(Math.min(finiteOr(minorAxisPx, 6) * 0.45, 6)), 2, 6);
  const currCore = sampleFootprintStats(currGrid, width, height, centroidPx, centroidPy, sampleR);
  const effCurrPeak = currCore.validCount > 0 ? currCore.peak : peakDbz;
  const effCurrP85 = currCore.validCount > 0 ? currCore.p85 : p85Dbz;
  const effCurrMean = currCore.validCount > 0 ? currCore.mean : meanDbz;

  const prevMatch = findBestBacktrackedStructure({
    currGrid,
    refGrid: prevGrid,
    width,
    height,
    currCx: centroidPx,
    currCy: centroidPy,
    predRefX: centroidPx - vxPxPerMin * safeInterval,
    predRefY: centroidPy - vyPxPerMin * safeInterval,
    searchRadiusPx: searchR,
    sampleRadiusPx: sampleR,
    currPeak: effCurrPeak,
    currMean: effCurrMean
  });

  if (prevMatch.peak < 10 || prevMatch.matchQuality <= 0.12) {
    return {
      growthDbzPerMin: 0,
      matchQuality: Number(prevMatch.matchQuality.toFixed(3)),
      localSpeedKmH: Number(localSpeedKmH.toFixed(1)),
      localFromDeg: Math.round(localFromDeg),
      motionConfidence: Number(optConf.toFixed(3))
    };
  }

  const g1 =
    (0.5 * (effCurrPeak - prevMatch.peak) +
      0.3 * (effCurrP85 - prevMatch.p85) +
      0.2 * (effCurrMean - prevMatch.mean)) /
    safeInterval;

  let blendedG = g1;
  if (olderGrid && olderGrid.length === total) {
    const olderMatch = findBestBacktrackedStructure({
      currGrid: prevGrid,
      refGrid: olderGrid,
      width,
      height,
      currCx: prevMatch.bestX,
      currCy: prevMatch.bestY,
      predRefX: prevMatch.bestX - vxPxPerMin * safeInterval,
      predRefY: prevMatch.bestY - vyPxPerMin * safeInterval,
      searchRadiusPx: searchR,
      sampleRadiusPx: sampleR,
      currPeak: prevMatch.peak,
      currMean: prevMatch.mean
    });
    if (olderMatch.peak >= 10 && olderMatch.matchQuality >= 0.4) {
      const g2 =
        (0.5 * (prevMatch.peak - olderMatch.peak) +
          0.3 * (prevMatch.p85 - olderMatch.p85) +
          0.2 * (prevMatch.mean - olderMatch.mean)) /
        safeInterval;
      blendedG = 0.7 * g1 + 0.3 * g2;
    }
  }

  // Smoothly shrink growth toward 0 when matchQuality < 0.45 so edge fragments never saturate
  const qualityShrink =
    prevMatch.matchQuality < 0.45
      ? clamp((prevMatch.matchQuality - 0.12) / 0.33, 0, 1)
      : 1.0;

  const finalGrowth = clamp(blendedG * qualityShrink, -0.28, 0.28);

  return {
    growthDbzPerMin: Number(finalGrowth.toFixed(4)),
    matchQuality: Number(prevMatch.matchQuality.toFixed(3)),
    localSpeedKmH: Number(localSpeedKmH.toFixed(1)),
    localFromDeg: Math.round(localFromDeg),
    motionConfidence: Number(optConf.toFixed(3))
  };
}

// ============================================================================
// 3. O(W×H) SCALE-SEPARATED MESOSCALE ENVELOPE & EULERIAN EVOLUTION
// ============================================================================

export interface MesoscaleEnvelopeGrid {
  mesoGrid: Float32Array;
  width: number;
  height: number;
  radiusPx: number;
}

/**
 * O(W×H) two-pass separable 1D sliding box filter that computes the broad mesoscale
 * reflectivity envelope `Z_meso` while cleanly ignoring non-finite pixels.
 */
export function computeMesoscaleEnvelopeGrid(
  grid: Float32Array,
  width: number,
  height: number,
  radiusPx: number
): MesoscaleEnvelopeGrid {
  const total = width * height;
  if (width <= 0 || height <= 0 || grid.length !== total) {
    return { mesoGrid: new Float32Array(0), width, height, radiusPx: 0 };
  }

  const maxSafeR = Math.max(1, Math.floor(Math.min(width, height) / 4));
  const r = clamp(Math.round(finiteOr(radiusPx, 12)), 1, maxSafeR);

  if (!hasWetEchoInGrid(grid, 6)) {
    return { mesoGrid: new Float32Array(0), width, height, radiusPx: r };
  }

  const horiz = new Float32Array(total);
  const out = new Float32Array(total);

  // Pass 1: Horizontal O(W*H) sliding window
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let sum = 0;
    let cnt = 0;
    const initEnd = Math.min(width - 1, r);
    for (let x = 0; x <= initEnd; x++) {
      const v = grid[rowOff + x];
      if (Number.isFinite(v)) {
        sum += v;
        cnt++;
      }
    }
    horiz[rowOff] = cnt > 0 ? sum / cnt : 0;

    for (let x = 1; x < width; x++) {
      const addX = x + r;
      if (addX < width) {
        const va = grid[rowOff + addX];
        if (Number.isFinite(va)) {
          sum += va;
          cnt++;
        }
      }
      const remX = x - r - 1;
      if (remX >= 0) {
        const vr = grid[rowOff + remX];
        if (Number.isFinite(vr)) {
          sum -= vr;
          cnt--;
        }
      }
      horiz[rowOff + x] = cnt > 0 ? sum / cnt : 0;
    }
  }

  // Pass 2: Vertical O(W*H) sliding window
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let cnt = 0;
    const initEnd = Math.min(height - 1, r);
    for (let y = 0; y <= initEnd; y++) {
      const v = horiz[y * width + x];
      if (Number.isFinite(v)) {
        sum += v;
        cnt++;
      }
    }
    out[x] = cnt > 0 ? sum / cnt : 0;

    for (let y = 1; y < height; y++) {
      const addY = y + r;
      if (addY < height) {
        const va = horiz[addY * width + x];
        if (Number.isFinite(va)) {
          sum += va;
          cnt++;
        }
      }
      const remY = y - r - 1;
      if (remY >= 0) {
        const vr = horiz[remY * width + x];
        if (Number.isFinite(vr)) {
          sum -= vr;
          cnt--;
        }
      }
      out[y * width + x] = cnt > 0 ? sum / cnt : 0;
    }
  }

  return { mesoGrid: out, width, height, radiusPx: r };
}

function sampleLocalDiffusedDbz(
  grid: Float32Array,
  width: number,
  height: number,
  fx: number,
  fy: number,
  radiusPx: number
): number {
  if (fx < 0 || fx >= width || fy < 0 || fy >= height) return 0;
  const cx = Math.round(fx);
  const cy = Math.round(fy);
  const r = clamp(Math.round(radiusPx), 1, 3);
  let sum = 0;
  let wSum = 0;
  for (let dy = -r; dy <= r; dy++) {
    const yy = clamp(cy + dy, 0, height - 1);
    const rowOff = yy * width;
    for (let dx = -r; dx <= r; dx++) {
      const xx = clamp(cx + dx, 0, width - 1);
      const v = grid[rowOff + xx];
      if (!Number.isFinite(v)) continue;
      const w = 1 / (1 + 0.65 * (dx * dx + dy * dy));
      sum += w * v;
      wSum += w;
    }
  }
  return wSum > 0 ? sum / wSum : 0;
}

export interface EulerianTrajectoryStep {
  offsetMinutes: number;
  rawDbz: number;
  mesoDbz: number;
  coreDbz: number;
  evolvedDbz: number;
}

export interface EulerianEvolutionInput {
  currGrid: Float32Array;
  mesoEnvelope: MesoscaleEnvelopeGrid;
  width: number;
  height: number;
  targetPx: number;
  targetPy: number;
  vxPxPerMin: number;
  vyPxPerMin: number;
  lagrangianGrowthDbzPerMin?: number;
  capeJkg?: number;
  bulkShear06Kt?: number;
  rh700_500?: number;
  omega700Ms?: number | null;
  dewPointSpreadC?: number;
  /** Physical atmospheric rate (dBZ/min) evaluated at target/upstream or as function of offsetMin */
  physicalTendencyDbzPerMin?: number | ((offsetMin: number, currentDbz: number) => number);
  maxMinutes?: number;
  stepMinutes?: number;
}

/**
 * Evaluates 0..180 min (37 steps) strictly along the target upstream trajectory using
 * scale-separated Eulerian decorrelation (`Z_meso` + `Z_core`), spatial diffusion,
 * and integrated atmospheric forcing — ZERO full-grid 37× sweeps!
 */
export function evolveEulerianRadarFieldProfile(
  input: EulerianEvolutionInput
): EulerianTrajectoryStep[] {
  const {
    currGrid,
    mesoEnvelope,
    width,
    height,
    targetPx,
    targetPy,
    vxPxPerMin,
    vyPxPerMin,
    lagrangianGrowthDbzPerMin = 0,
    capeJkg = 100,
    bulkShear06Kt = 15,
    rh700_500 = 70,
    omega700Ms = 0,
    dewPointSpreadC = 4,
    physicalTendencyDbzPerMin = 0,
    maxMinutes = 180,
    stepMinutes = 5
  } = input;

  const total = width * height;
  if (width <= 0 || height <= 0 || currGrid.length !== total) return [];

  if (!hasWetEchoInGrid(currGrid, 6)) {
    const emptySteps: EulerianTrajectoryStep[] = [];
    for (let min = 0; min <= maxMinutes; min += stepMinutes) {
      emptySteps.push({
        offsetMinutes: min,
        rawDbz: 0,
        mesoDbz: 0,
        coreDbz: 0,
        evolvedDbz: 0
      });
    }
    return emptySteps;
  }

  const safeCape = Math.max(0, finiteOr(capeJkg, 100));
  const safeShear = Math.max(0, finiteOr(bulkShear06Kt, 15));
  const safeRhMid = clamp(finiteOr(rh700_500, 70), 5, 100);
  const safeOmega = finiteOr(omega700Ms, 0);
  const safeSpread = Math.max(0, finiteOr(dewPointSpreadC, 4));
  const safeGrowth = clamp(finiteOr(lagrangianGrowthDbzPerMin, 0), -0.28, 0.28);

  const tauMeso = clamp(
    145 + (safeRhMid - 55) * 1.15 + Math.max(0, safeOmega) * 45 - Math.max(0, safeSpread - 6) * 6,
    100,
    225
  );
  const tauCore = clamp(
    32 +
      (safeCape / 1400) * 28 +
      (safeShear >= 22 ? clamp((safeShear - 20) * 0.65, 4, 22) : 0) -
      Math.max(0, 60 - safeRhMid) * 0.45,
    22,
    85
  );
  const tauLag = clamp(25 + (safeCape / 1200) * 12, 22, 42);

  const hasMeso = mesoEnvelope.mesoGrid.length === total;
  const steps: EulerianTrajectoryStep[] = [];
  let physAccumDbz = 0;

  for (let min = 0; min <= maxMinutes; min += stepMinutes) {
    const srcX = targetPx - vxPxPerMin * min;
    const srcY = targetPy - vyPxPerMin * min;
    const diffRadius = min < 35 ? 1 : min < 105 ? 2 : 3;

    const rawDbz = sampleLocalDiffusedDbz(currGrid, width, height, srcX, srcY, diffRadius);
    const mesoRaw = hasMeso
      ? sampleLocalDiffusedDbz(mesoEnvelope.mesoGrid, width, height, srcX, srcY, 1)
      : rawDbz * 0.6;
    const mesoDbz = Math.min(rawDbz, Math.max(0, mesoRaw));
    const coreDbz = Math.max(0, rawDbz - mesoDbz);

    const mesoDecorr = Math.exp(-min / tauMeso);
    const coreDecorr = Math.exp(-min / tauCore);
    const lagHorizonMin = tauLag * (1 - Math.exp(-min / tauLag));

    const baseEvolved = mesoDbz * mesoDecorr + coreDbz * coreDecorr;
    if (min > 0 && rawDbz >= 8) {
      const rate =
        typeof physicalTendencyDbzPerMin === "function"
          ? physicalTendencyDbzPerMin(min, baseEvolved + physAccumDbz)
          : physicalTendencyDbzPerMin;
      physAccumDbz = clamp(physAccumDbz + finiteOr(rate, 0) * stepMinutes, -18, 16);
    } else if (rawDbz < 8) {
      physAccumDbz *= 0.8;
    }

    const lagDelta = rawDbz >= 10 ? safeGrowth * lagHorizonMin : 0;
    const evolvedDbz =
      rawDbz >= 6
        ? clamp(baseEvolved + lagDelta + physAccumDbz, 0, 72)
        : 0;

    steps.push({
      offsetMinutes: min,
      rawDbz: Number(rawDbz.toFixed(1)),
      mesoDbz: Number(mesoDbz.toFixed(1)),
      coreDbz: Number(coreDbz.toFixed(1)),
      evolvedDbz: Number(evolvedDbz.toFixed(1))
    });
  }

  return steps;
}

function scanPolarConvectiveCellsPure(params: {
  grid: Float32Array;
  width: number;
  height: number;
  targetPx: number;
  targetPy: number;
  metersPerPixel: number;
  vxPxPerMin: number;
  vyPxPerMin: number;
  minDbzThreshold?: number;
}): RadarConvectiveCellSample[] {
  const {
    grid,
    width,
    height,
    targetPx,
    targetPy,
    metersPerPixel,
    vxPxPerMin,
    vyPxPerMin,
    minDbzThreshold = 28
  } = params;

  if (metersPerPixel <= 0 || width <= 0 || height <= 0 || grid.length !== width * height) {
    return [];
  }

  const maxRadiusPx = Math.min(260, Math.ceil(100_000 / metersPerPixel));
  const maxRadiusSqPx = maxRadiusPx * maxRadiusPx;

  type PolarPeak = {
    dbz: number;
    dxPx: number;
    dyPx: number;
    distKm: number;
    bearingDeg: number;
  };
  const peaks: Array<PolarPeak | null> = new Array(24).fill(null);

  const yMin = Math.max(0, Math.floor(targetPy - maxRadiusPx));
  const yMax = Math.min(height - 1, Math.ceil(targetPy + maxRadiusPx));
  const xMin = Math.max(0, Math.floor(targetPx - maxRadiusPx));
  const xMax = Math.min(width - 1, Math.ceil(targetPx + maxRadiusPx));

  for (let y = yMin; y <= yMax; y++) {
    const dy = y - targetPy;
    const dySq = dy * dy;
    const rowOffset = y * width;
    for (let x = xMin; x <= xMax; x++) {
      const dbz = grid[rowOffset + x];
      if (!Number.isFinite(dbz) || dbz < minDbzThreshold) continue;

      const dx = x - targetPx;
      const distSqPx = dx * dx + dySq;
      if (distSqPx > maxRadiusSqPx) continue;
      const distKm = (Math.sqrt(distSqPx) * metersPerPixel) / 1000;
      if (distKm > 100) continue;

      const ringIdx = distKm <= 15 ? 0 : distKm <= 40 ? 1 : 2;
      const bearingDeg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
      const octant = Math.floor(((bearingDeg + 22.5) % 360) / 45) % 8;
      const binIdx = ringIdx * 8 + octant;

      const prev = peaks[binIdx];
      if (!prev || dbz > prev.dbz) {
        peaks[binIdx] = { dbz, dxPx: dx, dyPx: dy, distKm, bearingDeg };
      }
    }
  }

  const out: RadarConvectiveCellSample[] = [];
  for (const pk of peaks) {
    if (!pk) continue;
    const distPx = Math.hypot(pk.dxPx, pk.dyPx);
    let approaching = distPx < 4;
    let etaMinutes: number | null = distPx < 4 ? 0 : null;

    if (distPx >= 4) {
      const closingPxPerMin = (vxPxPerMin * -pk.dxPx + vyPxPerMin * -pk.dyPx) / distPx;
      if (closingPxPerMin > 0.08) {
        approaching = true;
        const rawEta = Math.round(distPx / closingPxPerMin);
        if (rawEta >= 1 && rawEta <= 180) {
          etaMinutes = rawEta;
        }
      }
    }

    out.push({
      bearingDeg: Number(pk.bearingDeg.toFixed(0)),
      distanceKm: Number(pk.distKm.toFixed(1)),
      peakDbz: Number(pk.dbz.toFixed(1)),
      approaching,
      etaMinutes
    });
  }

  out.sort((a, b) => a.distanceKm - b.distanceKm || b.peakDbz - a.peakDbz);
  return out.slice(0, 8);
}

export interface PhysicalMultiScaleNowcastParams {
  prevGrid: Float32Array | null;
  currGrid: Float32Array;
  olderGrid?: Float32Array | null;
  width: number;
  height: number;
  targetPx: number;
  targetPy: number;
  metersPerPixel: number;
  frameIntervalMin: number;
  baseTimeMs: number;
  steering: NowcastSteeringContext;
  flowField?: MultiScaleOpticalFlowField | null;
  mesoEnvelope?: MesoscaleEnvelopeGrid | null;
  capeJkg?: number;
  bulkShear06Kt?: number;
  rh700_500?: number;
  omega700Ms?: number | null;
  physicalTendencyDbzPerMin?: number | ((offsetMin: number, currentDbz: number) => number);
}

/**
 * Pure multi-scale Eulerian-Lagrangian nowcast returning the exact `RadarNowcastResult`
 * contract (preserving G/R calibration, shallow-rain rescue, LCL/virga filter, and polar convective cells).
 */
export function runPhysicalMultiScaleNowcast(
  params: PhysicalMultiScaleNowcastParams
): RadarNowcastResult {
  const {
    prevGrid,
    currGrid,
    olderGrid = null,
    width,
    height,
    targetPx,
    targetPy,
    metersPerPixel,
    frameIntervalMin,
    baseTimeMs,
    steering,
    flowField: providedFlow = null,
    mesoEnvelope: providedMeso = null,
    capeJkg = 120,
    bulkShear06Kt = 15,
    rh700_500 = 70,
    omega700Ms = 0,
    physicalTendencyDbzPerMin = 0
  } = params;

  const safeInterval = Math.max(1, finiteOr(frameIntervalMin, 10));
  const safeMpp = Math.max(1, finiteOr(metersPerPixel, 466));
  const safeSteerKt = Math.max(0, finiteOr(steering.steeringWindSpeedKt, 12));
  const safeSteerFromDeg = normDeg(finiteOr(steering.steeringWindFromDeg, 240));
  const steerMs = safeSteerKt * KT_TO_MS;
  const fromRad = (safeSteerFromDeg * Math.PI) / 180;
  const steerVxPxPerMin = ((-steerMs * Math.sin(fromRad)) * 60) / safeMpp;
  const steerVyPxPerMin = ((steerMs * Math.cos(fromRad)) * 60) / safeMpp;

  // Fast dry-grid short-circuit: skip optical flow, mesoscale filter & polar scan on empty frames
  if (!hasWetEchoInGrid(currGrid, 6)) {
    const steerKmh = (Math.hypot(steerVxPxPerMin, steerVyPxPerMin) * safeMpp * 60) / 1000;
    const gaugeRainDry = steering.liveGaugeRainMmHr;
    const hasShallowGauge =
      gaugeRainDry !== null &&
      gaugeRainDry !== undefined &&
      Number.isFinite(gaugeRainDry) &&
      gaugeRainDry >= 0.25;
    const stepsDry: RadarMinuteStep[] = [];
    for (let min = 0; min <= 180; min += 5) {
      const rainRate =
        hasShallowGauge && min <= 45 ? gaugeRainDry! * Math.exp(-min / 35) : 0;
      const conf = Math.max(0.2, 0.55 * Math.exp(-min / 150));
      stepsDry.push({
        offsetMinutes: min,
        validAtIso: new Date(baseTimeMs + min * 60_000).toISOString(),
        estimatedDbz: 0,
        rainRateMmHr: Number((rainRate < 0.06 ? 0 : rainRate).toFixed(2)),
        virgaSuppressed: false,
        confidence: Number(conf.toFixed(2))
      });
    }
    const nowDry = stepsDry[0];
    const dryActive = nowDry.rainRateMmHr >= 0.1;
    const cessDry = dryActive
      ? stepsDry.find((s, idx) => idx > 0 && s.rainRateMmHr < 0.08)?.offsetMinutes ?? null
      : null;
    return {
      generatedAtIso: new Date(baseTimeMs).toISOString(),
      radarAvailable: true,
      currentDbzOverTarget: 0,
      currentRainRateMmHr: nowDry.rainRateMmHr,
      advectionSpeedKmH: Number(steerKmh.toFixed(1)),
      advectionFromDeg: Math.round(safeSteerFromDeg),
      gaugeRadarMultiplier: 1,
      nextRainOnsetMinutes: null,
      rainCessationMinutes: cessDry,
      summaryCode: dryActive
        ? cessDry !== null && cessDry <= 45
          ? "RAIN_ENDING"
          : "RAIN_ACTIVE"
        : "DRY_CLEAR",
      steps5Min: stepsDry,
      convectiveCells: []
    };
  }

  const flowField =
    providedFlow ??
    estimateMultiScaleOpticalFlowField({
      prevGrid,
      currGrid,
      olderGrid,
      width,
      height,
      metersPerPixel: safeMpp,
      frameIntervalMin: safeInterval
    });

  const optSample = sampleOpticalFlowAtPoint({
    field: flowField,
    px: targetPx,
    py: targetPy,
    fallbackSteerSpeedKmh: safeSteerKt * 1.852,
    fallbackSteerFromDeg: safeSteerFromDeg,
    currGrid,
    prevGrid,
    olderGrid
  });

  const wOpt = optSample.confidence >= 0.25 ? clamp(optSample.confidence, 0.25, 0.9) : 0;
  const vxPxPerMin = wOpt * optSample.vxPxPerMin + (1 - wOpt) * steerVxPxPerMin;
  const vyPxPerMin = wOpt * optSample.vyPxPerMin + (1 - wOpt) * steerVyPxPerMin;

  const speedMetersPerMin = Math.hypot(vxPxPerMin, vyPxPerMin) * safeMpp;
  const advectionSpeedKmH = (speedMetersPerMin * 60) / 1000;
  const advectionFromDeg =
    advectionSpeedKmH > 0.5
      ? ((Math.atan2(-vxPxPerMin, vyPxPerMin) * 180) / Math.PI + 360) % 360
      : safeSteerFromDeg;

  const mesoR = Math.max(3, Math.round(14_000 / safeMpp));
  const mesoEnvelope =
    providedMeso ?? computeMesoscaleEnvelopeGrid(currGrid, width, height, mesoR);

  // Local Lagrangian growth rate along motion vector
  let lagrangianGrowth = 0;
  if (prevGrid && prevGrid.length === width * height && wOpt >= 0.3) {
    const currLocal = sampleLocalDiffusedDbz(currGrid, width, height, targetPx, targetPy, 2);
    const prevUpwind = sampleLocalDiffusedDbz(
      prevGrid,
      width,
      height,
      targetPx - vxPxPerMin * safeInterval,
      targetPy - vyPxPerMin * safeInterval,
      2
    );
    if (currLocal >= 14 && prevUpwind >= 10) {
      lagrangianGrowth = clamp(((currLocal - prevUpwind) / safeInterval) * 0.5, -0.22, 0.22);
    }
  }

  const dewPointSpreadC = Math.max(0, steering.surfaceTempC - steering.surfaceDewPointC);
  const orographicFactor = steering.orographicUpslopeActive ? 1.16 : 1.0;

  const evolvedProfile = evolveEulerianRadarFieldProfile({
    currGrid,
    mesoEnvelope,
    width,
    height,
    targetPx,
    targetPy,
    vxPxPerMin,
    vyPxPerMin,
    lagrangianGrowthDbzPerMin: lagrangianGrowth,
    capeJkg,
    bulkShear06Kt,
    rh700_500,
    omega700Ms,
    dewPointSpreadC,
    physicalTendencyDbzPerMin
  });

  const rawDbz0 = evolvedProfile[0]?.rawDbz ?? 0;
  const rawRadarRate0 = dbzToRainRateMmHr(rawDbz0) * orographicFactor;
  let gaugeRadarMultiplier = 1.0;
  const gaugeRain = steering.liveGaugeRainMmHr;
  if (
    gaugeRain !== null &&
    gaugeRain !== undefined &&
    Number.isFinite(gaugeRain) &&
    rawRadarRate0 >= 0.25
  ) {
    const rawRatio = clamp((gaugeRain + 0.15) / (rawRadarRate0 + 0.15), 0.35, 2.6);
    const nGauges = Math.max(1, steering.liveGaugeCount ?? 2);
    const shrinkW = nGauges / (nGauges + 1.5);
    gaugeRadarMultiplier = clamp(1 + shrinkW * (rawRatio - 1), 0.45, 2.25);
  }

  const steps5Min: RadarMinuteStep[] = [];
  let virgaDetected = false;

  for (const pt of evolvedProfile) {
    const min = pt.offsetMinutes;
    const effectiveDbz = pt.evolvedDbz;
    const isVirga =
      dewPointSpreadC >= 9.0 &&
      effectiveDbz >= 13 &&
      effectiveDbz < 25.0 &&
      (gaugeRain === null || gaugeRain === undefined || gaugeRain < 0.08);
    if (isVirga) virgaDetected = true;

    const grDecay = Math.exp(-min / 90);
    const stepGrMult = 1 + grDecay * (gaugeRadarMultiplier - 1);
    let rainRate = isVirga ? 0 : dbzToRainRateMmHr(effectiveDbz) * orographicFactor * stepGrMult;

    if (
      !isVirga &&
      min <= 45 &&
      rainRate < 0.12 &&
      gaugeRain !== null &&
      gaugeRain !== undefined &&
      gaugeRain >= 0.25
    ) {
      rainRate = gaugeRain * Math.exp(-min / 35);
    }

    const stepConfidence = Math.max(0.2, (0.55 + 0.4 * wOpt) * Math.exp(-min / 150));

    steps5Min.push({
      offsetMinutes: min,
      validAtIso: new Date(baseTimeMs + min * 60_000).toISOString(),
      estimatedDbz: Number(effectiveDbz.toFixed(1)),
      rainRateMmHr: Number((rainRate < 0.06 ? 0 : rainRate).toFixed(2)),
      virgaSuppressed: isVirga,
      confidence: Number(stepConfidence.toFixed(2))
    });
  }

  const nowStep = steps5Min[0] ?? {
    offsetMinutes: 0,
    validAtIso: new Date(baseTimeMs).toISOString(),
    estimatedDbz: 0,
    rainRateMmHr: 0,
    virgaSuppressed: false,
    confidence: 0.2
  };
  const isRainingNow = nowStep.rainRateMmHr >= 0.1;

  let nextRainOnsetMinutes: number | null = null;
  let rainCessationMinutes: number | null = null;
  if (!isRainingNow) {
    const firstWet = steps5Min.find((s) => s.rainRateMmHr >= 0.12);
    if (firstWet) nextRainOnsetMinutes = firstWet.offsetMinutes;
  } else {
    const firstDry = steps5Min.find((s, idx) => idx > 0 && s.rainRateMmHr < 0.08);
    if (firstDry) rainCessationMinutes = firstDry.offsetMinutes;
  }

  let summaryCode: RadarNowcastResult["summaryCode"] = "DRY_CLEAR";
  if (isRainingNow) {
    summaryCode =
      rainCessationMinutes !== null && rainCessationMinutes <= 45 ? "RAIN_ENDING" : "RAIN_ACTIVE";
  } else if (nextRainOnsetMinutes !== null) {
    summaryCode = "RAIN_APPROACHING";
  } else if (virgaDetected) {
    summaryCode = "VIRGA_ALOFT";
  }

  const convectiveCells = scanPolarConvectiveCellsPure({
    grid: currGrid,
    width,
    height,
    targetPx,
    targetPy,
    metersPerPixel: safeMpp,
    vxPxPerMin,
    vyPxPerMin,
    minDbzThreshold: steering.surfaceTempC <= 3.5 ? 28 : 34
  });

  return {
    generatedAtIso: new Date(baseTimeMs).toISOString(),
    radarAvailable: true,
    currentDbzOverTarget: nowStep.estimatedDbz,
    currentRainRateMmHr: nowStep.rainRateMmHr,
    advectionSpeedKmH: Number(advectionSpeedKmH.toFixed(1)),
    advectionFromDeg: Math.round(advectionFromDeg),
    gaugeRadarMultiplier: Number(gaugeRadarMultiplier.toFixed(2)),
    nextRainOnsetMinutes,
    rainCessationMinutes,
    summaryCode,
    steps5Min,
    convectiveCells
  };
}

// ============================================================================
// 4. CONTINUOUS SUB-HOURLY COUPLED LAYER INTERPOLATION
// ============================================================================

export interface InterpolatedAtmosphericState {
  layer: CoupledAtmosphericLayerSnapshot;
  soundingLevels: SoundingLevel[];
  solarElevationDeg: number;
}

function interpolateLevelsList(
  l0: ReadonlyArray<CoupledLayerLevelRow>,
  l1: ReadonlyArray<CoupledLayerLevelRow>,
  frac: number
): CoupledLayerLevelRow[] {
  if (l0.length === 0) return [];
  if (l1.length === 0 || frac <= 0) return l0.map((r) => ({ ...r }));
  const map1 = new Map<number, CoupledLayerLevelRow>();
  for (const r of l1) map1.set(r.pressureHpa, r);

  return l0.map((r0) => {
    const r1 = map1.get(r0.pressureHpa);
    if (!r1) return { ...r0 };
    return {
      pressureHpa: r0.pressureHpa,
      altitudeM: Math.round(lerpNum(r0.altitudeM, r1.altitudeM, frac)),
      tempC: Number(lerpNum(r0.tempC, r1.tempC, frac).toFixed(1)),
      dewPointC: Number(lerpNum(r0.dewPointC, r1.dewPointC, frac).toFixed(1)),
      rhPct: Math.round(clamp(lerpNum(r0.rhPct, r1.rhPct, frac), 1, 100)),
      windSpeedKt: Number(Math.max(0, lerpNum(r0.windSpeedKt, r1.windSpeedKt, frac)).toFixed(1)),
      windDirectionDeg: Math.round(lerpAngleDeg(r0.windDirectionDeg, r1.windDirectionDeg, frac)),
      ...(r0.mixingRatioGKg !== undefined && r1.mixingRatioGKg !== undefined
        ? { mixingRatioGKg: Number(lerpNum(r0.mixingRatioGKg, r1.mixingRatioGKg, frac).toFixed(2)) }
        : {}),
      ...(r0.equivPotentialTempK !== undefined && r1.equivPotentialTempK !== undefined
        ? {
            equivPotentialTempK: Number(
              lerpNum(r0.equivPotentialTempK, r1.equivPotentialTempK, frac).toFixed(1)
            )
          }
        : {})
    };
  });
}

function interpolateSoundingsList(
  s0: ReadonlyArray<SoundingLevel>,
  s1: ReadonlyArray<SoundingLevel>,
  frac: number
): SoundingLevel[] {
  if (s0.length === 0) return [];
  if (s1.length === 0 || frac <= 0) return s0.map((l) => ({ ...l }));
  const map1 = new Map<number, SoundingLevel>();
  for (const l of s1) map1.set(l.pressure, l);

  return s0.map((l0) => {
    const l1 = map1.get(l0.pressure);
    if (!l1) return { ...l0 };
    return {
      pressure: l0.pressure,
      altitudeM: Math.round(lerpNum(l0.altitudeM, l1.altitudeM, frac)),
      temperature: Number(lerpNum(l0.temperature, l1.temperature, frac).toFixed(1)),
      dewPoint: Number(lerpNum(l0.dewPoint, l1.dewPoint, frac).toFixed(1)),
      humidity: Math.round(clamp(lerpNum(l0.humidity, l1.humidity, frac), 1, 100)),
      windSpeedKt: Number(Math.max(0, lerpNum(l0.windSpeedKt, l1.windSpeedKt, frac)).toFixed(1)),
      windDirection: Math.round(lerpAngleDeg(l0.windDirection, l1.windDirection, frac))
    };
  });
}

/**
 * Smoothly interpolates `coupledLayers`, `hourlySoundings`, and `solarElevationDeg`
 * at any sub-hourly offset `tMin`. Safe when `coupledLayers.length <= 1` and beyond
 * the last hourly index (uses smooth bounded persistence/diurnal taper).
 */
export function interpolateCoupledLayerAtTime(params: {
  coupledLayers: ReadonlyArray<CoupledAtmosphericLayerSnapshot>;
  hourlySoundings: ReadonlyArray<ReadonlyArray<SoundingLevel>>;
  hourlySolarElevations?: ReadonlyArray<number>;
  tMin: number;
  includeLevels?: boolean;
}): InterpolatedAtmosphericState | null {
  const {
    coupledLayers,
    hourlySoundings,
    hourlySolarElevations = [],
    tMin,
    includeLevels = true
  } = params;
  if (coupledLayers.length === 0) return null;

  const safeT = Math.max(0, finiteOr(tMin, 0));
  const maxIdx = coupledLayers.length - 1;
  const hFloat = safeT / 60;

  if (coupledLayers.length === 1) {
    const base = coupledLayers[0];
    const baseSolar = finiteOr(hourlySolarElevations[0], 15);
    const extraHours = Math.max(0, hFloat);
    const diurnalCool = baseSolar < 5 ? -0.35 * clamp(extraHours, 0, 3) : 0.18 * clamp(extraHours, 0, 2);
    const nextTemp = Number((finiteOr(base.temp2mC, 12) + diurnalCool).toFixed(1));
    const nextCape = Math.round(
      Math.max(0, finiteOr(base.capeJkg, 0) * (baseSolar < 5 ? Math.exp(-extraHours / 3.5) : 1))
    );
    return {
      layer: {
        ...base,
        temp2mC: nextTemp,
        capeJkg: nextCape,
        muCapeJkg: base.muCapeJkg !== undefined ? nextCape : undefined
      },
      soundingLevels: (hourlySoundings[0] ?? []).map((l) => ({ ...l })),
      solarElevationDeg: Number((baseSolar - (baseSolar < 5 ? extraHours * 2.5 : 0)).toFixed(1))
    };
  }

  if (hFloat <= maxIdx) {
    const h0 = clamp(Math.floor(hFloat), 0, maxIdx);
    const h1 = Math.min(maxIdx, h0 + 1);
    const frac = h0 === h1 ? 0 : clamp(hFloat - h0, 0, 1);
    const l0 = coupledLayers[h0];
    const l1 = coupledLayers[h1];
    const s0 = hourlySoundings[h0] ?? hourlySoundings[0] ?? [];
    const s1 = hourlySoundings[h1] ?? s0;
    const sol0 = finiteOr(hourlySolarElevations[h0], 15);
    const sol1 = finiteOr(hourlySolarElevations[h1], sol0);

    const interpLayer: CoupledAtmosphericLayerSnapshot = {
      ...l0,
      hourIdx: l0.hourIdx,
      timeIso: l0.timeIso,
      hourLabel: l0.hourLabel,
      surfacePressureHpa: Number(
        lerpNum(finiteOr(l0.surfacePressureHpa, 1013), finiteOr(l1.surfacePressureHpa, 1013), frac).toFixed(1)
      ),
      temp2mC: Number(lerpNum(finiteOr(l0.temp2mC, 12), finiteOr(l1.temp2mC, 12), frac).toFixed(1)),
      wetBulbC: Number(lerpNum(finiteOr(l0.wetBulbC, 10), finiteOr(l1.wetBulbC, 10), frac).toFixed(1)),
      dewPointC: Number(lerpNum(finiteOr(l0.dewPointC, 8), finiteOr(l1.dewPointC, 8), frac).toFixed(1)),
      rhPct: Math.round(clamp(lerpNum(finiteOr(l0.rhPct, 70), finiteOr(l1.rhPct, 70), frac), 1, 100)),
      windSpeedKmh: Number(
        Math.max(0, lerpNum(finiteOr(l0.windSpeedKmh, 12), finiteOr(l1.windSpeedKmh, 12), frac)).toFixed(1)
      ),
      windDirectionDeg: Math.round(
        lerpAngleDeg(finiteOr(l0.windDirectionDeg, 240), finiteOr(l1.windDirectionDeg, 240), frac)
      ),
      precipMmHr: Number(
        Math.max(0, lerpNum(finiteOr(l0.precipMmHr, 0), finiteOr(l1.precipMmHr, 0), frac)).toFixed(2)
      ),
      capeJkg: Math.round(
        Math.max(0, lerpNum(finiteOr(l0.capeJkg, 0), finiteOr(l1.capeJkg, 0), frac))
      ),
      muCapeJkg:
        l0.muCapeJkg !== undefined || l1.muCapeJkg !== undefined
          ? Math.round(
              Math.max(
                0,
                lerpNum(finiteOr(l0.muCapeJkg, l0.capeJkg), finiteOr(l1.muCapeJkg, l1.capeJkg), frac)
              )
            )
          : undefined,
      sbCapeJkg:
        l0.sbCapeJkg !== undefined || l1.sbCapeJkg !== undefined
          ? Math.round(
              Math.max(
                0,
                lerpNum(finiteOr(l0.sbCapeJkg, l0.capeJkg), finiteOr(l1.sbCapeJkg, l1.capeJkg), frac)
              )
            )
          : undefined,
      mlCapeJkg:
        l0.mlCapeJkg !== undefined || l1.mlCapeJkg !== undefined
          ? Math.round(
              Math.max(
                0,
                lerpNum(finiteOr(l0.mlCapeJkg, l0.capeJkg), finiteOr(l1.mlCapeJkg, l1.capeJkg), frac)
              )
            )
          : undefined,
      cinJkg: Math.round(Math.min(0, lerpNum(finiteOr(l0.cinJkg, 0), finiteOr(l1.cinJkg, 0), frac))),
      dcapeJkg:
        l0.dcapeJkg !== undefined || l1.dcapeJkg !== undefined
          ? Math.round(
              Math.max(0, lerpNum(finiteOr(l0.dcapeJkg, 0), finiteOr(l1.dcapeJkg, 0), frac))
            )
          : undefined,
      srh01M2s2:
        l0.srh01M2s2 !== undefined || l1.srh01M2s2 !== undefined
          ? Math.round(lerpNum(finiteOr(l0.srh01M2s2, 0), finiteOr(l1.srh01M2s2, 0), frac))
          : undefined,
      srh03M2s2:
        l0.srh03M2s2 !== undefined || l1.srh03M2s2 !== undefined
          ? Math.round(lerpNum(finiteOr(l0.srh03M2s2, 0), finiteOr(l1.srh03M2s2, 0), frac))
          : undefined,
      liftedIndex: Number(
        lerpNum(finiteOr(l0.liftedIndex, 0), finiteOr(l1.liftedIndex, 0), frac).toFixed(1)
      ),
      kIndex: Math.round(lerpNum(finiteOr(l0.kIndex, 15), finiteOr(l1.kIndex, 15), frac)),
      bulkShear06Kt: Number(
        Math.max(0, lerpNum(finiteOr(l0.bulkShear06Kt, 0), finiteOr(l1.bulkShear06Kt, 0), frac)).toFixed(1)
      ),
      lapseRate700500CPerKm: Number(
        lerpNum(finiteOr(l0.lapseRate700500CPerKm, 6.2), finiteOr(l1.lapseRate700500CPerKm, 6.2), frac).toFixed(2)
      ),
      freezingLevelM: lerpNullableNum(l0.freezingLevelM, l1.freezingLevelM, frac),
      snowLineM: lerpNullableNum(l0.snowLineM, l1.snowLineM, frac),
      verticalVelocity700Ms: lerpNullableNum(
        l0.verticalVelocity700Ms,
        l1.verticalVelocity700Ms,
        frac
      ),
      lclHeightM: Math.round(
        Math.max(0, lerpNum(finiteOr(l0.lclHeightM, 800), finiteOr(l1.lclHeightM, 800), frac))
      ),
      levels: includeLevels ? interpolateLevelsList(l0.levels, l1.levels, frac) : []
    };

    return {
      layer: interpLayer,
      soundingLevels: interpolateSoundingsList(s0, s1, frac),
      solarElevationDeg: Number(lerpNum(sol0, sol1, frac).toFixed(1))
    };
  }

  // Beyond maxIdx: smooth bounded persistence + trend taper
  const lPrev = coupledLayers[maxIdx - 1];
  const lLast = coupledLayers[maxIdx];
  const extraMin = safeT - maxIdx * 60;
  const taper = 0.55 * (1 - Math.exp(-extraMin / 90));
  const solPrev = finiteOr(hourlySolarElevations[maxIdx - 1], 15);
  const solLast = finiteOr(hourlySolarElevations[maxIdx], solPrev);
  const solSlope = clamp(solLast - solPrev, -12, 12);
  const projSolar = clamp(solLast + solSlope * (extraMin / 60) * 0.65, -75, 85);

  const dTemp = clamp(finiteOr(lLast.temp2mC, 12) - finiteOr(lPrev.temp2mC, 12), -3, 3);
  const dRh = clamp(finiteOr(lLast.rhPct, 70) - finiteOr(lPrev.rhPct, 70), -12, 12);
  const dCape = clamp(finiteOr(lLast.capeJkg, 0) - finiteOr(lPrev.capeJkg, 0), -350, 250);
  const dCin = clamp(finiteOr(lLast.cinJkg, 0) - finiteOr(lPrev.cinJkg, 0), -60, 40);

  const nextCape = Math.round(
    Math.max(
      0,
      (finiteOr(lLast.capeJkg, 0) + dCape * taper) * (projSolar < 0 ? Math.exp(-extraMin / 180) : 1)
    )
  );

  return {
    layer: {
      ...lLast,
      temp2mC: Number((finiteOr(lLast.temp2mC, 12) + dTemp * taper).toFixed(1)),
      rhPct: Math.round(clamp(finiteOr(lLast.rhPct, 70) + dRh * taper, 5, 100)),
      capeJkg: nextCape,
      muCapeJkg: lLast.muCapeJkg !== undefined ? nextCape : undefined,
      cinJkg: Math.round(clamp(finiteOr(lLast.cinJkg, 0) + dCin * taper, -500, 0))
    },
    soundingLevels: (hourlySoundings[maxIdx] ?? hourlySoundings[0] ?? []).map((l) => ({ ...l })),
    solarElevationDeg: Number(projSolar.toFixed(1))
  };
}

// ============================================================================
// 5. REGIME-SPECIFIC VERTICAL ATMOSPHERIC EVOLUTION KERNEL
// ============================================================================

export interface PhysicalEvolutionRateInput {
  regime: RadarSystemRegime;
  dbz: number;
  radiusKm: number;
  elevationM: number;
  elapsedSinceStartMin: number;
  initialGrowthDbzPerMin: number;
  initialCapeJkg: number;
  capeRemainingFrac: number;
  triggerScore: number;
  rh700_500: number;
  rh850Eff: number;
  blSat: number;
  dewPointSpreadC: number;
  lclHeightM: number;
  wetBulbC: number;
  meltingEnergyJkg: number;
  capeJkg: number;
  cinJkg: number;
  dcapeJkg: number;
  bulkShear06Kt: number;
  verticalVelocity700Ms: number | null;
  solarElevationDeg: number;
  oroDbzPerMin: number;
  deltaTSst850C: number | null;
  dekActive: boolean;
}

export interface PhysicalEvolutionRates {
  dDbzDt: number;
  gInertia: number;
  gThermo: number;
  gOro: number;
  gShear: number;
  gDekWater: number;
  gColdPoolLift: number;
  dEntrain: number;
  dOro: number;
  dShear: number;
  dCinCap: number;
  dDiurnal: number;
  dCapeExh: number;
  dColdPool: number;
  dMeltingVirga: number;
  dDekInland: number;
  driversTr: string[];
}

export function computePhysicalEvolutionRates(
  input: PhysicalEvolutionRateInput
): PhysicalEvolutionRates {
  const {
    regime,
    dbz,
    radiusKm,
    elevationM,
    elapsedSinceStartMin,
    initialGrowthDbzPerMin,
    initialCapeJkg,
    capeRemainingFrac,
    triggerScore,
    rh700_500,
    rh850Eff,
    blSat,
    dewPointSpreadC,
    lclHeightM,
    wetBulbC,
    meltingEnergyJkg,
    capeJkg,
    cinJkg,
    dcapeJkg,
    bulkShear06Kt,
    verticalVelocity700Ms,
    solarElevationDeg,
    oroDbzPerMin,
    deltaTSst850C,
    dekActive
  } = input;

  const safeDbz = clamp(finiteOr(dbz, 20), 0, 75);
  const safeRadius = Math.max(3, finiteOr(radiusKm, 8));
  const safeElapsed = Math.max(0, finiteOr(elapsedSinceStartMin, 0));
  const safeInitGrowth = clamp(finiteOr(initialGrowthDbzPerMin, 0), -0.35, 0.35);
  const safeInitCape = Math.max(0, finiteOr(initialCapeJkg, 0));
  const safeCapeFrac = clamp(finiteOr(capeRemainingFrac, 1), 0.1, 1);
  const safeTrigger = clamp(finiteOr(triggerScore, 0.45), 0, 1);
  const safeRhMid = clamp(finiteOr(rh700_500, 65), 1, 100);
  const safeRh850 = clamp(finiteOr(rh850Eff, 70), 1, 100);
  const safeBlSat = clamp(finiteOr(blSat, 0.6), 0, 1);
  const safeSpread = Math.max(0, finiteOr(dewPointSpreadC, 4));
  const safeLcl = Math.max(0, finiteOr(lclHeightM, 600));
  const safeTw = finiteOr(wetBulbC, 10);
  const safeMelt = Math.max(0, finiteOr(meltingEnergyJkg, 0));
  const safeCape = Math.max(0, finiteOr(capeJkg, 0)) * safeCapeFrac;
  const safeCin = Math.min(0, finiteOr(cinJkg, 0));
  const safeDcape = Math.max(0, finiteOr(dcapeJkg, 0));
  const safeShear = Math.max(0, finiteOr(bulkShear06Kt, 0));
  const w700 = finiteOr(verticalVelocity700Ms, 0);
  const safeSolar = finiteOr(solarElevationDeg, 15);
  const safeOro = finiteOr(oroDbzPerMin, 0);

  const isConvectiveRegime =
    regime === "CONVECTIVE_CELLULAR" ||
    regime === "SQUALL_LINE_BOW" ||
    regime === "MIXED_TRANSITION" ||
    regime === "OROGRAPHIC_SLOPE_CELL";
  const isStratiformOrFrontal =
    regime === "STRATIFORM_SHIELD" || regime === "SYNOPTIC_FRONTAL_BAND";
  const isDek = regime === "CRYOSPHERE_DEK_BAND";

  // 1. Scale-dependent Lagrangian inertia (smaller cells have shorter momentum horizon)
  const tauInertia = isStratiformOrFrontal
    ? clamp(28 + safeRadius * 1.0, 28, 50)
    : clamp(18 + safeRadius * 1.4, 20, 42);
  const gInertia = safeInitGrowth * Math.exp(-safeElapsed / tauInertia);

  // 2. Regime-specific buoyancy / frontogenetic / DEK lift
  const gThermoRaw = (safeTrigger - 0.45) * 0.24;
  const dryMod = safeRhMid < 45 ? clamp(safeRhMid / 45, 0.25, 1) : 1;
  let gThermo = gThermoRaw > 0 ? gThermoRaw * dryMod : gThermoRaw;

  if (isStratiformOrFrontal) {
    // Stratiform / Frontal lift relies on ω700, mid-level saturation and BL moisture (CAPE-independent)
    const frontalLiftBonus = w700 >= 0.08 ? clamp((w700 - 0.06) * 0.12, 0, 0.045) : 0;
    gThermo += frontalLiftBonus;
  }

  let gDekWater = 0;
  let dDekInland = 0;
  if (isDek || (dekActive && safeTw <= 2.5)) {
    const dtSst = deltaTSst850C !== null && Number.isFinite(deltaTSst850C) ? deltaTSst850C : 0;
    if (elevationM <= 5 && dtSst >= 11.5) {
      gDekWater = clamp((dtSst - 11.0) / 7.5, 0.15, 1) * (0.04 + 0.04 * (safeRh850 / 100));
    } else if (elevationM > 25 && safeOro <= 0.005) {
      // Flat inland friction & moisture cutoff decays lake/sea-effect bands
      dDekInland = clamp((elevationM - 25) / 220, 0.3, 1.0) * 0.075;
    }
  }

  // 3. Size-dependent dry entrainment
  const convExposure = isConvectiveRegime ? clamp(10 / Math.max(4, safeRadius), 0.65, 1.45) : 1.0;
  const baseEntrain =
    (Math.max(0, 65 - safeRhMid) / 100) * 0.18 + Math.max(0, safeSpread - 6) * 0.025;
  const severeMidDryBoost = safeRhMid < 45 ? ((45 - safeRhMid) / 45) * 0.24 : 0;
  const dEntrain = (baseEntrain + severeMidDryBoost) * convExposure;

  // 4. Orographic & coastal forcing
  const gOro = safeOro > 0 ? safeOro : 0;
  const dOro = safeOro < 0 ? -safeOro : 0;

  // 5. Shear organization vs SHEAR_TEARING (NEVER applied to stratiform, frontal, or DEK!)
  let gShear = 0;
  let dShear = 0;
  if ((regime === "CONVECTIVE_CELLULAR" || regime === "SQUALL_LINE_BOW") && safeShear >= 18 && safeCape >= 350) {
    gShear = clamp(0.025 + ((safeShear - 18) / 30) * 0.025, 0.025, 0.05);
  } else if (
    (regime === "CONVECTIVE_CELLULAR" ||
      regime === "MIXED_TRANSITION" ||
      regime === "OROGRAPHIC_SLOPE_CELL") &&
    safeShear >= 38 &&
    safeCape < 220
  ) {
    const sizeScale = clamp(10 / Math.max(4, safeRadius), 0.7, 1.4);
    dShear = clamp(0.08 + ((safeShear - 38) / 22) * 0.08, 0.08, 0.16) * sizeScale;
  }

  // 6. CIN cap & synoptic subsidence
  const dCinCap =
    (safeCin <= -90 ? clamp((Math.abs(safeCin) - 80) / 140, 0, 1) * 0.11 : 0) +
    (w700 <= -0.06 ? clamp(Math.abs(w700) / 0.35, 0, 1) * 0.1 : 0);

  // 7. Diurnal stabilization
  const dDiurnal =
    isConvectiveRegime && safeSolar < 0 && safeCin <= -35
      ? clamp(0.04 + (Math.abs(safeCin) / 160) * 0.06, 0.04, 0.1)
      : 0;

  // 8. CAPE exhaustion & DCAPE cold-pool downdraft vs squall gust-front lift
  const dCapeExh =
    isConvectiveRegime && safeInitCape >= 350 && safeCape < safeInitCape * 0.48
      ? clamp(0.045 + ((safeInitCape - safeCape) / Math.max(1, safeInitCape)) * 0.075, 0.045, 0.12)
      : 0;

  let dColdPool = 0;
  let gColdPoolLift = 0;
  if (safeDcape >= 450 && safeElapsed >= 30) {
    if (regime === "SQUALL_LINE_BOW" && safeShear >= 28) {
      gColdPoolLift = clamp((safeDcape - 450) / 850, 0, 1) * 0.028;
    } else if (regime === "CONVECTIVE_CELLULAR" && (safeShear < 24 || safeCape < 480)) {
      dColdPool =
        clamp((safeDcape - 420) / 700, 0, 1) * (safeShear < 24 ? 0.065 : 0.035);
    }
  }

  // 9. Sub-cloud virga evaporation & isothermal melting-layer cooling
  let dMeltingVirga = 0;
  if (safeLcl > 1100 || safeSpread >= 7.0) {
    const drySubCloud = Math.max(safeSpread - 6.5, (safeLcl - 1050) / 220);
    const echoWeakFactor = 0.55 + 0.65 * clamp((34 - safeDbz) / 22, 0, 1);
    dMeltingVirga += clamp(drySubCloud / 5.0, 0.1, 1.2) * 0.048 * echoWeakFactor;
  }
  if ((isStratiformOrFrontal || isDek) && safeTw >= 0.0 && safeTw <= 2.2 && safeMelt > 10) {
    dMeltingVirga += clamp(safeMelt / 280, 0.1, 1.0) * 0.025 * (1 - 0.3 * safeBlSat);
  }

  const dDbzDt =
    gInertia +
    gThermo +
    gOro +
    gShear +
    gDekWater +
    gColdPoolLift -
    dEntrain -
    dOro -
    dShear -
    dCinCap -
    dDiurnal -
    dCapeExh -
    dColdPool -
    dMeltingVirga -
    dDekInland;

  const driversTr: string[] = [];
  if (gDekWater >= 0.02) driversTr.push("Açık deniz termal/nem beslemesi");
  if (dDekInland >= 0.02) driversTr.push("Karasal sürtünme ve nem kesilmesi (DEK erimesi)");
  if (gOro >= 0.02) driversTr.push("Orografik yamaç zorlaması");
  if (dOro >= 0.02) driversTr.push("Rüzgaraltı alçalma / yağış gölgesi");
  if (gShear >= 0.02) driversTr.push("Derin rüzgar kırılmasıyla hücre organizasyonu");
  if (dShear >= 0.02) driversTr.push("Aşırı shear altında çekirdek parçalanması");
  if (gColdPoolLift >= 0.015) driversTr.push("Soğuk havuz hamle cephesi kaldırması");
  if (dColdPool >= 0.02) driversTr.push("DCAPE aşağı akım soğuk havuz çöküşü");
  if (dMeltingVirga >= 0.02) driversTr.push("Bulut altı virga buharlaşması / erime soğuması");
  if (dEntrain >= 0.03) driversTr.push("Orta katman kuru hava sürüklenmesi");
  if (dCapeExh >= 0.03) driversTr.push("CAPE kararsızlık enerjisi tükenimi");
  if (dCinCap >= 0.03) driversTr.push("CIN kapağı ve sinoptik alçalma");

  return {
    dDbzDt,
    gInertia,
    gThermo,
    gOro,
    gShear,
    gDekWater,
    gColdPoolLift,
    dEntrain,
    dOro,
    dShear,
    dCinCap,
    dDiurnal,
    dCapeExh,
    dColdPool,
    dMeltingVirga,
    dDekInland,
    driversTr: driversTr.slice(0, 4)
  };
}
