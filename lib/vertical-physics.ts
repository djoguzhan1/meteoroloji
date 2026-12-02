/**
 * ATMOS v5.0 — Live 9-Point Bursa Micro-Stencil, Live Marmara SST, 3D Uludağ Physics & DWD ICON Native Grid Adapter
 * File: lib/vertical-physics.ts
 *
 * Solves NWP grid-orography blurring over Bursa (100-200m plain adjacent to 2,543m Uludağ):
 *  1. Live 9-Point Bursa Spatial Stencil Fetcher (`fetchBursa9PointStencil` across 168 hours!):
 *     Merkez, Nilüfer, Mudanya Marine, Uludağ Slope/Peak, Yıldırım/Kestel, Karacabey West Corridor,
 *     Gemlik Bay, Orhaneli Windward South Slope
 *  2. Live Marmara Sea Surface Temperature (`fetchMarmaraLiveSst` via Open-Meteo Marine API)
 *  3. 1000-700 hPa 3D Vertical Column Physics across ALL 168 forecast hours:
 *     - Mountain Froude Number Fr = U_perp / (N * H_uludag)
 *     - Lodos SW Foehn dry-adiabatic lee warming & sub-cloud virga evaporation
 *     - Blocked Ova radiative cold-pool / temperature inversion profile interpolation
 *     - Poyraz/Karayel Marmara Sea-Effect (DEK) + Uludağ upslope orographic precip multiplier
 *  4. 30 November 2026 DWD ICON Native Grid migration & missing `visibility` physical diagnosis
 */

import { ATMOS_HTTP_USER_AGENT } from './bursa-mesh';

export interface StencilNode {
  key:
    | 'center_osmangazi'
    | 'nilufer_west'
    | 'mudanya_sea'
    | 'uludag_north_slope'
    | 'uludag_summit'
    | 'kestel_east'
    | 'karacabey_inflow'
    | 'gemlik_bay'
    | 'orhaneli_windward_south';
  label: string;
  lat: number;
  lon: number;
  elevationM: number;
  role: 'target' | 'marine_upwind' | 'orographic_wall' | 'foehn_windward' | 'corridor';
}

export const BURSA_9POINT_STENCIL: readonly StencilNode[] = [
  {
    key: 'center_osmangazi',
    label: 'Bursa Osmangazi Merkez',
    lat: 40.1885,
    lon: 29.0610,
    elevationM: 155,
    role: 'target',
  },
  {
    key: 'nilufer_west',
    label: 'Nilüfer / Görükle Ova',
    lat: 40.2286,
    lon: 28.8585,
    elevationM: 105,
    role: 'corridor',
  },
  {
    key: 'mudanya_sea',
    label: 'Mudanya Marmara Kıyısı',
    lat: 40.3686,
    lon: 28.9017,
    elevationM: 12,
    role: 'marine_upwind',
  },
  {
    key: 'uludag_north_slope',
    label: 'Uludağ Kuzey Yamaç',
    lat: 40.1380,
    lon: 29.1080,
    elevationM: 1120,
    role: 'orographic_wall',
  },
  {
    key: 'uludag_summit',
    label: 'Uludağ Zirve Sırtı',
    lat: 40.1075,
    lon: 29.1292,
    elevationM: 1877,
    role: 'orographic_wall',
  },
  {
    key: 'kestel_east',
    label: 'Yıldırım / Kestel Etek',
    lat: 40.1861,
    lon: 29.2106,
    elevationM: 230,
    role: 'corridor',
  },
  {
    key: 'karacabey_inflow',
    label: 'Karacabey Batı Boğazı',
    lat: 40.2185,
    lon: 28.3614,
    elevationM: 25,
    role: 'corridor',
  },
  {
    key: 'gemlik_bay',
    label: 'Gemlik Körfezi',
    lat: 40.4312,
    lon: 29.1536,
    elevationM: 10,
    role: 'marine_upwind',
  },
  {
    key: 'orhaneli_windward_south',
    label: 'Orhaneli (Uludağ Güney Rüzgar-Üstü)',
    lat: 39.8967,
    lon: 28.9925,
    elevationM: 522,
    role: 'foehn_windward',
  },
] as const;

export interface BursaStencilHourSlice {
  windwardSouthRh850Pct: number | null;
  marineUpwindPrecipMmHr: number;
  uludagSlopePrecipMmHr: number;
  spatialNeighborhoodMm: number[];
  mudanyaTemp2mC: number | null;
  orhaneliTemp2mC: number | null;
}

export interface MarmaraSstBundle {
  currentSstC: number;
  hourlySstByUtc: Map<string, number>;
}

let cachedMarmaraSst: { expiresAtMs: number; value: MarmaraSstBundle } | null = null;
let cachedBursaStencil: { expiresAtMs: number; value: Map<string, BursaStencilHourSlice> } | null = null;

/**
 * Fetches live & 168-hour forecast Marmara Sea Surface Temperature off Mudanya/Gemlik (40.42°N, 28.90°E)
 * so winter Sea-Effect Snow/Rain (DEK: SST - T850 >= 11.5°C) and summer sea-breeze cooling use REAL SST!
 */
export async function fetchMarmaraLiveSst(timeoutMs = 4200): Promise<MarmaraSstBundle | null> {
  const nowMs = Date.now();
  if (cachedMarmaraSst && cachedMarmaraSst.expiresAtMs > nowMs) {
    return cachedMarmaraSst.value;
  }
  try {
    const url =
      'https://marine-api.open-meteo.com/v1/marine?latitude=40.42&longitude=28.90' +
      '&current=sea_surface_temperature&hourly=sea_surface_temperature&forecast_days=8&timezone=GMT';
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': ATMOS_HTTP_USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      current?: { sea_surface_temperature?: number };
      hourly?: { time?: string[]; sea_surface_temperature?: Array<number | null> };
    };
    const hourlySstByUtc = new Map<string, number>();
    const times = json.hourly?.time ?? [];
    const vals = json.hourly?.sea_surface_temperature ?? [];
    let fallbackSst: number | null =
      typeof json.current?.sea_surface_temperature === 'number'
        ? json.current.sea_surface_temperature
        : null;

    for (let i = 0; i < times.length; i++) {
      const v = vals[i];
      if (typeof v === 'number' && Number.isFinite(v)) {
        hourlySstByUtc.set(String(times[i]).slice(0, 16), v);
        if (fallbackSst === null) fallbackSst = v;
      }
    }
    if (fallbackSst === null) return null;

    const bundle: MarmaraSstBundle = {
      currentSstC: Number(fallbackSst.toFixed(2)),
      hourlySstByUtc,
    };
    cachedMarmaraSst = { expiresAtMs: nowMs + 60 * 60 * 1000, value: bundle };
    return bundle;
  } catch {
    return null;
  }
}

/**
 * Fetches the 168-hour 9-Point Bursa Spatial Stencil in ONE batched Open-Meteo call,
 * activating live Uludağ windward Orhaneli RH850, Mudanya/Gemlik marine rain inflow,
 * Uludağ slope precipitation enhancement, and 9-point spatial neighborhood PM-QM!
 */
export async function fetchBursa9PointStencil(
  timeoutMs = 5500,
): Promise<Map<string, BursaStencilHourSlice>> {
  const nowMs = Date.now();
  if (cachedBursaStencil && cachedBursaStencil.expiresAtMs > nowMs) {
    return cachedBursaStencil.value;
  }

  const out = new Map<string, BursaStencilHourSlice>();
  try {
    const coords = buildBursaStencilQueryCoords();
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${coords.latitude}&longitude=${coords.longitude}` +
      `&elevation=${coords.elevation}&hourly=temperature_2m,precipitation,relative_humidity_850hPa` +
      `&forecast_days=8&timezone=GMT`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': ATMOS_HTTP_USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return out;

    const arr = (await res.json()) as Array<{
      hourly?: {
        time?: string[];
        temperature_2m?: Array<number | null>;
        precipitation?: Array<number | null>;
        relative_humidity_850hPa?: Array<number | null>;
      };
    }>;
    if (!Array.isArray(arr) || arr.length < 9) return out;

    const times = arr[0]?.hourly?.time ?? [];
    for (let i = 0; i < times.length; i++) {
      const uKey = String(times[i]).slice(0, 16);
      const spatialNeighborhoodMm: number[] = [];
      for (let n = 0; n < 9; n++) {
        const p = arr[n]?.hourly?.precipitation?.[i];
        if (typeof p === 'number' && Number.isFinite(p)) {
          spatialNeighborhoodMm.push(Math.max(0, p));
        }
      }

      const mudanyaP = Math.max(0, Number(arr[2]?.hourly?.precipitation?.[i] ?? 0));
      const gemlikP = Math.max(0, Number(arr[7]?.hourly?.precipitation?.[i] ?? 0));
      const slopeP = Math.max(0, Number(arr[3]?.hourly?.precipitation?.[i] ?? 0));
      const orhRh850 = arr[8]?.hourly?.relative_humidity_850hPa?.[i];
      const mudT = arr[2]?.hourly?.temperature_2m?.[i];
      const orhT = arr[8]?.hourly?.temperature_2m?.[i];

      out.set(uKey, {
        windwardSouthRh850Pct:
          typeof orhRh850 === 'number' && Number.isFinite(orhRh850) ? orhRh850 : null,
        marineUpwindPrecipMmHr: Math.max(mudanyaP, gemlikP),
        uludagSlopePrecipMmHr: slopeP,
        spatialNeighborhoodMm,
        mudanyaTemp2mC: typeof mudT === 'number' && Number.isFinite(mudT) ? mudT : null,
        orhaneliTemp2mC: typeof orhT === 'number' && Number.isFinite(orhT) ? orhT : null,
      });
    }

    if (out.size > 0) {
      cachedBursaStencil = { expiresAtMs: nowMs + 10 * 60 * 1000, value: out };
    }
  } catch {
    // Non-fatal fallback
  }
  return out;
}

export interface PressureLevelSlice {
  pressureHpa: 1000 | 975 | 950 | 925 | 850 | 700;
  geopotentialHeightM: number;
  tempC: number;
  relHumidityPct: number;
  windSpeedKt: number;
  windDirDeg: number;
}

export interface VerticalColumnInput {
  targetElevationM: number;
  rawModelTemp2mC: number;
  rawModelDew2mC: number;
  rawModelPrecipMmHr: number;
  rawModelVisibilityM?: number | null;
  cloudCoverLowPct: number;
  shortwaveRadiationWm2: number;
  isNight: boolean;
  marmaraSstC?: number;
  windwardSouthRh850Pct?: number;
  marineUpwindPrecipMmHr?: number;
  uludagSlopePrecipMmHr?: number;
  levels: PressureLevelSlice[];
}

export interface VerticalPhysicsAdjustment {
  correctedTemp2mC: number;
  tempDeltaC: number;
  correctedPrecipMmHr: number;
  precipMultiplier: number;
  virgaEvaporatedMmHr: number;
  diagnosedVisibilityM: number;
  froudeNumber: number;
  bruntVaisalaFreqS1: number;
  liftingCondensationLevelM: number;
  activeMechanism:
    | 'LODOS_DRY_FOEHN'
    | 'RADIATIVE_COLD_POOL_INVERSION'
    | 'POYRAZ_UPSLOPE_ENHANCEMENT'
    | 'MARMARA_SEA_EFFECT_DEK'
    | 'STANDARD_PROFILE';
}

const G0 = 9.80665;
const R_CP = 0.2857;
const ULUDAG_BARRIER_HEIGHT_M = 2200;
const ULUDAG_SOUTH_NORMAL_DEG = 210;
const ULUDAG_NORTH_NORMAL_DEG = 30;

export function computePotentialTempK(tempC: number, pressureHpa: number): number {
  const tempK = tempC + 273.15;
  return tempK * (1000 / Math.max(100, pressureHpa)) ** R_CP;
}

export function buildBursaStencilQueryCoords(): {
  latitude: string;
  longitude: string;
  elevation: string;
} {
  return {
    latitude: BURSA_9POINT_STENCIL.map((n) => n.lat.toFixed(4)).join(','),
    longitude: BURSA_9POINT_STENCIL.map((n) => n.lon.toFixed(4)).join(','),
    elevation: BURSA_9POINT_STENCIL.map((n) => Math.round(n.elevationM)).join(','),
  };
}

export function diagnosePhysicalVisibilityM(params: {
  rawVisibilityM?: number | null;
  temp2mC: number;
  dewPoint2mC: number;
  cloudCoverLowPct: number;
  precipMmHr: number;
  isSnow?: boolean;
  windSpeedKt?: number;
}): number {
  if (
    typeof params.rawVisibilityM === 'number' &&
    Number.isFinite(params.rawVisibilityM) &&
    params.rawVisibilityM > 0
  ) {
    return Math.round(Math.max(50, Math.min(50000, params.rawVisibilityM)));
  }

  const dewDepressionC = Math.max(0, params.temp2mC - params.dewPoint2mC);
  const windKt = params.windSpeedKt ?? 5;
  let visKm = 28.0;

  if (dewDepressionC <= 0.4 && windKt <= 6) {
    visKm = 0.35 + 1.1 * dewDepressionC;
  } else if (dewDepressionC <= 1.2 && windKt <= 8) {
    visKm = 1.8 + 3.2 * (dewDepressionC - 0.4);
  } else if (dewDepressionC <= 2.5 && params.cloudCoverLowPct >= 75) {
    visKm = 5.5 + 3.0 * (dewDepressionC - 1.2);
  } else {
    visKm = Math.min(35, 10 + 4.5 * dewDepressionC);
  }

  if (params.precipMmHr > 0.05) {
    const precipVisKm = params.isSnow
      ? 3.2 * params.precipMmHr ** -0.68
      : 14.5 * params.precipMmHr ** -0.52;
    visKm = Math.min(visKm, Math.max(0.15, precipVisKm));
  }

  return Math.round(Math.max(100, Math.min(40000, visKm * 1000)));
}

function projectWindAlongAzimuthMs(windSpeedKt: number, windDirDeg: number, targetFromDeg: number): number {
  const windMs = windSpeedKt * 0.514444;
  const diffRad = (((windDirDeg - targetFromDeg) * Math.PI) / 180);
  return windMs * Math.cos(diffRad);
}

export function solveVerticalColumnPhysics(input: VerticalColumnInput): VerticalPhysicsAdjustment {
  const sortedLevels = [...input.levels].sort((a, b) => b.pressureHpa - a.pressureHpa);
  const lvl1000 = sortedLevels.find((l) => l.pressureHpa === 1000) ?? sortedLevels[0];
  const lvl925 = sortedLevels.find((l) => l.pressureHpa === 925) ?? sortedLevels[Math.min(2, sortedLevels.length - 1)];
  const lvl850 = sortedLevels.find((l) => l.pressureHpa === 850) ?? sortedLevels[Math.max(0, sortedLevels.length - 2)];
  const lvl700 = sortedLevels.find((l) => l.pressureHpa === 700) ?? sortedLevels[sortedLevels.length - 1];

  const surfaceSpreadC = Math.max(0, input.rawModelTemp2mC - input.rawModelDew2mC);
  const lclHeightAglM = 125 * surfaceSpreadC;

  let bruntVaisala = 0.011;
  if (lvl1000 && lvl850 && lvl850.geopotentialHeightM > lvl1000.geopotentialHeightM + 200) {
    const thetaLow = computePotentialTempK(lvl1000.tempC, lvl1000.pressureHpa);
    const thetaHigh = computePotentialTempK(lvl850.tempC, lvl850.pressureHpa);
    const dz = lvl850.geopotentialHeightM - lvl1000.geopotentialHeightM;
    const dThetaDz = Math.max(1e-4, (thetaHigh - thetaLow) / dz);
    const meanTheta = 0.5 * (thetaLow + thetaHigh);
    bruntVaisala = Math.sqrt((G0 / meanTheta) * dThetaDz);
  }

  const uSouthCrossMs = lvl850
    ? projectWindAlongAzimuthMs(lvl850.windSpeedKt, lvl850.windDirDeg, ULUDAG_SOUTH_NORMAL_DEG)
    : 0;
  const uNorthCrossMs = lvl925
    ? projectWindAlongAzimuthMs(lvl925.windSpeedKt, lvl925.windDirDeg, ULUDAG_NORTH_NORMAL_DEG)
    : 0;

  const crossSpeedMs = Math.max(0, uSouthCrossMs, uNorthCrossMs);
  const froudeNumber = crossSpeedMs / Math.max(1.5, bruntVaisala * ULUDAG_BARRIER_HEIGHT_M);

  let tempDeltaC = 0;
  let precipMultiplier = 1.0;
  let virgaEvaporatedMmHr = 0;
  let activeMechanism: VerticalPhysicsAdjustment['activeMechanism'] = 'STANDARD_PROFILE';

  if (uSouthCrossMs >= 7.5 && froudeNumber >= 0.42 && input.targetElevationM <= 550) {
    activeMechanism = 'LODOS_DRY_FOEHN';
    const windwardRh = input.windwardSouthRh850Pct ?? Math.min(95, (lvl850?.relHumidityPct ?? 65) + 18);
    const leeRh = lvl925?.relHumidityPct ?? 50;
    const crossCrestDrying = Math.max(0, (windwardRh - leeRh) / 100);

    const momentumFactor = Math.min(1.0, (uSouthCrossMs - 6.0) / 12.0);
    const foehnGainC = (0.85 + 2.35 * crossCrestDrying) * momentumFactor * Math.min(1.2, froudeNumber / 0.65);
    tempDeltaC = Math.min(3.4, Math.max(0.3, foehnGainC));

    if (input.rawModelPrecipMmHr > 0 && lclHeightAglM >= 850) {
      const subCloudDryness = Math.max(0, (lclHeightAglM - 750) / 1400);
      const evapCapacityMmHr = 0.55 * subCloudDryness * (1 + 0.4 * momentumFactor);
      virgaEvaporatedMmHr = Math.min(input.rawModelPrecipMmHr, evapCapacityMmHr);
      const surviving = Math.max(0, input.rawModelPrecipMmHr - virgaEvaporatedMmHr);
      precipMultiplier = input.rawModelPrecipMmHr > 0 ? surviving / input.rawModelPrecipMmHr : 0;
    }
  } else if (
    lvl1000 &&
    lvl925 &&
    lvl925.tempC > lvl1000.tempC + 0.4 &&
    crossSpeedMs < 5.0 &&
    input.targetElevationM <= 320 &&
    (input.isNight || input.shortwaveRadiationWm2 < 140)
  ) {
    activeMechanism = 'RADIATIVE_COLD_POOL_INVERSION';
    const invJumpC = lvl925.tempC - lvl1000.tempC;
    const elevAboveFloorM = Math.max(0, input.targetElevationM - 95);
    const coldPoolDepthM = 240;
    const poolFactor = Math.max(0, 1 - elevAboveFloorM / coldPoolDepthM);
    tempDeltaC = -Math.min(2.2, (0.45 + 0.35 * invJumpC) * poolFactor);
  } else {
    const sstC = input.marmaraSstC ?? 13.5;
    const deltaSst850C = lvl850 ? sstC - lvl850.tempC : 8;
    const lowRh = lvl925?.relHumidityPct ?? 75;
    const rawWind925Dir = lvl925?.windDirDeg ?? lvl850?.windDirDeg ?? null;
    const normWind925Dir =
      rawWind925Dir !== null && Number.isFinite(rawWind925Dir)
        ? ((rawWind925Dir % 360) + 360) % 360
        : null;
    const rawWind850Dir = lvl850?.windDirDeg ?? normWind925Dir;
    const normWind850Dir =
      rawWind850Dir !== null && Number.isFinite(rawWind850Dir)
        ? ((rawWind850Dir % 360) + 360) % 360
        : null;
    const wind925SpeedMs = lvl925
      ? Math.max(0, lvl925.windSpeedKt * 0.514444)
      : lvl850
        ? Math.max(0, lvl850.windSpeedKt * 0.514444)
        : 0;

    // Genuine open-Marmara maritime fetch corridor for Bursa (295°..355°, west of Armutlu Peninsula).
    // Evaluated directly on wind925SpeedMs (not ULUDAG_NORTH_NORMAL_DEG=30° cosine) so 295°–320° Karayel
    // storms (e.g. Jan 2022 320°, Feb 2025 315°) are preserved while overland ENE/NE (0°..80°) never trigger DEK.
    const isOpenMarmara925 =
      normWind925Dir !== null && normWind925Dir >= 295 && normWind925Dir <= 355;
    const isSteeredFromOverlandEne =
      normWind850Dir !== null && normWind850Dir >= 25 && normWind850Dir <= 125;

    if (
      isOpenMarmara925 &&
      !isSteeredFromOverlandEne &&
      wind925SpeedMs >= 5.5 &&
      deltaSst850C >= 12.5 &&
      lowRh >= 75
    ) {
      activeMechanism = 'MARMARA_SEA_EFFECT_DEK';
      const dekInstabilityBoost = 1.0 + Math.min(0.32, 0.045 * (deltaSst850C - 12.0));
      const marineAndSlopeRef = Math.max(
        input.uludagSlopePrecipMmHr ?? 0,
        input.marineUpwindPrecipMmHr ?? 0,
      );
      const slopeRatio =
        marineAndSlopeRef > input.rawModelPrecipMmHr && input.rawModelPrecipMmHr > 0.1
          ? Math.min(
              1.15,
              Math.max(
                1.0,
                (0.78 * input.rawModelPrecipMmHr + 0.22 * marineAndSlopeRef) /
                  input.rawModelPrecipMmHr,
              ),
            )
          : 1.0;
      precipMultiplier = Math.min(1.42, dekInstabilityBoost * slopeRatio);
      tempDeltaC = -0.35;
    } else if (uNorthCrossMs >= 4.5 && lowRh >= 80 && (lvl700?.relHumidityPct ?? 60) >= 68) {
      activeMechanism = 'POYRAZ_UPSLOPE_ENHANCEMENT';
      const upslopeBoost = 1.0 + Math.min(0.22, 0.018 * (uNorthCrossMs - 4.0));
      precipMultiplier = upslopeBoost;
      tempDeltaC = -0.15;
    }
  }

  const correctedTemp2mC = input.rawModelTemp2mC + tempDeltaC;
  const correctedPrecipMmHr = Math.max(
    0,
    input.rawModelPrecipMmHr * precipMultiplier -
      (activeMechanism === 'LODOS_DRY_FOEHN' ? 0 : virgaEvaporatedMmHr),
  );

  const finalPrecipMmHr = correctedPrecipMmHr < 0.06 ? 0 : correctedPrecipMmHr;

  const diagnosedVisibilityM = diagnosePhysicalVisibilityM({
    rawVisibilityM: input.rawModelVisibilityM,
    temp2mC: correctedTemp2mC,
    dewPoint2mC: Math.min(correctedTemp2mC, input.rawModelDew2mC),
    cloudCoverLowPct: input.cloudCoverLowPct,
    precipMmHr: finalPrecipMmHr,
    isSnow: correctedTemp2mC <= 1.2,
    windSpeedKt: lvl1000?.windSpeedKt ?? 5,
  });

  return {
    correctedTemp2mC: Number(correctedTemp2mC.toFixed(2)),
    tempDeltaC: Number(tempDeltaC.toFixed(2)),
    correctedPrecipMmHr: Number(finalPrecipMmHr.toFixed(2)),
    precipMultiplier: Number(precipMultiplier.toFixed(3)),
    virgaEvaporatedMmHr: Number(virgaEvaporatedMmHr.toFixed(2)),
    diagnosedVisibilityM,
    froudeNumber: Number(froudeNumber.toFixed(3)),
    bruntVaisalaFreqS1: Number(bruntVaisala.toFixed(4)),
    liftingCondensationLevelM: Math.round(lclHeightAglM),
    activeMechanism,
  };
}
