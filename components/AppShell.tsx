"use client";

import {
  memo,
  ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import dynamic from "next/dynamic";
import {
  Activity,
  Cloud,
  CloudLightning,
  Command,
  LayoutList,
  MapPin,
  Mountain,
  Radar,
  Snowflake,
  VolumeX
} from "lucide-react";
import { useWeatherData, useWeatherScrub } from "@/context/WeatherContext";
import { buildLocationHref } from "@/lib/location-url";
import { atmosUiSfx } from "@/lib/ui-sfx";
import {
  BURSA_CURATED_LOCATIONS,
  formatElevation
} from "@/lib/weather-client";
import type { GeoLocation, WeatherBundle } from "@/lib/weather-types";
import CitySearch from "./CitySearch";
import AtmosphereAudio from "./AtmosphereAudio";
import WeatherThemeSync from "./WeatherThemeSync";
import RouteTransitionStage from "./RouteTransitionStage";
import ForecastFreshnessBanner from "./ForecastFreshnessBanner";

const StormScene = dynamic(() => import("./StormScene"), {
  ssr: false,
  loading: () => <div className="fixed inset-0 z-0 bg-obsidian-950" />
});

const CommandPalette = dynamic(() => import("./CommandPalette"), {
  ssr: false
});

const NAV_TABS = [
  { href: "/", label: "Hava", icon: Cloud },
  { href: "/world", label: "Radar", icon: Radar },
  { href: "/dashboard", label: "İstasyonlar", icon: LayoutList },
  { href: "/lab", label: "Modeller", icon: Activity },
  { href: "/play", label: "Bulut Savaşı", icon: CloudLightning }
] as const;

export type SubLocationRoleKind = "coast" | "plain" | "foothill" | "summit";

export type ProvinceQuickChipItem = {
  loc: GeoLocation;
  role: SubLocationRoleKind;
  roleLabel: string;
  elevationM: number;
};

export const QUICK_CHIP_ROLE_LABELS_TR: Record<SubLocationRoleKind, string> = {
  coast: "Kıyı",
  plain: "Ova/Merkez",
  foothill: "Yamaç",
  summit: "Zirve/Kayak"
};

/**
 * Aktif konumun Türkiye plaka kodunu (`TR-01..TR-81`) veya küresel (`GLOBAL`) kimliğini
 * sunucu tablolarını istemciye yüklemeden hafif ve sızıntısız olarak çözer.
 */
export function resolveShellProvinceCode(
  loc: GeoLocation,
  summaryProvinceCode?: string | null
): string | null {
  if (loc.provinceCode === "GLOBAL") return "GLOBAL";
  if (loc.countryCode && loc.countryCode.toUpperCase() !== "TR") {
    return "GLOBAL";
  }
  if (loc.provinceCode && /^TR-\d{2}$/.test(loc.provinceCode)) {
    return loc.provinceCode;
  }
  if (loc.id === "bursa-tr" || loc.id?.startsWith("bursa-")) {
    return "TR-16";
  }
  const trIdMatch = /^tr-(\d{2})-/i.exec(loc.id ?? "");
  if (trIdMatch) {
    return `TR-${trIdMatch[1]}`;
  }
  if (
    (loc.countryCode === "TR" || loc.country === "Türkiye") &&
    summaryProvinceCode &&
    /^TR-\d{2}$/.test(summaryProvinceCode)
  ) {
    return summaryProvinceCode;
  }
  return null;
}

/**
 * Aktif konumun doğrulanmış rakımını (m) çözer; eski bir ilin bundle rakımını asla sızdırmaz.
 */
export function resolveShellVerifiedElevation(
  activeLocation: GeoLocation,
  bundle: WeatherBundle | null
): number | undefined {
  if (
    typeof activeLocation.elevation === "number" &&
    Number.isFinite(activeLocation.elevation)
  ) {
    return activeLocation.elevation;
  }
  if (
    bundle?.location &&
    typeof bundle.location.elevation === "number" &&
    Number.isFinite(bundle.location.elevation) &&
    Math.abs(bundle.location.lat - activeLocation.lat) <= 0.05 &&
    Math.abs(bundle.location.lon - activeLocation.lon) <= 0.05
  ) {
    return bundle.location.elevation;
  }
  return undefined;
}

/**
 * 80 Türkiye ili (`provinceCode !== "TR-16"`) alt-lokasyon veya kanonik merkez öğesini
 * hiçbir kimlik alanı düşürmeden eksiksiz `GeoLocation` nesnesine dönüştürür.
 */
export function buildProvinceSubLocationGeo(
  sub: {
    id: string;
    name: string;
    lat: number;
    lon: number;
    elevationM: number;
  },
  provinceSummary: {
    provinceCode: string;
    provinceName: string;
  }
): GeoLocation {
  return {
    id: sub.id,
    name: sub.name,
    admin1: provinceSummary.provinceName,
    district: sub.id.endsWith("-merkez") ? undefined : sub.name,
    provinceCode: provinceSummary.provinceCode,
    country: "Türkiye",
    countryCode: "TR",
    lat: sub.lat,
    lon: sub.lon,
    elevation: sub.elevationM,
    timezone: "Europe/Istanbul"
  };
}

function inferBursaCuratedRole(elevM: number): SubLocationRoleKind {
  if (elevM >= 1200) return "summit";
  if (elevM <= 35) return "coast";
  if (elevM >= 180) return "foothill";
  return "plain";
}

/**
 * 81 il için yatay hızlı-geçiş çip şeridi öğelerini üretir:
 * - `TR-16` Bursa seçiliyken dondurulmuş `BURSA_CURATED_LOCATIONS` kimliklerini birebir korur.
 * - Diğer 80 Türkiye ilinde (`bundle.provinceSummary.provinceCode !== "TR-16"`) ilin
 *   `canonicalCenter` + `curatedSubLocations` öğelerini tam `GeoLocation` kimliğiyle üretir.
 * - Yurt dışı (`GLOBAL`) konumlarda boş dizi döner; sabit Bursa metni asla sızmaz.
 */
export function buildProvinceQuickChips(
  activeLocation: GeoLocation,
  bundle: WeatherBundle | null
): {
  headerBadge: string | null;
  headerTitle: string | null;
  chips: ProvinceQuickChipItem[];
} {
  const activeProvinceCode = resolveShellProvinceCode(
    activeLocation,
    bundle?.provinceSummary?.provinceCode
  );

  if (activeProvinceCode === "TR-16") {
    return {
      headerBadge: "TR-16",
      headerTitle: "Bursa",
      chips: BURSA_CURATED_LOCATIONS.map((loc) => {
        const elev = loc.elevation ?? 100;
        const role = inferBursaCuratedRole(elev);
        return {
          loc,
          role,
          roleLabel: QUICK_CHIP_ROLE_LABELS_TR[role],
          elevationM: elev
        };
      })
    };
  }

  if (
    bundle?.provinceSummary &&
    bundle.provinceSummary.provinceCode !== "TR-16" &&
    bundle.provinceSummary.curatedSubLocations.length > 0 &&
    (!activeProvinceCode ||
      activeProvinceCode === bundle.provinceSummary.provinceCode)
  ) {
    const summary = bundle.provinceSummary;
    const chips: ProvinceQuickChipItem[] = [];
    const seenIds = new Set<string>();

    if (summary.canonicalCenter?.id) {
      const center = summary.canonicalCenter;
      seenIds.add(center.id);
      const centerGeo: GeoLocation = {
        id: center.id,
        name: center.name,
        admin1: summary.provinceName,
        district: center.id.endsWith("-merkez") ? undefined : center.name,
        provinceCode: summary.provinceCode,
        country: "Türkiye",
        countryCode: "TR",
        lat: center.lat,
        lon: center.lon,
        elevation: center.elevationM,
        timezone: "Europe/Istanbul"
      };
      chips.push({
        loc: centerGeo,
        role: "plain",
        roleLabel: QUICK_CHIP_ROLE_LABELS_TR.plain,
        elevationM: center.elevationM
      });
    }

    for (const sub of summary.curatedSubLocations) {
      if (seenIds.has(sub.id)) continue;
      seenIds.add(sub.id);
      const subGeo: GeoLocation = {
        id: sub.id,
        name: sub.name,
        admin1: bundle.provinceSummary.provinceName,
        district: sub.id.endsWith("-merkez") ? undefined : sub.name,
        provinceCode: bundle.provinceSummary.provinceCode,
        country: "Türkiye",
        countryCode: "TR",
        lat: sub.lat,
        lon: sub.lon,
        elevation: sub.elevationM,
        timezone: "Europe/Istanbul"
      };
      const role: SubLocationRoleKind = sub.role ?? "plain";
      chips.push({
        loc: subGeo,
        role,
        roleLabel: QUICK_CHIP_ROLE_LABELS_TR[role] ?? "Ova/Merkez",
        elevationM: sub.elevationM
      });
    }

    return {
      headerBadge: summary.provinceCode,
      headerTitle: summary.provinceName,
      chips
    };
  }

  return {
    headerBadge: null,
    headerTitle: null,
    chips: []
  };
}

/** İzole marka amblemi: yalnızca kendisi rüzgar hızını dinler; AppShell yeniden çizilmez! */
const AtmosBrandMark = memo(function AtmosBrandMark() {
  const { atmosphere } = useWeatherScrub();
  const durSec = Math.max(5.5, Math.min(20, 22 - atmosphere.windSpeed * 0.25));
  return (
    <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
      <svg
        viewBox="0 0 28 28"
        className="h-6 w-6"
        style={{ animation: `atmosIsobarSpin ${durSec.toFixed(1)}s linear infinite` }}
        aria-hidden="true"
      >
        <circle
          cx="14"
          cy="14"
          r="11"
          fill="none"
          stroke="rgba(var(--atmos-rim-rgb), 0.28)"
          strokeWidth="1.2"
          strokeDasharray="16 9"
        />
        <path
          d="M 14 4.5 A 9.5 9.5 0 0 1 23.2 11.8"
          fill="none"
          stroke="var(--atmos-accent)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M 14 23.5 A 9.5 9.5 0 0 1 4.8 16.2"
          fill="none"
          stroke="rgba(var(--atmos-rim-rgb), 0.72)"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
      <span
        className="absolute h-2 w-2 rounded-full"
        style={{
          backgroundColor: "var(--atmos-accent)",
          boxShadow: "0 0 10px var(--atmos-accent)"
        }}
      />
    </span>
  );
});

/** İzole arka plan sahne & ses köprüsü: zaman kaydırıcısı hareket ettiğinde üst menü ve sayfa kabuğu 0 kez render olur! */
const AtmosSkyAndAudioStage = memo(function AtmosSkyAndAudioStage({
  skipSkyBackdrop,
  audioEnabled,
  muffled,
  suspendAmbientAudio
}: {
  skipSkyBackdrop: boolean;
  audioEnabled: boolean;
  muffled: boolean;
  suspendAmbientAudio: boolean;
}) {
  const { atmosphere } = useWeatherScrub();
  return (
    <>
      {!skipSkyBackdrop ? (
        <StormScene atmosphere={atmosphere} />
      ) : (
        <div className="fixed inset-0 z-0 bg-[#05080f]" />
      )}
      <AtmosphereAudio
        atmosphere={atmosphere}
        enabled={audioEnabled}
        volume={0.45}
        muffled={muffled}
        suspended={suspendAmbientAudio}
      />
    </>
  );
});

function LiveAudioEq() {
  return (
    <span className="flex h-4 items-end gap-[2.5px]" aria-hidden="true">
      <span className="atmos-eq-1 h-3.5 w-[2.5px] origin-bottom rounded-full bg-[var(--atmos-accent)]" />
      <span className="atmos-eq-2 h-4 w-[2.5px] origin-bottom rounded-full bg-[var(--atmos-accent)]" />
      <span className="atmos-eq-3 h-3 w-[2.5px] origin-bottom rounded-full bg-[var(--atmos-accent)]" />
      <span className="atmos-eq-4 h-3.5 w-[2.5px] origin-bottom rounded-full bg-[var(--atmos-accent)]" />
    </span>
  );
}

export default function AppShell({ children }: { children?: ReactNode }) {
  const pathname = usePathname();

  // Sayfa geçişinde en üste dön (ör. /dashboard → /lab'de başlık kesik kalmasın)
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [pathname]);
  const {
    bundle,
    activeLocation,
    setActiveLocation,
    unit,
    setUnit,
    audioEnabled,
    setAudioEnabled,
    searchOpen,
    setSearchOpen
  } = useWeatherData();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMounted, setPaletteMounted] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [searchOpenSources, setSearchOpenSources] = useState<{
    desktop: boolean;
    mobile: boolean;
  }>({
    desktop: false,
    mobile: false
  });

  const handleDesktopSearchOpenChange = useCallback((open: boolean) => {
    setSearchOpenSources((prev) =>
      prev.desktop === open ? prev : { ...prev, desktop: open }
    );
  }, []);

  const handleMobileSearchOpenChange = useCallback((open: boolean) => {
    setSearchOpenSources((prev) =>
      prev.mobile === open ? prev : { ...prev, mobile: open }
    );
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      setSearchOpen(searchOpenSources.desktop || searchOpenSources.mobile);
      return;
    }

    const mql = window.matchMedia("(min-width: 640px)");
    const nextDesktop = mql.matches ? searchOpenSources.desktop : false;
    const nextMobile = mql.matches ? false : searchOpenSources.mobile;
    setSearchOpen(nextDesktop || nextMobile);
  }, [searchOpenSources, setSearchOpen]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const mql = window.matchMedia("(min-width: 640px)");
    const handleViewportCrossing = (matchesDesktop: boolean) => {
      setSearchOpenSources((prev) => {
        const nextDesktop = matchesDesktop ? prev.desktop : false;
        const nextMobile = matchesDesktop ? false : prev.mobile;
        if (prev.desktop === nextDesktop && prev.mobile === nextMobile) {
          return prev;
        }
        return { desktop: nextDesktop, mobile: nextMobile };
      });
    };

    handleViewportCrossing(mql.matches);
    const onChange = (e: MediaQueryListEvent) => {
      handleViewportCrossing(e.matches);
    };

    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  const openPalette = useCallback(() => {
    setPaletteMounted(true);
    setPaletteOpen(true);
  }, []);

  const navContainerRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false
  });

  const measureActivePill = useCallback(() => {
    const container = navContainerRef.current;
    const activeEl = tabRefs.current[pathname];
    if (!container || !activeEl) return;
    const cRect = container.getBoundingClientRect();
    const aRect = activeEl.getBoundingClientRect();
    setPill({
      left: aRect.left - cRect.left,
      width: aRect.width,
      ready: aRect.width > 0
    });
  }, [pathname]);

  useLayoutEffect(() => {
    const raf = window.requestAnimationFrame(() => measureActivePill());
    return () => window.cancelAnimationFrame(raf);
  }, [measureActivePill]);

  useEffect(() => {
    const onResize = () => measureActivePill();
    window.addEventListener("resize", onResize, { passive: true });
    const navEl = navContainerRef.current;
    const ro = navEl ? new ResizeObserver(() => measureActivePill()) : null;
    if (navEl && ro) ro.observe(navEl);
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => measureActivePill());
    }
    return () => {
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
    };
  }, [measureActivePill]);

  useEffect(() => {
    const onScroll = () => {
      const next = window.scrollY > 18;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteMounted(true);
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const activeProvinceCode = useMemo(
    () =>
      resolveShellProvinceCode(
        activeLocation,
        bundle?.provinceSummary?.provinceCode
      ),
    [activeLocation, bundle?.provinceSummary?.provinceCode]
  );

  const trPlateBadge =
    activeProvinceCode && /^TR-\d{2}$/.test(activeProvinceCode)
      ? activeProvinceCode
      : null;

  const verifiedElevationM = useMemo(
    () => resolveShellVerifiedElevation(activeLocation, bundle),
    [activeLocation, bundle]
  );

  const distinctDistrictLabel = useMemo(() => {
    const rawDistrict = activeLocation.district?.trim();
    if (!rawDistrict) return null;
    if (
      rawDistrict.toLocaleLowerCase("tr-TR") ===
      activeLocation.name.trim().toLocaleLowerCase("tr-TR")
    ) {
      return null;
    }
    return rawDistrict;
  }, [activeLocation.district, activeLocation.name]);

  const quickStrip = useMemo(
    () => buildProvinceQuickChips(activeLocation, bundle),
    [activeLocation, bundle]
  );

  const activeChipId = useMemo(() => {
    if (quickStrip.chips.length === 0) return null;
    const exactById = quickStrip.chips.find(
      (c) => c.loc.id === activeLocation.id
    );
    if (exactById) return exactById.loc.id;
    const byCoords = quickStrip.chips.find(
      (c) =>
        Math.abs(c.loc.lat - activeLocation.lat) < 0.004 &&
        Math.abs(c.loc.lon - activeLocation.lon) < 0.004
    );
    return byCoords?.loc.id ?? null;
  }, [quickStrip.chips, activeLocation.id, activeLocation.lat, activeLocation.lon]);

  const skipSkyBackdrop = pathname === "/world" || pathname === "/play";
  const suspendAmbientAudio = pathname === "/play";
  const showQuickSubLocationStrip =
    pathname !== "/" && pathname !== "/play" && quickStrip.chips.length > 0;

  const activeMobileIdx = Math.max(
    0,
    NAV_TABS.findIndex((t) => t.href === pathname)
  );

  return (
    <div className="relative min-h-screen">
      {/* Canlı Hava Durumu Renk DNA'sı + Sıfır-Reflow İmleç Takipçisi */}
      <WeatherThemeSync />

      {/* İzole 3D Gökyüzü + Ortam Sesi Katmanı */}
      <AtmosSkyAndAudioStage
        skipSkyBackdrop={skipSkyBackdrop}
        audioEnabled={audioEnabled}
        muffled={searchOpen || paletteOpen}
        suspendAmbientAudio={suspendAmbientAudio}
      />

      {/* İzole GPU Şimşek Yansıma Katmanı (0 DOM Recalculate Style!) */}
      <div
        id="atmos-lightning-flash"
        aria-hidden="true"
        style={{ opacity: 0 }}
        className="pointer-events-none fixed inset-0 z-[1] bg-sky-200 will-change-[opacity]"
      />

      {/* Sıfır-Filtreli (mix-blend-overlay olmayan) Mikro Optik Doku */}
      <div
        aria-hidden="true"
        className="atmos-grain pointer-events-none fixed inset-0 z-[2] opacity-40"
      />

      {/* Uzaysal Komut Merkezi (yalnızca ilk açılışta tembel yüklenir) */}
      {paletteMounted && (
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      )}

      {/* Yüzen Optik Cam Üst Bar */}
      <header
        className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
          scrolled
            ? "border-b border-white/[0.14] bg-[#050912]/[0.94] shadow-[0_14px_44px_rgba(0,0,0,0.62)] backdrop-blur-2xl"
            : "border-b border-white/[0.09] bg-[#060a14]/[0.86] backdrop-blur-xl"
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px opacity-70"
          style={{
            background:
              "linear-gradient(90deg, transparent 5%, rgba(var(--atmos-accent-rgb), 0.45) 50%, transparent 95%)"
          }}
        />

        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2.5 px-4 py-2 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3 xl:gap-4">
            <Link
              href={buildLocationHref("/", activeLocation)}
              className="group flex shrink-0 items-center gap-2 font-display text-base font-bold tracking-[0.14em] text-ink-primary"
            >
              <AtmosBrandMark />
              <span className="transition-colors group-hover:text-white">ATMOS</span>
            </Link>

            <nav
              ref={navContainerRef}
              aria-label="Ana sekmeler"
              className="relative hidden lg:flex shrink-0 items-center gap-0.5 rounded-xl border border-white/[0.07] bg-white/[0.025] p-0.5"
            >
              {pill.ready && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-0.5 top-0.5 rounded-[10px] border border-[rgba(var(--atmos-rim-rgb),0.28)] bg-white/[0.095] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_0_20px_-6px_rgba(var(--atmos-accent-rgb),0.55)]"
                  style={{
                    transform: `translate3d(${pill.left}px, 0, 0)`,
                    width: `${pill.width}px`,
                    transition:
                      "transform 340ms cubic-bezier(0.34, 1.38, 0.64, 1), width 340ms cubic-bezier(0.34, 1.38, 0.64, 1)"
                  }}
                >
                  <span
                    className="absolute bottom-0 left-3 right-3 h-[1.5px] rounded-full"
                    style={{
                      background:
                        "linear-gradient(90deg, transparent, var(--atmos-accent), transparent)"
                    }}
                  />
                </span>
              )}

              {NAV_TABS.map(({ href, label, icon: Icon }) => {
                const active = pathname === href;
                return (
                  <Link
                    key={href}
                    href={buildLocationHref(href, activeLocation)}
                    aria-current={active ? "page" : undefined}
                    ref={(el) => {
                      tabRefs.current[href] = el;
                    }}
                    className={`relative z-10 flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[10px] px-2.5 py-1.5 text-xs xl:px-3 xl:text-[13px] font-medium transition-colors duration-200 ${
                      active
                        ? "text-white"
                        : "text-ink-secondary hover:text-ink-primary"
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
                        active ? "text-[var(--atmos-accent)] scale-105" : "opacity-75"
                      }`}
                    />
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>

            {/* Üst Konum Rozeti — '/' ana ekranda gizli, diğer sekmelerde lg (1024–1279px) sıkışmasını önler */}
            {pathname !== "/" && (
              <div
                data-testid="shell-active-location-badge"
                title={`${trPlateBadge ? `${trPlateBadge} · ` : ""}${activeLocation.name}${
                  distinctDistrictLabel ? ` · ${distinctDistrictLabel}` : ""
                }${
                  verifiedElevationM !== undefined
                    ? ` · ${formatElevation(verifiedElevationM, unit)}`
                    : ""
                }`}
                className="flex lg:hidden xl:flex min-w-0 items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#070d19]/70 px-2.5 py-1 text-xs text-ink-secondary"
              >
                {trPlateBadge ? (
                  <span className="shrink-0 rounded border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-sky-200">
                    {trPlateBadge}
                  </span>
                ) : activeLocation.countryCode ? (
                  <span className="shrink-0 rounded border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-slate-300">
                    {activeLocation.countryCode.toUpperCase()}
                  </span>
                ) : (
                  <MapPin
                    className="h-3.5 w-3.5 shrink-0 text-[var(--atmos-accent)]"
                    aria-hidden="true"
                  />
                )}

                <span className="min-w-0 truncate font-medium text-ink-primary">
                  {activeLocation.name}
                  {distinctDistrictLabel ? (
                    <span className="text-ink-secondary">
                      {" "}
                      · {distinctDistrictLabel}
                    </span>
                  ) : null}
                </span>

                {verifiedElevationM !== undefined && (
                  <span className="shrink-0 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary tabular leading-none">
                    {formatElevation(verifiedElevationM, unit)}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="hidden w-52 sm:block xl:w-64">
              <CitySearch
                onSelect={setActiveLocation}
                onOpenChange={handleDesktopSearchOpenChange}
              />
            </div>
            <button
              type="button"
              onClick={openPalette}
              title="Komut Merkezini Aç (Ctrl+K)"
              aria-label="Komut Merkezini Aç"
              className="atmos-btn flex h-9 items-center gap-1 rounded-xl border border-white/12 bg-[#070d19]/75 px-2.5 font-mono text-[11px] text-slate-300 hover:text-white"
            >
              <Command aria-hidden="true" className="h-3 w-3" />
              <span>K</span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAudioEnabled(!audioEnabled)}
              aria-label={audioEnabled ? "Ortam sesini kapat" : "Ortam sesini aç"}
              title={
                audioEnabled
                  ? "Atmosfer & kokpit sesini kapat"
                  : "Atmosfer & kokpit sesini aç"
              }
              className={`atmos-btn flex h-9 w-9 items-center justify-center rounded-xl border ${
                audioEnabled
                  ? "border-[rgba(var(--atmos-accent-rgb),0.5)] bg-[rgba(var(--atmos-accent-rgb),0.16)] text-[var(--atmos-accent)]"
                  : "border-white/12 bg-[#070d19]/75 text-slate-300 hover:text-white"
              }`}
            >
              {audioEnabled ? <LiveAudioEq /> : <VolumeX aria-hidden="true" className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                atmosUiSfx.playNavTick();
                setUnit(unit === "metric" ? "imperial" : "metric");
              }}
              aria-label={
                unit === "metric"
                  ? "Sıcaklık birimi Santigrat, Fahrenheit yapmak için tıklayın"
                  : "Sıcaklık birimi Fahrenheit, Santigrat yapmak için tıklayın"
              }
              title="Birim değiştir (°C / °F)"
              className="atmos-btn relative flex h-9 w-10 items-center justify-center rounded-xl border border-white/12 bg-[#070d19]/75 font-mono text-xs font-semibold text-ink-primary"
            >
              <span aria-hidden="true" className="block h-[18px] overflow-hidden">
                <span
                  className="flex flex-col items-center transition-transform duration-300"
                  style={{
                    transform:
                      unit === "metric" ? "translateY(0px)" : "translateY(-18px)"
                  }}
                >
                  <span className="block h-[18px] leading-[18px]">°C</span>
                  <span className="block h-[18px] leading-[18px]">°F</span>
                </span>
              </span>
            </button>
          </div>
        </div>

        {/* Mobil Arama */}
        <div className="px-4 pb-2.5 sm:hidden">
          <CitySearch
            onSelect={setActiveLocation}
            onOpenChange={handleMobileSearchOpenChange}
          />
        </div>
      </header>

      {/* İrtifa-Kayması Sayfa Geçiş Sahnesi (Mobil çift satırlı üst bar ve alt bar için çakışmasız boşluk) */}
      <main id="main" tabIndex={-1} className="relative z-10 pb-[calc(6.25rem+env(safe-area-inset-bottom,0px))] pt-[110px] sm:pt-[74px] lg:pb-16">
        {showQuickSubLocationStrip && (
          <div className="mx-auto mb-3 max-w-7xl px-4 sm:px-6 lg:px-8">
            <nav
              aria-label="Aktif il alt-lokasyon hızlı geçiş şeridi"
              data-testid="province-sublocation-strip"
              className="flex items-center gap-2 overflow-x-auto rounded-2xl border border-white/[0.09] bg-[#060b16]/[0.82] px-2.5 py-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.34)] backdrop-blur-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {quickStrip.headerBadge && quickStrip.headerTitle && (
                <span className="flex shrink-0 items-center gap-1.5 border-r border-white/10 pr-2.5 text-[11px] font-medium text-ink-secondary">
                  <span className="rounded border border-sky-400/35 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-sky-200">
                    {quickStrip.headerBadge}
                  </span>
                  <span className="font-semibold text-ink-primary">
                    {quickStrip.headerTitle}
                  </span>
                </span>
              )}

              <div className="flex items-center gap-1.5">
                {quickStrip.chips.map((chip) => {
                  const isActive = activeChipId === chip.loc.id;
                  const isSummit = chip.role === "summit";
                  return (
                    <button
                      key={chip.loc.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        atmosUiSfx.playNavTick();
                        setActiveLocation(chip.loc);
                      }}
                      className={`atmos-btn flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-1 text-xs transition-colors ${
                        isActive
                          ? "border-[rgba(var(--atmos-accent-rgb),0.55)] bg-[rgba(var(--atmos-accent-rgb),0.16)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
                          : "border-white/[0.08] bg-white/[0.03] text-ink-secondary hover:border-white/20 hover:text-ink-primary"
                      }`}
                    >
                      {isSummit ? (
                        chip.elevationM >= 1650 ? (
                          <Snowflake
                            className="h-3 w-3 shrink-0 text-cyan-300"
                            aria-hidden="true"
                          />
                        ) : (
                          <Mountain
                            className="h-3 w-3 shrink-0 text-sky-300"
                            aria-hidden="true"
                          />
                        )
                      ) : (
                        <MapPin
                          className="h-3 w-3 shrink-0 opacity-75"
                          aria-hidden="true"
                        />
                      )}
                      <span className="font-medium">{chip.loc.name}</span>
                      <span
                        className={`rounded border px-1 py-0.5 font-mono text-[9px] font-medium leading-none ${
                          isSummit
                            ? "border-cyan-400/30 bg-cyan-500/12 text-cyan-200"
                            : "border-white/12 bg-white/[0.04] text-slate-300"
                        }`}
                      >
                        {chip.roleLabel}
                      </span>
                      <span className="font-mono text-[10px] text-ink-muted tabular">
                        {unit === "imperial"
                          ? formatElevation(chip.elevationM, unit)
                          : `${Math.round(chip.elevationM)} m`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </nav>
          </div>
        )}

        <ForecastFreshnessBanner />
        <RouteTransitionStage>{children}</RouteTransitionStage>
        <footer className="mx-auto mt-10 max-w-7xl px-4 pb-6 text-center text-xs text-ink-muted sm:px-6 lg:px-8">
          <a href="/gizlilik" className="underline underline-offset-4 hover:text-ink-secondary">
            Gizlilik ve konum verisi
          </a>
        </footer>
      </main>

      {/* Mobil & Tablet Yaylı Alt Navigasyon (< 1024px) */}
      <nav
        aria-label="Mobil sekmeler"
        className="fixed inset-x-0 bottom-0 z-50 border-t border-white/[0.12] bg-[#050912]/95 shadow-[0_-10px_32px_rgba(0,0,0,0.55)] backdrop-blur-2xl lg:hidden"
      >
        <div className="pb-safe-nav relative grid grid-cols-5 gap-1 px-1.5 pt-1.5">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 h-[2px] w-1/5 px-4 transition-transform duration-300 ease-out"
            style={{
              transform: `translate3d(${activeMobileIdx * 100}%, 0, 0)`
            }}
          >
            <span
              className="block h-full w-full rounded-full"
              style={{
                backgroundColor: "var(--atmos-accent)",
                boxShadow: "0 0 12px var(--atmos-accent)"
              }}
            />
          </span>

          {NAV_TABS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={buildLocationHref(href, activeLocation)}
                className={`flex min-h-[46px] flex-col items-center justify-center gap-1 rounded-xl px-1 text-[10px] sm:text-xs font-medium leading-none transition-all ${
                  active
                    ? "bg-white/[0.09] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                    : "text-ink-muted hover:text-ink-secondary"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 transition-transform ${
                    active ? "text-[var(--atmos-accent)] scale-110" : ""
                  }`}
                />
                <span className="max-w-full truncate tracking-tight">{label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
