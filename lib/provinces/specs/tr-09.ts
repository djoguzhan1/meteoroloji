import { TR81_CLIMATOLOGY_1991_2020 } from "../climatology-1991-2020";
import { TR81_HYPSOMETRIC_PROFILES } from "../hypsometric-bands-tr81";
import { MGM_STATION_DEM_BY_ISTNO } from "../mgm-dem-repair";
import type {
  ProvinceCustomColumnPhysicsAdjustment,
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../types";

const AYDIN_NORMALS = TR81_CLIMATOLOGY_1991_2020["TR-09"];
const AYDIN_HYPSO = TR81_HYPSOMETRIC_PROFILES["TR-09"];

/**
 * TR-09 Aydın — Büyük Menderes Graben Oluğu, Ege İmbat Koridoru ve Aydın/Menteşe Duvarları
 *
 * Fiziksel Kilitler:
 * - Doğu–batı uzanımlı Büyük Menderes graben tabanı (`basinFloorElevationM = 55m`).
 * - Kuşadası / Didim kıyısında kuvvetli Ege meltemi (İmbat, `250°–305°`, `-6.2°C`'ye varan
 *   kıyı serinlemesi) etkiliyken; Söke–Ortaklar kapısından doğuya doğru deniz etkisi zayıflar,
 *   Aydın Merkez (Efeler, `56m`) ve Nazilli–Kuyucak–Buharkent iç graben hattında kuzeyli Etesian/Poyraz
 *   (`1831m` Aydın Dağları aşımı adyabatik sıkışma) + subtropikal çökme ile Türkiye'nin en yüksek yaz
 *   ekstremleri (`+45..+47°C`) oluşur.
 * - Uluslararası sivil METAR meydanı yoktur (`icaoWhitelist: []`); Çıldır ova tabanı (`LTBD`, `31m`)
 *   ve sayısal MGM ikizi (`17227`) kırsal alüvyon drenaj oluğu olarak `urbanHeatIsland.coldBasinAirportIcaos`
 *   ve `excludeFromCenterHeadline: true` ile Efeler merkezinden ayrıştırılmıştır. İzmir `LTBJ` veya
 *   Yunan Sisam `LGSM` verisi sızdırılmaz. Kalibrasyon `WMO 17234` (Tier-A) üzerinden yürütülür.
 */
export const TR_09_BESPOKE_META = Object.freeze({
  valleyFloorM: 55,
  allowedMetarIcaos: Object.freeze([] as const),
  coldBasinAirportIcaos: Object.freeze(["LTBD"] as const),
  forbiddenNeighborAndForeignIcaos: Object.freeze(["LTBJ", "LTFE", "LTBD", "LGSM", "LGKO"] as const),
  wmoStationId: "17234",
  aydinMountainsPeakM: 1831,
  extremeSummerHeatRangeC: Object.freeze([45, 47] as const)
});

export const TR_09_BESPOKE_MODIFIERS = TR_09_BESPOKE_META;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function isSectorMatch(deg: number, sector: { fromDeg: number; toDeg: number }): boolean {
  const d = ((deg % 360) + 360) % 360;
  if (sector.fromDeg <= sector.toDeg) {
    return d >= sector.fromDeg && d <= sector.toDeg;
  }
  return d >= sector.fromDeg || d <= sector.toDeg;
}

function evaluateAydinCustomColumnPhysics(
  ctx: ProvinceCustomColumnPhysicsContext
): ProvinceCustomColumnPhysicsAdjustment | null {
  const inlandDistKm =
    typeof ctx.coastalDistanceKm === "number" && Number.isFinite(ctx.coastalDistanceKm)
      ? Math.max(0, ctx.coastalDistanceKm)
      : Math.max(0, (ctx.targetLon - 27.24) * 88);

  const w850Safe = Number.isFinite(ctx.wind850SpeedKmh) ? ctx.wind850SpeedKmh : 0;
  const w10Safe = Number.isFinite(ctx.wind10mSpeedKmh) ? ctx.wind10mSpeedKmh : 0;
  const synopticDirDeg = w850Safe >= 10 ? ctx.wind850DirDeg : ctx.wind10mDirDeg;
  const effWindKmh = Math.max(w850Safe, w10Safe * 1.25);

  // 1) Aydın Dağları (1831m) & Madranbaba güneyli/güneybatılı cephe rüzgârüstü yağış artışı
  const isSoutherlyFrontalSector =
    isSectorMatch(synopticDirDeg, { fromDeg: 165, toDeg: 275 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 170, toDeg: 270 });
  const isMoistFrontalColumn =
    ctx.precipMmHr >= 0.1 || (ctx.cloudCoverPct >= 65 && ctx.relHumidityPct >= 65);
  const isMountainOrUpslopeTarget =
    ctx.subBasinId === "aydin_mountains_north_wall" ||
    ctx.subBasinId === "cine_bozdogan_madran_south" ||
    ctx.targetElevationM >= 280;

  if (isSoutherlyFrontalSector && isMoistFrontalColumn && effWindKmh >= 18 && isMountainOrUpslopeTarget) {
    const windRamp = clamp((effWindKmh - 16) / 38, 0.2, 1.0);
    const elevFactor = clamp((ctx.targetElevationM - 150) / 1350, 0.25, 1.0);
    const northWallBonus = ctx.subBasinId === "aydin_mountains_north_wall" ? 0.08 : 0.03;
    const precipMultiplier = clamp(
      1.12 + 0.24 * (0.55 * windRamp + 0.45 * elevFactor) + northWallBonus,
      1.12,
      1.42
    );
    const tempDeltaC = -clamp(0.25 + 0.55 * elevFactor, 0.25, 0.9);
    const rhDeltaPct = clamp(4 + 7 * windRamp, 4, 12);

    return {
      tempDeltaC: Number(tempDeltaC.toFixed(3)),
      rhDeltaPct: Number(rhDeltaPct.toFixed(2)),
      precipMultiplier: Number(precipMultiplier.toFixed(3)),
      windSpeedMultiplier: Number(clamp(1.04 + 0.12 * windRamp, 1.04, 1.18).toFixed(3)),
      regimeTag: "AYDIN_DAGLARI_SOUTHERLY_UPSLOPE"
    };
  }

  // 2) Kuşadası / Didim kıyı şeridinde öğleden sonra İmbat deniz meltemi soğutması
  const isCoastBelt =
    ctx.isCoastal || ctx.subBasinId === "kusadasi_didim_coast" || inlandDistKm <= 16;
  const isImbatSeasonAndAfternoon =
    ctx.month >= 4 &&
    ctx.month <= 10 &&
    !ctx.isNight &&
    ctx.localHour >= 11 &&
    ctx.localHour <= 19;
  const isOnshoreImbatWind =
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 225, toDeg: 325 }) && ctx.wind10mSpeedKmh >= 6;

  if (
    isCoastBelt &&
    isImbatSeasonAndAfternoon &&
    isOnshoreImbatWind &&
    ctx.cloudCoverPct <= 75 &&
    ctx.precipMmHr < 0.2
  ) {
    const afternoonPhase = Math.sin(clamp((ctx.localHour - 10) / 10, 0.1, 0.95) * Math.PI);
    const coastalProximity = clamp(1 - inlandDistKm / 22, 0.25, 1.0);
    const speedFactor = clamp(ctx.wind10mSpeedKmh / 22, 0.35, 1.0);
    const solarFactor = clamp(1 - (ctx.cloudCoverPct / 100) * 0.65, 0.4, 1.0);
    const summerPeak = ctx.month >= 6 && ctx.month <= 8 ? 1.15 : 0.85;

    const coolingMagC = clamp(
      3.1 * afternoonPhase * coastalProximity * speedFactor * solarFactor * summerPeak,
      0.75,
      3.4
    );
    const rhGainPct = clamp(5.5 + coolingMagC * 3.8, 5.5, 18);
    const dewGainC = clamp(0.35 + 0.42 * coastalProximity * speedFactor, 0.3, 1.5);

    return {
      tempDeltaC: Number((-coolingMagC).toFixed(3)),
      dewPointDeltaC: Number(dewGainC.toFixed(3)),
      rhDeltaPct: Number(rhGainPct.toFixed(2)),
      windSpeedMultiplier: Number(clamp(1.06 + 0.14 * speedFactor, 1.06, 1.22).toFixed(3)),
      windGustMultiplier: Number(clamp(1.10 + 0.18 * speedFactor, 1.10, 1.28).toFixed(3)),
      regimeTag: "AYDIN_IMBAT_COASTAL_COOLING"
    };
  }

  // 3) Büyük Menderes grabeninde (Nazilli, Aydın Efeler, Söke/Koçarlı içi) yaz gündüz süper-ısınma + adyabatik kuruma
  const isGrabenFloor =
    !ctx.isCoastal &&
    ctx.targetElevationM <= 340 &&
    (ctx.subBasinId === "nazilli_buharkent_inner_graben" ||
      ctx.subBasinId === "buyuk_menderes_central_graben" ||
      ctx.subBasinId === "soke_germencik_lower_graben" ||
      inlandDistKm >= 18);
  const isSummerDaytimeDry =
    ctx.month >= 5 &&
    ctx.month <= 9 &&
    !ctx.isNight &&
    ctx.localHour >= 10 &&
    ctx.localHour <= 18 &&
    ctx.precipMmHr < 0.1 &&
    ctx.cloudCoverPct <= 55;

  if (isGrabenFloor && isSummerDaytimeDry) {
    const basinConfinement =
      ctx.subBasinId === "nazilli_buharkent_inner_graben"
        ? 1.0
        : ctx.subBasinId === "buyuk_menderes_central_graben"
          ? 0.84
          : clamp(0.54 + Math.min(0.26, inlandDistKm / 120), 0.50, 0.78);

    const diurnalSolar = Math.sin(clamp((ctx.localHour - 9) / 10, 0.15, 0.95) * Math.PI);
    const clearSky = clamp(1 - (ctx.cloudCoverPct / 100) * 0.75, 0.45, 1.0);
    const peakSummerScale = ctx.month >= 6 && ctx.month <= 8 ? 1.0 : 0.72;

    const isNortherlyFoehnCompression =
      (isSectorMatch(synopticDirDeg, { fromDeg: 340, toDeg: 65 }) ||
        isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 340, toDeg: 65 })) &&
      effWindKmh >= 16;
    const foehnBonusC = isNortherlyFoehnCompression
      ? clamp(0.55 + ((effWindKmh - 16) / 36) * 0.95, 0.55, 1.45)
      : 0;

    // Alt grabende kuvvetli batılı İmbat sızması varsa süper-ısınmayı kısmen frenle
    const imbatVentilationDamping =
      ctx.subBasinId === "soke_germencik_lower_graben" &&
      isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 250, toDeg: 305 }) &&
      ctx.wind10mSpeedKmh >= 20
        ? 0.65
        : 1.0;

    const superheatC = clamp(
      (2.25 * basinConfinement * diurnalSolar * clearSky * peakSummerScale + foehnBonusC) *
        imbatVentilationDamping,
      0.65,
      3.5
    );
    const rhDropPct = -clamp(5.0 + superheatC * 3.9, 5.0, 19);
    const dewDropC = -clamp(0.35 + superheatC * 0.45, 0.35, 2.0);

    return {
      tempDeltaC: Number(superheatC.toFixed(3)),
      dewPointDeltaC: Number(dewDropC.toFixed(3)),
      rhDeltaPct: Number(rhDropPct.toFixed(2)),
      regimeTag: "BUYUK_MENDERES_GRABEN_SUPERHEAT"
    };
  }

  return null;
}

const RAW_PROVINCE_SPEC_TR_09: ProvinceSpec = {
  provinceCode: "TR-09",
  plateCode: 9,
  slug: "aydin",
  nameTr: "Aydın",
  region: "AEGEAN",
  climateRegion: "EGE",
  calibrationTier: "TIER_A_WMO",
  donorCluster: "AEGEAN_COASTAL_GRABEN",
  icaoWhitelist: TR_09_BESPOKE_META.allowedMetarIcaos,
  domainBounds: {
    minLat: 37.30,
    maxLat: 38.15,
    minLon: 27.00,
    maxLon: 28.92
  },
  primaryCenter: {
    mgmMerkezId: 90901,
    mgmIstNo: 17234,
    mgmSaatlikIstNo: 17234,
    mgmGunlukIstNo: 90901,
    wmoId: "17234",
    lat: 37.8402,
    lon: 27.8379,
    demVerifiedElevationM: 56,
    subBasinId: "buyuk_menderes_central_graben",
    urbanFraction: 0.68,
    monthlyTmaxNormalsC: AYDIN_NORMALS.tmaxC,
    monthlyTminNormalsC: AYDIN_NORMALS.tminC
  },
  curatedSubLocations: [
    {
      id: "tr-09-kusadasi",
      name: "Kuşadası",
      role: "coast",
      lat: 37.8597,
      lon: 27.2652,
      elevationM: 25
    },
    {
      id: "tr-09-didim",
      name: "Didim",
      role: "coast",
      lat: 37.3699,
      lon: 27.2645,
      elevationM: 44
    },
    {
      id: "tr-09-soke",
      name: "Söke",
      role: "plain",
      lat: 37.7049,
      lon: 27.3827,
      elevationM: 75
    },
    {
      id: "tr-09-nazilli",
      name: "Nazilli",
      role: "plain",
      lat: 37.9135,
      lon: 28.3437,
      elevationM: 84
    },
    {
      id: "tr-09-karacasu",
      name: "Karacasu",
      role: "foothill",
      lat: 37.7194,
      lon: 28.6075,
      elevationM: 580
    },
    {
      id: "tr-09-aydin-daglari-pasayaylasi",
      name: "Aydın Dağları (Paşayaylası / Cevizli Sırtı)",
      role: "summit",
      lat: 37.985,
      lon: 28.085,
      elevationM: 1480
    }
  ],
  subBasins: [
    {
      id: "kusadasi_didim_coast",
      labelTr: "Kuşadası – Dilek Yarımadası – Didim Ege Kıyı Kuşağı",
      polygonOrBbox: { minLat: 37.32, maxLat: 37.95, minLon: 27.00, maxLon: 27.42 },
      elevationRangeM: [0, 220],
      defaultZone: "coastal_marine",
      defaultUrbanFraction: 0.56
    },
    {
      id: "soke_germencik_lower_graben",
      labelTr: "Söke Ovası – Ortaklar – Germencik Alt Menderes Meltem Kapısı",
      polygonOrBbox: { minLat: 37.52, maxLat: 37.92, minLon: 27.32, maxLon: 27.72 },
      elevationRangeM: [5, 180],
      defaultZone: "graben_valley",
      defaultUrbanFraction: 0.42
    },
    {
      id: "buyuk_menderes_central_graben",
      labelTr: "Aydın Merkez (Efeler) – İncirliova – Köşk Orta Graben Oluğu",
      polygonOrBbox: { minLat: 37.72, maxLat: 37.93, minLon: 27.64, maxLon: 28.18 },
      elevationRangeM: [30, 240],
      defaultZone: "graben_valley",
      defaultUrbanFraction: 0.68
    },
    {
      id: "nazilli_buharkent_inner_graben",
      labelTr: "Sultanhisar – Nazilli – Kuyucak – Buharkent İç Graben Sıcak Oluğu",
      polygonOrBbox: { minLat: 37.80, maxLat: 38.04, minLon: 28.12, maxLon: 28.90 },
      elevationRangeM: [45, 320],
      defaultZone: "graben_valley",
      defaultUrbanFraction: 0.55
    },
    {
      id: "cine_bozdogan_madran_south",
      labelTr: "Çine Çayı – Bozdoğan – Karacasu – Madranbaba (Menteşe Kuzey Yamacı)",
      polygonOrBbox: { minLat: 37.44, maxLat: 37.78, minLon: 27.75, maxLon: 28.75 },
      elevationRangeM: [70, 1792],
      defaultZone: "mountain_slope",
      defaultUrbanFraction: 0.22
    },
    {
      id: "aydin_mountains_north_wall",
      labelTr: "Aydın Dağları (Cevizli – Paşayaylası – Hacetdede 1831m) Kuzey Duvarı",
      polygonOrBbox: { minLat: 37.92, maxLat: 38.13, minLon: 27.45, maxLon: 28.65 },
      elevationRangeM: [550, 1831],
      defaultZone: "alpine_summit",
      defaultUrbanFraction: 0.05
    }
  ],
  barrierCouplingMatrix: {
    kusadasi_didim_coast: {
      kusadasi_didim_coast: 1.0,
      soke_germencik_lower_graben: 0.78,
      buyuk_menderes_central_graben: 0.42,
      nazilli_buharkent_inner_graben: 0.18,
      cine_bozdogan_madran_south: 0.24,
      aydin_mountains_north_wall: 0.22
    },
    soke_germencik_lower_graben: {
      kusadasi_didim_coast: 0.78,
      soke_germencik_lower_graben: 1.0,
      buyuk_menderes_central_graben: 0.82,
      nazilli_buharkent_inner_graben: 0.48,
      cine_bozdogan_madran_south: 0.38,
      aydin_mountains_north_wall: 0.28
    },
    buyuk_menderes_central_graben: {
      kusadasi_didim_coast: 0.42,
      soke_germencik_lower_graben: 0.82,
      buyuk_menderes_central_graben: 1.0,
      nazilli_buharkent_inner_graben: 0.84,
      cine_bozdogan_madran_south: 0.52,
      aydin_mountains_north_wall: 0.32
    },
    nazilli_buharkent_inner_graben: {
      kusadasi_didim_coast: 0.18,
      soke_germencik_lower_graben: 0.48,
      buyuk_menderes_central_graben: 0.84,
      nazilli_buharkent_inner_graben: 1.0,
      cine_bozdogan_madran_south: 0.46,
      aydin_mountains_north_wall: 0.34
    },
    cine_bozdogan_madran_south: {
      kusadasi_didim_coast: 0.24,
      soke_germencik_lower_graben: 0.38,
      buyuk_menderes_central_graben: 0.52,
      nazilli_buharkent_inner_graben: 0.46,
      cine_bozdogan_madran_south: 1.0,
      aydin_mountains_north_wall: 0.14
    },
    aydin_mountains_north_wall: {
      kusadasi_didim_coast: 0.22,
      soke_germencik_lower_graben: 0.28,
      buyuk_menderes_central_graben: 0.32,
      nazilli_buharkent_inner_graben: 0.34,
      cine_bozdogan_madran_south: 0.14,
      aydin_mountains_north_wall: 1.0
    }
  },
  stationOverrides: {
    "17234": {
      stationId: 17234,
      nameTr: "Aydın Merkez (Efeler WMO)",
      lat: 37.8402,
      lon: 27.8379,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17234],
      subBasinId: "buyuk_menderes_central_graben",
      urbanFraction: 0.68,
      coldPoolSusceptibility: 0.52,
      verticalStratumRole: "basin_floor"
    },
    "17227": {
      stationId: 17227,
      nameTr: "Aydın Çıldır Meydan (MGM İkizi — Ova Tabanı)",
      lat: 37.8161,
      lon: 27.8892,
      demElevationM: 31,
      subBasinId: "buyuk_menderes_central_graben",
      urbanFraction: 0.12,
      coldPoolSusceptibility: 0.82,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    LTBD: {
      stationId: "LTBD",
      nameTr: "Aydın Çıldır Havalimanı METAR (LTBD 31m Ova Tabanı)",
      lat: 37.8161,
      lon: 27.8892,
      demElevationM: 31,
      subBasinId: "buyuk_menderes_central_graben",
      urbanFraction: 0.12,
      coldPoolSusceptibility: 0.82,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    ICAO_LTBD: {
      stationId: "ICAO_LTBD",
      nameTr: "Aydın Çıldır Havalimanı METAR (ICAO_LTBD 31m Ova Tabanı)",
      lat: 37.8161,
      lon: 27.8892,
      demElevationM: 31,
      subBasinId: "buyuk_menderes_central_graben",
      urbanFraction: 0.12,
      coldPoolSusceptibility: 0.82,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "17232": {
      stationId: 17232,
      nameTr: "Kuşadası Kıyı",
      lat: 37.8597,
      lon: 27.2652,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17232],
      subBasinId: "kusadasi_didim_coast",
      urbanFraction: 0.62,
      coldPoolSusceptibility: 0.08,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17233": {
      stationId: 17233,
      nameTr: "Didim Kıyı",
      lat: 37.3699,
      lon: 27.2645,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17233],
      subBasinId: "kusadasi_didim_coast",
      urbanFraction: 0.50,
      coldPoolSusceptibility: 0.10,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17881": {
      stationId: 17881,
      nameTr: "Söke",
      lat: 37.7049,
      lon: 27.3827,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17881],
      subBasinId: "soke_germencik_lower_graben",
      urbanFraction: 0.48,
      coldPoolSusceptibility: 0.28,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17860": {
      stationId: 17860,
      nameTr: "Nazilli İç Graben",
      lat: 37.9135,
      lon: 28.3437,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17860],
      subBasinId: "nazilli_buharkent_inner_graben",
      urbanFraction: 0.64,
      coldPoolSusceptibility: 0.58,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18025": {
      stationId: 18025,
      nameTr: "Karacasu Yayla Eteği",
      lat: 37.7194,
      lon: 28.6075,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18025],
      subBasinId: "cine_bozdogan_madran_south",
      urbanFraction: 0.24,
      coldPoolSusceptibility: 0.44,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    }
  },
  verticalProfileSpec: {
    piecewiseKnotsM: [
      AYDIN_HYPSO.bands[0].elevationM,
      AYDIN_HYPSO.bands[1].elevationM,
      AYDIN_HYPSO.bands[2].elevationM,
      AYDIN_HYPSO.bands[3].elevationM
    ],
    maxPhysicalPeakM: AYDIN_HYPSO.maxPhysicalPeakM,
    snowElevationBands: AYDIN_HYPSO.bands
  },
  waterBodies: [
    {
      id: "aegean_kusadasi_didim_shelf",
      labelTr: "Güney Ege Kıta Sahanlığı (Kuşadası Körfezi – Dilek Boğazı – Didim)",
      kind: "open_sea",
      mgmMarineStationIds: [17232, 17233, 17381, 17492],
      sampleCoord: { lat: 37.78, lon: 27.16 },
      useOpenMeteoMarineApi: true,
      surfaceElevationM: 0,
      freezingPointC: -2.0,
      monthlyWaterTempNormalsC: [
        16.2, 15.6, 16.0, 17.4, 20.1, 23.2,
        24.8, 25.4, 24.1, 21.8, 19.1, 17.2
      ],
      subBasinInfluenceWeights: {
        kusadasi_didim_coast: 0.95,
        soke_germencik_lower_graben: 0.58,
        buyuk_menderes_central_graben: 0.24,
        nazilli_buharkent_inner_graben: 0.08,
        cine_bozdogan_madran_south: 0.12,
        aydin_mountains_north_wall: 0.18
      },
      onshoreWindSectorDeg: { fromDeg: 235, toDeg: 315 },
      effectiveFetchKm: 185,
      convectiveInstabilityUpperHpa: 850,
      dekWatchDeltaTC: 12.5,
      dekHeavyDeltaTC: 15.5,
      seaBreezeSpec: {
        activeMonths: [4, 10],
        sectorDeg: { fromDeg: 250, toDeg: 305 },
        maxInlandPenetrationKm: 62,
        maxCoolingAmplitudeC: 6.2
      }
    }
  ],
  directionalBarriers: [
    {
      id: "aydin_daglari_north_wall",
      labelTr: "Aydın Dağları (1831m) Kuzey Duvarı — Kuzeyli Fön Isınması & Güneybatılı Orografik Kaldırma",
      effectiveBarrierHeightM: 1831,
      crestPressureHpa: 800,
      applicableSubBasins: [
        "buyuk_menderes_central_graben",
        "nazilli_buharkent_inner_graben",
        "soke_germencik_lower_graben"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 350, toDeg: 55 },
        minCrossCrestSpeedMs: 5.5,
        minFroudeNumber: 0.75,
        sourcePlateauElevationM: 760,
        maxTargetElevationM: 260,
        maxWarmingCapC: 4.8,
        subCloudVirgaFactor: 0.35,
        wetCutoffMmHr: 0.4
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 200, toDeg: 270 },
        minOnshoreOrUpslopeSpeedMs: 6.0,
        coastalFrictionalConvergenceBoost: 0.18,
        maxPrecipMultiplierCap: 1.38
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 355, toDeg: 50 },
        precipAttenuationFactor: 0.68
      }
    },
    {
      id: "mentese_madranbaba_south_wall",
      labelTr: "Madranbaba – Çine Menteşe Kuzey Eşiği (1792m)",
      effectiveBarrierHeightM: 1792,
      crestPressureHpa: 800,
      applicableSubBasins: [
        "cine_bozdogan_madran_south",
        "buyuk_menderes_central_graben",
        "nazilli_buharkent_inner_graben"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 150, toDeg: 205 },
        minCrossCrestSpeedMs: 7.0,
        minFroudeNumber: 0.85,
        sourcePlateauElevationM: 650,
        maxTargetElevationM: 220,
        maxWarmingCapC: 3.6,
        subCloudVirgaFactor: 0.28,
        wetCutoffMmHr: 0.6
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 245, toDeg: 320 },
        minOnshoreOrUpslopeSpeedMs: 6.5,
        coastalFrictionalConvergenceBoost: 0.14,
        maxPrecipMultiplierCap: 1.34
      }
    }
  ],
  venturiCorridors: [
    {
      id: "soke_ortaklar_imbat_gate",
      labelTr: "Söke – Ortaklar – Germencik İmbat Koridoru",
      centerCoord: { lat: 37.785, lon: 27.495 },
      influenceRadiusKm: 24,
      channelAxisFromDeg: 265,
      bidirectional: true,
      sectorHalfWidthDeg: 32,
      speedMultiplier: 1.28,
      gustMultiplier: 1.36,
      suppressesNocturnalInversion: true
    },
    {
      id: "dilek_strait_kusadasi_jet",
      labelTr: "Dilek Boğazı – Kuşadası Etesian Kanalı",
      centerCoord: { lat: 37.685, lon: 27.145 },
      influenceRadiusKm: 18,
      channelAxisFromDeg: 310,
      bidirectional: false,
      sectorHalfWidthDeg: 30,
      speedMultiplier: 1.32,
      gustMultiplier: 1.42,
      suppressesNocturnalInversion: true
    }
  ],
  inversionAndWedgeSpec: {
    basinFloorElevationM: 55,
    coldPoolMaxDepthM: 180,
    topographicEnclosureIndex: 0.62,
    deltaPressureTopHpa: 28,
    snowAlbedoFeedback: {
      snowDepthTriggerCm: 4,
      maxExtraRadiativeCoolingC: 2.2
    },
    persistentStratusLock: {
      enabled: true,
      daytimeSolarDampingFactor: 0.22
    }
  },
  urbanHeatIsland: {
    maxNocturnalUhiC: 3.1,
    referenceUrbanFraction: 0.68,
    coldBasinAirportIcaos: TR_09_BESPOKE_META.coldBasinAirportIcaos
  },
  aridAndSevereDrivers: {
    dustTransportSusceptibility: 0.68,
    invertedVDryMicroburstSusceptibility: 0.64,
    coastalWaterspoutSusceptibility: 0.48
  },
  stencil9Points: [
    {
      key: "target_efeler_center",
      labelTr: "Aydın Merkez (Efeler Graben Tabanı 56m)",
      lat: 37.8402,
      lon: 27.8379,
      elevationM: 56,
      role: "target"
    },
    {
      key: "marine_kusadasi_upwind",
      labelTr: "Kuşadası Körfezi Açığı (Ege İmbat Kaynağı)",
      lat: 37.82,
      lon: 27.14,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "marine_didim_sw_upwind",
      labelTr: "Didim Güneybatı Ege Açığı",
      lat: 37.33,
      lon: 27.16,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "corridor_soke_gate",
      labelTr: "Söke – Ortaklar Meltem Giriş Kapısı",
      lat: 37.7049,
      lon: 27.3827,
      elevationM: 75,
      role: "corridor"
    },
    {
      key: "corridor_nazilli_inner_graben",
      labelTr: "Nazilli İç Graben Sıcak Ekseni",
      lat: 37.9135,
      lon: 28.3437,
      elevationM: 84,
      role: "corridor"
    },
    {
      key: "orographic_aydin_daglari_north",
      labelTr: "Aydın Dağları Cevizli Sırtı (Kuzey Duvarı)",
      lat: 37.985,
      lon: 28.085,
      elevationM: 1480,
      role: "orographic_wall"
    },
    {
      key: "orographic_madranbaba_south",
      labelTr: "Madranbaba Zirve Kuşağı (Güney Duvarı)",
      lat: 37.625,
      lon: 28.185,
      elevationM: 1520,
      role: "orographic_wall"
    },
    {
      key: "foehn_cine_south_pass",
      labelTr: "Çine – Yatağan Güney Geçidi",
      lat: 37.5947,
      lon: 28.0447,
      elevationM: 70,
      role: "foehn_windward"
    },
    {
      key: "lee_buharkent_east_exit",
      labelTr: "Buharkent – Sarayköy Doğu Graben Çıkışı",
      lat: 37.9739,
      lon: 28.7444,
      elevationM: 210,
      role: "lee_shadow"
    }
  ],
  qcAndMosBounds: {
    minPlausibleTempC: -14.0,
    maxPlausibleTempC: 48.5,
    minPlausibleMslpHpa: 982,
    maxPlausibleMslpHpa: 1040,
    kalmanTempBiasCapC: 5.5
  },
  customColumnPhysicsHook: evaluateAydinCustomColumnPhysics
};

export const PROVINCE_SPEC_TR_09: ProvinceSpec = Object.freeze(RAW_PROVINCE_SPEC_TR_09);
export const SPEC_TR_09: ProvinceSpec = PROVINCE_SPEC_TR_09;

/**
 * Büyük Menderes graben ekseninde kıyı Ege meltemi (Kuşadası/Didim) ile iç graben
 * (Aydın Merkez / Nazilli `+45..+47°C`) yaz termal ayrışmasını `PROVINCE_SPEC_TR_09`
 * parametrelerinden deterministik olarak hesaplar.
 */
export function evaluateAydinGrabenSummerProfile(params: {
  temp850C: number;
  windFromDirDeg: number;
  windSpeedMs: number;
  inlandDistanceKm: number;
  elevationM: number;
  month1To12: number;
}): {
  estimatedTemp2mC: number;
  seaBreezeCoolingC: number;
  northFoehnWarmingC: number;
} {
  const seaBody = PROVINCE_SPEC_TR_09.waterBodies[0];
  const northWall = PROVINCE_SPEC_TR_09.directionalBarriers[0];
  const valleyFloorM = PROVINCE_SPEC_TR_09.inversionAndWedgeSpec.basinFloorElevationM;

  const dryAdiabaticDeltaC = ((1500 - Math.max(valleyFloorM, params.elevationM)) / 1000) * 9.8;
  const grabenSolarSuperheatC =
    params.month1To12 >= 6 && params.month1To12 <= 8
      ? 1.2 * Math.min(1, Math.max(0, params.inlandDistanceKm / 45))
      : 0.4;

  let seaBreezeCoolingC = 0;
  const [mStart, mEnd] = seaBody.seaBreezeSpec.activeMonths;
  if (
    params.month1To12 >= mStart &&
    params.month1To12 <= mEnd &&
    isSectorMatch(params.windFromDirDeg, seaBody.seaBreezeSpec.sectorDeg) &&
    params.inlandDistanceKm < seaBody.seaBreezeSpec.maxInlandPenetrationKm
  ) {
    const penetrationDecay =
      1 - params.inlandDistanceKm / seaBody.seaBreezeSpec.maxInlandPenetrationKm;
    const speedFactor = Math.min(1, Math.max(0.25, params.windSpeedMs / 6.0));
    seaBreezeCoolingC =
      seaBody.seaBreezeSpec.maxCoolingAmplitudeC * penetrationDecay * speedFactor;
  }

  let northFoehnWarmingC = 0;
  if (
    northWall.foehnSpec.enabled &&
    isSectorMatch(params.windFromDirDeg, northWall.foehnSpec.windFromSectorDeg) &&
    params.windSpeedMs >= northWall.foehnSpec.minCrossCrestSpeedMs &&
    params.elevationM <= northWall.foehnSpec.maxTargetElevationM &&
    params.inlandDistanceKm >= 25
  ) {
    const ramp = Math.min(
      1,
      (params.windSpeedMs - northWall.foehnSpec.minCrossCrestSpeedMs) / 7.0 + 0.35
    );
    northFoehnWarmingC = northWall.foehnSpec.maxWarmingCapC * ramp;
  }

  const rawTempC =
    params.temp850C +
    dryAdiabaticDeltaC +
    grabenSolarSuperheatC +
    northFoehnWarmingC -
    seaBreezeCoolingC;

  const estimatedTemp2mC = Math.max(
    PROVINCE_SPEC_TR_09.qcAndMosBounds.minPlausibleTempC,
    Math.min(PROVINCE_SPEC_TR_09.qcAndMosBounds.maxPlausibleTempC, rawTempC)
  );

  return {
    estimatedTemp2mC,
    seaBreezeCoolingC,
    northFoehnWarmingC
  };
}

export default PROVINCE_SPEC_TR_09;
