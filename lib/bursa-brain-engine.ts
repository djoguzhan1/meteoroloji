/**
 * ATMOS v5 — Bursa Self-Learning Meteorological Brain Inference Engine (M2)
 * File: lib/bursa-brain-engine.ts
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports, ZERO server-module imports (`RED-05` safe).
 * Implements the 40-element feature vector with deterministic null imputation (`SPEC.md` §3.2),
 * per-phenomenon neural forward pass + Platt calibration matching `train_bursa_brain.py`,
 * combined confidence scoring (`SPEC.md` §4.1), and mandatory physics gates (`SPEC.md` §4.2).
 */

import rawWeights from "./bursa-brain-weights.json";

export type BursaPhenomenonId =
  | "snow"
  | "graupel"
  | "heavy_large_flake_snow"
  | "blizzard"
  | "extreme_rainfall"
  | "flash_extreme_rainfall"
  | "thunderstorm_lightning";

export const BURSA_PHENOMENON_IDS: readonly BursaPhenomenonId[] = [
  "snow",
  "graupel",
  "heavy_large_flake_snow",
  "blizzard",
  "extreme_rainfall",
  "flash_extreme_rainfall",
  "thunderstorm_lightning"
] as const;

export const BURSA_SUB_BASIN_ORDER = [
  "CENTRAL_OVA_FOOTHILL",
  "MARMARA_COAST_GULF",
  "WEST_ULUABAT_CORRIDOR",
  "NORTH_IZNIK_GRABEN",
  "EAST_YENISEHIR_INEGOL",
  "SOUTH_ULUDAG_MOUNTAIN"
] as const;

export const BURSA_BRAIN_FEATURE_NAMES: readonly string[] = [
  "elevationM",
  "temp2mC",
  "wetBulbC",
  "dewPointSpreadC",
  "rhPct",
  "windSpeedKmh",
  "windGustKmh",
  "pressureMslHpa",
  "pressureDelta3hHpa",
  "precipMmHr",
  "precip3hAccumMm",
  "precip24hAccumMm",
  "snowfallCmHr",
  "radarDbz",
  "radarGrowthDbzPerMin",
  "radarAdvectionSpeedKmh",
  "capeJkg",
  "cinJkg",
  "liftedIndex",
  "kIndex",
  "lpiJkg",
  "bulkShear06Kt",
  "temp850Eff",
  "temp700Eff",
  "temp500Eff",
  "verticalVelocity700Eff",
  "freezingLevelEff",
  "snowLineEff",
  "meltingEnergyJkg",
  "deltaTSst850",
  "dualSeaFetchKm",
  "dekActiveFlag",
  "adaptiveZrMultiplier",
  "etaProximityScore",
  "subBasin_CENTRAL_OVA_FOOTHILL",
  "subBasin_MARMARA_COAST_GULF",
  "subBasin_WEST_ULUABAT_CORRIDOR",
  "subBasin_NORTH_IZNIK_GRABEN",
  "subBasin_EAST_YENISEHIR_INEGOL",
  "subBasin_SOUTH_ULUDAG_MOUNTAIN"
] as const;

export interface BursaBrainLocationFeatures {
  pointId: string;
  districtKey: string;
  nameTr: string;
  subBasin: string; // BursaSubBasinId
  lat: number;
  lon: number;
  elevationM: number;
  temp2mC: number;
  wetBulbC: number;
  dewPointC: number;
  rhPct: number;
  windSpeedKmh: number;
  windGustKmh: number;
  windDirDeg: number;
  pressureMslHpa: number;
  pressureDelta3hHpa: number;
  precipMmHr: number;
  precip3hAccumMm: number;
  precip24hAccumMm: number;
  snowfallCmHr: number;
  radarDbz: number;
  radarGrowthDbzPerMin: number;
  radarAdvectionSpeedKmh: number;
  radarAdvectionFromDeg: number;
  capeJkg: number;
  cinJkg: number;
  liftedIndex: number;
  kIndex: number;
  lpiJkg: number;
  bulkShear06Kt: number;
  temp850C: number | null;
  temp700C: number | null;
  temp500C: number | null;
  verticalVelocity700Ms: number | null;
  freezingLevelM: number | null;
  snowLineM: number | null;
  meltingEnergyJkg: number;
  marmaraSstC: number | null;
  westBlackSeaSstC: number | null;
  dualSeaFetchKm: number;
  dekActive: boolean;
  /** 24h adaptive radar multipliers/confidence fed from M3 (neutral defaults: 1.0, 0.5) */
  adaptiveZrMultiplier: number;
  adaptiveConfidence: number; // [0..1]
  /**
   * Unified ETA semantics across BOTH features & output symbols:
   *   0    = currently active/overhead at this location (radarDbz >= 15 overhead or dist <= 5 km)
   *   > 0  = approaching along advection trajectory within 180 min
   *   null = neither overhead nor approaching
   */
  etaMinutes: number | null;
}

export interface BursaPhenomenonScore {
  phenomenon: BursaPhenomenonId;
  labelTr: string;
  probability: number; // [0..1] calibrated probability
  severityScore: number; // [0..100]
  confidence: number; // [0..1] combined model + physics + 24h radar learning confidence
  thresholdCrossed: boolean;
  warningTier: "none" | "watch" | "warning" | "severe";
  physicsGatePassed: boolean;
  driversTr: string[];
}

export interface BursaBrainPointEvaluation {
  pointId: string;
  districtKey: string;
  nameTr: string;
  lat: number;
  lon: number;
  elevationM: number;
  dominantPhenomenon: BursaPhenomenonId | null;
  assessments: Record<BursaPhenomenonId, BursaPhenomenonScore>;
}

interface HeadWeights {
  lnInWeight: number[];
  lnInBias: number[];
  fc1Weight: number[][];
  fc1Bias: number[];
  fc2Weight: number[][];
  fc2Bias: number[];
  lnMidWeight: number[];
  lnMidBias: number[];
  fc3Weight: number[];
  fc3Bias: number;
  skipWeight: number[];
  skipBias: number;
  plattBeta: number;
  plattTau: number;
}

interface BursaBrainWeightsSchema {
  modelVersion: string;
  layerNormEps: number;
  featureNames: string[];
  subBasinOrder: string[];
  phenomenonOrder: string[];
  scalerMean: number[];
  scalerStd: number[];
  heads: Record<BursaPhenomenonId, HeadWeights>;
}

const WEIGHTS = rawWeights as unknown as BursaBrainWeightsSchema;
export const BURSA_BRAIN_MODEL_VERSION: string = WEIGHTS.modelVersion;

function assertWeightsAlignment(): void {
  if (!Array.isArray(WEIGHTS.featureNames) || WEIGHTS.featureNames.length !== 40) {
    throw new Error("BursaBrain weights schema invalid: featureNames must have length 40.");
  }
  if (BURSA_BRAIN_FEATURE_NAMES.length !== 40) {
    throw new Error("BURSA_BRAIN_FEATURE_NAMES must have length 40.");
  }
  for (let i = 0; i < 40; i++) {
    if (WEIGHTS.featureNames[i] !== BURSA_BRAIN_FEATURE_NAMES[i]) {
      throw new Error(
        `BursaBrain feature misalignment at index ${i}: expected ${BURSA_BRAIN_FEATURE_NAMES[i]}, got ${WEIGHTS.featureNames[i]}`
      );
    }
  }
  if (WEIGHTS.scalerMean.length !== 40 || WEIGHTS.scalerStd.length !== 40) {
    throw new Error("BursaBrain scalerMean/scalerStd must have length 40.");
  }
  for (const phenom of BURSA_PHENOMENON_IDS) {
    const h = WEIGHTS.heads?.[phenom];
    if (!h || !Number.isFinite(h.plattTau) || h.plattTau <= 0) {
      throw new Error(`BursaBrain weights missing or invalid head for phenomenon: ${phenom}`);
    }
  }
}

assertWeightsAlignment();

const PHENOMENON_LABELS_TR: Record<BursaPhenomenonId, string> = {
  snow: "Kar Yağışı",
  graupel: "Bulgur Kar (Graupel)",
  heavy_large_flake_snow: "Lapa Lapa Yoğun Kar",
  blizzard: "Tipi (Kar Fırtınası)",
  extreme_rainfall: "Şiddetli Yağış",
  flash_extreme_rainfall: "Ani Ekstrem Sağanak",
  thunderstorm_lightning: "Oraj ve Şimşek/Yıldırım"
};

const PHENOMENON_THRESHOLDS: Record<
  BursaPhenomenonId,
  { minProb: number; minConf: number; priority: number }
> = {
  snow: { minProb: 0.58, minConf: 0.55, priority: 2 },
  graupel: { minProb: 0.56, minConf: 0.55, priority: 4 },
  heavy_large_flake_snow: { minProb: 0.60, minConf: 0.58, priority: 5 },
  blizzard: { minProb: 0.62, minConf: 0.58, priority: 7 },
  extreme_rainfall: { minProb: 0.60, minConf: 0.58, priority: 3 },
  flash_extreme_rainfall: { minProb: 0.64, minConf: 0.60, priority: 6 },
  thunderstorm_lightning: { minProb: 0.58, minConf: 0.55, priority: 5 }
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function finiteOrNull(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function sigmoid(x: number): number {
  const c = clamp(x, -40, 40);
  return 1 / (1 + Math.exp(-c));
}

function silu(x: number): number {
  return x * sigmoid(x);
}

function layerNorm(x: number[], weight: number[], bias: number[], eps: number): number[] {
  const n = x.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += x[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - mean;
    sq += d * d;
  }
  const invStd = 1 / Math.sqrt(sq / n + eps);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    out[i] = (x[i] - mean) * invStd * weight[i] + bias[i];
  }
  return out;
}

function linearLayer(x: number[], w: number[][], b: number[]): number[] {
  const outDim = w.length;
  const inDim = x.length;
  const out = new Array<number>(outDim);
  for (let i = 0; i < outDim; i++) {
    const row = w[i];
    let acc = b[i];
    for (let j = 0; j < inDim; j++) {
      acc += row[j] * x[j];
    }
    out[i] = acc;
  }
  return out;
}

interface ImputedThermodynamics {
  temp850Eff: number;
  temp700Eff: number;
  temp500Eff: number;
  verticalVelocity700Eff: number;
  freezingLevelEff: number;
  snowLineEff: number;
  marmaraSstEff: number;
  westBlackSeaSstEff: number;
  etaProximityScore: number;
}

function computeImputedFields(features: BursaBrainLocationFeatures): ImputedThermodynamics {
  const elevationM = clamp(finiteOr(features.elevationM, 100), 0, 6000);
  const temp2mC = clamp(finiteOr(features.temp2mC, 10), -45, 50);

  const t850Raw = finiteOrNull(features.temp850C);
  const temp850Eff =
    t850Raw !== null
      ? clamp(t850Raw, -45, 40)
      : temp2mC - Math.max(0, 1480 - elevationM) * 0.0062;

  const t700Raw = finiteOrNull(features.temp700C);
  const temp700Eff =
    t700Raw !== null ? clamp(t700Raw, -55, 30) : temp850Eff - 9.2;

  const t500Raw = finiteOrNull(features.temp500C);
  const temp500Eff =
    t500Raw !== null ? clamp(t500Raw, -70, 15) : temp700Eff - 16.5;

  const w700Raw = finiteOrNull(features.verticalVelocity700Ms);
  const verticalVelocity700Eff = w700Raw !== null ? clamp(w700Raw, -10, 10) : 0.0;

  const fzlRaw = finiteOrNull(features.freezingLevelM);
  const freezingLevelEff =
    fzlRaw !== null
      ? clamp(fzlRaw, 0, 8000)
      : Math.max(0, elevationM + Math.max(0, temp2mC) / 0.0062);

  const snowLineRaw = finiteOrNull(features.snowLineM);
  const snowLineEff =
    snowLineRaw !== null
      ? clamp(snowLineRaw, 0, Math.max(0, freezingLevelEff))
      : Math.max(0, freezingLevelEff - 220);

  const marmaraRaw = finiteOrNull(features.marmaraSstC);
  const marmaraSstEff = marmaraRaw !== null ? clamp(marmaraRaw, -2, 35) : 13.5;

  const blackSeaRaw = finiteOrNull(features.westBlackSeaSstC);
  const westBlackSeaSstEff =
    blackSeaRaw !== null ? clamp(blackSeaRaw, -2, 35) : marmaraSstEff - 1.2;

  const etaRaw = finiteOrNull(features.etaMinutes);
  let etaProximityScore = 0.0;
  if (etaRaw !== null) {
    if (etaRaw === 0) {
      etaProximityScore = 1.0;
    } else if (etaRaw > 0) {
      etaProximityScore = Math.max(0, 1.0 - Math.min(180, etaRaw) / 180.0);
    }
  }

  return {
    temp850Eff,
    temp700Eff,
    temp500Eff,
    verticalVelocity700Eff,
    freezingLevelEff,
    snowLineEff,
    marmaraSstEff,
    westBlackSeaSstEff,
    etaProximityScore
  };
}

/**
 * Builds the exact 40-element feature vector matching `train_bursa_brain.py`
 * and `lib/bursa-brain-weights.json` (`SPEC.md` §3.2).
 */
export function buildBursaBrainFeatureVector(
  features: BursaBrainLocationFeatures
): number[] {
  const elevationM = Math.max(0, finiteOr(features.elevationM, 100));
  const temp2mC = clamp(finiteOr(features.temp2mC, 10), -45, 50);
  const wetBulbC = clamp(finiteOr(features.wetBulbC, temp2mC), -45, 45);
  const dewPointC = clamp(finiteOr(features.dewPointC, temp2mC - 2), -50, 45);
  const dewPointSpreadC = Math.max(0, temp2mC - dewPointC);
  const rhPct = clamp(finiteOr(features.rhPct, 70), 0, 100);
  const windSpeedKmh = Math.max(0, finiteOr(features.windSpeedKmh, 0));
  const windGustKmh = Math.max(windSpeedKmh, finiteOr(features.windGustKmh, windSpeedKmh));
  const pressureMslHpa = clamp(finiteOr(features.pressureMslHpa, 1013.25), 920, 1060);
  const pressureDelta3hHpa = clamp(finiteOr(features.pressureDelta3hHpa, 0), -25, 25);
  const precipMmHr = Math.max(0, finiteOr(features.precipMmHr, 0));
  const precip3hAccumMm = Math.max(0, finiteOr(features.precip3hAccumMm, 0));
  const precip24hAccumMm = Math.max(0, finiteOr(features.precip24hAccumMm, 0));
  const snowfallCmHr = Math.max(0, finiteOr(features.snowfallCmHr, 0));
  const radarDbz = clamp(finiteOr(features.radarDbz, 0), 0, 75);
  const radarGrowthDbzPerMin = clamp(finiteOr(features.radarGrowthDbzPerMin, 0), -1.0, 1.0);
  const radarAdvectionSpeedKmh = Math.max(0, finiteOr(features.radarAdvectionSpeedKmh, 0));
  const capeJkg = Math.max(0, finiteOr(features.capeJkg, 0));
  const cinJkg = clamp(finiteOr(features.cinJkg, 0), -600, 100);
  const liftedIndex = clamp(finiteOr(features.liftedIndex, 2), -20, 25);
  const kIndex = clamp(finiteOr(features.kIndex, 12), -30, 55);
  const lpiJkg = Math.max(0, finiteOr(features.lpiJkg, 0));
  const bulkShear06Kt = Math.max(0, finiteOr(features.bulkShear06Kt, 0));
  const meltingEnergyJkg = Math.max(0, finiteOr(features.meltingEnergyJkg, 0));
  const dualSeaFetchKm = Math.max(0, finiteOr(features.dualSeaFetchKm, 0));
  const dekActiveFlag = features.dekActive ? 1.0 : 0.0;
  const adaptiveZrMultiplier = clamp(finiteOr(features.adaptiveZrMultiplier, 1.0), 0.3, 3.0);

  const imp = computeImputedFields(features);
  const deltaTSst850 = imp.marmaraSstEff - imp.temp850Eff;

  const basinOneHot = BURSA_SUB_BASIN_ORDER.map((sb) =>
    features.subBasin === sb ? 1.0 : 0.0
  );

  const vec: number[] = [
    elevationM,
    temp2mC,
    wetBulbC,
    dewPointSpreadC,
    rhPct,
    windSpeedKmh,
    windGustKmh,
    pressureMslHpa,
    pressureDelta3hHpa,
    precipMmHr,
    precip3hAccumMm,
    precip24hAccumMm,
    snowfallCmHr,
    radarDbz,
    radarGrowthDbzPerMin,
    radarAdvectionSpeedKmh,
    capeJkg,
    cinJkg,
    liftedIndex,
    kIndex,
    lpiJkg,
    bulkShear06Kt,
    imp.temp850Eff,
    imp.temp700Eff,
    imp.temp500Eff,
    imp.verticalVelocity700Eff,
    imp.freezingLevelEff,
    imp.snowLineEff,
    meltingEnergyJkg,
    deltaTSst850,
    dualSeaFetchKm,
    dekActiveFlag,
    adaptiveZrMultiplier,
    imp.etaProximityScore,
    ...basinOneHot
  ];

  if (vec.length !== 40 || WEIGHTS.featureNames.length !== 40) {
    throw new Error(`Feature vector length mismatch: ${vec.length} vs 40`);
  }
  return vec;
}

function forwardHead(
  xNorm: number[],
  head: HeadWeights,
  eps: number
): { logit: number; probability: number } {
  const hIn = layerNorm(xNorm, head.lnInWeight, head.lnInBias, eps);
  const h1Raw = linearLayer(hIn, head.fc1Weight, head.fc1Bias);
  const h1 = h1Raw.map(silu);
  const h2Lin = linearLayer(h1, head.fc2Weight, head.fc2Bias);
  const h2Norm = layerNorm(h2Lin, head.lnMidWeight, head.lnMidBias, eps);
  const h2 = h2Norm.map(silu);

  let mlpOut = head.fc3Bias;
  for (let i = 0; i < h2.length; i++) {
    mlpOut += head.fc3Weight[i] * h2[i];
  }

  let skipOut = head.skipBias;
  for (let i = 0; i < xNorm.length; i++) {
    skipOut += head.skipWeight[i] * xNorm[i];
  }

  const logit = finiteOr(skipOut + mlpOut, 0);
  const probability = clamp(
    sigmoid((logit + finiteOr(head.plattBeta, 0)) / Math.max(1e-6, finiteOr(head.plattTau, 1))),
    0,
    1
  );
  return { logit, probability };
}

/**
 * Exposes raw logits and Platt-calibrated probabilities per phenomenon (used for cross-language
 * Python `torch` <-> TypeScript numerical parity verification).
 */
export function inferBursaBrainRawLogitsAndProbs(
  features: BursaBrainLocationFeatures
): Record<BursaPhenomenonId, { logit: number; probability: number }> {
  const vec = buildBursaBrainFeatureVector(features);
  const eps = Math.max(1e-8, finiteOr(WEIGHTS.layerNormEps, 1e-5));
  const xNorm = new Array<number>(40);
  for (let i = 0; i < 40; i++) {
    const mean = finiteOr(WEIGHTS.scalerMean[i], 0);
    const std = Number.isFinite(WEIGHTS.scalerStd[i]) && WEIGHTS.scalerStd[i] > 0
      ? WEIGHTS.scalerStd[i]
      : 1;
    xNorm[i] = finiteOr((vec[i] - mean) / std, 0);
  }

  const result = {} as Record<BursaPhenomenonId, { logit: number; probability: number }>;
  for (const phenom of BURSA_PHENOMENON_IDS) {
    result[phenom] = forwardHead(xNorm, WEIGHTS.heads[phenom], eps);
  }
  return result;
}

function evaluatePhysicsGate(
  phenomenon: BursaPhenomenonId,
  f: BursaBrainLocationFeatures,
  imp: ImputedThermodynamics
): boolean {
  const wetBulbC = clamp(finiteOr(f.wetBulbC, 15), -45, 45);
  const meltingEnergyJkg = clamp(finiteOr(f.meltingEnergyJkg, 0), 0, 2000);
  const precipMmHr = clamp(finiteOr(f.precipMmHr, 0), 0, 500);
  const precip3hAccumMm = clamp(finiteOr(f.precip3hAccumMm, 0), 0, 1500);
  const snowfallCmHr = clamp(finiteOr(f.snowfallCmHr, 0), 0, 200);
  const radarDbz = clamp(finiteOr(f.radarDbz, 0), 0, 75);
  const radarGrowthDbzPerMin = clamp(finiteOr(f.radarGrowthDbzPerMin, 0), -1.0, 1.0);
  const windSpeedKmh = clamp(finiteOr(f.windSpeedKmh, 0), 0, 400);
  const windGustKmh = Math.max(windSpeedKmh, clamp(finiteOr(f.windGustKmh, 0), 0, 400));
  const capeJkg = clamp(finiteOr(f.capeJkg, 0), 0, 10000);
  const kIndex = clamp(finiteOr(f.kIndex, 10), -30, 55);
  const lpiJkg = clamp(finiteOr(f.lpiJkg, 0), 0, 100);
  const w700 = clamp(finiteOrNull(f.verticalVelocity700Ms) ?? 0, -10, 10);
  const dualSeaFetchKm = clamp(finiteOr(f.dualSeaFetchKm, 0), 0, 500);

  switch (phenomenon) {
    case "snow":
      return (
        wetBulbC <= 1.2 &&
        meltingEnergyJkg <= 12.5 &&
        (precipMmHr >= 0.15 || radarDbz >= 16)
      );
    case "graupel":
      return (
        wetBulbC <= 2.2 &&
        (precipMmHr >= 0.1 || radarDbz >= 18) &&
        (capeJkg >= 45 || radarDbz >= 30 || w700 >= 0.12) &&
        imp.temp700Eff <= -7.0
      );
    case "heavy_large_flake_snow":
      return (
        wetBulbC >= -1.2 &&
        wetBulbC <= 1.1 &&
        meltingEnergyJkg <= 10.5 &&
        (precipMmHr >= 2.0 || snowfallCmHr >= 2.0 || radarDbz >= 26)
      );
    case "blizzard":
      return (
        wetBulbC <= 0.6 &&
        meltingEnergyJkg <= 12.5 &&
        (windSpeedKmh >= 34 || windGustKmh >= 52) &&
        (snowfallCmHr >= 0.8 || precipMmHr >= 1.0 || radarDbz >= 22)
      );
    case "extreme_rainfall":
      return (
        wetBulbC > 1.2 &&
        (precipMmHr >= 10.0 || precip3hAccumMm >= 22.0 || radarDbz >= 41)
      );
    case "flash_extreme_rainfall":
      return (
        wetBulbC > 1.5 &&
        (precipMmHr >= 18.0 ||
          radarDbz >= 46 ||
          (radarDbz >= 42 && radarGrowthDbzPerMin >= 0.08)) &&
        (capeJkg >= 250 || kIndex >= 26)
      );
    case "thunderstorm_lightning": {
      const deltaTSst850 = imp.marmaraSstEff - imp.temp850Eff;
      const dekActiveEffective =
        Boolean(f.dekActive) &&
        imp.temp850Eff <= -4.0 &&
        deltaTSst850 >= 12.0 &&
        dualSeaFetchKm >= 15 &&
        wetBulbC <= 2.5;
      const hasConvectiveEcho =
        radarDbz >= 35 ||
        precipMmHr >= 4.0 ||
        (dekActiveEffective && imp.temp700Eff <= -12.0 && radarDbz >= 29);
      const hasElectricalInstability =
        lpiJkg >= 0.25 ||
        capeJkg >= 180 ||
        radarDbz >= 38 ||
        (dekActiveEffective && imp.temp700Eff <= -12.0 && radarDbz >= 29);
      const hasGlaciationOrSevereConvectiveCore =
        imp.temp700Eff <= -6.0 ||
        imp.temp500Eff <= -16.0 ||
        (capeJkg >= 800 && lpiJkg >= 1.5 && radarDbz >= 44);
      return (
        hasConvectiveEcho &&
        hasElectricalInstability &&
        hasGlaciationOrSevereConvectiveCore
      );
    }
  }
}

function computeSeverityScore(
  phenomenon: BursaPhenomenonId,
  probability: number,
  confidence: number,
  f: BursaBrainLocationFeatures,
  physicsGatePassed: boolean
): number {
  const radarDbz = clamp(finiteOr(f.radarDbz, 0), 0, 75);
  const precipMmHr = clamp(finiteOr(f.precipMmHr, 0), 0, 500);
  const precip3h = clamp(finiteOr(f.precip3hAccumMm, 0), 0, 1500);
  const snowfallCmHr = clamp(finiteOr(f.snowfallCmHr, 0), 0, 200);
  const windGustKmh = clamp(finiteOr(f.windGustKmh, 0), 0, 400);
  const capeJkg = clamp(finiteOr(f.capeJkg, 0), 0, 10000);
  const lpiJkg = clamp(finiteOr(f.lpiJkg, 0), 0, 100);
  const safeProb = clamp(finiteOr(probability, 0), 0, 1);
  const safeConf = clamp(finiteOr(confidence, 0), 0, 1);

  let physicalIntensity = 0;
  switch (phenomenon) {
    case "snow":
      physicalIntensity = clamp(
        (snowfallCmHr / 5.0) * 0.55 + ((radarDbz - 15) / 22) * 0.45,
        0,
        1
      );
      break;
    case "graupel":
      physicalIntensity = clamp(
        ((radarDbz - 26) / 18) * 0.65 + (capeJkg / 220) * 0.35,
        0,
        1
      );
      break;
    case "heavy_large_flake_snow":
      physicalIntensity = clamp(
        (snowfallCmHr / 6.5) * 0.55 + ((radarDbz - 24) / 16) * 0.45,
        0,
        1
      );
      break;
    case "blizzard":
      physicalIntensity = clamp(
        ((windGustKmh - 45) / 45) * 0.55 + (snowfallCmHr / 5.0) * 0.45,
        0,
        1
      );
      break;
    case "extreme_rainfall":
      physicalIntensity = clamp(
        (precipMmHr / 28) * 0.45 + (precip3h / 60) * 0.30 + ((radarDbz - 38) / 16) * 0.25,
        0,
        1
      );
      break;
    case "flash_extreme_rainfall":
      physicalIntensity = clamp(
        (precipMmHr / 42) * 0.45 + ((radarDbz - 42) / 16) * 0.35 + (capeJkg / 1600) * 0.20,
        0,
        1
      );
      break;
    case "thunderstorm_lightning":
      physicalIntensity = clamp(
        (lpiJkg / 6.0) * 0.40 + (capeJkg / 1500) * 0.30 + ((radarDbz - 30) / 24) * 0.30,
        0,
        1
      );
      break;
  }

  const base =
    safeProb * 50 +
    safeConf * 25 +
    physicalIntensity * 25;
  const gated = physicsGatePassed ? base : base * 0.45;
  return Math.round(clamp(finiteOr(gated, 0), 0, 100));
}

function buildDriversTr(
  phenomenon: BursaPhenomenonId,
  f: BursaBrainLocationFeatures,
  imp: ImputedThermodynamics
): string[] {
  const drivers: string[] = [];
  const tw = finiteOr(f.wetBulbC, 0);
  const dbz = finiteOr(f.radarDbz, 0);
  const precip = finiteOr(f.precipMmHr, 0);
  const snowCm = finiteOr(f.snowfallCmHr, 0);
  const gust = finiteOr(f.windGustKmh, 0);
  const cape = finiteOr(f.capeJkg, 0);
  const lpi = finiteOr(f.lpiJkg, 0);
  const growth = finiteOr(f.radarGrowthDbzPerMin, 0);

  if (phenomenon === "snow") {
    drivers.push(`Tw ${tw.toFixed(1)}°C`);
    if (snowCm >= 0.3) drivers.push(`Kar ${snowCm.toFixed(1)} cm/sa`);
    if (f.dekActive && f.dualSeaFetchKm >= 25) {
      drivers.push(`DEK fetch ${Math.round(f.dualSeaFetchKm)} km`);
    } else if (dbz >= 16) {
      drivers.push(`${Math.round(dbz)} dBZ`);
    }
  } else if (phenomenon === "graupel") {
    drivers.push(`700 hPa ${imp.temp700Eff.toFixed(1)}°C`);
    if (dbz >= 25) drivers.push(`${Math.round(dbz)} dBZ konvektif çekirdek`);
    if (f.dekActive) drivers.push("Marmara DEK konveksiyonu");
    else if (cape >= 45) drivers.push(`CAPE ${Math.round(cape)} J/kg`);
  } else if (phenomenon === "heavy_large_flake_snow") {
    drivers.push(`İzotermal Tw ${tw.toFixed(1)}°C`);
    if (snowCm >= 1.5) drivers.push(`${snowCm.toFixed(1)} cm/sa yoğun kar`);
    if (dbz >= 26) drivers.push(`Bright-band ${Math.round(dbz)} dBZ`);
  } else if (phenomenon === "blizzard") {
    drivers.push(`Hamle ${Math.round(gust)} km/sa`);
    drivers.push(`Tw ${tw.toFixed(1)}°C`);
    if (snowCm >= 0.8 || dbz >= 22) drivers.push(`Görüş düşüren tipi (${Math.round(dbz)} dBZ)`);
  } else if (phenomenon === "extreme_rainfall") {
    if (precip >= 8) drivers.push(`Yağış ${precip.toFixed(1)} mm/sa`);
    if (f.precip3hAccumMm >= 18) drivers.push(`3sa ${f.precip3hAccumMm.toFixed(0)} mm`);
    if (dbz >= 38) drivers.push(`${Math.round(dbz)} dBZ`);
  } else if (phenomenon === "flash_extreme_rainfall") {
    if (precip >= 12) drivers.push(`Sağanak ${precip.toFixed(1)} mm/sa`);
    if (dbz >= 42) drivers.push(`${Math.round(dbz)} dBZ pik`);
    if (growth >= 0.06) drivers.push(`+${growth.toFixed(2)} dBZ/dk büyüme`);
    else if (cape >= 250) drivers.push(`CAPE ${Math.round(cape)} J/kg`);
  } else if (phenomenon === "thunderstorm_lightning") {
    if (f.dekActive && tw <= 1.5) drivers.push("Soğuk sezon DEK/kar orajı");
    if (lpi >= 0.25) drivers.push(`LPI ${lpi.toFixed(1)} J/kg`);
    if (cape >= 180) drivers.push(`CAPE ${Math.round(cape)} J/kg`);
    if (dbz >= 29) drivers.push(`${Math.round(dbz)} dBZ`);
  }

  return drivers.slice(0, 3);
}

/**
 * Evaluates all 7 meteorological phenomena individually for a single Bursa location.
 */
export function evaluateBursaBrain7Phenomena(
  features: BursaBrainLocationFeatures
): BursaBrainPointEvaluation {
  const normalizedEtaMinutes =
    features.etaMinutes !== null &&
    Number.isFinite(features.etaMinutes) &&
    features.etaMinutes >= 0
      ? features.etaMinutes
      : null;
  const normalizedFeatures =
    normalizedEtaMinutes === features.etaMinutes
      ? features
      : { ...features, etaMinutes: normalizedEtaMinutes };

  const imp = computeImputedFields(normalizedFeatures);
  const rawOutputs = inferBursaBrainRawLogitsAndProbs(normalizedFeatures);

  const precipMmHr = Math.max(0, finiteOr(normalizedFeatures.precipMmHr, 0));
  const radarDbz = Math.max(0, finiteOr(normalizedFeatures.radarDbz, 0));
  const etaVal = normalizedEtaMinutes;
  const adaptiveConfidence = clamp(finiteOr(normalizedFeatures.adaptiveConfidence, 0.5), 0, 1);

  // Hard Dry/Clear Suppression Invariant (SPEC.md §4.2)
  const hardDrySuppressed =
    precipMmHr < 0.05 && radarDbz < 12 && etaVal === null;

  const assessments = {} as Record<BursaPhenomenonId, BursaPhenomenonScore>;

  for (const phenomenon of BURSA_PHENOMENON_IDS) {
    const { probability: rawProb } = rawOutputs[phenomenon];
    const probability = Number(clamp(finiteOr(rawProb, 0), 0, 1).toFixed(4));
    const physicsGatePassed = evaluatePhysicsGate(phenomenon, normalizedFeatures, imp);

    // Combined confidence formula (SPEC.md §4.1)
    const modelSignalStrength = clamp(Math.abs(probability - 0.5) * 2, 0, 1);
    const physicsSupport = physicsGatePassed ? 0.85 : 0.20;
    const confidence = Number(
      clamp(
        finiteOr(
          0.45 * adaptiveConfidence + 0.35 * physicsSupport + 0.20 * modelSignalStrength,
          0
        ),
        0,
        0.99
      ).toFixed(4)
    );

    const thresh = PHENOMENON_THRESHOLDS[phenomenon];
    const thresholdCrossed =
      !hardDrySuppressed &&
      physicsGatePassed &&
      probability >= thresh.minProb &&
      confidence >= thresh.minConf;

    const severityScore = computeSeverityScore(
      phenomenon,
      probability,
      confidence,
      normalizedFeatures,
      physicsGatePassed
    );

    let warningTier: BursaPhenomenonScore["warningTier"] = "none";
    if (thresholdCrossed) {
      if (severityScore >= 78 || (probability >= 0.88 && confidence >= 0.78)) {
        warningTier = "severe";
      } else if (severityScore >= 56 || probability >= 0.72) {
        warningTier = "warning";
      } else {
        warningTier = "watch";
      }
    }

    assessments[phenomenon] = {
      phenomenon,
      labelTr: PHENOMENON_LABELS_TR[phenomenon],
      probability,
      severityScore,
      confidence,
      thresholdCrossed,
      warningTier,
      physicsGatePassed,
      driversTr: buildDriversTr(phenomenon, normalizedFeatures, imp)
    };
  }

  let dominantPhenomenon: BursaPhenomenonId | null = null;
  let bestRankScore = -1;
  for (const phenomenon of BURSA_PHENOMENON_IDS) {
    const score = assessments[phenomenon];
    if (!score.thresholdCrossed) continue;
    const rankScore =
      score.severityScore * 1.0 +
      score.probability * 15 +
      PHENOMENON_THRESHOLDS[phenomenon].priority * 2.5;
    if (rankScore > bestRankScore) {
      bestRankScore = rankScore;
      dominantPhenomenon = phenomenon;
    }
  }

  return {
    pointId: features.pointId,
    districtKey: features.districtKey,
    nameTr: features.nameTr,
    lat: finiteOr(features.lat, 40.2308),
    lon: finiteOr(features.lon, 29.0133),
    elevationM: Math.max(0, finiteOr(features.elevationM, 100)),
    dominantPhenomenon,
    assessments
  };
}

/**
 * Evaluates all 7 phenomena across the 22-point Bursa Cryosphere matrix.
 */
export function evaluateBursaBrainForMatrix22(
  points: readonly BursaBrainLocationFeatures[]
): BursaBrainPointEvaluation[] {
  return points.map((pt) => evaluateBursaBrain7Phenomena(pt));
}
