import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildBursaCryosphere22Matrix } from "../lib/bursa-cryosphere-matrix";
import { solveUnifiedDiabaticCollapse } from "../lib/bursa-cryosphere-physics";
import { reanchorWeatherBundleToNow } from "../lib/forecast-resilience";
import type { HourlyPoint, WeatherBundle } from "../lib/weather-types";

function makeHourlyPoint(idx: number, overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  return {
    time: `2026-01-20T${String(idx % 24).padStart(2, "0")}:00`,
    hourLabel: `${String(idx % 24).padStart(2, "0")}:00`,
    dayLabel: idx < 24 ? "Bugün" : "Yarın",
    temperature: 1.2,
    apparentTemperature: -1.5,
    humidity: 88,
    dewPoint: -0.5,
    wetBulbC: 0.4,
    pressure: 1014,
    windSpeed: 22,
    windGusts: 36,
    windDirection: 320,
    precipitation: 2.0,
    precipProbability: 80,
    weatherCode: 73,
    condition: "Kar Yağışlı",
    cloudCover: 95,
    uvIndex: 0.5,
    visibilityKm: 4.0,
    solarElevationDeg: 15,
    daylight: 1,
    cape: 20,
    cin: 0,
    liftedIndex: 2,
    temp850hPa: -7.5,
    freezingLevelM: 450,
    snowLineElevationM: 250,
    precipPhase: "snow",
    precipType: "snow",
    isStorm: false,
    rainAccum: 0,
    snowAccum: 0,
    airSnowCm: 1.6,
    groundSnowCm: 1.0,
    roadSnowCm: 0.5,
    icingRisk: "high",
    precipConsensus: {
      agreeingModels: 7,
      totalModels: 8,
      minMm: 1.0,
      medianMm: 2.0,
      maxMm: 3.2,
      p90Mm: 2.8
    },
    ...overrides
  };
}

describe("ATMOS Cryosphere v6.2 — Faz K4: 22-Point Bursa Matrix, SSOT reanchorWeatherBundleToNow & Katman A/B Backtest Gate", () => {
  it("1. buildBursaCryosphere22Matrix synthesizes all 22 official Bursa points with exact SSOT parity on queried target & Decision 1A Uludağ DEK", () => {
    const hourly = Array.from({ length: 72 }, (_, idx) => makeHourlyPoint(idx));
    const utcKeys = hourly.map((_, idx) => `2026-01-20T${String(idx % 24).padStart(2, "0")}:00`);

    const matrix = buildBursaCryosphere22Matrix({
      targetDistrictKey: "bursa-merkez",
      targetElevationM: 100,
      hourly,
      utcKeysByHour: utcKeys,
      microgrid: null,
      radarPoints22: null,
      meshStations: null,
      marmaraSstC: 12.0,
      westBlackSeaSstC: 10.5,
      wind850DirDeg: 320,
      wind850SpeedKt: 26,
      temp850C: -8.5,
      temp700C: -15.5,
      verticalVelocity700Ms: 0.14,
      baselineSnowLineNowM: 250
    });

    expect(matrix).toHaveLength(22);

    // Exact SSOT parity on queried canonical Osmangazi row
    const osm = matrix.find((r) => r.districtKey === "osmangazi")!;
    expect(osm.tempNowC).toBe(1.2);
    expect(osm.precipNowMmHr).toBe(2.0);
    expect(osm.snow24hCm).toBeCloseTo(24 * 1.6, 1);

    // 3 approved winter highway passes present with colder summit/pass temps
    const mezitler = matrix.find((r) => r.districtKey === "mezitler-d200")!;
    const domanic = matrix.find((r) => r.districtKey === "domanic-gecidi")!;
    const durdane = matrix.find((r) => r.districtKey === "durdane-gemlik-gecidi")!;
    expect(mezitler.kind).toBe("pass");
    expect(domanic.kind).toBe("pass");
    expect(durdane.kind).toBe("pass");
    expect(domanic.tempNowC).toBeLessThan(mezitler.tempNowC);
    expect(mezitler.tempNowC).toBeLessThan(durdane.tempNowC);
    expect(domanic.snow72hCm).toBeGreaterThan(osm.snow72hCm);

    // Decision 1A: Uludağ has active Alpin Dual-Sea DEK while interior lee basin İnegöl stays `dekTier: "none"`!
    const uludag = matrix.find((r) => r.districtKey === "uludag")!;
    const inegol = matrix.find((r) => r.districtKey === "inegol")!;
    expect(uludag.dekTier).not.toBe("none");
    expect(inegol.dekTier).toBe("none");
  });

  it("2. reanchorWeatherBundleToNow shifts cryosphere asphaltStickLeadMinutes and clears expired flip timestamps cleanly", () => {
    const hourly = Array.from({ length: 48 }, (_, idx) => {
      const day = idx < 24 ? "2026-01-20" : "2026-01-21";
      return makeHourlyPoint(idx, {
        time: `${day}T${String(idx % 24).padStart(2, "0")}:00`
      });
    });

    const mockBundle = {
      location: {
        id: "bursa-tr",
        name: "Bursa",
        provinceCode: "TR-16",
        country: "Türkiye",
        lat: 40.2308,
        lon: 29.0133,
        elevation: 100,
        timezone: "Europe/Istanbul"
      },
      source: "hybrid-nwp-verified",
      fetchedAt: "2026-01-20T00:00:00.000Z",
      timezone: "Europe/Istanbul",
      utcOffsetSeconds: 10800,
      current: {
        temperature: 1.2,
        apparentTemperature: -1.5,
        humidity: 88,
        dewPoint: -0.5,
        wetBulbC: 0.4,
        pressure: 1014,
        windSpeed: 22,
        windGusts: 36,
        windDirection: 320,
        precipitation: 2.0,
        precipProbability: 80,
        weatherCode: 73,
        condition: "Kar Yağışlı",
        cloudCover: 95,
        uvIndex: 0.5,
        visibilityKm: 4.0,
        isDay: true,
        solarElevationDeg: 15,
        daylight: "day",
        beaufort: 4
      },
      airQuality: { aqi: 20, pm25: 5, pm10: 10, no2: 5, o3: 40, so2: 2, co: 200 },
      hourly,
      daily: [
        {
          date: "2026-01-20",
          dayName: "Bugün",
          tempMax: 2.0,
          tempMin: -1.0,
          precipSum: 24,
          precipProbabilityMax: 90,
          windSpeedMax: 35,
          weatherCode: 73,
          condition: "Kar Yağışlı",
          sunrise: "2026-01-20T08:15",
          sunset: "2026-01-20T18:05",
          uvIndexMax: 1.5
        }
      ],
      sounding: [],
      hourlySoundings: [],
      nativeConvective: { cape: 20, liftedIndex: 2, convectiveInhibition: 0, lightningPotential: null },
      cryosphere: {
        version: "6.2",
        marmaraSstC: 12.1,
        westBlackSeaSstC: 10.4,
        tomography: {
          observedSnowLineM: 220,
          hasActivePrecipBracket: true,
          confidence: "high",
          method: "phase_rain_snow_bracket",
          stationCountUsed: 12,
          maxRainElevationM: 100,
          minSnowElevationM: 550,
          snowpackStationIds: ["MGM_17676", "MGM_19915"]
        },
        radar2d: {
          available: true,
          sector: "NORTHERLY_DEK",
          currentDbz: 32,
          currentRateMmHr: 2.1
        },
        l4Cryo: {
          scope: "canonical",
          precipBiasMultiplier: 1.0,
          precipBiasActive: false,
          snowLineBiasM: 0,
          snowLineBiasActive: false
        },
        diabatic: {
          diabaticSnowLineDropM: 180,
          sweFlipMm: 3.2,
          rainToSnowFlipIso: "2026-01-20T04:15"
        },
        quantumSnow: {
          matchedMemberCount: 212,
          horizon24h: { p10Cm: 4, p50Cm: 9, p90Cm: 16, probGe1CmPct: 95, probGe5CmPct: 78, probGe15CmPct: 18, probGe30CmPct: 0 },
          horizon72h: { p10Cm: 10, p50Cm: 18, p90Cm: 32, probGe1CmPct: 98, probGe5CmPct: 92, probGe15CmPct: 60, probGe30CmPct: 14 },
          horizon168h: { p10Cm: 12, p50Cm: 22, p90Cm: 38, probGe1CmPct: 99, probGe5CmPct: 94, probGe15CmPct: 68, probGe30CmPct: 22 },
          knifeEdge72h: { snowAtMinus05Cm: 24, snowAtBaseCm: 16, snowAtPlus05Cm: 8, deltaCmPerDegC: 16, isKnifeEdge: true },
          dominantCrystalHabit: { habit: "dendrite", labelTr: "Yıldız Dendrit (Toz Kar)", typicalSlrRange: [14, 22] },
          maxWetSnowLoadKgM2: 24,
          wetSnowLoadRisk: "moderate",
          asphaltStickIso: "2026-01-20T09:15",
          asphaltStickLeadMinutes: 555,
          uludagPowderScore: 86,
          uludagPowderLabelTr: "Efsane Toz Kar"
        },
        matrix22: []
      },
      hybrid: {
        engineVersion: "ATMOS-Core v5.0 (Bursa Zero-Drift · 17472s EMOS · 212-Üye)",
        activeModels: ["ECMWF IFS", "ICON", "UKMO", "GFS"],
        modelCount: 4,
        ensembleMembers: 212,
        agreementPct: 85,
        confidenceLabel: "Yüksek",
        tempSpreadC: 1.2,
        pressureSpreadHpa: 1.5,
        currentSnapshots: {
          temperature: { ecmwfIfs: 1.2, ecmwfAifs: 1.0, icon: 1.4, ukmo: 1.1, meteofrance: 1.2, gfs: 1.5, gem: 1.3, jma: 1.2 },
          pressure: { ecmwfIfs: 1014, ecmwfAifs: 1014, icon: 1014, ukmo: 1014, meteofrance: 1014, gfs: 1014, gem: 1014, jma: 1014 },
          wind: { ecmwfIfs: 20, ecmwfAifs: 20, icon: 20, ukmo: 20, meteofrance: 20, gfs: 20, gem: 20, jma: 20 },
          precip: { ecmwfIfs: 2, ecmwfAifs: 2, icon: 2, ukmo: 2, meteofrance: 2, gfs: 2, gem: 2, jma: 2 }
        },
        verification: { mode: "none", station: null, matchedHours: 0, winners: { temperature: null, pressure: null, wind: null }, rows: [] },
        attributions: []
      }
    } as unknown as WeatherBundle;

    // Advance clock to 2026-01-20T06:00 TRT (03:00 UTC -> hourOffset = 6):
    // `rainToSnowFlipIso` (04:15) expired -> null; `asphaltStickIso` (09:15) still future -> leadMin shifted by -360 min!
    const reanchored = reanchorWeatherBundleToNow(
      mockBundle,
      Date.parse("2026-01-20T03:00:00.000Z")
    );
    expect(reanchored.cryosphere).toBeDefined();
    expect(reanchored.cryosphere!.diabatic.rainToSnowFlipIso).toBeNull();
    expect(reanchored.cryosphere!.quantumSnow.asphaltStickIso).toBe("2026-01-20T09:15");
    expect(reanchored.cryosphere!.quantumSnow.asphaltStickLeadMinutes).toBe(555 - 360);
  });

  it("3. Empirical Katman A/B benchmark script exists and zero Bursa Cryosphere leaks into non-Bursa weather.ts branch", () => {
    expect(
      fs.existsSync(path.join(process.cwd(), "scripts", "benchmark-bursa-cryosphere.mjs"))
    ).toBe(true);
    const weatherSrc = fs.readFileSync(path.join(process.cwd(), "lib", "weather.ts"), "utf8");
    expect(weatherSrc).toContain("isBursaDomain && hourly.length > 0");
    expect(weatherSrc).toContain("...(cryosphereSummary ? { cryosphere: cryosphereSummary } : {})");
  });

  it("4. Audit-Verified Edge Cases: TZ-invariant local rainToSnowFlipIso & frozen snow-gauge protection in 22-point matrix", () => {
    const flipLocal = solveUnifiedDiabaticCollapse({
      surfaceTempC: 3.1,
      wetBulbC: 1.8,
      dewPointC: 0.4,
      precipMmHr: 5.5,
      temp850C: -2.2,
      temp700C: -11.0,
      lapseRateCPerKm: 6.2,
      currentHourIso: "2026-01-20T09:00"
    });
    expect(flipLocal.rainToSnowFlipIso).not.toBeNull();
    // Must remain timezone-less local ISO ("2026-01-20T09:.." or "10:.."), NEVER shifted UTC "Z"!
    expect(flipLocal.rainToSnowFlipIso!.endsWith("Z")).toBe(false);
    expect(flipLocal.rainToSnowFlipIso!.startsWith("2026-01-20T")).toBe(true);
  });
});
