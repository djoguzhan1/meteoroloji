import { describe, expect, it } from "vitest";
import {
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE
} from "../../lib/metar-verify";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import {
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import {
  applyDirectionalBarrierRules,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "../../lib/provinces/geo-adm1-resolver";
import {
  resolveProvinceElevationBandSpecs,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  isMgmStationOwnedByProvince,
  MGM_STATION_DEM_BY_ISTNO
} from "../../lib/provinces/mgm-dem-repair";
import {
  resolveNationalSynopticRegime,
  runProvinceCustomColumnPhysicsHook
} from "../../lib/provinces/national-synoptic-bridge";
import PROVINCE_SPEC_TR_07_DEFAULT, {
  evaluateTr07AntalyaColumnPhysics,
  isWindInCircularSector,
  PROVINCE_SPEC_TR_07,
  SPEC_TR_07,
  TR_07_BESPOKE_PRECIP_AND_FOEHN_LIMITS
} from "../../lib/provinces/specs/tr-07";
import PROVINCE_SPEC_TR_33_DEFAULT, {
  evaluateTr33MersinColumnPhysics,
  PROVINCE_SPEC_TR_33,
  SPEC_TR_33,
  TR_33_BESPOKE_LIMITS
} from "../../lib/provinces/specs/tr-33";
import PROVINCE_SPEC_TR_70_DEFAULT, {
  evaluateTr70KaramanColumnPhysics,
  PROVINCE_SPEC_TR_70,
  SPEC_TR_70,
  TR_70_BESPOKE_LIMITS
} from "../../lib/provinces/specs/tr-70";
import type {
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../../lib/provinces/types";
import { simulateCoupledSnowTimeline } from "../../lib/snow-and-lightning-engine";

const REG_06_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_07,
  PROVINCE_SPEC_TR_33,
  PROVINCE_SPEC_TR_70
];

function makeHookCtx(
  overrides: Partial<ProvinceCustomColumnPhysicsContext> &
    Pick<
      ProvinceCustomColumnPhysicsContext,
      "targetLat" | "targetLon" | "targetElevationM" | "subBasinId"
    >
): ProvinceCustomColumnPhysicsContext {
  return {
    isCoastal: false,
    localHour: 12,
    month: 1,
    isNight: false,
    temp2mC: 12.0,
    dewPoint2mC: 8.5,
    relHumidityPct: 78,
    wind10mSpeedKmh: 24,
    wind10mDirDeg: 185,
    wind850SpeedKmh: 48,
    wind850DirDeg: 190,
    temp850C: 3.5,
    temp700C: -4.5,
    cloudCoverPct: 88,
    precipMmHr: 6.0,
    seaOrLakeTempC: null,
    hasSnowpack: false,
    ...overrides
  };
}

describe("Wave 3A & 3B — REG-06 (Batı & Orta Akdeniz Toros Duvarı ve Sertavul Geçişi: TR-07 Antalya, TR-33 Mersin, TR-70 Karaman)", () => {
  it("1. Yapısal Sözleşme, MGM İstasyon Sahipliği, Hipsometrik 4-Bant ve 1991–2020 Klimatoloji Uyumu", () => {
    expect(PROVINCE_SPEC_TR_07_DEFAULT).toBe(PROVINCE_SPEC_TR_07);
    expect(PROVINCE_SPEC_TR_33_DEFAULT).toBe(PROVINCE_SPEC_TR_33);
    expect(PROVINCE_SPEC_TR_70_DEFAULT).toBe(PROVINCE_SPEC_TR_70);
    expect(SPEC_TR_07).toBe(PROVINCE_SPEC_TR_07);
    expect(SPEC_TR_33).toBe(PROVINCE_SPEC_TR_33);
    expect(SPEC_TR_70).toBe(PROVINCE_SPEC_TR_70);

    for (const spec of REG_06_SPECS) {
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.stencil9Points.filter((p) => p.role === "target")).toHaveLength(1);
      expect(typeof spec.customColumnPhysicsHook).toBe("function");

      // 4-band hypsometric alignment & strict elevation monotonicity
      const officialHyp = TR81_HYPSOMETRIC_PROFILES[spec.provinceCode];
      expect(spec.verticalProfileSpec.maxPhysicalPeakM).toBe(officialHyp.maxPhysicalPeakM);
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(officialHyp.bands);
      const [k0, k1, k2, k3] = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(k0).toBeLessThan(k1);
      expect(k1).toBeLessThan(k2);
      expect(k2).toBeLessThan(k3);
      expect(k3).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);

      // 1991–2020 WMO/MGM monthly Tmax/Tmin normals alignment
      const officialClim = TR81_CLIMATOLOGY_1991_2020[spec.provinceCode];
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toEqual(officialClim.tmaxC);
      expect(spec.primaryCenter.monthlyTminNormalsC).toEqual(officialClim.tminC);

      // Sub-basin coupling matrix symmetry & diagonal = 1.0
      const subBasinIds = spec.subBasins.map((b) => b.id);
      expect(subBasinIds).toContain(spec.primaryCenter.subBasinId);
      for (const a of subBasinIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subBasinIds) {
          const wAB = spec.barrierCouplingMatrix[a]?.[b];
          const wBA = spec.barrierCouplingMatrix[b]?.[a];
          expect(wAB).toBeDefined();
          expect(wAB).toBeGreaterThanOrEqual(0);
          expect(wAB).toBeLessThanOrEqual(1);
          expect(wAB).toBeCloseTo(wBA ?? -1, 6);
        }
      }

      // Strict MGM station ownership (zero cross-province contamination)
      expect(
        isMgmStationOwnedByProvince(spec.primaryCenter.mgmIstNo, spec.provinceCode)
      ).toBe(true);
      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subBasinIds).toContain(ov.subBasinId);
        if (typeof ov.stationId === "number") {
          expect(
            isMgmStationOwnedByProvince(ov.stationId, spec.provinceCode),
            `${spec.provinceCode} stationOverride ${ov.stationId}`
          ).toBe(true);
        }
      }
      for (const wb of spec.waterBodies) {
        for (const buoyId of wb.mgmMarineStationIds) {
          expect(
            isMgmStationOwnedByProvince(buoyId, spec.provinceCode),
            `${spec.provinceCode} marine buoy ${buoyId}`
          ).toBe(true);
        }
      }
    }

    // Tier & WMO / Donor contract checks
    expect(PROVINCE_SPEC_TR_07.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_07.primaryCenter.wmoId).toBe("17300");
    expect(PROVINCE_SPEC_TR_07.verticalProfileSpec.maxPhysicalPeakM).toBe(3070); // Kızlarsevrisi

    expect(PROVINCE_SPEC_TR_33.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_33.primaryCenter.wmoId).toBe("17340");
    expect(PROVINCE_SPEC_TR_33.verticalProfileSpec.maxPhysicalPeakM).toBe(3524); // Bolkar Medetsiz

    expect(PROVINCE_SPEC_TR_70.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(TR_70_BESPOKE_LIMITS.calibrationStrategy).toBe("TIER_B_DONOR_ALARO");
    expect(PROVINCE_SPEC_TR_70.primaryCenter.demVerifiedElevationM).toBe(1033);
    expect(PROVINCE_SPEC_TR_70.qcAndMosBounds.kalmanTempBiasCapC).toBe(6.5);
  });

  it("2. METAR Güvenlik Duvarı ve Sınır İzolasyonu: Meis Yunan Adası (LGKJ), Adana (LTAF) ve Konya (LTAN) Sızmaz", () => {
    // TR-07 Antalya: ONLY LTAI & LTFG; Greek Kastellorizo/Meis (LGKJ) strictly excluded
    expect(PROVINCE_SPEC_TR_07.icaoWhitelist).toEqual(["LTAI", "LTFG"]);
    expect(getAllowedTurkeyIcaosForProvince("TR-07")).toEqual(
      PROVINCE_SPEC_TR_07.icaoWhitelist
    );
    expect(isIcaoAllowedForProvince("LTAI", "TR-07")).toBe(true);
    expect(isIcaoAllowedForProvince("LTFG", "TR-07")).toBe(true);
    expect(isIcaoAllowedForProvince("LGKJ", "TR-07")).toBe(false);
    expect(isIcaoAllowedForProvince("LGRP", "TR-07")).toBe(false);
    expect(isIcaoAllowedForProvince("LTFC", "TR-07")).toBe(false);

    const meisIsland = resolveProvinceCode({ lat: 36.15, lon: 29.59 });
    expect(meisIsland.provinceCode).toBe("GLOBAL");
    const kasCoast = resolveProvinceCode({ lat: 36.2002, lon: 29.6502 });
    expect(kasCoast.provinceCode).toBe("TR-07");

    // TR-33 Mersin: Çukurova Intl (LTDB) in Tarsus is whitelisted; Adana Şakirpaşa (LTAF) & İncirlik (LTAG) barred
    expect(PROVINCE_SPEC_TR_33.icaoWhitelist).toEqual(["LTDB"]);
    expect(getAllowedTurkeyIcaosForProvince("TR-33")).toEqual(
      PROVINCE_SPEC_TR_33.icaoWhitelist
    );
    expect(isIcaoAllowedForProvince("LTDB", "TR-33")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAF", "TR-33")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAG", "TR-33")).toBe(false);
    const cukurovaAirportTarsus = resolveProvinceCode({ lat: 36.8942, lon: 34.9597 });
    expect(cukurovaAirportTarsus.provinceCode).toBe("TR-33");

    // TR-70 Karaman: zero METAR airports and zero water bodies (strictly landlocked Inner Anatolia)
    expect(PROVINCE_SPEC_TR_70.icaoWhitelist).toEqual([]);
    expect(getAllowedTurkeyIcaosForProvince("TR-70")).toEqual([]);
    expect(isIcaoAllowedForProvince("LTAN", "TR-70")).toBe(false);
    expect(isIcaoAllowedForProvince("LTDB", "TR-70")).toBe(false);
    expect(PROVINCE_SPEC_TR_70.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_70.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);

    // Catalog lookups for Saklıkent, Tahtalı, Mut, and Karaman
    const saklikentHits = searchTrNationalCatalog("Antalya Saklıkent", { limit: 3 });
    expect(saklikentHits[0]?.provinceCode).toBe("TR-07");
    expect(saklikentHits[0]?.elevationM).toBeGreaterThanOrEqual(1850);
  });

  it("3. TR-07 Antalya Asimetrisi: Güneyli (135°–235°) Kıble/Lodos Ekstrem Taşkın + 1850–2500m Islak Dağ Karı vs. Kuzeyli (330°–40°) Poyraz Kuru Fön (+4.5°C, %15–25 Nem)", () => {
    // Akdeniz SST normals: winter ~20°C, summer 28–29°C
    const antalyaSea = PROVINCE_SPEC_TR_07.waterBodies[0];
    expect(antalyaSea.monthlyWaterTempNormalsC[0]).toBeGreaterThanOrEqual(19.5); // Ocak ~20°C
    expect(antalyaSea.monthlyWaterTempNormalsC[11]).toBeGreaterThanOrEqual(20.0); // Aralık ~20.6°C
    expect(antalyaSea.monthlyWaterTempNormalsC[6]).toBeGreaterThanOrEqual(28.0); // Temmuz 28.4°C
    expect(antalyaSea.monthlyWaterTempNormalsC[7]).toBeLessThanOrEqual(29.2); // Ağustos 29.0°C

    // Circular wrap-around check for 330°–40° northerly sector vs 135°–235° southerly sector
    expect(isWindInCircularSector(350, { fromDeg: 330, toDeg: 40 })).toBe(true);
    expect(isWindInCircularSector(20, { fromDeg: 330, toDeg: 40 })).toBe(true);
    expect(isWindInCircularSector(195, { fromDeg: 330, toDeg: 40 })).toBe(false);
    expect(isWindInCircularSector(195, { fromDeg: 135, toDeg: 235 })).toBe(true);

    // A) Güneyli (195° Kıble/Lodos) Akdeniz Fırtınası: Bursa Lodos yağış kesmesinin TAM TERSİ!
    // Kıyıda (47m) ekstrem konvektif sağanak (1.62x çarpan, 140 mm/s tavan) + 1850–2500m Saklıkent/Tahtalı'da yoğun ıslak kar!
    const southerlyDeluge = evaluateTr07AntalyaColumnPhysics({
      subBasinId: "antalya_gulf_travertine",
      targetElevationM: 47,
      windFromDirDeg: 195,
      windSpeed850Ms: 18.5,
      rawPrecipMmHr: 42.0,
      baseTemp2mC: 11.8,
      baseRh2mPct: 88,
      temp850C: 2.2, // 850 hPa (~1500m) +2.2°C -> 2100m Saklıkent/Tahtalı ~ -1.2°C ıslak dağ karı!
      month: 1
    });

    expect(southerlyDeluge.regime).toBe("SOUTHERLY_OROG_CONVECTIVE_DELUGE");
    expect(southerlyDeluge.precipMultiplier).toBeCloseTo(1.62, 2);
    expect(southerlyDeluge.adjustedPrecipMmHr).toBeCloseTo(42.0 * 1.62, 1);
    expect(southerlyDeluge.foehnWarmingC).toBe(0);
    expect(southerlyDeluge.activeMountainWetSnow1850To2500m).toBe(true);
    expect(southerlyDeluge.estimatedAlpineSnowSlr).not.toBeNull();
    expect(southerlyDeluge.estimatedAlpineSnowSlr!).toBeGreaterThanOrEqual(6.5);
    expect(southerlyDeluge.estimatedAlpineSnowSlr!).toBeLessThanOrEqual(10.5);

    // Extreme cloudburst cap check: 110 mm/h * 1.62 -> strictly capped at 140 mm/h
    const extremeBurst = evaluateTr07AntalyaColumnPhysics({
      subBasinId: "antalya_gulf_travertine",
      targetElevationM: 10,
      windFromDirDeg: 180,
      windSpeed850Ms: 22,
      rawPrecipMmHr: 110,
      baseTemp2mC: 14.0,
      baseRh2mPct: 92,
      temp850C: 4.0,
      month: 12
    });
    expect(extremeBurst.adjustedPrecipMmHr).toBe(
      TR_07_BESPOKE_PRECIP_AND_FOEHN_LIMITS.maxHourlyPrecipMm
    );
    expect(extremeBurst.adjustedPrecipMmHr).toBe(140);

    // Coupled snow-engine proof at Saklıkent (1920m) vs Antalya Coast (47m) during the exact same southerly storm:
    const antalyaBandsAtSaklikent = resolveProvinceElevationBandSpecs({
      provinceCode: "TR-07",
      referenceElevationM: 1920,
      locationName: "Saklıkent Kayak Merkezi"
    });
    expect(antalyaBandsAtSaklikent[3].isReferenceBand).toBe(true);
    expect(antalyaBandsAtSaklikent[3].elevationM).toBe(1920);

    const saklikentWetSnowSim = simulateCoupledSnowTimeline({
      hours: [
        {
          timeIso: "2026-01-18T12:00",
          dateYmd: "2026-01-18",
          leadHour: 0,
          elevationM: 2050,
          lat: 36.8405,
          lon: 30.3315,
          temp2mC: -0.6,
          rh2mPct: 95,
          wetBulbC: -0.9,
          windSpeedKmh: 38,
          windGustsKmh: 58,
          windDirDeg: 195,
          cloudCoverPct: 100,
          solarElevationDeg: 28,
          shortwaveWm2: 65,
          precipMmHr: 18.5,
          precipP90MmHr: 26.0,
          precipProbPct: 98,
          rawModelSnowfallCm: 14.0,
          precipPhase: "snow",
          freezingLevelM: 1950,
          temp850hPa: 2.2,
          capeJkg: 380,
          seaSurfaceTempC: 19.8,
          lapseRateCPerKm: 5.8
        }
      ]
    });
    expect(saklikentWetSnowSim[0].airSnowCm).toBeGreaterThan(10);
    expect(saklikentWetSnowSim[0].groundSnowCm).toBeGreaterThan(5);

    // B) Kuzeyli (15° Poyraz / 345° Yıldız) Toros Aşan Akış: Kıyıda Kuru Fön (+4.5°C tavan) ve %15–25 Bağıl Nem Çöküşü!
    const northerlyPoyrazFoehn = evaluateTr07AntalyaColumnPhysics({
      subBasinId: "antalya_gulf_travertine",
      targetElevationM: 15,
      windFromDirDeg: 15,
      windSpeed850Ms: 18.0,
      froudeNumber: 1.35,
      rawPrecipMmHr: 0.4, // Toros sırtından sarkan zayıf serpinti virga ile tamamen kurur
      baseTemp2mC: 17.0,
      baseRh2mPct: 58,
      temp850C: 6.0,
      month: 11
    });

    expect(northerlyPoyrazFoehn.regime).toBe("NORTHERLY_POYRAZ_DRY_FOEHN");
    expect(northerlyPoyrazFoehn.foehnWarmingC).toBeGreaterThan(4.0);
    expect(northerlyPoyrazFoehn.foehnWarmingC).toBeLessThanOrEqual(4.5);
    expect(northerlyPoyrazFoehn.adjustedTemp2mC).toBeGreaterThan(21.0);
    expect(northerlyPoyrazFoehn.adjustedRh2mPct).toBeGreaterThanOrEqual(15);
    expect(northerlyPoyrazFoehn.adjustedRh2mPct).toBeLessThanOrEqual(25);
    expect(northerlyPoyrazFoehn.adjustedPrecipMmHr).toBe(0);
    expect(southerlyDeluge.adjustedPrecipMmHr).toBeGreaterThan(
      northerlyPoyrazFoehn.adjustedPrecipMmHr + 60
    );

    // C) Elmalı / Korkuteli (1095m) Toros Ardı Karasal Çanak: Kıyıdan yalıtılmış sert gece ayazı
    expect(
      PROVINCE_SPEC_TR_07.barrierCouplingMatrix.antalya_gulf_travertine.elmali_korkuteli_basin
    ).toBeLessThanOrEqual(0.12);
    const elmaliFrostNight = evaluateTr07AntalyaColumnPhysics({
      subBasinId: "elmali_korkuteli_basin",
      targetElevationM: 1095,
      windFromDirDeg: 20,
      windSpeed850Ms: 2.5,
      rawPrecipMmHr: 0,
      baseTemp2mC: -4.0,
      baseRh2mPct: 82,
      temp850C: -3.5,
      month: 1,
      clearCalmNight: true,
      snowDepthCm: 8
    });
    expect(elmaliFrostNight.regime).toBe("ELMALI_CONTINENTAL_BASIN");
    expect(elmaliFrostNight.adjustedTemp2mC).toBeLessThan(-9.0);
  });

  it("4. Orta Toros Kesiti: TR-33 Mersin (Rüzgarüstü Sağanak + Mut 290m Sıcak Çöküntü + Sertavul Venturi) vs. TR-70 Karaman (0.58x Yağış Gölgesi + Kuru Fön + Sertavul Tipi & Ayaz)", () => {
    const synopticSouthPrecipMmHr = 14.0;

    const mersinWindward = evaluateTr33MersinColumnPhysics({
      subBasinId: "mersin_tarsus_coastal_plain",
      targetElevationM: 11,
      windFromDirDeg: 185,
      windSpeed850Ms: 16.5,
      baseWind10mKmh: 34,
      baseGust10mKmh: 52,
      rawPrecipMmHr: synopticSouthPrecipMmHr,
      baseTemp2mC: 15.2,
      temp850C: 4.5,
      month: 1
    });

    const karamanLeeShadow = evaluateTr70KaramanColumnPhysics({
      subBasinId: "karaman_closed_plain",
      targetElevationM: 1033,
      windFromDirDeg: 185,
      windSpeed850Ms: 16.5,
      baseWind10mKmh: 30,
      baseGust10mKmh: 48,
      froudeNumber: 1.2,
      rawPrecipMmHr: synopticSouthPrecipMmHr,
      baseTemp2mC: 6.5,
      baseRh2mPct: 62
    });

    expect(mersinWindward.regime).toBe("SOUTHERLY_TAURUS_UPSLOPE_RAIN");
    expect(mersinWindward.precipMultiplier).toBeGreaterThan(1.4);
    expect(mersinWindward.precipMultiplier).toBeLessThanOrEqual(
      TR_33_BESPOKE_LIMITS.upslopePrecipMultiplier
    );
    expect(mersinWindward.adjustedPrecipMmHr).toBeGreaterThan(20.0);

    expect(karamanLeeShadow.regime).toBe("SOUTHERLY_TAURUS_RAIN_SHADOW_FOEHN");
    expect(karamanLeeShadow.precipMultiplier).toBe(0.58);
    expect(karamanLeeShadow.adjustedPrecipMmHr).toBeCloseTo(14.0 * 0.58, 2);
    expect(karamanLeeShadow.foehnWarmingC).toBeGreaterThan(2.5);
    expect(karamanLeeShadow.adjustedTemp2mC).toBeGreaterThan(9.0);
    expect(karamanLeeShadow.adjustedRh2mPct).toBeLessThan(48);

    expect(mersinWindward.adjustedPrecipMmHr / karamanLeeShadow.adjustedPrecipMmHr).toBeGreaterThan(
      2.4
    );

    const karamanVirgaDry = evaluateTr70KaramanColumnPhysics({
      subBasinId: "karaman_closed_plain",
      targetElevationM: 1033,
      windFromDirDeg: 195,
      windSpeed850Ms: 13.0,
      baseWind10mKmh: 28,
      baseGust10mKmh: 44,
      froudeNumber: 1.15,
      rawPrecipMmHr: 0.5,
      baseTemp2mC: 9.0,
      baseRh2mPct: 50
    });
    expect(karamanVirgaDry.adjustedPrecipMmHr).toBe(0);

    const karamanSertavulBlizzard = evaluateTr70KaramanColumnPhysics({
      subBasinId: "sertavul_yellibel_taurus_ridge",
      targetElevationM: 1910,
      windFromDirDeg: 340,
      windSpeed850Ms: 15.0,
      baseWind10mKmh: 36,
      baseGust10mKmh: 54,
      rawPrecipMmHr: 3.2,
      baseTemp2mC: -4.5,
      baseRh2mPct: 92,
      nearSertavulYellibelPass: true
    });

    const mersinNorthFoehn = evaluateTr33MersinColumnPhysics({
      subBasinId: "anamur_silifke_subtropical_coast",
      targetElevationM: 10,
      windFromDirDeg: 340,
      windSpeed850Ms: 15.0,
      baseWind10mKmh: 32,
      baseGust10mKmh: 50,
      froudeNumber: 1.25,
      rawPrecipMmHr: 3.2,
      baseTemp2mC: 13.5,
      temp850C: -2.0,
      month: 1,
      nearSertavulGoksuCorridor: true
    });

    expect(karamanSertavulBlizzard.regime).toBe("NORTHERLY_SERTAVUL_BLIZZARD");
    expect(karamanSertavulBlizzard.sertavulBlizzardActive).toBe(true);
    expect(karamanSertavulBlizzard.precipMultiplier).toBeGreaterThan(1.2);
    expect(karamanSertavulBlizzard.adjustedWind10mKmh).toBeCloseTo(36 * 1.44, 1);
    expect(karamanSertavulBlizzard.adjustedGust10mKmh).toBeCloseTo(54 * 1.6, 1);

    expect(mersinNorthFoehn.regime).toBe("NORTHERLY_COASTAL_FOEHN");
    expect(mersinNorthFoehn.foehnWarmingC).toBeGreaterThan(3.0);
    expect(mersinNorthFoehn.venturiActive).toBe(true);
    expect(mersinNorthFoehn.adjustedPrecipMmHr).toBeLessThan(
      karamanSertavulBlizzard.adjustedPrecipMmHr * 0.35
    );

    const mutSummerHeat = evaluateTr33MersinColumnPhysics({
      subBasinId: "mut_goksu_depression",
      targetElevationM: 290,
      windFromDirDeg: 330,
      windSpeed850Ms: 12.5,
      baseWind10mKmh: 28,
      baseGust10mKmh: 42,
      rawPrecipMmHr: 0,
      baseTemp2mC: 39.5,
      temp850C: 25.0,
      month: 7
    });
    expect(mutSummerHeat.regime).toBe("MUT_GOKSU_SUBSIDENCE_HEAT");
    expect(mutSummerHeat.venturiActive).toBe(true);
    expect(mutSummerHeat.adjustedTemp2mC).toBeGreaterThan(43.0);
    expect(mutSummerHeat.adjustedGust10mKmh).toBeCloseTo(42 * 1.62, 1);

    const karamanSevereFrost = evaluateTr70KaramanColumnPhysics({
      subBasinId: "karaman_closed_plain",
      targetElevationM: 1033,
      windFromDirDeg: 45,
      windSpeed850Ms: 2.0,
      baseWind10mKmh: 5,
      baseGust10mKmh: 9,
      rawPrecipMmHr: 0,
      baseTemp2mC: -8.5,
      baseRh2mPct: 80,
      clearCalmNight: true,
      snowDepthCm: 12
    });
    const anamurFrostFree = evaluateTr33MersinColumnPhysics({
      subBasinId: "anamur_silifke_subtropical_coast",
      targetElevationM: 6,
      windFromDirDeg: 60,
      windSpeed850Ms: 3.0,
      baseWind10mKmh: 8,
      baseGust10mKmh: 14,
      rawPrecipMmHr: 0,
      baseTemp2mC: 0.4,
      temp850C: -3.0,
      month: 1
    });
    expect(karamanSevereFrost.regime).toBe("KARAMAN_BASIN_CONTINENTAL_FROST");
    expect(karamanSevereFrost.radiativeFrostCoolingC).toBeGreaterThan(7.0);
    expect(karamanSevereFrost.adjustedTemp2mC).toBeLessThan(-15.5);
    expect(anamurFrostFree.regime).toBe("SUBTROPICAL_COASTAL_FROST_FREE");
    expect(anamurFrostFree.adjustedTemp2mC).toBeGreaterThan(2.0);
  });

  it("5. Bursa TR-16 Dondurulmuş SHA-256 Koruması (%0 Sızıntı) Bozulmadan Kalır", () => {
    const check = verifyBursaImmutabilityManifest();
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  it("6. Dalga 3B Canlı runProvinceCustomColumnPhysicsHook Sayısal Doğrulaması (TR-07 Antalya, TR-33 Mersin, TR-70 Karaman)", () => {
    // =========================================================================
    // A) TR-07 ANTALYA: Güneyli (135°–235°) Orografik Yakınsama vs Poyraz (345°–40°) Föhn vs Elmalı/Korkuteli Polje
    // =========================================================================
    const antalyaGulfSoutherly = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_07,
      makeHookCtx({
        targetLat: 36.8851,
        targetLon: 30.6828,
        targetElevationM: 47,
        subBasinId: "antalya_gulf_travertine",
        isCoastal: true,
        month: 1,
        wind10mSpeedKmh: 36,
        wind10mDirDeg: 185,
        wind850SpeedKmh: 62,
        wind850DirDeg: 190,
        temp2mC: 13.2,
        temp850C: 2.5,
        relHumidityPct: 86,
        cloudCoverPct: 98,
        precipMmHr: 18.0,
        seaOrLakeTempC: 19.8
      })
    );
    expect(antalyaGulfSoutherly.hookApplied).toBe(true);
    expect(antalyaGulfSoutherly.regimeTag).toBe("ANTALYA_GULF_TAURUS_UPSLOPE");
    expect(antalyaGulfSoutherly.precipMultiplier).toBeGreaterThanOrEqual(1.2);
    expect(antalyaGulfSoutherly.precipMultiplier).toBeLessThanOrEqual(1.85);
    expect(antalyaGulfSoutherly.tempDeltaC).toBeLessThanOrEqual(0); // Sahte Lodos Föhn ısınması kesinlikle yok!
    expect(antalyaGulfSoutherly.rhDeltaPct).toBeGreaterThan(0); // Sahte kurutma kesinlikle yok!

    // Akseki–İbradı Geyik Dağları güneydoğulu (145°) yamaçta daha da kuvvetli orografik yakınsama + Saklıkent kar sınırı düşüşü
    const aksekiSlopeSe = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_07,
      makeHookCtx({
        targetLat: 37.0468,
        targetLon: 31.7971,
        targetElevationM: 1063,
        subBasinId: "beydaglari_geyik_windward",
        month: 12,
        wind10mSpeedKmh: 32,
        wind10mDirDeg: 145,
        wind850SpeedKmh: 58,
        wind850DirDeg: 150,
        temp2mC: 5.5,
        temp850C: 2.0,
        relHumidityPct: 90,
        cloudCoverPct: 100,
        precipMmHr: 14.0
      })
    );
    expect(aksekiSlopeSe.hookApplied).toBe(true);
    expect(aksekiSlopeSe.regimeTag).toBe("ANTALYA_GULF_TAURUS_UPSLOPE");
    expect(aksekiSlopeSe.precipMultiplier).toBeGreaterThan(1.55);
    expect(aksekiSlopeSe.precipMultiplier).toBeLessThanOrEqual(1.85);

    const saklikentAlpineStorm = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_07,
      makeHookCtx({
        targetLat: 36.8405,
        targetLon: 30.3315,
        targetElevationM: 1920,
        subBasinId: "taurus_alpine_crest",
        month: 1,
        wind10mSpeedKmh: 40,
        wind10mDirDeg: 195,
        wind850SpeedKmh: 66,
        wind850DirDeg: 200,
        temp2mC: -0.4,
        temp850C: 1.8,
        precipMmHr: 16.0
      })
    );
    expect(saklikentAlpineStorm.hookApplied).toBe(true);
    expect(saklikentAlpineStorm.regimeTag).toBe("ANTALYA_GULF_TAURUS_UPSLOPE");
    expect(saklikentAlpineStorm.snowLineDeltaM).toBeLessThanOrEqual(-150);

    // Kuzeyli Poyraz (345°–40°): Antalya kıyısında gerçek adyabatik Föhn ısınması ve kuruma
    for (const poyrazDeg of [350, 20]) {
      const antalyaPoyrazFoehn = runProvinceCustomColumnPhysicsHook(
        SPEC_TR_07,
        makeHookCtx({
          targetLat: 36.8851,
          targetLon: 30.6828,
          targetElevationM: 47,
          subBasinId: "antalya_gulf_travertine",
          isCoastal: true,
          month: 11,
          wind10mSpeedKmh: 34,
          wind10mDirDeg: poyrazDeg,
          wind850SpeedKmh: 58,
          wind850DirDeg: poyrazDeg,
          temp2mC: 16.5,
          relHumidityPct: 54,
          cloudCoverPct: 20,
          precipMmHr: 0
        })
      );
      expect(antalyaPoyrazFoehn.hookApplied).toBe(true);
      expect(antalyaPoyrazFoehn.regimeTag).toBe("ANTALYA_POYRAZ_FOEHN_DRYING");
      expect(antalyaPoyrazFoehn.tempDeltaC).toBeGreaterThan(2.5);
      expect(antalyaPoyrazFoehn.rhDeltaPct).toBeLessThan(-15);
      expect(antalyaPoyrazFoehn.precipMultiplier).toBeLessThanOrEqual(0.52);
    }

    // Elmalı / Korkuteli (1095 m) kapalı polje: kış kar sınırı düşüşü & gece radyatif ayazı
    const elmaliRadiativeNight = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_07,
      makeHookCtx({
        targetLat: 36.7372,
        targetLon: 29.9121,
        targetElevationM: 1095,
        subBasinId: "elmali_korkuteli_basin",
        isNight: true,
        localHour: 4,
        month: 1,
        temp2mC: -3.5,
        relHumidityPct: 80,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 25,
        wind850SpeedKmh: 12,
        wind850DirDeg: 20,
        cloudCoverPct: 10,
        precipMmHr: 0,
        hasSnowpack: true
      })
    );
    expect(elmaliRadiativeNight.hookApplied).toBe(true);
    expect(elmaliRadiativeNight.regimeTag).toBe("ANTALYA_ELMALI_POLJE_RADIATIVE_FROST");
    expect(elmaliRadiativeNight.tempDeltaC).toBeLessThan(-3.5);
    expect(elmaliRadiativeNight.rhDeltaPct).toBeGreaterThan(10);
    expect(elmaliRadiativeNight.snowLineDeltaM).toBeLessThanOrEqual(-180);

    const korkuteliWinterSnow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_07,
      makeHookCtx({
        targetLat: 37.0565,
        targetLon: 30.191,
        targetElevationM: 1017,
        subBasinId: "elmali_korkuteli_basin",
        isNight: false,
        month: 2,
        temp2mC: 1.4,
        temp850C: -1.5,
        wind10mSpeedKmh: 20,
        wind10mDirDeg: 350,
        wind850SpeedKmh: 38,
        wind850DirDeg: 355,
        cloudCoverPct: 92,
        precipMmHr: 2.8
      })
    );
    expect(korkuteliWinterSnow.hookApplied).toBe(true);
    expect(korkuteliWinterSnow.regimeTag).toBe("ANTALYA_ELMALI_POLJE_WINTER_SNOW");
    expect(korkuteliWinterSnow.tempDeltaC).toBeLessThan(-0.9);
    expect(korkuteliWinterSnow.snowLineDeltaM).toBeLessThanOrEqual(-180);

    // =========================================================================
    // B) TR-33 MERSİN: Bolkar Kıyı/Yamaç Upslope vs Mut–Göksu Yağış Gölgesi & Yaz Fön vs Sertavul Poyraz vs Çamlıyayla Kar
    // =========================================================================
    const mersinCoastUpslope = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_33,
      makeHookCtx({
        targetLat: 36.812,
        targetLon: 34.6411,
        targetElevationM: 11,
        subBasinId: "mersin_tarsus_coastal_plain",
        isCoastal: true,
        month: 1,
        wind10mSpeedKmh: 32,
        wind10mDirDeg: 180,
        wind850SpeedKmh: 56,
        wind850DirDeg: 185,
        temp2mC: 14.0,
        temp850C: 3.5,
        precipMmHr: 12.0,
        seaOrLakeTempC: 18.6
      })
    );
    expect(mersinCoastUpslope.hookApplied).toBe(true);
    expect(mersinCoastUpslope.regimeTag).toBe("MERSIN_BOLKAR_TAURUS_UPSLOPE");
    expect(mersinCoastUpslope.precipMultiplier).toBeGreaterThan(1.3);
    expect(mersinCoastUpslope.tempDeltaC).toBeLessThanOrEqual(0);

    const mutSouthRainShadow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_33,
      makeHookCtx({
        targetLat: 36.6514,
        targetLon: 33.4339,
        targetElevationM: 165, // Göksu çöküntü tabanı (~160 m)
        subBasinId: "mut_goksu_depression",
        month: 1,
        wind10mSpeedKmh: 24,
        wind10mDirDeg: 190,
        wind850SpeedKmh: 52,
        wind850DirDeg: 195,
        temp2mC: 13.0,
        precipMmHr: 12.0
      })
    );
    expect(mutSouthRainShadow.hookApplied).toBe(true);
    expect(mutSouthRainShadow.regimeTag).toBe("MERSIN_MUT_GOKSU_RAIN_SHADOW");
    expect(mutSouthRainShadow.precipMultiplier).toBeLessThanOrEqual(0.6);
    expect(mersinCoastUpslope.precipMultiplier / mutSouthRainShadow.precipMultiplier).toBeGreaterThan(
      2.2
    );

    const mutSummerSuperHeat = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_33,
      makeHookCtx({
        targetLat: 36.6514,
        targetLon: 33.4339,
        targetElevationM: 165,
        subBasinId: "mut_goksu_depression",
        month: 7,
        localHour: 15,
        isNight: false,
        wind10mSpeedKmh: 28,
        wind10mDirDeg: 335,
        wind850SpeedKmh: 46,
        wind850DirDeg: 340,
        temp2mC: 39.2,
        relHumidityPct: 26,
        cloudCoverPct: 8,
        precipMmHr: 0
      })
    );
    expect(mutSummerSuperHeat.hookApplied).toBe(true);
    expect(mutSummerSuperHeat.regimeTag).toBe("MERSIN_MUT_GOKSU_FOEHN_SUPERHEAT");
    expect(mutSummerSuperHeat.tempDeltaC).toBeGreaterThan(3.0);
    expect(mutSummerSuperHeat.rhDeltaPct).toBeLessThan(-14);
    expect(mutSummerSuperHeat.windSpeedMultiplier).toBeGreaterThan(1.2);

    const sertavulPoyrazChute = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_33,
      makeHookCtx({
        targetLat: 36.895,
        targetLon: 33.2694,
        targetElevationM: 1650,
        subBasinId: "sertavul_bolkar_crest",
        month: 1,
        wind10mSpeedKmh: 36,
        wind10mDirDeg: 20, // Poyraz kanalizasyonu
        wind850SpeedKmh: 58,
        wind850DirDeg: 15,
        temp2mC: -2.0,
        temp850C: -3.5,
        precipMmHr: 2.5
      })
    );
    expect(sertavulPoyrazChute.hookApplied).toBe(true);
    expect(sertavulPoyrazChute.regimeTag).toBe("MERSIN_SERTAVUL_POYRAZ_CHANNEL");
    expect(sertavulPoyrazChute.windSpeedMultiplier).toBeGreaterThan(1.35);
    expect(sertavulPoyrazChute.windGustMultiplier).toBeGreaterThan(1.45);
    expect(sertavulPoyrazChute.snowLineDeltaM).toBeLessThanOrEqual(-200);

    const camliyaylaSnowBelt = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_33,
      makeHookCtx({
        targetLat: 37.1756,
        targetLon: 34.605,
        targetElevationM: 1115,
        subBasinId: "bolkar_central_taurus_slope",
        month: 1,
        wind10mSpeedKmh: 28,
        wind10mDirDeg: 180,
        wind850SpeedKmh: 54,
        wind850DirDeg: 185,
        temp2mC: 1.8,
        temp850C: 1.2,
        precipMmHr: 9.5
      })
    );
    expect(camliyaylaSnowBelt.hookApplied).toBe(true);
    expect(camliyaylaSnowBelt.regimeTag).toBe("MERSIN_CAMLIYAYLA_ARSLANKOY_SNOW_UPSLOPE");
    expect(camliyaylaSnowBelt.precipMultiplier).toBeGreaterThan(1.4);
    expect(camliyaylaSnowBelt.snowLineDeltaM).toBeLessThanOrEqual(-180);

    // =========================================================================
    // C) TR-70 KARAMAN: Sertavul Kuzey Ağzı Lodos/Poyraz, Karaman–Ayrancı Ayazı & Taşeli Toros Aşımı Kar Farkı
    // =========================================================================
    const sarivelilerTaseliSpillover = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_70,
      makeHookCtx({
        targetLat: 36.7075,
        targetLon: 32.6223,
        targetElevationM: 1743,
        subBasinId: "sertavul_yellibel_taurus_ridge",
        month: 1,
        wind10mSpeedKmh: 34,
        wind10mDirDeg: 190,
        wind850SpeedKmh: 58,
        wind850DirDeg: 195,
        temp2mC: -0.8,
        temp850C: 1.0,
        relHumidityPct: 92,
        cloudCoverPct: 100,
        precipMmHr: 8.5
      })
    );
    const karamanPlainLodosShadow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_70,
      makeHookCtx({
        targetLat: 37.1932,
        targetLon: 33.2202,
        targetElevationM: 1033,
        subBasinId: "karaman_closed_plain",
        month: 1,
        wind10mSpeedKmh: 34,
        wind10mDirDeg: 190,
        wind850SpeedKmh: 58,
        wind850DirDeg: 195,
        temp2mC: 7.5,
        temp850C: 1.0,
        relHumidityPct: 58,
        cloudCoverPct: 75,
        precipMmHr: 8.5
      })
    );

    expect(sarivelilerTaseliSpillover.hookApplied).toBe(true);
    expect(sarivelilerTaseliSpillover.regimeTag).toBe("KARAMAN_TASELI_SPILLOVER_SNOW");
    expect(sarivelilerTaseliSpillover.precipMultiplier).toBeGreaterThan(1.4);
    expect(sarivelilerTaseliSpillover.snowLineDeltaM).toBeLessThanOrEqual(-220);
    expect(sarivelilerTaseliSpillover.tempDeltaC).toBeLessThan(-1.0);

    expect(karamanPlainLodosShadow.hookApplied).toBe(true);
    expect(karamanPlainLodosShadow.regimeTag).toBe("KARAMAN_SERTAVUL_LODOS_FOEHN_SHADOW");
    expect(karamanPlainLodosShadow.precipMultiplier).toBeLessThanOrEqual(0.58);
    expect(karamanPlainLodosShadow.tempDeltaC).toBeGreaterThan(2.0);
    expect(karamanPlainLodosShadow.rhDeltaPct).toBeLessThan(-12);
    expect(karamanPlainLodosShadow.windSpeedMultiplier).toBeGreaterThan(1.18);
    expect(
      sarivelilerTaseliSpillover.precipMultiplier / karamanPlainLodosShadow.precipMultiplier
    ).toBeGreaterThan(2.4);

    // Sertavul kuzey ağzı Poyraz tipi kanalizasyonu
    const sertavulNorthMouthPoyraz = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_70,
      makeHookCtx({
        targetLat: 36.935,
        targetLon: 33.255,
        targetElevationM: 1910,
        subBasinId: "sertavul_yellibel_taurus_ridge",
        month: 1,
        wind10mSpeedKmh: 38,
        wind10mDirDeg: 10,
        wind850SpeedKmh: 60,
        wind850DirDeg: 5,
        temp2mC: -4.2,
        temp850C: -6.0,
        relHumidityPct: 90,
        cloudCoverPct: 96,
        precipMmHr: 3.5
      })
    );
    expect(sertavulNorthMouthPoyraz.hookApplied).toBe(true);
    expect(sertavulNorthMouthPoyraz.regimeTag).toBe("KARAMAN_SERTAVUL_POYRAZ_BLIZZARD");
    expect(sertavulNorthMouthPoyraz.windSpeedMultiplier).toBeGreaterThan(1.38);
    expect(sertavulNorthMouthPoyraz.windGustMultiplier).toBeGreaterThan(1.5);
    expect(sertavulNorthMouthPoyraz.precipMultiplier).toBeGreaterThan(1.25);
    expect(sertavulNorthMouthPoyraz.snowLineDeltaM).toBeLessThanOrEqual(-240);

    // Karaman–Ayrancı kapalı step çanağı kış gece radyatif ayazı
    const ayranciSteppeFrost = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_70,
      makeHookCtx({
        targetLat: 37.3372,
        targetLon: 33.7211,
        targetElevationM: 1186,
        subBasinId: "karaman_closed_plain",
        isNight: true,
        localHour: 5,
        month: 1,
        temp2mC: -7.0,
        relHumidityPct: 78,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 60,
        wind850SpeedKmh: 10,
        wind850DirDeg: 50,
        cloudCoverPct: 5,
        precipMmHr: 0,
        hasSnowpack: true
      })
    );
    expect(ayranciSteppeFrost.hookApplied).toBe(true);
    expect(ayranciSteppeFrost.regimeTag).toBe("KARAMAN_STEPPE_BASIN_RADIATIVE_FROST");
    expect(ayranciSteppeFrost.tempDeltaC).toBeLessThan(-4.5);
    expect(ayranciSteppeFrost.rhDeltaPct).toBeGreaterThan(14);
    expect(ayranciSteppeFrost.windSpeedMultiplier).toBeLessThan(0.85);
  });

  it("7. urbanHeatIsland, Havalimanı Karantinası (LTAI, LTFG, LTDB), MGM_STATION_DEM_BY_ISTNO ve AUD-01 Kilitlerinin %100 Korunması", () => {
    expect(SPEC_TR_07.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTAI", "LTFG"]);
    expect(SPEC_TR_33.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTDB"]);
    expect(SPEC_TR_70.urbanHeatIsland?.coldBasinAirportIcaos).toEqual([]);

    // AUD-01 sayısal & topografik kilitleri
    expect(SPEC_TR_07.directionalBarriers[0].upslopeSpec.maxPrecipMultiplierCap).toBeGreaterThanOrEqual(
      1.55
    );
    expect(SPEC_TR_07.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBeGreaterThanOrEqual(
      0.75
    );
    expect(SPEC_TR_33.venturiCorridors[0].speedMultiplier).toBeGreaterThanOrEqual(1.4);
    expect(SPEC_TR_70.venturiCorridors[0].speedMultiplier).toBeGreaterThanOrEqual(1.4);
    expect(SPEC_TR_70.waterBodies).toHaveLength(0);

    // AUD01-DEFECT-02: TR-33 tr-33-sertavul-gecidi ve tüm curatedSubLocations kendi TR-XX ADM1 poligonunda kalır
    for (const spec of REG_06_SPECS) {
      expect(spec.icaoWhitelist).toEqual(TURKEY_ICAO_WHITELIST_BY_PROVINCE[spec.provinceCode]);
      const pName = TR_PROVINCE_NAMES_BY_CODE[spec.provinceCode];
      for (const sub of spec.curatedSubLocations) {
        expect(resolveProvinceCode({ lat: sub.lat, lon: sub.lon }).provinceCode).toBe(
          spec.provinceCode
        );
        expect(
          resolveProvinceCode({
            lat: sub.lat,
            lon: sub.lon,
            admin1: `${pName} · Zirve`,
            countryCode: "TR"
          }).provinceCode
        ).toBe(spec.provinceCode);
      }

      // Tüm sayısal stationOverrides DEM değerleri MGM_STATION_DEM_BY_ISTNO ile birebir eşittir
      for (const ov of Object.values(spec.stationOverrides)) {
        if (typeof ov.stationId === "number" && MGM_STATION_DEM_BY_ISTNO[ov.stationId] !== undefined) {
          expect(
            ov.demElevationM,
            `${spec.provinceCode} stationOverride ${ov.stationId} DEM mismatch`
          ).toBe(MGM_STATION_DEM_BY_ISTNO[ov.stationId]);
        }
      }
    }

    // Merkez istasyonlar manşete dahil, merkez dışı meydanlar ve MGM ikizleri karantinada (excludeFromCenterHeadline: true)
    expect(SPEC_TR_07.stationOverrides["17302"].excludeFromCenterHeadline).toBeUndefined();
    for (const k of ["17300", "LTAI", "ICAO_LTAI", "17974", "LTFG", "ICAO_LTFG"]) {
      expect(SPEC_TR_07.stationOverrides[k]?.excludeFromCenterHeadline, `TR-07 ${k}`).toBe(true);
    }

    expect(SPEC_TR_33.stationOverrides["17340"].excludeFromCenterHeadline).toBeUndefined();
    for (const k of ["17345", "17978", "LTDB", "ICAO_LTDB"]) {
      expect(SPEC_TR_33.stationOverrides[k]?.excludeFromCenterHeadline, `TR-33 ${k}`).toBe(true);
    }

    expect(SPEC_TR_70.stationOverrides["17246"].excludeFromCenterHeadline).toBeUndefined();

    // Canlı Cressman kanıtı: Antalya Muratpaşa Merkez (47m, +9.4°C), Aksu ova kenarındaki soğuk LTAI (+4.1°C) tarafından soğutulmaz
    const antalyaCenterSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_07,
      target: {
        lat: SPEC_TR_07.primaryCenter.lat,
        lon: SPEC_TR_07.primaryCenter.lon,
        elevationM: SPEC_TR_07.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 10,
        wind10mSpeedKmh: 5,
        wind10mDirDeg: 30
      },
      stations: [
        {
          stationId: 17302,
          provinceCode: "TR-07",
          lat: 36.8851,
          lon: 30.6828,
          elevationM: 47,
          tempC: 9.4
        },
        {
          stationId: 17300,
          icaoId: "LTAI",
          provinceCode: "TR-07",
          lat: 36.8987,
          lon: 30.8005,
          elevationM: 54,
          tempC: 4.1
        },
        {
          stationId: "LTFG",
          icaoId: "LTFG",
          provinceCode: "TR-07",
          lat: 36.2993,
          lon: 32.3014,
          elevationM: 28,
          tempC: 13.5
        }
      ]
    });
    expect(antalyaCenterSolved).not.toBeNull();
    expect(antalyaCenterSolved!.tempC).toBeGreaterThan(8.8);
    expect(antalyaCenterSolved!.tempC).toBeLessThan(10.0);

    // Canlı Cressman kanıtı: Mersin Merkez (11m, +8.8°C), Tarsus/Yenice ovasındaki soğuk LTDB (+2.6°C) tarafından soğutulmaz
    const mersinCenterSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_33,
      target: {
        lat: SPEC_TR_33.primaryCenter.lat,
        lon: SPEC_TR_33.primaryCenter.lon,
        elevationM: SPEC_TR_33.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 12,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 40
      },
      stations: [
        {
          stationId: 17340,
          provinceCode: "TR-33",
          lat: 36.7808,
          lon: 34.6031,
          elevationM: 11,
          tempC: 8.8
        },
        {
          stationId: 17345,
          icaoId: "LTDB",
          provinceCode: "TR-33",
          lat: 36.895,
          lon: 35.065,
          elevationM: 8,
          tempC: 2.6
        }
      ]
    });
    expect(mersinCenterSolved).not.toBeNull();
    expect(mersinCenterSolved!.tempC).toBeGreaterThan(8.2);
    expect(mersinCenterSolved!.tempC).toBeLessThan(9.5);
  });

  it("8. TR_NATIONAL_CATALOG Tüm İlçe/Zirve Alt-Havza Çözümlemesi (Toroslar 75m, Mut, Elmalı, Ermenek Dahil) ve Antalya Güneyli Cephede OROGRAPHIC_UPSLOPE (suppressFoehnDrizzle === false) Kanıtı", () => {
    // AUD01-DEFECT-01: unhinted primaryCenter -> primaryCenter.subBasinId
    for (const spec of REG_06_SPECS) {
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenter.subBasinId).toBe(spec.primaryCenter.subBasinId);

      const validBasinSet = new Set(spec.subBasins.map((sb) => sb.id));
      const provCatalogEntries = TR_NATIONAL_CATALOG.filter(
        (e) => e.provinceCode === spec.provinceCode
      );
      expect(provCatalogEntries.length).toBeGreaterThanOrEqual(7);

      for (const entry of provCatalogEntries) {
        const meta = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(validBasinSet.has(meta.subBasinId), `${entry.id} -> ${meta.subBasinId}`).toBe(true);
      }
    }

    const resolveDistrictSubBasin = (
      spec: ProvinceSpec,
      query: string,
      expectedElevationM?: number
    ): string => {
      const hits = searchTrNationalCatalog(query, {
        provinceHint: spec.provinceCode,
        limit: 5
      });
      const hit = hits.find((h) => h.provinceCode === spec.provinceCode)!;
      expect(hit, `Catalog missing ${query} in ${spec.provinceCode}`).toBeDefined();
      if (expectedElevationM !== undefined) {
        expect(hit.elevationM).toBe(expectedElevationM);
      }
      return resolveProvinceTargetMetadata(spec, {
        lat: hit.lat,
        lon: hit.lon,
        elevationM: hit.elevationM
      }).subBasinId;
    };

    // TR-07 Antalya ilçe ve zirve alt-havza doğrulamaları
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Muratpaşa")).toBe("antalya_gulf_travertine");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Konyaaltı")).toBe("antalya_gulf_travertine");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Alanya")).toBe("pamphylia_alanya_coast");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Kaş")).toBe("lycian_west_coast");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Akseki", 1063)).toBe("beydaglari_geyik_windward");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "İbradı", 1036)).toBe("beydaglari_geyik_windward");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Elmalı", 1095)).toBe("elmali_korkuteli_basin");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Korkuteli", 1017)).toBe("elmali_korkuteli_basin");
    expect(resolveDistrictSubBasin(SPEC_TR_07, "Saklıkent Kayak Merkezi", 1920)).toBe(
      "taurus_alpine_crest"
    );

    // TR-33 Mersin onarılmış ilçe alt-havza doğrulamaları (Toroslar 75m dahil!)
    expect(resolveDistrictSubBasin(SPEC_TR_33, "Toroslar", 75)).toBe(
      "mersin_tarsus_coastal_plain"
    );
    expect(resolveDistrictSubBasin(SPEC_TR_33, "Yenişehir", 18)).toBe(
      "mersin_tarsus_coastal_plain"
    );
    expect(resolveDistrictSubBasin(SPEC_TR_33, "Mut", 340)).toBe("mut_goksu_depression");
    expect(resolveDistrictSubBasin(SPEC_TR_33, "Anamur", 6)).toBe(
      "anamur_silifke_subtropical_coast"
    );
    expect(resolveDistrictSubBasin(SPEC_TR_33, "Çamlıyayla", 1115)).toBe(
      "bolkar_central_taurus_slope"
    );

    // TR-70 Karaman ilçe alt-havza doğrulamaları
    expect(resolveDistrictSubBasin(SPEC_TR_70, "Ayrancı", 1186)).toBe("karaman_closed_plain");
    expect(resolveDistrictSubBasin(SPEC_TR_70, "Kazımkarabekir", 1070)).toBe(
      "karaman_closed_plain"
    );
    expect(resolveDistrictSubBasin(SPEC_TR_70, "Ermenek", 1415)).toBe("ermenek_goksu_canyon");
    expect(resolveDistrictSubBasin(SPEC_TR_70, "Başyayla", 1480)).toBe("ermenek_goksu_canyon");
    expect(resolveDistrictSubBasin(SPEC_TR_70, "Sarıveliler", 1743)).toBe(
      "sertavul_yellibel_taurus_ridge"
    );

    // Antalya (TR-07) ve Mersin (TR-33) güneyli cephede sahte LODOS_FOEHN yerine OROGRAPHIC_UPSLOPE (suppressFoehnDrizzle === false) kanıtı
    for (const point of [
      { spec: SPEC_TR_07, lat: 36.8851, lon: 30.6828, elevationM: 47 }, // Antalya Merkez
      { spec: SPEC_TR_07, lat: 37.0468, lon: 31.7971, elevationM: 1063 }, // Akseki
      { spec: SPEC_TR_07, lat: 36.5507, lon: 31.9803, elevationM: 6 }, // Alanya
      { spec: SPEC_TR_33, lat: 36.812, lon: 34.6411, elevationM: 11 } // Mersin Merkez
    ]) {
      const resolvedTarget = resolveProvinceTargetMetadata(point.spec, {
        lat: point.lat,
        lon: point.lon,
        elevationM: point.elevationM
      });
      const barrierEffect = applyDirectionalBarrierRules({
        spec: point.spec,
        target: resolvedTarget,
        drivers: {
          localHour: 10,
          month: 1,
          isNight: false,
          cloudCoverPct: 100,
          wind10mDirDeg: 185,
          wind10mSpeedKmh: 38,
          wind850DirDeg: 190,
          wind850SpeedKmh: 62
        }
      });
      expect(barrierEffect.isGenuineLeeFoehn).toBe(false);
      expect(barrierEffect.isUpslopeOrographic).toBe(true);
      expect(barrierEffect.foehnTempDeltaC).toBe(0);
      expect(barrierEffect.precipMultiplier).toBeGreaterThan(1.2);

      const synoptic = resolveNationalSynopticRegime({
        spec: point.spec,
        subBasinId: resolvedTarget.subBasinId,
        barrierEffect,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 38,
        wind850DirDeg: 190,
        wind850SpeedKmh: 62,
        precipMmHr: 15.0
      });
      expect(synoptic.regime).toBe("OROGRAPHIC_UPSLOPE");
      expect(synoptic.suppressFoehnDrizzle).toBe(false);
      expect(synoptic.isGenuineLeeFoehn).toBe(false);
      expect(synoptic.isUpslopeOrographic).toBe(true);
    }
  });
});
