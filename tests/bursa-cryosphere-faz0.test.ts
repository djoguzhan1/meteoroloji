import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anchorMarmaraSstBundleWithLiveBuoy,
  BURSA_KNOWN_SNOW_STATION_META,
  computeDynamicHourlySoundingLapseCPerKm,
  resolveBursaLiveMarineSst,
  resolveBursaScopedSnowpackCm
} from "../lib/bursa-cryosphere-faz0";
import {
  reconcileBursaDistrictMeshAndUludag,
  resetBursaDistrictEngineCachesForTests,
  resolveBursaDistrictProfile,
  supplementUludag17676LiveAndForecast
} from "../lib/provinces/bursa-district-engine";
import {
  evaluateSeaEffectSnow,
  simulateCoupledSnowTimeline,
  solveBourgouinSnowLine,
  type SnowSimulationHourInput
} from "../lib/snow-and-lightning-engine";
import type { MgmNationalMarineStation } from "../lib/provinces/mgm-national-live";
import type { BursaMeshSnapshot } from "../lib/bursa-mesh";
import type { SoundingLevel } from "../lib/weather-types";

describe("ATMOS CRYOSPHERE v6.2 — Faz 0 (H1..H8 Canlı Hata Onarımı & Uludağ Alpin DEK)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("H1: Huber/MAD canlı MGM deniz şamandırası 17388 Silivri (+4.0°C) aykırısını reddeder, Mudanya 17489'a çapalar ve Batı Karadeniz'i ayrı çözer", () => {
    const nowMs = Date.parse("2026-12-02T15:15:00Z");
    const stations: MgmNationalMarineStation[] = [
      {
        istNo: 17489,
        waterTempC: 12.7,
        observedAtIso: "2026-12-02T15:10:00Z",
        stationName: "Mudanya Güzelyalı",
        lat: 40.356,
        lon: 28.934,
        il: "Bursa",
        ilce: "Mudanya",
        provinceCode: "TR-16"
      },
      {
        istNo: 17454,
        waterTempC: 12.9,
        observedAtIso: "2026-12-02T15:10:00Z",
        stationName: "Fatih Kumkapı",
        lat: 40.998,
        lon: 28.967,
        il: "İstanbul",
        ilce: "Fatih",
        provinceCode: "TR-34"
      },
      {
        istNo: 17451,
        waterTempC: 11.4,
        observedAtIso: "2026-12-02T15:10:00Z",
        stationName: "Marmaraereğlisi",
        lat: 40.971,
        lon: 27.954,
        il: "Tekirdağ",
        ilce: "Marmaraereğlisi",
        provinceCode: "TR-59"
      },
      {
        istNo: 17388,
        waterTempC: 16.7, // +4.0°C hot outlier!
        observedAtIso: "2026-12-02T15:10:00Z",
        stationName: "Silivri TPAO",
        lat: 41.06,
        lon: 28.24,
        il: "İstanbul",
        ilce: "Silivri",
        provinceCode: "TR-34"
      },
      {
        istNo: 17455,
        waterTempC: 12.3,
        observedAtIso: "2026-12-02T15:10:00Z",
        stationName: "Rumeli Feneri",
        lat: 41.23,
        lon: 29.11,
        il: "İstanbul",
        ilce: "Sarıyer",
        provinceCode: "TR-34"
      },
      {
        istNo: 17449,
        waterTempC: 14.3,
        observedAtIso: "2026-12-02T15:10:00Z",
        stationName: "Kefken",
        lat: 41.18,
        lon: 30.26,
        il: "Kocaeli",
        ilce: "Kandıra",
        provinceCode: "TR-41"
      }
    ];

    const res = resolveBursaLiveMarineSst(stations, nowMs);
    expect(res.rejectedOutlierIds).toContain(17388);
    expect(res.marmaraSstC).not.toBeNull();
    expect(res.marmaraSstC!).toBeGreaterThanOrEqual(12.2);
    expect(res.marmaraSstC!).toBeLessThanOrEqual(13.1);
    expect(res.westBlackSeaSstC).not.toBeNull();
    expect(res.westBlackSeaSstC!).toBeCloseTo(13.3, 1);

    // Anchor preserves hourly delta while eliminating +4.5°C Open-Meteo Marine warm bias
    const anchored = anchorMarmaraSstBundleWithLiveBuoy(
      {
        currentSstC: 17.2,
        hourlySstByUtc: new Map([
          ["2026-12-02T15:00", 17.2],
          ["2026-12-02T16:00", 17.0]
        ])
      },
      res.marmaraSstC
    );
    expect(anchored!.currentSstC).toBe(res.marmaraSstC);
    expect(anchored!.hourlySstByUtc.get("2026-12-02T16:00")).toBeCloseTo(
      res.marmaraSstC! - 0.2,
      2
    );

    // Empty live buoy -> untouched Open-Meteo bundle (preserves `faz-b` 14.6°C test!)
    const untouched = anchorMarmaraSstBundleWithLiveBuoy(
      { currentSstC: 14.6, hourlySstByUtc: new Map() },
      null
    );
    expect(untouched!.currentSstC).toBe(14.6);
  });

  it("H2: Uludağ 17676 (48 cm) ve 19915 Teleferik (ilce=Osmangazi, yukseklik yok) asla kıyı/ova ilçelerine sızmaz; bursa-tr kendi 17116 karını okur", () => {
    expect(BURSA_KNOWN_SNOW_STATION_META[19915].elevationM).toBe(1810);
    expect(BURSA_KNOWN_SNOW_STATION_META[19915].subBasin).toBe("SOUTH_ULUDAG_MOUNTAIN");

    const uludagOnlyCandidates = [
      {
        istNo: 17676,
        lat: 40.1069,
        lon: 29.1292,
        elevationM: 1877,
        subBasin: "SOUTH_ULUDAG_MOUNTAIN" as const,
        snowDepthCm: 48,
        stationName: "Uludağ Zirve"
      },
      {
        // Live MGM `/kar` quirk: 19915 reported with NO elevationM and Osmangazi district!
        istNo: 19915,
        lat: 40.1116,
        lon: 29.1421,
        elevationM: null,
        subBasin: null,
        snowDepthCm: 14,
        stationName: "ULUDAĞ TELEFERİK"
      }
    ];

    // Osmangazi / Bursa Merkez (100 m), Mudanya (18 m), İnegöl (295 m) -> MUST be null (0 leakage!)
    expect(
      resolveBursaScopedSnowpackCm({
        targetLat: 40.2308,
        targetLon: 29.0133,
        targetElevationM: 100,
        targetSubBasin: "CENTRAL_OVA_FOOTHILL",
        targetPreferredIstNo: 17116,
        candidates: uludagOnlyCandidates
      })
    ).toBeNull();
    expect(
      resolveBursaScopedSnowpackCm({
        targetLat: 40.375,
        targetLon: 28.882,
        targetElevationM: 18,
        targetSubBasin: "MARMARA_COAST_GULF",
        targetPreferredIstNo: 18385,
        candidates: uludagOnlyCandidates
      })
    ).toBeNull();
    expect(
      resolveBursaScopedSnowpackCm({
        targetLat: 40.078,
        targetLon: 29.513,
        targetElevationM: 295,
        targetSubBasin: "EAST_YENISEHIR_INEGOL",
        targetPreferredIstNo: 19279,
        candidates: uludagOnlyCandidates
      })
    ).toBeNull();

    // Uludağ (1850 m) -> MUST read 48 cm!
    expect(
      resolveBursaScopedSnowpackCm({
        targetLat: 40.1069,
        targetLon: 29.1292,
        targetElevationM: 1850,
        targetSubBasin: "SOUTH_ULUDAG_MOUNTAIN",
        targetPreferredIstNo: 17676,
        candidates: uludagOnlyCandidates
      })
    ).toBe(48);

    // When 17116 itself has 6.5 cm snow -> Bursa Merkez reads 6.5 cm (NOT 48 cm!)
    expect(
      resolveBursaScopedSnowpackCm({
        targetLat: 40.2308,
        targetLon: 29.0133,
        targetElevationM: 100,
        targetSubBasin: "CENTRAL_OVA_FOOTHILL",
        targetPreferredIstNo: 17116,
        candidates: [
          ...uludagOnlyCandidates,
          {
            istNo: 17116,
            lat: 40.2308,
            lon: 29.0133,
            elevationM: 100,
            subBasin: "CENTRAL_OVA_FOOTHILL",
            snowDepthCm: 6.5,
            stationName: "Bursa Merkez"
          }
        ]
      })
    ).toBe(6.5);

    // Reconciler test: Mudanya with 17676 (48 cm) in mesh -> liveSnowpackCm MUST be null!
    const fakeMesh: BursaMeshSnapshot = {
      fetchedAtIso: "2026-12-02T15:00:00Z",
      isBursaRegion: true,
      acceptedCount: 1,
      rejectedCount: 0,
      tier1OnlineCount: 1,
      stations: [
        {
          station: {
            id: "WMO_17676_ULUDAG",
            name: "Uludağ Zirve",
            district: "Uludağ",
            lat: 40.1069,
            lon: 29.1292,
            elevationM: 1877,
            tier: 1,
            wmoId: "17676",
            mgmIstNo: 17676,
            barrierGroup: "ULUDAG_MASSIF",
            zone: "alpine_ridge",
            urbanFraction: 0.02,
            coldPoolSusceptibility: 0.0
          },
          observedAtIso: "2026-12-02T14:55:00Z",
          tempC: -4.2,
          dewPointC: -5.1,
          relHumidityPct: 92,
          pressureMslHpa: 1018,
          pressureStationHpa: 810,
          windSpeedKt: 18,
          windGustKt: 26,
          windDirDeg: 20,
          precip10MinMm: 0.2,
          precip1HrMm: 1.0,
          precip24HrMm: 8.0,
          precipToday00Mm: 4.0,
          visibilityM: 2000,
          snowDepthCm: 48,
          isPrecipitating: true,
          hasTenthDegreePrecision: true,
          source: "MGM_10MIN",
          ageMinutes: 5,
          freshnessWeight: 0.95,
          qcWeight: 0.95,
          qcFlags: ["OK"],
          reducedTempAtRefC: 6.5,
          madZScore: 0
        }
      ],
      verticalProfile: {
        lapseRateCPerKm: -6.0,
        inversionStrengthC: 0,
        boundaryLayerState: "STANDARD_MIXED",
        ovaRefTempC: 4.5,
        mountainRefTempC: -4.2,
        measuredPairCount: 1,
        isDirectlyMeasured: true
      }
    };
    const mudanyaRec = reconcileBursaDistrictMeshAndUludag(fakeMesh, "tr-16-mudanya");
    expect(mudanyaRec.liveSnowpackCm).toBeNull();
    const uludagRec = reconcileBursaDistrictMeshAndUludag(fakeMesh, "bursa-uludag-tr");
    expect(uludagRec.liveSnowpackCm).toBe(48);
  });

  it("H2-Ek Denetim Kalkanı: supplementUludag17676LiveAndForecast 490 m Orhaneli (18083) karını Uludağ (1877 m) diye yutmaz, 19915 (1810 m) kabul eder", async () => {
    resetBursaDistrictEngineCachesForTests();
    const orhaneliOnly = await supplementUludag17676LiveAndForecast({
      forceRefresh: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/sondurumlar/kar")) {
          return new Response(
            JSON.stringify([
              { istNo: 18083, il: "Bursa", ilce: "Orhaneli", istAd: "Orhaneli", karYukseklik: 2.5, veriZamani: "2026-12-02T15:00:00Z" }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    });
    expect(orhaneliOnly.liveSnowpackCm).toBeNull();

    const with19915 = await supplementUludag17676LiveAndForecast({
      forceRefresh: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/sondurumlar/kar")) {
          return new Response(
            JSON.stringify([
              { istNo: 18083, il: "Bursa", ilce: "Orhaneli", istAd: "Orhaneli", karYukseklik: 2.5, veriZamani: "2026-12-02T15:00:00Z" },
              { istNo: 19915, il: "Bursa", ilce: "Osmangazi", istAd: "ULUDAĞ TELEFERİK", karYukseklik: 19.0, veriZamani: "2026-12-02T15:00:00Z" }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    });
    expect(with19915.liveSnowpackCm).toBe(19);
  });

  it("H3 & H8: Bourgouin (2000) sleet (PA_neg <= -(46 + 0.66*PA_pos)) artık freezing_rain tarafından gölgelenmez ve hidrostatik katsayı 3.5× sıçrama yapmaz", () => {
    // Deep cold surface wedge (-6.8°C from 250m to 1100m -> PA_neg < -120 J/kg) beneath moderate warm nose (+2.6°C 1350m..1850m -> ME ~20-45 J/kg) -> SLEET!
    const sleetLevels: SoundingLevel[] = [
      { pressure: 950, altitudeM: 600, temperature: -6.2, dewPoint: -6.6, humidity: 96, windSpeedKt: 10, windDirection: 30 },
      { pressure: 900, altitudeM: 1050, temperature: -4.2, dewPoint: -4.7, humidity: 96, windSpeedKt: 14, windDirection: 40 },
      { pressure: 850, altitudeM: 1450, temperature: 2.6, dewPoint: 2.2, humidity: 97, windSpeedKt: 25, windDirection: 210 },
      { pressure: 800, altitudeM: 1900, temperature: 1.4, dewPoint: 1.0, humidity: 96, windSpeedKt: 28, windDirection: 220 },
      { pressure: 700, altitudeM: 2950, temperature: -6.5, dewPoint: -7.2, humidity: 94, windSpeedKt: 32, windDirection: 230 }
    ];
    const sleetRes = solveBourgouinSnowLine({
      elevationM: 250,
      surfaceTempC: -6.8,
      surfaceRhPct: 95,
      precipMmHr: 1.5,
      freezingLevelM: 1950,
      temp850hPa: 2.6,
      temp700hPa: -6.5,
      levels: sleetLevels
    });
    expect(sleetRes.meltingEnergyJkg).toBeGreaterThan(13.2);
    expect(sleetRes.refreezeEnergyJkg).toBeLessThanOrEqual(-(46 + 0.66 * sleetRes.meltingEnergyJkg));
    expect(sleetRes.columnPhase).toBe("sleet");

    // Shallow cold surface skin (-2.4°C from 250m to 650m -> PA_neg ~ -25..-45 J/kg) beneath strong warm nose (+4.5°C) -> FREEZING_RAIN!
    const fzraLevels: SoundingLevel[] = [
      { pressure: 950, altitudeM: 650, temperature: -1.8, dewPoint: -2.1, humidity: 98, windSpeedKt: 12, windDirection: 45 },
      { pressure: 900, altitudeM: 1050, temperature: 4.5, dewPoint: 4.1, humidity: 97, windSpeedKt: 22, windDirection: 205 },
      { pressure: 850, altitudeM: 1480, temperature: 3.2, dewPoint: 2.8, humidity: 97, windSpeedKt: 28, windDirection: 215 },
      { pressure: 700, altitudeM: 2980, temperature: -5.5, dewPoint: -6.2, humidity: 94, windSpeedKt: 34, windDirection: 225 }
    ];
    const fzraRes = solveBourgouinSnowLine({
      elevationM: 250,
      surfaceTempC: -2.4,
      surfaceRhPct: 96,
      precipMmHr: 1.5,
      freezingLevelM: 1900,
      temp850hPa: 3.2,
      temp700hPa: -5.5,
      levels: fzraLevels
    });
    expect(fzraRes.refreezeEnergyJkg).toBeLessThanOrEqual(-14);
    expect(fzraRes.refreezeEnergyJkg).toBeGreaterThan(-(46 + 0.66 * fzraRes.meltingEnergyJkg));
    expect(fzraRes.columnPhase).toBe("freezing_rain");
  });

  it("H6 & H7: Dinamik saatlik lapse rate işaret kuralı, low-cloud gece soğuması, soil_temperature_0cm null güvenliği ve Uludağ Alpin DEK (Karar 1A)", () => {
    // Dynamic lapse rate (+ = normal cooling, - = inversion)
    const normalSounding: SoundingLevel[] = [
      { pressure: 925, altitudeM: 800, temperature: -3.5, dewPoint: -4.2, humidity: 92, windSpeedKt: 16, windDirection: 10 },
      { pressure: 850, altitudeM: 1480, temperature: -8.0, dewPoint: -8.8, humidity: 92, windSpeedKt: 22, windDirection: 15 }
    ];
    const normalLapse = computeDynamicHourlySoundingLapseCPerKm(normalSounding, 1.0, 100, 6.0);
    expect(normalLapse).toBeGreaterThan(5.5);

    const invSounding: SoundingLevel[] = [
      { pressure: 925, altitudeM: 750, temperature: 2.5, dewPoint: -1.0, humidity: 78, windSpeedKt: 8, windDirection: 180 }
    ];
    const invLapse = computeDynamicHourlySoundingLapseCPerKm(invSounding, -2.0, 100, 6.0);
    expect(invLapse).toBeLessThan(0);

    // Thin high cirrus (`cloudCoverPct=92`, `cloudCoverLowPct=5`) must cool road/soil faster than thick low stratus (`cloudCoverLowPct=92`)
    const makeNightHour = (cloudCoverLowPct: number, soilTemp0cmC: number | null): SnowSimulationHourInput => ({
      timeIso: "2026-12-02T23:00",
      dateYmd: "2026-12-02",
      leadHour: 0,
      elevationM: 100,
      lat: 40.2308,
      lon: 29.0133,
      temp2mC: 0.5,
      rh2mPct: 82,
      wetBulbC: -0.5,
      windSpeedKmh: 5,
      windGustsKmh: 8,
      windDirDeg: 10,
      cloudCoverPct: 92,
      cloudCoverLowPct,
      soilTemp0cmC,
      verticalVelocity700Ms: 0.12,
      modelSnowDepthCm: 0,
      solarElevationDeg: -35,
      shortwaveWm2: 0,
      precipMmHr: 0,
      precipP90MmHr: 0,
      precipProbPct: 5,
      rawModelSnowfallCm: 0,
      precipPhase: "none",
      freezingLevelM: 180,
      temp850hPa: -8.0,
      temp700hPa: -16.0,
      capeJkg: 0,
      seaSurfaceTempC: 12.7,
      provinceCode: "TR-16",
      lapseRateCPerKm: 6.2
    });
    const cirrusRun = simulateCoupledSnowTimeline({
      hours: Array.from({ length: 6 }, (_, i) => ({ ...makeNightHour(5, null), leadHour: i }))
    });
    const stratusRun = simulateCoupledSnowTimeline({
      hours: Array.from({ length: 6 }, (_, i) => ({ ...makeNightHour(92, null), leadHour: i }))
    });
    expect(Number.isFinite(cirrusRun[5].roadTempC)).toBe(true);
    expect(cirrusRun[5].roadTempC).toBeLessThan(stratusRun[5].roadTempC);

    // Karar 1A: Uludağ (1850 m) activates Alpin DEK under northerly cold T700 flow while İnegöl remains `none`
    expect(resolveBursaDistrictProfile("bursa-uludag-tr").waterBodies).toEqual(["MARMARA_SEA"]);
    expect(resolveBursaDistrictProfile("tr-16-inegol").waterBodies).toEqual([]);
    const uludagDek = evaluateSeaEffectSnow({
      lat: 40.1069,
      lon: 29.1292,
      elevationM: 1850,
      provinceCode: "TR-16",
      locationId: "bursa-uludag-tr",
      seaSurfaceTempC: 12.7,
      temp850hPa: -9.0,
      temp700hPa: -13.5, // SST - T700 = 26.2°C >= 22.5°C -> heavy_dek!
      surfaceTempC: -4.5,
      windSpeedKmh: 28,
      windDirDeg: 15,
      precipMmHr: 1.8
    });
    expect(uludagDek.status).toBe("heavy_dek");

    const inegolDek = evaluateSeaEffectSnow({
      lat: 40.0781,
      lon: 29.5133,
      elevationM: 295,
      provinceCode: "TR-16",
      locationId: "tr-16-inegol",
      seaSurfaceTempC: 12.7,
      temp850hPa: -9.0,
      temp700hPa: -13.5,
      surfaceTempC: -1.0,
      windSpeedKmh: 28,
      windDirDeg: 15,
      precipMmHr: 1.8
    });
    expect(inegolDek.status).toBe("none");
  });

  it("H4, H5, H7 Sözleşme & 11 Kilitli Bursa Dosyası SHA-256 Değişmezlik Kilidi", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const weatherSrc = fs.readFileSync(path.join(repoRoot, "lib/weather.ts"), "utf8");

    // H7: All 4 new forecastUrl vars wired
    expect(weatherSrc).toContain('"vertical_velocity_700hPa"');
    expect(weatherSrc).toContain('"snow_depth"');
    expect(weatherSrc).toContain('"soil_temperature_0cm"');
    expect(weatherSrc).toContain('"cloud_cover_low"');
    expect(weatherSrc).toContain("hourModelSnowfallCmByTime");

    // H4: `bursa-tr` ensemble shift no longer skipped
    expect(weatherSrc).not.toContain("if (!isCanonicalBursaCenter && rawEnsTMembers");

    // H5: Double radar blend removed from `fusePrecipitationHour`
    expect(weatherSrc).not.toContain("radarHourMeanMm ?? nowcastHourlyPrecipMm");

    // 11 frozen Bursa files SHA-256 lock
    const verifyOut = execFileSync(
      process.execPath,
      [path.join(repoRoot, "scripts/verify-bursa-immutability.mjs")],
      { cwd: repoRoot, encoding: "utf8" }
    );
    expect(verifyOut).toContain("[SHA256-OK]");
  });
});
