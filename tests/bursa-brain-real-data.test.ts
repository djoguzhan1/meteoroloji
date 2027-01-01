import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  BURSA_BRAIN_FEATURE_NAMES,
  BURSA_BRAIN_MODEL_VERSION,
  BURSA_PHENOMENON_IDS,
  BURSA_SUB_BASIN_ORDER,
  buildBursaBrainFeatureVector,
  evaluateBursaBrain7Phenomena,
  evaluateBursaBrainForMatrix22,
  inferBursaBrainRawLogitsAndProbs,
  type BursaBrainLocationFeatures,
  type BursaPhenomenonId
} from "../lib/bursa-brain-engine";
import rawWeightsJson from "../lib/bursa-brain-weights.json";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import {
  projectPointTo2x2RadarGrid,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import { TURKEY_ICAO_WHITELIST_BY_PROVINCE } from "../lib/metar-verify";
import { verifyBursaImmutabilityManifest } from "../lib/provinces/bursa-vault-guard";
import {
  RAINVIEWER_DBZ_ANCHORS,
  rgbaPixelToScheme2DbzFast
} from "../lib/radar-palette";

const REPO_ROOT = path.resolve(__dirname, "..");
const ML_DIR = path.join(REPO_ROOT, "ml", "bursa-brain");
const CACHE_REAL_DIR = path.join(REPO_ROOT, ".cache", "bursa-brain-real");
const MANIFEST_PATH = path.join(CACHE_REAL_DIR, "bursa_real_manifest.json");
const CANDIDATE_WEIGHTS_PATH = path.join(CACHE_REAL_DIR, "candidate_weights.json");
const COLAB_PATH = path.join(ML_DIR, "bursa_brain_colab.ipynb");

interface HeadWeightsShape {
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

interface WeightsBundleShape {
  modelVersion: string;
  trainedAtIso: string;
  architecture: string;
  layerNormEps: number;
  featureNames: string[];
  subBasinOrder: string[];
  phenomenonOrder: string[];
  scalerMean: number[];
  scalerStd: number[];
  heads: Record<string, HeadWeightsShape>;
}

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
    adaptiveConfidence: 0.8,
    etaMinutes: null,
    ...overrides
  };
}

function assertWeightsBundleValid(bundle: WeightsBundleShape, label: string): void {
  expect(bundle.modelVersion, `${label}.modelVersion`).toBe("bursa-brain-v2.0");
  expect(bundle.architecture, `${label}.architecture`).toBe("ResidualLayerNormSiLUMLP_v1");
  expect(bundle.layerNormEps, `${label}.layerNormEps`).toBeCloseTo(1e-5, 10);
  expect(bundle.featureNames, `${label}.featureNames`).toEqual([...BURSA_BRAIN_FEATURE_NAMES]);
  expect(bundle.subBasinOrder, `${label}.subBasinOrder`).toEqual([...BURSA_SUB_BASIN_ORDER]);
  expect(bundle.phenomenonOrder, `${label}.phenomenonOrder`).toEqual([...BURSA_PHENOMENON_IDS]);

  expect(bundle.scalerMean).toHaveLength(40);
  expect(bundle.scalerStd).toHaveLength(40);
  for (let i = 0; i < 40; i++) {
    expect(Number.isFinite(bundle.scalerMean[i]), `${label}.scalerMean[${i}]`).toBe(true);
    expect(Number.isFinite(bundle.scalerStd[i]), `${label}.scalerStd[${i}]`).toBe(true);
    expect(bundle.scalerStd[i], `${label}.scalerStd[${i}] > 0`).toBeGreaterThan(0);
  }

  for (const pid of BURSA_PHENOMENON_IDS) {
    const h = bundle.heads[pid];
    expect(h, `${label}.heads.${pid}`).toBeDefined();
    expect(h.lnInWeight).toHaveLength(40);
    expect(h.lnInBias).toHaveLength(40);
    expect(h.fc1Weight).toHaveLength(48);
    expect(h.fc1Weight[0]).toHaveLength(40);
    expect(h.fc1Bias).toHaveLength(48);
    expect(h.fc2Weight).toHaveLength(24);
    expect(h.fc2Weight[0]).toHaveLength(48);
    expect(h.fc2Bias).toHaveLength(24);
    expect(h.lnMidWeight).toHaveLength(24);
    expect(h.lnMidBias).toHaveLength(24);
    expect(h.fc3Weight).toHaveLength(24);
    expect(Number.isFinite(h.fc3Bias)).toBe(true);
    expect(h.skipWeight).toHaveLength(40);
    expect(Number.isFinite(h.skipBias)).toBe(true);
    expect(Number.isFinite(h.plattBeta)).toBe(true);
    expect(Number.isFinite(h.plattTau)).toBe(true);
    expect(h.plattTau, `${label}.heads.${pid}.plattTau > 0`).toBeGreaterThan(0);
  }
}

function forwardBundleTs(
  bundle: WeightsBundleShape,
  features: BursaBrainLocationFeatures
): Record<BursaPhenomenonId, { logit: number; probability: number }> {
  const vec = buildBursaBrainFeatureVector(features);
  const eps = Number.isFinite(bundle.layerNormEps) ? bundle.layerNormEps : 1e-5;
  const xNorm = vec.map((v, i) => (v - bundle.scalerMean[i]) / bundle.scalerStd[i]);

  const sigmoid = (x: number) => 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, x))));
  const silu = (x: number) => x * sigmoid(x);
  const layerNorm = (x: number[], w: number[], b: number[]) => {
    const mean = x.reduce((a, c) => a + c, 0) / x.length;
    const varVal = x.reduce((a, c) => a + (c - mean) * (c - mean), 0) / x.length;
    const invStd = 1 / Math.sqrt(varVal + eps);
    return x.map((v, i) => (v - mean) * invStd * w[i] + b[i]);
  };
  const linear = (x: number[], w: number[][], b: number[]) =>
    w.map((row, i) => row.reduce((acc, wij, j) => acc + wij * x[j], b[i]));

  const out = {} as Record<BursaPhenomenonId, { logit: number; probability: number }>;
  for (const pid of BURSA_PHENOMENON_IDS) {
    const h = bundle.heads[pid];
    const hIn = layerNorm(xNorm, h.lnInWeight, h.lnInBias);
    const h1 = linear(hIn, h.fc1Weight, h.fc1Bias).map(silu);
    const h2 = layerNorm(linear(h1, h.fc2Weight, h.fc2Bias), h.lnMidWeight, h.lnMidBias).map(silu);
    const mlpOut = h.fc3Weight.reduce((acc, w, i) => acc + w * h2[i], h.fc3Bias);
    const skipOut = h.skipWeight.reduce((acc, w, i) => acc + w * xNorm[i], h.skipBias);
    const logit = skipOut + mlpOut;
    const probability = sigmoid((logit + h.plattBeta) / h.plattTau);
    out[pid] = { logit, probability };
  }
  return out;
}

describe("M3 — Bursa Brain Real-Data, Radar Alignment, Leakage & Parity Suite (Offline-Hermetic)", () => {
  it("1. validates lib/bursa-brain-weights.json (and cached manifest + candidate_weights.json when present) schema, finiteness & provenance", () => {
    assertWeightsBundleValid(rawWeightsJson as unknown as WeightsBundleShape, "lib/bursa-brain-weights.json");

    if (fs.existsSync(MANIFEST_PATH)) {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf-8")) as {
        modelVersion: string;
        featureNames: string[];
        subBasinOrder: string[];
        phenomenonOrder: string[];
        provenanceOrder: string[];
        radarProvenanceOrder: string[];
        tr16IcaoWhitelist: string[];
        nwpHostUsed: string;
        reanalysisSurrogatesUsed: boolean;
        totalSamples: number;
        provenanceCounts: Record<string, number>;
        radarProvenanceCounts: Record<string, number>;
        sourceCounts: Record<string, number>;
        splitCounts: Record<string, number>;
        realEmpiricalPositives?: Record<string, number>;
      };
      expect(manifest.modelVersion).toBe("bursa-brain-v2.0");
      expect(manifest.featureNames).toEqual([...BURSA_BRAIN_FEATURE_NAMES]);
      expect(manifest.subBasinOrder).toEqual([...BURSA_SUB_BASIN_ORDER]);
      expect(manifest.phenomenonOrder).toEqual([...BURSA_PHENOMENON_IDS]);
      expect(manifest.tr16IcaoWhitelist).toEqual(["LTBR"]);
      expect(manifest.nwpHostUsed).toBe("previous-runs-api.open-meteo.com");
      expect(manifest.reanalysisSurrogatesUsed).toBe(false);
      expect(manifest.totalSamples).toBeGreaterThan(72000);
      expect(manifest.provenanceCounts.REAL_OBSERVATION).toBeGreaterThan(0);
      expect(manifest.provenanceCounts.PHYSICS_COMBINATION_MATRIX).toBeGreaterThan(0);
      expect(manifest.sourceCounts.meteostat_17116).toBeGreaterThan(0);
      expect(manifest.sourceCounts.meteostat_LTBR0).toBeGreaterThan(0);
      expect(manifest.sourceCounts.iem_asos_LTBR).toBeGreaterThan(0);
      expect(manifest.sourceCounts.mgm_ledger_16).toBeGreaterThan(0);
      expect(manifest.splitCounts.train).toBeGreaterThan(0);
      expect(manifest.splitCounts.calibration).toBeGreaterThan(0);
      expect(manifest.splitCounts.test_val).toBeGreaterThan(0);
      expect(manifest.splitCounts.purged).toBeGreaterThan(0);
      expect(manifest.realEmpiricalPositives?.snow).toBeGreaterThanOrEqual(300);
      expect(manifest.realEmpiricalPositives?.thunderstorm_lightning).toBeGreaterThanOrEqual(200);
    }

    if (fs.existsSync(CANDIDATE_WEIGHTS_PATH)) {
      const cand = JSON.parse(fs.readFileSync(CANDIDATE_WEIGHTS_PATH, "utf-8")) as WeightsBundleShape & {
        realDataSummary: {
          tr16IcaoWhitelist: string[];
          nwpHostUsed: string;
          reanalysisSurrogatesUsed: boolean;
        };
        fullMatrixValidationMetrics: {
          perPhenomenon: Record<string, { rocAuc: number | null; brierScore: number; ece10Bin: number }>;
        };
        realObservedValidationMetrics: {
          perPhenomenon: Record<
            string,
            { positiveCount: number; negativeCount: number; rocAuc: number | null; brierScore: number }
          >;
        };
      };
      assertWeightsBundleValid(cand, "candidate_weights.json");
      expect(cand.realDataSummary.tr16IcaoWhitelist).toEqual(["LTBR"]);
      expect(cand.realDataSummary.nwpHostUsed).toBe("previous-runs-api.open-meteo.com");
      expect(cand.realDataSummary.reanalysisSurrogatesUsed).toBe(false);

      for (const pid of BURSA_PHENOMENON_IDS) {
        const mtx = cand.fullMatrixValidationMetrics.perPhenomenon[pid];
        expect(mtx.rocAuc).not.toBeNull();
        expect(mtx.rocAuc!).toBeGreaterThanOrEqual(0.94);
        expect(mtx.brierScore).toBeLessThanOrEqual(0.08);
        expect(mtx.ece10Bin).toBeLessThanOrEqual(0.06);

        const rm = cand.realObservedValidationMetrics.perPhenomenon[pid];
        expect(Number.isFinite(rm.brierScore)).toBe(true);
        if (rm.positiveCount === 0 || rm.negativeCount === 0) {
          expect(rm.rocAuc, `Single-class real ${pid} must have rocAuc === null`).toBeNull();
        } else {
          expect(rm.rocAuc).not.toBeNull();
          expect(rm.rocAuc!).toBeGreaterThanOrEqual(0.90);
          expect(rm.brierScore).toBeLessThanOrEqual(0.08);
        }
      }
    }
  });

  it("2. verifies Python <-> TypeScript RainViewer Scheme 2 LUT, 22-point 1024x1024 projection, and candidate weights parity < 1e-4", () => {
    const quadDek = selectBursa2x2RadarTileQuad(30);
    const quadLodos = selectBursa2x2RadarTileQuad(210);
    expect(quadDek.sector).toBe("NORTHERLY_DEK");
    expect(quadLodos.sector).toBe("SOUTHERLY_LODOS");

    const colorProbes: Array<[number, number, number, number]> = [
      ...RAINVIEWER_DBZ_ANCHORS.map((a): [number, number, number, number] => [a.r, a.g, a.b, 255]),
      [128, 128, 128, 255],
      [210, 195, 195, 255],
      [250, 204, 21, 10],
      [250, 204, 21, 58],
      [255, 0, 255, 255]
    ];

    const brainProbes: Record<string, BursaBrainLocationFeatures> = {
      kelesSnow: makeBaseFeatures({
        pointId: "tr-16-keles",
        districtKey: "keles",
        nameTr: "Keles",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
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
      inegolFlash: makeBaseFeatures({
        pointId: "bursa-inegol-tr",
        districtKey: "inegol",
        nameTr: "İnegöl",
        subBasin: "EAST_YENISEHIR_INEGOL",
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
      hardDryDecoy: makeBaseFeatures({
        precipMmHr: 0.03,
        radarDbz: 10.5,
        etaMinutes: null,
        capeJkg: 800,
        lpiJkg: 1.5,
        windGustKmh: 65
      })
    };

    const hasCandidate = fs.existsSync(CANDIDATE_WEIGHTS_PATH);
    const pyProbeScript = `
import json, sys
sys.path.insert(0, r"${ML_DIR}")
import real_data_pipeline as rdp
import train_bursa_brain as brain

payload = json.loads(sys.stdin.read())
proj_out = {}
for sector, oy in [("NORTHERLY_DEK", 47), ("SOUTHERLY_LODOS", 48)]:
    proj_out[sector] = [
        rdp.project_point_to_2x2_radar_grid(pt[4], pt[5], 73, oy)
        for pt in rdp.BURSA_22_POINTS
    ]

scheme2_out = [
    rdp.rgba_pixel_to_scheme2_dbz_fast(r, g, b, a)
    for (r, g, b, a) in payload["colors"]
]

cand_out = None
if payload["candPath"]:
    with open(payload["candPath"], "r", encoding="utf-8") as f:
        cand_bundle = json.load(f)
    cand_out = {
        k: {
            "vec": brain.build_feature_vector(v).tolist(),
            "preds": brain.infer_single_sample(cand_bundle, v),
        }
        for k, v in payload["brainProbes"].items()
    }

print(json.dumps({"proj": proj_out, "scheme2": scheme2_out, "cand": cand_out}))
`;

    const stdout = execFileSync("python", ["-c", pyProbeScript], {
      input: JSON.stringify({
        colors: colorProbes,
        candPath: hasCandidate ? CANDIDATE_WEIGHTS_PATH : null,
        brainProbes
      }),
      encoding: "utf8"
    });
    const pyRes = JSON.parse(stdout) as {
      proj: Record<
        "NORTHERLY_DEK" | "SOUTHERLY_LODOS",
        Array<{ px: number; py: number; metersPerPixel: number; inBounds: boolean }>
      >;
      scheme2: number[];
      cand: Record<
        string,
        {
          vec: number[];
          preds: Record<BursaPhenomenonId, { logit: number; probability: number }>;
        }
      > | null;
    };

    // Compare all 22 points across BOTH radar quads
    expect(BURSA_CRYOSPHERE_22_POINTS).toHaveLength(22);
    for (const q of [quadDek, quadLodos]) {
      const pyList = pyRes.proj[q.sector];
      expect(pyList).toHaveLength(22);
      for (let i = 0; i < 22; i++) {
        const pt = BURSA_CRYOSPHERE_22_POINTS[i];
        const tsProj = projectPointTo2x2RadarGrid(pt.lat, pt.lon, q.originTx, q.originTy);
        const pyProj = pyList[i];
        expect(tsProj.inBounds, `${pt.id} TS inBounds (${q.sector})`).toBe(true);
        expect(pyProj.inBounds, `${pt.id} PY inBounds (${q.sector})`).toBe(true);
        expect(tsProj.px).toBe(pyProj.px);
        expect(tsProj.py).toBe(pyProj.py);
        expect(Math.abs(tsProj.metersPerPixel - pyProj.metersPerPixel)).toBeLessThan(1e-6);
      }
    }

    // Compare Scheme 2 LUT decoding across anchor & edge-case RGBA colors
    for (let i = 0; i < colorProbes.length; i++) {
      const [r, g, b, a] = colorProbes[i];
      const tsDbz = rgbaPixelToScheme2DbzFast(r, g, b, a);
      const pyDbz = pyRes.scheme2[i];
      expect(Math.abs(tsDbz - pyDbz), `Scheme 2 mismatch at (${r},${g},${b},${a})`).toBeLessThan(1e-4);
    }

    // Compare Python <-> TypeScript feature vector, logit & calibrated prob (< 1e-4) on candidate_weights.json when present
    if (hasCandidate && pyRes.cand) {
      const candBundle = JSON.parse(fs.readFileSync(CANDIDATE_WEIGHTS_PATH, "utf-8")) as WeightsBundleShape;
      for (const [probeName, probe] of Object.entries(brainProbes)) {
        const tsVec = buildBursaBrainFeatureVector(probe);
        const pyVec = pyRes.cand[probeName].vec;
        for (let fi = 0; fi < 40; fi++) {
          expect(
            Math.abs(tsVec[fi] - pyVec[fi]),
            `${probeName} feature[${fi}] mismatch`
          ).toBeLessThan(1e-4);
        }

        const tsPreds = forwardBundleTs(candBundle, probe);
        const pyPreds = pyRes.cand[probeName].preds;
        for (const pid of BURSA_PHENOMENON_IDS) {
          expect(
            Math.abs(tsPreds[pid].logit - pyPreds[pid].logit),
            `${probeName}.${pid} candidate logit diff`
          ).toBeLessThan(1e-4);
          expect(
            Math.abs(tsPreds[pid].probability - pyPreds[pid].probability),
            `${probeName}.${pid} candidate prob diff`
          ).toBeLessThan(1e-4);
        }
      }
    }
  }, 25_000);

  it("3. verifies bursa_brain_colab.ipynb metadata, sync with .py files, and strict TR-16 LTBR-only isolation", () => {
    expect(fs.existsSync(COLAB_PATH)).toBe(true);
    const nb = JSON.parse(fs.readFileSync(COLAB_PATH, "utf-8")) as {
      nbformat: number;
      metadata: { accelerator?: string; colab?: { gpuType?: string } };
      cells: Array<{ id?: string; cell_type: string; source: string[] | string }>;
    };
    expect(nb.nbformat).toBe(4);
    expect(nb.cells.length).toBeGreaterThanOrEqual(6);
    expect(nb.metadata.accelerator).toBe("GPU");
    expect(nb.metadata.colab?.gpuType).toBe("T4");

    const nbText = nb.cells
      .map((c) => (Array.isArray(c.source) ? c.source.join("") : c.source))
      .join("\n");
    expect(nbText).not.toMatch(/[A-Za-z]:\\\\Users\\\\/);
    const skMod = ["sk", "learn"].join("");
    const skRegex = new RegExp(`\\b(?:import\\s+${skMod}|from\\s+${skMod})\\b`);
    expect(skRegex.test(nbText)).toBe(false);
    expect(nbText).toContain("import torch");
    for (const pid of BURSA_PHENOMENON_IDS) {
      expect(nbText).toContain(pid);
    }

    // Exact standalone source sync check between .py files and Colab notebook cells (pure TS, no python subprocess)
    const extractNotebookSourceConst = (cellId: string, varName: string): string => {
      const cell = nb.cells.find((c) => c.id === cellId);
      expect(cell, `Missing notebook cell ${cellId}`).toBeDefined();
      const cellSrc = Array.isArray(cell!.source) ? cell!.source.join("") : cell!.source;
      const assignLine = cellSrc
        .split(/\r?\n/)
        .find((line) => line.trimStart().startsWith(`${varName} = `));
      expect(assignLine, `Missing ${varName} assignment in ${cellId}`).toBeDefined();
      const eqIdx = assignLine!.indexOf("= ");
      return JSON.parse(assignLine!.slice(eqIdx + 2)) as string;
    };
    const rdpNb = extractNotebookSourceConst("bursa-brain-standalone-pipeline", "_RDP_SOURCE");
    const trNb = extractNotebookSourceConst("bursa-brain-standalone-trainer", "_TRAINER_SOURCE");
    const rdpDisk = fs.readFileSync(path.join(ML_DIR, "real_data_pipeline.py"), "utf-8");
    const trDisk = fs.readFileSync(path.join(ML_DIR, "train_bursa_brain.py"), "utf-8");
    expect(rdpNb === rdpDisk, "real_data_pipeline.py out of sync with Colab notebook").toBe(true);
    expect(trNb === trDisk, "train_bursa_brain.py out of sync with Colab notebook").toBe(true);

    // Strict TR-16 LTBR-only isolation across TypeScript whitelist and Python IEM parser
    expect(TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-16"]).toEqual(["LTBR"]);
    expect(rdpDisk).toContain('ALLOWED_IEM_STATION = "LTBR"');
    expect(rdpDisk).not.toContain("LTBG");
    expect(rdpDisk).not.toContain("LTFJ");
  });

  it("4. enforces zero banned reanalysis/archive-api tokens and zero sklearn imports across ml/bursa-brain/", () => {
    const archiveHostRegex = new RegExp(
      ["archive-api", "open-meteo", "com"].join("\\."),
      "i"
    );
    const era5LandRegex = new RegExp(["era5", "_land"].join(""), "i");
    const era5Regex = new RegExp(["er", "a5"].join(""), "i");
    const skMod = ["sk", "learn"].join("");
    const skRegex = new RegExp(`\\b(?:import\\s+${skMod}|from\\s+${skMod})\\b`);

    const files = fs
      .readdirSync(ML_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(py|ipynb)$/.test(e.name))
      .map((e) => path.join(ML_DIR, e.name));

    expect(files.length).toBeGreaterThanOrEqual(4);
    if (fs.existsSync(MANIFEST_PATH)) {
      files.push(MANIFEST_PATH);
    }

    for (const filePath of files) {
      const text = fs.readFileSync(filePath, "utf-8");
      const rel = path.relative(REPO_ROOT, filePath);
      expect(archiveHostRegex.test(text), `Banned archive-api host in ${rel}`).toBe(false);
      expect(era5LandRegex.test(text), `Banned era5_land token in ${rel}`).toBe(false);
      expect(era5Regex.test(text), `Banned era5 token in ${rel}`).toBe(false);
      if (/\.(py|ipynb)$/.test(filePath)) {
        expect(skRegex.test(text), `Forbidden ML import in ${rel}`).toBe(false);
      }
    }
  });

  it("5. verifies lib/bursa-brain-engine.ts (7 phenomena, co-occurrences, decoys, null-imputation, 22-point matrix), RED-05, and 11 frozen SHA-256 files", () => {
    expect(BURSA_BRAIN_MODEL_VERSION).toBe("bursa-brain-v2.0");

    // All 7 individual phenomena + co-occurrences
    const blizzardSnow = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        pointId: "bursa-uludag-tr",
        districtKey: "uludag",
        nameTr: "Uludağ (Oteller / Zirve)",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        elevationM: 1850,
        temp2mC: -7.5,
        wetBulbC: -8.1,
        dewPointC: -8.8,
        rhPct: 92,
        windSpeedKmh: 58,
        windGustKmh: 86,
        precipMmHr: 3.4,
        precip3hAccumMm: 9.2,
        snowfallCmHr: 4.5,
        radarDbz: 32,
        temp850C: -9.2,
        temp700C: -18.5,
        temp500C: -35.0,
        meltingEnergyJkg: 0,
        dekActive: true,
        dualSeaFetchKm: 95,
        etaMinutes: 0
      })
    );
    expect(blizzardSnow.assessments.snow.thresholdCrossed).toBe(true);
    expect(blizzardSnow.assessments.blizzard.thresholdCrossed).toBe(true);
    expect(blizzardSnow.dominantPhenomenon).toBe("blizzard");

    // DEK Thundersnow + Graupel co-occurrence
    const dekThundersnow = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        pointId: "bursa-mudanya-tr",
        districtKey: "mudanya",
        nameTr: "Mudanya",
        subBasin: "MARMARA_COAST_GULF",
        elevationM: 15,
        temp2mC: 1.0,
        wetBulbC: 0.0,
        dewPointC: -1.0,
        rhPct: 87,
        windSpeedKmh: 28,
        windGustKmh: 45,
        precipMmHr: 4.2,
        precip3hAccumMm: 8.5,
        snowfallCmHr: 3.1,
        radarDbz: 38,
        capeJkg: 195,
        lpiJkg: 1.5,
        kIndex: 25,
        temp850C: -9.5,
        temp700C: -20.0,
        temp500C: -37.5,
        verticalVelocity700Ms: 0.38,
        meltingEnergyJkg: 2.0,
        marmaraSstC: 10.0,
        dualSeaFetchKm: 120,
        dekActive: true,
        etaMinutes: 0
      })
    );
    expect(dekThundersnow.assessments.snow.thresholdCrossed).toBe(true);
    expect(dekThundersnow.assessments.graupel.thresholdCrossed).toBe(true);
    expect(dekThundersnow.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);

    // Lapa Lapa heavy large-flake snow
    const lapa = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        temp2mC: 0.6,
        wetBulbC: 0.1,
        dewPointC: -0.3,
        rhPct: 95,
        windSpeedKmh: 10,
        windGustKmh: 18,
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
      })
    );
    expect(lapa.assessments.heavy_large_flake_snow.thresholdCrossed).toBe(true);

    // Extreme rainfall (Nilüfer sustained heavy rain)
    const extremeRain = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        pointId: "bursa-nilufer-tr",
        districtKey: "nilufer",
        nameTr: "Nilüfer",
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
      })
    );
    expect(extremeRain.assessments.extreme_rainfall.thresholdCrossed).toBe(true);
    expect(extremeRain.assessments.snow.thresholdCrossed).toBe(false);

    // Flash Extreme Rainfall + Thunderstorm co-occurrence (İnegöl convective burst)
    const flashBurstFeatures = makeBaseFeatures({
      pointId: "bursa-inegol-tr",
      districtKey: "inegol",
      nameTr: "İnegöl",
      subBasin: "EAST_YENISEHIR_INEGOL",
      elevationM: 295,
      temp2mC: 22.0,
      wetBulbC: 18.2,
      dewPointC: 16.4,
      rhPct: 72,
      windSpeedKmh: 18,
      windGustKmh: 48,
      precipMmHr: 34.0,
      precip3hAccumMm: 62.0,
      precip24hAccumMm: 92.0,
      radarDbz: 54,
      radarGrowthDbzPerMin: 0.12,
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
    });
    const flashBurst = evaluateBursaBrain7Phenomena(flashBurstFeatures);
    expect(flashBurst.assessments.flash_extreme_rainfall.thresholdCrossed).toBe(true);
    expect(flashBurst.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);

    // Humid 3-way co-occurrence (td_spread < 5.0 -> extreme_rainfall + flash_extreme_rainfall + thunderstorm_lightning)
    const humidCoBurstFeatures = makeBaseFeatures({
      pointId: "bursa-inegol-tr",
      districtKey: "inegol",
      nameTr: "İnegöl",
      subBasin: "EAST_YENISEHIR_INEGOL",
      elevationM: 295,
      temp2mC: 21.0,
      wetBulbC: 18.6,
      dewPointC: 17.5,
      rhPct: 80,
      windSpeedKmh: 18,
      windGustKmh: 48,
      precipMmHr: 32.0,
      precip3hAccumMm: 56.0,
      precip24hAccumMm: 86.0,
      radarDbz: 53,
      radarGrowthDbzPerMin: 0.12,
      capeJkg: 1350,
      cinJkg: -15,
      liftedIndex: -4.6,
      kIndex: 33,
      lpiJkg: 5.0,
      bulkShear06Kt: 28,
      temp850C: 13.0,
      temp700C: -7.0,
      temp500C: -18.5,
      verticalVelocity700Ms: 0.50,
      meltingEnergyJkg: 500,
      etaMinutes: 0
    });
    const humidCoBurst = evaluateBursaBrain7Phenomena(humidCoBurstFeatures);
    expect(humidCoBurst.assessments.extreme_rainfall.thresholdCrossed).toBe(true);
    expect(humidCoBurst.assessments.flash_extreme_rainfall.thresholdCrossed).toBe(true);
    expect(humidCoBurst.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);
    if (fs.existsSync(CANDIDATE_WEIGHTS_PATH)) {
      const candBundle = JSON.parse(fs.readFileSync(CANDIDATE_WEIGHTS_PATH, "utf-8")) as WeightsBundleShape;
      const candCo = forwardBundleTs(candBundle, humidCoBurstFeatures);
      expect(candCo.extreme_rainfall.probability).toBeGreaterThan(0.60);
      expect(candCo.flash_extreme_rainfall.probability).toBeGreaterThan(0.64);
      expect(candCo.thunderstorm_lightning.probability).toBeGreaterThan(0.58);
    }

    // Decoys: virga/Lodos Foehn, warm-top non-glaciated, and Hard Dry invariant
    const virga = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        temp2mC: 16.5,
        wetBulbC: 9.0,
        dewPointC: 1.5,
        rhPct: 36,
        windSpeedKmh: 38,
        windGustKmh: 66,
        precipMmHr: 0.02,
        radarDbz: 21,
        etaMinutes: 0
      })
    );
    expect(virga.dominantPhenomenon).toBeNull();

    const warmTop = evaluateBursaBrain7Phenomena(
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
    expect(warmTop.assessments.thunderstorm_lightning.thresholdCrossed).toBe(false);

    const hardDry = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        precipMmHr: 0.04,
        radarDbz: 11.9,
        etaMinutes: null,
        capeJkg: 950,
        lpiJkg: 2.0,
        windGustKmh: 75,
        adaptiveConfidence: 0.99
      })
    );
    expect(hardDry.dominantPhenomenon).toBeNull();
    for (const pid of BURSA_PHENOMENON_IDS) {
      expect(hardDry.assessments[pid].thresholdCrossed).toBe(false);
    }

    // Null-imputation check
    const nullEv = evaluateBursaBrain7Phenomena(
      makeBaseFeatures({
        pointId: "bursa-uludag-tr",
        districtKey: "uludag",
        nameTr: "Uludağ (Oteller / Zirve)",
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        elevationM: 1850,
        temp2mC: -5.2,
        wetBulbC: -5.8,
        dewPointC: -6.4,
        rhPct: 91,
        precipMmHr: 2.6,
        precip3hAccumMm: 6.8,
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
        etaMinutes: 15
      })
    );
    expect(nullEv.assessments.snow.thresholdCrossed).toBe(true);

    // 22-point matrix evaluation
    const matrix22 = evaluateBursaBrainForMatrix22(
      BURSA_CRYOSPHERE_22_POINTS.map((pt) =>
        makeBaseFeatures({
          pointId: pt.id,
          districtKey: pt.districtKey,
          nameTr: pt.nameTr,
          subBasin: pt.subBasin,
          lat: pt.lat,
          lon: pt.lon,
          elevationM: pt.elevationM,
          temp2mC: pt.elevationM >= 1000 ? -4.0 : 1.5,
          wetBulbC: pt.elevationM >= 1000 ? -4.6 : 0.4,
          dewPointC: pt.elevationM >= 1000 ? -5.2 : -0.4,
          rhPct: 91,
          precipMmHr: 3.0,
          snowfallCmHr: 2.8,
          radarDbz: 29,
          meltingEnergyJkg: pt.elevationM >= 1000 ? 0 : 4.0,
          etaMinutes: 0
        })
      )
    );
    expect(matrix22).toHaveLength(22);

    // RED-05: lib/bursa-brain-engine.ts must remain pure TS with zero node:* imports
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, "lib", "bursa-brain-engine.ts"), "utf-8");
    expect(engineSrc).not.toMatch(/from\s+["']node:/);
    expect(engineSrc).not.toMatch(/require\(["']node:/);

    // Also verify inferBursaBrainRawLogitsAndProbs finite outputs on base probe
    const rawOut = inferBursaBrainRawLogitsAndProbs(makeBaseFeatures());
    for (const pid of BURSA_PHENOMENON_IDS) {
      expect(Number.isFinite(rawOut[pid].logit)).toBe(true);
      expect(Number.isFinite(rawOut[pid].probability)).toBe(true);
    }

    // 11 SHA-256 frozen files intact
    const immutability = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(immutability.ok).toBe(true);
    expect(immutability.checkedCount).toBe(11);
    expect(immutability.violations).toEqual([]);
  });

  it("6. evaluates candidate_weights.json through TypeScript evaluateBursaBrain7Phenomena for inegolFlashBurst (rhPct=72, td_spread=5.6)", async () => {
    if (!fs.existsSync(CANDIDATE_WEIGHTS_PATH)) {
      return;
    }
    const candBundle = JSON.parse(
      fs.readFileSync(CANDIDATE_WEIGHTS_PATH, "utf-8")
    ) as WeightsBundleShape;

    const inegolFlashBurst = makeBaseFeatures({
      pointId: "bursa-inegol-tr",
      districtKey: "inegol",
      nameTr: "İnegöl",
      subBasin: "EAST_YENISEHIR_INEGOL",
      elevationM: 295,
      temp2mC: 22.0,
      wetBulbC: 18.2,
      dewPointC: 16.4, // td_spread = 5.6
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
    });

    vi.resetModules();
    vi.doMock("../lib/bursa-brain-weights.json", () => ({ default: candBundle }));
    try {
      const { evaluateBursaBrain7Phenomena: evaluateCandidate7Phenomena } = await import(
        "../lib/bursa-brain-engine"
      );
      const res = evaluateCandidate7Phenomena(inegolFlashBurst);
      expect(res.assessments.extreme_rainfall.thresholdCrossed).toBe(true);
      expect(res.assessments.extreme_rainfall.probability).toBeGreaterThanOrEqual(0.75);
      expect(res.assessments.flash_extreme_rainfall.thresholdCrossed).toBe(true);
      expect(res.assessments.flash_extreme_rainfall.probability).toBeGreaterThanOrEqual(0.75);
      expect(res.assessments.thunderstorm_lightning.thresholdCrossed).toBe(true);
      expect(res.assessments.thunderstorm_lightning.probability).toBeGreaterThanOrEqual(0.75);
    } finally {
      vi.doUnmock("../lib/bursa-brain-weights.json");
      vi.resetModules();
    }
  });
});
