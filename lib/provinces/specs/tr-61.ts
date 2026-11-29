import { TR81_CLIMATOLOGY_1991_2020 } from "../climatology-1991-2020";
import { TR81_HYPSOMETRIC_PROFILES } from "../hypsometric-bands-tr81";
import { MGM_STATION_DEM_BY_ISTNO } from "../mgm-dem-repair";
import type {
  ProvinceCustomColumnPhysicsAdjustment,
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../types";

const CLIM_TR_61 = TR81_CLIMATOLOGY_1991_2020["TR-61"];
const HYPSO_TR_61 = TR81_HYPSOMETRIC_PROFILES["TR-61"];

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
 * ATMOS v5.0 — Wave 3B/3C (REG-12) Bespoke Microclimate Spec: TR-61 Trabzon
 *
 * Fiziksel ve Sinoptik Kilitler:
 *  1. Yoroz Burnu (`41.095N, 39.421E`) Mikro-Rüzgar ve Yağış Gölgesi:
 *     Batılı / Karayel (`270°–315°`) sistemlerde Yoroz Burnu ve Hıdırnebi çıkıntısının doğusunda
 *     kalan Akçaabat – Ortahisar – Trabzon Merkez (`LTCG`, yıllık ~838 mm) kısmi gölgede (`0.66x`)
 *     kalırken; Yoroz batısındaki Beşikdüzü–Vakfıkebir ve doğudaki Sürmene–Of hattı doğrudan yağış alır.
 *     Buna karşılık Kuzey / Kuzeydoğu (`340°–45°` Yıldız/Poyraz) sistemlerde Trabzon Körfezi gölgesiz,
 *     doğrudan denizel/DEK ve orografik etki (`1.48x`) altındadır.
 *  2. Değirmendere / Maçka Vadi Oluğu Güneyli Trabzon Fönü:
 *     Zigana Geçidi'ni (`2.032 m`) aşan güneyli (`160°–215°`) akış Maçka–Değirmendere boğazında
 *     kanalize olarak Trabzon Merkez ve `LTCG` pistine şiddetli hamleli (`1.52x`) ve kuru/sıcak (`+9.2°C` tavan)
 *     fön fırtınası olarak iner.
 *  3. Uzungöl (`1.090 m`) – Çaykara & Zigana/Çakırgöl (`2.050–3.376 m`) Yüksek Yamaç/Alpin Kar Kuşağı.
 *  4. METAR ve MGM Sınır Kilidi: `icaoWhitelist: ["LTCG"]`; ayrıca Şalpazarı (`merkezId: 96107`) için
 *     Giresun/Eynesil (`18559`, `TR-28`) vekil istasyon sızıntısı yasaktır.
 */
export const TR_61_BESPOKE_META = Object.freeze({
  wmoStationId: "17038",
  yorozCapeCoord: Object.freeze({ lat: 41.095, lon: 39.4208 }),
  yorozKarayelShadowSectorDeg: Object.freeze({ fromDeg: 270, toDeg: 315 }),
  directNorthExposureSectorDeg: Object.freeze({ fromDeg: 340, toDeg: 45 }),
  uzungolElevationM: 1090,
  allowedMetarIcaos: Object.freeze(["LTCG"] as const),
  blockedCrossProvinceMgmIstNos: Object.freeze([18559] as const)
});

const MONTHLY_EAST_BLACK_SEA_SST_TR_61: readonly [
  number, number, number, number, number, number,
  number, number, number, number, number, number
] = [10.0, 9.0, 9.4, 11.8, 16.1, 21.3, 24.9, 26.1, 23.8, 19.8, 15.4, 12.0];

/**
 * Canlı kolon fiziği kancası (`SPEC_TR_61.customColumnPhysicsHook`):
 *  - Yoroz Burnu asimetrisi: Karayel (`265°–325°`) akışında `Akçaabat / Ortahisar / LTCG` körfez cebi
 *    yağış ve rüzgâr gölgesinde (`precipMultiplier: 0.56..0.74`) kalırken `Of / Sürmene / Araklı / Çaykara`
 *    doğu kıyı duvarı güçlü orografik yakınsama (`precipMultiplier: 1.28..1.76`) alır; Yıldız–Poyraz (`330°–55°`)
 *    akışında ise körfez gölgeden çıkarak doğrudan denizel upslope alır ve doğu yakınsaması en üst düzeye ulaşır
 *  - Güneyli (`155°–225°`) Zigana – Maçka – Değirmendere akışında şiddetli kuru Föhn ısınması ve kurutması
 *  - `Çaykara / Uzungöl / Maçka / Tonya / Düzköy` iç yamaç vadilerinde ve `Zigana / Çakırgöl` alpin
 *    kuşağında kar sınırı düşüşü (`snowLineDeltaM: -120..-300 m`)
 */
export function evaluateTrabzonCustomColumnPhysics(
  ctx: ProvinceCustomColumnPhysicsContext
): ProvinceCustomColumnPhysicsAdjustment | null {
  const w850Safe = Number.isFinite(ctx.wind850SpeedKmh) ? ctx.wind850SpeedKmh : 0;
  const w10Safe = Number.isFinite(ctx.wind10mSpeedKmh) ? ctx.wind10mSpeedKmh : 0;
  const synopticDirDeg = w850Safe >= 8 ? ctx.wind850DirDeg : ctx.wind10mDirDeg;
  const effWindKmh = Math.max(w850Safe, w10Safe * 1.35);
  const monthIdx = clamp(Math.round(ctx.month) - 1, 0, 11);
  const sstC = ctx.seaOrLakeTempC ?? MONTHLY_EAST_BLACK_SEA_SST_TR_61[monthIdx];

  const isEastExposedBelt =
    ctx.subBasinId === "surmene_of_hayrat_east_coast" ||
    (!ctx.subBasinId && ctx.isCoastal && ctx.targetLon > 40.02);

  const isYorozBayPocket =
    ctx.subBasinId === "yoroz_lee_akcaabat_ortahisar_bay" ||
    (!ctx.subBasinId &&
      ctx.isCoastal &&
      ctx.targetLon > 39.43 &&
      ctx.targetLon <= 40.02);

  const isWestYorozCoast =
    ctx.subBasinId === "besikduzu_vakfikebir_west_yoroz" ||
    (!ctx.subBasinId && ctx.isCoastal && ctx.targetLon <= 39.43);

  const isInlandSlopeOrAlpine =
    ctx.subBasinId === "macka_duzkoy_tonya_mid_valleys" ||
    ctx.subBasinId === "uzungol_zigana_haldizen_alpine" ||
    (!ctx.isCoastal && ctx.targetElevationM >= 250);

  // 1) Batılı / Karayel (`265°–325°`): Yoroz Burnu Cep Gölgesi vs Doğu (Of/Sürmene/Araklı/Çaykara) Yakınsaması
  const isKarayelSector =
    isSectorMatch(synopticDirDeg, { fromDeg: 265, toDeg: 325 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 270, toDeg: 315 });

  if (isKarayelSector && effWindKmh >= 14) {
    const windRamp = clamp((effWindKmh - 14) / 40, 0.15, 1.0);
    const dekDeltaT = ctx.temp850C !== null ? Math.max(0, sstC - ctx.temp850C) : 10.5;
    const dekBoost = dekDeltaT >= 14.2 ? 0.16 : dekDeltaT >= 11.5 ? 0.08 : 0.0;

    if (isYorozBayPocket) {
      const precipMultiplier = clamp(0.74 - 0.16 * windRamp, 0.56, 0.74);
      return {
        tempDeltaC: Number(clamp(0.25 + 0.55 * windRamp, 0.25, 0.85).toFixed(3)),
        rhDeltaPct: Number((-clamp(4 + 7 * windRamp, 4, 11)).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        windSpeedMultiplier: Number(clamp(0.88 - 0.1 * windRamp, 0.76, 0.88).toFixed(3)),
        regimeTag: "TRABZON_YOROZ_KARAYEL_LEE_SHADOW"
      };
    }

    if (isEastExposedBelt || (isInlandSlopeOrAlpine && ctx.targetLon >= 40.02)) {
      const precipMultiplier = clamp(1.28 + 0.38 * windRamp + dekBoost, 1.28, 1.76);
      const elevRamp = clamp((ctx.targetElevationM - 150) / 1400, 0, 1.0);
      const snowLineDeltaM = isInlandSlopeOrAlpine
        ? -Math.round(clamp(130 + 160 * (0.5 * elevRamp + 0.5 * windRamp), 130, 290))
        : 0;

      return {
        tempDeltaC: Number(
          (-clamp(0.3 + 0.95 * (0.4 * windRamp + 0.6 * elevRamp), 0.3, 1.4)).toFixed(3)
        ),
        dewPointDeltaC: Number(clamp(0.25 + 0.6 * windRamp, 0.25, 0.85).toFixed(3)),
        rhDeltaPct: Number(clamp(5 + 9 * windRamp, 5, 14).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.08 + 0.18 * windRamp, 1.08, 1.26).toFixed(3)),
        windGustMultiplier: Number(clamp(1.14 + 0.24 * windRamp, 1.14, 1.38).toFixed(3)),
        ...(snowLineDeltaM !== 0 ? { snowLineDeltaM } : {}),
        regimeTag: isInlandSlopeOrAlpine
          ? "TRABZON_CAYKARA_UZUNGOL_OROG_SNOW"
          : "TRABZON_OF_SURMENE_OROG_CONVERGENCE"
      };
    }

    if (isInlandSlopeOrAlpine) {
      const elevRamp = clamp((ctx.targetElevationM - 300) / 1700, 0.15, 1.0);
      const isAlpine =
        ctx.subBasinId === "uzungol_zigana_haldizen_alpine" ||
        ctx.targetElevationM >= 1000;
      const precipMultiplier = isAlpine
        ? clamp(1.2 + 0.34 * windRamp, 1.2, 1.56)
        : clamp(1.08 + 0.22 * windRamp, 1.08, 1.32);
      const snowLineDeltaM = -Math.round(
        clamp(120 + 170 * (0.55 * elevRamp + 0.45 * windRamp), 120, 290)
      );

      return {
        tempDeltaC: Number(
          (-clamp(0.45 + 1.15 * elevRamp * (0.5 + 0.5 * windRamp), 0.45, 1.65)).toFixed(3)
        ),
        rhDeltaPct: Number(clamp(4 + 8 * windRamp, 4, 12).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        snowLineDeltaM,
        regimeTag: "TRABZON_INLAND_VALLEY_SNOWLINE_DROP"
      };
    }

    if (isWestYorozCoast) {
      return {
        tempDeltaC: Number((-clamp(0.25 + 0.5 * windRamp, 0.25, 0.75)).toFixed(3)),
        rhDeltaPct: Number(clamp(4 + 8 * windRamp, 4, 12).toFixed(2)),
        precipMultiplier: Number(clamp(1.18 + 0.32 * windRamp + dekBoost, 1.18, 1.6).toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.12 + 0.18 * windRamp, 1.12, 1.3).toFixed(3)),
        windGustMultiplier: Number(clamp(1.18 + 0.24 * windRamp, 1.18, 1.42).toFixed(3)),
        regimeTag: "TRABZON_WEST_YOROZ_KARAYEL_EXPOSED"
      };
    }
  }

  // 2) Kuzey / Kuzeydoğu Yıldız–Poyraz (`330°–55°`): Körfez Gölgeden Çıkar + Doğu Orografik Maksimum + İç Vadi Kar
  const isNorthPoyrazSector =
    isSectorMatch(synopticDirDeg, { fromDeg: 330, toDeg: 55 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 335, toDeg: 50 });

  if (isNorthPoyrazSector && effWindKmh >= 14) {
    const windRamp = clamp((effWindKmh - 14) / 40, 0.15, 1.0);
    const dekDeltaT = ctx.temp850C !== null ? Math.max(0, sstC - ctx.temp850C) : 10.5;
    const dekBoost = dekDeltaT >= 14.2 ? 0.18 : dekDeltaT >= 11.5 ? 0.1 : 0.0;

    if (isEastExposedBelt) {
      return {
        tempDeltaC: Number((-clamp(0.3 + 0.55 * windRamp, 0.3, 0.9)).toFixed(3)),
        dewPointDeltaC: Number(clamp(0.25 + 0.6 * windRamp, 0.25, 0.85).toFixed(3)),
        rhDeltaPct: Number(clamp(5 + 9 * windRamp, 5, 14).toFixed(2)),
        precipMultiplier: Number(clamp(1.3 + 0.38 * windRamp + dekBoost, 1.3, 1.78).toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.08 + 0.16 * windRamp, 1.08, 1.24).toFixed(3)),
        regimeTag: "TRABZON_OF_SURMENE_OROG_CONVERGENCE"
      };
    }

    if (isInlandSlopeOrAlpine) {
      const elevRamp = clamp((ctx.targetElevationM - 250) / 1800, 0.15, 1.0);
      const eastValleyBoost = ctx.targetLon >= 40.02 ? 0.1 : 0.0;
      const precipMultiplier = clamp(
        1.18 + 0.34 * windRamp + 0.5 * dekBoost + eastValleyBoost,
        1.18,
        1.68
      );
      const snowLineDeltaM = -Math.round(
        clamp(130 + 170 * (0.55 * elevRamp + 0.45 * windRamp), 130, 300)
      );

      return {
        tempDeltaC: Number(
          (-clamp(0.5 + 1.25 * (0.55 * elevRamp + 0.45 * windRamp), 0.5, 1.85)).toFixed(3)
        ),
        rhDeltaPct: Number(clamp(5 + 9 * windRamp, 5, 14).toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        snowLineDeltaM,
        regimeTag: "TRABZON_INLAND_VALLEY_SNOWLINE_DROP"
      };
    }

    const westModeration = isWestYorozCoast ? -0.06 : 0;
    return {
      tempDeltaC: Number((-clamp(0.25 + 0.5 * windRamp, 0.25, 0.8)).toFixed(3)),
      rhDeltaPct: Number(clamp(4 + 8 * windRamp, 4, 12).toFixed(2)),
      precipMultiplier: Number(
        clamp(1.16 + 0.26 * windRamp + dekBoost + westModeration, 1.12, 1.54).toFixed(3)
      ),
      regimeTag: "TRABZON_BAY_DIRECT_POYRAZ_UPSLOPE"
    };
  }

  // 3) Güneyli (`155°–225°`) Zigana – Maçka – Değirmendere Föhn Isınması ve Kurutması
  const isSoutherlyZiganaFoehn =
    isSectorMatch(synopticDirDeg, { fromDeg: 155, toDeg: 225 }) ||
    isSectorMatch(ctx.wind10mDirDeg, { fromDeg: 160, toDeg: 215 });

  if (isSoutherlyZiganaFoehn && (effWindKmh >= 16 || ctx.wind10mSpeedKmh >= 12)) {
    const windRamp = clamp((effWindKmh - 16) / 40, 0.15, 1.0);

    if (ctx.targetElevationM <= 850) {
      const descentFactor = clamp((1050 - ctx.targetElevationM) / 1000, 0.32, 1.0);
      const chuteBoost =
        isYorozBayPocket || ctx.subBasinId === "macka_duzkoy_tonya_mid_valleys"
          ? 1.0
          : 0.88;
      const foehnWarmC = clamp(
        (1.8 + 3.8 * windRamp * descentFactor) * chuteBoost,
        1.6,
        5.6
      );
      const rhDropPct = -clamp(
        (14 + 19 * windRamp * descentFactor) * chuteBoost,
        12,
        33
      );
      const dewDropC = -clamp(
        (1.6 + 3.2 * windRamp * descentFactor) * chuteBoost,
        1.4,
        4.8
      );
      const precipMultiplier = clamp(0.54 - 0.22 * windRamp * descentFactor, 0.3, 0.55);

      return {
        tempDeltaC: Number(foehnWarmC.toFixed(3)),
        dewPointDeltaC: Number(dewDropC.toFixed(3)),
        rhDeltaPct: Number(rhDropPct.toFixed(2)),
        precipMultiplier: Number(precipMultiplier.toFixed(3)),
        windSpeedMultiplier: Number(clamp(1.14 + 0.22 * windRamp, 1.14, 1.36).toFixed(3)),
        windGustMultiplier: Number(clamp(1.22 + 0.3 * windRamp, 1.22, 1.52).toFixed(3)),
        snowLineDeltaM: 220,
        regimeTag: "TRABZON_ZIGANA_DEGIRMENDERE_LEE_FOEHN"
      };
    }

    const isHighCrest = ctx.targetElevationM >= 1650;
    return {
      tempDeltaC: Number((isHighCrest ? 0.4 : clamp(1.0 + 1.8 * windRamp, 1.0, 2.8)).toFixed(3)),
      rhDeltaPct: Number((isHighCrest ? -5 : -clamp(8 + 12 * windRamp, 8, 20)).toFixed(2)),
      precipMultiplier: Number(
        (isHighCrest ? 0.85 : clamp(0.66 - 0.18 * windRamp, 0.48, 0.66)).toFixed(3)
      ),
      windSpeedMultiplier: Number(clamp(1.16 + 0.22 * windRamp, 1.16, 1.38).toFixed(3)),
      windGustMultiplier: Number(clamp(1.26 + 0.28 * windRamp, 1.26, 1.54).toFixed(3)),
      regimeTag: isHighCrest
        ? "TRABZON_ZIGANA_CREST_SOUTH_GALE"
        : "TRABZON_UZUNGOL_UPPER_FOEHN"
    };
  }

  return null;
}

const RAW_PROVINCE_SPEC_TR_61: ProvinceSpec = {
  provinceCode: "TR-61",
  plateCode: 61,
  slug: "trabzon",
  nameTr: "Trabzon",
  region: "BLACK_SEA_EAST",
  climateRegion: "KARADENIZ",
  calibrationTier: "TIER_A_WMO",
  donorCluster: "EAST_BLACK_SEA_STEEP_OROG",
  icaoWhitelist: TR_61_BESPOKE_META.allowedMetarIcaos,
  domainBounds: {
    minLat: 40.5135,
    maxLat: 41.1077,
    minLon: 39.1232,
    maxLon: 40.5075
  },
  primaryCenter: {
    mgmMerkezId: 96101,
    mgmIstNo: 17037,
    mgmSaatlikIstNo: 17038,
    mgmGunlukIstNo: 96101,
    wmoId: "17038",
    lat: 40.9985,
    lon: 39.7649,
    demVerifiedElevationM: 39,
    subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
    urbanFraction: 0.72,
    monthlyTmaxNormalsC: CLIM_TR_61.tmaxC,
    monthlyTminNormalsC: CLIM_TR_61.tminC
  },
  curatedSubLocations: [
    {
      id: "tr-61-besikduzu",
      name: "Beşikdüzü – Vakfıkebir (Yoroz Batısı Açık Kıyı)",
      role: "coast",
      lat: 41.045,
      lon: 39.2328,
      elevationM: 12
    },
    {
      id: "tr-61-akcaabat-inland",
      name: "Akçaabat (Yoroz Doğusu Körfez)",
      role: "coast",
      lat: 41.018,
      lon: 39.568,
      elevationM: 25
    },
    {
      id: "tr-61-of",
      name: "Of – Sürmene Doğu Kıyı",
      role: "coast",
      lat: 40.9835,
      lon: 40.3319,
      elevationM: 6
    },
    {
      id: "tr-61-macka",
      name: "Maçka (Değirmendere Fön Vadisi)",
      role: "plain",
      lat: 40.8137,
      lon: 39.612,
      elevationM: 363
    },
    {
      id: "tr-61-uzungol",
      name: "Uzungöl – Çaykara (Haldizen Vadisi)",
      role: "foothill",
      lat: 40.6195,
      lon: 40.2925,
      elevationM: 1090
    },
    {
      id: "tr-61-cakirgol-zigana-kuzey",
      name: "Zigana Kuzey / Çakırgöl Dağ Kuşağı",
      role: "summit",
      lat: 40.685,
      lon: 39.685,
      elevationM: 2050
    }
  ],
  subBasins: [
    {
      id: "besikduzu_vakfikebir_west_yoroz",
      labelTr: "Beşikdüzü – Vakfıkebir – Çarşıbaşı (Yoroz Burnu Batısı Karayel Açık Kıyısı)",
      polygonOrBbox: { minLat: 40.95, maxLat: 41.1077, minLon: 39.1232, maxLon: 39.43 },
      elevationRangeM: [0, 380],
      defaultZone: "peninsula_exposed",
      defaultUrbanFraction: 0.44
    },
    {
      id: "yoroz_lee_akcaabat_ortahisar_bay",
      labelTr: "Akçaabat – Ortahisar (Trabzon Merkez / LTCG) – Yomra – Arsin (Yoroz Mikro-Gölge Körfezi)",
      polygonOrBbox: { minLat: 40.9, maxLat: 41.08, minLon: 39.43, maxLon: 40.02 },
      elevationRangeM: [0, 260],
      defaultZone: "coastal_marine",
      defaultUrbanFraction: 0.72
    },
    {
      id: "surmene_of_hayrat_east_coast",
      labelTr: "Araklı – Sürmene – Of – Hayrat Doğu Açık Yağış Kıyısı (Rize Geçişi)",
      polygonOrBbox: { minLat: 40.84, maxLat: 41.02, minLon: 40.02, maxLon: 40.48 },
      elevationRangeM: [0, 340],
      defaultZone: "coastal_marine",
      defaultUrbanFraction: 0.48
    },
    {
      id: "macka_duzkoy_tonya_mid_valleys",
      labelTr: "Maçka (Değirmendere Fön Oluğu) – Düzköy – Tonya – Şalpazarı – Köprübaşı – Çaykara Alt Vadileri",
      polygonOrBbox: { minLat: 40.72, maxLat: 40.95, minLon: 39.15, maxLon: 40.32 },
      elevationRangeM: [180, 1050],
      defaultZone: "mountain_slope",
      defaultUrbanFraction: 0.24
    },
    {
      id: "uzungol_zigana_haldizen_alpine",
      labelTr: "Uzungöl (1.090m) – Haldizen – Zigana Kuzey – Çakırgöl/Demirkapı (3.376m) Yüksek Kar Kuşağı",
      polygonOrBbox: { minLat: 40.5135, maxLat: 40.73, minLon: 39.32, maxLon: 40.5075 },
      elevationRangeM: [1000, 3376],
      defaultZone: "alpine_summit",
      defaultUrbanFraction: 0.06
    }
  ],
  barrierCouplingMatrix: {
    besikduzu_vakfikebir_west_yoroz: {
      besikduzu_vakfikebir_west_yoroz: 1.0,
      yoroz_lee_akcaabat_ortahisar_bay: 0.58,
      surmene_of_hayrat_east_coast: 0.46,
      macka_duzkoy_tonya_mid_valleys: 0.52,
      uzungol_zigana_haldizen_alpine: 0.24
    },
    yoroz_lee_akcaabat_ortahisar_bay: {
      besikduzu_vakfikebir_west_yoroz: 0.58,
      yoroz_lee_akcaabat_ortahisar_bay: 1.0,
      surmene_of_hayrat_east_coast: 0.66,
      macka_duzkoy_tonya_mid_valleys: 0.64,
      uzungol_zigana_haldizen_alpine: 0.28
    },
    surmene_of_hayrat_east_coast: {
      besikduzu_vakfikebir_west_yoroz: 0.46,
      yoroz_lee_akcaabat_ortahisar_bay: 0.66,
      surmene_of_hayrat_east_coast: 1.0,
      macka_duzkoy_tonya_mid_valleys: 0.54,
      uzungol_zigana_haldizen_alpine: 0.42
    },
    macka_duzkoy_tonya_mid_valleys: {
      besikduzu_vakfikebir_west_yoroz: 0.52,
      yoroz_lee_akcaabat_ortahisar_bay: 0.64,
      surmene_of_hayrat_east_coast: 0.54,
      macka_duzkoy_tonya_mid_valleys: 1.0,
      uzungol_zigana_haldizen_alpine: 0.62
    },
    uzungol_zigana_haldizen_alpine: {
      besikduzu_vakfikebir_west_yoroz: 0.24,
      yoroz_lee_akcaabat_ortahisar_bay: 0.28,
      surmene_of_hayrat_east_coast: 0.42,
      macka_duzkoy_tonya_mid_valleys: 0.62,
      uzungol_zigana_haldizen_alpine: 1.0
    }
  },
  stationOverrides: {
    "17038": {
      stationId: 17038,
      nameTr: "Trabzon Bölge WMO (Ortahisar)",
      lat: 40.9985,
      lon: 39.7649,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17038],
      subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
      urbanFraction: 0.72,
      coldPoolSusceptibility: 0.1,
      verticalStratumRole: "coastal_or_gap"
    },
    "17037": {
      stationId: 17037,
      nameTr: "Trabzon Havalimanı MGM (LTCG)",
      lat: 40.9951,
      lon: 39.7897,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17037],
      subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
      urbanFraction: 0.64,
      coldPoolSusceptibility: 0.12,
      verticalStratumRole: "coastal_or_gap"
    },
    LTCG: {
      stationId: "LTCG",
      nameTr: "Trabzon Havalimanı METAR (LTCG)",
      lat: 40.9951,
      lon: 39.7897,
      demElevationM: 32,
      subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
      urbanFraction: 0.56,
      coldPoolSusceptibility: 0.16,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    ICAO_LTCG: {
      stationId: "ICAO_LTCG",
      nameTr: "Trabzon Havalimanı METAR (ICAO_LTCG)",
      lat: 40.9951,
      lon: 39.7897,
      demElevationM: 32,
      subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
      urbanFraction: 0.56,
      coldPoolSusceptibility: 0.16,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17626": {
      stationId: 17626,
      nameTr: "Akçaabat",
      lat: 41.018,
      lon: 39.568,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17626],
      subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
      urbanFraction: 0.6,
      coldPoolSusceptibility: 0.1,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18223": {
      stationId: 18223,
      nameTr: "Arsin (TR-61 Öz İstasyonu)",
      lat: 40.9486,
      lon: 39.9497,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18223],
      subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
      urbanFraction: 0.42,
      coldPoolSusceptibility: 0.16,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17463": {
      stationId: 17463,
      nameTr: "Çarşıbaşı / Yoroz Burnu",
      lat: 41.095,
      lon: 39.4208,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17463],
      subBasinId: "besikduzu_vakfikebir_west_yoroz",
      urbanFraction: 0.3,
      coldPoolSusceptibility: 0.05,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18573": {
      stationId: 18573,
      nameTr: "Vakfıkebir Yamaç",
      lat: 41.0469,
      lon: 39.2756,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18573],
      subBasinId: "besikduzu_vakfikebir_west_yoroz",
      urbanFraction: 0.36,
      coldPoolSusceptibility: 0.14,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "19344": {
      stationId: 19344,
      nameTr: "Araklı Doğu Kıyı Yamacı",
      lat: 40.9383,
      lon: 40.0592,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19344],
      subBasinId: "surmene_of_hayrat_east_coast",
      urbanFraction: 0.42,
      coldPoolSusceptibility: 0.14,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18574": {
      stationId: 18574,
      nameTr: "Sürmene Kıyı",
      lat: 40.9128,
      lon: 40.1181,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18574],
      subBasinId: "surmene_of_hayrat_east_coast",
      urbanFraction: 0.46,
      coldPoolSusceptibility: 0.08,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "17775": {
      stationId: 17775,
      nameTr: "Of Kıyı (TR-61 Öz İstasyonu)",
      lat: 40.9835,
      lon: 40.3319,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17775],
      subBasinId: "surmene_of_hayrat_east_coast",
      urbanFraction: 0.46,
      coldPoolSusceptibility: 0.1,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18232": {
      stationId: 18232,
      nameTr: "Hayrat Yamaç",
      lat: 40.8888,
      lon: 40.3679,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18232],
      subBasinId: "surmene_of_hayrat_east_coast",
      urbanFraction: 0.24,
      coldPoolSusceptibility: 0.22,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18572": {
      stationId: 18572,
      nameTr: "Maçka Değirmendere Vadisi",
      lat: 40.8137,
      lon: 39.612,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18572],
      subBasinId: "macka_duzkoy_tonya_mid_valleys",
      urbanFraction: 0.28,
      coldPoolSusceptibility: 0.34,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18229": {
      stationId: 18229,
      nameTr: "Düzköy İç Yamaç Vadisi",
      lat: 40.8753,
      lon: 39.4239,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18229],
      subBasinId: "macka_duzkoy_tonya_mid_valleys",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.38,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "19350": {
      stationId: 19350,
      nameTr: "Tonya İç Yamaç Vadisi",
      lat: 40.8861,
      lon: 39.2912,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19350],
      subBasinId: "macka_duzkoy_tonya_mid_valleys",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.4,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "18571": {
      stationId: 18571,
      nameTr: "Köprübaşı Manahoz Yamaç Vadisi",
      lat: 40.8085,
      lon: 40.1237,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18571],
      subBasinId: "macka_duzkoy_tonya_mid_valleys",
      urbanFraction: 0.18,
      coldPoolSusceptibility: 0.42,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "19246": {
      stationId: 19246,
      nameTr: "Çaykara – Solaklı Alt Vadisi",
      lat: 40.7514,
      lon: 40.2432,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19246],
      subBasinId: "macka_duzkoy_tonya_mid_valleys",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.42,
      verticalStratumRole: "mid_slope",
      excludeFromCenterHeadline: true
    },
    "17714": {
      stationId: 17714,
      nameTr: "Uzungöl (Haldizen Yüksek Vadisi)",
      lat: 40.6195,
      lon: 40.2925,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17714],
      subBasinId: "uzungol_zigana_haldizen_alpine",
      urbanFraction: 0.08,
      coldPoolSusceptibility: 0.52,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    }
  },
  verticalProfileSpec: {
    piecewiseKnotsM: [
      HYPSO_TR_61.bands[0].elevationM,
      HYPSO_TR_61.bands[1].elevationM,
      HYPSO_TR_61.bands[2].elevationM,
      HYPSO_TR_61.bands[3].elevationM
    ],
    maxPhysicalPeakM: HYPSO_TR_61.maxPhysicalPeakM,
    snowElevationBands: HYPSO_TR_61.bands
  },
  waterBodies: [
    {
      id: "east_black_sea_trabzon_shelf",
      labelTr: "Doğu Karadeniz (Yoroz Burnu – Trabzon Körfezi – Sürmene/Of Kıta Sahanlığı)",
      kind: "open_sea",
      mgmMarineStationIds: [17038, 17463, 17464, 17465, 17626],
      sampleCoord: { lat: 41.16, lon: 39.78 },
      useOpenMeteoMarineApi: true,
      surfaceElevationM: 0,
      freezingPointC: -1.0,
      monthlyWaterTempNormalsC: MONTHLY_EAST_BLACK_SEA_SST_TR_61,
      subBasinInfluenceWeights: {
        besikduzu_vakfikebir_west_yoroz: 0.96,
        yoroz_lee_akcaabat_ortahisar_bay: 0.9,
        surmene_of_hayrat_east_coast: 0.97,
        macka_duzkoy_tonya_mid_valleys: 0.5,
        uzungol_zigana_haldizen_alpine: 0.34
      },
      onshoreWindSectorDeg: { fromDeg: 335, toDeg: 50 },
      effectiveFetchKm: 560,
      convectiveInstabilityUpperHpa: 850,
      dekWatchDeltaTC: 11.5,
      dekHeavyDeltaTC: 14.2,
      seaBreezeSpec: {
        activeMonths: [5, 9],
        sectorDeg: { fromDeg: 340, toDeg: 45 },
        maxInlandPenetrationKm: 20,
        maxCoolingAmplitudeC: 3.6
      }
    }
  ],
  directionalBarriers: [
    {
      id: "yoroz_cape_shadow_and_degirmendere_foehn_barrier",
      labelTr: "Yoroz Burnu Karayel Mikro-Gölgesi & Zigana–Değirmendere Güneyli Trabzon Fönü",
      effectiveBarrierHeightM: 2250,
      crestPressureHpa: 750,
      applicableSubBasins: [
        "yoroz_lee_akcaabat_ortahisar_bay",
        "macka_duzkoy_tonya_mid_valleys"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 160, toDeg: 215 },
        minCrossCrestSpeedMs: 6.5,
        minFroudeNumber: 0.76,
        sourcePlateauElevationM: 1850,
        maxTargetElevationM: 450,
        maxWarmingCapC: 9.2,
        subCloudVirgaFactor: 0.64,
        wetCutoffMmHr: 0.3
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 340, toDeg: 45 },
        minOnshoreOrUpslopeSpeedMs: 4.5,
        coastalFrictionalConvergenceBoost: 0.24,
        maxPrecipMultiplierCap: 1.48
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 270, toDeg: 315 },
        precipAttenuationFactor: 0.66
      }
    },
    {
      id: "west_yoroz_and_east_of_exposed_orographic_wall",
      labelTr: "Beşikdüzü–Sis Dağı (Batı) & Sürmene–Of–Uzungöl–Soğanlı (Doğu) Açık Karayel/Yıldız Duvarı",
      effectiveBarrierHeightM: 3100,
      crestPressureHpa: 700,
      applicableSubBasins: [
        "besikduzu_vakfikebir_west_yoroz",
        "surmene_of_hayrat_east_coast",
        "uzungol_zigana_haldizen_alpine"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 160, toDeg: 215 },
        minCrossCrestSpeedMs: 7.5,
        minFroudeNumber: 0.8,
        sourcePlateauElevationM: 1900,
        maxTargetElevationM: 400,
        maxWarmingCapC: 8.4,
        subCloudVirgaFactor: 0.56,
        wetCutoffMmHr: 0.35
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 285, toDeg: 40 },
        minOnshoreOrUpslopeSpeedMs: 4.5,
        coastalFrictionalConvergenceBoost: 0.28,
        maxPrecipMultiplierCap: 1.66
      }
    }
  ],
  venturiCorridors: [
    {
      id: "degirmendere_macka_foehn_chute",
      labelTr: "Zigana – Maçka – Değirmendere – Trabzon (LTCG) Güneyli Fön Oluk Jeti",
      centerCoord: { lat: 40.89, lon: 39.68 },
      influenceRadiusKm: 18,
      channelAxisFromDeg: 185,
      bidirectional: true,
      sectorHalfWidthDeg: 28,
      speedMultiplier: 1.36,
      gustMultiplier: 1.52,
      suppressesNocturnalInversion: true
    },
    {
      id: "yoroz_cape_coastal_deflection_jet",
      labelTr: "Yoroz Burnu Kıyı Sapma ve Hamle Jeti",
      centerCoord: { lat: 41.095, lon: 39.4208 },
      influenceRadiusKm: 16,
      channelAxisFromDeg: 295,
      bidirectional: false,
      sectorHalfWidthDeg: 32,
      speedMultiplier: 1.3,
      gustMultiplier: 1.42,
      suppressesNocturnalInversion: true
    }
  ],
  inversionAndWedgeSpec: {
    basinFloorElevationM: 25,
    coldPoolMaxDepthM: 140,
    topographicEnclosureIndex: 0.4,
    deltaPressureTopHpa: 20,
    snowAlbedoFeedback: {
      snowDepthTriggerCm: 4,
      maxExtraRadiativeCoolingC: 3.0
    },
    persistentStratusLock: {
      enabled: true,
      daytimeSolarDampingFactor: 0.34
    }
  },
  aridAndSevereDrivers: {
    dustTransportSusceptibility: 0.28,
    invertedVDryMicroburstSusceptibility: 0.26,
    coastalWaterspoutSusceptibility: 0.82
  },
  stencil9Points: [
    {
      key: "target_trabzon_ortahisar_center",
      labelTr: "Trabzon Merkez (Ortahisar / Boztepe Eteği 39m — WMO 17038)",
      lat: 40.9985,
      lon: 39.7649,
      elevationM: 39,
      role: "target"
    },
    {
      key: "marine_north_trabzon_direct_fetch",
      labelTr: "Trabzon Kuzey Karadeniz Açığı (Yıldız/Poyraz Doğrudan Deniz Etkisi)",
      lat: 41.24,
      lon: 39.78,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "marine_nw_yoroz_upwind",
      labelTr: "Yoroz Batısı Kuzeybatı Karadeniz Açığı (Karayel Girişi)",
      lat: 41.22,
      lon: 39.2,
      elevationM: 0,
      role: "marine_upwind"
    },
    {
      key: "orographic_yoroz_cape_shield",
      labelTr: "Yoroz Burnu / Çarşıbaşı Siperi (41.095N, 39.421E)",
      lat: 41.078,
      lon: 39.418,
      elevationM: 185,
      role: "orographic_wall"
    },
    {
      key: "corridor_besikduzu_west_exposed",
      labelTr: "Beşikdüzü Karayel Açık Kıyı (12m)",
      lat: 41.045,
      lon: 39.2328,
      elevationM: 12,
      role: "corridor"
    },
    {
      key: "corridor_of_east_exposed",
      labelTr: "Of – Sürmene Doğu Yağış Koridoru (6m)",
      lat: 40.968,
      lon: 40.325,
      elevationM: 18,
      role: "corridor"
    },
    {
      key: "foehn_macka_degirmendere",
      labelTr: "Maçka – Değirmendere Güneyli Fön Oluğu (363m)",
      lat: 40.8137,
      lon: 39.612,
      elevationM: 363,
      role: "foehn_windward"
    },
    {
      key: "orographic_uzungol_haldizen",
      labelTr: "Uzungöl / Haldizen Yüksek Vadisi (1.090m)",
      lat: 40.6195,
      lon: 40.2925,
      elevationM: 1090,
      role: "orographic_wall"
    },
    {
      key: "orographic_cakirgol_zigana_crest",
      labelTr: "Zigana Kuzey / Çakırgöl Zirve Kuşağı (2.050m)",
      lat: 40.685,
      lon: 39.685,
      elevationM: 2050,
      role: "orographic_wall"
    }
  ],
  qcAndMosBounds: {
    minPlausibleTempC: -21.0,
    maxPlausibleTempC: 41.5,
    minPlausibleMslpHpa: 980,
    maxPlausibleMslpHpa: 1044,
    kalmanTempBiasCapC: 6.5
  },
  urbanHeatIsland: Object.freeze({
    maxNocturnalUhiC: 2.5,
    referenceUrbanFraction: 0.72,
    coldBasinAirportIcaos: TR_61_BESPOKE_META.allowedMetarIcaos
  }),
  customColumnPhysicsHook: evaluateTrabzonCustomColumnPhysics
};

export const SPEC_TR_61: ProvinceSpec = Object.freeze<ProvinceSpec>(RAW_PROVINCE_SPEC_TR_61);
export const PROVINCE_SPEC_TR_61: ProvinceSpec = SPEC_TR_61;

/**
 * Trabzon'un üç karakteristik sinoptik rejimini `PROVINCE_SPEC_TR_61` ile hesaplar:
 *  1. Batılı/Karayel (`270°–315°`): Yoroz Burnu doğusundaki Trabzon Merkez (`LTCG`) kısmi gölgede (`0.66x`)
 *     kalırken Beşikdüzü ve Of açık kıyı çarpanı (`>1.4x`) alır.
 *  2. Kuzey/Kuzeydoğu (`340°–45°` Yıldız/Poyraz): Trabzon Merkez gölgeden çıkarak doğrudan denizel upslope (`1.48x`) alır.
 *  3. Güneyli (`160°–215°`): Değirmendere/Maçka vadi oluğundan Trabzon Merkez'e `+7..+9.2°C` kuru fön patlaması iner.
 */
export function evaluateTrabzonYorozAndFoehnResponse(params: {
  windFromDirDeg: number;
  windSpeedMs: number;
  basePrecipMmHr: number;
  baseTempC: number;
}): {
  trabzonMerkezPrecipMmHr: number;
  besikduzuPrecipMmHr: number;
  ofEastPrecipMmHr: number;
  trabzonFoehnWarmingC: number;
  trabzonAdjustedTempC: number;
  isYorozShadowActive: boolean;
} {
  const bayBarrier = PROVINCE_SPEC_TR_61.directionalBarriers[0];
  const exposedBarrier = PROVINCE_SPEC_TR_61.directionalBarriers[1];

  let trabzonMult = 1.0;
  let exposedMult = 1.0;
  let trabzonFoehnWarmingC = 0;
  let isYorozShadowActive = false;

  if (
    bayBarrier.rainShadowSpec &&
    isSectorMatch(
      params.windFromDirDeg,
      bayBarrier.rainShadowSpec.shadowedWindFromSectorDeg
    )
  ) {
    isYorozShadowActive = true;
    trabzonMult = bayBarrier.rainShadowSpec.precipAttenuationFactor;
  } else if (
    bayBarrier.upslopeSpec.enabled &&
    isSectorMatch(params.windFromDirDeg, bayBarrier.upslopeSpec.windFromSectorDeg) &&
    params.windSpeedMs >= bayBarrier.upslopeSpec.minOnshoreOrUpslopeSpeedMs
  ) {
    trabzonMult = bayBarrier.upslopeSpec.maxPrecipMultiplierCap;
  } else if (
    bayBarrier.foehnSpec.enabled &&
    isSectorMatch(params.windFromDirDeg, bayBarrier.foehnSpec.windFromSectorDeg) &&
    params.windSpeedMs >= bayBarrier.foehnSpec.minCrossCrestSpeedMs
  ) {
    const ramp = Math.min(
      1,
      0.75 + (params.windSpeedMs - bayBarrier.foehnSpec.minCrossCrestSpeedMs) / 16.0
    );
    trabzonFoehnWarmingC = bayBarrier.foehnSpec.maxWarmingCapC * ramp;
    trabzonMult = 0.25;
  }

  if (
    exposedBarrier.upslopeSpec.enabled &&
    isSectorMatch(params.windFromDirDeg, exposedBarrier.upslopeSpec.windFromSectorDeg) &&
    params.windSpeedMs >= exposedBarrier.upslopeSpec.minOnshoreOrUpslopeSpeedMs
  ) {
    exposedMult = exposedBarrier.upslopeSpec.maxPrecipMultiplierCap;
  } else if (trabzonFoehnWarmingC > 0) {
    exposedMult = 0.3;
  }

  return {
    trabzonMerkezPrecipMmHr: params.basePrecipMmHr * trabzonMult,
    besikduzuPrecipMmHr: params.basePrecipMmHr * exposedMult,
    ofEastPrecipMmHr: params.basePrecipMmHr * exposedMult,
    trabzonFoehnWarmingC,
    trabzonAdjustedTempC: params.baseTempC + trabzonFoehnWarmingC,
    isYorozShadowActive
  };
}

export default PROVINCE_SPEC_TR_61;
