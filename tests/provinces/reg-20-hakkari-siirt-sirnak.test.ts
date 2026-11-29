import { describe, expect, it } from "vitest";
import { isIcaoAllowedForProvince } from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog
} from "../../lib/provinces/catalog-1102";
import { computeTrDailyClimatologyNormal } from "../../lib/provinces/climatology-1991-2020";
import { loadProvinceCalibrationBundle } from "../../lib/provinces/emos-weights/index";
import {
  computeProvinceMicroclimateOffsetC,
  computeProvinceSeaMaritimityIndex,
  computeSubBasinEdgeDistanceKm,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  type ProvinceEngineSpec
} from "../../lib/provinces/engine/province-vertical-profile";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import { resolveProvinceElevationBandSpecs } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_CENTER_DEM_BY_MERKEZ_ID,
  MGM_DEM_ELEVATION_REPAIR_BY_ISTNO,
  MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID,
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import PROVINCE_SPEC_TR_30, {
  PROVINCE_SPEC_TR_30 as NAMED_TR_30,
  SPEC_TR_30,
  TR_30_ZAP_CILO_ALPINE_CONTRACT
} from "../../lib/provinces/specs/tr-30";
import PROVINCE_SPEC_TR_56, {
  PROVINCE_SPEC_TR_56 as NAMED_TR_56,
  SPEC_TR_56,
  TR_56_BOTAN_TIGRIS_THRESHOLD_CONTRACT
} from "../../lib/provinces/specs/tr-56";
import PROVINCE_SPEC_TR_73, {
  PROVINCE_SPEC_TR_73 as NAMED_TR_73,
  SPEC_TR_73,
  TR_73_VERTICAL_ESCARPMENT_CONTRACT
} from "../../lib/provinces/specs/tr-73";
import type {
  DirectionalBarrierRule,
  ProvinceSpec,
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
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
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

describe("Wave 3C/3D — REG-20 (Zap/Cilo Alpin Duvarı & Botan-Dicle Eşiği: TR-30 Hakkari, TR-56 Siirt, TR-73 Şırnak)", () => {
  const ALL_SPECS: readonly ProvinceSpec[] = [
    PROVINCE_SPEC_TR_30,
    PROVINCE_SPEC_TR_56,
    PROVINCE_SPEC_TR_73
  ];

  it("1. Üç ilin tamamı şema bütünlüğünü, donmuş (frozen) tekilliği, poligon aidiyetini, 9-nokta şablonunu ve istasyon sahipliğini eksiksiz sağlar", async () => {
    expect(PROVINCE_SPEC_TR_30).toBe(NAMED_TR_30);
    expect(PROVINCE_SPEC_TR_56).toBe(NAMED_TR_56);
    expect(PROVINCE_SPEC_TR_73).toBe(NAMED_TR_73);
    expect(SPEC_TR_30).toBe(PROVINCE_SPEC_TR_30);
    expect(SPEC_TR_56).toBe(PROVINCE_SPEC_TR_56);
    expect(SPEC_TR_73).toBe(PROVINCE_SPEC_TR_73);

    for (const spec of ALL_SPECS) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(spec.stencil9Points).toHaveLength(9);
      expect(
        spec.stencil9Points.filter((pt) => pt.role === "target")
      ).toHaveLength(1);
      expect(spec.curatedSubLocations.length).toBeGreaterThanOrEqual(4);
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      expect(spec.waterBodies).toHaveLength(0);

      // 4-düğümlü dikey profil ve 4 hipsometrik kar bandı kesin artan olmalıdır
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

      const resolvedBands = resolveProvinceElevationBandSpecs({
        provinceCode: spec.provinceCode,
        referenceElevationM: spec.primaryCenter.demVerifiedElevationM,
        locationName: spec.nameTr
      });
      expect(resolvedBands).toHaveLength(4);
      expect(resolvedBands.filter((b) => b.isReferenceBand)).toHaveLength(1);

      // Alt havza kuplaj matrisi simetrik, [0, 1] aralığında ve köşegende 1.0 olmalıdır
      const subIds = spec.subBasins.map((sb) => sb.id);
      for (const a of subIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subIds) {
          const wab = spec.barrierCouplingMatrix[a]?.[b];
          const wba = spec.barrierCouplingMatrix[b]?.[a];
          expect(wab).toBeDefined();
          expect(wba).toBeDefined();
          expect(wab!).toBeGreaterThanOrEqual(0);
          expect(wab!).toBeLessThanOrEqual(1);
          expect(wab).toBeCloseTo(wba!, 6);
        }
      }

      // Birincil merkez, küratörlü alt konumlar ve 9 şablon noktası kendi il poligonuna düşmelidir
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        countryCode: "TR"
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      for (const subLoc of spec.curatedSubLocations) {
        expect(subLoc.lat).toBeGreaterThanOrEqual(spec.domainBounds.minLat);
        expect(subLoc.lat).toBeLessThanOrEqual(spec.domainBounds.maxLat);
        expect(subLoc.lon).toBeGreaterThanOrEqual(spec.domainBounds.minLon);
        expect(subLoc.lon).toBeLessThanOrEqual(spec.domainBounds.maxLon);

        const subRes = resolveProvinceCode({
          lat: subLoc.lat,
          lon: subLoc.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(subRes.provinceCode).toBe(spec.provinceCode);
      }

      for (const pt of spec.stencil9Points) {
        expect(pt.lat).toBeGreaterThanOrEqual(spec.domainBounds.minLat);
        expect(pt.lat).toBeLessThanOrEqual(spec.domainBounds.maxLat);
        expect(pt.lon).toBeGreaterThanOrEqual(spec.domainBounds.minLon);
        expect(pt.lon).toBeLessThanOrEqual(spec.domainBounds.maxLon);

        const ptRes = resolveProvinceCode({
          lat: pt.lat,
          lon: pt.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(ptRes.provinceCode).toBe(spec.provinceCode);
      }

      // Tüm sayısal stationOverrides istasyonları MGM sahiplik tablosunda aynı ile ait olmalıdır
      for (const override of Object.values(spec.stationOverrides)) {
        expect(subIds).toContain(override.subBasinId);
        const istNo = Number(override.stationId);
        if (Number.isFinite(istNo) && STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]) {
          expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo]).toBe(
            spec.provinceCode
          );
        }
      }

      // Wave 4 kalibrasyon paketiyle (TIER_A_WMO / TIER_B_DONOR_KALMAN) tam uyum doğrulaması
      const calBundle = await loadProvinceCalibrationBundle(spec.provinceCode);
      expect(calBundle).not.toBeNull();
      expect(calBundle!.calibrationTier).toBe(spec.calibrationTier);
    }
  });

  it("2. TR-30 Hakkari: Cilo–Sat (4135m Uludoruk) buzul kütlesi, Yüksekova LTCW (coldPoolSusceptibility 0.94, -35°C ayaz izolasyonu), Mergabütan vs Çukurca/Derecik derin vadileri ve GB siklonik kar çarpanı", () => {
    expect(PROVINCE_SPEC_TR_30.region).toBe("EASTERN_ANATOLIA");
    expect(PROVINCE_SPEC_TR_30.climateRegion).toBe("DOGU_ANADOLU");
    expect(PROVINCE_SPEC_TR_30.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_30.donorCluster).toBe("HIGH_EAST_SNOW_BASIN");
    expect(PROVINCE_SPEC_TR_30.primaryCenter.wmoId).toBeUndefined();
    expect(PROVINCE_SPEC_TR_30.primaryCenter.demVerifiedElevationM).toBe(1727);
    expect(PROVINCE_SPEC_TR_30.verticalProfileSpec.maxPhysicalPeakM).toBe(4135);
    expect(TR_30_ZAP_CILO_ALPINE_CONTRACT.uludorukGlacialPeakM).toBe(4135);

    // METAR izolasyonu: Yalnızca LTCW serbest; Erbil (ORER), Urmiye (OITR), Cizre (LTCV) ve Van (LTCI) kesin yasak!
    expect(PROVINCE_SPEC_TR_30.icaoWhitelist).toEqual(["LTCW"]);
    expect(isIcaoAllowedForProvince("LTCW", "TR-30")).toBe(true);
    expect(isIcaoAllowedForProvince("ORER", "TR-30")).toBe(false);
    expect(isIcaoAllowedForProvince("OITR", "TR-30")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCV", "TR-30")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCI", "TR-30")).toBe(false);

    // Yüksekova (LTCW & OMGİ 17920) kapalı kar/ayaz havzası: coldPoolSusceptibility = 0.94 ve merkez başlığından dışlanmış!
    const ltcwOverride = PROVINCE_SPEC_TR_30.stationOverrides.LTCW;
    const yuksekova17920 = PROVINCE_SPEC_TR_30.stationOverrides["17920"];
    expect(ltcwOverride).toBeDefined();
    expect(ltcwOverride.coldPoolSusceptibility).toBe(0.94);
    expect(ltcwOverride.excludeFromCenterHeadline).toBe(true);
    expect(yuksekova17920.coldPoolSusceptibility).toBe(0.94);
    expect(yuksekova17920.excludeFromCenterHeadline).toBe(true);

    // -35°C kış minimumları QC alt sınırının (-38°C) içinde kalır ve kar-albedo soğuması güçlüdür
    expect(
      PROVINCE_SPEC_TR_30.qcAndMosBounds.minPlausibleTempC
    ).toBeLessThanOrEqual(-35);
    expect(
      PROVINCE_SPEC_TR_30.inversionAndWedgeSpec.snowAlbedoFeedback
        .maxExtraRadiativeCoolingC
    ).toBeGreaterThanOrEqual(10.0);

    // Yüksekova çanağı ile Hakkari dik Zap yamacı ve Çukurca/Derecik ılıman olukları bariyerle ayrışır
    expect(
      PROVINCE_SPEC_TR_30.barrierCouplingMatrix.yuksekova_gever_frost_basin
        .hakkari_zap_steep_slope
    ).toBeLessThanOrEqual(0.15);
    expect(
      PROVINCE_SPEC_TR_30.barrierCouplingMatrix.yuksekova_gever_frost_basin
        .cukurca_derecik_semdinli_troughs
    ).toBeLessThanOrEqual(0.1);

    // Mergabütan Kayak Merkezi (19909 -> DEM 2516m) ve Derecik (761m) katalog/DEM kayıtlarıyla uyumludur
    expect(MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[19909]).toBe(2516);
    expect(
      PROVINCE_SPEC_TR_30.stationOverrides["19909"].demElevationM
    ).toBe(2516);
    const catalog30 = getTrCatalogByProvince("TR-30");
    expect(catalog30.some((loc) => loc.name.includes("Derecik"))).toBe(true);
    expect(catalog30.some((loc) => loc.name.includes("Mergabütan"))).toBe(true);

    // Güneybatılı (215°) Basra/Akdeniz siklonlarında Cilo–Sat duvarında 1.88x devasa orografik kar/yağış çarpanı
    const swCyclone = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_30.directionalBarriers,
      "hakkari_zap_steep_slope",
      215,
      9.0,
      0.85,
      1727
    );
    expect(swCyclone.precipMultiplier).toBeCloseTo(1.88, 2);
    expect(swCyclone.foehnWarmingC).toBe(0);

    // Kuzeydoğulu (45°) yüksek plato akışında Çukurca/Derecik alt vadilerinde iniş fönü ve yağış gölgesi oluşur
    const neDescent = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_30.directionalBarriers,
      "cukurca_derecik_semdinli_troughs",
      45,
      10.0,
      0.95,
      1250
    );
    expect(neDescent.foehnWarmingC).toBeGreaterThan(4.0);
    expect(neDescent.precipMultiplier).toBeLessThan(0.6);

    // Büyük Zap Boğazı (195°) oluk rüzgarı aktivasyonu
    const zapVenturi = evaluateVenturiAtPoint(
      PROVINCE_SPEC_TR_30.venturiCorridors[0],
      37.44,
      43.68,
      200
    );
    expect(zapVenturi.active).toBe(true);
    expect(zapVenturi.speedMultiplier).toBeCloseTo(1.34, 2);
  });

  it("3. TR-56 Siirt: WMO 17210 TIER_A_WMO çıpası, Botan/Dicle kavşağı (895m), +44°C Basra termal sıcağı, 0.88 Suriye/Irak toz taşınımı ve Pervari–Şirvan–Tillo cephesel yağış duvarı", () => {
    expect(PROVINCE_SPEC_TR_56.region).toBe("SOUTHEASTERN_ANATOLIA");
    expect(PROVINCE_SPEC_TR_56.climateRegion).toBe("GUNEYDOGU");
    expect(PROVINCE_SPEC_TR_56.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_56.primaryCenter.wmoId).toBe("17210");
    expect(PROVINCE_SPEC_TR_56.primaryCenter.demVerifiedElevationM).toBe(895);
    expect(PROVINCE_SPEC_TR_56.verticalProfileSpec.maxPhysicalPeakM).toBe(2838);

    // METAR izolasyonu: Yalnızca LTCL serbest; Batman (LTCJ), Şırnak (LTCV) ve Diyarbakır (LTCC) yasak!
    expect(PROVINCE_SPEC_TR_56.icaoWhitelist).toEqual(["LTCL"]);
    expect(isIcaoAllowedForProvince("LTCL", "TR-56")).toBe(true);
    expect(isIcaoAllowedForProvince("LTCJ", "TR-56")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCV", "TR-56")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCC", "TR-56")).toBe(false);

    // Suriye/Irak toz taşınımı (0.88), ters-V kuru mikro-patlama riski ve +44°C kavurucu yaz sınırları
    expect(
      PROVINCE_SPEC_TR_56.aridAndSevereDrivers.dustTransportSusceptibility
    ).toBe(0.88);
    expect(
      TR_56_BOTAN_TIGRIS_THRESHOLD_CONTRACT.dustTransportSusceptibility
    ).toBe(0.88);
    expect(
      PROVINCE_SPEC_TR_56.aridAndSevereDrivers
        .invertedVDryMicroburstSusceptibility
    ).toBeGreaterThanOrEqual(0.75);
    expect(
      PROVINCE_SPEC_TR_56.qcAndMosBounds.maxPlausibleTempC
    ).toBeGreaterThanOrEqual(46);

    // Temmuz normali (WMO 17210 · DOY 201 · 895m) ~37°C kavurucu yaz rejimini doğrular
    const julyNormal = computeTrDailyClimatologyNormal({
      provinceCode: "TR-56",
      lat: 37.9319,
      lon: 41.9354,
      elevationM: 895,
      dayOfYear: 201
    });
    expect(julyNormal.tmaxNormalC).toBeGreaterThan(36.5);

    // Tillo / Aydınlar DEM onarımı (merkezId 95603 -> 1193m, istNo 19269 -> 1180m) ve LTCL alt vadi izolasyonu
    expect(MGM_DEM_ELEVATION_REPAIR_BY_MERKEZ_ID[95603]).toBe(1193);
    expect(MGM_DEM_ELEVATION_REPAIR_BY_ISTNO[19269]).toBe(1180);
    expect(
      PROVINCE_SPEC_TR_56.stationOverrides.LTCL.excludeFromCenterHeadline
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_56.stationOverrides["18339"].subBasinId
    ).toBe("pervari_herekol_alpine_wall");

    // Kış/ilkbahar güneybatılı (205°) cephelerde Güneydoğu Toros (Pervari–Şirvan–Tillo) 1.66x yamaç yağışı
    const frontalUpslope = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_56.directionalBarriers,
      "sirvan_tillo_eruh_mid_escarpment",
      205,
      7.5,
      0.85,
      1193
    );
    expect(frontalUpslope.precipMultiplier).toBeCloseTo(1.66, 2);
    expect(frontalUpslope.foehnWarmingC).toBe(0);

    // Kuzey-kuzeydoğulu (20°) Bitlis–Van platosu akışında Siirt/Kurtalan eşiğine kuru fön inişi
    const northFoehn = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_56.directionalBarriers,
      "siirt_botan_threshold_terrace",
      20,
      8.5,
      0.9,
      895
    );
    expect(northFoehn.foehnWarmingC).toBeGreaterThan(3.5);
    expect(northFoehn.precipMultiplier).toBeCloseTo(0.52, 2);
  });

  it("4. TR-73 Şırnak: >1000m dikey basamak uçurumu (Cizre 400m +49.1°C / maxPlausibleTempC 51 vs Merkez 1350m vs Beytüşşebap 1450–3356m), LTCV düzlüğü izolasyonu ve barrierCouplingMatrix <= 0.14", () => {
    expect(PROVINCE_SPEC_TR_73.region).toBe("SOUTHEASTERN_ANATOLIA");
    expect(PROVINCE_SPEC_TR_73.climateRegion).toBe("GUNEYDOGU");
    expect(PROVINCE_SPEC_TR_73.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_73.primaryCenter.wmoId).toBeUndefined();
    expect(PROVINCE_SPEC_TR_73.primaryCenter.demVerifiedElevationM).toBe(1350);
    expect(PROVINCE_SPEC_TR_73.verticalProfileSpec.maxPhysicalPeakM).toBe(3356);

    // Cizre resmi sıcaklık kıstası (+49.1°C) için maxPlausibleTempC = 51 kesin kilidi!
    expect(PROVINCE_SPEC_TR_73.qcAndMosBounds.maxPlausibleTempC).toBe(51);
    expect(TR_73_VERTICAL_ESCARPMENT_CONTRACT.maxPlausibleTempC).toBe(51);
    expect(
      TR_73_VERTICAL_ESCARPMENT_CONTRACT.cizreOfficialHeatBenchmarkC
    ).toBe(49.1);

    // Cizre (400m) ile Şırnak Merkez (1350m) arasındaki ~950m dikey basamak klimatolojik yaz normalinde de >5°C fark üretir
    const cizreJuly = computeTrDailyClimatologyNormal({
      provinceCode: "TR-73",
      lat: 37.3326,
      lon: 42.2027,
      elevationM: 400,
      dayOfYear: 201
    });
    const sirnakCenterJuly = computeTrDailyClimatologyNormal({
      provinceCode: "TR-73",
      lat: 37.5209,
      lon: 42.4523,
      elevationM: 1350,
      dayOfYear: 201
    });
    expect(cizreJuly.tmaxNormalC - sirnakCenterJuly.tmaxNormalC).toBeGreaterThan(
      5.0
    );

    // METAR izolasyonu: Yalnızca LTCV serbest; Kamışlı (OSKL), Erbil (ORER), Siirt (LTCL), Mardin (LTCK) yasak!
    expect(PROVINCE_SPEC_TR_73.icaoWhitelist).toEqual(["LTCV"]);
    expect(isIcaoAllowedForProvince("LTCV", "TR-73")).toBe(true);
    expect(isIcaoAllowedForProvince("OSKL", "TR-73")).toBe(false);
    expect(isIcaoAllowedForProvince("ORER", "TR-73")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCL", "TR-73")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCK", "TR-73")).toBe(false);

    // KRİTİK ANTİ-PLASEBO KORUMASI: LTCV Havalimanı (621m) ve Cizre (17950, 400m) Dicle ovasındadır;
    // 1350m Şırnak Merkez kar/sıcaklık başlığını asla kirletemez!
    expect(PROVINCE_SPEC_TR_73.stationOverrides.LTCV.subBasinId).toBe(
      "cizre_silopi_tigris_plain"
    );
    expect(
      PROVINCE_SPEC_TR_73.stationOverrides.LTCV.excludeFromCenterHeadline
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_73.stationOverrides["17950"].excludeFromCenterHeadline
    ).toBe(true);
    expect(
      PROVINCE_SPEC_TR_73.stationOverrides["18344"].excludeFromCenterHeadline
    ).toBe(true);

    // İl-içi >1000m irtifa uçurumu: Cizre–Silopi ovası (380–400m) ile Merkez (1350–1360m) ve Beytüşşebap arasında
    // barrierCouplingMatrix kesinlikle <= 0.14 olmalıdır!
    const matrix = PROVINCE_SPEC_TR_73.barrierCouplingMatrix;
    expect(
      matrix.cizre_silopi_tigris_plain.sirnak_cudi_namaz_ridge
    ).toBeLessThanOrEqual(0.14);
    expect(
      matrix.sirnak_cudi_namaz_ridge.cizre_silopi_tigris_plain
    ).toBeLessThanOrEqual(0.14);
    expect(
      matrix.cizre_silopi_tigris_plain.uludere_beytussebap_alpine_snow
    ).toBeLessThanOrEqual(0.14);
    expect(
      matrix.uludere_beytussebap_alpine_snow.cizre_silopi_tigris_plain
    ).toBeLessThanOrEqual(0.14);

    // Dikey düğüm farkı: Cizre (380m) -> Şırnak Merkez (1360m) -> Uludere/Beytüşşebap (1920m) -> Kato (2750m)
    const [lowKnot, centerKnot, midAlpineKnot, summitKnot] =
      PROVINCE_SPEC_TR_73.verticalProfileSpec.piecewiseKnotsM;
    expect(centerKnot - lowKnot).toBeGreaterThanOrEqual(950);
    expect(summitKnot - lowKnot).toBeGreaterThan(2300);
    expect(midAlpineKnot).toBe(1920);

    // Güneyli/Güneybatılı (210°) nemli akışta Tanintanin/Kato kar kuşağında 1.82x kuvvetli yamaç yağışı,
    // Kuzeydoğulu (25°) akışta ise Cudi güney eteğinden Cizre ovasına (400m) sıcak kuru fön inişi!
    const katoSnowUpslope = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_73.directionalBarriers,
      "uludere_beytussebap_alpine_snow",
      210,
      8.5,
      0.85,
      1450
    );
    expect(katoSnowUpslope.precipMultiplier).toBeCloseTo(1.82, 2);
    expect(katoSnowUpslope.foehnWarmingC).toBe(0);

    const cizreDownslopeFoehn = evaluateBarrierRegimeForSubBasin(
      PROVINCE_SPEC_TR_73.directionalBarriers,
      "cizre_silopi_tigris_plain",
      25,
      8.5,
      0.9,
      400
    );
    expect(cizreDownslopeFoehn.foehnWarmingC).toBeGreaterThan(4.8);
    expect(cizreDownslopeFoehn.precipMultiplier).toBeCloseTo(0.46, 2);

    // Kasrik Boğazı (Dicle geçidi) Venturi oluk rüzgarı
    const kasrikJet = evaluateVenturiAtPoint(
      PROVINCE_SPEC_TR_73.venturiCorridors[0],
      37.395,
      42.17,
      195
    );
    expect(kasrikJet.active).toBe(true);
    expect(kasrikJet.speedMultiplier).toBeCloseTo(1.36, 2);
  });

  it("5. [Dalga 3D AUD-02 (a)] 3 ilde doğrudan donmuş SPEC_TR_XX.urbanHeatIsland (LTCW, LTCL, LTCV), QC/MSLP sınırları, role='plain' temizliği ve canlı Cressman merkez manşeti yalıtımı", () => {
    // 1) Doğrudan SPEC_TR_XX.urbanHeatIsland kontratları ve donmuşluk kilitleri
    expect(SPEC_TR_30.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.8,
      referenceUrbanFraction: 0.56,
      coldBasinAirportIcaos: ["LTCW"]
    });
    expect(SPEC_TR_56.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.1,
      referenceUrbanFraction: 0.65,
      coldBasinAirportIcaos: ["LTCL"]
    });
    expect(SPEC_TR_73.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.0,
      referenceUrbanFraction: 0.62,
      coldBasinAirportIcaos: ["LTCV"]
    });

    for (const spec of ALL_SPECS) {
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(Object.isFrozen(spec.urbanHeatIsland)).toBe(true);
      expect(
        Object.isFrozen(spec.urbanHeatIsland?.coldBasinAirportIcaos)
      ).toBe(true);

      // AUD02-DEF-08: Kara içi illerde curatedSubLocations içinde role='coast' ve stencil9Points içinde role='marine_upwind' kesinlikle yasak!
      for (const sub of spec.curatedSubLocations) {
        expect(sub.role).not.toBe("coast");
      }
      for (const pt of spec.stencil9Points) {
        expect(pt.role).not.toBe("marine_upwind");
      }
      expect(
        computeProvinceSeaMaritimityIndex(spec as ProvinceEngineSpec, {
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon,
          elevationM: spec.primaryCenter.demVerifiedElevationM,
          subBasinId: spec.primaryCenter.subBasinId
        })
      ).toBe(0);
    }

    // 2) AUD-02 Spotlight, QC Sıcaklık ve Sibirya YB İndirgenmiş MSLP Kilitleri (AUD02-DEF-05, DEF-07, DEF-08)
    expect(SPEC_TR_30.inversionAndWedgeSpec.deltaPressureTopHpa).toBe(700);
    for (const b of SPEC_TR_30.directionalBarriers) {
      expect(b.crestPressureHpa).toBeLessThanOrEqual(750);
    }
    expect(SPEC_TR_30.qcAndMosBounds.minPlausibleTempC).toBeLessThanOrEqual(-38);
    expect(SPEC_TR_30.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1058);
    expect(SPEC_TR_30.stationOverrides.LTCW.subBasinId).not.toBe(
      SPEC_TR_30.primaryCenter.subBasinId
    );
    expect(SPEC_TR_30.stationOverrides["18771"].subBasinId).toBe(
      "yuksekova_gever_frost_basin"
    );
    expect(SPEC_TR_30.stationOverrides.LTCW.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_30.stationOverrides["18771"].excludeFromCenterHeadline).toBe(
      true
    );
    expect(SPEC_TR_30.stationOverrides["17285"].excludeFromCenterHeadline).toBe(
      false
    );
    expect(
      SPEC_TR_30.barrierCouplingMatrix[SPEC_TR_30.primaryCenter.subBasinId]
        .yuksekova_gever_frost_basin
    ).toBeLessThanOrEqual(0.58);

    expect(SPEC_TR_56.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(47);
    expect(SPEC_TR_56.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1056);
    expect(SPEC_TR_56.stationOverrides.LTCL.subBasinId).not.toBe(
      SPEC_TR_56.primaryCenter.subBasinId
    );
    expect(SPEC_TR_56.stationOverrides["17209"].subBasinId).toBe(
      "kurtalan_baykan_low_corridor"
    );
    expect(SPEC_TR_56.stationOverrides.LTCL.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_56.stationOverrides["17209"].excludeFromCenterHeadline).toBe(
      true
    );
    expect(
      SPEC_TR_56.stationOverrides["17210"].excludeFromCenterHeadline
    ).toBeUndefined();
    expect(
      SPEC_TR_56.barrierCouplingMatrix[SPEC_TR_56.primaryCenter.subBasinId]
        .kurtalan_baykan_low_corridor
    ).toBeLessThanOrEqual(0.58);

    expect(SPEC_TR_73.qcAndMosBounds.maxPlausibleTempC).toBe(51);
    expect(SPEC_TR_73.qcAndMosBounds.minPlausibleTempC).toBe(-36);
    expect(SPEC_TR_73.qcAndMosBounds.maxPlausibleMslpHpa).toBe(1056.5);
    expect(SPEC_TR_73.inversionAndWedgeSpec.basinFloorElevationM).toBe(380);
    expect(
      SPEC_TR_73.inversionAndWedgeSpec.basinFloorElevationM
    ).toBeLessThanOrEqual(400);
    expect(SPEC_TR_73.stationOverrides.LTCV.subBasinId).not.toBe(
      SPEC_TR_73.primaryCenter.subBasinId
    );
    expect(SPEC_TR_73.stationOverrides["17949"].subBasinId).toBe(
      "cizre_silopi_tigris_plain"
    );
    expect(SPEC_TR_73.stationOverrides.LTCV.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_73.stationOverrides["17949"].excludeFromCenterHeadline).toBe(
      true
    );
    expect(
      SPEC_TR_73.stationOverrides["17287"].excludeFromCenterHeadline
    ).toBeUndefined();
    expect(
      SPEC_TR_73.barrierCouplingMatrix[SPEC_TR_73.primaryCenter.subBasinId]
        .cizre_silopi_tigris_plain
    ).toBeLessThanOrEqual(0.58);

    // 3) Canlı Cressman Yalıtımı — TR-30 Hakkari Merkez (1727m, -4.5°C) vs Yüksekova LTCW (1950m, -29.8°C)
    const hakkariCenterSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_30 as ProvinceEngineSpec,
      target: {
        lat: SPEC_TR_30.primaryCenter.lat,
        lon: SPEC_TR_30.primaryCenter.lon,
        elevationM: SPEC_TR_30.primaryCenter.demVerifiedElevationM,
        subBasinId: SPEC_TR_30.primaryCenter.subBasinId,
        urbanFraction: SPEC_TR_30.primaryCenter.urbanFraction
      },
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3,
        wind10mDirDeg: 45,
        hasSnowpack: true
      },
      stations: [
        {
          stationId: 17285,
          provinceCode: "TR-30",
          lat: 37.5744,
          lon: 43.7388,
          elevationM: 1727,
          tempC: -4.5,
          snowDepthCm: 48
        },
        {
          stationId: 18771,
          provinceCode: "TR-30",
          icaoId: "LTCW",
          lat: 37.5503,
          lon: 44.2381,
          elevationM: 1950,
          tempC: -29.8,
          snowDepthCm: 85
        }
      ]
    });
    expect(hakkariCenterSolved).not.toBeNull();
    expect(hakkariCenterSolved!.tempC).toBeGreaterThan(-5.5);

    // LTCW soğuk havza unbias doğrulaması: referenceStationIcao='LTCW' + urbanHeatIsland > +1.4°C pozitif UHI kaçışı üretir
    const resolvedHakkariTarget = resolveProvinceTargetMetadata(
      SPEC_TR_30 as ProvinceEngineSpec,
      {
        lat: SPEC_TR_30.primaryCenter.lat,
        lon: SPEC_TR_30.primaryCenter.lon,
        elevationM: SPEC_TR_30.primaryCenter.demVerifiedElevationM,
        subBasinId: SPEC_TR_30.primaryCenter.subBasinId,
        urbanFraction: SPEC_TR_30.primaryCenter.urbanFraction
      }
    );
    const ltcwToCenterUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_30 as ProvinceEngineSpec,
      target: resolvedHakkariTarget,
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 5,
        wind10mSpeedKmh: 3
      },
      referenceUrbanFraction: 0.18,
      referenceStationColdPool: 0.94,
      referenceStationIcao: "LTCW"
    });
    expect(ltcwToCenterUhi.uhiNocturnalOffsetC).toBeGreaterThanOrEqual(1.4);

    // 4) Canlı Cressman Yalıtımı — TR-56 Siirt Merkez (895m, +6.2°C) vs LTCL/17209 (634m, -2.1°C)
    const siirtCenterSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_56 as ProvinceEngineSpec,
      target: {
        lat: SPEC_TR_56.primaryCenter.lat,
        lon: SPEC_TR_56.primaryCenter.lon,
        elevationM: SPEC_TR_56.primaryCenter.demVerifiedElevationM,
        subBasinId: SPEC_TR_56.primaryCenter.subBasinId,
        urbanFraction: SPEC_TR_56.primaryCenter.urbanFraction
      },
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 80
      },
      stations: [
        {
          stationId: 17210,
          provinceCode: "TR-56",
          lat: 37.9319,
          lon: 41.9354,
          elevationM: 895,
          tempC: 6.2
        },
        {
          stationId: 17209,
          provinceCode: "TR-56",
          icaoId: "LTCL",
          lat: 37.9789,
          lon: 41.8404,
          elevationM: 634,
          tempC: -2.1
        },
        {
          stationId: 17284,
          provinceCode: "TR-72",
          icaoId: "LTCJ",
          lat: 37.929,
          lon: 41.1166,
          elevationM: 555,
          tempC: -4.8
        }
      ]
    });
    expect(siirtCenterSolved).not.toBeNull();
    expect(siirtCenterSolved!.rejectedCrossBorderCount).toBe(1);
    expect(siirtCenterSolved!.tempC).toBeGreaterThan(5.6);

    // 5) Canlı Cressman Yalıtımı & Ekstrem QC Kabulü — TR-73 Şırnak Merkez (1350m, -2.4°C) vs LTCV (+9.2°C),
    //    Cizre (+49.1°C rekor kabulü) ve Beytüşşebap/Kato (-34.2°C alpin kış kabulü)
    const sirnakWinterCenter = solveProvinceTopographicSurface({
      spec: SPEC_TR_73 as ProvinceEngineSpec,
      target: {
        lat: SPEC_TR_73.primaryCenter.lat,
        lon: SPEC_TR_73.primaryCenter.lon,
        elevationM: SPEC_TR_73.primaryCenter.demVerifiedElevationM,
        subBasinId: SPEC_TR_73.primaryCenter.subBasinId,
        urbanFraction: SPEC_TR_73.primaryCenter.urbanFraction
      },
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 15,
        wind10mSpeedKmh: 6,
        wind10mDirDeg: 70,
        hasSnowpack: true
      },
      stations: [
        {
          stationId: 17287,
          provinceCode: "TR-73",
          lat: 37.5209,
          lon: 42.4523,
          elevationM: 1350,
          tempC: -2.4,
          snowDepthCm: 28
        },
        {
          stationId: 17949,
          provinceCode: "TR-73",
          icaoId: "LTCV",
          lat: 37.3639,
          lon: 42.0597,
          elevationM: 621,
          tempC: 9.2
        },
        {
          stationId: 18342,
          provinceCode: "TR-73",
          lat: 37.5756,
          lon: 43.1608,
          elevationM: 1450,
          tempC: -34.2,
          snowDepthCm: 110
        }
      ]
    });
    expect(sirnakWinterCenter).not.toBeNull();
    expect(sirnakWinterCenter!.acceptedStationCount).toBe(3); // -34.2°C elenmez!
    expect(sirnakWinterCenter!.tempC).toBeLessThan(-1.5);
    expect(sirnakWinterCenter!.tempC).toBeGreaterThan(-4.0);

    const cizreRecordHeatSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_73 as ProvinceEngineSpec,
      target: {
        lat: 37.3326,
        lon: 42.2027,
        elevationM: 377
      },
      drivers: {
        localHour: 15,
        month: 7,
        isNight: false,
        cloudCoverPct: 0,
        wind10mSpeedKmh: 12,
        wind10mDirDeg: 190
      },
      stations: [
        {
          stationId: 17950,
          provinceCode: "TR-73",
          lat: 37.3326,
          lon: 42.2027,
          elevationM: 400,
          tempC: 49.1
        },
        {
          stationId: 17287,
          provinceCode: "TR-73",
          lat: 37.5209,
          lon: 42.4523,
          elevationM: 1350,
          tempC: 37.2
        }
      ]
    });
    expect(cizreRecordHeatSolved).not.toBeNull();
    expect(cizreRecordHeatSolved!.acceptedStationCount).toBe(2);
    expect(cizreRecordHeatSolved!.tempC).toBeGreaterThan(48.5);
  });

  it("6. [Dalga 3D (b)] TR_NATIONAL_CATALOG alt-havza çözümlemesi: Hakkari üçlüsü (Çukurca 18234 / Şemdinli 17815 / Derecik 761–820m / Yüksekova / Mergabütan), Siirt (Kurtalan vs Pervari/Tillo) ve Şırnak (Cizre 377–400m vs Beytüşşebap/Uludere)", () => {
    const EXPECTED_CATALOG_SUBBASINS: Record<string, Record<string, string>> = {
      "TR-30": {
        Hakkari: "hakkari_zap_steep_slope",
        "Hakkari Merkez": "hakkari_zap_steep_slope",
        Yüksekova: "yuksekova_gever_frost_basin",
        Çukurca: "cukurca_derecik_semdinli_troughs",
        Şemdinli: "cukurca_derecik_semdinli_troughs",
        Derecik: "cukurca_derecik_semdinli_troughs",
        "Mergabütan Kayak Merkezi": "cilo_sat_mergabutan_glacial_wall"
      },
      "TR-56": {
        Siirt: "siirt_botan_threshold_terrace",
        "Siirt Merkez": "siirt_botan_threshold_terrace",
        Kurtalan: "kurtalan_baykan_low_corridor",
        Baykan: "kurtalan_baykan_low_corridor",
        Tillo: "sirvan_tillo_eruh_mid_escarpment",
        Şirvan: "sirvan_tillo_eruh_mid_escarpment",
        Eruh: "sirvan_tillo_eruh_mid_escarpment",
        Pervari: "pervari_herekol_alpine_wall"
      },
      "TR-73": {
        Şırnak: "sirnak_cudi_namaz_ridge",
        "Şırnak Merkez": "sirnak_cudi_namaz_ridge",
        Cizre: "cizre_silopi_tigris_plain",
        Silopi: "cizre_silopi_tigris_plain",
        İdil: "idil_guclukonak_basalt_step",
        Güçlükonak: "idil_guclukonak_basalt_step",
        Uludere: "uludere_beytussebap_alpine_snow",
        Beytüşşebap: "uludere_beytussebap_alpine_snow"
      }
    };

    const SPEC_MAP: Record<string, ProvinceSpec> = {
      "TR-30": SPEC_TR_30,
      "TR-56": SPEC_TR_56,
      "TR-73": SPEC_TR_73
    };

    for (const code of ["TR-30", "TR-56", "TR-73"] as const) {
      const spec = SPEC_MAP[code];
      const entries = getTrCatalogByProvince(code);
      expect(entries.length).toBe(
        Object.keys(EXPECTED_CATALOG_SUBBASINS[code]).length
      );

      for (const entry of entries) {
        const expectedSb = EXPECTED_CATALOG_SUBBASINS[code][entry.name];
        expect(
          expectedSb,
          `Missing expected sub-basin mapping for ${code} / ${entry.name}`
        ).toBeDefined();

        const resolved = resolveProvinceTargetMetadata(
          spec as ProvinceEngineSpec,
          {
            lat: entry.lat,
            lon: entry.lon,
            elevationM: entry.elevationM
          }
        );
        expect(
          resolved.subBasinId,
          `${code} ${entry.name} (${entry.elevationM}m) resolved to ${resolved.subBasinId}`
        ).toBe(expectedSb);

        const matchedDef = spec.subBasins.find((sb) => sb.id === expectedSb)!;
        expect(
          computeSubBasinEdgeDistanceKm(
            entry.lat,
            entry.lon,
            matchedDef.polygonOrBbox
          )
        ).toBe(0);
      }
    }

    // Hakkari Üçlüsü & Arama Doğrulaması (provinceHint ile onarılmış istasyon ayrımı!)
    const cukurcaHit = searchTrNationalCatalog("Çukurca", {
      provinceHint: "TR-30",
      limit: 3
    })[0];
    const semdinliHit = searchTrNationalCatalog("Şemdinli", {
      provinceHint: "TR-30",
      limit: 3
    })[0];
    const derecikHit = searchTrNationalCatalog("Derecik", {
      provinceHint: "TR-30",
      limit: 3
    })[0];
    const yuksekovaHit = searchTrNationalCatalog("Yüksekova", {
      provinceHint: "TR-30",
      limit: 3
    })[0];
    const mergabutanHit = searchTrNationalCatalog("Mergabütan Kayak Merkezi", {
      provinceHint: "TR-30",
      limit: 3
    })[0];

    expect(cukurcaHit?.mgmSondurumIstNo).toBe(18234);
    expect(cukurcaHit?.elevationM).toBe(1310);
    expect(semdinliHit?.mgmSondurumIstNo).toBe(17815);
    expect(semdinliHit?.elevationM).toBe(1316);
    expect(derecikHit?.mgmSondurumIstNo).toBeUndefined(); // 18234 klon hatasından tamamen arındırıldı!
    expect(derecikHit?.mgmGunlukIstNo).toBe(93005);
    expect(MGM_CENTER_DEM_BY_MERKEZ_ID[93005]).toBe(761);
    expect(yuksekovaHit?.mgmSondurumIstNo).toBe(17920);
    expect(mergabutanHit?.mgmSondurumIstNo).toBe(19909);

    // Derecik 820m ve Cizre 377m açık hedef problarının alt-havza çözümlemesi
    const derecik820Meta = resolveProvinceTargetMetadata(
      SPEC_TR_30 as ProvinceEngineSpec,
      { lat: 37.0686, lon: 44.3164, elevationM: 820 }
    );
    expect(derecik820Meta.subBasinId).toBe("cukurca_derecik_semdinli_troughs");

    const cizre377Meta = resolveProvinceTargetMetadata(
      SPEC_TR_73 as ProvinceEngineSpec,
      { lat: 37.3326, lon: 42.2027, elevationM: 377 }
    );
    const beytussebapMeta = resolveProvinceTargetMetadata(
      SPEC_TR_73 as ProvinceEngineSpec,
      { lat: 37.5756, lon: 43.1608, elevationM: 1450 }
    );
    expect(cizre377Meta.subBasinId).toBe("cizre_silopi_tigris_plain");
    expect(beytussebapMeta.subBasinId).toBe("uludere_beytussebap_alpine_snow");
    expect(
      SPEC_TR_73.barrierCouplingMatrix[cizre377Meta.subBasinId][
        beytussebapMeta.subBasinId
      ]
    ).toBe(0.04);

    // Siirt Kurtalan (730m alt ova) vs Pervari (1440m Doğu Toros alpin yamaç) kuplaj ayrımı
    const kurtalanHit = searchTrNationalCatalog("Kurtalan", {
      provinceHint: "TR-56",
      limit: 3
    })[0];
    const pervariHit = searchTrNationalCatalog("Pervari", {
      provinceHint: "TR-56",
      limit: 3
    })[0];
    expect(kurtalanHit?.mgmSondurumIstNo).toBe(18338);
    expect(pervariHit?.mgmSondurumIstNo).toBe(18339);
    expect(
      SPEC_TR_56.barrierCouplingMatrix.kurtalan_baykan_low_corridor
        .pervari_herekol_alpine_wall
    ).toBe(0.12);
  });

  it("7. [Dalga 3D (c)] MGM_STATION_DEM_BY_ISTNO %100 birebir DEM paritesi ve 360° tam rüzgar gülünde sıfır sahte DEK kanıtı", () => {
    const SPEC_BY_CODE: Record<string, ProvinceSpec> = {
      "TR-30": SPEC_TR_30,
      "TR-56": SPEC_TR_56,
      "TR-73": SPEC_TR_73
    };

    // 1) stationOverrides içindeki tüm sayısal istasyonlar MGM_STATION_DEM_BY_ISTNO ile birebir aynı DEM'e sahiptir
    for (const spec of ALL_SPECS) {
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        const numericId = Number(ov.stationId);
        if (Number.isFinite(numericId)) {
          expect(
            MGM_STATION_DEM_BY_ISTNO[numericId],
            `${spec.provinceCode} station ${key} (${numericId}) missing in MGM_STATION_DEM_BY_ISTNO`
          ).toBeDefined();
          expect(
            ov.demElevationM,
            `${spec.provinceCode} station ${key} DEM mismatch`
          ).toBe(MGM_STATION_DEM_BY_ISTNO[numericId]);
        }
      }
    }

    // Havalimanı ICAO kayıtları sayısal MGM ikizlerinin DEM değerleriyle birebir eşleşir
    expect(SPEC_TR_30.stationOverrides.LTCW.demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[18771]
    );
    expect(SPEC_TR_56.stationOverrides.LTCL.demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17209]
    );
    expect(SPEC_TR_73.stationOverrides.LTCV.demElevationM).toBe(
      MGM_STATION_DEM_BY_ISTNO[17949]
    );

    // MGM_STATION_DEM_BY_ISTNO + STATIC_MGM_ISTNO_OWNER_PROVINCE içindeki tüm TR-30 / TR-56 / TR-73 istasyonları kapsanır
    for (const [istStr, ownerCode] of Object.entries(
      STATIC_MGM_ISTNO_OWNER_PROVINCE
    )) {
      if (ownerCode !== "TR-30" && ownerCode !== "TR-56" && ownerCode !== "TR-73") {
        continue;
      }
      const istNo = Number(istStr);
      const demM = MGM_STATION_DEM_BY_ISTNO[istNo];
      if (demM !== undefined && demM > 0) {
        const spec = SPEC_BY_CODE[ownerCode];
        expect(
          spec.stationOverrides[istStr],
          `${ownerCode} missing stationOverride for DEM-verified istNo ${istStr} (${demM}m)`
        ).toBeDefined();
        expect(spec.stationOverrides[istStr].demElevationM).toBe(demM);
      }
    }

    // 2) 360° tam rüzgar gülünde (her 5°'de bir) kış kutup atağı altında sıfır sahte DEK / su hortumu!
    for (const spec of ALL_SPECS) {
      expect(spec.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);

      for (const wb of spec.waterBodies) {
        expect(wb.kind).toBe("fresh_lake");
        expect(wb.useOpenMeteoMarineApi).toBe(false);
        expect(wb.convectiveInstabilityUpperHpa).toBe(850);
        expect(wb.effectiveFetchKm).toBeLessThanOrEqual(22);
      }

      const probeTargets = [
        {
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon
        },
        {
          lat: spec.curatedSubLocations[0].lat,
          lon: spec.curatedSubLocations[0].lon
        }
      ];

      for (const pt of probeTargets) {
        for (let dir = 0; dir < 360; dir += 5) {
          const dek = evaluateSeaEffectSnow({
            lat: pt.lat,
            lon: pt.lon,
            provinceCode: spec.provinceCode,
            waterBodies: spec.waterBodies,
            temp850hPa: -14,
            temp700hPa: -22,
            surfaceTempC: -2,
            windSpeedKmh: 32,
            windDirDeg: dir,
            precipMmHr: 1.5,
            month: 1
          });
          expect(
            dek.status,
            `False DEK at ${spec.provinceCode} dir=${dir}°`
          ).toBe("none");
        }
      }

      const liveProf = computeProvinceLiveVerticalProfile({
        spec: spec as ProvinceEngineSpec,
        isNight: true,
        cloudCoverPct: 80,
        wind10mSpeedKmh: 28,
        wind10mDirDeg: 330,
        wind850SpeedKmh: 40,
        wind850DirDeg: 330,
        temp850C: -14,
        temp700C: -22,
        surfaceTempC: -2,
        precipMmHr: 1.5,
        month: 1,
        stations: [
          {
            stationId: spec.primaryCenter.mgmIstNo,
            provinceCode: spec.provinceCode,
            lat: spec.primaryCenter.lat,
            lon: spec.primaryCenter.lon,
            elevationM: spec.primaryCenter.demVerifiedElevationM,
            tempC: -2
          }
        ]
      });
      expect(liveProf.waterBodyRegime.dekStatus).toBe("none");
    }
  });
});
