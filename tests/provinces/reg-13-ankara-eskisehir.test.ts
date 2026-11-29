import { describe, expect, it } from "vitest";
import {
  blendKalmanCorrectedScalar,
  type ProvinceScopedLedgerStationPoint,
  trainKalmanMos
} from "../../lib/kalman-mos";
import {
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince,
  type MetarNetworkStation,
  type RawMetarRecord
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import { PROVINCE_CALIBRATION_TR_06 } from "../../lib/provinces/emos-weights/tr-06";
import { PROVINCE_CALIBRATION_TR_26 } from "../../lib/provinces/emos-weights/tr-26";
import { PROVINCE_CALIBRATION_TR_40 } from "../../lib/provinces/emos-weights/tr-40";
import { PROVINCE_CALIBRATION_TR_71 } from "../../lib/provinces/emos-weights/tr-71";
import {
  applyDirectionalBarrierRules,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  integrateProvinceVerticalDeltaC
} from "../../lib/provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import {
  resolveProvinceElevationBandSpecs,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import {
  resolveNationalSynopticRegime,
  runProvinceCustomColumnPhysicsHook
} from "../../lib/provinces/national-synoptic-bridge";
import defaultTr06, {
  PROVINCE_SPEC_TR_06,
  SPEC_TR_06,
  TR_06_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-06";
import defaultTr26, {
  PROVINCE_SPEC_TR_26,
  SPEC_TR_26,
  TR_26_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-26";
import defaultTr40, {
  PROVINCE_SPEC_TR_40,
  SPEC_TR_40,
  TR_40_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-40";
import defaultTr71, {
  PROVINCE_SPEC_TR_71,
  SPEC_TR_71,
  TR_71_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-71";
import type {
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec,
  TrProvinceCode,
  WaterBodySpec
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

function makeTr26HookContext(
  overrides: Partial<ProvinceCustomColumnPhysicsContext>
): ProvinceCustomColumnPhysicsContext {
  return {
    targetLat: 39.7656,
    targetLon: 30.5502,
    targetElevationM: 788,
    subBasinId: "porsuk_frost_fog_basin",
    isCoastal: false,
    localHour: 14,
    month: 4,
    isNight: false,
    temp2mC: 16.0,
    dewPoint2mC: 5.0,
    relHumidityPct: 48,
    wind10mSpeedKmh: 18,
    wind10mDirDeg: 270,
    wind850SpeedKmh: 30,
    wind850DirDeg: 270,
    temp850C: 6.0,
    temp700C: -4.0,
    cloudCoverPct: 30,
    precipMmHr: 0,
    seaOrLakeTempC: null,
    hasSnowpack: false,
    ...overrides
  };
}

describe("Wave 3B / 3C — REG-13 (Kuzeybatı İç Anadolu & Sakarya Mikro-Kanyonu: TR-06, TR-26, TR-40, TR-71)", () => {
  it("Dört ilin ProvinceSpec şeması, 0 sahte DEK (waterBodies=[]), METAR beyaz listesi, 4-bant hipsometrisi ve ADM1 poligon koordinatları %100 tutarlıdır", () => {
    expect(defaultTr06).toBe(PROVINCE_SPEC_TR_06);
    expect(defaultTr26).toBe(PROVINCE_SPEC_TR_26);
    expect(defaultTr40).toBe(PROVINCE_SPEC_TR_40);
    expect(defaultTr71).toBe(PROVINCE_SPEC_TR_71);
    expect(SPEC_TR_06).toBe(PROVINCE_SPEC_TR_06);
    expect(SPEC_TR_26).toBe(PROVINCE_SPEC_TR_26);
    expect(SPEC_TR_40).toBe(PROVINCE_SPEC_TR_40);
    expect(SPEC_TR_71).toBe(PROVINCE_SPEC_TR_71);

    const allSpecs: readonly ProvinceSpec[] = [
      PROVINCE_SPEC_TR_06,
      PROVINCE_SPEC_TR_26,
      PROVINCE_SPEC_TR_40,
      PROVINCE_SPEC_TR_71
    ];

    for (const spec of allSpecs) {
      expect(Object.isFrozen(spec)).toBe(true);
      // Sıfır sahte deniz etkisi DEK!
      expect(spec.waterBodies).toEqual([]);
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);

      // Kara içi illerde curatedSubLocations role="coast" ve stencil9Points role="marine_upwind" YASAKTIR
      expect(spec.curatedSubLocations.some((c) => c.role === "coast")).toBe(false);
      expect(spec.stencil9Points.some((p) => p.role === "marine_upwind")).toBe(false);

      // lib/metar-verify.ts ile birebir ICAO whitelist uyumu
      expect(spec.icaoWhitelist).toEqual(
        getAllowedTurkeyIcaosForProvince(spec.provinceCode)
      );

      // Klimatoloji ve 9-nokta şablonu bütünlüğü
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toEqual(
        TR81_CLIMATOLOGY_1991_2020[spec.provinceCode].tmaxC
      );
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(
        TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands
      );
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.stencil9Points.some((p) => p.role === "target")).toBe(true);

      // ADM1 poligon üyeliği: merkez, alt lokasyonlar ve 9-nokta şablonu kendi il sınırları içinde kalır
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      for (const loc of spec.curatedSubLocations) {
        const locRes = resolveProvinceCode({ lat: loc.lat, lon: loc.lon });
        expect(locRes.provinceCode).toBe(spec.provinceCode);
      }

      for (const sp of spec.stencil9Points) {
        const spRes = resolveProvinceCode({ lat: sp.lat, lon: sp.lon });
        expect(spRes.provinceCode).toBe(spec.provinceCode);
      }

      // Hipsometrik düğümler ve 4-bant monotonluğu
      const [k0, k1, k2, k3] = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(k0).toBeLessThan(k1);
      expect(k1).toBeLessThan(k2);
      expect(k2).toBeLessThan(k3);
      expect(k3).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);

      const resolvedBands = resolveProvinceElevationBandSpecs({
        provinceCode: spec.provinceCode,
        referenceElevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(resolvedBands).toHaveLength(4);
      expect(resolvedBands[0].elevationM).toBeLessThan(resolvedBands[1].elevationM);
      expect(resolvedBands[1].elevationM).toBeLessThan(resolvedBands[2].elevationM);
      expect(resolvedBands[2].elevationM).toBeLessThan(resolvedBands[3].elevationM);

      // Bariyer kuplaj matrisi [0, 1] ve köşegen = 1.0 kontrolü
      const basinIds = spec.subBasins.map((b) => b.id);
      for (const bA of basinIds) {
        expect(spec.barrierCouplingMatrix[bA]?.[bA]).toBe(1.0);
        for (const bB of basinIds) {
          const w = spec.barrierCouplingMatrix[bA]?.[bB];
          expect(typeof w).toBe("number");
          expect(w).toBeGreaterThanOrEqual(0);
          expect(w).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("TR-06 Ankara — Esenboğa (LTAC, 949 m kırsal ayaz çanağı) vs Ankara Merkez (17130 Kalaba, 891 m Kentsel Isı Adası) ayrımını, İncek–Elmadağ kar basamağını ve Kızılcahamam kuzey geçişini doğrular", () => {
    expect(PROVINCE_SPEC_TR_06.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_06.primaryCenter.wmoId).toBe("17130");
    expect(PROVINCE_SPEC_TR_06.primaryCenter.demVerifiedElevationM).toBe(891);
    expect(PROVINCE_SPEC_TR_06.primaryCenter.urbanFraction).toBe(0.85);
    expect(PROVINCE_SPEC_TR_06.icaoWhitelist).toEqual(["LTAC", "LTAB", "LTAD"]);
    expect(isIcaoAllowedForProvince("LTAC", "TR-06")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAB", "TR-06")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAD", "TR-06")).toBe(true);
    expect(isIcaoAllowedForProvince("LTBY", "TR-06")).toBe(false);
    expect(PROVINCE_CALIBRATION_TR_06.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_CALIBRATION_TR_06.wmoStationId).toBe("17130");

    const ltacOverride = PROVINCE_SPEC_TR_06.stationOverrides.LTAC;
    expect(ltacOverride.demElevationM).toBe(949);
    expect(ltacOverride.subBasinId).toBe("cubuk_esenboga_frost_basin");
    expect(ltacOverride.excludeFromCenterHeadline).toBe(true);
    expect(ltacOverride.coldPoolSusceptibility).toBe(0.88);
    expect(ltacOverride.urbanFraction).toBeLessThanOrEqual(0.08);
    expect(TR_06_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual(["LTAC"]);

    // 1) Açık ve sakin kış gecesinde LTAC (-9.5°C) merkezden (17130: -3.0°C) 6.5°C daha soğuk düşer:
    //    Ankara Merkez çözümü 17130 kentsel ısı adasını korur, LTAC tek başına kaldığında dahi Oke UHI unbias devreye girer!
    const clearCalmNightDrivers = {
      localHour: 4,
      month: 1,
      isNight: true,
      cloudCoverPct: 5,
      wind10mSpeedKmh: 4,
      wind850SpeedKmh: 10
    };

    const centerWithBoth = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_06,
      target: {
        lat: PROVINCE_SPEC_TR_06.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_06.primaryCenter.lon,
        elevationM: 891,
        subBasinId: "ankara_urban_bowl",
        urbanFraction: 0.85
      },
      stations: [
        {
          stationId: 17130,
          provinceCode: "TR-06",
          name: "Ankara Bölge Kalaba",
          lat: 39.9727,
          lon: 32.8637,
          elevationM: 891,
          tempC: -3.0,
          subBasinId: "ankara_urban_bowl",
          urbanFraction: 0.85,
          coldPoolSusceptibility: 0.36
        },
        {
          stationId: "LTAC",
          icaoId: "LTAC",
          provinceCode: "TR-06",
          name: "Esenboğa Havalimanı",
          lat: 40.1281,
          lon: 32.995,
          elevationM: 949,
          tempC: -9.5,
          subBasinId: "cubuk_esenboga_frost_basin",
          urbanFraction: 0.04,
          coldPoolSusceptibility: 0.88,
          excludeFromCenterHeadline: true
        }
      ],
      drivers: clearCalmNightDrivers
    });

    expect(centerWithBoth).not.toBeNull();
    expect(centerWithBoth!.tempC).toBeGreaterThan(-3.5);
    expect(centerWithBoth!.tempC).toBeLessThan(-2.5);

    const centerFromLtacOnly = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_06,
      target: {
        lat: PROVINCE_SPEC_TR_06.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_06.primaryCenter.lon,
        elevationM: 891,
        subBasinId: "ankara_urban_bowl",
        urbanFraction: 0.85
      },
      stations: [
        {
          stationId: "LTAC",
          icaoId: "LTAC",
          provinceCode: "TR-06",
          name: "Esenboğa Havalimanı",
          lat: 40.1281,
          lon: 32.995,
          elevationM: 949,
          tempC: -9.5,
          subBasinId: "cubuk_esenboga_frost_basin",
          urbanFraction: 0.04,
          coldPoolSusceptibility: 0.88,
          excludeFromCenterHeadline: true
        }
      ],
      drivers: clearCalmNightDrivers
    });
    expect(centerFromLtacOnly).not.toBeNull();
    expect(centerFromLtacOnly!.contributions[0].usedColdBasinUnbias).toBe(true);
    expect(centerFromLtacOnly!.tempC).toBeGreaterThan(-6.5);

    // 2) Kalman MOS eğitiminde coldBasinAirportIcaos koruması kırsal Çubuk ayazını Ankara Merkez'e bulaştırmaz
    const baseMs = Date.parse("2026-01-14T18:00:00Z");
    const hours = 14;
    const utcTimeIndex = new Map<string, number>();
    const ankaraLedger: ProvinceScopedLedgerStationPoint[] = [];
    for (let h = 0; h < hours; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      ankaraLedger.push({
        stationId: "ANK_17130",
        stationProvinceCode: "TR-06",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 39.9727,
        lon: 32.8637,
        elevationM: 891,
        tempC: -3.0,
        dewPointC: -6.0,
        pressureMslHpa: 1024,
        windSpeedKmh: 4,
        windDirDeg: 40,
        precipMmHr: 0,
        hasPrecip: false
      });
    }

    const ltacHistory: RawMetarRecord[] = Array.from({ length: hours }, (_, h) => ({
      icaoId: "LTAC",
      lat: 40.1281,
      lon: 32.995,
      elev: 949,
      obsTime: Math.floor((baseMs + h * 3600_000) / 1000),
      temp: -9.5,
      dewp: -11.0,
      wspd: 2,
      altim: 1025
    }));
    const ltacNet: MetarNetworkStation[] = [
      {
        station: {
          icaoId: "LTAC",
          stationName: "Ankara Esenboga",
          distanceKm: 21,
          elevationM: 949,
          obsTimeIso: new Date(baseMs + (hours - 1) * 3600_000).toISOString(),
          ageMinutes: 10,
          rawOb: "METAR LTAC",
          tempC: -9.5,
          dewPointC: -11.0,
          windSpeedKmh: 3.7,
          windGustKmh: null,
          windDirectionDeg: 30,
          qnhHpa: 1025,
          visibilityKm: 10,
          wxString: null
        },
        history: ltacHistory
      }
    ];

    const ankaraMos = trainKalmanMos({
      network: ltacNet,
      cityElevationM: 891,
      cityLat: 39.9727,
      cityLon: 32.8637,
      envLapseRateCPerM: -0.0045,
      modelHourlyUtc: {
        temperature_2m_ecmwf_ifs: Array(hours).fill(-3.0),
        temperature_2m_icon_seamless: Array(hours).fill(-3.0),
        temperature_2m_gfs_seamless: Array(hours).fill(-3.0)
      },
      utcTimeIndex,
      nowUtcMs: baseMs + (hours - 1) * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: ankaraLedger,
      provinceCode: "TR-06",
      kalmanTempBiasCapC: PROVINCE_SPEC_TR_06.qcAndMosBounds.kalmanTempBiasCapC,
      coldBasinAirportIcaos: SPEC_TR_06.urbanHeatIsland?.coldBasinAirportIcaos
    });
    expect(Math.abs(ankaraMos.biases.ecmwfIfs.tempKalmanBiasC)).toBeLessThan(0.35);

    // 3) İncek–Gölbaşı (1115 m) ve Elmadağ (1750 m) cephesel yağış anında Ankara Merkez'den (891 m, +1.8°C) soğuktur (ilk kar tutan kuşak!)
    const frontalSnowProfile = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_06,
      stations: [
        {
          stationId: 17130,
          provinceCode: "TR-06",
          lat: 39.9727,
          lon: 32.8637,
          elevationM: 891,
          tempC: 1.8,
          relHumidityPct: 92,
          isPrecipitating: true
        },
        {
          stationId: 17134,
          provinceCode: "TR-06",
          lat: 39.8032,
          lon: 32.8434,
          elevationM: 1115,
          tempC: 0.2,
          relHumidityPct: 96,
          isPrecipitating: true
        },
        {
          stationId: 20506,
          provinceCode: "TR-06",
          lat: 39.7981,
          lon: 32.9706,
          elevationM: 1750,
          tempC: -4.1,
          relHumidityPct: 98,
          isPrecipitating: true
        }
      ],
      cloudCoverPct: 100,
      isNight: false,
      wind850DirDeg: 215,
      wind850SpeedKmh: 36
    });
    const incekTempC =
      1.8 + integrateProvinceVerticalDeltaC(891, 1115, frontalSnowProfile);
    const elmadagTempC =
      1.8 + integrateProvinceVerticalDeltaC(891, 1750, frontalSnowProfile);
    expect(incekTempC).toBeLessThan(0.6);
    expect(elmadagTempC).toBeLessThan(-3.2);

    // 4) Kuzeyli (355°, 38 km/s) Karadeniz akışında Kızılcahamam–Çamlıdere orografik yükselme alırken Polatlı bozkırı yağış gölgesinde kalır
    const northerlyDrivers = {
      localHour: 13,
      month: 12,
      isNight: false,
      cloudCoverPct: 90,
      wind850DirDeg: 355,
      wind850SpeedKmh: 38
    };
    const kizilcahamamTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_06, {
      lat: 40.4729,
      lon: 32.6441,
      elevationM: 1033,
      subBasinId: "kizilcahamam_camlidere_north",
      zone: "mountain_slope"
    });
    const polatliTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_06, {
      lat: 39.5834,
      lon: 32.1624,
      elevationM: 886,
      subBasinId: "polatli_beypazari_steppe"
    });

    const kizilcahamamBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_06,
      target: kizilcahamamTarget,
      drivers: northerlyDrivers
    });
    const polatliBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_06,
      target: polatliTarget,
      drivers: northerlyDrivers
    });

    expect(kizilcahamamBarrier.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(kizilcahamamBarrier.precipMultiplier).toBeGreaterThan(1.15);
    expect(polatliBarrier.activeRegime).toBe("RAIN_SHADOW");
    expect(polatliBarrier.precipMultiplier).toBeLessThan(0.9);
  });

  it("TR-26 Eskişehir — Porsuk Ovası (~788 m) donan sis stratus kilidini, <-22°C kar-albedo ayazını ve Sarıcakaya (~220 m Orta Sakarya mikro-Akdeniz vadisi) tam yalıtımını doğrular", () => {
    expect(PROVINCE_SPEC_TR_26.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_26.primaryCenter.wmoId).toBe("17124");
    expect(PROVINCE_SPEC_TR_26.primaryCenter.demVerifiedElevationM).toBe(788);
    expect(PROVINCE_SPEC_TR_26.icaoWhitelist).toEqual(["LTBY", "LTBI"]);
    expect(isIcaoAllowedForProvince("LTBY", "TR-26")).toBe(true);
    expect(isIcaoAllowedForProvince("LTBI", "TR-26")).toBe(true);
    expect(isIcaoAllowedForProvince("LTBZ", "TR-26")).toBe(false);
    expect(PROVINCE_CALIBRATION_TR_26.wmoStationId).toBe("17124");

    // 1) Porsuk donan sis kilidi & kar örtüsü albedo geri beslemesi
    expect(PROVINCE_SPEC_TR_26.inversionAndWedgeSpec.persistentStratusLock.enabled).toBe(true);
    expect(
      PROVINCE_SPEC_TR_26.inversionAndWedgeSpec.persistentStratusLock.daytimeSolarDampingFactor
    ).toBeLessThanOrEqual(0.55);
    expect(
      PROVINCE_SPEC_TR_26.inversionAndWedgeSpec.snowAlbedoFeedback.maxExtraRadiativeCoolingC
    ).toBeGreaterThanOrEqual(7.0);
    expect(PROVINCE_SPEC_TR_26.qcAndMosBounds.kalmanTempBiasCapC).toBe(6.5);

    const porsukSnowInversion = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_26,
      stations: [
        {
          stationId: 17124,
          provinceCode: "TR-26",
          lat: 39.7833,
          lon: 30.5667,
          elevationM: 785,
          tempC: -23.4,
          snowDepthCm: 14,
          windSpeedKmh: 3,
          subBasinId: "porsuk_frost_fog_basin"
        },
        {
          stationId: 18092,
          provinceCode: "TR-26",
          lat: 39.8733,
          lon: 31.4889,
          elevationM: 1388,
          tempC: -15.8,
          snowDepthCm: 28,
          windSpeedKmh: 7,
          subBasinId: "sundiken_turkmen_ridges"
        }
      ],
      cloudCoverPct: 10,
      isNight: true,
      hasSnowpack: true,
      wind10mSpeedKmh: 3
    });
    expect(porsukSnowInversion.snowpackAmplified).toBe(true);
    expect(porsukSnowInversion.boundaryLayerState).toBe("STRONG_INVERSION");
    expect(porsukSnowInversion.lowerPoolLapseCPerKm).toBeGreaterThan(5.5);
    expect(porsukSnowInversion.inversionStrengthC).toBeGreaterThan(3.0);

    // 2) Sarıcakaya–Mihalgazi (~220 m, "Eskişehir'in Akdeniz'i") Sündiken Dağları (1826 m) arkasında Porsuk Ovası'ndan ayrıktır!
    const coupPorsukToSaricakaya =
      PROVINCE_SPEC_TR_26.barrierCouplingMatrix.porsuk_frost_fog_basin
        .saricakaya_sakarya_microvalley;
    expect(coupPorsukToSaricakaya).toBe(TR_26_BESPOKE_MODIFIERS.saricakayaPorsukMaxCoupling);
    expect(coupPorsukToSaricakaya).toBeLessThanOrEqual(0.08);
    expect(PROVINCE_SPEC_TR_26.stationOverrides["18091"].demElevationM).toBe(220);
    expect(PROVINCE_SPEC_TR_26.stationOverrides["18091"].excludeFromCenterHeadline).toBe(true);

    const freezingFogDrivers = {
      localHour: 9,
      month: 1,
      isNight: false,
      cloudCoverPct: 95,
      wind10mSpeedKmh: 4,
      hasSnowpack: true
    };
    const stationsWithWarmSaricakaya = [
      {
        stationId: 17126,
        provinceCode: "TR-26" as const,
        name: "Eskişehir Bölge Porsuk",
        lat: 39.7656,
        lon: 30.5502,
        elevationM: 788,
        tempC: -7.2,
        relHumidityPct: 98,
        subBasinId: "porsuk_frost_fog_basin"
      },
      {
        stationId: 18091,
        provinceCode: "TR-26" as const,
        name: "Sarıcakaya (Orta Sakarya 220 m)",
        lat: 40.0422,
        lon: 30.6136,
        elevationM: 220,
        tempC: 9.8,
        relHumidityPct: 68,
        subBasinId: "saricakaya_sakarya_microvalley"
      }
    ];

    const porsukSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_26,
      target: {
        lat: 39.7661,
        lon: 30.9556, // Alpu (Porsuk doğu tabanı, merkezden ~35 km doğuda)
        elevationM: 771,
        subBasinId: "porsuk_frost_fog_basin"
      },
      stations: stationsWithWarmSaricakaya,
      drivers: freezingFogDrivers
    });
    const saricakayaSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_26,
      target: {
        lat: 40.0422,
        lon: 30.6136,
        elevationM: 220,
        subBasinId: "saricakaya_sakarya_microvalley"
      },
      stations: stationsWithWarmSaricakaya,
      drivers: freezingFogDrivers
    });

    expect(porsukSurface).not.toBeNull();
    expect(saricakayaSurface).not.toBeNull();
    // Porsuk tabanı dondurucu (-6.5°C altı) kalırken Sarıcakaya +9.5°C mikro-ılımanlığını korur!
    expect(porsukSurface!.tempC).toBeLessThan(-6.2);
    expect(saricakayaSurface!.tempC).toBeGreaterThan(9.2);
    expect(saricakayaSurface!.tempC - porsukSurface!.tempC).toBeGreaterThan(15.5);

    // 3) Porsuk kar çanağında -23.5°C ölçülürken 8 NWP modeli -17.3°C verdiğinde kalmanTempBiasCapC=6.5 tam düzeltme yapar
    const baseMs = Date.parse("2026-01-20T00:00:00Z");
    const hours = 36;
    const utcTimeIndex = new Map<string, number>();
    const porsukLedger: ProvinceScopedLedgerStationPoint[] = [];
    for (let h = 0; h < hours; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      porsukLedger.push({
        stationId: "ESK_17124",
        stationProvinceCode: "TR-26",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 39.7656,
        lon: 30.5502,
        elevationM: 788,
        tempC: -23.5,
        dewPointC: -25.0,
        pressureMslHpa: 1031,
        windSpeedKmh: 3,
        windDirDeg: 70,
        precipMmHr: 0,
        hasPrecip: false
      });
    }

    const eskMos = trainKalmanMos({
      network: [],
      cityElevationM: 788,
      cityLat: 39.7656,
      cityLon: 30.5502,
      envLapseRateCPerM: 0.003,
      modelHourlyUtc: {
        temperature_2m_ecmwf_ifs: Array(hours).fill(-17.3),
        temperature_2m_ecmwf_aifs025_single: Array(hours).fill(-17.3),
        temperature_2m_icon_seamless: Array(hours).fill(-17.3),
        temperature_2m_ukmo_seamless: Array(hours).fill(-17.3),
        temperature_2m_meteofrance_seamless: Array(hours).fill(-17.3),
        temperature_2m_gfs_seamless: Array(hours).fill(-17.3),
        temperature_2m_gem_seamless: Array(hours).fill(-17.3),
        temperature_2m_jma_seamless: Array(hours).fill(-17.3),
        temperature_850hPa_ecmwf_ifs: Array(hours).fill(-11.0)
      },
      utcTimeIndex,
      nowUtcMs: baseMs + (hours - 1) * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: porsukLedger,
      provinceCode: "TR-26",
      kalmanTempBiasCapC: PROVINCE_SPEC_TR_26.qcAndMosBounds.kalmanTempBiasCapC
    });
    const correctedPorsukTemp = blendKalmanCorrectedScalar({
      snapshot: makeUniformSnapshot(-17.3),
      mos: eskMos,
      param: "temperature",
      leadHour: 2,
      localHour: 5,
      fallback: -17.3,
      targetSynopticContext: { temp850C: -11.0 }
    });
    expect(correctedPorsukTemp).toBeLessThan(-22.5);
  });

  it("TR-40 Kırşehir & TR-71 Kırıkkale — Kırşehir (WMO 17160, ters-V kuru mikroburst) ve Kırıkkale (TIER_B_DONOR_KALMAN, sıfır Ankara LTAC sızıntısı, Delice 680 m – Kırıkkale 751 m – Keskin 1120 m 3-katman rölyefi) kurallarını doğrular", () => {
    // 1) TR-40 Kırşehir: TIER_A_WMO, WMO 17160 (~1007 m), icaoWhitelist=[], yüksek yaz öğleden sonra ters-V kuru mikroburst
    expect(PROVINCE_SPEC_TR_40.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_40.primaryCenter.wmoId).toBe("17160");
    expect(PROVINCE_SPEC_TR_40.primaryCenter.demVerifiedElevationM).toBe(1007);
    expect(PROVINCE_SPEC_TR_40.icaoWhitelist).toEqual([]);
    expect(isIcaoAllowedForProvince("LTAZ", "TR-40")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAC", "TR-40")).toBe(false);
    expect(PROVINCE_CALIBRATION_TR_40.wmoStationId).toBe("17160");
    expect(
      PROVINCE_SPEC_TR_40.aridAndSevereDrivers.invertedVDryMicroburstSusceptibility
    ).toBe(TR_40_BESPOKE_MODIFIERS.invertedVDryMicroburstSusceptibility);
    expect(
      PROVINCE_SPEC_TR_40.aridAndSevereDrivers.invertedVDryMicroburstSusceptibility
    ).toBeGreaterThanOrEqual(0.72);
    expect(PROVINCE_SPEC_TR_40.inversionAndWedgeSpec.topographicEnclosureIndex).toBeGreaterThan(
      0.75
    );

    // 2) TR-71 Kırıkkale: TIER_B_DONOR_KALMAN, icaoWhitelist=[] — Ankara LTAC sızıntısı KESİNLİKLE YASAK!
    expect(PROVINCE_SPEC_TR_71.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_71.primaryCenter.wmoId).toBeUndefined();
    expect(PROVINCE_SPEC_TR_71.primaryCenter.demVerifiedElevationM).toBe(751);
    expect(PROVINCE_SPEC_TR_71.icaoWhitelist).toEqual([]);
    expect(TR_71_BESPOKE_MODIFIERS.ankaraLtacLeakageBlocked).toBe(true);
    expect(isIcaoAllowedForProvince("LTAC", "TR-71")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAB", "TR-71")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAD", "TR-71")).toBe(false);

    // EMOS donör paketi: sıfır kesişim sızıntısı (`intercept: 0`, `maxResidualShiftC: 0`) ve Ankara + Kırşehir + Çankırı ağırlık aktarımı
    expect(PROVINCE_CALIBRATION_TR_71.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_CALIBRATION_TR_71.wmoStationId).toBeNull();
    expect(PROVINCE_CALIBRATION_TR_71.donorProvinces).toEqual(["TR-06", "TR-40", "TR-18"]);
    expect(PROVINCE_CALIBRATION_TR_71.slices.DJF.short_0_72h.intercept).toBe(0);
    expect(PROVINCE_CALIBRATION_TR_71.slices.DJF.short_0_72h.maxResidualShiftC).toBe(0);

    // 3) Kırıkkale Cressman yüzey çözücüsü sınır ötesi Ankara LTAC / Elmadağ istasyonlarını %100 reddeder
    //    ve Delice (680 m) > Kırıkkale/Yahşihan (720–751 m) > Keskin (1120 m) 3-katmanlı termal gradyanı korur!
    const summerAfternoonDrivers = {
      localHour: 15,
      month: 7,
      isNight: false,
      cloudCoverPct: 15,
      wind10mDirDeg: 200,
      wind10mSpeedKmh: 16
    };

    const kirikkaleMixedStations = [
      {
        stationId: 18081,
        provinceCode: "TR-71" as const,
        name: "Delice Tuzlu Vadi",
        lat: 39.9406,
        lon: 34.0328,
        elevationM: 680,
        tempC: 35.6,
        subBasinId: "delice_low_saline_valley"
      },
      {
        stationId: 17135,
        provinceCode: "TR-71" as const,
        name: "Kırıkkale Merkez",
        lat: 39.8433,
        lon: 33.5181,
        elevationM: 751,
        tempC: 34.4,
        subBasinId: "kizilirmak_yahsihan_trough"
      },
      {
        stationId: 17730,
        provinceCode: "TR-71" as const,
        name: "Keskin Yüksek Platosu",
        lat: 39.6682,
        lon: 33.6118,
        elevationM: 1120,
        tempC: 31.2,
        subBasinId: "keskin_celebi_high_plateau"
      },
      {
        stationId: "LTAC",
        icaoId: "LTAC",
        provinceCode: "TR-06" as const,
        name: "Ankara Esenboğa Sızıntı Testi",
        lat: 40.1281,
        lon: 32.995,
        elevationM: 949,
        tempC: 24.0,
        subBasinId: "cubuk_esenboga_frost_basin"
      }
    ];

    const deliceSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_71,
      target: {
        lat: 39.9406,
        lon: 34.0328,
        elevationM: 680,
        subBasinId: "delice_low_saline_valley"
      },
      stations: kirikkaleMixedStations,
      drivers: summerAfternoonDrivers
    });
    const kirikkaleCenterSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_71,
      target: {
        lat: 39.8433,
        lon: 33.5181,
        elevationM: 751,
        subBasinId: "kizilirmak_yahsihan_trough"
      },
      stations: kirikkaleMixedStations,
      drivers: summerAfternoonDrivers
    });
    const keskinSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_71,
      target: {
        lat: 39.6682,
        lon: 33.6118,
        elevationM: 1120,
        subBasinId: "keskin_celebi_high_plateau"
      },
      stations: kirikkaleMixedStations,
      drivers: summerAfternoonDrivers
    });

    expect(kirikkaleCenterSurface).not.toBeNull();
    expect(kirikkaleCenterSurface!.rejectedCrossBorderCount).toBe(1);
    expect(kirikkaleCenterSurface!.acceptedStationCount).toBe(3);
    expect(
      kirikkaleCenterSurface!.contributions.some((c) => c.stationId === "LTAC")
    ).toBe(false);

    expect(deliceSurface!.tempC).toBeGreaterThan(kirikkaleCenterSurface!.tempC);
    expect(kirikkaleCenterSurface!.tempC).toBeGreaterThan(keskinSurface!.tempC + 2.2);

    // 4) Kalman MOS defter süzgeci de TR-71 içinde TR-06 Ankara istasyon sızıntısını %100 engeller
    const baseMs = Date.parse("2026-11-28T00:00:00Z");
    const utcTimeIndex = new Map<string, number>();
    const ledger: ProvinceScopedLedgerStationPoint[] = [];
    for (let h = 0; h < 10; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      ledger.push({
        stationId: "KKL_17135",
        stationProvinceCode: "TR-71",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 39.8433,
        lon: 33.5181,
        elevationM: 751,
        tempC: 6.4,
        dewPointC: 2.0,
        pressureMslHpa: 1019,
        windSpeedKmh: 8,
        windDirDeg: 195,
        precipMmHr: 0,
        hasPrecip: false
      });
      ledger.push({
        stationId: "ANK_LTAC_LEAK",
        stationProvinceCode: "TR-06",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 40.1281,
        lon: 32.995,
        elevationM: 949,
        tempC: -4.5,
        dewPointC: -6.0,
        pressureMslHpa: 1021,
        windSpeedKmh: 3,
        windDirDeg: 30,
        precipMmHr: 0,
        hasPrecip: false
      });
    }

    const kklMos = trainKalmanMos({
      network: [],
      cityElevationM: 751,
      cityLat: 39.8433,
      cityLon: 33.5181,
      envLapseRateCPerM: -0.0055,
      modelHourlyUtc: {
        temperature_2m_ecmwf_ifs: Array(10).fill(5.0),
        temperature_2m_icon_seamless: Array(10).fill(5.0)
      },
      utcTimeIndex,
      nowUtcMs: baseMs + 9 * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: ledger,
      provinceCode: "TR-71",
      kalmanTempBiasCapC: PROVINCE_SPEC_TR_71.qcAndMosBounds.kalmanTempBiasCapC
    });
    expect(kklMos.summary.stationIds).toEqual(["KKL_17135"]);
    expect(kklMos.summary.stationIds).not.toContain("ANK_LTAC_LEAK");
    expect(kklMos.biases.ecmwfIfs.tempKalmanBiasC).toBeLessThan(0);
  });

  it("Dalga 3C (a) — TR-26 12. Özel Kolon Fiziği Kancası (customColumnPhysicsHook) ve AUD02-DEF-01 Sarıcakaya +49.5 °C rekor kabulünü doğrular", () => {
    // 1) AUD02-DEF-01: Sarıcakaya (18091, 220 m, +49.5 °C Türkiye rekoru) ve Mihalgazi (19372, 236 m) kesilmez!
    expect(SPEC_TR_26.qcAndMosBounds.maxPlausibleTempC).toBe(50.5);
    expect(SPEC_TR_26.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(50);
    expect(typeof SPEC_TR_26.customColumnPhysicsHook).toBe("function");

    const recordHeatSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_26,
      target: {
        lat: 40.0422,
        lon: 30.6136,
        elevationM: 220,
        subBasinId: "saricakaya_sakarya_microvalley"
      },
      stations: [
        {
          stationId: 18091,
          provinceCode: "TR-26",
          name: "Sarıcakaya (MGM 18091)",
          lat: 40.0422,
          lon: 30.6136,
          elevationM: 220,
          tempC: 49.5,
          relHumidityPct: 14,
          subBasinId: "saricakaya_sakarya_microvalley"
        },
        {
          stationId: 19372,
          provinceCode: "TR-26",
          name: "Mihalgazi (MGM 19372)",
          lat: 40.0263,
          lon: 30.5771,
          elevationM: 236,
          tempC: 48.4,
          relHumidityPct: 16,
          subBasinId: "saricakaya_sakarya_microvalley"
        },
        {
          stationId: 17126,
          provinceCode: "TR-26",
          name: "Eskişehir Bölge Odunpazarı",
          lat: 39.7656,
          lon: 30.5502,
          elevationM: 788,
          tempC: 40.2,
          relHumidityPct: 22,
          subBasinId: "porsuk_frost_fog_basin"
        }
      ],
      drivers: {
        localHour: 15,
        month: 8,
        isNight: false,
        cloudCoverPct: 5,
        wind10mDirDeg: 195,
        wind10mSpeedKmh: 18,
        wind850DirDeg: 205,
        wind850SpeedKmh: 32
      }
    });

    expect(recordHeatSurface).not.toBeNull();
    expect(recordHeatSurface!.acceptedStationCount).toBe(3);
    expect(recordHeatSurface!.tempC).toBeGreaterThan(49.0);
    expect(recordHeatSurface!.tempC).toBeLessThanOrEqual(50.5);

    // 2) Orta Sakarya Derin Mikro-Akdeniz Kanyonu (Sarıcakaya 220 m): yaz öğleden sonra adyabatik süper-ısınma
    const saricakayaSummerHook = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_26,
      makeTr26HookContext({
        targetLat: 40.0422,
        targetLon: 30.6136,
        targetElevationM: 220,
        subBasinId: "saricakaya_sakarya_microvalley",
        localHour: 15,
        month: 8,
        isNight: false,
        temp2mC: 43.0,
        dewPoint2mC: 12.0,
        relHumidityPct: 18,
        cloudCoverPct: 8,
        wind10mDirDeg: 195,
        wind10mSpeedKmh: 16,
        wind850DirDeg: 205,
        wind850SpeedKmh: 28,
        temp850C: 27.5
      })
    );
    expect(saricakayaSummerHook.hookApplied).toBe(true);
    expect(saricakayaSummerHook.regimeTag).toBe("SAKARYA_SARICAKAYA_MICRO_MED");
    expect(saricakayaSummerHook.tempDeltaC).toBeGreaterThan(2.5);
    expect(saricakayaSummerHook.dewPointDeltaC).toBeLessThan(0);
    expect(saricakayaSummerHook.rhDeltaPct).toBeLessThan(-10);
    expect(saricakayaSummerHook.snowLineDeltaM).toBeGreaterThanOrEqual(240);

    // 3) Kışın Sündiken Dağları kuzey kalkanı altında Mihalgazi (236 m): ılıman yağmur & yükseltilmiş kar sınırı
    const mihalgaziWinterHook = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_26,
      makeTr26HookContext({
        targetLat: 40.0263,
        targetLon: 30.5771,
        targetElevationM: 236,
        subBasinId: "saricakaya_sakarya_microvalley",
        localHour: 11,
        month: 1,
        isNight: false,
        temp2mC: 4.2,
        dewPoint2mC: 2.1,
        relHumidityPct: 86,
        cloudCoverPct: 92,
        precipMmHr: 1.4,
        wind10mDirDeg: 15,
        wind10mSpeedKmh: 12,
        wind850DirDeg: 5,
        wind850SpeedKmh: 34,
        temp850C: -3.5
      })
    );
    expect(mihalgaziWinterHook.hookApplied).toBe(true);
    expect(mihalgaziWinterHook.regimeTag).toBe("SAKARYA_SARICAKAYA_MICRO_MED");
    expect(mihalgaziWinterHook.tempDeltaC).toBeGreaterThan(2.0);
    expect(mihalgaziWinterHook.snowLineDeltaM).toBeGreaterThanOrEqual(250);

    // 4) Porsuk–Alpu–Çifteler kapalı ayaz ovası: kar örtülü kış gecesi radyatif çöküş & gündüz stratus kilidi
    const porsukNightFrostHook = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_26,
      makeTr26HookContext({
        targetLat: 39.7661,
        targetLon: 30.9556,
        targetElevationM: 771,
        subBasinId: "porsuk_frost_fog_basin",
        localHour: 5,
        month: 1,
        isNight: true,
        temp2mC: -14.0,
        dewPoint2mC: -15.5,
        relHumidityPct: 88,
        cloudCoverPct: 10,
        wind10mSpeedKmh: 3,
        wind850SpeedKmh: 12,
        hasSnowpack: true
      })
    );
    expect(porsukNightFrostHook.hookApplied).toBe(true);
    expect(porsukNightFrostHook.regimeTag).toBe("PORSUK_BASIN_FROST_LOCK");
    expect(porsukNightFrostHook.tempDeltaC).toBeLessThan(-3.0);
    expect(porsukNightFrostHook.rhDeltaPct).toBeGreaterThan(10);
    expect(porsukNightFrostHook.windSpeedMultiplier).toBeLessThan(1.0);

    const ciftelerStratusDayHook = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_26,
      makeTr26HookContext({
        targetLat: 39.3831,
        targetLon: 31.0392,
        targetElevationM: 875,
        subBasinId: "cifteler_sivrihisar_steppe",
        localHour: 13,
        month: 1,
        isNight: false,
        temp2mC: -1.5,
        dewPoint2mC: -2.2,
        relHumidityPct: 94,
        cloudCoverPct: 96,
        wind10mSpeedKmh: 5,
        wind850SpeedKmh: 14,
        hasSnowpack: true
      })
    );
    expect(ciftelerStratusDayHook.hookApplied).toBe(true);
    expect(ciftelerStratusDayHook.regimeTag).toBe("PORSUK_BASIN_FROST_LOCK");
    expect(ciftelerStratusDayHook.tempDeltaC).toBeLessThan(-1.2);

    // 5) Sündiken / Mihalıççık (1388 m) & Türkmenbaba (1720 m) yüksek orografik kar kuşağı
    const sundikenSnowHook = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_26,
      makeTr26HookContext({
        targetLat: 39.8733,
        targetLon: 31.4889,
        targetElevationM: 1388,
        subBasinId: "sundiken_turkmen_ridges",
        localHour: 10,
        month: 12,
        isNight: false,
        temp2mC: 0.4,
        dewPoint2mC: -0.6,
        relHumidityPct: 93,
        cloudCoverPct: 98,
        precipMmHr: 1.8,
        wind10mDirDeg: 350,
        wind10mSpeedKmh: 22,
        wind850DirDeg: 355,
        wind850SpeedKmh: 42,
        temp850C: -3.2
      })
    );
    expect(sundikenSnowHook.hookApplied).toBe(true);
    expect(sundikenSnowHook.regimeTag).toBe("SUNDIKEN_TURKMEN_OROGRAPHIC_SNOW");
    expect(sundikenSnowHook.tempDeltaC).toBeLessThan(-1.1);
    expect(sundikenSnowHook.precipMultiplier).toBeGreaterThan(1.2);
    expect(sundikenSnowHook.snowLineDeltaM).toBeLessThanOrEqual(-160);

    // 6) Nötr sonbahar rüzgarlı öğleden sonrasında gereksiz sapma uygulanmaz (identity)
    const neutralSteppeHook = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_26,
      makeTr26HookContext({
        targetLat: 39.4455,
        targetLon: 31.5278,
        targetElevationM: 1065,
        subBasinId: "cifteler_sivrihisar_steppe",
        localHour: 14,
        month: 9,
        isNight: false,
        temp2mC: 22.0,
        cloudCoverPct: 25,
        wind10mSpeedKmh: 24,
        wind850SpeedKmh: 38
      })
    );
    expect(neutralSteppeHook.hookApplied).toBe(false);
    expect(neutralSteppeHook.tempDeltaC).toBe(0);
    expect(neutralSteppeHook.precipMultiplier).toBe(1.0);
  });

  it("Dalga 3C (b) — 4 ilde doğrudan urbanHeatIsland, TR-06 (LTAC + 17128) ve TR-26 (LTBY/17123, LTBI/17124 vs 17126 Odunpazarı) havalimanı ikiz yalıtımı, MGM_STATION_DEM_BY_ISTNO paritesi ve TR-40 1056 hPa Sibirya sınırını doğrular", () => {
    // 1) 4 ilin tamamında doğrudan donmuş SPEC_TR_XX.urbanHeatIsland ve korunan TR_XX_BESPOKE_MODIFIERS
    expect(TR_06_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual(["LTAC"]);
    expect(TR_26_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual(["LTBY", "LTBI"]);
    expect(TR_40_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual([]);
    expect(TR_71_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual([]);

    expect(SPEC_TR_06.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 3.1,
      referenceUrbanFraction: 0.85,
      coldBasinAirportIcaos: ["LTAC", "LTAB", "LTAD"]
    });
    expect(SPEC_TR_26.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.6,
      referenceUrbanFraction: 0.7,
      coldBasinAirportIcaos: ["LTBY", "LTBI"]
    });
    expect(SPEC_TR_40.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.1,
      referenceUrbanFraction: 0.58,
      coldBasinAirportIcaos: []
    });
    expect(SPEC_TR_71.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.2,
      referenceUrbanFraction: 0.64,
      coldBasinAirportIcaos: []
    });

    for (const spec of [SPEC_TR_06, SPEC_TR_26, SPEC_TR_40, SPEC_TR_71]) {
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);
      expect(Object.isFrozen(spec.urbanHeatIsland?.coldBasinAirportIcaos)).toBe(true);

      // Tüm sayısal MGM istasyonlarında MGM_STATION_DEM_BY_ISTNO ve il sahipliği %100 birebirdir!
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        if (/^\d+$/.test(key)) {
          const istNo = Number(key);
          expect(ov.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[istNo]);
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]).toBe(spec.provinceCode);
        }
      }
    }

    // 2) TR-06 Ankara: 17128 (Esenboğa sayısal MGM ikizi, 957 m) + LTAC (949 m) ayrı alt-havzada (coupling=0.22 <= 0.58)
    const ov17128 = SPEC_TR_06.stationOverrides["17128"];
    expect(ov17128).toBeDefined();
    expect(ov17128.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17128]);
    expect(ov17128.demElevationM).toBe(957);
    expect(ov17128.subBasinId).toBe("cubuk_esenboga_frost_basin");
    expect(ov17128.excludeFromCenterHeadline).toBe(true);
    expect(
      SPEC_TR_06.barrierCouplingMatrix.ankara_urban_bowl.cubuk_esenboga_frost_basin
    ).toBeLessThanOrEqual(0.58);

    const ankaraCenterNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_06,
      target: {
        lat: SPEC_TR_06.primaryCenter.lat,
        lon: SPEC_TR_06.primaryCenter.lon,
        elevationM: SPEC_TR_06.primaryCenter.demVerifiedElevationM
      },
      stations: [
        {
          stationId: 17130,
          provinceCode: "TR-06",
          name: "Ankara Bölge Kalaba",
          lat: 39.9727,
          lon: 32.8637,
          elevationM: 891,
          tempC: -2.8
        },
        {
          stationId: 17128,
          provinceCode: "TR-06",
          name: "Esenboğa Havalimanı MGM 17128",
          lat: 40.1281,
          lon: 32.995,
          elevationM: 957,
          tempC: -10.4
        },
        {
          stationId: "LTAC",
          icaoId: "LTAC",
          provinceCode: "TR-06",
          name: "Esenboğa METAR LTAC",
          lat: 40.1281,
          lon: 32.995,
          elevationM: 949,
          tempC: -10.1
        }
      ],
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3
      }
    });
    expect(ankaraCenterNight).not.toBeNull();
    expect(ankaraCenterNight!.tempC).toBeGreaterThan(-3.2);
    expect(ankaraCenterNight!.tempC).toBeLessThan(-2.4);

    // 3) TR-26 Eskişehir: 17126 Odunpazarı merkezde AÇIK, LTBY/17123 (790 m) ve LTBI/17124 (785 m) merkez manşetinden YALITILMIŞ!
    expect(SPEC_TR_26.primaryCenter.mgmIstNo).toBe(17126);
    expect(SPEC_TR_26.stationOverrides["17126"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_26.stationOverrides["17123"].demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17123]
    );
    expect(SPEC_TR_26.stationOverrides["17124"].demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17124]
    );
    expect(SPEC_TR_26.stationOverrides["17123"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_26.stationOverrides["17124"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_26.stationOverrides.LTBY.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_26.stationOverrides.LTBI.excludeFromCenterHeadline).toBe(true);

    const eskCenterNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_26,
      target: {
        lat: SPEC_TR_26.primaryCenter.lat,
        lon: SPEC_TR_26.primaryCenter.lon,
        elevationM: SPEC_TR_26.primaryCenter.demVerifiedElevationM
      },
      stations: [
        {
          stationId: 17126,
          provinceCode: "TR-26",
          name: "Eskişehir Bölge Odunpazarı",
          lat: 39.7656,
          lon: 30.5502,
          elevationM: 788,
          tempC: -6.2
        },
        {
          stationId: 17123,
          provinceCode: "TR-26",
          name: "Hasan Polatkan MGM 17123",
          lat: 39.8119,
          lon: 30.5287,
          elevationM: 790,
          tempC: -13.8
        },
        {
          stationId: 17124,
          provinceCode: "TR-26",
          name: "Hava Meydanı WMO 17124",
          lat: 39.7833,
          lon: 30.5667,
          elevationM: 785,
          tempC: -13.2
        },
        {
          stationId: "LTBY",
          icaoId: "LTBY",
          provinceCode: "TR-26",
          name: "Hasan Polatkan METAR LTBY",
          lat: 39.8119,
          lon: 30.5287,
          elevationM: 789,
          tempC: -13.9
        },
        {
          stationId: "LTBI",
          icaoId: "LTBI",
          provinceCode: "TR-26",
          name: "Eskişehir Meydan METAR LTBI",
          lat: 39.7841,
          lon: 30.5821,
          elevationM: 785,
          tempC: -13.4
        }
      ],
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 3,
        hasSnowpack: true
      }
    });
    expect(eskCenterNight).not.toBeNull();
    expect(eskCenterNight!.tempC).toBeGreaterThan(-6.9);
    expect(eskCenterNight!.tempC).toBeLessThan(-5.8);

    const eskFromLtbyOnly = solveProvinceTopographicSurface({
      spec: SPEC_TR_26,
      target: {
        lat: SPEC_TR_26.primaryCenter.lat,
        lon: SPEC_TR_26.primaryCenter.lon,
        elevationM: 788,
        subBasinId: "porsuk_frost_fog_basin",
        urbanFraction: 0.7
      },
      stations: [
        {
          stationId: "LTBY",
          icaoId: "LTBY",
          provinceCode: "TR-26",
          name: "Hasan Polatkan METAR LTBY",
          lat: 39.8119,
          lon: 30.5287,
          elevationM: 789,
          tempC: -13.8
        }
      ],
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3
      }
    });
    expect(eskFromLtbyOnly).not.toBeNull();
    expect(eskFromLtbyOnly!.contributions[0].usedColdBasinUnbias).toBe(true);
    expect(eskFromLtbyOnly!.tempC).toBeGreaterThan(-12.2);

    // 4) AUD02-DEF-07: TR-40 Kırşehir (~1007 m) Sibirya yüksek basıncı (1054.6 hPa <= 1056 hPa) QC tarafından reddedilmez!
    expect(SPEC_TR_40.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1056);
    const kirsehirSiberianHigh = solveProvinceTopographicSurface({
      spec: SPEC_TR_40,
      target: {
        lat: SPEC_TR_40.primaryCenter.lat,
        lon: SPEC_TR_40.primaryCenter.lon,
        elevationM: 1007
      },
      stations: [
        {
          stationId: 17160,
          provinceCode: "TR-40",
          name: "Kırşehir Merkez",
          lat: 39.1639,
          lon: 34.1561,
          elevationM: 1007,
          tempC: -18.4,
          pressureMslHpa: 1054.6
        }
      ],
      drivers: {
        localHour: 6,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 4,
        hasSnowpack: true
      }
    });
    expect(kirsehirSiberianHigh).not.toBeNull();
    expect(kirsehirSiberianHigh!.pressureMslHpa).toBeCloseTo(1054.6, 1);
  });

  it("Dalga 3C (c) — 4 ildeki tüm TR_NATIONAL_CATALOG ilçelerinin (Ayaş, Çankaya, Gölbaşı, Polatlı, Kızılcahamam, Sarıcakaya, Mihalgazi, Han, Kaman, Keskin dahil) alt-havza çözümlemesi ve 360° sıfır-DEK kanıtını doğrular", () => {
    const specByCode: Record<string, ProvinceSpec> = {
      "TR-06": SPEC_TR_06,
      "TR-26": SPEC_TR_26,
      "TR-40": SPEC_TR_40,
      "TR-71": SPEC_TR_71
    };

    const expectedSubBasinByProvinceAndDistrict: Record<string, Record<string, string>> = {
      "TR-06": {
        Ayaş: "polatli_beypazari_steppe",
        Çankaya: "ankara_urban_bowl",
        Gölbaşı: "incek_golbasi_south_plateau",
        Polatlı: "polatli_beypazari_steppe",
        Kızılcahamam: "kizilcahamam_camlidere_north",
        Çubuk: "cubuk_esenboga_frost_basin",
        Beypazarı: "polatli_beypazari_steppe"
      },
      "TR-26": {
        Sarıcakaya: "saricakaya_sakarya_microvalley",
        Mihalgazi: "saricakaya_sakarya_microvalley",
        Han: "sundiken_turkmen_ridges",
        Alpu: "porsuk_frost_fog_basin",
        Çifteler: "cifteler_sivrihisar_steppe",
        Mihalıççık: "sundiken_turkmen_ridges"
      },
      "TR-40": {
        Kaman: "kaman_hirfanli_basin",
        Mucur: "mucur_boztepe_steppe",
        Çiçekdağı: "cicekdagi_north_valley",
        Akçakent: "kervansaray_baran_ridge"
      },
      "TR-71": {
        Keskin: "keskin_celebi_high_plateau",
        Delice: "delice_low_saline_valley",
        Yahşihan: "kizilirmak_yahsihan_trough",
        Çelebi: "keskin_celebi_high_plateau"
      }
    };

    // 1) Adlandırılmış kritik ilçelerde searchTrNationalCatalog(provinceHint) + alt-havza doğrulaması
    for (const [code, districtMap] of Object.entries(
      expectedSubBasinByProvinceAndDistrict
    )) {
      const spec = specByCode[code];
      const provinceCode = code as TrProvinceCode;
      for (const [districtName, expectedSubBasinId] of Object.entries(districtMap)) {
        const hits = searchTrNationalCatalog(districtName, {
          provinceHint: provinceCode,
          limit: 5
        });
        const matched = hits.find(
          (h) => h.provinceCode === provinceCode && h.kind === "district"
        );
        expect(
          matched,
          `Missing catalog district ${districtName} in ${provinceCode}`
        ).toBeDefined();

        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: matched!.lat,
          lon: matched!.lon,
          elevationM: matched!.elevationM
        });
        expect(
          resolved.subBasinId,
          `${provinceCode} ${districtName} expected ${expectedSubBasinId}, got ${resolved.subBasinId}`
        ).toBe(expectedSubBasinId);
        expect(resolved.isCoastal).toBe(false);
        expect(resolved.targetSeaMaritimityIndex).toBe(0);
        expect(resolved.centerSeaMaritimityIndex).toBe(0);
      }
    }

    // 2) 4 ildeki TÜM TR_NATIONAL_CATALOG kayıtları (60/60 merkez + ilçe + zirve) kendi ilinin geçerli alt-havzasına çözülür!
    const reg13Codes: readonly TrProvinceCode[] = ["TR-06", "TR-26", "TR-40", "TR-71"];
    let totalCheckedEntries = 0;

    for (const code of reg13Codes) {
      const spec = specByCode[code];
      const validBasinIds = new Set(spec.subBasins.map((b) => b.id));
      const entries = getTrCatalogByProvince(code);
      expect(entries.length).toBeGreaterThanOrEqual(8);

      const fromGlobalFilter = TR_NATIONAL_CATALOG.filter(
        (e) => e.provinceCode === code
      );
      expect(entries).toHaveLength(fromGlobalFilter.length);

      for (const entry of entries) {
        totalCheckedEntries++;
        expect(entry.elevationM).toBeGreaterThan(150);
        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(
          validBasinIds.has(resolved.subBasinId),
          `${code} ${entry.name} resolved to unknown subBasinId ${resolved.subBasinId}`
        ).toBe(true);
        expect(resolved.isCoastal).toBe(false);
        expect(resolved.targetSeaMaritimityIndex).toBe(0);
      }
    }
    expect(totalCheckedEntries).toBe(60);

    // 3) 360° tam yön taraması: 4 ilin tamamında (ve Hirfanlı/Kesikköprü tatlı su baraj korumasında) 0 sahte DEK!
    const hirfanliKesikkopruGuardMock: WaterBodySpec = {
      id: "hirfanli_kesikkopru_fresh_reservoir_guard",
      labelTr: "Hirfanlı – Kesikköprü Tatlı Su Baraj Gölü (Sıfır Sahte DEK Koruması)",
      kind: "fresh_lake",
      mgmMarineStationIds: [],
      sampleCoord: { lat: 39.22, lon: 33.62 },
      useOpenMeteoMarineApi: false,
      surfaceElevationM: 851,
      freezingPointC: 0,
      monthlyWaterTempNormalsC: [4, 4, 6, 10, 15, 20, 24, 24, 21, 16, 10, 6],
      subBasinInfluenceWeights: { kaman_hirfanli_basin: 0.25 },
      onshoreWindSectorDeg: { fromDeg: 240, toDeg: 320 },
      effectiveFetchKm: 18,
      convectiveInstabilityUpperHpa: 850,
      dekWatchDeltaTC: 16,
      dekHeavyDeltaTC: 20,
      seaBreezeSpec: {
        activeMonths: [6, 8],
        sectorDeg: { fromDeg: 250, toDeg: 310 },
        maxInlandPenetrationKm: 6,
        maxCoolingAmplitudeC: 0.6
      }
    };
    expect(hirfanliKesikkopruGuardMock.kind).toBe("fresh_lake");
    expect(hirfanliKesikkopruGuardMock.useOpenMeteoMarineApi).toBe(false);
    expect(hirfanliKesikkopruGuardMock.convectiveInstabilityUpperHpa).toBe(850);
    expect(hirfanliKesikkopruGuardMock.effectiveFetchKm).toBeLessThanOrEqual(22);

    for (const code of reg13Codes) {
      const spec = specByCode[code];
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);

      for (let dir = 0; dir < 360; dir += 15) {
        const dekRes = evaluateSeaEffectSnow({
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon,
          provinceCode: code,
          waterBodies: spec.waterBodies,
          temp850hPa: -14,
          temp700hPa: -22,
          surfaceTempC: -2,
          windSpeedKmh: 32,
          windDirDeg: dir,
          precipMmHr: 1.4,
          month: 1
        });
        expect(dekRes.status).toBe("none");

        const synRes = resolveNationalSynopticRegime({
          spec,
          subBasinId: spec.primaryCenter.subBasinId,
          month: 1,
          wind10mDirDeg: dir,
          wind10mSpeedKmh: 28,
          surfaceTempC: -2,
          temp850C: -14,
          temp700C: -22,
          precipMmHr: 1.4
        });
        expect(synRes.isSeaEffectConvective).toBe(false);
        expect(synRes.regime).not.toBe("SEA_EFFECT_CONVECTIVE");

        if (code === "TR-40" || code === "TR-71") {
          const reservoirDekRes = evaluateSeaEffectSnow({
            lat: spec.primaryCenter.lat,
            lon: spec.primaryCenter.lon,
            provinceCode: code,
            waterBodies: [hirfanliKesikkopruGuardMock],
            temp850hPa: -14,
            temp700hPa: -22,
            surfaceTempC: -2,
            windSpeedKmh: 32,
            windDirDeg: dir,
            precipMmHr: 1.4,
            month: 1
          });
          expect(reservoirDekRes.status).toBe("none");
        }
      }
    }
  });
});
