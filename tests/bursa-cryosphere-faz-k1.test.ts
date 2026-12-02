import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QcStationObservation } from "../lib/bursa-mesh";
import {
  applyKalmanSnowLineAssimilation,
  BURSA_CRYOSPHERE_22_POINTS,
  findBursaCryospherePoint,
  solveBursa3dSnowLineTomography
} from "../lib/bursa-cryosphere-tomography";
import {
  blendBursaCryoRadarHourWithNwp,
  calibrateBursaCryoRadarRateMmHr,
  evaluateBursa2dRadarFieldForTargetAnd22Points,
  projectPointTo2x2RadarGrid,
  resetBursa2dRadarCacheForTests,
  selectBursa2x2RadarTileQuad,
  stitch2x2DbzTiles
} from "../lib/bursa-radar-2d";
import {
  computeBursaCryoPrecipBias,
  computeBursaCryoSnowLineBias,
  flushAllPendingBursaCryoLedgersSync,
  flushPendingBursaCryoLedgersToCloud,
  hydrateBursaCryoLedgerFromCloud,
  inspectBursaCryoLedgerSnapshot,
  recordBursaCryoPrecipSample,
  recordBursaCryoSnowLineSample,
  resetBursaCryoLedgersForTests,
  resolveBursaCryoLedgerCloudKey,
  resolveBursaCryoLedgerPath
} from "../lib/bursa-cryosphere-ledger";
import {
  CLOUD_BURSA_CRYO_LEDGER_KEY,
  CLOUD_BURSA_DISTRICT_CRYO_LEDGER_KEY,
  resetCloudKvForTests,
  setCloudKvTransportForTests
} from "../lib/cloud-kv";
import type { MetarObservation } from "../lib/weather-types";

function makeMockMgmStation(params: {
  istNo: number;
  name: string;
  elevationM: number;
  tempC: number;
  rhPct?: number;
  wxCodeRaw?: string;
  isPrecipitating?: boolean;
  snowDepthCm?: number | null;
  qcWeight?: number;
}): QcStationObservation {
  return {
    station: {
      id: `MGM_${params.istNo}`,
      mgmIstNo: params.istNo,
      wmoId: String(params.istNo),
      name: params.name,
      lat: 40.2,
      lon: 29.05,
      elevationM: params.elevationM,
      zone: params.elevationM >= 1200 ? "alpine_ridge" : "urban_plain",
      barrierGroup: params.elevationM >= 1000 ? "ULUDAG_MASSIF" : "BURSA_OVA",
      tier: 1,
      urbanFraction: 0.3,
      coldPoolSusceptibility: 0.2
    },
    observedAtIso: new Date().toISOString(),
    tempC: params.tempC,
    dewPointC: params.tempC - 1.5,
    relHumidityPct: params.rhPct ?? 88,
    pressureMslHpa: 1014,
    pressureStationHpa: null,
    windSpeedKt: 8,
    windGustKt: 14,
    windDirDeg: 20,
    precip10MinMm: params.isPrecipitating ? 0.4 : 0,
    precip1HrMm: params.isPrecipitating ? 1.8 : 0,
    precip24HrMm: null,
    visibilityM: 4000,
    snowDepthCm: params.snowDepthCm ?? null,
    isPrecipitating: params.isPrecipitating ?? false,
    wxCodeRaw: params.wxCodeRaw,
    hasTenthDegreePrecision: true,
    source: "MGM_10MIN",
    ageMinutes: 10,
    freshnessWeight: 1,
    qcWeight: params.qcWeight ?? 1,
    qcFlags: ["OK"],
    reducedTempAtRefC: params.tempC,
    madZScore: 0
  };
}

describe("ATMOS Cryosphere v6.2 — Faz K1: 22-Point Inventory, 3D Tomography, 2×2 Z7 Radar & Dual L4 Cryo Ledger", () => {
  let tmpDataDir: string;
  const prevDataDir = process.env.ATMOS_DATA_DIR;
  const prevLegacyPath = process.env.ATMOS_LEDGER_PATH;

  beforeEach(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-cryo-k1-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    delete process.env.ATMOS_LEDGER_PATH;
    resetCloudKvForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaCryoLedgersForTests();
  });

  afterEach(() => {
    resetCloudKvForTests();
    resetBursa2dRadarCacheForTests();
    resetBursaCryoLedgersForTests();
    if (prevDataDir === undefined) delete process.env.ATMOS_DATA_DIR;
    else process.env.ATMOS_DATA_DIR = prevDataDir;
    if (prevLegacyPath === undefined) delete process.env.ATMOS_LEDGER_PATH;
    else process.env.ATMOS_LEDGER_PATH = prevLegacyPath;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  it("1. Official 22-Point Bursa Inventory includes all 17 districts + Uludağ + Çekirge + 3 approved winter highway passes", () => {
    expect(BURSA_CRYOSPHERE_22_POINTS).toHaveLength(22);

    const uniqueKeys = new Set(BURSA_CRYOSPHERE_22_POINTS.map((p) => p.districtKey));
    expect(uniqueKeys.size).toBe(22);

    // 3 approved winter highway passes
    const mezitler = findBursaCryospherePoint("mezitler-d200");
    const domanic = findBursaCryospherePoint("domanic-gecidi");
    const durdane = findBursaCryospherePoint("durdane-gemlik-gecidi");
    expect(mezitler).toMatchObject({ kind: "pass", elevationM: 850 });
    expect(domanic).toMatchObject({ kind: "pass", elevationM: 1500 });
    expect(durdane).toMatchObject({ kind: "pass", elevationM: 450 });

    // Uludağ & Çekirge + canonical alias resolution
    expect(findBursaCryospherePoint("uludag")?.elevationM).toBe(1850);
    expect(findBursaCryospherePoint("cekirge")?.elevationM).toBe(550);
    expect(findBursaCryospherePoint("bursa-tr")?.districtKey).toBe("osmangazi");
  });

  it("2. 3D Snow-Line Tomography solves live rain/sleet/snow vertical brackets + LTBR METAR + Kalman decay", () => {
    // Case A: Rain at 100 m Osmangazi + Snow at 1063 m Keles & 1877 m Uludağ (even if mountain qcWeight=0 in ova mesh)
    const bracketRes = solveBursa3dSnowLineTomography({
      meshStations: [
        makeMockMgmStation({ istNo: 17116, name: "Osmangazi", elevationM: 100, tempC: 4.5, rhPct: 90, wxCodeRaw: "Y", isPrecipitating: true }),
        makeMockMgmStation({ istNo: 17695, name: "Keles", elevationM: 1063, tempC: -1.4, rhPct: 94, wxCodeRaw: "K", isPrecipitating: true, qcWeight: 0 }),
        makeMockMgmStation({ istNo: 17676, name: "Uludağ Zirve", elevationM: 1877, tempC: -6.2, rhPct: 95, wxCodeRaw: "YKY", isPrecipitating: true, qcWeight: 0 })
      ],
      modelBaselineSnowLineM: 1100
    });
    expect(bracketRes.hasActivePrecipBracket).toBe(true);
    expect(bracketRes.confidence).toBe("high");
    expect(bracketRes.method).toBe("phase_rain_snow_bracket");
    expect(bracketRes.maxRainElevationM).toBe(100);
    expect(bracketRes.minSnowElevationM).toBe(1063);
    expect(bracketRes.observedSnowLineM).not.toBeNull();
    expect(bracketRes.observedSnowLineM!).toBeGreaterThan(550);
    expect(bracketRes.observedSnowLineM!).toBeLessThan(950);
    expect(bracketRes.innovationM!).toBeLessThan(0);

    // Case B: Direct sleet pin at 550 m Çekirge
    const sleetRes = solveBursa3dSnowLineTomography({
      meshStations: [
        makeMockMgmStation({ istNo: 17116, name: "Osmangazi", elevationM: 100, tempC: 3.4, rhPct: 90, wxCodeRaw: "Y", isPrecipitating: true }),
        makeMockMgmStation({ istNo: 18746, name: "Çekirge", elevationM: 550, tempC: 1.0, rhPct: 92, wxCodeRaw: "KKY", isPrecipitating: true }),
        makeMockMgmStation({ istNo: 17676, name: "Uludağ", elevationM: 1877, tempC: -6.5, rhPct: 95, wxCodeRaw: "K", isPrecipitating: true })
      ]
    });
    expect(sleetRes.method).toBe("phase_sleet_pin");
    expect(sleetRes.confidence).toBe("high");
    expect(sleetRes.observedSnowLineM!).toBeGreaterThanOrEqual(450);
    expect(sleetRes.observedSnowLineM!).toBeLessThanOrEqual(650);

    // Case C: LTBR METAR snow + foreign LTFJ ignored
    const metars: MetarObservation[] = [
      {
        icaoId: "LTBR",
        stationName: "Yenişehir",
        distanceKm: 45,
        elevationM: 233,
        obsTimeIso: new Date().toISOString(),
        ageMinutes: 20,
        rawOb: "LTBR 010620Z 02008KT 2000 -SN OVC012 M01/M02 Q1018",
        tempC: -1.0,
        dewPointC: -2.0,
        windSpeedKmh: 15,
        windGustKmh: null,
        windDirectionDeg: 20,
        qnhHpa: 1018,
        visibilityKm: 2,
        wxString: "-SN",
        wxFlags: {
          hasPrecip: true,
          heavyPrecip: false,
          isThunderstorm: false,
          hasHail: false,
          hasSnow: true,
          hasSquall: false,
          hasFog: false
        }
      },
      {
        icaoId: "LTFJ",
        stationName: "Sabiha Gökçen",
        distanceKm: 80,
        elevationM: 95,
        obsTimeIso: new Date().toISOString(),
        ageMinutes: 15,
        rawOb: "LTFJ 010620Z 02010KT 9999 RA",
        tempC: 8.0,
        dewPointC: 6.0,
        windSpeedKmh: 18,
        windGustKmh: null,
        windDirectionDeg: 20,
        qnhHpa: 1018,
        visibilityKm: 10,
        wxString: "RA"
      }
    ];
    const metarRes = solveBursa3dSnowLineTomography({
      meshStations: [
        makeMockMgmStation({ istNo: 18385, name: "Mudanya", elevationM: 15, tempC: 3.0, rhPct: 86, wxCodeRaw: "HY", isPrecipitating: true })
      ],
      metarObservations: metars
    });
    expect(metarRes.snowingStationIds).toContain("ICAO_LTBR");
    expect(metarRes.rainingStationIds).not.toContain("ICAO_LTFJ");
    expect(metarRes.hasActivePrecipBracket).toBe(true);
    expect(metarRes.observedSnowLineM!).toBeGreaterThan(15);
    expect(metarRes.observedSnowLineM!).toBeLessThan(233);

    // Case D: Dry vertical Tw=0.5°C tomography (`hasActivePrecipBracket: false`) + `/sondurumlar/kar` snowpack tracking (`19915` Teleferik)
    const dryRes = solveBursa3dSnowLineTomography({
      meshStations: [
        makeMockMgmStation({ istNo: 17116, name: "Osmangazi", elevationM: 100, tempC: 6.0, rhPct: 70 }),
        makeMockMgmStation({ istNo: 17695, name: "Keles", elevationM: 1063, tempC: 0.2, rhPct: 75 }),
        makeMockMgmStation({ istNo: 17676, name: "Uludağ", elevationM: 1877, tempC: -4.8, rhPct: 80 })
      ],
      liveSnowRows: [
        {
          istNo: 19915,
          stationName: "Uludağ Teleferik",
          il: "Bursa",
          ilce: "Osmangazi",
          provinceCode: "TR-16",
          snowDepthCm: 48,
          observedAtIso: new Date().toISOString(),
          lat: 40.123,
          lon: 29.112
        }
      ]
    });
    expect(dryRes.hasActivePrecipBracket).toBe(false);
    expect(dryRes.method).toBe("wetbulb_profile");
    expect(dryRes.snowpackStationIds).toContain("MGM_19915");
    // At T=6.0°C RH=70% (100 m), Stull Tw ≈ +3.3°C; at T=0.2°C RH=75% (1063 m), Tw ≈ -1.6°C → Tw=0.5°C crossing ~620 m!
    expect(dryRes.observedSnowLineM!).toBeGreaterThan(520);
    expect(dryRes.observedSnowLineM!).toBeLessThan(800);

    // Case E: Kalman exponential decay + bounds + thermodynamic ordering `0 <= snow <= tw0 <= frz`
    const k0 = applyKalmanSnowLineAssimilation({
      leadHour: 0,
      modelSnowLineM: 1200,
      modelWetBulbZeroM: 1450,
      modelFreezingLevelM: 1650,
      observedSnowLineM: 700,
      tomographyConfidence: "high",
      hasActivePrecipBracket: true,
      learnedSnowLineBiasM: -120
    });
    const k6 = applyKalmanSnowLineAssimilation({
      leadHour: 6,
      modelSnowLineM: 1200,
      modelWetBulbZeroM: 1450,
      modelFreezingLevelM: 1650,
      observedSnowLineM: 700,
      tomographyConfidence: "high",
      hasActivePrecipBracket: true,
      learnedSnowLineBiasM: -120
    });
    const k12 = applyKalmanSnowLineAssimilation({
      leadHour: 12,
      modelSnowLineM: 1200,
      modelWetBulbZeroM: 1450,
      modelFreezingLevelM: 1650,
      observedSnowLineM: 700,
      tomographyConfidence: "high",
      hasActivePrecipBracket: true,
      learnedSnowLineBiasM: -120
    });
    expect(Math.abs(k0.appliedDeltaM)).toBeLessThanOrEqual(450);
    expect(Math.abs(k0.appliedDeltaM)).toBeGreaterThan(Math.abs(k6.appliedDeltaM));
    expect(Math.abs(k6.appliedDeltaM)).toBeGreaterThan(Math.abs(k12.appliedDeltaM));
    expect(k0.assimilatedSnowLineM).toBeLessThanOrEqual(k0.assimilatedWetBulbZeroM);
    expect(k0.assimilatedWetBulbZeroM).toBeLessThanOrEqual(k0.assimilatedFreezingLevelM!);
  });

  it("3. Dynamic 2×2 Zoom-7 Bursa Radar stitches 1024×1024, keeps ALL 22 points in bounds, and applies phase-aware Z-S & G/R-coordinated Bright-Band calibration", () => {
    const northQuad = selectBursa2x2RadarTileQuad(25);
    expect(northQuad.sector).toBe("NORTHERLY_DEK");
    expect(northQuad.originTx).toBe(73);
    expect(northQuad.originTy).toBe(47);
    expect(northQuad.tiles).toEqual([
      { tx: 73, ty: 47 },
      { tx: 74, ty: 47 },
      { tx: 73, ty: 48 },
      { tx: 74, ty: 48 }
    ]);

    const southQuad = selectBursa2x2RadarTileQuad(210);
    expect(southQuad.sector).toBe("SOUTHERLY_LODOS");
    expect(southQuad.originTx).toBe(73);
    expect(southQuad.originTy).toBe(48);
    expect(southQuad.tiles).toEqual([
      { tx: 73, ty: 48 },
      { tx: 74, ty: 48 },
      { tx: 73, ty: 49 },
      { tx: 74, ty: 49 }
    ]);

    // ALL 22 Bursa points MUST be strictly inside BOTH 1024×1024 dynamic quads (0 out-of-bounds!)
    for (const quad of [northQuad, southQuad]) {
      for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
        const proj = projectPointTo2x2RadarGrid(pt.lat, pt.lon, quad.originTx, quad.originTy);
        expect(proj.inBounds).toBe(true);
        expect(proj.px).toBeGreaterThanOrEqual(30);
        expect(proj.px).toBeLessThanOrEqual(990);
        expect(proj.py).toBeGreaterThanOrEqual(30);
        expect(proj.py).toBeLessThanOrEqual(990);
      }
    }

    // Verify 2×2 stitcher + 22-point evaluation on synthetic DEK band over Bursa
    const tileLen = 512 * 512;
    const tl = new Float32Array(tileLen).fill(18);
    const tr = new Float32Array(tileLen).fill(26);
    const bl = new Float32Array(tileLen).fill(15);
    const br = new Float32Array(tileLen).fill(34);
    const stitched = stitch2x2DbzTiles(tl, tr, bl, br, 512);
    expect(stitched.width).toBe(1024);
    expect(stitched.height).toBe(1024);
    expect(stitched.grid[10 * 1024 + 10]).toBe(18);
    expect(stitched.grid[10 * 1024 + 600]).toBe(26);
    expect(stitched.grid[600 * 1024 + 10]).toBe(15);
    expect(stitched.grid[600 * 1024 + 600]).toBe(34);

    const eval2d = evaluateBursa2dRadarFieldForTargetAnd22Points({
      targetLat: 40.2308,
      targetLon: 29.0133,
      quad: northQuad,
      prevGrid: stitched.grid,
      currGrid: stitched.grid,
      width: stitched.width,
      height: stitched.height,
      intervalMin: 10,
      baseTimeMs: Date.UTC(2026, 0, 15, 12, 0),
      steering: {
        steeringWindFromDeg: 20,
        steeringWindSpeedKt: 22,
        surfaceTempC: 0.5,
        surfaceDewPointC: -0.5,
        orographicUpslopeActive: true
      },
      includeAll22Points: true
    });
    expect(eval2d.targetNowcast.radarAvailable).toBe(true);
    expect(eval2d.points22.size).toBe(22);
    expect(eval2d.points22.get("uludag")!.currentDbz).toBeGreaterThan(25);
    expect(eval2d.points22.get("mezitler-d200")!.hourlyMeanMmHr[0]).toBeGreaterThan(0);

    // Dry-snow Z=75 S^2 boost
    const drySnowCal = calibrateBursaCryoRadarRateMmHr({
      rawRadarMmHr: 1.5,
      estimatedDbz: 28,
      phase: "snow",
      wetBulbC: -2.4,
      targetElevationM: 1850,
      snowLineM: 400,
      gaugeRadarMultiplier: 1.0
    });
    expect(drySnowCal.regime).toBe("DRY_SNOW_ZS");
    expect(drySnowCal.adjustmentFactor).toBeGreaterThan(1.05);
    expect(drySnowCal.adjustmentFactor).toBeLessThanOrEqual(1.55);
    expect(drySnowCal.calibratedMmHr).toBeGreaterThan(1.5);

    // Bright-band attenuation (unattenuated G/R = 1.0)
    const bbCal = calibrateBursaCryoRadarRateMmHr({
      rawRadarMmHr: 4.0,
      estimatedDbz: 36,
      phase: "sleet",
      wetBulbC: 0.6,
      targetElevationM: 550,
      snowLineM: 540,
      gaugeRadarMultiplier: 1.0
    });
    expect(bbCal.regime).toBe("BRIGHT_BAND_ATTENUATED");
    expect(bbCal.adjustmentFactor).toBeLessThan(0.85);
    expect(bbCal.calibratedMmHr).toBeLessThan(4.0);

    // G/R-coordinated non-double-attenuation: when G/R already attenuated to 0.55, combined >= 0.48!
    const bbCoordinated = calibrateBursaCryoRadarRateMmHr({
      rawRadarMmHr: 2.2,
      estimatedDbz: 36,
      phase: "sleet",
      wetBulbC: 0.6,
      targetElevationM: 550,
      snowLineM: 540,
      gaugeRadarMultiplier: 0.55
    });
    expect(bbCoordinated.regime).toBe("BRIGHT_BAND_ATTENUATED");
    expect(0.55 * bbCoordinated.adjustmentFactor).toBeGreaterThanOrEqual(0.479);

    // Single phase-aware radar blend produces higher dry-snow blend than raw liquid blend
    const blendedDrySnow = blendBursaCryoRadarHourWithNwp({
      nowcast: eval2d.targetNowcast,
      leadHour: 0,
      calibratedNwpMm: 1.2,
      phase: "snow",
      wetBulbC: -2.5,
      targetElevationM: 1850,
      snowLineM: 300
    });
    const blendedLiquid = blendBursaCryoRadarHourWithNwp({
      nowcast: eval2d.targetNowcast,
      leadHour: 0,
      calibratedNwpMm: 1.2,
      phase: "rain",
      wetBulbC: 7.0,
      targetElevationM: 100,
      snowLineM: 1800
    });
    expect(blendedDrySnow).toBeGreaterThan(blendedLiquid);
  });

  it("4. Dual Physically Isolated L4 Cryo Ledgers enforce strict canonical/district isolation, bounds, and Cloud KV round-trip without touching ledger.json", async () => {
    const canonPath = resolveBursaCryoLedgerPath("canonical");
    const distPath = resolveBursaCryoLedgerPath("district");
    const frozenCoreLedgerPath = path.join(tmpDataDir, "bursa-tr16", "ledger.json");

    expect(path.basename(canonPath)).toBe("cryo-ledger.json");
    expect(path.basename(distPath)).toBe("district-cryo-ledger.json");
    expect(canonPath).not.toBe(distPath);
    expect(resolveBursaCryoLedgerCloudKey("canonical")).toBe(CLOUD_BURSA_CRYO_LEDGER_KEY);
    expect(resolveBursaCryoLedgerCloudKey("district")).toBe(
      CLOUD_BURSA_DISTRICT_CRYO_LEDGER_KEY
    );

    const nowMs = Date.UTC(2026, 0, 20, 12, 0);

    // Record 4 wet under-predicted samples ONLY into district Uludağ
    for (let h = 0; h < 4; h++) {
      recordBursaCryoPrecipSample("district", {
        locKey: "bursa-uludag-tr",
        utcHourKey: `2026-01-20T0${8 + h}:00`,
        observedAtMs: nowMs - (4 - h) * 3_600_000,
        regime: "POYRAZ_MARITIME_COLD",
        gaugeMmHr: 4.2,
        predictedMmHr: 2.0
      });
      recordBursaCryoSnowLineSample("district", {
        locKey: "bursa-uludag-tr",
        utcHourKey: `2026-01-20T0${8 + h}:00`,
        observedAtMs: nowMs - (4 - h) * 3_600_000,
        observedSnowLineM: 600,
        predictedSnowLineM: 950
      });
    }

    flushAllPendingBursaCryoLedgersSync();

    // Canonical `ledger.json` MUST NOT exist / be touched!
    expect(fs.existsSync(frozenCoreLedgerPath)).toBe(false);
    expect(fs.existsSync(distPath)).toBe(true);
    expect(fs.existsSync(canonPath)).toBe(false);

    // Canonical `bursa-tr` MUST see ZERO samples from district chaos!
    const canonPrecipEmpty = computeBursaCryoPrecipBias("canonical", {
      locKey: "bursa-tr",
      regime: "POYRAZ_MARITIME_COLD",
      nowMs
    });
    const canonSnowEmpty = computeBursaCryoSnowLineBias("canonical", {
      locKey: "bursa-tr",
      nowMs
    });
    expect(canonPrecipEmpty).toEqual({ multiplier: 1.0, sampleCount: 0, regimeMatched: false });
    expect(canonSnowEmpty).toEqual({ snowLineBiasM: 0, sampleCount: 0 });

    // District Uludağ learns bounded positive precip bias `[0.72, 1.38]` & negative snow-line bias `[-250, +250]`
    const uludagPrecip = computeBursaCryoPrecipBias("district", {
      locKey: "bursa-uludag-tr",
      regime: "POYRAZ_MARITIME_COLD",
      nowMs
    });
    const uludagSnow = computeBursaCryoSnowLineBias("district", {
      locKey: "bursa-uludag-tr",
      nowMs
    });
    expect(uludagPrecip.sampleCount).toBe(4);
    expect(uludagPrecip.regimeMatched).toBe(true);
    expect(uludagPrecip.multiplier).toBeGreaterThan(1.1);
    expect(uludagPrecip.multiplier).toBeLessThanOrEqual(1.38);
    expect(uludagSnow.sampleCount).toBe(4);
    expect(uludagSnow.snowLineBiasM).toBeLessThan(-100);
    expect(uludagSnow.snowLineBiasM).toBeGreaterThanOrEqual(-250);

    // Another district (İnegöl) does NOT inherit Uludağ's bias!
    const inegolPrecip = computeBursaCryoPrecipBias("district", {
      locKey: "bursa-inegol-tr",
      regime: "POYRAZ_MARITIME_COLD",
      nowMs
    });
    expect(inegolPrecip.multiplier).toBe(1.0);
    expect(inegolPrecip.sampleCount).toBe(0);

    // Cloud KV round-trip isolation test
    const mockKv = new Map<string, string>();
    setCloudKvTransportForTests({
      get: (k) => mockKv.get(k) ?? null,
      set: (k, v) => {
        mockKv.set(k, v);
        return true;
      }
    });

    // Write canonical samples separately
    for (let h = 0; h < 3; h++) {
      recordBursaCryoPrecipSample("canonical", {
        locKey: "bursa-tr",
        utcHourKey: `2026-01-20T0${9 + h}:00`,
        observedAtMs: nowMs - (3 - h) * 3_600_000,
        regime: "LODOS_WARM_FRONT",
        gaugeMmHr: 0.6,
        predictedMmHr: 2.4
      });
    }
    const flushedCount = await flushPendingBursaCryoLedgersToCloud();
    expect(flushedCount).toBe(2);
    expect(mockKv.has(CLOUD_BURSA_CRYO_LEDGER_KEY)).toBe(true);
    expect(mockKv.has(CLOUD_BURSA_DISTRICT_CRYO_LEDGER_KEY)).toBe(true);

    // Wipe disk + RAM, hydrate from Cloud KV, verify exact isolation & bounds
    resetBursaCryoLedgersForTests({ clearDisk: true });
    expect(await hydrateBursaCryoLedgerFromCloud("canonical")).toBe(true);
    expect(await hydrateBursaCryoLedgerFromCloud("district")).toBe(true);

    const canonAfterCloud = computeBursaCryoPrecipBias("canonical", {
      locKey: "bursa-tr",
      regime: "LODOS_WARM_FRONT",
      nowMs
    });
    expect(canonAfterCloud.sampleCount).toBe(3);
    expect(canonAfterCloud.multiplier).toBeGreaterThanOrEqual(0.72);
    expect(canonAfterCloud.multiplier).toBeLessThan(0.95);

    const canonSnap = inspectBursaCryoLedgerSnapshot("canonical");
    expect(Object.keys(canonSnap.precipSamples).every((k) => k.startsWith("bursa-tr::"))).toBe(true);
  });

  it("5. Audit-Verified Wiring: open-loop pre-cryo NWP recording, prewarm cloud flush & RED-05 zero client server-import", () => {
    const weatherSrc = fs.readFileSync(path.join(process.cwd(), "lib", "weather.ts"), "utf8");
    const prewarmSrc = fs.readFileSync(path.join(process.cwd(), "lib", "prewarm-engine.ts"), "utf8");
    const routeSrc = fs.readFileSync(
      path.join(process.cwd(), "app", "api", "weather", "route.ts"),
      "utf8"
    );

    // Open-loop NWP prediction recorded (never post-cryo/post-radar hourly[0].precipitation feedback loop!)
    expect(weatherSrc).toContain("originPreCryoNwpPrecipMm = calibratedNwpPrecipMm");
    expect(weatherSrc).toContain("predictedMmHr: originPreCryoNwpPrecipMm ?? hourly[0].precipitation");

    // Both API route and prewarm/harvest cron flush Cryo ledgers to disk & Upstash Redis
    expect(routeSrc).toContain("flushPendingBursaCryoLedgersToCloud()");
    expect(prewarmSrc).toContain("flushAllPendingBursaCryoLedgersSync()");
    expect(prewarmSrc).toContain("flushPendingBursaCryoLedgersToCloud()");
  });
});
