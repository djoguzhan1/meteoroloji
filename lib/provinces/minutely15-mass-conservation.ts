import {
  isWetActiveSample,
  PRECIP_WETNESS_CONTRACT,
  type CurrentWeather,
  type HourlyPoint,
  type Minutely15Point,
  type PrecipPhase,
  type PrecipType
} from "../weather-types";

/** `HourlyPoint` ile birebir uyumlu saatlik tahmin noktası takma adı */
export type HourlyForecastPoint = HourlyPoint;

/** Hamilton yuvarlama adım hassasiyeti (`mm`) */
export type QuantizationStepMm = 0.01 | 0.1 | number;

export interface GroupMinutely15Options {
  /**
   * İçinde bulunulan saatin başından itibaren geçen kesir (`0.00 .. 0.95`).
   * Zaman damgası yalnızca `"HH:mm"` veya eksik olduğunda başlangıç çeyrek dilimini çözer.
   */
  subHourOffsetFrac?: number;
  /**
   * Referans başlangıç ISO zaman damgası (`"YYYY-MM-DDTHH:mm"`).
   * Verilmezse `hourly[0]?.time` kullanılır.
   */
  referenceStartIso?: string;
  /** Eşleştirilecek en büyük saat dizini (varsayılan `6`, yani `hourly[0..6]`) */
  maxHourIndex?: number;
}

export interface HourlyMinutely15Bucket {
  /** `hourly[k]` dizini (`0..6`) */
  hourIndex: number;
  /** Kanonik takvim saati anahtarı (`"YYYY-MM-DDTHH"`, ör. `"2026-11-29T14"`) */
  hourKey: string;
  /** Saat başı tam zaman damgası (ör. `"2026-11-29T14:00"`) */
  hourTime: string;
  /** Bu takvim saatine düşen tüm `minutely15` dilim dizinleri */
  slotIndices: number[];
  /**
   * `k === 0` için saat içi geçmiş kesirden sonra kalan aktif dilim dizinleri;
   * `k >= 1` için `slotIndices` ile aynıdır.
   */
  remainingSlotIndices: number[];
  /** `k === 0` içinde halihazırda geride kalmış dilim dizinleri (varsa) */
  elapsedSlotIndices: number[];
  /** Bu takvim saatine ait `minutely15` dilimleri */
  slots: Minutely15Point[];
  /** Kovadaki toplam dilim sayısı (`0..4`) */
  slotCount: number;
  /** Kovadaki kalan (gelecek) dilim sayısı (`0..4`) */
  remainingSlotCount: number;
  /** Tam 4 çeyrek dilimli (`60 dk`) takvim saati mi */
  isFullHourBucket: boolean;
  /** Kovadaki tüm dilimlerin ham yağış toplamı (`mm`) */
  rawSlotPrecipSumMm: number;
  /** Kovadaki kalan dilimlerin ham yağış toplamı (`mm`) */
  rawRemainingSlotPrecipSumMm: number;
  /** Kovadaki tüm dilimlerin ham kar toplamı (`cm`) */
  rawSlotSnowSumCm: number;
  /** Kovadaki en yüksek tekil 15dk yağışı (`mm`) */
  maxSlotPrecipMm: number;
}

export interface Minutely15BucketGrouping {
  /** `k = 0..maxHourIndex` sırasıyla saatlik kovalar */
  buckets: HourlyMinutely15Bucket[];
  /** `"YYYY-MM-DDTHH"` anahtarından kovaya hızlı erişim haritası */
  byHourKey: ReadonlyMap<string, HourlyMinutely15Bucket>;
  /** Her `minutely15[j]` diliminin eşleştiği `hourly` dizini (`0..6`, kapsam dışıysa `-1`) */
  slotToHourIndex: number[];
  /** `hourly[0..maxHourIndex]` kapsamı dışında kalan dilim dizinleri */
  unmatchedSlotIndices: number[];
  /** Çözümlenen alt-saat kesri (`0..0.95`) */
  subHourOffsetFrac: number;
}

export type BucketReconciliationRegime =
  | "dry_or_virga_veto"
  | "radar_wet_reconciled"
  | "nwp_wet_scaled"
  | "partial_hour0"
  | "partial_tail_hour"
  | "no_slots";

export interface HourBucketReconciliationAudit {
  hourIndex: number;
  hourKey: string;
  slotCount: number;
  remainingSlotCount: number;
  regime: BucketReconciliationRegime;
  priorHourlyMm: number;
  rawSlotsSumMm: number;
  reconciledHourlyMm: number;
  reconciledSlotsSumMm: number;
  /** Tam saat kovalarında `reconciledSlotsSumMm - reconciledHourlyMm` (`0` olmalı) */
  massResidualMm: number;
  virgaVetoed: boolean;
  radarConfirmedWet: boolean;
}

export interface ReconcileMinutely15AndHourlyInput<
  THourly extends HourlyPoint = HourlyPoint
> {
  /** 15 dakikalık ham/radar-harmanlı nowcast serisi (`0..24` dilim) */
  minutely15: ReadonlyArray<Minutely15Point>;
  /** Saatlik tahmin serisi (`hourly[0..6]` uzlaştırılır, `hourly[7..]` korunur) */
  hourly: ReadonlyArray<THourly>;
  /** Saat başından itibaren geçen kesir (`0..0.95`, ör. `14:45` -> `0.75`) */
  subHourOffsetFrac?: number;
  /**
   * `daily[0].precipSum` 24 saatlik integrali için tutulan tam takvim saati `H_0` kaydı.
   * Verilmezse `hourly[0]` temel alınarak üretilir.
   */
  nominalHour0?: THourly;
  /** `"Şimdi"` kanonik nesnesi (`current.precipitation === hourly[0].precipitation` özdeşliği korunur) */
  current?: CurrentWeather;
  /** Canlı Doppler radar ekosunun yüzeyde gerçek aktif yağışı doğrulayıp doğrulamadığı */
  radarConfirmedWet?: boolean;
  /** Saat bazında (`k = 0..6`) radar ıslaklık doğrulaması (opsiyonel ince ayar) */
  radarConfirmedByHour?: ReadonlyArray<boolean>;
  /** Radar adveksiyon ufku (dakika, opsiyonel; verildiğinde bu ufkun ötesinde radar zorlaması sönümlenir) */
  radarHorizonMinutes?: number;
  /**
   * Üst atmosfer virga vetosu bayrağı: `true` ise ilgili saat(ler)de radar ekosu zemine ulaşmıyor
   * kabul edilir ve hem saatlik hem `minutely15` kütlesi kesin `0` yapılır.
   */
  virgaVetoed?: boolean | ReadonlyArray<boolean> | ReadonlySet<number>;
  /**
   * `H_0` saatinin geride kalan `[0, f]` kesrinde istasyon/plüvyometrede ölçülmüş gerçek yağış (`mm`).
   * Verilmezse `f * nominalHour0.precipitation` kullanılır.
   */
  elapsedHour0ObservedMm?: number | null;
  /** Hamilton yuvarlama adımı (`0.01` veya `0.1`, varsayılan `0.01`) */
  stepMm?: QuantizationStepMm;
  /**
   * Radar-NWP kütle uzlaştırma stratejisi:
   * - `"envelope-max"` (varsayılan): `M_k = max(hourly[k].precipitation, sum(m_j))`
   * - `"confidence-blend"`: `radarConfidenceWeight` ağırlıklı konveks uzlaşma
   */
  reconciliationStrategy?: "envelope-max" | "confidence-blend";
  /** `"confidence-blend"` stratejisinde radar ağırlığı (`0..1`, varsayılan `0.78`) */
  radarConfidenceWeight?: number;
  /** Uzlaştırılacak maksimum saat dizini (varsayılan `6`) */
  maxHourIndex?: number;
}

export interface ReconcileMinutely15AndHourlyResult<
  THourly extends HourlyPoint = HourlyPoint
> {
  /** Kütle korunumlu ve Hamilton yuvarlamalı yeni `minutely15` dizisi */
  minutely15: Minutely15Point[];
  /** `hourly[0..6]` uzlaştırılmış yeni saatlik dizi */
  hourly: THourly[];
  /**
   * `daily[0].precipSum` için çift sayımsız tam takvim saati `H_0` (`nominalFullHour0Mm` yüklü):
   * Yalnızca `H_0` saatinin geçmiş `f` kesri + `H_0` kalan dilimleri `M_{0,rem}` toplamını taşır;
   * `H_1` (`15:00+`) dilimleri ASLA buraya sızmaz.
   */
  nominalHour0: THourly | undefined;
  /** `hourly[0]` ile birebir özdeşleştirilmiş `"Şimdi"` nesnesi */
  current: CurrentWeather | undefined;
  /** `hourly[0].precipitation` ve `current.precipitation` için anlık/saatlik eşdeğer hız (`mm/sa`) */
  hourly0DisplayMm: number;
  /** `daily[0].precipSum` integrali için `H_0` tam takvim saati kütlesi (`mm`) */
  nominalFullHour0Mm: number;
  /** `H_0` saatinin geçmiş kesrine ait kütle (`mm`) */
  elapsedHour0MassMm: number;
  /** `H_0` saatinin kalan `minutely15` dilimlerinin toplam kütlesi (`M_{0,rem}`, `mm`) */
  remainingHour0MassMm: number;
  /** Sınırlandırılmış alt-saat kesri `f = clamp(subHourOffsetFrac, 0, 0.95)` */
  clampedSubHourOffsetFrac: number;
  /** `H_0` saatinin kalan kesri (`1 - f` veya ayrık çeyrek dilim karşılığı) */
  remainingHour0Fraction: number;
  /** `H_0` saatinde kalan `minutely15` dilim sayısı (`n_rem`) */
  remainingHour0SlotCount: number;
  /** Takvim saati kovalama sonucu */
  grouping: Minutely15BucketGrouping;
  /** Saat bazlı kütle korunumu denetim kayıtları */
  audits: HourBucketReconciliationAudit[];
  /** Tam saat kovalarındaki en büyük mutlak kütle hatası (`0.00` olmalı) */
  maxAbsMassResidualMm: number;
}

const ISO_DATE_HOUR_MINUTE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
const TIME_ONLY_HM_RE = /^(\d{1,2}):(\d{2})$/;

function resolveStepPrecision(step: number): { safeStep: number; decimals: number } {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 0.01;
  const inv = 1 / safeStep;
  const decimals = Math.max(0, Math.min(6, Math.round(Math.log10(Math.max(1, inv)))));
  return { safeStep, decimals };
}

function quantizeToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const { safeStep, decimals } = resolveStepPrecision(step);
  const quanta = Math.round(value / safeStep);
  return Number((quanta * safeStep).toFixed(decimals));
}

function sumRounded(values: ReadonlyArray<number>, decimals = 2): number {
  let acc = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) acc += v;
  }
  return Number(acc.toFixed(decimals));
}

/**
 * Saat içi geçmiş kesri fiziksel olarak güvenli `[0, 0.95]` aralığına sıkıştırır.
 */
export function clampSubHourOffsetFrac(subHourOffsetFrac: number | null | undefined): number {
  if (subHourOffsetFrac === null || subHourOffsetFrac === undefined || !Number.isFinite(subHourOffsetFrac)) {
    return 0;
  }
  return Math.max(0, Math.min(0.95, subHourOffsetFrac));
}

/**
 * Kuru/virga saatlerde yanıltıcı yağış WMO kodlarını (`>= 51`) bulutluluk oranına uygun
 * dürüst kuru gökyüzü WMO koduna (`0..3`, sis ise `45/48`, şiddetli kuru oraj ise `95`) çevirir.
 */
export function resolveDrySkyWmoCode(
  rawWeatherCode: number,
  cloudCoverPct = 50,
  lightningProbPct = 0
): number {
  const code = Number.isFinite(rawWeatherCode) ? Math.trunc(rawWeatherCode) : 0;
  if (code === 45 || code === 48) {
    return code;
  }
  if (code >= 95 && lightningProbPct >= 55) {
    return 95;
  }
  if (code >= 0 && code <= 3) {
    return code;
  }
  const cc = Number.isFinite(cloudCoverPct) ? cloudCoverPct : 50;
  return cc >= 78 ? 3 : cc >= 38 ? 2 : cc >= 15 ? 1 : 0;
}

function mapDryWmoToConditionTr(
  skyCode: number,
  precipProbabilityPct: number,
  wetBulbOrTempC: number,
  suppressWetHint: boolean
): string {
  const baseLabel =
    skyCode === 45 || skyCode === 48
      ? "Sisli"
      : skyCode >= 95
        ? "Gök Gürültülü Sağanak"
        : skyCode === 3
          ? "Çok Bulutlu"
          : skyCode === 2
            ? "Parçalı Bulutlu"
            : skyCode === 1
              ? "Az Bulutlu"
              : "Açık";

  if (!suppressWetHint && precipProbabilityPct >= 22 && skyCode < 95) {
    const wetHint =
      wetBulbOrTempC <= 0.2
        ? "Kar İhtimali"
        : wetBulbOrTempC <= 1.6
          ? "Sulu Kar İhtimali"
          : "Yağış İhtimali";
    return `${baseLabel} (${wetHint})`;
  }
  return baseLabel;
}

function resolveWetWmoAndConditionTr(params: {
  baseWmoCode: number;
  precipMmHr: number;
  phase: PrecipPhase;
  lightningProbPct: number;
  isThundersnow: boolean;
}): { weatherCode: number; condition: string } {
  const { baseWmoCode, precipMmHr, phase, lightningProbPct, isThundersnow } = params;
  const code = Number.isFinite(baseWmoCode) ? Math.trunc(baseWmoCode) : 0;

  if (isThundersnow && precipMmHr >= 0.2) {
    return {
      weatherCode: Math.max(code, 95),
      condition: "Gökgürültülü Kar (Thundersnow)"
    };
  }
  if (phase === "hail") {
    return {
      weatherCode: 96,
      condition: "Dolu Riskli Sağanak"
    };
  }
  if (lightningProbPct >= 58 && precipMmHr >= 0.4) {
    const wCode = Math.max(code, 95);
    return {
      weatherCode: wCode,
      condition: wCode >= 96 ? "Dolu Riskli Sağanak" : "Gök Gürültülü Sağanak"
    };
  }
  if (phase === "freezing_rain") {
    return {
      weatherCode: precipMmHr >= 1.5 ? 67 : 66,
      condition: "Donan Yağmur"
    };
  }
  if (phase === "sleet") {
    const wCode = code >= 51 && code <= 67 ? code : precipMmHr >= 1.5 ? 61 : 51;
    return {
      weatherCode: wCode,
      condition: "Karla Karışık Yağmur"
    };
  }
  if (phase === "snow") {
    const isSnowCode = (code >= 71 && code <= 77) || code === 85 || code === 86;
    const wCode = isSnowCode
      ? code
      : precipMmHr >= 2.2
        ? 75
        : precipMmHr >= 0.5
          ? 73
          : 71;
    const cond =
      wCode === 75 || wCode === 86
        ? "Yoğun Kar Yağışlı"
        : wCode === 73 || wCode === 85
          ? "Kar Yağışlı"
          : "Hafif Kar Yağışlı";
    return { weatherCode: wCode, condition: cond };
  }

  const isRainCode = (code >= 51 && code <= 65) || (code >= 80 && code <= 82);
  const wCode = isRainCode
    ? code
    : precipMmHr >= 3.5
      ? 65
      : precipMmHr >= 1.0
        ? 61
        : 51;
  const cond =
    wCode === 65 || wCode === 82
      ? "Kuvvetli Sağanak Yağışlı"
      : wCode === 63 || wCode === 81
        ? "Yağmurlu"
        : wCode >= 61 || wCode === 80
          ? "Hafif Yağmurlu"
          : "Çiseleme";
  return { weatherCode: wCode, condition: cond };
}

/**
 * Hamilton En-Büyük-Kalan (`Largest-Remainder` / Hare-Niemeyer) Kütle Paylaştırıcı.
 *
 * Verilen negatif olmayan ağırlıkları istenen `targetTotal` değerine `step` (`0.01` veya `0.1`)
 * adım hassasiyetinde yuvarlarken toplam yuvarlama hatasını **tam `0.00`** tutar:
 * `sum(apportionMassHamilton(w, M, step)) === quantizeToStep(M, step)`.
 */
export function apportionMassHamilton(
  weights: ReadonlyArray<number>,
  targetTotal: number,
  step: QuantizationStepMm = 0.01
): number[] {
  const n = weights.length;
  if (n === 0) return [];

  const { safeStep, decimals } = resolveStepPrecision(step);
  const targetQuanta =
    Number.isFinite(targetTotal) && targetTotal > 0
      ? Math.max(0, Math.round(targetTotal / safeStep))
      : 0;

  if (targetQuanta === 0) {
    return new Array<number>(n).fill(0);
  }

  const cleanWeights = new Array<number>(n);
  let weightSum = 0;
  for (let i = 0; i < n; i++) {
    const raw = weights[i];
    const clean = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
    cleanWeights[i] = clean;
    weightSum += clean;
  }

  const floorQuanta = new Array<number>(n);
  const remainders = new Array<number>(n);
  let floorSum = 0;

  for (let i = 0; i < n; i++) {
    const exactQuota =
      weightSum > 0 ? (targetQuanta * cleanWeights[i]) / weightSum : targetQuanta / n;
    const baseQ = Math.max(0, Math.floor(exactQuota));
    floorQuanta[i] = baseQ;
    remainders[i] = exactQuota - baseQ;
    floorSum += baseQ;
  }

  const deficit = targetQuanta - floorSum;
  if (deficit > 0) {
    const order = Array.from({ length: n }, (_, idx) => idx);
    order.sort((a, b) => {
      const remDiff = remainders[b] - remainders[a];
      if (Math.abs(remDiff) > 1e-12) return remDiff;
      const wDiff = cleanWeights[b] - cleanWeights[a];
      if (Math.abs(wDiff) > 1e-12) return wDiff;
      return a - b;
    });
    const giveCount = Math.min(deficit, n);
    for (let k = 0; k < giveCount; k++) {
      floorQuanta[order[k]] += 1;
    }
  } else if (deficit < 0) {
    // Sayısal taşma emniyeti (pratikte Math.floor ile oluşmaz ama tam değişmezliği garanti eder)
    const order = Array.from({ length: n }, (_, idx) => idx).filter(
      (idx) => floorQuanta[idx] > 0
    );
    order.sort((a, b) => a - b);
    let trim = -deficit;
    for (let k = order.length - 1; k >= 0 && trim > 0; k--) {
      const take = Math.min(floorQuanta[order[k]], trim);
      floorQuanta[order[k]] -= take;
      trim -= take;
    }
  }

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    out[i] = Number((floorQuanta[i] * safeStep).toFixed(decimals));
  }
  return out;
}

interface ParsedTimestampParts {
  kind: "iso" | "hm" | "none";
  hourKey?: string;
  year?: number;
  month?: number;
  day?: number;
  hour?: number;
  minute?: number;
}

function parseSlotTimestamp(rawTime: string | undefined, fallbackLabel?: string): ParsedTimestampParts {
  const candidate = (rawTime ?? "").trim();
  const isoMatch = ISO_DATE_HOUR_MINUTE_RE.exec(candidate);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = Number(isoMatch[4]);
    const minute = Number(isoMatch[5]);
    return {
      kind: "iso",
      hourKey: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T${isoMatch[4]}`,
      year,
      month,
      day,
      hour,
      minute
    };
  }

  const hmSource = TIME_ONLY_HM_RE.test(candidate)
    ? candidate
    : TIME_ONLY_HM_RE.test((fallbackLabel ?? "").trim())
      ? (fallbackLabel ?? "").trim()
      : "";
  const hmMatch = TIME_ONLY_HM_RE.exec(hmSource);
  if (hmMatch) {
    const hour = Number(hmMatch[1]);
    const minute = Number(hmMatch[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return {
        kind: "hm",
        hour,
        minute
      };
    }
  }

  return { kind: "none" };
}

function buildShiftedHourKeyAndTime(
  anchorYear: number,
  anchorMonth: number,
  anchorDay: number,
  anchorHour: number,
  addHours: number
): { hourKey: string; hourTime: string; hourOfDay: number } {
  const dt = new Date(Date.UTC(anchorYear, anchorMonth - 1, anchorDay, anchorHour + addHours, 0, 0));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  const h = String(dt.getUTCHours()).padStart(2, "0");
  const hourKey = `${y}-${m}-${d}T${h}`;
  return {
    hourKey,
    hourTime: `${hourKey}:00`,
    hourOfDay: dt.getUTCHours()
  };
}

/**
 * 1) Takvim Saati Kovalayıcı (`groupMinutely15ByHourlyBuckets`):
 *
 * Her `minutely15[j]` dilimini zaman damgasının takvim saati anahtarına (`"YYYY-MM-DDTHH"`,
 * ör. `"2026-11-29T14"`) göre ilgili `hourly[k]` (`k = 0..6`) kovasına eşler.
 * - Tam ISO zaman damgalarında doğrudan `"YYYY-MM-DDTHH"` saat anahtarı eşleşmesi yapar.
 * - Zaman damgası yalnızca `"HH:mm"` formatındaysa (gece yarısı `23:45 -> 00:00` geçişi dahil)
 *   veya eksikse, başlangıç saati ve `subHourOffsetFrac` üzerinden monoton dakika ilerlemesiyle
 *   kesin takvim kovasını çözer.
 */
export function groupMinutely15ByHourlyBuckets(
  minutely15: ReadonlyArray<Minutely15Point>,
  hourly?: ReadonlyArray<Pick<HourlyPoint, "time">>,
  options?: GroupMinutely15Options
): Minutely15BucketGrouping {
  const maxHourIndex = Math.max(0, Math.trunc(options?.maxHourIndex ?? 6));
  const firstSlotParsed =
    minutely15.length > 0
      ? parseSlotTimestamp(minutely15[0].time, minutely15[0].label)
      : ({ kind: "none" } as ParsedTimestampParts);

  const refIsoParsed = parseSlotTimestamp(
    options?.referenceStartIso ?? hourly?.[0]?.time
  );

  // `subHourOffsetFrac` verilmemişse ilk dilimin dakikasından güvenli biçimde çıkar
  const resolvedSubHourFrac =
    options?.subHourOffsetFrac !== undefined && Number.isFinite(options.subHourOffsetFrac)
      ? clampSubHourOffsetFrac(options.subHourOffsetFrac)
      : firstSlotParsed.minute !== undefined
        ? clampSubHourOffsetFrac(firstSlotParsed.minute / 60)
        : 0;

  let anchorYear = 1970;
  let anchorMonth = 1;
  let anchorDay = 1;
  let anchorHour = 0;

  if (refIsoParsed.kind === "iso") {
    anchorYear = refIsoParsed.year!;
    anchorMonth = refIsoParsed.month!;
    anchorDay = refIsoParsed.day!;
    anchorHour = refIsoParsed.hour!;
  } else if (refIsoParsed.kind === "hm") {
    anchorHour = refIsoParsed.hour!;
  } else if (firstSlotParsed.kind === "iso") {
    anchorYear = firstSlotParsed.year!;
    anchorMonth = firstSlotParsed.month!;
    anchorDay = firstSlotParsed.day!;
    anchorHour = firstSlotParsed.hour!;
  } else if (firstSlotParsed.kind === "hm") {
    anchorHour = firstSlotParsed.hour!;
  }

  const bucketCount =
    hourly && hourly.length > 0
      ? Math.min(maxHourIndex + 1, hourly.length)
      : maxHourIndex + 1;

  const buckets: HourlyMinutely15Bucket[] = [];
  const hourKeyToIndex = new Map<string, number>();

  for (let k = 0; k < bucketCount; k++) {
    const rawHTime = hourly?.[k]?.time;
    const hParsed = parseSlotTimestamp(rawHTime);
    let hourKey: string;
    let hourTime: string;

    if (hParsed.kind === "iso" && hParsed.hourKey) {
      hourKey = hParsed.hourKey;
      hourTime = rawHTime && rawHTime.length >= 16 ? rawHTime : `${hourKey}:00`;
    } else {
      const shifted = buildShiftedHourKeyAndTime(
        anchorYear,
        anchorMonth,
        anchorDay,
        anchorHour,
        k
      );
      hourKey = shifted.hourKey;
      hourTime = shifted.hourTime;
    }

    hourKeyToIndex.set(hourKey, k);
    buckets.push({
      hourIndex: k,
      hourKey,
      hourTime,
      slotIndices: [],
      remainingSlotIndices: [],
      elapsedSlotIndices: [],
      slots: [],
      slotCount: 0,
      remainingSlotCount: 0,
      isFullHourBucket: false,
      rawSlotPrecipSumMm: 0,
      rawRemainingSlotPrecipSumMm: 0,
      rawSlotSnowSumCm: 0,
      maxSlotPrecipMm: 0
    });
  }

  const slotToHourIndex = new Array<number>(minutely15.length).fill(-1);
  const slotMinuteInHour = new Array<number>(minutely15.length).fill(0);
  const unmatchedSlotIndices: number[] = [];

  // `"HH:mm"` veya zaman damgasız akışlar için saat başından itibaren kümülatif dakika izleyici
  const fallbackQuarterStartMin = Math.min(
    45,
    Math.floor((resolvedSubHourFrac * 60 + 1e-6) / 15) * 15
  );
  let runningElapsedMin: number | null = null;
  let prevClockTotalMin: number | null = null;

  for (let j = 0; j < minutely15.length; j++) {
    const pt = minutely15[j];
    const parsed = parseSlotTimestamp(pt.time, pt.label);
    let matchedK = -1;
    let minuteOfSlot = 0;

    if (parsed.kind === "iso" && parsed.hourKey) {
      minuteOfSlot = parsed.minute ?? 0;
      const idx = hourKeyToIndex.get(parsed.hourKey);
      if (idx !== undefined) {
        matchedK = idx;
      }
      const clockMin = (parsed.hour ?? 0) * 60 + minuteOfSlot;
      if (runningElapsedMin === null) {
        const hDiff = (((parsed.hour ?? anchorHour) - anchorHour) % 24 + 24) % 24;
        runningElapsedMin = hDiff * 60 + minuteOfSlot;
      } else if (prevClockTotalMin !== null) {
        const delta = ((clockMin - prevClockTotalMin) % 1440 + 1440) % 1440;
        runningElapsedMin += delta > 0 ? delta : 15;
      }
      prevClockTotalMin = clockMin;
    } else if (parsed.kind === "hm") {
      const slotH = parsed.hour ?? 0;
      minuteOfSlot = parsed.minute ?? 0;
      const clockMin = slotH * 60 + minuteOfSlot;
      if (runningElapsedMin === null) {
        const rawHourDiff = ((slotH - anchorHour) % 24 + 24) % 24;
        // İlk dilim önceki saate ait olamaz; 18 saatten büyük fark geçmiş dilim demektir
        if (rawHourDiff > 18) {
          runningElapsedMin = -(24 - rawHourDiff) * 60 + minuteOfSlot;
        } else {
          runningElapsedMin = rawHourDiff * 60 + minuteOfSlot;
        }
      } else if (prevClockTotalMin !== null) {
        const delta = ((clockMin - prevClockTotalMin) % 1440 + 1440) % 1440;
        runningElapsedMin += delta > 0 ? delta : 15;
      }
      prevClockTotalMin = clockMin;
      const kEst = Math.floor(runningElapsedMin / 60);
      if (kEst >= 0 && kEst < buckets.length) {
        matchedK = kEst;
      }
    } else {
      const elapsed = fallbackQuarterStartMin + j * 15;
      runningElapsedMin = elapsed;
      minuteOfSlot = ((elapsed % 60) + 60) % 60;
      const kEst = Math.floor(elapsed / 60);
      if (kEst >= 0 && kEst < buckets.length) {
        matchedK = kEst;
      }
    }

    slotMinuteInHour[j] = minuteOfSlot;
    if (matchedK >= 0 && matchedK < buckets.length) {
      slotToHourIndex[j] = matchedK;
      const b = buckets[matchedK];
      b.slotIndices.push(j);
      b.slots.push(pt);
    } else {
      unmatchedSlotIndices.push(j);
    }
  }

  const elapsedCutoffMin = resolvedSubHourFrac * 60;
  const byHourKey = new Map<string, HourlyMinutely15Bucket>();

  for (let k = 0; k < buckets.length; k++) {
    const b = buckets[k];
    b.slotCount = b.slotIndices.length;
    b.isFullHourBucket = b.slotCount === 4;

    let rawSum = 0;
    let rawRemSum = 0;
    let rawSnowSum = 0;
    let maxSlot = 0;

    for (let s = 0; s < b.slotIndices.length; s++) {
      const j = b.slotIndices[s];
      const pt = minutely15[j];
      const p = Number.isFinite(pt.precipitation) && pt.precipitation > 0 ? pt.precipitation : 0;
      const sn = Number.isFinite(pt.snowfall) && pt.snowfall > 0 ? pt.snowfall : 0;
      rawSum += p;
      rawSnowSum += sn;
      if (p > maxSlot) maxSlot = p;

      const slotEndMin = slotMinuteInHour[j] + 15;
      const isElapsedInH0 = k === 0 && resolvedSubHourFrac > 0 && slotEndMin <= elapsedCutoffMin + 1e-6;
      if (isElapsedInH0) {
        b.elapsedSlotIndices.push(j);
      } else {
        b.remainingSlotIndices.push(j);
        rawRemSum += p;
      }
    }

    b.remainingSlotCount = b.remainingSlotIndices.length;
    b.rawSlotPrecipSumMm = Number(rawSum.toFixed(2));
    b.rawRemainingSlotPrecipSumMm = Number(rawRemSum.toFixed(2));
    b.rawSlotSnowSumCm = Number(rawSnowSum.toFixed(2));
    b.maxSlotPrecipMm = Number(maxSlot.toFixed(2));
    byHourKey.set(b.hourKey, b);
  }

  return {
    buckets,
    byHourKey,
    slotToHourIndex,
    unmatchedSlotIndices,
    subHourOffsetFrac: resolvedSubHourFrac
  };
}

function isHourIndexVirgaVetoed(
  hourIndex: number,
  virgaVetoed: boolean | ReadonlyArray<boolean> | ReadonlySet<number> | undefined
): boolean {
  if (typeof virgaVetoed === "boolean") return virgaVetoed;
  if (Array.isArray(virgaVetoed)) return Boolean(virgaVetoed[hourIndex]);
  if (virgaVetoed instanceof Set) return virgaVetoed.has(hourIndex);
  return false;
}

function isBucketRadarWetConfirmed(params: {
  hourIndex: number;
  bucketSlotIndices: ReadonlyArray<number>;
  rawBucketPrecipMm: number;
  virgaVetoedForHour: boolean;
  radarConfirmedWet?: boolean;
  radarConfirmedByHour?: ReadonlyArray<boolean>;
  radarHorizonMinutes?: number;
}): boolean {
  const {
    hourIndex,
    bucketSlotIndices,
    rawBucketPrecipMm,
    virgaVetoedForHour,
    radarConfirmedWet,
    radarConfirmedByHour,
    radarHorizonMinutes
  } = params;

  if (virgaVetoedForHour) return false;

  if (radarHorizonMinutes !== undefined && Number.isFinite(radarHorizonMinutes)) {
    const hasSlotWithinHorizon = bucketSlotIndices.some((j) => j * 15 < radarHorizonMinutes);
    if (!hasSlotWithinHorizon) return false;
  }

  if (radarConfirmedByHour && radarConfirmedByHour[hourIndex] !== undefined) {
    return Boolean(radarConfirmedByHour[hourIndex]) && rawBucketPrecipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM;
  }

  return Boolean(radarConfirmedWet) && rawBucketPrecipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM;
}

function inferWetPhaseForSlot(
  slot: Minutely15Point,
  parentHour: HourlyPoint | undefined
): PrecipPhase {
  if (parentHour?.precipPhase && parentHour.precipPhase !== "none") {
    return parentHour.precipPhase;
  }
  if (slot.precipPhase && slot.precipPhase !== "none") {
    return slot.precipPhase;
  }
  if (slot.snowfall > 0) {
    return "snow";
  }
  const refTw = parentHour?.wetBulbC ?? slot.temperature - 0.8;
  if (refTw <= 0.35) return "snow";
  if (refTw <= 1.6) return "sleet";
  return "rain";
}

function calibrateSlotPoint(
  slot: Minutely15Point,
  targetPrecipMm: number,
  parentHour: HourlyPoint | undefined
): Minutely15Point {
  if (!Number.isFinite(targetPrecipMm) || targetPrecipMm <= 0) {
    const dryCode = resolveDrySkyWmoCode(
      slot.weatherCode,
      parentHour?.cloudCover ?? 50,
      parentHour?.lightningProbPct ?? 0
    );
    return {
      ...slot,
      precipitation: 0,
      rain: 0,
      snowfall: 0,
      precipPhase: "none",
      weatherCode: dryCode
    };
  }

  const phase = inferWetPhaseForSlot(slot, parentHour);
  const effSlr =
    parentHour?.snowSlr && parentHour.snowSlr > 0
      ? parentHour.snowSlr
      : slot.temperature <= -2
        ? 13
        : slot.temperature <= 0.5
          ? 10
          : 7;

  let snowfall = 0;
  let rain = targetPrecipMm;

  if (phase === "snow") {
    if (slot.precipitation > 0 && slot.snowfall > 0) {
      snowfall = Number((slot.snowfall * (targetPrecipMm / slot.precipitation)).toFixed(2));
    } else {
      snowfall = Number((targetPrecipMm * (effSlr / 10)).toFixed(2));
    }
    rain = 0;
  } else if (phase === "sleet") {
    snowfall = Number((targetPrecipMm * 0.45 * (effSlr / 10)).toFixed(2));
    rain = Number((targetPrecipMm * 0.55).toFixed(2));
  }

  const eqHourlyRateMmHr = targetPrecipMm * 4;
  const wetWmo =
    slot.weatherCode >= 51
      ? slot.weatherCode
      : resolveWetWmoAndConditionTr({
          baseWmoCode: slot.weatherCode,
          precipMmHr: eqHourlyRateMmHr,
          phase,
          lightningProbPct: parentHour?.lightningProbPct ?? 0,
          isThundersnow: Boolean(parentHour?.isThundersnow)
        }).weatherCode;

  return {
    ...slot,
    precipitation: targetPrecipMm,
    rain,
    snowfall,
    precipPhase: phase,
    weatherCode: wetWmo
  };
}

function rebuildHourlyPointWithMass<THourly extends HourlyPoint>(
  hour: THourly,
  targetPrecipMm: number,
  virgaVetoed: boolean
): THourly {
  const cleanMm =
    Number.isFinite(targetPrecipMm) && targetPrecipMm >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM
      ? targetPrecipMm
      : 0;

  if (!isWetActiveSample(cleanMm)) {
    const nextPop = virgaVetoed ? Math.min(hour.precipProbability, 15) : hour.precipProbability;
    const nextAirSnowProbPct =
      virgaVetoed || nextPop < 15
        ? 0
        : hour.airSnowProbPct !== undefined
          ? Math.min(hour.airSnowProbPct, nextPop)
          : undefined;
    const nextElevationBands =
      virgaVetoed && hour.elevationSnowBands
        ? hour.elevationSnowBands.map((b) =>
            b.isReferenceBand
              ? {
                  ...b,
                  precipPhase: "none" as const,
                  snowProbPct: 0,
                  airSnowCm: 0,
                  groundSnowCm: 0,
                  roadSnowCm: 0
                }
              : b
          )
        : hour.elevationSnowBands;
    const skyCode = resolveDrySkyWmoCode(
      hour.weatherCode,
      hour.cloudCover,
      hour.lightningProbPct ?? 0
    );
    const cond = mapDryWmoToConditionTr(
      skyCode,
      nextPop,
      hour.wetBulbC ?? hour.temperature,
      virgaVetoed
    );
    return {
      ...hour,
      precipitation: 0,
      precipProbability: nextPop,
      precipType: "none",
      precipPhase: "none",
      airSnowCm: 0,
      ...(nextAirSnowProbPct !== undefined ? { airSnowProbPct: nextAirSnowProbPct } : {}),
      ...(nextElevationBands !== undefined ? { elevationSnowBands: nextElevationBands } : {}),
      groundSnowCm: 0,
      roadSnowCm: 0,
      weatherCode: skyCode,
      condition: cond
    };
  }

  const tw = hour.wetBulbC ?? hour.temperature;
  const activePhase: PrecipPhase =
    hour.precipPhase && hour.precipPhase !== "none"
      ? hour.precipPhase
      : tw <= 0.35
        ? "snow"
        : tw <= 1.6
          ? "sleet"
          : "rain";

  let airSnowCm = hour.airSnowCm ?? 0;
  let groundSnowCm = hour.groundSnowCm ?? 0;
  let roadSnowCm = hour.roadSnowCm ?? 0;

  if (activePhase === "snow" || activePhase === "sleet") {
    if (hour.precipitation >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && airSnowCm > 0) {
      const scale = cleanMm / hour.precipitation;
      airSnowCm = Number((airSnowCm * scale).toFixed(1));
      groundSnowCm = Number((groundSnowCm * scale).toFixed(1));
      roadSnowCm = Number((roadSnowCm * scale).toFixed(1));
    } else {
      const slr = hour.snowSlr && hour.snowSlr > 0 ? hour.snowSlr : tw <= -2 ? 13 : 10;
      const snowFrac = activePhase === "snow" ? 1 : 0.45;
      const rawAir = cleanMm * snowFrac * (slr / 10);
      const soilT = hour.soilTempC ?? hour.temperature * 0.85 + 0.8;
      const roadT = hour.roadTempC ?? hour.temperature * 0.9 + 1.4;
      airSnowCm = rawAir < 0.04 ? 0 : Number(rawAir.toFixed(1));
      groundSnowCm =
        rawAir < 0.04
          ? 0
          : Number((rawAir * (soilT <= 0.2 ? 0.9 : soilT <= 1.5 ? 0.45 : 0)).toFixed(1));
      roadSnowCm =
        rawAir < 0.04
          ? 0
          : Number((rawAir * (roadT <= 0.1 ? 0.85 : roadT <= 1.0 ? 0.3 : 0)).toFixed(1));
    }
  } else {
    airSnowCm = 0;
    groundSnowCm = 0;
    roadSnowCm = 0;
  }

  const activeType: PrecipType =
    activePhase === "snow" || (activePhase === "sleet" && (airSnowCm >= 0.15 || tw <= 0.4))
      ? "snow"
      : "rain";

  const nextPop =
    cleanMm >= 0.12
      ? Math.max(80, hour.precipProbability)
      : Math.max(45, hour.precipProbability);

  const wetMeta = resolveWetWmoAndConditionTr({
    baseWmoCode: hour.weatherCode,
    precipMmHr: cleanMm,
    phase: activePhase,
    lightningProbPct: hour.lightningProbPct ?? 0,
    isThundersnow: Boolean(hour.isThundersnow)
  });

  const updatedConsensus = {
    ...hour.precipConsensus,
    maxMm: Math.max(hour.precipConsensus.maxMm, cleanMm),
    p90Mm:
      hour.precipConsensus.p90Mm !== undefined
        ? Math.max(hour.precipConsensus.p90Mm, cleanMm)
        : undefined
  };

  return {
    ...hour,
    precipitation: cleanMm,
    precipProbability: nextPop,
    precipConsensus: updatedConsensus,
    precipType: activeType,
    precipPhase: activePhase,
    airSnowCm,
    groundSnowCm,
    roadSnowCm,
    weatherCode: wetMeta.weatherCode,
    condition:
      Math.abs(cleanMm - hour.precipitation) < 1e-6 && hour.weatherCode >= 51
        ? hour.condition
        : wetMeta.condition
  };
}

function synchronizeCurrentWithHour0(
  current: CurrentWeather,
  reconciledHour0: HourlyPoint,
  clampedSubHourFrac: number
): CurrentWeather {
  return {
    ...current,
    precipitation: reconciledHour0.precipitation,
    precipProbability: reconciledHour0.precipProbability,
    precipConsensus: reconciledHour0.precipConsensus,
    precipType: reconciledHour0.precipType,
    precipPhase: reconciledHour0.precipPhase ?? "none",
    subHourOffsetFrac: clampedSubHourFrac,
    airSnowCmHr: reconciledHour0.airSnowCm ?? 0,
    groundSnowCmHr: reconciledHour0.groundSnowCm ?? 0,
    roadSnowCmHr: reconciledHour0.roadSnowCm ?? 0,
    weatherCode: reconciledHour0.weatherCode,
    condition: reconciledHour0.condition
  };
}

function computeRadarReconciledMass(
  hourlyMm: number,
  slotsSumMm: number,
  strategy: "envelope-max" | "confidence-blend",
  radarConfidenceWeight: number
): number {
  if (strategy === "confidence-blend") {
    const w = Math.max(0, Math.min(1, radarConfidenceWeight));
    return w * slotsSumMm + (1 - w) * hourlyMm;
  }
  return Math.max(hourlyMm, slotsSumMm);
}

/**
 * 2) Çift-Yönlü Virga / Kuru Kapı & Radar-NWP Kütle Uzlaştırıcısı (`reconcileMinutely15AndHourlyMass`):
 *
 * `minutely15` (15dk radar + NWP nowcast) ile `hourly[0..6]`, `nominalHour0` (`daily[0].precipSum`)
 * ve `current` (`"Şimdi"`) arasında tam kütle korunumu ve sıfır çelişki kurar:
 * - Kuru / Virga Kapısı: `hourly[k]` virga vetosu aldıysa veya `< 0.05 mm` olup radar aktif yağış
 *   doğrulamıyorsa o saate düşen tüm `minutely15` dilimleri `0` yapılır ve `weatherCode` temizlenir.
 * - Tam 4 dilimli gelecek saatler (`k >= 1`, `slotCount === 4`): `M_k` kütlesi Hamilton En-Büyük-Kalan
 *   yuvarlamasıyla dilimlere paylaştırılır (`sum(m_j) === hourly[k].precipitation`, `0.00` hata).
 * - Kısmi saat `H_0` (`k = 0`): Yarı-saat tuzağını önleyerek yalnızca `H_0` takvim saatine ait
 *   `n_rem` dilimi `M_{0,rem}` olarak uzlaştırır; `nominalFullHour0Mm = elapsed + M_{0,rem}` ile
 *   `15:00+` yağışının `daily[0].precipSum` içine çift yazılmasını engeller ve
 *   `current.precipitation === hourly[0].precipitation === hourly0DisplayMm` özdeşliğini korur.
 */
export function reconcileMinutely15AndHourlyMass<
  THourly extends HourlyPoint = HourlyPoint
>(
  input: ReconcileMinutely15AndHourlyInput<THourly>
): ReconcileMinutely15AndHourlyResult<THourly> {
  const { safeStep, decimals } = resolveStepPrecision(input.stepMm ?? 0.01);
  const strategy = input.reconciliationStrategy ?? "envelope-max";
  const radarWeight = input.radarConfidenceWeight ?? 0.78;
  const maxHourIndex = Math.max(0, Math.trunc(input.maxHourIndex ?? 6));

  const grouping = groupMinutely15ByHourlyBuckets(input.minutely15, input.hourly, {
    subHourOffsetFrac: input.subHourOffsetFrac,
    referenceStartIso: input.nominalHour0?.time ?? input.hourly[0]?.time,
    maxHourIndex
  });

  const f = clampSubHourOffsetFrac(
    input.subHourOffsetFrac !== undefined ? input.subHourOffsetFrac : grouping.subHourOffsetFrac
  );

  const nextMinutely15: Minutely15Point[] = input.minutely15.map((pt) => ({ ...pt }));
  const nextHourly: THourly[] = input.hourly.slice();
  const audits: HourBucketReconciliationAudit[] = [];

  let hourly0DisplayMm =
    input.hourly[0] !== undefined
      ? quantizeToStep(Math.max(0, input.hourly[0].precipitation), safeStep)
      : 0;
  let nominalFullHour0Mm =
    input.nominalHour0 !== undefined
      ? quantizeToStep(Math.max(0, input.nominalHour0.precipitation), safeStep)
      : hourly0DisplayMm;
  let elapsedHour0MassMm = 0;
  let remainingHour0MassMm = 0;
  let remainingHour0Fraction = Number((1 - f).toFixed(4));
  let remainingHour0SlotCount = 0;
  let maxAbsMassResidualMm = 0;

  for (let k = 0; k < grouping.buckets.length; k++) {
    const bucket = grouping.buckets[k];
    const hourPt = nextHourly[k];
    const virgaVetoedForHour = isHourIndexVirgaVetoed(k, input.virgaVetoed);
    if (!hourPt) {
      if (virgaVetoedForHour) {
        for (const j of bucket.slotIndices) {
          nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], 0, undefined);
        }
      }
      continue;
    }

    const priorHourlyMm = Math.max(0, Number.isFinite(hourPt.precipitation) ? hourPt.precipitation : 0);

    if (k === 0) {
      const priorNominalH0Mm = Math.max(
        0,
        input.nominalHour0 !== undefined && Number.isFinite(input.nominalHour0.precipitation)
          ? input.nominalHour0.precipitation
          : priorHourlyMm
      );
      const priorRateH0MmHr = Math.max(
        0,
        input.current !== undefined && Number.isFinite(input.current.precipitation)
          ? input.current.precipitation
          : priorHourlyMm
      );

      const remIndices = bucket.remainingSlotIndices;
      const nRem = remIndices.length;
      remainingHour0SlotCount = nRem;

      // Ayrık 15dk ızgarasında `nRem` dilim varsa bu dilimler tam `nRem / 4` saati kapsar;
      // böylece ör. 14:54'te 15dk dilimini 0.05 saate bölme tekilliği ve örtüşme oluşmaz.
      const effRemFrac = nRem > 0 ? Math.min(1, nRem / 4) : Math.max(0.05, 1 - f);
      const effElapsedFrac = nRem > 0 ? 1 - effRemFrac : f;
      remainingHour0Fraction = Number(effRemFrac.toFixed(4));

      const radarWetH0 = isBucketRadarWetConfirmed({
        hourIndex: 0,
        bucketSlotIndices: remIndices,
        rawBucketPrecipMm: bucket.rawRemainingSlotPrecipSumMm,
        virgaVetoedForHour,
        radarConfirmedWet: input.radarConfirmedWet,
        radarConfirmedByHour: input.radarConfirmedByHour,
        radarHorizonMinutes: input.radarHorizonMinutes
      });

      const isDryGateH0 =
        virgaVetoedForHour ||
        (priorRateH0MmHr < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && !radarWetH0);

      elapsedHour0MassMm = virgaVetoedForHour
        ? input.elapsedHour0ObservedMm !== null &&
          input.elapsedHour0ObservedMm !== undefined &&
          Number.isFinite(input.elapsedHour0ObservedMm)
          ? Math.max(0, input.elapsedHour0ObservedMm)
          : 0
        : input.elapsedHour0ObservedMm !== null &&
            input.elapsedHour0ObservedMm !== undefined &&
            Number.isFinite(input.elapsedHour0ObservedMm)
          ? Math.max(0, input.elapsedHour0ObservedMm)
          : effElapsedFrac * priorNominalH0Mm;

      if (isDryGateH0) {
        remainingHour0MassMm = 0;
        hourly0DisplayMm = 0;
        const rawNominal = quantizeToStep(elapsedHour0MassMm, safeStep);
        nominalFullHour0Mm =
          rawNominal >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM ? rawNominal : 0;

        for (const j of bucket.slotIndices) {
          nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], 0, hourPt);
        }
        nextHourly[0] = rebuildHourlyPointWithMass(hourPt, 0, virgaVetoedForHour);

        audits.push({
          hourIndex: 0,
          hourKey: bucket.hourKey,
          slotCount: bucket.slotCount,
          remainingSlotCount: nRem,
          regime: "dry_or_virga_veto",
          priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
          rawSlotsSumMm: bucket.rawRemainingSlotPrecipSumMm,
          reconciledHourlyMm: 0,
          reconciledSlotsSumMm: 0,
          massResidualMm: 0,
          virgaVetoed: virgaVetoedForHour,
          radarConfirmedWet: false
        });
        continue;
      }

      if (nRem === 0) {
        remainingHour0MassMm = quantizeToStep(effRemFrac * priorRateH0MmHr, safeStep);
        hourly0DisplayMm = quantizeToStep(priorRateH0MmHr, safeStep);
        const rawNominal = quantizeToStep(elapsedHour0MassMm + remainingHour0MassMm, safeStep);
        nominalFullHour0Mm =
          rawNominal >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM ? rawNominal : 0;
        nextHourly[0] = rebuildHourlyPointWithMass(
          hourPt,
          hourly0DisplayMm,
          virgaVetoedForHour
        );

        audits.push({
          hourIndex: 0,
          hourKey: bucket.hourKey,
          slotCount: bucket.slotCount,
          remainingSlotCount: 0,
          regime: "no_slots",
          priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
          rawSlotsSumMm: 0,
          reconciledHourlyMm: nextHourly[0].precipitation,
          reconciledSlotsSumMm: 0,
          massResidualMm: 0,
          virgaVetoed: false,
          radarConfirmedWet: radarWetH0
        });
        continue;
      }

      const priorExpectedRemMass = effRemFrac * priorRateH0MmHr;
      const rawRemSum = bucket.rawRemainingSlotPrecipSumMm;
      const targetRemMassUnrounded = radarWetH0
        ? computeRadarReconciledMass(priorExpectedRemMass, rawRemSum, strategy, radarWeight)
        : priorExpectedRemMass;

      let quantizedRemMass = quantizeToStep(targetRemMassUnrounded, safeStep);
      let derivedDisplayRate = quantizeToStep(quantizedRemMass / effRemFrac, safeStep);

      if (derivedDisplayRate < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM) {
        quantizedRemMass = 0;
        derivedDisplayRate = 0;
      }

      remainingHour0MassMm = quantizedRemMass;
      hourly0DisplayMm = derivedDisplayRate;

      const rawWeights = remIndices.map((j) => Math.max(0, nextMinutely15[j].precipitation));
      const apportionedRem = apportionMassHamilton(rawWeights, remainingHour0MassMm, safeStep);

      const updatedH0 = rebuildHourlyPointWithMass(
        hourPt,
        hourly0DisplayMm,
        virgaVetoedForHour
      );
      nextHourly[0] = updatedH0;

      if (bucket.elapsedSlotIndices.length > 0) {
        const elapsedWeights = bucket.elapsedSlotIndices.map((j) =>
          Math.max(0, nextMinutely15[j].precipitation)
        );
        const apportionedElapsed = apportionMassHamilton(
          elapsedWeights,
          quantizeToStep(elapsedHour0MassMm, safeStep),
          safeStep
        );
        for (let s = 0; s < bucket.elapsedSlotIndices.length; s++) {
          const j = bucket.elapsedSlotIndices[s];
          nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], apportionedElapsed[s], updatedH0);
        }
      }

      for (let s = 0; s < remIndices.length; s++) {
        const j = remIndices[s];
        nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], apportionedRem[s], updatedH0);
      }

      const reconciledRemSum = sumRounded(apportionedRem, decimals);
      const rawFullH0 = quantizeToStep(elapsedHour0MassMm + reconciledRemSum, safeStep);
      nominalFullHour0Mm =
        rawFullH0 >= PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM ? rawFullH0 : 0;

      const h0Residual =
        nRem === 4
          ? Number((reconciledRemSum - updatedH0.precipitation).toFixed(decimals))
          : Number((reconciledRemSum - remainingHour0MassMm).toFixed(decimals));
      if (Math.abs(h0Residual) > maxAbsMassResidualMm) {
        maxAbsMassResidualMm = Math.abs(h0Residual);
      }

      audits.push({
        hourIndex: 0,
        hourKey: bucket.hourKey,
        slotCount: bucket.slotCount,
        remainingSlotCount: nRem,
        regime: nRem === 4 ? (radarWetH0 ? "radar_wet_reconciled" : "nwp_wet_scaled") : "partial_hour0",
        priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
        rawSlotsSumMm: rawRemSum,
        reconciledHourlyMm: updatedH0.precipitation,
        reconciledSlotsSumMm: reconciledRemSum,
        massResidualMm: h0Residual,
        virgaVetoed: false,
        radarConfirmedWet: radarWetH0
      });
      continue;
    }

    // `k >= 1`: Gelecek saat kovaları (`hourly[1..6]`)
    if (bucket.slotCount === 0) {
      if (virgaVetoedForHour) {
        nextHourly[k] = rebuildHourlyPointWithMass(hourPt, 0, true);
      }
      audits.push({
        hourIndex: k,
        hourKey: bucket.hourKey,
        slotCount: 0,
        remainingSlotCount: 0,
        regime: virgaVetoedForHour ? "dry_or_virga_veto" : "no_slots",
        priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
        rawSlotsSumMm: 0,
        reconciledHourlyMm: nextHourly[k].precipitation,
        reconciledSlotsSumMm: 0,
        massResidualMm: 0,
        virgaVetoed: virgaVetoedForHour,
        radarConfirmedWet: false
      });
      continue;
    }

    const radarWetHk = isBucketRadarWetConfirmed({
      hourIndex: k,
      bucketSlotIndices: bucket.slotIndices,
      rawBucketPrecipMm: bucket.rawSlotPrecipSumMm,
      virgaVetoedForHour,
      radarConfirmedWet: input.radarConfirmedWet,
      radarConfirmedByHour: input.radarConfirmedByHour,
      radarHorizonMinutes: input.radarHorizonMinutes
    });

    const isDryGateHk =
      virgaVetoedForHour ||
      (priorHourlyMm < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM && !radarWetHk);

    if (isDryGateHk) {
      const updatedDryHour = rebuildHourlyPointWithMass(hourPt, 0, virgaVetoedForHour);
      nextHourly[k] = updatedDryHour;
      for (const j of bucket.slotIndices) {
        nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], 0, updatedDryHour);
      }
      audits.push({
        hourIndex: k,
        hourKey: bucket.hourKey,
        slotCount: bucket.slotCount,
        remainingSlotCount: bucket.slotCount,
        regime: "dry_or_virga_veto",
        priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
        rawSlotsSumMm: bucket.rawSlotPrecipSumMm,
        reconciledHourlyMm: 0,
        reconciledSlotsSumMm: 0,
        massResidualMm: 0,
        virgaVetoed: virgaVetoedForHour,
        radarConfirmedWet: false
      });
      continue;
    }

    if (bucket.isFullHourBucket) {
      // Tam 4 dilimli gelecek saat (`slotCount === 4`): tam kütle eşitliği `sum(m_j) === M_k`
      const unroundedMk = radarWetHk
        ? computeRadarReconciledMass(priorHourlyMm, bucket.rawSlotPrecipSumMm, strategy, radarWeight)
        : priorHourlyMm;
      let targetMk = quantizeToStep(unroundedMk, safeStep);
      if (targetMk < PRECIP_WETNESS_CONTRACT.WET_ACTIVE_MIN_MM) {
        targetMk = 0;
      }

      const updatedHour = rebuildHourlyPointWithMass(hourPt, targetMk, false);
      nextHourly[k] = updatedHour;

      const weights = bucket.slotIndices.map((j) => Math.max(0, nextMinutely15[j].precipitation));
      const apportioned = apportionMassHamilton(weights, updatedHour.precipitation, safeStep);
      for (let s = 0; s < bucket.slotIndices.length; s++) {
        const j = bucket.slotIndices[s];
        nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], apportioned[s], updatedHour);
      }

      const slotsSum = sumRounded(apportioned, decimals);
      const residual = Number((slotsSum - updatedHour.precipitation).toFixed(decimals));
      if (Math.abs(residual) > maxAbsMassResidualMm) {
        maxAbsMassResidualMm = Math.abs(residual);
      }

      audits.push({
        hourIndex: k,
        hourKey: bucket.hourKey,
        slotCount: 4,
        remainingSlotCount: 4,
        regime: radarWetHk ? "radar_wet_reconciled" : "nwp_wet_scaled",
        priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
        rawSlotsSumMm: bucket.rawSlotPrecipSumMm,
        reconciledHourlyMm: updatedHour.precipitation,
        reconciledSlotsSumMm: slotsSum,
        massResidualMm: residual,
        virgaVetoed: false,
        radarConfirmedWet: radarWetHk
      });
    } else {
      // Sonda kalan kısmi saat kovası (ör. `k = 6`, `slotCount = 1..3`)
      const covFrac = bucket.slotCount / 4;
      const expectedPartialMm = covFrac * priorHourlyMm;
      const targetPartialMm = quantizeToStep(
        radarWetHk
          ? computeRadarReconciledMass(expectedPartialMm, bucket.rawSlotPrecipSumMm, strategy, radarWeight)
          : expectedPartialMm,
        safeStep
      );
      const targetFullHourMm = radarWetHk
        ? quantizeToStep(
            Math.max(priorHourlyMm, targetPartialMm + (1 - covFrac) * priorHourlyMm),
            safeStep
          )
        : quantizeToStep(priorHourlyMm, safeStep);

      const updatedHour = rebuildHourlyPointWithMass(hourPt, targetFullHourMm, false);
      nextHourly[k] = updatedHour;

      const effectivePartialMm = updatedHour.precipitation > 0 ? targetPartialMm : 0;
      const weights = bucket.slotIndices.map((j) => Math.max(0, nextMinutely15[j].precipitation));
      const apportioned = apportionMassHamilton(weights, effectivePartialMm, safeStep);
      for (let s = 0; s < bucket.slotIndices.length; s++) {
        const j = bucket.slotIndices[s];
        nextMinutely15[j] = calibrateSlotPoint(nextMinutely15[j], apportioned[s], updatedHour);
      }

      const slotsSum = sumRounded(apportioned, decimals);
      const residual = Number((slotsSum - effectivePartialMm).toFixed(decimals));

      audits.push({
        hourIndex: k,
        hourKey: bucket.hourKey,
        slotCount: bucket.slotCount,
        remainingSlotCount: bucket.slotCount,
        regime: "partial_tail_hour",
        priorHourlyMm: Number(priorHourlyMm.toFixed(decimals)),
        rawSlotsSumMm: bucket.rawSlotPrecipSumMm,
        reconciledHourlyMm: updatedHour.precipitation,
        reconciledSlotsSumMm: slotsSum,
        massResidualMm: residual,
        virgaVetoed: false,
        radarConfirmedWet: radarWetHk
      });
    }
  }

  const baseNominalSource = input.nominalHour0 ?? input.hourly[0];
  const reconciledNominalHour0: THourly | undefined = baseNominalSource
    ? rebuildHourlyPointWithMass(
        baseNominalSource,
        nominalFullHour0Mm,
        isHourIndexVirgaVetoed(0, input.virgaVetoed)
      )
    : undefined;

  const reconciledCurrent: CurrentWeather | undefined =
    input.current && nextHourly[0]
      ? synchronizeCurrentWithHour0(input.current, nextHourly[0], f)
      : input.current;

  return {
    minutely15: nextMinutely15,
    hourly: nextHourly,
    nominalHour0: reconciledNominalHour0,
    current: reconciledCurrent,
    hourly0DisplayMm,
    nominalFullHour0Mm,
    elapsedHour0MassMm: Number(elapsedHour0MassMm.toFixed(decimals)),
    remainingHour0MassMm,
    clampedSubHourOffsetFrac: f,
    remainingHour0Fraction,
    remainingHour0SlotCount,
    grouping,
    audits,
    maxAbsMassResidualMm: Number(maxAbsMassResidualMm.toFixed(decimals))
  };
}
