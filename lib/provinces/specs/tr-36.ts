import { TR81_CLIMATOLOGY_1991_2020 } from "../climatology-1991-2020";
import { TR81_HYPSOMETRIC_PROFILES } from "../hypsometric-bands-tr81";
import type { ProvinceSpec } from "../types";

const CLIM_TR_36 = TR81_CLIMATOLOGY_1991_2020["TR-36"];
const HYPSO_TR_36 = TR81_HYPSOMETRIC_PROFILES["TR-36"];

export const TR_36_KARS_PLATEAU_META = Object.freeze({
  provinceCode: "TR-36" as const,
  wmoStationId: "17098",
  mgmPrimaryIstNo: 17097,
  allowedMetarIcaos: Object.freeze(["LTCF"] as const),
  basaltPlateauRangeM: Object.freeze([1768, 1795] as const),
  sarikamisPowderBeltRangeM: Object.freeze([2100, 2634] as const),
  kagizmanArasValleyM: 1349,
  annualPrecipPeakMonths: Object.freeze([5, 6] as const),
  minPlausibleTempC: -40
});

/**
 * ATMOS v5.0 — Wave 3D (REG-18) Bespoke Microclimate & Synoptic Spec: `TR-36` Kars
 *
 * Fiziksel ve Sinoptik Mekanizmalar:
 *  1. Kars Yüksek Bazalt Platosu (1.768–1.795 m, WMO 17098 / MGM 17097, LTCF):
 *     Kışın Sibirya antisiklonu etkisinde kuru ve sert karasal ayaz (`minPlausibleTempC: -40`,
 *     `maxPlausibleMslpHpa: 1059`, `deltaPressureTopHpa: 700`), açık pistteki `LTCF` / `17098`
 *     meydan sensörleri `urbanHeatIsland.coldBasinAirportIcaos` ve `excludeFromCenterHeadline: true`
 *     ile Kars merkezinden izole edilir. İlkbahar sonu – yaz başında (Mayıs 78.4 mm, Haziran 74.6 mm)
 *     yüksek plato ısınmasıyla tetiklenen konvektif sağanak, gök gürültüsü ve dolu rejimi görülür.
 *  2. Sarıkamış – Cıbıltepe (2.100–2.634 m) Kristal Toz Kar (Powder Snow) & Sarıçam Kuşağı:
 *     Düşük bağıl nem ve soğuk kolonda yüksek SLR (14:1–18:1) ile oluşan Alpler kalitesinde
 *     kristal toz kar kuşağı; Allahuekber Dağları (3.196 m) rüzgâr-üstü kar tahkimatı.
 *  3. Kağızman – Aras Derin Vadisi (~1.300–1.349 m) Meyve Bahçesi Mikrokliması:
 *     Kars platosundan ~450 m daha alçak, kuzeydeki yüksek platodan inen akışlarda fön ve
 *     yağış gölgesiyle korunan kayısı/meyve vadisi; Kars ve Sarıkamış'tan güçlü bariyer
 *     ayrışmasıyla (`<= 0.20`) izole edilir.
 */
export const SPEC_TR_36: ProvinceSpec = Object.freeze<ProvinceSpec>({
  provinceCode: "TR-36",
  plateCode: 36,
  slug: "kars",
  nameTr: "Kars",
  region: "EASTERN_ANATOLIA",
  climateRegion: "DOGU_ANADOLU",
  calibrationTier: "TIER_A_WMO",
  donorCluster: "HIGH_EAST_SNOW_BASIN",
  icaoWhitelist: Object.freeze(["LTCF"] as const),
  domainBounds: Object.freeze({
    minLat: 39.9348,
    maxLat: 41.0953,
    minLon: 42.1008,
    maxLon: 43.7482
  }),
  primaryCenter: Object.freeze({
    mgmMerkezId: 93601,
    mgmIstNo: 17097,
    mgmSaatlikIstNo: 17097,
    mgmGunlukIstNo: 93601,
    wmoId: "17098",
    lat: 40.6042,
    lon: 43.1073,
    demVerifiedElevationM: 1775,
    subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
    urbanFraction: 0.58,
    monthlyTmaxNormalsC: CLIM_TR_36.tmaxC,
    monthlyTminNormalsC: CLIM_TR_36.tminC
  }),
  curatedSubLocations: [
    {
      id: "tr-36-kagizman-aras",
      name: "Kağızman – Aras Derin Vadisi (Meyve Mikrokliması · 1349 m)",
      role: "plain",
      lat: 40.1533,
      lon: 43.1261,
      elevationM: 1349
    },
    {
      id: "tr-36-merkez",
      name: "Kars Merkez (Bazalt Platosu · WMO 17098 · 1775 m)",
      role: "plain",
      lat: 40.6042,
      lon: 43.1073,
      elevationM: 1775
    },
    {
      id: "tr-36-sarikamis",
      name: "Sarıkamış Sarıçam / Kristal Kar Kuşağı (2102 m)",
      role: "foothill",
      lat: 40.3329,
      lon: 42.5983,
      elevationM: 2102
    },
    {
      id: "tr-36-cibiltepe",
      name: "Sarıkamış Cıbıltepe Kayak Zirvesi (2634 m)",
      role: "summit",
      lat: 40.2966,
      lon: 42.5822,
      elevationM: 2634
    }
  ],
  subBasins: [
    {
      id: "TR36_KARS_SELIM_BASALT_PLATEAU",
      labelTr: "Kars Merkez – Selim – Susuz Yüksek Bazalt Platosu (1720–1980 m)",
      polygonOrBbox: {
        minLat: 40.42,
        maxLat: 40.92,
        minLon: 42.68,
        maxLon: 43.28
      },
      elevationRangeM: [1720, 1980],
      defaultZone: "high_plateau",
      defaultUrbanFraction: 0.48
    },
    {
      id: "TR36_ARPACAY_AKYAKA_DIGOR_EAST",
      labelTr: "Arpaçay – Akyaka – Digor Doğu Sınır Basamağı (1450–1980 m)",
      polygonOrBbox: {
        minLat: 40.26,
        maxLat: 41.04,
        minLon: 43.22,
        maxLon: 43.74
      },
      elevationRangeM: [1450, 1980],
      defaultZone: "high_plateau",
      defaultUrbanFraction: 0.24
    },
    {
      id: "TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE",
      labelTr: "Sarıkamış – Cıbıltepe (2100–2634 m) – Allahuekber Kristal Toz Kar Kuşağı",
      polygonOrBbox: {
        minLat: 40.18,
        maxLat: 40.66,
        minLon: 42.12,
        maxLon: 42.74
      },
      elevationRangeM: [2050, 3196],
      defaultZone: "alpine_summit",
      defaultUrbanFraction: 0.14
    },
    {
      id: "TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY",
      labelTr: "Kağızman – Aras Derin Vadisi Korunaklı Meyve Bahçesi Mikrokliması (~1300 m)",
      polygonOrBbox: {
        minLat: 39.95,
        maxLat: 40.28,
        minLon: 42.78,
        maxLon: 43.52
      },
      elevationRangeM: [1180, 1550],
      defaultZone: "graben_valley",
      defaultUrbanFraction: 0.32
    }
  ],
  barrierCouplingMatrix: {
    TR36_KARS_SELIM_BASALT_PLATEAU: {
      TR36_KARS_SELIM_BASALT_PLATEAU: 1.0,
      TR36_ARPACAY_AKYAKA_DIGOR_EAST: 0.68,
      TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE: 0.42,
      TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY: 0.2
    },
    TR36_ARPACAY_AKYAKA_DIGOR_EAST: {
      TR36_KARS_SELIM_BASALT_PLATEAU: 0.68,
      TR36_ARPACAY_AKYAKA_DIGOR_EAST: 1.0,
      TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE: 0.28,
      TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY: 0.3
    },
    TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE: {
      TR36_KARS_SELIM_BASALT_PLATEAU: 0.42,
      TR36_ARPACAY_AKYAKA_DIGOR_EAST: 0.28,
      TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE: 1.0,
      TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY: 0.18
    },
    TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY: {
      TR36_KARS_SELIM_BASALT_PLATEAU: 0.2,
      TR36_ARPACAY_AKYAKA_DIGOR_EAST: 0.3,
      TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE: 0.18,
      TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY: 1.0
    }
  },
  stationOverrides: {
    "17097": {
      stationId: 17097,
      nameTr: "Kars Merkez Bölge (MGM 17097 · 1775 m)",
      lat: 40.6042,
      lon: 43.1073,
      demElevationM: 1775,
      subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
      urbanFraction: 0.58,
      coldPoolSusceptibility: 0.88,
      verticalStratumRole: "basin_floor"
    },
    "17098": {
      stationId: 17098,
      nameTr: "Kars Harakani WMO İstasyonu (WMO 17098 · 1795 m)",
      lat: 40.5622,
      lon: 43.115,
      demElevationM: 1795,
      subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
      urbanFraction: 0.12,
      coldPoolSusceptibility: 0.95,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    LTCF: {
      stationId: "LTCF",
      nameTr: "Kars Harakani Havalimanı (LTCF · Açık Plato Ayaz Pisti)",
      lat: 40.5622,
      lon: 43.115,
      demElevationM: 1795,
      subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
      urbanFraction: 0.1,
      coldPoolSusceptibility: 0.96,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18197": {
      stationId: 18197,
      nameTr: "Selim (Kars Çayı Soğuk Çanağı)",
      lat: 40.4625,
      lon: 42.7908,
      demElevationM: 1860,
      subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.94,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18375": {
      stationId: 18375,
      nameTr: "Susuz",
      lat: 40.7781,
      lon: 43.1628,
      demElevationM: 1737,
      subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.84,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "19256": {
      stationId: 19256,
      nameTr: "Boğatepe Geçidi (2280 m)",
      lat: 40.795,
      lon: 42.905,
      demElevationM: 2280,
      subBasinId: "TR36_KARS_SELIM_BASALT_PLATEAU",
      urbanFraction: 0.04,
      coldPoolSusceptibility: 0.24,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    },
    "17656": {
      stationId: 17656,
      nameTr: "Arpaçay",
      lat: 40.8447,
      lon: 43.3278,
      demElevationM: 1720,
      subBasinId: "TR36_ARPACAY_AKYAKA_DIGOR_EAST",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.82,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "19077": {
      stationId: 19077,
      nameTr: "Arpaçay – Çıldır Güney Kıyısı (1965 m)",
      lat: 40.965,
      lon: 43.255,
      demElevationM: 1965,
      subBasinId: "TR36_ARPACAY_AKYAKA_DIGOR_EAST",
      urbanFraction: 0.06,
      coldPoolSusceptibility: 0.88,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18373": {
      stationId: 18373,
      nameTr: "Akyaka",
      lat: 40.7419,
      lon: 43.6167,
      demElevationM: 1495,
      subBasinId: "TR36_ARPACAY_AKYAKA_DIGOR_EAST",
      urbanFraction: 0.2,
      coldPoolSusceptibility: 0.78,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18374": {
      stationId: 18374,
      nameTr: "Digor",
      lat: 40.3717,
      lon: 43.4311,
      demElevationM: 1640,
      subBasinId: "TR36_ARPACAY_AKYAKA_DIGOR_EAST",
      urbanFraction: 0.2,
      coldPoolSusceptibility: 0.74,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "17692": {
      stationId: 17692,
      nameTr: "Sarıkamış (2102 m)",
      lat: 40.3329,
      lon: 42.5983,
      demElevationM: 2102,
      subBasinId: "TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE",
      urbanFraction: 0.3,
      coldPoolSusceptibility: 0.62,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18196": {
      stationId: 18196,
      nameTr: "Sarıkamış Cıbıltepe Kayak Merkezi (2315 m)",
      lat: 40.2966,
      lon: 42.5822,
      demElevationM: 2315,
      subBasinId: "TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE",
      urbanFraction: 0.05,
      coldPoolSusceptibility: 0.18,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    },
    "20507": {
      stationId: 20507,
      nameTr: "Sarıkamış Cıbıltepe Zirve Kar İstasyonu (2634 m)",
      lat: 40.282,
      lon: 42.572,
      demElevationM: 2634,
      subBasinId: "TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE",
      urbanFraction: 0.02,
      coldPoolSusceptibility: 0.08,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    },
    "19076": {
      stationId: 19076,
      nameTr: "Allahuekber Dağları Geçit Sırtı (2480 m)",
      lat: 40.52,
      lon: 42.56,
      demElevationM: 2480,
      subBasinId: "TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE",
      urbanFraction: 0.02,
      coldPoolSusceptibility: 0.12,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    },
    "18198": {
      stationId: 18198,
      nameTr: "Kağızman (Aras Derin Vadisi · 1349 m)",
      lat: 40.1533,
      lon: 43.1261,
      demElevationM: 1349,
      subBasinId: "TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY",
      urbanFraction: 0.34,
      coldPoolSusceptibility: 0.56,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    }
  },
  verticalProfileSpec: {
    piecewiseKnotsM: [1768, 2128, 2520, 3196],
    maxPhysicalPeakM: HYPSO_TR_36.maxPhysicalPeakM,
    snowElevationBands: HYPSO_TR_36.bands
  },
  waterBodies: [],
  directionalBarriers: [
    {
      id: "TR36_ALLAHUEKBER_CIBILTEPE_POWDER_UPSLOPE",
      labelTr: "Sarıkamış Cıbıltepe (2634 m) & Allahuekber (3196 m) Kristal Toz Kar Tahkimatı",
      effectiveBarrierHeightM: 2850,
      crestPressureHpa: 700,
      applicableSubBasins: [
        "TR36_SARIKAMIS_CIBILTEPE_POWDER_PINE",
        "TR36_KARS_SELIM_BASALT_PLATEAU"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 85, toDeg: 145 },
        minCrossCrestSpeedMs: 9.0,
        minFroudeNumber: 0.36,
        sourcePlateauElevationM: 1950,
        maxTargetElevationM: 1850,
        maxWarmingCapC: 2.8,
        subCloudVirgaFactor: 0.52,
        wetCutoffMmHr: 1.4
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 235, toDeg: 335 },
        minOnshoreOrUpslopeSpeedMs: 4.8,
        coastalFrictionalConvergenceBoost: 1.22,
        maxPrecipMultiplierCap: 1.56
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 80, toDeg: 145 },
        precipAttenuationFactor: 0.68
      }
    },
    {
      id: "TR36_KAGIZMAN_ARAS_CANYON_FOEHN",
      labelTr: "Kars Platosu -> Kağızman Aras Derin Vadisi (~1300 m) Fön Isınması ve Yağış Gölgesi",
      effectiveBarrierHeightM: 2450,
      crestPressureHpa: 750,
      applicableSubBasins: ["TR36_KAGIZMAN_ARAS_ORCHARD_VALLEY"],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 285, toDeg: 45 },
        minCrossCrestSpeedMs: 7.5,
        minFroudeNumber: 0.32,
        sourcePlateauElevationM: 1850,
        maxTargetElevationM: 1550,
        maxWarmingCapC: 4.8,
        subCloudVirgaFactor: 0.68,
        wetCutoffMmHr: 1.3
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 75, toDeg: 130 },
        minOnshoreOrUpslopeSpeedMs: 6.0,
        coastalFrictionalConvergenceBoost: 1.1,
        maxPrecipMultiplierCap: 1.28
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 280, toDeg: 45 },
        precipAttenuationFactor: 0.58
      }
    }
  ],
  venturiCorridors: [
    {
      id: "TR36_BOGATEPE_ALLAHUEKBER_BLIZZARD_GAP",
      labelTr: "Boğatepe – Selim – Sarıkamış Yüksek Geçit Tipi Koridoru",
      centerCoord: { lat: 40.52, lon: 42.56 },
      influenceRadiusKm: 22,
      channelAxisFromDeg: 295,
      bidirectional: true,
      sectorHalfWidthDeg: 32,
      speedMultiplier: 1.32,
      gustMultiplier: 1.45,
      suppressesNocturnalInversion: true
    },
    {
      id: "TR36_ARAS_KAGIZMAN_GORGE_JET",
      labelTr: "Kağızman – Aras Boğazı Batı-Doğu Vadi Kanalı",
      centerCoord: { lat: 40.1533, lon: 43.1261 },
      influenceRadiusKm: 18,
      channelAxisFromDeg: 265,
      bidirectional: true,
      sectorHalfWidthDeg: 26,
      speedMultiplier: 1.24,
      gustMultiplier: 1.34,
      suppressesNocturnalInversion: true
    }
  ],
  inversionAndWedgeSpec: {
    basinFloorElevationM: 1768,
    coldPoolMaxDepthM: 360,
    topographicEnclosureIndex: 0.88,
    deltaPressureTopHpa: 700,
    snowAlbedoFeedback: {
      snowDepthTriggerCm: 4,
      maxExtraRadiativeCoolingC: 7.4
    },
    persistentStratusLock: {
      enabled: true,
      daytimeSolarDampingFactor: 0.58
    },
    shallowColdWedgeRule: {
      surfaceColdSectorDeg: { fromDeg: 25, toDeg: 115 },
      minWindShearVs850Deg: 55
    }
  },
  aridAndSevereDrivers: {
    dustTransportSusceptibility: 0.28,
    invertedVDryMicroburstSusceptibility: 0.46,
    coastalWaterspoutSusceptibility: 0.0
  },
  stencil9Points: [
    {
      key: "kars_center_17098",
      labelTr: "Kars Merkez Bazalt Platosu (WMO 17098 · 1775 m)",
      lat: 40.6042,
      lon: 43.1073,
      elevationM: 1775,
      role: "target"
    },
    {
      key: "selim_kars_frost_hollow",
      labelTr: "Selim – Kars Çayı Ayaz Çanağı (1860 m)",
      lat: 40.4625,
      lon: 42.7908,
      elevationM: 1860,
      role: "corridor"
    },
    {
      key: "sarikamis_pine_belt",
      labelTr: "Sarıkamış Sarıçam Orman Kuşağı (2102 m)",
      lat: 40.3329,
      lon: 42.5983,
      elevationM: 2102,
      role: "foehn_windward"
    },
    {
      key: "cibiltepe_powder_summit",
      labelTr: "Sarıkamış Cıbıltepe Kristal Kar Zirvesi (2634 m)",
      lat: 40.2966,
      lon: 42.5822,
      elevationM: 2634,
      role: "orographic_wall"
    },
    {
      key: "allahuekber_nw_barrier",
      labelTr: "Allahuekber Dağları Kuzeybatı Sırtı (2480 m)",
      lat: 40.52,
      lon: 42.56,
      elevationM: 2480,
      role: "orographic_wall"
    },
    {
      key: "bogatepe_north_pass",
      labelTr: "Boğatepe Kuzey Geçidi (2280 m)",
      lat: 40.795,
      lon: 42.905,
      elevationM: 2280,
      role: "orographic_wall"
    },
    {
      key: "arpacay_cildir_steppe",
      labelTr: "Arpaçay – Çıldır Kuzeydoğu Platosu (1720 m)",
      lat: 40.8447,
      lon: 43.3278,
      elevationM: 1720,
      role: "corridor"
    },
    {
      key: "digor_akyaka_east_border",
      labelTr: "Digor – Akyaka Doğu Basamağı (1640 m)",
      lat: 40.3717,
      lon: 43.4311,
      elevationM: 1640,
      role: "lee_shadow"
    },
    {
      key: "kagizman_aras_orchard_floor",
      labelTr: "Kağızman – Aras Vadisi Meyve Mikrokliması (1349 m)",
      lat: 40.1533,
      lon: 43.1261,
      elevationM: 1349,
      role: "lee_shadow"
    }
  ],
  qcAndMosBounds: Object.freeze({
    minPlausibleTempC: -40,
    maxPlausibleTempC: 38,
    minPlausibleMslpHpa: 970,
    maxPlausibleMslpHpa: 1059,
    kalmanTempBiasCapC: 8.5
  }),
  urbanHeatIsland: Object.freeze({
    maxNocturnalUhiC: 2.7,
    referenceUrbanFraction: 0.58,
    coldBasinAirportIcaos: Object.freeze(["LTCF"] as const)
  })
});

export const PROVINCE_SPEC_TR_36: ProvinceSpec = SPEC_TR_36;
export default PROVINCE_SPEC_TR_36;
