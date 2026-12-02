import { describe, expect, it } from "vitest";
import {
  buildBursaMicrogrid2dUrl,
  BURSA_MICROGRID_16_NODES,
  fuseMicrogridWithMgmDistrictConsensus,
  parseBursaMicrogrid2dResponse,
  sampleBursaMicrogrid2dAtPoint
} from "../lib/bursa-microgrid-2d";
import {
  computeBursaDualSeaFetchKm,
  computeSnowpackLatentFluxWh,
  evaluateBursaDualSeaDekAndSeederFeeder,
  LATENT_LV_OVER_LF_RATIO,
  solveUnifiedDiabaticCollapse
} from "../lib/bursa-cryosphere-physics";
import {
  buildSynopticStreamKey,
  SYNOPTIC_STREAM_POLICY
} from "../lib/synoptic-cube";
import {
  simulateCoupledSnowTimeline,
  solveBourgouinSnowLine
} from "../lib/snow-and-lightning-engine";
import { BURSA_CRYOSPHERE_22_POINTS } from "../lib/bursa-cryosphere-tomography";
import fs from "node:fs";
import path from "node:path";

describe("ATMOS Cryosphere v6.2 — Faz K2: 16-Node 2D Microgrid, Dual-Sea Ray-Cast DEK, Seeder-Feeder, Unified L_v+L_f & Latent Snowpack Budget", () => {
  it("1. 16-Node Bursa 2D Microgrid uses ICON-EU + ECMWF IFS under ONE shared Upstash synoptic key (`bursaOnly: true`)", () => {
    expect(BURSA_MICROGRID_16_NODES).toHaveLength(16);
    expect(BURSA_MICROGRID_16_NODES[0]).toMatchObject({
      id: "osmangazi-ova",
      lat: 40.2308,
      lon: 29.0133,
      elevationM: 100
    });
    const nodeIds = new Set(BURSA_MICROGRID_16_NODES.map((n) => n.id));
    expect(nodeIds.has("durdane-gecidi")).toBe(true);
    expect(nodeIds.has("mezitler-d200")).toBe(true);
    expect(nodeIds.has("uludag-zirve")).toBe(true);

    // URL check: ICON-EU 7km + ECMWF IFS 9km, 120h (forecast_days=5), 6 vars
    const url = new URL(buildBursaMicrogrid2dUrl());
    expect(url.searchParams.get("models")).toBe("icon_eu,ecmwf_ifs025");
    expect(url.searchParams.get("forecast_days")).toBe("5");
    expect(url.searchParams.get("hourly")).toBe(
      "temperature_2m,dew_point_2m,precipitation,snowfall,wind_speed_10m,wind_direction_10m"
    );

    // Single shared Upstash key across canonical bursa-tr AND all Bursa districts; null outside TR-16!
    expect(SYNOPTIC_STREAM_POLICY["bursa-microgrid-2d"]).toMatchObject({
      freshMs: 3 * 3600_000,
      staleMs: 12 * 3600_000,
      bursaOnly: true
    });
    const keyCanon = buildSynopticStreamKey("bursa-microgrid-2d", {
      provinceCode: "TR-16",
      id: "bursa-tr",
      lat: 40.2308,
      lon: 29.0133,
      elevationM: 100,
      isCanonicalBursaCenter: true
    });
    const keyUludag = buildSynopticStreamKey("bursa-microgrid-2d", {
      provinceCode: "TR-16",
      id: "bursa-uludag-tr",
      district: "Uludağ",
      lat: 40.1069,
      lon: 29.1292,
      elevationM: 1850,
      isCanonicalBursaCenter: false
    });
    const keyIstanbul = buildSynopticStreamKey("bursa-microgrid-2d", {
      provinceCode: "TR-34",
      id: "istanbul-tr",
      lat: 41.0082,
      lon: 28.9784,
      elevationM: 40
    });
    expect(keyCanon).toBe("atmos:v5:syn:bursa-microgrid-2d:bursa-tr16");
    expect(keyUludag).toBe("atmos:v5:syn:bursa-microgrid-2d:bursa-tr16");
    expect(keyIstanbul).toBeNull();

    // Parse 16-node ICON-EU + ECMWF IFS payload & sample spatially
    const times = ["2026-01-18T00:00", "2026-01-18T01:00"];
    const mockRaw = BURSA_MICROGRID_16_NODES.map((n, idx) => ({
      hourly: {
        time: times,
        temperature_2m_icon_eu: [2.0 - n.elevationM * 0.006, 1.5 - n.elevationM * 0.006],
        temperature_2m_ecmwf_ifs025: [3.0 - n.elevationM * 0.006, 2.5 - n.elevationM * 0.006],
        dew_point_2m_icon_eu: [0.5 - n.elevationM * 0.005, 0.2 - n.elevationM * 0.005],
        dew_point_2m_ecmwf_ifs025: [1.0 - n.elevationM * 0.005, 0.8 - n.elevationM * 0.005],
        precipitation_icon_eu: [idx === 15 ? 4.0 : 1.0, 2.0],
        precipitation_ecmwf_ifs025: [idx === 15 ? 2.0 : 0.5, 1.0],
        snowfall_icon_eu: [idx === 15 ? 4.5 : 0.4, 1.2],
        snowfall_ecmwf_ifs025: [idx === 15 ? 2.5 : 0.2, 0.8],
        wind_speed_10m_icon_eu: [24, 22],
        wind_speed_10m_ecmwf_ifs025: [18, 20],
        wind_direction_10m_icon_eu: [320, 325],
        wind_direction_10m_ecmwf_ifs025: [330, 335]
      }
    }));
    const parsed = parseBursaMicrogrid2dResponse(mockRaw, Date.UTC(2026, 0, 18, 0, 0));
    expect(parsed).not.toBeNull();
    expect(parsed!.nodes).toHaveLength(16);
    expect(parsed!.modelsUsed).toEqual(expect.arrayContaining(["icon_eu", "ecmwf_ifs025"]));

    const uludagSample = sampleBursaMicrogrid2dAtPoint({
      grid: parsed,
      lat: 40.1069,
      lon: 29.1292,
      elevationM: 1850,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      utcHourKey: "2026-01-18T00:00"
    });
    expect(uludagSample).not.toBeNull();
    expect(uludagSample!.sourceNodeIds[0]).toBe("uludag-zirve");
    expect(uludagSample!.precipMmHr).toBeGreaterThan(2.5);
    expect(uludagSample!.snowfallCmHr).toBeGreaterThan(2.5);

    const fusedWet = fuseMicrogridWithMgmDistrictConsensus({
      microgridPrecipMmHr: 3.2,
      baseNwpPrecipMmHr: 1.6,
      mgmDailyDay: {
        dateYmd: "2026-01-18",
        dayOffset: 0,
        tempMinC: -6,
        tempMaxC: -1,
        rhMinPct: 75,
        rhMaxPct: 95,
        windSpeedKmh: 22,
        windDirDeg: 325,
        wxCode: "K",
        isWet: true,
        deltaMinVs17116C: -6,
        deltaMaxVs17116C: -6
      },
      spatialWetNodeCount: 5
    });
    expect(fusedWet.mgmAligned).toBe(true);
    expect(fusedWet.fusedPrecipMmHr).toBeGreaterThan(2.2);
  });

  it("2. Ray-Cast Dual-Sea Fetch honors Armutlu/Kapıdağ land masks, RED-03 İznik zero-DEK lock, wind shear, w_700 DGZ & Uludağ Seeder-Feeder", () => {
    // 17116 Osmangazi open NW corridor (315°) vs Armutlu-blocked NNE (010°)
    const osmNw = computeBursaDualSeaFetchKm(40.2308, 29.0133, 315);
    const osmNne = computeBursaDualSeaFetchKm(40.2308, 29.0133, 10);
    expect(osmNw.marmaraFetchKm).toBeGreaterThanOrEqual(40);
    expect(osmNne.blockedByArmutlu).toBe(true);
    expect(osmNw.marmaraFetchKm).toBeGreaterThan(osmNne.marmaraFetchKm + 15);

    // Karacabey straight N (355°) open Marmara fetch
    const karacabeyN = computeBursaDualSeaFetchKm(40.213, 28.361, 355);
    expect(karacabeyN.marmaraFetchKm).toBeGreaterThanOrEqual(50);

    // İnegöl / Yenişehir / İznik NNE corridor (015°): West Black Sea fetch, İznik Lake = 0 DEK!
    const inegolNne = computeBursaDualSeaFetchKm(40.078, 29.513, 15);
    expect(inegolNne.westBlackSeaFetchKm).toBeGreaterThanOrEqual(80);
    expect(inegolNne.marmaraFetchKm).toBeLessThanOrEqual(15);

    const iznikSouthShore = computeBursaDualSeaFetchKm(40.37, 29.52, 0);
    expect(iznikSouthShore.iznikLakeModerationKm).toBeGreaterThan(0);
    // İznik Lake never creates fake Marmara fetch
    expect(iznikSouthShore.marmaraFetchKm).toBeLessThanOrEqual(15);

    // Uludağ 1850 m Alpin Dual-Sea DEK (Decision 1A) + w_700 DGZ ascent + Seeder-Feeder
    const uludagAligned = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: 40.1069,
      lon: 29.1292,
      elevationM: 1850,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      isUludagSummit: true,
      allowDek: true,
      wind850DirDeg: 320,
      wind850SpeedKt: 26,
      wind700DirDeg: 325,
      wind700SpeedKt: 34,
      temp850C: -9.5,
      temp700C: -16.0,
      marmaraSstC: 11.5,
      westBlackSeaSstC: 10.0,
      verticalVelocity700Ms: 0.14,
      rh850Pct: 92,
      basePrecipMmHr: 2.0
    });
    expect(["strong", "extreme"]).toContain(uludagAligned.dekTier);
    expect(uludagAligned.dgzAscentFactor).toBeGreaterThan(1.15);
    expect(uludagAligned.seederFeederMultiplier).toBeGreaterThan(1.2);
    expect(uludagAligned.combinedPrecipMultiplier).toBeGreaterThan(1.4);
    expect(uludagAligned.crystalFallSpeedMs).toBe(0.65); // Dendrites in DGZ (-16°C)

    // Strong directional shear (80°) damps DEK vs aligned flow
    const uludagSheared = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: 40.1069,
      lon: 29.1292,
      elevationM: 1850,
      subBasin: "SOUTH_ULUDAG_MOUNTAIN",
      isUludagSummit: true,
      allowDek: true,
      wind850DirDeg: 320,
      wind850SpeedKt: 26,
      wind700DirDeg: 40, // 80° shear!
      wind700SpeedKt: 34,
      temp850C: -9.5,
      temp700C: -16.0,
      marmaraSstC: 11.5,
      westBlackSeaSstC: 10.0,
      verticalVelocity700Ms: -0.08, // Subsidence!
      rh850Pct: 92,
      basePrecipMmHr: 2.0
    });
    expect(uludagSheared.dekPrecipMultiplier).toBeLessThan(uludagAligned.dekPrecipMultiplier);
    expect(uludagSheared.dgzAscentFactor).toBeLessThan(1.0);

    // Interior basin with `allowDek: false` (RED-01 / Decision 1A lock) MUST have dekTier="none"
    const inegolLocked = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: 40.078,
      lon: 29.513,
      elevationM: 295,
      subBasin: "EAST_YENISEHIR_INEGOL",
      allowDek: false,
      wind850DirDeg: 15,
      wind850SpeedKt: 22,
      temp850C: -10.0,
      temp700C: -16.0,
      marmaraSstC: 12.0,
      westBlackSeaSstC: 10.5
    });
    expect(inegolLocked.dekTier).toBe("none");
    expect(inegolLocked.dekPrecipMultiplier).toBe(1.0);
  });

  it("3. Unified Closed-Form L_v + L_f Diabatic Collapse gates warm rain and computes exact SWE_flip & rainToSnowFlipIso", () => {
    // Warm summer rain (no ice nucleation aloft): 0 m diabatic snow-line drop!
    const summerRain = solveUnifiedDiabaticCollapse({
      surfaceTempC: 18,
      wetBulbC: 15,
      dewPointC: 13,
      precipMmHr: 12,
      temp850C: 11,
      temp700C: 2
    });
    expect(summerRain.iceNucleationActive).toBe(false);
    expect(summerRain.diabaticSnowLineDropM).toBe(0);
    expect(summerRain.sweFlipMm).toBeNull();
    expect(summerRain.rainToSnowFlipIso).toBeNull();

    // Heavy cold winter rain near freezing with active ice nucleation (`T_700 = -11°C`)
    const winterFlip = solveUnifiedDiabaticCollapse({
      surfaceTempC: 3.1,
      wetBulbC: 1.8,
      dewPointC: 0.4,
      precipMmHr: 5.5,
      temp850C: -2.2,
      temp700C: -11.0,
      lapseRateCPerKm: 6.2,
      currentHourIso: "2026-01-18T12:00:00.000Z"
    });
    expect(winterFlip.iceNucleationActive).toBe(true);
    expect(winterFlip.diabaticSnowLineDropM).toBeGreaterThan(100);
    expect(winterFlip.diabaticSnowLineDropM).toBeLessThanOrEqual(420);
    expect(winterFlip.sweFlipMm).not.toBeNull();
    expect(winterFlip.rainToSnowFlipMinutes).not.toBeNull();
    expect(winterFlip.rainToSnowFlipMinutes!).toBeLessThanOrEqual(180);
    expect(winterFlip.rainToSnowFlipIso).not.toBeNull();

    // Deep warm nose (+4.5°C) strongly resists collapse
    const warmNoseCase = solveUnifiedDiabaticCollapse({
      surfaceTempC: 3.1,
      wetBulbC: 1.8,
      dewPointC: 0.4,
      precipMmHr: 5.5,
      temp850C: -2.2,
      temp700C: -11.0,
      warmNoseMaxC: 4.5,
      lapseRateCPerKm: 6.2
    });
    expect(warmNoseCase.diabaticSnowLineDropM).toBeLessThan(
      winterFlip.diabaticSnowLineDropM * 0.4
    );
  });

  it("4. Latent Condensation / Sublimation Snowpack Energy Budget (`L_v = 7.5 × L_f`) accelerates humid Lodos melt vs dry cold sublimation", () => {
    expect(LATENT_LV_OVER_LF_RATIO).toBeCloseTo(7.485, 2);

    const humidLodos = computeSnowpackLatentFluxWh({
      temp2mC: 8.5,
      rhPct: 88,
      windSpeedKmh: 36
    });
    expect(humidLodos.regime).toBe("CONDENSATION_MELT");
    expect(humidLodos.vaporGradientHpa).toBeGreaterThan(3.0);
    expect(humidLodos.latentHeatFluxWm2).toBeGreaterThan(50);

    const dryColdAir = computeSnowpackLatentFluxWh({
      temp2mC: 1.2,
      rhPct: 35,
      windSpeedKmh: 28
    });
    expect(dryColdAir.regime).toBe("SUBLIMATION_COOLING");
    expect(dryColdAir.vaporGradientHpa).toBeLessThan(-3.0);
    expect(dryColdAir.latentHeatFluxWm2).toBeLessThan(-25);

    // Coupled simulation proof: 20 cm initial snowpack melts dramatically faster in humid Lodos (RH=90%) than dry air (RH=30%) at identical T=+5°C!
    const makeHours = (rh2mPct: number) =>
      Array.from({ length: 12 }, (_, idx) => ({
        timeIso: `2026-01-20T${String(idx).padStart(2, "0")}:00`,
        dateYmd: "2026-01-20",
        leadHour: idx,
        elevationM: 1850,
        lat: 40.1069,
        lon: 29.1292,
        temp2mC: 5.0,
        rh2mPct,
        wetBulbC: rh2mPct >= 80 ? 4.2 : 0.8,
        windSpeedKmh: 35,
        windGustsKmh: 50,
        windDirDeg: 210,
        cloudCoverPct: 80,
        cloudCoverLowPct: 75,
        solarElevationDeg: 10,
        shortwaveWm2: 80,
        precipMmHr: 0,
        precipP90MmHr: 0,
        precipProbPct: 10,
        rawModelSnowfallCm: 0,
        precipPhase: "none" as const,
        freezingLevelM: 2500,
        temp850hPa: 8.0,
        temp700hPa: -2.0,
        capeJkg: 0,
        seaSurfaceTempC: 12.0,
        provinceCode: "TR-16" as const
      }));

    const outHumid = simulateCoupledSnowTimeline({
      hours: makeHours(90),
      initialSnowpackCm: 25,
      provinceCode: "TR-16"
    });
    const outDry = simulateCoupledSnowTimeline({
      hours: makeHours(30),
      initialSnowpackCm: 25,
      provinceCode: "TR-16"
    });
    expect(outHumid[11].snowpackDepthCm).toBeLessThan(outDry[11].snowpackDepthCm - 2.0);
  });

  it("5. Audit-Verified Edge Cases: Southerly Lodos 210° zero sea fetch across all 22 points, real 11p capping inversion damping, Magnus dew-point flip ISO & circuit-breaker wiring", () => {
    // Southerly Lodos (210°): ALL 22 Bursa points have 0 km West Black Sea fetch, <= 5 km harbor-tip Marmara crossing (Gemlik gulf head), and strictly `dekTier: "none"`!
    for (const pt of BURSA_CRYOSPHERE_22_POINTS) {
      const lodosFetch = computeBursaDualSeaFetchKm(pt.lat, pt.lon, 210);
      expect(lodosFetch.marmaraFetchKm).toBeLessThanOrEqual(5);
      expect(lodosFetch.westBlackSeaFetchKm).toBe(0);
      const lodosDek = evaluateBursaDualSeaDekAndSeederFeeder({
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.elevationM,
        subBasin: pt.subBasin,
        allowDek: true,
        wind850DirDeg: 210,
        wind850SpeedKt: 28,
        temp850C: -6.0,
        marmaraSstC: 12.0,
        westBlackSeaSstC: 10.5
      });
      expect(lodosDek.dekTier).toBe("none");
      expect(lodosDek.seederFeederMultiplier).toBe(1.0);
    }

    // Real 11p sounding capping inversion at ~1050 m damps DEK vs deep convective column (~3200 m)
    const shallowCapSounding = [
      { pressure: 1000, altitudeM: 120, temperature: 1.5, dewPoint: 0.5, humidity: 92, windSpeedKt: 11, windDirection: 320 },
      { pressure: 925, altitudeM: 780, temperature: -3.5, dewPoint: -4.2, humidity: 94, windSpeedKt: 17, windDirection: 320 },
      { pressure: 900, altitudeM: 1050, temperature: -5.2, dewPoint: -6.0, humidity: 92, windSpeedKt: 19, windDirection: 320 },
      { pressure: 850, altitudeM: 1500, temperature: -4.8, dewPoint: -12.0, humidity: 50, windSpeedKt: 22, windDirection: 320 },
      { pressure: 700, altitudeM: 3000, temperature: -12.0, dewPoint: -22.0, humidity: 40, windSpeedKt: 27, windDirection: 320 }
    ];
    const deepConvSounding = [
      { pressure: 1000, altitudeM: 120, temperature: 1.5, dewPoint: 0.5, humidity: 92, windSpeedKt: 11, windDirection: 320 },
      { pressure: 925, altitudeM: 780, temperature: -3.5, dewPoint: -4.2, humidity: 94, windSpeedKt: 17, windDirection: 320 },
      { pressure: 850, altitudeM: 1500, temperature: -8.5, dewPoint: -9.0, humidity: 94, windSpeedKt: 22, windDirection: 320 },
      { pressure: 700, altitudeM: 3000, temperature: -18.5, dewPoint: -19.2, humidity: 90, windSpeedKt: 27, windDirection: 320 }
    ];
    const shallowRes = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: 40.2308,
      lon: 29.0133,
      elevationM: 100,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      allowDek: true,
      wind850DirDeg: 315,
      wind850SpeedKt: 22,
      temp850C: -8.5,
      temp700C: -16.0,
      marmaraSstC: 11.5,
      westBlackSeaSstC: 10.0,
      soundingLevels: shallowCapSounding
    });
    const deepRes = evaluateBursaDualSeaDekAndSeederFeeder({
      lat: 40.2308,
      lon: 29.0133,
      elevationM: 100,
      subBasin: "CENTRAL_OVA_FOOTHILL",
      allowDek: true,
      wind850DirDeg: 315,
      wind850SpeedKt: 22,
      temp850C: -8.5,
      temp700C: -16.0,
      marmaraSstC: 11.5,
      westBlackSeaSstC: 10.0,
      soundingLevels: deepConvSounding
    });
    expect(shallowRes.inversionHeightM).toBeLessThan(1300);
    expect(deepRes.inversionHeightM).toBeGreaterThan(2400);
    expect(shallowRes.dekPrecipMultiplier).toBeLessThan(deepRes.dekPrecipMultiplier);

    // solveBourgouinSnowLine exposes sweFlipMm & rainToSnowFlipIso from unified L_v + L_f collapse
    const bourgRes = solveBourgouinSnowLine({
      elevationM: 100,
      surfaceTempC: 3.0,
      surfaceRhPct: 82,
      precipMmHr: 5.5,
      freezingLevelM: 650,
      temp850hPa: -2.5,
      temp700hPa: -11.5,
      currentHourIso: "2026-01-20T12:00:00.000Z"
    });
    expect(bourgRes.diabaticSnowLineDropM).toBeGreaterThan(80);
    expect(bourgRes.sweFlipMm).not.toBeNull();
    expect(bourgRes.rainToSnowFlipIso).not.toBeNull();

    // Verify weather.ts passes `soundingLevels: dekSounding11p` & microgrid trips Open-Meteo circuit breaker
    const weatherSrc = fs.readFileSync(path.join(process.cwd(), "lib", "weather.ts"), "utf8");
    const microSrc = fs.readFileSync(
      path.join(process.cwd(), "lib", "bursa-microgrid-2d.ts"),
      "utf8"
    );
    expect(weatherSrc).toContain("soundingLevels: dekSounding11p");
    expect(microSrc).toContain("tripOpenMeteoHostCircuit(");
  });
});
