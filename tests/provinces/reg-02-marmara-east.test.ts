import { describe, expect, it } from "vitest";
import {
  pointInProvincePolygon,
  resolveProvinceCode
} from "../../lib/provinces/geo-adm1-resolver";
import {
  interpolateProvinceOrographicWeight,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import {
  getTrCatalogByProvince,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import { evaluateProvinceWaterBodyRegime } from "../../lib/provinces/engine/province-vertical-profile";
import { resolveNationalSynopticRegime } from "../../lib/provinces/national-synoptic-bridge";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";
import PROVINCE_SPEC_TR_10_DEFAULT, {
  PROVINCE_SPEC_TR_10,
  SPEC_TR_10,
  TR_10_CALIBRATION_ANCHOR_META
} from "../../lib/provinces/specs/tr-10";
import PROVINCE_SPEC_TR_34_DEFAULT, {
  PROVINCE_SPEC_TR_34,
  SPEC_TR_34,
  TR_34_UHI_CANOPY_SPEC
} from "../../lib/provinces/specs/tr-34";
import PROVINCE_SPEC_TR_41_DEFAULT, {
  PROVINCE_SPEC_TR_41,
  SPEC_TR_41,
  TR_41_CALIBRATION_ANCHOR_META
} from "../../lib/provinces/specs/tr-41";
import PROVINCE_SPEC_TR_77_DEFAULT, {
  PROVINCE_SPEC_TR_77,
  SPEC_TR_77,
  TR_77_CALIBRATION_ANCHOR_META
} from "../../lib/provinces/specs/tr-77";

const REG_02_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_10,
  PROVINCE_SPEC_TR_34,
  PROVINCE_SPEC_TR_41,
  PROVINCE_SPEC_TR_77
];

function collectAllSpecMgmIds(spec: ProvinceSpec): number[] {
  const ids = new Set<number>([
    spec.primaryCenter.mgmIstNo,
    spec.primaryCenter.mgmSaatlikIstNo
  ]);
  for (const key of Object.keys(spec.stationOverrides)) {
    const n = Number(key);
    if (Number.isFinite(n)) ids.add(n);
    const sid = Number(spec.stationOverrides[key].stationId);
    if (Number.isFinite(sid)) ids.add(sid);
  }
  for (const wb of spec.waterBodies) {
    for (const mId of wb.mgmMarineStationIds) {
      ids.add(mId);
    }
  }
  return [...ids];
}

describe("Wave 3A REG-02: East & South Marmara Bespoke Physics & Bursa TR-16 Isolation Shield", () => {
  it("exports valid Tier-A ProvinceSpec contracts with consistent 4-band hypsometry, 9-point stencils, and symmetric coupling matrices", () => {
    expect(PROVINCE_SPEC_TR_10_DEFAULT).toBe(PROVINCE_SPEC_TR_10);
    expect(PROVINCE_SPEC_TR_34_DEFAULT).toBe(PROVINCE_SPEC_TR_34);
    expect(PROVINCE_SPEC_TR_41_DEFAULT).toBe(PROVINCE_SPEC_TR_41);
    expect(PROVINCE_SPEC_TR_77_DEFAULT).toBe(PROVINCE_SPEC_TR_77);

    expect(SPEC_TR_10).toBe(PROVINCE_SPEC_TR_10);
    expect(SPEC_TR_34).toBe(PROVINCE_SPEC_TR_34);
    expect(SPEC_TR_41).toBe(PROVINCE_SPEC_TR_41);
    expect(SPEC_TR_77).toBe(PROVINCE_SPEC_TR_77);

    for (const spec of REG_02_SPECS) {
      expect(spec.region).toBe("MARMARA");
      expect(spec.climateRegion).toBe("MARMARA");
      expect(spec.calibrationTier).toBe("TIER_A_WMO");
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.curatedSubLocations).toHaveLength(4);
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(
        TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands
      );

      const knots = spec.verticalProfileSpec.piecewiseKnotsM;
      expect(knots[0]).toBeLessThan(knots[1]);
      expect(knots[1]).toBeLessThan(knots[2]);
      expect(knots[2]).toBeLessThan(knots[3]);
      expect(knots[3]).toBeLessThanOrEqual(spec.verticalProfileSpec.maxPhysicalPeakM);

      const subIds = spec.subBasins.map((sb) => sb.id);
      for (const a of subIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subIds) {
          const ab = spec.barrierCouplingMatrix[a]?.[b];
          const ba = spec.barrierCouplingMatrix[b]?.[a];
          expect(ab).toBeGreaterThan(0);
          expect(ab).toBeLessThanOrEqual(1.0);
          expect(ab).toBeCloseTo(ba, 6);
        }
      }

      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subIds).toContain(ov.subBasinId);
      }

      // AUD01-DEFECT-01 lock: unhinted primaryCenter resolves strictly to primaryCenter.subBasinId
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenter.subBasinId).toBe(spec.primaryCenter.subBasinId);

      // AUD01-DEFECT-02 lock: all curatedSubLocations stay strictly inside their own ADM1 polygon
      for (const loc of spec.curatedSubLocations) {
        const unhintedGeo = resolveProvinceCode({ lat: loc.lat, lon: loc.lon });
        const resolved = resolveProvinceCode({
          lat: loc.lat,
          lon: loc.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(unhintedGeo.provinceCode).toBe(spec.provinceCode);
        expect(
          resolved.provinceCode,
          `Sub-location ${loc.id} leaked to ${resolved.provinceCode}`
        ).toBe(spec.provinceCode);
      }
    }

    // AUD01-DEFECT-04 lock: Bandırma open-sea sampleCoord lies over Sea of Marmara water, not Kapıdağ land
    const bandirmaSea = PROVINCE_SPEC_TR_10.waterBodies.find(
      (wb) => wb.id === "south_marmara_bandirma_sea"
    )!;
    expect(
      pointInProvincePolygon(
        bandirmaSea.sampleCoord.lat,
        bandirmaSea.sampleCoord.lon,
        "TR-10"
      )
    ).toBe(false);

    // AUD01-DEFECT-03 lock: Şile Black Sea belt never self-shadows under onshore Poyraz
    const sileTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_34, {
      lat: 41.1689,
      lon: 29.6005,
      elevationM: 83,
      subBasinId: "black_sea_north_belt"
    });
    const silePoyraz = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_34,
      target: sileTarget,
      drivers: {
        localHour: 2,
        month: 1,
        isNight: true,
        cloudCoverPct: 90,
        wind850DirDeg: 10,
        wind850SpeedKmh: 17
      }
    });
    expect(silePoyraz.activeRegime).not.toBe("RAIN_SHADOW");
    expect(silePoyraz.precipMultiplier).toBeGreaterThanOrEqual(1.0);
  });

  it("TR-34 Istanbul: models Black Sea 420 km DEK bands + Marmara buffering, Bosphorus 15°-45°/195°-225° Venturi, Aydos 537 m snow differential, and 3.1°C UHI", () => {
    expect(PROVINCE_SPEC_TR_34.icaoWhitelist).toEqual(["LTFM", "LTBA", "LTFJ"]);
    expect(PROVINCE_SPEC_TR_34.primaryCenter.wmoId).toBe("17060");
    expect(TR_34_UHI_CANOPY_SPEC.maxCanopyWarmingC).toBeCloseTo(3.1, 2);

    const blackSea = PROVINCE_SPEC_TR_34.waterBodies.find((w) => w.id === "sw_black_sea_istanbul");
    const marmara = PROVINCE_SPEC_TR_34.waterBodies.find((w) => w.id === "sea_of_marmara_istanbul");
    expect(blackSea).toBeDefined();
    expect(marmara).toBeDefined();
    expect(blackSea!.kind).toBe("open_sea");
    expect(blackSea!.effectiveFetchKm).toBe(420);
    expect(blackSea!.dekWatchDeltaTC).toBeLessThanOrEqual(11.5);
    expect(blackSea!.dekHeavyDeltaTC).toBeLessThanOrEqual(14.0);
    expect(marmara!.kind).toBe("inland_sea");
    expect(marmara!.subBasinInfluenceWeights.marmara_urban_core).toBeGreaterThan(0.85);

    // Bosphorus bidirectional Venturi channel: 30° ± 15° => 15°..45° Poyraz & 195°..225° Lodos
    const bosphorus = PROVINCE_SPEC_TR_34.venturiCorridors[0];
    expect(bosphorus.bidirectional).toBe(true);
    expect(bosphorus.channelAxisFromDeg - bosphorus.sectorHalfWidthDeg).toBe(15);
    expect(bosphorus.channelAxisFromDeg + bosphorus.sectorHalfWidthDeg).toBe(45);
    const oppositeAxis = (bosphorus.channelAxisFromDeg + 180) % 360;
    expect(oppositeAxis - bosphorus.sectorHalfWidthDeg).toBe(195);
    expect(oppositeAxis + bosphorus.sectorHalfWidthDeg).toBe(225);

    const poyrazVenturi = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_34.venturiCorridors,
      targetLat: 41.118,
      targetLon: 29.062,
      windDirDeg: 30,
      windSpeedKmh: 28
    });
    const lodosVenturi = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_34.venturiCorridors,
      targetLat: 41.118,
      targetLon: 29.062,
      windDirDeg: 210,
      windSpeedKmh: 28
    });
    expect(poyrazVenturi.speedMultiplier).toBeGreaterThan(1.25);
    expect(lodosVenturi.speedMultiplier).toBeGreaterThan(1.25);
    expect(poyrazVenturi.suppressesNocturnalInversion).toBe(true);

    // Nocturnal Oke (1987) UHI warming between rural Çatalca (0.08) and Şişli core (0.97)
    const sisliTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_34, {
      lat: 41.0547,
      lon: 28.9683,
      elevationM: 63,
      subBasinId: "marmara_urban_core",
      urbanFraction: 0.97
    });
    const uhi = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_34,
      target: sisliTarget,
      drivers: {
        localHour: 2,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3
      },
      referenceUrbanFraction: 0.08
    });
    expect(uhi.uhiNocturnalOffsetC).toBeGreaterThan(2.0);
    expect(uhi.uhiNocturnalOffsetC).toBeLessThanOrEqual(3.15);

    // Zero Kocaeli Gebze (17639) / Çayırova (19115) leak into TR-34
    const tr34Ids = new Set(collectAllSpecMgmIds(PROVINCE_SPEC_TR_34));
    expect(tr34Ids.has(17639)).toBe(false);
    expect(tr34Ids.has(19115)).toBe(false);
  });

  it("TR-41 Kocaeli: models Izmit-Sapanca trench, Samanli/Kartepe (1602 m) heavy DEK orographic snow & Lodos foehn, and blocks LTFJ & Bursa Iznik/Orhangazi", () => {
    expect(PROVINCE_SPEC_TR_41.icaoWhitelist).toEqual(["LTBQ"]);
    expect(PROVINCE_SPEC_TR_41.icaoWhitelist).not.toContain("LTFJ");
    expect(PROVINCE_SPEC_TR_41.icaoWhitelist).not.toContain("LTBR");
    expect(TR_41_CALIBRATION_ANCHOR_META.meteostatStationId).toBe("LTBQ0");

    // Kartepe 1602 m northerly DEK upslope snow enhancement vs Izmit Lodos foehn
    const kartepeTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_41, {
      lat: 40.6557,
      lon: 30.0954,
      elevationM: 1602,
      subBasinId: "samanli_kartepe_alpine"
    });
    const dekOrographic = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_41,
      target: kartepeTarget,
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 95,
        wind850DirDeg: 15,
        wind850SpeedKmh: 45
      }
    });
    expect(dekOrographic.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(dekOrographic.precipMultiplier).toBeGreaterThan(1.45);

    const izmitTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_41, {
      lat: 40.7663,
      lon: 29.9173,
      elevationM: 74,
      subBasinId: "izmit_sapanca_trench"
    });
    const lodosFoehn = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_41,
      target: izmitTarget,
      drivers: {
        localHour: 14,
        month: 2,
        isNight: false,
        cloudCoverPct: 35,
        wind850DirDeg: 205,
        wind850SpeedKmh: 52
      }
    });
    expect(lodosFoehn.activeRegime).toBe("FOEHN_LEE");
    expect(lodosFoehn.foehnTempDeltaC).toBeGreaterThan(1.5);

    const wIzmit = interpolateProvinceOrographicWeight(TR81_HYPSOMETRIC_PROFILES["TR-41"], 74);
    const wKartepe = interpolateProvinceOrographicWeight(TR81_HYPSOMETRIC_PROFILES["TR-41"], 1602);
    expect(wKartepe - wIzmit).toBeGreaterThan(0.5);

    const tr41Ids = new Set(collectAllSpecMgmIds(PROVINCE_SPEC_TR_41));
    expect(tr41Ids.has(17661)).toBe(false); // Bursa İznik
    expect(tr41Ids.has(18755)).toBe(false); // Bursa İznik Radar
    expect(tr41Ids.has(18387)).toBe(false); // Bursa Orhangazi
  });

  it("TR-77 Yalova: models Samanli (926 m Bespinar/Termal) maritime north slope, empty live METAR whitelist (LTBP0 archive only), and 100% polygon + Cressman firewall split from Bursa Gemlik/Orhangazi", () => {
    expect(PROVINCE_SPEC_TR_77.icaoWhitelist).toEqual([]);
    expect(TR_77_CALIBRATION_ANCHOR_META.historicalWmoArchiveId).toBe("LTBP0");
    expect(TR_77_CALIBRATION_ANCHOR_META.liveCivilMetarAllowed).toBe(false);
    expect(PROVINCE_SPEC_TR_77.verticalProfileSpec.maxPhysicalPeakM).toBe(926);

    // Exact polygon separation across the Yalova (TR-77) vs Bursa (TR-16) Samanlı / Gemlik border
    expect(resolveProvinceCode({ lat: 40.5478, lon: 28.8408, countryCode: "TR" }).provinceCode).toBe("TR-77"); // Armutlu
    expect(resolveProvinceCode({ lat: 40.6421, lon: 29.106, countryCode: "TR" }).provinceCode).toBe("TR-77"); // Çınarcık
    expect(resolveProvinceCode({ lat: 40.7142, lon: 29.5092, countryCode: "TR" }).provinceCode).toBe("TR-77"); // Altınova
    expect(resolveProvinceCode({ lat: 40.4325, lon: 29.1564, countryCode: "TR" }).provinceCode).toBe("TR-16"); // Gemlik (Bursa)
    expect(resolveProvinceCode({ lat: 40.491, lon: 29.3276, countryCode: "TR" }).provinceCode).toBe("TR-16"); // Orhangazi (Bursa)

    // Cressman boundary firewall: Bursa Gemlik & Istanbul Sabiha Gökçen observations are strictly rejected!
    const yalovaSolved = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_77,
      target: { lat: 40.6604, lon: 29.2867, elevationM: 4 },
      stations: [
        {
          stationId: 17119,
          provinceCode: "TR-77",
          name: "Yalova Merkez",
          lat: 40.6604,
          lon: 29.2867,
          elevationM: 4,
          tempC: 11.4,
          relHumidityPct: 78,
          windSpeedKmh: 22,
          windDirDeg: 38
        },
        {
          stationId: 17663,
          provinceCode: "TR-16",
          name: "Bursa Gemlik (MUST REJECT)",
          lat: 40.4401,
          lon: 29.1503,
          elevationM: 85,
          tempC: 24.0
        },
        {
          stationId: "LTFJ",
          provinceCode: "TR-34",
          icaoId: "LTFJ",
          name: "Istanbul LTFJ (MUST REJECT)",
          lat: 40.8928,
          lon: 29.2972,
          elevationM: 99,
          tempC: 2.0
        }
      ],
      drivers: {
        localHour: 12,
        month: 1,
        isNight: false,
        cloudCoverPct: 60,
        wind10mDirDeg: 38,
        wind10mSpeedKmh: 22
      }
    });
    expect(yalovaSolved).not.toBeNull();
    expect(yalovaSolved!.acceptedStationCount).toBe(1);
    expect(yalovaSolved!.rejectedCrossBorderCount).toBe(2);
    expect(yalovaSolved!.tempC).toBeCloseTo(11.4, 1);
  });

  it("TR-10 Balikesir: models dual-sea (Marmara Poyraz + Edremit Imbat), Kaz Daglari 1774 m south orographic rain & north foehn, central frost hollow, and strict Karacabey/MKP border split", () => {
    expect(PROVINCE_SPEC_TR_10.icaoWhitelist).toEqual(["LTBG", "LTFD", "LTBF"]);
    expect(PROVINCE_SPEC_TR_10.icaoWhitelist).not.toContain("LTBR");
    expect(TR_10_CALIBRATION_ANCHOR_META.wmoStationId).toBe("17150");

    const marmaraSea = PROVINCE_SPEC_TR_10.waterBodies.find((w) => w.id === "south_marmara_bandirma_sea");
    const aegeanSea = PROVINCE_SPEC_TR_10.waterBodies.find((w) => w.id === "north_aegean_edremit_gulf");
    expect(marmaraSea?.kind).toBe("inland_sea");
    expect(aegeanSea?.kind).toBe("open_sea");
    expect(aegeanSea?.seaBreezeSpec.maxCoolingAmplitudeC).toBeGreaterThanOrEqual(3.2);

    // Kaz Dağları (1774 m): Southerly Aegean Lodos -> heavy UPSLOPE_OROGRAPHIC rain on south wall
    const kazSouthTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_10, {
      lat: 39.6763,
      lon: 26.9201,
      elevationM: 1244,
      subBasinId: "kazdaglari_south_wall"
    });
    const kazUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_10,
      target: kazSouthTarget,
      drivers: {
        localHour: 10,
        month: 12,
        isNight: false,
        cloudCoverPct: 95,
        wind850DirDeg: 210,
        wind850SpeedKmh: 50
      }
    });
    expect(kazUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(kazUpslope.precipMultiplier).toBeGreaterThan(1.45);

    // Kaz Dağları: Northerly Poyraz -> North Foehn warming descending into Edremit Bay!
    const edremitCoastTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_10, {
      lat: 39.5895,
      lon: 27.0194,
      elevationM: 21,
      subBasinId: "edremit_ayvalik_aegean_bay"
    });
    const kazNorthFoehn = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_10,
      target: edremitCoastTarget,
      drivers: {
        localHour: 15,
        month: 3,
        isNight: false,
        cloudCoverPct: 20,
        wind850DirDeg: 20,
        wind850SpeedKmh: 54
      }
    });
    expect(kazNorthFoehn.activeRegime).toBe("FOEHN_LEE");
    expect(kazNorthFoehn.foehnTempDeltaC).toBeGreaterThan(1.4);

    // Daytime Aegean İmbat cooling on Edremit Bay in July
    const imbat = computeProvinceMicroclimateOffsetC({
      spec: PROVINCE_SPEC_TR_10,
      target: edremitCoastTarget,
      drivers: {
        localHour: 15,
        month: 7,
        isNight: false,
        cloudCoverPct: 5,
        wind10mDirDeg: 255,
        wind10mSpeedKmh: 20
      },
      ambientTempC: 34.0
    });
    expect(imbat.seaBreezeOffsetC).toBeLessThan(-1.2);

    // Central Susurluk–Balıkesir frost hollow enclosure & Bursa Karacabey/MKP border split
    expect(PROVINCE_SPEC_TR_10.inversionAndWedgeSpec.topographicEnclosureIndex).toBeGreaterThanOrEqual(0.7);
    expect(resolveProvinceCode({ lat: 39.9173, lon: 28.1647, countryCode: "TR" }).provinceCode).toBe("TR-10"); // Susurluk
    expect(resolveProvinceCode({ lat: 40.3322, lon: 27.9966, countryCode: "TR" }).provinceCode).toBe("TR-10"); // Bandırma
    expect(resolveProvinceCode({ lat: 40.1319, lon: 28.332, countryCode: "TR" }).provinceCode).toBe("TR-16"); // Karacabey (Bursa)
    expect(resolveProvinceCode({ lat: 40.0484, lon: 28.4234, countryCode: "TR" }).provinceCode).toBe("TR-16"); // Mustafakemalpaşa (Bursa)
  });

  it("enforces 0.00% station & ICAO intersection against TR-16 Bursa and across all 4 neighbor provinces", () => {
    const bursaStationIds = new Set<number>();
    for (const [istStr, owner] of Object.entries(STATIC_MGM_ISTNO_OWNER_PROVINCE)) {
      if (owner === "TR-16") {
        bursaStationIds.add(Number(istStr));
      }
    }
    for (const entry of TR_NATIONAL_CATALOG) {
      if (entry.provinceCode === "TR-16" && entry.mgmSondurumIstNo) {
        bursaStationIds.add(entry.mgmSondurumIstNo);
      }
    }
    expect(bursaStationIds.size).toBeGreaterThanOrEqual(25);

    const seenByProvince = new Map<TrProvinceCode, Set<number>>();
    for (const spec of REG_02_SPECS) {
      expect(spec.icaoWhitelist).not.toContain("LTBR");

      const ids = collectAllSpecMgmIds(spec);
      expect(ids.length).toBeGreaterThanOrEqual(7);

      for (const istNo of ids) {
        expect(
          bursaStationIds.has(istNo),
          `Station ${istNo} in ${spec.provinceCode} illegally intersects TR-16 Bursa!`
        ).toBe(false);

        expect(
          STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo],
          `Station ${istNo} in ${spec.provinceCode} belongs to ${STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]}`
        ).toBe(spec.provinceCode);

        for (const [otherProv, otherSet] of seenByProvince.entries()) {
          expect(
            otherSet.has(istNo),
            `Station ${istNo} shared between ${spec.provinceCode} and ${otherProv}`
          ).toBe(false);
        }
      }

      seenByProvince.set(spec.provinceCode, new Set(ids));
    }
  });

  it("resolves all 82 TR_NATIONAL_CATALOG entries across TR-10, TR-34, TR-41, and TR-77 into their exact physical sub-basins", () => {
    const specByCode: Record<string, ProvinceSpec> = {
      "TR-10": SPEC_TR_10,
      "TR-34": SPEC_TR_34,
      "TR-41": SPEC_TR_41,
      "TR-77": SPEC_TR_77
    };

    let totalVerified = 0;
    for (const [code, spec] of Object.entries(specByCode)) {
      const entries = getTrCatalogByProvince(code as TrProvinceCode);
      expect(entries.length).toBeGreaterThanOrEqual(7);
      const validBasinIds = new Set(spec.subBasins.map((sb) => sb.id));

      for (const entry of entries) {
        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(
          validBasinIds.has(resolved.subBasinId),
          `${code} ${entry.name} resolved to unknown sub-basin ${resolved.subBasinId}`
        ).toBe(true);
        totalVerified++;
      }
    }
    expect(totalVerified).toBe(82);

    const resolveNamed = (spec: ProvinceSpec, name: string, overrideElevM?: number) => {
      const entry = getTrCatalogByProvince(spec.provinceCode).find(
        (e) => e.name === name
      );
      expect(entry, `Missing catalog entry ${name} in ${spec.provinceCode}`).toBeDefined();
      return resolveProvinceTargetMetadata(spec, {
        lat: entry!.lat,
        lon: entry!.lon,
        elevationM: overrideElevM ?? entry!.elevationM
      });
    };

    // TR-34 Istanbul district microclimate assignments
    expect(resolveNamed(SPEC_TR_34, "Çatalca").subBasinId).toBe("catalca_silivri_rural");
    expect(resolveNamed(SPEC_TR_34, "Silivri").subBasinId).toBe("catalca_silivri_rural");
    expect(resolveNamed(SPEC_TR_34, "Adalar").subBasinId).toBe("marmara_urban_core");
    expect(resolveNamed(SPEC_TR_34, "Bakırköy").subBasinId).toBe("marmara_urban_core");
    expect(resolveNamed(SPEC_TR_34, "Kadıköy").subBasinId).toBe("marmara_urban_core");
    expect(resolveNamed(SPEC_TR_34, "Pendik").subBasinId).toBe("marmara_urban_core");
    expect(resolveNamed(SPEC_TR_34, "Şile").subBasinId).toBe("black_sea_north_belt");
    expect(resolveNamed(SPEC_TR_34, "Arnavutköy").subBasinId).toBe("black_sea_north_belt");
    expect(resolveNamed(SPEC_TR_34, "Sarıyer").subBasinId).toBe("bosphorus_strait");
    expect(resolveNamed(SPEC_TR_34, "Beykoz").subBasinId).toBe("bosphorus_strait");
    expect(resolveNamed(SPEC_TR_34, "Ümraniye").subBasinId).toBe("aydos_camlica_highlands");
    expect(resolveNamed(SPEC_TR_34, "Başakşehir").subBasinId).toBe("aydos_camlica_highlands");

    // TR-10 Balıkesir dual-sea & interior basin district assignments
    expect(resolveNamed(SPEC_TR_10, "Balya").subBasinId).toBe("balikesir_susurluk_basin");
    expect(resolveNamed(SPEC_TR_10, "Altıeylül").subBasinId).toBe("balikesir_susurluk_basin");
    expect(resolveNamed(SPEC_TR_10, "Karesi").subBasinId).toBe("balikesir_susurluk_basin");
    expect(resolveNamed(SPEC_TR_10, "Susurluk").subBasinId).toBe("balikesir_susurluk_basin");
    expect(resolveNamed(SPEC_TR_10, "Ayvalık").subBasinId).toBe("edremit_ayvalik_aegean_bay");
    expect(resolveNamed(SPEC_TR_10, "Edremit").subBasinId).toBe("edremit_ayvalik_aegean_bay");
    expect(resolveNamed(SPEC_TR_10, "Burhaniye").subBasinId).toBe("edremit_ayvalik_aegean_bay");
    expect(resolveNamed(SPEC_TR_10, "Bandırma").subBasinId).toBe("bandirma_erdek_marmara_coast");
    expect(resolveNamed(SPEC_TR_10, "Erdek").subBasinId).toBe("bandirma_erdek_marmara_coast");
    expect(resolveNamed(SPEC_TR_10, "Marmara").subBasinId).toBe("bandirma_erdek_marmara_coast");
    expect(resolveNamed(SPEC_TR_10, "Dursunbey").subBasinId).toBe("dursunbey_east_highlands");

    // TR-41 Kocaeli trench, western industrial plateau, Black Sea shelf & Kartepe 1602–1640m summit
    expect(resolveNamed(SPEC_TR_41, "İzmit").subBasinId).toBe("izmit_sapanca_trench");
    expect(resolveNamed(SPEC_TR_41, "Gölcük").subBasinId).toBe("izmit_sapanca_trench");
    expect(resolveNamed(SPEC_TR_41, "Kartepe").subBasinId).toBe("izmit_sapanca_trench");
    expect(resolveNamed(SPEC_TR_41, "Gebze").subBasinId).toBe("gebze_dilovasi_plateau");
    expect(resolveNamed(SPEC_TR_41, "Darıca").subBasinId).toBe("gebze_dilovasi_plateau");
    expect(resolveNamed(SPEC_TR_41, "Kandıra").subBasinId).toBe("kandira_black_sea_shelf");
    expect(
      resolveNamed(SPEC_TR_41, "Kartepe Zirve (Kayak Merkezi)").subBasinId
    ).toBe("samanli_kartepe_alpine");
    expect(
      resolveNamed(SPEC_TR_41, "Kartepe Zirve (Kayak Merkezi)", 1640).subBasinId
    ).toBe("samanli_kartepe_alpine");

    // TR-77 Yalova north coast (including Altınova 14m shoreline probe), Armutlu headland & Termal ridge
    expect(resolveNamed(SPEC_TR_77, "Yalova").subBasinId).toBe("yalova_cinarcik_north_coast");
    expect(resolveNamed(SPEC_TR_77, "Çınarcık").subBasinId).toBe("yalova_cinarcik_north_coast");
    expect(resolveNamed(SPEC_TR_77, "Altınova").subBasinId).toBe("yalova_cinarcik_north_coast");
    expect(resolveNamed(SPEC_TR_77, "Altınova", 14).subBasinId).toBe("yalova_cinarcik_north_coast");
    expect(resolveNamed(SPEC_TR_77, "Armutlu").subBasinId).toBe("armutlu_headland");
    expect(resolveNamed(SPEC_TR_77, "Termal").subBasinId).toBe("termal_samanli_bespinar_ridge");
  });

  it("enforces SPEC_TR_XX.urbanHeatIsland contracts (LTFM, LTBF, LTBQ, []) and excludeFromCenterHeadline airport quarantine", () => {
    // 1. Direct SPEC_TR_XX.urbanHeatIsland verification
    expect(SPEC_TR_34.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 3.4,
      referenceUrbanFraction: 0.92,
      coldBasinAirportIcaos: ["LTFM"]
    });
    expect(SPEC_TR_10.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTBF"]);
    expect(SPEC_TR_10.urbanHeatIsland?.maxNocturnalUhiC).toBeGreaterThan(0);
    expect(SPEC_TR_41.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTBQ"]);
    expect(SPEC_TR_41.urbanHeatIsland?.maxNocturnalUhiC).toBeGreaterThan(0);
    expect(SPEC_TR_77.urbanHeatIsland?.coldBasinAirportIcaos).toEqual([]);
    expect(SPEC_TR_77.urbanHeatIsland?.maxNocturnalUhiC).toBeGreaterThan(0);
    expect(SPEC_TR_77.urbanHeatIsland?.referenceUrbanFraction).toBeCloseTo(0.64, 2);

    // 2. Airport & numeric twin excludeFromCenterHeadline flags
    expect(SPEC_TR_34.stationOverrides.LTFM?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_34.stationOverrides["17058"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_34.stationOverrides.LTFJ?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_34.stationOverrides["17063"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_34.stationOverrides["17060"]?.excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_34.stationOverrides.LTBA?.excludeFromCenterHeadline).toBeUndefined();

    expect(SPEC_TR_10.stationOverrides.LTBF?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_10.stationOverrides["17150"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_10.stationOverrides.LTBG?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_10.stationOverrides["17115"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_10.stationOverrides.LTFD?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_10.stationOverrides["17143"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_10.stationOverrides["18433"]?.excludeFromCenterHeadline).toBeUndefined();

    expect(SPEC_TR_41.stationOverrides.LTBQ?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_41.stationOverrides["17068"]?.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_41.stationOverrides["17066"]?.excludeFromCenterHeadline).toBeUndefined();

    // 3. TR-34 Istanbul nocturnal center headline shield against LTFM (99m northern ridge) & LTFJ (99m Kurtköy)
    const tr34Stations = [
      {
        stationId: 17060,
        provinceCode: "TR-34" as const,
        name: "Bakırköy WMO 17060",
        lat: 40.9669,
        lon: 28.8156,
        elevationM: 33,
        tempC: 6.9,
        windSpeedKmh: 8
      },
      {
        stationId: 18401,
        provinceCode: "TR-34" as const,
        name: "Şişli UHI",
        lat: 41.0547,
        lon: 28.9683,
        elevationM: 63,
        tempC: 7.2,
        windSpeedKmh: 6
      },
      {
        stationId: "LTFM",
        icaoId: "LTFM",
        provinceCode: "TR-34" as const,
        name: "İstanbul Havalimanı LTFM",
        lat: 41.2647,
        lon: 28.7288,
        elevationM: 99,
        tempC: 1.2,
        windSpeedKmh: 12
      },
      {
        stationId: "LTFJ",
        icaoId: "LTFJ",
        provinceCode: "TR-34" as const,
        name: "Sabiha Gökçen LTFJ",
        lat: 40.8928,
        lon: 29.2972,
        elevationM: 99,
        tempC: 2.1,
        windSpeedKmh: 9
      }
    ];
    const clearNightDrivers = {
      localHour: 3,
      month: 1,
      isNight: true,
      cloudCoverPct: 8,
      wind10mSpeedKmh: 7,
      wind10mDirDeg: 25
    };

    const istCenterSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_34,
      target: { lat: 40.9669, lon: 28.8156, elevationM: 33 },
      stations: tr34Stations,
      drivers: clearNightDrivers
    })!;
    expect(istCenterSolved.tempC).toBeGreaterThan(6.4);
    const ltfmCenterContrib = istCenterSolved.contributions.find(
      (c) => c.stationId === "LTFM"
    );
    const ltfjCenterContrib = istCenterSolved.contributions.find(
      (c) => c.stationId === "LTFJ"
    );
    expect(ltfmCenterContrib?.normalizedWeight ?? 0).toBeLessThan(0.05);
    expect(ltfjCenterContrib?.normalizedWeight ?? 0).toBeLessThan(0.05);

    // Local LTFM & LTFJ targets still retain full 1.0x local airport fidelity
    const ltfmLocalSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_34,
      target: { lat: 41.2647, lon: 28.7288, elevationM: 99 },
      stations: tr34Stations,
      drivers: clearNightDrivers
    })!;
    expect(ltfmLocalSolved.tempC).toBeLessThan(2.2);

    // 4. TR-10 Balıkesir nocturnal center headline shield against LTBF frost hollow & LTFD/LTBG coasts
    const tr10NightSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_10,
      target: { lat: 39.6504, lon: 27.886, elevationM: 110 },
      stations: [
        {
          stationId: 18433,
          provinceCode: "TR-10",
          name: "Balıkesir Merkez",
          lat: 39.6551,
          lon: 27.9207,
          elevationM: 110,
          tempC: 2.4,
          windSpeedKmh: 4
        },
        {
          stationId: "LTBF",
          icaoId: "LTBF",
          provinceCode: "TR-10",
          name: "Balıkesir Merkez Havalimanı LTBF",
          lat: 39.6083,
          lon: 27.9216,
          elevationM: 102,
          tempC: -2.6,
          windSpeedKmh: 3
        },
        {
          stationId: "LTFD",
          icaoId: "LTFD",
          provinceCode: "TR-10",
          name: "Edremit Körfez LTFD",
          lat: 39.5457,
          lon: 27.0016,
          elevationM: 19,
          tempC: 9.8,
          windSpeedKmh: 10
        },
        {
          stationId: "LTBG",
          icaoId: "LTBG",
          provinceCode: "TR-10",
          name: "Bandırma LTBG",
          lat: 40.3066,
          lon: 27.9738,
          elevationM: 42,
          tempC: 7.4,
          windSpeedKmh: 14
        }
      ],
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 4
      }
    })!;
    expect(tr10NightSolved.tempC).toBeGreaterThan(1.8);
    expect(tr10NightSolved.tempC).toBeLessThan(3.2);
    const ltbfContrib = tr10NightSolved.contributions.find(
      (c) => c.stationId === "LTBF"
    );
    expect(ltbfContrib?.usedColdBasinUnbias).toBe(true);
    expect(ltbfContrib?.normalizedWeight ?? 0).toBeLessThan(0.05);

    // 5. TR-41 Kocaeli nocturnal center headline shield against Cengiz Topel (LTBQ) Sapanca cold pool
    const tr41NightSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_41,
      target: { lat: 40.7663, lon: 29.9173, elevationM: 74 },
      stations: [
        {
          stationId: 17066,
          provinceCode: "TR-41",
          name: "İzmit Merkez",
          lat: 40.7663,
          lon: 29.9173,
          elevationM: 74,
          tempC: 5.4,
          windSpeedKmh: 5
        },
        {
          stationId: "LTBQ",
          icaoId: "LTBQ",
          provinceCode: "TR-41",
          name: "Cengiz Topel LTBQ",
          lat: 40.7332,
          lon: 30.0948,
          elevationM: 70,
          tempC: 0.2,
          windSpeedKmh: 3
        }
      ],
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 4
      }
    })!;
    expect(tr41NightSolved.tempC).toBeGreaterThan(4.9);
    const ltbqContrib = tr41NightSolved.contributions.find(
      (c) => c.stationId === "LTBQ"
    );
    expect(ltbqContrib?.usedColdBasinUnbias).toBe(true);
    expect(ltbqContrib?.normalizedWeight ?? 0).toBeLessThan(0.05);
  });

  it("verifies 100% MGM_STATION_DEM_BY_ISTNO DEM parity and resolveNationalSynopticRegime Şile/Kandıra DEK vs İzmit/Marmara regimes", () => {
    // 1. Strict 1-to-1 DEM parity between all numeric stationOverrides and MGM_STATION_DEM_BY_ISTNO
    let checkedNumericOverrides = 0;
    for (const spec of REG_02_SPECS) {
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        const numKey = Number(key);
        if (Number.isFinite(numKey)) {
          expect(
            MGM_STATION_DEM_BY_ISTNO[numKey],
            `${spec.provinceCode} station ${numKey} missing or mismatched in MGM_STATION_DEM_BY_ISTNO`
          ).toBe(ov.demElevationM);
          checkedNumericOverrides++;
        }
      }
    }
    expect(checkedNumericOverrides).toBeGreaterThanOrEqual(41);

    // Airport ICAO overrides match their collocated MGM numeric twin DEMs 1-to-1
    expect(SPEC_TR_34.stationOverrides.LTFM.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17058]);
    expect(SPEC_TR_34.stationOverrides.LTFJ.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17063]);
    expect(SPEC_TR_34.stationOverrides.LTBA.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17060]);
    expect(SPEC_TR_10.stationOverrides.LTBF.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17150]);
    expect(SPEC_TR_10.stationOverrides.LTBG.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17115]);
    expect(SPEC_TR_10.stationOverrides.LTFD.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17143]);
    expect(SPEC_TR_41.stationOverrides.LTBQ.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17068]);

    // 2. Synoptic regime contrast: Şile (TR-34) & Kandıra (TR-41) Black Sea DEK vs Marmara / İzmit
    const sileWb = evaluateProvinceWaterBodyRegime({
      spec: SPEC_TR_34,
      subBasinId: "black_sea_north_belt",
      month: 1,
      windDirDeg: 18,
      windSpeedKmh: 28,
      surfaceTempC: 1.2,
      temp850C: -9.0
    });
    expect(sileWb.activeWaterBodyId).toBe("sw_black_sea_istanbul");
    expect(sileWb.dekStatus).toBe("heavy_dek");

    const sileSynoptic = resolveNationalSynopticRegime({
      spec: SPEC_TR_34,
      subBasinId: "black_sea_north_belt",
      waterBodyRegime: sileWb,
      month: 1,
      wind10mDirDeg: 18,
      wind10mSpeedKmh: 28,
      surfaceTempC: 1.2,
      temp850C: -9.0
    });
    expect(sileSynoptic.regime).toBe("SEA_EFFECT_CONVECTIVE");
    expect(sileSynoptic.isSeaEffectConvective).toBe(true);
    expect(sileSynoptic.suppressFoehnDrizzle).toBe(false);

    const kandiraSynoptic = resolveNationalSynopticRegime({
      spec: SPEC_TR_41,
      subBasinId: "kandira_black_sea_shelf",
      month: 1,
      wind10mDirDeg: 15,
      wind10mSpeedKmh: 28,
      surfaceTempC: 1.4,
      temp850C: -9.0
    });
    expect(kandiraSynoptic.regime).toBe("SEA_EFFECT_CONVECTIVE");
    expect(kandiraSynoptic.isSeaEffectConvective).toBe(true);
    expect(kandiraSynoptic.suppressFoehnDrizzle).toBe(false);

    // Buffered Marmara urban shore (+5.4°C UHI + Marmara moderation under offshore NNE flow) does NOT trigger false DEK
    const marmaraCoreSynoptic = resolveNationalSynopticRegime({
      spec: SPEC_TR_34,
      subBasinId: "marmara_urban_core",
      month: 1,
      wind10mDirDeg: 18,
      wind10mSpeedKmh: 24,
      surfaceTempC: 5.4,
      temp850C: -9.0
    });
    expect(marmaraCoreSynoptic.isSeaEffectConvective).toBe(false);
    expect(marmaraCoreSynoptic.regime).toBe("NEUTRAL_SYNOPTIC");

    // İzmit trench resolves to LODOS_FOEHN under Samanlı lee descent and COLD_POOL_INVERSION on calm nights
    const izmitTarget = resolveProvinceTargetMetadata(SPEC_TR_41, {
      lat: 40.7663,
      lon: 29.9173,
      elevationM: 74,
      subBasinId: "izmit_sapanca_trench"
    });
    const izmitLodosBarrier = applyDirectionalBarrierRules({
      spec: SPEC_TR_41,
      target: izmitTarget,
      drivers: {
        localHour: 14,
        month: 2,
        isNight: false,
        cloudCoverPct: 30,
        wind850DirDeg: 205,
        wind850SpeedKmh: 54
      }
    });
    const izmitFoehnSynoptic = resolveNationalSynopticRegime({
      spec: SPEC_TR_41,
      subBasinId: "izmit_sapanca_trench",
      barrierEffect: izmitLodosBarrier,
      month: 2,
      wind10mDirDeg: 205,
      wind10mSpeedKmh: 28,
      surfaceTempC: 16.5,
      temp850C: 6.0
    });
    expect(izmitFoehnSynoptic.regime).toBe("LODOS_FOEHN");
    expect(izmitFoehnSynoptic.isGenuineLeeFoehn).toBe(true);
    expect(izmitFoehnSynoptic.suppressFoehnDrizzle).toBe(true);
    expect(izmitFoehnSynoptic.isSeaEffectConvective).toBe(false);

    const izmitCalmNightSynoptic = resolveNationalSynopticRegime({
      spec: SPEC_TR_41,
      subBasinId: "izmit_sapanca_trench",
      isNight: true,
      radiativeNightSignal: 0.85,
      wind10mSpeedKmh: 4,
      surfaceTempC: 0.8
    });
    expect(izmitCalmNightSynoptic.regime).toBe("COLD_POOL_INVERSION");
    expect(izmitCalmNightSynoptic.isColdPoolInversion).toBe(true);
  });
});
