/**
 * ATMOS v5.0 — Dalga 6A Sıfır-Bağlam Red-Team Sızıntı Fuzzing Süiti (RED-02)
 * File: tests/red-team/red-02-national-1102-bleed-fuzzer.test.ts
 *
 * Doğrulanan Kırmızı-Takım Saldırı Yüzeyleri:
 *  1. `1.102 / 1.102` Tam Ulusal Katalog (`81` il merkezi + `973` ilçe + `48` zirve/kayak)
 *     üzerinde L1 Sunucu (`makeStrictProvinceCacheKey`, `BoundedSingleflightCache`),
 *     L1/L2 İstemci (`buildIsolatedClientCacheKey`, `isClientCacheLocationCompatible`),
 *     L3 Disk Snapshot (`buildLocationCacheSubKey` + `resolveSnapshotVaultShardPath`) ve
 *     L4 State Ledger (`makeLedgerLocationKey`) anahtar tekilliği (`0` çarpışma) ve
 *     kanonik `bursa-tr <-> tr-16-bursa-merkez` istisnası dışında tüm `1.213.302` yönlü çift
 *     ve tüm `<= 0.02°` (`60+` metropol / merkez-ilçe çifti) üzerinde `%0.00` istemci sızıntısı.
 *  2. Eşzamanlı (`Promise.all`) çok-rotalı (`/api/weather`, `/api/models`, `/api/geocode`,
 *     `/api/reverse-geocode`) paralel `NextRequest` sınır, metropol içi, dikey uçurum ve
 *     ters rakım ikizleri fuzzing saldırısı + sahte çapraz-il (`?pc=TR-34` + Gebze,
 *     `?id=bursa-tr` + Ankara, tek-eksen Franken-koordinat) zehirleme kalkanı.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getGeocodeRoute } from "../../app/api/geocode/route";
import { GET as getModelsRoute } from "../../app/api/models/route";
import {
  GET as getReverseGeocodeRoute,
  resetReverseGeocodeCacheForTests
} from "../../app/api/reverse-geocode/route";
import { GET as getWeatherRoute } from "../../app/api/weather/route";

import {
  buildIsolatedClientCacheKey,
  clearClientForecastSessionForTests,
  isClientCacheLocationCompatible,
  readCachedModelsBundleSync,
  readCachedWeatherBundleSync,
  writeCachedModelsBundle,
  writeCachedWeatherBundle
} from "../../lib/client-forecast-cache";
import {
  resetGeocodeCacheForTests,
  resolveTrCatalogEntryById
} from "../../lib/geocode-server";
import { CORE_MODEL_KEYS, CORE_MODEL_META } from "../../lib/model-registry";
import {
  findNearestTrCatalogEntry,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import {
  BoundedSingleflightCache,
  buildLocationCacheSubKey,
  buildNamespacedCacheKey,
  buildStrictLocationNamespacedKey,
  makeStrictProvinceCacheKey,
  parseProvinceFromCacheKey
} from "../../lib/provinces/isolation/namespaced-cache";
import {
  type CatalogLocationEntry,
  TR_PLATE_NUMBERS,
  type TrProvinceCode
} from "../../lib/provinces/types";
import {
  evictSnapshotMemoryForTests,
  resetSnapshotStoreForTests,
  resolveSnapshotVaultShardPath
} from "../../lib/snapshot-store";
import {
  BURSA_DISTRICT_LEDGER_KEY_PREFIX,
  evictStateLedgerMemoryForTests,
  isBursaDistrictLedgerKey,
  makeLedgerLocationKey,
  resetStateLedgerForTests,
  resolveBursaDistrictLedgerShardPath,
  resolveLedgerShardPath
} from "../../lib/state-ledger";
import { resetWeatherRuntimeCachesForTests } from "../../lib/weather";
import type { StorageLike } from "../../lib/weather-client";
import type {
  CoreModelKey,
  GeoLocation,
  MultiModelBundle,
  WeatherBundle
} from "../../lib/weather-types";

function catalogEntryToClientLocation(entry: CatalogLocationEntry): GeoLocation {
  return {
    id: entry.id,
    name: entry.name,
    admin1: entry.provinceName,
    ...(entry.kind !== "province_center" ? { district: entry.name } : {}),
    provinceCode: entry.provinceCode,
    country: "Türkiye",
    countryCode: "TR",
    lat: entry.lat,
    lon: entry.lon,
    elevation: entry.elevationM,
    timezone: "Europe/Istanbul"
  };
}

function createInMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    }
  };
}

function buildSyntheticClientWeatherBundle(
  loc: GeoLocation,
  nowMs: number,
  markerTempC: number
): WeatherBundle {
  const nowIso = new Date(nowMs).toISOString();
  const utcOffsetSeconds = 10800; // Europe/Istanbul UTC+3
  const baseFloorUtcMs = Math.floor(nowMs / 3600_000) * 3600_000;
  const hourly = Array.from({ length: 24 }, (_, h) => {
    const localIso = new Date(
      baseFloorUtcMs + utcOffsetSeconds * 1000 + h * 3600_000
    )
      .toISOString()
      .slice(0, 16);
    return {
      time: localIso,
      hourLabel: localIso.slice(11, 16),
      temperature: markerTempC,
      apparentTemperature: Number((markerTempC - 1.0).toFixed(1)),
      precipitation: 0,
      precipitationProbability: 5,
      rain: 0,
      snowfall: 0,
      windSpeed: 10,
      windGusts: 16,
      windDirection: 45,
      pressureMsl: 1018,
      cloudCover: 25,
      humidity: 65,
      dewPoint: Number((markerTempC - 4.0).toFixed(1)),
      uvIndex: 2,
      visibilityKm: 15,
      weatherCode: 1,
      condition: "Az Bulutlu",
      precipPhase: "none" as const,
      cape: 20
    };
  });

  return {
    location: { ...loc },
    source: "hybrid-nwp-verified",
    fetchedAt: nowIso,
    timezone: "Europe/Istanbul",
    utcOffsetSeconds,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: nowIso,
      cachedAtMs: nowMs,
      ageSeconds: 0,
      modelsRespondedCount: 8
    },
    current: {
      temperature: markerTempC,
      apparentTemperature: markerTempC - 1,
      humidity: 65,
      dewPoint: markerTempC - 4,
      windSpeed: 10,
      windGusts: 16,
      windDirection: 45,
      windCompass: "KD",
      beaufort: 2,
      pressureMsl: 1018,
      pressureTrend: "sabit",
      pressureTrendDetail: "Sabit",
      cloudCover: 25,
      visibilityKm: 15,
      uvIndex: 2,
      uvLabel: "Düşük",
      precipitation: 0,
      rain: 0,
      snowfall: 0,
      weatherCode: 1,
      condition: "Az Bulutlu",
      isDay: true,
      precipPhase: "none"
    } as unknown as WeatherBundle["current"],
    airQuality: {
      europeanAqi: 22,
      categoryIndex: 1,
      label: "İyi",
      dominantPollutant: "PM2.5",
      dominantValueText: "7 µg/m³",
      pm25: 7,
      pm10: 14,
      ozone: 40,
      no2: 9,
      so2: 2,
      dust: 3
    },
    hourly: hourly as unknown as WeatherBundle["hourly"],
    daily: [
      {
        date: hourly[0].time.slice(0, 10),
        dayLabel: "Bugün",
        weatherCode: 1,
        condition: "Az Bulutlu",
        tempMax: markerTempC + 3,
        tempMin: markerTempC - 3,
        precipitationSum: 0,
        precipitationProbabilityMax: 10,
        windSpeedMax: 18,
        uvIndexMax: 3,
        sunrise: "07:45",
        sunset: "17:40"
      }
    ] as unknown as WeatherBundle["daily"],
    sounding: [],
    hourlySoundings: [],
    nativeConvective: {
      capeJkg: 20,
      liftedIndexC: 3,
      cinJkg: -10,
      freezingLevelM: 2200
    } as unknown as WeatherBundle["nativeConvective"],
    hybrid: {
      activeModels: ["ECMWF IFS", "ICON", "GFS", "AROME"],
      confidencePct: 90,
      tempSpreadC: 0.7,
      pressureSpreadHpa: 0.6,
      currentBreakdown: {} as WeatherBundle["hybrid"]["currentBreakdown"],
      verification: {
        mode: "wmo-prior",
        station: null,
        matchedHours: 24,
        winners: {
          temperature: "ecmwfIfs",
          pressure: "ecmwfIfs",
          wind: "icon"
        },
        rows: []
      },
      attributions: [],
      engineMeta: {
        activeRegime: `REGIME_${loc.id}`,
        activeRegimeLabel: `Rejim ${loc.name}`,
        verticalMechanism: "hydrostatic",
        froudeNumber: 0.8,
        stabilityPct: 92,
        stabilityGrade: "LOCKED",
        meanRunLockCount: 4,
        blockedFlipFlops: 0,
        spinUpVetoes: 0,
        stabilityBadgeLabel: "KİLİTLİ",
        radarSummaryCode: "DRY",
        nextRainOnsetMin: null,
        rainCessationMin: null,
        bursaTier1Online: 0,
        ltbrIsolated: true,
        provinceCode: loc.provinceCode
      }
    }
  };
}

function buildSyntheticClientModelsBundle(
  loc: GeoLocation,
  nowMs: number,
  markerTempC: number
): MultiModelBundle {
  const nowIso = new Date(nowMs).toISOString();
  const baseFloorMs = Math.floor(nowMs / 3600_000) * 3600_000;
  const zeroRecord = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, 0])
  ) as Record<CoreModelKey, number>;
  const min850 = Object.fromEntries(
    CORE_MODEL_KEYS.map((k) => [k, markerTempC - 8])
  ) as Record<CoreModelKey, number | null>;

  const temp2m = Array.from({ length: 24 }, (_, h) => {
    const iso = new Date(baseFloorMs + h * 3600_000).toISOString().slice(0, 16);
    return {
      time: iso,
      hourLabel: `${String(h).padStart(2, "0")}:00`,
      dayLabel: "Bugün",
      ecmwfIfs: markerTempC,
      ecmwfAifs: markerTempC,
      icon: markerTempC,
      ukmo: markerTempC,
      gfs: markerTempC,
      meteofrance: markerTempC,
      gem: markerTempC,
      jma: markerTempC
    };
  });

  return {
    fetchedAt: nowIso,
    lat: loc.lat,
    lon: loc.lon,
    id: loc.id,
    district: loc.district,
    elevation: loc.elevation,
    name: loc.name,
    admin1: loc.admin1,
    provinceCode: loc.provinceCode,
    country: loc.country,
    timezone: "Europe/Istanbul",
    utcOffsetSeconds: 10800,
    freshness: {
      status: "live",
      sourceTier: "live",
      fetchedAt: nowIso,
      cachedAtMs: nowMs,
      ageSeconds: 0,
      modelsRespondedCount: 8
    },
    temp2m,
    temp850: temp2m,
    precip: temp2m.map((p) => ({
      ...p,
      ecmwfIfs: 0,
      ecmwfAifs: 0,
      icon: 0,
      ukmo: 0,
      gfs: 0,
      meteofrance: 0,
      gem: 0,
      jma: 0
    })),
    wind10m: temp2m,
    summary: {
      precip72h: { ...zeroRecord },
      precip168h: { ...zeroRecord },
      precip360h: { ...zeroRecord },
      maxSpreadTemp2m: 0.4,
      min850hPa: min850
    }
  };
}

function buildHourlyIsoSeries(
  startUtcMs: number,
  count: number,
  offsetHours: number
): string[] {
  const out: string[] = new Array(count);
  for (let h = 0; h < count; h++) {
    const d = new Date(startUtcMs + (h + offsetHours) * 3600_000);
    out[h] = d.toISOString().slice(0, 16);
  }
  return out;
}

/**
 * Koordinat ve rakıma duyarlı gerçekçi fiziksel atmosfer + MGM + GLO-90 DEM ağ simülatörü.
 * Eşzamanlı `Promise.all` yarışlarını tetiklemek için çok-adımlı mikro-görev (microtask) sırası karıştırması uygular.
 */
function createConcurrentFuzzerFetch(nowUtcMs: number) {
  const baseFloorUtcMs = Math.floor(nowUtcMs / 3600_000) * 3600_000;
  const nowIso = new Date(nowUtcMs).toISOString();
  let callCounter = 0;

  const computeSeaLevelRefTempC = (lat: number, lon: number): number => {
    const latTerm = 18.5 - (lat - 36.5) * 1.15;
    const lonTerm = -(lon - 27.5) * 0.14;
    return Number((latTerm + lonTerm).toFixed(2));
  };

  const resolveElevationForCoord = (
    lat: number,
    lon: number,
    explicitElevParam: string | null
  ): number => {
    if (explicitElevParam !== null && explicitElevParam.trim() !== "") {
      const parsed = Number(explicitElevParam);
      if (Number.isFinite(parsed)) return Math.round(parsed);
    }
    const nearest = findNearestTrCatalogEntry(lat, lon, { maxDistKm: 4.5 });
    if (nearest) {
      if (nearest.id === "tr-38-erciyes-zirve") return 2215;
      return nearest.elevationM;
    }
    return 100;
  };

  return vi.fn(async (input: string | URL | Request) => {
    const seq = ++callCounter;
    // Asenkron tamamlanma sırasını karıştır (out-of-order Promise microtask interleaving)
    const hops = seq % 5;
    for (let h = 0; h < hops; h++) {
      await Promise.resolve();
    }

    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);

    // 1. RainViewer radar
    if (parsed.hostname.includes("rainviewer.com")) {
      return new Response(
        JSON.stringify({
          host: "https://tilecache.rainviewer.com",
          generated: Math.floor(nowUtcMs / 1000),
          radar: { past: [], nowcast: [] }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 2. Open-Meteo Marine SST
    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      const lat = Number(parsed.searchParams.get("latitude") ?? 40.4);
      const sst = lat < 38.0 ? 19.2 : lat > 40.8 ? 15.1 : 14.2;
      const mTimes = buildHourlyIsoSeries(baseFloorUtcMs, 48, 0);
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: sst },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => sst)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 3. Open-Meteo Geocoding (çevrimdışı/boş dönerek 1.102 ulusal kataloğun otoritesini kanıtlar)
    if (parsed.hostname.includes("geocoding-api.open-meteo.com")) {
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 4. BigDataCloud Reverse Geocode
    if (parsed.hostname.includes("bigdatacloud.net")) {
      const lat = Number(parsed.searchParams.get("latitude") ?? 40);
      const lon = Number(parsed.searchParams.get("longitude") ?? 29);
      const nearest = findNearestTrCatalogEntry(lat, lon, { maxDistKm: 35 });
      return new Response(
        JSON.stringify({
          city: nearest?.name ?? "Merkez",
          locality: nearest?.name ?? "Merkez",
          principalSubdivision: nearest?.provinceName ?? "Türkiye",
          countryName: "Türkiye",
          countryCode: "TR"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 5. AviationWeather METAR
    if (parsed.hostname.includes("aviationweather.gov")) {
      const idsParam = (parsed.searchParams.get("ids") ?? "").toUpperCase();
      const metarCatalog = [
        { icaoId: "LTBR", name: "Bursa Yenisehir", lat: 40.255, lon: 29.563, elev: 233, reportTime: nowIso, temp: 12.1, dewp: 6.4, wdir: 45, wspd: 9, altim: 1018.8, rawOb: "LTBR 291000Z 04509KT 9999 FEW035 12/06 Q1019" },
        { icaoId: "LTFJ", name: "Istanbul Sabiha Gokcen", lat: 40.898, lon: 29.309, elev: 95, reportTime: nowIso, temp: 13.0, dewp: 8.0, wdir: 35, wspd: 12, altim: 1018.4, rawOb: "LTFJ 291000Z 03512KT 9999 SCT030 13/08 Q1018" },
        { icaoId: "LTBA", name: "Istanbul Ataturk", lat: 40.976, lon: 28.814, elev: 49, reportTime: nowIso, temp: 13.4, dewp: 8.3, wdir: 30, wspd: 13, altim: 1018.5, rawOb: "LTBA 291000Z 03013KT 9999 SCT030 13/08 Q1019" },
        { icaoId: "LTBQ", name: "Kocaeli Cengiz Topel", lat: 40.735, lon: 30.083, elev: 55, reportTime: nowIso, temp: 12.6, dewp: 7.5, wdir: 40, wspd: 10, altim: 1018.7, rawOb: "LTBQ 291000Z 04010KT 9999 SCT035 13/08 Q1019" },
        { icaoId: "LTAF", name: "Adana Sakirpasa", lat: 36.982, lon: 35.28, elev: 20, reportTime: nowIso, temp: 17.2, dewp: 10.5, wdir: 190, wspd: 8, altim: 1016.5, rawOb: "LTAF 291000Z 19008KT 9999 FEW040 17/11 Q1017" },
        { icaoId: "LTAU", name: "Kayseri Erkilet", lat: 38.77, lon: 35.495, elev: 1053, reportTime: nowIso, temp: 7.6, dewp: 1.2, wdir: 20, wspd: 10, altim: 1020.2, rawOb: "LTAU 291000Z 02010KT 9999 SCT035 08/01 Q1020" },
        { icaoId: "LTFO", name: "Rize Artvin", lat: 41.169, lon: 40.829, elev: 5, reportTime: nowIso, temp: 12.2, dewp: 9.8, wdir: 315, wspd: 14, altim: 1017.4, wxString: "RA", rawOb: "LTFO 291000Z 31514KT 7000 RA BKN022 12/10 Q1017" },
        { icaoId: "LTFE", name: "Milas Bodrum", lat: 37.25, lon: 27.664, elev: 6, reportTime: nowIso, temp: 17.8, dewp: 11.2, wdir: 290, wspd: 11, altim: 1016.9, rawOb: "LTFE 291000Z 29011KT CAVOK 18/11 Q1017" },
        { icaoId: "LTAC", name: "Ankara Esenboga", lat: 40.128, lon: 32.995, elev: 953, reportTime: nowIso, temp: 7.4, dewp: 1.5, wdir: 30, wspd: 9, altim: 1020.5, rawOb: "LTAC 291000Z 03009KT 9999 SCT040 07/02 Q1021" }
      ];
      const reqSet = new Set(
        idsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
      return new Response(
        JSON.stringify(metarCatalog.filter((r) => reqSet.has(r.icaoId))),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 6. MGM Resmi Servis Simülasyonu
    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;
      if (pName.endsWith("/sondurumlar/kar")) {
        return new Response(
          JSON.stringify([
            { istNo: 18149, istAd: "Erciyes Kayak Merkezi", il: "Kayseri", ilce: "Melikgazi", enlem: 38.5428, boylam: 35.5244, karYukseklik: 48, veriZamani: nowIso },
            { istNo: 17713, istAd: "Ayder Yaylası", il: "Rize", ilce: "Çamlıhemşin", enlem: 40.9518, boylam: 41.1103, karYukseklik: 26, veriZamani: nowIso },
            { istNo: 17676, istAd: "Uludağ Zirve", il: "Bursa", ilce: "Osmangazi", enlem: 40.1069, boylam: 29.1292, karYukseklik: 42, veriZamani: nowIso }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (pName.endsWith("/sondurumlar/denizler")) {
        return new Response(
          JSON.stringify([
            { istNo: 17040, istAd: "Rize Liman", il: "Rize", ilce: "Merkez", enlem: 41.04, boylam: 40.5, denizSicaklik: 15.2, veriZamani: nowIso },
            { istNo: 17290, istAd: "Bodrum Fener", il: "Muğla", ilce: "Bodrum", enlem: 37.03, boylam: 27.44, denizSicaklik: 19.4, veriZamani: nowIso },
            { istNo: 17119, istAd: "Yalova İskele", il: "Yalova", ilce: "Merkez", enlem: 40.66, boylam: 29.28, denizSicaklik: 14.1, veriZamani: nowIso }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilQuery = (parsed.searchParams.get("il") ?? "").toLocaleLowerCase("tr-TR");
        const matchedRows = TR_NATIONAL_CATALOG.filter(
          (e) =>
            e.provinceName.toLocaleLowerCase("tr-TR") === ilQuery &&
            e.mgmMerkezId !== undefined &&
            e.mgmSondurumIstNo !== undefined
        ).map((e) => ({
          merkezId: e.mgmMerkezId,
          ilPlaka: e.plateNumber,
          il: e.provinceName,
          ilce: e.kind === "province_center" ? "Merkez" : e.name,
          enlem: e.lat,
          boylam: e.lon,
          yukseklik: e.elevationM,
          sondurumIstNo: e.mgmSondurumIstNo,
          saatlikTahminIstNo: e.mgmSaatlikIstNo ?? 0,
          gunlukTahminIstNo: e.mgmGunlukIstNo ?? e.mgmMerkezId
        }));
        return new Response(JSON.stringify(matchedRows), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (pName.endsWith("/sondurumlar")) {
        const istNo = Number(
          parsed.searchParams.get("istno") ??
            parsed.searchParams.get("istNo") ??
            parsed.searchParams.get("merkezid") ??
            0
        );
        const catMatch = TR_NATIONAL_CATALOG.find(
          (e) => e.mgmSondurumIstNo === istNo || e.mgmMerkezId === istNo
        );
        if (!catMatch) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        const slTemp = computeSeaLevelRefTempC(catMatch.lat, catMatch.lon);
        const stTemp = Number((slTemp - (catMatch.elevationM / 1000) * 6.5).toFixed(1));
        const isWetEastBlackSea = catMatch.provinceCode === "TR-53";
        return new Response(
          JSON.stringify([
            {
              istNo,
              sicaklik: stTemp,
              nem: isWetEastBlackSea ? 86 : 68,
              aktuelBasinc: Number((1018 - catMatch.elevationM * 0.11).toFixed(1)),
              denizeIndirgenmisBasinc: 1018.5,
              ruzgarHiz: 12,
              ruzgarYon: isWetEastBlackSea ? 320 : 40,
              ...(catMatch.elevationM >= 1300 ? { karYukseklik: 28 } : {}),
              yagis1Saat: isWetEastBlackSea ? 1.8 : 0,
              yagis00Now: isWetEastBlackSea ? 4.2 : 0,
              hadiseKodu: isWetEastBlackSea
                ? stTemp <= 1.5
                  ? "K"
                  : "Y"
                : "PB",
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (pName.endsWith("/tahminler/saatlik")) {
        const istNo = Number(
          parsed.searchParams.get("istno") ?? parsed.searchParams.get("istNo") ?? 0
        );
        const catMatch = TR_NATIONAL_CATALOG.find(
          (e) => e.mgmSaatlikIstNo === istNo || e.mgmSondurumIstNo === istNo
        );
        const baseT = catMatch
          ? Number(
              (
                computeSeaLevelRefTempC(catMatch.lat, catMatch.lon) -
                (catMatch.elevationM / 1000) * 6.5
              ).toFixed(1)
            )
          : 12.0;
        const tahmin = Array.from({ length: 12 }, (_, idx) => ({
          tarih: new Date(baseFloorUtcMs + idx * 3 * 3600_000).toISOString(),
          sicaklik: Number((baseT + Math.sin(idx / 4) * 1.5).toFixed(1)),
          hissedilenSicaklik: Number((baseT - 1.0).toFixed(1)),
          nem: 70,
          ruzgarYon: 40,
          ruzgarHizi: 11,
          maksimumRuzgarHizi: 19,
          hadise: "PB"
        }));
        return new Response(JSON.stringify([{ merkezId: istNo, tahmin }]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (pName.endsWith("/tahminler/gunluk")) {
        return new Response(JSON.stringify([{}]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 7. Air Quality API
    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 22,
            pm2_5: 7.4,
            pm10: 14.2,
            ozone: 44,
            nitrogen_dioxide: 10.1,
            sulphur_dioxide: 1.8,
            dust: 3.5
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 8. Seasonal API
    if (parsed.hostname.includes("seasonal-api.open-meteo.com")) {
      const dates = Array.from({ length: 34 }, (_, d) =>
        new Date(baseFloorUtcMs + d * 86400_000).toISOString().slice(0, 10)
      );
      const daily: Record<string, unknown> = { time: dates };
      for (let m = 1; m <= 6; m++) {
        daily[`temperature_2m_max_member0${m}`] = dates.map(() => 14 + m * 0.2);
        daily[`temperature_2m_min_member0${m}`] = dates.map(() => 5 + m * 0.2);
        daily[`precipitation_sum_member0${m}`] = dates.map(() => 0.3);
      }
      return new Response(JSON.stringify({ daily }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 9. Ensemble API
    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const lat = Number(parsed.searchParams.get("latitude") ?? 40);
      const lon = Number(parsed.searchParams.get("longitude") ?? 29);
      const elev = resolveElevationForCoord(
        lat,
        lon,
        parsed.searchParams.get("elevation")
      );
      const baseTemp = Number(
        (computeSeaLevelRefTempC(lat, lon) - (elev / 1000) * 6.5).toFixed(2)
      );
      const isWet = lon > 40.3 && lat > 40.8;
      const isHighAlpine = elev >= 1800;
      const eTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 0);
      const hourly: Record<string, unknown> = { time: eTimes };
      for (let m = 1; m <= 20; m++) {
        const tag = String(m).padStart(2, "0");
        hourly[`temperature_2m_ecmwf_ifs025_member${tag}`] = eTimes.map((_, h) =>
          Number((baseTemp + Math.sin(h / 4) * 1.8 + (m - 10) * 0.06).toFixed(2))
        );
        hourly[`precipitation_ecmwf_ifs025_member${tag}`] = eTimes.map(() =>
          isWet || isHighAlpine ? 0.9 : 0.0
        );
        hourly[`wind_gusts_10m_ecmwf_ifs025_member${tag}`] = eTimes.map(() =>
          isHighAlpine ? 36 : 20
        );
        hourly[`cape_ecmwf_ifs025_member${tag}`] = eTimes.map(() => 35);
      }
      return new Response(JSON.stringify({ hourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 10. Previous Runs API
    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      return new Response(JSON.stringify({ hourly: { time: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 11. GLO-90 DEM Elevation Endpoint (`api.open-meteo.com/v1/elevation`)
    if (parsed.pathname.includes("/elevation")) {
      const lat = Number(parsed.searchParams.get("latitude") ?? 40);
      const lon = Number(parsed.searchParams.get("longitude") ?? 29);
      const demM = resolveElevationForCoord(lat, lon, null);
      return new Response(JSON.stringify({ elevation: [demM] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 12. Batched 9-Point Stencil (`latitude=a,b,c...`)
    const latParam = parsed.searchParams.get("latitude") ?? "40";
    const lonParam = parsed.searchParams.get("longitude") ?? "29";
    if (latParam.includes(",")) {
      const lats = latParam.split(",").map(Number);
      const lons = lonParam.split(",").map(Number);
      const elevs = (parsed.searchParams.get("elevation") ?? "")
        .split(",")
        .map((x) => Number(x));
      const gmtTimes = buildHourlyIsoSeries(baseFloorUtcMs, 192, 0);
      const batchArr = lats.map((lt, idx) => {
        const ln = lons[idx] ?? 29;
        const el = Number.isFinite(elevs[idx]) ? elevs[idx] : 100;
        const tBase = Number(
          (computeSeaLevelRefTempC(lt, ln) - (el / 1000) * 6.5).toFixed(2)
        );
        return {
          elevation: el,
          current: { wind_speed_10m: 12, wind_direction_10m: 40 },
          hourly: {
            time: gmtTimes,
            temperature_2m: gmtTimes.map(() => tBase),
            precipitation: gmtTimes.map(() => 0),
            relative_humidity_850hPa: gmtTimes.map(() => 70)
          }
        };
      });
      return new Response(JSON.stringify(batchArr), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 13. Open-Meteo Forecast & 10-Model Hybrid (`api.open-meteo.com/v1/forecast`)
    const lat = Number(latParam);
    const lon = Number(lonParam);
    const elev = resolveElevationForCoord(
      lat,
      lon,
      parsed.searchParams.get("elevation")
    );
    const slRefC = computeSeaLevelRefTempC(lat, lon);
    const baseTempC = Number((slRefC - (elev / 1000) * 6.5).toFixed(2));
    const isEastBlackSea = lon > 40.3 && lat > 40.8;
    const isAlpineSnow = elev >= 1800 || (isEastBlackSea && elev >= 1200);
    const precipMm = isEastBlackSea ? 1.4 : isAlpineSnow ? 0.9 : 0.0;
    const snowCm = isAlpineSnow && baseTempC <= 2.0 ? 0.85 : 0.0;
    const wxCode = snowCm > 0 ? 73 : precipMm > 0 ? 61 : 1;
    const modelsParam = parsed.searchParams.get("models");

    if (modelsParam) {
      const pastDays = Number(parsed.searchParams.get("past_days") ?? 0);
      const totalH = (pastDays + 16) * 24;
      const startMs = baseFloorUtcMs - pastDays * 86400_000;
      const uTimes = buildHourlyIsoSeries(startMs, totalH, 0);
      const hourly: Record<string, unknown> = { time: uTimes };
      const apiModels = [
        CORE_MODEL_META.ecmwfIfs.apiModel,
        CORE_MODEL_META.ecmwfAifs.apiModel,
        CORE_MODEL_META.icon.apiModel,
        CORE_MODEL_META.ukmo.apiModel,
        CORE_MODEL_META.meteofrance.apiModel,
        CORE_MODEL_META.gfs.apiModel,
        CORE_MODEL_META.gem.apiModel,
        CORE_MODEL_META.jma.apiModel,
        "ecmwf_ifs025",
        "icon_global"
      ];
      const t850Val = Number((slRefC - 1.49 * 6.5).toFixed(2));
      const t700Val = Number((slRefC - 3.02 * 6.5).toFixed(2));
      const t500Val = Number((slRefC - 5.58 * 6.5).toFixed(2));

      for (const mKey of apiModels) {
        hourly[`temperature_2m_${mKey}`] = uTimes.map((_, h) =>
          Number((baseTempC + Math.sin(h / 4) * 1.6).toFixed(2))
        );
        hourly[`dew_point_2m_${mKey}`] = uTimes.map((_, h) =>
          Number((baseTempC - 3.2 + Math.sin(h / 4) * 1.2).toFixed(2))
        );
        hourly[`precipitation_${mKey}`] = uTimes.map(() => precipMm);
        hourly[`snowfall_${mKey}`] = uTimes.map(() => snowCm);
        hourly[`weather_code_${mKey}`] = uTimes.map(() => wxCode);
        hourly[`wind_speed_10m_${mKey}`] = uTimes.map(() =>
          isAlpineSnow ? 24 : 13
        );
        hourly[`wind_gusts_10m_${mKey}`] = uTimes.map(() =>
          isAlpineSnow ? 38 : 21
        );
        hourly[`wind_direction_10m_${mKey}`] = uTimes.map(() =>
          isEastBlackSea ? 320 : 40
        );
        hourly[`pressure_msl_${mKey}`] = uTimes.map(() => 1018.5);
        hourly[`cloud_cover_${mKey}`] = uTimes.map(() =>
          precipMm > 0 ? 92 : 28
        );
        hourly[`shortwave_radiation_${mKey}`] = uTimes.map((_, h) =>
          h % 24 >= 8 && h % 24 <= 16 ? 240 : 0
        );
        hourly[`temperature_850hPa_${mKey}`] = uTimes.map(() => t850Val);
        hourly[`temperature_700hPa_${mKey}`] = uTimes.map(() => t700Val);
        hourly[`temperature_500hPa_${mKey}`] = uTimes.map(() => t500Val);
        hourly[`geopotential_height_850hPa_${mKey}`] = uTimes.map(() => 1490);
        hourly[`geopotential_height_500hPa_${mKey}`] = uTimes.map(() => 5580);
        hourly[`wind_speed_850hPa_${mKey}`] = uTimes.map(() => 26);
        hourly[`wind_direction_850hPa_${mKey}`] = uTimes.map(() =>
          isEastBlackSea ? 320 : 40
        );
        hourly[`relative_humidity_850hPa_${mKey}`] = uTimes.map(() =>
          precipMm > 0 ? 90 : 62
        );
        hourly[`relative_humidity_700hPa_${mKey}`] = uTimes.map(() =>
          precipMm > 0 ? 84 : 50
        );
        hourly[`cape_${mKey}`] = uTimes.map(() => 35);
        hourly[`lifted_index_${mKey}`] = uTimes.map(() => 2.4);
      }

      const isGmt = parsed.searchParams.get("timezone") === "GMT";
      return new Response(
        JSON.stringify({
          elevation: elev,
          timezone: isGmt ? "GMT" : "Europe/Istanbul",
          utc_offset_seconds: isGmt ? 0 : 10800,
          current: {
            time: uTimes[pastDays * 24],
            temperature_2m: baseTempC
          },
          hourly
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const utcOffsetSec = 10800;
    const localTimes = buildHourlyIsoSeries(
      baseFloorUtcMs,
      384,
      utcOffsetSec / 3600
    );
    const dailyDates = Array.from({ length: 16 }, (_, d) =>
      new Date(baseFloorUtcMs + utcOffsetSec * 1000 + d * 86400_000)
        .toISOString()
        .slice(0, 10)
    );
    const min15Times = Array.from({ length: 24 }, (_, q) =>
      new Date(baseFloorUtcMs + utcOffsetSec * 1000 + q * 900_000)
        .toISOString()
        .slice(0, 16)
    );

    const pLevels = [
      1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 400, 300
    ];
    const stdGph: Record<number, number> = {
      1000: 110,
      975: 320,
      950: 540,
      925: 770,
      900: 990,
      850: 1490,
      800: 1980,
      750: 2500,
      700: 3020,
      650: 3600,
      600: 4210,
      550: 4870,
      500: 5580,
      400: 7220,
      300: 9180
    };

    const freezingLevelM = Math.max(
      0,
      Math.round((slRefC / 6.5) * 1000)
    );

    const hourlyPayload: Record<string, unknown> = {
      time: localTimes,
      temperature_2m: localTimes.map((_, h) =>
        Number((baseTempC + Math.sin(h / 4) * 1.6).toFixed(2))
      ),
      apparent_temperature: localTimes.map((_, h) =>
        Number((baseTempC - 1.4 + Math.sin(h / 4) * 1.6).toFixed(2))
      ),
      relative_humidity_2m: localTimes.map(() => (precipMm > 0 ? 88 : 68)),
      dew_point_2m: localTimes.map(() => Number((baseTempC - 3.2).toFixed(2))),
      pressure_msl: localTimes.map(() => 1018.5),
      cloud_cover: localTimes.map(() => (precipMm > 0 ? 92 : 28)),
      shortwave_radiation: localTimes.map((_, h) =>
        h % 24 >= 8 && h % 24 <= 16 ? 245 : 0
      ),
      visibility: localTimes.map(() => (snowCm > 0 ? 4500 : 16000)),
      uv_index: localTimes.map((_, h) => (h % 24 >= 10 && h % 24 <= 14 ? 3 : 0)),
      wind_speed_10m: localTimes.map(() => (isAlpineSnow ? 24 : 13)),
      wind_gusts_10m: localTimes.map(() => (isAlpineSnow ? 38 : 21)),
      wind_direction_10m: localTimes.map(() => (isEastBlackSea ? 320 : 40)),
      precipitation: localTimes.map(() => precipMm),
      precipitation_probability: localTimes.map(() =>
        precipMm > 0 ? 85 : 10
      ),
      rain: localTimes.map(() => (snowCm > 0 ? 0 : precipMm)),
      snowfall: localTimes.map(() => snowCm),
      weather_code: localTimes.map(() => wxCode),
      cape: localTimes.map(() => 35),
      lifted_index: localTimes.map(() => 2.4),
      convective_inhibition: localTimes.map(() => -12),
      freezing_level_height: localTimes.map(() => freezingLevelM)
    };

    for (const hpa of pLevels) {
      const z = stdGph[hpa] ?? 1500;
      const tLvl = Number((slRefC - (z / 1000) * 6.5).toFixed(1));
      hourlyPayload[`temperature_${hpa}hPa`] = localTimes.map(() => tLvl);
      hourlyPayload[`relative_humidity_${hpa}hPa`] = localTimes.map(() =>
        precipMm > 0 ? 85 : 62
      );
      hourlyPayload[`wind_speed_${hpa}hPa`] = localTimes.map(() => 26);
      hourlyPayload[`wind_direction_${hpa}hPa`] = localTimes.map(() =>
        isEastBlackSea ? 320 : 40
      );
      hourlyPayload[`geopotential_height_${hpa}hPa`] = localTimes.map(() => z);
    }

    return new Response(
      JSON.stringify({
        elevation: elev,
        timezone: "Europe/Istanbul",
        utc_offset_seconds: utcOffsetSec,
        current: {
          time: localTimes[0],
          temperature_2m: baseTempC,
          apparent_temperature: Number((baseTempC - 1.4).toFixed(2)),
          relative_humidity_2m: precipMm > 0 ? 88 : 68,
          dew_point_2m: Number((baseTempC - 3.2).toFixed(2)),
          pressure_msl: 1018.5,
          cloud_cover: precipMm > 0 ? 92 : 28,
          wind_speed_10m: isAlpineSnow ? 24 : 13,
          wind_gusts_10m: isAlpineSnow ? 38 : 21,
          wind_direction_10m: isEastBlackSea ? 320 : 40,
          precipitation: precipMm,
          rain: snowCm > 0 ? 0 : precipMm,
          snowfall: snowCm,
          weather_code: wxCode,
          is_day: 1
        },
        minutely_15: {
          time: min15Times,
          temperature_2m: min15Times.map(() => baseTempC),
          precipitation: min15Times.map(() => Number((precipMm / 4).toFixed(2))),
          rain: min15Times.map(() =>
            snowCm > 0 ? 0 : Number((precipMm / 4).toFixed(2))
          ),
          snowfall: min15Times.map(() => Number((snowCm / 4).toFixed(2))),
          weather_code: min15Times.map(() => wxCode),
          wind_gusts_10m: min15Times.map(() => (isAlpineSnow ? 38 : 21)),
          lightning_potential: min15Times.map(() => 0),
          cape: min15Times.map(() => 35)
        },
        hourly: hourlyPayload,
        daily: {
          time: dailyDates,
          weather_code: dailyDates.map(() => wxCode),
          temperature_2m_max: dailyDates.map(() => Number((baseTempC + 3).toFixed(1))),
          temperature_2m_min: dailyDates.map(() => Number((baseTempC - 3).toFixed(1))),
          precipitation_sum: dailyDates.map(() =>
            precipMm > 0 ? Number((precipMm * 12).toFixed(1)) : 0
          ),
          precipitation_probability_max: dailyDates.map(() =>
            precipMm > 0 ? 85 : 10
          ),
          wind_speed_10m_max: dailyDates.map(() => (isAlpineSnow ? 34 : 20)),
          uv_index_max: dailyDates.map(() => 3),
          sunrise: dailyDates.map((d) => `${d}T07:50`),
          sunset: dailyDates.map((d) => `${d}T17:35`)
        }
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

describe("RED-02 (Dalga 6A) — 1.102 Ulusal Katalog Tam L1–L4 Çarpışmasızlık & Eşzamanlı İl/İlçe/Uçurum API Sızıntı Fuzzing Süiti", () => {
  let tmpVaultDir: string;

  beforeEach(() => {
    tmpVaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-red02-fuzzer-"));
    process.env.ATMOS_DATA_DIR = tmpVaultDir;
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    resetGeocodeCacheForTests();
    resetReverseGeocodeCacheForTests();
    clearClientForecastSessionForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    resetGeocodeCacheForTests();
    resetReverseGeocodeCacheForTests();
    clearClientForecastSessionForTests();
    delete process.env.ATMOS_DATA_DIR;
    fs.rmSync(tmpVaultDir, { recursive: true, force: true });
  });

  it(
    "1.1 [1.102 / 1.102 Tam Katalog L1–L4 Anahtar Tekilliği]: 81 il merkezi + 973 ilçe + 48 zirvenin tamamında L1 Sunucu, L1/L2 İstemci, L3 Disk ve L4 Ledger anahtarları %0.00 çarpışmayla üretilir",
    () => {
      expect(TR_NATIONAL_CATALOG.length).toBe(1102);

      const centers = TR_NATIONAL_CATALOG.filter(
        (e) => e.kind === "province_center"
      );
      const districts = TR_NATIONAL_CATALOG.filter((e) => e.kind === "district");
      const summits = TR_NATIONAL_CATALOG.filter((e) => e.kind === "summit_ski");

      expect(centers.length).toBe(81);
      expect(districts.length).toBe(973);
      expect(summits.length).toBe(48);
      expect(centers.length + districts.length + summits.length).toBe(1102);

      // 81 plakanın tamamı eksiksiz temsil edilmeli
      const centerProvinces = new Set(centers.map((c) => c.provinceCode));
      expect(centerProvinces.size).toBe(81);
      for (const plate of TR_PLATE_NUMBERS) {
        expect(centerProvinces.has(`TR-${plate}` as TrProvinceCode)).toBe(true);
      }

      const uniqueCatalogIds = new Set<string>();
      const l1StrictKeysWithDistrict = new Set<string>();
      const l1StrictKeysBare = new Set<string>();
      const l1CompositeKeys = new Set<string>();
      const l2ClientKeys = new Set<string>();
      const l3SnapshotKeys = new Set<string>();
      const l4LedgerKeys = new Set<string>();

      const serverVault = new BoundedSingleflightCache<{
        id: string;
        provinceCode: TrProvinceCode;
        elevationM: number;
      }>({
        maxEntriesPerProvince: 64,
        bursaMaxEntries: 128
      });

      let bursaDistrictLedgerCount = 0;

      for (const entry of TR_NATIONAL_CATALOG) {
        expect(uniqueCatalogIds.has(entry.id)).toBe(false);
        uniqueCatalogIds.add(entry.id);

        const districtLabel =
          entry.kind !== "province_center" ? entry.name : undefined;

        // L1 Sunucu Anahtarları (`makeStrictProvinceCacheKey` + `buildStrictLocationNamespacedKey`)
        const l1WithDist = makeStrictProvinceCacheKey({
          provinceCode: entry.provinceCode,
          locationId: entry.id,
          district: districtLabel,
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        const l1Bare = makeStrictProvinceCacheKey({
          provinceCode: entry.provinceCode,
          locationId: entry.id,
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        const l1Composite = buildStrictLocationNamespacedKey({
          provinceCode: entry.provinceCode,
          id: entry.id,
          district: districtLabel,
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });

        expect(parseProvinceFromCacheKey(l1WithDist)).toBe(entry.provinceCode);
        expect(parseProvinceFromCacheKey(l1Bare)).toBe(entry.provinceCode);
        expect(parseProvinceFromCacheKey(l1Composite)).toBe(entry.provinceCode);
        expect(l1StrictKeysWithDistrict.has(l1WithDist)).toBe(false);
        expect(l1StrictKeysBare.has(l1Bare)).toBe(false);
        expect(l1CompositeKeys.has(l1Composite)).toBe(false);

        l1StrictKeysWithDistrict.add(l1WithDist);
        l1StrictKeysBare.add(l1Bare);
        l1CompositeKeys.add(l1Composite);

        serverVault.set(entry.provinceCode, l1WithDist, {
          id: entry.id,
          provinceCode: entry.provinceCode,
          elevationM: entry.elevationM
        });

        // L1/L2 İstemci Anahtarı (`buildIsolatedClientCacheKey`)
        const clientLoc = catalogEntryToClientLocation(entry);
        const clientKey = buildIsolatedClientCacheKey(clientLoc);
        expect(clientKey.startsWith(`${entry.provinceCode}:`)).toBe(true);
        expect(l2ClientKeys.has(clientKey)).toBe(false);
        l2ClientKeys.add(clientKey);

        // L3 Disk Snapshot Anahtarı & Parça (Shard) İzolasyonu
        const l3SubKey = buildLocationCacheSubKey({
          id: entry.id,
          district: districtLabel,
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM,
          unit: "C"
        });
        const l3Key = buildNamespacedCacheKey(entry.provinceCode, l3SubKey);
        expect(l3SnapshotKeys.has(l3Key)).toBe(false);
        l3SnapshotKeys.add(l3Key);

        const shardPath = resolveSnapshotVaultShardPath(entry.provinceCode);
        if (entry.provinceCode === "TR-16") {
          expect(shardPath).toContain(path.join("bursa-tr16", "snapshots.json"));
        } else {
          expect(shardPath).toContain(
            path.join("provinces", entry.provinceCode, "snapshots.json")
          );
          expect(shardPath).not.toContain("bursa-tr16");
        }

        // L4 State Ledger Anahtarı (`makeLedgerLocationKey`)
        const l4Key = makeLedgerLocationKey(entry.lat, entry.lon, {
          provinceCode: entry.provinceCode,
          id: entry.id,
          district: districtLabel,
          elevationM: entry.elevationM
        });
        expect(l4LedgerKeys.has(l4Key)).toBe(false);
        l4LedgerKeys.add(l4Key);

        if (entry.id === "bursa-tr") {
          expect(isBursaDistrictLedgerKey(l4Key)).toBe(false);
          expect(l4Key).toBe("TR-16:bursa-tr:40.2308,29.0133:e100");
          expect(resolveLedgerShardPath("TR-16")).toContain(
            path.join("bursa-tr16", "ledger.json")
          );
        } else if (entry.provinceCode === "TR-16") {
          expect(isBursaDistrictLedgerKey(l4Key)).toBe(true);
          expect(l4Key.startsWith(BURSA_DISTRICT_LEDGER_KEY_PREFIX)).toBe(true);
          expect(resolveBursaDistrictLedgerShardPath()).toContain(
            path.join("bursa-tr16", "district-stations-ledger.json")
          );
          bursaDistrictLedgerCount++;
        } else {
          expect(isBursaDistrictLedgerKey(l4Key)).toBe(false);
          expect(parseProvinceFromCacheKey(l4Key)).toBe(entry.provinceCode);
          expect(resolveLedgerShardPath(entry.provinceCode)).toContain(
            path.join("provinces", entry.provinceCode, "ledger.json")
          );
        }
      }

      expect(uniqueCatalogIds.size).toBe(1102);
      expect(l1StrictKeysWithDistrict.size).toBe(1102);
      expect(l1StrictKeysBare.size).toBe(1102);
      expect(l1CompositeKeys.size).toBe(1102);
      expect(l2ClientKeys.size).toBe(1102);
      expect(l3SnapshotKeys.size).toBe(1102);
      expect(l4LedgerKeys.size).toBe(1102);
      expect(bursaDistrictLedgerCount).toBe(18);

      // 1.102 kaydın tamamı aynı anda L1 sunucu önbelleğinde sıfır çapraz-tahliye ile okunabilmeli
      for (const entry of TR_NATIONAL_CATALOG) {
        const districtLabel =
          entry.kind !== "province_center" ? entry.name : undefined;
        const key = makeStrictProvinceCacheKey({
          provinceCode: entry.provinceCode,
          locationId: entry.id,
          district: districtLabel,
          lat: entry.lat,
          lon: entry.lon,
          elevationM: entry.elevationM
        });
        const hit = serverVault.get(entry.provinceCode, key);
        expect(hit).toEqual({
          id: entry.id,
          provinceCode: entry.provinceCode,
          elevationM: entry.elevationM
        });
      }
    },
    30_000
  );

  it(
    "1.2 [1.102 x 1.102 Tam Matris & 60+ Yakın Metropol/Merkez-İlçe Çifti İstemci Önbellek Taraması]: Kanonik bursa-tr <-> tr-16-bursa-merkez çifti hariç 1.213.302 yönlü çiftin %0.00'ı birbirinin önbelleğini kabul eder",
    () => {
      const nowMs = Date.parse("2026-11-29T10:00:00.000Z");
      const clientLocs = TR_NATIONAL_CATALOG.map(catalogEntryToClientLocation);

      // 1. Kanonik Bursa Merkez alias istisnası (`bursa-tr <-> tr-16-bursa-merkez`) doğrulanır
      const bursaCanonical = clientLocs.find((l) => l.id === "bursa-tr")!;
      expect(bursaCanonical).toBeDefined();
      const bursaMerkezAlias: GeoLocation = {
        ...bursaCanonical,
        id: "tr-16-bursa-merkez",
        name: "Bursa Merkez",
        district: "Merkez"
      };
      expect(
        isClientCacheLocationCompatible(
          bursaCanonical,
          bursaMerkezAlias,
          "TR-16",
          0.02
        )
      ).toBe(true);
      expect(
        isClientCacheLocationCompatible(
          bursaMerkezAlias,
          bursaCanonical,
          "TR-16",
          0.02
        )
      ).toBe(true);

      // `tr-16-bursa-merkez` bile diğer 1.101 katalog kaydıyla ASLA eşleşmemeli
      for (const other of clientLocs) {
        if (other.id === "bursa-tr") continue;
        expect(
          isClientCacheLocationCompatible(
            bursaMerkezAlias,
            other,
            other.provinceCode,
            0.02
          )
        ).toBe(false);
        expect(
          isClientCacheLocationCompatible(other, bursaMerkezAlias, "TR-16", 0.02)
        ).toBe(false);
      }

      // 2. Tüm `<= 0.02°` yakın çiftlerin (60+ metropol / il merkezi - merkez ilçe çifti) envanteri ve tam `1.102 x 1.101` matris taraması
      const closePairsUnder002Deg: Array<[GeoLocation, GeoLocation]> = [];
      let directedCollisions = 0;
      const collisionDetails: string[] = [];

      for (let i = 0; i < clientLocs.length; i++) {
        const locA = clientLocs[i];
        expect(
          isClientCacheLocationCompatible(locA, locA, locA.provinceCode, 0.018)
        ).toBe(true);

        for (let j = 0; j < clientLocs.length; j++) {
          if (i === j) continue;
          const locB = clientLocs[j];

          if (
            i < j &&
            Math.abs(locA.lat - locB.lat) <= 0.02 &&
            Math.abs(locA.lon - locB.lon) <= 0.02
          ) {
            closePairsUnder002Deg.push([locA, locB]);
          }

          const compat018 = isClientCacheLocationCompatible(
            locA,
            locB,
            locB.provinceCode,
            0.018
          );
          const compat020 = isClientCacheLocationCompatible(
            locA,
            locB,
            locB.provinceCode,
            0.02
          );

          if (compat018 || compat020) {
            directedCollisions++;
            if (collisionDetails.length < 10) {
              collisionDetails.push(`${locA.id} <-> ${locB.id}`);
            }
          }
        }
      }

      expect(collisionDetails).toEqual([]);
      expect(directedCollisions).toBe(0);
      expect(closePairsUnder002Deg.length).toBeGreaterThanOrEqual(60);

      // 3. Tüm `<= 0.02°` yakın çiftler üzerinde çift-yönlü (A->B ve B->A) gerçek L1 Bellek + L2 Depo sızıntı testi
      let liveVaultBleeds = 0;
      for (let p = 0; p < closePairsUnder002Deg.length; p++) {
        const [firstLoc, secondLoc] = closePairsUnder002Deg[p];

        for (const [writerLoc, attackerLoc] of [
          [firstLoc, secondLoc],
          [secondLoc, firstLoc]
        ] as const) {
          const storage = createInMemoryStorage();
          clearClientForecastSessionForTests();

          const bundleWriter = buildSyntheticClientWeatherBundle(
            writerLoc,
            nowMs,
            11.1
          );
          const modelsWriter = buildSyntheticClientModelsBundle(
            writerLoc,
            nowMs,
            11.1
          );

          writeCachedWeatherBundle(bundleWriter, nowMs);
          writeCachedModelsBundle(modelsWriter, nowMs);
          writeCachedWeatherBundle(bundleWriter, nowMs, storage);
          writeCachedModelsBundle(modelsWriter, nowMs, storage);

          const selfWeatherL2 = readCachedWeatherBundleSync(writerLoc, nowMs, {
            storage
          });
          const selfModelsL2 = readCachedModelsBundleSync(
            writerLoc.lat,
            writerLoc.lon,
            nowMs,
            {
              storage,
              id: writerLoc.id,
              name: writerLoc.name,
              district: writerLoc.district,
              provinceCode: writerLoc.provinceCode,
              elevation: writerLoc.elevation
            }
          );
          expect(selfWeatherL2?.current.temperature).toBe(11.1);
          expect(selfWeatherL2?.location.id).toBe(writerLoc.id);
          expect(selfWeatherL2?.hybrid.engineMeta?.activeRegime).toBe(
            `REGIME_${writerLoc.id}`
          );
          expect(selfModelsL2?.temp2m[0]?.ecmwfIfs).toBe(11.1);

          const bleedWeatherL1 = readCachedWeatherBundleSync(attackerLoc, nowMs);
          const bleedWeatherL2 = readCachedWeatherBundleSync(
            attackerLoc,
            nowMs,
            { storage }
          );
          const bleedModelsL1 = readCachedModelsBundleSync(
            attackerLoc.lat,
            attackerLoc.lon,
            nowMs,
            {
              id: attackerLoc.id,
              name: attackerLoc.name,
              district: attackerLoc.district,
              provinceCode: attackerLoc.provinceCode,
              elevation: attackerLoc.elevation
            }
          );
          const bleedModelsL2 = readCachedModelsBundleSync(
            attackerLoc.lat,
            attackerLoc.lon,
            nowMs,
            {
              storage,
              id: attackerLoc.id,
              name: attackerLoc.name,
              district: attackerLoc.district,
              provinceCode: attackerLoc.provinceCode,
              elevation: attackerLoc.elevation
            }
          );

          if (
            bleedWeatherL1 !== null ||
            bleedWeatherL2 !== null ||
            bleedModelsL1 !== null ||
            bleedModelsL2 !== null
          ) {
            liveVaultBleeds++;
          }
        }
      }

      expect(liveVaultBleeds).toBe(0);
    },
    30_000
  );

  it(
    "2.1 [Eşzamanlı Promise.all 4-Rota Sınır / Metropol / Dikey Uçurum / Ters Rakım Fuzzing Saldırısı]: Tüm ikiz çiftlerde /api/weather, /api/models, /api/geocode ve /api/reverse-geocode sıfır sızıntıyla çalışır",
    async () => {
      const nowUtcMs = Date.now();
      vi.stubGlobal("fetch", createConcurrentFuzzerFetch(nowUtcMs));

      interface TwinTargetSpec {
        key: string;
        id: string;
        reverseExpectedId: string;
        name: string;
        geocodeQuery: string;
        provinceCode: TrProvinceCode;
        district?: string;
        lat: number;
        lon: number;
        elevationM: number;
        useExplicitElevInQuery?: boolean;
      }

      const targets: readonly TwinTargetSpec[] = [
        // 1) İl sınırı ikizi A: Tuzla (TR-34, 28 m) <-> Gebze (TR-41, 130 m)
        {
          key: "tuzla",
          id: "tr-34-tuzla",
          reverseExpectedId: "tr-34-tuzla",
          name: "Tuzla",
          geocodeQuery: "İstanbul Tuzla",
          provinceCode: "TR-34",
          district: "Tuzla",
          lat: 40.8278,
          lon: 29.2931,
          elevationM: 28,
          useExplicitElevInQuery: true
        },
        {
          key: "gebze",
          id: "tr-41-gebze",
          reverseExpectedId: "tr-41-gebze",
          name: "Gebze",
          geocodeQuery: "Kocaeli Gebze",
          provinceCode: "TR-41",
          district: "Gebze",
          lat: 40.823,
          lon: 29.4342,
          elevationM: 130,
          useExplicitElevInQuery: true
        },
        // 2) İl sınırı ikizi B: Orhangazi (TR-16) <-> Yalova (TR-77)
        {
          key: "orhangazi",
          id: "tr-16-orhangazi",
          reverseExpectedId: "tr-16-orhangazi",
          name: "Orhangazi",
          geocodeQuery: "Bursa Orhangazi",
          provinceCode: "TR-16",
          district: "Orhangazi",
          lat: 40.4911,
          lon: 29.3278,
          elevationM: 96
        },
        {
          key: "yalova",
          id: "tr-77-yalova",
          reverseExpectedId: "tr-77-yalova",
          name: "Yalova",
          geocodeQuery: "Yalova",
          provinceCode: "TR-77",
          district: undefined,
          lat: 40.6589,
          lon: 29.2796,
          elevationM: 4
        },
        // 3) Metropol içi ikizi A: Beyoğlu (tr-34-beyoglu) <-> Fatih (tr-34-fatih)
        {
          key: "beyoglu",
          id: "tr-34-beyoglu",
          reverseExpectedId: "tr-34-beyoglu",
          name: "Beyoğlu",
          geocodeQuery: "İstanbul Beyoğlu",
          provinceCode: "TR-34",
          district: "Beyoğlu",
          lat: 41.0328,
          lon: 28.9742,
          elevationM: 56
        },
        {
          key: "fatih",
          id: "tr-34-fatih",
          reverseExpectedId: "tr-34-fatih",
          name: "Fatih",
          geocodeQuery: "İstanbul Fatih",
          provinceCode: "TR-34",
          district: "Fatih",
          lat: 41.0155,
          lon: 28.9601,
          elevationM: 10
        },
        // 4) Metropol içi ikizi B: Adana Merkez (tr-01-adana-merkez) <-> Seyhan (tr-01-seyhan)
        {
          key: "adanaMerkez",
          id: "tr-01-adana-merkez",
          reverseExpectedId: "tr-01-adana",
          name: "Adana",
          geocodeQuery: "Adana Merkez",
          provinceCode: "TR-01",
          district: undefined,
          lat: 36.9838,
          lon: 35.298,
          elevationM: 23
        },
        {
          key: "seyhan",
          id: "tr-01-seyhan",
          reverseExpectedId: "tr-01-seyhan",
          name: "Seyhan",
          geocodeQuery: "Adana Seyhan",
          provinceCode: "TR-01",
          district: "Seyhan",
          lat: 36.9962,
          lon: 35.3142,
          elevationM: 24
        },
        // 5) Dikey uçurum ikizi A: Kayseri (1054 m) <-> Erciyes (2215 m)
        {
          key: "kayseri",
          id: "tr-38-kayseri",
          reverseExpectedId: "tr-38-kayseri",
          name: "Kayseri",
          geocodeQuery: "Kayseri",
          provinceCode: "TR-38",
          district: undefined,
          lat: 38.7205,
          lon: 35.4826,
          elevationM: 1054
        },
        {
          key: "erciyes",
          id: "tr-38-erciyes-kayak",
          reverseExpectedId: "tr-38-erciyes-zirve",
          name: "Erciyes Kayak Merkezi",
          geocodeQuery: "Erciyes Kayak Merkezi",
          provinceCode: "TR-38",
          district: "Erciyes Kayak Merkezi",
          lat: 38.5428,
          lon: 35.5244,
          elevationM: 2215
        },
        // 6) Dikey uçurum ikizi B: Rize (3 m) <-> Çamlıhemşin / Ayder (1354 m) & Çamlıhemşin Yamaç (1354 m)
        {
          key: "rize",
          id: "tr-53-rize",
          reverseExpectedId: "tr-53-rize",
          name: "Rize",
          geocodeQuery: "Rize",
          provinceCode: "TR-53",
          district: undefined,
          lat: 41.0382,
          lon: 40.5008,
          elevationM: 3
        },
        {
          key: "camlihemsinAyder",
          id: "tr-53-ayder",
          reverseExpectedId: "tr-53-ayder",
          name: "Ayder Yaylası (Çamlıhemşin)",
          geocodeQuery: "Çamlıhemşin Ayder",
          provinceCode: "TR-53",
          district: "Ayder Yaylası (Çamlıhemşin)",
          lat: 40.9518,
          lon: 41.1103,
          elevationM: 1354
        },
        {
          key: "camlihemsinHighSlope",
          id: "tr-53-camlihemsin",
          reverseExpectedId: "tr-53-camlihemsin",
          name: "Çamlıhemşin",
          geocodeQuery: "Rize Çamlıhemşin",
          provinceCode: "TR-53",
          district: "Çamlıhemşin",
          lat: 41.0125,
          lon: 40.9942,
          elevationM: 1354,
          useExplicitElevInQuery: true
        },
        // 7) Ters rakım ikizi: Muğla Merkez (646 m) <-> Bodrum (26 m)
        {
          key: "muglaMerkez",
          id: "tr-48-mugla",
          reverseExpectedId: "tr-48-mugla",
          name: "Muğla",
          geocodeQuery: "Muğla Merkez",
          provinceCode: "TR-48",
          district: undefined,
          lat: 37.2095,
          lon: 28.3668,
          elevationM: 646
        },
        {
          key: "bodrum",
          id: "tr-48-bodrum",
          reverseExpectedId: "tr-48-bodrum",
          name: "Bodrum",
          geocodeQuery: "Muğla Bodrum",
          provinceCode: "TR-48",
          district: "Bodrum",
          lat: 37.0328,
          lon: 27.4398,
          elevationM: 26
        }
      ];

      expect(resolveTrCatalogEntryById("tr-01-adana-merkez")?.provinceCode).toBe(
        "TR-01"
      );
      expect(resolveTrCatalogEntryById("tr-38-erciyes-kayak")?.elevationM).toBe(
        2215
      );

      const runFourRouteWave = async () => {
        const tasks = targets.map(async (t) => {
          const qs = new URLSearchParams({
            lat: String(t.lat),
            lon: String(t.lon),
            id: t.id,
            pc: t.provinceCode
          });
          if (t.useExplicitElevInQuery) {
            qs.set("elevation", String(t.elevationM));
          }

          const [weatherRes, modelsRes, geocodeRes, reverseRes] =
            await Promise.all([
              getWeatherRoute(
                new NextRequest(`https://atmos.local/api/weather?${qs.toString()}`)
              ),
              getModelsRoute(
                new NextRequest(`https://atmos.local/api/models?${qs.toString()}`)
              ),
              getGeocodeRoute(
                new NextRequest(
                  `https://atmos.local/api/geocode?q=${encodeURIComponent(t.geocodeQuery)}`
                )
              ),
              getReverseGeocodeRoute(
                new NextRequest(
                  `https://atmos.local/api/reverse-geocode?lat=${t.lat}&lon=${t.lon}`
                )
              )
            ]);

          expect(weatherRes.status).toBe(200);
          expect(modelsRes.status).toBe(200);
          expect(geocodeRes.status).toBe(200);
          expect(reverseRes.status).toBe(200);

          expect(weatherRes.headers.get("x-atmos-province")).toBe(t.provinceCode);
          expect(modelsRes.headers.get("x-atmos-province")).toBe(t.provinceCode);
          expect(geocodeRes.headers.get("x-atmos-province")).toBe(t.provinceCode);
          expect(reverseRes.headers.get("x-atmos-province")).toBe(t.provinceCode);

          const [weatherJson, modelsJson, geocodeJson, reverseJson] =
            (await Promise.all([
              weatherRes.json(),
              modelsRes.json(),
              geocodeRes.json(),
              reverseRes.json()
            ])) as [
              WeatherBundle,
              MultiModelBundle,
              { results: GeoLocation[] },
              {
                id?: string;
                name: string;
                provinceCode?: string;
                district?: string;
                elevation?: number;
              }
            ];

          expect(weatherJson.location.provinceCode).toBe(t.provinceCode);
          expect(weatherJson.location.id).toBe(t.id);
          expect(weatherJson.location.district).toBe(t.district);
          expect(weatherJson.location.elevation).toBe(t.elevationM);
          expect(weatherJson.hybrid.engineMeta?.provinceCode).toBe(t.provinceCode);
          if (t.provinceCode !== "TR-16") {
            expect(weatherJson.provinceSummary?.provinceCode).toBe(t.provinceCode);
            expect(weatherJson.hybrid.engineMeta?.calibrationTier).not.toBe(
              "BURSA_FROZEN_V5"
            );
          }

          expect(modelsJson.provinceCode).toBe(t.provinceCode);
          expect(modelsJson.id).toBe(t.id);
          expect(modelsJson.district).toBe(t.district);
          expect(modelsJson.elevation).toBe(t.elevationM);
          expect(modelsJson.temp2m.length).toBeGreaterThanOrEqual(24);

          expect(geocodeJson.results.length).toBeGreaterThan(0);
          expect(geocodeJson.results[0].provinceCode).toBe(t.provinceCode);
          expect(geocodeJson.results[0].countryCode).toBe("TR");

          expect(reverseJson.provinceCode).toBe(t.provinceCode);
          expect(reverseJson.id).toBe(t.reverseExpectedId);
          expect(reverseJson.district).toBe(t.district);

          return { key: t.key, spec: t, weatherJson, modelsJson, reverseJson };
        });

        const resolvedList = await Promise.all(tasks);
        return Object.fromEntries(resolvedList.map((r) => [r.key, r]));
      };

      // Dalga 1: Canlı yukarı akış + eşzamanlı yazma yarışı (60 paralel NextRequest)
      const liveWave = await runFourRouteWave();
      // Dalga 2: Sıcak önbellek (L1 Sunucu + Geocode + Reverse-Geocode HIT) altında sıfır sızıntı tekrarı
      const cachedWave = await runFourRouteWave();

      for (const wave of [liveWave, cachedWave]) {
        // İl Sınırı 1: Tuzla (TR-34, 28 m) <-> Gebze (TR-41, 130 m)
        expect(wave.tuzla.weatherJson.location.provinceCode).toBe("TR-34");
        expect(wave.gebze.weatherJson.location.provinceCode).toBe("TR-41");
        expect(wave.tuzla.weatherJson.location.elevation).toBe(28);
        expect(wave.gebze.weatherJson.location.elevation).toBe(130);
        expect(wave.tuzla.weatherJson.location.district).toBe("Tuzla");
        expect(wave.gebze.weatherJson.location.district).toBe("Gebze");

        // İl Sınırı 2: Orhangazi (TR-16, 96 m) <-> Yalova (TR-77, 4 m)
        expect(wave.orhangazi.weatherJson.location.provinceCode).toBe("TR-16");
        expect(wave.yalova.weatherJson.location.provinceCode).toBe("TR-77");
        expect(wave.yalova.weatherJson.location.id).toBe("tr-77-yalova");
        expect(wave.yalova.weatherJson.location.name).not.toContain("Bursa");

        // Metropol İçi 1: Beyoğlu <-> Fatih (<= 0.018° ve <= 65 m içinde iki ayrı ilçe!)
        expect(wave.beyoglu.weatherJson.location.id).toBe("tr-34-beyoglu");
        expect(wave.fatih.weatherJson.location.id).toBe("tr-34-fatih");
        expect(wave.beyoglu.weatherJson.location.district).toBe("Beyoğlu");
        expect(wave.fatih.weatherJson.location.district).toBe("Fatih");
        expect(wave.beyoglu.weatherJson.location.elevation).toBe(56);
        expect(wave.fatih.weatherJson.location.elevation).toBe(10);

        // Metropol İçi 2: Adana Merkez <-> Seyhan (<= 0.018° ve 23 m vs 24 m!)
        expect(wave.adanaMerkez.weatherJson.location.id).toBe(
          "tr-01-adana-merkez"
        );
        expect(wave.seyhan.weatherJson.location.id).toBe("tr-01-seyhan");
        expect(wave.adanaMerkez.weatherJson.location.district).toBeUndefined();
        expect(wave.seyhan.weatherJson.location.district).toBe("Seyhan");

        // Dikey Uçurum 1: Kayseri (1054 m) <-> Erciyes (2215 m)
        expect(wave.kayseri.weatherJson.snowAndLightning?.referenceElevationM).toBe(
          1054
        );
        expect(wave.erciyes.weatherJson.snowAndLightning?.referenceElevationM).toBe(
          2215
        );
        expect(wave.kayseri.weatherJson.current.temperature).toBeGreaterThan(
          wave.erciyes.weatherJson.current.temperature + 4.5
        );
        expect(
          (wave.kayseri.modelsJson.temp2m[0]?.ecmwfIfs ?? 0) -
            (wave.erciyes.modelsJson.temp2m[0]?.ecmwfIfs ?? 0)
        ).toBeGreaterThan(5.0);

        // Dikey Uçurum 2: Rize (3 m) <-> Çamlıhemşin / Ayder (1354 m) & Çamlıhemşin Yamaç (1354 m)
        expect(wave.rize.weatherJson.snowAndLightning?.referenceElevationM).toBe(3);
        expect(
          wave.camlihemsinAyder.weatherJson.snowAndLightning?.referenceElevationM
        ).toBe(1354);
        expect(
          wave.camlihemsinHighSlope.weatherJson.snowAndLightning
            ?.referenceElevationM
        ).toBe(1354);
        expect(wave.rize.weatherJson.current.temperature).toBeGreaterThan(
          wave.camlihemsinAyder.weatherJson.current.temperature + 5.0
        );
        expect(wave.rize.weatherJson.current.temperature).toBeGreaterThan(
          wave.camlihemsinHighSlope.weatherJson.current.temperature + 5.0
        );
        expect(
          (wave.rize.modelsJson.temp2m[0]?.ecmwfIfs ?? 0) -
            (wave.camlihemsinAyder.modelsJson.temp2m[0]?.ecmwfIfs ?? 0)
        ).toBeGreaterThan(6.0);

        // Ters Rakım İkizi: Muğla Merkez (646 m yayla) <-> Bodrum (26 m kıyı)
        expect(
          wave.muglaMerkez.weatherJson.snowAndLightning?.referenceElevationM
        ).toBe(646);
        expect(wave.bodrum.weatherJson.snowAndLightning?.referenceElevationM).toBe(
          26
        );
        expect(wave.bodrum.weatherJson.current.temperature).toBeGreaterThan(
          wave.muglaMerkez.weatherJson.current.temperature + 2.5
        );
        expect(
          (wave.bodrum.modelsJson.temp2m[0]?.ecmwfIfs ?? 0) -
            (wave.muglaMerkez.modelsJson.temp2m[0]?.ecmwfIfs ?? 0)
        ).toBeGreaterThan(2.5);
      }
    },
    30_000
  );

  it(
    "2.2 [Sahte Çapraz-İl ?pc & ?id Zehirleme Güvenlik Duvarı]: ?pc=TR-34 + Gebze koordinatı (400 reddi) ve ?id=bursa-tr + Ankara koordinatı (TR-06 karantinası) meşru TR-16 kasasını %0.00 etkiler",
    async () => {
      const nowUtcMs = Date.now();
      vi.stubGlobal("fetch", createConcurrentFuzzerFetch(nowUtcMs));

      const [
        gebzeSpoofPcWeather,
        gebzeSpoofPcModels,
        yalovaSpoofPcWeather,
        frankenSingleLatWeather,
        frankenSingleLonModels,
        ankaraSpoofBursaIdWeather,
        ankaraSpoofBursaIdModels,
        gebzeSpoofTuzlaIdWeather,
        legitBursaWeather,
        legitGebzeWeather
      ] = await Promise.all([
        getWeatherRoute(
          new NextRequest(
            "https://atmos.local/api/weather?lat=40.8230&lon=29.4342&pc=TR-34"
          )
        ),
        getModelsRoute(
          new NextRequest(
            "https://atmos.local/api/models?lat=40.8230&lon=29.4342&pc=TR-34"
          )
        ),
        getWeatherRoute(
          new NextRequest(
            "https://atmos.local/api/weather?lat=40.6589&lon=29.2796&provinceCode=TR-16"
          )
        ),
        getWeatherRoute(
          new NextRequest("https://atmos.local/api/weather?lat=40.2308")
        ),
        getModelsRoute(
          new NextRequest("https://atmos.local/api/models?lon=32.8637")
        ),
        getWeatherRoute(
          new NextRequest(
            "https://atmos.local/api/weather?lat=39.9727&lon=32.8637&id=bursa-tr"
          )
        ),
        getModelsRoute(
          new NextRequest(
            "https://atmos.local/api/models?lat=39.9727&lon=32.8637&id=bursa-tr"
          )
        ),
        getWeatherRoute(
          new NextRequest(
            "https://atmos.local/api/weather?lat=40.8230&lon=29.4342&id=tr-34-tuzla"
          )
        ),
        getWeatherRoute(
          new NextRequest(
            "https://atmos.local/api/weather?lat=40.2308&lon=29.0133&id=bursa-tr&pc=TR-16"
          )
        ),
        getWeatherRoute(
          new NextRequest(
            "https://atmos.local/api/weather?lat=40.8230&lon=29.4342&id=tr-41-gebze&elevation=130&pc=TR-41"
          )
        )
      ]);

      for (const rejected of [
        gebzeSpoofPcWeather,
        gebzeSpoofPcModels,
        yalovaSpoofPcWeather,
        frankenSingleLatWeather,
        frankenSingleLonModels
      ]) {
        expect(rejected.status).toBe(400);
        expect(rejected.headers.get("cache-control")).toContain("no-store");
      }
      const gebzeErrBody = (await gebzeSpoofPcWeather.json()) as {
        error: string;
      };
      expect(gebzeErrBody.error).toContain("TR-34");
      expect(gebzeErrBody.error).toContain("TR-41");

      expect(ankaraSpoofBursaIdWeather.status).toBe(200);
      expect(ankaraSpoofBursaIdWeather.headers.get("x-atmos-province")).toBe(
        "TR-06"
      );
      const ankaraWeatherBody =
        (await ankaraSpoofBursaIdWeather.json()) as WeatherBundle;
      expect(ankaraWeatherBody.location.provinceCode).toBe("TR-06");
      expect(ankaraWeatherBody.location.id).not.toBe("bursa-tr");
      expect(ankaraWeatherBody.location.name).not.toContain("Bursa");
      expect(ankaraWeatherBody.location.elevation).not.toBe(100);
      expect(ankaraWeatherBody.provinceSummary?.provinceCode).toBe("TR-06");
      expect(ankaraWeatherBody.hybrid.engineMeta?.provinceCode).toBe("TR-06");
      expect(ankaraWeatherBody.hybrid.engineMeta?.calibrationTier).not.toBe(
        "BURSA_FROZEN_V5"
      );

      expect(ankaraSpoofBursaIdModels.status).toBe(200);
      expect(ankaraSpoofBursaIdModels.headers.get("x-atmos-province")).toBe(
        "TR-06"
      );
      const ankaraModelsBody =
        (await ankaraSpoofBursaIdModels.json()) as MultiModelBundle;
      expect(ankaraModelsBody.provinceCode).toBe("TR-06");
      expect(ankaraModelsBody.elevation).toBe(891);
      expect(ankaraModelsBody.name ?? "").not.toContain("Bursa");

      expect(gebzeSpoofTuzlaIdWeather.status).toBe(200);
      expect(gebzeSpoofTuzlaIdWeather.headers.get("x-atmos-province")).toBe(
        "TR-41"
      );
      const gebzeSpoofBody =
        (await gebzeSpoofTuzlaIdWeather.json()) as WeatherBundle;
      expect(gebzeSpoofBody.location.provinceCode).toBe("TR-41");
      expect(gebzeSpoofBody.location.id).not.toBe("tr-34-tuzla");
      expect(gebzeSpoofBody.location.district).not.toBe("Tuzla");

      const legitBursaBody = (await legitBursaWeather.json()) as WeatherBundle;
      expect(legitBursaBody.location.id).toBe("bursa-tr");
      expect(legitBursaBody.location.provinceCode).toBe("TR-16");
      expect(legitBursaBody.location.elevation).toBe(100);
      expect(legitBursaBody.hybrid.engineMeta?.calibrationTier).toBe(
        "BURSA_FROZEN_V5"
      );

      const legitGebzeBody = (await legitGebzeWeather.json()) as WeatherBundle;
      expect(legitGebzeBody.location.id).toBe("tr-41-gebze");
      expect(legitGebzeBody.location.provinceCode).toBe("TR-41");
      expect(legitGebzeBody.location.district).toBe("Gebze");
      expect(legitGebzeBody.location.elevation).toBe(130);

      evictSnapshotMemoryForTests();
      const bursaShardPath = resolveSnapshotVaultShardPath("TR-16");
      if (fs.existsSync(bursaShardPath)) {
        const rawBursaVault = fs.readFileSync(bursaShardPath, "utf8");
        expect(rawBursaVault).not.toContain("39.9727");
        expect(rawBursaVault).not.toContain("TR-06");
      }
    },
    30_000
  );
});
