import type { PrecipPhase } from "./weather-types";

export type PrecipIntensityTier =
  | "none"
  | "light"
  | "moderate"
  | "heavy"
  | "very_heavy"
  | "violent"
  | "extreme";

export interface PrecipIntensityInfo {
  tier: PrecipIntensityTier;
  severityLabelTr: string;
  fullLabelTr: string;
  shortBadgeTr: string;
  rateLabelTr: string;
  isConvective: boolean;
}

export interface HourlyPrecipIntensityInput {
  precipMm: number;
  snowCm?: number;
  precipPhase?: PrecipPhase;
  weatherCode?: number;
  capeJkg?: number;
  lightningProbPct?: number;
  isThundersnow?: boolean;
  blowingSnowRisk?: "none" | "drifting" | "blowing" | "blizzard";
  isWet?: boolean;
}

export interface DailyPrecipIntensityInput {
  precipSumMm: number;
  snowSumCm?: number;
  maxHourlyMm?: number;
  maxHourlySnowCm?: number;
  precipPhase?: PrecipPhase;
  weatherCode?: number;
  maxLightningProbPct?: number;
  maxCapeJkg?: number;
  hasThundersnow?: boolean;
  blowingSnowMax?: "none" | "drifting" | "blowing" | "blizzard";
  isWet?: boolean;
}

export const NONE_PRECIP_INTENSITY: PrecipIntensityInfo = Object.freeze({
  tier: "none",
  severityLabelTr: "",
  fullLabelTr: "",
  shortBadgeTr: "",
  rateLabelTr: "",
  isConvective: false
});

const TIER_RANK: Readonly<Record<PrecipIntensityTier, number>> = {
  none: 0,
  light: 1,
  moderate: 2,
  heavy: 3,
  very_heavy: 4,
  violent: 5,
  extreme: 6
};

const SEVERITY_LABEL_BY_TIER: Readonly<Record<PrecipIntensityTier, string>> = {
  none: "",
  light: "Hafif",
  moderate: "Orta Şiddette",
  heavy: "Kuvvetli",
  very_heavy: "Çok Kuvvetli",
  violent: "Şiddetli",
  extreme: "Aşırı Şiddetli"
};

function sanitizeNonNegative(val: number | undefined): number {
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : 0;
}

function formatHourlyRateTr(mmHr: number, cmHr = 0, isSnow = false): string {
  if (isSnow && cmHr >= 0.05) {
    const cmStr = cmHr < 0.1 ? cmHr.toFixed(2) : cmHr.toFixed(1);
    return `${cmStr} cm/sa`;
  }
  if (mmHr < 0.05) return "";
  const mmStr = mmHr < 0.1 ? mmHr.toFixed(2) : mmHr.toFixed(1);
  return `${mmStr} mm/sa`;
}

function formatDailyRateTr(sumMm: number, sumCm = 0, isSnow = false): string {
  if (isSnow && sumCm >= 0.1) {
    return `${sumCm.toFixed(1)} cm/gün`;
  }
  if (sumMm < 0.05) return "";
  return `${sumMm.toFixed(1)} mm/gün`;
}

function isSnowWmoCode(code: number): boolean {
  return (code >= 71 && code <= 77) || code === 85 || code === 86;
}

/**
 * Fiziksel + WMO + MGM standartlarına uygun saatlik yağış tipi ve şiddeti sınıflandırıcısı.
 * Kuru saatlerde (`isWet === false` veya `precipMm < 0.05 && snowCm < 0.05`) `tier: "none"` ve boş etiketler döner.
 */
export function classifyHourlyPrecipIntensity(
  input: HourlyPrecipIntensityInput
): PrecipIntensityInfo {
  const precipMm = sanitizeNonNegative(input.precipMm);
  const snowCm = sanitizeNonNegative(input.snowCm);

  if (input.isWet === false || (precipMm < 0.05 && snowCm < 0.05)) {
    return { ...NONE_PRECIP_INTENSITY };
  }

  const code =
    typeof input.weatherCode === "number" && Number.isFinite(input.weatherCode)
      ? Math.trunc(input.weatherCode)
      : 0;
  const phase = input.precipPhase;
  const cape = sanitizeNonNegative(input.capeJkg);
  const lightningProb = sanitizeNonNegative(input.lightningProbPct);

  // 1. Gök Gürültülü Kar (İngilizce "(Thundersnow)" kesinlikle kullanılmaz)
  if (input.isThundersnow === true) {
    const snowRateCmHr = snowCm > 0 ? snowCm : precipMm * 0.8;
    return {
      tier: "violent",
      severityLabelTr: "Şiddetli",
      fullLabelTr: "Gök Gürültülü Yoğun Kar",
      shortBadgeTr: "Gök Gürültülü Kar",
      rateLabelTr: formatHourlyRateTr(precipMm, snowRateCmHr, true),
      isConvective: true
    };
  }

  // 2. Dolu
  if (phase === "hail" || code === 96 || code === 99) {
    const isExtremeHail = code === 99 || precipMm >= 15;
    return {
      tier: isExtremeHail ? "extreme" : "heavy",
      severityLabelTr: isExtremeHail ? "Aşırı Şiddetli" : "Kuvvetli",
      fullLabelTr: isExtremeHail ? "Şiddetli Dolulu Fırtına" : "Dolulu Sağanak",
      shortBadgeTr: isExtremeHail ? "Şiddetli Dolu" : "Dolu",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective: true
    };
  }

  // 3. Donan Yağmur
  const isFreezingRain =
    phase === "freezing_rain" ||
    ((!phase || phase === "none" || phase === "rain") &&
      (code === 66 || code === 67));
  if (isFreezingRain) {
    const isHeavyFzra = precipMm >= 1.5;
    return {
      tier: isHeavyFzra ? "heavy" : "light",
      severityLabelTr: isHeavyFzra ? "Şiddetli" : "Hafif",
      fullLabelTr: isHeavyFzra ? "Şiddetli Donan Yağmur" : "Hafif Donan Yağmur",
      shortBadgeTr: isHeavyFzra ? "Şiddetli Donan Yağmur" : "Hafif Donan Yağmur",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective: false
    };
  }

  // 4. Karla Karışık Yağmur (Sleet)
  const isSleet =
    phase === "sleet" ||
    ((!phase || phase === "none") && (code === 68 || code === 69));
  if (isSleet) {
    if (precipMm >= 6.0) {
      return {
        tier: "heavy",
        severityLabelTr: "Yoğun",
        fullLabelTr: "Yoğun Karla Karışık Yağmur",
        shortBadgeTr: "Yoğun Karla Karışık",
        rateLabelTr: formatHourlyRateTr(precipMm),
        isConvective: false
      };
    }
    if (precipMm >= 2.0) {
      return {
        tier: "moderate",
        severityLabelTr: "Orta Şiddette",
        fullLabelTr: "Orta Şiddette Karla Karışık Yağmur",
        shortBadgeTr: "Karla Karışık",
        rateLabelTr: formatHourlyRateTr(precipMm),
        isConvective: false
      };
    }
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: "Hafif Karla Karışık Yağmur",
      shortBadgeTr: "Hafif Karla Karışık",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective: false
    };
  }

  // 5. Kar
  const isSnow =
    phase === "snow" || ((!phase || phase === "none") && isSnowWmoCode(code));
  if (isSnow) {
    const snowRateCmHr = snowCm > 0 ? snowCm : precipMm * 0.8;
    const isConvSnow = code === 85 || code === 86 || cape >= 300 || lightningProb >= 35;

    if (input.blowingSnowRisk === "blizzard" || snowRateCmHr >= 4.0) {
      return {
        tier: "extreme",
        severityLabelTr: "Aşırı Yoğun",
        fullLabelTr: "Aşırı Yoğun Kar / Tipi",
        shortBadgeTr: "Aşırı Yoğun Kar",
        rateLabelTr: formatHourlyRateTr(precipMm, snowRateCmHr, true),
        isConvective: isConvSnow
      };
    }
    if (snowRateCmHr >= 2.0) {
      return {
        tier: "heavy",
        severityLabelTr: "Yoğun",
        fullLabelTr: "Yoğun Kar Yağışı",
        shortBadgeTr: "Yoğun Kar",
        rateLabelTr: formatHourlyRateTr(precipMm, snowRateCmHr, true),
        isConvective: isConvSnow
      };
    }
    if (snowRateCmHr >= 0.5) {
      return {
        tier: "moderate",
        severityLabelTr: "Orta Şiddette",
        fullLabelTr: "Orta Şiddette Kar Yağışı",
        shortBadgeTr: "Orta Kar",
        rateLabelTr: formatHourlyRateTr(precipMm, snowRateCmHr, true),
        isConvective: isConvSnow
      };
    }
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: "Hafif Kar Yağışı",
      shortBadgeTr: "Hafif Kar",
      rateLabelTr: formatHourlyRateTr(precipMm, snowRateCmHr, true),
      isConvective: isConvSnow
    };
  }

  // 6. Gök Gürültülü Sağanak (WMO 95 veya lightningProbPct >= 55 ve sıvı yağış)
  if (code === 95 || code >= 97 || lightningProb >= 55) {
    if (precipMm >= 30.0) {
      return {
        tier: "extreme",
        severityLabelTr: "Aşırı Şiddetli",
        fullLabelTr: "Aşırı Şiddetli Gök Gürültülü Sağanak",
        shortBadgeTr: "Aşırı Şiddetli Oraj",
        rateLabelTr: formatHourlyRateTr(precipMm),
        isConvective: true
      };
    }
    if (precipMm >= 15.0) {
      return {
        tier: "violent",
        severityLabelTr: "Şiddetli",
        fullLabelTr: "Şiddetli Gök Gürültülü Sağanak",
        shortBadgeTr: "Şiddetli Oraj",
        rateLabelTr: formatHourlyRateTr(precipMm),
        isConvective: true
      };
    }
    if (precipMm >= 7.5) {
      return {
        tier: "heavy",
        severityLabelTr: "Kuvvetli",
        fullLabelTr: "Kuvvetli Gök Gürültülü Sağanak",
        shortBadgeTr: "Kuvvetli Oraj",
        rateLabelTr: formatHourlyRateTr(precipMm),
        isConvective: true
      };
    }
    if (precipMm >= 2.5) {
      return {
        tier: "moderate",
        severityLabelTr: "Orta Şiddette",
        fullLabelTr: "Orta Şiddette Gök Gürültülü Sağanak",
        shortBadgeTr: "Gök Gürültülü Sağanak",
        rateLabelTr: formatHourlyRateTr(precipMm),
        isConvective: true
      };
    }
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: "Hafif Gök Gürültülü Sağanak",
      shortBadgeTr: "Hafif Oraj",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective: true
    };
  }

  // 7. Sıvı Yağış (Konvektif Sağanak vs Stratiform Yağmur + Çiseleme)
  const isConvective =
    (code >= 80 && code <= 82) || cape >= 300 || lightningProb >= 35;

  const isDrizzleRegime =
    precipMm < 0.4 || (code >= 51 && code <= 55 && precipMm < 1.0 && !isConvective);
  if (isDrizzleRegime) {
    const denseDrizzle = precipMm >= 0.25;
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: denseDrizzle ? "Yoğun Çiseleme" : "Hafif Çiseleme",
      shortBadgeTr: denseDrizzle ? "Yoğun Çiseleme" : "Hafif Çiseleme",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective: false
    };
  }

  if (precipMm >= 30.0) {
    return {
      tier: "extreme",
      severityLabelTr: "Aşırı Şiddetli",
      fullLabelTr: "Aşırı Şiddetli Sağanak",
      shortBadgeTr: "Aşırı Şiddetli",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective
    };
  }
  if (precipMm >= 15.0) {
    return {
      tier: "violent",
      severityLabelTr: "Şiddetli",
      fullLabelTr: isConvective ? "Şiddetli Sağanak" : "Şiddetli Yağmur",
      shortBadgeTr: "Şiddetli",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective
    };
  }
  if (precipMm >= 7.5) {
    return {
      tier: "heavy",
      severityLabelTr: "Kuvvetli",
      fullLabelTr: isConvective ? "Kuvvetli Sağanak" : "Kuvvetli Yağmur",
      shortBadgeTr: "Kuvvetli",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective
    };
  }
  if (precipMm >= 2.5) {
    return {
      tier: "moderate",
      severityLabelTr: "Orta Şiddette",
      fullLabelTr: isConvective ? "Orta Şiddette Sağanak" : "Orta Şiddette Yağmur",
      shortBadgeTr: "Orta Şiddette",
      rateLabelTr: formatHourlyRateTr(precipMm),
      isConvective
    };
  }

  return {
    tier: "light",
    severityLabelTr: "Hafif",
    fullLabelTr: isConvective ? "Hafif Sağanak" : "Hafif Yağmur",
    shortBadgeTr: "Hafif",
    rateLabelTr: formatHourlyRateTr(precipMm),
    isConvective
  };
}

function resolveDaily24hRainTier(sumMm: number): PrecipIntensityTier {
  if (sumMm >= 100) return "extreme";
  if (sumMm >= 75) return "violent";
  if (sumMm >= 50) return "very_heavy";
  if (sumMm >= 20) return "heavy";
  if (sumMm >= 5) return "moderate";
  return "light";
}

function resolveDaily24hSnowTier(
  snowSumCm: number,
  blowingSnowMax?: "none" | "drifting" | "blowing" | "blizzard"
): PrecipIntensityTier {
  if (blowingSnowMax === "blizzard" || snowSumCm >= 30) return "extreme";
  if (snowSumCm >= 20) return "very_heavy";
  if (snowSumCm >= 10) return "heavy";
  if (snowSumCm >= 3) return "moderate";
  return "light";
}

function maxIntensityTier(
  a: PrecipIntensityTier,
  b: PrecipIntensityTier
): PrecipIntensityTier {
  return TIER_RANK[b] > TIER_RANK[a] ? b : a;
}

/**
 * 24 saatlik MGM toplam yağış ölçeği (`< 5` Hafif, `5–20` Orta Şiddette, `20–50` Kuvvetli,
 * `50–75` Çok Kuvvetli, `75–100` Şiddetli, `>= 100 mm` Aşırı Şiddetli) ile günün tepe saatlik
 * yağış hızını (`maxHourlyMm` / `maxHourlySnowCm`) birleştirerek daha şiddetli kademeyi esas alır.
 */
export function classifyDailyPrecipIntensity(
  input: DailyPrecipIntensityInput
): PrecipIntensityInfo {
  const sumMm = sanitizeNonNegative(input.precipSumMm);
  const snowSumCm = sanitizeNonNegative(input.snowSumCm);
  const maxHrMm = sanitizeNonNegative(input.maxHourlyMm);
  const maxHrSnowCm = sanitizeNonNegative(input.maxHourlySnowCm);

  if (
    input.isWet === false ||
    (sumMm < 0.05 && snowSumCm < 0.05 && maxHrMm < 0.05 && maxHrSnowCm < 0.05)
  ) {
    return { ...NONE_PRECIP_INTENSITY };
  }

  const code =
    typeof input.weatherCode === "number" && Number.isFinite(input.weatherCode)
      ? Math.trunc(input.weatherCode)
      : 0;
  const phase = input.precipPhase;
  const maxLightning = sanitizeNonNegative(input.maxLightningProbPct);
  const maxCape = sanitizeNonNegative(input.maxCapeJkg);

  const hasHourlyPeak = maxHrMm >= 0.05 || maxHrSnowCm >= 0.05;
  const peakHourly = hasHourlyPeak
    ? classifyHourlyPrecipIntensity({
        precipMm: maxHrMm,
        snowCm: maxHrSnowCm,
        precipPhase: phase,
        weatherCode: code,
        capeJkg: maxCape,
        lightningProbPct: maxLightning,
        isThundersnow: input.hasThundersnow,
        blowingSnowRisk: input.blowingSnowMax,
        isWet: true
      })
    : NONE_PRECIP_INTENSITY;

  if (input.hasThundersnow === true) {
    const effSnow = snowSumCm > 0 ? snowSumCm : sumMm * 0.8;
    return {
      tier: maxIntensityTier("violent", peakHourly.tier),
      severityLabelTr: "Şiddetli",
      fullLabelTr: "Gök Gürültülü Yoğun Kar",
      shortBadgeTr: "Gök Gürültülü Kar",
      rateLabelTr:
        peakHourly.rateLabelTr || formatDailyRateTr(sumMm, effSnow, true),
      isConvective: true
    };
  }

  if (phase === "hail" || code === 96 || code === 99) {
    const isExtremeHail =
      code === 99 || maxHrMm >= 15 || sumMm >= 50 || peakHourly.tier === "extreme";
    return {
      tier: isExtremeHail ? "extreme" : maxIntensityTier("heavy", peakHourly.tier),
      severityLabelTr: isExtremeHail ? "Aşırı Şiddetli" : "Kuvvetli",
      fullLabelTr: isExtremeHail ? "Şiddetli Dolulu Fırtına" : "Dolulu Sağanak",
      shortBadgeTr: isExtremeHail ? "Şiddetli Dolu" : "Dolu",
      rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
      isConvective: true
    };
  }

  const isFreezingRain =
    phase === "freezing_rain" ||
    ((!phase || phase === "none" || phase === "rain") &&
      (code === 66 || code === 67));
  if (isFreezingRain) {
    const heavyFzra = sumMm >= 5 || maxHrMm >= 1.5;
    return {
      tier: heavyFzra ? maxIntensityTier("heavy", peakHourly.tier) : "light",
      severityLabelTr: heavyFzra ? "Şiddetli" : "Hafif",
      fullLabelTr: heavyFzra ? "Şiddetli Donan Yağmur" : "Hafif Donan Yağmur",
      shortBadgeTr: heavyFzra ? "Şiddetli Donan Yağmur" : "Hafif Donan Yağmur",
      rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
      isConvective: false
    };
  }

  const isSleet =
    phase === "sleet" ||
    ((!phase || phase === "none") && (code === 68 || code === 69));
  if (isSleet) {
    const dailySleetTier: PrecipIntensityTier =
      sumMm >= 20 ? "heavy" : sumMm >= 5 ? "moderate" : "light";
    const tier = maxIntensityTier(dailySleetTier, peakHourly.tier);
    if (TIER_RANK[tier] >= TIER_RANK.heavy) {
      return {
        tier,
        severityLabelTr: "Yoğun",
        fullLabelTr: "Yoğun Karla Karışık Yağmur",
        shortBadgeTr: "Yoğun Karla Karışık",
        rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
        isConvective: false
      };
    }
    if (tier === "moderate") {
      return {
        tier: "moderate",
        severityLabelTr: "Orta Şiddette",
        fullLabelTr: "Orta Şiddette Karla Karışık Yağmur",
        shortBadgeTr: "Karla Karışık",
        rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
        isConvective: false
      };
    }
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: "Hafif Karla Karışık Yağmur",
      shortBadgeTr: "Hafif Karla Karışık",
      rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
      isConvective: false
    };
  }

  const isSnow =
    phase === "snow" || ((!phase || phase === "none") && isSnowWmoCode(code));
  if (isSnow) {
    const effSnowSum = snowSumCm > 0 ? snowSumCm : sumMm * 0.8;
    const dailySnowTier = resolveDaily24hSnowTier(effSnowSum, input.blowingSnowMax);
    const tier = maxIntensityTier(dailySnowTier, peakHourly.tier);
    const isConvSnow = code === 85 || code === 86 || maxLightning >= 35;

    if (tier === "extreme" || input.blowingSnowMax === "blizzard") {
      return {
        tier: "extreme",
        severityLabelTr: "Aşırı Yoğun",
        fullLabelTr: "Aşırı Yoğun Kar / Tipi",
        shortBadgeTr: "Aşırı Yoğun Kar",
        rateLabelTr:
          peakHourly.rateLabelTr || formatDailyRateTr(sumMm, effSnowSum, true),
        isConvective: isConvSnow
      };
    }
    if (tier === "very_heavy" || tier === "violent") {
      return {
        tier,
        severityLabelTr: "Çok Yoğun",
        fullLabelTr: "Çok Yoğun Kar Yağışı",
        shortBadgeTr: "Çok Yoğun Kar",
        rateLabelTr:
          peakHourly.rateLabelTr || formatDailyRateTr(sumMm, effSnowSum, true),
        isConvective: isConvSnow
      };
    }
    if (tier === "heavy") {
      return {
        tier: "heavy",
        severityLabelTr: "Yoğun",
        fullLabelTr: "Yoğun Kar Yağışı",
        shortBadgeTr: "Yoğun Kar",
        rateLabelTr:
          peakHourly.rateLabelTr || formatDailyRateTr(sumMm, effSnowSum, true),
        isConvective: isConvSnow
      };
    }
    if (tier === "moderate") {
      return {
        tier: "moderate",
        severityLabelTr: "Orta Şiddette",
        fullLabelTr: "Orta Şiddette Kar Yağışı",
        shortBadgeTr: "Orta Kar",
        rateLabelTr:
          peakHourly.rateLabelTr || formatDailyRateTr(sumMm, effSnowSum, true),
        isConvective: isConvSnow
      };
    }
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: "Hafif Kar Yağışı",
      shortBadgeTr: "Hafif Kar",
      rateLabelTr:
        peakHourly.rateLabelTr || formatDailyRateTr(sumMm, effSnowSum, true),
      isConvective: isConvSnow
    };
  }

  // Günlük Gök Gürültülü Sağanak vs Sıvı Yağış
  const dailyRainTier = resolveDaily24hRainTier(sumMm);
  const tier = maxIntensityTier(dailyRainTier, peakHourly.tier);
  const sevTr = SEVERITY_LABEL_BY_TIER[tier];

  if (code === 95 || code >= 97 || maxLightning >= 55) {
    return {
      tier,
      severityLabelTr: sevTr,
      fullLabelTr: `${sevTr} Gök Gürültülü Sağanak`,
      shortBadgeTr:
        tier === "moderate" ? "Gök Gürültülü Sağanak" : `${sevTr} Oraj`,
      rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
      isConvective: true
    };
  }

  // Kısa süreli şiddetli bulut patlamaları (ör. maxHrMm >= 12 ve günlük toplamın >= %45'i tek saatte) konvektiftir
  const isBurstConvective =
    maxHrMm >= 12 && (sumMm <= 0 || maxHrMm / sumMm >= 0.45);
  const isConvective =
    peakHourly.isConvective ||
    (code >= 80 && code <= 82) ||
    maxCape >= 300 ||
    maxLightning >= 35 ||
    isBurstConvective;

  if (
    tier === "light" &&
    sumMm < 1.0 &&
    maxHrMm < 0.4 &&
    ((code >= 51 && code <= 55) || (sumMm < 0.4 && !isConvective))
  ) {
    const dense = sumMm >= 0.25 || maxHrMm >= 0.25;
    return {
      tier: "light",
      severityLabelTr: "Hafif",
      fullLabelTr: dense ? "Yoğun Çiseleme" : "Hafif Çiseleme",
      shortBadgeTr: dense ? "Yoğun Çiseleme" : "Hafif Çiseleme",
      rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
      isConvective: false
    };
  }

  if (tier === "extreme") {
    return {
      tier: "extreme",
      severityLabelTr: "Aşırı Şiddetli",
      fullLabelTr: "Aşırı Şiddetli Sağanak",
      shortBadgeTr: "Aşırı Şiddetli",
      rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
      isConvective
    };
  }

  const nounTr = isConvective ? "Sağanak" : "Yağmur";
  return {
    tier,
    severityLabelTr: sevTr,
    fullLabelTr: `${sevTr} ${nounTr}`,
    shortBadgeTr: sevTr,
    rateLabelTr: peakHourly.rateLabelTr || formatDailyRateTr(sumMm),
    isConvective
  };
}
