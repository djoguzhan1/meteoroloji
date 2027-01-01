import {
  computeSnowpackLatentFluxWh,
  solveUnifiedDiabaticCollapse
} from "./bursa-cryosphere-physics";
import {
  evaluateJointHourlyEnsembleSnow,
  type PairedEnsembleMemberSample
} from "./bursa-quantum-snow";
import {
  isCanonicalBursaWmoOrigin,
  resolveBursaDistrictProfile
} from "./provinces/bursa-district-engine";
import { resolveProvinceCode } from "./provinces/geo-adm1-resolver";
import { resolveProvinceElevationBandSpecs } from "./provinces/hypsometric-bands-tr81";
import {
  isTrProvinceCode,
  isValidProvinceCode,
  type ProvinceCode,
  type TrProvinceCode,
  type WaterBodySpec
} from "./provinces/types";
import { dewPointMagnus, wetBulbStullC } from "./thermo-cape";
import {
  type BlowingSnowRisk,
  type DekSnowStatus,
  type ElevationSnowBand,
  type LightningCellVector,
  type LightningProximityRadar,
  type LightningRangeRingSummary,
  type LightningSafetyLevel,
  type MetarObservation,
  PRECIP_WETNESS_CONTRACT,
  type PrecipPhase,
  type RoadIcingRisk,
  type SnowQualityLabelTr,
  type SoundingLevel
} from "./weather-types";

/**
 * ATMOS v5.0 — HIGH-PRECISION SNOW MICROPHYSICS, COUPLED SURFACE ACCUMULATION & LIGHTNING ENGINE
 *
 * Physical standards implemented:
 *  1. Bourgouin (2000) / Ramer (1993) Positive Wet-Bulb Melting Energy Integral (`ME` in J/kg)
 *     + Subterranean Shuell Isobar Filter (`z < z_sfc - 20 m` or `P > P_sfc + 3 hPa`)
 *     + Analytical Quadratic Melting Solver (`A^+(z) <= 13.2 J/kg`) & Bounded Sub-Station Valley
 *       Cold-Pool Extrapolation (`Gamma_sub in [4.5, 6.0] K/km`, `0 <= z_snow <= z_Tw0 <= z_T0`).
 *  2. Dynamic Kuchera + Cobb-Waldstreicher (-12..-18°C Dendritic Growth Zone) Snow-to-Liquid Ratio (SLR)
 *     with surface wet-bulb riming, graupel habit detection, and mechanical wind fragmentation.
 *  3. Coupled 2-Surface Energy-Balance Snow Budget (In-Air Snowfall vs. Grass/Soil vs. Asphalt/Road):
 *     Tracks 24-48h antecedent ground/pavement thermal & snowpack memory (`T_soil`, `T_road`, `SWE`),
 *     shortwave solar albedo contrast (bare asphalt 0.12 vs. fresh snow 0.74), latent fusion heat
 *     extraction (`L_f = 3.34e5 J/kg`) chilling warm pavement during heavy bursts, compaction, and melt.
 *  4. Reference-Relative Orographic Profile `W_oro(z)` & Unclamped Strictly-Monotonic 4-Tier
 *     Topographic Snow Cross-Section (`Kıyı / Merkez / Yamaç / Zirve`) with `0.0 cm / 0%` identity
 *     for the selected reference elevation band (`isReferenceBand === true`), including full 19-profile
 *     Bursa sub-basin & district resolution while preserving bit-identical `[15, 100, 550, 1850]` at WMO 17116.
 *  5. Barrier, Coastal-Reach (`<= 60 km`), Sub-Basin (`weight >= 0.22`), and High-Altitude 700 hPa
 *     Gated Sea/Lake-Effect Snow (`evaluateSeaEffectSnow` & `resolveUpper700TempC`), Black Ice,
 *     and Li-Pomeroy (1997) Blowing Snow / Blizzard diagnostics.
 *  6. Takahashi-Saunders Mixed-Phase (-10..-20°C) Graupel Ice-Flux Lightning Threat Index + DWD ICON LPI,
 *     non-circular cold-top glaciation gate (`T_EL <= -8.5°C`), cold-season Thundersnow detection,
 *     3-Ring (`0-15 km` / `15-40 km` / `40-100 km`) Doppler + METAR proximity scanner, and
 *     `reconcileNowLightningWithRadar` live radar reconciliation.
 *
 * Pure TypeScript module — zero `node:*` imports so both Server and Client bundles stay clean.
 */

const G0 = 9.80665; // m/s^2
const CP_DRY_AIR_J_KG_K = 1004.0;
const RD_DRY_AIR_J_KG_K = 287.05;
const BOURGOUIN_HYDROSTATIC_COEFF = G0 / 273.15; // ~0.03590 J/(kg·K·m) — exact hydrostatic Skew-T melting integral coeff
const LATENT_HEAT_FUSION_J_KG = 3.34e5; // J/kg (1 mm SWE = 1 kg/m^2 -> 3.34e5 J/m^2 = 92.78 W·h/m^2)
const MELT_ENERGY_PER_MM_WH = LATENT_HEAT_FUSION_J_KG / 3600; // ~92.78 W·h / (m^2 · mm SWE)
const EARTH_RADIUS_KM = 6371.0;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x)) return 0;
  if (edge0 === edge1) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 * Math.PI) / 180;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
}

/**
 * Estimates ICAO/WMO standard barometric station pressure (`hPa`) at `elevationM` (`m MSL`)
 * to purge subterranean Shuell-extrapolated isobaric levels (`1000 / 925 / 850 / 800 hPa`).
 */
function estimateStandardStationPressureHpa(elevationM: number): number {
  const safeZ = Number.isFinite(elevationM) ? clamp(elevationM, 0, 9000) : 0;
  return 1013.25 * Math.pow(Math.max(0.1, 1 - safeZ / 44330), 5.255);
}

/**
 * Purges subterranean Shuell-extrapolated sounding levels (`altitudeM < stationElevM - 20`
 * or `pressure > pSfcEstHpa + 3` or `isSubterranean === true`) while preserving real
 * free-atmosphere levels (`800 hPa ~1950 m`, `700 hPa ~3010 m`, `500 hPa ~5560 m`, etc.).
 */
function filterAboveSurfaceSoundingLevels(
  levels: readonly SoundingLevel[] | undefined,
  stationElevM: number
): SoundingLevel[] {
  if (!levels || levels.length === 0) return [];
  const safeElev = Number.isFinite(stationElevM) ? Math.max(0, stationElevM) : 0;
  const pSfcEstHpa = estimateStandardStationPressureHpa(safeElev);

  return levels
    .filter((lv) => {
      const ext = lv as SoundingLevel & {
        isSubterranean?: boolean;
        isSurface?: boolean;
      };
      if (ext.isSubterranean) return false;
      if (!Number.isFinite(lv.altitudeM) || !Number.isFinite(lv.temperature)) {
        return false;
      }
      if (lv.altitudeM < safeElev - 20) return false;
      if (Number.isFinite(lv.pressure) && lv.pressure > pSfcEstHpa + 3) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.altitudeM - b.altitudeM);
}

const COMPASS_8_TR = ["K", "KD", "D", "GD", "G", "GB", "B", "KB"] as const;

export function bearingToCompassTr(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  const idx = Math.round(norm / 45) % 8;
  return COMPASS_8_TR[idx];
}

/**
 * Estimates surface downward shortwave solar irradiance (`W/m^2`) when NWP `shortwave_radiation`
 * is missing or in the extended synoptic window, using solar elevation + Kasten-Czeplak cloud transmittance.
 */
export function estimateShortwaveRadiationWm2(
  rawShortwaveWm2: number | null | undefined,
  solarElevationDeg: number,
  cloudCoverPct: number
): number {
  if (
    typeof rawShortwaveWm2 === "number" &&
    Number.isFinite(rawShortwaveWm2) &&
    rawShortwaveWm2 >= 0
  ) {
    return Math.round(clamp(rawShortwaveWm2, 0, 1180));
  }
  if (solarElevationDeg <= 0) return 0;
  const sinElev = Math.sin((solarElevationDeg * Math.PI) / 180);
  const clearSkyWm2 = 995 * Math.pow(sinElev, 1.12);
  const cloudFrac = clamp(cloudCoverPct / 100, 0, 1);
  const transmittance = 1 - 0.72 * Math.pow(cloudFrac, 1.45);
  return Math.round(clamp(clearSkyWm2 * transmittance, 0, 1150));
}

// ============================================================================
// 1. BOURGOUIN (2000) POSITIVE WET-BULB MELTING ENERGY & DIABATIC SNOW LINE
// ============================================================================

export interface BourgouinSnowLineInput {
  elevationM: number;
  surfaceTempC: number;
  surfaceRhPct: number;
  precipMmHr: number;
  freezingLevelM: number | null;
  temp850hPa: number | null;
  temp700hPa?: number | null;
  levels?: SoundingLevel[];
  lapseRateCPerKm?: number;
  currentHourIso?: string;
}

export interface BourgouinSnowLineResult {
  /** Altitude (m MSL) where ice hydrometeors survive without complete melting (`A^+(z) <= 13.2 J/kg`) */
  snowLineElevationM: number;
  /** Wet-bulb 0°C altitude (`Tw = 0°C`, m MSL) */
  wetBulbZeroM: number;
  /** Resolved dry-bulb 0°C altitude (`T = 0°C`, m MSL), purged of subterranean Shuell artifacts */
  freezingLevelM?: number;
  /** Positive melting energy integrated down to `elevationM` (`J/kg`) */
  meltingEnergyJkg: number;
  /** Negative sub-freezing cold-wedge refreezing energy (`J/kg`, <= 0) */
  refreezeEnergyJkg: number;
  /** Ice crystal survival fraction at `elevationM` (`0..1`) */
  iceSurvivalFraction: number;
  /** Bourgouin hydrometeor phase implied purely by thermal column */
  columnPhase: "snow" | "sleet" | "freezing_rain" | "rain";
  diabaticSnowLineDropM?: number;
  sweFlipMm?: number | null;
  rainToSnowFlipIso?: string | null;
}

type ColumnNode = {
  zM: number;
  tempC: number;
  rhPct: number;
  twC: number;
};

type WarmMeltingSegment = {
  zTop: number;
  zBot: number;
  twTop: number;
  twBot: number;
  meAtTop: number;
  meAtBot: number;
};

/**
 * Analytically solves the exact quadratic height `z in [seg.zBot, seg.zTop]` at which
 * top-down integrated positive melting energy `A^+(z)` reaches `targetMeJkg`.
 */
function solveAnalyticalWarmLayerHeight(
  warmSegments: readonly WarmMeltingSegment[],
  targetMeJkg: number,
  fallbackFloorM: number,
  fallbackCeilM: number
): number {
  if (warmSegments.length === 0) {
    return clamp(fallbackFloorM, 0, Math.max(0, fallbackCeilM));
  }
  if (targetMeJkg <= 0) {
    return warmSegments[0].zTop;
  }

  for (const seg of warmSegments) {
    if (seg.meAtBot + 1e-9 < targetMeJkg) {
      continue;
    }
    const spanM = Math.max(0, seg.zTop - seg.zBot);
    if (spanM <= 1e-6) {
      return seg.zBot;
    }
    const deltaE = Math.max(0, targetMeJkg - seg.meAtTop);
    const kIntegral = (deltaE * 273.15) / G0; // K·m
    const gammaDown = (seg.twBot - seg.twTop) / spanM; // K/m moving downward

    let descendM: number;
    if (Math.abs(gammaDown) < 1e-7) {
      descendM = seg.twTop > 1e-6 ? clamp(kIntegral / seg.twTop, 0, spanM) : spanM;
    } else {
      const disc = Math.max(0, seg.twTop * seg.twTop + 2 * gammaDown * kIntegral);
      descendM = clamp((-seg.twTop + Math.sqrt(disc)) / gammaDown, 0, spanM);
    }
    return seg.zTop - descendM;
  }

  return warmSegments[warmSegments.length - 1].zBot;
}

/**
 * Solves `Tw(z) = targetTwC` along the ascending `nodes` profile inside `[elevM, maxZ]`.
 */
function solveWetBulbHeightInColumn(
  nodes: readonly ColumnNode[],
  targetTwC: number,
  elevM: number,
  maxZ: number
): number {
  for (let i = nodes.length - 2; i >= 0; i--) {
    const lo = nodes[i];
    const hi = nodes[i + 1];
    if (
      (lo.twC >= targetTwC && hi.twC <= targetTwC) ||
      (lo.twC <= targetTwC && hi.twC >= targetTwC)
    ) {
      const denom = lo.twC - hi.twC;
      if (Math.abs(denom) < 1e-6) {
        return clamp(0.5 * (lo.zM + hi.zM), elevM, maxZ);
      }
      const frac = clamp((lo.twC - targetTwC) / denom, 0, 1);
      return clamp(lo.zM + frac * (hi.zM - lo.zM), elevM, maxZ);
    }
  }
  return clamp(elevM, 0, Math.max(0, maxZ));
}

export function solveBourgouinSnowLine(
  input: BourgouinSnowLineInput
): BourgouinSnowLineResult {
  const elevM = Math.max(0, input.elevationM);
  const rhSfc = clamp(input.surfaceRhPct, 5, 100);
  const twSfc = wetBulbStullC(input.surfaceTempC, rhSfc);

  // 1a. Purge subterranean Shuell isobars (`lv.altitudeM < elevM - 20` or `lv.pressure > pSfcEstHpa + 3`)
  const validAboveGroundLevels = filterAboveSurfaceSoundingLevels(input.levels, elevM);

  // Unified closed-form `L_v + L_f` diabatic `0°C` collapse gated by ice nucleation (`T_700 <= -8°C` / `T_850 <= -1.5°C`) & warm-nose depth
  const sfcDewPointC = dewPointMagnus(input.surfaceTempC, rhSfc);
  const warmNoseMaxC = validAboveGroundLevels.reduce<number | null>((best, lv) => {
    if (lv.altitudeM > elevM + 100 && lv.temperature > input.surfaceTempC) {
      return best === null ? lv.temperature : Math.max(best, lv.temperature);
    }
    return best;
  }, null);
  const unifiedDiabatic = solveUnifiedDiabaticCollapse({
    surfaceTempC: input.surfaceTempC,
    wetBulbC: twSfc,
    dewPointC: sfcDewPointC,
    precipMmHr: input.precipMmHr,
    temp850C: input.temp850hPa,
    temp700C: input.temp700hPa,
    warmNoseMaxC,
    lapseRateCPerKm: input.lapseRateCPerKm ?? 6.2,
    currentHourIso: input.currentHourIso
  });
  const heavyDiabaticDropM = unifiedDiabatic.diabaticSnowLineDropM;
  const diabaticCreditJkg = heavyDiabaticDropM * 0.034;

  const nodes: ColumnNode[] = [
    {
      zM: elevM,
      tempC: input.surfaceTempC,
      rhPct: rhSfc,
      twC: twSfc
    }
  ];

  for (const lv of validAboveGroundLevels) {
    const ext = lv as SoundingLevel & { isSurface?: boolean };
    if (ext.isSurface) continue;
    if (lv.altitudeM <= nodes[nodes.length - 1].zM + 15) continue;
    if (lv.altitudeM > 6500 && nodes.length >= 3) break;
    const rh = clamp(lv.humidity, 5, 100);
    nodes.push({
      zM: lv.altitudeM,
      tempC: lv.temperature,
      rhPct: rh,
      twC: wetBulbStullC(lv.temperature, rh)
    });
  }

  const hasMultiLayerSounding = nodes.length >= 2;

  // Resolve free-atmosphere column lapse rate (`K/km`, positive = normal cooling aloft, negative = inversion)
  let rawColLapseCPerKm: number;
  let hasShallowSurfaceInversion = false;
  if (typeof input.lapseRateCPerKm === "number" && Number.isFinite(input.lapseRateCPerKm)) {
    rawColLapseCPerKm = input.lapseRateCPerKm;
    hasShallowSurfaceInversion = rawColLapseCPerKm <= 1.5;
  } else if (hasMultiLayerSounding) {
    const firstUpper = nodes[1];
    const deepNode =
      nodes.find((n) => n.zM - elevM >= 350 && n.zM - elevM <= 2800) ??
      nodes[nodes.length - 1];
    if (
      nodes.length >= 3 &&
      firstUpper.zM - elevM <= 350 &&
      firstUpper.tempC > input.surfaceTempC &&
      deepNode.zM > firstUpper.zM + 200
    ) {
      hasShallowSurfaceInversion = true;
      rawColLapseCPerKm =
        ((firstUpper.tempC - deepNode.tempC) / (deepNode.zM - firstUpper.zM)) * 1000;
    } else {
      rawColLapseCPerKm =
        ((input.surfaceTempC - deepNode.tempC) / Math.max(50, deepNode.zM - elevM)) * 1000;
      hasShallowSurfaceInversion = rawColLapseCPerKm <= 1.5;
    }
  } else if (
    elevM < 1350 &&
    input.temp850hPa !== null &&
    Number.isFinite(input.temp850hPa) &&
    1480 - elevM >= 220
  ) {
    rawColLapseCPerKm = ((input.surfaceTempC - input.temp850hPa) / (1480 - elevM)) * 1000;
    hasShallowSurfaceInversion = rawColLapseCPerKm <= 1.5;
  } else if (
    elevM >= 1350 &&
    typeof input.temp700hPa === "number" &&
    Number.isFinite(input.temp700hPa) &&
    3010 - elevM >= 220
  ) {
    rawColLapseCPerKm = ((input.surfaceTempC - input.temp700hPa) / (3010 - elevM)) * 1000;
    hasShallowSurfaceInversion = rawColLapseCPerKm <= 1.5;
  } else {
    rawColLapseCPerKm = 5.8;
  }

  const aboveLapsePerM = clamp(
    (rawColLapseCPerKm > 2.0 ? rawColLapseCPerKm : 6.0) / 1000,
    0.004,
    0.009
  );
  // Bounded moist-adiabatic / valley cold-pool lapse rate for sub-station extrapolation (`4.5..6.0 K/km`)
  const gammaSubCPerKm = clamp(rawColLapseCPerKm, 4.5, 6.0);
  const gammaSubPerM = gammaSubCPerKm / 1000;

  // Synthesize clean above-surface nodes when pressure-level soundings are unavailable (`>168h` or surface-only call)
  if (nodes.length < 2) {
    let baseAnchorZ = elevM;
    let baseAnchorTempC = input.surfaceTempC;
    let baseAnchorRh = rhSfc;

    if (hasShallowSurfaceInversion) {
      const zInvTop = elevM + 250;
      const invLapsePerM = clamp(rawColLapseCPerKm / 1000, -0.006, 0.0015);
      const tInvTop = input.surfaceTempC - 250 * invLapsePerM;
      const rhInvTop = clamp(rhSfc - 4, 25, 100);
      nodes.push({
        zM: zInvTop,
        tempC: tInvTop,
        rhPct: rhInvTop,
        twC: wetBulbStullC(tInvTop, rhInvTop)
      });
      baseAnchorZ = zInvTop;
      baseAnchorTempC = tInvTop;
      baseAnchorRh = rhInvTop;
    }

    if (baseAnchorTempC > 0) {
      let zFrzSynth: number;
      if (
        input.freezingLevelM !== null &&
        Number.isFinite(input.freezingLevelM) &&
        input.freezingLevelM > baseAnchorZ + 15
      ) {
        zFrzSynth = input.freezingLevelM;
      } else if (
        elevM < 1350 &&
        input.temp850hPa !== null &&
        Number.isFinite(input.temp850hPa) &&
        input.temp850hPa < baseAnchorTempC - 0.4 &&
        1480 - baseAnchorZ >= 150
      ) {
        const slope850 = clamp(
          (baseAnchorTempC - input.temp850hPa) / Math.max(150, 1480 - baseAnchorZ),
          0.0038,
          0.0092
        );
        zFrzSynth = baseAnchorZ + baseAnchorTempC / slope850;
      } else if (
        elevM >= 1350 &&
        typeof input.temp700hPa === "number" &&
        Number.isFinite(input.temp700hPa) &&
        input.temp700hPa < baseAnchorTempC - 0.4 &&
        3010 - baseAnchorZ >= 200
      ) {
        const slope700 = clamp(
          (baseAnchorTempC - input.temp700hPa) / Math.max(200, 3010 - baseAnchorZ),
          0.0038,
          0.0092
        );
        zFrzSynth = baseAnchorZ + baseAnchorTempC / slope700;
      } else {
        zFrzSynth = baseAnchorZ + baseAnchorTempC / aboveLapsePerM;
      }
      zFrzSynth = Math.max(baseAnchorZ + 20, zFrzSynth);
      const rhAtFrz = clamp(baseAnchorRh + Math.min(14, (zFrzSynth - baseAnchorZ) * 0.012), 5, 100);
      nodes.push({
        zM: zFrzSynth,
        tempC: 0,
        rhPct: rhAtFrz,
        twC: wetBulbStullC(0, rhAtFrz)
      });
      const zMid = Math.max(zFrzSynth + 1500, elevM + 2400);
      const tMid = -Math.max(6.0, (zMid - zFrzSynth) * aboveLapsePerM);
      nodes.push({
        zM: zMid,
        tempC: tMid,
        rhPct: clamp(rhAtFrz, 55, 95),
        twC: wetBulbStullC(tMid, clamp(rhAtFrz, 55, 95))
      });
    } else {
      const zMid = baseAnchorZ + 1800;
      const tMid = baseAnchorTempC - 1800 * aboveLapsePerM;
      nodes.push({
        zM: zMid,
        tempC: tMid,
        rhPct: clamp(baseAnchorRh, 45, 95),
        twC: wetBulbStullC(tMid, clamp(baseAnchorRh, 45, 95))
      });
    }
  }

  // Exact analytical piecewise-linear top-down integration of A^+ (melting) and A^- (refreezing)
  let positiveMeJkg = 0;
  let negativeRefreezeJkg = 0;
  let foundT0Above = false;
  let zFrzAbove = nodes[nodes.length - 1].tempC > 0
    ? nodes[nodes.length - 1].zM + nodes[nodes.length - 1].tempC / 0.006
    : elevM;
  let foundWb0Above = false;
  let zWb0Above = nodes[nodes.length - 1].twC > 0
    ? nodes[nodes.length - 1].zM + nodes[nodes.length - 1].twC / 0.0055
    : elevM;

  const warmSegments: WarmMeltingSegment[] = [];

  for (let i = nodes.length - 2; i >= 0; i--) {
    const lo = nodes[i];
    const hi = nodes[i + 1];
    const dz = hi.zM - lo.zM;
    if (dz <= 0) continue;

    if (!foundT0Above && hi.tempC <= 0 && lo.tempC > 0) {
      const fracT0 = lo.tempC / (lo.tempC - hi.tempC);
      zFrzAbove = lo.zM + fracT0 * dz;
      foundT0Above = true;
    }

    if (!foundWb0Above && hi.twC <= 0 && lo.twC > 0) {
      const fracWb0 = lo.twC / (lo.twC - hi.twC);
      zWb0Above = lo.zM + fracWb0 * dz;
      foundWb0Above = true;
    }

    if (hi.twC >= 0 && lo.twC >= 0 && hi.twC + lo.twC > 0) {
      const dMe = (G0 * 0.5 * (hi.twC + lo.twC) * dz) / 273.15;
      warmSegments.push({
        zTop: hi.zM,
        zBot: lo.zM,
        twTop: hi.twC,
        twBot: lo.twC,
        meAtTop: positiveMeJkg,
        meAtBot: positiveMeJkg + dMe
      });
      positiveMeJkg += dMe;
    } else if (hi.twC < 0 && lo.twC > 0) {
      const zCross = lo.zM + dz * (lo.twC / (lo.twC - hi.twC));
      const dzCold = Math.max(0, hi.zM - zCross);
      const dzWarm = Math.max(0, zCross - lo.zM);
      if (positiveMeJkg > 2.0 && dzCold > 0) {
        negativeRefreezeJkg += (G0 * 0.5 * hi.twC * dzCold) / 273.15;
      }
      if (dzWarm > 0) {
        const dMe = (G0 * 0.5 * lo.twC * dzWarm) / 273.15;
        warmSegments.push({
          zTop: zCross,
          zBot: lo.zM,
          twTop: 0,
          twBot: lo.twC,
          meAtTop: positiveMeJkg,
          meAtBot: positiveMeJkg + dMe
        });
        positiveMeJkg += dMe;
      }
    } else if (hi.twC > 0 && lo.twC <= 0) {
      const zCross = lo.zM + dz * (-lo.twC / (hi.twC - lo.twC));
      const dzWarm = Math.max(0, hi.zM - zCross);
      const dzCold = Math.max(0, zCross - lo.zM);
      if (dzWarm > 0) {
        const dMe = (G0 * 0.5 * hi.twC * dzWarm) / 273.15;
        warmSegments.push({
          zTop: hi.zM,
          zBot: zCross,
          twTop: hi.twC,
          twBot: 0,
          meAtTop: positiveMeJkg,
          meAtBot: positiveMeJkg + dMe
        });
        positiveMeJkg += dMe;
      }
      if (positiveMeJkg > 2.0 && lo.twC < 0 && dzCold > 0) {
        negativeRefreezeJkg += (G0 * 0.5 * lo.twC * dzCold) / 273.15;
      }
    } else if (positiveMeJkg > 2.0 && hi.twC + lo.twC < 0) {
      negativeRefreezeJkg += (G0 * 0.5 * (hi.twC + lo.twC) * dz) / 273.15;
    }
  }

  const finalMeJkg = Math.max(0, positiveMeJkg - diabaticCreditJkg);

  let columnPhase: BourgouinSnowLineResult["columnPhase"] = "snow";
  let iceSurvival = 1;

  // Exact Bourgouin (2000, Wea. Forecasting 15:589) ice-pellet refreezing discriminant:
  // PA_neg <= -(46 + 0.66 * PA_pos) refreezes melted droplets into sleet (ice pellets);
  // weaker sub-freezing surface layers (<= -14 J/kg, Tw <= 0.1°C) yield freezing rain (FZRA).
  const bourgouinSleetRefreezeThresholdJkg = -(46 + 0.66 * finalMeJkg);
  if (finalMeJkg > 13.2 && negativeRefreezeJkg <= bourgouinSleetRefreezeThresholdJkg) {
    columnPhase = "sleet";
    iceSurvival = 0.35;
  } else if (finalMeJkg > 13.2 && negativeRefreezeJkg <= -14 && twSfc <= 0.1) {
    columnPhase = "freezing_rain";
    iceSurvival = 0;
  } else if (finalMeJkg <= 5.6 && twSfc <= 1.25) {
    columnPhase = "snow";
    iceSurvival =
      twSfc <= -0.15 && finalMeJkg === 0 ? 1 : clamp(1 - finalMeJkg / 18, 0.76, 1);
  } else if (finalMeJkg <= 13.8 && twSfc <= 1.75) {
    columnPhase = "sleet";
    iceSurvival = clamp(1 - (finalMeJkg - 4.2) / 10.5, 0.12, 0.75);
  } else {
    columnPhase = "rain";
    iceSurvival = 0;
  }

  let resolvedFrzFloatM: number;
  let resolvedWb0FloatM: number;
  let resolvedSnowFloatM: number;

  if (twSfc > 0) {
    // 1b. Surface Tw > 0: solve exact analytical quadratic A^+(z) <= 13.2 J/kg inside [stationElevM, z_{Tw=0}]
    const rawZFrz = foundT0Above
      ? zFrzAbove
      : input.freezingLevelM !== null &&
          Number.isFinite(input.freezingLevelM) &&
          input.freezingLevelM > elevM + 10
        ? input.freezingLevelM
        : elevM + input.surfaceTempC / aboveLapsePerM;

    resolvedFrzFloatM = Math.max(elevM, rawZFrz);

    const rawWb0 = foundWb0Above ? zWb0Above : resolvedFrzFloatM;
    const minRainWb0Floor =
      columnPhase === "rain"
        ? Math.min(resolvedFrzFloatM, elevM + Math.min(60, Math.max(15, resolvedFrzFloatM - elevM)))
        : elevM;
    resolvedWb0FloatM = clamp(
      rawWb0 - heavyDiabaticDropM * 0.45,
      minRainWb0Floor,
      resolvedFrzFloatM
    );

    if (positiveMeJkg >= 13.2 + diabaticCreditJkg) {
      // `13.2 + diabaticCreditJkg` already incorporates the heavy-precip diabatic melting credit
      // inside the warm-layer integral — do NOT double-subtract `heavyDiabaticDropM` here!
      resolvedSnowFloatM = solveAnalyticalWarmLayerHeight(
        warmSegments,
        13.2 + diabaticCreditJkg,
        elevM,
        resolvedWb0FloatM
      );
    } else if (columnPhase === "snow") {
      resolvedSnowFloatM = elevM;
    } else if (columnPhase === "sleet") {
      // `A^+(stationElevM) < 13.2 J/kg` inside sleet transition: A^+(z) <= 13.2 J/kg holds down to stationElevM
      resolvedSnowFloatM =
        twSfc > 1.45
          ? solveWetBulbHeightInColumn(nodes, 1.35, elevM, resolvedWb0FloatM)
          : elevM;
    } else {
      // Shallow warm rain layer (`twSfc > 1.75` while `finalMeJkg < 13.2`): transition where Tw(z) <= 1.25°C
      const zAtTw125 = solveWetBulbHeightInColumn(nodes, 1.25, elevM, resolvedWb0FloatM);
      resolvedSnowFloatM = Math.max(minRainWb0Floor, zAtTw125);
    }

    if (columnPhase === "rain") {
      const rainFloorM = Math.min(
        resolvedWb0FloatM,
        Math.max(
          minRainWb0Floor,
          elevM + Math.min(60, Math.round(Math.max(15, (twSfc - 1.35) * 110)))
        )
      );
      resolvedSnowFloatM = clamp(Math.max(resolvedSnowFloatM, rainFloorM), elevM, resolvedWb0FloatM);
    } else if (columnPhase === "sleet") {
      resolvedSnowFloatM = clamp(resolvedSnowFloatM, elevM, resolvedWb0FloatM);
    } else {
      resolvedSnowFloatM = elevM;
    }
  } else if (positiveMeJkg > 2.0 && foundWb0Above) {
    // Elevated warm nose above a sub-freezing surface cold wedge (FZRA / ice pellets)
    const rawZFrz = foundT0Above ? zFrzAbove : zWb0Above;
    resolvedFrzFloatM =
      input.freezingLevelM !== null &&
      Number.isFinite(input.freezingLevelM) &&
      input.freezingLevelM >= elevM
        ? Math.min(rawZFrz, Math.max(elevM, input.freezingLevelM))
        : Math.max(elevM, rawZFrz);

    resolvedWb0FloatM = clamp(
      zWb0Above - heavyDiabaticDropM * 0.35,
      elevM,
      resolvedFrzFloatM
    );
    const targetNoseMe =
      finalMeJkg >= 13.2
        ? 13.2 + diabaticCreditJkg
        : Math.min(positiveMeJkg, 5.6 + diabaticCreditJkg);
    const zNoseSnow = solveAnalyticalWarmLayerHeight(
      warmSegments,
      targetNoseMe,
      0,
      resolvedWb0FloatM
    );
    resolvedSnowFloatM = clamp(zNoseSnow - heavyDiabaticDropM * 0.35, 0, resolvedWb0FloatM);
  } else {
    // 1c. Surface Tw <= 0 with sub-freezing column: extrapolate into sub-station valley using
    // bounded valley / cold-pool gradient Gamma_sub = clamp(Gamma_col, 4.5, 6.0) K/km
    // and analytic Bourgouin 13.2 J/kg Skew-T melting thickness (180..260 m below z_{Tw=0}).
    const effTempForSub =
      hasShallowSurfaceInversion && nodes.length >= 2 && nodes[1].zM - elevM <= 350
        ? Math.min(0, 0.55 * input.surfaceTempC + 0.45 * Math.min(0, nodes[1].tempC))
        : input.surfaceTempC;
    const effTwForSub =
      hasShallowSurfaceInversion && nodes.length >= 2 && nodes[1].zM - elevM <= 350
        ? Math.min(effTempForSub, 0.55 * twSfc + 0.45 * Math.min(0, nodes[1].twC))
        : twSfc;

    if (input.surfaceTempC > 0) {
      // Evaporative dry snow (`T_sfc > 0` while `Tw_sfc <= 0`)
      const rawAboveFrz = foundT0Above
        ? zFrzAbove
        : input.freezingLevelM !== null &&
            Number.isFinite(input.freezingLevelM) &&
            input.freezingLevelM >= elevM
          ? input.freezingLevelM
          : elevM + input.surfaceTempC / aboveLapsePerM;
      resolvedFrzFloatM = Math.max(elevM, rawAboveFrz);
    } else {
      const zFrzSub = Math.max(0, elevM + effTempForSub / gammaSubPerM);
      if (
        input.freezingLevelM !== null &&
        Number.isFinite(input.freezingLevelM) &&
        input.freezingLevelM > 0 &&
        input.freezingLevelM <= elevM &&
        Math.abs(input.freezingLevelM - zFrzSub) <= 180
      ) {
        resolvedFrzFloatM = input.freezingLevelM;
      } else {
        resolvedFrzFloatM = zFrzSub;
      }
    }

    const zWb0Sub = Math.max(
      0,
      elevM + effTwForSub / gammaSubPerM - heavyDiabaticDropM * 0.35
    );
    resolvedWb0FloatM = clamp(zWb0Sub, 0, Math.min(elevM, resolvedFrzFloatM));

    const analyticMeltThicknessM = Math.sqrt(
      (2 * 13.2) / (BOURGOUIN_HYDROSTATIC_COEFF * gammaSubPerM)
    );
    const inversionMeltDamp = hasShallowSurfaceInversion ? 0.9 : 1.0;
    const deltaZMeltM =
      clamp(analyticMeltThicknessM * inversionMeltDamp, 180, 340) +
      heavyDiabaticDropM * 0.45;

    resolvedSnowFloatM = clamp(
      Math.max(0, resolvedWb0FloatM - deltaZMeltM),
      0,
      Math.min(elevM, resolvedWb0FloatM)
    );
  }

  // Enforce strict thermodynamic ordering: 0 <= snowLineElevationM <= wetBulbZeroM <= freezingLevelM
  const outFreezingLevelM = Math.max(0, Math.round(resolvedFrzFloatM));
  const outWetBulbZeroM = clamp(Math.round(resolvedWb0FloatM), 0, outFreezingLevelM);
  const outSnowLineM = clamp(Math.round(resolvedSnowFloatM), 0, outWetBulbZeroM);

  return {
    snowLineElevationM: outSnowLineM,
    wetBulbZeroM: outWetBulbZeroM,
    freezingLevelM: outFreezingLevelM,
    meltingEnergyJkg: Number(finalMeJkg.toFixed(1)),
    refreezeEnergyJkg: Number(negativeRefreezeJkg.toFixed(1)),
    iceSurvivalFraction: Number(iceSurvival.toFixed(3)),
    columnPhase,
    diabaticSnowLineDropM: unifiedDiabatic.diabaticSnowLineDropM,
    sweFlipMm: unifiedDiabatic.sweFlipMm,
    rainToSnowFlipIso: unifiedDiabatic.rainToSnowFlipIso
  };
}

// ============================================================================
// 2. DYNAMIC KUCHERA + DGZ (-12..-18°C) SNOW-TO-LIQUID RATIO & CRYSTAL QUALITY
// ============================================================================

export interface DynamicSlrInput {
  /** Saat içi yağış (mm/sa). 0 ise kar kalitesi etiketi üretilmez ("Yok"). */
  precipMmHr?: number;
  surfaceTempC: number;
  surfaceWetBulbC: number;
  surfaceWindKmh: number;
  temp850hPa: number | null;
  temp700hPa?: number | null;
  elevationM?: number;
  capeJkg: number;
  isDekActive: boolean;
  precipPhase: PrecipPhase;
  levels?: SoundingLevel[];
}

export interface DynamicSlrResult {
  slr: number; // e.g. 13.8 -> 13.8:1
  dgzBoostActive: boolean;
  snowQualityTr: SnowQualityLabelTr;
}

/** Saturation vapor pressure ratio (water / ice) for `-45°C <= T <= 0°C` to compute RH_ice */
function iceSupersaturationRatio(tempC: number, rhWaterPct: number): number {
  if (tempC >= 0) return rhWaterPct;
  const esWater = 6.112 * Math.exp((17.67 * tempC) / (tempC + 243.5));
  const esIce = 6.1115 * Math.exp((22.452 * tempC) / (tempC + 272.55));
  return rhWaterPct * (esWater / Math.max(0.05, esIce));
}

export function computeDynamicSnowLiquidRatio(
  input: DynamicSlrInput
): DynamicSlrResult {
  if (
    input.precipMmHr !== undefined &&
    input.precipMmHr <= 0 &&
    input.precipPhase !== "snow" &&
    input.precipPhase !== "sleet"
  ) {
    return { slr: 0, dgzBoostActive: false, snowQualityTr: "Yok" };
  }
  // Kar kalitesi yalnızca kar/sulu kar fazında anlamlıdır; yağmur bandında kar üretilmez.
  if (input.precipPhase !== "snow" && input.precipPhase !== "sleet") {
    return {
      slr: 0,
      dgzBoostActive: false,
      snowQualityTr: "Yok"
    };
  }

  let tMaxColC = input.surfaceTempC;
  let dgzRhIceMax = 0;
  let hasSoundingDgz = false;

  const filteredLevels = filterAboveSurfaceSoundingLevels(
    input.levels,
    input.elevationM ?? 0
  );

  if (filteredLevels.length >= 2) {
    for (const lv of filteredLevels) {
      if (lv.pressure >= 500 && Number.isFinite(lv.temperature)) {
        tMaxColC = Math.max(tMaxColC, lv.temperature);
      }
      if (lv.temperature <= -10.5 && lv.temperature >= -19.5) {
        hasSoundingDgz = true;
        dgzRhIceMax = Math.max(
          dgzRhIceMax,
          iceSupersaturationRatio(lv.temperature, clamp(lv.humidity, 0, 100))
        );
      }
    }
  } else if ((input.elevationM ?? 0) >= 1420) {
    // Above 1420 m (e.g. Van/Tatvan 1655 m, Erzurum 1890 m, Kars 1775 m), 850 hPa is underground!
    if (typeof input.temp700hPa === "number" && Number.isFinite(input.temp700hPa)) {
      tMaxColC = Math.max(input.surfaceTempC, input.temp700hPa);
      if (input.temp700hPa <= -10.5 && input.temp700hPa >= -19.5) {
        hasSoundingDgz = true;
        dgzRhIceMax = 106;
      }
    }
  } else if (input.temp850hPa !== null && Number.isFinite(input.temp850hPa)) {
    tMaxColC = Math.max(input.surfaceTempC, input.temp850hPa);
    const estT700 =
      typeof input.temp700hPa === "number" && Number.isFinite(input.temp700hPa)
        ? input.temp700hPa
        : input.temp850hPa - 8.5;
    if (estT700 <= -10.5 && estT700 >= -19.5) {
      dgzRhIceMax = 104;
    }
  }

  const tMaxK = tMaxColC + 273.15;
  let slr =
    tMaxK > 271.16
      ? 12 + 2 * (271.16 - tMaxK)
      : 12 + 1.05 * (271.16 - tMaxK);

  slr = clamp(slr, 4.2, 20.5);

  const dgzBoostActive =
    dgzRhIceMax >= 96 ||
    (!hasSoundingDgz &&
      (input.elevationM ?? 0) < 1420 &&
      (input.temp850hPa ?? 5) <= -7.5 &&
      input.surfaceTempC <= -0.5) ||
    (!hasSoundingDgz &&
      (input.elevationM ?? 0) >= 1420 &&
      (input.temp700hPa ?? 5) <= -12.0 &&
      input.surfaceTempC <= -1.0);
  if (dgzBoostActive && input.surfaceWetBulbC <= 0.2) {
    const dgzMult = dgzRhIceMax >= 108 ? 1.26 : 1.15;
    slr *= dgzMult;
  }

  const isGraupelRegime =
    (input.capeJkg >= 110 || (input.isDekActive && input.capeJkg >= 45)) &&
    input.surfaceWetBulbC <= 0.8;
  if (isGraupelRegime) {
    slr = 0.65 * slr + 0.35 * 11.5;
  }

  if (input.precipPhase === "sleet") {
    const wetFactor = clamp(1 - (input.surfaceWetBulbC + 0.3) * 0.42, 0.35, 0.78);
    slr = Math.min(slr, 8.2) * wetFactor;
  } else if (input.surfaceWetBulbC > -0.5) {
    const warmDamp = clamp(1 - (input.surfaceWetBulbC + 0.5) * 0.32, 0.48, 1);
    slr *= warmDamp;
  }

  if (input.surfaceWindKmh > 26) {
    const fragFactor = clamp(1 - (input.surfaceWindKmh - 26) * 0.0055, 0.78, 1);
    slr *= fragFactor;
  }

  const finalSlr = Number(clamp(slr, 3.5, 22.0).toFixed(1));

  let snowQualityTr: SnowQualityLabelTr;
  if (input.precipPhase === "sleet") {
    snowQualityTr = "Sulu Kar / Sepken";
  } else if (isGraupelRegime) {
    snowQualityTr = "Graupel / Bulgur Kar";
  } else if (finalSlr >= 15.0 && input.surfaceTempC <= -1.2) {
    snowQualityTr = "Kristal Toz Kar";
  } else if (finalSlr >= 11.8 && input.surfaceWetBulbC <= -0.4) {
    snowQualityTr = "Kuru Kar";
  } else if (finalSlr >= 8.2) {
    snowQualityTr = "Nemli Örtü Karı";
  } else {
    snowQualityTr = "Ağır Islak Kar";
  }

  return {
    slr: finalSlr,
    dgzBoostActive,
    snowQualityTr
  };
}

// ============================================================================
// 3. SEA-EFFECT SNOW (DEK), BLACK ICE & BLOWING SNOW DIAGNOSTICS
// ============================================================================

function resolveEffectiveSnowProvince(
  lat: number,
  lon: number,
  provinceCode?: ProvinceCode | null
): ProvinceCode {
  if (provinceCode && isValidProvinceCode(provinceCode)) {
    return provinceCode;
  }
  return resolveProvinceCode({ lat, lon }).provinceCode;
}

export function isWindInOnshoreSector(
  windDirDeg: number,
  sector: { fromDeg: number; toDeg: number }
): boolean {
  if (sector.fromDeg === 0 && sector.toDeg === 360) return true;
  const d = ((windDirDeg % 360) + 360) % 360;
  const f = ((sector.fromDeg % 360) + 360) % 360;
  const t = ((sector.toDeg % 360) + 360) % 360;
  return f <= t ? d >= f && d <= t : d >= f || d <= t;
}

function makeDefaultWaterBody(
  spec: Pick<
    WaterBodySpec,
    | "id"
    | "labelTr"
    | "kind"
    | "sampleCoord"
    | "surfaceElevationM"
    | "freezingPointC"
    | "monthlyWaterTempNormalsC"
    | "onshoreWindSectorDeg"
    | "effectiveFetchKm"
    | "convectiveInstabilityUpperHpa"
    | "dekWatchDeltaTC"
    | "dekHeavyDeltaTC"
  >
): WaterBodySpec {
  return {
    ...spec,
    mgmMarineStationIds: [],
    useOpenMeteoMarineApi: spec.kind !== "alkaline_lake" && spec.kind !== "fresh_lake",
    subBasinInfluenceWeights: {},
    seaBreezeSpec: {
      activeMonths: [5, 9],
      sectorDeg: spec.onshoreWindSectorDeg,
      maxInlandPenetrationKm: 25,
      maxCoolingAmplitudeC: 2.2
    }
  };
}

function withLocalSampleCoord(
  base: WaterBodySpec,
  lat: number,
  lon: number,
  idSuffix?: string
): WaterBodySpec {
  return {
    ...base,
    id: idSuffix ? `${base.id}_${idSuffix}` : base.id,
    sampleCoord: { lat, lon }
  };
}

const WB_WEST_BLACK_SEA = makeDefaultWaterBody({
  id: "WEST_BLACK_SEA",
  labelTr: "Batı ve Orta Karadeniz",
  kind: "open_sea",
  sampleCoord: { lat: 41.52, lon: 31.78 },
  surfaceElevationM: 0,
  freezingPointC: -1.0,
  monthlyWaterTempNormalsC: [8.8, 7.9, 8.4, 11.2, 15.8, 21.0, 24.4, 25.2, 22.4, 18.2, 14.1, 10.8],
  onshoreWindSectorDeg: { fromDeg: 280, toDeg: 70 },
  effectiveFetchKm: 320,
  convectiveInstabilityUpperHpa: 850,
  dekWatchDeltaTC: 11.5,
  dekHeavyDeltaTC: 16.0
});

const WB_THRACE_BLACK_SEA = makeDefaultWaterBody({
  id: "THRACE_BLACK_SEA",
  labelTr: "Trakya Karadeniz Kıyısı (İğneada)",
  kind: "open_sea",
  sampleCoord: { lat: 41.88, lon: 28.05 },
  surfaceElevationM: 0,
  freezingPointC: -1.0,
  monthlyWaterTempNormalsC: [8.6, 7.8, 8.3, 11.0, 15.6, 20.8, 24.2, 25.0, 22.0, 17.8, 13.8, 10.5],
  onshoreWindSectorDeg: { fromDeg: 350, toDeg: 115 },
  effectiveFetchKm: 310,
  convectiveInstabilityUpperHpa: 850,
  dekWatchDeltaTC: 11.5,
  dekHeavyDeltaTC: 16.0
});

const WB_EAST_BLACK_SEA = makeDefaultWaterBody({
  id: "EAST_BLACK_SEA",
  labelTr: "Doğu Karadeniz Havzası",
  kind: "open_sea",
  sampleCoord: { lat: 41.12, lon: 39.72 },
  surfaceElevationM: 0,
  freezingPointC: -1.0,
  monthlyWaterTempNormalsC: [9.8, 8.9, 9.3, 11.8, 16.2, 21.4, 25.0, 26.1, 23.4, 19.4, 15.2, 11.8],
  onshoreWindSectorDeg: { fromDeg: 280, toDeg: 60 },
  effectiveFetchKm: 360,
  convectiveInstabilityUpperHpa: 850,
  dekWatchDeltaTC: 11.5,
  dekHeavyDeltaTC: 16.0
});

const WB_SOUTH_EAST_MARMARA = makeDefaultWaterBody({
  id: "SOUTH_EAST_MARMARA",
  labelTr: "Marmara Denizi",
  kind: "inland_sea",
  sampleCoord: { lat: 40.62, lon: 28.85 },
  surfaceElevationM: 0,
  freezingPointC: -1.2,
  monthlyWaterTempNormalsC: [9.6, 8.8, 9.4, 12.2, 16.8, 21.6, 24.4, 24.8, 21.8, 17.8, 13.8, 11.2],
  onshoreWindSectorDeg: { fromDeg: 285, toDeg: 65 },
  effectiveFetchKm: 75,
  convectiveInstabilityUpperHpa: 850,
  dekWatchDeltaTC: 11.5,
  dekHeavyDeltaTC: 16.0
});

const WB_NORTH_MARMARA_TEKIRDAG = makeDefaultWaterBody({
  id: "NORTH_MARMARA",
  labelTr: "Kuzey Marmara & Karadeniz Koridoru",
  kind: "inland_sea",
  sampleCoord: { lat: 40.92, lon: 27.55 },
  surfaceElevationM: 0,
  freezingPointC: -1.2,
  monthlyWaterTempNormalsC: [9.4, 8.6, 9.2, 12.0, 16.6, 21.4, 24.2, 24.6, 21.6, 17.6, 13.8, 11.0],
  onshoreWindSectorDeg: { fromDeg: 15, toDeg: 165 },
  effectiveFetchKm: 75,
  convectiveInstabilityUpperHpa: 850,
  dekWatchDeltaTC: 11.5,
  dekHeavyDeltaTC: 16.0
});

const WB_NORTH_AEGEAN = makeDefaultWaterBody({
  id: "NORTH_AEGEAN",
  labelTr: "Kuzey Ege & Çanakkale Boğazı",
  kind: "open_sea",
  sampleCoord: { lat: 40.05, lon: 26.2 },
  surfaceElevationM: 0,
  freezingPointC: -1.9,
  monthlyWaterTempNormalsC: [12.2, 11.6, 12.1, 14.2, 17.8, 21.8, 24.2, 24.6, 22.2, 18.8, 15.6, 13.4],
  onshoreWindSectorDeg: { fromDeg: 300, toDeg: 70 },
  effectiveFetchKm: 115,
  convectiveInstabilityUpperHpa: 850,
  dekWatchDeltaTC: 11.5,
  dekHeavyDeltaTC: 16.0
});

const WB_LAKE_VAN_EAST = makeDefaultWaterBody({
  id: "LAKE_VAN_EAST",
  labelTr: "Van Gölü (1648 m Sodalı Su Kütlesi)",
  kind: "alkaline_lake",
  sampleCoord: { lat: 38.56, lon: 43.22 },
  surfaceElevationM: 1648,
  freezingPointC: -1.2,
  monthlyWaterTempNormalsC: [3.8, 3.4, 4.6, 7.8, 12.6, 17.5, 21.4, 22.3, 19.2, 14.8, 9.9, 5.8],
  onshoreWindSectorDeg: { fromDeg: 180, toDeg: 35 },
  effectiveFetchKm: 95,
  convectiveInstabilityUpperHpa: 700,
  dekWatchDeltaTC: 10.5,
  dekHeavyDeltaTC: 15.0
});

const WB_LAKE_VAN_WEST = makeDefaultWaterBody({
  id: "LAKE_VAN_WEST",
  labelTr: "Van Gölü Batı Havzası (Tatvan – Ahlat)",
  kind: "alkaline_lake",
  sampleCoord: { lat: 38.56, lon: 42.45 },
  surfaceElevationM: 1648,
  freezingPointC: -1.2,
  monthlyWaterTempNormalsC: [3.8, 3.4, 4.6, 7.8, 12.6, 17.5, 21.4, 22.3, 19.2, 14.8, 9.9, 5.8],
  onshoreWindSectorDeg: { fromDeg: 350, toDeg: 185 },
  effectiveFetchKm: 105,
  convectiveInstabilityUpperHpa: 700,
  dekWatchDeltaTC: 10.5,
  dekHeavyDeltaTC: 15.0
});

export const DEFAULT_PROVINCE_WATER_BODIES: Readonly<
  Partial<Record<TrProvinceCode, readonly WaterBodySpec[]>>
> = Object.freeze({
  "TR-34": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 41.24, 29.02, "34")],
  "TR-41": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 41.15, 30.15, "41")],
  "TR-54": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 41.12, 30.65, "54")],
  "TR-81": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 41.1, 31.12, "81")],
  "TR-67": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 41.52, 31.78, "67")],
  "TR-74": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 41.76, 32.38, "74")],
  "TR-37": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 42.02, 33.76, "37")],
  "TR-57": [withLocalSampleCoord(WB_WEST_BLACK_SEA, 42.06, 35.15, "57")],
  "TR-55": [withLocalSampleCoord(WB_EAST_BLACK_SEA, 41.36, 36.36, "55")],
  "TR-52": [withLocalSampleCoord(WB_EAST_BLACK_SEA, 41.04, 37.88, "52")],
  "TR-28": [withLocalSampleCoord(WB_EAST_BLACK_SEA, 40.98, 38.39, "28")],
  "TR-61": [withLocalSampleCoord(WB_EAST_BLACK_SEA, 41.08, 39.75, "61")],
  "TR-53": [withLocalSampleCoord(WB_EAST_BLACK_SEA, 41.12, 40.53, "53")],
  "TR-08": [withLocalSampleCoord(WB_EAST_BLACK_SEA, 41.42, 41.38, "08")],
  "TR-39": [WB_THRACE_BLACK_SEA],
  "TR-59": [WB_NORTH_MARMARA_TEKIRDAG],
  "TR-10": [
    withLocalSampleCoord(WB_SOUTH_EAST_MARMARA, 40.42, 27.95, "10M"),
    withLocalSampleCoord(WB_NORTH_AEGEAN, 39.56, 26.9, "10A")
  ],
  "TR-77": [withLocalSampleCoord(WB_SOUTH_EAST_MARMARA, 40.68, 29.27, "77")],
  "TR-17": [
    WB_NORTH_AEGEAN,
    withLocalSampleCoord(WB_SOUTH_EAST_MARMARA, 40.42, 27.1, "17M")
  ],
  "TR-65": [WB_LAKE_VAN_EAST],
  "TR-13": [WB_LAKE_VAN_WEST]
});

export interface EvaluateSeaEffectSnowInput {
  lat: number;
  lon: number;
  seaSurfaceTempC?: number | null;
  temp850hPa: number | null;
  surfaceTempC: number;
  windSpeedKmh: number;
  windDirDeg: number;
  precipMmHr: number;
  provinceCode?: ProvinceCode | null;
  waterBodies?: readonly WaterBodySpec[];
  liveWaterTempC?: number | null;
  /** Backward-compatible alias for Marmara / live sea-surface temperature (°C) */
  marmaraSstC?: number | null;
  /** Upper-level 700 hPa temperature (°C) for high-elevation lakes/plateaus (`>= 1200..1300 m`, e.g. Lake Van 1648 m) */
  temp700hPa?: number | null;
  soundingLevels?: SoundingLevel[];
  elevationM?: number;
  lapseRateCPerKm?: number;
  month?: number;
  /** Optional target sub-basin ID for `subBasinInfluenceWeights` barrier gating (`< 0.22` -> passive) */
  subBasinId?: string | null;
  /** Optional precomputed coastal/shoreline distance (km) */
  coastalDistanceKm?: number | null;
  /** Maximum inland DEK penetration reach (km); defaults to `60 km` */
  maxDekReachKm?: number | null;
  locationName?: string | null;
  districtName?: string | null;
  locationId?: string | null;
}

/**
 * Resolves free-atmosphere `700 hPa` (~3010 m) temperature (°C) for high-altitude (`>= 1200..1300 m`)
 * convective instability (`LST/SST - T700`), filtering out subterranean Shuell levels.
 */
export function resolveUpper700TempC(
  params: Pick<
    EvaluateSeaEffectSnowInput,
    "temp700hPa" | "soundingLevels" | "elevationM" | "lapseRateCPerKm" | "surfaceTempC"
  >,
  lakeElevationM = 1648
): number {
  if (typeof params.temp700hPa === "number" && Number.isFinite(params.temp700hPa)) {
    return params.temp700hPa;
  }
  const refElevM =
    typeof params.elevationM === "number" && Number.isFinite(params.elevationM)
      ? Math.max(0, params.elevationM)
      : Math.max(0, lakeElevationM);

  const aboveLevels = filterAboveSurfaceSoundingLevels(params.soundingLevels, refElevM);
  if (aboveLevels.length > 0) {
    let bestLv: SoundingLevel | null = null;
    let bestDiff = Infinity;
    for (const lv of aboveLevels) {
      const diff = Math.abs(lv.pressure - 700);
      if (diff <= 35 && Number.isFinite(lv.temperature) && diff < bestDiff) {
        bestDiff = diff;
        bestLv = lv;
      }
    }
    if (bestLv !== null) {
      return bestLv.temperature;
    }
  }

  const lapsePerKm = clamp(params.lapseRateCPerKm ?? 6.4, 4.5, 9.5);
  const dzTo700Km = Math.max(0.4, (3010 - refElevM) / 1000);
  return params.surfaceTempC - lapsePerKm * dzTo700Km;
}

const DEFAULT_MAX_DEK_REACH_KM = 60;
const MIN_SUB_BASIN_DEK_WEIGHT = 0.22;

export function evaluateSeaEffectSnow(
  params: EvaluateSeaEffectSnowInput
): { status: DekSnowStatus; deltaTSst850C: number | null } {
  const {
    lat,
    lon,
    seaSurfaceTempC,
    temp850hPa,
    surfaceTempC,
    windSpeedKmh,
    windDirDeg
  } = params;

  // 1. Explicit empty waterBodies (`[]`) strictly disables DEK across all provinces (including interior TR-16 districts)
  if (params.waterBodies !== undefined && params.waterBodies.length === 0) {
    return { status: "none", deltaTSst850C: null };
  }

  const reachLimitKm =
    typeof params.maxDekReachKm === "number" &&
    Number.isFinite(params.maxDekReachKm) &&
    params.maxDekReachKm > 0
      ? params.maxDekReachKm
      : DEFAULT_MAX_DEK_REACH_KM;

  const resolvedProvince = resolveEffectiveSnowProvince(lat, lon, params.provinceCode);
  const rawLiveWaterTemp =
    params.liveWaterTempC !== undefined &&
    params.liveWaterTempC !== null &&
    Number.isFinite(params.liveWaterTempC)
      ? params.liveWaterTempC
      : seaSurfaceTempC !== undefined &&
          seaSurfaceTempC !== null &&
          Number.isFinite(seaSurfaceTempC)
        ? seaSurfaceTempC
        : params.marmaraSstC !== undefined &&
            params.marmaraSstC !== null &&
            Number.isFinite(params.marmaraSstC)
          ? params.marmaraSstC
          : null;

  // 2. TR-16 Bursa Marmara SST / DEK path:
  //    - Canonical WMO 17116 (40.2308, 29.0133, 100 m) & Marmara-coupled inner districts stay 100% bit-identical.
  //    - Barrier-behind Bursa districts (Orhaneli, İnegöl, Yenişehir, Keles, Büyükorhan, Harmancık, İznik)
  //      or points beyond `maxDekReachKm` return `none` with zero fake Marmara DEK leakage.
  if (resolvedProvince === "TR-16" && params.waterBodies === undefined) {
    const isCanon17116 = isCanonicalBursaWmoOrigin({
      id: params.locationId ?? undefined,
      name: params.locationName ?? undefined,
      district: params.districtName ?? undefined,
      lat,
      lon,
      elevation: params.elevationM
    });

    if (!isCanon17116) {
      const bursaProfile = resolveBursaDistrictProfile({
        id: params.locationId ?? undefined,
        name: params.locationName ?? undefined,
        district: params.districtName ?? undefined,
        lat,
        lon,
        elevation: params.elevationM
      });
      if (!bursaProfile.waterBodies.includes("MARMARA_SEA")) {
        return { status: "none", deltaTSst850C: null };
      }
      const marmaraDistKm =
        typeof params.coastalDistanceKm === "number" &&
        Number.isFinite(params.coastalDistanceKm) &&
        params.coastalDistanceKm >= 0
          ? params.coastalDistanceKm
          : Math.min(
              haversineDistanceKm(lat, lon, 40.42, 28.98),
              haversineDistanceKm(lat, lon, 40.39, 28.42)
            );
      if (marmaraDistKm > reachLimitKm) {
        return { status: "none", deltaTSst850C: null };
      }
    } else if (
      typeof params.coastalDistanceKm === "number" &&
      Number.isFinite(params.coastalDistanceKm) &&
      params.coastalDistanceKm > reachLimitKm
    ) {
      return { status: "none", deltaTSst850C: null };
    }

    const targetElevTr16 =
      typeof params.elevationM === "number" && Number.isFinite(params.elevationM)
        ? params.elevationM
        : 100;
    const effSst = rawLiveWaterTemp !== null ? rawLiveWaterTemp : 10.5;
    const normDir = ((windDirDeg % 360) + 360) % 360;
    const isNortherlyFetch = normDir >= 305 || normDir <= 70;

    if (targetElevTr16 >= 1300) {
      const t700 = resolveUpper700TempC(params, 0);
      const deltaT700 = Number((effSst - t700).toFixed(1));
      if (
        !isNortherlyFetch ||
        surfaceTempC > 4.5 ||
        !Number.isFinite(windSpeedKmh) ||
        windSpeedKmh < 5 ||
        deltaT700 < 18.0
      ) {
        return { status: "none", deltaTSst850C: deltaT700 };
      }
      if (
        windSpeedKmh >= 13 &&
        deltaT700 >= 22.5 &&
        surfaceTempC <= 2.5 &&
        (params.precipMmHr >= 0.25 || windSpeedKmh >= 18)
      ) {
        return { status: "heavy_dek", deltaTSst850C: deltaT700 };
      }
      if (windSpeedKmh >= 9 && deltaT700 >= 19.5 && surfaceTempC <= 3.5) {
        return { status: "moderate_dek", deltaTSst850C: deltaT700 };
      }
      return { status: "watch", deltaTSst850C: deltaT700 };
    }

    if (temp850hPa === null || !Number.isFinite(temp850hPa)) {
      return { status: "none", deltaTSst850C: null };
    }
    const deltaT = Number((effSst - temp850hPa).toFixed(1));

    if (
      !isNortherlyFetch ||
      surfaceTempC > 4.5 ||
      !Number.isFinite(windSpeedKmh) ||
      windSpeedKmh < 5 ||
      deltaT < 11.5
    ) {
      return { status: "none", deltaTSst850C: deltaT };
    }
    if (
      windSpeedKmh >= 13 &&
      deltaT >= 16.0 &&
      surfaceTempC <= 2.5 &&
      (params.precipMmHr >= 0.25 || windSpeedKmh >= 18)
    ) {
      return { status: "heavy_dek", deltaTSst850C: deltaT };
    }
    if (windSpeedKmh >= 9 && deltaT >= 13.0 && surfaceTempC <= 3.5) {
      return { status: "moderate_dek", deltaTSst850C: deltaT };
    }
    return { status: "watch", deltaTSst850C: deltaT };
  }

  // 3. Other 80 provinces & GLOBAL: gated on real waterBodies, sub-basin barrier coupling,
  //    coastal reach (`<= maxDekReachKm`), and high-elevation (`>= 1200 / 1300 m`) lake/700 hPa rules.
  const rawBodies: readonly WaterBodySpec[] =
    params.waterBodies !== undefined
      ? params.waterBodies
      : isTrProvinceCode(resolvedProvince)
        ? (DEFAULT_PROVINCE_WATER_BODIES[resolvedProvince] ?? [])
        : [];

  const validBodies = rawBodies.filter((wb) =>
    wb.kind === "fresh_lake" ? wb.effectiveFetchKm >= 45 : wb.effectiveFetchKm >= 25
  );
  if (validBodies.length === 0) {
    return { status: "none", deltaTSst850C: null };
  }

  const normDir = ((windDirDeg % 360) + 360) % 360;
  const monthIdx = clamp((params.month ?? 1) - 1, 0, 11);

  let bestStatus: DekSnowStatus = "none";
  let bestDeltaT: number | null = null;

  for (const wb of validBodies) {
    // Gate A: Sub-basin barrier influence weight (`< 0.22` -> passive)
    const weightEntries = Object.entries(wb.subBasinInfluenceWeights ?? {});
    if (weightEntries.length > 0) {
      if (params.subBasinId && params.subBasinId.trim().length > 0) {
        const subW = wb.subBasinInfluenceWeights[params.subBasinId.trim()];
        if (subW === undefined || subW < MIN_SUB_BASIN_DEK_WEIGHT) {
          continue;
        }
      } else {
        const maxPossibleWeight = weightEntries.reduce((m, [, w]) => Math.max(m, w), 0);
        if (maxPossibleWeight < MIN_SUB_BASIN_DEK_WEIGHT) {
          continue;
        }
      }
    }

    // Gate B: Coastal / sampleCoord reach (`> maxDekReachKm` -> passive)
    const distToWaterKm =
      typeof params.coastalDistanceKm === "number" &&
      Number.isFinite(params.coastalDistanceKm) &&
      params.coastalDistanceKm >= 0
        ? params.coastalDistanceKm
        : haversineDistanceKm(lat, lon, wb.sampleCoord.lat, wb.sampleCoord.lon);
    if (distToWaterKm > reachLimitKm) {
      continue;
    }

    // Gate C: High-elevation (`>= 1200 m`) lake & reservoir filter
    const targetElevM =
      typeof params.elevationM === "number" && Number.isFinite(params.elevationM)
        ? params.elevationM
        : wb.surfaceElevationM;
    const isHighTerrainOrLake1200 =
      wb.surfaceElevationM >= 1200 || targetElevM >= 1200;

    if (isHighTerrainOrLake1200) {
      // Never generate DEK over freshwater / dam reservoirs at `>= 1200 m`
      if (wb.kind === "fresh_lake") {
        continue;
      }
      // Only open_sea | inland_sea upslope or deep alkaline Lake Van (`fetch >= 80 km`) is allowed
      if (wb.kind === "alkaline_lake" && wb.effectiveFetchKm < 80) {
        continue;
      }
    }

    const effWaterTemp =
      rawLiveWaterTemp !== null
        ? rawLiveWaterTemp
        : wb.monthlyWaterTempNormalsC[monthIdx];

    const isHighAltitudeLake =
      wb.surfaceElevationM >= 1200 ||
      (wb.surfaceElevationM >= 1000 && wb.convectiveInstabilityUpperHpa === 700);
    const use700ForHighSeaSlope =
      !isHighAltitudeLake &&
      (wb.kind === "open_sea" || wb.kind === "inland_sea") &&
      targetElevM >= 1300;

    let upperTempC: number;
    let watchThr: number;
    let modThr: number;
    let heavyThr: number;

    if (isHighAltitudeLake) {
      // High-altitude lake rule (e.g. Lake Van 1648 m where 850 hPa is underground): use 700 hPa instability
      upperTempC = resolveUpper700TempC(params, wb.surfaceElevationM);
      watchThr =
        wb.kind === "alkaline_lake"
          ? Math.min(wb.dekWatchDeltaTC, 12.0)
          : Math.max(18.0, wb.dekWatchDeltaTC);
      modThr = Math.max(12.0, watchThr + 1.4);
      heavyThr = wb.dekHeavyDeltaTC;
    } else if (use700ForHighSeaSlope) {
      // High-elevation (`>= 1300 m`) coastal mountain slope above sea level: use 700 hPa (`SST - T700 >= 18°C`)
      upperTempC = resolveUpper700TempC(params, wb.surfaceElevationM);
      watchThr = Math.max(18.0, wb.dekWatchDeltaTC + 6.5);
      modThr = Math.max(19.5, watchThr + 1.5);
      heavyThr = Math.max(22.0, wb.dekHeavyDeltaTC + 6.0);
    } else {
      if (temp850hPa === null || !Number.isFinite(temp850hPa)) {
        continue;
      }
      upperTempC = temp850hPa;
      watchThr = wb.dekWatchDeltaTC;
      modThr = 13.0;
      heavyThr = wb.dekHeavyDeltaTC;
    }

    const deltaT = Number((effWaterTemp - upperTempC).toFixed(1));
    if (bestDeltaT === null || deltaT > bestDeltaT) {
      bestDeltaT = deltaT;
    }

    const isOnshore = isWindInOnshoreSector(normDir, wb.onshoreWindSectorDeg);
    if (
      !isOnshore ||
      surfaceTempC > 4.5 ||
      !Number.isFinite(windSpeedKmh) ||
      windSpeedKmh < 5 ||
      deltaT < watchThr
    ) {
      continue;
    }

    let candidateStatus: DekSnowStatus;
    if (
      windSpeedKmh >= 13 &&
      deltaT >= heavyThr &&
      surfaceTempC <= 2.5 &&
      (params.precipMmHr >= 0.25 || windSpeedKmh >= 18)
    ) {
      candidateStatus = "heavy_dek";
    } else if (windSpeedKmh >= 9 && deltaT >= modThr && surfaceTempC <= 3.5) {
      candidateStatus = "moderate_dek";
    } else {
      candidateStatus = "watch";
    }

    if (DEK_SEVERITY_RANK[candidateStatus] > DEK_SEVERITY_RANK[bestStatus]) {
      bestStatus = candidateStatus;
      bestDeltaT = deltaT;
    }
  }

  return { status: bestStatus, deltaTSst850C: bestDeltaT };
}

const ICING_SEVERITY_RANK: Record<RoadIcingRisk, number> = {
  none: 0,
  low: 1,
  high: 2,
  black_ice: 3
};

const BLOWING_SEVERITY_RANK: Record<BlowingSnowRisk, number> = {
  none: 0,
  drifting: 1,
  blizzard: 2
};

const DEK_SEVERITY_RANK: Record<DekSnowStatus, number> = {
  none: 0,
  watch: 1,
  moderate_dek: 2,
  heavy_dek: 3
};

export function maxIcingRisk(a: RoadIcingRisk, b: RoadIcingRisk): RoadIcingRisk {
  return ICING_SEVERITY_RANK[b] > ICING_SEVERITY_RANK[a] ? b : a;
}

export function maxBlowingSnowRisk(
  a: BlowingSnowRisk,
  b: BlowingSnowRisk
): BlowingSnowRisk {
  return BLOWING_SEVERITY_RANK[b] > BLOWING_SEVERITY_RANK[a] ? b : a;
}

export function maxDekStatus(a: DekSnowStatus, b: DekSnowStatus): DekSnowStatus {
  return DEK_SEVERITY_RANK[b] > DEK_SEVERITY_RANK[a] ? b : a;
}

// ============================================================================
// 4. COUPLED 2-SURFACE (GRASS/SOIL vs. ASPHALT/ROAD) SNOW TIMELINE SIMULATOR
// ============================================================================

export interface AntecedentThermalHour {
  temp2mC: number;
  shortwaveWm2: number;
  cloudCoverPct: number;
  precipMmHr?: number;
  snowfallCm?: number;
  wetBulbC?: number;
}

export interface SnowSimulationHourInput {
  timeIso: string;
  dateYmd: string;
  leadHour: number;
  elevationM: number;
  lat: number;
  lon: number;
  temp2mC: number;
  tempP10C?: number;
  tempP90C?: number;
  rh2mPct: number;
  wetBulbC: number;
  windSpeedKmh: number;
  windGustsKmh: number;
  windDirDeg: number;
  cloudCoverPct: number;
  solarElevationDeg: number;
  shortwaveWm2: number;
  precipMmHr: number;
  precipP90MmHr: number;
  precipProbPct: number;
  rawModelSnowfallCm: number;
  precipPhase: PrecipPhase;
  freezingLevelM: number | null;
  temp850hPa: number | null;
  capeJkg: number;
  seaSurfaceTempC: number | null;
  /** Optional province code (`TR-01..TR-81` or `"GLOBAL"`); auto-resolved from `lat/lon` when omitted */
  provinceCode?: ProvinceCode | null;
  /** Optional province water-body definitions for DEK / Lake-Effect Snow gating */
  waterBodies?: readonly WaterBodySpec[];
  /** Live sea or lake surface temperature (°C) */
  liveWaterTempC?: number | null;
  /** Backward-compatible alias for Marmara / live SST (°C) */
  marmaraSstC?: number | null;
  /** Optional 700 hPa temperature (°C) for high-altitude lake-effect snow (e.g. Lake Van 1648 m) */
  temp700hPa?: number | null;
  soundingLevels?: SoundingLevel[];
  lapseRateCPerKm?: number;
  /** Optional ensemble temperature members at this hour for exact snow probability */
  ensembleTempMembersC?: number[] | null;
  /** Faz K3: `memberKey`-aligned joint `(T_k, P_k)` ensemble pairs (eliminates marginal-product `P(precip) × P(cold)` error) */
  ensemblePairedMembers?: ReadonlyArray<PairedEnsembleMemberSample> | null;
  /** Optional target sub-basin ID & coastal distance for DEK barrier gating */
  subBasinId?: string | null;
  coastalDistanceKm?: number | null;
  maxDekReachKm?: number | null;
  /** Faz 0 H7: Low cloud cover (%) for accurate nocturnal longwave radiative cooling under thin cirrus */
  cloudCoverLowPct?: number | null;
  /** Faz 0 H7: Observed/modeled 0 cm soil temperature (°C, null-safe for hours 361..383) */
  soilTemp0cmC?: number | null;
  /** Faz 0 H7: 700 hPa geometric vertical velocity w (m/s, positive = ascent!) */
  verticalVelocity700Ms?: number | null;
  /** Faz 0 H7: Model snow depth (cm, converted from Open-Meteo `snow_depth` meters) */
  modelSnowDepthCm?: number | null;
}

export interface SimulateSnowTimelineInput {
  hours: SnowSimulationHourInput[];
  antecedentHours?: AntecedentThermalHour[];
  initialSnowpackCm?: number;
  provinceCode?: ProvinceCode | null;
  locationName?: string;
  districtName?: string;
  locationId?: string;
  customBands?: readonly ElevationBandSpec[];
  subBasinId?: string | null;
  coastalDistanceKm?: number | null;
  maxDekReachKm?: number | null;
  waterBodies?: readonly WaterBodySpec[];
  liveWaterTempC?: number | null;
  marmaraSstC?: number | null;
}

export interface SimulatedSnowHourOutput {
  snowLineElevationM: number;
  wetBulbZeroM: number;
  freezingLevelM?: number;
  meltingEnergyJkg: number;
  /** Refined active hydrometeor phase (`"none"` whenever `precipMmHr < 0.05`) */
  refinedPhase: PrecipPhase;
  /** Thermodynamic potential phase if precipitation were active in this column */
  potentialPhase: PrecipPhase;
  /** Probability (%) of observing snowflakes in the air during this hour */
  airSnowProbPct: number;
  /** In-air snowfall during this hour (cm) */
  airSnowCm: number;
  /** P90 upper-bound in-air snowfall (cm) */
  airSnowP90Cm: number;
  /** New snow sticking on grass / natural soil this hour (cm) */
  groundSnowCm: number;
  /** P90 upper-bound ground snow sticking (cm) */
  groundSnowP90Cm: number;
  /** New snow sticking on untreated asphalt / road this hour (cm) */
  roadSnowCm: number;
  /** Unrounded raw hourly snow metrics to eliminate premature `toFixed(1)` daily/cumulative drift */
  rawAirSnowCm: number;
  rawAirSnowP90Cm: number;
  rawGroundSnowCm: number;
  rawGroundSnowP90Cm: number;
  rawRoadSnowCm: number;
  airSnowCmRaw: number;
  airSnowP90CmRaw: number;
  groundSnowCmRaw: number;
  groundSnowP90CmRaw: number;
  roadSnowCmRaw: number;
  /** Surviving snowpack depth on grass/soil at end of hour after melt & compaction (cm) */
  snowpackDepthCm: number;
  /** Surviving snow depth on asphalt/road at end of hour (cm) */
  roadSnowDepthCm: number;
  /** Running cumulative in-air snowfall from T0 (cm) */
  cumulativeAirSnowCm: number;
  /** Running cumulative ground-sticking snow from T0 (cm) */
  cumulativeGroundSnowCm: number;
  soilTempC: number;
  roadTempC: number;
  slr: number;
  snowQualityTr: SnowQualityLabelTr;
  icingRisk: RoadIcingRisk;
  blowingSnowRisk: BlowingSnowRisk;
  dekStatus: DekSnowStatus;
  dekDeltaTSst850C: number | null;
  elevationBands: ElevationSnowBand[];
}

interface SurfaceThermalState {
  soilTempC: number;
  roadTempC: number;
  soilSweMm: number;
  soilDepthCm: number;
  roadSweMm: number;
  roadDepthCm: number;
  roadWetFilmMm: number;
}

function stepSurfaceSnowEnergyBalance(
  state: SurfaceThermalState,
  params: {
    temp2mC: number;
    rh2mPct?: number;
    wetBulbC: number;
    windSpeedKmh: number;
    cloudCoverPct: number;
    cloudCoverLowPct?: number | null;
    shortwaveWm2: number;
    liquidRainMm: number;
    fallingSnowSweMm: number;
    slr: number;
    isFreezingRain: boolean;
  }
): {
  groundSnowNewCm: number;
  roadSnowNewCm: number;
  icingRisk: RoadIcingRisk;
} {
  const {
    temp2mC,
    rh2mPct,
    wetBulbC,
    windSpeedKmh,
    cloudCoverPct,
    cloudCoverLowPct,
    shortwaveWm2,
    liquidRainMm,
    fallingSnowSweMm,
    slr,
    isFreezingRain
  } = params;

  // Faz K2: Latent condensation (humid Lodos `e_air > 6.112 hPa`) / sublimation (dry cold air) flux (`L_v = 7.485 × L_f`)
  const snowpackLatentFluxWm2 =
    typeof rh2mPct === "number" && Number.isFinite(rh2mPct)
      ? computeSnowpackLatentFluxWh({ temp2mC, rhPct: rh2mPct, windSpeedKmh })
          .latentHeatFluxWm2
      : 0;

  const windMs = Math.max(0.5, windSpeedKmh / 3.6);
  // Thin high cirrus (`cloudCoverPct=90%, cloudCoverLowPct=5%`) is semi-transparent in longwave IR
  const effectiveLwCloudPct =
    typeof cloudCoverLowPct === "number" && Number.isFinite(cloudCoverLowPct)
      ? Math.max(clamp(cloudCoverLowPct, 0, 100), clamp(cloudCoverPct, 0, 100) * 0.35)
      : cloudCoverPct;
  const cloudFrac = clamp(effectiveLwCloudPct / 100, 0, 1);

  const netLongwaveLossWm2 = 68 * (1 - 0.84 * Math.pow(cloudFrac, 1.25));

  const soilAlbedo =
    state.soilDepthCm >= 1.2 ? 0.74 : state.soilDepthCm > 0.15 ? 0.52 : 0.24;
  const roadAlbedo =
    state.roadDepthCm >= 1.0 ? 0.66 : state.roadDepthCm > 0.15 ? 0.42 : 0.12;

  const swSoilWm2 = shortwaveWm2 * (1 - soilAlbedo);
  const swRoadWm2 = shortwaveWm2 * (1 - roadAlbedo);

  const hConvSoil = 5.5 + 2.4 * Math.pow(windMs, 0.8);
  const hConvRoad = 6.5 + 2.8 * Math.pow(windMs, 0.8);

  const rainHeatWh =
    liquidRainMm > 0 && temp2mC > 0 ? liquidRainMm * temp2mC * 1.16 : 0;

  // --- 1. EVOLVE UNCOVERED / SUB-SNOW SKIN TEMPERATURES BEFORE PRECIPITATION ---
  if (state.soilDepthCm < 0.25) {
    const netForcingSoil =
      swSoilWm2 - netLongwaveLossWm2 + hConvSoil * (temp2mC - state.soilTempC);
    state.soilTempC = clamp(state.soilTempC + netForcingSoil / 40.3, -24, 48);
  } else {
    state.soilTempC = clamp(
      state.soilTempC + (0.15 - state.soilTempC) * 0.08,
      -8,
      2.5
    );
  }

  if (state.roadDepthCm < 0.25) {
    const netForcingRoad =
      4.5 + swRoadWm2 - netLongwaveLossWm2 + hConvRoad * (temp2mC - state.roadTempC);
    state.roadTempC = clamp(state.roadTempC + netForcingRoad / 54.2, -22, 56);
  } else {
    state.roadTempC = clamp(
      state.roadTempC + (0.25 - state.roadTempC) * 0.09,
      -8,
      3.0
    );
  }

  const evapRoadMm = clamp(
    0.06 + windMs * 0.02 + swRoadWm2 * 0.0006,
    0.04,
    0.45
  );
  state.roadWetFilmMm = clamp(
    state.roadWetFilmMm + liquidRainMm - evapRoadMm,
    0,
    3.5
  );

  // --- 2. INCOMING SNOWFALL STICKING vs. CONTACT MELTING ---
  let groundSnowNewCm = 0;
  let roadSnowNewCm = 0;
  const effSlr = slr > 0 ? slr : 10;

  if (fallingSnowSweMm > 0.005) {
    const soilCondHeatWh = state.soilTempC > 0 ? state.soilTempC * 26.5 : 0;
    const soilAirHeatWh = wetBulbC > 0 ? wetBulbC * hConvSoil * 0.75 : 0;
    const soilSolarMeltWh = swSoilWm2 * 0.55;
    const totalSoilMeltWh = Math.max(
      0,
      soilCondHeatWh +
        soilAirHeatWh +
        soilSolarMeltWh +
        rainHeatWh -
        (state.soilTempC <= 0 ? netLongwaveLossWm2 * 0.35 : 0)
    );
    const soilMeltCapSweMm = totalSoilMeltWh / MELT_ENERGY_PER_MM_WH;
    const meltedOnSoilMm = Math.min(fallingSnowSweMm, soilMeltCapSweMm);
    const survivingSoilSweMm = Math.max(0, fallingSnowSweMm - meltedOnSoilMm);

    if (meltedOnSoilMm > 0) {
      const latentChillingC = (meltedOnSoilMm * MELT_ENERGY_PER_MM_WH) / 40.3;
      state.soilTempC = Math.max(-0.2, state.soilTempC - latentChillingC);
    }

    groundSnowNewCm = survivingSoilSweMm * (effSlr / 10);
    state.soilSweMm += survivingSoilSweMm;
    state.soilDepthCm += groundSnowNewCm;

    const roadCondHeatWh = state.roadTempC > 0 ? state.roadTempC * 38.0 : 0;
    const roadAirHeatWh = wetBulbC > 0 ? wetBulbC * hConvRoad * 0.85 : 0;
    const roadSolarMeltWh = swRoadWm2 * 0.72;
    const totalRoadMeltWh = Math.max(
      0,
      roadCondHeatWh +
        roadAirHeatWh +
        roadSolarMeltWh +
        rainHeatWh +
        3.5 -
        (state.roadTempC <= 0 ? netLongwaveLossWm2 * 0.3 : 0)
    );
    const roadMeltCapSweMm = totalRoadMeltWh / MELT_ENERGY_PER_MM_WH;
    const meltedOnRoadMm = Math.min(fallingSnowSweMm, roadMeltCapSweMm);
    const survivingRoadSweMm = Math.max(0, fallingSnowSweMm - meltedOnRoadMm);

    if (meltedOnRoadMm > 0) {
      const latentRoadChillC = (meltedOnRoadMm * MELT_ENERGY_PER_MM_WH) / 54.2;
      state.roadTempC = Math.max(-0.2, state.roadTempC - latentRoadChillC);
      state.roadWetFilmMm = clamp(state.roadWetFilmMm + meltedOnRoadMm, 0, 3.5);
    }

    roadSnowNewCm = survivingRoadSweMm * (effSlr / 10);
    state.roadSweMm += survivingRoadSweMm;
    state.roadDepthCm += roadSnowNewCm;
  }

  // --- 3. SNOWPACK SETTLING (COMPACTION) & EXISTING PACK ABLATION ---
  if (state.soilSweMm > 0.01) {
    const minCompactedDepthCm = state.soilSweMm * 0.36;
    const settleRate = temp2mC >= 0 ? 0.032 : 0.014;
    state.soilDepthCm = Math.max(
      minCompactedDepthCm,
      state.soilDepthCm - (state.soilDepthCm - minCompactedDepthCm) * settleRate
    );

    const packMeltWh = Math.max(
      0,
      (temp2mC > 0.2 ? (temp2mC - 0.2) * hConvSoil * 0.52 : 0) +
        Math.max(0, swSoilWm2 - netLongwaveLossWm2 * 0.6) * 0.42 +
        rainHeatWh +
        snowpackLatentFluxWm2 * 0.55
    );
    if (packMeltWh > 4) {
      const packMeltMm = Math.min(
        state.soilSweMm,
        packMeltWh / MELT_ENERGY_PER_MM_WH
      );
      const fracLost = packMeltMm / Math.max(0.01, state.soilSweMm);
      state.soilSweMm = Math.max(0, state.soilSweMm - packMeltMm);
      state.soilDepthCm = Math.max(0, state.soilDepthCm * (1 - fracLost));
    }
    if (state.soilSweMm < 0.02) {
      state.soilSweMm = 0;
      state.soilDepthCm = 0;
    }
  }

  if (state.roadSweMm > 0.01) {
    const minRoadCompactedCm = state.roadSweMm * 0.32;
    state.roadDepthCm = Math.max(
      minRoadCompactedCm,
      state.roadDepthCm - (state.roadDepthCm - minRoadCompactedCm) * 0.045
    );
    const roadPackMeltWh = Math.max(
      0,
      (temp2mC > 0.0 ? temp2mC * hConvRoad * 0.62 : 0) +
        Math.max(0, swRoadWm2 - netLongwaveLossWm2 * 0.5) * 0.58 +
        rainHeatWh +
        snowpackLatentFluxWm2 * 0.65 +
        4.0
    );
    if (roadPackMeltWh > 4) {
      const meltMm = Math.min(
        state.roadSweMm,
        roadPackMeltWh / MELT_ENERGY_PER_MM_WH
      );
      const fracLost = meltMm / Math.max(0.01, state.roadSweMm);
      state.roadSweMm = Math.max(0, state.roadSweMm - meltMm);
      state.roadDepthCm = Math.max(0, state.roadDepthCm * (1 - fracLost));
      state.roadWetFilmMm = clamp(state.roadWetFilmMm + meltMm, 0, 3.5);
    }
    if (state.roadSweMm < 0.02) {
      state.roadSweMm = 0;
      state.roadDepthCm = 0;
    }
  }

  // --- 4. BLACK ICE & PAVEMENT GLAZE DIAGNOSTICS ---
  let icingRisk: RoadIcingRisk = "none";
  if (isFreezingRain && liquidRainMm >= 0.08) {
    icingRisk = "black_ice";
  } else if (
    state.roadTempC <= -0.2 &&
    state.roadWetFilmMm >= 0.12 &&
    state.roadDepthCm < 0.8
  ) {
    icingRisk = "black_ice";
  } else if (
    state.roadTempC <= 0.1 &&
    (state.roadDepthCm >= 0.4 || state.roadWetFilmMm >= 0.08)
  ) {
    icingRisk = state.roadTempC <= -1.2 ? "high" : "low";
  } else if (
    temp2mC <= 1.0 &&
    state.roadTempC <= 0.6 &&
    state.roadWetFilmMm >= 0.15
  ) {
    icingRisk = "low";
  }

  return {
    groundSnowNewCm: groundSnowNewCm < 0.004 ? 0 : groundSnowNewCm,
    roadSnowNewCm: roadSnowNewCm < 0.004 ? 0 : roadSnowNewCm,
    icingRisk
  };
}

// ============================================================================
// 5. REFERENCE-RELATIVE OROGRAPHIC PROFILE `W_oro(z)` & 4-TIER CROSS-SECTION
// ============================================================================

const OROGRAPHIC_PROFILE_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0.91],
  [15, 0.92],
  [100, 1.0],
  [550, 1.18],
  [1850, 1.52],
  [2500, 1.64]
];

/**
 * Continuous piecewise-linear orographic precipitation weight `W_oro(z)` anchored to Bursa Ova (`100 m -> 1.00`).
 */
export function computeOrographicWeight(elevationM: number): number {
  const z = Number.isFinite(elevationM) ? Math.max(0, elevationM) : 100;
  if (z <= OROGRAPHIC_PROFILE_KNOTS[0][0]) {
    return OROGRAPHIC_PROFILE_KNOTS[0][1];
  }
  for (let i = 0; i < OROGRAPHIC_PROFILE_KNOTS.length - 1; i++) {
    const [z0, w0] = OROGRAPHIC_PROFILE_KNOTS[i];
    const [z1, w1] = OROGRAPHIC_PROFILE_KNOTS[i + 1];
    if (z <= z1) {
      const frac = (z - z0) / Math.max(1e-6, z1 - z0);
      return w0 + (w1 - w0) * frac;
    }
  }
  const [zLast, wLast] =
    OROGRAPHIC_PROFILE_KNOTS[OROGRAPHIC_PROFILE_KNOTS.length - 1];
  return Math.min(1.8, wLast + ((z - zLast) / 1500) * 0.12);
}

export interface ElevationBandSpec {
  id: string;
  labelTr: string;
  elevationM: number;
  orographicBoost: number;
  isReferenceBand: boolean;
}

export interface BuildElevationBandOptions {
  districtName?: string | null;
  locationId?: string | null;
  customBands?: readonly ElevationBandSpec[] | null;
}

const BURSA_HONEST_DISTRICT_REF_LABELS: Readonly<Record<string, string>> = Object.freeze({
  osmangazi: "Osmangazi (Etek · Ova)",
  yildirim: "Yıldırım (Uludağ Etek)",
  nilufer: "Nilüfer (Batı Ova)",
  gursu: "Gürsu (Doğu Ova)",
  kestel: "Kestel (Doğu Etek)",
  cekirge: "Çekirge – İnkaya Yamaç",
  mudanya: "Mudanya / Kıyı",
  gemlik: "Gemlik Körfezi / Kıyı",
  karacabey: "Karacabey Boğazı / Kıyı",
  mustafakemalpasa: "Mustafakemalpaşa (Uluabat Ovası)",
  iznik: "İznik Gölü Grabeni",
  orhangazi: "Orhangazi (İznik Grabeni)",
  yenisehir: "Yenişehir Havzası",
  inegol: "İnegöl Havza Tabanı",
  orhaneli: "Orhaneli (Güney Dağ Etek)",
  keles: "Keles Yaylası",
  buyukorhan: "Büyükorhan Platosu",
  harmancik: "Harmancık Havzası",
  uludag: "Uludağ Oteller / Zirve"
});

function sanitizeCustomBands(
  customBands: readonly ElevationBandSpec[],
  refElev: number,
  relBoost: (zBand: number, isRef: boolean) => number
): ElevationBandSpec[] {
  const sorted = [...customBands].slice(0, 4).map((b) => ({
    ...b,
    elevationM: Math.max(0, Math.round(b.elevationM))
  }));
  let refIdx = sorted.findIndex((b) => b.isReferenceBand);
  if (refIdx < 0) {
    let bestDist = Infinity;
    refIdx = 1;
    for (let i = 0; i < sorted.length; i++) {
      const d = Math.abs(sorted[i].elevationM - refElev);
      if (d < bestDist) {
        bestDist = d;
        refIdx = i;
      }
    }
  }
  sorted[refIdx].elevationM = refElev;

  for (let i = refIdx - 1; i >= 0; i--) {
    const maxAllowed = Math.max(i, sorted[i + 1].elevationM - 1);
    sorted[i].elevationM = clamp(sorted[i].elevationM, i, maxAllowed);
  }
  for (let i = refIdx + 1; i < sorted.length; i++) {
    sorted[i].elevationM = Math.max(sorted[i - 1].elevationM + 1, sorted[i].elevationM);
  }

  return sorted.map((b, idx) => {
    const isRef = idx === refIdx;
    return {
      id: b.id,
      labelTr: b.labelTr,
      elevationM: b.elevationM,
      orographicBoost: isRef
        ? 1.0
        : Number.isFinite(b.orographicBoost) && b.orographicBoost > 0
          ? Number(b.orographicBoost.toFixed(4))
          : relBoost(b.elevationM, false),
      isReferenceBand: isRef
    };
  });
}

export function buildElevationBandSpecs(
  lat: number,
  lon: number,
  cityElevationM: number,
  provinceCode?: ProvinceCode | null,
  locationName?: string,
  options?: BuildElevationBandOptions
): ElevationBandSpec[] {
  const refElev = Number.isFinite(cityElevationM)
    ? Math.max(0, Math.round(cityElevationM))
    : 100;
  const wRef = computeOrographicWeight(refElev);
  const relBoost = (zBand: number, isRef: boolean): number =>
    isRef
      ? 1.0
      : Number(clamp(computeOrographicWeight(zBand) / wRef, 0.55, 1.75).toFixed(4));

  if (options?.customBands && options.customBands.length === 4) {
    return sanitizeCustomBands(options.customBands, refElev, relBoost);
  }

  const resolvedProvince = resolveEffectiveSnowProvince(lat, lon, provinceCode);
  if (resolvedProvince === "TR-16") {
    const hasExplicitDistrictHint = Boolean(
      (options?.districtName && options.districtName.trim().length > 0) ||
        (options?.locationId &&
          options.locationId.trim().length > 0 &&
          options.locationId.trim().toLowerCase() !== "bursa-tr") ||
        (locationName &&
          locationName.trim().length > 0 &&
          locationName.trim().toLocaleLowerCase("tr-TR") !== "bursa")
    );
    const isNearWmo17116Pin =
      haversineDistanceKm(lat, lon, 40.2308, 29.0133) <= 3.5;

    // 1. Canonical (40.2308, 29.0133, 100 m) & bare WMO-17116 pin queries: 100% bit-identical legacy contract
    if (isNearWmo17116Pin && !hasExplicitDistrictHint) {
      const refSlot: "coast" | "center" | "foothill" | "summit" =
        refElev < 55
          ? "coast"
          : refElev <= 360
            ? "center"
            : refElev <= 1150
              ? "foothill"
              : "summit";

      const coastElev = refSlot === "coast" ? refElev : 15;
      const centerElev = refSlot === "center" ? refElev : 100;
      const foothillElev = refSlot === "foothill" ? refElev : 550;
      const summitElev = refSlot === "summit" ? refElev : 1850;

      return [
        {
          id: "coast",
          labelTr:
            refSlot === "coast" && Math.abs(refElev - 15) > 20
              ? "Seçili Kıyı Noktası"
              : "Mudanya / Kıyı",
          elevationM: coastElev,
          orographicBoost: relBoost(coastElev, refSlot === "coast"),
          isReferenceBand: refSlot === "coast"
        },
        {
          id: "center",
          labelTr:
            refSlot === "center"
              ? Math.abs(refElev - 100) <= 25
                ? "Bursa Merkez (17116 · Ova)"
                : "Seçili Bursa Noktası"
              : "Bursa Merkez (17116 · Ova)",
          elevationM: centerElev,
          orographicBoost: relBoost(centerElev, refSlot === "center"),
          isReferenceBand: refSlot === "center"
        },
        {
          id: "foothill",
          labelTr:
            refSlot === "foothill" && Math.abs(refElev - 550) > 120
              ? "Seçili Yamaç Noktası"
              : "Çekirge – İnkaya Yamaç",
          elevationM: foothillElev,
          orographicBoost: relBoost(foothillElev, refSlot === "foothill"),
          isReferenceBand: refSlot === "foothill"
        },
        {
          id: "summit",
          labelTr:
            refSlot === "summit" && Math.abs(refElev - 1850) > 150
              ? "Seçili Zirve Noktası"
              : "Uludağ Oteller / Zirve",
          elevationM: summitElev,
          orographicBoost: relBoost(summitElev, refSlot === "summit"),
          isReferenceBand: refSlot === "summit"
        }
      ];
    }

    // 2. Other 18 Bursa districts + Çekirge + Uludağ: sub-basin-accurate 4-band profile via `resolveBursaDistrictProfile`
    const districtProfile = resolveBursaDistrictProfile({
      id: options?.locationId ?? undefined,
      name: locationName ?? undefined,
      district: options?.districtName ?? undefined,
      lat,
      lon,
      elevation: refElev
    });

    if (districtProfile.isCanonicalWmoCenter && refElev === 100) {
      return [
        {
          id: "coast",
          labelTr: "Mudanya / Kıyı",
          elevationM: 15,
          orographicBoost: relBoost(15, false),
          isReferenceBand: false
        },
        {
          id: "center",
          labelTr: "Bursa Merkez (17116 · Ova)",
          elevationM: 100,
          orographicBoost: 1.0,
          isReferenceBand: true
        },
        {
          id: "foothill",
          labelTr: "Çekirge – İnkaya Yamaç",
          elevationM: 550,
          orographicBoost: relBoost(550, false),
          isReferenceBand: false
        },
        {
          id: "summit",
          labelTr: "Uludağ Oteller / Zirve",
          elevationM: 1850,
          orographicBoost: relBoost(1850, false),
          isReferenceBand: false
        }
      ];
    }

    const explicitDisplayName =
      options?.districtName?.trim() ||
      (locationName &&
      locationName.trim().length > 0 &&
      locationName.trim().toLocaleLowerCase("tr-TR") !== "bursa"
        ? locationName.trim()
        : "");

    return districtProfile.hypsoBands.map((b) => {
      let labelTr = b.labelTr;
      if (b.isReferenceBand) {
        const mappedHonestLabel =
          BURSA_HONEST_DISTRICT_REF_LABELS[districtProfile.districtKey];
        if (mappedHonestLabel) {
          labelTr =
            Math.abs(b.elevationM - districtProfile.referenceElevationM) > 45 &&
            explicitDisplayName.length > 0
              ? `${explicitDisplayName} (${b.elevationM} m)`
              : mappedHonestLabel;
        } else if (explicitDisplayName.length > 0) {
          labelTr = `${explicitDisplayName} (${b.elevationM} m)`;
        }
      }
      return {
        id: b.id,
        labelTr,
        elevationM: b.elevationM,
        orographicBoost: b.isReferenceBand ? 1.0 : b.orographicBoost,
        isReferenceBand: b.isReferenceBand
      };
    });
  }

  if (isTrProvinceCode(resolvedProvince)) {
    return resolveProvinceElevationBandSpecs({
      provinceCode: resolvedProvince,
      referenceElevationM: refElev,
      locationName,
      districtName: options?.districtName ?? undefined
    });
  }

  if (refElev < 45) {
    const e0 = refElev;
    const e1 = Math.max(refElev + 85, 120);
    const e2 = Math.max(refElev + 380, 450);
    const e3 = Math.max(refElev + 1200, 1300);
    return [
      {
        id: "low",
        labelTr: refElev <= 15 ? "Kıyı / Şehir Merkezi" : "Alt Havza / Merkez",
        elevationM: e0,
        orographicBoost: 1.0,
        isReferenceBand: true
      },
      {
        id: "center",
        labelTr: "İç Kesim / Plato",
        elevationM: e1,
        orographicBoost: relBoost(e1, false),
        isReferenceBand: false
      },
      {
        id: "foothill",
        labelTr: "Yüksek Semt / Yamaç",
        elevationM: e2,
        orographicBoost: relBoost(e2, false),
        isReferenceBand: false
      },
      {
        id: "summit",
        labelTr: "Dağ / Zirve Kuşağı",
        elevationM: e3,
        orographicBoost: relBoost(e3, false),
        isReferenceBand: false
      }
    ];
  }

  const lowElev =
    refElev >= 160 ? Math.max(0, Math.round((refElev - 150) / 10) * 10) : 0;
  const foothillElev = refElev + 350;
  const summitElev = refElev + 1200;
  return [
    {
      id: "low",
      labelTr: lowElev === 0 ? "Kıyı / Deniz Seviyesi" : "Alt Havza",
      elevationM: lowElev,
      orographicBoost: relBoost(lowElev, false),
      isReferenceBand: false
    },
    {
      id: "center",
      labelTr: "Şehir Merkezi",
      elevationM: refElev,
      orographicBoost: 1.0,
      isReferenceBand: true
    },
    {
      id: "foothill",
      labelTr: "Yüksek Semt / Yamaç",
      elevationM: foothillElev,
      orographicBoost: relBoost(foothillElev, false),
      isReferenceBand: false
    },
    {
      id: "summit",
      labelTr: "Dağ / Zirve Kuşağı",
      elevationM: summitElev,
      orographicBoost: relBoost(summitElev, false),
      isReferenceBand: false
    }
  ];
}

/**
 * Computes falling snow liquid-water equivalent (`SWE_mm`), snow probability (`%`), active `refinedPhase`,
 * and thermodynamic `potentialPhase`. Enforces `PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM` (`0.05 mm`)
 * so `0.00 mm` dry hours NEVER produce phantom snow regardless of `rawModelSnowfallCm`, and zeroes out
 * `airSnowProbPct` during dry clear frost hours (`precipMmHr < 0.05` AND `(precipProbPct ?? 0) < 15`).
 */
export function diagnoseFallingSnowAtPoint(params: {
  tempC: number;
  rhPct: number;
  wetBulbC: number;
  precipMmHr: number;
  precipProbPct?: number | null;
  rawModelSnowfallCm: number;
  bourgouin: BourgouinSnowLineResult;
  basePhase: PrecipPhase;
  ensembleTempMembersC?: number[] | null;
  tempP10C?: number;
  tempP90C?: number;
  slr?: number;
}): {
  refinedPhase: PrecipPhase;
  potentialPhase: PrecipPhase;
  airSnowSweMm: number;
  airSnowCm: number;
  liquidRainMm: number;
  airSnowProbPct: number;
} {
  const {
    tempC,
    wetBulbC,
    precipMmHr,
    precipProbPct,
    rawModelSnowfallCm,
    bourgouin,
    basePhase,
    ensembleTempMembersC,
    tempP10C,
    tempP90C,
    slr
  } = params;

  const safePopPct =
    precipProbPct !== undefined && precipProbPct !== null && Number.isFinite(precipProbPct)
      ? clamp(precipProbPct, 0, 100)
      : 0;

  let thermalSnowProb = 0;
  if (ensembleTempMembersC && ensembleTempMembersC.length >= 6) {
    const dewSpread = Math.max(0, tempC - wetBulbC);
    const coldMembers = ensembleTempMembersC.filter(
      (tM) => tM - dewSpread * 0.75 <= 1.25
    ).length;
    thermalSnowProb = coldMembers / ensembleTempMembersC.length;
  } else {
    const sigmaT =
      tempP10C !== undefined && tempP90C !== undefined
        ? Math.max(0.65, (tempP90C - tempP10C) / 2.56)
        : 1.1;
    const z = (0.85 - wetBulbC) / sigmaT;
    thermalSnowProb = 1 / (1 + Math.exp(-1.7 * z));
  }

  if (bourgouin.columnPhase === "freezing_rain") {
    thermalSnowProb *= 0.15;
  } else if (bourgouin.meltingEnergyJkg > 15) {
    thermalSnowProb *= 0.08;
  }

  const airSnowProbPct = Math.round(
    clamp((safePopPct / 100) * thermalSnowProb * 100, 0, 99)
  );

  // Diagnose thermodynamic potential phase of the column independent of wetness
  let potentialPhase: PrecipPhase;
  let snowFraction = 0;

  if (basePhase === "hail") {
    potentialPhase = "hail";
    snowFraction = 0;
  } else if (
    basePhase === "freezing_rain" ||
    bourgouin.columnPhase === "freezing_rain"
  ) {
    potentialPhase = "freezing_rain";
    snowFraction = 0;
  } else if (wetBulbC <= 0.15 && bourgouin.meltingEnergyJkg <= 6.8) {
    snowFraction = clamp(bourgouin.iceSurvivalFraction, 0.85, 1.0);
    potentialPhase = "snow";
  } else if (wetBulbC <= 0.85 && bourgouin.meltingEnergyJkg <= 10.5) {
    const twFrac = clamp(1 - (wetBulbC - 0.05) * 0.62, 0.42, 0.92);
    snowFraction = Math.min(twFrac, Math.max(0.35, bourgouin.iceSurvivalFraction));
    potentialPhase = snowFraction >= 0.65 ? "snow" : "sleet";
  } else if (wetBulbC <= 1.65 && bourgouin.meltingEnergyJkg <= 14.2) {
    snowFraction = clamp(0.42 - (wetBulbC - 0.85) * 0.38, 0.08, 0.42);
    potentialPhase = "sleet";
  } else {
    snowFraction = 0;
    potentialPhase = "rain";
  }

  // PHANTOM SNOW & DRY FROST SHIELD:
  // 1) `precipMmHr < 0.05` strictly forces `refinedPhase = "none"` and `airSnowCm = 0`.
  // 2) If `(precipProbPct ?? 0) < 15` as well (true dry clear/frost hour), `airSnowProbPct` MUST be `0`!
  if (
    !Number.isFinite(precipMmHr) ||
    precipMmHr < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
  ) {
    const dryAirSnowProbPct =
      safePopPct < 15
        ? 0
        : potentialPhase === "hail"
          ? Math.min(12, airSnowProbPct)
          : airSnowProbPct;

    return {
      refinedPhase: "none",
      potentialPhase,
      airSnowSweMm: 0,
      airSnowCm: 0,
      liquidRainMm: 0,
      airSnowProbPct: dryAirSnowProbPct
    };
  }

  if (potentialPhase === "hail") {
    return {
      refinedPhase: "hail",
      potentialPhase: "hail",
      airSnowSweMm: 0,
      airSnowCm: 0,
      liquidRainMm: precipMmHr,
      airSnowProbPct: Math.min(12, airSnowProbPct)
    };
  }

  if (potentialPhase === "freezing_rain") {
    return {
      refinedPhase: "freezing_rain",
      potentialPhase: "freezing_rain",
      airSnowSweMm: 0,
      airSnowCm: 0,
      liquidRainMm: precipMmHr,
      airSnowProbPct
    };
  }

  const refinedPhase: PrecipPhase = potentialPhase;

  let airSnowSweMm = precipMmHr * snowFraction;
  if (snowFraction > 0.25 && rawModelSnowfallCm > 0.05 && wetBulbC <= 1.1) {
    const impliedModelSwe = rawModelSnowfallCm * 0.95;
    airSnowSweMm = Math.max(
      airSnowSweMm,
      Math.min(precipMmHr * 1.05, impliedModelSwe * snowFraction)
    );
  }

  const effSlr = slr && slr > 0 ? slr : 10;
  const airSnowCm =
    airSnowSweMm > 0 ? Number((airSnowSweMm * (effSlr / 10)).toFixed(2)) : 0;
  const liquidRainMm = Math.max(0, precipMmHr - airSnowSweMm);

  return {
    refinedPhase,
    potentialPhase,
    airSnowSweMm,
    airSnowCm,
    liquidRainMm,
    airSnowProbPct: Math.max(
      airSnowProbPct,
      airSnowSweMm >= 0.08
        ? Math.min(96, Math.round(safePopPct * Math.max(0.55, snowFraction)))
        : 0
    )
  };
}

function resolveAntecedentPrecipSplit(params: {
  precipMmHr: number;
  wetBulbC: number;
  snowfallCm?: number;
}): { fallingSnowSweMm: number; liquidRainMm: number; slr: number } {
  const safePrecip = Number.isFinite(params.precipMmHr)
    ? Math.max(0, params.precipMmHr)
    : 0;
  const safeRawSnowCm =
    params.snowfallCm !== undefined && Number.isFinite(params.snowfallCm)
      ? Math.max(0, params.snowfallCm)
      : 0;

  if (safePrecip < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM) {
    return { fallingSnowSweMm: 0, liquidRainMm: 0, slr: 10 };
  }

  const wb = params.wetBulbC;
  const snowFrac =
    wb <= 0.2
      ? 1.0
      : wb <= 1.0
        ? clamp(1 - (wb - 0.2) * 0.75, 0.35, 1.0)
        : wb <= 1.65
          ? clamp(0.4 - (wb - 1.0) * 0.5, 0.08, 0.4)
          : 0;

  let snowSwe = safePrecip * snowFrac;
  if (safeRawSnowCm > 0.05 && wb <= 1.4 && snowFrac > 0) {
    const modelSwe = Math.min(safePrecip, safeRawSnowCm * 0.95);
    snowSwe = Math.max(snowSwe, modelSwe * Math.max(0.4, snowFrac));
  }
  snowSwe = clamp(snowSwe, 0, safePrecip);
  const liquidRainMm = Math.max(0, safePrecip - snowSwe);

  let slr = wb <= -3 ? 14 : wb <= -0.5 ? 11.5 : wb <= 0.5 ? 9.5 : 7.5;
  if (safeRawSnowCm > 0.1 && snowSwe > 0.05) {
    slr = clamp((safeRawSnowCm / snowSwe) * 10, 6.5, 18);
  }

  return { fallingSnowSweMm: snowSwe, liquidRainMm, slr };
}

function roundDisplaySnowCm(rawCm: number): number {
  if (!Number.isFinite(rawCm) || rawCm < 0.04) return 0;
  return Number(rawCm.toFixed(1));
}

/**
 * Runs the complete coupled multi-day hourly snow simulation across all forecast hours (`0..359h`).
 */
export function simulateCoupledSnowTimeline(
  params: SimulateSnowTimelineInput
): SimulatedSnowHourOutput[] {
  const { hours, antecedentHours = [], initialSnowpackCm } = params;
  if (hours.length === 0) return [];

  const first = hours[0];
  const resolvedTimelineProvince = resolveEffectiveSnowProvince(
    first.lat,
    first.lon,
    params.provinceCode ?? first.provinceCode
  );
  const bandSpecs = buildElevationBandSpecs(
    first.lat,
    first.lon,
    first.elevationM,
    resolvedTimelineProvince,
    params.locationName,
    {
      districtName: params.districtName,
      locationId: params.locationId,
      customBands: params.customBands
    }
  );

  let initSoilT = clamp(first.temp2mC * 0.85 + 1.0, -6, 28);
  let initRoadT = clamp(first.temp2mC * 0.9 + 1.6, -5, 32);

  if (antecedentHours.length >= 4) {
    const meanPastT =
      antecedentHours.reduce((acc, h) => acc + h.temp2mC, 0) /
      antecedentHours.length;
    initSoilT = clamp(meanPastT * 0.78 + first.temp2mC * 0.22 + 0.5, -8, 30);
    initRoadT = clamp(meanPastT * 0.72 + first.temp2mC * 0.28 + 1.1, -7, 34);
  }
  if (typeof first.soilTemp0cmC === "number" && Number.isFinite(first.soilTemp0cmC)) {
    initSoilT = clamp(first.soilTemp0cmC * 0.65 + initSoilT * 0.35, -14, 34);
  }

  const recentWetAntecedent = antecedentHours
    .slice(-6)
    .some((h) => (h.precipMmHr ?? 0) >= 0.15);

  const mainState: SurfaceThermalState = {
    soilTempC: initSoilT,
    roadTempC: initRoadT,
    soilSweMm: 0,
    soilDepthCm: 0,
    roadSweMm: 0,
    roadDepthCm: 0,
    roadWetFilmMm: recentWetAntecedent ? 0.45 : 0
  };

  const rawFirstLapseCPerKm =
    typeof first.lapseRateCPerKm === "number" && Number.isFinite(first.lapseRateCPerKm)
      ? first.lapseRateCPerKm
      : 6.2;
  const lapseInitPerM = clamp(
    (rawFirstLapseCPerKm > 2.0 ? rawFirstLapseCPerKm : 6.2) / 1000,
    0.0045,
    0.0082
  );
  const initPoolLapsePerM =
    rawFirstLapseCPerKm <= 1.5
      ? clamp(rawFirstLapseCPerKm / 1000, -0.005, 0.0015)
      : lapseInitPerM;
  const bandStates: SurfaceThermalState[] = bandSpecs.map((b) => {
    const dz = b.elevationM - first.elevationM;
    const dzPool = clamp(dz, -380, 380);
    const dzFree = dz - dzPool;
    const dTemp = -(dzPool * initPoolLapsePerM + dzFree * lapseInitPerM);
    return {
      soilTempC: clamp(initSoilT + dTemp * 0.9, -14, 30),
      roadTempC: clamp(initRoadT + dTemp * 0.9, -13, 34),
      soilSweMm: 0,
      soilDepthCm: 0,
      roadSweMm: 0,
      roadDepthCm: 0,
      roadWetFilmMm: mainState.roadWetFilmMm
    };
  });

  // Warm up `mainState` AND all 3 non-reference `bandStates` over the last 24 antecedent hours,
  // preserving overnight snowfall SWE so morning snowpack is never falsely reset to `0.0 cm`!
  const warmupSlice = antecedentHours.slice(-24);
  for (const ah of warmupSlice) {
    const ahPrecip = Math.max(0, ah.precipMmHr ?? 0);
    const baseRh = ahPrecip >= 0.1 ? 88 : 72;
    const wb =
      ah.wetBulbC !== undefined && Number.isFinite(ah.wetBulbC)
        ? ah.wetBulbC
        : wetBulbStullC(ah.temp2mC, baseRh);
    const mainSplit = resolveAntecedentPrecipSplit({
      precipMmHr: ahPrecip,
      wetBulbC: wb,
      snowfallCm: ah.snowfallCm
    });

    stepSurfaceSnowEnergyBalance(mainState, {
      temp2mC: ah.temp2mC,
      wetBulbC: wb,
      windSpeedKmh: 10,
      cloudCoverPct: ah.cloudCoverPct,
      shortwaveWm2: ah.shortwaveWm2,
      liquidRainMm: mainSplit.liquidRainMm,
      fallingSnowSweMm: mainSplit.fallingSnowSweMm,
      slr: mainSplit.slr,
      isFreezingRain: false
    });

    for (let bIdx = 0; bIdx < bandSpecs.length; bIdx++) {
      const spec = bandSpecs[bIdx];
      if (spec.isReferenceBand) continue;
      const dz = spec.elevationM - first.elevationM;
      const bTemp = ah.temp2mC - dz * lapseInitPerM;
      const bRh = clamp(
        Math.round(
          baseRh + (dz > 0 ? Math.min(18, dz * 0.012) : dz * 0.008)
        ),
        20,
        100
      );
      const bWb = wetBulbStullC(bTemp, bRh);
      const bPrecip =
        ahPrecip < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
          ? 0
          : ahPrecip * spec.orographicBoost;
      const bSplit = resolveAntecedentPrecipSplit({
        precipMmHr: bPrecip,
        wetBulbC: bWb
      });

      stepSurfaceSnowEnergyBalance(bandStates[bIdx], {
        temp2mC: bTemp,
        wetBulbC: bWb,
        windSpeedKmh: 10 * (dz > 500 ? 1.22 : 1),
        cloudCoverPct: ah.cloudCoverPct,
        shortwaveWm2: ah.shortwaveWm2,
        liquidRainMm: bSplit.liquidRainMm,
        fallingSnowSweMm: bSplit.fallingSnowSweMm,
        slr: bSplit.slr,
        isFreezingRain: false
      });
    }
  }

  // Assimilate live observed initial snowpack (`initialSnowpackCm`) if provided
  const initPackCm =
    initialSnowpackCm !== undefined && Number.isFinite(initialSnowpackCm)
      ? Math.max(0, initialSnowpackCm)
      : 0;
  if (initPackCm > 0) {
    if (mainState.soilDepthCm < initPackCm) {
      mainState.soilDepthCm = initPackCm;
      mainState.soilSweMm = Math.max(mainState.soilSweMm, initPackCm * 1.25);
      mainState.soilTempC = Math.min(mainState.soilTempC, 0.15);
    }
    for (let bIdx = 0; bIdx < bandSpecs.length; bIdx++) {
      const spec = bandSpecs[bIdx];
      if (spec.isReferenceBand) continue;
      const dz = spec.elevationM - first.elevationM;
      if (dz >= 0 && bandStates[bIdx].soilDepthCm < initPackCm) {
        bandStates[bIdx].soilDepthCm = initPackCm;
        bandStates[bIdx].soilSweMm = Math.max(
          bandStates[bIdx].soilSweMm,
          initPackCm * 1.25
        );
        bandStates[bIdx].soilTempC = Math.min(bandStates[bIdx].soilTempC, 0.15);
      }
    }
  }

  let cumulativeAirSnowRawCm = 0;
  let cumulativeGroundSnowRawCm = 0;
  const outputs: SimulatedSnowHourOutput[] = [];

  for (let idx = 0; idx < hours.length; idx++) {
    const h = hours[idx];
    const rawHourLapseCPerKm =
      typeof h.lapseRateCPerKm === "number" && Number.isFinite(h.lapseRateCPerKm)
        ? h.lapseRateCPerKm
        : 6.2;
    const freeAtmLapsePerM = clamp(
      (rawHourLapseCPerKm > 2.0 ? rawHourLapseCPerKm : 6.0) / 1000,
      0.0042,
      0.0085
    );
    const shallowPoolLapsePerM =
      rawHourLapseCPerKm <= 1.5
        ? clamp(rawHourLapseCPerKm / 1000, -0.005, 0.0015)
        : freeAtmLapsePerM;

    const bourgouin = solveBourgouinSnowLine({
      elevationM: h.elevationM,
      surfaceTempC: h.temp2mC,
      surfaceRhPct: h.rh2mPct,
      precipMmHr: h.precipMmHr,
      freezingLevelM: h.freezingLevelM,
      temp850hPa: h.temp850hPa,
      temp700hPa: h.temp700hPa,
      levels: h.soundingLevels,
      lapseRateCPerKm: h.lapseRateCPerKm
    });

    const hourProvince = h.provinceCode
      ? resolveEffectiveSnowProvince(h.lat, h.lon, h.provinceCode)
      : resolvedTimelineProvince;
    const parsedMonth = Number(h.dateYmd.slice(5, 7));
    const hourMonth =
      Number.isFinite(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12
        ? parsedMonth
        : 1;

    const dekEval = evaluateSeaEffectSnow({
      lat: h.lat,
      lon: h.lon,
      provinceCode: hourProvince,
      waterBodies: h.waterBodies ?? params.waterBodies,
      liveWaterTempC: h.liveWaterTempC ?? params.liveWaterTempC,
      marmaraSstC: h.marmaraSstC ?? params.marmaraSstC,
      seaSurfaceTempC: h.seaSurfaceTempC,
      temp850hPa: h.temp850hPa,
      temp700hPa: h.temp700hPa,
      soundingLevels: h.soundingLevels,
      elevationM: h.elevationM,
      lapseRateCPerKm: h.lapseRateCPerKm,
      month: hourMonth,
      surfaceTempC: h.temp2mC,
      windSpeedKmh: h.windSpeedKmh,
      windDirDeg: h.windDirDeg,
      precipMmHr: h.precipMmHr,
      subBasinId: h.subBasinId ?? params.subBasinId,
      coastalDistanceKm: h.coastalDistanceKm ?? params.coastalDistanceKm,
      maxDekReachKm: h.maxDekReachKm ?? params.maxDekReachKm,
      locationName: params.locationName,
      districtName: params.districtName,
      locationId: params.locationId
    });

    const snowDiag = diagnoseFallingSnowAtPoint({
      tempC: h.temp2mC,
      rhPct: h.rh2mPct,
      wetBulbC: h.wetBulbC,
      precipMmHr: h.precipMmHr,
      precipProbPct: h.precipProbPct,
      rawModelSnowfallCm: h.rawModelSnowfallCm,
      bourgouin,
      basePhase: h.precipPhase,
      ensembleTempMembersC: h.ensembleTempMembersC,
      tempP10C: h.tempP10C,
      tempP90C: h.tempP90C
    });

    const slrEval = computeDynamicSnowLiquidRatio({
      precipMmHr: h.precipMmHr,
      surfaceTempC: h.temp2mC,
      surfaceWetBulbC: h.wetBulbC,
      surfaceWindKmh: h.windSpeedKmh,
      temp850hPa: h.temp850hPa,
      temp700hPa: h.temp700hPa,
      elevationM: h.elevationM,
      capeJkg: h.capeJkg,
      isDekActive:
        dekEval.status === "moderate_dek" || dekEval.status === "heavy_dek",
      precipPhase: snowDiag.refinedPhase,
      levels: h.soundingLevels
    });

    const effSlr = slrEval.slr > 0 ? slrEval.slr : 10;
    const rawAirSnowCm =
      snowDiag.airSnowSweMm > 0 ? snowDiag.airSnowSweMm * (effSlr / 10) : 0;

    // Faz K3: True joint `memberKey`-aligned `(T_k, P_k)` 212-member evaluation eliminates
    // marginal-product error (`P(precip) × P(cold)` & `tempP10C × precipP90MmHr`)!
    const jointEns =
      h.ensemblePairedMembers && h.ensemblePairedMembers.length >= 4
        ? evaluateJointHourlyEnsembleSnow({
            pairedMembers: h.ensemblePairedMembers,
            rh2mPct: h.rh2mPct,
            windSpeedKmh: h.windSpeedKmh,
            soilTempC: mainState.soilTempC,
            baseSlr: effSlr,
            temp700C: h.temp700hPa,
            columnPhase: bourgouin.columnPhase,
            meltingEnergyJkg: bourgouin.meltingEnergyJkg
          })
        : null;

    let rawAirSnowP90Cm: number;
    if (jointEns) {
      rawAirSnowP90Cm = Math.max(rawAirSnowCm, jointEns.airSnowP90Cm);
    } else {
      // Fallback when paired `(T_k, P_k)` members are unavailable
      const p90WetBulb =
        h.tempP10C !== undefined
          ? wetBulbStullC(h.tempP10C, Math.min(98, h.rh2mPct + 8))
          : h.wetBulbC - 1.2;
      const p90SnowFrac =
        p90WetBulb <= 0.3
          ? 1.0
          : p90WetBulb <= 1.5
            ? clamp(1 - (p90WetBulb - 0.3) * 0.7, 0.15, 0.95)
            : 0;
      const p90Slr = Math.min(20, Math.max(effSlr, p90WetBulb <= -2 ? 14 : 10.5));
      const p90CandidateCm =
        h.precipP90MmHr >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
          ? h.precipP90MmHr * p90SnowFrac * (p90Slr / 10)
          : 0;
      rawAirSnowP90Cm = Math.max(rawAirSnowCm, p90CandidateCm);
    }

    const outAirSnowProbPct = jointEns
      ? rawAirSnowCm >= 0.05
        ? Math.max(snowDiag.airSnowProbPct, jointEns.jointAirSnowProbPct)
        : jointEns.jointAirSnowProbPct
      : snowDiag.airSnowProbPct;

    const stepRes = stepSurfaceSnowEnergyBalance(mainState, {
      temp2mC: h.temp2mC,
      rh2mPct: h.rh2mPct,
      wetBulbC: h.wetBulbC,
      windSpeedKmh: h.windSpeedKmh,
      cloudCoverPct: h.cloudCoverPct,
      cloudCoverLowPct: h.cloudCoverLowPct,
      shortwaveWm2: h.shortwaveWm2,
      liquidRainMm: snowDiag.liquidRainMm,
      fallingSnowSweMm: snowDiag.airSnowSweMm,
      slr: effSlr,
      isFreezingRain: snowDiag.refinedPhase === "freezing_rain"
    });

    const rawGroundSnowCm = stepRes.groundSnowNewCm;
    const rawRoadSnowCm = stepRes.roadSnowNewCm;

    let rawGroundSnowP90Cm: number;
    if (jointEns) {
      rawGroundSnowP90Cm = Math.max(rawGroundSnowCm, jointEns.groundSnowP90Cm);
    } else {
      const p90WetBulbFallback =
        h.tempP10C !== undefined
          ? wetBulbStullC(h.tempP10C, Math.min(98, h.rh2mPct + 8))
          : h.wetBulbC - 1.2;
      const stickRatioP90 =
        rawAirSnowCm > 0.05
          ? clamp(
              rawGroundSnowCm / rawAirSnowCm,
              p90WetBulbFallback <= 0.1 ? 0.65 : 0.25,
              1
            )
          : p90WetBulbFallback <= 0.0 && mainState.soilTempC <= 1.2
            ? 0.78
            : p90WetBulbFallback <= 0.8
              ? 0.42
              : 0;
      rawGroundSnowP90Cm = Math.max(
        rawGroundSnowCm,
        rawAirSnowP90Cm * stickRatioP90
      );
    }

    const outAirSnowCm = roundDisplaySnowCm(rawAirSnowCm);
    const outAirSnowP90Cm = roundDisplaySnowCm(rawAirSnowP90Cm);
    const outGroundSnowCm = roundDisplaySnowCm(rawGroundSnowCm);
    const outGroundSnowP90Cm = roundDisplaySnowCm(rawGroundSnowP90Cm);
    const outRoadSnowCm = roundDisplaySnowCm(rawRoadSnowCm);
    const outSnowpackDepthCm = Number(mainState.soilDepthCm.toFixed(1));
    const outRoadSnowDepthCm = Number(mainState.roadDepthCm.toFixed(1));

    const cleanStationLevels = filterAboveSurfaceSoundingLevels(
      h.soundingLevels,
      h.elevationM
    );

    // Step all 4 elevation bands: `isReferenceBand` copies `mainState` outputs with 0.0 cm / 0% drift!
    const hourElevationBands: ElevationSnowBand[] = bandSpecs.map(
      (spec, bIdx) => {
        if (spec.isReferenceBand) {
          return {
            id: spec.id,
            labelTr: spec.labelTr,
            elevationM: spec.elevationM,
            tempMeanC: Number(h.temp2mC.toFixed(1)),
            wetBulbMeanC: Number(h.wetBulbC.toFixed(1)),
            precipPhase: snowDiag.refinedPhase,
            snowProbPct: outAirSnowProbPct,
            airSnowCm: outAirSnowCm,
            groundSnowCm: outGroundSnowCm,
            roadSnowCm: outRoadSnowCm,
            maxSnowpackCm: outSnowpackDepthCm,
            slr: slrEval.slr,
            snowQualityTr: slrEval.snowQualityTr
          };
        }

        const dz = spec.elevationM - h.elevationM;
        const dzPool = clamp(dz, -380, 380);
        const dzFree = dz - dzPool;
        const tempShiftC = -(dzPool * shallowPoolLapsePerM + dzFree * freeAtmLapsePerM);
        const bTemp = Number((h.temp2mC + tempShiftC).toFixed(1));
        const bRh = clamp(
          Math.round(
            h.rh2mPct + (dz > 0 ? Math.min(18, dz * 0.012) : dz * 0.008)
          ),
          20,
          100
        );
        const bTw = Number(wetBulbStullC(bTemp, bRh).toFixed(1));
        const bPrecip =
          h.precipMmHr < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
            ? 0
            : Number((h.precipMmHr * spec.orographicBoost).toFixed(3));

        const bandLevels: SoundingLevel[] | undefined =
          h.elevationM > spec.elevationM + 100 && cleanStationLevels.length > 0
            ? [
                {
                  pressure: Math.round(estimateStandardStationPressureHpa(h.elevationM)),
                  altitudeM: h.elevationM,
                  temperature: h.temp2mC,
                  dewPoint: h.temp2mC - Math.max(0, (100 - h.rh2mPct) * 0.2),
                  humidity: h.rh2mPct,
                  windSpeedKt: h.windSpeedKmh / 1.852,
                  windDirection: h.windDirDeg
                },
                ...cleanStationLevels
              ]
            : cleanStationLevels.length > 0
              ? cleanStationLevels
              : undefined;

        const bandFreezingLevelM =
          bTemp > 0.15 && (h.freezingLevelM === null || h.freezingLevelM <= spec.elevationM)
            ? Math.round(spec.elevationM + bTemp / freeAtmLapsePerM)
            : h.freezingLevelM;

        const bBourgouin = solveBourgouinSnowLine({
          elevationM: spec.elevationM,
          surfaceTempC: bTemp,
          surfaceRhPct: bRh,
          precipMmHr: bPrecip,
          freezingLevelM: bandFreezingLevelM,
          temp850hPa: h.temp850hPa,
          temp700hPa: h.temp700hPa,
          levels: bandLevels,
          lapseRateCPerKm: h.lapseRateCPerKm
        });

        const bBasePhase: PrecipPhase =
          bPrecip < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
            ? "none"
            : bBourgouin.columnPhase === "freezing_rain"
              ? "freezing_rain"
              : bTw <= 0.4
                ? "snow"
                : bTw <= 1.6
                  ? "sleet"
                  : "rain";

        const shiftedEnsembleMembers = h.ensembleTempMembersC
          ? h.ensembleTempMembersC.map((tM) => tM + tempShiftC)
          : h.ensembleTempMembersC;

        const rawHourPop = h.precipProbPct ?? 0;
        const bandPopPct =
          bPrecip < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && rawHourPop < 15
            ? rawHourPop
            : clamp(Math.round(rawHourPop * (dz > 250 ? 1.12 : 1)), 0, 99);

        const bDiag = diagnoseFallingSnowAtPoint({
          tempC: bTemp,
          rhPct: bRh,
          wetBulbC: bTw,
          precipMmHr: bPrecip,
          precipProbPct: bandPopPct,
          rawModelSnowfallCm: 0,
          bourgouin: bBourgouin,
          basePhase: bBasePhase,
          ensembleTempMembersC: shiftedEnsembleMembers,
          tempP10C:
            h.tempP10C !== undefined ? h.tempP10C + tempShiftC : undefined,
          tempP90C:
            h.tempP90C !== undefined ? h.tempP90C + tempShiftC : undefined
        });

        const bSlrEval = computeDynamicSnowLiquidRatio({
          precipMmHr: bPrecip,
          surfaceTempC: bTemp,
          surfaceWetBulbC: bTw,
          surfaceWindKmh: h.windSpeedKmh * (dz > 500 ? 1.25 : 1),
          temp850hPa: h.temp850hPa,
          temp700hPa: h.temp700hPa,
          elevationM: spec.elevationM,
          capeJkg: h.capeJkg,
          isDekActive:
            dekEval.status === "moderate_dek" || dekEval.status === "heavy_dek",
          precipPhase: bDiag.refinedPhase,
          levels: cleanStationLevels
        });

        const bEffSlr = bSlrEval.slr > 0 ? bSlrEval.slr : 10;
        const bRawAirSnowCm =
          bDiag.airSnowSweMm > 0 ? bDiag.airSnowSweMm * (bEffSlr / 10) : 0;
        const bStep = stepSurfaceSnowEnergyBalance(bandStates[bIdx], {
          temp2mC: bTemp,
          rh2mPct: bRh,
          wetBulbC: bTw,
          windSpeedKmh: h.windSpeedKmh * (dz > 500 ? 1.22 : 1),
          cloudCoverPct: h.cloudCoverPct,
          cloudCoverLowPct: h.cloudCoverLowPct,
          shortwaveWm2: h.shortwaveWm2,
          liquidRainMm: bDiag.liquidRainMm,
          fallingSnowSweMm: bDiag.airSnowSweMm,
          slr: bEffSlr,
          isFreezingRain: bDiag.refinedPhase === "freezing_rain"
        });

        return {
          id: spec.id,
          labelTr: spec.labelTr,
          elevationM: spec.elevationM,
          tempMeanC: bTemp,
          wetBulbMeanC: bTw,
          precipPhase: bDiag.refinedPhase,
          snowProbPct: bDiag.airSnowProbPct,
          airSnowCm: roundDisplaySnowCm(bRawAirSnowCm),
          groundSnowCm: roundDisplaySnowCm(bStep.groundSnowNewCm),
          roadSnowCm: roundDisplaySnowCm(bStep.roadSnowNewCm),
          maxSnowpackCm: Number(bandStates[bIdx].soilDepthCm.toFixed(1)),
          slr: bSlrEval.slr,
          snowQualityTr: bSlrEval.snowQualityTr
        };
      }
    );

    // Li & Pomeroy (1997) Blowing Snow / Blizzard threshold
    let blowingSnowRisk: BlowingSnowRisk = "none";
    const hasLooseSnow =
      rawAirSnowCm >= 0.25 ||
      (mainState.soilDepthCm >= 1.5 && h.temp2mC <= 0.4);
    if (hasLooseSnow) {
      if (
        h.windGustsKmh >= 52 &&
        (rawAirSnowCm >= 0.8 || h.windSpeedKmh >= 34)
      ) {
        blowingSnowRisk = "blizzard";
      } else if (h.windGustsKmh >= 36 || h.windSpeedKmh >= 26) {
        blowingSnowRisk = "drifting";
      }
    }

    cumulativeAirSnowRawCm += rawAirSnowCm;
    cumulativeGroundSnowRawCm += rawGroundSnowCm;

    outputs.push({
      snowLineElevationM: bourgouin.snowLineElevationM,
      wetBulbZeroM: bourgouin.wetBulbZeroM,
      freezingLevelM: bourgouin.freezingLevelM,
      meltingEnergyJkg: bourgouin.meltingEnergyJkg,
      refinedPhase: snowDiag.refinedPhase,
      potentialPhase: snowDiag.potentialPhase,
      airSnowProbPct: outAirSnowProbPct,
      airSnowCm: outAirSnowCm,
      airSnowP90Cm: outAirSnowP90Cm,
      groundSnowCm: outGroundSnowCm,
      groundSnowP90Cm: outGroundSnowP90Cm,
      roadSnowCm: outRoadSnowCm,
      rawAirSnowCm,
      rawAirSnowP90Cm,
      rawGroundSnowCm,
      rawGroundSnowP90Cm,
      rawRoadSnowCm,
      airSnowCmRaw: rawAirSnowCm,
      airSnowP90CmRaw: rawAirSnowP90Cm,
      groundSnowCmRaw: rawGroundSnowCm,
      groundSnowP90CmRaw: rawGroundSnowP90Cm,
      roadSnowCmRaw: rawRoadSnowCm,
      snowpackDepthCm: outSnowpackDepthCm,
      roadSnowDepthCm: outRoadSnowDepthCm,
      cumulativeAirSnowCm: Number(cumulativeAirSnowRawCm.toFixed(1)),
      cumulativeGroundSnowCm: Number(cumulativeGroundSnowRawCm.toFixed(1)),
      soilTempC: Number(mainState.soilTempC.toFixed(1)),
      roadTempC: Number(mainState.roadTempC.toFixed(1)),
      slr: slrEval.slr,
      snowQualityTr: slrEval.snowQualityTr,
      icingRisk: stepRes.icingRisk,
      blowingSnowRisk,
      dekStatus: dekEval.status,
      dekDeltaTSst850C: dekEval.deltaTSst850C,
      elevationBands: hourElevationBands
    });
  }

  return outputs;
}

// ============================================================================
// 6. MIXED-PHASE (-10..-20°C) GRAUPEL ICE-FLUX LIGHTNING + THUNDERSNOW ENGINE
// ============================================================================

export interface LightningHourPhysicsInput {
  temp2mC: number;
  wetBulbC: number;
  precipMmHr: number;
  precipProbPct: number;
  precipPhase: PrecipPhase;
  capeJkg: number;
  liftedIndex: number | null;
  lpiJkg: number | null;
  stormLightningProbPct: number;
  wmoCode: number;
  wmoStormAgreeCount?: number;
  rawWmoCode?: number;
  temp850hPa: number | null;
  temp700hPa?: number | null;
  dekStatus: DekSnowStatus;
  dekDeltaTC: number | null;
  windGustsKmh: number;
  soundingLevels?: SoundingLevel[];
  elevationM?: number;
  liveMetarTs?: boolean;
}

export interface LightningHourPhysicsResult {
  lightningProbPct: number;
  lpiEffectiveJkg: number;
  flashesPerMin: number;
  cgFractionPct: number;
  isThundersnow: boolean;
}

export function evaluateHourLightningPhysics(
  input: LightningHourPhysicsInput
): LightningHourPhysicsResult {
  let coldestCloudTempC = -22;
  let mixedPhaseMoisture = 0.65;
  let midLevelLapseCPerKm = 6.3;

  const validSounding = filterAboveSurfaceSoundingLevels(
    input.soundingLevels,
    input.elevationM ?? 0
  );

  const safeCape = Number.isFinite(input.capeJkg) ? Math.max(0, input.capeJkg) : 0;
  const safePrecipMmHr = Number.isFinite(input.precipMmHr) ? Math.max(0, input.precipMmHr) : 0;
  const safeStormProbPct = Number.isFinite(input.stormLightningProbPct)
    ? Math.max(0, input.stormLightningProbPct)
    : 0;

  if (validSounding.length >= 2) {
    const moistCloudLevels = validSounding.filter(
      (lv) => lv.humidity >= 68
    );
    if (moistCloudLevels.length > 0) {
      coldestCloudTempC = Math.min(
        ...moistCloudLevels.map((lv) => lv.temperature)
      );
    } else {
      coldestCloudTempC = Math.min(
        ...validSounding.map((lv) => lv.temperature)
      );
    }

    const chargingLevels = validSounding.filter(
      (lv) => lv.temperature <= -8 && lv.temperature >= -24
    );
    if (chargingLevels.length > 0) {
      mixedPhaseMoisture =
        chargingLevels.reduce((s, lv) => s + clamp(lv.humidity / 100, 0, 1), 0) /
        chargingLevels.length;
    }

    const elevM = Number.isFinite(input.elevationM) ? Math.max(0, input.elevationM!) : 0;
    const lvLow =
      (elevM < 1450 ? validSounding.find((lv) => lv.pressure === 850) : undefined) ??
      validSounding.find((lv) => lv.pressure === 700) ??
      validSounding[0];
    const lv500 = validSounding.find((lv) => lv.pressure === 500);
    if (lvLow && lv500 && lv500.altitudeM > lvLow.altitudeM + 500) {
      midLevelLapseCPerKm =
        ((lvLow.temperature - lv500.temperature) /
          (lv500.altitudeM - lvLow.altitudeM)) *
        1000;
    }
  } else if (
    (input.elevationM ?? 0) >= 1450 &&
    typeof input.temp700hPa === "number" &&
    Number.isFinite(input.temp700hPa)
  ) {
    // At >= 1450 m, 850 hPa (~1.46 km MSL) is subterranean; estimate cloud-top temperature from 700 hPa (~3.01 km MSL).
    const elevKm = Math.max(1.45, (input.elevationM ?? 1450) / 1000);
    const precipDepthAboveSfc = 2.2 + 2.0 * smoothstep(1.2, 2.8, safePrecipMmHr);
    const capeDepthAboveSfc =
      2.2 +
      3.3 * smoothstep(120, 420, safeCape) +
      2.0 * smoothstep(550, 1050, safeCape);
    const depthAboveSfcKm = Math.max(precipDepthAboveSfc, capeDepthAboveSfc);
    const cloudTopMslKm = elevKm + depthAboveSfcKm;
    coldestCloudTempC =
      input.temp700hPa - Math.max(0.3, cloudTopMslKm - 3.01) * 6.4;
  } else if (input.temp850hPa !== null && Number.isFinite(input.temp850hPa)) {
    const precipDepth = 3.2 + 2.0 * smoothstep(1.2, 2.8, safePrecipMmHr);
    const capeDepth =
      3.2 +
      3.3 * smoothstep(120, 420, safeCape) +
      2.0 * smoothstep(550, 1050, safeCape);
    const depthKm = Math.max(precipDepth, capeDepth);
    coldestCloudTempC = input.temp850hPa - (depthKm - 1.5) * 6.4;
  } else if (
    typeof input.temp700hPa === "number" &&
    Number.isFinite(input.temp700hPa)
  ) {
    const precipDepth = 3.2 + 2.0 * smoothstep(1.2, 2.8, safePrecipMmHr);
    const capeDepth =
      3.2 +
      3.3 * smoothstep(120, 420, safeCape) +
      2.0 * smoothstep(550, 1050, safeCape);
    const depthKm = Math.max(precipDepth, capeDepth);
    coldestCloudTempC = input.temp700hPa - Math.max(0.3, depthKm - 3.01) * 6.4;
  }

  const rawLpi =
    input.lpiJkg !== null && Number.isFinite(input.lpiJkg)
      ? Math.max(0, input.lpiJkg)
      : 0;

  // Non-circular cold-top glaciation factor (`glaciationScale` in [0, 1]):
  // derived `wmoCode >= 95` alone cannot pierce warm cloud tops (`coldestCloudTempC >= -4.5°C`)!
  const effectiveStormAgree =
    input.wmoStormAgreeCount ??
    (input.rawWmoCode !== undefined && input.rawWmoCode >= 95 ? 2 : 0);

  const thermalGlac = smoothstep(-5.5, -10.5, coldestCloudTempC);
  const lpiGlac = smoothstep(0.25, 0.85, rawLpi);
  const agreeGlac =
    effectiveStormAgree >= 2 ? smoothstep(-4.5, -6.5, coldestCloudTempC) : 0;
  const glaciationScale = input.liveMetarTs
    ? 1
    : clamp(Math.max(thermalGlac, lpiGlac, agreeGlac), 0, 1);

  const isColdSnowEnv =
    input.precipPhase === "snow" ||
    input.precipPhase === "sleet" ||
    input.wetBulbC <= 1.2;

  const capeRamp = smoothstep(15, 110, safeCape);
  const capeCharging =
    capeRamp *
    clamp(
      Math.pow(safeCape / 1650, 0.62) * 78 * (0.55 + 0.45 * mixedPhaseMoisture),
      0,
      92
    );

  const dekIntensity =
    input.dekStatus === "heavy_dek"
      ? 1.0
      : input.dekStatus === "moderate_dek"
        ? 0.65
        : input.dekStatus === "watch"
          ? 0.25
          : 0;
  const deltaTRamp = smoothstep(12.5, 18.0, input.dekDeltaTC ?? 0);
  const precipRamp = smoothstep(0.15, 1.8, safePrecipMmHr);
  const dekDrive = dekIntensity * deltaTRamp * precipRamp;

  const lapseRamp = smoothstep(6.2, 7.4, midLevelLapseCPerKm);
  const capeTsRamp = smoothstep(35, 175, safeCape);
  const lpiTsRamp = smoothstep(0.3, 1.4, rawLpi);
  const tsInstability = clamp(
    Math.max(capeTsRamp, lapseRamp, lpiTsRamp, input.liveMetarTs ? 1 : 0),
    0,
    1
  );
  const tsEnvFactor = clamp(
    Math.max(dekDrive, lapseRamp * precipRamp, lpiTsRamp, input.liveMetarTs ? 1 : 0),
    0,
    1
  );
  const rawTsBoost =
    18 +
    22 * dekDrive +
    Math.max(0, midLevelLapseCPerKm - 6.6) * 14 +
    Math.min(25, safeCape * 0.14);
  const thundersnowBoost = isColdSnowEnv
    ? clamp(rawTsBoost * tsInstability * tsEnvFactor, 0, 68)
    : 0;

  const lpiSignal = smoothstep(0.02, 0.25, rawLpi) * clamp(Math.sqrt(rawLpi) * 26, 0, 96);
  const precipCoreFactor =
    safePrecipMmHr >= 0.25
      ? clamp(0.65 + Math.min(0.45, safePrecipMmHr * 0.08), 0.65, 1.1)
      : input.precipProbPct >= 35
        ? 0.55
        : 0.28;

  let unglaciatedProb = Math.max(
    safeStormProbPct * (mixedPhaseMoisture >= 0.45 ? 1.0 : 0.78),
    capeCharging * precipCoreFactor,
    lpiSignal,
    thundersnowBoost
  );

  const hasRawWmoStormSupport =
    effectiveStormAgree >= 2 ||
    (input.wmoStormAgreeCount === undefined &&
      input.rawWmoCode === undefined &&
      input.wmoCode >= 95);

  if (input.liveMetarTs) {
    unglaciatedProb = Math.max(unglaciatedProb, 92);
  } else if (hasRawWmoStormSupport && unglaciatedProb < 48) {
    unglaciatedProb = Math.max(unglaciatedProb, 54);
  }

  const baselineProb = Math.min(6, safeStormProbPct * 0.2);
  const rawProb =
    baselineProb + glaciationScale * Math.max(0, unglaciatedProb - baselineProb);

  const lightningProbPct = Math.round(clamp(rawProb, 0, 99));
  const isThundersnow =
    isColdSnowEnv &&
    glaciationScale >= 0.35 &&
    lightningProbPct >= 24 &&
    (safePrecipMmHr >= 0.2 || Boolean(input.liveMetarTs));

  const lpiProbGate = smoothstep(6, 28, rawProb);
  const convectiveEnergyScale = clamp(
    Math.max(
      smoothstep(35, 220, safeCape),
      smoothstep(0.4, 1.5, rawLpi),
      smoothstep(6.6, 7.6, midLevelLapseCPerKm),
      input.liveMetarTs ? 1 : 0
    ),
    0.08,
    1
  );
  const synthLpi = Number(
    (
      lpiProbGate *
      convectiveEnergyScale *
      (Math.pow(rawProb / 100, 2.1) * 14 +
        (safeCape / 650) * (safePrecipMmHr / 4))
    ).toFixed(2)
  );
  const lpiEffectiveJkg = Number(
    Math.max(rawLpi * (0.25 + 0.75 * glaciationScale), synthLpi).toFixed(2)
  );

  let flashesPerMin = 0;
  if (glaciationScale > 0.2 && rawProb >= 14) {
    const rawRate =
      0.18 * lpiEffectiveJkg +
      (safeCape >= 150
        ? Math.pow(safeCape / 900, 1.25) * (0.4 + safePrecipMmHr * 0.16)
        : 0) +
      (isThundersnow ? 0.35 : 0);
    const capRate = isThundersnow ? 3.8 : 42;
    const flashGate = smoothstep(14, 24, rawProb);
    flashesPerMin = Number(
      clamp(rawRate * (rawProb / 85) * flashGate, 0, capRate).toFixed(1)
    );
  }

  const cgFractionPct = Math.round(
    isThundersnow
      ? clamp(48 - input.wetBulbC * 3, 36, 58)
      : clamp(
          34 -
            Math.max(0, input.temp2mC - 12) * 0.55 -
            Math.min(8, flashesPerMin * 0.35),
          16,
          44
        )
  );

  return {
    lightningProbPct,
    lpiEffectiveJkg,
    flashesPerMin,
    cgFractionPct,
    isThundersnow
  };
}

// ============================================================================
// 7. 3-RING CONCENTRIC LIGHTNING & CONVECTIVE PROXIMITY RADAR (`15 / 40 / 100 km`)
// ============================================================================

export interface RadarConvectiveCellSample {
  bearingDeg: number;
  distanceKm: number;
  peakDbz: number;
  approaching: boolean;
  etaMinutes: number | null;
}

export function buildLightningProximityRadar(params: {
  updatedAtIso: string;
  radarAvailable: boolean;
  currentRadarDbz: number;
  radarCells?: RadarConvectiveCellSample[];
  metarStations?: MetarObservation[];
  hour0Lightning: LightningHourPhysicsResult;
  hour1Lightning?: LightningHourPhysicsResult | null;
  surfaceTempC: number;
  dekStatus: DekSnowStatus;
}): LightningProximityRadar {
  const {
    updatedAtIso,
    radarAvailable,
    currentRadarDbz,
    radarCells = [],
    metarStations = [],
    hour0Lightning,
    hour1Lightning,
    surfaceTempC,
    dekStatus
  } = params;

  const isColdSnow =
    hour0Lightning.isThundersnow ||
    dekStatus === "moderate_dek" ||
    dekStatus === "heavy_dek" ||
    surfaceTempC <= 2.5;

  const minConvectiveDbz = isColdSnow ? 29 : 36;
  const chargingScale = clamp(
    Math.max(
      hour0Lightning.lightningProbPct / 100,
      (hour1Lightning?.lightningProbPct ?? 0) / 115,
      currentRadarDbz >= 46 ? 0.72 : currentRadarDbz >= 40 ? 0.42 : 0.08
    ),
    0,
    1
  );

  const cells: LightningCellVector[] = [];

  let metarConfirmedTs = false;
  for (const st of metarStations) {
    if (st.wxFlags?.isThunderstorm && st.distanceKm <= 100 && st.ageMinutes <= 90) {
      metarConfirmedTs = true;
      const pseudoBearing =
        st.icaoId.split("").reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7) %
        360;
      cells.push({
        id: `metar-${st.icaoId}`,
        bearingDeg: pseudoBearing,
        compassTr: bearingToCompassTr(pseudoBearing),
        distanceKm: Number(clamp(st.distanceKm, 2, 99).toFixed(1)),
        peakDbz: Math.max(44, currentRadarDbz),
        estFlashesPerMin: Math.max(1.2, hour0Lightning.flashesPerMin),
        cgFractionPct: hour0Lightning.cgFractionPct,
        approaching: st.distanceKm <= 35,
        etaMinutes: st.distanceKm <= 15 ? 0 : Math.round(st.distanceKm * 1.3),
        kind: isColdSnow ? "thundersnow_dek" : "metar_ts"
      });
    }
  }

  for (let i = 0; i < radarCells.length; i++) {
    const rc = radarCells[i];
    if (rc.distanceKm > 100 || rc.peakDbz < minConvectiveDbz) continue;

    if (chargingScale < 0.16 && rc.peakDbz < 45 && !metarConfirmedTs) continue;

    const dbzExcess = Math.max(0, rc.peakDbz - minConvectiveDbz);
    const cellFlashRate = Number(
      clamp(
        (0.15 + Math.pow(dbzExcess / 11, 1.65) * 2.4) *
          Math.max(0.35, chargingScale),
        0.1,
        36
      ).toFixed(1)
    );

    cells.push({
      id: `radar-cell-${i}-${Math.round(rc.bearingDeg)}`,
      bearingDeg: Math.round(rc.bearingDeg),
      compassTr: bearingToCompassTr(rc.bearingDeg),
      distanceKm: Number(rc.distanceKm.toFixed(1)),
      peakDbz: Number(rc.peakDbz.toFixed(1)),
      estFlashesPerMin: cellFlashRate,
      cgFractionPct: hour0Lightning.cgFractionPct,
      approaching: rc.approaching,
      etaMinutes: rc.etaMinutes,
      kind: isColdSnow
        ? "thundersnow_dek"
        : rc.peakDbz >= 46
          ? "convective_storm"
          : "graupel_cell"
    });
  }

  cells.sort((a, b) => a.distanceKm - b.distanceKm || b.peakDbz - a.peakDbz);
  const topCells = cells.slice(0, 8);

  const summarizeRing = (
    minKm: number,
    maxKm: 15 | 40 | 100,
    labelTr: string
  ): LightningRangeRingSummary => {
    const inRing = topCells.filter(
      (c) => c.distanceKm >= minKm && c.distanceKm <= maxKm
    );
    const maxDbz = inRing.reduce(
      (m, c) => Math.max(m, c.peakDbz),
      maxKm === 15 ? currentRadarDbz : 0
    );
    const estFlashes = Number(
      inRing.reduce((s, c) => s + c.estFlashesPerMin, 0).toFixed(1)
    );

    let prob =
      inRing.length > 0
        ? clamp(
            Math.round(
              Math.max(
                hour0Lightning.lightningProbPct,
                32 +
                  (maxDbz - minConvectiveDbz) * 3.4 +
                  (metarConfirmedTs && maxKm <= 40 ? 35 : 0)
              )
            ),
            15,
            99
          )
        : maxKm === 15
          ? metarConfirmedTs
            ? Math.max(hour0Lightning.lightningProbPct, 65)
            : hour0Lightning.lightningProbPct
          : Math.round(
              Math.max(
                hour0Lightning.lightningProbPct * (maxKm === 40 ? 0.9 : 0.78),
                (hour1Lightning?.lightningProbPct ?? 0) *
                  (maxKm === 100 ? 0.95 : 0.75)
              )
            );

    if (
      inRing.length === 0 &&
      radarAvailable &&
      currentRadarDbz < 20 &&
      !metarConfirmedTs
    ) {
      if (maxKm === 15) prob = Math.min(prob, 14);
      if (maxKm === 40) prob = Math.min(prob, 28);
    }

    const finalFlashes =
      estFlashes > 0
        ? estFlashes
        : maxKm === 15 && prob >= 35
          ? hour0Lightning.flashesPerMin
          : 0;

    const status: LightningRangeRingSummary["status"] =
      prob >= 68 || finalFlashes >= 2.5
        ? "severe"
        : prob >= 38 || inRing.length > 0
          ? "active"
          : prob >= 18
            ? "watch"
            : "clear";

    return {
      ringKm: maxKm,
      labelTr,
      activeCellCount: inRing.length,
      maxDbz: Number(maxDbz.toFixed(1)),
      estFlashesPerMin: finalFlashes,
      probabilityPct: clamp(prob, 0, 99),
      status
    };
  };

  const ring15 = summarizeRing(0, 15, "0–15 km · Acil Yakın Çember");
  const ring40 = summarizeRing(15.01, 40, "15–40 km · Yaklaşma Çemberi");
  const ring100 = summarizeRing(40.01, 100, "40–100 km · Erken Uyarı Ufku");

  const nearest = topCells[0] ?? null;
  const approachingCell =
    topCells.find((c) => c.approaching && c.etaMinutes !== null) ?? null;

  let safetyLevel: LightningSafetyLevel = "safe";
  let safetyTitleTr = "Açık Alan Güvenli (Aktif Deşarj Yok)";
  let safetyDetailTr =
    "0–40 km çevrede aktif yıldırım/şimşek hücresi saptanmadı; standart dış mekan faaliyetleri için elektriksel risk düşük.";

  if (
    ring15.status === "severe" ||
    ring15.status === "active" ||
    (nearest && nearest.distanceKm <= 15)
  ) {
    safetyLevel = "shelter_now";
    safetyTitleTr = hour0Lightning.isThundersnow
      ? "ACİL: Gökgürültülü Kar (Thundersnow) — Kapalı Alana Geçin"
      : "30-30 KURALI AKTİF: 15 km İçinde Yıldırım Tehlikesi";
    safetyDetailTr =
      "Şimşek-gök gürültüsü aralığı <30 sn menzilinde. Açık arazi, zirve, su yüzeyi ve tekil ağaçlardan uzaklaşıp son gök gürültüsünden 30 dk sonrasına dek kapalı alanda kalın.";
  } else if (
    ring40.status === "severe" ||
    ring40.status === "active" ||
    (nearest && nearest.distanceKm <= 40)
  ) {
    safetyLevel = "caution_30_30";
    safetyTitleTr = "Yakın Çevrede Aktif Oraj (15–40 km)";
    safetyDetailTr = approachingCell?.etaMinutes
      ? `${approachingCell.compassTr} yönünden yaklaşan konvektif hücre (~${approachingCell.distanceKm} km, tahmini varış ~${approachingCell.etaMinutes} dk). Açık alan planlarını sığınak mesafesinde tutun.`
      : `${nearest?.compassTr ?? "Çevre"} sektöründe ${nearest?.distanceKm ?? 28} km mesafede elektrik yüklü hücre izleniyor; rüzgar hamlesi ve ani yıldırım sıçramasına karşı hazırlıklı olun.`;
  } else if (
    ring100.status !== "clear" ||
    ring15.probabilityPct >= 20 ||
    ring40.probabilityPct >= 22
  ) {
    safetyLevel = "awareness";
    safetyTitleTr = "Uzak Ufuk / Konvektif Kararsızlık İzlemesi";
    safetyDetailTr =
      "40–100 km ufkunda veya atmosferik buz-graupel kuşağında orta düzey şarj potansiyeli mevcut; radar gelişimini takip edin.";
  }

  const innerClearByRadar =
    radarAvailable &&
    ring15.activeCellCount === 0 &&
    currentRadarDbz < 20 &&
    !metarConfirmedTs;

  return {
    updatedAtIso,
    radarBacked: radarAvailable,
    metarConfirmedTs,
    safetyLevel,
    safetyTitleTr,
    safetyDetailTr,
    nearestCellKm: nearest ? nearest.distanceKm : null,
    nearestBearingTr: nearest ? nearest.compassTr : null,
    approachingEtaMin: approachingCell?.etaMinutes ?? null,
    currentFlashesPerMin: innerClearByRadar
      ? ring15.estFlashesPerMin
      : Math.max(ring15.estFlashesPerMin, hour0Lightning.flashesPerMin),
    currentLpiJkg: hour0Lightning.lpiEffectiveJkg,
    currentCgFractionPct: hour0Lightning.cgFractionPct,
    isThundersnowNow: hour0Lightning.isThundersnow,
    rings: [ring15, ring40, ring100],
    cells: topCells
  };
}

export interface ReconcileNowLightningInput {
  modelHour0ProbPct: number;
  modelHour0FlashesPerMin: number;
  lightningRadar: LightningProximityRadar;
  radarAvailable?: boolean;
  currentRadarDbz?: number;
}

export interface ReconcileNowLightningResult {
  nowProbPct: number;
  hour0ProbPct: number;
  nowFlashesPerMin: number;
  hour0FlashesPerMin: number;
  regime:
    | "active_inner"
    | "approaching_cell"
    | "clear_radar_suppressed"
    | "model_fallback";
}

/**
 * Reconciles NWP Hour-0 lightning diagnostics with live 3-ring Doppler radar & METAR TS observations:
 *  1. Active 0-15 km convective cell or confirmed METAR TS -> `ring15` becomes the floor for both `now` and `hour0`.
 *  2. Radar online, 0-15 km clear (`activeCellCount === 0 && dBZ < 20 && !metarConfirmedTs`), and no cell
 *     approaching within 45 min -> `nowProbPct = ring15.probabilityPct` (`<= 14%`, no `Math.max` override!).
 *  3. Approaching cell in 15-40 km with `approachingEtaMin <= 45` -> smooth ETA-weighted transition.
 */
export function reconcileNowLightningWithRadar(
  params: ReconcileNowLightningInput
): ReconcileNowLightningResult {
  const { lightningRadar } = params;
  const ring15 = lightningRadar.rings[0];
  const ring40 = lightningRadar.rings[1];
  const radarActive = params.radarAvailable ?? lightningRadar.radarBacked;
  const dbzNow = params.currentRadarDbz ?? ring15.maxDbz ?? 0;
  const metarTs = Boolean(lightningRadar.metarConfirmedTs);
  const baseProb = clamp(Math.round(params.modelHour0ProbPct || 0), 0, 99);
  const baseFlashes = Math.max(0, Number(params.modelHour0FlashesPerMin) || 0);

  // (1) 0-15 km active convective cell OR confirmed live METAR TS
  if (ring15.activeCellCount > 0 || metarTs) {
    const ringFloorProb = clamp(Math.round(ring15.probabilityPct), 0, 99);
    const mergedProb = Math.max(baseProb, ringFloorProb);
    const mergedFlashes = Number(
      Math.max(baseFlashes, ring15.estFlashesPerMin).toFixed(1)
    );
    return {
      nowProbPct: mergedProb,
      hour0ProbPct: mergedProb,
      nowFlashesPerMin: mergedFlashes,
      hour0FlashesPerMin: mergedFlashes,
      regime: "active_inner"
    };
  }

  // Check for approaching 15-40 km convective cell arriving within <= 45 minutes
  const cellEta40 = lightningRadar.cells
    .filter(
      (c) =>
        c.distanceKm > 15 &&
        c.distanceKm <= 40 &&
        c.approaching &&
        c.etaMinutes !== null &&
        c.etaMinutes <= 45
    )
    .reduce<number | null>(
      (best, c) =>
        c.etaMinutes === null
          ? best
          : best === null
            ? c.etaMinutes
            : Math.min(best, c.etaMinutes),
      null
    );
  const ringEta40 =
    ring40.activeCellCount > 0 &&
    lightningRadar.approachingEtaMin !== null &&
    lightningRadar.approachingEtaMin <= 45
      ? lightningRadar.approachingEtaMin
      : null;
  const approachingEtaMin = cellEta40 ?? ringEta40;

  // (3) 15-40 km approaching cell with `approachingEtaMin <= 45` -> ETA-weighted transition
  if (approachingEtaMin !== null) {
    const etaClamped = clamp(approachingEtaMin, 0, 45);
    const wEta = clamp(1 - etaClamped / 45, 0.15, 0.95);
    const innerBase =
      radarActive && dbzNow < 20
        ? Math.min(14, ring15.probabilityPct)
        : ring15.probabilityPct;
    const outerTarget = Math.max(ring40.probabilityPct, innerBase);
    const nowProbPct = clamp(
      Math.round(innerBase + (outerTarget - innerBase) * wEta),
      0,
      99
    );
    const hour0ProbPct = clamp(
      Math.round(
        Math.max(baseProb, nowProbPct, outerTarget * (0.65 + 0.35 * wEta))
      ),
      0,
      99
    );
    const nowFlashesPerMin = Number(
      (ring40.estFlashesPerMin * wEta * 0.6).toFixed(1)
    );
    const hour0FlashesPerMin = Number(
      Math.max(
        baseFlashes,
        ring40.estFlashesPerMin * (0.5 + 0.5 * wEta)
      ).toFixed(1)
    );
    return {
      nowProbPct,
      hour0ProbPct,
      nowFlashesPerMin,
      hour0FlashesPerMin,
      regime: "approaching_cell"
    };
  }

  // (2) Radar online and 0-15 km clear (`activeCellCount === 0 && dBZ < 20 && !metarConfirmedTs`)
  // with NO cell approaching within 45 min -> `nowProbPct = ring15.probabilityPct` (`<= 14%`, NO Math.max!)
  if (radarActive && ring15.activeCellCount === 0 && dbzNow < 20 && !metarTs) {
    const clearNowProb = clamp(Math.min(14, Math.round(ring15.probabilityPct)), 0, 14);
    const dampedHour0Prob = clamp(
      Math.min(24, Math.max(clearNowProb, Math.round(baseProb * 0.35))),
      0,
      99
    );
    return {
      nowProbPct: clearNowProb,
      hour0ProbPct: dampedHour0Prob,
      nowFlashesPerMin: 0,
      hour0FlashesPerMin: 0,
      regime: "clear_radar_suppressed"
    };
  }

  // (4) Radar offline or non-convective stratiform echo (`dBZ >= 20`, `0` convective cores)
  if (!radarActive) {
    return {
      nowProbPct: baseProb,
      hour0ProbPct: baseProb,
      nowFlashesPerMin: baseFlashes,
      hour0FlashesPerMin: baseFlashes,
      regime: "model_fallback"
    };
  }

  const stratiformNowProb = clamp(
    Math.round(Math.min(baseProb, Math.max(ring15.probabilityPct, 22))),
    0,
    99
  );
  return {
    nowProbPct: stratiformNowProb,
    hour0ProbPct: baseProb,
    nowFlashesPerMin: ring15.estFlashesPerMin,
    hour0FlashesPerMin: baseFlashes,
    regime: "model_fallback"
  };
}
