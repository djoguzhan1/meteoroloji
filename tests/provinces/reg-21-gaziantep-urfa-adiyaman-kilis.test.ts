import { describe, expect, it } from "vitest";
import {
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog
} from "../../lib/provinces/catalog-1102";
import { computeTrDailyClimatologyNormal } from "../../lib/provinces/climatology-1991-2020";
import PROVINCE_CALIBRATION_TR_02 from "../../lib/provinces/emos-weights/tr-02";
import PROVINCE_CALIBRATION_TR_63 from "../../lib/provinces/emos-weights/tr-63";
import PROVINCE_CALIBRATION_TR_79 from "../../lib/provinces/emos-weights/tr-79";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import { evaluateProvinceCalibratedHour } from "../../lib/provinces/engine/province-mos-engine";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import { resolveProvinceElevationBandSpecs } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_DEM_ELEVATION_REPAIR_BY_ISTNO,
  MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID,
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_02, {
  PROVINCE_SPEC_TR_02 as NAMED_TR_02,
  TR_02_ATATURK_RESERVOIR_NEMRUT_CONTRACT
} from "../../lib/provinces/specs/tr-02";
import PROVINCE_SPEC_TR_27, {
  PROVINCE_SPEC_TR_27 as NAMED_TR_27,
  TR_27_GAZIANTEP_PLATEAU_SNOW_CONTRACT
} from "../../lib/provinces/specs/tr-27";
import PROVINCE_SPEC_TR_63, {
  PROVINCE_SPEC_TR_63 as NAMED_TR_63,
  TR_63_HARRAN_GAP_KARACADAG_CONTRACT
} from "../../lib/provinces/specs/tr-63";
import PROVINCE_SPEC_TR_79, {
  PROVINCE_SPEC_TR_79 as NAMED_TR_79,
  TR_79_KILIS_OLIVE_THRESHOLD_CONTRACT
} from "../../lib/provinces/specs/tr-79";
import type { ProvinceSpec } from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";

describe("Wave 3C / 3D — REG-21 (Fırat Platoları, Atatürk Barajı & Harran Sınır Kuşağı: TR-02, TR-27, TR-63, TR-79)", () => {
  const ALL_SPECS: readonly ProvinceSpec[] = [
    PROVINCE_SPEC_TR_02,
    PROVINCE_SPEC_TR_27,
    PROVINCE_SPEC_TR_63,
    PROVINCE_SPEC_TR_79
  ];

  it("1. Dört ilin tamamı şema bütünlüğünü, derin donmuş (frozen) tekilliği, ADM1 poligon aidiyetini ve MGM istasyon sahipliğini eksiksiz sağlar", () => {
    expect(PROVINCE_SPEC_TR_02).toBe(NAMED_TR_02);
    expect(PROVINCE_SPEC_TR_27).toBe(NAMED_TR_27);
    expect(PROVINCE_SPEC_TR_63).toBe(NAMED_TR_63);
    expect(PROVINCE_SPEC_TR_79).toBe(NAMED_TR_79);

    for (const spec of ALL_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(Object.isFrozen(spec.primaryCenter)).toBe(true);
      expect(Object.isFrozen(spec.subBasins)).toBe(true);
      expect(Object.isFrozen(spec.directionalBarriers)).toBe(true);
      expect(Object.isFrozen(spec.stencil9Points)).toBe(true);
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);

      expect(spec.region).toBe("SOUTHEASTERN_ANATOLIA");
      expect(spec.climateRegion).toBe("GUNEYDOGU");
      expect(spec.donorCluster).toBe("SOUTHEAST_THRESHOLD_ARID");
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.curatedSubLocations.length).toBeGreaterThanOrEqual(4);
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);

      // Denize kıyısı olmayan 4 ilde curatedSubLocations içinde asla role="coast" bulunamaz
      for (const subLoc of spec.curatedSubLocations) {
        expect(subLoc.role).not.toBe("coast");
      }

      // 4-düğümlü dikey profil ve 4 kar bandı kesin artan olmalıdır
      const knots = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(knots[0]).toBeLessThan(knots[1]);
      expect(knots[1]).toBeLessThan(knots[2]);
      expect(knots[2]).toBeLessThan(knots[3]);
      expect(knots[3]).toBeLessThanOrEqual(
        spec.verticalProfileSpec.maxPhysicalPeakM
      );

      const bands = spec.verticalProfileSpec.snowElevationBands;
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

      // Birincil merkez, küratörlü alt konumlar ve tüm stationOverrides noktaları kendi il poligonuna düşmelidir
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        countryCode: "TR"
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      for (const subLoc of spec.curatedSubLocations) {
        const subRes = resolveProvinceCode({
          lat: subLoc.lat,
          lon: subLoc.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(subRes.provinceCode).toBe(spec.provinceCode);
      }

      for (const override of Object.values(spec.stationOverrides)) {
        if (override.lat !== undefined && override.lon !== undefined) {
          const stRes = resolveProvinceCode({
            lat: override.lat,
            lon: override.lon,
            admin1: spec.nameTr,
            countryCode: "TR"
          });
          expect(stRes.provinceCode).toBe(spec.provinceCode);
        }
        const istNo = Number(override.stationId);
        if (Number.isFinite(istNo) && STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]) {
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]).toBe(spec.provinceCode);
        }
      }
    }
  });

  it("2. TR-02 Adıyaman: Atatürk Baraj Gölü (fresh_lake 540 m, 850 hPa, fetch=20 km, açık deniz DEK değil!) + Nemrut (2150 m) / Çelikhan (1380 m) dik güney Toros orografik yağış duvarı ve +44°C Basra sıcağı", () => {
    expect(PROVINCE_SPEC_TR_02.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_02.primaryCenter.wmoId).toBe("17265");
    expect(PROVINCE_SPEC_TR_02.primaryCenter.demVerifiedElevationM).toBe(672);
    expect(PROVINCE_SPEC_TR_02.icaoWhitelist).toEqual(["LTCP"]);
    expect(getAllowedTurkeyIcaosForProvince("TR-02")).toEqual(["LTCP"]);
    expect(isIcaoAllowedForProvince("LTCP", "TR-02")).toBe(true);
    expect(isIcaoAllowedForProvince("LTCS", "TR-02")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAJ", "TR-02")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAT", "TR-02")).toBe(false);

    // Atatürk Baraj Gölü: fresh_lake ılımanlığı / göl meltemi vardır ama açık deniz Marine API / DEK yoktur!
    expect(PROVINCE_SPEC_TR_02.waterBodies).toHaveLength(1);
    const reservoir = PROVINCE_SPEC_TR_02.waterBodies[0];
    expect(reservoir.kind).toBe("fresh_lake");
    expect(reservoir.useOpenMeteoMarineApi).toBe(false);
    expect(reservoir.mgmMarineStationIds).toEqual([]);
    expect(reservoir.surfaceElevationM).toBe(540);
    expect(reservoir.effectiveFetchKm).toBe(20);
    expect(reservoir.effectiveFetchKm).toBeLessThanOrEqual(22);
    expect(reservoir.convectiveInstabilityUpperHpa).toBe(850);
    expect(reservoir.dekWatchDeltaTC).toBeGreaterThanOrEqual(18.0);
    expect(reservoir.subBasinInfluenceWeights.ataturk_reservoir_samsat_terrace).toBeGreaterThan(
      0.75
    );
    expect(reservoir.subBasinInfluenceWeights.nemrut_akdag_alpine).toBe(0);

    // Yaz öğleden sonra Samsat baraj terasında (590 m) güneyli su esintisi serinletme etkisi üretir
    const samsatTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_02, {
      lat: 37.5825,
      lon: 38.4806,
      elevationM: 590,
      subBasinId: "ataturk_reservoir_samsat_terrace"
    });
    const samsatLakeBreeze = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_02,
      target: samsatTarget,
      drivers: {
        localHour: 15,
        month: 7,
        isNight: false,
        cloudCoverPct: 5,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 18
      },
      ambientTempC: 42.5
    });
    expect(samsatLakeBreeze.seaBreezeOffsetC).toBeLessThan(-0.6);

    // Nemrut (2134 m DEM onarımlı) ve Çelikhan (1380 m) dik güney yamacı: Güneyli/GB (195°) siklonda güçlü upslope!
    expect(PROVINCE_SPEC_TR_02.stationOverrides["19258"].demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[19258]
    );
    expect(PROVINCE_SPEC_TR_02.stationOverrides["18180"].demElevationM).toBe(1380);

    const celikhanTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_02, {
      lat: 38.0294,
      lon: 38.2272,
      elevationM: 1380,
      subBasinId: "celikhan_sincik_taurus_slope"
    });
    const celikhanSoutherlyUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_02,
      target: celikhanTarget,
      drivers: {
        localHour: 12,
        month: 1,
        isNight: false,
        cloudCoverPct: 95,
        wind850DirDeg: 195,
        wind850SpeedKmh: 54
      }
    });
    expect(celikhanSoutherlyUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(celikhanSoutherlyUpslope.precipMultiplier).toBeGreaterThan(1.55);
    expect(celikhanSoutherlyUpslope.foehnTempDeltaC).toBe(0);

    // Tersine Malatya yönünden esen KKD (15°) rüzgarda Adıyaman–Kahta eteği (672 m) kuru fön ve yağış gölgesi alır
    const adiyamanPiedmontTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_02, {
      lat: 37.7553,
      lon: 38.2775,
      elevationM: 672,
      subBasinId: "adiyaman_kahta_piedmont"
    });
    const adiyamanNorthFoehn = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_02,
      target: adiyamanPiedmontTarget,
      drivers: {
        localHour: 14,
        month: 3,
        isNight: false,
        cloudCoverPct: 25,
        wind850DirDeg: 15,
        wind850SpeedKmh: 52
      }
    });
    expect(adiyamanNorthFoehn.activeRegime).toBe("FOEHN_LEE");
    expect(adiyamanNorthFoehn.foehnTempDeltaC).toBeGreaterThan(1.8);
    expect(adiyamanNorthFoehn.precipMultiplier).toBeLessThan(0.72);

    // Gölbaşı–Erkenek oluğu Venturi ivmelenmesi ve +44°C Basra sıcağı EMOS doğrulaması
    const golbasiJet = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_02.venturiCorridors,
      targetLat: 37.7867,
      targetLon: 37.6532,
      windDirDeg: 225,
      windSpeedKmh: 30
    });
    expect(golbasiJet.activeCorridorIds).toContain("golbasi_erkenek_rift_chute");
    expect(golbasiJet.speedMultiplier).toBeCloseTo(1.28, 2);

    const basraHour = evaluateProvinceCalibratedHour({
      leadHours: 24,
      localHour: 15,
      month: 7,
      spec: PROVINCE_SPEC_TR_02,
      bundle: PROVINCE_CALIBRATION_TR_02,
      tempSnapshot: {
        ecmwfIfs: 44.2,
        ecmwfAifs: 44.0,
        icon: 43.8,
        ukmo: 44.4,
        meteofrance: 44.1,
        gfs: 44.5,
        gem: 43.9,
        jma: 43.7
      }
    });
    expect(basraHour.tier).toBe("TIER_A_EMPIRICAL_WMO");
    expect(basraHour.temperatureC).toBeGreaterThan(43.2);
    expect(basraHour.temperatureC).toBeLessThanOrEqual(
      PROVINCE_SPEC_TR_02.qcAndMosBounds.maxPlausibleTempC
    );
    expect(TR_02_ATATURK_RESERVOIR_NEMRUT_CONTRACT.nemrutSummitElevationM).toBe(2150);
    expect(TR_02_ATATURK_RESERVOIR_NEMRUT_CONTRACT.reservoirEffectiveFetchKm).toBe(20);
  });

  it("3. TR-27 Gaziantep: 850–927 m Plato & Sof Dağı (1496 m) sürpriz yoğun kar mekanizması (sığ soğuk kama vs Akdeniz alçağı), İslahiye Amanos koridoru vs 375 m Karkamış Fırat tabanı", () => {
    expect(PROVINCE_SPEC_TR_27.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_27.primaryCenter.wmoId).toBe("17260");
    expect(PROVINCE_SPEC_TR_27.primaryCenter.demVerifiedElevationM).toBe(850);
    expect(PROVINCE_SPEC_TR_27.verticalProfileSpec.maxPhysicalPeakM).toBe(1496);
    expect(PROVINCE_SPEC_TR_27.waterBodies).toEqual([]);

    // METAR izolasyonu: Yalnızca LTAJ serbest; Maraş LTCN, Hatay LTDA, Urfa LTCS ve Halep OSAP yasak!
    expect(PROVINCE_SPEC_TR_27.icaoWhitelist).toEqual(["LTAJ"]);
    expect(isIcaoAllowedForProvince("LTAJ", "TR-27")).toBe(true);
    expect(isIcaoAllowedForProvince("LTCN", "TR-27")).toBe(false);
    expect(isIcaoAllowedForProvince("LTDA", "TR-27")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCS", "TR-27")).toBe(false);
    expect(isIcaoAllowedForProvince("OSAP", "TR-27")).toBe(false);

    // İrtifa farkı doğrulaması: Gaziantep Platosu (850–927 m) Şanlıurfa (550 m), Harran (373–375 m), Karkamış (375 m) ve Kilis'ten (640 m) belirgin yüksektir
    const antepElev = PROVINCE_SPEC_TR_27.stationOverrides["17261"].demElevationM;
    const sehitkamilElev = PROVINCE_SPEC_TR_27.stationOverrides["18272"].demElevationM;
    const karkamisElev = PROVINCE_SPEC_TR_27.stationOverrides["18150"].demElevationM;
    expect(antepElev - PROVINCE_SPEC_TR_63.primaryCenter.demVerifiedElevationM).toBeGreaterThanOrEqual(300);
    expect(sehitkamilElev - karkamisElev).toBeGreaterThan(500);
    expect(antepElev - PROVINCE_SPEC_TR_79.primaryCenter.demVerifiedElevationM).toBeGreaterThan(200);

    // SÜRPRİZ YOĞUN KAR ÇARPIŞMASI: Yüzeyde KD (45°) soğuk kıta kaması varken 850 hPa'da GGB (200°)
    // Akdeniz alçağı tırmandığında sığ soğuk kama kuralı sahte fönü kilitler ve yamaç kar yağışını büyütür!
    const antepPlateauTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_27, {
      lat: 37.0585,
      lon: 37.351,
      elevationM: 854,
      subBasinId: "gaziantep_central_plateau"
    });
    const snowCollisionBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_27,
      target: antepPlateauTarget,
      drivers: {
        localHour: 6,
        month: 1,
        isNight: true,
        cloudCoverPct: 100,
        wind10mDirDeg: 45,
        wind10mSpeedKmh: 22,
        wind850DirDeg: 200,
        wind850SpeedKmh: 50
      }
    });
    expect(snowCollisionBarrier.foehnBlockedByColdWedge).toBe(true);
    expect(snowCollisionBarrier.foehnTempDeltaC).toBe(0);
    expect(snowCollisionBarrier.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(snowCollisionBarrier.precipMultiplier).toBeGreaterThan(1.35);

    // Canlı Cressman: Karkamış Fırat vadisi (+4.8°C yağmur) iken Gaziantep Platosu (+0.2°C) ve Sof Dağı (-3.4°C yoğun kar) korunur
    const winterStations = [
      {
        stationId: 17261,
        provinceCode: "TR-27" as const,
        name: "Gaziantep Şahinbey",
        lat: 37.0585,
        lon: 37.351,
        elevationM: 854,
        tempC: 0.3,
        relHumidityPct: 96,
        precip1hMm: 3.4,
        snowDepthCm: 18,
        isPrecipitating: true,
        subBasinId: "gaziantep_central_plateau"
      },
      {
        stationId: 18272,
        provinceCode: "TR-27" as const,
        name: "Gaziantep Şehitkamil",
        lat: 37.1701,
        lon: 37.2877,
        elevationM: 927,
        tempC: -0.4,
        relHumidityPct: 97,
        precip1hMm: 3.8,
        snowDepthCm: 26,
        isPrecipitating: true,
        subBasinId: "gaziantep_central_plateau"
      },
      {
        stationId: 18150,
        provinceCode: "TR-27" as const,
        name: "Gaziantep Karkamış",
        lat: 36.8356,
        lon: 38.0008,
        elevationM: 375,
        tempC: 4.8,
        relHumidityPct: 88,
        precip1hMm: 1.6,
        snowDepthCm: 0,
        isPrecipitating: true,
        subBasinId: "karkamis_nizip_euphrates_valley"
      }
    ];
    const sofdagiSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_27,
      target: {
        lat: 37.162,
        lon: 37.128,
        elevationM: 1420,
        subBasinId: "sofdagi_duluk_snow_ridge"
      },
      stations: winterStations,
      drivers: {
        localHour: 6,
        month: 1,
        isNight: true,
        cloudCoverPct: 100,
        wind10mDirDeg: 45,
        wind10mSpeedKmh: 20,
        wind850DirDeg: 200,
        wind850SpeedKmh: 50,
        hasSnowpack: true
      }
    })!;
    const karkamisSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_27,
      target: {
        lat: 36.8356,
        lon: 38.0008,
        elevationM: 375,
        subBasinId: "karkamis_nizip_euphrates_valley"
      },
      stations: winterStations,
      drivers: {
        localHour: 6,
        month: 1,
        isNight: true,
        cloudCoverPct: 100,
        wind10mDirDeg: 45,
        wind10mSpeedKmh: 18,
        wind850DirDeg: 200,
        wind850SpeedKmh: 45
      }
    })!;
    expect(sofdagiSurface.tempC).toBeLessThan(-2.0);
    expect(karkamisSurface.tempC).toBeGreaterThan(4.0);
    expect(karkamisSurface.tempC - sofdagiSurface.tempC).toBeGreaterThan(6.5);

    // İslahiye–Nurdağı Amanos koridoru: hem GB upslope yağışı (1.62x tavan) hem Ayran/Nurdağı geçit jeti aktif!
    const nurdagiJet = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_27.venturiCorridors,
      targetLat: 37.1708,
      targetLon: 36.7533,
      windDirDeg: 260,
      windSpeedKmh: 32
    });
    expect(nurdagiJet.activeCorridorIds).toContain("gavurdagi_ayran_pass_jet");
    expect(nurdagiJet.speedMultiplier).toBeCloseTo(1.34, 2);
    expect(TR_27_GAZIANTEP_PLATEAU_SNOW_CONTRACT.sofdagiPeakM).toBe(1496);
  });

  it("4. TR-63 Şanlıurfa: Harran–Akçakale Basra +47°C sıcağı, 0.94 toz taşınımı, 0.88 ters-V kuru microburst, GAP sulama nemi ve Karacadağ (1957 m) tek kar tutan kubbe", () => {
    expect(PROVINCE_SPEC_TR_63.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_63.primaryCenter.wmoId).toBe("17270");
    expect(PROVINCE_SPEC_TR_63.primaryCenter.demVerifiedElevationM).toBe(550);
    expect(PROVINCE_SPEC_TR_63.icaoWhitelist).toEqual(["LTCS"]);
    expect(isIcaoAllowedForProvince("LTCS", "TR-63")).toBe(true);
    expect(isIcaoAllowedForProvince("LTCP", "TR-63")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAJ", "TR-63")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCR", "TR-63")).toBe(false);
    expect(isIcaoAllowedForProvince("OSAP", "TR-63")).toBe(false);

    // Zorunlu kurak / şiddetli hadise katsayıları ve +47°C Basra pik kapasitesi
    expect(PROVINCE_SPEC_TR_63.aridAndSevereDrivers.dustTransportSusceptibility).toBe(0.94);
    expect(
      PROVINCE_SPEC_TR_63.aridAndSevereDrivers.invertedVDryMicroburstSusceptibility
    ).toBe(0.88);
    expect(PROVINCE_SPEC_TR_63.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(49);

    // DEM onarımları: Harran 19270 (375 m ova, asla 1675 m değil!), Haliliye/Karaköprü (548 m), Karacadağ 18922 (1946 m)
    expect(PROVINCE_SPEC_TR_63.stationOverrides["19270"].demElevationM).toBe(375);
    expect(MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID[96303]).toBe(548);
    expect(MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID[96305]).toBe(548);
    expect(MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID[96309]).toBe(373);
    expect(PROVINCE_SPEC_TR_63.stationOverrides["19341"].demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[19341]
    );
    expect(PROVINCE_SPEC_TR_63.stationOverrides["18922"].demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[18922]
    );

    // +47°C Basra sıcak dalgası + GAP sulama kanalı yüksek çiy noktası (Td ~ 22°C) ölçek-eşdeğer EMOS testi
    const urfaBasraPeak = evaluateProvinceCalibratedHour({
      leadHours: 18,
      localHour: 15,
      month: 7,
      spec: PROVINCE_SPEC_TR_63,
      bundle: PROVINCE_CALIBRATION_TR_63,
      targetElevationM: 375,
      referenceElevationM: 547,
      tempSnapshot: {
        ecmwfIfs: 46.4,
        ecmwfAifs: 46.2,
        icon: 46.0,
        ukmo: 46.5,
        meteofrance: 46.3,
        gfs: 46.8,
        gem: 46.1,
        jma: 45.9
      },
      dewSnapshot: {
        ecmwfIfs: 21.8,
        ecmwfAifs: 21.5,
        icon: 22.0,
        ukmo: 21.6,
        meteofrance: 22.2,
        gfs: 22.4,
        gem: 21.4,
        jma: 21.2
      }
    });
    expect(urfaBasraPeak.temperatureC).toBeGreaterThan(46.8);
    expect(urfaBasraPeak.dewPointC).not.toBeNull();
    expect(urfaBasraPeak.dewPointC!).toBeGreaterThan(21.5);
    expect(TR_63_HARRAN_GAP_KARACADAG_CONTRACT.gapIrrigationDewPointSurgeC).toBeGreaterThanOrEqual(
      5.0
    );

    // KARACADAĞ (1957 m) YALITIMI: Urfa'nın tek kar tutan kubbesi Harran/Akçakale (+10°C) ile karışmaz
    expect(
      PROVINCE_SPEC_TR_63.barrierCouplingMatrix.harran_akcakale_ceylanpinar_plain
        .karacadag_shield_summit
    ).toBeLessThanOrEqual(0.05);
    expect(
      PROVINCE_SPEC_TR_63.stationOverrides["18922"].excludeFromCenterHeadline
    ).toBe(true);

    const urfaWinterStations = [
      {
        stationId: 17980,
        provinceCode: "TR-63" as const,
        name: "Akçakale",
        lat: 36.7276,
        lon: 38.9473,
        elevationM: 365,
        tempC: 10.4,
        snowDepthCm: 0,
        subBasinId: "harran_akcakale_ceylanpinar_plain"
      },
      {
        stationId: 17270,
        provinceCode: "TR-63" as const,
        name: "Şanlıurfa Merkez",
        lat: 37.1608,
        lon: 38.7863,
        elevationM: 549,
        tempC: 8.8,
        snowDepthCm: 0,
        subBasinId: "sanliurfa_piedmont_steppe"
      },
      {
        stationId: 18922,
        provinceCode: "TR-63" as const,
        name: "Karacadağ Kayak Merkezi",
        lat: 37.7151,
        lon: 39.8293,
        elevationM: 1946,
        tempC: -3.2,
        snowDepthCm: 64,
        subBasinId: "karacadag_shield_summit"
      },
      {
        // Komşu Diyarbakır TR-21 istasyonu sınır güvenlik duvarı tarafından reddedilmelidir!
        stationId: 17280,
        provinceCode: "TR-21" as const,
        name: "Diyarbakır Sızıntı Testi",
        lat: 37.8973,
        lon: 40.2027,
        elevationM: 674,
        tempC: -15.0
      }
    ];

    const harranWinter = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_63,
      target: {
        lat: 36.8639,
        lon: 39.0314,
        elevationM: 373,
        subBasinId: "harran_akcakale_ceylanpinar_plain"
      },
      stations: urfaWinterStations,
      drivers: {
        localHour: 13,
        month: 1,
        isNight: false,
        cloudCoverPct: 50,
        wind10mDirDeg: 210,
        wind10mSpeedKmh: 16
      }
    })!;
    const karacadagWinter = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_63,
      target: {
        lat: 37.7151,
        lon: 39.8293,
        elevationM: 1946,
        subBasinId: "karacadag_shield_summit"
      },
      stations: urfaWinterStations,
      drivers: {
        localHour: 13,
        month: 1,
        isNight: false,
        cloudCoverPct: 85,
        wind10mDirDeg: 220,
        wind10mSpeedKmh: 28,
        hasSnowpack: true
      }
    })!;

    expect(harranWinter.rejectedCrossBorderCount).toBe(1);
    expect(harranWinter.tempC).toBeGreaterThan(9.2);
    expect(harranWinter.snowDepthCm).toBe(0);
    expect(karacadagWinter.tempC).toBeLessThan(-2.5);
    expect(karacadagWinter.snowDepthCm).toBeGreaterThanOrEqual(60);

    const karacadagBands = resolveProvinceElevationBandSpecs({
      provinceCode: "TR-63",
      referenceElevationM: 1946,
      locationName: "Karacadağ Kayak Merkezi"
    });
    expect(karacadagBands).toHaveLength(4);
    expect(karacadagBands.find((b) => b.isReferenceBand)?.id).toBe("summit");
  });

  it("5. TR-79 Kilis: TIER_B_DONOR_KALMAN (intercept=0), sıfır METAR listesi (Gaziantep LTAJ & Halep OSAP kesin yasak!), Akdeniz-zeytinlik esinti eşiği ve AUD02-DEF-08 temizliği", () => {
    expect(PROVINCE_SPEC_TR_79.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_79.primaryCenter.wmoId).toBeUndefined();
    expect(PROVINCE_SPEC_TR_79.primaryCenter.demVerifiedElevationM).toBe(640);
    expect(PROVINCE_SPEC_TR_79.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_79.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(46.5);

    // AUD02-DEF-08: waterBodies=[] olan Kilis'te hiçbir stencil9Points noktasında role="marine_upwind" kalmamalıdır
    for (const pt of PROVINCE_SPEC_TR_79.stencil9Points) {
      expect(pt.role).not.toBe("marine_upwind");
    }

    // KESİN METAR İZOLASYONU: Kilis [] olmalı; Gaziantep LTAJ, Hatay LTDA ve Suriye OSAP sızıntısı YASAK!
    expect(PROVINCE_SPEC_TR_79.icaoWhitelist).toEqual([]);
    expect(getAllowedTurkeyIcaosForProvince("TR-79")).toEqual([]);
    expect(isIcaoAllowedForProvince("LTAJ", "TR-79")).toBe(false);
    expect(isIcaoAllowedForProvince("LTDA", "TR-79")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCN", "TR-79")).toBe(false);
    expect(isIcaoAllowedForProvince("OSAP", "TR-79")).toBe(false);
    expect(TR_79_KILIS_OLIVE_THRESHOLD_CONTRACT.blockedNeighborAndForeignMetarIcaos).toContain(
      "LTAJ"
    );

    // Tier-B EMOS doğrulaması: interceptC === 0, donörler TR-27 / TR-63 / TR-46 ve 0–36s ALARO çengeli (0.24)
    expect(PROVINCE_CALIBRATION_TR_79.wmoStationId).toBeNull();
    expect(PROVINCE_CALIBRATION_TR_79.donorProvinces).toEqual([
      "TR-27",
      "TR-63",
      "TR-46"
    ]);
    const kilisTierB = evaluateProvinceCalibratedHour({
      leadHours: 12,
      localHour: 14,
      month: 8,
      spec: PROVINCE_SPEC_TR_79,
      bundle: PROVINCE_CALIBRATION_TR_79,
      mgmAlaroHourly: { tempC: 34.8, rhPct: 36, windSpeedKmh: 24, isWet: false },
      tempSnapshot: {
        ecmwfIfs: 36.0,
        ecmwfAifs: 35.8,
        icon: 35.6,
        ukmo: 36.2,
        meteofrance: 35.9,
        gfs: 36.4,
        gem: 35.7,
        jma: 35.5
      }
    });
    expect(kilisTierB.tier).toBe("TIER_B_DONOR_ALARO");
    expect(kilisTierB.appliedInterceptC).toBe(0);
    expect(kilisTierB.appliedDriverShiftC).toBe(0);
    expect(kilisTierB.appliedAlaroBlendWeight).toBeCloseTo(0.24, 2);

    // Canlı Cressman sınır güvenlik duvarı: 35 km ötedeki Gaziantep LTAJ / Oğuzeli istasyonu TR-79'a ASLA sızamaz!
    const kilisSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_79,
      target: {
        lat: 36.7085,
        lon: 37.1123,
        elevationM: 640,
        subBasinId: "kilis_olive_piedmont_threshold"
      },
      stations: [
        {
          stationId: 17262,
          provinceCode: "TR-79",
          name: "Kilis Merkez",
          lat: 36.7085,
          lon: 37.1123,
          elevationM: 640,
          tempC: 33.4,
          relHumidityPct: 42,
          windSpeedKmh: 22,
          windDirDeg: 245
        },
        {
          stationId: 17260,
          provinceCode: "TR-27",
          icaoId: "LTAJ",
          name: "Gaziantep Oğuzeli Havalimanı",
          lat: 36.9472,
          lon: 37.4789,
          elevationM: 701,
          tempC: 19.0
        }
      ],
      drivers: {
        localHour: 15,
        month: 7,
        isNight: false,
        cloudCoverPct: 10,
        wind10mDirDeg: 245,
        wind10mSpeedKmh: 22
      }
    })!;
    expect(kilisSurface.acceptedStationCount).toBe(1);
    expect(kilisSurface.rejectedCrossBorderCount).toBe(1);
    expect(kilisSurface.tempC).toBeCloseTo(33.4, 1);

    // Afrin / Hassa–İslahiye BGB (242°) Akdeniz esinti koridoru ve zeytinlik iklim geçişi (Urfa'dan serin yaz, Antep'ten ılıman kış!)
    expect(kilisSurface.venturiEffect.activeCorridorIds).toContain(
      "afrin_hassa_mediterranean_gap"
    );
    expect(kilisSurface.venturiEffect.speedMultiplier).toBeGreaterThan(1.2);

    const kilisJuly = computeTrDailyClimatologyNormal({
      provinceCode: "TR-79",
      lat: 36.7085,
      lon: 37.1123,
      elevationM: 640,
      dayOfYear: 196
    });
    const urfaJuly = computeTrDailyClimatologyNormal({
      provinceCode: "TR-63",
      lat: 37.1608,
      lon: 38.7863,
      elevationM: 550,
      dayOfYear: 196
    });
    const kilisJan = computeTrDailyClimatologyNormal({
      provinceCode: "TR-79",
      lat: 36.7085,
      lon: 37.1123,
      elevationM: 640,
      dayOfYear: 15
    });
    const antepJan = computeTrDailyClimatologyNormal({
      provinceCode: "TR-27",
      lat: 37.0585,
      lon: 37.351,
      elevationM: 854,
      dayOfYear: 15
    });

    expect(urfaJuly.tmaxNormalC - kilisJuly.tmaxNormalC).toBeGreaterThan(3.0);
    expect(kilisJan.tminNormalC - antepJan.tminNormalC).toBeGreaterThan(1.8);
    expect(PROVINCE_SPEC_TR_79.aridAndSevereDrivers.dustTransportSusceptibility).toBeGreaterThanOrEqual(
      0.85
    );

    // 4 ilin ulusal katalog (1102 merkez/ilçe/zirve) kapsam doğrulaması
    expect(getTrCatalogByProvince("TR-02").length).toBeGreaterThanOrEqual(11);
    expect(getTrCatalogByProvince("TR-27").length).toBeGreaterThanOrEqual(10);
    expect(getTrCatalogByProvince("TR-63").length).toBeGreaterThanOrEqual(15);
    expect(getTrCatalogByProvince("TR-79").length).toBeGreaterThanOrEqual(5);
  });

  it("6. AUD02-DEF-00 Kapatma Kanıtı: Atatürk Barajı dahil 4 ilin tamamında (TR-02, TR-27, TR-63, TR-79) 360° tüm kış rüzgârlarında evaluateSeaEffectSnow === 'none'", () => {
    const wb02 = PROVINCE_SPEC_TR_02.waterBodies[0];
    const wb63 = PROVINCE_SPEC_TR_63.waterBodies[0];

    expect(wb02.id).toBe("ataturk_dam_reservoir");
    expect(wb02.kind).toBe("fresh_lake");
    expect(wb02.useOpenMeteoMarineApi).toBe(false);
    expect(wb02.convectiveInstabilityUpperHpa).toBe(850);
    expect(wb02.effectiveFetchKm).toBe(20);

    expect(wb63.id).toBe("ataturk_reservoir_bozova_arm");
    expect(wb63.kind).toBe("fresh_lake");
    expect(wb63.useOpenMeteoMarineApi).toBe(false);
    expect(wb63.convectiveInstabilityUpperHpa).toBe(850);
    expect(wb63.effectiveFetchKm).toBe(20);

    expect(PROVINCE_SPEC_TR_27.waterBodies).toHaveLength(0);
    expect(PROVINCE_SPEC_TR_79.waterBodies).toHaveLength(0);

    const sweepTargets: ReadonlyArray<{
      spec: ProvinceSpec;
      label: string;
      lat: number;
      lon: number;
      elevationM: number;
      subBasinId: string;
    }> = [
      {
        spec: PROVINCE_SPEC_TR_02,
        label: "Adıyaman Merkez",
        lat: PROVINCE_SPEC_TR_02.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_02.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_02.primaryCenter.demVerifiedElevationM,
        subBasinId: PROVINCE_SPEC_TR_02.primaryCenter.subBasinId
      },
      {
        spec: PROVINCE_SPEC_TR_02,
        label: "Samsat Atatürk Barajı Kıyısı",
        lat: 37.5825,
        lon: 38.4806,
        elevationM: 590,
        subBasinId: "ataturk_reservoir_samsat_terrace"
      },
      {
        spec: PROVINCE_SPEC_TR_02,
        label: "Nemrut Zirve",
        lat: 37.9808,
        lon: 38.7408,
        elevationM: 2134,
        subBasinId: "nemrut_akdag_alpine"
      },
      {
        spec: PROVINCE_SPEC_TR_27,
        label: "Gaziantep Merkez",
        lat: PROVINCE_SPEC_TR_27.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_27.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_27.primaryCenter.demVerifiedElevationM,
        subBasinId: PROVINCE_SPEC_TR_27.primaryCenter.subBasinId
      },
      {
        spec: PROVINCE_SPEC_TR_63,
        label: "Şanlıurfa Merkez",
        lat: PROVINCE_SPEC_TR_63.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_63.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_63.primaryCenter.demVerifiedElevationM,
        subBasinId: PROVINCE_SPEC_TR_63.primaryCenter.subBasinId
      },
      {
        spec: PROVINCE_SPEC_TR_63,
        label: "Bozova Atatürk Barajı Kolu",
        lat: 37.3651,
        lon: 38.5134,
        elevationM: 622,
        subBasinId: "bozova_halfeti_euphrates_terrace"
      },
      {
        spec: PROVINCE_SPEC_TR_63,
        label: "Karacadağ Zirve",
        lat: 37.7151,
        lon: 39.8293,
        elevationM: 1946,
        subBasinId: "karacadag_shield_summit"
      },
      {
        spec: PROVINCE_SPEC_TR_79,
        label: "Kilis Merkez",
        lat: PROVINCE_SPEC_TR_79.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_79.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_79.primaryCenter.demVerifiedElevationM,
        subBasinId: PROVINCE_SPEC_TR_79.primaryCenter.subBasinId
      }
    ];

    for (const pt of sweepTargets) {
      for (let dir = 0; dir < 360; dir += 5) {
        const res = evaluateSeaEffectSnow({
          lat: pt.lat,
          lon: pt.lon,
          elevationM: pt.elevationM,
          subBasinId: pt.subBasinId,
          provinceCode: pt.spec.provinceCode,
          waterBodies: pt.spec.waterBodies,
          liveWaterTempC: 11.5,
          temp850hPa: -14,
          temp700hPa: -23,
          surfaceTempC: -1.5,
          windSpeedKmh: 36,
          windDirDeg: dir,
          precipMmHr: 1.8,
          month: 1
        });
        expect(
          res.status,
          `${pt.spec.provinceCode} (${pt.label}) dir=${dir}° sahte DEK üretti!`
        ).toBe("none");
      }
    }
  });

  it("7. AUD02-DEF-05/06/07 Kanıtı: TR-27 (maxPlausibleTempC=48, LTAJ+17260 Oğuzeli yalıtımı) & TR-63/TR-02/TR-79 UHI + soğuk çanak havalimanı karantinası", () => {
    // TR-27 Gaziantep UHI + LTAJ/17260 Oğuzeli yalıtımı + 48°C üst sınır
    expect(PROVINCE_SPEC_TR_27.qcAndMosBounds.maxPlausibleTempC).toBe(48);
    expect(PROVINCE_SPEC_TR_27.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.6,
      referenceUrbanFraction: 0.84,
      coldBasinAirportIcaos: ["LTAJ"]
    });

    const ov27Icao = PROVINCE_SPEC_TR_27.stationOverrides.LTAJ;
    const ov27Mgm = PROVINCE_SPEC_TR_27.stationOverrides["17260"];
    expect(ov27Icao.subBasinId).toBe("oguzeli_sacir_airport_basin");
    expect(ov27Mgm.subBasinId).toBe("oguzeli_sacir_airport_basin");
    expect(ov27Icao.subBasinId).not.toBe(PROVINCE_SPEC_TR_27.primaryCenter.subBasinId);
    expect(ov27Icao.excludeFromCenterHeadline).toBe(true);
    expect(ov27Mgm.excludeFromCenterHeadline).toBe(true);
    expect(
      PROVINCE_SPEC_TR_27.barrierCouplingMatrix.gaziantep_central_plateau
        .oguzeli_sacir_airport_basin
    ).toBeLessThanOrEqual(0.4);

    // Canlı gece ayaz testi: Oğuzeli LTAJ/17260 (-4.8°C) kırsal çanağı Şahinbey kent merkezini (+3.4°C) aşağı çekemez
    const antepNightHeadline = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_27,
      target: {
        lat: PROVINCE_SPEC_TR_27.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_27.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_27.primaryCenter.demVerifiedElevationM,
        subBasinId: PROVINCE_SPEC_TR_27.primaryCenter.subBasinId,
        urbanFraction: PROVINCE_SPEC_TR_27.primaryCenter.urbanFraction
      },
      stations: [
        {
          stationId: 17261,
          provinceCode: "TR-27",
          name: "Gaziantep Şahinbey Merkez",
          lat: 37.0585,
          lon: 37.351,
          elevationM: 854,
          tempC: 3.4
        },
        {
          stationId: 17260,
          provinceCode: "TR-27",
          icaoId: "LTAJ",
          name: "Gaziantep Oğuzeli Havalimanı",
          lat: 36.9472,
          lon: 37.4789,
          elevationM: 701,
          tempC: -4.8
        }
      ],
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mDirDeg: 35,
        wind10mSpeedKmh: 4
      }
    })!;
    expect(antepNightHeadline.tempC).toBeGreaterThan(2.8);

    // Karkamış (375 m, +47.2°C) ve Nizip (477 m, +46.1°C) Basra pikleri maxPlausibleTempC=48 ile reddedilmez!
    const karkamisHeatwave = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_27,
      target: {
        lat: 36.8356,
        lon: 38.0008,
        elevationM: 375,
        subBasinId: "karkamis_nizip_euphrates_valley"
      },
      stations: [
        {
          stationId: 18150,
          provinceCode: "TR-27",
          name: "Gaziantep Karkamış",
          lat: 36.8356,
          lon: 38.0008,
          elevationM: 375,
          tempC: 47.2
        },
        {
          stationId: 18153,
          provinceCode: "TR-27",
          name: "Gaziantep Nizip",
          lat: 37.0122,
          lon: 37.8628,
          elevationM: 477,
          tempC: 46.1
        }
      ],
      drivers: {
        localHour: 15,
        month: 7,
        isNight: false,
        cloudCoverPct: 0,
        wind10mDirDeg: 190,
        wind10mSpeedKmh: 16
      }
    })!;
    expect(karkamisHeatwave.acceptedStationCount).toBe(2);
    expect(karkamisHeatwave.tempC).toBeGreaterThan(46.8);

    // TR-63 Şanlıurfa UHI + LTCS/17271 spotlight kilidi
    expect(PROVINCE_SPEC_TR_63.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.7,
      referenceUrbanFraction: 0.8,
      coldBasinAirportIcaos: ["LTCS"]
    });
    expect(PROVINCE_SPEC_TR_63.stationOverrides.LTCS.excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_63.stationOverrides["17271"].excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_63.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(49);

    // TR-02 Adıyaman & TR-79 Kilis UHI ve sıcaklık sınırları
    expect(PROVINCE_SPEC_TR_02.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTCP"]);
    expect(PROVINCE_SPEC_TR_02.stationOverrides.LTCP.excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_02.stationOverrides["17266"].excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_02.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(46);
    expect(PROVINCE_SPEC_TR_79.urbanHeatIsland?.maxNocturnalUhiC).toBeGreaterThan(0);
    expect(PROVINCE_SPEC_TR_79.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(46.5);
  });

  it("8. Ulusal Katalog (TR_NATIONAL_CATALOG) Alt-Havza Paritesi ve MGM_STATION_DEM_BY_ISTNO 1-e-1 Eşitliği (Harran 373m, Karacadağ, Karkamış, İslahiye/Nurdağı, Nemrut)", () => {
    // A. Dört ildeki tüm sayısal stationOverrides kayıtları MGM_STATION_DEM_BY_ISTNO ile birebir aynı olmalıdır
    for (const spec of ALL_SPECS) {
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        const istNo = Number(ov.stationId);
        if (Number.isFinite(istNo)) {
          expect(
            MGM_STATION_DEM_BY_ISTNO[istNo],
            `${spec.provinceCode} stationOverride ${key} MGM_STATION_DEM_BY_ISTNO içinde tanımlı olmalı`
          ).toBeDefined();
          expect(
            ov.demElevationM,
            `${spec.provinceCode} stationOverride ${key} demElevationM !== MGM_STATION_DEM_BY_ISTNO[${istNo}]`
          ).toBe(MGM_STATION_DEM_BY_ISTNO[istNo]);
        }
      }
    }

    // B. Katalog araması (provinceHint) ve kritik mikro-iklim çiftleri doğrulaması
    const harranHits = searchTrNationalCatalog("Harran", { provinceHint: "TR-63" });
    expect(harranHits.length).toBeGreaterThan(0);
    expect(harranHits[0].provinceCode).toBe("TR-63");
    expect(harranHits[0].elevationM).toBe(373);
    expect(harranHits[0].lat).toBeCloseTo(36.8639, 3);
    expect(harranHits[0].lon).toBeCloseTo(39.0314, 3);

    const karacadagHits = searchTrNationalCatalog("Karacadağ", { provinceHint: "TR-63" });
    expect(karacadagHits[0].provinceCode).toBe("TR-63");
    expect(karacadagHits[0].elevationM).toBeGreaterThanOrEqual(1919);

    const karkamisHits = searchTrNationalCatalog("Karkamış", { provinceHint: "TR-27" });
    expect(karkamisHits[0].provinceCode).toBe("TR-27");
    expect(karkamisHits[0].elevationM).toBe(375);

    const islahiyeHits = searchTrNationalCatalog("İslahiye", { provinceHint: "TR-27" });
    expect(islahiyeHits[0].provinceCode).toBe("TR-27");
    expect(islahiyeHits[0].elevationM).toBe(470);

    const nurdagiHits = searchTrNationalCatalog("Nurdağı", { provinceHint: "TR-27" });
    expect(nurdagiHits[0].provinceCode).toBe("TR-27");
    expect(nurdagiHits[0].elevationM).toBe(491);

    const nemrutHits = searchTrNationalCatalog("Nemrut Dağı", { provinceHint: "TR-02" });
    expect(nemrutHits[0].provinceCode).toBe("TR-02");
    expect(nemrutHits[0].elevationM).toBe(2150);

    // Ayrıca Karacadağ 1919 m bazalt zirvesi ile Harran (373 m, 36.8639, 39.0314) doğrudan çözümlemesi
    expect(
      resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_63, {
        lat: 36.8639,
        lon: 39.0314,
        elevationM: 373
      }).subBasinId
    ).toBe("harran_akcakale_ceylanpinar_plain");
    expect(
      resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_63, {
        lat: 37.7151,
        lon: 39.8293,
        elevationM: 1919
      }).subBasinId
    ).toBe("karacadag_shield_summit");

    // C. Kısmi il sözlüğü (Record<string, Record<string, string>>) ile kilit alt-havza beklentileri + 41 katalog kaydı tam paritesi
    const expectedSubBasinsByProvince: Record<string, Record<string, string>> = {
      "TR-02": {
        "tr-02-adiyaman": "adiyaman_kahta_piedmont",
        "tr-02-kahta": "adiyaman_kahta_piedmont",
        "tr-02-samsat": "ataturk_reservoir_samsat_terrace",
        "tr-02-golbasi": "golbasi_besni_west_corridor",
        "tr-02-besni": "golbasi_besni_west_corridor",
        "tr-02-celikhan": "celikhan_sincik_taurus_slope",
        "tr-02-sincik": "celikhan_sincik_taurus_slope",
        "tr-02-nemrut-dagi": "nemrut_akdag_alpine"
      },
      "TR-27": {
        "tr-27-gaziantep": "gaziantep_central_plateau",
        "tr-27-sahinbey": "gaziantep_central_plateau",
        "tr-27-sehitkamil": "gaziantep_central_plateau",
        "tr-27-oguzeli": "oguzeli_sacir_airport_basin",
        "tr-27-karkamis": "karkamis_nizip_euphrates_valley",
        "tr-27-nizip": "karkamis_nizip_euphrates_valley",
        "tr-27-islahiye": "islahiye_nurdagi_amanos_rift",
        "tr-27-nurdagi": "islahiye_nurdagi_amanos_rift",
        "tr-27-araban": "araban_yavuzeli_plain",
        "tr-27-yavuzeli": "araban_yavuzeli_plain"
      },
      "TR-63": {
        "tr-63-sanliurfa": "sanliurfa_piedmont_steppe",
        "tr-63-harran": "harran_akcakale_ceylanpinar_plain",
        "tr-63-akcakale": "harran_akcakale_ceylanpinar_plain",
        "tr-63-ceylanpinar": "harran_akcakale_ceylanpinar_plain",
        "tr-63-birecik": "bozova_halfeti_euphrates_terrace",
        "tr-63-bozova": "bozova_halfeti_euphrates_terrace",
        "tr-63-halfeti": "bozova_halfeti_euphrates_terrace",
        "tr-63-siverek": "siverek_hilvan_basalt_plateau",
        "tr-63-hilvan": "siverek_hilvan_basalt_plateau",
        "tr-63-karacadag-kayak": "karacadag_shield_summit"
      },
      "TR-79": {
        "tr-79-kilis": "kilis_olive_piedmont_threshold",
        "tr-79-elbeyli": "elbeyli_syrian_steppe_plain",
        "tr-79-musabeyli": "musabeyli_polateli_kartal_ridge",
        "tr-79-polateli": "musabeyli_polateli_kartal_ridge"
      }
    };

    for (const spec of ALL_SPECS) {
      const catalogEntries = getTrCatalogByProvince(spec.provinceCode);
      expect(catalogEntries.length).toBeGreaterThan(0);
      const validBasinIds = new Set(spec.subBasins.map((sb) => sb.id));

      for (const entry of catalogEntries) {
        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(validBasinIds.has(resolved.subBasinId)).toBe(true);

        const expectedBasin = expectedSubBasinsByProvince[spec.provinceCode]?.[entry.id];
        if (expectedBasin) {
          expect(
            resolved.subBasinId,
            `${entry.id} (${entry.name}) yanlış alt-havzaya çözümlendi`
          ).toBe(expectedBasin);
        }

        if (entry.mgmSondurumIstNo !== undefined) {
          const ov = spec.stationOverrides[String(entry.mgmSondurumIstNo)];
          if (ov) {
            expect(
              resolved.subBasinId,
              `${entry.id} (${entry.name}) alt-havzası stationOverrides[${entry.mgmSondurumIstNo}] ile uyuşmuyor`
            ).toBe(ov.subBasinId);
          }
        }
      }
    }
  });
});
