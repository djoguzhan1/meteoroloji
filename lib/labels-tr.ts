// Turkish display labels for internal engine identifiers.
// These are literal translations of the identifier words (e.g. "DEK" stays "DEK"),
// so the user never sees raw SCREAMING_SNAKE codes. Unknown codes fall back to the raw value.

const MICROCLIMATE_TAG_LABEL_TR: Record<string, string> = {
  MARMARA_SST_COUPLED: "Marmara deniz sıcaklığı bağlı",
  VENTURI_CORRIDOR: "Venturi koridoru",
  UPSLOPE_OROGRAPHIC: "Orografik yamaç yükselimi",
  OROGRAPHIC_UPSLOPE: "Orografik yamaç yükselimi",
  SNOW_ALBEDO_INVERSION: "Kar albedo terselmesi",
  RAIN_SHADOW: "Yağış gölgesi",
  POYRAZ_UPSLOPE_ENHANCEMENT: "Poyraz yamaç güçlenmesi",
  MARMARA_SEA_EFFECT_DEK: "Marmara deniz etkisi (DEK)",
  LODOS_DRY_FOEHN: "Kuru lodos föhnü",
  COLD_WEDGE_GUARD: "Soğuk kama koruması",
  SEA_LAKE_BREEZE: "Deniz/göl esintisi",
  FOEHN_LEE: "Föhn arka yamacı",
  DEK_LAKE_EFFECT: "DEK göl etkisi"
};

const CALIBRATION_TIER_LABEL_TR: Record<string, string> = {
  TIER_0_BURSA: "Kademe 0 · Bursa",
  TIER_A_WMO: "Kademe A · WMO",
  TIER_B_DONOR_KALMAN: "Kademe B · Donör Kalman"
};

export function microclimateTagLabelTr(tag: string): string {
  return MICROCLIMATE_TAG_LABEL_TR[tag] ?? tag;
}

export function calibrationTierLabelTr(code: string): string {
  return CALIBRATION_TIER_LABEL_TR[code] ?? code;
}
