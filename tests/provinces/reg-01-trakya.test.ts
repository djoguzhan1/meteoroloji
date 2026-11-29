import { describe, expect, it } from "vitest";
import {
  isIcaoAllowedForProvince,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import { computeProvinceLiveVerticalProfile } from "../../lib/provinces/engine/province-vertical-profile";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "../../lib/provinces/geo-adm1-resolver";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import { resolveNationalSynopticRegime } from "../../lib/provinces/national-synoptic-bridge";
import { PROVINCE_SPEC_TR_17 } from "../../lib/provinces/specs/tr-17";
import { PROVINCE_SPEC_TR_22 } from "../../lib/provinces/specs/tr-22";
import { PROVINCE_SPEC_TR_39 } from "../../lib/provinces/specs/tr-39";
import { PROVINCE_SPEC_TR_59 } from "../../lib/provinces/specs/tr-59";
import type { ProvinceSpec, TrProvinceCode } from "../../lib/provinces/types";

const REG01_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_17,
  PROVINCE_SPEC_TR_22,
  PROVINCE_SPEC_TR_39,
  PROVINCE_SPEC_TR_59
];

describe("REG-01: Trakya & Çanakkale Boğazı Mikroiklim Profilleri (TR-17, TR-22, TR-39, TR-59)", () => {
  it("1. 4 ilin ProvinceSpec şema bütünlüğü, alt-havza matrisi, 4-irtifa bandı monotonluğu, 9-nokta şablonu ve ADM1 poligon uyumu tamdır", () => {
    const slugs = new Set<string>();

    for (const spec of REG01_SPECS) {
      expect(slugs.has(spec.slug)).toBe(false);
      slugs.add(spec.slug);

      // Ana merkez ADM1 poligon doğrulaması
      const centerGeo = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerGeo.provinceCode, `${spec.nameTr} primaryCenter`).toBe(
        spec.provinceCode
      );
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      for (let m = 0; m < 12; m++) {
        expect(spec.primaryCenter.monthlyTmaxNormalsC[m]).toBeGreaterThan(
          spec.primaryCenter.monthlyTminNormalsC[m]
        );
      }

      // Alt-havza ve bariyer matrisi simetri/diyagonal kontrolü
      const subIds = new Set(spec.subBasins.map((s) => s.id));
      expect(subIds.has(spec.primaryCenter.subBasinId)).toBe(true);
      for (const idA of subIds) {
        expect(spec.barrierCouplingMatrix[idA]?.[idA]).toBe(1.0);
        for (const idB of subIds) {
          const w = spec.barrierCouplingMatrix[idA]?.[idB];
          expect(typeof w).toBe("number");
          expect(w).toBeGreaterThanOrEqual(0);
          expect(w).toBeLessThanOrEqual(1);
        }
      }

      // Station overrides alt-havza tutarlılığı
      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subIds.has(ov.subBasinId)).toBe(true);
      }

      // 4-irtifa bandı kesin artan monotonluk ve fiziki tavan sınırı
      const bands = spec.verticalProfileSpec.snowElevationBands;
      expect(bands).toHaveLength(4);
      expect(bands[0].elevationM).toBeLessThan(bands[1].elevationM);
      expect(bands[1].elevationM).toBeLessThan(bands[2].elevationM);
      expect(bands[2].elevationM).toBeLessThan(bands[3].elevationM);
      expect(bands[3].elevationM).toBeLessThanOrEqual(
        spec.verticalProfileSpec.maxPhysicalPeakM
      );
      expect(bands).toEqual(TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands);

      // 9-nokta uzamsal şablon tamlığı
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.stencil9Points.some((p) => p.role === "target")).toBe(true);
    }
  });

  it("2. METAR beyaz listeleri kesin izoledir: TR-17=[LTBH], TR-22=[] (LGAL yasak!), TR-39=[], TR-59=[LTBU]", () => {
    expect(PROVINCE_SPEC_TR_17.icaoWhitelist).toEqual(["LTBH"]);
    expect(PROVINCE_SPEC_TR_17.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_17.primaryCenter.wmoId).toBe("17112");

    expect(PROVINCE_SPEC_TR_22.icaoWhitelist).toEqual([]);
    expect(PROVINCE_SPEC_TR_22.icaoWhitelist).not.toContain("LGAL");
    expect(PROVINCE_SPEC_TR_22.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_22.primaryCenter.wmoId).toBe("17050");

    expect(PROVINCE_SPEC_TR_39.icaoWhitelist).toEqual([]);
    expect(PROVINCE_SPEC_TR_39.calibrationTier).toBe("TIER_B_DONOR_KALMAN");

    expect(PROVINCE_SPEC_TR_59.icaoWhitelist).toEqual(["LTBU"]);
    expect(PROVINCE_SPEC_TR_59.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_59.primaryCenter.wmoId).toBe("17056");

    for (const spec of REG01_SPECS) {
      const allowed = TURKEY_ICAO_WHITELIST_BY_PROVINCE[spec.provinceCode];
      for (const icao of spec.icaoWhitelist) {
        expect(allowed).toContain(icao);
        expect(isIcaoAllowedForProvince(icao, spec.provinceCode)).toBe(true);
      }
    }
  });

  it("3. TR-17 Çanakkale: Boğaz NE Poyraz (35°–55°) & SW Lodos (205°–235°) Venturi (1.34x / 1.42x), Kazdağları (1774m) güney yağış / kuzey fön ve 3 deniz kütlesi çalışır", () => {
    expect(PROVINCE_SPEC_TR_17.waterBodies.map((w) => w.id)).toEqual([
      "north_aegean_open",
      "dardanelles_strait_water",
      "southwest_marmara_gate"
    ]);
    expect(PROVINCE_SPEC_TR_17.verticalProfileSpec.maxPhysicalPeakM).toBe(1774);

    // Boğaz tam eksen Poyraz (~42.5°) ve Lodos (~222.5°) ivmelenmesi
    const poyrazPeak = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_17.venturiCorridors,
      targetLat: 40.141,
      targetLon: 26.3993,
      windDirDeg: 42.5,
      windSpeedKmh: 38
    });
    expect(poyrazPeak.speedMultiplier).toBeCloseTo(1.34, 2);
    expect(poyrazPeak.gustMultiplier).toBeCloseTo(1.42, 2);
    expect(poyrazPeak.suppressesNocturnalInversion).toBe(true);

    const lodosWindow = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_17.venturiCorridors,
      targetLat: 40.141,
      targetLon: 26.3993,
      windDirDeg: 220,
      windSpeedKmh: 42
    });
    expect(lodosWindow.speedMultiplier).toBeGreaterThan(1.3);
    expect(lodosWindow.gustMultiplier).toBeGreaterThan(1.38);

    // Boğaza dik rüzgarda (135° Keşişleme) Venturi pasiftir
    const crossWind = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_17.venturiCorridors,
      targetLat: 40.141,
      targetLon: 26.3993,
      windDirDeg: 135,
      windSpeedKmh: 30
    });
    expect(crossWind.speedMultiplier).toBe(1.0);

    // Kaz Dağları güneyli akışta Ayvacık yamacında orografik artış, Bayramiç/Yenice çanağında fön ısınması
    const ayvacikTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_17, {
      lat: 39.6081,
      lon: 26.3958,
      elevationM: 341,
      subBasinId: "kazdaglari_massif"
    });
    const ayvacikUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_17,
      target: ayvacikTarget,
      drivers: {
        localHour: 14,
        isNight: false,
        cloudCoverPct: 90,
        wind850DirDeg: 195,
        wind850SpeedKmh: 62
      }
    });
    expect(ayvacikUpslope.precipMultiplier).toBeGreaterThan(1.25);

    const bayramicTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_17, {
      lat: 39.8147,
      lon: 26.5906,
      elevationM: 92,
      subBasinId: "biga_can_interior"
    });
    const bayramicFoehn = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_17,
      target: bayramicTarget,
      drivers: {
        localHour: 15,
        isNight: false,
        cloudCoverPct: 45,
        wind850DirDeg: 190,
        wind850SpeedKmh: 68
      }
    });
    expect(bayramicFoehn.foehnTempDeltaC).toBeGreaterThan(0.8);
  });

  it("4. TR-22 Edirne: 678m tavan sınırı, Meriç 41m / 220m sığ taban enversiyonu ve Balkan Karayel soğuk kamasının üst seviye Lodos fönünü kilitlemesi doğrulanır", () => {
    expect(PROVINCE_SPEC_TR_22.verticalProfileSpec.maxPhysicalPeakM).toBe(678);
    expect(PROVINCE_SPEC_TR_22.inversionAndWedgeSpec.basinFloorElevationM).toBe(41);
    expect(PROVINCE_SPEC_TR_22.inversionAndWedgeSpec.coldPoolMaxDepthM).toBe(220);

    // Açık karlı sakin gecede Meriç-Tunca tabanında kuvvetli radyasyon enversiyonu
    const invProfile = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_22,
      stations: [
        {
          stationId: 17050,
          provinceCode: "TR-22",
          lat: 41.6767,
          lon: 26.5508,
          elevationM: 51,
          tempC: -5.4,
          windSpeedKmh: 4
        },
        {
          stationId: 18395,
          provinceCode: "TR-22",
          lat: 41.7742,
          lon: 26.9164,
          elevationM: 190,
          tempC: -2.1,
          windSpeedKmh: 6
        }
      ],
      cloudCoverPct: 10,
      isNight: true,
      hasSnowpack: true,
      wind10mSpeedKmh: 4
    });
    expect(invProfile.valleyFloorM).toBe(41);
    expect(invProfile.coldPoolDepthM).toBe(220);
    expect(invProfile.inversionStrengthC).toBeGreaterThan(0);

    // Yüzeyde 325° Karayel soğuk kaması varken 850 hPa'da 195° Lodos esse bile fön ısınması KİLİTLENİR!
    const edirneCenter = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_22, {
      lat: 41.6767,
      lon: 26.5508,
      elevationM: 51,
      subBasinId: "meric_tunca_confluence"
    });
    const coldWedgeCheck = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_22,
      target: edirneCenter,
      drivers: {
        localHour: 9,
        isNight: false,
        cloudCoverPct: 95,
        wind10mDirDeg: 325,
        wind10mSpeedKmh: 26,
        wind850DirDeg: 195,
        wind850SpeedKmh: 65
      }
    });
    expect(coldWedgeCheck.foehnBlockedByColdWedge).toBe(true);
    expect(coldWedgeCheck.foehnTempDeltaC).toBe(0);
  });

  it("5. TR-39 Kırklareli (Mahya Dağı 1031m NE Karadeniz kalkanı) ve TR-59 Tekirdağ (Ganos 945m + Kıyı vs Çorlu LTBU don sınırı + sınır güvenlik duvarı) doğrulanır", () => {
    expect(PROVINCE_SPEC_TR_39.verticalProfileSpec.maxPhysicalPeakM).toBe(1031);
    expect(PROVINCE_SPEC_TR_59.verticalProfileSpec.maxPhysicalPeakM).toBe(945);

    // Kırklareli Demirköy / Istranca 45° Karadeniz poyrazında kuvvetli orografik yağış çarpanı alır
    const demirkoyTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_39, {
      lat: 41.8228,
      lon: 27.7589,
      elevationM: 540,
      subBasinId: "demirkoy_istranca_forest"
    });
    const istrancaNeShield = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_39,
      target: demirkoyTarget,
      drivers: {
        localHour: 6,
        isNight: true,
        cloudCoverPct: 100,
        wind850DirDeg: 42,
        wind850SpeedKmh: 58
      }
    });
    expect(istrancaNeShield.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(istrancaNeShield.precipMultiplier).toBeGreaterThan(1.35);

    // Tekirdağ: Süleymanpaşa kıyı (+3.4°C) vs Çorlu LTBU iç plato (-1.8°C) don sınırı ayrımı + LGAL reddi
    const tekirdagStations = [
      {
        stationId: 17056,
        provinceCode: "TR-59",
        name: "Tekirdağ Merkez",
        lat: 40.9585,
        lon: 27.4965,
        elevationM: 4,
        tempC: 3.4,
        relHumidityPct: 86,
        windSpeedKmh: 24,
        windDirDeg: 35,
        subBasinId: "suleymanpasa_marmara_coast"
      },
      {
        stationId: "LTBU",
        provinceCode: "TR-59",
        name: "Çorlu LTBU",
        lat: 41.1383,
        lon: 27.9191,
        elevationM: 174,
        tempC: -1.8,
        relHumidityPct: 92,
        windSpeedKmh: 32,
        windDirDeg: 25,
        subBasinId: "corlu_cerkezkoy_plateau",
        excludeFromCenterHeadline: true
      },
      {
        stationId: "LGAL",
        provinceCode: "GLOBAL",
        name: "Alexandroupoli (Yabancı İstasyon)",
        lat: 40.8558,
        lon: 25.9564,
        elevationM: 7,
        tempC: 8.5,
        relHumidityPct: 70
      }
    ];

    const coastEst = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_59,
      target: {
        lat: 40.9585,
        lon: 27.4965,
        elevationM: 4,
        subBasinId: "suleymanpasa_marmara_coast"
      },
      stations: tekirdagStations,
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 95,
        wind10mDirDeg: 35,
        wind10mSpeedKmh: 26
      }
    });

    const corluPlateauEst = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_59,
      target: {
        lat: 41.14,
        lon: 27.92,
        elevationM: 165,
        subBasinId: "corlu_cerkezkoy_plateau"
      },
      stations: tekirdagStations,
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 95,
        wind10mDirDeg: 25,
        wind10mSpeedKmh: 30
      }
    });

    expect(coastEst).not.toBeNull();
    expect(corluPlateauEst).not.toBeNull();
    expect(coastEst!.rejectedCrossBorderCount).toBe(1); // LGAL reddedildi!
    expect(coastEst!.tempC).toBeGreaterThan(2.2); // Kıyı donma üstünde
    expect(corluPlateauEst!.tempC).toBeLessThan(0.0); // Çorlu platosu donma altında
  });

  it("6. (a) TR_NATIONAL_CATALOG altındaki tüm TR-17, TR-22, TR-39, TR-59 merkez ve ilçeleri ADM1 poligonuna ve fiziksel alt-havzasına %100 doğru yerleşir", () => {
    const reg01Codes: readonly TrProvinceCode[] = ["TR-17", "TR-22", "TR-39", "TR-59"];
    const totalReg01Entries = TR_NATIONAL_CATALOG.filter((e) =>
      reg01Codes.includes(e.provinceCode)
    );
    expect(totalReg01Entries.length).toBe(44);

    // AUD01-DEFECT-01 & AUD01-DEFECT-02 kilitleri: unhinted primaryCenter ve curatedSubLocations çözümlemesi
    for (const spec of REG01_SPECS) {
      const pcMeta = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(pcMeta.subBasinId, `${spec.provinceCode} primaryCenter subBasinId`).toBe(
        spec.primaryCenter.subBasinId
      );

      const provName = TR_PROVINCE_NAMES_BY_CODE[spec.provinceCode];
      for (const sub of spec.curatedSubLocations) {
        const noHint = resolveProvinceCode({ lat: sub.lat, lon: sub.lon });
        const withHint = resolveProvinceCode({
          lat: sub.lat,
          lon: sub.lon,
          admin1: `${provName} · Zirve`,
          countryCode: "TR"
        });
        expect(noHint.provinceCode, `${sub.id} unhinted ADM1`).toBe(spec.provinceCode);
        expect(withHint.provinceCode, `${sub.id} hinted ADM1`).toBe(spec.provinceCode);
      }

      const catalogEntries = getTrCatalogByProvince(spec.provinceCode);
      expect(catalogEntries.length).toBeGreaterThanOrEqual(9);
      const validSubBasins = new Set(spec.subBasins.map((s) => s.id));

      for (const entry of catalogEntries) {
        const adm1 = resolveProvinceCode({
          lat: entry.lat,
          lon: entry.lon,
          admin1: entry.provinceName,
          countryCode: "TR"
        });
        expect(adm1.provinceCode, `${entry.id} ADM1`).toBe(spec.provinceCode);

        const meta = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(validSubBasins.has(meta.subBasinId), `${entry.id} subBasin`).toBe(true);
      }
    }

    const resolveCatalogBasin = (spec: ProvinceSpec, districtName: string): string => {
      const hit = getTrCatalogByProvince(spec.provinceCode).find(
        (e) => e.name === districtName
      );
      expect(hit, `Missing catalog entry ${spec.provinceCode} ${districtName}`).toBeDefined();
      return resolveProvinceTargetMetadata(spec, {
        lat: hit!.lat,
        lon: hit!.lon,
        elevationM: hit!.elevationM
      }).subBasinId;
    };

    // TR-17 Çanakkale: Boğaz, Adalar, İç Havza ve Kazdağları ayrımı
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Çanakkale")).toBe("dardanelles_strait");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Çanakkale Merkez")).toBe("dardanelles_strait");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Eceabat")).toBe("dardanelles_strait");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Gelibolu")).toBe("dardanelles_strait");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Lapseki")).toBe("dardanelles_strait");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Gökçeada")).toBe("north_aegean_islands");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Bozcaada")).toBe("north_aegean_islands");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Biga")).toBe("biga_can_interior");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Çan")).toBe("biga_can_interior");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Yenice")).toBe("biga_can_interior");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Bayramiç")).toBe("biga_can_interior");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Ezine")).toBe("biga_can_interior");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_17, "Ayvacık")).toBe("kazdaglari_massif");

    // TR-22 Edirne: Meriç-Tunca, Balkan Eşiği, Alt Meriç/Saros ve Keşan Koru Dağı ayrımı
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Edirne")).toBe("meric_tunca_confluence");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Edirne Merkez")).toBe("meric_tunca_confluence");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Havsa")).toBe("meric_tunca_confluence");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Uzunköprü")).toBe("meric_tunca_confluence");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Meriç")).toBe("meric_tunca_confluence");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Lalapaşa")).toBe("lalapasa_suloglu_gate");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Süloğlu")).toBe("lalapasa_suloglu_gate");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "İpsala")).toBe("ipsala_enez_delta");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Enez")).toBe("ipsala_enez_delta");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_22, "Keşan")).toBe("kesan_koru_ridge");

    // TR-39 Kırklareli: Vize (195m etek) vs İğneada/Kıyıköy sahil, Demirköy/Kofçaz Istranca, Lüleburgaz Ergene
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Kırklareli")).toBe("kirklareli_piedmont");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Kırklareli Merkez")).toBe("kirklareli_piedmont");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Pınarhisar")).toBe("kirklareli_piedmont");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Vize")).toBe("kirklareli_piedmont");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Demirköy")).toBe("demirkoy_istranca_forest");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Kofçaz")).toBe("demirkoy_istranca_forest");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Lüleburgaz")).toBe("luleburgaz_ergene_trough");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Babaeski")).toBe("luleburgaz_ergene_trough");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_39, "Pehlivanköy")).toBe("luleburgaz_ergene_trough");

    const kiyikoyMeta = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_39, {
      lat: 41.6378,
      lon: 28.0661,
      elevationM: 18
    });
    expect(kiyikoyMeta.subBasinId).toBe("igneada_kiyikoy_coast");

    // TR-59 Tekirdağ: Süleymanpaşa/Marmaraereğlisi kıyı, Şarköy kıyı, Çorlu/Çerkezköy plato, Malkara/Hayrabolu/Muratlı iç havza
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Tekirdağ")).toBe("suleymanpasa_marmara_coast");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Süleymanpaşa")).toBe("suleymanpasa_marmara_coast");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Marmaraereğlisi")).toBe("suleymanpasa_marmara_coast");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Şarköy")).toBe("sarkoy_murefte_coast");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Çorlu")).toBe("corlu_cerkezkoy_plateau");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Çerkezköy")).toBe("corlu_cerkezkoy_plateau");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Kapaklı")).toBe("corlu_cerkezkoy_plateau");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Saray")).toBe("corlu_cerkezkoy_plateau");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Ergene")).toBe("corlu_cerkezkoy_plateau");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Malkara")).toBe("malkara_hayrabolu_basin");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Hayrabolu")).toBe("malkara_hayrabolu_basin");
    expect(resolveCatalogBasin(PROVINCE_SPEC_TR_59, "Muratlı")).toBe("malkara_hayrabolu_basin");
  });

  it("7. (b) 4 ilin doğrudan urbanHeatIsland kalibrasyonu ve TR-59 Çorlu LTBU + 17054 soğuk plato izolasyonu merkez manşetini korur", () => {
    expect(PROVINCE_SPEC_TR_17.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.4,
      referenceUrbanFraction: 0.68,
      coldBasinAirportIcaos: []
    });
    expect(PROVINCE_SPEC_TR_22.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.9,
      referenceUrbanFraction: 0.62,
      coldBasinAirportIcaos: []
    });
    expect(PROVINCE_SPEC_TR_39.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.6,
      referenceUrbanFraction: 0.52,
      coldBasinAirportIcaos: []
    });
    expect(PROVINCE_SPEC_TR_59.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.8,
      referenceUrbanFraction: 0.66,
      coldBasinAirportIcaos: ["LTBU"]
    });

    // TR-17 ada ve iç havza istasyonları merkez manşetinden izoledir
    for (const id of ["17110", "17111", "18435", "18436", "18085", "18437", "18084"]) {
      expect(PROVINCE_SPEC_TR_17.stationOverrides[id]?.excludeFromCenterHeadline).toBe(true);
    }

    // TR-59 LTBU ve sayısal MGM ikizi 17054 iç plato alt-havzasına kilitli ve merkez manşetinden dışlanmıştır
    expect(PROVINCE_SPEC_TR_59.stationOverrides.LTBU.subBasinId).toBe("corlu_cerkezkoy_plateau");
    expect(PROVINCE_SPEC_TR_59.stationOverrides.LTBU.excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_59.stationOverrides["17054"].subBasinId).toBe("corlu_cerkezkoy_plateau");
    expect(PROVINCE_SPEC_TR_59.stationOverrides["17054"].excludeFromCenterHeadline).toBe(true);
    expect(PROVINCE_SPEC_TR_59.stationOverrides["17056"].excludeFromCenterHeadline).toBeUndefined();

    // Açık, sakin kış gecesinde LTBU (-3.6°C) ve 17054 (-2.5°C) ayazdayken Süleymanpaşa sahil manşeti (17056 +3.2°C) bozulmaz
    const calmNightStations = [
      {
        stationId: 17056,
        provinceCode: "TR-59" as const,
        name: "Tekirdağ Merkez (17056)",
        lat: 40.9585,
        lon: 27.4965,
        elevationM: 4,
        tempC: 3.2,
        relHumidityPct: 84,
        windSpeedKmh: 6
      },
      {
        stationId: "LTBU",
        icaoId: "LTBU",
        provinceCode: "TR-59" as const,
        name: "Çorlu Havalimanı (LTBU)",
        lat: 41.1383,
        lon: 27.9191,
        elevationM: 174,
        tempC: -3.6,
        relHumidityPct: 95,
        windSpeedKmh: 4
      },
      {
        stationId: 17054,
        provinceCode: "TR-59" as const,
        name: "Çorlu (17054)",
        lat: 41.1388,
        lon: 27.9193,
        elevationM: 160,
        tempC: -2.5,
        relHumidityPct: 92,
        windSpeedKmh: 5
      }
    ];

    const centerSurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_59,
      target: {
        lat: 40.9585,
        lon: 27.4965,
        elevationM: 4
      },
      stations: calmNightStations,
      drivers: {
        localHour: 2,
        month: 1,
        isNight: true,
        cloudCoverPct: 8,
        wind10mDirDeg: 20,
        wind10mSpeedKmh: 5
      }
    });

    expect(centerSurface).not.toBeNull();
    expect(centerSurface!.tempC).toBeGreaterThan(2.9);

    const ltbuContrib = centerSurface!.contributions.find((c) => c.stationId === "LTBU");
    const corlu17054Contrib = centerSurface!.contributions.find((c) => c.stationId === 17054);
    expect(ltbuContrib).toBeDefined();
    expect(ltbuContrib!.usedColdBasinUnbias).toBe(true);
    expect(ltbuContrib!.normalizedWeight).toBeLessThan(0.02);
    expect(corlu17054Contrib!.normalizedWeight).toBeLessThan(0.02);
  });

  it("8. (c) Tüm sayısal stationOverrides ve primaryCenter irtifaları MGM_STATION_DEM_BY_ISTNO ve il sahiplik tablosu ile %100 birebir uyumludur", () => {
    let checkedNumericOverrides = 0;

    for (const spec of REG01_SPECS) {
      const centerIst = spec.primaryCenter.mgmIstNo;
      expect(MGM_STATION_DEM_BY_ISTNO[centerIst], `${spec.provinceCode} primaryCenter DEM`).toBe(
        spec.primaryCenter.demVerifiedElevationM
      );
      expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[centerIst]).toBe(spec.provinceCode);

      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        if (typeof ov.stationId === "number" || /^\d+$/.test(key)) {
          const istNo = Number(ov.stationId);
          expect(Number.isInteger(istNo)).toBe(true);
          expect(
            MGM_STATION_DEM_BY_ISTNO[istNo],
            `${spec.provinceCode} stationOverride ${istNo} missing/mismatched in MGM_STATION_DEM_BY_ISTNO`
          ).toBe(ov.demElevationM);
          expect(
            STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo],
            `${spec.provinceCode} stationOverride ${istNo} cross-province owner mismatch`
          ).toBe(spec.provinceCode);
          checkedNumericOverrides++;
        } else {
          expect(spec.icaoWhitelist).toContain(String(ov.stationId));
        }
      }
    }

    expect(checkedNumericOverrides).toBe(39);
  });

  it("9. (d) resolveNationalSynopticRegime ile Çanakkale Boğazı / Kazdağları rüzgârüstü yağış artışı vs kuzey lee-Föhn ayrımı doğrulanır", () => {
    // 1) Güneyli Lodos (195°, 66 km/sa 850 hPa): Ayvacık rüzgârüstü (OROGRAPHIC_UPSLOPE), Bayramiç & Ezine lee-Föhn (LODOS_FOEHN)
    const ayvacikMeta = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_17, {
      lat: 39.6081,
      lon: 26.3958,
      elevationM: 341
    });
    expect(ayvacikMeta.subBasinId).toBe("kazdaglari_massif");

    const ayvacikBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_17,
      target: ayvacikMeta,
      drivers: {
        localHour: 14,
        month: 12,
        isNight: false,
        cloudCoverPct: 92,
        wind850DirDeg: 195,
        wind850SpeedKmh: 66
      }
    });
    const ayvacikRegime = resolveNationalSynopticRegime({
      spec: PROVINCE_SPEC_TR_17,
      subBasinId: ayvacikMeta.subBasinId,
      barrierEffect: ayvacikBarrier
    });
    expect(ayvacikRegime.regime).toBe("OROGRAPHIC_UPSLOPE");
    expect(ayvacikRegime.isUpslopeOrographic).toBe(true);
    expect(ayvacikRegime.isGenuineLeeFoehn).toBe(false);
    expect(ayvacikRegime.suppressFoehnDrizzle).toBe(false);
    expect(ayvacikRegime.effectivePrecipMultiplier).toBeGreaterThan(1.25);

    const ezineMeta = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_17, {
      lat: 39.7739,
      lon: 26.3456,
      elevationM: 73
    });
    expect(ezineMeta.subBasinId).toBe("biga_can_interior");

    const ezineBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_17,
      target: ezineMeta,
      drivers: {
        localHour: 14,
        month: 12,
        isNight: false,
        cloudCoverPct: 45,
        wind850DirDeg: 195,
        wind850SpeedKmh: 68
      }
    });
    const ezineRegime = resolveNationalSynopticRegime({
      spec: PROVINCE_SPEC_TR_17,
      subBasinId: ezineMeta.subBasinId,
      barrierEffect: ezineBarrier
    });
    expect(ezineRegime.regime).toBe("LODOS_FOEHN");
    expect(ezineRegime.isGenuineLeeFoehn).toBe(true);
    expect(ezineRegime.isUpslopeOrographic).toBe(false);
    expect(ezineRegime.suppressFoehnDrizzle).toBe(true);
    expect(ezineRegime.effectivePrecipMultiplier).toBeLessThanOrEqual(0.85);

    // 2) Kuzeydoğu Poyraz (42°, 58 km/sa 850 hPa): Çanakkale Boğazı ve Kuzey Kazdağları yamacı OROGRAPHIC_UPSLOPE alır
    const straitMeta = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_17, {
      lat: 40.141,
      lon: 26.3993,
      elevationM: 6
    });
    const straitPoyrazBarrier = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_17,
      target: straitMeta,
      drivers: {
        localHour: 4,
        month: 1,
        isNight: true,
        cloudCoverPct: 95,
        wind850DirDeg: 42,
        wind850SpeedKmh: 58
      }
    });
    const straitPoyrazRegime = resolveNationalSynopticRegime({
      spec: PROVINCE_SPEC_TR_17,
      subBasinId: straitMeta.subBasinId,
      barrierEffect: straitPoyrazBarrier
    });
    expect(straitPoyrazRegime.regime).toBe("OROGRAPHIC_UPSLOPE");
    expect(straitPoyrazRegime.isUpslopeOrographic).toBe(true);
    expect(straitPoyrazRegime.suppressFoehnDrizzle).toBe(false);
    expect(straitPoyrazRegime.effectivePrecipMultiplier).toBeGreaterThan(1.15);
  });
});
