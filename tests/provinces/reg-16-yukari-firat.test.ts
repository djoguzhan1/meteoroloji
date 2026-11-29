import { describe, expect, it } from "vitest";
import {
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  getTrProvinceCenterEntry,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import { PROVINCE_CALIBRATION_TR_23 } from "../../lib/provinces/emos-weights/tr-23";
import { PROVINCE_CALIBRATION_TR_24 } from "../../lib/provinces/emos-weights/tr-24";
import { PROVINCE_CALIBRATION_TR_44 } from "../../lib/provinces/emos-weights/tr-44";
import { PROVINCE_CALIBRATION_TR_62 } from "../../lib/provinces/emos-weights/tr-62";
import {
  applyDirectionalBarrierRules,
  computeProvinceMicroclimateOffsetC,
  computeProvinceSeaMaritimityIndex,
  isTrueMarineWaterBody,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import { evaluateProvinceCalibratedHour } from "../../lib/provinces/engine/province-mos-engine";
import {
  computeProvinceLiveVerticalProfile,
  evaluateProvinceWaterBodyRegime,
  integrateProvinceVerticalDeltaC,
  type ProvinceEngineSpec
} from "../../lib/provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import {
  interpolateProvinceOrographicWeight,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_23_DEFAULT, {
  PROVINCE_SPEC_TR_23,
  SPEC_TR_23,
  TR_23_CALIBRATION_ANCHOR_META
} from "../../lib/provinces/specs/tr-23";
import PROVINCE_SPEC_TR_24_DEFAULT, {
  PROVINCE_SPEC_TR_24,
  SPEC_TR_24,
  TR_24_KARASU_GRABEN_META
} from "../../lib/provinces/specs/tr-24";
import PROVINCE_SPEC_TR_44_DEFAULT, {
  PROVINCE_SPEC_TR_44,
  SPEC_TR_44,
  TR_44_APRICOT_BASIN_META
} from "../../lib/provinces/specs/tr-44";
import PROVINCE_SPEC_TR_62_DEFAULT, {
  PROVINCE_SPEC_TR_62,
  SPEC_TR_62,
  TR_62_MUNZUR_OVACIK_META
} from "../../lib/provinces/specs/tr-62";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";

const REG_16_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_23,
  PROVINCE_SPEC_TR_24,
  PROVINCE_SPEC_TR_44,
  PROVINCE_SPEC_TR_62
];

function collectNumericMgmStationIds(spec: ProvinceSpec): number[] {
  const ids = new Set<number>([
    spec.primaryCenter.mgmIstNo,
    spec.primaryCenter.mgmSaatlikIstNo
  ]);
  for (const [key, ov] of Object.entries(spec.stationOverrides)) {
    const kNum = Number(key);
    if (Number.isFinite(kNum) && kNum > 0) ids.add(kNum);
    const sid = Number(ov.stationId);
    if (Number.isFinite(sid) && sid > 0) ids.add(sid);
  }
  for (const wb of spec.waterBodies) {
    for (const mId of wb.mgmMarineStationIds) {
      ids.add(mId);
    }
  }
  return [...ids];
}

describe("Wave 3C REG-16: Upper Euphrates Depression Basins & Munzur Wall (TR-23, TR-24, TR-44, TR-62)", () => {
  it("exports frozen, contract-complete ProvinceSpecs aligned with metar-verify, ADM1 polygons, and EMOS calibration bundles", () => {
    expect(PROVINCE_SPEC_TR_23_DEFAULT).toBe(PROVINCE_SPEC_TR_23);
    expect(PROVINCE_SPEC_TR_24_DEFAULT).toBe(PROVINCE_SPEC_TR_24);
    expect(PROVINCE_SPEC_TR_44_DEFAULT).toBe(PROVINCE_SPEC_TR_44);
    expect(PROVINCE_SPEC_TR_62_DEFAULT).toBe(PROVINCE_SPEC_TR_62);

    expect(SPEC_TR_23).toBe(PROVINCE_SPEC_TR_23);
    expect(SPEC_TR_24).toBe(PROVINCE_SPEC_TR_24);
    expect(SPEC_TR_44).toBe(PROVINCE_SPEC_TR_44);
    expect(SPEC_TR_62).toBe(PROVINCE_SPEC_TR_62);

    expect(PROVINCE_SPEC_TR_23.calibrationTier).toBe(PROVINCE_CALIBRATION_TR_23.calibrationTier);
    expect(PROVINCE_SPEC_TR_24.calibrationTier).toBe(PROVINCE_CALIBRATION_TR_24.calibrationTier);
    expect(PROVINCE_SPEC_TR_44.calibrationTier).toBe(PROVINCE_CALIBRATION_TR_44.calibrationTier);
    expect(PROVINCE_SPEC_TR_62.calibrationTier).toBe(PROVINCE_CALIBRATION_TR_62.calibrationTier);

    for (const spec of REG_16_SPECS) {
      expect(spec.region).toBe("EASTERN_ANATOLIA");
      expect(spec.climateRegion).toBe("DOGU_ANADOLU");
      expect(spec.curatedSubLocations).toHaveLength(4);
      expect(spec.stencil9Points).toHaveLength(9);

      // Exact alignment with authoritative national METAR whitelist
      expect(spec.icaoWhitelist).toEqual(getAllowedTurkeyIcaosForProvince(spec.provinceCode));

      const knots = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(knots[0]).toBeLessThan(knots[1]);
      expect(knots[1]).toBeLessThan(knots[2]);
      expect(knots[2]).toBeLessThan(knots[3]);
      expect(knots[3]).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);

      const subBasinIds = spec.subBasins.map((sb) => sb.id);
      for (const a of subBasinIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subBasinIds) {
          const ab = spec.barrierCouplingMatrix[a]?.[b];
          const ba = spec.barrierCouplingMatrix[b]?.[a];
          expect(ab).toBeGreaterThan(0);
          expect(ab).toBeLessThanOrEqual(1.0);
          expect(ab).toBeCloseTo(ba, 6);
        }
      }

      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subBasinIds).toContain(ov.subBasinId);
      }

      // Primary center, curated sub-locations, and stencil points must resolve strictly inside spec.provinceCode!
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        admin1: spec.nameTr,
        countryCode: "TR"
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      for (const sub of spec.curatedSubLocations) {
        const res = resolveProvinceCode({
          lat: sub.lat,
          lon: sub.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(
          res.provinceCode,
          `SubLocation ${sub.id} resolved to ${res.provinceCode}`
        ).toBe(spec.provinceCode);
      }

      for (const st of spec.stencil9Points) {
        const res = resolveProvinceCode({
          lat: st.lat,
          lon: st.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(
          res.provinceCode,
          `Stencil point ${st.key} resolved to ${res.provinceCode}`
        ).toBe(spec.provinceCode);
      }
    }
  });

  it("TR-23 Elazığ: models Uluova (WMO 17202 / LTCA), Keban & Hazar freshwater thermal moderation with STRICTLY ZERO sea DEK, Hazarbaba 2347 m ski peak, and Maden–Ergani SE moisture corridor", () => {
    expect(PROVINCE_SPEC_TR_23.primaryCenter.wmoId).toBe("17202");
    expect(PROVINCE_CALIBRATION_TR_23.wmoStationId).toBe("17202");
    expect(PROVINCE_SPEC_TR_23.icaoWhitelist).toEqual(["LTCA"]);
    expect(TR_23_CALIBRATION_ANCHOR_META.openSeaDekAllowed).toBe(false);
    expect(PROVINCE_SPEC_TR_23.verticalProfileSpec.maxPhysicalPeakM).toBe(2347);

    // Keban & Hazar must be pure `fresh_lake` with `useOpenMeteoMarineApi: false` and `effectiveFetchKm < 25`
    expect(PROVINCE_SPEC_TR_23.waterBodies).toHaveLength(2);
    for (const wb of PROVINCE_SPEC_TR_23.waterBodies) {
      expect(wb.kind).toBe("fresh_lake");
      expect(wb.useOpenMeteoMarineApi).toBe(false);
      expect(wb.effectiveFetchKm).toBeLessThan(25);
    }

    // Even during a brutal -18°C 850/700 hPa polar outbreak, Keban & Hazar NEVER trigger open-sea DEK!
    const dekCheck = evaluateSeaEffectSnow({
      lat: 38.6443,
      lon: 39.2561,
      provinceCode: "TR-23",
      waterBodies: PROVINCE_SPEC_TR_23.waterBodies,
      temp850hPa: -18,
      temp700hPa: -26,
      surfaceTempC: -3.5,
      windSpeedKmh: 38,
      windDirDeg: 25,
      precipMmHr: 1.8,
      month: 1
    });
    expect(dekCheck.status).toBe("none");

    // Yet Keban Reservoir positively buffers winter frost along Keban/Fırat shoreline (`marineThermalModerationC > 0`)
    const kebanShoreTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_23, {
      lat: 38.7933,
      lon: 38.7492,
      elevationM: 823,
      isCoastal: true,
      coastalDistanceKm: 2
    });
    const kebanMod = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_23,
      target: kebanShoreTarget,
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 40,
        wind10mDirDeg: 15,
        wind10mSpeedKmh: 16
      },
      ambientTempC: -4.0
    });
    expect(kebanMod.marineThermalModerationC).toBeGreaterThan(0.5);

    // Maden–Ergani SE moist inflow (160°, 54 km/h) drives Hazarbaba (2,347 m) orographic upslope precipitation
    const hazarbabaTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_23, {
      lat: 38.4107,
      lon: 39.3205,
      elevationM: 2075,
      subBasinId: "TR23_HAZARBABA_TAURUS_SUMMIT"
    });
    const madenUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_23,
      target: hazarbabaTarget,
      drivers: {
        localHour: 9,
        month: 2,
        isNight: false,
        cloudCoverPct: 95,
        wind850DirDeg: 160,
        wind850SpeedKmh: 54
      }
    });
    expect(madenUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(madenUpslope.precipMultiplier).toBeGreaterThan(1.3);
  });

  it("TR-24 Erzincan: captures +5–7°C daytime Karasu graben warmth vs Erzurum/Bayburt, Keşiş (3549 m) / Munzur (3462 m) shielding, deep nocturnal graben inversion, and Ergan Ski (2970 m) alpine profile", () => {
    expect(PROVINCE_SPEC_TR_24.primaryCenter.wmoId).toBe("17092");
    expect(PROVINCE_CALIBRATION_TR_24.wmoStationId).toBe("17092");
    expect(PROVINCE_SPEC_TR_24.icaoWhitelist).toEqual(["LTCD"]);
    expect(PROVINCE_SPEC_TR_24.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_24.verticalProfileSpec.maxPhysicalPeakM).toBe(3549);
    expect(TR_24_KARASU_GRABEN_META.erganSkiSummitM).toBe(2970);

    // 1. Climatological proof: Erzincan daytime winter Tmax is 5–7°C milder than Erzurum (TR-25) & Bayburt (TR-69)!
    const janTmaxErzincan = PROVINCE_SPEC_TR_24.primaryCenter.monthlyTmaxNormalsC[0];
    const janTmaxErzurum = TR81_CLIMATOLOGY_1991_2020["TR-25"].tmaxC[0];
    const febTmaxErzincan = PROVINCE_SPEC_TR_24.primaryCenter.monthlyTmaxNormalsC[1];
    const febTmaxErzurum = TR81_CLIMATOLOGY_1991_2020["TR-25"].tmaxC[1];
    expect(janTmaxErzincan - janTmaxErzurum).toBeGreaterThanOrEqual(5.0);
    expect(febTmaxErzincan - febTmaxErzurum).toBeGreaterThanOrEqual(5.0);

    // 2. Keşiş/Esence (3549 m) shields Karasu graben on northerly flow (Foehn subsidence warming + rain shadow)
    const grabenTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_24, {
      lat: 39.7523,
      lon: 39.4868,
      elevationM: 1216
    });
    const kesisShield = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_24,
      target: grabenTarget,
      drivers: {
        localHour: 14,
        month: 1,
        isNight: false,
        cloudCoverPct: 35,
        wind850DirDeg: 10,
        wind850SpeedKmh: 62,
        bruntVaisalaFreqS1: 0.0095
      }
    });
    expect(kesisShield.activeRegime).toBe("FOEHN_LEE");
    expect(kesisShield.foehnTempDeltaC).toBeGreaterThan(2.8);
    expect(kesisShield.precipMultiplier).toBeLessThan(0.8);

    // 3. Clear winter night over snowpack triggers deep Karasu graben inversion (+5.6°C/km base + snow boost)
    const grabenInversion = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_24 as ProvinceEngineSpec,
      stations: [
        {
          stationId: 17092,
          provinceCode: "TR-24",
          lat: 39.7102,
          lon: 39.527,
          elevationM: 1156,
          tempC: -19.5,
          snowDepthCm: 28,
          subBasinId: "TR24_ERZINCAN_KARASU_GRABEN"
        },
        {
          stationId: 18199,
          provinceCode: "TR-24",
          lat: 39.9044,
          lon: 38.7672,
          elevationM: 1594,
          tempC: -14.2,
          snowDepthCm: 45,
          subBasinId: "TR24_REFAHIYE_SAKALTUTAN_TERCAN_PASSES"
        }
      ],
      cloudCoverPct: 5,
      wind10mSpeedKmh: 2,
      wind850SpeedKmh: 7,
      isNight: true,
      hasSnowpack: true
    });
    expect(grabenInversion.snowpackAmplified).toBe(true);
    expect(grabenInversion.boundaryLayerState).toBe("STRONG_INVERSION");
    expect(grabenInversion.lowerPoolLapseCPerKm).toBeGreaterThan(6.0);
    expect(grabenInversion.inversionStrengthC).toBeGreaterThan(2.5);

    // 4. Ergan Dağı Ski Center (~2,970 m ridge) vs Karasu Graben (1,216 m) standard mixed-day alpine cooling (> 10°C colder!)
    const dayMixed = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_24,
      stations: [],
      cloudCoverPct: 55,
      wind10mSpeedKmh: 20,
      wind850SpeedKmh: 40,
      isNight: false
    });
    const erganDeltaC = integrateProvinceVerticalDeltaC(1216, 2970, dayMixed);
    expect(erganDeltaC).toBeLessThan(-10.0);
  });

  it("TR-44 Malatya: captures LTAT Erhaç (862 m) rural spring radiation frost unbiasing, Karakaya freshwater moderation (no DEK), Beydağları (2544 m) northern Foehn/shadow, and Darende–Kuluncak steppe", () => {
    expect(PROVINCE_SPEC_TR_44.primaryCenter.wmoId).toBe("LTAO0");
    expect(PROVINCE_CALIBRATION_TR_44.wmoStationId).toBe("LTAO0");
    expect(PROVINCE_SPEC_TR_44.primaryCenter.mgmIstNo).toBe(17199);
    expect(PROVINCE_SPEC_TR_44.icaoWhitelist).toEqual(["LTAT"]);
    expect(TR_44_APRICOT_BASIN_META.erhacElevationM).toBe(862);

    // Karakaya Reservoir is fresh_lake (< 25 km fetch) -> zero open-sea DEK
    expect(PROVINCE_SPEC_TR_44.waterBodies[0].kind).toBe("fresh_lake");
    expect(
      evaluateSeaEffectSnow({
        lat: 38.4531,
        lon: 38.3564,
        provinceCode: "TR-44",
        waterBodies: PROVINCE_SPEC_TR_44.waterBodies,
        temp850hPa: -16,
        surfaceTempC: -2,
        windSpeedKmh: 35,
        windDirDeg: 75,
        precipMmHr: 1.5,
        month: 1
      }).status
    ).toBe("none");

    // Spring apricot blossom radiation night (April, 04:00 local, clear calm):
    // Rural Erhaç `LTAT` (862 m, -1.8°C radiation frost) is penalized & unbiased when predicting Malatya urban foothill (950 m, +3.1°C)
    const apricotNight = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_44,
      target: { lat: 38.35, lon: 38.25, elevationM: 950 },
      stations: [
        {
          stationId: 17199,
          provinceCode: "TR-44",
          lat: 38.35,
          lon: 38.25,
          elevationM: 950,
          tempC: 3.1,
          relHumidityPct: 52
        },
        {
          stationId: "LTAT",
          icaoId: "LTAT",
          provinceCode: "TR-44",
          lat: 38.4353,
          lon: 38.091,
          elevationM: 862,
          tempC: -1.8,
          relHumidityPct: 86
        }
      ],
      drivers: {
        localHour: 4,
        month: 4,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 3
      }
    });
    expect(apricotNight).not.toBeNull();
    expect(apricotNight!.tempC).toBeGreaterThan(2.5);
    const ltatNode = apricotNight!.contributions.find((c) => c.stationId === "LTAT");
    expect(ltatNode?.usedColdBasinUnbias).toBe(true);
    expect(ltatNode!.normalizedWeight).toBeLessThan(0.05);

    // Beydağları (2,544 m) southerly flow asymmetry: windward Doğanşehir gets upslope enhancement while leeward Malatya gets Foehn warming + rain shadow
    const dogansehirWindward = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_44, {
      lat: 38.0958,
      lon: 37.8873,
      elevationM: 1223,
      subBasinId: "TR44_BEYDAGI_SE_TAURUS_WALL"
    });
    const malatyaLeeward = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_44, {
      lat: 38.35,
      lon: 38.25,
      elevationM: 950,
      subBasinId: "TR44_MALATYA_APRICOT_FOOTHILL_PLAIN"
    });
    const southStormDrivers = {
      localHour: 13,
      month: 3,
      isNight: false,
      cloudCoverPct: 70,
      wind850DirDeg: 185,
      wind850SpeedKmh: 64,
      bruntVaisalaFreqS1: 0.0096
    };
    const windwardRes = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_44,
      target: dogansehirWindward,
      drivers: southStormDrivers
    });
    const leeRes = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_44,
      target: malatyaLeeward,
      drivers: southStormDrivers
    });
    expect(windwardRes.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(windwardRes.precipMultiplier).toBeGreaterThan(1.35);
    expect(leeRes.activeRegime).toBe("FOEHN_LEE");
    expect(leeRes.foehnTempDeltaC).toBeGreaterThan(2.8);
    expect(leeRes.precipMultiplier).toBeLessThan(0.8);
  });

  it("TR-62 Tunceli: models sharp SW Munzur (3462 m) & Ovacık (1280 m) orographic snow upslope (>1.65x), empty METAR lock, and honest Tier-B donor + ALARO calibration", () => {
    expect(PROVINCE_SPEC_TR_62.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_62.icaoWhitelist).toEqual([]);
    expect(TR_62_MUNZUR_OVACIK_META.munzurPeakElevationM).toBe(3462);
    expect(PROVINCE_SPEC_TR_62.verticalProfileSpec.maxPhysicalPeakM).toBe(3462);
    expect(PROVINCE_SPEC_TR_62.inversionAndWedgeSpec.basinFloorElevationM).toBe(915);

    // SW moist inflow (205°, 58 km/h) slamming into Ovacık & Munzur wall -> intense upslope enhancement
    const ovacikTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_62, {
      lat: 39.3681,
      lon: 39.2419,
      elevationM: 1280,
      subBasinId: "TR62_OVACIK_HIGH_SNOW_BOWL"
    });
    const munzurUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_62,
      target: ovacikTarget,
      drivers: {
        localHour: 6,
        month: 1,
        isNight: true,
        cloudCoverPct: 98,
        wind850DirDeg: 205,
        wind850SpeedKmh: 58
      }
    });
    expect(munzurUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(munzurUpslope.precipMultiplier).toBeGreaterThan(1.65);

    // 4-band orographic snow weight monotonicity: Pertek (860 m) < Merkez (940 m) < Ovacık (1650 m) < Munzur Zirve (2750 m)
    const prof62 = TR81_HYPSOMETRIC_PROFILES["TR-62"];
    const wPertek = interpolateProvinceOrographicWeight(prof62, 860);
    const wMerkez = interpolateProvinceOrographicWeight(prof62, 940);
    const wOvacik = interpolateProvinceOrographicWeight(prof62, 1650);
    const wMunzur = interpolateProvinceOrographicWeight(prof62, 2750);
    expect(wPertek).toBeLessThan(wMerkez);
    expect(wMerkez).toBeLessThan(wOvacik);
    expect(wOvacik).toBeLessThan(wMunzur);
    expect(wMunzur - wMerkez).toBeGreaterThan(0.55);

    // Honest Tier-B MOS check using real PROVINCE_CALIBRATION_TR_62 weights (intercept forced to 0.0 + ALARO 0.24 anchor)
    const djfShort = PROVINCE_CALIBRATION_TR_62.slices.DJF.short_0_72h;
    const tierBHour = evaluateProvinceCalibratedHour({
      leadHours: 18,
      localHour: 8,
      month: 1,
      spec: PROVINCE_SPEC_TR_62,
      mosPackage: {
        tier: "TIER_B_DONOR_ALARO",
        weights: djfShort.weights,
        interceptC: djfShort.intercept,
        alaroBlendMaxWeight: PROVINCE_CALIBRATION_TR_62.alaroAnchorWeight0to72h
      },
      tempSnapshot: {
        ecmwfIfs: -2.0,
        ecmwfAifs: -1.8,
        icon: -2.6,
        ukmo: -2.2,
        meteofrance: -2.4,
        gfs: -1.9,
        gem: -2.5,
        jma: -2.1
      },
      mgmAlaroHourly: { tempC: -3.2, rhPct: 92, isWet: true },
      orographicPrecipMultiplier: munzurUpslope.precipMultiplier,
      precipSnapshot: {
        ecmwfIfs: 2.4,
        ecmwfAifs: 2.0,
        icon: 2.8,
        ukmo: 2.2,
        gfs: 1.9
      }
    });
    expect(tierBHour.tier).toBe("TIER_B_DONOR_ALARO");
    expect(tierBHour.appliedInterceptC).toBe(0);
    expect(tierBHour.weightSum).toBeCloseTo(1.0, 6);
    expect(tierBHour.precipitationMm).toBeGreaterThan(3.0);
  });

  it("enforces 0.00% cross-province station/METAR leakage across TR-23, TR-24, TR-44, TR-62, and frozen TR-16 Bursa", () => {
    const bursaStationIds = new Set<number>();
    for (const [istStr, owner] of Object.entries(STATIC_MGM_ISTNO_OWNER_PROVINCE)) {
      if (owner === "TR-16") bursaStationIds.add(Number(istStr));
    }
    for (const entry of TR_NATIONAL_CATALOG) {
      if (entry.provinceCode === "TR-16" && entry.mgmSondurumIstNo) {
        bursaStationIds.add(entry.mgmSondurumIstNo);
      }
    }

    const byProv = new Map<TrProvinceCode, Set<number>>();
    for (const spec of REG_16_SPECS) {
      expect(spec.icaoWhitelist).not.toContain("LTBR");
      const ids = collectNumericMgmStationIds(spec);
      expect(ids.length).toBeGreaterThanOrEqual(8);

      for (const istNo of ids) {
        expect(bursaStationIds.has(istNo)).toBe(false);
        const owner = STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo];
        expect(
          owner,
          `MGM istNo ${istNo} in ${spec.provinceCode} is owned by ${owner}`
        ).toBe(spec.provinceCode);
      }
      byProv.set(spec.provinceCode, new Set(ids));
    }

    const codes = [...byProv.keys()];
    for (let i = 0; i < codes.length; i++) {
      for (let j = i + 1; j < codes.length; j++) {
        const a = byProv.get(codes[i])!;
        const b = byProv.get(codes[j])!;
        for (const id of a) {
          expect(b.has(id)).toBe(false);
        }
      }
    }

    // Runtime firewall: Tunceli (TR-62) rejects neighbor Elazığ LTCA, Erzincan LTCD, Malatya LTAT, and Bursa 17116
    const tunceliFirewall = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_62,
      target: { lat: 39.1058, lon: 39.5408, elevationM: 981 },
      stations: [
        {
          stationId: 17165,
          provinceCode: "TR-62",
          lat: 39.1058,
          lon: 39.5408,
          elevationM: 981,
          tempC: -3.4
        },
        {
          stationId: "LTCA",
          icaoId: "LTCA",
          provinceCode: "TR-23",
          lat: 38.6058,
          lon: 39.2973,
          elevationM: 892,
          tempC: 6.2
        },
        {
          stationId: "LTCD",
          icaoId: "LTCD",
          provinceCode: "TR-24",
          lat: 39.7102,
          lon: 39.527,
          elevationM: 1156,
          tempC: 5.1
        },
        {
          stationId: "LTAT",
          icaoId: "LTAT",
          provinceCode: "TR-44",
          lat: 38.4353,
          lon: 38.091,
          elevationM: 862,
          tempC: 9.0
        },
        {
          stationId: 17116,
          provinceCode: "TR-16",
          lat: 40.2308,
          lon: 29.0133,
          elevationM: 100,
          tempC: 15.0
        }
      ],
      drivers: {
        localHour: 11,
        month: 1,
        isNight: false,
        cloudCoverPct: 65
      }
    });
    expect(tunceliFirewall).not.toBeNull();
    expect(tunceliFirewall!.acceptedStationCount).toBe(1);
    expect(tunceliFirewall!.rejectedCrossBorderCount).toBe(4);
    expect(tunceliFirewall!.tempC).toBeCloseTo(-3.4, 1);
  });

  it("Wave 3C (a): wires frozen SPEC_TR_XX.urbanHeatIsland across all 4 provinces, enforces AUD-02 LTCA/LTCD/LTAT nocturnal frost quarantine, and widens Siberian High / Munzur cold bounds (AUD02-DEF-05..07)", () => {
    // 1. Backward-compatible meta constants remain intact alongside direct SPEC_TR_XX.urbanHeatIsland
    expect(TR_23_CALIBRATION_ANCHOR_META.coldBasinAirportIcaos).toEqual(["LTCA"]);
    expect(TR_24_KARASU_GRABEN_META.coldBasinAirportIcaos).toEqual(["LTCD"]);
    expect(TR_44_APRICOT_BASIN_META.coldBasinAirportIcaos).toEqual(["LTAT"]);
    expect(TR_62_MUNZUR_OVACIK_META.coldBasinAirportIcaos).toEqual([]);

    for (const spec of REG_16_SPECS) {
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);
      expect(Object.isFrozen(spec.urbanHeatIsland!.coldBasinAirportIcaos)).toBe(true);
      expect(spec.urbanHeatIsland!.maxNocturnalUhiC).toBeGreaterThan(0);
      expect(spec.urbanHeatIsland!.referenceUrbanFraction).toBeCloseTo(
        spec.primaryCenter.urbanFraction,
        2
      );
      for (const icao of spec.urbanHeatIsland!.coldBasinAirportIcaos ?? []) {
        expect(isIcaoAllowedForProvince(icao, spec.provinceCode)).toBe(true);
      }
    }

    expect(SPEC_TR_23.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.3,
      referenceUrbanFraction: 0.72,
      coldBasinAirportIcaos: ["LTCA"]
    });
    expect(SPEC_TR_24.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.2,
      referenceUrbanFraction: 0.64,
      coldBasinAirportIcaos: ["LTCD"]
    });
    expect(SPEC_TR_44.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.5,
      referenceUrbanFraction: 0.76,
      coldBasinAirportIcaos: ["LTAT"]
    });
    expect(SPEC_TR_62.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.6,
      referenceUrbanFraction: 0.48,
      coldBasinAirportIcaos: []
    });

    // 2. AUD-02 Spotlight locks & AUD02-DEF-07 Siberian High / Munzur bounds
    expect(SPEC_TR_23.stationOverrides["17201"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_23.stationOverrides.LTCA.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_23.stationOverrides["17202"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_23.stationOverrides["17202"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17202]);
    expect(SPEC_TR_23.stationOverrides.LTCA.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17202]);

    expect(SPEC_TR_24.stationOverrides["17094"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_24.stationOverrides.LTCD.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_24.stationOverrides["17092"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_24.stationOverrides["17092"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17092]);
    expect(SPEC_TR_24.stationOverrides.LTCD.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17092]);
    expect(SPEC_TR_24.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1057);
    expect(SPEC_TR_24.qcAndMosBounds.maxPlausibleMslpHpa).toBeGreaterThanOrEqual(1056);

    expect(SPEC_TR_44.stationOverrides["17199"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_44.stationOverrides["17199"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17199]);
    expect(SPEC_TR_44.stationOverrides.LTAT.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_44.stationOverrides["17200"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_44.stationOverrides["17197"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_44.stationOverrides["17200"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17200]);
    expect(SPEC_TR_44.stationOverrides["17197"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17197]);
    expect(SPEC_TR_44.stationOverrides.LTAT.subBasinId).toBe("TR44_ERHAC_AKCADAG_FROST_STEPPE");
    expect(SPEC_TR_44.stationOverrides["17200"].subBasinId).toBe("TR44_ERHAC_AKCADAG_FROST_STEPPE");
    expect(SPEC_TR_44.stationOverrides["17197"].subBasinId).toBe("TR44_ERHAC_AKCADAG_FROST_STEPPE");
    expect(SPEC_TR_44.stationOverrides.LTAT.subBasinId).not.toBe(
      SPEC_TR_44.primaryCenter.subBasinId
    );
    expect(
      SPEC_TR_44.barrierCouplingMatrix[SPEC_TR_44.primaryCenter.subBasinId][
        SPEC_TR_44.stationOverrides.LTAT.subBasinId
      ]
    ).toBeLessThanOrEqual(0.58);

    expect(SPEC_TR_62.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-36);
    expect(SPEC_TR_62.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1056.5);

    // 3. Elazığ Harput foothill city center (1020 m catalog center) vs Uluova LTCA + 17202 (892 m) nocturnal frost isolation
    const elazigCatalogCenter = getTrProvinceCenterEntry("TR-23")!;
    expect(elazigCatalogCenter.elevationM).toBe(1020);
    const elazigNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_23,
      target: {
        lat: elazigCatalogCenter.lat,
        lon: elazigCatalogCenter.lon,
        elevationM: elazigCatalogCenter.elevationM
      },
      stations: [
        {
          stationId: 17201,
          provinceCode: "TR-23",
          lat: 38.6443,
          lon: 39.2561,
          elevationM: 989,
          tempC: -2.4,
          relHumidityPct: 74
        },
        {
          stationId: 17202,
          provinceCode: "TR-23",
          lat: 38.6058,
          lon: 39.2973,
          elevationM: 892,
          tempC: -9.8,
          relHumidityPct: 95
        },
        {
          stationId: "LTCA",
          icaoId: "LTCA",
          provinceCode: "TR-23",
          lat: 38.6058,
          lon: 39.2973,
          elevationM: 892,
          tempC: -9.8,
          relHumidityPct: 95
        }
      ],
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3
      }
    });
    expect(elazigNight).not.toBeNull();
    expect(elazigNight!.tempC).toBeGreaterThan(-3.5);
    for (const airportId of ["LTCA", 17202]) {
      const node = elazigNight!.contributions.find((c) => c.stationId === airportId);
      expect(node).toBeDefined();
      expect(node!.usedColdBasinUnbias).toBe(true);
      expect(node!.normalizedWeight).toBeLessThan(0.05);
    }

    // 4. Erzincan Karasu graben Siberian High night (1056.4 hPa MSLP accepted; LTCD + 17092 quarantined)
    const erzincanSiberianNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_24,
      target: { lat: 39.7523, lon: 39.4868, elevationM: 1216 },
      stations: [
        {
          stationId: 17094,
          provinceCode: "TR-24",
          lat: 39.7523,
          lon: 39.4868,
          elevationM: 1216,
          tempC: -18.0,
          pressureMslHpa: 1056.4
        },
        {
          stationId: 17092,
          provinceCode: "TR-24",
          lat: 39.7102,
          lon: 39.527,
          elevationM: 1156,
          tempC: -24.2,
          pressureMslHpa: 1056.6
        },
        {
          stationId: "LTCD",
          icaoId: "LTCD",
          provinceCode: "TR-24",
          lat: 39.7102,
          lon: 39.527,
          elevationM: 1156,
          tempC: -24.4,
          pressureMslHpa: 1056.6
        }
      ],
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 4,
        wind10mSpeedKmh: 2,
        hasSnowpack: true
      }
    });
    expect(erzincanSiberianNight).not.toBeNull();
    expect(erzincanSiberianNight!.pressureMslHpa).not.toBeNull();
    expect(erzincanSiberianNight!.pressureMslHpa!).toBeGreaterThan(1056);
    expect(erzincanSiberianNight!.tempC).toBeGreaterThan(-19.0);
    for (const airportId of ["LTCD", 17092]) {
      const node = erzincanSiberianNight!.contributions.find((c) => c.stationId === airportId);
      expect(node!.usedColdBasinUnbias).toBe(true);
      expect(node!.normalizedWeight).toBeLessThan(0.05);
    }

    // 5. Tunceli Ovacık / Pülümür extreme snow-bowl cold (-35.8°C) & Siberian High (1056.2 hPa) preserved by QC
    const tunceliOvacikExtreme = solveProvinceTopographicSurface({
      spec: SPEC_TR_62,
      target: { lat: 39.3681, lon: 39.2419, elevationM: 1280 },
      stations: [
        {
          stationId: 18179,
          provinceCode: "TR-62",
          lat: 39.3681,
          lon: 39.2419,
          elevationM: 1280,
          tempC: -35.8,
          pressureMslHpa: 1056.2,
          snowDepthCm: 85
        }
      ],
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 3,
        wind10mSpeedKmh: 2,
        hasSnowpack: true
      }
    });
    expect(tunceliOvacikExtreme).not.toBeNull();
    expect(tunceliOvacikExtreme!.acceptedStationCount).toBe(1);
    expect(tunceliOvacikExtreme!.tempC).toBeCloseTo(-35.8, 1);
    expect(tunceliOvacikExtreme!.pressureMslHpa).toBeCloseTo(1056.2, 1);
  });

  it("Wave 3C (b): enforces Keban, Karakaya & Hazar fresh_lake (850 hPa, fetch <= 22 km, coastalWaterspout = 0) and 360° zero-false-DEK across all 4 provinces", () => {
    const totalWaterBodies = REG_16_SPECS.flatMap((s) => s.waterBodies);
    expect(totalWaterBodies).toHaveLength(4); // Keban (TR-23), Hazar (TR-23), Karakaya (TR-44), Keban North Arm (TR-62)

    for (const spec of REG_16_SPECS) {
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);
      expect(
        computeProvinceSeaMaritimityIndex(spec, {
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon,
          elevationM: spec.primaryCenter.demVerifiedElevationM,
          subBasinId: spec.primaryCenter.subBasinId
        })
      ).toBe(0);

      for (const wb of spec.waterBodies) {
        expect(wb.kind).toBe("fresh_lake");
        expect(wb.useOpenMeteoMarineApi).toBe(false);
        expect(wb.convectiveInstabilityUpperHpa).toBe(850);
        expect(wb.effectiveFetchKm).toBeLessThanOrEqual(22);
        expect(isTrueMarineWaterBody(wb)).toBe(false);
      }

      // Full 360° winter polar outbreak sweep: ZERO open-sea/lake DEK (`status === "none"` & `dekStatus === "none"`)
      for (let dir = 0; dir < 360; dir += 15) {
        const dekRes = evaluateSeaEffectSnow({
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon,
          provinceCode: spec.provinceCode,
          waterBodies: spec.waterBodies,
          liveWaterTempC: 7.5,
          temp850hPa: -18,
          temp700hPa: -26,
          surfaceTempC: -1.5,
          windSpeedKmh: 32,
          windDirDeg: dir,
          precipMmHr: 1.8,
          month: 1
        });
        expect(
          dekRes.status,
          `${spec.provinceCode} triggered false DEK (${dekRes.status}) at windDir=${dir}°`
        ).toBe("none");

        const regimeHumidFog = evaluateProvinceWaterBodyRegime({
          spec,
          month: 1,
          windDirDeg: dir,
          windSpeedKmh: 16,
          surfaceTempC: 0.5,
          relHumidityPct: 92,
          temp850C: -16,
          temp700C: -24,
          precipMmHr: 1.4
        });
        expect(regimeHumidFog.dekStatus).toBe("none");
        expect(regimeHumidFog.isTrueSeaBody).toBe(false);
        expect(regimeHumidFog.isControlledDeepLakeEffect).toBe(false);
        expect(["none", "fog_stratus"]).toContain(regimeHumidFog.regime);
        expect(regimeHumidFog.precipMultiplier).toBeLessThanOrEqual(1.06);

        const regimeSevereGale = evaluateProvinceWaterBodyRegime({
          spec,
          month: 1,
          windDirDeg: dir,
          windSpeedKmh: 36,
          surfaceTempC: -4.0,
          relHumidityPct: 92,
          temp850C: -20,
          temp700C: -28,
          precipMmHr: 2.2
        });
        expect(regimeSevereGale.dekStatus).toBe("none");
        expect(["none", "fog_stratus"]).toContain(regimeSevereGale.regime);
      }
    }
  });

  it("Wave 3C (c): verifies all 47 TR_NATIONAL_CATALOG entries (including Pülümür 1530m -> TR-62 exact_polygon, Akçadağ 1050m, Elazığ 1020m), sub-basin mapping, hypsometric parity, and 100% MGM_STATION_DEM_BY_ISTNO equality", () => {
    // 1. Repaired spotlight catalog entries & provinceHint search
    const pulumurHits = searchTrNationalCatalog("Pülümür", { provinceHint: "TR-62" });
    expect(pulumurHits[0]?.id).toBe("tr-62-pulumur");
    expect(pulumurHits[0]?.provinceCode).toBe("TR-62");
    expect(pulumurHits[0]?.elevationM).toBe(1530);
    const pulumurGeo = resolveProvinceCode({
      lat: pulumurHits[0]!.lat,
      lon: pulumurHits[0]!.lon
    });
    expect(pulumurGeo.provinceCode).toBe("TR-62");
    expect(pulumurGeo.method).toBe("exact_polygon");

    const akcadagHits = searchTrNationalCatalog("Akçadağ", { provinceHint: "TR-44" });
    expect(akcadagHits[0]?.id).toBe("tr-44-akcadag");
    expect(akcadagHits[0]?.elevationM).toBe(1050);

    const elazigCenter = getTrProvinceCenterEntry("TR-23")!;
    expect(elazigCenter.elevationM).toBe(1020);
    expect(resolveProvinceCode({ lat: elazigCenter.lat, lon: elazigCenter.lon }).method).toBe(
      "exact_polygon"
    );

    // 2. Expected sub-basin mapping across all key Upper Euphrates & Munzur catalog entries
    const expectedSubBasinByProvinceAndSlug: Record<string, Record<string, string>> = {
      "TR-23": {
        elazig: "TR23_ULUOVA_ELAZIG_DEPRESSION",
        merkez: "TR23_ULUOVA_ELAZIG_DEPRESSION",
        kovancilar: "TR23_ULUOVA_ELAZIG_DEPRESSION",
        palu: "TR23_ULUOVA_ELAZIG_DEPRESSION",
        keban: "TR23_KEBAN_FIRAT_RESERVOIR_BASIN",
        agin: "TR23_KEBAN_FIRAT_RESERVOIR_BASIN",
        sivrice: "TR23_HAZAR_LAKE_HARPUT_PLATEAU",
        baskil: "TR23_HAZAR_LAKE_HARPUT_PLATEAU",
        karakocan: "TR23_HAZAR_LAKE_HARPUT_PLATEAU",
        maden: "TR23_MADEN_ERGANI_SE_CORRIDOR",
        alacakaya: "TR23_MADEN_ERGANI_SE_CORRIDOR",
        aricak: "TR23_MADEN_ERGANI_SE_CORRIDOR",
        "hazarbaba-kayak": "TR23_HAZARBABA_TAURUS_SUMMIT"
      },
      "TR-24": {
        erzincan: "TR24_ERZINCAN_KARASU_GRABEN",
        merkez: "TR24_ERZINCAN_KARASU_GRABEN",
        uzumlu: "TR24_ERZINCAN_KARASU_GRABEN",
        kemaliye: "TR24_KEMALIYE_KEMAH_CANYON",
        ilic: "TR24_KEMALIYE_KEMAH_CANYON",
        kemah: "TR24_KEMALIYE_KEMAH_CANYON",
        refahiye: "TR24_REFAHIYE_SAKALTUTAN_TERCAN_PASSES",
        otlukbeli: "TR24_REFAHIYE_SAKALTUTAN_TERCAN_PASSES",
        tercan: "TR24_REFAHIYE_SAKALTUTAN_TERCAN_PASSES",
        cayirli: "TR24_REFAHIYE_SAKALTUTAN_TERCAN_PASSES",
        "ergan-kayak": "TR24_KESIS_ERGAN_MUNZUR_ALPINE"
      },
      "TR-44": {
        malatya: "TR44_MALATYA_APRICOT_FOOTHILL_PLAIN",
        yesilyurt: "TR44_MALATYA_APRICOT_FOOTHILL_PLAIN",
        battalgazi: "TR44_KARAKAYA_BATTALGAZI_LOW_BASIN",
        kale: "TR44_KARAKAYA_BATTALGAZI_LOW_BASIN",
        yazihan: "TR44_KARAKAYA_BATTALGAZI_LOW_BASIN",
        doganyol: "TR44_KARAKAYA_BATTALGAZI_LOW_BASIN",
        akcadag: "TR44_ERHAC_AKCADAG_FROST_STEPPE",
        darende: "TR44_DARENDE_KULUNCAK_NW_STEPPE",
        arapgir: "TR44_DARENDE_KULUNCAK_NW_STEPPE",
        arguvan: "TR44_DARENDE_KULUNCAK_NW_STEPPE",
        hekimhan: "TR44_DARENDE_KULUNCAK_NW_STEPPE",
        kuluncak: "TR44_DARENDE_KULUNCAK_NW_STEPPE",
        dogansehir: "TR44_BEYDAGI_SE_TAURUS_WALL",
        puturge: "TR44_BEYDAGI_SE_TAURUS_WALL"
      },
      "TR-62": {
        tunceli: "TR62_MUNZUR_PULUMUR_DEEP_GORGE",
        merkez: "TR62_MUNZUR_PULUMUR_DEEP_GORGE",
        pertek: "TR62_PERTEK_CEMISGEZEK_KEBAN_TERRACE",
        cemisgezek: "TR62_PERTEK_CEMISGEZEK_KEBAN_TERRACE",
        mazgirt: "TR62_PERTEK_CEMISGEZEK_KEBAN_TERRACE",
        ovacik: "TR62_OVACIK_HIGH_SNOW_BOWL",
        pulumur: "TR62_OVACIK_HIGH_SNOW_BOWL",
        nazimiye: "TR62_OVACIK_HIGH_SNOW_BOWL",
        hozat: "TR62_OVACIK_HIGH_SNOW_BOWL"
      }
    };

    let verifiedCatalogCount = 0;
    for (const spec of REG_16_SPECS) {
      const entries = getTrCatalogByProvince(spec.provinceCode);
      expect(entries.length).toBeGreaterThanOrEqual(9);

      // Hypsometric profile & primary center DEM parity
      const hypso = TR81_HYPSOMETRIC_PROFILES[spec.provinceCode];
      expect(spec.verticalProfileSpec.maxPhysicalPeakM).toBe(hypso.maxPhysicalPeakM);
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(hypso.bands);
      expect(spec.primaryCenter.demVerifiedElevationM).toBe(
        MGM_STATION_DEM_BY_ISTNO[spec.primaryCenter.mgmIstNo]
      );

      for (const entry of entries) {
        verifiedCatalogCount++;
        const unhintedGeo = resolveProvinceCode({ lat: entry.lat, lon: entry.lon });
        expect(
          unhintedGeo.provinceCode,
          `Catalog ${entry.id} resolved to ${unhintedGeo.provinceCode}`
        ).toBe(spec.provinceCode);
        expect(unhintedGeo.method, `Catalog ${entry.id} method=${unhintedGeo.method}`).toBe(
          "exact_polygon"
        );

        const resolvedMeta = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(resolvedMeta.targetSeaMaritimityIndex).toBe(0);
        const expectedSb = expectedSubBasinByProvinceAndSlug[spec.provinceCode]?.[entry.slug];
        expect(
          expectedSb,
          `Missing expected sub-basin map for ${spec.provinceCode}:${entry.slug}`
        ).toBeDefined();
        expect(
          resolvedMeta.subBasinId,
          `${entry.id} (${entry.elevationM}m) resolved to ${resolvedMeta.subBasinId}, expected ${expectedSb}`
        ).toBe(expectedSb);

        if (entry.mgmSondurumIstNo) {
          const ov = spec.stationOverrides[String(entry.mgmSondurumIstNo)];
          expect(
            ov,
            `Missing stationOverride for catalog sondurumIstNo ${entry.mgmSondurumIstNo} (${entry.id})`
          ).toBeDefined();
          expect(ov.subBasinId).toBe(expectedSb);
        }
      }

      // 3. 100% MGM_STATION_DEM_BY_ISTNO parity & exact_polygon check on all stationOverrides + stencil9Points
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        expect(ov.lat).toBeDefined();
        expect(ov.lon).toBeDefined();
        const stGeo = resolveProvinceCode({ lat: ov.lat!, lon: ov.lon! });
        expect(
          stGeo.provinceCode,
          `${spec.provinceCode} stationOverride ${key} resolved to ${stGeo.provinceCode}`
        ).toBe(spec.provinceCode);
        expect(stGeo.method).toBe("exact_polygon");

        const numId = Number(key);
        if (Number.isFinite(numId) && numId > 0) {
          expect(
            MGM_STATION_DEM_BY_ISTNO[numId],
            `Station ${numId} missing from MGM_STATION_DEM_BY_ISTNO`
          ).toBeDefined();
          expect(
            ov.demElevationM,
            `${spec.provinceCode} stationOverride ${numId} DEM mismatch`
          ).toBe(MGM_STATION_DEM_BY_ISTNO[numId]);
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[numId]).toBe(spec.provinceCode);
        }
      }

      for (const st of spec.stencil9Points) {
        const stGeo = resolveProvinceCode({ lat: st.lat, lon: st.lon });
        expect(
          stGeo.provinceCode,
          `${spec.provinceCode} stencil ${st.key} resolved to ${stGeo.provinceCode}`
        ).toBe(spec.provinceCode);
        expect(stGeo.method).toBe("exact_polygon");
      }
    }

    expect(verifiedCatalogCount).toBe(47);
  });
});
