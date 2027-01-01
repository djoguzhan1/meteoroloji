import { NextRequest, NextResponse } from "next/server";
import { isWithinBursaDomain } from "@/lib/bursa-mesh";
import {
  fetchBursa2dRadarNowcast,
  type Bursa2dRadarNowcastBundle
} from "@/lib/bursa-radar-2d";
import {
  evaluateBursaRadarWarningPayloadFromLedger,
  updateBursa24hAdaptiveRadarState,
  type Bursa22ThermoBaselineEntry
} from "@/lib/bursa-radar-adaptive";
import {
  flushAllPendingBursaRadarAdaptiveSync,
  flushPendingBursaRadarAdaptiveToCloud,
  hydrateBursaRadarAdaptiveFromCloud,
  loadBursaRadarAdaptiveLedger,
  saveBursaRadarAdaptiveLedger
} from "@/lib/bursa-radar-adaptive-store";
import { isCloudKvEnabled } from "@/lib/cloud-kv";
import {
  buildFreshnessMeta,
  reanchorWeatherBundleToNow
} from "@/lib/forecast-resilience";
import {
  findNearestTrCatalogEntry,
  getTrCatalogByProvince,
  getTrProvinceCenterEntry
} from "@/lib/provinces/catalog-1102";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "@/lib/provinces/geo-adm1-resolver";
import { isTrProvinceCode, type ProvinceCode } from "@/lib/provinces/types";
import type { SpatialTerrainCandidateInput } from "@/lib/radar-multi-brain";
import {
  analyzeRadarSystemIntelligence,
  buildFallbackSynopticContextForCoord,
  fetchLocalRadarPatchForCoord,
  localRadarPatchFromBursaBundle
} from "@/lib/radar-system-analyzer";
import {
  getWeatherSnapshotFromDisk,
  hydrateSnapshotShardFromCloud,
  MAX_ELEVATION_DELTA_CACHE_M
} from "@/lib/snapshot-store";
import {
  isSynopticCubeEnabled,
  readSynopticCubeForLocation
} from "@/lib/synoptic-cube";
import { fetchRadarMetadata } from "@/lib/weather";
import {
  BURSA_WMO_17116_ELEVATION_M,
  BURSA_WMO_17116_LAT,
  BURSA_WMO_17116_LON
} from "@/lib/weather-client";
import type {
  FreshnessStatus,
  HourlyPoint,
  RadarMetadata,
  RadarSystemIntelligencePayload,
  SoundingLevel
} from "@/lib/weather-types";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, must-revalidate"
} as const;

function stripSyntheticCoupledLevels(
  intel: RadarSystemIntelligencePayload
): RadarSystemIntelligencePayload {
  return {
    ...intel,
    extractedMasses: intel.extractedMasses.map((m) => ({
      ...m,
      coupledLayers: m.coupledLayers.map((l) => ({ ...l, levels: [] }))
    })),
    initiationHotspots: intel.initiationHotspots.map((h) => ({
      ...h,
      coupledLayers: h.coupledLayers.map((l) => ({ ...l, levels: [] }))
    }))
  };
}

function pickNearestBaselineEntry(
  points: Record<string, Bursa22ThermoBaselineEntry>,
  lat: number,
  lon: number
): Bursa22ThermoBaselineEntry | null {
  const vals = Object.values(points);
  if (vals.length === 0) return null;
  let best = vals[0];
  let bestDistSq = Infinity;
  for (const pt of vals) {
    const dLat = pt.lat - lat;
    const dLon = pt.lon - lon;
    const dSq = dLat * dLat + dLon * dLon;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = pt;
    }
  }
  return best;
}

function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLon = Math.sin(dLon * 0.5);
  const a =
    sinLat * sinLat +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLon * sinLon;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function resolveSteeringWindFromCache(
  cachedHourly: HourlyPoint[] | null,
  cachedHourlySoundings: SoundingLevel[][] | null
): { fromDeg: number; speedKt: number } {
  const snd0 = cachedHourlySoundings?.[0] ?? [];
  const l700 = snd0.find((l) => Math.abs(l.pressure - 700) <= 10);
  const l850 = snd0.find((l) => Math.abs(l.pressure - 850) <= 10);
  if (l700 && l850) {
    const r7 = (l700.windDirection * Math.PI) / 180;
    const r8 = (l850.windDirection * Math.PI) / 180;
    const u = -0.6 * l700.windSpeedKt * Math.sin(r7) - 0.4 * l850.windSpeedKt * Math.sin(r8);
    const v = -0.6 * l700.windSpeedKt * Math.cos(r7) - 0.4 * l850.windSpeedKt * Math.cos(r8);
    const spd = Math.hypot(u, v);
    if (Number.isFinite(spd) && spd > 1) {
      return {
        fromDeg: Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360),
        speedKt: Math.max(4, Number(spd.toFixed(1)))
      };
    }
  }
  const refLvl = l700 ?? l850;
  if (refLvl && Number.isFinite(refLvl.windDirection) && Number.isFinite(refLvl.windSpeedKt)) {
    return {
      fromDeg: Math.round(((refLvl.windDirection % 360) + 360) % 360),
      speedKt: Math.max(4, Number(refLvl.windSpeedKt.toFixed(1)))
    };
  }
  const hr0 = cachedHourly?.[0];
  if (hr0 && Number.isFinite(hr0.windDirection) && Number.isFinite(hr0.windSpeed)) {
    return {
      fromDeg: Math.round(((hr0.windDirection % 360) + 360) % 360),
      speedKt: Math.max(4, Number((hr0.windSpeed * 0.539957).toFixed(1)))
    };
  }
  return { fromDeg: 270, speedKt: 16 };
}

export async function GET(request?: NextRequest | Request) {
  try {
    const parsedUrl = request ? new URL(request.url) : null;
    const provinceParam = parsedUrl
      ? (parsedUrl.searchParams.get("province") ?? "").trim().toUpperCase()
      : "";
    const districtParam = parsedUrl
      ? (parsedUrl.searchParams.get("district") ?? "").trim()
      : "";
    const latRaw = parsedUrl ? parsedUrl.searchParams.get("lat") : null;
    const lonRaw = parsedUrl ? parsedUrl.searchParams.get("lon") : null;
    const elevRaw = parsedUrl ? parsedUrl.searchParams.get("elev") : null;
    const hasLatParam = latRaw !== null;
    const hasLonParam = lonRaw !== null;

    // Franken-coordinate firewall when lat or lon query params are supplied
    let hasCoords = false;
    let queryLat = BURSA_WMO_17116_LAT;
    let queryLon = BURSA_WMO_17116_LON;
    if (hasLatParam || hasLonParam) {
      const hasNonEmptyLat = hasLatParam && latRaw.trim() !== "";
      const hasNonEmptyLon = hasLonParam && lonRaw.trim() !== "";
      if (!hasNonEmptyLat || !hasNonEmptyLon) {
        return NextResponse.json(
          { error: "Eksik koordinat: lat ve lon birlikte verilmelidir." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      const parsedLat = Number(latRaw);
      const parsedLon = Number(lonRaw);
      if (
        !Number.isFinite(parsedLat) ||
        !Number.isFinite(parsedLon) ||
        parsedLat < -90 ||
        parsedLat > 90 ||
        parsedLon < -180 ||
        parsedLon > 180
      ) {
        return NextResponse.json(
          { error: "Geçersiz koordinat parametreleri." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      hasCoords = true;
      queryLat = parsedLat;
      queryLon = parsedLon;
    }

    let hasExplicitElev = false;
    let parsedElev: number | null = null;
    if (elevRaw !== null && elevRaw.trim() !== "") {
      const rawElevNum = Number(elevRaw.trim());
      if (!Number.isFinite(rawElevNum)) {
        return NextResponse.json(
          { error: "Geçersiz rakım (elev) parametresi." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      hasExplicitElev = true;
      parsedElev = Math.round(Math.max(-100, Math.min(6000, rawElevNum)));
    }

    let resolvedLocProvince: { provinceCode: ProvinceCode; provinceName?: string };
    let coordIsBursaDomain = true;
    if (hasCoords) {
      resolvedLocProvince = resolveProvinceCode({ lat: queryLat, lon: queryLon });
      coordIsBursaDomain =
        resolvedLocProvince.provinceCode === "TR-16" &&
        isWithinBursaDomain(queryLat, queryLon);
    } else if (provinceParam && isTrProvinceCode(provinceParam)) {
      const centerEntry = getTrProvinceCenterEntry(provinceParam);
      if (centerEntry) {
        queryLat = centerEntry.lat;
        queryLon = centerEntry.lon;
      }
      resolvedLocProvince = {
        provinceCode: provinceParam,
        provinceName: TR_PROVINCE_NAMES_BY_CODE[provinceParam]
      };
      coordIsBursaDomain = provinceParam === "TR-16";
    } else if (provinceParam === "GLOBAL") {
      resolvedLocProvince = { provinceCode: "GLOBAL", provinceName: "Global" };
      coordIsBursaDomain = false;
    } else {
      resolvedLocProvince = { provinceCode: "TR-16", provinceName: "Bursa" };
      coordIsBursaDomain = true;
    }

    const intelProvinceCode: ProvinceCode = resolvedLocProvince.provinceCode;
    const isBursaRadarQuery =
      provinceParam === "TR-16" && (!hasCoords || coordIsBursaDomain);
    const isIntelTr16 = intelProvinceCode === "TR-16" && coordIsBursaDomain;

    // Bare GET /api/radar (or ?province=TR-34 without lat/lon/elev) preserves exact public CDN behavior
    if (!isBursaRadarQuery && !hasCoords && !hasExplicitElev) {
      const meta = await fetchRadarMetadata();
      const freshnessStatus = meta.freshness?.status ?? "live";
      const isFullyLive = freshnessStatus === "live";
      return NextResponse.json(meta, {
        headers: {
          "Cache-Control": isFullyLive
            ? "public, s-maxage=120, stale-while-revalidate=300"
            : "no-store, must-revalidate",
          "X-Atmos-Freshness": freshnessStatus
        }
      });
    }

    const nowMs = Date.now();
    const fetchedMeta = await fetchRadarMetadata().catch(() => null);
    const meta: RadarMetadata = fetchedMeta ?? {
      host: "https://tilecache.rainviewer.com",
      generated: Math.floor(nowMs / 1000),
      lastPastIndex: 0,
      frames: [],
      freshness: buildFreshnessMeta(new Date(nowMs).toISOString(), nowMs, {
        status: "stale",
        sourceTier: "live",
        cachedAtMs: nowMs,
        staleReason: "Canlı radar servisi yanıt vermedi; katman sentezi korunuyor"
      })
    };
    const freshnessStatus = meta.freshness?.status ?? "live";
    const hasRadarFrames = meta.frames.length > 0;

    let bursaWarnings: RadarMetadata["bursaWarnings"] = undefined;
    let bursa2dFetched: Bursa2dRadarNowcastBundle | null = null;
    let freshBursaBaseline: Record<string, Bursa22ThermoBaselineEntry> | null = null;
    let lastKnownSteeringFromDeg = 270;
    let lastKnownSteeringSpeedKt = 16;

    if (isBursaRadarQuery) {
      await hydrateBursaRadarAdaptiveFromCloud();
      const ledger = loadBursaRadarAdaptiveLedger(nowMs);

      const pastIdx =
        meta.lastPastIndex !== undefined
          ? meta.lastPastIndex
          : Math.max(0, meta.frames.length - 1);
      const pastFrame = meta.frames[pastIdx];
      const newestPastFrameTimeMs =
        pastFrame && !pastFrame.isForecast && Number.isFinite(pastFrame.time)
          ? pastFrame.time * 1000
          : 0;

      const baseline = ledger.thermoBaseline22;
      const isBaselineFresh = Boolean(
        baseline &&
          baseline.expiresAtMs > nowMs &&
          Object.keys(baseline.points).length > 0
      );
      if (isBaselineFresh && baseline) {
        freshBursaBaseline = baseline.points;
        const refForSteer =
          baseline.points["osmangazi"] ?? Object.values(baseline.points)[0];
        if (refForSteer) {
          lastKnownSteeringFromDeg = refForSteer.windDirDeg;
          lastKnownSteeringSpeedKt = Math.max(8, refForSteer.windSpeedKmh * 0.539957);
        }
      } else if (ledger.activeSystem) {
        lastKnownSteeringFromDeg = ledger.activeSystem.trackedAdvectionFromDeg;
        lastKnownSteeringSpeedKt = Math.max(
          8,
          ledger.activeSystem.trackedAdvectionSpeedKmh * 0.539957
        );
      }

      bursaWarnings = evaluateBursaRadarWarningPayloadFromLedger({
        ledger,
        nowMs
      });

      if (
        newestPastFrameTimeMs > ledger.lastRadarFrameTimeMs &&
        isBaselineFresh &&
        baseline
      ) {
        const refPoint =
          baseline.points["osmangazi"] ?? Object.values(baseline.points)[0];
        const bursa2d = await fetchBursa2dRadarNowcast({
          lat: refPoint.lat,
          lon: refPoint.lon,
          steering: {
            steeringWindFromDeg: refPoint.windDirDeg,
            steeringWindSpeedKt: Math.max(8, refPoint.windSpeedKmh * 0.539957),
            surfaceTempC: refPoint.temp2mC,
            surfaceDewPointC: refPoint.dewPointC
          },
          includeAll22Points: true
        });
        bursa2dFetched = bursa2d;

        const has2dGrid = Boolean(
          bursa2d.targetNowcast.radarAvailable && bursa2d.stitchedCurrGrid
        );
        const res = updateBursa24hAdaptiveRadarState({
          ledger,
          nowMs,
          radarFrameTimeMs: bursa2d.baseTimeMs ?? newestPastFrameTimeMs,
          radarAvailable: has2dGrid,
          sector: bursa2d.sector,
          originTx: bursa2d.originTx,
          originTy: bursa2d.originTy,
          width: bursa2d.stitchedWidth,
          height: bursa2d.stitchedHeight,
          intervalMin: bursa2d.intervalMin ?? 10,
          currGrid: bursa2d.stitchedCurrGrid ?? null,
          prevGrid: bursa2d.stitchedPrevGrid ?? null,
          olderGrid: bursa2d.stitchedOlderGrid ?? null,
          advectionSpeedKmH: bursa2d.targetNowcast.advectionSpeedKmH,
          advectionFromDeg: bursa2d.targetNowcast.advectionFromDeg,
          points22Radar: bursa2d.points22
        });
        saveBursaRadarAdaptiveLedger(res.ledger, { flushSync: true });
        flushAllPendingBursaRadarAdaptiveSync();
        await flushPendingBursaRadarAdaptiveToCloud();
        bursaWarnings = res.warnings;
      }
    }

    // Resolve real elevation (explicit elev -> catalog match -> baseline -> default)
    const nearestBaseline =
      isIntelTr16 && freshBursaBaseline
        ? pickNearestBaselineEntry(freshBursaBaseline, queryLat, queryLon)
        : null;
    const catalogMatch = isTrProvinceCode(intelProvinceCode)
      ? findNearestTrCatalogEntry(queryLat, queryLon, {
          provinceCode: intelProvinceCode,
          maxDistKm: hasCoords ? 12 : 50
        })
      : null;

    let resolvedElevationM =
      parsedElev ??
      catalogMatch?.elevationM ??
      nearestBaseline?.elevationM ??
      (isIntelTr16 && !hasCoords ? BURSA_WMO_17116_ELEVATION_M : 100);

    const refBaseline =
      nearestBaseline &&
      Math.abs(nearestBaseline.elevationM - resolvedElevationM) <=
        MAX_ELEVATION_DELTA_CACHE_M
        ? nearestBaseline
        : null;

    // Check server-side snapshot & synoptic cache (|Δelev| <= 65 m) before synthetic fallback
    const snapshotLookupOpts = {
      provinceCode: intelProvinceCode,
      elevationM: resolvedElevationM,
      ...(districtParam ? { district: districtParam } : {})
    };
    let diskSnapshot = getWeatherSnapshotFromDisk(
      queryLat,
      queryLon,
      nowMs,
      snapshotLookupOpts
    );
    if (!diskSnapshot && isCloudKvEnabled()) {
      await hydrateSnapshotShardFromCloud(intelProvinceCode).catch(() => false);
      diskSnapshot = getWeatherSnapshotFromDisk(
        queryLat,
        queryLon,
        nowMs,
        snapshotLookupOpts
      );
    }

    let cachedHourly: HourlyPoint[] | null = null;
    let cachedHourlySoundings: SoundingLevel[][] | null = null;
    let cachedUtcOffsetSeconds: number | undefined;
    let cachedPressureDelta3h = 0;
    let cachedDekActive = false;
    let cachedWaterBodyTempC: number | null = null;
    let cachedMarmaraSstC: number | null = null;
    let cachedWestBlackSeaSstC: number | null = null;

    if (diskSnapshot && nowMs - diskSnapshot.savedAtMs <= 12 * 3600_000) {
      const reanchoredSnap = reanchorWeatherBundleToNow(diskSnapshot.bundle, nowMs);
      const snapElev = diskSnapshot.elevationM ?? reanchoredSnap.location.elevation;
      const elevCompatible =
        parsedElev === null ||
        (typeof snapElev === "number" &&
          Number.isFinite(snapElev) &&
          Math.abs(snapElev - resolvedElevationM) <= MAX_ELEVATION_DELTA_CACHE_M);
      if (
        elevCompatible &&
        reanchoredSnap.hourly.length > 0 &&
        reanchoredSnap.hourlySoundings.length > 0
      ) {
        cachedHourly = reanchoredSnap.hourly;
        cachedHourlySoundings = reanchoredSnap.hourlySoundings;
        cachedUtcOffsetSeconds = reanchoredSnap.utcOffsetSeconds;
        cachedPressureDelta3h = reanchoredSnap.current.pressureDelta3h ?? 0;
        const snapProv = reanchoredSnap.provinceSummary?.provinceCode ?? reanchoredSnap.location.provinceCode;
        if (!snapProv || snapProv === intelProvinceCode) {
          cachedDekActive = Boolean(
            reanchoredSnap.current.dekStatus && reanchoredSnap.current.dekStatus !== "none"
          );
          const wb0 = reanchoredSnap.provinceSummary?.activeWaterBodies?.[0];
          if (wb0 && typeof wb0.liveTempC === "number" && Number.isFinite(wb0.liveTempC)) {
            cachedWaterBodyTempC = wb0.liveTempC;
          }
        }
        if (parsedElev === null && typeof snapElev === "number" && Number.isFinite(snapElev)) {
          resolvedElevationM = Math.round(snapElev);
        }
      }
    }

    const synopticCube = isSynopticCubeEnabled()
      ? await readSynopticCubeForLocation(
          {
            provinceCode: intelProvinceCode,
            lat: queryLat,
            lon: queryLon,
            elevationM: resolvedElevationM,
            district: districtParam || undefined,
            isBursaDomain: isIntelTr16
          },
          nowMs,
          isIntelTr16 ? ["marmara-sst", "bursa-microgrid-2d"] : []
        ).catch(() => null)
      : null;

    const synopticMarmaraSst =
      synopticCube?.marmaraSst.fresh?.currentSstC ??
      synopticCube?.marmaraSst.stale?.currentSstC ??
      null;
    const synopticMicrogrid =
      synopticCube?.bursaMicrogrid2d.fresh ??
      synopticCube?.bursaMicrogrid2d.stale ??
      null;

    const usedSyntheticFallback = !cachedHourly || !cachedHourlySoundings;

    let systemIntel: RadarSystemIntelligencePayload | undefined;
    if (isIntelTr16) {
      const steerFromDeg = refBaseline?.windDirDeg ?? lastKnownSteeringFromDeg;
      const steerSpeedKt = refBaseline
        ? Math.max(8, refBaseline.windSpeedKmh * 0.539957)
        : lastKnownSteeringSpeedKt;

      if (!bursa2dFetched && hasRadarFrames) {
        bursa2dFetched = await fetchBursa2dRadarNowcast({
          lat: queryLat,
          lon: queryLon,
          steering: {
            steeringWindFromDeg: steerFromDeg,
            steeringWindSpeedKt: steerSpeedKt,
            surfaceTempC: cachedHourly?.[0]?.temperature ?? refBaseline?.temp2mC ?? 14,
            surfaceDewPointC: cachedHourly?.[0]?.dewPoint ?? refBaseline?.dewPointC ?? 8
          },
          timeoutMs: 3500,
          includeAll22Points: true
        }).catch(() => null);
      }

      const radarPatch = hasRadarFrames
        ? localRadarPatchFromBursaBundle(bursa2dFetched)
        : null;
      const fallbackCtx = usedSyntheticFallback
        ? buildFallbackSynopticContextForCoord({
            lat: queryLat,
            lon: queryLon,
            provinceCode: "TR-16",
            elevationM: resolvedElevationM,
            nowMs,
            steeringWindFromDeg: steerFromDeg,
            steeringSpeedKmh: steerSpeedKt * 1.852,
            thermoBaselineEntry: refBaseline
          })
        : null;

      cachedMarmaraSstC =
        synopticMarmaraSst ??
        fallbackCtx?.marmaraSstC ??
        refBaseline?.marmaraSstC ??
        null;
      cachedWestBlackSeaSstC =
        fallbackCtx?.westBlackSeaSstC ?? refBaseline?.westBlackSeaSstC ?? null;

      const rawIntel = analyzeRadarSystemIntelligence({
        generatedAtIso: new Date(nowMs).toISOString(),
        utcOffsetSeconds: cachedUtcOffsetSeconds ?? 10800,
        provinceCode: "TR-16",
        targetLat: queryLat,
        targetLon: queryLon,
        targetElevationM: resolvedElevationM,
        targetNameTr:
          refBaseline?.nameTr ?? catalogMatch?.name ?? (districtParam || "Bursa"),
        radarPatch,
        radarBacked: Boolean(radarPatch?.radarAvailable),
        opticalAdvectionSpeedKmH: radarPatch?.radarAvailable
          ? radarPatch.opticalAdvectionSpeedKmH
          : 0,
        opticalAdvectionFromDeg: radarPatch?.radarAvailable
          ? radarPatch.opticalAdvectionFromDeg
          : steerFromDeg,
        pressureDelta3hHpa: usedSyntheticFallback
          ? (fallbackCtx?.pressureDelta3hHpa ?? 0)
          : cachedPressureDelta3h,
        hourly: cachedHourly ?? fallbackCtx!.hourly,
        hourlySoundings: cachedHourlySoundings ?? fallbackCtx!.hourlySoundings,
        marmaraSstC: cachedMarmaraSstC,
        westBlackSeaSstC: cachedWestBlackSeaSstC,
        seaOrLakeTempC: cachedMarmaraSstC,
        dekActive:
          cachedDekActive || Boolean(fallbackCtx?.dekActive || refBaseline?.dekActive),
        thermoBaseline22: freshBursaBaseline,
        bursaMicrogrid: synopticMicrogrid,
        maxForecastHours: 4
      });
      systemIntel = usedSyntheticFallback
        ? stripSyntheticCoupledLevels(rawIntel)
        : rawIntel;
    } else {
      const cachedSteering = resolveSteeringWindFromCache(
        cachedHourly,
        cachedHourlySoundings
      );
      const radarPatch = hasRadarFrames
        ? await fetchLocalRadarPatchForCoord({
            lat: queryLat,
            lon: queryLon,
            provinceCode: intelProvinceCode,
            steeringWindFromDeg: cachedSteering.fromDeg,
            steeringWindSpeedKt: cachedSteering.speedKt,
            surfaceTempC: cachedHourly?.[0]?.temperature,
            surfaceDewPointC: cachedHourly?.[0]?.dewPoint,
            timeoutMs: 3500
          }).catch(() => null)
        : null;

      const effectiveOptSpeed =
        radarPatch && radarPatch.opticalAdvectionSpeedKmH > 2
          ? radarPatch.opticalAdvectionSpeedKmH
          : 0;
      const effectiveOptFromDeg =
        effectiveOptSpeed > 2
          ? radarPatch!.opticalAdvectionFromDeg
          : cachedSteering.fromDeg;

      const fallbackCtx = usedSyntheticFallback
        ? buildFallbackSynopticContextForCoord({
            lat: queryLat,
            lon: queryLon,
            provinceCode: intelProvinceCode,
            elevationM: resolvedElevationM,
            nowMs,
            steeringWindFromDeg: effectiveOptFromDeg,
            steeringSpeedKmh:
              effectiveOptSpeed > 2
                ? effectiveOptSpeed
                : cachedSteering.speedKt * 1.852
          })
        : null;

      // Explicit-elev guard: omit spatialTerrainCandidates when explicit `elev` is given
      // so `initiationHotspots[0].elevationM` strictly honors the requested elevation.
      let spatialTerrainCandidates: SpatialTerrainCandidateInput[] | undefined;
      if (!hasExplicitElev && isTrProvinceCode(intelProvinceCode)) {
        const within75 = getTrCatalogByProvince(intelProvinceCode)
          .filter(
            (c) =>
              c.provinceCode === intelProvinceCode &&
              haversineDistanceKm(queryLat, queryLon, c.lat, c.lon) <= 75
          )
          .map((c) => ({
            entry: c,
            distKm: haversineDistanceKm(queryLat, queryLon, c.lat, c.lon)
          }));
        if (within75.length > 0) {
          const picked = new Map<string, SpatialTerrainCandidateInput>();
          const addEntry = (c: (typeof within75)[number]["entry"]) => {
            if (picked.has(c.id)) return;
            picked.set(c.id, {
              id: c.id,
              nameTr: c.name,
              lat: c.lat,
              lon: c.lon,
              elevationM: c.elevationM,
              provinceCode: c.provinceCode,
              kind: c.kind === "summit_ski" ? "summit" : c.kind
            });
          };
          for (const item of [...within75]
            .sort((a, b) => b.entry.elevationM - a.entry.elevationM)
            .slice(0, 4)) {
            addEntry(item.entry);
          }
          for (const item of [...within75]
            .sort((a, b) => a.distKm - b.distKm)
            .slice(0, 10)) {
            if (picked.size >= 12) break;
            addEntry(item.entry);
          }
          spatialTerrainCandidates = Array.from(picked.values());
        }
      }

      const rawIntel = analyzeRadarSystemIntelligence({
        generatedAtIso: new Date(nowMs).toISOString(),
        utcOffsetSeconds: cachedUtcOffsetSeconds,
        provinceCode: intelProvinceCode,
        targetLat: queryLat,
        targetLon: queryLon,
        targetElevationM: resolvedElevationM,
        targetNameTr:
          catalogMatch?.name ?? resolvedLocProvince.provinceName ?? "Hedef Konum",
        radarPatch,
        radarBacked: Boolean(radarPatch?.radarAvailable),
        flowField: radarPatch?.flowField ?? null,
        opticalAdvectionSpeedKmH: radarPatch?.radarAvailable
          ? radarPatch.opticalAdvectionSpeedKmH
          : 0,
        opticalAdvectionFromDeg: radarPatch?.radarAvailable
          ? effectiveOptFromDeg
          : cachedSteering.fromDeg,
        pressureDelta3hHpa: usedSyntheticFallback
          ? (fallbackCtx?.pressureDelta3hHpa ?? 0)
          : cachedPressureDelta3h,
        hourly: cachedHourly ?? fallbackCtx!.hourly,
        hourlySoundings: cachedHourlySoundings ?? fallbackCtx!.hourlySoundings,
        waterBody: {
          seaOrLakeTempC: cachedWaterBodyTempC,
          dekActive: cachedDekActive
        },
        spatialTerrainCandidates,
        maxForecastHours: 4
      });
      systemIntel = usedSyntheticFallback
        ? stripSyntheticCoupledLevels(rawIntel)
        : rawIntel;
    }

    const effectiveStatus: FreshnessStatus = usedSyntheticFallback
      ? freshnessStatus === "stale"
        ? "stale"
        : "degraded"
      : freshnessStatus;
    const effectiveFreshness = usedSyntheticFallback
      ? buildFreshnessMeta(
          meta.freshness?.fetchedAt ?? new Date(nowMs).toISOString(),
          nowMs,
          {
            status: effectiveStatus,
            sourceTier: meta.freshness?.sourceTier ?? "live",
            cachedAtMs: meta.freshness?.cachedAtMs ?? nowMs,
            staleReason:
              meta.freshness?.staleReason ??
              "Sinoptik NWP önbelleği soğuk; radar bağlamı sentetik katmanla üretildi",
            degradedStreams: Array.from(
              new Set([...(meta.freshness?.degradedStreams ?? []), "synoptic-context"])
            ),
            modelsRespondedCount: meta.freshness?.modelsRespondedCount
          }
        )
      : meta.freshness;

    const payload: RadarMetadata = {
      ...meta,
      ...(effectiveFreshness ? { freshness: effectiveFreshness } : {}),
      ...(bursaWarnings !== undefined ? { bursaWarnings } : {}),
      ...(systemIntel !== undefined ? { systemIntel } : {})
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": isBursaRadarQuery
          ? "private, no-store"
          : NO_STORE_HEADERS["Cache-Control"],
        "X-Atmos-Freshness": effectiveStatus
      }
    });
  } catch (err) {
    console.error("Radar API error:", err);
    return NextResponse.json(
      { error: "Canlı yağış radarı verisi alınamadı." },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store, must-revalidate"
        }
      }
    );
  }
}
