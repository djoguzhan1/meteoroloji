import { TR81_CLIMATOLOGY_1991_2020 } from "../climatology-1991-2020";
import { TR81_HYPSOMETRIC_PROFILES } from "../hypsometric-bands-tr81";
import { MGM_STATION_DEM_BY_ISTNO } from "../mgm-dem-repair";
import type {
  ProvinceCustomColumnPhysicsAdjustment,
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../types";

const CLIM_TR_08 = TR81_CLIMATOLOGY_1991_2020["TR-08"];
const HYPSO_TR_08 = TR81_HYPSOMETRIC_PROFILES["TR-08"];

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
 * ATMOS v5.0 — Wave 3B/3C (REG-12) Bespoke Microclimate Spec: TR-08 Artvin
 *
 * Fiziksel ve Sinoptik Kilitler:
 *  1. Türkiye'nin En Sert Topografik Üçlüsü:
 *     - Kıyı Aşırı Yağış Kuşağı (Kemalpaşa – Hopa – Arhavi + Borçka alt boğazı): >2.200 mm/yıl,
 *       Doğu Karadeniz sıcak döngüsü (Batumi Gyre) DEK kararsızlığı ve dik Cankurtaran/Lazistan upslope.
 *     - Orta/İç Çoruh Yamacı ve Kanyon Gölgesi: Artvin Merkez (WMO 17045, ~613–628 m dik yamaç) ve
 *       Yusufeli (~600–788 m derin kanyon tabanı, zeytin/nar yetişen mikro-Akdeniz yağış gölgesi!).
 *     - Şavşat – Mersivan (Atabarı Kayak 1.646 m) – Karçal (3.428 m) & Kaçkar Doğu (3.932 m) Alpin Kar Kuşağı.
 *  2. Keskin Kıyı–İç Havza Bariyer Duvarı: Kıyı (`hopa_arhavi_kemalpasa_coast`) ile iç Çoruh / Alpin
 *     alt-havzaları arasındaki tüm `barrierCouplingMatrix` katsayıları `<= 0.15` ile mühürlenmiştir.
 *  3. METAR Güvenlik Duvarı: `icaoWhitelist: []` — Gürcistan Batum (`UGSB`) ve komşu Rize-Artvin
 *     (`LTFO`, pisti Pazar/Rize `TR-53` sınırlarında) istasyonları %100 blokelidir.
 */
export const TR_08_BESPOKE_META = Object.freeze({
  wmoStationId: "17045",
  centerSlopeElevationRangeM: Object.freeze([613, 628] as const),
  yusufeliCanyonFloorM: 600,
  karcalAlpinePeakM: 3428,
  maxCoastToCoruhCoupling: 0.15,
  allowedMetarIcaos: Object.freeze([] as const),
  forbiddenForeignAndNeighborIcaos: Object.freeze(["UGSB", "UGKO", "LTFO", "LTCG", "LTCF"] as const)
});

const MONTHLY_EAST_BLACK_SEA_SST_TR_08: readonly [
  number, number, number, number, number, number,
  number, number, number, number, number, number
] = [10.4, 9.4, 9.8, 12.1, 16.4, 21.6, 25.2, 26.4, 24.1, 20.2, 15.8, 12.4];

/**
 * Canlı kolon fiziği kancası (`SPEC_TR_08.customColumnPhysicsHook`):
 *  - Hopa–Arhavi–Kemalpaşa amfitiyatrosunda kuzeybatılı/kuzeyli (`280°–35°`) nemli Karadeniz akışında
 *    hiper-orografik yağış artışı (`precipMultiplier: 1.25..1.85`)
 *  - Yusufeli–Ardanuç derin Çoruh mikro-Akdeniz kanyonunda dramatik yağış gölgesi (`precipMultiplier: 0.35..0.60`)
 *    ve kuru adyabatik Föhn ısınması
 *  - Artvin Merkez (`613 m` Çoruh yamacı) ara yarı-gölge rejimi (`precipMultiplier: 0.64..0.82`)
 *  - Şavşat / Karçal / Mersivan (`1.100–3.932 m`) alpin kuşağında kar sınırı düşüşü (`snowLineDeltaM: -150..-320 m`)
 */
export function evaluateArtvinCustomColumnPhysics(
  ctx: ProvinceCustomColumnPhysicsContext
): ProvinceCustomColumnPhysicsAdjustment | null {
  const w850Safe = Number.isFinite(ctx.wind850SpeedKmh) ? ctx.wind850SpeedKmh : 0;
  const w10Safe = Number.isFinite(ctx.wind10mSpeedKmh) ? ctx.wind10mSpeedKmh : 0;
  const synopticDirDeg = w850Safe >= 8 ? ctx.wind850DirDeg : ctx.wind10mDirDeg;
  const effWindKmh = Math.max(w850Safe, w10Safe * 1.35);
  const monthIdx = clamp(Math.round(ctx.month) - 1, 0, 11);
  const sstC = ctx.seaOrLakeTempC ?? MONTHLY_EAST_BLACK_SEA_SST_TR_08[monthIdx];

  const isHopaArhaviCoast =
    ctx.subBasinId === "hopa_arhavi_kemalpasa_coast" ||
    (!ctx.subBasinId &&
      (ctx.isCoastal ||
        (ctx.targetLat >= 41.26 && ctx.targetLon <= 41.56 && ctx.targetElevationM <= 450)));

  const isBorckaLowerGorge =
    ctx.subBasinId === "borcka_murgul_lower_coruh_gate" ||
    (!ctx.subBasinId &&
      !isHopaArhaviCoast &&
      ctx.targetLat >= 41.2 &&
      ctx.targetLon > 41.48 &&
      ctx.targetLon <= 41.78 &&
      ctx.targetElevationM <= 880);

  const isDeepCoruhMicroMedCanyon =
    ctx.subBasinId === "yusufeli_inner_coruh_micro_med" ||
    (ctx.subBasinId === "artvin_merkez_coruh_slope" &&
      ctx.targetLon >= 41.98 &&
      ctx.targetElevationM <= 650) ||
    (!ctx.subBasinId && ctx.targetLat < 41.02 && ctx.targetElevationM <= 1250);

  const isSavsatKarcalAlpine =
    ctx.subBasinId === "savsat_karcal_mersivan_alpine" ||
    (!ctx.subBasinId && !isDeepCoruhMicroMedCanyon && ctx.targetElevationM >= 1100);

  // 1) Karadeniz Kuzeybatılı / Kuzeyli (`280°–35°`) Nemli Denizel Akış
  const isBlackSeaOnshore =
    isSectorMatch(synopticDirDeg, { fromDeg: 280, toDeg: 35 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 285, toDeg: 25 });

  if (isBlackSeaOnshore && effWindKmh >= 13) {
    const windRamp = clamp((effWindKmh - 13) / 42, 0.14, 1.0);
    const dekDeltaT = ctx.temp850C !== null ? Math.max(0, sstC - ctx.temp850C) : 10.5;
    const dekBoost = dekDeltaT >= 14.0 ? 0.22 : dekDeltaT >= 11.2 ? 0.12 : 0.0;

    if (isHopaArhaviCoast) {
      const precipMultiplier = clamp(1.25 + 0.42 * windRamp + dekBoost, 1.25, 1.85);
      const winterDekSnow =
        dekDeltaT >= 13.8 &&
        (ctx.temp2mC <= 4.5 || (ctx.temp850C !== null && ctx.temp850C <= -4.5));

      return {
        tempDeltaC: Number((-clamp(0.2 + 0.55 * windRamp, 0.2, 0.8)).toFixed(3)),
        dewPointDeltaC: Number(clamp(0.3 + 0.7 * windRamp, 0.3, 1.0).toFixed(3)),
        rhDeltaPct: Number(clamp(4 + 9 * windRamp, 4, 14).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.06 + 0.16 * windRamp, 1.06, 1.22).toFixed(3)),
        windGustMultiplier: Number(clamp(1.12 + 0.22 * windRamp, 1.12, 1.34).toFixed(3)),
        ...(winterDekSnow ? { snowLineDeltaM: -160 } : {}),
        regimeTag: "ARTVIN_HOPA_ARHAVI_HYPER_OROGRAPHIC"
      };
    }

    if (isBorckaLowerGorge) {
      const precipMultiplier = clamp(1.08 + 0.24 * windRamp + 0.5 * dekBoost, 1.08, 1.38);
      const isCool =
        ctx.temp2mC <= 5.5 || (ctx.temp850C !== null && ctx.temp850C <= 0.5);

      return {
        tempDeltaC: Number((-clamp(0.3 + 0.5 * windRamp, 0.3, 0.85)).toFixed(3)),
        rhDeltaPct: Number(clamp(3 + 6 * windRamp, 3, 9).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        ...(isCool ? { snowLineDeltaM: -120 } : {}),
        regimeTag: "ARTVIN_BORCKA_LOWER_CORUH_SPILLOVER"
      };
    }

    if (isDeepCoruhMicroMedCanyon) {
      const precipMultiplier = clamp(0.58 - 0.23 * windRamp, 0.35, 0.6);
      const foehnWarmC = clamp(1.1 + 2.4 * windRamp, 1.1, 3.5);
      const rhDropPct = -clamp(10 + 16 * windRamp, 10, 26);
      const dewDropC = -clamp(1.0 + 2.1 * windRamp, 1.0, 3.1);

      return {
        tempDeltaC: Number(foehnWarmC.toFixed(3)),
        dewPointDeltaC: Number(dewDropC.toFixed(3)),
        rhDeltaPct: Number(rhDropPct.toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        snowLineDeltaM: 180,
        regimeTag: "ARTVIN_YUSUFELI_CORUH_RAIN_SHADOW_FOEHN"
      };
    }

    if (isSavsatKarcalAlpine) {
      const elevFactor = clamp((ctx.targetElevationM - 1050) / 1800, 0.2, 1.0);
      const precipMultiplier = clamp(1.12 + 0.32 * windRamp * elevFactor, 1.12, 1.46);
      const alpineCoolC = -clamp(
        0.6 + 1.3 * elevFactor * (0.5 + 0.5 * windRamp),
        0.6,
        1.95
      );
      const snowLineDeltaM = -Math.round(
        clamp(150 + 170 * elevFactor * (0.4 + 0.6 * windRamp), 150, 320)
      );

      return {
        tempDeltaC: Number(alpineCoolC.toFixed(3)),
        rhDeltaPct: Number(clamp(4 + 8 * windRamp, 4, 12).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        snowLineDeltaM,
        regimeTag: "ARTVIN_KARCAL_SAVSAT_ALPINE_SNOW"
      };
    }

    // Artvin Merkez (613 m Çoruh yamacı): Cankurtaran gerisinde yarı-gölge (Hopa > Artvin Merkez > Yusufeli)
    return {
      tempDeltaC: Number(clamp(0.3 + 0.8 * windRamp, 0.3, 1.1).toFixed(3)),
      rhDeltaPct: Number((-clamp(4 + 7 * windRamp, 4, 11)).toFixed(2)),
      precipMultiplier: Number(clamp(0.8 - 0.16 * windRamp, 0.64, 0.82).toFixed(3)),
      regimeTag: "ARTVIN_MERKEZ_SLOPE_SEMI_SHADOW"
    };
  }

  // 2) Güneyli (`145°–220°`) Cankurtaran Kıyı Föhnü & Çoruh Kanyon Kanalizasyonu
  const isSoutherlyFoehn =
    isSectorMatch(synopticDirDeg, { fromDeg: 145, toDeg: 220 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 150, toDeg: 215 });

  if (isSoutherlyFoehn && effWindKmh >= 18) {
    const windRamp = clamp((effWindKmh - 18) / 38, 0.2, 1.0);

    if ((isHopaArhaviCoast || isBorckaLowerGorge) && ctx.targetElevationM <= 450) {
      const descentFactor = clamp((480 - ctx.targetElevationM) / 450, 0.35, 1.0);
      const foehnWarmC = clamp(1.8 + 3.6 * windRamp * descentFactor, 1.8, 5.4);
      const rhDropPct = -clamp(14 + 18 * windRamp * descentFactor, 14, 32);
      const dewDropC = -clamp(1.5 + 2.8 * windRamp * descentFactor, 1.5, 4.3);

      return {
        tempDeltaC: Number(foehnWarmC.toFixed(3)),
        dewPointDeltaC: Number(dewDropC.toFixed(3)),
        rhDeltaPct: Number(rhDropPct.toFixed(2)),
        precipMultiplier: Number(clamp(0.52 - 0.17 * windRamp, 0.35, 0.55).toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.14 + 0.2 * windRamp, 1.14, 1.34).toFixed(3)),
        windGustMultiplier: Number(clamp(1.22 + 0.26 * windRamp, 1.22, 1.48).toFixed(3)),
        snowLineDeltaM: 220,
        regimeTag: "ARTVIN_CANKURTARAN_HOPA_LEE_FOEHN"
      };
    }

    if (isDeepCoruhMicroMedCanyon) {
      return {
        tempDeltaC: Number(clamp(1.2 + 2.0 * windRamp, 1.2, 3.2).toFixed(3)),
        rhDeltaPct: Number((-clamp(10 + 14 * windRamp, 10, 24)).toFixed(2)),
        precipMultiplier: Number(clamp(0.58 - 0.18 * windRamp, 0.4, 0.58).toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.1 + 0.16 * windRamp, 1.1, 1.26).toFixed(3)),
        windGustMultiplier: Number(clamp(1.18 + 0.2 * windRamp, 1.18, 1.38).toFixed(3)),
        regimeTag: "ARTVIN_CORUH_GORGE_DRY_FOEHN"
      };
    }
  }

  // 3) Şavşat / Karçal / Mersivan Alpin Çanak Gece Ayazı ve Kar Sınırı Düşüşü
  if (
    isSavsatKarcalAlpine &&
    ctx.isNight &&
    ctx.cloudCoverPct <= 45 &&
    ctx.wind10mSpeedKmh <= 14 &&
    ctx.precipMmHr < 0.08
  ) {
    const clearFactor = clamp(1 - ctx.cloudCoverPct / 55, 0.35, 1.0);
    const frostDropC = -clamp(
      1.6 + 1.4 * clearFactor + (ctx.hasSnowpack ? 1.5 : 0),
      1.6,
      4.4
    );

    return {
      tempDeltaC: Number(frostDropC.toFixed(3)),
      rhDeltaPct: Number(clamp(6 + Math.abs(frostDropC) * 2.2, 6, 16).toFixed(2)),
      windSpeedMultiplier: 0.82,
      snowLineDeltaM: -210,
      regimeTag: "ARTVIN_SAVSAT_ALPINE_RADIATIVE_FROST"
    };
  }

  return null;
}

const RAW_PROVINCE_SPEC_TR_08: ProvinceSpec = {
  provinceCode: "TR-08",
  plateCode: 8,
  slug: "artvin",
  nameTr: "Artvin",
  region: "BLACK_SEA_EAST",
  climateRegion: "KARADENIZ",
  calibrationTier: "TIER_A_WMO",
  donorCluster: "EAST_BLACK_SEA_STEEP_OROG",
  icaoWhitelist: TR_08_BESPOKE_META.allowedMetarIcaos,
  domainBounds: {
    minLat: 40.5572,
    maxLat: 41.5245,
    minLon: 41.1292,
    maxLon: 42.591
  },
  primaryCenter: {
    mgmMerkezId: 90801,
    mgmIstNo: 17045,
    mgmSaatlikIstNo: 17045,
    mgmGunlukIstNo: 90801,
    wmoId: "17045",
    lat: 41.1752,
    lon: 41.8187,
    demVerifiedElevationM: 613,
    subBasinId: "artvin_merkez_coruh_slope",
    urbanFraction: 0.44,
    monthlyTmaxNormalsC: CLIM_TR_08.tmaxC,
    monthlyTminNormalsC: CLIM_TR_08.tminC
  },
  curatedSubLocations: [
    {
      id: "tr-08-hopa",
      name: "Hopa (Karadeniz Kıyı)",
      role: "coast",
      lat: 41.4065,
      lon: 41.433,
      elevationM: 33
    },
    {
      id: "tr-08-arhavi-inland",
      name: "Arhavi Kıyı Yamacı",
      role: "coast",
      lat: 41.342,
      lon: 41.312,
      elevationM: 28
    },
    {
      id: "tr-08-borcka",
      name: "Borçka (Alt Çoruh Boğazı)",
      role: "plain",
      lat: 41.375,
      lon: 41.6281,
      elevationM: 190
    },
    {
      id: "tr-08-yusufeli",
      name: "Yusufeli (Mikro-Akdeniz Çoruh Kanyonu)",
      role: "plain",
      lat: 40.7994,
      lon: 41.5193,
      elevationM: 605
    },
    {
      id: "tr-08-savsat",
      name: "Şavşat Yayla Havzası",
      role: "foothill",
      lat: 41.2433,
      lon: 42.3206,
      elevationM: 1125
    },
    {
      id: "tr-08-karcal-zirve",
      name: "Karçal Dağları / Atabarı Alpin Kuşağı",
      role: "summit",
      lat: 41.365,
      lon: 41.965,
      elevationM: 3420
    }
  ],
  subBasins: [
    {
      id: "hopa_arhavi_kemalpasa_coast",
      labelTr: "Kemalpaşa – Hopa – Arhavi Aşırı Yağışlı Karadeniz Kıyı Duvarı (>2.200 mm/yıl)",
      polygonOrBbox: { minLat: 41.26, maxLat: 41.5245, minLon: 41.18, maxLon: 41.56 },
      elevationRangeM: [0, 450],
      defaultZone: "coastal_marine",
      defaultUrbanFraction: 0.42
    },
    {
      id: "borcka_murgul_lower_coruh_gate",
      labelTr: "Borçka – Cankurtaran Doğu Eteği – Murgul Alt Çoruh Boğazı",
      polygonOrBbox: { minLat: 41.2, maxLat: 41.48, minLon: 41.48, maxLon: 41.78 },
      elevationRangeM: [150, 850],
      defaultZone: "mountain_slope",
      defaultUrbanFraction: 0.28
    },
    {
      id: "artvin_merkez_coruh_slope",
      labelTr: "Artvin Merkez (613m Çoruh Yamacı) – Ardanuç Orta Çoruh Kanyonu",
      polygonOrBbox: { minLat: 41.02, maxLat: 41.28, minLon: 41.7, maxLon: 42.18 },
      elevationRangeM: [340, 1150],
      defaultZone: "urban_foothill",
      defaultUrbanFraction: 0.4
    },
    {
      id: "yusufeli_inner_coruh_micro_med",
      labelTr: "Yusufeli (~600m) Derin Çoruh/Barhal Kanyonu Mikro-Akdeniz Yağış Gölgesi",
      polygonOrBbox: { minLat: 40.56, maxLat: 41.02, minLon: 41.22, maxLon: 41.88 },
      elevationRangeM: [540, 1200],
      defaultZone: "rural_closed_basin",
      defaultUrbanFraction: 0.22
    },
    {
      id: "savsat_karcal_mersivan_alpine",
      labelTr: "Şavşat – Kafkasör/Mersivan – Karçal (3.428m) & Kaçkar Doğu (3.932m) Alpin Kar Kuşağı",
      polygonOrBbox: { minLat: 41.05, maxLat: 41.5, minLon: 41.72, maxLon: 42.591 },
      elevationRangeM: [1100, 3932],
      defaultZone: "alpine_summit",
      defaultUrbanFraction: 0.08
    }
  ],
  barrierCouplingMatrix: {
    hopa_arhavi_kemalpasa_coast: {
      hopa_arhavi_kemalpasa_coast: 1.0,
      borcka_murgul_lower_coruh_gate: 0.36,
      artvin_merkez_coruh_slope: 0.12,
      yusufeli_inner_coruh_micro_med: 0.05,
      savsat_karcal_mersivan_alpine: 0.14
    },
    borcka_murgul_lower_coruh_gate: {
      hopa_arhavi_kemalpasa_coast: 0.36,
      borcka_murgul_lower_coruh_gate: 1.0,
      artvin_merkez_coruh_slope: 0.54,
      yusufeli_inner_coruh_micro_med: 0.22,
      savsat_karcal_mersivan_alpine: 0.32
    },
    artvin_merkez_coruh_slope: {
      hopa_arhavi_kemalpasa_coast: 0.12,
      borcka_murgul_lower_coruh_gate: 0.54,
      artvin_merkez_coruh_slope: 1.0,
      yusufeli_inner_coruh_micro_med: 0.62,
      savsat_karcal_mersivan_alpine: 0.48
    },
    yusufeli_inner_coruh_micro_med: {
      hopa_arhavi_kemalpasa_coast: 0.05,
      borcka_murgul_lower_coruh_gate: 0.22,
      artvin_merkez_coruh_slope: 0.62,
      yusufeli_inner_coruh_micro_med: 1.0,
      savsat_karcal_mersivan_alpine: 0.34
    },
    savsat_karcal_mersivan_alpine: {
      hopa_arhavi_kemalpasa_coast: 0.14,
      borcka_murgul_lower_coruh_gate: 0.32,
      artvin_merkez_coruh_slope: 0.48,
      yusufeli_inner_coruh_micro_med: 0.34,
      savsat_karcal_mersivan_alpine: 1.0
    }
  },
  stationOverrides: {
    "17045": {
      stationId: 17045,
      nameTr: "Artvin Merkez WMO (Çoruh Yamacı 613–628m)",
      lat: 41.1752,
      lon: 41.8187,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17045],
      subBasinId: "artvin_merkez_coruh_slope",
      urbanFraction: 0.44,
      coldPoolSusceptibility: 0.28,
      verticalStratumRole: "mid_slope"
    },
    "17042": {
      stationId: 17042,
      nameTr: "Hopa Kıyı WMO",
      lat: 41.4065,
      lon: 41.433,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17042],
      subBasinId: "hopa_arhavi_kemalpasa_coast",
      urbanFraction: 0.48,
      coldPoolSusceptibility: 0.06,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18554": {
      stationId: 18554,
      nameTr: "Arhavi Kıyı Yamacı",
      lat: 41.342,
      lon: 41.312,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18554],
      subBasinId: "hopa_arhavi_kemalpasa_coast",
      urbanFraction: 0.32,
      coldPoolSusceptibility: 0.1,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18555": {
      stationId: 18555,
      nameTr: "Borçka Alt Çoruh",
      lat: 41.375,
      lon: 41.6281,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18555],
      subBasinId: "borcka_murgul_lower_coruh_gate",
      urbanFraction: 0.34,
      coldPoolSusceptibility: 0.38,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18556": {
      stationId: 18556,
      nameTr: "Murgul Damar Yamaç Vadisi",
      lat: 41.2617,
      lon: 41.5564,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18556],
      subBasinId: "borcka_murgul_lower_coruh_gate",
      urbanFraction: 0.24,
      coldPoolSusceptibility: 0.34,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18218": {
      stationId: 18218,
      nameTr: "Ardanuç Kanyon Havzası",
      lat: 41.1267,
      lon: 42.0653,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18218],
      subBasinId: "artvin_merkez_coruh_slope",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.52,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18216": {
      stationId: 18216,
      nameTr: "Yusufeli Mikro-Akdeniz Kanyonu",
      lat: 40.7994,
      lon: 41.5193,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18216],
      subBasinId: "yusufeli_inner_coruh_micro_med",
      urbanFraction: 0.26,
      coldPoolSusceptibility: 0.56,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18217": {
      stationId: 18217,
      nameTr: "Şavşat",
      lat: 41.2433,
      lon: 42.3206,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18217],
      subBasinId: "savsat_karcal_mersivan_alpine",
      urbanFraction: 0.2,
      coldPoolSusceptibility: 0.64,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18964": {
      stationId: 18964,
      nameTr: "Atabarı (Mersivan) Kayak Merkezi",
      lat: 41.1514,
      lon: 41.767,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18964],
      subBasinId: "savsat_karcal_mersivan_alpine",
      urbanFraction: 0.02,
      coldPoolSusceptibility: 0.22,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    }
  },
  verticalProfileSpec: {
    piecewiseKnotsM: [
      HYPSO_TR_08.bands[0].elevationM,
      HYPSO_TR_08.bands[1].elevationM,
      HYPSO_TR_08.bands[2].elevationM,
      HYPSO_TR_08.bands[3].elevationM
    ],
    maxPhysicalPeakM: HYPSO_TR_08.maxPhysicalPeakM,
    snowElevationBands: HYPSO_TR_08.bands
  },
  waterBodies: [
    {
      id: "east_black_sea_hopa_batumi_gyre",
      labelTr: "Doğu Karadeniz (Hopa – Kemalpaşa – Arhavi Sıcak Döngü Havzası)",
      kind: "open_sea",
      mgmMarineStationIds: [17042, 17467, 17495],
      sampleCoord: { lat: 41.48, lon: 41.32 },
      useOpenMeteoMarineApi: true,
      surfaceElevationM: 0,
      freezingPointC: -1.0,
      monthlyWaterTempNormalsC: MONTHLY_EAST_BLACK_SEA_SST_TR_08,
      subBasinInfluenceWeights: {
        hopa_arhavi_kemalpasa_coast: 0.98,
        borcka_murgul_lower_coruh_gate: 0.44,
        artvin_merkez_coruh_slope: 0.1,
        yusufeli_inner_coruh_micro_med: 0.02,
        savsat_karcal_mersivan_alpine: 0.12
      },
      onshoreWindSectorDeg: { fromDeg: 285, toDeg: 25 },
      effectiveFetchKm: 650,
      convectiveInstabilityUpperHpa: 850,
      dekWatchDeltaTC: 11.2,
      dekHeavyDeltaTC: 14.0,
      seaBreezeSpec: {
        activeMonths: [5, 9],
        sectorDeg: { fromDeg: 295, toDeg: 350 },
        maxInlandPenetrationKm: 14,
        maxCoolingAmplitudeC: 3.2
      }
    }
  ],
  directionalBarriers: [
    {
      id: "cankurtaran_sultan_selim_coastal_wall",
      labelTr: "Cankurtaran – Sultan Selim Dağı Kıyı Orografik Duvarı (Hopa/Arhavi >2200 mm & Güneyli Fön)",
      effectiveBarrierHeightM: 2250,
      crestPressureHpa: 750,
      applicableSubBasins: [
        "hopa_arhavi_kemalpasa_coast",
        "borcka_murgul_lower_coruh_gate"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 145, toDeg: 215 },
        minCrossCrestSpeedMs: 6.5,
        minFroudeNumber: 0.78,
        sourcePlateauElevationM: 1650,
        maxTargetElevationM: 300,
        maxWarmingCapC: 8.2,
        subCloudVirgaFactor: 0.58,
        wetCutoffMmHr: 0.3
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 285, toDeg: 25 },
        minOnshoreOrUpslopeSpeedMs: 4.5,
        coastalFrictionalConvergenceBoost: 0.32,
        maxPrecipMultiplierCap: 1.75
      }
    },
    {
      id: "kackar_karcal_coruh_rain_shadow_wall",
      labelTr: "Kaçkar Doğu – Altıparmak – Karçal (3.428–3.932m) İç Çoruh & Yusufeli Kanyon Gölgesi",
      effectiveBarrierHeightM: 3450,
      crestPressureHpa: 700,
      applicableSubBasins: [
        "artvin_merkez_coruh_slope",
        "yusufeli_inner_coruh_micro_med",
        "savsat_karcal_mersivan_alpine"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 295, toDeg: 20 },
        minCrossCrestSpeedMs: 7.0,
        minFroudeNumber: 0.72,
        sourcePlateauElevationM: 1850,
        maxTargetElevationM: 900,
        maxWarmingCapC: 5.8,
        subCloudVirgaFactor: 0.62,
        wetCutoffMmHr: 0.4
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 35, toDeg: 115 },
        minOnshoreOrUpslopeSpeedMs: 6.0,
        coastalFrictionalConvergenceBoost: 0.1,
        maxPrecipMultiplierCap: 1.48
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 290, toDeg: 30 },
        precipAttenuationFactor: 0.34
      }
    }
  ],
  venturiCorridors: [
    {
      id: "cankurtaran_hopa_downslope_chute",
      labelTr: "Cankurtaran Geçidi – Hopa Fön ve Vadi Kanalı",
      centerCoord: { lat: 41.385, lon: 41.535 },
      influenceRadiusKm: 15,
      channelAxisFromDeg: 165,
      bidirectional: true,
      sectorHalfWidthDeg: 32,
      speedMultiplier: 1.34,
      gustMultiplier: 1.48,
      suppressesNocturnalInversion: true
    },
    {
      id: "coruh_yusufeli_borcka_gorge_jet",
      labelTr: "Çoruh Vadisi (Yusufeli – Deriner – Artvin – Borçka) Kanyon Akışı",
      centerCoord: { lat: 41.08, lon: 41.72 },
      influenceRadiusKm: 22,
      channelAxisFromDeg: 215,
      bidirectional: true,
      sectorHalfWidthDeg: 28,
      speedMultiplier: 1.26,
      gustMultiplier: 1.38,
      suppressesNocturnalInversion: false
    }
  ],
  inversionAndWedgeSpec: {
    basinFloorElevationM: 550,
    coldPoolMaxDepthM: 340,
    topographicEnclosureIndex: 0.84,
    deltaPressureTopHpa: 38,
    snowAlbedoFeedback: {
      snowDepthTriggerCm: 4,
      maxExtraRadiativeCoolingC: 4.5
    },
    persistentStratusLock: {
      enabled: true,
      daytimeSolarDampingFactor: 0.32
    }
  },
  aridAndSevereDrivers: {
    dustTransportSusceptibility: 0.28,
    invertedVDryMicroburstSusceptibility: 0.36,
    coastalWaterspoutSusceptibility: 0.78
  },
  stencil9Points: [
    {
      key: "target_artvin_merkez_slope",
      labelTr: "Artvin Merkez (Çoruh Yamacı 613m WMO 17045)",
      lat: 41.1752,
      lon: 41.8187,
      elevationM: 613,
      role: "target"
    },
    {
      key: "marine_hopa_nw_black_sea",
      labelTr: "Hopa Kuzeybatı Karadeniz Açığı (DEK/Upslope Kaynağı)",
      lat: 41.52,
      lon: 41.22,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "corridor_hopa_coast",
      labelTr: "Hopa Kıyı Şeridi (WMO 17042)",
      lat: 41.4065,
      lon: 41.433,
      elevationM: 33,
      role: "corridor"
    },
    {
      key: "corridor_borcka_lower_coruh",
      labelTr: "Borçka Alt Çoruh Boğazı (190m)",
      lat: 41.375,
      lon: 41.6281,
      elevationM: 190,
      role: "corridor"
    },
    {
      key: "lee_yusufeli_canyon",
      labelTr: "Yusufeli Derin Çoruh Kanyonu Yağış Gölgesi (605m)",
      lat: 40.7994,
      lon: 41.5193,
      elevationM: 605,
      role: "lee_shadow"
    },
    {
      key: "lee_ardanuc_canyon",
      labelTr: "Ardanuç Kanyon Havzası (577m)",
      lat: 41.1267,
      lon: 42.0653,
      elevationM: 577,
      role: "lee_shadow"
    },
    {
      key: "orographic_cankurtaran_wall",
      labelTr: "Cankurtaran – Sultan Selim Sırtı",
      lat: 41.385,
      lon: 41.535,
      elevationM: 1150,
      role: "orographic_wall"
    },
    {
      key: "orographic_karcal_summit",
      labelTr: "Karçal Dağları Zirve Kuşağı (3.428m)",
      lat: 41.365,
      lon: 41.965,
      elevationM: 3420,
      role: "orographic_wall"
    },
    {
      key: "foehn_savsat_ardahan_highland",
      labelTr: "Şavşat – Sahara Yüksek Yayla Eşiği (1.125m+)",
      lat: 41.2433,
      lon: 42.3206,
      elevationM: 1125,
      role: "foehn_windward"
    }
  ],
  qcAndMosBounds: {
    minPlausibleTempC: -26.0,
    maxPlausibleTempC: 43.0,
    minPlausibleMslpHpa: 980,
    maxPlausibleMslpHpa: 1046,
    kalmanTempBiasCapC: 6.5
  },
  urbanHeatIsland: Object.freeze({
    maxNocturnalUhiC: 1.6,
    referenceUrbanFraction: 0.44,
    coldBasinAirportIcaos: TR_08_BESPOKE_META.allowedMetarIcaos
  }),
  customColumnPhysicsHook: evaluateArtvinCustomColumnPhysics
};

export const SPEC_TR_08: ProvinceSpec = Object.freeze<ProvinceSpec>(RAW_PROVINCE_SPEC_TR_08);
export const PROVINCE_SPEC_TR_08: ProvinceSpec = SPEC_TR_08;

/**
 * Artvin'de Karayel/Yıldız (`320°`) denizel sisteminde Hopa–Arhavi kıyı duvarı (`1.75x` upslope) ile
 * Cankurtaran/Kaçkar ardındaki Yusufeli (`~600m`) derin Çoruh kanyonu yağış gölgesi (`0.34x`) arasındaki
 * dramatik yağış uçurumunu `PROVINCE_SPEC_TR_08` üzerinden hesaplar.
 */
export function evaluateArtvinCoastToCoruhContrast(params: {
  synopticPrecipMmHr: number;
  windFromDirDeg: number;
  windSpeedMs: number;
}): {
  hopaCoastPrecipMmHr: number;
  artvinMerkezSlopePrecipMmHr: number;
  yusufeliCanyonPrecipMmHr: number;
  coastToYusufeliRatio: number;
} {
  const coastWall = PROVINCE_SPEC_TR_08.directionalBarriers[0];
  const shadowWall = PROVINCE_SPEC_TR_08.directionalBarriers[1];
  const d = ((params.windFromDirDeg % 360) + 360) % 360;
  const isOnshoreNW = d >= 285 || d <= 25;

  const hopaMult =
    isOnshoreNW && params.windSpeedMs >= coastWall.upslopeSpec.minOnshoreOrUpslopeSpeedMs
      ? coastWall.upslopeSpec.maxPrecipMultiplierCap
      : 1.0;

  const yusufeliAtten =
    isOnshoreNW && shadowWall.rainShadowSpec
      ? shadowWall.rainShadowSpec.precipAttenuationFactor
      : 1.0;

  // Artvin Merkez (613m) Borçka boğazından kısmi nem alırken kıyı duvarının gerisinde yarı-gölgede kalır
  const artvinMerkezMult = isOnshoreNW ? 0.62 : 1.0;

  const hopaCoastPrecipMmHr = params.synopticPrecipMmHr * hopaMult;
  const artvinMerkezSlopePrecipMmHr = params.synopticPrecipMmHr * artvinMerkezMult;
  const yusufeliCanyonPrecipMmHr = params.synopticPrecipMmHr * yusufeliAtten;

  return {
    hopaCoastPrecipMmHr,
    artvinMerkezSlopePrecipMmHr,
    yusufeliCanyonPrecipMmHr,
    coastToYusufeliRatio:
      yusufeliCanyonPrecipMmHr > 1e-6
        ? hopaCoastPrecipMmHr / yusufeliCanyonPrecipMmHr
        : 1.0
  };
}

export default PROVINCE_SPEC_TR_08;
