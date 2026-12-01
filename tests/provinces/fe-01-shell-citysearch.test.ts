import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let mockedPathname = "/";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn()
  }),
  usePathname: () => mockedPathname
}));

import AppShell, {
  buildProvinceQuickChips,
  buildProvinceSubLocationGeo,
  QUICK_CHIP_ROLE_LABELS_TR,
  resolveShellProvinceCode,
  resolveShellVerifiedElevation
} from "../../components/AppShell";
import CitySearch, {
  DEFAULT_CITY_SEARCH_PLACEHOLDER,
  normalizeSelectedGeoLocation,
  parseTrPlateQuery,
  prioritizePlateMatches,
  resolveTrCatalogKindBadge,
  resolveTrProvinceBadge
} from "../../components/CitySearch";
import { WeatherProvider } from "../../context/WeatherContext";
import type { ProvinceClientSummary } from "../../lib/provinces/types";
import {
  BURSA_CURATED_LOCATIONS,
  DEFAULT_LOCATION
} from "../../lib/weather-client";
import type {
  DailyPoint,
  GeoLocation,
  HourlyPoint,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function createMinimalBundle(
  location: GeoLocation,
  provinceSummary?: ProvinceClientSummary
): WeatherBundle {
  const fetchedAt = new Date().toISOString();
  const hour0: HourlyPoint = {
    time: "2026-11-29T12:00",
    hourLabel: "12:00",
    dayLabel: "Bugün",
    temperature: 8.5,
    apparentTemperature: 6.2,
    wetBulbC: 4.8,
    humidity: 64,
    dewPoint: 2.1,
    pressure: 1018.2,
    windSpeed: 14,
    windGusts: 22,
    windDirection: 30,
    cloudCover: 40,
    visibilityKm: 18,
    uvIndex: 2.1,
    precipitation: 0,
    precipProbability: 15,
    precipConsensus: {
      agreeingModels: 1,
      totalModels: 8,
      minMm: 0,
      medianMm: 0,
      maxMm: 0.1
    },
    precipType: "none",
    precipPhase: "none",
    rainAccum: 0,
    snowAccum: 0,
    weatherCode: 2,
    condition: "Parçalı Bulutlu",
    isStorm: false,
    stormScore: 5,
    solarElevationDeg: 28,
    daylight: 0.75,
    cape: 30,
    cin: 0,
    liftedIndex: 3,
    freezingLevelM: 1950,
    temp850hPa: 1.4
  };

  const day0: DailyPoint = {
    date: "2026-11-29",
    dayName: "Bugün",
    tempMax: 11,
    tempMin: 2,
    weatherCode: 2,
    condition: "Parçalı Bulutlu",
    precipSum: 0,
    precipProbabilityMax: 15,
    windSpeedMax: 22,
    uvIndexMax: 3,
    sunrise: "2026-11-29T07:52",
    sunset: "2026-11-29T17:34"
  };

  return {
    location,
    provinceSummary,
    source: "hybrid-nwp-verified",
    fetchedAt,
    timezone: location.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: "2026-11-29T12:00",
      temperature: 8.5,
      apparentTemperature: 6.2,
      wetBulbC: 4.8,
      humidity: 64,
      dewPoint: 2.1,
      pressure: 1018.2,
      pressureDelta3h: 0.2,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit basınç",
      windSpeed: 14,
      windGusts: 22,
      windDirection: 30,
      beaufort: { scale: 3, label: "Hafif rüzgar" },
      cloudCover: 40,
      visibilityKm: 18,
      uvIndex: 2.1,
      uvLabel: "Düşük",
      precipitation: 0,
      precipProbability: 15,
      precipConsensus: hour0.precipConsensus,
      precipType: "none",
      precipPhase: "none",
      weatherCode: 2,
      condition: "Parçalı Bulutlu",
      isStorm: false,
      stormScore: 5,
      isDay: true,
      solarElevationDeg: 28,
      daylight: 0.75,
      sunrise: day0.sunrise,
      sunset: day0.sunset,
      temp850hPa: 1.4
    },
    airQuality: {
      europeanAqi: 24,
      categoryIndex: 2,
      label: "Makul",
      dominantPollutant: "PM10",
      dominantValueText: "16 µg/m³",
      pm25: 8,
      pm10: 16,
      ozone: 44,
      no2: 12,
      so2: 3,
      dust: 5
    },
    hourly: [hour0],
    daily: [day0],
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      cape: 30,
      cin: 0,
      liftedIndex: 3,
      freezingLevelM: 1950
    },
    hybrid: {
      activeModels: ["ECMWF IFS", "ICON", "UKMO", "GFS"],
      confidencePct: 91,
      tempSpreadC: 0.8,
      pressureSpreadHpa: 0.5,
      currentBreakdown: {
        temperature: { ecmwfIfs: 8.5, ecmwfAifs: 8.4, icon: 8.6, ukmo: 8.3, gfs: 8.7 },
        pressure: { ecmwfIfs: 1018.2, ecmwfAifs: 1018.1, icon: 1018.3, ukmo: 1018.0, gfs: 1018.4 },
        windSpeed: { ecmwfIfs: 14, ecmwfAifs: 13, icon: 15, ukmo: 14, gfs: 14 },
        temp850hPa: { ecmwfIfs: 1.4, ecmwfAifs: 1.3, icon: 1.5, ukmo: 1.2, gfs: 1.6 },
        precipitation: { ecmwfIfs: 0, ecmwfAifs: 0, icon: 0, ukmo: 0, gfs: 0 }
      },
      verification: {
        mode: "wmo-prior",
        station: null,
        matchedHours: 24,
        winners: { temperature: "ecmwfIfs", pressure: "ecmwfIfs", wind: "icon" },
        rows: []
      },
      attributions: []
    }
  };
}

const KAYSERI_SUMMARY_MOCK: ProvinceClientSummary = {
  provinceCode: "TR-38",
  plateNumber: 38,
  provinceName: "Kayseri",
  climateRegion: "IC_ANADOLU",
  calibrationTier: "TIER_A_WMO",
  canonicalCenter: {
    id: "tr-38-kayseri-merkez",
    name: "Kayseri",
    stationLabel: "Kayseri · Merkez (WMO 17195)",
    lat: 38.7205,
    lon: 35.4894,
    elevationM: 1054
  },
  mgmMeshStationCount: 18,
  activeWaterBodies: [],
  cumulusStageId: "anadolu",
  curatedSubLocations: [
    {
      id: "tr-38-talas-yamac",
      name: "Talas",
      role: "foothill",
      lat: 38.6908,
      lon: 35.5539,
      elevationM: 1185
    },
    {
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      role: "summit",
      lat: 38.5419,
      lon: 35.5297,
      elevationM: 2215
    }
  ]
};

const TRABZON_SUMMARY_MOCK: ProvinceClientSummary = {
  provinceCode: "TR-61",
  plateNumber: 61,
  provinceName: "Trabzon",
  climateRegion: "KARADENIZ",
  calibrationTier: "TIER_A_WMO",
  canonicalCenter: {
    id: "tr-61-trabzon-merkez",
    name: "Trabzon",
    stationLabel: "Trabzon · Merkez (WMO 17038)",
    lat: 41.0027,
    lon: 39.7168,
    elevationM: 39
  },
  mgmMeshStationCount: 16,
  activeWaterBodies: [
    {
      id: "BLACK_SEA_EAST",
      labelTr: "Doğu Karadeniz",
      kind: "open_sea",
      liveTempC: 15.2,
      upperHpa: 850
    }
  ],
  cumulusStageId: "anadolu",
  curatedSubLocations: [
    {
      id: "tr-61-akcaabat-sahil",
      name: "Akçaabat Sahil",
      role: "coast",
      lat: 41.0205,
      lon: 39.5711,
      elevationM: 12
    },
    {
      id: "tr-61-uzungol-yamac",
      name: "Uzungöl (Çaykara)",
      role: "foothill",
      lat: 40.6194,
      lon: 40.2925,
      elevationM: 1090
    },
    {
      id: "tr-61-zigana-zirve",
      name: "Zigana Geçidi",
      role: "summit",
      lat: 40.6422,
      lon: 39.4064,
      elevationM: 2032
    }
  ]
};

describe("FE-01: AppShell 81 İl Hızlı Geçiş Şeridi, Konum Rozeti ve CitySearch 1.102 Ulusal Arama Doğrulaması", () => {
  it("1. İstemci Paketi Saflığı: AppShell.tsx ve CitySearch.tsx ağır sunucu veya katalog modülü import etmez", () => {
    const appShellSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/AppShell.tsx"),
      "utf-8"
    );
    const citySearchSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/CitySearch.tsx"),
      "utf-8"
    );

    expect(appShellSrc.startsWith('"use client";')).toBe(true);
    expect(citySearchSrc.startsWith('"use client";')).toBe(true);

    const forbiddenServerPatterns = [
      /from\s+["']node:/,
      /from\s+["']fs["']/,
      /from\s+["']@\/lib\/weather["']/,
      /from\s+["']\.\.\/lib\/weather["']/,
      /provinces\/registry/,
      /provinces\/catalog-1102/,
      /provinces\/specs/,
      /geocode-server/
    ];

    for (const pattern of forbiddenServerPatterns) {
      expect(appShellSrc).not.toMatch(pattern);
      expect(citySearchSrc).not.toMatch(pattern);
    }
  });

  it("2. TR-16 Bursa seçiliyken BURSA_CURATED_LOCATIONS şeridi ve dondurulmuş kimlikler birebir korunur", () => {
    mockedPathname = "/";
    const bursaBundle = createMinimalBundle(DEFAULT_LOCATION);
    const quick = buildProvinceQuickChips(DEFAULT_LOCATION, bursaBundle);

    expect(quick.headerBadge).toBe("TR-16");
    expect(quick.headerTitle).toBe("Bursa");
    expect(quick.chips).toHaveLength(BURSA_CURATED_LOCATIONS.length);

    for (let i = 0; i < BURSA_CURATED_LOCATIONS.length; i++) {
      expect(quick.chips[i].loc).toBe(BURSA_CURATED_LOCATIONS[i]);
      expect(quick.chips[i].loc.provinceCode).toBe("TR-16");
    }

    // Faz 2 tek-konum kuralı: '/' rotasında alt-lokasyon şeridi gizlenir, diğer sekmelerde ('/world') korunur
    const homeHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, {
        initialBundle: bursaBundle,
        initialLocation: DEFAULT_LOCATION }, React.createElement(AppShell, null, React.createElement("div", null, "Bursa İçerik")))
    );
    expect(homeHtml).not.toContain('data-testid="province-sublocation-strip"');
    expect(homeHtml).not.toContain('data-testid="shell-active-location-badge"');

    mockedPathname = "/world";
    const html = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: bursaBundle,
        initialLocation: DEFAULT_LOCATION }, React.createElement(AppShell, null, React.createElement("div", null, "Bursa İçerik")))
    );

    expect(html).toContain('data-testid="province-sublocation-strip"');
    expect(html).toContain("TR-16");
    expect(html).toContain("Uludağ (Oteller / Zirve)");
    expect(html).toContain("1850 m");
    expect(html).toContain("Mudanya");
    expect(html).toContain("15 m");
  });

  it("3. 80 Türkiye İli (örn. TR-38 Kayseri & TR-61 Trabzon): canonicalCenter + curatedSubLocations tam GeoLocation kimliğiyle üretilir ve sıfır Bursa sızıntısı olur", () => {
    mockedPathname = "/";
    const erciyesLoc: GeoLocation = buildProvinceSubLocationGeo(
      KAYSERI_SUMMARY_MOCK.curatedSubLocations[1],
      KAYSERI_SUMMARY_MOCK
    );

    expect(erciyesLoc).toEqual({
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      admin1: "Kayseri",
      district: "Erciyes Kayak Merkezi",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5419,
      lon: 35.5297,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    });

    const kayseriCenterLoc = buildProvinceSubLocationGeo(
      KAYSERI_SUMMARY_MOCK.canonicalCenter,
      KAYSERI_SUMMARY_MOCK
    );
    expect(kayseriCenterLoc.id).toBe("tr-38-kayseri-merkez");
    expect(kayseriCenterLoc.district).toBeUndefined();
    expect(kayseriCenterLoc.provinceCode).toBe("TR-38");
    expect(kayseriCenterLoc.elevation).toBe(1054);

    // Kıyı, Ova/Merkez, Yamaç, Zirve/Kayak Türkçe rol etiketleri
    expect(QUICK_CHIP_ROLE_LABELS_TR).toEqual({
      coast: "Kıyı",
      plain: "Ova/Merkez",
      foothill: "Yamaç",
      summit: "Zirve/Kayak"
    });

    const trabzonCenter = buildProvinceSubLocationGeo(
      TRABZON_SUMMARY_MOCK.canonicalCenter,
      TRABZON_SUMMARY_MOCK
    );
    const trabzonBundle = createMinimalBundle(trabzonCenter, TRABZON_SUMMARY_MOCK);
    const trabzonQuick = buildProvinceQuickChips(trabzonCenter, trabzonBundle);

    expect(trabzonQuick.headerBadge).toBe("TR-61");
    expect(trabzonQuick.headerTitle).toBe("Trabzon");
    expect(trabzonQuick.chips.map((c) => c.roleLabel)).toEqual([
      "Ova/Merkez",
      "Kıyı",
      "Yamaç",
      "Zirve/Kayak"
    ]);
    for (const chip of trabzonQuick.chips) {
      expect(chip.loc.provinceCode).toBe("TR-61");
      expect(chip.loc.admin1).toBe("Trabzon");
      expect(chip.loc.country).toBe("Türkiye");
      expect(chip.loc.countryCode).toBe("TR");
      expect(chip.loc.timezone).toBe("Europe/Istanbul");
      expect(chip.loc.elevation).toBe(chip.elevationM);
    }

    // Üst konum rozetinde farklı district ("Melikgazi" !== "Erciyes Tekir Kapı"), plaka ("TR-38") ve rakım ("2215 m") kontrolü + sıfır Bursa sızıntısı
    const activeTekirLoc: GeoLocation = {
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Tekir Kapı",
      admin1: "Kayseri",
      district: "Melikgazi",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5419,
      lon: 35.5297,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };
    const kayseriBundle = createMinimalBundle(activeTekirLoc, KAYSERI_SUMMARY_MOCK);

    mockedPathname = "/dashboard";
    const kayseriHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: kayseriBundle,
        initialLocation: activeTekirLoc }, React.createElement(AppShell, null, React.createElement("div", null, "Kayseri İçerik")))
    );

    expect(kayseriHtml).toContain('data-testid="shell-active-location-badge"');
    expect(kayseriHtml).toContain("TR-38");
    expect(kayseriHtml).toContain("Erciyes Tekir Kapı");
    expect(kayseriHtml).toContain("Melikgazi");
    expect(kayseriHtml).toContain("2215 m");
    expect(kayseriHtml).toContain("1054 m");
    expect(kayseriHtml).toContain("1185 m");
    expect(kayseriHtml).toContain("Ova/Merkez");
    expect(kayseriHtml).toContain("Yamaç");
    expect(kayseriHtml).toContain("Zirve/Kayak");
    expect(kayseriHtml).toContain("min-w-0");
    expect(kayseriHtml).toContain("truncate");

    // Başka il seçiliyken HİÇBİR yerde sabit Bursa / Uludağ / WMO 17116 metni sızmaz!
    expect(kayseriHtml).not.toContain("Bursa");
    expect(kayseriHtml).not.toContain("Uludağ");
    expect(kayseriHtml).not.toContain("WMO 17116");
    expect(kayseriHtml).not.toContain("TR-16");

    // Yurt dışı (GLOBAL) konumda da Bursa sızıntısı ve TR alt-lokasyon şeridi olmaz
    const tokyoLoc: GeoLocation = {
      id: "tokyo-jp",
      name: "Tokyo",
      admin1: "Tokyo",
      provinceCode: "GLOBAL",
      country: "Japonya",
      countryCode: "JP",
      lat: 35.6762,
      lon: 139.6503,
      elevation: 44,
      timezone: "Asia/Tokyo"
    };
    expect(resolveShellProvinceCode(tokyoLoc, "TR-16")).toBe("GLOBAL");
    expect(resolveShellVerifiedElevation(tokyoLoc, kayseriBundle)).toBe(44);

    const tokyoBundle = createMinimalBundle(tokyoLoc);
    const tokyoHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: tokyoBundle,
        initialLocation: tokyoLoc }, React.createElement(AppShell, null, React.createElement("div", null, "Tokyo İçerik")))
    );
    expect(tokyoHtml).not.toContain('data-testid="province-sublocation-strip"');
    expect(tokyoHtml).not.toContain("Bursa");
    expect(tokyoHtml).not.toContain("Uludağ");
    expect(tokyoHtml).not.toContain("WMO 17116");
  });

  it("4. CitySearch.tsx: 81 il + 973 ilçe + 48 zirve rozetleri, zengin ipucu metni ve sıfır kimlik kaybı", () => {
    expect(DEFAULT_CITY_SEARCH_PLACEHOLDER).toContain("81 il");
    expect(DEFAULT_CITY_SEARCH_PLACEHOLDER).toContain("973 ilçe");

    // Plaka sorgusu ayrıştırma ve önceliklendirme
    expect(parseTrPlateQuery("38")).toEqual({
      plateNumber: 38,
      paddedPlate: "38",
      provinceCode: "TR-38"
    });
    expect(parseTrPlateQuery("6")).toEqual({
      plateNumber: 6,
      paddedPlate: "06",
      provinceCode: "TR-06"
    });

    // Katalog konum sınıfı rozetleri: Zirve / Kayak, İl Merkezi, İlçe
    const erciyesSummit: GeoLocation = {
      id: "tr-38-erciyes-kayak",
      name: "Erciyes Kayak Merkezi",
      admin1: "Kayseri",
      district: "Melikgazi",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.5419,
      lon: 35.5297,
      elevation: 2215,
      timezone: "Europe/Istanbul"
    };
    expect(resolveTrCatalogKindBadge(erciyesSummit)).toBe("Zirve / Kayak");
    expect(resolveTrProvinceBadge(erciyesSummit)).toBe("TR-38");

    const uludagSummit = BURSA_CURATED_LOCATIONS.find(
      (c) => c.id === "bursa-uludag-tr"
    )!;
    expect(resolveTrCatalogKindBadge(uludagSummit)).toBe("Zirve / Kayak");

    const kayseriCenter: GeoLocation = {
      id: "tr-38-kayseri-merkez",
      name: "Kayseri",
      admin1: "Kayseri · Merkez (WMO 17195)",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.7205,
      lon: 35.4894,
      elevation: 1054,
      timezone: "Europe/Istanbul"
    };
    expect(resolveTrCatalogKindBadge(kayseriCenter)).toBe("İl Merkezi");
    expect(resolveTrCatalogKindBadge(DEFAULT_LOCATION)).toBe("İl Merkezi");

    const inegolDistrict: GeoLocation = {
      id: "tr-16-inegol",
      name: "İnegöl",
      admin1: "Bursa (MGM 18745)",
      district: "İnegöl",
      provinceCode: "TR-16",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.0781,
      lon: 29.5133,
      elevation: 295,
      timezone: "Europe/Istanbul"
    };
    expect(resolveTrCatalogKindBadge(inegolDistrict)).toBe("İlçe");

    const prioritized = prioritizePlateMatches(
      [erciyesSummit, kayseriCenter],
      parseTrPlateQuery("38")
    );
    expect(prioritized[0].id).toBe("tr-38-kayseri-merkez");

    // Seçim anında 11 alanın (id, name, admin1, district, provinceCode, country, countryCode, lat, lon, elevation, timezone) HİÇBİRİ düşmez!
    const fullDistrictLoc: GeoLocation = {
      id: "tr-38-talas",
      name: "Talas",
      admin1: "Kayseri (MGM 17836)",
      district: "Talas",
      provinceCode: "TR-38",
      country: "Türkiye",
      countryCode: "TR",
      lat: 38.6908,
      lon: 35.5539,
      elevation: 1185,
      timezone: "Europe/Istanbul"
    };
    const normalized = normalizeSelectedGeoLocation(fullDistrictLoc);
    expect(normalized).toEqual(fullDistrictLoc);

    // Deniz seviyesi (0 m) kıyı istasyonunda da elevation: 0 düşmez!
    const zeroElevCoast: GeoLocation = {
      id: "tr-01-karatas",
      name: "Karataş",
      admin1: "Adana",
      district: "Karataş",
      provinceCode: "TR-01",
      country: "Türkiye",
      countryCode: "TR",
      lat: 36.5681,
      lon: 35.3822,
      elevation: 0,
      timezone: "Europe/Istanbul"
    };
    expect(normalizeSelectedGeoLocation(zeroElevCoast).elevation).toBe(0);

    // SSR render kontrolü
    const searchHtml = renderToStaticMarkup(
      React.createElement(WeatherProvider, { 
        initialBundle: null,
        initialLocation: activeLocationStub() }, React.createElement(CitySearch, {
          onSelect: () => {}
        }))
    );
    expect(searchHtml).toContain(DEFAULT_CITY_SEARCH_PLACEHOLDER);
  });
});

function activeLocationStub(): GeoLocation {
  return {
    id: "tr-38-kayseri-merkez",
    name: "Kayseri",
    admin1: "Kayseri · Merkez",
    provinceCode: "TR-38",
    country: "Türkiye",
    countryCode: "TR",
    lat: 38.7205,
    lon: 35.4894,
    elevation: 1054,
    timezone: "Europe/Istanbul"
  };
}
