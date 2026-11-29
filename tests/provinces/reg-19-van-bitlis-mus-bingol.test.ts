import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince
} from "../../lib/metar-verify";
import { verifyBursaImmutabilityManifest } from "../../lib/provinces/bursa-vault-guard";
import {
  getTrCatalogByProvince,
  getTrProvinceCenterEntry,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import { PROVINCE_CALIBRATION_TR_12 } from "../../lib/provinces/emos-weights/tr-12";
import { PROVINCE_CALIBRATION_TR_13 } from "../../lib/provinces/emos-weights/tr-13";
import { PROVINCE_CALIBRATION_TR_49 } from "../../lib/provinces/emos-weights/tr-49";
import { PROVINCE_CALIBRATION_TR_65 } from "../../lib/provinces/emos-weights/tr-65";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  computeProvinceSeaMaritimityIndex,
  isTrueMarineWaterBody,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  evaluateProvinceWaterBodyRegime
} from "../../lib/provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_12_DEFAULT, {
  PROVINCE_SPEC_TR_12,
  SPEC_TR_12
} from "../../lib/provinces/specs/tr-12";
import PROVINCE_SPEC_TR_13_DEFAULT, {
  PROVINCE_SPEC_TR_13,
  SPEC_TR_13
} from "../../lib/provinces/specs/tr-13";
import PROVINCE_SPEC_TR_49_DEFAULT, {
  PROVINCE_SPEC_TR_49,
  SPEC_TR_49
} from "../../lib/provinces/specs/tr-49";
import PROVINCE_SPEC_TR_65_DEFAULT, {
  PROVINCE_SPEC_TR_65,
  SPEC_TR_65
} from "../../lib/provinces/specs/tr-65";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";

const REPO_ROOT = path.resolve(__dirname, "../..");

const REG19_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_12,
  PROVINCE_SPEC_TR_13,
  PROVINCE_SPEC_TR_49,
  PROVINCE_SPEC_TR_65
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

describe("Wave 3D — REG-19: Van Gölü 700 hPa Alkalin Göl Etkisi Kar, Bitlis Kar Koridoru & Muş–Bingöl Kuşağı (TR-12, TR-13, TR-49, TR-65)", () => {
  it("1. 4 ilin ProvinceSpec şema bütünlüğü, donmuş referansları, ADM1 poligon uyumu, EMOS/METAR eşleşmesi, 4-bant monotonluğu ve Bursa kilidi tamdır", () => {
    const vault = verifyBursaImmutabilityManifest(REPO_ROOT);
    expect(vault.ok).toBe(true);
    expect(vault.checkedCount).toBe(11);
    expect(vault.violations).toEqual([]);

    expect(PROVINCE_SPEC_TR_12_DEFAULT).toBe(PROVINCE_SPEC_TR_12);
    expect(PROVINCE_SPEC_TR_13_DEFAULT).toBe(PROVINCE_SPEC_TR_13);
    expect(PROVINCE_SPEC_TR_49_DEFAULT).toBe(PROVINCE_SPEC_TR_49);
    expect(PROVINCE_SPEC_TR_65_DEFAULT).toBe(PROVINCE_SPEC_TR_65);

    expect(SPEC_TR_12).toBe(PROVINCE_SPEC_TR_12);
    expect(SPEC_TR_13).toBe(PROVINCE_SPEC_TR_13);
    expect(SPEC_TR_49).toBe(PROVINCE_SPEC_TR_49);
    expect(SPEC_TR_65).toBe(PROVINCE_SPEC_TR_65);

    const slugs = new Set<string>();

    for (const spec of REG19_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(slugs.has(spec.slug)).toBe(false);
      slugs.add(spec.slug);

      // Ana merkez, tüm curatedSubLocations, tüm stationOverrides ve tüm stencil9Points noktalarının il poligonu doğrulaması
      const centerGeo = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerGeo.provinceCode, `${spec.nameTr} primaryCenter`).toBe(
        spec.provinceCode
      );

      for (const sub of spec.curatedSubLocations) {
        const subGeo = resolveProvinceCode({ lat: sub.lat, lon: sub.lon });
        expect(subGeo.provinceCode, `${spec.nameTr} curated ${sub.id}`).toBe(
          spec.provinceCode
        );
      }

      for (const [stKey, ov] of Object.entries(spec.stationOverrides)) {
        if (ov.lat !== undefined && ov.lon !== undefined) {
          const stGeo = resolveProvinceCode({ lat: ov.lat, lon: ov.lon });
          expect(stGeo.provinceCode, `${spec.nameTr} station ${stKey}`).toBe(
            spec.provinceCode
          );
        }
      }

      for (const pt of spec.stencil9Points) {
        const ptGeo = resolveProvinceCode({ lat: pt.lat, lon: pt.lon });
        expect(ptGeo.provinceCode, `${spec.nameTr} stencil ${pt.key}`).toBe(
          spec.provinceCode
        );
      }

      // 12 aylık 1991-2020 klimatoloji bütünlüğü
      const clim = TR81_CLIMATOLOGY_1991_2020[spec.provinceCode];
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toEqual(clim.tmaxC);
      expect(spec.primaryCenter.monthlyTminNormalsC).toEqual(clim.tminC);
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      for (let m = 0; m < 12; m++) {
        expect(spec.primaryCenter.monthlyTmaxNormalsC[m]).toBeGreaterThan(
          spec.primaryCenter.monthlyTminNormalsC[m]
        );
      }

      // Alt-havza ve bariyer matrisi simetri / diyagonal kontrolü
      const subIds = new Set(spec.subBasins.map((s) => s.id));
      expect(subIds.has(spec.primaryCenter.subBasinId)).toBe(true);
      for (const idA of subIds) {
        expect(spec.barrierCouplingMatrix[idA]?.[idA]).toBe(1.0);
        for (const idB of subIds) {
          const w = spec.barrierCouplingMatrix[idA]?.[idB];
          const wRev = spec.barrierCouplingMatrix[idB]?.[idA];
          expect(typeof w).toBe("number");
          expect(w).toBeGreaterThanOrEqual(0);
          expect(w).toBeLessThanOrEqual(1);
          expect(w).toBeCloseTo(wRev, 6);
        }
      }

      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subIds.has(ov.subBasinId)).toBe(true);
      }

      // Tüm >= 1500m bariyerlerde crestPressureHpa <= 750 kuralı
      for (const barrier of spec.directionalBarriers) {
        if (barrier.effectiveBarrierHeightM >= 1500) {
          expect(
            barrier.crestPressureHpa,
            `${spec.provinceCode} barrier ${barrier.id}`
          ).toBeLessThanOrEqual(750);
        }
      }

      // 4-irtifa kar bandı kesin artan monotonluk ve fiziki tavan sınırı
      const bands = spec.verticalProfileSpec.snowElevationBands;
      expect(bands).toHaveLength(4);
      expect(bands[0].elevationM).toBeLessThan(bands[1].elevationM);
      expect(bands[1].elevationM).toBeLessThan(bands[2].elevationM);
      expect(bands[2].elevationM).toBeLessThan(bands[3].elevationM);
      expect(bands[3].elevationM).toBeLessThanOrEqual(
        spec.verticalProfileSpec.maxPhysicalPeakM
      );

      // 9-nokta stencil tamlığı
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.stencil9Points.some((p) => p.role === "target")).toBe(true);

      // Resmi ulusal METAR beyaz listesi ile birebir uyum
      expect(spec.icaoWhitelist).toEqual(
        getAllowedTurkeyIcaosForProvince(spec.provinceCode)
      );
    }

    // EMOS kalibrasyon paketi kademe ve WMO istasyon eşleşmeleri
    expect(PROVINCE_SPEC_TR_12.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_12.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_12.primaryCenter.wmoId).toBe(
      PROVINCE_CALIBRATION_TR_12.wmoStationId
    );
    expect(PROVINCE_SPEC_TR_12.icaoWhitelist).toEqual(["LTCU"]);

    expect(PROVINCE_SPEC_TR_13.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_13.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_13.icaoWhitelist).toEqual([]);

    expect(PROVINCE_SPEC_TR_49.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_49.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_49.primaryCenter.wmoId).toBe(
      PROVINCE_CALIBRATION_TR_49.wmoStationId
    );
    expect(PROVINCE_SPEC_TR_49.icaoWhitelist).toEqual(["LTCK"]);

    expect(PROVINCE_SPEC_TR_65.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_65.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_65.primaryCenter.wmoId).toBe(
      PROVINCE_CALIBRATION_TR_65.wmoStationId
    );
    expect(PROVINCE_SPEC_TR_65.icaoWhitelist).toEqual(["LTCI"]);
  });

  it("2. AUD02-DEF-02 Yüksek Rakım (>=1500m) 700 hPa Enverziyon Tavanı & Van Gölü Alkalin LES Kilitleri (TR-65 & TR-13)", () => {
    // TR-65 Van (1675 m merkez): deltaPressureTopHpa === 700 hPa (<= 750, muafiyetsiz geçer)
    expect(SPEC_TR_65.primaryCenter.demVerifiedElevationM).toBe(1675);
    expect(SPEC_TR_65.inversionAndWedgeSpec.deltaPressureTopHpa).toBe(700);
    expect(SPEC_TR_65.inversionAndWedgeSpec.deltaPressureTopHpa).toBeLessThanOrEqual(750);

    // TR-13 Bitlis (1550 m vadi merkezi, 17208 Rahva 1789 m): deltaPressureTopHpa === 700 hPa VE coldPoolMaxDepthM === 520 m (1405 + 520 = 1925 m >= 1925 m > 1550 m!)
    expect(SPEC_TR_13.primaryCenter.demVerifiedElevationM).toBe(1550);
    expect(SPEC_TR_13.inversionAndWedgeSpec.basinFloorElevationM).toBe(1405);
    expect(SPEC_TR_13.inversionAndWedgeSpec.coldPoolMaxDepthM).toBe(520);
    expect(SPEC_TR_13.inversionAndWedgeSpec.deltaPressureTopHpa).toBe(700);
    const bitlisColdPoolTopM =
      SPEC_TR_13.inversionAndWedgeSpec.basinFloorElevationM +
      SPEC_TR_13.inversionAndWedgeSpec.coldPoolMaxDepthM;
    expect(bitlisColdPoolTopM).toBe(1925);
    expect(bitlisColdPoolTopM).toBeGreaterThanOrEqual(1925);
    expect(bitlisColdPoolTopM).toBeGreaterThan(
      SPEC_TR_13.primaryCenter.demVerifiedElevationM
    );

    // Canlı dikey profil kanıtı: Bitlis soğuk havuz tavanı (1925 m) Bitlis Merkez'i (1789 m) kapsar ve 700 hPa basınç kalınlığı pozitiftir
    const bitlisVertical = computeProvinceLiveVerticalProfile({
      spec: SPEC_TR_13,
      isNight: true,
      cloudCoverPct: 8,
      hasSnowpack: true,
      wind10mSpeedKmh: 3,
      stations: [
        {
          stationId: 18577,
          provinceCode: "TR-13",
          lat: 38.5675,
          lon: 42.0633,
          elevationM: 1407,
          tempC: -19.6,
          snowDepthCm: 62
        },
        {
          stationId: 17208,
          provinceCode: "TR-13",
          lat: 38.475,
          lon: 42.1625,
          elevationM: 1789,
          tempC: -14.8,
          snowDepthCm: 95
        },
        {
          stationId: 18584,
          provinceCode: "TR-13",
          lat: 38.5759,
          lon: 42.2773,
          elevationM: 2550,
          tempC: -12.4,
          snowDepthCm: 145
        }
      ]
    });
    expect(bitlisVertical.valleyFloorM).toBe(1405);
    expect(bitlisVertical.coldPoolDepthM).toBe(520);
    expect(bitlisVertical.coldPoolTopM).toBe(1925);
    expect(bitlisVertical.coldPoolTopM).toBeGreaterThan(1789);
    expect(bitlisVertical.coldPoolThicknessHpa).toBeGreaterThan(120);
    expect(bitlisVertical.boundaryLayerState).toBe("STRONG_INVERSION");

    // Van Gölü su kütlesi sözleşmesi (TR-65 & TR-13) ve aud-02 satır 391–421 heavy_dek + deltaTSst850C ≈ 17.0 kilidi
    for (const spec of [SPEC_TR_65, SPEC_TR_13] as const) {
      expect(spec.waterBodies).toHaveLength(1);
      const wb = spec.waterBodies[0];
      expect(wb.kind).toBe("alkaline_lake");
      expect(wb.surfaceElevationM).toBe(1648);
      expect(wb.convectiveInstabilityUpperHpa).toBe(700);
      expect(wb.useOpenMeteoMarineApi).toBe(false);
      expect(wb.freezingPointC).toBeLessThanOrEqual(-1.2);
      expect(wb.effectiveFetchKm).toBeGreaterThanOrEqual(100);
      expect(isTrueMarineWaterBody(wb)).toBe(false);
      expect(
        computeProvinceSeaMaritimityIndex(spec, {
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon,
          elevationM: spec.primaryCenter.demVerifiedElevationM,
          subBasinId: spec.primaryCenter.subBasinId
        })
      ).toBe(0);
    }

    const aud02VanLes = evaluateSeaEffectSnow({
      lat: SPEC_TR_65.primaryCenter.lat,
      lon: SPEC_TR_65.primaryCenter.lon,
      provinceCode: "TR-65",
      waterBodies: SPEC_TR_65.waterBodies,
      liveWaterTempC: 4.2,
      temp850hPa: null,
      temp700hPa: -12.8,
      surfaceTempC: -1.5,
      windSpeedKmh: 28,
      windDirDeg: 285,
      precipMmHr: 1.4,
      month: 1
    });
    expect(aud02VanLes.status).toBe("heavy_dek");
    expect(aud02VanLes.deltaTSst850C).toBeCloseTo(17.0, 1);

    const vanLakeRegime = evaluateProvinceWaterBodyRegime({
      spec: SPEC_TR_65,
      subBasinId: "van_lake_east_shore",
      month: 1,
      windDirDeg: 285,
      windSpeedKmh: 28,
      surfaceTempC: -1.5,
      relHumidityPct: 84,
      temp850C: null,
      temp700C: -12.8,
      precipMmHr: 1.4,
      liveWaterTempC: 4.2
    });
    expect(vanLakeRegime.dekStatus).toBe("heavy_dek");
    expect(vanLakeRegime.isTrueSeaBody).toBe(false);
    expect(vanLakeRegime.isControlledDeepLakeEffect).toBe(true);
  });

  it("3. TR-12 Bingöl: Güneydoğu Toros cephesel kar yükselimi, Karlıova Venturi tipi jeti, LTCU soğuk-havza karantinası ve 360° sıfır DEK çalışır", () => {
    expect(SPEC_TR_12.waterBodies).toEqual([]);
    expect(SPEC_TR_12.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);
    expect(SPEC_TR_12.verticalProfileSpec.maxPhysicalPeakM).toBe(3250);
    expect(SPEC_TR_12.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-38);
    expect(SPEC_TR_12.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1058);

    expect(SPEC_TR_12.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.2,
      referenceUrbanFraction: 0.58,
      coldBasinAirportIcaos: ["LTCU"]
    });
    expect(SPEC_TR_12.stationOverrides["17203"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_12.stationOverrides.LTCU.excludeFromCenterHeadline).toBe(true);

    // 360° sıfır DEK taraması
    for (let dir = 0; dir < 360; dir += 15) {
      const dek = evaluateSeaEffectSnow({
        lat: SPEC_TR_12.primaryCenter.lat,
        lon: SPEC_TR_12.primaryCenter.lon,
        provinceCode: "TR-12",
        waterBodies: SPEC_TR_12.waterBodies,
        temp850hPa: -14,
        temp700hPa: -22,
        surfaceTempC: -2.0,
        windSpeedKmh: 30,
        windDirDeg: dir,
        precipMmHr: 1.2,
        month: 1
      });
      expect(dek.status).toBe("none");
    }

    // Güneybatılı (200°) kuvvetli cephe akışında Bingöl Merkez & Hesarek yüksek orografik kar çarpanı alır
    const bingolCenter = resolveProvinceTargetMetadata(SPEC_TR_12, {
      lat: 38.8847,
      lon: 40.5007,
      elevationM: 1139,
      subBasinId: "capakcur_bingol_basin"
    });
    const swFrontalSnow = applyDirectionalBarrierRules({
      spec: SPEC_TR_12,
      target: bingolCenter,
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 100,
        wind850DirDeg: 200,
        wind850SpeedKmh: 64
      }
    });
    expect(swFrontalSnow.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(swFrontalSnow.precipMultiplier).toBeGreaterThan(1.45);

    // Karlıova (~1828m) kış fırtına kavşağında NE (35°) akışta kuvvetli Venturi tipi ivmelenmesi
    const karliovaBlizzard = applyVenturiCorridorRules({
      corridors: SPEC_TR_12.venturiCorridors,
      targetLat: 39.2936,
      targetLon: 41.0106,
      windDirDeg: 35,
      windSpeedKmh: 44
    });
    expect(karliovaBlizzard.speedMultiplier).toBeCloseTo(1.38, 2);
    expect(karliovaBlizzard.gustMultiplier).toBeCloseTo(1.52, 2);
    expect(karliovaBlizzard.suppressesNocturnalInversion).toBe(true);
    expect(
      SPEC_TR_12.barrierCouplingMatrix.capakcur_bingol_basin.karliova_blizzard_hub
    ).toBeLessThanOrEqual(0.18);

    // LTCU Çeltiksuyu ovası (1057 m, -14.8°C) gece ayazında Bingöl Merkez (1139 m, -8.2°C) manşetini kirletmez (< 0.05x ağırlık + Oke UHI unbias)
    const bingolNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_12,
      target: {
        lat: 38.8847,
        lon: 40.5007,
        elevationM: 1139,
        subBasinId: "capakcur_bingol_basin"
      },
      stations: [
        {
          stationId: 17203,
          provinceCode: "TR-12",
          lat: 38.8847,
          lon: 40.5007,
          elevationM: 1139,
          tempC: -8.2,
          pressureMslHpa: 1057.4
        },
        {
          stationId: "LTCU",
          icaoId: "LTCU",
          provinceCode: "TR-12",
          lat: 38.8611,
          lon: 40.5925,
          elevationM: 1057,
          tempC: -14.8,
          pressureMslHpa: 1057.6
        }
      ],
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3,
        hasSnowpack: true
      }
    });
    expect(bingolNight).not.toBeNull();
    expect(bingolNight!.tempC).toBeGreaterThan(-9.0);
    const ltcuNode = bingolNight!.contributions.find((c) => c.stationId === "LTCU");
    expect(ltcuNode).toBeDefined();
    expect(ltcuNode!.usedColdBasinUnbias).toBe(true);
    expect(ltcuNode!.normalizedWeight).toBeLessThan(0.05);
  });

  it("4. TR-13 Bitlis: Bitlis Boğazı / Rahva güneyli maksimum kar duvarı vs Tatvan/Ahlat/Adilcevaz Van Gölü kıyısı ayrımı ve 700 hPa LES bandı doğrulanır", () => {
    expect(SPEC_TR_13.verticalProfileSpec.maxPhysicalPeakM).toBe(4058);
    expect(SPEC_TR_13.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-36);
    expect(SPEC_TR_13.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1058);
    expect(SPEC_TR_13.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.9,
      referenceUrbanFraction: 0.48,
      coldBasinAirportIcaos: []
    });

    // Rahva / Bitlis Boğazı güneyli (190°) nemli Mezopotamya akışında maksimum kar çarpanı (> 1.55x) ve Venturi ivmesi
    const bitlisRahva = resolveProvinceTargetMetadata(SPEC_TR_13, {
      lat: 38.475,
      lon: 42.1625,
      elevationM: 1789,
      subBasinId: "bitlis_gorge_rahva_wall"
    });
    const rahvaSnowWall = applyDirectionalBarrierRules({
      spec: SPEC_TR_13,
      target: bitlisRahva,
      drivers: {
        localHour: 2,
        month: 1,
        isNight: true,
        cloudCoverPct: 100,
        wind850DirDeg: 190,
        wind850SpeedKmh: 66
      }
    });
    expect(rahvaSnowWall.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(rahvaSnowWall.precipMultiplier).toBeGreaterThan(1.55);

    const rahvaVenturi = applyVenturiCorridorRules({
      corridors: SPEC_TR_13.venturiCorridors,
      targetLat: 38.475,
      targetLon: 42.1625,
      windDirDeg: 195,
      windSpeedKmh: 36
    });
    expect(rahvaVenturi.speedMultiplier).toBeGreaterThan(1.25);

    // Tatvan (1668m batı kıyısı): Doğulu (85°) soğuk akışta 700 hPa Van Gölü LES kar bandı (heavy_dek), batılı (260°) akışta 'none'
    const tatvanLes = evaluateSeaEffectSnow({
      lat: 38.5033,
      lon: 42.2808,
      provinceCode: "TR-13",
      waterBodies: SPEC_TR_13.waterBodies,
      liveWaterTempC: 4.5,
      temp850hPa: null,
      temp700hPa: -11.5,
      surfaceTempC: -2.0,
      windSpeedKmh: 28,
      windDirDeg: 85,
      precipMmHr: 1.2,
      month: 1
    });
    expect(tatvanLes.status).toBe("heavy_dek");
    expect(tatvanLes.deltaTSst850C).toBeCloseTo(16.0, 1);

    const tatvanOffshore = evaluateSeaEffectSnow({
      lat: 38.5033,
      lon: 42.2808,
      provinceCode: "TR-13",
      waterBodies: SPEC_TR_13.waterBodies,
      liveWaterTempC: 4.5,
      temp850hPa: null,
      temp700hPa: -12.0,
      surfaceTempC: -2.5,
      windSpeedKmh: 28,
      windDirDeg: 260,
      precipMmHr: 0.8,
      month: 1
    });
    expect(tatvanOffshore.status).toBe("none");

    // Bitlis Merkez / Rahva (1789 m, -9.4°C) vs ılıman Tatvan/Ahlat göl kıyısı (1668 m, -2.1°C) manşet karantinası
    for (const shoreId of ["17205", "17483", "17810", "18576"] as const) {
      expect(SPEC_TR_13.stationOverrides[shoreId].excludeFromCenterHeadline).toBe(true);
    }
    const bitlisCenterSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_13,
      target: {
        lat: 38.475,
        lon: 42.1625,
        elevationM: 1789,
        subBasinId: "bitlis_gorge_rahva_wall"
      },
      stations: [
        {
          stationId: 17208,
          provinceCode: "TR-13",
          lat: 38.475,
          lon: 42.1625,
          elevationM: 1789,
          tempC: -9.4,
          snowDepthCm: 120
        },
        {
          stationId: 17205,
          provinceCode: "TR-13",
          lat: 38.5033,
          lon: 42.2808,
          elevationM: 1668,
          tempC: -2.1,
          snowDepthCm: 28
        }
      ],
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 80,
        wind10mSpeedKmh: 10,
        hasSnowpack: true
      }
    });
    expect(bitlisCenterSolved).not.toBeNull();
    expect(bitlisCenterSolved!.tempC).toBeLessThan(-8.5);
  });

  it("5. TR-49 Muş: Muş Ovası donan sis / kar-albedo enversiyonu, LTCK + 17206 (1267 m) havalimanı ikiz karantinası ve 360° sıfır DEK çalışır", () => {
    expect(SPEC_TR_49.waterBodies).toEqual([]);
    expect(SPEC_TR_49.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);
    expect(SPEC_TR_49.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-42);
    expect(SPEC_TR_49.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1059);
    expect(
      SPEC_TR_49.inversionAndWedgeSpec.topographicEnclosureIndex
    ).toBeGreaterThanOrEqual(0.9);
    expect(SPEC_TR_49.inversionAndWedgeSpec.persistentStratusLock.enabled).toBe(true);
    expect(
      SPEC_TR_49.inversionAndWedgeSpec.persistentStratusLock.daytimeSolarDampingFactor
    ).toBeLessThanOrEqual(0.56);

    expect(SPEC_TR_49.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.4,
      referenceUrbanFraction: 0.52,
      coldBasinAirportIcaos: ["LTCK"]
    });
    expect(SPEC_TR_49.stationOverrides["17204"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_49.stationOverrides.LTCK.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_49.stationOverrides["17206"]).toBeDefined();
    expect(SPEC_TR_49.stationOverrides["17206"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_49.stationOverrides["17206"].demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17206]
    );
    expect(SPEC_TR_49.stationOverrides.LTCK.demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17206]
    );

    // 360° sıfır DEK taraması
    for (let dir = 0; dir < 360; dir += 15) {
      const dek = evaluateSeaEffectSnow({
        lat: SPEC_TR_49.primaryCenter.lat,
        lon: SPEC_TR_49.primaryCenter.lon,
        provinceCode: "TR-49",
        waterBodies: SPEC_TR_49.waterBodies,
        temp850hPa: -16,
        temp700hPa: -24,
        surfaceTempC: -3.0,
        windSpeedKmh: 28,
        windDirDeg: dir,
        precipMmHr: 1.0,
        month: 1
      });
      expect(dek.status).toBe("none");
    }

    // Kar örtülü açık sakin kış gecesinde Muş Ovası (LTCK/17206 1267m: -24.5°C) vs yamaç Muş Merkez (1316m: -17.2°C) enversiyonu ve karantinası
    const musStations = [
      {
        stationId: 17204,
        provinceCode: "TR-49" as const,
        lat: 38.7509,
        lon: 41.5023,
        elevationM: 1316,
        tempC: -17.2,
        windSpeedKmh: 4,
        snowDepthCm: 45,
        pressureMslHpa: 1058.4
      },
      {
        stationId: 17206,
        provinceCode: "TR-49" as const,
        lat: 38.7478,
        lon: 41.6612,
        elevationM: 1267,
        tempC: -24.5,
        windSpeedKmh: 2,
        snowDepthCm: 48,
        pressureMslHpa: 1058.6
      },
      {
        stationId: "LTCK",
        icaoId: "LTCK",
        provinceCode: "TR-49" as const,
        lat: 38.7478,
        lon: 41.6612,
        elevationM: 1267,
        tempC: -24.5,
        windSpeedKmh: 2,
        snowDepthCm: 48,
        pressureMslHpa: 1058.6
      },
      {
        stationId: 17778,
        provinceCode: "TR-49" as const,
        lat: 39.1763,
        lon: 41.4455,
        elevationM: 1500,
        tempC: -14.8,
        windSpeedKmh: 6,
        snowDepthCm: 55,
        pressureMslHpa: 1058.2
      }
    ];

    const musInvProfile = computeProvinceLiveVerticalProfile({
      spec: SPEC_TR_49,
      stations: musStations,
      cloudCoverPct: 8,
      isNight: true,
      hasSnowpack: true,
      wind10mSpeedKmh: 3
    });
    expect(musInvProfile.valleyFloorM).toBe(1255);
    expect(musInvProfile.coldPoolDepthM).toBe(420);
    expect(musInvProfile.inversionStrengthC).toBeGreaterThan(3.5);
    expect(musInvProfile.snowpackAmplified).toBe(true);
    expect(musInvProfile.boundaryLayerState).toBe("STRONG_INVERSION");

    const musCenterNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_49,
      target: {
        lat: 38.7509,
        lon: 41.5023,
        elevationM: 1316,
        subBasinId: "mus_alluvial_cold_basin"
      },
      stations: musStations,
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 3,
        hasSnowpack: true
      }
    });
    expect(musCenterNight).not.toBeNull();
    expect(musCenterNight!.tempC).toBeGreaterThan(-18.5);
    for (const airportId of ["LTCK", 17206] as const) {
      const node = musCenterNight!.contributions.find((c) => c.stationId === airportId);
      expect(node).toBeDefined();
      expect(node!.usedColdBasinUnbias).toBe(true);
      expect(node!.normalizedWeight).toBeLessThan(0.05);
    }

    // Aynı anda Muş Ovası Tabanı (LTCK 1267m) doğrudan sorgulandığında tam yerel ova soğuğu korunur
    const musAirportLocal = solveProvinceTopographicSurface({
      spec: SPEC_TR_49,
      target: {
        lat: 38.7478,
        lon: 41.6612,
        elevationM: 1267,
        subBasinId: "mus_alluvial_cold_basin",
        urbanFraction: 0.12
      },
      stations: musStations,
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 2,
        hasSnowpack: true
      }
    });
    expect(musAirportLocal).not.toBeNull();
    expect(musAirportLocal!.tempC).toBeLessThan(-23.0);
  });

  it("6. TR-65 Van: 1648m donmayan Van Gölü 700 hPa LES, kıyı ılımanlığı, LTCI karantinası ve Çaldıran (-46.4°C, minPlausibleTempC=-47) / Başkale / Özalp / Saray <= 0.15 keskin izolasyonu doğrulanır", () => {
    expect(SPEC_TR_65.qcAndMosBounds.minPlausibleTempC).toBe(-47);
    expect(SPEC_TR_65.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-46.5);
    expect(SPEC_TR_65.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1059);
    expect(SPEC_TR_65.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.5,
      referenceUrbanFraction: 0.64,
      coldBasinAirportIcaos: ["LTCI"]
    });
    expect(SPEC_TR_65.stationOverrides["17172"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_65.stationOverrides["17170"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_65.stationOverrides.LTCI.excludeFromCenterHeadline).toBe(true);

    // Çaldıran / Özalp / Saray, Başkale ve Bahçesaray dış havzalarının Van Gölü kıyısıyla bariyer kuplajı <= 0.15 olmalıdır!
    const vanShoreCoupling = SPEC_TR_65.barrierCouplingMatrix.van_lake_east_shore;
    expect(
      vanShoreCoupling.caldiran_ozalp_saray_frost_basin
    ).toBeLessThanOrEqual(0.15);
    expect(vanShoreCoupling.baskale_gurpinar_high_plateau).toBeLessThanOrEqual(
      0.15
    );
    expect(
      vanShoreCoupling.bahcesaray_catak_karabet_enclave
    ).toBeLessThanOrEqual(0.15);

    // Batılı/Kuzeybatılı soğuk hava baskınında moderate_dek (ΔT=13.4°C) ve heavy_dek (ΔT=15.7°C)
    const vanModerateLes = evaluateSeaEffectSnow({
      lat: 38.4693,
      lon: 43.346,
      provinceCode: "TR-65",
      waterBodies: SPEC_TR_65.waterBodies,
      liveWaterTempC: 4.2,
      temp850hPa: null,
      temp700hPa: -9.2,
      surfaceTempC: 0.5,
      windSpeedKmh: 24,
      windDirDeg: 285,
      precipMmHr: 0.6,
      month: 1
    });
    expect(vanModerateLes.status).toBe("moderate_dek");
    expect(vanModerateLes.deltaTSst850C).toBeCloseTo(13.4, 1);

    const vanHeavyLes = evaluateSeaEffectSnow({
      lat: 38.4693,
      lon: 43.346,
      provinceCode: "TR-65",
      waterBodies: SPEC_TR_65.waterBodies,
      liveWaterTempC: 4.2,
      temp850hPa: null,
      temp700hPa: -11.5,
      surfaceTempC: -1.8,
      windSpeedKmh: 32,
      windDirDeg: 295,
      precipMmHr: 1.4,
      month: 1
    });
    expect(vanHeavyLes.status).toBe("heavy_dek");

    // Doğu Göl Kıyısı termal ılımanlığı (kış gecesi göl +4.2°C iken hava -10°C olduğunda kıyı pozitif ılımanlaşma alır)
    const vanShoreMeta = resolveProvinceTargetMetadata(SPEC_TR_65, {
      lat: 38.4693,
      lon: 43.346,
      elevationM: 1675,
      subBasinId: "van_lake_east_shore"
    });
    expect(vanShoreMeta.isCoastal).toBe(true);
    const shoreMod = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_65,
      target: vanShoreMeta,
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 30,
        wind10mDirDeg: 280,
        wind10mSpeedKmh: 18,
        liveWaterTempsByIdC: { lake_van_east_main: 4.2 }
      },
      ambientTempC: -10.0
    });
    expect(shoreMod.marineThermalModerationC).toBeGreaterThan(0.8);

    // Çaldıran'da -46.4°C Türkiye soğuk rekoru QC tarafından reddedilmez, LTCI karantinaya alınır ve Van Merkez dondurulmaz!
    const vanLiveStations = [
      {
        stationId: 17172,
        provinceCode: "TR-65" as const,
        name: "Van Merkez (MGM 17172)",
        lat: 38.4693,
        lon: 43.346,
        elevationM: 1675,
        tempC: -6.4,
        relHumidityPct: 72,
        windSpeedKmh: 6,
        windDirDeg: 280,
        subBasinId: "van_lake_east_shore"
      },
      {
        stationId: "LTCI",
        icaoId: "LTCI",
        provinceCode: "TR-65" as const,
        name: "Van Ferit Melen (LTCI)",
        lat: 38.4682,
        lon: 43.3323,
        elevationM: 1670,
        tempC: -9.6,
        relHumidityPct: 82,
        windSpeedKmh: 4,
        windDirDeg: 285,
        subBasinId: "van_lake_east_shore"
      },
      {
        stationId: 18238,
        provinceCode: "TR-65" as const,
        name: "Çaldıran",
        lat: 39.1377,
        lon: 43.9244,
        elevationM: 2050,
        tempC: -46.4,
        relHumidityPct: 82,
        windSpeedKmh: 2,
        snowDepthCm: 65,
        subBasinId: "caldiran_ozalp_saray_frost_basin",
        excludeFromCenterHeadline: true
      },
      {
        stationId: 17205,
        provinceCode: "TR-13" as const,
        name: "Tatvan (Komşu İl)",
        lat: 38.5033,
        lon: 42.2808,
        elevationM: 1668,
        tempC: -2.0
      }
    ];

    const vanCenterSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_65,
      target: {
        lat: 38.4693,
        lon: 43.346,
        elevationM: 1675,
        subBasinId: "van_lake_east_shore"
      },
      stations: vanLiveStations,
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 12,
        wind10mDirDeg: 280,
        wind10mSpeedKmh: 5,
        hasSnowpack: true
      }
    });

    const caldiranSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_65,
      target: {
        lat: 39.1377,
        lon: 43.9244,
        elevationM: 2050,
        subBasinId: "caldiran_ozalp_saray_frost_basin"
      },
      stations: vanLiveStations,
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mDirDeg: 60,
        wind10mSpeedKmh: 2,
        hasSnowpack: true
      }
    });

    expect(vanCenterSurf).not.toBeNull();
    expect(caldiranSurf).not.toBeNull();
    expect(vanCenterSurf!.acceptedStationCount).toBe(3);
    expect(vanCenterSurf!.rejectedCrossBorderCount).toBe(1);
    expect(vanCenterSurf!.tempC).toBeGreaterThan(-7.5);
    const ltciNode = vanCenterSurf!.contributions.find((c) => c.stationId === "LTCI");
    expect(ltciNode).toBeDefined();
    expect(ltciNode!.usedColdBasinUnbias).toBe(true);
    expect(ltciNode!.normalizedWeight).toBeLessThan(0.05);
    expect(caldiranSurf!.tempC).toBeLessThan(-42.0);
  });

  it("7. Ulusal Katalog (42 kayıt), provinceHint araması, alt-havza eşleşmesi, 0.00% çapraz il sızıntısı ve %100 MGM_STATION_DEM_BY_ISTNO eşitliği doğrulanır", () => {
    for (const spec of REG19_SPECS) {
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);
      expect(Object.isFrozen(spec.urbanHeatIsland!.coldBasinAirportIcaos)).toBe(true);
      for (const icao of spec.urbanHeatIsland!.coldBasinAirportIcaos ?? []) {
        expect(isIcaoAllowedForProvince(icao, spec.provinceCode)).toBe(true);
      }
    }

    // 1. Bursa ve çapraz il istasyon sızıntısı kontrolü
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
    for (const spec of REG19_SPECS) {
      expect(spec.icaoWhitelist).not.toContain("LTBR");
      const ids = collectNumericMgmStationIds(spec);
      expect(ids.length).toBeGreaterThanOrEqual(7);
      for (const istNo of ids) {
        expect(bursaStationIds.has(istNo)).toBe(false);
        expect(
          STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo],
          `${spec.provinceCode} istNo ${istNo} owner mismatch`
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

    // 2. Spotlight provinceHint aramaları
    const spotlightQueries: ReadonlyArray<{
      query: string;
      provinceHint: TrProvinceCode;
      expectedSlug: string;
    }> = [
      { query: "Bitlis", provinceHint: "TR-13", expectedSlug: "bitlis" },
      { query: "Tatvan", provinceHint: "TR-13", expectedSlug: "tatvan" },
      { query: "Ahlat", provinceHint: "TR-13", expectedSlug: "ahlat" },
      { query: "Adilcevaz", provinceHint: "TR-13", expectedSlug: "adilcevaz" },
      { query: "Güroymak", provinceHint: "TR-13", expectedSlug: "guroymak" },
      { query: "Hizan", provinceHint: "TR-13", expectedSlug: "hizan" },
      { query: "Mutki", provinceHint: "TR-13", expectedSlug: "mutki" },
      { query: "Nemrut", provinceHint: "TR-13", expectedSlug: "nemrut-kayak" },
      { query: "Van", provinceHint: "TR-65", expectedSlug: "van" },
      { query: "İpekyolu", provinceHint: "TR-65", expectedSlug: "ipekyolu" },
      { query: "Tuşba", provinceHint: "TR-65", expectedSlug: "tusba-yuzuncu-yil-universitesi" },
      { query: "Edremit", provinceHint: "TR-65", expectedSlug: "edremit" },
      { query: "Erciş", provinceHint: "TR-65", expectedSlug: "ercis" },
      { query: "Çaldıran", provinceHint: "TR-65", expectedSlug: "caldiran" },
      { query: "Başkale", provinceHint: "TR-65", expectedSlug: "baskale" },
      { query: "Bahçesaray", provinceHint: "TR-65", expectedSlug: "bahcesaray" },
      { query: "Gevaş", provinceHint: "TR-65", expectedSlug: "gevas" },
      { query: "Abalı", provinceHint: "TR-65", expectedSlug: "abali-kayak" },
      { query: "Muş", provinceHint: "TR-49", expectedSlug: "mus" },
      { query: "Bulanık", provinceHint: "TR-49", expectedSlug: "bulanik" },
      { query: "Malazgirt", provinceHint: "TR-49", expectedSlug: "malazgirt" },
      { query: "Varto", provinceHint: "TR-49", expectedSlug: "varto" },
      { query: "Hasköy", provinceHint: "TR-49", expectedSlug: "haskoy" },
      { query: "Korkut", provinceHint: "TR-49", expectedSlug: "korkut" },
      { query: "Bingöl", provinceHint: "TR-12", expectedSlug: "bingol" },
      { query: "Karlıova", provinceHint: "TR-12", expectedSlug: "karliova" },
      { query: "Solhan", provinceHint: "TR-12", expectedSlug: "solhan" },
      { query: "Genç", provinceHint: "TR-12", expectedSlug: "genc" },
      { query: "Kiğı", provinceHint: "TR-12", expectedSlug: "kigi" },
      { query: "Hesarek", provinceHint: "TR-12", expectedSlug: "hesarek-kayak" }
    ];

    for (const item of spotlightQueries) {
      const hits = searchTrNationalCatalog(item.query, {
        provinceHint: item.provinceHint
      });
      expect(hits.length, `No catalog hit for ${item.query}`).toBeGreaterThan(0);
      expect(hits[0]!.provinceCode, `Wrong province for ${item.query}`).toBe(
        item.provinceHint
      );
      expect(hits[0]!.slug, `Wrong top slug for ${item.query}`).toBe(
        item.expectedSlug
      );
    }

    // 3. 42 TR_NATIONAL_CATALOG kaydının tamamında alt-havza eşleşmesi ve stationOverrides DEM paritesi
    const expectedSubBasinByProvinceAndSlug: Record<string, Record<string, string>> = {
      "TR-12": {
        bingol: "capakcur_bingol_basin",
        merkez: "capakcur_bingol_basin",
        genc: "genc_murat_gorge",
        solhan: "solhan_buglan_corridor",
        karliova: "karliova_blizzard_hub",
        kigi: "hesarek_kigi_alpine",
        adakli: "hesarek_kigi_alpine",
        yayladere: "hesarek_kigi_alpine",
        yedisu: "hesarek_kigi_alpine",
        "hesarek-kayak": "hesarek_kigi_alpine"
      },
      "TR-13": {
        bitlis: "bitlis_gorge_rahva_wall",
        merkez: "bitlis_gorge_rahva_wall",
        tatvan: "tatvan_ahlat_lake_shore",
        ahlat: "tatvan_ahlat_lake_shore",
        adilcevaz: "tatvan_ahlat_lake_shore",
        guroymak: "guroymak_mus_gate",
        hizan: "mutki_hizan_south_taurus",
        mutki: "mutki_hizan_south_taurus",
        "nemrut-kayak": "suphan_nemrut_volcanic_summits",
        "suphan-dagi": "suphan_nemrut_volcanic_summits"
      },
      "TR-49": {
        mus: "mus_alluvial_cold_basin",
        merkez: "mus_alluvial_cold_basin",
        haskoy: "mus_alluvial_cold_basin",
        korkut: "mus_alluvial_cold_basin",
        bulanik: "bulanik_malazgirt_high_plain",
        malazgirt: "bulanik_malazgirt_high_plain",
        varto: "varto_bingol_foothill"
      },
      "TR-65": {
        van: "van_lake_east_shore",
        ipekyolu: "van_lake_east_shore",
        edremit: "van_lake_east_shore",
        "tusba-yuzuncu-yil-universitesi": "van_lake_east_shore",
        gevas: "van_lake_east_shore",
        ercis: "ercis_muradiye_north_shore",
        muradiye: "ercis_muradiye_north_shore",
        caldiran: "caldiran_ozalp_saray_frost_basin",
        ozalp: "caldiran_ozalp_saray_frost_basin",
        saray: "caldiran_ozalp_saray_frost_basin",
        baskale: "baskale_gurpinar_high_plateau",
        gurpinar: "baskale_gurpinar_high_plateau",
        bahcesaray: "bahcesaray_catak_karabet_enclave",
        catak: "bahcesaray_catak_karabet_enclave",
        "abali-kayak": "bahcesaray_catak_karabet_enclave"
      }
    };

    let verifiedCatalogCount = 0;
    for (const spec of REG19_SPECS) {
      const centerEntry = getTrProvinceCenterEntry(spec.provinceCode);
      expect(centerEntry).toBeDefined();

      const hypso = TR81_HYPSOMETRIC_PROFILES[spec.provinceCode];
      expect(spec.verticalProfileSpec.maxPhysicalPeakM).toBe(hypso.maxPhysicalPeakM);
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(hypso.bands);
      expect(spec.primaryCenter.demVerifiedElevationM).toBe(
        spec.provinceCode === "TR-13"
          ? centerEntry!.elevationM
          : MGM_STATION_DEM_BY_ISTNO[spec.primaryCenter.mgmIstNo]
      );

      const entries = getTrCatalogByProvince(spec.provinceCode);
      expect(entries.length).toBeGreaterThanOrEqual(7);

      for (const entry of entries) {
        verifiedCatalogCount++;
        const unhintedGeo = resolveProvinceCode({ lat: entry.lat, lon: entry.lon });
        expect(
          unhintedGeo.provinceCode,
          `Catalog ${entry.id} resolved to ${unhintedGeo.provinceCode}`
        ).toBe(spec.provinceCode);

        const resolvedMeta = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(resolvedMeta.targetSeaMaritimityIndex).toBe(0);

        const expectedSb =
          expectedSubBasinByProvinceAndSlug[spec.provinceCode]?.[entry.slug];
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

      // Tüm sayısal stationOverrides DEM değerlerinin MGM_STATION_DEM_BY_ISTNO ile birebir eşitliği
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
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
    }

    expect(verifiedCatalogCount).toBe(42);
  });
});
