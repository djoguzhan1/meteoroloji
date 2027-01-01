import {
  computeCalibratedWeightedSpread,
  computeIntrinsicAccuracyIndex
} from "./accuracy-index";
import {
  ATMOS_HTTP_USER_AGENT,
  type BursaMeshSnapshot,
  fetchAviationMetarPerimeter,
  fetchBursaObservationMesh,
  fetchMgmBursaForecasts,
  fetchMgmBursaStations,
  fetchOpenSenseMapPws,
  haversineKm as bursaHaversineKm,
  isWithinBursaDomain,
  mapMeshToMetarObservations,
  type ObservationQcContext,
  type RawStationObservation,
  runBursaObservationQC
} from "./bursa-mesh";
import {
  type BimodalEnsembleClusterResult,
  type BursaPhysicalStepDrivers,
  predictBursaTrainedPrecip,
  predictBursaTrainedTempC,
  resolveBimodalEnsembleCluster
} from "./bursa-trained-emos";
import {
  buildCalibratedSubseasonalOutlook,
  calibrateExtendedSynopticHour,
  computeDailyClimatologyNormals,
  fetchRawSubseasonalEnsemble,
  resetSubseasonalCacheForTests,
  summarizeDailyBimodalSplits
} from "./extended-horizon";
import {
  cloudKvGetJson,
  cloudKvSetManyJson,
  isCloudKvEnabled
} from "./cloud-kv";
import {
  clearOpenMeteoHostCircuit,
  getOpenMeteoCircuitRemainingMs,
  isOpenMeteoUrl,
  logOpenMeteoUpstreamFailure,
  parseOpenMeteoRetryAfterMs,
  resetOpenMeteoClientForTests,
  rewriteOpenMeteoUrlForApiKey,
  tripOpenMeteoHostCircuit
} from "./open-meteo-client";
import {
  isSynopticCubeEnabled,
  isValidSynopticPayload,
  readSynopticCubeForLocation,
  resetSynopticCubeForTests,
  stageSynopticStreamWrite,
  type SynopticLocationIdentity,
  type SynopticStreamKind
} from "./synoptic-cube";
import {
  areLocationsEquivalent,
  buildFreshnessMeta,
  CLOUD_FRESH_SERVE_MAX_AGE_MS,
  reanchorMultiModelBundleToNow,
  reanchorWeatherBundleToNow
} from "./forecast-resilience";
import { resolveTrCatalogEntryById } from "./geocode-server";
import {
  blendKalmanCorrectedScalar,
  getLeadTimeWeights,
  type KalmanMetarNetworkStation,
  type ProvinceScopedLedgerStationPoint,
  type TargetSynopticContext,
  trainKalmanMos
} from "./kalman-mos";
import {
  fetchMetarNetworkHistory,
  haversineKm as metarHaversineKm,
  resetMetarCacheForTests
} from "./metar-verify";
import {
  CORE_MODEL_KEYS,
  CORE_MODEL_META,
  WMO_PRIOR_WEIGHTS
} from "./model-registry";
import {
  classifyPrecipPhase,
  computeEnsembleDistStats,
  fusePrecipitationHour,
  fusePrecipitationPmqm
} from "./precip-engine";
import {
  classifyDailyPrecipIntensity,
  classifyHourlyPrecipIntensity
} from "./precip-intensity";
import {
  type BursaDistrictMechanismTag,
  type BursaDistrictProfile,
  computeBursaDistrictDailyClimatology,
  computeBursaDistrictGaugeTodayMm,
  evaluateBursaInnerRingHourlyPrecip,
  evaluateBursaInnerRingHourlyTemp,
  evaluateBursaOuterRingHourly,
  fetchBursaDistrictHourlyMgm,
  formatBursaDistrictRegimeLabelTr,
  inferBursaStationSubBasin,
  isCanonicalBursaWmoOrigin,
  reconcileBursaDistrictMeshAndUludag,
  resetBursaDistrictEngineCachesForTests,
  resolveBursaDistrictHypsometricBands,
  resolveBursaDistrictProfile,
  resolveLocalMgmWetForHour,
  supplementUludag17676LiveAndForecast
} from "./provinces/bursa-district-engine";
import { getTrCatalogEntryById } from "./provinces/catalog-1102";
import { sanitizeBursaMeshToStrictTr16 } from "./provinces/bursa-vault-guard";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "./provinces/engine/province-cressman";
import { evaluateProvinceCalibratedHour } from "./provinces/engine/province-mos-engine";
import {
  adaptNationalQcObservationToLiveObs,
  computeProvinceLiveVerticalProfile,
  type ProvinceEngineSpec,
  type ProvinceLiveStationObs
} from "./provinces/engine/province-vertical-profile";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "./provinces/geo-adm1-resolver";
import {
  cloneIsolatedValue,
  makeStrictProvinceCacheKey
} from "./provinces/isolation/namespaced-cache";
import { resolveTwoTierStationElevationM } from "./provinces/mgm-dem-repair";
import {
  evaluateLocalNationalAlaroWetGate,
  reconcileNationalDay0PrecipAndHours,
  resolveNationalSynopticRegime,
  runProvinceCustomColumnPhysicsHook,
  transportNationalAlaroToTarget
} from "./provinces/national-synoptic-bridge";
import { resolveProvinceElevationBandSpecs } from "./provinces/hypsometric-bands-tr81";
import { reconcileMinutely15AndHourlyMass } from "./provinces/minutely15-mass-conservation";
import {
  appendHybridExtraUpperVars,
  buildElevationAwareSounding11p,
  enforceSnowAndFreezingOrder,
  HYBRID_EXTRA_UPPER_VARS,
  PRESSURE_LEVEL_META_11P,
  reconcileCanonicalFreezingLevelM,
  resolveEffectiveEnvGradientCPerM
} from "./provinces/upper-air-sounding-11p";
import {
  anchorMarmaraSstBundleWithLiveBuoy,
  computeDynamicHourlySoundingLapseCPerKm,
  mapMgmSnowRowsToBursaCandidates,
  resolveBursaLiveMarineSst,
  resolveBursaScopedSnowpackCm,
  type BursaSnowObservationCandidate
} from "./bursa-cryosphere-faz0";
import {
  applyKalmanSnowLineAssimilation,
  BURSA_CRYOSPHERE_22_POINTS,
  solveBursa3dSnowLineTomography
} from "./bursa-cryosphere-tomography";
import {
  blendBursaCryoRadarHourWithNwp,
  fetchBursa2dRadarNowcast,
  resetBursa2dRadarCacheForTests
} from "./bursa-radar-2d";
import {
  type Bursa22ThermoBaselineEntry,
  type BursaRadarWarningPayload,
  reconcileBursaWarningsWithLedger,
  updateBursa24hAdaptiveRadarState
} from "./bursa-radar-adaptive";
import {
  hydrateBursaRadarAdaptiveFromCloud,
  loadBursaRadarAdaptiveLedger,
  resetBursaRadarAdaptiveStoreForTests,
  saveBursaRadarAdaptiveLedger
} from "./bursa-radar-adaptive-store";
import {
  type BursaCryoLedgerScope,
  computeBursaCryoPrecipBias,
  computeBursaCryoSnowLineBias,
  hydrateBursaCryoLedgerFromCloud,
  recordBursaCryoPrecipSample,
  recordBursaCryoSnowLineSample,
  resetBursaCryoLedgersForTests
} from "./bursa-cryosphere-ledger";
import {
  fetchBursaMicrogrid2d,
  fuseMicrogridWithMgmDistrictConsensus,
  resetBursaMicrogrid2dCacheForTests,
  sampleBursaMicrogrid2dAtPoint
} from "./bursa-microgrid-2d";
import {
  computeBursaDualSeaFetchKm,
  evaluateBursaDualSeaDekAndSeederFeeder,
  solveUnifiedDiabaticCollapse
} from "./bursa-cryosphere-physics";
import { buildBursaCryosphere22Matrix } from "./bursa-cryosphere-matrix";
import {
  buildMemberKeyPairedEnsembleColumns,
  readPairedEnsembleRowAtHour,
  simulateJoint212MemberQuantumSnow,
  type PairedEnsembleColumnSeries
} from "./bursa-quantum-snow";
import {
  fetchNationalMgmMarineStations,
  fetchNationalMgmSnowStations,
  fetchProvinceMgmForecasts,
  fetchProvinceMgmMesh,
  type NationalProvinceMeshSnapshot,
  type NationalQcObservation,
  resetMgmNationalCachesForTests
} from "./provinces/mgm-national-live";
import {
  buildProvinceClientSummary,
  loadProvinceCalibration,
  loadProvinceSpec
} from "./provinces/registry";
import {
  isTrProvinceCode,
  type ProvinceClientSummary,
  type ProvinceCode,
  type TrProvinceCode
} from "./provinces/types";
import {
  blendNowcastWithHourlyNwp,
  latLonToSlippyTilePixel,
  type RadarMinuteStep,
  type RadarNowcastResult
} from "./radar-nowcast";
import { runPhysicalMultiScaleNowcast } from "./radar-physics-evolution";
import {
  analyzeRadarSystemIntelligence,
  fetchLocalRadarPatchForCoord,
  localRadarPatchFromBursaBundle,
  resetLocalRadarPatchCacheForTests,
  type LocalRadarPatchResult
} from "./radar-system-analyzer";
import {
  applyProvinceStencilPhysicsRefinement,
  fetchProvince9PointStencil,
  isProvinceStencilEnabledForCode,
  type ProvinceStencilHourSlice,
  resetProvinceStencilCacheForTests
} from "./provinces/province-stencil";
import {
  estimatePreBimodalDProgDtTrendC,
  evaluateHourlyRunConsistency,
  fetchOpenMeteoLaggedRuns,
  type HourlyConsistencyOutput,
  summarizeForecastStability
} from "./run-consistency";
import {
  canonicalizeProvinceCenterIdAlias,
  getModelsSnapshotFromDisk,
  getWeatherSnapshotFromDisk,
  hydrateSnapshotShardFromCloud,
  isCanonicalProvinceCenterId,
  saveModelsSnapshotToDisk,
  saveWeatherSnapshotToDisk
} from "./snapshot-store";
import {
  type AntecedentThermalHour,
  buildLightningProximityRadar,
  estimateShortwaveRadiationWm2,
  evaluateHourLightningPhysics,
  type LightningHourPhysicsResult,
  maxBlowingSnowRisk,
  maxDekStatus,
  maxIcingRisk,
  reconcileNowLightningWithRadar,
  type ReconcileNowLightningResult,
  type SimulatedSnowHourOutput,
  simulateCoupledSnowTimeline,
  type SnowSimulationHourInput
} from "./snow-and-lightning-engine";
import {
  type BursaDistrictLedgerStationInput,
  computeSynopticCycleId,
  getBursaDistrictStationHistoryFromLedger,
  getPriorCalibratedRunsFromLedger,
  getProvinceStationHistoryFromLedger,
  getSameHour24hResidualFromLedger,
  getStationHistoryFromLedger,
  getTodayObservedExtremesFromLedger,
  type LedgerForecastHourLock,
  type LedgerStationPoint,
  makeLedgerLocationKey,
  recordBursaDistrictStationObservationsToLedger,
  recordProvinceStationObservationsToLedger,
  hydrateLedgerShardFromCloud,
  recordTargetResidualToLedger,
  saveCalibratedRunToLedger
} from "./state-ledger";
import {
  buildStormAssessment,
  evaluateHourlyStormRisk,
  type HourlyStormEvalResult
} from "./storm-engine";
import {
  analyzeConvectiveProfile,
  type CapeAnalysisResult,
  computeEnvironmentalLapseRateCPerM,
  dewPointMagnus,
  relativeHumidityFromDewPoint,
  wetBulbStullC
} from "./thermo-cape";
import {
  classifyBursaSynopticRegime,
  computeBursaDistrictMicroclimateOffsetC,
  interpolateTopographicSurface
} from "./topographic-cressman";
import {
  fetchBursa9PointStencil,
  fetchMarmaraLiveSst,
  type PressureLevelSlice,
  solveVerticalColumnPhysics
} from "./vertical-physics";
import {
  blendHybridParameter,
  blendWindDirectionDeg,
  BURSA_CURATED_LOCATIONS,
  BURSA_WMO_17116_LAT,
  BURSA_WMO_17116_LON,
  classifyPressureTrend,
  classifyUvIndex,
  computePrecipConsensus,
  computeSolarElevationDeg,
  createFastZonedTimeResolver,
  DEFAULT_LOCATION,
  describePressureTrendDetail,
  detectDominantPollutant,
  formatRelativeDayLabelTr,
  isSnowLinePhysicallyRelevant,
  isWetActiveSample,
  mapEuropeanAqi,
  mapWmoCodeToLabel,
  normalizeCanonicalBursaLocation,
  solarElevationToDaylight,
  windDirectionToCompass,
  windKmhToBeaufort
} from "./weather-client";
import type {
  AirQualityDetail,
  AtmosCalibrationTierLabel,
  BlowingSnowRisk,
  CoreModelKey,
  CurrentWeather,
  DailyPoint,
  DekSnowStatus,
  ElevationSnowBand,
  EnsembleBand,
  GeoLocation,
  HourlyPoint,
  HybridMeta,
  HybridModelSnapshot,
  HybridSourceAttribution,
  LightningProximityRadar,
  MetarObservation,
  MetarWxFlags,
  Minutely15Point,
  ModelSeriesPoint,
  MultiModelBundle,
  PrecipitationConsensus,
  PrecipPhase,
  PrecipType,
  RadarFrame,
  RadarMetadata,
  RoadIcingRisk,
  SnowAndLightningObservatorySummary,
  SnowQualityLabelTr,
  SoundingLevel,
  WeatherBundle,
  WindGridBundle
} from "./weather-types";

type ExtendedHourlyPoint = HourlyPoint & {
  potentialPrecipPhase?: PrecipPhase;
  subHourOffsetFrac?: number;
};

interface RawHourStormContext {
  rawWmoCode: number;
  wmoStormAgreeCount: number;
  wmoTotalModels: number;
  capeFused: number;
  sounding: CapeAnalysisResult | null;
  ensCapeProb500: number;
  ensGustP50: number | null;
  ensGustP90: number | null;
  ensGustProb55: number;
  ensGustProb75: number;
  pressureDelta3h: number;
  pressureDelta6h: number;
  precip3hAccumMm: number;
  lightningPotential: number | null;
  liveMetarWx: MetarWxFlags | null;
}

export interface CanonicalNowPointInput {
  nominalHour0: HourlyPoint | undefined;
  sim0: SimulatedSnowHourOutput | undefined;
  curTimeIso: string;
  subHourFrac: number;
  temperature: number;
  apparentTemperature: number;
  dewPoint: number;
  humidity: number;
  tempBand?: EnsembleBand;
  pressure: number;
  pressureDelta3h: number;
  windSpeed: number;
  windGusts: number;
  windDirection: number;
  cloudCover: number;
  visibilityKm: number;
  uvIndex: number;
  precipitation: number;
  precipConsensus: PrecipitationConsensus;
  rawCurWeatherCode: number;
  rawCurIsDay?: number;
  curSolarElev: number;
  reconciledNowLt: ReconcileNowLightningResult;
  lightningRadar: LightningProximityRadar;
  hour0StormCtx: RawHourStormContext | undefined;
}

export interface CanonicalNowPointOutput {
  current: CurrentWeather;
  hour0: ExtendedHourlyPoint | undefined;
  nowStormEval: HourlyStormEvalResult;
}

/**
 * Single Source of Truth (`SSOT`) constructor for `"Şimdi"` (`frameIndex === 0`):
 * Guarantees 100% field-by-field physical & numerical identity between `bundle.current`
 * and `bundle.hourly[0]` after keeping `nominalHour0` isolated for `daily[0]` 24h integrals.
 */
export function buildCanonicalNowPoint(
  input: CanonicalNowPointInput
): CanonicalNowPointOutput {
  const {
    nominalHour0,
    sim0,
    curTimeIso,
    subHourFrac,
    temperature,
    apparentTemperature,
    dewPoint,
    humidity,
    tempBand,
    pressure,
    pressureDelta3h,
    windSpeed,
    windGusts,
    windDirection,
    cloudCover,
    visibilityKm,
    uvIndex,
    precipitation,
    precipConsensus,
    rawCurWeatherCode,
    rawCurIsDay,
    curSolarElev,
    reconciledNowLt,
    lightningRadar,
    hour0StormCtx
  } = input;

  const wetBulbC = Number(wetBulbStullC(temperature, humidity).toFixed(1));
  const cleanPrecip = Number(Math.max(0, precipitation).toFixed(2));
  const cleanGusts = Number(Math.max(windSpeed, windGusts).toFixed(1));
  const cleanWindDir = Math.round(((windDirection % 360) + 360) % 360);
  const precipProbability =
    cleanPrecip >= 0.12
      ? Math.max(80, nominalHour0?.precipProbability ?? 80)
      : (nominalHour0?.precipProbability ?? 0);

  const potentialPrecipPhase: PrecipPhase =
    sim0?.potentialPhase === "freezing_rain" && temperature <= 0.5
      ? "freezing_rain"
      : sim0?.potentialPhase === "hail"
        ? "hail"
        : wetBulbC <= 0.2
          ? "snow"
          : wetBulbC <= 1.6
            ? sim0?.potentialPhase === "snow" && wetBulbC <= 0.5
              ? "snow"
              : "sleet"
            : "rain";

  const isWetNow = isWetActiveSample(cleanPrecip);

  let precipPhase: PrecipPhase = "none";
  let precipType: PrecipType = "none";
  let airSnowCm = 0;
  let groundSnowCm = 0;
  let roadSnowCm = 0;

  const soilTempC =
    nominalHour0?.soilTempC ?? Number((temperature * 0.85 + 0.8).toFixed(1));
  const roadTempC =
    nominalHour0?.roadTempC ?? Number((temperature * 0.9 + 1.4).toFixed(1));

  if (isWetNow) {
    if (nominalHour0?.precipPhase === "freezing_rain" && temperature <= 0.5) {
      precipPhase = "freezing_rain";
    } else if (nominalHour0?.precipPhase === "hail") {
      precipPhase = "hail";
    } else if (wetBulbC <= 0.35) {
      precipPhase = "snow";
    } else if (wetBulbC <= 1.6) {
      precipPhase =
        nominalHour0?.precipPhase === "snow" && wetBulbC <= 0.55
          ? "snow"
          : "sleet";
    } else {
      precipPhase = "rain";
    }

    if (precipPhase === "snow" || precipPhase === "sleet") {
      let rawAir = 0;
      let rawGnd = 0;
      let rawRd = 0;
      if (
        nominalHour0 &&
        nominalHour0.precipitation >= 0.05 &&
        (sim0?.rawAirSnowCm ?? nominalHour0.airSnowCm ?? 0) > 0
      ) {
        const scale = cleanPrecip / nominalHour0.precipitation;
        rawAir = (sim0?.rawAirSnowCm ?? nominalHour0.airSnowCm ?? 0) * scale;
        rawGnd =
          (sim0?.rawGroundSnowCm ?? nominalHour0.groundSnowCm ?? 0) * scale;
        rawRd = (sim0?.rawRoadSnowCm ?? nominalHour0.roadSnowCm ?? 0) * scale;
      } else {
        const effSlr =
          nominalHour0?.snowSlr && nominalHour0.snowSlr > 0
            ? nominalHour0.snowSlr
            : wetBulbC <= -2
              ? 13
              : wetBulbC <= 0.3
                ? 10
                : 6.5;
        const snowFrac = precipPhase === "snow" ? 1 : 0.45;
        rawAir = cleanPrecip * snowFrac * (effSlr / 10);
        rawGnd = rawAir * (soilTempC <= 0.2 ? 0.9 : soilTempC <= 1.5 ? 0.45 : 0);
        rawRd = rawAir * (roadTempC <= 0.1 ? 0.85 : roadTempC <= 1.0 ? 0.3 : 0);
      }
      airSnowCm = rawAir < 0.04 ? 0 : Number(rawAir.toFixed(1));
      groundSnowCm = rawGnd < 0.04 ? 0 : Number(rawGnd.toFixed(1));
      roadSnowCm = rawRd < 0.04 ? 0 : Number(rawRd.toFixed(1));
    }

    precipType =
      precipPhase === "snow" ||
      (precipPhase === "sleet" && (airSnowCm >= 0.15 || wetBulbC <= 0.4))
        ? "snow"
        : "rain";
  }

  const lightningProbPct = reconciledNowLt.nowProbPct;
  const lightningFlashesPerMin = reconciledNowLt.nowFlashesPerMin;
  const isThundersnow = Boolean(
    (precipPhase === "snow" || precipPhase === "sleet" || wetBulbC <= 1.2) &&
      lightningProbPct >= 24 &&
      (isWetNow || lightningRadar.metarConfirmedTs)
  );

  const baseWmo = nominalHour0?.weatherCode ?? rawCurWeatherCode;
  const prelimBlowingSnow = nominalHour0?.blowingSnowRisk ?? "none";
  let weatherCode = baseWmo;
  let condition: string;

  if (!isWetNow) {
    if (lightningProbPct >= 55 && baseWmo >= 95) {
      weatherCode = 95;
    } else if (baseWmo === 45 || baseWmo === 48) {
      weatherCode = baseWmo;
    } else if (baseWmo >= 51) {
      weatherCode =
        cloudCover >= 78 ? 3 : cloudCover >= 38 ? 2 : cloudCover >= 15 ? 1 : 0;
    }
    const drySkyLabel = mapWmoCodeToLabel(weatherCode);
    if (precipProbability >= 22) {
      const wetHint =
        wetBulbC <= 0.2
          ? "Kar İhtimali"
          : wetBulbC <= 1.6
            ? "Sulu Kar İhtimali"
            : "Yağış İhtimali";
      condition = `${drySkyLabel} (${wetHint})`;
    } else {
      condition = drySkyLabel;
    }
  } else {
    if (isThundersnow) {
      weatherCode = Math.max(baseWmo, 95);
    } else if (precipPhase === "hail") {
      weatherCode = baseWmo === 99 || cleanPrecip >= 15 ? 99 : 96;
    } else if (lightningProbPct >= 55 && cleanPrecip >= 0.4) {
      weatherCode = Math.max(baseWmo, 95);
    } else if (precipPhase === "freezing_rain") {
      weatherCode = cleanPrecip >= 1.5 ? 67 : 66;
    } else if (precipPhase === "sleet") {
      weatherCode =
        baseWmo >= 51 && baseWmo <= 69
          ? baseWmo
          : cleanPrecip >= 2.0
            ? 61
            : 51;
    } else if (precipPhase === "snow") {
      weatherCode =
        (baseWmo >= 71 && baseWmo <= 77) || baseWmo === 85 || baseWmo === 86
          ? baseWmo
          : airSnowCm >= 2.0 || cleanPrecip >= 2.2
            ? 75
            : airSnowCm >= 0.5 || cleanPrecip >= 0.5
              ? 73
              : 71;
    } else {
      weatherCode =
        baseWmo < 51 ||
        (baseWmo >= 71 && baseWmo <= 77) ||
        baseWmo === 85 ||
        baseWmo === 86
          ? cleanPrecip >= 7.5
            ? 65
            : cleanPrecip >= 2.5
              ? 63
              : cleanPrecip >= 0.4
                ? 61
                : 51
          : baseWmo;
    }

    const nowIntensity = classifyHourlyPrecipIntensity({
      precipMm: Math.max(0.05, cleanPrecip),
      snowCm: airSnowCm,
      precipPhase,
      weatherCode,
      capeJkg: hour0StormCtx?.capeFused ?? (nominalHour0?.cape ?? undefined),
      lightningProbPct,
      isThundersnow,
      blowingSnowRisk: prelimBlowingSnow,
      isWet: true
    });
    condition = nowIntensity.fullLabelTr || mapWmoCodeToLabel(weatherCode);
  }

  const nowStormEval = evaluateHourlyStormRisk({
    time: nominalHour0?.time ?? curTimeIso,
    hourLabel: nominalHour0?.hourLabel ?? curTimeIso.slice(11, 16),
    dayLabel: nominalHour0?.dayLabel ?? "Bugün",
    capeFused: hour0StormCtx?.capeFused ?? (nominalHour0?.cape ?? 0),
    sounding: hour0StormCtx?.sounding ?? null,
    ensCapeProb500: hour0StormCtx?.ensCapeProb500 ?? 0,
    ensGustP50: hour0StormCtx?.ensGustP50 ?? null,
    ensGustP90: hour0StormCtx?.ensGustP90 ?? null,
    ensGustProb55: hour0StormCtx?.ensGustProb55 ?? 0,
    ensGustProb75: hour0StormCtx?.ensGustProb75 ?? 0,
    windSpeedKmh: windSpeed,
    windGustsKmh: cleanGusts,
    precipitationMm: cleanPrecip,
    precipP90Mm: Math.max(
      cleanPrecip,
      precipConsensus.p90Mm ?? nominalHour0?.precipitation ?? cleanPrecip
    ),
    precip3hAccumMm: Math.max(
      cleanPrecip,
      hour0StormCtx?.precip3hAccumMm ?? cleanPrecip
    ),
    wmoStormAgreeCount: hour0StormCtx?.wmoStormAgreeCount ?? 0,
    wmoTotalModels: hour0StormCtx?.wmoTotalModels ?? 0,
    weatherCode,
    pressureDelta3h,
    pressureDelta6h: hour0StormCtx?.pressureDelta6h ?? pressureDelta3h,
    lightningPotential: hour0StormCtx?.lightningPotential ?? null,
    liveMetarWx: hour0StormCtx?.liveMetarWx ?? null,
    canonicalLightningProbPct: lightningProbPct,
    isThundersnow
  });

  const snowLineElevationM = nominalHour0?.snowLineElevationM ?? null;
  const snowpackDepthCm = nominalHour0?.snowpackDepthCm ?? 0;
  const snowSlr =
    isWetNow && (precipPhase === "snow" || precipPhase === "sleet")
      ? (nominalHour0?.snowSlr ?? 10)
      : (nominalHour0?.snowSlr ?? 0);
  const snowQualityTr = nominalHour0?.snowQualityTr ?? "Yok";
  const icingRisk = nominalHour0?.icingRisk ?? "none";
  const blowingSnowRisk = nominalHour0?.blowingSnowRisk ?? "none";
  const dekStatus = nominalHour0?.dekStatus ?? "none";
  const daylight = solarElevationToDaylight(curSolarElev);
  const isDay =
    rawCurIsDay !== undefined ? Number(rawCurIsDay) === 1 : curSolarElev > 0;

  const canonicalTempBand: EnsembleBand | undefined = tempBand
    ? {
        ...tempBand,
        p50: temperature
      }
    : undefined;

  const current: CurrentWeather = {
    time: curTimeIso,
    temperature,
    apparentTemperature,
    wetBulbC,
    tempBand: canonicalTempBand,
    humidity,
    dewPoint,
    pressure,
    pressureDelta3h,
    pressureTrend: classifyPressureTrend(pressureDelta3h),
    pressureTrendDetail: describePressureTrendDetail(pressureDelta3h),
    windSpeed,
    windGusts: cleanGusts,
    windDirection: cleanWindDir,
    beaufort: windKmhToBeaufort(windSpeed),
    cloudCover,
    visibilityKm,
    uvIndex,
    uvLabel: classifyUvIndex(uvIndex),
    precipitation: cleanPrecip,
    precipProbability,
    precipConsensus,
    precipType,
    precipPhase,
    potentialPrecipPhase,
    subHourOffsetFrac: subHourFrac,
    snowLineElevationM,
    airSnowCmHr: airSnowCm,
    groundSnowCmHr: groundSnowCm,
    roadSnowCmHr: roadSnowCm,
    snowpackDepthCm,
    snowSlr,
    snowQualityTr,
    soilTempC,
    roadTempC,
    icingRisk,
    blowingSnowRisk,
    dekStatus,
    lightningProbPct,
    lightningFlashesPerMin,
    isThundersnow,
    weatherCode,
    condition,
    isStorm: nowStormEval.isStorm,
    stormScore: nowStormEval.score,
    isDay,
    solarElevationDeg: curSolarElev,
    daylight,
    sunrise: "",
    sunset: "",
    temp850hPa: nominalHour0?.temp850hPa ?? null
  };

  const syncedHour0AirSnowProbPct =
    !isWetNow && precipProbability < 15
      ? 0
      : isWetNow && (precipPhase === "snow" || precipPhase === "sleet")
        ? Math.max(
            nominalHour0?.airSnowProbPct ?? 0,
            airSnowCm >= 0.08
              ? Math.min(
                  96,
                  Math.round(precipProbability * (precipPhase === "snow" ? 0.85 : 0.45))
                )
              : 0
          )
        : nominalHour0?.airSnowProbPct;

  const syncedHour0ElevationSnowBands = nominalHour0?.elevationSnowBands
    ? nominalHour0.elevationSnowBands.map((b) =>
        b.isReferenceBand
          ? {
              ...b,
              tempMeanC: Number(temperature.toFixed(1)),
              wetBulbMeanC: wetBulbC,
              precipPhase,
              snowProbPct: syncedHour0AirSnowProbPct ?? 0,
              airSnowCm,
              groundSnowCm,
              roadSnowCm,
              maxSnowpackCm: snowpackDepthCm
            }
          : b
      )
    : undefined;

  const hour0: ExtendedHourlyPoint | undefined = nominalHour0
    ? {
        ...nominalHour0,
        temperature,
        tempP10: canonicalTempBand?.p10 ?? nominalHour0.tempP10,
        tempP90: canonicalTempBand?.p90 ?? nominalHour0.tempP90,
        apparentTemperature,
        wetBulbC,
        humidity,
        dewPoint,
        pressure,
        windSpeed,
        windGusts: cleanGusts,
        windDirection: cleanWindDir,
        cloudCover,
        visibilityKm,
        uvIndex,
        precipitation: cleanPrecip,
        precipProbability,
        precipConsensus,
        precipType,
        precipPhase,
        potentialPrecipPhase,
        subHourOffsetFrac: subHourFrac,
        snowLineElevationM,
        ...(syncedHour0AirSnowProbPct !== undefined
          ? { airSnowProbPct: syncedHour0AirSnowProbPct }
          : {}),
        ...(syncedHour0ElevationSnowBands !== undefined
          ? { elevationSnowBands: syncedHour0ElevationSnowBands }
          : {}),
        airSnowCm,
        groundSnowCm,
        roadSnowCm,
        snowpackDepthCm,
        snowSlr,
        snowQualityTr,
        soilTempC,
        roadTempC,
        icingRisk,
        blowingSnowRisk,
        dekStatus,
        weatherCode,
        condition,
        isStorm: nowStormEval.isStorm,
        stormScore: nowStormEval.score,
        lightningProbPct,
        lightningFlashesPerMin,
        isThundersnow,
        solarElevationDeg: curSolarElev,
        daylight
      }
    : undefined;

  return { current, hour0, nowStormEval };
}

export function shouldUse700UpperRef(
  deltaPressureTopHpa: number | null | undefined,
  targetElevationM: number
): boolean {
  const hasAbsolute700Ceiling =
    typeof deltaPressureTopHpa === "number" &&
    Number.isFinite(deltaPressureTopHpa) &&
    deltaPressureTopHpa >= 500 &&
    deltaPressureTopHpa <= 750;
  const isHighElevationTarget =
    Number.isFinite(targetElevationM) && targetElevationM >= 1350;
  return hasAbsolute700Ceiling || isHighElevationTarget;
}

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
  staleUntil: number;
  cachedAtMs: number;
  provinceCode: ProvinceCode;
};

/**
 * Province-partitioned in-memory caches (`TR-16` Bursa permanently pinned and immune
 * to non-Bursa eviction pressure; deep `cloneIsolatedValue` on every read/write).
 */
const weatherCacheByProvince = new Map<ProvinceCode, Map<string, CacheEntry<WeatherBundle>>>();
const inFlightWeatherByKey = new Map<string, Promise<WeatherBundle>>();
const modelCacheByProvince = new Map<ProvinceCode, Map<string, CacheEntry<MultiModelBundle>>>();
const windGridCache = new Map<string, CacheEntry<WindGridBundle>>();
let radarCache: CacheEntry<RadarMetadata> | null = null;

const WEATHER_TTL_MS = 5 * 60 * 1000;
const WEATHER_STALE_MS = 24 * 60 * 60 * 1000;
const WEATHER_DEGRADED_TTL_MS = 90 * 1000;
const MODEL_TTL_MS = 10 * 60 * 1000;
const MODEL_STALE_MS = 24 * 60 * 60 * 1000;
export const WIND_GRID_CLOUD_FRESH_MS = 45 * 60_000;
export const WIND_GRID_CLOUD_STALE_MS = 6 * 3600_000;
const WIND_GRID_TTL_MS = WIND_GRID_CLOUD_FRESH_MS;
const WIND_GRID_STALE_MS = WIND_GRID_CLOUD_STALE_MS;

export interface WindGridCloudEnvelope {
  version: 5;
  savedAtMs: number;
  grid: WindGridBundle;
}

const pendingCloudWindGridWrites = new Map<
  string,
  { value: WindGridCloudEnvelope; ttlSeconds: number }
>();

export function buildCloudWindGridKey(cacheKey: string): string {
  return `atmos:v5:syn:windgrid:${cacheKey}`;
}

function stageWindGridCloudWrite(
  cacheKey: string,
  grid: WindGridBundle,
  savedAtMs: number
): void {
  if (!isCloudKvEnabled() || !cacheKey || !Array.isArray(grid.u) || grid.u.length === 0) {
    return;
  }
  const key = buildCloudWindGridKey(cacheKey);
  const ttlSeconds = Math.max(60, Math.round(WIND_GRID_CLOUD_STALE_MS / 1000));
  pendingCloudWindGridWrites.set(key, {
    value: {
      version: 5,
      savedAtMs,
      grid: cloneIsolatedValue(grid)
    },
    ttlSeconds
  });
}

export async function flushPendingWindGridWritesToCloud(): Promise<number> {
  if (pendingCloudWindGridWrites.size === 0) return 0;
  if (!isCloudKvEnabled()) {
    pendingCloudWindGridWrites.clear();
    return 0;
  }
  const batch: Array<{
    key: string;
    value: WindGridCloudEnvelope;
    ttlSeconds: number;
  }> = [];
  for (const [key, item] of pendingCloudWindGridWrites.entries()) {
    batch.push({
      key,
      value: item.value,
      ttlSeconds: item.ttlSeconds
    });
  }
  pendingCloudWindGridWrites.clear();
  const written = await cloudKvSetManyJson(batch);
  if (written === 0 && isCloudKvEnabled()) {
    for (let i = 0; i < batch.length; i++) {
      if (pendingCloudWindGridWrites.size >= 64) break;
      const item = batch[i];
      if (!pendingCloudWindGridWrites.has(item.key)) {
        pendingCloudWindGridWrites.set(item.key, {
          value: item.value,
          ttlSeconds: item.ttlSeconds
        });
      }
    }
  }
  return written;
}
const RADAR_TTL_MS = 2 * 60 * 1000;
const RADAR_STALE_MS = 2 * 60 * 60 * 1000;
const MAX_CACHE_PER_PROVINCE = 64;
const MAX_BURSA_PINNED_CACHE = 128;

function getFreshPartitionEntry<T>(
  store: Map<ProvinceCode, Map<string, CacheEntry<T>>>,
  provinceCode: ProvinceCode,
  key: string,
  nowMs: number
): CacheEntry<T> | null {
  const sub = store.get(provinceCode);
  if (!sub) return null;
  const entry = sub.get(key);
  if (!entry) return null;
  if (entry.staleUntil <= nowMs) {
    sub.delete(key);
    return null;
  }
  if (entry.expiresAt <= nowMs) {
    return null;
  }
  return {
    ...entry,
    value: cloneIsolatedValue(entry.value)
  };
}

function setPartitionEntry<T>(
  store: Map<ProvinceCode, Map<string, CacheEntry<T>>>,
  provinceCode: ProvinceCode,
  key: string,
  entry: CacheEntry<T>
): void {
  let sub = store.get(provinceCode);
  if (!sub) {
    sub = new Map<string, CacheEntry<T>>();
    store.set(provinceCode, sub);
  }
  if (sub.has(key)) {
    sub.delete(key);
  }
  const cap = provinceCode === "TR-16" ? MAX_BURSA_PINNED_CACHE : MAX_CACHE_PER_PROVINCE;
  while (sub.size >= cap) {
    const oldestKey = sub.keys().next().value;
    if (oldestKey === undefined) break;
    sub.delete(oldestKey);
  }
  sub.set(key, {
    ...entry,
    value: cloneIsolatedValue(entry.value)
  });
}

function mergeLocationIdentity(base: GeoLocation, req: GeoLocation): GeoLocation {
  return {
    ...base,
    id: req.id || base.id,
    name: req.name || base.name,
    admin1: req.admin1 ?? base.admin1,
    ...(req.district !== undefined
      ? { district: req.district }
      : base.district !== undefined
        ? { district: base.district }
        : {}),
    country: req.country || base.country,
    provinceCode: req.provinceCode ?? base.provinceCode
  };
}

function areMemoryFallbackLocationsCompatible(
  cachedLoc: GeoLocation,
  reqLoc: GeoLocation,
  provinceCode?: ProvinceCode
): boolean {
  if (!areLocationsEquivalent(cachedLoc, reqLoc)) return false;
  if (
    typeof cachedLoc.elevation === "number" &&
    Number.isFinite(cachedLoc.elevation) &&
    typeof reqLoc.elevation === "number" &&
    Number.isFinite(reqLoc.elevation) &&
    Math.abs(cachedLoc.elevation - reqLoc.elevation) > 65
  ) {
    return false;
  }
  const effProv =
    provinceCode ??
    ((cachedLoc.provinceCode ?? reqLoc.provinceCode) as ProvinceCode | undefined);
  const rawCId = (cachedLoc.id ?? "").trim().toLowerCase();
  const rawRId = (reqLoc.id ?? "").trim().toLowerCase();
  const canonCId = canonicalizeProvinceCenterIdAlias(
    rawCId,
    effProv,
    cachedLoc.district
  );
  const canonRId = canonicalizeProvinceCenterIdAlias(
    rawRId,
    effProv,
    reqLoc.district
  );
  const cId = canonCId ?? rawCId;
  const rId = canonRId ?? rawRId;
  const isCanonPair =
    Boolean(
      effProv &&
        cId &&
        cId === rId &&
        isCanonicalProvinceCenterId(cId, effProv)
    ) ||
    ((rawCId === "bursa-tr" || rawCId === "tr-16-bursa-merkez" || rawCId === "tr-16-bursa") &&
      (rawRId === "bursa-tr" || rawRId === "tr-16-bursa-merkez" || rawRId === "tr-16-bursa"));
  if (
    !isCanonPair &&
    cId &&
    rId &&
    (cId.startsWith("tr-") || cId.startsWith("bursa-") || cId.endsWith("-tr")) &&
    (rId.startsWith("tr-") || rId.startsWith("bursa-") || rId.endsWith("-tr")) &&
    cId !== rId
  ) {
    return false;
  }
  const cDist = (cachedLoc.district ?? "").trim().toLocaleLowerCase("tr-TR");
  const rDist = (reqLoc.district ?? "").trim().toLocaleLowerCase("tr-TR");
  if (!isCanonPair && cDist !== rDist) {
    return false;
  }
  if (
    isCanonPair &&
    ((cDist !== "" && cDist !== "merkez") || (rDist !== "" && rDist !== "merkez"))
  ) {
    return false;
  }
  return true;
}

function findMemoryWeatherEntry(
  provinceCode: ProvinceCode,
  location: GeoLocation,
  exactKey: string,
  nowMs: number
): CacheEntry<WeatherBundle> | null {
  const sub = weatherCacheByProvince.get(provinceCode);
  if (!sub) return null;

  const direct = sub.get(exactKey);
  if (direct && direct.staleUntil > nowMs) {
    return { ...direct, value: cloneIsolatedValue(direct.value) };
  }

  let best: CacheEntry<WeatherBundle> | null = null;
  for (const entry of sub.values()) {
    if (entry.staleUntil <= nowMs) continue;
    if (entry.provinceCode !== provinceCode) continue;
    if (areMemoryFallbackLocationsCompatible(entry.value.location, location, provinceCode)) {
      if (!best || entry.cachedAtMs > best.cachedAtMs) {
        best = entry;
      }
    }
  }
  return best ? { ...best, value: cloneIsolatedValue(best.value) } : null;
}

function resolveStaleWeatherFallback(
  provinceCode: ProvinceCode,
  location: GeoLocation,
  exactKey: string,
  reason: string,
  nowMs = Date.now(),
  lookupMeta?: {
    elevationM?: number;
    isCanonicalBursaCenter?: boolean;
  }
): WeatherBundle | null {
  const effectiveLocForMem: GeoLocation =
    lookupMeta?.elevationM !== undefined && location.elevation === undefined
      ? { ...location, elevation: lookupMeta.elevationM }
      : location;
  const memEntry = findMemoryWeatherEntry(
    provinceCode,
    effectiveLocForMem,
    exactKey,
    nowMs
  );
  if (memEntry) {
    return reanchorWeatherBundleToNow(
      {
        ...memEntry.value,
        location: mergeLocationIdentity(memEntry.value.location, location)
      },
      nowMs,
      {
        status: "stale",
        sourceTier: "memory-stale",
        cachedAtMs: memEntry.cachedAtMs,
        staleReason: reason,
        modelsRespondedCount: memEntry.value.hybrid.activeModels.length
      }
    );
  }

  const isCanonBursa =
    lookupMeta?.isCanonicalBursaCenter ??
    (provinceCode === "TR-16" &&
      isWithinBursaDomain(location.lat, location.lon) &&
      isCanonicalBursaWmoOrigin(location));
  const effElevM =
    lookupMeta?.elevationM ??
    (typeof location.elevation === "number" && Number.isFinite(location.elevation)
      ? Math.round(location.elevation)
      : undefined);

  const diskHit = getWeatherSnapshotFromDisk(location.lat, location.lon, nowMs, {
    provinceCode,
    elevationM: effElevM,
    id: isCanonBursa ? (location.id || "bursa-tr") : (location.id || undefined),
    district: isCanonBursa ? undefined : (location.district || undefined)
  });
  if (diskHit) {
    return reanchorWeatherBundleToNow(
      {
        ...diskHit.bundle,
        location: mergeLocationIdentity(diskHit.bundle.location, location)
      },
      nowMs,
      {
        status: "stale",
        sourceTier: diskHit.fromCloud ? "cloud-vault" : "disk-stale",
        cachedAtMs: diskHit.savedAtMs,
        staleReason: reason,
        modelsRespondedCount: diskHit.bundle.hybrid.activeModels.length
      }
    );
  }

  return null;
}

export function resetWeatherRuntimeCachesForTests(): void {
  weatherCacheByProvince.clear();
  inFlightWeatherByKey.clear();
  modelCacheByProvince.clear();
  windGridCache.clear();
  pendingCloudWindGridWrites.clear();
  radarCache = null;
  resetOpenMeteoClientForTests();
  resetSynopticCubeForTests();
  resetSubseasonalCacheForTests();
  resetMgmNationalCachesForTests();
  resetProvinceStencilCacheForTests();
  resetMetarCacheForTests();
  resetBursaDistrictEngineCachesForTests();
  resetBursa2dRadarCacheForTests();
  resetBursaCryoLedgersForTests();
  resetBursaRadarAdaptiveStoreForTests();
  resetBursaMicrogrid2dCacheForTests();
  resetLocalRadarPatchCacheForTests();
}

export function expireWeatherRuntimeCachesForTests(): void {
  for (const sub of weatherCacheByProvince.values()) {
    for (const [k, v] of sub.entries()) {
      sub.set(k, { ...v, expiresAt: 0 });
    }
  }
  for (const sub of modelCacheByProvince.values()) {
    for (const [k, v] of sub.entries()) {
      sub.set(k, { ...v, expiresAt: 0 });
    }
  }
  for (const [k, v] of windGridCache.entries()) {
    windGridCache.set(k, { ...v, expiresAt: 0 });
  }
  if (radarCache) {
    radarCache = { ...radarCache, expiresAt: 0 };
  }
}

const CANONICAL_BURSA_PRESSURE_LEVEL_META_7: ReadonlyArray<{ hpa: number; stdAltM: number }> = [
  { hpa: 1000, stdAltM: 110 },
  { hpa: 925, stdAltM: 760 },
  { hpa: 850, stdAltM: 1500 },
  { hpa: 700, stdAltM: 3050 },
  { hpa: 500, stdAltM: 5600 },
  { hpa: 400, stdAltM: 7300 },
  { hpa: 300, stdAltM: 9200 }
];

const PRESSURE_LEVEL_META = PRESSURE_LEVEL_META_11P;

function parseBoundedRetryAfterMs(headerVal: string | null | undefined): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.round(sec * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError";
}

function withBoundedSecondaryTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

async function fetchWithRetry(
  url: string,
  timeoutMs = 8500,
  retries = 1,
  retryTimeoutMs?: number
): Promise<Response> {
  const effectiveUrl = rewriteOpenMeteoUrlForApiKey(url);
  const omHost = isOpenMeteoUrl(effectiveUrl);

  if (omHost && getOpenMeteoCircuitRemainingMs(effectiveUrl) > 0) {
    return new Response("Circuit open (429 cooldown)", {
      status: 429,
      headers: { "X-Atmos-Circuit": "open" }
    });
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && omHost && getOpenMeteoCircuitRemainingMs(effectiveUrl) > 0) {
      return new Response("Circuit open (429 cooldown)", {
        status: 429,
        headers: { "X-Atmos-Circuit": "open" }
      });
    }
    const activeBudgetMs =
      attempt === 0 ? timeoutMs : (retryTimeoutMs ?? Math.min(timeoutMs, 5000));
    try {
      const res = await fetch(effectiveUrl, {
        cache: "no-store",
        headers: { "User-Agent": ATMOS_HTTP_USER_AGENT },
        signal: AbortSignal.timeout(activeBudgetMs)
      });
      if (res.ok) {
        if (omHost) {
          clearOpenMeteoHostCircuit(effectiveUrl);
        }
        return res;
      }

      const retryableStatus = res.status === 429 || res.status >= 500;
      const retryAfterRaw = res.headers?.get?.("retry-after") ?? null;
      const retryAfterMs =
        parseBoundedRetryAfterMs(retryAfterRaw) ??
        parseOpenMeteoRetryAfterMs(retryAfterRaw);

      if (
        omHost &&
        res.status === 429 &&
        retryAfterMs !== null &&
        retryAfterMs > 2000
      ) {
        tripOpenMeteoHostCircuit(effectiveUrl, retryAfterMs);
        await logOpenMeteoUpstreamFailure(effectiveUrl, res);
        return res;
      }

      if (!retryableStatus || attempt === retries) {
        if (omHost) {
          if (res.status === 429) {
            tripOpenMeteoHostCircuit(effectiveUrl, retryAfterMs);
          }
          if (res.status === 429 || res.status >= 500) {
            await logOpenMeteoUpstreamFailure(effectiveUrl, res);
          }
        }
        return res;
      }

      lastErr = new Error(`HTTP ${res.status}`);
      const jitterMs = 350 + Math.floor(Math.random() * 351); // 350..700ms
      const waitMs =
        retryAfterMs !== null
          ? Math.min(2000, Math.max(0, retryAfterMs))
          : jitterMs;
      await new Promise((r) => setTimeout(r, waitMs));
    } catch (err) {
      lastErr = err;
      // Zaman aşımında (AbortError / TimeoutError) ikinci kez tam timeout bekleme!
      if (attempt === retries || isAbortOrTimeoutError(err)) {
        throw err;
      }
      const jitterMs = 350 + Math.floor(Math.random() * 351); // 350..700ms
      await new Promise((r) => setTimeout(r, jitterMs));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Upstream fetch failed");
}

function toFiniteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(2)) : null;
}

function spreadOf(snap: HybridModelSnapshot): number {
  const vals = CORE_MODEL_KEYS.map((k) => snap[k]).filter(
    (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
  );
  if (vals.length < 2) return 0;
  return Number((Math.max(...vals) - Math.min(...vals)).toFixed(1));
}

function formatWeightsLabel(weights: Record<CoreModelKey, number>): string {
  return CORE_MODEL_KEYS.map((k) => ({
    name: CORE_MODEL_META[k].shortLabel,
    pct: Math.round(weights[k] * 100)
  }))
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 3)
    .map((x) => `%${x.pct} ${x.name}`)
    .join(" · ");
}

function topModelLabel(weights: Record<CoreModelKey, number>): string {
  let best: CoreModelKey = "ecmwfIfs";
  for (const k of CORE_MODEL_KEYS) {
    if (weights[k] > weights[best]) best = k;
  }
  return CORE_MODEL_META[best].label;
}

type EnsembleIndex = {
  utcIndex: Map<string, number>;
  tempCols: Array<Array<number | null>>;
  tempColWeights: number[];
  precipCols: Array<Array<number | null>>;
  precipColWeights: number[];
  gustCols: Array<Array<number | null>>;
  gustColWeights: number[];
  capeCols: Array<Array<number | null>>;
  capeColWeights: number[];
  pairedTempPrecipMembers: PairedEnsembleColumnSeries[];
  memberCount: number;
};

function ensembleWeightForColumnKey(key: string): number {
  if (key.includes("ecmwf_aifs025")) return 1.45;
  if (key.includes("ecmwf_ifs025")) return 1.35;
  if (key.includes("ukmo_global_ensemble")) return 1.10;
  if (key.includes("icon_seamless")) return 1.05;
  if (key.includes("gem_global")) return 0.75;
  if (key.includes("gefs") || key.includes("gfs")) return 0.70;
  return 1.0;
}

function buildEnsembleIndex(eJson: Record<string, unknown> | null): EnsembleIndex {
  const utcIndex = new Map<string, number>();
  const tempCols: Array<Array<number | null>> = [];
  const tempColWeights: number[] = [];
  const precipCols: Array<Array<number | null>> = [];
  const precipColWeights: number[] = [];
  const gustCols: Array<Array<number | null>> = [];
  const gustColWeights: number[] = [];
  const capeCols: Array<Array<number | null>> = [];
  const capeColWeights: number[] = [];

  const hourly = eJson?.hourly as Record<string, unknown> | undefined;
  const times = Array.isArray(hourly?.time) ? (hourly.time as string[]) : [];
  if (!hourly || times.length === 0) {
    return {
      utcIndex,
      tempCols,
      tempColWeights,
      precipCols,
      precipColWeights,
      gustCols,
      gustColWeights,
      capeCols,
      capeColWeights,
      pairedTempPrecipMembers: [],
      memberCount: 0
    };
  }

  times.forEach((t, i) => utcIndex.set(t, i));
  for (const [key, val] of Object.entries(hourly)) {
    if (!Array.isArray(val)) continue;
    if (key.startsWith("temperature_2m_")) {
      tempCols.push(val as Array<number | null>);
      tempColWeights.push(ensembleWeightForColumnKey(key));
    } else if (key.startsWith("precipitation_")) {
      precipCols.push(val as Array<number | null>);
      precipColWeights.push(ensembleWeightForColumnKey(key));
    } else if (key.startsWith("wind_gusts_10m_")) {
      gustCols.push(val as Array<number | null>);
      gustColWeights.push(ensembleWeightForColumnKey(key));
    } else if (key.startsWith("cape_")) {
      capeCols.push(val as Array<number | null>);
      capeColWeights.push(ensembleWeightForColumnKey(key));
    }
  }

  const pairedTempPrecipMembers = buildMemberKeyPairedEnsembleColumns(
    hourly,
    ensembleWeightForColumnKey
  );

  return {
    utcIndex,
    tempCols,
    tempColWeights,
    precipCols,
    precipColWeights,
    gustCols,
    gustColWeights,
    capeCols,
    capeColWeights,
    pairedTempPrecipMembers,
    memberCount: Math.max(tempCols.length, precipCols.length)
  };
}

function readEnsembleRow(cols: Array<Array<number | null>>, idx: number | undefined): number[] | null {
  if (idx === undefined || cols.length === 0) return null;
  const out: number[] = [];
  for (let c = 0; c < cols.length; c++) {
    const v = cols[c][idx];
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  }
  return out.length > 0 ? out : null;
}

function readEnsembleRowWithWeights(
  cols: Array<Array<number | null>>,
  colWeights: number[],
  idx: number | undefined
): { values: number[]; weights: number[] } | null {
  if (idx === undefined || cols.length === 0) return null;
  const values: number[] = [];
  const weights: number[] = [];
  for (let c = 0; c < cols.length; c++) {
    const v = cols[c][idx];
    if (typeof v === "number" && Number.isFinite(v)) {
      values.push(v);
      weights.push(colWeights[c] ?? 1.0);
    }
  }
  return values.length > 0 ? { values, weights } : null;
}

function resolveDstSafeStartHourIndex(params: {
  times: string[];
  timesUtcMs: number[];
  curTimeRaw: string;
  utcOffsetSeconds: number;
  tzResolver: ReturnType<typeof createFastZonedTimeResolver>;
  nowEpochMs: number;
}): number {
  const {
    times,
    timesUtcMs,
    curTimeRaw,
    utcOffsetSeconds,
    tzResolver,
    nowEpochMs
  } = params;
  if (times.length === 0 || timesUtcMs.length === 0) return 0;

  let targetUtcMs: number;
  if (curTimeRaw.length > 0) {
    const curPrefix = curTimeRaw.slice(0, 13);
    const foldMatches: number[] = [];
    for (let idx = 0; idx < times.length; idx++) {
      if (times[idx].slice(0, 13) === curPrefix) {
        foldMatches.push(idx);
      }
    }
    if (foldMatches.length === 1) {
      return foldMatches[0];
    }
    if (foldMatches.length >= 2) {
      const firstMs = timesUtcMs[foldMatches[0]];
      const lastMs = timesUtcMs[foldMatches[foldMatches.length - 1]];
      if (
        nowEpochMs >= firstMs - 3600_000 &&
        nowEpochMs <= lastMs + 2 * 3600_000
      ) {
        let picked = foldMatches[0];
        for (const mIdx of foldMatches) {
          if (nowEpochMs >= timesUtcMs[mIdx]) picked = mIdx;
        }
        return picked;
      }
      const wallHourUtcMs = Date.parse(`${curPrefix}:00:00Z`);
      const approxHourUtcMs = Number.isFinite(wallHourUtcMs)
        ? wallHourUtcMs - utcOffsetSeconds * 1000
        : firstMs;
      let picked = foldMatches[0];
      let bestDiff = Math.abs(timesUtcMs[picked] - approxHourUtcMs);
      for (const mIdx of foldMatches) {
        const diff = Math.abs(timesUtcMs[mIdx] - approxHourUtcMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          picked = mIdx;
        }
      }
      return picked;
    }
    targetUtcMs = tzResolver
      .localIsoToUtcDate(curTimeRaw, nowEpochMs - 3600_000)
      .getTime();
  } else {
    targetUtcMs = nowEpochMs;
  }

  let idx = timesUtcMs.findIndex(
    (tMs) => tMs <= targetUtcMs && targetUtcMs < tMs + 3600_000
  );
  if (idx < 0) {
    const floorHourMs = Math.floor(targetUtcMs / 3600_000) * 3600_000;
    idx = timesUtcMs.findIndex((tMs) => tMs >= floorHourMs);
  }
  return idx >= 0 ? idx : 0;
}

function buildBursaProvinceSummary(
  stationCount: number,
  liveMarmaraSstC: number | null,
  districtProfile?: BursaDistrictProfile | null
): ProvinceClientSummary {
  const activeWaterBodies: ProvinceClientSummary["activeWaterBodies"] = districtProfile
    ? districtProfile.waterBodies.map((wbId) => {
        if (wbId === "MARMARA_SEA") {
          return {
            id: "MARMARA_BURSA_COAST",
            labelTr:
              districtProfile.waterBodyLabelTr ??
              "Marmara Denizi (Mudanya – Gemlik Körfezi)",
            kind: "inland_sea" as const,
            liveTempC: liveMarmaraSstC,
            upperHpa: 850 as const
          };
        }
        if (wbId === "ULUABAT_LAKE") {
          return {
            id: "ULUABAT_LAKE",
            labelTr: "Uluabat Gölü",
            kind: "fresh_lake" as const,
            liveTempC: null,
            upperHpa: 850 as const
          };
        }
        return {
          id: "IZNIK_LAKE",
          labelTr:
            districtProfile.waterBodies.length === 1 && districtProfile.waterBodyLabelTr
              ? districtProfile.waterBodyLabelTr
              : "İznik Gölü",
          kind: "fresh_lake" as const,
          liveTempC: null,
          upperHpa: 850 as const
        };
      })
    : [
        {
          id: "MARMARA_BURSA_COAST",
          labelTr: "Marmara Denizi (Mudanya – Gemlik Körfezi)",
          kind: "inland_sea",
          liveTempC: liveMarmaraSstC,
          upperHpa: 850
        }
      ];

  const calibrationTier: ProvinceClientSummary["calibrationTier"] = districtProfile
    ? districtProfile.ring === "INNER_EMOS"
      ? "TIER_0_BURSA"
      : districtProfile.wmoId
        ? "TIER_A_WMO"
        : "TIER_B_DONOR_KALMAN"
    : "TIER_0_BURSA";

  const canonicalCenter: ProvinceClientSummary["canonicalCenter"] = districtProfile
    ? {
        id: districtProfile.canonicalId,
        name: districtProfile.nameTr,
        stationLabel: districtProfile.wmoId
          ? `${districtProfile.nameTr} (WMO ${districtProfile.wmoId})`
          : `${districtProfile.nameTr} (MGM ${districtProfile.mgmSondurumIstNo})`,
        lat: districtProfile.lat,
        lon: districtProfile.lon,
        elevationM: districtProfile.effectiveElevationM
      }
    : {
        id: "bursa-tr",
        name: "Bursa",
        stationLabel: "Osmangazi · Merkez (WMO 17116)",
        lat: BURSA_WMO_17116_LAT,
        lon: BURSA_WMO_17116_LON,
        elevationM: 100
      };

  return {
    provinceCode: "TR-16",
    plateNumber: 16,
    provinceName: "Bursa",
    climateRegion: "MARMARA",
    calibrationTier,
    canonicalCenter,
    mgmMeshStationCount: Math.max(1, stationCount),
    activeWaterBodies,
    cumulusStageId: "marmara",
    curatedSubLocations: BURSA_CURATED_LOCATIONS.map((loc) => {
      const elev = loc.elevation ?? 100;
      const role: "coast" | "plain" | "foothill" | "summit" =
        elev >= 1200
          ? "summit"
          : elev <= 35
            ? "coast"
            : elev >= 180
              ? "foothill"
              : "plain";
      return {
        id: loc.id,
        name: loc.name,
        role,
        lat: loc.lat,
        lon: loc.lon,
        elevationM: elev
      };
    })
  };
}

function normalizeNationalMeshPrimaryCenterQc(
  mesh: NationalProvinceMeshSnapshot | null
): NationalProvinceMeshSnapshot | null {
  if (!mesh) return null;
  const nonFrostCount = mesh.stations.filter(
    (s) => s.tempC !== null && s.station.coldPoolSusceptibility < 0.72
  ).length;
  if (nonFrostCount > 2) return mesh;

  let changed = false;
  const repaired: NationalQcObservation[] = mesh.stations.map((obs) => {
    if (
      obs.qcWeight <= 0 &&
      obs.station.isPrimaryCenter &&
      obs.tier === 1 &&
      obs.tempC !== null &&
      Number.isFinite(obs.tempC) &&
      obs.freshnessWeight > 0 &&
      obs.qcFlags.length === 1 &&
      obs.qcFlags[0] === "SPATIAL_BUDDY_OUTLIER"
    ) {
      changed = true;
      return {
        ...obs,
        qcWeight: Math.max(0.88, Number(obs.freshnessWeight.toFixed(3))),
        qcFlags: ["OK"]
      };
    }
    return obs;
  });

  if (!changed) return mesh;
  const acceptedCount = repaired.filter((s) => s.qcWeight > 0).length;
  return {
    ...mesh,
    stations: repaired,
    acceptedCount,
    rejectedCount: repaired.length - acceptedCount
  };
}

function mapNationalMeshToMetarObservations(
  mesh: NationalProvinceMeshSnapshot,
  targetLat: number,
  targetLon: number
): MetarObservation[] {
  return mesh.stations
    .filter((s) => s.qcWeight > 0 && s.station.provinceCode === mesh.provinceCode)
    .map((obs) => {
      const distKm = Number(
        metarHaversineKm(targetLat, targetLon, obs.station.lat, obs.station.lon).toFixed(1)
      );
      const stCode =
        obs.station.sondurumIstNo > 0
          ? `MGM_${obs.station.sondurumIstNo}`
          : `MGM_${obs.station.merkezId}`;
      const windKmh =
        obs.windSpeedKt !== null && Number.isFinite(obs.windSpeedKt)
          ? Number((obs.windSpeedKt * 1.852).toFixed(1))
          : null;
      const wxRaw = obs.wxCodeRaw ?? null;
      const isStormWx = wxRaw === "GSY" || wxRaw === "KGY" || wxRaw === "DY" || wxRaw === "D";
      const isSnowWx =
        wxRaw === "HKY" ||
        wxRaw === "K" ||
        wxRaw === "KKY" ||
        wxRaw === "YKY" ||
        (obs.isPrecipitating && (obs.tempC ?? 5) <= 1.2);
      return {
        icaoId: stCode,
        stationName: `${obs.station.il} / ${obs.station.ilce}`,
        distanceKm: distKm,
        elevationM: Math.round(obs.station.elevationM),
        obsTimeIso: obs.observedAtIso,
        ageMinutes: Math.max(0, Math.round(obs.ageMinutes)),
        rawOb: `${stCode} ${obs.tempC !== null ? `${obs.tempC.toFixed(1)}C` : ""}`.trim(),
        tempC: obs.tempC,
        dewPointC: obs.dewPointC,
        windSpeedKmh: windKmh,
        windGustKmh: null,
        windDirectionDeg: obs.windDirDeg,
        qnhHpa: obs.pressureMslHpa,
        visibilityKm:
          obs.visibilityM !== null && Number.isFinite(obs.visibilityM)
            ? Number((obs.visibilityM / 1000).toFixed(1))
            : null,
        wxString: wxRaw,
        wxFlags: {
          hasPrecip: obs.isPrecipitating,
          heavyPrecip: (obs.precip1HrMm ?? 0) >= 6.0 || (obs.precip10MinMm ?? 0) >= 2.0,
          isThunderstorm: isStormWx,
          hasHail: wxRaw === "DY" || wxRaw === "D",
          hasSnow: isSnowWx,
          hasSquall: (windKmh ?? 0) >= 58,
          hasFog:
            obs.visibilityM !== null && Number.isFinite(obs.visibilityM)
              ? obs.visibilityM <= 1000
              : false
        }
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

function resolveLiveWaterTempsForProvince(
  spec: ProvinceEngineSpec,
  mesh: NationalProvinceMeshSnapshot | null
): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  const marineRows = mesh?.marineStations ?? [];
  for (const wb of spec.waterBodies) {
    let matchedTemp: number | null = null;
    if (wb.mgmMarineStationIds.length > 0 && marineRows.length > 0) {
      const idSet = new Set(wb.mgmMarineStationIds);
      const exactBuoys = marineRows.filter(
        (m) => idSet.has(m.istNo) && Number.isFinite(m.waterTempC)
      );
      if (exactBuoys.length > 0) {
        matchedTemp = Number(
          (
            exactBuoys.reduce((acc, m) => acc + m.waterTempC, 0) / exactBuoys.length
          ).toFixed(1)
        );
      }
    }
    if (matchedTemp === null && marineRows.length > 0) {
      let bestDist = Infinity;
      for (const m of marineRows) {
        if (!Number.isFinite(m.waterTempC)) continue;
        const dKm = metarHaversineKm(wb.sampleCoord.lat, wb.sampleCoord.lon, m.lat, m.lon);
        if (dKm <= 120 && dKm < bestDist) {
          bestDist = dKm;
          matchedTemp = Number(m.waterTempC.toFixed(1));
        }
      }
    }
    if (matchedTemp === null && spec.waterBodies.length === 1 && mesh?.nearestWaterTempC != null) {
      matchedTemp = mesh.nearestWaterTempC;
    }
    out[wb.id] = matchedTemp;
  }
  return out;
}

async function fetchBursaDistrictObservationMeshIsolated(
  lat: number,
  lon: number,
  ctx: ObservationQcContext = {}
): Promise<BursaMeshSnapshot | null> {
  if (!isWithinBursaDomain(lat, lon)) return null;
  const [mgmList, metarList, pwsList] = await Promise.all([
    fetchMgmBursaStations(),
    fetchAviationMetarPerimeter(["LTBR", "LTBG", "LTFJ"]),
    fetchOpenSenseMapPws(lat, lon)
  ]);
  const seenIcaoOrWmo = new Set(
    mgmList.flatMap((m) => [m.station.wmoId, m.station.icaoId].filter(Boolean))
  );
  const mergedRaw: RawStationObservation[] = [
    ...mgmList,
    ...metarList.filter(
      (m) =>
        (!m.station.wmoId || !seenIcaoOrWmo.has(m.station.wmoId)) &&
        (!m.station.icaoId || !seenIcaoOrWmo.has(m.station.icaoId))
    ),
    ...pwsList
  ];
  const { stations, verticalProfile } = runBursaObservationQC(mergedRaw, ctx);
  const accepted = stations.filter((s) => s.qcWeight > 0);
  return {
    fetchedAtIso: new Date().toISOString(),
    isBursaRegion: true,
    stations,
    acceptedCount: accepted.length,
    rejectedCount: stations.length - accepted.length,
    tier1OnlineCount: accepted.filter((s) => s.station.tier === 1).length,
    verticalProfile
  };
}

function mapBursaDistrictMeshToMetarObservations(
  mesh: BursaMeshSnapshot,
  targetLat: number,
  targetLon: number,
  includeEasternBasin: boolean
): MetarObservation[] {
  if (!includeEasternBasin) {
    return mapMeshToMetarObservations(mesh, targetLat, targetLon);
  }
  return mesh.stations
    .filter((s) => s.qcWeight > 0 && s.station.tier <= 2 && s.tempC !== null)
    .map((s) => {
      const distKm = Number(
        bursaHaversineKm(targetLat, targetLon, s.station.lat, s.station.lon).toFixed(1)
      );
      const wxFlags: MetarWxFlags = {
        hasPrecip: Boolean(s.isPrecipitating),
        heavyPrecip: (s.precip1HrMm ?? 0) >= 4.0 || (s.precip10MinMm ?? 0) >= 1.2,
        isThunderstorm: s.wxCodeRaw === "GSY" || s.wxCodeRaw === "KGY",
        hasHail: s.wxCodeRaw === "D" || s.wxCodeRaw === "DY",
        hasSnow: ["HKY", "K", "KKY", "YKY"].includes(
          (s.wxCodeRaw ?? "").trim().toUpperCase()
        ),
        hasSquall: false,
        hasFog: s.wxCodeRaw === "SIS" || (s.visibilityM !== null && s.visibilityM < 1000)
      };
      return {
        icaoId: s.station.icaoId ?? s.station.wmoId ?? s.station.id,
        stationName: s.station.name,
        distanceKm: distKm,
        elevationM: s.station.elevationM,
        obsTimeIso: s.observedAtIso,
        ageMinutes: Math.round(s.ageMinutes),
        rawOb: `MGM ${s.station.mgmIstNo ?? ""} T=${s.tempC}°C RH=${s.relHumidityPct ?? "--"}%`,
        tempC: s.tempC !== null ? Number(s.tempC.toFixed(1)) : null,
        dewPointC: s.dewPointC !== null ? Number(s.dewPointC.toFixed(1)) : null,
        windSpeedKmh: s.windSpeedKt !== null ? Number((s.windSpeedKt * 1.852).toFixed(1)) : null,
        windGustKmh: s.windGustKt !== null ? Number((s.windGustKt * 1.852).toFixed(1)) : null,
        windDirectionDeg: s.windDirDeg !== null ? Math.round(s.windDirDeg) : null,
        qnhHpa: s.pressureMslHpa !== null ? Number(s.pressureMslHpa.toFixed(1)) : null,
        visibilityKm: s.visibilityM !== null ? Number((s.visibilityM / 1000).toFixed(1)) : null,
        wxString: s.wxCodeRaw ?? null,
        wxFlags
      };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 5);
}

function mergeEnvelopeMultiplier(
  baseMult: number,
  hookMult: number,
  lo: number,
  hi: number
): number {
  const merged =
    baseMult >= 1 && hookMult >= 1
      ? Math.max(baseMult, hookMult)
      : baseMult < 1 && hookMult < 1
        ? Math.min(baseMult, hookMult)
        : baseMult * hookMult;
  return Math.max(lo, Math.min(hi, merged));
}

function resolveSpecStationOverride(
  overrides: ProvinceEngineSpec["stationOverrides"] | undefined,
  rawId: string | undefined | null
) {
  if (!overrides || !rawId) return undefined;
  const trimmed = rawId.trim();
  const upper = trimmed.toUpperCase();
  const stripped = upper.startsWith("MGM_")
    ? upper.slice(4)
    : upper.startsWith("ICAO_")
      ? upper.slice(5)
      : upper.startsWith("WMO_")
        ? upper.slice(4)
        : upper;
  return overrides[trimmed] ?? overrides[upper] ?? overrides[stripped];
}

export interface WeatherBundleFetchOptions {
  forceFreshUpstream?: boolean;
  forceSynopticStreams?: ReadonlyArray<SynopticStreamKind> | "all";
}

export async function fetchWeatherBundle(
  rawLocation: GeoLocation = DEFAULT_LOCATION,
  options?: WeatherBundleFetchOptions
): Promise<WeatherBundle> {
  // 0. Authoritative 81-Province ADM1 Topological Point-in-Polygon Resolution (Zero Cross-Border Bleed)
  const adm1Resolution = resolveProvinceCode({
    lat: rawLocation.lat,
    lon: rawLocation.lon,
    admin1: rawLocation.admin1 ?? null,
    countryCode: rawLocation.countryCode ?? null,
    explicitProvinceCode: rawLocation.provinceCode ?? null
  });
  const resolvedProvinceCode: ProvinceCode = adm1Resolution.provinceCode;

  const sanitizeIdForResolvedProvince = (
    rawId: string | undefined,
    latVal: number,
    lonVal: number
  ): string => {
    const trimmed = (rawId ?? "").trim();
    if (!trimmed) return "";
    if (/^tr-\d+$/i.test(trimmed) && trimmed.toUpperCase() !== resolvedProvinceCode) {
      return `${latVal.toFixed(4)}_${lonVal.toFixed(4)}`;
    }
    const curatedMatch = trimmed.match(/^tr-(0[1-9]|[1-7][0-9]|8[01])(?:-|$)/i);
    if (curatedMatch && `TR-${curatedMatch[1]}` !== resolvedProvinceCode) {
      return `${latVal.toFixed(4)}_${lonVal.toFixed(4)}`;
    }
    const lower = trimmed.toLowerCase();
    if ((lower === "bursa-tr" || lower.startsWith("bursa-")) && resolvedProvinceCode !== "TR-16") {
      return `${latVal.toFixed(4)}_${lonVal.toFixed(4)}`;
    }
    return trimmed;
  };

  const baseNormalizedLocation =
    resolvedProvinceCode === "TR-16"
      ? normalizeCanonicalBursaLocation(rawLocation)
      : { ...rawLocation };

  const location: GeoLocation = {
    ...baseNormalizedLocation,
    id: sanitizeIdForResolvedProvince(
      baseNormalizedLocation.id,
      baseNormalizedLocation.lat,
      baseNormalizedLocation.lon
    ),
    provinceCode: resolvedProvinceCode === "GLOBAL" ? undefined : resolvedProvinceCode
  };

  const prelimCanonBursa =
    resolvedProvinceCode === "TR-16" &&
    isWithinBursaDomain(location.lat, location.lon) &&
    isCanonicalBursaWmoOrigin(location);
  const prelimDistrictForKey = prelimCanonBursa ? undefined : location.district;
  const canonWeatherKeyId =
    canonicalizeProvinceCenterIdAlias(
      location.id,
      resolvedProvinceCode,
      prelimDistrictForKey
    ) ?? location.id;
  const effectiveDistrictForKey =
    isCanonicalProvinceCenterId(canonWeatherKeyId, resolvedProvinceCode) &&
    (prelimDistrictForKey ?? "").trim().toLocaleLowerCase("tr-TR") === "merkez"
      ? undefined
      : prelimDistrictForKey;
  const key = makeStrictProvinceCacheKey({
    provinceCode: resolvedProvinceCode,
    locationId: canonWeatherKeyId,
    district: effectiveDistrictForKey,
    lat: location.lat,
    lon: location.lon,
    elevationM: location.elevation
  });

  const entryNowMs = Date.now();
  const cached = !options?.forceFreshUpstream
    ? getFreshPartitionEntry(
        weatherCacheByProvince,
        resolvedProvinceCode,
        key,
        entryNowMs
      )
    : null;
  if (cached) {
    const isBursaRamDomain =
      resolvedProvinceCode === "TR-16" && isWithinBursaDomain(location.lat, location.lon);
    const reanchoredRam = reanchorWeatherBundleToNow(
      {
        ...cached.value,
        location: mergeLocationIdentity(cached.value.location, location)
      },
      entryNowMs,
      {
        status: cached.value.freshness?.status ?? "live",
        sourceTier: cached.value.freshness?.sourceTier ?? "live",
        cachedAtMs: cached.cachedAtMs,
        staleReason: cached.value.freshness?.staleReason,
        degradedStreams: cached.value.freshness?.degradedStreams,
        modelsRespondedCount:
          cached.value.freshness?.modelsRespondedCount ??
          cached.value.hybrid.activeModels.length
      }
    );
    if (isBursaRamDomain) {
      if (isCloudKvEnabled()) {
        await hydrateBursaRadarAdaptiveFromCloud();
      }
      const adaptiveLedger = loadBursaRadarAdaptiveLedger(entryNowMs);
      const reconciledWarnings = reconcileBursaWarningsWithLedger({
        existing: reanchoredRam.bursaBrainWarnings,
        ledger: adaptiveLedger,
        nowMs: entryNowMs
      });
      if (reconciledWarnings) {
        reanchoredRam.bursaBrainWarnings = reconciledWarnings;
      }
    } else {
      delete reanchoredRam.bursaBrainWarnings;
    }
    return reanchoredRam;
  }

  const singleflightElevTag =
    location.elevation !== undefined && Number.isFinite(location.elevation)
      ? Math.round(location.elevation)
      : "auto";
  const singleflightSynTag =
    options?.forceSynopticStreams === "all"
      ? "::syn=all"
      : Array.isArray(options?.forceSynopticStreams) &&
          options.forceSynopticStreams.length > 0
        ? `::syn=${[...options.forceSynopticStreams].sort().join(",")}`
        : "";
  const singleflightForceTag = `${options?.forceFreshUpstream ? "::force" : ""}${singleflightSynTag}`;
  const singleflightKey = `${resolvedProvinceCode}::${key}::e${singleflightElevTag}${singleflightForceTag}`;
  const existingInFlight = inFlightWeatherByKey.get(singleflightKey);
  if (existingInFlight) {
    const sharedBundle = await existingInFlight;
    const clonedShared = cloneIsolatedValue(sharedBundle);
    clonedShared.location = mergeLocationIdentity(clonedShared.location, location);
    return clonedShared;
  }

  const singleflightTask = (async (): Promise<WeatherBundle> => {
  // Strict 3-Way Sovereignty Gate:
  //  - `isBursaDomain`: ONLY `TR-16` Bursa (Yalova TR-77, Kocaeli/Gebze TR-41, Bilecik TR-11,
  //    Sakarya TR-54, Balıkesir/Bandırma TR-10 can NEVER enter Bursa WMO-17116 or Marmara SST!)
  //  - `isNationalTrProvince`: All other 80 Turkish provinces (`TR-01..TR-81 != TR-16`)
  //  - `GLOBAL`: Outside Türkiye
  const isBursaDomain =
    resolvedProvinceCode === "TR-16" && isWithinBursaDomain(location.lat, location.lon);
  const isCanonicalBursaCenter = isBursaDomain && isCanonicalBursaWmoOrigin(location);
  const isBursaDistrictMode = isBursaDomain && !isCanonicalBursaCenter;
  const bursaDistrictProfile = isBursaDistrictMode
    ? resolveBursaDistrictProfile(location)
    : null;
  const isNationalTrProvince =
    isTrProvinceCode(resolvedProvinceCode) && resolvedProvinceCode !== "TR-16";
  const nationalProvinceCode: TrProvinceCode | null = isNationalTrProvince
    ? resolvedProvinceCode
    : null;

  // Preserved strictly for canonical `bursa-tr` (`40.2308, 29.0133, 100 m`) zero-drift execution
  const isBursaEmosActive = isCanonicalBursaCenter;
  const isBursaEmosSkillActive =
    isCanonicalBursaCenter ||
    Boolean(isBursaDistrictMode && bursaDistrictProfile?.ring === "INNER_EMOS");

  const [loadedProvinceSpec, provinceCalibration] = nationalProvinceCode
    ? await Promise.all([
        loadProvinceSpec(nationalProvinceCode),
        loadProvinceCalibration(nationalProvinceCode)
      ])
    : [null, null];
  const provinceSpec = loadedProvinceSpec as ProvinceEngineSpec | null;

  const pointInProvinceHook = (
    lat: number,
    lon: number,
    expectedCode: TrProvinceCode
  ): boolean => resolveProvinceCode({ lat, lon }).provinceCode === expectedCode;

  const demElevationHook = (
    istNo: number,
    merkezId: number,
    rawElevM: number
  ): number => {
    const resolved = resolveTwoTierStationElevationM({
      sondurumIstNo: istNo,
      merkezId,
      rawElevM
    });
    return resolved.elevationM > 0 ? resolved.elevationM : -1;
  };

  const fallbackWeatherCatalogEntry =
    (location.elevation === undefined || !Number.isFinite(location.elevation)) &&
    resolvedProvinceCode !== "GLOBAL" &&
    location.id
      ? (getTrCatalogEntryById(location.id) ?? resolveTrCatalogEntryById(location.id))
      : undefined;
  const validFallbackCatalogElevM =
    fallbackWeatherCatalogEntry &&
    fallbackWeatherCatalogEntry.provinceCode === resolvedProvinceCode &&
    Number.isFinite(fallbackWeatherCatalogEntry.elevationM)
      ? Math.round(fallbackWeatherCatalogEntry.elevationM)
      : undefined;

  const resolvedQueryElevationM =
    location.elevation !== undefined && Number.isFinite(location.elevation)
      ? Math.round(location.elevation)
      : isBursaDistrictMode && bursaDistrictProfile
        ? Math.round(bursaDistrictProfile.effectiveElevationM)
        : validFallbackCatalogElevM;

  if (isCloudKvEnabled()) {
    await Promise.all([
      hydrateSnapshotShardFromCloud(resolvedProvinceCode),
      hydrateLedgerShardFromCloud(resolvedProvinceCode, {
        includeBursaDistrict: isBursaDistrictMode
      }),
      ...(isBursaDomain
        ? [
            hydrateBursaCryoLedgerFromCloud(
              isCanonicalBursaCenter ? "canonical" : "district"
            ),
            hydrateBursaRadarAdaptiveFromCloud()
          ]
        : [])
    ]);

    if (!options?.forceFreshUpstream) {
      const cloudLookupNowMs = Date.now();
      const cloudDiskHit = getWeatherSnapshotFromDisk(
        location.lat,
        location.lon,
        cloudLookupNowMs,
        {
          provinceCode: resolvedProvinceCode,
          elevationM: resolvedQueryElevationM,
          id: isCanonicalBursaCenter
            ? (location.id || "bursa-tr")
            : (location.id || undefined),
          district: isCanonicalBursaCenter
            ? undefined
            : (location.district || undefined)
        }
      );

      if (
        cloudDiskHit &&
        cloudDiskHit.fromCloud === true &&
        cloudLookupNowMs - cloudDiskHit.savedAtMs <= CLOUD_FRESH_SERVE_MAX_AGE_MS &&
        cloudDiskHit.bundle.hybrid.activeModels.length >= 4 &&
        (cloudDiskHit.bundle.freshness?.status ?? "live") === "live" &&
        (!isBursaDomain || cloudDiskHit.bundle.cryosphere?.version === "6.3")
      ) {
        const cloudReanchored = reanchorWeatherBundleToNow(
          {
            ...cloudDiskHit.bundle,
            location: mergeLocationIdentity(cloudDiskHit.bundle.location, location)
          },
          cloudLookupNowMs,
          {
            status: "live",
            sourceTier: "cloud-vault",
            cachedAtMs: cloudDiskHit.savedAtMs,
            modelsRespondedCount: cloudDiskHit.bundle.hybrid.activeModels.length
          }
        );
        if (isBursaDomain) {
          const adaptiveLedger = loadBursaRadarAdaptiveLedger(cloudLookupNowMs);
          const reconciledWarnings = reconcileBursaWarningsWithLedger({
            existing: cloudReanchored.bursaBrainWarnings,
            ledger: adaptiveLedger,
            nowMs: cloudLookupNowMs
          });
          if (reconciledWarnings) {
            cloudReanchored.bursaBrainWarnings = reconciledWarnings;
          }
        } else {
          delete cloudReanchored.bursaBrainWarnings;
        }
        const remainingExpiresAt = Math.max(
          cloudLookupNowMs + 1_000,
          cloudDiskHit.savedAtMs + CLOUD_FRESH_SERVE_MAX_AGE_MS
        );
        setPartitionEntry(weatherCacheByProvince, resolvedProvinceCode, key, {
          value: cloudReanchored,
          expiresAt: remainingExpiresAt,
          staleUntil: cloudDiskHit.savedAtMs + WEATHER_STALE_MS,
          cachedAtMs: cloudDiskHit.savedAtMs,
          provinceCode: resolvedProvinceCode
        });
        return cloneIsolatedValue(cloudReanchored);
      }
    }
  }

  // 1. Ana dikey sondaj + 15dk nowcast + radyasyon + günlük güneş döngüsü
  const forecastUrl = new URL("https://api.open-meteo.com/v1/forecast");
  forecastUrl.searchParams.set("latitude", location.lat.toFixed(4));
  forecastUrl.searchParams.set("longitude", location.lon.toFixed(4));
  if (resolvedQueryElevationM !== undefined) {
    forecastUrl.searchParams.set("elevation", String(resolvedQueryElevationM));
  }
  forecastUrl.searchParams.set("timezone", "auto");
  forecastUrl.searchParams.set("forecast_days", "16");
  forecastUrl.searchParams.set("forecast_minutely_15", "24");
  forecastUrl.searchParams.set(
    "current",
    [
      "temperature_2m",
      "apparent_temperature",
      "relative_humidity_2m",
      "dew_point_2m",
      "pressure_msl",
      "cloud_cover",
      "wind_speed_10m",
      "wind_gusts_10m",
      "wind_direction_10m",
      "precipitation",
      "rain",
      "snowfall",
      "weather_code",
      "is_day"
    ].join(",")
  );
  forecastUrl.searchParams.set(
    "minutely_15",
    "temperature_2m,precipitation,rain,snowfall,weather_code,wind_gusts_10m,lightning_potential,cape"
  );

  const pressureVars = PRESSURE_LEVEL_META.flatMap(({ hpa }) => [
    `temperature_${hpa}hPa`,
    `relative_humidity_${hpa}hPa`,
    `wind_speed_${hpa}hPa`,
    `wind_direction_${hpa}hPa`,
    `geopotential_height_${hpa}hPa`
  ]);

  forecastUrl.searchParams.set(
    "hourly",
    [
      "temperature_2m",
      "apparent_temperature",
      "relative_humidity_2m",
      "dew_point_2m",
      "pressure_msl",
      "cloud_cover",
      "shortwave_radiation",
      "visibility",
      "uv_index",
      "wind_speed_10m",
      "wind_gusts_10m",
      "wind_direction_10m",
      "precipitation",
      "precipitation_probability",
      "rain",
      "snowfall",
      "weather_code",
      "cape",
      "lifted_index",
      "convective_inhibition",
      "freezing_level_height",
      "vertical_velocity_700hPa",
      "snow_depth",
      "soil_temperature_0cm",
      "cloud_cover_low",
      ...pressureVars
    ].join(",")
  );

  forecastUrl.searchParams.set(
    "daily",
    [
      "weather_code",
      "temperature_2m_max",
      "temperature_2m_min",
      "precipitation_sum",
      "precipitation_probability_max",
      "wind_speed_10m_max",
      "uv_index_max",
      "sunrise",
      "sunset"
    ].join(",")
  );

  // 2. 10 Operasyonel NWP + AI Modeli (son 72s + gelecek 16 gün)
  const hybridUrl = new URL("https://api.open-meteo.com/v1/forecast");
  hybridUrl.searchParams.set(
    "latitude",
    isCanonicalBursaCenter ? "40.2308" : location.lat.toFixed(4)
  );
  hybridUrl.searchParams.set(
    "longitude",
    isCanonicalBursaCenter ? "29.0133" : location.lon.toFixed(4)
  );
  if (isCanonicalBursaCenter) {
    hybridUrl.searchParams.set("elevation", "100");
  } else if (resolvedQueryElevationM !== undefined) {
    hybridUrl.searchParams.set("elevation", String(resolvedQueryElevationM));
  }
  hybridUrl.searchParams.set("timezone", "GMT");
  hybridUrl.searchParams.set("past_days", "3");
  hybridUrl.searchParams.set("forecast_days", "16");
  hybridUrl.searchParams.set(
    "models",
    "ecmwf_ifs,ecmwf_aifs025_single,icon_seamless,ukmo_seamless,meteofrance_seamless,gfs_seamless,gem_seamless,jma_seamless,ecmwf_ifs025,icon_global"
  );
  const baseHybridHourlyVars =
    "temperature_2m,dew_point_2m,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl,cloud_cover,shortwave_radiation,temperature_850hPa,cape,lifted_index";
  hybridUrl.searchParams.set(
    "hourly",
    HYBRID_EXTRA_UPPER_VARS.length > 0
      ? appendHybridExtraUpperVars(baseHybridHourlyVars)
      : baseHybridHourlyVars
  );

  // 3. 212 Üyeli Çok-Merkezli Yapay Zeka + Fiziksel Ensemble
  const ensembleUrl = new URL("https://ensemble-api.open-meteo.com/v1/ensemble");
  ensembleUrl.searchParams.set("latitude", location.lat.toFixed(4));
  ensembleUrl.searchParams.set("longitude", location.lon.toFixed(4));
  if (resolvedQueryElevationM !== undefined) {
    ensembleUrl.searchParams.set("elevation", String(resolvedQueryElevationM));
  }
  ensembleUrl.searchParams.set("timezone", "GMT");
  ensembleUrl.searchParams.set("forecast_days", "16");
  ensembleUrl.searchParams.set(
    "models",
    "ecmwf_ifs025,ecmwf_aifs025,icon_seamless,gfs_seamless,gem_global,ukmo_global_ensemble_20km"
  );
  ensembleUrl.searchParams.set("hourly", "temperature_2m,precipitation,wind_gusts_10m,cape");

  // 4. Copernicus CAMS Hava Kalitesi
  const aqiUrl = new URL("https://air-quality-api.open-meteo.com/v1/air-quality");
  aqiUrl.searchParams.set("latitude", location.lat.toFixed(4));
  aqiUrl.searchParams.set("longitude", location.lon.toFixed(4));
  aqiUrl.searchParams.set(
    "current",
    "european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,dust"
  );
  aqiUrl.searchParams.set("timezone", "auto");

  // Stage 1: Ayrıştırılmış Ham Sinoptik Küp (MGET) + Canlı 0-Kota MGM/METAR/Radar Paralel Akışı
  const isStreamForced = (stream: SynopticStreamKind): boolean => {
    if (!options?.forceSynopticStreams) return false;
    if (options.forceSynopticStreams === "all") return true;
    return options.forceSynopticStreams.includes(stream);
  };

  const synopticLocIdentity: SynopticLocationIdentity = {
    provinceCode: resolvedProvinceCode,
    id: isCanonicalBursaCenter ? (location.id || "bursa-tr") : location.id,
    district: isCanonicalBursaCenter ? undefined : location.district,
    lat: location.lat,
    lon: location.lon,
    elevationM: resolvedQueryElevationM,
    isCanonicalBursaCenter,
    isBursaDomain
  };

  const synopticCube = isSynopticCubeEnabled()
    ? await readSynopticCubeForLocation(synopticLocIdentity, Date.now())
    : null;

  const useFreshForecastCube = Boolean(
    !isStreamForced("forecast") && synopticCube?.forecast.fresh
  );
  const useFreshHybridCube = Boolean(
    !isStreamForced("hybrid") && synopticCube?.hybrid.fresh
  );
  const useFreshEnsembleCube = Boolean(
    !isStreamForced("ensemble") && synopticCube?.ensemble.fresh
  );
  const useFreshAqiCube = Boolean(
    !isStreamForced("aqi") && synopticCube?.aqi.fresh
  );
  const useFreshMarmaraSstCube = Boolean(
    isBursaDomain &&
      !isStreamForced("marmara-sst") &&
      synopticCube?.marmaraSst.fresh
  );
  const useFreshBursaStencilCube = Boolean(
    isBursaDomain &&
      !isStreamForced("bursa-stencil") &&
      synopticCube?.bursaStencil.fresh
  );
  const useFreshBursaMicrogridCube = Boolean(
    isBursaDomain &&
      !isStreamForced("bursa-microgrid-2d") &&
      synopticCube?.bursaMicrogrid2d.fresh
  );
  const useFreshLaggedCube = Boolean(
    !isStreamForced("lagged") && synopticCube?.lagged.fresh
  );
  const useFreshSubseasonalCube = Boolean(
    !isStreamForced("subseasonal") && synopticCube?.subseasonal.fresh
  );
  const useProvinceStencil = Boolean(
    isNationalTrProvince &&
      provinceSpec &&
      isProvinceStencilEnabledForCode(nationalProvinceCode)
  );
  const useFreshProvinceStencilCube = Boolean(
    useProvinceStencil &&
      !isStreamForced("province-stencil") &&
      synopticCube?.provinceStencil.fresh
  );

  const finiteQueryLocationElevM =
    typeof location.elevation === "number" && Number.isFinite(location.elevation)
      ? location.elevation
      : undefined;
  const effectiveBursaRefElev =
    finiteQueryLocationElevM ?? bursaDistrictProfile?.effectiveElevationM ?? 100;
  const [
    forecastRes,
    hybridRes,
    ensRes,
    aqiRes,
    metarNetwork,
    rawBursaMesh,
    mgmForecasts,
    fetchedMarmaraSst,
    fetchedBursaStencil,
    rawNationalMgmMesh,
    nationalMgmForecasts,
    fetchedLaggedRuns,
    fetchedSubseasonal,
    bursaDistrictHourlyMgm,
    uludagSupplement,
    fetchedProvinceStencil,
    bursaLiveMarineStations,
    bursaLiveSnowRows,
    fetchedBursaMicrogrid2d
  ] = await Promise.all([
    useFreshForecastCube
      ? Promise.resolve(null)
      : fetchWithRetry(forecastUrl.toString(), 8500, 1, 4500).catch(() => null),
    useFreshHybridCube
      ? Promise.resolve(null)
      : fetchWithRetry(hybridUrl.toString(), 7500, 1, 4000).catch(() => null),
    useFreshEnsembleCube
      ? Promise.resolve(null)
      : fetchWithRetry(ensembleUrl.toString(), 7000, 1, 3800).catch(() => null),
    useFreshAqiCube
      ? Promise.resolve(null)
      : withBoundedSecondaryTimeout(
          fetchWithRetry(aqiUrl.toString(), 5000, 0).catch(() => null),
          5500,
          null
        ),
    fetchMetarNetworkHistory(location.lat, location.lon, 4, 85, {
      provinceCode: resolvedProvinceCode
    }).catch(() => []),
    isCanonicalBursaCenter
      ? fetchBursaObservationMesh(location.lat, location.lon, {
          referenceElevationM: finiteQueryLocationElevM ?? 100
        }).catch(() => null)
      : isBursaDistrictMode
        ? fetchBursaDistrictObservationMeshIsolated(location.lat, location.lon, {
            referenceElevationM: effectiveBursaRefElev
          }).catch(() => null)
        : Promise.resolve(null),
    isBursaDomain
      ? fetchMgmBursaForecasts(location.lat, location.lon, effectiveBursaRefElev).catch(
          () => null
        )
      : Promise.resolve(null),
    !isBursaDomain
      ? Promise.resolve(null)
      : useFreshMarmaraSstCube
        ? Promise.resolve(synopticCube!.marmaraSst.fresh)
        : withBoundedSecondaryTimeout(fetchMarmaraLiveSst().catch(() => null), 5500, null),
    !isBursaDomain
      ? Promise.resolve(new Map())
      : useFreshBursaStencilCube
        ? Promise.resolve(synopticCube!.bursaStencil.fresh!)
        : fetchBursa9PointStencil().catch(() => new Map()),
    nationalProvinceCode
      ? fetchProvinceMgmMesh(nationalProvinceCode, {
          targetLat: location.lat,
          targetLon: location.lon,
          targetElevationM:
            finiteQueryLocationElevM ?? provinceSpec?.primaryCenter.demVerifiedElevationM,
          pointInProvinceFn: pointInProvinceHook,
          demElevationResolver: demElevationHook,
          stationOverrides: provinceSpec?.stationOverrides,
          qcBounds: provinceSpec?.qcAndMosBounds,
          isNight: computeSolarElevationDeg(location.lat, location.lon, new Date(entryNowMs)) < -3
        }).catch(() => null)
      : Promise.resolve(null),
    nationalProvinceCode
      ? fetchProvinceMgmForecasts(nationalProvinceCode, {
          targetLat: location.lat,
          targetLon: location.lon,
          targetElevationM:
            finiteQueryLocationElevM ?? provinceSpec?.primaryCenter.demVerifiedElevationM,
          pointInProvinceFn: pointInProvinceHook,
          demElevationResolver: demElevationHook,
          stationOverrides: provinceSpec?.stationOverrides
        }).catch(() => null)
      : Promise.resolve(null),
    useFreshLaggedCube
      ? Promise.resolve(synopticCube!.lagged.fresh!)
      : withBoundedSecondaryTimeout(
          fetchOpenMeteoLaggedRuns({
            lat: location.lat,
            lon: location.lon,
            elevationM: resolvedQueryElevationM,
            forecastDays: 15,
            timeoutMs: 5200
          }).catch(() => new Map()),
          5500,
          new Map()
        ),
    useFreshSubseasonalCube
      ? Promise.resolve(synopticCube!.subseasonal.fresh)
      : withBoundedSecondaryTimeout(
          fetchRawSubseasonalEnsemble({
            lat: location.lat,
            lon: location.lon,
            elevationM: resolvedQueryElevationM,
            provinceCode: resolvedProvinceCode,
            id: location.id,
            district: location.district,
            timeoutMs: 5200,
            bypassCache: isStreamForced("subseasonal"),
            ...(location.name ? { name: location.name } : {})
          } as Parameters<typeof fetchRawSubseasonalEnsemble>[0]).catch(() => null),
          5500,
          null
        ),
    isBursaDistrictMode && bursaDistrictProfile
      ? fetchBursaDistrictHourlyMgm(bursaDistrictProfile).catch(() => null)
      : Promise.resolve(null),
    isBursaDistrictMode &&
    bursaDistrictProfile &&
    (bursaDistrictProfile.subBasin === "SOUTH_ULUDAG_MOUNTAIN" || effectiveBursaRefElev >= 1200)
      ? supplementUludag17676LiveAndForecast().catch(() => null)
      : Promise.resolve(null),
    !useProvinceStencil
      ? Promise.resolve(new Map<string, ProvinceStencilHourSlice>())
      : useFreshProvinceStencilCube
        ? Promise.resolve(synopticCube!.provinceStencil.fresh!)
        : withBoundedSecondaryTimeout(
            fetchProvince9PointStencil(
              provinceSpec!,
              4800,
              isStreamForced("province-stencil")
            ).catch(() => new Map<string, ProvinceStencilHourSlice>()),
            5200,
            new Map<string, ProvinceStencilHourSlice>()
          ),
    isBursaDomain
      ? withBoundedSecondaryTimeout(
          fetchNationalMgmMarineStations({ nowMs: entryNowMs, timeoutMs: 4200 }).catch(
            () => []
          ),
          4500,
          []
        )
      : Promise.resolve([]),
    isBursaDomain
      ? withBoundedSecondaryTimeout(
          fetchNationalMgmSnowStations({ nowMs: entryNowMs, timeoutMs: 4200 }).catch(
            () => []
          ),
          4500,
          []
        )
      : Promise.resolve([]),
    !isBursaDomain
      ? Promise.resolve(null)
      : useFreshBursaMicrogridCube
        ? Promise.resolve(synopticCube!.bursaMicrogrid2d.fresh!)
        : withBoundedSecondaryTimeout(
            fetchBursaMicrogrid2d(4800, isStreamForced("bursa-microgrid-2d")).catch(
              () => null
            ),
            5200,
            null
          )
  ]);

  // Strict TR-16 perimeter guard: strip LTFJ, LTBG & cross-border Yalova/Kocaeli PWS from Bursa mesh
  const sanitizedBursaMesh =
    isBursaDomain && rawBursaMesh
      ? sanitizeBursaMeshToStrictTr16(
          rawBursaMesh,
          (lat, lon) => resolveProvinceCode({ lat, lon }).provinceCode
        )
      : null;
  const reconciledBursaDistrict =
    isBursaDistrictMode && bursaDistrictProfile && sanitizedBursaMesh
      ? reconcileBursaDistrictMeshAndUludag(sanitizedBursaMesh, location, {
          uludagSupplement
        })
      : null;
  const bursaMesh = isBursaDistrictMode
    ? (reconciledBursaDistrict?.mesh ?? sanitizedBursaMesh)
    : sanitizedBursaMesh;
  // Faz 0 H2: Strictly scoped Bursa snowpack (`|Δz| <= 250 m && d <= 20 km && same subBasin`)
  // for BOTH canonical `bursa-tr` (`17116`) and all 19 Bursa sub-locations — never leaks Uludağ `17676`/`19915`!
  const bursaScopedLiveSnowpackCm: number | null = (() => {
    if (!isBursaDomain) return null;
    if (isBursaDistrictMode && reconciledBursaDistrict?.liveSnowpackCm !== null && reconciledBursaDistrict?.liveSnowpackCm !== undefined) {
      return reconciledBursaDistrict.liveSnowpackCm;
    }
    const snowCandidates: BursaSnowObservationCandidate[] = [
      ...mapMgmSnowRowsToBursaCandidates(bursaLiveSnowRows),
      ...((bursaMesh?.stations ?? []).map((s) => ({
        istNo: s.station.mgmIstNo ?? (s.station.wmoId ? Number(s.station.wmoId) : null),
        lat: s.station.lat,
        lon: s.station.lon,
        elevationM: s.station.elevationM,
        subBasin: inferBursaStationSubBasin(s.station),
        snowDepthCm: s.snowDepthCm,
        stationName: s.station.name
      })))
    ];
    if (
      uludagSupplement?.liveSnowpackCm !== null &&
      uludagSupplement?.liveSnowpackCm !== undefined
    ) {
      snowCandidates.push({
        istNo: 17676,
        lat: 40.1069,
        lon: 29.1292,
        elevationM: 1877,
        subBasin: "SOUTH_ULUDAG_MOUNTAIN",
        snowDepthCm: uludagSupplement.liveSnowpackCm,
        stationName: "Uludağ Zirve"
      });
    }
    return resolveBursaScopedSnowpackCm({
      targetLat: location.lat,
      targetLon: location.lon,
      targetElevationM: effectiveBursaRefElev,
      targetSubBasin: bursaDistrictProfile?.subBasin ?? "CENTRAL_OVA_FOOTHILL",
      targetPreferredIstNo: isCanonicalBursaCenter
        ? 17116
        : (bursaDistrictProfile?.mgmSondurumIstNo ?? null),
      candidates: snowCandidates
    });
  })();
  const bursaDistrictLiveSnowpackCm: number | null = isBursaDistrictMode
    ? bursaScopedLiveSnowpackCm
    : null;
  const nationalMgmMesh = normalizeNationalMeshPrimaryCenterQc(rawNationalMgmMesh);

  const stageSaveNowMs = Date.now();
  let forecastFromSynopticCube = false;
  let forecastUsedStaleSynoptic = false;
  let hybridUsedStaleSynoptic = false;

  const rawMarmaraSstBundle = isBursaDomain
    ? useFreshMarmaraSstCube
      ? fetchedMarmaraSst
      : fetchedMarmaraSst !== null
        ? (stageSynopticStreamWrite(
            synopticLocIdentity,
            "marmara-sst",
            fetchedMarmaraSst,
            stageSaveNowMs
          ),
          fetchedMarmaraSst)
        : (synopticCube?.marmaraSst.stale ?? null)
    : null;
  // Faz 0 H1: Anchor Marmara SST to age-filtered Huber/MAD live MGM `/sondurumlar/denizler` buoys
  // AFTER reading synoptic cube (preserves Open-Meteo `14.6°C` fallback when `/denizler` is empty in unit tests!)
  const bursaLiveMarineSst = isBursaDomain
    ? resolveBursaLiveMarineSst(bursaLiveMarineStations, entryNowMs)
    : null;
  const marmaraSstBundle = isBursaDomain
    ? anchorMarmaraSstBundleWithLiveBuoy(
        rawMarmaraSstBundle,
        bursaLiveMarineSst?.marmaraSstC ?? null
      )
    : null;

  const bursaStencilMap = isBursaDomain
    ? useFreshBursaStencilCube
      ? fetchedBursaStencil
      : fetchedBursaStencil.size > 0
        ? (stageSynopticStreamWrite(
            synopticLocIdentity,
            "bursa-stencil",
            fetchedBursaStencil,
            stageSaveNowMs
          ),
          fetchedBursaStencil)
        : (synopticCube?.bursaStencil.stale ?? fetchedBursaStencil)
    : fetchedBursaStencil;

  const bursaMicrogrid2d = isBursaDomain
    ? useFreshBursaMicrogridCube
      ? fetchedBursaMicrogrid2d
      : fetchedBursaMicrogrid2d !== null
        ? (stageSynopticStreamWrite(
            synopticLocIdentity,
            "bursa-microgrid-2d",
            fetchedBursaMicrogrid2d,
            stageSaveNowMs
          ),
          fetchedBursaMicrogrid2d)
        : (synopticCube?.bursaMicrogrid2d.stale ?? null)
    : null;

  const provinceStencilMap: Map<string, ProvinceStencilHourSlice> =
    useProvinceStencil
      ? useFreshProvinceStencilCube
        ? fetchedProvinceStencil
        : fetchedProvinceStencil.size > 0
          ? (stageSynopticStreamWrite(
              synopticLocIdentity,
              "province-stencil",
              fetchedProvinceStencil,
              stageSaveNowMs
            ),
            fetchedProvinceStencil)
          : (synopticCube?.provinceStencil.stale ?? fetchedProvinceStencil)
      : new Map();

  const laggedRunsMap = useFreshLaggedCube
    ? fetchedLaggedRuns
    : fetchedLaggedRuns.size > 0
      ? (stageSynopticStreamWrite(
          synopticLocIdentity,
          "lagged",
          fetchedLaggedRuns,
          stageSaveNowMs
        ),
        fetchedLaggedRuns)
      : (synopticCube?.lagged.stale ?? fetchedLaggedRuns);

  const rawSubseasonal = useFreshSubseasonalCube
    ? fetchedSubseasonal
    : fetchedSubseasonal && isValidSynopticPayload("subseasonal", fetchedSubseasonal)
      ? (stageSynopticStreamWrite(
          synopticLocIdentity,
          "subseasonal",
          fetchedSubseasonal,
          stageSaveNowMs
        ),
        fetchedSubseasonal)
      : (synopticCube?.subseasonal.stale ?? fetchedSubseasonal);

  const enrichStaleFallbackWithLiveSurface = (
    staleBundle: WeatherBundle
  ): WeatherBundle => {
    const rawTargetElevM =
      [
        validFallbackCatalogElevM,
        resolvedQueryElevationM,
        staleBundle.location.elevation,
        location.elevation
      ].find((v): v is number => typeof v === "number" && Number.isFinite(v)) ?? 0;
    const targetElevM = Math.max(0, Math.round(rawTargetElevM));
    const nowOvMs = Date.now();
    const ovSolarDeg = computeSolarElevationDeg(
      location.lat,
      location.lon,
      new Date(nowOvMs)
    );
    const ovIsNight = ovSolarDeg < -3;
    const baseCur = staleBundle.current;
    const ovLocalHour = Number(staleBundle.hourly[0]?.time?.slice(11, 13) ?? 12);

    let obsTempC: number | null = null;
    let obsDewC: number | null = null;
    let obsPressHpa: number | null = null;
    let obsWindKmh: number | null = null;
    let obsWindGustKmh: number | null = null;
    let obsWindDirDeg: number | null = null;
    let obsBlendAlpha = 0.92;

    if (isBursaDomain && bursaMesh && bursaMesh.acceptedCount > 0) {
      const bSurf = interpolateTopographicSurface(
        reconciledBursaDistrict
          ? {
              ...reconciledBursaDistrict.targetPointSpec,
              lat: location.lat,
              lon: location.lon,
              elevationM: targetElevM
            }
          : { lat: location.lat, lon: location.lon, elevationM: targetElevM },
        bursaMesh.stations,
        bursaMesh.verticalProfile,
        {
          isNight: ovIsNight,
          localHour: ovLocalHour,
          cloudCoverPct: baseCur.cloudCover ?? 35,
          ambientWindDirDeg: baseCur.windDirection ?? 0,
          ambientWindSpeedKt: (baseCur.windSpeed ?? 8) * 0.539957
        }
      );
      if (bSurf && Number.isFinite(bSurf.tempC)) {
        obsTempC = bSurf.tempC;
        obsDewC = bSurf.dewPointC;
        obsPressHpa = bSurf.pressureMslHpa;
        obsWindKmh =
          bSurf.windSpeedKt !== null
            ? Number((bSurf.windSpeedKt * 1.852).toFixed(1))
            : null;
        obsWindDirDeg = bSurf.windDirDeg;
        obsBlendAlpha = 0.94;
      }
    } else if (isNationalTrProvince && nationalProvinceCode && provinceSpec) {
      const natObsList: ProvinceLiveStationObs[] = [];
      const seenSt = new Set<string>();
      if (nationalMgmMesh) {
        for (const qObs of nationalMgmMesh.stations) {
          if (
            qObs.qcWeight <= 0 ||
            qObs.station.provinceCode !== nationalProvinceCode
          ) {
            continue;
          }
          const adapted = adaptNationalQcObservationToLiveObs(qObs);
          seenSt.add(String(adapted.stationId));
          natObsList.push(adapted);
        }
      }
      for (const net of metarNetwork) {
        const latest = net.history[net.history.length - 1];
        if (!latest || latest.temp === null || latest.temp === undefined) {
          continue;
        }
        const icao = net.station.icaoId.toUpperCase();
        if (!provinceSpec.icaoWhitelist.includes(icao) || seenSt.has(icao)) {
          continue;
        }
        const ov = provinceSpec.stationOverrides[icao];
        natObsList.push({
          stationId: icao,
          icaoId: icao,
          provinceCode: nationalProvinceCode,
          name: net.station.stationName,
          lat:
            ov?.lat ??
            (typeof latest.lat === "number"
              ? latest.lat
              : provinceSpec.primaryCenter.lat),
          lon:
            ov?.lon ??
            (typeof latest.lon === "number"
              ? latest.lon
              : provinceSpec.primaryCenter.lon),
          elevationM: ov?.demElevationM ?? net.station.elevationM,
          tempC: latest.temp,
          dewPointC: latest.dewp ?? null,
          relHumidityPct:
            latest.dewp !== null && latest.dewp !== undefined
              ? relativeHumidityFromDewPoint(latest.temp, latest.dewp)
              : null,
          pressureMslHpa: latest.altim ?? null,
          windSpeedKmh:
            latest.wspd !== null && latest.wspd !== undefined
              ? Number((latest.wspd * 1.852).toFixed(1))
              : null,
          windGustKmh:
            latest.wgst !== null && latest.wgst !== undefined
              ? Number((latest.wgst * 1.852).toFixed(1))
              : null,
          windDirDeg:
            typeof latest.wdir === "number" && Number.isFinite(latest.wdir)
              ? latest.wdir
              : null,
          precip1hMm: null,
          isPrecipitating: Boolean(
            net.station.wxFlags?.hasPrecip || net.station.wxFlags?.hasSnow
          ),
          ageMinutes: net.station.ageMinutes,
          qcWeight: 1.0,
          tier: 1,
          subBasinId: ov?.subBasinId,
          urbanFraction: ov?.urbanFraction,
          coldPoolSusceptibility: ov?.coldPoolSusceptibility
        });
      }

      if (natObsList.length > 0) {
        const distPrimaryKm = metarHaversineKm(
          location.lat,
          location.lon,
          provinceSpec.primaryCenter.lat,
          provinceSpec.primaryCenter.lon
        );
        const filteredNatObs =
          distPrimaryKm <= 9.0 &&
          Math.abs(
            targetElevM - provinceSpec.primaryCenter.demVerifiedElevationM
          ) <= 180
            ? (() => {
                const nonExcl = natObsList.filter((s) => {
                  const ov =
                    provinceSpec.stationOverrides[String(s.stationId)] ??
                    (s.icaoId ? provinceSpec.stationOverrides[s.icaoId] : undefined);
                  return !ov?.excludeFromCenterHeadline;
                });
                return nonExcl.length > 0 ? nonExcl : natObsList;
              })()
            : natObsList;

        const liveWTemps = resolveLiveWaterTempsForProvince(
          provinceSpec,
          nationalMgmMesh
        );
        const cleanWTemps: Record<string, number> = {};
        for (const [kW, vW] of Object.entries(liveWTemps)) {
          if (vW !== null && Number.isFinite(vW)) cleanWTemps[kW] = vW;
        }
        const natSurf = solveProvinceTopographicSurface({
          spec: provinceSpec,
          target: {
            lat: location.lat,
            lon: location.lon,
            elevationM: targetElevM
          },
          stations: filteredNatObs,
          drivers: {
            localHour: ovLocalHour,
            month: new Date(nowOvMs).getUTCMonth() + 1,
            isNight: ovIsNight,
            cloudCoverPct: baseCur.cloudCover ?? 35,
            wind10mDirDeg: baseCur.windDirection ?? 0,
            wind10mSpeedKmh: baseCur.windSpeed ?? 8,
            wind850DirDeg: baseCur.windDirection ?? 0,
            wind850SpeedKmh: Math.max(12, (baseCur.windSpeed ?? 8) * 1.4),
            wind700DirDeg: null,
            wind700SpeedKmh: null,
            temp850C: staleBundle.hourly[0]?.temp850hPa ?? null,
            temp700C: null,
            hasSnowpack: false,
            liveWaterTempsByIdC: cleanWTemps
          }
        });
        if (natSurf && Number.isFinite(natSurf.tempC)) {
          obsTempC = natSurf.tempC;
          obsDewC = natSurf.dewPointC;
          obsPressHpa = natSurf.pressureMslHpa;
          obsWindKmh = natSurf.windSpeedKmh;
          obsWindGustKmh = natSurf.windGustKmh;
          obsWindDirDeg = natSurf.windDirDeg;
          obsBlendAlpha = 0.92;
        }
      }
    } else if (resolvedProvinceCode === "GLOBAL" && metarNetwork.length > 0) {
      const nearestMetar = metarNetwork.find(
        (m) =>
          m.station.tempC !== null &&
          Number.isFinite(m.station.tempC) &&
          m.station.distanceKm <= 45 &&
          m.station.ageMinutes <= 90 &&
          Math.abs(m.station.elevationM - targetElevM) <= 400
      );
      if (nearestMetar && nearestMetar.station.tempC !== null) {
        obsTempC =
          nearestMetar.station.tempC -
          0.006 * (targetElevM - nearestMetar.station.elevationM);
        obsDewC = nearestMetar.station.dewPointC;
        obsPressHpa = nearestMetar.station.qnhHpa;
        obsWindKmh = nearestMetar.station.windSpeedKmh;
        obsWindGustKmh = nearestMetar.station.windGustKmh;
        obsWindDirDeg = nearestMetar.station.windDirectionDeg;
        obsBlendAlpha = 0.9;
      }
    }

    if (obsTempC === null || !Number.isFinite(obsTempC)) {
      return staleBundle;
    }

    const boundedObsTemp = Math.max(
      -55,
      Math.min(
        55,
        Math.max(
          baseCur.temperature - 15,
          Math.min(baseCur.temperature + 15, obsTempC)
        )
      )
    );
    const updatedTemp = Number(
      (
        obsBlendAlpha * boundedObsTemp +
        (1 - obsBlendAlpha) * baseCur.temperature
      ).toFixed(1)
    );
    const tempDelta = updatedTemp - baseCur.temperature;
    const updatedApparent = Number(
      (baseCur.apparentTemperature + tempDelta).toFixed(1)
    );
    const updatedDew = Number(
      Math.min(
        updatedTemp,
        obsDewC !== null && Number.isFinite(obsDewC)
          ? obsDewC
          : baseCur.dewPoint + tempDelta * 0.5
      ).toFixed(1)
    );
    const updatedRh = Math.round(
      relativeHumidityFromDewPoint(updatedTemp, updatedDew)
    );
    const updatedWetBulb = Number(
      wetBulbStullC(updatedTemp, updatedRh).toFixed(1)
    );
    const updatedPress =
      obsPressHpa !== null &&
      Number.isFinite(obsPressHpa) &&
      obsPressHpa >= 870 &&
      obsPressHpa <= 1085
        ? Number(obsPressHpa.toFixed(1))
        : baseCur.pressure;
    const updatedWind =
      obsWindKmh !== null && Number.isFinite(obsWindKmh) && obsWindKmh >= 0
        ? Number((0.7 * obsWindKmh + 0.3 * baseCur.windSpeed).toFixed(1))
        : baseCur.windSpeed;
    const updatedGust = Math.max(
      updatedWind,
      obsWindGustKmh !== null && Number.isFinite(obsWindGustKmh)
        ? Number(obsWindGustKmh.toFixed(1))
        : 0,
      baseCur.windGusts
    );
    const updatedDir =
      obsWindDirDeg !== null && Number.isFinite(obsWindDirDeg)
        ? Math.round(((obsWindDirDeg % 360) + 360) % 360)
        : baseCur.windDirection;

    staleBundle.current = {
      ...baseCur,
      temperature: updatedTemp,
      apparentTemperature: updatedApparent,
      wetBulbC: updatedWetBulb,
      humidity: updatedRh,
      dewPoint: updatedDew,
      pressure: updatedPress,
      windSpeed: updatedWind,
      windGusts: updatedGust,
      windDirection: updatedDir,
      beaufort: windKmhToBeaufort(updatedWind)
    };
    if (staleBundle.hourly.length > 0) {
      staleBundle.hourly = [
        {
          ...staleBundle.hourly[0],
          temperature: updatedTemp,
          apparentTemperature: updatedApparent,
          wetBulbC: updatedWetBulb,
          humidity: updatedRh,
          dewPoint: updatedDew,
          pressure: updatedPress,
          windSpeed: updatedWind,
          windGusts: updatedGust,
          windDirection: updatedDir
        },
        ...staleBundle.hourly.slice(1)
      ];
    }
    if (staleBundle.daily.length > 0) {
      const d0 = staleBundle.daily[0];
      staleBundle.daily = [
        {
          ...d0,
          tempMax: Math.max(d0.tempMax, updatedTemp),
          tempMin: Math.min(d0.tempMin, updatedTemp),
          windSpeedMax: Math.max(d0.windSpeedMax, Math.round(updatedWind))
        },
        ...staleBundle.daily.slice(1)
      ];
    }
    return staleBundle;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let fJson: any = null;
  if (useFreshForecastCube && synopticCube?.forecast.fresh) {
    fJson = synopticCube.forecast.fresh;
    forecastFromSynopticCube = true;
  } else if (forecastRes && forecastRes.ok) {
    const parsedFJson = await forecastRes.json().catch(() => null);
    if (
      parsedFJson &&
      Array.isArray(parsedFJson?.hourly?.time) &&
      parsedFJson.hourly.time.length > 0
    ) {
      fJson = parsedFJson;
      stageSynopticStreamWrite(
        synopticLocIdentity,
        "forecast",
        fJson,
        stageSaveNowMs
      );
    } else if (synopticCube?.forecast.stale) {
      fJson = synopticCube.forecast.stale;
      forecastFromSynopticCube = true;
      forecastUsedStaleSynoptic = true;
    } else {
      const staleBundle = resolveStaleWeatherFallback(
        resolvedProvinceCode,
        location,
        key,
        "Ana model verisi eksik veya kesik alındı",
        Date.now(),
        {
          elevationM: resolvedQueryElevationM,
          isCanonicalBursaCenter
        }
      );
      if (staleBundle) return enrichStaleFallbackWithLiveSurface(staleBundle);
      throw new Error("Open-Meteo forecast payload invalid");
    }
  } else if (synopticCube?.forecast.stale) {
    fJson = synopticCube.forecast.stale;
    forecastFromSynopticCube = true;
    forecastUsedStaleSynoptic = true;
  } else {
    const failReason = forecastRes
      ? `Ana model servisi HTTP ${forecastRes.status} yanıtı verdi`
      : "Ana model servisine bağlantı kurulamadı";
    const staleBundle = resolveStaleWeatherFallback(
      resolvedProvinceCode,
      location,
      key,
      failReason,
      Date.now(),
      {
        elevationM: resolvedQueryElevationM,
        isCanonicalBursaCenter
      }
    );
    if (staleBundle) return enrichStaleFallbackWithLiveSurface(staleBundle);
    throw new Error(
      forecastRes
        ? `Open-Meteo forecast HTTP ${forecastRes.status}`
        : "Open-Meteo forecast unreachable"
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let hJson: any = null;
  if (useFreshHybridCube && synopticCube?.hybrid.fresh) {
    hJson = synopticCube.hybrid.fresh;
  } else {
    const parsedHJson =
      hybridRes && hybridRes.ok
        ? await hybridRes.json().catch(() => null)
        : null;
    if (parsedHJson && isValidSynopticPayload("hybrid", parsedHJson)) {
      hJson = parsedHJson;
      stageSynopticStreamWrite(
        synopticLocIdentity,
        "hybrid",
        hJson,
        stageSaveNowMs
      );
    } else if (synopticCube?.hybrid.stale) {
      hJson = synopticCube.hybrid.stale;
      hybridUsedStaleSynoptic = true;
    } else {
      hJson = parsedHJson;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let eJson: any = null;
  if (useFreshEnsembleCube && synopticCube?.ensemble.fresh) {
    eJson = synopticCube.ensemble.fresh;
  } else {
    const parsedEJson =
      ensRes && ensRes.ok ? await ensRes.json().catch(() => null) : null;
    if (parsedEJson && isValidSynopticPayload("ensemble", parsedEJson)) {
      eJson = parsedEJson;
      stageSynopticStreamWrite(
        synopticLocIdentity,
        "ensemble",
        eJson,
        stageSaveNowMs
      );
    } else if (synopticCube?.ensemble.stale) {
      eJson = synopticCube.ensemble.stale;
    } else {
      eJson = parsedEJson;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let aJson: any = null;
  if (useFreshAqiCube && synopticCube?.aqi.fresh) {
    aJson = synopticCube.aqi.fresh;
  } else {
    const parsedAJson =
      aqiRes && aqiRes.ok ? await aqiRes.json().catch(() => null) : null;
    if (parsedAJson && isValidSynopticPayload("aqi", parsedAJson)) {
      aJson = parsedAJson;
      stageSynopticStreamWrite(
        synopticLocIdentity,
        "aqi",
        aJson,
        stageSaveNowMs
      );
    } else if (synopticCube?.aqi.stale) {
      aJson = synopticCube.aqi.stale;
    } else {
      aJson = parsedAJson;
    }
  }

  const rawCurFromForecast = fJson.current ?? {};
  const hourlyRaw = fJson.hourly ?? {};
  let dailyRaw = fJson.daily ?? {};
  const min15Raw = fJson.minutely_15 ?? null;
  const times: string[] = hourlyRaw.time ?? [];
  const utcOffsetSeconds = Number(fJson.utc_offset_seconds ?? 0);
  const resolvedTimezone = String(fJson.timezone ?? location.timezone ?? "UTC");
  const effectiveForecastTz =
    resolvedTimezone === "UTC" && utcOffsetSeconds !== 0 ? undefined : resolvedTimezone;
  const tzResolver = createFastZonedTimeResolver(effectiveForecastTz, utcOffsetSeconds);
  const rawCityElevationM =
    [
      resolvedQueryElevationM,
      validFallbackCatalogElevM,
      location.elevation,
      fJson.elevation
    ].find((v): v is number => typeof v === "number" && Number.isFinite(v)) ?? 0;
  const cityElevationM = Math.max(0, Math.round(rawCityElevationM));
  const resolvedNationalTargetMeta =
    isNationalTrProvince && provinceSpec
      ? resolveProvinceTargetMetadata(provinceSpec, {
          lat: location.lat,
          lon: location.lon,
          elevationM: cityElevationM
        })
      : null;

  // Pre-resolve every local hourly timestamp to exact DST-aware UTC Date
  const timesUtcDates: Date[] = [];
  for (let idx = 0; idx < times.length; idx++) {
    const prevMs = idx > 0 ? timesUtcDates[idx - 1].getTime() : undefined;
    timesUtcDates.push(tzResolver.localIsoToUtcDate(times[idx], prevMs));
  }

  const hybridHourly = (hJson?.hourly ?? null) as Record<
    string,
    Array<number | null> | undefined
  > | null;
  const utcTimeIndex = new Map<string, number>();
  if (hybridHourly && Array.isArray(hJson?.hourly?.time)) {
    (hJson.hourly.time as string[]).forEach((t, idx) => {
      utcTimeIndex.set(t, idx);
    });
  }

  const ensIndex = buildEnsembleIndex(eJson);

  const rawCurTimeRaw =
    typeof rawCurFromForecast.time === "string"
      ? rawCurFromForecast.time.trim()
      : "";
  const nowRefForStartMs = Date.now();
  const liveLocalIsoMinute =
    tzResolver.epochMsToLocalParts(nowRefForStartMs).isoMinute;
  const curTimeRaw = forecastFromSynopticCube
    ? liveLocalIsoMinute
    : rawCurTimeRaw;
  const curTimeStr =
    curTimeRaw.length > 0 ? curTimeRaw : liveLocalIsoMinute;
  const startIdx = resolveDstSafeStartHourIndex({
    times,
    timesUtcMs: timesUtcDates.map((d) => d.getTime()),
    curTimeRaw,
    utcOffsetSeconds,
    tzResolver,
    nowEpochMs: nowRefForStartMs
  });

  const cur =
    forecastFromSynopticCube &&
    rawCurTimeRaw.slice(0, 13) !== String(times[startIdx] ?? "").slice(0, 13)
      ? {
          ...rawCurFromForecast,
          time: curTimeStr,
          temperature_2m:
            hourlyRaw.temperature_2m?.[startIdx] ??
            rawCurFromForecast.temperature_2m,
          apparent_temperature:
            hourlyRaw.apparent_temperature?.[startIdx] ??
            rawCurFromForecast.apparent_temperature,
          relative_humidity_2m:
            hourlyRaw.relative_humidity_2m?.[startIdx] ??
            rawCurFromForecast.relative_humidity_2m,
          dew_point_2m:
            hourlyRaw.dew_point_2m?.[startIdx] ??
            rawCurFromForecast.dew_point_2m,
          pressure_msl:
            hourlyRaw.pressure_msl?.[startIdx] ??
            rawCurFromForecast.pressure_msl,
          cloud_cover:
            hourlyRaw.cloud_cover?.[startIdx] ??
            rawCurFromForecast.cloud_cover,
          wind_speed_10m:
            hourlyRaw.wind_speed_10m?.[startIdx] ??
            rawCurFromForecast.wind_speed_10m,
          wind_gusts_10m:
            hourlyRaw.wind_gusts_10m?.[startIdx] ??
            rawCurFromForecast.wind_gusts_10m,
          wind_direction_10m:
            hourlyRaw.wind_direction_10m?.[startIdx] ??
            rawCurFromForecast.wind_direction_10m,
          precipitation:
            hourlyRaw.precipitation?.[startIdx] ??
            rawCurFromForecast.precipitation,
          rain: hourlyRaw.rain?.[startIdx] ?? rawCurFromForecast.rain,
          snowfall:
            hourlyRaw.snowfall?.[startIdx] ?? rawCurFromForecast.snowfall,
          weather_code:
            hourlyRaw.weather_code?.[startIdx] ??
            rawCurFromForecast.weather_code,
          is_day: undefined
        }
      : rawCurFromForecast;

  const originTodayYmd = String(times[startIdx] ?? curTimeStr).slice(0, 10);

  if (
    forecastFromSynopticCube &&
    Array.isArray(dailyRaw?.time) &&
    dailyRaw.time.length > 1 &&
    String(dailyRaw.time[0]) < originTodayYmd
  ) {
    const dayShiftIdx = (dailyRaw.time as string[]).findIndex(
      (d) => String(d) >= originTodayYmd
    );
    if (dayShiftIdx > 0) {
      const shiftedDaily: Record<string, unknown> = {};
      for (const [dKey, dVal] of Object.entries(dailyRaw)) {
        shiftedDaily[dKey] = Array.isArray(dVal)
          ? dVal.slice(dayShiftIdx)
          : dVal;
      }
      dailyRaw = shiftedDaily;
    }
  }

  // Sub-hourly exact timestamp fraction [0..1]
  const parsedCurMinutes = Number(curTimeStr.slice(14, 16));
  const subHourFrac = Number.isFinite(parsedCurMinutes)
    ? Math.max(0, Math.min(1, parsedCurMinutes / 60))
    : 0;

  const buildCanonicalBursaSoundingAtIndex = (idx: number): SoundingLevel[] => {
    const sfcTemp = Number(hourlyRaw.temperature_2m?.[idx] ?? cur.temperature_2m ?? 15);
    const sfcRh = Number(hourlyRaw.relative_humidity_2m?.[idx] ?? cur.relative_humidity_2m ?? 60);
    return CANONICAL_BURSA_PRESSURE_LEVEL_META_7.map(({ hpa, stdAltM }) => {
      const rawT = hourlyRaw[`temperature_${hpa}hPa`]?.[idx];
      const rawRh = hourlyRaw[`relative_humidity_${hpa}hPa`]?.[idx];
      const rawWs = hourlyRaw[`wind_speed_${hpa}hPa`]?.[idx];
      const rawWd = hourlyRaw[`wind_direction_${hpa}hPa`]?.[idx];
      const rawGph = hourlyRaw[`geopotential_height_${hpa}hPa`]?.[idx];

      const altitudeM =
        typeof rawGph === "number" && Number.isFinite(rawGph)
          ? Math.round(rawGph)
          : stdAltM;

      const fallbackT = sfcTemp - (altitudeM / 1000) * 6.5;
      const temp = typeof rawT === "number" && Number.isFinite(rawT) ? rawT : fallbackT;
      const rh =
        typeof rawRh === "number" && Number.isFinite(rawRh)
          ? Math.max(1, Math.min(100, rawRh))
          : Math.max(15, sfcRh - altitudeM / 220);
      const dp = dewPointMagnus(temp, rh);

      return {
        pressure: hpa,
        altitudeM,
        temperature: Number(temp.toFixed(1)),
        dewPoint: Number(dp.toFixed(1)),
        humidity: Math.round(rh),
        windSpeedKt:
          typeof rawWs === "number" && Number.isFinite(rawWs)
            ? Math.round(rawWs * 0.539957)
            : 0,
        windDirection:
          typeof rawWd === "number" && Number.isFinite(rawWd) ? Math.round(rawWd) : 0
      };
    });
  };

  const buildSoundingAtIndex = (
    idx: number,
    calibratedSurface?: {
      surfaceTempC?: number | null;
      surfaceHumidityPct?: number | null;
      surfaceDewPointC?: number | null;
      mslPressureHpa?: number | null;
      surfaceWindSpeedKmh?: number | null;
      surfaceWindDirectionDeg?: number | null;
      temp700C?: number | null;
      wind700SpeedKmh?: number | null;
      wind700DirDeg?: number | null;
    }
  ): SoundingLevel[] => {
    if (isCanonicalBursaCenter) {
      return buildCanonicalBursaSoundingAtIndex(idx);
    }
    return buildElevationAwareSounding11p({
      hourlyRaw,
      hourIndex: idx,
      cityElevationM,
      ...calibratedSurface
    });
  };

  const initialSounding = buildSoundingAtIndex(startIdx);
  const envLapseRateCPerM = isCanonicalBursaCenter
    ? computeEnvironmentalLapseRateCPerM(initialSounding)
    : resolveEffectiveEnvGradientCPerM(
        initialSounding,
        Number(hourlyRaw.temperature_2m?.[startIdx] ?? cur.temperature_2m ?? 15),
        cityElevationM
      );

  const startHourUtcMs = timesUtcDates[startIdx]
    ? timesUtcDates[startIdx].getTime()
    : Date.now();
  const exactNowUtcMs = startHourUtcMs + subHourFrac * 3600_000;

  const startLocalHour = Number(times[startIdx]?.slice(11, 13) ?? 12);
  const startSolarElevationDeg = computeSolarElevationDeg(
    location.lat,
    location.lon,
    new Date(exactNowUtcMs)
  );
  const startIsNight = startSolarElevationDeg < -3;
  const startCloudPct = Number(hourlyRaw.cloud_cover?.[startIdx] ?? cur.cloud_cover ?? 35);
  const startWindDir = Number(hourlyRaw.wind_direction_10m?.[startIdx] ?? cur.wind_direction_10m ?? 0);
  const startWindKmh = Number(hourlyRaw.wind_speed_10m?.[startIdx] ?? cur.wind_speed_10m ?? 8);

  const snd700 = initialSounding.find(
    (l) => Math.abs(l.pressure - 700) <= 2 && !(l as { isSurface?: boolean }).isSurface
  );
  const snd850 = initialSounding.find(
    (l) => Math.abs(l.pressure - 850) <= 2 && !(l as { isSurface?: boolean }).isSurface
  );

  // Record fresh QC-passed Bursa District observations into isolated `.data/bursa-tr16/district-stations-ledger.json`
  if (isBursaDistrictMode && bursaMesh && bursaMesh.acceptedCount > 0) {
    const distLedgerPts: BursaDistrictLedgerStationInput[] = [];
    for (const s of bursaMesh.stations) {
      if (s.qcWeight <= 0 || s.station.tier > 2 || s.tempC === null || !Number.isFinite(s.tempC)) {
        continue;
      }
      const obsMs = Date.parse(s.observedAtIso);
      const safeMs = Number.isFinite(obsMs) ? obsMs : exactNowUtcMs;
      const roundedMs = Math.round(safeMs / 3600_000) * 3600_000;
      const uKey = new Date(roundedMs).toISOString().slice(0, 16);
      const rateMmHr =
        s.precip10MinMm !== null
          ? s.precip10MinMm * 6
          : s.precip1HrMm !== null
            ? s.precip1HrMm
            : s.isPrecipitating
              ? 0.4
              : 0;
      distLedgerPts.push({
        stationId: s.station.icaoId ?? s.station.id,
        utcHourKey: uKey,
        observedAtMs: safeMs,
        lat: s.station.lat,
        lon: s.station.lon,
        elevationM: s.station.elevationM,
        tempC: s.tempC,
        dewPointC: s.dewPointC,
        pressureMslHpa: s.pressureMslHpa,
        windSpeedKmh: s.windSpeedKt !== null ? Number((s.windSpeedKt * 1.852).toFixed(1)) : null,
        windDirDeg: s.windDirDeg,
        precipMmHr: Number(Math.max(0, rateMmHr).toFixed(2)),
        hasPrecip: Boolean(s.isPrecipitating || rateMmHr >= 0.1)
      });
    }
    if (distLedgerPts.length > 0) {
      recordBursaDistrictStationObservationsToLedger(distLedgerPts, exactNowUtcMs);
    }
  }

  // Record fresh QC-passed 80-province MGM observations into isolated `.data/provinces/TR-XX/ledger.json`
  if (nationalProvinceCode && nationalMgmMesh && nationalMgmMesh.acceptedCount > 0) {
    const ledgerPts: LedgerStationPoint[] = [];
    for (const obs of nationalMgmMesh.stations) {
      if (obs.qcWeight <= 0 || obs.tempC === null || !Number.isFinite(obs.tempC)) continue;
      if (obs.station.provinceCode !== nationalProvinceCode) continue;
      const obsMs = Date.parse(obs.observedAtIso);
      const safeMs = Number.isFinite(obsMs) ? obsMs : exactNowUtcMs;
      const hourUtcKey = new Date(Math.floor(safeMs / 3600_000) * 3600_000)
        .toISOString()
        .slice(0, 13) + ":00";
      const stId =
        obs.station.sondurumIstNo > 0
          ? `MGM_${obs.station.sondurumIstNo}`
          : `MGM_${obs.station.merkezId}`;
      const rhVal =
        obs.relHumidityPct !== null && Number.isFinite(obs.relHumidityPct)
          ? obs.relHumidityPct
          : 65;
      const dewVal =
        obs.dewPointC !== null && Number.isFinite(obs.dewPointC)
          ? obs.dewPointC
          : dewPointMagnus(obs.tempC, rhVal);
      const pHr =
        obs.precip1HrMm ?? (obs.precip10MinMm !== null ? obs.precip10MinMm * 6 : 0);
      ledgerPts.push({
        stationId: stId,
        utcHourKey: hourUtcKey,
        observedAtMs: safeMs,
        lat: obs.station.lat,
        lon: obs.station.lon,
        elevationM: obs.station.elevationM,
        tempC: obs.tempC,
        dewPointC: Number.isFinite(dewVal) ? Number(dewVal.toFixed(1)) : null,
        pressureMslHpa: obs.pressureMslHpa,
        windSpeedKmh:
          obs.windSpeedKt !== null && Number.isFinite(obs.windSpeedKt)
            ? Number((obs.windSpeedKt * 1.852).toFixed(1))
            : null,
        windDirDeg: obs.windDirDeg,
        precipMmHr: Math.max(0, Number((pHr ?? 0).toFixed(2))),
        hasPrecip: obs.isPrecipitating || (pHr ?? 0) >= 0.1
      });
    }
    if (ledgerPts.length > 0) {
      recordProvinceStationObservationsToLedger(nationalProvinceCode, ledgerPts);
    }
  }

  // Build live 80-province station observations + live water body temperatures + live snowpack
  const liveWaterTempsByBodyId: Record<string, number | null> =
    isNationalTrProvince && provinceSpec
      ? resolveLiveWaterTempsForProvince(provinceSpec, nationalMgmMesh)
      : {};
  const primaryWaterBody =
    isNationalTrProvince && provinceSpec && provinceSpec.waterBodies.length > 0
      ? provinceSpec.waterBodies[0]
      : null;
  const cleanLiveWaterTempsByIdC: Record<string, number> = {};
  for (const [wbId, wVal] of Object.entries(liveWaterTempsByBodyId)) {
    if (wVal !== null && Number.isFinite(wVal)) {
      cleanLiveWaterTempsByIdC[wbId] = wVal;
    }
  }
  const primaryLiveWaterTempC: number | null = primaryWaterBody
    ? (liveWaterTempsByBodyId[primaryWaterBody.id] ?? nationalMgmMesh?.nearestWaterTempC ?? null)
    : null;

  const liveNationalStationObs: ProvinceLiveStationObs[] = (() => {
    if (!nationalProvinceCode || !provinceSpec) return [];
    const out: ProvinceLiveStationObs[] = [];
    const seenIds = new Set<string>();
    if (nationalMgmMesh) {
      for (const qObs of nationalMgmMesh.stations) {
        if (qObs.qcWeight <= 0 || qObs.station.provinceCode !== nationalProvinceCode) continue;
        const adapted = adaptNationalQcObservationToLiveObs(qObs);
        seenIds.add(String(adapted.stationId));
        out.push(adapted);
      }
    }
    for (const net of metarNetwork) {
      const latest = net.history[net.history.length - 1];
      if (!latest || latest.temp === null || latest.temp === undefined) continue;
      const icao = net.station.icaoId.toUpperCase();
      if (!provinceSpec.icaoWhitelist.includes(icao)) continue;
      if (seenIds.has(icao)) continue;
      const ov = provinceSpec.stationOverrides[icao];
      const mLat = ov?.lat ?? (typeof latest.lat === "number" ? latest.lat : provinceSpec.primaryCenter.lat);
      const mLon = ov?.lon ?? (typeof latest.lon === "number" ? latest.lon : provinceSpec.primaryCenter.lon);
      out.push({
        stationId: icao,
        icaoId: icao,
        provinceCode: nationalProvinceCode,
        name: net.station.stationName,
        lat: mLat,
        lon: mLon,
        elevationM: ov?.demElevationM ?? net.station.elevationM,
        tempC: latest.temp,
        dewPointC: latest.dewp ?? null,
        relHumidityPct:
          latest.dewp !== null && latest.dewp !== undefined
            ? relativeHumidityFromDewPoint(latest.temp, latest.dewp)
            : null,
        pressureMslHpa: latest.altim ?? null,
        windSpeedKmh:
          latest.wspd !== null && latest.wspd !== undefined
            ? Number((latest.wspd * 1.852).toFixed(1))
            : null,
        windGustKmh:
          latest.wgst !== null && latest.wgst !== undefined
            ? Number((latest.wgst * 1.852).toFixed(1))
            : null,
        windDirDeg: typeof latest.wdir === "number" && Number.isFinite(latest.wdir) ? latest.wdir : null,
        precip1hMm: null,
        isPrecipitating: Boolean(
          net.station.wxFlags?.hasPrecip || net.station.wxFlags?.hasSnow
        ),
        ageMinutes: net.station.ageMinutes,
        qcWeight: 1.0,
        tier: 1,
        subBasinId: ov?.subBasinId,
        urbanFraction: ov?.urbanFraction,
        coldPoolSusceptibility: ov?.coldPoolSusceptibility
      });
    }
    return out;
  })();

  const mgmLiveSnowpackCm: number | null = (() => {
    if (!isNationalTrProvince || liveNationalStationObs.length === 0) return null;
    let bestSnow: number | null = null;
    let bestScore = Infinity;
    for (const s of liveNationalStationObs) {
      if (s.snowDepthCm === null || s.snowDepthCm === undefined || !Number.isFinite(s.snowDepthCm)) {
        continue;
      }
      const dKm = metarHaversineKm(location.lat, location.lon, s.lat, s.lon);
      const dElev = Math.abs(cityElevationM - s.elevationM);
      if (dKm <= 38 && dElev <= 420) {
        const score = dKm + dElev * 0.06;
        if (score < bestScore) {
          bestScore = score;
          bestSnow = Math.max(0, Number(s.snowDepthCm.toFixed(1)));
        }
      }
    }
    return bestSnow;
  })();

  const uses700UpperRef = Boolean(
    provinceSpec &&
      shouldUse700UpperRef(
        provinceSpec.inversionAndWedgeSpec.deltaPressureTopHpa,
        cityElevationM
      )
  );
  const upperBarometricLevel = uses700UpperRef ? snd700 ?? snd850 : snd850 ?? snd700;

  const nationalVerticalProfile =
    isNationalTrProvince && provinceSpec
      ? computeProvinceLiveVerticalProfile({
          spec: provinceSpec,
          stations: liveNationalStationObs,
          wind850DirDeg: upperBarometricLevel?.windDirection ?? startWindDir,
          wind850SpeedKmh: (upperBarometricLevel?.windSpeedKt ?? 12) * 1.852,
          wind10mDirDeg: startWindDir,
          wind10mSpeedKmh: startWindKmh,
          cloudCoverPct: startCloudPct,
          isNight: startIsNight,
          hasSnowpack: (mgmLiveSnowpackCm ?? 0) >=
            provinceSpec.inversionAndWedgeSpec.snowAlbedoFeedback.snowDepthTriggerCm
        })
      : null;

  const effectiveLapseCPerM =
    bursaMesh && bursaMesh.verticalProfile.isDirectlyMeasured
      ? bursaMesh.verticalProfile.lapseRateCPerKm / 1000
      : nationalVerticalProfile && nationalVerticalProfile.isDirectlyMeasured
        ? nationalVerticalProfile.lapseRateCPerKm / 1000
        : envLapseRateCPerM;

  // Strictly province- & Bursa-district-sharded ledger key & 72h station history
  const ledgerLocKey = isCanonicalBursaCenter
    ? makeLedgerLocationKey(location.lat, location.lon, {
        provinceCode: resolvedProvinceCode,
        elevationM: cityElevationM
      })
    : makeLedgerLocationKey(location.lat, location.lon, {
        provinceCode: resolvedProvinceCode,
        elevationM: cityElevationM,
        locationId: location.id,
        district: location.district ?? bursaDistrictProfile?.districtKey,
        ...(isBursaDistrictMode ? { isBursaDistrict: true } : {})
      });

  const activeBursaDistrictBarrierGroup = isBursaDistrictMode
    ? (reconciledBursaDistrict?.targetPointSpec.barrierGroup ?? bursaDistrictProfile?.barrierGroup)
    : undefined;

  const ledgerStationHistory: ProvinceScopedLedgerStationPoint[] | undefined =
    isCanonicalBursaCenter
      ? getStationHistoryFromLedger(undefined, 72, exactNowUtcMs).map((pt) => ({
          ...pt,
          stationProvinceCode: "TR-16"
        }))
      : isBursaDistrictMode
        ? getBursaDistrictStationHistoryFromLedger(undefined, 72, exactNowUtcMs).map((pt) => {
            const matchedMeshSt = bursaMesh?.stations.find(
              (s) => (s.station.icaoId ?? s.station.id) === pt.stationId || s.station.id === pt.stationId
            )?.station;
            const inferredBasin = matchedMeshSt
              ? inferBursaStationSubBasin(matchedMeshSt)
              : resolveBursaDistrictProfile({
                  lat: pt.lat,
                  lon: pt.lon,
                  elevation: pt.elevationM
                }).subBasin;
            return {
              ...pt,
              stationProvinceCode: "TR-16",
              barrierGroup: matchedMeshSt?.barrierGroup,
              subBasinId: inferredBasin
            };
          })
        : nationalProvinceCode
          ? getProvinceStationHistoryFromLedger(nationalProvinceCode, 72, exactNowUtcMs).map(
              (pt) => {
                const ov = resolveSpecStationOverride(provinceSpec?.stationOverrides, pt.stationId);
                return {
                  ...pt,
                  elevationM: ov?.demElevationM ?? pt.elevationM,
                  stationProvinceCode: nationalProvinceCode,
                  subBasinId: ov?.subBasinId
                };
              }
            )
          : undefined;

  const kalmanNetwork: KalmanMetarNetworkStation[] = isCanonicalBursaCenter
    ? metarNetwork
    : metarNetwork.map((net) => {
        if (isNationalTrProvince && provinceSpec) {
          const ov = resolveSpecStationOverride(provinceSpec.stationOverrides, net.station.icaoId);
          if (ov) {
            return {
              ...net,
              subBasinId: ov.subBasinId,
              station: {
                ...net.station,
                elevationM: ov.demElevationM ?? net.station.elevationM,
                subBasinId: ov.subBasinId
              }
            };
          }
          return net;
        }
        if (isBursaDistrictMode && net.station.icaoId.trim().toUpperCase() === "LTBR") {
          const ltbrBarrier =
            bursaDistrictProfile?.subBasin === "EAST_YENISEHIR_INEGOL"
              ? activeBursaDistrictBarrierGroup
              : "YENISEHIR_BASIN";
          return {
            ...net,
            barrierGroup: ltbrBarrier,
            subBasinId: "EAST_YENISEHIR_INEGOL",
            station: {
              ...net.station,
              barrierGroup: ltbrBarrier,
              subBasinId: "EAST_YENISEHIR_INEGOL"
            }
          };
        }
        return net;
      });

  const mos = trainKalmanMos({
    network: kalmanNetwork,
    cityElevationM,
    cityLat: location.lat,
    cityLon: location.lon,
    envLapseRateCPerM: effectiveLapseCPerM,
    modelHourlyUtc: hybridHourly,
    utcTimeIndex,
    nowUtcMs: exactNowUtcMs,
    utcOffsetSeconds,
    timezone: effectiveForecastTz,
    ensembleMembers: ensIndex.memberCount,
    ledgerStationHistory,
    provinceCode: resolvedProvinceCode,
    targetBarrierGroup: activeBursaDistrictBarrierGroup,
    targetSubBasinId: resolvedNationalTargetMeta?.subBasinId,
    barrierCouplingMatrix: provinceSpec?.barrierCouplingMatrix,
    kalmanTempBiasCapC: provinceSpec?.qcAndMosBounds?.kalmanTempBiasCapC,
    coldBasinAirportIcaos: provinceSpec?.urbanHeatIsland?.coldBasinAirportIcaos,
    isCanonicalBursaCenter
  });

  const liveBursaSurface =
    bursaMesh && bursaMesh.acceptedCount > 0
      ? interpolateTopographicSurface(
          reconciledBursaDistrict
            ? {
                ...reconciledBursaDistrict.targetPointSpec,
                lat: location.lat,
                lon: location.lon,
                elevationM: cityElevationM
              }
            : { lat: location.lat, lon: location.lon, elevationM: cityElevationM },
          bursaMesh.stations,
          bursaMesh.verticalProfile,
          {
            isNight: startIsNight,
            localHour: startLocalHour,
            cloudCoverPct: startCloudPct,
            ambientWindDirDeg: startWindDir,
            ambientWindSpeedKt: startWindKmh * 0.539957
          }
        )
      : null;

  // Respect `excludeFromCenterHeadline` when target is the provincial center and non-excluded center stations are live
  const surfaceStationsForTarget: ProvinceLiveStationObs[] = (() => {
    if (!isNationalTrProvince || !provinceSpec || liveNationalStationObs.length === 0) {
      return liveNationalStationObs;
    }
    const distToPrimaryKm = metarHaversineKm(
      location.lat,
      location.lon,
      provinceSpec.primaryCenter.lat,
      provinceSpec.primaryCenter.lon
    );
    const elevDiffPrimaryM = Math.abs(
      cityElevationM - provinceSpec.primaryCenter.demVerifiedElevationM
    );
    if (distToPrimaryKm <= 9.0 && elevDiffPrimaryM <= 180) {
      const nonExcluded = liveNationalStationObs.filter((s) => {
        const ov =
          provinceSpec.stationOverrides[String(s.stationId)] ??
          (s.icaoId ? provinceSpec.stationOverrides[s.icaoId] : undefined);
        return !ov?.excludeFromCenterHeadline;
      });
      if (nonExcluded.length > 0) {
        return nonExcluded;
      }
      if (!startIsNight) {
        return liveNationalStationObs.filter((s) => {
          const ov =
            provinceSpec.stationOverrides[String(s.stationId)] ??
            (s.icaoId ? provinceSpec.stationOverrides[s.icaoId] : undefined);
          return !(ov?.excludeFromCenterHeadline && (ov.coldPoolSusceptibility ?? 0) >= 0.72);
        });
      }
    }
    return liveNationalStationObs;
  })();

  const startMonth1To12 = new Date(exactNowUtcMs).getUTCMonth() + 1;
  const liveNationalSurface =
    isNationalTrProvince && provinceSpec && surfaceStationsForTarget.length > 0
      ? solveProvinceTopographicSurface({
          spec: provinceSpec,
          target: {
            lat: location.lat,
            lon: location.lon,
            elevationM: cityElevationM
          },
          stations: surfaceStationsForTarget,
          drivers: {
            localHour: startLocalHour,
            month: startMonth1To12,
            isNight: startIsNight,
            cloudCoverPct: startCloudPct,
            wind10mDirDeg: startWindDir,
            wind10mSpeedKmh: startWindKmh,
            wind850DirDeg: snd850?.windDirection ?? upperBarometricLevel?.windDirection ?? startWindDir,
            wind850SpeedKmh: ((snd850 ?? upperBarometricLevel)?.windSpeedKt ?? 12) * 1.852,
            wind700DirDeg: snd700?.windDirection ?? null,
            wind700SpeedKmh: snd700 ? snd700.windSpeedKt * 1.852 : null,
            temp850C: snd850?.temperature ?? null,
            temp700C: snd700?.temperature ?? null,
            hasSnowpack:
              (mgmLiveSnowpackCm ?? 0) >=
              provinceSpec.inversionAndWedgeSpec.snowAlbedoFeedback.snowDepthTriggerCm,
            liveWaterTempsByIdC: cleanLiveWaterTempsByIdC
          },
          verticalProfile: nationalVerticalProfile ?? undefined
        })
      : null;

  if (bursaMesh && liveBursaSurface) {
    const mappedBursaStations = mapBursaDistrictMeshToMetarObservations(
      bursaMesh,
      location.lat,
      location.lon,
      Boolean(isBursaDistrictMode && bursaDistrictProfile?.subBasin === "EAST_YENISEHIR_INEGOL")
    );
    if (mappedBursaStations.length > 0) {
      mos.anchor = {
        active: true,
        tempObsCityC: liveBursaSurface.tempC,
        dewObsCityC: liveBursaSurface.dewPointC,
        pressObsHpa: liveBursaSurface.pressureMslHpa ?? mos.anchor.pressObsHpa,
        windObsKmh:
          liveBursaSurface.windSpeedKt !== null
            ? Number((liveBursaSurface.windSpeedKt * 1.852).toFixed(1))
            : mos.anchor.windObsKmh,
        tempKalmanGain: bursaMesh.tier1OnlineCount > 0 ? 0.94 : 0.80,
        pressKalmanGain: 0.88,
        windKalmanGain: 0.64,
        wxFlags: mappedBursaStations[0].wxFlags ?? mos.anchor.wxFlags,
        primaryStationAgeMin: mappedBursaStations[0].ageMinutes,
        primaryStationDistKm: mappedBursaStations[0].distanceKm
      };
      if (bursaMesh.tier1OnlineCount > 0) {
        mos.report.mode = "live-mgm-mesh";
      }
      mos.report.station = mappedBursaStations[0];
      mos.report.stations = mappedBursaStations;
      mos.summary.active = true;
      mos.summary.stationCount = mappedBursaStations.length;
      mos.summary.stationIds = mappedBursaStations.slice(0, 4).map((s) => s.icaoId);
      mos.summary.envLapseRateCPerKm = Number((effectiveLapseCPerM * 1000).toFixed(2));
      mos.summary.nowcastKalmanGain = mos.anchor.tempKalmanGain;
    }
  } else if (isNationalTrProvince && nationalMgmMesh && liveNationalSurface) {
    const mappedNationalStations = mapNationalMeshToMetarObservations(
      nationalMgmMesh,
      location.lat,
      location.lon
    );
    const existingWhitelistedMetars = (mos.report.stations ?? []).filter(
      (st) => provinceSpec?.icaoWhitelist.includes(st.icaoId.toUpperCase()) ?? false
    );
    const combinedProvinceStations = [
      ...mappedNationalStations,
      ...existingWhitelistedMetars
    ].sort((a, b) => a.distanceKm - b.distanceKm);

    if (combinedProvinceStations.length > 0) {
      const tier1NationalCount = nationalMgmMesh.stations.filter(
        (s) => s.qcWeight > 0 && s.tier === 1
      ).length;
      mos.anchor = {
        active: true,
        tempObsCityC: liveNationalSurface.tempC,
        dewObsCityC: liveNationalSurface.dewPointC ?? mos.anchor.dewObsCityC,
        pressObsHpa: liveNationalSurface.pressureMslHpa ?? mos.anchor.pressObsHpa,
        windObsKmh: liveNationalSurface.windSpeedKmh ?? mos.anchor.windObsKmh,
        tempKalmanGain: tier1NationalCount > 0 ? 0.92 : 0.78,
        pressKalmanGain: 0.86,
        windKalmanGain: 0.62,
        wxFlags: combinedProvinceStations[0].wxFlags ?? mos.anchor.wxFlags,
        primaryStationAgeMin: combinedProvinceStations[0].ageMinutes,
        primaryStationDistKm: combinedProvinceStations[0].distanceKm
      };
      mos.report.mode = "live-mgm-mesh";
      mos.report.station = combinedProvinceStations[0];
      mos.report.stations = combinedProvinceStations;
      mos.summary.active = true;
      mos.summary.stationCount = combinedProvinceStations.length;
      mos.summary.stationIds = combinedProvinceStations.slice(0, 4).map((s) => s.icaoId);
      mos.summary.envLapseRateCPerKm = Number((effectiveLapseCPerM * 1000).toFixed(2));
      mos.summary.nowcastKalmanGain = mos.anchor.tempKalmanGain;
    }
  }

  // Stage 2: REAL-PHYSICS RADAR NOWCAST
  const steerFromDeg =
    snd700 && snd850 && snd700.windSpeedKt + snd850.windSpeedKt > 2
      ? blendWindDirectionDeg(
          {
            ecmwfIfs: snd700.windDirection,
            ecmwfAifs: snd850.windDirection,
            icon: null,
            ukmo: null,
            gfs: null
          },
          { ecmwfIfs: 0.6, ecmwfAifs: 0.4 },
          startWindDir
        )
      : snd700?.windDirection ?? snd850?.windDirection ?? startWindDir;
  const steerSpeedKt = Math.max(
    4,
    0.6 * (snd700?.windSpeedKt ?? 16) + 0.4 * (snd850?.windSpeedKt ?? 12)
  );
  const liveSurfT =
    liveBursaSurface?.tempC ??
    liveNationalSurface?.tempC ??
    mos.anchor.tempObsCityC ??
    Number(cur.temperature_2m ?? 14);
  const liveSurfTd =
    liveBursaSurface?.dewPointC ??
    liveNationalSurface?.dewPointC ??
    mos.anchor.dewObsCityC ??
    Number(cur.dew_point_2m ?? 8);
  const isNortherlyUpslopeNow = isBursaDomain
    ? ((snd850?.windDirection ?? startWindDir) >= 300 ||
        (snd850?.windDirection ?? startWindDir) <= 65) &&
      (snd850?.windSpeedKt ?? 0) >= 9 &&
      liveSurfT - liveSurfTd <= 7.5
    : Boolean(
        liveNationalSurface &&
          liveNationalSurface.barrierEffect.activeRegime === "UPSLOPE_OROGRAPHIC" &&
          liveSurfT - liveSurfTd <= 8.0
      );
  const activeGaugeCount = isBursaDomain
    ? (bursaMesh?.stations.filter(
        (s) => s.qcWeight > 0 && (s.precip10MinMm !== null || s.precip1HrMm !== null)
      ).length ?? 0)
    : (nationalMgmMesh?.stations.filter(
        (s) => s.qcWeight > 0 && (s.precip10MinMm !== null || s.precip1HrMm !== null)
      ).length ?? 0);

  const radarSteeringCtx = {
    steeringWindFromDeg: steerFromDeg,
    steeringWindSpeedKt: steerSpeedKt,
    surfaceTempC: liveSurfT,
    surfaceDewPointC: liveSurfTd,
    orographicUpslopeActive: isNortherlyUpslopeNow,
    liveGaugeRainMmHr:
      liveBursaSurface?.precipRateMmHr ??
      (liveNationalSurface?.isPrecipitatingNow ? liveNationalSurface.precip1hMm : null),
    liveGaugeCount: activeGaugeCount
  };
  const snd500 = initialSounding.find(
    (l) => Math.abs(l.pressure - 500) <= 10 && !(l as { isSurface?: boolean }).isSurface
  );
  const sfcForShear = initialSounding[0];
  const nowcastBulkShear06Kt =
    sfcForShear && snd500
      ? Math.hypot(
          -snd500.windSpeedKt * Math.sin((snd500.windDirection * Math.PI) / 180) -
            -sfcForShear.windSpeedKt * Math.sin((sfcForShear.windDirection * Math.PI) / 180),
          -snd500.windSpeedKt * Math.cos((snd500.windDirection * Math.PI) / 180) -
            -sfcForShear.windSpeedKt * Math.cos((sfcForShear.windDirection * Math.PI) / 180)
        )
      : 15;
  const midRhLevels = initialSounding.filter((l) => l.pressure <= 700 && l.pressure >= 500);
  const nowcastRh700_500 =
    midRhLevels.length > 0
      ? midRhLevels.reduce((acc, l) => acc + l.humidity, 0) / midRhLevels.length
      : 70;
  const nowcastCapeJkg =
    typeof hourlyRaw.cape?.[startIdx] === "number" && Number.isFinite(hourlyRaw.cape[startIdx])
      ? Math.max(0, Number(hourlyRaw.cape[startIdx]))
      : typeof cur.cape === "number" && Number.isFinite(cur.cape)
        ? Math.max(0, Number(cur.cape))
        : 120;
  const nowcastOmega700Ms =
    typeof hourlyRaw.vertical_velocity_700hPa?.[startIdx] === "number" &&
    Number.isFinite(hourlyRaw.vertical_velocity_700hPa[startIdx])
      ? Number(hourlyRaw.vertical_velocity_700hPa[startIdx])
      : 0;

  const bursa2dRadarBundle = isBursaDomain
    ? await fetchBursa2dRadarNowcast({
        lat: location.lat,
        lon: location.lon,
        steering: radarSteeringCtx,
        includeAll22Points: true,
        capeJkg: nowcastCapeJkg,
        bulkShear06Kt: nowcastBulkShear06Kt,
        rh700_500: nowcastRh700_500,
        omega700Ms: nowcastOmega700Ms
      })
    : null;
  const nonBursaRadarPatch: LocalRadarPatchResult | null = !isBursaDomain
    ? await fetchLocalRadarPatchForCoord({
        lat: location.lat,
        lon: location.lon,
        provinceCode: resolvedProvinceCode,
        steeringWindFromDeg: steerFromDeg,
        steeringWindSpeedKt: steerSpeedKt,
        surfaceTempC: liveSurfT,
        surfaceDewPointC: liveSurfTd,
        timeoutMs: 5000
      }).catch(() => null)
    : null;

  const radarNowcast: RadarNowcastResult = bursa2dRadarBundle
    ? bursa2dRadarBundle.targetNowcast
    : nonBursaRadarPatch && nonBursaRadarPatch.radarAvailable
      ? (() => {
          let hasPatchEcho = false;
          const cg = nonBursaRadarPatch.currGrid;
          for (let i = 0; i < cg.length; i++) {
            const v = cg[i];
            if (Number.isFinite(v) && v >= 6) {
              hasPatchEcho = true;
              break;
            }
          }
          if (!hasPatchEcho) {
            const steerKmh = Math.max(0, steerSpeedKt * 1.852);
            const gaugeRain = radarSteeringCtx.liveGaugeRainMmHr;
            const hasGaugeRescue =
              gaugeRain !== null &&
              gaugeRain !== undefined &&
              Number.isFinite(gaugeRain) &&
              gaugeRain >= 0.25;
            const steps5Min: RadarMinuteStep[] = [];
            for (let min = 0; min <= 180; min += 5) {
              const r =
                hasGaugeRescue && min <= 45
                  ? Number((gaugeRain! * Math.exp(-min / 35)).toFixed(2))
                  : 0;
              steps5Min.push({
                offsetMinutes: min,
                validAtIso: new Date(nonBursaRadarPatch.baseTimeMs + min * 60_000).toISOString(),
                estimatedDbz: 0,
                rainRateMmHr: r < 0.06 ? 0 : r,
                virgaSuppressed: false,
                confidence: Number(Math.max(0.2, 0.55 * Math.exp(-min / 150)).toFixed(2))
              });
            }
            const nowRain = steps5Min[0]?.rainRateMmHr ?? 0;
            const isRainingNow = nowRain >= 0.1;
            const firstDry = isRainingNow
              ? steps5Min.find((s, idx) => idx > 0 && s.rainRateMmHr < 0.08)
              : undefined;
            const rainCessationMinutes = firstDry ? firstDry.offsetMinutes : null;
            return {
              generatedAtIso: new Date(nonBursaRadarPatch.baseTimeMs).toISOString(),
              radarAvailable: true,
              currentDbzOverTarget: 0,
              currentRainRateMmHr: nowRain,
              advectionSpeedKmH: Number(steerKmh.toFixed(1)),
              advectionFromDeg: Math.round(((steerFromDeg % 360) + 360) % 360),
              gaugeRadarMultiplier: 1.0,
              nextRainOnsetMinutes: null,
              rainCessationMinutes,
              summaryCode: isRainingNow
                ? rainCessationMinutes !== null && rainCessationMinutes <= 45
                  ? "RAIN_ENDING"
                  : "RAIN_ACTIVE"
                : "DRY_CLEAR",
              steps5Min,
              convectiveCells: []
            };
          }
          const proj = latLonToSlippyTilePixel(
            Math.max(-85, Math.min(85, location.lat)),
            location.lon,
            nonBursaRadarPatch.zoom,
            nonBursaRadarPatch.tileSize
          );
          const targetPx =
            (proj.tileX - nonBursaRadarPatch.originTx) * nonBursaRadarPatch.tileSize +
            proj.pixelX;
          const targetPy =
            (proj.tileY - nonBursaRadarPatch.originTy) * nonBursaRadarPatch.tileSize +
            proj.pixelY;
          return runPhysicalMultiScaleNowcast({
            prevGrid: nonBursaRadarPatch.prevGrid,
            currGrid: nonBursaRadarPatch.currGrid,
            olderGrid: nonBursaRadarPatch.olderGrid,
            width: nonBursaRadarPatch.width,
            height: nonBursaRadarPatch.height,
            targetPx,
            targetPy,
            metersPerPixel: proj.metersPerPixel,
            frameIntervalMin: nonBursaRadarPatch.intervalMin,
            baseTimeMs: nonBursaRadarPatch.baseTimeMs,
            steering: radarSteeringCtx,
            flowField: nonBursaRadarPatch.flowField,
            capeJkg: nowcastCapeJkg,
            bulkShear06Kt: nowcastBulkShear06Kt,
            rh700_500: nowcastRh700_500,
            omega700Ms: nowcastOmega700Ms
          });
        })()
      : {
          generatedAtIso: new Date().toISOString(),
          radarAvailable: false,
          currentDbzOverTarget: 0,
          currentRainRateMmHr: 0,
          advectionSpeedKmH: 0,
          advectionFromDeg: Math.round(steerFromDeg),
          nextRainOnsetMinutes: null,
          rainCessationMinutes: null,
          summaryCode: "DRY_CLEAR",
          steps5Min: [],
          convectiveCells: []
        };

  const laggedSeriesList = [...laggedRunsMap.values()];
  const consistencyTrack: HourlyConsistencyOutput[] = [];
  let originPreCryoNwpPrecipMm: number | null = null;
  let firstHourVertPhys: ReturnType<typeof solveVerticalColumnPhysics> | null = null;
  let firstHourBursaDistrictMechanism: BursaDistrictMechanismTag = "STANDARD_PROFILE";
  let firstHourNationalRegime = "STANDARD_PROFILE";
  let firstHourNationalFroude = 0;
  const activeMicroclimateTagSet = new Set<string>();
  let bimodalHoursResolved = 0;

  const readExtendedModelSnapshot = (
    prefix: string,
    utcHourKey: string,
    useIfs025ForIfs = false
  ): HybridModelSnapshot => {
    const hIdx = utcTimeIndex.get(utcHourKey);
    if (hIdx === undefined || !hybridHourly) {
      return {
        ecmwfIfs: null,
        ecmwfAifs: null,
        icon: null,
        ukmo: null,
        meteofrance: null,
        gfs: null,
        gem: null,
        jma: null
      };
    }
    const ifsPrimary = useIfs025ForIfs
      ? toFiniteNum(hybridHourly[`${prefix}_ecmwf_ifs025`]?.[hIdx])
      : toFiniteNum(hybridHourly[`${prefix}_${CORE_MODEL_META.ecmwfIfs.apiModel}`]?.[hIdx]) ??
        toFiniteNum(hybridHourly[`${prefix}_ecmwf_ifs025`]?.[hIdx]);
    const iconPrimary =
      toFiniteNum(hybridHourly[`${prefix}_${CORE_MODEL_META.icon.apiModel}`]?.[hIdx]) ??
      toFiniteNum(hybridHourly[`${prefix}_icon_global`]?.[hIdx]);
    return {
      ecmwfIfs: ifsPrimary,
      ecmwfAifs: toFiniteNum(
        hybridHourly[`${prefix}_${CORE_MODEL_META.ecmwfAifs.apiModel}`]?.[hIdx]
      ),
      icon: iconPrimary,
      ukmo: toFiniteNum(hybridHourly[`${prefix}_${CORE_MODEL_META.ukmo.apiModel}`]?.[hIdx]),
      meteofrance: toFiniteNum(
        hybridHourly[`${prefix}_${CORE_MODEL_META.meteofrance.apiModel}`]?.[hIdx]
      ),
      gfs: toFiniteNum(hybridHourly[`${prefix}_${CORE_MODEL_META.gfs.apiModel}`]?.[hIdx]),
      gem: toFiniteNum(hybridHourly[`${prefix}_${CORE_MODEL_META.gem.apiModel}`]?.[hIdx]),
      jma: toFiniteNum(hybridHourly[`${prefix}_${CORE_MODEL_META.jma.apiModel}`]?.[hIdx])
    };
  };

  // Precompute 8-model median temperature & precipitation arrays for fast spatio-temporal window features
  const hybridUtcList: string[] = Array.isArray(hJson?.hourly?.time)
    ? (hJson.hourly.time as string[])
    : [];
  const hybridTempMedians: number[] = hybridUtcList.map((uKey) => {
    const sn = readExtendedModelSnapshot("temperature_2m", uKey);
    const vals = CORE_MODEL_KEYS.map((k) => sn[k])
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
      .sort((a, b) => a - b);
    if (vals.length === 0) return Number(cur.temperature_2m ?? 15);
    const mid = Math.floor(vals.length / 2);
    return vals.length % 2 === 0 ? 0.5 * (vals[mid - 1] + vals[mid]) : vals[mid];
  });
  const hybridPrecipMedians: number[] = hybridUtcList.map((uKey) => {
    const sn = readExtendedModelSnapshot("precipitation", uKey);
    const vals = CORE_MODEL_KEYS.map((k) => sn[k])
      .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v))
      .map((v) => Math.max(0, v))
      .sort((a, b) => a - b);
    if (vals.length === 0) return 0;
    const mid = Math.floor(vals.length / 2);
    return vals.length % 2 === 0 ? 0.5 * (vals[mid - 1] + vals[mid]) : vals[mid];
  });
  const hybridPrecipWetFracs: number[] = hybridUtcList.map((uKey) => {
    const sn = readExtendedModelSnapshot("precipitation", uKey);
    const vals = CORE_MODEL_KEYS.map((k) => sn[k]).filter(
      (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
    );
    return vals.length > 0 ? vals.filter((v) => v >= 0.2).length / vals.length : 0;
  });

  const getBursaNeighborMedians = (utcKey: string, fallbackMed: number) => {
    const hIdx = utcTimeIndex.get(utcKey);
    if (hIdx === undefined || hybridTempMedians.length === 0) {
      return {
        minus3h: fallbackMed,
        minus2h: fallbackMed,
        minus1h: fallbackMed,
        plus1h: fallbackMed,
        plus2h: fallbackMed,
        plus3h: fallbackMed,
        min24h: fallbackMed - 3,
        max24h: fallbackMed + 3
      };
    }
    const win = hybridTempMedians.slice(
      Math.max(0, hIdx - 12),
      Math.min(hybridTempMedians.length, hIdx + 13)
    );
    return {
      minus3h: hybridTempMedians[Math.max(0, hIdx - 3)] ?? fallbackMed,
      minus2h: hybridTempMedians[Math.max(0, hIdx - 2)] ?? fallbackMed,
      minus1h: hybridTempMedians[Math.max(0, hIdx - 1)] ?? fallbackMed,
      plus1h: hybridTempMedians[Math.min(hybridTempMedians.length - 1, hIdx + 1)] ?? fallbackMed,
      plus2h: hybridTempMedians[Math.min(hybridTempMedians.length - 1, hIdx + 2)] ?? fallbackMed,
      plus3h: hybridTempMedians[Math.min(hybridTempMedians.length - 1, hIdx + 3)] ?? fallbackMed,
      min24h: win.length > 0 ? Math.min(...win) : fallbackMed - 3,
      max24h: win.length > 0 ? Math.max(...win) : fallbackMed + 3
    };
  };

  const getBursaPrecipWindow = (utcKey: string) => {
    const hIdx = utcTimeIndex.get(utcKey);
    if (hIdx === undefined || hybridPrecipMedians.length === 0) {
      return { windowMedians: [0], windowMaxWetFrac: 0 };
    }
    const lo = Math.max(0, hIdx - 2);
    const hi = Math.min(hybridPrecipMedians.length, hIdx + 3);
    const windowMedians = hybridPrecipMedians.slice(lo, hi);
    const windowWetFracs = hybridPrecipWetFracs.slice(lo, hi);
    return {
      windowMedians,
      windowMaxWetFrac: windowWetFracs.length > 0 ? Math.max(...windowWetFracs) : 0
    };
  };

  const getBursaPhysicalDriversAt = (
    utcKey: string,
    localIdxFallback: number
  ): BursaPhysicalStepDrivers => {
    const dewSnap = readExtendedModelSnapshot("dew_point_2m", utcKey);
    const cloudSnap = readExtendedModelSnapshot("cloud_cover", utcKey);
    const windSnap = readExtendedModelSnapshot("wind_speed_10m", utcKey);
    const dirSnap = readExtendedModelSnapshot("wind_direction_10m", utcKey);
    const pressSnap = readExtendedModelSnapshot("pressure_msl", utcKey);
    const swSnap = readExtendedModelSnapshot("shortwave_radiation", utcKey);

    const prev3Date = new Date(Date.parse(`${utcKey}:00Z`) - 3 * 3600_000);
    const prev3Key = prev3Date.toISOString().slice(0, 16);
    const pressPrev3Snap = readExtendedModelSnapshot("pressure_msl", prev3Key);

    const meanSnap = (sn: HybridModelSnapshot, fb: number | null): number | null => {
      const vals = CORE_MODEL_KEYS.map((k) => sn[k]).filter(
        (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
      );
      return vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : fb;
    };

    const pCur = meanSnap(pressSnap, Number(hourlyRaw.pressure_msl?.[localIdxFallback] ?? 1015));
    const pPrev3 = meanSnap(
      pressPrev3Snap,
      Number(hourlyRaw.pressure_msl?.[Math.max(0, localIdxFallback - 3)] ?? pCur ?? 1015)
    );

    return {
      dewPointC: meanSnap(dewSnap, Number(hourlyRaw.dew_point_2m?.[localIdxFallback] ?? 8)),
      cloudCoverPct: meanSnap(cloudSnap, Number(hourlyRaw.cloud_cover?.[localIdxFallback] ?? 40)),
      windSpeedKmh: meanSnap(windSnap, Number(hourlyRaw.wind_speed_10m?.[localIdxFallback] ?? 10)),
      windDirDeg: blendWindDirectionDeg(
        dirSnap,
        WMO_PRIOR_WEIGHTS.wind,
        Number(hourlyRaw.wind_direction_10m?.[localIdxFallback] ?? 0)
      ),
      pressureMslHpa: pCur,
      pressureDelta3hHpa: pCur !== null && pPrev3 !== null ? pCur - pPrev3 : 0,
      shortwaveRadiationWm2: meanSnap(
        swSnap,
        Number(hourlyRaw.shortwave_radiation?.[localIdxFallback] ?? 0)
      )
    };
  };

  // Sub-hourly interpolated EMOS / District baseline at exact t_now
  const effectiveLapsePerKm = Number((effectiveLapseCPerM * 1000).toFixed(2));
  const snowEngineLapseCPerKm = Number((-effectiveLapsePerKm).toFixed(2));
  const activeDistrictMgmHourlyMap =
    isBursaDistrictMode && bursaDistrictProfile
      ? bursaDistrictProfile.districtKey === "uludag" &&
        uludagSupplement &&
        uludagSupplement.hourlyForecast.size > 0
        ? uludagSupplement.hourlyForecast
        : (bursaDistrictHourlyMgm?.hourlySteps ?? null)
      : null;

  const evalBaseBursaTempNoResidual = (localIdx: number, leadH: number): number | null => {
    if (!isBursaDomain || !times[localIdx]) return null;
    const tStr = times[localIdx];
    const locH = Number(tStr.slice(11, 13)) || 0;
    const uDate = timesUtcDates[localIdx] ?? tzResolver.localIsoToUtcDate(tStr);
    const uKey = uDate.toISOString().slice(0, 16);
    const dateYmd = tStr.slice(0, 10);
    const drivers = getBursaPhysicalDriversAt(uKey, localIdx);
    const mgmStep = mgmForecasts?.hourly17116.get(uKey) ?? null;
    const sstNow =
      marmaraSstBundle?.hourlySstByUtc.get(uKey) ?? marmaraSstBundle?.currentSstC ?? null;
    const solElev = computeSolarElevationDeg(location.lat, location.lon, uDate);

    if (isCanonicalBursaCenter) {
      const baseElevTemp = predictBursaTrainedTempC({
        leadHours: leadH,
        utcDate: uDate,
        localHourTrt: locH,
        tempSnapshot: readExtendedModelSnapshot("temperature_2m", uKey),
        precipSnapshot: readExtendedModelSnapshot("precipitation", uKey),
        neighborMedians: getBursaNeighborMedians(uKey, Number(cur.temperature_2m ?? 15)),
        physicalDrivers: drivers,
        targetElevationM: cityElevationM,
        lapseRateCPerKm: effectiveLapsePerKm,
        verticalProfile: bursaMesh?.verticalProfile ?? null,
        mgmOfficialHourlyTempC: mgmStep?.tempC ?? null
      });
      if (baseElevTemp === null) return null;

      const microOffset = computeBursaDistrictMicroclimateOffsetC({
        targetLat: location.lat,
        targetLon: location.lon,
        targetElevationM: cityElevationM,
        base17116TempC: baseElevTemp,
        localHour: locH,
        isNight: solElev < -3,
        cloudCoverPct: drivers.cloudCoverPct ?? 35,
        windSpeedKmh: drivers.windSpeedKmh ?? 10,
        windDirDeg: drivers.windDirDeg ?? 0,
        marmaraSstC: sstNow,
        mgmDistrictDay: mgmForecasts?.dailyDistrict.get(dateYmd) ?? null
      });
      return Number((baseElevTemp + microOffset).toFixed(2));
    }

    if (isBursaDistrictMode && bursaDistrictProfile) {
      const tSnap = readExtendedModelSnapshot("temperature_2m", uKey);
      const pSnap = readExtendedModelSnapshot("precipitation", uKey);
      const localMgmStep = activeDistrictMgmHourlyMap?.get(uKey) ?? null;
      const mgmDay = mgmForecasts?.dailyDistrict.get(dateYmd) ?? null;
      const localKalmanBase = blendKalmanCorrectedScalar({
        snapshot: tSnap,
        mos,
        param: "temperature",
        leadHour: leadH,
        localHour: locH,
        fallback: Number(hourlyRaw.temperature_2m?.[localIdx] ?? cur.temperature_2m ?? 15)
      });

      if (bursaDistrictProfile.ring === "INNER_EMOS") {
        return evaluateBursaInnerRingHourlyTemp({
          profile: bursaDistrictProfile,
          leadHours: leadH,
          utcDate: uDate,
          localHourTrt: locH,
          isNight: solElev <= 0,
          tempSnapshot: tSnap,
          precipSnapshot: pSnap,
          neighborMedians: getBursaNeighborMedians(uKey, localKalmanBase),
          physicalDrivers: drivers,
          localNwpConsensusC: localKalmanBase,
          targetElevationM: cityElevationM,
          inputsAlreadyAt100m: false,
          lapseRateCPerKm: effectiveLapsePerKm,
          verticalProfile: bursaMesh?.verticalProfile ?? null,
          mgmOfficialHourlyTempC: localMgmStep?.tempC ?? mgmStep?.tempC ?? null,
          mgmHourlyReferenceElevationM: localMgmStep
            ? bursaDistrictProfile.referenceElevationM
            : 100,
          marmaraSstC: sstNow,
          mgmDistrictDay: mgmDay
        }).temperatureC;
      }

      return evaluateBursaOuterRingHourly({
        profile: bursaDistrictProfile,
        leadHours: leadH,
        localHourTrt: locH,
        month: uDate.getUTCMonth() + 1,
        isNight: solElev <= 0,
        baseTemp2mC: localKalmanBase,
        dewPoint2mC: drivers.dewPointC ?? Number(hourlyRaw.dew_point_2m?.[localIdx] ?? 6),
        pressureMslHpa: drivers.pressureMslHpa ?? 1015,
        cloudCoverPct: drivers.cloudCoverPct ?? 40,
        wind10mSpeedKmh: drivers.windSpeedKmh ?? 10,
        wind10mDirDeg: drivers.windDirDeg ?? 0,
        targetElevationM: cityElevationM,
        liveSnowpackCm: bursaDistrictLiveSnowpackCm,
        marmaraSstC: sstNow,
        localMgmHourlyStep: localMgmStep,
        mgmHourlyReferenceElevationM:
          bursaDistrictProfile.districtKey === "uludag"
            ? 1877
            : bursaDistrictProfile.referenceElevationM,
        mgmDistrictDay: mgmDay
      }).temperatureC;
    }

    return null;
  };

  const originBaseH0 = evalBaseBursaTempNoResidual(startIdx, 0);
  const originBaseH1 = evalBaseBursaTempNoResidual(
    Math.min(times.length - 1, startIdx + 1),
    1
  );
  const originExactEmosRefC =
    originBaseH0 !== null
      ? Number(
          (
            (1 - subHourFrac) * originBaseH0 +
            subHourFrac * (originBaseH1 ?? originBaseH0)
          ).toFixed(2)
        )
      : null;

  const bursaLiveOriginResidualC =
    originExactEmosRefC !== null && liveBursaSurface !== null
      ? Number((liveBursaSurface.tempC - originExactEmosRefC).toFixed(2))
      : null;

  // Compute T+0 baseline residual for 80-province MOS when live national surface is available
  const nationalLiveOriginResidualC: number | null = (() => {
    if (
      !isNationalTrProvince ||
      !provinceSpec ||
      !resolvedNationalTargetMeta ||
      !liveNationalSurface ||
      !times[startIdx]
    ) {
      return null;
    }
    const uDate0 = timesUtcDates[startIdx] ?? tzResolver.localIsoToUtcDate(times[startIdx]);
    const uKey0 = uDate0.toISOString().slice(0, 16);
    const snap0 = readExtendedModelSnapshot("temperature_2m", uKey0);
    const hasDet0 = CORE_MODEL_KEYS.some((k) => snap0[k] !== null && snap0[k] !== undefined);
    if (!hasDet0) return null;

    const dewSnap0 = readExtendedModelSnapshot("dew_point_2m", uKey0);
    const precipSnap0 = readExtendedModelSnapshot("precipitation", uKey0);
    const windSnap0 = readExtendedModelSnapshot("wind_speed_10m", uKey0);
    const pressSnap0 = readExtendedModelSnapshot("pressure_msl", uKey0);
    const stepMonth0 = uDate0.getUTCMonth() + 1;
    const solarElev0 = Number(
      computeSolarElevationDeg(location.lat, location.lon, uDate0).toFixed(1)
    );
    const isNight0 = solarElev0 <= 0;

    const rawTemp0 = Number(hourlyRaw.temperature_2m?.[startIdx] ?? cur.temperature_2m ?? 0);
    const rawDew0 = Number(hourlyRaw.dew_point_2m?.[startIdx] ?? cur.dew_point_2m ?? 0);
    const rawPrecip0 = Number(hourlyRaw.precipitation?.[startIdx] ?? 0);
    const rawPop0 = Number(hourlyRaw.precipitation_probability?.[startIdx] ?? 0);
    const rawWind0 = Number(hourlyRaw.wind_speed_10m?.[startIdx] ?? 0);
    const rawWindDir0 = Number(hourlyRaw.wind_direction_10m?.[startIdx] ?? 0);
    const rawCloud0 = Number(hourlyRaw.cloud_cover?.[startIdx] ?? 35);

    const eIdx0 = ensIndex.utcIndex.get(uKey0);
    const ensTempW0 = readEnsembleRowWithWeights(
      ensIndex.tempCols,
      ensIndex.tempColWeights,
      eIdx0
    );
    const ensTempStats0 = ensTempW0
      ? computeEnsembleDistStats(ensTempW0.values, ensTempW0.weights)
      : null;
    const kalmanFallback0 = blendKalmanCorrectedScalar({
      snapshot: snap0,
      mos,
      param: "temperature",
      leadHour: 0,
      localHour: startLocalHour,
      fallback: rawTemp0,
      ensembleP50: ensTempStats0?.p50 ?? null
    });

    const wind850Dir0 = snd850?.windDirection ?? upperBarometricLevel?.windDirection ?? rawWindDir0;
    const wind850Spd0 = ((snd850 ?? upperBarometricLevel)?.windSpeedKt ?? 14) * 1.852;
    const wind700Dir0 = snd700?.windDirection ?? null;
    const wind700Spd0 = snd700 ? Number((snd700.windSpeedKt * 1.852).toFixed(2)) : null;
    const temp850Col0 =
      snd850?.temperature ??
      (typeof hourlyRaw["temperature_850hPa"]?.[startIdx] === "number"
        ? Number(hourlyRaw["temperature_850hPa"][startIdx])
        : null);
    const temp700Col0 =
      snd700?.temperature ??
      (typeof hourlyRaw["temperature_700hPa"]?.[startIdx] === "number"
        ? Number(hourlyRaw["temperature_700hPa"][startIdx])
        : null);
    const upperDir0 = uses700UpperRef ? (wind700Dir0 ?? wind850Dir0) : wind850Dir0;
    const upperSpd0 = uses700UpperRef ? (wind700Spd0 ?? wind850Spd0) : wind850Spd0;
    const hasSnow0 =
      (mgmLiveSnowpackCm ?? 0) >=
      provinceSpec.inversionAndWedgeSpec.snowAlbedoFeedback.snowDepthTriggerCm;

    const ambientDrivers0 = {
      localHour: startLocalHour,
      month: stepMonth0,
      isNight: isNight0,
      cloudCoverPct: rawCloud0,
      wind10mDirDeg: rawWindDir0,
      wind10mSpeedKmh: rawWind0,
      wind850DirDeg: wind850Dir0,
      wind850SpeedKmh: wind850Spd0,
      wind700DirDeg: wind700Dir0,
      wind700SpeedKmh: wind700Spd0,
      temp850C: temp850Col0,
      temp700C: temp700Col0,
      landTempEstimateC: rawTemp0,
      hasSnowpack: hasSnow0,
      liveWaterTempsByIdC: cleanLiveWaterTempsByIdC,
      liveWaterTempC: primaryLiveWaterTempC
    };

    const stepBarrier0 = applyDirectionalBarrierRules({
      spec: provinceSpec,
      target: resolvedNationalTargetMeta,
      drivers: ambientDrivers0
    });
    const stepVenturi0 = applyVenturiCorridorRules({
      corridors: provinceSpec.venturiCorridors,
      targetLat: location.lat,
      targetLon: location.lon,
      windDirDeg: rawWindDir0,
      windSpeedKmh: rawWind0
    });
    const stepMicro0 = computeProvinceMicroclimateOffsetC({
      spec: provinceSpec,
      target: resolvedNationalTargetMeta,
      drivers: ambientDrivers0
    });
    const customHook0 = runProvinceCustomColumnPhysicsHook(provinceSpec, {
      targetLat: location.lat,
      targetLon: location.lon,
      targetElevationM: cityElevationM,
      subBasinId: resolvedNationalTargetMeta.subBasinId,
      isCoastal: resolvedNationalTargetMeta.targetSeaMaritimityIndex >= 0.55,
      coastalDistanceKm: resolvedNationalTargetMeta.coastalDistanceKm,
      localHour: startLocalHour,
      month: stepMonth0,
      isNight: isNight0,
      temp2mC: rawTemp0,
      dewPoint2mC: rawDew0,
      relHumidityPct: relativeHumidityFromDewPoint(rawTemp0, Math.min(rawTemp0, rawDew0)),
      wind10mSpeedKmh: rawWind0,
      wind10mDirDeg: rawWindDir0,
      wind850SpeedKmh: upperSpd0,
      wind850DirDeg: upperDir0,
      temp850C: temp850Col0,
      temp700C: temp700Col0,
      cloudCoverPct: rawCloud0,
      precipMmHr: rawPrecip0,
      seaOrLakeTempC: primaryLiveWaterTempC,
      hasSnowpack: hasSnow0
    });

    const venturiSpdMult0 = customHook0.hookApplied
      ? mergeEnvelopeMultiplier(
          Math.min(1.48, stepVenturi0.speedMultiplier),
          customHook0.windSpeedMultiplier,
          0.55,
          1.65
        )
      : Math.min(1.48, stepVenturi0.speedMultiplier);

    const clearFrac0 = Math.max(0, 1 - (rawCloud0 / 100) ** 2);
    const calmFrac0 = 1 / (1 + (rawWind0 / 14) ** 2);
    const radNight0 =
      isNight0 && !stepVenturi0.suppressesNocturnalInversion
        ? clearFrac0 * calmFrac0 * (hasSnow0 ? 1.25 : 1.0)
        : 0;
    const swEst0 = estimateShortwaveRadiationWm2(
      typeof hourlyRaw.shortwave_radiation?.[startIdx] === "number"
        ? Number(hourlyRaw.shortwave_radiation[startIdx])
        : null,
      solarElev0,
      rawCloud0
    );
    const stratusLock0 =
      provinceSpec.inversionAndWedgeSpec.persistentStratusLock.enabled &&
      !isNight0 &&
      rawCloud0 >= 85 &&
      rawWind0 <= 11 &&
      (stepMonth0 <= 2 || stepMonth0 >= 11);
    const stratusPenalty0 = stratusLock0
      ? -(1 - provinceSpec.inversionAndWedgeSpec.persistentStratusLock.daytimeSolarDampingFactor) *
        1.4
      : 0;
    const baseMicro0 =
      0.55 * stepBarrier0.foehnTempDeltaC + stepMicro0.seaBreezeOffsetC + stratusPenalty0;
    const mergedMicro0 = customHook0.hookApplied
      ? baseMicro0 * customHook0.tempDeltaC > 0
        ? baseMicro0 > 0
          ? Math.max(baseMicro0, customHook0.tempDeltaC)
          : Math.min(baseMicro0, customHook0.tempDeltaC)
        : Math.max(-6.5, Math.min(6.5, baseMicro0 + customHook0.tempDeltaC))
      : baseMicro0;

    const effWater0 =
      primaryWaterBody !== null
        ? (primaryLiveWaterTempC ??
          primaryWaterBody.monthlyWaterTempNormalsC[Math.max(0, Math.min(11, stepMonth0 - 1))])
        : null;
    const subWaterW0 =
      primaryWaterBody !== null
        ? (primaryWaterBody.subBasinInfluenceWeights[resolvedNationalTargetMeta.subBasinId] ?? 0.25)
        : 0;
    const onshoreSst0 =
      effWater0 !== null && subWaterW0 > 0.05 ? ((effWater0 - rawTemp0) * subWaterW0) / 6.0 : 0;

    const rawAlaro0 = nationalMgmForecasts?.hourlyAlaro.get(uKey0) ?? null;
    const alaroTrans0 = transportNationalAlaroToTarget({
      spec: provinceSpec,
      targetLat: location.lat,
      targetLon: location.lon,
      targetElevationM: cityElevationM,
      alaroStep: rawAlaro0,
      forecastBundle: nationalMgmForecasts,
      meshSnapshot: nationalMgmMesh,
      verticalProfile: nationalVerticalProfile,
      lapseRateCPerKm: effectiveLapsePerKm,
      leadHours: 0,
      nwpReferenceTempC: kalmanFallback0
    });
    const alaroWet0 = evaluateLocalNationalAlaroWetGate({
      spec: provinceSpec,
      targetLat: location.lat,
      targetLon: location.lon,
      targetElevationM: cityElevationM,
      targetZone: resolvedNationalTargetMeta.zone,
      alaroStep: rawAlaro0,
      forecastBundle: nationalMgmForecasts,
      meshSnapshot: nationalMgmMesh
    });

    const prelimDew0 = Math.min(
      kalmanFallback0,
      blendKalmanCorrectedScalar({
        snapshot: dewSnap0,
        mos,
        param: "dewPoint",
        leadHour: 0,
        localHour: startLocalHour,
        fallback: rawDew0
      })
    );
    const humidityPrelim0 = Math.round(
      relativeHumidityFromDewPoint(kalmanFallback0, prelimDew0)
    );
    const fusedWindSpeed0 = Number(
      (
        blendKalmanCorrectedScalar({
          snapshot: windSnap0,
          mos,
          param: "wind",
          leadHour: 0,
          localHour: startLocalHour,
          fallback: rawWind0
        }) * venturiSpdMult0
      ).toFixed(1)
    );

    const synopticCtx0: TargetSynopticContext = {
      temp850C: temp850Col0,
      wind850DirDeg: upperDir0,
      wind850SpeedKmh: upperSpd0,
      wetBulbC: wetBulbStullC(rawTemp0, relativeHumidityFromDewPoint(rawTemp0, rawDew0)),
      popPct: rawPop0
    };

    const baseEval0 = evaluateProvinceCalibratedHour({
      leadHours: 0,
      localHour: startLocalHour,
      month: stepMonth0,
      spec: provinceSpec,
      bundle: provinceCalibration ?? undefined,
      tempSnapshot: snap0,
      dewSnapshot: dewSnap0,
      precipSnapshot: precipSnap0,
      windSnapshot: windSnap0,
      pressureSnapshot: pressSnap0,
      drivers: {
        radiativeClearNight: radNight0,
        solarHeating: Math.min(1.2, swEst0 / 750),
        foehnProjection: stepBarrier0.foehnTempDeltaC / 4.0,
        onshoreSstDeltaC: onshoreSst0,
        windDirDeg: rawWindDir0,
        windSpeedKmh: fusedWindSpeed0,
        relHumidityPct: humidityPrelim0,
        cloudCoverPct: rawCloud0,
        solarElevationDeg: solarElev0
      },
      mgmAlaroHourly:
        rawAlaro0 !== null && alaroTrans0.mosHookTempC !== null
          ? {
              tempC: alaroTrans0.mosHookTempC,
              rhPct: rawAlaro0.rhPct,
              windSpeedKmh: rawAlaro0.windSpeedKmh,
              isWet: alaroWet0.isWet ?? false
            }
          : null,
      targetMetadata: resolvedNationalTargetMeta ?? undefined,
      targetPoint: {
        lat: location.lat,
        lon: location.lon,
        elevationM: cityElevationM
      },
      centerElevationM: provinceSpec.primaryCenter.demVerifiedElevationM,
      distFromCenterKm: resolvedNationalTargetMeta?.distFromPrimaryCenterKm,
      externalFoehnDeltaC: Math.max(0, stepBarrier0.foehnTempDeltaC),
      targetElevationM: cityElevationM,
      referenceElevationM: cityElevationM,
      microclimateOffsetC: mergedMicro0,
      liveKalmanMos: mos,
      targetSynopticContext: synopticCtx0
    });
    return Number((liveNationalSurface.tempC - baseEval0.temperatureC).toFixed(2));
  })();

  const initialRegimeNow = isBursaDomain
    ? classifyBursaSynopticRegime({
        windDir10mDeg: liveBursaSurface?.windDirDeg ?? startWindDir,
        windSpeed10mKt: liveBursaSurface?.windSpeedKt ?? startWindKmh * 0.539957,
        pressureMslHpa:
          liveBursaSurface?.pressureMslHpa ?? Number(hourlyRaw.pressure_msl?.[startIdx] ?? 1015),
        cloudCoverPct: startCloudPct,
        localHour: startLocalHour,
        month: new Date(exactNowUtcMs).getUTCMonth() + 1
      })
    : liveNationalSurface?.barrierEffect.activeRegime !== "NEUTRAL" &&
        liveNationalSurface?.barrierEffect.activeRegime
      ? liveNationalSurface.barrierEffect.activeRegime
      : liveNationalSurface?.verticalState ?? "SYNOPTIC_FLOW";

  const originUtcKey = new Date(startHourUtcMs).toISOString().slice(0, 16);
  const todayDateYmd = originTodayYmd;

  // Faz K1: Strictly isolated L4 Cryo scope (`canonical` ONLY for `bursa-tr`, `district` ONLY for 19 Bursa sub-locations)
  const bursaCryoScope: BursaCryoLedgerScope = isCanonicalBursaCenter ? "canonical" : "district";
  const bursaCryoLocKey = isCanonicalBursaCenter
    ? "bursa-tr"
    : (bursaDistrictProfile?.canonicalId ?? location.id ?? ledgerLocKey);
  const bursaCryoPrecipBias = isBursaDomain
    ? computeBursaCryoPrecipBias(bursaCryoScope, {
        locKey: bursaCryoLocKey,
        regime: initialRegimeNow,
        nowMs: exactNowUtcMs
      })
    : null;
  const bursaCryoSnowLineBias = isBursaDomain
    ? computeBursaCryoSnowLineBias(bursaCryoScope, {
        locKey: bursaCryoLocKey,
        nowMs: exactNowUtcMs
      })
    : null;

  // Persist current target truth & residual into province-isolated 96h state ledger
  if (liveBursaSurface !== null) {
    recordTargetResidualToLedger({
      locKey: ledgerLocKey,
      utcHourKey: originUtcKey,
      localDateYmd: todayDateYmd,
      localHour: startLocalHour,
      observedAtMs: exactNowUtcMs,
      observedTempC: liveBursaSurface.tempC,
      emosBaseTempC: originExactEmosRefC,
      residualC: bursaLiveOriginResidualC,
      regime: initialRegimeNow,
      precipMmHr: liveBursaSurface.precipRateMmHr
    });
  } else if (liveNationalSurface !== null) {
    recordTargetResidualToLedger({
      locKey: ledgerLocKey,
      utcHourKey: originUtcKey,
      localDateYmd: todayDateYmd,
      localHour: startLocalHour,
      observedAtMs: exactNowUtcMs,
      observedTempC: liveNationalSurface.tempC,
      emosBaseTempC:
        nationalLiveOriginResidualC !== null
          ? Number((liveNationalSurface.tempC - nationalLiveOriginResidualC).toFixed(2))
          : null,
      residualC: nationalLiveOriginResidualC,
      regime: initialRegimeNow,
      precipMmHr: liveNationalSurface.isPrecipitatingNow ? liveNationalSurface.precip1hMm : 0
    });
  }

  // Retrieve prior calibrated synoptic runs (R-1, R-2) from isolated state ledger
  const activeCycleId = computeSynopticCycleId(exactNowUtcMs);
  const priorCalibratedRuns = getPriorCalibratedRunsFromLedger(ledgerLocKey, activeCycleId);
  const priorRun1 =
    priorCalibratedRuns.length >= 1
      ? priorCalibratedRuns[priorCalibratedRuns.length - 1]
      : null;
  const priorRun2 =
    priorCalibratedRuns.length >= 2
      ? priorCalibratedRuns[priorCalibratedRuns.length - 2]
      : null;

  // Group 15-minute nowcast precipitation by hour prefix (0..5h)
  const nowcastHourlyPrecipMm = new Map<string, number>();
  const nowcastHourlyLpi = new Map<string, number>();
  if (min15Raw && Array.isArray(min15Raw.time)) {
    const mTimes: string[] = min15Raw.time;
    for (let j = 0; j < mTimes.length; j++) {
      const hourPrefix = String(mTimes[j]).slice(0, 13);
      const pVal = Number(min15Raw.precipitation?.[j] ?? 0);
      if (Number.isFinite(pVal)) {
        nowcastHourlyPrecipMm.set(
          hourPrefix,
          (nowcastHourlyPrecipMm.get(hourPrefix) ?? 0) + Math.max(0, pVal)
        );
      }
      const lpiVal = min15Raw.lightning_potential?.[j];
      if (typeof lpiVal === "number" && Number.isFinite(lpiVal)) {
        nowcastHourlyLpi.set(
          hourPrefix,
          Math.max(nowcastHourlyLpi.get(hourPrefix) ?? 0, lpiVal)
        );
      }
    }
  }

  const liveMetarHasPrecip =
    (mos.anchor.active &&
      Boolean(mos.anchor.wxFlags?.hasPrecip || mos.anchor.wxFlags?.hasSnow)) ||
    Boolean(liveBursaSurface?.isPrecipitatingNow) ||
    Boolean(liveNationalSurface?.isPrecipitatingNow);

  let rainAccum = 0;
  let snowAccum = 0;
  const hourly: HourlyPoint[] = [];
  const extendedSynopticHours: HourlyPoint[] = [];
  const hourBimodalByTime = new Map<string, BimodalEnsembleClusterResult | null>();
  const hourMetaByTime = new Map<
    string,
    { activeModels: number; ensMembers: number; confidencePct: number }
  >();
  const hourCustomSnowLineDeltaByTime = new Map<string, number>();
  const hourModelSnowfallCmByTime = new Map<string, number>();
  const hourlyVirgaVetoFlags: boolean[] = [];
  const hourlySoundings: SoundingLevel[][] = [];
  const hourlyStormEvals: HourlyStormEvalResult[] = [];
  const hourlyPrecipTrack: number[] = [];
  const rawStormContexts: RawHourStormContext[] = [];
  const currentCycleHourLocks: Record<string, LedgerForecastHourLock> = {};

  let firstHourTempShiftC = 0;
  let firstHourTempBand: EnsembleBand | undefined;

  const hybridStreamFailed =
    !hJson || !Array.isArray(hJson?.hourly?.time) || hJson.hourly.time.length === 0;
  const ensembleStreamFailed = ensIndex.memberCount === 0;
  const liveDegradedCount = (hybridStreamFailed ? 1 : 0) + (ensembleStreamFailed ? 1 : 0);

  const bestVerifiedTempUbRmseC = CORE_MODEL_KEYS.reduce<number | null>((best, k) => {
    const r = mos.biases[k].tempUbRmseC;
    if (r === null || !Number.isFinite(r)) return best;
    return best === null ? r : Math.min(best, r);
  }, null);

  const bursaElevOffsetM = Math.abs(cityElevationM - 100);
  const bursaCoastDistKm = Math.min(
    Math.hypot((location.lat - 40.375) * 111.3, (location.lon - 28.885) * 85.0),
    Math.hypot((location.lat - 40.431) * 111.3, (location.lon - 29.154) * 85.0)
  );
  const bursaMicroclimateUncC = isBursaDomain
    ? Number(
        (
          Math.min(1.25, (bursaElevOffsetM / 380) * 0.9) +
          (bursaCoastDistKm <= 9 ? 0.35 : 0)
        ).toFixed(2)
      )
    : isNationalTrProvince && provinceSpec
      ? Number(
          Math.min(
            1.35,
            (Math.abs(cityElevationM - provinceSpec.primaryCenter.demVerifiedElevationM) / 600) *
              0.75 +
              (provinceSpec.calibrationTier === "TIER_B_DONOR_KALMAN" ? 0.25 : 0)
          ).toFixed(2)
        )
      : 0;

  // FULL 168-HOUR (7-DAY) UNIFIED CALIBRATION & PHYSICS PIPELINE!
  const maxHourlyIdx = Math.min(startIdx + 168, times.length);
  for (let i = startIdx; i < maxHourlyIdx; i++) {
    const leadHour = i - startIdx;
    const timeStr = times[i];
    const dateYmd = timeStr.slice(0, 10);
    const localHour = Number(timeStr.slice(11, 13)) || 0;
    const utcDate = timesUtcDates[i] ?? tzResolver.localIsoToUtcDate(timeStr);
    const utcKey = utcDate.toISOString().slice(0, 16);
    const hourDayLabel = formatRelativeDayLabelTr(dateYmd, originTodayYmd, "weekday");
    const stepMonth = utcDate.getUTCMonth() + 1;

    const solarElevationDeg = Number(
      computeSolarElevationDeg(location.lat, location.lon, utcDate).toFixed(1)
    );
    const daylight = solarElevationToDaylight(solarElevationDeg);

    const rawTemp = Number(hourlyRaw.temperature_2m?.[i] ?? cur.temperature_2m ?? 0);
    const rawDew = Number(hourlyRaw.dew_point_2m?.[i] ?? cur.dew_point_2m ?? 0);
    const rawPress = Number(hourlyRaw.pressure_msl?.[i] ?? 1013);
    const rawPrecip = Number(hourlyRaw.precipitation?.[i] ?? 0);
    const rawPop = Number(hourlyRaw.precipitation_probability?.[i] ?? 0);
    const rawWind = Number(hourlyRaw.wind_speed_10m?.[i] ?? 0);
    const rawGust = Number(hourlyRaw.wind_gusts_10m?.[i] ?? rawWind);
    const rawWindDir = Number(hourlyRaw.wind_direction_10m?.[i] ?? 0);
    const rawCloud = Number(hourlyRaw.cloud_cover?.[i] ?? 35);
    const rawT850 = hourlyRaw["temperature_850hPa"]?.[i];
    const rawCape = hourlyRaw.cape?.[i];
    const rawCin = hourlyRaw.convective_inhibition?.[i];
    const rawLi = hourlyRaw.lifted_index?.[i];
    const rawFrz = hourlyRaw.freezing_level_height?.[i];
    const rawW700 =
      typeof hourlyRaw.vertical_velocity_700hPa?.[i] === "number" &&
      Number.isFinite(hourlyRaw.vertical_velocity_700hPa[i])
        ? Number(hourlyRaw.vertical_velocity_700hPa[i])
        : null;

    const tempSnap = readExtendedModelSnapshot("temperature_2m", utcKey);
    const dewSnap = readExtendedModelSnapshot("dew_point_2m", utcKey);
    const pressSnap = readExtendedModelSnapshot("pressure_msl", utcKey);
    const precipSnap = readExtendedModelSnapshot("precipitation", utcKey);
    const snowSnap = readExtendedModelSnapshot("snowfall", utcKey);
    const wmoSnap = readExtendedModelSnapshot("weather_code", utcKey);
    const windSnap = readExtendedModelSnapshot("wind_speed_10m", utcKey);
    const gustSnap = readExtendedModelSnapshot("wind_gusts_10m", utcKey);
    const dirSnap = readExtendedModelSnapshot("wind_direction_10m", utcKey);
    const t850Snap = readExtendedModelSnapshot("temperature_850hPa", utcKey, true);
    const capeSnap = readExtendedModelSnapshot("cape", utcKey);

    // 212-Member AI+Physics Ensemble Slices
    const eIdx = ensIndex.utcIndex.get(utcKey);
    const ensTempWeighted = readEnsembleRowWithWeights(
      ensIndex.tempCols,
      ensIndex.tempColWeights,
      eIdx
    );
    const ensTempArr = ensTempWeighted?.values ?? null;
    const ensPrecipWeighted = readEnsembleRowWithWeights(
      ensIndex.precipCols,
      ensIndex.precipColWeights,
      eIdx
    );
    const ensGustWeighted = readEnsembleRowWithWeights(
      ensIndex.gustCols,
      ensIndex.gustColWeights,
      eIdx
    );
    const ensCapeWeighted = readEnsembleRowWithWeights(
      ensIndex.capeCols,
      ensIndex.capeColWeights,
      eIdx
    );
    const ensPrecipArr = ensPrecipWeighted?.values ?? null;
    const ensGustArr = ensGustWeighted?.values ?? null;

    const ensTempStats = ensTempWeighted
      ? computeEnsembleDistStats(ensTempWeighted.values, ensTempWeighted.weights)
      : null;
    const ensGustStats = ensGustWeighted
      ? computeEnsembleDistStats(ensGustWeighted.values, ensGustWeighted.weights)
      : null;

    const kalmanFallbackTemp = blendKalmanCorrectedScalar({
      snapshot: tempSnap,
      mos,
      param: "temperature",
      leadHour,
      localHour,
      fallback: rawTemp,
      ensembleP50: ensTempStats?.p50 ?? null
    });

    const stepDrivers = isBursaDomain ? getBursaPhysicalDriversAt(utcKey, i) : undefined;
    const prelimStepRegime = classifyBursaSynopticRegime({
      windDir10mDeg: stepDrivers?.windDirDeg ?? rawWindDir,
      windSpeed10mKt: (stepDrivers?.windSpeedKmh ?? rawWind) * 0.539957,
      pressureMslHpa: stepDrivers?.pressureMslHpa ?? rawPress,
      cloudCoverPct: stepDrivers?.cloudCoverPct ?? rawCloud,
      localHour,
      month: stepMonth
    });
    const sameHour24hRes =
      (isCanonicalBursaCenter ||
        (isBursaDistrictMode && bursaDistrictProfile?.ring === "INNER_EMOS")) &&
      leadHour <= 24
        ? getSameHour24hResidualFromLedger({
            locKey: ledgerLocKey,
            targetUtcMs: utcDate.getTime(),
            currentRegime: prelimStepRegime
          })
        : null;
    const mgmStep = mgmForecasts?.hourly17116.get(utcKey) ?? null;
    const mgmDay = mgmForecasts?.dailyDistrict.get(dateYmd) ?? null;
    const sstHourC =
      marmaraSstBundle?.hourlySstByUtc.get(utcKey) ?? marmaraSstBundle?.currentSstC ?? undefined;
    const stencilSlice = bursaStencilMap.get(utcKey) ?? null;
    const provinceStencilSlice = isNationalTrProvince
      ? (provinceStencilMap.get(utcKey) ?? null)
      : null;

    const localDistrictMgmStep =
      isBursaDistrictMode && activeDistrictMgmHourlyMap
        ? (activeDistrictMgmHourlyMap.get(utcKey) ?? null)
        : null;
    const isLocalDistrictMgmWet =
      isBursaDistrictMode && activeDistrictMgmHourlyMap
        ? resolveLocalMgmWetForHour(activeDistrictMgmHourlyMap, utcKey, mgmDay)
        : isBursaDistrictMode && mgmDay
          ? mgmDay.isWet
            ? null
            : false
          : null;

    // 1A-Center: Canonical `bursa-tr` (`40.2308, 29.0133, 100 m`) — 100% BIT-IDENTICAL
    const bursaEmosElevTemp = isCanonicalBursaCenter
      ? predictBursaTrainedTempC({
          leadHours: leadHour,
          utcDate,
          localHourTrt: localHour,
          tempSnapshot: tempSnap,
          precipSnapshot: precipSnap,
          neighborMedians: getBursaNeighborMedians(utcKey, kalmanFallbackTemp),
          physicalDrivers: stepDrivers,
          targetElevationM: cityElevationM,
          liveOriginResidualC: bursaLiveOriginResidualC,
          originLocalHourTrt: startLocalHour,
          sameHour24hResidualC: sameHour24hRes,
          lapseRateCPerKm: effectiveLapsePerKm,
          verticalProfile: leadHour <= 18 ? (bursaMesh?.verticalProfile ?? null) : null,
          mgmOfficialHourlyTempC: mgmStep?.tempC ?? null
        })
      : null;

    const districtMicroOffsetC =
      bursaEmosElevTemp !== null
        ? computeBursaDistrictMicroclimateOffsetC({
            targetLat: location.lat,
            targetLon: location.lon,
            targetElevationM: cityElevationM,
            base17116TempC: bursaEmosElevTemp,
            localHour,
            isNight: solarElevationDeg <= 0,
            cloudCoverPct: stepDrivers?.cloudCoverPct ?? rawCloud,
            windSpeedKmh: stepDrivers?.windSpeedKmh ?? rawWind,
            windDirDeg: stepDrivers?.windDirDeg ?? rawWindDir,
            marmaraSstC: sstHourC ?? null,
            mgmDistrictDay: mgmDay
          }) * (1 - 0.855 ** Math.min(24, leadHour) * (liveBursaSurface !== null && leadHour <= 24 ? 1 : 0))
        : 0;

    // 1A-Inner: Bursa `INNER_EMOS` District Wrapper (zero double-elevation cooling, UHI stripped)
    const bursaInnerTempRes =
      isBursaDistrictMode && bursaDistrictProfile?.ring === "INNER_EMOS"
        ? evaluateBursaInnerRingHourlyTemp({
            profile: bursaDistrictProfile,
            leadHours: leadHour,
            utcDate,
            localHourTrt: localHour,
            isNight: solarElevationDeg <= 0,
            tempSnapshot: tempSnap,
            precipSnapshot: precipSnap,
            neighborMedians: getBursaNeighborMedians(utcKey, kalmanFallbackTemp),
            physicalDrivers: stepDrivers,
            localNwpConsensusC: kalmanFallbackTemp,
            targetElevationM: cityElevationM,
            inputsAlreadyAt100m: false,
            liveOriginResidualC: bursaLiveOriginResidualC,
            originLocalHourTrt: startLocalHour,
            sameHour24hResidualC: sameHour24hRes,
            lapseRateCPerKm: effectiveLapsePerKm,
            verticalProfile: leadHour <= 18 ? (bursaMesh?.verticalProfile ?? null) : null,
            mgmOfficialHourlyTempC: localDistrictMgmStep?.tempC ?? mgmStep?.tempC ?? null,
            mgmHourlyReferenceElevationM: localDistrictMgmStep
              ? bursaDistrictProfile.referenceElevationM
              : 100,
            marmaraSstC: sstHourC ?? null,
            mgmDistrictDay: mgmDay
          })
        : null;

    const baseKalmanTemp =
      bursaEmosElevTemp !== null
        ? bursaEmosElevTemp + districtMicroOffsetC
        : bursaInnerTempRes !== null
          ? bursaInnerTempRes.temperatureC
          : kalmanFallbackTemp;

    const t700Snap = !isCanonicalBursaCenter
      ? readExtendedModelSnapshot("temperature_700hPa", utcKey, true)
      : null;
    const w700Snap = !isCanonicalBursaCenter
      ? readExtendedModelSnapshot("wind_speed_700hPa", utcKey, true)
      : null;
    const d700Snap = !isCanonicalBursaCenter
      ? readExtendedModelSnapshot("wind_direction_700hPa", utcKey, true)
      : null;
    const hasHybridT700 = Boolean(
      t700Snap && CORE_MODEL_KEYS.some((k) => t700Snap[k] !== null && t700Snap[k] !== undefined)
    );
    const hasHybridW700 = Boolean(
      w700Snap && CORE_MODEL_KEYS.some((k) => w700Snap[k] !== null && w700Snap[k] !== undefined)
    );
    const hasHybridD700 = Boolean(
      d700Snap && CORE_MODEL_KEYS.some((k) => d700Snap[k] !== null && d700Snap[k] !== undefined)
    );
    const fusedHybridTemp700C =
      hasHybridT700 && t700Snap
        ? blendHybridParameter(
            t700Snap,
            WMO_PRIOR_WEIGHTS.temperature,
            Number(hourlyRaw["temperature_700hPa"]?.[i] ?? baseKalmanTemp - 18)
          )
        : null;
    const fusedHybridWind700Kmh =
      hasHybridW700 && w700Snap
        ? blendHybridParameter(
            w700Snap,
            WMO_PRIOR_WEIGHTS.wind,
            Number(hourlyRaw["wind_speed_700hPa"]?.[i] ?? 24)
          )
        : null;
    const fusedHybridDir700Deg =
      hasHybridD700 && d700Snap
        ? blendWindDirectionDeg(
            d700Snap,
            WMO_PRIOR_WEIGHTS.wind,
            Number(hourlyRaw["wind_direction_700hPa"]?.[i] ?? rawWindDir)
          )
        : null;

    const columnLevels: PressureLevelSlice[] = ([1000, 925, 850, 700] as const).map((hpa) => {
      if (isCanonicalBursaCenter) {
        return {
          pressureHpa: hpa,
          geopotentialHeightM: Number(
            hourlyRaw[`geopotential_height_${hpa}hPa`]?.[i] ??
              (hpa === 1000 ? 110 : hpa === 925 ? 780 : hpa === 850 ? 1500 : 3050)
          ),
          tempC: Number(
            hourlyRaw[`temperature_${hpa}hPa`]?.[i] ?? (baseKalmanTemp - (1000 - hpa) * 0.06)
          ),
          relHumidityPct: Number(hourlyRaw[`relative_humidity_${hpa}hPa`]?.[i] ?? 65),
          windSpeedKt: Number(hourlyRaw[`wind_speed_${hpa}hPa`]?.[i] ?? 15) * 0.539957,
          windDirDeg: Number(hourlyRaw[`wind_direction_${hpa}hPa`]?.[i] ?? rawWindDir)
        };
      }
      const rawLvlT = hourlyRaw[`temperature_${hpa}hPa`]?.[i];
      const rawLvlWs = hourlyRaw[`wind_speed_${hpa}hPa`]?.[i];
      const rawLvlWd = hourlyRaw[`wind_direction_${hpa}hPa`]?.[i];
      const effT =
        hpa === 700
          ? (typeof rawLvlT === "number" && Number.isFinite(rawLvlT)
              ? rawLvlT
              : (fusedHybridTemp700C ?? baseKalmanTemp - (1000 - hpa) * 0.06))
          : Number(rawLvlT ?? (baseKalmanTemp - (1000 - hpa) * 0.06));
      const effWsKmh =
        hpa === 700
          ? (typeof rawLvlWs === "number" && Number.isFinite(rawLvlWs)
              ? rawLvlWs
              : (fusedHybridWind700Kmh ?? 15))
          : Number(rawLvlWs ?? 15);
      const effWdDeg =
        hpa === 700
          ? (typeof rawLvlWd === "number" && Number.isFinite(rawLvlWd)
              ? rawLvlWd
              : (fusedHybridDir700Deg ?? rawWindDir))
          : Number(rawLvlWd ?? rawWindDir);
      return {
        pressureHpa: hpa,
        geopotentialHeightM: Number(
          hourlyRaw[`geopotential_height_${hpa}hPa`]?.[i] ??
            (hpa === 1000 ? 110 : hpa === 925 ? 760 : hpa === 850 ? 1460 : 3010)
        ),
        tempC: Number(effT),
        relHumidityPct: Number(hourlyRaw[`relative_humidity_${hpa}hPa`]?.[i] ?? 65),
        windSpeedKt: Number(effWsKmh) * 0.539957,
        windDirDeg: Number(effWdDeg)
      };
    });

    const vertPhys = isBursaDomain
      ? solveVerticalColumnPhysics({
          targetElevationM: cityElevationM,
          rawModelTemp2mC: baseKalmanTemp,
          rawModelDew2mC: rawDew,
          rawModelPrecipMmHr: rawPrecip,
          rawModelVisibilityM:
            typeof hourlyRaw.visibility?.[i] === "number" ? Number(hourlyRaw.visibility[i]) : null,
          cloudCoverLowPct:
            typeof hourlyRaw.cloud_cover_low?.[i] === "number" &&
            Number.isFinite(hourlyRaw.cloud_cover_low[i])
              ? Number(hourlyRaw.cloud_cover_low[i])
              : rawCloud,
          shortwaveRadiationWm2:
            typeof hourlyRaw.shortwave_radiation?.[i] === "number"
              ? Number(hourlyRaw.shortwave_radiation[i])
              : Math.max(0, Math.sin((Math.max(0, solarElevationDeg) * Math.PI) / 180) * 780),
          isNight: solarElevationDeg <= 0,
          marmaraSstC:
            isCanonicalBursaCenter || bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA")
              ? sstHourC
              : undefined,
          windwardSouthRh850Pct: stencilSlice?.windwardSouthRh850Pct ?? undefined,
          marineUpwindPrecipMmHr: stencilSlice?.marineUpwindPrecipMmHr,
          uludagSlopePrecipMmHr: stencilSlice?.uludagSlopePrecipMmHr,
          levels: columnLevels
        })
      : null;
    if (leadHour === 0) firstHourVertPhys = vertPhys;

    const leadWindW = getLeadTimeWeights(
      mos.shortRangeWeights.wind,
      mos.mediumRangeWeights.wind,
      leadHour
    );
    const leadGustW: Record<CoreModelKey, number> = {
      ...leadWindW,
      ecmwfAifs: 0
    };
    const leadPrecipW = getLeadTimeWeights(
      mos.shortRangeWeights.precipitation,
      mos.mediumRangeWeights.precipitation,
      leadHour
    );

    // Faz 0 H5: Do NOT pass `radarHourMeanMm` into `fusePrecipitationHour` because
    // `blendNowcastWithHourlyNwp` (below) already performs the single authoritative 0..2h radar blend!
    const ncHourMm = nowcastHourlyPrecipMm.get(timeStr.slice(0, 13)) ?? null;

    const baseFusedPrecip = fusePrecipitationHour({
      detSnapshot: precipSnap,
      detWeights: leadPrecipW,
      ensembleMembersMm: ensPrecipArr,
      ensembleMemberWeights: ensPrecipWeighted?.weights ?? null,
      rawPrecipFallbackMm: rawPrecip,
      rawPopFallbackPct: rawPop,
      leadHour,
      nowcast15Mm: ncHourMm,
      liveMetarWx: leadHour <= 1 && mos.anchor.active ? mos.anchor.wxFlags : null
    });

    const baseEnsembleP75Mm =
      baseFusedPrecip.consensus.p75Mm ??
      (baseFusedPrecip.consensus.p90Mm !== undefined
        ? Number(
            (
              0.5 *
              ((baseFusedPrecip.consensus.p50Mm ?? baseFusedPrecip.consensus.medianMm) +
                baseFusedPrecip.consensus.p90Mm)
            ).toFixed(2)
          )
        : null);

    const precipWin = getBursaPrecipWindow(utcKey);

    // 1A-Outer: Bursa `OUTER_SYNOPTIC` Engine (Uludag, Inegol, Yenisehir, Iznik, Orhangazi, Karacabey, MKP, Keles, Orhaneli, Buyukorhan, Harmancik)
    const bursaOuterRes =
      isBursaDistrictMode && bursaDistrictProfile?.ring === "OUTER_SYNOPTIC"
        ? evaluateBursaOuterRingHourly({
            profile: bursaDistrictProfile,
            leadHours: leadHour,
            localHourTrt: localHour,
            month: stepMonth,
            isNight: solarElevationDeg <= 0,
            baseTemp2mC: kalmanFallbackTemp,
            dewPoint2mC: blendKalmanCorrectedScalar({
              snapshot: dewSnap,
              mos,
              param: "dewPoint",
              leadHour,
              localHour,
              fallback: rawDew
            }),
            pressureMslHpa: blendKalmanCorrectedScalar({
              snapshot: pressSnap,
              mos,
              param: "pressure",
              leadHour,
              localHour,
              fallback: rawPress
            }),
            cloudCoverPct: rawCloud,
            wind10mSpeedKmh: blendKalmanCorrectedScalar({
              snapshot: windSnap,
              mos,
              param: "wind",
              leadHour,
              localHour,
              fallback: rawWind
            }),
            wind10mGustKmh: blendHybridParameter(gustSnap, leadGustW, rawGust),
            wind10mDirDeg: blendWindDirectionDeg(dirSnap, leadWindW, rawWindDir),
            levels: columnLevels,
            upstreamVertPhys: vertPhys,
            precipSnapshot: precipSnap,
            modelWeights: leadPrecipW,
            basePrecipMmHr: baseFusedPrecip.precipitationMm,
            ensemblePopPct: baseFusedPrecip.precipProbabilityPct,
            ensembleP75Mm: baseEnsembleP75Mm,
            temporalWindowPopPct: Math.round(precipWin.windowMaxWetFrac * 100),
            targetElevationM: cityElevationM,
            liveOriginResidualC: bursaLiveOriginResidualC,
            liveSnowpackCm: bursaDistrictLiveSnowpackCm,
            marmaraSstC: sstHourC ?? null,
            isLocalMgmWet: isLocalDistrictMgmWet,
            localMgmHourlyStep: localDistrictMgmStep,
            mgmHourlyReferenceElevationM:
              bursaDistrictProfile.districtKey === "uludag"
                ? 1877
                : bursaDistrictProfile.referenceElevationM,
            mgmDistrictDay: mgmDay
          })
        : null;

    if (bursaOuterRes) {
      if (leadHour < 48) {
        for (const tag of bursaOuterRes.microclimateTags) {
          activeMicroclimateTagSet.add(tag);
        }
        if (bursaOuterRes.activeMechanism !== "STANDARD_PROFILE") {
          activeMicroclimateTagSet.add(bursaOuterRes.activeMechanism);
        }
      }
      if (leadHour === 0) {
        firstHourBursaDistrictMechanism = bursaOuterRes.activeMechanism;
      }
    }

    // 1B. 80-PROVINCE BESPOKE PHYSICS + WMO/DONOR EMOS + LOCAL ALARO + 12 CUSTOM COLUMN HOOKS + REGIME-GATED KALMAN
    let nationalCalHour: ReturnType<typeof evaluateProvinceCalibratedHour> | null = null;
    let nationalBarrierPrecipMult = 1.0;
    let nationalVenturiSpeedMult = 1.0;
    let nationalVenturiGustMult = 1.0;
    let nationalStepBarrier: ReturnType<typeof applyDirectionalBarrierRules> | null = null;
    let nationalStepAmbientDrivers: {
      wind850DirDeg: number;
      wind850SpeedKmh: number;
      temp850C: number | null;
      temp700C: number | null;
    } | null = null;
    let nationalLocalAlaroWetFlag: boolean | null = null;
    let nationalCustomHookPopDeltaPct = 0;
    let nationalCustomHookSnowLineDeltaM = 0;
    let nationalCustomHookDewDeltaC = 0;
    let nationalStratusLockActive = false;
    let nationalRadNightSignal = 0;

    if (
      isNationalTrProvince &&
      provinceSpec &&
      resolvedNationalTargetMeta &&
      !hybridStreamFailed
    ) {
      const col850 = columnLevels.find((l) => l.pressureHpa === 850);
      const col700 = columnLevels.find((l) => l.pressureHpa === 700);
      const colUpper = uses700UpperRef ? (col700 ?? col850) : (col850 ?? col700);
      const upperDirDeg = colUpper?.windDirDeg ?? rawWindDir;
      const upperSpeedKmh = (colUpper?.windSpeedKt ?? 14) * 1.852;
      const wind850DirDeg = col850?.windDirDeg ?? upperDirDeg;
      const wind850SpeedKmh = col850 ? col850.windSpeedKt * 1.852 : upperSpeedKmh;
      const wind700DirDeg = col700?.windDirDeg ?? null;
      const wind700SpeedKmh = col700 ? Number((col700.windSpeedKt * 1.852).toFixed(2)) : null;
      const temp850ColC = col850?.tempC ?? (typeof rawT850 === "number" ? rawT850 : null);
      const temp700ColC = col700?.tempC ?? null;
      const isStepNight = solarElevationDeg <= 0;
      const hasStepSnowpack =
        (mgmLiveSnowpackCm ?? 0) >=
        provinceSpec.inversionAndWedgeSpec.snowAlbedoFeedback.snowDepthTriggerCm;

      const stepAmbientDrivers = {
        localHour,
        month: stepMonth,
        isNight: isStepNight,
        cloudCoverPct: rawCloud,
        wind10mDirDeg: rawWindDir,
        wind10mSpeedKmh: rawWind,
        wind850DirDeg,
        wind850SpeedKmh,
        wind700DirDeg,
        wind700SpeedKmh,
        temp850C: temp850ColC,
        temp700C: temp700ColC,
        landTempEstimateC: rawTemp,
        hasSnowpack: hasStepSnowpack,
        liveWaterTempsByIdC: cleanLiveWaterTempsByIdC,
        liveWaterTempC: primaryLiveWaterTempC
      };
      nationalStepAmbientDrivers = {
        wind850DirDeg,
        wind850SpeedKmh,
        temp850C: temp850ColC,
        temp700C: temp700ColC
      };

      const stepBarrier = applyDirectionalBarrierRules({
        spec: provinceSpec,
        target: resolvedNationalTargetMeta,
        drivers: stepAmbientDrivers
      });
      nationalStepBarrier = stepBarrier;

      const stepVenturi = applyVenturiCorridorRules({
        corridors: provinceSpec.venturiCorridors,
        targetLat: location.lat,
        targetLon: location.lon,
        windDirDeg: rawWindDir,
        windSpeedKmh: rawWind
      });
      const stepMicro = computeProvinceMicroclimateOffsetC({
        spec: provinceSpec,
        target: resolvedNationalTargetMeta,
        drivers: stepAmbientDrivers
      });

      const isCoastalTarget =
        resolvedNationalTargetMeta.targetSeaMaritimityIndex >= 0.55;

      const customHook = runProvinceCustomColumnPhysicsHook(provinceSpec, {
        targetLat: location.lat,
        targetLon: location.lon,
        targetElevationM: cityElevationM,
        subBasinId: resolvedNationalTargetMeta.subBasinId,
        isCoastal: isCoastalTarget,
        coastalDistanceKm: resolvedNationalTargetMeta.coastalDistanceKm,
        localHour,
        month: stepMonth,
        isNight: isStepNight,
        temp2mC: rawTemp,
        dewPoint2mC: rawDew,
        relHumidityPct: relativeHumidityFromDewPoint(rawTemp, Math.min(rawTemp, rawDew)),
        wind10mSpeedKmh: rawWind,
        wind10mDirDeg: rawWindDir,
        wind850SpeedKmh: upperSpeedKmh,
        wind850DirDeg: upperDirDeg,
        temp850C: temp850ColC,
        temp700C: temp700ColC,
        cloudCoverPct: rawCloud,
        precipMmHr: rawPrecip,
        seaOrLakeTempC: primaryLiveWaterTempC,
        hasSnowpack: hasStepSnowpack
      });

      const baseBarrierPrecipMult = customHook.hookApplied
        ? mergeEnvelopeMultiplier(
            stepBarrier.precipMultiplier,
            customHook.precipMultiplier,
            0.25,
            2.4
          )
        : stepBarrier.precipMultiplier;
      const stencilRefinement = applyProvinceStencilPhysicsRefinement({
        slice: provinceStencilSlice,
        isGenuineLeeFoehn: stepBarrier.isGenuineLeeFoehn,
        foehnTempDeltaC: stepBarrier.foehnTempDeltaC,
        barrierPrecipMultiplier: baseBarrierPrecipMult,
        isCoastal: isCoastalTarget
      });
      const effectiveFoehnTempDeltaC = stencilRefinement.adjustedFoehnTempDeltaC;
      nationalBarrierPrecipMult = stencilRefinement.adjustedPrecipMultiplier;
      if (stencilRefinement.stencilApplied) {
        nationalStepBarrier = {
          ...stepBarrier,
          foehnTempDeltaC: effectiveFoehnTempDeltaC,
          precipMultiplier: nationalBarrierPrecipMult
        };
      }
      nationalVenturiSpeedMult = customHook.hookApplied
        ? mergeEnvelopeMultiplier(
            Math.min(1.48, stepVenturi.speedMultiplier),
            customHook.windSpeedMultiplier,
            0.55,
            1.65
          )
        : Math.min(1.48, stepVenturi.speedMultiplier);
      nationalVenturiGustMult = customHook.hookApplied
        ? mergeEnvelopeMultiplier(
            Math.min(1.58, stepVenturi.gustMultiplier),
            customHook.windGustMultiplier,
            0.55,
            1.65
          )
        : Math.min(1.58, stepVenturi.gustMultiplier);

      if (customHook.hookApplied) {
        nationalCustomHookPopDeltaPct = customHook.popDeltaPct;
        nationalCustomHookSnowLineDeltaM = customHook.snowLineDeltaM;
        nationalCustomHookDewDeltaC = customHook.dewPointDeltaC;
        if (nationalCustomHookSnowLineDeltaM !== 0) {
          hourCustomSnowLineDeltaByTime.set(timeStr, nationalCustomHookSnowLineDeltaM);
        }
      }

      if (leadHour < 48) {
        if (stepBarrier.activeRegime === "FOEHN_LEE") activeMicroclimateTagSet.add("FOEHN_LEE");
        if (stepBarrier.activeRegime === "UPSLOPE_OROGRAPHIC")
          activeMicroclimateTagSet.add("UPSLOPE_OROGRAPHIC");
        if (stepBarrier.activeRegime === "RAIN_SHADOW")
          activeMicroclimateTagSet.add("RAIN_SHADOW");
        if (stepBarrier.foehnBlockedByColdWedge) activeMicroclimateTagSet.add("COLD_WEDGE_GUARD");
        if (stepVenturi.activeCorridorIds.length > 0)
          activeMicroclimateTagSet.add("VENTURI_CORRIDOR");
        if (Math.abs(stepMicro.seaBreezeOffsetC) >= 0.45)
          activeMicroclimateTagSet.add("SEA_LAKE_BREEZE");
        if (hasStepSnowpack && isStepNight) activeMicroclimateTagSet.add("SNOW_ALBEDO_INVERSION");
        if (customHook.hookApplied && customHook.regimeTag) {
          activeMicroclimateTagSet.add(customHook.regimeTag);
        }
      }
      if (leadHour === 0) {
        firstHourNationalRegime =
          stepBarrier.activeRegime !== "NEUTRAL"
            ? stepBarrier.activeRegime
            : stepVenturi.activeCorridorIds.length > 0
              ? "VENTURI_CHANNEL"
              : nationalVerticalProfile?.boundaryLayerState ?? "STANDARD_PROFILE";
        firstHourNationalFroude = stepBarrier.froudeNumber;
      }

      const clearFrac = Math.max(0, 1 - (rawCloud / 100) ** 2);
      const calmFrac = 1 / (1 + (rawWind / 14) ** 2);
      const radNightSignal =
        isStepNight && !stepVenturi.suppressesNocturnalInversion
          ? clearFrac * calmFrac * (hasStepSnowpack ? 1.25 : 1.0)
          : 0;
      nationalRadNightSignal = radNightSignal;
      const swEst = estimateShortwaveRadiationWm2(
        typeof hourlyRaw.shortwave_radiation?.[i] === "number"
          ? Number(hourlyRaw.shortwave_radiation[i])
          : null,
        solarElevationDeg,
        rawCloud
      );
      const stratusLockActive =
        provinceSpec.inversionAndWedgeSpec.persistentStratusLock.enabled &&
        !isStepNight &&
        rawCloud >= 85 &&
        rawWind <= 11 &&
        (stepMonth <= 2 || stepMonth >= 11);
      nationalStratusLockActive = stratusLockActive;
      const stratusSolarPenalty = stratusLockActive
        ? -(1 - provinceSpec.inversionAndWedgeSpec.persistentStratusLock.daytimeSolarDampingFactor) *
          1.4
        : 0;

      const baseMicroTemp =
        0.55 * effectiveFoehnTempDeltaC +
        stepMicro.seaBreezeOffsetC +
        stratusSolarPenalty;
      const mergedMicroclimateOffsetC = customHook.hookApplied
        ? baseMicroTemp * customHook.tempDeltaC > 0
          ? baseMicroTemp > 0
            ? Math.max(baseMicroTemp, customHook.tempDeltaC)
            : Math.min(baseMicroTemp, customHook.tempDeltaC)
          : Math.max(-6.5, Math.min(6.5, baseMicroTemp + customHook.tempDeltaC))
        : baseMicroTemp;

      const effWaterForHourC =
        primaryWaterBody !== null
          ? (primaryLiveWaterTempC ??
            primaryWaterBody.monthlyWaterTempNormalsC[Math.max(0, Math.min(11, stepMonth - 1))])
          : null;
      const subWaterW =
        primaryWaterBody !== null
          ? (primaryWaterBody.subBasinInfluenceWeights[resolvedNationalTargetMeta.subBasinId] ??
            0.25)
          : 0;
      const onshoreSstDelta =
        effWaterForHourC !== null && subWaterW > 0.05
          ? ((effWaterForHourC - rawTemp) * subWaterW) / 6.0
          : 0;

      const rawAlaroStep = nationalMgmForecasts?.hourlyAlaro.get(utcKey) ?? null;
      const alaroTransported = transportNationalAlaroToTarget({
        spec: provinceSpec,
        targetLat: location.lat,
        targetLon: location.lon,
        targetElevationM: cityElevationM,
        alaroStep: rawAlaroStep,
        forecastBundle: nationalMgmForecasts,
        meshSnapshot: nationalMgmMesh,
        verticalProfile: nationalVerticalProfile,
        lapseRateCPerKm: effectiveLapsePerKm,
        leadHours: leadHour,
        nwpReferenceTempC: kalmanFallbackTemp
      });
      const localAlaroWetGate = evaluateLocalNationalAlaroWetGate({
        spec: provinceSpec,
        targetLat: location.lat,
        targetLon: location.lon,
        targetElevationM: cityElevationM,
        targetZone: resolvedNationalTargetMeta.zone,
        alaroStep: rawAlaroStep,
        forecastBundle: nationalMgmForecasts,
        meshSnapshot: nationalMgmMesh
      });
      nationalLocalAlaroWetFlag = localAlaroWetGate.isWet;

      const targetSynopticCtx: TargetSynopticContext = {
        temp850C: temp850ColC,
        wind850DirDeg: upperDirDeg,
        wind850SpeedKmh: upperSpeedKmh,
        wetBulbC: wetBulbStullC(rawTemp, relativeHumidityFromDewPoint(rawTemp, rawDew)),
        popPct: rawPop
      };

      const prelimDewForMos = Math.min(
        kalmanFallbackTemp,
        blendKalmanCorrectedScalar({
          snapshot: dewSnap,
          mos,
          param: "dewPoint",
          leadHour,
          localHour,
          fallback: rawDew
        })
      );
      const humidityPrelimForMos = Math.round(
        relativeHumidityFromDewPoint(kalmanFallbackTemp, prelimDewForMos)
      );
      const fusedWindSpeed = Number(
        (
          blendKalmanCorrectedScalar({
            snapshot: windSnap,
            mos,
            param: "wind",
            leadHour,
            localHour,
            fallback: rawWind
          }) * nationalVenturiSpeedMult
        ).toFixed(1)
      );

      const nationalPreBimodalTrendC =
        leadHour >= 54
          ? estimatePreBimodalDProgDtTrendC({
              candidateTempC: kalmanFallbackTemp,
              previousLockedTempC: priorRun1?.hours[utcKey]?.tempC ?? null,
              utcHourKey: utcKey,
              hourIndex: leadHour,
              laggedModels: laggedSeriesList
            })
          : 0;

      nationalCalHour = evaluateProvinceCalibratedHour({
        leadHours: leadHour,
        localHour,
        month: stepMonth,
        spec: provinceSpec,
        bundle: provinceCalibration ?? undefined,
        tempSnapshot: tempSnap,
        dewSnapshot: dewSnap,
        precipSnapshot: precipSnap,
        windSnapshot: windSnap,
        pressureSnapshot: pressSnap,
        drivers: {
          radiativeClearNight: radNightSignal,
          solarHeating: Math.min(1.2, swEst / 750),
          foehnProjection: effectiveFoehnTempDeltaC / 4.0,
          onshoreSstDeltaC: onshoreSstDelta,
          windDirDeg: rawWindDir,
          windSpeedKmh: fusedWindSpeed,
          relHumidityPct: humidityPrelimForMos,
          cloudCoverPct: rawCloud,
          solarElevationDeg
        },
        mgmAlaroHourly:
          rawAlaroStep !== null && alaroTransported.mosHookTempC !== null
            ? {
                tempC: alaroTransported.mosHookTempC,
                rhPct: rawAlaroStep.rhPct,
                windSpeedKmh: rawAlaroStep.windSpeedKmh,
                isWet: localAlaroWetGate.isWet ?? false
              }
            : null,
        targetMetadata: resolvedNationalTargetMeta ?? undefined,
        targetPoint: {
          lat: location.lat,
          lon: location.lon,
          elevationM: cityElevationM
        },
        centerElevationM: provinceSpec.primaryCenter.demVerifiedElevationM,
        distFromCenterKm: resolvedNationalTargetMeta?.distFromPrimaryCenterKm,
        externalFoehnDeltaC: Math.max(0, effectiveFoehnTempDeltaC),
        targetElevationM: cityElevationM,
        referenceElevationM: cityElevationM,
        microclimateOffsetC: mergedMicroclimateOffsetC,
        orographicPrecipMultiplier: nationalBarrierPrecipMult,
        liveKalmanMos: mos,
        liveOriginResidualC: nationalLiveOriginResidualC,
        targetSynopticContext: targetSynopticCtx,
        dProgDtTrendC: nationalPreBimodalTrendC,
        ensembleTempMembersC: ensTempWeighted?.values ?? null,
        ensembleTempWeights: ensTempWeighted?.weights ?? null,
        ensemblePopPct: baseFusedPrecip.precipProbabilityPct
      });

      if (nationalCalHour.bimodal?.isBimodal) {
        bimodalHoursResolved++;
        hourBimodalByTime.set(timeStr, nationalCalHour.bimodal);
      }
    }

    let physAdjustedTemp =
      nationalCalHour !== null
        ? nationalCalHour.temperatureC
        : bursaOuterRes !== null
          ? bursaOuterRes.temperatureC
          : vertPhys
            ? bursaEmosElevTemp !== null || bursaInnerTempRes !== null
              ? vertPhys.activeMechanism === "LODOS_DRY_FOEHN"
                ? baseKalmanTemp + 0.18 * vertPhys.tempDeltaC
                : baseKalmanTemp
              : baseKalmanTemp + 0.45 * vertPhys.tempDeltaC
            : baseKalmanTemp;

    if (!isNationalTrProvince && leadHour >= 54 && ensTempWeighted && ensTempStats) {
      const bimodal = resolveBimodalEnsembleCluster({
        leadHours: leadHour,
        emosTempC: physAdjustedTemp,
        ensembleMembersC: ensTempWeighted.values,
        ensembleWeights: ensTempWeighted.weights,
        dProgDtTrendC: estimatePreBimodalDProgDtTrendC({
          candidateTempC: physAdjustedTemp,
          previousLockedTempC: priorRun1?.hours[utcKey]?.tempC ?? null,
          utcHourKey: utcKey,
          hourIndex: leadHour,
          laggedModels: laggedSeriesList
        })
      });
      if (bimodal.isBimodal) {
        physAdjustedTemp = bimodal.adjustedTempC;
        bimodalHoursResolved++;
        hourBimodalByTime.set(timeStr, bimodal);
      } else if (bursaEmosElevTemp !== null || bursaInnerTempRes !== null) {
        const detVals = CORE_MODEL_KEYS.map((k) => tempSnap[k]).filter(
          (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
        );
        if (detVals.length >= 3) {
          const detMean = detVals.reduce((a, b) => a + b, 0) / detVals.length;
          const ensAnomalyC = Math.max(-2.6, Math.min(2.6, ensTempStats.p50 - detMean));
          const ensStabilizeW = Math.min(0.22, ((leadHour - 54) / 114) * 0.22);
          physAdjustedTemp += ensStabilizeW * ensAnomalyC;
        }
      }
    }

    const dewPointPrelim = Math.min(
      physAdjustedTemp,
      bursaOuterRes !== null
        ? bursaOuterRes.dewPointC
        : nationalCalHour !== null && nationalCalHour.dewPointC !== null
          ? nationalCalHour.dewPointC + 0.5 * nationalCustomHookDewDeltaC
          : blendKalmanCorrectedScalar({
              snapshot: dewSnap,
              mos,
              param: "dewPoint",
              leadHour,
              localHour,
              fallback: rawDew
            })
    );
    const humidityPrelim = Math.round(
      relativeHumidityFromDewPoint(physAdjustedTemp, dewPointPrelim)
    );

    const pressure = Number(
      (
        nationalCalHour?.pressureMslHpa ??
        blendKalmanCorrectedScalar({
          snapshot: pressSnap,
          mos,
          param: "pressure",
          leadHour,
          localHour,
          fallback: rawPress
        })
      ).toFixed(1)
    );

    const baseWindSpeed =
      bursaOuterRes !== null
        ? bursaOuterRes.windSpeedKmh
        : (nationalCalHour?.windSpeedKmh ??
          blendKalmanCorrectedScalar({
            snapshot: windSnap,
            mos,
            param: "wind",
            leadHour,
            localHour,
            fallback: rawWind
          }));
    const windSpeed =
      bursaOuterRes !== null
        ? bursaOuterRes.windSpeedKmh
        : Number((baseWindSpeed * nationalVenturiSpeedMult).toFixed(1));
    const windGusts =
      bursaOuterRes !== null
        ? bursaOuterRes.windGustKmh
        : Number(
            Math.max(
              windSpeed,
              blendHybridParameter(gustSnap, leadGustW, rawGust) * nationalVenturiGustMult
            ).toFixed(1)
          );
    const gustP90 = ensGustStats
      ? Number(
          Math.max(
            windGusts,
            ensGustStats.p90 *
              (bursaOuterRes !== null
                ? Math.max(1, bursaOuterRes.windSpeedMultiplier)
                : nationalVenturiGustMult)
          ).toFixed(1)
        )
      : undefined;
    const windDirection = blendWindDirectionDeg(dirSnap, leadWindW, rawWindDir);

    // 2. PRECIPITATION FUSION & NATIONAL SYNOPTIC REGIME BRIDGE
    const nationalSynopticRes =
      isNationalTrProvince && provinceSpec && resolvedNationalTargetMeta && nationalStepBarrier
        ? resolveNationalSynopticRegime({
            spec: provinceSpec,
            subBasinId: resolvedNationalTargetMeta.subBasinId,
            barrierEffect: {
              ...nationalStepBarrier,
              precipMultiplier: nationalBarrierPrecipMult
            },
            verticalProfile: nationalVerticalProfile,
            radiativeNightSignal: nationalRadNightSignal,
            stratusLockActive: nationalStratusLockActive,
            isNight: solarElevationDeg <= 0,
            cloudCoverPct: rawCloud,
            wind10mSpeedKmh: windSpeed,
            wind10mDirDeg: windDirection,
            wind850DirDeg: nationalStepAmbientDrivers?.wind850DirDeg ?? rawWindDir,
            wind850SpeedKmh: nationalStepAmbientDrivers?.wind850SpeedKmh ?? windSpeed,
            month: stepMonth,
            surfaceTempC: physAdjustedTemp,
            relHumidityPct: humidityPrelim,
            temp850C: nationalStepAmbientDrivers?.temp850C ?? null,
            temp700C: nationalStepAmbientDrivers?.temp700C ?? null,
            precipMmHr: rawPrecip,
            liveWaterTempC: primaryLiveWaterTempC,
            liveWaterTempsByIdC: cleanLiveWaterTempsByIdC
          })
        : null;

    if (nationalSynopticRes) {
      if (leadHour < 48 && nationalSynopticRes.isUpslopeOrographic) {
        activeMicroclimateTagSet.add("OROGRAPHIC_UPSLOPE");
      }
      if (leadHour === 0 && nationalSynopticRes.regime !== "NEUTRAL_SYNOPTIC") {
        if (nationalSynopticRes.isUpslopeOrographic) {
          firstHourNationalRegime = "OROGRAPHIC_UPSLOPE";
        } else if (firstHourNationalRegime === "STANDARD_PROFILE") {
          firstHourNationalRegime = nationalSynopticRes.regime;
        }
      }
    }

    const stepRegime = nationalSynopticRes
      ? nationalSynopticRes.pmqmCompatibleRegime
      : classifyBursaSynopticRegime({
          windDir10mDeg: windDirection,
          windSpeed10mKt: windSpeed * 0.539957,
          pressureMslHpa: pressure,
          cloudCoverPct: rawCloud,
          localHour,
          month: stepMonth
        });

    const mgmWetFlag = isCanonicalBursaCenter
      ? mgmStep
        ? mgmStep.isWet
        : mgmDay
          ? mgmDay.isWet
          : null
      : isBursaDistrictMode
        ? isLocalDistrictMgmWet
        : isNationalTrProvince
          ? nationalLocalAlaroWetFlag
          : null;

    const effOroPrecipMult = isNationalTrProvince
      ? nationalBarrierPrecipMult
      : (vertPhys?.precipMultiplier ?? 1);

    const pmqmCheck = fusePrecipitationPmqm({
      leadHours: leadHour,
      regime: stepRegime,
      modelPrecipMm: CORE_MODEL_KEYS.map((mk) => ({
        modelKey: mk,
        precipMmHr: Math.max(0, precipSnap[mk] ?? 0) * effOroPrecipMult,
        weight: leadPrecipW[mk] ?? 0.06
      })),
      spatialNeighborhoodMm: isBursaDomain
        ? stencilSlice?.spatialNeighborhoodMm
        : provinceStencilSlice?.spatialNeighborhoodMm,
      temporalWindowPopPct: Math.round(precipWin.windowMaxWetFrac * 100),
      mgmOfficialWet: mgmWetFlag,
      ensemblePopPct: baseFusedPrecip.precipProbabilityPct,
      ensembleP75Mm: baseEnsembleP75Mm,
      ensembleP90Mm: baseFusedPrecip.consensus.p90Mm ?? null,
      temp2mC: physAdjustedTemp,
      relHumidityPct: humidityPrelim,
      targetElevationM: cityElevationM
    });

    const virgaVetoed = Boolean(vertPhys && vertPhys.precipMultiplier === 0);
    hourlyVirgaVetoFlags.push(
      Boolean(virgaVetoed && !bursaOuterRes?.foehnCancelledOnSouthSlope)
    );

    const bursaInnerPrecipRes =
      isBursaDistrictMode && bursaDistrictProfile?.ring === "INNER_EMOS"
        ? evaluateBursaInnerRingHourlyPrecip({
            profile: bursaDistrictProfile,
            leadHours: leadHour,
            precipSnapshot: precipSnap,
            modelWeights: leadPrecipW,
            ensemblePopPct: baseFusedPrecip.precipProbabilityPct,
            ensembleP75Mm: baseEnsembleP75Mm,
            windowPrecipMediansMm: precipWin.windowMedians,
            windowMaxWetFrac: precipWin.windowMaxWetFrac,
            spatialNeighborhoodMm: stencilSlice?.spatialNeighborhoodMm,
            physicalDrivers: stepDrivers,
            temp2mC: physAdjustedTemp,
            relHumidityPct: humidityPrelim,
            targetElevationM: cityElevationM,
            isLocalMgmWet: isLocalDistrictMgmWet,
            marmaraSstC: sstHourC ?? null,
            temp850C: columnLevels.find((l) => l.pressureHpa === 850)?.tempC ?? null,
            baseFusedPrecipMm: baseFusedPrecip.precipitationMm,
            virgaVetoed
          })
        : null;

    if (bursaInnerPrecipRes) {
      if (leadHour < 48 && bursaInnerPrecipRes.activeMechanism !== "STANDARD_PROFILE") {
        activeMicroclimateTagSet.add(bursaInnerPrecipRes.activeMechanism);
      }
      if (leadHour === 0) {
        firstHourBursaDistrictMechanism = bursaInnerPrecipRes.activeMechanism;
      }
    }

    const bursaTrainedPrecip = isCanonicalBursaCenter
      ? predictBursaTrainedPrecip({
          leadHours: leadHour,
          precipSnapshot: precipSnap,
          ensemblePopPct: baseFusedPrecip.precipProbabilityPct,
          windowPrecipMediansMm: precipWin.windowMedians,
          windowMaxWetFrac: precipWin.windowMaxWetFrac,
          physicalDrivers: stepDrivers,
          temp2mC: physAdjustedTemp
        })
      : null;

    const prelimWetHour =
      bursaOuterRes !== null
        ? bursaOuterRes.isWet
        : bursaInnerPrecipRes !== null
          ? bursaInnerPrecipRes.isWet
          : !virgaVetoed &&
            (bursaTrainedPrecip
              ? bursaTrainedPrecip.isWet
              : nationalCalHour !== null
                ? pmqmCheck.isWetHour || nationalCalHour.precipitationMm >= 0.14
                : pmqmCheck.isWetHour);

    const baseCalibratedNwpPrecipMm = prelimWetHour
      ? bursaOuterRes !== null
        ? bursaOuterRes.qpfMmHr
        : bursaInnerPrecipRes !== null
          ? bursaInnerPrecipRes.qpfMmHr
          : bursaTrainedPrecip
            ? Number(
                (
                  0.58 * bursaTrainedPrecip.qpfMmHr +
                  0.42 *
                    (baseFusedPrecip.precipitationMm > 0 && pmqmCheck.qpfMmHr > 0
                      ? 0.5 * baseFusedPrecip.precipitationMm + 0.5 * pmqmCheck.qpfMmHr
                      : Math.max(baseFusedPrecip.precipitationMm, pmqmCheck.qpfMmHr))
                ).toFixed(2)
              )
            : nationalCalHour !== null
              ? Number(
                  (
                    0.50 * nationalCalHour.precipitationMm +
                    0.50 *
                      (0.5 * baseFusedPrecip.precipitationMm * effOroPrecipMult +
                        0.5 * pmqmCheck.qpfMmHr)
                  ).toFixed(2)
                )
              : Number((0.52 * baseFusedPrecip.precipitationMm + 0.48 * pmqmCheck.qpfMmHr).toFixed(2))
      : 0;

    // Faz K2: 16-Node 2D Bursa Microgrid (ICON-EU 7km + ECMWF IFS 9km) + Dual-Sea Ray-Cast DEK / w_700 DGZ / Seeder-Feeder
    let calibratedNwpPrecipMm = baseCalibratedNwpPrecipMm;
    if (isBursaDomain && leadHour < 120 && calibratedNwpPrecipMm > 0) {
      if (bursaMicrogrid2d && bursaMicrogrid2d.modelsUsed[0] !== "fallback") {
        const mgSample = sampleBursaMicrogrid2dAtPoint({
          grid: bursaMicrogrid2d,
          lat: location.lat,
          lon: location.lon,
          elevationM: cityElevationM,
          subBasin: bursaDistrictProfile?.subBasin ?? "CENTRAL_OVA_FOOTHILL",
          utcHourKey: utcKey
        });
        if (mgSample) {
          const mgFused = fuseMicrogridWithMgmDistrictConsensus({
            microgridPrecipMmHr: mgSample.precipMmHr,
            baseNwpPrecipMmHr: calibratedNwpPrecipMm,
            mgmDailyDay: mgmDay ?? null,
            spatialWetNodeCount: mgSample.spatialWetNodeCount
          });
          calibratedNwpPrecipMm = mgFused.fusedPrecipMmHr;
        }
      }

      const col850 = columnLevels.find((l) => l.pressureHpa === 850) ?? null;
      const col700 = columnLevels.find((l) => l.pressureHpa === 700) ?? null;
      if (col850 && col850.tempC <= -2.0 && calibratedNwpPrecipMm >= 0.15) {
        const w700Ms =
          typeof hourlyRaw.vertical_velocity_700hPa?.[i] === "number" &&
          Number.isFinite(hourlyRaw.vertical_velocity_700hPa[i])
            ? Number(hourlyRaw.vertical_velocity_700hPa[i])
            : null;
        const allowBursaDek =
          isCanonicalBursaCenter ||
          Boolean(bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA"));
        const dekSounding11p =
          i < times.length
            ? buildElevationAwareSounding11p({
                hourlyRaw,
                hourIndex: i,
                cityElevationM,
                surfaceTempC: physAdjustedTemp,
                surfaceHumidityPct: humidityPrelim,
                surfaceDewPointC: dewPointPrelim,
                mslPressureHpa: pressure,
                surfaceWindSpeedKmh: windSpeed,
                surfaceWindDirectionDeg: windDirection
              })
            : undefined;
        const dekAndSeeder = evaluateBursaDualSeaDekAndSeederFeeder({
          lat: location.lat,
          lon: location.lon,
          elevationM: cityElevationM,
          subBasin: bursaDistrictProfile?.subBasin ?? "CENTRAL_OVA_FOOTHILL",
          isUludagSummit: bursaDistrictProfile?.districtKey === "uludag",
          allowDek: allowBursaDek,
          wind850DirDeg: col850.windDirDeg,
          wind850SpeedKt: col850.windSpeedKt,
          wind700DirDeg: col700?.windDirDeg ?? null,
          wind700SpeedKt: col700?.windSpeedKt ?? null,
          temp850C: col850.tempC,
          temp700C: col700?.tempC ?? null,
          marmaraSstC: sstHourC ?? null,
          westBlackSeaSstC: bursaLiveMarineSst?.westBlackSeaSstC ?? null,
          verticalVelocity700Ms: w700Ms,
          rh850Pct: col850.relHumidityPct,
          soundingLevels: dekSounding11p,
          basePrecipMmHr: calibratedNwpPrecipMm
        });
        // Unified single-pass Bursa DEK + Seeder-Feeder gain (prevents double-DEK stacking
        // when upstream `vertPhys` / inner / outer engines already applied orographic/DEK enhancement).
        const upstreamOroDekMult =
          bursaOuterRes !== null
            ? Math.max(1, bursaOuterRes.precipMultiplier)
            : bursaInnerPrecipRes !== null
              ? Math.max(1, bursaInnerPrecipRes.precipMultiplier)
              : vertPhys && vertPhys.precipMultiplier > 1
                ? 1 +
                  (baseFusedPrecip.precipitationMm > 0 ? 0.21 : 0.42) *
                    (vertPhys.precipMultiplier - 1)
                : 1;
        const targetDekCombined = Math.min(1.55, dekAndSeeder.combinedPrecipMultiplier);
        const incrementalDekMult =
          targetDekCombined > 1
            ? Math.max(1, targetDekCombined / Math.max(1, upstreamOroDekMult))
            : targetDekCombined;
        if (Math.abs(incrementalDekMult - 1) > 0.02) {
          calibratedNwpPrecipMm = Number(
            (calibratedNwpPrecipMm * incrementalDekMult).toFixed(2)
          );
        }
      }
    }

    if (leadHour === 0) {
      originPreCryoNwpPrecipMm = calibratedNwpPrecipMm;
    }

    const cryoBiasAdjustedNwpMm =
      isBursaDomain &&
      bursaCryoPrecipBias &&
      bursaCryoPrecipBias.sampleCount >= 3 &&
      leadHour < 24 &&
      calibratedNwpPrecipMm > 0
        ? Number(
            (
              calibratedNwpPrecipMm *
              (1 + (bursaCryoPrecipBias.multiplier - 1) * Math.exp(-leadHour / 18))
            ).toFixed(2)
          )
        : calibratedNwpPrecipMm;

    const prelimWetBulbForRadarC = wetBulbStullC(physAdjustedTemp, humidityPrelim);
    const prelimPhaseForRadar: PrecipPhase =
      prelimWetBulbForRadarC <= 0.1
        ? "snow"
        : prelimWetBulbForRadarC <= 1.3
          ? "sleet"
          : "rain";
    const prelimSnowLineForRadarM = Math.max(
      0,
      Math.round(cityElevationM + (prelimWetBulbForRadarC - 0.5) * 155)
    );

    const prelimPrecipMm =
      leadHour < 3 && radarNowcast.radarAvailable
        ? isBursaDomain
          ? blendBursaCryoRadarHourWithNwp({
              nowcast: radarNowcast,
              leadHour,
              calibratedNwpMm: cryoBiasAdjustedNwpMm,
              phase: prelimPhaseForRadar,
              wetBulbC: prelimWetBulbForRadarC,
              targetElevationM: cityElevationM,
              snowLineM: prelimSnowLineForRadarM
            })
          : blendNowcastWithHourlyNwp(
              radarNowcast,
              [0, 1, 2].map((hOff) =>
                hOff === leadHour ? cryoBiasAdjustedNwpMm : baseFusedPrecip.precipitationMm
              )
            )[leadHour]
        : cryoBiasAdjustedNwpMm;

    const rawPrelimPopPct =
      bursaOuterRes !== null
        ? bursaOuterRes.popPct
        : bursaInnerPrecipRes !== null
          ? bursaInnerPrecipRes.popPct
          : virgaVetoed || (pmqmCheck.drizzleSuppressed && !prelimWetHour)
            ? Math.min(34, baseFusedPrecip.precipProbabilityPct)
            : bursaTrainedPrecip
              ? bursaTrainedPrecip.popPct
              : nationalCalHour !== null
                ? Math.round(
                    0.5 * pmqmCheck.calibratedPopPct + 0.5 * nationalCalHour.precipProbabilityPct
                  )
                : pmqmCheck.calibratedPopPct;
    const prelimPopPct =
      nationalCustomHookPopDeltaPct !== 0
        ? Math.max(0, Math.min(100, Math.round(rawPrelimPopPct + nationalCustomHookPopDeltaPct)))
        : rawPrelimPopPct;

    // 3. UNIFIED CALIBRATED-VS-CALIBRATED HYSTERESIS & SPIN-UP VETO ACROSS ALL 168 HOURS!
    const preLockP3Prev =
      leadHour >= 3
        ? hourly[leadHour - 3]?.pressure ?? pressure
        : Number(hourlyRaw.pressure_msl?.[Math.max(0, i - 3)] ?? pressure);
    const priorLockR1 = priorRun1?.hours[utcKey] ?? null;
    const priorLockR2 = priorRun2?.hours[utcKey] ?? null;

    const stepConsistency = evaluateHourlyRunConsistency({
      leadHours: leadHour,
      validTimeIso: timeStr,
      utcHourKey: utcKey,
      candidateTempC: physAdjustedTemp,
      candidateIsWet: prelimPrecipMm >= 0.10,
      candidatePrecipMmHr: prelimPrecipMm,
      candidatePopPct: prelimPopPct,
      previousLockedTempC: priorLockR1?.tempC ?? null,
      previousLockedRunMinus2TempC: priorLockR2?.tempC ?? null,
      previousLockedIsWet: priorLockR1?.isWet ?? null,
      previousLockedPrecipMmHr: priorLockR1?.precipMmHr ?? null,
      ensembleTempIqrC: ensTempStats ? ensTempStats.p75 - ensTempStats.p25 : null,
      laggedModels: laggedSeriesList,
      hourIndex: leadHour,
      liveAnchor: {
        liveObsTempC:
          liveBursaSurface?.tempC ?? liveNationalSurface?.tempC ?? mos.anchor.tempObsCityC,
        liveRadarRainMmHr: radarNowcast.radarAvailable ? radarNowcast.currentRainRateMmHr : null,
        liveGaugePrecipMmHr:
          liveBursaSurface?.precipRateMmHr ??
          (liveNationalSurface?.isPrecipitatingNow ? liveNationalSurface.precip1hMm : null),
        pressureTrend3hHpa: pressure - preLockP3Prev
      }
    });
    consistencyTrack.push(stepConsistency);

    currentCycleHourLocks[utcKey] = {
      tempC: stepConsistency.finalTempC,
      isWet: stepConsistency.finalIsWet,
      precipMmHr: stepConsistency.finalPrecipMmHr,
      popPct: stepConsistency.finalPopPct
    };

    const temperature = Number(stepConsistency.finalTempC.toFixed(1));
    if (leadHour === 0) {
      firstHourTempShiftC = Number((temperature - rawTemp).toFixed(2));
    }

    let tempP10: number | undefined;
    let tempP90: number | undefined;
    if (ensTempStats) {
      const shift = temperature - ensTempStats.p50;
      tempP10 = Number((ensTempStats.p10 + shift).toFixed(1));
      tempP90 = Number((ensTempStats.p90 + shift).toFixed(1));
      if (leadHour === 0) {
        firstHourTempBand = {
          p10: tempP10,
          p50: temperature,
          p90: tempP90,
          members: ensTempStats.count
        };
      }
    } else if (nationalCalHour) {
      const shift = temperature - nationalCalHour.temperatureC;
      tempP10 = Number((nationalCalHour.tempP10C + shift).toFixed(1));
      tempP90 = Number((nationalCalHour.tempP90C + shift).toFixed(1));
    }

    const dewPoint = Number(Math.min(temperature, dewPointPrelim).toFixed(1));
    const humidity = Math.round(relativeHumidityFromDewPoint(temperature, dewPoint));
    const wetBulbC = Number(wetBulbStullC(temperature, humidity).toFixed(1));

    const finalHourlyPrecipMm = stepConsistency.finalIsWet
      ? stepConsistency.finalPrecipMmHr
      : 0;
    const baseP90Mm =
      baseFusedPrecip.consensus.p90Mm ?? baseFusedPrecip.consensus.maxMm;
    const scaledP90Mm =
      finalHourlyPrecipMm > baseFusedPrecip.precipitationMm &&
      baseFusedPrecip.precipitationMm > 0
        ? baseP90Mm * (finalHourlyPrecipMm / baseFusedPrecip.precipitationMm)
        : baseP90Mm;
    const adjustedP90Mm = Number(
      Math.max(
        finalHourlyPrecipMm,
        pmqmCheck.qpfP90MmHr,
        baseP90Mm,
        scaledP90Mm
      ).toFixed(2)
    );
    const adjustedP75Mm =
      baseFusedPrecip.consensus.p75Mm !== undefined
        ? Number(
            Math.min(
              adjustedP90Mm,
              Math.max(finalHourlyPrecipMm, baseFusedPrecip.consensus.p75Mm)
            ).toFixed(2)
          )
        : undefined;
    const fusedPrecip = {
      ...baseFusedPrecip,
      precipitationMm: finalHourlyPrecipMm,
      precipProbabilityPct: stepConsistency.finalPopPct,
      consensus: {
        ...baseFusedPrecip.consensus,
        ...(adjustedP75Mm !== undefined ? { p75Mm: adjustedP75Mm } : {}),
        p90Mm: adjustedP90Mm,
        maxMm: Number(
          Math.max(baseFusedPrecip.consensus.maxMm, adjustedP90Mm).toFixed(2)
        )
      }
    };

    const leadTempW = nationalCalHour
      ? nationalCalHour.activeWeights
      : getLeadTimeWeights(
          mos.shortRangeWeights.temperature,
          mos.mediumRangeWeights.temperature,
          leadHour
        );
    const hasT850 =
      CORE_MODEL_KEYS.some((k) => t850Snap[k] !== null && t850Snap[k] !== undefined) ||
      (typeof rawT850 === "number" && Number.isFinite(rawT850));
    const temp850hPa = hasT850
      ? Number(
          blendHybridParameter(
            t850Snap,
            leadTempW,
            typeof rawT850 === "number" ? rawT850 : 0
          ).toFixed(1)
        )
      : null;

    // 4. VERTICAL SOUNDING & CONVECTIVE PROFILE
    const soundingLevels = buildSoundingAtIndex(i, {
      surfaceTempC: temperature,
      surfaceHumidityPct: humidity,
      surfaceDewPointC: dewPoint,
      mslPressureHpa: pressure,
      surfaceWindSpeedKmh: windSpeed,
      surfaceWindDirectionDeg: windDirection,
      temp700C: columnLevels.find((l) => l.pressureHpa === 700)?.tempC ?? null,
      wind700SpeedKmh:
        columnLevels.find((l) => l.pressureHpa === 700) !== undefined
          ? columnLevels.find((l) => l.pressureHpa === 700)!.windSpeedKt * 1.852
          : null,
      wind700DirDeg: columnLevels.find((l) => l.pressureHpa === 700)?.windDirDeg ?? null
    });
    if (leadHour < 168) {
      hourlySoundings.push(soundingLevels);
    }
    const soundingAnalysis =
      soundingLevels.length >= 2
        ? analyzeConvectiveProfile(
            isCanonicalBursaCenter
              ? {
                  surfaceTempC: temperature,
                  surfaceHumidity: humidity,
                  surfacePressureHpa: pressure,
                  levels: soundingLevels
                }
              : {
                  surfaceTempC: temperature,
                  surfaceHumidity: humidity,
                  surfacePressureHpa: pressure,
                  elevationM: cityElevationM,
                  surfaceWindSpeedKmh: windSpeed,
                  surfaceWindDirection: windDirection,
                  levels: soundingLevels
                }
          )
        : null;

    const hasLivePrecipVerify = leadHour <= 1 && liveMetarHasPrecip;
    const rawSnowfallFused = Number(
      Math.max(
        0,
        blendHybridParameter(snowSnap, leadPrecipW, Number(hourlyRaw.snowfall?.[i] ?? 0))
      ).toFixed(2)
    );
    hourModelSnowfallCmByTime.set(timeStr, rawSnowfallFused);
    const snowfallCm =
      isWetActiveSample(fusedPrecip.precipitationMm) || hasLivePrecipVerify
        ? rawSnowfallFused
        : 0;

    const wmo = Number(hourlyRaw.weather_code?.[i] ?? 0);
    const rawFreezingLevelM =
      typeof rawFrz === "number" && Number.isFinite(rawFrz) ? Math.round(rawFrz) : null;
    const freezingLevelM = isCanonicalBursaCenter
      ? rawFreezingLevelM
      : reconcileCanonicalFreezingLevelM({
          surfaceTempC: temperature,
          cityElevationM,
          soundingAboveGround: soundingLevels,
          rawFreezingLevelM,
          lapseRateCPerKm: snowEngineLapseCPerKm
        });

    const capeFused = Math.round(
      Math.max(
        0,
        blendHybridParameter(
          capeSnap,
          leadPrecipW,
          typeof rawCape === "number" && Number.isFinite(rawCape) ? rawCape : 0
        )
      )
    );
    const mucapeEff = Math.max(capeFused, soundingAnalysis?.mucape ?? 0);

    const phaseUpperRefTempC =
      !isCanonicalBursaCenter && cityElevationM >= 1450
        ? (soundingLevels.find(
            (lv) =>
              !(lv as { isSurface?: boolean }).isSurface &&
              lv.altitudeM >= cityElevationM + 150
          )?.temperature ??
          columnLevels.find((l) => l.pressureHpa === 700)?.tempC ??
          null)
        : temp850hPa;

    const phaseResult = classifyPrecipPhase({
      temperatureC: temperature,
      humidityPct: humidity,
      precipitationMm: fusedPrecip.precipitationMm,
      snowfallCm,
      weatherCode: wmo,
      temp850hPa: phaseUpperRefTempC,
      freezingLevelM,
      elevationM: cityElevationM,
      mucape: mucapeEff,
      liveMetarWx: hasLivePrecipVerify ? mos.anchor.wxFlags : null
    });

    if (phaseResult.precipType === "rain") {
      rainAccum += fusedPrecip.precipitationMm;
    } else if (phaseResult.precipType === "snow") {
      snowAccum += Math.max(snowfallCm, fusedPrecip.precipitationMm * 0.8);
    }

    let wmoStormAgreeCount = 0;
    let wmoTotalModels = 0;
    for (const k of CORE_MODEL_KEYS) {
      const code = wmoSnap[k];
      if (code !== null && code !== undefined && Number.isFinite(code)) {
        wmoTotalModels++;
        if (code >= 95) wmoStormAgreeCount++;
      }
    }

    const ensCapeArr = ensCapeWeighted?.values ?? null;
    const ensCapeProb500 =
      ensCapeArr && ensCapeArr.length > 0
        ? (ensCapeArr.filter((v) => v >= 500).length / ensCapeArr.length) * 100
        : 0;
    const ensGustProb55 =
      ensGustArr && ensGustArr.length > 0
        ? (ensGustArr.filter((v) => v >= 55).length / ensGustArr.length) * 100
        : 0;
    const ensGustProb75 =
      ensGustArr && ensGustArr.length > 0
        ? (ensGustArr.filter((v) => v >= 75).length / ensGustArr.length) * 100
        : 0;

    const p3Prev =
      leadHour >= 3
        ? hourly[leadHour - 3]?.pressure ?? pressure
        : Number(hourlyRaw.pressure_msl?.[Math.max(0, i - 3)] ?? pressure);
    const p6Prev =
      leadHour >= 6
        ? hourly[leadHour - 6]?.pressure ?? pressure
        : Number(hourlyRaw.pressure_msl?.[Math.max(0, i - 6)] ?? pressure);
    const pressureDelta3hStep = Number((pressure - p3Prev).toFixed(1));
    const pressureDelta6hStep = Number((pressure - p6Prev).toFixed(1));

    hourlyPrecipTrack.push(fusedPrecip.precipitationMm);
    const precip3hAccum =
      fusedPrecip.precipitationMm +
      (hourlyPrecipTrack[leadHour - 1] ?? 0) +
      (hourlyPrecipTrack[leadHour - 2] ?? 0);

    const lpiHour = nowcastHourlyLpi.get(timeStr.slice(0, 13)) ?? null;

    rawStormContexts.push({
      rawWmoCode: wmo,
      wmoStormAgreeCount,
      wmoTotalModels,
      capeFused: mucapeEff,
      sounding: soundingAnalysis,
      ensCapeProb500,
      ensGustP50: ensGustStats?.p50 ?? null,
      ensGustP90: ensGustStats?.p90 ?? null,
      ensGustProb55,
      ensGustProb75,
      pressureDelta3h: pressureDelta3hStep,
      pressureDelta6h: pressureDelta6hStep,
      precip3hAccumMm: precip3hAccum,
      lightningPotential: lpiHour,
      liveMetarWx: leadHour <= 1 && mos.anchor.active ? mos.anchor.wxFlags : null
    });

    // Reconcile WMO weatherCode with calibrated precipitation & hydrometeor phase
    let effectiveWmo = wmo;
    if (phaseResult.precipPhase === "hail") {
      effectiveWmo = 96;
    } else if (phaseResult.precipPhase === "freezing_rain") {
      effectiveWmo = fusedPrecip.precipitationMm >= 1.5 ? 67 : 66;
    } else if (phaseResult.precipPhase === "snow" && effectiveWmo < 71) {
      effectiveWmo =
        fusedPrecip.precipitationMm >= 2.5
          ? 75
          : fusedPrecip.precipitationMm >= 0.6
            ? 73
            : 71;
    } else if (
      phaseResult.precipPhase === "rain" &&
      (effectiveWmo < 51 ||
        (effectiveWmo >= 71 && effectiveWmo <= 77) ||
        effectiveWmo === 85 ||
        effectiveWmo === 86)
    ) {
      effectiveWmo =
        fusedPrecip.precipitationMm >= 4.0
          ? 65
          : fusedPrecip.precipitationMm >= 1.0
            ? 61
            : 51;
    } else if (phaseResult.precipPhase === "none" && effectiveWmo >= 51 && effectiveWmo < 95) {
      const cc = Number(hourlyRaw.cloud_cover?.[i] ?? 40);
      effectiveWmo = cc >= 78 ? 3 : cc >= 38 ? 2 : cc >= 15 ? 1 : 0;
    }

    const rawVisM =
      typeof hourlyRaw.visibility?.[i] === "number" ? Number(hourlyRaw.visibility[i]) : 15000;
    const physVisM = vertPhys
      ? vertPhys.diagnosedVisibilityM
      : Math.max(250, Math.min(30000, rawVisM));
    const visibilityKm = Number((physVisM / 1000).toFixed(1));

    const rawApparent = Number(hourlyRaw.apparent_temperature?.[i] ?? rawTemp);
    const apparentTemperature = Number(
      (rawApparent + (temperature - rawTemp)).toFixed(1)
    );

    const cloudCover = Math.round(
      Math.max(0, Math.min(100, rawCloud))
    );
    const shortwaveRadiationWm2 = estimateShortwaveRadiationWm2(
      typeof hourlyRaw.shortwave_radiation?.[i] === "number"
        ? Number(hourlyRaw.shortwave_radiation[i])
        : null,
      solarElevationDeg,
      cloudCover
    );

    const isPrelimWet = isWetActiveSample(fusedPrecip.precipitationMm, snowfallCm);
    const conditionLabel = isPrelimWet
      ? classifyHourlyPrecipIntensity({
          precipMm: Math.max(0.05, fusedPrecip.precipitationMm),
          snowCm: snowfallCm,
          precipPhase: phaseResult.precipPhase,
          weatherCode: effectiveWmo,
          capeJkg:
            mucapeEff > 0
              ? mucapeEff
              : typeof rawCape === "number" && Number.isFinite(rawCape)
                ? Math.round(rawCape)
                : undefined,
          isWet: true
        }).fullLabelTr || mapWmoCodeToLabel(effectiveWmo)
      : mapWmoCodeToLabel(effectiveWmo);

    hourly.push({
      time: timeStr,
      hourLabel: timeStr.slice(11, 16),
      dayLabel: hourDayLabel,
      temperature,
      tempP10,
      tempP90,
      apparentTemperature,
      wetBulbC,
      humidity,
      dewPoint,
      pressure,
      windSpeed,
      windGusts,
      gustP90,
      windDirection,
      cloudCover,
      shortwaveRadiationWm2,
      visibilityKm,
      uvIndex: Number(Number(hourlyRaw.uv_index?.[i] ?? 0).toFixed(1)),
      precipitation: fusedPrecip.precipitationMm,
      precipProbability: fusedPrecip.precipProbabilityPct,
      precipConsensus: fusedPrecip.consensus,
      precipType: phaseResult.precipType,
      precipPhase: phaseResult.precipPhase,
      snowLineElevationM:
        phaseResult.snowLineElevationM !== null && nationalCustomHookSnowLineDeltaM !== 0
          ? Math.max(0, Math.round(phaseResult.snowLineElevationM + nationalCustomHookSnowLineDeltaM))
          : phaseResult.snowLineElevationM,
      rainAccum: Number(rainAccum.toFixed(1)),
      snowAccum: Number(snowAccum.toFixed(1)),
      weatherCode: effectiveWmo,
      condition: conditionLabel,
      isStorm: false,
      stormScore: 0,
      solarElevationDeg,
      daylight,
      cape:
        mucapeEff > 0
          ? mucapeEff
          : typeof rawCape === "number" && Number.isFinite(rawCape)
            ? Math.round(rawCape)
            : null,
      cin: typeof rawCin === "number" && Number.isFinite(rawCin) ? Math.round(rawCin) : null,
      liftedIndex:
        typeof rawLi === "number" && Number.isFinite(rawLi) ? Number(rawLi.toFixed(1)) : null,
      freezingLevelM,
      temp850hPa,
      verticalVelocity700Ms: rawW700,
      stabilityGrade: stepConsistency.stabilityGrade
    });

    // Per-hour Intrinsic Accuracy Index (0..100%)
    const stepDetCount = CORE_MODEL_KEYS.filter(
      (k) => tempSnap[k] !== null && tempSnap[k] !== undefined && Number.isFinite(tempSnap[k])
    ).length;
    const stepDiurnalBin = Math.min(3, Math.max(0, Math.floor(localHour / 6)));
    const stepDecayPersist = Math.exp(-Math.max(0, leadHour) / 60);
    const stepDecayTrans = Math.exp(-Math.max(0, leadHour) / 10);
    const stepDecayDiur = Math.exp(-Math.max(0, leadHour) / 72);
    const stepCalibratedSpreadC = computeCalibratedWeightedSpread({
      snapshot: tempSnap,
      weights: leadTempW,
      biases: Object.fromEntries(
        CORE_MODEL_KEYS.map((k) => [
          k,
          mos.biases[k].tempPersistentBiasC * stepDecayPersist +
            mos.biases[k].tempTransientBiasC * stepDecayTrans +
            0.72 * mos.biases[k].tempDiurnalBiasC[stepDiurnalBin] * stepDecayDiur
        ])
      ),
      ensembleIqr: ensTempStats ? ensTempStats.p75 - ensTempStats.p25 : null
    });
    const stepCalibratedPressSpread = computeCalibratedWeightedSpread({
      snapshot: pressSnap,
      weights: getLeadTimeWeights(
        mos.shortRangeWeights.pressure,
        mos.mediumRangeWeights.pressure,
        leadHour
      ),
      biases: Object.fromEntries(
        CORE_MODEL_KEYS.map((k) => [
          k,
          mos.biases[k].pressKalmanBiasHpa * Math.exp(-Math.max(0, leadHour) / 15)
        ])
      )
    });
    const stepBimodal = hourBimodalByTime.get(timeStr) ?? null;
    const stepPrecipTotalModels = fusedPrecip.consensus.totalModels;
    const stepWetFrac =
      stepPrecipTotalModels > 0
        ? fusedPrecip.consensus.agreeingModels / stepPrecipTotalModels
        : null;
    const stepPrecipSpreadMm =
      fusedPrecip.consensus.p90Mm !== undefined && fusedPrecip.consensus.p10Mm !== undefined
        ? Math.max(0, fusedPrecip.consensus.p90Mm - fusedPrecip.consensus.p10Mm)
        : Math.max(0, fusedPrecip.consensus.maxMm - fusedPrecip.consensus.minMm);

    const stepAccuracy = computeIntrinsicAccuracyIndex({
      leadHours: leadHour,
      activeModelCount: hybridStreamFailed ? 1 : Math.max(1, stepDetCount),
      ensembleMemberCount: ensTempArr?.length ?? 0,
      verificationMode: mos.report.mode,
      verifiedStationCount: mos.summary.stationCount,
      matchedVerificationHours: mos.report.matchedHours,
      nowcastKalmanGain: mos.anchor.tempKalmanGain,
      bestTempUbRmseC: bestVerifiedTempUbRmseC,
      isBursaEmosActive:
        isBursaEmosSkillActive ||
        Boolean(isNationalTrProvince && provinceSpec?.calibrationTier === "TIER_A_WMO"),
      radarAvailable: radarNowcast.radarAvailable,
      calibratedTempSpreadC: stepCalibratedSpreadC,
      calibratedPressureSpreadHpa: stepCalibratedPressSpread,
      wetModelFraction: stepWetFrac,
      precipProbPct: fusedPrecip.precipProbabilityPct,
      precipSpreadMmHr: stepPrecipSpreadMm,
      bimodalSeparationC: stepBimodal?.isBimodal ? stepBimodal.separationC : 0,
      microclimateUncertaintyC: bursaMicroclimateUncC,
      runLockCount: stepConsistency.consecutiveRunLockCount,
      stabilityGrade: stepConsistency.stabilityGrade,
      hysteresisDamped: stepConsistency.hysteresisDamped,
      freshnessStatus: liveDegradedCount > 0 ? "degraded" : "live",
      degradedStreamCount: liveDegradedCount
    });

    hourMetaByTime.set(timeStr, {
      activeModels: Math.max(1, stepDetCount),
      ensMembers: ensTempArr?.length ?? 0,
      confidencePct: stepAccuracy.totalPct
    });
  }

  // STAGE 3B: EXTENDED SYNOPTIC CALIBRATION LOOP (LEAD HOURS 168..359 -> DAYS 8..15!)
  const maxExtendedIdx = Math.min(startIdx + 360, times.length);
  if (maxExtendedIdx > maxHourlyIdx) {
    const ensWetProbByIndex = new Map<number, number>();
    if (ensIndex.precipCols.length >= 8) {
      for (const idxVal of ensIndex.utcIndex.values()) {
        const pRowW = readEnsembleRowWithWeights(
          ensIndex.precipCols,
          ensIndex.precipColWeights,
          idxVal
        );
        if (pRowW && pRowW.values.length > 0) {
          let wWet = 0;
          let wTot = 0;
          for (let cIdx = 0; cIdx < pRowW.values.length; cIdx++) {
            const w = pRowW.weights[cIdx] ?? 1;
            wTot += w;
            if (pRowW.values[cIdx] >= 0.15) wWet += w;
          }
          ensWetProbByIndex.set(idxVal, wTot > 0 ? (wWet / wTot) * 100 : 0);
        }
      }
    }

    for (let i = maxHourlyIdx; i < maxExtendedIdx; i++) {
      const leadHour = i - startIdx;
      const timeStr = times[i];
      const dateYmd = timeStr.slice(0, 10);
      const localHour = Number(timeStr.slice(11, 13)) || 0;
      const utcDate = timesUtcDates[i] ?? tzResolver.localIsoToUtcDate(timeStr);
      const utcKey = utcDate.toISOString().slice(0, 16);
      const hourDayLabel = formatRelativeDayLabelTr(dateYmd, originTodayYmd, "weekday");

      const solarElevationDeg = Number(
        computeSolarElevationDeg(location.lat, location.lon, utcDate).toFixed(1)
      );
      const daylight = solarElevationToDaylight(solarElevationDeg);

      const rawTemp = Number(hourlyRaw.temperature_2m?.[i] ?? cur.temperature_2m ?? 12);
      const rawDew = Number(hourlyRaw.dew_point_2m?.[i] ?? rawTemp - 5);
      const rawPress = Number(hourlyRaw.pressure_msl?.[i] ?? 1015);
      const rawPrecip = Number(hourlyRaw.precipitation?.[i] ?? 0);
      const rawPop = Number(hourlyRaw.precipitation_probability?.[i] ?? 0);
      const rawWind = Number(hourlyRaw.wind_speed_10m?.[i] ?? 8);
      const rawGust = Number(hourlyRaw.wind_gusts_10m?.[i] ?? rawWind);
      const rawWindDir = Number(hourlyRaw.wind_direction_10m?.[i] ?? 0);
      const rawFrz = hourlyRaw.freezing_level_height?.[i];
      const rawCape = hourlyRaw.cape?.[i];
      const rawCin = hourlyRaw.convective_inhibition?.[i];
      const rawLi = hourlyRaw.lifted_index?.[i];

      const tempSnap = readExtendedModelSnapshot("temperature_2m", utcKey);
      const dewSnap = readExtendedModelSnapshot("dew_point_2m", utcKey);
      const pressSnap = readExtendedModelSnapshot("pressure_msl", utcKey);
      const precipSnap = readExtendedModelSnapshot("precipitation", utcKey);
      const snowSnap = readExtendedModelSnapshot("snowfall", utcKey);
      const wmoSnap = readExtendedModelSnapshot("weather_code", utcKey);
      const windSnap = readExtendedModelSnapshot("wind_speed_10m", utcKey);
      const gustSnap = readExtendedModelSnapshot("wind_gusts_10m", utcKey);
      const dirSnap = readExtendedModelSnapshot("wind_direction_10m", utcKey);
      const t850Snap = readExtendedModelSnapshot("temperature_850hPa", utcKey, true);
      const capeSnap = readExtendedModelSnapshot("cape", utcKey);

      const eIdx = ensIndex.utcIndex.get(utcKey);
      const ensTempWeighted = readEnsembleRowWithWeights(
        ensIndex.tempCols,
        ensIndex.tempColWeights,
        eIdx
      );
      const ensPrecipWeighted = readEnsembleRowWithWeights(
        ensIndex.precipCols,
        ensIndex.precipColWeights,
        eIdx
      );
      const ensGustWeighted = readEnsembleRowWithWeights(
        ensIndex.gustCols,
        ensIndex.gustColWeights,
        eIdx
      );
      const ensCapeWeighted = readEnsembleRowWithWeights(
        ensIndex.capeCols,
        ensIndex.capeColWeights,
        eIdx
      );
      const ensPrecipArr = ensPrecipWeighted?.values ?? null;
      const ensGustArr = ensGustWeighted?.values ?? null;
      const ensCapeArr = ensCapeWeighted?.values ?? null;
      const ensGustStats = ensGustWeighted
        ? computeEnsembleDistStats(ensGustWeighted.values, ensGustWeighted.weights)
        : null;

      const windowEnsProbs: number[] = [];
      if (eIdx !== undefined) {
        for (let off = -6; off <= 6; off += 2) {
          const wP = ensWetProbByIndex.get(eIdx + off);
          if (wP !== undefined) windowEnsProbs.push(wP);
        }
      }

      const bursaExtendedCandidate = isCanonicalBursaCenter
        ? (() => {
            const stepDrv = getBursaPhysicalDriversAt(utcKey, i);
            const bBase = predictBursaTrainedTempC({
              leadHours: leadHour,
              utcDate,
              localHourTrt: localHour,
              tempSnapshot: tempSnap,
              precipSnapshot: precipSnap,
              neighborMedians: getBursaNeighborMedians(utcKey, rawTemp),
              physicalDrivers: stepDrv,
              targetElevationM: cityElevationM,
              lapseRateCPerKm: effectiveLapsePerKm
            });
            if (bBase === null) return null;
            const dOff = computeBursaDistrictMicroclimateOffsetC({
              targetLat: location.lat,
              targetLon: location.lon,
              targetElevationM: cityElevationM,
              base17116TempC: bBase,
              localHour,
              isNight: solarElevationDeg <= 0,
              cloudCoverPct: stepDrv.cloudCoverPct ?? 40,
              windSpeedKmh: stepDrv.windSpeedKmh ?? rawWind,
              windDirDeg: stepDrv.windDirDeg ?? rawWindDir,
              marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
              mgmDistrictDay: null
            });
            return bBase + dOff;
          })()
        : isBursaDistrictMode && bursaDistrictProfile?.ring === "INNER_EMOS"
          ? evaluateBursaInnerRingHourlyTemp({
              profile: bursaDistrictProfile,
              leadHours: leadHour,
              utcDate,
              localHourTrt: localHour,
              isNight: solarElevationDeg <= 0,
              tempSnapshot: tempSnap,
              precipSnapshot: precipSnap,
              neighborMedians: getBursaNeighborMedians(utcKey, rawTemp),
              physicalDrivers: getBursaPhysicalDriversAt(utcKey, i),
              localNwpConsensusC: rawTemp,
              targetElevationM: cityElevationM,
              inputsAlreadyAt100m: false,
              lapseRateCPerKm: effectiveLapsePerKm,
              marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
              mgmDistrictDay: null
            }).temperatureC
          : isNationalTrProvince && provinceSpec && !hybridStreamFailed
          ? evaluateProvinceCalibratedHour({
              leadHours: leadHour,
              localHour,
              month: utcDate.getUTCMonth() + 1,
              spec: provinceSpec,
              bundle: provinceCalibration ?? undefined,
              tempSnapshot: tempSnap,
              targetMetadata: resolvedNationalTargetMeta ?? undefined,
              targetPoint: {
                lat: location.lat,
                lon: location.lon,
                elevationM: cityElevationM
              },
              centerElevationM: provinceSpec.primaryCenter.demVerifiedElevationM,
              distFromCenterKm: resolvedNationalTargetMeta?.distFromPrimaryCenterKm,
              targetElevationM: cityElevationM,
              referenceElevationM: cityElevationM,
              liveKalmanMos: mos
            }).temperatureC
          : null;

      const prevLock1 = priorRun1?.hours[utcKey] ?? null;
      const prevLock2 = priorRun2?.hours[utcKey] ?? null;
      const prelimTrend = estimatePreBimodalDProgDtTrendC({
        candidateTempC: bursaExtendedCandidate ?? rawTemp,
        previousLockedTempC: prevLock1?.tempC ?? null,
        utcHourKey: utcKey,
        hourIndex: i,
        laggedModels: laggedSeriesList
      });

      const extCal = calibrateExtendedSynopticHour({
        leadHour,
        localHour,
        dateYmd,
        lat: location.lat,
        lon: location.lon,
        elevationM: cityElevationM,
        provinceCode: resolvedProvinceCode,
        id: location.id,
        district: location.district,
        name: location.name,
        tempSnapshot: tempSnap,
        dewSnapshot: dewSnap,
        pressSnapshot: pressSnap,
        windSnapshot: windSnap,
        precipSnapshot: precipSnap,
        mos,
        bursaEmosCandidateC: bursaExtendedCandidate,
        ensembleTempRow: ensTempWeighted,
        ensemblePrecipValues: ensPrecipArr,
        windowEnsembleWetProbsPct: windowEnsProbs,
        dProgDtTrendC: prelimTrend,
        rawFallback: {
          tempC: rawTemp,
          dewC: rawDew,
          pressHpa: rawPress,
          windKmh: rawWind,
          precipMm: rawPrecip,
          popPct: rawPop
        }
      });

      const extConsistency = evaluateHourlyRunConsistency({
        leadHours: leadHour,
        validTimeIso: timeStr,
        utcHourKey: utcKey,
        candidateTempC: extCal.temperatureC,
        candidateIsWet: extCal.precipitationMm >= 0.15,
        candidatePrecipMmHr: extCal.precipitationMm,
        candidatePopPct: extCal.precipProbabilityPct,
        previousLockedTempC: prevLock1?.tempC ?? null,
        previousLockedRunMinus2TempC: prevLock2?.tempC ?? null,
        previousLockedIsWet: prevLock1?.isWet ?? null,
        previousLockedPrecipMmHr: prevLock1?.precipMmHr ?? null,
        ensembleTempIqrC:
          extCal.tempP10C !== undefined && extCal.tempP90C !== undefined
            ? (extCal.tempP90C - extCal.tempP10C) * 0.52
            : 2.6,
        laggedModels: laggedSeriesList,
        hourIndex: i
      });

      const extTemp = Number(extConsistency.finalTempC.toFixed(1));
      const extDew = Number(Math.min(extTemp, extCal.dewPointC).toFixed(1));
      const extRh = Math.round(relativeHumidityFromDewPoint(extTemp, extDew));
      const extWetBulb = Number(wetBulbStullC(extTemp, extRh).toFixed(1));
      const extWindDir = blendWindDirectionDeg(
        dirSnap,
        mos.mediumRangeWeights.wind,
        rawWindDir
      );
      const extGustBase = blendHybridParameter(
        gustSnap,
        mos.mediumRangeWeights.wind,
        rawGust
      );
      const extGusts = Number(
        Math.max(extCal.windSpeedKmh, ensGustStats?.p50 ?? extGustBase).toFixed(1)
      );
      const extGustP90 = ensGustStats ? Math.round(ensGustStats.p90) : undefined;

      const t850Vals = CORE_MODEL_KEYS.map((k) => t850Snap[k]).filter(
        (v): v is number => v !== null && v !== undefined && Number.isFinite(v)
      );
      const extT850 =
        t850Vals.length > 0
          ? Number(
              (t850Vals.reduce((a, b) => a + b, 0) / t850Vals.length).toFixed(1)
            )
          : typeof hourlyRaw["temperature_850hPa"]?.[i] === "number"
            ? Number(Number(hourlyRaw["temperature_850hPa"][i]).toFixed(1))
            : null;

      const rawExtFrz =
        typeof rawFrz === "number" && Number.isFinite(rawFrz) ? Math.round(rawFrz) : null;
      const extFrz = isCanonicalBursaCenter
        ? rawExtFrz
        : reconcileCanonicalFreezingLevelM({
            surfaceTempC: extTemp,
            cityElevationM,
            soundingAboveGround: null,
            rawFreezingLevelM: rawExtFrz,
            lapseRateCPerKm: snowEngineLapseCPerKm
          });
      const extSnowRaw = Number(
        Math.max(
          0,
          blendHybridParameter(
            snowSnap,
            mos.mediumRangeWeights.precipitation,
            Number(hourlyRaw.snowfall?.[i] ?? 0)
          )
        ).toFixed(2)
      );
      const extSnowCm = isWetActiveSample(extConsistency.finalPrecipMmHr) ? extSnowRaw : 0;
      const rawWmo = Number(hourlyRaw.weather_code?.[i] ?? 1);

      const extCapeFused = Math.round(
        Math.max(
          0,
          blendHybridParameter(
            capeSnap,
            mos.mediumRangeWeights.precipitation,
            typeof rawCape === "number" && Number.isFinite(rawCape) ? rawCape : 0
          )
        )
      );

      let extWmoStormAgreeCount = 0;
      let extWmoTotalModels = 0;
      for (const k of CORE_MODEL_KEYS) {
        const code = wmoSnap[k];
        if (code !== null && code !== undefined && Number.isFinite(code)) {
          extWmoTotalModels++;
          if (code >= 95) extWmoStormAgreeCount++;
        }
      }

      const extEnsCapeProb500 =
        ensCapeArr && ensCapeArr.length > 0
          ? (ensCapeArr.filter((v) => v >= 500).length / ensCapeArr.length) * 100
          : 0;
      const extEnsGustProb55 =
        ensGustArr && ensGustArr.length > 0
          ? (ensGustArr.filter((v) => v >= 55).length / ensGustArr.length) * 100
          : 0;
      const extEnsGustProb75 =
        ensGustArr && ensGustArr.length > 0
          ? (ensGustArr.filter((v) => v >= 75).length / ensGustArr.length) * 100
          : 0;

      const prev3Pt =
        leadHour - 3 < hourly.length
          ? hourly[leadHour - 3]
          : extendedSynopticHours[leadHour - 3 - hourly.length];
      const prev6Pt =
        leadHour - 6 < hourly.length
          ? hourly[leadHour - 6]
          : extendedSynopticHours[leadHour - 6 - hourly.length];
      const extP3Prev = prev3Pt?.pressure ?? extCal.pressureHpa;
      const extP6Prev = prev6Pt?.pressure ?? extCal.pressureHpa;

      hourlyPrecipTrack.push(extConsistency.finalPrecipMmHr);
      const extPrecip3hAccum =
        extConsistency.finalPrecipMmHr +
        (hourlyPrecipTrack[leadHour - 1] ?? 0) +
        (hourlyPrecipTrack[leadHour - 2] ?? 0);

      rawStormContexts.push({
        rawWmoCode: rawWmo,
        wmoStormAgreeCount: extWmoStormAgreeCount,
        wmoTotalModels: extWmoTotalModels,
        capeFused: extCapeFused,
        sounding: null,
        ensCapeProb500: extEnsCapeProb500,
        ensGustP50: ensGustStats?.p50 ?? null,
        ensGustP90: ensGustStats?.p90 ?? null,
        ensGustProb55: extEnsGustProb55,
        ensGustProb75: extEnsGustProb75,
        pressureDelta3h: Number((extCal.pressureHpa - extP3Prev).toFixed(1)),
        pressureDelta6h: Number((extCal.pressureHpa - extP6Prev).toFixed(1)),
        precip3hAccumMm: extPrecip3hAccum,
        lightningPotential: null,
        liveMetarWx: null
      });

      const extPhaseUpperTempC =
        !isCanonicalBursaCenter && cityElevationM >= 1450
          ? (typeof hourlyRaw["temperature_700hPa"]?.[i] === "number"
              ? Number(hourlyRaw["temperature_700hPa"][i])
              : null)
          : extT850;

      const extPhase = classifyPrecipPhase({
        temperatureC: extTemp,
        humidityPct: extRh,
        precipitationMm: extConsistency.finalPrecipMmHr,
        snowfallCm: extSnowCm,
        weatherCode: rawWmo,
        temp850hPa: extPhaseUpperTempC,
        freezingLevelM: extFrz,
        elevationM: cityElevationM,
        mucape: extCapeFused
      });

      if (leadHour < 240) {
        if (extPhase.precipType === "rain") {
          rainAccum += extConsistency.finalPrecipMmHr;
        } else if (extPhase.precipType === "snow") {
          snowAccum += Math.max(extSnowCm, extConsistency.finalPrecipMmHr * 0.8);
        }
      }

      let effWmo = rawWmo;
      if (extPhase.precipPhase === "freezing_rain") {
        effWmo = 66;
      } else if (extPhase.precipPhase === "snow" && effWmo < 71) {
        effWmo = 73;
      } else if (extPhase.precipPhase === "rain" && effWmo < 51) {
        effWmo = extConsistency.finalPrecipMmHr >= 1.5 ? 61 : 51;
      } else if (extPhase.precipPhase === "none" && effWmo >= 51) {
        effWmo = Number(hourlyRaw.cloud_cover?.[i] ?? 45) >= 75 ? 3 : 2;
      }

      const rawApparent = Number(hourlyRaw.apparent_temperature?.[i] ?? rawTemp);
      const extPoint: HourlyPoint = {
        time: timeStr,
        hourLabel: timeStr.slice(11, 16),
        dayLabel: hourDayLabel,
        temperature: extTemp,
        tempP10: extCal.tempP10C,
        tempP90: extCal.tempP90C,
        apparentTemperature: Number((rawApparent + (extTemp - rawTemp)).toFixed(1)),
        wetBulbC: extWetBulb,
        humidity: extRh,
        dewPoint: extDew,
        pressure: extCal.pressureHpa,
        windSpeed: extCal.windSpeedKmh,
        windGusts: extGusts,
        gustP90: extGustP90,
        windDirection: extWindDir,
        cloudCover: Math.round(Number(hourlyRaw.cloud_cover?.[i] ?? 40)),
        shortwaveRadiationWm2: estimateShortwaveRadiationWm2(
          typeof hourlyRaw.shortwave_radiation?.[i] === "number"
            ? Number(hourlyRaw.shortwave_radiation[i])
            : null,
          solarElevationDeg,
          Number(hourlyRaw.cloud_cover?.[i] ?? 40)
        ),
        visibilityKm: 15,
        uvIndex: Number(hourlyRaw.uv_index?.[i] ?? 0),
        precipitation: extConsistency.finalPrecipMmHr,
        precipProbability: extConsistency.finalPopPct,
        precipConsensus: extCal.precipConsensus,
        precipType: extPhase.precipType,
        precipPhase: extPhase.precipPhase,
        snowLineElevationM: extPhase.snowLineElevationM,
        rainAccum: Number(rainAccum.toFixed(1)),
        snowAccum: Number(snowAccum.toFixed(1)),
        weatherCode: effWmo,
        condition: isWetActiveSample(extConsistency.finalPrecipMmHr)
          ? classifyHourlyPrecipIntensity({
              precipMm: Math.max(0.05, extConsistency.finalPrecipMmHr),
              precipPhase: extPhase.precipPhase,
              weatherCode: effWmo,
              capeJkg:
                extCapeFused > 0
                  ? extCapeFused
                  : typeof rawCape === "number" && Number.isFinite(rawCape)
                    ? Math.round(rawCape)
                    : undefined,
              isWet: true
            }).fullLabelTr || mapWmoCodeToLabel(effWmo)
          : mapWmoCodeToLabel(effWmo),
        isStorm: false,
        stormScore: 0,
        solarElevationDeg,
        daylight,
        cape:
          extCapeFused > 0
            ? extCapeFused
            : typeof rawCape === "number" && Number.isFinite(rawCape)
              ? Math.round(rawCape)
              : null,
        cin: typeof rawCin === "number" && Number.isFinite(rawCin) ? Math.round(rawCin) : null,
        liftedIndex:
          typeof rawLi === "number" && Number.isFinite(rawLi) ? Number(rawLi.toFixed(1)) : null,
        freezingLevelM: extFrz,
        temp850hPa: extT850,
        verticalVelocity700Ms:
          typeof hourlyRaw.vertical_velocity_700hPa?.[i] === "number" &&
          Number.isFinite(hourlyRaw.vertical_velocity_700hPa[i])
            ? Number(hourlyRaw.vertical_velocity_700hPa[i])
            : null,
        stabilityGrade: extConsistency.stabilityGrade
      };

      if (extCal.bimodal) {
        hourBimodalByTime.set(timeStr, extCal.bimodal);
        bimodalHoursResolved++;
      }
      hourMetaByTime.set(timeStr, {
        activeModels: extCal.activeModelCount,
        ensMembers: extCal.ensembleMemberCount,
        confidencePct: extCal.confidencePct
      });

      if (leadHour < 240) {
        hourly.push(extPoint);
      } else {
        extendedSynopticHours.push(extPoint);
      }
    }
  }

  // STAGE 3C: COUPLED 360-HOUR SNOW MICROPHYSICS (WITH 24H ANTECEDENT SNOWPACK MEMORY & PROVINCE WATER BODIES)
  const antecedentThermalHours: AntecedentThermalHour[] = [];
  for (let backH = 24; backH >= 1; backH--) {
    const pastUtc = new Date(startHourUtcMs - backH * 3600000);
    const pastUtcKey = pastUtc.toISOString().slice(0, 16);
    const pastHIdx = utcTimeIndex.get(pastUtcKey);
    const pastLocalIdx = startIdx - backH;
    if (pastLocalIdx >= 0 && pastLocalIdx < times.length) {
      const pTemp = Number(
        hourlyRaw.temperature_2m?.[pastLocalIdx] ?? hourly[0]?.temperature ?? 10
      );
      const pCloud = Number(hourlyRaw.cloud_cover?.[pastLocalIdx] ?? 40);
      const pElev = computeSolarElevationDeg(location.lat, location.lon, pastUtc);
      const pPrecip = Math.max(0, Number(hourlyRaw.precipitation?.[pastLocalIdx] ?? 0));
      const pSnow =
        pPrecip >= 0.05
          ? Math.max(0, Number(hourlyRaw.snowfall?.[pastLocalIdx] ?? 0))
          : 0;
      const pRhRaw = hourlyRaw.relative_humidity_2m?.[pastLocalIdx];
      const pDewRaw = hourlyRaw.dew_point_2m?.[pastLocalIdx];
      const pRh =
        typeof pRhRaw === "number" && Number.isFinite(pRhRaw)
          ? pRhRaw
          : typeof pDewRaw === "number" && Number.isFinite(pDewRaw)
            ? relativeHumidityFromDewPoint(pTemp, pDewRaw)
            : pPrecip >= 0.1
              ? 88
              : 72;
      const pWetBulb = Number(wetBulbStullC(pTemp, pRh).toFixed(1));

      antecedentThermalHours.push({
        temp2mC: pTemp,
        shortwaveWm2: estimateShortwaveRadiationWm2(
          typeof hourlyRaw.shortwave_radiation?.[pastLocalIdx] === "number"
            ? Number(hourlyRaw.shortwave_radiation[pastLocalIdx])
            : null,
          pElev,
          pCloud
        ),
        cloudCoverPct: pCloud,
        precipMmHr: pPrecip,
        snowfallCm: pSnow,
        wetBulbC: pWetBulb
      });
    } else if (pastHIdx !== undefined && hybridHourly) {
      const pTempSnap = readExtendedModelSnapshot("temperature_2m", pastUtcKey);
      const pDewSnap = readExtendedModelSnapshot("dew_point_2m", pastUtcKey);
      const pCloudSnap = readExtendedModelSnapshot("cloud_cover", pastUtcKey);
      const pSwSnap = readExtendedModelSnapshot("shortwave_radiation", pastUtcKey);
      const pPrecSnap = readExtendedModelSnapshot("precipitation", pastUtcKey);
      const pSnowSnap = readExtendedModelSnapshot("snowfall", pastUtcKey);
      const pElev = computeSolarElevationDeg(location.lat, location.lon, pastUtc);
      const pCloud = blendHybridParameter(pCloudSnap, WMO_PRIOR_WEIGHTS.temperature, 40);
      const pTemp = blendHybridParameter(
        pTempSnap,
        mos.shortRangeWeights.temperature,
        hourly[0]?.temperature ?? 10
      );
      const pDew = Math.min(
        pTemp,
        blendHybridParameter(
          pDewSnap,
          mos.shortRangeWeights.temperature,
          pTemp - 3
        )
      );
      const pRh = relativeHumidityFromDewPoint(pTemp, pDew);
      const pWetBulb = Number(wetBulbStullC(pTemp, pRh).toFixed(1));
      const pPrecip = Math.max(
        0,
        blendHybridParameter(pPrecSnap, mos.shortRangeWeights.precipitation, 0)
      );
      const pSnow =
        pPrecip >= 0.05
          ? Math.max(
              0,
              blendHybridParameter(pSnowSnap, mos.shortRangeWeights.precipitation, 0)
            )
          : 0;

      antecedentThermalHours.push({
        temp2mC: pTemp,
        shortwaveWm2: estimateShortwaveRadiationWm2(
          blendHybridParameter(pSwSnap, WMO_PRIOR_WEIGHTS.temperature, -1),
          pElev,
          pCloud
        ),
        cloudCoverPct: pCloud,
        precipMmHr: pPrecip,
        snowfallCm: pSnow,
        wetBulbC: pWetBulb
      });
    }
  }

  const customSnowBands = isBursaDistrictMode
    ? resolveBursaDistrictHypsometricBands({
        ...location,
        elevation: cityElevationM
      })
    : isNationalTrProvince && nationalProvinceCode
      ? resolveProvinceElevationBandSpecs({
          provinceCode: nationalProvinceCode,
          targetElevationM: cityElevationM,
          locationName: location.name,
          districtName: location.district,
          targetSeaMaritimityIndex: resolvedNationalTargetMeta?.targetSeaMaritimityIndex
        })
      : undefined;
  const snowSubBasinId = isNationalTrProvince
    ? (resolvedNationalTargetMeta?.subBasinId ?? null)
    : isBursaDistrictMode
      ? (bursaDistrictProfile?.subBasin ?? null)
      : undefined;
  const snowCoastalDistKm = isNationalTrProvince
    ? (resolvedNationalTargetMeta?.coastalDistanceKm ?? null)
    : undefined;

  const all360Hours: HourlyPoint[] = [...hourly, ...extendedSynopticHours];
  const snowSimInputs: SnowSimulationHourInput[] = all360Hours.map((pt, idxAll) => {
    const srcIdx = startIdx + idxAll;
    const utcD =
      srcIdx < timesUtcDates.length
        ? timesUtcDates[srcIdx]
        : tzResolver.localIsoToUtcDate(pt.time);
    const uK = utcD.toISOString().slice(0, 16);
    const eRowIdx = ensIndex.utcIndex.get(uK);
    const rawEnsTMembers = readEnsembleRow(ensIndex.tempCols, eRowIdx);
    let ensTMembers = rawEnsTMembers;
    let appliedCalShiftC = 0;
    // Faz 0 H4: Apply calibrated EMOS/Kalman center shift for ALL cities including canonical `bursa-tr`!
    if (rawEnsTMembers && rawEnsTMembers.length > 0) {
      const eRowWeighted = readEnsembleRowWithWeights(
        ensIndex.tempCols,
        ensIndex.tempColWeights,
        eRowIdx
      );
      const ensStats = eRowWeighted
        ? computeEnsembleDistStats(eRowWeighted.values, eRowWeighted.weights)
        : computeEnsembleDistStats(rawEnsTMembers);
      if (ensStats !== null) {
        const calShiftC = pt.temperature - ensStats.p50;
        if (Number.isFinite(calShiftC) && Math.abs(calShiftC) > 1e-6) {
          appliedCalShiftC = calShiftC;
          ensTMembers = rawEnsTMembers.map((m) => Number((m + calShiftC).toFixed(2)));
        }
      }
    }
    // Faz K3: `memberKey`-aligned joint `(T_k, P_k)` ensemble pairs calibrated with exact `appliedCalShiftC`
    const ensPairedMembers = readPairedEnsembleRowAtHour(
      ensIndex.pairedTempPrecipMembers,
      eRowIdx,
      appliedCalShiftC
    );
    const hasLiveMetarPrecipAtHour = idxAll <= 1 && liveMetarHasPrecip;
    const isHourWet =
      isWetActiveSample(pt.precipitation) || hasLiveMetarPrecipAtHour;
    // Faz 0 H7: Wire 10-model `snowSnap` consensus (`hourModelSnowfallCmByTime`) into `snowSimInputs`!
    const rawModSnow = isHourWet
      ? Math.max(
          0,
          hourModelSnowfallCmByTime.get(pt.time) ??
            (srcIdx < times.length ? Number(hourlyRaw.snowfall?.[srcIdx] ?? 0) : 0)
        )
      : 0;
    const hasBursaMarmaraWater =
      isCanonicalBursaCenter ||
      Boolean(isBursaDistrictMode && bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA"));
    const sstAtHour = hasBursaMarmaraWater
      ? (marmaraSstBundle?.hourlySstByUtc.get(uK) ?? marmaraSstBundle?.currentSstC ?? null)
      : isNationalTrProvince
        ? primaryLiveWaterTempC
        : null;
    // Faz 0 H6: Keep `bundle.sounding` at 7 levels for canonical `bursa-tr` (`orch-w1:728`),
    // while giving `snowSimInputs` the full 11-level elevation-aware sounding + hourly dynamic lapse rate!
    const sLevels =
      idxAll < 168 && srcIdx < times.length
        ? buildElevationAwareSounding11p({
            hourlyRaw,
            hourIndex: srcIdx,
            cityElevationM,
            surfaceTempC: pt.temperature,
            surfaceHumidityPct: pt.humidity,
            surfaceDewPointC: pt.dewPoint,
            mslPressureHpa: pt.pressure,
            surfaceWindSpeedKmh: pt.windSpeed,
            surfaceWindDirectionDeg: pt.windDirection
          })
        : idxAll < hourlySoundings.length
          ? hourlySoundings[idxAll]
          : undefined;
    const rawT700AtHour =
      srcIdx < times.length && typeof hourlyRaw["temperature_700hPa"]?.[srcIdx] === "number"
        ? Number(hourlyRaw["temperature_700hPa"][srcIdx])
        : (sLevels?.find((l) => l.pressure === 700)?.temperature ?? null);
    const fallbackHourLapseCPerKm = Number((-effectiveLapsePerKm).toFixed(2));
    const dynamicHourLapseCPerKm =
      idxAll === 0
        ? fallbackHourLapseCPerKm
        : computeDynamicHourlySoundingLapseCPerKm(
            sLevels,
            pt.temperature,
            cityElevationM,
            fallbackHourLapseCPerKm
          );
    const rawLowCloudAtHour =
      srcIdx < times.length &&
      typeof hourlyRaw.cloud_cover_low?.[srcIdx] === "number" &&
      Number.isFinite(hourlyRaw.cloud_cover_low[srcIdx])
        ? Number(hourlyRaw.cloud_cover_low[srcIdx])
        : null;
    const rawSoil0AtHour =
      srcIdx < times.length &&
      typeof hourlyRaw.soil_temperature_0cm?.[srcIdx] === "number" &&
      Number.isFinite(hourlyRaw.soil_temperature_0cm[srcIdx])
        ? Number(hourlyRaw.soil_temperature_0cm[srcIdx])
        : null;
    const rawW700AtHour =
      srcIdx < times.length &&
      typeof hourlyRaw.vertical_velocity_700hPa?.[srcIdx] === "number" &&
      Number.isFinite(hourlyRaw.vertical_velocity_700hPa[srcIdx])
        ? Number(hourlyRaw.vertical_velocity_700hPa[srcIdx])
        : null;
    const rawSnowDepthCmAtHour =
      srcIdx < times.length &&
      typeof hourlyRaw.snow_depth?.[srcIdx] === "number" &&
      Number.isFinite(hourlyRaw.snow_depth[srcIdx])
        ? Math.max(0, Number((hourlyRaw.snow_depth[srcIdx] * 100).toFixed(1)))
        : null;

    return {
      timeIso: pt.time,
      dateYmd: pt.time.slice(0, 10),
      leadHour: idxAll,
      elevationM: cityElevationM,
      lat: location.lat,
      lon: location.lon,
      temp2mC: pt.temperature,
      tempP10C: pt.tempP10,
      tempP90C: pt.tempP90,
      rh2mPct: pt.humidity,
      wetBulbC: pt.wetBulbC ?? wetBulbStullC(pt.temperature, pt.humidity),
      windSpeedKmh: pt.windSpeed,
      windGustsKmh: pt.windGusts,
      windDirDeg: pt.windDirection,
      cloudCoverPct: pt.cloudCover,
      cloudCoverLowPct: rawLowCloudAtHour,
      soilTemp0cmC: rawSoil0AtHour,
      verticalVelocity700Ms: rawW700AtHour,
      modelSnowDepthCm: rawSnowDepthCmAtHour,
      solarElevationDeg: pt.solarElevationDeg,
      shortwaveWm2:
        pt.shortwaveRadiationWm2 ??
        estimateShortwaveRadiationWm2(null, pt.solarElevationDeg, pt.cloudCover),
      precipMmHr: pt.precipitation,
      precipP90MmHr: pt.precipConsensus.p90Mm ?? pt.precipitation,
      precipProbPct: pt.precipProbability,
      rawModelSnowfallCm: rawModSnow,
      precipPhase: isHourWet ? (pt.precipPhase ?? "none") : "none",
      freezingLevelM: pt.freezingLevelM,
      temp850hPa: pt.temp850hPa,
      temp700hPa: rawT700AtHour,
      capeJkg: pt.cape ?? 0,
      seaSurfaceTempC: sstAtHour,
      provinceCode: resolvedProvinceCode,
      waterBodies: isNationalTrProvince && provinceSpec ? provinceSpec.waterBodies : undefined,
      liveWaterTempC: sstAtHour,
      soundingLevels: sLevels,
      lapseRateCPerKm: dynamicHourLapseCPerKm,
      ensembleTempMembersC: ensTMembers,
      ensemblePairedMembers: ensPairedMembers,
      ...(snowSubBasinId !== undefined ? { subBasinId: snowSubBasinId } : {}),
      ...(snowCoastalDistKm !== undefined ? { coastalDistanceKm: snowCoastalDistKm } : {})
    };
  });

  const snowSimOutputs = simulateCoupledSnowTimeline({
    hours: snowSimInputs,
    antecedentHours: antecedentThermalHours,
    initialSnowpackCm: isNationalTrProvince
      ? (mgmLiveSnowpackCm ?? undefined)
      : isBursaDomain
        ? (bursaScopedLiveSnowpackCm ?? undefined)
        : undefined,
    provinceCode: resolvedProvinceCode,
    locationName: location.name,
    ...(!isCanonicalBursaCenter && (location.district || bursaDistrictProfile?.districtNameTr)
      ? { districtName: location.district ?? bursaDistrictProfile?.districtNameTr }
      : {}),
    ...(!isCanonicalBursaCenter && location.id ? { locationId: location.id } : {}),
    ...(customSnowBands ? { customBands: customSnowBands } : {}),
    ...(snowSubBasinId !== undefined ? { subBasinId: snowSubBasinId } : {}),
    ...(snowCoastalDistKm !== undefined ? { coastalDistanceKm: snowCoastalDistKm } : {}),
    waterBodies: isNationalTrProvince
      ? provinceSpec?.waterBodies
      : isBursaDistrictMode && bursaDistrictProfile && bursaDistrictProfile.waterBodies.length === 0
        ? []
        : undefined,
    liveWaterTempC: isNationalTrProvince
      ? primaryLiveWaterTempC
      : isCanonicalBursaCenter ||
          Boolean(isBursaDistrictMode && bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA"))
        ? (marmaraSstBundle?.currentSstC ?? null)
        : null
  });

  // Faz K1: Live 3D Bursa Snow-Line Tomography + Scoped L4 Cryo Recording
  const bursa3dTomography = isBursaDomain
    ? solveBursa3dSnowLineTomography({
        meshStations: bursaMesh?.stations ?? [],
        metarObservations:
          mos.report.stations ?? (mos.report.station ? [mos.report.station] : []),
        liveSnowRows: bursaLiveSnowRows,
        modelBaselineSnowLineM: snowSimOutputs[0]?.snowLineElevationM ?? null
      })
    : null;

  if (isBursaDomain && liveBursaSurface !== null && hourly[0]) {
    recordBursaCryoPrecipSample(bursaCryoScope, {
      locKey: bursaCryoLocKey,
      utcHourKey: originUtcKey,
      observedAtMs: exactNowUtcMs,
      regime: initialRegimeNow,
      gaugeMmHr: liveBursaSurface.precipRateMmHr,
      predictedMmHr: originPreCryoNwpPrecipMm ?? hourly[0].precipitation
    });
  }
  if (
    isBursaDomain &&
    bursa3dTomography &&
    bursa3dTomography.hasActivePrecipBracket &&
    bursa3dTomography.observedSnowLineM !== null &&
    snowSimOutputs[0]
  ) {
    recordBursaCryoSnowLineSample(bursaCryoScope, {
      locKey: bursaCryoLocKey,
      utcHourKey: originUtcKey,
      observedAtMs: exactNowUtcMs,
      observedSnowLineM: bursa3dTomography.observedSnowLineM,
      predictedSnowLineM: snowSimOutputs[0].snowLineElevationM
    });
  }

  const simByTimeMap = new Map<string, SimulatedSnowHourOutput>();
  const lightningByTimeMap = new Map<string, LightningHourPhysicsResult>();
  const liveMetarHasTs =
    (mos.anchor.active && Boolean(mos.anchor.wxFlags?.isThunderstorm)) ||
    (mos.report.stations ?? (mos.report.station ? [mos.report.station] : [])).some(
      (st) => st.ageMinutes <= 75 && st.distanceKm <= 45 && Boolean(st.wxFlags?.isThunderstorm)
    );

  let runningLiquidRainMm = 0;
  for (let idxAll = 0; idxAll < all360Hours.length; idxAll++) {
    const pt = all360Hours[idxAll] as ExtendedHourlyPoint;
    const sim = snowSimOutputs[idxAll];
    const simIn = snowSimInputs[idxAll];
    const stormCtx = rawStormContexts[idxAll];
    if (!sim) continue;
    simByTimeMap.set(pt.time, sim);
    if (simIn.verticalVelocity700Ms !== undefined) {
      pt.verticalVelocity700Ms = simIn.verticalVelocity700Ms;
    }

    if (idxAll < 48 && sim.dekStatus !== "none") {
      activeMicroclimateTagSet.add("DEK_LAKE_EFFECT");
    }

    const hasLivePrecipAtHour = idxAll <= 1 && liveMetarHasPrecip;
    const isHourWet =
      isWetActiveSample(pt.precipitation, sim.airSnowCm) || hasLivePrecipAtHour;
    const activePhase: PrecipPhase = isHourWet ? sim.refinedPhase : "none";
    const activeType: PrecipType = !isHourWet
      ? "none"
      : activePhase === "snow" || (activePhase === "sleet" && sim.airSnowCm >= 0.15)
        ? "snow"
        : activePhase === "none"
          ? "none"
          : "rain";

    const wmoAgreeRatio =
      stormCtx && stormCtx.wmoTotalModels > 0
        ? stormCtx.wmoStormAgreeCount / stormCtx.wmoTotalModels
        : 0;
    const priorConvectivePct =
      pt.precipitation >= 0.1 || pt.precipProbability >= 25
        ? Math.round(
            Math.max(
              wmoAgreeRatio * 85,
              (stormCtx?.ensCapeProb500 ?? 0) * (pt.precipitation >= 0.25 ? 0.65 : 0.35)
            )
          )
        : Math.round(wmoAgreeRatio * 45);

    const rawWmoCode = stormCtx?.rawWmoCode ?? pt.weatherCode;
    const lpiRaw = nowcastHourlyLpi.get(pt.time.slice(0, 13)) ?? null;
    const ltEval = evaluateHourLightningPhysics({
      temp2mC: pt.temperature,
      wetBulbC: pt.wetBulbC ?? simIn.wetBulbC,
      precipMmHr: pt.precipitation,
      precipProbPct: pt.precipProbability,
      precipPhase: activePhase,
      capeJkg: pt.cape ?? 0,
      liftedIndex: pt.liftedIndex,
      lpiJkg: lpiRaw,
      stormLightningProbPct: priorConvectivePct,
      wmoCode: rawWmoCode,
      wmoStormAgreeCount: stormCtx?.wmoStormAgreeCount,
      rawWmoCode,
      temp850hPa: pt.temp850hPa,
      temp700hPa: simIn.temp700hPa,
      dekStatus: sim.dekStatus,
      dekDeltaTC: sim.dekDeltaTSst850C,
      windGustsKmh: pt.windGusts,
      soundingLevels: simIn.soundingLevels,
      elevationM: cityElevationM,
      liveMetarTs: idxAll <= 1 && liveMetarHasTs
    });
    lightningByTimeMap.set(pt.time, ltEval);

    const snowSwePart = sim.slr > 0 ? (sim.airSnowCm * 10) / sim.slr : 0;
    const liqPart = Math.max(0, pt.precipitation - snowSwePart);
    if (idxAll < 240) {
      runningLiquidRainMm += liqPart;
    }

    const customSnowDeltaM = hourCustomSnowLineDeltaByTime.get(pt.time) ?? 0;
    const baseAdjustedSnowLineM =
      customSnowDeltaM !== 0
        ? Math.max(0, Math.round(sim.snowLineElevationM + customSnowDeltaM))
        : sim.snowLineElevationM;

    const hasLiveBursaTomography = Boolean(
      isBursaDomain &&
        idxAll <= 12 &&
        bursa3dTomography?.hasActivePrecipBracket &&
        bursa3dTomography.observedSnowLineM !== null
    );
    const hasLearnedBursaSnowBias = Boolean(
      isBursaDomain &&
        idxAll <= 24 &&
        bursaCryoSnowLineBias &&
        bursaCryoSnowLineBias.sampleCount >= 2 &&
        bursaCryoSnowLineBias.snowLineBiasM !== 0
    );
    const cryoKalmanSnow =
      hasLiveBursaTomography || hasLearnedBursaSnowBias
        ? applyKalmanSnowLineAssimilation({
            leadHour: idxAll,
            modelSnowLineM: baseAdjustedSnowLineM,
            modelWetBulbZeroM: sim.wetBulbZeroM,
            modelFreezingLevelM:
              pt.freezingLevelM ??
              (typeof sim.freezingLevelM === "number" && Number.isFinite(sim.freezingLevelM)
                ? Math.round(sim.freezingLevelM)
                : null),
            observedSnowLineM: hasLiveBursaTomography
              ? bursa3dTomography!.observedSnowLineM
              : null,
            tomographyConfidence: bursa3dTomography?.confidence ?? "medium",
            hasActivePrecipBracket: hasLiveBursaTomography,
            learnedSnowLineBiasM: hasLearnedBursaSnowBias
              ? bursaCryoSnowLineBias!.snowLineBiasM
              : 0
          })
        : null;

    const rawAdjustedSnowLineM = cryoKalmanSnow
      ? cryoKalmanSnow.assimilatedSnowLineM
      : baseAdjustedSnowLineM;
    const rawAdjustedTw0M = cryoKalmanSnow
      ? cryoKalmanSnow.assimilatedWetBulbZeroM
      : sim.wetBulbZeroM;

    if (!isCanonicalBursaCenter) {
      const candidateFrzM =
        cryoKalmanSnow?.assimilatedFreezingLevelM ??
        pt.freezingLevelM ??
        (typeof sim.freezingLevelM === "number" && Number.isFinite(sim.freezingLevelM)
          ? Math.round(sim.freezingLevelM)
          : null);
      const orderedLevels = enforceSnowAndFreezingOrder({
        freezingLevelM: candidateFrzM,
        snowLineM: rawAdjustedSnowLineM,
        wetBulbZeroM: rawAdjustedTw0M,
        surfaceTempC: pt.temperature,
        cityElevationM
      });
      pt.freezingLevelM = orderedLevels.freezingLevelM;
      pt.snowLineElevationM = orderedLevels.snowLineM ?? rawAdjustedSnowLineM;
      pt.wetBulbZeroM = orderedLevels.wetBulbZeroM ?? rawAdjustedTw0M;
    } else {
      pt.snowLineElevationM = rawAdjustedSnowLineM;
      pt.wetBulbZeroM = rawAdjustedTw0M;
      if (cryoKalmanSnow && cryoKalmanSnow.assimilatedFreezingLevelM !== null) {
        pt.freezingLevelM = cryoKalmanSnow.assimilatedFreezingLevelM;
      }
    }
    if (cryoKalmanSnow && cryoKalmanSnow.appliedDeltaM !== 0) {
      sim.snowLineElevationM = pt.snowLineElevationM;
      sim.wetBulbZeroM = pt.wetBulbZeroM;
    }

    pt.meltingEnergyJkg = sim.meltingEnergyJkg;
    pt.precipPhase = activePhase;
    pt.potentialPrecipPhase = sim.potentialPhase;
    pt.precipType = activeType;
    pt.rainAccum = Number(runningLiquidRainMm.toFixed(1));
    pt.snowAccum = sim.cumulativeAirSnowCm;
    pt.airSnowCm = isHourWet ? sim.airSnowCm : 0;
    pt.airSnowProbPct = sim.airSnowProbPct;
    pt.groundSnowCm = isHourWet ? sim.groundSnowCm : 0;
    pt.roadSnowCm = isHourWet ? sim.roadSnowCm : 0;
    pt.snowpackDepthCm = sim.snowpackDepthCm;
    pt.roadSnowDepthCm = sim.roadSnowDepthCm;
    pt.groundAccumSnowCm = sim.cumulativeGroundSnowCm;
    pt.soilTempC = sim.soilTempC;
    pt.roadTempC = sim.roadTempC;
    pt.snowSlr = sim.slr;
    pt.snowQualityTr = sim.snowQualityTr;
    pt.icingRisk = sim.icingRisk;
    pt.blowingSnowRisk = sim.blowingSnowRisk;
    pt.dekStatus = sim.dekStatus;
    pt.elevationSnowBands = sim.elevationBands.map((b, bIdx) => ({
      ...b,
      isReferenceBand: customSnowBands?.[bIdx]
        ? customSnowBands[bIdx].isReferenceBand
        : b.elevationM === cityElevationM
    }));

    pt.lightningProbPct = ltEval.lightningProbPct;
    pt.lpiJkg = ltEval.lpiEffectiveJkg;
    pt.lightningFlashesPerMin = ltEval.flashesPerMin;
    pt.cgFractionPct = ltEval.cgFractionPct;
    pt.isThundersnow = ltEval.isThundersnow;

    if (!isHourWet) {
      if (
        pt.weatherCode >= 51 &&
        !(ltEval.lightningProbPct >= 55 && pt.weatherCode >= 95)
      ) {
        pt.weatherCode =
          pt.cloudCover >= 78 ? 3 : pt.cloudCover >= 38 ? 2 : pt.cloudCover >= 15 ? 1 : 0;
      }
      const drySkyLabel = mapWmoCodeToLabel(pt.weatherCode);
      if (pt.precipProbability >= 22) {
        const wetHint =
          (pt.wetBulbC ?? pt.temperature) <= 0.2
            ? "Kar İhtimali"
            : (pt.wetBulbC ?? pt.temperature) <= 1.6
              ? "Sulu Kar İhtimali"
              : "Yağış İhtimali";
        pt.condition = `${drySkyLabel} (${wetHint})`;
      } else {
        pt.condition = drySkyLabel;
      }
    } else {
      if (ltEval.isThundersnow) {
        pt.weatherCode = Math.max(pt.weatherCode, 95);
      } else if (activePhase === "hail") {
        pt.weatherCode = pt.weatherCode === 99 || pt.precipitation >= 15 ? 99 : 96;
      } else if (ltEval.lightningProbPct >= 55 && pt.precipitation >= 0.4) {
        pt.weatherCode = Math.max(pt.weatherCode, 95);
      } else if (activePhase === "freezing_rain") {
        pt.weatherCode = pt.precipitation >= 1.5 ? 67 : 66;
      } else if (activePhase === "sleet") {
        if (pt.weatherCode < 51) {
          pt.weatherCode = pt.precipitation >= 2.0 ? 61 : 51;
        }
      } else if (
        activePhase === "rain" &&
        ((pt.weatherCode >= 71 && pt.weatherCode <= 77) ||
          pt.weatherCode === 85 ||
          pt.weatherCode === 86 ||
          pt.weatherCode < 51)
      ) {
        pt.weatherCode =
          pt.precipitation >= 7.5
            ? 65
            : pt.precipitation >= 2.5
              ? 63
              : pt.precipitation >= 0.4
                ? 61
                : 51;
      } else if (activePhase === "snow" && pt.weatherCode < 71) {
        pt.weatherCode =
          (pt.airSnowCm ?? 0) >= 2.0 || pt.precipitation >= 2.2
            ? 75
            : (pt.airSnowCm ?? 0) >= 0.5 || pt.precipitation >= 0.5
              ? 73
              : 71;
      }

      const hrIntensity = classifyHourlyPrecipIntensity({
        precipMm: Math.max(0.05, pt.precipitation),
        snowCm: pt.airSnowCm,
        precipPhase: activePhase,
        weatherCode: pt.weatherCode,
        capeJkg: pt.cape ?? undefined,
        lightningProbPct: ltEval.lightningProbPct,
        isThundersnow: ltEval.isThundersnow,
        blowingSnowRisk: pt.blowingSnowRisk,
        isWet: true
      });
      pt.condition = hrIntensity.fullLabelTr || mapWmoCodeToLabel(pt.weatherCode);
    }
  }

  // Compute sub-hourly & sensor-fused `current` scalars BEFORE radar reconciliation & canonical point
  const curUtcKey = timesUtcDates[startIdx]
    ? tzResolver.localIsoToUtcHourKey(times[startIdx])
    : new Date().toISOString().slice(0, 13) + ":00";

  const curTempSnap = readExtendedModelSnapshot("temperature_2m", curUtcKey);
  const curPressSnap = readExtendedModelSnapshot("pressure_msl", curUtcKey);
  const curWindSnap = readExtendedModelSnapshot("wind_speed_10m", curUtcKey);
  const curT850Snap = readExtendedModelSnapshot("temperature_850hPa", curUtcKey, true);
  const curPrecipSnap = readExtendedModelSnapshot("precipitation", curUtcKey);
  const curCapeSnap = readExtendedModelSnapshot("cape", curUtcKey);

  const activeModels = CORE_MODEL_KEYS.filter(
    (k) => curTempSnap[k] !== null && curTempSnap[k] !== undefined
  ).map((k) => CORE_MODEL_META[k].label);

  // Persist calibrated 168-hour trajectory lock for active synoptic cycle (province-isolated shard!)
  if (
    !hybridStreamFailed &&
    activeModels.length >= 4 &&
    Object.keys(currentCycleHourLocks).length > 0
  ) {
    saveCalibratedRunToLedger(ledgerLocKey, {
      cycleId: activeCycleId,
      createdAtMs: exactNowUtcMs,
      regime: initialRegimeNow,
      hours: currentCycleHourLocks
    });
  }

  const tempSpreadC = spreadOf(curTempSnap);
  const pressureSpreadHpa = spreadOf(curPressSnap);
  const curDiurnalBin = Math.min(
    3,
    Math.max(0, Math.floor((((startLocalHour % 24) + 24) % 24) / 6))
  );
  const curEnsIdx = ensIndex.utcIndex.get(curUtcKey);
  const curEnsTempWeighted = readEnsembleRowWithWeights(
    ensIndex.tempCols,
    ensIndex.tempColWeights,
    curEnsIdx
  );
  const curEnsTempStats = curEnsTempWeighted
    ? computeEnsembleDistStats(curEnsTempWeighted.values, curEnsTempWeighted.weights)
    : null;
  const curCalibratedSpreadC = computeCalibratedWeightedSpread({
    snapshot: curTempSnap,
    weights: mos.shortRangeWeights.temperature,
    biases: Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [
        k,
        mos.biases[k].tempPersistentBiasC +
          mos.biases[k].tempTransientBiasC +
          0.72 * mos.biases[k].tempDiurnalBiasC[curDiurnalBin]
      ])
    ),
    ensembleIqr: curEnsTempStats ? curEnsTempStats.p75 - curEnsTempStats.p25 : null
  });
  const curCalibratedPressSpread = computeCalibratedWeightedSpread({
    snapshot: curPressSnap,
    weights: mos.shortRangeWeights.pressure,
    biases: Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [k, mos.biases[k].pressKalmanBiasHpa])
    )
  });
  const curPrecipConsensusPrelim = computePrecipConsensus(curPrecipSnap);
  const curStepConsistency = consistencyTrack[0];
  const curAccuracyBreakdown = computeIntrinsicAccuracyIndex({
    leadHours: 0,
    activeModelCount: hybridStreamFailed ? 1 : activeModels.length,
    ensembleMemberCount: curEnsTempWeighted?.values.length ?? ensIndex.memberCount,
    verificationMode: mos.report.mode,
    verifiedStationCount: mos.summary.stationCount,
    matchedVerificationHours: mos.report.matchedHours,
    nowcastKalmanGain: mos.anchor.tempKalmanGain,
    bestTempUbRmseC: bestVerifiedTempUbRmseC,
    isBursaEmosActive:
      isBursaEmosSkillActive ||
      Boolean(isNationalTrProvince && provinceSpec?.calibrationTier === "TIER_A_WMO"),
    radarAvailable: radarNowcast.radarAvailable,
    calibratedTempSpreadC: curCalibratedSpreadC,
    calibratedPressureSpreadHpa: curCalibratedPressSpread,
    wetModelFraction:
      curPrecipConsensusPrelim.totalModels > 0
        ? curPrecipConsensusPrelim.agreeingModels / curPrecipConsensusPrelim.totalModels
        : null,
    precipProbPct: hourly[0]?.precipProbability ?? 0,
    precipSpreadMmHr: Math.max(
      0,
      curPrecipConsensusPrelim.maxMm - curPrecipConsensusPrelim.minMm
    ),
    microclimateUncertaintyC: bursaMicroclimateUncC,
    runLockCount: curStepConsistency?.consecutiveRunLockCount,
    stabilityGrade: curStepConsistency?.stabilityGrade,
    hysteresisDamped: curStepConsistency?.hysteresisDamped,
    freshnessStatus: liveDegradedCount > 0 ? "degraded" : "live",
    degradedStreamCount: liveDegradedCount
  });
  const confidencePct = curAccuracyBreakdown.totalPct;

  const firstHourRaw = hourly[0];
  const secondHourRaw = hourly[1] ?? firstHourRaw;
  const rawUncorrectedTemp = blendHybridParameter(
    curTempSnap,
    mos.shortRangeWeights.temperature,
    Number(cur.temperature_2m ?? firstHourRaw?.temperature ?? 0)
  );

  const subHourlyModelTemp = firstHourRaw
    ? (1 - subHourFrac) * firstHourRaw.temperature +
      subHourFrac * (secondHourRaw?.temperature ?? firstHourRaw.temperature)
    : rawUncorrectedTemp;
  const hybridCurTemp = Number(
    (liveBursaSurface !== null
      ? 0.94 * liveBursaSurface.tempC + 0.06 * subHourlyModelTemp
      : liveNationalSurface !== null
        ? 0.92 * liveNationalSurface.tempC + 0.08 * subHourlyModelTemp
        : subHourlyModelTemp
    ).toFixed(1)
  );

  const nowcastTempDeltaC = Number((hybridCurTemp - rawUncorrectedTemp).toFixed(2));
  mos.summary.nowcastTempDeltaC = nowcastTempDeltaC;
  if (mos.report.calibration) {
    mos.report.calibration.nowcastTempDeltaC = nowcastTempDeltaC;
  }

  const hybridCurDew = Number(
    Math.min(
      hybridCurTemp,
      liveBursaSurface?.dewPointC ??
        liveNationalSurface?.dewPointC ??
        firstHourRaw?.dewPoint ??
        Number(cur.dew_point_2m ?? 0)
    ).toFixed(1)
  );
  const hybridCurRh = Math.round(relativeHumidityFromDewPoint(hybridCurTemp, hybridCurDew));
  const rawCurApparent = Number(
    cur.apparent_temperature ?? firstHourRaw?.apparentTemperature ?? hybridCurTemp
  );
  const hybridCurApparent = Number(
    (rawCurApparent + (hybridCurTemp - Number(cur.temperature_2m ?? hybridCurTemp))).toFixed(1)
  );
  const pNow = Number(
    (
      liveBursaSurface?.pressureMslHpa ??
      liveNationalSurface?.pressureMslHpa ??
      firstHourRaw?.pressure ??
      Number(cur.pressure_msl ?? 1013)
    ).toFixed(1)
  );
  const hybridCurWind = Number(
    (liveBursaSurface?.windSpeedKt !== null && liveBursaSurface?.windSpeedKt !== undefined
      ? 0.7 * (liveBursaSurface.windSpeedKt * 1.852) + 0.3 * (firstHourRaw?.windSpeed ?? 0)
      : liveNationalSurface?.windSpeedKmh !== null && liveNationalSurface?.windSpeedKmh !== undefined
        ? 0.7 * liveNationalSurface.windSpeedKmh + 0.3 * (firstHourRaw?.windSpeed ?? 0)
        : firstHourRaw?.windSpeed ?? Number(cur.wind_speed_10m ?? 0)
    ).toFixed(1)
  );
  const hybridCurGust = Math.max(
    hybridCurWind,
    liveNationalSurface?.windGustKmh ?? 0,
    firstHourRaw?.windGusts ?? Number(cur.wind_gusts_10m ?? hybridCurWind)
  );
  const hybridCurDir =
    liveBursaSurface?.windDirDeg ??
    liveNationalSurface?.windDirDeg ??
    firstHourRaw?.windDirection ??
    Number(cur.wind_direction_10m ?? 0);

  const liveSurfacePrecipMmHr =
    liveBursaSurface?.precipRateMmHr ??
    (liveNationalSurface?.isPrecipitatingNow ? liveNationalSurface.precip1hMm : null);
  const hybridCurPrecip =
    radarNowcast.radarAvailable && radarNowcast.currentRainRateMmHr > 0
      ? Number(
          (
            0.70 * radarNowcast.currentRainRateMmHr +
            0.30 * (liveSurfacePrecipMmHr ?? firstHourRaw?.precipitation ?? 0)
          ).toFixed(2)
        )
      : liveBursaSurface?.isPrecipitatingNow
        ? liveBursaSurface.precipRateMmHr
        : liveNationalSurface?.isPrecipitatingNow
          ? liveNationalSurface.precip1hMm
          : firstHourRaw?.precipitation ?? 0;

  const curPrecipConsensus =
    firstHourRaw?.precipConsensus ?? computePrecipConsensus(curPrecipSnap);

  const pPrevUtcDate = new Date(startHourUtcMs - 3 * 3600000);
  const prevUtcKey = pPrevUtcDate.toISOString().slice(0, 16);
  const prevPressSnap = readExtendedModelSnapshot("pressure_msl", prevUtcKey);
  const pPrevIdx = Math.max(0, startIdx - 3);
  const pPrev = blendKalmanCorrectedScalar({
    snapshot: prevPressSnap,
    mos,
    param: "pressure",
    leadHour: 0,
    localHour: Number(times[pPrevIdx]?.slice(11, 13) ?? 0),
    fallback: Number(hourlyRaw.pressure_msl?.[pPrevIdx] ?? pNow)
  });
  const pressureDelta3h = Number((pNow - pPrev).toFixed(1));

  const curSolarElev = Number(
    computeSolarElevationDeg(location.lat, location.lon, new Date(exactNowUtcMs)).toFixed(1)
  );
  const curUv = firstHourRaw?.uvIndex ?? 0;

  // 3-RING DOPPLER + METAR PROXIMITY RADAR & RECONCILIATION
  const hour0LtBase =
    (firstHourRaw ? lightningByTimeMap.get(firstHourRaw.time) : undefined) ?? {
      lightningProbPct: firstHourRaw?.lightningProbPct ?? 0,
      lpiEffectiveJkg: firstHourRaw?.lpiJkg ?? 0,
      flashesPerMin: firstHourRaw?.lightningFlashesPerMin ?? 0,
      cgFractionPct: firstHourRaw?.cgFractionPct ?? 25,
      isThundersnow: Boolean(firstHourRaw?.isThundersnow)
    };
  const hour1LtBase = secondHourRaw
    ? (lightningByTimeMap.get(secondHourRaw.time) ?? null)
    : null;

  const lightningRadar = buildLightningProximityRadar({
    updatedAtIso: radarNowcast.generatedAtIso || new Date(exactNowUtcMs).toISOString(),
    radarAvailable: radarNowcast.radarAvailable,
    currentRadarDbz: radarNowcast.currentDbzOverTarget,
    radarCells: radarNowcast.convectiveCells ?? [],
    metarStations:
      mos.report.stations ?? (mos.report.station ? [mos.report.station] : []),
    hour0Lightning: hour0LtBase,
    hour1Lightning: hour1LtBase,
    surfaceTempC: hybridCurTemp,
    dekStatus: firstHourRaw?.dekStatus ?? "none"
  });

  const reconciledNowLt = reconcileNowLightningWithRadar({
    modelHour0ProbPct: hour0LtBase.lightningProbPct,
    modelHour0FlashesPerMin: hour0LtBase.flashesPerMin,
    lightningRadar,
    radarAvailable: radarNowcast.radarAvailable,
    currentRadarDbz: radarNowcast.currentDbzOverTarget
  });

  if (firstHourRaw) {
    firstHourRaw.lightningProbPct = reconciledNowLt.hour0ProbPct;
    firstHourRaw.lightningFlashesPerMin = reconciledNowLt.hour0FlashesPerMin;
    const updatedH0Lt: LightningHourPhysicsResult = {
      ...hour0LtBase,
      lightningProbPct: reconciledNowLt.hour0ProbPct,
      flashesPerMin: reconciledNowLt.hour0FlashesPerMin
    };
    lightningByTimeMap.set(firstHourRaw.time, updatedH0Lt);
  }

  for (let idxAll = 0; idxAll < all360Hours.length; idxAll++) {
    const pt = all360Hours[idxAll];
    const ctx = rawStormContexts[idxAll];
    const sEval = evaluateHourlyStormRisk({
      time: pt.time,
      hourLabel: pt.hourLabel,
      dayLabel: pt.dayLabel,
      capeFused: ctx?.capeFused ?? (pt.cape ?? 0),
      sounding: ctx?.sounding ?? null,
      ensCapeProb500: ctx?.ensCapeProb500 ?? 0,
      ensGustP50: ctx?.ensGustP50 ?? null,
      ensGustP90: ctx?.ensGustP90 ?? null,
      ensGustProb55: ctx?.ensGustProb55 ?? 0,
      ensGustProb75: ctx?.ensGustProb75 ?? 0,
      windSpeedKmh: pt.windSpeed,
      windGustsKmh: pt.windGusts,
      precipitationMm: pt.precipitation,
      precipP90Mm: pt.precipConsensus.p90Mm ?? pt.precipitation,
      precip3hAccumMm: ctx?.precip3hAccumMm ?? pt.precipitation,
      wmoStormAgreeCount: ctx?.wmoStormAgreeCount ?? 0,
      wmoTotalModels: ctx?.wmoTotalModels ?? 0,
      weatherCode: pt.weatherCode,
      pressureDelta3h: ctx?.pressureDelta3h ?? 0,
      pressureDelta6h: ctx?.pressureDelta6h ?? 0,
      lightningPotential: ctx?.lightningPotential ?? null,
      liveMetarWx: ctx?.liveMetarWx ?? null,
      canonicalLightningProbPct: pt.lightningProbPct ?? 0,
      isThundersnow: Boolean(pt.isThundersnow)
    });
    pt.stormScore = sEval.score;
    pt.isStorm = sEval.isStorm;
    if (idxAll < 168) {
      hourlyStormEvals.push(sEval);
    }
  }

  let nominalHour0: HourlyPoint | undefined = hourly[0]
    ? { ...hourly[0] }
    : undefined;
  const sim0 = nominalHour0 ? simByTimeMap.get(nominalHour0.time) : undefined;

  const canonicalNow = buildCanonicalNowPoint({
    nominalHour0,
    sim0,
    curTimeIso: curTimeStr,
    subHourFrac,
    temperature: hybridCurTemp,
    apparentTemperature: hybridCurApparent,
    dewPoint: hybridCurDew,
    humidity: hybridCurRh,
    tempBand: firstHourTempBand,
    pressure: pNow,
    pressureDelta3h,
    windSpeed: hybridCurWind,
    windGusts: hybridCurGust,
    windDirection: hybridCurDir,
    cloudCover: Math.round(Number(cur.cloud_cover ?? nominalHour0?.cloudCover ?? 0)),
    visibilityKm: nominalHour0?.visibilityKm ?? 15,
    uvIndex: curUv,
    precipitation: hybridCurPrecip,
    precipConsensus: curPrecipConsensus,
    rawCurWeatherCode: Number(cur.weather_code ?? 0),
    rawCurIsDay: typeof cur.is_day === "number" ? cur.is_day : undefined,
    curSolarElev,
    reconciledNowLt,
    lightningRadar,
    hour0StormCtx: rawStormContexts[0]
  });

  if (!isCanonicalBursaCenter && canonicalNow.hour0) {
    const h0RecFrzM = reconcileCanonicalFreezingLevelM({
      surfaceTempC: canonicalNow.hour0.temperature,
      cityElevationM,
      soundingAboveGround: hourlySoundings[0] ?? initialSounding,
      rawFreezingLevelM: canonicalNow.hour0.freezingLevelM,
      snowLineM: canonicalNow.hour0.snowLineElevationM ?? null,
      lapseRateCPerKm: snowEngineLapseCPerKm
    });
    const h0Ordered = enforceSnowAndFreezingOrder({
      freezingLevelM: h0RecFrzM,
      snowLineM: canonicalNow.hour0.snowLineElevationM,
      wetBulbZeroM: canonicalNow.hour0.wetBulbZeroM,
      surfaceTempC: canonicalNow.hour0.temperature,
      cityElevationM
    });
    canonicalNow.hour0.freezingLevelM = h0Ordered.freezingLevelM;
    canonicalNow.hour0.snowLineElevationM =
      h0Ordered.snowLineM ?? canonicalNow.hour0.snowLineElevationM;
    canonicalNow.hour0.wetBulbZeroM =
      h0Ordered.wetBulbZeroM ?? canonicalNow.hour0.wetBulbZeroM;
    canonicalNow.current.snowLineElevationM = canonicalNow.hour0.snowLineElevationM;
  }

  if (canonicalNow.hour0 && hourly.length > 0) {
    hourly[0] = canonicalNow.hour0;
    hourlyStormEvals[0] = canonicalNow.nowStormEval;
    hourlyPrecipTrack[0] = canonicalNow.current.precipitation;
  }

  // 15-Minute High-Resolution Nowcast Series (+6h)
  let minutely15: Minutely15Point[] = [];
  if (min15Raw && Array.isArray(min15Raw.time)) {
    const mTimes: string[] = min15Raw.time;
    const baseHour0 = nominalHour0 ?? hourly[0];
    const min15StartIdx = (() => {
      if (!forecastFromSynopticCube) return 0;
      const qMin = Math.floor(
        (Number.isFinite(parsedCurMinutes) ? parsedCurMinutes : 0) / 15
      ) * 15;
      const curQuarterIso = `${curTimeStr.slice(0, 14)}${String(qMin).padStart(2, "0")}`;
      return mTimes.findIndex((t) => String(t) >= curQuarterIso);
    })();
    const min15EndIdx =
      min15StartIdx >= 0
        ? Math.min(mTimes.length, min15StartIdx + 24)
        : 0;
    for (let j = Math.max(0, min15StartIdx); j < min15EndIdx; j++) {
      const relJ = j - Math.max(0, min15StartIdx);
      const tStr = String(mTimes[j]);
      const mTemp = Number(
        (
          Number(min15Raw.temperature_2m?.[j] ?? baseHour0?.temperature ?? 0) +
          firstHourTempShiftC * Math.exp(-relJ / 16)
        ).toFixed(1)
      );
      const raw15Mm = Math.max(0, Number(min15Raw.precipitation?.[j] ?? 0));
      const offsetMin = relJ * 15;
      const radarSlice15 =
        offsetMin < 180 && radarNowcast.radarAvailable
          ? radarNowcast.steps5Min.filter(
              (s) => s.offsetMinutes >= offsetMin && s.offsetMinutes < offsetMin + 15
            )
          : [];
      const radarEq15Mm =
        radarSlice15.length > 0
          ? (radarSlice15.reduce((a, s) => a + s.rainRateMmHr, 0) / radarSlice15.length) * 0.25
          : null;
      const wRad15 =
        radarEq15Mm !== null ? 0.78 * Math.exp(-offsetMin / 120) : 0;
      const mPrecip = Number(
        ((1 - wRad15) * raw15Mm + wRad15 * (radarEq15Mm ?? 0)).toFixed(2)
      );
      const is15Wet = isWetActiveSample(mPrecip * 4);
      const mSnow = is15Wet
        ? Number(Math.max(0, Number(min15Raw.snowfall?.[j] ?? 0)).toFixed(2))
        : 0;
      const mRain = mSnow > 0 ? 0 : mPrecip;
      const mGust = Number(Math.max(0, Number(min15Raw.wind_gusts_10m?.[j] ?? 0)).toFixed(1));
      const mCode = Number(min15Raw.weather_code?.[j] ?? 0);
      const mCapeRaw = min15Raw.cape?.[j];
      const mLpiRaw = min15Raw.lightning_potential?.[j];

      const min15UpperTempC =
        !isCanonicalBursaCenter && cityElevationM >= 1450
          ? (hourlySoundings[0]?.find(
              (lv) =>
                !(lv as { isSurface?: boolean }).isSurface &&
                lv.altitudeM >= cityElevationM + 150
            )?.temperature ?? null)
          : (baseHour0?.temp850hPa ?? null);

      const pPhase = classifyPrecipPhase({
        temperatureC: mTemp,
        humidityPct: baseHour0?.humidity ?? 65,
        precipitationMm: is15Wet ? mPrecip * 4 : 0,
        snowfallCm: mSnow,
        weatherCode: mCode,
        temp850hPa: min15UpperTempC,
        freezingLevelM: baseHour0?.freezingLevelM ?? null,
        elevationM: cityElevationM,
        mucape: typeof mCapeRaw === "number" ? mCapeRaw : baseHour0?.cape ?? 0
      });

      minutely15.push({
        time: tStr,
        label: tStr.slice(11, 16),
        temperature: mTemp,
        precipitation: mPrecip,
        rain: mRain,
        snowfall: mSnow,
        windGusts: mGust,
        cape: typeof mCapeRaw === "number" && Number.isFinite(mCapeRaw) ? Math.round(mCapeRaw) : null,
        lightningPotential:
          typeof mLpiRaw === "number" && Number.isFinite(mLpiRaw)
            ? Number(mLpiRaw.toFixed(1))
            : null,
        weatherCode: mCode,
        precipPhase: is15Wet ? pPhase.precipPhase : "none"
      });
    }
  }

  const firstHourVirgaVeto = Boolean(
    firstHourVertPhys &&
      firstHourVertPhys.precipMultiplier === 0 &&
      firstHourBursaDistrictMechanism !== "UPSLOPE_OROGRAPHIC"
  );
  const hasAnyVirgaVeto0To6 =
    firstHourVirgaVeto || hourlyVirgaVetoFlags.slice(0, 7).some(Boolean);

  const reconciledMin15Mass = reconcileMinutely15AndHourlyMass({
    minutely15,
    hourly,
    subHourOffsetFrac: subHourFrac,
    nominalHour0,
    current: canonicalNow.current,
    radarConfirmedWet: Boolean(
      radarNowcast.radarAvailable && radarNowcast.currentRainRateMmHr >= 0.08
    ),
    virgaVetoed: hasAnyVirgaVeto0To6
      ? hourlyVirgaVetoFlags.length >= 7
        ? hourlyVirgaVetoFlags.slice(0, 7)
        : firstHourVirgaVeto
      : false,
    elapsedHour0ObservedMm:
      liveSurfacePrecipMmHr !== null
        ? Number((subHourFrac * liveSurfacePrecipMmHr).toFixed(2))
        : null
  });

  minutely15 = reconciledMin15Mass.minutely15;
  const maxReconciledHourIdx = Math.min(6, hourly.length - 1);
  for (let k = 0; k <= maxReconciledHourIdx; k++) {
    const recH = reconciledMin15Mass.hourly[k];
    const isRecWet = isWetActiveSample(recH.precipitation, recH.airSnowCm);
    const syncedSnowProb =
      !isRecWet && recH.precipProbability < 15 ? 0 : (recH.airSnowProbPct ?? 0);
    recH.airSnowProbPct = syncedSnowProb;
    if (recH.precipConsensus) {
      const safeRecP90 = Number(
        Math.max(recH.precipitation, recH.precipConsensus.p90Mm ?? recH.precipitation).toFixed(2)
      );
      recH.precipConsensus = {
        ...recH.precipConsensus,
        ...(recH.precipConsensus.p75Mm !== undefined
          ? {
              p75Mm: Number(
                Math.min(
                  safeRecP90,
                  Math.max(recH.precipitation, recH.precipConsensus.p75Mm)
                ).toFixed(2)
              )
            }
          : {}),
        p90Mm: safeRecP90,
        maxMm: Number(Math.max(recH.precipConsensus.maxMm, safeRecP90).toFixed(2))
      };
    }
    if (recH.elevationSnowBands) {
      recH.elevationSnowBands = recH.elevationSnowBands.map((b) =>
        b.isReferenceBand
          ? {
              ...b,
              tempMeanC: Number(recH.temperature.toFixed(1)),
              wetBulbMeanC: Number(
                (recH.wetBulbC ?? wetBulbStullC(recH.temperature, recH.humidity)).toFixed(1)
              ),
              precipPhase: recH.precipPhase ?? "none",
              snowProbPct: syncedSnowProb,
              airSnowCm: recH.airSnowCm ?? 0,
              groundSnowCm: recH.groundSnowCm ?? 0,
              roadSnowCm: recH.roadSnowCm ?? 0,
              maxSnowpackCm: recH.snowpackDepthCm ?? b.maxSnowpackCm
            }
          : b
      );
    }
    hourly[k] = recH;
    hourlyPrecipTrack[k] = recH.precipitation;
    if (!isRecWet) {
      const prevSim = simByTimeMap.get(recH.time);
      if (
        prevSim &&
        (k > 0 || !isWetActiveSample(reconciledMin15Mass.nominalHour0?.precipitation ?? 0))
      ) {
        simByTimeMap.set(recH.time, {
          ...prevSim,
          refinedPhase: "none",
          airSnowProbPct: syncedSnowProb,
          airSnowCm: 0,
          airSnowP90Cm: 0,
          groundSnowCm: 0,
          groundSnowP90Cm: 0,
          roadSnowCm: 0,
          rawAirSnowCm: 0,
          rawAirSnowP90Cm: 0,
          rawGroundSnowCm: 0,
          rawGroundSnowP90Cm: 0,
          rawRoadSnowCm: 0,
          airSnowCmRaw: 0,
          airSnowP90CmRaw: 0,
          groundSnowCmRaw: 0,
          groundSnowP90CmRaw: 0,
          roadSnowCmRaw: 0
        });
      }
    }
  }
  nominalHour0 = reconciledMin15Mass.nominalHour0;
  if (nominalHour0?.precipConsensus) {
    const safeNomP90 = Number(
      Math.max(
        nominalHour0.precipitation,
        nominalHour0.precipConsensus.p90Mm ?? nominalHour0.precipitation
      ).toFixed(2)
    );
    nominalHour0 = {
      ...nominalHour0,
      precipConsensus: {
        ...nominalHour0.precipConsensus,
        ...(nominalHour0.precipConsensus.p75Mm !== undefined
          ? {
              p75Mm: Number(
                Math.min(
                  safeNomP90,
                  Math.max(nominalHour0.precipitation, nominalHour0.precipConsensus.p75Mm)
                ).toFixed(2)
              )
            }
          : {}),
        p90Mm: safeNomP90,
        maxMm: Number(Math.max(nominalHour0.precipConsensus.maxMm, safeNomP90).toFixed(2))
      }
    };
  }
  if (reconciledMin15Mass.current) {
    canonicalNow.current = {
      ...reconciledMin15Mass.current,
      snowLineElevationM:
        hourly[0]?.snowLineElevationM ?? reconciledMin15Mass.current.snowLineElevationM
    };
  }

  const stormAssessment = buildStormAssessment(
    hourlyStormEvals.slice(0, 48),
    hourlyPrecipTrack.slice(0, 48)
  );

  // 6. CALIBRATED 15-DAY FORECAST (`daily[0..14]`)
  const hourlyPrecisionMap = new Map<string, HourlyPoint>();
  const hourlyByTimeMap = new Map<string, HourlyPoint>();
  for (let idxH = 0; idxH < hourly.length; idxH++) {
    const pt = idxH === 0 && nominalHour0 ? nominalHour0 : hourly[idxH];
    if (idxH < 168) {
      hourlyPrecisionMap.set(pt.time, pt);
    }
    hourlyByTimeMap.set(pt.time, pt);
  }
  for (const pt of extendedSynopticHours) {
    hourlyByTimeMap.set(pt.time, pt);
  }
  const todayLedgerExtremes = getTodayObservedExtremesFromLedger(ledgerLocKey, todayDateYmd);
  const originBursaLedgerRecorded =
    liveBursaSurface !== null && Number.isFinite(liveBursaSurface.tempC);
  const originBursaLedgerPrecipMm = originBursaLedgerRecorded
    ? Math.max(0, liveBursaSurface.precipRateMmHr)
    : 0;
  const bursaDistrictLedgerHoursExclOrigin = Math.max(
    0,
    todayLedgerExtremes.observedHours - (originBursaLedgerRecorded ? 1 : 0)
  );
  const bursaDistrictLedgerPrecipExclOriginMm = originBursaLedgerRecorded
    ? Math.max(
        0,
        Number((todayLedgerExtremes.precipSumMm - originBursaLedgerPrecipMm).toFixed(2))
      )
    : todayLedgerExtremes.precipSumMm;

  const bursaCanonical17116TodayMm =
    !isBursaDistrictMode && isBursaDomain
      ? (bursaMesh?.stations.find(
          (s) =>
            (s.station.id === "WMO_17116" || s.station.mgmIstNo === 17116) &&
            s.qcWeight > 0.3 &&
            s.precipToday00Mm !== null &&
            s.precipToday00Mm !== undefined &&
            Number.isFinite(s.precipToday00Mm) &&
            s.precipToday00Mm >= 0
        )?.precipToday00Mm ?? null)
      : null;
  const bursaGaugeTodayMm = isBursaDomain
    ? (bursaCanonical17116TodayMm ?? computeBursaDistrictGaugeTodayMm(bursaMesh, location))
    : null;
  const nationalGaugeTodayMm =
    nationalMgmMesh?.stations
      .filter((s) => s.qcWeight > 0.3 && s.precip24HrMm !== null && s.precip24HrMm !== undefined)
      .sort((a, b) => b.qcWeight - a.qcWeight)[0]?.precip24HrMm ?? null;
  const hasLiveTodayRain = isBursaDomain
    ? bursaGaugeTodayMm !== null ||
      (bursaDistrictLedgerHoursExclOrigin > 0 &&
        bursaDistrictLedgerPrecipExclOriginMm > 0)
    : false;

  const rawTimeToIndex = new Map<string, number>();
  times.forEach((t, idx) => {
    if (!rawTimeToIndex.has(t)) rawTimeToIndex.set(t, idx);
  });

  const activeMgmTodayMaxC = isBursaDomain
    ? mgmForecasts?.todayObservedMaxC
    : nationalMgmForecasts?.todayObservedMaxC;
  const activeMgmTodayMinC = isBursaDomain
    ? mgmForecasts?.todayObservedMinC
    : nationalMgmForecasts?.todayObservedMinC;

  const dailyDates: string[] = dailyRaw.time ?? [];
  const daily: DailyPoint[] = dailyDates.slice(0, 15).map((dateStr, dIdx) => {
    let minT = Infinity;
    let maxT = -Infinity;
    let minP10 = Infinity;
    let minP90 = Infinity;
    let maxP10 = -Infinity;
    let maxP90 = -Infinity;
    let precipSum = 0;
    let precipP90Sum = 0;
    let pastTodayModelMm = 0;
    let remainingTodayFromNowMm = 0;
    let remainingTodayFromNowP90Mm = 0;
    let maxPop = 0;
    let maxWind = 0;
    let maxGust = 0;
    let maxStormScore = 0;
    let maxHourlyMm = 0;
    let maxCapeJkg = 0;
    let dominantPhase: PrecipPhase = "none";
    let matchedDayHours = 0;
    const dayGrades: Array<"LOCKED" | "CONVERGING" | "WATCH"> = [];
    let prevDayHourUtcMs: number | undefined;

    for (let hh = 0; hh < 24; hh++) {
      const localIso = `${dateStr}T${String(hh).padStart(2, "0")}:00`;
      const existingH = dIdx < 7 ? hourlyPrecisionMap.get(localIso) : hourlyByTimeMap.get(localIso);
      if (existingH) {
        prevDayHourUtcMs = tzResolver.localIsoToUtcDate(localIso, prevDayHourUtcMs).getTime();
        matchedDayHours++;
        if (existingH.temperature < minT) minT = existingH.temperature;
        if (existingH.temperature > maxT) maxT = existingH.temperature;
        if (existingH.tempP10 !== undefined && existingH.tempP10 < minP10) minP10 = existingH.tempP10;
        if (existingH.tempP90 !== undefined && existingH.tempP90 < minP90) minP90 = existingH.tempP90;
        if (existingH.tempP10 !== undefined && existingH.tempP10 > maxP10) maxP10 = existingH.tempP10;
        if (existingH.tempP90 !== undefined && existingH.tempP90 > maxP90) maxP90 = existingH.tempP90;
        if (dIdx === 0 && isBursaDomain && hasLiveTodayRain && hh === startLocalHour) {
          const remH0Mm = reconciledMin15Mass.remainingHour0MassMm;
          const fullH0P90 = Math.max(
            existingH.precipitation,
            existingH.precipConsensus.p90Mm ?? existingH.precipitation
          );
          precipSum += remH0Mm;
          precipP90Sum += Math.max(
            remH0Mm,
            Number((fullH0P90 * reconciledMin15Mass.remainingHour0Fraction).toFixed(2))
          );
        } else {
          precipSum += existingH.precipitation;
          precipP90Sum += Math.max(
            existingH.precipitation,
            existingH.precipConsensus.p90Mm ?? existingH.precipitation
          );
        }
        if (dIdx === 0 && isNationalTrProvince) {
          if (hh === startLocalHour) {
            pastTodayModelMm += reconciledMin15Mass.elapsedHour0MassMm;
            remainingTodayFromNowMm += reconciledMin15Mass.remainingHour0MassMm;
            const fullH0P90 = Math.max(
              existingH.precipitation,
              existingH.precipConsensus.p90Mm ?? existingH.precipitation
            );
            remainingTodayFromNowP90Mm += Math.max(
              reconciledMin15Mass.remainingHour0MassMm,
              Number((fullH0P90 * reconciledMin15Mass.remainingHour0Fraction).toFixed(2))
            );
          } else if (hh > startLocalHour) {
            remainingTodayFromNowMm += existingH.precipitation;
            remainingTodayFromNowP90Mm += Math.max(
              existingH.precipitation,
              existingH.precipConsensus.p90Mm ?? existingH.precipitation
            );
          } else {
            pastTodayModelMm += existingH.precipitation;
          }
        }
        maxHourlyMm = Math.max(maxHourlyMm, existingH.precipitation);
        maxCapeJkg = Math.max(maxCapeJkg, existingH.cape ?? 0);
        maxPop = Math.max(maxPop, existingH.precipProbability);
        maxWind = Math.max(maxWind, existingH.windSpeed);
        maxGust = Math.max(maxGust, existingH.windGusts);
        maxStormScore = Math.max(maxStormScore, existingH.stormScore ?? 0);
        if (existingH.stabilityGrade) dayGrades.push(existingH.stabilityGrade);
        if (existingH.precipPhase === "hail") dominantPhase = "hail";
        else if (existingH.precipPhase === "freezing_rain" && dominantPhase !== "hail")
          dominantPhase = "freezing_rain";
        else if (
          existingH.precipPhase === "snow" &&
          dominantPhase !== "hail" &&
          dominantPhase !== "freezing_rain"
        )
          dominantPhase = "snow";
        else if (
          existingH.precipPhase === "sleet" &&
          dominantPhase !== "hail" &&
          dominantPhase !== "snow"
        )
          dominantPhase = "sleet";
        else if (existingH.precipPhase === "rain" && dominantPhase === "none") dominantPhase = "rain";
        continue;
      }

      const utcDate = tzResolver.localIsoToUtcDate(localIso, prevDayHourUtcMs);
      prevDayHourUtcMs = utcDate.getTime();
      const uKey = utcDate.toISOString().slice(0, 16);
      const hIdx = utcTimeIndex.get(uKey);
      const rawPastIdx = rawTimeToIndex.get(localIso);

      if (hIdx === undefined) {
        if (dIdx === 0 && hh < startLocalHour && rawPastIdx !== undefined) {
          const rT = Number(hourlyRaw.temperature_2m?.[rawPastIdx] ?? NaN);
          if (Number.isFinite(rT)) {
            matchedDayHours++;
            if (rT < minT) minT = rT;
            if (rT > maxT) maxT = rT;
          }
          const rP = Math.max(0, Number(hourlyRaw.precipitation?.[rawPastIdx] ?? 0));
          maxHourlyMm = Math.max(maxHourlyMm, rP);
          if (!hasLiveTodayRain) {
            precipSum += rP;
            precipP90Sum += rP;
          }
          if (isNationalTrProvince) {
            pastTodayModelMm += rP;
          }
          maxPop = Math.max(
            maxPop,
            Number(hourlyRaw.precipitation_probability?.[rawPastIdx] ?? 0)
          );
          maxWind = Math.max(
            maxWind,
            Number(hourlyRaw.wind_speed_10m?.[rawPastIdx] ?? 0)
          );
        }
        continue;
      }

      const leadH = Math.max(0, Math.round((utcDate.getTime() - exactNowUtcMs) / 3600000));
      const tSnap = readExtendedModelSnapshot("temperature_2m", uKey);
      const pSnap = readExtendedModelSnapshot("precipitation", uKey);
      const wSnap = readExtendedModelSnapshot("wind_speed_10m", uKey);

      const eIdx = ensIndex.utcIndex.get(uKey);
      const eT = readEnsembleRow(ensIndex.tempCols, eIdx);
      const eP = readEnsembleRow(ensIndex.precipCols, eIdx);
      const eTStats = eT ? computeEnsembleDistStats(eT) : null;

      const tKalman = blendKalmanCorrectedScalar({
        snapshot: tSnap,
        mos,
        param: "temperature",
        leadHour: leadH,
        localHour: hh,
        fallback: Number(dailyRaw.temperature_2m_max?.[dIdx] ?? 15),
        ensembleP50: eTStats?.p50 ?? null
      });
      const tBursa = isCanonicalBursaCenter
        ? predictBursaTrainedTempC({
            leadHours: leadH,
            utcDate,
            localHourTrt: hh,
            tempSnapshot: tSnap,
            precipSnapshot: pSnap,
            neighborMedians: getBursaNeighborMedians(uKey, tKalman),
            targetElevationM: cityElevationM,
            lapseRateCPerKm: effectiveLapsePerKm
          })
        : null;
      const pastHourSolarElev = computeSolarElevationDeg(
        location.lat,
        location.lon,
        utcDate
      );
      const tCal =
        tBursa !== null
          ? tBursa +
            computeBursaDistrictMicroclimateOffsetC({
              targetLat: location.lat,
              targetLon: location.lon,
              targetElevationM: cityElevationM,
              base17116TempC: tBursa,
              localHour: hh,
              isNight: pastHourSolarElev < -3,
              cloudCoverPct: 35,
              windSpeedKmh: 10,
              windDirDeg: 0,
              marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
              mgmDistrictDay: mgmForecasts?.dailyDistrict.get(dateStr) ?? null
            })
          : isBursaDistrictMode && bursaDistrictProfile?.ring === "INNER_EMOS"
            ? evaluateBursaInnerRingHourlyTemp({
                profile: bursaDistrictProfile,
                leadHours: leadH,
                utcDate,
                localHourTrt: hh,
                isNight: pastHourSolarElev <= 0,
                tempSnapshot: tSnap,
                precipSnapshot: pSnap,
                neighborMedians: getBursaNeighborMedians(uKey, tKalman),
                localNwpConsensusC: tKalman,
                targetElevationM: cityElevationM,
                inputsAlreadyAt100m: false,
                lapseRateCPerKm: effectiveLapsePerKm,
                marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
                mgmDistrictDay: mgmForecasts?.dailyDistrict.get(dateStr) ?? null
              }).temperatureC
            : isNationalTrProvince && provinceSpec && !hybridStreamFailed
            ? evaluateProvinceCalibratedHour({
                leadHours: leadH,
                localHour: hh,
                month: utcDate.getUTCMonth() + 1,
                spec: provinceSpec,
                bundle: provinceCalibration ?? undefined,
                tempSnapshot: tSnap,
                targetMetadata: resolvedNationalTargetMeta ?? undefined,
                targetPoint: {
                  lat: location.lat,
                  lon: location.lon,
                  elevationM: cityElevationM
                },
                centerElevationM: provinceSpec.primaryCenter.demVerifiedElevationM,
                distFromCenterKm: resolvedNationalTargetMeta?.distFromPrimaryCenterKm,
                targetElevationM: cityElevationM,
                referenceElevationM: cityElevationM,
                liveKalmanMos: mos
              }).temperatureC
            : tKalman;

      matchedDayHours++;
      if (tCal < minT) minT = tCal;
      if (tCal > maxT) maxT = tCal;

      const wLead = getLeadTimeWeights(
        mos.shortRangeWeights.precipitation,
        mos.mediumRangeWeights.precipitation,
        leadH
      );
      const rawFallbackPastMm =
        rawPastIdx !== undefined
          ? Math.max(0, Number(hourlyRaw.precipitation?.[rawPastIdx] ?? 0))
          : 0;
      const fpBase = fusePrecipitationHour({
        detSnapshot: pSnap,
        detWeights: wLead,
        ensembleMembersMm: eP,
        rawPrecipFallbackMm: rawFallbackPastMm,
        rawPopFallbackPct: Number(dailyRaw.precipitation_probability_max?.[dIdx] ?? 0),
        leadHour: leadH
      });
      if (dIdx === 0 && hh < startLocalHour) {
        if (!hasLiveTodayRain) {
          precipSum += fpBase.precipitationMm;
          precipP90Sum += Math.max(
            fpBase.precipitationMm,
            fpBase.consensus.p90Mm ?? fpBase.precipitationMm
          );
        }
        if (isNationalTrProvince) {
          pastTodayModelMm += fpBase.precipitationMm;
        }
      } else {
        precipSum += fpBase.precipitationMm;
        precipP90Sum += Math.max(
          fpBase.precipitationMm,
          fpBase.consensus.p90Mm ?? fpBase.precipitationMm
        );
        if (dIdx === 0 && isNationalTrProvince && hh >= startLocalHour) {
          remainingTodayFromNowMm += fpBase.precipitationMm;
          remainingTodayFromNowP90Mm += Math.max(
            fpBase.precipitationMm,
            fpBase.consensus.p90Mm ?? fpBase.precipitationMm
          );
        }
      }
      maxHourlyMm = Math.max(maxHourlyMm, fpBase.precipitationMm);
      maxPop = Math.max(maxPop, fpBase.precipProbabilityPct);
      const wCal = blendKalmanCorrectedScalar({
        snapshot: wSnap,
        mos,
        param: "wind",
        leadHour: leadH,
        localHour: hh,
        fallback: 0
      });
      maxWind = Math.max(maxWind, wCal);
    }

    const rawMax = Number(dailyRaw.temperature_2m_max?.[dIdx] ?? 0);
    const rawMin = Number(dailyRaw.temperature_2m_min?.[dIdx] ?? 0);
    const rawPrecipSum = Number(dailyRaw.precipitation_sum?.[dIdx] ?? 0);
    const rawPopMax = Number(dailyRaw.precipitation_probability_max?.[dIdx] ?? 0);
    const rawWindMax = Number(dailyRaw.wind_speed_10m_max?.[dIdx] ?? 0);

    let finalMax = matchedDayHours >= 8 && Number.isFinite(maxT) ? maxT : rawMax;
    let finalMin = matchedDayHours >= 8 && Number.isFinite(minT) ? minT : rawMin;
    let nationalDay0Rec: ReturnType<typeof reconcileNationalDay0PrecipAndHours> | null = null;

    if (dIdx === 0) {
      maxStormScore = Math.max(maxStormScore, canonicalNow.current.stormScore ?? 0);
      maxHourlyMm = Math.max(maxHourlyMm, canonicalNow.current.precipitation);
      if (isNationalTrProvince) {
        nationalDay0Rec = reconcileNationalDay0PrecipAndHours({
          targetLat: location.lat,
          targetLon: location.lon,
          targetElevationM: cityElevationM,
          centerElevationM: provinceSpec?.primaryCenter.demVerifiedElevationM ?? null,
          provinceCode: nationalProvinceCode ?? undefined,
          matchedDayHours,
          localHour: startLocalHour,
          localMinute: Number.isFinite(parsedCurMinutes) ? parsedCurMinutes : 0,
          sumTodayHourlyMm: precipSum,
          sumTodayHourlyP90Mm: precipP90Sum,
          pastTodayHourlyMm: Number(pastTodayModelMm.toFixed(2)),
          remainingTodayFromNowMm: Number(remainingTodayFromNowMm.toFixed(2)),
          remainingTodayFromNowP90Mm: Number(remainingTodayFromNowP90Mm.toFixed(2)),
          stations: nationalMgmMesh?.stations ?? null,
          ledgerTodayPrecipMm: todayLedgerExtremes.precipSumMm,
          ledgerObservedHours: todayLedgerExtremes.observedHours,
          hourlyMinTempC: Number.isFinite(minT) ? minT : null,
          hourlyMaxTempC: Number.isFinite(maxT) ? maxT : null,
          currentTempC: canonicalNow.current.temperature,
          ledgerMinTempC: todayLedgerExtremes.minTempC,
          ledgerMaxTempC: todayLedgerExtremes.maxTempC,
          mgmTodayObservedMinC: activeMgmTodayMinC ?? null,
          mgmTodayObservedMaxC: activeMgmTodayMaxC ?? null,
          rawDailyMinTempC: rawMin,
          rawDailyMaxTempC: rawMax,
          rawDailyPrecipSumMm: rawPrecipSum,
          hourlyMaxPopPct: maxPop,
          rawDailyPopMaxPct: rawPopMax,
          hourlyMaxWindKmh: maxWind,
          hourlyMaxGustKmh: maxGust > 0 ? maxGust : null,
          rawDailyWindMaxKmh: rawWindMax
        });
        if (nationalDay0Rec.reconciledMaxTempC !== null) {
          finalMax = nationalDay0Rec.reconciledMaxTempC;
        }
        if (nationalDay0Rec.reconciledMinTempC !== null) {
          finalMin = nationalDay0Rec.reconciledMinTempC;
        }
      } else {
        finalMax = Math.max(finalMax, canonicalNow.current.temperature);
        finalMin = Math.min(finalMin, canonicalNow.current.temperature);
        if (todayLedgerExtremes.maxTempC !== null) {
          finalMax = Math.max(finalMax, todayLedgerExtremes.maxTempC);
        }
        if (todayLedgerExtremes.minTempC !== null) {
          finalMin = Math.min(finalMin, todayLedgerExtremes.minTempC);
        }
        if (
          activeMgmTodayMaxC !== null &&
          activeMgmTodayMaxC !== undefined &&
          Math.abs(activeMgmTodayMaxC - finalMax) <= 3.5
        ) {
          finalMax = Math.max(finalMax, 0.5 * finalMax + 0.5 * activeMgmTodayMaxC);
        }
        if (
          activeMgmTodayMinC !== null &&
          activeMgmTodayMinC !== undefined &&
          Math.abs(activeMgmTodayMinC - finalMin) <= 3.5
        ) {
          finalMin = Math.min(finalMin, 0.5 * finalMin + 0.5 * activeMgmTodayMinC);
        }
        if (hasLiveTodayRain) {
          const obsTodayRain = isBursaDomain
            ? (bursaGaugeTodayMm !== null
                ? bursaGaugeTodayMm
                : Number(
                    (
                      bursaDistrictLedgerPrecipExclOriginMm +
                      reconciledMin15Mass.elapsedHour0MassMm
                    ).toFixed(2)
                  ))
            : (nationalGaugeTodayMm ?? todayLedgerExtremes.precipSumMm);
          precipSum += Math.max(0, obsTodayRain ?? 0);
          precipP90Sum += Math.max(0, obsTodayRain ?? 0);
        }
      }
    }

    if (finalMin > finalMax) {
      const mid = (finalMin + finalMax) * 0.5;
      finalMin = mid;
      finalMax = mid;
    }

    const finalPrecip = nationalDay0Rec
      ? nationalDay0Rec.reconciledPrecipMm
      : matchedDayHours >= 8
        ? Number(precipSum.toFixed(1))
        : Number(rawPrecipSum.toFixed(1));
    const finalPop = nationalDay0Rec
      ? nationalDay0Rec.reconciledPopPct
      : matchedDayHours >= 8
        ? Math.round(maxPop)
        : Math.round(rawPopMax);
    const finalWind = nationalDay0Rec
      ? nationalDay0Rec.reconciledWindMaxKmh
      : matchedDayHours >= 8
        ? Math.round(maxWind)
        : Math.round(rawWindMax);

    let code = Number(dailyRaw.weather_code?.[dIdx] ?? 0);
    if (finalPrecip < 0.2 && finalPop < 42 && code >= 51) {
      code = 3;
    } else if (finalPrecip >= 1.0 && code < 51) {
      code = dominantPhase === "snow" ? 73 : 61;
    }

    const lockedDayFrac =
      dayGrades.length > 0
        ? dayGrades.filter((g) => g === "LOCKED").length / dayGrades.length
        : dIdx <= 2
          ? 1
          : 0.5;
    const dayStability: "LOCKED" | "CONVERGING" | "WATCH" =
      lockedDayFrac >= 0.65
        ? "LOCKED"
        : dayGrades.some((g) => g === "CONVERGING" || g === "LOCKED")
          ? "CONVERGING"
          : "WATCH";

    const dayClim =
      isBursaDistrictMode && bursaDistrictProfile
        ? computeBursaDistrictDailyClimatology({
            profile: bursaDistrictProfile,
            dateYmdOrDoy: dateStr,
            targetElevationM: cityElevationM
          })
        : computeDailyClimatologyNormals({
            lat: location.lat,
            lon: location.lon,
            elevationM: cityElevationM,
            dateYmd: dateStr,
            provinceCode: resolvedProvinceCode
          });
    const finalMaxRounded = Number(finalMax.toFixed(1));
    const finalMinRounded = Number(finalMin.toFixed(1));
    const tempAnomalyC = Number(
      (0.5 * (finalMaxRounded + finalMinRounded) - dayClim.normalMeanC).toFixed(1)
    );

    const dayBimodals: Array<BimodalEnsembleClusterResult | null | undefined> = [];
    const dayConfs: number[] = [];
    let maxDayModels = dIdx < 7 ? activeModels.length : 3;
    let maxDayEns = ensIndex.memberCount;
    const dayTemps12to16: number[] = [];
    const nightTemps02to06: number[] = [];
    let sinDirSum = 0;
    let cosDirSum = 0;

    for (let hh = 0; hh < 24; hh++) {
      const lIso = `${dateStr}T${String(hh).padStart(2, "0")}:00`;
      const hPt = hourlyByTimeMap.get(lIso);
      if (hPt) {
        if (hh >= 12 && hh <= 16) dayTemps12to16.push(hPt.temperature);
        if (hh >= 2 && hh <= 6) nightTemps02to06.push(hPt.temperature);
        const rad = (hPt.windDirection * Math.PI) / 180;
        const wMag = Math.max(1, hPt.windSpeed);
        sinDirSum += Math.sin(rad) * wMag;
        cosDirSum += Math.cos(rad) * wMag;
      }
      if (hourBimodalByTime.has(lIso)) {
        dayBimodals.push(hourBimodalByTime.get(lIso));
      }
      const meta = hourMetaByTime.get(lIso);
      if (meta) {
        dayConfs.push(meta.confidencePct);
        maxDayModels = Math.max(maxDayModels, meta.activeModels);
        if (meta.ensMembers > 0) maxDayEns = meta.ensMembers;
      }
    }

    let daySnowProbMaxPct = 0;
    let dayAirSnowSumCm = 0;
    let maxHourlySnowCm = 0;
    let dayAirSnowP90SumCm = 0;
    let dayGroundSnowSumCm = 0;
    let dayGroundSnowP90SumCm = 0;
    let dayRoadSnowSumCm = 0;
    let dayMaxSnowpackCm = 0;
    let daySlrWeightedSum = 0;
    let daySlrWeight = 0;
    let dayPeakHourSnowCm = -1;
    let dayDominantSnowQuality: SnowQualityLabelTr = "Yok";
    let dayWetMinSnowLineM: number | null = null;
    let dayAnyMinSnowLineM: number | null = null;
    let dayMinSoilTempC = Infinity;
    let dayMinRoadTempC = Infinity;
    let dayIcingMax: RoadIcingRisk = "none";
    let dayBlowingMax: BlowingSnowRisk = "none";
    let dayDekMax: DekSnowStatus = "none";
    let dayLightningProbMax = 0;
    let dayLightningPeakFlashes = 0;
    let dayLpiMax = 0;
    let dayHasThundersnow = false;
    const bandAccumMap = new Map<
      string,
      {
        id: string;
        labelTr: string;
        elevationM: number;
        tempSum: number;
        twSum: number;
        count: number;
        snowProbMax: number;
        airSnowSum: number;
        groundSnowSum: number;
        roadSnowSum: number;
        maxPack: number;
        slrWeighted: number;
        slrW: number;
        peakQuality: SnowQualityLabelTr;
        peakHourAir: number;
        domPhase: PrecipPhase;
      }
    >();

    for (let hh = 0; hh < 24; hh++) {
      const lIso = `${dateStr}T${String(hh).padStart(2, "0")}:00`;
      const hPt = hourlyByTimeMap.get(lIso);
      const simPt = simByTimeMap.get(lIso);
      const ltPt = lightningByTimeMap.get(lIso);
      if (hPt) {
        daySnowProbMaxPct = Math.max(daySnowProbMaxPct, hPt.airSnowProbPct ?? 0);
        const hAirRaw = simPt ? simPt.rawAirSnowCm : (hPt.airSnowCm ?? 0);
        const hAirP90Raw = simPt ? simPt.rawAirSnowP90Cm : hAirRaw;
        const hGndRaw = simPt ? simPt.rawGroundSnowCm : (hPt.groundSnowCm ?? 0);
        const hGndP90Raw = simPt ? simPt.rawGroundSnowP90Cm : hGndRaw;
        const hRdRaw = simPt ? simPt.rawRoadSnowCm : (hPt.roadSnowCm ?? 0);
        dayAirSnowSumCm += hAirRaw;
        if (isWetActiveSample(hPt.precipitation, hAirRaw)) {
          maxHourlySnowCm = Math.max(maxHourlySnowCm, hAirRaw);
        }
        dayAirSnowP90SumCm += hAirP90Raw;
        dayGroundSnowSumCm += hGndRaw;
        dayGroundSnowP90SumCm += hGndP90Raw;
        dayRoadSnowSumCm += hRdRaw;
        dayMaxSnowpackCm = Math.max(dayMaxSnowpackCm, hPt.snowpackDepthCm ?? 0);
        if (hAirRaw > 0 && (hPt.snowSlr ?? 0) > 0) {
          daySlrWeightedSum += (hPt.snowSlr ?? 10) * hAirRaw;
          daySlrWeight += hAirRaw;
        }
        if (
          hAirRaw > dayPeakHourSnowCm &&
          hPt.snowQualityTr &&
          hPt.snowQualityTr !== "Yok"
        ) {
          dayPeakHourSnowCm = hAirRaw;
          dayDominantSnowQuality = hPt.snowQualityTr;
        }
        if (hPt.snowLineElevationM !== null && hPt.snowLineElevationM !== undefined) {
          dayAnyMinSnowLineM =
            dayAnyMinSnowLineM === null
              ? hPt.snowLineElevationM
              : Math.min(dayAnyMinSnowLineM, hPt.snowLineElevationM);
          const isHourMoistureRelevant =
            isWetActiveSample(hPt.precipitation, hPt.airSnowCm) ||
            hPt.precipProbability >= 20 ||
            (hPt.airSnowProbPct ?? 0) >= 12;
          if (isHourMoistureRelevant) {
            dayWetMinSnowLineM =
              dayWetMinSnowLineM === null
                ? hPt.snowLineElevationM
                : Math.min(dayWetMinSnowLineM, hPt.snowLineElevationM);
          }
        }
        if (hPt.soilTempC !== undefined && hPt.soilTempC < dayMinSoilTempC) {
          dayMinSoilTempC = hPt.soilTempC;
        }
        if (hPt.roadTempC !== undefined && hPt.roadTempC < dayMinRoadTempC) {
          dayMinRoadTempC = hPt.roadTempC;
        }
        if (hPt.icingRisk) dayIcingMax = maxIcingRisk(dayIcingMax, hPt.icingRisk);
        if (hPt.blowingSnowRisk)
          dayBlowingMax = maxBlowingSnowRisk(dayBlowingMax, hPt.blowingSnowRisk);
        if (hPt.dekStatus) dayDekMax = maxDekStatus(dayDekMax, hPt.dekStatus);

        if (hPt.elevationSnowBands) {
          for (const b of hPt.elevationSnowBands) {
            let acc = bandAccumMap.get(b.id);
            if (!acc) {
              acc = {
                id: b.id,
                labelTr: b.labelTr,
                elevationM: b.elevationM,
                tempSum: 0,
                twSum: 0,
                count: 0,
                snowProbMax: 0,
                airSnowSum: 0,
                groundSnowSum: 0,
                roadSnowSum: 0,
                maxPack: 0,
                slrWeighted: 0,
                slrW: 0,
                peakQuality: "Yok",
                peakHourAir: -1,
                domPhase: "none"
              };
              bandAccumMap.set(b.id, acc);
            }
            acc.tempSum += b.tempMeanC;
            acc.twSum += b.wetBulbMeanC;
            acc.count += 1;
            acc.snowProbMax = Math.max(acc.snowProbMax, b.snowProbPct);
            acc.airSnowSum += b.airSnowCm;
            acc.groundSnowSum += b.groundSnowCm;
            acc.roadSnowSum += b.roadSnowCm;
            acc.maxPack = Math.max(acc.maxPack, b.maxSnowpackCm);
            if (b.airSnowCm > 0 && b.slr > 0) {
              acc.slrWeighted += b.slr * b.airSnowCm;
              acc.slrW += b.airSnowCm;
            }
            if (b.airSnowCm > acc.peakHourAir && b.snowQualityTr !== "Yok") {
              acc.peakHourAir = b.airSnowCm;
              acc.peakQuality = b.snowQualityTr;
            }
            if (b.precipPhase === "snow") acc.domPhase = "snow";
            else if (b.precipPhase === "freezing_rain" && acc.domPhase !== "snow")
              acc.domPhase = "freezing_rain";
            else if (b.precipPhase === "sleet" && acc.domPhase === "none")
              acc.domPhase = "sleet";
            else if (b.precipPhase === "rain" && acc.domPhase === "none")
              acc.domPhase = "rain";
          }
        }
      }
      if (ltPt) {
        dayLightningProbMax = Math.max(dayLightningProbMax, ltPt.lightningProbPct);
        dayLightningPeakFlashes = Math.max(dayLightningPeakFlashes, ltPt.flashesPerMin);
        dayLpiMax = Math.max(dayLpiMax, ltPt.lpiEffectiveJkg);
        if (ltPt.isThundersnow) dayHasThundersnow = true;
      } else if (hPt?.lightningProbPct !== undefined) {
        dayLightningProbMax = Math.max(dayLightningProbMax, hPt.lightningProbPct);
      }
    }

    if (dIdx === 0) {
      dayLightningProbMax = Math.max(
        dayLightningProbMax,
        reconciledNowLt.hour0ProbPct,
        canonicalNow.current.lightningProbPct ?? 0
      );
      dayLightningPeakFlashes = Math.max(
        dayLightningPeakFlashes,
        reconciledNowLt.hour0FlashesPerMin,
        canonicalNow.current.lightningFlashesPerMin ?? 0
      );
      if (canonicalNow.current.isThundersnow) {
        dayHasThundersnow = true;
      }
      if (
        isWetActiveSample(
          canonicalNow.current.precipitation,
          canonicalNow.current.airSnowCmHr
        )
      ) {
        maxHourlySnowCm = Math.max(
          maxHourlySnowCm,
          canonicalNow.current.airSnowCmHr ?? 0
        );
      }
    }

    const dayElevationBands: ElevationSnowBand[] = Array.from(bandAccumMap.values()).map((acc) => ({
      id: acc.id,
      labelTr: acc.labelTr,
      elevationM: acc.elevationM,
      tempMeanC: Number((acc.tempSum / Math.max(1, acc.count)).toFixed(1)),
      wetBulbMeanC: Number((acc.twSum / Math.max(1, acc.count)).toFixed(1)),
      precipPhase: acc.domPhase,
      snowProbPct: acc.snowProbMax,
      airSnowCm: Number(acc.airSnowSum.toFixed(1)),
      groundSnowCm: Number(acc.groundSnowSum.toFixed(1)),
      roadSnowCm: Number(acc.roadSnowSum.toFixed(1)),
      maxSnowpackCm: Number(acc.maxPack.toFixed(1)),
      slr: acc.slrW > 0 ? Number((acc.slrWeighted / acc.slrW).toFixed(1)) : 0,
      snowQualityTr: acc.peakQuality
    }));

    const avgWindDeg =
      Math.abs(sinDirSum) > 1e-4 || Math.abs(cosDirSum) > 1e-4
        ? (((Math.atan2(sinDirSum, cosDirSum) * 180) / Math.PI) + 360) % 360
        : 0;
    const dayConfidencePct =
      dayConfs.length > 0
        ? Math.round(dayConfs.reduce((a, b) => a + b, 0) / dayConfs.length)
        : Math.max(42, 92 - dIdx * 3.5);

    const roundedDayAirSnow = Number(dayAirSnowSumCm.toFixed(1));
    const roundedDayGroundSnow = Number(dayGroundSnowSumCm.toFixed(1));
    const roundedDayRoadSnow = Number(dayRoadSnowSumCm.toFixed(1));
    const round1Clean = (v: number): number => {
      const r = Number(v.toFixed(1));
      return Object.is(r, -0) ? 0 : r;
    };
    const isDayWet = finalPrecip >= 0.05 || roundedDayAirSnow >= 0.05;
    const effectiveDailyMaxHrMm = isDayWet ? Math.min(Math.max(maxHourlyMm, 0), Math.max(maxHourlyMm, finalPrecip)) : 0;
    const dailyCondition = isDayWet
      ? classifyDailyPrecipIntensity({
          precipSumMm: finalPrecip,
          snowSumCm: roundedDayAirSnow,
          maxHourlyMm: effectiveDailyMaxHrMm,
          maxHourlySnowCm: isDayWet ? maxHourlySnowCm : 0,
          precipPhase: dominantPhase,
          weatherCode: code,
          maxLightningProbPct: dayLightningProbMax,
          maxCapeJkg,
          hasThundersnow: dayHasThundersnow,
          blowingSnowMax: dayBlowingMax,
          isWet: true
        }).fullLabelTr || mapWmoCodeToLabel(code)
      : mapWmoCodeToLabel(code);

    return {
      date: dateStr,
      dayName: formatRelativeDayLabelTr(dateStr, originTodayYmd, "weekday"),
      horizonTier: dIdx < 7 ? "exact" : "synoptic",
      tempMax: finalMaxRounded,
      tempMin: finalMinRounded,
      tempMaxP10: Number.isFinite(maxP10) && maxP10 > -90 ? round1Clean(maxP10) : undefined,
      tempMaxP90: Number.isFinite(maxP90) && maxP90 > -90 ? round1Clean(maxP90) : undefined,
      tempMinP10: Number.isFinite(minP10) && minP10 < 90 ? round1Clean(minP10) : undefined,
      tempMinP90: Number.isFinite(minP90) && minP90 < 90 ? round1Clean(minP90) : undefined,
      tempNormalMax: dayClim.normalMaxC,
      tempNormalMin: dayClim.normalMinC,
      tempAnomalyC,
      daytimeTempC:
        dayTemps12to16.length > 0
          ? Number(
              (dayTemps12to16.reduce((a, b) => a + b, 0) / dayTemps12to16.length).toFixed(1)
            )
          : finalMaxRounded,
      nighttimeTempC:
        nightTemps02to06.length > 0
          ? Number(
              (nightTemps02to06.reduce((a, b) => a + b, 0) / nightTemps02to06.length).toFixed(1)
            )
          : finalMinRounded,
      weatherCode: code,
      condition: dailyCondition,
      precipSum: finalPrecip,
      precipP90: nationalDay0Rec
        ? Number(Math.max(finalPrecip, nationalDay0Rec.reconciledPrecipP90Mm).toFixed(1))
        : matchedDayHours >= 8
          ? Number(Math.max(finalPrecip, precipP90Sum).toFixed(1))
          : undefined,
      precipProbabilityMax: finalPop,
      precipPhase: dominantPhase,
      snowProbMaxPct: daySnowProbMaxPct,
      airSnowSumCm: roundedDayAirSnow,
      airSnowP90Cm: Number(
        Math.max(roundedDayAirSnow, dayAirSnowP90SumCm).toFixed(1)
      ),
      groundSnowSumCm: roundedDayGroundSnow,
      groundSnowP90Cm: Number(
        Math.max(roundedDayGroundSnow, dayGroundSnowP90SumCm).toFixed(1)
      ),
      roadSnowSumCm: roundedDayRoadSnow,
      maxSnowpackDepthCm: Number(dayMaxSnowpackCm.toFixed(1)),
      snowSlrMean:
        daySlrWeight > 0 ? Number((daySlrWeightedSum / daySlrWeight).toFixed(1)) : undefined,
      snowQualityTr: dayDominantSnowQuality,
      minSnowLineM: dayWetMinSnowLineM ?? dayAnyMinSnowLineM,
      minSoilTempC: Number.isFinite(dayMinSoilTempC) ? dayMinSoilTempC : undefined,
      minRoadTempC: Number.isFinite(dayMinRoadTempC) ? dayMinRoadTempC : undefined,
      icingRiskMax: dayIcingMax,
      blowingSnowMax: dayBlowingMax,
      dekStatus: dayDekMax,
      elevationSnowBands: dayElevationBands.length > 0 ? dayElevationBands : undefined,
      windSpeedMax: finalWind,
      windGustMax: nationalDay0Rec
        ? nationalDay0Rec.reconciledWindGustMaxKmh
        : matchedDayHours >= 8
          ? Math.round(maxGust)
          : undefined,
      dominantWindCompass: windDirectionToCompass(avgWindDeg),
      stormScoreMax: maxStormScore > 0 ? maxStormScore : undefined,
      lightningProbMaxPct: dayLightningProbMax,
      lightningPeakFlashesPerMin: Number(dayLightningPeakFlashes.toFixed(1)),
      lpiMaxJkg: Number(dayLpiMax.toFixed(2)),
      hasThundersnow: dayHasThundersnow,
      uvIndexMax: Number(Number(dailyRaw.uv_index_max?.[dIdx] ?? 0).toFixed(1)),
      sunrise: String(dailyRaw.sunrise?.[dIdx] ?? ""),
      sunset: String(dailyRaw.sunset?.[dIdx] ?? ""),
      confidencePct: dayConfidencePct,
      activeModelCount: maxDayModels,
      ensembleMemberCount: maxDayEns,
      bimodalSplit: summarizeDailyBimodalSplits(dayBimodals),
      stabilityGrade: dayStability
    };
  });

  canonicalNow.current.sunrise = daily[0]?.sunrise ?? "";
  canonicalNow.current.sunset = daily[0]?.sunset ?? "";

  // 6B. CALIBRATED SUBSEASONAL OUTLOOK (`Days 16..30`, Province Climatology-Locked!)
  const subseasonal = buildCalibratedSubseasonalOutlook({
    raw: rawSubseasonal,
    calibratedDaily: daily,
    lat: location.lat,
    lon: location.lon,
    elevationM: cityElevationM,
    provinceCode: resolvedProvinceCode,
    id: location.id,
    district: location.district,
    name: location.name
  });

  // 6C. SNOW & LIGHTNING OBSERVATORY SUMMARY
  const total15dAirSnowCm = Number(
    daily.reduce((s, d) => s + (d.airSnowSumCm ?? 0), 0).toFixed(1)
  );
  const total15dGroundSnowCm = Number(
    daily.reduce((s, d) => s + (d.groundSnowSumCm ?? 0), 0).toFixed(1)
  );
  const total15dRoadSnowCm = Number(
    daily.reduce((s, d) => s + (d.roadSnowSumCm ?? 0), 0).toFixed(1)
  );
  const peak15dSnowpackCm = Number(
    daily.reduce((m, d) => Math.max(m, d.maxSnowpackDepthCm ?? 0), 0).toFixed(1)
  );
  const lowest15dSnowLineM = daily.reduce<number | null>((best, d) => {
    if (d.minSnowLineM === null || d.minSnowLineM === undefined) return best;
    const isRelevantDay = isSnowLinePhysicallyRelevant({
      snowLineElevationM: d.minSnowLineM,
      baseElevationM: cityElevationM,
      temperatureC: d.tempMin,
      precipMmHr: d.precipSum / 6,
      precipProbabilityPct: d.precipProbabilityMax,
      airSnowProbPct: d.snowProbMaxPct,
      snowpackDepthCm: d.maxSnowpackDepthCm
    });
    if (!isRelevantDay) return best;
    return best === null ? d.minSnowLineM : Math.min(best, d.minSnowLineM);
  }, null);
  const dekStatus15d = daily.reduce<DekSnowStatus>(
    (acc, d) => maxDekStatus(acc, d.dekStatus ?? "none"),
    "none"
  );
  const maxDekDeltaT = snowSimOutputs.reduce<number | null>((best, s) => {
    if (s.dekDeltaTSst850C === null) return best;
    return best === null ? s.dekDeltaTSst850C : Math.max(best, s.dekDeltaTSst850C);
  }, null);

  const first48Hours = hourly.slice(0, 48);
  const first168Hours = hourly.slice(0, 168);
  const maxIcingRisk48h = first48Hours.reduce<RoadIcingRisk>(
    (acc, h) => maxIcingRisk(acc, h.icingRisk ?? "none"),
    "none"
  );
  const maxBlowingSnow48h = first48Hours.reduce<BlowingSnowRisk>(
    (acc, h) => maxBlowingSnowRisk(acc, h.blowingSnowRisk ?? "none"),
    "none"
  );

  const nextSnowHour = all360Hours.find(
    (h) => (h.airSnowCm ?? 0) >= 0.1 || (h.airSnowProbPct ?? 0) >= 35
  );
  const nextSnowDay = daily.find(
    (d) =>
      (d.airSnowSumCm ?? 0) >= 0.1 ||
      (d.snowProbMaxPct ?? 0) >= 30 ||
      (d.elevationSnowBands?.some((b) => b.airSnowCm >= 0.5) ?? false)
  );
  const hasSubseasonalSnow = Boolean(
    subseasonal?.days.some((sd) => (sd.snowProbPct ?? 0) >= 25 || (sd.airSnowP90Cm ?? 0) >= 0.5)
  );
  const hasAnySnow15d = Boolean(nextSnowDay) || total15dAirSnowCm >= 0.1;

  const peak48hLightningProbPct = first48Hours.reduce(
    (m, h) => Math.max(m, h.lightningProbPct ?? 0),
    Math.max(canonicalNow.current.lightningProbPct ?? 0, reconciledNowLt.hour0ProbPct)
  );
  const peak168hLightningProbPct = first168Hours.reduce(
    (m, h) => Math.max(m, h.lightningProbPct ?? 0),
    peak48hLightningProbPct
  );
  const peak168hFlashesPerMin = Number(
    first168Hours
      .reduce(
        (m, h) => Math.max(m, h.lightningFlashesPerMin ?? 0),
        Math.max(
          canonicalNow.current.lightningFlashesPerMin ?? 0,
          reconciledNowLt.hour0FlashesPerMin
        )
      )
      .toFixed(1)
  );
  const hasThundersnow168h = first168Hours.some((h) => Boolean(h.isThundersnow));
  const nextLightningHour = first168Hours.find((h) => (h.lightningProbPct ?? 0) >= 28);

  const snowAndLightningSummary: SnowAndLightningObservatorySummary = {
    referenceElevationM: cityElevationM,
    soilTempNowC:
      canonicalNow.current.soilTempC ??
      Number((hybridCurTemp * 0.85 + 0.8).toFixed(1)),
    roadTempNowC:
      canonicalNow.current.roadTempC ??
      Number((hybridCurTemp * 0.9 + 1.4).toFixed(1)),
    hasAnySnow15d,
    hasAnySnow30d: hasAnySnow15d || hasSubseasonalSnow,
    nextSnowHourIso: nextSnowHour?.time ?? null,
    nextSnowDateYmd: nextSnowDay?.date ?? null,
    total15dAirSnowCm,
    total15dGroundSnowCm,
    total15dRoadSnowCm,
    peak15dSnowpackCm,
    lowest15dSnowLineM,
    dekStatus15d,
    dekDeltaTSst850C: maxDekDeltaT,
    maxIcingRisk48h,
    maxBlowingSnow48h,
    lightningRadar,
    peak48hLightningProbPct,
    peak168hLightningProbPct,
    peak168hFlashesPerMin,
    hasThundersnow168h,
    nextLightningHourIso: nextLightningHour?.time ?? null
  };

  const aqiCur = aJson?.current ?? {};
  const euAqi = Math.round(Number(aqiCur.european_aqi ?? 20));
  const aqiMeta = mapEuropeanAqi(euAqi);
  const aqValues = {
    pm25: Number(Number(aqiCur.pm2_5 ?? 0).toFixed(1)),
    pm10: Number(Number(aqiCur.pm10 ?? 0).toFixed(1)),
    ozone: Math.round(Number(aqiCur.ozone ?? 0)),
    no2: Number(Number(aqiCur.nitrogen_dioxide ?? 0).toFixed(1)),
    so2: Number(Number(aqiCur.sulphur_dioxide ?? 0).toFixed(1))
  };
  const dom = detectDominantPollutant(aqValues);

  const airQuality: AirQualityDetail = {
    europeanAqi: euAqi,
    categoryIndex: aqiMeta.categoryIndex,
    label: aqiMeta.label,
    dominantPollutant: dom.dominantPollutant,
    dominantValueText: dom.dominantValueText,
    ...aqValues,
    dust: Math.round(Number(aqiCur.dust ?? 0))
  };

  const isLiveVerified =
    mos.report.mode === "live-mgm-mesh" ||
    mos.report.mode === "live-station-48h" ||
    mos.report.mode === "live-station-24h";
  const stIdsText =
    mos.summary.stationIds.length > 0 ? mos.summary.stationIds.join(" + ") : "WMO";
  const ensLabel =
    ensIndex.memberCount > 0 ? `${ensIndex.memberCount}-Üye AI+EPS` : "10-Model NWP";

  // Build zero-leakage dynamic attributions for TR-16 vs 80-Province Bespoke vs GLOBAL
  const activeProvinceWeights =
    isNationalTrProvince && provinceCalibration
      ? provinceCalibration.temperature[
          startMonth1To12 === 12 || startMonth1To12 <= 2
            ? "DJF"
            : startMonth1To12 <= 5
              ? "MAM"
              : startMonth1To12 <= 8
                ? "JJA"
                : "SON"
        ].d0_1.weights
      : mos.shortRangeWeights.temperature;

  const attributions: HybridSourceAttribution[] = isBursaDomain
    ? [
        {
          parameter: "2m Sıcaklık & İlçe Mikrokliması",
          primaryEngine: isBursaEmosActive
            ? "ATMOS v5.0 Bursa Zero-Drift EMOS+GBDT"
            : topModelLabel(mos.shortRangeWeights.temperature),
          weightsLabel: formatWeightsLabel(mos.shortRangeWeights.temperature),
          standardRef: isBursaEmosActive
            ? `WMO 17116 (17.472s / 2 Yıl) L1-EMOS + GBDT + 19-İlçe MGM + ${ensLabel}`
            : isLiveVerified
              ? `48s Çoklu İstasyon (${stIdsText}) Kalman/Diurnal MOS + UBRMSE²`
              : `10-Model + ${ensLabel} + Bolton (1980)`,
          reason: isBursaEmosActive
            ? "Bursa Merkez (17116) 17.472 saatlik 2-yıllık arşivle eğitilen ölçek-değişmez L1-EMOS + Ağaç + 19-ilçe MGM mikroklima + 212-üye bimodal kümeleme motoru; alt-saatlik faz kaymasını ve gürültülü koşu zıplamalarını sıfırlar."
            : "Çoklu model gündüz/gece fazlı Kalman sapma düzeltmesinden geçirilir; 0–6s aralığında canlı sensör asimile edilir."
        },
        {
          parameter: "Yağış, Radar Nowcast & Faz",
          primaryEngine: "Zoom-8 G/R Radar + Spatio-Temporal GBDT",
          weightsLabel: `${ensLabel} PM-QM · 9-Nokta Stencil · MGM ALARO`,
          standardRef: "Fulton-Brandes G/R + Ebert (2001) PM-QM + Stull (2011) Tw",
          reason:
            "İlk 3 saatte Zoom-8 RainViewer radarı canlı MGM plüvyometreleriyle kalibre edilir; 3–7. günlerde ±2s pencere + 9-nokta komşuluk GBDT ile cephe kaymaları yakalanır ve Lodos virga çiselemesi elenir."
        },
        {
          parameter: "Koşu Tutarlılığı (Anti-Flip-Flop)",
          primaryEngine: "Kalibre dProg/dt Histerezis Kilidi",
          weightsLabel: "8 Model × 4 Koşu · 2/3 Kanıt Kapısı · Kalıcı Defter",
          standardRef: "ECMWF/WMO dProg/dt + Ashman D Bimodal Kümeleme",
          reason:
            "Kalibre tahminler önceki sinoptik döngülerle elma-elma karşılaştırılır; fiziksel kanıtı olmayan tekil 06Z/18Z model savrulmaları %72 oranında bastırılır."
        },
        {
          parameter: "Şiddetli Fırtına & Oraj Motoru",
          primaryEngine: "ATMOS-Core v5 SPC/ESTOFEX",
          weightsLabel: "MUCAPE · Bunkers SRH · SCP · DCAPE",
          standardRef: `Çoklu Model CAPE + ${ensLabel} Hamle/CAPE + 15dk Nowcast`,
          reason:
            "Gece/cephe orajları için MUCAPE, dönen fırtınalar için 0–3 km SRH/SCP ve ani hamle için DCAPE birleşik 0–100 tehdit skoruna çevrilir."
        },
        isBursaDistrictMode && bursaDistrictProfile
          ? bursaDistrictProfile.subBasin === "SOUTH_ULUDAG_MOUNTAIN"
            ? {
                parameter: "Barometrik Basınç, Sırt Akışı & Rüzgar",
                primaryEngine: topModelLabel(mos.shortRangeWeights.pressure),
                weightsLabel: formatWeightsLabel(mos.shortRangeWeights.pressure),
                standardRef: `${bursaDistrictProfile.nameTr} MGM#${bursaDistrictProfile.mgmSondurumIstNo} Barometrik Kalman + Sırt Rüzgarı + P90 Hamle`,
                reason: `${bursaDistrictProfile.nameTr} (${cityElevationM} m) irtifa basıncı, orografik sırt hızlanması ve 212-üye P90 fırtına hamlesi.`
              }
            : !bursaDistrictProfile.waterBodies.includes("MARMARA_SEA")
              ? {
                  parameter: "İndirgenmiş Basınç, Havza Kanalı & Rüzgar",
                  primaryEngine: topModelLabel(mos.shortRangeWeights.pressure),
                  weightsLabel: formatWeightsLabel(mos.shortRangeWeights.pressure),
                  standardRef: `${bursaDistrictProfile.nameTr} MGM#${bursaDistrictProfile.mgmSondurumIstNo} QNH Kalman + Vadi/Havza Rüzgarı + P90 Hamle`,
                  reason: `${bursaDistrictProfile.nameTr} havza istasyonları ile kalibre edilmiş basınç eğilimi, soğuk hava kaması / geçit rüzgarı ve 212-üye P90 hamlesi.`
                }
              : {
                  parameter: "Deniz Seviyesi Basıncı & Kıyı/Geçit Rüzgarı",
                  primaryEngine: topModelLabel(mos.shortRangeWeights.pressure),
                  weightsLabel: formatWeightsLabel(mos.shortRangeWeights.pressure),
                  standardRef: `${bursaDistrictProfile.nameTr} MGM#${bursaDistrictProfile.mgmSondurumIstNo} QNH Kalman + Vektörel Rüzgar + P90 Hamle`,
                  reason: `${bursaDistrictProfile.nameTr} yerel MGM istasyonu ile kalibre edilmiş deniz seviyesi basıncı, 3s barometrik eğilim ve 212-üye P90 fırtına hamlesi.`
                }
          : {
              parameter: "Deniz Seviyesi Basıncı & Rüzgar",
              primaryEngine: topModelLabel(mos.shortRangeWeights.pressure),
              weightsLabel: formatWeightsLabel(mos.shortRangeWeights.pressure),
              standardRef: "19-İlçe MGM QNH Kalman + Vektörel Rüzgar + P90 Hamle",
              reason:
                "Kalman sapma giderimli deniz seviyesi basıncı, 3s barometrik cephe eğilimi ve 212-üye P90 fırtına hamlesi."
            },
        isBursaDistrictMode && bursaDistrictProfile
          ? bursaDistrictProfile.waterBodies.includes("MARMARA_SEA")
            ? {
                parameter: `3-Katmanlı Dikey Sütun & ${bursaDistrictProfile.waterBodyLabelTr ?? "Marmara Denizi"}`,
                primaryEngine:
                  bursaDistrictProfile.ring === "INNER_EMOS"
                    ? "İç-Halka Yamaç/Kıyı EMOS + Deniz-Hava Fiziği"
                    : "Bursa Dış-Halka Koridor + Deniz-Hava Fiziği",
                weightsLabel: `Γ ${mos.summary.envLapseRateCPerKm}°C/km · SST ${marmaraSstBundle?.currentSstC ?? 14}°C`,
                standardRef: `${bursaDistrictProfile.nameTr} 4-Bant Hipsometri · Canlı Copernicus SST`,
                reason: `${bursaDistrictProfile.nameTr} (${cityElevationM} m) yerel dikey sıcaklık gradyanı ve ${bursaDistrictProfile.waterBodyLabelTr ?? "Marmara Denizi"} su kütlesi akısı birlikte çözülür.`
              }
            : bursaDistrictProfile.waterBodyLabelTr
              ? {
                  parameter: `3-Katmanlı Dikey Sütun & ${bursaDistrictProfile.waterBodyLabelTr}`,
                  primaryEngine: "Graben Hidrostatik + Soğuk Kama Fiziği",
                  weightsLabel: `Γ ${mos.summary.envLapseRateCPerKm}°C/km · Z_hedef ${cityElevationM} m`,
                  standardRef: `${bursaDistrictProfile.nameTr} 4-Bant Hipsometri · ${bursaDistrictProfile.waterBodyLabelTr}`,
                  reason: `${bursaDistrictProfile.nameTr} (${cityElevationM} m) graben soğuk havuz enversiyonu ve ${bursaDistrictProfile.waterBodyLabelTr} göl-vadi etkileşimi çözülür.`
                }
              : {
                  parameter: `3-Katmanlı Dikey Sütun & ${
                    bursaDistrictProfile.subBasin === "SOUTH_ULUDAG_MOUNTAIN"
                      ? "Orografik Kütle Fiziği"
                      : "Havza Enversiyon Fiziği"
                  }`,
                  primaryEngine:
                    bursaDistrictProfile.subBasin === "SOUTH_ULUDAG_MOUNTAIN"
                      ? "Yüksek Dağ Orografik Yükselim & Kar-Albedo Çözücüsü"
                      : "Kapalı Havza Soğuk Kama & Enversiyon Çözücüsü",
                  weightsLabel: `Γ ${mos.summary.envLapseRateCPerKm}°C/km · Z_hedef ${cityElevationM} m`,
                  standardRef: `${bursaDistrictProfile.nameTr} 4-Bant Hipsometri · Karasal Sınır Katmanı`,
                  reason: `${bursaDistrictProfile.nameTr} (${cityElevationM} m) yerel dikey sıcaklık gradyanı, orografik yamaç/yağış gölgesi ve soğuk hava kaması izole karasal sütunda çözülür.`
                }
          : {
              parameter: "3-Katmanlı Dikey Sütun & Marmara SST",
              primaryEngine: "Parçalı Hidrostatik + Froude/DEK Fiziği",
              weightsLabel: `Γ_ova ${mos.summary.envLapseRateCPerKm}°C/km · SST ${marmaraSstBundle?.currentSstC ?? 14}°C`,
              standardRef: "Ova/Yamaç/Zirve 3-Katman Lapse · Canlı Copernicus SST",
              reason:
                "Ova tabanı (0–550m), orta yamaç (550–1300m) ve Uludağ zirve (1300–2000m) ayrı gradyanlarla çözülür; Lodos fönü ve Marmara DEK canlı SST ile modellenir."
            }
      ]
    : isNationalTrProvince && provinceSpec
      ? (() => {
          const knots = provinceSpec.verticalProfileSpec.piecewiseKnotsM;
          const isTierA = provinceSpec.calibrationTier === "TIER_A_WMO";
          const wmoCode =
            provinceCalibration?.wmoStationId ?? provinceSpec.primaryCenter.wmoId ?? null;
          const waterMeta = primaryWaterBody
            ? `${primaryWaterBody.labelTr}${
                primaryLiveWaterTempC !== null ? ` (${primaryLiveWaterTempC}°C)` : ""
              }`
            : `${provinceSpec.nameTr} Karasal Sınır Katmanı`;
          return [
            {
              parameter: `2m Sıcaklık & ${provinceSpec.nameTr} Mikrokliması`,
              primaryEngine: isTierA
                ? `ATMOS v5.0 ${provinceSpec.nameTr} WMO L1-EMOS`
                : `ATMOS v5.0 ${provinceSpec.nameTr} Donör Simpleks + ALARO`,
              weightsLabel: formatWeightsLabel(activeProvinceWeights),
              standardRef: isTierA
                ? `WMO ${wmoCode ?? provinceSpec.primaryCenter.mgmIstNo} (2-Yıl Ampirik EMOS) + MGM ALARO 4.5km + ${ensLabel}`
                : `Sıfır-Ofset Donör Simpleks + MGM ALARO 4.5km (#${provinceSpec.primaryCenter.mgmSaatlikIstNo}) + ${ensLabel}`,
              reason: isTierA
                ? `${provinceSpec.nameTr} (${provinceSpec.provinceCode}) WMO ${wmoCode ?? provinceSpec.primaryCenter.mgmIstNo} 2-yıllık CV-kalibreli ölçek-değişmez simpleks ağırlıkları, alt-havza bariyer matrisi ve rejim kapılı Kalman düzeltmesiyle yerel mikroklima çözülür.`
                : `${provinceSpec.nameTr} (${provinceSpec.provinceCode}) sıfır sabit-kesişimli donör simpleks omurgası, 0–72s resmi MGM ALARO 4.5 km mezoklima kancası ve canlı MGM istasyon Kalman asimilasyonu ile kalibre edilir.`
            },
            {
              parameter: "Yağış, Orografik Bariyer & Radar Nowcast",
              primaryEngine: "Yönlü Bariyer PM-QM + G/R Radar Nowcast",
              weightsLabel: `${ensLabel} PM-QM · MGM ALARO · Bourgouin Faz`,
              standardRef: "Fulton-Brandes G/R + Ebert (2001) PM-QM + Bourgouin (2000)",
              reason: `${provinceSpec.nameTr} yönlü orografik bariyer, rüzgaraltı yağış gölgesi/fön virga süzgeci ve canlı MGM plüvyometreleri ile birleştirilmiş olasılık-eşleştirmeli yağış füzyonu.`
            },
            {
              parameter: "Koşu Tutarlılığı & C¹ Bimodal Küme",
              primaryEngine: "Kalibre dProg/dt Histerezis + Rejim Kapısı",
              weightsLabel: "8 Model × 4 Koşu · G_regime(h) · [0.45, 0.55] C¹",
              standardRef: `ECMWF/WMO dProg/dt + ${provinceSpec.provinceCode} İzole Defter`,
              reason: `${provinceSpec.nameTr} için izole defterde tutulan önceki sinoptik döngülerle karşılaştırma yapılır; cephe dönüşlerinde sıcak/soğuk geçmiş bias sızıntısı G_regime(h) ile bastırılır.`
            },
            {
              parameter: "Şiddetli Fırtına & Konvektif Oraj Motoru",
              primaryEngine: "ATMOS-Core v5 SPC/ESTOFEX",
              weightsLabel: "MUCAPE · Bunkers SRH · SCP · DCAPE",
              standardRef: `Çoklu Model CAPE + ${ensLabel} Hamle/CAPE + Yıldırım Radarı`,
              reason:
                "MUCAPE, 0–3 km SRH/SCP ve aşağı-akım DCAPE göstergeleri birleşik 0–100 fırtına ve yıldırım risk skoruna dönüştürülür."
            },
            {
              parameter: "Basınç, Venturi Kanalı & Rüzgar",
              primaryEngine: topModelLabel(
                provinceCalibration?.pressureWeights ?? mos.shortRangeWeights.pressure
              ),
              weightsLabel: formatWeightsLabel(
                provinceCalibration?.pressureWeights ?? mos.shortRangeWeights.pressure
              ),
              standardRef: `${provinceSpec.nameTr} MGM QNH Kalman + Venturi Geçit Çarpanı`,
              reason: `${provinceSpec.nameTr} bölgesel QC sınırları (${provinceSpec.qcAndMosBounds.minPlausibleMslpHpa}–${provinceSpec.qcAndMosBounds.maxPlausibleMslpHpa} hPa) ve yerel geçit/vadi Venturi kanalizasyonu ile kalibre edilmiş rüzgar ve hamle.`
            },
            {
              parameter: `Z_base Dikey Profil & ${
                primaryWaterBody ? primaryWaterBody.labelTr : "Yüzey Enversiyonu"
              }`,
              primaryEngine: "Z_base-Bağıl 3-Katman Hidrostatik Çözücü",
              weightsLabel: (() => {
                const dp = provinceSpec.inversionAndWedgeSpec.deltaPressureTopHpa;
                const dpLabel = dp >= 500 ? `P_üst ${dp} hPa` : `ΔP ${dp} hPa`;
                return `Γ ${mos.summary.envLapseRateCPerKm}°C/km · ${dpLabel}`;
              })(),
              standardRef: `Düğümler [${knots[0]}–${knots[1]}–${knots[2]}–${knots[3]} m] · ${waterMeta}`,
              reason: `${provinceSpec.nameTr} taban irtifasına (${provinceSpec.inversionAndWedgeSpec.basinFloorElevationM} m) göre kurulan soğuk havuz, kar-albedo radyasyonel soğuma ve su kütlesi akısı birlikte çözülür.`
            }
          ];
        })()
      : [
          {
            parameter: "2m Sıcaklık & Çoklu Model Kalibrasyonu",
            primaryEngine: topModelLabel(mos.shortRangeWeights.temperature),
            weightsLabel: formatWeightsLabel(mos.shortRangeWeights.temperature),
            standardRef: isLiveVerified
              ? `48s Çoklu İstasyon (${stIdsText}) Kalman/Diurnal MOS + ${ensLabel}`
              : `10-Model + ${ensLabel} + Bolton (1980)`,
            reason:
              "Çoklu küresel ve bölgesel NWP modelleri gündüz/gece fazlı Kalman sapma düzeltmesinden ve 212-üye ensemble uzlaşısından geçirilir."
          },
          {
            parameter: "Yağış, Radar Nowcast & Faz",
            primaryEngine: "G/R Radar + PM-QM Ensemble Füzyonu",
            weightsLabel: `${ensLabel} PM-QM · Bourgouin (2000) Faz`,
            standardRef: "Fulton-Brandes G/R + Ebert (2001) PM-QM + Stull (2011) Tw",
            reason:
              "Canlı radar ekoları ve 212-üye olasılık-eşleştirmeli kantil yağış füzyonu ile çiseleme gürültüsü elenir."
          },
          {
            parameter: "Koşu Tutarlılığı (Anti-Flip-Flop)",
            primaryEngine: "Kalibre dProg/dt Histerezis Kilidi",
            weightsLabel: "8 Model × 4 Koşu · 2/3 Kanıt Kapısı",
            standardRef: "ECMWF/WMO dProg/dt + Bimodal Kümeleme",
            reason:
              "Ardışık model koşuları arasındaki tekil gürültü zıplamaları histerezis kapısı ile dengelenir."
          },
          {
            parameter: "Şiddetli Fırtına & Oraj Motoru",
            primaryEngine: "ATMOS-Core v5 SPC/ESTOFEX",
            weightsLabel: "MUCAPE · Bunkers SRH · SCP · DCAPE",
            standardRef: `Çoklu Model CAPE + ${ensLabel} Hamle/CAPE`,
            reason:
              "MUCAPE, 0–3 km SRH/SCP ve DCAPE indeksleri birleşik 0–100 konvektif fırtına skoruna çevrilir."
          },
          {
            parameter: "Deniz Seviyesi Basıncı & Rüzgar",
            primaryEngine: topModelLabel(mos.shortRangeWeights.pressure),
            weightsLabel: formatWeightsLabel(mos.shortRangeWeights.pressure),
            standardRef: "METAR QNH Kalman + Vektörel Rüzgar + P90 Hamle",
            reason:
              "Kalman sapma giderimli deniz seviyesi basıncı, 3s barometrik eğilim ve P90 rüzgar hamlesi."
          },
          {
            parameter: "Troposferik Dikey Sondaj Profili",
            primaryEngine: "Çok-Seviyeli Hidrostatik & Termodinamik Çözücü",
            weightsLabel: `Γ ${mos.summary.envLapseRateCPerKm}°C/km · 1000–300 hPa`,
            standardRef: "Standart Troposferik Sondaj & Adyabatik Profil",
            reason:
              "1000–300 hPa izobarik katmanlardan donma seviyesi, yaş-termometre sıfır irtifası ve dikey sıcaklık gradyanı hesaplanır."
          }
        ];

  const activeBursaRegime = isBursaDomain
    ? classifyBursaSynopticRegime({
        windDir10mDeg: hybridCurDir,
        windSpeed10mKt: hybridCurWind * 0.539957,
        pressureMslHpa: pNow,
        cloudCoverPct: Number(cur.cloud_cover ?? nominalHour0?.cloudCover ?? 35),
        capeJkg: nominalHour0?.cape ?? 0,
        localHour: startLocalHour,
        month: startMonth1To12
      })
    : firstHourNationalRegime;

  const regimeTrMap: Record<string, string> = {
    LODOS_FOEHN: "Uludağ Lodos Fönü",
    POYRAZ_KARAYEL_ADV: "Poyraz / Karayel Marmara Akışı",
    OVA_INVERSION_CALM: "Bursa Ovası Enversiyon / Ayaz",
    MARMARA_SEA_BREEZE: "Marmara Deniz Meltemi",
    CONVECTIVE_UNSTABLE: "Konvektif Kararsızlık",
    SYNOPTIC_TRANSITION: "Sinoptik Cephe Geçişi"
  };
  const nationalRegimeLabelMap: Record<string, string> = {
    FOEHN_LEE: `${provinceSpec?.nameTr ?? ""} Fön / Rüzgaraltı Isınması`.trim(),
    LODOS_FOEHN: `${provinceSpec?.nameTr ?? ""} Fön / Rüzgaraltı Isınması`.trim(),
    UPSLOPE_OROGRAPHIC: `${provinceSpec?.nameTr ?? ""} Orografik Yamaç Yükselimi`.trim(),
    OROGRAPHIC_UPSLOPE: `${provinceSpec?.nameTr ?? ""} Orografik Yamaç Yükselimi`.trim(),
    RAIN_SHADOW: `${provinceSpec?.nameTr ?? ""} Orografik Yağış Gölgesi`.trim(),
    VENTURI_CHANNEL: `${provinceSpec?.nameTr ?? ""} Geçit / Boğaz Venturi Akışı`.trim(),
    RADIATIVE_INVERSION: `${provinceSpec?.nameTr ?? ""} Radyasyonel Soğuk Havuz / Enversiyon`.trim(),
    COLD_POOL_INVERSION: `${provinceSpec?.nameTr ?? ""} Radyasyonel Soğuk Havuz / Enversiyon`.trim(),
    SEA_EFFECT_CONVECTIVE: `${provinceSpec?.nameTr ?? ""} Deniz / Göl Etkisi Konveksiyonu`.trim(),
    SNOW_ALBEDO_INVERSION: `${provinceSpec?.nameTr ?? ""} Kar-Albedo Derin Enversiyonu`.trim(),
    SHALLOW_COLD_WEDGE: `${provinceSpec?.nameTr ?? ""} Sığ Soğuk Hava Kaması`.trim(),
    FOEHN_MIXED: `${provinceSpec?.nameTr ?? ""} Fön Karışımlı Sınır Katmanı`.trim()
  };

  const activeRegimeLabel = isCanonicalBursaCenter
    ? (regimeTrMap[activeBursaRegime] ?? "Sinoptik Akış")
    : isBursaDistrictMode && bursaDistrictProfile
      ? formatBursaDistrictRegimeLabelTr(
          bursaDistrictProfile,
          firstHourBursaDistrictMechanism !== "STANDARD_PROFILE"
            ? firstHourBursaDistrictMechanism
            : (activeBursaRegime as BursaDistrictMechanismTag)
        )
      : isNationalTrProvince && provinceSpec
        ? (nationalRegimeLabelMap[firstHourNationalRegime] ??
          `${provinceSpec.nameTr} Sinoptik Akış Rejimi`)
        : "Çoklu Model Sinoptik Rejim";

  const stabilitySummary = summarizeForecastStability(consistencyTrack, activeRegimeLabel);

  if (isCanonicalBursaCenter) {
    if (firstHourVertPhys?.activeMechanism && firstHourVertPhys.activeMechanism !== "STANDARD_PROFILE") {
      activeMicroclimateTagSet.add(firstHourVertPhys.activeMechanism);
    }
    if (marmaraSstBundle?.currentSstC !== null && marmaraSstBundle?.currentSstC !== undefined) {
      activeMicroclimateTagSet.add("MARMARA_SST_COUPLED");
    }
  } else if (isBursaDistrictMode && bursaDistrictProfile) {
    if (firstHourBursaDistrictMechanism !== "STANDARD_PROFILE") {
      activeMicroclimateTagSet.add(firstHourBursaDistrictMechanism);
    } else if (
      bursaDistrictProfile.ring === "INNER_EMOS" &&
      firstHourVertPhys?.activeMechanism &&
      firstHourVertPhys.activeMechanism !== "STANDARD_PROFILE"
    ) {
      activeMicroclimateTagSet.add(firstHourVertPhys.activeMechanism);
    }
    if (
      bursaDistrictProfile.waterBodies.includes("MARMARA_SEA") &&
      marmaraSstBundle?.currentSstC !== null &&
      marmaraSstBundle?.currentSstC !== undefined
    ) {
      activeMicroclimateTagSet.add("MARMARA_SST_COUPLED");
    }
  }

  const engineCalibrationTier: AtmosCalibrationTierLabel = isBursaDomain
    ? "BURSA_FROZEN_V5"
    : isNationalTrProvince && provinceSpec
      ? provinceSpec.calibrationTier === "TIER_A_WMO"
        ? "TIER_A_EMPIRICAL_WMO"
        : "TIER_B_DONOR_ALARO"
      : "GLOBAL";

  const nationalTier1OnlineCount =
    isNationalTrProvince && nationalMgmMesh
      ? nationalMgmMesh.stations.filter((s) => s.qcWeight > 0 && s.tier === 1).length
      : 0;

  const resolvedProvinceName = isBursaDomain
    ? "Bursa"
    : isNationalTrProvince && provinceSpec
      ? provinceSpec.nameTr
      : isTrProvinceCode(resolvedProvinceCode)
        ? TR_PROVINCE_NAMES_BY_CODE[resolvedProvinceCode]
        : location.country || "Global";

  const hybrid: HybridMeta = {
    engineVersion: isCanonicalBursaCenter
      ? "ATMOS-Core v5.0 (Bursa Zero-Drift · 17472s EMOS · 212-Üye)"
      : isBursaDistrictMode && bursaDistrictProfile
        ? bursaDistrictProfile.ring === "INNER_EMOS"
          ? `ATMOS-Core v5.0 (${bursaDistrictProfile.nameTr} İç-Halka EMOS · MGM ALARO · 212-Üye)`
          : `ATMOS-Core v5.0 (${bursaDistrictProfile.nameTr} Sinoptik+Orografik · MGM ALARO · 212-Üye)`
      : isNationalTrProvince && provinceSpec
        ? provinceSpec.calibrationTier === "TIER_A_WMO"
          ? `ATMOS-Core v5.0 (${provinceSpec.nameTr} WMO EMOS · MGM ALARO · 212-Üye)`
          : `ATMOS-Core v5.0 (${provinceSpec.nameTr} Donör+ALARO · 212-Üye)`
        : "ATMOS-Core v5.0 (212-Üye Kalibre)",
    activeModels: activeModels.length > 0 ? activeModels : ["Open-Meteo NWP"],
    ensembleMembers: ensIndex.memberCount,
    confidencePct,
    tempSpreadC,
    pressureSpreadHpa,
    currentBreakdown: {
      temperature: curTempSnap,
      pressure: curPressSnap,
      windSpeed: curWindSnap,
      temp850hPa: curT850Snap,
      precipitation: curPrecipSnap,
      cape: curCapeSnap
    },
    verification: mos.report,
    attributions,
    engineMeta: {
      activeRegime: activeBursaRegime,
      activeRegimeLabel,
      verticalMechanism: isCanonicalBursaCenter
        ? (firstHourVertPhys?.activeMechanism ?? "STANDARD_PROFILE")
        : isBursaDistrictMode
          ? (firstHourBursaDistrictMechanism !== "STANDARD_PROFILE"
              ? firstHourBursaDistrictMechanism
              : (firstHourVertPhys?.activeMechanism ?? "STANDARD_PROFILE"))
          : firstHourNationalRegime,
      froudeNumber: isBursaDomain
        ? (firstHourVertPhys?.froudeNumber ?? 0)
        : firstHourNationalFroude,
      stabilityPct: stabilitySummary.overallStabilityPct,
      stabilityGrade: stabilitySummary.overallGrade,
      meanRunLockCount: stabilitySummary.meanRunLockCount,
      blockedFlipFlops: stabilitySummary.blockedNoisyRevisionsCount,
      spinUpVetoes: stabilitySummary.spinUpVetoesCount,
      stabilityBadgeLabel: stabilitySummary.badgeLabelTr,
      radarSummaryCode: radarNowcast.summaryCode,
      nextRainOnsetMin: radarNowcast.nextRainOnsetMinutes,
      rainCessationMin: radarNowcast.rainCessationMinutes,
      radarAvailable: radarNowcast.radarAvailable,
      currentRadarDbz: radarNowcast.currentDbzOverTarget,
      currentRadarRainMmHr: radarNowcast.currentRainRateMmHr,
      radarAdvectionSpeedKmh: radarNowcast.advectionSpeedKmH,
      radarAdvectionFromDeg: radarNowcast.advectionFromDeg,
      nowcastSteps5Min: Array.isArray(radarNowcast?.steps5Min)
        ? radarNowcast.steps5Min
            .map((s) => {
              const stepAny = s as RadarMinuteStep & {
                offsetMin?: number;
                dbz?: number;
                rainMmHr?: number;
                virga?: boolean;
              };
              const offsetMin = stepAny.offsetMinutes ?? stepAny.offsetMin ?? 0;
              const dbzVal = stepAny.estimatedDbz ?? stepAny.dbz ?? 0;
              const rainVal = stepAny.rainRateMmHr ?? stepAny.rainMmHr ?? 0;
              const virgaVal = stepAny.virgaSuppressed ?? stepAny.virga ?? false;
              return {
                offsetMin,
                dbz: Math.round(dbzVal * 10) / 10,
                rainMmHr: Math.round(rainVal * 100) / 100,
                virga: Boolean(virgaVal)
              };
            })
            .filter((s) => s.offsetMin <= 30)
            .slice(0, 7)
        : undefined,
      bursaTier1Online: isBursaDomain ? (bursaMesh?.tier1OnlineCount ?? 0) : 0,
      ltbrIsolated: Boolean(isBursaDomain && (bursaMesh?.tier1OnlineCount ?? 0) > 0),
      marmaraSstC:
        isCanonicalBursaCenter ||
        Boolean(isBursaDistrictMode && bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA"))
          ? (marmaraSstBundle?.currentSstC ?? null)
          : null,
      provinceCode: resolvedProvinceCode,
      provinceName: resolvedProvinceName,
      calibrationTier: engineCalibrationTier,
      tier1OnlineCount: isBursaDomain
        ? (bursaMesh?.tier1OnlineCount ?? 0)
        : nationalTier1OnlineCount,
      seaOrLakeTempC: isCanonicalBursaCenter
        ? (marmaraSstBundle?.currentSstC ?? null)
        : isBursaDistrictMode
          ? bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA")
            ? (marmaraSstBundle?.currentSstC ?? null)
            : null
          : primaryLiveWaterTempC,
      waterBodyLabelTr: isCanonicalBursaCenter
        ? "Marmara Denizi (Mudanya – Gemlik Körfezi)"
        : isBursaDistrictMode
          ? (bursaDistrictProfile?.waterBodyLabelTr ?? null)
          : (primaryWaterBody?.labelTr ?? null),
      activeMicroclimateTags: Array.from(activeMicroclimateTagSet),
      bimodalHoursResolved,
      mgmDistrictMatched: isBursaDomain
        ? (mgmForecasts?.targetDistrict ?? null)
        : (nationalMgmForecasts?.targetDistrict ?? null),
      accuracyBreakdown: curAccuracyBreakdown
    }
  };

  const savedNowMs = Date.now();
  const fetchedAtIso = new Date(savedNowMs).toISOString();
  const hybridFailed =
    !hJson || !Array.isArray(hJson?.hourly?.time) || hJson.hourly.time.length === 0;
  const ensembleFailed = ensIndex.memberCount === 0;
  const degradedStreams: string[] = [];
  if (hybridFailed) degradedStreams.push("8-Model NWP Havuzu");
  if (ensembleFailed) degradedStreams.push("212-Üye Ensemble");
  if (forecastUsedStaleSynoptic || hybridUsedStaleSynoptic) {
    degradedStreams.push("Sinoptik Küp Yedek Akışı");
  }

  // Anti-Downgrade Guard (strictly province-scoped!)
  if (hybridFailed || activeModels.length < 4) {
    const isHealthyPrior = (candidateBundle: WeatherBundle, savedAtMs: number): boolean =>
      savedNowMs - savedAtMs <= 3 * 3600 * 1000 &&
      candidateBundle.hybrid.activeModels.length >= 4;

    const effectiveLocForMem: GeoLocation = { ...location, elevation: cityElevationM };
    const memPrior = findMemoryWeatherEntry(
      resolvedProvinceCode,
      effectiveLocForMem,
      key,
      savedNowMs
    );
    const healthyMemPrior =
      memPrior && isHealthyPrior(memPrior.value, memPrior.cachedAtMs) ? memPrior : null;

    const diskPrior = !healthyMemPrior
      ? getWeatherSnapshotFromDisk(location.lat, location.lon, savedNowMs, {
          provinceCode: resolvedProvinceCode,
          elevationM: cityElevationM,
          id: isCanonicalBursaCenter
            ? (location.id || "bursa-tr")
            : (location.id || undefined),
          district: isCanonicalBursaCenter
            ? undefined
            : (location.district || undefined)
        })
      : null;
    const healthyDiskPrior =
      diskPrior && isHealthyPrior(diskPrior.bundle, diskPrior.savedAtMs) ? diskPrior : null;

    const priorCandidate = healthyMemPrior
      ? {
          bundle: healthyMemPrior.value,
          savedAtMs: healthyMemPrior.cachedAtMs,
          tier: "memory-stale" as const
        }
      : healthyDiskPrior
        ? {
            bundle: healthyDiskPrior.bundle,
            savedAtMs: healthyDiskPrior.savedAtMs,
            tier: healthyDiskPrior.fromCloud
              ? ("cloud-vault" as const)
              : ("disk-stale" as const)
          }
        : null;

    if (priorCandidate) {
      const protectedDegradedStreams =
        degradedStreams.length > 0
          ? [...degradedStreams]
          : ["8-Model NWP Havuzu (<4 Model)"];
      const protectedStaleReason =
        hybridFailed && ensembleFailed
          ? "Çoklu model ve ensemble havuzu geçici yanıt vermedi; önceki 8-model kalibreli koşu korundu"
          : hybridFailed && !ensembleFailed
            ? "8-model NWP havuzu geçici yanıt vermedi; önceki 8-model kalibreli koşu korundu"
            : "Çoklu model havuzu eksik yanıt verdi; önceki 8-model kalibreli koşu korundu";

      const protectedBundle = reanchorWeatherBundleToNow(
        {
          ...priorCandidate.bundle,
          location: mergeLocationIdentity(priorCandidate.bundle.location, location)
        },
        savedNowMs,
        {
          status: "degraded",
          sourceTier: priorCandidate.tier,
          cachedAtMs: priorCandidate.savedAtMs,
          staleReason: protectedStaleReason,
          degradedStreams: protectedDegradedStreams,
          modelsRespondedCount: hybridFailed ? 1 : activeModels.length
        }
      );
      if (liveBursaSurface !== null || liveNationalSurface !== null || mos.anchor.active) {
        const updatedWetBulbC = Number(
          wetBulbStullC(hybridCurTemp, hybridCurRh).toFixed(1)
        );
        const cleanWindDir = Math.round(((hybridCurDir % 360) + 360) % 360);
        protectedBundle.current = {
          ...protectedBundle.current,
          temperature: hybridCurTemp,
          apparentTemperature: hybridCurApparent,
          wetBulbC: updatedWetBulbC,
          humidity: hybridCurRh,
          dewPoint: hybridCurDew,
          pressure: pNow,
          windSpeed: hybridCurWind,
          windGusts: hybridCurGust,
          windDirection: cleanWindDir,
          beaufort: windKmhToBeaufort(hybridCurWind)
        };
        if (protectedBundle.hourly.length > 0) {
          const syncedH0: ExtendedHourlyPoint = {
            ...(protectedBundle.hourly[0] as ExtendedHourlyPoint),
            temperature: hybridCurTemp,
            apparentTemperature: hybridCurApparent,
            wetBulbC: updatedWetBulbC,
            humidity: hybridCurRh,
            dewPoint: hybridCurDew,
            pressure: pNow,
            windSpeed: hybridCurWind,
            windGusts: hybridCurGust,
            windDirection: cleanWindDir,
            subHourOffsetFrac: subHourFrac
          };
          protectedBundle.hourly = [
            syncedH0,
            ...protectedBundle.hourly.slice(1)
          ];
        }
        if (protectedBundle.daily.length > 0) {
          const d0 = protectedBundle.daily[0];
          protectedBundle.daily = [
            {
              ...d0,
              tempMax: Math.max(d0.tempMax, hybridCurTemp),
              tempMin: Math.min(d0.tempMin, hybridCurTemp),
              windSpeedMax: Math.max(d0.windSpeedMax, Math.round(hybridCurWind)),
              windGustMax:
                d0.windGustMax !== undefined
                  ? Math.max(d0.windGustMax, Math.round(hybridCurGust))
                  : d0.windGustMax
            },
            ...protectedBundle.daily.slice(1)
          ];
        }
      }
      if (isBursaDomain) {
        const adaptiveLedger = loadBursaRadarAdaptiveLedger(savedNowMs);
        const reconciledWarnings = reconcileBursaWarningsWithLedger({
          existing: protectedBundle.bursaBrainWarnings,
          ledger: adaptiveLedger,
          nowMs: savedNowMs
        });
        if (reconciledWarnings) {
          protectedBundle.bursaBrainWarnings = reconciledWarnings;
        }
      } else {
        delete protectedBundle.bursaBrainWarnings;
      }
      return protectedBundle;
    }
  }

  const bundleStatus = degradedStreams.length > 0 ? "degraded" : "live";
  const bundleFreshness = buildFreshnessMeta(fetchedAtIso, savedNowMs, {
    status: bundleStatus,
    sourceTier: "live",
    cachedAtMs: savedNowMs,
    staleReason:
      bundleStatus === "degraded"
        ? `Kısmi model akışı (${degradedStreams.join(", ")} geçici devre dışı)`
        : undefined,
    degradedStreams,
    modelsRespondedCount: activeModels.length
  });

  const provinceSummary: ProvinceClientSummary | null = isBursaDomain
    ? buildBursaProvinceSummary(
        bursaMesh?.acceptedCount ?? 19,
        isCanonicalBursaCenter ||
          Boolean(
            isBursaDistrictMode && bursaDistrictProfile?.waterBodies.includes("MARMARA_SEA")
          )
          ? (marmaraSstBundle?.currentSstC ?? null)
          : null,
        isBursaDistrictMode ? bursaDistrictProfile : null
      )
    : isNationalTrProvince && provinceSpec
      ? buildProvinceClientSummary(provinceSpec, {
          mgmMeshStationCount:
            nationalMgmMesh && nationalMgmMesh.acceptedCount > 0
              ? nationalMgmMesh.acceptedCount
              : undefined,
          liveWaterTempsByBodyId
        })
      : null;

  // Faz K4: Assemble Bursa Cryosphere v6.2 SSOT summary ONLY for TR-16 Bursa domain (0% bleed to 80 other provinces!)
  const cryosphereSummary: import("./weather-types").BursaCryosphereSummary | undefined =
    isBursaDomain && hourly.length > 0
      ? (() => {
          const utcKeys72 = hourly.slice(0, 72).map((hp, idxH) => {
            const srcI = startIdx + idxH;
            const dUtc =
              srcI < timesUtcDates.length
                ? timesUtcDates[srcI]
                : tzResolver.localIsoToUtcDate(hp.time);
            return dUtc.toISOString().slice(0, 16);
          });

          const quantumInputs = hourly.slice(0, 168).map((hp, idxH) => {
            const simIn = snowSimInputs[idxH];
            const simOut = snowSimOutputs[idxH];
            return {
              timeIso: hp.time,
              leadHour: idxH,
              temp2mC: hp.temperature,
              rh2mPct: hp.humidity,
              wetBulbC: hp.wetBulbC ?? simIn?.wetBulbC ?? hp.temperature,
              windSpeedKmh: hp.windSpeed,
              precipMmHr: hp.precipitation,
              soilTempC: simOut?.soilTempC ?? hp.soilTempC ?? hp.temperature,
              roadTempC: simOut?.roadTempC ?? hp.roadTempC ?? hp.temperature,
              roadSnowDepthCm: simOut?.roadSnowDepthCm ?? hp.roadSnowDepthCm ?? 0,
              groundSnowCm: simOut?.groundSnowCm ?? hp.groundSnowCm ?? 0,
              snowpackDepthCm: simOut?.snowpackDepthCm ?? hp.snowpackDepthCm ?? 0,
              slr: simOut?.slr ?? hp.snowSlr ?? 10,
              temp700C: simIn?.temp700hPa ?? null,
              capeJkg: hp.cape ?? 0,
              verticalVelocity700Ms: simIn?.verticalVelocity700Ms ?? null,
              isDekActive:
                simOut?.dekStatus === "moderate_dek" || simOut?.dekStatus === "heavy_dek",
              columnPhase:
                simOut?.refinedPhase === "freezing_rain"
                  ? ("freezing_rain" as const)
                  : simOut?.potentialPhase === "snow" ||
                      simOut?.potentialPhase === "sleet" ||
                      simOut?.potentialPhase === "rain"
                    ? simOut.potentialPhase
                    : undefined,
              meltingEnergyJkg: simOut?.meltingEnergyJkg ?? hp.meltingEnergyJkg ?? 0,
              pairedMembers: simIn?.ensemblePairedMembers ?? null
            };
          });
          const quantumSnow = simulateJoint212MemberQuantumSnow(quantumInputs);

          const h0 = hourly[0];
          const sIn0 = snowSimInputs[0];
          const diabatic0 = solveUnifiedDiabaticCollapse({
            surfaceTempC: h0.temperature,
            wetBulbC: h0.wetBulbC ?? sIn0?.wetBulbC ?? h0.temperature,
            dewPointC: h0.dewPoint,
            precipMmHr: h0.precipitation,
            temp850C: h0.temp850hPa ?? sIn0?.temp850hPa ?? null,
            temp700C: sIn0?.temp700hPa ?? null,
            lapseRateCPerKm: sIn0?.lapseRateCPerKm ?? 6.2,
            currentHourIso: h0.time
          });

          const matrix22 = buildBursaCryosphere22Matrix({
            targetDistrictKey: isCanonicalBursaCenter
              ? "bursa-merkez"
              : (bursaDistrictProfile?.districtKey ?? "osmangazi"),
            targetElevationM: cityElevationM,
            hourly,
            utcKeysByHour: utcKeys72,
            microgrid: bursaMicrogrid2d,
            radarPoints22: bursa2dRadarBundle?.points22 ?? null,
            meshStations: bursaMesh?.stations ?? null,
            marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
            westBlackSeaSstC: bursaLiveMarineSst?.westBlackSeaSstC ?? null,
            wind850DirDeg: snd850?.windDirection ?? h0.windDirection,
            wind850SpeedKt: snd850?.windSpeedKt ?? h0.windSpeed * 0.539957,
            temp850C: h0.temp850hPa ?? sIn0?.temp850hPa ?? null,
            temp700C: sIn0?.temp700hPa ?? null,
            verticalVelocity700Ms: sIn0?.verticalVelocity700Ms ?? null,
            baselineSnowLineNowM: h0.snowLineElevationM ?? snowSimOutputs[0]?.snowLineElevationM ?? 1500
          });

          return {
            version: "6.3" as const,
            marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
            westBlackSeaSstC: bursaLiveMarineSst?.westBlackSeaSstC ?? null,
            tomography: {
              observedSnowLineM: bursa3dTomography?.observedSnowLineM ?? null,
              hasActivePrecipBracket: bursa3dTomography?.hasActivePrecipBracket ?? false,
              confidence: bursa3dTomography?.confidence ?? "low",
              method: bursa3dTomography?.method ?? "insufficient_data",
              stationCountUsed: bursa3dTomography?.stationCountUsed ?? 0,
              maxRainElevationM: bursa3dTomography?.maxRainElevationM ?? null,
              minSnowElevationM: bursa3dTomography?.minSnowElevationM ?? null,
              snowpackStationIds: bursa3dTomography?.snowpackStationIds ?? []
            },
            radar2d: {
              available: radarNowcast.radarAvailable,
              sector: bursa2dRadarBundle?.sector ?? "NORTHERLY_DEK",
              currentDbz: radarNowcast.currentDbzOverTarget,
              currentRateMmHr: radarNowcast.currentRainRateMmHr
            },
            l4Cryo: {
              scope: bursaCryoScope,
              precipBiasMultiplier: bursaCryoPrecipBias?.multiplier ?? 1.0,
              precipBiasActive: (bursaCryoPrecipBias?.sampleCount ?? 0) >= 3,
              snowLineBiasM: bursaCryoSnowLineBias?.snowLineBiasM ?? 0,
              snowLineBiasActive: (bursaCryoSnowLineBias?.sampleCount ?? 0) >= 2
            },
            diabatic: {
              diabaticSnowLineDropM: diabatic0.diabaticSnowLineDropM,
              sweFlipMm: diabatic0.sweFlipMm,
              rainToSnowFlipIso: diabatic0.rainToSnowFlipIso
            },
            quantumSnow,
            matrix22
          };
        })()
      : undefined;

  // M3: Strictly TR-16 gated 24h Adaptive Radar Learning & Location-by-Location Warning Synthesis
  let latestBursaThermoBaseline22: Record<string, Bursa22ThermoBaselineEntry> | null = null;
  const bursaBrainWarnings: BursaRadarWarningPayload | undefined =
    isBursaDomain && cryosphereSummary && hourly.length > 0
      ? (() => {
          const h0 = hourly[0];
          const sIn0 = snowSimInputs[0];
          const sounding0 = hourlySoundings[0] ?? initialSounding;
          const s850 = sounding0.find((l) => l.pressure === 850) ?? snd850 ?? null;
          const s700 = sounding0.find((l) => l.pressure === 700) ?? snd700 ?? null;
          const s500 = sounding0.find((l) => l.pressure === 500) ?? null;

          const kIndexVal =
            s850 && s700 && s500
              ? Number(
                  (
                    s850.temperature -
                    s500.temperature +
                    s850.dewPoint -
                    (s700.temperature - s700.dewPoint)
                  ).toFixed(1)
                )
              : 12;

          const sortedSounding = [...sounding0].sort((a, b) => a.altitudeM - b.altitudeM);
          const sLow = sortedSounding[0];
          const sHigh =
            sortedSounding.find((l) => l.pressure === 500) ??
            sortedSounding.find((l) => sLow && l.altitudeM >= sLow.altitudeM + 4500) ??
            sortedSounding[sortedSounding.length - 1];
          let bulkShear06KtVal = 15;
          if (sLow && sHigh && sHigh !== sLow) {
            const r1 = (sLow.windDirection * Math.PI) / 180;
            const r2 = (sHigh.windDirection * Math.PI) / 180;
            const u1 = -sLow.windSpeedKt * Math.sin(r1);
            const v1 = -sLow.windSpeedKt * Math.cos(r1);
            const u2 = -sHigh.windSpeedKt * Math.sin(r2);
            const v2 = -sHigh.windSpeedKt * Math.cos(r2);
            bulkShear06KtVal = Number(Math.hypot(u2 - u1, v2 - v1).toFixed(1));
          }

          const base3hSum = hourly
            .slice(0, 3)
            .reduce((acc, hp) => acc + Math.max(0, hp.precipitation), 0);
          const base24hSum = hourly
            .slice(0, 24)
            .reduce((acc, hp) => acc + Math.max(0, hp.precipitation), 0);
          const h0UtcDate =
            timesUtcDates[startIdx] ?? tzResolver.localIsoToUtcDate(h0.time);
          const h0UtcKey = h0UtcDate.toISOString().slice(0, 16);
          const matrixByDistrict = new Map(
            cryosphereSummary.matrix22.map((r) => [r.districtKey, r] as const)
          );
          const useMicrogridForBaseline = Boolean(
            bursaMicrogrid2d &&
              bursaMicrogrid2d.nodes.length > 0 &&
              bursaMicrogrid2d.modelsUsed[0] !== "fallback"
          );

          const thermoBaseline22: Record<string, Bursa22ThermoBaselineEntry> = {};
          const gaugeMmHrByDistrict = new Map<string, number>();

          for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
            const mRow = matrixByDistrict.get(pt.districtKey);
            const mgSample = useMicrogridForBaseline
              ? sampleBursaMicrogrid2dAtPoint({
                  grid: bursaMicrogrid2d,
                  lat: pt.lat,
                  lon: pt.lon,
                  elevationM: pt.elevationM,
                  subBasin: pt.subBasin,
                  utcHourKey: h0UtcKey
                })
              : null;

            let nearestStation: (NonNullable<typeof bursaMesh>["stations"][number]) | null =
              null;
            let bestDistKm = Infinity;
            if (bursaMesh?.stations) {
              for (const st of bursaMesh.stations) {
                if (st.ageMinutes > 60) continue;
                const dKm = bursaHaversineKm(pt.lat, pt.lon, st.station.lat, st.station.lon);
                const dzM = Math.abs(pt.elevationM - st.station.elevationM);
                if (dKm <= 15 && dzM <= 250 && dKm < bestDistKm) {
                  bestDistKm = dKm;
                  nearestStation = st;
                }
              }
            }

            if (nearestStation) {
              const gMm =
                nearestStation.precip10MinMm !== null
                  ? nearestStation.precip10MinMm * 6
                  : nearestStation.precip1HrMm;
              if (gMm !== null && Number.isFinite(gMm)) {
                gaugeMmHrByDistrict.set(pt.districtKey, Math.max(0, gMm));
              }
            }

            const temp2mC = mRow?.tempNowC ?? mgSample?.temp2mC ?? h0.temperature;
            const wetBulbC = mRow?.wetBulbNowC ?? h0.wetBulbC ?? temp2mC;
            const dewPointC =
              nearestStation?.dewPointC !== null && nearestStation?.dewPointC !== undefined
                ? Math.min(temp2mC, nearestStation.dewPointC)
                : mgSample
                  ? Math.min(temp2mC, mgSample.dewPoint2mC)
                  : Math.min(temp2mC, h0.dewPoint);
            const es = Math.exp((17.625 * temp2mC) / (243.04 + temp2mC));
            const e = Math.exp((17.625 * dewPointC) / (243.04 + dewPointC));
            const rhPct = Math.round(
              Math.max(10, Math.min(100, es > 0 ? (e / es) * 100 : h0.humidity))
            );
            const windSpeedKmh = Number(
              (
                nearestStation?.windSpeedKt !== null &&
                nearestStation?.windSpeedKt !== undefined
                  ? nearestStation.windSpeedKt * 1.852
                  : mgSample?.windSpeedKmh ?? h0.windSpeed
              ).toFixed(1)
            );
            const windGustKmh = Number(
              Math.max(
                windSpeedKmh,
                nearestStation?.windGustKt !== null &&
                  nearestStation?.windGustKt !== undefined
                  ? nearestStation.windGustKt * 1.852
                  : h0.windGusts * (pt.elevationM >= 1000 ? 1.15 : 1.0)
              ).toFixed(1)
            );
            const windDirDeg =
              nearestStation?.windDirDeg ?? mgSample?.windDirDeg ?? h0.windDirection;
            const precipMmHr = mRow?.precipNowMmHr ?? mgSample?.precipMmHr ?? h0.precipitation;
            const snowLineM = mRow?.snowLineNowM ?? h0.snowLineElevationM ?? null;
            const freezingLevelM =
              snowLineM !== null
                ? Math.max(snowLineM + 220, h0.freezingLevelM ?? snowLineM + 220)
                : h0.freezingLevelM;
            const snowfallCmHr =
              wetBulbC <= 1.2 && precipMmHr >= 0.08
                ? Number((precipMmHr * (wetBulbC <= -1.5 ? 1.25 : 1.0)).toFixed(2))
                : 0;
            const fetchRes = computeBursaDualSeaFetchKm(
              pt.lat,
              pt.lon,
              s850?.windDirection ?? windDirDeg
            );
            const dekActive = (mRow?.dekTier ?? "none") !== "none";
            const precipRatio =
              h0.precipitation >= 0.2 ? Math.max(0.4, Math.min(2.2, precipMmHr / h0.precipitation)) : 1.0;

            thermoBaseline22[pt.districtKey] = {
              pointId: pt.id,
              districtKey: pt.districtKey,
              nameTr: pt.nameTr,
              subBasin: pt.subBasin,
              lat: pt.lat,
              lon: pt.lon,
              elevationM: pt.elevationM,
              temp2mC,
              wetBulbC,
              dewPointC: Number(dewPointC.toFixed(1)),
              rhPct,
              windSpeedKmh,
              windGustKmh,
              windDirDeg,
              pressureMslHpa: h0.pressure,
              pressureDelta3hHpa: pressureDelta3h,
              precipMmHr,
              precip3hAccumMm: Number(Math.max(precipMmHr, base3hSum * precipRatio).toFixed(2)),
              precip24hAccumMm: Number(Math.max(precipMmHr, base24hSum * precipRatio).toFixed(2)),
              snowfallCmHr,
              capeJkg: h0.cape ?? 0,
              cinJkg: h0.cin ?? -20,
              liftedIndex: h0.liftedIndex ?? 2,
              kIndex: kIndexVal,
              lpiJkg: h0.lpiJkg ?? 0,
              bulkShear06Kt: bulkShear06KtVal,
              temp850C: s850?.temperature ?? h0.temp850hPa ?? null,
              temp700C: s700?.temperature ?? sIn0?.temp700hPa ?? null,
              temp500C: s500?.temperature ?? null,
              verticalVelocity700Ms: sIn0?.verticalVelocity700Ms ?? null,
              freezingLevelM,
              snowLineM,
              meltingEnergyJkg:
                pt.districtKey === (isCanonicalBursaCenter ? "osmangazi" : bursaDistrictProfile?.districtKey)
                  ? (h0.meltingEnergyJkg ?? 0)
                  : wetBulbC <= 0
                    ? 0
                    : Number((wetBulbC * 18).toFixed(1)),
              marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
              westBlackSeaSstC: bursaLiveMarineSst?.westBlackSeaSstC ?? null,
              dualSeaFetchKm: fetchRes.effectiveDualSeaFetchKm,
              dekActive
            };
          }

          const currentAdaptiveLedger = loadBursaRadarAdaptiveLedger(savedNowMs);
          const has2dGrid = Boolean(
            bursa2dRadarBundle?.targetNowcast.radarAvailable &&
              bursa2dRadarBundle.stitchedCurrGrid
          );
          const adaptiveRes = updateBursa24hAdaptiveRadarState({
            ledger: currentAdaptiveLedger,
            nowMs: savedNowMs,
            radarFrameTimeMs:
              bursa2dRadarBundle?.baseTimeMs ??
              (Date.parse(radarNowcast.generatedAtIso) || savedNowMs),
            radarAvailable: has2dGrid,
            sector: bursa2dRadarBundle?.sector ?? "NORTHERLY_DEK",
            originTx: bursa2dRadarBundle?.originTx ?? 73,
            originTy: bursa2dRadarBundle?.originTy ?? 47,
            width: bursa2dRadarBundle?.stitchedWidth ?? 1024,
            height: bursa2dRadarBundle?.stitchedHeight ?? 1024,
            intervalMin: bursa2dRadarBundle?.intervalMin ?? 10,
            currGrid: bursa2dRadarBundle?.stitchedCurrGrid ?? null,
            prevGrid: bursa2dRadarBundle?.stitchedPrevGrid ?? null,
            olderGrid: bursa2dRadarBundle?.stitchedOlderGrid ?? null,
            advectionSpeedKmH: radarNowcast.advectionSpeedKmH,
            advectionFromDeg: radarNowcast.advectionFromDeg,
            points22Radar: bursa2dRadarBundle?.points22 ?? null,
            gaugeMmHrByDistrict,
            thermoBaseline22
          });
          saveBursaRadarAdaptiveLedger(adaptiveRes.ledger);
          latestBursaThermoBaseline22 = thermoBaseline22;
          return adaptiveRes.warnings;
        })()
      : undefined;

  // M2: Location-Scoped Multi-Brain Radar System Decomposition & Modeller (/lab) Layer Coupling
  const radarSystemIntel =
    hourly.length > 0
      ? await (async () => {
          try {
            const h0 = hourly[0];
            const h0UtcDate =
              timesUtcDates[startIdx] ?? tzResolver.localIsoToUtcDate(h0.time);
            const h0UtcKey = h0UtcDate.toISOString().slice(0, 16);
            const dekActiveNow =
              hourly.slice(0, 4).some((hp) => hp.dekStatus && hp.dekStatus !== "none") ||
              (isBursaDomain &&
                (cryosphereSummary?.matrix22.some((r) => r.dekTier !== "none") ?? false));

            const radarPatch = isBursaDomain
              ? localRadarPatchFromBursaBundle(bursa2dRadarBundle)
              : nonBursaRadarPatch;

            return analyzeRadarSystemIntelligence({
              generatedAtIso: fetchedAtIso,
              provinceCode: resolvedProvinceCode,
              targetLat: location.lat,
              targetLon: location.lon,
              targetElevationM: cityElevationM,
              targetNameTr: location.district ?? location.name,
              radarPatch,
              radarBacked: Boolean(radarPatch?.radarAvailable),
              flowField: radarPatch?.flowField ?? null,
              opticalAdvectionSpeedKmH: radarPatch?.radarAvailable
                ? radarPatch.opticalAdvectionSpeedKmH
                : 0,
              opticalAdvectionFromDeg: radarPatch?.radarAvailable
                ? radarPatch.opticalAdvectionFromDeg
                : radarNowcast.advectionFromDeg,
              pressureDelta3hHpa: pressureDelta3h,
              hourly,
              hourlySoundings,
              waterBody: isBursaDomain
                ? {
                    marmaraSstC: marmaraSstBundle?.currentSstC ?? null,
                    westBlackSeaSstC: bursaLiveMarineSst?.westBlackSeaSstC ?? null,
                    seaOrLakeTempC: marmaraSstBundle?.currentSstC ?? null,
                    dekActive: dekActiveNow
                  }
                : {
                    seaOrLakeTempC: isNationalTrProvince ? primaryLiveWaterTempC : null,
                    dekActive: dekActiveNow
                  },
              thermoBaseline22: isBursaDomain ? latestBursaThermoBaseline22 : null,
              bursaMicrogrid: isBursaDomain ? bursaMicrogrid2d : null,
              microgridStartUtcKey: isBursaDomain ? h0UtcKey : undefined,
              maxForecastHours: 4
            });
          } catch {
            return undefined;
          }
        })()
      : undefined;

  const bundle: WeatherBundle = {
    location: {
      ...location,
      elevation: cityElevationM,
      timezone: resolvedTimezone
    },
    provinceSummary,
    source: isLiveVerified
      ? "hybrid-nwp-verified"
      : activeModels.length >= 2
        ? "hybrid-nwp"
        : "open-meteo",
    fetchedAt: fetchedAtIso,
    timezone: resolvedTimezone,
    utcOffsetSeconds,
    freshness: bundleFreshness,
    current: canonicalNow.current,
    airQuality,
    hourly,
    minutely15,
    daily,
    subseasonal,
    sounding: hourlySoundings[0] ?? initialSounding,
    hourlySoundings,
    nativeConvective: {
      cape: nominalHour0?.cape ?? null,
      cin: nominalHour0?.cin ?? null,
      liftedIndex: nominalHour0?.liftedIndex ?? null,
      freezingLevelM: nominalHour0?.freezingLevelM ?? null,
      lightningPotential: minutely15[0]?.lightningPotential ?? null
    },
    storm: stormAssessment,
    snowAndLightning: snowAndLightningSummary,
    ...(cryosphereSummary ? { cryosphere: cryosphereSummary } : {}),
    ...(bursaBrainWarnings ? { bursaBrainWarnings } : {}),
    ...(radarSystemIntel ? { radarSystemIntel } : {}),
    hybrid
  };

  const effectiveTtl =
    bundleStatus === "live" ? WEATHER_TTL_MS : WEATHER_DEGRADED_TTL_MS;
  const existingMemForKey = weatherCacheByProvince
    .get(resolvedProvinceCode)
    ?.get(key);
  const preserveHealthyMemStale =
    (hybridFailed || activeModels.length < 4) &&
    existingMemForKey !== undefined &&
    existingMemForKey.staleUntil > savedNowMs &&
    existingMemForKey.value.hybrid.activeModels.length >= 4;
  if (!preserveHealthyMemStale) {
    setPartitionEntry(weatherCacheByProvince, resolvedProvinceCode, key, {
      value: bundle,
      expiresAt: savedNowMs + effectiveTtl,
      staleUntil: savedNowMs + WEATHER_STALE_MS,
      cachedAtMs: savedNowMs,
      provinceCode: resolvedProvinceCode
    });
  }

  const weatherDiskOpts = {
    provinceCode: resolvedProvinceCode,
    elevationM: cityElevationM,
    id: isCanonicalBursaCenter
      ? (location.id || "bursa-tr")
      : (location.id || undefined),
    district: isCanonicalBursaCenter
      ? undefined
      : (location.district || undefined)
  };
  if (
    !hybridFailed &&
    activeModels.length >= 4 &&
    (bundleStatus === "live" ||
      !getWeatherSnapshotFromDisk(location.lat, location.lon, savedNowMs, weatherDiskOpts))
  ) {
    saveWeatherSnapshotToDisk(bundle, savedNowMs, false, weatherDiskOpts);
  }

  return cloneIsolatedValue(bundle);
  })();

  inFlightWeatherByKey.set(singleflightKey, singleflightTask);
  try {
    return await singleflightTask;
  } finally {
    if (inFlightWeatherByKey.get(singleflightKey) === singleflightTask) {
      inFlightWeatherByKey.delete(singleflightKey);
    }
  }
}

/** Alias exported for callers/tests referencing `getWeatherBundle` */
export const getWeatherBundle = fetchWeatherBundle;

export interface MultiModelFetchOptions {
  id?: string;
  district?: string;
  name?: string;
  admin1?: string;
  country?: string;
  elevation?: number;
  timezone?: string;
  provinceCode?: string;
  forceFreshUpstream?: boolean;
}

export async function fetchMultiModelBundle(
  latOrLocation: number | GeoLocation,
  maybeLon?: number,
  options?: MultiModelFetchOptions
): Promise<MultiModelBundle> {
  let rawInputLat: number;
  let rawInputLon: number;
  let candidateBaseLoc: GeoLocation;

  if (typeof latOrLocation === "object" && latOrLocation !== null) {
    rawInputLat = latOrLocation.lat;
    rawInputLon = latOrLocation.lon;
    candidateBaseLoc = {
      ...latOrLocation,
      ...(options?.id !== undefined ? { id: options.id } : {}),
      ...(options?.district !== undefined ? { district: options.district } : {}),
      ...(options?.name !== undefined ? { name: options.name } : {}),
      ...(options?.admin1 !== undefined ? { admin1: options.admin1 } : {}),
      ...(options?.country !== undefined ? { country: options.country } : {}),
      ...(options?.elevation !== undefined ? { elevation: options.elevation } : {}),
      ...(options?.timezone !== undefined ? { timezone: options.timezone } : {}),
      ...(options?.provinceCode !== undefined ? { provinceCode: options.provinceCode } : {})
    };
  } else {
    rawInputLat = latOrLocation;
    rawInputLon =
      typeof maybeLon === "number" && Number.isFinite(maybeLon)
        ? maybeLon
        : DEFAULT_LOCATION.lon;

    const prelimRes = resolveProvinceCode({
      lat: rawInputLat,
      lon: rawInputLon,
      admin1: options?.admin1 ?? null,
      explicitProvinceCode: options?.provinceCode ?? null
    });

    const isBareBursaCenter =
      prelimRes.provinceCode === "TR-16" &&
      options !== undefined &&
      !options.name &&
      !options.id &&
      !options.district &&
      (options.elevation === undefined ||
        options.elevation === 100 ||
        options.elevation === 155) &&
      ((Math.abs(rawInputLat - BURSA_WMO_17116_LAT) <= 0.008 &&
        Math.abs(rawInputLon - BURSA_WMO_17116_LON) <= 0.008) ||
        (Math.abs(rawInputLat - 40.1885) <= 0.008 &&
          Math.abs(rawInputLon - 29.061) <= 0.008) ||
        (Math.abs(rawInputLat - 40.1956) <= 0.008 &&
          Math.abs(rawInputLon - 29.0601) <= 0.008));

    candidateBaseLoc = {
      id: options?.id ?? (isBareBursaCenter ? "bursa-tr" : ""),
      name: options?.name ?? (isBareBursaCenter ? "Bursa" : ""),
      admin1: options?.admin1,
      ...(options?.district ? { district: options.district } : {}),
      country: options?.country ?? "",
      lat: rawInputLat,
      lon: rawInputLon,
      elevation: options?.elevation,
      timezone: options?.timezone,
      provinceCode: options?.provinceCode
    };
  }

  const adm1ModelRes = resolveProvinceCode({
    lat: candidateBaseLoc.lat,
    lon: candidateBaseLoc.lon,
    admin1: candidateBaseLoc.admin1 ?? null,
    countryCode: candidateBaseLoc.countryCode ?? null,
    explicitProvinceCode: candidateBaseLoc.provinceCode ?? null
  });
  const resolvedProvinceCode: ProvinceCode = adm1ModelRes.provinceCode;

  const rawCanonicalLoc: GeoLocation =
    resolvedProvinceCode === "TR-16" &&
    (typeof latOrLocation === "object" || options !== undefined)
      ? normalizeCanonicalBursaLocation(candidateBaseLoc)
      : candidateBaseLoc;

  const sanitizeModelId = (rawId: string | undefined): string => {
    const trimmed = (rawId ?? "").trim();
    if (!trimmed) return "";
    if (/^tr-\d+$/i.test(trimmed) && trimmed.toUpperCase() !== resolvedProvinceCode) {
      return "";
    }
    const curatedMatch = trimmed.match(/^tr-(0[1-9]|[1-7][0-9]|8[01])(?:-|$)/i);
    if (curatedMatch && `TR-${curatedMatch[1]}` !== resolvedProvinceCode) {
      return "";
    }
    const lower = trimmed.toLowerCase();
    if ((lower === "bursa-tr" || lower.startsWith("bursa-")) && resolvedProvinceCode !== "TR-16") {
      return "";
    }
    return trimmed;
  };

  const canonicalLoc: GeoLocation = {
    ...rawCanonicalLoc,
    id: sanitizeModelId(rawCanonicalLoc.id)
  };

  const lat = canonicalLoc.lat;
  const lon = canonicalLoc.lon;
  const hasExplicitElev =
    typeof canonicalLoc.elevation === "number" &&
    Number.isFinite(canonicalLoc.elevation);
  const matchedModelCatalogEntry =
    resolvedProvinceCode !== "GLOBAL" && canonicalLoc.id
      ? (getTrCatalogEntryById(canonicalLoc.id) ??
          resolveTrCatalogEntryById(canonicalLoc.id))
      : undefined;
  const validModelCatalogEntry =
    matchedModelCatalogEntry &&
    matchedModelCatalogEntry.provinceCode === resolvedProvinceCode
      ? matchedModelCatalogEntry
      : undefined;

  let elevRounded = hasExplicitElev
    ? Math.round(canonicalLoc.elevation as number)
    : undefined;
  if (
    elevRounded === undefined &&
    validModelCatalogEntry &&
    Number.isFinite(validModelCatalogEntry.elevationM)
  ) {
    elevRounded = Math.round(validModelCatalogEntry.elevationM);
  }

  const isCanonBursaModel =
    resolvedProvinceCode === "TR-16" &&
    isWithinBursaDomain(lat, lon) &&
    isCanonicalBursaWmoOrigin({
      ...canonicalLoc,
      elevation: elevRounded ?? canonicalLoc.elevation
    });

  const effectiveModelDistrict = isCanonBursaModel
    ? undefined
    : (canonicalLoc.district ??
      (validModelCatalogEntry && validModelCatalogEntry.kind !== "province_center"
        ? validModelCatalogEntry.name
        : undefined));

  const canonModelKeyId =
    canonicalizeProvinceCenterIdAlias(
      canonicalLoc.id,
      resolvedProvinceCode,
      effectiveModelDistrict
    ) ?? canonicalLoc.id;
  const effectiveModelDistrictForKey =
    isCanonicalProvinceCenterId(canonModelKeyId, resolvedProvinceCode) &&
    (effectiveModelDistrict ?? "").trim().toLocaleLowerCase("tr-TR") === "merkez"
      ? undefined
      : effectiveModelDistrict;

  const key = makeStrictProvinceCacheKey({
    provinceCode: resolvedProvinceCode,
    locationId: canonModelKeyId,
    district: effectiveModelDistrictForKey,
    lat,
    lon,
    elevationM: elevRounded
  });

  const attachIdentityMeta = (base: MultiModelBundle): MultiModelBundle => ({
    ...base,
    ...(canonicalLoc.id
      ? { id: canonicalLoc.id }
      : base.id
        ? { id: base.id }
        : {}),
    ...(effectiveModelDistrict !== undefined
      ? { district: effectiveModelDistrict }
      : base.district !== undefined
        ? { district: base.district }
        : {}),
    ...(resolvedProvinceCode !== "GLOBAL" ? { provinceCode: resolvedProvinceCode } : {}),
    ...(elevRounded !== undefined
      ? { elevation: elevRounded }
      : base.elevation !== undefined
        ? { elevation: base.elevation }
        : {}),
    ...(canonicalLoc.name
      ? { name: canonicalLoc.name }
      : base.name
        ? { name: base.name }
        : {}),
    ...(canonicalLoc.admin1 !== undefined
      ? { admin1: canonicalLoc.admin1 }
      : base.admin1 !== undefined
        ? { admin1: base.admin1 }
        : {}),
    ...(canonicalLoc.country
      ? { country: canonicalLoc.country }
      : base.country
        ? { country: base.country }
        : {})
  });

  const nowMs = Date.now();
  const cached = !options?.forceFreshUpstream
    ? getFreshPartitionEntry(modelCacheByProvince, resolvedProvinceCode, key, nowMs)
    : null;
  if (cached) {
    return reanchorMultiModelBundleToNow(attachIdentityMeta(cached.value), nowMs, {
      status: cached.value.freshness?.status ?? "live",
      sourceTier: cached.value.freshness?.sourceTier ?? "live",
      cachedAtMs: cached.cachedAtMs,
      modelsRespondedCount: cached.value.freshness?.modelsRespondedCount
    });
  }

  const modelsDiskLookupOpts = {
    provinceCode: resolvedProvinceCode,
    elevationM: elevRounded,
    id: isCanonBursaModel
      ? (canonicalLoc.id || "bursa-tr")
      : (canonicalLoc.id || undefined),
    district: isCanonBursaModel
      ? undefined
      : (effectiveModelDistrict || undefined)
  };

  if (isCloudKvEnabled()) {
    await hydrateSnapshotShardFromCloud(resolvedProvinceCode);

    if (!options?.forceFreshUpstream) {
      const cloudModelsNowMs = Date.now();
      const cloudModelsHit =
        getModelsSnapshotFromDisk(lat, lon, cloudModelsNowMs, modelsDiskLookupOpts) ??
        (rawInputLat !== lat || rawInputLon !== lon
          ? getModelsSnapshotFromDisk(
              rawInputLat,
              rawInputLon,
              cloudModelsNowMs,
              modelsDiskLookupOpts
            )
          : null);

      if (
        cloudModelsHit &&
        cloudModelsHit.fromCloud === true &&
        cloudModelsNowMs - cloudModelsHit.savedAtMs <= CLOUD_FRESH_SERVE_MAX_AGE_MS &&
        (cloudModelsHit.models.freshness?.status ?? "live") === "live" &&
        (cloudModelsHit.models.freshness?.modelsRespondedCount ?? 8) >= 4 &&
        (resolvedProvinceCode !== "TR-16" ||
          cloudModelsHit.models.calibrationVersion === "6.3") &&
        (elevRounded === undefined ||
          cloudModelsHit.models.elevation === undefined ||
          Math.abs(cloudModelsHit.models.elevation - elevRounded) <= 65)
      ) {
        const cloudModelsReanchored = reanchorMultiModelBundleToNow(
          attachIdentityMeta(cloudModelsHit.models),
          cloudModelsNowMs,
          {
            status: "live",
            sourceTier: "cloud-vault",
            cachedAtMs: cloudModelsHit.savedAtMs,
            modelsRespondedCount:
              cloudModelsHit.models.freshness?.modelsRespondedCount
          }
        );
        const remainingExpiresAt = Math.max(
          cloudModelsNowMs + 1_000,
          cloudModelsHit.savedAtMs + CLOUD_FRESH_SERVE_MAX_AGE_MS
        );
        setPartitionEntry(modelCacheByProvince, resolvedProvinceCode, key, {
          value: cloudModelsReanchored,
          expiresAt: remainingExpiresAt,
          staleUntil: cloudModelsHit.savedAtMs + MODEL_STALE_MS,
          cachedAtMs: cloudModelsHit.savedAtMs,
          provinceCode: resolvedProvinceCode
        });
        return cloneIsolatedValue(cloudModelsReanchored);
      }
    }
  }

  const isModelBursaDomain =
    resolvedProvinceCode === "TR-16" && isWithinBursaDomain(lat, lon);
  const modelBursaDistProfile =
    isModelBursaDomain && !isCanonBursaModel && elevRounded === undefined
      ? resolveBursaDistrictProfile(canonicalLoc)
      : null;
  const effectiveModelSynElevM =
    elevRounded ??
    (modelBursaDistProfile
      ? Math.round(modelBursaDistProfile.effectiveElevationM)
      : undefined);
  const modelSynopticIdentity: SynopticLocationIdentity = {
    provinceCode: resolvedProvinceCode,
    id: isCanonBursaModel ? (canonicalLoc.id || "bursa-tr") : canonicalLoc.id,
    district: isCanonBursaModel ? undefined : effectiveModelDistrict,
    lat,
    lon,
    elevationM: effectiveModelSynElevM,
    isCanonicalBursaCenter: isCanonBursaModel,
    isBursaDomain: isModelBursaDomain
  };

  const modelSynCube = isSynopticCubeEnabled()
    ? await readSynopticCubeForLocation(modelSynopticIdentity, Date.now(), [
        "hybrid",
        "forecast"
      ])
    : null;

  const deriveMultiModelFromSynopticHybrid = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rawHybrid: Record<string, any> | null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rawForecast: Record<string, any> | null,
    hybridSavedAtMs: number,
    fromCloud: boolean,
    status: "live" | "stale",
    staleReason?: string
  ): MultiModelBundle | null => {
    const hObj = rawHybrid?.hourly;
    const rawUtcTimes: string[] = Array.isArray(hObj?.time) ? hObj.time : [];
    if (!hObj || rawUtcTimes.length === 0) return null;

    const deriveNowMs = Date.now();
    const targetTz = String(
      rawForecast?.timezone ??
        canonicalLoc.timezone ??
        (resolvedProvinceCode !== "GLOBAL" ? "Europe/Istanbul" : "UTC")
    );
    const prelimOffsetSec =
      typeof rawForecast?.utc_offset_seconds === "number" &&
      Number.isFinite(rawForecast.utc_offset_seconds)
        ? Number(rawForecast.utc_offset_seconds)
        : resolvedProvinceCode !== "GLOBAL" || targetTz === "Europe/Istanbul"
          ? 10800
          : 0;
    const effTz =
      targetTz === "UTC" && prelimOffsetSec !== 0 ? undefined : targetTz;
    const tzRes = createFastZonedTimeResolver(effTz, prelimOffsetSec);
    const resolvedOffsetSec = tzRes.epochMsToLocalParts(deriveNowMs).offsetSeconds;

    const validIndices: number[] = [];
    const utcMsArr: number[] = [];
    const localIsoTimes: string[] = [];
    for (let idx = 0; idx < rawUtcTimes.length; idx++) {
      const tStr = String(rawUtcTimes[idx] ?? "").trim();
      if (!tStr) continue;
      const uMs = Date.parse(tStr.endsWith("Z") ? tStr : `${tStr}Z`);
      if (!Number.isFinite(uMs)) continue;
      validIndices.push(idx);
      utcMsArr.push(uMs);
      localIsoTimes.push(tzRes.epochMsToLocalParts(uMs).isoMinute);
    }
    if (localIsoTimes.length === 0) return null;

    let startPos = utcMsArr.findIndex(
      (tMs) => tMs <= deriveNowMs && deriveNowMs < tMs + 3600_000
    );
    if (startPos < 0) {
      const floorHourMs = Math.floor(deriveNowMs / 3600_000) * 3600_000;
      startPos = utcMsArr.findIndex((tMs) => tMs >= floorHourMs);
    }
    if (startPos < 0) startPos = 0;

    const originTodayYmd = localIsoTimes[startPos].slice(0, 10);
    const endPos = Math.min(startPos + 360, localIsoTimes.length);

    const buildDerivedSeries = (
      prefix: string,
      useIfs025ForIfs = false
    ): ModelSeriesPoint[] => {
      const out: ModelSeriesPoint[] = [];
      for (let p = startPos; p < endPos; p++) {
        const rawIdx = validIndices[p];
        const tLocal = localIsoTimes[p];
        const ifsVal = useIfs025ForIfs
          ? (toFiniteNum(hObj[`${prefix}_ecmwf_ifs025`]?.[rawIdx]) ??
            toFiniteNum(hObj[`${prefix}_ecmwf_ifs`]?.[rawIdx]))
          : (toFiniteNum(hObj[`${prefix}_ecmwf_ifs`]?.[rawIdx]) ??
            toFiniteNum(hObj[`${prefix}_ecmwf_ifs025`]?.[rawIdx]));
        const iconVal =
          toFiniteNum(hObj[`${prefix}_icon_seamless`]?.[rawIdx]) ??
          toFiniteNum(hObj[`${prefix}_icon_global`]?.[rawIdx]);
        out.push({
          time: tLocal,
          hourLabel: tLocal.slice(11, 16),
          dayLabel: formatRelativeDayLabelTr(
            tLocal.slice(0, 10),
            originTodayYmd,
            "plusDay"
          ),
          ecmwfIfs: ifsVal,
          ecmwfAifs: toFiniteNum(
            hObj[`${prefix}_ecmwf_aifs025_single`]?.[rawIdx]
          ),
          icon: iconVal,
          ukmo: toFiniteNum(hObj[`${prefix}_ukmo_seamless`]?.[rawIdx]),
          meteofrance: toFiniteNum(
            hObj[`${prefix}_meteofrance_seamless`]?.[rawIdx]
          ),
          gfs: toFiniteNum(hObj[`${prefix}_gfs_seamless`]?.[rawIdx]),
          gem: toFiniteNum(hObj[`${prefix}_gem_seamless`]?.[rawIdx]),
          jma: toFiniteNum(hObj[`${prefix}_jma_seamless`]?.[rawIdx])
        });
      }
      return out;
    };

    const temp2m = buildDerivedSeries("temperature_2m");
    const temp850 = buildDerivedSeries("temperature_850hPa", true);
    const precip = buildDerivedSeries("precipitation");
    const wind10m = buildDerivedSeries("wind_speed_10m");

    const modelsRespondedCount = CORE_MODEL_KEYS.filter((k) =>
      temp2m.some((pt) => pt[k] !== null && pt[k] !== undefined)
    ).length;
    if (temp2m.length === 0 || modelsRespondedCount < 4) {
      return null;
    }

    const sumSlice = (arr: ModelSeriesPoint[], field: CoreModelKey) =>
      Number(arr.reduce((acc, pt) => acc + (pt[field] ?? 0), 0).toFixed(1));
    const minSlice = (arr: ModelSeriesPoint[], field: CoreModelKey) => {
      const vals = arr
        .map((pt) => pt[field])
        .filter((v): v is number => v !== null && v !== undefined);
      return vals.length > 0 ? Math.min(...vals) : null;
    };

    let maxSpreadTemp2m = 0;
    for (const pt of temp2m) {
      const vals = CORE_MODEL_KEYS.map((k) => pt[k]).filter(
        (v): v is number => v !== null && v !== undefined
      );
      if (vals.length >= 2) {
        maxSpreadTemp2m = Math.max(
          maxSpreadTemp2m,
          Number((Math.max(...vals) - Math.min(...vals)).toFixed(1))
        );
      }
    }

    const precip72h = Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [k, sumSlice(precip.slice(0, 72), k)])
    ) as Record<CoreModelKey, number>;
    const precip168h = Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [k, sumSlice(precip.slice(0, 168), k)])
    ) as Record<CoreModelKey, number>;
    // 360 saatlik toplam yalnızca model 168 saatten uzun seri veriyorsa anlamlıdır;
    // aksi halde 168 saatlik toplamın kopyası olur ve null bırakılır.
    const precip360h = Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [
        k,
        precip.slice(168).some((pt) => pt[k] !== null && pt[k] !== undefined)
          ? sumSlice(precip, k)
          : null
      ])
    ) as Record<CoreModelKey, number | null>;
    const min850hPa = Object.fromEntries(
      CORE_MODEL_KEYS.map((k) => [k, minSlice(temp850, k)])
    ) as Record<CoreModelKey, number | null>;

    const resolvedElev =
      effectiveModelSynElevM ??
      (typeof rawForecast?.elevation === "number" &&
      Number.isFinite(rawForecast.elevation)
        ? Math.round(rawForecast.elevation)
        : undefined);
    const fetchedIso = new Date(hybridSavedAtMs).toISOString();

    const derivedBundle: MultiModelBundle = {
      fetchedAt: fetchedIso,
      calibrationVersion: "6.3",
      lat,
      lon,
      ...(canonicalLoc.id ? { id: canonicalLoc.id } : {}),
      ...(effectiveModelDistrict ? { district: effectiveModelDistrict } : {}),
      ...(resolvedProvinceCode !== "GLOBAL"
        ? { provinceCode: resolvedProvinceCode }
        : {}),
      ...(resolvedElev !== undefined ? { elevation: resolvedElev } : {}),
      ...(canonicalLoc.name ? { name: canonicalLoc.name } : {}),
      ...(canonicalLoc.admin1 !== undefined
        ? { admin1: canonicalLoc.admin1 }
        : {}),
      ...(canonicalLoc.country ? { country: canonicalLoc.country } : {}),
      timezone: targetTz,
      utcOffsetSeconds: resolvedOffsetSec,
      freshness: buildFreshnessMeta(fetchedIso, deriveNowMs, {
        status,
        sourceTier: fromCloud
          ? "cloud-vault"
          : status === "live"
            ? "live"
            : "memory-stale",
        cachedAtMs: hybridSavedAtMs,
        staleReason,
        modelsRespondedCount
      }),
      temp2m,
      temp850,
      precip,
      wind10m,
      summary: {
        precip72h,
        precip168h,
        precip360h,
        maxSpreadTemp2m,
        min850hPa
      }
    };

    if (status === "live") {
      setPartitionEntry(modelCacheByProvince, resolvedProvinceCode, key, {
        value: derivedBundle,
        expiresAt: deriveNowMs + MODEL_TTL_MS,
        staleUntil: hybridSavedAtMs + MODEL_STALE_MS,
        cachedAtMs: hybridSavedAtMs,
        provinceCode: resolvedProvinceCode
      });
      saveModelsSnapshotToDisk(derivedBundle, hybridSavedAtMs, false, {
        provinceCode: resolvedProvinceCode,
        elevationM: resolvedElev,
        id: isCanonBursaModel
          ? (canonicalLoc.id || "bursa-tr")
          : (canonicalLoc.id || undefined),
        district: isCanonBursaModel
          ? undefined
          : (effectiveModelDistrict || undefined)
      });
    }

    return cloneIsolatedValue(derivedBundle);
  };

  if (
    !options?.forceFreshUpstream &&
    modelSynCube?.hybrid.fresh &&
    modelSynCube.hybrid.savedAtMs !== null
  ) {
    const derivedFresh = deriveMultiModelFromSynopticHybrid(
      modelSynCube.hybrid.fresh,
      modelSynCube.forecast.fresh ?? modelSynCube.forecast.stale,
      modelSynCube.hybrid.savedAtMs,
      modelSynCube.hybrid.fromCloud,
      "live"
    );
    if (derivedFresh) {
      return derivedFresh;
    }
  }

  const resolveStaleModels = (reason: string): MultiModelBundle | null => {
    if (modelSynCube?.hybrid.stale && modelSynCube.hybrid.savedAtMs !== null) {
      const derivedStale = deriveMultiModelFromSynopticHybrid(
        modelSynCube.hybrid.stale,
        modelSynCube.forecast.fresh ?? modelSynCube.forecast.stale,
        modelSynCube.hybrid.savedAtMs,
        modelSynCube.hybrid.fromCloud,
        "stale",
        reason
      );
      if (derivedStale) {
        return derivedStale;
      }
    }
    const fallbackNow = Date.now();
    const sub = modelCacheByProvince.get(resolvedProvinceCode);
    const staleEntry = sub?.get(key);
    if (staleEntry && staleEntry.staleUntil > fallbackNow) {
      return reanchorMultiModelBundleToNow(
        attachIdentityMeta(cloneIsolatedValue(staleEntry.value)),
        fallbackNow,
        {
          status: "stale",
          sourceTier: "memory-stale",
          cachedAtMs: staleEntry.cachedAtMs,
          staleReason: reason,
          modelsRespondedCount: staleEntry.value.freshness?.modelsRespondedCount
        }
      );
    }
    const diskHit =
      getModelsSnapshotFromDisk(lat, lon, fallbackNow, modelsDiskLookupOpts) ??
      (rawInputLat !== lat || rawInputLon !== lon
        ? getModelsSnapshotFromDisk(rawInputLat, rawInputLon, fallbackNow, modelsDiskLookupOpts)
        : null);
    if (
      diskHit &&
      (elevRounded === undefined ||
        diskHit.models.elevation === undefined ||
        Math.abs(diskHit.models.elevation - elevRounded) <= 65)
    ) {
      return reanchorMultiModelBundleToNow(
        attachIdentityMeta(diskHit.models),
        fallbackNow,
        {
          status: "stale",
          sourceTier: diskHit.fromCloud ? "cloud-vault" : "disk-stale",
          cachedAtMs: diskHit.savedAtMs,
          staleReason: reason,
          modelsRespondedCount: diskHit.models.freshness?.modelsRespondedCount
        }
      );
    }
    return null;
  };

  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", lat.toFixed(4));
  url.searchParams.set("longitude", lon.toFixed(4));
  if (elevRounded !== undefined) {
    url.searchParams.set("elevation", String(elevRounded));
  }
  url.searchParams.set("current", "temperature_2m");
  url.searchParams.set(
    "hourly",
    "temperature_2m,precipitation,wind_speed_10m,temperature_850hPa"
  );
  url.searchParams.set(
    "models",
    "ecmwf_ifs,ecmwf_aifs025_single,icon_seamless,ukmo_seamless,meteofrance_seamless,gfs_seamless,gem_seamless,jma_seamless,ecmwf_ifs025,icon_global"
  );
  url.searchParams.set("forecast_days", "16");
  url.searchParams.set("timezone", "auto");

  const res = await fetchWithRetry(url.toString(), 11000, 1).catch(() => null);
  if (!res || !res.ok) {
    const stale = resolveStaleModels(
      res ? `Çoklu model servisi HTTP ${res.status} döndürdü` : "Çoklu model servisine ulaşılamadı"
    );
    if (stale) return stale;
    throw new Error(
      res ? `Open-Meteo multi-model HTTP ${res.status}` : "Open-Meteo multi-model unreachable"
    );
  }

  const json = await res.json().catch(() => null);
  const cur = json?.current ?? {};
  const h = json?.hourly ?? {};
  const times: string[] = Array.isArray(h.time) ? h.time : [];
  if (times.length === 0) {
    const stale = resolveStaleModels("Çoklu model serisi boş döndü");
    if (stale) return stale;
    throw new Error("Open-Meteo multi-model payload empty");
  }

  const resolvedTimezone = String(json.timezone ?? canonicalLoc.timezone ?? "UTC");
  const utcOffsetSeconds = Number(json.utc_offset_seconds ?? 0);
  const effectiveModelTz =
    resolvedTimezone === "UTC" && utcOffsetSeconds !== 0
      ? undefined
      : resolvedTimezone;
  const modelTzResolver = createFastZonedTimeResolver(
    effectiveModelTz,
    utcOffsetSeconds
  );

  const timesUtcMs: number[] = new Array(times.length);
  for (let idx = 0; idx < times.length; idx++) {
    const prevUtcMs = idx > 0 ? timesUtcMs[idx - 1] : undefined;
    timesUtcMs[idx] = modelTzResolver
      .localIsoToUtcDate(times[idx], prevUtcMs)
      .getTime();
  }

  const curTimeRaw = typeof cur.time === "string" ? cur.time.trim() : "";
  const startIdx = resolveDstSafeStartHourIndex({
    times,
    timesUtcMs,
    curTimeRaw,
    utcOffsetSeconds,
    tzResolver: modelTzResolver,
    nowEpochMs: Date.now()
  });

  const originTodayYmd = times[startIdx].slice(0, 10);
  const endIdx = Math.min(startIdx + 360, times.length);

  const buildSeries = (
    prefix: string,
    useIfs025ForIfs = false
  ): ModelSeriesPoint[] => {
    const out: ModelSeriesPoint[] = [];
    for (let i = startIdx; i < endIdx; i++) {
      const t = times[i];
      const ifsVal = useIfs025ForIfs
        ? (toFiniteNum(h[`${prefix}_ecmwf_ifs025`]?.[i]) ??
          toFiniteNum(h[`${prefix}_ecmwf_ifs`]?.[i]))
        : (toFiniteNum(h[`${prefix}_ecmwf_ifs`]?.[i]) ??
          toFiniteNum(h[`${prefix}_ecmwf_ifs025`]?.[i]));
      const iconVal =
        toFiniteNum(h[`${prefix}_icon_seamless`]?.[i]) ??
        toFiniteNum(h[`${prefix}_icon_global`]?.[i]);
      out.push({
        time: t,
        hourLabel: t.slice(11, 16),
        dayLabel: formatRelativeDayLabelTr(t.slice(0, 10), originTodayYmd, "plusDay"),
        ecmwfIfs: ifsVal,
        ecmwfAifs: toFiniteNum(h[`${prefix}_ecmwf_aifs025_single`]?.[i]),
        icon: iconVal,
        ukmo: toFiniteNum(h[`${prefix}_ukmo_seamless`]?.[i]),
        meteofrance: toFiniteNum(h[`${prefix}_meteofrance_seamless`]?.[i]),
        gfs: toFiniteNum(h[`${prefix}_gfs_seamless`]?.[i]),
        gem: toFiniteNum(h[`${prefix}_gem_seamless`]?.[i]),
        jma: toFiniteNum(h[`${prefix}_jma_seamless`]?.[i])
      });
    }
    return out;
  };

  const temp2m = buildSeries("temperature_2m");
  const temp850 = buildSeries("temperature_850hPa", true);
  const precip = buildSeries("precipitation");
  const wind10m = buildSeries("wind_speed_10m");

  const slice72 = <T,>(arr: T[]) => arr.slice(0, 72);
  const sumSlice = (arr: ModelSeriesPoint[], field: CoreModelKey) =>
    Number(arr.reduce((acc, p) => acc + (p[field] ?? 0), 0).toFixed(1));

  const minSlice = (arr: ModelSeriesPoint[], field: CoreModelKey) => {
    const vals = arr
      .map((p) => p[field])
      .filter((v): v is number => v !== null && v !== undefined);
    return vals.length > 0 ? Math.min(...vals) : null;
  };

  let maxSpreadTemp2m = 0;
  for (const pt of temp2m) {
    const vals = CORE_MODEL_KEYS.map((k) => pt[k]).filter(
      (v): v is number => v !== null && v !== undefined
    );
    if (vals.length >= 2) {
      maxSpreadTemp2m = Math.max(
        maxSpreadTemp2m,
        Number((Math.max(...vals) - Math.min(...vals)).toFixed(1))
      );
    }
  }

  const precip72h = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, sumSlice(slice72(precip), k)])
  ) as Record<CoreModelKey, number>;
  const precip168h = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, sumSlice(precip.slice(0, 168), k)])
  ) as Record<CoreModelKey, number>;
  const precip360h = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [
      k,
      precip.slice(168).some((pt) => pt[k] !== null && pt[k] !== undefined)
        ? sumSlice(precip, k)
        : null
    ])
  ) as Record<CoreModelKey, number | null>;
  const min850hPa = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, minSlice(temp850, k)])
  ) as Record<CoreModelKey, number | null>;

  const modelsRespondedCount = CORE_MODEL_KEYS.filter((k) =>
    temp2m.some((pt) => pt[k] !== null && pt[k] !== undefined)
  ).length;

  const savedMs = Date.now();
  const fetchedIso = new Date(savedMs).toISOString();
  const resolvedElevation =
    elevRounded !== undefined
      ? elevRounded
      : typeof json?.elevation === "number" && Number.isFinite(json.elevation)
        ? Math.round(json.elevation)
        : undefined;

  const bundle: MultiModelBundle = {
    fetchedAt: fetchedIso,
    calibrationVersion: "6.3",
    lat,
    lon,
    ...(canonicalLoc.id ? { id: canonicalLoc.id } : {}),
    ...(effectiveModelDistrict ? { district: effectiveModelDistrict } : {}),
    ...(resolvedProvinceCode !== "GLOBAL" ? { provinceCode: resolvedProvinceCode } : {}),
    ...(resolvedElevation !== undefined ? { elevation: resolvedElevation } : {}),
    ...(canonicalLoc.name ? { name: canonicalLoc.name } : {}),
    ...(canonicalLoc.admin1 !== undefined ? { admin1: canonicalLoc.admin1 } : {}),
    ...(canonicalLoc.country ? { country: canonicalLoc.country } : {}),
    timezone: resolvedTimezone,
    utcOffsetSeconds,
    freshness: buildFreshnessMeta(fetchedIso, savedMs, {
      status: modelsRespondedCount >= 4 ? "live" : "degraded",
      sourceTier: "live",
      cachedAtMs: savedMs,
      modelsRespondedCount
    }),
    temp2m,
    temp850,
    precip,
    wind10m,
    summary: {
      precip72h,
      precip168h,
      precip360h,
      maxSpreadTemp2m,
      min850hPa
    }
  };

  setPartitionEntry(modelCacheByProvince, resolvedProvinceCode, key, {
    value: bundle,
    expiresAt: savedMs + MODEL_TTL_MS,
    staleUntil: savedMs + MODEL_STALE_MS,
    cachedAtMs: savedMs,
    provinceCode: resolvedProvinceCode
  });
  const modelsDiskWriteOpts = {
    provinceCode: resolvedProvinceCode,
    elevationM: resolvedElevation,
    id: isCanonBursaModel
      ? (canonicalLoc.id || "bursa-tr")
      : (canonicalLoc.id || undefined),
    district: isCanonBursaModel
      ? undefined
      : (effectiveModelDistrict || undefined)
  };
  if (
    modelsRespondedCount >= 4 ||
    !getModelsSnapshotFromDisk(lat, lon, savedMs, modelsDiskWriteOpts)
  ) {
    saveModelsSnapshotToDisk(bundle, savedMs, false, modelsDiskWriteOpts);
  }
  return cloneIsolatedValue(bundle);
}

export async function fetchRadarMetadata(): Promise<RadarMetadata> {
  const nowMs = Date.now();
  if (radarCache && radarCache.expiresAt > nowMs) {
    return radarCache.value;
  }

  const res = await fetchWithRetry(
    "https://api.rainviewer.com/public/weather-maps.json",
    8000,
    1
  ).catch(() => null);

  if (!res || !res.ok) {
    if (radarCache && radarCache.staleUntil > Date.now()) {
      const genIso = new Date(radarCache.value.generated * 1000).toISOString();
      return {
        ...radarCache.value,
        freshness: buildFreshnessMeta(genIso, Date.now(), {
          status: "stale",
          sourceTier: "memory-stale",
          cachedAtMs: radarCache.cachedAtMs,
          staleReason: "Canlı radar servisi yanıt vermedi; son kareler korunuyor"
        })
      };
    }
    throw new Error(res ? `RainViewer HTTP ${res.status}` : "RainViewer unreachable");
  }

  const json = await res.json().catch(() => null);
  const past = Array.isArray(json?.radar?.past) ? json.radar.past : [];
  const nowcast = Array.isArray(json?.radar?.nowcast) ? json.radar.nowcast : [];
  const pastFrames: RadarFrame[] = past.map((f: { time: number; path: string }) => ({
    time: Number(f.time),
    path: String(f.path),
    isForecast: false
  }));
  const nowcastFrames: RadarFrame[] = nowcast.map((f: { time: number; path: string }) => ({
    time: Number(f.time),
    path: String(f.path),
    isForecast: true
  }));
  const frames: RadarFrame[] = [...pastFrames, ...nowcastFrames];
  const lastPastIndex =
    pastFrames.length > 0 ? pastFrames.length - 1 : Math.max(0, frames.length - 1);

  if (frames.length === 0 && radarCache && radarCache.staleUntil > Date.now()) {
    const genIso = new Date(radarCache.value.generated * 1000).toISOString();
    return {
      ...radarCache.value,
      freshness: buildFreshnessMeta(genIso, Date.now(), {
        status: "stale",
        sourceTier: "memory-stale",
        cachedAtMs: radarCache.cachedAtMs,
        staleReason: "Radar kare listesi boş döndü; son kareler korunuyor"
      })
    };
  }

  const savedMs = Date.now();
  const generatedSec = Number(json?.generated ?? Math.floor(savedMs / 1000));
  const genIso = new Date(generatedSec * 1000).toISOString();

  const meta: RadarMetadata = {
    host: String(json?.host ?? "https://tilecache.rainviewer.com"),
    generated: generatedSec,
    lastPastIndex,
    frames,
    freshness: buildFreshnessMeta(genIso, savedMs, {
      status: "live",
      sourceTier: "live",
      cachedAtMs: savedMs
    })
  };

  radarCache = {
    value: meta,
    expiresAt: savedMs + RADAR_TTL_MS,
    staleUntil: savedMs + RADAR_STALE_MS,
    cachedAtMs: savedMs,
    provinceCode: "GLOBAL"
  };
  return meta;
}

export function snapWindGridBounds(bounds: {
  south: number;
  west: number;
  north: number;
  east: number;
}): { south: number; west: number; north: number; east: number; cacheKey: string } {
  const rawSouth = Math.max(-80, Math.min(80, bounds.south));
  const rawNorth = Math.max(-80, Math.min(80, bounds.north));

  const step = 0.5;
  const south = Math.max(-80, Math.floor(Math.min(rawSouth, rawNorth) / step) * step);
  let north = Math.min(80, Math.ceil(Math.max(rawSouth, rawNorth) / step) * step);
  if (north - south < step) {
    north = Math.min(80, south + step);
  }

  if (bounds.east > bounds.west && bounds.east <= 180 && bounds.west >= -180) {
    const rawWest = Math.max(-180, Math.min(180, bounds.west));
    const rawEast = Math.max(-180, Math.min(180, bounds.east));
    const west = Math.max(-180, Math.floor(Math.min(rawWest, rawEast) / step) * step);
    let east = Math.min(180, Math.ceil(Math.max(rawWest, rawEast) / step) * step);
    if (east - west < step) {
      east = Math.min(180, west + step);
    }

    const cacheKey = `${south.toFixed(2)},${west.toFixed(2)},${north.toFixed(2)},${east.toFixed(2)}`;
    return { south, west, north, east, cacheKey };
  }

  const rawWest = Math.max(-180, Math.min(180, bounds.west));
  const unwrappedEast =
    bounds.east > 180
      ? Math.min(540, bounds.east)
      : Math.max(-180, Math.min(180, bounds.east)) + 360;
  const west = Math.max(-180, Math.floor(rawWest / step) * step);
  let east = Math.min(540, Math.ceil(unwrappedEast / step) * step);
  if (east - west < step) {
    east = Math.min(540, west + step);
  }

  const cacheKey = `${south.toFixed(2)},${west.toFixed(2)},${north.toFixed(2)},${east.toFixed(2)}`;
  return { south, west, north, east, cacheKey };
}

export async function fetchWindGrid(bounds: {
  south: number;
  west: number;
  north: number;
  east: number;
}): Promise<WindGridBundle> {
  const rows = 5;
  const cols = 5;
  const { south, west, north, east, cacheKey } = snapWindGridBounds(bounds);
  const nowMs = Date.now();
  const cached = windGridCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    return cloneIsolatedValue(cached.value);
  }

  let cloudStaleGrid: WindGridCloudEnvelope | null = null;
  if (isCloudKvEnabled()) {
    const cloudEnv = await cloudKvGetJson<WindGridCloudEnvelope>(
      buildCloudWindGridKey(cacheKey)
    );
    if (
      cloudEnv &&
      cloudEnv.version === 5 &&
      typeof cloudEnv.savedAtMs === "number" &&
      Number.isFinite(cloudEnv.savedAtMs) &&
      cloudEnv.grid &&
      Array.isArray(cloudEnv.grid.u) &&
      cloudEnv.grid.u.length === rows * cols
    ) {
      const checkNowMs = Date.now();
      const ageMs = Math.max(0, checkNowMs - cloudEnv.savedAtMs);
      if (ageMs <= WIND_GRID_CLOUD_FRESH_MS) {
        const freshCloudGrid: WindGridBundle = {
          ...cloneIsolatedValue(cloudEnv.grid),
          freshness: buildFreshnessMeta(cloudEnv.grid.fetchedAt, checkNowMs, {
            status: "live",
            sourceTier: "cloud-vault",
            cachedAtMs: cloudEnv.savedAtMs
          })
        };
        windGridCache.set(cacheKey, {
          value: freshCloudGrid,
          expiresAt: Math.max(
            checkNowMs + 1_000,
            cloudEnv.savedAtMs + WIND_GRID_TTL_MS
          ),
          staleUntil: cloudEnv.savedAtMs + WIND_GRID_STALE_MS,
          cachedAtMs: cloudEnv.savedAtMs,
          provinceCode: "GLOBAL"
        });
        return cloneIsolatedValue(freshCloudGrid);
      }
      if (ageMs <= WIND_GRID_CLOUD_STALE_MS) {
        cloudStaleGrid = cloudEnv;
      }
    }
  }

  const lats: string[] = [];
  const lons: string[] = [];
  for (let r = 0; r < rows; r++) {
    const lat = south + ((north - south) * r) / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const lon = west + ((east - west) * c) / (cols - 1);
      const wrappedLon =
        lon >= -180 && lon <= 180
          ? lon
          : ((((lon + 180) % 360) + 360) % 360) - 180;
      lats.push(lat.toFixed(3));
      lons.push(wrappedLon.toFixed(3));
    }
  }

  const resolveStaleWindGrid = (reason: string): WindGridBundle | null => {
    const stNowMs = Date.now();
    if (cached && cached.staleUntil > stNowMs) {
      return {
        ...cloneIsolatedValue(cached.value),
        freshness: buildFreshnessMeta(cached.value.fetchedAt, stNowMs, {
          status: "stale",
          sourceTier: "memory-stale",
          cachedAtMs: cached.cachedAtMs,
          staleReason: reason
        })
      };
    }
    if (cloudStaleGrid) {
      return {
        ...cloneIsolatedValue(cloudStaleGrid.grid),
        freshness: buildFreshnessMeta(cloudStaleGrid.grid.fetchedAt, stNowMs, {
          status: "stale",
          sourceTier: "cloud-vault",
          cachedAtMs: cloudStaleGrid.savedAtMs,
          staleReason: reason
        })
      };
    }
    return null;
  };

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats.join(",")}&longitude=${lons.join(",")}&current=wind_speed_10m,wind_direction_10m`;
  const res = await fetchWithRetry(url, 9000, 1).catch(() => null);
  if (!res || !res.ok) {
    const staleGrid = resolveStaleWindGrid(
      "Rüzgar ızgarası servisi yanıt vermedi; son vektör alanı korunuyor"
    );
    if (staleGrid) return staleGrid;
    throw new Error(
      res ? `Open-Meteo wind-grid HTTP ${res.status}` : "Open-Meteo wind-grid unreachable"
    );
  }

  const raw = await res.json().catch(() => null);
  if (!raw) {
    const staleGrid = resolveStaleWindGrid(
      "Rüzgar ızgarası yanıtı okunamadı; son vektör alanı korunuyor"
    );
    if (staleGrid) return staleGrid;
    throw new Error("Open-Meteo wind-grid payload invalid");
  }

  const list: Array<{ current?: { wind_speed_10m?: number; wind_direction_10m?: number } }> =
    Array.isArray(raw) ? raw : [raw];

  const u: number[] = [];
  const v: number[] = [];
  const speedKmh: number[] = [];
  let maxSpeedKmh = 0;

  for (let i = 0; i < rows * cols; i++) {
    const item = list[i]?.current;
    const spd =
      typeof item?.wind_speed_10m === "number" && Number.isFinite(item.wind_speed_10m)
        ? Number(item.wind_speed_10m.toFixed(1))
        : 0;
    const dirDeg =
      typeof item?.wind_direction_10m === "number" &&
      Number.isFinite(item.wind_direction_10m)
        ? item.wind_direction_10m
        : 0;
    const rad = (dirDeg * Math.PI) / 180;
    u.push(Number((-spd * Math.sin(rad)).toFixed(2)));
    v.push(Number((-spd * Math.cos(rad)).toFixed(2)));
    speedKmh.push(spd);
    if (spd > maxSpeedKmh) maxSpeedKmh = spd;
  }

  const savedMs = Date.now();
  const fetchedIso = new Date(savedMs).toISOString();

  const grid: WindGridBundle = {
    rows,
    cols,
    south,
    west,
    north,
    east,
    u,
    v,
    speedKmh,
    maxSpeedKmh,
    fetchedAt: fetchedIso,
    freshness: buildFreshnessMeta(fetchedIso, savedMs, {
      status: "live",
      sourceTier: "live",
      cachedAtMs: savedMs
    })
  };

  windGridCache.set(cacheKey, {
    value: grid,
    expiresAt: savedMs + WIND_GRID_TTL_MS,
    staleUntil: savedMs + WIND_GRID_STALE_MS,
    cachedAtMs: savedMs,
    provinceCode: "GLOBAL"
  });
  stageWindGridCloudWrite(cacheKey, grid, savedMs);
  return cloneIsolatedValue(grid);
}
