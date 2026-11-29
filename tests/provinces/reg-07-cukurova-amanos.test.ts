import { describe, expect, it } from "vitest";
import {
  isIcaoAllowedForProvince,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { computeTrDailyClimatologyNormal } from "../../lib/provinces/climatology-1991-2020";
import {
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  pointInProvincePolygon,
  resolveProvinceCode
} from "../../lib/provinces/geo-adm1-resolver";
import {
  resolveProvinceElevationBandSpecs,
  TR81_HYPSOMETRIC_PROFILES
} from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_DEM_ELEVATION_REPAIR_BY_ISTNO,
  MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID,
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_01, {
  PROVINCE_SPEC_TR_01 as NAMED_TR_01,
  SPEC_TR_01,
  TR_01_CUKUROVA_THERMAL_REGIME
} from "../../lib/provinces/specs/tr-01";
import PROVINCE_SPEC_TR_31, {
  PROVINCE_SPEC_TR_31 as NAMED_TR_31,
  SPEC_TR_31,
  TR_31_AMANOS_BIFACIAL_CONTRACT
} from "../../lib/provinces/specs/tr-31";
import PROVINCE_SPEC_TR_46, {
  PROVINCE_SPEC_TR_46 as NAMED_TR_46,
  SPEC_TR_46,
  TR_46_DUAL_CLIMATE_BASIN_CONTRACT
} from "../../lib/provinces/specs/tr-46";
import PROVINCE_SPEC_TR_80, {
  PROVINCE_SPEC_TR_80 as NAMED_TR_80,
  SPEC_TR_80,
  TR_80_CONVECTIVE_FUNNEL_CONTRACT
} from "../../lib/provinces/specs/tr-80";
import type {
  DirectionalBarrierRule,
  ProvinceSpec,
  TrProvinceCode,
  VenturiCorridorRule
} from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";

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
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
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

describe("Wave 3A & 3B — REG-07 (Çukurova, İskenderun Körfezi & Amanos Oluk/Bariyer Kuşağı: TR-01, TR-31, TR-46, TR-80)", () => {
  const ALL_SPECS: readonly ProvinceSpec[] = [
    PROVINCE_SPEC_TR_01,
    PROVINCE_SPEC_TR_31,
    PROVINCE_SPEC_TR_46,
    PROVINCE_SPEC_TR_80
  ];

  it("1. Dört ilin tamamı şema bütünlüğünü, donmuş (frozen) tekilliği, poligon aidiyetini ve istasyon sahipliğini eksiksiz sağlar", () => {
    expect(PROVINCE_SPEC_TR_01).toBe(NAMED_TR_01);
    expect(PROVINCE_SPEC_TR_31).toBe(NAMED_TR_31);
    expect(PROVINCE_SPEC_TR_46).toBe(NAMED_TR_46);
    expect(PROVINCE_SPEC_TR_80).toBe(NAMED_TR_80);
    expect(SPEC_TR_01).toBe(PROVINCE_SPEC_TR_01);
    expect(SPEC_TR_31).toBe(PROVINCE_SPEC_TR_31);
    expect(SPEC_TR_46).toBe(PROVINCE_SPEC_TR_46);
    expect(SPEC_TR_80).toBe(PROVINCE_SPEC_TR_80);

    for (const spec of ALL_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.region).toBe("MEDITERRANEAN");
      expect(spec.climateRegion).toBe("AKDENIZ");
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.curatedSubLocations.length).toBeGreaterThanOrEqual(4);
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      expect(spec.icaoWhitelist).toEqual(
        TURKEY_ICAO_WHITELIST_BY_PROVINCE[spec.provinceCode]
      );

      // 4-düğümlü dikey profil ve 4 kar bandı kesin artan ve TR81_HYPSOMETRIC_PROFILES ile birebir aynı olmalıdır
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

      // Birincil merkez ve tüm küratörlü alt konumlar ipucusuz (unhinted) exact_polygon ile ilgili il poligonuna düşmelidir
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);
      expect(centerRes.method).toBe("exact_polygon");

      for (const subLoc of spec.curatedSubLocations) {
        const subRes = resolveProvinceCode({
          lat: subLoc.lat,
          lon: subLoc.lon
        });
        expect(subRes.provinceCode).toBe(spec.provinceCode);
        expect(subRes.method).toBe("exact_polygon");
      }

      // Tüm stationOverrides istasyonları MGM sahiplik tablosunda aynı ile ait olmalıdır
      for (const override of Object.values(spec.stationOverrides)) {
        const istNo = Number(override.stationId);
        if (Number.isFinite(istNo) && STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]) {
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]).toBe(spec.provinceCode);
        }
      }
    }
  });

  it("2. TR-01 Adana: 23m Çukurova -> 3756m Aladağlar kesiti, Gülek Boğazı (1050m) Poyraz fön/Venturi oluğu, yaz 29°C+ SST bunaltıcı nem ve LTDB (Tarsus) METAR izolasyonu", () => {
    expect(PROVINCE_SPEC_TR_01.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_01.primaryCenter.wmoId).toBe("17352");
    expect(PROVINCE_SPEC_TR_01.primaryCenter.mgmSaatlikIstNo).toBe(17352);
    expect(PROVINCE_SPEC_TR_01.primaryCenter.demVerifiedElevationM).toBe(23);
    expect(PROVINCE_SPEC_TR_01.verticalProfileSpec.maxPhysicalPeakM).toBe(3756);

    // AUD-01 Gülek Poyraz kilitleri
    expect(PROVINCE_SPEC_TR_01.venturiCorridors[0].speedMultiplier).toBeGreaterThanOrEqual(
      1.35
    );
    expect(
      PROVINCE_SPEC_TR_01.directionalBarriers[0].foehnSpec.maxWarmingCapC
    ).toBeGreaterThanOrEqual(5.0);

    // METAR izolasyonu: LTAF & LTAG serbest, Mersin/Tarsus LTDB kesin yasak!
    expect(PROVINCE_SPEC_TR_01.icaoWhitelist).toEqual(["LTAF", "LTAG"]);
    expect(isIcaoAllowedForProvince("LTAF", "TR-01")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAG", "TR-01")).toBe(true);
    expect(isIcaoAllowedForProvince("LTDB", "TR-01")).toBe(false);
    expect(isIcaoAllowedForProvince("LTDA", "TR-01")).toBe(false);

    // Gülek Boğazı (1050m) kuzey-kuzeydoğu (22°) Venturi / katabatik Poyraz oluğu
    const gulekCorridor = PROVINCE_SPEC_TR_01.venturiCorridors.find(
      (c) => c.id === "gulek_bogazi_poyraz_chute"
    )!;
    expect(gulekCorridor).toBeDefined();
    expect(gulekCorridor.suppressesNocturnalInversion).toBe(true);

    const poyrazInGulek = evaluateVenturiAtPoint(
      gulekCorridor,
      37.315,
      34.885,
      25
    );
    expect(poyrazInGulek.active).toBe(true);
    expect(poyrazInGulek.speedMultiplier).toBeCloseTo(1.38, 2);
    expect(poyrazInGulek.gustMultiplier).toBeCloseTo(1.52, 2);

    // Kışın İç Anadolu yüksek basıncından (1120m) Çukurova'ya (23m) inen KKD (20°) kuru Poyraz fönü
    const poyrazFoehn = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_01.directionalBarriers,
      "cukurova_delta_plain",
      20,
      9.5,
      1.05,
      23
    );
    expect(poyrazFoehn.foehnWarmingC).toBeGreaterThan(4.5);
    expect(poyrazFoehn.precipMultiplier).toBeLessThan(0.5);

    // Güneyli (195°) Akdeniz nemli akışında fön sıfırlanır, yamaç yağışı (1.52x) devreye girer
    const medUpslope = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_01.directionalBarriers,
      "cukurova_delta_plain",
      195,
      8.0,
      0.9,
      23
    );
    expect(medUpslope.foehnWarmingC).toBe(0);
    expect(medUpslope.precipMultiplier).toBeCloseTo(1.52, 2);

    // Doğu Akdeniz su kütlesi (MGM 17480) yazın >= 29°C SST ve Td > 24°C bunaltıcı nem rejimini taşır
    expect(PROVINCE_SPEC_TR_01.waterBodies).toHaveLength(1);
    const medSea = PROVINCE_SPEC_TR_01.waterBodies[0];
    expect(medSea.mgmMarineStationIds).toContain(17480);
    expect(Math.max(...medSea.monthlyWaterTempNormalsC)).toBeGreaterThanOrEqual(
      29.0
    );
    expect(TR_01_CUKUROVA_THERMAL_REGIME.sultryDewPointThresholdC).toBe(24.0);

    // Tufanbeyli (1415m) Adana merkez başlığına sızamaz
    expect(
      PROVINCE_SPEC_TR_01.stationOverrides["18053"]?.excludeFromCenterHeadline
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_01.barrierCouplingMatrix.cukurova_delta_plain
        .aladaglar_tufanbeyli_highlands
    ).toBeLessThan(0.1);
  });

  it("3. TR-31 Hatay: Amanos (2240m) iki-yüzlü bariyeri, Belen/Yarıkkaya katabatik şutu (1.42x / 1.55x), Asi/Amik grabeni ve Suriye OSLK METAR yasağı", () => {
    expect(PROVINCE_SPEC_TR_31.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_31.primaryCenter.wmoId).toBe("17372");
    expect(PROVINCE_SPEC_TR_31.verticalProfileSpec.maxPhysicalPeakM).toBe(2240);

    // AUD-01 Belen Yarık Föhnü kilitleri
    expect(
      PROVINCE_SPEC_TR_31.venturiCorridors.some((v) => v.speedMultiplier >= 1.35)
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_31.directionalBarriers.some(
        (b) => b.foehnSpec.enabled && b.foehnSpec.maxWarmingCapC >= 4.5
      )
    ).toBe(true);

    // Suriye OSLK (Lazkiye) ve OSAP (Halep) kesinlikle yasak; yalnızca LTDA serbest!
    expect(PROVINCE_SPEC_TR_31.icaoWhitelist).toEqual(["LTDA"]);
    expect(isIcaoAllowedForProvince("LTDA", "TR-31")).toBe(true);
    expect(isIcaoAllowedForProvince("OSLK", "TR-31")).toBe(false);
    expect(isIcaoAllowedForProvince("OSAP", "TR-31")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAF", "TR-31")).toBe(false);
    expect(TR_31_AMANOS_BIFACIAL_CONTRACT.blockedForeignMetarIcaos).toContain(
      "OSLK"
    );

    // Belen Geçidi (750m) -> İskenderun (4m) meşhur Yarıkkaya doğulu katabatik fırtınası
    const belenChute = PROVINCE_SPEC_TR_31.venturiCorridors.find(
      (c) => c.id === "belen_yarikkaya_katabatic_chute"
    )!;
    expect(belenChute).toBeDefined();
    expect(belenChute.speedMultiplier).toBe(1.42);
    expect(belenChute.gustMultiplier).toBe(1.55);

    const iskenderunYarikkaya = evaluateVenturiAtPoint(
      belenChute,
      36.5872,
      36.1734,
      105
    );
    expect(iskenderunYarikkaya.active).toBe(true);
    expect(iskenderunYarikkaya.speedMultiplier).toBe(1.42);
    expect(iskenderunYarikkaya.gustMultiplier).toBe(1.55);

    // ÇİFT-YÜZLÜ AMANOS DUVARI AYRIMI:
    // Rejim A: Doğulu/Güneydoğulu (100°) akışta İskenderun/Dörtyol kıyısı Yarıkkaya fönü + yağış gölgesi yaşar
    const coastUnderEastFlow = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_31.directionalBarriers,
      "iskenderun_dortyol_coastal_strip",
      100,
      9.0,
      0.95,
      15
    );
    const amikUnderEastFlow = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_31.directionalBarriers,
      "amik_asi_reyhanli_basin",
      100,
      9.0,
      0.95,
      85
    );
    expect(coastUnderEastFlow.foehnWarmingC).toBeGreaterThan(2.5);
    expect(coastUnderEastFlow.precipMultiplier).toBeLessThan(0.55);
    expect(amikUnderEastFlow.foehnWarmingC).toBe(0);

    // Rejim B: Körfezden esen BGB (255°) deniz akışında İskenderun/Payas/Dörtyol yamacı şiddetli yağış (1.58x) alır
    const coastUnderGulfInflow = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_31.directionalBarriers,
      "iskenderun_dortyol_coastal_strip",
      255,
      8.5,
      0.9,
      29
    );
    expect(coastUnderGulfInflow.foehnWarmingC).toBe(0);
    expect(coastUnderGulfInflow.precipMultiplier).toBeCloseTo(1.58, 2);

    // Rejim C: Kuzeybatılı (305°) Amanos aşan akışta Amik/Kırıkhan doğu yamacı fön ve yağış gölgesi (0.62x) yaşar
    const amikUnderNwCrossFlow = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_31.directionalBarriers,
      "amik_asi_reyhanli_basin",
      305,
      9.0,
      0.95,
      96
    );
    expect(amikUnderNwCrossFlow.foehnWarmingC).toBeGreaterThan(2.0);
    expect(amikUnderNwCrossFlow.precipMultiplier).toBeCloseTo(0.62, 2);

    // Samandağ – Asi Vadisi meltem koridoru ve Amik kış çanak sisi kilidi
    const asiCorridor = PROVINCE_SPEC_TR_31.venturiCorridors.find(
      (c) => c.id === "samandag_asi_valley_breeze_jet"
    )!;
    expect(
      evaluateVenturiAtPoint(asiCorridor, 36.2048, 36.1513, 225).active
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_31.inversionAndWedgeSpec.persistentStratusLock.enabled
    ).toBe(true);
    expect(PROVINCE_SPEC_TR_31.waterBodies[0].mgmMarineStationIds).toEqual([
      17481, 17486
    ]);
  });

  it("4. TR-80 Osmaniye: GB (200°–250°) İskenderun Körfezi konvektif hunisi (1.48x), Gavurdağı/Nurdağı Venturi kanalı, kara-içi & Tier-B izolasyonu", () => {
    expect(PROVINCE_SPEC_TR_80.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(TR_80_CONVECTIVE_FUNNEL_CONTRACT.calibrationMode).toBe(
      "TIER_B_DONOR_ALARO"
    );
    expect(PROVINCE_SPEC_TR_80.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_80.icaoWhitelist).toEqual([]);
    expect(isIcaoAllowedForProvince("LTAF", "TR-80")).toBe(false);
    expect(isIcaoAllowedForProvince("LTDA", "TR-80")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAJ", "TR-80")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCN", "TR-80")).toBe(false);

    // 125m Osmaniye Merkez -> 2200m+ Zorkun / 2246m Düldül Dağı kesiti ve Sumbas DEM onarımı (78m)
    expect(PROVINCE_SPEC_TR_80.primaryCenter.demVerifiedElevationM).toBe(125);
    expect(PROVINCE_SPEC_TR_80.verticalProfileSpec.maxPhysicalPeakM).toBe(2246);
    expect(PROVINCE_SPEC_TR_80.stationOverrides["19184"]?.demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID[98004]
    );

    // İskenderun Körfezi'nden gelen GB (200°–250°) nemli akış Bahçe/Hasanbeyli/Düziçi duvarına dik çarpar -> 1.48x!
    const funnelBarrier = PROVINCE_SPEC_TR_80.directionalBarriers[0];
    expect(funnelBarrier.upslopeSpec.windFromSectorDeg).toEqual({
      fromDeg: 200,
      toDeg: 250
    });
    expect(funnelBarrier.upslopeSpec.maxPrecipMultiplierCap).toBe(1.48);

    const bahceUpslope = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_80.directionalBarriers,
      "bahce_hasanbeyli_duzici_windward",
      225,
      7.5,
      0.85,
      606
    );
    expect(bahceUpslope.precipMultiplier).toBe(1.48);
    expect(bahceUpslope.foehnWarmingC).toBe(0);

    // Gavurdağı / Nurdağı geçidi çift yönlü Venturi ivmelenmesi (Bahçe 37.2022, 36.5778)
    const gavurdagiCorridor = PROVINCE_SPEC_TR_80.venturiCorridors.find(
      (c) => c.id === "gavurdagi_nurdagi_bahce_pass"
    )!;
    const eastPassJet = evaluateVenturiAtPoint(
      gavurdagiCorridor,
      37.2022,
      36.5778,
      80
    );
    const westPassJet = evaluateVenturiAtPoint(
      gavurdagiCorridor,
      37.2022,
      36.5778,
      260
    );
    expect(eastPassJet.active).toBe(true);
    expect(westPassJet.active).toBe(true);
    expect(eastPassJet.speedMultiplier).toBeGreaterThanOrEqual(1.35);
    expect(eastPassJet.gustMultiplier).toBeGreaterThanOrEqual(1.45);
  });

  it("5. TR-46 Kahramanmaraş: 568m Akdeniz geçişli Merkez (DEM onarımlı) vs Berit (3014m) ardı Göksun/Elbistan–Afşin (-35°C ayaz, kalmanCap=8.0, snowpackBoost=1.5) ayrımı", () => {
    expect(PROVINCE_SPEC_TR_46.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_46.primaryCenter.wmoId).toBe("17255");
    expect(PROVINCE_SPEC_TR_46.primaryCenter.demVerifiedElevationM).toBe(568);
    expect(PROVINCE_SPEC_TR_46.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_46.icaoWhitelist).toEqual(["LTCN"]);
    expect(isIcaoAllowedForProvince("LTCN", "TR-46")).toBe(true);
    expect(isIcaoAllowedForProvince("LTAJ", "TR-46")).toBe(false);
    expect(isIcaoAllowedForProvince("LTAT", "TR-46")).toBe(false);

    // DEM sıfır-rakım onarımı doğrulaması: Merkez (568m), sensör 18279 (985m) ve ilçe 94604 (1117m) asla 0m olmaz!
    expect(
      PROVINCE_SPEC_TR_46.stationOverrides["17255"]?.demElevationM
    ).toBe(568);
    expect(PROVINCE_SPEC_TR_46.stationOverrides["18279"]?.demElevationM).toBe(
      MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[18279]
    );
    expect(PROVINCE_SPEC_TR_46.stationOverrides["18279"]?.demElevationM).toBe(
      985
    );
    expect(MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID[94604]).toBe(1117);

    // İki İklim Dünyası Yalıtımı: Güney Merkez (568m) <-> Kuzey Elbistan/Göksun (1137-1344m) kuplajı <= 0.08
    const southToNorth =
      PROVINCE_SPEC_TR_46.barrierCouplingMatrix.maras_aksu_southern_foothill
        .elbistan_afsin_goksun_frost_basin;
    const northToSouth =
      PROVINCE_SPEC_TR_46.barrierCouplingMatrix
        .elbistan_afsin_goksun_frost_basin.maras_aksu_southern_foothill;
    expect(southToNorth).toBeLessThanOrEqual(0.08);
    expect(northToSouth).toBeLessThanOrEqual(0.08);

    // Kuzey ayaz istasyonlarının tamamı (Göksun 17866, Elbistan 17870, Afşin 17868, Nurhak 18281)
    // yüksek soğuk-havuz duyarlılığına sahiptir ve Merkez manşetinden dışlanmıştır
    for (const northId of ["17866", "17870", "17868", "18281"]) {
      const st = PROVINCE_SPEC_TR_46.stationOverrides[northId];
      expect(st).toBeDefined();
      expect(st.subBasinId).toBe("elbistan_afsin_goksun_frost_basin");
      expect(st.excludeFromCenterHeadline).toBe(true);
      expect(st.coldPoolSusceptibility).toBeGreaterThanOrEqual(0.88);
    }

    // Sert kar/ayaz kapalı havza parametreleri: -35°C kabulü, kalmanTempBiasCapC = 8.0, snowpackBoostFactor = 1.5
    expect(PROVINCE_SPEC_TR_46.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(
      -35
    );
    expect(PROVINCE_SPEC_TR_46.qcAndMosBounds.kalmanTempBiasCapC).toBe(8.0);
    expect(TR_46_DUAL_CLIMATE_BASIN_CONTRACT.snowpackBoostFactor).toBe(1.5);
    expect(
      PROVINCE_SPEC_TR_46.inversionAndWedgeSpec.topographicEnclosureIndex
    ).toBeGreaterThanOrEqual(0.9);
    expect(
      PROVINCE_SPEC_TR_46.inversionAndWedgeSpec.snowAlbedoFeedback
        .maxExtraRadiativeCoolingC
    ).toBeGreaterThanOrEqual(7.0);

    // Klimatoloji + Kar Albedo Soğuma Farkı: Ocak ortasında (DOY=15) Maraş Merkez (568m) vs Göksun (1344m) kar örtülü gece farkı > 10°C!
    const marasJan = computeTrDailyClimatologyNormal({
      provinceCode: "TR-46",
      lat: 37.576,
      lon: 36.915,
      elevationM: 568,
      dayOfYear: 15
    });
    const goksunJanBase = computeTrDailyClimatologyNormal({
      provinceCode: "TR-46",
      lat: 38.024,
      lon: 36.4823,
      elevationM: 1344,
      dayOfYear: 15
    });
    const goksunSnowNightMinC =
      goksunJanBase.tminNormalC -
      PROVINCE_SPEC_TR_46.inversionAndWedgeSpec.snowAlbedoFeedback
        .maxExtraRadiativeCoolingC *
        PROVINCE_SPEC_TR_46.stationOverrides["17866"].coldPoolSusceptibility;

    expect(marasJan.tminNormalC).toBeGreaterThan(1.0);
    expect(marasJan.tminNormalC - goksunSnowNightMinC).toBeGreaterThan(10.0);

    // 4-bant hipsometrik çözümleyici Yedikuyular (1871m) ve Elbistan (1137m) için monoton kesit üretir
    const yedikuyularBands = resolveProvinceElevationBandSpecs({
      provinceCode: "TR-46",
      referenceElevationM: 1871,
      locationName: "Yedikuyular Kayak Merkezi"
    });
    expect(yedikuyularBands).toHaveLength(4);
    expect(yedikuyularBands.filter((b) => b.isReferenceBand)).toHaveLength(1);
    expect(
      yedikuyularBands.find((b) => b.isReferenceBand)?.elevationM
    ).toBe(1871);

    // Katalog entegrasyonu: 4 ilin tüm ilçe ve zirve kayıtları eksiksiz mevcuttur
    expect(getTrCatalogByProvince("TR-01").length).toBeGreaterThanOrEqual(16);
    expect(getTrCatalogByProvince("TR-31").length).toBeGreaterThanOrEqual(16);
    expect(getTrCatalogByProvince("TR-46").length).toBeGreaterThanOrEqual(13);
    expect(getTrCatalogByProvince("TR-80").length).toBeGreaterThanOrEqual(8);
  });

  it("6. (a) Dalga 3B Kritik Görev 1 — TR-31 Arsuz (18858) deniz içi koordinat onarımı: tam kara içi exact_polygon ve MGM_STATION_DEM_BY_ISTNO[18858] === 24 DEM parite kilidi", () => {
    const arsuzOverride = SPEC_TR_31.stationOverrides["18858"];
    expect(arsuzOverride).toBeDefined();
    expect(arsuzOverride.lat).toBeDefined();
    expect(arsuzOverride.lon).toBeDefined();

    // Eski deniz içi koordinat (36.24, 35.7833) karada değildir; onarılmış 18858 tam kara içi exact_polygon olmalıdır!
    expect(pointInProvincePolygon(36.24, 35.7833, "TR-31")).toBe(false);
    expect(
      pointInProvincePolygon(arsuzOverride.lat!, arsuzOverride.lon!, "TR-31")
    ).toBe(true);

    const arsuzResolved = resolveProvinceCode({
      lat: arsuzOverride.lat!,
      lon: arsuzOverride.lon!
    });
    expect(arsuzResolved.provinceCode).toBe("TR-31");
    expect(arsuzResolved.method).toBe("exact_polygon");

    const arsuzCatalog = searchTrNationalCatalog("Arsuz", {
      provinceHint: "TR-31",
      limit: 5
    }).find((e) => e.provinceCode === "TR-31");
    expect(arsuzCatalog).toBeDefined();
    expect(arsuzOverride.lat).toBeCloseTo(arsuzCatalog!.lat, 4);
    expect(arsuzOverride.lon).toBeCloseTo(arsuzCatalog!.lon, 4);

    // QA-SKEPTIC-01 DEM parite kilidi: 18858 sensör DEM değeri kesinlikle 24 m olarak korunur!
    expect(MGM_STATION_DEM_BY_ISTNO[18858]).toBe(24);
    expect(arsuzOverride.demElevationM).toBe(24);
    expect(arsuzOverride.demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[18858]);
    expect(arsuzOverride.subBasinId).toBe("iskenderun_dortyol_coastal_strip");
    expect(arsuzOverride.excludeFromCenterHeadline).toBe(true);

    // 4 ildeki TÜM stationOverrides koordinatları kendi il poligonu içinde exact_polygon olmalıdır (Gate-3 0 red!)
    for (const spec of ALL_SPECS) {
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        expect(ov.lat, `${spec.provinceCode}:${key} lat`).toBeDefined();
        expect(ov.lon, `${spec.provinceCode}:${key} lon`).toBeDefined();
        expect(
          pointInProvincePolygon(ov.lat!, ov.lon!, spec.provinceCode),
          `${spec.provinceCode} stationOverride ${key} (${ov.lat}, ${ov.lon}) fell outside polygon`
        ).toBe(true);
        const res = resolveProvinceCode({ lat: ov.lat!, lon: ov.lon! });
        expect(res.provinceCode).toBe(spec.provinceCode);
        expect(res.method).toBe("exact_polygon");
      }
    }
  });

  it("7. (b) Dalga 3B Kritik Görev 2 — 4 ilde doğrudan SPEC_TR_XX.urbanHeatIsland, LTDA / LTCN / LTAG ve sayısal ikiz izolasyonu + kara içi sıfır sahte DEK kanıtı", () => {
    // 1. Doğrudan donmuş SPEC_TR_XX.urbanHeatIsland sözleşmeleri
    for (const spec of ALL_SPECS) {
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);
      expect(Object.isFrozen(spec.urbanHeatIsland?.coldBasinAirportIcaos)).toBe(
        true
      );
    }

    expect(SPEC_TR_01.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.6,
      referenceUrbanFraction: 0.86,
      coldBasinAirportIcaos: ["LTAG"]
    });
    expect(SPEC_TR_31.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.3,
      referenceUrbanFraction: 0.78,
      coldBasinAirportIcaos: ["LTDA"]
    });
    expect(SPEC_TR_46.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.4,
      referenceUrbanFraction: 0.8,
      coldBasinAirportIcaos: ["LTCN"]
    });
    expect(SPEC_TR_80.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.0,
      referenceUrbanFraction: 0.72,
      coldBasinAirportIcaos: []
    });

    // 2. Havalimanları ve sayısal MGM ikizlerinde excludeFromCenterHeadline: true kilidi
    expect(SPEC_TR_01.stationOverrides["19272"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_01.stationOverrides.LTAG.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_01.stationOverrides["17350"].excludeFromCenterHeadline).toBe(true);

    expect(SPEC_TR_31.stationOverrides["17372"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_31.stationOverrides.LTDA.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_31.stationOverrides["17371"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_31.stationOverrides["17645"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_31.stationOverrides.LTDA.demElevationM).toBe(80);
    expect(SPEC_TR_31.stationOverrides["17371"].demElevationM).toBe(80);

    expect(SPEC_TR_46.stationOverrides["17255"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_46.stationOverrides.LTCN.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_46.stationOverrides["17256"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_46.stationOverrides.LTCN.demElevationM).toBe(525);
    expect(SPEC_TR_46.stationOverrides["17256"].demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17256]
    );

    expect(SPEC_TR_80.stationOverrides["17355"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_80.stationOverrides["17907"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_80.stationOverrides["19184"].excludeFromCenterHeadline).toBe(true);

    // 3. Canlı Cressman Kanıtı A — TR-31 Hatay: Amik göl tabanı LTDA (-1.8°C) ve İskenderun kıyı (+10.4°C) Antakya Merkez'i (+5.4°C) bozmaz
    const antakyaNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_31,
      target: {
        lat: SPEC_TR_31.primaryCenter.lat,
        lon: SPEC_TR_31.primaryCenter.lon,
        elevationM: SPEC_TR_31.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3,
        wind10mDirDeg: 45
      },
      stations: [
        {
          stationId: 17372,
          provinceCode: "TR-31",
          lat: 36.2048,
          lon: 36.1513,
          elevationM: 85,
          tempC: 5.4
        },
        {
          stationId: 17371,
          icaoId: "LTDA",
          provinceCode: "TR-31",
          lat: 36.3628,
          lon: 36.2822,
          elevationM: 80,
          tempC: -1.8
        },
        {
          stationId: 17370,
          provinceCode: "TR-31",
          lat: 36.5872,
          lon: 36.1734,
          elevationM: 4,
          tempC: 10.4
        }
      ]
    });
    expect(antakyaNight).not.toBeNull();
    expect(Math.abs(antakyaNight!.tempC - 5.4)).toBeLessThan(0.5);

    const ltdaRunwayLocalNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_31,
      target: {
        lat: 36.3628,
        lon: 36.2822,
        elevationM: 80,
        urbanFraction: 0.08
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3,
        wind10mDirDeg: 45
      },
      stations: [
        {
          stationId: 17372,
          provinceCode: "TR-31",
          lat: 36.2048,
          lon: 36.1513,
          elevationM: 85,
          tempC: 5.4
        },
        {
          stationId: 17371,
          icaoId: "LTDA",
          provinceCode: "TR-31",
          lat: 36.3628,
          lon: 36.2822,
          elevationM: 80,
          tempC: -1.8
        }
      ]
    });
    expect(ltdaRunwayLocalNight).not.toBeNull();
    expect(ltdaRunwayLocalNight!.tempC).toBeLessThan(-1.0);

    // 17372 çevrimdışıyken yalnızca LTDA (-1.8°C) raporlasa bile coldBasinAirportIcaos + UHI Antakya'yı > +2.5°C yukarı düzeltir
    const antakyaWhenOnlyLtda = solveProvinceTopographicSurface({
      spec: SPEC_TR_31,
      target: {
        lat: SPEC_TR_31.primaryCenter.lat,
        lon: SPEC_TR_31.primaryCenter.lon,
        elevationM: SPEC_TR_31.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3,
        wind10mDirDeg: 45
      },
      stations: [
        {
          stationId: 17371,
          icaoId: "LTDA",
          provinceCode: "TR-31",
          lat: 36.3628,
          lon: 36.2822,
          elevationM: 80,
          tempC: -1.8
        }
      ]
    });
    expect(antakyaWhenOnlyLtda).not.toBeNull();
    expect(antakyaWhenOnlyLtda!.tempC - -1.8).toBeGreaterThan(2.5);

    // 4. Canlı Cressman Kanıtı B — TR-01 Adana: Seyhan (+6.8°C) vs LTAG İncirlik kırsal ova (+1.2°C)
    const adanaNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_01,
      target: {
        lat: SPEC_TR_01.primaryCenter.lat,
        lon: SPEC_TR_01.primaryCenter.lon,
        elevationM: SPEC_TR_01.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 35
      },
      stations: [
        {
          stationId: 19272,
          provinceCode: "TR-01",
          lat: 36.9838,
          lon: 35.298,
          elevationM: 20,
          tempC: 6.8
        },
        {
          stationId: 17350,
          icaoId: "LTAG",
          provinceCode: "TR-01",
          lat: 37.0021,
          lon: 35.4259,
          elevationM: 50,
          tempC: 1.2
        }
      ]
    });
    expect(adanaNight).not.toBeNull();
    expect(Math.abs(adanaNight!.tempC - 6.8)).toBeLessThan(0.5);

    // 5. Canlı Cressman Kanıtı C — TR-46 Kahramanmaraş: Merkez (+2.4°C, 568m) vs LTCN/17256 (-3.6°C, 525m) vs Elbistan (-35.0°C, 1137m)
    const marasStations = [
      {
        stationId: 17255,
        provinceCode: "TR-46" as const,
        lat: 37.576,
        lon: 36.915,
        elevationM: 568,
        tempC: 2.4
      },
      {
        stationId: 17256,
        icaoId: "LTCN",
        provinceCode: "TR-46" as const,
        lat: 37.5402,
        lon: 36.9685,
        elevationM: 525,
        tempC: -3.6
      },
      {
        stationId: 17870,
        provinceCode: "TR-46" as const,
        lat: 38.2038,
        lon: 37.1982,
        elevationM: 1137,
        tempC: -35.0,
        snowDepthCm: 42
      }
    ];
    const marasCenterNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_46,
      target: {
        lat: SPEC_TR_46.primaryCenter.lat,
        lon: SPEC_TR_46.primaryCenter.lon,
        elevationM: SPEC_TR_46.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        hasSnowpack: false,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 30
      },
      stations: marasStations
    });
    const elbistanExtremeNight = solveProvinceTopographicSurface({
      spec: SPEC_TR_46,
      target: { lat: 38.2038, lon: 37.1982, elevationM: 1137 },
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        hasSnowpack: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 2,
        wind10mDirDeg: 20
      },
      stations: marasStations
    });
    expect(marasCenterNight).not.toBeNull();
    expect(elbistanExtremeNight).not.toBeNull();
    expect(marasCenterNight!.acceptedStationCount).toBe(3); // -35.0°C QC'den reddedilmeden geçer!
    expect(Math.abs(marasCenterNight!.tempC - 2.4)).toBeLessThan(0.6);
    expect(elbistanExtremeNight!.tempC).toBeLessThan(-32.0);

    // 6. Kara içi TR-46 ve TR-80 illerinde 0°..355° tüm yönlerde sıfır sahte DEK ve sıfır Marine API
    for (const inlandSpec of [SPEC_TR_46, SPEC_TR_80]) {
      expect(inlandSpec.waterBodies).toEqual([]);
      expect(
        inlandSpec.waterBodies.some((wb) => wb.useOpenMeteoMarineApi)
      ).toBe(false);
      for (let windDirDeg = 0; windDirDeg < 360; windDirDeg += 15) {
        const dekRes = evaluateSeaEffectSnow({
          lat: inlandSpec.primaryCenter.lat,
          lon: inlandSpec.primaryCenter.lon,
          provinceCode: inlandSpec.provinceCode,
          waterBodies: inlandSpec.waterBodies,
          liveWaterTempC: 18.0,
          temp850hPa: -14.0,
          temp700hPa: -23.0,
          surfaceTempC: -1.5,
          windSpeedKmh: 36,
          windDirDeg,
          precipMmHr: 1.8,
          elevationM: inlandSpec.primaryCenter.demVerifiedElevationM,
          subBasinId: inlandSpec.primaryCenter.subBasinId,
          coastalDistanceKm: 2.0,
          month: 1
        });
        expect(dekRes.status).toBe("none");
      }
    }
  });

  it("8. (c) Tüm TR_NATIONAL_CATALOG ilçelerinin resolveProvinceTargetMetadata alt-havza çözümlemesi, kıyı vs yüksek karasal ayrımı ve MGM_STATION_DEM_BY_ISTNO DEM uyumu", () => {
    const specByCode: Readonly<Record<TrProvinceCode, ProvinceSpec>> = {
      "TR-01": SPEC_TR_01,
      "TR-31": SPEC_TR_31,
      "TR-46": SPEC_TR_46,
      "TR-80": SPEC_TR_80
    } as Record<TrProvinceCode, ProvinceSpec>;

    // 1. İpucusuz (unhinted) primaryCenter -> primaryCenter.subBasinId kuralı 4 ilde %100 korunur
    for (const spec of ALL_SPECS) {
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenter.subBasinId).toBe(spec.primaryCenter.subBasinId);
    }

    // 2. searchTrNationalCatalog({ provinceHint }) ile kritik ilçelerin alt-havza doğrulaması
    const expectedDistrictSubBasins: ReadonlyArray<{
      provinceHint: TrProvinceCode;
      query: string;
      expectedSubBasinId: string;
      expectCoastal?: boolean;
    }> = [
      // TR-31 Hatay
      { provinceHint: "TR-31", query: "Arsuz", expectedSubBasinId: "iskenderun_dortyol_coastal_strip", expectCoastal: true },
      { provinceHint: "TR-31", query: "İskenderun", expectedSubBasinId: "iskenderun_dortyol_coastal_strip", expectCoastal: true },
      { provinceHint: "TR-31", query: "Dörtyol", expectedSubBasinId: "iskenderun_dortyol_coastal_strip", expectCoastal: true },
      { provinceHint: "TR-31", query: "Payas", expectedSubBasinId: "iskenderun_dortyol_coastal_strip", expectCoastal: true },
      { provinceHint: "TR-31", query: "Erzin", expectedSubBasinId: "iskenderun_dortyol_coastal_strip", expectCoastal: true },
      { provinceHint: "TR-31", query: "Samandağ", expectedSubBasinId: "samandag_orontes_mouth", expectCoastal: true },
      { provinceHint: "TR-31", query: "Belen", expectedSubBasinId: "amanos_belen_crest", expectCoastal: false },
      { provinceHint: "TR-31", query: "Antakya", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Defne", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Hassa", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Kırıkhan", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Reyhanlı", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Kumlu", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Altınözü", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      { provinceHint: "TR-31", query: "Yayladağı", expectedSubBasinId: "amik_asi_reyhanli_basin", expectCoastal: false },
      // TR-01 Adana
      { provinceHint: "TR-01", query: "Karataş", expectedSubBasinId: "karatas_yumurtalik_coast", expectCoastal: true },
      { provinceHint: "TR-01", query: "Yumurtalık", expectedSubBasinId: "karatas_yumurtalik_coast", expectCoastal: true },
      { provinceHint: "TR-01", query: "Seyhan", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "Yüreğir", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "Çukurova", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "Sarıçam", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "Ceyhan", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "Kozan", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "İmamoğlu", expectedSubBasinId: "cukurova_delta_plain" },
      { provinceHint: "TR-01", query: "Pozantı", expectedSubBasinId: "gulek_pozanti_corridor", expectCoastal: false },
      { provinceHint: "TR-01", query: "Karaisalı", expectedSubBasinId: "gulek_pozanti_corridor", expectCoastal: false },
      { provinceHint: "TR-01", query: "Aladağ", expectedSubBasinId: "aladaglar_tufanbeyli_highlands", expectCoastal: false },
      { provinceHint: "TR-01", query: "Feke", expectedSubBasinId: "aladaglar_tufanbeyli_highlands", expectCoastal: false },
      { provinceHint: "TR-01", query: "Saimbeyli", expectedSubBasinId: "aladaglar_tufanbeyli_highlands", expectCoastal: false },
      { provinceHint: "TR-01", query: "Tufanbeyli", expectedSubBasinId: "aladaglar_tufanbeyli_highlands", expectCoastal: false },
      // TR-46 Kahramanmaraş
      { provinceHint: "TR-46", query: "Onikişubat", expectedSubBasinId: "maras_aksu_southern_foothill", expectCoastal: false },
      { provinceHint: "TR-46", query: "Dulkadiroğlu", expectedSubBasinId: "maras_aksu_southern_foothill", expectCoastal: false },
      { provinceHint: "TR-46", query: "Türkoğlu", expectedSubBasinId: "maras_aksu_southern_foothill", expectCoastal: false },
      { provinceHint: "TR-46", query: "Pazarcık", expectedSubBasinId: "maras_aksu_southern_foothill", expectCoastal: false },
      { provinceHint: "TR-46", query: "Andırın", expectedSubBasinId: "andirin_caglayancerit_transition", expectCoastal: false },
      { provinceHint: "TR-46", query: "Çağlayancerit", expectedSubBasinId: "andirin_caglayancerit_transition", expectCoastal: false },
      { provinceHint: "TR-46", query: "Yedikuyular Kayak Merkezi", expectedSubBasinId: "ahir_engizek_berit_alpine_wall", expectCoastal: false },
      { provinceHint: "TR-46", query: "Elbistan", expectedSubBasinId: "elbistan_afsin_goksun_frost_basin", expectCoastal: false },
      { provinceHint: "TR-46", query: "Göksun", expectedSubBasinId: "elbistan_afsin_goksun_frost_basin", expectCoastal: false },
      { provinceHint: "TR-46", query: "Afşin", expectedSubBasinId: "elbistan_afsin_goksun_frost_basin", expectCoastal: false },
      { provinceHint: "TR-46", query: "Ekinözü", expectedSubBasinId: "elbistan_afsin_goksun_frost_basin", expectCoastal: false },
      { provinceHint: "TR-46", query: "Nurhak", expectedSubBasinId: "elbistan_afsin_goksun_frost_basin", expectCoastal: false },
      // TR-80 Osmaniye
      { provinceHint: "TR-80", query: "Osmaniye Merkez", expectedSubBasinId: "osmaniye_east_cukurova_funnel", expectCoastal: false },
      { provinceHint: "TR-80", query: "Kadirli", expectedSubBasinId: "osmaniye_east_cukurova_funnel", expectCoastal: false },
      { provinceHint: "TR-80", query: "Sumbas", expectedSubBasinId: "osmaniye_east_cukurova_funnel", expectCoastal: false },
      { provinceHint: "TR-80", query: "Toprakkale", expectedSubBasinId: "osmaniye_east_cukurova_funnel", expectCoastal: false },
      { provinceHint: "TR-80", query: "Düziçi", expectedSubBasinId: "bahce_hasanbeyli_duzici_windward", expectCoastal: false },
      { provinceHint: "TR-80", query: "Bahçe", expectedSubBasinId: "bahce_hasanbeyli_duzici_windward", expectCoastal: false },
      { provinceHint: "TR-80", query: "Hasanbeyli", expectedSubBasinId: "bahce_hasanbeyli_duzici_windward", expectCoastal: false }
    ];

    const resolvedMetaByKey = new Map<string, ReturnType<typeof resolveProvinceTargetMetadata>>();

    for (const item of expectedDistrictSubBasins) {
      const hits = searchTrNationalCatalog(item.query, {
        provinceHint: item.provinceHint,
        limit: 10
      });
      const entry = hits.find((h) => h.provinceCode === item.provinceHint);
      expect(
        entry,
        `Catalog entry not found for '${item.query}' (${item.provinceHint})`
      ).toBeDefined();

      const spec = specByCode[item.provinceHint];
      const meta = resolveProvinceTargetMetadata(spec, {
        lat: entry!.lat,
        lon: entry!.lon,
        elevationM: entry!.elevationM
      });
      expect(
        meta.subBasinId,
        `${item.provinceHint} '${entry!.name}' (${entry!.elevationM}m) resolved to '${meta.subBasinId}'`
      ).toBe(item.expectedSubBasinId);

      if (item.expectCoastal !== undefined) {
        expect(meta.isCoastal, `${entry!.name} isCoastal`).toBe(item.expectCoastal);
      }
      resolvedMetaByKey.set(`${item.provinceHint}:${item.query}`, meta);
    }

    // Yüksek karasal (Tufanbeyli & Elbistan) vs Kıyı (Yumurtalık & İskenderun) denizellik zıtlığı
    expect(resolvedMetaByKey.get("TR-01:Yumurtalık")!.targetSeaMaritimityIndex).toBeGreaterThan(0.65);
    expect(resolvedMetaByKey.get("TR-31:İskenderun")!.targetSeaMaritimityIndex).toBeGreaterThan(0.65);
    expect(resolvedMetaByKey.get("TR-01:Tufanbeyli")!.targetSeaMaritimityIndex).toBeLessThan(0.05);
    expect(resolvedMetaByKey.get("TR-46:Elbistan")!.targetSeaMaritimityIndex).toBe(0);
    expect(resolvedMetaByKey.get("TR-80:Bahçe")!.targetSeaMaritimityIndex).toBe(0);

    // 4 ildeki tüm 53 katalog kaydı geçerli bir alt-havzaya düşer
    expect(TR_NATIONAL_CATALOG.length).toBe(1102);
    for (const code of ["TR-01", "TR-31", "TR-46", "TR-80"] as const) {
      const spec = specByCode[code];
      const validIds = new Set(spec.subBasins.map((s) => s.id));
      for (const e of getTrCatalogByProvince(code)) {
        const meta = resolveProvinceTargetMetadata(spec, {
          lat: e.lat,
          lon: e.lon,
          elevationM: e.elevationM
        });
        expect(validIds.has(meta.subBasinId)).toBe(true);
        if (code === "TR-46" || code === "TR-80") {
          expect(meta.targetSeaMaritimityIndex).toBe(0);
          expect(meta.centerSeaMaritimityIndex).toBe(0);
        }
      }
    }

    // 3. MGM_STATION_DEM_BY_ISTNO & STATIC_MGM_ISTNO_OWNER_PROVINCE %100 parite kilidi
    let verifiedDemCount = 0;
    for (const spec of ALL_SPECS) {
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        const numId = Number(ov.stationId);
        if (Number.isFinite(numId)) {
          expect(
            STATIC_MGM_ISTNO_OWNER_PROVINCE[numId],
            `${spec.provinceCode} station ${key} owner`
          ).toBe(spec.provinceCode);
          if (MGM_STATION_DEM_BY_ISTNO[numId] !== undefined) {
            expect(
              ov.demElevationM,
              `${spec.provinceCode} station ${numId} DEM mismatch vs MGM_STATION_DEM_BY_ISTNO`
            ).toBe(MGM_STATION_DEM_BY_ISTNO[numId]);
            verifiedDemCount++;
          }
        }
      }
    }
    expect(verifiedDemCount).toBeGreaterThanOrEqual(33);
  });
});
