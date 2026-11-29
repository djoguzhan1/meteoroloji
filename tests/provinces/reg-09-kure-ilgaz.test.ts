import { describe, expect, it } from "vitest";
import { getAllowedTurkeyIcaosForProvince } from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  searchTrNationalCatalog
} from "../../lib/provinces/catalog-1102";
import {
  applyDirectionalBarrierRules,
  applyVenturiCorridorRules,
  computeProvinceMicroclimateOffsetC,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import {
  computeProvinceLiveVerticalProfile,
  evaluateProvinceWaterBodyRegime
} from "../../lib/provinces/engine/province-vertical-profile";
import {
  pointInProvincePolygon,
  resolveProvinceCode
} from "../../lib/provinces/geo-adm1-resolver";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import { resolveNationalSynopticRegime } from "../../lib/provinces/national-synoptic-bridge";
import { PROVINCE_SPEC_TR_18, SPEC_TR_18 } from "../../lib/provinces/specs/tr-18";
import { PROVINCE_SPEC_TR_37, SPEC_TR_37 } from "../../lib/provinces/specs/tr-37";
import { PROVINCE_SPEC_TR_78, SPEC_TR_78 } from "../../lib/provinces/specs/tr-78";
import type { ProvinceSpec, } from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";

const REG09_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_18,
  PROVINCE_SPEC_TR_37,
  PROVINCE_SPEC_TR_78
];

describe("REG-09: Batı Karadeniz İç & Küre/Ilgaz Geçişi Mikroiklim Profilleri (TR-18, TR-37, TR-78)", () => {
  it("1. 3 ilin ProvinceSpec şeması, domainBounds, simetrik/köşegen 1.0 barrierCouplingMatrix, tam 9 noktalı şablon ve kesin artan 4-irtifa bandı kuralları tamdır", () => {
    const slugs = new Set<string>();

    for (const spec of REG09_SPECS) {
      expect(slugs.has(spec.slug)).toBe(false);
      slugs.add(spec.slug);

      // domainBounds geçerliliği ve merkez kapsama
      expect(spec.domainBounds.minLat).toBeLessThan(spec.domainBounds.maxLat);
      expect(spec.domainBounds.minLon).toBeLessThan(spec.domainBounds.maxLon);
      expect(spec.primaryCenter.lat).toBeGreaterThanOrEqual(spec.domainBounds.minLat);
      expect(spec.primaryCenter.lat).toBeLessThanOrEqual(spec.domainBounds.maxLat);
      expect(spec.primaryCenter.lon).toBeGreaterThanOrEqual(spec.domainBounds.minLon);
      expect(spec.primaryCenter.lon).toBeLessThanOrEqual(spec.domainBounds.maxLon);

      // ADM1 poligon sahipliği
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerRes.provinceCode, `${spec.nameTr} center ADM1`).toBe(
        spec.provinceCode
      );

      // 12 aylık klimatoloji dizileri (Tmax > Tmin)
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toHaveLength(12);
      expect(spec.primaryCenter.monthlyTminNormalsC).toHaveLength(12);
      for (let m = 0; m < 12; m++) {
        expect(spec.primaryCenter.monthlyTmaxNormalsC[m]).toBeGreaterThan(
          spec.primaryCenter.monthlyTminNormalsC[m]
        );
      }

      // barrierCouplingMatrix: köşegen 1.0 + tam simetri M[a][b] === M[b][a]
      const subIds = spec.subBasins.map((sb) => sb.id);
      const subSet = new Set(subIds);
      expect(subSet.has(spec.primaryCenter.subBasinId)).toBe(true);

      for (const a of subIds) {
        expect(spec.barrierCouplingMatrix[a]?.[a]).toBe(1.0);
        for (const b of subIds) {
          const ab = spec.barrierCouplingMatrix[a]?.[b];
          const ba = spec.barrierCouplingMatrix[b]?.[a];
          expect(typeof ab).toBe("number");
          expect(ab).toBe(ba);
          expect(ab).toBeGreaterThanOrEqual(0);
          expect(ab).toBeLessThanOrEqual(1);
        }
      }

      for (const ov of Object.values(spec.stationOverrides)) {
        expect(subSet.has(ov.subBasinId)).toBe(true);
      }

      // 4-bant kesin artan rakım (b0 < b1 < b2 < b3 <= maxPhysicalPeakM)
      const [b0, b1, b2, b3] = spec.verticalProfileSpec.snowElevationBands;
      expect(b0.elevationM).toBeLessThan(b1.elevationM);
      expect(b1.elevationM).toBeLessThan(b2.elevationM);
      expect(b2.elevationM).toBeLessThan(b3.elevationM);
      expect(b3.elevationM).toBeLessThanOrEqual(
        spec.verticalProfileSpec.maxPhysicalPeakM
      );
      expect(spec.verticalProfileSpec.snowElevationBands).toBe(
        TR81_HYPSOMETRIC_PROFILES[spec.provinceCode].bands
      );

      // Tam 9 noktalı uzamsal şablon
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.stencil9Points.filter((p) => p.role === "target")).toHaveLength(1);
    }
  });

  it("2. Kalibrasyon katmanları ve METAR beyaz listeleri lib/metar-verify.ts ile birebir uyumludur", () => {
    expect(SPEC_TR_18).toBe(PROVINCE_SPEC_TR_18);
    expect(SPEC_TR_37).toBe(PROVINCE_SPEC_TR_37);
    expect(SPEC_TR_78).toBe(PROVINCE_SPEC_TR_78);

    expect(PROVINCE_SPEC_TR_18.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_18.primaryCenter.wmoId).toBe("17080");
    expect(PROVINCE_SPEC_TR_18.icaoWhitelist).toEqual(
      getAllowedTurkeyIcaosForProvince("TR-18")
    );
    expect(PROVINCE_SPEC_TR_18.icaoWhitelist).toEqual([]);

    expect(PROVINCE_SPEC_TR_37.calibrationTier).toBe("TIER_A_WMO");
    expect(PROVINCE_SPEC_TR_37.primaryCenter.wmoId).toBe("17074");
    expect(PROVINCE_SPEC_TR_37.icaoWhitelist).toEqual(
      getAllowedTurkeyIcaosForProvince("TR-37")
    );
    expect(PROVINCE_SPEC_TR_37.icaoWhitelist).toEqual(["LTAL"]);

    expect(PROVINCE_SPEC_TR_78.calibrationTier).toBe("TIER_B_DONOR_KALMAN");
    expect(PROVINCE_SPEC_TR_78.icaoWhitelist).toEqual(
      getAllowedTurkeyIcaosForProvince("TR-78")
    );
    expect(PROVINCE_SPEC_TR_78.icaoWhitelist).toEqual([]);
  });

  it("3. TR-18 Çankırı: Ilgaz (2587m) güney yağış gölgesi, Acıçay/Kızılırmak -32..44°C kontinentalitesi ve Çerkeş–Ilgaz ayaz ayrımı çalışır", () => {
    expect(PROVINCE_SPEC_TR_18.verticalProfileSpec.maxPhysicalPeakM).toBe(2587);
    expect(PROVINCE_SPEC_TR_18.qcAndMosBounds.minPlausibleTempC).toBe(-32);
    expect(PROVINCE_SPEC_TR_18.qcAndMosBounds.maxPlausibleTempC).toBe(44);
    expect(PROVINCE_SPEC_TR_18.waterBodies).toHaveLength(0);

    // Kuzeyli (5°) akışta Çankırı Acıçay/Kızılırmak çanağı Ilgaz yağış gölgesine girer (< 0.70x)
    const cankiriBasin = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_18, {
      lat: 40.6082,
      lon: 33.6102,
      elevationM: 751,
      subBasinId: "acicay_kizilirmak_salt_trough"
    });
    const northShadow = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_18,
      target: cankiriBasin,
      drivers: {
        localHour: 12,
        isNight: false,
        cloudCoverPct: 85,
        wind850DirDeg: 5,
        wind850SpeedKmh: 45
      }
    });
    expect(northShadow.precipMultiplier).toBeLessThan(0.7);

    // Güneyli (195°) cephede Yıldıztepe Alpin sırtı orografik kar artışı alır (> 1.30x)
    const yildiztepeTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_18, {
      lat: 41.0371,
      lon: 33.7899,
      elevationM: 1850,
      subBasinId: "ilgaz_south_alpine_wall"
    });
    const southAlpineSnow = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_18,
      target: yildiztepeTarget,
      drivers: {
        localHour: 6,
        isNight: true,
        cloudCoverPct: 100,
        wind850DirDeg: 195,
        wind850SpeedKmh: 58
      }
    });
    expect(southAlpineSnow.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(southAlpineSnow.precipMultiplier).toBeGreaterThan(1.3);
  });

  it("4. TR-37 Kastamonu: Küre Dağları kıyı DEK/upslope (11/13°C, 850 hPa) vs Gökırmak çanağı yağış gölgesi ve LTAL plato izolasyonu doğrulanır", () => {
    expect(PROVINCE_SPEC_TR_37.waterBodies).toHaveLength(1);
    const blackSea = PROVINCE_SPEC_TR_37.waterBodies[0];
    expect(blackSea.convectiveInstabilityUpperHpa).toBe(850);
    expect(blackSea.dekWatchDeltaTC).toBe(11);
    expect(blackSea.dekHeavyDeltaTC).toBe(13);

    // LTAL havalimanı (1073m plato) merkez manşetinden izole edilmiştir
    expect(PROVINCE_SPEC_TR_37.stationOverrides.LTAL.excludeFromCenterHeadline).toBe(
      true
    );
    expect(
      PROVINCE_SPEC_TR_37.barrierCouplingMatrix.kure_black_sea_littoral
        .gokirmak_kastamonu_bowl
    ).toBeLessThanOrEqual(0.1);

    // 345° Karayel/Yıldız fırtınasında İnebolu kıyısı şiddetli upslope (> 1.50x) alırken Kastamonu çanağı Küre gölgesinde (< 0.65x) kalır!
    const ineboluTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_37, {
      lat: 41.9789,
      lon: 33.7636,
      elevationM: 40,
      subBasinId: "kure_black_sea_littoral",
      isCoastal: true
    });
    const kastamonuBowlTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_37, {
      lat: 41.371,
      lon: 33.7756,
      elevationM: 800,
      subBasinId: "gokirmak_kastamonu_bowl"
    });

    const nwStormDrivers = {
      localHour: 3,
      isNight: true,
      cloudCoverPct: 100,
      wind850DirDeg: 345,
      wind850SpeedKmh: 60
    };

    const coastUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_37,
      target: ineboluTarget,
      drivers: nwStormDrivers
    });
    const bowlShadow = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_37,
      target: kastamonuBowlTarget,
      drivers: nwStormDrivers
    });

    expect(coastUpslope.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(coastUpslope.precipMultiplier).toBeGreaterThan(1.5);
    expect(bowlShadow.precipMultiplier).toBeLessThan(0.65);

    // Aynı anda güneydoğudaki yüksek Ilgaz Yurduntepe (2100m) üst seviye kar yakalar (> 1.35x)
    const ilgazSkiTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_37, {
      lat: 41.0678,
      lon: 33.7261,
      elevationM: 2100,
      subBasinId: "ilgaz_north_alpine_ski"
    });
    const ilgazUpslope = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_37,
      target: ilgazSkiTarget,
      drivers: nwStormDrivers
    });
    expect(ilgazUpslope.precipMultiplier).toBeGreaterThan(1.35);
  });

  it("5. TR-78 Karabük: 280m V-vadi gece enverziyonu, 485m Safranbolu taraçası, Yenice orman boğazı kanalizasyonu ve 1950–2000m Keltepe kar kuşağı doğrulanır", () => {
    expect(PROVINCE_SPEC_TR_78.primaryCenter.demVerifiedElevationM).toBe(280);
    expect(PROVINCE_SPEC_TR_78.verticalProfileSpec.maxPhysicalPeakM).toBe(2000);

    // Yenice Filyos Boğazı 310° Karayel kanal ivmelenmesi
    const yeniceFunnel = applyVenturiCorridorRules({
      corridors: PROVINCE_SPEC_TR_78.venturiCorridors,
      targetLat: 41.1983,
      targetLon: 32.3267,
      windDirDeg: 310,
      windSpeedKmh: 34
    });
    expect(yeniceFunnel.speedMultiplier).toBeGreaterThan(1.18);
    expect(yeniceFunnel.gustMultiplier).toBeGreaterThan(1.25);

    // Keltepe Kayak Merkezi (1950m) 315° Karayel nem kanalizasyonunda kuvvetli orografik kar artışı alır
    const keltepeTarget = resolveProvinceTargetMetadata(PROVINCE_SPEC_TR_78, {
      lat: 41.064,
      lon: 32.4625,
      elevationM: 1950,
      subBasinId: "keltepe_ahmetusta_alpine"
    });
    const keltepeSnow = applyDirectionalBarrierRules({
      spec: PROVINCE_SPEC_TR_78,
      target: keltepeTarget,
      drivers: {
        localHour: 4,
        isNight: true,
        cloudCoverPct: 100,
        wind850DirDeg: 315,
        wind850SpeedKmh: 56
      }
    });
    expect(keltepeSnow.activeRegime).toBe("UPSLOPE_OROGRAPHIC");
    expect(keltepeSnow.precipMultiplier).toBeGreaterThan(1.38);

    // Sakin açık kış gecesinde Karabük V-vadi tabanı (280m, -3.6°C) Safranbolu taraçasından (581m, +0.2°C) daha soğuk enverziyon üretir
    const stations = [
      {
        stationId: 17078,
        provinceCode: "TR-78",
        name: "Karabük V-Vadi",
        lat: 41.1956,
        lon: 32.6227,
        elevationM: 280,
        tempC: -3.6,
        relHumidityPct: 92,
        windSpeedKmh: 3,
        subBasinId: "karabuk_arac_soganli_v_valley"
      },
      {
        stationId: 17904,
        provinceCode: "TR-78",
        name: "Safranbolu",
        lat: 41.2636,
        lon: 32.6951,
        elevationM: 581,
        tempC: 0.2,
        relHumidityPct: 74,
        windSpeedKmh: 6,
        subBasinId: "safranbolu_eflani_ovacik_plateau"
      },
      {
        stationId: 17074,
        provinceCode: "TR-37",
        name: "Kastamonu (Komşu İl — Reddedilmeli)",
        lat: 41.371,
        lon: 33.7756,
        elevationM: 800,
        tempC: -9.5,
        relHumidityPct: 88
      }
    ];

    const vProfile = computeProvinceLiveVerticalProfile({
      spec: PROVINCE_SPEC_TR_78,
      stations,
      cloudCoverPct: 8,
      isNight: true,
      hasSnowpack: false,
      wind10mSpeedKmh: 3
    });
    expect(vProfile.inversionStrengthC).toBeGreaterThan(0.5);

    const valleySurface = solveProvinceTopographicSurface({
      spec: PROVINCE_SPEC_TR_78,
      target: {
        lat: 41.1956,
        lon: 32.6227,
        elevationM: 280,
        subBasinId: "karabuk_arac_soganli_v_valley"
      },
      stations,
      drivers: {
        localHour: 5,
        month: 1,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 3
      },
      verticalProfile: vProfile
    });
    expect(valleySurface).not.toBeNull();
    expect(valleySurface!.rejectedCrossBorderCount).toBe(1);
    expect(valleySurface!.tempC).toBeLessThan(-1.5);
  });

  it("6. (a) Doğrudan SPEC_TR_XX.urbanHeatIsland kalibrasyonu ve LTAL Uzunyazı (1073m plato) vs Kastamonu Merkez (800m vadi) tam manşet izolasyonu doğrulanır", () => {
    // 1) Doğrudan SPEC_TR_18 / SPEC_TR_37 / SPEC_TR_78 urbanHeatIsland kontratları
    expect(SPEC_TR_37.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.2,
      referenceUrbanFraction: 0.6,
      coldBasinAirportIcaos: ["LTAL"]
    });
    expect(SPEC_TR_18.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.9,
      referenceUrbanFraction: 0.56,
      coldBasinAirportIcaos: []
    });
    expect(SPEC_TR_78.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.5,
      referenceUrbanFraction: 0.74,
      coldBasinAirportIcaos: []
    });

    // LTAL 1073 m (+273 m fark) vs Kastamonu Merkez 17074 800 m
    expect(SPEC_TR_37.primaryCenter.demVerifiedElevationM).toBe(800);
    expect(SPEC_TR_37.stationOverrides.LTAL.demElevationM).toBe(1073);
    expect(
      SPEC_TR_37.stationOverrides.LTAL.demElevationM -
        SPEC_TR_37.primaryCenter.demVerifiedElevationM
    ).toBe(273);
    expect(SPEC_TR_37.stationOverrides.LTAL.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_37.stationOverrides["17074"].excludeFromCenterHeadline).toBeUndefined();

    // Karabük 17078 (280 m V-vadi merkez) vs 17077 (485 m üst basamak) ve 17904 Safranbolu (581 m) ayrımı
    expect(SPEC_TR_78.stationOverrides["17078"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_78.stationOverrides["17077"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_78.stationOverrides["17904"].excludeFromCenterHeadline).toBe(true);

    // 2) Kış gecesi simülasyonu: LTAL (1073 m, -7.2°C, 22 km/sa ayazlı plato rüzgârı) vs Kastamonu Merkez 17074 (800 m, -1.8°C, 5 km/sa vadi)
    const kastamonuStations = [
      {
        stationId: 17074,
        provinceCode: "TR-37" as const,
        name: "Kastamonu Merkez (WMO 17074)",
        lat: 41.371,
        lon: 33.7756,
        elevationM: 800,
        tempC: -1.8,
        relHumidityPct: 86,
        windSpeedKmh: 5,
        windDirDeg: 20
      },
      {
        stationId: "LTAL",
        icaoId: "LTAL",
        provinceCode: "TR-37" as const,
        name: "Kastamonu Uzunyazı Havalimanı (LTAL)",
        lat: 41.3142,
        lon: 33.7958,
        elevationM: 1073,
        tempC: -7.2,
        relHumidityPct: 90,
        windSpeedKmh: 22,
        windDirDeg: 15
      }
    ];

    const nightDrivers = {
      localHour: 3,
      month: 1,
      isNight: true,
      cloudCoverPct: 10,
      wind10mDirDeg: 20,
      wind10mSpeedKmh: 6
    };

    const centerSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_37,
      target: {
        lat: 41.371,
        lon: 33.7756,
        elevationM: 800
      },
      stations: kastamonuStations,
      drivers: nightDrivers
    });

    expect(centerSurface).not.toBeNull();
    expect(centerSurface!.tempC).toBeGreaterThan(-2.2);
    expect(centerSurface!.windSpeedKmh).not.toBeNull();
    expect(centerSurface!.windSpeedKmh!).toBeLessThan(8.0);

    const ltalCenterContrib = centerSurface!.contributions.find(
      (c) => c.stationId === "LTAL"
    );
    expect(ltalCenterContrib).toBeDefined();
    expect(ltalCenterContrib!.usedColdBasinUnbias).toBe(true);
    expect(ltalCenterContrib!.normalizedWeight).toBeLessThan(0.02);

    // Doğrudan Uzunyazı Havalimanı (1073 m) sorgulandığında ise LTAL yerel 1.0x ağırlıkla okunur
    const airportSurface = solveProvinceTopographicSurface({
      spec: SPEC_TR_37,
      target: {
        lat: 41.3142,
        lon: 33.7958,
        elevationM: 1073
      },
      stations: kastamonuStations,
      drivers: nightDrivers
    });
    expect(airportSurface).not.toBeNull();
    expect(airportSurface!.tempC).toBeLessThan(-6.5);
    const ltalLocalContrib = airportSurface!.contributions.find(
      (c) => c.stationId === "LTAL"
    );
    expect(ltalLocalContrib!.normalizedWeight).toBeGreaterThan(0.9);

    // Çankırı Acıçay (751m) ve Karabük V-Vadi (280m) kentsel gece UHI ofsetleri pozitif çalışır
    const cankiriCenterMeta = resolveProvinceTargetMetadata(SPEC_TR_18, {
      lat: 40.6082,
      lon: 33.6102,
      elevationM: 751
    });
    const cankiriUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_18,
      target: cankiriCenterMeta,
      drivers: { localHour: 2, month: 1, isNight: true, cloudCoverPct: 5, wind10mSpeedKmh: 4 },
      referenceUrbanFraction: 0.2,
      referenceStationColdPool: 0.88
    });
    expect(cankiriUhi.uhiNocturnalOffsetC).toBeGreaterThan(1.0);

    const karabukCenterMeta = resolveProvinceTargetMetadata(SPEC_TR_78, {
      lat: 41.1956,
      lon: 32.6227,
      elevationM: 280
    });
    const karabukUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_78,
      target: karabukCenterMeta,
      drivers: { localHour: 2, month: 1, isNight: true, cloudCoverPct: 5, wind10mSpeedKmh: 3 },
      referenceUrbanFraction: 0.22,
      referenceStationColdPool: 0.72
    });
    expect(karabukUhi.uhiNocturnalOffsetC).toBeGreaterThan(1.4);
  });

  it("7. (b) Küre Dağları DEK duvarı: İnebolu/Bozkurt/Abana/Cide/Çatalzeytin heavy_dek alırken Kastamonu Merkez, Tosya, Çankırı ve Karabük kesinlikle 'none' kalır", () => {
    // AUD-01 deniz/kara kilitleri
    const wb37 = SPEC_TR_37.waterBodies[0];
    expect(wb37.kind).toBe("open_sea");
    expect(wb37.effectiveFetchKm).toBeGreaterThanOrEqual(450);
    expect(wb37.dekWatchDeltaTC).toBeLessThanOrEqual(11.5);
    expect(wb37.useOpenMeteoMarineApi).toBe(true);
    expect(
      pointInProvincePolygon(wb37.sampleCoord.lat, wb37.sampleCoord.lon, "TR-37")
    ).toBe(false);
    expect(
      SPEC_TR_37.barrierCouplingMatrix.kure_black_sea_littoral
        .gokirmak_kastamonu_bowl
    ).toBeLessThanOrEqual(0.1);

    expect(SPEC_TR_18.waterBodies).toEqual([]);
    expect(SPEC_TR_78.waterBodies).toEqual([]);
    expect(SPEC_TR_18.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);
    expect(SPEC_TR_78.aridAndSevereDrivers.coastalWaterspoutSusceptibility).toBe(0);

    // Karadeniz DEK fırtınası: SST = +8.4°C, T850 = -9.6°C (ΔT = 18.0°C >= 13°C), Rüzgâr 345° 32 km/sa, T_sfc = -0.8°C
    const coastalDistrictNames = [
      "İnebolu",
      "Bozkurt",
      "Abana",
      "Cide",
      "Çatalzeytin",
      "Doğanyurt"
    ];
    for (const dName of coastalDistrictNames) {
      const [entry] = searchTrNationalCatalog(dName, { provinceHint: "TR-37", limit: 3 });
      expect(entry, `Missing coastal entry ${dName}`).toBeDefined();
      expect(entry.provinceCode).toBe("TR-37");

      const meta = resolveProvinceTargetMetadata(SPEC_TR_37, {
        lat: entry.lat,
        lon: entry.lon,
        elevationM: entry.elevationM
      });
      expect(meta.subBasinId).toBe("kure_black_sea_littoral");

      const dekSnow = evaluateSeaEffectSnow({
        lat: entry.lat,
        lon: entry.lon,
        elevationM: entry.elevationM,
        provinceCode: "TR-37",
        subBasinId: meta.subBasinId,
        waterBodies: SPEC_TR_37.waterBodies,
        liveWaterTempC: 8.4,
        temp850hPa: -9.6,
        surfaceTempC: -0.8,
        windSpeedKmh: 32,
        windDirDeg: 345,
        precipMmHr: 1.8,
        month: 1
      });
      expect(dekSnow.status, `${dName} DEK snow status`).toBe("heavy_dek");

      const wbRegime = evaluateProvinceWaterBodyRegime({
        spec: SPEC_TR_37,
        subBasinId: meta.subBasinId,
        month: 1,
        windDirDeg: 345,
        windSpeedKmh: 32,
        surfaceTempC: -0.8,
        temp850C: -9.6,
        precipMmHr: 1.8,
        liveWaterTempC: 8.4
      });
      expect(wbRegime.dekStatus, `${dName} waterBody dekStatus`).toBe("heavy_dek");

      const synRegime = resolveNationalSynopticRegime({
        spec: SPEC_TR_37,
        subBasinId: meta.subBasinId,
        waterBodyRegime: wbRegime
      });
      expect(synRegime.isSeaEffectConvective).toBe(true);
    }

    // Küre Dağları arkasındaki Kastamonu iç çanağı (Kastamonu Merkez, Tosya, Taşköprü, Seydiler, Devrekani): sıfır DEK sızıntısı!
    const inlandTr37Names = [
      "Kastamonu Merkez",
      "Tosya",
      "Taşköprü",
      "Seydiler",
      "Devrekani"
    ];
    for (const iName of inlandTr37Names) {
      const [entry] = searchTrNationalCatalog(iName, { provinceHint: "TR-37", limit: 3 });
      expect(entry, `Missing inland TR-37 entry ${iName}`).toBeDefined();
      expect(entry.provinceCode).toBe("TR-37");

      const meta = resolveProvinceTargetMetadata(SPEC_TR_37, {
        lat: entry.lat,
        lon: entry.lon,
        elevationM: entry.elevationM
      });
      expect(meta.subBasinId).toBe("gokirmak_kastamonu_bowl");

      const dekSnow = evaluateSeaEffectSnow({
        lat: entry.lat,
        lon: entry.lon,
        elevationM: entry.elevationM,
        provinceCode: "TR-37",
        subBasinId: meta.subBasinId,
        waterBodies: SPEC_TR_37.waterBodies,
        liveWaterTempC: 8.4,
        temp850hPa: -9.6,
        surfaceTempC: -2.5,
        windSpeedKmh: 28,
        windDirDeg: 345,
        precipMmHr: 0.6,
        month: 1
      });
      expect(dekSnow.status, `${iName} behind Küre must be 'none'`).toBe("none");

      const wbRegime = evaluateProvinceWaterBodyRegime({
        spec: SPEC_TR_37,
        subBasinId: meta.subBasinId,
        month: 1,
        windDirDeg: 345,
        windSpeedKmh: 28,
        surfaceTempC: -2.5,
        temp850C: -9.6,
        precipMmHr: 0.6,
        liveWaterTempC: 8.4
      });
      expect(wbRegime.dekStatus, `${iName} waterBody behind Küre must be 'none'`).toBe(
        "none"
      );
    }

    // Kara içi TR-18 Çankırı ve TR-78 Karabük: 360° tüm yönlerde sıfır sahte DEK!
    for (const [landSpec, queryName] of [
      [SPEC_TR_18, "Çankırı"],
      [SPEC_TR_18, "Ilgaz"],
      [SPEC_TR_78, "Karabük"],
      [SPEC_TR_78, "Safranbolu"],
      [SPEC_TR_78, "Yenice"]
    ] as const) {
      const [entry] = searchTrNationalCatalog(queryName, {
        provinceHint: landSpec.provinceCode,
        limit: 3
      });
      expect(entry).toBeDefined();
      const meta = resolveProvinceTargetMetadata(landSpec, {
        lat: entry.lat,
        lon: entry.lon,
        elevationM: entry.elevationM
      });

      for (let dir = 0; dir < 360; dir += 45) {
        const dekRes = evaluateSeaEffectSnow({
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM,
          provinceCode: landSpec.provinceCode,
          subBasinId: meta.subBasinId,
          waterBodies: landSpec.waterBodies,
          temp850hPa: -12.0,
          temp700hPa: -20.0,
          surfaceTempC: -1.5,
          windSpeedKmh: 30,
          windDirDeg: dir,
          precipMmHr: 1.2,
          month: 1
        });
        expect(dekRes.status).toBe("none");
      }

      const wbRes = evaluateProvinceWaterBodyRegime({
        spec: landSpec,
        subBasinId: meta.subBasinId,
        month: 1,
        windDirDeg: 330,
        windSpeedKmh: 30,
        surfaceTempC: -1.5,
        temp850C: -12.0,
        precipMmHr: 1.2
      });
      expect(wbRes.dekStatus).toBe("none");
    }
  });

  it("8. (c) 3 ildeki tüm 45 TR_NATIONAL_CATALOG kaydının alt-havza çözümlemesi, unhinted merkez kilidi ve MGM_STATION_DEM_BY_ISTNO %100 DEM/sahiplik uyumu doğrulanır", () => {
    // 1) Unhinted primaryCenter -> primaryCenter.subBasinId kilidi & curatedSubLocations ADM1 kilidi
    for (const spec of REG09_SPECS) {
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(
        unhintedCenter.subBasinId,
        `${spec.provinceCode} unhinted primaryCenter subBasinId`
      ).toBe(spec.primaryCenter.subBasinId);

      for (const cur of spec.curatedSubLocations) {
        const adm = resolveProvinceCode({ lat: cur.lat, lon: cur.lon });
        expect(adm.provinceCode, `${spec.provinceCode} curated ${cur.id}`).toBe(
          spec.provinceCode
        );
      }
    }

    // 2) 3 ildeki tüm TR_NATIONAL_CATALOG kayıtları (14 + 23 + 8 = 45 kayıt) beklenen alt-havzalara düşer
    const expectedSubBasinByProvinceAndName: Readonly<
      Record<string, Readonly<Record<string, string>>>
    > = {
      "TR-18": {
        Çankırı: "acicay_kizilirmak_salt_trough",
        "Çankırı Merkez": "acicay_kizilirmak_salt_trough",
        Kızılırmak: "acicay_kizilirmak_salt_trough",
        Atkaracalar: "cerkes_kursunlu_devrez_corridor",
        Bayramören: "cerkes_kursunlu_devrez_corridor",
        Ilgaz: "cerkes_kursunlu_devrez_corridor",
        Kurşunlu: "cerkes_kursunlu_devrez_corridor",
        Çerkeş: "cerkes_kursunlu_devrez_corridor",
        Eldivan: "orta_sabanozu_eldivan_plateau",
        Korgun: "orta_sabanozu_eldivan_plateau",
        Orta: "orta_sabanozu_eldivan_plateau",
        Şabanözü: "orta_sabanozu_eldivan_plateau",
        Yapraklı: "ilgaz_south_alpine_wall",
        "Yıldıztepe Kayak Merkezi": "ilgaz_south_alpine_wall"
      },
      "TR-37": {
        Abana: "kure_black_sea_littoral",
        Bozkurt: "kure_black_sea_littoral",
        Cide: "kure_black_sea_littoral",
        Doğanyurt: "kure_black_sea_littoral",
        Çatalzeytin: "kure_black_sea_littoral",
        İnebolu: "kure_black_sea_littoral",
        Ağlı: "kure_karst_highland_wall",
        Azdavay: "kure_karst_highland_wall",
        Küre: "kure_karst_highland_wall",
        Pınarbaşı: "kure_karst_highland_wall",
        Şenpazar: "kure_karst_highland_wall",
        Kastamonu: "gokirmak_kastamonu_bowl",
        "Kastamonu Merkez": "gokirmak_kastamonu_bowl",
        Araç: "gokirmak_kastamonu_bowl",
        Daday: "gokirmak_kastamonu_bowl",
        Devrekani: "gokirmak_kastamonu_bowl",
        Hanönü: "gokirmak_kastamonu_bowl",
        Seydiler: "gokirmak_kastamonu_bowl",
        Taşköprü: "gokirmak_kastamonu_bowl",
        Tosya: "gokirmak_kastamonu_bowl",
        İhsangazi: "gokirmak_kastamonu_bowl",
        "Ilgaz Zirve (Kayak Merkezi)": "ilgaz_north_alpine_ski",
        "Ilgaz Yurduntepe Kayak Merkezi": "ilgaz_north_alpine_ski"
      },
      "TR-78": {
        Karabük: "karabuk_arac_soganli_v_valley",
        "Karabük Merkez": "karabuk_arac_soganli_v_valley",
        Yenice: "yenice_filyos_forest_gorge",
        Safranbolu: "safranbolu_eflani_ovacik_plateau",
        Eskipazar: "safranbolu_eflani_ovacik_plateau",
        Eflani: "safranbolu_eflani_ovacik_plateau",
        Ovacık: "safranbolu_eflani_ovacik_plateau",
        "Keltepe Kayak Merkezi": "keltepe_ahmetusta_alpine"
      }
    };

    let totalCatalogVerified = 0;
    for (const spec of REG09_SPECS) {
      const catList = getTrCatalogByProvince(spec.provinceCode);
      const expectedMap = expectedSubBasinByProvinceAndName[spec.provinceCode];
      expect(catList.length).toBe(Object.keys(expectedMap).length);

      for (const entry of catList) {
        const adm = resolveProvinceCode({
          lat: entry.lat,
          lon: entry.lon,
          admin1: entry.provinceName,
          countryCode: "TR"
        });
        expect(adm.provinceCode, `${entry.id} ADM1`).toBe(spec.provinceCode);

        // searchTrNationalCatalog provinceHint doğrulaması
        const searchHits = searchTrNationalCatalog(entry.name, {
          provinceHint: spec.provinceCode,
          limit: 5
        });
        expect(searchHits.some((h) => h.id === entry.id)).toBe(true);

        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(
          resolved.subBasinId,
          `${spec.provinceCode} ${entry.name} subBasin resolution`
        ).toBe(expectedMap[entry.name]);

        // İstasyon override alt-havzası varsa katalog çözümlemesiyle birebir uyumlu olmalı
        if (entry.mgmSondurumIstNo !== undefined) {
          const ov = spec.stationOverrides[String(entry.mgmSondurumIstNo)];
          if (ov) {
            expect(
              resolved.subBasinId,
              `${spec.provinceCode} ${entry.name} vs stationOverride ${entry.mgmSondurumIstNo}`
            ).toBe(ov.subBasinId);
          }
        }
        totalCatalogVerified++;
      }
    }
    expect(totalCatalogVerified).toBe(45);

    // 3) Tüm sayısal stationOverrides (13 + 15 + 8 = 36) ve primaryCenter DEM değerleri MGM_STATION_DEM_BY_ISTNO ile %100 birebir eşleşir
    let numericOverrideCount = 0;
    for (const spec of REG09_SPECS) {
      const centerIstNo = spec.primaryCenter.mgmIstNo;
      expect(
        MGM_STATION_DEM_BY_ISTNO[centerIstNo],
        `${spec.provinceCode} primaryCenter ${centerIstNo} DEM`
      ).toBe(spec.primaryCenter.demVerifiedElevationM);
      expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[centerIstNo]).toBe(spec.provinceCode);

      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        if (typeof ov.stationId === "number" || /^\d+$/.test(key)) {
          const istNo = Number(ov.stationId);
          expect(Number.isInteger(istNo)).toBe(true);
          expect(
            MGM_STATION_DEM_BY_ISTNO[istNo],
            `${spec.provinceCode} stationOverride ${istNo} DEM mismatch vs MGM_STATION_DEM_BY_ISTNO`
          ).toBe(ov.demElevationM);
          expect(
            STATIC_MGM_ISTNO_OWNER_PROVINCE[istNo],
            `${spec.provinceCode} stationOverride ${istNo} owner mismatch`
          ).toBe(spec.provinceCode);
          numericOverrideCount++;
        } else {
          expect(spec.icaoWhitelist).toContain(String(ov.stationId));
        }
      }
    }
    expect(numericOverrideCount).toBe(36);
  });
});
