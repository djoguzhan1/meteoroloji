import { afterEach, describe, expect, it, vi } from "vitest";
import { trainKalmanMos, type ProvinceScopedLedgerStationPoint } from "../../lib/kalman-mos";
import {
  fetchMetarNetworkHistory,
  getAllowedTurkeyIcaosForProvince,
  isIcaoAllowedForProvince,
  resetMetarCacheForTests,
  type MetarNetworkStation,
  type RawMetarRecord
} from "../../lib/metar-verify";
import {
  getTrCatalogEntryById,
  getTrProvinceCenterEntry,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { TR81_CLIMATOLOGY_1991_2020 } from "../../lib/provinces/climatology-1991-2020";
import {
  applyDirectionalBarrierRules,
  resolveProvinceTargetMetadata,
  solveProvinceTopographicSurface
} from "../../lib/provinces/engine/province-cressman";
import { pointInProvincePolygon, resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import { TR81_HYPSOMETRIC_PROFILES } from "../../lib/provinces/hypsometric-bands-tr81";
import {
  MGM_STATION_DEM_BY_ISTNO,
  STATIC_MGM_ISTNO_OWNER_PROVINCE
} from "../../lib/provinces/mgm-dem-repair";
import {
  resolveNationalSynopticRegime,
  runProvinceCustomColumnPhysicsHook
} from "../../lib/provinces/national-synoptic-bridge";
import PROVINCE_SPEC_TR_09_DEFAULT, {
  evaluateAydinGrabenSummerProfile,
  PROVINCE_SPEC_TR_09,
  SPEC_TR_09,
  TR_09_BESPOKE_META
} from "../../lib/provinces/specs/tr-09";
import PROVINCE_SPEC_TR_20_DEFAULT, {
  evaluateDenizliVerticalTransect,
  PROVINCE_SPEC_TR_20,
  SPEC_TR_20,
  TR_20_BESPOKE_META,
  TR_20_BESPOKE_MODIFIERS
} from "../../lib/provinces/specs/tr-20";
import PROVINCE_SPEC_TR_48_DEFAULT, {
  evaluateMuglaOrographicCycloneResponse,
  PROVINCE_SPEC_TR_48,
  SPEC_TR_48,
  TR_48_BESPOKE_META
} from "../../lib/provinces/specs/tr-48";
import PROVINCE_SPEC_TR_64_DEFAULT, {
  evaluateUsakThresholdSnowTransition,
  PROVINCE_SPEC_TR_64,
  SPEC_TR_64,
  TR_64_BESPOKE_META
} from "../../lib/provinces/specs/tr-64";
import type {
  ProvinceCustomColumnPhysicsContext,
  ProvinceSpec,
  TrProvinceCode
} from "../../lib/provinces/types";
import { evaluateSeaEffectSnow } from "../../lib/snow-and-lightning-engine";

const REG_04_SPECS: readonly ProvinceSpec[] = [
  PROVINCE_SPEC_TR_09,
  PROVINCE_SPEC_TR_20,
  PROVINCE_SPEC_TR_48,
  PROVINCE_SPEC_TR_64
];

const SPEC_BY_CODE: Readonly<Record<"TR-09" | "TR-20" | "TR-48" | "TR-64", ProvinceSpec>> = {
  "TR-09": SPEC_TR_09,
  "TR-20": SPEC_TR_20,
  "TR-48": SPEC_TR_48,
  "TR-64": SPEC_TR_64
};

function makeHookCtx(
  overrides: Partial<ProvinceCustomColumnPhysicsContext> & {
    targetLat: number;
    targetLon: number;
    targetElevationM: number;
    subBasinId: string;
  }
): ProvinceCustomColumnPhysicsContext {
  const {
    targetLat,
    targetLon,
    targetElevationM,
    subBasinId,
    ...rest
  } = overrides;
  return {
    targetLat,
    targetLon,
    targetElevationM,
    subBasinId,
    isCoastal: false,
    localHour: 14,
    month: 7,
    isNight: false,
    temp2mC: 24,
    dewPoint2mC: 12,
    relHumidityPct: 48,
    wind10mSpeedKmh: 16,
    wind10mDirDeg: 240,
    wind850SpeedKmh: 28,
    wind850DirDeg: 240,
    temp850C: 14,
    temp700C: 4,
    cloudCoverPct: 20,
    precipMmHr: 0,
    seaOrLakeTempC: null,
    hasSnowpack: false,
    ...rest
  };
}

describe("Wave 3A — REG-04 Güney Kıyı Ege & İç Ege Eşikleri (TR-09 Aydın, TR-20 Denizli, TR-48 Muğla, TR-64 Uşak)", () => {
  afterEach(() => {
    resetMetarCacheForTests();
    vi.restoreAllMocks();
  });

  it("4 ilin tamamı ProvinceSpec şemasını, 1991-2020 klimatolojisini, 4-bant hipsometriyi ve mülki poligon sınırlarını %100 sağlar", () => {
    expect(PROVINCE_SPEC_TR_09_DEFAULT).toBe(PROVINCE_SPEC_TR_09);
    expect(PROVINCE_SPEC_TR_20_DEFAULT).toBe(PROVINCE_SPEC_TR_20);
    expect(PROVINCE_SPEC_TR_48_DEFAULT).toBe(PROVINCE_SPEC_TR_48);
    expect(PROVINCE_SPEC_TR_64_DEFAULT).toBe(PROVINCE_SPEC_TR_64);
    expect(SPEC_TR_09).toBe(PROVINCE_SPEC_TR_09);
    expect(SPEC_TR_20).toBe(PROVINCE_SPEC_TR_20);
    expect(SPEC_TR_48).toBe(PROVINCE_SPEC_TR_48);
    expect(SPEC_TR_64).toBe(PROVINCE_SPEC_TR_64);

    const expectedWmoByCode: Record<string, string> = {
      "TR-09": "17234",
      "TR-20": "17237",
      "TR-48": "17292",
      "TR-64": "17188"
    };

    for (const spec of REG_04_SPECS) {
      expect(spec.region).toBe("AEGEAN");
      expect(spec.climateRegion).toBe("EGE");
      expect(spec.calibrationTier).toBe("TIER_A_WMO");
      expect(spec.primaryCenter.wmoId).toBe(expectedWmoByCode[spec.provinceCode]);
      expect(spec.stencil9Points).toHaveLength(9);
      expect(typeof spec.customColumnPhysicsHook).toBe("function");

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

      // AUD-01 unhinted primaryCenter -> primaryCenter.subBasinId lock
      const unhintedCenter = resolveProvinceTargetMetadata(spec, {
        lat: spec.primaryCenter.lat,
        lon: spec.primaryCenter.lon,
        elevationM: spec.primaryCenter.demVerifiedElevationM
      });
      expect(unhintedCenter.subBasinId).toBe(spec.primaryCenter.subBasinId);

      expect(
        pointInProvincePolygon(
          spec.primaryCenter.lat,
          spec.primaryCenter.lon,
          spec.provinceCode
        )
      ).toBe(true);

      for (const sub of spec.curatedSubLocations) {
        const res = resolveProvinceCode({ lat: sub.lat, lon: sub.lon });
        expect(res.provinceCode).toBe(spec.provinceCode);
        if (sub.id.startsWith(`tr-${String(spec.plateCode).padStart(2, "0")}-`)) {
          const catSub = getTrCatalogEntryById(sub.id);
          if (catSub) {
            expect(catSub.provinceCode).toBe(spec.provinceCode);
          }
        }
      }

      for (const stPt of spec.stencil9Points) {
        if (stPt.role !== "marine_upwind") {
          const res = resolveProvinceCode({ lat: stPt.lat, lon: stPt.lon });
          expect(res.provinceCode).toBe(spec.provinceCode);
        }
      }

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

  it("TR-48 Muğla: Güneyli-güneybatılı (170°–240°) siklonlarda Lodos fön kurutması YAPMAZ (0°C), Marmaris–Köyceğiz–Muğla Merkez (646m) hattında 1.55x taşkın yağışı üretir ve 2400m+ zirvede kara döner", () => {
    expect(PROVINCE_SPEC_TR_48.primaryCenter.demVerifiedElevationM).toBe(646);
    expect(TR_48_BESPOKE_META.upslopePrecipMultiplier).toBe(1.55);
    expect(TR_48_BESPOKE_META.lodosFoehnDryingAllowed).toBe(false);

    const mainWall = PROVINCE_SPEC_TR_48.directionalBarriers[0];
    expect(mainWall.foehnSpec.enabled).toBe(false);
    expect(mainWall.foehnSpec.maxWarmingCapC).toBe(0);
    expect(mainWall.upslopeSpec.enabled).toBe(true);
    expect(mainWall.upslopeSpec.windFromSectorDeg).toEqual({ fromDeg: 170, toDeg: 240 });
    expect(mainWall.upslopeSpec.maxPrecipMultiplierCap).toBe(1.55);

    const muglaCenterStorm = evaluateMuglaOrographicCycloneResponse({
      windFromDirDeg: 205,
      windSpeedMs: 16,
      basePrecipMmHr: 20.0,
      targetSubBasinId: "mentese_ula_karst_plateau",
      targetElevationM: 646,
      temp850C: 5.5
    });
    expect(muglaCenterStorm.isLodosDelugeRegime).toBe(true);
    expect(muglaCenterStorm.foehnWarmingC).toBe(0);
    expect(muglaCenterStorm.precipMultiplier).toBeCloseTo(1.55, 5);
    expect(muglaCenterStorm.adjustedPrecipMmHr).toBeCloseTo(31.0, 4);
    expect(muglaCenterStorm.summitSnowPhase).toBe(false);

    const marmarisKoycegizStorm = evaluateMuglaOrographicCycloneResponse({
      windFromDirDeg: 185,
      windSpeedMs: 15,
      basePrecipMmHr: 24.0,
      targetSubBasinId: "marmaris_koycegiz_dalaman_coast",
      targetElevationM: 24,
      temp850C: 5.5
    });
    expect(marmarisKoycegizStorm.foehnWarmingC).toBe(0);
    expect(marmarisKoycegizStorm.precipMultiplier).toBeCloseTo(1.55, 5);
    expect(marmarisKoycegizStorm.adjustedPrecipMmHr).toBeCloseTo(37.2, 4);

    const akdagSummitBlizzard = evaluateMuglaOrographicCycloneResponse({
      windFromDirDeg: 210,
      windSpeedMs: 18,
      basePrecipMmHr: 14.0,
      targetSubBasinId: "babadag_sandras_akdag_alpine",
      targetElevationM: 2450,
      temp850C: 1.0
    });
    expect(akdagSummitBlizzard.foehnWarmingC).toBe(0);
    expect(akdagSummitBlizzard.precipMultiplier).toBeCloseTo(1.55, 5);
    expect(akdagSummitBlizzard.summitSnowPhase).toBe(true);

    const etesianCorridor = PROVINCE_SPEC_TR_48.venturiCorridors.find(
      (c) => c.id === "bodrum_datca_etesian_corridor"
    );
    expect(etesianCorridor).toBeDefined();
    expect(etesianCorridor!.channelAxisFromDeg).toBe(325);
    expect(etesianCorridor!.speedMultiplier).toBeGreaterThan(1.3);
  });

  it("TR-09 Aydın: Büyük Menderes graben tabanı (valleyFloorM=55) üzerinde Kuşadası/Didim kıyı meltemi ile Nazilli/Aydın Merkez +45..+47°C yaz sıcağını keskin biçimde ayırır", () => {
    expect(PROVINCE_SPEC_TR_09.inversionAndWedgeSpec.basinFloorElevationM).toBe(55);
    expect(TR_09_BESPOKE_META.valleyFloorM).toBe(55);
    expect(PROVINCE_SPEC_TR_09.verticalProfileSpec.maxPhysicalPeakM).toBe(1831);
    expect(PROVINCE_SPEC_TR_09.qcAndMosBounds.maxPlausibleTempC).toBeGreaterThanOrEqual(48.0);
    expect(PROVINCE_SPEC_TR_09.icaoWhitelist).toEqual([]);

    const kusadasiCoast = evaluateAydinGrabenSummerProfile({
      temp850C: 26.6,
      windFromDirDeg: 280,
      windSpeedMs: 6.5,
      inlandDistanceKm: 2,
      elevationM: 25,
      month1To12: 7
    });

    const nazilliInnerGraben = evaluateAydinGrabenSummerProfile({
      temp850C: 26.6,
      windFromDirDeg: 20,
      windSpeedMs: 9.0,
      inlandDistanceKm: 88,
      elevationM: 84,
      month1To12: 7
    });

    expect(kusadasiCoast.seaBreezeCoolingC).toBeGreaterThan(5.5);
    expect(nazilliInnerGraben.seaBreezeCoolingC).toBe(0);
    expect(nazilliInnerGraben.northFoehnWarmingC).toBeGreaterThan(3.5);
    expect(nazilliInnerGraben.estimatedTemp2mC).toBeGreaterThanOrEqual(45.0);
    expect(nazilliInnerGraben.estimatedTemp2mC).toBeLessThanOrEqual(47.0);
    expect(nazilliInnerGraben.estimatedTemp2mC - kusadasiCoast.estimatedTemp2mC).toBeGreaterThan(9.5);
  });

  it("TR-20 Denizli: Honaz (2571m) – Merkez (425m) – Çardak LTAY (851m) dikey kesitini korur ve LTAY kırsal plato ayazının Denizli Merkez Kalman kalibrasyonunu soğutmasını engeller", () => {
    expect(PROVINCE_SPEC_TR_20.verticalProfileSpec.maxPhysicalPeakM).toBe(2571);
    expect(PROVINCE_SPEC_TR_20.waterBodies).toEqual([]);
    expect(PROVINCE_SPEC_TR_20.icaoWhitelist).toEqual(["LTAY"]);
    expect(TR_20_BESPOKE_META.coldBasinAirportIcaos).toEqual(["LTAY"]);
    expect(TR_20_BESPOKE_MODIFIERS.coldBasinAirportIcaos).toEqual(["LTAY"]);
    expect(SPEC_TR_20.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTAY"]);

    const ltayOverride = PROVINCE_SPEC_TR_20.stationOverrides.ICAO_LTAY;
    expect(ltayOverride).toBeDefined();
    expect(ltayOverride.demElevationM).toBe(851);
    expect(ltayOverride.coldPoolSusceptibility).toBeGreaterThan(0.8);
    expect(ltayOverride.excludeFromCenterHeadline).toBe(true);

    const transect = evaluateDenizliVerticalTransect({
      denizliMerkezTempC: 3.5,
      windSpeedMs: 1.0,
      clearSkyFraction0To1: 1.0
    });
    expect(transect.saraykoy194mTempC).toBeGreaterThan(transect.denizliMerkez425mTempC);
    expect(transect.cardakLtay851mTempC).toBeLessThan(-3.0);
    expect(transect.ltayVsCenterColdOffsetC).toBeLessThan(-6.0);
    expect(transect.nikferBozdag1918mTempC).toBeLessThan(-5.0);
    expect(transect.honazSummit2571mTempC).toBeLessThan(transect.nikferBozdag1918mTempC);

    const baseMs = Date.parse("2026-01-18T00:00:00Z");
    const hours = 12;
    const utcTimeIndex = new Map<string, number>();
    const denizliLedger: ProvinceScopedLedgerStationPoint[] = [];

    for (let h = 0; h < hours; h++) {
      const ms = baseMs + h * 3600_000;
      const uKey = new Date(ms).toISOString().slice(0, 16);
      utcTimeIndex.set(uKey, h);
      denizliLedger.push({
        stationId: "WMO_17237",
        stationProvinceCode: "TR-20",
        utcHourKey: uKey,
        observedAtMs: ms,
        lat: 37.762,
        lon: 29.0921,
        elevationM: 425,
        tempC: 3.5,
        dewPointC: -1.0,
        pressureMslHpa: 1021,
        windSpeedKmh: 4,
        windDirDeg: 90,
        precipMmHr: 0,
        hasPrecip: false
      });
    }

    const ltayHistory: RawMetarRecord[] = Array.from({ length: hours }, (_, h) => ({
      icaoId: "LTAY",
      lat: 37.785,
      lon: 29.7011,
      elev: 851,
      obsTime: Math.floor((baseMs + h * 3600_000) / 1000),
      temp: -5.5,
      dewp: -7.0,
      wspd: 2,
      altim: 1022
    }));

    const ltayNetwork: MetarNetworkStation[] = [
      {
        station: {
          icaoId: "LTAY",
          stationName: "Denizli Cardak",
          distanceKm: 54,
          elevationM: 851,
          obsTimeIso: new Date(baseMs + 11 * 3600_000).toISOString(),
          ageMinutes: 15,
          rawOb: "METAR LTAY",
          tempC: -5.5,
          dewPointC: -7.0,
          windSpeedKmh: 3.7,
          windGustKmh: null,
          windDirectionDeg: 70,
          qnhHpa: 1022,
          visibilityKm: 10,
          wxString: null
        },
        history: ltayHistory
      }
    ];

    const modelHourlyUtc: Record<string, Array<number | null>> = {
      temperature_2m_ecmwf_ifs: Array(hours).fill(3.5),
      temperature_2m_ecmwf_aifs025_single: Array(hours).fill(3.5),
      temperature_2m_icon_seamless: Array(hours).fill(3.5),
      temperature_2m_ukmo_seamless: Array(hours).fill(3.5),
      temperature_2m_meteofrance_seamless: Array(hours).fill(3.5),
      temperature_2m_gfs_seamless: Array(hours).fill(3.5),
      temperature_2m_gem_seamless: Array(hours).fill(3.5),
      temperature_2m_jma_seamless: Array(hours).fill(3.5)
    };

    const denizliMos = trainKalmanMos({
      network: ltayNetwork,
      cityElevationM: 425,
      cityLat: 37.762,
      cityLon: 29.0921,
      envLapseRateCPerM: -0.0055,
      modelHourlyUtc,
      utcTimeIndex,
      nowUtcMs: baseMs + 11 * 3600_000,
      utcOffsetSeconds: 10800,
      ledgerStationHistory: denizliLedger,
      provinceCode: "TR-20",
      kalmanTempBiasCapC: PROVINCE_SPEC_TR_20.qcAndMosBounds.kalmanTempBiasCapC,
      coldBasinAirportIcaos: SPEC_TR_20.urbanHeatIsland?.coldBasinAirportIcaos
    });

    expect(Math.abs(denizliMos.biases.ecmwfIfs.tempKalmanBiasC)).toBeLessThan(0.4);
  });

  it("TR-64 Uşak: Kıyı su kütlesi içermez (waterBodies=[]), 919m İç Batı Anadolu eşiğinde İzmir/Manisa yağmur alırken kar fazına hızlı geçiş yapar", () => {
    expect(PROVINCE_SPEC_TR_64.waterBodies).toEqual([]);
    expect(TR_64_BESPOKE_META.hasCoastalWaterBody).toBe(false);
    expect(PROVINCE_SPEC_TR_64.primaryCenter.demVerifiedElevationM).toBe(919);
    expect(PROVINCE_SPEC_TR_64.verticalProfileSpec.maxPhysicalPeakM).toBe(2309);
    expect(PROVINCE_SPEC_TR_64.icaoWhitelist).toEqual(["LTBO"]);

    const thresholdTransition = evaluateUsakThresholdSnowTransition({
      izmirCoastalTempC: 8.5,
      temp850C: -1.4,
      surfaceWindFromDeg: 55,
      wind850FromDeg: 225,
      precipRateMmHr: 4.5
    });

    expect(thresholdTransition.izmirPhase).toBe("rain");
    expect(thresholdTransition.coldWedgeActive).toBe(true);
    expect(thresholdTransition.usakWetBulbC).toBeLessThanOrEqual(0.6);
    expect(thresholdTransition.usakPhase).toBe("snow");
  });

  it("METAR Güvenlik Duvarı: TR-09 sivil METAR kullanmaz (icaoWhitelist=[]); TR-48 yalnız LTFE/LTBS kabul eder ve Yunan adaları (LGRP/LGKO/LGSM) ile komşu il istasyonlarını %100 bloklar", async () => {
    expect(PROVINCE_SPEC_TR_09.icaoWhitelist).toEqual([]);
    expect(getAllowedTurkeyIcaosForProvince("TR-20")).toEqual(PROVINCE_SPEC_TR_20.icaoWhitelist);
    expect([...getAllowedTurkeyIcaosForProvince("TR-48")].sort()).toEqual(
      [...PROVINCE_SPEC_TR_48.icaoWhitelist].sort()
    );
    expect(getAllowedTurkeyIcaosForProvince("TR-64")).toEqual(PROVINCE_SPEC_TR_64.icaoWhitelist);

    for (const greekOrNeighbor of ["LGRP", "LGKO", "LGSM", "LTBJ", "LTAI"]) {
      expect(isIcaoAllowedForProvince(greekOrNeighbor, "TR-09")).toBe(false);
      expect(isIcaoAllowedForProvince(greekOrNeighbor, "TR-20")).toBe(false);
      expect(isIcaoAllowedForProvince(greekOrNeighbor, "TR-48")).toBe(false);
      expect(isIcaoAllowedForProvince(greekOrNeighbor, "TR-64")).toBe(false);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const makeSeries = (
      icaoId: string,
      name: string,
      lat: number,
      lon: number,
      elev: number,
      temp: number
    ): RawMetarRecord[] =>
      [0, 1, 2, 3].map((step) => ({
        icaoId,
        name,
        lat,
        lon,
        elev,
        obsTime: nowSec - step * 3600,
        temp,
        dewp: temp - 3.5,
        wspd: 14,
        wdir: 205,
        altim: 1010,
        rawOb: `METAR ${icaoId}`
      }));

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const payload: RawMetarRecord[] = [
        ...makeSeries("LTFE", "Milas Bodrum", 37.2506, 27.6643, 6, 15.2),
        ...makeSeries("LTBS", "Mugla Dalaman", 36.7131, 28.7925, 6, 16.0),
        ...makeSeries("LGRP", "Rhodes Diagoras (Greece)", 36.4054, 28.0862, 11, 18.5),
        ...makeSeries("LGKO", "Kos Hippocrates (Greece)", 36.7933, 27.0917, 126, 17.1),
        ...makeSeries("LGSM", "Samos Aristarchos (Greece)", 37.69, 26.9117, 6, 17.4),
        ...makeSeries("LTAI", "Antalya Neighbor Leak", 36.8987, 30.8005, 54, 19.0)
      ];
      expect(url).not.toContain("bbox=");
      expect(url).toContain("LTFE");
      expect(url).toContain("LTBS");
      return new Response(JSON.stringify(payload), { status: 200 });
    });

    const aydinMetars =
      PROVINCE_SPEC_TR_09.icaoWhitelist.length === 0
        ? []
        : await fetchMetarNetworkHistory(37.8597, 27.2652, 4, 150, {
            provinceCode: "TR-09"
          });
    expect(aydinMetars).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    const muglaMetars = await fetchMetarNetworkHistory(36.8395, 28.2452, 4, 150, {
      provinceCode: "TR-48"
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const returnedIcaos = muglaMetars.map((m) => m.station.icaoId).sort();
    expect(returnedIcaos).toEqual(["LTBS", "LTFE"]);
    expect(returnedIcaos).not.toContain("LGRP");
    expect(returnedIcaos).not.toContain("LGKO");
    expect(returnedIcaos).not.toContain("LGSM");
    expect(returnedIcaos).not.toContain("LTAI");
  });

  it("Canlı Özel Kolon Fiziği Kancaları (runProvinceCustomColumnPhysicsHook): TR-09, TR-20, TR-48 ve TR-64 mikro-iklim mekanizmalarını saf ve deterministik olarak doğrular", () => {
    // 1) TR-09 Aydın: Büyük Menderes graben yaz süper-ısınma vs Kuşadası/Didim İmbat soğutması vs Aydın Dağları güneyli cephe yağışı
    const nazilliSummer = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_09,
      makeHookCtx({
        targetLat: 37.9135,
        targetLon: 28.3437,
        targetElevationM: 84,
        subBasinId: "nazilli_buharkent_inner_graben",
        isCoastal: false,
        coastalDistanceKm: 88,
        localHour: 15,
        month: 7,
        isNight: false,
        temp2mC: 41.2,
        dewPoint2mC: 13.0,
        relHumidityPct: 19,
        wind10mSpeedKmh: 22,
        wind10mDirDeg: 25,
        wind850SpeedKmh: 34,
        wind850DirDeg: 20,
        temp850C: 25.5,
        cloudCoverPct: 5,
        precipMmHr: 0
      })
    );
    expect(nazilliSummer.hookApplied).toBe(true);
    expect(nazilliSummer.tempDeltaC).toBeGreaterThan(1.8);
    expect(nazilliSummer.rhDeltaPct).toBeLessThan(-8);
    expect(nazilliSummer.regimeTag).toBe("BUYUK_MENDERES_GRABEN_SUPERHEAT");

    const efelerSummer = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_09,
      makeHookCtx({
        targetLat: 37.8402,
        targetLon: 27.8379,
        targetElevationM: 56,
        subBasinId: "buyuk_menderes_central_graben",
        isCoastal: false,
        coastalDistanceKm: 52,
        localHour: 15,
        month: 7,
        isNight: false,
        temp2mC: 40.0,
        dewPoint2mC: 14.0,
        relHumidityPct: 22,
        wind10mSpeedKmh: 16,
        wind10mDirDeg: 350,
        wind850SpeedKmh: 26,
        wind850DirDeg: 10,
        temp850C: 25.0,
        cloudCoverPct: 8,
        precipMmHr: 0
      })
    );
    expect(efelerSummer.hookApplied).toBe(true);
    expect(efelerSummer.tempDeltaC).toBeGreaterThan(1.2);
    expect(efelerSummer.rhDeltaPct).toBeLessThan(-6);

    const kusadasiImbat = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_09,
      makeHookCtx({
        targetLat: 37.8597,
        targetLon: 27.2652,
        targetElevationM: 25,
        subBasinId: "kusadasi_didim_coast",
        isCoastal: true,
        coastalDistanceKm: 1.5,
        localHour: 15,
        month: 7,
        isNight: false,
        temp2mC: 33.4,
        dewPoint2mC: 19.5,
        relHumidityPct: 44,
        wind10mSpeedKmh: 21,
        wind10mDirDeg: 280,
        wind850SpeedKmh: 24,
        wind850DirDeg: 295,
        temp850C: 24.0,
        cloudCoverPct: 10,
        precipMmHr: 0,
        seaOrLakeTempC: 24.8
      })
    );
    expect(kusadasiImbat.hookApplied).toBe(true);
    expect(kusadasiImbat.tempDeltaC).toBeLessThan(-1.5);
    expect(kusadasiImbat.rhDeltaPct).toBeGreaterThan(8);
    expect(kusadasiImbat.windSpeedMultiplier).toBeGreaterThan(1.08);
    expect(kusadasiImbat.regimeTag).toBe("AYDIN_IMBAT_COASTAL_COOLING");

    const aydinDaglariUpslope = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_09,
      makeHookCtx({
        targetLat: 37.985,
        targetLon: 28.085,
        targetElevationM: 1480,
        subBasinId: "aydin_mountains_north_wall",
        isCoastal: false,
        localHour: 11,
        month: 1,
        isNight: false,
        temp2mC: 5.2,
        dewPoint2mC: 4.5,
        relHumidityPct: 94,
        wind10mSpeedKmh: 28,
        wind10mDirDeg: 215,
        wind850SpeedKmh: 46,
        wind850DirDeg: 225,
        temp850C: 4.8,
        cloudCoverPct: 98,
        precipMmHr: 6.4
      })
    );
    expect(aydinDaglariUpslope.hookApplied).toBe(true);
    expect(aydinDaglariUpslope.precipMultiplier).toBeGreaterThan(1.2);
    expect(aydinDaglariUpslope.regimeTag).toBe("AYDIN_DAGLARI_SOUTHERLY_UPSLOPE");

    // 2) TR-20 Denizli: Sarayköy/Çürüksu alçak graben ısınması vs Honaz/Bozdağ/Çameli kar sınırı düşüşü vs Çardak LTAY kanalizasyonu
    const saraykoyGraben = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_20,
      makeHookCtx({
        targetLat: 37.9111,
        targetLon: 28.9081,
        targetElevationM: 194,
        subBasinId: "saraykoy_lower_menderes",
        localHour: 15,
        month: 7,
        isNight: false,
        temp2mC: 38.5,
        dewPoint2mC: 12.0,
        relHumidityPct: 21,
        wind10mSpeedKmh: 12,
        wind10mDirDeg: 290,
        wind850SpeedKmh: 18,
        wind850DirDeg: 300,
        cloudCoverPct: 12,
        precipMmHr: 0
      })
    );
    expect(saraykoyGraben.hookApplied).toBe(true);
    expect(saraykoyGraben.tempDeltaC).toBeGreaterThan(1.2);
    expect(saraykoyGraben.rhDeltaPct).toBeLessThan(-6);

    const honazBozdagSnow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_20,
      makeHookCtx({
        targetLat: 37.3171,
        targetLon: 29.1891,
        targetElevationM: 1918,
        subBasinId: "honaz_nikfer_bozdag_alpine",
        localHour: 9,
        month: 2,
        isNight: false,
        temp2mC: 0.4,
        dewPoint2mC: -0.2,
        relHumidityPct: 95,
        wind10mSpeedKmh: 26,
        wind10mDirDeg: 195,
        wind850SpeedKmh: 44,
        wind850DirDeg: 205,
        temp850C: 1.5,
        cloudCoverPct: 100,
        precipMmHr: 4.8
      })
    );
    expect(honazBozdagSnow.hookApplied).toBe(true);
    expect(honazBozdagSnow.precipMultiplier).toBeGreaterThan(1.2);
    expect(honazBozdagSnow.snowLineDeltaM).toBeLessThan(-120);
    expect(honazBozdagSnow.tempDeltaC).toBeLessThan(-0.8);
    expect(honazBozdagSnow.regimeTag).toBe("DENIZLI_HONAZ_BOZDAG_OROGRAPHIC_SNOW");

    const cardakJet = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_20,
      makeHookCtx({
        targetLat: 37.785,
        targetLon: 29.7011,
        targetElevationM: 851,
        subBasinId: "cardak_acipayam_tavas_plateau",
        localHour: 13,
        month: 3,
        isNight: false,
        temp2mC: 9.5,
        dewPoint2mC: 2.0,
        relHumidityPct: 58,
        wind10mSpeedKmh: 28,
        wind10mDirDeg: 255,
        wind850SpeedKmh: 40,
        wind850DirDeg: 250,
        cloudCoverPct: 40,
        precipMmHr: 0
      })
    );
    expect(cardakJet.hookApplied).toBe(true);
    expect(cardakJet.windSpeedMultiplier).toBeGreaterThan(1.18);
    expect(cardakJet.windGustMultiplier).toBeGreaterThan(1.24);
    expect(cardakJet.regimeTag).toBe("DENIZLI_CARDAK_GAP_CHANNELING");

    // 3) TR-48 Muğla: 150°–255° siklonda sahte Lodos Föhn'ü reddedip 1.15..1.65x orografik yağış, Bodrum/Datça denizel/Etesian, 646m polje gece soğuması, Akdağlar kar sınırı
    for (const stormDirDeg of [158, 205, 248]) {
      const menteseCyclone = runProvinceCustomColumnPhysicsHook(
        SPEC_TR_48,
        makeHookCtx({
          targetLat: 37.2095,
          targetLon: 28.3668,
          targetElevationM: 646,
          subBasinId: "mentese_ula_karst_plateau",
          localHour: 6,
          month: 1,
          isNight: true,
          temp2mC: 8.4,
          dewPoint2mC: 7.9,
          relHumidityPct: 96,
          wind10mSpeedKmh: 36,
          wind10mDirDeg: stormDirDeg,
          wind850SpeedKmh: 58,
          wind850DirDeg: stormDirDeg,
          temp850C: 5.0,
          cloudCoverPct: 100,
          precipMmHr: 12.5,
          seaOrLakeTempC: 17.6
        })
      );
      expect(menteseCyclone.hookApplied).toBe(true);
      expect(menteseCyclone.regimeTag).toBe("MUGLA_MENTESE_OROGRAPHIC_CYCLONE");
      expect(menteseCyclone.precipMultiplier).toBeGreaterThanOrEqual(1.15);
      expect(menteseCyclone.precipMultiplier).toBeLessThanOrEqual(1.65);
      expect(menteseCyclone.precipMultiplier).toBeGreaterThan(1.45);
      // Asla sahte Lodos Föhn ısınması/kurutması üretmez!
      expect(menteseCyclone.tempDeltaC).toBeLessThanOrEqual(0);
      expect(menteseCyclone.rhDeltaPct).toBeGreaterThan(0);
    }

    const akdaglarSekiSnow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_48,
      makeHookCtx({
        targetLat: 36.565,
        targetLon: 29.535,
        targetElevationM: 2450,
        subBasinId: "babadag_sandras_akdag_alpine",
        localHour: 4,
        month: 1,
        isNight: true,
        temp2mC: -2.1,
        dewPoint2mC: -2.5,
        relHumidityPct: 97,
        wind10mSpeedKmh: 38,
        wind10mDirDeg: 210,
        wind850SpeedKmh: 62,
        wind850DirDeg: 215,
        temp850C: 1.2,
        cloudCoverPct: 100,
        precipMmHr: 9.0
      })
    );
    expect(akdaglarSekiSnow.regimeTag).toBe("MUGLA_MENTESE_OROGRAPHIC_CYCLONE");
    expect(akdaglarSekiSnow.precipMultiplier).toBeGreaterThanOrEqual(1.45);
    expect(akdaglarSekiSnow.snowLineDeltaM).toBeLessThan(-140);

    const bodrumEtesian = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_48,
      makeHookCtx({
        targetLat: 37.0328,
        targetLon: 27.4398,
        targetElevationM: 26,
        subBasinId: "bodrum_datca_peninsulas",
        isCoastal: true,
        localHour: 15,
        month: 8,
        isNight: false,
        temp2mC: 32.0,
        dewPoint2mC: 18.0,
        relHumidityPct: 43,
        wind10mSpeedKmh: 30,
        wind10mDirDeg: 325,
        wind850SpeedKmh: 38,
        wind850DirDeg: 330,
        cloudCoverPct: 5,
        precipMmHr: 0,
        seaOrLakeTempC: 25.9
      })
    );
    expect(bodrumEtesian.hookApplied).toBe(true);
    expect(bodrumEtesian.windSpeedMultiplier).toBeGreaterThan(1.22);
    expect(bodrumEtesian.tempDeltaC).toBeLessThan(-1.2);
    expect(bodrumEtesian.regimeTag).toBe("MUGLA_BODRUM_DATCA_ETESIAN_MARITIME");

    const karabaglarPoljeNight = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_48,
      makeHookCtx({
        targetLat: 37.2095,
        targetLon: 28.3668,
        targetElevationM: 646,
        subBasinId: "mentese_ula_karst_plateau",
        localHour: 4,
        month: 1,
        isNight: true,
        temp2mC: 1.2,
        dewPoint2mC: -0.4,
        relHumidityPct: 88,
        wind10mSpeedKmh: 4,
        wind10mDirDeg: 60,
        wind850SpeedKmh: 10,
        wind850DirDeg: 45,
        cloudCoverPct: 8,
        precipMmHr: 0
      })
    );
    expect(karabaglarPoljeNight.hookApplied).toBe(true);
    expect(karabaglarPoljeNight.tempDeltaC).toBeLessThan(-1.8);
    expect(karabaglarPoljeNight.rhDeltaPct).toBeGreaterThan(8);
    expect(karabaglarPoljeNight.regimeTag).toBe("MUGLA_KARABAGLAR_POLJE_RADIATIVE_COOLING");

    // 4) TR-64 Uşak: İç Ege eşiğinde (~850–1050 m Uşak/Banaz vs Ulubey/Eşme alçak basamak) kış/ilkbahar ıslak-kar geçişi
    const usakThresholdWetSnow = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_64,
      makeHookCtx({
        targetLat: 38.6712,
        targetLon: 29.404,
        targetElevationM: 919,
        subBasinId: "usak_central_plateau",
        localHour: 7,
        month: 3,
        isNight: false,
        temp2mC: 3.1,
        dewPoint2mC: 0.4,
        relHumidityPct: 82,
        wind10mSpeedKmh: 16,
        wind10mDirDeg: 55,
        wind850SpeedKmh: 38,
        wind850DirDeg: 225,
        temp850C: -0.8,
        cloudCoverPct: 98,
        precipMmHr: 4.2
      })
    );
    expect(usakThresholdWetSnow.hookApplied).toBe(true);
    expect(usakThresholdWetSnow.regimeTag).toBe("USAK_THRESHOLD_WET_SNOW");
    expect(usakThresholdWetSnow.tempDeltaC).toBeLessThan(-1.5);
    expect(usakThresholdWetSnow.snowLineDeltaM).toBeLessThanOrEqual(-120);
    expect(usakThresholdWetSnow.snowLineDeltaM).toBeGreaterThanOrEqual(-260);
    expect(usakThresholdWetSnow.precipMultiplier).toBeGreaterThan(1.12);

    const ulubeyLowerStep = runProvinceCustomColumnPhysicsHook(
      SPEC_TR_64,
      makeHookCtx({
        targetLat: 38.4169,
        targetLon: 29.2786,
        targetElevationM: 730,
        subBasinId: "esme_ulubey_western_step",
        localHour: 7,
        month: 3,
        isNight: false,
        temp2mC: 4.5,
        dewPoint2mC: 2.1,
        relHumidityPct: 84,
        wind10mSpeedKmh: 16,
        wind10mDirDeg: 55,
        wind850SpeedKmh: 38,
        wind850DirDeg: 225,
        temp850C: -0.8,
        cloudCoverPct: 98,
        precipMmHr: 4.2
      })
    );
    expect(ulubeyLowerStep.hookApplied).toBe(true);
    expect(usakThresholdWetSnow.tempDeltaC).toBeLessThan(ulubeyLowerStep.tempDeltaC);
    expect(usakThresholdWetSnow.snowLineDeltaM).toBeLessThan(ulubeyLowerStep.snowLineDeltaM);
  });

  it("Havalimanı & Sayısal MGM İkiz İzolasyonu (urbanHeatIsland.coldBasinAirportIcaos + MGM_STATION_DEM_BY_ISTNO + Cressman Merkez Kalkanı)", () => {
    expect(SPEC_TR_09.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTBD"]);
    expect(SPEC_TR_20.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTAY"]);
    expect(SPEC_TR_48.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTFE", "LTBS"]);
    expect(SPEC_TR_64.urbanHeatIsland?.coldBasinAirportIcaos).toEqual(["LTBO"]);

    // Tüm sayısal istasyon override DEM değerleri MGM_STATION_DEM_BY_ISTNO ile birebir aynıdır ve il sınır ihlali yoktur
    for (const spec of REG_04_SPECS) {
      for (const ov of Object.values(spec.stationOverrides)) {
        const numId = Number(ov.stationId);
        if (Number.isFinite(numId)) {
          if (MGM_STATION_DEM_BY_ISTNO[numId] !== undefined) {
            expect(
              ov.demElevationM,
              `${spec.provinceCode} station ${numId} DEM mismatch`
            ).toBe(MGM_STATION_DEM_BY_ISTNO[numId]);
          }
          if (STATIC_MGM_ISTNO_OWNER_PROVINCE[numId] !== undefined) {
            expect(STATIC_MGM_ISTNO_OWNER_PROVINCE[numId]).toBe(spec.provinceCode);
          }
        }
      }
    }

    // Havalimanı ICAO ve sayısal MGM ikizleri merkez manşetinden izoledir (excludeFromCenterHeadline: true)
    expect(SPEC_TR_20.stationOverrides["17237"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17237]);
    expect(SPEC_TR_20.stationOverrides["17237"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_20.stationOverrides["17257"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17257]);
    expect(SPEC_TR_20.stationOverrides["17257"].excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_20.stationOverrides.LTAY.excludeFromCenterHeadline).toBe(true);

    expect(SPEC_TR_48.stationOverrides["17292"].demElevationM).toBe(MGM_STATION_DEM_BY_ISTNO[17292]);
    expect(SPEC_TR_48.stationOverrides["17292"].excludeFromCenterHeadline).toBeUndefined();
    for (const muglaAirportKey of ["LTFE", "ICAO_LTFE", "17295", "LTBS", "ICAO_LTBS", "17294", "17290"]) {
      const ov = SPEC_TR_48.stationOverrides[muglaAirportKey];
      expect(ov, `TR-48 missing override ${muglaAirportKey}`).toBeDefined();
      expect(ov.excludeFromCenterHeadline).toBe(true);
      expect(ov.subBasinId).not.toBe(SPEC_TR_48.primaryCenter.subBasinId);
    }

    expect(SPEC_TR_64.stationOverrides["17188"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_64.stationOverrides.LTBO.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_64.stationOverrides["17185"].excludeFromCenterHeadline).toBe(true);

    expect(SPEC_TR_09.stationOverrides["17234"].excludeFromCenterHeadline).toBeUndefined();
    expect(SPEC_TR_09.stationOverrides.LTBD.excludeFromCenterHeadline).toBe(true);
    expect(SPEC_TR_09.stationOverrides["17227"].excludeFromCenterHeadline).toBe(true);

    // Canlı Cressman kanıtı: Muğla Merkez (646m, +4.2°C) kıyıdaki LTFE (6m, +14.8°C) ve LTBS (17m, +15.6°C) tarafından ısıtılmaz
    const muglaSolved = solveProvinceTopographicSurface({
      spec: SPEC_TR_48,
      target: {
        lat: SPEC_TR_48.primaryCenter.lat,
        lon: SPEC_TR_48.primaryCenter.lon,
        elevationM: SPEC_TR_48.primaryCenter.demVerifiedElevationM
      },
      drivers: {
        localHour: 3,
        month: 1,
        isNight: true,
        cloudCoverPct: 10,
        wind10mSpeedKmh: 5,
        wind10mDirDeg: 45
      },
      stations: [
        {
          stationId: 17292,
          provinceCode: "TR-48",
          lat: 37.2095,
          lon: 28.3668,
          elevationM: 646,
          tempC: 4.2
        },
        {
          stationId: 17295,
          icaoId: "LTFE",
          provinceCode: "TR-48",
          lat: 37.2506,
          lon: 27.6643,
          elevationM: 6,
          tempC: 14.8
        },
        {
          stationId: 17294,
          icaoId: "LTBS",
          provinceCode: "TR-48",
          lat: 36.7131,
          lon: 28.7925,
          elevationM: 12,
          tempC: 15.6
        }
      ]
    });
    expect(muglaSolved).not.toBeNull();
    expect(muglaSolved!.tempC).toBeLessThan(5.2);
    expect(muglaSolved!.tempC).toBeGreaterThan(3.4);
  });

  it("TR_NATIONAL_CATALOG tüm ilçe/zirve alt-havza çözümlemesi, kara içi sıfır sahte DEK ve Muğla güneyli cephede OROGRAPHIC_UPSLOPE (suppressFoehnDrizzle === false) kanıtı", () => {
    const reg04Codes: readonly ("TR-09" | "TR-20" | "TR-48" | "TR-64")[] = [
      "TR-09",
      "TR-20",
      "TR-48",
      "TR-64"
    ];

    for (const code of reg04Codes) {
      const spec = SPEC_BY_CODE[code];
      const validBasins = new Set(spec.subBasins.map((sb) => sb.id));
      const entries = TR_NATIONAL_CATALOG.filter((e) => e.provinceCode === code);
      expect(entries.length).toBeGreaterThanOrEqual(7);

      for (const entry of entries) {
        const meta = resolveProvinceTargetMetadata(spec, {
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        expect(validBasins.has(meta.subBasinId), `${entry.id} -> ${meta.subBasinId}`).toBe(true);
      }
    }

    // Özel AUD-01 nokta doğrulamaları: Seydikemer (145m) & Akdağlar/Saklıkent (2450m)
    const seydikemer = getTrCatalogEntryById("tr-48-seydikemer")!;
    expect(seydikemer).toBeDefined();
    expect(seydikemer.elevationM).toBe(145);
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_48, {
        lat: seydikemer.lat,
        lon: seydikemer.lon,
        elevationM: seydikemer.elevationM
      }).subBasinId
    ).toBe("fethiye_seydikemer_basin");

    const saklikentAkdag = getTrCatalogEntryById("tr-48-saklikent-kanyon")!;
    expect(saklikentAkdag).toBeDefined();
    expect(saklikentAkdag.elevationM).toBe(2450);
    expect(resolveProvinceCode({ lat: saklikentAkdag.lat, lon: saklikentAkdag.lon }).provinceCode).toBe(
      "TR-48"
    );
    expect(
      resolveProvinceTargetMetadata(SPEC_TR_48, {
        lat: saklikentAkdag.lat,
        lon: saklikentAkdag.lon,
        elevationM: saklikentAkdag.elevationM
      }).subBasinId
    ).toBe("babadag_sandras_akdag_alpine");

    // Kara içi TR-20 ve TR-64: sıfır deniz su kütlesi, useOpenMeteoMarineApi: false ve 360° sıfır sahte DEK
    for (const inlandCode of ["TR-20", "TR-64"] as const satisfies readonly TrProvinceCode[]) {
      const spec = SPEC_BY_CODE[inlandCode];
      expect(spec.waterBodies.every((wb) => !wb.useOpenMeteoMarineApi)).toBe(true);
      for (let dir = 0; dir < 360; dir += 30) {
        const dek = evaluateSeaEffectSnow({
          lat: spec.primaryCenter.lat,
          lon: spec.primaryCenter.lon,
          provinceCode: inlandCode,
          waterBodies: spec.waterBodies,
          temp850hPa: -14,
          temp700hPa: -22,
          surfaceTempC: -2,
          windSpeedKmh: 32,
          windDirDeg: dir,
          precipMmHr: 1.5,
          month: 1
        });
        expect(dek.status).toBe("none");
      }
    }

    // Muğla (TR-48) güneyli cephede sahte Lodos Föhn'ü yerine OROGRAPHIC_UPSLOPE ve suppressFoehnDrizzle === false kanıtı
    for (const target of [
      { lat: 37.2095, lon: 28.3668, elevationM: 646 }, // Muğla Menteşe Merkez
      { lat: 36.8395, lon: 28.2452, elevationM: 16 },  // Marmaris
      { lat: 36.97, lon: 28.6869, elevationM: 24 }     // Köyceğiz
    ]) {
      const resolvedTarget = resolveProvinceTargetMetadata(SPEC_TR_48, target);
      const barrierEff = applyDirectionalBarrierRules({
        spec: SPEC_TR_48,
        target: resolvedTarget,
        drivers: {
          localHour: 8,
          month: 1,
          isNight: false,
          cloudCoverPct: 100,
          wind10mDirDeg: 200,
          wind10mSpeedKmh: 38,
          wind850DirDeg: 205,
          wind850SpeedKmh: 58
        }
      });
      expect(barrierEff.isGenuineLeeFoehn).toBe(false);
      expect(barrierEff.isUpslopeOrographic).toBe(true);
      expect(barrierEff.foehnTempDeltaC).toBe(0);
      expect(barrierEff.precipMultiplier).toBeGreaterThan(1.15);

      const synopticRegime = resolveNationalSynopticRegime({
        spec: SPEC_TR_48,
        subBasinId: resolvedTarget.subBasinId,
        barrierEffect: barrierEff,
        wind10mDirDeg: 200,
        wind10mSpeedKmh: 38,
        wind850DirDeg: 205,
        wind850SpeedKmh: 58,
        precipMmHr: 14.0
      });
      expect(synopticRegime.regime).toBe("OROGRAPHIC_UPSLOPE");
      expect(synopticRegime.suppressFoehnDrizzle).toBe(false);
      expect(synopticRegime.isGenuineLeeFoehn).toBe(false);
      expect(synopticRegime.isUpslopeOrographic).toBe(true);
    }
  });
});
