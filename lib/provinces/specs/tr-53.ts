import { TR81_CLIMATOLOGY_1991_2020 } from "../climatology-1991-2020";
import { TR81_HYPSOMETRIC_PROFILES } from "../hypsometric-bands-tr81";
import { MGM_STATION_DEM_BY_ISTNO } from "../mgm-dem-repair";
import type {
  ProvinceCustomColumnPhysicsAdjustment,
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../types";

const CLIM_TR_53 = TR81_CLIMATOLOGY_1991_2020["TR-53"];
const HYPSO_TR_53 = TR81_HYPSOMETRIC_PROFILES["TR-53"];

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

/**
 * ATMOS v5.0 — Wave 3B/3C (REG-12) Bespoke Microclimate Spec: TR-53 Rize
 *
 * Fiziksel ve Sinoptik Kilitler:
 *  1. Kaçkar Dağları (3.937 m) — Türkiye'nin Mutlak Maksimum Orografik Yakınsama Duvarı:
 *     Kıyıdan kuş uçuşu <40 km içinde 0 m'den 3.937 m'ye dik yükselen duvar, Karayel/Yıldız/Poyraz
 *     (`310°–30°`) denizel akışında ve Doğu Karadeniz sıcak deniz (Batumi Gyre) DEK kararsızlığında
 *     yıllık >2.300 mm yağış üretir (`maxPrecipMultiplierCap: 1.85` — yüksek ama fiziksel tavanlı!).
 *  2. Şiddetli Güneyli Kaçkar Fön Patlaması (`+8..+11°C`):
 *     Erzurum–İspir yüksek platosundan (`~1.950 m`) Ovit/Kaçkar sırtını aşarak `0–40 m` Rize kıyısına
 *     çöken güneyli (`150°–220°`) akışta adyabatik ısınmayla kış ortasında dahi sıcaklık aniden
 *     `+8..+11°C` sıçrar (`maxWarmingCapC = 10.5°C`), bağıl nem %20 altına düşer ve virga kurutması oluşur.
 *  3. Ayder Yaylası (`1.350 m`) & Ovit Geçidi (`2.640–2.693 m`) Çığ ve Derin Kar Kuşakları.
 *  4. METAR ve Vekil İstasyon Kilidi: Yalnızca Pazar/Yeşilköy'deki Rize-Artvin Havalimanı (`["LTFO"]`)
 *     kabul edilir; Trabzon (`LTCG`), Batum (`UGSB`) ve İyidere'nin ödünç aldığı Trabzon/Of (`17775`) reddedilir.
 */
export const TR_53_BESPOKE_META = Object.freeze({
  wmoStationId: "17040",
  kackarPeakM: 3937,
  ayderElevationM: 1350,
  ovitPassElevationM: 2640,
  upslopeSectorDeg: Object.freeze({ fromDeg: 310, toDeg: 30 }),
  maxPrecipMultiplierCap: 1.85,
  kackarFoehnWarmingRangeC: Object.freeze([8.0, 11.0] as const),
  allowedMetarIcaos: Object.freeze(["LTFO"] as const),
  blockedCrossProvinceMgmIstNos: Object.freeze([17775] as const)
});

const MONTHLY_EAST_BLACK_SEA_SST_TR_53: readonly [
  number, number, number, number, number, number,
  number, number, number, number, number, number
] = [10.3, 9.3, 9.7, 12.0, 16.3, 21.5, 25.1, 26.3, 24.0, 20.1, 15.7, 12.3];

/**
 * Canlı kolon fiziği kancası (`SPEC_TR_53.customColumnPhysicsHook`):
 *  - Kuzeybatı–Kuzeydoğu (`300°–55°`) Karadeniz akışında Türkiye'nin en yüksek kıyı–Kaçkar orografik
 *    yakınsaması (`precipMultiplier: 1.25..1.95`); `Çamlıhemşin/Ayder 1354m` ve `İkizdere/Ovit 2640m`
 *    iç vadilerinde orografik adyabatik soğuma ile kar sınırı düşüşü (`snowLineDeltaM: -120..-320 m`)
 *  - Güneyli (`150°–235°`) Kaçkar aşımında Rize–Pazar–Çayeli kıyısında şiddetli kuru Karadeniz Föhn
 *    ısınması (`tempDeltaC: +2.0..+6.0 °C`, `rhDeltaPct: -15..-35 %`, `precipMultiplier: 0.30..0.55`,
 *    `regimeTag: "RIZE_KACKAR_LEE_FOEHN"`)
 */
export function evaluateRizeCustomColumnPhysics(
  ctx: ProvinceCustomColumnPhysicsContext
): ProvinceCustomColumnPhysicsAdjustment | null {
  const w850Safe = Number.isFinite(ctx.wind850SpeedKmh) ? ctx.wind850SpeedKmh : 0;
  const w10Safe = Number.isFinite(ctx.wind10mSpeedKmh) ? ctx.wind10mSpeedKmh : 0;
  const synopticDirDeg = w850Safe >= 8 ? ctx.wind850DirDeg : ctx.wind10mDirDeg;
  const effWindKmh = Math.max(w850Safe, w10Safe * 1.35);
  const monthIdx = clamp(Math.round(ctx.month) - 1, 0, 11);
  const sstC = ctx.seaOrLakeTempC ?? MONTHLY_EAST_BLACK_SEA_SST_TR_53[monthIdx];

  const isInnerOrAlpineValley =
    ctx.subBasinId === "ikizdere_firtina_ayder_valleys" ||
    ctx.subBasinId === "ovit_kackar_avalanche_alpine" ||
    (!ctx.isCoastal && ctx.targetElevationM >= 350);

  // 1) Kuzeybatı–Kuzeydoğu (`300°–55°`) Karadeniz Akışı: Maksimum Kıyı–Kaçkar Orografik Yakınsama
  const isNorthBlackSeaFlow =
    isSectorMatch(synopticDirDeg, { fromDeg: 300, toDeg: 55 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 300, toDeg: 55 });

  if (isNorthBlackSeaFlow && (effWindKmh >= 12 || ctx.wind10mSpeedKmh >= 9)) {
    const windRamp = clamp((effWindKmh - 12) / 42, 0.12, 1.0);
    const dekDeltaT = ctx.temp850C !== null ? Math.max(0, sstC - ctx.temp850C) : 11.0;
    const dekBoost = dekDeltaT >= 13.8 ? 0.24 : dekDeltaT >= 11.0 ? 0.12 : 0.0;
    const precipMultiplier = clamp(1.25 + 0.48 * windRamp + dekBoost, 1.25, 1.95);

    if (isInnerOrAlpineValley) {
      const elevRamp = clamp((ctx.targetElevationM - 350) / 2300, 0.1, 1.0);
      const orogCoolC = -clamp(
        0.45 + 1.55 * (0.6 * elevRamp + 0.4 * windRamp),
        0.45,
        2.1
      );
      const snowLineDeltaM = -Math.round(
        clamp(120 + 200 * (0.55 * elevRamp + 0.45 * windRamp), 120, 320)
      );
      const isHighAlpine =
        ctx.subBasinId === "ovit_kackar_avalanche_alpine" ||
        ctx.targetElevationM >= 1750;

      return {
        tempDeltaC: Number(orogCoolC.toFixed(3)),
        dewPointDeltaC: Number(clamp(0.2 + 0.55 * windRamp, 0.2, 0.8).toFixed(3)),
        rhDeltaPct: Number(clamp(5 + 10 * windRamp, 5, 15).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.1 + 0.2 * windRamp, 1.1, 1.3).toFixed(3)),
        windGustMultiplier: Number(clamp(1.18 + 0.26 * windRamp, 1.18, 1.44).toFixed(3)),
        snowLineDeltaM,
        regimeTag: isHighAlpine
          ? "RIZE_OVIT_KACKAR_OROGRAPHIC_BLIZZARD"
          : "RIZE_FIRTINA_AYDER_OROGRAPHIC_SNOW"
      };
    }

    const winterDekSnow =
      dekDeltaT >= 13.8 &&
      (ctx.temp2mC <= 4.5 || (ctx.temp850C !== null && ctx.temp850C <= -4.5));

    return {
      tempDeltaC: Number((-clamp(0.2 + 0.55 * windRamp, 0.2, 0.8)).toFixed(3)),
      dewPointDeltaC: Number(clamp(0.25 + 0.65 * windRamp, 0.25, 0.9).toFixed(3)),
      rhDeltaPct: Number(clamp(4 + 9 * windRamp, 4, 14).toFixed(2)),
      precipMultiplier: Number(precipMultiplier.toFixed(3)),
      windSpeedMultiplier: Number(clamp(1.06 + 0.16 * windRamp, 1.06, 1.22).toFixed(3)),
      windGustMultiplier: Number(clamp(1.12 + 0.22 * windRamp, 1.12, 1.34).toFixed(3)),
      ...(winterDekSnow ? { snowLineDeltaM: -150 } : {}),
      regimeTag:
        dekDeltaT >= 13.8
          ? "RIZE_KACKAR_DEK_DELUGE"
          : "RIZE_KACKAR_MAX_OROGRAPHIC_CONVERGENCE"
    };
  }

  // 2) Güneyli (`150°–235°`) Kaçkar Aşımı: Rize–Pazar–Çayeli Kıyısında Şiddetli Kuru Karadeniz Föhnü
  const isSoutherlyKackarFoehn =
    isSectorMatch(synopticDirDeg, { fromDeg: 150, toDeg: 235 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 150, toDeg: 235 });

  if (isSoutherlyKackarFoehn && (effWindKmh >= 16 || ctx.wind10mSpeedKmh >= 12)) {
    const windRamp = clamp((effWindKmh - 16) / 42, 0.12, 1.0);

    if (ctx.targetElevationM <= 850) {
      const descentFactor = clamp((1000 - ctx.targetElevationM) / 960, 0.35, 1.0);
      const foehnWarmC = clamp(2.0 + 4.0 * windRamp * descentFactor, 2.0, 6.0);
      const rhDropPct = -clamp(15 + 20 * windRamp * descentFactor, 15, 35);
      const dewDropC = -clamp(1.8 + 3.6 * windRamp * descentFactor, 1.8, 5.4);
      const precipMultiplier = clamp(0.55 - 0.25 * windRamp * descentFactor, 0.3, 0.55);

      return {
        tempDeltaC: Number(foehnWarmC.toFixed(3)),
        dewPointDeltaC: Number(dewDropC.toFixed(3)),
        rhDeltaPct: Number(rhDropPct.toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.15 + 0.23 * windRamp, 1.15, 1.38).toFixed(3)),
        windGustMultiplier: Number(clamp(1.24 + 0.3 * windRamp, 1.24, 1.54).toFixed(3)),
        snowLineDeltaM: 250,
        regimeTag: "RIZE_KACKAR_LEE_FOEHN"
      };
    }

    if (ctx.targetElevationM <= 1650) {
      return {
        tempDeltaC: Number(clamp(1.2 + 2.0 * windRamp, 1.2, 3.2).toFixed(3)),
        rhDeltaPct: Number((-clamp(10 + 14 * windRamp, 10, 24)).toFixed(2)),
        precipMultiplier: Number(clamp(0.65 - 0.2 * windRamp, 0.45, 0.65).toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.14 + 0.2 * windRamp, 1.14, 1.34).toFixed(3)),
        windGustMultiplier: Number(clamp(1.22 + 0.26 * windRamp, 1.22, 1.48).toFixed(3)),
        snowLineDeltaM: 160,
        regimeTag: "RIZE_FIRTINA_UPPER_FOEHN"
      };
    }

    return {
      windSpeedMultiplier: Number(clamp(1.18 + 0.24 * windRamp, 1.18, 1.42).toFixed(3)),
      windGustMultiplier: Number(clamp(1.28 + 0.28 * windRamp, 1.28, 1.56).toFixed(3)),
      regimeTag: "RIZE_OVIT_CREST_SOUTH_GALE"
    };
  }

  return null;
}

const RAW_PROVINCE_SPEC_TR_53: ProvinceSpec = {
  provinceCode: "TR-53",
  plateCode: 53,
  slug: "rize",
  nameTr: "Rize",
  region: "BLACK_SEA_EAST",
  climateRegion: "KARADENIZ",
  calibrationTier: "TIER_A_WMO",
  donorCluster: "EAST_BLACK_SEA_STEEP_OROG",
  icaoWhitelist: TR_53_BESPOKE_META.allowedMetarIcaos,
  domainBounds: {
    minLat: 40.5185,
    maxLat: 41.3235,
    minLon: 40.3298,
    maxLon: 41.3757
  },
  primaryCenter: {
    mgmMerkezId: 95301,
    mgmIstNo: 17040,
    mgmSaatlikIstNo: 17040,
    mgmGunlukIstNo: 95301,
    wmoId: "17040",
    lat: 41.04,
    lon: 40.5013,
    demVerifiedElevationM: 3,
    subBasinId: "rize_cayeli_pazar_ardesen_coast",
    urbanFraction: 0.62,
    monthlyTmaxNormalsC: CLIM_TR_53.tmaxC,
    monthlyTminNormalsC: CLIM_TR_53.tminC
  },
  curatedSubLocations: [
    {
      id: "tr-53-cayeli",
      name: "Çayeli Kıyı",
      role: "coast",
      lat: 41.0603,
      lon: 40.7417,
      elevationM: 54
    },
    {
      id: "tr-53-ardesen",
      name: "Ardeşen – Pazar (LTFO Kıyı Hattı)",
      role: "coast",
      lat: 41.1921,
      lon: 40.9912,
      elevationM: 7
    },
    {
      id: "tr-53-camlihemsin",
      name: "Çamlıhemşin (Fırtına Vadisi)",
      role: "plain",
      lat: 41.0125,
      lon: 40.9942,
      elevationM: 390
    },
    {
      id: "tr-53-ikizdere",
      name: "İkizdere Kanyon Vadisi",
      role: "foothill",
      lat: 40.7788,
      lon: 40.5591,
      elevationM: 522
    },
    {
      id: "tr-53-ayder",
      name: "Ayder Yaylası (1.350m)",
      role: "foothill",
      lat: 40.9518,
      lon: 41.1103,
      elevationM: 1354
    },
    {
      id: "tr-53-ovit-zirve",
      name: "Ovit Geçidi / Kaçkar Çığ-Kar Kuşağı",
      role: "summit",
      lat: 40.6244,
      lon: 40.7812,
      elevationM: 2640
    }
  ],
  subBasins: [
    {
      id: "rize_cayeli_pazar_ardesen_coast",
      labelTr: "İyidere – Derepazarı – Rize Merkez – Çayeli – Pazar (LTFO) – Ardeşen – Fındıklı Aşırı Yağış Kıyısı",
      polygonOrBbox: { minLat: 40.995, maxLat: 41.3235, minLon: 40.33, maxLon: 41.35 },
      elevationRangeM: [0, 95],
      defaultZone: "coastal_marine",
      defaultUrbanFraction: 0.56
    },
    {
      id: "guneysu_kalkandere_hemsin_foothill",
      labelTr: "Güneysu – Kalkandere – Hemşin Dik Çay Bahçesi Yamaç Kuşağı (110–650m)",
      polygonOrBbox: { minLat: 40.88, maxLat: 41.1, minLon: 40.38, maxLon: 40.94 },
      elevationRangeM: [110, 650],
      defaultZone: "urban_foothill",
      defaultUrbanFraction: 0.28
    },
    {
      id: "ikizdere_firtina_ayder_valleys",
      labelTr: "İkizdere & Fırtına Vadileri (Çamlıhemşin) – Ayder Yaylası (1.350m) Orografik Oluk Kuşağı",
      polygonOrBbox: { minLat: 40.72, maxLat: 41.04, minLon: 40.48, maxLon: 41.25 },
      elevationRangeM: [350, 1750],
      defaultZone: "mountain_slope",
      defaultUrbanFraction: 0.1
    },
    {
      id: "ovit_kackar_avalanche_alpine",
      labelTr: "Ovit Geçidi (2.640m) – Verçenik – Kaçkar Zirve (3.937m) Alpin Kar & Çığ Duvarı",
      polygonOrBbox: { minLat: 40.52, maxLat: 40.94, minLon: 40.52, maxLon: 41.37 },
      elevationRangeM: [1750, 3937],
      defaultZone: "alpine_summit",
      defaultUrbanFraction: 0.01
    }
  ],
  barrierCouplingMatrix: {
    rize_cayeli_pazar_ardesen_coast: {
      rize_cayeli_pazar_ardesen_coast: 1.0,
      guneysu_kalkandere_hemsin_foothill: 0.84,
      ikizdere_firtina_ayder_valleys: 0.52,
      ovit_kackar_avalanche_alpine: 0.24
    },
    guneysu_kalkandere_hemsin_foothill: {
      rize_cayeli_pazar_ardesen_coast: 0.84,
      guneysu_kalkandere_hemsin_foothill: 1.0,
      ikizdere_firtina_ayder_valleys: 0.72,
      ovit_kackar_avalanche_alpine: 0.38
    },
    ikizdere_firtina_ayder_valleys: {
      rize_cayeli_pazar_ardesen_coast: 0.52,
      guneysu_kalkandere_hemsin_foothill: 0.72,
      ikizdere_firtina_ayder_valleys: 1.0,
      ovit_kackar_avalanche_alpine: 0.68
    },
    ovit_kackar_avalanche_alpine: {
      rize_cayeli_pazar_ardesen_coast: 0.24,
      guneysu_kalkandere_hemsin_foothill: 0.38,
      ikizdere_firtina_ayder_valleys: 0.68,
      ovit_kackar_avalanche_alpine: 1.0
    }
  },
  stationOverrides: {
    "17040": {
      stationId: 17040,
      nameTr: "Rize Merkez WMO (Sahil)",
      lat: 41.04,
      lon: 40.5013,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17040],
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.62,
      coldPoolSusceptibility: 0.08,
      verticalStratumRole: "coastal_or_gap"
    },
    LTFO: {
      stationId: "LTFO",
      nameTr: "Rize-Artvin Havalimanı METAR (Pazar Deniz Dolgusu LTFO)",
      lat: 41.168,
      lon: 40.892,
      demElevationM: 5,
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.25,
      coldPoolSusceptibility: 0.06,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    ICAO_LTFO: {
      stationId: "ICAO_LTFO",
      nameTr: "Rize-Artvin Havalimanı METAR (LTFO)",
      lat: 41.168,
      lon: 40.892,
      demElevationM: 5,
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.25,
      coldPoolSusceptibility: 0.06,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17628": {
      stationId: 17628,
      nameTr: "Pazar",
      lat: 41.168,
      lon: 40.892,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17628],
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.44,
      coldPoolSusceptibility: 0.1,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17781": {
      stationId: 17781,
      nameTr: "Çayeli",
      lat: 41.0603,
      lon: 40.7417,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17781],
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.5,
      coldPoolSusceptibility: 0.1,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "19243": {
      stationId: 19243,
      nameTr: "Ardeşen Kıyı",
      lat: 41.1921,
      lon: 40.9912,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19243],
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.42,
      coldPoolSusceptibility: 0.08,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18567": {
      stationId: 18567,
      nameTr: "Fındıklı Kıyı Yamacı",
      lat: 41.266,
      lon: 41.148,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18567],
      subBasinId: "rize_cayeli_pazar_ardesen_coast",
      urbanFraction: 0.34,
      coldPoolSusceptibility: 0.12,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17800": {
      stationId: 17800,
      nameTr: "Güneysu Yamaç",
      lat: 40.9898,
      lon: 40.6083,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17800],
      subBasinId: "guneysu_kalkandere_hemsin_foothill",
      urbanFraction: 0.34,
      coldPoolSusceptibility: 0.22,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "17761": {
      stationId: 17761,
      nameTr: "Kalkandere Yamaç",
      lat: 40.9278,
      lon: 40.44,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17761],
      subBasinId: "guneysu_kalkandere_hemsin_foothill",
      urbanFraction: 0.28,
      coldPoolSusceptibility: 0.26,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "17769": {
      stationId: 17769,
      nameTr: "Hemşin Çay Yamaç Vadisi",
      lat: 41.0503,
      lon: 40.8992,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17769],
      subBasinId: "guneysu_kalkandere_hemsin_foothill",
      urbanFraction: 0.2,
      coldPoolSusceptibility: 0.3,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "17765": {
      stationId: 17765,
      nameTr: "Çamlıhemşin (Fırtına Vadisi)",
      lat: 41.0125,
      lon: 40.9942,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17765],
      subBasinId: "ikizdere_firtina_ayder_valleys",
      urbanFraction: 0.16,
      coldPoolSusceptibility: 0.42,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "19334": {
      stationId: 19334,
      nameTr: "İkizdere Vadisi",
      lat: 40.7788,
      lon: 40.5591,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19334],
      subBasinId: "ikizdere_firtina_ayder_valleys",
      urbanFraction: 0.18,
      coldPoolSusceptibility: 0.48,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "17713": {
      stationId: 17713,
      nameTr: "Ayder Yaylası (1.350m)",
      lat: 40.9518,
      lon: 41.1103,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17713],
      subBasinId: "ikizdere_firtina_ayder_valleys",
      urbanFraction: 0.06,
      coldPoolSusceptibility: 0.36,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    },
    "18963": {
      stationId: 18963,
      nameTr: "Ovit Dağı Geçidi / Zirve (2.640–2.687m)",
      lat: 40.6244,
      lon: 40.7812,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18963],
      subBasinId: "ovit_kackar_avalanche_alpine",
      urbanFraction: 0.0,
      coldPoolSusceptibility: 0.14,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    },
    "19058": {
      stationId: 19058,
      nameTr: "Kaçkar Dağı / Kavrun Alpin İstasyonu",
      lat: 40.8463,
      lon: 41.1377,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19058],
      subBasinId: "ovit_kackar_avalanche_alpine",
      urbanFraction: 0.0,
      coldPoolSusceptibility: 0.12,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    }
  },
  verticalProfileSpec: {
    piecewiseKnotsM: [
      HYPSO_TR_53.bands[0].elevationM,
      HYPSO_TR_53.bands[1].elevationM,
      HYPSO_TR_53.bands[2].elevationM,
      HYPSO_TR_53.bands[3].elevationM
    ],
    maxPhysicalPeakM: HYPSO_TR_53.maxPhysicalPeakM,
    snowElevationBands: HYPSO_TR_53.bands
  },
  waterBodies: [
    {
      id: "east_black_sea_rize_warm_pool",
      labelTr: "Doğu Karadeniz (Rize – Pazar – Fındıklı Sıcak Havuz & DEK Kaynağı)",
      kind: "open_sea",
      mgmMarineStationIds: [17040, 17466, 17628],
      sampleCoord: { lat: 41.22, lon: 40.58 },
      useOpenMeteoMarineApi: true,
      surfaceElevationM: 0,
      freezingPointC: -1.0,
      monthlyWaterTempNormalsC: MONTHLY_EAST_BLACK_SEA_SST_TR_53,
      subBasinInfluenceWeights: {
        rize_cayeli_pazar_ardesen_coast: 0.99,
        guneysu_kalkandere_hemsin_foothill: 0.86,
        ikizdere_firtina_ayder_valleys: 0.62,
        ovit_kackar_avalanche_alpine: 0.45
      },
      onshoreWindSectorDeg: { fromDeg: 310, toDeg: 30 },
      effectiveFetchKm: 620,
      convectiveInstabilityUpperHpa: 850,
      dekWatchDeltaTC: 11.0,
      dekHeavyDeltaTC: 13.8,
      seaBreezeSpec: {
        activeMonths: [5, 9],
        sectorDeg: { fromDeg: 315, toDeg: 20 },
        maxInlandPenetrationKm: 18,
        maxCoolingAmplitudeC: 3.4
      }
    }
  ],
  directionalBarriers: [
    {
      id: "kackar_north_wall_max_orographic_convergence",
      labelTr: "Kaçkar Dağları (3.937m) Kuzey Dik Duvarı — Maksimum Orografik Yağış/DEK & Güneyli +8..+11°C Fön",
      effectiveBarrierHeightM: 3937,
      crestPressureHpa: 700,
      applicableSubBasins: [
        "rize_cayeli_pazar_ardesen_coast",
        "guneysu_kalkandere_hemsin_foothill",
        "ikizdere_firtina_ayder_valleys"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 150, toDeg: 220 },
        minCrossCrestSpeedMs: 7.0,
        minFroudeNumber: 0.78,
        sourcePlateauElevationM: 1950,
        maxTargetElevationM: 420,
        maxWarmingCapC: 10.5,
        subCloudVirgaFactor: 0.68,
        wetCutoffMmHr: 0.25
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 310, toDeg: 30 },
        minOnshoreOrUpslopeSpeedMs: 4.0,
        coastalFrictionalConvergenceBoost: 0.34,
        maxPrecipMultiplierCap: 1.85
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 155, toDeg: 215 },
        precipAttenuationFactor: 0.28
      }
    },
    {
      id: "ovit_ayder_kackar_avalanche_crest",
      labelTr: "Ayder (1.350m) – Ovit (2.640m) – Kaçkar (3.937m) Çığ ve Tipi Zirve Duvarı",
      effectiveBarrierHeightM: 3400,
      crestPressureHpa: 700,
      applicableSubBasins: ["ovit_kackar_avalanche_alpine"],
      foehnSpec: {
        enabled: false,
        windFromSectorDeg: { fromDeg: 150, toDeg: 220 },
        minCrossCrestSpeedMs: 99,
        minFroudeNumber: 99,
        sourcePlateauElevationM: 0,
        maxTargetElevationM: 0,
        maxWarmingCapC: 0,
        subCloudVirgaFactor: 0,
        wetCutoffMmHr: 0
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 305, toDeg: 35 },
        minOnshoreOrUpslopeSpeedMs: 4.5,
        coastalFrictionalConvergenceBoost: 0.24,
        maxPrecipMultiplierCap: 1.78
      }
    }
  ],
  venturiCorridors: [
    {
      id: "ikizdere_ovit_foehn_chute",
      labelTr: "Ovit Geçidi – İkizdere – Rize Merkez Fön İniş Oluğu",
      centerCoord: { lat: 40.82, lon: 40.58 },
      influenceRadiusKm: 20,
      channelAxisFromDeg: 175,
      bidirectional: true,
      sectorHalfWidthDeg: 30,
      speedMultiplier: 1.38,
      gustMultiplier: 1.54,
      suppressesNocturnalInversion: true
    },
    {
      id: "firtina_valley_ayder_chute",
      labelTr: "Fırtına Vadisi (Ardeşen – Çamlıhemşin – Ayder) Orografik/Fön Kanalı",
      centerCoord: { lat: 41.05, lon: 41.02 },
      influenceRadiusKm: 18,
      channelAxisFromDeg: 165,
      bidirectional: true,
      sectorHalfWidthDeg: 28,
      speedMultiplier: 1.32,
      gustMultiplier: 1.48,
      suppressesNocturnalInversion: true
    }
  ],
  inversionAndWedgeSpec: {
    basinFloorElevationM: 10,
    coldPoolMaxDepthM: 120,
    topographicEnclosureIndex: 0.36,
    deltaPressureTopHpa: 18,
    snowAlbedoFeedback: {
      snowDepthTriggerCm: 5,
      maxExtraRadiativeCoolingC: 2.8
    },
    persistentStratusLock: {
      enabled: true,
      daytimeSolarDampingFactor: 0.36
    }
  },
  aridAndSevereDrivers: {
    dustTransportSusceptibility: 0.24,
    invertedVDryMicroburstSusceptibility: 0.22,
    coastalWaterspoutSusceptibility: 0.9
  },
  stencil9Points: [
    {
      key: "target_rize_merkez_inland",
      labelTr: "Rize Merkez (Kıyı/Dağdibi 35m — WMO 17040)",
      lat: 41.0255,
      lon: 40.5177,
      elevationM: 35,
      role: "target"
    },
    {
      key: "marine_rize_nw_fetch",
      labelTr: "Rize Kuzeybatı Karadeniz Açığı (620 km Karayel/DEK Fetch)",
      lat: 41.32,
      lon: 40.35,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "marine_pazar_north_fetch",
      labelTr: "Pazar – Ardeşen Kuzey Açık Deniz (Yıldız/DEK Kaynağı)",
      lat: 41.38,
      lon: 40.92,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "corridor_pazar_ltfo",
      labelTr: "Pazar / Rize-Artvin Havalimanı Kıyı Hattı (LTFO)",
      lat: 41.168,
      lon: 40.892,
      elevationM: 18,
      role: "corridor"
    },
    {
      key: "corridor_ikizdere_chute",
      labelTr: "İkizdere Kanyon Oluğu (522m)",
      lat: 40.7788,
      lon: 40.5591,
      elevationM: 522,
      role: "corridor"
    },
    {
      key: "orographic_ayder_plateau",
      labelTr: "Ayder Yaylası Kar Kuşağı (1.354m)",
      lat: 40.9518,
      lon: 41.1103,
      elevationM: 1354,
      role: "orographic_wall"
    },
    {
      key: "orographic_kackar_kavrun_wall",
      labelTr: "Kaçkar Dağları Kuzey Sırtı / Kavrun (3.400–3.937m)",
      lat: 40.858,
      lon: 41.125,
      elevationM: 3450,
      role: "orographic_wall"
    },
    {
      key: "foehn_ovit_pass_crest",
      labelTr: "Ovit Geçidi Zirve Eşiği (2.640m — Güneyli Fön Aşım Kapısı)",
      lat: 40.6244,
      lon: 40.7812,
      elevationM: 2640,
      role: "foehn_windward"
    },
    {
      key: "lee_findikli_east_coast",
      labelTr: "Fındıklı Doğu Kıyı Geçişi (190m)",
      lat: 41.2703,
      lon: 41.1556,
      elevationM: 190,
      role: "lee_shadow"
    }
  ],
  qcAndMosBounds: {
    minPlausibleTempC: -22.0,
    maxPlausibleTempC: 41.5,
    minPlausibleMslpHpa: 980,
    maxPlausibleMslpHpa: 1044,
    kalmanTempBiasCapC: 6.5
  },
  urbanHeatIsland: Object.freeze({
    maxNocturnalUhiC: 2.1,
    referenceUrbanFraction: 0.62,
    coldBasinAirportIcaos: TR_53_BESPOKE_META.allowedMetarIcaos
  }),
  customColumnPhysicsHook: evaluateRizeCustomColumnPhysics
};

export const SPEC_TR_53: ProvinceSpec = Object.freeze<ProvinceSpec>(RAW_PROVINCE_SPEC_TR_53);
export const PROVINCE_SPEC_TR_53: ProvinceSpec = SPEC_TR_53;

/**
 * Rize Kaçkar duvarının (`3.937 m`) iki uç sinoptik rejimini `PROVINCE_SPEC_TR_53` üzerinden hesaplar:
 *  - Karayel/Yıldız (`310°–30°`) + sıcak deniz DEK (`SST - T700 >= 22°C` veya `SST - T850 >= 13.8°C`):
 *    Fiziksel tavanlı (`<= 1.85x`) şiddetli orografik sağanak + Ayder (`1.350m`) / Ovit (`2.640m`) yoğun kar.
 *  - Güneyli (`150°–220°`) kuvvetli üst seviye akışı: Ovit–İkizdere oluğundan inen `+8..+10.5°C` Kaçkar fön patlaması!
 */
export function evaluateRizeKackarExtremeRegime(params: {
  windFromDirDeg: number;
  windSpeedMs: number;
  basePrecipMmHr: number;
  coastalBaseTempC: number;
  temp850C: number;
  sstC: number;
}): {
  coastalPrecipMultiplier: number;
  coastalAdjustedPrecipMmHr: number;
  foehnWarmingC: number;
  coastalAdjustedTempC: number;
  dekHeavyActive: boolean;
  ayder1350mSnowPhase: boolean;
  ovit2640mSnowPhase: boolean;
} {
  const wall = PROVINCE_SPEC_TR_53.directionalBarriers[0];
  const sea = PROVINCE_SPEC_TR_53.waterBodies[0];

  let coastalPrecipMultiplier = 1.0;
  let foehnWarmingC = 0;

  const isUpslope =
    wall.upslopeSpec.enabled &&
    isSectorMatch(params.windFromDirDeg, wall.upslopeSpec.windFromSectorDeg) &&
    params.windSpeedMs >= wall.upslopeSpec.minOnshoreOrUpslopeSpeedMs;

  const deltaSst850C = params.sstC - params.temp850C;
  const dekHeavyActive = isUpslope && deltaSst850C >= sea.dekHeavyDeltaTC;

  if (isUpslope) {
    const speedRamp = Math.min(
      1,
      (params.windSpeedMs - wall.upslopeSpec.minOnshoreOrUpslopeSpeedMs) / 10.0 +
        wall.upslopeSpec.coastalFrictionalConvergenceBoost +
        (dekHeavyActive ? 0.25 : 0)
    );
    const cap = wall.upslopeSpec.maxPrecipMultiplierCap;
    coastalPrecipMultiplier = Math.min(cap, 1 + (cap - 1) * speedRamp);
  } else if (
    wall.foehnSpec.enabled &&
    isSectorMatch(params.windFromDirDeg, wall.foehnSpec.windFromSectorDeg) &&
    params.windSpeedMs >= wall.foehnSpec.minCrossCrestSpeedMs
  ) {
    const foehnRamp = Math.min(
      1,
      0.76 + (params.windSpeedMs - wall.foehnSpec.minCrossCrestSpeedMs) / 18.0
    );
    foehnWarmingC = wall.foehnSpec.maxWarmingCapC * foehnRamp;
    coastalPrecipMultiplier = wall.rainShadowSpec
      ? wall.rainShadowSpec.precipAttenuationFactor
      : 0.3;
  }

  const ayderTempC = params.temp850C + ((1500 - 1350) / 1000) * 5.8;
  const ovitTempC = params.temp850C - ((2640 - 1500) / 1000) * 5.8;

  return {
    coastalPrecipMultiplier,
    coastalAdjustedPrecipMmHr: params.basePrecipMmHr * coastalPrecipMultiplier,
    foehnWarmingC,
    coastalAdjustedTempC: params.coastalBaseTempC + foehnWarmingC,
    dekHeavyActive,
    ayder1350mSnowPhase: ayderTempC <= 1.0 && params.basePrecipMmHr > 0,
    ovit2640mSnowPhase: ovitTempC <= 1.0 && params.basePrecipMmHr > 0
  };
}

export default PROVINCE_SPEC_TR_53;
