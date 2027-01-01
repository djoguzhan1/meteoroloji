import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import { cookies, headers } from "next/headers";
import "./globals.css";
import { ATMOS_LOCATION_COOKIE, parseLocationFromSearchParams } from "@/lib/location-url";
import CoordinateWarning from "@/components/CoordinateWarning";
import { resolveInitialServerLocation } from "@/lib/geocode-server";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "@/lib/provinces/geo-adm1-resolver";
import { isTrProvinceCode, type TrProvinceCode } from "@/lib/provinces/types";
import { fetchWeatherBundle } from "@/lib/weather";
import type { GeoLocation } from "@/lib/weather-types";
import { WeatherProvider } from "@/context/WeatherContext";
import AppShell from "@/components/AppShell";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";

const inter = Inter({
  subsets: ["latin", "latin-ext"],
  variable: "--font-inter",
  display: "swap"
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin", "latin-ext"],
  variable: "--font-space-grotesk",
  display: "swap"
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin", "latin-ext"],
  variable: "--font-jetbrains-mono",
  display: "swap"
});

const BURSA_FROZEN_METADATA: Metadata = {
  title: "ATMOS v5.0 — Sıfır-Sapma Hibrit Meteoroloji, 19-İlçe MGM & Radar",
  description:
    "ATMOS-Core v5.0: Bursa 19-ilçe MGM + 17.472 saatlik EMOS/GBDT + 10 NWP/AI model + 212 üyeli ensemble tahmin, Zoom-8 G/R kalibreli Doppler radar, 1000–300 hPa Skew-T sondaj ve dProg/dt koşu kilidi.",
  openGraph: {
    title: "ATMOS v5.0 — 10-Model + 212-Üye Hibrit Meteoroloji & Radar",
    description:
      "19-ilçe MGM & METAR doğrulamalı 10-model + 212-üye hibrit tahmin, Zoom-8 Doppler radar nowcast, Skew-T Log-P radyosonda ve dProg/dt anti-flip-flop kilidi.",
    type: "website",
    locale: "tr_TR"
  }
};

async function readActiveRequestContext(): Promise<{
  searchStr: string | null;
  cookieVal: string | null;
}> {
  try {
    const hdrs = await headers();
    const ck = await cookies();
    return {
      searchStr: hdrs.get("x-atmos-search"),
      cookieVal: ck.get(ATMOS_LOCATION_COOKIE)?.value ?? null
    };
  } catch {
    return { searchStr: null, cookieVal: null };
  }
}

function buildMetadataForLocation(location: GeoLocation): Metadata {
  const resolvedCode =
    location.provinceCode ??
    resolveProvinceCode({
      lat: location.lat,
      lon: location.lon,
      admin1: location.admin1,
      countryCode: location.countryCode
    }).provinceCode;

  if (resolvedCode === "TR-16") {
    return BURSA_FROZEN_METADATA;
  }

  if (isTrProvinceCode(resolvedCode)) {
    const provinceName =
      TR_PROVINCE_NAMES_BY_CODE[resolvedCode as TrProvinceCode] ?? "Türkiye";
    const cityLabel = location.name?.trim() || provinceName;
    const isSameAsProvince =
      cityLabel.toLocaleLowerCase("tr-TR") ===
      provinceName.toLocaleLowerCase("tr-TR");
    const parentLabel = isSameAsProvince ? "Türkiye" : provinceName;
    const title = `ATMOS v5.0 — ${cityLabel} (${parentLabel}) Hibrit Meteoroloji, MGM & Radar`;
    const description = `ATMOS-Core v5.0: ${cityLabel} (${parentLabel}) MGM & METAR doğrulamalı 10 NWP/AI model + 212 üyeli ensemble tahmin, Zoom-8 G/R kalibreli Doppler radar, 1000–300 hPa Skew-T sondaj ve dProg/dt koşu kilidi.`;
    return {
      title,
      description,
      openGraph: {
        title,
        description,
        type: "website",
        locale: "tr_TR"
      }
    };
  }

  const cityLabel = location.name?.trim() || "Küresel İstasyon";
  const countryLabel =
    location.country?.trim() || location.countryCode?.trim() || "Küresel";
  const title = `ATMOS v5.0 — ${cityLabel} (${countryLabel}) Hibrit Meteoroloji, MGM & Radar`;
  const description = `ATMOS-Core v5.0: ${cityLabel} (${countryLabel}) METAR doğrulamalı 10 NWP/AI model + 212 üyeli ensemble tahmin, Zoom-8 Doppler radar nowcast, 1000–300 hPa Skew-T sondaj ve dProg/dt koşu kilidi.`;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      locale: "tr_TR"
    }
  };
}

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://atmos-meteoroloji.vercel.app";

export const viewport: Viewport = {
  themeColor: "#050912",
  colorScheme: "dark"
};

export async function generateMetadata(): Promise<Metadata> {
  const { searchStr, cookieVal } = await readActiveRequestContext();
  const { location } = await resolveInitialServerLocation({
    searchStr,
    cookieVal
  });
  const base = buildMetadataForLocation(location);
  // Canonical: rota yolu (query parametreleri hariç) — aynı içerikte tekrar URL'leri önlenir.
  const pathname = (await headers()).get("x-atmos-pathname") ?? "/";
  return {
    ...base,
    metadataBase: new URL(SITE_URL),
    alternates: { canonical: pathname },
    openGraph: { ...base.openGraph, url: pathname }
  };
}

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export default async function RootLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const { searchStr, cookieVal } = await readActiveRequestContext();

  const { location: initialLocation } = await resolveInitialServerLocation({
    searchStr,
    cookieVal
  });

  const coordWarning =
    /(^|[?&])(lat|lon)=/.test(searchStr ?? "") &&
    parseLocationFromSearchParams(searchStr ?? "").kind !== "coords";

  // Only the real app routes need the weather bundle. Unknown paths (404) render
  // the root layout too, and serializing the bundle there shipped ~1 MB for nothing.
  const pathname = (await headers()).get("x-atmos-pathname") ?? "/";
  const APP_ROUTES = new Set(["/", "/world", "/dashboard", "/lab", "/play"]);

  let initialBundle = null;
  let initialError: string | null = null;
  if (APP_ROUTES.has(pathname)) {
    try {
      initialBundle = await fetchWeatherBundle(initialLocation);
    } catch {
      initialError = "Meteoroloji veri servisine şu an ulaşılamıyor.";
    }
  }

  return (
    <html
      lang="tr"
      className={`dark ${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen bg-obsidian-950 text-ink-primary antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-obsidian-900 focus:px-3 focus:py-2 focus:text-sm focus:text-ink-primary"
        >
          İçeriğe atla
        </a>
        <WeatherProvider
          initialBundle={initialBundle}
          initialLocation={initialLocation}
          initialError={initialError}
        >
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify({
                "@context": "https://schema.org",
                "@type": "WebSite",
                name: "ATMOS",
                url: SITE_URL,
                inLanguage: "tr-TR"
              }).replace(/</g, "\\u003c")
            }}
          />
          {coordWarning ? <CoordinateWarning /> : null}
          <ServiceWorkerRegister />
          <AppShell>{children}</AppShell>
        </WeatherProvider>
      </body>
    </html>
  );
}
