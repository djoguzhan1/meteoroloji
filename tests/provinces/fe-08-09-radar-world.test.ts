import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

let mockedPathname = "/world";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => mockedPathname
}));

import {
  GET as getReverseGeocodeRoute,
  resetReverseGeocodeCacheForTests
} from "../../app/api/reverse-geocode/route";
import HeroSceneView from "../../components/HeroSceneView";
import {
  computeRadarTileLayout,
  decodeTr81Topology,
  mergeReverseGeocodeToGeoLocation,
  NATIVE_RADAR_MAX_ZOOM,
  RADAR_TILE_REQUEST_SIZE,
  resolveRadarCanvasTapTarget,
  resolveRadarClickReverseGeocode
} from "../../components/LiveRadarMap";
import WorldView, {
  createWorldPointSelectionCoordinator,
  enrichSelectedWorldLocation,
  formatWorldPrecipPhaseTr,
  resolveWorldPointTelemetrySummary
} from "../../components/WorldView";
import {
  createWeatherEpochTransitionCoordinator,
  WeatherProvider
} from "../../context/WeatherContext";
import { clearClientForecastSessionForTests } from "../../lib/client-forecast-cache";
import {
  buildLocationHref,
  parseLocationFromSearchParams
} from "../../lib/location-url";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import type { ProvinceClientSummary } from "../../lib/provinces/types";
import { resolveActiveTemporalView } from "../../lib/temporal-view";
import {
  buildWeatherApiUrl,
  DEFAULT_LOCATION,
  formatElevation,
  formatPrecip,
  formatTemperature
} from "../../lib/weather-client";
import type {
  AtmosEngineMeta,
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  MetarObservation,
  PrecipPhase,
  SoundingLevel,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function buildTestSounding(surfaceTempC: number, surfaceElevM: number): SoundingLevel[] {
  return [
    {
      pressure: surfaceElevM >= 1800 ? 780 : surfaceElevM >= 900 ? 895 : 1013,
      altitudeM: surfaceElevM,
      temperature: surfaceTempC,
      dewPoint: surfaceTempC - 2.0,
      humidity: 84,
      windSpeedKt: 14,
      windDirection: 30
    },
    {
      pressure: 700,
      altitudeM: 3010,
      temperature: surfaceTempC - 8.2,
      dewPoint: surfaceTempC - 10.5,
      humidity: 78,
      windSpeedKt: 26,
      windDirection: 40
    },
    {
      pressure: 500,
      altitudeM: 5560,
      temperature: surfaceTempC - 23.5,
      dewPoint: surfaceTempC - 29.0,
      humidity: 55,
      windSpeedKt: 40,
      windDirection: 50
    }
  ];
}

function makeClearLightningRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-11-29T12:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık Alan Güvenli",
    safetyDetailTr: "Yakın çevrede aktif yıldırım hücresi yok.",
    nearestCellKm: null,
    nearestBearingTr: null,
    approachingEtaMin: null,
    currentFlashesPerMin: 0,
    currentLpiJkg: 0,
    currentCgFractionPct: 26,
    isThundersnowNow: false,
    rings: [
      {
        ringKm: 15,
        labelTr: "0–15 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 4,
        status: "clear"
      },
      {
        ringKm: 40,
        labelTr: "15–40 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 6,
        status: "clear"
      },
      {
        ringKm: 100,
        labelTr: "40–100 km",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 8,
        status: "clear"
      }
    ],
    cells: []
  };
}

interface WorldScenarioInput {
  location: GeoLocation;
  provinceSummary?: ProvinceClientSummary | null;
  tempC: number;
  apparentTempC: number;
  wetBulbC: number;
  humidityPct: number;
  cloudCoverPct: number;
  precipMmHr: number;
  popPct: number;
  rawCode: number;
  rawCondition: string;
  precipType: "none" | "rain" | "snow";
  precipPhase: PrecipPhase;
  airSnowCm: number;
  groundSnowCm: number;
  airSnowProbPct: number;
  snowSlr: number;
  snowLineElevationM: number | null;
  freezingLevelM: number | null;
  temp850hPa: number;
  stations?: MetarObservation[];
  engineMetaOverrides?: Partial<AtmosEngineMeta>;
}

function buildWorldScenarioBundle(cfg: WorldScenarioInput): WeatherBundle {
  const elevM = cfg.location.elevation ?? 100;
  const sounding = buildTestSounding(cfg.tempC, elevM);
  const isWet = cfg.precipMmHr >= 0.05;

  const day0: DailyPoint = {
    date: "2026-11-29",
    dayName: "Bugün",
    tempMin: Number((cfg.tempC - 3.0).toFixed(1)),
    tempMax: Number((cfg.tempC + 3.0).toFixed(1)),
    weatherCode: cfg.rawCode,
    condition: cfg.rawCondition,
    precipSum: isWet ? Number((cfg.precipMmHr * 5).toFixed(1)) : 0,
    precipProbabilityMax: cfg.popPct,
    precipPhase: isWet ? cfg.precipPhase : "none",
    snowProbMaxPct: cfg.airSnowProbPct,
    airSnowSumCm: isWet ? Number((cfg.airSnowCm * 4).toFixed(1)) : 0,
    groundSnowSumCm: isWet ? Number((cfg.groundSnowCm * 4).toFixed(1)) : 0,
    roadSnowSumCm: isWet ? Number((cfg.groundSnowCm * 2.5).toFixed(1)) : 0,
    maxSnowpackDepthCm: isWet && cfg.groundSnowCm > 0 ? Number((cfg.groundSnowCm * 4).toFixed(1)) : 0,
    minSnowLineM: isWet ? cfg.snowLineElevationM : null,
    windSpeedMax: 24,
    windGustMax: 36,
    stormScoreMax: 12,
    lightningProbMaxPct: 4,
    uvIndexMax: 2,
    sunrise: "2026-11-29T07:48",
    sunset: "2026-11-29T17:22"
  };

  const hour0: HourlyPoint = {
    time: "2026-11-29T12:00",
    hourLabel: "12:00",
    dayLabel: "Bugün",
    temperature: cfg.tempC,
    tempP10: Number((cfg.tempC - 1.1).toFixed(1)),
    tempP90: Number((cfg.tempC + 1.1).toFixed(1)),
    apparentTemperature: cfg.apparentTempC,
    wetBulbC: cfg.wetBulbC,
    humidity: cfg.humidityPct,
    dewPoint: Number((cfg.tempC - 2.8).toFixed(1)),
    pressure: 1018.0,
    windSpeed: 18,
    windGusts: 28,
    windDirection: 25,
    cloudCover: cfg.cloudCoverPct,
    visibilityKm: isWet ? 6 : 16,
    uvIndex: 2.0,
    precipitation: cfg.precipMmHr,
    precipProbability: cfg.popPct,
    precipConsensus: {
      agreeingModels: isWet ? 7 : 0,
      totalModels: 8,
      minMm: isWet ? Number((cfg.precipMmHr * 0.6).toFixed(1)) : 0,
      medianMm: cfg.precipMmHr,
      maxMm: isWet ? Number((cfg.precipMmHr * 1.4).toFixed(1)) : 0
    },
    precipType: cfg.precipType,
    precipPhase: cfg.precipPhase,
    snowLineElevationM: cfg.snowLineElevationM,
    wetBulbZeroM: cfg.snowLineElevationM !== null ? cfg.snowLineElevationM + 140 : null,
    rainAccum: isWet && cfg.precipPhase === "rain" ? cfg.precipMmHr : 0,
    snowAccum: isWet && cfg.precipPhase === "snow" ? cfg.airSnowCm : 0,
    airSnowCm: cfg.airSnowCm,
    airSnowProbPct: cfg.airSnowProbPct,
    groundSnowCm: cfg.groundSnowCm,
    roadSnowCm: Number((cfg.groundSnowCm * 0.6).toFixed(1)),
    snowpackDepthCm: cfg.groundSnowCm,
    snowSlr: cfg.snowSlr,
    snowQualityTr: cfg.airSnowCm > 0 ? "Kuru Kar" : "Yok",
    weatherCode: cfg.rawCode,
    condition: cfg.rawCondition,
    isStorm: false,
    stormScore: 10,
    lightningProbPct: 4,
    solarElevationDeg: 26,
    daylight: 0.72,
    cape: 30,
    cin: -5,
    liftedIndex: 3,
    freezingLevelM: cfg.freezingLevelM,
    temp850hPa: cfg.temp850hPa
  };

  return {
    location: { ...cfg.location },
    provinceSummary: cfg.provinceSummary ?? null,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: cfg.location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: cfg.location.countryCode === "JP" ? 32400 : 10800,
    current: {
      time: "2026-11-29T12:00",
      temperature: cfg.tempC,
      apparentTemperature: cfg.apparentTempC,
      wetBulbC: cfg.wetBulbC,
      humidity: cfg.humidityPct,
      dewPoint: Number((cfg.tempC - 2.8).toFixed(1)),
      pressure: 1018.0,
      pressureDelta3h: -0.6,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Yavaş düşüyor",
      windSpeed: 18,
      windGusts: 28,
      windDirection: 25,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: cfg.cloudCoverPct,
      visibilityKm: isWet ? 6 : 16,
      uvIndex: 2.0,
      uvLabel: "Düşük",
      precipitation: cfg.precipMmHr,
      precipProbability: cfg.popPct,
      precipConsensus: hour0.precipConsensus,
      precipType: cfg.precipType,
      precipPhase: cfg.precipPhase,
      snowLineElevationM: cfg.snowLineElevationM,
      airSnowCmHr: cfg.airSnowCm,
      groundSnowCmHr: cfg.groundSnowCm,
      roadSnowCmHr: Number((cfg.groundSnowCm * 0.6).toFixed(1)),
      snowpackDepthCm: cfg.groundSnowCm,
      snowSlr: cfg.snowSlr,
      snowQualityTr: cfg.airSnowCm > 0 ? "Kuru Kar" : "Yok",
      weatherCode: cfg.rawCode,
      condition: cfg.rawCondition,
      isStorm: false,
      stormScore: 10,
      isDay: true,
      solarElevationDeg: 26,
      daylight: 0.72,
      sunrise: day0.sunrise,
      sunset: day0.sunset,
      temp850hPa: cfg.temp850hPa
    },
    airQuality: {
      europeanAqi: 20,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "6 µg/m³",
      pm25: 6,
      pm10: 12,
      ozone: 42,
      no2: 9,
      so2: 2,
      dust: 3
    },
    hourly: [hour0],
    daily: [day0],
    sounding,
    hourlySoundings: [sounding],
    nativeConvective: {
      cape: 30,
      cin: -5,
      liftedIndex: 3,
      freezingLevelM: cfg.freezingLevelM
    },
    snowAndLightning: {
      referenceElevationM: elevM,
      soilTempNowC: Number((cfg.tempC + 0.8).toFixed(1)),
      roadTempNowC: Number((cfg.tempC + 0.5).toFixed(1)),
      hasAnySnow15d: cfg.airSnowCm > 0,
      hasAnySnow30d: cfg.airSnowCm > 0,
      nextSnowHourIso: cfg.airSnowCm > 0 ? "2026-11-29T12:00" : null,
      nextSnowDateYmd: cfg.airSnowCm > 0 ? "2026-11-29" : null,
      total15dAirSnowCm: Number((cfg.airSnowCm * 4).toFixed(1)),
      total15dGroundSnowCm: Number((cfg.groundSnowCm * 4).toFixed(1)),
      total15dRoadSnowCm: Number((cfg.groundSnowCm * 2.5).toFixed(1)),
      peak15dSnowpackCm: Number((cfg.groundSnowCm * 4).toFixed(1)),
      lowest15dSnowLineM: cfg.snowLineElevationM,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: cfg.tempC <= 0 ? "high" : "none",
      maxBlowingSnow48h: "none",
      lightningRadar: makeClearLightningRadar(),
      peak48hLightningProbPct: 4,
      peak168hLightningProbPct: 6,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      engineVersion: "ATMOS-Core v5.0",
      activeModels: ["ECMWF IFS", "ECMWF AIFS", "ICON", "UKMO", "GFS"],
      confidencePct: 93,
      tempSpreadC: 0.7,
      pressureSpreadHpa: 0.4,
      currentBreakdown: {
        temperature: {
          ecmwfIfs: cfg.tempC,
          ecmwfAifs: cfg.tempC,
          icon: cfg.tempC,
          ukmo: cfg.tempC,
          gfs: cfg.tempC
        },
        pressure: {
          ecmwfIfs: 1018,
          ecmwfAifs: 1018,
          icon: 1018,
          ukmo: 1018,
          gfs: 1018
        },
        windSpeed: {
          ecmwfIfs: 18,
          ecmwfAifs: 18,
          icon: 18,
          ukmo: 18,
          gfs: 18
        },
        temp850hPa: {
          ecmwfIfs: cfg.temp850hPa,
          ecmwfAifs: cfg.temp850hPa,
          icon: cfg.temp850hPa,
          ukmo: cfg.temp850hPa,
          gfs: cfg.temp850hPa
        },
        precipitation: {
          ecmwfIfs: cfg.precipMmHr,
          ecmwfAifs: cfg.precipMmHr,
          icon: cfg.precipMmHr,
          ukmo: cfg.precipMmHr,
          gfs: cfg.precipMmHr
        }
      },
      verification: {
        mode: "live-station-24h",
        station: cfg.stations?.[0] ?? null,
        stations: cfg.stations ?? [],
        matchedHours: 24,
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon",
          precipitation: "ecmwfIfs"
        },
        rows: []
      },
      attributions: [],
      engineMeta: {
        activeRegime: "SYNOPTIC",
        activeRegimeLabel: "Sinoptik Akış",
        verticalMechanism: "OROGRAPHIC",
        froudeNumber: 1.1,
        stabilityPct: 92,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "KİLİTLİ",
        radarSummaryCode: isWet ? "RAIN_ACTIVE" : "DRY_CLEAR",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        radarAvailable: isWet,
        currentRadarDbz: isWet ? 31 : 0,
        currentRadarRainMmHr: cfg.precipMmHr,
        bursaTier1Online: 0,
        ltbrIsolated: true,
        provinceCode: cfg.location.provinceCode ?? "GLOBAL",
        calibrationTier:
          cfg.location.provinceCode === "TR-16"
            ? "BURSA_FROZEN_V5"
            : cfg.location.provinceCode && cfg.location.provinceCode !== "GLOBAL"
              ? "TIER_A_EMPIRICAL_WMO"
              : "GLOBAL",
        ...cfg.engineMetaOverrides
      }
    }
  };
}

describe("FE-08-09 (Dalga 5C) — Canlı Doppler Radar Haritası & Dünya Gözlemevi 81 İl / Küresel Parite Doğrulaması", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetReverseGeocodeCacheForTests();
    clearClientForecastSessionForTests();
    mockedPathname = "/world";
  });

  it("(a) Tüm radar-world-invariants kaynak-metin kilitleri, istemci paketi saflığı ve 11 donmuş Bursa SHA-256 mührü %100 korunur", () => {
    const liveRadarSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/LiveRadarMap.tsx"),
      "utf-8"
    );
    const worldViewSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/WorldView.tsx"),
      "utf-8"
    );

    // 1. LiveRadarMap.tsx zorunlu kaynak-metin ve sabit kilitleri
    expect(NATIVE_RADAR_MAX_ZOOM).toBe(7);
    expect(RADAR_TILE_REQUEST_SIZE).toBe(512);
    expect(typeof computeRadarTileLayout).toBe("function");
    expect(liveRadarSrc).toContain("NATIVE_RADAR_MAX_ZOOM = 7");
    expect(liveRadarSrc).toContain("RADAR_TILE_REQUEST_SIZE = 512");
    expect(liveRadarSrc).toContain("buildRainViewerTileUrl(");
    expect(liveRadarSrc).toContain("dbzToRainRateMmHr(20)");
    expect(liveRadarSrc).toContain("dbzToRainRateMmHr(50)");
    expect(liveRadarSrc).not.toContain("48 mm/sa");
    expect(liveRadarSrc).not.toContain("~48");
    expect(liveRadarSrc).toContain("{ passive: false }");
    expect(liveRadarSrc).toContain("180_000");
    expect(liveRadarSrc).toContain("computeRadarTileLayout");
    expect(liveRadarSrc).toContain("pointersRef = useRef<Map<number, ActivePointerSample>>");
    expect(liveRadarSrc).toContain("pointersRef.current.size >= 2");
    expect(liveRadarSrc).toContain("Math.log2(dist / pinchRef.current.startDist)");
    expect(liveRadarSrc).toContain("hadMultiTouchRef.current = true");
    expect(liveRadarSrc).toContain(
      "inset-x-3 top-3 z-20 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
    );
    // zoom <= 6 il merkezi korsanlığının kaldırıldığını doğrula
    expect(liveRadarSrc).not.toContain("viewRef.current.zoom <= 6");

    // 2. WorldView.tsx zorunlu kaynak-metin kilitleri
    expect(worldViewSrc).toContain("Doppler Eko & Nowcast");
    expect(worldViewSrc).toContain("resolveActiveTemporalView(pointBundle, 0)");
    expect(worldViewSrc).toContain("promoteLocationWithBundle(selectedLoc, pointBundle)");
    expect(worldViewSrc).toContain('buildLocationHref("/", selectedLoc)');
    expect(worldViewSrc).toContain("buildWeatherApiUrl(loc)");
    expect(worldViewSrc).toContain("formatTemperature(");
    expect(worldViewSrc).toContain("formatWindSpeed(");
    expect(worldViewSrc).toContain("formatPressure(");
    expect(worldViewSrc).toContain("formatElevation(");

    // 3. İstemci paketi saflığı (yasaklı sunucu modülleri import edilmemeli)
    const forbiddenClientImports = [
      /from\s+["']@\/lib\/provinces\/specs\//,
      /from\s+["']@\/lib\/provinces\/emos-weights/,
      /from\s+["']@\/lib\/provinces\/catalog-1102/,
      /from\s+["']@\/lib\/provinces\/mgm-national-live/,
      /from\s+["']@\/lib\/provinces\/registry/,
      /from\s+["']@\/lib\/weather["']/,
      /from\s+["']\.\.\/lib\/weather["']/,
      /import\(\s*["'][^"']*provinces\/(specs|emos-weights|catalog-1102|mgm-national-live|registry)/
    ];
    for (const pat of forbiddenClientImports) {
      expect(liveRadarSrc).not.toMatch(pat);
      expect(worldViewSrc).not.toMatch(pat);
    }

    // 4. 11 donmuş Bursa dosyasının kriptografik SHA-256 mührü
    const bursaManifest = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(bursaManifest.ok).toBe(true);
    expect(bursaManifest.checkedCount).toBe(11);
    expect(bursaManifest.violations).toEqual([]);
  });

  it("(b) LiveRadarMap ters coğrafi kodlama çözümleyicisi zoom = 5 ve zoom = 9 seviyelerinde il-merkezi korsanlığı yapmaz; id, district, provinceCode, GLO-90 DEM elevation ve timezone alanlarını eksiksiz korur", async () => {
    const rawTopo = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "public/geo/tr-81-adm1-topo.json"), "utf-8")
    );
    const trTopo = decodeTr81Topology(rawTopo);
    expect(trTopo).not.toBeNull();

    // 1. Türkiye ilçesi tıklaması (Develi, Kayseri TR-38, 1180 m): zoom = 5 ve zoom = 9 aynı sonucu üretmeli
    const develiLat = 38.3892;
    const develiLon = 35.4922;

    for (const zoom of [5, 9]) {
      const tap = resolveRadarCanvasTapTarget({
        lat: develiLat,
        lon: develiLon,
        zoom,
        showProvinceBorders: true,
        trTopo
      });
      expect(tap.kind).toBe("coords");
      expect(tap.lat).toBeCloseTo(develiLat, 4);
      expect(tap.lon).toBeCloseTo(develiLon, 4);
      expect(tap.hitProvince?.code).toBe("TR-38");

      const capturedUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const u =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        capturedUrls.push(u);
        return new Response(
          JSON.stringify({
            id: "tr-38-develi",
            name: "Develi",
            admin1: "Kayseri",
            district: "Develi",
            provinceCode: "TR-38",
            country: "Türkiye",
            countryCode: "TR",
            elevation: 1180,
            timezone: "Europe/Istanbul"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      const loc = await resolveRadarClickReverseGeocode({
        lat: develiLat,
        lon: develiLon,
        zoom,
        trTopo,
        fetchImpl: mockFetch
      });

      expect(capturedUrls).toEqual([
        `/api/reverse-geocode?lat=${develiLat.toFixed(4)}&lon=${develiLon.toFixed(4)}`
      ]);
      expect(loc).toEqual({
        id: "tr-38-develi",
        name: "Develi",
        admin1: "Kayseri",
        district: "Develi",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: develiLat,
        lon: develiLon,
        elevation: 1180,
        timezone: "Europe/Istanbul"
      });

      // Kayseri merkezine (38.687, 35.5, 1094 m) korsan sıçrama OLMADIĞINI kanıtla
      expect(loc.lat).not.toBeCloseTo(38.687, 2);
      expect(loc.elevation).toBe(1180);
    }

    // 2. Türkiye dik dağ yamacı tıklaması (Kaçkar / Çamlıhemşin Yüksek Kesim, Rize TR-53, 2680 m DEM):
    // Gerçek /api/reverse-geocode route handler ile zoom = 5 ve zoom = 9 uçtan uca test
    const kackarLat = 40.865;
    const kackarLon = 41.142;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (urlStr.includes("api.open-meteo.com/v1/elevation")) {
        return new Response(JSON.stringify({ elevation: [2680] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (urlStr.includes("api.bigdatacloud.net")) {
        return new Response(
          JSON.stringify({
            city: "Çamlıhemşin",
            locality: "Kavrun Yaylası",
            principalSubdivision: "Rize",
            countryName: "Türkiye",
            countryCode: "TR"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected external fetch: ${urlStr}`);
    });

    const routeWrappedFetch: typeof fetch = async (input) => {
      const relUrl = typeof input === "string" ? input : input.toString();
      const req = new NextRequest(`https://atmos.local${relUrl}`);
      return getReverseGeocodeRoute(req);
    };

    const slopeZoom5 = await resolveRadarClickReverseGeocode({
      lat: kackarLat,
      lon: kackarLon,
      zoom: 5,
      trTopo,
      fetchImpl: routeWrappedFetch
    });
    const slopeZoom9 = await resolveRadarClickReverseGeocode({
      lat: kackarLat,
      lon: kackarLon,
      zoom: 9,
      trTopo,
      fetchImpl: routeWrappedFetch
    });

    expect(slopeZoom5).toEqual(slopeZoom9);
    expect(slopeZoom5.id).toBe(`coord_${kackarLat.toFixed(3)}_${kackarLon.toFixed(3)}`);
    expect(slopeZoom5.provinceCode).toBe("TR-53");
    expect(slopeZoom5.admin1).toBe("Rize");
    expect(slopeZoom5.district).toBeTruthy();
    // Rize sahil merkezine (3 m) veya 0 m deniz seviyesine ASLA çökmez!
    expect(slopeZoom5.elevation).toBe(2680);
    expect(slopeZoom5.timezone).toBe("Europe/Istanbul");
    expect(slopeZoom5.countryCode).toBe("TR");

    // buildWeatherApiUrl(loc) tüm kimlik alanlarını (/api/weather? ... id, district, elev, pc) taşır
    const weatherApiUrl = new URL(buildWeatherApiUrl(slopeZoom5), "https://atmos.local");
    expect(weatherApiUrl.searchParams.get("id")).toBe(slopeZoom5.id);
    expect(weatherApiUrl.searchParams.get("district")).toBe(slopeZoom5.district!);
    expect(weatherApiUrl.searchParams.get("elev")).toBe("2680");
    expect(weatherApiUrl.searchParams.get("pc")).toBe("TR-53");

    // Büyükşehir merkezine çok yakın (< 0.018°, < 65 m) bir ilçe de (örn. tr-34-beyoglu) ezilmez
    const beyogluLoc = mergeReverseGeocodeToGeoLocation({
      lat: 41.024,
      lon: 28.974,
      payload: {
        id: "tr-34-beyoglu",
        name: "Beyoğlu",
        admin1: "İstanbul",
        district: "Beyoğlu",
        provinceCode: "TR-34",
        country: "Türkiye",
        countryCode: "TR",
        elevation: 62,
        timezone: "Europe/Istanbul"
      }
    });
    expect(beyogluLoc.id).toBe("tr-34-beyoglu");
    expect(beyogluLoc.district).toBe("Beyoğlu");
    expect(beyogluLoc.elevation).toBe(62);
    expect(beyogluLoc.provinceCode).toBe("TR-34");
  });

  it("(c-1) WorldView nokta kartı resolveActiveTemporalView(bundle, 0) ile virgülüne kadar aynı sıcaklık, hissedilen, yağış (mm), PoP %, faz, kar ihtimali, kar sınırı ve donma sınırı değerlerini üretir; sıfır Bursa sızıntısı içerir", () => {
    // Senaryo A: Erciyes Yamacı (TR-38 Kayseri, 2215 m) — Aktif Kar Yağışı (showSnowLine === true)
    const erciyesLoc: GeoLocation = {
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      admin1: "Kayseri",
      district: "Melikgazi",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5419,
      lon: 35.5297,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };

    const kayseriSummary: ProvinceClientSummary = {
      provinceCode: "TR-38",
      plateNumber: 38,
      provinceName: "Kayseri",
      climateRegion: "IC_ANADOLU",
      calibrationTier: "TIER_A_WMO",
      canonicalCenter: {
        id: "tr-38-kayseri-merkez",
        name: "Kayseri",
        stationLabel: "Kayseri · Merkez (WMO 17195)",
        lat: 38.7205,
        lon: 35.4894,
        elevationM: 1054
      },
      mgmMeshStationCount: 18,
      activeWaterBodies: [],
      cumulusStageId: "anadolu",
      curatedSubLocations: [
        {
          id: "tr-38-talas-yamac",
          name: "Talas",
          role: "foothill",
          lat: 38.6908,
          lon: 35.5539,
          elevationM: 1185
        },
        {
          id: "tr-38-erciyes-kayak",
          name: "Erciyes Kayak Merkezi",
          role: "summit",
          lat: 38.5419,
          lon: 35.5297,
          elevationM: 2215
        }
      ]
    };

    // Kasden kirletilmiş Bursa istasyonu ve Marmara SST alanları enjekte edilse dahi sızmamalı!
    const erciyesBundle = buildWorldScenarioBundle({
      location: erciyesLoc,
      provinceSummary: kayseriSummary,
      tempC: -2.4,
      apparentTempC: -7.8,
      wetBulbC: -3.1,
      humidityPct: 88,
      cloudCoverPct: 95,
      precipMmHr: 2.6,
      popPct: 88,
      rawCode: 75,
      rawCondition: "Yoğun Kar Yağışlı",
      precipType: "snow",
      precipPhase: "snow",
      airSnowCm: 3.4,
      groundSnowCm: 3.1,
      airSnowProbPct: 92,
      snowSlr: 13,
      snowLineElevationM: 1450,
      freezingLevelM: 2215,
      temp850hPa: -4.8,
      stations: [
        {
          icaoId: "LTAU",
          stationName: "Kayseri Erkilet",
          distanceKm: 24,
          elevationM: 1094,
          obsTimeIso: "2026-11-29T11:50:00Z",
          ageMinutes: 10,
          rawOb: "LTAU 291150Z",
          tempC: 2.1,
          dewPointC: -0.4,
          windSpeedKmh: 16,
          windGustKmh: null,
          windDirectionDeg: 30,
          qnhHpa: 1018,
          visibilityKm: 9,
          wxString: "-RASN"
        },
        {
          icaoId: "LTBR",
          stationName: "Bursa Yenişehir",
          distanceKm: 490,
          elevationM: 233,
          obsTimeIso: "2026-11-29T11:50:00Z",
          ageMinutes: 10,
          rawOb: "LTBR 291150Z",
          tempC: 11.2,
          dewPointC: 6.1,
          windSpeedKmh: 12,
          windGustKmh: null,
          windDirectionDeg: 210,
          qnhHpa: 1016,
          visibilityKm: 10,
          wxString: null
        }
      ],
      engineMetaOverrides: {
        marmaraSstC: 14.3,
        waterBodyLabelTr: "Marmara Denizi (Mudanya)",
        seaOrLakeTempC: 14.3
      }
    });

    const ssot = resolveActiveTemporalView(erciyesBundle, 0);
    const worldModel = resolveWorldPointTelemetrySummary(erciyesBundle, "metric");

    expect(ssot.telemetry.showSnowLine).toBe(true);
    expect(worldModel.temperatureC).toBe(ssot.telemetry.temperature);
    expect(worldModel.temperatureLabel).toBe(
      formatTemperature(ssot.telemetry.temperature, "metric")
    );
    expect(worldModel.apparentTemperatureC).toBe(ssot.telemetry.apparentTemperature);
    expect(worldModel.apparentTemperatureLabel).toBe(
      formatTemperature(ssot.telemetry.apparentTemperature, "metric")
    );
    expect(worldModel.precipitationMm).toBe(ssot.telemetry.precipitation);
    expect(worldModel.precipitationLabel).toBe(
      formatPrecip(ssot.telemetry.precipitation, "metric")
    );
    expect(worldModel.precipProbabilityPct).toBe(ssot.telemetry.precipProbability);
    expect(worldModel.precipProbabilityLabel).toBe(`PoP %${ssot.telemetry.precipProbability}`);
    expect(worldModel.precipPhase).toBe(ssot.telemetry.precipPhase);
    expect(worldModel.precipPhaseLabelTr).toBe(
      formatWorldPrecipPhaseTr(ssot.telemetry.precipPhase)
    );
    expect(worldModel.airSnowProbPct).toBe(ssot.telemetry.airSnowProbPct);
    expect(worldModel.snowLineM).toBe(ssot.telemetry.snowLineM);
    expect(worldModel.snowLineLabel).toBe(formatElevation(ssot.telemetry.snowLineM, "metric"));
    expect(worldModel.freezingLevelM).toBe(ssot.telemetry.freezingLevelM);
    expect(worldModel.freezingLevelLabel).toBe(
      formatElevation(ssot.telemetry.freezingLevelM, "metric")
    );

    mockedPathname = "/";
    const heroHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: erciyesBundle,
        initialLocation: erciyesLoc }, React.createElement(HeroSceneView))
    );

    mockedPathname = "/world";
    const worldHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: erciyesBundle,
        initialLocation: erciyesLoc }, React.createElement(WorldView))
    );

    // Hava sekmesi (Faz 2 yalın kokpit + Yağış Durumu) ve Radar/Dünya sekmesi arasında SSOT paritesi
    for (const sharedToken of [
      worldModel.temperatureLabel,
      `Hissedilen`,
      worldModel.apparentTemperatureLabel,
      worldModel.snowLineLabel!,
      worldModel.freezingLevelLabel
    ]) {
      expect(heroHtml).toContain(sharedToken);
      expect(worldHtml).toContain(sharedToken);
    }
    expect(heroHtml).toContain("Yağış Durumu");
    expect(heroHtml).toContain(ssot.telemetry.precipIntensity.shortBadgeTr);
    expect(heroHtml).toContain(`Olasılık %${ssot.telemetry.precipProbability}`);

    for (const worldToken of [
      worldModel.precipitationLabel,
      worldModel.precipProbabilityLabel,
      `Kar İhtimali %${ssot.telemetry.airSnowProbPct}`,
      `Kar Sınırı:`,
      `0°C Sınırı: ${worldModel.freezingLevelLabel}`
    ]) {
      expect(worldHtml).toContain(worldToken);
    }

    expect(worldHtml).toContain("Faz: Kar");
    expect(worldHtml).toContain("TR-38 · Kayseri");
    expect(worldHtml).toContain("Melikgazi");
    expect(worldHtml).toContain("Rakım 2215 m");
    expect(worldHtml).toContain("LTAU");

    // Sıfır Bursa / Uludağ / Marmara / LTBR / WMO 17116 sızıntısı!
    expect(worldHtml).not.toMatch(/Bursa|Uludağ|Uludag|Marmara|LTBR|17116/i);

    // Senaryo B: Kuru Ayaz (showSnowLine === false) — sahte Kar Sınırı ASLA basılmaz!
    const dryKayseriLoc: GeoLocation = {
      id: "tr-38-kayseri-merkez",
      name: "Kayseri",
      admin1: "Kayseri",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.7205,
      lon: 35.4894,
      elevation: 1054,
      timezone: "Europe/Istanbul"
    };
    const dryKayseriBundle = buildWorldScenarioBundle({
      location: dryKayseriLoc,
      provinceSummary: kayseriSummary,
      tempC: -3.2,
      apparentTempC: -6.9,
      wetBulbC: -4.5,
      humidityPct: 58,
      cloudCoverPct: 22,
      precipMmHr: 0,
      popPct: 4,
      rawCode: 1,
      rawCondition: "Az Bulutlu",
      precipType: "none",
      precipPhase: "none",
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 0,
      snowSlr: 12,
      snowLineElevationM: 950,
      freezingLevelM: 1054,
      temp850hPa: -5.0
    });

    const drySsot = resolveActiveTemporalView(dryKayseriBundle, 0);
    expect(drySsot.telemetry.showSnowLine).toBe(false);

    const dryWorldModel = resolveWorldPointTelemetrySummary(dryKayseriBundle, "metric");
    expect(dryWorldModel.showSnowLine).toBe(false);
    expect(dryWorldModel.snowLineM).toBeNull();
    expect(dryWorldModel.snowLineLabel).toBeNull();

    const dryWorldHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: dryKayseriBundle,
        initialLocation: dryKayseriLoc }, React.createElement(WorldView))
    );
    expect(dryWorldHtml).toContain("0.0 mm");
    expect(dryWorldHtml).toContain("PoP %4");
    expect(dryWorldHtml).toContain("Faz: Yağış Yok");
    expect(dryWorldHtml).toContain("0°C Sınırı: 1054 m");
    expect(dryWorldHtml).not.toContain("Kar Sınırı");
    expect(dryWorldHtml).not.toMatch(/Bursa|Uludağ|Marmara|LTBR|17116/i);

    // Senaryo C: Yurt dışı (Tokyo, GLOBAL) + Imperial birim paritesi + TR-16 Bursa regresyon kontrolü
    const tokyoLoc: GeoLocation = {
      id: "tokyo-jp",
      name: "Tokyo",
      admin1: "Tokyo",
      provinceCode: "GLOBAL",
      country: "Japonya",
      countryCode: "JP",
      lat: 35.6762,
      lon: 139.6503,
      elevation: 44,
      timezone: "Asia/Tokyo"
    };
    const tokyoBundle = buildWorldScenarioBundle({
      location: tokyoLoc,
      tempC: 12.6,
      apparentTempC: 11.1,
      wetBulbC: 9.8,
      humidityPct: 76,
      cloudCoverPct: 82,
      precipMmHr: 3.2,
      popPct: 75,
      rawCode: 61,
      rawCondition: "Hafif Yağmurlu",
      precipType: "rain",
      precipPhase: "rain",
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 0,
      snowSlr: 10,
      snowLineElevationM: null,
      freezingLevelM: 2450,
      temp850hPa: 4.5
    });

    const tokyoImp = resolveWorldPointTelemetrySummary(tokyoBundle, "imperial");
    expect(tokyoImp.freezingLevelTitleTr).toBe("32°F Sınırı");
    expect(tokyoImp.freezingLevelLabel).toBe(formatElevation(2450, "imperial"));

    const tokyoWorldHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: tokyoBundle,
        initialLocation: tokyoLoc }, React.createElement(WorldView))
    );
    expect(tokyoWorldHtml).toContain("KÜRESEL");
    expect(tokyoWorldHtml).toContain("3.2 mm");
    expect(tokyoWorldHtml).toContain("PoP %75");
    expect(tokyoWorldHtml).toContain("Faz: Yağmur");
    expect(tokyoWorldHtml).toContain("0°C Sınırı: 2450 m");
    expect(tokyoWorldHtml).not.toMatch(/Bursa|Uludağ|Marmara|LTBR|17116/i);

    // TR-16 Bursa seçiliyken kendi Marmara Denizi ve LTBR verileri eksiksiz çalışmaya devam eder
    const bursaBundle = buildWorldScenarioBundle({
      location: DEFAULT_LOCATION,
      tempC: 13.4,
      apparentTempC: 12.2,
      wetBulbC: 9.6,
      humidityPct: 68,
      cloudCoverPct: 40,
      precipMmHr: 0,
      popPct: 10,
      rawCode: 2,
      rawCondition: "Parçalı Bulutlu",
      precipType: "none",
      precipPhase: "none",
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 0,
      snowSlr: 10,
      snowLineElevationM: null,
      freezingLevelM: 2100,
      temp850hPa: 5.0,
      engineMetaOverrides: {
        marmaraSstC: 13.8
      }
    });
    const bursaHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: bursaBundle,
        initialLocation: DEFAULT_LOCATION }, React.createElement(WorldView))
    );
    expect(bursaHtml).toContain("TR-16 · Bursa");
    expect(bursaHtml).toContain("Marmara Denizi");
  });

  it("(c-2) 'Ana Hava Ekranına Taşı' akışı id, district, provinceCode ve doğrulanmış elevation alanlarını korur; hızlı ardışık harita tıklamalarında AbortController + sıra sayacı eski yanıtı iptal eder", async () => {
    const firstClickLat = 38.5419;
    const firstClickLon = 35.5297;
    const secondClickLat = 36.5444;
    const secondClickLon = 31.9956;

    const abortedUrls: string[] = [];
    let resolveSlowFirstWeather: (() => void) | null = null;
    let markFirstWeatherStarted: (() => void) | null = null;
    const firstWeatherStarted = new Promise<void>((resolve) => {
      markFirstWeatherStarted = resolve;
    });

    const erciyesLateBundle = buildWorldScenarioBundle({
      location: {
        id: "coord_38.542_35.530",
        name: "Erciyes Yamacı",
        admin1: "Kayseri",
        district: "Melikgazi",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: firstClickLat,
        lon: firstClickLon,
        elevation: 2215,
        timezone: "Europe/Istanbul"
      },
      tempC: -4.2,
      apparentTempC: -9.5,
      wetBulbC: -5.0,
      humidityPct: 86,
      cloudCoverPct: 90,
      precipMmHr: 1.8,
      popPct: 80,
      rawCode: 73,
      rawCondition: "Kar Yağışlı",
      precipType: "snow",
      precipPhase: "snow",
      airSnowCm: 2.2,
      groundSnowCm: 2.0,
      airSnowProbPct: 90,
      snowSlr: 12,
      snowLineElevationM: 1350,
      freezingLevelM: 2215,
      temp850hPa: -6.0
    });

    const alanyaFastBundle = buildWorldScenarioBundle({
      location: {
        id: "tr-07-alanya",
        name: "Alanya",
        admin1: "Antalya",
        district: "Alanya",
        provinceCode: "TR-07",
        country: "Türkiye",
        countryCode: "TR",
        lat: secondClickLat,
        lon: secondClickLon,
        elevation: 18,
        timezone: "Europe/Istanbul"
      },
      tempC: 19.6,
      apparentTempC: 19.8,
      wetBulbC: 15.1,
      humidityPct: 64,
      cloudCoverPct: 25,
      precipMmHr: 0,
      popPct: 8,
      rawCode: 1,
      rawCondition: "Az Bulutlu",
      precipType: "none",
      precipPhase: "none",
      airSnowCm: 0,
      groundSnowCm: 0,
      airSnowProbPct: 0,
      snowSlr: 10,
      snowLineElevationM: null,
      freezingLevelM: 3150,
      temp850hPa: 10.2
    });

    const raceMockFetch: typeof fetch = async (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      init?.signal?.addEventListener("abort", () => {
        abortedUrls.push(urlStr);
      });

      if (urlStr.startsWith("/api/reverse-geocode")) {
        if (urlStr.includes(firstClickLat.toFixed(4))) {
          return new Response(
            JSON.stringify({
              id: "coord_38.542_35.530",
              name: "Erciyes Yamacı",
              admin1: "Kayseri",
              district: "Melikgazi",
              provinceCode: "TR-38",
              country: "Türkiye",
              countryCode: "TR",
              elevation: 2215,
              timezone: "Europe/Istanbul"
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            id: "tr-07-alanya",
            name: "Alanya",
            admin1: "Antalya",
            district: "Alanya",
            provinceCode: "TR-07",
            country: "Türkiye",
            countryCode: "TR",
            elevation: 18,
            timezone: "Europe/Istanbul"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.startsWith("/api/weather")) {
        if (urlStr.includes("pc=TR-38")) {
          if (markFirstWeatherStarted) markFirstWeatherStarted();
          // Yavaş ilk istek: ikinci istek bittikten SONRA çözülür (signal dinlemeyen gecikmeli sunucu yanıtı simülasyonu)
          await new Promise<void>((resolve) => {
            resolveSlowFirstWeather = resolve;
          });
          return new Response(JSON.stringify(erciyesLateBundle), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify(alanyaFastBundle), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      throw new Error(`Unexpected URL in race test: ${urlStr}`);
    };

    const worldCoord = createWorldPointSelectionCoordinator({
      initialLocation: DEFAULT_LOCATION,
      fetchImpl: raceMockFetch
    });

    // 1. Tıklama (Erciyes) başlatılır ve /api/weather isteğine girdiği anda 2. Tıklama (Alanya) ateşlenir
    const pClick1 = worldCoord.pickCoords(firstClickLat, firstClickLon);
    await firstWeatherStarted;

    const pClick2 = worldCoord.pickCoords(secondClickLat, secondClickLon);
    const snapAfterClick2 = await pClick2;

    // İlk isteğin AbortSignal ile iptal edildiğini doğrula
    expect(abortedUrls.some((u) => u.includes("pc=TR-38"))).toBe(true);
    expect(snapAfterClick2.selectedLoc.id).toBe("tr-07-alanya");
    expect(snapAfterClick2.selectedLoc.provinceCode).toBe("TR-07");
    expect(snapAfterClick2.pointBundle?.current.temperature).toBe(19.6);

    // Şimdi gecikmiş 1. isteğin yanıtını serbest bırak: ASLA 2. noktanın (Alanya) üstüne yazamamalı!
    const releaseFirst = resolveSlowFirstWeather as (() => void) | null;
    if (releaseFirst) releaseFirst();
    await pClick1;

    const finalSnap = worldCoord.getSnapshot();
    expect(finalSnap.selectedLoc.id).toBe("tr-07-alanya");
    expect(finalSnap.selectedLoc.district).toBe("Alanya");
    expect(finalSnap.selectedLoc.provinceCode).toBe("TR-07");
    expect(finalSnap.selectedLoc.elevation).toBe(18);
    expect(finalSnap.pointBundle?.location.id).toBe("tr-07-alanya");
    expect(finalSnap.pointBundle?.current.temperature).toBe(19.6);
    expect(finalSnap.fetching).toBe(false);

    // "Ana Hava Ekranına Taşı" konum yükseltme + buildLocationHref("/", selectedLoc) kimlik bütünlüğü
    const enrichedSelectedLoc = enrichSelectedWorldLocation(
      finalSnap.selectedLoc,
      finalSnap.pointBundle,
      "TR-07"
    );
    expect(enrichedSelectedLoc).toMatchObject({
      id: "tr-07-alanya",
      name: "Alanya",
      admin1: "Antalya",
      district: "Alanya",
      provinceCode: "TR-07",
      elevation: 18,
      timezone: "Europe/Istanbul"
    });

    const homeHref = buildLocationHref("/", enrichedSelectedLoc);
    const parsedBack = parseLocationFromSearchParams(homeHref.slice(1));
    expect(parsedBack.kind).toBe("coords");
    if (parsedBack.kind === "coords") {
      expect(parsedBack.location.district).toBe("Alanya");
      expect(parsedBack.location.elevation).toBe(18);
      expect(parsedBack.location.timezone).toBe("Europe/Istanbul");
    }

    // WeatherEpochTransitionCoordinator ile ana ekrana taşındığında id, district, provinceCode, elevation tam korunur
    const epochCoord = createWeatherEpochTransitionCoordinator({
      initialLocation: DEFAULT_LOCATION,
      fetchImpl: async () =>
        new Response(JSON.stringify(alanyaFastBundle), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
    });
    const turn = epochCoord.switchLocation(enrichedSelectedLoc);
    await turn.weatherPromise;
    const promotedSnap = epochCoord.getSnapshot();
    expect(promotedSnap.activeLocation.id).toBe("tr-07-alanya");
    expect(promotedSnap.activeLocation.district).toBe("Alanya");
    expect(promotedSnap.activeLocation.provinceCode).toBe("TR-07");
    expect(promotedSnap.activeLocation.elevation).toBe(18);
  });
});
