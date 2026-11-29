import { describe, expect, it } from "vitest";
import {
  blendKalmanCorrectedScalar,
  filterCompatibleKalmanStations,
  type ProvinceScopedLedgerStationPoint,
  trainKalmanMos
} from "../../lib/kalman-mos";
import {
  isIcaoAllowedForProvince,
  type MetarNetworkStation,
  type RawMetarRecord,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { computeTrDailyClimatologyNormal } from "../../lib/provinces/climatology-1991-2020";
import EMOS_CALIBRATION_TR_38 from "../../lib/provinces/emos-weights/tr-38";
import EMOS_CALIBRATION_TR_58 from "../../lib/provinces/emos-weights/tr-58";
import EMOS_CALIBRATION_TR_66 from "../../lib/provinces/emos-weights/tr-66";
import {
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  computeSectorAlignmentCos
} from "../../lib/provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import {
  resolveProvinceElevationBandSpecs,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_DEM_ELEVATION_REPAIR_BY_ISTNO,
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_38, {
  PROVINCE_SPEC_TR_38 as NAMED_TR_38,
  SPEC_TR_38,
  TR_38_KARASAZLIGI_ERCIYES_CONTRACT
} from "../../lib/provinces/specs/tr-38";
import PROVINCE_SPEC_TR_58, {
  PROVINCE_SPEC_TR_58 as NAMED_TR_58,
  SPEC_TR_58,
  TR_58_CONTINENTAL_FROST_AND_KELKIT_CONTRACT
} from "../../lib/provinces/specs/tr-58";
import PROVINCE_SPEC_TR_66, {
  PROVINCE_SPEC_TR_66 as NAMED_TR_66,
  SPEC_TR_66,
  TR_66_BOZOK_RIDGE_CONTRACT
} from "../../lib/provinces/specs/tr-66";
import type {
  DirectionalBarrierRule,
  ProvinceSpec,
  TrProvinceCode,
  VenturiCorridorRule
} from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";
import type { HybridModelSnapshot } from "../../lib/weather-types";

function makeUniformSnapshot(val: number): HybridModelSnapshot {
  return {
    ecmwfIfs: val,
    ecmwfAifs: val,
    icon: val,
    ukmo: val,
    meteofrance: val,
    gfs: val,
    gem: val,
    jma: val
  };
}

function isAngleInSector(
  deg: number,
  sector: { fromDeg: number; toDeg: number }
): boolean {
  const d = ((deg % 360) + 360) % 360;
  const from = ((sector.fromDeg % 360) + 360) % 360;
  const to = ((sector.toDeg % 360) + 360) % 360;
  if (from <= to) {
    return d >= from && d <= to;
  }
  return d >= from || d <= to;
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function angularDiffDeg(a: number, b: number): number {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

function evaluateVenturiAtPoint(
  corridor: VenturiCorridorRule,
  lat: number,
  lon: number,
  windFromDeg: number
): { active: boolean; speedMultiplier: number; gustMultiplier: number } {
  const distKm = haversineKm(
    lat,
    lon,
    corridor.centerCoord.lat,
    corridor.centerCoord.lon
  );
  if (distKm > corridor.influenceRadiusKm) {
    return { active: false, speedMultiplier: 1.0, gustMultiplier: 1.0 };
  }
  const forwardDiff = angularDiffDeg(windFromDeg, corridor.channelAxisFromDeg);
  const reverseDiff = angularDiffDeg(
    windFromDeg,
    (corridor.channelAxisFromDeg + 180) % 360
  );
  const aligned = corridor.bidirectional
    ? Math.min(forwardDiff, reverseDiff) <= corridor.sectorHalfWidthDeg
    : forwardDiff <= corridor.sectorHalfWidthDeg;

  if (!aligned) {
    return { active: false, speedMultiplier: 1.0, gustMultiplier: 1.0 };
  }
  return {
    active: true,
    speedMultiplier: corridor.speedMultiplier,
    gustMultiplier: corridor.gustMultiplier
  };
}

function evaluateBarrierRegimeForSubBasin(
  barriers: readonly DirectionalBarrierRule[],
  subBasinId: string,
  windFromDeg: number,
  crossSpeedMs: number,
  froudeNumber: number,
  targetElevM: number
): {
  foehnWarmingC: number;
  precipMultiplier: number;
} {
  let foehnWarmingC = 0;
  let precipMultiplier = 1.0;

  for (const b of barriers) {
    if (!b.applicableSubBasins.includes(subBasinId)) continue;

    if (
      b.foehnSpec.enabled &&
      isAngleInSector(windFromDeg, b.foehnSpec.windFromSectorDeg) &&
      crossSpeedMs >= b.foehnSpec.minCrossCrestSpeedMs &&
      froudeNumber >= b.foehnSpec.minFroudeNumber &&
      targetElevM <= b.foehnSpec.maxTargetElevationM
    ) {
      const descentKm = Math.max(
        0,
        (b.foehnSpec.sourcePlateauElevationM - targetElevM) / 1000
      );
      const rawWarm = Math.min(
        b.foehnSpec.maxWarmingCapC,
        Math.max(1.4, descentKm * 3.8 + 1.2)
      );
      foehnWarmingC = Math.max(foehnWarmingC, Number(rawWarm.toFixed(2)));
    }

    if (
      b.upslopeSpec.enabled &&
      isAngleInSector(windFromDeg, b.upslopeSpec.windFromSectorDeg) &&
      crossSpeedMs >= b.upslopeSpec.minOnshoreOrUpslopeSpeedMs
    ) {
      precipMultiplier = Math.max(
        precipMultiplier,
        b.upslopeSpec.maxPrecipMultiplierCap
      );
    }

    if (
      b.rainShadowSpec &&
      isAngleInSector(windFromDeg, b.rainShadowSpec.shadowedWindFromSectorDeg)
    ) {
      precipMultiplier = Math.min(
        precipMultiplier,
        b.rainShadowSpec.precipAttenuationFactor
      );
    }
  }

  return { foehnWarmingC, precipMultiplier };
}

/**
 * Simulates clear-sky snow-covered winter morning surface temperature across an inversion profile:
 * - Below `basinFloorElevationM + coldPoolMaxDepthM`, radiative + snow-albedo cooling deepens toward the basin floor.
 * - Above the inversion lid, free-troposphere thermal belt / standard cold-season lapse applies.
 */
function simulateWinterInversionColumnTempC(
  spec: ProvinceSpec,
  t850C: number,
  elevationM: number,
  coldPoolSusceptibility: number
): number {
  const inv = spec.inversionAndWedgeSpec;
  const lidElevationM = inv.basinFloorElevationM + inv.coldPoolMaxDepthM;
  const freeAtmAt1500mC = t850C;
  const freeAtmTempC = freeAtmAt1500mC - ((elevationM - 1500) / 1000) * 5.2;

  if (elevationM >= lidElevationM) {
    return Number(freeAtmTempC.toFixed(2));
  }

  const depthFraction = Math.max(
    0,
    Math.min(1, (lidElevationM - elevationM) / inv.coldPoolMaxDepthM)
  );
  const coldPoolDropC =
    (inv.snowAlbedoFeedback.maxExtraRadiativeCoolingC +
      6.0 * inv.topographicEnclosureIndex) *
    depthFraction *
    coldPoolSusceptibility;

  return Number((freeAtmTempC - coldPoolDropC).toFixed(2));
}

describe("Wave 3C — REG-15 (Doğu İç Anadolu Yüksek Ayaz Havzaları, Erciyes & Sivas–Kelkit Geçişi: TR-38 Kayseri, TR-58 Sivas, TR-66 Yozgat)", () => {
  const ALL_SPECS: readonly ProvinceSpec[] = [
    PROVINCE_SPEC_TR_38,
    PROVINCE_SPEC_TR_58,
    PROVINCE_SPEC_TR_66
  ];

  it("1. Üç ilin tamamı şema bütünlüğünü, donmuş (frozen) tekilliği, EMOS Tier-A WMO uyumunu, poligon aidiyetini ve MGM_STATION_DEM_BY_ISTNO birebir DEM/sahiplik eşitliğini sağlar", () => {
    expect(PROVINCE_SPEC_TR_38).toBe(NAMED_TR_38);
    expect(PROVINCE_SPEC_TR_58).toBe(NAMED_TR_58);
    expect(PROVINCE_SPEC_TR_66).toBe(NAMED_TR_66);
    expect(SPEC_TR_38).toBe(PROVINCE_SPEC_TR_38);
    expect(SPEC_TR_58).toBe(PROVINCE_SPEC_TR_58);
    expect(SPEC_TR_66).toBe(PROVINCE_SPEC_TR_66);

    expect(EMOS_CALIBRATION_TR_38.wmoStationId).toBe(
      PROVINCE_SPEC_TR_38.primaryCenter.wmoId
    );
    expect(EMOS_CALIBRATION_TR_58.wmoStationId).toBe(
      PROVINCE_SPEC_TR_58.primaryCenter.wmoId
    );
    expect(EMOS_CALIBRATION_TR_66.wmoStationId).toBe(
      PROVINCE_SPEC_TR_66.primaryCenter.wmoId
    );

    for (const spec of ALL_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.region).toBe("CENTRAL_ANATOLIA");
      expect(spec.climateRegion).toBe("IC_ANADOLU");
      expect(spec.calibrationTier).toBe("TIER_A_WMO");
      expect(spec.waterBodies).toEqual([]);
      expect(spec.icaoWhitelist).toEqual(
        TURKEY_ICAO_WHITELIST_BY_PROVINCE[spec.provinceCode]
      );
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.curatedSubLocations.length).toBeGreaterThanOrEqual(4);
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);

      // 4-düğümlü dikey profil ve TR81_HYPSOMETRIC_PROFILES[code].bands birebir eşitliği
      const knots = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(knots[0]).toBeLessThan(knots[1]);
      expect(knots[1]).toBeLessThan(knots[2]);
      expect(knots[2]).toBeLessThan(knots[3]);
      expect(knots[3]).toBeLessThanOrEqual(
        spec.verticalProfileSpec.maxPhysicalPeakM
      );

      const bands = spec.verticalProfileSpec.snowElevationBands;
      expect(bands).toEqual(TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands);
      expect(bands[0].elevationM).toBeLessThan(bands[1].elevationM);
      expect(bands[1].elevationM).toBeLessThan(bands[2].elevationM);
      expect(bands[2].elevationM).toBeLessThan(bands[3].elevationM);

      // Alt havza kuplaj matrisi [0, 1] aralığında ve köşegende 1.0 olmalıdır
      const subIds = spec.subBasins.map((sb) => sb.id);
      for (const a of subIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subIds) {
          const w = spec.barrierCouplingMatrix[a]?.[b];
          expect(w).toBeDefined();
          expect(w!).toBeGreaterThanOrEqual(0);
          expect(w!).toBeLessThanOrEqual(1);
        }
      }

      // Yönlü bariyerlerde aynı kural içinde rüzgârüstü (upslope) ve yağış gölgesi (rainShadow) sektörleri çakışmamalıdır
      for (const barrier of spec.directionalBarriers) {
        if (!barrier.upslopeSpec.enabled || !barrier.rainShadowSpec) continue;
        for (let deg = 0; deg < 360; deg += 5) {
          const upIn = computeSectorAlignmentCos(
            deg,
            barrier.upslopeSpec.windFromSectorDeg.fromDeg,
            barrier.upslopeSpec.windFromSectorDeg.toDeg
          ).inside;
          const rsIn = computeSectorAlignmentCos(
            deg,
            barrier.rainShadowSpec.shadowedWindFromSectorDeg.fromDeg,
            barrier.rainShadowSpec.shadowedWindFromSectorDeg.toDeg
          ).inside;
          expect(upIn && rsIn).toBe(false);
        }
      }

      // Birincil merkez, küratörlü alt konumlar ve tüm 9-nokta şablonları ilgili il sınırları içinde kalmalıdır
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        countryCode: "TR"
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      const unhintedCenterMeta = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenterMeta.subBasinId).toBe(spec.primaryCenter.subBasinId);
      expect(unhintedCenterMeta.centerSeaMaritimityIndex).toBe(0);
      expect(unhintedCenterMeta.targetSeaMaritimityIndex).toBe(0);

      for (const subLoc of spec.curatedSubLocations) {
        const unhintedRes = resolveProvinceCode({
          lat: subLoc.lat,
          lon: subLoc.lon
        });
        const subRes = resolveProvinceCode({
          lat: subLoc.lat,
          lon: subLoc.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(unhintedRes.provinceCode).toBe(spec.provinceCode);
        expect(subRes.provinceCode).toBe(spec.provinceCode);
      }

      for (const pt of spec.stencil9Points) {
        expect(pt.lat).toBeGreaterThanOrEqual(spec.domainBounds.minLat);
        expect(pt.lat).toBeLessThanOrEqual(spec.domainBounds.maxLat);
        expect(pt.lon).toBeGreaterThanOrEqual(spec.domainBounds.minLon);
        expect(pt.lon).toBeLessThanOrEqual(spec.domainBounds.maxLon);
        expect(
          resolveProvinceCode({ lat: pt.lat, lon: pt.lon }).provinceCode
        ).toBe(spec.provinceCode);
      }

      // Tüm sayısal stationOverrides istasyonları MGM sahiplik tablosunda aynı ile ait olmalı ve MGM_STATION_DEM_BY_ISTNO ile birebir DEM paritesi sağlamalıdır!
      for (const override of Object.values(spec.stationOverrides)) {
        expect(subIds).toContain(override.subBasinId);
        const istNo = Number(override.stationId);
        if (Number.isFinite(istNo)) {
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]).toBe(spec.provinceCode);
          expect(override.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[istNo]);
        }
        if (override.lat !== undefined && override.lon !== undefined) {
          expect(
            resolveProvinceCode({ lat: override.lat, lon: override.lon })
              .provinceCode
          ).toBe(spec.provinceCode);
        }
      }
    }
  });

  it("2. TR-38 Kayseri: Karasazlığı (1053–1094m) radyasyonel soğuk gölü & donan sis kilidi (-37.5°C / 1057 hPa), Erciyes (3917m / Tekir Kapı 2215m / Hacılar 1450m) terselme kesiti ve Uzunyayla (1550m) Sibirya koridoru", () => {
    expect(PROVINCE_SPEC_TR_38.primaryCenter.wmoId).toBe("17195");
    expect(PROVINCE_SPEC_TR_38.qcAndMosBounds.minPlausibleTempC).toBe(-37.5);
    expect(PROVINCE_SPEC_TR_38.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-37);
    expect(PROVINCE_SPEC_TR_38.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1057);
    expect(PROVINCE_SPEC_TR_38.verticalProfileSpec.piecewiseKnotsM).toEqual([
      1053, 1450, 2215, 3917
    ]);
    expect(PROVINCE_SPEC_TR_38.verticalProfileSpec.maxPhysicalPeakM).toBe(3917);

    // METAR güvenlik duvarı: Yalnızca LTAU serbest; Nevşehir LTAZ ve Sivas LTAR kesin yasak!
    expect(PROVINCE_SPEC_TR_38.icaoWhitelist).toEqual(["LTAU"]);
    expect(isIcaoAllowedForProvince("LTAU", "TR-38")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAZ", "TR-38")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAR", "TR-38")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAF", "TR-38")).toBe(false);

    // Erciyes Kayak Merkezi (18149) DEM onarım tablosuyla (2210m) tam uyumludur ve merkez manşetinden dışlanır
    expect(PROVINCE_SPEC_TR_38.stationOverrides["18149"]?.demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[18149]
    );
    expect(
      PROVINCE_SPEC_TR_38.stationOverrides["18149"]?.excludeFromCenterHeadline
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_38.stationOverrides["19185"]?.excludeFromCenterHeadline
    ).toBe(true);

    // Donan sis / alçak stratus kilidi ve güçlü radyasyonel soğuk havuz
    const inv = PROVINCE_SPEC_TR_38.inversionAndWedgeSpec;
    expect(inv.persistentStratusLock.enabled).toBe(true);
    expect(inv.persistentStratusLock.daytimeSolarDampingFactor).toBeLessThanOrEqual(
      0.6
    );
    expect(inv.topographicEnclosureIndex).toBeGreaterThanOrEqual(0.88);
    expect(TR_38_KARASAZLIGI_ERCIYES_CONTRACT.freezingFogStratusLockEnabled).toBe(
      true
    );

    // Termal terselme doğrulaması (T850 = -2°C açık kar örtülü Sibirya yüksek basıncı sabahı):
    // Karasazlığı (1053m, soğuk göl tabanı) << Hacılar/Hisarcık (1450m termal kuşak) ve Tekir Kapı (2215m) çanaktan daha ılık kalabilir!
    const tKarasazligiC = simulateWinterInversionColumnTempC(
      PROVINCE_SPEC_TR_38,
      -2.0,
      1053,
      PROVINCE_SPEC_TR_38.stationOverrides["17195"].coldPoolSusceptibility
    );
    const tHacilarSlopeC = simulateWinterInversionColumnTempC(
      PROVINCE_SPEC_TR_38,
      -2.0,
      1450,
      PROVINCE_SPEC_TR_38.stationOverrides["19185"].coldPoolSusceptibility
    );
    const tTekirKapiC = simulateWinterInversionColumnTempC(
      PROVINCE_SPEC_TR_38,
      -2.0,
      2215,
      PROVINCE_SPEC_TR_38.stationOverrides["18149"].coldPoolSusceptibility
    );

    expect(tHacilarSlopeC - tKarasazligiC).toBeGreaterThan(8.0);
    expect(tTekirKapiC).toBeGreaterThan(tKarasazligiC);

    // Pınarbaşı – Sarız Uzunyayla (~1550m) KD-DKD (68°) Sibirya soğuk koridoru rüzgar ivmelenmesi
    const uzunyaylaCorridor = PROVINCE_SPEC_TR_38.venturiCorridors.find(
      (c) => c.id === "uzunyayla_pinarbasi_siberian_chute"
    )!;
    expect(uzunyaylaCorridor).toBeDefined();
    const pinarbasiSiberiaFlow = evaluateVenturiAtPoint(
      uzunyaylaCorridor,
      38.7251,
      36.3904,
      65
    );
    expect(pinarbasiSiberiaFlow.active).toBe(true);
    expect(pinarbasiSiberiaFlow.speedMultiplier).toBeCloseTo(1.34, 2);
    expect(pinarbasiSiberiaFlow.gustMultiplier).toBeCloseTo(1.48, 2);

    // Kuzeyli (355°) kar sisteminde Erciyes yamacı yağış çarpanı (1.48x) vs Güneyli (195°) Lodos fön ısınması
    const erciyesNorthSnow = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_38.directionalBarriers,
      "erciyes_hacilar_tekir_volcanic_cone",
      355,
      8.5,
      0.9,
      2210
    );
    const kayseriSouthLodosFoehn = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_38.directionalBarriers,
      "karasazligi_kayseri_cold_basin",
      195,
      10.0,
      0.95,
      1094
    );
    expect(erciyesNorthSnow.precipMultiplier).toBeCloseTo(1.48, 2);
    expect(kayseriSouthLodosFoehn.foehnWarmingC).toBeGreaterThan(4.0);
  });

  it("3. TR-58 Sivas: Nuri Demirağ LTAR (1596m) 311m sırt farkı & manşet dışlaması, İmranlı–Kangal–Altınyayla (-38°C) ayaz bozkırı, Yıldız Dağı (2552m), Kelkit (817–995m) ve Divriği/Gürün Fırat kolu yalıtımı", () => {
    expect(PROVINCE_SPEC_TR_58.primaryCenter.wmoId).toBe("17090");
    expect(PROVINCE_SPEC_TR_58.primaryCenter.demVerifiedElevationM).toBe(1285);
    expect(PROVINCE_SPEC_TR_58.qcAndMosBounds.minPlausibleTempC).toBe(-38);
    expect(PROVINCE_SPEC_TR_58.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-38);
    expect(PROVINCE_SPEC_TR_58.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1058);
    expect(PROVINCE_SPEC_TR_58.qcAndMosBounds.maxPlausibleMslpHpa).toBeGreaterThanOrEqual(
      1056
    );
    expect(PROVINCE_SPEC_TR_58.qcAndMosBounds.kalmanTempBiasCapC).toBe(4.5);
    expect(
      TR_58_CONTINENTAL_FROST_AND_KELKIT_CONTRACT.kangalImranliExtremeFrostFloorC
    ).toBe(-38);

    // METAR güvenlik duvarı: Yalnızca LTAR serbest; komşu Tokat LTAW, Malatya LTAT, Erzincan LTCD yasak!
    expect(PROVINCE_SPEC_TR_58.icaoWhitelist).toEqual(["LTAR"]);
    expect(isIcaoAllowedForProvince("LTAR", "TR-58")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAW", "TR-58")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAT", "TR-58")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCD", "TR-58")).toBe(false);

    // KRİTİK AUD-02 KILIDI: Nuri Demirağ LTAR ve sayısal ikizi 17091 (1596m) primaryCenter.subBasinId dışında ayrı alt-havzadadır, coupling <= 0.58 ve excludeFromCenterHeadline: true!
    const ltarByIcao = PROVINCE_SPEC_TR_58.stationOverrides.LTAR;
    const ltarByMgm = PROVINCE_SPEC_TR_58.stationOverrides["17091"];
    expect(ltarByIcao).toBeDefined();
    expect(ltarByMgm).toBeDefined();
    expect(ltarByIcao.demElevationM).toBe(1596);
    expect(ltarByMgm.demElevationM).toBe(1596);
    expect(ltarByMgm.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17091]);
    expect(
      ltarByIcao.demElevationM -
        PROVINCE_SPEC_TR_58.primaryCenter.demVerifiedElevationM
    ).toBe(311);
    expect(ltarByIcao.subBasinId).not.toBe(
      PROVINCE_SPEC_TR_58.primaryCenter.subBasinId
    );
    expect(ltarByMgm.subBasinId).toBe(ltarByIcao.subBasinId);
    expect(
      PROVINCE_SPEC_TR_58.barrierCouplingMatrix[
        PROVINCE_SPEC_TR_58.primaryCenter.subBasinId
      ][ltarByIcao.subBasinId]
    ).toBeLessThanOrEqual(0.58);
    expect(
      PROVINCE_SPEC_TR_58.barrierCouplingMatrix[ltarByIcao.subBasinId][
        PROVINCE_SPEC_TR_58.primaryCenter.subBasinId
      ]
    ).toBeLessThanOrEqual(0.58);
    expect(ltarByIcao.excludeFromCenterHeadline).toBe(true);
    expect(ltarByMgm.excludeFromCenterHeadline).toBe(true);

    // Yıldız Dağı (18672 -> 1752m AWS, 2552m zirve) ve 18674 (1968m) DEM onarım uyumu
    expect(PROVINCE_SPEC_TR_58.stationOverrides["18672"]?.demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[18672]
    );
    expect(PROVINCE_SPEC_TR_58.stationOverrides["18674"]?.demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[18674]
    );
    expect(
      PROVINCE_SPEC_TR_58.curatedSubLocations.find(
        (s) => s.id === "sivas-yildiz-dagi-kayak-tr"
      )?.elevationM
    ).toBe(2552);

    // İmranlı (18470), Kangal (17762), Altınyayla (18466) ayaz bozkırı yüksek soğuk-havuz duyarlılığına (>= 0.92) sahiptir
    for (const frostId of ["18470", "17762", "18466"]) {
      const st = PROVINCE_SPEC_TR_58.stationOverrides[frostId];
      expect(st).toBeDefined();
      expect(st.subBasinId).toBe("imranli_kangal_altinyayla_frost_steppe");
      expect(st.coldPoolSusceptibility).toBeGreaterThanOrEqual(0.92);
      expect(st.excludeFromCenterHeadline).toBe(true);
    }

    // Kelkit vadisi (Suşehri, Koyulhisar, Akıncılar, Gölova) ve Divriği/Gürün Fırat kolu düşük barrierCouplingMatrix ile yalıtılmıştır
    const m58 = PROVINCE_SPEC_TR_58.barrierCouplingMatrix;
    expect(
      m58.yukari_kizilirmak_sivas_basin.kelkit_susehri_koyulhisar_trough
    ).toBeLessThanOrEqual(0.08);
    expect(
      m58.imranli_kangal_altinyayla_frost_steppe.kelkit_susehri_koyulhisar_trough
    ).toBeLessThanOrEqual(0.08);
    expect(
      m58.yildiz_kose_kizildag_alpine_ridge.kelkit_susehri_koyulhisar_trough
    ).toBeLessThanOrEqual(0.15);
    expect(
      m58.divrigi_gurun_firat_valley.kelkit_susehri_koyulhisar_trough
    ).toBeLessThanOrEqual(0.08);
    expect(
      m58.divrigi_gurun_firat_valley.yukari_kizilirmak_sivas_basin
    ).toBeLessThanOrEqual(0.2);
    expect(
      m58.divrigi_gurun_firat_valley.imranli_kangal_altinyayla_frost_steppe
    ).toBeLessThanOrEqual(0.25);

    const koyulhisarJan = computeTrDailyClimatologyNormal({
      provinceCode: "TR-58",
      lat: 40.2985,
      lon: 37.8225,
      elevationM: 860,
      dayOfYear: 15
    });
    const sivasMerkezJan = computeTrDailyClimatologyNormal({
      provinceCode: "TR-58",
      lat: 39.7437,
      lon: 37.002,
      elevationM: 1285,
      dayOfYear: 15
    });
    const kangalJanBase = computeTrDailyClimatologyNormal({
      provinceCode: "TR-58",
      lat: 39.2428,
      lon: 37.389,
      elevationM: 1521,
      dayOfYear: 15
    });
    const kangalSnowNightMinC =
      kangalJanBase.tminNormalC -
      PROVINCE_SPEC_TR_58.inversionAndWedgeSpec.snowAlbedoFeedback
        .maxExtraRadiativeCoolingC *
        PROVINCE_SPEC_TR_58.stationOverrides["17762"].coldPoolSusceptibility;

    expect(koyulhisarJan.tmaxNormalC).toBeGreaterThan(
      sivasMerkezJan.tmaxNormalC + 1.8
    );
    expect(koyulhisarJan.tminNormalC - kangalSnowNightMinC).toBeGreaterThan(
      11.0
    );
  });

  it("4. TR-66 Yozgat: Bozok Platosu Çamlık sırt kenti (1301m) rüzgar/erken kar karakteri, Akdağmadeni (1320–1900m) orman/kar kuşağı vs Yerköy (768m, exact_polygon) Delice vadisi ve sıfır-ICAO yalıtımı", () => {
    expect(PROVINCE_SPEC_TR_66.primaryCenter.wmoId).toBe("17140");
    expect(PROVINCE_SPEC_TR_66.primaryCenter.demVerifiedElevationM).toBe(1301);
    expect(PROVINCE_SPEC_TR_66.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1056.5);
    expect(PROVINCE_SPEC_TR_66.urbanHeatIsland).toBeDefined();
    expect(PROVINCE_SPEC_TR_66.urbanHeatIsland!.coldBasinAirportIcaos).toEqual([]);
    expect(TR_66_BOZOK_RIDGE_CONTRACT.isExposedRidgeCity).toBe(true);

    // METAR güvenlik duvarı: Yozgat'ta havalimanı yoktur (icaoWhitelist: []), komşu LTAU/LTAR/LTAC/LTAZ/LTAP sızamaz!
    expect(PROVINCE_SPEC_TR_66.icaoWhitelist).toEqual([]);
    for (const blockedIcao of ["LTAU", "LTAR", "LTAC", "LTAZ", "LTAP"]) {
      expect(isIcaoAllowedForProvince(blockedIcao, "TR-66")).toBe(false);
    }

    // Onarılmış Yerköy (39.6381, 34.4672, 768 m) TR-66 exact_polygon içinde kalır!
    const yerkoyAdm1 = resolveProvinceCode({ lat: 39.6381, lon: 34.4672 });
    expect(yerkoyAdm1.provinceCode).toBe("TR-66");
    expect(yerkoyAdm1.method).toBe("exact_polygon");

    // Yozgat merkezde topografik kapanma düşüktür (< 0.40), inatçı çanak stratus kilidi kapalıdır ve Çamlık sırt rüzgarı gece terselmesini bastırır!
    expect(
      PROVINCE_SPEC_TR_66.inversionAndWedgeSpec.topographicEnclosureIndex
    ).toBeLessThan(0.4);
    expect(
      PROVINCE_SPEC_TR_66.inversionAndWedgeSpec.topographicEnclosureIndex
    ).toBeLessThan(
      PROVINCE_SPEC_TR_38.inversionAndWedgeSpec.topographicEnclosureIndex - 0.45
    );
    expect(
      PROVINCE_SPEC_TR_66.inversionAndWedgeSpec.persistentStratusLock.enabled
    ).toBe(false);
    expect(
      PROVINCE_SPEC_TR_66.stationOverrides["17140"]?.coldPoolSusceptibility
    ).toBeLessThanOrEqual(0.32);

    const camlikCrestCorridor = PROVINCE_SPEC_TR_66.venturiCorridors.find(
      (c) => c.id === "bozok_camlik_crest_wind_exposure"
    )!;
    expect(camlikCrestCorridor).toBeDefined();
    expect(camlikCrestCorridor.suppressesNocturnalInversion).toBe(true);
    const northRidgeWind = evaluateVenturiAtPoint(
      camlikCrestCorridor,
      39.8243,
      34.8159,
      350
    );
    expect(northRidgeWind.active).toBe(true);
    expect(northRidgeWind.speedMultiplier).toBeGreaterThanOrEqual(1.25);

    // Kuzeybatı/Kuzeyli (340°) soğuk cephe akışında Çamlık & Akdağmadeni (1508m) orografik kar artışı (1.45x) alır
    const akdagmadeniSnow = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_66.directionalBarriers,
      "akdagmadeni_cayiralan_forest_snow_belt",
      340,
      7.5,
      0.85,
      1508
    );
    expect(akdagmadeniSnow.precipMultiplier).toBeCloseTo(1.45, 2);

    // Yerköy (768m Delice çukur vadisi) vs Yozgat Merkez (1301m) vs Akdağmadeni (1508m) termal ve kar-sınırı farkı
    const yerkoyNov = computeTrDailyClimatologyNormal({
      provinceCode: "TR-66",
      lat: 39.6381,
      lon: 34.4672,
      elevationM: 768,
      dayOfYear: 325
    });
    const yozgatCrestNov = computeTrDailyClimatologyNormal({
      provinceCode: "TR-66",
      lat: 39.8243,
      lon: 34.8159,
      elevationM: 1301,
      dayOfYear: 325
    });
    const akdagmadeniNov = computeTrDailyClimatologyNormal({
      provinceCode: "TR-66",
      lat: 39.6665,
      lon: 35.9163,
      elevationM: 1508,
      dayOfYear: 325
    });

    expect(yerkoyNov.tmaxNormalC - yozgatCrestNov.tmaxNormalC).toBeGreaterThan(
      2.5
    );
    expect(yerkoyNov.tmaxNormalC - akdagmadeniNov.tmaxNormalC).toBeGreaterThan(
      3.8
    );

    // Hipsometrik 4-bant çözümleyici ve 1102-konum kataloğu entegrasyonu
    const erciyesBands = resolveProvinceElevationBandSpecs({
      provinceCode: "TR-38",
      referenceElevationM: 2215,
      locationName: "Erciyes Tekir Kapı"
    });
    const yildizBands = resolveProvinceElevationBandSpecs({
      provinceCode: "TR-58",
      referenceElevationM: 1752,
      locationName: "Yıldız Dağı Kayak Merkezi"
    });
    const akdagBands = resolveProvinceElevationBandSpecs({
      provinceCode: "TR-66",
      referenceElevationM: 1508,
      locationName: "Akdağmadeni"
    });

    expect(erciyesBands).toHaveLength(4);
    expect(yildizBands).toHaveLength(4);
    expect(akdagBands).toHaveLength(4);

    expect(getTrCatalogByProvince("TR-38").length).toBeGreaterThanOrEqual(17);
    expect(getTrCatalogByProvince("TR-58").length).toBeGreaterThanOrEqual(18);
    expect(getTrCatalogByProvince("TR-66").length).toBeGreaterThanOrEqual(14);
  });

  it("5. [Master Plan & AUD-02] TR-58 kalmanTempBiasCapC === 4.5 + LTAR/17091 izolasyonu ve TR-38 LTAU/17195 Karasazlığı don kalkanı kent merkezlerini ve etek termal kuşağını korur", () => {
    // --- A) TR-58 Sivas: urbanHeatIsland, kalmanTempBiasCapC = 4.5 ve LTAR + 17091 kalkanı ---
    expect(SPEC_TR_58.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.3,
      referenceUrbanFraction: 0.65,
      coldBasinAirportIcaos: ["LTAR"]
    });
    expect(SPEC_TR_58.qcAndMosBounds.kalmanTempBiasCapC).toBe(4.5);

    const calmWinterNight = {
      localHour: 4,
      month: 1,
      isNight: true,
      cloudCoverPct: 8,
      wind10mSpeedKmh: 4,
      wind10mDirDeg: 65,
      hasSnowpack: true
    };

    const sivasStations = [
      {
        stationId: 17090,
        provinceCode: "TR-58" as const,
        name: "Sivas Bölge Merkez",
        lat: 39.7437,
        lon: 37.002,
        elevationM: 1285,
        tempC: -9.2
      },
      {
        stationId: 17091,
        provinceCode: "TR-58" as const,
        name: "Sivas Nuri Demirağ MGM 17091",
        lat: 39.8138,
        lon: 36.9035,
        elevationM: 1596,
        tempC: -19.8
      },
      {
        stationId: "ICAO_LTAR",
        icaoId: "LTAR",
        provinceCode: "TR-58" as const,
        name: "Sivas Nuri Demirağ METAR",
        lat: 39.8138,
        lon: 36.9035,
        elevationM: 1596,
        tempC: -20.1
      },
      {
        stationId: 17086,
        provinceCode: "TR-60" as const,
        name: "Tokat Sınır Sızıntı Testi",
        lat: 40.3312,
        lon: 36.5577,
        elevationM: 611,
        tempC: 2.4
      }
    ];

    const sivasCenterSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_58,
      target: {
        lat: SPEC_TR_58.primaryCenter.lat,
        lon: SPEC_TR_58.primaryCenter.lon,
        elevationM: SPEC_TR_58.primaryCenter.demVerifiedElevationM
      },
      drivers: calmWinterNight,
      stations: sivasStations
    });
    expect(sivasCenterSurface).not.toBeNull();
    expect(sivasCenterSurface!.rejectedCrossBorderCount).toBe(1);
    const ltarContrib = sivasCenterSurface!.contributions.find(
      (c) => c.stationId === "ICAO_LTAR"
    )!;
    const mgm17091Contrib = sivasCenterSurface!.contributions.find(
      (c) => c.stationId === 17091
    )!;
    expect(ltarContrib.usedColdBasinUnbias).toBe(true);
    expect(ltarContrib.normalizedWeight).toBeLessThanOrEqual(0.03);
    expect(mgm17091Contrib.normalizedWeight).toBeLessThanOrEqual(0.03);
    expect(sivasCenterSurface!.tempC).toBeGreaterThan(-9.8);

    // LTAR Nuri Demirağ sırtı doğrudan seçildiğinde ise yerel -20°C sıcaklığı korunur
    const ltarLocalSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_58,
      target: {
        lat: 39.8138,
        lon: 36.9035,
        elevationM: 1596,
        subBasinId: "yildiz_kose_kizildag_alpine_ridge"
      },
      drivers: calmWinterNight,
      stations: sivasStations
    });
    expect(ltarLocalSurface).not.toBeNull();
    expect(ltarLocalSurface!.tempC).toBeLessThan(-18.5);

    // Kalman 3-kapı filtresi: LTAR (1596m, yildiz_kose_kizildag_alpine_ridge) hem Sivas Merkez (coupling 0.22 < 0.45) hem Suşehri (994m, Δz=602m > 350m & coupling 0.14) için elenir
    const kalmanCandidates = [
      {
        stationId: "17090",
        provinceCode: "TR-58",
        elevationM: 1285,
        subBasinId: "yukari_kizilirmak_sivas_basin"
      },
      {
        stationId: "ICAO_LTAR",
        icaoId: "LTAR",
        provinceCode: "TR-58",
        elevationM: 1596,
        subBasinId: "yildiz_kose_kizildag_alpine_ridge"
      }
    ];
    const centerKalmanAccepted = filterCompatibleKalmanStations(kalmanCandidates, {
      targetProvinceCode: "TR-58",
      targetElevationM: 1285,
      targetSubBasinId: "yukari_kizilirmak_sivas_basin",
      barrierCouplingMatrix: SPEC_TR_58.barrierCouplingMatrix,
      coldBasinAirportIcaos: SPEC_TR_58.urbanHeatIsland?.coldBasinAirportIcaos
    });
    expect(centerKalmanAccepted.map((s) => s.stationId)).toEqual(["17090"]);

    const susehriKalmanAccepted = filterCompatibleKalmanStations(kalmanCandidates, {
      targetProvinceCode: "TR-58",
      targetElevationM: 994,
      targetSubBasinId: "kelkit_susehri_koyulhisar_trough",
      barrierCouplingMatrix: SPEC_TR_58.barrierCouplingMatrix,
      coldBasinAirportIcaos: SPEC_TR_58.urbanHeatIsland?.coldBasinAirportIcaos
    });
    expect(susehriKalmanAccepted).toEqual([]);

    // Master Plan kalmanTempBiasCapC = 4.5 kanıtı: aşırı sapma 4.5°C tavanında kesilir
    const baseMs = Date.parse("2026-01-20T00:00:00Z");
    const hours = 36;
    const utcTimeIndex = new Map<string, number>();
    const ledger: ProvinceScopedLedgerStationPoint[] = [];
    for (let h = 0; h < hours; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      ledger.push({
        stationId: "SIVAS_EXTREME_TEST",
        stationProvinceCode: "TR-58",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 39.7437,
        lon: 37.002,
        elevationM: 1285,
        tempC: -22.0,
        dewPointC: -24.5,
        pressureMslHpa: 1038,
        windSpeedKmh: 12,
        windDirDeg: 70,
        precipMmHr: 0,
        hasPrecip: false
      });
    }
    const ltarHistory: RawMetarRecord[] = Array.from({ length: hours }, (_, h) => ({
      icaoId: "LTAR",
      lat: 39.8138,
      lon: 36.9035,
      elev: 1596,
      obsTime: Math.floor((baseMs + h * 3600_000) / 1000),
      temp: -24.0,
      dewp: -26.0,
      wspd: 8,
      altim: 1038
    }));
    const ltarNetwork: MetarNetworkStation[] = [
      {
        station: {
          icaoId: "LTAR",
          stationName: "Sivas Nuri Demirag Airport",
          distanceKm: 11.4,
          elevationM: 1596,
          obsTimeIso: new Date(baseMs + (hours - 1) * 3600_000).toISOString(),
          ageMinutes: 10,
          rawOb: "METAR LTAR",
          tempC: -24.0,
          dewPointC: -26.0,
          windSpeedKmh: 14.8,
          windGustKmh: null,
          windDirectionDeg: 70,
          qnhHpa: 1038,
          visibilityKm: 10,
          wxString: null
        },
        history: ltarHistory
      }
    ];
    const sivasMos = trainKalmanMos({
      network: ltarNetwork,
      cityElevationM: 1285,
      cityLat: 39.7437,
      cityLon: 37.002,
      envLapseRateCPerM: -0.005,
      modelHourlyUtc: {
        temperature_2m_ecmwf_ifs: Array(hours).fill(-13.0),
        temperature_2m_icon_seamless: Array(hours).fill(-13.0),
        temperature_2m_gfs_seamless: Array(hours).fill(-13.0)
      },
      utcTimeIndex,
      nowUtcMs: baseMs + (hours - 1) * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: ledger,
      provinceCode: "TR-58",
      kalmanTempBiasCapC: SPEC_TR_58.qcAndMosBounds.kalmanTempBiasCapC,
      coldBasinAirportIcaos: SPEC_TR_58.urbanHeatIsland?.coldBasinAirportIcaos
    });
    expect(Math.abs(sivasMos.biases.ecmwfIfs.tempKalmanBiasC)).toBeLessThanOrEqual(
      4.5
    );
    const sivasBlended = blendKalmanCorrectedScalar({
      snapshot: makeUniformSnapshot(-13.0),
      mos: sivasMos,
      param: "temperature",
      leadHour: 6,
      localHour: 5,
      fallback: -13.0
    });
    expect(sivasBlended).toBeGreaterThanOrEqual(-17.6);

    // --- B) TR-38 Kayseri: urbanHeatIsland ve LTAU + 17195 Karasazlığı don düzlüğü izolasyonu ---
    expect(SPEC_TR_38.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.7,
      referenceUrbanFraction: 0.78,
      coldBasinAirportIcaos: ["LTAU"]
    });
    const ltauOv = SPEC_TR_38.stationOverrides.LTAU;
    const erkilet17195Ov = SPEC_TR_38.stationOverrides["17195"];
    expect(ltauOv.demElevationM).toBe(1053);
    expect(erkilet17195Ov.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17195]);
    expect(ltauOv.excludeFromCenterHeadline).toBe(true);
    expect(erkilet17195Ov.excludeFromCenterHeadline).toBe(true);
    expect(ltauOv.subBasinId).toBe("erkilet_karasazligi_frost_flat");
    expect(erkilet17195Ov.subBasinId).toBe("erkilet_karasazligi_frost_flat");
    expect(ltauOv.subBasinId).not.toBe(SPEC_TR_38.primaryCenter.subBasinId);

    const kayseriStations = [
      {
        stationId: 17196,
        provinceCode: "TR-38" as const,
        name: "Kayseri Bölge / Melikgazi",
        lat: 38.687,
        lon: 35.5,
        elevationM: 1094,
        tempC: -6.8
      },
      {
        stationId: 17195,
        provinceCode: "TR-38" as const,
        name: "Kayseri Erkilet WMO 17195",
        lat: 38.773,
        lon: 35.4908,
        elevationM: 1053,
        tempC: -16.4
      },
      {
        stationId: "ICAO_LTAU",
        icaoId: "LTAU",
        provinceCode: "TR-38" as const,
        name: "Kayseri Erkilet METAR LTAU",
        lat: 38.773,
        lon: 35.4908,
        elevationM: 1053,
        tempC: -16.6
      },
      {
        stationId: 19188,
        provinceCode: "TR-38" as const,
        name: "Kayseri Talas",
        lat: 38.6908,
        lon: 35.5539,
        elevationM: 1092,
        tempC: -5.4
      },
      {
        stationId: 19185,
        provinceCode: "TR-38" as const,
        name: "Kayseri Hacılar Yamacı",
        lat: 38.636,
        lon: 35.478,
        elevationM: 1450,
        tempC: -3.2
      }
    ];

    // 1) Melikgazi / Kocasinan kent merkezi manşeti LTAU & 17195 (-16.6°C) ayazından yalıtılır
    const kayseriCenterSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_38,
      target: {
        lat: SPEC_TR_38.primaryCenter.lat,
        lon: SPEC_TR_38.primaryCenter.lon,
        elevationM: SPEC_TR_38.primaryCenter.demVerifiedElevationM
      },
      drivers: calmWinterNight,
      stations: kayseriStations
    });
    expect(kayseriCenterSurface).not.toBeNull();
    const ltauContrib = kayseriCenterSurface!.contributions.find(
      (c) => c.stationId === "ICAO_LTAU"
    )!;
    const ist17195Contrib = kayseriCenterSurface!.contributions.find(
      (c) => c.stationId === 17195
    )!;
    expect(ltauContrib.usedColdBasinUnbias).toBe(true);
    expect(ist17195Contrib.usedColdBasinUnbias).toBe(true);
    expect(ltauContrib.normalizedWeight).toBeLessThanOrEqual(0.05);
    expect(ist17195Contrib.normalizedWeight).toBeLessThanOrEqual(0.05);
    expect(kayseriCenterSurface!.tempC).toBeGreaterThan(-8.0);

    // 2) Talas (1185m) ve Hacılar (1365m) Erciyes etek termal kuşağı da LTAU don düzlüğünden yalıtılır
    const talasSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_38,
      target: {
        lat: 38.6908,
        lon: 35.5539,
        elevationM: 1185
      },
      drivers: calmWinterNight,
      stations: kayseriStations
    });
    const hacilarSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_38,
      target: {
        lat: 38.6433,
        lon: 35.4539,
        elevationM: 1365
      },
      drivers: calmWinterNight,
      stations: kayseriStations
    });
    expect(talasSurface).not.toBeNull();
    expect(hacilarSurface).not.toBeNull();
    expect(talasSurface!.tempC).toBeGreaterThan(-6.5);
    expect(hacilarSurface!.tempC).toBeGreaterThan(-5.5);

    // 3) Erkilet / Karasazlığı ovası doğrudan seçildiğinde ise yerel -16.5°C ayazını korur
    const erkiletLocalSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_38,
      target: {
        lat: 38.773,
        lon: 35.4908,
        elevationM: 1053,
        subBasinId: "erkilet_karasazligi_frost_flat"
      },
      drivers: calmWinterNight,
      stations: kayseriStations
    });
    expect(erkiletLocalSurface).not.toBeNull();
    expect(erkiletLocalSurface!.tempC).toBeLessThan(-15.5);
  });

  it("6. TR-38, TR-58 ve TR-66 illerindeki 52 TR_NATIONAL_CATALOG kaydının tamamı doğru fiziksel alt-havzalara çözümlenir", () => {
    const specByProvince: Record<TrProvinceCode, ProvinceSpec> = {
      "TR-38": SPEC_TR_38,
      "TR-58": SPEC_TR_58,
      "TR-66": SPEC_TR_66
    } as Record<TrProvinceCode, ProvinceSpec>;

    const expectedSubBasinByProvinceAndName: Record<string, Record<string, string>> = {
      "TR-38": {
        Kayseri: "karasazligi_kayseri_cold_basin",
        Melikgazi: "karasazligi_kayseri_cold_basin",
        Kocasinan: "karasazligi_kayseri_cold_basin",
        İncesu: "erkilet_karasazligi_frost_flat",
        Talas: "talas_hacilar_erciyes_foothill",
        Hacılar: "talas_hacilar_erciyes_foothill",
        "Erciyes Kayak Merkezi": "erciyes_hacilar_tekir_volcanic_cone",
        Develi: "develi_sultansazligi_closed_bowl",
        Yeşilhisar: "develi_sultansazligi_closed_bowl",
        Yahyalı: "develi_sultansazligi_closed_bowl",
        Pınarbaşı: "uzunyayla_pinarbasi_sariz_corridor",
        Sarız: "uzunyayla_pinarbasi_sariz_corridor",
        Tomarza: "uzunyayla_pinarbasi_sariz_corridor",
        Akkışla: "uzunyayla_pinarbasi_sariz_corridor",
        Bünyan: "uzunyayla_pinarbasi_sariz_corridor",
        Sarıoğlan: "uzunyayla_pinarbasi_sariz_corridor",
        Felahiye: "uzunyayla_pinarbasi_sariz_corridor",
        Özvatan: "uzunyayla_pinarbasi_sariz_corridor"
      },
      "TR-58": {
        Sivas: "yukari_kizilirmak_sivas_basin",
        "Sivas Merkez": "yukari_kizilirmak_sivas_basin",
        Hafik: "yukari_kizilirmak_sivas_basin",
        Zara: "yukari_kizilirmak_sivas_basin",
        Yıldızeli: "yukari_kizilirmak_sivas_basin",
        Şarkışla: "sarkisla_gemerek_kizilirmak_corridor",
        Gemerek: "sarkisla_gemerek_kizilirmak_corridor",
        Kangal: "imranli_kangal_altinyayla_frost_steppe",
        İmranlı: "imranli_kangal_altinyayla_frost_steppe",
        Altınyayla: "imranli_kangal_altinyayla_frost_steppe",
        Ulaş: "imranli_kangal_altinyayla_frost_steppe",
        "Yıldız Dağı Kayak Merkezi": "yildiz_kose_kizildag_alpine_ridge",
        Doğanşar: "yildiz_kose_kizildag_alpine_ridge",
        Suşehri: "kelkit_susehri_koyulhisar_trough",
        Koyulhisar: "kelkit_susehri_koyulhisar_trough",
        Akıncılar: "kelkit_susehri_koyulhisar_trough",
        Gölova: "kelkit_susehri_koyulhisar_trough",
        Divriği: "divrigi_gurun_firat_valley",
        Gürün: "divrigi_gurun_firat_valley"
      },
      "TR-66": {
        Yozgat: "bozok_camlik_ridge_crest",
        "Yozgat Merkez": "bozok_camlik_ridge_crest",
        Yerköy: "yerkoy_sefaatli_delice_trough",
        Şefaatli: "yerkoy_sefaatli_delice_trough",
        Çekerek: "cekerek_kadisehri_north_valley",
        Aydıncık: "cekerek_kadisehri_north_valley",
        Kadışehri: "cekerek_kadisehri_north_valley",
        Sorgun: "sorgun_bogazliyan_bozok_basin",
        Boğazlıyan: "sorgun_bogazliyan_bozok_basin",
        Sarıkaya: "sorgun_bogazliyan_bozok_basin",
        Saraykent: "sorgun_bogazliyan_bozok_basin",
        Yenifakılı: "sorgun_bogazliyan_bozok_basin",
        Çandır: "sorgun_bogazliyan_bozok_basin",
        Akdağmadeni: "akdagmadeni_cayiralan_forest_snow_belt",
        Çayıralan: "akdagmadeni_cayiralan_forest_snow_belt"
      }
    };

    // Spotlight arama ve rakım kilitleri
    const spotlightQueries: ReadonlyArray<{
      query: string;
      provinceHint: TrProvinceCode;
      expectedSubBasinId: string;
      exactElevationM?: number;
    }> = [
      {
        query: "Talas",
        provinceHint: "TR-38",
        expectedSubBasinId: "talas_hacilar_erciyes_foothill",
        exactElevationM: 1185
      },
      {
        query: "Hacılar",
        provinceHint: "TR-38",
        expectedSubBasinId: "talas_hacilar_erciyes_foothill",
        exactElevationM: 1365
      },
      {
        query: "Erciyes Kayak Merkezi",
        provinceHint: "TR-38",
        expectedSubBasinId: "erciyes_hacilar_tekir_volcanic_cone",
        exactElevationM: 2210
      },
      {
        query: "Pınarbaşı",
        provinceHint: "TR-38",
        expectedSubBasinId: "uzunyayla_pinarbasi_sariz_corridor",
        exactElevationM: 1542
      },
      {
        query: "Suşehri",
        provinceHint: "TR-58",
        expectedSubBasinId: "kelkit_susehri_koyulhisar_trough",
        exactElevationM: 994
      },
      {
        query: "Akıncılar",
        provinceHint: "TR-58",
        expectedSubBasinId: "kelkit_susehri_koyulhisar_trough",
        exactElevationM: 995
      },
      {
        query: "Kangal",
        provinceHint: "TR-58",
        expectedSubBasinId: "imranli_kangal_altinyayla_frost_steppe",
        exactElevationM: 1521
      },
      {
        query: "İmranlı",
        provinceHint: "TR-58",
        expectedSubBasinId: "imranli_kangal_altinyayla_frost_steppe",
        exactElevationM: 1595
      },
      {
        query: "Yıldız Dağı Kayak Merkezi",
        provinceHint: "TR-58",
        expectedSubBasinId: "yildiz_kose_kizildag_alpine_ridge",
        exactElevationM: 1752
      },
      {
        query: "Yerköy",
        provinceHint: "TR-66",
        expectedSubBasinId: "yerkoy_sefaatli_delice_trough",
        exactElevationM: 768
      },
      {
        query: "Akdağmadeni",
        provinceHint: "TR-66",
        expectedSubBasinId: "akdagmadeni_cayiralan_forest_snow_belt",
        exactElevationM: 1320
      }
    ];

    for (const sq of spotlightQueries) {
      const hits = searchTrNationalCatalog(sq.query, {
        provinceHint: sq.provinceHint,
        limit: 8
      });
      const hit = hits.find((h) => h.provinceCode === sq.provinceHint);
      expect(hit, `Missing spotlight catalog hit: ${sq.query}`).toBeDefined();
      if (sq.exactElevationM !== undefined) {
        expect(hit!.elevationM).toBe(sq.exactElevationM);
      }
      const meta = resolveProvinceTargetMetadata(specByProvince[sq.provinceHint], {
        lat: hit!.lat,
        lon: hit!.lon,
        elevationM: hit!.elevationM
      });
      expect(meta.subBasinId).toBe(sq.expectedSubBasinId);
    }

    // Üç ildeki 52 ulusal katalog kaydının %100'ü beklenen alt-havzaya ve kendi ADM1 iline düşer
    expect(TR_NATIONAL_CATALOG.length).toBeGreaterThanOrEqual(1100);
    for (const code of ["TR-38", "TR-58", "TR-66"] as const) {
      const spec = specByProvince[code];
      const entries = getTrCatalogByProvince(code);
      const expectedMap = expectedSubBasinByProvinceAndName[code];
      expect(entries.length).toBe(Object.keys(expectedMap).length);

      for (const entry of entries) {
        const expectedSubBasin = expectedMap[entry.name];
        expect(
          expectedSubBasin,
          `Unmapped catalog entry '${entry.name}' in ${code}`
        ).toBeDefined();

        const adm1 = resolveProvinceCode({
          lat: entry.lat,
          lon: entry.lon,
          admin1: entry.provinceName,
          countryCode: "TR"
        });
        expect(adm1.provinceCode).toBe(code);

        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(
          resolved.subBasinId,
          `${code} '${entry.name}' (${entry.elevationM}m) resolved to '${resolved.subBasinId}' instead of '${expectedSubBasin}'`
        ).toBe(expectedSubBasin);
        expect(resolved.centerSeaMaritimityIndex).toBe(0);
        expect(resolved.targetSeaMaritimityIndex).toBe(0);
      }
    }
  });

  it("7. [Sıfır Sahte DEK] Kara içi TR-38, TR-58 ve TR-66 illerinde su kütlesi yoktur ve 360° tüm kış rüzgâr yönlerinde evaluateSeaEffectSnow === 'none' döner", () => {
    for (const spec of ALL_SPECS) {
      expect(spec.waterBodies).toEqual([]);
      expect(
        spec.waterBodies.some((wb) => wb.useOpenMeteoMarineApi)
      ).toBe(false);
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);
    }

    const sweepTargets: ReadonlyArray<{
      label: string;
      spec: ProvinceSpec;
      lat: number;
      lon: number;
      elevationM: number;
      subBasinId: string;
    }> = [
      {
        label: "TR-38 Kayseri Merkez (1054 m)",
        spec: SPEC_TR_38,
        lat: SPEC_TR_38.primaryCenter.lat,
        lon: SPEC_TR_38.primaryCenter.lon,
        elevationM: 1054,
        subBasinId: "karasazligi_kayseri_cold_basin"
      },
      {
        label: "TR-38 Sultan Sazlığı / Yeşilhisar (1141 m)",
        spec: SPEC_TR_38,
        lat: 38.3408,
        lon: 35.0875,
        elevationM: 1141,
        subBasinId: "develi_sultansazligi_closed_bowl"
      },
      {
        label: "TR-38 Erciyes Tekir Kapı (2215 m)",
        spec: SPEC_TR_38,
        lat: 38.5428,
        lon: 35.5244,
        elevationM: 2215,
        subBasinId: "erciyes_hacilar_tekir_volcanic_cone"
      },
      {
        label: "TR-58 Sivas Merkez (1285 m)",
        spec: SPEC_TR_58,
        lat: SPEC_TR_58.primaryCenter.lat,
        lon: SPEC_TR_58.primaryCenter.lon,
        elevationM: 1285,
        subBasinId: "yukari_kizilirmak_sivas_basin"
      },
      {
        label: "TR-58 Suşehri / Koyulhisar Kelkit Vadisi (817 m)",
        spec: SPEC_TR_58,
        lat: 40.2985,
        lon: 37.8225,
        elevationM: 817,
        subBasinId: "kelkit_susehri_koyulhisar_trough"
      },
      {
        label: "TR-58 Yıldız Dağı Kayak Merkezi (1752 m)",
        spec: SPEC_TR_58,
        lat: 40.1349,
        lon: 36.9388,
        elevationM: 1752,
        subBasinId: "yildiz_kose_kizildag_alpine_ridge"
      },
      {
        label: "TR-66 Yozgat Merkez Çamlık Sırtı (1301 m)",
        spec: SPEC_TR_66,
        lat: SPEC_TR_66.primaryCenter.lat,
        lon: SPEC_TR_66.primaryCenter.lon,
        elevationM: 1301,
        subBasinId: "bozok_camlik_ridge_crest"
      },
      {
        label: "TR-66 Yerköy Delice Vadisi (768 m)",
        spec: SPEC_TR_66,
        lat: 39.6381,
        lon: 34.4672,
        elevationM: 768,
        subBasinId: "yerkoy_sefaatli_delice_trough"
      }
    ];

    for (const t of sweepTargets) {
      for (let windDirDeg = 0; windDirDeg < 360; windDirDeg += 5) {
        const dekRes = evaluateSeaEffectSnow({
          lat: t.lat,
          lon: t.lon,
          provinceCode: t.spec.provinceCode,
          waterBodies: t.spec.waterBodies,
          liveWaterTempC: 9.0,
          temp850hPa: -16.0,
          temp700hPa: -25.0,
          surfaceTempC: -3.5,
          windSpeedKmh: 36,
          windDirDeg,
          precipMmHr: 1.5,
          elevationM: t.elevationM,
          subBasinId: t.subBasinId,
          coastalDistanceKm: 1.5,
          month: 1
        });
        expect(
          dekRes.status,
          `Unexpected DEK (${dekRes.status}) at ${t.label} for windDirDeg=${windDirDeg}°`
        ).toBe("none");
      }

      const vp = computeProvinceLiveVerticalProfile({
        spec: t.spec,
        stations: [
          {
            stationId: t.spec.primaryCenter.mgmIstNo,
            provinceCode: t.spec.provinceCode,
            lat: t.spec.primaryCenter.lat,
            lon: t.spec.primaryCenter.lon,
            elevationM: t.spec.primaryCenter.demVerifiedElevationM,
            tempC: -4.0
          }
        ],
        wind850DirDeg: 350,
        wind850SpeedKmh: 40,
        temp850C: -16.0,
        temp700C: -25.0,
        surfaceTempC: -3.5,
        precipMmHr: 1.5,
        month: 1,
        targetSubBasinId: t.subBasinId
      });
      expect(vp.waterBodyRegime.dekStatus).toBe("none");
      expect(vp.waterBodyRegime.isTrueSeaBody).toBe(false);
    }
  });
});
