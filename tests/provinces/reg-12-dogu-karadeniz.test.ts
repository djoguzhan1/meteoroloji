import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchMetarNetworkHistory,
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince,
  resetMetarCacheForTests,
  TURKEY_ICAO_WHITELIST_BY_PROVINCE,
  type RawMetarRecord
} from "../../lib/metar-verify";
import {
  getTrCatalogByProvince,
  getTrCatalogEntryById,
  getTrProvinceCenterEntry,
  searchTrNationalCatalog
} from "../../lib/provinces/catalog-1102";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import { PROVINCE_CALIBRATION_TR_08 } from "../../lib/provinces/emos-weights/tr-08";
import { PROVINCE_CALIBRATION_TR_29 } from "../../lib/provinces/emos-weights/tr-29";
import { PROVINCE_CALIBRATION_TR_53 } from "../../lib/provinces/emos-weights/tr-53";
import { PROVINCE_CALIBRATION_TR_61 } from "../../lib/provinces/emos-weights/tr-61";
import {
  computeProvinceMicroclimateOffsetC,
  computeProvinceSeaMaritimityIndex,
  resolveProvinceTargetMetadata
} from "../../lib/provinces/engine/province-cressman";
import { computeSectorAlignmentCos } from "../../lib/provinces/engine/province-vertical-profile";
import { pointInProvincePolygon, resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  isCrossProvinceProxyMerkez,
  isMgmStationOwnedByProvince,
  MGM_STATION_DEM_BY_ISTNO
} from "../../lib/provinces/mgm-dem-repair";
import { runProvinceCustomColumnPhysicsHook } from "../../lib/provinces/national-synoptic-bridge";
import PROVINCE_SPEC_TR_08_DEFAULT, {
  evaluateArtvinCoastToCoruhContrast,
  PROVINCE_SPEC_TR_08,
  SPEC_TR_08,
  TR_08_BESPOKE_META
} from "../../lib/provinces/specs/tr-08";
import PROVINCE_SPEC_TR_29_DEFAULT, {
  evaluateGumushaneZiganaShadowTransect,
  PROVINCE_SPEC_TR_29,
  SPEC_TR_29,
  TR_29_BESPOKE_META
} from "../../lib/provinces/specs/tr-29";
import PROVINCE_SPEC_TR_53_DEFAULT, {
  evaluateRizeKackarExtremeRegime,
  PROVINCE_SPEC_TR_53,
  SPEC_TR_53,
  TR_53_BESPOKE_META
} from "../../lib/provinces/specs/tr-53";
import PROVINCE_SPEC_TR_61_DEFAULT, {
  evaluateTrabzonYorozAndFoehnResponse,
  PROVINCE_SPEC_TR_61,
  SPEC_TR_61,
  TR_61_BESPOKE_META
} from "../../lib/provinces/specs/tr-61";
import type {
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec
} from "../../lib/provinces/types";

const REG_12_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_08,
  PROVINCE_SPEC_TR_29,
  PROVINCE_SPEC_TR_53,
  PROVINCE_SPEC_TR_61
];

function makeColumnCtx(
  overrides: Partial<ProvinceCustomColumnPhysicsContext> &
    Pick<
      ProvinceCustomColumnPhysicsContext,
      "targetLat" | "targetLon" | "targetElevationM" | "subBasinId"
    >
): ProvinceCustomColumnPhysicsContext {
  return {
    isCoastal: false,
    localHour: 14,
    month: 1,
    isNight: false,
    temp2mC: 8.0,
    dewPoint2mC: 4.5,
    relHumidityPct: 78,
    wind10mSpeedKmh: 24,
    wind10mDirDeg: 340,
    wind850SpeedKmh: 46,
    wind850DirDeg: 340,
    temp850C: -2.0,
    temp700C: -11.0,
    cloudCoverPct: 88,
    precipMmHr: 4.5,
    seaOrLakeTempC: 10.5,
    hasSnowpack: false,
    ...overrides
  };
}

describe("Wave 3B/3C — REG-12 Doğu Karadeniz Dik Orografi, Fön & Çoruh Gölgesi (TR-08 Artvin, TR-29 Gümüşhane, TR-53 Rize, TR-61 Trabzon)", () => {
  afterEach(() => {
    resetMetarCacheForTests();
    vi.restoreAllMocks();
  });

  it("4 ilin tamamı ProvinceSpec, EMOS ağırlık paketleri, 1991-2020 klimatolojisi, 4-bant hipsometri ve poligon sınırlarıyla %100 uyumludur", () => {
    expect(PROVINCE_SPEC_TR_08_DEFAULT).toBe(PROVINCE_SPEC_TR_08);
    expect(PROVINCE_SPEC_TR_29_DEFAULT).toBe(PROVINCE_SPEC_TR_29);
    expect(PROVINCE_SPEC_TR_53_DEFAULT).toBe(PROVINCE_SPEC_TR_53);
    expect(PROVINCE_SPEC_TR_61_DEFAULT).toBe(PROVINCE_SPEC_TR_61);

    expect(SPEC_TR_08).toBe(PROVINCE_SPEC_TR_08);
    expect(SPEC_TR_29).toBe(PROVINCE_SPEC_TR_29);
    expect(SPEC_TR_53).toBe(PROVINCE_SPEC_TR_53);
    expect(SPEC_TR_61).toBe(PROVINCE_SPEC_TR_61);
    expect(TR_29_BESPOKE_META.wmoStationId).toBe("17088");
    expect(TR_61_BESPOKE_META.wmoStationId).toBe("17038");

    const emosWmoByCode: Record<string, string | null> = {
      "TR-08": PROVINCE_CALIBRATION_TR_08.wmoStationId,
      "TR-29": PROVINCE_CALIBRATION_TR_29.wmoStationId,
      "TR-53": PROVINCE_CALIBRATION_TR_53.wmoStationId,
      "TR-61": PROVINCE_CALIBRATION_TR_61.wmoStationId
    };

    for (const spec of REG_12_SPECS) {
      expect(spec.region).toBe("BLACK_SEA_EAST");
      expect(spec.climateRegion).toBe("KARADENIZ");
      expect(spec.calibrationTier).toBe("TIER_A_WMO");
      expect(spec.primaryCenter.wmoId).toBe(emosWmoByCode[spec.provinceCode]);
      expect(spec.stencil9Points).toHaveLength(9);
      expect(spec.icaoWhitelist).toEqual(getAllowedTurkeyIcaosForProvince(spec.provinceCode));

      const catCenter = getTrProvinceCenterEntry(spec.provinceCode);
      expect(catCenter).toBeDefined();
      expect(spec.primaryCenter.mgmMerkezId).toBe(catCenter!.mgmMerkezId);
      expect(spec.primaryCenter.mgmIstNo).toBe(catCenter!.mgmSondurumIstNo);
      expect(spec.primaryCenter.demVerifiedElevationM).toBe(catCenter!.elevationM);

      const clim = TR81_CLIMATOLOGY_1991_2020[spec.provinceCode];
      const hypso = TR81_HYPSOMETRIC_PROFILES[spec.provinceCode];
      expect(spec.primaryCenter.monthlyTmaxNormalsC).toEqual(clim.tmaxC);
      expect(spec.primaryCenter.monthlyTminNormalsC).toEqual(clim.tminC);
      expect(spec.verticalProfileSpec.maxPhysicalPeakM).toBe(hypso.maxPhysicalPeakM);
      expect(spec.verticalProfileSpec.snowElevationBands).toEqual(hypso.bands);

      // Merkez, alt-lokasyonlar ve tüm kara stencil noktaları yalnızca kendi iline çözünür (%0 komşu/yabancı sızıntı)
      const centerRes = resolveProvinceCode({
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon
      });
      expect(centerRes.provinceCode).toBe(spec.provinceCode);

      for (const sub of spec.curatedSubLocations) {
        const subRes = resolveProvinceCode({ lat: sub.lat, lon: sub.lon });
        expect(subRes.provinceCode).toBe(spec.provinceCode);
        const catSub = getTrCatalogEntryById(sub.id);
        if (catSub) {
          expect(catSub.provinceCode).toBe(spec.provinceCode);
        }
      }

      for (const stPt of spec.stencil9Points) {
        if (stPt.role !== "marine_upwind") {
          expect(pointInProvincePolygon(stPt.lat, stPt.lon, spec.provinceCode)).toBe(true);
          const stRes = resolveProvinceCode({ lat: stPt.lat, lon: stPt.lon });
          expect(stRes.provinceCode).toBe(spec.provinceCode);
        }
      }

      // Simetrik barrierCouplingMatrix ve [0, 1] kontrolü
      const basinIds = spec.subBasins.map((b) => b.id);
      for (const b1 of basinIds) {
        expect(spec.barrierCouplingMatrix[b1]?.[b1]).toBe(1.0);
        for (const b2 of basinIds) {
          const w12 = spec.barrierCouplingMatrix[b1]?.[b2];
          const w21 = spec.barrierCouplingMatrix[b2]?.[b1];
          expect(w12).toBeDefined();
          expect(w12).toBeGreaterThanOrEqual(0);
          expect(w12).toBeLessThanOrEqual(1);
          expect(w12).toBeCloseTo(w21 ?? -1, 6);
        }
      }
    }
  });

  it("TR-08 Artvin: Hopa–Arhavi (>2200 mm DEK+upslope) kıyı kuşağı ile Artvin Merkez (613m) ve Yusufeli (~600m mikro-Akdeniz kanyonu) arasında <=0.15 keskin bariyer duvarı kurar", () => {
    expect(PROVINCE_SPEC_TR_08.primaryCenter.wmoId).toBe("17045");
    expect(PROVINCE_SPEC_TR_08.primaryCenter.demVerifiedElevationM).toBe(613);
    expect(PROVINCE_SPEC_TR_08.icaoWhitelist).toEqual([]);
    expect(PROVINCE_SPEC_TR_08.waterBodies).toHaveLength(1);
    expect(PROVINCE_SPEC_TR_08.verticalProfileSpec.maxPhysicalPeakM).toBeGreaterThanOrEqual(3400);

    const coastCouplings =
      PROVINCE_SPEC_TR_08.barrierCouplingMatrix.hopa_arhavi_kemalpasa_coast;
    expect(coastCouplings.artvin_merkez_coruh_slope).toBeLessThanOrEqual(
      TR_08_BESPOKE_META.maxCoastToCoruhCoupling
    );
    expect(coastCouplings.yusufeli_inner_coruh_micro_med).toBeLessThanOrEqual(0.15);
    expect(coastCouplings.savsat_karcal_mersivan_alpine).toBeLessThanOrEqual(0.15);

    // Deniz kütlesi etkisi Hopa kıyısında ~0.98 iken Yusufeli derin kanyonunda ~0.02'ye düşer
    const seaWeights = PROVINCE_SPEC_TR_08.waterBodies[0].subBasinInfluenceWeights;
    expect(seaWeights.hopa_arhavi_kemalpasa_coast).toBeGreaterThan(0.95);
    expect(seaWeights.yusufeli_inner_coruh_micro_med).toBeLessThan(0.05);

    // 320° Karayel sisteminde Hopa kıyı duvarı vs Yusufeli Çoruh yağış gölgesi (>5x oran!)
    const contrast = evaluateArtvinCoastToCoruhContrast({
      synopticPrecipMmHr: 12.0,
      windFromDirDeg: 320,
      windSpeedMs: 11.0
    });
    expect(contrast.hopaCoastPrecipMmHr).toBeCloseTo(21.0, 3);
    expect(contrast.yusufeliCanyonPrecipMmHr).toBeCloseTo(4.08, 3);
    expect(contrast.artvinMerkezSlopePrecipMmHr).toBeLessThan(contrast.hopaCoastPrecipMmHr);
    expect(contrast.artvinMerkezSlopePrecipMmHr).toBeGreaterThan(contrast.yusufeliCanyonPrecipMmHr);
    expect(contrast.coastToYusufeliRatio).toBeGreaterThan(5.0);
  });

  it("TR-29 Gümüşhane: Zigana (2032m) & Soğanlı güney yağış gölgesinde Harşit vadisi (1216m) ve Kelkit–Şiran kuru ovasını Zigana Kayak (2050m) kar kuşağından ayırır", () => {
    expect(PROVINCE_SPEC_TR_29.primaryCenter.wmoId).toBe("17088");
    expect(PROVINCE_SPEC_TR_29.primaryCenter.demVerifiedElevationM).toBe(1216);
    expect(PROVINCE_SPEC_TR_29.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_29.icaoWhitelist).toEqual([]);

    const transect = evaluateGumushaneZiganaShadowTransect({
      upstreamPrecipMmHr: 8.0,
      temp850C: -1.0,
      windFromDirDeg: 350,
      windSpeedMs: 10.0
    });

    expect(transect.ziganaSnowPhase).toBe(true);
    expect(transect.ziganaSki2050mTempC).toBeLessThan(-3.5);
    expect(transect.harsitValley1216mTempC).toBeGreaterThan(2.0);
    expect(transect.ziganaSki2050mPrecipMmHr).toBeCloseTo(12.0, 3);
    expect(transect.harsitValley1216mPrecipMmHr).toBeCloseTo(3.52, 3);
    expect(transect.kelkitPlain1483mPrecipMmHr).toBeLessThan(transect.harsitValley1216mPrecipMmHr);
    expect(
      transect.ziganaSki2050mPrecipMmHr / transect.harsitValley1216mPrecipMmHr
    ).toBeGreaterThan(3.0);
  });

  it("TR-53 Rize: Kaçkar (3937m) duvarında Karayel/Yıldız (310°–30°) fiziksel tavanlı (1.85x) upslope + DEK yağışı, Ayder/Ovit kar fazı ve güneyli +8..+11°C fön patlamasını doğrular", () => {
    expect(PROVINCE_SPEC_TR_53.primaryCenter.wmoId).toBe("17040");
    expect(PROVINCE_SPEC_TR_53.verticalProfileSpec.maxPhysicalPeakM).toBe(3937);
    expect(PROVINCE_SPEC_TR_53.icaoWhitelist).toEqual(["LTFO"]);

    const kackarWall = PROVINCE_SPEC_TR_53.directionalBarriers[0];
    expect(kackarWall.upslopeSpec.windFromSectorDeg).toEqual({ fromDeg: 310, toDeg: 30 });
    expect(kackarWall.upslopeSpec.maxPrecipMultiplierCap).toBe(TR_53_BESPOKE_META.maxPrecipMultiplierCap);
    expect(kackarWall.upslopeSpec.maxPrecipMultiplierCap).toBeGreaterThanOrEqual(1.75);
    expect(kackarWall.upslopeSpec.maxPrecipMultiplierCap).toBeLessThanOrEqual(2.0);

    // 1) Kış Karayel/Yıldız (345°, 16 m/s) + Sıcak Karadeniz (SST=11.2°C, T850=-4.2°C -> ΔT=15.4°C DEK!)
    const dekDeluge = evaluateRizeKackarExtremeRegime({
      windFromDirDeg: 345,
      windSpeedMs: 16,
      basePrecipMmHr: 18.0,
      coastalBaseTempC: 5.2,
      temp850C: -4.2,
      sstC: 11.2
    });
    expect(dekDeluge.dekHeavyActive).toBe(true);
    expect(dekDeluge.foehnWarmingC).toBe(0);
    expect(dekDeluge.coastalPrecipMultiplier).toBe(1.85); // Aşırı hızda dahi 1.85 tavanını aşmaz!
    expect(dekDeluge.coastalAdjustedPrecipMmHr).toBeCloseTo(33.3, 3);
    expect(dekDeluge.ayder1350mSnowPhase).toBe(true);
    expect(dekDeluge.ovit2640mSnowPhase).toBe(true);

    // 2) Güneyli Kaçkar Fön Patlaması (180°, 14 m/s): +8..+11°C ani ısınma ve kuruma!
    const kackarFoehn = evaluateRizeKackarExtremeRegime({
      windFromDirDeg: 180,
      windSpeedMs: 14,
      basePrecipMmHr: 4.0,
      coastalBaseTempC: 12.0,
      temp850C: 8.5,
      sstC: 11.2
    });
    expect(kackarFoehn.foehnWarmingC).toBeGreaterThanOrEqual(8.0);
    expect(kackarFoehn.foehnWarmingC).toBeLessThanOrEqual(11.0);
    expect(kackarFoehn.coastalAdjustedTempC).toBeGreaterThan(20.0);
    expect(kackarFoehn.coastalPrecipMultiplier).toBeLessThan(0.35);
  });

  it("TR-61 Trabzon: Yoroz Burnu Karayel (270°–315°) mikro-gölgesini, Kuzey/Kuzeydoğu doğrudan denizel etkisini ve Değirmendere/Maçka fönünü eksiksiz ayrıştırır", () => {
    expect(PROVINCE_SPEC_TR_61.primaryCenter.wmoId).toBe("17038");
    expect(PROVINCE_SPEC_TR_61.icaoWhitelist).toEqual(["LTCG"]);

    // 1) Batılı/Karayel (295°): Trabzon Merkez (LTCG) Yoroz gölgesinde kalırken Beşikdüzü ve Of tam yağış alır
    const karayelCase = evaluateTrabzonYorozAndFoehnResponse({
      windFromDirDeg: 295,
      windSpeedMs: 12.0,
      basePrecipMmHr: 10.0,
      baseTempC: 9.0
    });
    expect(karayelCase.isYorozShadowActive).toBe(true);
    expect(karayelCase.trabzonMerkezPrecipMmHr).toBeCloseTo(6.6, 3);
    expect(karayelCase.besikduzuPrecipMmHr).toBeCloseTo(16.6, 3);
    expect(karayelCase.ofEastPrecipMmHr).toBeCloseTo(16.6, 3);
    expect(karayelCase.trabzonMerkezPrecipMmHr).toBeLessThan(
      0.5 * karayelCase.besikduzuPrecipMmHr
    );

    // 2) Kuzey/Kuzeydoğu Yıldız-Poyraz (15°): Yoroz gölgesi kalkar, Trabzon Merkez doğrudan denizel upslope alır!
    const poyrazCase = evaluateTrabzonYorozAndFoehnResponse({
      windFromDirDeg: 15,
      windSpeedMs: 11.0,
      basePrecipMmHr: 10.0,
      baseTempC: 7.5
    });
    expect(poyrazCase.isYorozShadowActive).toBe(false);
    expect(poyrazCase.trabzonMerkezPrecipMmHr).toBeCloseTo(14.8, 3);
    expect(poyrazCase.trabzonMerkezPrecipMmHr).toBeGreaterThan(2.0 * karayelCase.trabzonMerkezPrecipMmHr);

    // 3) Güneyli Değirmendere/Maçka Vadi Oluğu Fönü (185°, 13 m/s): +7..+9.2°C sıcak fön
    const degirmendereFoehn = evaluateTrabzonYorozAndFoehnResponse({
      windFromDirDeg: 185,
      windSpeedMs: 13.0,
      basePrecipMmHr: 2.0,
      baseTempC: 13.0
    });
    expect(degirmendereFoehn.trabzonFoehnWarmingC).toBeGreaterThan(7.5);
    expect(degirmendereFoehn.trabzonFoehnWarmingC).toBeLessThanOrEqual(9.2);
    expect(degirmendereFoehn.trabzonAdjustedTempC).toBeGreaterThan(20.5);
  });

  it("METAR & MGM Sınır Güvenlik Duvarı: Batum (UGSB), komşu LTFO/LTCG ve MGM çapraz-il vekil istasyonları (18559, 17775, 18223) %100 izole edilir", async () => {
    // 1) MGM çapraz-il vekil istasyon kilitleri (Trabzon/Şalpazarı 96107 -> 18559 TR-28; Rize/İyidere 95305 -> 17775 TR-61)
    expect(isCrossProvinceProxyMerkez(96107)).toBe(true);
    expect(isCrossProvinceProxyMerkez(95305)).toBe(true);
    expect(isMgmStationOwnedByProvince(18559, "TR-61")).toBe(false);
    expect(isMgmStationOwnedByProvince(18559, "TR-28")).toBe(true);
    expect(isMgmStationOwnedByProvince(17775, "TR-53")).toBe(false);
    expect(isMgmStationOwnedByProvince(17775, "TR-61")).toBe(true);
    expect(isMgmStationOwnedByProvince(18223, "TR-28")).toBe(false);
    expect(isMgmStationOwnedByProvince(18223, "TR-61")).toBe(true);

    // 2) Gürcistan (UGSB Batum, UGKO Kutaisi) ve komşu il ICAO sızıntı kontrolleri
    expect(isIcaoAllowedForProvince("UGSB", "TR-08")).toBe(false);
    expect(isIcaoAllowedForProvince("LTFO", "TR-08")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCG", "TR-29")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCD", "TR-29")).toBe(false);
    expect(isIcaoAllowedForProvince("LTFO", "TR-53")).toBe(true);
    expect(isIcaoAllowedForProvince("LTCG", "TR-53")).toBe(false);
    expect(isIcaoAllowedForProvince("UGSB", "TR-53")).toBe(false);
    expect(isIcaoAllowedForProvince("LTCG", "TR-61")).toBe(true);
    expect(isIcaoAllowedForProvince("LTFO", "TR-61")).toBe(false);

    const nowSec = Math.floor(Date.now() / 1000);
    const makeSeries = (
      icaoId: string,
      lat: number,
      lon: number,
      temp: number
    ): RawMetarRecord[] =>
      [0, 1, 2, 3].map((step) => ({
        icaoId,
        lat,
        lon,
        elev: 10,
        obsTime: nowSec - step * 3600,
        temp,
        dewp: temp - 2.0,
        wspd: 12,
        wdir: 330,
        altim: 1014,
        rawOb: `METAR ${icaoId}`
      }));

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      expect(url).not.toContain("bbox=");
      const payload: RawMetarRecord[] = [
        ...makeSeries("LTFO", 41.1777, 40.8993, 12.4),
        ...makeSeries("LTCG", 40.9951, 39.7897, 13.1),
        ...makeSeries("UGSB", 41.6103, 41.5997, 14.0),
        ...makeSeries("LTCB", 40.967, 38.0805, 13.5)
      ];
      return new Response(JSON.stringify(payload), { status: 200 });
    });

    // Artvin (Kemalpaşa/Hopa — Batum UGSB'ye 15 km!) ve Gümüşhane (Zigana — LTCG'ye 42 km!): 0 ağ çağrısı!
    const artvinMetars = await fetchMetarNetworkHistory(41.4065, 41.433, 4, 100, {
      provinceCode: "TR-08"
    });
    const gumushaneMetars = await fetchMetarNetworkHistory(40.6413, 39.4037, 4, 100, {
      provinceCode: "TR-29"
    });
    expect(artvinMetars).toEqual([]);
    expect(gumushaneMetars).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Rize (TR-53): Yalnız LTFO döner (UGSB ve LTCG bloklanır)
    const rizeMetars = await fetchMetarNetworkHistory(41.04, 40.5013, 4, 100, {
      provinceCode: "TR-53"
    });
    expect(rizeMetars.map((m) => m.station.icaoId)).toEqual(["LTFO"]);

    // Trabzon (TR-61): Yalnız LTCG döner (LTFO ve LTCB bloklanır)
    const trabzonMetars = await fetchMetarNetworkHistory(40.9985, 39.7649, 4, 100, {
      provinceCode: "TR-61"
    });
    expect(trabzonMetars.map((m) => m.station.icaoId)).toEqual(["LTCG"]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("Dalga 3C — SPEC_TR_XX.urbanHeatIsland, LTFO/LTCG meydan izolasyonu, MGM_STATION_DEM_BY_ISTNO eşitliği ve AUD-01 kilitleri %100 korunur", () => {
    expect(SPEC_TR_08.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.6,
      referenceUrbanFraction: 0.44,
      coldBasinAirportIcaos: []
    });
    expect(SPEC_TR_29.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 1.8,
      referenceUrbanFraction: 0.42,
      coldBasinAirportIcaos: []
    });
    expect(SPEC_TR_53.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.1,
      referenceUrbanFraction: 0.62,
      coldBasinAirportIcaos: ["LTFO"]
    });
    expect(SPEC_TR_61.urbanHeatIsland).toEqual({
      maxNocturnalUhiC: 2.5,
      referenceUrbanFraction: 0.72,
      coldBasinAirportIcaos: ["LTCG"]
    });

    // Pazar deniz dolgusu LTFO & Trabzon kıyı pisti LTCG merkez başlığı karantinası
    expect(SPEC_TR_53.stationOverrides.LTFO.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_53.stationOverrides.ICAO_LTFO.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_61.stationOverrides.LTCG.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_61.stationOverrides.ICAO_LTCG.excludeFromCenterHeadline).toBe(true);

    // Gece açık-sakin koşullarda LTFO referansına göre Rize kent merkezi pozitif UHI telafisi alır
    const rizeCenterTarget = resolveProvinceTargetMetadata(SPEC_TR_53, {
      lat: SPEC_TR_53.primaryCenter.lat,
      lon: SPEC_TR_53.primaryCenter.lon,
      elevationM: SPEC_TR_53.primaryCenter.demVerifiedElevationM
    });
    const rizeUhi = computeProvinceMicroclimateOffsetC({
      spec: SPEC_TR_53,
      target: rizeCenterTarget,
      drivers: {
        localHour: 2,
        month: 1,
        isNight: true,
        cloudCoverPct: 10,
        wind10mSpeedKmh: 4
      },
      referenceUrbanFraction: SPEC_TR_53.stationOverrides.LTFO.urbanFraction,
      referenceStationIcao: "LTFO"
    });
    expect(rizeUhi.uhiNocturnalOffsetC).toBeGreaterThan(0.8);

    // AUD-01 ve MGM_STATION_DEM_BY_ISTNO sayısal kilitleri
    for (const spec of REG_12_SPECS) {
      expect(typeof spec.customColumnPhysicsHook).toBe("function");
      expect(spec.urbanHeatIsland).toBeDefined();
      expect(spec.icaoWhitelist).toEqual(TURKEY_ICAO_WHITELIST_BY_PROVINCE[spec.provinceCode]);

      for (const icao of spec.urbanHeatIsland!.coldBasinAirportIcaos ?? []) {
        expect(spec.icaoWhitelist).toContain(icao);
      }

      // AUD01-DEFECT-01: unhinted primaryCenter -> primaryCenter.subBasinId
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenter.subBasinId).toBe(spec.primaryCenter.subBasinId);

      // Sayısal stationOverrides demElevationM === MGM_STATION_DEM_BY_ISTNO[istNo] ve öz-il mülkiyeti
      const subBasinSet = new Set(spec.subBasins.map((s) => s.id));
      for (const [key, ov] of Object.entries(spec.stationOverrides)) {
        expect(subBasinSet.has(ov.subBasinId)).toBe(true);
        if (/^\d+$/.test(key)) {
          const istNo = Number(key);
          expect(ov.stationId).toBe(istNo);
          expect(
            isMgmStationOwnedByProvince(istNo, spec.provinceCode),
            `${spec.provinceCode} leaks cross-province station ${istNo}`
          ).toBe(true);
          expect(
            ov.demElevationM,
            `${spec.provinceCode} station ${istNo} DEM mismatch`
          ).toBe(MGM_STATION_DEM_BY_ISTNO[istNo]);
        }
      }

      // AUD01-DEFECT-03: sıfır kendi-kendini gölgeleyen rüzgâr-üstü bariyer
      for (const rule of spec.directionalBarriers) {
        if (!rule.upslopeSpec.enabled || !rule.rainShadowSpec) continue;
        for (let deg = 0; deg < 360; deg += 5) {
          const uIn = computeSectorAlignmentCos(
            deg,
            rule.upslopeSpec.windFromSectorDeg.fromDeg,
            rule.upslopeSpec.windFromSectorDeg.toDeg
          ).inside;
          const rsIn = computeSectorAlignmentCos(
            deg,
            rule.rainShadowSpec.shadowedWindFromSectorDeg.fromDeg,
            rule.rainShadowSpec.shadowedWindFromSectorDeg.toDeg
          ).inside;
          expect(uIn && rsIn, `${spec.provinceCode}:${rule.id} self-shadows at ${deg}°`).toBe(false);
        }
      }
    }

    // AUD01-DEFECT-05: TR-08, TR-53, TR-61 open_sea Karadeniz; TR-29 kara içi sıfır deniz kütlesi
    for (const coastalSpec of [SPEC_TR_08, SPEC_TR_53, SPEC_TR_61]) {
      expect(coastalSpec.waterBodies).toHaveLength(1);
      expect(coastalSpec.waterBodies[0].kind).toBe("open_sea");
      expect(coastalSpec.waterBodies[0].effectiveFetchKm).toBeGreaterThanOrEqual(350);
      expect(
        pointInProvincePolygon(
          coastalSpec.waterBodies[0].sampleCoord.lat,
          coastalSpec.waterBodies[0].sampleCoord.lon,
          coastalSpec.provinceCode
        )
      ).toBe(false);
    }
    expect(SPEC_TR_29.waterBodies).toEqual([]);
    expect(
      computeProvinceSeaMaritimityIndex(SPEC_TR_29, {
        lat: SPEC_TR_29.primaryCenter.lat,
        lon: SPEC_TR_29.primaryCenter.lon,
        elevationM: SPEC_TR_29.primaryCenter.demVerifiedElevationM
      })
    ).toBe(0);
    expect(SPEC_TR_53.verticalProfileSpec.maxPhysicalPeakM).toBeGreaterThanOrEqual(3900);
    expect(SPEC_TR_53.directionalBarriers[0].foehnSpec.maxWarmingCapC).toBeGreaterThanOrEqual(9.5);
  });

  it("Dalga 3C — runProvinceCustomColumnPhysicsHook canlı sayısal doğrulaması (TR-08 Artvin, TR-29 Gümüşhane, TR-53 Rize, TR-61 Trabzon)", () => {
    // =========================================================================
    // 1) TR-53 RİZE: Kuzeyli (300°–55°) Kaçkar hiper-yakınsama vs Güneyli (150°–235°) Föhn
    // =========================================================================
    const rizeCoastNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_53,
      makeColumnCtx({
        targetLat: 41.04,
        targetLon: 40.5013,
        targetElevationM: 4,
        subBasinId: "rize_cayeli_pazar_ardesen_coast",
        isCoastal: true,
        wind850DirDeg: 340,
        wind850SpeedKmh: 52,
        wind10mDirDeg: 335,
        wind10mSpeedKmh: 28,
        temp850C: -4.2,
        seaOrLakeTempC: 10.8
      })
    );
    expect(rizeCoastNorth.hookApplied).toBe(true);
    expect(rizeCoastNorth.precipMultiplier).toBeGreaterThanOrEqual(1.25);
    expect(rizeCoastNorth.precipMultiplier).toBeLessThanOrEqual(1.95);
    expect(rizeCoastNorth.regimeTag).toBe("RIZE_KACKAR_DEK_DELUGE");

    const rizeAyderNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_53,
      makeColumnCtx({
        targetLat: 40.9518,
        targetLon: 41.1103,
        targetElevationM: 1354,
        subBasinId: "ikizdere_firtina_ayder_valleys",
        isCoastal: false,
        wind850DirDeg: 20,
        wind850SpeedKmh: 44,
        wind10mDirDeg: 15,
        wind10mSpeedKmh: 22,
        temp850C: -2.5
      })
    );
    const rizeOvitNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_53,
      makeColumnCtx({
        targetLat: 40.6244,
        targetLon: 40.7812,
        targetElevationM: 2640,
        subBasinId: "ovit_kackar_avalanche_alpine",
        isCoastal: false,
        wind850DirDeg: 350,
        wind850SpeedKmh: 54,
        wind10mDirDeg: 345,
        wind10mSpeedKmh: 30,
        temp850C: -3.5
      })
    );
    expect(rizeAyderNorth.precipMultiplier).toBeGreaterThanOrEqual(1.25);
    expect(rizeAyderNorth.precipMultiplier).toBeLessThanOrEqual(1.95);
    expect(rizeAyderNorth.tempDeltaC).toBeLessThan(-0.5);
    expect(rizeAyderNorth.snowLineDeltaM).toBeLessThanOrEqual(-120);
    expect(rizeAyderNorth.snowLineDeltaM).toBeGreaterThanOrEqual(-320);

    expect(rizeOvitNorth.precipMultiplier).toBeGreaterThanOrEqual(1.25);
    expect(rizeOvitNorth.precipMultiplier).toBeLessThanOrEqual(1.95);
    expect(rizeOvitNorth.snowLineDeltaM).toBeLessThanOrEqual(-120);
    expect(rizeOvitNorth.snowLineDeltaM).toBeGreaterThanOrEqual(-320);
    expect(rizeOvitNorth.snowLineDeltaM).toBeLessThan(rizeAyderNorth.snowLineDeltaM);

    const rizeSouthFoehn = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_53,
      makeColumnCtx({
        targetLat: 41.0603,
        targetLon: 40.7417,
        targetElevationM: 25,
        subBasinId: "rize_cayeli_pazar_ardesen_coast",
        isCoastal: true,
        wind850DirDeg: 185,
        wind850SpeedKmh: 50,
        wind10mDirDeg: 180,
        wind10mSpeedKmh: 28,
        temp2mC: 12.0,
        relHumidityPct: 68
      })
    );
    expect(rizeSouthFoehn.hookApplied).toBe(true);
    expect(rizeSouthFoehn.regimeTag).toBe("RIZE_KACKAR_LEE_FOEHN");
    expect(rizeSouthFoehn.tempDeltaC).toBeGreaterThanOrEqual(2.0);
    expect(rizeSouthFoehn.tempDeltaC).toBeLessThanOrEqual(6.0);
    expect(rizeSouthFoehn.rhDeltaPct).toBeLessThanOrEqual(-15);
    expect(rizeSouthFoehn.rhDeltaPct).toBeGreaterThanOrEqual(-35);
    expect(rizeSouthFoehn.precipMultiplier).toBeGreaterThanOrEqual(0.3);
    expect(rizeSouthFoehn.precipMultiplier).toBeLessThanOrEqual(0.55);

    // =========================================================================
    // 2) TR-08 ARTVİN: Hopa–Arhavi hiper-orografik vs Merkez (613m) vs Yusufeli kanyon gölgesi vs Şavşat alpin
    // =========================================================================
    const hopaNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_08,
      makeColumnCtx({
        targetLat: 41.4038,
        targetLon: 41.4298,
        targetElevationM: 18,
        subBasinId: "hopa_arhavi_kemalpasa_coast",
        isCoastal: true,
        wind850DirDeg: 325,
        wind850SpeedKmh: 48,
        wind10mDirDeg: 320,
        wind10mSpeedKmh: 26,
        temp850C: -4.0,
        seaOrLakeTempC: 10.6
      })
    );
    const artvinMerkezNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_08,
      makeColumnCtx({
        targetLat: 41.1752,
        targetLon: 41.8187,
        targetElevationM: 613,
        subBasinId: "artvin_merkez_coruh_slope",
        isCoastal: false,
        wind850DirDeg: 325,
        wind850SpeedKmh: 48,
        wind10mDirDeg: 320,
        wind10mSpeedKmh: 20
      })
    );
    const yusufeliNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_08,
      makeColumnCtx({
        targetLat: 40.7994,
        targetLon: 41.5193,
        targetElevationM: 605,
        subBasinId: "yusufeli_inner_coruh_micro_med",
        isCoastal: false,
        wind850DirDeg: 325,
        wind850SpeedKmh: 48,
        wind10mDirDeg: 320,
        wind10mSpeedKmh: 18
      })
    );
    const savsatAlpineNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_08,
      makeColumnCtx({
        targetLat: 41.1514,
        targetLon: 41.767,
        targetElevationM: 1648,
        subBasinId: "savsat_karcal_mersivan_alpine",
        isCoastal: false,
        wind850DirDeg: 330,
        wind850SpeedKmh: 48,
        wind10mDirDeg: 325,
        wind10mSpeedKmh: 22
      })
    );
    expect(hopaNorth.precipMultiplier).toBeGreaterThanOrEqual(1.25);
    expect(hopaNorth.precipMultiplier).toBeLessThanOrEqual(1.85);
    expect(yusufeliNorth.precipMultiplier).toBeGreaterThanOrEqual(0.35);
    expect(yusufeliNorth.precipMultiplier).toBeLessThanOrEqual(0.6);
    expect(yusufeliNorth.tempDeltaC).toBeGreaterThan(1.2);
    expect(yusufeliNorth.rhDeltaPct).toBeLessThan(-10);
    expect(hopaNorth.precipMultiplier).toBeGreaterThan(artvinMerkezNorth.precipMultiplier);
    expect(artvinMerkezNorth.precipMultiplier).toBeGreaterThan(yusufeliNorth.precipMultiplier);
    expect(savsatAlpineNorth.snowLineDeltaM).toBeLessThanOrEqual(-150);

    // =========================================================================
    // 3) TR-29 GÜMÜŞHANE: Harşit yağış gölgesi (<0.72), Zigana 2050m tipi & Kelkit don platosu
    // =========================================================================
    const harsitNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_29,
      makeColumnCtx({
        targetLat: 40.4598,
        targetLon: 39.4653,
        targetElevationM: 1216,
        subBasinId: "gumushane_harsit_orchard_valley",
        wind850DirDeg: 350,
        wind850SpeedKmh: 42,
        wind10mDirDeg: 345,
        wind10mSpeedKmh: 20
      })
    );
    const torulNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_29,
      makeColumnCtx({
        targetLat: 40.5686,
        targetLon: 39.2989,
        targetElevationM: 1009,
        subBasinId: "kurtun_torul_lower_harsit",
        wind850DirDeg: 350,
        wind850SpeedKmh: 42,
        wind10mDirDeg: 345,
        wind10mSpeedKmh: 20
      })
    );
    const ziganaNorth = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_29,
      makeColumnCtx({
        targetLat: 40.6413,
        targetLon: 39.4037,
        targetElevationM: 2050,
        subBasinId: "zigana_soganli_abdalmusa_alpine",
        wind850DirDeg: 350,
        wind850SpeedKmh: 46,
        wind10mDirDeg: 350,
        wind10mSpeedKmh: 28
      })
    );
    const harsitSouthChannel = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_29,
      makeColumnCtx({
        targetLat: 40.5686,
        targetLon: 39.2989,
        targetElevationM: 1009,
        subBasinId: "kurtun_torul_lower_harsit",
        wind850DirDeg: 185,
        wind850SpeedKmh: 44,
        wind10mDirDeg: 180,
        wind10mSpeedKmh: 24
      })
    );
    const kelkitNightFrost = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_29,
      makeColumnCtx({
        targetLat: 40.1506,
        targetLon: 39.4361,
        targetElevationM: 1483,
        subBasinId: "kelkit_siran_kose_dry_plateau",
        localHour: 4,
        isNight: true,
        cloudCoverPct: 8,
        wind10mSpeedKmh: 4,
        wind850SpeedKmh: 10,
        wind850DirDeg: 90,
        wind10mDirDeg: 90,
        precipMmHr: 0,
        hasSnowpack: true
      })
    );
    expect(harsitNorth.precipMultiplier).toBeLessThan(0.72);
    expect(torulNorth.precipMultiplier).toBeLessThan(0.72);
    expect(ziganaNorth.precipMultiplier).toBeGreaterThanOrEqual(1.22);
    expect(ziganaNorth.snowLineDeltaM).toBeLessThanOrEqual(-160);
    expect(harsitSouthChannel.windSpeedMultiplier).toBeGreaterThanOrEqual(1.16);
    expect(harsitSouthChannel.windGustMultiplier).toBeGreaterThanOrEqual(1.24);
    expect(kelkitNightFrost.tempDeltaC).toBeLessThan(-3.5);
    expect(kelkitNightFrost.regimeTag).toBe("GUMUSHANE_KELKIT_KOSE_FROST_PLATEAU");

    // =========================================================================
    // 4) TR-61 TRABZON: Yoroz gölgesi vs Of/Sürmene doğu yakınsaması, Zigana Föhnü & İç vadi kar sınırı
    // =========================================================================
    const akcaabatKarayel = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_61,
      makeColumnCtx({
        targetLat: 41.0192,
        targetLon: 39.5694,
        targetElevationM: 14,
        subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
        isCoastal: true,
        wind850DirDeg: 295,
        wind850SpeedKmh: 46,
        wind10mDirDeg: 295,
        wind10mSpeedKmh: 24
      })
    );
    const ofSurmeneKarayel = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_61,
      makeColumnCtx({
        targetLat: 40.9469,
        targetLon: 40.2703,
        targetElevationM: 12,
        subBasinId: "surmene_of_hayrat_east_coast",
        isCoastal: true,
        wind850DirDeg: 295,
        wind850SpeedKmh: 46,
        wind10mDirDeg: 295,
        wind10mSpeedKmh: 24
      })
    );
    const caykaraUzungolSnow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_61,
      makeColumnCtx({
        targetLat: 40.6195,
        targetLon: 40.2925,
        targetElevationM: 1090,
        subBasinId: "uzungol_zigana_haldizen_alpine",
        isCoastal: false,
        wind850DirDeg: 10,
        wind850SpeedKmh: 46,
        wind10mDirDeg: 10,
        wind10mSpeedKmh: 22
      })
    );
    const trabzonZiganaFoehn = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_61,
      makeColumnCtx({
        targetLat: 40.9985,
        targetLon: 39.7649,
        targetElevationM: 39,
        subBasinId: "yoroz_lee_akcaabat_ortahisar_bay",
        isCoastal: true,
        wind850DirDeg: 185,
        wind850SpeedKmh: 48,
        wind10mDirDeg: 185,
        wind10mSpeedKmh: 26
      })
    );
    expect(akcaabatKarayel.precipMultiplier).toBeLessThan(0.75);
    expect(akcaabatKarayel.regimeTag).toBe("TRABZON_YOROZ_KARAYEL_LEE_SHADOW");
    expect(ofSurmeneKarayel.precipMultiplier).toBeGreaterThanOrEqual(1.28);
    expect(ofSurmeneKarayel.precipMultiplier).toBeGreaterThan(2.0 * akcaabatKarayel.precipMultiplier);
    expect(caykaraUzungolSnow.snowLineDeltaM).toBeLessThanOrEqual(-150);
    expect(caykaraUzungolSnow.tempDeltaC).toBeLessThan(-0.6);
    expect(trabzonZiganaFoehn.tempDeltaC).toBeGreaterThan(2.5);
    expect(trabzonZiganaFoehn.rhDeltaPct).toBeLessThan(-15);
    expect(trabzonZiganaFoehn.precipMultiplier).toBeLessThanOrEqual(0.55);
    expect(trabzonZiganaFoehn.regimeTag).toBe("TRABZON_ZIGANA_DEGIRMENDERE_LEE_FOEHN");
  });

  it("Dalga 3C — Onarılmış TR_NATIONAL_CATALOG kayıtlarının tamamı (İyidere, Derepazarı, Çamlıhemşin, Ovit, Kaçkar, Araklı, Düzköy, Çaykara, Hopa, Yusufeli, Torul, Kelkit, Zigana dahil) doğru alt-havzaya düşer", () => {
    const specByCode: Record<string, ProvinceSpec> = {
      "TR-08": SPEC_TR_08,
      "TR-29": SPEC_TR_29,
      "TR-53": SPEC_TR_53,
      "TR-61": SPEC_TR_61
    };

    const expectedSubBasinByProvinceAndQuery: Record<string, Record<string, string>> = {
      "TR-08": {
        Artvin: "artvin_merkez_coruh_slope",
        Hopa: "hopa_arhavi_kemalpasa_coast",
        Arhavi: "hopa_arhavi_kemalpasa_coast",
        Kemalpaşa: "hopa_arhavi_kemalpasa_coast",
        Borçka: "borcka_murgul_lower_coruh_gate",
        Murgul: "borcka_murgul_lower_coruh_gate",
        Ardanuç: "artvin_merkez_coruh_slope",
        Yusufeli: "yusufeli_inner_coruh_micro_med",
        Şavşat: "savsat_karcal_mersivan_alpine",
        "Atabarı Kayak": "savsat_karcal_mersivan_alpine"
      },
      "TR-29": {
        Gümüşhane: "gumushane_harsit_orchard_valley",
        Torul: "kurtun_torul_lower_harsit",
        Kürtün: "kurtun_torul_lower_harsit",
        Kelkit: "kelkit_siran_kose_dry_plateau",
        Şiran: "kelkit_siran_kose_dry_plateau",
        Köse: "kelkit_siran_kose_dry_plateau",
        Zigana: "zigana_soganli_abdalmusa_alpine",
        Süleymaniye: "zigana_soganli_abdalmusa_alpine"
      },
      "TR-53": {
        Rize: "rize_cayeli_pazar_ardesen_coast",
        İyidere: "rize_cayeli_pazar_ardesen_coast",
        Derepazarı: "rize_cayeli_pazar_ardesen_coast",
        Çayeli: "rize_cayeli_pazar_ardesen_coast",
        Pazar: "rize_cayeli_pazar_ardesen_coast",
        Ardeşen: "rize_cayeli_pazar_ardesen_coast",
        Fındıklı: "rize_cayeli_pazar_ardesen_coast",
        Güneysu: "guneysu_kalkandere_hemsin_foothill",
        Kalkandere: "guneysu_kalkandere_hemsin_foothill",
        Hemşin: "guneysu_kalkandere_hemsin_foothill",
        Çamlıhemşin: "ikizdere_firtina_ayder_valleys",
        İkizdere: "ikizdere_firtina_ayder_valleys",
        Ayder: "ikizdere_firtina_ayder_valleys",
        Ovit: "ovit_kackar_avalanche_alpine",
        Kaçkar: "ovit_kackar_avalanche_alpine"
      },
      "TR-61": {
        Trabzon: "yoroz_lee_akcaabat_ortahisar_bay",
        Ortahisar: "yoroz_lee_akcaabat_ortahisar_bay",
        Akçaabat: "yoroz_lee_akcaabat_ortahisar_bay",
        Yomra: "yoroz_lee_akcaabat_ortahisar_bay",
        Arsin: "yoroz_lee_akcaabat_ortahisar_bay",
        Beşikdüzü: "besikduzu_vakfikebir_west_yoroz",
        Vakfıkebir: "besikduzu_vakfikebir_west_yoroz",
        Çarşıbaşı: "besikduzu_vakfikebir_west_yoroz",
        Araklı: "surmene_of_hayrat_east_coast",
        Sürmene: "surmene_of_hayrat_east_coast",
        Of: "surmene_of_hayrat_east_coast",
        Hayrat: "surmene_of_hayrat_east_coast",
        Maçka: "macka_duzkoy_tonya_mid_valleys",
        Düzköy: "macka_duzkoy_tonya_mid_valleys",
        Tonya: "macka_duzkoy_tonya_mid_valleys",
        Şalpazarı: "macka_duzkoy_tonya_mid_valleys",
        Köprübaşı: "macka_duzkoy_tonya_mid_valleys",
        Dernekpazarı: "macka_duzkoy_tonya_mid_valleys",
        Çaykara: "macka_duzkoy_tonya_mid_valleys"
      }
    };

    // İyidere tek başına arandığında da TR-53 Rize'ye ait çözünür
    const iyidereDirect = searchTrNationalCatalog("İyidere", { limit: 3 });
    expect(iyidereDirect[0]?.provinceCode).toBe("TR-53");

    for (const [provCode, queryMap] of Object.entries(expectedSubBasinByProvinceAndQuery)) {
      const spec = specByCode[provCode];
      expect(spec).toBeDefined();

      // İl genelindeki TÜM katalog girdileri kendi il sınırlarında ve geçerli bir alt-havzada çözünür
      const allProvEntries = getTrCatalogByProvince(spec.provinceCode);
      expect(allProvEntries.length).toBeGreaterThanOrEqual(8);
      for (const item of allProvEntries) {
        expect(item.provinceCode).toBe(spec.provinceCode);
        const geo = resolveProvinceCode({
          lat: item.lat,
          lon: item.lon,
          admin1: spec.nameTr,
          countryCode: "TR"
        });
        expect(geo.provinceCode).toBe(spec.provinceCode);
      }

      for (const [query, expectedSubBasinId] of Object.entries(queryMap)) {
        const hits = searchTrNationalCatalog(query, {
          provinceHint: spec.provinceCode,
          limit: 5
        });
        const hit = hits.find((h) => h.provinceCode === spec.provinceCode);
        expect(hit, `Catalog entry missing for ${provCode} "${query}"`).toBeDefined();

        const resolved = resolveProvinceTargetMetadata(spec, {
          lat: hit!.lat,
          lon: hit!.lon,
          elevationM: hit!.elevationM
        });
        expect(
          resolved.subBasinId,
          `${provCode} "${hit!.name}" (${hit!.lat}, ${hit!.lon}, ${hit!.elevationM}m) -> ${resolved.subBasinId}`
        ).toBe(expectedSubBasinId);
      }
    }

    // Uzungöl (1090m curatedSubLocation / Haldizen) alpin-yüksek kar kuşağına düşer
    const uzungolMeta = resolveProvinceTargetMetadata(SPEC_TR_61, {
      lat: 40.6195,
      lon: 40.2925,
      elevationM: 1090
    });
    expect(uzungolMeta.subBasinId).toBe("uzungol_zigana_haldizen_alpine");
  });
});
