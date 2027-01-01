import { describe, expect, it } from "vitest";
import {
  estimateLocalMultiScaleOpticalFlow,
  trackObjectLagrangianTendency
} from "../lib/radar-physics-evolution";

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

describe("Challenger Regressions — Optical Flow & Lagrangian Tracking", () => {
  it("steady thin squall line (~75 km/h, +27 px in 10 min) must not suffer aperture drift or saturate growthDbzPerMin", () => {
    const width = 1024;
    const height = 1024;
    const dx = 27; // ~74.8 km/h at 461.5 m/px across 10-min frames
    const prevGrid = new Float32Array(width * height);
    const currGrid = new Float32Array(width * height);

    paintEllipseDbz(prevGrid, width, height, 400, 512, 3.5, 55, 0, 50, 26);
    paintEllipseDbz(currGrid, width, height, 400 + dx, 512, 3.5, 55, 0, 50, 26);

    const local = estimateLocalMultiScaleOpticalFlow({
      prevGrid,
      currGrid,
      width,
      height,
      cx: 427,
      cy: 512
    });
    expect(local.dxPx).toBeCloseTo(27, 0);
    expect(Math.abs(local.dyPx)).toBeLessThanOrEqual(2);

    const track = trackObjectLagrangianTendency({
      currGrid,
      prevGrid,
      width,
      height,
      metersPerPixel: 461.5,
      intervalMin: 10,
      centroidPx: 427,
      centroidPy: 512,
      minorAxisPx: 7,
      peakDbz: 50,
      meanDbz: 36,
      p85Dbz: 46
    });
    expect(Math.abs(track.growthDbzPerMin)).toBeLessThan(0.08);
    expect(track.localSpeedKmH).toBeGreaterThan(68);
    expect(track.localSpeedKmH).toBeLessThan(82);
  });
});
