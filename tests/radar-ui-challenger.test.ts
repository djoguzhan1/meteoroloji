import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => "/world"
}));

import LiveRadarMap from "../components/LiveRadarMap";
import { WeatherProvider } from "../context/WeatherContext";
import {
  interpolateMassAlongWaypoints,
  mergeRadarSystemIntel
} from "../lib/radar-intel-ui";
import type {
  GeoLocation,
  HourlyPoint,
  LifecycleWaypoint,
  RadarSystemIntelligencePayload,
  SoundingLevel
} from "../lib/weather-types";

function makeWp(overrides: Partial<LifecycleWaypoint> = {}): LifecycleWaypoint {
  return {
    offsetMin: 0,
    validAtIso: "2026-12-10T15:00",
    lat: 41.0,
    lon: 29.0,
    projectedDbz: 40,
    projectedRateMmHr: 10,
    projectedPhase: "rain",
    corridorRadiusKm: 10,
    stage: "INTENSIFYING",
    coupledHourIdx: 0,
    coupledHourIso: "2026-12-10T15:00",
    ...overrides
  };
}

describe("Gate 2 Challenger — Radar UI Coupling & Boundary Regressions", () => {
  it("interpolateMassAlongWaypoints rejects non-finite/null coordinates and wraps single-waypoint antimeridian longitudes", () => {
    const nanPos = interpolateMassAlongWaypoints(
      [makeWp({ offsetMin: 0, lat: Number.NaN, lon: Number.NaN }), makeWp({ offsetMin: 60, lat: 41, lon: 30 })],
      30
    );
    expect(nanPos).toBeNull();

    const nullPos = interpolateMassAlongWaypoints(
      [
        makeWp({
          offsetMin: 0,
          lat: null as unknown as number,
          lon: null as unknown as number
        }),
        makeWp({ offsetMin: 60, lat: 41, lon: 30 })
      ],
      30
    );
    expect(nullPos).toBeNull();

    const singleWrapped = interpolateMassAlongWaypoints(
      [makeWp({ offsetMin: 0, lat: 40, lon: 185 })],
      0
    );
    expect(singleWrapped).not.toBeNull();
    expect(singleWrapped!.lon).toBeCloseTo(-175, 4);
  });

  it("mergeRadarSystemIntel rehydrates empty coupledLayers levels by matching timestamps across :00 vs :00:00Z when hourIdx shifts", () => {
    const fallbackHourly: HourlyPoint[] = [
      {
        time: "2026-12-10T14:00",
        hourLabel: "14:00",
        dayLabel: "Bugün",
        temperature: 14,
        apparentTemperature: 13,
        humidity: 70,
        dewPoint: 9,
        pressure: 1012,
        windSpeed: 15,
        windGusts: 22,
        windDirection: 200,
        cloudCover: 40,
        visibilityKm: 12,
        uvIndex: 1,
        precipitation: 0,
        precipProbability: 10,
        precipConsensus: {
          agreeingModels: 7,
          totalModels: 8,
          minMm: 0,
          medianMm: 0,
          maxMm: 0.1
        },
        precipType: "none",
        precipPhase: "none",
        rainAccum: 0,
        snowAccum: 0,
        weatherCode: 2,
        condition: "Parçalı Bulutlu",
        isStorm: false,
        solarElevationDeg: 20,
        daylight: 0.7,
        cape: 150,
        cin: -5,
        liftedIndex: 1,
        freezingLevelM: 2300,
        temp850hPa: 5
      },
      {
        time: "2026-12-10T15:00",
        hourLabel: "15:00",
        dayLabel: "Bugün",
        temperature: 22,
        apparentTemperature: 22,
        humidity: 78,
        dewPoint: 18,
        pressure: 1010,
        windSpeed: 24,
        windGusts: 38,
        windDirection: 220,
        cloudCover: 85,
        visibilityKm: 9,
        uvIndex: 1,
        precipitation: 3.5,
        precipProbability: 85,
        precipConsensus: {
          agreeingModels: 6,
          totalModels: 8,
          minMm: 1.5,
          medianMm: 3.5,
          maxMm: 6.0
        },
        precipType: "rain",
        precipPhase: "rain",
        rainAccum: 3.5,
        snowAccum: 0,
        weatherCode: 63,
        condition: "Yağmurlu",
        isStorm: true,
        solarElevationDeg: 18,
        daylight: 0.6,
        cape: 1100,
        cin: -10,
        liftedIndex: -3.5,
        freezingLevelM: 2800,
        temp850hPa: 11
      }
    ];

    const fallbackSoundings: SoundingLevel[][] = [
      [
        { pressure: 1000, altitudeM: 100, temperature: 14, dewPoint: 10, humidity: 70, windSpeedKt: 10, windDirection: 200 },
        { pressure: 850, altitudeM: 1450, temperature: 5, dewPoint: 1, humidity: 70, windSpeedKt: 20, windDirection: 210 },
        { pressure: 700, altitudeM: 3000, temperature: -5, dewPoint: -10, humidity: 60, windSpeedKt: 30, windDirection: 220 },
        { pressure: 500, altitudeM: 5500, temperature: -20, dewPoint: -28, humidity: 50, windSpeedKt: 40, windDirection: 230 }
      ],
      [
        { pressure: 1000, altitudeM: 100, temperature: 22, dewPoint: 18, humidity: 80, windSpeedKt: 16, windDirection: 220 },
        { pressure: 850, altitudeM: 1450, temperature: 11, dewPoint: 7, humidity: 75, windSpeedKt: 26, windDirection: 230 },
        { pressure: 700, altitudeM: 3000, temperature: -1, dewPoint: -5, humidity: 70, windSpeedKt: 36, windDirection: 240 },
        { pressure: 500, altitudeM: 5500, temperature: -17, dewPoint: -23, humidity: 55, windSpeedKt: 48, windDirection: 250 }
      ]
    ];

    const polled15Z: RadarSystemIntelligencePayload = {
      generatedAtIso: "2026-12-10T15:00:00Z",
      provinceCode: "TR-34",
      targetLat: 41.0082,
      targetLon: 28.9784,
      radarBacked: true,
      systemRegime: "CONVECTIVE_CELLULAR",
      systemRegimeLabelTr: "Hücresel Konvektif Sistem",
      systemConfidencePct: 84,
      steeringSpeedKmh: 30,
      steeringFromDeg: 220,
      steeringToDeg: 40,
      decompositionSummaryTr: "1 kütle",
      extractedMasses: [
        {
          id: "m1",
          labelTr: "Çekirdek #1",
          regime: "CONVECTIVE_CELLULAR",
          centroidLat: 41.0082,
          centroidLon: 28.9784,
          areaKm2: 180,
          majorAxisKm: 18,
          minorAxisKm: 12,
          aspectRatio: 1.5,
          orientationDeg: 40,
          meanDbz: 36,
          peakDbz: 45,
          echotopProxyKm: 10,
          growthDbzPerMin: 0.1,
          steeringSpeedKmh: 30,
          steeringToDeg: 40,
          stage: "MATURE",
          peakProjectedDbz: 45,
          peakAtMin: 30,
          dissipationMinutes: 90,
          dissipationReasonCode: "DRY_ENTRAINMENT",
          dissipationReasonTr: "Sürüklenme",
          waypoints: [makeWp()],
          brainVotes: [],
          coupledLayers: [
            {
              hourIdx: 0,
              timeIso: "2026-12-10T15:00:00Z",
              hourLabel: "15:00",
              surfacePressureHpa: 1010,
              temp2mC: 22,
              wetBulbC: 18,
              dewPointC: 18,
              rhPct: 78,
              windSpeedKmh: 24,
              windDirectionDeg: 220,
              precipMmHr: 3.5,
              capeJkg: 1100,
              cinJkg: -10,
              liftedIndex: -3.5,
              kIndex: 32,
              bulkShear06Kt: 32,
              lapseRate700500CPerKm: 6.4,
              freezingLevelM: 2800,
              snowLineM: null,
              verticalVelocity700Ms: 0.3,
              lclHeightM: 500,
              lfcPressureHpa: 880,
              elPressureHpa: 320,
              levels: []
            }
          ]
        }
      ],
      initiationHotspots: []
    };

    const merged = mergeRadarSystemIntel(
      null,
      polled15Z,
      fallbackSoundings,
      fallbackHourly,
      "TR-34"
    )!;

    // Must match 2026-12-10T15:00 (tempC: 22), NOT 2026-12-10T14:00 (tempC: 14) via hourIdx=0 fallback
    expect(merged.extractedMasses[0].coupledLayers[0].levels[0].tempC).toBe(22);
  });

  it("LiveRadarMap SSR never emits NaN into SVG geometry attributes when mass axes or waypoint coordinates are NaN", () => {
    const istLoc: GeoLocation = {
      id: "tr-34-merkez",
      name: "İstanbul",
      admin1: "İstanbul",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.0082,
      lon: 28.9784,
      elevation: 39,
      timezone: "Europe/Istanbul"
    };

    const html = renderToStaticMarkup(
      React.createElement(
        WeatherProvider,
        { initialBundle: null, initialLocation: istLoc },
        React.createElement(LiveRadarMap, {
          selectedLat: istLoc.lat,
          selectedLon: istLoc.lon,
          selectedProvinceCode: "TR-34",
          selectedProvinceName: "İstanbul",
          presetCities: [],
          onPickCoords: () => {},
          onPickCity: () => {},
          systemIntel: {
            generatedAtIso: "2026-12-10T12:00:00Z",
            provinceCode: "TR-34",
            targetLat: istLoc.lat,
            targetLon: istLoc.lon,
            radarBacked: true,
            systemRegime: "SQUALL_LINE_BOW",
            systemRegimeLabelTr: "Bora Hattı",
            systemConfidencePct: 85,
            steeringSpeedKmh: 40,
            steeringFromDeg: 240,
            steeringToDeg: 60,
            decompositionSummaryTr: "1 hat",
            extractedMasses: [
              {
                id: "nan-mass",
                labelTr: "NaN Mass",
                regime: "SQUALL_LINE_BOW",
                centroidLat: istLoc.lat,
                centroidLon: istLoc.lon,
                areaKm2: 200,
                majorAxisKm: Number.NaN,
                minorAxisKm: 10,
                aspectRatio: 2.5,
                orientationDeg: 45,
                meanDbz: 42,
                peakDbz: 50,
                echotopProxyKm: 11,
                growthDbzPerMin: 0.1,
                steeringSpeedKmh: 40,
                steeringToDeg: 60,
                stage: "MATURE",
                peakProjectedDbz: 50,
                peakAtMin: 30,
                dissipationMinutes: null,
                dissipationReasonCode: "SUSTAINED_ACTIVE",
                dissipationReasonTr: "Aktif",
                waypoints: [
                  makeWp({
                    lat: Number.NaN,
                    lon: Number.NaN
                  })
                ],
                brainVotes: [],
                coupledLayers: []
              }
            ],
            initiationHotspots: []
          }
        })
      )
    );

    expect(html).not.toMatch(/(?:cx|cy|rx|ry)="NaN"/);
  });
});
