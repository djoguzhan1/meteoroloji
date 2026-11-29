import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildModelsApiUrlWithProvince,
  buildWeatherApiUrlWithProvince,
  createWeatherEpochTransitionCoordinator,
  isEpochResponseValidForActiveLocation
} from "../../context/WeatherContext";
import {
  clearClientForecastSessionForTests,
  flushPendingClientCacheWritesSync,
  readCachedModelsBundleAsync,
  writeCachedModelsBundle
} from "../../lib/client-forecast-cache";
import { getTrProvinceCenterEntry } from "../../lib/provinces/catalog-1102";
import { NON_BURSA_PROVINCE_CODES } from "../../lib/provinces/registry";
import type { TrProvinceCode } from "../../lib/provinces/types";
import {
  BURSA_CURATED_LOCATIONS,
  BURSA_WMO_17116_LAT,
  BURSA_WMO_17116_LON,
  DEFAULT_LOCATION,
  type StorageLike
} from "../../lib/weather-client";
import type {
  CoreModelKey,
  GeoLocation,
  MultiModelBundle,
  WeatherBundle
} from "../../lib/weather-types";

const REPO_ROOT = path.resolve(__dirname, "../..");

function createMemoryStorage(maxBytes = Infinity): StorageLike {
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
    }
  };
}

function makeWeatherFixture(
  loc: GeoLocation,
  tempC: number,
  opts?: {
    fetchedAt?: string;
    cloudCover?: number;
    isStorm?: boolean;
  }
): WeatherBundle {
  const fetchedAt = opts?.fetchedAt ?? "2026-11-29T08:00:00.000Z";
  const cloudCover = opts?.cloudCover ?? 32;
  const isStorm = opts?.isStorm ?? false;

  return {
    location: loc,
    source: "hybrid-nwp-verified",
    fetchedAt,
    timezone: loc.timezone ?? "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    current: {
      time: "2026-11-29T11:00",
      temperature: tempC,
      apparentTemperature: Number((tempC - 0.8).toFixed(1)),
      humidity: 66,
      dewPoint: Number((tempC - 5.1).toFixed(1)),
      pressure: 1016,
      pressureDelta3h: -0.3,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit barometre",
      windSpeed: 14,
      windGusts: 23,
      windDirection: 45,
      beaufort: { scale: 3, label: "Tatlı esinti" },
      cloudCover,
      visibilityKm: 16,
      uvIndex: 2,
      uvLabel: "Düşük",
      precipitation: isStorm ? 5.8 : 0,
      precipProbability: isStorm ? 85 : 5,
      precipConsensus: {
        agreeingModels: isStorm ? 8 : 0,
        totalModels: 8,
        minMm: 0,
        medianMm: isStorm ? 5.8 : 0,
        maxMm: isStorm ? 7.4 : 0
      },
      precipType: isStorm ? "rain" : "none",
      weatherCode: isStorm ? 95 : 1,
      condition: isStorm ? "Gök Gürültülü Sağanak" : "Az Bulutlu",
      isDay: true,
      isStorm,
      solarElevationDeg: 22,
      daylight: 0.72,
      sunrise: "2026-11-29T08:05",
      sunset: "2026-11-29T17:40",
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
      const baseMs = Date.parse("2026-11-29T08:00:00.000Z") + hIdx * 3600_000;
      const localIso = new Date(baseMs + 3 * 3600_000).toISOString().slice(0, 16);
      return {
        time: localIso,
        hourLabel: localIso.slice(11, 16),
        dayLabel: hIdx < 13 ? "Bugün" : "Yarın",
        temperature: Number((tempC - (hIdx % 5) * 0.2).toFixed(1)),
        apparentTemperature: Number((tempC - 0.8).toFixed(1)),
        humidity: 66,
        dewPoint: Number((tempC - 5.1).toFixed(1)),
        pressure: 1016,
        windSpeed: 14,
        windGusts: 23,
        windDirection: 45,
        cloudCover,
        visibilityKm: 16,
        uvIndex: 2,
        precipitation: isStorm && hIdx < 3 ? 5.8 : 0,
        precipProbability: isStorm && hIdx < 3 ? 85 : 5,
        precipConsensus: {
          agreeingModels: 0,
          totalModels: 8,
          minMm: 0,
          medianMm: 0,
          maxMm: 0
        },
        precipType: isStorm && hIdx < 3 ? "rain" : "none",
        rainAccum: 0,
        snowAccum: 0,
        weatherCode: isStorm && hIdx < 3 ? 95 : 1,
        condition: isStorm && hIdx < 3 ? "Gök Gürültülü Sağanak" : "Az Bulutlu",
        isStorm: isStorm && hIdx < 3,
        solarElevationDeg: 22,
        daylight: 0.72,
        cape: isStorm ? 1150 : 20,
        cin: -5,
        liftedIndex: isStorm ? -3.2 : 3,
        freezingLevelM: 2200,
        temp850hPa: Number((tempC - 7.5).toFixed(1))
      };
    }),
    daily: [
      {
        date: "2026-11-29",
        dayName: "Bugün",
        tempMax: tempC + 3,
        tempMin: tempC - 4,
        weatherCode: isStorm ? 95 : 1,
        condition: isStorm ? "Gök Gürültülü Sağanak" : "Az Bulutlu",
        precipSum: isStorm ? 16 : 0,
        precipProbabilityMax: isStorm ? 85 : 5,
        windSpeedMax: 23,
        uvIndexMax: 3,
        sunrise: "2026-11-29T08:05",
        sunset: "2026-11-29T17:40"
      },
      {
        date: "2026-11-30",
        dayName: "Yarın",
        tempMax: tempC + 2,
        tempMin: tempC - 5,
        weatherCode: 1,
        condition: "Az Bulutlu",
        precipSum: 0,
        precipProbabilityMax: 10,
        windSpeedMax: 18,
        uvIndexMax: 3,
        sunrise: "2026-11-30T08:06",
        sunset: "2026-11-30T17:40"
      }
    ],
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      cape: isStorm ? 1150 : 20,
      cin: -5,
      liftedIndex: 3,
      freezingLevelM: 2200
    },
    hybrid: {
      activeModels: ["ecmwfIfs", "ecmwfAifs", "icon", "ukmo", "gfs"],
      confidencePct: 94,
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
          ecmwfIfs: 14,
          ecmwfAifs: 14,
          icon: 14,
          ukmo: 14,
          gfs: 14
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
  fetchedAt = "2026-11-29T08:00:00.000Z"
): MultiModelBundle & { id?: string; district?: string } {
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
  return {
    id: loc.id,
    district: loc.district,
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
    temp2m: [
      {
        time: "2026-11-29T11:00",
        hourLabel: "11:00",
        dayLabel: "Bugün",
        ecmwfIfs: tempC,
        ecmwfAifs: tempC,
        icon: tempC,
        ukmo: tempC,
        gfs: tempC,
        meteofrance: tempC,
        gem: tempC,
        jma: tempC
      }
    ],
    temp850: [
      {
        time: "2026-11-29T11:00",
        hourLabel: "11:00",
        dayLabel: "Bugün",
        ecmwfIfs: tempC - 7,
        ecmwfAifs: tempC - 7,
        icon: tempC - 7,
        ukmo: tempC - 7,
        gfs: tempC - 7,
        meteofrance: tempC - 7,
        gem: tempC - 7,
        jma: tempC - 7
      }
    ],
    precip: [
      {
        time: "2026-11-29T11:00",
        hourLabel: "11:00",
        dayLabel: "Bugün",
        ecmwfIfs: 0,
        ecmwfAifs: 0,
        icon: 0,
        ukmo: 0,
        gfs: 0,
        meteofrance: 0,
        gem: 0,
        jma: 0
      }
    ],
    wind10m: [
      {
        time: "2026-11-29T11:00",
        hourLabel: "11:00",
        dayLabel: "Bugün",
        ecmwfIfs: 13,
        ecmwfAifs: 13,
        icon: 13,
        ukmo: 13,
        gfs: 13,
        meteofrance: 13,
        gem: 13,
        jma: 13
      }
    ],
    summary: {
      precip72h: zeroMap,
      precip168h: zeroMap,
      maxSpreadTemp2m: 0.4,
      min850hPa: zeroMap
    }
  };
}

describe("CTX-EPOCH-06 (Dalga 5A) — 81 İl WeatherContext URL, Epoch, Küratörlü İlçe/Zirve, PopState ve GPS İzolasyonu", () => {
  beforeEach(() => {
    clearClientForecastSessionForTests();
  });

  afterEach(() => {
    clearClientForecastSessionForTests();
  });

  it("1. buildWeatherApiUrlWithProvince ve buildModelsApiUrlWithProvince: çift pc= üretmez, id/district/elevation/pc parametrelerini eksiksiz taşır ve TR-34/TR-41 dahil 80 ili Bursa'ya bulaştırmaz", () => {
    const kadikoyLoc: GeoLocation = {
      id: "tr-34-kadikoy",
      name: "Kadıköy",
      admin1: "İstanbul",
      district: "Kadıköy",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9903,
      lon: 29.0292,
      elevation: 25,
      timezone: "Europe/Istanbul"
    };
    const gebzeLoc: GeoLocation = {
      id: "tr-41-gebze",
      name: "Gebze",
      admin1: "Kocaeli",
      district: "Gebze",
      provinceCode: "TR-41",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.8027,
      lon: 29.4307,
      elevation: 130,
      timezone: "Europe/Istanbul"
    };
    const tuzlaLoc: GeoLocation = {
      id: "tr-34-tuzla",
      name: "Tuzla",
      admin1: "İstanbul",
      district: "Tuzla",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.8162,
      lon: 29.3621,
      elevation: 28,
      timezone: "Europe/Istanbul"
    };

    for (const loc of [kadikoyLoc, gebzeLoc, tuzlaLoc]) {
      const weatherUrlStr = buildWeatherApiUrlWithProvince(loc);
      const modelsUrlStr = buildModelsApiUrlWithProvince(loc);
      const wUrl = new URL(weatherUrlStr, "https://atmos.local");
      const mUrl = new URL(modelsUrlStr, "https://atmos.local");

      // Çift pc= parametresi KESİNLİKLE oluşmamalı (tam olarak 1 adet pc parametresi)
      expect(wUrl.searchParams.getAll("pc")).toEqual([loc.provinceCode!]);
      expect(mUrl.searchParams.getAll("pc")).toEqual([loc.provinceCode!]);

      // id, district, elevation/elev eksiksiz taşınmalı
      expect(wUrl.searchParams.get("id")).toBe(loc.id);
      expect(mUrl.searchParams.get("id")).toBe(loc.id);
      expect(wUrl.searchParams.get("district")).toBe(loc.district!);
      expect(mUrl.searchParams.get("district")).toBe(loc.district!);
      expect(wUrl.searchParams.get("elev")).toBe(String(loc.elevation));
      expect(wUrl.searchParams.get("elevation")).toBe(String(loc.elevation));
      expect(mUrl.searchParams.get("elev")).toBe(String(loc.elevation));
      expect(mUrl.searchParams.get("elevation")).toBe(String(loc.elevation));

      // Koordinatlar Bursa WMO 17116'ya bulaşmamalı
      expect(Number(wUrl.searchParams.get("lat"))).toBeCloseTo(loc.lat, 4);
      expect(Number(wUrl.searchParams.get("lon"))).toBeCloseTo(loc.lon, 4);
      expect(Number(mUrl.searchParams.get("lat"))).toBeCloseTo(loc.lat, 4);
      expect(Number(mUrl.searchParams.get("lon"))).toBeCloseTo(loc.lon, 4);
    }

    // provinceCode alanı boş bırakılmış küratörlü tr-34-* nesnesinde de tekil pc=TR-34 çıkarılır
    const uskudarIdOnly: GeoLocation = {
      id: "tr-34-uskudar",
      name: "Üsküdar",
      district: "Üsküdar",
      country: "Türkiye",
      lat: 41.026,
      lon: 29.0153,
      elevation: 35
    };
    const mUskudar = new URL(
      buildModelsApiUrlWithProvince(uskudarIdOnly),
      "https://atmos.local"
    );
    expect(mUskudar.searchParams.getAll("pc")).toEqual(["TR-34"]);
    expect(mUskudar.searchParams.get("id")).toBe("tr-34-uskudar");
    expect(mUskudar.searchParams.get("district")).toBe("Üsküdar");

    // Bursa dışındaki 80 ilin tamamı (NON_BURSA_PROVINCE_CODES) kontrol edilir: sıfır çift pc= ve sıfır TR-16 sızıntısı
    expect(NON_BURSA_PROVINCE_CODES).toHaveLength(80);
    for (const code of NON_BURSA_PROVINCE_CODES) {
      const center = getTrProvinceCenterEntry(code as TrProvinceCode)!;
      const provLoc: GeoLocation = {
        id: center.id,
        name: center.name,
        admin1: center.provinceName,
        provinceCode: code,
        country: "Türkiye",
        countryCode: "TR",
        lat: center.lat,
        lon: center.lon,
        elevation: center.elevationM,
        timezone: "Europe/Istanbul"
      };
      const wParsed = new URL(
        buildWeatherApiUrlWithProvince(provLoc),
        "https://atmos.local"
      );
      const mParsed = new URL(
        buildModelsApiUrlWithProvince(provLoc),
        "https://atmos.local"
      );

      expect(wParsed.searchParams.getAll("pc")).toEqual([code]);
      expect(mParsed.searchParams.getAll("pc")).toEqual([code]);
      expect(mParsed.searchParams.get("id")).toBe(center.id);
      expect(mParsed.searchParams.get("elevation")).toBe(String(center.elevationM));
      expect(Number(mParsed.searchParams.get("lat"))).not.toBe(BURSA_WMO_17116_LAT);
      expect(Number(mParsed.searchParams.get("lon"))).not.toBe(BURSA_WMO_17116_LON);
      expect(mParsed.searchParams.get("pc")).not.toBe("TR-16");
    }
  });

  it("2. createWeatherEpochTransitionCoordinator hızlı ardışık 6'lı geçiş (Bursa 100 m -> Uludağ 1850 m -> Gebze TR-41 -> Tuzla TR-34 -> Kadıköy tr-34-kadikoy -> Üsküdar tr-34-uskudar): önceki epoch'lar abort edilir ve gecikmiş yanıtlar %100 reddedilir", async () => {
    const bursa100m: GeoLocation = {
      ...DEFAULT_LOCATION,
      provinceCode: "TR-16",
      elevation: 100
    };
    const uludag1850m: GeoLocation = {
      ...BURSA_CURATED_LOCATIONS.find((c) => c.id === "bursa-uludag-tr")!,
      provinceCode: "TR-16",
      elevation: 1850
    };
    const gebzeTr41: GeoLocation = {
      id: "tr-41-gebze",
      name: "Gebze",
      admin1: "Kocaeli",
      district: "Gebze",
      provinceCode: "TR-41",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.8027,
      lon: 29.4307,
      elevation: 130,
      timezone: "Europe/Istanbul"
    };
    const tuzlaTr34: GeoLocation = {
      id: "tr-34-tuzla",
      name: "Tuzla",
      admin1: "İstanbul",
      district: "Tuzla",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.8162,
      lon: 29.3621,
      elevation: 28,
      timezone: "Europe/Istanbul"
    };
    const kadikoyTr34: GeoLocation = {
      id: "tr-34-kadikoy",
      name: "Kadıköy",
      admin1: "İstanbul",
      district: "Kadıköy",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 40.9903,
      lon: 29.0292,
      elevation: 25,
      timezone: "Europe/Istanbul"
    };
    const uskudarTr34: GeoLocation = {
      id: "tr-34-uskudar",
      name: "Üsküdar",
      admin1: "İstanbul",
      district: "Üsküdar",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.026,
      lon: 29.0153,
      elevation: 35,
      timezone: "Europe/Istanbul"
    };

    interface DeferredCall {
      url: string;
      signal?: AbortSignal | null;
      deliverIgnoreAbort: (payload: WeatherBundle | MultiModelBundle) => void;
    }
    const inFlight: DeferredCall[] = [];

    const mockFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      return new Promise<Response>((resolve) => {
        // Kasıtlı olarak sinyal abort edilse dahi ağdan geç düşen yanıt senaryosunu bile simüle ediyoruz:
        // Hem AbortController tetiklenmeli HEM DE isEpochResponseValidForActiveLocation geç kalan JSON'ı %100 reddetmelidir!
        inFlight.push({
          url,
          signal: init?.signal,
          deliverIgnoreAbort: (payload) => {
            resolve(
              new Response(JSON.stringify(payload), {
                status: 200,
                headers: { "Content-Type": "application/json" }
              })
            );
          }
        });
      });
    }) as typeof fetch;

    const coordinator = createWeatherEpochTransitionCoordinator({
      initialLocation: bursa100m,
      initialBundle: makeWeatherFixture(bursa100m, 14.6, {
        cloudCover: 88,
        isStorm: true
      }),
      fetchImpl: mockFetch
    });

    coordinator.setTemporalFocus(24, "2026-11-30");
    expect(coordinator.getSnapshot().bundle?.current.temperature).toBe(14.6);

    // 1) Bursa 100 m -> Uludağ 1850 m
    const turnUludag = coordinator.switchLocation(uludag1850m);
    expect(coordinator.getSnapshot().epochId).toBe(1);
    expect(coordinator.getSnapshot().bundle).toBeNull();
    expect(coordinator.getSnapshot().frameIndex).toBe(0);
    expect(coordinator.getSnapshot().focusedDate).toBeNull();
    expect(coordinator.getSnapshot().atmosphere.cloudCover).toBe(88);

    // 2) Uludağ 1850 m -> Gebze TR-41
    const turnGebze = coordinator.switchLocation(gebzeTr41);
    expect(turnUludag.ticket.weatherAbortController.signal.aborted).toBe(true);
    expect(turnUludag.ticket.modelsAbortController.signal.aborted).toBe(true);
    expect(coordinator.getSnapshot().epochId).toBe(2);
    expect(coordinator.getSnapshot().bundle).toBeNull();

    // 3) Gebze TR-41 -> Tuzla TR-34
    const turnTuzla = coordinator.switchLocation(tuzlaTr34);
    expect(turnGebze.ticket.weatherAbortController.signal.aborted).toBe(true);
    expect(turnGebze.ticket.modelsAbortController.signal.aborted).toBe(true);
    expect(coordinator.getSnapshot().epochId).toBe(3);
    expect(coordinator.getSnapshot().bundle).toBeNull();

    // 4) Tuzla TR-34 -> Kadıköy tr-34-kadikoy
    const turnKadikoy = coordinator.switchLocation(kadikoyTr34);
    expect(turnTuzla.ticket.weatherAbortController.signal.aborted).toBe(true);
    expect(turnTuzla.ticket.modelsAbortController.signal.aborted).toBe(true);
    expect(coordinator.getSnapshot().epochId).toBe(4);
    expect(coordinator.getSnapshot().bundle).toBeNull();

    // 5) Kadıköy tr-34-kadikoy -> Üsküdar tr-34-uskudar (aktif son hedef: epoch 5)
    const turnUskudar = coordinator.switchLocation(uskudarTr34);
    expect(turnKadikoy.ticket.weatherAbortController.signal.aborted).toBe(true);
    expect(turnKadikoy.ticket.modelsAbortController.signal.aborted).toBe(true);
    expect(turnUskudar.ticket.weatherAbortController.signal.aborted).toBe(false);
    expect(turnUskudar.ticket.modelsAbortController.signal.aborted).toBe(false);
    expect(coordinator.getSnapshot().epochId).toBe(5);
    expect(coordinator.getSnapshot().activeLocation.id).toBe("tr-34-uskudar");
    expect(coordinator.getSnapshot().bundle).toBeNull();

    // Ters/karışık sırayla eski epoch'ların (Uludağ -3.8°C, Gebze 11.2°C, Tuzla 12.1°C, Kadıköy 13.4°C) yanıtlarını gönder!
    const stalePairs: Array<{ loc: GeoLocation; temp: number; turn: typeof turnUludag }> = [
      { loc: kadikoyTr34, temp: 13.4, turn: turnKadikoy },
      { loc: tuzlaTr34, temp: 12.1, turn: turnTuzla },
      { loc: gebzeTr41, temp: 11.2, turn: turnGebze },
      { loc: uludag1850m, temp: -3.8, turn: turnUludag }
    ];

    for (const stale of stalePairs) {
      const wReq = inFlight.find(
        (f) => f.url.startsWith("/api/weather") && f.url.includes(`id=${stale.loc.id}`)
      )!;
      const mReq = inFlight.find(
        (f) => f.url.startsWith("/api/models") && f.url.includes(`id=${stale.loc.id}`)
      )!;
      expect(wReq).toBeDefined();
      expect(mReq).toBeDefined();
      expect(wReq.signal?.aborted).toBe(true);
      expect(mReq.signal?.aborted).toBe(true);

      wReq.deliverIgnoreAbort(makeWeatherFixture(stale.loc, stale.temp));
      mReq.deliverIgnoreAbort(makeModelsFixture(stale.loc, stale.temp));

      const wRes = await stale.turn.weatherPromise;
      const mRes = await stale.turn.modelsPromise;
      expect(wRes).toBeNull();
      expect(mRes).toBeNull();

      // Sıfır hibrit flaş: Üsküdar başlığı altında hiçbir eski il/ilçe/zirve verisi asla görünmez!
      expect(coordinator.getSnapshot().bundle).toBeNull();
      expect(coordinator.getSnapshot().models).toBeNull();
      expect(coordinator.getSnapshot().activeLocation.id).toBe("tr-34-uskudar");
    }

    // Son olarak aktif epoch (Üsküdar tr-34-uskudar, 12.9°C, cloudCover: 24) yanıtları döner ve kabul edilir!
    const uskudarWReq = inFlight.find(
      (f) => f.url.startsWith("/api/weather") && f.url.includes("id=tr-34-uskudar")
    )!;
    const uskudarMReq = inFlight.find(
      (f) => f.url.startsWith("/api/models") && f.url.includes("id=tr-34-uskudar")
    )!;
    uskudarWReq.deliverIgnoreAbort(
      makeWeatherFixture(uskudarTr34, 12.9, { cloudCover: 24, isStorm: false })
    );
    uskudarMReq.deliverIgnoreAbort(makeModelsFixture(uskudarTr34, 12.9));

    const [finalWeather, finalModels] = await Promise.all([
      turnUskudar.weatherPromise,
      turnUskudar.modelsPromise
    ]);

    expect(finalWeather?.current.temperature).toBe(12.9);
    expect(finalWeather?.location.id).toBe("tr-34-uskudar");
    expect(finalWeather?.location.district).toBe("Üsküdar");
    expect(finalModels?.temp2m[0].ecmwfIfs).toBe(12.9);

    const finalSnap = coordinator.getSnapshot();
    expect(finalSnap.loading).toBe(false);
    expect(finalSnap.bundle?.current.temperature).toBe(12.9);
    expect(finalSnap.models?.temp2m[0].ecmwfIfs).toBe(12.9);
    expect(finalSnap.atmosphere.cloudCover).toBe(24);
  });

  it("3. isEpochResponseValidForActiveLocation: metropol içi farklı küratörlü ID (tr-34-beyoglu vs tr-34-sisli) ve district yanıtlarını reddeder, bursa-tr <-> tr-16-bursa-merkez kanonik eşitliğini kabul eder", () => {
    const beyoglu: GeoLocation = {
      id: "tr-34-beyoglu",
      name: "Beyoğlu",
      admin1: "İstanbul",
      district: "Beyoğlu",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.037,
      lon: 28.9775,
      elevation: 65,
      timezone: "Europe/Istanbul"
    };
    const sisli: GeoLocation = {
      id: "tr-34-sisli",
      name: "Şişli",
      admin1: "İstanbul",
      district: "Şişli",
      provinceCode: "TR-34",
      country: "Türkiye",
      countryCode: "TR",
      lat: 41.052, // < 0.05° ve |Δelev| = 30 m <= 65 m içinde komşu metropol ilçesi!
      lon: 28.9872,
      elevation: 95,
      timezone: "Europe/Istanbul"
    };

    // Aynı epochId, aynı il (TR-34), yakın koordinat ve yakın rakım olsa bile tr-34-beyoglu vs tr-34-sisli KESİNLİKLE false döner!
    expect(
      isEpochResponseValidForActiveLocation({
        ticketEpochId: 7,
        currentEpochId: 7,
        requestedLocation: sisli,
        activeLocation: sisli,
        responseLocation: beyoglu,
        responseProvinceCode: "TR-34"
      })
    ).toBe(false);

    // Yanıtta id olmayıp yalnızca district döndüğünde de (ör. /api/models) Beyoğlu -> Şişli sızıntısı engellenir!
    expect(
      isEpochResponseValidForActiveLocation({
        ticketEpochId: 7,
        currentEpochId: 7,
        requestedLocation: sisli,
        activeLocation: sisli,
        responseLocation: {
          lat: beyoglu.lat,
          lon: beyoglu.lon,
          district: "Beyoğlu",
          provinceCode: "TR-34",
          elevation: beyoglu.elevation
        },
        responseProvinceCode: "TR-34"
      })
    ).toBe(false);

    // Aynı küratörlü ilçe yanıtı kabul edilir
    expect(
      isEpochResponseValidForActiveLocation({
        ticketEpochId: 7,
        currentEpochId: 7,
        requestedLocation: sisli,
        activeLocation: sisli,
        responseLocation: sisli,
        responseProvinceCode: "TR-34"
      })
    ).toBe(true);

    // Bursa Merkez kanonik eşitliği: bursa-tr <-> tr-16-bursa-merkez her iki yönde true döner!
    const bursaCanonical: GeoLocation = {
      ...DEFAULT_LOCATION,
      id: "bursa-tr",
      provinceCode: "TR-16",
      elevation: 100
    };
    const bursaCatalogAlias: GeoLocation = {
      ...DEFAULT_LOCATION,
      id: "tr-16-bursa-merkez",
      provinceCode: "TR-16",
      elevation: 100
    };

    expect(
      isEpochResponseValidForActiveLocation({
        ticketEpochId: 3,
        currentEpochId: 3,
        requestedLocation: bursaCanonical,
        activeLocation: bursaCanonical,
        responseLocation: bursaCatalogAlias,
        responseProvinceCode: "TR-16"
      })
    ).toBe(true);

    expect(
      isEpochResponseValidForActiveLocation({
        ticketEpochId: 3,
        currentEpochId: 3,
        requestedLocation: bursaCatalogAlias,
        activeLocation: bursaCatalogAlias,
        responseLocation: bursaCanonical,
        responseProvinceCode: "TR-16"
      })
    ).toBe(true);

    // Ancak bursa-tr ile bursa-nilufer-tr birbirinden farklı küratörlü alt konumlardır -> false!
    const nilufer = BURSA_CURATED_LOCATIONS.find((c) => c.id === "bursa-nilufer-tr")!;
    expect(
      isEpochResponseValidForActiveLocation({
        ticketEpochId: 3,
        currentEpochId: 3,
        requestedLocation: bursaCanonical,
        activeLocation: bursaCanonical,
        responseLocation: nilufer,
        responseProvinceCode: "TR-16"
      })
    ).toBe(false);
  });

  it("4. PopState ?city=Erzurum (city-only) yarış koruması, çoklu model önbellek id/district izolasyonu ve GPS geo.id kimlik korunumu", async () => {
    const erzurumCenter = getTrProvinceCenterEntry("TR-25")!;
    const erzurumLoc: GeoLocation = {
      id: erzurumCenter.id,
      name: erzurumCenter.name,
      admin1: erzurumCenter.provinceName,
      provinceCode: "TR-25",
      country: "Türkiye",
      countryCode: "TR",
      lat: erzurumCenter.lat,
      lon: erzurumCenter.lon,
      elevation: erzurumCenter.elevationM,
      timezone: "Europe/Istanbul"
    };
    const trabzonCenter = getTrProvinceCenterEntry("TR-61")!;
    const trabzonLoc: GeoLocation = {
      id: trabzonCenter.id,
      name: trabzonCenter.name,
      admin1: trabzonCenter.provinceName,
      provinceCode: "TR-61",
      country: "Türkiye",
      countryCode: "TR",
      lat: trabzonCenter.lat,
      lon: trabzonCenter.lon,
      elevation: trabzonCenter.elevationM,
      timezone: "Europe/Istanbul"
    };

    // 4a. PopState ?city=Erzurum çözümlemesi ve yarış (seq) koruması
    let resolveStaleGeocode: ((loc: GeoLocation) => void) | null = null;
    const mockFetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/geocode?q=Kars")) {
        return new Promise<Response>((resolve) => {
          resolveStaleGeocode = (loc: GeoLocation) => {
            resolve(
              new Response(JSON.stringify({ results: [loc] }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
              })
            );
          };
        });
      }
      if (url.startsWith("/api/geocode?q=Erzurum")) {
        return Promise.resolve(
          new Response(JSON.stringify({ results: [erzurumLoc] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }
      if (url.startsWith("/api/weather")) {
        const target = url.includes("pc=TR-25") ? erzurumLoc : trabzonLoc;
        const temp = url.includes("pc=TR-25") ? -8.4 : 13.7;
        return Promise.resolve(
          new Response(JSON.stringify(makeWeatherFixture(target, temp)), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }
      if (url.startsWith("/api/models")) {
        const target = url.includes("pc=TR-25") ? erzurumLoc : trabzonLoc;
        const temp = url.includes("pc=TR-25") ? -8.4 : 13.7;
        return Promise.resolve(
          new Response(JSON.stringify(makeModelsFixture(target, temp)), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) as typeof fetch;

    const coordinator = createWeatherEpochTransitionCoordinator({
      initialLocation: DEFAULT_LOCATION,
      fetchImpl: mockFetch
    });

    // Önce ?city=Kars popstate başlar (ağda beklerken), hemen ardından kullanıcı ?city=Erzurum'a döner!
    const karsPopTurn = coordinator.handlePopStateSearch("?city=Kars");
    const erzurumPopTurn = coordinator.handlePopStateSearch("?city=Erzurum");
    expect(karsPopTurn).not.toBeNull();
    expect(erzurumPopTurn).not.toBeNull();

    const erzurumWeather = await erzurumPopTurn!.weatherPromise;
    expect(erzurumWeather?.current.temperature).toBe(-8.4);
    expect(coordinator.getSnapshot().activeLocation.provinceCode).toBe("TR-25");
    expect(coordinator.getSnapshot().activeLocation.name).toBe("Erzurum");

    // Gecikmiş Kars geocode yanıtı şimdi gelse dahi yarış korumasından döner ve Erzurum'u ASLA ezmez!
    const karsCenter = getTrProvinceCenterEntry("TR-36")!;
    resolveStaleGeocode!({
      id: karsCenter.id,
      name: karsCenter.name,
      provinceCode: "TR-36",
      country: "Türkiye",
      lat: karsCenter.lat,
      lon: karsCenter.lon,
      elevation: karsCenter.elevationM
    });
    const staleKarsWeather = await karsPopTurn!.weatherPromise;
    expect(staleKarsWeather).toBeNull();
    expect(coordinator.getSnapshot().activeLocation.provinceCode).toBe("TR-25");
    expect(coordinator.getSnapshot().bundle?.current.temperature).toBe(-8.4);

    // Zaten Erzurum aktifken tekrar ?city=Erzurum popstate gelirse gereksiz istek atılmaz (null döner)
    expect(coordinator.handlePopStateSearch("?city=Erzurum")).toBeNull();

    // 4b. Çevrimdışı model yedeğinde id + district izolasyonu (Beyoğlu vs Şişli < 0.018° yakınlıkta)
    const storage = createMemoryStorage();
    const nowMs = Date.parse("2026-11-29T08:05:00.000Z");
    const beyogluClose: GeoLocation = {
      id: "tr-34-beyoglu",
      name: "Beyoğlu",
      district: "Beyoğlu",
      provinceCode: "TR-34",
      country: "Türkiye",
      lat: 41.037,
      lon: 28.9775,
      elevation: 65
    };
    const sisliClose: GeoLocation = {
      id: "tr-34-sisli",
      name: "Şişli",
      district: "Şişli",
      provinceCode: "TR-34",
      country: "Türkiye",
      lat: 41.049, // |Δlat| = 0.012 <= 0.018°, |Δelev| = 25 m <= 65 m
      lon: 28.985,
      elevation: 90
    };

    writeCachedModelsBundle(makeModelsFixture(beyogluClose, 14.1), nowMs, storage);
    flushPendingClientCacheWritesSync();

    const leakedToSisli = await readCachedModelsBundleAsync(
      sisliClose.lat,
      sisliClose.lon,
      nowMs + 1000,
      {
        forceStale: true,
        storage,
        id: sisliClose.id,
        district: sisliClose.district,
        provinceCode: sisliClose.provinceCode,
        elevation: sisliClose.elevation
      }
    );
    expect(leakedToSisli).toBeNull();

    const validBeyoglu = await readCachedModelsBundleAsync(
      beyogluClose.lat,
      beyogluClose.lon,
      nowMs + 1000,
      {
        forceStale: true,
        storage,
        id: beyogluClose.id,
        district: beyogluClose.district,
        provinceCode: beyogluClose.provinceCode,
        elevation: beyogluClose.elevation
      }
    );
    expect(validBeyoglu?.temp2m[0].ecmwfIfs).toBe(14.1);

    // 4c. PRESET_CITIES merkezine < 0.018° yakın küratörlü ilçe kimliği (tr-35-konak vs izmir-tr) ezilmez
    const konakCurated: GeoLocation = {
      id: "tr-35-konak",
      name: "Konak",
      district: "Konak",
      provinceCode: "TR-35",
      country: "Türkiye",
      lat: 38.4189,
      lon: 27.1287,
      elevation: 15
    };
    coordinator.switchLocation(konakCurated);
    expect(coordinator.getSnapshot().activeLocation.id).toBe("tr-35-konak");
    expect(coordinator.getSnapshot().activeLocation.district).toBe("Konak");

    // 4d. WeatherContext.tsx kaynak sözleşmeleri ve korunan kaynak-metin kilitleri
    const ctxSrc = fs.readFileSync(
      path.join(REPO_ROOT, "context/WeatherContext.tsx"),
      "utf-8"
    );
    expect(ctxSrc).not.toContain("normalizeCanonicalBursaLocation");
    expect(ctxSrc).toContain("buildModelsApiUrl(");
    expect(ctxSrc).toContain("hasPcParam");
    expect(ctxSrc).toContain("id: targetLoc.id");
    expect(ctxSrc).toContain("district: targetLoc.district");
    expect(ctxSrc).toContain("String(geo.id)");
    expect(ctxSrc).toContain('parsed.kind === "city-only"');

    // Mevcut kaynak-metin test kilitlerinin %100 korunumu
    expect(ctxSrc).toContain("if (idx === 0)");
    expect(ctxSrc).toContain("else if (idx >= 48)");
    expect(ctxSrc).toContain("prev < 168 ? 168 : prev");
    expect(ctxSrc).toContain("const seq = ++locationReqSeqRef.current;");
    expect(ctxSrc).toContain("gpsAbortRef.current?.abort();");
    expect(ctxSrc).toContain("if (seq !== locationReqSeqRef.current)");
  });
});
