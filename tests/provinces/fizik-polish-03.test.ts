import { describe, expect, it } from "vitest";
import {
  buildCressmanMetarTimeline,
  CANONICAL_BURSA_CENTER_MAX_ELEV_DIFF_M,
  DEFAULT_KALMAN_MAX_ELEV_DIFF_M,
  type KalmanMetarNetworkStation,
  type ProvinceScopedLedgerStationPoint,
  trainKalmanMos
} from "../../lib/kalman-mos";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import {
  applyDirectionalBarrierRules,
  computeProvinceMicroclimateOffsetC,
  normalizeCoastalConvergenceBoost,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  type ProvinceEngineSpec,
  type ProvinceLiveStationObs
} from "../../lib/provinces/engine/province-vertical-profile";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  PINNED_TARGET_MAX_ELEV_DIFF_M,
  resolvePinnedTargetStation,
  selectCanonical11Plus1Stations,
  type VerifiedMgmProvinceCenter
} from "../../lib/provinces/mgm-national-live";
import { reconcileMinutely15AndHourlyMass } from "../../lib/provinces/minutely15-mass-conservation";
import { runProvinceCustomColumnPhysicsHook } from "../../lib/provinces/national-synoptic-bridge";
import { loadProvinceSpec } from "../../lib/provinces/registry";
import type { ProvinceCustomColumnPhysicsContext, TrProvinceCode } from "../../lib/provinces/types";
import {
  appendHybridExtraUpperVars,
  buildElevationAwareSounding11p,
  HYBRID_EXTRA_UPPER_VARS
} from "../../lib/provinces/upper-air-sounding-11p";
import {
  evaluateHourLightningPhysics,
  simulateCoupledSnowTimeline,
  solveBourgouinSnowLine
} from "../../lib/snow-and-lightning-engine";
import type { HourlyPoint, Minutely15Point } from "../../lib/weather-types";

function buildCoastalBarrierSpec(
  rawBoost: number,
  crestPressureHpa: 850 | 750 | 700 = 850
): ProvinceEngineSpec {
  const clim = TR81_CLIMATOLOGY_1991_2020["TR-53"];
  const hyp = TR81_HYPSOMETRIC_PROFILES["TR-53"];
  return {
    provinceCode: "TR-53",
    plateCode: 53,
    slug: "rize",
    nameTr: "Rize",
    region: "BLACK_SEA_EAST",
    climateRegion: "KARADENIZ",
    calibrationTier: "TIER_A_WMO",
    donorCluster: "EAST_BLACK_SEA_STEEP_OROG",
    icaoWhitelist: ["LTFO"],
    domainBounds: { minLat: 40.5, maxLat: 41.35, minLon: 40.15, maxLon: 41.45 },
    primaryCenter: {
      mgmMerkezId: 95301,
      mgmIstNo: 17040,
      mgmSaatlikIstNo: 17040,
      mgmGunlukIstNo: 95301,
      wmoId: "17040",
      lat: 41.0255,
      lon: 40.5177,
      demVerifiedElevationM: 8,
      subBasinId: "RIZE_COAST",
      urbanFraction: 0.56,
      monthlyTmaxNormalsC: clim.tmaxC,
      monthlyTminNormalsC: clim.tminC
    },
    curatedSubLocations: [],
    subBasins: [
      {
        id: "RIZE_COAST",
        labelTr: "Rize Kıyı Kuşağı",
        polygonOrBbox: { minLat: 40.95, maxLat: 41.3, minLon: 40.3, maxLon: 41.3 },
        elevationRangeM: [0, 450],
        defaultZone: "coastal_marine",
        defaultUrbanFraction: 0.52
      }
    ],
    barrierCouplingMatrix: { RIZE_COAST: { RIZE_COAST: 1.0 } },
    stationOverrides: {},
    verticalProfileSpec: {
      piecewiseKnotsM: [0, 320, 1350, 3200],
      maxPhysicalPeakM: hyp.maxPhysicalPeakM,
      snowElevationBands: hyp.bands
    },
    waterBodies: [],
    directionalBarriers: [
      {
        id: "KACKAR_COASTAL_WALL",
        labelTr: "Kaçkar Kıyı Duvarı",
        applicableSubBasins: ["RIZE_COAST"],
        effectiveBarrierHeightM: 2800,
        crestPressureHpa,
        foehnSpec: {
          enabled: true,
          windFromSectorDeg: { fromDeg: 155, toDeg: 225 },
          minCrossCrestSpeedMs: 7.0,
          minFroudeNumber: 0.35,
          sourcePlateauElevationM: 1850,
          maxTargetElevationM: 600,
          maxWarmingCapC: 8.5,
          subCloudVirgaFactor: 0.85,
          wetCutoffMmHr: 0.4
        },
        upslopeSpec: {
          enabled: true,
          windFromSectorDeg: { fromDeg: 300, toDeg: 25 },
          minOnshoreOrUpslopeSpeedMs: 4.0,
          maxPrecipMultiplierCap: 2.35,
          coastalFrictionalConvergenceBoost: rawBoost
        }
      }
    ],
    venturiCorridors: [],
    inversionAndWedgeSpec: {
      basinFloorElevationM: 5,
      coldPoolMaxDepthM: 180,
      topographicEnclosureIndex: 0.12,
      deltaPressureTopHpa: 22,
      snowAlbedoFeedback: { snowDepthTriggerCm: 5, maxExtraRadiativeCoolingC: 1.2 },
      persistentStratusLock: { enabled: false, daytimeSolarDampingFactor: 0.85 },
      shallowColdWedgeRule: {
        surfaceColdSectorDeg: { fromDeg: 290, toDeg: 350 },
        minWindShearVs850Deg: 85
      }
    },
    aridAndSevereDrivers: {
      dustTransportSusceptibility: 0.2,
      invertedVDryMicroburstSusceptibility: 0.15,
      coastalWaterspoutSusceptibility: 0.9
    },
    stencil9Points: [],
    qcAndMosBounds: {
      minPlausibleTempC: -12,
      maxPlausibleTempC: 42,
      minPlausibleMslpHpa: 980,
      maxPlausibleMslpHpa: 1048,
      kalmanTempBiasCapC: 4.5
    }
  };
}

function buildHighPlateauSpec(provinceCode: "TR-25" | "TR-65"): ProvinceEngineSpec {
  const isVan = provinceCode === "TR-65";
  const clim = TR81_CLIMATOLOGY_1991_2020[provinceCode];
  const hyp = TR81_HYPSOMETRIC_PROFILES[provinceCode];
  const elevM = isVan ? 1675 : 1860;
  const floorM = isVan ? 1648 : 1758;
  const subBasinId = isVan ? "VAN_BASIN" : "ERZURUM_BASIN";

  return {
    provinceCode,
    plateCode: isVan ? 65 : 25,
    slug: isVan ? "van" : "erzurum",
    nameTr: isVan ? "Van" : "Erzurum",
    region: "EASTERN_ANATOLIA",
    climateRegion: "DOGU_ANADOLU",
    calibrationTier: "TIER_A_WMO",
    donorCluster: "HIGH_EAST_SNOW_BASIN",
    icaoWhitelist: [isVan ? "LTCI" : "LTCE"],
    domainBounds: isVan
      ? { minLat: 37.7, maxLat: 39.4, minLon: 42.5, maxLon: 44.5 }
      : { minLat: 39.1, maxLat: 40.9, minLon: 40.2, maxLon: 42.6 },
    primaryCenter: {
      mgmMerkezId: isVan ? 96501 : 92501,
      mgmIstNo: isVan ? 17172 : 17095,
      mgmSaatlikIstNo: isVan ? 17170 : 17095,
      mgmGunlukIstNo: isVan ? 96501 : 92501,
      wmoId: isVan ? "17172" : "17096",
      lat: isVan ? 38.5012 : 39.9055,
      lon: isVan ? 43.373 : 41.2658,
      demVerifiedElevationM: elevM,
      subBasinId,
      urbanFraction: 0.62,
      monthlyTmaxNormalsC: clim.tmaxC,
      monthlyTminNormalsC: clim.tminC
    },
    curatedSubLocations: [],
    subBasins: [
      {
        id: subBasinId,
        labelTr: isVan ? "Van Havzası" : "Erzurum Karasu Ovası",
        polygonOrBbox: isVan
          ? { minLat: 38.2, maxLat: 38.9, minLon: 43.0, maxLon: 43.8 }
          : { minLat: 39.8, maxLat: 40.15, minLon: 40.95, maxLon: 41.45 },
        elevationRangeM: [floorM, floorM + 400],
        defaultZone: "high_plateau",
        defaultUrbanFraction: 0.5
      }
    ],
    barrierCouplingMatrix: { [subBasinId]: { [subBasinId]: 1.0 } },
    stationOverrides: {},
    verticalProfileSpec: {
      piecewiseKnotsM: [floorM, floorM + 380, floorM + 800, hyp.maxPhysicalPeakM],
      maxPhysicalPeakM: hyp.maxPhysicalPeakM,
      snowElevationBands: hyp.bands
    },
    waterBodies: isVan
      ? [
          {
            id: "LAKE_VAN",
            labelTr: "Van Gölü",
            kind: "alkaline_lake",
            sampleCoord: { lat: 38.56, lon: 43.22 },
            surfaceElevationM: 1648,
            freezingPointC: -1.2,
            monthlyWaterTempNormalsC: [
              3.8, 3.4, 4.6, 7.8, 12.6, 17.5, 21.4, 22.3, 19.2, 14.8, 9.9, 5.8
            ],
            mgmMarineStationIds: [17482],
            useOpenMeteoMarineApi: false,
            onshoreWindSectorDeg: { fromDeg: 230, toDeg: 315 },
            effectiveFetchKm: 108,
            convectiveInstabilityUpperHpa: 700,
            dekWatchDeltaTC: 10.5,
            dekHeavyDeltaTC: 15.0,
            subBasinInfluenceWeights: { [subBasinId]: 0.95 },
            seaBreezeSpec: {
              activeMonths: [5, 9],
              sectorDeg: { fromDeg: 240, toDeg: 310 },
              maxInlandPenetrationKm: 28,
              maxCoolingAmplitudeC: 2.4
            }
          }
        ]
      : [],
    directionalBarriers: [
      {
        id: isVan ? "ARTOS_BARRIER" : "PALANDOKEN_BARRIER",
        labelTr: isVan ? "Artos Sırtı" : "Palandöken Duvarı",
        applicableSubBasins: [subBasinId],
        effectiveBarrierHeightM: 1200,
        crestPressureHpa: 700,
        foehnSpec: {
          enabled: true,
          windFromSectorDeg: { fromDeg: 170, toDeg: 230 },
          minCrossCrestSpeedMs: 6.5,
          minFroudeNumber: 0.35,
          sourcePlateauElevationM: 2200,
          maxTargetElevationM: 2050,
          maxWarmingCapC: 5.5,
          subCloudVirgaFactor: 0.75,
          wetCutoffMmHr: 0.4
        },
        upslopeSpec: {
          enabled: true,
          windFromSectorDeg: { fromDeg: 330, toDeg: 50 },
          minOnshoreOrUpslopeSpeedMs: 4.5,
          maxPrecipMultiplierCap: 1.75,
          coastalFrictionalConvergenceBoost: 1.12
        }
      }
    ],
    venturiCorridors: [],
    inversionAndWedgeSpec: {
      basinFloorElevationM: floorM,
      coldPoolMaxDepthM: 380,
      topographicEnclosureIndex: 0.88,
      deltaPressureTopHpa: 50,
      snowAlbedoFeedback: { snowDepthTriggerCm: 3, maxExtraRadiativeCoolingC: 5.5 },
      persistentStratusLock: { enabled: false, daytimeSolarDampingFactor: 0.85 },
      shallowColdWedgeRule: {
        surfaceColdSectorDeg: { fromDeg: 40, toDeg: 110 },
        minWindShearVs850Deg: 85
      }
    },
    urbanHeatIsland: {
      maxNocturnalUhiC: 3.4,
      referenceUrbanFraction: 0.08,
      coldBasinAirportIcaos: [isVan ? "LTCI" : "LTCE"]
    },
    aridAndSevereDrivers: {
      dustTransportSusceptibility: 0.45,
      invertedVDryMicroburstSusceptibility: 0.55,
      coastalWaterspoutSusceptibility: 0
    },
    stencil9Points: [],
    qcAndMosBounds: {
      minPlausibleTempC: -46,
      maxPlausibleTempC: 40,
      minPlausibleMslpHpa: 965,
      maxPlausibleMslpHpa: 1068,
      kalmanTempBiasCapC: 7.0
    }
  };
}

function makeHourlySnowPoint(overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  return {
    time: "2026-11-28T14:00",
    hourLabel: "14:00",
    dayLabel: "Cmt",
    temperature: -1.2,
    apparentTemperature: -4.5,
    wetBulbC: -2.4,
    humidity: 42,
    dewPoint: -11.8,
    pressure: 1018,
    windSpeed: 14,
    windGusts: 24,
    windDirection: 35,
    cloudCover: 88,
    visibilityKm: 12,
    uvIndex: 1,
    precipitation: 0.9,
    precipProbability: 78,
    precipConsensus: {
      agreeingModels: 6,
      totalModels: 8,
      minMm: 0.3,
      medianMm: 0.9,
      maxMm: 1.4
    },
    precipType: "snow",
    precipPhase: "snow",
    rainAccum: 0,
    snowAccum: 1.1,
    airSnowCm: 1.1,
    airSnowProbPct: 75,
    groundSnowCm: 0.9,
    roadSnowCm: 0.6,
    elevationSnowBands: [
      {
        id: "center",
        labelTr: "Şehir Merkezi",
        elevationM: 1050,
        tempMeanC: -1.2,
        wetBulbMeanC: -2.4,
        precipPhase: "snow",
        snowProbPct: 75,
        airSnowCm: 1.1,
        groundSnowCm: 0.9,
        roadSnowCm: 0.6,
        maxSnowpackCm: 0.9,
        slr: 12.2,
        snowQualityTr: "Kuru Kar",
        isReferenceBand: true
      }
    ],
    weatherCode: 73,
    condition: "Kar Yağışlı",
    isStorm: false,
    solarElevationDeg: 18,
    daylight: 1,
    cape: 15,
    cin: 0,
    liftedIndex: 4,
    freezingLevelM: 900,
    temp850hPa: -6.5,
    ...overrides
  };
}

function makeMgmCenter(overrides: Partial<VerifiedMgmProvinceCenter>): VerifiedMgmProvinceCenter {
  return {
    provinceCode: "TR-53",
    plateNumber: 53,
    merkezId: 95301,
    sondurumIstNo: 17040,
    gunlukTahminIstNo: 95301,
    saatlikTahminIstNo: 17040,
    il: "Rize",
    ilce: "Merkez",
    lat: 41.0255,
    lon: 40.5177,
    elevationM: 8,
    rawElevationM: 8,
    priority: 1,
    isPrimaryCenter: true,
    isIntraProvinceBorrowed: false,
    stratumRole: "coastal_or_gap",
    zone: "coastal_marine",
    subBasinId: "TR-53_COAST",
    urbanFraction: 0.65,
    coldPoolSusceptibility: 0.1,
    sourceKind: "MGM_ILILCESI",
    preReportedSnowDepthCm: null,
    ...overrides
  };
}

describe("FİZİK-POLISH-03 — QA-SKEPTIC-03 5 Çekirdek Atmosfer Fiziği Düzeltmesi", () => {
  it("0) 11 donmuş Bursa dosyasının kriptografik SHA-256 bütünlüğü %100 korunur", () => {
    const check = verifyBursaImmutabilityManifest();
    expect(check.ok).toBe(true);
    expect(check.checkedCount).toBe(11);
    expect(check.violations).toEqual([]);
  });

  it("1) coastalFrictionalConvergenceBoost çift-ölçek normalizasyonu: 0.22 ile 1.22 ve 0.15 ile 1.15 birebir aynı güçlendirmeyi üretir (0.869x sönümleme kalkar)", () => {
    expect(normalizeCoastalConvergenceBoost(0.15)).toBeCloseTo(1.15, 6);
    expect(normalizeCoastalConvergenceBoost(1.15)).toBeCloseTo(1.15, 6);
    expect(normalizeCoastalConvergenceBoost(0.22)).toBeCloseTo(1.22, 6);
    expect(normalizeCoastalConvergenceBoost(1.22)).toBeCloseTo(1.22, 6);
    expect(normalizeCoastalConvergenceBoost(0)).toBe(1.0);

    const target = {
      lat: 41.0255,
      lon: 40.5177,
      elevationM: 12,
      subBasinId: "RIZE_COAST",
      zone: "coastal_marine" as const,
      urbanFraction: 0.56,
      isCoastal: true,
      coastalDistanceKm: 0.6
    };
    const drivers = {
      localHour: 14,
      month: 11,
      isNight: false,
      cloudCoverPct: 95,
      wind850DirDeg: 345,
      wind850SpeedKmh: 36 // orta hız: tavan (2.35) doygunluğuna ulaşmadan doğrusal bölgede test et
    };

    const effZero = applyDirectionalBarrierRules({
      spec: buildCoastalBarrierSpec(0.0),
      target,
      drivers
    });
    const effAdd15 = applyDirectionalBarrierRules({
      spec: buildCoastalBarrierSpec(0.15),
      target,
      drivers
    });
    const effMult115 = applyDirectionalBarrierRules({
      spec: buildCoastalBarrierSpec(1.15),
      target,
      drivers
    });
    const effAdd22 = applyDirectionalBarrierRules({
      spec: buildCoastalBarrierSpec(0.22),
      target,
      drivers
    });
    const effMult122 = applyDirectionalBarrierRules({
      spec: buildCoastalBarrierSpec(1.22),
      target,
      drivers
    });

    expect(effAdd15.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(effAdd15.precipMultiplier).toBe(effMult115.precipMultiplier);
    expect(effAdd22.precipMultiplier).toBe(effMult122.precipMultiplier);

    // 0.15 ve 0.22 değerleri yağışı sönümlemek yerine 0.0 tabanına kıyasla kesin olarak güçlendirir
    expect(effAdd15.precipMultiplier).toBeGreaterThan(effZero.precipMultiplier);
    expect(effAdd22.precipMultiplier).toBeGreaterThan(effAdd15.precipMultiplier);
    const enhancementRatio15 =
      (effAdd15.precipMultiplier - 1) / (effZero.precipMultiplier - 1);
    expect(enhancementRatio15).toBeCloseTo(1.15, 2);
  });

  it("2a) Yüksek rakım (>= 1450 m / crestPressureHpa <= 750) Erzurum & Van: Sondaj 700 hPa rüzgâr/sıcaklık bağlaması, soğuk kama, mikroiklim ve gece soğuk havza kalkanı", () => {
    expect(HYBRID_EXTRA_UPPER_VARS).toContain("temperature_700hPa");
    expect(HYBRID_EXTRA_UPPER_VARS).toContain("wind_speed_700hPa");
    expect(HYBRID_EXTRA_UPPER_VARS).toContain("wind_direction_700hPa");

    const csv = appendHybridExtraUpperVars("temperature_2m,temperature_700hPa");
    expect(csv.split(",")).toEqual([
      "temperature_2m",
      "temperature_700hPa",
      "wind_speed_700hPa",
      "wind_direction_700hPa"
    ]);

    // Erzurum (1860 m) sondajı: yeraltı 850 hPa elenir, beslenen wind700SpeedKmh/wind700DirDeg 700 hPa düğümüne bağlanır
    const erzurumSounding = buildElevationAwareSounding11p({
      cityElevationM: 1860,
      surfaceTempC: -6.0,
      surfaceHumidityPct: 82,
      mslPressureHpa: 1024,
      wind700SpeedKmh: 54,
      wind700DirDeg: 195,
      temp700C: -9.4,
      hourlyRaw: {
        temperature_850hPa: [4.5], // sahte Shuell yeraltı değeri
        wind_speed_850hPa: [90],
        wind_direction_850hPa: [10],
        geopotential_height_850hPa: [1480],
        relative_humidity_700hPa: [78],
        geopotential_height_700hPa: [3020]
      },
      hourIndex: 0
    });
    expect(erzurumSounding.some((lv) => lv.pressure === 850)).toBe(false);
    const lv700 = erzurumSounding.find((lv) => lv.pressure === 700);
    expect(lv700).toBeDefined();
    expect(lv700!.temperature).toBeCloseTo(-9.4, 1);
    expect(lv700!.windDirection).toBe(195);
    expect(lv700!.windSpeedKt).toBe(Math.round(54 * 0.539957));

    // Alçak rakımda bile crestPressureHpa <= 750 olan yüksek sırt engelinde (750 hPa) 700 hPa rüzgârı soğuk kamayı tetikler
    const highCrestCoastalSpec = buildCoastalBarrierSpec(0.22, 750);
    const highCrestWedge = applyDirectionalBarrierRules({
      spec: highCrestCoastalSpec,
      target: {
        lat: 41.0255,
        lon: 40.5177,
        elevationM: 25,
        subBasinId: "RIZE_COAST",
        zone: "coastal_marine",
        urbanFraction: 0.56,
        isCoastal: true,
        coastalDistanceKm: 0.8
      },
      drivers: {
        localHour: 9,
        isNight: false,
        cloudCoverPct: 85,
        wind10mDirDeg: 320,
        wind10mSpeedKmh: 20,
        wind850DirDeg: 330, // 850 hPa makaslama sadece 10°
        wind850SpeedKmh: 25,
        wind700DirDeg: 190, // 700 hPa makaslama 130° >= 85° -> soğuk kama fönü kilitler!
        wind700SpeedKmh: 68
      }
    });
    expect(highCrestWedge.foehnBlockedByColdWedge).toBe(true);
    expect(highCrestWedge.foehnTempDeltaC).toBe(0);

    // Erzurum (1860 m) shallowColdWedgeRule & yönlü bariyer:
    const erzSpec = buildHighPlateauSpec("TR-25");
    const erzTarget = {
      lat: 39.9055,
      lon: 41.2658,
      elevationM: 1860,
      subBasinId: "ERZURUM_BASIN",
      zone: "high_plateau" as const,
      urbanFraction: 0.62,
      isCoastal: false,
      coastalDistanceKm: 999
    };
    const wedgeEffect = applyDirectionalBarrierRules({
      spec: erzSpec,
      target: erzTarget,
      drivers: {
        localHour: 8,
        month: 12,
        isNight: false,
        cloudCoverPct: 80,
        wind10mDirDeg: 75,
        wind10mSpeedKmh: 16,
        wind850DirDeg: 80,
        wind850SpeedKmh: 12,
        wind700DirDeg: 195,
        wind700SpeedKmh: 58
      }
    });
    expect(wedgeEffect.foehnBlockedByColdWedge).toBe(true);
    expect(wedgeEffect.foehnTempDeltaC).toBe(0);

    // Gece soğuk havza & yüzey çözücü kalkanı (Erzurum 1860 m):
    const erzStation: ProvinceLiveStationObs = {
      stationId: "LTCE",
      provinceCode: "TR-25",
      icaoId: "LTCE",
      lat: 39.95,
      lon: 41.11,
      elevationM: 1758,
      tempC: -22.0,
      relHumidityPct: 84,
      snowDepthCm: 28,
      qcWeight: 1.0,
      subBasinId: "ERZURUM_BASIN"
    };
    const profCalm700 = computeProvinceLiveVerticalProfile({
      spec: erzSpec,
      stations: [erzStation],
      targetElevationM: 1860,
      isNight: true,
      cloudCoverPct: 5,
      hasSnowpack: true,
      wind850SpeedKmh: 85, // yeraltı sahte gürültü
      wind700SpeedKmh: 6 // gerçek 700 hPa sakin
    });
    const profWindy700 = computeProvinceLiveVerticalProfile({
      spec: erzSpec,
      stations: [erzStation],
      targetElevationM: 1860,
      isNight: true,
      cloudCoverPct: 5,
      hasSnowpack: true,
      wind850SpeedKmh: 6,
      wind700SpeedKmh: 85 // gerçek 700 hPa kuvvetli rüzgâr
    });
    expect(profCalm700.boundaryLayerState).toBe("STRONG_INVERSION");
    expect(profCalm700.lowerPoolLapseCPerKm).toBeGreaterThan(
      profWindy700.lowerPoolLapseCPerKm + 3.0
    );

    const solvedSurface = solveProvinceTopographicSurface({
      spec: erzSpec,
      target: erzTarget,
      stations: [erzStation],
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        hasSnowpack: true,
        wind850SpeedKmh: 90,
        wind700SpeedKmh: 6,
        wind700DirDeg: 180,
        temp700C: -16.0
      }
    });
    expect(solvedSurface).not.toBeNull();
    expect(solvedSurface!.verticalState).toBe("STRONG_INVERSION");

    // Van (1675 m) mikroiklim / göl meltemi: wind10m yokken yeraltı 850 hPa yerine wind700DirDeg & wind700Ms tercih edilir
    const vanSpec = buildHighPlateauSpec("TR-65");
    const vanCoastTarget = {
      lat: 38.5012,
      lon: 43.34,
      elevationM: 1655,
      subBasinId: "VAN_BASIN",
      zone: "coastal_marine" as const,
      urbanFraction: 0.55,
      isCoastal: true,
      coastalDistanceKm: 2.0
    };
    const vanMicro700 = computeProvinceMicroclimateOffsetC({
      spec: vanSpec,
      target: vanCoastTarget,
      drivers: {
        localHour: 15,
        month: 7,
        isNight: false,
        cloudCoverPct: 10,
        wind850DirDeg: 90,
        wind850SpeedKmh: 2,
        wind700DirDeg: 270,
        wind700Ms: 6.0
      },
      ambientTempC: 29.0
    });
    expect(vanMicro700.seaBreezeOffsetC).toBeLessThan(-0.4);

    // 700 hPa verisi hiç yoksa 850 hPa güvenli yedek olarak çalışmaya devam eder
    const fallback850 = applyDirectionalBarrierRules({
      spec: erzSpec,
      target: erzTarget,
      drivers: {
        localHour: 14,
        month: 11,
        isNight: false,
        cloudCoverPct: 90,
        wind850DirDeg: 10,
        wind850SpeedKmh: 50
      }
    });
    expect(fallback850.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(fallback850.precipMultiplier).toBeGreaterThan(1.1);
  });

  it("2b) snow-and-lightning-engine: >= 1450 m temp700hPa aktarımı, 3029 yıldırım buzlanma kalkanı ve <= 1.5 / -2.0 enversiyon NaN güvenliği", () => {
    const shallowWarm700 = evaluateHourLightningPhysics({
      elevationM: 1860,
      temp2mC: 5.0,
      wetBulbC: 3.2,
      precipMmHr: 0.4,
      precipProbPct: 45,
      precipPhase: "rain",
      capeJkg: 20,
      liftedIndex: 3,
      lpiJkg: 0,
      stormLightningProbPct: 35,
      wmoCode: 61,
      temp850hPa: -22.0,
      temp700hPa: 3.0,
      dekStatus: "none",
      dekDeltaTC: null,
      windGustsKmh: 22
    });
    expect(shallowWarm700.lightningProbPct).toBeLessThanOrEqual(6);

    const convectiveCold700 = evaluateHourLightningPhysics({
      elevationM: 1860,
      temp2mC: 11.0,
      wetBulbC: 7.5,
      precipMmHr: 3.2,
      precipProbPct: 85,
      precipPhase: "rain",
      capeJkg: 420,
      liftedIndex: -2.5,
      lpiJkg: 0,
      stormLightningProbPct: 55,
      wmoCode: 80,
      temp850hPa: 26.0,
      temp700hPa: -2.0,
      dekStatus: "none",
      dekDeltaTC: null,
      windGustsKmh: 44
    });
    expect(convectiveCold700.lightningProbPct).toBeGreaterThanOrEqual(40);

    for (const invLapse of [1.5, 0.0, -2.0, -4.2]) {
      const bRes = solveBourgouinSnowLine({
        elevationM: 1860,
        surfaceTempC: -3.5,
        surfaceRhPct: 86,
        precipMmHr: 1.4,
        freezingLevelM: null,
        temp850hPa: 8.0,
        temp700hPa: -9.5,
        lapseRateCPerKm: invLapse
      });
      expect(Number.isFinite(bRes.snowLineElevationM)).toBe(true);
      expect(Number.isFinite(bRes.wetBulbZeroM)).toBe(true);
      expect(Number.isFinite(bRes.freezingLevelM ?? NaN)).toBe(true);
      expect(Number.isFinite(bRes.meltingEnergyJkg)).toBe(true);
      expect(bRes.snowLineElevationM).toBeLessThanOrEqual(bRes.wetBulbZeroM);
      expect(bRes.wetBulbZeroM).toBeLessThanOrEqual(bRes.freezingLevelM!);
    }

    const simOut = simulateCoupledSnowTimeline({
      provinceCode: "TR-25",
      locationName: "Erzurum",
      customBands: [
        { id: "floor", labelTr: "Karasu Ovası", elevationM: 1760, orographicBoost: 0.95, isReferenceBand: false },
        { id: "center", labelTr: "Erzurum Merkez", elevationM: 1860, orographicBoost: 1.0, isReferenceBand: true },
        { id: "slope", labelTr: "Yamaç Kuşağı", elevationM: 2100, orographicBoost: 1.12, isReferenceBand: false },
        { id: "summit", labelTr: "Palandöken Zirve", elevationM: 2950, orographicBoost: 1.35, isReferenceBand: false }
      ],
      hours: [
        {
          leadHour: 0,
          dateYmd: "2026-11-28",
          timeIso: "2026-11-28T03:00",
          lat: 39.9055,
          lon: 41.2658,
          elevationM: 1860,
          temp2mC: -8.0,
          rh2mPct: 85,
          wetBulbC: -8.6,
          windSpeedKmh: 8,
          windGustsKmh: 14,
          windDirDeg: 60,
          cloudCoverPct: 92,
          solarElevationDeg: -25,
          shortwaveWm2: 0,
          precipMmHr: 1.6,
          precipP90MmHr: 2.4,
          precipProbPct: 88,
          rawModelSnowfallCm: 2.0,
          precipPhase: "snow",
          freezingLevelM: null,
          temp850hPa: 6.0,
          temp700hPa: -14.5,
          lapseRateCPerKm: -2.0,
          capeJkg: 10,
          seaSurfaceTempC: null
        }
      ]
    });

    expect(simOut).toHaveLength(1);
    const h0 = simOut[0];
    expect(Number.isFinite(h0.airSnowCm)).toBe(true);
    expect(h0.slr).toBeGreaterThan(13.0);

    const centerBand = h0.elevationBands.find((b) => b.id === "center")!;
    const slopeBand = h0.elevationBands.find((b) => b.id === "slope")!;
    const summitBand = h0.elevationBands.find((b) => b.id === "summit")!;
    expect(Number.isFinite(slopeBand.tempMeanC)).toBe(true);
    expect(Number.isFinite(summitBand.tempMeanC)).toBe(true);
    expect(slopeBand.tempMeanC).toBeGreaterThan(centerBand.tempMeanC);
    expect(summitBand.tempMeanC).toBeLessThan(centerBand.tempMeanC);
    expect(slopeBand.slr).toBeGreaterThan(13.0);
  });

  it("3) minutely15-mass-conservation: virgaVetoed durumunda precipitation=0 ile birlikte airSnowProbPct=0 sıfırlanır (%75 rozet kalmaz)", () => {
    const slots: Minutely15Point[] = [0, 15, 30, 45].map((min) => ({
      time: `2026-11-28T14:${String(min).padStart(2, "0")}`,
      label: `14:${String(min).padStart(2, "0")}`,
      temperature: -1.2,
      precipitation: 0.25,
      rain: 0,
      snowfall: 0.3,
      windGusts: 22,
      cape: 10,
      lightningPotential: 0,
      weatherCode: 73,
      precipPhase: "snow"
    }));

    const hour0 = makeHourlySnowPoint({
      time: "2026-11-28T14:00",
      precipitation: 0.9,
      precipProbability: 78,
      airSnowProbPct: 75,
      airSnowCm: 1.1
    });
    const hour1 = makeHourlySnowPoint({
      time: "2026-11-28T15:00",
      hourLabel: "15:00",
      precipitation: 1.2,
      precipProbability: 0,
      airSnowProbPct: 75,
      airSnowCm: 1.5
    });

    const res = reconcileMinutely15AndHourlyMass({
      minutely15: slots,
      hourly: [hour0, hour1],
      subHourOffsetFrac: 0,
      virgaVetoed: new Set([0, 1])
    });

    expect(res.hourly[0].precipitation).toBe(0);
    expect(res.hourly[0].airSnowCm).toBe(0);
    expect(res.hourly[0].airSnowProbPct).toBe(0);
    expect(res.hourly[0].elevationSnowBands?.[0].snowProbPct).toBe(0);
    expect(res.hourly[1].precipitation).toBe(0);
    expect(res.hourly[1].airSnowProbPct).toBe(0);
    expect(res.nominalHour0?.airSnowProbPct).toBe(0);
  });

  it("4) mgm-national-live resolvePinnedTargetStation: |Δz| > 450 m olduğunda vadi istasyonunu dağ/yayla noktasına pinlemez; |Δz| <= 450 m ise pinler", () => {
    expect(PINNED_TARGET_MAX_ELEV_DIFF_M).toBe(450);

    const camlihemsinValley = makeMgmCenter({
      merkezId: 95303,
      sondurumIstNo: 18541,
      ilce: "Çamlıhemşin",
      lat: 41.045,
      lon: 41.005,
      elevationM: 320,
      rawElevationM: 320,
      priority: 0,
      isPrimaryCenter: false,
      stratumRole: "basin_floor",
      associatedDistricts: ["Çamlıhemşin"]
    });

    const palovitMidSlope = makeMgmCenter({
      merkezId: 95399,
      sondurumIstNo: 18999,
      ilce: "Ayder Yaylası",
      lat: 40.953,
      lon: 41.101,
      elevationM: 1320,
      rawElevationM: 1320,
      priority: 0,
      isPrimaryCenter: false,
      stratumRole: "alpine_snow"
    });

    expect(
      resolvePinnedTargetStation({
        candidates: [camlihemsinValley],
        targetLat: 40.96,
        targetLon: 41.09,
        targetElevationM: 1750,
        targetDistrict: "Çamlıhemşin",
        targetSondurumIstNo: 18541
      })
    ).toBeNull();

    const pinnedCompatible = resolvePinnedTargetStation({
      candidates: [camlihemsinValley, palovitMidSlope],
      targetLat: 40.96,
      targetLon: 41.09,
      targetElevationM: 1750,
      targetDistrict: "Çamlıhemşin"
    });
    expect(pinnedCompatible?.sondurumIstNo).toBe(18999);

    expect(
      resolvePinnedTargetStation({
        candidates: [camlihemsinValley],
        targetLat: 41.045,
        targetLon: 41.005,
        targetElevationM: 320 + 451
      })
    ).toBeNull();
    expect(
      resolvePinnedTargetStation({
        candidates: [camlihemsinValley],
        targetLat: 41.045,
        targetLon: 41.005,
        targetElevationM: 320 + 450
      })?.sondurumIstNo
    ).toBe(18541);

    const selection = selectCanonical11Plus1Stations({
      candidates: [camlihemsinValley],
      targetLat: 41.04,
      targetLon: 41.01,
      targetElevationM: 1200,
      targetDistrict: "Çamlıhemşin"
    });
    expect(selection.pinnedStation).toBeNull();
  });

  it("5) kalman-mos: isCanonicalBursaCenter === true (bursa-tr / 17116) için 450 m penceresi korunurken Bursa ilçeleri ve 80 il için 350 m uygulanır", () => {
    expect(CANONICAL_BURSA_CENTER_MAX_ELEV_DIFF_M).toBe(450);
    expect(DEFAULT_KALMAN_MAX_ELEV_DIFF_M).toBe(350);

    const baseMs = Date.parse("2026-11-28T06:00:00Z");
    const utcKey = new Date(baseMs).toISOString().slice(0, 16);

    const makeStationAtElev = (
      icaoId: string,
      provinceCode: string,
      elevM: number
    ): KalmanMetarNetworkStation => ({
      stationProvinceCode: provinceCode,
      station: {
        icaoId,
        stationName: icaoId,
        elevationM: elevM,
        distanceKm: 5,
        ageMinutes: 10,
        obsTimeIso: "2026-11-28T06:00:00Z",
        tempC: 8.0,
        dewPointC: 4.0,
        windDirectionDeg: 40,
        windSpeedKmh: 12,
        windGustKmh: null,
        visibilityKm: 10,
        qnhHpa: 1018,
        wxString: null,
        rawOb: "",
        stationProvinceCode: provinceCode
      },
      history: [
        {
          icaoId,
          lat: 40.23,
          lon: 29.01,
          obsTime: Math.floor(baseMs / 1000),
          temp: 8.0,
          dewp: 4.0,
          wdir: 40,
          wspd: 6,
          wgst: null,
          visib: 6,
          altim: 1018,
          wxString: "",
          rawOb: ""
        }
      ]
    });

    const bursaFoothill510m = makeStationAtElev("LTBR", "TR-16", 510); // |100 - 510| = 410 m
    const bursaMountain570m = makeStationAtElev("LTBR", "TR-16", 570); // |100 - 570| = 470 m

    const canonBursaTl = buildCressmanMetarTimeline(
      [bursaFoothill510m],
      100,
      -0.0065,
      40.2308,
      29.0133,
      undefined,
      "Europe/Istanbul",
      10800,
      { provinceCode: "TR-16", isCanonicalBursaCenter: true }
    );
    expect(canonBursaTl.has(utcKey)).toBe(true);

    const canonBursaOver450Tl = buildCressmanMetarTimeline(
      [bursaMountain570m],
      100,
      -0.0065,
      40.2308,
      29.0133,
      undefined,
      "Europe/Istanbul",
      10800,
      { provinceCode: "TR-16", isCanonicalBursaCenter: true }
    );
    expect(canonBursaOver450Tl.has(utcKey)).toBe(false);

    const bursaDistrictTl = buildCressmanMetarTimeline(
      [bursaFoothill510m],
      100,
      -0.0065,
      40.214,
      28.938,
      undefined,
      "Europe/Istanbul",
      10800,
      { provinceCode: "TR-16", isCanonicalBursaCenter: false }
    );
    expect(bursaDistrictTl.has(utcKey)).toBe(false);

    const erz410m = makeStationAtElev("LTCE", "TR-25", 2270);
    const erz320m = makeStationAtElev("LTCE", "TR-25", 2180);
    const erzRejectedTl = buildCressmanMetarTimeline(
      [erz410m],
      1860,
      -0.0065,
      39.9055,
      41.2658,
      undefined,
      "Europe/Istanbul",
      10800,
      { provinceCode: "TR-25" }
    );
    const erzAcceptedTl = buildCressmanMetarTimeline(
      [erz320m],
      1860,
      -0.0065,
      39.9055,
      41.2658,
      undefined,
      "Europe/Istanbul",
      10800,
      { provinceCode: "TR-25" }
    );
    expect(erzRejectedTl.has(utcKey)).toBe(false);
    expect(erzAcceptedTl.has(utcKey)).toBe(true);

    const ledger510m: ProvinceScopedLedgerStationPoint[] = Array.from({ length: 8 }, (_, h) => {
      const ms = baseMs + h * 3600_000;
      return {
        stationId: "FOOTHILL_510",
        stationProvinceCode: "TR-16",
        utcHourKey: new Date(ms).toISOString().slice(0, 16),
        observedAtMs: ms,
        lat: 40.21,
        lon: 29.02,
        elevationM: 510,
        tempC: 7.0,
        dewPointC: 3.0,
        pressureMslHpa: 1018,
        windSpeedKmh: 10,
        windDirDeg: 45,
        precipMmHr: 0,
        hasPrecip: false
      };
    });
    const utcTimeIndex = new Map<string, number>(
      ledger510m.map((p, idx) => [p.utcHourKey, idx])
    );
    const modelHourlyUtc: Record<string, Array<number | null>> = {
      temperature_2m_ecmwf_ifs: Array(8).fill(6.0),
      temperature_2m_ecmwf_aifs025_single: Array(8).fill(6.0),
      temperature_2m_icon_seamless: Array(8).fill(6.0),
      temperature_2m_ukmo_seamless: Array(8).fill(6.0),
      temperature_2m_meteofrance_seamless: Array(8).fill(6.0),
      temperature_2m_gfs_seamless: Array(8).fill(6.0),
      temperature_2m_gem_seamless: Array(8).fill(6.0),
      temperature_2m_jma_seamless: Array(8).fill(6.0)
    };

    const mosCanonBursa = trainKalmanMos({
      network: [],
      cityElevationM: 100,
      cityLat: 40.2308,
      cityLon: 29.0133,
      envLapseRateCPerM: -0.0065,
      modelHourlyUtc,
      utcTimeIndex,
      nowUtcMs: baseMs + 7 * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: ledger510m,
      provinceCode: "TR-16",
      isCanonicalBursaCenter: true
    });
    const mosBursaDistrict = trainKalmanMos({
      network: [],
      cityElevationM: 100,
      cityLat: 40.214,
      cityLon: 28.938,
      envLapseRateCPerM: -0.0065,
      modelHourlyUtc,
      utcTimeIndex,
      nowUtcMs: baseMs + 7 * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: ledger510m,
      provinceCode: "TR-16",
      isCanonicalBursaCenter: false
    });

    expect(mosCanonBursa.summary.stationCount).toBe(1);
    expect(mosCanonBursa.biases.ecmwfIfs.matchedHours).toBe(8);
    expect(mosBursaDistrict.summary.stationCount).toBe(0);
    expect(mosBursaDistrict.biases.ecmwfIfs.matchedHours).toBe(0);
  });

  it("6) runProvinceCustomColumnPhysicsHook ve 12 özel kanca: NaN/eksik temp2mC, cloudCoverPct, dewPoint2mC ve rüzgâr girdilerinde sahte don/soğuma veya NaN üretmez", async () => {
    const hookCodes: readonly TrProvinceCode[] = [
      "TR-07", "TR-08", "TR-09", "TR-20", "TR-26", "TR-29",
      "TR-33", "TR-48", "TR-53", "TR-61", "TR-64", "TR-70"
    ];

    for (const code of hookCodes) {
      const spec = (await loadProvinceSpec(code))!;
      expect(typeof spec.customColumnPhysicsHook).toBe("function");

      const baseCtx: ProvinceCustomColumnPhysicsContext = {
        targetLat: spec.primaryCenter.lat,
        targetLon: spec.primaryCenter.lon,
        targetElevationM: spec.primaryCenter.demVerifiedElevationM,
        subBasinId: spec.primaryCenter.subBasinId,
        isCoastal: spec.waterBodies.some((w) => w.kind === "open_sea"),
        localHour: 3,
        month: 1,
        isNight: true,
        temp2mC: Number.NaN,
        dewPoint2mC: Number.NaN,
        relHumidityPct: Number.NaN,
        wind10mSpeedKmh: Number.NaN,
        wind10mDirDeg: 210,
        wind850SpeedKmh: Number.NaN,
        wind850DirDeg: 210,
        temp850C: 1.0,
        cloudCoverPct: Number.NaN,
        precipMmHr: 0
      };

      // Missing/NaN temp2mC must return strict identity (never clamp to -60°C!)
      const nanTempRes = runProvinceCustomColumnPhysicsHook(spec, baseCtx);
      expect(nanTempRes.tempDeltaC).toBe(0);
      expect(nanTempRes.precipMultiplier).toBe(1.0);
      expect(nanTempRes.regimeTag).toBeNull();

      // Missing cloudCoverPct/dewPoint2mC/winds with valid temp2mC must stay finite and avoid false clear-sky frost
      const finiteRes = runProvinceCustomColumnPhysicsHook(spec, {
        ...baseCtx,
        temp2mC: 4.5,
        wind10mSpeedKmh: 24
      });
      expect(Number.isFinite(finiteRes.tempDeltaC)).toBe(true);
      expect(Number.isFinite(finiteRes.precipMultiplier)).toBe(true);
      expect(Number.isFinite(finiteRes.windSpeedMultiplier)).toBe(true);

      // Direct raw hook invocation with NaN wind850SpeedKmh must also never produce NaN scalars
      const directOut = spec.customColumnPhysicsHook!({
        ...baseCtx,
        temp2mC: 4.5,
        dewPoint2mC: 1.5,
        relHumidityPct: 80,
        cloudCoverPct: 85,
        precipMmHr: 0.8,
        wind10mSpeedKmh: 28,
        wind850SpeedKmh: Number.NaN
      });
      if (directOut) {
        if (directOut.tempDeltaC !== undefined) expect(Number.isFinite(directOut.tempDeltaC)).toBe(true);
        if (directOut.precipMultiplier !== undefined) expect(Number.isFinite(directOut.precipMultiplier)).toBe(true);
        if (directOut.windSpeedMultiplier !== undefined) expect(Number.isFinite(directOut.windSpeedMultiplier)).toBe(true);
      }
    }
  });
});
