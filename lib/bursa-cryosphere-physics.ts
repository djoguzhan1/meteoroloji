/**
 * ATMOS CRYOSPHERE v6.2 — Faz K2: First-Principles Bursa Cryosphere Physics Engine
 * (`lib/bursa-cryosphere-physics.ts`)
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports (safe for Server & Client bundles, `RED-05` compliant).
 * ZERO mutations to the 11 SHA-256 frozen Bursa files (`lib/provinces/bursa-vault-guard.ts`).
 *
 * Implements:
 *  1. District-Level 2D Ray-Cast Dual-Sea (`West Black Sea -> Marmara`) Fetch Solver
 *     (`computeBursaDualSeaFetchKm`) with explicit land masks for Armutlu Peninsula,
 *     Kapıdağ Peninsula, Marmara Island, İmralı Island, and Kocaeli/Yalova ridge.
 *     Strictly honors `RED-03:1679` (İznik Lake contributes 0 km DEK sea fetch — only
 *     coastal fog/moderation) and Decision 1A (Uludağ 1850 m Alpin Dual-Sea DEK enabled).
 *  2. Dual-Sea DEK + `Δθ_850_700` Wind Shear + 11p `z_inv` Capping + `w_700 [m/s]` DGZ
 *     Forcing + Hydrometeor Drift (`x_drift = u * H / v_t`) + Uludağ Seeder-Feeder
 *     (`evaluateBursaDualSeaDekAndSeederFeeder`).
 *  3. Unified Closed-Form `L_v + L_f` Diabatic `0°C` Collapse (`SWE_flip` & `rainToSnowFlipIso`)
 *     gated by cloud-top ice nucleation (`T_top <= -8°C`) and warm-nose depth
 *     (`solveUnifiedDiabaticCollapse`).
 *  4. Latent Condensation / Sublimation Snowpack Surface Energy Budget (`e_air - 6.112 hPa`,
 *     `L_v = 7.485 × L_f`) (`computeSnowpackLatentFluxWh`).
 */

import type { BursaSubBasinId } from "./provinces/bursa-district-engine";
import type { SoundingLevel } from "./weather-types";

const EARTH_DEG_LAT_KM = 111.195;
export const LATENT_HEAT_FUSION_J_KG = 334_000;
export const LATENT_HEAT_VAPORIZATION_J_KG = 2_500_000;
export const LATENT_LV_OVER_LF_RATIO = LATENT_HEAT_VAPORIZATION_J_KG / LATENT_HEAT_FUSION_J_KG; // ~7.485
const CP_AIR_J_KG_K = 1005;
const RHO_AIR_KG_M3 = 1.15;
const E_ICE_0C_HPA = 6.112;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function angularDiffDeg(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
}

// ============================================================================
// 1. 2D RAY-CAST DUAL-SEA FETCH SOLVER (MARMARA + WEST BLACK SEA + LAND MASKS)
// ============================================================================

/** Explicit land mask for Armutlu Peninsula (blocks N–NNE Marmara fetch for 17116 Osmangazi). */
function isOnArmutluPeninsula(lat: number, lon: number): boolean {
  if (lat < 40.44 || lat > 40.66 || lon < 28.76 || lon > 29.42) return false;
  // Tapered western tip near Bozburun (40.53N, 28.76E) widening east toward Yalova–Gemlik
  if (lon < 28.92) {
    const frac = (lon - 28.76) / 0.16;
    const halfLat = 0.03 + 0.07 * frac;
    return Math.abs(lat - 40.54) <= halfLat;
  }
  return true;
}

/** Explicit land mask for Kapıdağ Peninsula (Erdek/Bandırma). */
function isOnKapidagPeninsula(lat: number, lon: number): boolean {
  return lat >= 40.37 && lat <= 40.53 && lon >= 27.72 && lon <= 28.08;
}

/** Explicit land mask for Marmara Island & Avşa/Paşalimanı archipelago. */
function isOnMarmaraIsland(lat: number, lon: number): boolean {
  if (lat >= 40.57 && lat <= 40.68 && lon >= 27.52 && lon <= 27.78) return true;
  if (lat >= 40.47 && lat <= 40.56 && lon >= 27.48 && lon <= 27.68) return true;
  return false;
}

/** Explicit land mask for İmralı Island. */
function isOnImraliIsland(lat: number, lon: number): boolean {
  return lat >= 40.51 && lat <= 40.56 && lon >= 28.5 && lon <= 28.57;
}

/** İznik Lake footprint — NEVER counted as DEK sea fetch (`RED-03:1679`), only thermal/fog moderation. */
export function isInsideIznikLake(lat: number, lon: number): boolean {
  return lat >= 40.39 && lat <= 40.48 && lon >= 29.32 && lon <= 29.71;
}

function classifyGeoPointWater(
  lat: number,
  lon: number
): "MARMARA_SEA" | "WEST_BLACK_SEA" | "IZNIK_LAKE" | "LAND" {
  // 1. West Black Sea (north of Thrace / Bosphorus / Şile / Kefken coast)
  if (lon >= 27.6 && lon <= 32.2) {
    const blackSeaCoastLat =
      lon < 28.6
        ? 41.32 - (lon - 27.6) * 0.12
        : lon < 29.15
          ? 41.2 - (lon - 28.6) * 0.04
          : 41.17 - (lon - 29.15) * 0.03;
    if (lat > blackSeaCoastLat) {
      return "WEST_BLACK_SEA";
    }
  }

  // 2. İznik Lake (isolated from DEK sea fetch!)
  if (isInsideIznikLake(lat, lon)) {
    return "IZNIK_LAKE";
  }

  // 3. Explicit Marmara peninsulas & islands (hard land masks)
  if (
    isOnArmutluPeninsula(lat, lon) ||
    isOnKapidagPeninsula(lat, lon) ||
    isOnMarmaraIsland(lat, lon) ||
    isOnImraliIsland(lat, lon)
  ) {
    return "LAND";
  }

  // 4. Sea of Marmara + Gulf of Gemlik + Gulf of İzmit
  if (lon >= 27.15 && lon <= 29.92 && lat >= 40.34 && lat <= 41.03) {
    // Gulf of İzmit (narrow east-west inlet north of Armutlu/Yalova)
    if (lon > 29.22) {
      if (lat >= 40.69 && lat <= 40.79 && lon <= 29.92) {
        return "MARMARA_SEA";
      }
      return "LAND";
    }

    // Southern Bursa / Balıkesir coastline profile
    let southCoastLat = 40.39;
    if (lon < 28.08) {
      southCoastLat = 40.36; // Bandırma bay
    } else if (lon < 28.75) {
      southCoastLat = 40.39; // Karacabey Boğaz / Tirilye
    } else if (lon < 29.02) {
      southCoastLat = 40.375; // Mudanya coast
    } else {
      southCoastLat = 40.405; // Gulf of Gemlik south shore (stops at lon 29.16)
    }
    if (lon > 29.16 && lat < 40.66) {
      return "LAND";
    }

    // Northern Thrace / Tekirdağ / İstanbul Marmara shore
    const northCoastLat =
      lon < 28.0
        ? 40.97
        : lon < 28.95
          ? 41.01
          : 40.98 - (lon - 28.95) * 0.45;

    if (lat >= southCoastLat && lat <= northCoastLat) {
      return "MARMARA_SEA";
    }
  }

  return "LAND";
}

export interface BursaDualSeaFetchResult {
  marmaraFetchKm: number;
  westBlackSeaFetchKm: number;
  effectiveDualSeaFetchKm: number;
  iznikLakeModerationKm: number;
  blockedByArmutlu: boolean;
  blockedByKapidag: boolean;
}

/**
 * Casts an upwind ray from `(lat, lon)` along `windFromDeg` (2.5 km steps up to 280 km)
 * to compute exact over-water fetch across Sea of Marmara and West Black Sea while
 * honoring Armutlu, Kapıdağ, Marmara Island, and Kocaeli land masks (`RED-03` İznik lock).
 */
export function computeBursaDualSeaFetchKm(
  lat: number,
  lon: number,
  windFromDeg: number
): BursaDualSeaFetchResult {
  const normDir = Number.isFinite(windFromDeg)
    ? ((windFromDeg % 360) + 360) % 360
    : 0;
  const rad = (normDir * Math.PI) / 180;
  const stepKm = 2.5;
  const maxSteps = 112; // 280 km upwind range

  let marmaraKm = 0;
  let blackSeaKm = 0;
  let iznikKm = 0;
  let blockedByArmutlu = false;
  let blockedByKapidag = false;

  const dLatStep = (Math.cos(rad) * stepKm) / EARTH_DEG_LAT_KM;
  const cosLat = Math.max(0.5, Math.cos((lat * Math.PI) / 180));
  const dLonStep = (Math.sin(rad) * stepKm) / (EARTH_DEG_LAT_KM * cosLat);

  for (let s = 1; s <= maxSteps; s++) {
    const pLat = lat + dLatStep * s;
    const pLon = lon + dLonStep * s;
    if (isOnArmutluPeninsula(pLat, pLon)) blockedByArmutlu = true;
    if (isOnKapidagPeninsula(pLat, pLon)) blockedByKapidag = true;

    const surf = classifyGeoPointWater(pLat, pLon);
    if (surf === "MARMARA_SEA") {
      marmaraKm += stepKm;
    } else if (surf === "WEST_BLACK_SEA") {
      blackSeaKm += stepKm;
    } else if (surf === "IZNIK_LAKE") {
      iznikKm += stepKm;
    }
  }

  // Dual-sea conditioning: West Black Sea moisture crosses the narrow ~55 km Kocaeli ridge
  // with ~55% moisture survival when feeding into Marmara/Bursa DEK bands
  const effectiveDualSeaFetchKm = Number(
    (marmaraKm + Math.min(180, blackSeaKm) * 0.55).toFixed(1)
  );

  return {
    marmaraFetchKm: Number(marmaraKm.toFixed(1)),
    westBlackSeaFetchKm: Number(blackSeaKm.toFixed(1)),
    effectiveDualSeaFetchKm,
    iznikLakeModerationKm: Number(iznikKm.toFixed(1)),
    blockedByArmutlu,
    blockedByKapidag
  };
}

// ============================================================================
// 2. DUAL-SEA DEK + `w_700 [m/s]` DGZ + HYDROMETEOR DRIFT + ULUDAĞ SEEDER-FEEDER
// ============================================================================

export type BursaDekIntensityTier = "none" | "weak" | "moderate" | "strong" | "extreme";

export interface BursaDualSeaDekInput {
  lat: number;
  lon: number;
  elevationM: number;
  subBasin: BursaSubBasinId;
  isUludagSummit?: boolean;
  /** Honors RED-01 / Decision 1A: false for interior lee basins (`waterBodies: []`), true for coastal/central + Uludağ 1850 m */
  allowDek: boolean;
  wind850DirDeg: number;
  wind850SpeedKt: number;
  wind700DirDeg?: number | null;
  wind700SpeedKt?: number | null;
  temp850C: number | null;
  temp700C?: number | null;
  marmaraSstC: number | null;
  westBlackSeaSstC?: number | null;
  /** Open-Meteo `vertical_velocity_700hPa` in `m/s` (`+` = ascent, `-` = subsidence) */
  verticalVelocity700Ms?: number | null;
  rh850Pct?: number | null;
  soundingLevels?: ReadonlyArray<SoundingLevel>;
  basePrecipMmHr?: number;
}

export interface BursaDualSeaDekResult {
  fetch: BursaDualSeaFetchResult;
  dekTier: BursaDekIntensityTier;
  deltaTMarmara850C: number | null;
  deltaTBlackSea850C: number | null;
  windShear850To700Deg: number;
  inversionHeightM: number;
  dgzAscentFactor: number;
  crystalFallSpeedMs: number;
  hydrometeorDriftKm: number;
  seederFeederMultiplier: number;
  dekPrecipMultiplier: number;
  combinedPrecipMultiplier: number;
}

function estimateCappingInversionHeightM(
  soundingLevels?: ReadonlyArray<SoundingLevel>
): number {
  if (!soundingLevels || soundingLevels.length < 3) return 2400;
  const sorted = [...soundingLevels]
    .filter((l) => Number.isFinite(l.altitudeM) && Number.isFinite(l.temperature))
    .sort((a, b) => a.altitudeM - b.altitudeM);

  for (let i = 1; i < sorted.length; i++) {
    const lo = sorted[i - 1];
    const hi = sorted[i];
    if (lo.altitudeM < 700) continue; // Skip shallow nocturnal surface inversion
    const dzKm = (hi.altitudeM - lo.altitudeM) / 1000;
    if (dzKm < 0.25) continue;
    const lapseCPerKm = (lo.temperature - hi.temperature) / dzKm;
    // Strong stable lid / capping inversion (`dT/dz >= -2.0 K/km`)
    if (lapseCPerKm <= 2.0) {
      return Math.round(clamp(lo.altitudeM, 900, 4200));
    }
  }
  return 3200;
}

/**
 * Evaluates district-specific Dual-Sea DEK, directional shear (`Δθ_850_700`), 11p capping
 * inversion depth (`z_inv`), `w_700 [m/s]` DGZ ascent forcing, crystal-habit hydrometeor drift,
 * and Uludağ north-slope Seeder-Feeder enhancement.
 */
export function evaluateBursaDualSeaDekAndSeederFeeder(
  input: BursaDualSeaDekInput
): BursaDualSeaDekResult {
  const fetch = computeBursaDualSeaFetchKm(input.lat, input.lon, input.wind850DirDeg);
  const w700Dir = input.wind700DirDeg ?? input.wind850DirDeg;
  const windShear850To700Deg = Number(angularDiffDeg(input.wind850DirDeg, w700Dir).toFixed(1));
  const inversionHeightM = estimateCappingInversionHeightM(input.soundingLevels);

  const deltaTMarmara850C =
    input.marmaraSstC !== null && input.temp850C !== null
      ? Number((input.marmaraSstC - input.temp850C).toFixed(1))
      : null;
  const effBlackSeaSst =
    input.westBlackSeaSstC !== null && input.westBlackSeaSstC !== undefined
      ? input.westBlackSeaSstC
      : input.marmaraSstC !== null
        ? input.marmaraSstC - 1.2
        : null;
  const deltaTBlackSea850C =
    effBlackSeaSst !== null && input.temp850C !== null
      ? Number((effBlackSeaSst - input.temp850C).toFixed(1))
      : null;

  // 1. DGZ (-12..-18°C) vertical ascent forcing from `w_700 [m/s]` (`+` = ascent!)
  const w700 = input.verticalVelocity700Ms ?? 0;
  const t700 = input.temp700C ?? (input.temp850C !== null ? input.temp850C - 8.5 : -6);
  const inDgzBand = t700 <= -9 && t700 >= -22;
  let dgzAscentFactor = 1.0;
  if (w700 > 0.02) {
    const dgzBonus = inDgzBand ? 1.25 : 0.85;
    dgzAscentFactor = clamp(1 + w700 * 1.45 * dgzBonus, 1.0, 1.35);
  } else if (w700 < -0.04) {
    dgzAscentFactor = clamp(1 + w700 * 1.1, 0.78, 1.0);
  }

  // 2. Crystal-habit terminal fall speed & horizontal hydrometeor drift (`x_drift = u_mid * H / v_t`)
  const crystalFallSpeedMs =
    t700 <= -12 && t700 >= -18
      ? 0.65 // Stellar dendrites (slow fall, huge spillover drift!)
      : t700 < -18
        ? 0.95 // Columns / plates
        : t700 <= -6
          ? 1.25 // Needles / light aggregates
          : 2.05; // Wet aggregates / graupel
  const midWindMs = Math.max(
    1,
    ((input.wind850SpeedKt + (input.wind700SpeedKt ?? input.wind850SpeedKt)) * 0.5) * 0.514444
  );
  const cloudDropDepthM = clamp(inversionHeightM - input.elevationM, 450, 2200);
  const hydrometeorDriftKm = Number(
    clamp((midWindMs * cloudDropDepthM) / (crystalFallSpeedMs * 1000), 1.5, 45).toFixed(1)
  );

  // 3. Dual-Sea DEK intensity & precipitation multiplier (strictly gated by `allowDek`)
  const normDir = Number.isFinite(input.wind850DirDeg)
    ? ((input.wind850DirDeg % 360) + 360) % 360
    : 0;
  // Overland ENE/NE/E/ESE trajectories (25°..135° at 850 hPa, accounting for +22.4° Ekman
  // veering over Bursa) cross >160 km of Sakarya/Kocaeli/İznik landmass before reaching Bursa
  // and cannot sustain sea-effect DEK convective bands.
  const isOverlandEneSector = normDir >= 25 && normDir <= 135;
  let dekTier: BursaDekIntensityTier = "none";
  let dekPrecipMultiplier = 1.0;

  if (input.allowDek && !isOverlandEneSector) {
    const shearFactor =
      windShear850To700Deg <= 30
        ? 1.0
        : windShear850To700Deg <= 65
          ? 1 - ((windShear850To700Deg - 30) / 35) * 0.72
          : 0.25;
    const cappingFactor =
      inversionHeightM >= 2200
        ? 1.18
        : inversionHeightM >= 1400
          ? 0.78 + ((inversionHeightM - 1400) / 800) * 0.4
          : 0.48;
    const windSpeedFactor =
      input.wind850SpeedKt >= 12 && input.wind850SpeedKt <= 45
        ? 1.0
        : input.wind850SpeedKt < 12
          ? clamp(input.wind850SpeedKt / 12, 0.25, 1.0)
          : 0.8;

    const marmaraScore =
      deltaTMarmara850C !== null && deltaTMarmara850C >= 12.5 && fetch.marmaraFetchKm >= 25
        ? clamp((deltaTMarmara850C - 11.5) / 8.5, 0, 1.4) *
          clamp(fetch.marmaraFetchKm / 65, 0.35, 1.15)
        : 0;
    const blackSeaScore =
      deltaTBlackSea850C !== null && deltaTBlackSea850C >= 13.0 && fetch.westBlackSeaFetchKm >= 60
        ? clamp((deltaTBlackSea850C - 12.0) / 9.0, 0, 1.35) *
          clamp(fetch.westBlackSeaFetchKm / 140, 0.35, 1.1) *
          (input.isUludagSummit ? 0.95 : 0.65)
        : 0;

    // Dual-sea synergy when cold air charges over West Black Sea AND recharges over Marmara
    const rawDekIndex =
      (marmaraScore + blackSeaScore * (marmaraScore > 0 ? 0.6 : 0.85)) *
      shearFactor *
      cappingFactor *
      windSpeedFactor *
      (dgzAscentFactor >= 1 ? 0.5 + 0.5 * dgzAscentFactor : dgzAscentFactor);

    if (rawDekIndex >= 1.25) {
      dekTier = "extreme";
      dekPrecipMultiplier = 1.5;
    } else if (rawDekIndex >= 0.85) {
      dekTier = "strong";
      dekPrecipMultiplier = 1.34;
    } else if (rawDekIndex >= 0.48) {
      dekTier = "moderate";
      dekPrecipMultiplier = 1.18;
    } else if (rawDekIndex >= 0.24) {
      dekTier = "weak";
      dekPrecipMultiplier = 1.08;
    }
  }

  // 4. Uludağ North-Slope Seeder-Feeder Enhancement (northerly moist flow impinging on Uludağ massif)
  const isNortherlyUpslope = normDir >= 290 || normDir <= 60;
  const isNorthSlopeTarget =
    input.isUludagSummit === true ||
    input.subBasin === "CENTRAL_OVA_FOOTHILL" ||
    (input.subBasin === "MARMARA_COAST_GULF" && input.elevationM >= 350);
  const hasMoistFeeder =
    (input.rh850Pct ?? 75) >= 74 || (input.basePrecipMmHr ?? 0) >= 0.2;

  let seederFeederMultiplier = 1.0;
  if (isNortherlyUpslope && isNorthSlopeTarget && hasMoistFeeder && input.wind850SpeedKt >= 10) {
    const elevGain = clamp((input.elevationM - 80) / 1500, 0.15, 1.0);
    const windFactor = clamp((input.wind850SpeedKt - 8) / 22, 0.25, 1.0);
    // Slow-falling dendrites drift further onto foothill/urban slopes
    const driftBonus = hydrometeorDriftKm >= 12 ? 1.1 : 1.0;
    seederFeederMultiplier = Number(
      clamp(1 + 0.34 * elevGain * windFactor * driftBonus, 1.0, 1.42).toFixed(3)
    );
  }

  const combinedPrecipMultiplier = Number(
    clamp(dekPrecipMultiplier * seederFeederMultiplier * dgzAscentFactor, 0.75, 1.75).toFixed(3)
  );

  return {
    fetch,
    dekTier,
    deltaTMarmara850C,
    deltaTBlackSea850C,
    windShear850To700Deg,
    inversionHeightM,
    dgzAscentFactor: Number(dgzAscentFactor.toFixed(3)),
    crystalFallSpeedMs,
    hydrometeorDriftKm,
    seederFeederMultiplier,
    dekPrecipMultiplier: Number(dekPrecipMultiplier.toFixed(3)),
    combinedPrecipMultiplier
  };
}

// ============================================================================
// 3. UNIFIED CLOSED-FORM `L_v + L_f` DIABATIC `0°C` COLLAPSE (`SWE_flip`)
// ============================================================================

export interface UnifiedDiabaticCollapseInput {
  surfaceTempC: number;
  wetBulbC: number;
  dewPointC: number;
  precipMmHr: number;
  temp850C?: number | null;
  temp700C?: number | null;
  /** Peak warm-nose temperature aloft (°C); deep warm nose > +3.5°C caps collapse */
  warmNoseMaxC?: number | null;
  /** Environmental lapse rate (°C/km, positive = cooling aloft) */
  lapseRateCPerKm?: number;
  currentHourIso?: string;
}

export interface UnifiedDiabaticCollapseResult {
  iceNucleationActive: boolean;
  diabaticSnowLineDropM: number;
  /** Cumulative SWE (mm) needed to diabatically collapse the boundary layer to 0°C */
  sweFlipMm: number | null;
  /** Estimated minutes until rain->snow flip at current precipitation rate (`null` if N/A) */
  rainToSnowFlipMinutes: number | null;
  rainToSnowFlipIso: string | null;
}

function addMinutesToLocalOrUtcIso(isoStr: string, addMinutes: number): string {
  const safeMin = Math.max(0, Math.round(addMinutes));
  const hasExplicitTz = /(?:Z|[+-]\d{2}:\d{2})$/i.test(isoStr);
  if (hasExplicitTz) {
    const baseMs = Date.parse(isoStr);
    if (Number.isFinite(baseMs)) {
      return new Date(baseMs + safeMin * 60_000).toISOString();
    }
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(isoStr);
  if (m) {
    const utcFakeMs = Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5])
    );
    const shifted = new Date(utcFakeMs + safeMin * 60_000);
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(shifted.getUTCDate()).padStart(2, "0");
    const hh = String(shifted.getUTCHours()).padStart(2, "0");
    const mi = String(shifted.getUTCMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
  }
  return isoStr;
}

/**
 * Single closed-form `L_v + L_f` energy-conservation solver for diabatic isothermal `0°C`
 * snow-line collapse (eliminates double `heavyDiabaticDropM` subtraction).
 * Gated strictly by cloud-top ice nucleation (`T_700 <= -8°C` or `T_850 <= -1.5°C`) and warm-nose cap.
 */
export function solveUnifiedDiabaticCollapse(
  input: UnifiedDiabaticCollapseInput
): UnifiedDiabaticCollapseResult {
  const {
    surfaceTempC,
    wetBulbC,
    dewPointC,
    precipMmHr,
    temp850C = null,
    temp700C = null,
    warmNoseMaxC = null,
    lapseRateCPerKm = 6.2,
    currentHourIso
  } = input;

  // Ice nucleation gate: warm tropical/autumn rain without ice crystals aloft CANNOT collapse by melting!
  const iceNucleationActive =
    (temp700C !== null && Number.isFinite(temp700C) && temp700C <= -8.0) ||
    (temp850C !== null && Number.isFinite(temp850C) && temp850C <= -1.5) ||
    wetBulbC <= 1.2;

  const safePrecip = Math.max(0, Number.isFinite(precipMmHr) ? precipMmHr : 0);
  if (!iceNucleationActive || safePrecip < 0.8) {
    return {
      iceNucleationActive,
      diabaticSnowLineDropM: 0,
      sweFlipMm: null,
      rainToSnowFlipMinutes: null,
      rainToSnowFlipIso: null
    };
  }

  // Deep elevated warm nose (> +3.5°C) resists isothermal collapse
  const warmNoseFactor =
    warmNoseMaxC !== null && Number.isFinite(warmNoseMaxC) && warmNoseMaxC > 1.5
      ? clamp(1 - (warmNoseMaxC - 1.5) / 3.0, 0.15, 1.0)
      : 1.0;

  // Fraction of falling mass evaporating into sub-saturated layer (scaled by dew-point depression)
  const dewDepressionC = clamp(surfaceTempC - dewPointC, 0, 8.0);
  const evapMassFraction = clamp(dewDepressionC * 0.028, 0, 0.18);

  // Effective latent energy absorbed per kg of falling precipitation (`L_f + f_evap * L_v`)
  const effectiveLatentJKg =
    LATENT_HEAT_FUSION_J_KG + evapMassFraction * LATENT_HEAT_VAPORIZATION_J_KG;

  // Depth of melting boundary layer (`H_layer ~ 300..900 m`)
  const safeLapse = clamp(lapseRateCPerKm, 4.2, 8.5);
  const meltingLayerDepthM = clamp((Math.max(0.5, wetBulbC) / safeLapse) * 1000, 320, 950);

  // Closed-form layer cooling `ΔT_diabatic = (P_kg_m2 * L_eff) / (rho * c_p * H_layer)`
  // Note: 1 mm precipitation == 1 kg/m² liquid water equivalent!
  const columnHeatCapJm2K = RHO_AIR_KG_M3 * CP_AIR_J_KG_K * meltingLayerDepthM;
  const rawCoolingC = (safePrecip * effectiveLatentJKg) / columnHeatCapJm2K;
  // Apply elevated warm-nose damping AFTER saturation clamp so a deep +4.5°C warm nose
  // genuinely limits surface isothermal collapse even during heavy rainfall rates!
  const clampedCoolingC = clamp(rawCoolingC, 0, 2.6) * warmNoseFactor;

  const diabaticSnowLineDropM = Math.round(
    clamp((clampedCoolingC / safeLapse) * 1000, 0, 420)
  );

  // Compute `sweFlipMm` & `rainToSnowFlipMinutes` when surface is currently above snow threshold (`0.4 < Tw <= 3.6°C`)
  let sweFlipMm: number | null = null;
  let rainToSnowFlipMinutes: number | null = null;
  let rainToSnowFlipIso: string | null = null;

  if (wetBulbC > 0.4 && wetBulbC <= 3.8 && warmNoseFactor >= 0.4) {
    const neededTempDropC = wetBulbC - 0.35;
    const rawSweFlipMm =
      (columnHeatCapJm2K * neededTempDropC) / (effectiveLatentJKg * warmNoseFactor);
    sweFlipMm = Number(clamp(rawSweFlipMm, 0.5, 45).toFixed(1));

    const flipMin = Math.round((sweFlipMm / safePrecip) * 60);
    if (flipMin >= 5 && flipMin <= 180) {
      rainToSnowFlipMinutes = flipMin;
      if (currentHourIso) {
        rainToSnowFlipIso = addMinutesToLocalOrUtcIso(currentHourIso, flipMin);
      }
    }
  }

  return {
    iceNucleationActive,
    diabaticSnowLineDropM,
    sweFlipMm,
    rainToSnowFlipMinutes,
    rainToSnowFlipIso
  };
}

// ============================================================================
// 4. SNOWPACK LATENT CONDENSATION / SUBLIMATION ENERGY BUDGET (`L_v = 7.5 × L_f`)
// ============================================================================

export interface SnowpackLatentFluxResult {
  vaporPressureHpa: number;
  vaporGradientHpa: number;
  /** Latent heat flux into snowpack in `W/m²` (≡ `Wh/m²` per hour): `+` condensation melt (humid Lodos), `-` sublimation cooling (dry cold air) */
  latentHeatFluxWm2: number;
  regime: "CONDENSATION_MELT" | "SUBLIMATION_COOLING" | "NEUTRAL";
}

/**
 * Computes turbulent latent heat flux onto a `0°C` snowpack from vapor pressure gradient
 * `(e_air - 6.112 hPa)` using bulk aerodynamic exchange (`L_v = 7.485 × L_f`):
 *  - Humid Lodos (`e_air > 6.112 hPa`): condensation releases `2500 kJ/kg` → strong rapid snowmelt (`+W/m²`).
 *  - Dry cold air (`e_air < 6.112 hPa`): snow sublimates absorbing `L_v + L_f` → cooling preserves snowpack (`-W/m²`).
 */
export function computeSnowpackLatentFluxWh(params: {
  temp2mC: number;
  rhPct: number;
  windSpeedKmh: number;
}): SnowpackLatentFluxResult {
  const { temp2mC, rhPct, windSpeedKmh } = params;
  const safeRh = clamp(rhPct, 5, 100);
  const windMs = clamp(windSpeedKmh / 3.6, 0.5, 35);

  const esAirHpa = 6.112 * Math.exp((17.67 * temp2mC) / (temp2mC + 243.5));
  const eAirHpa = esAirHpa * (safeRh / 100);
  const vaporGradientHpa = eAirHpa - E_ICE_0C_HPA;

  // Bulk aerodynamic latent heat transfer coefficient (~1.75 × (0.622 / P) * rho * L_v * C_e * u)
  // Physically ~ 3.4 * windMs * (e_air - 6.112) W/m² for standard 2m anemometer over snow
  const rawFluxWm2 = 3.4 * Math.pow(windMs, 0.85) * vaporGradientHpa;
  // Sublimation uses L_s = L_v + L_f (~1.13× L_v) when vaporGradientHpa < 0
  const scaledFluxWm2 =
    vaporGradientHpa < 0 ? rawFluxWm2 * (1 + 1 / LATENT_LV_OVER_LF_RATIO) : rawFluxWm2;
  const latentHeatFluxWm2 = Number(clamp(scaledFluxWm2, -65, 145).toFixed(1));

  const regime: SnowpackLatentFluxResult["regime"] =
    latentHeatFluxWm2 >= 3
      ? "CONDENSATION_MELT"
      : latentHeatFluxWm2 <= -3
        ? "SUBLIMATION_COOLING"
        : "NEUTRAL";

  return {
    vaporPressureHpa: Number(eAirHpa.toFixed(2)),
    vaporGradientHpa: Number(vaporGradientHpa.toFixed(2)),
    latentHeatFluxWm2,
    regime
  };
}
