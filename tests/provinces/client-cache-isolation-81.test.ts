import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildIsolatedClientCacheKey,
  canonicalizeCuratedTrId,
  clearClientForecastSessionForTests,
  extractLocationProvinceCode,
  flushPendingClientCacheWritesSync,
  isClientCacheLocationCompatible,
  MAX_ELEVATION_DELTA_CACHE_M,
  readCachedModelsBundleAsync,
  readCachedModelsBundleSync,
  readCachedWeatherBundleAsync,
  readCachedWeatherBundleSync,
  writeCachedModelsBundle,
  writeCachedWeatherBundle
} from "../../lib/client-forecast-cache";
import { NON_BURSA_PROVINCE_CODES } from "../../lib/provinces/registry";
import { DEFAULT_LOCATION, type StorageLike } from "../../lib/weather-client";
import type {
  CoreModelKey,
  GeoLocation,
  MultiModelBundle,
  WeatherBundle
} from "../../lib/weather-types";

function createMemoryStorage(maxBytes = Infinity): StorageLike & {
  dumpRaw: (key: string) => string | null;
} {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (value.length > maxBytes) {
        throw new Error("QuotaExceededError");
      }
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
    dumpRaw(key: string) {
      return store.get(key) ?? null;
    }
  };
}

function makeWeatherFixture(
  loc: GeoLocation,
  tempC: number,
  fetchedAt = "2026-11-28T14:00:00.000Z"
): WeatherBundle {
  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt,
    timezone: loc.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: "2026-11-28T17:00",
      temperature: tempC,
      apparentTemperature: Number((tempC - 0.8).toFixed(1)),
      humidity: 66,
      dewPoint: Number((tempC - 5.0).toFixed(1)),
      pressure: 1016,
      pressureDelta3h: -0.3,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit barometre",
      windSpeed: 13,
      windGusts: 22,
      windDirection: 45,
      beaufort: { scale: 3, label: "Tatlı esinti" },
      cloudCover: 35,
      visibilityKm: 18,
      uvIndex: 1,
      uvLabel: "Düşük",
      precipitation: 0,
      precipProbability: 5,
      precipConsensus: {
        agreeingModels: 0,
        totalModels: 8,
        minMm: 0,
        medianMm: 0,
        maxMm: 0
      },
      precipType: "none",
      weatherCode: 1,
      condition: "Az Bulutlu",
      isDay: true,
      isStorm: false,
      solarElevationDeg: 18,
      daylight: 0.62,
      sunrise: "2026-11-28T08:04",
      sunset: "2026-11-28T17:40",
      temp850hPa: Number((tempC - 7.5).toFixed(1))
    },
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 2,
      label: "Makul",
      dominantPollutant: "PM2.5",
      dominantValueText: "8 µg/m³",
      pm25: 8,
      pm10: 15,
      ozone: 42,
      no2: 11,
      so2: 2,
      dust: 3
    },
    hourly: Array.from({ length: 48 }, (_, hIdx) => {
      const baseMs = Date.parse("2026-11-28T14:00:00.000Z") + hIdx * 3600_000;
      const localIso = new Date(baseMs + 3 * 3600_000).toISOString().slice(0, 16);
      return {
        time: localIso,
        hourLabel: localIso.slice(11, 16),
        dayLabel: hIdx < 7 ? "Bugün" : "Yarın",
        temperature: Number((tempC - (hIdx % 5) * 0.2).toFixed(1)),
        apparentTemperature: Number((tempC - 0.8).toFixed(1)),
        humidity: 66,
        dewPoint: Number((tempC - 5.0).toFixed(1)),
        pressure: 1016,
        windSpeed: 13,
        windGusts: 22,
        windDirection: 45,
        cloudCover: 35,
        visibilityKm: 18,
        uvIndex: 1,
        precipitation: 0,
        precipProbability: 5,
        precipConsensus: {
          agreeingModels: 0,
          totalModels: 8,
          minMm: 0,
          medianMm: 0,
          maxMm: 0
        },
        precipType: "none",
        rainAccum: 0,
        snowAccum: 0,
        weatherCode: 1,
        condition: "Az Bulutlu",
        isStorm: false,
        solarElevationDeg: 18,
        daylight: 0.62,
        cape: 20,
        cin: -5,
        liftedIndex: 3,
        freezingLevelM: 2200,
        temp850hPa: Number((tempC - 7.5).toFixed(1))
      };
    }),
    daily: [
      {
        date: "2026-11-28",
        dayName: "Bugün",
        tempMax: tempC + 3,
        tempMin: tempC - 4,
        weatherCode: 1,
        condition: "Az Bulutlu",
        precipSum: 0,
        precipProbabilityMax: 5,
        windSpeedMax: 22,
        uvIndexMax: 3,
        sunrise: "2026-11-28T08:04",
        sunset: "2026-11-28T17:40"
      },
      {
        date: "2026-11-29",
        dayName: "Yarın",
        tempMax: tempC + 2,
        tempMin: tempC - 5,
        weatherCode: 1,
        condition: "Az Bulutlu",
        precipSum: 0,
        precipProbabilityMax: 10,
        windSpeedMax: 18,
        uvIndexMax: 3,
        sunrise: "2026-11-29T08:05",
        sunset: "2026-11-29T17:40"
      }
    ],
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      cape: 20,
      cin: -5,
      liftedIndex: 3,
      freezingLevelM: 2200
    },
    hybrid: {
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      confidencePct: 93,
      tempSpreadC: 0.5,
      pressureSpreadHpa: 0.4,
      currentBreakdown: {
        temperature: {
          ecmwfIfs: tempC,
          ecmwfAifs: tempC,
          icon: tempC,
          ukmo: tempC,
          gfs: tempC
        },
        pressure: {
          ecmwfIfs: 1016,
          ecmwfAifs: 1016,
          icon: 1016,
          ukmo: 1016,
          gfs: 1016
        },
        windSpeed: {
          ecmwfIfs: 13,
          ecmwfAifs: 13,
          icon: 13,
          ukmo: 13,
          gfs: 13
        },
        temp850hPa: {
          ecmwfIfs: tempC - 7.5,
          ecmwfAifs: tempC - 7.5,
          icon: tempC - 7.5,
          ukmo: tempC - 7.5,
          gfs: tempC - 7.5
        },
        precipitation: {
          ecmwfIfs: 0,
          ecmwfAifs: 0,
          icon: 0,
          ukmo: 0,
          gfs: 0
        }
      },
      attributions: [],
      verification: {
        mode: "live-mgm-mesh",
        matchedHours: 48,
        station: null,
        stations: [],
        rows: [],
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon",
          precipitation: "ecmwfIfs"
        }
      }
    }
  };
}

function makeModelsFixture(
  loc: GeoLocation,
  tempC: number,
  opts?: {
    fetchedAt?: string;
    includeCuratedMeta?: boolean;
  }
): MultiModelBundle {
  const fetchedAt = opts?.fetchedAt ?? "2026-11-28T14:00:00.000Z";
  const zeroMap: Record<CoreModelKey, number> = {
    ecmwfIfs: 0,
    ecmwfAifs: 0,
    icon: 0,
    ukmo: 0,
    meteofrance: 0,
    gfs: 0,
    gem: 0,
    jma: 0
  };
  const base: MultiModelBundle & { id?: string; district?: string } = {
    fetchedAt,
    lat: loc.lat,
    lon: loc.lon,
    elevation: loc.elevation,
    name: loc.name,
    admin1: loc.admin1,
    provinceCode: loc.provinceCode,
    country: loc.country,
    timezone: loc.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    ...(opts?.includeCuratedMeta
      ? {
          id: loc.id,
          ...(loc.district ? { district: loc.district } : {})
        }
      : {}),
    temp2m: Array.from({ length: 12 }, (_, hIdx) => {
      const baseMs = Date.parse("2026-11-28T14:00:00.000Z") + hIdx * 3600_000;
      const localIso = new Date(baseMs + 3 * 3600_000).toISOString().slice(0, 16);
      return {
        time: localIso,
        hourLabel: localIso.slice(11, 16),
        dayLabel: hIdx < 7 ? "Bugün" : "Yarın",
        ecmwfIfs: tempC,
        ecmwfAifs: tempC,
        icon: tempC,
        ukmo: tempC,
        gfs: tempC,
        meteofrance: tempC,
        gem: tempC,
        jma: tempC
      };
    }),
    temp850: Array.from({ length: 12 }, (_, hIdx) => {
      const baseMs = Date.parse("2026-11-28T14:00:00.000Z") + hIdx * 3600_000;
      const localIso = new Date(baseMs + 3 * 3600_000).toISOString().slice(0, 16);
      return {
        time: localIso,
        hourLabel: localIso.slice(11, 16),
        dayLabel: hIdx < 7 ? "Bugün" : "Yarın",
        ecmwfIfs: tempC - 7,
        ecmwfAifs: tempC - 7,
        icon: tempC - 7,
        ukmo: tempC - 7,
        gfs: tempC - 7,
        meteofrance: tempC - 7,
        gem: tempC - 7,
        jma: tempC - 7
      };
    }),
    precip: Array.from({ length: 12 }, (_, hIdx) => {
      const baseMs = Date.parse("2026-11-28T14:00:00.000Z") + hIdx * 3600_000;
      const localIso = new Date(baseMs + 3 * 3600_000).toISOString().slice(0, 16);
      return {
        time: localIso,
        hourLabel: localIso.slice(11, 16),
        dayLabel: hIdx < 7 ? "Bugün" : "Yarın",
        ecmwfIfs: 0,
        ecmwfAifs: 0,
        icon: 0,
        ukmo: 0,
        gfs: 0,
        meteofrance: 0,
        gem: 0,
        jma: 0
      };
    }),
    wind10m: Array.from({ length: 12 }, (_, hIdx) => {
      const baseMs = Date.parse("2026-11-28T14:00:00.000Z") + hIdx * 3600_000;
      const localIso = new Date(baseMs + 3 * 3600_000).toISOString().slice(0, 16);
      return {
        time: localIso,
        hourLabel: localIso.slice(11, 16),
        dayLabel: hIdx < 7 ? "Bugün" : "Yarın",
        ecmwfIfs: 12,
        ecmwfAifs: 12,
        icon: 12,
        ukmo: 12,
        gfs: 12,
        meteofrance: 12,
        gem: 12,
        jma: 12
      };
    }),
    summary: {
      precip72h: zeroMap,
      precip168h: zeroMap,
      maxSpreadTemp2m: 0.4,
      min850hPa: zeroMap
    }
  };
  return base;
}

describe("CACHE-CLIENT-03 — 81 İl İstemci Önbellek, Tarayıcı Kasası ve Çoklu-Model İzolasyonu", () => {
  const NOW_MS = Date.parse("2026-11-28T14:03:00.000Z");

  beforeEach(() => {
    clearClientForecastSessionForTests();
  });

  afterEach(() => {
    clearClientForecastSessionForTests();
  });

  it("1. MAX_ELEVATION_DELTA_CACHE_M === 65 sabitini %100 korur ve |Δelev| = 65 m / 66 m sınırını hem Weather hem Models için doğrular", () => {
    expect(MAX_ELEVATION_DELTA_CACHE_M).toBe(65);
    const storage = createMemoryStorage();

    const baseLoc: GeoLocation = {
      id: "custom-plain-probe",
      name: "Ova Referans",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.2308,
      lon: 29.0133,
      elevation: 100
    };

    writeCachedWeatherBundle(makeWeatherFixture(baseLoc, 14.2), NOW_MS, storage);
    writeCachedModelsBundle(makeModelsFixture(baseLoc, 14.2), NOW_MS, storage);

    const allowed165: GeoLocation = { ...baseLoc, id: "probe-165", elevation: 165 };
    const vetoed166: GeoLocation = { ...baseLoc, id: "probe-166", elevation: 166 };

    expect(
      readCachedWeatherBundleSync(allowed165, NOW_MS, { storage })?.current.temperature
    ).toBe(14.2);
    expect(readCachedWeatherBundleSync(vetoed166, NOW_MS, { storage })).toBeNull();

    expect(
      readCachedModelsBundleSync(baseLoc.lat, baseLoc.lon, NOW_MS, {
        storage,
        provinceCode: "TR-16",
        elevation: 165
      })?.temp2m[0].ecmwfIfs
    ).toBe(14.2);
    expect(
      readCachedModelsBundleSync(baseLoc.lat, baseLoc.lon, NOW_MS, {
        storage,
        provinceCode: "TR-16",
        elevation: 166
      })
    ).toBeNull();
  });

  it("2. Ova-Zirve Kalkanı (Bursa 100 m vs Uludağ 1850 m): Aynı il ve yakın/aynı koordinatta bile %0.00 Weather & Models sızıntısı", () => {
    const storage = createMemoryStorage();

    const bursaCenter: GeoLocation = {
      ...DEFAULT_LOCATION,
      id: "bursa-tr",
      provinceCode: "TR-16",
      elevation: 100
    };
    const uludagSummit: GeoLocation = {
      id: "bursa-uludag",
      name: "Uludağ Zirve",
      district: "Uludağ",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1850
    };
    const artificialSameCoordUludag: GeoLocation = {
      ...uludagSummit,
      lat: bursaCenter.lat,
      lon: bursaCenter.lon
    };

    writeCachedWeatherBundle(makeWeatherFixture(bursaCenter, 15.0), NOW_MS);
    writeCachedWeatherBundle(makeWeatherFixture(bursaCenter, 15.0), NOW_MS, storage);
    writeCachedModelsBundle(
      makeModelsFixture(bursaCenter, 15.0, { includeCuratedMeta: true }),
      NOW_MS
    );
    writeCachedModelsBundle(
      makeModelsFixture(bursaCenter, 15.0, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    expect(readCachedWeatherBundleSync(uludagSummit, NOW_MS)).toBeNull();
    expect(readCachedWeatherBundleSync(uludagSummit, NOW_MS, { storage })).toBeNull();
    expect(readCachedWeatherBundleSync(artificialSameCoordUludag, NOW_MS)).toBeNull();
    expect(
      readCachedWeatherBundleSync(artificialSameCoordUludag, NOW_MS, { storage })
    ).toBeNull();

    expect(
      readCachedModelsBundleSync(bursaCenter.lat, bursaCenter.lon, NOW_MS, {
        provinceCode: "TR-16",
        elevation: 1850,
        id: "bursa-uludag"
      })
    ).toBeNull();
    expect(
      readCachedModelsBundleSync(bursaCenter.lat, bursaCenter.lon, NOW_MS, {
        storage,
        provinceCode: "TR-16",
        elevation: 1850
      })
    ).toBeNull();
  });

  it("3. Ova-Zirve Kalkanı (Kayseri 1054 m vs Erciyes 2215 m): %0.00 Weather & Models sızıntısı ve karşılıklı bağımsız saklama", () => {
    const storage = createMemoryStorage();

    const kayseriCenter: GeoLocation = {
      id: "tr-38-kayseri-merkez",
      name: "Kayseri",
      provinceCode: "TR-38",
      country: "Türkiye",
      lat: 38.7205,
      lon: 35.4894,
      elevation: 1054
    };
    const erciyesTekir: GeoLocation = {
      id: "tr-38-erciyes",
      name: "Erciyes Tekir Kapı",
      provinceCode: "TR-38",
      country: "Türkiye",
      // Kasıtlı olarak < 0.003° yakınlaştırılmış test koordinatı
      lat: 38.722,
      lon: 35.491,
      elevation: 2215
    };

    writeCachedWeatherBundle(makeWeatherFixture(kayseriCenter, 3.8), NOW_MS);
    writeCachedWeatherBundle(makeWeatherFixture(kayseriCenter, 3.8), NOW_MS, storage);
    writeCachedModelsBundle(
      makeModelsFixture(kayseriCenter, 3.8, { includeCuratedMeta: true }),
      NOW_MS
    );
    writeCachedModelsBundle(
      makeModelsFixture(kayseriCenter, 3.8, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    expect(readCachedWeatherBundleSync(erciyesTekir, NOW_MS)).toBeNull();
    expect(readCachedWeatherBundleSync(erciyesTekir, NOW_MS, { storage })).toBeNull();
    expect(
      readCachedModelsBundleSync(erciyesTekir.lat, erciyesTekir.lon, NOW_MS, {
        provinceCode: "TR-38",
        elevation: 2215,
        id: "tr-38-erciyes"
      })
    ).toBeNull();
    expect(
      readCachedModelsBundleSync(erciyesTekir.lat, erciyesTekir.lon, NOW_MS, {
        storage,
        provinceCode: "TR-38",
        elevation: 2215
      })
    ).toBeNull();

    // Erciyes (-8.4°C) ayrıca yazıldığında Kayseri (+3.8°C) kaydını ezmez
    writeCachedWeatherBundle(makeWeatherFixture(erciyesTekir, -8.4), NOW_MS + 1000, storage);
    writeCachedModelsBundle(
      makeModelsFixture(erciyesTekir, -8.4, { includeCuratedMeta: true }),
      NOW_MS + 1000,
      storage
    );

    expect(
      readCachedWeatherBundleSync(kayseriCenter, NOW_MS + 2000, { storage })?.current
        .temperature
    ).toBe(3.8);
    expect(
      readCachedWeatherBundleSync(erciyesTekir, NOW_MS + 2000, { storage })?.current
        .temperature
    ).toBe(-8.4);
    expect(
      readCachedModelsBundleSync(kayseriCenter.lat, kayseriCenter.lon, NOW_MS + 2000, {
        storage,
        provinceCode: "TR-38",
        elevation: 1054,
        id: "tr-38-kayseri-merkez"
      })?.temp2m[0].ecmwfIfs
    ).toBe(3.8);
    expect(
      readCachedModelsBundleSync(erciyesTekir.lat, erciyesTekir.lon, NOW_MS + 2000, {
        storage,
        provinceCode: "TR-38",
        elevation: 2215,
        id: "tr-38-erciyes"
      })?.temp2m[0].ecmwfIfs
    ).toBe(-8.4);
  });

  it("4. extractLocationProvinceCode: tr-01..tr-81 küratörlü kimliklerden provinceCode eksik olsa bile otomatik TR-XX çıkarır, geçersiz plakaları reddeder", () => {
    for (let plate = 1; plate <= 81; plate++) {
      const twoDigit = String(plate).padStart(2, "0");
      expect(
        extractLocationProvinceCode({
          id: `tr-${twoDigit}-test-ilce`,
          lat: 39.0,
          lon: 35.0
        })
      ).toBe(`TR-${twoDigit}`);
      expect(
        extractLocationProvinceCode({
          id: `TR-${twoDigit}`,
          lat: 39.0,
          lon: 35.0
        })
      ).toBe(`TR-${twoDigit}`);
    }

    expect(
      extractLocationProvinceCode({ id: "tr-41-gebze", lat: 40.8, lon: 29.43 })
    ).toBe("TR-41");
    expect(
      extractLocationProvinceCode({ id: "tr-34-kadikoy", lat: 40.99, lon: 29.03 })
    ).toBe("TR-34");
    expect(
      extractLocationProvinceCode({ id: "bursa-inegol-tr", lat: 40.08, lon: 29.51 })
    ).toBe("TR-16");

    // Geçersiz plaka kodları (00, 82, 99) ve yabancı kimlikler undefined dönmelidir
    expect(
      extractLocationProvinceCode({ id: "tr-00-hayali", lat: 40, lon: 29 })
    ).toBeUndefined();
    expect(
      extractLocationProvinceCode({ id: "tr-82-hayali", lat: 40, lon: 29 })
    ).toBeUndefined();
    expect(
      extractLocationProvinceCode({ id: "london-gb", lat: 51.5, lon: -0.12 })
    ).toBeUndefined();
  });

  it("5. İl Sınırı Komşuları (Tuzla TR-34 vs Gebze TR-41): Koordinat 0.005° yaklaştırılsa ve provinceCode yalnızca ID'den gelse bile %0.00 sızıntı", () => {
    const storage = createMemoryStorage();

    // provinceCode alanı bilerek boş bırakıldı: tr-34-* ve tr-41-* üzerinden otomatik çıkarılmalı!
    const tuzlaNoExplicitProv: GeoLocation = {
      id: "tr-34-tuzla",
      name: "Tuzla",
      country: "Türkiye",
      lat: 40.8150,
      lon: 29.3600,
      elevation: 30
    };
    const gebzeNoExplicitProv: GeoLocation = {
      id: "tr-41-gebze",
      name: "Gebze",
      country: "Türkiye",
      lat: 40.8195, // Δlat = 0.0045° (< 0.005°)
      lon: 29.3645, // Δlon = 0.0045° (< 0.005°)
      elevation: 38 // Δelev = 8 m (<= 65 m)
    };

    writeCachedWeatherBundle(makeWeatherFixture(tuzlaNoExplicitProv, 16.4), NOW_MS);
    writeCachedWeatherBundle(
      makeWeatherFixture(tuzlaNoExplicitProv, 16.4),
      NOW_MS,
      storage
    );
    writeCachedModelsBundle(
      makeModelsFixture(tuzlaNoExplicitProv, 16.4, { includeCuratedMeta: true }),
      NOW_MS
    );
    writeCachedModelsBundle(
      makeModelsFixture(tuzlaNoExplicitProv, 16.4, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    expect(readCachedWeatherBundleSync(gebzeNoExplicitProv, NOW_MS)).toBeNull();
    expect(
      readCachedWeatherBundleSync(gebzeNoExplicitProv, NOW_MS, { storage })
    ).toBeNull();

    expect(
      readCachedModelsBundleSync(
        gebzeNoExplicitProv.lat,
        gebzeNoExplicitProv.lon,
        NOW_MS,
        { id: "tr-41-gebze", elevation: 38 }
      )
    ).toBeNull();
    expect(
      readCachedModelsBundleSync(
        gebzeNoExplicitProv.lat,
        gebzeNoExplicitProv.lon,
        NOW_MS,
        { storage, provinceCode: "TR-41", elevation: 38 }
      )
    ).toBeNull();
  });

  it("6. İl Sınırı Komşuları (Orhangazi TR-16 vs Yalova TR-77): 0.004° sınır yakınlığında %0.00 sızıntı", () => {
    const storage = createMemoryStorage();

    const orhangaziBorder: GeoLocation = {
      id: "tr-16-orhangazi",
      name: "Orhangazi",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.5310,
      lon: 29.3080,
      elevation: 105
    };
    const yalovaBorder: GeoLocation = {
      id: "tr-77-yalova-merkez",
      name: "Yalova",
      provinceCode: "TR-77",
      country: "Türkiye",
      lat: 40.5350, // Δlat = 0.004° (< 0.005°)
      lon: 29.3115, // Δlon = 0.0035° (< 0.005°)
      elevation: 90 // Δelev = 15 m (<= 65 m)
    };

    writeCachedWeatherBundle(makeWeatherFixture(orhangaziBorder, 12.1), NOW_MS);
    writeCachedWeatherBundle(makeWeatherFixture(orhangaziBorder, 12.1), NOW_MS, storage);
    writeCachedModelsBundle(
      makeModelsFixture(orhangaziBorder, 12.1, { includeCuratedMeta: true }),
      NOW_MS
    );
    writeCachedModelsBundle(
      makeModelsFixture(orhangaziBorder, 12.1, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    expect(readCachedWeatherBundleSync(yalovaBorder, NOW_MS)).toBeNull();
    expect(readCachedWeatherBundleSync(yalovaBorder, NOW_MS, { storage })).toBeNull();
    expect(
      readCachedModelsBundleSync(yalovaBorder.lat, yalovaBorder.lon, NOW_MS, {
        provinceCode: "TR-77",
        elevation: 90
      })
    ).toBeNull();
    expect(
      readCachedModelsBundleSync(yalovaBorder.lat, yalovaBorder.lon, NOW_MS, {
        storage,
        provinceCode: "TR-77",
        elevation: 90
      })
    ).toBeNull();
  });

  it("7. Metropol İçi Komşu İlçeler (İstanbul tr-34-beyoglu vs tr-34-sisli & tr-34-kadikoy vs tr-34-uskudar): < 0.012° ve |Δelev| < 20 m iken küratörlü ID vetosuyla %0.00 sızıntı", () => {
    const storage = createMemoryStorage();

    const beyoglu: GeoLocation = {
      id: "tr-34-beyoglu",
      name: "Beyoğlu",
      district: "Beyoğlu",
      provinceCode: "TR-34",
      country: "Türkiye",
      lat: 41.0369,
      lon: 28.9850,
      elevation: 62
    };
    const sisli: GeoLocation = {
      id: "tr-34-sisli",
      name: "Şişli",
      district: "Şişli",
      provinceCode: "TR-34",
      country: "Türkiye",
      lat: 41.0465, // Δlat = 0.0096° (< 0.012°)
      lon: 28.9875, // Δlon = 0.0025° (< 0.012°)
      elevation: 76 // |Δelev| = 14 m (< 20 m)
    };

    const kadikoy: GeoLocation = {
      id: "tr-34-kadikoy",
      name: "Kadıköy",
      district: "Kadıköy",
      provinceCode: "TR-34",
      country: "Türkiye",
      lat: 40.9927,
      lon: 29.0277,
      elevation: 18
    };
    const uskudar: GeoLocation = {
      id: "tr-34-uskudar",
      name: "Üsküdar",
      district: "Üsküdar",
      provinceCode: "TR-34",
      country: "Türkiye",
      lat: 41.0025, // Δlat = 0.0098° (< 0.012°)
      lon: 29.0240, // Δlon = 0.0037° (< 0.012°)
      elevation: 30 // |Δelev| = 12 m (< 20 m)
    };

    // Yalnızca Beyoğlu (15.3°C) ve Kadıköy (16.8°C) yazıldığında Şişli ve Üsküdar KESİNLİKLE null dönmeli!
    writeCachedWeatherBundle(makeWeatherFixture(beyoglu, 15.3), NOW_MS);
    writeCachedWeatherBundle(makeWeatherFixture(beyoglu, 15.3), NOW_MS, storage);
    writeCachedModelsBundle(
      makeModelsFixture(beyoglu, 15.3, { includeCuratedMeta: true }),
      NOW_MS
    );
    writeCachedModelsBundle(
      makeModelsFixture(beyoglu, 15.3, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    writeCachedWeatherBundle(makeWeatherFixture(kadikoy, 16.8), NOW_MS + 100);
    writeCachedWeatherBundle(makeWeatherFixture(kadikoy, 16.8), NOW_MS + 100, storage);

    expect(readCachedWeatherBundleSync(sisli, NOW_MS)).toBeNull();
    expect(readCachedWeatherBundleSync(sisli, NOW_MS, { storage })).toBeNull();
    expect(readCachedWeatherBundleSync(uskudar, NOW_MS + 100)).toBeNull();
    expect(readCachedWeatherBundleSync(uskudar, NOW_MS + 100, { storage })).toBeNull();

    expect(
      readCachedModelsBundleSync(sisli.lat, sisli.lon, NOW_MS, {
        provinceCode: "TR-34",
        elevation: sisli.elevation,
        id: "tr-34-sisli",
        district: "Şişli"
      })
    ).toBeNull();
    expect(
      readCachedModelsBundleSync(sisli.lat, sisli.lon, NOW_MS, {
        storage,
        provinceCode: "TR-34",
        elevation: sisli.elevation,
        id: "tr-34-sisli"
      })
    ).toBeNull();

    // Şişli (14.1°C) ayrıca yazıldığında Beyoğlu (15.3°C) ezilmez, ikisi yan yana yaşar!
    writeCachedWeatherBundle(makeWeatherFixture(sisli, 14.1), NOW_MS + 200);
    writeCachedWeatherBundle(makeWeatherFixture(sisli, 14.1), NOW_MS + 200, storage);
    writeCachedModelsBundle(
      makeModelsFixture(sisli, 14.1, { includeCuratedMeta: true }),
      NOW_MS + 200,
      storage
    );

    expect(readCachedWeatherBundleSync(beyoglu, NOW_MS + 300)?.current.temperature).toBe(
      15.3
    );
    expect(readCachedWeatherBundleSync(sisli, NOW_MS + 300)?.current.temperature).toBe(
      14.1
    );
    expect(
      readCachedWeatherBundleSync(beyoglu, NOW_MS + 300, { storage })?.current
        .temperature
    ).toBe(15.3);
    expect(
      readCachedWeatherBundleSync(sisli, NOW_MS + 300, { storage })?.current.temperature
    ).toBe(14.1);
  });

  it("8. Metropol İçi Komşu İlçeler (İzmir tr-35-konak vs tr-35-karsiyaka & Ankara tr-06-cankaya vs tr-06-altindag): Küratörlü ID ve Türkçe district vetosu", () => {
    const konak: GeoLocation = {
      id: "tr-35-konak",
      name: "Konak",
      district: "Konak",
      provinceCode: "TR-35",
      country: "Türkiye",
      lat: 38.4237,
      lon: 27.1428,
      elevation: 12
    };
    const karsiyakaCloseProbe: GeoLocation = {
      id: "tr-35-karsiyaka",
      name: "Karşıyaka",
      district: "Karşıyaka",
      provinceCode: "TR-35",
      country: "Türkiye",
      lat: 38.4315, // < 0.01°
      lon: 27.1410,
      elevation: 8
    };

    const cankaya: GeoLocation = {
      id: "tr-06-cankaya",
      name: "Çankaya",
      district: "Çankaya",
      provinceCode: "TR-06",
      country: "Türkiye",
      lat: 39.9208,
      lon: 32.8541,
      elevation: 890
    };
    const altindag: GeoLocation = {
      id: "tr-06-altindag",
      name: "Altındağ",
      district: "Altındağ",
      provinceCode: "TR-06",
      country: "Türkiye",
      lat: 39.9301, // < 0.01°
      lon: 32.8595,
      elevation: 878
    };

    expect(isClientCacheLocationCompatible(konak, karsiyakaCloseProbe)).toBe(false);
    expect(isClientCacheLocationCompatible(cankaya, altindag)).toBe(false);

    // Küratörlü olmayan ID'lerde bile Türkçe büyük/küçük harf duyarlı district vetosu çalışmalıdır
    expect(
      isClientCacheLocationCompatible(
        { id: "coord-a", lat: 40.08, lon: 29.51, district: "İNEGÖL", provinceCode: "TR-16" },
        { id: "coord-b", lat: 40.08, lon: 29.51, district: "inegöl", provinceCode: "TR-16" }
      )
    ).toBe(true);
    expect(
      isClientCacheLocationCompatible(
        { id: "coord-a", lat: 39.92, lon: 32.85, district: "ÇANKAYA", provinceCode: "TR-06" },
        { id: "coord-b", lat: 39.92, lon: 32.85, district: "Altındağ", provinceCode: "TR-06" }
      )
    ).toBe(false);
  });

  it("9. Kanonik Bursa Merkez Uyumluluğu: bursa-tr ile tr-16-bursa-merkez %100 uyumlu eşleşirken diğer Bursa ilçelerine sızmaz", () => {
    const storage = createMemoryStorage();

    expect(canonicalizeCuratedTrId("bursa-tr")).toBe("bursa-tr");
    expect(canonicalizeCuratedTrId("tr-16-bursa-merkez")).toBe("bursa-tr");
    expect(canonicalizeCuratedTrId("TR-16-BURSA-MERKEZ")).toBe("bursa-tr");

    const canonicalBursa: GeoLocation = {
      ...DEFAULT_LOCATION,
      id: "bursa-tr",
      provinceCode: "TR-16",
      elevation: 100
    };
    const registryStyleBursaMerkez: GeoLocation = {
      id: "tr-16-bursa-merkez",
      name: "Bursa Merkez",
      country: "Türkiye",
      lat: canonicalBursa.lat,
      lon: canonicalBursa.lon,
      elevation: 100
    };
    const niluferCloseProbe: GeoLocation = {
      id: "bursa-nilufer-tr",
      name: "Nilüfer",
      district: "Nilüfer",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: canonicalBursa.lat + 0.005,
      lon: canonicalBursa.lon - 0.005,
      elevation: 105
    };

    expect(
      buildIsolatedClientCacheKey(canonicalBursa)
    ).toBe(buildIsolatedClientCacheKey(registryStyleBursaMerkez));
    expect(
      isClientCacheLocationCompatible(canonicalBursa, registryStyleBursaMerkez)
    ).toBe(true);
    expect(isClientCacheLocationCompatible(canonicalBursa, niluferCloseProbe)).toBe(
      false
    );

    writeCachedWeatherBundle(makeWeatherFixture(canonicalBursa, 13.7), NOW_MS, storage);
    writeCachedModelsBundle(
      makeModelsFixture(canonicalBursa, 13.7, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    const weatherHit = readCachedWeatherBundleSync(registryStyleBursaMerkez, NOW_MS, {
      storage
    });
    expect(weatherHit).not.toBeNull();
    expect(weatherHit?.current.temperature).toBe(13.7);
    expect(weatherHit?.location.provinceCode).toBe("TR-16");

    const modelsHit = readCachedModelsBundleSync(
      registryStyleBursaMerkez.lat,
      registryStyleBursaMerkez.lon,
      NOW_MS,
      {
        storage,
        id: "tr-16-bursa-merkez",
        elevation: 100
      }
    );
    expect(modelsHit).not.toBeNull();
    expect(modelsHit?.temp2m[0].ecmwfIfs).toBe(13.7);

    // Nilüfer küratörlü kimliği Bursa Merkez önbelleğini ASLA okumamalıdır
    expect(readCachedWeatherBundleSync(niluferCloseProbe, NOW_MS, { storage })).toBeNull();
  });

  it("10. pinnedBursaModelsSubMap Çoklu-Model İzolasyonu: Bursa Merkez + Uludağ + İnegöl + Mudanya Modeller sekmesinde birbirini ezmez", async () => {
    const storage = createMemoryStorage();

    const bursaCenter: GeoLocation = {
      ...DEFAULT_LOCATION,
      id: "bursa-tr",
      provinceCode: "TR-16",
      elevation: 100
    };
    const uludag: GeoLocation = {
      id: "bursa-uludag",
      name: "Uludağ",
      district: "Uludağ",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1850
    };
    const inegol: GeoLocation = {
      id: "bursa-inegol-tr",
      name: "İnegöl",
      district: "İnegöl",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.0781,
      lon: 29.5133,
      elevation: 295
    };
    const mudanya: GeoLocation = {
      id: "bursa-mudanya-tr",
      name: "Mudanya",
      district: "Mudanya",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.3753,
      lon: 28.8822,
      elevation: 15
    };

    const pairs: Array<[GeoLocation, number]> = [
      [bursaCenter, 14.5],
      [uludag, -5.2],
      [inegol, 9.8],
      [mudanya, 16.1]
    ];

    for (let i = 0; i < pairs.length; i++) {
      const [loc, temp] = pairs[i];
      const m = makeModelsFixture(loc, temp, { includeCuratedMeta: true });
      writeCachedModelsBundle(m, NOW_MS + i * 100);
      writeCachedModelsBundle(m, NOW_MS + i * 100, storage);
    }
    flushPendingClientCacheWritesSync();

    // Hem L1 bellekten (sync & async) hem L2 storage kasasından her 4 Bursa noktası kendi değerini eksiksiz dönmeli!
    for (const [loc, expectedTemp] of pairs) {
      const syncL1 = readCachedModelsBundleSync(loc.lat, loc.lon, NOW_MS + 1000, {
        provinceCode: "TR-16",
        elevation: loc.elevation,
        id: loc.id
      });
      const asyncL1 = await readCachedModelsBundleAsync(loc.lat, loc.lon, NOW_MS + 1000, {
        provinceCode: "TR-16",
        elevation: loc.elevation,
        id: loc.id
      });
      const syncL2 = readCachedModelsBundleSync(loc.lat, loc.lon, NOW_MS + 1000, {
        storage,
        provinceCode: "TR-16",
        elevation: loc.elevation,
        id: loc.id
      });

      expect(syncL1?.temp2m[0].ecmwfIfs).toBe(expectedTemp);
      expect(asyncL1?.temp2m[0].ecmwfIfs).toBe(expectedTemp);
      expect(syncL2?.temp2m[0].ecmwfIfs).toBe(expectedTemp);
    }
  });

  it("11. 80 İlin Tamamı Yazılıp LRU Taşırıldığında Bursa Merkez (bursa-tr) ve Uludağ (bursa-uludag) Weather & Models L1 ve L2 Kasasında %100 Korunur", async () => {
    expect(NON_BURSA_PROVINCE_CODES).toHaveLength(80);
    const storage = createMemoryStorage();

    const bursaCenter: GeoLocation = {
      ...DEFAULT_LOCATION,
      id: "bursa-tr",
      provinceCode: "TR-16",
      elevation: 100
    };
    const bursaUludag: GeoLocation = {
      id: "bursa-uludag",
      name: "Uludağ",
      district: "Uludağ",
      provinceCode: "TR-16",
      country: "Türkiye",
      lat: 40.1069,
      lon: 29.1292,
      elevation: 1850
    };

    // 1) Önce Bursa Merkez (+13.9°C) ve Uludağ (-6.1°C) hem L1 hem L2 kasasına yazılır
    writeCachedWeatherBundle(makeWeatherFixture(bursaCenter, 13.9), NOW_MS);
    writeCachedWeatherBundle(makeWeatherFixture(bursaCenter, 13.9), NOW_MS, storage);
    writeCachedModelsBundle(
      makeModelsFixture(bursaCenter, 13.9, { includeCuratedMeta: true }),
      NOW_MS
    );
    writeCachedModelsBundle(
      makeModelsFixture(bursaCenter, 13.9, { includeCuratedMeta: true }),
      NOW_MS,
      storage
    );

    writeCachedWeatherBundle(makeWeatherFixture(bursaUludag, -6.1), NOW_MS + 50);
    writeCachedWeatherBundle(makeWeatherFixture(bursaUludag, -6.1), NOW_MS + 50, storage);
    writeCachedModelsBundle(
      makeModelsFixture(bursaUludag, -6.1, { includeCuratedMeta: true }),
      NOW_MS + 50
    );
    writeCachedModelsBundle(
      makeModelsFixture(bursaUludag, -6.1, { includeCuratedMeta: true }),
      NOW_MS + 50,
      storage
    );

    // 2) Diğer 80 ilin tamamı (TR-01 .. TR-81, TR-16 hariç) sırayla yazılarak L1 (24/16) ve L2 (8/6) LRU taşırılır
    for (let idx = 0; idx < NON_BURSA_PROVINCE_CODES.length; idx++) {
      const provCode = NON_BURSA_PROVINCE_CODES[idx];
      const plateStr = provCode.slice(3);
      const provLoc: GeoLocation = {
        id: `tr-${plateStr}-il-merkez`,
        name: `İl ${provCode}`,
        provinceCode: provCode,
        country: "Türkiye",
        lat: Number((36.2 + idx * 0.07).toFixed(4)),
        lon: Number((26.2 + idx * 0.22).toFixed(4)),
        elevation: 120 + (idx % 12) * 90
      };
      const stepMs = NOW_MS + (idx + 1) * 500;
      const tempC = Number((4 + idx * 0.25).toFixed(2));

      writeCachedWeatherBundle(makeWeatherFixture(provLoc, tempC), stepMs);
      writeCachedWeatherBundle(makeWeatherFixture(provLoc, tempC), stepMs, storage);
      writeCachedModelsBundle(
        makeModelsFixture(provLoc, tempC, { includeCuratedMeta: true }),
        stepMs
      );
      writeCachedModelsBundle(
        makeModelsFixture(provLoc, tempC, { includeCuratedMeta: true }),
        stepMs,
        storage
      );
    }
    flushPendingClientCacheWritesSync();

    const checkMs = NOW_MS + 60_000;

    // İlk yazılan TR-01 hem L1 (24/16 sınırından) hem L2 (8/6 sınırından) tahliye edilmiş olmalıdır
    const evictedTr01: GeoLocation = {
      id: "tr-01-il-merkez",
      name: "İl TR-01",
      provinceCode: "TR-01",
      country: "Türkiye",
      lat: 36.2,
      lon: 26.2,
      elevation: 120
    };
    expect(readCachedWeatherBundleSync(evictedTr01, checkMs)).toBeNull();
    expect(readCachedWeatherBundleSync(evictedTr01, checkMs, { storage })).toBeNull();
    expect(
      readCachedModelsBundleSync(evictedTr01.lat, evictedTr01.lon, checkMs, {
        provinceCode: "TR-01",
        elevation: 120,
        id: "tr-01-il-merkez"
      })
    ).toBeNull();

    // 3) Buna karşılık hem Bursa Merkez (bursa-tr) hem Uludağ (bursa-uludag) L1'de %100 korunmuştur!
    expect(
      readCachedWeatherBundleSync(bursaCenter, checkMs)?.current.temperature
    ).toBe(13.9);
    expect(
      readCachedWeatherBundleSync(bursaUludag, checkMs)?.current.temperature
    ).toBe(-6.1);
    expect(
      readCachedModelsBundleSync(bursaCenter.lat, bursaCenter.lon, checkMs, {
        provinceCode: "TR-16",
        elevation: 100,
        id: "bursa-tr"
      })?.temp2m[0].ecmwfIfs
    ).toBe(13.9);
    expect(
      readCachedModelsBundleSync(bursaUludag.lat, bursaUludag.lon, checkMs, {
        provinceCode: "TR-16",
        elevation: 1850,
        id: "bursa-uludag"
      })?.temp2m[0].ecmwfIfs
    ).toBe(-6.1);

    // 4) Tarayıcı sekmesi yenilenip L1 tamamen sıfırlansa dahi L2 localStorage kasasından her ikisi de 0-ms geri yüklenir!
    clearClientForecastSessionForTests();

    expect(
      readCachedWeatherBundleSync(bursaCenter, checkMs, { storage })?.current
        .temperature
    ).toBe(13.9);
    expect(
      readCachedWeatherBundleSync(bursaUludag, checkMs, { storage })?.current
        .temperature
    ).toBe(-6.1);
    expect(
      (
        await readCachedWeatherBundleAsync(bursaUludag, checkMs, { storage })
      )?.current.temperature
    ).toBe(-6.1);

    expect(
      readCachedModelsBundleSync(bursaCenter.lat, bursaCenter.lon, checkMs, {
        storage,
        provinceCode: "TR-16",
        elevation: 100,
        id: "bursa-tr"
      })?.temp2m[0].ecmwfIfs
    ).toBe(13.9);
    expect(
      readCachedModelsBundleSync(bursaUludag.lat, bursaUludag.lon, checkMs, {
        storage,
        provinceCode: "TR-16",
        elevation: 1850,
        id: "bursa-uludag"
      })?.temp2m[0].ecmwfIfs
    ).toBe(-6.1);
  });
});
