import { describe, expect, it } from "vitest";
import {
  getAllowedTurkeyIcaosForProvince,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog
} from "../../lib/provinces/catalog-1102";
import { PROVINCE_CALIBRATION_TR_28 } from "../../lib/provinces/emos-weights/tr-28";
import { PROVINCE_CALIBRATION_TR_52 } from "../../lib/provinces/emos-weights/tr-52";
import { PROVINCE_CALIBRATION_TR_60 } from "../../lib/provinces/emos-weights/tr-60";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  computeProvinceSeaMaritimityIndex,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  evaluateProvinceWaterBodyRegime,
  type ProvinceLiveStationObs
} from "../../lib/provinces/engine/province-vertical-profile";
import {
  pointInProvincePolygon,
  resolveProvinceCode
} from "../../lib/provinces/geo-adm1-resolver";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  CROSS_PROVINCE_PROXY_DETAILS,
  CROSS_PROVINCE_PROXY_MERKEZ_IDS,
  isMgmStationOwnedByProvince,
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import { resolveNationalSynopticRegime } from "../../lib/provinces/national-synoptic-bridge";
import PROVINCE_SPEC_TR_28_DEFAULT, {
  PROVINCE_SPEC_TR_28,
  SPEC_TR_28
} from "../../lib/provinces/specs/tr-28";
import PROVINCE_SPEC_TR_52_DEFAULT, {
  PROVINCE_SPEC_TR_52,
  SPEC_TR_52
} from "../../lib/provinces/specs/tr-52";
import PROVINCE_SPEC_TR_60_DEFAULT, {
  PROVINCE_SPEC_TR_60,
  SPEC_TR_60
} from "../../lib/provinces/specs/tr-60";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";

const REG_11_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_28,
  PROVINCE_SPEC_TR_52,
  PROVINCE_SPEC_TR_60
];

function expectCatalogSubBasin(
  spec: ProvinceSpec,
  query: string,
  expectedSubBasinId: string
) {
  const hits = searchTrNationalCatalog(query, {
    provinceHint: spec.provinceCode,
    limit: 5
  });
  const entry = hits.find((h) => h.provinceCode === spec.provinceCode);
  expect(entry, `Catalog entry not found for "${query}" in ${spec.provinceCode}`).toBeDefined();
  const resolved = resolveProvinceTargetMetadata(spec, {
    lat: entry!.lat,
    lon: entry!.lon,
    elevationM: entry!.elevationM
  });
  expect(
    resolved.subBasinId,
    `${spec.provinceCode} "${entry!.name}" (${entry!.lat}, ${entry!.lon}, ${entry!.elevationM}m) resolved to ${resolved.subBasinId} instead of ${expectedSubBasinId}`
  ).toBe(expectedSubBasinId);
  return { entry: entry!, resolved };
}

describe("Wave 3B — REG-11 (TR-28 Giresun, TR-52 Ordu, TR-60 Tokat)", () => {
  it("verifies structural invariants, 100% alignment with metar-verify & emos-weights, symmetric barrier matrices, and ADM1 polygon lock", () => {
    expect(PROVINCE_SPEC_TR_28_DEFAULT).toBe(PROVINCE_SPEC_TR_28);
    expect(PROVINCE_SPEC_TR_52_DEFAULT).toBe(PROVINCE_SPEC_TR_52);
    expect(PROVINCE_SPEC_TR_60_DEFAULT).toBe(PROVINCE_SPEC_TR_60);

    expect(SPEC_TR_28).toBe(PROVINCE_SPEC_TR_28);
    expect(SPEC_TR_52).toBe(PROVINCE_SPEC_TR_52);
    expect(SPEC_TR_60).toBe(PROVINCE_SPEC_TR_60);

    // Exact alignment with `lib/metar-verify.ts` runway ownership
    expect(PROVINCE_SPEC_TR_28.icaoWhitelist).toEqual(
      getAllowedTurkeyIcaosForProvince("TR-28")
    );
    expect(PROVINCE_SPEC_TR_28.icaoWhitelist).toEqual(
      TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-28"]
    );
    expect(PROVINCE_SPEC_TR_28.icaoWhitelist).toEqual([]);

    expect(PROVINCE_SPEC_TR_52.icaoWhitelist).toEqual(
      getAllowedTurkeyIcaosForProvince("TR-52")
    );
    expect(PROVINCE_SPEC_TR_52.icaoWhitelist).toEqual(
      TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-52"]
    );
    expect(PROVINCE_SPEC_TR_52.icaoWhitelist).toEqual(["LTCB"]);

    expect(PROVINCE_SPEC_TR_60.icaoWhitelist).toEqual(
      getAllowedTurkeyIcaosForProvince("TR-60")
    );
    expect(PROVINCE_SPEC_TR_60.icaoWhitelist).toEqual(
      TURKEY_ICAO_WHITELIST_BY_PROVINCE["TR-60"]
    );
    expect(PROVINCE_SPEC_TR_60.icaoWhitelist).toEqual(["LTAW"]);

    // Exact alignment with `lib/provinces/emos-weights/*` calibration tiers & WMO IDs
    expect(PROVINCE_SPEC_TR_28.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_28.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_28.primaryCenter.wmoId).toBe(
      PROVINCE_CALIBRATION_TR_28.wmoStationId
    );

    expect(PROVINCE_SPEC_TR_52.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_52.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_52.primaryCenter.wmoId).toBeUndefined();

    expect(PROVINCE_SPEC_TR_60.calibrationTier).toBe(
      PROVINCE_CALIBRATION_TR_60.calibrationTier
    );
    expect(PROVINCE_SPEC_TR_60.primaryCenter.wmoId).toBe(
      PROVINCE_CALIBRATION_TR_60.wmoStationId
    );

    for (const spec of REG_11_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.curatedSubLocations).toHaveLength(4);
      expect(spec.verticalProfileSpec.snowElevationBands).toBe(
        TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands
      );

      const knots = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(knots[0]).toBeLessThan(knots[1]);
      expect(knots[1]).toBeLessThan(knots[2]);
      expect(knots[2]).toBeLessThan(knots[3]);
      expect(knots[3]).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);

      const subIds = new Set(spec.subBasins.map((s) => s.id));
      expect(subIds.has(spec.primaryCenter.subBasinId)).toBe(true);

      for (const a of subIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subIds) {
          const wAB = spec.barrierCouplingMatrix[a]?.[b];
          const wBA = spec.barrierCouplingMatrix[b]?.[a];
          expect(typeof wAB).toBe("number");
          expect(wAB).toBeGreaterThan(0);
          expect(wAB).toBeLessThanOrEqual(1.0);
          expect(wAB).toBeCloseTo(wBA ?? -1, 6);
        }
      }

      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subIds.has(ov.subBasinId)).toBe(true);
      }

      // AUD01-DEFECT-01 lock: unhinted primaryCenter resolves strictly to primaryCenter.subBasinId
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenter.subBasinId).toBe(spec.primaryCenter.subBasinId);

      // AUD01-DEFECT-02 lock: all curatedSubLocations stay strictly inside their own ADM1 polygon
      for (const sub of spec.curatedSubLocations) {
        const unhintedGeo = resolveProvinceCode({ lat: sub.lat, lon: sub.lon });
        const hintedGeo = resolveProvinceCode({
          lat: sub.lat,
          lon: sub.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(unhintedGeo.provinceCode).toBe(spec.provinceCode);
        expect(hintedGeo.provinceCode).toBe(spec.provinceCode);
      }

      const centerGeo = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        admin1: spec.nameTr,
        countryCode: "TR"
      });
      expect(centerGeo.provinceCode).toBe(spec.provinceCode);

      for (const pt of spec.stencil9Points) {
        if (pt.role === "marine_upwind") continue;
        const g = resolveProvinceCode({
          lat: pt.lat,
          lon: pt.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(g.provinceCode).toBe(spec.provinceCode);
      }
    }

    // AUD01-DEFECT-05 lock: TR-28 & TR-52 open_sea Black Sea fetch >= 350 km; TR-60 landlocked zero marine API
    for (const coastalCode of ["TR-28", "TR-52"] as const) {
      const cSpec = coastalCode === "TR-28" ? SPEC_TR_28 : SPEC_TR_52;
      expect(cSpec.waterBodies).toHaveLength(1);
      const wb = cSpec.waterBodies[0];
      expect(wb.kind).toBe("open_sea");
      expect(wb.effectiveFetchKm).toBeGreaterThanOrEqual(350);
      expect(wb.useOpenMeteoMarineApi).toBe(true);
      expect(
        pointInProvincePolygon(wb.sampleCoord.lat, wb.sampleCoord.lon, coastalCode)
      ).toBe(false);
    }
    expect(SPEC_TR_60.waterBodies).toHaveLength(0);
    expect(
      computeProvinceSeaMaritimityIndex(SPEC_TR_60, {
        lat: SPEC_TR_60.primaryCenter.lat,
        lon: SPEC_TR_60.primaryCenter.lon,
        elevationM: SPEC_TR_60.primaryCenter.demVerifiedElevationM
      })
    ).toBe(0);
  });

  it("models Giresun (TR-28) steep coastal NW orographic/DEK surge, southerly Kıble Foehn warming, and sharp Eğribel-Kelkit (Şebinkarahisar/Alucra) decoupling while blocking LTCB/LTCG", () => {
    const coastTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_28, {
      lat: 40.9227,
      lon: 38.3878,
      elevationM: 38,
      subBasinId: "TR28_GIRESUN_COASTAL_STRIP"
    });
    const kelkitTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_28, {
      lat: 40.2872,
      lon: 38.4193,
      elevationM: 1364,
      subBasinId: "TR28_KELKIT_SEBINKARAHISAR_INTERIOR"
    });

    // 1. NW (335°) Black Sea DEK / Orographic flow: heavy upslope on Giresun coast vs rain-shadow in Şebinkarahisar!
    const nwDrivers = {
      localHour: 12,
      month: 1,
      isNight: false,
      cloudCoverPct: 95,
      wind850DirDeg: 335,
      wind850SpeedKmh: 42,
      wind10mDirDeg: 330,
      wind10mSpeedKmh: 30
    };
    const coastUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_28,
      target: coastTarget,
      drivers: nwDrivers
    });
    const kelkitShadow = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_28,
      target: kelkitTarget,
      drivers: nwDrivers
    });
    expect(coastUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(coastUpslope.precipMultiplier).toBeGreaterThan(1.45);
    expect(kelkitShadow.activeRegime).toBe("RAIN_SHADOW");
    expect(kelkitShadow.precipMultiplier).toBeLessThan(0.65);

    // 2. Southerly (185°) strong Kıble Foehn over 2200m Eğribel crest into Giresun coast
    const foehnEffect = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_28,
      target: coastTarget,
      drivers: {
        localHour: 14,
        month: 12,
        isNight: false,
        cloudCoverPct: 30,
        wind850DirDeg: 185,
        wind850SpeedKmh: 58,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 36,
        bruntVaisalaFreqS1: 0.0085
      }
    });
    expect(foehnEffect.activeRegime).toBe("FOEHN_LEE");
    expect(foehnEffect.foehnTempDeltaC).toBeGreaterThan(2.5);

    // 3. Sharp Cressman airmass decoupling between Giresun coast (+13.4°C) and Alucra/Şebinkarahisar (-9.2°C),
    //    plus 100% rejection of cross-border LTCB (TR-52 Ordu) & LTCG (TR-61 Trabzon)!
    const mixedStations: ProvinceLiveStationObs[] = [
      {
        stationId: 17034,
        provinceCode: "TR-28",
        name: "Giresun Merkez",
        lat: 40.9227,
        lon: 38.3878,
        elevationM: 38,
        tempC: 13.4,
        relHumidityPct: 62
      },
      {
        stationId: 17682,
        provinceCode: "TR-28",
        name: "Şebinkarahisar",
        lat: 40.2872,
        lon: 38.4193,
        elevationM: 1364,
        tempC: -7.8,
        relHumidityPct: 84,
        snowDepthCm: 22
      },
      {
        stationId: 18224,
        provinceCode: "TR-28",
        name: "Alucra",
        lat: 40.3275,
        lon: 38.7522,
        elevationM: 1477,
        tempC: -9.6,
        relHumidityPct: 86,
        snowDepthCm: 28
      },
      // Cross-border leaks that MUST be rejected in TR-28!
      {
        stationId: "LTCB",
        icaoId: "LTCB",
        provinceCode: "TR-52",
        name: "Ordu-Giresun Airport (Gülyalı)",
        lat: 40.967,
        lon: 38.0815,
        elevationM: 3,
        tempC: 14.8
      },
      {
        stationId: "LTCG",
        icaoId: "LTCG",
        provinceCode: "TR-61",
        name: "Trabzon Airport",
        lat: 40.995,
        lon: 39.789,
        elevationM: 32,
        tempC: 15.1
      }
    ];

    const coastSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_28,
      target: {
        lat: 40.9227,
        lon: 38.3878,
        elevationM: 38,
        subBasinId: "TR28_GIRESUN_COASTAL_STRIP"
      },
      stations: mixedStations,
      drivers: { localHour: 9, month: 1, isNight: false, cloudCoverPct: 60 }
    });
    const alucraSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_28,
      target: {
        lat: 40.3275,
        lon: 38.7522,
        elevationM: 1477,
        subBasinId: "TR28_KELKIT_SEBINKARAHISAR_INTERIOR"
      },
      stations: mixedStations,
      drivers: { localHour: 9, month: 1, isNight: false, cloudCoverPct: 60, hasSnowpack: true }
    });

    expect(coastSurf).not.toBeNull();
    expect(alucraSurf).not.toBeNull();
    expect(coastSurf!.rejectedCrossBorderCount).toBe(2);
    expect(coastSurf!.tempC).toBeGreaterThan(12.0);
    expect(alucraSurf!.tempC).toBeLessThan(-7.5);
  });

  it("models Ordu (TR-52) LTCB sea-fill marine belt, Boztepe-Çambaşı (1991 m) orographic ramp, Mesudiye-Akkuş snow belt, and southerly Melet Foehn", () => {
    const altinorduTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_52, {
      lat: 40.9838,
      lon: 37.8858,
      elevationM: 5,
      subBasinId: "TR52_UNYE_FATSA_ALTINORDU_COAST"
    });

    // NW (325°) Black Sea upslope ramp & Yason Cape coastal jet
    const orduUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_52,
      target: altinorduTarget,
      drivers: {
        localHour: 11,
        month: 12,
        isNight: false,
        cloudCoverPct: 90,
        wind850DirDeg: 325,
        wind850SpeedKmh: 38,
        wind10mDirDeg: 320,
        wind10mSpeedKmh: 28
      }
    });
    expect(orduUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(orduUpslope.precipMultiplier).toBeGreaterThan(1.32);

    const yasonJet = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_52.venturiCorridors,
      targetLat: 41.095,
      targetLon: 37.72,
      windDirDeg: 300,
      windSpeedKmh: 30
    });
    expect(yasonJet.speedMultiplier).toBeGreaterThan(1.2);

    // Southerly (190°) Melet Foehn warming onto Altınordu coast
    const orduFoehn = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_52,
      target: altinorduTarget,
      drivers: {
        localHour: 15,
        month: 2,
        isNight: false,
        cloudCoverPct: 25,
        wind850DirDeg: 190,
        wind850SpeedKmh: 54,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 32,
        bruntVaisalaFreqS1: 0.0085
      }
    });
    expect(orduFoehn.activeRegime).toBe("FOEHN_LEE");
    expect(orduFoehn.foehnTempDeltaC).toBeGreaterThan(2.0);

    // LTCB accepted inside TR-52 while Samsun LTFH (TR-55) is rejected; vertical ramp Altınordu (5m) -> Çambaşı (1991m)
    const orduSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_52,
      target: {
        lat: 40.6334,
        lon: 37.9359,
        elevationM: 1991,
        subBasinId: "TR52_CAMBASI_KARAGOL_ALPINE"
      },
      stations: [
        {
          stationId: "LTCB",
          icaoId: "LTCB",
          provinceCode: "TR-52",
          name: "Ordu-Giresun Airport",
          lat: 40.967,
          lon: 38.0815,
          elevationM: 3,
          tempC: 8.6,
          relHumidityPct: 78
        },
        {
          stationId: 18534,
          provinceCode: "TR-52",
          name: "Ulubey",
          lat: 40.8733,
          lon: 37.7528,
          elevationM: 607,
          tempC: 4.8,
          relHumidityPct: 82
        },
        {
          stationId: 18525,
          provinceCode: "TR-52",
          name: "Çambaşı Kayak Merkezi",
          lat: 40.6334,
          lon: 37.9359,
          elevationM: 1991,
          tempC: -4.4,
          relHumidityPct: 90,
          snowDepthCm: 65
        },
        {
          stationId: "LTFH",
          icaoId: "LTFH",
          provinceCode: "TR-55",
          name: "Samsun Çarşamba",
          lat: 41.254,
          lon: 36.567,
          elevationM: 6,
          tempC: 10.2
        }
      ],
      drivers: { localHour: 13, month: 1, isNight: false, cloudCoverPct: 85, hasSnowpack: true }
    });
    expect(orduSurf).not.toBeNull();
    expect(orduSurf!.rejectedCrossBorderCount).toBe(1);
    expect(orduSurf!.acceptedStationCount).toBe(3);
    expect(orduSurf!.tempC).toBeLessThan(-3.5);
  });

  it("captures Tokat (TR-60) 3-step microclimate: mild Erbaa-Niksar Kelkit trough vs Kazova LTAW fog/inversion floor vs cold Artova-Çamlıbel-Başçiftlik plateau", () => {
    expect(PROVINCE_SPEC_TR_60.waterBodies).toHaveLength(0);

    const tokatStations: ProvinceLiveStationObs[] = [
      // Step 1: Mild Kelkit trough (Erbaa 198m & Niksar 333m)
      {
        stationId: 18142,
        provinceCode: "TR-60",
        name: "Erbaa",
        lat: 40.6931,
        lon: 36.58,
        elevationM: 198,
        tempC: 6.8,
        relHumidityPct: 74
      },
      {
        stationId: 18141,
        provinceCode: "TR-60",
        name: "Niksar",
        lat: 40.5978,
        lon: 36.9353,
        elevationM: 333,
        tempC: 5.9,
        relHumidityPct: 76
      },
      // Step 2: Kazova radiative fog/inversion floor (LTAW 558m colder than Tokat Merkez 611m urban slope!)
      {
        stationId: "LTAW",
        icaoId: "LTAW",
        provinceCode: "TR-60",
        name: "Tokat Havalimanı (Kazova)",
        lat: 40.3117,
        lon: 36.3711,
        elevationM: 558,
        tempC: -3.2,
        relHumidityPct: 98
      },
      {
        stationId: 17086,
        provinceCode: "TR-60",
        name: "Tokat Merkez",
        lat: 40.3312,
        lon: 36.5577,
        elevationM: 611,
        tempC: 0.4,
        relHumidityPct: 86
      },
      // Step 3: Harsh continental Artova (1180m) & Başçiftlik ski crest (1414m)
      {
        stationId: 18143,
        provinceCode: "TR-60",
        name: "Artova",
        lat: 40.1128,
        lon: 36.3069,
        elevationM: 1180,
        tempC: -9.8,
        relHumidityPct: 88,
        snowDepthCm: 18
      },
      {
        stationId: 17717,
        provinceCode: "TR-60",
        name: "Başçiftlik",
        lat: 40.551,
        lon: 37.1625,
        elevationM: 1414,
        tempC: -7.4,
        relHumidityPct: 85,
        snowDepthCm: 42
      },
      // Cross-border Sivas LTAR (TR-58) & Amasya LTAP (TR-05) leaks — MUST BE REJECTED!
      {
        stationId: "LTAR",
        icaoId: "LTAR",
        provinceCode: "TR-58",
        name: "Sivas Nuri Demirağ",
        lat: 39.813,
        lon: 36.903,
        elevationM: 1596,
        tempC: -16.5
      },
      {
        stationId: "LTAP",
        icaoId: "LTAP",
        provinceCode: "TR-05",
        name: "Amasya Merzifon",
        lat: 40.829,
        lon: 35.522,
        elevationM: 536,
        tempC: -1.5
      }
    ];

    const calmWinterNight = {
      localHour: 5,
      month: 1,
      isNight: true,
      cloudCoverPct: 12,
      wind10mDirDeg: 60,
      wind10mSpeedKmh: 4,
      hasSnowpack: true
    };

    const erbaaSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_60,
      target: {
        lat: 40.6931,
        lon: 36.58,
        elevationM: 198,
        subBasinId: "TR60_ERBAA_NIKSAR_KELKIT_TROUGH"
      },
      stations: tokatStations,
      drivers: calmWinterNight
    });
    const tokatCenterSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_60,
      target: {
        lat: 40.3312,
        lon: 36.5577,
        elevationM: 611,
        subBasinId: "TR60_KAZOVA_YESILIRMAK_BASIN"
      },
      stations: tokatStations,
      drivers: calmWinterNight
    });
    const artovaSurf = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_60,
      target: {
        lat: 40.1128,
        lon: 36.3069,
        elevationM: 1180,
        subBasinId: "TR60_ZILE_ARTOVA_CAMLIBEL_PLATEAU"
      },
      stations: tokatStations,
      drivers: calmWinterNight
    });

    expect(erbaaSurf).not.toBeNull();
    expect(tokatCenterSurf).not.toBeNull();
    expect(artovaSurf).not.toBeNull();

    // Zero cross-border leakage from Sivas (LTAR) or Amasya (LTAP)
    expect(tokatCenterSurf!.rejectedCrossBorderCount).toBe(2);

    // Distinct 3-step ordering: Erbaa (+5..+7°C) >> Tokat Merkez (~0°C, protected from LTAW -3.2°C cold pool) >> Artova (<-8°C)!
    expect(erbaaSurf!.tempC).toBeGreaterThan(5.5);
    expect(tokatCenterSurf!.tempC).toBeGreaterThan(-0.6);
    expect(tokatCenterSurf!.tempC).toBeLessThan(2.5);
    expect(artovaSurf!.tempC).toBeLessThan(-8.0);
  });

  it("enforces SPEC_TR_{28,52,60}.urbanHeatIsland and isolates Tokat LTAW (17087) Kazova nocturnal frost from Tokat Merkez while keeping LTCB maritime", () => {
    expect(SPEC_TR_28.urbanHeatIsland).toBeDefined();
    expect(SPEC_TR_52.urbanHeatIsland).toBeDefined();
    expect(SPEC_TR_60.urbanHeatIsland).toBeDefined();
    expect(Object.isFrozen(SPEC_TR_28.urbanHeatIsland)).toBe(true);
    expect(Object.isFrozen(SPEC_TR_52.urbanHeatIsland)).toBe(true);
    expect(Object.isFrozen(SPEC_TR_60.urbanHeatIsland)).toBe(true);

    expect(SPEC_TR_28.urbanHeatIsland?.coldBasinAirportIcaos).toEqual([]);
    expect(SPEC_TR_52.urbanHeatIsland?.coldBasinAirportIcaos).toEqual([]);
    expect(SPEC_TR_60.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTAW"]);

    // LTAW and its numeric MGM twin 17087 must both be quarantined from Tokat Merkez headline
    expect(SPEC_TR_60.stationOverrides.LTAW?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_60.stationOverrides["17087"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_60.stationOverrides.LTAW?.demElevationM).toBe(558);
    expect(SPEC_TR_60.stationOverrides["17087"]?.demElevationM).toBe(558);

    // LTCB sits on sea-fill in Gülyalı (TR-52), minimal cold-pool susceptibility (0.02)
    expect(SPEC_TR_52.stationOverrides.LTCB?.coldPoolSusceptibility).toBeLessThanOrEqual(0.05);
    expect(SPEC_TR_52.stationOverrides["17616"]?.coldPoolSusceptibility).toBeLessThanOrEqual(0.05);

    const clearCalmNight = {
      localHour: 3,
      month: 1,
      isNight: true,
      cloudCoverPct: 8,
      wind10mSpeedKmh: 3
    };

    // 1. Tokat Merkez vs LTAW Kazova nocturnal cold-basin unbias & <= 0.05x center-headline quarantine
    const tokatMerkezTarget = resolveProvinceTargetMetadata(SPEC_TR_60, {
      lat: 40.3312,
      lon: 36.5577,
      elevationM: 611
    });
    const ltawToMerkezUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_60,
      target: tokatMerkezTarget,
      drivers: clearCalmNight,
      referenceUrbanFraction: 0.1,
      referenceStationColdPool: 0.88,
      referenceStationIcao: "LTAW"
    });
    expect(ltawToMerkezUhi.uhiNocturnalOffsetC).toBeGreaterThan(1.8);

    // Full mesh (WMO 17086 + LTAW + MGM 17087): both LTAW and 17087 are suppressed (< 0.03 weight) at Tokat Merkez!
    const fullKazovaMesh: ProvinceLiveStationObs[] = [
      {
        stationId: 17086,
        provinceCode: "TR-60",
        name: "Tokat Merkez (WMO 17086)",
        lat: 40.3312,
        lon: 36.5577,
        elevationM: 611,
        tempC: 0.6,
        relHumidityPct: 85
      },
      {
        stationId: "LTAW",
        icaoId: "LTAW",
        provinceCode: "TR-60",
        name: "Tokat Kazova Havalimanı (METAR)",
        lat: 40.3117,
        lon: 36.3711,
        elevationM: 558,
        tempC: -4.8,
        relHumidityPct: 99
      },
      {
        stationId: 17087,
        provinceCode: "TR-60",
        name: "Tokat Kazova Havalimanı (MGM)",
        lat: 40.3117,
        lon: 36.3711,
        elevationM: 558,
        tempC: -4.8,
        relHumidityPct: 99
      }
    ];
    const merkezWithFullMesh = solveProvinceTopographicSurface({
      spec: SPEC_TR_60,
      target: { lat: 40.3312, lon: 36.5577, elevationM: 611 },
      stations: fullKazovaMesh,
      drivers: clearCalmNight
    })!;
    const ltawFullContrib = merkezWithFullMesh.contributions.find(
      (c) => c.stationId === "LTAW"
    )!;
    const mgm17087FullContrib = merkezWithFullMesh.contributions.find(
      (c) => c.stationId === 17087
    )!;
    expect(ltawFullContrib.usedColdBasinUnbias).toBe(true);
    expect(mgm17087FullContrib.usedColdBasinUnbias).toBe(true);
    expect(ltawFullContrib.normalizedWeight).toBeLessThan(0.03);
    expect(mgm17087FullContrib.normalizedWeight).toBeLessThan(0.03);

    // Even if WMO 17086 were temporarily absent and only LTAW (-4.8°C) + Turhal (-3.4°C) reported,
    // LTAW is cold-basin unbiased when transported to Tokat Merkez while LTAW's own local runway stays frosty!
    const kazovaOnlyObs: ProvinceLiveStationObs[] = [
      {
        stationId: "LTAW",
        icaoId: "LTAW",
        provinceCode: "TR-60",
        name: "Tokat Kazova Havalimanı",
        lat: 40.3117,
        lon: 36.3711,
        elevationM: 558,
        tempC: -4.8,
        relHumidityPct: 99
      },
      {
        stationId: 17683,
        provinceCode: "TR-60",
        name: "Turhal",
        lat: 40.3753,
        lon: 36.0988,
        elevationM: 528,
        tempC: -3.4,
        relHumidityPct: 95
      }
    ];
    const merkezFromKazova = solveProvinceTopographicSurface({
      spec: SPEC_TR_60,
      target: { lat: 40.3312, lon: 36.5577, elevationM: 611 },
      stations: kazovaOnlyObs,
      drivers: clearCalmNight
    })!;
    const ltawLocalFloor = solveProvinceTopographicSurface({
      spec: SPEC_TR_60,
      target: {
        lat: 40.3117,
        lon: 36.3711,
        elevationM: 558,
        urbanFraction: 0.1
      },
      stations: kazovaOnlyObs,
      drivers: clearCalmNight
    })!;
    const ltawContribAtMerkez = merkezFromKazova.contributions.find(
      (c) => c.stationId === "LTAW"
    )!;
    expect(ltawContribAtMerkez.usedColdBasinUnbias).toBe(true);
    expect(merkezFromKazova.tempC).toBeGreaterThan(ltawLocalFloor.tempC + 1.5);

    // 2. Coastal urban canopy UHI on Giresun Merkez (TR-28) & Altınordu (TR-52) vs rural littoral
    const giresunCenter = resolveProvinceTargetMetadata(SPEC_TR_28, {
      lat: 40.9227,
      lon: 38.3878,
      elevationM: 38
    });
    const giresunUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_28,
      target: giresunCenter,
      drivers: clearCalmNight,
      referenceUrbanFraction: 0.15
    });
    expect(giresunUhi.uhiNocturnalOffsetC).toBeGreaterThan(0.8);

    const altinorduCenter = resolveProvinceTargetMetadata(SPEC_TR_52, {
      lat: 40.9838,
      lon: 37.8858,
      elevationM: 5
    });
    const orduUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_52,
      target: altinorduCenter,
      drivers: clearCalmNight,
      referenceUrbanFraction: 0.18
    });
    expect(orduUhi.uhiNocturnalOffsetC).toBeGreaterThan(0.8);
  });

  it("routes all repaired TR_NATIONAL_CATALOG coastal, mid-slope, alpine, and Kelkit trough districts to exact physical sub-basins and isolates Kabadüz vs Çambaşı & Giresun coast vs Kelkit", () => {
    // 1. TR-28 Giresun: repaired coastal strip vs northern windward valleys vs interior Kelkit trough
    for (const coastalDistrict of [
      "Eynesil",
      "Keşap",
      "Bulancak",
      "Piraziz",
      "Espiye",
      "Tirebolu",
      "Görele"
    ]) {
      const { entry } = expectCatalogSubBasin(
        SPEC_TR_28,
        coastalDistrict,
        "TR28_GIRESUN_COASTAL_STRIP"
      );
      expect(entry.elevationM).toBeLessThanOrEqual(25);
    }

    for (const valleyDistrict of [
      "Güce",
      "Dereli",
      "Yağlıdere",
      "Doğankent",
      "Çanakçı"
    ]) {
      expectCatalogSubBasin(
        SPEC_TR_28,
        valleyDistrict,
        "TR28_AKSU_HARSIT_WINDWARD_SLOPE"
      );
    }

    // Explicit check for prompt-referenced coastal/valley elevations (Eynesil 12m, Keşap 14m, Bulancak 10m, Güce 165m)
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_28, {
        lat: 41.0619,
        lon: 39.1422,
        elevationM: 12
      }).subBasinId
    ).toBe("TR28_GIRESUN_COASTAL_STRIP");
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_28, {
        lat: 40.9161,
        lon: 38.5142,
        elevationM: 14
      }).subBasinId
    ).toBe("TR28_GIRESUN_COASTAL_STRIP");
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_28, {
        lat: 40.9381,
        lon: 38.2325,
        elevationM: 10
      }).subBasinId
    ).toBe("TR28_GIRESUN_COASTAL_STRIP");
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_28, {
        lat: 40.8931,
        lon: 38.8078,
        elevationM: 165
      }).subBasinId
    ).toBe("TR28_AKSU_HARSIT_WINDWARD_SLOPE");

    for (const kelkitDistrict of ["Şebinkarahisar", "Alucra", "Çamoluk"]) {
      const { entry } = expectCatalogSubBasin(
        SPEC_TR_28,
        kelkitDistrict,
        "TR28_KELKIT_SEBINKARAHISAR_INTERIOR"
      );
      expect(entry.elevationM).toBeGreaterThanOrEqual(1000);
    }

    // Kümbet Yaylası (1942m) resolves to Giresun Mountains alpine wall; barrier coupling coast <-> Kelkit <= 0.12
    const kumbetTarget = resolveProvinceTargetMetadata(SPEC_TR_28, {
      lat: 40.562,
      lon: 38.438,
      elevationM: 1942
    });
    expect(kumbetTarget.subBasinId).toBe("TR28_KUMBET_EGRIBEL_ALPINE_WALL");
    expect(
      SPEC_TR_28.barrierCouplingMatrix.TR28_GIRESUN_COASTAL_STRIP
        .TR28_KELKIT_SEBINKARAHISAR_INTERIOR
    ).toBeLessThanOrEqual(0.12);
    expect(
      SPEC_TR_28.barrierCouplingMatrix.TR28_AKSU_HARSIT_WINDWARD_SLOPE
        .TR28_KELKIT_SEBINKARAHISAR_INTERIOR
    ).toBeLessThanOrEqual(0.12);

    // 2. TR-52 Ordu: coast vs Kabadüz (563m) mid-ramp vs Akkuş/Mesudiye/Aybastı/Gürgentepe plateau vs Çambaşı (1991m) alpine
    for (const orduCoast of ["Altınordu", "Fatsa", "Ünye", "Perşembe", "Gülyalı"]) {
      expectCatalogSubBasin(
        SPEC_TR_52,
        orduCoast,
        "TR52_UNYE_FATSA_ALTINORDU_COAST"
      );
    }

    const kabaduzMeta = expectCatalogSubBasin(
      SPEC_TR_52,
      "Kabadüz",
      "TR52_BOZTEPE_ULUBEY_MID_RAMP"
    );
    expect(kabaduzMeta.entry.elevationM).toBe(563);
    for (const orduMid of ["Ulubey", "Kumru", "Korgan", "Kabataş"]) {
      expectCatalogSubBasin(SPEC_TR_52, orduMid, "TR52_BOZTEPE_ULUBEY_MID_RAMP");
    }

    for (const orduInterior of [
      "Akkuş",
      "Mesudiye",
      "Aybastı",
      "Gürgentepe",
      "Gölköy"
    ]) {
      expectCatalogSubBasin(
        SPEC_TR_52,
        orduInterior,
        "TR52_AKKUS_MESUDIYE_INTERIOR_PLATEAU"
      );
    }

    const cambasiMeta = expectCatalogSubBasin(
      SPEC_TR_52,
      "Çambaşı Kayak",
      "TR52_CAMBASI_KARAGOL_ALPINE"
    );
    expect(cambasiMeta.entry.elevationM).toBe(1991);
    expect(
      SPEC_TR_52.barrierCouplingMatrix.TR52_UNYE_FATSA_ALTINORDU_COAST
        .TR52_AKKUS_MESUDIYE_INTERIOR_PLATEAU
    ).toBeLessThanOrEqual(0.12);

    // Direct Kabadüz (563m mid-ramp) vs Çambaşı (1991m alpine summit) vertical & barrier isolation
    const orduRampStations: ProvinceLiveStationObs[] = [
      {
        stationId: 17033,
        provinceCode: "TR-52",
        name: "Altınordu",
        lat: 40.9838,
        lon: 37.8858,
        elevationM: 5,
        tempC: 9.2,
        relHumidityPct: 76
      },
      {
        stationId: 18534,
        provinceCode: "TR-52",
        name: "Ulubey",
        lat: 40.8733,
        lon: 37.7528,
        elevationM: 607,
        tempC: 5.1,
        relHumidityPct: 82
      },
      {
        stationId: 18525,
        provinceCode: "TR-52",
        name: "Çambaşı",
        lat: 40.6334,
        lon: 37.9359,
        elevationM: 1991,
        tempC: -5.2,
        relHumidityPct: 91,
        snowDepthCm: 72
      }
    ];
    const kabaduzSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_52,
      target: {
        lat: kabaduzMeta.entry.lat,
        lon: kabaduzMeta.entry.lon,
        elevationM: kabaduzMeta.entry.elevationM
      },
      stations: orduRampStations,
      drivers: { localHour: 12, month: 1, isNight: false, cloudCoverPct: 85, hasSnowpack: true }
    })!;
    const cambasiSurf = solveProvinceTopographicSurface({
      spec: SPEC_TR_52,
      target: {
        lat: cambasiMeta.entry.lat,
        lon: cambasiMeta.entry.lon,
        elevationM: cambasiMeta.entry.elevationM
      },
      stations: orduRampStations,
      drivers: { localHour: 12, month: 1, isNight: false, cloudCoverPct: 85, hasSnowpack: true }
    })!;
    expect(kabaduzSurf.tempC).toBeGreaterThan(4.0);
    expect(cambasiSurf.tempC).toBeLessThan(-4.0);
    expect(kabaduzSurf.tempC - cambasiSurf.tempC).toBeGreaterThan(8.5);

    // 3. TR-60 Tokat: Kelkit trough vs Kazova basin vs Zile-Artova plateau vs Başçiftlik crest
    for (const kelkitLow of ["Erbaa", "Niksar", "Reşadiye"]) {
      expectCatalogSubBasin(
        SPEC_TR_60,
        kelkitLow,
        "TR60_ERBAA_NIKSAR_KELKIT_TROUGH"
      );
    }
    for (const kazovaTown of ["Tokat Merkez", "Turhal", "Pazar"]) {
      expectCatalogSubBasin(
        SPEC_TR_60,
        kazovaTown,
        "TR60_KAZOVA_YESILIRMAK_BASIN"
      );
    }
    for (const coldPlateau of ["Zile", "Artova", "Almus", "Sulusaray", "Yeşilyurt"]) {
      expectCatalogSubBasin(
        SPEC_TR_60,
        coldPlateau,
        "TR60_ZILE_ARTOVA_CAMLIBEL_PLATEAU"
      );
    }
    expectCatalogSubBasin(
      SPEC_TR_60,
      "Başçiftlik",
      "TR60_BASCIFTLIK_CANIK_CREST"
    );

    // Every single catalog entry in TR-28, TR-52, TR-60 resolves to a valid subBasin of its own spec
    for (const spec of REG_11_SPECS) {
      const validIds = new Set(spec.subBasins.map((s) => s.id));
      const entries = getTrCatalogByProvince(spec.provinceCode);
      expect(entries.length).toBeGreaterThanOrEqual(13);
      for (const e of entries) {
        const res = resolveProvinceTargetMetadata(spec, {
          lat: e.lat,
          lon: e.lon,
          elevationM: e.elevationM
        });
        expect(validIds.has(res.subBasinId)).toBe(true);
      }
    }
  });

  it("verifies 100% MGM_STATION_DEM_BY_ISTNO & cross-province proxy locks (18559->TR-28, 18223->TR-61) and proves resolveNationalSynopticRegime across Black Sea Foehn vs Orographic/DEK vs Kazova inversion", () => {
    // 1. Strict DEM & ownership parity across all numeric stationOverrides & marine sensors
    for (const spec of REG_11_SPECS) {
      const centerIstNo = spec.primaryCenter.mgmIstNo;
      expect(MGM_STATION_DEM_BY_ISTNO[centerIstNo]).toBe(
        spec.primaryCenter.demVerifiedElevationM
      );
      expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[centerIstNo]).toBe(spec.provinceCode);

      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        const numKey = Number(key);
        if (Number.isFinite(numKey)) {
          expect(
            MGM_STATION_DEM_BY_ISTNO[numKey],
            `${spec.provinceCode} stationOverride ${numKey} DEM mismatch`
          ).toBe(ov.demElevationM);
          expect(
            STATIC_MGM_ISTNO_OWNER_PROVINCE[numKey],
            `${spec.provinceCode} stationOverride ${numKey} owner mismatch`
          ).toBe(spec.provinceCode);
        }
      }

      for (const wb of spec.waterBodies) {
        for (const mId of wb.mgmMarineStationIds) {
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[mId]).toBe(spec.provinceCode);
        }
      }
    }

    // Cross-province proxy station locks: 18559 (Eynesil Ören) -> TR-28; 18223 (Çanakçı proxy) -> TR-61
    expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[18559]).toBe("TR-28" satisfies TrProvinceCode);
    expect(CROSS_PROVINCE_PROXY_MERKEZ_IDS.has(96107)).toBe(true);
    expect(CROSS_PROVINCE_PROXY_DETAILS[96107]?.ownerProvince).toBe("TR-28");
    expect(isMgmStationOwnedByProvince(18559, "TR-28")).toBe(true);
    expect(isMgmStationOwnedByProvince(18559, "TR-61")).toBe(false);

    expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[18223]).toBe("TR-61");
    expect(CROSS_PROVINCE_PROXY_MERKEZ_IDS.has(92809)).toBe(true);
    expect("18223" in SPEC_TR_28.stationOverrides).toBe(false);

    // 2. Giresun (TR-28) & Ordu (TR-52) Southerly Black Sea Foehn ("LODOS_FOEHN")
    const giresunCoast = resolveProvinceTargetMetadata(SPEC_TR_28, {
      lat: 40.9227,
      lon: 38.3878,
      elevationM: 38
    });
    const giresunFoehnBarrier = applyDirectionalBarrierRules({
      spec: SPEC_TR_28,
      target: giresunCoast,
      drivers: {
        localHour: 14,
        month: 1,
        isNight: false,
        cloudCoverPct: 25,
        wind850DirDeg: 185,
        wind850SpeedKmh: 58,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 36,
        bruntVaisalaFreqS1: 0.0085
      }
    });
    const giresunFoehnRegime = resolveNationalSynopticRegime({
      spec: SPEC_TR_28,
      subBasinId: giresunCoast.subBasinId,
      barrierEffect: giresunFoehnBarrier
    });
    expect(giresunFoehnRegime.regime).toBe("LODOS_FOEHN");
    expect(giresunFoehnRegime.isGenuineLeeFoehn).toBe(true);
    expect(giresunFoehnRegime.suppressFoehnDrizzle).toBe(true);

    const orduCoast = resolveProvinceTargetMetadata(SPEC_TR_52, {
      lat: 40.9838,
      lon: 37.8858,
      elevationM: 5
    });
    const orduFoehnBarrier = applyDirectionalBarrierRules({
      spec: SPEC_TR_52,
      target: orduCoast,
      drivers: {
        localHour: 15,
        month: 2,
        isNight: false,
        cloudCoverPct: 20,
        wind850DirDeg: 190,
        wind850SpeedKmh: 54,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 32,
        bruntVaisalaFreqS1: 0.0085
      }
    });
    const orduFoehnRegime = resolveNationalSynopticRegime({
      spec: SPEC_TR_52,
      subBasinId: orduCoast.subBasinId,
      barrierEffect: orduFoehnBarrier
    });
    expect(orduFoehnRegime.regime).toBe("LODOS_FOEHN");
    expect(orduFoehnRegime.isGenuineLeeFoehn).toBe(true);
    expect(orduFoehnRegime.suppressFoehnDrizzle).toBe(true);

    // 3. Northerly Onshore Orographic Upslope ("OROGRAPHIC_UPSLOPE") & Black Sea DEK ("SEA_EFFECT_CONVECTIVE")
    const giresunUpslopeBarrier = applyDirectionalBarrierRules({
      spec: SPEC_TR_28,
      target: giresunCoast,
      drivers: {
        localHour: 11,
        month: 1,
        isNight: false,
        cloudCoverPct: 95,
        wind850DirDeg: 335,
        wind850SpeedKmh: 44,
        wind10mDirDeg: 330,
        wind10mSpeedKmh: 30
      }
    });
    const giresunUpslopeRegime = resolveNationalSynopticRegime({
      spec: SPEC_TR_28,
      subBasinId: giresunCoast.subBasinId,
      barrierEffect: giresunUpslopeBarrier
    });
    expect(giresunUpslopeRegime.regime).toBe("OROGRAPHIC_UPSLOPE");
    expect(giresunUpslopeRegime.isUpslopeOrographic).toBe(true);
    expect(giresunUpslopeRegime.suppressFoehnDrizzle).toBe(false);

    // Polar outbreak over ~9.2–9.4°C January Black Sea (T850 = -10°C => ΔT > 19°C >= dekHeavyDeltaTC 14.5°C)
    const giresunDekWb = evaluateProvinceWaterBodyRegime({
      spec: SPEC_TR_28,
      subBasinId: "TR28_GIRESUN_COASTAL_STRIP",
      month: 1,
      windDirDeg: 345,
      windSpeedKmh: 28,
      surfaceTempC: 2.0,
      relHumidityPct: 88,
      temp850C: -10.0,
      precipMmHr: 2.5
    });
    expect(giresunDekWb.isTrueSeaBody).toBe(true);
    expect(giresunDekWb.dekStatus).toBe("heavy_dek");

    const orduDekRegime = resolveNationalSynopticRegime({
      spec: SPEC_TR_52,
      subBasinId: "TR52_UNYE_FATSA_ALTINORDU_COAST",
      month: 1,
      wind10mDirDeg: 345,
      wind10mSpeedKmh: 26,
      surfaceTempC: 2.2,
      relHumidityPct: 86,
      temp850C: -10.0,
      precipMmHr: 2.0
    });
    expect(orduDekRegime.regime).toBe("SEA_EFFECT_CONVECTIVE");
    expect(orduDekRegime.isSeaEffectConvective).toBe(true);
    expect(orduDekRegime.suppressFoehnDrizzle).toBe(false);

    // 4. Landlocked Tokat (TR-60): zero false DEK under -12°C 850 hPa, and Kazova nocturnal COLD_POOL_INVERSION
    const tokatColdOutbreak = resolveNationalSynopticRegime({
      spec: SPEC_TR_60,
      subBasinId: "TR60_KAZOVA_YESILIRMAK_BASIN",
      month: 1,
      wind10mDirDeg: 350,
      wind10mSpeedKmh: 28,
      surfaceTempC: -4.0,
      relHumidityPct: 82,
      temp850C: -12.0,
      precipMmHr: 1.2
    });
    expect(tokatColdOutbreak.isSeaEffectConvective).toBe(false);
    expect(tokatColdOutbreak.regime).not.toBe("SEA_EFFECT_CONVECTIVE");

    const tokatKazovaInversion = resolveNationalSynopticRegime({
      spec: SPEC_TR_60,
      subBasinId: "TR60_KAZOVA_YESILIRMAK_BASIN",
      boundaryLayerState: "STRONG_INVERSION",
      inversionStrengthC: 3.8,
      stratusLockActive: true,
      isNight: true,
      wind10mSpeedKmh: 4
    });
    expect(tokatKazovaInversion.regime).toBe("COLD_POOL_INVERSION");
    expect(tokatKazovaInversion.isColdPoolInversion).toBe(true);
    expect(tokatKazovaInversion.suppressFoehnDrizzle).toBe(false);
  });
});
