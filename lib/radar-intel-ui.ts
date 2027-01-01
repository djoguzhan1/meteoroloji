/**
 * ATMOS v5 — Client-Safe Radar Multi-Brain UI & Modeller (/lab) Coupling Helpers (M3)
 * File: lib/radar-intel-ui.ts
 *
 * Pure client-safe TypeScript module (`RED-05` strict client bundle isolation):
 *  - `import type` ONLY from `./weather-types`
 *  - Runtime imports ONLY from `./location-url`, `./weather-client`, `./radar-palette`
 *  - ZERO imports (even `import type`) of `bursa-brain-engine`, `radar-multi-brain`,
 *    `radar-system-analyzer`, `node:*`, or server modules.
 */

import { buildLocationHref } from "./location-url";
import { dbzToRainRateMmHr } from "./radar-palette";
import { formatPressure } from "./weather-client";
import type {
  CoupledAtmosphericLayerSnapshot,
  CoupledLayerLevelRow,
  DissipationReasonCode,
  GeoLocation,
  HourlyPoint,
  LifecycleWaypoint,
  LightningCellVector,
  MassInitiationHotspot,
  MassLifecycleStage,
  PrecipPhase,
  RadarExtractedMass,
  RadarSystemIntelligencePayload,
  RadarSystemRegime,
  SoundingLevel,
  UnitSystem
} from "./weather-types";

export interface InterpolatedMassPosition {
  lat: number;
  lon: number;
  dbz: number;
  rainRateMmHr: number;
  radiusKm: number;
  stage: MassLifecycleStage;
  coupledHourIdx: number;
  coupledHourIso: string;
  active: boolean;
  progressFrac: number;
}

export interface RegimeBadgeStyle {
  labelTr: string;
  shortLabelTr: string;
  borderHex: string;
  bgHex: string;
  textHex: string;
  accentHex: string;
  badgeClass: string;
}

export interface ProjectedInitiationHotspot {
  hotspot: MassInitiationHotspot;
  x: number;
  y: number;
}

export interface DeclutteredHotspotsResult {
  visible: ProjectedInitiationHotspot[];
  suppressed: ProjectedInitiationHotspot[];
  totalInViewport: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | null | undefined, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function normalizeProvinceCode(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : null;
}

function wrapLon(lon: number): number {
  if (!Number.isFinite(lon)) return 0;
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

function isValidWaypoint(wp: LifecycleWaypoint | null | undefined): wp is LifecycleWaypoint {
  return Boolean(
    wp &&
      typeof wp.lat === "number" &&
      Number.isFinite(wp.lat) &&
      typeof wp.lon === "number" &&
      Number.isFinite(wp.lon) &&
      typeof wp.offsetMin === "number" &&
      Number.isFinite(wp.offsetMin)
  );
}

/**
 * Interpolates a mass or initiation hotspot smoothly along its `waypoints` at continuous
 * forecast time `previewOffsetMin` (minutes from now).
 */
export function interpolateMassAlongWaypoints(
  waypoints: readonly LifecycleWaypoint[],
  previewOffsetMin: number
): InterpolatedMassPosition | null {
  if (!waypoints || waypoints.length === 0) return null;
  if (waypoints.some((wp) => !isValidWaypoint(wp))) return null;

  const t = Number.isFinite(previewOffsetMin) ? Math.max(0, previewOffsetMin) : 0;
  const first = waypoints[0];
  const last = waypoints[waypoints.length - 1];
  const totalSpan = Math.max(1, last.offsetMin - first.offsetMin);

  if (t <= first.offsetMin) {
    const preOnset = t + 0.001 < first.offsetMin;
    const rawDbz = finiteOr(first.projectedDbz, 0);
    const dbz = preOnset ? Math.min(18, rawDbz * 0.45) : rawDbz;
    return {
      lat: clamp(first.lat, -90, 90),
      lon: wrapLon(first.lon),
      dbz,
      rainRateMmHr: Number(dbzToRainRateMmHr(dbz).toFixed(2)),
      radiusKm: Math.max(0, finiteOr(first.corridorRadiusKm, 6)),
      stage: preOnset ? "INITIATION" : first.stage,
      coupledHourIdx: first.coupledHourIdx,
      coupledHourIso: first.coupledHourIso,
      active: !preOnset && first.stage !== "DISSIPATED" && dbz >= 12,
      progressFrac: 0
    };
  }

  if (t >= last.offsetMin) {
    const lastDbz = finiteOr(last.projectedDbz, 0);
    return {
      lat: clamp(last.lat, -90, 90),
      lon: wrapLon(last.lon),
      dbz: lastDbz,
      rainRateMmHr: Number(dbzToRainRateMmHr(lastDbz).toFixed(2)),
      radiusKm: Math.max(0, finiteOr(last.corridorRadiusKm, 6)),
      stage: last.stage,
      coupledHourIdx: last.coupledHourIdx,
      coupledHourIso: last.coupledHourIso,
      active: last.stage !== "DISSIPATED" && lastDbz >= 12,
      progressFrac: 1
    };
  }

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (t >= a.offsetMin && t <= b.offsetMin) {
      const span = Math.max(1e-6, b.offsetMin - a.offsetMin);
      const frac = clamp((t - a.offsetMin) / span, 0, 1);

      const aLon = wrapLon(a.lon);
      const bLon = wrapLon(b.lon);
      let dLon = bLon - aLon;
      if (dLon > 180) dLon -= 360;
      if (dLon < -180) dLon += 360;

      const lat = clamp(a.lat + (b.lat - a.lat) * frac, -90, 90);
      const lon = wrapLon(aLon + dLon * frac);
      const aDbz = finiteOr(a.projectedDbz, 0);
      const bDbz = finiteOr(b.projectedDbz, 0);
      const aRad = Math.max(0, finiteOr(a.corridorRadiusKm, 6));
      const bRad = Math.max(0, finiteOr(b.corridorRadiusKm, 6));
      const dbz = aDbz + (bDbz - aDbz) * frac;
      const radiusKm = aRad + (bRad - aRad) * frac;
      const pick = frac >= 0.5 ? b : a;

      return {
        lat,
        lon,
        dbz: Number(dbz.toFixed(1)),
        rainRateMmHr: Number(dbzToRainRateMmHr(dbz).toFixed(2)),
        radiusKm: Number(radiusKm.toFixed(1)),
        stage: pick.stage,
        coupledHourIdx: pick.coupledHourIdx,
        coupledHourIso: pick.coupledHourIso,
        active: pick.stage !== "DISSIPATED" && dbz >= 12,
        progressFrac: clamp((t - first.offsetMin) / totalSpan, 0, 1)
      };
    }
  }

  return null;
}

/**
 * Client-safe Stull (2011) wet-bulb fallback for rehydrating `coupledLayers` when an `/api/radar`
 * poll returns lightweight snapshots without full sounding levels.
 */
function fallbackWetBulbC(tempC: number, rhPct: number): number {
  const t = clamp(tempC, -80, 60);
  const rh = clamp(rhPct, 5, 100);
  const tw =
    t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(t + rh) -
    Math.atan(rh - 1.676331) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
    4.686035;
  return Number(Math.min(t, tw).toFixed(1));
}

function fallbackDewPointC(tempC: number, rhPct: number): number {
  const t = clamp(tempC, -80, 60);
  const rh = clamp(rhPct, 1, 100);
  const alpha = Math.log(rh / 100) + (17.67 * t) / (243.5 + t);
  return Number(((243.5 * alpha) / (17.67 - alpha)).toFixed(1));
}

function buildFallbackCoupledLayersFromSoundings(
  hourlySoundings?: ReadonlyArray<ReadonlyArray<SoundingLevel>> | null,
  hourly?: ReadonlyArray<HourlyPoint> | null,
  maxHours = 4
): CoupledAtmosphericLayerSnapshot[] {
  if (!hourly || hourly.length === 0 || !hourlySoundings || hourlySoundings.length === 0) {
    return [];
  }
  const count = Math.min(maxHours, hourly.length);
  const out: CoupledAtmosphericLayerSnapshot[] = [];

  for (let h = 0; h < count; h++) {
    const hr = hourly[h];
    const snd = hourlySoundings[h] ?? hourlySoundings[0] ?? [];
    if (!hr || snd.length === 0) continue;

    const pSfc = clamp(finiteOr(hr.pressure, 1013.25), 450, 1060);
    const levels: CoupledLayerLevelRow[] = [...snd]
      .filter((lvl) => lvl.pressure <= pSfc && lvl.pressure >= 300)
      .sort((a, b) => b.pressure - a.pressure)
      .map((lvl) => {
        const esTd = 6.112 * Math.exp((17.67 * lvl.dewPoint) / (lvl.dewPoint + 243.5));
        const w = (0.622 * esTd) / Math.max(10, lvl.pressure - esTd);
        const tK = lvl.temperature + 273.15;
        const tdK = Math.min(lvl.temperature, lvl.dewPoint) + 273.15;
        const tLclK = 1 / (1 / Math.max(150, tdK - 56) + Math.log(tK / tdK) / 800) + 56;
        const thetaM = tK * Math.pow(1000 / Math.max(50, lvl.pressure), 0.2854 * (1 - 0.28 * w));
        const thetaE = thetaM * Math.exp(w * (1 + 0.81 * w) * (3376 / Math.max(180, tLclK) - 2.54));
        return {
          pressureHpa: lvl.pressure,
          altitudeM: lvl.altitudeM,
          tempC: lvl.temperature,
          dewPointC: lvl.dewPoint,
          rhPct: lvl.humidity,
          windSpeedKt: lvl.windSpeedKt,
          windDirectionDeg: lvl.windDirection,
          mixingRatioGKg: Number((w * 1000).toFixed(2)),
          equivPotentialTempK: Number(thetaE.toFixed(1))
        };
      });

    const lvl850 = levels.find((l) => l.pressureHpa === 850) ?? levels[0];
    const lvl700 = levels.find((l) => l.pressureHpa === 700) ?? levels[Math.min(1, levels.length - 1)];
    const lvl500 = levels.find((l) => l.pressureHpa === 500) ?? levels[levels.length - 1];

    let bulkShear06Kt = 0;
    if (levels.length >= 2) {
      const lo = levels[0];
      const hi = lvl500 ?? levels[levels.length - 1];
      const r1 = (lo.windDirectionDeg * Math.PI) / 180;
      const r2 = (hi.windDirectionDeg * Math.PI) / 180;
      bulkShear06Kt = Math.round(
        Math.hypot(
          -hi.windSpeedKt * Math.sin(r2) - -lo.windSpeedKt * Math.sin(r1),
          -hi.windSpeedKt * Math.cos(r2) - -lo.windSpeedKt * Math.cos(r1)
        )
      );
    }

    const dz700500 =
      lvl700 && lvl500 && lvl500.altitudeM > lvl700.altitudeM + 50
        ? (lvl500.altitudeM - lvl700.altitudeM) / 1000
        : 2.5;
    const lapse700500 =
      lvl700 && lvl500
        ? Number(((lvl700.tempC - lvl500.tempC) / dz700500).toFixed(1))
        : 6.2;
    const kIndex =
      lvl850 && lvl700 && lvl500
        ? Math.round(
            lvl850.tempC -
              lvl500.tempC +
              lvl850.dewPointC -
              (lvl700.tempC - lvl700.dewPointC)
          )
        : 15;
    const totalTotals =
      lvl850 && lvl500
        ? Math.round(lvl850.tempC + lvl850.dewPointC - 2 * lvl500.tempC)
        : 40;

    const dewPt =
      typeof hr.dewPoint === "number" && Number.isFinite(hr.dewPoint)
        ? hr.dewPoint
        : fallbackDewPointC(hr.temperature, hr.humidity);
    const wetBulb =
      typeof hr.wetBulbC === "number" && Number.isFinite(hr.wetBulbC)
        ? hr.wetBulbC
        : fallbackWetBulbC(hr.temperature, hr.humidity);
    const lclHeightM = Math.max(0, Math.round(125 * Math.max(0, hr.temperature - dewPt)));

    out.push({
      hourIdx: h,
      timeIso: hr.time,
      hourLabel: hr.hourLabel || hr.time.slice(11, 16) || `+${h}s`,
      surfacePressureHpa: Math.round(pSfc),
      temp2mC: Number(hr.temperature.toFixed(1)),
      wetBulbC: wetBulb,
      dewPointC: Number(dewPt.toFixed(1)),
      rhPct: Math.round(hr.humidity),
      windSpeedKmh: Number(hr.windSpeed.toFixed(1)),
      windDirectionDeg: Math.round(hr.windDirection),
      precipMmHr: Math.max(0, finiteOr(hr.precipitation, 0)),
      capeJkg: Math.max(0, Math.round(finiteOr(hr.cape, 0))),
      cinJkg: Math.round(finiteOr(hr.cin, 0)),
      liftedIndex: Number(finiteOr(hr.liftedIndex, 2).toFixed(1)),
      kIndex,
      totalTotals,
      bulkShear06Kt,
      lapseRate700500CPerKm: lapse700500,
      freezingLevelM: hr.freezingLevelM ?? null,
      snowLineM: hr.snowLineElevationM ?? null,
      verticalVelocity700Ms: hr.verticalVelocity700Ms ?? null,
      lclHeightM,
      lfcPressureHpa: null,
      elPressureHpa: null,
      levels
    });
  }

  return out;
}

function normalizeHourPrefixKey(iso?: string | null): string | null {
  if (typeof iso !== "string") return null;
  const trimmed = iso.trim();
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2})/.exec(trimmed);
  return m ? m[1] : null;
}

function findMatchingDonorLayer(
  layer: CoupledAtmosphericLayerSnapshot,
  donorLayers: readonly CoupledAtmosphericLayerSnapshot[]
): CoupledAtmosphericLayerSnapshot | undefined {
  if (!donorLayers.length) return undefined;

  const exact = donorLayers.find(
    (d) => d.levels && d.levels.length > 0 && d.timeIso === layer.timeIso
  );
  if (exact) return exact;

  const targetHourKey = normalizeHourPrefixKey(layer.timeIso);
  if (targetHourKey) {
    const byHourKey = donorLayers.find(
      (d) =>
        d.levels &&
        d.levels.length > 0 &&
        normalizeHourPrefixKey(d.timeIso) === targetHourKey
    );
    if (byHourKey) return byHourKey;
  }

  const targetMs = Date.parse(layer.timeIso);
  if (Number.isFinite(targetMs)) {
    let best: CoupledAtmosphericLayerSnapshot | undefined;
    let bestDiff = Infinity;
    for (const d of donorLayers) {
      if (!d.levels || d.levels.length === 0) continue;
      const dMs = Date.parse(d.timeIso);
      if (!Number.isFinite(dMs)) continue;
      const diff = Math.abs(dMs - targetMs);
      if (diff <= 1_800_000 && diff < bestDiff) {
        bestDiff = diff;
        best = d;
      }
    }
    if (best) return best;
  }

  return (
    donorLayers.find((d) => d.levels && d.levels.length > 0 && d.hourIdx === layer.hourIdx) ??
    donorLayers.find((d) => d.levels && d.levels.length > 0) ??
    donorLayers[0]
  );
}

function mergeLayerPreservingDonorNwp(
  layer: CoupledAtmosphericLayerSnapshot,
  donor: CoupledAtmosphericLayerSnapshot
): CoupledAtmosphericLayerSnapshot {
  return {
    ...layer,
    ...donor,
    hourIdx: layer.hourIdx,
    timeIso: layer.timeIso,
    hourLabel: layer.hourLabel || donor.hourLabel,
    muCapeJkg: donor.muCapeJkg ?? layer.muCapeJkg,
    sbCapeJkg: donor.sbCapeJkg ?? layer.sbCapeJkg,
    mlCapeJkg: donor.mlCapeJkg ?? layer.mlCapeJkg,
    dcapeJkg: donor.dcapeJkg ?? layer.dcapeJkg,
    srh01M2s2: donor.srh01M2s2 ?? layer.srh01M2s2,
    srh03M2s2: donor.srh03M2s2 ?? layer.srh03M2s2,
    scp: donor.scp ?? layer.scp,
    stp: donor.stp ?? layer.stp,
    showalterIndex: donor.showalterIndex ?? layer.showalterIndex,
    totalTotals: donor.totalTotals ?? layer.totalTotals,
    sweatIndex: donor.sweatIndex ?? layer.sweatIndex,
    thickness5001000Dam: donor.thickness5001000Dam ?? layer.thickness5001000Dam,
    levels: donor.levels
  };
}

function rehydrateEntityLayers(
  entityLayers: readonly CoupledAtmosphericLayerSnapshot[],
  donorLayers: readonly CoupledAtmosphericLayerSnapshot[],
  preferRichDonorLevels = false
): CoupledAtmosphericLayerSnapshot[] {
  if (!donorLayers || donorLayers.length === 0) {
    return [...entityLayers];
  }
  if (!entityLayers || entityLayers.length === 0) {
    return [...donorLayers];
  }

  return entityLayers.map((layer) => {
    const donor = findMatchingDonorLayer(layer, donorLayers);
    const hasLevels = Boolean(layer.levels && layer.levels.length > 0);
    const donorHasRicherLevels = Boolean(
      preferRichDonorLevels &&
        donor?.levels &&
        donor.levels.length > (layer.levels?.length ?? 0)
    );
    if (hasLevels && !donorHasRicherLevels) {
      return layer;
    }
    if (!donor || !donor.levels || donor.levels.length === 0) {
      return layer;
    }
    if (preferRichDonorLevels && donorHasRicherLevels) {
      return mergeLayerPreservingDonorNwp(layer, donor);
    }
    return {
      ...donor,
      ...layer,
      muCapeJkg: layer.muCapeJkg ?? donor.muCapeJkg,
      sbCapeJkg: layer.sbCapeJkg ?? donor.sbCapeJkg,
      mlCapeJkg: layer.mlCapeJkg ?? donor.mlCapeJkg,
      dcapeJkg: layer.dcapeJkg ?? donor.dcapeJkg,
      srh01M2s2: layer.srh01M2s2 ?? donor.srh01M2s2,
      srh03M2s2: layer.srh03M2s2 ?? donor.srh03M2s2,
      scp: layer.scp ?? donor.scp,
      stp: layer.stp ?? donor.stp,
      showalterIndex: layer.showalterIndex ?? donor.showalterIndex,
      totalTotals: layer.totalTotals ?? donor.totalTotals,
      sweatIndex: layer.sweatIndex ?? donor.sweatIndex,
      thickness5001000Dam: layer.thickness5001000Dam ?? donor.thickness5001000Dam,
      verticalVelocity700Ms: layer.verticalVelocity700Ms ?? donor.verticalVelocity700Ms,
      levels: donor.levels
    };
  });
}

function collectDonorLayers(
  intel?: RadarSystemIntelligencePayload | null
): CoupledAtmosphericLayerSnapshot[] {
  if (!intel) return [];
  for (const m of intel.extractedMasses) {
    if (m.coupledLayers && m.coupledLayers.some((l) => l.levels && l.levels.length > 0)) {
      return m.coupledLayers;
    }
  }
  for (const h of intel.initiationHotspots) {
    if (h.coupledLayers && h.coupledLayers.some((l) => l.levels && l.levels.length > 0)) {
      return h.coupledLayers;
    }
  }
  return [];
}

/**
 * Merges `/api/weather` `bundleIntel` with live polled `/api/radar` `polledIntel`,
 * selecting the fresher payload by `generatedAtIso` (strictly province-matched!) while
 * preserving/rehydrating full `coupledLayers` (`Psfc -> 300 hPa`) from `bundleIntel` or
 * `fallbackHourlySoundings` whenever a lighter `/api/radar` poll arrives without full levels.
 */
export function mergeRadarSystemIntel(
  bundleIntel?: RadarSystemIntelligencePayload | null,
  polledIntel?: RadarSystemIntelligencePayload | null,
  fallbackHourlySoundings?: ReadonlyArray<ReadonlyArray<SoundingLevel>> | null,
  fallbackHourly?: ReadonlyArray<HourlyPoint> | null,
  expectedProvinceCode?: string | null
): RadarSystemIntelligencePayload | null {
  const expectedPc = normalizeProvinceCode(expectedProvinceCode);

  const isProvinceAllowed = (
    payload?: RadarSystemIntelligencePayload | null
  ): payload is RadarSystemIntelligencePayload => {
    if (!payload) return false;
    const pCode = normalizeProvinceCode(payload.provinceCode);
    if (expectedPc && pCode && pCode !== expectedPc) {
      return false;
    }
    if (expectedPc && expectedPc !== "TR-16" && pCode === "TR-16") {
      return false;
    }
    return true;
  };

  const validBundle = isProvinceAllowed(bundleIntel) ? bundleIntel : null;
  const validPolled = isProvinceAllowed(polledIntel) ? polledIntel : null;

  let chosen: RadarSystemIntelligencePayload | null = null;
  if (validBundle && validPolled) {
    const bundlePc = normalizeProvinceCode(validBundle.provinceCode);
    const polledPc = normalizeProvinceCode(validPolled.provinceCode);
    if (bundlePc && polledPc && bundlePc !== polledPc) {
      chosen = validBundle;
    } else {
      const bTs = Date.parse(validBundle.generatedAtIso);
      const pTs = Date.parse(validPolled.generatedAtIso);
      if (Number.isFinite(pTs) && Number.isFinite(bTs)) {
        chosen = pTs >= bTs ? validPolled : validBundle;
      } else if (Number.isFinite(pTs)) {
        chosen = validPolled;
      } else {
        chosen = validBundle;
      }
    }
  } else {
    chosen = validPolled ?? validBundle;
  }

  if (!chosen) return null;

  const bundleDonor = collectDonorLayers(validBundle);
  const fallbackLayers = buildFallbackCoupledLayersFromSoundings(
    fallbackHourlySoundings,
    fallbackHourly,
    4
  );
  const soundingDonor =
    bundleDonor.length > 0 ? bundleDonor : fallbackLayers;

  if (soundingDonor.length === 0) {
    return chosen;
  }

  const preferRichDonorLevels =
    chosen === validPolled && (bundleDonor.length > 0 || fallbackLayers.length > 0);
  const maxLevelCount = (layers: readonly CoupledAtmosphericLayerSnapshot[]): number => {
    let max = 0;
    for (const l of layers) {
      const len = l.levels?.length ?? 0;
      if (len > max) max = len;
    }
    return max;
  };
  const preferredDonor =
    fallbackLayers.length > 0 &&
    (bundleDonor.length === 0 ||
      maxLevelCount(fallbackLayers) > maxLevelCount(bundleDonor))
      ? fallbackLayers
      : soundingDonor;
  const preferredMaxLevels = maxLevelCount(preferredDonor);

  const resolveEntityDonor = (
    entityLayersFromBundle?: CoupledAtmosphericLayerSnapshot[]
  ): CoupledAtmosphericLayerSnapshot[] => {
    if (
      entityLayersFromBundle &&
      entityLayersFromBundle.some((l) => l.levels && l.levels.length > 0) &&
      maxLevelCount(entityLayersFromBundle) >= preferredMaxLevels
    ) {
      return entityLayersFromBundle;
    }
    return preferredDonor;
  };

  const rehydratedMasses: RadarExtractedMass[] = chosen.extractedMasses.map((m) => {
    const bundleMatch = validBundle?.extractedMasses.find((bm) => bm.id === m.id);
    return {
      ...m,
      coupledLayers: rehydrateEntityLayers(
        m.coupledLayers,
        resolveEntityDonor(bundleMatch?.coupledLayers),
        preferRichDonorLevels
      )
    };
  });
  const rehydratedHotspots: MassInitiationHotspot[] = chosen.initiationHotspots.map((h) => {
    const bundleMatch = validBundle?.initiationHotspots.find((bh) => bh.id === h.id);
    return {
      ...h,
      coupledLayers: rehydrateEntityLayers(
        h.coupledLayers,
        resolveEntityDonor(bundleMatch?.coupledLayers),
        preferRichDonorLevels
      )
    };
  });

  return {
    ...chosen,
    extractedMasses: rehydratedMasses,
    initiationHotspots: rehydratedHotspots
  };
}

const REGIME_BADGE_STYLES: Readonly<Record<RadarSystemRegime, RegimeBadgeStyle>> = Object.freeze({
  SYNOPTIC_FRONTAL_BAND: {
    labelTr: "Sinoptik Cephesel Bant",
    shortLabelTr: "Cephe Bandı",
    borderHex: "#38bdf8",
    bgHex: "rgba(12, 74, 110, 0.88)",
    textHex: "#e0f2fe",
    accentHex: "#38bdf8",
    badgeClass: "border-sky-400/45 bg-sky-500/15 text-sky-200"
  },
  STRATIFORM_SHIELD: {
    labelTr: "Stratiform Yayılı Yağış Kalkanı",
    shortLabelTr: "Stratiform Kalkan",
    borderHex: "#2dd4bf",
    bgHex: "rgba(17, 94, 89, 0.86)",
    textHex: "#ccfbf1",
    accentHex: "#2dd4bf",
    badgeClass: "border-teal-400/45 bg-teal-500/15 text-teal-200"
  },
  CONVECTIVE_CELLULAR: {
    labelTr: "Hücresel Konvektif Sistem",
    shortLabelTr: "Hücresel Konvektif",
    borderHex: "#f97316",
    bgHex: "rgba(124, 45, 18, 0.90)",
    textHex: "#ffedd5",
    accentHex: "#fb923c",
    badgeClass: "border-orange-400/50 bg-orange-500/15 text-orange-200"
  },
  SQUALL_LINE_BOW: {
    labelTr: "Squall Line / Bora Hattı",
    shortLabelTr: "Bora Hattı",
    borderHex: "#f43f5e",
    bgHex: "rgba(136, 19, 55, 0.92)",
    textHex: "#ffe4e6",
    accentHex: "#fb7185",
    badgeClass: "border-rose-400/55 bg-rose-500/20 text-rose-100"
  },
  CRYOSPHERE_DEK_BAND: {
    labelTr: "Kriyosfer / Deniz Etkisi (DEK) Bandı",
    shortLabelTr: "Kriyosfer / DEK",
    borderHex: "#7dd3fc",
    bgHex: "rgba(8, 47, 73, 0.92)",
    textHex: "#e0f2fe",
    accentHex: "#7dd3fc",
    badgeClass: "border-cyan-400/50 bg-cyan-500/15 text-cyan-100"
  },
  OROGRAPHIC_SLOPE_CELL: {
    labelTr: "Orografik Yamaç Konveksiyonu",
    shortLabelTr: "Orografik Hücre",
    borderHex: "#f59e0b",
    bgHex: "rgba(120, 53, 15, 0.88)",
    textHex: "#fef3c7",
    accentHex: "#fbbf24",
    badgeClass: "border-amber-400/50 bg-amber-500/15 text-amber-200"
  },
  MIXED_TRANSITION: {
    labelTr: "Karma Geçiş Sistemi",
    shortLabelTr: "Karma Geçiş",
    borderHex: "#818cf8",
    bgHex: "rgba(49, 46, 129, 0.88)",
    textHex: "#e0e7ff",
    accentHex: "#a5b4fc",
    badgeClass: "border-indigo-400/45 bg-indigo-500/15 text-indigo-200"
  },
  CLEAR_MONITORING: {
    labelTr: "Açık Sektör · Oluşum Taraması",
    shortLabelTr: "Oluşum Taraması",
    borderHex: "#34d399",
    bgHex: "rgba(6, 78, 59, 0.86)",
    textHex: "#d1fae5",
    accentHex: "#34d399",
    badgeClass: "border-emerald-400/40 bg-emerald-500/12 text-emerald-200"
  }
});

export function formatSystemRegimeLabelTr(regime?: RadarSystemRegime | null): string {
  if (!regime) return REGIME_BADGE_STYLES.CLEAR_MONITORING.labelTr;
  return REGIME_BADGE_STYLES[regime]?.labelTr ?? regime;
}

export function getRegimeBadgeStyle(regime?: RadarSystemRegime | null): RegimeBadgeStyle {
  if (!regime) return REGIME_BADGE_STYLES.CLEAR_MONITORING;
  return REGIME_BADGE_STYLES[regime] ?? REGIME_BADGE_STYLES.CLEAR_MONITORING;
}

export function formatLifecycleStageTr(stage: MassLifecycleStage): string {
  switch (stage) {
    case "INITIATION":
      return "Oluşum Başlangıcı";
    case "INTENSIFYING":
      return "Güçleniyor";
    case "MATURE":
      return "Olgun / Zirve";
    case "WEAKENING":
      return "Zayıflıyor";
    case "DISSIPATED":
      return "Bozuldu / Dağıldı";
  }
}

export function formatDissipationReasonBadgeTr(code: DissipationReasonCode): string {
  switch (code) {
    case "DRY_ENTRAINMENT":
      return "Kuru Hava Sürüklenmesi";
    case "CIN_CAP_SUBSIDENCE":
      return "CIN Kapağı & Alçalma";
    case "OROGRAPHIC_RAIN_SHADOW":
      return "Orografik Yağış Gölgesi";
    case "SHEAR_TEARING":
      return "Aşırı Shear Parçalanması";
    case "CAPE_EXHAUSTION":
      return "CAPE Tükenmesi";
    case "DIURNAL_STABILIZATION":
      return "Diurnal Kararlılaşma";
    case "DOMAIN_EXIT":
      return "Sektör Çıkışı";
    case "SUSTAINED_ACTIVE":
      return "Ufuk Boyunca Aktif";
  }
}

export function getDbzStrokeColorHex(dbz: number): string {
  if (dbz >= 52) return "#f43f5e";
  if (dbz >= 44) return "#f97316";
  if (dbz >= 36) return "#facc15";
  if (dbz >= 26) return "#2dd4bf";
  return "#38bdf8";
}

/**
 * Checks whether a polled `/api/radar` `systemIntel` payload is spatially, provincially,
 * and elevation-wise compatible with the active target location.
 * Enforces `|Δcoord| <= 0.25°`, province match (when both known), and `|Δelev| <= 65 m`
 * (when both elevations are finite) — NEVER bypassing `TR-16`.
 */
export function isPolledCoordCompatible(
  polledIntel: Pick<RadarSystemIntelligencePayload, "targetLat" | "targetLon" | "provinceCode"> | null | undefined,
  targetLat: number,
  targetLon: number,
  targetProvinceCode?: string | null,
  targetElevationM?: number | null,
  polledElevationM?: number | null
): boolean {
  if (!polledIntel) return false;
  if (
    typeof targetLat !== "number" ||
    !Number.isFinite(targetLat) ||
    typeof targetLon !== "number" ||
    !Number.isFinite(targetLon) ||
    typeof polledIntel.targetLat !== "number" ||
    !Number.isFinite(polledIntel.targetLat) ||
    typeof polledIntel.targetLon !== "number" ||
    !Number.isFinite(polledIntel.targetLon)
  ) {
    return false;
  }

  const coordDist = Math.hypot(
    targetLat - polledIntel.targetLat,
    targetLon - polledIntel.targetLon
  );
  if (!Number.isFinite(coordDist) || coordDist > 0.25) {
    return false;
  }

  const targetPc = normalizeProvinceCode(targetProvinceCode);
  const polledPc = normalizeProvinceCode(polledIntel.provinceCode);
  if (targetPc && polledPc && targetPc !== polledPc) {
    return false;
  }

  if (
    typeof targetElevationM === "number" &&
    Number.isFinite(targetElevationM) &&
    typeof polledElevationM === "number" &&
    Number.isFinite(polledElevationM) &&
    Math.abs(targetElevationM - polledElevationM) > 65
  ) {
    return false;
  }

  return true;
}

/**
 * Builds the deep-link URL to Modeller (`/lab`) for a specific target location, coupled forecast hour,
 * selected mass/hotspot ID, and optional pressure layer row (`labLayer` in hPa).
 * Uses `buildLocationHref("/lab", targetLoc, { baseSearch })` so `pc` never leaks into browser URLs.
 */
export function buildModellerDeepLinkHref(
  targetLoc: GeoLocation,
  coupledHourIso: string,
  massOrHotspotId?: string | null,
  layerPressureHpa?: number | null
): string {
  const qs = new URLSearchParams();
  if (coupledHourIso && coupledHourIso.trim()) {
    qs.set("labHour", coupledHourIso.trim());
  }
  qs.set("labSource", "radar");
  if (massOrHotspotId && massOrHotspotId.trim()) {
    qs.set("labMass", massOrHotspotId.trim());
  }
  if (
    typeof layerPressureHpa === "number" &&
    Number.isFinite(layerPressureHpa) &&
    layerPressureHpa >= 100 &&
    layerPressureHpa <= 1100
  ) {
    qs.set("labLayer", String(Math.round(layerPressureHpa)));
  }
  const safeLat = Number.isFinite(targetLoc.lat) ? clamp(targetLoc.lat, -90, 90) : 0;
  const safeLon = Number.isFinite(targetLoc.lon) ? wrapLon(targetLoc.lon) : 0;
  const safeName =
    typeof targetLoc.name === "string" && targetLoc.name.trim().length > 0
      ? targetLoc.name.trim()
      : `${safeLat.toFixed(2)}°, ${safeLon.toFixed(2)}°`;
  const safeLoc: GeoLocation = {
    ...targetLoc,
    name: safeName,
    lat: safeLat,
    lon: safeLon,
    elevation:
      typeof targetLoc.elevation === "number" && Number.isFinite(targetLoc.elevation)
        ? Math.round(targetLoc.elevation)
        : undefined
  };
  return buildLocationHref("/lab", safeLoc, { baseSearch: qs });
}

/**
 * Screen-space collision avoidance for initiation hotspot pulses so they never overlap
 * Bursa warning symbols or each other on the live radar canvas.
 */
export interface RadarLabelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function formatCompactHotspotPlaceNameTr(nameTr: string): string {
  const raw = String(nameTr || "").trim();
  if (!raw) return "";
  const cleaned = raw
    .replace(/\(([^)]+)\)/g, "$1")
    .replace(/\s*\/\s*[^/\s]+/g, "")
    .replace(/(?:^|\s)(?:Açıkları|Konverjansı|Geçidi|Yamacı|Körfez)(?=$|\s)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return raw.slice(0, 18);
  return cleaned.length > 20 ? `${cleaned.slice(0, 19).trimEnd()}…` : cleaned;
}

export function formatCompactHotspotPillTr(
  hotspot: Pick<MassInitiationHotspot, "nameTr" | "initiationConfidencePct" | "expectedOnsetMin">,
  compact = false
): string {
  const place = formatCompactHotspotPlaceNameTr(hotspot.nameTr);
  const conf = Math.round(finiteOr(hotspot.initiationConfidencePct, 0));
  if (compact) {
    return `${place} %${conf}`;
  }
  const onset = Math.max(0, Math.round(finiteOr(hotspot.expectedOnsetMin, 0)));
  return `${place} %${conf} +${onset}d`;
}

export function estimateRadarPillSize(
  text: string,
  opts?: {
    charPx?: number;
    extraPx?: number;
    heightPx?: number;
    minWidthPx?: number;
    maxWidthPx?: number;
  }
): { width: number; height: number } {
  const charPx = opts?.charPx ?? 6.4;
  const extraPx = opts?.extraPx ?? 24;
  const height = opts?.heightPx ?? 21;
  const minW = opts?.minWidthPx ?? 34;
  const maxW = opts?.maxWidthPx ?? 220;
  const raw = Math.ceil(String(text || "").length * charPx + extraPx);
  return {
    width: Math.max(minW, Math.min(maxW, raw)),
    height
  };
}

export function getRadarHudReservedRects(
  viewportWidth: number,
  viewportHeight: number,
  options?: {
    showIntelPill?: boolean;
    showBursaPill?: boolean;
  }
): RadarLabelRect[] {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    return [];
  }
  const isCompact = viewportWidth < 640;
  const rects: RadarLabelRect[] = [];

  // Top-left slim HUD chip bar (+ optional Intel & Bursa chips)
  const topLeftBottom =
    options?.showIntelPill && options?.showBursaPill
      ? isCompact
        ? 98
        : 76
      : options?.showIntelPill || options?.showBursaPill
        ? isCompact
          ? 74
          : 66
        : 48;
  rects.push({
    left: 6,
    top: 6,
    right: isCompact ? viewportWidth - 6 : Math.min(viewportWidth - 6, Math.max(360, Math.round(viewportWidth * 0.62))),
    bottom: Math.min(viewportHeight - 40, topLeftBottom)
  });

  // Top-right desktop layer selector strip
  if (!isCompact) {
    rects.push({
      left: Math.max(8, viewportWidth - 315),
      top: 6,
      right: viewportWidth - 6,
      bottom: 46
    });
  }

  // Bottom playback timeline bar
  rects.push({
    left: 6,
    top: Math.max(0, viewportHeight - 54),
    right: viewportWidth - 6,
    bottom: viewportHeight
  });

  // Bottom-right zoom + focus (+ drag on mobile) dock
  rects.push({
    left: Math.max(8, viewportWidth - (isCompact ? 192 : 124)),
    top: Math.max(0, viewportHeight - 98),
    right: viewportWidth - 6,
    bottom: Math.max(0, viewportHeight - 50)
  });

  return rects;
}

function rectsOverlapWithGap(
  a: RadarLabelRect,
  b: RadarLabelRect,
  gapPx: number
): boolean {
  return !(
    a.right + gapPx <= b.left ||
    b.right + gapPx <= a.left ||
    a.bottom + gapPx <= b.top ||
    b.bottom + gapPx <= a.top
  );
}

export class RadarLabelCollider {
  private readonly width: number;
  private readonly height: number;
  private readonly occupied: RadarLabelRect[];
  private readonly edgePadX: number;
  private readonly edgePadY: number;

  constructor(params: {
    viewportWidth: number;
    viewportHeight: number;
    reservedRects?: readonly RadarLabelRect[];
    edgePadX?: number;
    edgePadY?: number;
  }) {
    this.width = Math.max(1, params.viewportWidth);
    this.height = Math.max(1, params.viewportHeight);
    this.occupied = [...(params.reservedRects ?? [])];
    this.edgePadX = params.edgePadX ?? 8;
    this.edgePadY = params.edgePadY ?? 8;
  }

  private fitsCanvas(rect: RadarLabelRect): boolean {
    return (
      rect.left >= this.edgePadX &&
      rect.right <= this.width - this.edgePadX &&
      rect.top >= this.edgePadY &&
      rect.bottom <= this.height - this.edgePadY
    );
  }

  reserveBoxRaw(rect: RadarLabelRect): void {
    this.occupied.push(rect);
  }

  reservePointCircle(x: number, y: number, radiusPx = 14): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.occupied.push({
      left: x - radiusPx,
      top: y - radiusPx,
      right: x + radiusPx,
      bottom: y + radiusPx
    });
  }

  tryPlaceCentered(
    x: number,
    y: number,
    width: number,
    height: number,
    gapPx = 5
  ): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0) {
      return false;
    }
    const rect: RadarLabelRect = {
      left: x - width / 2,
      top: y - height / 2,
      right: x + width / 2,
      bottom: y + height / 2
    };
    if (!this.fitsCanvas(rect)) return false;
    for (const occ of this.occupied) {
      if (rectsOverlapWithGap(rect, occ, gapPx)) return false;
    }
    this.occupied.push(rect);
    return true;
  }

  tryPlaceBox(
    left: number,
    top: number,
    width: number,
    height: number,
    gapPx = 5
  ): boolean {
    if (!Number.isFinite(left) || !Number.isFinite(top) || width <= 0 || height <= 0) {
      return false;
    }
    const rect: RadarLabelRect = {
      left,
      top,
      right: left + width,
      bottom: top + height
    };
    if (!this.fitsCanvas(rect)) return false;
    for (const occ of this.occupied) {
      if (rectsOverlapWithGap(rect, occ, gapPx)) return false;
    }
    this.occupied.push(rect);
    return true;
  }
}

export function declutterInitiationHotspots(params: {
  hotspots: readonly MassInitiationHotspot[];
  projectToScreen: (lat: number, lon: number) => { x: number; y: number };
  viewportWidth: number;
  viewportHeight: number;
  zoom: number;
  occupiedPoints?: ReadonlyArray<{ x: number; y: number }>;
  minDistPx?: number;
  occupiedMinDistPx?: number;
  selectedHotspotId?: string | null;
}): DeclutteredHotspotsResult {
  const {
    hotspots,
    projectToScreen,
    viewportWidth,
    viewportHeight,
    zoom,
    occupiedPoints = [],
    minDistPx,
    occupiedMinDistPx,
    selectedHotspotId
  } = params;

  if (
    !hotspots ||
    hotspots.length === 0 ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return { visible: [], suppressed: [], totalInViewport: 0 };
  }

  const effectiveMinDistPx =
    typeof minDistPx === "number" && Number.isFinite(minDistPx)
      ? Math.max(0, minDistPx)
      : zoom <= 6
        ? 24
        : zoom === 7
          ? 30
          : 38;

  const effectiveOccupiedDistPx =
    typeof occupiedMinDistPx === "number" && Number.isFinite(occupiedMinDistPx)
      ? Math.max(0, occupiedMinDistPx)
      : zoom <= 6
        ? 22
        : 28;

  const selectedId =
    typeof selectedHotspotId === "string" && selectedHotspotId.trim().length > 0
      ? selectedHotspotId.trim()
      : null;

  const finiteOccupiedPoints = occupiedPoints.filter(
    (occ) => occ && Number.isFinite(occ.x) && Number.isFinite(occ.y)
  );

  const sorted = [...hotspots].sort((a, b) => {
    if (selectedId) {
      const aSel = a.id === selectedId ? 1 : 0;
      const bSel = b.id === selectedId ? 1 : 0;
      if (bSel !== aSel) return bSel - aSel;
    }
    const confDiff =
      finiteOr(b.initiationConfidencePct, 0) - finiteOr(a.initiationConfidencePct, 0);
    if (confDiff !== 0) return confDiff;
    const dbzDiff = finiteOr(b.peakDbzExpected, 0) - finiteOr(a.peakDbzExpected, 0);
    if (dbzDiff !== 0) return dbzDiff;
    const onsetDiff =
      finiteOr(a.expectedOnsetMin, Number.MAX_SAFE_INTEGER) -
      finiteOr(b.expectedOnsetMin, Number.MAX_SAFE_INTEGER);
    if (onsetDiff !== 0) return onsetDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const visible: ProjectedInitiationHotspot[] = [];
  const suppressed: ProjectedInitiationHotspot[] = [];

  for (const hotspot of sorted) {
    if (!Number.isFinite(hotspot.lat) || !Number.isFinite(hotspot.lon)) {
      continue;
    }
    const pt = projectToScreen(hotspot.lat, hotspot.lon);
    if (
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      pt.x < 24 ||
      pt.x > viewportWidth - 24 ||
      pt.y < 56 ||
      pt.y > viewportHeight - 60
    ) {
      continue;
    }

    const projected: ProjectedInitiationHotspot = {
      hotspot,
      x: pt.x,
      y: pt.y
    };

    const isSelected = Boolean(selectedId && hotspot.id === selectedId);
    const overlapsOccupied = finiteOccupiedPoints.some(
      (occ) => Math.hypot(occ.x - pt.x, occ.y - pt.y) < effectiveOccupiedDistPx
    );
    const overlapsVisible = visible.some(
      (kept) => Math.hypot(kept.x - pt.x, kept.y - pt.y) < effectiveMinDistPx
    );

    if (!isSelected && (overlapsOccupied || overlapsVisible)) {
      suppressed.push(projected);
    } else {
      visible.push(projected);
    }
  }

  return {
    visible,
    suppressed,
    totalInViewport: visible.length + suppressed.length
  };
}

export function formatCoupledPressureHeader(
  surfacePressureHpa: number,
  unit: UnitSystem
): string {
  return `${formatPressure(surfacePressureHpa, unit)} → ${formatPressure(300, unit)}`;
}

export type IncomingMassHitStatus = "overhead" | "direct_hit" | "near_miss";

export interface IncomingMassLocationEta {
  id: string;
  selectableIntelId: string | null;
  coupledHourIdx: number;
  kind: "mass" | "hotspot" | "lightning_cell";
  labelTr: string;
  regime: RadarSystemRegime | null;
  hitStatus: IncomingMassHitStatus;
  etaMinutes: number;
  etaWindowLabelTr: string;
  closestApproachMin: number;
  distanceKm: number;
  currentDistanceKm: number | null;
  corridorRadiusKm: number;
  projectedDbzAtArrival: number;
  projectedRateMmHr: number;
  projectedPhase: PrecipPhase | null;
  stage: MassLifecycleStage | null;
  confidencePct: number | null;
  mechanismNoteTr: string | null;
}

function localOffsetKm(
  lat: number,
  lon: number,
  refLat: number,
  refLon: number
): { dxKm: number; dyKm: number; distKm: number } {
  const safeRefLat = clamp(refLat, -85, 85);
  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * Math.max(0.2, Math.cos((safeRefLat * Math.PI) / 180));
  let dLon = wrapLon(lon) - wrapLon(refLon);
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const dxKm = dLon * kmPerDegLon;
  const dyKm = (clamp(lat, -90, 90) - safeRefLat) * kmPerDegLat;
  return { dxKm, dyKm, distKm: Math.hypot(dxKm, dyKm) };
}

export function formatIncomingEtaLabelTr(
  etaMinutes: number,
  hitStatus: IncomingMassHitStatus
): string {
  const safeMin = Math.max(0, Math.round(etaMinutes));
  if (hitStatus === "overhead" || safeMin <= 3) {
    return "Şu an üzerinde";
  }
  if (safeMin < 60) {
    return `~${safeMin} dk`;
  }
  const hrs = Math.floor(safeMin / 60);
  const mins = safeMin % 60;
  return mins === 0 ? `~${hrs} sa` : `~${hrs} sa ${mins} dk`;
}

function evaluateWaypointsForLocation(params: {
  id: string;
  selectableIntelId: string;
  kind: "mass" | "hotspot";
  labelTr: string;
  regime: RadarSystemRegime;
  waypoints: readonly LifecycleWaypoint[];
  fallbackLat: number;
  fallbackLon: number;
  fallbackDbz: number;
  fallbackPhase: PrecipPhase | null;
  confidencePct: number | null;
  mechanismNoteTr: string | null;
  targetLat: number;
  targetLon: number;
  maxHorizonMin: number;
  nearMissMaxKm: number;
}): IncomingMassLocationEta | null {
  const {
    id,
    selectableIntelId,
    kind,
    labelTr,
    regime,
    waypoints,
    fallbackLat,
    fallbackLon,
    fallbackDbz,
    fallbackPhase,
    confidencePct,
    mechanismNoteTr,
    targetLat,
    targetLon,
    maxHorizonMin,
    nearMissMaxKm
  } = params;

  const validWps = waypoints.filter(isValidWaypoint);
  const currentDistKm =
    Number.isFinite(fallbackLat) && Number.isFinite(fallbackLon)
      ? Number(localOffsetKm(fallbackLat, fallbackLon, targetLat, targetLon).distKm.toFixed(1))
      : null;

  if (validWps.length === 0) {
    if (currentDistKm !== null && currentDistKm <= 10 && fallbackDbz >= 14) {
      return {
        id,
        selectableIntelId,
        coupledHourIdx: 0,
        kind,
        labelTr,
        regime,
        hitStatus: "overhead",
        etaMinutes: 0,
        etaWindowLabelTr: "Şu an üzerinde",
        closestApproachMin: 0,
        distanceKm: currentDistKm,
        currentDistanceKm: currentDistKm,
        corridorRadiusKm: 10,
        projectedDbzAtArrival: Math.round(fallbackDbz),
        projectedRateMmHr: Number(dbzToRainRateMmHr(fallbackDbz).toFixed(1)),
        projectedPhase: fallbackPhase,
        stage: "MATURE",
        confidencePct,
        mechanismNoteTr
      };
    }
    return null;
  }

  const first = validWps[0];
  const firstPos = localOffsetKm(first.lat, first.lon, targetLat, targetLon);
  const firstRadius = Math.max(6, finiteOr(first.corridorRadiusKm, 10));
  if (
    first.offsetMin <= 5 &&
    firstPos.distKm <= firstRadius &&
    first.stage !== "DISSIPATED" &&
    finiteOr(first.projectedDbz, 0) >= 14
  ) {
    const dbz = Math.round(finiteOr(first.projectedDbz, fallbackDbz));
    return {
      id,
      selectableIntelId,
      coupledHourIdx: first.coupledHourIdx,
      kind,
      labelTr,
      regime,
      hitStatus: "overhead",
      etaMinutes: 0,
      etaWindowLabelTr: "Şu an üzerinde",
      closestApproachMin: Math.round(Math.max(0, first.offsetMin)),
      distanceKm: Number(firstPos.distKm.toFixed(1)),
      currentDistanceKm: currentDistKm ?? Number(firstPos.distKm.toFixed(1)),
      corridorRadiusKm: Number(firstRadius.toFixed(1)),
      projectedDbzAtArrival: dbz,
      projectedRateMmHr: Number(
        finiteOr(first.projectedRateMmHr, dbzToRainRateMmHr(dbz)).toFixed(1)
      ),
      projectedPhase: first.projectedPhase ?? fallbackPhase,
      stage: first.stage,
      confidencePct,
      mechanismNoteTr
    };
  }

  interface CandidateHit {
    hitStatus: IncomingMassHitStatus;
    etaMinutes: number;
    closestApproachMin: number;
    distanceKm: number;
    corridorRadiusKm: number;
    projectedDbzAtArrival: number;
    projectedRateMmHr: number;
    projectedPhase: PrecipPhase | null;
    stage: MassLifecycleStage;
    coupledHourIdx: number;
  }

  let bestDirectHit: CandidateHit | null = null;
  let bestNearMiss: CandidateHit | null = null;

  for (let i = 0; i < validWps.length - 1; i++) {
    const a = validWps[i];
    const b = validWps[i + 1];
    if (a.offsetMin > maxHorizonMin) break;
    if (a.stage === "DISSIPATED" && b.stage === "DISSIPATED") continue;

    const aDbz = finiteOr(a.projectedDbz, 0);
    const bDbz = finiteOr(b.projectedDbz, 0);
    if (aDbz < 14 && bDbz < 14) continue;

    const aPos = localOffsetKm(a.lat, a.lon, targetLat, targetLon);
    const bPos = localOffsetKm(b.lat, b.lon, targetLat, targetLon);
    const vx = bPos.dxKm - aPos.dxKm;
    const vy = bPos.dyKm - aPos.dyKm;
    const v2 = vx * vx + vy * vy;
    const fracClosest =
      v2 < 1e-6 ? 0 : clamp(-(aPos.dxKm * vx + aPos.dyKm * vy) / v2, 0, 1);

    const closestDx = aPos.dxKm + vx * fracClosest;
    const closestDy = aPos.dyKm + vy * fracClosest;
    const closestDist = Math.hypot(closestDx, closestDy);
    const closestOffset = a.offsetMin + (b.offsetMin - a.offsetMin) * fracClosest;
    if (closestOffset > maxHorizonMin) continue;

    const aRad = Math.max(5, finiteOr(a.corridorRadiusKm, 9));
    const bRad = Math.max(5, finiteOr(b.corridorRadiusKm, 9));
    const closestRad = aRad + (bRad - aRad) * fracClosest;
    const closestDbz = aDbz + (bDbz - aDbz) * fracClosest;
    const closestStage = fracClosest >= 0.5 ? b.stage : a.stage;

    if (closestStage === "DISSIPATED" || closestDbz < 14) continue;

    if (closestDist <= closestRad) {
      // Find earliest entry into corridor on [0, fracClosest]
      let entryFrac = fracClosest;
      for (let step = 0; step <= 8; step++) {
        const f = (fracClosest * step) / 8;
        const d = Math.hypot(aPos.dxKm + vx * f, aPos.dyKm + vy * f);
        const r = aRad + (bRad - aRad) * f;
        const dbzAtF = aDbz + (bDbz - aDbz) * f;
        const stageAtF = f >= 0.5 ? b.stage : a.stage;
        if (d <= r && stageAtF !== "DISSIPATED" && dbzAtF >= 14) {
          entryFrac = f;
          break;
        }
      }
      const entryOffset = a.offsetMin + (b.offsetMin - a.offsetMin) * entryFrac;
      const entryDbz = aDbz + (bDbz - aDbz) * entryFrac;
      const entryRate = finiteOr(
        (a.projectedRateMmHr + (b.projectedRateMmHr - a.projectedRateMmHr) * entryFrac),
        dbzToRainRateMmHr(entryDbz)
      );
      const pick = entryFrac >= 0.5 ? b : a;
      const cand: CandidateHit = {
        hitStatus: entryOffset <= 3 ? "overhead" : "direct_hit",
        etaMinutes: Math.max(0, Math.round(entryOffset)),
        closestApproachMin: Math.max(0, Math.round(closestOffset)),
        distanceKm: Number(closestDist.toFixed(1)),
        corridorRadiusKm: Number(closestRad.toFixed(1)),
        projectedDbzAtArrival: Math.round(Math.max(entryDbz, closestDbz)),
        projectedRateMmHr: Number(Math.max(0.1, entryRate).toFixed(1)),
        projectedPhase: pick.projectedPhase ?? fallbackPhase,
        stage: pick.stage,
        coupledHourIdx: pick.coupledHourIdx
      };
      if (!bestDirectHit || cand.etaMinutes < bestDirectHit.etaMinutes) {
        bestDirectHit = cand;
      }
    } else if (closestDist <= nearMissMaxKm) {
      const pick = fracClosest >= 0.5 ? b : a;
      const closestRate = finiteOr(
        a.projectedRateMmHr + (b.projectedRateMmHr - a.projectedRateMmHr) * fracClosest,
        dbzToRainRateMmHr(closestDbz)
      );
      const cand: CandidateHit = {
        hitStatus: "near_miss",
        etaMinutes: Math.max(0, Math.round(closestOffset)),
        closestApproachMin: Math.max(0, Math.round(closestOffset)),
        distanceKm: Number(closestDist.toFixed(1)),
        corridorRadiusKm: Number(closestRad.toFixed(1)),
        projectedDbzAtArrival: Math.round(closestDbz),
        projectedRateMmHr: Number(Math.max(0.1, closestRate).toFixed(1)),
        projectedPhase: pick.projectedPhase ?? fallbackPhase,
        stage: pick.stage,
        coupledHourIdx: pick.coupledHourIdx
      };
      if (
        !bestNearMiss ||
        cand.distanceKm < bestNearMiss.distanceKm - 2 ||
        (Math.abs(cand.distanceKm - bestNearMiss.distanceKm) <= 2 &&
          cand.etaMinutes < bestNearMiss.etaMinutes)
      ) {
        bestNearMiss = cand;
      }
    }
  }

  const chosen = bestDirectHit ?? bestNearMiss;
  if (!chosen) return null;

  return {
    id,
    selectableIntelId,
    coupledHourIdx: chosen.coupledHourIdx,
    kind,
    labelTr,
    regime,
    hitStatus: chosen.hitStatus,
    etaMinutes: chosen.etaMinutes,
    etaWindowLabelTr: formatIncomingEtaLabelTr(chosen.etaMinutes, chosen.hitStatus),
    closestApproachMin: chosen.closestApproachMin,
    distanceKm: chosen.distanceKm,
    currentDistanceKm: currentDistKm,
    corridorRadiusKm: chosen.corridorRadiusKm,
    projectedDbzAtArrival: chosen.projectedDbzAtArrival,
    projectedRateMmHr: chosen.projectedRateMmHr,
    projectedPhase: chosen.projectedPhase,
    stage: chosen.stage,
    confidencePct,
    mechanismNoteTr
  };
}

/**
 * Computes which tracked radar masses, initiation hotspots, and approaching convective cells
 * are projected to pass over or near `(targetLat, targetLon)` within `maxHorizonMin`,
 * ordered by urgency (`overhead` -> soonest `etaMinutes` -> highest dBZ).
 */
export function computeIncomingMassesForLocation(params: {
  targetLat: number;
  targetLon: number;
  intel?: RadarSystemIntelligencePayload | null;
  convectiveCells?: ReadonlyArray<LightningCellVector> | null;
  maxHorizonMin?: number;
  nearMissMaxKm?: number;
  limit?: number;
}): IncomingMassLocationEta[] {
  const {
    targetLat,
    targetLon,
    intel,
    convectiveCells,
    maxHorizonMin = 180,
    nearMissMaxKm = 26,
    limit = 5
  } = params;

  if (!Number.isFinite(targetLat) || !Number.isFinite(targetLon)) {
    return [];
  }

  const results: IncomingMassLocationEta[] = [];

  if (intel) {
    for (const mass of intel.extractedMasses) {
      const hit = evaluateWaypointsForLocation({
        id: `incoming-mass-${mass.id}`,
        selectableIntelId: mass.id,
        kind: "mass",
        labelTr: mass.labelTr,
        regime: mass.regime,
        waypoints: mass.waypoints,
        fallbackLat: mass.centroidLat,
        fallbackLon: mass.centroidLon,
        fallbackDbz: mass.peakDbz,
        fallbackPhase: mass.waypoints[0]?.projectedPhase ?? null,
        confidencePct:
          typeof mass.localMotionConfidence === "number"
            ? Math.round(clamp(mass.localMotionConfidence, 0, 1) * 100)
            : null,
        mechanismNoteTr:
          mass.dissipationMinutes !== null && mass.dissipationMinutes <= maxHorizonMin
            ? `${Math.round(mass.dissipationMinutes)} dk sonra zayıflama öngörüsü`
            : mass.evolutionDriversTr?.[0] ?? null,
        targetLat,
        targetLon,
        maxHorizonMin,
        nearMissMaxKm
      });
      if (hit) results.push(hit);
    }

    for (const hs of intel.initiationHotspots) {
      const hit = evaluateWaypointsForLocation({
        id: `incoming-hs-${hs.id}`,
        selectableIntelId: hs.id,
        kind: "hotspot",
        labelTr: `Yeni Oluşum · ${formatCompactHotspotPlaceNameTr(hs.nameTr)}`,
        regime: hs.regime,
        waypoints: hs.waypoints,
        fallbackLat: hs.lat,
        fallbackLon: hs.lon,
        fallbackDbz: hs.peakDbzExpected,
        fallbackPhase: hs.expectedPhase,
        confidencePct: Math.round(clamp(hs.initiationConfidencePct, 0, 100)),
        mechanismNoteTr: hs.triggerMechanismTr,
        targetLat,
        targetLon,
        maxHorizonMin,
        nearMissMaxKm
      });
      if (hit) results.push(hit);
    }
  }

  if (convectiveCells && convectiveCells.length > 0) {
    for (const cell of convectiveCells) {
      if (
        !cell.approaching ||
        typeof cell.etaMinutes !== "number" ||
        !Number.isFinite(cell.etaMinutes) ||
        cell.etaMinutes < 0 ||
        cell.etaMinutes > maxHorizonMin
      ) {
        continue;
      }
      const etaMin = Math.round(cell.etaMinutes);
      const duplicateNearby = results.some(
        (existing) => Math.abs(existing.etaMinutes - etaMin) <= 15
      );
      if (duplicateNearby) continue;

      const hitStatus: IncomingMassHitStatus =
        cell.distanceKm <= 6 || etaMin <= 3 ? "overhead" : "direct_hit";
      const kindLabel =
        cell.kind === "thundersnow_dek"
          ? "Şimşekli DEK Hücresi"
          : cell.kind === "graupel_cell"
            ? "Graupel / Dolu Hücresi"
            : "Konvektif Fırtına Hücresi";
      results.push({
        id: `incoming-cell-${cell.id}`,
        selectableIntelId: null,
        coupledHourIdx: Math.min(3, Math.floor(etaMin / 60)),
        kind: "lightning_cell",
        labelTr: `${kindLabel} (${cell.compassTr})`,
        regime: cell.kind === "thundersnow_dek" ? "CRYOSPHERE_DEK_BAND" : "CONVECTIVE_CELLULAR",
        hitStatus,
        etaMinutes: etaMin,
        etaWindowLabelTr: formatIncomingEtaLabelTr(etaMin, hitStatus),
        closestApproachMin: etaMin,
        distanceKm: Number(cell.distanceKm.toFixed(1)),
        currentDistanceKm: Number(cell.distanceKm.toFixed(1)),
        corridorRadiusKm: 8,
        projectedDbzAtArrival: Math.round(cell.peakDbz),
        projectedRateMmHr: Number(dbzToRainRateMmHr(cell.peakDbz).toFixed(1)),
        projectedPhase: null,
        stage: "MATURE",
        confidencePct: null,
        mechanismNoteTr:
          cell.estFlashesPerMin > 0
            ? `${cell.estFlashesPerMin.toFixed(1)} çakım/dk elektrik aktivitesi`
            : null
      });
    }
  }

  const statusRank: Record<IncomingMassHitStatus, number> = {
    overhead: 0,
    direct_hit: 1,
    near_miss: 2
  };

  results.sort((a, b) => {
    const sr = statusRank[a.hitStatus] - statusRank[b.hitStatus];
    if (sr !== 0) return sr;
    if (a.etaMinutes !== b.etaMinutes) return a.etaMinutes - b.etaMinutes;
    return b.projectedDbzAtArrival - a.projectedDbzAtArrival;
  });

  return results.slice(0, Math.max(1, limit));
}
