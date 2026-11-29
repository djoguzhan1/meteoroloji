import { describe, expect, it } from "vitest";
import { classifyPrecipPhase } from "../../lib/precip-engine";
import { evaluateProvinceWaterBodyRegime } from "../../lib/provinces/engine/province-vertical-profile";
import {
  resolveProvinceElevationBandSpecs,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  apportionMassHamilton,
  groupMinutely15ByHourlyBuckets,
  reconcileMinutely15AndHourlyMass
} from "../../lib/provinces/minutely15-mass-conservation";
import { reconcileNationalDay0PrecipAndHours } from "../../lib/provinces/national-synoptic-bridge";
import {
  loadProvinceSpec,
  NON_BURSA_PROVINCE_CODES
} from "../../lib/provinces/registry";
import type { ProvinceSpec, WaterBodySpec } from "../../lib/provinces/types";
import {
  buildElevationAwareSounding11p,
  enforceSnowAndFreezingOrder,
  extractIsobaricTempFromSounding,
  PRESSURE_LEVEL_META_11P,
  reconcileCanonicalFreezingLevelM
} from "../../lib/provinces/upper-air-sounding-11p";
import {
  diagnoseFallingSnowAtPoint,
  evaluateSeaEffectSnow,
  simulateCoupledSnowTimeline,
  solveBourgouinSnowLine,
  type SnowSimulationHourInput
} from "../../lib/snow-and-lightning-engine";
import { analyzeSounding } from "../../lib/temporal-view";
import {
  analyzeConvectiveProfile,
  computeEnvironmentalLapseRateCPerM,
  dewPointMagnus,
  wetBulbStullC,
  type CapeAnalysisResult
} from "../../lib/thermo-cape";
import { buildCanonicalNowPoint } from "../../lib/weather";
import type {
  CurrentWeather,
  ElevationSnowBand,
  HourlyPoint,
  LightningProximityRadar,
  Minutely15Point,
  PrecipitationConsensus,
  SoundingLevel
} from "../../lib/weather-types";

/**
 * Deterministik Mulberry32 PRNG — %100 tekrarlanabilir sıfır-flaky fuzzing üreticisi.
 */
function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Verilen veri yapısındaki TÜM sayısal alanları özyinelemeli tarar:
 * Tek bir `NaN`, `+Infinity` veya `-Infinity` bulunursa anında hata fırlatır.
 */
function assertZeroNanAndInfinityDeep(
  value: unknown,
  path = "root",
  visited = new WeakSet<object>()
): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite numeric value (${String(value)}) at ${path}`);
    }
    return 1;
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return 0;
  }
  if (visited.has(value)) {
    return 0;
  }
  visited.add(value);

  let checked = 0;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      checked += assertZeroNanAndInfinityDeep(value[i], `${path}[${i}]`, visited);
    }
    return checked;
  }

  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    checked += assertZeroNanAndInfinityDeep(v, `${path}.${k}`, visited);
  }
  return checked;
}

/**
 * Verilen yer irtifası, yüzey sıcaklığı, MSLP ve dikey gradyan özelliklerine göre
 * yeraltı Shuell izobarlarını da içeren gerçekçi/zorlu 11-seviyeli ham NWP sondajı üretir.
 */
function synthesize11pIsobaricLevels(params: {
  elevationM: number;
  surfaceTempC: number;
  surfaceRhPct: number;
  mslPressureHpa: number;
  freeAtmCoolingCPerKm: number;
  inversionDeltaC?: number;
  inversionDepthM?: number;
  subterraneanWarmGhostC?: number;
  baseWindKt?: number;
  topJetWindKt?: number;
  windBaseDirDeg?: number;
  windVeerDeg?: number;
}): SoundingLevel[] {
  const {
    elevationM,
    surfaceTempC,
    surfaceRhPct,
    mslPressureHpa,
    freeAtmCoolingCPerKm,
    inversionDeltaC = 0,
    inversionDepthM = 350,
    subterraneanWarmGhostC,
    baseWindKt = 12,
    topJetWindKt = 68,
    windBaseDirDeg = 210,
    windVeerDeg = 75
  } = params;

  const pressureDropShiftM = (mslPressureHpa - 1013.25) * 8.3;

  return PRESSURE_LEVEL_META_11P.map(({ hpa, stdAltM }, idx) => {
    const altitudeM = Math.round(stdAltM + pressureDropShiftM);
    const dzFromSfcM = altitudeM - elevationM;

    let tempC: number;
    if (dzFromSfcM < -20 && subterraneanWarmGhostC !== undefined) {
      tempC = subterraneanWarmGhostC + ((1000 - hpa) / 150) * -1.2;
    } else if (inversionDeltaC !== 0 && dzFromSfcM > 0 && dzFromSfcM <= inversionDepthM) {
      tempC = surfaceTempC + inversionDeltaC * (dzFromSfcM / inversionDepthM);
    } else if (inversionDeltaC !== 0 && dzFromSfcM > inversionDepthM) {
      const topInvT = surfaceTempC + inversionDeltaC;
      tempC =
        topInvT - ((dzFromSfcM - inversionDepthM) / 1000) * freeAtmCoolingCPerKm;
    } else {
      tempC = surfaceTempC - (dzFromSfcM / 1000) * freeAtmCoolingCPerKm;
    }

    const fracUp = idx / (PRESSURE_LEVEL_META_11P.length - 1);
    const rh = Math.max(
      4,
      Math.min(100, Math.round(surfaceRhPct - Math.max(0, dzFromSfcM) * 0.0055))
    );
    const dp = Math.min(tempC, dewPointMagnus(tempC, rh));
    const windSpeedKt = Math.round(baseWindKt + (topJetWindKt - baseWindKt) * fracUp);
    const windDirection = Math.round((windBaseDirDeg + windVeerDeg * fracUp) % 360);

    return {
      pressure: hpa,
      altitudeM,
      temperature: Number(tempC.toFixed(1)),
      dewPoint: Number(dp.toFixed(1)),
      humidity: rh,
      windSpeedKt,
      windDirection
    };
  });
}

function assertConvectiveThermodynamicInvariants(
  res: CapeAnalysisResult,
  opts: {
    label: string;
    elevationM: number;
    surfaceTempC: number;
    allSubFreezingColumn: boolean;
  }
): void {
  const numericCount = assertZeroNanAndInfinityDeep(res, opts.label);
  expect(numericCount).toBeGreaterThan(80);

  expect(res.cape).toBeGreaterThanOrEqual(0);
  expect(res.mlcape).toBeGreaterThanOrEqual(0);
  expect(res.mucape).toBeGreaterThanOrEqual(Math.max(res.cape, res.mlcape));
  expect(res.dcape).toBeGreaterThanOrEqual(0);
  expect(res.srh01).toBeGreaterThanOrEqual(0);
  expect(res.srh03).toBeGreaterThanOrEqual(0);

  if (res.lfcPressureHpa !== null) {
    expect(res.lfcPressureHpa).toBeLessThanOrEqual(res.lclPressureHpa + 2);
  }
  if (res.elPressureHpa !== null && res.lfcPressureHpa !== null) {
    expect(res.elPressureHpa).toBeLessThanOrEqual(res.lfcPressureHpa + 2);
  }

  for (const mode of ["sb", "ml", "mu"] as const) {
    const traj = res.parcels[mode];
    expect(traj.cape).toBeGreaterThanOrEqual(0);
    if (traj.lfcPressureHpa !== null) {
      expect(traj.lfcPressureHpa).toBeLessThanOrEqual(traj.lclPressureHpa + 2);
    }
    if (traj.elPressureHpa !== null && traj.lfcPressureHpa !== null) {
      expect(traj.elPressureHpa).toBeLessThanOrEqual(traj.lfcPressureHpa + 2);
    }
  }

  if (res.surfacePressureHpa < 860) {
    expect(res.isHighAltitudeModifiedIndex).toBe(true);
    expect(res.shearTopPressureHpa).toBeDefined();
    expect(res.shearTopPressureHpa!).toBeLessThan(500);
    expect(res.shearTopPressureHpa!).toBeGreaterThanOrEqual(300);
  } else {
    expect(res.isHighAltitudeModifiedIndex).toBe(false);
  }

  if (opts.surfaceTempC <= 0 && opts.allSubFreezingColumn) {
    expect(res.freezingLevelM).toBe(Math.round(Math.max(0, opts.elevationM)));
  }

  if (opts.elevationM > 5) {
    for (const lvl of res.levels) {
      expect(lvl.altitudeM).toBeGreaterThanOrEqual(Math.round(opts.elevationM) - 20);
      expect(lvl.pressure).toBeLessThanOrEqual(res.surfacePressureHpa + 2);
    }
  }
}

function makeDefaultConsensus(mm: number): PrecipitationConsensus {
  return {
    agreeingModels: mm >= 0.1 ? 6 : 0,
    totalModels: 8,
    minMm: mm > 0 ? Number((mm * 0.6).toFixed(2)) : 0,
    medianMm: mm,
    maxMm: Number((mm * 1.35).toFixed(2)),
    p10Mm: mm > 0 ? Number((mm * 0.5).toFixed(2)) : 0,
    p50Mm: mm,
    p90Mm: Number((mm * 1.4).toFixed(2))
  };
}

function makeMockHourlyPoint(params: {
  time: string;
  temperature: number;
  humidity?: number;
  precipitation: number;
  precipProbability?: number;
  airSnowProbPct?: number;
  elevationM?: number;
  weatherCode?: number;
}): HourlyPoint {
  const rh = params.humidity ?? 82;
  const tw = Number(wetBulbStullC(params.temperature, rh).toFixed(1));
  const dp = Number(dewPointMagnus(params.temperature, rh).toFixed(1));
  const elev = params.elevationM ?? 900;
  const isWet = params.precipitation >= 0.05;
  const phase = !isWet ? "none" : tw <= 0.3 ? "snow" : tw <= 1.5 ? "sleet" : "rain";
  const airSnowCm =
    isWet && phase === "snow"
      ? Number((params.precipitation * 1.2).toFixed(1))
      : isWet && phase === "sleet"
        ? Number((params.precipitation * 0.45).toFixed(1))
        : 0;
  const defaultCode = !isWet ? 3 : phase === "snow" ? 73 : 61;

  const refBand: ElevationSnowBand = {
    id: "center",
    labelTr: "Referans İstasyon",
    elevationM: elev,
    tempMeanC: params.temperature,
    wetBulbMeanC: tw,
    precipPhase: phase,
    snowProbPct: params.airSnowProbPct ?? (isWet && phase === "snow" ? 85 : 0),
    airSnowCm,
    groundSnowCm: Number((airSnowCm * 0.8).toFixed(1)),
    roadSnowCm: Number((airSnowCm * 0.6).toFixed(1)),
    maxSnowpackCm: airSnowCm,
    slr: phase === "snow" ? 12 : 0,
    snowQualityTr: phase === "snow" ? "Kuru Kar" : "Yok",
    isReferenceBand: true
  };

  return {
    time: params.time,
    hourLabel: params.time.slice(11, 16),
    dayLabel: "Bugün",
    temperature: params.temperature,
    apparentTemperature: params.temperature - 2,
    wetBulbC: tw,
    humidity: rh,
    dewPoint: dp,
    pressure: 1015,
    rainAccum: 0,
    snowAccum: 0,
    windSpeed: 16,
    windGusts: 28,
    windDirection: 340,
    cloudCover: 88,
    visibilityKm: 10,
    uvIndex: 0,
    precipitation: params.precipitation,
    precipProbability:
      params.precipProbability ?? (params.precipitation >= 0.05 ? 85 : 8),
    precipConsensus: makeDefaultConsensus(params.precipitation),
    precipType: phase === "snow" || phase === "sleet" ? "snow" : isWet ? "rain" : "none",
    precipPhase: phase,
    snowLineElevationM: Math.max(0, elev - 200),
    wetBulbZeroM: Math.max(0, elev),
    airSnowCm,
    airSnowProbPct: params.airSnowProbPct,
    groundSnowCm: Number((airSnowCm * 0.8).toFixed(1)),
    roadSnowCm: Number((airSnowCm * 0.6).toFixed(1)),
    snowpackDepthCm: airSnowCm,
    snowSlr: phase === "snow" ? 12 : 0,
    snowQualityTr: phase === "snow" ? "Kuru Kar" : "Yok",
    elevationSnowBands: [refBand],
    weatherCode: params.weatherCode ?? defaultCode,
    condition: isWet ? (phase === "snow" ? "Kar Yağışlı" : "Yağmurlu") : "Çok Bulutlu",
    isStorm: false,
    stormScore: 5,
    solarElevationDeg: -10,
    daylight: 0,
    cape: 40,
    cin: 0,
    liftedIndex: 3,
    freezingLevelM: params.temperature <= 0 ? elev : elev + 600,
    temp850hPa: -4
  };
}

function makeMockCurrentFromHour0(h0: HourlyPoint, subHourFrac: number): CurrentWeather {
  return {
    time: h0.time,
    temperature: h0.temperature,
    apparentTemperature: h0.apparentTemperature,
    wetBulbC: h0.wetBulbC,
    humidity: h0.humidity,
    dewPoint: h0.dewPoint,
    pressure: h0.pressure,
    pressureDelta3h: -0.6,
    pressureTrend: "sabit",
    pressureTrendDetail: "Basınç dengeli",
    windSpeed: h0.windSpeed,
    windGusts: h0.windGusts,
    windDirection: h0.windDirection,
    beaufort: { scale: 3, label: "Hafif Meltem" },
    cloudCover: h0.cloudCover,
    visibilityKm: h0.visibilityKm,
    uvIndex: 0,
    uvLabel: "Düşük",
    precipitation: h0.precipitation,
    precipProbability: h0.precipProbability,
    precipConsensus: h0.precipConsensus,
    precipType: h0.precipType,
    precipPhase: h0.precipPhase,
    subHourOffsetFrac: subHourFrac,
    snowLineElevationM: h0.snowLineElevationM,
    airSnowCmHr: h0.airSnowCm,
    groundSnowCmHr: h0.groundSnowCm,
    roadSnowCmHr: h0.roadSnowCm,
    snowpackDepthCm: h0.snowpackDepthCm,
    snowSlr: h0.snowSlr,
    snowQualityTr: h0.snowQualityTr,
    weatherCode: h0.weatherCode,
    condition: h0.condition,
    isStorm: false,
    stormScore: 5,
    isDay: false,
    solarElevationDeg: -10,
    daylight: 0,
    sunrise: "07:45",
    sunset: "17:20",
    temp850hPa: h0.temp850hPa
  };
}

describe("RED-03 (Dalga 6A) — Atmosfer Fiziği, Kar/DEK Kalkanı & Kütle Korunumu Stres Testleri", () => {
  // ==========================================================================
  // 1. EKSTREM İRTİFA & SICAKLIK TERMODİNAMİK SONDAJ FUZZING (0 NaN, 0 Infinity)
  // ==========================================================================
  describe("1) Ekstrem İrtifa & Sıcaklık Termodinamik Sondaj Stres ve Fuzzing", () => {
    const extremeProfiles = [
      {
        name: "0 m Karataş Kıyısı (Adana denizel konvektif)",
        elevationM: 0,
        surfaceTempC: 29.5,
        surfaceHumidity: 80,
        mslPressureHpa: 1009,
        freeAtmCoolingCPerKm: 6.9,
        inversionDeltaC: 0,
        subterraneanWarmGhostC: undefined,
        expectLowPressureModified: false,
        allSubFreezingColumn: false,
        baseWindKt: 16,
        topJetWindKt: 58
      },
      {
        name: "1054 m Kayseri (İç Anadolu Platosu)",
        elevationM: 1054,
        surfaceTempC: 19.2,
        surfaceHumidity: 52,
        mslPressureHpa: 1015,
        freeAtmCoolingCPerKm: 6.7,
        inversionDeltaC: 0,
        subterraneanWarmGhostC: 25.0,
        expectLowPressureModified: false,
        allSubFreezingColumn: false,
        baseWindKt: 14,
        topJetWindKt: 62
      },
      {
        name: "1890 m Erzurum (-28°C Sibirya Radyasyon Enverziyonu)",
        elevationM: 1890,
        surfaceTempC: -28.0,
        surfaceHumidity: 86,
        mslPressureHpa: 1034,
        freeAtmCoolingCPerKm: 5.8,
        inversionDeltaC: 12.5,
        inversionDepthM: 450,
        subterraneanWarmGhostC: 4.5,
        expectLowPressureModified: true,
        allSubFreezingColumn: true,
        baseWindKt: 4,
        topJetWindKt: 48
      },
      {
        name: "2102 m Sarıkamış (Kristal Kar Platosu)",
        elevationM: 2102,
        surfaceTempC: -13.5,
        surfaceHumidity: 89,
        mslPressureHpa: 1020,
        freeAtmCoolingCPerKm: 6.4,
        inversionDeltaC: 0,
        subterraneanWarmGhostC: 3.0,
        expectLowPressureModified: true,
        allSubFreezingColumn: true,
        baseWindKt: 15,
        topJetWindKt: 65
      },
      {
        name: "2300 m Başkale (Yüksek Doğu Anadolu Eşiği)",
        elevationM: 2300,
        surfaceTempC: -16.2,
        surfaceHumidity: 76,
        mslPressureHpa: 1018,
        freeAtmCoolingCPerKm: 6.3,
        inversionDeltaC: 2.5,
        inversionDepthM: 300,
        subterraneanWarmGhostC: 5.0,
        expectLowPressureModified: true,
        allSubFreezingColumn: true,
        baseWindKt: 18,
        topJetWindKt: 72
      },
      {
        name: "2640 m Ovit Geçidi (Derin 985 hPa Siklon!)",
        elevationM: 2640,
        surfaceTempC: -6.8,
        surfaceHumidity: 97,
        mslPressureHpa: 985,
        freeAtmCoolingCPerKm: 6.8,
        inversionDeltaC: 0,
        subterraneanWarmGhostC: 7.5,
        expectLowPressureModified: true,
        allSubFreezingColumn: true,
        baseWindKt: 34,
        topJetWindKt: 96
      },
      {
        name: "5137 m Ağrı Dağı Zirve (Ekstrem Alpin Troposfer)",
        elevationM: 5137,
        surfaceTempC: -33.0,
        surfaceHumidity: 68,
        mslPressureHpa: 1014,
        freeAtmCoolingCPerKm: 6.5,
        inversionDeltaC: 0,
        subterraneanWarmGhostC: 12.0,
        expectLowPressureModified: true,
        allSubFreezingColumn: true,
        baseWindKt: 52,
        topJetWindKt: 118
      },
      {
        name: "+47°C Cizre Sıcak Hava Dalgası (380 m Basra Termal Alçağı)",
        elevationM: 380,
        surfaceTempC: 47.0,
        surfaceHumidity: 9,
        mslPressureHpa: 997,
        freeAtmCoolingCPerKm: 8.9,
        inversionDeltaC: 0,
        subterraneanWarmGhostC: 49.0,
        expectLowPressureModified: false,
        allSubFreezingColumn: false,
        baseWindKt: 18,
        topJetWindKt: 54
      }
    ] as const;

    it("8 kanonik ekstrem irtifa/sıcaklık profilinde analyzeConvectiveProfile ve analyzeSounding sıfır NaN/Infinity ve tam fiziksel değişmezlik sağlar", () => {
      for (const p of extremeProfiles) {
        const rawLevels = synthesize11pIsobaricLevels({
          elevationM: p.elevationM,
          surfaceTempC: p.surfaceTempC,
          surfaceRhPct: p.surfaceHumidity,
          mslPressureHpa: p.mslPressureHpa,
          freeAtmCoolingCPerKm: p.freeAtmCoolingCPerKm,
          inversionDeltaC: p.inversionDeltaC,
          subterraneanWarmGhostC: p.subterraneanWarmGhostC,
          baseWindKt: p.baseWindKt,
          topJetWindKt: p.topJetWindKt
        });

        const directRes = analyzeConvectiveProfile({
          surfaceTempC: p.surfaceTempC,
          surfaceHumidity: p.surfaceHumidity,
          surfacePressureHpa: p.mslPressureHpa,
          elevationM: p.elevationM,
          surfaceWindSpeedKt: p.baseWindKt,
          surfaceWindDirection: 220,
          levels: rawLevels
        });

        assertConvectiveThermodynamicInvariants(directRes, {
          label: `direct:${p.name}`,
          elevationM: p.elevationM,
          surfaceTempC: p.surfaceTempC,
          allSubFreezingColumn: p.allSubFreezingColumn
        });

        if (p.expectLowPressureModified) {
          expect(directRes.surfacePressureHpa).toBeLessThan(860);
          expect(directRes.isHighAltitudeModifiedIndex).toBe(true);
          expect(directRes.shearTopPressureHpa).toBeLessThan(500);
        } else {
          expect(directRes.surfacePressureHpa).toBeGreaterThanOrEqual(860);
          expect(directRes.isHighAltitudeModifiedIndex).toBe(false);
        }

        const clean11p = buildElevationAwareSounding11p({
          rawIsobaricLevels: rawLevels,
          cityElevationM: p.elevationM,
          surfaceTempC: p.surfaceTempC,
          surfaceHumidityPct: p.surfaceHumidity,
          mslPressureHpa: p.mslPressureHpa,
          surfaceWindSpeedKt: p.baseWindKt,
          surfaceWindDirectionDeg: 220
        });

        expect(clean11p.length).toBeGreaterThanOrEqual(3);
        expect(clean11p[0].isSurface).toBe(true);
        expect(clean11p[0].aglM).toBe(0);

        const wrappedRes = analyzeSounding(clean11p, {
          surfaceTempC: p.surfaceTempC,
          surfaceHumidity: p.surfaceHumidity,
          surfacePressureHpa: p.mslPressureHpa,
          elevationM: p.elevationM,
          surfaceWindSpeedKt: p.baseWindKt,
          surfaceWindDirection: 220
        });

        expect(wrappedRes).not.toBeNull();
        assertConvectiveThermodynamicInvariants(wrappedRes!, {
          label: `analyzeSounding:${p.name}`,
          elevationM: p.elevationM,
          surfaceTempC: p.surfaceTempC,
          allSubFreezingColumn: p.allSubFreezingColumn
        });

        if (p.expectLowPressureModified) {
          expect(wrappedRes!.surfacePressureHpa).toBeLessThan(860);
          expect(wrappedRes!.isHighAltitudeModifiedIndex).toBe(true);
          expect(wrappedRes!.shearTopPressureHpa).toBeLessThan(500);
        }
      }

      const ovitLevels = synthesize11pIsobaricLevels({
        elevationM: 2640,
        surfaceTempC: -6.8,
        surfaceRhPct: 97,
        mslPressureHpa: 985,
        freeAtmCoolingCPerKm: 6.8,
        baseWindKt: 36,
        topJetWindKt: 98
      });
      const ovitQfeRes = analyzeConvectiveProfile({
        surfaceTempC: -6.8,
        surfaceHumidity: 97,
        surfacePressureHpa: 706.5,
        isStationPressure: true,
        elevationM: 2640,
        levels: ovitLevels
      });
      assertConvectiveThermodynamicInvariants(ovitQfeRes, {
        label: "Ovit-2640m-QFE-985hPa-Cyclone",
        elevationM: 2640,
        surfaceTempC: -6.8,
        allSubFreezingColumn: true
      });
      expect(ovitQfeRes.surfacePressureHpa).toBeCloseTo(706.5, 1);
      expect(ovitQfeRes.isHighAltitudeModifiedIndex).toBe(true);
      expect(ovitQfeRes.shearTopPressureHpa).toBeLessThan(500);
    });

    it("120 rastgele ekstrem sondaj fuzz senaryosunda (0..5137 m, -42..+49°C, kesirli rakım, ters rüzgar/bozuk irtifa) 0 NaN/Infinity ve LFC/LCL/donma kilitlerini korur", () => {
      const rand = createSeededPrng(20261129);

      for (let trial = 0; trial < 120; trial++) {
        const elevationM =
          trial % 6 === 0
            ? 0
            : trial % 6 === 1
              ? 1890.4 + rand() * 800
              : rand() * 5137;
        const surfaceTempC = -42 + rand() * 91;
        const surfaceHumidity = 1 + rand() * 99;
        const mslPressureHpa = 968 + rand() * 78;
        const coolingRate = 4.2 + rand() * 5.2;
        const invDelta = rand() < 0.35 ? -3 + rand() * 14 : 0;

        const levels = synthesize11pIsobaricLevels({
          elevationM,
          surfaceTempC,
          surfaceRhPct: surfaceHumidity,
          mslPressureHpa,
          freeAtmCoolingCPerKm: coolingRate,
          inversionDeltaC: invDelta,
          subterraneanWarmGhostC: 18,
          baseWindKt: rand() * 55,
          topJetWindKt: 25 + rand() * 110,
          windBaseDirDeg: -360 + rand() * 1080,
          windVeerDeg: -190 + rand() * 380
        });

        if (trial % 5 === 0 && levels.length >= 6) {
          levels[5] = { ...levels[5], altitudeM: levels[4].altitudeM - 15 };
        }

        const allSubFreezingAboveSfc =
          surfaceTempC <= 0 &&
          levels
            .filter((lv) => lv.altitudeM >= elevationM - 20)
            .every((lv) => lv.temperature <= 0);

        const res = analyzeConvectiveProfile({
          surfaceTempC,
          surfaceHumidity,
          surfacePressureHpa: mslPressureHpa,
          elevationM,
          surfaceWindSpeedKmh: rand() * 110,
          surfaceWindDirection: -540 + rand() * 1440,
          levels
        });

        assertConvectiveThermodynamicInvariants(res, {
          label: `fuzz-sounding-${trial}`,
          elevationM,
          surfaceTempC,
          allSubFreezingColumn: allSubFreezingAboveSfc
        });

        if (surfaceTempC <= 0) {
          const canonicalFrz = reconcileCanonicalFreezingLevelM({
            surfaceTempC,
            cityElevationM: elevationM,
            soundingAboveGround: res.levels,
            rawFreezingLevelM: 2800
          });
          expect(canonicalFrz).toBe(Math.round(Math.max(0, elevationM)));
        }

        const envGrad = computeEnvironmentalLapseRateCPerM(levels, elevationM);
        expect(Number.isFinite(envGrad)).toBe(true);
        expect(envGrad).toBeGreaterThanOrEqual(-0.0098);
        expect(envGrad).toBeLessThanOrEqual(0.004);
      }
    });
  });

  // ==========================================================================
  // 2. 80 İL TATLISU/BARAJ DEK KALKANI & İLÇE İLÇE KAR SINIRI STRES TESTİ
  // ==========================================================================
  describe("2) 80 İl Tatlısu/Baraj DEK Kalkanı, İlçe Kar Sınırı Monotonluğu, Yüksek Plato FZRA & Kuru Ayaz Kalkanı", () => {
    it("registry.ts içindeki 80 ilin TAMAMINDA tatlısu ve baraj göllerinde (Atatürk, Keban, Karakaya, Beyşehir, Eğirdir, Hirfanlı, Çıldır, Hazar vb.) 36 rüzgar yönünde ve -18°C akışta ASLA heavy_dek veya moderate_dek üretmez", async () => {
      expect(NON_BURSA_PROVINCE_CODES.length).toBe(80);

      const specs: ProvinceSpec[] = await Promise.all(
        NON_BURSA_PROVINCE_CODES.map(async (code) => {
          const spec = await loadProvinceSpec(code);
          expect(spec).not.toBeNull();
          return spec!;
        })
      );

      const explicitHirfanliReservoir: WaterBodySpec = {
        id: "hirfanli_kizilirmak_dam_reservoir",
        labelTr: "Hirfanlı Baraj Gölü (851 m)",
        kind: "fresh_lake",
        mgmMarineStationIds: [],
        sampleCoord: { lat: 39.22, lon: 33.58 },
        useOpenMeteoMarineApi: false,
        surfaceElevationM: 851,
        freezingPointC: 0.0,
        monthlyWaterTempNormalsC: [4.5, 5.0, 7.8, 12.2, 17.0, 21.5, 24.5, 24.8, 20.6, 15.4, 9.8, 6.0],
        subBasinInfluenceWeights: { kilicozu_kirsehir_basin: 0.65 },
        onshoreWindSectorDeg: { fromDeg: 220, toDeg: 340 },
        effectiveFetchKm: 21,
        convectiveInstabilityUpperHpa: 850,
        dekWatchDeltaTC: 13.0,
        dekHeavyDeltaTC: 16.0,
        seaBreezeSpec: {
          activeMonths: [6, 9],
          sectorDeg: { fromDeg: 240, toDeg: 320 },
          maxInlandPenetrationKm: 10,
          maxCoolingAmplitudeC: 1.1
        }
      };

      const verifiedFreshOrSmallInlandBodyIds = new Set<string>();
      let totalEvaluations = 0;

      for (const spec of specs) {
        const nonSeaNonVanBodies = spec.waterBodies.filter((wb) => {
          if (wb.kind === "open_sea" || wb.kind === "inland_sea") return false;
          if (wb.kind === "alkaline_lake" && wb.effectiveFetchKm >= 80) return false;
          return true;
        });

        const bodiesUnderTest =
          spec.provinceCode === "TR-40" && nonSeaNonVanBodies.length === 0
            ? [explicitHirfanliReservoir]
            : nonSeaNonVanBodies;

        for (const wb of bodiesUnderTest) {
          verifiedFreshOrSmallInlandBodyIds.add(wb.id);
        }

        const testCoord =
          bodiesUnderTest.length > 0
            ? bodiesUnderTest[0].sampleCoord
            : { lat: spec.primaryCenter.lat, lon: spec.primaryCenter.lon };
        const testElevM =
          bodiesUnderTest.length > 0
            ? bodiesUnderTest[0].surfaceElevationM
            : spec.primaryCenter.demVerifiedElevationM;

        for (let dirDeg = 0; dirDeg <= 350; dirDeg += 10) {
          totalEvaluations++;

          const seaDek = evaluateSeaEffectSnow({
            lat: testCoord.lat,
            lon: testCoord.lon,
            provinceCode: spec.provinceCode,
            waterBodies: bodiesUnderTest,
            liveWaterTempC: 9.5,
            temp850hPa: -18.0,
            temp700hPa: -27.0,
            surfaceTempC: -2.5,
            windSpeedKmh: 42,
            windDirDeg: dirDeg,
            precipMmHr: 2.8,
            elevationM: testElevM,
            coastalDistanceKm: 2.0,
            month: 1
          });

          expect(seaDek.status).not.toBe("heavy_dek");
          expect(seaDek.status).not.toBe("moderate_dek");

          const wbRegime = evaluateProvinceWaterBodyRegime({
            waterBodies: bodiesUnderTest,
            targetElevationM: testElevM,
            month: 1,
            windDirDeg: dirDeg,
            windSpeedKmh: 42,
            surfaceTempC: -2.5,
            relHumidityPct: 88,
            temp850C: -18.0,
            temp700C: -27.0,
            precipMmHr: 2.8,
            liveWaterTempC: 9.5
          });

          expect(wbRegime.dekStatus).not.toBe("heavy_dek");
          expect(wbRegime.dekStatus).not.toBe("moderate_dek");
          expect(wbRegime.regime).not.toBe("heavy_dek");
          expect(wbRegime.regime).not.toBe("moderate_dek");
        }
      }

      const idDump = [...verifiedFreshOrSmallInlandBodyIds].join(" | ").toLowerCase();
      expect(idDump).toContain("ataturk");
      expect(idDump).toContain("keban");
      expect(idDump).toContain("karakaya");
      expect(idDump).toContain("beysehir");
      expect(idDump).toContain("egirdir");
      expect(idDump).toContain("hirfanli");
      expect(idDump).toContain("cildir");
      expect(idDump).toContain("hazar");
      expect(totalEvaluations).toBe(80 * 36);

      const tr61 = await loadProvinceSpec("TR-61");
      const tr65 = await loadProvinceSpec("TR-65");
      const blackSeaDek = evaluateSeaEffectSnow({
        lat: tr61!.primaryCenter.lat,
        lon: tr61!.primaryCenter.lon,
        provinceCode: "TR-61",
        waterBodies: tr61!.waterBodies,
        liveWaterTempC: 11.0,
        temp850hPa: -12.0,
        surfaceTempC: 0.5,
        windSpeedKmh: 36,
        windDirDeg: 345,
        precipMmHr: 2.5,
        elevationM: 35,
        coastalDistanceKm: 1.5,
        month: 1
      });
      expect(["moderate_dek", "heavy_dek"]).toContain(blackSeaDek.status);

      const vanDek = evaluateSeaEffectSnow({
        lat: tr65!.primaryCenter.lat,
        lon: tr65!.primaryCenter.lon,
        provinceCode: "TR-65",
        waterBodies: tr65!.waterBodies,
        liveWaterTempC: 6.5,
        temp850hPa: -8.0,
        temp700hPa: -17.5,
        surfaceTempC: -1.5,
        windSpeedKmh: 34,
        windDirDeg: 270,
        precipMmHr: 1.8,
        elevationM: 1675,
        coastalDistanceKm: 3.0,
        month: 1
      });
      expect(["moderate_dek", "heavy_dek"]).toContain(vanDek.status);
    });

    it("80 il ve tüm alt-ilçelerinde (0.5..12 mm/sa yağış; -6.5 °C/km normal soğuma VE +4.5 °C/km sıcak kama enverziyonu) 0 <= snowLineM <= freezingLevelM monotonluğunu korur", async () => {
      const specs: ProvinceSpec[] = await Promise.all(
        NON_BURSA_PROVINCE_CODES.map(async (c) => (await loadProvinceSpec(c))!)
      );

      const precipRates = [0.5, 3.2, 12.0] as const;
      let checkedDistrictScenarios = 0;

      for (const spec of specs) {
        const subLocations =
          spec.curatedSubLocations.length > 0
            ? spec.curatedSubLocations
            : [
                {
                  id: `${spec.slug}-center`,
                  name: spec.nameTr,
                  role: "plain" as const,
                  lat: spec.primaryCenter.lat,
                  lon: spec.primaryCenter.lon,
                  elevationM: spec.primaryCenter.demVerifiedElevationM
                }
              ];

        for (const loc of subLocations) {
          const bands = resolveProvinceElevationBandSpecs({
            provinceCode: spec.provinceCode,
            referenceElevationM: loc.elevationM,
            locationName: loc.name
          });
          expect(bands).toHaveLength(4);
          expect(bands[0].elevationM).toBeLessThan(bands[1].elevationM);
          expect(bands[1].elevationM).toBeLessThan(bands[2].elevationM);
          expect(bands[2].elevationM).toBeLessThan(bands[3].elevationM);
          expect(bands.filter((b) => b.isReferenceBand)).toHaveLength(1);

          for (const precipMmHr of precipRates) {
            for (const sfcTempC of [-4.5, 1.4, 4.8]) {
              const normalLevels = synthesize11pIsobaricLevels({
                elevationM: loc.elevationM,
                surfaceTempC: sfcTempC,
                surfaceRhPct: 88,
                mslPressureHpa: 1016,
                freeAtmCoolingCPerKm: 6.5
              });

              const bNormal = solveBourgouinSnowLine({
                elevationM: loc.elevationM,
                surfaceTempC: sfcTempC,
                surfaceRhPct: 88,
                precipMmHr,
                freezingLevelM: null,
                temp850hPa: loc.elevationM < 1350 ? sfcTempC - ((1480 - loc.elevationM) / 1000) * 6.5 : null,
                temp700hPa: sfcTempC - ((3010 - loc.elevationM) / 1000) * 6.5,
                levels: normalLevels,
                lapseRateCPerKm: 6.5
              });

              expect(bNormal.snowLineElevationM).toBeGreaterThanOrEqual(0);
              expect(bNormal.snowLineElevationM).toBeLessThanOrEqual(bNormal.wetBulbZeroM);
              expect(bNormal.wetBulbZeroM).toBeLessThanOrEqual(bNormal.freezingLevelM!);

              const canonFrzNormal = reconcileCanonicalFreezingLevelM({
                surfaceTempC: sfcTempC,
                cityElevationM: loc.elevationM,
                soundingAboveGround: normalLevels,
                rawFreezingLevelM: bNormal.freezingLevelM,
                snowLineM: bNormal.snowLineElevationM,
                lapseRateCPerKm: 6.5
              });
              const orderedNormal = enforceSnowAndFreezingOrder({
                freezingLevelM: canonFrzNormal,
                snowLineM: bNormal.snowLineElevationM,
                wetBulbZeroM: bNormal.wetBulbZeroM,
                surfaceTempC: sfcTempC,
                cityElevationM: loc.elevationM
              });

              expect(orderedNormal.snowLineM!).toBeGreaterThanOrEqual(0);
              expect(orderedNormal.snowLineM!).toBeLessThanOrEqual(orderedNormal.wetBulbZeroM!);
              expect(orderedNormal.wetBulbZeroM!).toBeLessThanOrEqual(orderedNormal.freezingLevelM!);
              if (sfcTempC <= 0) {
                expect(orderedNormal.freezingLevelM).toBe(Math.round(loc.elevationM));
              }

              checkedDistrictScenarios++;
            }

            for (const wedgeSfcTempC of [-3.2, 0.8]) {
              const warmWedgeLevels = synthesize11pIsobaricLevels({
                elevationM: loc.elevationM,
                surfaceTempC: wedgeSfcTempC,
                surfaceRhPct: 92,
                mslPressureHpa: 1018,
                freeAtmCoolingCPerKm: 6.5,
                inversionDeltaC: 2.7,
                inversionDepthM: 600
              });

              const bWedge = solveBourgouinSnowLine({
                elevationM: loc.elevationM,
                surfaceTempC: wedgeSfcTempC,
                surfaceRhPct: 92,
                precipMmHr,
                freezingLevelM: null,
                temp850hPa: 2.5,
                temp700hPa: -6.0,
                levels: warmWedgeLevels,
                lapseRateCPerKm: -4.5
              });

              expect(bWedge.snowLineElevationM).toBeGreaterThanOrEqual(0);
              expect(bWedge.snowLineElevationM).toBeLessThanOrEqual(bWedge.wetBulbZeroM);
              expect(bWedge.wetBulbZeroM).toBeLessThanOrEqual(bWedge.freezingLevelM!);

              const canonFrzWedge = reconcileCanonicalFreezingLevelM({
                surfaceTempC: wedgeSfcTempC,
                cityElevationM: loc.elevationM,
                soundingAboveGround: warmWedgeLevels,
                rawFreezingLevelM: bWedge.freezingLevelM,
                snowLineM: bWedge.snowLineElevationM,
                lapseRateCPerKm: -4.5
              });
              const orderedWedge = enforceSnowAndFreezingOrder({
                freezingLevelM: canonFrzWedge,
                snowLineM: bWedge.snowLineElevationM,
                wetBulbZeroM: bWedge.wetBulbZeroM,
                surfaceTempC: wedgeSfcTempC,
                cityElevationM: loc.elevationM
              });

              expect(orderedWedge.snowLineM!).toBeGreaterThanOrEqual(0);
              expect(orderedWedge.snowLineM!).toBeLessThanOrEqual(orderedWedge.wetBulbZeroM!);
              expect(orderedWedge.wetBulbZeroM!).toBeLessThanOrEqual(orderedWedge.freezingLevelM!);
              checkedDistrictScenarios++;
            }
          }
        }
      }

      expect(checkedDistrictScenarios).toBeGreaterThan(2500);
    });

    it(">= 1450 m yüksek platolarda yeraltı 850 hPa sıcak Shuell hayaleti (+5.5°C) yüzünden sahte freezing_rain üretmez ve 0.00 mm kuru ayazda (PoP < 15%) airSnowProbPct === 0 kilitler", async () => {
      const specs: ProvinceSpec[] = await Promise.all(
        NON_BURSA_PROVINCE_CODES.map(async (c) => (await loadProvinceSpec(c))!)
      );

      const highPlateauTargets: Array<{
        provinceCode: ProvinceSpec["provinceCode"];
        name: string;
        lat: number;
        lon: number;
        elevationM: number;
        waterBodies: readonly WaterBodySpec[];
      }> = [];

      for (const spec of specs) {
        if (spec.primaryCenter.demVerifiedElevationM >= 1450) {
          highPlateauTargets.push({
            provinceCode: spec.provinceCode,
            name: `${spec.nameTr} Merkez`,
            lat: spec.primaryCenter.lat,
            lon: spec.primaryCenter.lon,
            elevationM: spec.primaryCenter.demVerifiedElevationM,
            waterBodies: spec.waterBodies
          });
        }
        for (const sub of spec.curatedSubLocations) {
          if (sub.elevationM >= 1450) {
            highPlateauTargets.push({
              provinceCode: spec.provinceCode,
              name: `${spec.nameTr} - ${sub.name}`,
              lat: sub.lat,
              lon: sub.lon,
              elevationM: sub.elevationM,
              waterBodies: spec.waterBodies
            });
          }
        }
      }

      expect(highPlateauTargets.length).toBeGreaterThanOrEqual(45);

      for (const target of highPlateauTargets) {
        const sfcTempC = -4.8;
        const rhPct = 90;
        const twC = wetBulbStullC(sfcTempC, rhPct);

        const rawWithSubterraneanWarm850 = synthesize11pIsobaricLevels({
          elevationM: target.elevationM,
          surfaceTempC: sfcTempC,
          surfaceRhPct: rhPct,
          mslPressureHpa: 1020,
          freeAtmCoolingCPerKm: 6.4,
          subterraneanWarmGhostC: 5.5
        });

        const cleanSounding = buildElevationAwareSounding11p({
          rawIsobaricLevels: rawWithSubterraneanWarm850,
          cityElevationM: target.elevationM,
          surfaceTempC: sfcTempC,
          surfaceHumidityPct: rhPct,
          mslPressureHpa: 1020
        });

        if (target.elevationM >= 1485) {
          expect(extractIsobaricTempFromSounding(cleanSounding, 850)).toBeNull();
        }
        const upperFreeAtmRefTempC =
          cleanSounding.find(
            (lv) => !lv.isSurface && lv.altitudeM >= target.elevationM + 150
          )?.temperature ?? null;
        expect(upperFreeAtmRefTempC).not.toBeNull();
        expect(upperFreeAtmRefTempC!).toBeLessThan(0);

        for (const precipMmHr of [0.5, 4.2, 12.0]) {
          const bourgouin = solveBourgouinSnowLine({
            elevationM: target.elevationM,
            surfaceTempC: sfcTempC,
            surfaceRhPct: rhPct,
            precipMmHr,
            freezingLevelM: target.elevationM,
            temp850hPa: 5.5,
            temp700hPa: -13.0,
            levels: rawWithSubterraneanWarm850
          });
          expect(bourgouin.columnPhase).toBe("snow");
          expect(bourgouin.columnPhase).not.toBe("freezing_rain");
          expect(bourgouin.snowLineElevationM).toBeLessThanOrEqual(bourgouin.freezingLevelM!);

          const phaseRes = classifyPrecipPhase({
            temperatureC: sfcTempC,
            humidityPct: rhPct,
            precipitationMm: precipMmHr,
            snowfallCm: precipMmHr * 1.1,
            weatherCode: 73,
            temp850hPa: upperFreeAtmRefTempC,
            freezingLevelM: target.elevationM,
            elevationM: target.elevationM
          });
          expect(phaseRes.precipPhase).toBe("snow");
          expect(phaseRes.precipPhase).not.toBe("freezing_rain");

          const wetHours: SnowSimulationHourInput[] = [
            {
              timeIso: "2026-11-29T12:00",
              dateYmd: "2026-11-29",
              leadHour: 0,
              elevationM: target.elevationM,
              lat: target.lat,
              lon: target.lon,
              temp2mC: sfcTempC,
              rh2mPct: rhPct,
              wetBulbC: twC,
              windSpeedKmh: 22,
              windGustsKmh: 36,
              windDirDeg: 20,
              cloudCoverPct: 95,
              solarElevationDeg: 24,
              shortwaveWm2: 95,
              precipMmHr,
              precipP90MmHr: precipMmHr * 1.35,
              precipProbPct: 92,
              rawModelSnowfallCm: precipMmHr * 1.2,
              precipPhase: phaseRes.precipPhase,
              freezingLevelM: target.elevationM,
              temp850hPa: 5.5,
              temp700hPa: -13.0,
              capeJkg: 20,
              seaSurfaceTempC: null,
              soundingLevels: rawWithSubterraneanWarm850
            }
          ];

          const simOut = simulateCoupledSnowTimeline({
            provinceCode: target.provinceCode,
            locationName: target.name,
            waterBodies: target.waterBodies.filter(
              (wb) => wb.kind === "open_sea" || wb.kind === "inland_sea"
            ),
            hours: wetHours
          });

          expect(simOut[0].refinedPhase).toBe("snow");
          expect(simOut[0].potentialPhase).not.toBe("freezing_rain");
          expect(simOut[0].snowLineElevationM).toBeGreaterThanOrEqual(0);
          expect(simOut[0].snowLineElevationM).toBeLessThanOrEqual(simOut[0].freezingLevelM!);
        }
      }

      for (const [code, hypso] of Object.entries(TR81_HYPSOMETRIC_PROFILES)) {
        const elevM = hypso.bands[1].elevationM;
        for (const popPct of [0, 7, 14]) {
          const tempC = -9.5;
          const rhPct = 68;
          const twC = wetBulbStullC(tempC, rhPct);
          const bDry = solveBourgouinSnowLine({
            elevationM: elevM,
            surfaceTempC: tempC,
            surfaceRhPct: rhPct,
            precipMmHr: 0,
            freezingLevelM: elevM,
            temp850hPa: -12,
            temp700hPa: -19
          });

          const diagDry = diagnoseFallingSnowAtPoint({
            tempC,
            rhPct,
            wetBulbC: twC,
            precipMmHr: 0.0,
            precipProbPct: popPct,
            rawModelSnowfallCm: 1.8,
            bourgouin: bDry,
            basePhase: "snow",
            ensembleTempMembersC: [-12, -11, -10, -9.5, -9, -8.5, -8, -7.5]
          });

          expect(diagDry.refinedPhase).toBe("none");
          expect(diagDry.airSnowCm).toBe(0);
          expect(diagDry.airSnowSweMm).toBe(0);
          expect(diagDry.airSnowProbPct).toBe(0);

          const dryHours: SnowSimulationHourInput[] = [
            {
              timeIso: "2026-11-29T05:00",
              dateYmd: "2026-11-29",
              leadHour: 0,
              elevationM: elevM,
              lat: 39.0,
              lon: 35.0,
              temp2mC: tempC,
              rh2mPct: rhPct,
              wetBulbC: twC,
              windSpeedKmh: 8,
              windGustsKmh: 14,
              windDirDeg: 45,
              cloudCoverPct: 12,
              solarElevationDeg: -18,
              shortwaveWm2: 0,
              precipMmHr: 0.0,
              precipP90MmHr: 0.0,
              precipProbPct: popPct,
              rawModelSnowfallCm: 1.8,
              precipPhase: "none",
              freezingLevelM: elevM,
              temp850hPa: -12,
              temp700hPa: -19,
              capeJkg: 0,
              seaSurfaceTempC: null
            }
          ];

          const simDry = simulateCoupledSnowTimeline({
            provinceCode: code as ProvinceSpec["provinceCode"],
            locationName: hypso.provinceName,
            waterBodies: [],
            hours: dryHours
          });

          expect(simDry[0].airSnowProbPct).toBe(0);
          expect(simDry[0].airSnowCm).toBe(0);
          expect(simDry[0].groundSnowCm).toBe(0);
          expect(simDry[0].roadSnowCm).toBe(0);
          expect(simDry[0].refinedPhase).toBe("none");
          for (const band of simDry[0].elevationBands) {
            expect(band.snowProbPct).toBe(0);
            expect(band.airSnowCm).toBe(0);
          }
        }
      }

      const mockDryNominalH0 = makeMockHourlyPoint({
        time: "2026-11-29T06:00",
        temperature: -7.5,
        humidity: 72,
        precipitation: 0.0,
        precipProbability: 12,
        airSnowProbPct: 48,
        elevationM: 1054
      });
      const dummyRadar: LightningProximityRadar = {
        updatedAtIso: "2026-11-29T06:00:00Z",
        radarBacked: false,
        metarConfirmedTs: false,
        safetyLevel: "safe",
        safetyTitleTr: "Güvenli",
        safetyDetailTr: "Yıldırım sinyali yok",
        nearestCellKm: null,
        nearestBearingTr: null,
        approachingEtaMin: null,
        currentFlashesPerMin: 0,
        currentLpiJkg: 0,
        currentCgFractionPct: 0,
        isThundersnowNow: false,
        rings: [
          { ringKm: 15, labelTr: "0-15 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
          { ringKm: 40, labelTr: "15-40 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" },
          { ringKm: 100, labelTr: "40-100 km", activeCellCount: 0, maxDbz: 0, estFlashesPerMin: 0, probabilityPct: 0, status: "clear" }
        ],
        cells: []
      };
      const canonDry = buildCanonicalNowPoint({
        nominalHour0: mockDryNominalH0,
        sim0: undefined,
        curTimeIso: "2026-11-29T06:15",
        subHourFrac: 0.25,
        temperature: -7.5,
        apparentTemperature: -11.2,
        dewPoint: -11.6,
        humidity: 72,
        pressure: 1024,
        pressureDelta3h: 0.4,
        windSpeed: 9,
        windGusts: 15,
        windDirection: 30,
        cloudCover: 15,
        visibilityKm: 20,
        uvIndex: 0,
        precipitation: 0.0,
        precipConsensus: makeDefaultConsensus(0),
        rawCurWeatherCode: 1,
        curSolarElev: -8,
        reconciledNowLt: { nowProbPct: 0, hour0ProbPct: 0, nowFlashesPerMin: 0, hour0FlashesPerMin: 0, regime: "clear_radar_suppressed" },
        lightningRadar: dummyRadar,
        hour0StormCtx: undefined
      });
      expect(canonDry.hour0?.airSnowProbPct).toBe(0);
      expect(canonDry.current.precipitation).toBe(0);
      expect(canonDry.current.airSnowCmHr).toBe(0);
    });
  });

  // ==========================================================================
  // 3. 4 ÇEYREK SAAT (:00, :15, :30, :45) minutely15 <-> hourly[0..6] <-> daily[0] KÜTLE KORUNUMU FUZZING
  // ==========================================================================
  describe("3) 4 Çeyrek Saat (:00, :15, :30, :45) minutely15 <-> hourly[0..6] <-> daily[0] Kütle Korunumu Fuzzing", () => {
    const quarterOffsets = [
      { minute: 0, frac: 0.0, label: ":00" },
      { minute: 15, frac: 0.25, label: ":15" },
      { minute: 30, frac: 0.5, label: ":30" },
      { minute: 45, frac: 0.75, label: ":45" }
    ] as const;

    function dtPad(n: number): string {
      return String(n).padStart(2, "0");
    }

    function build24hSeriesAndMinutely15(params: {
      anchorDateYmd: string;
      startHour: number;
      startMinute: number;
      hourlyPrecips0To6: readonly [number, number, number, number, number, number, number];
      slotWeightPattern: readonly [number, number, number, number];
      temperatureC?: number;
      useHmLabelsOnly?: boolean;
      slotCount?: number;
      anchorSlotsAtHourStart?: boolean;
    }): {
      hourly: HourlyPoint[];
      minutely15: Minutely15Point[];
      nominalHour0: HourlyPoint;
      current: CurrentWeather;
    } {
      const temp = params.temperatureC ?? -2.0;
      const hourly: HourlyPoint[] = [];
      const anchorUtcMs = Date.UTC(
        Number(params.anchorDateYmd.slice(0, 4)),
        Number(params.anchorDateYmd.slice(5, 7)) - 1,
        Number(params.anchorDateYmd.slice(8, 10)),
        params.startHour,
        0,
        0
      );

      for (let h = 0; h < 24; h++) {
        const dt = new Date(anchorUtcMs + h * 3600_000);
        const y = dt.getUTCFullYear();
        const m = dtPad(dt.getUTCMonth() + 1);
        const d = dtPad(dt.getUTCDate());
        const hh = dtPad(dt.getUTCHours());
        const iso = `${y}-${m}-${d}T${hh}:00`;
        const pMm = h <= 6 ? params.hourlyPrecips0To6[h] : 0;
        hourly.push(
          makeMockHourlyPoint({
            time: iso,
            temperature: temp,
            precipitation: pMm,
            precipProbability: pMm >= 0.05 ? 88 : 10,
            airSnowProbPct: pMm >= 0.05 && temp <= 0.5 ? 90 : 35
          })
        );
      }

      const slotCount = params.slotCount ?? 24;
      const minutely15: Minutely15Point[] = [];
      const effSlotStartMin = params.anchorSlotsAtHourStart ? 0 : params.startMinute;
      const firstSlotMs = anchorUtcMs + effSlotStartMin * 60_000;

      for (let j = 0; j < slotCount; j++) {
        const sDt = new Date(firstSlotMs + j * 15 * 60_000);
        const y = sDt.getUTCFullYear();
        const m = dtPad(sDt.getUTCMonth() + 1);
        const d = dtPad(sDt.getUTCDate());
        const hh = dtPad(sDt.getUTCHours());
        const mm = dtPad(sDt.getUTCMinutes());
        const hm = `${hh}:${mm}`;
        const timeField = params.useHmLabelsOnly ? hm : `${y}-${m}-${d}T${hm}`;

        const qIdx = Math.floor(sDt.getUTCMinutes() / 15) % 4;
        const hOffset = Math.floor((effSlotStartMin + j * 15) / 60);
        const parentMm = hOffset <= 6 ? params.hourlyPrecips0To6[hOffset] : 0;
        const wSum =
          params.slotWeightPattern[0] +
          params.slotWeightPattern[1] +
          params.slotWeightPattern[2] +
          params.slotWeightPattern[3];
        const rawSlotMm =
          parentMm > 0 && wSum > 0
            ? Number(((parentMm * params.slotWeightPattern[qIdx]) / wSum).toFixed(2))
            : 0;

        minutely15.push({
          time: timeField,
          label: hm,
          temperature: temp,
          precipitation: rawSlotMm,
          rain: temp > 1 ? rawSlotMm : 0,
          snowfall: temp <= 0.5 ? Number((rawSlotMm * 1.2).toFixed(2)) : 0,
          windGusts: 28,
          cape: 25,
          lightningPotential: 0,
          weatherCode: rawSlotMm > 0 ? (temp <= 0.5 ? 73 : 61) : 3,
          precipPhase: rawSlotMm > 0 ? (temp <= 0.5 ? "snow" : "rain") : "none"
        });
      }

      const nominalHour0 = { ...hourly[0] };
      const current = makeMockCurrentFromHour0(hourly[0], params.startMinute / 60);

      return { hourly, minutely15, nominalHour0, current };
    }

    it("0.03 mm çiseleme altı, 0.15 mm hafif yağış, 14.7 mm konvektif sağanak ve virgaVetoed=true darbelerinde 4 çeyrek saat ofseti (0, 0.25, 0.50, 0.75) boyunca 0.00 mm kalıntı hatası ve sıfır virga sızıntısı sağlar", () => {
      for (const q of quarterOffsets) {
        for (const anchorAtZero of [false, true]) {
          const pulseVector: readonly [number, number, number, number, number, number, number] = [
            0.03,
            0.15,
            14.7,
            0.03,
            6.35,
            0.15,
            14.7
          ];

          const { hourly, minutely15, nominalHour0, current } = build24hSeriesAndMinutely15({
            anchorDateYmd: "2026-11-29",
            startHour: 14,
            startMinute: q.minute,
            hourlyPrecips0To6: pulseVector,
            slotWeightPattern: [1, 1, 1, 1],
            temperatureC: 3.2,
            slotCount: 28,
            anchorSlotsAtHourStart: anchorAtZero
          });

          const virgaSet = new Set<number>([4]);
          const reconciled = reconcileMinutely15AndHourlyMass({
            minutely15,
            hourly,
            subHourOffsetFrac: q.frac,
            nominalHour0,
            current,
            radarConfirmedWet: false,
            virgaVetoed: virgaSet,
            stepMm: 0.01
          });

          expect(reconciled.maxAbsMassResidualMm).toBe(0);
          expect(reconciled.current?.precipitation).toBe(reconciled.hourly[0].precipitation);
          expect(reconciled.hourly[0].precipitation).toBe(reconciled.hourly0DisplayMm);

          expect(reconciled.hourly[0].precipitation).toBe(0);
          expect(reconciled.nominalHour0?.precipitation).toBe(0);
          expect(reconciled.hourly[3].precipitation).toBe(0);

          expect(reconciled.hourly[1].precipitation).toBe(0.15);
          expect(reconciled.hourly[5].precipitation).toBe(0.15);
          expect(reconciled.hourly[2].precipitation).toBe(14.7);

          expect(reconciled.hourly[4].precipitation).toBe(0);
          expect(reconciled.hourly[4].airSnowProbPct).toBe(0);
          expect(reconciled.hourly[4].precipPhase).toBe("none");
          expect(reconciled.hourly[4].weatherCode).toBeLessThan(51);

          for (const audit of reconciled.audits) {
            if (audit.slotCount === 4 && audit.hourIndex >= 1) {
              const bucket = reconciled.grouping.buckets[audit.hourIndex];
              const sum4 = Number(
                bucket.slotIndices
                  .reduce((acc, idx) => acc + reconciled.minutely15[idx].precipitation, 0)
                  .toFixed(2)
              );
              expect(sum4).toBe(reconciled.hourly[audit.hourIndex].precipitation);
              expect(audit.massResidualMm).toBe(0);
            }
            if (audit.virgaVetoed) {
              const bucket = reconciled.grouping.buckets[audit.hourIndex];
              for (const j of bucket.slotIndices) {
                expect(reconciled.minutely15[j].precipitation).toBe(0);
                expect(reconciled.minutely15[j].rain).toBe(0);
                expect(reconciled.minutely15[j].snowfall).toBe(0);
                expect(reconciled.minutely15[j].precipPhase).toBe("none");
              }
            }
          }
        }

        const winterStorm = build24hSeriesAndMinutely15({
          anchorDateYmd: "2026-11-29",
          startHour: 14,
          startMinute: q.minute,
          hourlyPrecips0To6: [14.7, 14.7, 0.15, 4.8, 2.2, 0.6, 1.5],
          slotWeightPattern: [2, 5, 3, 1],
          temperatureC: -3.5
        });

        const allVirga = reconcileMinutely15AndHourlyMass({
          minutely15: winterStorm.minutely15,
          hourly: winterStorm.hourly,
          subHourOffsetFrac: q.frac,
          nominalHour0: winterStorm.nominalHour0,
          current: winterStorm.current,
          radarConfirmedWet: true,
          virgaVetoed: true,
          stepMm: 0.01
        });

        expect(allVirga.maxAbsMassResidualMm).toBe(0);
        expect(allVirga.hourly0DisplayMm).toBe(0);
        expect(allVirga.nominalFullHour0Mm).toBe(0);
        expect(allVirga.current?.precipitation).toBe(0);
        expect(allVirga.current?.airSnowCmHr).toBe(0);

        for (let k = 0; k <= 6; k++) {
          expect(allVirga.hourly[k].precipitation).toBe(0);
          expect(allVirga.hourly[k].airSnowCm).toBe(0);
          expect(allVirga.hourly[k].groundSnowCm).toBe(0);
          expect(allVirga.hourly[k].roadSnowCm).toBe(0);
          expect(allVirga.hourly[k].airSnowProbPct).toBe(0);
          expect(allVirga.hourly[k].precipPhase).toBe("none");
          const refBand = allVirga.hourly[k].elevationSnowBands?.find((b) => b.isReferenceBand);
          expect(refBand?.snowProbPct).toBe(0);
          expect(refBand?.airSnowCm).toBe(0);
        }

        for (const slot of allVirga.minutely15) {
          expect(slot.precipitation).toBe(0);
          expect(slot.rain).toBe(0);
          expect(slot.snowfall).toBe(0);
          expect(slot.precipPhase).toBe("none");
        }
      }
    });

    it("250 tur deterministik Monte-Carlo kütle korunumu fuzzing: minutely15 <-> hourly[0..6] <-> daily[0] arasında 0.00 mm kalıntı hatası ve sıfır H1->H0 çift sayım kanıtlar", () => {
      const rand = createSeededPrng(0x52454433);
      const pulseCatalog = [0, 0.02, 0.03, 0.05, 0.15, 0.27, 0.83, 2.45, 7.19, 14.7, 23.63];

      for (let trial = 0; trial < 250; trial++) {
        const q = quarterOffsets[trial % 4];
        const stepMm = trial % 5 === 0 ? 0.1 : 0.01;
        const decimals = stepMm === 0.1 ? 1 : 2;
        const strategy = trial % 3 === 0 ? "confidence-blend" : "envelope-max";
        const useHmOnly = trial % 2 === 1;
        const anchorAtZero = trial % 4 >= 2 && !useHmOnly;
        const startHour = trial % 7 === 0 ? 23 : 10 + (trial % 12);

        const hVec: [number, number, number, number, number, number, number] = [
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)],
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)],
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)],
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)],
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)],
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)],
          pulseCatalog[Math.floor(rand() * pulseCatalog.length)]
        ];

        if (trial < 4) {
          hVec[0] = 0.0;
          hVec[1] = 14.7;
        }

        const weights4: [number, number, number, number] = [
          rand() * 5,
          rand() * 5,
          rand() * 5,
          rand() * 5
        ];

        const { hourly, minutely15, nominalHour0, current } = build24hSeriesAndMinutely15({
          anchorDateYmd: "2026-11-29",
          startHour,
          startMinute: q.minute,
          hourlyPrecips0To6: hVec,
          slotWeightPattern: weights4,
          temperatureC: rand() < 0.5 ? -3.0 : 9.5,
          useHmLabelsOnly: useHmOnly,
          slotCount: 24,
          anchorSlotsAtHourStart: anchorAtZero
        });

        for (let j = 0; j < minutely15.length; j++) {
          if (rand() < 0.25) {
            minutely15[j].precipitation = Number((rand() * 4.4).toFixed(2));
          }
        }
        const virgaFlags = Array.from({ length: 7 }, () => rand() < 0.22);
        if (trial < 4) {
          virgaFlags[0] = false;
          virgaFlags[1] = false;
        }
        const radarWet = rand() < 0.5;

        const rec = reconcileMinutely15AndHourlyMass({
          minutely15,
          hourly,
          subHourOffsetFrac: q.frac,
          nominalHour0,
          current,
          radarConfirmedWet: radarWet,
          virgaVetoed: virgaFlags,
          reconciliationStrategy: strategy,
          radarConfidenceWeight: 0.2 + rand() * 0.7,
          stepMm
        });

        assertZeroNanAndInfinityDeep(rec.minutely15, `fuzz-min15-${trial}`);
        assertZeroNanAndInfinityDeep(rec.hourly, `fuzz-hourly-${trial}`);
        assertZeroNanAndInfinityDeep(rec.audits, `fuzz-audits-${trial}`);

        expect(rec.maxAbsMassResidualMm).toBe(0);
        expect(rec.current?.precipitation).toBe(rec.hourly[0].precipitation);
        expect(rec.hourly[0].precipitation).toBe(rec.hourly0DisplayMm);

        for (let k = 0; k < rec.grouping.buckets.length; k++) {
          const b = rec.grouping.buckets[k];
          const audit = rec.audits[k];
          expect(audit.massResidualMm).toBe(0);

          if (virgaFlags[k]) {
            expect(rec.hourly[k].precipitation).toBe(0);
            expect(rec.hourly[k].airSnowProbPct).toBe(0);
            expect(rec.hourly[k].airSnowCm).toBe(0);
            for (const j of b.slotIndices) {
              expect(rec.minutely15[j].precipitation).toBe(0);
              expect(rec.minutely15[j].snowfall).toBe(0);
              expect(rec.minutely15[j].rain).toBe(0);
              expect(rec.minutely15[j].precipPhase).toBe("none");
            }
          } else if (k >= 1 && b.isFullHourBucket) {
            const slotSum = Number(
              b.slotIndices
                .reduce((acc, idx) => acc + rec.minutely15[idx].precipitation, 0)
                .toFixed(decimals)
            );
            expect(slotSum).toBe(rec.hourly[k].precipitation);
          } else if (k === 0 && b.remainingSlotCount > 0) {
            const remSum = Number(
              b.remainingSlotIndices
                .reduce((acc, idx) => acc + rec.minutely15[idx].precipitation, 0)
                .toFixed(decimals)
            );
            expect(remSum).toBe(rec.remainingHour0MassMm);
            if (b.elapsedSlotIndices.length > 0 && rec.hourly0DisplayMm > 0) {
              const rawExpectedElapsed = (1 - b.remainingSlotCount / 4) * hVec[0];
              const quantizedExpectedEl = Number(
                (Math.round(rawExpectedElapsed / stepMm) * stepMm).toFixed(decimals)
              );
              const elSum = Number(
                b.elapsedSlotIndices
                  .reduce((acc, idx) => acc + rec.minutely15[idx].precipitation, 0)
                  .toFixed(decimals)
              );
              expect(elSum).toBe(quantizedExpectedEl);
            }
          }
        }

        if (trial < 4 && !radarWet) {
          expect(rec.nominalFullHour0Mm).toBe(0);
          expect(rec.nominalHour0?.precipitation).toBe(0);
          expect(rec.hourly[1].precipitation).toBe(14.7);
        }

        const day0Ymd = rec.hourly[0].time.slice(0, 10);
        const day0Hours = rec.hourly
          .map((pt, idx) => (idx === 0 && rec.nominalHour0 ? rec.nominalHour0 : pt))
          .filter((pt) => pt.time.slice(0, 10) === day0Ymd);

        expect(day0Hours.length).toBeGreaterThanOrEqual(1);
        const sumTodayHourlyMm = Number(
          day0Hours.reduce((acc, pt) => acc + pt.precipitation, 0).toFixed(2)
        );

        const day0Reconciled = reconcileNationalDay0PrecipAndHours({
          targetLat: 39.92,
          targetLon: 32.85,
          targetElevationM: 891,
          provinceCode: "TR-06",
          matchedDayHours: day0Hours.length,
          localHour: startHour,
          localMinute: q.minute,
          sumTodayHourlyMm,
          hourlyMinTempC: Math.min(...day0Hours.map((h) => h.temperature)),
          hourlyMaxTempC: Math.max(...day0Hours.map((h) => h.temperature))
        });

        expect(day0Reconciled.hasValidDay0Hours).toBe(true);
        expect(day0Reconciled.reconciledPrecipExactMm).toBeCloseTo(sumTodayHourlyMm, 2);
        expect(day0Reconciled.reconciledPrecipMm).toBe(Number(sumTodayHourlyMm.toFixed(1)));
      }

      for (const target of [0, 0.03, 0.15, 1.01, 14.7, 99.99]) {
        const app4 = apportionMassHamilton([0, 0, 0, 0], target, 0.01);
        const sum4 = Number(app4.reduce((a, b) => a + b, 0).toFixed(2));
        expect(sum4).toBe(target);

        const groupedCheck = groupMinutely15ByHourlyBuckets([], []);
        expect(groupedCheck.unmatchedSlotIndices).toHaveLength(0);
      }
    });
  });

  it("Bursa (TR-16) dağ-ardı ve tatlısu göl ilçelerinde de 36 rüzgar yönünde sahte Marmara DEK sızıntısı üretmez", () => {
    const inlandBursaDistricts: Array<{
      name: string;
      district: string;
      lat: number;
      lon: number;
      elev: number;
    }> = [
      { name: "İznik", district: "İznik", lat: 40.429, lon: 29.721, elev: 88 },
      { name: "Orhaneli", district: "Orhaneli", lat: 39.903, lon: 28.991, elev: 495 },
      { name: "Keles", district: "Keles", lat: 39.914, lon: 29.229, elev: 1060 },
      { name: "Büyükorhan", district: "Büyükorhan", lat: 39.772, lon: 28.894, elev: 820 },
      { name: "Harmancık", district: "Harmancık", lat: 39.677, lon: 29.153, elev: 690 },
      { name: "İnegöl", district: "İnegöl", lat: 40.078, lon: 29.513, elev: 295 }
    ];

    for (const d of inlandBursaDistricts) {
      for (let dirDeg = 0; dirDeg <= 350; dirDeg += 10) {
        const res = evaluateSeaEffectSnow({
          lat: d.lat,
          lon: d.lon,
          provinceCode: "TR-16",
          locationName: d.name,
          districtName: d.district,
          elevationM: d.elev,
          marmaraSstC: 11.5,
          temp850hPa: -18.0,
          temp700hPa: -26.0,
          surfaceTempC: -2.0,
          windSpeedKmh: 38,
          windDirDeg: dirDeg,
          precipMmHr: 2.0,
          month: 1
        });
        expect(res.status).toBe("none");
      }
    }
  });
});
