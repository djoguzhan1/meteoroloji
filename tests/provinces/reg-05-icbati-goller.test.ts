import { describe, expect, it } from "vitest";
import type { BursaMeshSnapshot, QcStationObservation } from "../../lib/bursa-mesh";
import {
  blendKalmanCorrectedScalar,
  type ProvinceScopedLedgerStationPoint,
  trainKalmanMos
} from "../../lib/kalman-mos";
import {
  isIcaoAllowedForProvince,
  type MetarNetworkStation,
  type RawMetarRecord,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE
} from "../../lib/metar-verify";
import { sanitizeBursaMeshToStrictTr16 } from "../../lib/provinces/bursa-vault-guard";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import {
  computeTrDailyClimatologyNormal,
  TR81_CLIMATOLOGY_1991_2020
} from "../../lib/provinces/climatology-1991-2020";
import {
  applyDirectionalBarrierRules,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  computeSectorAlignmentCos
} from "../../lib/provinces/engine/province-vertical-profile";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "../../lib/provinces/geo-adm1-resolver";
import {
  resolveProvinceElevationBandSpecs,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import defaultTr03, {
  PROVINCE_SPEC_TR_03,
  SPEC_TR_03,
  TR_03_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-03";
import defaultTr15, {
  PROVINCE_SPEC_TR_15,
  SPEC_TR_15,
  TR_15_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-15";
import defaultTr32, {
  PROVINCE_SPEC_TR_32,
  SPEC_TR_32,
  TR_32_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-32";
import defaultTr43, {
  PROVINCE_SPEC_TR_43,
  SPEC_TR_43,
  TR_43_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-43";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";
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

describe("Wave 3A — REG-05 (İç Batı Anadolu Yükseltisi & Göller Bölgesi: TR-03, TR-15, TR-32, TR-43)", () => {
  it("Dört ilin ProvinceSpec şeması, 9-nokta şablonu, 4-bant hipsometrisi ve ADM1 poligon koordinatları %100 tutarlıdır", () => {
    expect(defaultTr03).toBe(PROVINCE_SPEC_TR_03);
    expect(defaultTr15).toBe(PROVINCE_SPEC_TR_15);
    expect(defaultTr32).toBe(PROVINCE_SPEC_TR_32);
    expect(defaultTr43).toBe(PROVINCE_SPEC_TR_43);
    expect(SPEC_TR_03).toBe(PROVINCE_SPEC_TR_03);
    expect(SPEC_TR_15).toBe(PROVINCE_SPEC_TR_15);
    expect(SPEC_TR_32).toBe(PROVINCE_SPEC_TR_32);
    expect(SPEC_TR_43).toBe(PROVINCE_SPEC_TR_43);

    const allSpecs: readonly ProvinceSpec[] = [
      PROVINCE_SPEC_TR_03,
      PROVINCE_SPEC_TR_15,
      PROVINCE_SPEC_TR_32,
      PROVINCE_SPEC_TR_43
    ];

    for (const spec of allSpecs) {
      expect(spec.calibrationTier).toBe("TIER_A_WMO");
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.stencil9Points.some((p) => p.role === "target")).toBe(true);

      // AUD01-DEFECT-01: Unhinted primaryCenter lookup must resolve directly to primaryCenter.subBasinId
      const unhintedCenterMeta = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenterMeta.subBasinId).toBe(spec.primaryCenter.subBasinId);
      expect(unhintedCenterMeta.centerSeaMaritimityIndex).toBe(0);
      expect(unhintedCenterMeta.targetSeaMaritimityIndex).toBe(0);

      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      // AUD01-DEFECT-02: Curated sub-locations resolve to own province both unhinted and via API admin1 hint
      const provName = TR_PROVINCE_NAMES_BY_CODE[spec.provinceCode];
      for (const loc of spec.curatedSubLocations) {
        const locRes = resolveProvinceCode({ lat: loc.lat, lon: loc.lon });
        const apiRes = resolveProvinceCode({
          lat: loc.lat,
          lon: loc.lon,
          admin1: `${provName} · Zirve`,
          countryCode: "TR"
        });
        expect(locRes.provinceCode).toBe(spec.provinceCode);
        expect(apiRes.provinceCode).toBe(spec.provinceCode);
      }

      for (const sp of spec.stencil9Points) {
        const spRes = resolveProvinceCode({ lat: sp.lat, lon: sp.lon });
        expect(spRes.provinceCode).toBe(spec.provinceCode);
      }

      const [k0, k1, k2, k3] = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(k0).toBeLessThan(k1);
      expect(k1).toBeLessThan(k2);
      expect(k2).toBeLessThan(k3);
      expect(k3).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(
        TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands
      );

      const resolvedBands = resolveProvinceElevationBandSpecs({
        provinceCode: spec.provinceCode,
        referenceElevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(resolvedBands).toHaveLength(4);
      expect(resolvedBands[0].elevationM).toBeLessThan(resolvedBands[1].elevationM);
      expect(resolvedBands[1].elevationM).toBeLessThan(resolvedBands[2].elevationM);
      expect(resolvedBands[2].elevationM).toBeLessThan(resolvedBands[3].elevationM);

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

      // MGM_STATION_DEM_BY_ISTNO & STATIC_MGM_ISTNO_OWNER_PROVINCE %100 DEM ve sahiplik eşitliği
      expect(MGM_STATION_DEM_BY_ISTNO[spec.primaryCenter.mgmIstNo]).toBe(
        spec.primaryCenter.demVerifiedElevationM
      );
      expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[spec.primaryCenter.mgmIstNo]).toBe(
        spec.provinceCode
      );
      for (const ov of Object.values(spec.stationOverrides)) {
        expect(basinIds).toContain(ov.subBasinId);
        const numId = Number(ov.stationId);
        if (Number.isFinite(numId)) {
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[numId]).toBe(spec.provinceCode);
          expect(ov.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[numId]);
        }
        if (ov.lat !== undefined && ov.lon !== undefined) {
          expect(resolveProvinceCode({ lat: ov.lat, lon: ov.lon }).provinceCode).toBe(
            spec.provinceCode
          );
        }
      }
    }
  });

  it("TR-43 Kütahya — Bursa Domaniç–İnegöl %0.00 sınır yalıtımını, Murat Dağı (2309 m) tavanını ve Simav grabeni vs LTBZ Altıntaş ayaz çanağı ayrımını sağlar", () => {
    expect(PROVINCE_SPEC_TR_43.primaryCenter.demVerifiedElevationM).toBe(969);
    expect(PROVINCE_SPEC_TR_43.primaryCenter.wmoId).toBe("17155");
    expect(PROVINCE_SPEC_TR_43.verticalProfileSpec.maxPhysicalPeakM).toBe(2309);
    expect(PROVINCE_SPEC_TR_43.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_43.icaoWhitelist).toEqual(["LTBZ", "LTBN"]);
    expect(PROVINCE_SPEC_TR_43.icaoWhitelist).not.toContain("LTBR");
    expect(TR_43_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual(["LTBZ"]);
    expect(PROVINCE_SPEC_TR_43.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTBZ"]);

    // AUD01-DEFECT-03: DOMANIC_KOCAYAYLA_NORTH_SHIELD rüzgârüstü (340°..50°) ve gölge (185°..235°) çakışmazlığı
    const domanicShield = PROVINCE_SPEC_TR_43.directionalBarriers.find(
      (b) => b.id === "DOMANIC_KOCAYAYLA_NORTH_SHIELD"
    )!;
    expect(domanicShield).toBeDefined();
    for (let deg = 0; deg < 360; deg += 5) {
      const uIn = computeSectorAlignmentCos(
        deg,
        domanicShield.upslopeSpec.windFromSectorDeg.fromDeg,
        domanicShield.upslopeSpec.windFromSectorDeg.toDeg
      ).inside;
      const rsIn = domanicShield.rainShadowSpec
        ? computeSectorAlignmentCos(
            deg,
            domanicShield.rainShadowSpec.shadowedWindFromSectorDeg.fromDeg,
            domanicShield.rainShadowSpec.shadowedWindFromSectorDeg.toDeg
          ).inside
        : false;
      expect(uIn && rsIn).toBe(false);
    }

    // Topografik sınır testi: Domaniç (886 m) TR-43 Kütahya'da, İnegöl (293 m) TR-16 Bursa'da kalır
    expect(resolveProvinceCode({ lat: 39.7853, lon: 29.5847 }).provinceCode).toBe("TR-43");
    expect(resolveProvinceCode({ lat: 40.0781, lon: 29.5133 }).provinceCode).toBe("TR-16");

    // Simav çöküntü ovası (809 m) ayaz duyarlılığı Altıntaş/LTBZ (1011 m) çanağından çok daha düşüktür
    const simavOverride = PROVINCE_SPEC_TR_43.stationOverrides["17748"];
    const ltbzOverride = PROVINCE_SPEC_TR_43.stationOverrides.LTBZ;
    const altintasOverride = PROVINCE_SPEC_TR_43.stationOverrides["18093"];
    expect(simavOverride.demElevationM).toBe(809);
    expect(ltbzOverride.demElevationM).toBe(1011);
    expect(altintasOverride.demElevationM).toBe(1021);
    expect(simavOverride.coldPoolSusceptibility).toBeLessThan(0.35);
    expect(ltbzOverride.coldPoolSusceptibility).toBeGreaterThanOrEqual(0.9);
    expect(ltbzOverride.excludeFromCenterHeadline).toBe(true);
    expect(altintasOverride.excludeFromCenterHeadline).toBe(true);

    // 1) Bursa TR-16 çalışma zamanı süzgeci Kütahya istasyonlarını (Domaniç 18094 & LTBZ) %0.00 sızıntıyla temizler
    const makeMockObs = (
      id: string,
      lat: number,
      lon: number,
      elev: number,
      tempC: number,
      icaoId?: string
    ): QcStationObservation => ({
      station: {
        id,
        name: id,
        icaoId,
        lat,
        lon,
        elevationM: elev,
        zone: "urban_plain",
        barrierGroup: "BURSA_OVA",
        tier: 1,
        urbanFraction: 0.5,
        coldPoolSusceptibility: 0.3
      },
      observedAtIso: "2026-11-28T03:00:00Z",
      tempC,
      dewPointC: tempC - 3,
      relHumidityPct: 80,
      pressureMslHpa: 1018,
      pressureStationHpa: null,
      windSpeedKt: 4,
      windGustKt: null,
      windDirDeg: 40,
      precip10MinMm: 0,
      precip1HrMm: 0,
      precip24HrMm: 0,
      visibilityM: 10000,
      snowDepthCm: null,
      isPrecipitating: false,
      hasTenthDegreePrecision: true,
      source: "MGM_10MIN",
      ageMinutes: 5,
      freshnessWeight: 1,
      qcFlags: [],
      qcWeight: 1,
      reducedTempAtRefC: tempC,
      madZScore: 0
    });

    const mixedMesh: BursaMeshSnapshot = {
      fetchedAtIso: "2026-11-28T03:00:00Z",
      isBursaRegion: true,
      stations: [
        makeMockObs("17116", 40.2308, 29.0133, 100, 7.5), // Bursa Merkez (TR-16)
        makeMockObs("18094", 39.7853, 29.5847, 886, -2.5), // Domaniç (TR-43 -> ELENMELİ!)
        makeMockObs("ICAO_LTBZ", 39.1114, 30.13, 1011, -9.0, "LTBZ") // Zafer Meydan (TR-43 -> ELENMELİ!)
      ],
      acceptedCount: 3,
      rejectedCount: 0,
      tier1OnlineCount: 3,
      verticalProfile: {
        lapseRateCPerKm: -5.8,
        lowerLapseCPerKm: -5.5,
        midLapseCPerKm: -6.0,
        upperLapseCPerKm: -6.2,
        inversionStrengthC: 0,
        boundaryLayerState: "STANDARD_MIXED",
        ovaRefTempC: 7.5,
        mountainRefTempC: -3.0,
        measuredPairCount: 1,
        isDirectlyMeasured: true
      }
    };

    const sanitizedBursa = sanitizeBursaMeshToStrictTr16(
      mixedMesh,
      (lat, lon) => resolveProvinceCode({ lat, lon }).provinceCode
    );
    expect(sanitizedBursa.stations.map((s) => s.station.id)).toEqual(["17116"]);

    // 2) Wave 2 3B Cressman çözücüsü Kütahya (TR-43) içinde Bursa İnegöl (TR-16) istasyonunu %100 reddeder
    const kutahyaSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_43,
      target: {
        lat: PROVINCE_SPEC_TR_43.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_43.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_43.primaryCenter.demVerifiedElevationM
      },
      stations: [
        {
          stationId: 17155,
          provinceCode: "TR-43",
          name: "Kütahya Merkez",
          lat: 39.4171,
          lon: 29.9891,
          elevationM: 969,
          tempC: -1.5,
          subBasinId: "KUTAHYA_CENTRAL_PLAIN"
        },
        {
          stationId: 17984,
          provinceCode: "TR-16",
          name: "İnegöl (Bursa Sızıntı Testi)",
          lat: 40.0781,
          lon: 29.5133,
          elevationM: 293,
          tempC: 9.2
        }
      ],
      drivers: {
        localHour: 3,
        isNight: true,
        cloudCoverPct: 15
      }
    });
    expect(kutahyaSurface).not.toBeNull();
    expect(kutahyaSurface!.rejectedCrossBorderCount).toBe(1);
    expect(kutahyaSurface!.acceptedStationCount).toBe(1);
    expect(kutahyaSurface!.tempC).toBeCloseTo(-1.5, 1);

    // 3) Kalman MOS eğitimi de TR-16 defter sızıntısını reddeder ve LTBZ kırsal ayazını bastırır
    const baseMs = Date.parse("2026-11-27T18:00:00Z");
    const hours = 12;
    const utcTimeIndex = new Map<string, number>();
    const ledger: ProvinceScopedLedgerStationPoint[] = [];
    for (let h = 0; h < hours; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      ledger.push({
        stationId: "KUT_17155",
        stationProvinceCode: "TR-43",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 39.4171,
        lon: 29.9891,
        elevationM: 969,
        tempC: -1.5,
        dewPointC: -4.0,
        pressureMslHpa: 1021,
        windSpeedKmh: 5,
        windDirDeg: 45,
        precipMmHr: 0,
        hasPrecip: false
      });
      ledger.push({
        stationId: "INEGOL_TR16",
        stationProvinceCode: "TR-16",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 39.68,
        lon: 29.62,
        elevationM: 620,
        tempC: 6.5,
        dewPointC: 3.0,
        pressureMslHpa: 1020,
        windSpeedKmh: 6,
        windDirDeg: 30,
        precipMmHr: 0,
        hasPrecip: false
      });
    }

    const ltbzHistory: RawMetarRecord[] = Array.from({ length: hours }, (_, h) => ({
      icaoId: "LTBZ",
      lat: 39.1114,
      lon: 30.13,
      elev: 1011,
      obsTime: Math.floor((baseMs + h * 3600_000) / 1000),
      temp: -9.5,
      dewp: -11.0,
      wspd: 2,
      altim: 1022
    }));

    const ltbzNetwork: MetarNetworkStation[] = [
      {
        station: {
          icaoId: "LTBZ",
          stationName: "Zafer Airport",
          distanceKm: 36,
          elevationM: 1011,
          obsTimeIso: new Date(baseMs + 11 * 3600_000).toISOString(),
          ageMinutes: 15,
          rawOb: "METAR LTBZ",
          tempC: -9.5,
          dewPointC: -11.0,
          windSpeedKmh: 3.7,
          windGustKmh: null,
          windDirectionDeg: 20,
          qnhHpa: 1022,
          visibilityKm: 10,
          wxString: null
        },
        history: ltbzHistory
      }
    ];

    const kutahyaMos = trainKalmanMos({
      network: ltbzNetwork,
      cityElevationM: 969,
      cityLat: 39.4171,
      cityLon: 29.9891,
      envLapseRateCPerM: -0.005,
      modelHourlyUtc: {
        temperature_2m_ecmwf_ifs: Array(hours).fill(-1.5),
        temperature_2m_icon_seamless: Array(hours).fill(-1.5),
        temperature_2m_gfs_seamless: Array(hours).fill(-1.5)
      },
      utcTimeIndex,
      nowUtcMs: baseMs + 11 * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: ledger,
      provinceCode: "TR-43",
      kalmanTempBiasCapC: PROVINCE_SPEC_TR_43.qcAndMosBounds.kalmanTempBiasCapC,
      coldBasinAirportIcaos: PROVINCE_SPEC_TR_43.urbanHeatIsland?.coldBasinAirportIcaos
    });

    expect(kutahyaMos.summary.stationIds).toContain("KUT_17155");
    expect(kutahyaMos.summary.stationIds).not.toContain("INEGOL_TR16");
    expect(Math.abs(kutahyaMos.biases.ecmwfIfs.tempKalmanBiasC)).toBeLessThan(0.35);
  });

  it("TR-03 Afyonkarahisar — Kapalı havza kar çanağı radyasyon ayazını (-22..-27°C), snowpackBoostFactor=1.45 ve kalmanTempBiasCapC=6.5 düzeltmesini doğrular", () => {
    expect(PROVINCE_SPEC_TR_03.primaryCenter.demVerifiedElevationM).toBe(1034);
    expect(PROVINCE_SPEC_TR_03.primaryCenter.wmoId).toBe("17190");
    expect(PROVINCE_SPEC_TR_03.icaoWhitelist).toEqual(["LTAH"]);
    expect(PROVINCE_SPEC_TR_03.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTAH"]);
    expect(PROVINCE_SPEC_TR_03.verticalProfileSpec.maxPhysicalPeakM).toBe(2519);
    expect(PROVINCE_SPEC_TR_03.qcAndMosBounds.kalmanTempBiasCapC).toBe(6.5);
    expect(PROVINCE_SPEC_TR_03.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-30);
    expect(TR_03_BESPOKE_MODIFIERS.snowpackBoostFactor).toBe(1.45);
    expect(PROVINCE_SPEC_TR_03.inversionAndWedgeSpec.topographicEnclosureIndex).toBeGreaterThanOrEqual(
      0.85
    );
    expect(
      PROVINCE_SPEC_TR_03.inversionAndWedgeSpec.snowAlbedoFeedback.maxExtraRadiativeCoolingC
    ).toBeGreaterThanOrEqual(7.0);
    expect(PROVINCE_SPEC_TR_03.inversionAndWedgeSpec.persistentStratusLock.enabled).toBe(true);
    expect(PROVINCE_SPEC_TR_03.inversionAndWedgeSpec.shallowColdWedgeRule).toBeDefined();

    // 1) Wave 2 Z_base-bağıl dikey profil çözücüsü Afyon kar örtüsü altında güçlü pozitif enversiyon üretir
    const afyonSnowInversion = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_03,
      stations: [
        {
          stationId: 17190,
          provinceCode: "TR-03",
          lat: 38.738,
          lon: 30.5604,
          elevationM: 1034,
          tempC: -24.5,
          snowDepthCm: 18,
          windSpeedKmh: 3
        },
        {
          stationId: 18006,
          provinceCode: "TR-03",
          lat: 38.51,
          lon: 31.18,
          elevationM: 1580,
          tempC: -17.5,
          snowDepthCm: 35,
          windSpeedKmh: 8
        }
      ],
      cloudCoverPct: 8,
      isNight: true,
      hasSnowpack: true,
      wind10mSpeedKmh: 3
    });
    expect(afyonSnowInversion.snowpackAmplified).toBe(true);
    expect(afyonSnowInversion.lowerPoolLapseCPerKm).toBeGreaterThan(5.0);
    expect(afyonSnowInversion.inversionStrengthC).toBeGreaterThan(2.5);
    expect(afyonSnowInversion.boundaryLayerState).toBe("STRONG_INVERSION");

    // 2) Kışın taze kar örtüsü üstünde Afyon çanağı -25.0°C'ye düşerken NWP modelleri -18.5°C (+6.5°C sıcak hata) veriyor
    const baseMs = Date.parse("2026-01-18T00:00:00Z");
    const hours = 48;
    const utcTimeIndex = new Map<string, number>();
    const afyonLedger: ProvinceScopedLedgerStationPoint[] = [];

    for (let h = 0; h < hours; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      afyonLedger.push({
        stationId: "AFYON_17190",
        stationProvinceCode: "TR-03",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 38.738,
        lon: 30.5604,
        elevationM: 1034,
        tempC: -25.0,
        dewPointC: -27.5,
        pressureMslHpa: 1030,
        windSpeedKmh: 3,
        windDirDeg: 60,
        precipMmHr: 0,
        hasPrecip: false
      });
    }

    const modelHourlyUtc: Record<string, Array<number | null>> = {
      temperature_2m_ecmwf_ifs: Array.from(
        { length: hours },
        (_, h) => -18.5 + (h % 2 === 0 ? 0.1 : -0.1)
      ),
      temperature_2m_ecmwf_aifs025_single: Array(hours).fill(-18.4),
      temperature_2m_icon_seamless: Array(hours).fill(-18.6),
      temperature_2m_ukmo_seamless: Array(hours).fill(-18.5),
      temperature_2m_meteofrance_seamless: Array(hours).fill(-18.4),
      temperature_2m_gfs_seamless: Array(hours).fill(-18.3),
      temperature_2m_gem_seamless: Array(hours).fill(-18.5),
      temperature_2m_jma_seamless: Array(hours).fill(-18.5),
      temperature_850hPa_ecmwf_ifs: Array(hours).fill(-10.5)
    };

    const capped45Mos = trainKalmanMos({
      network: [],
      cityElevationM: 1034,
      cityLat: 38.738,
      cityLon: 30.5604,
      envLapseRateCPerM: 0.0028,
      modelHourlyUtc,
      utcTimeIndex,
      nowUtcMs: baseMs + (hours - 1) * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: afyonLedger,
      provinceCode: "TR-03",
      kalmanTempBiasCapC: 4.5
    });

    const afyon65Mos = trainKalmanMos({
      network: [],
      cityElevationM: 1034,
      cityLat: 38.738,
      cityLon: 30.5604,
      envLapseRateCPerM: 0.0028,
      modelHourlyUtc,
      utcTimeIndex,
      nowUtcMs: baseMs + (hours - 1) * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: afyonLedger,
      provinceCode: "TR-03",
      kalmanTempBiasCapC: PROVINCE_SPEC_TR_03.qcAndMosBounds.kalmanTempBiasCapC,
      coldBasinAirportIcaos: PROVINCE_SPEC_TR_03.urbanHeatIsland?.coldBasinAirportIcaos
    });

    const predCapped45 = blendKalmanCorrectedScalar({
      snapshot: makeUniformSnapshot(-18.5),
      mos: capped45Mos,
      param: "temperature",
      leadHour: 2,
      localHour: 5,
      fallback: -18.5,
      targetSynopticContext: { temp850C: -10.5 }
    });
    const predAfyon65 = blendKalmanCorrectedScalar({
      snapshot: makeUniformSnapshot(-18.5),
      mos: afyon65Mos,
      param: "temperature",
      leadHour: 2,
      localHour: 5,
      fallback: -18.5,
      targetSynopticContext: { temp850C: -10.5 }
    });

    expect(afyon65Mos.biases.ecmwfIfs.tempKalmanBiasC).toBeGreaterThan(5.9);
    expect(capped45Mos.biases.ecmwfIfs.tempKalmanBiasC).toBeLessThanOrEqual(4.5);
    expect(predAfyon65).toBeLessThan(predCapped45 - 0.5);
    expect(predAfyon65).toBeLessThan(-24.2);
    expect(Math.abs(predAfyon65 - -25.0)).toBeLessThan(0.8);
  });

  it("TR-32 Isparta vs TR-15 Burdur — Batı Toros güneyli (165°–215°) orografik yağış cepleri vs 0.78 yağış gölgesi, göl fetch <= 22 km (< 35 km) ve LTFC yalıtımı asimetrisini doğrular", () => {
    // 1) METAR ve WMO İstasyon Yalıtımı: LTFC yalnızca Isparta'dadır, Burdur'un icaoWhitelist listesi boştur!
    expect(PROVINCE_SPEC_TR_32.icaoWhitelist).toEqual(["LTFC"]);
    expect(TR_32_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual(["LTFC"]);
    expect(PROVINCE_SPEC_TR_32.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTFC"]);
    expect(PROVINCE_SPEC_TR_32.stationOverrides.LTFC.demElevationM).toBe(864);
    expect(PROVINCE_SPEC_TR_32.stationOverrides.LTFC.excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_32.primaryCenter.demVerifiedElevationM).toBe(1050);
    expect(PROVINCE_SPEC_TR_32.primaryCenter.wmoId).toBe("17240");

    expect(PROVINCE_SPEC_TR_15.icaoWhitelist).toEqual([]);
    expect(PROVINCE_SPEC_TR_15.icaoWhitelist).not.toContain("LTFC");
    expect(PROVINCE_SPEC_TR_15.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTFC"]);
    expect(PROVINCE_SPEC_TR_15.stationOverrides.LTFC.excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_15.primaryCenter.demVerifiedElevationM).toBe(950);
    expect(PROVINCE_SPEC_TR_15.primaryCenter.wmoId).toBe("17241");
    expect(TR_15_BESPOKE_MODIFIERS.rainShadowMultiplier).toBe(0.78);

    // 2) Göller Bölgesi Su Kütleleri: Eğirdir (917 m) & Beyşehir (tatlı su), Burdur (845 m tuzlu) & Salda; hepsinde fetch <= 22 km (< 35 km)!
    expect(PROVINCE_SPEC_TR_32.waterBodies.length).toBeGreaterThanOrEqual(2);
    const egirdir = PROVINCE_SPEC_TR_32.waterBodies[0];
    expect(egirdir.kind).toBe("fresh_lake");
    expect(egirdir.surfaceElevationM).toBe(917);
    expect(
      egirdir.subBasinInfluenceWeights.EGIRDIR_GELENDOST_ORCHARD_SHORE
    ).toBeGreaterThanOrEqual(0.7);
    for (const wb of PROVINCE_SPEC_TR_32.waterBodies) {
      expect(wb.kind).toBe("fresh_lake");
      expect(wb.useOpenMeteoMarineApi).toBe(false);
      expect(wb.convectiveInstabilityUpperHpa).toBe(850);
      expect(wb.effectiveFetchKm).toBeLessThanOrEqual(22);
      expect(wb.effectiveFetchKm).toBeLessThan(35);
      expect(wb.dekWatchDeltaTC).toBeGreaterThanOrEqual(16);
    }

    expect(PROVINCE_SPEC_TR_15.waterBodies.length).toBeGreaterThanOrEqual(2);
    const burdurLake = PROVINCE_SPEC_TR_15.waterBodies[0];
    expect(burdurLake.kind).toBe("alkaline_lake");
    expect(burdurLake.surfaceElevationM).toBe(845);
    expect(burdurLake.freezingPointC).toBeLessThan(0);
    for (const wb of PROVINCE_SPEC_TR_15.waterBodies) {
      expect(wb.kind === "open_sea" || wb.kind === "inland_sea").toBe(false);
      expect(wb.useOpenMeteoMarineApi).toBe(false);
      expect(wb.convectiveInstabilityUpperHpa).toBe(850);
      expect(wb.effectiveFetchKm).toBeLessThanOrEqual(22);
      expect(wb.effectiveFetchKm).toBeLessThan(35);
    }

    // 3) Gerçek Wave 2 `applyDirectionalBarrierRules` Motoru Altında Antalya Körfezi Güneyli (190°, 48 km/s) Nemli Akış Testi
    const southerlyDrivers = {
      localHour: 14,
      month: 12,
      isNight: false,
      cloudCoverPct: 92,
      wind850DirDeg: 190,
      wind850SpeedKmh: 48
    };

    const ispartaSutculerTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_32, {
      lat: 37.4939,
      lon: 30.9721,
      elevationM: 985,
      subBasinId: "SUTCULER_AKSU_OROG_POCKET"
    });
    const ispartaDavrazTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_32, {
      lat: 37.7703,
      lon: 30.7425,
      elevationM: 1951,
      subBasinId: "DAVRAZ_DEDEGOL_ALPINE"
    });
    const burdurCenterTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_15, {
      lat: 37.722,
      lon: 30.294,
      elevationM: 950,
      subBasinId: "BURDUR_TECTONIC_LAKE_BASIN"
    });

    const ispartaSutculerEffect = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_32,
      target: ispartaSutculerTarget,
      drivers: southerlyDrivers
    });
    const ispartaDavrazEffect = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_32,
      target: ispartaDavrazTarget,
      drivers: southerlyDrivers
    });
    const burdurCenterEffect = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_15,
      target: burdurCenterTarget,
      drivers: southerlyDrivers
    });

    expect(ispartaSutculerEffect.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(ispartaDavrazEffect.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(burdurCenterEffect.activeRegime).toBe("RAIN_SHADOW");

    expect(ispartaSutculerEffect.precipMultiplier).toBeGreaterThan(1.55);
    expect(ispartaDavrazEffect.precipMultiplier).toBeGreaterThan(1.55);
    expect(burdurCenterEffect.precipMultiplier).toBeCloseTo(0.78, 2);
    expect(
      ispartaSutculerEffect.precipMultiplier / burdurCenterEffect.precipMultiplier
    ).toBeGreaterThan(1.95);

    // 4) 1991–2020 WMO Resmi Klimatoloji Teyidi: Kışın Isparta yağışı > Burdur yağışı, yazın Burdur çanağı Isparta'dan sıcak/kuru!
    const climIsparta = TR81_CLIMATOLOGY_1991_2020["TR-32"];
    const climBurdur = TR81_CLIMATOLOGY_1991_2020["TR-15"];
    const djfIspartaMm =
      climIsparta.precipMm[11] + climIsparta.precipMm[0] + climIsparta.precipMm[1];
    const djfBurdurMm =
      climBurdur.precipMm[11] + climBurdur.precipMm[0] + climBurdur.precipMm[1];
    expect(djfIspartaMm).toBeGreaterThan(djfBurdurMm * 1.25);

    const julyIsparta = computeTrDailyClimatologyNormal({
      provinceCode: "TR-32",
      lat: PROVINCE_SPEC_TR_32.primaryCenter.lat,
      lon: PROVINCE_SPEC_TR_32.primaryCenter.lon,
      elevationM: PROVINCE_SPEC_TR_32.primaryCenter.demVerifiedElevationM,
      dayOfYear: 200
    });
    const julyBurdur = computeTrDailyClimatologyNormal({
      provinceCode: "TR-15",
      lat: PROVINCE_SPEC_TR_15.primaryCenter.lat,
      lon: PROVINCE_SPEC_TR_15.primaryCenter.lon,
      elevationM: PROVINCE_SPEC_TR_15.primaryCenter.demVerifiedElevationM,
      dayOfYear: 200
    });
    expect(julyBurdur.tmaxNormalC).toBeGreaterThan(julyIsparta.tmaxNormalC + 1.0);
    expect(julyBurdur.dailyPrecipNormalMm).toBeLessThan(julyIsparta.dailyPrecipNormalMm);
  });

  it("[AUD02-DEF-05] 4 ilin tamamında urbanHeatIsland.coldBasinAirportIcaos doğrudan tanımlıdır ve solveProvinceTopographicSurface merkez manşetini havalimanı ayazından yalıtır", () => {
    // 1) Doğrudan urbanHeatIsland bağlantıları ve AUD-01 Criterion 2d METAR uyumu
    expect(PROVINCE_SPEC_TR_03.urbanHeatIsland).toBeDefined();
    expect(PROVINCE_SPEC_TR_03.urbanHeatIsland!.coldBasinAirportIcaos).toEqual(["LTAH"]);
    expect(PROVINCE_SPEC_TR_03.icaoWhitelist).toEqual(TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-03"]);
    expect(isIcaoAllowedForProvince("LTAH", "TR-03")).toBe(true);
    expect(PROVINCE_SPEC_TR_03.stationOverrides.LTAH.excludeFromCenterHeadline).toBe(true);

    expect(PROVINCE_SPEC_TR_15.urbanHeatIsland).toBeDefined();
    expect(PROVINCE_SPEC_TR_15.urbanHeatIsland!.coldBasinAirportIcaos).toEqual(["LTFC"]);
    expect(PROVINCE_SPEC_TR_15.icaoWhitelist).toEqual(TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-15"]);
    expect(PROVINCE_SPEC_TR_15.icaoWhitelist).toEqual([]);
    expect(isIcaoAllowedForProvince("LTFC", "TR-15")).toBe(false);
    expect(PROVINCE_SPEC_TR_15.stationOverrides.LTFC.excludeFromCenterHeadline).toBe(true);

    expect(PROVINCE_SPEC_TR_32.urbanHeatIsland).toBeDefined();
    expect(PROVINCE_SPEC_TR_32.urbanHeatIsland!.coldBasinAirportIcaos).toEqual(["LTFC"]);
    expect(PROVINCE_SPEC_TR_32.icaoWhitelist).toEqual(TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-32"]);
    expect(isIcaoAllowedForProvince("LTFC", "TR-32")).toBe(true);
    expect(PROVINCE_SPEC_TR_32.stationOverrides.LTFC.excludeFromCenterHeadline).toBe(true);

    expect(PROVINCE_SPEC_TR_43.urbanHeatIsland).toBeDefined();
    expect(PROVINCE_SPEC_TR_43.urbanHeatIsland!.coldBasinAirportIcaos).toEqual(["LTBZ"]);
    expect(PROVINCE_SPEC_TR_43.icaoWhitelist).toEqual(TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-43"]);
    expect(isIcaoAllowedForProvince("LTBZ", "TR-43")).toBe(true);
    expect(isIcaoAllowedForProvince("LTBN", "TR-43")).toBe(true);
    expect(PROVINCE_SPEC_TR_43.stationOverrides.LTBZ.excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_43.stationOverrides.LTBZ.subBasinId).toBe(
      "ALTINTAS_ZAFER_FROST_BASIN"
    );
    expect(PROVINCE_SPEC_TR_43.stationOverrides.LTBZ.subBasinId).not.toBe(
      PROVINCE_SPEC_TR_43.primaryCenter.subBasinId
    );
    expect(PROVINCE_SPEC_TR_43.stationOverrides["18093"].excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_43.stationOverrides["18093"].demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[18093]
    );

    const calmFrostNightDrivers = {
      localHour: 4,
      month: 1,
      isNight: true,
      cloudCoverPct: 8,
      wind10mSpeedKmh: 4,
      wind10mDirDeg: 45,
      hasSnowpack: true
    };

    // 2) TR-03 Afyonkarahisar Merkez (1034 m, -3.0°C) vs LTAH Akarçay Pist Ayazı (1009 m, -11.8°C)
    const afyonSolved = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_03,
      target: {
        lat: PROVINCE_SPEC_TR_03.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_03.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_03.primaryCenter.demVerifiedElevationM
      },
      drivers: calmFrostNightDrivers,
      stations: [
        {
          stationId: 17190,
          provinceCode: "TR-03",
          name: "Afyonkarahisar Bölge",
          lat: 38.738,
          lon: 30.5604,
          elevationM: 1034,
          tempC: -3.0
        },
        {
          stationId: "ICAO_LTAH",
          icaoId: "LTAH",
          provinceCode: "TR-03",
          name: "Afyonkarahisar Hava Meydanı",
          lat: 38.7264,
          lon: 30.6011,
          elevationM: 1009,
          tempC: -11.8
        }
      ]
    });
    expect(afyonSolved).not.toBeNull();
    const ltahContrib = afyonSolved!.contributions.find((c) => c.stationId === "ICAO_LTAH")!;
    expect(ltahContrib.usedColdBasinUnbias).toBe(true);
    expect(ltahContrib.normalizedWeight).toBeLessThanOrEqual(0.06);
    expect(afyonSolved!.tempC).toBeGreaterThan(-3.5);

    // 3) TR-15 Burdur Merkez (950 m, -1.2°C) vs LTFC Keçiborlu–Burdur Çanak Ayazı (864 m, -9.6°C)
    const burdurSolved = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_15,
      target: {
        lat: PROVINCE_SPEC_TR_15.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_15.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_15.primaryCenter.demVerifiedElevationM
      },
      drivers: calmFrostNightDrivers,
      stations: [
        {
          stationId: 17238,
          provinceCode: "TR-15",
          name: "Burdur Merkez",
          lat: 37.722,
          lon: 30.294,
          elevationM: 950,
          tempC: -1.2
        },
        {
          stationId: "ICAO_LTFC",
          icaoId: "LTFC",
          provinceCode: "TR-15",
          name: "Süleyman Demirel Havalimanı (Savunma Testi)",
          lat: 37.82,
          lon: 30.34,
          elevationM: 864,
          tempC: -9.6
        },
        {
          stationId: "LTFC_TR32_LEAK",
          icaoId: "LTFC",
          provinceCode: "TR-32",
          name: "Isparta LTFC Sınır Sızıntı Testi",
          lat: 37.8554,
          lon: 30.3684,
          elevationM: 864,
          tempC: -12.0
        }
      ]
    });
    expect(burdurSolved).not.toBeNull();
    expect(burdurSolved!.rejectedCrossBorderCount).toBe(1);
    const burdurLtfcContrib = burdurSolved!.contributions.find(
      (c) => c.stationId === "ICAO_LTFC"
    )!;
    expect(burdurLtfcContrib.usedColdBasinUnbias).toBe(true);
    expect(burdurLtfcContrib.normalizedWeight).toBeLessThanOrEqual(0.06);
    expect(burdurSolved!.tempC).toBeGreaterThan(-1.7);

    // 4) TR-32 Isparta Merkez (1050 m, -1.8°C) vs LTFC Keçiborlu Çanağı (864 m, -10.2°C)
    const ispartaStations = [
      {
        stationId: 17240,
        provinceCode: "TR-32" as const,
        name: "Isparta Bölge",
        lat: 37.7848,
        lon: 30.5679,
        elevationM: 1050,
        tempC: -1.8
      },
      {
        stationId: "ICAO_LTFC",
        icaoId: "LTFC",
        provinceCode: "TR-32" as const,
        name: "Süleyman Demirel Havalimanı",
        lat: 37.8554,
        lon: 30.3684,
        elevationM: 864,
        tempC: -10.2
      }
    ];
    const ispartaCenterSolved = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_32,
      target: {
        lat: PROVINCE_SPEC_TR_32.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_32.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_32.primaryCenter.demVerifiedElevationM
      },
      drivers: calmFrostNightDrivers,
      stations: ispartaStations
    });
    expect(ispartaCenterSolved).not.toBeNull();
    const ispartaLtfcContrib = ispartaCenterSolved!.contributions.find(
      (c) => c.stationId === "ICAO_LTFC"
    )!;
    expect(ispartaLtfcContrib.usedColdBasinUnbias).toBe(true);
    expect(ispartaLtfcContrib.normalizedWeight).toBeLessThanOrEqual(0.05);
    expect(ispartaCenterSolved!.tempC).toBeGreaterThan(-2.2);

    // Keçiborlu/LTFC çanağı doğrudan seçildiğinde ise yerel -10.2°C ayazını tam sadakatle korur
    const keciborluLocalSolved = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_32,
      target: {
        lat: 37.8554,
        lon: 30.3684,
        elevationM: 864,
        subBasinId: "KECIBORLU_AIRPORT_FROST_BASIN"
      },
      drivers: calmFrostNightDrivers,
      stations: ispartaStations
    });
    expect(keciborluLocalSolved).not.toBeNull();
    expect(keciborluLocalSolved!.tempC).toBeLessThan(-9.0);

    // 5) TR-43 Kütahya Merkez (969 m, -2.0°C) vs LTBZ Zafer (1011 m, -11.4°C) + Altıntaş 18093 (1021 m, -10.8°C)
    const kutahyaStations = [
      {
        stationId: 17155,
        provinceCode: "TR-43" as const,
        name: "Kütahya Merkez",
        lat: 39.4171,
        lon: 29.9891,
        elevationM: 969,
        tempC: -2.0
      },
      {
        stationId: "ICAO_LTBZ",
        icaoId: "LTBZ",
        provinceCode: "TR-43" as const,
        name: "Zafer Havalimanı",
        lat: 39.1114,
        lon: 30.13,
        elevationM: 1011,
        tempC: -11.4
      },
      {
        stationId: 18093,
        provinceCode: "TR-43" as const,
        name: "Altıntaş",
        lat: 39.0594,
        lon: 30.0967,
        elevationM: 1021,
        tempC: -10.8
      }
    ];
    const kutahyaCenterSolved = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_43,
      target: {
        lat: PROVINCE_SPEC_TR_43.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_43.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_43.primaryCenter.demVerifiedElevationM
      },
      drivers: calmFrostNightDrivers,
      stations: kutahyaStations
    });
    expect(kutahyaCenterSolved).not.toBeNull();
    const ltbzContrib = kutahyaCenterSolved!.contributions.find(
      (c) => c.stationId === "ICAO_LTBZ"
    )!;
    const altintasContrib = kutahyaCenterSolved!.contributions.find(
      (c) => c.stationId === 18093
    )!;
    expect(ltbzContrib.usedColdBasinUnbias).toBe(true);
    expect(ltbzContrib.normalizedWeight).toBeLessThanOrEqual(0.03);
    expect(altintasContrib.normalizedWeight).toBeLessThanOrEqual(0.03);
    expect(kutahyaCenterSolved!.tempC).toBeGreaterThan(-2.3);
  });

  it("[AUD02-DEF-00] Göller Yöresi (TR-32 Eğirdir/Beyşehir & TR-15 Burdur/Salda) ve İç Batı Anadolu (TR-03, TR-43) 360° tüm kış rüzgâr yönlerinde sıfır sahte DEK ('none') üretir", () => {
    for (const spec of [
      PROVINCE_SPEC_TR_03,
      PROVINCE_SPEC_TR_15,
      PROVINCE_SPEC_TR_32,
      PROVINCE_SPEC_TR_43
    ]) {
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);
    }

    const winterSweepTargets: ReadonlyArray<{
      label: string;
      spec: ProvinceSpec;
      lat: number;
      lon: number;
      elevationM: number;
      subBasinId: string;
    }> = [
      {
        label: "TR-32 Isparta Merkez (1050 m)",
        spec: PROVINCE_SPEC_TR_32,
        lat: PROVINCE_SPEC_TR_32.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_32.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_32.primaryCenter.demVerifiedElevationM,
        subBasinId: "ISPARTA_CENTRAL_PLATEAU"
      },
      {
        label: "TR-32 Eğirdir Göl Kıyısı (920 m)",
        spec: PROVINCE_SPEC_TR_32,
        lat: 37.874,
        lon: 30.85,
        elevationM: 920,
        subBasinId: "EGIRDIR_GELENDOST_ORCHARD_SHORE"
      },
      {
        label: "TR-32 Yenişarbademli – Beyşehir Batı Kıyısı (1169 m)",
        spec: PROVINCE_SPEC_TR_32,
        lat: 37.7181,
        lon: 31.4056,
        elevationM: 1169,
        subBasinId: "YALVAC_SARKIKARAAGAC_BASIN"
      },
      {
        label: "TR-32 Dedegöl Dağı Zirve (2992 m)",
        spec: PROVINCE_SPEC_TR_32,
        lat: 37.705,
        lon: 31.295,
        elevationM: 2992,
        subBasinId: "DAVRAZ_DEDEGOL_ALPINE"
      },
      {
        label: "TR-15 Burdur Merkez (950 m)",
        spec: PROVINCE_SPEC_TR_15,
        lat: PROVINCE_SPEC_TR_15.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_15.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_15.primaryCenter.demVerifiedElevationM,
        subBasinId: "BURDUR_TECTONIC_LAKE_BASIN"
      },
      {
        label: "TR-15 Yeşilova – Salda Kıyısı (1206 m)",
        spec: PROVINCE_SPEC_TR_15,
        lat: 37.5006,
        lon: 29.7408,
        elevationM: 1206,
        subBasinId: "TEFENNI_YESILOVA_HIGH_PLATEAU"
      },
      {
        label: "TR-03 Afyonkarahisar Merkez (1034 m)",
        spec: PROVINCE_SPEC_TR_03,
        lat: PROVINCE_SPEC_TR_03.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_03.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_03.primaryCenter.demVerifiedElevationM,
        subBasinId: "AFYON_AKARCAY_SNOW_BASIN"
      },
      {
        label: "TR-43 Kütahya Merkez (969 m)",
        spec: PROVINCE_SPEC_TR_43,
        lat: PROVINCE_SPEC_TR_43.primaryCenter.lat,
        lon: PROVINCE_SPEC_TR_43.primaryCenter.lon,
        elevationM: PROVINCE_SPEC_TR_43.primaryCenter.demVerifiedElevationM,
        subBasinId: "KUTAHYA_CENTRAL_PLAIN"
      }
    ];

    for (const target of winterSweepTargets) {
      for (let windDirDeg = 0; windDirDeg < 360; windDirDeg += 5) {
        const dekRes = evaluateSeaEffectSnow({
          lat: target.lat,
          lon: target.lon,
          provinceCode: target.spec.provinceCode,
          waterBodies: target.spec.waterBodies,
          liveWaterTempC: 8.5,
          temp850hPa: -14.0,
          temp700hPa: -22.0,
          surfaceTempC: -1.5,
          windSpeedKmh: 32,
          windDirDeg,
          precipMmHr: 1.2,
          elevationM: target.elevationM,
          subBasinId: target.subBasinId,
          coastalDistanceKm: 2.0,
          month: 1
        });
        expect(
          dekRes.status,
          `False DEK (${dekRes.status}) fired at ${target.label} for windDirDeg=${windDirDeg}°`
        ).toBe("none");
      }
    }
  });

  it("TR_NATIONAL_CATALOG onarılmış ilçe ve zirve kayıtları (Dedegöl 2992m, Murat Dağı, Davraz, Salda/Yeşilova vb.) doğru alt-havzalara çözümlenir", () => {
    const specByCode: Readonly<Record<TrProvinceCode, ProvinceSpec>> = {
      "TR-03": PROVINCE_SPEC_TR_03,
      "TR-15": PROVINCE_SPEC_TR_15,
      "TR-32": PROVINCE_SPEC_TR_32,
      "TR-43": PROVINCE_SPEC_TR_43
    } as Record<TrProvinceCode, ProvinceSpec>;

    const spotlightCatalogExpectations: ReadonlyArray<{
      query: string;
      provinceCode: TrProvinceCode;
      expectedSubBasinId: string;
      minElevationM?: number;
      exactElevationM?: number;
    }> = [
      // Alpin zirve ve kayak merkezleri
      {
        query: "Dedegöl Dağı Zirve",
        provinceCode: "TR-32",
        expectedSubBasinId: "DAVRAZ_DEDEGOL_ALPINE",
        exactElevationM: 2992
      },
      {
        query: "Davraz Kayak Merkezi",
        provinceCode: "TR-32",
        expectedSubBasinId: "DAVRAZ_DEDEGOL_ALPINE",
        exactElevationM: 1951
      },
      {
        query: "Murat Dağı Kayak Merkezi",
        provinceCode: "TR-43",
        expectedSubBasinId: "MURAT_AKDAG_ALPINE",
        exactElevationM: 1850
      },
      {
        query: "Salda Kayak Merkezi",
        provinceCode: "TR-15",
        expectedSubBasinId: "ESELER_SOGUT_ALPINE",
        exactElevationM: 1810
      },
      // TR-32 Isparta & Göller
      {
        query: "Isparta",
        provinceCode: "TR-32",
        expectedSubBasinId: "ISPARTA_CENTRAL_PLATEAU",
        exactElevationM: 1050
      },
      {
        query: "Eğirdir",
        provinceCode: "TR-32",
        expectedSubBasinId: "EGIRDIR_GELENDOST_ORCHARD_SHORE",
        minElevationM: 900
      },
      {
        query: "Sütçüler",
        provinceCode: "TR-32",
        expectedSubBasinId: "SUTCULER_AKSU_OROG_POCKET"
      },
      {
        query: "Keçiborlu",
        provinceCode: "TR-32",
        expectedSubBasinId: "KECIBORLU_AIRPORT_FROST_BASIN"
      },
      {
        query: "Yalvaç",
        provinceCode: "TR-32",
        expectedSubBasinId: "YALVAC_SARKIKARAAGAC_BASIN"
      },
      // TR-15 Burdur & Salda/Tefenni
      {
        query: "Yeşilova",
        provinceCode: "TR-15",
        expectedSubBasinId: "TEFENNI_YESILOVA_HIGH_PLATEAU",
        minElevationM: 1140
      },
      {
        query: "Bucak",
        provinceCode: "TR-15",
        expectedSubBasinId: "BUCAK_CELTIKCI_CORRIDOR"
      },
      {
        query: "Gölhisar",
        provinceCode: "TR-15",
        expectedSubBasinId: "GOLHISAR_ALTINYAYLA_BASIN"
      },
      // TR-03 Afyonkarahisar
      {
        query: "Dinar",
        provinceCode: "TR-03",
        expectedSubBasinId: "DINAR_SANDIKLI_WEST_STEP"
      },
      {
        query: "Emirdağ",
        provinceCode: "TR-03",
        expectedSubBasinId: "EMIRDAG_NORTH_STEPPE"
      },
      {
        query: "Sandıklı",
        provinceCode: "TR-03",
        expectedSubBasinId: "DINAR_SANDIKLI_WEST_STEP"
      },
      {
        query: "Bolvadin",
        provinceCode: "TR-03",
        expectedSubBasinId: "EBER_AKSEHIR_FOG_BASIN"
      },
      // TR-43 Kütahya
      {
        query: "Simav",
        provinceCode: "TR-43",
        expectedSubBasinId: "SIMAV_GEDIZ_WARM_GRABEN"
      },
      {
        query: "Gediz",
        provinceCode: "TR-43",
        expectedSubBasinId: "SIMAV_GEDIZ_WARM_GRABEN"
      },
      {
        query: "Domaniç",
        provinceCode: "TR-43",
        expectedSubBasinId: "DOMANIC_NORTH_BARRIER_SLOPE"
      },
      {
        query: "Tavşanlı",
        provinceCode: "TR-43",
        expectedSubBasinId: "TAVSANLI_EMET_WEST_PLATEAU"
      },
      {
        query: "Altıntaş",
        provinceCode: "TR-43",
        expectedSubBasinId: "ALTINTAS_ZAFER_FROST_BASIN"
      }
    ];

    for (const item of spotlightCatalogExpectations) {
      const hits = searchTrNationalCatalog(item.query, {
        provinceHint: item.provinceCode,
        limit: 10
      });
      const entry = hits.find((h) => h.provinceCode === item.provinceCode);
      expect(entry, `Missing catalog entry for '${item.query}' (${item.provinceCode})`).toBeDefined();
      if (item.exactElevationM !== undefined) {
        expect(entry!.elevationM).toBe(item.exactElevationM);
      }
      if (item.minElevationM !== undefined) {
        expect(entry!.elevationM).toBeGreaterThanOrEqual(item.minElevationM);
      }

      const spec = specByCode[item.provinceCode];
      const meta = resolveProvinceTargetMetadata(spec, {
        lat: entry!.lat,
        lon: entry!.lon,
        elevationM: entry!.elevationM
      });
      expect(
        meta.subBasinId,
        `${item.provinceCode} '${entry!.name}' (${entry!.elevationM}m) resolved to '${meta.subBasinId}' instead of '${item.expectedSubBasinId}'`
      ).toBe(item.expectedSubBasinId);
      expect(meta.targetSeaMaritimityIndex).toBe(0);
    }

    // Dört ildeki tüm ulusal katalog kayıtları geçerli alt-havzaya ve kendi ADM1 iline düşer
    expect(TR_NATIONAL_CATALOG.length).toBeGreaterThanOrEqual(1100);
    for (const code of ["TR-03", "TR-15", "TR-32", "TR-43"] as const) {
      const spec = specByCode[code];
      const validSubBasins = new Set(spec.subBasins.map((sb) => sb.id));
      const entries = getTrCatalogByProvince(code);
      expect(entries.length).toBeGreaterThanOrEqual(11);
      for (const e of entries) {
        expect(e.elevationM).toBeGreaterThan(350);
        const adm1 = resolveProvinceCode({
          lat: e.lat,
          lon: e.lon,
          admin1: e.provinceName,
          countryCode: "TR"
        });
        expect(adm1.provinceCode).toBe(code);
        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: e.lat,
          lon: e.lon,
          elevationM: e.elevationM
        });
        expect(validSubBasins.has(resolved.subBasinId)).toBe(true);
        expect(resolved.centerSeaMaritimityIndex).toBe(0);
        expect(resolved.targetSeaMaritimityIndex).toBe(0);
      }
    }
  });
});
