/**
 * ATMOS v5.0 — Calibrated-vs-Calibrated dProg/dt Lagged-Run Consistency & Anti-Flip-Flop Hysteresis Engine
 * File: lib/run-consistency.ts
 */

import { ATMOS_HTTP_USER_AGENT } from "./bursa-mesh";
import {
  clearOpenMeteoHostCircuit,
  getOpenMeteoCircuitRemainingMs,
  logOpenMeteoUpstreamFailure,
  parseOpenMeteoRetryAfterMs,
  rewriteOpenMeteoUrlForApiKey,
  tripOpenMeteoHostCircuit
} from "./open-meteo-client";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "./model-registry";
import type { CoreModelKey } from "./weather-types";

export type StabilityGrade = "LOCKED" | "CONVERGING" | "WATCH";

export interface LaggedModelSeries {
  modelKey: CoreModelKey | string;
  family: string;
  utcTimeIndex?: Map<string, number>;
  run0TempC: Array<number | null>;
  runMinus1TempC?: Array<number | null>;
  runMinus2TempC?: Array<number | null>;
  runMinus3TempC?: Array<number | null>;
  run0PrecipMm?: Array<number | null>;
  runMinus1PrecipMm?: Array<number | null>;
  runMinus2PrecipMm?: Array<number | null>;
  initCycleUtcHour?: number;
}

export interface PreBimodalTrendInput {
  candidateTempC: number;
  previousLockedTempC?: number | null;
  utcHourKey?: string;
  hourIndex: number;
  laggedModels: ReadonlyArray<LaggedModelSeries>;
}

export interface LiveAnchorVerification {
  liveObsTempC?: number | null;
  liveRadarRainMmHr?: number | null;
  liveGaugePrecipMmHr?: number | null;
  pressureTrend3hHpa?: number | null;
}

export interface HourlyConsistencyInput {
  leadHours: number;
  validTimeIso: string;
  utcHourKey?: string;
  candidateTempC: number;
  candidateIsWet: boolean;
  candidatePrecipMmHr: number;
  candidatePopPct: number;
  /** Calibrated R-1 temperature from persistent state ledger (preferred over raw NWP lag) */
  previousLockedTempC?: number | null;
  /** Calibrated R-2 temperature from persistent state ledger */
  previousLockedRunMinus2TempC?: number | null;
  previousLockedIsWet?: boolean | null;
  previousLockedPrecipMmHr?: number | null;
  ensembleTempIqrC?: number | null;
  laggedModels: LaggedModelSeries[];
  hourIndex: number;
  liveAnchor?: LiveAnchorVerification;
}

export interface HourlyConsistencyOutput {
  validTimeIso: string;
  finalTempC: number;
  finalIsWet: boolean;
  finalPrecipMmHr: number;
  finalPopPct: number;
  spinUpVetoApplied: boolean;
  hysteresisDamped: boolean;
  dProgDtTrendC: number;
  consecutiveRunLockCount: number;
  evidenceScore: number;
  stabilityGrade: StabilityGrade;
}

export interface ForecastStabilitySummary {
  overallStabilityPct: number;
  overallGrade: StabilityGrade;
  meanRunLockCount: number;
  blockedNoisyRevisionsCount: number;
  spinUpVetoesCount: number;
  badgeLabelTr: string;
}

const MODEL_RELIABILITY: Readonly<Record<string, number>> = Object.freeze({
  ecmwfIfs: 1.28,
  ecmwfAifs: 1.18,
  icon: 1.14,
  ukmo: 1.06,
  meteofrance: 1.02,
  gfs: 0.94,
  gem: 0.88,
  jma: 0.84
});

export function getSynopticCycleReliabilityWeight(initCycleUtcHour?: number): number {
  if (initCycleUtcHour === 0 || initCycleUtcHour === 12) return 1.3;
  if (initCycleUtcHour === 6 || initCycleUtcHour === 18) return 0.82;
  return 1.0;
}

/**
 * Faz E: İki-modlu (bimodal) çözücülerden ÖNCE gerçek dProg/dt momentum trendini (°C)
 * L4 kalibreli geçmiş kilit (`previousLockedTempC`) ve `laggedModels` (`R0 - R-1`)
 * çiftlerinden güvenli biçimde (`[-4.0, +4.0]` sıkıştırmalı) hesaplar.
 */
export function estimatePreBimodalDProgDtTrendC(
  input: PreBimodalTrendInput
): number {
  if (
    typeof input.candidateTempC !== "number" ||
    !Number.isFinite(input.candidateTempC)
  ) {
    return 0;
  }

  const ledgerDelta =
    typeof input.previousLockedTempC === "number" &&
    Number.isFinite(input.previousLockedTempC)
      ? input.candidateTempC - input.previousLockedTempC
      : null;

  let sumWeightedDiff = 0;
  let wPair = 0;
  const safeHourIndex =
    typeof input.hourIndex === "number" &&
    Number.isFinite(input.hourIndex) &&
    input.hourIndex >= 0
      ? Math.floor(input.hourIndex)
      : 0;

  if (Array.isArray(input.laggedModels)) {
    for (let i = 0; i < input.laggedModels.length; i++) {
      const m = input.laggedModels[i];
      if (!m || !Array.isArray(m.run0TempC)) continue;
      const idx =
        input.utcHourKey && m.utcTimeIndex instanceof Map
          ? (m.utcTimeIndex.get(input.utcHourKey) ?? safeHourIndex)
          : safeHourIndex;
      if (idx < 0) continue;

      const r0 = m.run0TempC[idx] ?? null;
      const r1 = m.runMinus1TempC?.[idx] ?? null;
      if (
        typeof r0 === "number" &&
        typeof r1 === "number" &&
        Number.isFinite(r0) &&
        Number.isFinite(r1)
      ) {
        const modelW = MODEL_RELIABILITY[m.modelKey] ?? 1.0;
        const cycleW = getSynopticCycleReliabilityWeight(m.initCycleUtcHour);
        const relW = modelW * cycleW;
        if (Number.isFinite(relW) && relW > 0) {
          sumWeightedDiff += relW * (r0 - r1);
          wPair += relW;
        }
      }
    }
  }

  const laggedDelta = wPair > 0 ? sumWeightedDiff / wPair : null;

  let raw: number;
  if (ledgerDelta !== null && laggedDelta !== null) {
    raw = 0.65 * ledgerDelta + 0.35 * laggedDelta;
  } else if (ledgerDelta !== null) {
    raw = ledgerDelta;
  } else if (laggedDelta !== null) {
    raw = laggedDelta;
  } else {
    return 0;
  }

  if (!Number.isFinite(raw)) return 0;
  const clamped = Math.max(-4.0, Math.min(4.0, raw));
  const rounded = Number(clamped.toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Fetches 4-generation lagged forecast trajectories (`temperature_2m` + `previous_day1..3`
 * and `precipitation` + `previous_day1..2`) for all 8 operational models in ONE HTTP call
 * from `https://previous-runs-api.open-meteo.com/v1/forecast`.
 */
export async function fetchOpenMeteoLaggedRuns(params: {
  lat: number;
  lon: number;
  elevationM?: number;
  forecastDays?: number;
  timeoutMs?: number;
}): Promise<Map<CoreModelKey, LaggedModelSeries>> {
  const result = new Map<CoreModelKey, LaggedModelSeries>();
  const apiModels = CORE_MODEL_KEYS.map((k) => CORE_MODEL_META[k].apiModel).join(",");
  const vars = [
    "temperature_2m",
    "temperature_2m_previous_day1",
    "temperature_2m_previous_day2",
    "temperature_2m_previous_day3",
    "precipitation",
    "precipitation_previous_day1",
    "precipitation_previous_day2"
  ].join(",");

  const days = params.forecastDays ?? 7;
  const timeoutMs = Math.min(5500, params.timeoutMs ?? 5200);
  const elevParam =
    params.elevationM !== undefined && Number.isFinite(params.elevationM)
      ? `&elevation=${Math.round(params.elevationM)}`
      : "";

  try {
    const rawUrl =
      `https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${params.lat.toFixed(4)}` +
      `&longitude=${params.lon.toFixed(4)}${elevParam}` +
      `&hourly=${vars}&forecast_days=${days}&timezone=GMT&models=${apiModels}`;
    const url = rewriteOpenMeteoUrlForApiKey(rawUrl);
    if (getOpenMeteoCircuitRemainingMs(url) > 0) {
      return result;
    }

    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": ATMOS_HTTP_USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      if (res.status === 429) {
        const raMs = parseOpenMeteoRetryAfterMs(res.headers?.get?.("retry-after"));
        tripOpenMeteoHostCircuit(url, raMs);
      }
      if (res.status === 429 || res.status >= 500) {
        await logOpenMeteoUpstreamFailure(url, res);
      }
      return result;
    }
    clearOpenMeteoHostCircuit(url);

    const json = (await res.json()) as {
      hourly?: Record<string, Array<number | string | null>>;
    };
    const h = json.hourly;
    if (!h || !Array.isArray(h.time)) return result;

    const utcTimeIndex = new Map<string, number>();
    (h.time as string[]).forEach((t, idx) => utcTimeIndex.set(String(t), idx));

    for (const key of CORE_MODEL_KEYS) {
      const meta = CORE_MODEL_META[key];
      const apiId = meta.apiModel;
      const r0 = h[`temperature_2m_${apiId}`] as Array<number | null> | undefined;
      if (!Array.isArray(r0)) continue;

      result.set(key, {
        modelKey: key,
        family: meta.family,
        utcTimeIndex,
        run0TempC: r0,
        runMinus1TempC: h[`temperature_2m_previous_day1_${apiId}`] as Array<number | null> | undefined,
        runMinus2TempC: h[`temperature_2m_previous_day2_${apiId}`] as Array<number | null> | undefined,
        runMinus3TempC: h[`temperature_2m_previous_day3_${apiId}`] as Array<number | null> | undefined,
        run0PrecipMm: h[`precipitation_${apiId}`] as Array<number | null> | undefined,
        runMinus1PrecipMm: h[`precipitation_previous_day1_${apiId}`] as Array<number | null> | undefined,
        runMinus2PrecipMm: h[`precipitation_previous_day2_${apiId}`] as Array<number | null> | undefined
      });
    }
  } catch {
    return result;
  }

  return result;
}

export function evaluateHourlyRunConsistency(input: HourlyConsistencyInput): HourlyConsistencyOutput {
  let finalTempC = input.candidateTempC;
  let finalIsWet = input.candidateIsWet;
  let finalPrecipMmHr = input.candidatePrecipMmHr;
  let finalPopPct = input.candidatePopPct;
  let spinUpVetoApplied = false;
  let hysteresisDamped = false;

  if (input.leadHours <= 2 && input.liveAnchor) {
    const liveT = input.liveAnchor.liveObsTempC;
    if (liveT !== null && liveT !== undefined && Number.isFinite(liveT)) {
      const obsBlendWeight = input.leadHours === 0 ? 0.92 : input.leadHours === 1 ? 0.58 : 0.28;
      if (Math.abs(finalTempC - liveT) >= 0.8) {
        spinUpVetoApplied = true;
      }
      if (input.leadHours === 0 || Math.abs(finalTempC - liveT) >= 1.6) {
        finalTempC = obsBlendWeight * liveT + (1 - obsBlendWeight) * finalTempC;
      }
    }

    const liveRain =
      input.liveAnchor.liveRadarRainMmHr ?? input.liveAnchor.liveGaugePrecipMmHr ?? null;
    if (liveRain !== null && Number.isFinite(liveRain) && input.leadHours <= 1) {
      const obsIsWet = liveRain >= 0.1;
      if (obsIsWet !== finalIsWet) {
        spinUpVetoApplied = true;
        finalIsWet = obsIsWet;
        finalPrecipMmHr = obsIsWet
          ? Math.max(0.15, 0.78 * liveRain + 0.22 * finalPrecipMmHr)
          : 0;
        finalPopPct = obsIsWet ? Math.max(78, finalPopPct) : Math.min(20, finalPopPct);
      }
    }
  }

  let sumPairR0 = 0;
  let sumPairR1 = 0;
  let wPair01 = 0;
  let sumPairR0For2 = 0;
  let sumPairR2 = 0;
  let wPair02 = 0;

  const monotonicFamilies = new Set<string>();
  const agreeingShiftFamilies = new Set<string>();
  let weightedLockNum = 0;
  let weightedLockDen = 0;
  let locked3PlusWeight = 0;

  for (const m of input.laggedModels) {
    const idx =
      input.utcHourKey && m.utcTimeIndex
        ? (m.utcTimeIndex.get(input.utcHourKey) ?? input.hourIndex)
        : input.hourIndex;
    const relW = getSynopticCycleReliabilityWeight(m.initCycleUtcHour);
    const r0 = m.run0TempC[idx] ?? null;
    const r1 = m.runMinus1TempC?.[idx] ?? null;
    const r2 = m.runMinus2TempC?.[idx] ?? null;
    const r3 = m.runMinus3TempC?.[idx] ?? null;

    if (r0 !== null && r1 !== null && Number.isFinite(r0) && Number.isFinite(r1)) {
      sumPairR0 += relW * r0;
      sumPairR1 += relW * r1;
      wPair01 += relW;

      const step01 = r0 - r1;
      if (r2 !== null && Number.isFinite(r2)) {
        const step12 = r1 - r2;
        if (Math.sign(step01) === Math.sign(step12) && Math.abs(step01) >= 0.35) {
          monotonicFamilies.add(m.family);
        }
      }
      let localLock = 1;
      if (Math.abs(r0 - r1) <= 0.9) {
        localLock = 2;
        if (r2 !== null && Number.isFinite(r2) && Math.abs(r1 - r2) <= 1.0) {
          localLock = 3;
          if (r3 !== null && Number.isFinite(r3) && Math.abs(r2 - r3) <= 1.1) {
            localLock = 4;
          }
        }
      }
      weightedLockNum += relW * localLock;
      weightedLockDen += relW;
      if (localLock >= 3) {
        locked3PlusWeight += relW;
      }
    }

    if (r0 !== null && r2 !== null && Number.isFinite(r0) && Number.isFinite(r2)) {
      sumPairR0For2 += relW * r0;
      sumPairR2 += relW * r2;
      wPair02 += relW;
    }
  }

  // Multi-family consensus lock: prevents 1 stubborn model out of 8 from reporting 4-run LOCKED when 7 models shifted!
  let runLockCounter = 1;
  if (weightedLockDen > 0) {
    const meanLock = weightedLockNum / weightedLockDen;
    const locked3Frac = locked3PlusWeight / weightedLockDen;
    runLockCounter = Math.max(1, Math.min(4, Math.round(meanLock)));
    if (runLockCounter >= 3 && locked3Frac < 0.5) {
      runLockCounter = 2;
    }
  }

  const alignedColdStartPrev1 =
    wPair01 > 0
      ? finalTempC - Math.max(-6.5, Math.min(6.5, sumPairR0 / wPair01 - sumPairR1 / wPair01))
      : null;
  const alignedColdStartPrev2 =
    wPair02 > 0
      ? finalTempC - Math.max(-7.5, Math.min(7.5, sumPairR0For2 / wPair02 - sumPairR2 / wPair02))
      : null;

  const laggedPrev1Temp =
    input.previousLockedTempC !== null && input.previousLockedTempC !== undefined
      ? input.previousLockedTempC
      : alignedColdStartPrev1;
  const laggedPrev2Temp =
    input.previousLockedRunMinus2TempC !== null && input.previousLockedRunMinus2TempC !== undefined
      ? input.previousLockedRunMinus2TempC
      : alignedColdStartPrev2;

  const dProgDtTrendC = laggedPrev1Temp !== null ? finalTempC - laggedPrev1Temp : 0;

  if (laggedPrev1Temp !== null) {
    for (const m of input.laggedModels) {
      const idx =
        input.utcHourKey && m.utcTimeIndex
          ? (m.utcTimeIndex.get(input.utcHourKey) ?? input.hourIndex)
          : input.hourIndex;
      const r0 = m.run0TempC[idx] ?? null;
      const r1 = m.runMinus1TempC?.[idx] ?? null;
      if (
        r0 !== null &&
        r1 !== null &&
        Number.isFinite(r0) &&
        Number.isFinite(r1) &&
        Math.sign(r0 - r1) === Math.sign(dProgDtTrendC) &&
        Math.abs(r0 - r1) >= 0.50
      ) {
        agreeingShiftFamilies.add(m.family);
      }
    }
  }

  let evidenceScore = 0;

  const isMonotonicMacro =
    monotonicFamilies.size >= 2 ||
    (laggedPrev1Temp !== null &&
      laggedPrev2Temp !== null &&
      Math.sign(finalTempC - laggedPrev1Temp) === Math.sign(laggedPrev1Temp - laggedPrev2Temp) &&
      Math.abs(laggedPrev1Temp - laggedPrev2Temp) >= 0.3);
  if (isMonotonicMacro) evidenceScore++;

  const iqrBounded = (input.ensembleTempIqrC ?? 1.8) <= 2.75;
  if (agreeingShiftFamilies.size >= 3 && iqrBounded) evidenceScore++;

  if (input.leadHours <= 18 && input.liveAnchor) {
    const dp3h = input.liveAnchor.pressureTrend3hHpa ?? 0;
    const liveT = input.liveAnchor.liveObsTempC;
    const radarWet = (input.liveAnchor.liveRadarRainMmHr ?? 0) >= 0.1;
    if (
      ((dProgDtTrendC < -0.6 || (finalIsWet && !input.previousLockedIsWet)) &&
        (dp3h <= -1.2 || radarWet)) ||
      (dProgDtTrendC > 0.6 &&
        liveT !== null &&
        liveT !== undefined &&
        laggedPrev1Temp !== null &&
        liveT > laggedPrev1Temp)
    ) {
      evidenceScore++;
    }
  } else if (input.leadHours > 18 && agreeingShiftFamilies.size >= 4) {
    evidenceScore++;
  }

  if (
    !spinUpVetoApplied &&
    laggedPrev1Temp !== null &&
    Math.abs(dProgDtTrendC) >= 0.90 &&
    evidenceScore < 2
  ) {
    hysteresisDamped = true;
    finalTempC = 0.72 * laggedPrev1Temp + 0.28 * finalTempC;
  }

  const prevWet =
    input.previousLockedIsWet !== null && input.previousLockedIsWet !== undefined
      ? input.previousLockedIsWet
      : (() => {
          let wetVotesR0 = 0;
          let wetVotesR1 = 0;
          let total = 0;
          for (const m of input.laggedModels) {
            const idx =
              input.utcHourKey && m.utcTimeIndex
                ? (m.utcTimeIndex.get(input.utcHourKey) ?? input.hourIndex)
                : input.hourIndex;
            const p0 = m.run0PrecipMm?.[idx];
            const p1 = m.runMinus1PrecipMm?.[idx];
            if (
              p0 !== null &&
              p0 !== undefined &&
              Number.isFinite(p0) &&
              p1 !== null &&
              p1 !== undefined &&
              Number.isFinite(p1)
            ) {
              total++;
              if (p0 >= 0.22) wetVotesR0++;
              if (p1 >= 0.22) wetVotesR1++;
            }
          }
          if (total < 3) return null;
          const shiftFrac = (wetVotesR0 - wetVotesR1) / total;
          if (Math.abs(shiftFrac) < 0.35) return finalIsWet;
          return wetVotesR1 / total >= 0.45;
        })();

  if (
    !spinUpVetoApplied &&
    prevWet !== null &&
    finalIsWet !== prevWet &&
    evidenceScore < 2 &&
    ((finalIsWet && finalPopPct < 66) || (!finalIsWet && finalPopPct > 30))
  ) {
    hysteresisDamped = true;
    finalIsWet = prevWet;
    if (!finalIsWet) {
      finalPrecipMmHr = 0;
      finalPopPct = Math.min(38, finalPopPct);
    } else {
      finalPrecipMmHr = Math.max(0.2, input.previousLockedPrecipMmHr ?? 0.35);
      finalPopPct = Math.max(52, finalPopPct);
    }
  }

  const stabilityGrade: StabilityGrade =
    runLockCounter >= 3 && Math.abs(dProgDtTrendC) <= 0.95
      ? "LOCKED"
      : runLockCounter >= 2 || evidenceScore >= 2
        ? "CONVERGING"
        : "WATCH";

  return {
    validTimeIso: input.validTimeIso,
    finalTempC: Number(finalTempC.toFixed(2)),
    finalIsWet,
    finalPrecipMmHr: Number((finalIsWet ? finalPrecipMmHr : 0).toFixed(2)),
    finalPopPct: Math.round(finalPopPct),
    spinUpVetoApplied,
    hysteresisDamped,
    dProgDtTrendC: Number(dProgDtTrendC.toFixed(2)),
    consecutiveRunLockCount: runLockCounter,
    evidenceScore,
    stabilityGrade
  };
}

export function summarizeForecastStability(
  steps: HourlyConsistencyOutput[],
  activeRegimeLabelTr?: string
): ForecastStabilitySummary {
  if (steps.length === 0) {
    return {
      overallStabilityPct: 100,
      overallGrade: "LOCKED",
      meanRunLockCount: 4,
      blockedNoisyRevisionsCount: 0,
      spinUpVetoesCount: 0,
      badgeLabelTr: "4 Koşu Kilitli"
    };
  }

  const lockedCount = steps.filter((s) => s.stabilityGrade === "LOCKED").length;
  const convergingCount = steps.filter((s) => s.stabilityGrade === "CONVERGING").length;
  const overallStabilityPct = Math.round(
    ((lockedCount + 0.65 * convergingCount) / steps.length) * 100
  );
  const meanRunLockCount = Number(
    (steps.reduce((acc, s) => acc + s.consecutiveRunLockCount, 0) / steps.length).toFixed(1)
  );
  const blockedNoisyRevisionsCount = steps.filter((s) => s.hysteresisDamped).length;
  const spinUpVetoesCount = steps.filter((s) => s.spinUpVetoApplied).length;

  const overallGrade: StabilityGrade =
    overallStabilityPct >= 75 ? "LOCKED" : overallStabilityPct >= 48 ? "CONVERGING" : "WATCH";

  const gradeText =
    overallGrade === "LOCKED"
      ? `${Math.round(meanRunLockCount)} Koşu Kilitli (%${overallStabilityPct})`
      : overallGrade === "CONVERGING"
        ? `Yakınsıyor (%${overallStabilityPct})`
        : "Cephe Geçişi İzleniyor";

  return {
    overallStabilityPct,
    overallGrade,
    meanRunLockCount,
    blockedNoisyRevisionsCount,
    spinUpVetoesCount,
    badgeLabelTr: activeRegimeLabelTr ? `${gradeText} · ${activeRegimeLabelTr}` : gradeText
  };
}
