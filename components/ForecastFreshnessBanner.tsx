"use client";

import { memo, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Radio,
  RefreshCw,
  WifiOff
} from "lucide-react";
import {
  useWeatherData,
  useWeatherRetryCountdown,
  useWeatherStatus
} from "@/context/WeatherContext";
import {
  formatClockTr,
  formatFreshnessAgeTr
} from "@/lib/forecast-resilience";
import { atmosUiSfx } from "@/lib/ui-sfx";

function ForecastFreshnessBannerBase() {
  const pathname = usePathname();
  const { bundle, activeLocation } = useWeatherData();
  const {
    error,
    isStale,
    isOffline,
    isRevalidating,
    loading,
    justRecovered,
    refreshWeather
  } = useWeatherStatus();
  const retryCountdownSec = useWeatherRetryCountdown();

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const isHomeRoute = !pathname || pathname === "/";
  const hasHardFailure = !bundle && Boolean(error || isOffline);
  const showHardFailureBanner = hasHardFailure && !isHomeRoute;

  const visible =
    pathname !== "/play" &&
    Boolean(
      justRecovered ||
        showHardFailureBanner ||
        (bundle && (isStale || isOffline))
    );

  useEffect(() => {
    if (!visible) return;
    const tick = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(tick);
  }, [visible]);

  if (!visible) return null;

  if (justRecovered && !isStale && !isOffline && !hasHardFailure) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mx-auto mb-4 max-w-7xl px-4 sm:px-6 lg:px-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-signal-emerald/40 bg-[#061814]/[0.94] px-4 py-2.5 text-xs text-ink-primary shadow-[0_10px_30px_rgba(0,0,0,0.35)]">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-signal-emerald" />
            <span className="font-medium text-emerald-200">
              Bağlantı yeniden sağlandı
            </span>
            <span className="hidden text-ink-secondary sm:inline">
              · Hava durumu verileri güncellendi.
            </span>
          </div>
          {bundle && (
            <span className="font-mono text-[11px] text-emerald-300/90 tabular">
              Güncellendi · {formatClockTr(bundle.fetchedAt, bundle.timezone)}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (!bundle) {
    if (!showHardFailureBanner) return null;

    const hardBorderCls = isOffline
      ? "border-signal-amber/45 bg-[#161006]/95"
      : "border-rose-500/40 bg-[#19080c]/95";
    const hardAccentTextCls = isOffline ? "text-amber-200" : "text-rose-200";
    const hardBadgeCls = isOffline
      ? "border-signal-amber/35 bg-signal-amber/15 text-amber-200"
      : "border-rose-500/35 bg-rose-500/15 text-rose-200";

    return (
      <div
        role="alert"
        aria-live="polite"
        className="mx-auto mb-4 max-w-7xl px-4 sm:px-6 lg:px-8"
      >
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs shadow-[0_12px_34px_rgba(0,0,0,0.42)] ${hardBorderCls}`}
        >
          <div className="flex min-w-[14rem] flex-1 items-start gap-3 sm:items-center">
            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border sm:mt-0 ${hardBadgeCls}`}
            >
              {isOffline ? (
                <WifiOff aria-hidden="true" className="h-4 w-4" />
              ) : (
                <AlertTriangle aria-hidden="true" className="h-4 w-4" />
              )}
            </div>

            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`font-display text-xs sm:text-sm font-semibold ${hardAccentTextCls}`}
                >
                  {activeLocation.name} ·{" "}
                  {isOffline ? "Çevrimdışı Mod" : "Veriler şu an alınamıyor"}
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-ink-secondary leading-relaxed">
                {error ??
                  "İnternet bağlantınızı kontrol edip yeniden deneyin."}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular">
            {!isOffline &&
              retryCountdownSec !== null &&
              retryCountdownSec > 0 &&
              !loading &&
              !isRevalidating && (
                <span className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-ink-secondary">
                  Yeniden deneme: {retryCountdownSec} sn
                </span>
              )}

            <button
              type="button"
              disabled={loading || isRevalidating}
              onClick={() => {
                atmosUiSfx.playNavTick();
                void refreshWeather();
              }}
              className="atmos-btn inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.08] px-3 py-1.5 font-medium text-ink-primary hover:bg-white/[0.14] disabled:opacity-60"
            >
              <RefreshCw aria-hidden="true"
                className={`h-3.5 w-3.5 ${
                  loading || isRevalidating
                    ? "animate-spin text-[var(--atmos-accent)]"
                    : ""
                }`}
              />
              <span>
                {loading || isRevalidating ? "Yükleniyor..." : "Yeniden Dene"}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const ageText = formatFreshnessAgeTr(bundle.fetchedAt, nowMs);
  const clockText = formatClockTr(bundle.fetchedAt, bundle.timezone);

  const headlineText = isOffline
    ? "Çevrimdışı görünüm · Son kaydedilen veriler gösteriliyor"
    : "Veriler güncelleniyor · Son kaydedilen tahmin gösteriliyor";
  const detailText = isOffline
    ? "İnternet bağlantısı sağlandığında hava durumu otomatik olarak güncellenecek."
    : "Güncel veriler arka planda yenileniyor.";

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-auto mb-4 max-w-7xl px-4 sm:px-6 lg:px-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-signal-amber/40 bg-[#161006]/[0.94] px-4 py-3 text-xs shadow-[0_12px_34px_rgba(0,0,0,0.42)]">
        <div className="flex min-w-[14rem] flex-1 items-start gap-3 sm:items-center">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-signal-amber/35 bg-signal-amber/15 text-amber-200 sm:mt-0">
            {isOffline ? (
              <WifiOff aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Radio aria-hidden="true" className="h-4 w-4" />
            )}
          </div>

          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-xs sm:text-sm font-semibold text-amber-200">
                {headlineText}
              </span>
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-secondary tabular">
                <Clock aria-hidden="true" className="h-3 w-3 opacity-75" />
                Son güncelleme: {clockText} ({ageText})
              </span>
            </div>
            <p className="text-[11px] sm:text-xs text-ink-secondary leading-relaxed">
              {detailText}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular">
          {!isOffline &&
            retryCountdownSec !== null &&
            retryCountdownSec > 0 &&
            !isRevalidating && (
              <span className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-ink-secondary">
                Yeniden deneme: {retryCountdownSec} sn
              </span>
            )}

          <button
            type="button"
            disabled={loading || isRevalidating}
            onClick={() => {
              atmosUiSfx.playNavTick();
              void refreshWeather();
            }}
            className="atmos-btn inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.08] px-3 py-1.5 font-medium text-ink-primary hover:bg-white/[0.14] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true"
              className={`h-3.5 w-3.5 ${
                loading || isRevalidating
                  ? "animate-spin text-[var(--atmos-accent)]"
                  : ""
              }`}
            />
            <span>
              {loading || isRevalidating ? "Yükleniyor..." : "Şimdi Güncelle"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

const ForecastFreshnessBanner = memo(ForecastFreshnessBannerBase);
export default ForecastFreshnessBanner;
