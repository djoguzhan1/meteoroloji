import { TR81_CLIMATOLOGY_1991_2020 } from "../climatology-1991-2020";
import { TR81_HYPSOMETRIC_PROFILES } from "../hypsometric-bands-tr81";
import { MGM_STATION_DEM_BY_ISTNO } from "../mgm-dem-repair";
import type {
  ProvinceCustomColumnPhysicsAdjustment,
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../types";

const CLIM_TR_26 = TR81_CLIMATOLOGY_1991_2020["TR-26"];
const HYPSO_TR_26 = TR81_HYPSOMETRIC_PROFILES["TR-26"];

export const TR_26_BESPOKE_MODIFIERS = Object.freeze({
  allowedMetarIcaos: ["LTBY", "LTBI"] as const,
  coldBasinAirportIcaos: ["LTBY", "LTBI"] as const,
  saricakayaPorsukMaxCoupling: 0.06,
  porsukSnowFloorTempC: -26.0
});

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function normalizeDeg360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

function isWindInSector(
  dirDeg: number,
  sector: { readonly fromDeg: number; readonly toDeg: number }
): boolean {
  const d = normalizeDeg360(dirDeg);
  const f = normalizeDeg360(sector.fromDeg);
  const t = normalizeDeg360(sector.toDeg);
  return f <= t ? d >= f && d <= t : d >= f || d <= t;
}

/**
 * ATMOS v5.0 — 12. Özel İl Kolon Fiziği Kancası: TR-26 Eskişehir
 *
 * Üç katmanlı keskin mezo-ölçek dikey ve havza ayrışmasını saf (pure) kolon fiziğiyle modeller:
 *  1. `SAKARYA_SARICAKAYA_MICRO_MED` (`Sarıcakaya 18091: 220 m`, `Mihalgazi 19372: 236 m`, `targetElevationM <= 420 m`):
 *     - Yaz / sıcak dönem gündüzlerinde derin Orta Sakarya kireçtaşı kanyonunda adyabatik sıkışma
 *       (`~568 m` plato farkı) + kanyon duvarı duyulur ısı kapanı ile süper-ısınma (`+49.5 °C` Türkiye rekoru).
 *     - Kışın `1,826 m` Sündiken (Bozdağ) kuzey kalkanı sayesinde Porsuk ayaz/kar çanağına kıyasla
 *       ılıman yağmur ve yükseltilmiş kar sınırı (`snowLineDeltaM > 0`).
 *  2. `PORSUK_BASIN_FROST_LOCK` (`Porsuk – Odunpazarı – Tepebaşı – Alpu – Çifteler`, `~765–960 m`):
 *     - Sakin kış gecelerinde kapalı çanak radyatif soğuması + kar örtüsü albedo geri beslemesi (`<-22 °C`),
 *       gündüzleri ise kalıcı stratus / donan sis (`persistentStratusLock`) güneş sönümlemesi.
 *  3. `SUNDIKEN_TURKMEN_OROGRAPHIC_SNOW` (`Sündiken Dağları, Mihalıççık 1,388 m, Türkmenbaba ~1,720 m, Han 1,234 m`):
 *     - Nemli kuzeyli/güneybatılı akışta orografik adyabatik/ıslak-termometre soğuması, yağış çarpanı artışı
 *       ve alçalan kar tutma sınırı (`snowLineDeltaM < 0`).
 */
export function evaluateEskisehirSakaryaPorsukColumnPhysics(
  ctx: ProvinceCustomColumnPhysicsContext
): ProvinceCustomColumnPhysicsAdjustment | null {
  const w850Safe = Number.isFinite(ctx.wind850SpeedKmh) ? ctx.wind850SpeedKmh : 0;
  const w10Safe = Number.isFinite(ctx.wind10mSpeedKmh) ? ctx.wind10mSpeedKmh : 0;
  const synopticDirDeg =
    w850Safe >= 8 ? ctx.wind850DirDeg : ctx.wind10mDirDeg;
  const effWindKmh = Math.max(w850Safe, w10Safe * 1.25);

  const isMicroMedSakaryaCanyon =
    ctx.subBasinId === "saricakaya_sakarya_microvalley" ||
    ctx.targetElevationM <= 420;

  // 1) Orta Sakarya Derin Mikro-Akdeniz Kanyonu (Sarıcakaya 220 m – Mihalgazi 236 m)
  if (isMicroMedSakaryaCanyon) {
    const canyonDepthFactor = clamp((440 - ctx.targetElevationM) / 220, 0.35, 1.0);
    const isSoutherlySundikenFoehn =
      (isWindInSector(synopticDirDeg, { fromDeg: 165, toDeg: 235 }) ||
        isWindInSector(ctx.wind10mDirDeg, { fromDeg: 170, toDeg: 230 })) &&
      effWindKmh >= 16;

    // 1A) Gündüz kanyon adyabatik süper-ısınması (+49.5 °C Sarıcakaya rekor rejimi & Sündiken güneyli fön çöküşü)
    if (
      !ctx.isNight &&
      ctx.localHour >= 9 &&
      ctx.localHour <= 19 &&
      ctx.precipMmHr < 0.15 &&
      ctx.cloudCoverPct <= 70
    ) {
      const diurnalPhase = Math.sin(
        clamp((ctx.localHour - 8) / 12, 0.15, 0.95) * Math.PI
      );
      const clearSkyFactor = clamp(1 - (ctx.cloudCoverPct / 100) * 0.65, 0.45, 1.0);
      const warmSeasonFactor =
        ctx.month >= 6 && ctx.month <= 9
          ? 1.28
          : ctx.month === 5 || ctx.month === 10
            ? 1.05
            : 0.72;
      const foehnDescentBonusC = isSoutherlySundikenFoehn
        ? clamp((effWindKmh - 14) / 26, 0.25, 1.15)
        : 0;

      const superHeatDeltaC = clamp(
        (1.45 + 2.35 * diurnalPhase * clearSkyFactor * canyonDepthFactor) *
          warmSeasonFactor +
          foehnDescentBonusC,
        1.15,
        5.1
      );
      const dewDropC = -clamp(0.35 + superHeatDeltaC * 0.32, 0.35, 1.85);
      const rhDropPct = -clamp(6.0 + superHeatDeltaC * 3.8, 6.0, 23.0);

      return {
        tempDeltaC: Number(superHeatDeltaC.toFixed(3)),
        dewPointDeltaC: Number(dewDropC.toFixed(3)),
        rhDeltaPct: Number(rhDropPct.toFixed(2)),
        precipMultiplier: isSoutherlySundikenFoehn ? 0.76 : 1.0,
        snowLineDeltaM: Math.round(240 + 110 * canyonDepthFactor),
        regimeTag: "SAKARYA_SARICAKAYA_MICRO_MED"
      };
    }

    // 1B) Kış / serin dönem Sündiken (1826 m) kuzey kalkanı: Porsuk donarken Sarıcakaya'da ılıman yağmur & yüksek kar sınırı
    const isCoolOrWinterSeason =
      ctx.month <= 4 ||
      ctx.month >= 11 ||
      ctx.temp2mC <= 9.0 ||
      (ctx.temp850C !== null && ctx.temp850C <= 3.0);

    if (isCoolOrWinterSeason) {
      const shieldBonusC = isWindInSector(synopticDirDeg, { fromDeg: 330, toDeg: 55 })
        ? 0.65
        : isSoutherlySundikenFoehn
          ? 0.95
          : 0.35;
      const mildCanyonWarmthC = clamp(
        1.35 + 1.45 * canyonDepthFactor + shieldBonusC,
        1.35,
        3.65
      );
      const snowLineLiftM = Math.round(
        clamp(230 + 130 * canyonDepthFactor + (ctx.precipMmHr >= 0.1 ? 35 : 0), 220, 390)
      );

      return {
        tempDeltaC: Number(mildCanyonWarmthC.toFixed(3)),
        rhDeltaPct: Number(
          (isSoutherlySundikenFoehn ? -7.5 : ctx.precipMmHr >= 0.1 ? 3.0 : -3.5).toFixed(2)
        ),
        precipMultiplier: isSoutherlySundikenFoehn
          ? 0.78
          : ctx.precipMmHr >= 0.1
            ? 1.06
            : 1.0,
        snowLineDeltaM: snowLineLiftM,
        regimeTag: "SAKARYA_SARICAKAYA_MICRO_MED"
      };
    }
  }

  // 2) Sündiken Dağları (1826 m), Mihalıççık (1388 m), Türkmenbaba (~1720 m) & Han (1234 m) Yüksek Orografik Kar Kuşağı
  const isHighOrographicSnowBelt =
    ctx.subBasinId === "sundiken_turkmen_ridges" || ctx.targetElevationM >= 1180;

  if (isHighOrographicSnowBelt) {
    const isCoolSynoptic =
      ctx.month <= 4 ||
      ctx.month >= 10 ||
      ctx.temp2mC <= 6.5 ||
      (ctx.temp850C !== null && ctx.temp850C <= 2.5);
    const isMoistUpslopeColumn =
      ctx.precipMmHr >= 0.1 || (ctx.cloudCoverPct >= 75 && ctx.relHumidityPct >= 74);
    const isUpslopeFlow =
      isWindInSector(synopticDirDeg, { fromDeg: 290, toDeg: 55 }) ||
      isWindInSector(synopticDirDeg, { fromDeg: 195, toDeg: 255 });

    if (isCoolSynoptic && isMoistUpslopeColumn && isUpslopeFlow && effWindKmh >= 14) {
      const windRamp = clamp((effWindKmh - 14) / 32, 0.25, 1.0);
      const elevRamp = clamp((ctx.targetElevationM - 1150) / 650, 0.25, 1.0);
      const orogCoolC = -clamp(0.85 + 1.45 * (0.55 * elevRamp + 0.45 * windRamp), 0.85, 2.45);
      const precipBoost = clamp(1.16 + 0.26 * windRamp * (0.6 + 0.4 * elevRamp), 1.16, 1.42);
      const snowDropM = -Math.round(clamp(140 + 140 * (0.6 * elevRamp + 0.4 * windRamp), 140, 280));

      return {
        tempDeltaC: Number(orogCoolC.toFixed(3)),
        rhDeltaPct: Number(clamp(5.0 + Math.abs(orogCoolC) * 2.8, 5.0, 12.5).toFixed(2)),
        precipMultiplier: Number(precipBoost.toFixed(3)),
        snowLineDeltaM: snowDropM,
        windSpeedMultiplier: Number(clamp(1.1 + 0.14 * windRamp, 1.1, 1.24).toFixed(3)),
        windGustMultiplier: Number(clamp(1.16 + 0.16 * windRamp, 1.16, 1.32).toFixed(3)),
        regimeTag: "SUNDIKEN_TURKMEN_OROGRAPHIC_SNOW"
      };
    }
  }

  // 3) Porsuk – Alpu – Çifteler Kapalı Ayaz ve Donan Sis Çanağı (~755–960 m)
  const isClosedPorsukOrCiftelerPlain =
    ctx.subBasinId === "porsuk_frost_fog_basin" ||
    (ctx.subBasinId === "cifteler_sivrihisar_steppe" && ctx.targetElevationM <= 960);

  if (isClosedPorsukOrCiftelerPlain) {
    const isWinterFrostSeason =
      ctx.month <= 3 ||
      ctx.month >= 11 ||
      ctx.hasSnowpack === true ||
      ctx.temp2mC <= 4.0;
    const isWeakMixing =
      ctx.wind10mSpeedKmh <= 14 && ctx.wind850SpeedKmh <= 28 && ctx.precipMmHr < 0.2;

    if (isWinterFrostSeason && isWeakMixing) {
      const calmFactor = clamp(1 - ctx.wind10mSpeedKmh / 16, 0.25, 1.0);
      const porsukCoreFactor = ctx.subBasinId === "porsuk_frost_fog_basin" ? 1.0 : 0.84;

      // 3A) Açık/az bulutlu sakin kış gecesi radyatif soğuma + kar örtüsü albedo çöküşü (<-22 °C ayazı)
      if (ctx.isNight && ctx.cloudCoverPct <= 45) {
        const clearFactor = clamp(1 - ctx.cloudCoverPct / 55, 0.3, 1.0);
        const snowAlbedoExtraC = ctx.hasSnowpack ? 1.85 : 0;
        const frostCoolingC = -clamp(
          (1.35 + 1.55 * clearFactor * calmFactor + snowAlbedoExtraC) * porsukCoreFactor,
          1.15,
          4.65
        );

        return {
          tempDeltaC: Number(frostCoolingC.toFixed(3)),
          rhDeltaPct: Number(clamp(6.0 + Math.abs(frostCoolingC) * 2.6, 6.0, 18.0).toFixed(2)),
          windSpeedMultiplier: 0.82,
          windGustMultiplier: 0.86,
          regimeTag: "PORSUK_BASIN_FROST_LOCK"
        };
      }

      // 3B) Gündüz kalıcı stratus / donan sis güneş sönümlemesi (persistentStratusLock)
      if (
        !ctx.isNight &&
        (ctx.cloudCoverPct >= 75 || ctx.relHumidityPct >= 86) &&
        ctx.temp2mC <= 4.5
      ) {
        const stratusSolarDampingC = -clamp(
          (1.15 + 1.15 * calmFactor + (ctx.hasSnowpack ? 0.55 : 0)) * porsukCoreFactor,
          1.05,
          2.85
        );

        return {
          tempDeltaC: Number(stratusSolarDampingC.toFixed(3)),
          rhDeltaPct: Number(clamp(5.0 + Math.abs(stratusSolarDampingC) * 2.8, 5.0, 14.0).toFixed(2)),
          windSpeedMultiplier: 0.85,
          windGustMultiplier: 0.88,
          regimeTag: "PORSUK_BASIN_FROST_LOCK"
        };
      }
    }
  }

  return null;
}

/**
 * ATMOS v5.0 — Wave 3B / 3C (REG-13) Bespoke Microclimate Spec: TR-26 Eskişehir
 *  - 12. Özel İl Kolon Fiziği Kancası (`customColumnPhysicsHook: evaluateEskisehirSakaryaPorsukColumnPhysics`)
 *  - `AUD02-DEF-01` Sarıcakaya (`18091`, 220 m, `+49.5 °C` Türkiye resmi rekoru) için `maxPlausibleTempC: 50.5`
 *  - `AUD02-DEF-05 / DEF-06` `urbanHeatIsland` (`["LTBY", "LTBI"]`) + sayısal havalimanı ikizleri (`17123`, `17124`) merkez yalıtımı (`17126` Odunpazarı merkezde açık!)
 */
export const SPEC_TR_26: ProvinceSpec = Object.freeze<ProvinceSpec>({
  provinceCode: "TR-26",
  plateCode: 26,
  slug: "eskisehir",
  nameTr: "Eskişehir",
  region: "CENTRAL_ANATOLIA",
  climateRegion: "IC_ANADOLU",
  calibrationTier: "TIER_A_WMO",
  donorCluster: "CENTRAL_ANATOLIA_BASIN",
  icaoWhitelist: ["LTBY", "LTBI"],
  domainBounds: {
    minLat: 39.0433,
    maxLat: 40.1872,
    minLon: 29.9883,
    maxLon: 32.0115
  },
  primaryCenter: {
    mgmMerkezId: 92601,
    mgmIstNo: 17126,
    mgmSaatlikIstNo: 17126,
    mgmGunlukIstNo: 92601,
    wmoId: "17124",
    lat: 39.7656,
    lon: 30.5502,
    demVerifiedElevationM: 788,
    subBasinId: "porsuk_frost_fog_basin",
    urbanFraction: 0.7,
    monthlyTmaxNormalsC: CLIM_TR_26.tmaxC,
    monthlyTminNormalsC: CLIM_TR_26.tminC
  },
  curatedSubLocations: [
    {
      id: "tr-26-saricakaya-mihalgazi",
      name: "Sarıcakaya – Mihalgazi Orta Sakarya Vadisi (220 m)",
      role: "plain",
      lat: 40.0422,
      lon: 30.6136,
      elevationM: 220
    },
    {
      id: "tr-26-alpu-porsuk",
      name: "Alpu – Porsuk Ayaz ve Sis Ovası",
      role: "plain",
      lat: 39.7661,
      lon: 30.9556,
      elevationM: 771
    },
    {
      id: "tr-26-sivrihisar",
      name: "Sivrihisar Bozkır Eşiği",
      role: "foothill",
      lat: 39.4455,
      lon: 31.5278,
      elevationM: 1065
    },
    {
      id: "tr-26-mihaliccik-sundiken",
      name: "Mihalıççık – Sündiken Dağları Sırtı",
      role: "summit",
      lat: 39.8733,
      lon: 31.4889,
      elevationM: 1388
    },
    {
      id: "tr-26-turkmenbaba-zirve",
      name: "Türkmenbaba / Kalabak Yüksek Kuşak (~1800 m)",
      role: "summit",
      lat: 39.56,
      lon: 30.38,
      elevationM: 1720
    }
  ],
  subBasins: [
    {
      id: "porsuk_frost_fog_basin",
      labelTr: "Porsuk Ovası Kapalı Ayaz ve Donan Sis Çanağı (Tepebaşı – Odunpazarı – Alpu – Beylikova)",
      polygonOrBbox: {
        minLat: 39.68,
        maxLat: 39.88,
        minLon: 30.32,
        maxLon: 31.24
      },
      elevationRangeM: [755, 835],
      defaultZone: "urban_plain",
      defaultUrbanFraction: 0.7
    },
    {
      id: "saricakaya_sakarya_microvalley",
      labelTr: "Sarıcakaya – Mihalgazi Orta Sakarya Derin Vadi Mikrokliması (~207–420 m)",
      polygonOrBbox: {
        minLat: 39.98,
        maxLat: 40.16,
        minLon: 30.42,
        maxLon: 30.88
      },
      elevationRangeM: [195, 420],
      defaultZone: "graben_valley",
      defaultUrbanFraction: 0.26
    },
    {
      id: "inonu_west_threshold",
      labelTr: "İnönü Batı Geçit Havzası",
      polygonOrBbox: {
        minLat: 39.74,
        maxLat: 39.92,
        minLon: 30.02,
        maxLon: 30.32
      },
      elevationRangeM: [800, 1020],
      defaultZone: "high_plateau",
      defaultUrbanFraction: 0.28
    },
    {
      id: "cifteler_sivrihisar_steppe",
      labelTr: "Çifteler – Mahmudiye – Seyitgazi – Sivrihisar – Günyüzü Yukarı Sakarya Bozkırı",
      polygonOrBbox: {
        minLat: 39.2,
        maxLat: 39.66,
        minLon: 30.62,
        maxLon: 31.98
      },
      elevationRangeM: [840, 1180],
      defaultZone: "arid_steppe",
      defaultUrbanFraction: 0.24
    },
    {
      id: "sundiken_turkmen_ridges",
      labelTr: "Sündiken Dağları, Türkmenbaba & Yazılıkaya/Han (~1200–1826 m) Yüksek Kar Kuşağı",
      polygonOrBbox: {
        minLat: 39.12,
        maxLat: 39.96,
        minLon: 30.22,
        maxLon: 31.65
      },
      elevationRangeM: [1200, 1826],
      defaultZone: "alpine_summit",
      defaultUrbanFraction: 0.04
    }
  ],
  barrierCouplingMatrix: {
    porsuk_frost_fog_basin: {
      porsuk_frost_fog_basin: 1.0,
      saricakaya_sakarya_microvalley: 0.06,
      inonu_west_threshold: 0.54,
      cifteler_sivrihisar_steppe: 0.46,
      sundiken_turkmen_ridges: 0.22
    },
    saricakaya_sakarya_microvalley: {
      porsuk_frost_fog_basin: 0.06,
      saricakaya_sakarya_microvalley: 1.0,
      inonu_west_threshold: 0.12,
      cifteler_sivrihisar_steppe: 0.05,
      sundiken_turkmen_ridges: 0.24
    },
    inonu_west_threshold: {
      porsuk_frost_fog_basin: 0.54,
      saricakaya_sakarya_microvalley: 0.12,
      inonu_west_threshold: 1.0,
      cifteler_sivrihisar_steppe: 0.34,
      sundiken_turkmen_ridges: 0.38
    },
    cifteler_sivrihisar_steppe: {
      porsuk_frost_fog_basin: 0.46,
      saricakaya_sakarya_microvalley: 0.05,
      inonu_west_threshold: 0.34,
      cifteler_sivrihisar_steppe: 1.0,
      sundiken_turkmen_ridges: 0.26
    },
    sundiken_turkmen_ridges: {
      porsuk_frost_fog_basin: 0.22,
      saricakaya_sakarya_microvalley: 0.24,
      inonu_west_threshold: 0.38,
      cifteler_sivrihisar_steppe: 0.26,
      sundiken_turkmen_ridges: 1.0
    }
  },
  stationOverrides: {
    "17126": {
      stationId: 17126,
      nameTr: "Eskişehir Bölge – Odunpazarı (Birincil Merkez)",
      lat: 39.7656,
      lon: 30.5502,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17126],
      subBasinId: "porsuk_frost_fog_basin",
      urbanFraction: 0.7,
      coldPoolSusceptibility: 0.68,
      verticalStratumRole: "basin_floor"
    },
    "17123": {
      stationId: 17123,
      nameTr: "Eskişehir Hasan Polatkan Havalimanı (MGM 17123 / LTBY)",
      lat: 39.8119,
      lon: 30.5287,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17123],
      subBasinId: "porsuk_frost_fog_basin",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.86,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "17124": {
      stationId: 17124,
      nameTr: "Eskişehir Hava Meydanı (WMO 17124 / LTBI)",
      lat: 39.7833,
      lon: 30.5667,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[17124],
      subBasinId: "porsuk_frost_fog_basin",
      urbanFraction: 0.28,
      coldPoolSusceptibility: 0.84,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    LTBY: {
      stationId: "LTBY",
      nameTr: "Eskişehir Hasan Polatkan Havalimanı (Porsuk Ayaz Tabanı)",
      lat: 39.8119,
      lon: 30.5287,
      demElevationM: 789,
      subBasinId: "porsuk_frost_fog_basin",
      urbanFraction: 0.22,
      coldPoolSusceptibility: 0.86,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    LTBI: {
      stationId: "LTBI",
      nameTr: "Eskişehir Hava Meydanı (Porsuk Ovası)",
      lat: 39.7841,
      lon: 30.5821,
      demElevationM: 785,
      subBasinId: "porsuk_frost_fog_basin",
      urbanFraction: 0.28,
      coldPoolSusceptibility: 0.84,
      verticalStratumRole: "basin_floor",
      excludeFromCenterHeadline: true
    },
    "18091": {
      stationId: 18091,
      nameTr: "Sarıcakaya (Orta Sakarya Mikro-Akdeniz Vadisi — +49.5°C Rekor İstasyonu)",
      lat: 40.0422,
      lon: 30.6136,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18091],
      subBasinId: "saricakaya_sakarya_microvalley",
      urbanFraction: 0.28,
      coldPoolSusceptibility: 0.2,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "19372": {
      stationId: 19372,
      nameTr: "Mihalgazi (Orta Sakarya Vadisi)",
      lat: 40.0263,
      lon: 30.5771,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[19372],
      subBasinId: "saricakaya_sakarya_microvalley",
      urbanFraction: 0.24,
      coldPoolSusceptibility: 0.22,
      verticalStratumRole: "coastal_or_gap",
      excludeFromCenterHeadline: true
    },
    "18092": {
      stationId: 18092,
      nameTr: "Mihalıççık (Sündiken Sırtı)",
      lat: 39.8733,
      lon: 31.4889,
      demElevationM: MGM_STATION_DEM_BY_ISTNO[18092],
      subBasinId: "sundiken_turkmen_ridges",
      urbanFraction: 0.14,
      coldPoolSusceptibility: 0.26,
      verticalStratumRole: "alpine_snow",
      excludeFromCenterHeadline: true
    }
  },
  verticalProfileSpec: {
    piecewiseKnotsM: [220, 788, 1220, 1720],
    maxPhysicalPeakM: 1826,
    snowElevationBands: HYPSO_TR_26.bands
  },
  waterBodies: [],
  directionalBarriers: [
    {
      id: "SUNDIKEN_SAKARYA_UPSLOPE_FOEHN",
      labelTr: "Sündiken / Bozdağ (1826 m) Orta Sakarya Fön ve Kuzey Orografik Kuşağı",
      effectiveBarrierHeightM: 1826,
      crestPressureHpa: 800,
      applicableSubBasins: [
        "saricakaya_sakarya_microvalley",
        "sundiken_turkmen_ridges"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 175, toDeg: 230 },
        minCrossCrestSpeedMs: 9.5,
        minFroudeNumber: 0.44,
        sourcePlateauElevationM: 820,
        maxTargetElevationM: 450,
        maxWarmingCapC: 3.4,
        subCloudVirgaFactor: 0.25,
        wetCutoffMmHr: 0.8
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 335, toDeg: 45 },
        minOnshoreOrUpslopeSpeedMs: 5.0,
        coastalFrictionalConvergenceBoost: 1.24,
        maxPrecipMultiplierCap: 1.42
      }
    },
    {
      id: "SUNDIKEN_PORSUK_LEE_SHADOW",
      labelTr: "Sündiken Dağları Güney Porsuk Ovası Yağış Gölgesi",
      effectiveBarrierHeightM: 1826,
      crestPressureHpa: 800,
      applicableSubBasins: ["porsuk_frost_fog_basin"],
      foehnSpec: {
        enabled: false,
        windFromSectorDeg: { fromDeg: 195, toDeg: 240 },
        minCrossCrestSpeedMs: 12.0,
        minFroudeNumber: 0.5,
        sourcePlateauElevationM: 900,
        maxTargetElevationM: 800,
        maxWarmingCapC: 1.5,
        subCloudVirgaFactor: 0.2,
        wetCutoffMmHr: 0.8
      },
      upslopeSpec: {
        enabled: false,
        windFromSectorDeg: { fromDeg: 295, toDeg: 335 },
        minOnshoreOrUpslopeSpeedMs: 6.0,
        coastalFrictionalConvergenceBoost: 1.12,
        maxPrecipMultiplierCap: 1.18
      },
      rainShadowSpec: {
        shadowedWindFromSectorDeg: { fromDeg: 345, toDeg: 40 },
        precipAttenuationFactor: 0.82
      }
    },
    {
      id: "TURKMENBABA_SW_RIDGE",
      labelTr: "Türkmenbaba (~1800 m) Güneybatı Cephesel Kar Sırtı",
      effectiveBarrierHeightM: 1800,
      crestPressureHpa: 800,
      applicableSubBasins: [
        "inonu_west_threshold",
        "sundiken_turkmen_ridges"
      ],
      foehnSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 200, toDeg: 245 },
        minCrossCrestSpeedMs: 10.5,
        minFroudeNumber: 0.46,
        sourcePlateauElevationM: 960,
        maxTargetElevationM: 860,
        maxWarmingCapC: 2.1,
        subCloudVirgaFactor: 0.2,
        wetCutoffMmHr: 0.8
      },
      upslopeSpec: {
        enabled: true,
        windFromSectorDeg: { fromDeg: 295, toDeg: 350 },
        minOnshoreOrUpslopeSpeedMs: 5.0,
        coastalFrictionalConvergenceBoost: 1.2,
        maxPrecipMultiplierCap: 1.38
      }
    }
  ],
  venturiCorridors: [
    {
      id: "INONU_BOZUYUK_PORSUK_GATE",
      labelTr: "İnönü – Bozüyük Batı Rüzgar Eşiği",
      centerCoord: { lat: 39.8184, lon: 30.1243 },
      influenceRadiusKm: 20,
      channelAxisFromDeg: 285,
      bidirectional: true,
      sectorHalfWidthDeg: 28,
      speedMultiplier: 1.24,
      gustMultiplier: 1.35,
      suppressesNocturnalInversion: true
    },
    {
      id: "SIVRIHISAR_STEPPE_RIDGE_FLOW",
      labelTr: "Sivrihisar Açık Bozkır Rüzgar Geçidi",
      centerCoord: { lat: 39.4455, lon: 31.5278 },
      influenceRadiusKm: 22,
      channelAxisFromDeg: 35,
      bidirectional: true,
      sectorHalfWidthDeg: 30,
      speedMultiplier: 1.22,
      gustMultiplier: 1.32,
      suppressesNocturnalInversion: true
    }
  ],
  inversionAndWedgeSpec: {
    basinFloorElevationM: 765,
    coldPoolMaxDepthM: 320,
    topographicEnclosureIndex: 0.86,
    deltaPressureTopHpa: 850,
    snowAlbedoFeedback: {
      snowDepthTriggerCm: 3,
      maxExtraRadiativeCoolingC: 7.4
    },
    persistentStratusLock: {
      enabled: true,
      daytimeSolarDampingFactor: 0.52
    },
    shallowColdWedgeRule: {
      surfaceColdSectorDeg: { fromDeg: 350, toDeg: 75 },
      minWindShearVs850Deg: 60
    }
  },
  aridAndSevereDrivers: {
    dustTransportSusceptibility: 0.42,
    invertedVDryMicroburstSusceptibility: 0.56,
    coastalWaterspoutSusceptibility: 0.0
  },
  stencil9Points: [
    {
      key: "target_eskisehir_porsuk",
      labelTr: "Eskişehir Merkez – Porsuk Ovası (788 m)",
      lat: 39.7656,
      lon: 30.5502,
      elevationM: 788,
      role: "target"
    },
    {
      key: "microvalley_saricakaya",
      labelTr: "Sarıcakaya Derin Sakarya Vadisi (220 m)",
      lat: 40.0422,
      lon: 30.6136,
      elevationM: 220,
      role: "lee_shadow"
    },
    {
      key: "orog_sundiken_mihaliccik",
      labelTr: "Sündiken Dağları – Mihalıççık (1388 m)",
      lat: 39.8733,
      lon: 31.4889,
      elevationM: 1388,
      role: "orographic_wall"
    },
    {
      key: "orog_turkmenbaba_sw",
      labelTr: "Türkmenbaba Sırtı (1720 m)",
      lat: 39.56,
      lon: 30.38,
      elevationM: 1720,
      role: "orographic_wall"
    },
    {
      key: "gate_inonu_west",
      labelTr: "İnönü Batı Geçidi (833 m)",
      lat: 39.8184,
      lon: 30.1243,
      elevationM: 833,
      role: "corridor"
    },
    {
      key: "basin_alpu_east_porsuk",
      labelTr: "Alpu Doğu Porsuk Sis Tabanı (771 m)",
      lat: 39.7661,
      lon: 30.9556,
      elevationM: 771,
      role: "lee_shadow"
    },
    {
      key: "steppe_cifteler_sakarya",
      labelTr: "Çifteler Sakarya Başı (900 m)",
      lat: 39.3659,
      lon: 31.0209,
      elevationM: 900,
      role: "foehn_windward"
    },
    {
      key: "steppe_seyitgazi",
      labelTr: "Seyitgazi Eşiği (998 m)",
      lat: 39.4483,
      lon: 30.6978,
      elevationM: 998,
      role: "foehn_windward"
    },
    {
      key: "ridge_sivrihisar_se",
      labelTr: "Sivrihisar Bozkır Sırtı (1065 m)",
      lat: 39.4455,
      lon: 31.5278,
      elevationM: 1065,
      role: "corridor"
    }
  ],
  qcAndMosBounds: {
    minPlausibleTempC: -30,
    maxPlausibleTempC: 50.5,
    minPlausibleMslpHpa: 978,
    maxPlausibleMslpHpa: 1048,
    kalmanTempBiasCapC: 6.5
  },
  urbanHeatIsland: Object.freeze({
    maxNocturnalUhiC: 2.6,
    referenceUrbanFraction: 0.7,
    coldBasinAirportIcaos: Object.freeze(["LTBY", "LTBI"] as const)
  }),
  customColumnPhysicsHook: evaluateEskisehirSakaryaPorsukColumnPhysics
});

export const PROVINCE_SPEC_TR_26: ProvinceSpec = SPEC_TR_26;
export default PROVINCE_SPEC_TR_26;
