/**
 * ATMOS v5.0 — Wave 2A (ARC-03 / FİZİK-03): 80-Province 3D Anisotropic Topographic Cressman,
 * 55-Gap-District Nearest-Compatible Sub-Basin Resolver (`<= 42 km` edge + `|Δz|/120`),
 * True-Sea-Only Maritimity Index (`open_sea | inland_sea`), Center-Headline Station Quarantine
 * (`<= 0.05x`), Directional Orographic Barrier (Foehn vs. Moist Upslope), Venturi Channel,
 * Oke (1987) UHI Canopy & Exponential Sea-Breeze Solver
 * File: lib/provinces/engine/province-cressman.ts
 *
 * Pure TypeScript / ESM module — ZERO `node:*` imports.
 * Enforces an impenetrable province-boundary station firewall (`obs.provinceCode === spec.provinceCode`).
 */

import {
  dewPointMagnus,
  relativeHumidityFromDewPoint
} from "../../thermo-cape";
import type {
  DirectionalBarrierRule,
  ProvinceStationOverride,
  ProvinceZoneKind,
  SubBasinDefinition,
  TrProvinceCode,
  VenturiCorridorRule,
  WaterBodySpec
} from "../types";
import {
  angularDifferenceDeg,
  classifyStepBarrierFoehnVsUpslope,
  computeProvinceLiveVerticalProfile,
  computeSectorAlignmentCos,
  haversineDistanceKm,
  integrateProvinceVerticalDeltaC,
  type ProvinceBarrierAliasRule,
  type ProvinceBoundaryLayerState,
  type ProvinceEngineSpec,
  type ProvinceLiveStationObs,
  type ProvinceLiveVerticalProfile
} from "./province-vertical-profile";

export interface ProvinceTargetPoint {
  lat: number;
  lon: number;
  elevationM: number;
  subBasinId?: string;
  zone?: ProvinceZoneKind;
  urbanFraction?: number;
  isCoastal?: boolean;
  coastalDistanceKm?: number;
}

export interface ResolvedProvinceTargetMetadata extends Required<ProvinceTargetPoint> {
  /** Geodesic distance from `spec.primaryCenter` (km) */
  distFromPrimaryCenterKm: number;
  /** Physical sea-only maritimity index [0..1] at `spec.primaryCenter` (`open_sea | inland_sea` ONLY) */
  centerSeaMaritimityIndex: number;
  /** Physical sea-only maritimity index [0..1] at target point (`open_sea | inland_sea` ONLY) */
  targetSeaMaritimityIndex: number;
}

export interface ProvinceAmbientDrivers {
  localHour: number;
  month?: number; // 1..12
  isNight: boolean;
  cloudCoverPct: number;
  wind850DirDeg?: number | null;
  wind850SpeedKmh?: number | null;
  wind700DirDeg?: number | null;
  wind700SpeedKmh?: number | null;
  wind700Ms?: number | null;
  temp850C?: number | null;
  temp700C?: number | null;
  wind10mDirDeg?: number | null;
  wind10mSpeedKmh?: number | null;
  bruntVaisalaFreqS1?: number | null;
  liveWaterTempsByIdC?: Readonly<Record<string, number>>;
  hasSnowpack?: boolean;
}

export interface DirectionalBarrierEffect {
  activeBarrierIds: string[];
  activeRegime: "FOEHN_LEE" | "UPSLOPE_OROGRAPHIC" | "RAIN_SHADOW" | "NEUTRAL";
  froudeNumber: number;
  foehnTempDeltaC: number;
  foehnRhDeltaPct: number;
  precipMultiplier: number;
  foehnBlockedByColdWedge: boolean;
  isGenuineLeeFoehn: boolean;
  isUpslopeOrographic: boolean;
}

export interface VenturiCorridorEffect {
  activeCorridorIds: string[];
  speedMultiplier: number;
  gustMultiplier: number;
  alignmentCos2: number;
  suppressesNocturnalInversion: boolean;
}

export interface MicroclimateOffsetBreakdown {
  totalOffsetC: number;
  uhiNocturnalOffsetC: number;
  seaBreezeOffsetC: number;
  marineThermalModerationC: number;
}

export interface ProvinceStationContribution {
  stationId: string | number;
  stationName: string;
  provinceCode: TrProvinceCode;
  distanceKm: number;
  deltaElevM: number;
  rawTempC: number;
  transportedTempC: number;
  normalizedWeight: number;
  usedColdBasinUnbias: boolean;
}

export interface ProvinceTopographicSurfaceResult {
  provinceCode: TrProvinceCode;
  tempC: number;
  dewPointC: number | null;
  relHumidityPct: number | null;
  windSpeedKmh: number | null;
  windGustKmh: number | null;
  windDirDeg: number | null;
  pressureMslHpa: number | null;
  precip1hMm: number;
  snowDepthCm: number | null;
  isPrecipitatingNow: boolean;
  uncertaintyC: number;
  verticalState: ProvinceBoundaryLayerState;
  acceptedStationCount: number;
  rejectedCrossBorderCount: number;
  barrierEffect: DirectionalBarrierEffect;
  venturiEffect: VenturiCorridorEffect;
  microclimateOffset: MicroclimateOffsetBreakdown;
  contributions: ProvinceStationContribution[];
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function resolveDriverWind700Kmh(
  drivers: Pick<ProvinceAmbientDrivers, "wind700SpeedKmh" | "wind700Ms">
): number | null {
  if (isFiniteNum(drivers.wind700SpeedKmh)) return drivers.wind700SpeedKmh;
  if (isFiniteNum(drivers.wind700Ms)) return drivers.wind700Ms * 3.6;
  return null;
}

/**
 * Dual-scale normalizer for `coastalFrictionalConvergenceBoost`:
 * - Coastal provinces (`tr-07, 08, 48, 53, 61`, etc.) define additive boost ratios `0.06..0.34` -> `1.06..1.34`.
 * - Eastern/inland provinces (`tr-25, 36`, etc.) define multiplicative factors `1.08..1.22` -> `1.08..1.22`.
 */
export function normalizeCoastalConvergenceBoost(
  rawBoost: number | null | undefined
): number {
  const raw = isFiniteNum(rawBoost) ? rawBoost : 0;
  const multBoost = raw > 0 && raw < 0.8 ? 1.0 + raw : Math.max(1.0, raw);
  return multBoost;
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Returns `true` ONLY for genuine marine sea bodies (`open_sea` or `inland_sea`: Black Sea,
 * Sea of Marmara, Turkish Straits, Aegean Sea, Mediterranean Sea).
 * Strictly excludes freshwater lakes, dam reservoirs, and alkaline/soda lakes (`fresh_lake`,
 * `alkaline_lake`, `lake_fresh`, `lake_soda`, `dam_reservoir`, etc.).
 */
export function isTrueMarineWaterBody(
  wb: Pick<WaterBodySpec, "kind"> | { readonly kind?: string }
): boolean {
  return wb.kind === "open_sea" || wb.kind === "inland_sea";
}

/**
 * Geodesic distance (km) from `(lat, lon)` to the nearest boundary edge of a sub-basin
 * bounding box / polygon (`0` when `(lat, lon)` lies inside `[minLat..maxLat] x [minLon..maxLon]`).
 */
export function computeSubBasinEdgeDistanceKm(
  lat: number,
  lon: number,
  bbox: SubBasinDefinition["polygonOrBbox"]
): number {
  const clampedLat = clamp(lat, bbox.minLat, bbox.maxLat);
  const clampedLon = clamp(lon, bbox.minLon, bbox.maxLon);
  if (lat === clampedLat && lon === clampedLon) {
    return 0;
  }
  return haversineDistanceKm(lat, lon, clampedLat, clampedLon);
}

/**
 * Computes the physical marine maritimity index `m(r) in [0, 1]` at point `r`:
 *   m(r) = max_{w in open_sea | inland_sea} exp(-d_w(r) / L_coast(w)) * B_topo(r, w)
 *
 * Strictly zero (`0`) for all landlocked provinces and all inland freshwater, dam-reservoir,
 * and alkaline/soda water bodies (Keban, Atatürk, Karakaya, Ilısu, Hirfanlı, Beyşehir, Eğirdir,
 * Burdur, Salda, Tuz Gölü, Van Gölü, Çıldır, Hazar, Sapanca, etc.).
 */
export function computeProvinceSeaMaritimityIndex(
  spec: ProvinceEngineSpec,
  point: {
    lat: number;
    lon: number;
    elevationM: number;
    subBasinId?: string;
    explicitCoastalDistanceKm?: number;
  }
): number {
  const marineBodies = spec.waterBodies.filter(isTrueMarineWaterBody);
  if (marineBodies.length === 0) {
    return 0;
  }

  const coastPoints: Array<{ lat: number; lon: number }> = [
    ...spec.curatedSubLocations
      .filter((c) => c.role === "coast")
      .map((c) => ({ lat: c.lat, lon: c.lon })),
    ...spec.stencil9Points
      .filter((p) => p.role === "marine_upwind")
      .map((p) => ({ lat: p.lat, lon: p.lon }))
  ];
  if (spec.seaBreeze?.coastReferenceCoord) {
    coastPoints.push(spec.seaBreeze.coastReferenceCoord);
  }

  const primaryCenterBasin = spec.subBasins.find(
    (sb) => sb.id === spec.primaryCenter.subBasinId
  );
  if (
    primaryCenterBasin &&
    (primaryCenterBasin.defaultZone === "coastal_marine" ||
      primaryCenterBasin.defaultZone === "peninsula_exposed" ||
      primaryCenterBasin.defaultZone === "strait_corridor") &&
    spec.primaryCenter.demVerifiedElevationM <= 150
  ) {
    coastPoints.push({
      lat: spec.primaryCenter.lat,
      lon: spec.primaryCenter.lon
    });
  }

  let bestMaritimity = 0;

  for (const wb of marineBodies) {
    const lCoastKm = clamp(
      (wb.seaBreezeSpec?.maxInlandPenetrationKm ?? 36) * 0.85,
      20,
      55
    );

    // 1. Estimate shoreline distance d_w(r) to this marine body
    const offshoreOffsetKm = wb.kind === "inland_sea" ? 5.0 : 10.0;
    let distToShoreKm = Math.max(
      0,
      haversineDistanceKm(
        point.lat,
        point.lon,
        wb.sampleCoord.lat,
        wb.sampleCoord.lon
      ) - offshoreOffsetKm
    );

    // Refine with littoral coastal sub-basins strongly coupled to `wb`
    let anchorCoastBasinId = "";
    let anchorCoastWeight = -1;
    for (const [sbId, w] of Object.entries(wb.subBasinInfluenceWeights)) {
      if (w > anchorCoastWeight) {
        anchorCoastWeight = w;
        anchorCoastBasinId = sbId;
      }
    }

    for (const sb of spec.subBasins) {
      const wInf = wb.subBasinInfluenceWeights[sb.id];
      const isLittoralZone =
        sb.defaultZone === "coastal_marine" ||
        sb.defaultZone === "peninsula_exposed" ||
        sb.defaultZone === "strait_corridor";
      if (!isLittoralZone) continue;
      if (wInf !== undefined && wInf < 0.75) continue;

      const edgeKm = computeSubBasinEdgeDistanceKm(
        point.lat,
        point.lon,
        sb.polygonOrBbox
      );
      const littoralDistEstKm =
        edgeKm === 0
          ? clamp(Math.max(0, point.elevationM - 20) / 40, 0, 12)
          : edgeKm + 2.5;
      distToShoreKm = Math.min(distToShoreKm, littoralDistEstKm);
    }

    // Refine with curated shoreline reference points associated with this basin/sea
    for (const cp of coastPoints) {
      const cpToSampleKm = haversineDistanceKm(
        cp.lat,
        cp.lon,
        wb.sampleCoord.lat,
        wb.sampleCoord.lon
      );
      if (marineBodies.length === 1 || cpToSampleKm <= 110) {
        distToShoreKm = Math.min(
          distToShoreKm,
          haversineDistanceKm(point.lat, point.lon, cp.lat, cp.lon)
        );
      }
    }

    if (
      isFiniteNum(point.explicitCoastalDistanceKm) &&
      point.explicitCoastalDistanceKm >= 0
    ) {
      distToShoreKm = Math.min(distToShoreKm, point.explicitCoastalDistanceKm);
    }

    // 2. Topographic barrier & elevation boundary-layer damping B_topo(r, w)
    const sbId = point.subBasinId;
    const explicitInf = sbId ? wb.subBasinInfluenceWeights[sbId] : undefined;
    const matrixCoup =
      sbId && anchorCoastBasinId
        ? sbId === anchorCoastBasinId
          ? 1.0
          : spec.barrierCouplingMatrix[sbId]?.[anchorCoastBasinId] ?? 0.45
        : 0.75;

    const barrierDamping =
      explicitInf !== undefined
        ? clamp(explicitInf, 0, 1) *
          (sbId === anchorCoastBasinId
            ? 1.0
            : clamp(0.55 + 0.45 * matrixCoup, 0.25, 1.0))
        : clamp(matrixCoup, 0, 1);

    const zAboveSeaM = Math.max(0, point.elevationM - wb.surfaceElevationM);
    const verticalMblDamping =
      zAboveSeaM <= 250 ? 1.0 : Math.exp(-(zAboveSeaM - 250) / 900);

    const mBody =
      Math.exp(-distToShoreKm / lCoastKm) * barrierDamping * verticalMblDamping;
    if (mBody > bestMaritimity) {
      bestMaritimity = mBody;
    }
  }

  return Number(clamp(bestMaritimity, 0, 1).toFixed(4));
}

function resolveStationOverride(
  spec: ProvinceEngineSpec,
  obs: Pick<ProvinceLiveStationObs, "stationId" | "icaoId">
): ProvinceStationOverride | undefined {
  const rawKey = String(obs.stationId);
  const direct = spec.stationOverrides[rawKey];
  if (direct) return direct;

  if (obs.icaoId) {
    const byIcao =
      spec.stationOverrides[obs.icaoId] ??
      spec.stationOverrides[obs.icaoId.toUpperCase()];
    if (byIcao) return byIcao;
  }

  if (rawKey.toUpperCase().startsWith("ICAO_")) {
    const stripped = rawKey.slice(5);
    return (
      spec.stationOverrides[stripped] ??
      spec.stationOverrides[stripped.toUpperCase()]
    );
  }
  return undefined;
}

/**
 * Resolves missing target sub-basin, zone, urbanFraction, coastal distance, `distFromPrimaryCenterKm`,
 * and true-sea maritimity indices (`centerSeaMaritimityIndex`, `targetSeaMaritimityIndex`) from `ProvinceSpec`.
 *
 * When `(lat, lon, elevationM)` falls outside every `subBasin.polygonOrBbox` (the 55 gap districts),
 * evaluates `edgeDistKm + |elevationM - midElev| / 120` across `spec.subBasins` and assigns the target
 * to the most compatible sub-basin within `edgeDistKm <= 42 km`.
 */
export function resolveProvinceTargetMetadata(
  spec: ProvinceEngineSpec,
  rawTarget: ProvinceTargetPoint
): ResolvedProvinceTargetMetadata {
  const distToCenterKm = haversineDistanceKm(
    rawTarget.lat,
    rawTarget.lon,
    spec.primaryCenter.lat,
    spec.primaryCenter.lon
  );
  const centerElevDiffM = Math.abs(
    rawTarget.elevationM - spec.primaryCenter.demVerifiedElevationM
  );

  let matchedSubBasinId = rawTarget.subBasinId ?? "";
  let matchedZone: ProvinceZoneKind | undefined = rawTarget.zone;
  let matchedUrban = rawTarget.urbanFraction;

  const needSubBasin = !matchedSubBasinId;
  const needZone = !matchedZone;
  const needUrban = matchedUrban === undefined;

  if (!needSubBasin && (needZone || needUrban)) {
    const explicitBasin = spec.subBasins.find((s) => s.id === matchedSubBasinId);
    if (explicitBasin) {
      if (needZone) matchedZone = explicitBasin.defaultZone;
      if (needUrban) {
        matchedUrban =
          explicitBasin.id === spec.primaryCenter.subBasinId &&
          distToCenterKm <= 2.2 &&
          centerElevDiffM <= 75
            ? spec.primaryCenter.urbanFraction
            : explicitBasin.defaultUrbanFraction;
      }
    }
  } else if (needSubBasin || needZone || needUrban) {
    const centerBasin =
      distToCenterKm <= 2.2 && centerElevDiffM <= 75
        ? spec.subBasins.find((s) => s.id === spec.primaryCenter.subBasinId)
        : undefined;

    if (centerBasin) {
      if (needSubBasin) matchedSubBasinId = centerBasin.id;
      if (needZone) matchedZone = centerBasin.defaultZone;
      if (needUrban) matchedUrban = spec.primaryCenter.urbanFraction;
    } else if (spec.subBasins.length > 0) {
      // Pass 1: Direct bounding-box / polygon hits (`edgeDistKm === 0`)
      let bestInBox: SubBasinDefinition | undefined;
      let bestInBoxScore = Infinity;

      // Pass 2: 55-gap-district nearest-compatible fallback (`edgeDistKm <= 42 km`)
      // Score: `edgeDistKm + |elev - midElev| / 120`
      let bestGapWithin42: SubBasinDefinition | undefined;
      let bestGapWithin42Score = Infinity;
      let bestGapAny: SubBasinDefinition | undefined;
      let bestGapAnyScore = Infinity;

      for (const sb of spec.subBasins) {
        const b = sb.polygonOrBbox;
        const edgeDistKm = computeSubBasinEdgeDistanceKm(
          rawTarget.lat,
          rawTarget.lon,
          b
        );
        const [zLo, zHi] = sb.elevationRangeM;
        const midElev = 0.5 * (zLo + zHi);
        const elevMidPenalty = Math.abs(rawTarget.elevationM - midElev) / 120;

        if (edgeDistKm === 0) {
          const cLat = 0.5 * (b.minLat + b.maxLat);
          const cLon = 0.5 * (b.minLon + b.maxLon);
          const centroidDistKm = haversineDistanceKm(
            rawTarget.lat,
            rawTarget.lon,
            cLat,
            cLon
          );
          const elevOutM =
            rawTarget.elevationM < zLo
              ? zLo - rawTarget.elevationM
              : rawTarget.elevationM > zHi
                ? rawTarget.elevationM - zHi
                : 0;
          const inBoxScore =
            elevOutM * 0.08 + elevMidPenalty + centroidDistKm * 0.25;
          if (inBoxScore < bestInBoxScore) {
            bestInBoxScore = inBoxScore;
            bestInBox = sb;
          }
        } else {
          const gapScore = edgeDistKm + elevMidPenalty;
          if (edgeDistKm <= 42.0 && gapScore < bestGapWithin42Score) {
            bestGapWithin42Score = gapScore;
            bestGapWithin42 = sb;
          }
          if (gapScore < bestGapAnyScore) {
            bestGapAnyScore = gapScore;
            bestGapAny = sb;
          }
        }
      }

      const winningBasin = bestInBox ?? bestGapWithin42;
      if (winningBasin) {
        if (needSubBasin) matchedSubBasinId = winningBasin.id;
        if (needZone) matchedZone = winningBasin.defaultZone;
        if (needUrban) matchedUrban = winningBasin.defaultUrbanFraction;
      } else if (bestGapAny && needSubBasin) {
        matchedSubBasinId = bestGapAny.id;
      }
    }
  }

  if (!matchedSubBasinId) {
    matchedSubBasinId = spec.primaryCenter.subBasinId;
  }

  if (matchedUrban === undefined) {
    matchedUrban =
      distToCenterKm <= 6
        ? spec.primaryCenter.urbanFraction
        : Math.max(
            0.12,
            spec.primaryCenter.urbanFraction * Math.exp(-distToCenterKm / 18)
          );
  }

  if (!matchedZone) {
    const floorM = spec.inversionAndWedgeSpec.basinFloorElevationM;
    const hasMarineSea = spec.waterBodies.some(isTrueMarineWaterBody);
    matchedZone =
      rawTarget.elevationM >= floorM + 1100
        ? "alpine_summit"
        : rawTarget.elevationM >= floorM + 450
          ? "mountain_slope"
          : rawTarget.elevationM <= 45 && hasMarineSea
            ? "coastal_marine"
            : "urban_plain";
  }

  let coastalDistanceKm = rawTarget.coastalDistanceKm;
  if (!isFiniteNum(coastalDistanceKm)) {
    if (spec.seaBreeze?.coastReferenceCoord) {
      coastalDistanceKm = haversineDistanceKm(
        rawTarget.lat,
        rawTarget.lon,
        spec.seaBreeze.coastReferenceCoord.lat,
        spec.seaBreeze.coastReferenceCoord.lon
      );
    } else if (spec.waterBodies.length > 0) {
      const coastCandidates = [
        ...spec.waterBodies.map((wb) => wb.sampleCoord),
        ...spec.curatedSubLocations
          .filter((c) => c.role === "coast")
          .map((c) => ({ lat: c.lat, lon: c.lon })),
        ...spec.stencil9Points
          .filter((p) => p.role === "marine_upwind")
          .map((p) => ({ lat: p.lat, lon: p.lon }))
      ];
      coastalDistanceKm =
        coastCandidates.length > 0
          ? Math.min(
              ...coastCandidates.map((c) =>
                haversineDistanceKm(rawTarget.lat, rawTarget.lon, c.lat, c.lon)
              )
            )
          : 999;
    } else {
      coastalDistanceKm = 999;
    }
  }

  const isCoastal =
    rawTarget.isCoastal ??
    (matchedZone === "coastal_marine" ||
      matchedZone === "peninsula_exposed" ||
      matchedZone === "strait_corridor" ||
      (coastalDistanceKm <= 12 && rawTarget.elevationM <= 120));

  const centerSeaMaritimityIndex = computeProvinceSeaMaritimityIndex(spec, {
    lat: spec.primaryCenter.lat,
    lon: spec.primaryCenter.lon,
    elevationM: spec.primaryCenter.demVerifiedElevationM,
    subBasinId: spec.primaryCenter.subBasinId
  });
  const targetSeaMaritimityIndex = computeProvinceSeaMaritimityIndex(spec, {
    lat: rawTarget.lat,
    lon: rawTarget.lon,
    elevationM: rawTarget.elevationM,
    subBasinId: matchedSubBasinId,
    explicitCoastalDistanceKm: isFiniteNum(rawTarget.coastalDistanceKm)
      ? rawTarget.coastalDistanceKm
      : undefined
  });

  return {
    lat: rawTarget.lat,
    lon: rawTarget.lon,
    elevationM: rawTarget.elevationM,
    subBasinId: matchedSubBasinId,
    zone: matchedZone,
    urbanFraction: clamp(matchedUrban, 0, 1),
    isCoastal,
    coastalDistanceKm,
    distFromPrimaryCenterKm: Number(distToCenterKm.toFixed(3)),
    centerSeaMaritimityIndex,
    targetSeaMaritimityIndex
  };
}

/**
 * Disambiguates windward vs. leeward side when a single `DirectionalBarrierRule` declares
 * overlapping wind sectors for `foehnSpec` / `rainShadowSpec` and `upslopeSpec` (e.g., Kaz Dağları
 * where southerly flow simultaneously causes upslope rain on Ayvacık and lee Foehn on Bayramiç,
 * or coastal ridges where onshore upslope must never self-shadow).
 */
function isTargetOnWindwardSideWhenOverlapping(
  spec: ProvinceEngineSpec,
  target: Required<ProvinceTargetPoint>
): boolean {
  if (target.zone === "mountain_slope" || target.zone === "alpine_summit") {
    return true;
  }
  const windwardPts = spec.stencil9Points.filter(
    (p) =>
      p.role === "foehn_windward" ||
      p.role === "orographic_wall" ||
      p.role === "marine_upwind"
  );
  const leePts = spec.stencil9Points.filter((p) => p.role === "lee_shadow");

  if (windwardPts.length > 0 && leePts.length > 0) {
    const minWindwardKm = Math.min(
      ...windwardPts.map((p) =>
        haversineDistanceKm(target.lat, target.lon, p.lat, p.lon)
      )
    );
    const minLeeKm = Math.min(
      ...leePts.map((p) =>
        haversineDistanceKm(target.lat, target.lon, p.lat, p.lon)
      )
    );
    return minWindwardKm < minLeeKm;
  }

  return target.isCoastal;
}

/**
 * Evaluates directional orographic barrier rules (Amanos, Toroslar, Kaçkar, Zigana, Spil,
 * Bozdağ, Kaz, Istranca, Yıldız, Samanlı, Küre, Ilgaz, Munzur, etc.) via Mountain Froude Number:
 *   Fr = U_perp / (N * H_eff)
 * Preserves full wind-direction asymmetry and explicitly flags genuine leeward dry Foehn vs.
 * windward moist orographic upslope (`isGenuineLeeFoehn` / `isUpslopeOrographic`).
 */
export function applyDirectionalBarrierRules(params: {
  spec: ProvinceEngineSpec;
  target: Required<ProvinceTargetPoint>;
  drivers: ProvinceAmbientDrivers;
}): DirectionalBarrierEffect {
  const { spec, target, drivers } = params;
  const rules: readonly (DirectionalBarrierRule | ProvinceBarrierAliasRule)[] =
    spec.barriers && spec.barriers.length > 0
      ? spec.barriers
      : spec.directionalBarriers ?? [];

  const effWind700Kmh = resolveDriverWind700Kmh(drivers);
  const isHighElevation1450 =
    target.elevationM >= 1450 || spec.primaryCenter.demVerifiedElevationM >= 1450;

  const anyApplicableHighCrest = rules.some((r) => {
    const subBasins = r.applicableSubBasins ?? [];
    if (
      subBasins.length > 0 &&
      target.subBasinId &&
      !subBasins.includes(target.subBasinId)
    ) {
      return false;
    }
    return r.crestPressureHpa !== undefined && r.crestPressureHpa <= 750;
  });

  const fallbackWindDir = isHighElevation1450
    ? (drivers.wind700DirDeg ??
      drivers.wind850DirDeg ??
      drivers.wind10mDirDeg ??
      null)
    : (drivers.wind850DirDeg ??
      drivers.wind700DirDeg ??
      drivers.wind10mDirDeg ??
      null);
  const fallbackWindSpeedKmh = isHighElevation1450
    ? (effWind700Kmh ??
      drivers.wind850SpeedKmh ??
      (isFiniteNum(drivers.wind10mSpeedKmh) ? drivers.wind10mSpeedKmh * 1.4 : null))
    : (drivers.wind850SpeedKmh ??
      effWind700Kmh ??
      (isFiniteNum(drivers.wind10mSpeedKmh) ? drivers.wind10mSpeedKmh * 1.4 : null));

  if (
    rules.length === 0 ||
    !isFiniteNum(fallbackWindDir) ||
    !isFiniteNum(fallbackWindSpeedKmh) ||
    fallbackWindSpeedKmh <= 1
  ) {
    return {
      activeBarrierIds: [],
      activeRegime: "NEUTRAL",
      froudeNumber: 0,
      foehnTempDeltaC: 0,
      foehnRhDeltaPct: 0,
      precipMultiplier: 1.0,
      foehnBlockedByColdWedge: false,
      isGenuineLeeFoehn: false,
      isUpslopeOrographic: false
    };
  }

  // Shallow Balkan / continental cold-wedge guard (e.g., Thrace Edirne surface Karayel under 850 hPa Lodos;
  // above >= 1450 m or crestPressureHpa <= 750, 850 hPa is subterranean so 700 hPa is preferred)
  const wedgeRule = spec.inversionAndWedgeSpec?.shallowColdWedgeRule;
  const wedgeRefUpperDir =
    (isHighElevation1450 || anyApplicableHighCrest) &&
    isFiniteNum(drivers.wind700DirDeg)
      ? drivers.wind700DirDeg
      : fallbackWindDir;
  let foehnBlockedByColdWedge = false;
  if (
    wedgeRule &&
    isFiniteNum(drivers.wind10mDirDeg) &&
    isFiniteNum(wedgeRefUpperDir)
  ) {
    const sfcInCold = computeSectorAlignmentCos(
      drivers.wind10mDirDeg,
      wedgeRule.surfaceColdSectorDeg.fromDeg,
      wedgeRule.surfaceColdSectorDeg.toDeg
    ).inside;
    const shearDeg = angularDifferenceDeg(drivers.wind10mDirDeg, wedgeRefUpperDir);
    if (sfcInCold && shearDeg >= wedgeRule.minWindShearVs850Deg) {
      foehnBlockedByColdWedge = true;
    }
  }

  const bruntVaisala = clamp(drivers.bruntVaisalaFreqS1 ?? 0.0108, 0.0045, 0.025);

  const activeBarrierIds: string[] = [];
  let bestFroude = 0;
  let foehnTempDeltaC = 0;
  let foehnRhDeltaPct = 0;
  let precipMultiplier = 1.0;
  let activeRegime: DirectionalBarrierEffect["activeRegime"] = "NEUTRAL";

  for (const rule of rules) {
    const subBasins = rule.applicableSubBasins ?? [];
    if (
      subBasins.length > 0 &&
      target.subBasinId &&
      !subBasins.includes(target.subBasinId)
    ) {
      continue;
    }

    const prefers700 =
      isHighElevation1450 ||
      (rule.crestPressureHpa !== undefined && rule.crestPressureHpa <= 750);
    const windDir =
      prefers700 && isFiniteNum(drivers.wind700DirDeg)
        ? drivers.wind700DirDeg
        : fallbackWindDir;
    const windSpeedKmh =
      prefers700 && isFiniteNum(effWind700Kmh)
        ? effWind700Kmh
        : fallbackWindSpeedKmh;
    const windMs = Math.max(0, windSpeedKmh) / 3.6;

    const hEffM = Math.max(250, rule.effectiveBarrierHeightM);
    const denom = Math.max(1.5, bruntVaisala * hEffM);

    if ("foehnSpec" in rule) {
      const fAlign = rule.foehnSpec.enabled
        ? computeSectorAlignmentCos(
            windDir,
            rule.foehnSpec.windFromSectorDeg.fromDeg,
            rule.foehnSpec.windFromSectorDeg.toDeg
          )
        : { inside: false, alignment: 0, angularOffsetDeg: 180 };
      const uAlign = rule.upslopeSpec.enabled
        ? computeSectorAlignmentCos(
            windDir,
            rule.upslopeSpec.windFromSectorDeg.fromDeg,
            rule.upslopeSpec.windFromSectorDeg.toDeg
          )
        : { inside: false, alignment: 0, angularOffsetDeg: 180 };

      const targetOnWindward = isTargetOnWindwardSideWhenOverlapping(spec, target);
      const bothSectorsOverlap = fAlign.inside && uAlign.inside;
      const preferWindwardUpslope = bothSectorsOverlap && targetOnWindward;

      // 1) Leeward Foehn warming & drying
      if (
        !foehnBlockedByColdWedge &&
        !preferWindwardUpslope &&
        fAlign.inside &&
        target.elevationM <= rule.foehnSpec.maxTargetElevationM
      ) {
        const uPerpMs = windMs * fAlign.alignment;
        const fr = uPerpMs / denom;
        bestFroude = Math.max(bestFroude, fr);

        if (
          uPerpMs >= rule.foehnSpec.minCrossCrestSpeedMs &&
          fr >= rule.foehnSpec.minFroudeNumber
        ) {
          const descentSpanM = Math.max(
            250,
            rule.foehnSpec.sourcePlateauElevationM + 0.35 * hEffM - target.elevationM
          );
          const descentFactor = clamp(descentSpanM / 1450, 0.35, 1.35);
          const frFactor = clamp(
            (fr - rule.foehnSpec.minFroudeNumber + 0.28) / 0.58,
            0.3,
            1.18
          );
          const speedFactor = clamp(
            (uPerpMs - rule.foehnSpec.minCrossCrestSpeedMs + 3.5) / 10.5,
            0.32,
            1.0
          );
          const rawWarmC =
            rule.foehnSpec.maxWarmingCapC *
            descentFactor *
            frFactor *
            speedFactor *
            fAlign.alignment;
          const warmC = clamp(rawWarmC, 0.25, rule.foehnSpec.maxWarmingCapC);

          if (warmC > foehnTempDeltaC) {
            foehnTempDeltaC = warmC;
            foehnRhDeltaPct = -clamp(
              warmC * 4.8 * Math.max(0.5, rule.foehnSpec.subCloudVirgaFactor),
              4,
              42
            );
            activeRegime = "FOEHN_LEE";
          }

          const virgaAtten = clamp(
            1 - 0.45 * rule.foehnSpec.subCloudVirgaFactor * speedFactor,
            0.22,
            0.88
          );
          precipMultiplier = Math.min(precipMultiplier, virgaAtten);
          activeBarrierIds.push(rule.id);
        }
      }

      // 2) Lee Rain-Shadow check (never self-shadows a windward coastal/mountain target inside its own upslope sector)
      const skipSelfShadowOnWindward = uAlign.inside && targetOnWindward;
      if (rule.rainShadowSpec && !preferWindwardUpslope && !skipSelfShadowOnWindward) {
        const rsAlign = computeSectorAlignmentCos(
          windDir,
          rule.rainShadowSpec.shadowedWindFromSectorDeg.fromDeg,
          rule.rainShadowSpec.shadowedWindFromSectorDeg.toDeg
        );
        if (rsAlign.inside && windMs * rsAlign.alignment >= 4.0) {
          const shadowMult = clamp(
            1 - (1 - rule.rainShadowSpec.precipAttenuationFactor) * rsAlign.alignment,
            0.2,
            1.0
          );
          precipMultiplier = Math.min(precipMultiplier, shadowMult);
          if (activeRegime === "NEUTRAL") activeRegime = "RAIN_SHADOW";
          if (!activeBarrierIds.includes(rule.id)) activeBarrierIds.push(rule.id);
        }
      }

      // 3) Windward Upslope Orographic Enhancement (never suppresses flood rain on onshore flow!)
      if (
        uAlign.inside &&
        (!bothSectorsOverlap || preferWindwardUpslope || activeRegime !== "FOEHN_LEE")
      ) {
        const uPerpMs = windMs * uAlign.alignment;
        const fr = uPerpMs / denom;
        bestFroude = Math.max(bestFroude, fr);

        if (
          uPerpMs >= rule.upslopeSpec.minOnshoreOrUpslopeSpeedMs &&
          activeRegime !== "FOEHN_LEE"
        ) {
          const speedRamp = clamp(
            (uPerpMs - rule.upslopeSpec.minOnshoreOrUpslopeSpeedMs + 3.0) / 11.0,
            0.25,
            1.0
          );
          const rawBoost = isFiniteNum(rule.upslopeSpec.coastalFrictionalConvergenceBoost)
            ? rule.upslopeSpec.coastalFrictionalConvergenceBoost
            : 0;
          const multBoost =
            rawBoost > 0 && rawBoost < 0.8 ? 1.0 + rawBoost : Math.max(1.0, rawBoost);
          const coastBoost = target.isCoastal
            ? multBoost
            : 1.0 + 0.35 * Math.max(0, multBoost - 1.0);
          const rawMult =
            1.0 +
            (rule.upslopeSpec.maxPrecipMultiplierCap - 1.0) *
              speedRamp *
              uAlign.alignment *
              clamp(coastBoost, 1.0, 1.45);
          const mult = clamp(rawMult, 1.05, rule.upslopeSpec.maxPrecipMultiplierCap);

          if (mult > precipMultiplier) {
            precipMultiplier = mult;
            activeRegime = "UPSLOPE_OROGRAPHIC";
            foehnTempDeltaC = 0;
            foehnRhDeltaPct = 0;
            if (!activeBarrierIds.includes(rule.id)) activeBarrierIds.push(rule.id);
          }
        }
      }
    } else {
      // Alias barrier rule support
      if (!foehnBlockedByColdWedge && rule.foehnWindSectorDeg) {
        const fAlign = computeSectorAlignmentCos(
          windDir,
          rule.foehnWindSectorDeg.fromDeg,
          rule.foehnWindSectorDeg.toDeg
        );
        const maxElev = rule.maxFoehnTargetElevationM ?? 1200;
        if (fAlign.inside && target.elevationM <= maxElev) {
          const uPerpMs = windMs * fAlign.alignment;
          const fr = uPerpMs / denom;
          bestFroude = Math.max(bestFroude, fr);
          const minMs = (rule.minCrossWindKmh ?? 24) / 3.6;
          const minFr = rule.minFroudeNumber ?? 0.38;
          if (uPerpMs >= minMs && fr >= minFr) {
            const capC = rule.maxFoehnWarmingC ?? 4.5;
            const warmC = clamp(
              capC * clamp((uPerpMs - minMs + 3.5) / 10, 0.35, 1) * fAlign.alignment,
              0.25,
              capC
            );
            if (warmC > foehnTempDeltaC) {
              foehnTempDeltaC = warmC;
              foehnRhDeltaPct = -(rule.foehnRhDryingPct ?? Math.round(warmC * 4.5));
              activeRegime = "FOEHN_LEE";
            }
            if (isFiniteNum(rule.rainShadowMultiplier)) {
              precipMultiplier = Math.min(
                precipMultiplier,
                clamp(rule.rainShadowMultiplier, 0.15, 1.0)
              );
            }
            activeBarrierIds.push(rule.id);
          }
        }
      }

      if (rule.upslopeWindSectorDeg) {
        const uAlign = computeSectorAlignmentCos(
          windDir,
          rule.upslopeWindSectorDeg.fromDeg,
          rule.upslopeWindSectorDeg.toDeg
        );
        if (uAlign.inside) {
          const uPerpMs = windMs * uAlign.alignment;
          bestFroude = Math.max(bestFroude, uPerpMs / denom);
          if (uPerpMs >= 4.0 && activeRegime !== "FOEHN_LEE") {
            const capMult = rule.upslopePrecipMultiplier ?? 1.85;
            const ramp = clamp((uPerpMs - 3.0) / 10.0, 0.25, 1.0);
            const rawBoost = isFiniteNum(rule.coastalConvergenceBoost)
              ? rule.coastalConvergenceBoost
              : 0;
            const multBoost =
              rawBoost > 0 && rawBoost < 0.8 ? 1.0 + rawBoost : Math.max(1.0, rawBoost);
            const aliasCoastBoost = target.isCoastal
              ? multBoost
              : 1.0 + 0.35 * Math.max(0, multBoost - 1.0);
            precipMultiplier = Math.max(
              precipMultiplier,
              clamp(
                1 +
                  (capMult - 1) *
                    ramp *
                    uAlign.alignment *
                    clamp(aliasCoastBoost, 1.0, 1.45),
                1.05,
                capMult
              )
            );
            activeRegime = "UPSLOPE_OROGRAPHIC";
            foehnTempDeltaC = 0;
            foehnRhDeltaPct = 0;
            if (!activeBarrierIds.includes(rule.id)) activeBarrierIds.push(rule.id);
          }
        }
      }
    }
  }

  const roundedTempDeltaC = Number(foehnTempDeltaC.toFixed(2));
  const roundedRhDeltaPct = Number(foehnRhDeltaPct.toFixed(1));
  const roundedPrecipMult = Number(precipMultiplier.toFixed(3));

  const regimeFlags = classifyStepBarrierFoehnVsUpslope({
    precipMultiplier: roundedPrecipMult,
    foehnTempDeltaC: roundedTempDeltaC,
    foehnBlockedByColdWedge,
    activeRegime
  });

  if (regimeFlags.isUpslopeOrographic && activeRegime !== "UPSLOPE_OROGRAPHIC") {
    activeRegime = "UPSLOPE_OROGRAPHIC";
  }

  return {
    activeBarrierIds,
    activeRegime,
    froudeNumber: Number(bestFroude.toFixed(3)),
    foehnTempDeltaC: regimeFlags.isUpslopeOrographic ? 0 : roundedTempDeltaC,
    foehnRhDeltaPct: regimeFlags.isUpslopeOrographic ? 0 : roundedRhDeltaPct,
    precipMultiplier: roundedPrecipMult,
    foehnBlockedByColdWedge,
    isGenuineLeeFoehn: regimeFlags.isGenuineLeeFoehn,
    isUpslopeOrographic: regimeFlags.isUpslopeOrographic
  };
}

/**
 * Evaluates gap-wind / strait Venturi channel acceleration (Çanakkale Strait, Bosphorus,
 * Gülek, Belen, Sertavul, Çubuk, Zigana, Kırkdilim, Kop, Sabuncubeli) with cos^2(Δθ) axis alignment.
 */
export function applyVenturiCorridorRules(params: {
  corridors: readonly VenturiCorridorRule[];
  targetLat: number;
  targetLon: number;
  windDirDeg?: number | null;
  windSpeedKmh?: number | null;
}): VenturiCorridorEffect {
  const { corridors, targetLat, targetLon, windDirDeg, windSpeedKmh } = params;
  if (
    !corridors ||
    corridors.length === 0 ||
    !isFiniteNum(windDirDeg) ||
    (isFiniteNum(windSpeedKmh) && windSpeedKmh < 4.0)
  ) {
    return {
      activeCorridorIds: [],
      speedMultiplier: 1.0,
      gustMultiplier: 1.0,
      alignmentCos2: 0,
      suppressesNocturnalInversion: false
    };
  }

  const activeCorridorIds: string[] = [];
  let bestSpeedMult = 1.0;
  let bestGustMult = 1.0;
  let bestCos2 = 0;
  let suppressesNocturnalInversion = false;

  for (const c of corridors) {
    const distKm = haversineDistanceKm(
      targetLat,
      targetLon,
      c.centerCoord.lat,
      c.centerCoord.lon
    );
    const radiusKm = Math.max(2, c.influenceRadiusKm);
    if (distKm > radiusKm * 1.35) continue;

    const diffPrimary = angularDifferenceDeg(windDirDeg, c.channelAxisFromDeg);
    const diffOpposite = c.bidirectional
      ? angularDifferenceDeg(windDirDeg, (c.channelAxisFromDeg + 180) % 360)
      : 180;
    const dThetaDeg = Math.min(diffPrimary, diffOpposite);

    const maxHalfWidth = Math.max(15, Math.min(89, c.sectorHalfWidthDeg));
    if (dThetaDeg > maxHalfWidth) continue;

    // Exact cos^2(Δθ) channel axis alignment modulated by smooth spatial corridor envelope
    const cos2 = Math.cos((dThetaDeg * Math.PI) / 180) ** 2;
    const spatialEnv =
      distKm <= radiusKm * 0.35
        ? 1.0
        : Math.exp(-(((distKm - radiusKm * 0.35) / (radiusKm * 0.65)) ** 2));
    const effFactor = cos2 * spatialEnv;

    const spdMult = 1 + Math.max(0, c.speedMultiplier - 1) * effFactor;
    const gstMult = 1 + Math.max(0, c.gustMultiplier - 1) * effFactor;

    if (spdMult > 1.02 || gstMult > 1.02) {
      activeCorridorIds.push(c.id);
      if (spdMult > bestSpeedMult) {
        bestSpeedMult = spdMult;
        bestCos2 = cos2;
      }
      if (gstMult > bestGustMult) {
        bestGustMult = gstMult;
      }
      const acceleratedSpd = (windSpeedKmh ?? 18) * spdMult;
      if (c.suppressesNocturnalInversion && acceleratedSpd >= 16) {
        suppressesNocturnalInversion = true;
      }
    }
  }

  return {
    activeCorridorIds,
    speedMultiplier: Number(bestSpeedMult.toFixed(3)),
    gustMultiplier: Number(bestGustMult.toFixed(3)),
    alignmentCos2: Number(bestCos2.toFixed(4)),
    suppressesNocturnalInversion
  };
}

/**
 * Oke (1987) nocturnal Urban Heat Island (UHI) + rural cold-basin airport unbiaser (`coldBasinAirportIcaos`)
 * + daytime exponential coastal-decay sea-breeze (İmbat/meltem) solver.
 */
export function computeProvinceMicroclimateOffsetC(params: {
  spec: ProvinceEngineSpec;
  target: Required<ProvinceTargetPoint>;
  drivers: ProvinceAmbientDrivers;
  referenceUrbanFraction?: number;
  referenceStationColdPool?: number;
  referenceStationIcao?: string;
  ambientTempC?: number;
}): MicroclimateOffsetBreakdown {
  const { spec, target, drivers } = params;
  const h = ((drivers.localHour % 24) + 24) % 24;
  const month = clamp(drivers.month ?? 6, 1, 12);

  const isHighElevation1450 =
    target.elevationM >= 1450 || spec.primaryCenter.demVerifiedElevationM >= 1450;
  const effWind700Kmh = resolveDriverWind700Kmh(drivers);
  const preferredUpperWindSpeedKmh = isHighElevation1450
    ? (effWind700Kmh ?? drivers.wind850SpeedKmh ?? 12)
    : (drivers.wind850SpeedKmh ?? effWind700Kmh ?? 12);
  const preferredUpperWindDirDeg = isHighElevation1450
    ? (drivers.wind700DirDeg ?? drivers.wind850DirDeg ?? null)
    : (drivers.wind850DirDeg ?? drivers.wind700DirDeg ?? null);

  const cloudFrac = clamp(drivers.cloudCoverPct / 100, 0, 1);
  const clearSkyFactor = Math.max(0.1, 1 - 0.82 * cloudFrac * cloudFrac);
  const windKmh = Math.max(
    0,
    drivers.wind10mSpeedKmh ?? preferredUpperWindSpeedKmh * 0.55
  );
  const windMs = windKmh / 3.6;
  const calmDamping = 1 / Math.sqrt(1 + (windMs / 2.4) ** 2);

  // 1. Nocturnal Oke (1987) UHI + Cold-Basin Airport Unbias
  let nocturnalPhase = 0;
  if (drivers.isNight) {
    if (h >= 21 || h <= 6) nocturnalPhase = 1.0;
    else if (h >= 18) nocturnalPhase = (h - 17) / 4;
    else if (h <= 9) nocturnalPhase = (10 - h) / 4;
    else nocturnalPhase = 0.65;
  } else if (h >= 7 && h <= 8) {
    nocturnalPhase = 0.3;
  }

  const refUrban =
    params.referenceUrbanFraction ??
    spec.urbanHeatIsland?.referenceUrbanFraction ??
    spec.primaryCenter.urbanFraction;
  const maxUhiScale = spec.urbanHeatIsland?.maxNocturnalUhiC ?? 3.1;
  const urbanDiff = target.urbanFraction - refUrban;

  const coldAirportSet = new Set(
    (spec.urbanHeatIsland?.coldBasinAirportIcaos ?? []).map((x) =>
      x.toUpperCase()
    )
  );
  const isColdBasinAirport =
    params.referenceStationIcao !== undefined &&
    coldAirportSet.has(params.referenceStationIcao.toUpperCase());
  const effColdPool = Math.max(
    params.referenceStationColdPool ?? 0,
    isColdBasinAirport ? 0.92 : 0
  );

  let uhiNocturnalOffsetC = 0;
  if (nocturnalPhase > 0) {
    const urbanComponent = maxUhiScale * urbanDiff;
    const basinEscapeComponent =
      effColdPool >= 0.45 && target.urbanFraction > refUrban + 0.1
        ? 2.25 * effColdPool * Math.max(0.25, target.urbanFraction - refUrban)
        : 0;
    uhiNocturnalOffsetC =
      (urbanComponent + basinEscapeComponent) *
      nocturnalPhase *
      clearSkyFactor *
      calmDamping;
  }

  // 2. Daytime Exponential Sea-Breeze Cooling (İmbat / Meltem) + Shoreline Moderation
  let seaBreezeOffsetC = 0;
  let marineThermalModerationC = 0;

  const afternoonWave =
    h >= 11 && h <= 18 ? Math.sin(((h - 10) / 9) * Math.PI) : 0;
  const windDir = drivers.wind10mDirDeg ?? preferredUpperWindDirDeg;

  if (spec.seaBreeze && spec.seaBreeze.enabled !== false) {
    const [mStart, mEnd] = spec.seaBreeze.activeMonths ?? [4, 10];
    const inSeason = month >= mStart && month <= mEnd;
    if (
      inSeason &&
      afternoonWave > 0 &&
      isFiniteNum(windDir) &&
      spec.seaBreeze.onshoreSectorDeg
    ) {
      const align = computeSectorAlignmentCos(
        windDir,
        spec.seaBreeze.onshoreSectorDeg.fromDeg,
        spec.seaBreeze.onshoreSectorDeg.toDeg
      );
      if (align.inside && windKmh >= 5 && windKmh <= 38) {
        const decayKm = Math.max(4, spec.seaBreeze.inlandDecayScaleKm ?? 28);
        const maxCool = Math.abs(spec.seaBreeze.maxCoolingC ?? 2.8);
        seaBreezeOffsetC =
          -maxCool *
          Math.exp(-target.coastalDistanceKm / decayKm) *
          afternoonWave *
          clearSkyFactor *
          align.alignment;
      }
    }
  } else if (spec.waterBodies.length > 0) {
    for (const wb of spec.waterBodies) {
      const subW =
        wb.subBasinInfluenceWeights[target.subBasinId] ??
        (target.coastalDistanceKm <= wb.seaBreezeSpec.maxInlandPenetrationKm
          ? 0.65
          : 0);
      if (subW <= 0.02) continue;

      const waterTempC =
        drivers.liveWaterTempsByIdC?.[wb.id] ??
        wb.monthlyWaterTempNormalsC[clamp(month - 1, 0, 11)];

      const [mStart, mEnd] = wb.seaBreezeSpec.activeMonths;
      const inSeason = month >= mStart && month <= mEnd;
      if (inSeason && afternoonWave > 0 && isFiniteNum(windDir)) {
        const align = computeSectorAlignmentCos(
          windDir,
          wb.seaBreezeSpec.sectorDeg.fromDeg,
          wb.seaBreezeSpec.sectorDeg.toDeg
        );
        if (align.inside && windKmh >= 5) {
          const decayScaleKm = Math.max(
            4,
            wb.seaBreezeSpec.maxInlandPenetrationKm * 0.45
          );
          const thermalContrastFactor = isFiniteNum(params.ambientTempC)
            ? clamp((params.ambientTempC - waterTempC) / 8.0, 0.2, 1.35)
            : 1.0;
          const candCool =
            -Math.abs(wb.seaBreezeSpec.maxCoolingAmplitudeC) *
            subW *
            Math.exp(-target.coastalDistanceKm / decayScaleKm) *
            afternoonWave *
            clearSkyFactor *
            align.alignment *
            thermalContrastFactor;
          seaBreezeOffsetC = Math.min(seaBreezeOffsetC, candCool);
        }
      }

      if (target.isCoastal && isFiniteNum(params.ambientTempC)) {
        const airWaterDiff = waterTempC - params.ambientTempC;
        const onshoreAlign = isFiniteNum(windDir)
          ? computeSectorAlignmentCos(
              windDir,
              wb.onshoreWindSectorDeg.fromDeg,
              wb.onshoreWindSectorDeg.toDeg
            ).alignment
          : 0.25;
        const modGain = 0.12 + 0.22 * onshoreAlign;
        marineThermalModerationC +=
          subW *
          clamp(modGain * airWaterDiff, -2.6, 2.6) *
          Math.exp(-target.coastalDistanceKm / 18);
      }
    }
  }

  const totalOffsetC = clamp(
    uhiNocturnalOffsetC + seaBreezeOffsetC + marineThermalModerationC,
    -5.5,
    5.5
  );

  return {
    totalOffsetC: Number(totalOffsetC.toFixed(2)),
    uhiNocturnalOffsetC: Number(uhiNocturnalOffsetC.toFixed(2)),
    seaBreezeOffsetC: Number(seaBreezeOffsetC.toFixed(2)),
    marineThermalModerationC: Number(marineThermalModerationC.toFixed(2))
  };
}

/**
 * 3D Anisotropic Topographic Cressman-Barnes Surface Solver for all 80 non-Bursa provinces.
 */
export function solveProvinceTopographicSurface(params: {
  spec: ProvinceEngineSpec;
  target: ProvinceTargetPoint;
  stations: readonly ProvinceLiveStationObs[];
  drivers: ProvinceAmbientDrivers;
  verticalProfile?: ProvinceLiveVerticalProfile;
}): ProvinceTopographicSurfaceResult | null {
  const { spec, stations, drivers } = params;
  const resolvedTarget = resolveProvinceTargetMetadata(spec, params.target);

  const bounds = {
    minTempC:
      spec.qcBounds?.minPlausibleTempC ?? spec.qcAndMosBounds.minPlausibleTempC,
    maxTempC:
      spec.qcBounds?.maxPlausibleTempC ?? spec.qcAndMosBounds.maxPlausibleTempC,
    minMslpHpa:
      spec.qcBounds?.minPlausibleMslpHpa ??
      spec.qcAndMosBounds.minPlausibleMslpHpa,
    maxMslpHpa:
      spec.qcBounds?.maxPlausibleMslpHpa ??
      spec.qcAndMosBounds.maxPlausibleMslpHpa
  };

  // STRICT PROVINCE BOUNDARY FIREWALL: 0 cross-province station leakage!
  let rejectedCrossBorderCount = 0;
  const acceptedStations: ProvinceLiveStationObs[] = [];

  for (const obs of stations) {
    if (obs.provinceCode !== spec.provinceCode) {
      rejectedCrossBorderCount++;
      continue;
    }
    if (!isFiniteNum(obs.tempC) || !isFiniteNum(obs.elevationM)) continue;
    if (obs.tempC < bounds.minTempC || obs.tempC > bounds.maxTempC) continue;
    if (obs.qcWeight !== undefined && obs.qcWeight <= 0) continue;
    if (obs.ageMinutes !== undefined && obs.ageMinutes > 180) continue;
    acceptedStations.push(obs);
  }

  if (acceptedStations.length === 0) {
    return null;
  }

  const isHighElevationTarget =
    resolvedTarget.elevationM >= 1450 ||
    spec.primaryCenter.demVerifiedElevationM >= 1450;
  const effWind700Kmh = resolveDriverWind700Kmh(drivers);
  const preferredUpperWindDir = isHighElevationTarget
    ? (drivers.wind700DirDeg ?? drivers.wind850DirDeg)
    : (drivers.wind850DirDeg ?? drivers.wind700DirDeg);
  const preferredUpperWindKmh = isHighElevationTarget
    ? (effWind700Kmh ?? drivers.wind850SpeedKmh)
    : (drivers.wind850SpeedKmh ?? effWind700Kmh);

  const venturiEffect = applyVenturiCorridorRules({
    corridors: spec.venturiCorridors,
    targetLat: resolvedTarget.lat,
    targetLon: resolvedTarget.lon,
    windDirDeg: drivers.wind10mDirDeg ?? preferredUpperWindDir,
    windSpeedKmh: drivers.wind10mSpeedKmh ?? preferredUpperWindKmh
  });

  const barrierEffect = applyDirectionalBarrierRules({
    spec,
    target: resolvedTarget,
    drivers
  });

  const baseVerticalProfile =
    params.verticalProfile ??
    computeProvinceLiveVerticalProfile({
      spec,
      stations: acceptedStations,
      targetElevationM: resolvedTarget.elevationM,
      wind850DirDeg: drivers.wind850DirDeg,
      wind850SpeedKmh: drivers.wind850SpeedKmh,
      wind700DirDeg: drivers.wind700DirDeg,
      wind700SpeedKmh: effWind700Kmh,
      wind700Ms: drivers.wind700Ms,
      wind10mDirDeg: drivers.wind10mDirDeg,
      wind10mSpeedKmh: drivers.wind10mSpeedKmh,
      temp850C: drivers.temp850C,
      temp700C: drivers.temp700C,
      cloudCoverPct: drivers.cloudCoverPct,
      isNight: drivers.isNight && !venturiEffect.suppressesNocturnalInversion,
      hasSnowpack: drivers.hasSnowpack,
      month: drivers.month,
      liveWaterTempsByIdC: drivers.liveWaterTempsByIdC,
      targetSubBasinId: resolvedTarget.subBasinId,
      stepBarrier: barrierEffect
    });

  // If Venturi mechanical turbulence breaks nocturnal inversion locally, relax lower pool lapse
  const effectiveVerticalProfile: ProvinceLiveVerticalProfile =
    venturiEffect.suppressesNocturnalInversion &&
    baseVerticalProfile.lowerPoolLapseCPerKm > -4.5
      ? {
          ...baseVerticalProfile,
          lowerPoolLapseCPerKm: -6.0,
          inversionStrengthC: 0,
          boundaryLayerState: "STANDARD_MIXED"
        }
      : baseVerticalProfile;

  const hasLocalSameBasin = acceptedStations.some((s) => {
    const ov = resolveStationOverride(spec, s);
    const sbId = s.subBasinId ?? ov?.subBasinId ?? spec.primaryCenter.subBasinId;
    return (
      sbId === resolvedTarget.subBasinId &&
      haversineDistanceKm(resolvedTarget.lat, resolvedTarget.lon, s.lat, s.lon) <=
        24
    );
  });

  // Horizontal radius R_h and stability-adaptive vertical radius R_z
  const rHorizKm = hasLocalSameBasin ? 16.0 : 44.0;
  const rVertM =
    effectiveVerticalProfile.boundaryLayerState === "STRONG_INVERSION"
      ? 85
      : effectiveVerticalProfile.boundaryLayerState === "SHALLOW_INVERSION"
        ? 140
        : 280;

  const coldAirportSet = new Set(
    (spec.urbanHeatIsland?.coldBasinAirportIcaos ?? []).map((x) =>
      x.toUpperCase()
    )
  );

  // Provincial center headline target gate:
  // `distFromPrimaryCenterKm <= 6 km` AND `|targetElev - spec.primaryCenter.demVerifiedElevationM| <= 90 m`
  const isNearPrimaryCenterHeadline =
    resolvedTarget.distFromPrimaryCenterKm <= 6.0 &&
    Math.abs(
      resolvedTarget.elevationM - spec.primaryCenter.demVerifiedElevationM
    ) <= 90;

  const hasNonExcludedPeer = acceptedStations.some((peer) => {
    const peerOv = resolveStationOverride(spec, peer);
    return !(peer.excludeFromCenterHeadline ?? peerOv?.excludeFromCenterHeadline);
  });

  interface WeightedStationNode {
    obs: ProvinceLiveStationObs;
    distKm: number;
    dElevM: number;
    wBarrier: number;
    headlinePenalty: number;
    weight: number;
    precipWeight: number;
    transportedTempC: number;
    transportedDewC: number | null;
    usedColdBasinUnbias: boolean;
  }

  const nodes: WeightedStationNode[] = [];
  const ambientWindDir =
    drivers.wind10mDirDeg ?? preferredUpperWindDir ?? undefined;
  const ambientWindKmh =
    drivers.wind10mSpeedKmh ?? preferredUpperWindKmh ?? 0;
  const hasMarineSea = spec.waterBodies.some(isTrueMarineWaterBody);

  for (const s of acceptedStations) {
    const override = resolveStationOverride(spec, s);

    const stElevM = override?.demElevationM ?? s.elevationM;
    const stSubBasin =
      s.subBasinId ?? override?.subBasinId ?? spec.primaryCenter.subBasinId;
    const stUrban = s.urbanFraction ?? override?.urbanFraction ?? 0.35;
    const stColdPool =
      s.coldPoolSusceptibility ?? override?.coldPoolSusceptibility ?? 0.2;
    const stIsCoastal =
      s.isCoastal ??
      (s.zone === "coastal_marine" ||
        s.zone === "peninsula_exposed" ||
        (stElevM <= 55 && hasMarineSea && stSubBasin.toUpperCase().includes("COAST")));

    const distKm = haversineDistanceKm(
      resolvedTarget.lat,
      resolvedTarget.lon,
      s.lat,
      s.lon
    );
    const dElevM = resolvedTarget.elevationM - stElevM;

    const wHoriz = Math.exp(-((distKm / rHorizKm) ** 2));
    const wVert = Math.exp(-((dElevM / rVertM) ** 2));

    // Barrier cross-side penalty via province coupling matrix
    const wBarrier =
      stSubBasin === resolvedTarget.subBasinId
        ? 1.0
        : spec.barrierCouplingMatrix[resolvedTarget.subBasinId]?.[stSubBasin] ??
          0.24;

    // Coast-inland decoupling weight
    const wCoastInland =
      resolvedTarget.isCoastal === stIsCoastal
        ? 1.0
        : resolvedTarget.isCoastal && !stIsCoastal
          ? 0.42
          : 0.48;

    // Upwind advection anisotropy bonus
    let wUpwind = 1.0;
    if (ambientWindDir !== undefined && ambientWindKmh >= 11 && distKm >= 2.5) {
      const stAzimuth = bearingDeg(
        resolvedTarget.lat,
        resolvedTarget.lon,
        s.lat,
        s.lon
      );
      const dAng = angularDifferenceDeg(stAzimuth, ambientWindDir);
      if (dAng <= 55) {
        wUpwind = 1.0 + 0.36 * Math.cos((dAng * Math.PI) / 110);
      }
    }

    const qcW = clamp(s.qcWeight ?? 1.0, 0.05, 1.5);
    const freshnessW = isFiniteNum(s.ageMinutes)
      ? Math.exp(-Math.max(0, s.ageMinutes) / 45)
      : 1.0;

    let transportedTempC =
      (s.tempC as number) +
      integrateProvinceVerticalDeltaC(
        stElevM,
        resolvedTarget.elevationM,
        effectiveVerticalProfile
      );

    // Apply rural cold-basin / airport -> urban UHI transfer unbias when transporting across canopy contrast
    const isColdAirport = Boolean(
      s.icaoId && coldAirportSet.has(s.icaoId.toUpperCase())
    );
    let usedColdBasinUnbias = false;
    if (
      !venturiEffect.suppressesNocturnalInversion &&
      (isColdAirport ||
        stColdPool >= 0.65 ||
        resolvedTarget.urbanFraction - stUrban >= 0.25)
    ) {
      const stationToTargetMicro = computeProvinceMicroclimateOffsetC({
        spec,
        target: resolvedTarget,
        drivers: {
          ...drivers,
          wind10mSpeedKmh: s.windSpeedKmh ?? drivers.wind10mSpeedKmh
        },
        referenceUrbanFraction: stUrban,
        referenceStationColdPool: stColdPool,
        referenceStationIcao: s.icaoId
      });
      if (Math.abs(stationToTargetMicro.uhiNocturnalOffsetC) >= 0.12) {
        transportedTempC += stationToTargetMicro.uhiNocturnalOffsetC;
        usedColdBasinUnbias = true;
      }
    }

    const dzKm = dElevM / 1000;
    const rawDewC = isFiniteNum(s.dewPointC)
      ? s.dewPointC
      : isFiniteNum(s.relHumidityPct)
        ? dewPointMagnus(s.tempC as number, s.relHumidityPct)
        : null;
    const transportedDewC =
      rawDewC !== null ? Math.min(transportedTempC, rawDewC - 2.0 * dzKm) : null;

    const excludeFromHeadline = Boolean(
      s.excludeFromCenterHeadline ?? override?.excludeFromCenterHeadline
    );

    // Direct local selection of the airport / highland / valley district (`distToStation <= 8 km` & `|Δz| <= 120 m`):
    // station operates at full 1.0x weight at its own local point, EXCEPT when target is the provincial
    // center headline itself (`isNearPrimaryCenterHeadline`) and closer to `primaryCenter` than to the station.
    const isLocalStationTarget =
      distKm <= 8.0 &&
      Math.abs(dElevM) <= 120 &&
      (!isNearPrimaryCenterHeadline ||
        distKm + 1.0 < resolvedTarget.distFromPrimaryCenterKm);

    let headlinePenalty = 1.0;
    if (!isLocalStationTarget) {
      if (excludeFromHeadline && isNearPrimaryCenterHeadline) {
        // Strict <= 0.05x suppression on provincial center headline!
        headlinePenalty = hasNonExcludedPeer ? 0.03 : 0.05;
      } else if (
        (excludeFromHeadline &&
          resolvedTarget.subBasinId === spec.primaryCenter.subBasinId &&
          resolvedTarget.urbanFraction >= 0.4 &&
          hasNonExcludedPeer) ||
        (isColdAirport &&
          resolvedTarget.urbanFraction >= 0.45 &&
          acceptedStations.length > 1)
      ) {
        headlinePenalty = 0.05;
      }
    }

    const combinedWeight = Math.max(
      1e-7,
      qcW *
        freshnessW *
        wHoriz *
        wVert *
        wBarrier *
        wCoastInland *
        wUpwind *
        headlinePenalty
    );
    const wPrecipHoriz = Math.exp(-((distKm / 13.5) ** 2));
    const wPrecipVert = Math.exp(-((dElevM / 520) ** 2));
    const precipHeadlineFactor =
      headlinePenalty < 0.1 && hasNonExcludedPeer ? headlinePenalty : 1.0;
    const precipWeight =
      qcW *
      freshnessW *
      wPrecipHoriz *
      wPrecipVert *
      wBarrier *
      wUpwind *
      precipHeadlineFactor;

    nodes.push({
      obs: s,
      distKm,
      dElevM,
      wBarrier,
      headlinePenalty,
      weight: combinedWeight,
      precipWeight,
      transportedTempC,
      transportedDewC,
      usedColdBasinUnbias
    });
  }

  const sumW = nodes.reduce((acc, n) => acc + n.weight, 0);
  if (sumW <= 0) return null;

  // Pass 1: Broad anisotropic Cressman-Barnes field
  let tempPass1 = 0;
  for (const n of nodes) {
    tempPass1 += (n.weight / sumW) * n.transportedTempC;
  }

  const activeLocalDists = nodes
    .filter((n) => n.headlinePenalty >= 0.25)
    .map((n) => n.distKm);
  const minStationDistKm =
    activeLocalDists.length > 0
      ? Math.min(...activeLocalDists)
      : Math.min(...nodes.map((n) => n.distKm));

  // Pass 2: Fine local Barnes residual pass (<= 11 km & <= 180 m elevation diff),
  // strictly gated by `headlinePenalty` and `wBarrier` so excluded stations never leak back in!
  const hasCollocatedLocalGauge = minStationDistKm <= 2.0;
  const rFineKm = hasCollocatedLocalGauge ? 3.2 : 5.5;
  const barnesGain = hasCollocatedLocalGauge ? 0.9 : 0.72;
  let fineNum = 0;
  let fineDen = 0;
  for (const n of nodes) {
    if (
      (n.obs.tier ?? 1) <= 2 &&
      n.distKm <= 11 &&
      Math.abs(n.dElevM) <= 180 &&
      n.headlinePenalty >= 0.25 &&
      n.wBarrier >= 0.35
    ) {
      const wFine =
        clamp(n.obs.qcWeight ?? 1.0, 0.1, 1.2) *
        n.headlinePenalty *
        n.wBarrier *
        Math.exp(-((n.distKm / rFineKm) ** 2));
      fineNum += wFine * (n.transportedTempC - tempPass1);
      fineDen += wFine;
    }
  }
  const cressmanBaseTempC =
    fineDen > 0.22 ? tempPass1 + barnesGain * (fineNum / fineDen) : tempPass1;
  const spatialResidualScale = clamp((minStationDistKm - 1.5) / 8.0, 0, 1);

  const microclimateOffset = computeProvinceMicroclimateOffsetC({
    spec,
    target: resolvedTarget,
    drivers,
    ambientTempC: cressmanBaseTempC
  });

  const nonStationLocalDeltaC =
    spatialResidualScale *
    (microclimateOffset.seaBreezeOffsetC +
      microclimateOffset.marineThermalModerationC +
      (barrierEffect.isGenuineLeeFoehn ? barrierEffect.foehnTempDeltaC : 0));

  const finalTempC = clamp(
    cressmanBaseTempC + nonStationLocalDeltaC,
    bounds.minTempC,
    bounds.maxTempC
  );

  // Dew point & RH (incorporating Foehn adiabatic drying if active on non-collocated lee slope)
  const dewNodes = nodes.filter((n) => n.transportedDewC !== null);
  const sumDewW = dewNodes.reduce((acc, n) => acc + n.weight, 0);
  let dewPointC: number | null =
    sumDewW > 0
      ? Math.min(
          finalTempC,
          dewNodes.reduce(
            (acc, n) =>
              acc + (n.weight / sumDewW) * (n.transportedDewC as number),
            0
          )
        )
      : null;

  let relHumidityPct: number | null =
    dewPointC !== null ? relativeHumidityFromDewPoint(finalTempC, dewPointC) : null;

  if (
    relHumidityPct !== null &&
    barrierEffect.isGenuineLeeFoehn &&
    barrierEffect.foehnRhDeltaPct < 0 &&
    spatialResidualScale > 0
  ) {
    relHumidityPct = clamp(
      relHumidityPct + barrierEffect.foehnRhDeltaPct * spatialResidualScale,
      6,
      100
    );
    dewPointC = Math.min(finalTempC, dewPointMagnus(finalTempC, relHumidityPct));
  }

  // Sea-level pressure
  const presNodes = nodes.filter(
    (n) =>
      isFiniteNum(n.obs.pressureMslHpa) &&
      n.obs.pressureMslHpa >= bounds.minMslpHpa &&
      n.obs.pressureMslHpa <= bounds.maxMslpHpa
  );
  const sumPresW = presNodes.reduce((acc, n) => acc + n.weight, 0);
  const pressureMslHpa =
    sumPresW > 0
      ? presNodes.reduce(
          (acc, n) =>
            acc + (n.weight / sumPresW) * (n.obs.pressureMslHpa as number),
          0
        )
      : null;

  // Vector + scalar hybrid wind + Venturi corridor multiplier
  const windNodes = nodes.filter((n) => isFiniteNum(n.obs.windSpeedKmh));
  const sumWindW = windNodes.reduce((acc, n) => acc + n.weight, 0);
  let windSpeedKmh: number | null = null;
  let windGustKmh: number | null = null;
  let windDirDeg: number | null = null;

  if (sumWindW > 0) {
    let uSum = 0;
    let vSum = 0;
    let scalarSum = 0;
    let gustSum = 0;
    let gustW = 0;
    let hasDir = false;

    for (const n of windNodes) {
      const spd = Math.max(0, n.obs.windSpeedKmh as number);
      const wn = n.weight / sumWindW;
      scalarSum += wn * spd;
      if (isFiniteNum(n.obs.windDirDeg)) {
        const rad = (n.obs.windDirDeg * Math.PI) / 180;
        uSum += wn * (-spd * Math.sin(rad));
        vSum += wn * (-spd * Math.cos(rad));
        hasDir = true;
      }
      if (isFiniteNum(n.obs.windGustKmh)) {
        gustSum += n.weight * Math.max(spd, n.obs.windGustKmh);
        gustW += n.weight;
      }
    }

    const baseSpd = hasDir ? 0.7 * Math.hypot(uSum, vSum) + 0.3 * scalarSum : scalarSum;
    const baseGust = gustW > 0 ? gustSum / gustW : baseSpd * 1.32;
    windSpeedKmh = baseSpd * venturiEffect.speedMultiplier;
    windGustKmh = Math.max(windSpeedKmh, baseGust * venturiEffect.gustMultiplier);
    windDirDeg = hasDir
      ? ((Math.atan2(-uSum, -vSum) * 180) / Math.PI + 360) % 360
      : drivers.wind10mDirDeg ?? null;
  } else if (isFiniteNum(drivers.wind10mSpeedKmh)) {
    windSpeedKmh = drivers.wind10mSpeedKmh * venturiEffect.speedMultiplier;
    windGustKmh = windSpeedKmh * Math.max(1.25, venturiEffect.gustMultiplier);
    windDirDeg = drivers.wind10mDirDeg ?? null;
  }

  // Precipitation & Orographic / Rain-Shadow modulation
  const precipNodes = nodes.filter(
    (n) =>
      n.precipWeight > 0.015 &&
      (isFiniteNum(n.obs.precip1hMm) ||
        isFiniteNum(n.obs.precip10MinMm) ||
        n.obs.isPrecipitating !== undefined)
  );
  let rawPrecipMm = 0;
  let wetVoteW = 0;
  let totalPrecipW = 0;
  for (const n of precipNodes) {
    totalPrecipW += n.precipWeight;
    const rate = isFiniteNum(n.obs.precip1hMm)
      ? Math.max(0, n.obs.precip1hMm)
      : isFiniteNum(n.obs.precip10MinMm)
        ? Math.max(0, n.obs.precip10MinMm * 6)
        : n.obs.isPrecipitating
          ? 0.5
          : 0;
    rawPrecipMm += n.precipWeight * rate;
    if (rate >= 0.1 || n.obs.isPrecipitating) {
      wetVoteW += n.precipWeight;
    }
  }
  if (totalPrecipW > 0) {
    rawPrecipMm /= totalPrecipW;
  }
  const modulatedPrecipMm = rawPrecipMm * barrierEffect.precipMultiplier;
  const wetFraction = totalPrecipW > 0 ? wetVoteW / totalPrecipW : 0;
  const isPrecipitatingNow = wetFraction >= 0.4 && modulatedPrecipMm >= 0.06;
  const precip1hMm = isPrecipitatingNow ? Number(modulatedPrecipMm.toFixed(2)) : 0;

  // Elevation-band-matched snow depth
  const snowNodes = nodes.filter(
    (n) => isFiniteNum(n.obs.snowDepthCm) && Math.abs(n.dElevM) <= 450
  );
  const sumSnowW = snowNodes.reduce((acc, n) => acc + n.weight, 0);
  const snowDepthCm =
    sumSnowW > 0
      ? Number(
          Math.max(
            0,
            snowNodes.reduce(
              (acc, n) =>
                acc + (n.weight / sumSnowW) * (n.obs.snowDepthCm as number),
              0
            )
          ).toFixed(1)
        )
      : null;

  const minSameBasinDistKm = Math.min(
    ...nodes
      .filter((n) => {
        const ov = resolveStationOverride(spec, n.obs);
        const sbId =
          n.obs.subBasinId ?? ov?.subBasinId ?? spec.primaryCenter.subBasinId;
        return sbId === resolvedTarget.subBasinId;
      })
      .map((n) => n.distKm),
    50
  );
  const weightedVar = nodes.reduce(
    (acc, n) =>
      acc + (n.weight / sumW) * (n.transportedTempC - cressmanBaseTempC) ** 2,
    0
  );
  const uncertaintyC = Math.sqrt(
    weightedVar + (0.14 + 0.018 * minSameBasinDistKm) ** 2
  );

  const contributions: ProvinceStationContribution[] = [...nodes]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8)
    .map((n) => ({
      stationId: n.obs.stationId,
      stationName: n.obs.name ?? String(n.obs.stationId),
      provinceCode: spec.provinceCode,
      distanceKm: Number(n.distKm.toFixed(2)),
      deltaElevM: Math.round(n.dElevM),
      rawTempC: Number((n.obs.tempC as number).toFixed(2)),
      transportedTempC: Number(n.transportedTempC.toFixed(2)),
      normalizedWeight: Number((n.weight / sumW).toFixed(4)),
      usedColdBasinUnbias: n.usedColdBasinUnbias
    }));

  return {
    provinceCode: spec.provinceCode,
    tempC: Number(finalTempC.toFixed(2)),
    dewPointC: dewPointC !== null ? Number(dewPointC.toFixed(2)) : null,
    relHumidityPct:
      relHumidityPct !== null ? Number(relHumidityPct.toFixed(1)) : null,
    windSpeedKmh:
      windSpeedKmh !== null ? Number(windSpeedKmh.toFixed(1)) : null,
    windGustKmh: windGustKmh !== null ? Number(windGustKmh.toFixed(1)) : null,
    windDirDeg: windDirDeg !== null ? Math.round(windDirDeg) : null,
    pressureMslHpa:
      pressureMslHpa !== null ? Number(pressureMslHpa.toFixed(1)) : null,
    precip1hMm,
    snowDepthCm,
    isPrecipitatingNow,
    uncertaintyC: Number(uncertaintyC.toFixed(2)),
    verticalState: effectiveVerticalProfile.boundaryLayerState,
    acceptedStationCount: acceptedStations.length,
    rejectedCrossBorderCount,
    barrierEffect,
    venturiEffect,
    microclimateOffset,
    contributions
  };
}
