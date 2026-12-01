import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

let mockedPathname = "/";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => mockedPathname
}));

import AppShell, {
  buildProvinceQuickChips,
  resolveShellProvinceCode,
  resolveShellVerifiedElevation
} from "../../components/AppShell";
import CapeLabView from "../../components/CapeLabView";
import CumulusGameView, {
  buildLiveThermodynamicBriefing,
  resolveHudStageDisplayName
} from "../../components/CumulusGameView";
import DashboardView, {
  resolveStationTemporalTelemetry,
  sanitizeDashboardTextForProvince
} from "../../components/DashboardView";
import ExtendedDailyForecastPanel, {
  resolveDailySnowParityDiagnostics,
  resolveExtendedLocationMeta
} from "../../components/ExtendedDailyForecastPanel";
import HeroSceneView, {
  resolveHeroProvinceIdentity,
  resolveSafeRegimeLabel,
  resolveWaterBodyBadge
} from "../../components/HeroSceneView";
import HourlyForecastStrip, {
  computeHourlyStripPrecipSplit,
  isHourlySnowLineRelevantConsistent,
  resolveHourlyEffectiveSnowProbPct
} from "../../components/HourlyForecastStrip";
import ModelComparisonChart, {
  buildCanonicalModelChartUrl,
  computeHorizonModelSummary
} from "../../components/ModelComparisonChart";
import RadarNowcastRibbon, {
  resolveRadarNowcastModel
} from "../../components/RadarNowcastRibbon";
import SnowAndLightningObservatory, {
  sanitizeElevationBandsForProvince,
  sanitizeHourSnowTelemetry
} from "../../components/SnowAndLightningObservatory";
import TimeScrubber, {
  resolveScrubberPointSemantics
} from "../../components/TimeScrubber";
import WorldView, {
  resolveWorldPointTelemetrySummary
} from "../../components/WorldView";
import { WeatherProvider } from "../../context/WeatherContext";
import { CORE_MODEL_KEYS } from "../../lib/model-registry";
import type {
  ClimateRegionKey,
  ProvinceClientSummary,
  TrProvinceCode
} from "../../lib/provinces/types";
import {
  computeCanonicalPrecipSplit,
  resolveActiveTemporalView
} from "../../lib/temporal-view";
import { analyzeConvectiveProfile } from "../../lib/thermo-cape";
import {
  formatElevation,
  formatPrecip,
  formatTemperature
} from "../../lib/weather-client";
import type {
  AtmosCalibrationTierLabel,
  CoreModelKey,
  DailyPoint,
  ElevationSnowBand,
  GeoLocation,
  HourlyPoint,
  LightningProximityRadar,
  MetarObservation,
  Minutely15Point,
  ModelSeriesPoint,
  ModelVerificationRow,
  MultiModelBundle,
  PrecipPhase,
  PrecipType,
  SnowQualityLabelTr,
  SoundingLevel,
  SubseasonalOutlookBundle,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");
const CODE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs"] as const;

const BURSA_LEAK_RE = /\bBursa\b|Uludağ|Uludag|WMO\s*17116|\b17116\b|\bLTBR\b/i;

// ============================================================================
// RED-05 YARDIMCILARI: AST TABANLI DOĞRUDAN + ÖZYİNELEMELİ İSTEMCİ İZOLASYONU
// ============================================================================

function walkDirectoryRecursive(relDir: string): string[] {
  const absDir = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const fullPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkDirectoryRecursive(path.join(relDir, entry.name)));
    } else if (CODE_EXTS.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function hasUseClientDirective(code: string, fileName = "module.tsx"): boolean {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false);
  for (const stmt of sf.statements) {
    if (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression)) {
      if (stmt.expression.text === "use client") return true;
    } else {
      break;
    }
  }
  return false;
}

interface ExtractedImportEdge {
  specifier: string;
  isTypeOnly: boolean;
  kind: "import" | "export" | "dynamic-import" | "require";
}

function extractModuleImportsFromCode(
  code: string,
  fileName = "module.tsx"
): ExtractedImportEdge[] {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false);
  const edges: ExtractedImportEdge[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const isTypeOnly = Boolean(
        clause &&
          (clause.isTypeOnly ||
            (!clause.name &&
              clause.namedBindings &&
              ts.isNamedImports(clause.namedBindings) &&
              clause.namedBindings.elements.length > 0 &&
              clause.namedBindings.elements.every((el) => el.isTypeOnly)))
      );
      edges.push({
        specifier: node.moduleSpecifier.text,
        isTypeOnly,
        kind: "import"
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      edges.push({
        specifier: node.moduleSpecifier.text,
        isTypeOnly: Boolean(node.isTypeOnly),
        kind: "export"
      });
    } else if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length > 0 &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        edges.push({
          specifier: node.arguments[0].text,
          isTypeOnly: false,
          kind: "dynamic-import"
        });
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments.length > 0 &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        edges.push({
          specifier: node.arguments[0].text,
          isTypeOnly: false,
          kind: "require"
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return edges;
}

function resolveLocalModulePath(fromFile: string, specifier: string): string | null {
  let candidateBase: string | null = null;
  if (specifier.startsWith("@/")) {
    candidateBase = path.join(REPO_ROOT, specifier.slice(2));
  } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
    candidateBase = path.resolve(path.dirname(fromFile), specifier);
  }
  if (!candidateBase) return null;

  if (fs.existsSync(candidateBase) && fs.statSync(candidateBase).isFile()) {
    return candidateBase;
  }
  for (const ext of CODE_EXTS) {
    const withExt = `${candidateBase}${ext}`;
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return withExt;
    }
  }
  for (const ext of CODE_EXTS) {
    const asIndex = path.join(candidateBase, `index${ext}`);
    if (fs.existsSync(asIndex) && fs.statSync(asIndex).isFile()) {
      return asIndex;
    }
  }
  return candidateBase;
}

function classifyForbiddenServerTarget(
  specifier: string,
  resolvedAbsPath: string | null
): string | null {
  const cleanSpec = specifier.trim();
  const normRel = resolvedAbsPath
    ? path.relative(REPO_ROOT, resolvedAbsPath).replace(/\\/g, "/")
    : "";

  if (
    cleanSpec === "fs" ||
    cleanSpec === "node:fs" ||
    cleanSpec === "fs/promises" ||
    cleanSpec === "node:fs/promises"
  ) {
    return "node:fs";
  }

  if (
    normRel === "lib/weather.ts" ||
    cleanSpec === "@/lib/weather" ||
    cleanSpec === "@/lib/weather.ts" ||
    /(?:^|\/)lib\/weather(?:\.ts)?$/.test(cleanSpec)
  ) {
    return "lib/weather";
  }

  if (
    normRel.startsWith("lib/provinces/specs/") ||
    /(?:^|\/)provinces\/specs\//.test(cleanSpec)
  ) {
    return "lib/provinces/specs/*";
  }

  if (
    normRel.startsWith("lib/provinces/emos-weights/") ||
    /(?:^|\/)provinces\/emos-weights(?:\/|$)/.test(cleanSpec)
  ) {
    return "lib/provinces/emos-weights/*";
  }

  if (
    normRel === "lib/provinces/catalog-1102.ts" ||
    /(?:^|\/)provinces\/catalog-1102(?:\.ts)?$/.test(cleanSpec)
  ) {
    return "lib/provinces/catalog-1102";
  }

  if (
    normRel === "lib/provinces/mgm-national-live.ts" ||
    /(?:^|\/)provinces\/mgm-national-live(?:\.ts)?$/.test(cleanSpec)
  ) {
    return "lib/provinces/mgm-national-live";
  }

  if (
    normRel === "lib/provinces/registry.ts" ||
    /(?:^|\/)provinces\/registry(?:\.ts)?$/.test(cleanSpec)
  ) {
    return "lib/provinces/registry";
  }

  if (
    normRel === "lib/geocode-server.ts" ||
    /(?:^|\/)lib\/geocode-server(?:\.ts)?$/.test(cleanSpec)
  ) {
    return "lib/geocode-server";
  }

  return null;
}

// ============================================================================
// RED-04 YARDIMCILARI: 4 ARKETİP KONUM + 5-SEKME TAM SSR & TELEMETRİ DENETİMİ
// ============================================================================

interface ArchetypeScenarioInput {
  key: "erciyes" | "trabzon" | "erzurum" | "tokyo";
  label: string;
  location: GeoLocation;
  utcOffsetSeconds: number;
  climateRegion?: ClimateRegionKey;
  cumulusStageId?: ProvinceClientSummary["cumulusStageId"];
  expectedHudStageName: string;
  calibrationTier: AtmosCalibrationTierLabel;
  summaryCalibrationTier?: ProvinceClientSummary["calibrationTier"];
  temperatureC: number;
  apparentTemperatureC: number;
  wetBulbC: number;
  dewPointC: number;
  humidityPct: number;
  pressureHpa: number;
  windSpeedKmh: number;
  windGustsKmh: number;
  windDirectionDeg: number;
  cloudCoverPct: number;
  precipMmHr: number;
  popPct: number;
  precipType: PrecipType;
  precipPhase: PrecipPhase;
  snowSlr: number;
  airSnowCmHr: number;
  groundSnowCmHr: number;
  roadSnowCmHr: number;
  snowpackDepthCm: number;
  rawAirSnowProbPct: number;
  rawSnowLineM: number | null;
  freezingLevelM: number;
  wetBulbZeroM: number;
  temp850hPa: number;
  capeJkg: number;
  weatherCode: number;
  conditionTr: string;
  snowQualityTr: SnowQualityLabelTr;
  waterBodyLabelTr: string | null;
  seaOrLakeTempC: number | null;
  station: MetarObservation;
  subLocations?: ProvinceClientSummary["curatedSubLocations"];
  elevationSnowBands: ElevationSnowBand[];
  expected: {
    isWetActive: boolean;
    liquidRainMm: number;
    snowSweMm: number;
    airSnowProbPct: number;
    showSnowLine: boolean;
    effectiveSnowLineM: number | null;
    freezingLevelM: number;
  };
}

function buildConsistentSounding(params: {
  elevationM: number;
  surfaceTempC: number;
  surfaceDewC: number;
  surfaceHumidityPct: number;
  freezingLevelM: number;
  temp850hPa: number;
  windDirectionDeg: number;
}): SoundingLevel[] {
  const {
    elevationM,
    surfaceTempC,
    surfaceDewC,
    surfaceHumidityPct,
    freezingLevelM,
    temp850hPa,
    windDirectionDeg
  } = params;

  const psfc = Math.round(1015 * Math.exp(-elevationM / 8430));

  if (surfaceTempC <= 0) {
    // Yüzey ve tüm üst kolon 0°C altında -> donma sınırı tam olarak istasyon irtifasına (elevationM) kenetlenir
    return [
      {
        pressure: psfc,
        altitudeM: elevationM,
        temperature: surfaceTempC,
        dewPoint: surfaceDewC,
        humidity: surfaceHumidityPct,
        windSpeedKt: 14,
        windDirection: windDirectionDeg
      },
      {
        pressure: 700,
        altitudeM: Math.max(elevationM + 760, 3010),
        temperature: Number((surfaceTempC - 5.4).toFixed(1)),
        dewPoint: Number((surfaceDewC - 6.0).toFixed(1)),
        humidity: Math.max(45, surfaceHumidityPct - 6),
        windSpeedKt: 26,
        windDirection: (windDirectionDeg + 15) % 360
      },
      {
        pressure: 500,
        altitudeM: 5520,
        temperature: Number((surfaceTempC - 19.5).toFixed(1)),
        dewPoint: Number((surfaceDewC - 23.0).toFixed(1)),
        humidity: Math.max(32, surfaceHumidityPct - 24),
        windSpeedKt: 42,
        windDirection: (windDirectionDeg + 30) % 360
      },
      {
        pressure: 300,
        altitudeM: 9120,
        temperature: -46.0,
        dewPoint: -55.0,
        humidity: 28,
        windSpeedKt: 58,
        windDirection: (windDirectionDeg + 40) % 360
      }
    ];
  }

  // Pozitif yüzey sıcaklığında 0°C geçişini tam `freezingLevelM` irtifasına oturtan hidrostatik profil
  return [
    {
      pressure: psfc,
      altitudeM: elevationM,
      temperature: surfaceTempC,
      dewPoint: surfaceDewC,
      humidity: surfaceHumidityPct,
      windSpeedKt: 12,
      windDirection: windDirectionDeg
    },
    {
      pressure: 850,
      altitudeM: 1480,
      temperature: temp850hPa,
      dewPoint: Number((temp850hPa - 2.4).toFixed(1)),
      humidity: Math.min(96, surfaceHumidityPct + 4),
      windSpeedKt: 20,
      windDirection: (windDirectionDeg + 10) % 360
    },
    {
      pressure: 780,
      altitudeM: freezingLevelM,
      temperature: 0.0,
      dewPoint: -1.8,
      humidity: 86,
      windSpeedKt: 25,
      windDirection: (windDirectionDeg + 18) % 360
    },
    {
      pressure: 700,
      altitudeM: Math.max(freezingLevelM + 650, 3050),
      temperature: -4.8,
      dewPoint: -8.2,
      humidity: 74,
      windSpeedKt: 32,
      windDirection: (windDirectionDeg + 25) % 360
    },
    {
      pressure: 500,
      altitudeM: 5620,
      temperature: -20.4,
      dewPoint: -28.5,
      humidity: 48,
      windSpeedKt: 48,
      windDirection: (windDirectionDeg + 35) % 360
    },
    {
      pressure: 300,
      altitudeM: 9240,
      temperature: -45.2,
      dewPoint: -54.0,
      humidity: 32,
      windSpeedKt: 64,
      windDirection: (windDirectionDeg + 45) % 360
    }
  ];
}

function makeSafeRadar(): LightningProximityRadar {
  return {
    updatedAtIso: "2026-11-29T12:00",
    radarBacked: true,
    metarConfirmedTs: false,
    safetyLevel: "safe",
    safetyTitleTr: "Açık Alan Güvenli (Aktif Deşarj Yok)",
    safetyDetailTr: "0–40 km çevrede aktif yıldırım hücresi saptanmadı.",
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
        labelTr: "0–15 km · Acil Yakın Çember",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 4,
        status: "clear"
      },
      {
        ringKm: 40,
        labelTr: "15–40 km · Yaklaşma Çemberi",
        activeCellCount: 0,
        maxDbz: 0,
        estFlashesPerMin: 0,
        probabilityPct: 6,
        status: "clear"
      },
      {
        ringKm: 100,
        labelTr: "40–100 km · Erken Uyarı Ufku",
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

function buildVerificationRows(tempC: number): ModelVerificationRow[] {
  return CORE_MODEL_KEYS.map((modelKey, idx) => ({
    modelKey,
    label: modelKey.toUpperCase(),
    resolution: idx < 2 ? "9 km" : "13 km",
    tempRmseC: Number((0.75 + idx * 0.08).toFixed(2)),
    tempUbRmseC: Number((0.68 + idx * 0.07).toFixed(2)),
    tempBiasC: Number((idx % 2 === 0 ? 0.12 : -0.14).toFixed(2)),
    tempMaeC: Number((0.55 + idx * 0.06).toFixed(2)),
    pressureRmseHpa: 0.8,
    windRmseKmh: 3.4,
    dewPointRmseC: Number((Math.abs(tempC) * 0.01 + 0.7).toFixed(2)),
    precipBrier: Number((0.045 + idx * 0.005).toFixed(3)),
    matchedHours: 48,
    weightsPct: {
      temperature: idx === 0 ? 23 : idx === 1 ? 19 : 9,
      pressure: 12,
      wind: 12,
      precipitation: idx === 0 ? 22 : 11
    }
  }));
}

function buildArchetypeWeatherBundle(cfg: ArchetypeScenarioInput): {
  bundle: WeatherBundle;
  modelsBundle: MultiModelBundle;
} {
  const elevM = cfg.location.elevation ?? 100;
  const provCode = cfg.location.provinceCode ?? "GLOBAL";
  const isTr = provCode.startsWith("TR-");
  const plateNumber = isTr ? Number(provCode.slice(3)) : 0;

  const provinceSummary: ProvinceClientSummary | null =
    isTr && cfg.climateRegion && cfg.summaryCalibrationTier && cfg.cumulusStageId
      ? {
          provinceCode: provCode as TrProvinceCode,
          plateNumber,
          provinceName: cfg.location.admin1 ?? cfg.location.name,
          climateRegion: cfg.climateRegion,
          calibrationTier: cfg.summaryCalibrationTier,
          canonicalCenter: {
            id: `tr-${String(plateNumber).padStart(2, "0")}-merkez`,
            name: cfg.location.admin1 ?? cfg.location.name,
            stationLabel: `${cfg.location.admin1 ?? cfg.location.name} Merkez`,
            lat: cfg.location.lat,
            lon: cfg.location.lon,
            elevationM: elevM
          },
          mgmMeshStationCount: 14,
          activeWaterBodies:
            cfg.waterBodyLabelTr && cfg.seaOrLakeTempC !== null
              ? [
                  {
                    id: `${cfg.key}-sea`,
                    labelTr: cfg.waterBodyLabelTr,
                    kind: "open_sea",
                    liveTempC: cfg.seaOrLakeTempC,
                    upperHpa: 850
                  }
                ]
              : [],
          cumulusStageId: cfg.cumulusStageId,
          curatedSubLocations: cfg.subLocations ?? []
        }
      : null;

  const baseSounding = buildConsistentSounding({
    elevationM: elevM,
    surfaceTempC: cfg.temperatureC,
    surfaceDewC: cfg.dewPointC,
    surfaceHumidityPct: cfg.humidityPct,
    freezingLevelM: cfg.freezingLevelM,
    temp850hPa: cfg.temp850hPa,
    windDirectionDeg: cfg.windDirectionDeg
  });

  const dayDates = Array.from({ length: 15 }, (_, dIdx) => {
    const dt = new Date(Date.UTC(2026, 10, 29 + dIdx, 12, 0, 0));
    return dt.toISOString().slice(0, 10);
  });
  const dayNames = [
    "Bugün",
    "Yarın",
    "Sal",
    "Çar",
    "Per",
    "Cum",
    "Cmt",
    "Paz",
    "Pzt",
    "Sal",
    "Çar",
    "Per",
    "Cum",
    "Cmt",
    "Paz"
  ];

  const isWet = cfg.expected.isWetActive;
  const isSnow = isWet && cfg.precipPhase === "snow";

  const daily: DailyPoint[] = dayDates.map((date, dIdx) => ({
    date,
    dayName: dayNames[dIdx],
    horizonTier: dIdx < 7 ? "exact" : "synoptic",
    tempMin: Number((cfg.temperatureC - 3.2).toFixed(1)),
    tempMax: Number((cfg.temperatureC + 2.6).toFixed(1)),
    tempMinP10: Number((cfg.temperatureC - 4.6).toFixed(1)),
    tempMaxP90: Number((cfg.temperatureC + 4.1).toFixed(1)),
    tempNormalMin: Number((cfg.temperatureC - 2.0).toFixed(1)),
    tempNormalMax: Number((cfg.temperatureC + 3.0).toFixed(1)),
    tempAnomalyC: -0.4,
    weatherCode: cfg.weatherCode,
    condition: cfg.conditionTr,
    precipSum: isWet ? Number((cfg.precipMmHr * 6).toFixed(1)) : 0,
    precipP90: isWet ? Number((cfg.precipMmHr * 8).toFixed(1)) : 0,
    precipProbabilityMax: cfg.popPct,
    precipPhase: isWet ? cfg.precipPhase : "none",
    snowProbMaxPct: cfg.rawAirSnowProbPct,
    airSnowSumCm: isSnow ? Number((cfg.airSnowCmHr * 6).toFixed(1)) : 0,
    airSnowP90Cm: isSnow ? Number((cfg.airSnowCmHr * 8).toFixed(1)) : 0,
    groundSnowSumCm: isSnow ? Number((cfg.groundSnowCmHr * 6).toFixed(1)) : 0,
    groundSnowP90Cm: isSnow ? Number((cfg.groundSnowCmHr * 7.5).toFixed(1)) : 0,
    roadSnowSumCm: isSnow ? Number((cfg.roadSnowCmHr * 6).toFixed(1)) : 0,
    maxSnowpackDepthCm: cfg.snowpackDepthCm,
    snowSlrMean: cfg.snowSlr,
    snowQualityTr: cfg.snowQualityTr,
    minSnowLineM: cfg.rawSnowLineM,
    minSoilTempC: Number((cfg.temperatureC + 0.8).toFixed(1)),
    minRoadTempC: Number((cfg.temperatureC + 0.5).toFixed(1)),
    icingRiskMax: cfg.temperatureC <= -2 ? "low" : "none",
    blowingSnowMax: isSnow ? "drifting" : "none",
    dekStatus: "none",
    elevationSnowBands: cfg.elevationSnowBands,
    windSpeedMax: cfg.windSpeedKmh + 10,
    windGustMax: cfg.windGustsKmh + 8,
    dominantWindCompass: "KD",
    stormScoreMax: isWet ? 24 : 8,
    lightningProbMaxPct: isWet ? 10 : 2,
    uvIndexMax: 2.4,
    sunrise: `${date}T07:46`,
    sunset: `${date}T17:18`,
    confidencePct: dIdx < 7 ? 92 : 68,
    activeModelCount: 8,
    ensembleMemberCount: 212
  }));

  const startLocalWallMs = Date.UTC(2026, 10, 29, 12, 0, 0);
  const hourly: HourlyPoint[] = Array.from({ length: 48 }, (_, hIdx) => {
    const stepMs = startLocalWallMs + hIdx * 3_600_000;
    const isoLocal = new Date(stepMs).toISOString().slice(0, 16);
    const dIdx = Math.min(daily.length - 1, Math.floor(hIdx / 24));
    const stepOffset = hIdx === 0 ? 0 : hIdx === 3 ? -0.6 : 0;
    const stepTemp = Number((cfg.temperatureC + stepOffset).toFixed(1));
    const stepDew = Number((cfg.dewPointC + stepOffset).toFixed(1));

    return {
      time: isoLocal,
      hourLabel: isoLocal.slice(11, 16),
      dayLabel: daily[dIdx].dayName,
      temperature: stepTemp,
      tempP10: Number((stepTemp - 1.3).toFixed(1)),
      tempP90: Number((stepTemp + 1.3).toFixed(1)),
      apparentTemperature: Number((cfg.apparentTemperatureC + stepOffset).toFixed(1)),
      wetBulbC: Number((cfg.wetBulbC + stepOffset).toFixed(1)),
      humidity: cfg.humidityPct,
      dewPoint: stepDew,
      pressure: cfg.pressureHpa,
      windSpeed: cfg.windSpeedKmh,
      windGusts: cfg.windGustsKmh,
      windDirection: cfg.windDirectionDeg,
      cloudCover: cfg.cloudCoverPct,
      visibilityKm: isSnow ? 1.8 : isWet ? 7.5 : 18,
      uvIndex: 1.6,
      precipitation: cfg.precipMmHr,
      precipProbability: cfg.popPct,
      precipConsensus: {
        agreeingModels: isWet ? 8 : 0,
        totalModels: 8,
        minMm: isWet ? Number((cfg.precipMmHr * 0.75).toFixed(1)) : 0,
        medianMm: cfg.precipMmHr,
        maxMm: isWet ? Number((cfg.precipMmHr * 1.3).toFixed(1)) : 0,
        p90Mm: isWet ? Number((cfg.precipMmHr * 1.35).toFixed(1)) : 0
      },
      precipType: cfg.precipType,
      precipPhase: cfg.precipPhase,
      snowLineElevationM: cfg.rawSnowLineM,
      wetBulbZeroM: cfg.wetBulbZeroM,
      freezingLevelM: cfg.freezingLevelM,
      rainAccum:
        isWet && !isSnow ? Number(((hIdx + 1) * cfg.precipMmHr).toFixed(1)) : 0,
      snowAccum: isSnow ? Number(((hIdx + 1) * cfg.airSnowCmHr).toFixed(2)) : 0,
      airSnowCm: cfg.airSnowCmHr,
      airSnowProbPct: cfg.rawAirSnowProbPct,
      groundSnowCm: cfg.groundSnowCmHr,
      roadSnowCm: cfg.roadSnowCmHr,
      snowpackDepthCm: cfg.snowpackDepthCm,
      roadSnowDepthCm: isSnow ? Number((cfg.roadSnowCmHr * 3).toFixed(1)) : 0,
      soilTempC: Number((stepTemp + 0.8).toFixed(1)),
      roadTempC: Number((stepTemp + 0.5).toFixed(1)),
      snowSlr: cfg.snowSlr,
      snowQualityTr: cfg.snowQualityTr,
      icingRisk: stepTemp <= -2 ? "low" : "none",
      blowingSnowRisk: isSnow ? "drifting" : "none",
      dekStatus: "none",
      elevationSnowBands: cfg.elevationSnowBands,
      weatherCode: cfg.weatherCode,
      condition: cfg.conditionTr,
      isStorm: false,
      stormScore: isWet ? 20 : 6,
      lightningProbPct: isWet ? 8 : 2,
      lpiJkg: 0,
      lightningFlashesPerMin: 0,
      cgFractionPct: 26,
      isThundersnow: false,
      solarElevationDeg: 26,
      daylight: 0.72,
      cape: cfg.capeJkg,
      cin: -12,
      liftedIndex: 1.5,
      temp850hPa: cfg.temp850hPa,
      stabilityGrade: "LOCKED"
    };
  });

  // 24 adet 15-dakikalık radar dilimi: İlk 4 dilimin toplamı hourly[0].precipitation ile 1-e-1 kütle korunumlu!
  // Kuru Erzurum'da 0.02 mm eşik-altı gürültü verilerek PRECIP_WETNESS_CONTRACT (< 0.05 mm) bastırması da sınanır.
  const quarterPrecipMm = isWet
    ? Number((cfg.precipMmHr / 4).toFixed(2))
    : cfg.key === "erzurum"
      ? 0.02
      : 0;

  const minutely15: Minutely15Point[] = Array.from({ length: 24 }, (_, qIdx) => {
    const qMs = startLocalWallMs + qIdx * 15 * 60_000;
    const qIso = new Date(qMs).toISOString().slice(0, 16);
    return {
      time: qIso,
      label: qIso.slice(11, 16),
      temperature: cfg.temperatureC,
      precipitation: quarterPrecipMm,
      rain: isWet && !isSnow ? quarterPrecipMm : 0,
      snowfall: isSnow ? Number((cfg.airSnowCmHr / 4).toFixed(2)) : 0,
      windGusts: cfg.windGustsKmh,
      cape: cfg.capeJkg,
      lightningPotential: 0,
      weatherCode: cfg.weatherCode,
      precipPhase: isWet ? cfg.precipPhase : "none"
    };
  });

  const subseasonal: SubseasonalOutlookBundle = {
    fetchedAt: "2026-11-29T09:00:00.000Z",
    ensembleMembers: 52,
    modelsLabel: "52-Üye GEFSv12 + GEPS",
    biasShiftMaxC: -0.15,
    biasShiftMinC: -0.1,
    weeks: [
      {
        weekIndex: 3,
        titleTr: "3. Hafta Görünümü",
        dateRangeTr: "14–20 Ara",
        meanAnomalyC: -0.8,
        tempMaxRangeC: [cfg.temperatureC - 1, cfg.temperatureC + 3],
        tempMinRangeC: [cfg.temperatureC - 5, cfg.temperatureC - 1],
        wetDaysExpected: isWet ? 4 : 1,
        meanWetProbPct: isWet ? 58 : 12,
        confidencePct: 62,
        dominantRegimeTr: `${cfg.location.name} Sinoptik Akışı`,
        summaryNoteTr: `${cfg.location.name} için mevsim normalleri bandında seyir.`
      }
    ],
    days: [
      {
        date: "2026-12-14",
        dayLabel: "14 Ara",
        weekIndex: 3,
        tempMaxP10: cfg.temperatureC - 1,
        tempMaxP25: cfg.temperatureC + 0.5,
        tempMaxP50: cfg.temperatureC + 2,
        tempMaxP75: cfg.temperatureC + 3.2,
        tempMaxP90: cfg.temperatureC + 4.5,
        tempMinP25: cfg.temperatureC - 4.5,
        tempMinP50: cfg.temperatureC - 3.0,
        tempMinP75: cfg.temperatureC - 1.5,
        tempNormalMax: cfg.temperatureC + 2.5,
        tempNormalMin: cfg.temperatureC - 2.5,
        anomalyC: -0.5,
        wetProbPct: isWet ? 64 : 8,
        precipP50Mm: isWet ? 4.2 : 0,
        precipP90Mm: isWet ? 8.5 : 0,
        snowProbPct: isSnow ? 82 : 0,
        airSnowP50Cm: isSnow ? 5.8 : 0,
        airSnowP90Cm: isSnow ? 11.4 : 0,
        groundSnowP50Cm: isSnow ? 4.6 : 0,
        groundSnowP90Cm: isSnow ? 9.2 : 0,
        estSnowLineM: cfg.rawSnowLineM,
        confidencePct: 61,
        ensembleMembers: 52,
        weatherCode: cfg.weatherCode,
        regimeTagTr: "Normal Bandı"
      }
    ]
  };

  const modelSnapshot = (val: number) => ({
    ecmwfIfs: val,
    ecmwfAifs: val,
    icon: val,
    ukmo: val,
    gfs: val,
    meteofrance: val,
    gem: val,
    jma: val
  });

  const bundle: WeatherBundle = {
    location: { ...cfg.location },
    provinceSummary,
    source: "hybrid-nwp-verified",
    fetchedAt: "2026-11-29T09:00:00.000Z",
    timezone: cfg.location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: cfg.utcOffsetSeconds,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: "2026-11-29T09:00:00.000Z",
      cachedAtMs: Date.parse("2026-11-29T09:00:00.000Z"),
      ageSeconds: 45,
      modelsRespondedCount: 8
    },
    current: {
      time: hourly[0].time,
      temperature: cfg.temperatureC,
      apparentTemperature: cfg.apparentTemperatureC,
      wetBulbC: cfg.wetBulbC,
      tempBand: {
        p10: Number((cfg.temperatureC - 1.2).toFixed(1)),
        p50: cfg.temperatureC,
        p90: Number((cfg.temperatureC + 1.2).toFixed(1)),
        members: 212
      },
      humidity: cfg.humidityPct,
      dewPoint: cfg.dewPointC,
      pressure: cfg.pressureHpa,
      pressureDelta3h: -0.9,
      pressureTrend: "düşüyor",
      pressureTrendDetail: "Yavaş düşüyor",
      windSpeed: cfg.windSpeedKmh,
      windGusts: cfg.windGustsKmh,
      windDirection: cfg.windDirectionDeg,
      beaufort: { scale: 4, label: "Orta rüzgar" },
      cloudCover: cfg.cloudCoverPct,
      visibilityKm: hourly[0].visibilityKm,
      uvIndex: 1.6,
      uvLabel: "Düşük",
      precipitation: cfg.precipMmHr,
      precipProbability: cfg.popPct,
      precipConsensus: hourly[0].precipConsensus,
      precipType: cfg.precipType,
      precipPhase: cfg.precipPhase,
      snowLineElevationM: cfg.rawSnowLineM,
      airSnowCmHr: cfg.airSnowCmHr,
      groundSnowCmHr: cfg.groundSnowCmHr,
      roadSnowCmHr: cfg.roadSnowCmHr,
      snowpackDepthCm: cfg.snowpackDepthCm,
      snowSlr: cfg.snowSlr,
      snowQualityTr: cfg.snowQualityTr,
      soilTempC: hourly[0].soilTempC,
      roadTempC: hourly[0].roadTempC,
      icingRisk: hourly[0].icingRisk,
      blowingSnowRisk: hourly[0].blowingSnowRisk,
      dekStatus: "none",
      lightningProbPct: hourly[0].lightningProbPct,
      lightningFlashesPerMin: 0,
      isThundersnow: false,
      weatherCode: cfg.weatherCode,
      condition: cfg.conditionTr,
      isStorm: false,
      stormScore: hourly[0].stormScore,
      isDay: true,
      solarElevationDeg: 26,
      daylight: 0.72,
      sunrise: daily[0].sunrise,
      sunset: daily[0].sunset,
      temp850hPa: cfg.temp850hPa
    },
    airQuality: {
      europeanAqi: 18,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "5 µg/m³",
      pm25: 5,
      pm10: 11,
      ozone: 42,
      no2: 8,
      so2: 2,
      dust: 3
    },
    hourly,
    minutely15,
    daily,
    subseasonal,
    sounding: baseSounding,
    hourlySoundings: hourly.map((h) =>
      buildConsistentSounding({
        elevationM: elevM,
        surfaceTempC: h.temperature,
        surfaceDewC: h.dewPoint,
        surfaceHumidityPct: h.humidity,
        freezingLevelM: h.freezingLevelM ?? cfg.freezingLevelM,
        temp850hPa: h.temp850hPa ?? cfg.temp850hPa,
        windDirectionDeg: h.windDirection
      })
    ),
    nativeConvective: {
      cape: cfg.capeJkg,
      cin: -12,
      liftedIndex: 1.5,
      freezingLevelM: cfg.freezingLevelM
    },
    storm: {
      score: hourly[0].stormScore ?? 6,
      level: "calm",
      label: "Sakin Atmosfer",
      color: "#10b981",
      lightningProbPct: hourly[0].lightningProbPct ?? 2,
      hailRisk: "Yok",
      flashFloodRisk: "Yok",
      expectedPeakGustP50: cfg.windGustsKmh,
      expectedPeakGustP90: cfg.windGustsKmh + 8,
      components: {
        convective: 6,
        wind: 14,
        rainfall: isWet ? 24 : 0,
        synoptic: 10
      },
      nextWindow: null,
      drivers: []
    },
    snowAndLightning: {
      referenceElevationM: elevM,
      soilTempNowC: hourly[0].soilTempC ?? cfg.temperatureC,
      roadTempNowC: hourly[0].roadTempC ?? cfg.temperatureC,
      hasAnySnow15d: isSnow,
      hasAnySnow30d: isSnow,
      nextSnowHourIso: isSnow ? hourly[0].time : null,
      nextSnowDateYmd: isSnow ? daily[0].date : null,
      total15dAirSnowCm: isSnow ? Number((cfg.airSnowCmHr * 6).toFixed(1)) : 0,
      total15dGroundSnowCm: isSnow ? Number((cfg.groundSnowCmHr * 6).toFixed(1)) : 0,
      total15dRoadSnowCm: isSnow ? Number((cfg.roadSnowCmHr * 6).toFixed(1)) : 0,
      peak15dSnowpackCm: cfg.snowpackDepthCm,
      lowest15dSnowLineM: cfg.expected.showSnowLine ? cfg.rawSnowLineM : null,
      dekStatus15d: "none",
      dekDeltaTSst850C: null,
      maxIcingRisk48h: cfg.temperatureC <= -2 ? "low" : "none",
      maxBlowingSnow48h: isSnow ? "drifting" : "none",
      lightningRadar: makeSafeRadar(),
      peak48hLightningProbPct: isWet ? 10 : 2,
      peak168hLightningProbPct: isWet ? 12 : 4,
      peak168hFlashesPerMin: 0,
      hasThundersnow168h: false,
      nextLightningHourIso: null
    },
    hybrid: {
      engineVersion: "ATMOS-Core v5.0",
      activeModels: [
        "ECMWF IFS",
        "ECMWF AIFS",
        "DWD ICON",
        "UKMO",
        "ARPEGE",
        "NOAA GFS",
        "GEM",
        "JMA"
      ],
      ensembleMembers: 212,
      confidencePct: 92,
      tempSpreadC: 0.8,
      pressureSpreadHpa: 0.7,
      currentBreakdown: {
        temperature: modelSnapshot(cfg.temperatureC),
        pressure: modelSnapshot(cfg.pressureHpa),
        windSpeed: modelSnapshot(cfg.windSpeedKmh),
        temp850hPa: modelSnapshot(cfg.temp850hPa),
        precipitation: modelSnapshot(cfg.precipMmHr),
        cape: modelSnapshot(cfg.capeJkg)
      },
      verification: {
        mode: isTr ? "live-mgm-mesh" : "live-station-24h",
        station: cfg.station,
        stations: [cfg.station],
        matchedHours: 48,
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon",
          precipitation: "ecmwfIfs"
        },
        calibration: {
          active: true,
          stationCount: 1,
          stationIds: [cfg.station.icaoId],
          envLapseRateCPerKm: -6.1,
          nowcastTempDeltaC: -0.2,
          nowcastKalmanGain: 0.64,
          ensembleMembers: 212,
          meanTempBiasRemovedC: -0.18
        },
        rows: buildVerificationRows(cfg.temperatureC)
      },
      attributions: [
        {
          parameter: "2m Sıcaklık & Çiy Noktası",
          primaryEngine: "8-Model L1-EMOS + Kalman",
          weightsLabel: "IFS %23 · AIFS %19 · ICON %14",
          standardRef: "WMO-No. 8 Hipsometrik İndirgeme",
          reason: `${cfg.location.name} (${elevM} m) yerel topoğrafik kalibrasyonu aktif.`
        }
      ],
      engineMeta: {
        activeRegime: isSnow
          ? "OROGRAPHIC_SNOW"
          : isWet
            ? "COASTAL_UPSLOPE"
            : cfg.temperatureC < -8
              ? "SIBERIAN_COLD_POOL"
              : "SYNOPTIC_RIDGE",
        activeRegimeLabel: `${cfg.location.name} Sinoptik Akış Rejimi`,
        verticalMechanism: isWet ? "UPSLOPE" : "HYDROSTATIC_STABLE",
        froudeNumber: 1.15,
        stabilityPct: 93,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 5,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "KOŞU UZLAŞISI",
        radarSummaryCode: isWet ? "RAIN_ACTIVE" : "DRY_CLEAR",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        radarAvailable: isWet,
        currentRadarDbz: isWet ? 34 : 0,
        currentRadarRainMmHr: isWet ? cfg.precipMmHr : 0,
        bursaTier1Online: 0,
        ltbrIsolated: false,
        marmaraSstC: null,
        provinceCode: provCode,
        provinceName: cfg.location.admin1 ?? cfg.location.name,
        calibrationTier: cfg.calibrationTier,
        tier1OnlineCount: 1,
        seaOrLakeTempC: cfg.seaOrLakeTempC,
        waterBodyLabelTr: cfg.waterBodyLabelTr,
        activeMicroclimateTags: [
          `${cfg.location.name} · ${elevM} m İrtifa Kilidi`
        ],
        mgmDistrictMatched: cfg.location.district ?? null
      }
    }
  };

  const toSeries = (pick: (h: HourlyPoint) => number): ModelSeriesPoint[] =>
    hourly.map((h) => {
      const v = pick(h);
      return {
        time: h.time,
        hourLabel: h.hourLabel,
        dayLabel: h.dayLabel,
        ecmwfIfs: v,
        ecmwfAifs: Number((v + 0.2).toFixed(2)),
        icon: Number((v - 0.2).toFixed(2)),
        ukmo: v,
        gfs: Number((v + 0.3).toFixed(2)),
        meteofrance: v,
        gem: Number((v - 0.1).toFixed(2)),
        jma: v
      };
    });

  const sumPrecip72 = Number(
    hourly.reduce((acc, h) => acc + h.precipitation, 0).toFixed(2)
  );
  const perModelRecord = <T,>(val: T): Record<CoreModelKey, T> => ({
    ecmwfIfs: val,
    ecmwfAifs: val,
    icon: val,
    ukmo: val,
    meteofrance: val,
    gfs: val,
    gem: val,
    jma: val
  });

  const modelsBundle: MultiModelBundle = {
    fetchedAt: bundle.fetchedAt,
    lat: cfg.location.lat,
    lon: cfg.location.lon,
    id: cfg.location.id,
    district: cfg.location.district,
    elevation: elevM,
    name: cfg.location.name,
    admin1: cfg.location.admin1,
    provinceCode: provCode,
    country: cfg.location.country,
    timezone: bundle.timezone,
    utcOffsetSeconds: cfg.utcOffsetSeconds,
    freshness: bundle.freshness,
    temp2m: toSeries((h) => h.temperature),
    temp850: toSeries((h) => h.temp850hPa ?? cfg.temp850hPa),
    precip: toSeries((h) => h.precipitation),
    wind10m: toSeries((h) => h.windSpeed),
    summary: {
      precip72h: perModelRecord(sumPrecip72),
      precip168h: perModelRecord(sumPrecip72),
      maxSpreadTemp2m: 0.5,
      min850hPa: perModelRecord(cfg.temp850hPa)
    }
  };

  return { bundle, modelsBundle };
}

function buildFourArchetypeScenarios(): ArchetypeScenarioInput[] {
  return [
    // (A) Erciyes Kayak Merkezi (TR-38, Melikgazi, 2215 m, yoğun kar -5.2°C, 4.4 mm/sa, SLR 14:1, snowLineM: 1380, freezingLevelM: 2215)
    {
      key: "erciyes",
      label: "Erciyes Kayak Merkezi (TR-38 · Melikgazi · 2215 m)",
      location: {
        id: "tr-38-erciyes-kayak-merkezi",
        name: "Erciyes Kayak Merkezi",
        district: "Melikgazi",
        admin1: "Kayseri",
        provinceCode: "TR-38",
        country: "Türkiye",
        countryCode: "TR",
        lat: 38.5414,
        lon: 35.5269,
        elevation: 2215,
        timezone: "Europe/Istanbul"
      },
      utcOffsetSeconds: 10800,
      climateRegion: "IC_ANADOLU",
      cumulusStageId: "anadolu",
      expectedHudStageName: "Anadolu Süper Hücresi",
      calibrationTier: "TIER_A_EMPIRICAL_WMO",
      summaryCalibrationTier: "TIER_A_WMO",
      temperatureC: -5.2,
      apparentTemperatureC: -11.4,
      wetBulbC: -5.6,
      dewPointC: -6.3,
      humidityPct: 92,
      pressureHpa: 1016.2,
      windSpeedKmh: 28,
      windGustsKmh: 46,
      windDirectionDeg: 35,
      cloudCoverPct: 96,
      precipMmHr: 4.4,
      popPct: 92,
      precipType: "snow",
      precipPhase: "snow",
      snowSlr: 14,
      airSnowCmHr: 6.16, // 4.4 mm * (14 / 10) = 6.16 cm -> snowSweMm = 4.40 mm, liquidRainMm = 0
      groundSnowCmHr: 5.4,
      roadSnowCmHr: 4.1,
      snowpackDepthCm: 78,
      rawAirSnowProbPct: 96,
      rawSnowLineM: 1380,
      freezingLevelM: 2215,
      wetBulbZeroM: 1520,
      temp850hPa: -6.8,
      capeJkg: 65,
      weatherCode: 75,
      conditionTr: "Yoğun Kar Yağışlı",
      snowQualityTr: "Kristal Toz Kar",
      waterBodyLabelTr: null,
      seaOrLakeTempC: null,
      station: {
        icaoId: "LTAU",
        stationName: "Kayseri Erkilet",
        distanceKm: 24.5,
        elevationM: 1054,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "LTAU 290850Z 03014KT 4000 -SN OVC018 M01/M03 Q1016",
        tempC: 1.8,
        dewPointC: -0.4,
        windSpeedKmh: 22,
        windGustKmh: 34,
        windDirectionDeg: 30,
        qnhHpa: 1016,
        visibilityKm: 4.0,
        wxString: "-SN"
      },
      subLocations: [
        {
          id: "tr-38-kocasinan",
          name: "Kocasinan",
          role: "plain",
          lat: 38.7348,
          lon: 35.4826,
          elevationM: 1054
        },
        {
          id: "tr-38-erciyes-kayak-merkezi",
          name: "Erciyes Kayak Merkezi",
          role: "summit",
          lat: 38.5414,
          lon: 35.5269,
          elevationM: 2215
        }
      ],
      elevationSnowBands: [
        {
          id: "tr-38_band_low",
          labelTr: "Kızılırmak Havzası",
          elevationM: 980,
          tempMeanC: 2.4,
          wetBulbMeanC: 1.1,
          precipPhase: "sleet",
          snowProbPct: 35,
          airSnowCm: 0.4,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 8,
          snowQualityTr: "Sulu Kar / Sepken"
        },
        {
          id: "tr-38_band_center",
          labelTr: "Kayseri Merkez",
          elevationM: 1054,
          tempMeanC: 1.8,
          wetBulbMeanC: 0.6,
          precipPhase: "sleet",
          snowProbPct: 48,
          airSnowCm: 0.8,
          groundSnowCm: 0.2,
          roadSnowCm: 0,
          maxSnowpackCm: 1,
          slr: 9,
          snowQualityTr: "Ağır Islak Kar"
        },
        {
          id: "tr-38_band_foothill",
          labelTr: "Hisarcık Yamaç",
          elevationM: 1650,
          tempMeanC: -1.8,
          wetBulbMeanC: -2.3,
          precipPhase: "snow",
          snowProbPct: 88,
          airSnowCm: 3.9,
          groundSnowCm: 3.2,
          roadSnowCm: 2.1,
          maxSnowpackCm: 34,
          slr: 12,
          snowQualityTr: "Kuru Kar"
        },
        {
          id: "tr-38_band_summit",
          labelTr: "Erciyes Kayak Merkezi",
          elevationM: 2215,
          tempMeanC: -5.2,
          wetBulbMeanC: -5.6,
          precipPhase: "snow",
          snowProbPct: 96,
          airSnowCm: 6.16,
          groundSnowCm: 5.4,
          roadSnowCm: 4.1,
          maxSnowpackCm: 78,
          slr: 14,
          snowQualityTr: "Kristal Toz Kar",
          isReferenceBand: true
        }
      ],
      expected: {
        isWetActive: true,
        liquidRainMm: 0,
        snowSweMm: 4.4,
        airSnowProbPct: 96,
        showSnowLine: true,
        effectiveSnowLineM: 1380,
        freezingLevelM: 2215
      }
    },

    // (B) Trabzon (TR-61, 39 m, kıyı yağmuru +11.4°C, Doğu Karadeniz · 15.2°C, snowLineM: 1850)
    {
      key: "trabzon",
      label: "Trabzon (TR-61 · Ortahisar · 39 m)",
      location: {
        id: "trabzon-tr",
        name: "Trabzon",
        district: "Ortahisar",
        admin1: "Trabzon",
        provinceCode: "TR-61",
        country: "Türkiye",
        countryCode: "TR",
        lat: 41.0027,
        lon: 39.7168,
        elevation: 39,
        timezone: "Europe/Istanbul"
      },
      utcOffsetSeconds: 10800,
      climateRegion: "KARADENIZ",
      cumulusStageId: "marmara",
      expectedHudStageName: "Karadeniz Yamacı",
      calibrationTier: "TIER_A_EMPIRICAL_WMO",
      summaryCalibrationTier: "TIER_A_WMO",
      temperatureC: 11.4,
      apparentTemperatureC: 9.8,
      wetBulbC: 9.7,
      dewPointC: 8.5,
      humidityPct: 83,
      pressureHpa: 1014.8,
      windSpeedKmh: 22,
      windGustsKmh: 36,
      windDirectionDeg: 320,
      cloudCoverPct: 92,
      precipMmHr: 3.2,
      popPct: 88,
      precipType: "rain",
      precipPhase: "rain",
      snowSlr: 10,
      airSnowCmHr: 0,
      groundSnowCmHr: 0,
      roadSnowCmHr: 0,
      snowpackDepthCm: 0,
      rawAirSnowProbPct: 0,
      rawSnowLineM: 1850,
      freezingLevelM: 2150,
      wetBulbZeroM: 1960,
      temp850hPa: 2.4,
      capeJkg: 180,
      weatherCode: 63,
      conditionTr: "Yağmurlu",
      snowQualityTr: "Yok",
      waterBodyLabelTr: "Doğu Karadeniz",
      seaOrLakeTempC: 15.2,
      station: {
        icaoId: "LTCG",
        stationName: "Trabzon Havalimanı",
        distanceKm: 4.8,
        elevationM: 32,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "LTCG 290850Z 32012KT 7000 RA BKN018 OVC035 11/09 Q1015",
        tempC: 11.3,
        dewPointC: 8.6,
        windSpeedKmh: 22,
        windGustKmh: 34,
        windDirectionDeg: 320,
        qnhHpa: 1015,
        visibilityKm: 7.0,
        wxString: "RA"
      },
      subLocations: [
        {
          id: "tr-61-akcaabat",
          name: "Akçaabat",
          role: "coast",
          lat: 41.0206,
          lon: 39.5708,
          elevationM: 18
        },
        {
          id: "tr-61-uzungol",
          name: "Uzungöl",
          role: "foothill",
          lat: 40.6194,
          lon: 40.2925,
          elevationM: 1100
        },
        {
          id: "tr-61-zigana-gecidi",
          name: "Zigana Geçidi",
          role: "summit",
          lat: 40.6428,
          lon: 39.4067,
          elevationM: 2032
        }
      ],
      elevationSnowBands: [
        {
          id: "tr-61_band_coast",
          labelTr: "Trabzon Kıyı (Ortahisar)",
          elevationM: 39,
          tempMeanC: 11.4,
          wetBulbMeanC: 9.7,
          precipPhase: "rain",
          snowProbPct: 0,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 10,
          snowQualityTr: "Yok",
          isReferenceBand: true
        },
        {
          id: "tr-61_band_mid",
          labelTr: "Maçka Vadisi",
          elevationM: 420,
          tempMeanC: 8.9,
          wetBulbMeanC: 7.4,
          precipPhase: "rain",
          snowProbPct: 0,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 10,
          snowQualityTr: "Yok"
        },
        {
          id: "tr-61_band_foothill",
          labelTr: "Uzungöl / Çaykara",
          elevationM: 1100,
          tempMeanC: 4.2,
          wetBulbMeanC: 3.1,
          precipPhase: "rain",
          snowProbPct: 8,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 10,
          snowQualityTr: "Yok"
        },
        {
          id: "tr-61_band_summit",
          labelTr: "Zigana Zirve",
          elevationM: 2032,
          tempMeanC: -1.1,
          wetBulbMeanC: -1.6,
          precipPhase: "snow",
          snowProbPct: 86,
          airSnowCm: 4.2,
          groundSnowCm: 3.4,
          roadSnowCm: 2.2,
          maxSnowpackCm: 28,
          slr: 12,
          snowQualityTr: "Nemli Örtü Karı"
        }
      ],
      expected: {
        isWetActive: true,
        liquidRainMm: 3.2,
        snowSweMm: 0,
        airSnowProbPct: 0,
        showSnowLine: true,
        effectiveSnowLineM: 1850,
        freezingLevelM: 2150
      }
    },

    // (C) Erzurum (TR-25, 1890 m, kuru Sibirya ayazı -14.6°C, 0.0 mm, PoP %4, showSnowLine: false, airSnowProbPct: 0)
    // Ham veride kasıtlı olarak kirli snowLineElevationM: 950 ve rawAirSnowProbPct: 38 verilir ki kuru ayaz kapısının (%100) bunları bastırdığı kanıtlansın!
    {
      key: "erzurum",
      label: "Erzurum (TR-25 · Yakutiye · 1890 m)",
      location: {
        id: "tr-25-erzurum-merkez",
        name: "Erzurum",
        district: "Yakutiye",
        admin1: "Erzurum",
        provinceCode: "TR-25",
        country: "Türkiye",
        countryCode: "TR",
        lat: 39.9043,
        lon: 41.2679,
        elevation: 1890,
        timezone: "Europe/Istanbul"
      },
      utcOffsetSeconds: 10800,
      climateRegion: "DOGU_ANADOLU",
      cumulusStageId: "anadolu",
      expectedHudStageName: "Anadolu Süper Hücresi",
      calibrationTier: "TIER_A_EMPIRICAL_WMO",
      summaryCalibrationTier: "TIER_A_WMO",
      temperatureC: -14.6,
      apparentTemperatureC: -19.8,
      wetBulbC: -15.4,
      dewPointC: -18.2,
      humidityPct: 68,
      pressureHpa: 1031.4,
      windSpeedKmh: 9,
      windGustsKmh: 16,
      windDirectionDeg: 65,
      cloudCoverPct: 12,
      precipMmHr: 0.0,
      popPct: 4,
      precipType: "none",
      precipPhase: "none",
      snowSlr: 16,
      airSnowCmHr: 0,
      groundSnowCmHr: 0,
      roadSnowCmHr: 0,
      snowpackDepthCm: 0,
      rawAirSnowProbPct: 38, // isBoneDry (0.0 mm & PoP %4 < 15) kapısı bunu tüm 5 sekmede 0'a çekmelidir!
      rawSnowLineM: 950, // isBoneDry kapısı showSnowLine=false yapmalı ve "950 m" hiçbir sekmede görünmemelidir!
      freezingLevelM: 1890,
      wetBulbZeroM: 1890,
      temp850hPa: -12.4,
      capeJkg: 0,
      weatherCode: 0,
      conditionTr: "Açık",
      snowQualityTr: "Yok",
      waterBodyLabelTr: null,
      seaOrLakeTempC: null,
      station: {
        icaoId: "LTCE",
        stationName: "Erzurum Havalimanı",
        distanceKm: 11.2,
        elevationM: 1757,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "LTCE 290850Z 06005KT CAVOK M15/M19 Q1031",
        tempC: -14.8,
        dewPointC: -18.5,
        windSpeedKmh: 9,
        windGustKmh: 15,
        windDirectionDeg: 60,
        qnhHpa: 1031,
        visibilityKm: 10.0,
        wxString: null
      },
      subLocations: [
        {
          id: "tr-25-aziziye",
          name: "Aziziye",
          role: "plain",
          lat: 39.9462,
          lon: 41.1061,
          elevationM: 1765
        },
        {
          id: "tr-25-palandoken-zirve",
          name: "Palandöken Kayak Merkezi",
          role: "summit",
          lat: 39.8394,
          lon: 41.2856,
          elevationM: 2450
        }
      ],
      elevationSnowBands: [
        {
          id: "tr-25_band_low",
          labelTr: "Oltu Vadisi",
          elevationM: 1280,
          tempMeanC: -9.8,
          wetBulbMeanC: -10.8,
          precipPhase: "none",
          snowProbPct: 0,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 14,
          snowQualityTr: "Yok"
        },
        {
          id: "tr-25_band_center",
          labelTr: "Erzurum Merkez",
          elevationM: 1890,
          tempMeanC: -14.6,
          wetBulbMeanC: -15.4,
          precipPhase: "none",
          snowProbPct: 0,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 16,
          snowQualityTr: "Yok",
          isReferenceBand: true
        },
        {
          id: "tr-25_band_foothill",
          labelTr: "Abdurrahman Gazi",
          elevationM: 2150,
          tempMeanC: -16.1,
          wetBulbMeanC: -16.9,
          precipPhase: "none",
          snowProbPct: 0,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 16,
          snowQualityTr: "Yok"
        },
        {
          id: "tr-25_band_summit",
          labelTr: "Palandöken Zirve",
          elevationM: 2850,
          tempMeanC: -20.4,
          wetBulbMeanC: -21.2,
          precipPhase: "none",
          snowProbPct: 0,
          airSnowCm: 0,
          groundSnowCm: 0,
          roadSnowCm: 0,
          maxSnowpackCm: 0,
          slr: 18,
          snowQualityTr: "Yok"
        }
      ],
      expected: {
        isWetActive: false,
        liquidRainMm: 0,
        snowSweMm: 0,
        airSnowProbPct: 0,
        showSnowLine: false,
        effectiveSnowLineM: null,
        freezingLevelM: 1890
      }
    },

    // (D) Tokyo (GLOBAL, JP, 44 m, +16.8°C)
    {
      key: "tokyo",
      label: "Tokyo (GLOBAL · JP · 44 m)",
      location: {
        id: "tokyo-jp",
        name: "Tokyo",
        district: "Chiyoda",
        admin1: "Tokyo",
        provinceCode: "GLOBAL",
        country: "Japonya",
        countryCode: "JP",
        lat: 35.6762,
        lon: 139.6503,
        elevation: 44,
        timezone: "Asia/Tokyo"
      },
      utcOffsetSeconds: 32400,
      expectedHudStageName: "Subtropikal Siklon",
      calibrationTier: "GLOBAL",
      temperatureC: 16.8,
      apparentTemperatureC: 16.1,
      wetBulbC: 12.6,
      dewPointC: 9.2,
      humidityPct: 61,
      pressureHpa: 1020.5,
      windSpeedKmh: 15,
      windGustsKmh: 24,
      windDirectionDeg: 140,
      cloudCoverPct: 28,
      precipMmHr: 0.0,
      popPct: 8,
      precipType: "none",
      precipPhase: "none",
      snowSlr: 10,
      airSnowCmHr: 0,
      groundSnowCmHr: 0,
      roadSnowCmHr: 0,
      snowpackDepthCm: 0,
      rawAirSnowProbPct: 0,
      rawSnowLineM: null,
      freezingLevelM: 3120,
      wetBulbZeroM: 2790,
      temp850hPa: 7.4,
      capeJkg: 95,
      weatherCode: 1,
      conditionTr: "Az Bulutlu",
      snowQualityTr: "Yok",
      waterBodyLabelTr: null,
      seaOrLakeTempC: null,
      station: {
        icaoId: "RJTT",
        stationName: "Tokyo Haneda Intl",
        distanceKm: 14.6,
        elevationM: 11,
        obsTimeIso: "2026-11-29T08:50:00Z",
        ageMinutes: 10,
        rawOb: "RJTT 290850Z 14008KT 9999 FEW040 17/09 Q1021",
        tempC: 16.9,
        dewPointC: 9.1,
        windSpeedKmh: 15,
        windGustKmh: 24,
        windDirectionDeg: 140,
        qnhHpa: 1021,
        visibilityKm: 10.0,
        wxString: null
      },
      elevationSnowBands: [],
      expected: {
        isWetActive: false,
        liquidRainMm: 0,
        snowSweMm: 0,
        airSnowProbPct: 0,
        showSnowLine: false,
        effectiveSnowLineM: null,
        freezingLevelM: 3120
      }
    }
  ];
}

function renderInsideShellAndProvider(
  pathname: string,
  initialBundle: WeatherBundle,
  initialLocation: GeoLocation,
  tabElement: React.ReactNode
): string {
  mockedPathname = pathname;
  return renderToStaticMarkup(
    React.createElement(WeatherProvider, { 
      initialBundle,
      initialLocation }, React.createElement(AppShell, null, tabElement))
  );
}

function renderInsideProviderOnly(
  pathname: string,
  initialBundle: WeatherBundle,
  initialLocation: GeoLocation,
  element: React.ReactNode
): string {
  mockedPathname = pathname;
  return renderToStaticMarkup(
    React.createElement(WeatherProvider, { 
      initialBundle,
      initialLocation }, element)
  );
}

function stripCumulusStageSelectorCatalog(html: string): string {
  return html.replace(
    /<section data-testid="cumulus-stage-selector"[\s\S]*?<\/section>/g,
    ""
  );
}

// ============================================================================
// TEST PAKETİ: RED-04 & RED-05 (DALGA 6A — 5 SEKME SSOT & SUNUCU SAFLIĞI)
// ============================================================================

describe("ATMOS v5.0 Red-Team RED-04-05 — 5 Sekme 1-e-1 Sayısal SSOT Paritesi & %100 Sunucu İzolasyonu", () => {
  it("RED-05: app/**, components/** ve context/** altındaki TÜM 'use client' bileşenleri doğrudan veya dolaylı olarak sunucu modüllerini %0.00 import eder", () => {
    const candidateFiles = [
      ...walkDirectoryRecursive("app"),
      ...walkDirectoryRecursive("components"),
      ...walkDirectoryRecursive("context")
    ];

    const useClientFiles = candidateFiles.filter((absFile) =>
      hasUseClientDirective(fs.readFileSync(absFile, "utf8"), absFile)
    );

    expect(useClientFiles.length).toBeGreaterThanOrEqual(28);

    const relUseClientSet = new Set(
      useClientFiles.map((f) => path.relative(REPO_ROOT, f).replace(/\\/g, "/"))
    );

    // Denetlenen 5 sekme çekirdek istemci bileşenlerinin tamamı tarama kümesinde yer almalıdır
    for (const mandatoryClientFile of [
      "components/AppShell.tsx",
      "components/HeroSceneView.tsx",
      "components/TimeScrubber.tsx",
      "components/RadarNowcastRibbon.tsx",
      "components/HourlyForecastStrip.tsx",
      "components/ExtendedDailyForecastPanel.tsx",
      "components/SnowAndLightningObservatory.tsx",
      "components/WorldView.tsx",
      "components/DashboardView.tsx",
      "components/CapeLabView.tsx",
      "components/ModelComparisonChart.tsx",
      "components/CumulusGameView.tsx",
      "context/WeatherContext.tsx"
    ]) {
      expect(
        relUseClientSet.has(mandatoryClientFile),
        `${mandatoryClientFile} 'use client' taramasında bulunmalıydı`
      ).toBe(true);
    }

    const parsedEdgesCache = new Map<
      string,
      Array<
        ExtractedImportEdge & {
          resolved: string | null;
          resolvedExistsFile: boolean;
          forbiddenKind: string | null;
        }
      >
    >();

    function getCachedEdgesForFile(absFile: string) {
      const cached = parsedEdgesCache.get(absFile);
      if (cached) return cached;
      const code = fs.readFileSync(absFile, "utf8");
      const computed = extractModuleImportsFromCode(code, absFile).map((edge) => {
        const resolved = resolveLocalModulePath(absFile, edge.specifier);
        const resolvedExistsFile = Boolean(
          resolved && fs.existsSync(resolved) && fs.statSync(resolved).isFile()
        );
        const forbiddenKind = classifyForbiddenServerTarget(edge.specifier, resolved);
        return {
          ...edge,
          resolved,
          resolvedExistsFile,
          forbiddenKind
        };
      });
      parsedEdgesCache.set(absFile, computed);
      return computed;
    }

    const directViolations: string[] = [];
    const transitiveViolations: string[] = [];
    const allReachableClientModules = new Set<string>();

    for (const rootFile of useClientFiles) {
      const rootRel = path.relative(REPO_ROOT, rootFile).replace(/\\/g, "/");

      // 1) Doğrudan kontrol: 'use client' dosyalarında import type dahil hiçbir yasaklı modül referansı olamaz
      for (const edge of getCachedEdgesForFile(rootFile)) {
        if (edge.forbiddenKind) {
          directViolations.push(
            `[DOĞRUDAN:${edge.forbiddenKind}] ${rootRel} -> "${edge.specifier}" (${edge.kind})`
          );
        }
      }

      // 2) Özyinelemeli (recursive BFS) çalışma zamanı bağımlılık grafiği kontrolü
      const visited = new Set<string>([rootFile]);
      const queue: Array<{ absFile: string; chain: string[] }> = [
        { absFile: rootFile, chain: [rootRel] }
      ];

      while (queue.length > 0) {
        const current = queue.shift()!;
        const currentRel = path
          .relative(REPO_ROOT, current.absFile)
          .replace(/\\/g, "/");
        allReachableClientModules.add(currentRel);

        const runtimeEdges = getCachedEdgesForFile(current.absFile).filter(
          (e) => !e.isTypeOnly
        );

        for (const edge of runtimeEdges) {
          if (edge.forbiddenKind) {
            transitiveViolations.push(
              `[DOLAYLI:${edge.forbiddenKind}] ${[...current.chain, edge.specifier].join(" -> ")}`
            );
            continue;
          }

          if (edge.resolved && edge.resolvedExistsFile && !visited.has(edge.resolved)) {
            visited.add(edge.resolved);
            const nextRel = path
              .relative(REPO_ROOT, edge.resolved)
              .replace(/\\/g, "/");
            queue.push({
              absFile: edge.resolved,
              chain: [...current.chain, nextRel]
            });
          }
        }
      }
    }

    expect(allReachableClientModules.size).toBeGreaterThanOrEqual(45);
    expect(directViolations).toEqual([]);
    expect(transitiveViolations).toEqual([]);

    // Negatif kontrol: Sentetik zehirli kod parçalarının tarayıcı tarafından %100 yakalandığını kanıtla
    const poisonedSnippet = `
      "use client";
      import fs from "node:fs";
      import { getWeather } from "@/lib/weather";
      import spec38 from "@/lib/provinces/specs/tr-38-kayseri";
      import emos61 from "@/lib/provinces/emos-weights/tr-61";
      import { TR_NATIONAL_CATALOG } from "@/lib/provinces/catalog-1102";
      import { fetchMgm } from "@/lib/provinces/mgm-national-live";
      import { loadProvinceSpec } from "@/lib/provinces/registry";
      const geo = require("@/lib/geocode-server");
    `;
    expect(hasUseClientDirective(poisonedSnippet)).toBe(true);
    const detectedPoisonTargets = extractModuleImportsFromCode(poisonedSnippet)
      .map((e) =>
        classifyForbiddenServerTarget(
          e.specifier,
          resolveLocalModulePath(
            path.join(REPO_ROOT, "components/AppShell.tsx"),
            e.specifier
          )
        )
      )
      .filter((x): x is string => x !== null);

    expect(detectedPoisonTargets).toEqual([
      "node:fs",
      "lib/weather",
      "lib/provinces/specs/*",
      "lib/provinces/emos-weights/*",
      "lib/provinces/catalog-1102",
      "lib/provinces/mgm-national-live",
      "lib/provinces/registry",
      "lib/geocode-server"
    ]);
  });

  it("RED-04A: 4 arketip konumda (Erciyes 2215 m, Trabzon 39 m, Erzurum 1890 m, Tokyo 44 m) 5 sekmenin tamamı 1-e-1 sayısal SSOT paritesi ve %0.00 Bursa/Uludağ/17116/LTBR sızıntısı üretir", () => {
    const scenarios = buildFourArchetypeScenarios();

    for (const sc of scenarios) {
      const { bundle, modelsBundle } = buildArchetypeWeatherBundle(sc);
      const tv0 = resolveActiveTemporalView(bundle, 0);
      const tel = tv0.telemetry;

      // 0) Çekirdek SSOT telemetri doğrulaması (resolveActiveTemporalView(bundle, 0))
      expect(tv0.mode).toBe("LIVE_NOW");
      expect(tv0.frameIndex).toBe(0);
      expect(tel.temperature).toBe(sc.temperatureC);
      expect(tel.precipitation).toBe(sc.precipMmHr);
      expect(tel.isWetActive).toBe(sc.expected.isWetActive);
      expect(tel.liquidRainMm).toBe(sc.expected.liquidRainMm);
      expect(tel.snowSweMm).toBe(sc.expected.snowSweMm);
      expect(tel.precipProbability).toBe(sc.popPct);
      expect(tel.airSnowProbPct).toBe(sc.expected.airSnowProbPct);
      expect(tel.showSnowLine).toBe(sc.expected.showSnowLine);
      expect(tel.freezingLevelM).toBe(sc.expected.freezingLevelM);

      const canonicalSplit = computeCanonicalPrecipSplit({
        precipitationMm: sc.precipMmHr,
        precipProbabilityPct: sc.popPct,
        airSnowCm: sc.airSnowCmHr,
        groundSnowCm: sc.groundSnowCmHr,
        roadSnowCm: sc.roadSnowCmHr,
        snowSlr: sc.snowSlr,
        precipPhase: tel.precipPhase
      });
      expect(canonicalSplit.liquidRainMm).toBe(tel.liquidRainMm);
      expect(canonicalSplit.snowSweMm).toBe(tel.snowSweMm);
      expect(canonicalSplit.isWetActive).toBe(tel.isWetActive);

      // Ortak biçimlendirilmiş referans dizgeler
      const roundedTempStr = formatTemperature(tel.temperature, "metric");
      const decimalTempStr = formatTemperature(tel.temperature, "metric", {
        decimals: 1,
        showUnit: true
      });
      const activePrecipMm = tel.isWetActive ? tel.precipitation : 0;
      const precipStr = formatPrecip(activePrecipMm, "metric");
      const freezingStr = formatElevation(tel.freezingLevelM, "metric");
      const effectiveSnowLineM =
        tel.showSnowLine && tel.snowLineM !== null ? tel.snowLineM : null;
      const snowLineStr =
        effectiveSnowLineM !== null
          ? formatElevation(effectiveSnowLineM, "metric")
          : null;

      // ======================================================================
      // SEKME 1: HAVA ("/") — AppShell + HeroSceneView + Alt Gözlemevi Bileşenleri
      // ======================================================================
      const shellProvince = resolveShellProvinceCode(
        sc.location,
        bundle.provinceSummary?.provinceCode
      );
      expect(shellProvince).toBe(sc.location.provinceCode);
      expect(resolveShellVerifiedElevation(sc.location, bundle)).toBe(
        sc.location.elevation
      );
      const shellQuickChips = buildProvinceQuickChips(sc.location, bundle);
      expect(shellQuickChips.headerBadge).not.toBe("TR-16");
      expect(shellQuickChips.headerTitle).not.toBe("Bursa");

      const heroIdentity = resolveHeroProvinceIdentity(bundle, sc.location);
      expect(heroIdentity.isBursaProvince).toBe(false);
      const heroWaterBadge = resolveWaterBodyBadge(bundle, heroIdentity, "metric");

      const tab1HeroFullHtml = renderInsideShellAndProvider(
        "/",
        bundle,
        sc.location,
        React.createElement(HeroSceneView)
      );

      const scrubberSem0 = resolveScrubberPointSemantics(
        bundle.hourly[0],
        sc.location.elevation
      );
      expect(scrubberSem0.temperature).toBe(tel.temperature);
      expect(scrubberSem0.precipitation).toBe(tel.precipitation);
      expect(scrubberSem0.liquidRainMm).toBe(tel.liquidRainMm);
      expect(scrubberSem0.snowSweMm).toBe(tel.snowSweMm);
      expect(scrubberSem0.precipProbability).toBe(tel.precipProbability);
      expect(scrubberSem0.airSnowProbPct).toBe(tel.airSnowProbPct);
      expect(scrubberSem0.showSnowLine).toBe(tel.showSnowLine);

      const timeScrubberHtml = renderInsideProviderOnly(
        "/",
        bundle,
        sc.location,
        React.createElement(TimeScrubber, {
          hourly: bundle.hourly,
          frameIndex: 0,
          onChange: () => {},
          unit: "metric",
          horizonHours: 48,
          canonicalNow: bundle.current,
          bundle,
          temporalView: tv0,
          baseElevationM: sc.location.elevation
        })
      );

      const radarModel = resolveRadarNowcastModel({
        minutely15: bundle.minutely15,
        hourly: bundle.hourly,
        engineMeta: bundle.hybrid.engineMeta
      });
      expect(radarModel.hasPrecipInSlots).toBe(tel.isWetActive);
      expect(radarModel.firstHourTotalMm).toBe(activePrecipMm);

      const radarRibbonHtml = renderInsideProviderOnly(
        "/",
        bundle,
        sc.location,
        React.createElement(RadarNowcastRibbon, {
          minutely15: bundle.minutely15,
          hourly: bundle.hourly,
          engineMeta: bundle.hybrid.engineMeta,
          frameIndex: 0,
          unit: "metric"
        })
      );

      const stripSplit0 = computeHourlyStripPrecipSplit(bundle.hourly[0]);
      expect(stripSplit0.isWetActive).toBe(tel.isWetActive);
      expect(stripSplit0.liquidRainMm).toBe(tel.liquidRainMm);
      expect(stripSplit0.snowSweMm).toBe(tel.snowSweMm);
      expect(
        resolveHourlyEffectiveSnowProbPct(bundle.hourly[0], stripSplit0.isWetActive)
      ).toBe(tel.airSnowProbPct);
      expect(
        isHourlySnowLineRelevantConsistent(
          bundle.hourly[0],
          stripSplit0,
          sc.location.elevation
        )
      ).toBe(tel.showSnowLine);

      const hourlyStripSynopticHtml = renderInsideProviderOnly(
        "/",
        bundle,
        sc.location,
        React.createElement(HourlyForecastStrip, {
          hourly: bundle.hourly,
          daily: bundle.daily,
          minutely15: bundle.minutely15,
          unit: "metric",
          selectedIndex: 0,
          baseElevationM: sc.location.elevation,
          location: sc.location,
          provinceCode: sc.location.provinceCode,
          defaultLens: "synoptic"
        })
      );

      const hourlyStripSnowHtml = renderInsideProviderOnly(
        "/",
        bundle,
        sc.location,
        React.createElement(HourlyForecastStrip, {
          hourly: bundle.hourly,
          daily: bundle.daily,
          minutely15: bundle.minutely15,
          unit: "metric",
          selectedIndex: 0,
          baseElevationM: sc.location.elevation,
          location: sc.location,
          provinceCode: sc.location.provinceCode,
          defaultLens: "snow"
        })
      );

      const dailyDiag0 = resolveDailySnowParityDiagnostics({
        day: bundle.daily[0],
        dayMinTemp850: sc.temp850hPa,
        baseElevationM: sc.location.elevation
      });
      expect(dailyDiag0.isDryDay).toBe(!tel.isWetActive);
      expect(dailyDiag0.snowProbMaxPct).toBe(tel.airSnowProbPct);
      expect(dailyDiag0.showSnowLine).toBe(tel.showSnowLine);

      const extendedDailyHtml = renderInsideProviderOnly(
        "/",
        bundle,
        sc.location,
        React.createElement(ExtendedDailyForecastPanel, {
          daily: bundle.daily,
          subseasonal: bundle.subseasonal,
          hourly: bundle.hourly,
          ensembleMembers: bundle.hybrid.ensembleMembers,
          unit: "metric",
          selectedHourIndex: 0,
          activeDateYmd: tv0.dayContext.date,
          baseElevationM: sc.location.elevation,
          location: sc.location,
          provinceCode: sc.location.provinceCode,
          defaultTab: "7d",
          defaultExpandedDate: bundle.daily[0].date
        })
      );

      const obsSanitizedHour0 = sanitizeHourSnowTelemetry(bundle.hourly[0], tel);
      expect(obsSanitizedHour0.isWet).toBe(tel.isWetActive);
      expect(obsSanitizedHour0.airSnowProbPct).toBe(tel.airSnowProbPct);
      expect(obsSanitizedHour0.freezingLevelM).toBe(tel.freezingLevelM);

      const observatoryExpandedHtml = renderInsideProviderOnly(
        "/",
        bundle,
        sc.location,
        React.createElement(SnowAndLightningObservatory, {
          cityName: sc.location.name,
          daily: bundle.daily,
          hourly: bundle.hourly,
          subseasonal: bundle.subseasonal,
          summary: bundle.snowAndLightning,
          temporalLightningRadar: tv0.lightningRadar,
          bundle,
          location: sc.location,
          provinceSummary: bundle.provinceSummary ?? null,
          engineMeta: bundle.hybrid.engineMeta ?? null,
          selectedHourIndex: 0,
          unit: "metric",
          defaultExpanded: true
        })
      );

      // Sekme 1 HTML sayısal parite kontrolleri (Faz 3 birleşik saatlik + tekil kokpit sözleşmesi)
      expect(tab1HeroFullHtml).toContain(sc.location.name);
      expect(tab1HeroFullHtml).toContain(roundedTempStr);
      expect(tab1HeroFullHtml).toContain("Saatlik Hava Durumu");
      expect(tab1HeroFullHtml).toContain("Yağış Durumu");
      if (tel.isWetActive) {
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.fullLabelTr);
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.shortBadgeTr);
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.rateLabelTr);
        expect(tab1HeroFullHtml).toContain(`Olasılık %${tel.precipProbability}`);
      } else {
        expect(tab1HeroFullHtml).toContain("Yağış Yok");
      }
      expect(timeScrubberHtml).toContain(roundedTempStr);
      expect(timeScrubberHtml).toContain(`PoP %${tel.precipProbability}`);
      expect(hourlyStripSynopticHtml).toContain(roundedTempStr);
      expect(extendedDailyHtml).toContain(`%${bundle.daily[0].precipProbabilityMax}`);
      expect(observatoryExpandedHtml).toContain(freezingStr);

      if (tel.isWetActive) {
        expect(radarRibbonHtml).toContain("15 Dakikalık Yağış Takibi");
        expect(radarRibbonHtml).toContain(formatPrecip(radarModel.firstHourTotalMm, "metric"));
      } else {
        expect(radarRibbonHtml).toBe("");
      }

      // ======================================================================
      // SEKME 2: RADAR / DÜNYA ("/world") — AppShell + WorldView
      // ======================================================================
      const worldPointSummary = resolveWorldPointTelemetrySummary(bundle, "metric");
      expect(worldPointSummary.temperatureC).toBe(tel.temperature);
      expect(worldPointSummary.temperatureLabel).toBe(roundedTempStr);
      expect(worldPointSummary.precipitationMm).toBe(activePrecipMm);
      expect(worldPointSummary.precipitationLabel).toBe(precipStr);
      expect(worldPointSummary.precipProbabilityPct).toBe(tel.precipProbability);
      expect(worldPointSummary.airSnowProbPct).toBe(tel.airSnowProbPct);
      expect(worldPointSummary.showSnowLine).toBe(tel.showSnowLine);
      expect(worldPointSummary.snowLineM).toBe(effectiveSnowLineM);
      expect(worldPointSummary.freezingLevelM).toBe(tel.freezingLevelM);
      expect(worldPointSummary.freezingLevelLabel).toBe(freezingStr);

      const tab2WorldFullHtml = renderInsideShellAndProvider(
        "/world",
        bundle,
        sc.location,
        React.createElement(WorldView)
      );
      expect(tab2WorldFullHtml).toContain(sc.location.name);
      expect(tab2WorldFullHtml).toContain(roundedTempStr);
      expect(tab2WorldFullHtml).toContain(precipStr);
      expect(tab2WorldFullHtml).toContain(`PoP %${tel.precipProbability}`);
      expect(tab2WorldFullHtml).toContain(`0°C Sınırı: ${freezingStr}`);

      // ======================================================================
      // SEKME 3: İSTASYONLAR ("/dashboard") — AppShell + DashboardView
      // ======================================================================
      const stationTemporal = resolveStationTemporalTelemetry(bundle, 0);
      expect(stationTemporal.temporalView.telemetry.temperature).toBe(tel.temperature);
      expect(stationTemporal.precipitationMm).toBe(tel.precipitation);
      expect(stationTemporal.precipProbabilityPct).toBe(tel.precipProbability);
      expect(stationTemporal.showSnowLine).toBe(tel.showSnowLine);
      expect(stationTemporal.effectiveSnowLineM).toBe(effectiveSnowLineM);
      expect(stationTemporal.freezingLevelM).toBe(tel.freezingLevelM);

      const tab3DashboardFullHtml = renderInsideShellAndProvider(
        "/dashboard",
        bundle,
        sc.location,
        React.createElement(DashboardView)
      );
      expect(tab3DashboardFullHtml).toContain(sc.location.name);
      expect(tab3DashboardFullHtml).toContain(decimalTempStr);
      expect(tab3DashboardFullHtml).toContain(roundedTempStr);
      expect(tab3DashboardFullHtml).toContain(precipStr);
      expect(tab3DashboardFullHtml).toContain(`%${tel.precipProbability}`);
      expect(tab3DashboardFullHtml).toContain(freezingStr);

      // ======================================================================
      // SEKME 4: MODELLER / LAB ("/lab") — AppShell + CapeLabView + ModelComparisonChart
      // ======================================================================
      const labConvective = analyzeConvectiveProfile({
        surfaceTempC: tel.temperature,
        surfaceHumidity: tel.humidity,
        surfacePressureHpa: tel.pressure,
        elevationM: sc.location.elevation ?? 0,
        surfaceWindSpeedKmh: tel.windSpeed,
        surfaceWindDirection: tel.windDirection,
        levels: bundle.hourlySoundings[0]
      });
      const reconciledLabFreezingM = Math.max(
        labConvective.stationElevationM,
        tel.freezingLevelM ?? labConvective.freezingLevelM ?? 0
      );
      expect(reconciledLabFreezingM).toBe(tel.freezingLevelM);

      const horizonSummary = computeHorizonModelSummary({
        temp2m: modelsBundle.temp2m,
        temp850: modelsBundle.temp850,
        precip: modelsBundle.precip,
        horizonHours: 72,
        unit: "metric"
      });
      expect(horizonSummary.precipByModel.ecmwfIfs.rawValue).toBe(
        modelsBundle.summary.precip72h.ecmwfIfs
      );
      expect(horizonSummary.min850ByModel.ecmwfIfs.rawValue).toBe(sc.temp850hPa);

      const modelApiUrl = buildCanonicalModelChartUrl(sc.location);
      expect(modelApiUrl).toContain(`pc=${encodeURIComponent(sc.location.provinceCode!)}`);
      expect(modelApiUrl).toContain(`elev=${sc.location.elevation}`);

      const tab4LabFullHtml = renderInsideShellAndProvider(
        "/lab",
        bundle,
        sc.location,
        React.createElement(CapeLabView)
      );
      const modelChartHtml = renderInsideProviderOnly(
        "/lab",
        bundle,
        sc.location,
        React.createElement(ModelComparisonChart, {
          location: sc.location,
          unit: "metric",
          syncedTimeIso: tv0.referenceIso,
          provinceSummary: bundle.provinceSummary ?? null,
          engineMeta: bundle.hybrid.engineMeta ?? null,
          requestEpochId: 1
        })
      );

      expect(tab4LabFullHtml).toContain(sc.location.name);
      expect(tab4LabFullHtml).toContain(`Yüzey ${decimalTempStr}`);
      expect(tab4LabFullHtml).toContain(freezingStr);
      if (tel.isWetActive) {
        expect(tab4LabFullHtml).toContain(`Yağış ${precipStr}`);
      }

      // ======================================================================
      // SEKME 5: OYUN ("/play") — AppShell + CumulusGameView (Intro & Arena HUD)
      // ======================================================================
      const liveBriefing = buildLiveThermodynamicBriefing({
        activeLocation: sc.location,
        matchedBundle: bundle,
        unit: "metric",
        provinceCode: sc.location.provinceCode ?? "GLOBAL",
        provinceName: bundle.provinceSummary?.provinceName,
        frameIndex: 0
      });
      expect(liveBriefing.hasLiveTelemetry).toBe(true);
      expect(liveBriefing.temperatureC).toBe(tel.temperature);
      expect(liveBriefing.tempText).toBe(decimalTempStr);
      expect(liveBriefing.freezingLevelM).toBe(tel.freezingLevelM);
      expect(liveBriefing.freezingLevelText).toBe(freezingStr);
      expect(liveBriefing.showSnowLine).toBe(tel.showSnowLine);
      expect(liveBriefing.snowLineText).toBe(snowLineStr);

      const resolvedHudStage = resolveHudStageDisplayName({
        stageId: sc.cumulusStageId ?? "akdeniz",
        isStageManuallyLocked: false,
        provinceCode: sc.location.provinceCode ?? "GLOBAL",
        climateRegion: sc.climateRegion ?? null
      });
      expect(resolvedHudStage).toBe(sc.expectedHudStageName);

      const tab5PlayIntroHtml = renderInsideShellAndProvider(
        "/play",
        bundle,
        sc.location,
        React.createElement(CumulusGameView, { initialShowIntro: true })
      );
      const tab5PlayArenaRawHtml = renderInsideShellAndProvider(
        "/play",
        bundle,
        sc.location,
        React.createElement(CumulusGameView, { initialShowIntro: false })
      );
      const tab5PlayArenaHudHtml = stripCumulusStageSelectorCatalog(
        tab5PlayArenaRawHtml
      );

      expect(tab5PlayIntroHtml).toContain(sc.location.name);
      expect(tab5PlayIntroHtml).toContain(`Sıcaklık ${decimalTempStr}`);
      expect(tab5PlayIntroHtml).toContain(`Donma (0°C) ${freezingStr}`);
      expect(tab5PlayArenaHudHtml).toContain(sc.location.name);
      expect(tab5PlayArenaHudHtml).toContain(decimalTempStr);
      expect(tab5PlayArenaHudHtml).toContain(freezingStr);
      expect(tab5PlayArenaHudHtml).toContain(sc.expectedHudStageName);

      // ======================================================================
      // ARKETİPE ÖZEL KESKİN KAR SINIRI, SU KÜTLESİ VE KURU AYAZ KONTROLLERİ
      // ======================================================================
      if (sc.key === "erciyes") {
        // Karlı Erciyes'te (2215 m, -5.2°C, 4.4 mm/sa, SLR 14:1) Faz 3 jargonsuz `/` + ilgili sekmelerde 1380 m / 1.380 m paritesi!
        const erciyesSnowLineRe = /1\.?380\s*m/;
        expect(tab1HeroFullHtml).toMatch(erciyesSnowLineRe);
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.fullLabelTr);
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.rateLabelTr);
        expect(tab1HeroFullHtml).toContain("Kar Tutma");
        expect(tab1HeroFullHtml).not.toContain("SWE 4.4 mm");
        expect(hourlyStripSynopticHtml).not.toContain("SWE");
        expect(timeScrubberHtml).toMatch(erciyesSnowLineRe);
        expect(timeScrubberHtml).toContain("SWE 4.4 mm");
        expect(timeScrubberHtml).toContain("Kar İhtimali %96");
        expect(radarRibbonHtml).toContain("Aşırı Yoğun Kar");
        expect(extendedDailyHtml).toMatch(erciyesSnowLineRe);
        expect(observatoryExpandedHtml).toMatch(erciyesSnowLineRe);
        expect(observatoryExpandedHtml).toContain("SLR 14:1");
        expect(tab2WorldFullHtml).toMatch(erciyesSnowLineRe);
        expect(tab2WorldFullHtml).toContain("Kar İhtimali %96");
        expect(tab2WorldFullHtml).toContain("Faz: Kar");
        expect(tab3DashboardFullHtml).toMatch(erciyesSnowLineRe);
        expect(tab5PlayIntroHtml).toMatch(erciyesSnowLineRe);
        expect(tab5PlayArenaHudHtml).toMatch(erciyesSnowLineRe);
      }

      if (sc.key === "trabzon") {
        // Kıyı yağmurlu Trabzon'da (+11.4°C, 39 m) `/` tek-konum kıyı netliği + diğer sekmelerde 1850 m kar sınırı paritesi!
        const trabzonSnowLineRe = /1\.?850\s*m/;
        expect(heroWaterBadge).not.toBeNull();
        expect(heroWaterBadge!.shortLabelTr).toBe("Doğu Karadeniz");
        expect(heroWaterBadge!.tempC).toBe(15.2);
        expect(tab1HeroFullHtml).toContain("Doğu Karadeniz");
        expect(tab1HeroFullHtml).toContain("15.2°C");
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.fullLabelTr);
        expect(tab1HeroFullHtml).toContain(tel.precipIntensity.rateLabelTr);
        expect(timeScrubberHtml).toMatch(trabzonSnowLineRe);
        expect(radarRibbonHtml).toContain("Orta Şiddette Yağmur");
        expect(hourlyStripSnowHtml).toContain(tel.precipIntensity.shortBadgeTr);
        expect(hourlyStripSnowHtml).toContain(tel.precipIntensity.fullLabelTr);
        expect(observatoryExpandedHtml).toMatch(trabzonSnowLineRe);
        expect(tab2WorldFullHtml).toContain("Doğu Karadeniz");
        expect(tab2WorldFullHtml).toMatch(trabzonSnowLineRe);
        expect(tab2WorldFullHtml).toContain("Faz: Yağmur");
        expect(tab3DashboardFullHtml).toContain("Doğu Karadeniz: 15.2°C");
        expect(tab3DashboardFullHtml).toMatch(trabzonSnowLineRe);
        expect(tab4LabFullHtml).toContain("Doğu Karadeniz: 15.2°C");
        expect(tab5PlayIntroHtml).toMatch(trabzonSnowLineRe);
        expect(tab5PlayArenaHudHtml).toMatch(trabzonSnowLineRe);
      }

      if (sc.key === "erzurum") {
        // Kuru Sibirya ayazı Erzurum'da (-14.6°C, 0.0 mm, PoP %4) kar sınırı (950 m) HİÇBİR sekmede görünmez!
        const phantomDrySnowLineRe = /\b950\s*m\b/;
        expect(tab1HeroFullHtml).not.toContain("Kar Sınırı:");
        expect(tab1HeroFullHtml).not.toContain("Kar İhtimali");
        expect(tab1HeroFullHtml).not.toMatch(phantomDrySnowLineRe);
        expect(timeScrubberHtml).not.toContain("Kar Sınırı:");
        expect(timeScrubberHtml).not.toMatch(phantomDrySnowLineRe);
        expect(hourlyStripSnowHtml).not.toMatch(phantomDrySnowLineRe);
        expect(extendedDailyHtml).not.toMatch(phantomDrySnowLineRe);
        expect(observatoryExpandedHtml).toContain("Yağış Yok (Kuru Soğuk)");
        expect(observatoryExpandedHtml).toContain("İhtimal <strong class=\"text-sky-300\">%0</strong>");
        expect(observatoryExpandedHtml).not.toMatch(phantomDrySnowLineRe);
        expect(tab2WorldFullHtml).not.toContain("Kar Sınırı:");
        expect(tab2WorldFullHtml).not.toContain("Kar İhtimali");
        expect(tab2WorldFullHtml).not.toMatch(phantomDrySnowLineRe);
        expect(tab3DashboardFullHtml).not.toMatch(phantomDrySnowLineRe);
        expect(tab5PlayIntroHtml).not.toContain("Kar Sınırı");
        expect(tab5PlayArenaHudHtml).not.toContain("Kar Sınırı");
      }

      if (sc.key === "tokyo") {
        // Küresel Tokyo'da (GLOBAL, JP, 44 m, +16.8°C) sıfır TR plakası ve sıfır kar sınırı!
        expect(tab1HeroFullHtml).toContain("JP");
        expect(tab1HeroFullHtml).not.toContain("Kar Sınırı:");
        expect(observatoryExpandedHtml).toContain("Kar Koşulu Yok (Sıcak Profil)");
        expect(tab2WorldFullHtml).toContain("KÜRESEL");
        expect(tab2WorldFullHtml).not.toContain("Kar Sınırı:");
        expect(tab5PlayArenaHudHtml).toContain("Subtropikal Siklon");
        expect(tab5PlayArenaHudHtml).not.toContain("Kar Sınırı");
      }

      // ======================================================================
      // SIFIR BURSA / ULUDAĞ / WMO 17116 / LTBR SIZINTISI (5 SEKMENİN TAMAMI!)
      // ======================================================================
      const renderedSurfaces: ReadonlyArray<{ name: string; html: string }> = [
        { name: `${sc.key}::Tab1_HeroAndAppShell`, html: tab1HeroFullHtml },
        { name: `${sc.key}::Tab1_TimeScrubber`, html: timeScrubberHtml },
        { name: `${sc.key}::Tab1_RadarNowcastRibbon`, html: radarRibbonHtml },
        { name: `${sc.key}::Tab1_HourlyStripSynoptic`, html: hourlyStripSynopticHtml },
        { name: `${sc.key}::Tab1_HourlyStripSnow`, html: hourlyStripSnowHtml },
        { name: `${sc.key}::Tab1_ExtendedDaily`, html: extendedDailyHtml },
        { name: `${sc.key}::Tab1_SnowObservatory`, html: observatoryExpandedHtml },
        { name: `${sc.key}::Tab2_WorldAndAppShell`, html: tab2WorldFullHtml },
        { name: `${sc.key}::Tab3_DashboardAndAppShell`, html: tab3DashboardFullHtml },
        { name: `${sc.key}::Tab4_CapeLabAndAppShell`, html: tab4LabFullHtml },
        { name: `${sc.key}::Tab4_ModelComparisonChart`, html: modelChartHtml },
        { name: `${sc.key}::Tab5_CumulusIntroAndAppShell`, html: tab5PlayIntroHtml },
        {
          name: `${sc.key}::Tab5_CumulusArenaHudWithoutCatalog`,
          html: tab5PlayArenaHudHtml
        }
      ];

      for (const surface of renderedSurfaces) {
        expect(
          BURSA_LEAK_RE.test(surface.html),
          `${surface.name} içinde yasaklı Bursa/Uludağ/WMO 17116/LTBR sızıntısı saptandı!`
        ).toBe(false);
      }
    }
  });

  it("RED-04B: Kilitli gelecek saatte (frameIndex = 3) ve kirli metin enjeksiyonu altında da sekmeler arası SSOT tutarlılığı ve sızıntı kalkanları korunur", () => {
    const [erciyesCfg, trabzonCfg] = buildFourArchetypeScenarios();
    const { bundle: erciyesBundle } = buildArchetypeWeatherBundle(erciyesCfg);

    // 1) frameIndex = 3 (+3s FORECAST_LOCKED) için tüm sekmelerin telemetri yardımcıları 1-e-1 aynı sayıyı üretir
    const tv3 = resolveActiveTemporalView(erciyesBundle, 3);
    expect(tv3.mode).toBe("FORECAST_LOCKED");
    expect(tv3.frameIndex).toBe(3);

    const scrub3 = resolveScrubberPointSemantics(
      erciyesBundle.hourly[3],
      erciyesCfg.location.elevation
    );
    const stripSplit3 = computeHourlyStripPrecipSplit(erciyesBundle.hourly[3]);
    const obsHour3 = sanitizeHourSnowTelemetry(erciyesBundle.hourly[3], tv3.telemetry);
    const dashTel3 = resolveStationTemporalTelemetry(erciyesBundle, 3);
    const playBrief3 = buildLiveThermodynamicBriefing({
      activeLocation: erciyesCfg.location,
      matchedBundle: erciyesBundle,
      unit: "metric",
      provinceCode: "TR-38",
      provinceName: "Kayseri",
      frameIndex: 3
    });

    expect(scrub3.temperature).toBe(tv3.telemetry.temperature);
    expect(dashTel3.temporalView.telemetry.temperature).toBe(tv3.telemetry.temperature);
    expect(playBrief3.temperatureC).toBe(tv3.telemetry.temperature);

    expect(scrub3.snowSweMm).toBe(tv3.telemetry.snowSweMm);
    expect(stripSplit3.snowSweMm).toBe(tv3.telemetry.snowSweMm);
    expect(scrub3.liquidRainMm).toBe(tv3.telemetry.liquidRainMm);
    expect(stripSplit3.liquidRainMm).toBe(tv3.telemetry.liquidRainMm);

    expect(scrub3.showSnowLine).toBe(tv3.telemetry.showSnowLine);
    expect(dashTel3.effectiveSnowLineM).toBe(tv3.telemetry.snowLineM);
    expect(playBrief3.snowLineM).toBe(tv3.telemetry.snowLineM);

    expect(obsHour3.freezingLevelM).toBe(tv3.telemetry.freezingLevelM);
    expect(dashTel3.freezingLevelM).toBe(tv3.telemetry.freezingLevelM);
    expect(playBrief3.freezingLevelM).toBe(tv3.telemetry.freezingLevelM);

    // 2) Kasıtlı kirli Bursa/Uludağ/17116/LTBR metinlerine karşı savunma sanitizasyonu
    const { bundle: poisonedTrabzon } = buildArchetypeWeatherBundle(trabzonCfg);
    poisonedTrabzon.hybrid.engineVersion = "ATMOS v5 (Bursa WMO 17116 / LTBR)";
    poisonedTrabzon.hybrid.engineMeta!.activeRegimeLabel = "Uludağ Lodos Föhnü · LTBR";
    poisonedTrabzon.hybrid.verification.stations = [
      trabzonCfg.station,
      {
        ...trabzonCfg.station,
        icaoId: "LTBR",
        stationName: "Bursa Yenişehir WMO 17116"
      }
    ];

    const trabzonIdentity = resolveHeroProvinceIdentity(
      poisonedTrabzon,
      trabzonCfg.location
    );
    expect(
      BURSA_LEAK_RE.test(
        resolveSafeRegimeLabel(poisonedTrabzon.hybrid.engineMeta, trabzonIdentity)
      )
    ).toBe(false);
    expect(
      sanitizeDashboardTextForProvince(
        "Bursa Merkez WMO 17116 · LTBR · Uludağ",
        "TR-61",
        "Trabzon Kalibrasyonu"
      )
    ).toBe("Trabzon Kalibrasyonu");

    const cleanedBands = sanitizeElevationBandsForProvince(
      [
        {
          ...trabzonCfg.elevationSnowBands[0],
          labelTr: "Mudanya / Bursa 17116"
        },
        {
          ...trabzonCfg.elevationSnowBands[3],
          labelTr: "Uludağ Oteller 17676"
        }
      ],
      "TR-61",
      "Trabzon"
    );
    expect(cleanedBands.some((b) => BURSA_LEAK_RE.test(b.labelTr))).toBe(false);

    const extMeta = resolveExtendedLocationMeta({
      location: trabzonCfg.location,
      provinceCode: "TR-61",
      baseElevationM: 39,
      unit: "metric"
    });
    expect(extMeta.isBursa).toBe(false);

    const poisonedHeroHtml = renderInsideShellAndProvider(
      "/",
      poisonedTrabzon,
      trabzonCfg.location,
      React.createElement(HeroSceneView)
    );
    const poisonedWorldHtml = renderInsideShellAndProvider(
      "/world",
      poisonedTrabzon,
      trabzonCfg.location,
      React.createElement(WorldView)
    );
    const poisonedDashboardHtml = renderInsideShellAndProvider(
      "/dashboard",
      poisonedTrabzon,
      trabzonCfg.location,
      React.createElement(DashboardView)
    );

    expect(BURSA_LEAK_RE.test(poisonedHeroHtml)).toBe(false);
    expect(BURSA_LEAK_RE.test(poisonedWorldHtml)).toBe(false);
    expect(BURSA_LEAK_RE.test(poisonedDashboardHtml)).toBe(false);
  });
});
