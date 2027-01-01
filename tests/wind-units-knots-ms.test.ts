import { describe, expect, it } from "vitest";
import {
  convertWindSpeedKnots,
  convertWindSpeedMs,
  formatWindSpeedKnots,
  formatWindSpeedMs
} from "@/lib/weather-client";

describe("rüzgar birimleri: knot ve m/s", () => {
  it("1.852 km/sa = 1 kt ve 3.6 km/sa = 1 m/s", () => {
    expect(convertWindSpeedKnots(1.852)).toBeCloseTo(1, 6);
    expect(convertWindSpeedMs(3.6)).toBeCloseTo(1, 6);
  });

  it("biçimlendirme birimi içerir", () => {
    expect(formatWindSpeedKnots(18.52, 1)).toBe("10.0 kt");
    expect(formatWindSpeedMs(36, 1)).toBe("10.0 m/s");
  });
});
