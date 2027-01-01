"use client";

import { formatDecimalTr } from "@/lib/tr-format";
import { memo, useMemo, useState } from "react";
import { CloudOff, CloudRain, Clock, Radar, Snowflake, Zap } from "lucide-react";
import { getPrecipPhaseVisual } from "@/lib/hourly-meteogram";
import {
  classifyHourlyPrecipIntensity,
  type PrecipIntensityInfo
} from "@/lib/precip-intensity";
import { computeCanonicalPrecipSplit } from "@/lib/temporal-view";
import {
  formatPrecip,
  formatTemperature,
  PRECIP_WETNESS_CONTRACT
} from "@/lib/weather-client";
import type {
  AtmosEngineMeta,
  HourlyPoint,
  Minutely15Point,
  PrecipPhase,
  UnitSystem
} from "@/lib/weather-types";

export type RadarNowcastRibbonProps = {
  minutely15?: ReadonlyArray<Minutely15Point>;
  hourly?: ReadonlyArray<HourlyPoint>;
  engineMeta?: AtmosEngineMeta;
  frameIndex: number;
  unit: UnitSystem;
  className?: string;
};

export interface ResolvedRadarSlot {
  raw: Minutely15Point;
  effectivePrecipMm: number;
  isWet: boolean;
  effectivePhase: PrecipPhase;
  phaseLabelTr: string;
  intensity: PrecipIntensityInfo;
  intensityLabelTr: string;
}

export interface RadarNowcastResolvedModel {
  slots: ResolvedRadarSlot[];
  hasPrecipInSlots: boolean;
  firstHourTotalMm: number;
  totalMm: number;
  maxPrecipMm: number;
  peakRateMmHr: number;
  peakMm: number;
  dominantPhase: PrecipPhase;
  presentPhases: PrecipPhase[];
  peakIntensity: PrecipIntensityInfo;
  peakIntensityBadgeTr: string;
}

export function formatRadarPhaseLabelTr(phase: PrecipPhase): string {
  switch (phase) {
    case "snow":
      return "Kar";
    case "sleet":
      return "Karla Karışık";
    case "freezing_rain":
      return "Donan Yağmur";
    case "hail":
      return "Dolu";
    case "rain":
      return "Yağmur";
    default:
      return "Kuru";
  }
}

export function formatNowcastIntensityBadgeTr(info: PrecipIntensityInfo): string {
  if (info.tier === "none") return "";
  const shortLabel = info.shortBadgeTr;
  if (shortLabel.endsWith("Oraj")) {
    return `${info.severityLabelTr} Sağanak`;
  }
  if (
    shortLabel.includes("Kar") ||
    shortLabel.includes("Dolu") ||
    shortLabel.includes("Donan") ||
    shortLabel.includes("Çiseleme") ||
    shortLabel.includes("Sağanak") ||
    shortLabel.includes("Yağmur")
  ) {
    return shortLabel;
  }
  return info.fullLabelTr || shortLabel;
}

function formatSlotTemp(celsius: number, unit: UnitSystem): string {
  return formatTemperature(celsius, unit);
}

function formatSlotPrecip(mm: number, unit: UnitSystem): string {
  if (unit === "imperial") {
    return `${(Math.max(0, mm) / 25.4).toFixed(2)} in`;
  }
  return `${Math.max(0, mm).toFixed(2)} mm`;
}

function deriveShiftedIsoHourPrefix(baseIso: string, addHours: number): string | null {
  if (!baseIso || baseIso.length < 13) return null;
  const y = Number(baseIso.slice(0, 4));
  const m = Number(baseIso.slice(5, 7));
  const d = Number(baseIso.slice(8, 10));
  const h = Number(baseIso.slice(11, 13));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d) || !Number.isFinite(h)) {
    return null;
  }
  const shifted = new Date(Date.UTC(y, m - 1, d, h + addHours, 0, 0));
  const sy = shifted.getUTCFullYear();
  const sm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const sd = String(shifted.getUTCDate()).padStart(2, "0");
  const sh = String(shifted.getUTCHours()).padStart(2, "0");
  return `${sy}-${sm}-${sd}T${sh}`;
}

function resolveMatchedHourPhase(hour: HourlyPoint | null | undefined): PrecipPhase | null {
  if (!hour) return null;
  const split = computeCanonicalPrecipSplit({
    precipitationMm: hour.precipitation,
    precipProbabilityPct: hour.precipProbability,
    airSnowCm: hour.airSnowCm,
    groundSnowCm: hour.groundSnowCm,
    roadSnowCm: hour.roadSnowCm,
    snowSlr: hour.snowSlr,
    precipPhase: hour.precipPhase
  });
  if (!split.isWetActive) return "none";
  if (hour.precipPhase && hour.precipPhase !== "none") {
    return hour.precipPhase;
  }
  if (
    split.airSnowCm >= PRECIP_WETNESS_CONTRACT.SNOW_FLURRY_ACTIVE_CM ||
    hour.precipType === "snow"
  ) {
    return "snow";
  }
  if (hour.precipType === "rain") {
    return "rain";
  }
  const tw = hour.wetBulbC ?? hour.temperature;
  if (tw <= 0.2) return "snow";
  if (tw <= 1.6) return "sleet";
  return "rain";
}

function selectDominantPhase(phases: ReadonlyArray<PrecipPhase>): PrecipPhase {
  if (phases.length === 0) return "none";
  const counts = new Map<PrecipPhase, number>();
  for (const ph of phases) {
    if (ph === "none") continue;
    counts.set(ph, (counts.get(ph) ?? 0) + 1);
  }
  if (counts.size === 0) return "none";
  if (counts.has("hail")) return "hail";
  if (counts.has("freezing_rain")) return "freezing_rain";
  if (counts.has("sleet")) return "sleet";
  if (counts.has("snow") && counts.has("rain")) return "sleet";
  if (counts.has("snow")) return "snow";
  return "rain";
}

function estimateSlotSnowRateCmHr(
  rateMmHr: number,
  phase: PrecipPhase,
  rawSlotSnowfall15m: number | undefined,
  matchedHour: HourlyPoint | null | undefined
): number {
  if (phase !== "snow") return 0;
  const rawSnowHr = Math.max(0, Number(rawSlotSnowfall15m ?? 0) || 0) * 4;
  if (rawSnowHr >= 0.05) return rawSnowHr;
  const slr =
    matchedHour?.snowSlr && Number.isFinite(matchedHour.snowSlr) && matchedHour.snowSlr > 0
      ? matchedHour.snowSlr
      : 10;
  return Number(((rateMmHr * slr) / 10).toFixed(2));
}

function resolveNowcastBadgeTone(
  info: PrecipIntensityInfo,
  phase: PrecipPhase
): string {
  if (phase === "snow") {
    return "border-sky-300/35 bg-sky-400/14 text-sky-100";
  }
  if (phase === "sleet") {
    return "border-teal-300/35 bg-teal-400/14 text-teal-100";
  }
  if (phase === "freezing_rain" || phase === "hail") {
    return "border-rose-400/40 bg-rose-500/15 text-rose-100";
  }
  if (info.tier === "violent" || info.tier === "extreme") {
    return "border-rose-400/40 bg-rose-500/15 text-rose-100";
  }
  if (info.tier === "heavy" || info.tier === "very_heavy" || info.isConvective) {
    return "border-amber-400/35 bg-amber-500/14 text-amber-100";
  }
  return "border-sky-300/30 bg-sky-400/12 text-sky-100";
}

/**
 * 15-dakikalık yağış dilimlerini `PRECIP_WETNESS_CONTRACT` (`>= 0.05 mm`),
 * `VIRGA_ALOFT` vetosu ve `hourly[0]` kütle/faz gerçekliği ile hizalar.
 */
export function resolveRadarNowcastModel(params: {
  minutely15?: ReadonlyArray<Minutely15Point>;
  hourly?: ReadonlyArray<HourlyPoint>;
  engineMeta?: AtmosEngineMeta;
}): RadarNowcastResolvedModel {
  const rawSlots = (params.minutely15 ?? []).slice(0, 24);
  const hourly = params.hourly ?? [];
  const engineMeta = params.engineMeta;
  const isVirgaAloft = engineMeta?.radarSummaryCode === "VIRGA_ALOFT";

  const hourByPrefix = new Map<string, HourlyPoint>();
  for (const h of hourly) {
    const prefix = h.time?.slice(0, 13);
    if (prefix && !hourByPrefix.has(prefix)) {
      hourByPrefix.set(prefix, h);
    }
  }

  const hour0 = hourly[0] ?? null;
  const hour0Split = hour0
    ? computeCanonicalPrecipSplit({
        precipitationMm: hour0.precipitation,
        precipProbabilityPct: hour0.precipProbability,
        airSnowCm: hour0.airSnowCm,
        groundSnowCm: hour0.groundSnowCm,
        roadSnowCm: hour0.roadSnowCm,
        snowSlr: hour0.snowSlr,
        precipPhase: hour0.precipPhase
      })
    : null;

  const first4Count = Math.min(4, rawSlots.length);
  const first4MatchHour0 =
    hour0 !== null &&
    first4Count > 0 &&
    rawSlots
      .slice(0, first4Count)
      .every((s) => s.time.slice(0, 13) === hour0.time.slice(0, 13));

  const rawFirst4Sum = rawSlots
    .slice(0, first4Count)
    .reduce((acc, s) => acc + Math.max(0, s.precipitation ?? 0), 0);

  const hasImminentSubHourOnset =
    engineMeta?.nextRainOnsetMin != null && engineMeta.nextRainOnsetMin < 60;

  let first4MassScale = 1;
  let suppressFirst4ToDry = false;

  if (isVirgaAloft && (!hour0Split || !hour0Split.isWetActive)) {
    suppressFirst4ToDry = true;
  } else if (
    first4MatchHour0 &&
    hour0Split &&
    !hour0Split.isWetActive &&
    !hasImminentSubHourOnset
  ) {
    suppressFirst4ToDry = true;
  } else if (
    first4MatchHour0 &&
    first4Count === 4 &&
    hour0 &&
    hour0Split?.isWetActive &&
    hour0.precipitation >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM &&
    rawFirst4Sum >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
  ) {
    first4MassScale = hour0.precipitation / rawFirst4Sum;
  }

  const slots: ResolvedRadarSlot[] = rawSlots.map((pt, idx) => {
    const rawPrecip = Math.max(0, Number(pt.precipitation ?? 0) || 0);
    const matchedHour =
      hourByPrefix.get(pt.time.slice(0, 13)) ?? (idx < 4 ? hour0 : null);
    const matchedHourPhase = resolveMatchedHourPhase(matchedHour);

    let adjustedPrecip = rawPrecip;
    if (idx < 4 && suppressFirst4ToDry) {
      adjustedPrecip = 0;
    } else if (isVirgaAloft && matchedHourPhase === "none") {
      adjustedPrecip = 0;
    } else if (idx < 4 && first4MassScale !== 1) {
      adjustedPrecip = Number((rawPrecip * first4MassScale).toFixed(2));
    }

    const isWet = adjustedPrecip >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM;
    const effectivePrecipMm = isWet ? adjustedPrecip : 0;

    let effectivePhase: PrecipPhase = "none";
    if (isWet) {
      if (matchedHourPhase && matchedHourPhase !== "none") {
        effectivePhase = matchedHourPhase;
      } else if (pt.precipPhase && pt.precipPhase !== "none") {
        effectivePhase = pt.precipPhase;
      } else if ((pt.snowfall ?? 0) > 0) {
        effectivePhase = "snow";
      } else {
        effectivePhase = "rain";
      }
    }

    const slotRateMmHr = Number((effectivePrecipMm * 4).toFixed(2));
    const slotSnowCmHr = isWet
      ? estimateSlotSnowRateCmHr(slotRateMmHr, effectivePhase, pt.snowfall, matchedHour)
      : 0;
    const intensity = classifyHourlyPrecipIntensity({
      precipMm: slotRateMmHr,
      snowCm: slotSnowCmHr,
      precipPhase: effectivePhase,
      weatherCode: matchedHour?.weatherCode ?? pt.weatherCode,
      capeJkg: (pt.cape ?? matchedHour?.cape) ?? undefined,
      lightningProbPct: (pt.lightningPotential ?? matchedHour?.lightningProbPct) ?? undefined,
      isThundersnow: matchedHour?.isThundersnow,
      blowingSnowRisk: matchedHour?.blowingSnowRisk,
      isWet
    });

    return {
      raw: pt,
      effectivePrecipMm,
      isWet,
      effectivePhase,
      phaseLabelTr: formatRadarPhaseLabelTr(effectivePhase),
      intensity,
      intensityLabelTr: isWet
        ? formatNowcastIntensityBadgeTr(intensity) || formatRadarPhaseLabelTr(effectivePhase)
        : "Yağış Yok"
    };
  });

  let maxPrecipMm = 0;
  let peakSlotIdx = -1;
  let totalMm = 0;
  let firstHourTotalMm = 0;
  const presentPhaseSet = new Set<PrecipPhase>();
  const firstHourWetPhases: PrecipPhase[] = [];
  const allWetPhases: PrecipPhase[] = [];

  slots.forEach((slot, idx) => {
    if (!slot.isWet) return;
    if (slot.effectivePrecipMm > maxPrecipMm) {
      maxPrecipMm = slot.effectivePrecipMm;
      peakSlotIdx = idx;
    }
    totalMm += slot.effectivePrecipMm;
    if (idx < 4) {
      firstHourTotalMm += slot.effectivePrecipMm;
      firstHourWetPhases.push(slot.effectivePhase);
    }
    presentPhaseSet.add(slot.effectivePhase);
    allWetPhases.push(slot.effectivePhase);
  });

  totalMm = Number(totalMm.toFixed(2));
  firstHourTotalMm = Number(firstHourTotalMm.toFixed(2));
  const peakRateMmHr = Number((maxPrecipMm * 4).toFixed(2));
  const peakMm = Math.max(0.5, Number((maxPrecipMm * 1.15).toFixed(2)));
  const dominantPhase =
    firstHourWetPhases.length > 0
      ? selectDominantPhase(firstHourWetPhases)
      : selectDominantPhase(allWetPhases);

  const peakSlot = peakSlotIdx >= 0 ? slots[peakSlotIdx] : null;
  const matchedPeakHour = peakSlot
    ? hourByPrefix.get(peakSlot.raw.time.slice(0, 13)) ?? (peakSlotIdx < 4 ? hour0 : null)
    : hour0;
  const peakPhaseForIntensity =
    dominantPhase !== "none" ? dominantPhase : (peakSlot?.effectivePhase ?? "none");
  const peakSnowCmHr =
    maxPrecipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
      ? estimateSlotSnowRateCmHr(
          peakRateMmHr,
          peakPhaseForIntensity,
          peakSlot?.raw.snowfall,
          matchedPeakHour
        )
      : 0;

  const peakIntensity = classifyHourlyPrecipIntensity({
    precipMm: peakRateMmHr,
    snowCm: peakSnowCmHr,
    precipPhase: peakPhaseForIntensity,
    weatherCode: matchedPeakHour?.weatherCode ?? peakSlot?.raw.weatherCode,
    capeJkg: (peakSlot?.raw.cape ?? matchedPeakHour?.cape) ?? undefined,
    lightningProbPct: (peakSlot?.raw.lightningPotential ?? matchedPeakHour?.lightningProbPct) ?? undefined,
    isThundersnow: matchedPeakHour?.isThundersnow,
    blowingSnowRisk: matchedPeakHour?.blowingSnowRisk,
    isWet: maxPrecipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
  });

  return {
    slots,
    hasPrecipInSlots: slots.some((s) => s.isWet),
    firstHourTotalMm,
    totalMm,
    maxPrecipMm,
    peakRateMmHr,
    peakMm,
    dominantPhase,
    presentPhases: Array.from(presentPhaseSet),
    peakIntensity,
    peakIntensityBadgeTr: formatNowcastIntensityBadgeTr(peakIntensity)
  };
}

function RadarNowcastRibbonBase({
  minutely15,
  hourly,
  engineMeta,
  frameIndex,
  unit,
  className
}: RadarNowcastRibbonProps) {
  const [activeSlotIdx, setActiveSlotIdx] = useState<number | null>(null);

  const model = useMemo(
    () => resolveRadarNowcastModel({ minutely15, hourly, engineMeta }),
    [minutely15, hourly, engineMeta]
  );

  const { slots } = model;
  const hasOnset = engineMeta?.nextRainOnsetMin != null;
  const hasCessation = engineMeta?.rainCessationMin != null;
  const isVirgaAloft = engineMeta?.radarSummaryCode === "VIRGA_ALOFT";
  const hasActiveWindowPrecip =
    model.hasPrecipInSlots &&
    model.totalMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM;

  // Tamamen kuru 0–6s penceresinde (totalMm < 0.05, yaklaşan başlangıç yok, yüksekte yağış yok) boş kutu çizme
  const isVisible =
    frameIndex <= 6 &&
    (hasActiveWindowPrecip || hasOnset || isVirgaAloft);

  const lockedSlotIdx = useMemo<number | null>(() => {
    if (slots.length === 0) return null;
    if (frameIndex <= 0) return 0;
    if (frameIndex > 6) return null;

    const targetPrefix =
      hourly?.[frameIndex]?.time.slice(0, 13) ??
      deriveShiftedIsoHourPrefix(slots[0].raw.time, frameIndex);
    if (!targetPrefix) return null;

    const matchedIdx = slots.findIndex(
      (s) => s.raw.time.slice(0, 13) === targetPrefix
    );
    return matchedIdx >= 0 ? matchedIdx : null;
  }, [frameIndex, hourly, slots]);

  if (!isVisible) return null;

  const firstHourWindowLabel = formatPrecip(model.firstHourTotalMm, unit);
  const peakHourlyRateLabel = formatPrecip(model.peakRateMmHr, unit, {
    per: "hour"
  });
  const totalWindowLabel = formatPrecip(model.totalMm, unit);

  const clampedInspectedIdx =
    activeSlotIdx !== null && slots.length > 0
      ? Math.min(activeSlotIdx, slots.length - 1)
      : null;
  const inspectedSlot =
    clampedInspectedIdx !== null ? slots[clampedInspectedIdx] : null;
  const inspectedVis = inspectedSlot
    ? getPrecipPhaseVisual(inspectedSlot.effectivePhase)
    : null;
  const inspectedPctX =
    clampedInspectedIdx !== null && slots.length > 1
      ? ((clampedInspectedIdx + 0.5) / slots.length) * 100
      : 50;

  const tickIndices =
    slots.length >= 4
      ? [
          0,
          Math.floor((slots.length - 1) / 3),
          Math.floor(((slots.length - 1) * 2) / 3),
          slots.length - 1
        ]
      : slots.map((_, idx) => idx);

  return (
    <section
      aria-label="15 dakikalık yağış takibi"
      className={`surface-panel w-full px-3.5 py-3.5 sm:px-5 sm:py-4 space-y-2.5 ${className ?? ""}`}
    >
      {/* Üst Başlık ve Yalın Yağış Şiddeti Rozetleri */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-display text-xs sm:text-sm font-semibold tracking-tight text-ink-primary">
            <Radar aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal-sky" />
            <span>15 Dakikalık Yağış Takibi</span>
          </span>

          {model.peakIntensity.tier !== "none" && model.peakIntensityBadgeTr && (
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium tabular ${resolveNowcastBadgeTone(
                model.peakIntensity,
                model.dominantPhase
              )}`}
            >
              {model.dominantPhase === "snow" ? (
                <Snowflake aria-hidden="true" className="h-3 w-3 shrink-0 text-sky-200" />
              ) : model.peakIntensity.isConvective ? (
                <Zap aria-hidden="true" className="h-3 w-3 shrink-0 text-amber-300" />
              ) : (
                <CloudRain aria-hidden="true" className="h-3 w-3 shrink-0 text-sky-300" />
              )}
              <span>{model.peakIntensityBadgeTr}</span>
            </span>
          )}

          {hasOnset && (
            <span className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-400/12 px-2 py-0.5 font-mono text-[11px] font-medium text-sky-100 tabular">
              <CloudRain aria-hidden="true" className="h-3 w-3 shrink-0 text-sky-300" />
              <span>
                Yağış Başlangıcı: ~{Math.round(engineMeta!.nextRainOnsetMin!)} dk
              </span>
            </span>
          )}

          {hasCessation && hasActiveWindowPrecip && (
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/35 bg-emerald-400/12 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-100 tabular">
              <Clock aria-hidden="true" className="h-3 w-3 shrink-0 text-emerald-300" />
              <span>
                Yağış Bitişi: ~{Math.round(engineMeta!.rainCessationMin!)} dk
              </span>
            </span>
          )}

          {isVirgaAloft && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-400/14 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-100">
              <CloudOff aria-hidden="true" className="h-3 w-3 shrink-0 text-signal-amber" />
              <span>Yüksekte Yağış · Yere Ulaşmıyor</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular">
          {model.firstHourTotalMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && (
            <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-ink-secondary">
              1s Toplam: <strong className="text-ink-primary">{firstHourWindowLabel}</strong>
            </span>
          )}
          {model.maxPrecipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && (
            <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-ink-secondary">
              Zirve Hız: <strong className="text-ink-primary">{peakHourlyRateLabel}</strong>
            </span>
          )}
          {slots.length > 4 &&
            model.totalMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && (
              <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-ink-secondary">
                6s Toplam: <strong className="text-ink-primary">{totalWindowLabel}</strong>
              </span>
            )}
        </div>
      </div>

      {/* 24 Adet 15-Dakikalık Yağış Çubuğu */}
      {slots.length > 0 && (
        <div className="relative pt-6">
          {inspectedSlot && inspectedVis ? (
            <div
              className="atmos-hud-glass pointer-events-none absolute top-0 z-20 -translate-x-1/2 max-w-[calc(100%-1rem)] flex items-center gap-1.5 whitespace-normal sm:whitespace-nowrap rounded-lg px-2 sm:px-2.5 py-0.5 font-mono text-[10px] sm:text-[11px] leading-tight text-ink-primary tabular"
              style={{
                left: `clamp(calc(50% - max(0px, 50% - 8.5rem)), ${formatDecimalTr(inspectedPctX, 2)}%, calc(50% + max(0px, 50% - 8.5rem)))`
              }}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: inspectedVis.barFocusFill }}
              />
              <span className="min-w-0 break-words sm:truncate">
                {inspectedSlot.raw.label} · {inspectedSlot.intensityLabelTr} ·{" "}
                {formatSlotPrecip(inspectedSlot.effectivePrecipMm, unit)} ·{" "}
                {formatSlotTemp(inspectedSlot.raw.temperature, unit)}
              </span>
            </div>
          ) : (
            <div className="flex items-center justify-between font-mono text-[10px] text-ink-muted tabular">
              <span>
                {frameIndex === 0
                  ? "15 dakikalık canlı yağış akışı (detay için dokun)"
                  : lockedSlotIdx !== null && slots[lockedSlotIdx]
                    ? `Seçili saat hizası: +${frameIndex}s (${slots[lockedSlotIdx].raw.label})`
                    : "15 dakikalık canlı yağış akışı (detay için dokun)"}
              </span>
              {model.presentPhases.length > 0 && (
                <span className="hidden sm:inline-flex items-center gap-2">
                  {model.presentPhases.map((ph) => {
                    const phVis = getPrecipPhaseVisual(ph);
                    return (
                      <span key={ph} className="inline-flex items-center gap-1">
                        <span
                          className="h-2 w-2 rounded-sm"
                          style={{ backgroundColor: phVis.barFocusFill }}
                        />
                        <span>{formatRadarPhaseLabelTr(ph)}</span>
                      </span>
                    );
                  })}
                </span>
              )}
            </div>
          )}

          <div
            role="group"
            aria-label="24 dilimli 15 dakikalık yağış çubukları"
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse") {
                setActiveSlotIdx(null);
              }
            }}
            className="relative mt-1 flex h-14 w-full items-end gap-[2px] sm:gap-1 rounded-xl border border-white/[0.07] bg-obsidian-950/65 px-2 pt-2 pb-1.5 overflow-hidden"
          >
            {/* %50 referans ölçek çizgisi */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-2 top-1/2 border-t border-dashed border-white/[0.08]"
            />

            {slots.map((slot, idx) => {
              const {
                raw: pt,
                isWet,
                effectivePrecipMm,
                effectivePhase,
                intensityLabelTr
              } = slot;
              const phaseVis = getPrecipPhaseVisual(effectivePhase);
              const rawPct = (effectivePrecipMm / model.peakMm) * 100;
              const barPct = isWet ? Math.min(100, Math.max(10, rawPct)) : 4;
              const isFocused = clampedInspectedIdx === idx;
              const isFrameMarker =
                clampedInspectedIdx === null &&
                lockedSlotIdx !== null &&
                idx === lockedSlotIdx;

              const slotPrecipStr = formatSlotPrecip(effectivePrecipMm, unit);
              const slotTempStr = formatSlotTemp(pt.temperature, unit);
              const tooltipStr = `${pt.label} · ${intensityLabelTr} · ${slotPrecipStr} · ${slotTempStr}`;

              return (
                <button
                  key={pt.time}
                  type="button"
                  title={tooltipStr}
                  aria-label={tooltipStr}
                  aria-pressed={isFocused}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") {
                      setActiveSlotIdx(idx);
                    }
                  }}
                  onFocus={() => setActiveSlotIdx(idx)}
                  onBlur={() =>
                    setActiveSlotIdx((prev) => (prev === idx ? null : prev))
                  }
                  onClick={() =>
                    setActiveSlotIdx((prev) => (prev === idx ? null : idx))
                  }
                  className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--atmos-accent)]"
                >
                  <span
                    className="block w-full rounded-t-[2px] transition-[height,background-color,opacity] duration-150"
                    style={{
                      height: `${barPct}%`,
                      backgroundColor: isWet
                        ? isFocused || isFrameMarker
                          ? phaseVis.barFocusFill
                          : phaseVis.barFill
                        : isFocused
                          ? "rgba(255, 255, 255, 0.24)"
                          : "rgba(255, 255, 255, 0.06)",
                      boxShadow:
                        isWet && (isFocused || isFrameMarker)
                          ? `0 0 10px ${phaseVis.stroke}`
                          : undefined
                    }}
                  />
                </button>
              );
            })}
          </div>

          <div className="mt-1 flex justify-between px-0.5 font-mono text-[10px] text-ink-muted tabular">
            {tickIndices.map((tIdx) => (
              <span key={`${slots[tIdx]?.raw.time}-${tIdx}`}>
                {slots[tIdx]?.raw.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export const RadarNowcastRibbon = memo(RadarNowcastRibbonBase);
export default RadarNowcastRibbon;
