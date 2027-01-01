import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BURSA_BRAIN_FEATURE_NAMES,
  BURSA_BRAIN_MODEL_VERSION,
  BURSA_PHENOMENON_IDS,
  BURSA_SUB_BASIN_ORDER,
  buildBursaBrainFeatureVector,
  evaluateBursaBrain7Phenomena,
  evaluateBursaBrainForMatrix22,
  inferBursaBrainRawLogitsAndProbs,
  type BursaBrainLocationFeatures
} from "../lib/bursa-brain-engine";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import weightsJson from "../lib/bursa-brain-weights.json";

function makeBaseFeatures(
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
    adaptiveConfidence: 0.78,
    etaMinutes: null,
    ...overrides
  };
}

const SCENARIOS: Record<string, BursaBrainLocationFeatures> = {
  uludagTipi: makeBaseFeatures({
    pointId: "bursa-uludag-tr",
    districtKey: "uludag",
    nameTr: "Uludağ (Oteller / Zirve)",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    lat: 40.1069,
    lon: 29.1292,
    elevationM: 1850,
    temp2mC: -7.5,
    wetBulbC: -8.1,
    dewPointC: -8.8,
    rhPct: 92,
    windSpeedKmh: 58,
    windGustKmh: 86,
    windDirDeg: 325,
    pressureMslHpa: 1004,
    pressureDelta3hHpa: -2.6,
    precipMmHr: 3.4,
    precip3hAccumMm: 9.2,
    precip24hAccumMm: 28,
    snowfallCmHr: 4.5,
    radarDbz: 32,
    radarGrowthDbzPerMin: 0.02,
    temp850C: -9.2,
    temp700C: -18.5,
    temp500C: -35.0,
    verticalVelocity700Ms: 0.25,
    freezingLevelM: 300,
    snowLineM: 100,
    meltingEnergyJkg: 0,
    marmaraSstC: 8.8,
    westBlackSeaSstC: 7.5,
    dualSeaFetchKm: 95,
    dekActive: true,
    etaMinutes: 0
  }),
  osmangaziLapaLapa: makeBaseFeatures({
    pointId: "bursa-osmangazi-etek-tr",
    districtKey: "osmangazi",
    nameTr: "Osmangazi",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    elevationM: 205,
    temp2mC: 0.7,
    wetBulbC: 0.2,
    dewPointC: -0.2,
    rhPct: 95,
    windSpeedKmh: 11,
    windGustKmh: 19,
    precipMmHr: 5.5,
    precip3hAccumMm: 13.8,
    precip24hAccumMm: 26,
    snowfallCmHr: 4.6,
    radarDbz: 34,
    capeJkg: 18,
    temp850C: -5.2,
    temp700C: -14.6,
    temp500C: -31.0,
    verticalVelocity700Ms: 0.22,
    freezingLevelM: 420,
    snowLineM: 200,
    meltingEnergyJkg: 4.8,
    etaMinutes: 0
  }),
  mudanyaDekGraupel: makeBaseFeatures({
    pointId: "bursa-mudanya-tr",
    districtKey: "mudanya",
    nameTr: "Mudanya",
    subBasin: "MARMARA_COAST_GULF",
    lat: 40.3753,
    lon: 28.8822,
    elevationM: 15,
    temp2mC: 1.6,
    wetBulbC: 0.4,
    dewPointC: -0.6,
    rhPct: 85,
    windSpeedKmh: 24,
    windGustKmh: 38,
    windDirDeg: 320,
    precipMmHr: 3.8,
    precip3hAccumMm: 6.5,
    precip24hAccumMm: 14,
    snowfallCmHr: 2.4,
    radarDbz: 37,
    radarGrowthDbzPerMin: 0.04,
    capeJkg: 145,
    liftedIndex: -0.5,
    kIndex: 23,
    temp850C: -8.5,
    temp700C: -19.0,
    temp500C: -36.5,
    verticalVelocity700Ms: 0.32,
    freezingLevelM: 320,
    snowLineM: 100,
    meltingEnergyJkg: 4.2,
    marmaraSstC: 9.5,
    westBlackSeaSstC: 8.2,
    dualSeaFetchKm: 115,
    dekActive: true,
    etaMinutes: 0
  }),
  kelesDrySnow: makeBaseFeatures({
    pointId: "tr-16-keles",
    districtKey: "keles",
    nameTr: "Keles",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    lat: 39.915,
    lon: 29.2313,
    elevationM: 1063,
    temp2mC: -3.8,
    wetBulbC: -4.4,
    dewPointC: -5.2,
    rhPct: 90,
    windSpeedKmh: 14,
    windGustKmh: 22,
    precipMmHr: 2.2,
    precip3hAccumMm: 5.8,
    precip24hAccumMm: 16,
    snowfallCmHr: 3.0,
    radarDbz: 27,
    temp850C: -6.8,
    temp700C: -16.5,
    temp500C: -33.0,
    verticalVelocity700Ms: 0.18,
    freezingLevelM: 450,
    snowLineM: 230,
    meltingEnergyJkg: 0,
    etaMinutes: 0
  }),
  niluferExtremeRain: makeBaseFeatures({
    pointId: "bursa-nilufer-tr",
    districtKey: "nilufer",
    nameTr: "Nilüfer",
    subBasin: "CENTRAL_OVA_FOOTHILL",
    lat: 40.2286,
    lon: 28.8585,
    elevationM: 105,
    temp2mC: 11.5,
    wetBulbC: 10.6,
    dewPointC: 9.9,
    rhPct: 91,
    windSpeedKmh: 22,
    windGustKmh: 36,
    precipMmHr: 16.5,
    precip3hAccumMm: 44.0,
    precip24hAccumMm: 88.0,
    radarDbz: 45,
    capeJkg: 120,
    kIndex: 25,
    temp850C: 4.5,
    temp700C: -4.5,
    temp500C: -20.0,
    verticalVelocity700Ms: 0.35,
    meltingEnergyJkg: 260,
    etaMinutes: 0
  }),
  inegolFlashBurst: makeBaseFeatures({
    pointId: "bursa-inegol-tr",
    districtKey: "inegol",
    nameTr: "İnegöl",
    subBasin: "EAST_YENISEHIR_INEGOL",
    lat: 40.0781,
    lon: 29.5133,
    elevationM: 295,
    temp2mC: 22.0,
    wetBulbC: 18.2,
    dewPointC: 16.4,
    rhPct: 72,
    windSpeedKmh: 18,
    windGustKmh: 48,
    precipMmHr: 34.0,
    precip3hAccumMm: 48.0,
    precip24hAccumMm: 54.0,
    radarDbz: 54,
    radarGrowthDbzPerMin: 0.12,
    radarAdvectionSpeedKmh: 12,
    capeJkg: 1450,
    cinJkg: -15,
    liftedIndex: -4.8,
    kIndex: 34,
    lpiJkg: 5.2,
    bulkShear06Kt: 28,
    temp850C: 13.5,
    temp700C: 2.5,
    temp500C: -17.5,
    verticalVelocity700Ms: 0.55,
    meltingEnergyJkg: 540,
    etaMinutes: 0
  }),
  orhaneliLightning: makeBaseFeatures({
    pointId: "tr-16-orhaneli",
    districtKey: "orhaneli",
    nameTr: "Orhaneli",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    lat: 39.8967,
    lon: 28.9925,
    elevationM: 522,
    temp2mC: 17.5,
    wetBulbC: 14.0,
    dewPointC: 11.8,
    rhPct: 69,
    windSpeedKmh: 24,
    windGustKmh: 56,
    precipMmHr: 8.5,
    precip3hAccumMm: 14.0,
    precip24hAccumMm: 22.0,
    radarDbz: 46,
    radarGrowthDbzPerMin: 0.06,
    capeJkg: 1150,
    cinJkg: -25,
    liftedIndex: -4.2,
    kIndex: 33,
    lpiJkg: 4.8,
    bulkShear06Kt: 36,
    temp850C: 9.5,
    temp700C: -7.5,
    temp500C: -19.5,
    verticalVelocity700Ms: 0.42,
    meltingEnergyJkg: 420,
    etaMinutes: 12
  }),
  nullImputedUludag: makeBaseFeatures({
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
    etaMinutes: 24
  }),
  dryDecoy: makeBaseFeatures({
    pointId: "tr-16-orhaneli",
    districtKey: "orhaneli",
    nameTr: "Orhaneli",
    subBasin: "SOUTH_ULUDAG_MOUNTAIN",
    elevationM: 522,
    temp2mC: 19.0,
    wetBulbC: 11.2,
    dewPointC: 3.5,
    rhPct: 36,
    windSpeedKmh: 28,
    windGustKmh: 48,
    precipMmHr: 0.0,
    radarDbz: 6.0,
    etaMinutes: null
  })
};

describe("M2 — Bursa 7-Phenomenon Self-Learning Brain Engine", () => {
  it("aligns exact 40-element feature schema and 6 sub-basins with weights JSON", () => {
    expect(BURSA_BRAIN_MODEL_VERSION).toBe("bursa-brain-v2.0");
    expect(BURSA_BRAIN_FEATURE_NAMES).toHaveLength(40);
    expect(weightsJson.featureNames).toEqual([...BURSA_BRAIN_FEATURE_NAMES]);
    expect(weightsJson.subBasinOrder).toEqual([...BURSA_SUB_BASIN_ORDER]);
    expect(weightsJson.phenomenonOrder).toEqual([...BURSA_PHENOMENON_IDS]);

    const vec = buildBursaBrainFeatureVector(SCENARIOS.osmangaziLapaLapa);
    expect(vec).toHaveLength(40);
    expect(vec.every((v) => Number.isFinite(v))).toBe(true);
    // CENTRAL_OVA_FOOTHILL is index 0 -> feature index 34
    expect(vec[34]).toBe(1);
    expect(vec[35]).toBe(0);
  });

  it("enforces deterministic null imputation across all 9 nullable fields", () => {
    const vec1 = buildBursaBrainFeatureVector(SCENARIOS.nullImputedUludag);
    const vec2 = buildBursaBrainFeatureVector(SCENARIOS.nullImputedUludag);
    expect(vec1).toEqual(vec2);
    expect(vec1).toHaveLength(40);
    expect(vec1.every((v) => Number.isFinite(v))).toBe(true);

    // At 1850 m, max(0, 1480 - 1850) == 0 -> temp850Eff == temp2mC (-5.2)
    expect(vec1[22]).toBeCloseTo(-5.2, 5);
    expect(vec1[23]).toBeCloseTo(-5.2 - 9.2, 5);
    expect(vec1[24]).toBeCloseTo(-5.2 - 9.2 - 16.5, 5);
    expect(vec1[25]).toBe(0);
    expect(vec1[29]).toBeCloseTo(13.5 - -5.2, 5); // default marmaraSstC 13.5
    expect(vec1[33]).toBeCloseTo(1 - 24 / 180, 5); // etaMinutes = 24
  });

  it("produces distinct, physically grounded detections for all 7 Bursa phenomena", () => {
    // 1. Uludağ Tipi (Blizzard)
    const uludag = evaluateBursaBrain7Phenomena(SCENARIOS.uludagTipi);
    expect(uludag.assessments.blizzard.physicsGatePassed).toBe(true);
    expect(uludag.assessments.blizzard.thresholdCrossed).toBe(true);
    expect(uludag.assessments.snow.thresholdCrossed).toBe(true);
    expect(uludag.assessments.extreme_rainfall.thresholdCrossed).toBe(false);
    expect(uludag.dominantPhenomenon).toBe("blizzard");

    // 2. Osmangazi Lapa Lapa (Heavy Large-Flake Snow)
    const osmangazi = evaluateBursaBrain7Phenomena(SCENARIOS.osmangaziLapaLapa);
    expect(osmangazi.assessments.heavy_large_flake_snow.physicsGatePassed).toBe(true);
    expect(osmangazi.assessments.heavy_large_flake_snow.thresholdCrossed).toBe(true);
    expect(osmangazi.assessments.blizzard.thresholdCrossed).toBe(false);

    // 3. Mudanya DEK Graupel
    const mudanya = evaluateBursaBrain7Phenomena(SCENARIOS.mudanyaDekGraupel);
    expect(mudanya.assessments.graupel.physicsGatePassed).toBe(true);
    expect(mudanya.assessments.graupel.thresholdCrossed).toBe(true);
    expect(mudanya.assessments.extreme_rainfall.thresholdCrossed).toBe(false);

    // 4. Keles Dry Snow
    const keles = evaluateBursaBrain7Phenomena(SCENARIOS.kelesDrySnow);
    expect(keles.assessments.snow.physicsGatePassed).toBe(true);
    expect(keles.assessments.snow.thresholdCrossed).toBe(true);
    expect(keles.assessments.blizzard.thresholdCrossed).toBe(false);
    expect(keles.assessments.heavy_large_flake_snow.thresholdCrossed).toBe(false);

    // 5. Nilüfer Extreme Rainfall
    const nilufer = evaluateBursaBrain7Phenomena(SCENARIOS.niluferExtremeRain);
    expect(nilufer.assessments.extreme_rainfall.physicsGatePassed).toBe(true);
    expect(nilufer.assessments.extreme_rainfall.thresholdCrossed).toBe(true);
    expect(nilufer.assessments.snow.thresholdCrossed).toBe(false);
    expect(nilufer.assessments.flash_extreme_rainfall.thresholdCrossed).toBe(false);

    // 6. İnegöl Flash Extreme Rainfall
    const inegol = evaluateBursaBrain7Phenomena(SCENARIOS.inegolFlashBurst);
    expect(inegol.assessments.flash_extreme_rainfall.physicsGatePassed).toBe(true);
    expect(inegol.assessments.flash_extreme_rainfall.thresholdCrossed).toBe(true);
    expect(inegol.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);

    // 7. Orhaneli Thunderstorm & Lightning + Cold-Season Thundersnow
    const orhaneli = evaluateBursaBrain7Phenomena(SCENARIOS.orhaneliLightning);
    expect(orhaneli.assessments.thunderstorm_lightning.physicsGatePassed).toBe(true);
    expect(orhaneli.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);

    const uludagThundersnow = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        pointId: "bursa-uludag-tr",
        districtKey: "uludag",
        nameTr: "Uludağ (Oteller / Zirve)",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        elevationM: 1850,
        temp2mC: -5.2,
        wetBulbC: -5.8,
        dewPointC: -6.5,
        rhPct: 92,
        windSpeedKmh: 26,
        windGustKmh: 42,
        precipMmHr: 3.6,
        precip3hAccumMm: 8.5,
        snowfallCmHr: 4.0,
        radarDbz: 35,
        capeJkg: 160,
        lpiJkg: 1.4,
        kIndex: 25,
        temp850C: -9.5,
        temp700C: -19.5,
        temp500C: -37.0,
        verticalVelocity700Ms: 0.35,
        meltingEnergyJkg: 0,
        dualSeaFetchKm: 110,
        dekActive: true,
        etaMinutes: 0
      })
    );
    expect(uludagThundersnow.assessments.thunderstorm_lightning.physicsGatePassed).toBe(true);
    expect(uludagThundersnow.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);
  });

  it("suppresses dry, virga/Lodos Foehn, warm-top non-glaciated rain, and enforces Hard Dry Invariant", () => {
    // 1. Clear/Dry decoy
    const dryEval = evaluateBursaBrain7Phenomena(SCENARIOS.dryDecoy);
    expect(dryEval.dominantPhenomenon).toBeNull();
    for (const p of BURSA_PHENOMENON_IDS) {
      expect(dryEval.assessments[p].thresholdCrossed).toBe(false);
      expect(dryEval.assessments[p].warningTier).toBe("none");
    }

    // 2. Virga / Lodos dry Foehn (20 dBZ aloft, 0.02 mm/h surface, dry boundary layer)
    const virgaEval = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        temp2mC: 16.5,
        wetBulbC: 9.0,
        dewPointC: 1.5,
        rhPct: 36,
        windSpeedKmh: 38,
        windGustKmh: 66,
        windDirDeg: 210,
        precipMmHr: 0.02,
        radarDbz: 21,
        etaMinutes: 0
      })
    );
    expect(virgaEval.dominantPhenomenon).toBeNull();
    for (const p of BURSA_PHENOMENON_IDS) {
      expect(virgaEval.assessments[p].thresholdCrossed).toBe(false);
    }

    // 3. Warm-top non-glaciated rain decoy (T700 > -4.5, T500 > -14)
    const warmTopEval = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        temp2mC: 21.0,
        wetBulbC: 18.5,
        dewPointC: 17.2,
        rhPct: 84,
        precipMmHr: 6.5,
        radarDbz: 36,
        capeJkg: 210,
        lpiJkg: 0.3,
        temp850C: 12.0,
        temp700C: -2.0,
        temp500C: -11.5,
        etaMinutes: 0
      })
    );
    expect(warmTopEval.assessments.thunderstorm_lightning.physicsGatePassed).toBe(false);
    expect(warmTopEval.assessments.thunderstorm_lightning.thresholdCrossed).toBe(false);

    // 4. Hard Dry/Clear Suppression Invariant even with elevated convective indices
    const hardDryEval = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        precipMmHr: 0.04,
        radarDbz: 11.9,
        etaMinutes: null,
        capeJkg: 900,
        lpiJkg: 1.8,
        windGustKmh: 75,
        adaptiveConfidence: 0.98
      })
    );
    expect(hardDryEval.dominantPhenomenon).toBeNull();
    for (const p of BURSA_PHENOMENON_IDS) {
      expect(hardDryEval.assessments[p].thresholdCrossed).toBe(false);
      expect(hardDryEval.assessments[p].warningTier).toBe("none");
    }

    // 5. Negative etaMinutes under dry conditions must normalize to null and enforce Hard Dry Invariant
    const negativeEtaDryEval = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        precipMmHr: 0,
        radarDbz: 0,
        etaMinutes: -5,
        capeJkg: 900,
        lpiJkg: 1.8,
        windGustKmh: 75,
        adaptiveConfidence: 0.98
      })
    );
    expect(negativeEtaDryEval.dominantPhenomenon).toBeNull();
    for (const p of BURSA_PHENOMENON_IDS) {
      expect(negativeEtaDryEval.assessments[p].thresholdCrossed).toBe(false);
      expect(negativeEtaDryEval.assessments[p].warningTier).toBe("none");
    }
  });

  it("evaluates all 22 Bursa Cryosphere points cleanly with finite outputs", () => {
    expect(BURSA_CRYOSPHERE_22_POINTS).toHaveLength(22);
    const inputs: BursaBrainLocationFeatures[] = BURSA_CRYOSPHERE_22_POINTS.map((pt) =>
      makeBaseFeatures({
        pointId: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        subBasin: pt.subBasin,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        temp2mC: pt.elevationM >= 1000 ? -4.0 : 1.0,
        wetBulbC: pt.elevationM >= 1000 ? -4.5 : 0.2,
        dewPointC: pt.elevationM >= 1000 ? -5.2 : -0.4,
        rhPct: 92,
        precipMmHr: 3.2,
        precip3hAccumMm: 8.4,
        snowfallCmHr: 3.5,
        radarDbz: 29,
        meltingEnergyJkg: pt.elevationM >= 1000 ? 0 : 4.0,
        etaMinutes: 0
      })
    );

    const evals = evaluateBursaBrainForMatrix22(inputs);
    expect(evals).toHaveLength(22);
    for (const ev of evals) {
      for (const p of BURSA_PHENOMENON_IDS) {
        const s = ev.assessments[p];
        expect(Number.isFinite(s.probability)).toBe(true);
        expect(Number.isFinite(s.confidence)).toBe(true);
        expect(Number.isFinite(s.severityScore)).toBe(true);
        expect(s.labelTr.length).toBeGreaterThan(2);
      }
    }
  });

  it("matches Python PyTorch raw logits and calibrated probabilities within < 1e-4 across all scenarios", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const pyScript = `
import json, sys
sys.path.insert(0, r"${path.join(repoRoot, "ml", "bursa-brain")}")
import train_bursa_brain as brain
with open(r"${path.join(repoRoot, "lib", "bursa-brain-weights.json")}", "r", encoding="utf-8") as f:
    bundle = json.load(f)
payload = json.loads(sys.stdin.read())
out = {k: brain.infer_single_sample(bundle, v) for k, v in payload.items()}
print(json.dumps(out))
`;

    const stdout = execFileSync("python", ["-c", pyScript], {
      input: JSON.stringify(SCENARIOS),
      encoding: "utf8"
    });
    const pyResults = JSON.parse(stdout) as Record<
      string,
      Record<string, { logit: number; probability: number }>
    >;

    let maxLogitDiff = 0;
    let maxProbDiff = 0;

    for (const [name, features] of Object.entries(SCENARIOS)) {
      const tsResults = inferBursaBrainRawLogitsAndProbs(features);
      for (const phenom of BURSA_PHENOMENON_IDS) {
        const py = pyResults[name][phenom];
        const ts = tsResults[phenom];
        const logitDiff = Math.abs(ts.logit - py.logit);
        const probDiff = Math.abs(ts.probability - py.probability);
        maxLogitDiff = Math.max(maxLogitDiff, logitDiff);
        maxProbDiff = Math.max(maxProbDiff, probDiff);
        expect(logitDiff, `${name}.${phenom} logit diff=${logitDiff}`).toBeLessThan(1e-4);
        expect(probDiff, `${name}.${phenom} prob diff=${probDiff}`).toBeLessThan(1e-4);
      }
    }

    expect(maxLogitDiff).toBeLessThan(1e-4);
    expect(maxProbDiff).toBeLessThan(1e-4);
  }, 25_000);
});
