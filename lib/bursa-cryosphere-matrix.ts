/**
 * ATMOS CRYOSPHERE v6.2 — Faz K4: Official 22-Point Bursa Matrix Builder
 * (`lib/bursa-cryosphere-matrix.ts`)
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports (safe for Server & Client bundles, `RED-05` compliant).
 * ZERO mutations to the 11 SHA-256 frozen Bursa files (`lib/provinces/bursa-vault-guard.ts`).
 *
 * Synthesizes all 22 official Bursa Cryosphere points (17 districts + Uludağ 1850 m +
 * Çekirge 550 m + 3 approved winter highway passes: Mezitler D200, Domaniç Geçidi,
 * Dürdane/Gemlik Geçidi) from:
 *  - 16-node 2D Bursa Microgrid (`ICON-EU 7km + ECMWF IFS 9km`)
 *  - 2×2 Zoom-7 2D Bursa Radar (`points22`)
 *  - Live Bursa 19-station MGM mesh (`bursaMesh.stations`)
 *  - Dual-Sea Ray-Cast DEK + Uludağ Seeder-Feeder (honoring Decision 1A & RED-01 basin gates)
 *  - Target `hourly` timeline fallback with exact SSOT parity on the queried target row.
 */

import { haversineKm, type QcStationObservation } from "./bursa-mesh";
import {
  evaluateBursaDualSeaDekAndSeederFeeder,
  type BursaDekIntensityTier
} from "./bursa-cryosphere-physics";
import {
  BURSA_CRYOSPHERE_22_POINTS,
  computeStullWetBulbC
} from "./bursa-cryosphere-tomography";
import {
  sampleBursaMicrogrid2dAtPoint,
  type BursaMicrogrid2dPayload
} from "./bursa-microgrid-2d";
import type { Bursa2dRadarPointForecast } from "./bursa-radar-2d";
import { BURSA_DISTRICT_PROFILES } from "./provinces/bursa-district-engine";
import type {
  BursaCryosphereMatrixRow,
  HourlyPoint,
  PrecipPhase,
  RoadIcingRisk
} from "./weather-types";

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function rhFromDew(tempC: number, dewC: number): number {
  const es = Math.exp((17.625 * tempC) / (243.04 + tempC));
  const e = Math.exp((17.625 * dewC) / (243.04 + dewC));
  if (!Number.isFinite(es) || es <= 0) return 80;
  return clamp((e / es) * 100, 10, 100);
}

function snowFractionFromTw(twC: number): number {
  if (twC <= 0.15) return 1.0;
  if (twC <= 1.55) return clamp(1 - (twC - 0.15) / 1.4, 0, 1);
  return 0;
}

function slrFromTw(twC: number): number {
  if (twC <= -4) return 15;
  if (twC <= -1.5) return 12.5;
  if (twC <= 0.2) return 10.5;
  return 8.0;
}

function phaseFromTwAndPrecip(twC: number, precipMmHr: number): PrecipPhase {
  if (precipMmHr < 0.05) return "none";
  if (twC <= 0.2) return "snow";
  if (twC <= 1.4) return "sleet";
  return "rain";
}

function icingRiskForPoint(tempC: number, wetBulbC: number, precipMmHr: number, snow72hCm: number): RoadIcingRisk {
  if (tempC <= -0.5 && (precipMmHr >= 0.08 || snow72hCm >= 1.0)) return "black_ice";
  if (tempC <= 0.5 && (precipMmHr >= 0.08 || snow72hCm >= 0.5)) return "high";
  if (wetBulbC <= 0.8 && (precipMmHr >= 0.05 || snow72hCm >= 0.2)) return "low";
  return "none";
}

export interface BuildBursa22MatrixInput {
  targetDistrictKey: string;
  targetElevationM: number;
  hourly: ReadonlyArray<HourlyPoint>;
  utcKeysByHour: ReadonlyArray<string>;
  microgrid: BursaMicrogrid2dPayload | null;
  radarPoints22?: ReadonlyMap<string, Bursa2dRadarPointForecast> | null;
  meshStations?: ReadonlyArray<QcStationObservation> | null;
  marmaraSstC: number | null;
  westBlackSeaSstC: number | null;
  wind850DirDeg: number;
  wind850SpeedKt: number;
  temp850C: number | null;
  temp700C: number | null;
  verticalVelocity700Ms: number | null;
  baselineSnowLineNowM: number;
}

/**
 * Builds the official 22-Point Bursa Cryosphere Matrix (`17 districts + Uludağ + Çekirge + 3 passes`).
 */
export function buildBursaCryosphere22Matrix(
  input: BuildBursa22MatrixInput
): BursaCryosphereMatrixRow[] {
  const {
    targetDistrictKey,
    targetElevationM,
    hourly,
    utcKeysByHour,
    microgrid,
    radarPoints22,
    meshStations = [],
    marmaraSstC,
    westBlackSeaSstC,
    wind850DirDeg,
    wind850SpeedKt,
    temp850C,
    temp700C,
    verticalVelocity700Ms,
    baselineSnowLineNowM
  } = input;

  const h0 = hourly[0];
  if (!h0) return [];

  const useMicrogrid = Boolean(
    microgrid && microgrid.nodes.length > 0 && microgrid.modelsUsed[0] !== "fallback"
  );
  const horizon72 = Math.min(72, hourly.length);

  return BURSA_CRYOSPHERE_22_POINTS.map((pt): BursaCryosphereMatrixRow => {
    const profile = BURSA_DISTRICT_PROFILES[pt.districtKey];
    const allowDek =
      pt.districtKey === "osmangazi" ||
      pt.districtKey === "uludag" ||
      pt.districtKey === "durdane-gemlik-gecidi" ||
      Boolean(profile?.waterBodies.includes("MARMARA_SEA"));

    const radarPt = radarPoints22?.get(pt.districtKey) ?? null;

    // 1. Live MGM station anchor if a fresh station sits right on this point (<= 12 km & |Δz| <= 200 m)
    let liveStationAnchor: QcStationObservation | null = null;
    if (meshStations && meshStations.length > 0) {
      let bestDist = Infinity;
      for (const st of meshStations) {
        if (st.tempC === null || !Number.isFinite(st.tempC) || st.ageMinutes > 90) continue;
        const dKm = haversineKm(pt.lat, pt.lon, st.station.lat, st.station.lon);
        const dzM = Math.abs(pt.elevationM - st.station.elevationM);
        if (dKm <= 12 && dzM <= 200 && dKm < bestDist) {
          bestDist = dKm;
          liveStationAnchor = st;
        }
      }
    }

    // 2. Dual-Sea Ray-Cast DEK & Uludağ Seeder-Feeder for this specific point
    const dekEval = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: pt.lat,
      lon: pt.lon,
      elevationM: pt.elevationM,
      subBasin: pt.subBasin,
      isUludagSummit: pt.districtKey === "uludag",
      allowDek,
      wind850DirDeg,
      wind850SpeedKt,
      temp850C,
      temp700C,
      marmaraSstC,
      westBlackSeaSstC,
      verticalVelocity700Ms,
      basePrecipMmHr: h0.precipitation
    });
    const dekTier: BursaDekIntensityTier = dekEval.dekTier;

    // Exact SSOT fast-path for the currently queried target point
    const isQueriedTarget =
      pt.districtKey === targetDistrictKey ||
      (targetDistrictKey === "bursa-merkez" && pt.districtKey === "osmangazi");

    if (isQueriedTarget) {
      let snow24 = 0;
      let snow72 = 0;
      let gnd72 = 0;
      for (let i = 0; i < horizon72; i++) {
        const hp = hourly[i];
        const aCm = Math.max(0, hp.airSnowCm ?? 0);
        const gCm = Math.max(0, hp.groundSnowCm ?? 0);
        if (i < 24) snow24 += aCm;
        snow72 += aCm;
        gnd72 += gCm;
      }
      return {
        id: pt.id,
        districtKey: pt.districtKey,
        nameTr: pt.nameTr,
        kind: pt.kind,
        subBasin: pt.subBasin,
        elevationM: pt.elevationM,
        ...(pt.highwayRouteTr ? { highwayRouteTr: pt.highwayRouteTr } : {}),
        tempNowC: Number(h0.temperature.toFixed(1)),
        wetBulbNowC: Number((h0.wetBulbC ?? computeStullWetBulbC(h0.temperature, h0.humidity)).toFixed(1)),
        precipNowMmHr: Number(h0.precipitation.toFixed(2)),
        radarDbzNow: radarPt?.currentDbz ?? 0,
        phaseNow: h0.precipPhase ?? "none",
        snow24hCm: Number(snow24.toFixed(1)),
        snow72hCm: Number(snow72.toFixed(1)),
        groundSnow72hCm: Number(gnd72.toFixed(1)),
        snowLineNowM: Math.round(h0.snowLineElevationM ?? baselineSnowLineNowM),
        roadIcingRisk: h0.icingRisk ?? "none",
        dekTier
      };
    }

    // 3. Evaluate 72h snow & current conditions for all other 21 Bursa points
    const dzFromTargetKm = (pt.elevationM - targetElevationM) / 1000;
    const oroBoost = clamp(
      1 + Math.max(-0.15, (pt.elevationM - 100) / 1800 * 0.42),
      0.85,
      1.5
    );
    const dekMult = temp850C !== null && temp850C <= -2.0 ? dekEval.combinedPrecipMultiplier : 1.0;

    let tempNowC = Number((h0.temperature - 6.0 * dzFromTargetKm).toFixed(1));
    let rhNow = clamp(Math.round(h0.humidity + dzFromTargetKm * 6), 25, 100);
    let precipNowMmHr = Number(Math.max(0, h0.precipitation * oroBoost).toFixed(2));

    const mgNow =
      useMicrogrid && utcKeysByHour[0]
        ? sampleBursaMicrogrid2dAtPoint({
            grid: microgrid,
            lat: pt.lat,
            lon: pt.lon,
            elevationM: pt.elevationM,
            subBasin: pt.subBasin,
            utcHourKey: utcKeysByHour[0]
          })
        : null;
    if (mgNow) {
      tempNowC = mgNow.temp2mC;
      rhNow = Math.round(rhFromDew(mgNow.temp2mC, mgNow.dewPoint2mC));
      precipNowMmHr = mgNow.precipMmHr;
    }
    if (liveStationAnchor && liveStationAnchor.tempC !== null) {
      const stationDzKm = (pt.elevationM - liveStationAnchor.station.elevationM) / 1000;
      tempNowC = Number((liveStationAnchor.tempC - 6.0 * stationDzKm).toFixed(1));
      if (liveStationAnchor.relHumidityPct !== null) {
        rhNow = clamp(Math.round(liveStationAnchor.relHumidityPct), 15, 100);
      }
      if (
        liveStationAnchor.precip1HrMm !== null &&
        (liveStationAnchor.precip1HrMm > 0 || !liveStationAnchor.isPrecipitating)
      ) {
        precipNowMmHr = Number(Math.max(0, liveStationAnchor.precip1HrMm).toFixed(2));
      }
    }
    if (radarPt && radarPt.currentRateMmHr > 0.08) {
      precipNowMmHr = Number((0.55 * radarPt.currentRateMmHr + 0.45 * precipNowMmHr).toFixed(2));
    }

    const wetBulbNowC = Number(computeStullWetBulbC(tempNowC, rhNow).toFixed(1));
    const phaseNow = phaseFromTwAndPrecip(wetBulbNowC, precipNowMmHr);

    let snow24 = 0;
    let snow72 = 0;
    let gnd72 = 0;
    for (let i = 0; i < horizon72; i++) {
      const hp = hourly[i];
      let tH = hp.temperature - 6.0 * dzFromTargetKm;
      let rhH = clamp(hp.humidity + dzFromTargetKm * 6, 25, 100);
      let pH = Math.max(0, hp.precipitation * oroBoost);

      if (useMicrogrid && utcKeysByHour[i]) {
        const mgH = sampleBursaMicrogrid2dAtPoint({
          grid: microgrid,
          lat: pt.lat,
          lon: pt.lon,
          elevationM: pt.elevationM,
          subBasin: pt.subBasin,
          utcHourKey: utcKeysByHour[i]
        });
        if (mgH) {
          tH = mgH.temp2mC;
          rhH = rhFromDew(mgH.temp2mC, mgH.dewPoint2mC);
          pH = mgH.precipMmHr;
        }
      }
      if (i < 3 && radarPt && radarPt.hourlyMeanMmHr[i] > 0.08) {
        pH = 0.5 * radarPt.hourlyMeanMmHr[i] + 0.5 * pH;
      }
      if (pH < 0.05) continue;

      const twH = computeStullWetBulbC(tH, rhH);
      const sFrac = snowFractionFromTw(twH);
      if (sFrac <= 0) continue;

      const effP = pH * (twH <= 0.5 ? dekMult : 1.0);
      const slr = slrFromTw(twH);
      const airCm = effP * sFrac * (slr / 10);
      const stickEff = twH <= -0.5 ? 0.92 : twH <= 0.4 ? 0.65 : twH <= 1.0 ? 0.25 : 0;
      const gndCm = airCm * stickEff;

      if (i < 24) snow24 += airCm;
      snow72 += airCm;
      gnd72 += gndCm;
    }

    const localSnowLineNowM = Math.max(
      0,
      Math.round(
        pt.elevationM + Math.max(0, wetBulbNowC - 0.5) * 155
      )
    );
    const snowLineNowM =
      wetBulbNowC <= 0.4
        ? Math.min(pt.elevationM, Math.round(baselineSnowLineNowM))
        : Math.round(0.5 * baselineSnowLineNowM + 0.5 * localSnowLineNowM);

    return {
      id: pt.id,
      districtKey: pt.districtKey,
      nameTr: pt.nameTr,
      kind: pt.kind,
      subBasin: pt.subBasin,
      elevationM: pt.elevationM,
      ...(pt.highwayRouteTr ? { highwayRouteTr: pt.highwayRouteTr } : {}),
      tempNowC,
      wetBulbNowC,
      precipNowMmHr,
      radarDbzNow: radarPt?.currentDbz ?? 0,
      phaseNow,
      snow24hCm: Number(snow24.toFixed(1)),
      snow72hCm: Number(snow72.toFixed(1)),
      groundSnow72hCm: Number(gnd72.toFixed(1)),
      snowLineNowM,
      roadIcingRisk: icingRiskForPoint(tempNowC, wetBulbNowC, precipNowMmHr, snow72),
      dekTier
    };
  });
}
