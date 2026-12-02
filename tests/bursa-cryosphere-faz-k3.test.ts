import { describe, expect, it } from "vitest";
import {
  buildMemberKeyPairedEnsembleColumns,
  classifySnowCrystalHabit,
  computeUludagPowderScore,
  computeWetSnowStructuralLoadKgM2,
  evaluateJointHourlyEnsembleSnow,
  readPairedEnsembleRowAtHour,
  simulateJoint212MemberQuantumSnow,
  type PairedEnsembleMemberSample,
  type QuantumSnowTimelineHourInput
} from "../lib/bursa-quantum-snow";
import { simulateCoupledSnowTimeline } from "../lib/snow-and-lightning-engine";

describe("ATMOS Cryosphere v6.2 — Faz K3: memberKey-Aligned 212-Member (T_k, P_k) Quantum Snow Simulator", () => {
  it("1. buildMemberKeyPairedEnsembleColumns aligns (T_k, P_k) strictly by memberKey regardless of key order or orphan columns", () => {
    const shuffledHourly: Record<string, unknown> = {
      time: ["2026-01-18T00:00", "2026-01-18T01:00"],
      precipitation_member02_gefs: [4.0, 2.0],
      temperature_2m_orphan_only_temp: [-5.0, -6.0],
      temperature_2m_member01_ecmwf_ifs025: [-2.0, -3.0],
      precipitation_orphan_only_precip: [9.0, 9.0],
      temperature_2m_member02_gefs: [8.0, 7.0],
      precipitation_member01_ecmwf_ifs025: [0.0, 0.5]
    };

    const paired = buildMemberKeyPairedEnsembleColumns(shuffledHourly, (k) =>
      k.includes("ecmwf_ifs025") ? 1.35 : k.includes("gefs") ? 0.7 : 1.0
    );
    expect(paired).toHaveLength(2);

    const row0 = readPairedEnsembleRowAtHour(paired, 0, 0.5)!;
    expect(row0).toHaveLength(2);
    const m1 = row0.find((m) => m.memberKey === "member01_ecmwf_ifs025")!;
    const m2 = row0.find((m) => m.memberKey === "member02_gefs")!;
    expect(m1).toMatchObject({ tempC: -1.5, precipMmHr: 0, weight: 1.35 });
    expect(m2).toMatchObject({ tempC: 8.5, precipMmHr: 4.0, weight: 0.7 });
  });

  it("2. Eliminates the marginal-product bug P(precip) × P(cold) in BOTH evaluateJointHourlyEnsembleSnow and simulateCoupledSnowTimeline", () => {
    // Adversarial bimodal ensemble: 20 members are COLD & DRY (-3°C, 0 mm/h),
    // 20 members are WARM & WET (+8°C, 4.0 mm/h). True joint snow probability = EXACTLY 0%!
    const antiCorrelatedPairs: PairedEnsembleMemberSample[] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        memberKey: `cold_dry_${i}`,
        weight: 1.0,
        tempC: -3.0,
        precipMmHr: 0
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        memberKey: `warm_wet_${i}`,
        weight: 1.0,
        tempC: 8.0,
        precipMmHr: 4.0
      }))
    ];

    const jointAnti = evaluateJointHourlyEnsembleSnow({
      pairedMembers: antiCorrelatedPairs,
      rh2mPct: 88,
      windSpeedKmh: 15,
      soilTempC: 0.5,
      baseSlr: 12
    })!;
    expect(jointAnti.matchedMemberCount).toBe(40);
    expect(jointAnti.jointAirSnowProbPct).toBe(0);
    expect(jointAnti.airSnowP90Cm).toBe(0);
    expect(jointAnti.groundSnowP90Cm).toBe(0);

    // Verify coupled timeline ALSO produces 0% airSnowProbPct & 0 cm P90 (no marginal hallucination!)
    const coupledAnti = simulateCoupledSnowTimeline({
      hours: [
        {
          timeIso: "2026-01-18T12:00",
          dateYmd: "2026-01-18",
          leadHour: 0,
          elevationM: 100,
          lat: 40.2308,
          lon: 29.0133,
          temp2mC: 2.5,
          tempP10C: -3.0, // Cold tail from dry members!
          tempP90C: 8.0,
          rh2mPct: 88,
          wetBulbC: 1.9,
          windSpeedKmh: 15,
          windGustsKmh: 22,
          windDirDeg: 315,
          cloudCoverPct: 85,
          solarElevationDeg: 20,
          shortwaveWm2: 60,
          precipMmHr: 2.0,
          precipP90MmHr: 4.0, // Wet tail from warm members!
          precipProbPct: 50,
          rawModelSnowfallCm: 0,
          precipPhase: "rain",
          freezingLevelM: 900,
          temp850hPa: -2.0,
          temp700hPa: -10.0,
          capeJkg: 0,
          seaSurfaceTempC: 12.0,
          provinceCode: "TR-16",
          ensembleTempMembersC: antiCorrelatedPairs.map((m) => m.tempC),
          ensemblePairedMembers: antiCorrelatedPairs
        }
      ],
      provinceCode: "TR-16"
    });
    expect(coupledAnti[0].airSnowProbPct).toBe(0);
    expect(coupledAnti[0].airSnowP90Cm).toBe(0);
    expect(coupledAnti[0].groundSnowP90Cm).toBe(0);

    // Positive correlated control: 20 members COLD & WET (-2°C, 3.0 mm/h) + 20 WARM & DRY (+6°C, 0 mm/h)
    const correlatedPairs: PairedEnsembleMemberSample[] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        memberKey: `cold_wet_${i}`,
        weight: 1.0,
        tempC: -2.0,
        precipMmHr: 3.0
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        memberKey: `warm_dry_${i}`,
        weight: 1.0,
        tempC: 6.0,
        precipMmHr: 0
      }))
    ];
    const jointCorr = evaluateJointHourlyEnsembleSnow({
      pairedMembers: correlatedPairs,
      rh2mPct: 90,
      windSpeedKmh: 15,
      soilTempC: -0.5,
      baseSlr: 12
    })!;
    expect(jointCorr.jointAirSnowProbPct).toBe(50);
    expect(jointCorr.airSnowP90Cm).toBeGreaterThan(2.5);
  });

  it("3. 212-Member Quantum Snow Simulator computes P10/P50/P90, P(>=1/5/15/30 cm), ±0.5°C Knife-Edge ∂Kar/∂T & sub-hourly asphaltStickIso", () => {
    // 212 matched members over a 72h Bursa storm (temperatures spanning -3°C..+2°C across 212 members)
    const hours: QuantumSnowTimelineHourInput[] = Array.from({ length: 72 }, (_, hIdx) => {
      const isStormWindow = hIdx >= 6 && hIdx < 30;
      const pairedMembers: PairedEnsembleMemberSample[] = Array.from({ length: 212 }, (_, mIdx) => {
        const frac = mIdx / 211; // 0 = coldest/wettest, 1 = warmest/driest
        return {
          memberKey: `m_${String(mIdx).padStart(3, "0")}`,
          weight: mIdx < 50 ? 1.35 : 1.0,
          tempC: Number((-2.8 + frac * 4.2).toFixed(2)),
          precipMmHr: isStormWindow ? Number((2.6 - frac * 2.0).toFixed(2)) : 0
        };
      });
      // Knife-edge deterministic center right at +0.7°C (T=0.9°C, RH=88% -> Tw ≈ +0.35°C)
      return {
        timeIso: `2026-01-20T${String(hIdx % 24).padStart(2, "0")}:00:00.000Z`,
        leadHour: hIdx,
        temp2mC: 0.9,
        rh2mPct: 88,
        wetBulbC: 0.35,
        windSpeedKmh: 18,
        precipMmHr: isStormWindow ? 1.8 : 0,
        soilTempC: 0.3,
        roadTempC: hIdx >= 8 ? -0.2 : 1.2,
        roadSnowDepthCm: hIdx >= 9 ? 0.6 : hIdx === 8 ? 0.1 : 0,
        groundSnowCm: isStormWindow ? 0.8 : 0,
        snowpackDepthCm: hIdx >= 6 ? Math.min(22, (hIdx - 5) * 0.7) : 0,
        slr: 12,
        temp700C: -15.0,
        capeJkg: 25,
        verticalVelocity700Ms: 0.12,
        isDekActive: true,
        pairedMembers
      };
    });

    const summary = simulateJoint212MemberQuantumSnow(hours);
    expect(summary.matchedMemberCount).toBe(212);

    // P10 <= P50 <= P90 & monotonic threshold probabilities
    expect(summary.horizon72h.p10Cm).toBeLessThanOrEqual(summary.horizon72h.p50Cm);
    expect(summary.horizon72h.p50Cm).toBeLessThanOrEqual(summary.horizon72h.p90Cm);
    expect(summary.horizon72h.p90Cm).toBeGreaterThan(15);
    expect(summary.horizon72h.probGe1CmPct).toBeGreaterThanOrEqual(summary.horizon72h.probGe5CmPct);
    expect(summary.horizon72h.probGe5CmPct).toBeGreaterThanOrEqual(summary.horizon72h.probGe15CmPct);
    expect(summary.horizon72h.probGe15CmPct).toBeGreaterThanOrEqual(summary.horizon72h.probGe30CmPct);

    // ±0.5°C Knife-Edge Derivative (∂Kar/∂T)
    expect(summary.knifeEdge72h.snowAtMinus05Cm).toBeGreaterThan(summary.knifeEdge72h.snowAtBaseCm);
    expect(summary.knifeEdge72h.snowAtBaseCm).toBeGreaterThan(summary.knifeEdge72h.snowAtPlus05Cm);
    expect(summary.knifeEdge72h.deltaCmPerDegC).toBeGreaterThanOrEqual(2.0);
    expect(summary.knifeEdge72h.isKnifeEdge).toBe(true);

    // Sub-hourly asphalt sticking minute between hour 8 (0.1 cm) and hour 9 (0.6 cm) -> ~12 min into hour 9!
    expect(summary.asphaltStickIso).not.toBeNull();
    expect(summary.asphaltStickLeadMinutes).toBeGreaterThanOrEqual(9 * 60);
    expect(summary.asphaltStickLeadMinutes).toBeLessThan(10 * 60);
  });

  it("4. Classifies all 5 crystal habits, wet snow load (kg/m²) & Uludağ Powder Score (0..100)", () => {
    expect(classifySnowCrystalHabit({ temp2mC: -4, wetBulbC: -4.5, temp700C: -15 }).habit).toBe("dendrite");
    expect(classifySnowCrystalHabit({ temp2mC: -3, wetBulbC: -3.5, temp700C: -10 }).habit).toBe("plate");
    expect(classifySnowCrystalHabit({ temp2mC: -2, wetBulbC: -2.2, temp700C: -6 }).habit).toBe("needle");
    expect(classifySnowCrystalHabit({ temp2mC: 0.6, wetBulbC: 0.1, temp700C: -10 }).habit).toBe("wet_aggregate");
    expect(
      classifySnowCrystalHabit({ temp2mC: -1, wetBulbC: -1.5, temp700C: -14, capeJkg: 140 }).habit
    ).toBe("graupel");

    // Wet snow structural load (kg/m²)
    const heavyWet = computeWetSnowStructuralLoadKgM2({
      snowpackDepthCm: 42,
      slr: 7,
      wetBulbC: 0.2
    });
    expect(heavyWet.loadKgM2).toBeGreaterThanOrEqual(60);
    expect(heavyWet.risk).toBe("critical");

    const lightDry = computeWetSnowStructuralLoadKgM2({
      snowpackDepthCm: 10,
      slr: 16,
      wetBulbC: -4.0
    });
    expect(lightDry.loadKgM2).toBeLessThan(10);
    expect(lightDry.risk).toBe("low");

    // Uludağ Powder Score (0..100)
    const epicPowder = computeUludagPowderScore({
      freshSnow24hCm: 32,
      snowpackDepthCm: 85,
      meanSlr: 17,
      temp2mC: -5.5,
      windSpeedKmh: 16,
      habit: "dendrite"
    });
    expect(epicPowder.score).toBeGreaterThanOrEqual(82);
    expect(epicPowder.labelTr).toBe("Efsane Toz Kar");

    const windCrustedWet = computeUludagPowderScore({
      freshSnow24hCm: 8,
      snowpackDepthCm: 25,
      meanSlr: 7.5,
      temp2mC: 1.5,
      windSpeedKmh: 65,
      habit: "wet_aggregate"
    });
    expect(windCrustedWet.score).toBeLessThan(epicPowder.score - 45);
  });

  it("5. Audit-Verified Edge Cases: Freezing-rain warm-nose suppression (0% phantom snow) & timezone-invariant local ISO asphaltStickIso", () => {
    // Freezing rain with sub-zero surface (-1.5°C) + warm nose aloft (columnPhase="freezing_rain", ME=38 J/kg)
    const coldWetMembers: PairedEnsembleMemberSample[] = Array.from({ length: 20 }, (_, i) => ({
      memberKey: `m_${i}`,
      weight: 1.0,
      tempC: -1.5,
      precipMmHr: 3.5
    }));
    const fzraJoint = evaluateJointHourlyEnsembleSnow({
      pairedMembers: coldWetMembers,
      rh2mPct: 95,
      windSpeedKmh: 12,
      soilTempC: -1.0,
      baseSlr: 12,
      columnPhase: "freezing_rain",
      meltingEnergyJkg: 38
    })!;
    expect(fzraJoint.jointAirSnowProbPct).toBe(0);
    expect(fzraJoint.airSnowP90Cm).toBe(0);

    // Local timezone-less ISO ("2026-01-20T09:00") must NOT shift by OS timezone!
    const localHours: QuantumSnowTimelineHourInput[] = [
      {
        timeIso: "2026-01-20T08:00",
        leadHour: 0,
        temp2mC: -1.0,
        rh2mPct: 92,
        wetBulbC: -1.3,
        windSpeedKmh: 15,
        precipMmHr: 1.5,
        soilTempC: -0.2,
        roadTempC: 0.1,
        roadSnowDepthCm: 0.1,
        groundSnowCm: 0.8,
        snowpackDepthCm: 1.0,
        slr: 12
      },
      {
        timeIso: "2026-01-20T09:00",
        leadHour: 1,
        temp2mC: -1.5,
        rh2mPct: 94,
        wetBulbC: -1.7,
        windSpeedKmh: 15,
        precipMmHr: 2.0,
        soilTempC: -0.4,
        roadTempC: -0.3,
        roadSnowDepthCm: 0.6,
        groundSnowCm: 1.5,
        snowpackDepthCm: 2.5,
        slr: 12
      }
    ];
    const localSummary = simulateJoint212MemberQuantumSnow(localHours);
    expect(localSummary.asphaltStickIso).toBe("2026-01-20T09:12");
    expect(localSummary.asphaltStickLeadMinutes).toBe(72);
  });
});
