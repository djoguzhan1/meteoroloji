/**
 * ATMOS v5 — Bursa 24h Adaptive Radar Warning UI Helpers (M4)
 * File: lib/bursa-radar-warning-ui.ts
 *
 * Pure client-safe TypeScript module — ZERO `node:*` imports, ZERO server-module imports,
 * ONLY `import type` from `./weather-types` (`RED-05` strict client bundle isolation).
 */

import type {
  BursaRadarWarningPayload,
  BursaRadarWarningSymbol
} from "./weather-types";

export type BursaPhenomenonId = BursaRadarWarningSymbol["phenomenon"];
export type BursaWarningSeverity = BursaRadarWarningSymbol["severity"];
export type BursaAdaptiveRegime = NonNullable<
  BursaRadarWarningPayload["activeSystemRegime"]
>;

export const BURSA_PHENOMENON_IDS: readonly BursaPhenomenonId[] = [
  "snow",
  "graupel",
  "heavy_large_flake_snow",
  "blizzard",
  "extreme_rainfall",
  "flash_extreme_rainfall",
  "thunderstorm_lightning"
] as const;

export interface BursaPhenomenonSvgShape {
  viewBox: string;
  paths: readonly string[];
  circles?: readonly { cx: number; cy: number; r: number }[];
  lines?: readonly { x1: number; y1: number; x2: number; y2: number }[];
  polygons?: readonly string[];
}

export interface BursaPhenomenonVisualSpec {
  id: BursaPhenomenonId;
  glyphId: string;
  labelTr: string;
  shortBadgeTr: string;
  accentHex: string;
  svg: BursaPhenomenonSvgShape;
}

export const BURSA_PHENOMENON_VISUALS: Readonly<
  Record<BursaPhenomenonId, BursaPhenomenonVisualSpec>
> = Object.freeze({
  snow: {
    id: "snow",
    glyphId: "snowflake",
    labelTr: "Kar",
    shortBadgeTr: "KAR",
    accentHex: "#7dd3fc",
    svg: {
      viewBox: "0 0 24 24",
      lines: [
        { x1: 12, y1: 2.5, x2: 12, y2: 21.5 },
        { x1: 3.8, y1: 7.2, x2: 20.2, y2: 16.8 },
        { x1: 20.2, y1: 7.2, x2: 3.8, y2: 16.8 }
      ],
      paths: [
        "M9.5 4.8L12 7.2L14.5 4.8",
        "M9.5 19.2L12 16.8L14.5 19.2",
        "M5.2 10.2L7.7 9.5L7.1 7.0",
        "M18.8 13.8L16.3 14.5L16.9 17.0"
      ]
    }
  },
  graupel: {
    id: "graupel",
    glyphId: "graupel-pellets",
    labelTr: "Bulgur Kar / Graupel",
    shortBadgeTr: "BULGUR",
    accentHex: "#a5f3fc",
    svg: {
      viewBox: "0 0 24 24",
      paths: ["M6 10.5A5.5 5.5 0 0 1 16.4 8.2A4 4 0 0 1 18 16H6.5A3.5 3.5 0 0 1 6 10.5Z"],
      circles: [
        { cx: 8, cy: 19, r: 1.6 },
        { cx: 12.2, cy: 20.2, r: 1.7 },
        { cx: 16.4, cy: 18.8, r: 1.5 }
      ]
    }
  },
  heavy_large_flake_snow: {
    id: "heavy_large_flake_snow",
    glyphId: "large-flake-snow",
    labelTr: "Lapa Lapa Kar",
    shortBadgeTr: "LAPA",
    accentHex: "#bae6fd",
    svg: {
      viewBox: "0 0 24 24",
      lines: [
        { x1: 12, y1: 2, x2: 12, y2: 22 },
        { x1: 2, y1: 12, x2: 22, y2: 12 },
        { x1: 4.9, y1: 4.9, x2: 19.1, y2: 19.1 },
        { x1: 19.1, y1: 4.9, x2: 4.9, y2: 19.1 }
      ],
      circles: [
        { cx: 12, cy: 12, r: 2.6 },
        { cx: 12, cy: 4.2, r: 1.1 },
        { cx: 12, cy: 19.8, r: 1.1 },
        { cx: 4.2, cy: 12, r: 1.1 },
        { cx: 19.8, cy: 12, r: 1.1 }
      ],
      paths: []
    }
  },
  blizzard: {
    id: "blizzard",
    glyphId: "blizzard-squall",
    labelTr: "Tipi",
    shortBadgeTr: "TİPİ",
    accentHex: "#e0f2fe",
    svg: {
      viewBox: "0 0 24 24",
      paths: [
        "M3 7.5H16.5C18.4 7.5 19.5 6.3 19.5 5C19.5 3.8 18.4 2.8 17.1 2.8C15.9 2.8 15 3.6 14.8 4.7",
        "M2.5 12H19C20.7 12 21.8 13.1 21.8 14.4C21.8 15.7 20.7 16.7 19.3 16.7C18.1 16.7 17.2 15.9 17 14.8",
        "M4 16.5H12.5"
      ],
      circles: [
        { cx: 7.5, cy: 19.5, r: 1.4 },
        { cx: 13.5, cy: 20.2, r: 1.4 },
        { cx: 19, cy: 19.4, r: 1.3 }
      ]
    }
  },
  extreme_rainfall: {
    id: "extreme_rainfall",
    glyphId: "extreme-rainfall",
    labelTr: "Şiddetli Yağış",
    shortBadgeTr: "ŞİDDETLİ",
    accentHex: "#38bdf8",
    svg: {
      viewBox: "0 0 24 24",
      paths: ["M6.2 13.5A4.8 4.8 0 0 1 15.6 11.4A3.5 3.5 0 0 1 17.8 18H6.6A3.2 3.2 0 0 1 6.2 13.5Z"],
      lines: [
        { x1: 7.5, y1: 18.5, x2: 5.8, y2: 22 },
        { x1: 12, y1: 18.5, x2: 10.3, y2: 22.5 },
        { x1: 16.5, y1: 18.5, x2: 14.8, y2: 22 }
      ]
    }
  },
  flash_extreme_rainfall: {
    id: "flash_extreme_rainfall",
    glyphId: "flash-burst",
    labelTr: "Ani Ekstrem Sağanak",
    shortBadgeTr: "ANİ SEL",
    accentHex: "#fb923c",
    svg: {
      viewBox: "0 0 24 24",
      paths: [
        "M5.5 11.5A4.7 4.7 0 0 1 14.8 9.2A3.6 3.6 0 0 1 18.5 15.5H6.2A3.1 3.1 0 0 1 5.5 11.5Z",
        "M3.5 20.2C5.2 18.8 6.8 18.8 8.5 20.2C10.2 21.6 11.8 21.6 13.5 20.2C15.2 18.8 16.8 18.8 18.5 20.2C19.5 21 20.3 21.1 21 20.6"
      ],
      lines: [
        { x1: 8.5, y1: 15.5, x2: 7.2, y2: 18.5 },
        { x1: 12.2, y1: 15.5, x2: 10.9, y2: 18.5 },
        { x1: 15.8, y1: 15.5, x2: 14.5, y2: 18.5 }
      ]
    }
  },
  thunderstorm_lightning: {
    id: "thunderstorm_lightning",
    glyphId: "thunder-lightning",
    labelTr: "Oraj & Yıldırım",
    shortBadgeTr: "ORAJ",
    accentHex: "#facc15",
    svg: {
      viewBox: "0 0 24 24",
      paths: ["M6 12A4.5 4.5 0 0 1 14.9 9.8A3.5 3.5 0 0 1 18 15.8H6.5A3 3 0 0 1 6 12Z"],
      polygons: ["13.2,11.5 9.6,17.2 12.6,17.2 11.2,22.2 16.2,15.6 13.1,15.6"]
    }
  }
});

export interface BursaSeverityPalette {
  severity: BursaWarningSeverity;
  rank: number;
  labelTr: string;
  borderHex: string;
  bgHex: string;
  textHex: string;
  accentHex: string;
  glowRgba: string;
  pillClass: string;
  markerClass: string;
}

export const BURSA_SEVERITY_PALETTES: Readonly<
  Record<BursaWarningSeverity, BursaSeverityPalette>
> = Object.freeze({
  watch: {
    severity: "watch",
    rank: 1,
    labelTr: "İzleme",
    borderHex: "#38bdf8",
    bgHex: "rgba(12, 74, 110, 0.92)",
    textHex: "#e0f2fe",
    accentHex: "#38bdf8",
    glowRgba: "rgba(56, 189, 248, 0.36)",
    pillClass: "border-sky-400/50 bg-sky-500/15 text-sky-200",
    markerClass: "border-sky-400/80 bg-sky-950/92 text-sky-100"
  },
  warning: {
    severity: "warning",
    rank: 2,
    labelTr: "Uyarı",
    borderHex: "#f59e0b",
    bgHex: "rgba(120, 53, 15, 0.94)",
    textHex: "#fef3c7",
    accentHex: "#fbbf24",
    glowRgba: "rgba(245, 158, 11, 0.44)",
    pillClass: "border-amber-400/55 bg-amber-500/15 text-amber-200",
    markerClass: "border-amber-400/85 bg-amber-950/92 text-amber-100"
  },
  severe: {
    severity: "severe",
    rank: 3,
    labelTr: "Kritik Uyarı",
    borderHex: "#f43f5e",
    bgHex: "rgba(136, 19, 55, 0.95)",
    textHex: "#ffe4e6",
    accentHex: "#fb7185",
    glowRgba: "rgba(244, 63, 94, 0.56)",
    pillClass: "border-rose-400/65 bg-rose-500/20 text-rose-100",
    markerClass: "border-rose-400/95 bg-rose-950/94 text-rose-100"
  }
});

export const BURSA_REGIME_LABELS_TR: Readonly<Record<BursaAdaptiveRegime, string>> =
  Object.freeze({
    CONVECTIVE: "Konvektif Hücre",
    CRYOSPHERE_DEK: "Kriyosfer & DEK",
    STRATIFORM_FRONTAL: "Cephesel Stratiform",
    MIXED_TRANSITION: "Karışık Geçiş"
  });

export function getBursaPhenomenonVisualSpec(
  phenomenon: BursaPhenomenonId
): BursaPhenomenonVisualSpec {
  return BURSA_PHENOMENON_VISUALS[phenomenon];
}

export function getBursaSeverityPalette(
  severity: BursaWarningSeverity
): BursaSeverityPalette {
  return BURSA_SEVERITY_PALETTES[severity];
}

export function formatBursaRegimeLabelTr(
  regime: BursaRadarWarningPayload["activeSystemRegime"]
): string {
  if (!regime) return "İzleme Modu";
  return BURSA_REGIME_LABELS_TR[regime] ?? regime;
}

export function formatBursaEtaBadgeTr(
  sym: Pick<BursaRadarWarningSymbol, "status" | "etaMinutes">
): string {
  if (sym.status === "active" || sym.etaMinutes === 0) {
    return "AKTİF";
  }
  if (typeof sym.etaMinutes === "number" && Number.isFinite(sym.etaMinutes) && sym.etaMinutes > 0) {
    return `~${Math.round(sym.etaMinutes)} dk`;
  }
  return "YAKIN";
}

export function formatCompactBursaWarningNameTr(nameTr: string): string {
  const cleaned = String(nameTr || "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || nameTr;
}

export function formatCompactBursaWarningPillTr(
  sym: Pick<BursaRadarWarningSymbol, "nameTr" | "status" | "etaMinutes">,
  shortBadgeTr: string
): string {
  const shortName = formatCompactBursaWarningNameTr(sym.nameTr);
  if (sym.status === "active" || sym.etaMinutes === 0) {
    return `${shortName} · ${shortBadgeTr}`;
  }
  if (typeof sym.etaMinutes === "number" && Number.isFinite(sym.etaMinutes) && sym.etaMinutes > 0) {
    return `${shortName} · ${shortBadgeTr} ~${Math.round(sym.etaMinutes)}d`;
  }
  return `${shortName} · ${shortBadgeTr}`;
}

export function buildBursaRadarWarningAriaLabel(sym: BursaRadarWarningSymbol): string {
  const visual = getBursaPhenomenonVisualSpec(sym.phenomenon);
  const etaText =
    sym.status === "active" || sym.etaMinutes === 0
      ? "Aktif"
      : sym.etaMinutes !== null && sym.etaMinutes > 0
        ? `${Math.round(sym.etaMinutes)} dakika içinde yaklaşan`
        : "Yaklaşan";
  return `${sym.nameTr} · ${visual.labelTr} · ${etaText} · %${sym.probabilityPct} olasılık · %${sym.confidencePct} güven · ${Math.round(sym.radarDbz)} dBZ`;
}

/**
 * Merges prop-supplied `bursaWarnings` (from `/api/weather`) with polled `/api/radar?province=TR-16`
 * warnings, selecting the fresher payload by `generatedAtIso`.
 * Strictly returns `null` if `effectiveProvinceCode` is provided and is not `"TR-16"`.
 */
export function mergeBursaRadarWarnings(
  propWarnings?: BursaRadarWarningPayload | null,
  polledWarnings?: BursaRadarWarningPayload | null,
  effectiveProvinceCode?: string | null
): BursaRadarWarningPayload | null {
  if (
    effectiveProvinceCode !== undefined &&
    effectiveProvinceCode !== "TR-16"
  ) {
    return null;
  }
  if (!propWarnings && !polledWarnings) return null;
  if (!propWarnings) return polledWarnings ?? null;
  if (!polledWarnings) return propWarnings;

  const propTs = Date.parse(propWarnings.generatedAtIso);
  const polledTs = Date.parse(polledWarnings.generatedAtIso);

  if (Number.isFinite(propTs) && Number.isFinite(polledTs)) {
    return polledTs >= propTs ? polledWarnings : propWarnings;
  }
  if (Number.isFinite(polledTs)) return polledWarnings;
  if (Number.isFinite(propTs)) return propWarnings;
  return polledWarnings;
}

export function sortBursaWarningSymbols(
  symbols: readonly BursaRadarWarningSymbol[]
): BursaRadarWarningSymbol[] {
  const valid = (symbols ?? []).filter(
    (s): s is BursaRadarWarningSymbol =>
      Boolean(s) && typeof s.id === "string" && typeof s.pointId === "string"
  );

  const sorted = [...valid].sort((a, b) => {
    const sevA = BURSA_SEVERITY_PALETTES[a.severity]?.rank ?? 0;
    const sevB = BURSA_SEVERITY_PALETTES[b.severity]?.rank ?? 0;
    if (sevB !== sevA) return sevB - sevA;

    const aActive = a.status === "active" || a.etaMinutes === 0 ? 0 : 1;
    const bActive = b.status === "active" || b.etaMinutes === 0 ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;

    const aProb = Number.isFinite(a.probabilityPct) ? a.probabilityPct : 0;
    const bProb = Number.isFinite(b.probabilityPct) ? b.probabilityPct : 0;
    if (bProb !== aProb) return bProb - aProb;

    const aEta =
      typeof a.etaMinutes === "number" && Number.isFinite(a.etaMinutes) && a.etaMinutes >= 0
        ? a.etaMinutes
        : 999;
    const bEta =
      typeof b.etaMinutes === "number" && Number.isFinite(b.etaMinutes) && b.etaMinutes >= 0
        ? b.etaMinutes
        : 999;
    if (aEta !== bEta) return aEta - bEta;

    const aConf = Number.isFinite(a.confidencePct) ? a.confidencePct : 0;
    const bConf = Number.isFinite(b.confidencePct) ? b.confidencePct : 0;
    if (bConf !== aConf) return bConf - aConf;

    const aDbz = Number.isFinite(a.radarDbz) ? a.radarDbz : 0;
    const bDbz = Number.isFinite(b.radarDbz) ? b.radarDbz : 0;
    if (bDbz !== aDbz) return bDbz - aDbz;

    const ptCmp = a.pointId.localeCompare(b.pointId);
    if (ptCmp !== 0) return ptCmp;
    return a.id.localeCompare(b.id);
  });

  const seenIds = new Set<string>();
  const seenPoints = new Set<string>();
  const seenCoords = new Set<string>();
  const deduped: BursaRadarWarningSymbol[] = [];

  for (const sym of sorted) {
    if (seenIds.has(sym.id)) continue;
    if (sym.pointId && seenPoints.has(sym.pointId)) continue;
    const coordKey =
      Number.isFinite(sym.lat) && Number.isFinite(sym.lon)
        ? `${sym.lat.toFixed(4)}:${sym.lon.toFixed(4)}`
        : null;
    if (coordKey && seenCoords.has(coordKey)) continue;

    seenIds.add(sym.id);
    if (sym.pointId) seenPoints.add(sym.pointId);
    if (coordKey) seenCoords.add(coordKey);
    deduped.push(sym);
  }

  return deduped;
}

export interface ProjectedBursaWarningSymbol {
  symbol: BursaRadarWarningSymbol;
  visual: BursaPhenomenonVisualSpec;
  palette: BursaSeverityPalette;
  x: number;
  y: number;
  etaBadgeTr: string;
}

export interface DeclutteredBursaWarningsResult {
  visible: ProjectedBursaWarningSymbol[];
  suppressed: ProjectedBursaWarningSymbol[];
  totalInViewport: number;
}

/**
 * Projects and screen-space de-clutters Bursa warning symbols so higher-severity
 * and closer/active symbols are always preserved without overlapping badges in
 * dense Osmangazi / Nilüfer / Yıldırım clusters.
 */
export function declutterBursaWarningSymbols(params: {
  symbols: readonly BursaRadarWarningSymbol[];
  projectToScreen: (lat: number, lon: number) => { x: number; y: number };
  viewportWidth: number;
  viewportHeight: number;
  zoom: number;
  minDistPx?: number;
}): DeclutteredBursaWarningsResult {
  const {
    symbols,
    projectToScreen,
    viewportWidth,
    viewportHeight,
    zoom,
    minDistPx
  } = params;

  if (!symbols || symbols.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { visible: [], suppressed: [], totalInViewport: 0 };
  }

  const effectiveMinDistPx =
    typeof minDistPx === "number" && Number.isFinite(minDistPx)
      ? Math.max(0, minDistPx)
      : zoom <= 6
        ? 11
        : zoom === 7
          ? 18
          : 30;

  const sorted = sortBursaWarningSymbols(symbols);
  const visible: ProjectedBursaWarningSymbol[] = [];
  const suppressed: ProjectedBursaWarningSymbol[] = [];

  for (const symbol of sorted) {
    if (!Number.isFinite(symbol.lat) || !Number.isFinite(symbol.lon)) {
      continue;
    }
    const visual = getBursaPhenomenonVisualSpec(symbol.phenomenon);
    const palette = getBursaSeverityPalette(symbol.severity);
    if (!visual || !palette) {
      continue;
    }

    const pt = projectToScreen(symbol.lat, symbol.lon);
    if (
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      pt.x < 18 ||
      pt.x > viewportWidth - 18 ||
      pt.y < 52 ||
      pt.y > viewportHeight - 54
    ) {
      continue;
    }

    const projected: ProjectedBursaWarningSymbol = {
      symbol,
      visual,
      palette,
      x: pt.x,
      y: pt.y,
      etaBadgeTr: formatBursaEtaBadgeTr(symbol)
    };

    const overlapsKept = visible.some(
      (kept) => Math.hypot(kept.x - pt.x, kept.y - pt.y) < effectiveMinDistPx
    );

    if (overlapsKept) {
      suppressed.push(projected);
    } else {
      visible.push(projected);
    }
  }

  return {
    visible,
    suppressed,
    totalInViewport: visible.length + suppressed.length
  };
}
