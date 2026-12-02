/**
 * ATMOS CRYOSPHERE v6.2 — Faz K3: `memberKey`-Aligned 212-Member `(T_k, P_k)` Quantum Snow Simulator
 * (`lib/bursa-quantum-snow.ts`)
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports (safe for Server & Client bundles, `RED-05` compliant).
 * ZERO mutations to the 11 SHA-256 frozen Bursa files (`lib/provinces/bursa-vault-guard.ts`).
 *
 * Eliminates the classic marginal-product ensemble bug (`P(precip) × P(cold)` inventing snow from
 * uncorrelated cold-dry + warm-wet members) by matching EVERY ensemble member strictly by `memberKey`
 * (`temperature_2m_<memberKey>` <-> `precipitation_<memberKey>`), computing:
 *  1. Joint hourly `airSnowProbPct` & `airSnowP10 / P50 / P90` + `groundSnowP10 / P50 / P90`
 *  2. Horizon cumulative (`24h`, `72h`, `168h`) `P10 / P50 / P90` sticking snow (cm) & exact
 *     exceedance probabilities `P(>=1 / >=5 / >=15 / >=30 cm)`
 *  3. `±0.5°C` Knife-Edge Sensitivity Derivative (`∂Kar/∂T`)
 *  4. 5 Snow Crystal Habits (`dendrite`, `plate`, `needle`, `wet_aggregate`, `graupel`)
 *  5. Wet Snow Structural Load (`kg/m²`, roof/greenhouse collapse risk)
 *  6. Exact Sub-Hourly Asphalt Sticking Minute (`asphaltStickIso`)
 *  7. Uludağ Alpine Powder Score (`0..100`)
 */

import { wetBulbStullC } from "./thermo-cape";

export interface PairedEnsembleMemberSample {
  memberKey: string;
  weight: number;
  tempC: number;
  precipMmHr: number;
}

export interface PairedEnsembleColumnSeries {
  memberKey: string;
  weight: number;
  tempCol: Array<number | null>;
  precipCol: Array<number | null>;
}

/**
 * Matches Open-Meteo ensemble columns (`temperature_2m_<memberKey>` <-> `precipitation_<memberKey>`)
 * strictly by `memberKey` — completely immune to object key order or missing single-variable columns!
 */
export function buildMemberKeyPairedEnsembleColumns(
  hourly: Record<string, unknown> | null | undefined,
  weightResolver: (columnKey: string) => number
): PairedEnsembleColumnSeries[] {
  if (!hourly || typeof hourly !== "object") return [];
  const tempByKey = new Map<string, { col: Array<number | null>; weight: number }>();
  const precipByKey = new Map<string, Array<number | null>>();

  for (const [key, val] of Object.entries(hourly)) {
    if (!Array.isArray(val)) continue;
    if (key.startsWith("temperature_2m_")) {
      const mKey = key.slice("temperature_2m_".length);
      if (mKey) {
        tempByKey.set(mKey, {
          col: val as Array<number | null>,
          weight: weightResolver(key)
        });
      }
    } else if (key.startsWith("precipitation_")) {
      const mKey = key.slice("precipitation_".length);
      if (mKey) {
        precipByKey.set(mKey, val as Array<number | null>);
      }
    }
  }

  const paired: PairedEnsembleColumnSeries[] = [];
  for (const [memberKey, tempEntry] of tempByKey.entries()) {
    const precipCol = precipByKey.get(memberKey);
    if (!precipCol) continue;
    paired.push({
      memberKey,
      weight: tempEntry.weight,
      tempCol: tempEntry.col,
      precipCol
    });
  }
  return paired;
}

/** Reads all valid finite `(T_k + tempShiftC, P_k)` pairs at row index `idx`. */
export function readPairedEnsembleRowAtHour(
  pairedCols: ReadonlyArray<PairedEnsembleColumnSeries>,
  idx: number | undefined,
  tempShiftC = 0
): PairedEnsembleMemberSample[] | null {
  if (idx === undefined || pairedCols.length === 0) return null;
  const shift = Number.isFinite(tempShiftC) ? tempShiftC : 0;
  const out: PairedEnsembleMemberSample[] = [];
  for (let i = 0; i < pairedCols.length; i++) {
    const c = pairedCols[i];
    const t = c.tempCol[idx];
    const p = c.precipCol[idx];
    if (typeof t === "number" && Number.isFinite(t) && typeof p === "number" && Number.isFinite(p)) {
      out.push({
        memberKey: c.memberKey,
        weight: c.weight,
        tempC: Number((t + shift).toFixed(2)),
        precipMmHr: Math.max(0, p)
      });
    }
  }
  return out.length > 0 ? out : null;
}

export type SnowCrystalHabit =
  | "dendrite"
  | "plate"
  | "needle"
  | "wet_aggregate"
  | "graupel";

export interface SnowCrystalHabitInfo {
  habit: SnowCrystalHabit;
  labelTr: string;
  typicalSlrRange: [number, number];
}

export type WetSnowLoadRisk = "low" | "moderate" | "high" | "critical";

export interface JointHourlyQuantumSnowResult {
  matchedMemberCount: number;
  /** True joint probability `P(airSnow_k >= 0.05 cm)` across `memberKey`-aligned `(T_k, P_k)` pairs */
  jointAirSnowProbPct: number;
  /** True joint probability `P(groundSnow_k >= 0.05 cm)` */
  jointGroundSnowProbPct: number;
  airSnowP10Cm: number;
  airSnowP50Cm: number;
  airSnowP90Cm: number;
  groundSnowP10Cm: number;
  groundSnowP50Cm: number;
  groundSnowP90Cm: number;
}

export interface QuantumHorizonSnowStats {
  p10Cm: number;
  p50Cm: number;
  p90Cm: number;
  probGe1CmPct: number;
  probGe5CmPct: number;
  probGe15CmPct: number;
  probGe30CmPct: number;
}

export interface KnifeEdgeSensitivityResult {
  snowAtMinus05Cm: number;
  snowAtBaseCm: number;
  snowAtPlus05Cm: number;
  /** `∂Kar/∂T` magnitude in cm per 1°C cooling (`snowAtMinus05Cm - snowAtPlus05Cm`) */
  deltaCmPerDegC: number;
  isKnifeEdge: boolean;
}

export interface QuantumSnowTimelineHourInput {
  timeIso: string;
  leadHour: number;
  temp2mC: number;
  rh2mPct: number;
  wetBulbC: number;
  windSpeedKmh: number;
  precipMmHr: number;
  soilTempC: number;
  roadTempC: number;
  roadSnowDepthCm: number;
  groundSnowCm: number;
  snowpackDepthCm: number;
  slr: number;
  temp700C?: number | null;
  capeJkg?: number;
  verticalVelocity700Ms?: number | null;
  isDekActive?: boolean;
  columnPhase?: "snow" | "sleet" | "freezing_rain" | "rain";
  meltingEnergyJkg?: number;
  pairedMembers?: ReadonlyArray<PairedEnsembleMemberSample> | null;
}

export interface BursaQuantumSnowSummary {
  matchedMemberCount: number;
  horizon24h: QuantumHorizonSnowStats;
  horizon72h: QuantumHorizonSnowStats;
  horizon168h: QuantumHorizonSnowStats;
  knifeEdge72h: KnifeEdgeSensitivityResult;
  dominantCrystalHabit: SnowCrystalHabitInfo;
  maxWetSnowLoadKgM2: number;
  wetSnowLoadRisk: WetSnowLoadRisk;
  asphaltStickIso: string | null;
  asphaltStickLeadMinutes: number | null;
  uludagPowderScore: number;
  uludagPowderLabelTr: string;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function weightedQuantile(
  entries: ReadonlyArray<{ value: number; weight: number }>,
  q: number
): number {
  if (entries.length === 0) return 0;
  const sorted = [...entries].sort((a, b) => a.value - b.value);
  const totalW = sorted.reduce((acc, e) => acc + Math.max(0, e.weight), 0);
  if (totalW <= 0) {
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].value;
  }
  const target = clamp(q, 0, 1) * totalW;
  let cum = 0;
  for (let i = 0; i < sorted.length; i++) {
    cum += Math.max(0, sorted[i].weight);
    if (cum >= target) return sorted[i].value;
  }
  return sorted[sorted.length - 1].value;
}

/**
 * Computes snow mass fraction `[0..1]` and dynamic SLR for an individual ensemble member
 * from its coupled wet-bulb temperature `twC`, 700 hPa temperature, and surface wind.
 */
function memberSnowFractionAndSlr(
  twC: number,
  temp700C: number | null | undefined,
  windSpeedKmh: number,
  baseSlr: number
): { snowFrac: number; slr: number } {
  let snowFrac = 0;
  if (twC <= 0.15) {
    snowFrac = 1.0;
  } else if (twC <= 1.55) {
    // Smooth sigmoid transition across sleet band (0.15..1.55°C Tw)
    snowFrac = clamp(1 - (twC - 0.15) / 1.4, 0, 1);
  }
  if (snowFrac <= 0) return { snowFrac: 0, slr: 0 };

  let slr = baseSlr >= 5 ? baseSlr : 10;
  if (twC <= -4.0) slr = Math.max(slr, 14.5);
  else if (twC <= -1.5) slr = Math.max(slr, 12.0);
  else if (twC > 0.3) slr = Math.min(slr, 8.0);

  if (typeof temp700C === "number" && temp700C <= -12 && temp700C >= -18 && twC <= -0.5) {
    slr = Math.min(22, slr * 1.18);
  }
  if (windSpeedKmh >= 38) {
    slr = Math.max(6, slr * 0.86);
  }
  return { snowFrac, slr: clamp(slr, 5, 22) };
}

/**
 * Estimates surface ground sticking efficiency `[0..1]` for an individual ensemble member
 * based on its own wet-bulb temperature, current soil temperature, and snowfall intensity.
 */
function memberGroundStickEfficiency(
  twC: number,
  soilTempC: number,
  airSnowSweMm: number
): number {
  if (airSnowSweMm < 0.03) return 0;
  if (soilTempC <= 0.1 && twC <= 0.2) return 0.96;
  if (soilTempC <= 1.0 && twC <= 0.5) {
    return clamp(0.65 + Math.min(0.28, airSnowSweMm * 0.12), 0.55, 0.94);
  }
  if (twC <= 0.8 && soilTempC <= 2.6) {
    // Intense snowfall can chill marginally warm soil and stick
    const intensityHelp = clamp((airSnowSweMm - 0.6) * 0.22, 0, 0.55);
    const baseStick = clamp(0.42 - Math.max(0, soilTempC - 0.5) * 0.14, 0.05, 0.45);
    return clamp(baseStick + intensityHelp, 0, 0.82);
  }
  return 0;
}

// ============================================================================
// 1. JOINT HOURLY 212-MEMBER `(T_k, P_k)` DISTRIBUTION (FIXES MARGINAL PRODUCT BUG!)
// ============================================================================

/**
 * Computes true joint hourly snow probabilities & `P10 / P50 / P90` directly from
 * `memberKey`-aligned `(T_k, P_k)` pairs. Guarantees that uncorrelated cold-dry + warm-wet
 * members NEVER manufacture phantom snow probability (`jointAirSnowProbPct === 0`).
 */
export function evaluateJointHourlyEnsembleSnow(params: {
  pairedMembers: ReadonlyArray<PairedEnsembleMemberSample>;
  rh2mPct: number;
  windSpeedKmh: number;
  soilTempC: number;
  baseSlr: number;
  temp700C?: number | null;
  /** Optional calibrated temperature shift applied to member temperatures if not pre-shifted */
  tempShiftC?: number;
  /** Bourgouin column phase & melting energy to prevent freezing-rain warm-nose snow hallucination */
  columnPhase?: "snow" | "sleet" | "freezing_rain" | "rain";
  meltingEnergyJkg?: number;
}): JointHourlyQuantumSnowResult | null {
  const {
    pairedMembers,
    rh2mPct,
    windSpeedKmh,
    soilTempC,
    baseSlr,
    temp700C = null,
    tempShiftC = 0,
    columnPhase,
    meltingEnergyJkg = 0
  } = params;

  if (!pairedMembers || pairedMembers.length < 4) return null;

  // Elevated warm-nose ice-survival gate (e.g. cold-wedge freezing rain at T_sfc = -1.5°C, ME > 15 J/kg)
  const warmNoseIceGate =
    columnPhase === "freezing_rain"
      ? 0
      : meltingEnergyJkg > 18
        ? 0.08
        : meltingEnergyJkg > 13.5
          ? 0.35
          : 1.0;

  const airEntries: Array<{ value: number; weight: number }> = [];
  const groundEntries: Array<{ value: number; weight: number }> = [];
  let totalW = 0;
  let airSnowWetW = 0;
  let groundSnowWetW = 0;

  for (let i = 0; i < pairedMembers.length; i++) {
    const m = pairedMembers[i];
    if (!Number.isFinite(m.tempC) || !Number.isFinite(m.precipMmHr)) continue;
    const w = Number.isFinite(m.weight) && m.weight > 0 ? m.weight : 1.0;
    const tM = m.tempC + tempShiftC;
    const pM = Math.max(0, m.precipMmHr);

    let airCm = 0;
    let groundCm = 0;

    if (pM >= 0.08 && warmNoseIceGate > 0) {
      const twM = wetBulbStullC(tM, clamp(rh2mPct, 20, 100));
      const { snowFrac, slr } = memberSnowFractionAndSlr(twM, temp700C, windSpeedKmh, baseSlr);
      const sweMm = pM * snowFrac * warmNoseIceGate;
      if (sweMm >= 0.04) {
        airCm = sweMm * (slr / 10);
        const stickEff = memberGroundStickEfficiency(twM, soilTempC, sweMm);
        groundCm = airCm * stickEff;
      }
    }

    totalW += w;
    if (airCm >= 0.05) airSnowWetW += w;
    if (groundCm >= 0.05) groundSnowWetW += w;
    airEntries.push({ value: airCm, weight: w });
    groundEntries.push({ value: groundCm, weight: w });
  }

  if (totalW <= 0 || airEntries.length < 4) return null;

  return {
    matchedMemberCount: airEntries.length,
    jointAirSnowProbPct: Math.round(clamp((airSnowWetW / totalW) * 100, 0, 100)),
    jointGroundSnowProbPct: Math.round(clamp((groundSnowWetW / totalW) * 100, 0, 100)),
    airSnowP10Cm: Number(weightedQuantile(airEntries, 0.1).toFixed(2)),
    airSnowP50Cm: Number(weightedQuantile(airEntries, 0.5).toFixed(2)),
    airSnowP90Cm: Number(weightedQuantile(airEntries, 0.9).toFixed(2)),
    groundSnowP10Cm: Number(weightedQuantile(groundEntries, 0.1).toFixed(2)),
    groundSnowP50Cm: Number(weightedQuantile(groundEntries, 0.5).toFixed(2)),
    groundSnowP90Cm: Number(weightedQuantile(groundEntries, 0.9).toFixed(2))
  };
}

// ============================================================================
// 2. FIVE SNOW CRYSTAL HABITS, WET SNOW LOAD (kg/m²) & ULUDAĞ POWDER SCORE
// ============================================================================

export function classifySnowCrystalHabit(params: {
  temp2mC: number;
  wetBulbC: number;
  temp700C?: number | null;
  capeJkg?: number;
  verticalVelocity700Ms?: number | null;
  isDekActive?: boolean;
}): SnowCrystalHabitInfo {
  const {
    temp2mC,
    wetBulbC,
    temp700C = null,
    capeJkg = 0,
    verticalVelocity700Ms = null,
    isDekActive = false
  } = params;

  const convectiveRiming =
    (capeJkg >= 80 && wetBulbC <= 1.2) ||
    (isDekActive && (verticalVelocity700Ms ?? 0) >= 0.15 && wetBulbC <= 0.5);
  if (convectiveRiming) {
    return {
      habit: "graupel",
      labelTr: "Graupel (Konvektif Kar Peleti)",
      typicalSlrRange: [6, 10]
    };
  }

  if (wetBulbC > -0.6 || temp2mC > 0.3) {
    return {
      habit: "wet_aggregate",
      labelTr: "Islak Küme (Lapa Kar)",
      typicalSlrRange: [5, 9]
    };
  }

  const cloudT = temp700C !== null && Number.isFinite(temp700C) ? temp700C : temp2mC - 11;
  if (cloudT <= -12 && cloudT >= -18) {
    return {
      habit: "dendrite",
      labelTr: "Yıldız Dendrit (Toz Kar)",
      typicalSlrRange: [14, 22]
    };
  }
  if ((cloudT < -18 && cloudT >= -23) || (cloudT > -12 && cloudT <= -8.5)) {
    return {
      habit: "plate",
      labelTr: "Altıgen Levha Kristal",
      typicalSlrRange: [11, 15]
    };
  }
  return {
    habit: "needle",
    labelTr: "İğne / Sütun Kristal",
    typicalSlrRange: [8, 12]
  };
}

/**
 * Computes structural wet snow load in `kg/m²` (1 mm SWE == 1 kg/m² water mass on roofs/greenhouses)
 * and risk classification (`low`, `moderate`, `high`, `critical`).
 */
export function computeWetSnowStructuralLoadKgM2(params: {
  snowpackDepthCm: number;
  slr: number;
  wetBulbC: number;
}): { loadKgM2: number; risk: WetSnowLoadRisk } {
  const depthCm = Math.max(0, Number.isFinite(params.snowpackDepthCm) ? params.snowpackDepthCm : 0);
  if (depthCm < 0.2) {
    return { loadKgM2: 0, risk: "low" };
  }
  const effSlr = clamp(params.slr > 0 ? params.slr : 10, 4.5, 22);
  // Base SWE mass (kg/m²) = depthCm * (10 / SLR); wet liquid water retention adds up to +22% density
  const liquidRetentionFactor =
    params.wetBulbC >= -0.2 ? 1.22 : params.wetBulbC >= -1.2 ? 1.1 : 1.0;
  const loadKgM2 = Number(((depthCm * 10) / effSlr * liquidRetentionFactor).toFixed(1));

  const risk: WetSnowLoadRisk =
    loadKgM2 >= 60
      ? "critical"
      : loadKgM2 >= 35
        ? "high"
        : loadKgM2 >= 15
          ? "moderate"
          : "low";

  return { loadKgM2, risk };
}

/**
 * Computes Uludağ Alpine Powder Score (`0..100`) from fresh 24h snow, snowpack base,
 * SLR dryness/fluffiness, crystal habit, sub-freezing preservation, and wind-crust penalty.
 */
export function computeUludagPowderScore(params: {
  freshSnow24hCm: number;
  snowpackDepthCm: number;
  meanSlr: number;
  temp2mC: number;
  windSpeedKmh: number;
  habit: SnowCrystalHabit;
}): { score: number; labelTr: string } {
  const fresh = Math.max(0, params.freshSnow24hCm);
  const pack = Math.max(0, params.snowpackDepthCm);

  if (fresh < 1 && pack < 5) {
    return { score: 0, labelTr: "Kar Yetersiz" };
  }

  // 1. Fresh snow depth component (0..45 pts, saturates near 30 cm fresh)
  const freshPts = clamp((fresh / 28) * 45, 0, 45);
  // 2. Existing snowpack base component (0..18 pts)
  const basePts = clamp((pack / 60) * 18, 0, 18);
  // 3. Fluffiness / SLR + crystal habit component (0..25 pts)
  const slrPts = clamp(((params.meanSlr - 7) / 10) * 20, 0, 20);
  const habitPts =
    params.habit === "dendrite" ? 5 : params.habit === "plate" ? 3 : params.habit === "wet_aggregate" ? -6 : 0;
  // 4. Cold preservation bonus / warm wet penalty (0..12 pts)
  const coldPts =
    params.temp2mC <= -3
      ? 12
      : params.temp2mC <= -0.8
        ? 8
        : params.temp2mC <= 0.5
          ? 2
          : -10;
  // 5. Wind-scour / wind-slab crust penalty (> 42 km/h)
  const windPenalty =
    params.windSpeedKmh > 42 ? clamp((params.windSpeedKmh - 42) * 0.65, 0, 22) : 0;

  const score = Math.round(
    clamp(freshPts + basePts + slrPts + habitPts + coldPts - windPenalty, 0, 100)
  );

  const labelTr =
    score >= 82
      ? "Efsane Toz Kar"
      : score >= 65
        ? "Mükemmel Toz"
        : score >= 45
          ? "İyi Kayak Karı"
          : score >= 22
            ? "Sıkı / Islak Kar"
            : "Kar Yetersiz";

  return { score, labelTr };
}

// ============================================================================
// 3. FULL 212-MEMBER QUANTUM SNOW TIMELINE SIMULATOR (24h / 72h / 168h + ∂Kar/∂T)
// ============================================================================

function computeHorizonStatsFromMemberTotals(
  memberTotals: ReadonlyArray<{ value: number; weight: number }>
): QuantumHorizonSnowStats {
  if (memberTotals.length === 0) {
    return {
      p10Cm: 0,
      p50Cm: 0,
      p90Cm: 0,
      probGe1CmPct: 0,
      probGe5CmPct: 0,
      probGe15CmPct: 0,
      probGe30CmPct: 0
    };
  }

  const totalW = memberTotals.reduce((acc, m) => acc + Math.max(0, m.weight), 0) || 1;
  const probGe = (thr: number) =>
    Math.round(
      clamp(
        (memberTotals.reduce((acc, m) => acc + (m.value >= thr ? Math.max(0, m.weight) : 0), 0) /
          totalW) *
          100,
        0,
        100
      )
    );

  return {
    p10Cm: Number(weightedQuantile(memberTotals, 0.1).toFixed(1)),
    p50Cm: Number(weightedQuantile(memberTotals, 0.5).toFixed(1)),
    p90Cm: Number(weightedQuantile(memberTotals, 0.9).toFixed(1)),
    probGe1CmPct: probGe(1),
    probGe5CmPct: probGe(5),
    probGe15CmPct: probGe(15),
    probGe30CmPct: probGe(30)
  };
}

function estimatePerturbedGroundSnow72h(
  hours: ReadonlyArray<QuantumSnowTimelineHourInput>,
  tempDeltaC: number
): number {
  let totalCm = 0;
  const lim = Math.min(72, hours.length);
  for (let i = 0; i < lim; i++) {
    const h = hours[i];
    if (h.precipMmHr < 0.08) continue;
    const tAdj = h.temp2mC + tempDeltaC;
    const twAdj = wetBulbStullC(tAdj, clamp(h.rh2mPct, 20, 100));
    const { snowFrac, slr } = memberSnowFractionAndSlr(
      twAdj,
      h.temp700C,
      h.windSpeedKmh,
      h.slr
    );
    const sweMm = h.precipMmHr * snowFrac;
    if (sweMm < 0.04) continue;
    const stick = memberGroundStickEfficiency(twAdj, h.soilTempC + tempDeltaC * 0.5, sweMm);
    totalCm += sweMm * (slr / 10) * stick;
  }
  return Number(totalCm.toFixed(1));
}

/** Timezone-invariant sub-hourly minute offset for both local ISO (`YYYY-MM-DDTHH:00`) and UTC ISO (`...Z`). */
function addMinutesToIsoTimestamp(timeIso: string, offsetMinutes: number): string {
  const safeMin = Math.max(0, Math.min(59, Math.round(offsetMinutes)));
  const hasExplicitTz = /(?:Z|[+-]\d{2}:\d{2})$/i.test(timeIso);
  if (hasExplicitTz) {
    const baseMs = Date.parse(timeIso);
    if (Number.isFinite(baseMs)) {
      return new Date(baseMs + safeMin * 60_000).toISOString();
    }
  }
  const localMatch = /^(\d{4}-\d{2}-\d{2}T\d{2}):(\d{2})/.exec(timeIso);
  if (localMatch) {
    const totalMin = Math.min(59, Number(localMatch[2]) + safeMin);
    return `${localMatch[1]}:${String(totalMin).padStart(2, "0")}`;
  }
  return timeIso;
}

/**
 * Runs the full `memberKey`-aligned 212-member Quantum Snow Simulator over a timeline,
 * producing exact `24h / 72h / 168h` `P10 / P50 / P90` sticking snow & threshold probabilities
 * (`>=1 / >=5 / >=15 / >=30 cm`), `±0.5°C` knife-edge sensitivity (`∂Kar/∂T`), dominant crystal
 * habit, wet snow structural load (`kg/m²`), asphalt sticking minute, and Uludağ Powder Score.
 */
export function simulateJoint212MemberQuantumSnow(
  hours: ReadonlyArray<QuantumSnowTimelineHourInput>
): BursaQuantumSnowSummary {
  // Collect all unique memberKeys across the timeline
  const memberWeightByKey = new Map<string, number>();
  for (let i = 0; i < Math.min(168, hours.length); i++) {
    const list = hours[i].pairedMembers;
    if (!list) continue;
    for (let j = 0; j < list.length; j++) {
      if (!memberWeightByKey.has(list[j].memberKey)) {
        memberWeightByKey.set(list[j].memberKey, list[j].weight > 0 ? list[j].weight : 1);
      }
    }
  }

  const acc24 = new Map<string, number>();
  const acc72 = new Map<string, number>();
  const acc168 = new Map<string, number>();
  for (const key of memberWeightByKey.keys()) {
    acc24.set(key, 0);
    acc72.set(key, 0);
    acc168.set(key, 0);
  }

  let det24 = 0;
  let det72 = 0;
  let det168 = 0;
  let maxWetSnowLoadKgM2 = 0;
  let maxWetSnowLoadRisk: WetSnowLoadRisk = "low";
  let asphaltStickIso: string | null = null;
  let asphaltStickLeadMinutes: number | null = null;

  // Track peak snowfall hour for dominant crystal habit & powder evaluation
  let peakSnowHour: QuantumSnowTimelineHourInput | null = null;
  let peakSnowAmount = 0;
  let fresh24hDetCm = 0;
  let maxSnowpack24hCm = 0;
  let weightedSlrSum = 0;
  let weightedSlrDenom = 0;

  const horizonLen = Math.min(168, hours.length);
  for (let i = 0; i < horizonLen; i++) {
    const h = hours[i];

    // Deterministic fallback accumulation
    if (i < 24) {
      det24 += h.groundSnowCm;
      fresh24hDetCm += h.groundSnowCm;
      if (h.snowpackDepthCm > maxSnowpack24hCm) maxSnowpack24hCm = h.snowpackDepthCm;
    }
    if (i < 72) det72 += h.groundSnowCm;
    det168 += h.groundSnowCm;

    if (h.groundSnowCm > peakSnowAmount || (peakSnowHour === null && h.precipMmHr >= 0.1)) {
      peakSnowAmount = h.groundSnowCm;
      peakSnowHour = h;
    }
    if (h.groundSnowCm >= 0.05 && h.slr > 0) {
      weightedSlrSum += h.slr * h.groundSnowCm;
      weightedSlrDenom += h.groundSnowCm;
    }

    // Wet snow structural load peak (`kg/m²`)
    const loadRes = computeWetSnowStructuralLoadKgM2({
      snowpackDepthCm: h.snowpackDepthCm,
      slr: h.slr,
      wetBulbC: h.wetBulbC
    });
    if (loadRes.loadKgM2 > maxWetSnowLoadKgM2) {
      maxWetSnowLoadKgM2 = loadRes.loadKgM2;
      maxWetSnowLoadRisk = loadRes.risk;
    }

    // Sub-hourly asphalt sticking minute detection (`roadSnowDepthCm >= 0.2 cm`)
    if (asphaltStickIso === null && h.roadSnowDepthCm >= 0.2) {
      const prevDepth = i > 0 ? hours[i - 1].roadSnowDepthCm : 0;
      const deltaDepth = Math.max(0.05, h.roadSnowDepthCm - prevDepth);
      const fracWithinHour =
        prevDepth >= 0.2 ? 0 : clamp((0.2 - prevDepth) / deltaDepth, 0, 1);
      const offsetMin = Math.round(fracWithinHour * 60);
      asphaltStickLeadMinutes = Math.max(0, h.leadHour * 60 + offsetMin);
      asphaltStickIso = addMinutesToIsoTimestamp(h.timeIso, offsetMin);
    }

    // Joint per-member `(T_k, P_k)` sticking snow evolution
    const hourWarmNoseGate =
      h.columnPhase === "freezing_rain"
        ? 0
        : (h.meltingEnergyJkg ?? 0) > 18
          ? 0.08
          : (h.meltingEnergyJkg ?? 0) > 13.5
            ? 0.35
            : 1.0;
    if (h.pairedMembers && h.pairedMembers.length > 0 && hourWarmNoseGate > 0) {
      for (let j = 0; j < h.pairedMembers.length; j++) {
        const m = h.pairedMembers[j];
        if (m.precipMmHr < 0.08) continue;
        const twM = wetBulbStullC(m.tempC, clamp(h.rh2mPct, 20, 100));
        const { snowFrac, slr } = memberSnowFractionAndSlr(
          twM,
          h.temp700C,
          h.windSpeedKmh,
          h.slr
        );
        const sweMm = m.precipMmHr * snowFrac * hourWarmNoseGate;
        if (sweMm < 0.04) continue;
        const memberSoilTempC = h.soilTempC + (m.tempC - h.temp2mC) * 0.45;
        const stickEff = memberGroundStickEfficiency(twM, memberSoilTempC, sweMm);
        const gCm = sweMm * (slr / 10) * stickEff;
        if (gCm <= 0) continue;

        if (i < 24) acc24.set(m.memberKey, (acc24.get(m.memberKey) ?? 0) + gCm);
        if (i < 72) acc72.set(m.memberKey, (acc72.get(m.memberKey) ?? 0) + gCm);
        acc168.set(m.memberKey, (acc168.get(m.memberKey) ?? 0) + gCm);
      }
    }
  }

  const matchedMemberCount = memberWeightByKey.size;
  const toEntries = (map: Map<string, number>, detFallback: number) =>
    matchedMemberCount >= 4
      ? [...memberWeightByKey.entries()].map(([k, weight]) => ({
          value: map.get(k) ?? 0,
          weight
        }))
      : [{ value: Number(detFallback.toFixed(1)), weight: 1 }];

  const horizon24h = computeHorizonStatsFromMemberTotals(toEntries(acc24, det24));
  const horizon72h = computeHorizonStatsFromMemberTotals(toEntries(acc72, det72));
  const horizon168h = computeHorizonStatsFromMemberTotals(toEntries(acc168, det168));

  // ±0.5°C Knife-Edge Sensitivity Derivative (`∂Kar/∂T`) over 72h
  const snowAtMinus05Cm = estimatePerturbedGroundSnow72h(hours, -0.5);
  const snowAtBaseCm = estimatePerturbedGroundSnow72h(hours, 0);
  const snowAtPlus05Cm = estimatePerturbedGroundSnow72h(hours, 0.5);
  const deltaCmPerDegC = Number(Math.max(0, snowAtMinus05Cm - snowAtPlus05Cm).toFixed(1));
  const isKnifeEdge =
    deltaCmPerDegC >= 2.0 &&
    (snowAtBaseCm < 0.5 || deltaCmPerDegC / Math.max(1, snowAtBaseCm) >= 0.35);

  const refHour = peakSnowHour ?? hours[0];
  const dominantCrystalHabit = refHour
    ? classifySnowCrystalHabit({
        temp2mC: refHour.temp2mC,
        wetBulbC: refHour.wetBulbC,
        temp700C: refHour.temp700C,
        capeJkg: refHour.capeJkg,
        verticalVelocity700Ms: refHour.verticalVelocity700Ms,
        isDekActive: refHour.isDekActive
      })
    : {
        habit: "plate" as const,
        labelTr: "Altıgen Levha Kristal",
        typicalSlrRange: [11, 15] as [number, number]
      };

  const meanSlr = weightedSlrDenom > 0 ? weightedSlrSum / weightedSlrDenom : (refHour?.slr ?? 10);
  const powder = computeUludagPowderScore({
    freshSnow24hCm: Math.max(fresh24hDetCm, horizon24h.p50Cm),
    snowpackDepthCm: maxSnowpack24hCm,
    meanSlr,
    temp2mC: refHour?.temp2mC ?? 2,
    windSpeedKmh: refHour?.windSpeedKmh ?? 15,
    habit: dominantCrystalHabit.habit
  });

  return {
    matchedMemberCount,
    horizon24h,
    horizon72h,
    horizon168h,
    knifeEdge72h: {
      snowAtMinus05Cm,
      snowAtBaseCm,
      snowAtPlus05Cm,
      deltaCmPerDegC,
      isKnifeEdge
    },
    dominantCrystalHabit,
    maxWetSnowLoadKgM2,
    wetSnowLoadRisk: maxWetSnowLoadRisk,
    asphaltStickIso,
    asphaltStickLeadMinutes,
    uludagPowderScore: powder.score,
    uludagPowderLabelTr: powder.labelTr
  };
}
