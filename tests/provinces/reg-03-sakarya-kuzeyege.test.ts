import { describe, expect, it } from "vitest";
import { TR_NATIONAL_CATALOG } from "../../lib/provinces/catalog-1102";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  computeProvinceSeaMaritimityIndex,
  computeSubBasinEdgeDistanceKm,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  computeSectorAlignmentCos,
  evaluateProvinceWaterBodyRegime,
  type ProvinceLiveStationObs
} from "../../lib/provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_11_DEFAULT, {
  PROVINCE_SPEC_TR_11,
  SPEC_TR_11
} from "../../lib/provinces/specs/tr-11";
import PROVINCE_SPEC_TR_35_DEFAULT, {
  PROVINCE_SPEC_TR_35,
  SPEC_TR_35
} from "../../lib/provinces/specs/tr-35";
import PROVINCE_SPEC_TR_45_DEFAULT, {
  PROVINCE_SPEC_TR_45,
  SPEC_TR_45
} from "../../lib/provinces/specs/tr-45";
import PROVINCE_SPEC_TR_54_DEFAULT, {
  PROVINCE_SPEC_TR_54,
  SPEC_TR_54
} from "../../lib/provinces/specs/tr-54";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";

const REG_03_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_11,
  PROVINCE_SPEC_TR_35,
  PROVINCE_SPEC_TR_45,
  PROVINCE_SPEC_TR_54
];

const SPEC_BY_CODE: Readonly<Record<string, ProvinceSpec>> = {
  "TR-11": SPEC_TR_11,
  "TR-35": SPEC_TR_35,
  "TR-45": SPEC_TR_45,
  "TR-54": SPEC_TR_54
};

describe("Wave 3A — REG-03 (TR-11 Bilecik, TR-35 İzmir, TR-45 Manisa, TR-54 Sakarya)", () => {
  it("validates structural invariants, default/SPEC_TR_XX exports, symmetric barrier matrices, 9-point stencils, and ADM1 polygon lock across all 4 specs", () => {
    expect(PROVINCE_SPEC_TR_11_DEFAULT).toBe(PROVINCE_SPEC_TR_11);
    expect(PROVINCE_SPEC_TR_35_DEFAULT).toBe(PROVINCE_SPEC_TR_35);
    expect(PROVINCE_SPEC_TR_45_DEFAULT).toBe(PROVINCE_SPEC_TR_45);
    expect(PROVINCE_SPEC_TR_54_DEFAULT).toBe(PROVINCE_SPEC_TR_54);

    expect(SPEC_TR_11).toBe(PROVINCE_SPEC_TR_11);
    expect(SPEC_TR_35).toBe(PROVINCE_SPEC_TR_35);
    expect(SPEC_TR_45).toBe(PROVINCE_SPEC_TR_45);
    expect(SPEC_TR_54).toBe(PROVINCE_SPEC_TR_54);

    for (const spec of REG_03_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.curatedSubLocations.length).toBeGreaterThanOrEqual(4);

      const knots = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(knots[0]).toBeLessThan(knots[1]);
      expect(knots[1]).toBeLessThan(knots[2]);
      expect(knots[2]).toBeLessThan(knots[3]);
      expect(knots[3]).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);

      const subBasinIds = new Set(spec.subBasins.map((sb) => sb.id));
      expect(subBasinIds.has(spec.primaryCenter.subBasinId)).toBe(true);

      // Symmetric barrier coupling matrix with 1.0 diagonal
      for (const idA of subBasinIds) {
        expect(spec.barrierCouplingMatrix[idA]?.[idA]).toBe(1.0);
        for (const idB of subBasinIds) {
          const wAB = spec.barrierCouplingMatrix[idA]?.[idB];
          const wBA = spec.barrierCouplingMatrix[idB]?.[idA];
          expect(typeof wAB).toBe("number");
          expect(wAB).toBeGreaterThan(0);
          expect(wAB).toBeLessThanOrEqual(1.0);
          expect(wAB).toBeCloseTo(wBA ?? -1, 6);
        }
      }

      // Every stationOverride references a valid sub-basin & resolves inside spec.provinceCode
      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subBasinIds.has(ov.subBasinId)).toBe(true);
        if (ov.lat !== undefined && ov.lon !== undefined) {
          const geo = resolveProvinceCode({
            lat: ov.lat,
            lon: ov.lon,
            admin1: spec.nameTr,
            countryCode: "TR"
          });
          expect(geo.provinceCode).toBe(spec.provinceCode);
        }
      }

      // Primary center, curatedSubLocations & terrestrial stencil points must resolve strictly to spec.provinceCode
      const primaryGeoNoHint = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(primaryGeoNoHint.provinceCode).toBe(spec.provinceCode);

      for (const sub of spec.curatedSubLocations) {
        const subGeoNoHint = resolveProvinceCode({ lat: sub.lat, lon: sub.lon });
        expect(subGeoNoHint.provinceCode).toBe(spec.provinceCode);
      }

      for (const pt of spec.stencil9Points) {
        if (pt.role === "marine_upwind") continue;
        const geo = resolveProvinceCode({
          lat: pt.lat,
          lon: pt.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(geo.provinceCode).toBe(spec.provinceCode);
      }
    }

    // AUD01-DEFECT-03 lock: TR-11 Bozüyük escarpment windward upslope and rainShadow sectors never overlap
    const tr11Barrier = SPEC_TR_11.directionalBarriers[0];
    expect(tr11Barrier.id).toBe("TR11_BOZUYUK_ANATOLIAN_ESCARPMENT");
    for (let deg = 0; deg < 360; deg += 5) {
      const uIn = computeSectorAlignmentCos(
        deg,
        tr11Barrier.upslopeSpec.windFromSectorDeg.fromDeg,
        tr11Barrier.upslopeSpec.windFromSectorDeg.toDeg
      ).inside;
      const rsIn = computeSectorAlignmentCos(
        deg,
        tr11Barrier.rainShadowSpec!.shadowedWindFromSectorDeg.fromDeg,
        tr11Barrier.rainShadowSpec!.shadowedWindFromSectorDeg.toDeg
      ).inside;
      expect(uIn && rsIn).toBe(false);
    }
  });

  it("captures İzmir (TR-35) afternoon İmbat cooling + LTBJ Cumaovası cold-basin decoupling vs Manisa (TR-45) Spil-sheltered Gediz summer heat & winter inversion", () => {
    // 1. Metadata & calibration contracts
    expect(PROVINCE_SPEC_TR_35.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_35.primaryCenter.wmoId).toBe("17220");
    expect(PROVINCE_SPEC_TR_35.icaoWhitelist).toEqual(["LTBJ"]);
    expect(PROVINCE_SPEC_TR_35.waterBodies[0].seaBreezeSpec.maxCoolingAmplitudeC).toBeGreaterThanOrEqual(
      3.0
    );

    expect(PROVINCE_SPEC_TR_45.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_45.primaryCenter.wmoId).toBeUndefined();
    expect(PROVINCE_SPEC_TR_45.icaoWhitelist).toEqual([]);
    expect(PROVINCE_SPEC_TR_45.waterBodies).toHaveLength(0);
    expect(PROVINCE_SPEC_TR_45.inversionAndWedgeSpec.basinFloorElevationM).toBe(71);
    expect(PROVINCE_SPEC_TR_45.qcAndMosBounds.maxPlausibleTempC).toBe(48);

    // 2. Summer July 15:00 afternoon WNW (295°) İmbat sea breeze comparison: Konak vs Ödemiş vs Manisa Gediz
    const konakTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_35, {
      lat: 38.4292,
      lon: 27.1317,
      elevationM: 5,
      subBasinId: "TR35_INNER_BAY_URBAN_CORE"
    });
    const odemisTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_35, {
      lat: 38.2157,
      lon: 27.9642,
      elevationM: 111,
      subBasinId: "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"
    });
    const manisaTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_45, {
      lat: 38.6153,
      lon: 27.4049,
      elevationM: 71,
      subBasinId: "TR45_GEDIZ_GRABEN_FLOOR"
    });

    const imbatDrivers = {
      localHour: 15,
      month: 7,
      isNight: false,
      cloudCoverPct: 5,
      wind10mDirDeg: 295, // Classic WNW İzmir Körfezi İmbat!
      wind10mSpeedKmh: 20,
      liveWaterTempsByIdC: { TR35_IZMIR_GULF_AEGEAN: 24.5 }
    };

    const konakMicro = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_35,
      target: konakTarget,
      drivers: imbatDrivers,
      ambientTempC: 35.5
    });
    const odemisMicro = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_35,
      target: odemisTarget,
      drivers: imbatDrivers,
      ambientTempC: 38.0
    });
    const manisaMicro = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_45,
      target: manisaTarget,
      drivers: imbatDrivers,
      ambientTempC: 38.5
    });

    // Konak receives strong İmbat cooling; Ödemiş (>70 km inland) decays to ~0; Manisa behind Spil gets strictly 0!
    expect(konakMicro.seaBreezeOffsetC).toBeLessThan(-2.5);
    expect(Math.abs(odemisMicro.seaBreezeOffsetC)).toBeLessThan(0.05);
    expect(manisaMicro.seaBreezeOffsetC).toBe(0);

    // Extreme 47.4°C Gediz heatwave observation is accepted in Manisa (maxPlausibleTempC: 48)
    const manisaExtremeHeatSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_45,
      target: {
        lat: 38.6153,
        lon: 27.4049,
        elevationM: 71,
        subBasinId: "TR45_GEDIZ_GRABEN_FLOOR"
      },
      stations: [
        {
          stationId: 17186,
          provinceCode: "TR-45",
          lat: 38.6153,
          lon: 27.4049,
          elevationM: 71,
          tempC: 47.4,
          relHumidityPct: 16,
          windSpeedKmh: 12,
          windDirDeg: 90
        },
        // Attempted İzmir coastal 17220 cross-border leak must be rejected!
        {
          stationId: 17220,
          provinceCode: "TR-35",
          lat: 38.3949,
          lon: 27.0819,
          elevationM: 25,
          tempC: 33.2,
          relHumidityPct: 58
        }
      ],
      drivers: imbatDrivers
    });
    expect(manisaExtremeHeatSurface).not.toBeNull();
    expect(manisaExtremeHeatSurface!.rejectedCrossBorderCount).toBe(1);
    expect(manisaExtremeHeatSurface!.tempC).toBeGreaterThan(46.5);

    // 3. Clear winter night (04:00): İzmir LTBJ Cumaovası frost hollow (+1.0°C) vs Konak urban UHI (+7.5°C)
    //    plus Chios (LGHI) foreign Greek island METAR rejection!
    const izmirWinterNight = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_35,
      target: {
        lat: 38.4049,
        lon: 27.1895,
        elevationM: 25,
        subBasinId: "TR35_INNER_BAY_URBAN_CORE"
      },
      stations: [
        {
          stationId: 17220,
          provinceCode: "TR-35",
          name: "İzmir Konak",
          lat: 38.3949,
          lon: 27.0819,
          elevationM: 25,
          tempC: 7.5,
          relHumidityPct: 72,
          windSpeedKmh: 5,
          windDirDeg: 110
        },
        {
          stationId: "LTBJ",
          icaoId: "LTBJ",
          provinceCode: "TR-35",
          name: "Adnan Menderes Cumaovası",
          lat: 38.2924,
          lon: 27.157,
          elevationM: 125,
          tempC: 1.0,
          relHumidityPct: 92,
          windSpeedKmh: 3,
          windDirDeg: 0
        },
        {
          stationId: "LGHI",
          icaoId: "LGHI",
          provinceCode: "GLOBAL",
          name: "Chios Airport (Greece)",
          lat: 38.343,
          lon: 26.14,
          elevationM: 5,
          tempC: 11.2
        }
      ],
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mDirDeg: 90,
        wind10mSpeedKmh: 5
      }
    });

    expect(izmirWinterNight).not.toBeNull();
    expect(izmirWinterNight!.rejectedCrossBorderCount).toBe(1);
    expect(izmirWinterNight!.tempC).toBeGreaterThan(6.6);
    const ltbjContrib = izmirWinterNight!.contributions.find((c) => c.stationId === "LTBJ");
    expect(ltbjContrib).toBeDefined();
    expect(ltbjContrib!.usedColdBasinUnbias).toBe(true);
    expect(ltbjContrib!.normalizedWeight).toBeLessThan(0.15);

    // 4. Çeşme Etesian/Poyraz Venturi acceleration (015° NNE)
    const cesmeVenturi = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_35.venturiCorridors,
      targetLat: 38.3036,
      targetLon: 26.3724,
      windDirDeg: 15,
      windSpeedKmh: 28
    });
    expect(cesmeVenturi.speedMultiplier).toBeGreaterThan(1.3);
    expect(cesmeVenturi.suppressesNocturnalInversion).toBe(true);

    // 5. Manisa Gediz Graben clear winter night radiation inversion (+4.5 °C/km across Gediz -> Spil)
    const manisaWinterStations: ProvinceLiveStationObs[] = [
      {
        stationId: 18051,
        provinceCode: "TR-45",
        name: "Saruhanlı Gediz",
        lat: 38.738,
        lon: 27.5745,
        elevationM: 37,
        tempC: -1.8,
        relHumidityPct: 96
      },
      {
        stationId: 17186,
        provinceCode: "TR-45",
        name: "Manisa Merkez",
        lat: 38.6153,
        lon: 27.4049,
        elevationM: 71,
        tempC: -0.6,
        relHumidityPct: 93
      },
      {
        stationId: 17771,
        provinceCode: "TR-45",
        name: "Spil Dağı Atalanı",
        lat: 38.5539,
        lon: 27.4485,
        elevationM: 1238,
        tempC: 4.6,
        relHumidityPct: 58
      }
    ];
    const manisaProfile = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_45,
      stations: manisaWinterStations,
      isNight: true,
      cloudCoverPct: 8,
      wind10mSpeedKmh: 4
    });
    expect(manisaProfile.boundaryLayerState).toBe("STRONG_INVERSION");
    expect(manisaProfile.lowerPoolLapseCPerKm).toBeGreaterThan(3.0);
    expect(manisaProfile.inversionStrengthC).toBeGreaterThan(1.2);
  });

  it("models Sakarya (TR-54) 380 km Black Sea DEK upslope vs Geyve Strait rain-shadow/Venturi and blocks Kocaeli LTBQ", () => {
    expect(PROVINCE_SPEC_TR_54.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_54.primaryCenter.wmoId).toBe("17069");
    expect(PROVINCE_SPEC_TR_54.icaoWhitelist).toEqual([]);
    expect(PROVINCE_SPEC_TR_54.inversionAndWedgeSpec.basinFloorElevationM).toBe(31);
    expect(PROVINCE_SPEC_TR_54.waterBodies[0].effectiveFetchKm).toBe(380);
    expect(PROVINCE_SPEC_TR_54.waterBodies[1].kind).toBe("fresh_lake");

    // Northerly Karadeniz DEK / Poyraz-Yıldız (010° at 38 km/h): Karasu upslope vs Geyve rain-shadow!
    const karasuTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_54, {
      lat: 41.1113,
      lon: 30.6901,
      elevationM: 8,
      subBasinId: "TR54_KARASU_BLACKSEA_COAST"
    });
    const geyveTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_54, {
      lat: 40.5214,
      lon: 30.296,
      elevationM: 100,
      subBasinId: "TR54_GEYVE_PAMUKOVA_GORGE"
    });

    const dekDrivers = {
      localHour: 10,
      month: 1,
      isNight: false,
      cloudCoverPct: 95,
      wind850DirDeg: 10,
      wind850SpeedKmh: 38,
      wind10mDirDeg: 5,
      wind10mSpeedKmh: 28,
      liveWaterTempsByIdC: { TR54_WESTERN_BLACK_SEA: 9.5 }
    };

    const karasuBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_54,
      target: karasuTarget,
      drivers: dekDrivers
    });
    const geyveBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_54,
      target: geyveTarget,
      drivers: dekDrivers
    });

    expect(karasuBarrier.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(karasuBarrier.precipMultiplier).toBeGreaterThan(1.3);
    expect(geyveBarrier.activeRegime).toBe("RAIN_SHADOW");
    expect(geyveBarrier.precipMultiplier).toBeLessThan(0.8);

    // Geyve Strait Venturi channel (195° SSW Lodos jet)
    const geyveVenturi = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_54.venturiCorridors,
      targetLat: 40.585,
      targetLon: 30.315,
      windDirDeg: 195,
      windSpeedKmh: 26
    });
    expect(geyveVenturi.speedMultiplier).toBeGreaterThan(1.2);
    expect(geyveVenturi.suppressesNocturnalInversion).toBe(true);

    // Zero Kocaeli (TR-41 / LTBQ) cross-border leakage into Adapazarı
    const sakaryaSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_54,
      target: {
        lat: 40.7676,
        lon: 30.3934,
        elevationM: 31,
        subBasinId: "TR54_ADAPAZARI_ALLUVIAL_PLAIN"
      },
      stations: [
        {
          stationId: 17069,
          provinceCode: "TR-54",
          name: "Adapazarı",
          lat: 40.7676,
          lon: 30.3934,
          elevationM: 31,
          tempC: 4.2,
          relHumidityPct: 94
        },
        {
          stationId: "LTBQ",
          icaoId: "LTBQ",
          provinceCode: "TR-41",
          name: "Kocaeli Cengiz Topel",
          lat: 40.735,
          lon: 30.083,
          elevationM: 55,
          tempC: 9.8
        }
      ],
      drivers: {
        localHour: 5,
        month: 12,
        isNight: true,
        cloudCoverPct: 20,
        wind10mSpeedKmh: 4
      }
    });
    expect(sakaryaSurf).not.toBeNull();
    expect(sakaryaSurf!.rejectedCrossBorderCount).toBe(1);
    expect(sakaryaSurf!.contributions).toHaveLength(1);
    expect(sakaryaSurf!.contributions[0].stationId).toBe(17069);
  });

  it("enforces Bilecik (TR-11) 35 km Osmaneli (96 m) -> Bozüyük (754 m) escarpment contrast and 100% blocks Bursa (TR-16) & Eskişehir (TR-26) leakage", () => {
    expect(PROVINCE_SPEC_TR_11.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_11.primaryCenter.wmoId).toBeUndefined();
    expect(PROVINCE_SPEC_TR_11.primaryCenter.lat).toBeCloseTo(40.1414, 4);
    expect(PROVINCE_SPEC_TR_11.primaryCenter.lon).toBeCloseTo(29.9772, 4);
    expect(PROVINCE_SPEC_TR_11.primaryCenter.demVerifiedElevationM).toBe(539);
    expect(PROVINCE_SPEC_TR_11.waterBodies).toHaveLength(0);
    expect(PROVINCE_SPEC_TR_11.icaoWhitelist).toEqual([]);

    const mixedStations: ProvinceLiveStationObs[] = [
      // Valid TR-11 Bilecik stations across the 35 km step
      {
        stationId: 18087,
        provinceCode: "TR-11",
        name: "Osmaneli (Sakarya Boğazı)",
        lat: 40.3628,
        lon: 30.0064,
        elevationM: 96,
        tempC: 6.2,
        relHumidityPct: 78
      },
      {
        stationId: 17120,
        provinceCode: "TR-11",
        name: "Bilecik Merkez",
        lat: 40.1414,
        lon: 29.9772,
        elevationM: 539,
        tempC: 1.8,
        relHumidityPct: 84
      },
      {
        stationId: 17702,
        provinceCode: "TR-11",
        name: "Bozüyük",
        lat: 39.9039,
        lon: 30.0525,
        elevationM: 754,
        tempC: -2.4,
        relHumidityPct: 88,
        snowDepthCm: 8
      },
      {
        stationId: 17701,
        provinceCode: "TR-11",
        name: "Pazaryeri",
        lat: 39.9938,
        lon: 29.9114,
        elevationM: 825,
        tempC: -3.6,
        relHumidityPct: 90,
        snowDepthCm: 12
      },
      // Attempted neighbor leaks from Bursa (TR-16) & Eskişehir (TR-26) — MUST BE 100% REJECTED!
      {
        stationId: "LTBR",
        icaoId: "LTBR",
        provinceCode: "TR-16",
        name: "Bursa Yenişehir Havalimanı",
        lat: 40.2553,
        lon: 29.5625,
        elevationM: 233,
        tempC: 9.5
      },
      {
        stationId: 17984,
        provinceCode: "TR-16",
        name: "Bursa İnegöl",
        lat: 40.0657,
        lon: 29.5619,
        elevationM: 290,
        tempC: 8.8
      },
      {
        stationId: 17116,
        provinceCode: "TR-16",
        name: "Bursa Merkez",
        lat: 40.2308,
        lon: 29.0133,
        elevationM: 100,
        tempC: 11.4
      },
      {
        stationId: "LTBY",
        icaoId: "LTBY",
        provinceCode: "TR-26",
        name: "Eskişehir Anadolu Havalimanı",
        lat: 39.81,
        lon: 30.52,
        elevationM: 787,
        tempC: -9.5
      },
      {
        stationId: 17126,
        provinceCode: "TR-26",
        name: "Eskişehir Bölge",
        lat: 39.7656,
        lon: 30.5502,
        elevationM: 801,
        tempC: -8.9
      }
    ];

    const drivers = {
      localHour: 8,
      month: 1,
      isNight: false,
      cloudCoverPct: 75,
      wind10mDirDeg: 25,
      wind10mSpeedKmh: 16,
      hasSnowpack: true
    };

    const osmaneliRes = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_11,
      target: {
        lat: 40.3628,
        lon: 30.0064,
        elevationM: 96,
        subBasinId: "TR11_OSMANELI_SAKARYA_GORGE"
      },
      stations: mixedStations,
      drivers
    });
    const bozuyukRes = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_11,
      target: {
        lat: 39.9039,
        lon: 30.0525,
        elevationM: 754,
        subBasinId: "TR11_BOZUYUK_PAZARYERI_PLATEAU"
      },
      stations: mixedStations,
      drivers
    });

    expect(osmaneliRes).not.toBeNull();
    expect(bozuyukRes).not.toBeNull();

    // All 5 Bursa (TR-16) and Eskişehir (TR-26) stations must be strictly rejected!
    expect(osmaneliRes!.rejectedCrossBorderCount).toBe(5);
    expect(bozuyukRes!.rejectedCrossBorderCount).toBe(5);
    for (const c of [...osmaneliRes!.contributions, ...bozuyukRes!.contributions]) {
      expect(c.provinceCode).toBe("TR-11");
    }

    // Sharp 35 km step preserved: Osmaneli Sakarya Gorge > +5.5°C while Bozüyük Plateau < -1.8°C!
    expect(osmaneliRes!.tempC).toBeGreaterThan(5.5);
    expect(bozuyukRes!.tempC).toBeLessThan(-1.8);
    expect(osmaneliRes!.tempC - bozuyukRes!.tempC).toBeGreaterThan(7.5);
  });

  it("resolves 100% of TR_NATIONAL_CATALOG districts, centers, and summits across TR-11, TR-35, TR-45, and TR-54 into exact physical sub-basins while preserving AUD01-DEFECT-01", () => {
    // 1. Unhinted primaryCenter lookup must resolve strictly to spec.primaryCenter.subBasinId (AUD01-DEFECT-01)
    for (const spec of REG_03_SPECS) {
      const resolvedPc = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(resolvedPc.subBasinId).toBe(spec.primaryCenter.subBasinId);
    }

    // 2. Every TR_NATIONAL_CATALOG entry in TR-11, TR-35, TR-45, TR-54 must land directly inside its physical sub-basin bbox (edgeDistKm === 0)
    const reg03CatalogEntries = TR_NATIONAL_CATALOG.filter((e) =>
      Object.prototype.hasOwnProperty.call(SPEC_BY_CODE, e.provinceCode)
    );
    expect(reg03CatalogEntries.length).toBeGreaterThanOrEqual(77);

    const resolvedByKey = new Map<string, string>();
    for (const entry of reg03CatalogEntries) {
      const spec = SPEC_BY_CODE[entry.provinceCode]!;
      const resolved = resolveProvinceTargetMetadata(spec, {
        lat: entry.lat,
        lon: entry.lon,
        elevationM: entry.elevationM
      });
      const matchedSb = spec.subBasins.find((sb) => sb.id === resolved.subBasinId);
      expect(
        matchedSb,
        `Missing subBasin ${resolved.subBasinId} for ${entry.provinceCode} ${entry.name}`
      ).toBeDefined();

      const edgeDistKm = computeSubBasinEdgeDistanceKm(
        entry.lat,
        entry.lon,
        matchedSb!.polygonOrBbox
      );
      expect(
        edgeDistKm,
        `Catalog entry ${entry.provinceCode}:${entry.name} fell outside ${matchedSb!.id} by ${edgeDistKm.toFixed(2)} km`
      ).toBe(0);

      resolvedByKey.set(`${entry.provinceCode}:${entry.name}`, resolved.subBasinId);
    }

    // 3. Explicit microclimatic district -> sub-basin assertions across all 4 provinces
    const expectedSubBasinByDistrict: ReadonlyArray<
      readonly [TrProvinceCode, string, string]
    > = [
      // TR-11 Bilecik
      ["TR-11", "Bilecik", "TR11_BILECIK_MID_BENCH"],
      ["TR-11", "Bilecik Merkez", "TR11_BILECIK_MID_BENCH"],
      ["TR-11", "Osmaneli", "TR11_OSMANELI_SAKARYA_GORGE"],
      ["TR-11", "İnhisar", "TR11_OSMANELI_SAKARYA_GORGE"],
      ["TR-11", "Söğüt", "TR11_BILECIK_MID_BENCH"],
      ["TR-11", "Gölpazarı", "TR11_BILECIK_MID_BENCH"],
      ["TR-11", "Yenipazar", "TR11_BILECIK_MID_BENCH"],
      ["TR-11", "Bozüyük", "TR11_BOZUYUK_PAZARYERI_PLATEAU"],
      ["TR-11", "Pazaryeri", "TR11_BOZUYUK_PAZARYERI_PLATEAU"],

      // TR-35 İzmir
      ["TR-35", "İzmir", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Konak", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Karşıyaka", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Balçova", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Bayraklı", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Karabağlar", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Narlıdere", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Güzelbahçe", "TR35_INNER_BAY_URBAN_CORE"],
      ["TR-35", "Çiğli", "TR35_GEDIZ_DELTA_MENEMEN_PLAIN"],
      ["TR-35", "Menemen", "TR35_GEDIZ_DELTA_MENEMEN_PLAIN"],
      ["TR-35", "Çeşme", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Karaburun", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Urla", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Seferihisar", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Foça", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Aliağa", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Dikili", "TR35_CESME_KARABURUN_PENINSULA"],
      ["TR-35", "Gaziemir", "TR35_CUMAOVASI_MENDERES_BASIN"],
      ["TR-35", "Menderes", "TR35_CUMAOVASI_MENDERES_BASIN"],
      ["TR-35", "Torbalı", "TR35_CUMAOVASI_MENDERES_BASIN"],
      ["TR-35", "Selçuk", "TR35_CUMAOVASI_MENDERES_BASIN"],
      ["TR-35", "Bornova", "TR35_BORNOVA_KEMALPASA_GAP"],
      ["TR-35", "Buca", "TR35_BORNOVA_KEMALPASA_GAP"],
      ["TR-35", "Kemalpaşa", "TR35_BORNOVA_KEMALPASA_GAP"],
      ["TR-35", "Ödemiş", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Tire", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Bayındır", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Kiraz", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Beydağ", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Bergama", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Kınık", "TR35_KUCUK_MENDERES_BAKIRCA_VALLEY"],
      ["TR-35", "Bozdağ Kayak Merkezi (Ödemiş)", "TR35_YAMANLAR_NIF_BOZDAG_MASSIF"],

      // TR-45 Manisa
      ["TR-45", "Manisa", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Yunusemre", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Şehzadeler", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Saruhanlı", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Turgutlu", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Salihli", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Alaşehir", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Sarıgöl", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Ahmetli", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Gölmarmara", "TR45_GEDIZ_GRABEN_FLOOR"],
      ["TR-45", "Akhisar", "TR45_AKHISAR_SOMA_NORTH_CORRIDOR"],
      ["TR-45", "Soma", "TR45_AKHISAR_SOMA_NORTH_CORRIDOR"],
      ["TR-45", "Kırkağaç", "TR45_AKHISAR_SOMA_NORTH_CORRIDOR"],
      ["TR-45", "Kula", "TR45_KULA_DEMIRCI_INNER_PLATEAU"],
      ["TR-45", "Gördes", "TR45_KULA_DEMIRCI_INNER_PLATEAU"],
      ["TR-45", "Demirci", "TR45_KULA_DEMIRCI_INNER_PLATEAU"],
      ["TR-45", "Selendi", "TR45_KULA_DEMIRCI_INNER_PLATEAU"],
      ["TR-45", "Köprübaşı", "TR45_KULA_DEMIRCI_INNER_PLATEAU"],
      ["TR-45", "Spil Dağı Milli Parkı", "TR45_SPIL_BOZDAG_CREST"],

      // TR-54 Sakarya
      ["TR-54", "Sakarya", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Adapazarı", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Erenler", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Akyazı", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Hendek", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Karapürçek", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Söğütlü", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Ferizli", "TR54_ADAPAZARI_ALLUVIAL_PLAIN"],
      ["TR-54", "Sapanca", "TR54_SAPANCA_LACUSTRINE_CORRIDOR"],
      ["TR-54", "Arifiye", "TR54_SAPANCA_LACUSTRINE_CORRIDOR"],
      ["TR-54", "Serdivan", "TR54_SAPANCA_LACUSTRINE_CORRIDOR"],
      ["TR-54", "Pamukova", "TR54_GEYVE_PAMUKOVA_GORGE"],
      ["TR-54", "Geyve", "TR54_GEYVE_PAMUKOVA_GORGE"],
      ["TR-54", "Taraklı", "TR54_GEYVE_PAMUKOVA_GORGE"],
      ["TR-54", "Karasu", "TR54_KARASU_BLACKSEA_COAST"],
      ["TR-54", "Kocaali", "TR54_KARASU_BLACKSEA_COAST"],
      ["TR-54", "Kaynarca", "TR54_KARASU_BLACKSEA_COAST"]
    ];

    for (const [pc, name, expectedSubBasin] of expectedSubBasinByDistrict) {
      expect(
        resolvedByKey.get(`${pc}:${name}`),
        `District ${pc}:${name} resolved to wrong sub-basin`
      ).toBe(expectedSubBasin);
    }

    // Spil northern foothill thermal belt sub-location resolves to TR45_SPIL_FOOTHILL_THERMAL_BELT
    const spilFoothill = SPEC_TR_45.curatedSubLocations.find(
      (c) => c.id === "manisa-spil-etek-termal"
    );
    expect(spilFoothill).toBeDefined();
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_45, {
        lat: spilFoothill!.lat,
        lon: spilFoothill!.lon,
        elevationM: spilFoothill!.elevationM
      }).subBasinId
    ).toBe("TR45_SPIL_FOOTHILL_THERMAL_BELT");
  });

  it("isolates İzmir LTBJ/LTFA/LTBK/17219 cold-basin radiative frost from Konak/Körfez UHI and calibrates Manisa & Sakarya UHI/slope regimes", () => {
    // 1. Direct SPEC_TR_XX.urbanHeatIsland contract verification
    expect(SPEC_TR_35.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.9,
      referenceUrbanFraction: 0.88,
      coldBasinAirportIcaos: ["LTBJ", "LTFA"]
    });
    expect(SPEC_TR_11.urbanHeatIsland?.maxNocturnalUhiC).toBe(1.5);
    expect(SPEC_TR_45.urbanHeatIsland?.maxNocturnalUhiC).toBe(2.3);
    expect(SPEC_TR_45.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTBT"]);
    expect(SPEC_TR_54.urbanHeatIsland?.maxNocturnalUhiC).toBe(2.1);

    // 2. LTBJ, LTFA Kaklıç/Çiğli, LTBK Gaziemir, LTBL & numeric MGM twin 17219 quarantine + low Bay coupling
    for (const stKey of ["LTBJ", "LTFA", "LTBK", "LTBL", "17219"] as const) {
      const ov = SPEC_TR_35.stationOverrides[stKey];
      expect(ov, `Missing TR-35 stationOverride ${stKey}`).toBeDefined();
      expect(ov.excludeFromCenterHeadline).toBe(true);
      expect(ov.subBasinId).not.toBe("TR35_INNER_BAY_URBAN_CORE");
      const couplingToBay =
        SPEC_TR_35.barrierCouplingMatrix.TR35_INNER_BAY_URBAN_CORE[ov.subBasinId];
      expect(couplingToBay).toBeLessThanOrEqual(0.25);
    }
    expect(SPEC_TR_35.stationOverrides["17219"].demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17219]
    );
    expect(SPEC_TR_35.stationOverrides["17219"].demElevationM).toBe(125);

    // 3. Severe clear winter night (04:00, 6.7 °C Konak-vs-Cumaovası radiative frost split):
    //    Konak 17220 = +4.2 °C, LTBJ/17219 Cumaovası = -2.5 °C, LTBK Gaziemir = -1.8 °C, LTFA Kaklıç = -1.2 °C
    const clearWinterNightDrivers = {
      localHour: 4,
      month: 1,
      isNight: true,
      cloudCoverPct: 0,
      wind10mDirDeg: 85,
      wind10mSpeedKmh: 4
    };
    const izmirFrostStations: ProvinceLiveStationObs[] = [
      {
        stationId: 17220,
        provinceCode: "TR-35",
        name: "İzmir Konak / Güzelyalı",
        lat: 38.3949,
        lon: 27.0819,
        elevationM: 25,
        tempC: 4.2,
        relHumidityPct: 74,
        windSpeedKmh: 4
      },
      {
        stationId: "LTBJ",
        icaoId: "LTBJ",
        provinceCode: "TR-35",
        name: "Adnan Menderes Havalimanı",
        lat: 38.2924,
        lon: 27.157,
        elevationM: 125,
        tempC: -2.5,
        relHumidityPct: 96,
        windSpeedKmh: 2
      },
      {
        stationId: 17219,
        provinceCode: "TR-35",
        name: "Adnan Menderes MGM",
        lat: 38.295,
        lon: 27.1481,
        elevationM: 125,
        tempC: -2.5,
        relHumidityPct: 96,
        windSpeedKmh: 2
      },
      {
        stationId: "LTBK",
        icaoId: "LTBK",
        provinceCode: "TR-35",
        name: "Gaziemir Hava Meydanı",
        lat: 38.3191,
        lon: 27.1594,
        elevationM: 133,
        tempC: -1.8,
        relHumidityPct: 94,
        windSpeedKmh: 3
      },
      {
        stationId: "LTFA",
        icaoId: "LTFA",
        provinceCode: "TR-35",
        name: "Kaklıç Hava Meydanı",
        lat: 38.5178,
        lon: 26.9742,
        elevationM: 5,
        tempC: -1.2,
        relHumidityPct: 95,
        windSpeedKmh: 3
      }
    ];

    const konakHeadline = solveProvinceTopographicSurface({
      spec: SPEC_TR_35,
      target: {
        lat: SPEC_TR_35.primaryCenter.lat,
        lon: SPEC_TR_35.primaryCenter.lon,
        elevationM: SPEC_TR_35.primaryCenter.demVerifiedElevationM
      },
      stations: izmirFrostStations,
      drivers: clearWinterNightDrivers
    });
    expect(konakHeadline).not.toBeNull();
    expect(konakHeadline!.tempC).toBeGreaterThan(3.8);
    for (const coldId of ["LTBJ", 17219, "LTBK", "LTFA"] as const) {
      const c = konakHeadline!.contributions.find((x) => x.stationId === coldId);
      expect(c).toBeDefined();
      expect(c!.usedColdBasinUnbias).toBe(true);
      expect(c!.normalizedWeight).toBeLessThan(0.05);
    }

    // Direct local Cumaovası/Menderes query preserves genuine -2.5 °C radiative frost!
    const cumaovasiLocal = solveProvinceTopographicSurface({
      spec: SPEC_TR_35,
      target: {
        lat: 38.2924,
        lon: 27.157,
        elevationM: 125
      },
      stations: izmirFrostStations,
      drivers: clearWinterNightDrivers
    });
    expect(cumaovasiLocal).not.toBeNull();
    expect(cumaovasiLocal!.tempC).toBeLessThan(-1.8);
    expect(konakHeadline!.tempC - cumaovasiLocal!.tempC).toBeGreaterThan(5.5);

    // Even when 17220 is offline and ONLY LTBJ (-2.5 °C) reports, coldBasinAirportIcaos + UHI unbiases Konak upward by >= +3.5 °C!
    const konakFallbackFromLtbjOnly = solveProvinceTopographicSurface({
      spec: SPEC_TR_35,
      target: {
        lat: SPEC_TR_35.primaryCenter.lat,
        lon: SPEC_TR_35.primaryCenter.lon,
        elevationM: SPEC_TR_35.primaryCenter.demVerifiedElevationM
      },
      stations: [izmirFrostStations[1]],
      drivers: clearWinterNightDrivers
    });
    expect(konakFallbackFromLtbjOnly).not.toBeNull();
    expect(konakFallbackFromLtbjOnly!.contributions[0].usedColdBasinUnbias).toBe(true);
    expect(konakFallbackFromLtbjOnly!.tempC).toBeGreaterThan(1.0);

    // 4. Manisa (TR-45): Gediz floor frost vs Manisa urban canopy & Spil northern foothill thermal belt
    const manisaNightStations: ProvinceLiveStationObs[] = [
      {
        stationId: 18051,
        provinceCode: "TR-45",
        name: "Saruhanlı Gediz Taban",
        lat: 38.738,
        lon: 27.5745,
        elevationM: 37,
        tempC: -3.2,
        relHumidityPct: 97,
        windSpeedKmh: 2
      },
      {
        stationId: 17186,
        provinceCode: "TR-45",
        name: "Manisa Merkez",
        lat: 38.6153,
        lon: 27.4049,
        elevationM: 71,
        tempC: -0.4,
        relHumidityPct: 90,
        windSpeedKmh: 3
      },
      {
        stationId: 17771,
        provinceCode: "TR-45",
        name: "Spil Dağı Atalanı",
        lat: 38.5539,
        lon: 27.4485,
        elevationM: 1238,
        tempC: 4.8,
        relHumidityPct: 55,
        windSpeedKmh: 6
      }
    ];
    const saruhanliSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_45,
      target: { lat: 38.738, lon: 27.5745, elevationM: 37 },
      stations: manisaNightStations,
      drivers: clearWinterNightDrivers
    })!;
    const manisaCenterSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_45,
      target: { lat: 38.6153, lon: 27.4049, elevationM: 71 },
      stations: manisaNightStations,
      drivers: clearWinterNightDrivers
    })!;
    const spilThermalBeltSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_45,
      target: { lat: 38.595, lon: 27.415, elevationM: 280 },
      stations: manisaNightStations,
      drivers: clearWinterNightDrivers
    })!;
    expect(saruhanliSurf.tempC).toBeLessThan(-2.5);
    expect(manisaCenterSurf.tempC).toBeGreaterThan(saruhanliSurf.tempC + 2.0);
    expect(spilThermalBeltSurf.tempC).toBeGreaterThan(manisaCenterSurf.tempC + 0.4);

    // 5. Sakarya (TR-54): Adapazarı alluvial frost/fog bowl (31 m) vs Serdivan Esentepe thermal ridge (198 m) & Sapanca Lake (71 m)
    const sakaryaNightStations: ProvinceLiveStationObs[] = [
      {
        stationId: 17069,
        provinceCode: "TR-54",
        name: "Adapazarı Merkez",
        lat: 40.7676,
        lon: 30.3934,
        elevationM: 31,
        tempC: -1.4,
        relHumidityPct: 98,
        windSpeedKmh: 2
      },
      {
        stationId: 18106,
        provinceCode: "TR-54",
        name: "Sapanca Göl",
        lat: 40.7053,
        lon: 30.1994,
        elevationM: 71,
        tempC: 1.8,
        relHumidityPct: 86,
        windSpeedKmh: 4
      },
      {
        stationId: 19120,
        provinceCode: "TR-54",
        name: "Serdivan Esentepe",
        lat: 40.7422,
        lon: 30.3318,
        elevationM: 198,
        tempC: 2.6,
        relHumidityPct: 78,
        windSpeedKmh: 5
      },
      {
        stationId: 19118,
        provinceCode: "TR-54",
        name: "Pamukova",
        lat: 40.52,
        lon: 30.165,
        elevationM: 96,
        tempC: -2.8,
        relHumidityPct: 95,
        windSpeedKmh: 2
      }
    ];
    const adapazariNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_54,
      target: { lat: 40.7676, lon: 30.3934, elevationM: 31 },
      stations: sakaryaNightStations,
      drivers: clearWinterNightDrivers
    })!;
    const serdivanSlopeNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_54,
      target: { lat: 40.7422, lon: 30.3318, elevationM: 198 },
      stations: sakaryaNightStations,
      drivers: clearWinterNightDrivers
    })!;
    expect(serdivanSlopeNight.tempC).toBeGreaterThan(adapazariNight.tempC + 2.5);
  });

  it("enforces 100% MGM_STATION_DEM_BY_ISTNO parity across all numeric stationOverrides and proves Sakarya Karasu Black Sea DEK vs Sapanca freshwater zero-DEK", () => {
    // 1. Every numeric stationOverride across TR-11, TR-35, TR-45, TR-54 must match MGM_STATION_DEM_BY_ISTNO & province owner 100%
    let checkedNumericCount = 0;
    for (const spec of REG_03_SPECS) {
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        const numId = Number(ov.stationId);
        if (!Number.isFinite(numId)) continue;
        checkedNumericCount++;
        expect(String(numId)).toBe(key);
        expect(
          MGM_STATION_DEM_BY_ISTNO[numId],
          `Station ${numId} in ${spec.provinceCode} missing from MGM_STATION_DEM_BY_ISTNO`
        ).toBeDefined();
        expect(ov.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[numId]);
        expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[numId]).toBe(spec.provinceCode);
      }
    }
    expect(checkedNumericCount).toBeGreaterThanOrEqual(30);

    // 2. Landlocked provinces (TR-11 Bilecik & TR-45 Manisa): zero marine waterBodies, zero maritimity, zero DEK
    for (const landlockedSpec of [SPEC_TR_11, SPEC_TR_45] as const) {
      expect(landlockedSpec.waterBodies).toHaveLength(0);
      expect(
        computeProvinceSeaMaritimityIndex(landlockedSpec, {
          lat: landlockedSpec.primaryCenter.lat,
          lon: landlockedSpec.primaryCenter.lon,
          elevationM: landlockedSpec.primaryCenter.demVerifiedElevationM,
          subBasinId: landlockedSpec.primaryCenter.subBasinId
        })
      ).toBe(0);
      const landlockedRegime = evaluateProvinceWaterBodyRegime({
        spec: landlockedSpec,
        month: 1,
        windDirDeg: 10,
        windSpeedKmh: 36,
        surfaceTempC: -1.0,
        temp850C: -14.0,
        precipMmHr: 1.2
      });
      expect(landlockedRegime.dekStatus).toBe("none");
      expect(landlockedRegime.isTrueSeaBody).toBe(false);
    }

    // 3. Sakarya (TR-54): Karasu 380 km Open Black Sea heavy DEK vs Sapanca freshwater lake strict zero-DEK
    const blackSeaWb = SPEC_TR_54.waterBodies.find(
      (wb) => wb.id === "TR54_WESTERN_BLACK_SEA"
    )!;
    const sapancaWb = SPEC_TR_54.waterBodies.find(
      (wb) => wb.id === "TR54_SAPANCA_LAKE"
    )!;
    expect(blackSeaWb.kind).toBe("open_sea");
    expect(blackSeaWb.useOpenMeteoMarineApi).toBe(true);
    expect(blackSeaWb.effectiveFetchKm).toBe(380);

    expect(sapancaWb.kind).toBe("fresh_lake");
    expect(sapancaWb.useOpenMeteoMarineApi).toBe(false);

    // Karasu coast under northerly Black Sea cold outbreak (SST 9.2 °C vs T850 -10.5 °C => ΔT = 19.7 °C) -> heavy_dek!
    const karasuDek = evaluateProvinceWaterBodyRegime({
      spec: SPEC_TR_54,
      subBasinId: "TR54_KARASU_BLACKSEA_COAST",
      month: 1,
      windDirDeg: 5,
      windSpeedKmh: 34,
      surfaceTempC: 0.4,
      relHumidityPct: 92,
      temp850C: -10.5,
      precipMmHr: 1.4,
      liveWaterTempsByIdC: {
        TR54_WESTERN_BLACK_SEA: 9.2,
        TR54_SAPANCA_LAKE: 7.5
      }
    });
    expect(karasuDek.dekStatus).toBe("heavy_dek");
    expect(karasuDek.activeWaterBodyId).toBe("TR54_WESTERN_BLACK_SEA");
    expect(karasuDek.isTrueSeaBody).toBe(true);
    expect(karasuDek.precipMultiplier).toBeGreaterThan(1.2);

    // Sapanca Lake evaluated under extreme westerly/onshore cold outbreak (Lake 8.0 °C vs T850 -12.0 °C => ΔT = 20.0 °C):
    // MUST NEVER trigger watch / moderate_dek / heavy_dek (strict freshwater zero-DEK rule)!
    const sapancaLakeRegime = evaluateProvinceWaterBodyRegime({
      waterBodies: [sapancaWb],
      subBasinId: "TR54_SAPANCA_LACUSTRINE_CORRIDOR",
      month: 1,
      windDirDeg: 280,
      windSpeedKmh: 28,
      surfaceTempC: 0.2,
      relHumidityPct: 93,
      temp850C: -12.0,
      precipMmHr: 1.0,
      liveWaterTempsByIdC: { TR54_SAPANCA_LAKE: 8.0 }
    });
    expect(sapancaLakeRegime.dekStatus).toBe("none");
    expect(sapancaLakeRegime.isTrueSeaBody).toBe(false);
    expect(sapancaLakeRegime.isControlledDeepLakeEffect).toBe(false);
    expect(sapancaLakeRegime.suppressedInlandFalseDek).toBe(true);
    expect(sapancaLakeRegime.precipMultiplier).toBeLessThanOrEqual(1.06);
  });
});
