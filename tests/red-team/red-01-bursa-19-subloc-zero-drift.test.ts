import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearClientForecastSessionForTests,
  flushPendingClientCacheWritesSync,
  isClientCacheLocationCompatible,
  readCachedModelsBundleSync,
  readCachedWeatherBundleSync,
  writeCachedModelsBundle,
  writeCachedWeatherBundle
} from "../../lib/client-forecast-cache";
import { reanchorWeatherBundleToNow } from "../../lib/forecast-resilience";
import { CORE_MODEL_META } from "../../lib/model-registry";
import {
  BURSA_CANONICAL_WMO_17116,
  isCanonicalBursaWmoOrigin,
  resolveBursaDistrictHypsometricBands,
  resolveBursaDistrictProfile
} from "../../lib/provinces/bursa-district-engine";
import {
  BURSA_FROZEN_SHA256_MANIFEST,
  verifyBursaImmutabilityManifest
} from "../../lib/provinces/bursa-vault-guard";
import {
  getTrCatalogByProvince,
  getTrCatalogEntryById,
  getTrProvinceCenterEntry,
  TR_NATIONAL_CATALOG
} from "../../lib/provinces/catalog-1102";
import { resolveProvinceCode } from "../../lib/provinces/geo-adm1-resolver";
import {
  evictSnapshotMemoryForTests,
  flushAllPendingSnapshotsSync,
  getModelsSnapshotFromDisk,
  getWeatherSnapshotFromDisk,
  resetSnapshotStoreForTests,
  resolveSnapshotVaultShardPath
} from "../../lib/snapshot-store";
import {
  BURSA_DISTRICT_LEDGER_KEY_PREFIX,
  evictStateLedgerMemoryForTests,
  flushAllPendingLedgersSync,
  getBursaDistrictStationHistoryFromLedger,
  getStationHistoryFromLedger,
  resetStateLedgerForTests,
  resolveBursaDistrictLedgerShardPath,
  resolveLedgerShardPath
} from "../../lib/state-ledger";
import {
  fetchMultiModelBundle,
  fetchWeatherBundle,
  resetWeatherRuntimeCachesForTests
} from "../../lib/weather";
import {
  normalizeCanonicalBursaLocation,
  type StorageLike
} from "../../lib/weather-client";
import type { GeoLocation } from "../../lib/weather-types";

const AUDIT_FIXED_NOW_MS = Date.parse("2026-11-29T12:00:00.000Z");

const BURSA_CANONICAL_CENTER_LOC: GeoLocation = Object.freeze({
  id: "bursa-tr",
  name: "Bursa",
  admin1: "Osmangazi · Merkez (WMO 17116)",
  provinceCode: "TR-16",
  country: "Türkiye",
  countryCode: "TR",
  lat: 40.2308,
  lon: 29.0133,
  elevation: 100,
  timezone: "Europe/Istanbul"
});

const BURSA_CEKIRGE_FOOTHILL_LOC: GeoLocation = Object.freeze({
  id: "bursa-cekirge-tr",
  name: "Çekirge",
  district: "Çekirge",
  admin1: "Bursa · Yamaç Kuşağı",
  provinceCode: "TR-16",
  country: "Türkiye",
  countryCode: "TR",
  lat: 40.1855,
  lon: 29.0185,
  elevation: 550,
  timezone: "Europe/Istanbul"
});

const OFFICIAL_17_BURSA_DISTRICT_NAMES = [
  "Büyükorhan",
  "Gemlik",
  "Gürsu",
  "Harmancık",
  "İnegöl",
  "İznik",
  "Karacabey",
  "Keles",
  "Kestel",
  "Mudanya",
  "Mustafakemalpaşa",
  "Nilüfer",
  "Orhaneli",
  "Orhangazi",
  "Osmangazi",
  "Yenişehir",
  "Yıldırım"
] as const;

function buildHourlyIsoSeries(
  startUtcMs: number,
  count: number,
  offsetHours: number
): string[] {
  const out: string[] = new Array(count);
  for (let h = 0; h < count; h++) {
    out[h] = new Date(startUtcMs + (h + offsetHours) * 3600_000)
      .toISOString()
      .slice(0, 16);
  }
  return out;
}

function sha256Hex(raw: string | Buffer): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function createMemoryStorageMock(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    }
  };
}

/**
 * Deterministic Elevation-, Basin- & Coast-Aware Mock Fetch for `TR-16` Bursa Red-Team Chaos:
 * - Serves all 19 Bursa MGM centers (`/merkezler/ililcesi?il=Bursa`) and per-station `/sondurumlar`
 *   (both `?merkezid=...` and `?istno=...`), `/sondurumlar/kar` (`17676` = 48 cm snowpack),
 *   `/tahminler/saatlik`, `/tahminler/gunluk`, 9-point spatial stencil, Marine SST (`13.4°C`),
 *   hostile cross-province METARs (`LTBR` + `LTFJ` + `LTBG`), 10-model NWP, and 212-member EPS.
 * - Pure mathematical function of `(url, fixedNowMs)` with ZERO mutable state across calls!
 */
function createDeterministicBursaChaosFetch(
  nowUtcMs: number,
  recordedUrls?: string[]
) {
  const baseFloorUtcMs = Math.floor(nowUtcMs / 3600_000) * 3600_000;
  const nowIso = new Date(nowUtcMs).toISOString();
  const obsEpochSec = Math.floor(nowUtcMs / 1000) - 300;

  const mgmCenters = [
    { merkezId: 91601, ilPlaka: 16, il: "Bursa", ilce: "Osmangazi", enlem: 40.2308, boylam: 29.0133, yukseklik: 100, sondurumIstNo: 17116, saatlikTahminIstNo: 17116, gunlukTahminIstNo: 91601, tempC: 11.4, rh: 70, windKmh: 9, windDir: 40, snowCm: null, hadise: "PB" },
    { merkezId: 91617, ilPlaka: 16, il: "Bursa", ilce: "Nilüfer", enlem: 40.2286, boylam: 28.8585, yukseklik: 105, sondurumIstNo: 18386, saatlikTahminIstNo: 17116, gunlukTahminIstNo: 91617, tempC: 10.9, rh: 73, windKmh: 8, windDir: 35, snowCm: null, hadise: "PB" },
    { merkezId: 91602, ilPlaka: 16, il: "Bursa", ilce: "Yıldırım", enlem: 40.1919, boylam: 29.1086, yukseklik: 147, sondurumIstNo: 18746, saatlikTahminIstNo: 17116, gunlukTahminIstNo: 91618, tempC: 10.8, rh: 71, windKmh: 10, windDir: 45, snowCm: null, hadise: "PB" },
    { merkezId: 91604, ilPlaka: 16, il: "Bursa", ilce: "Kestel", enlem: 40.1861, boylam: 29.2106, yukseklik: 230, sondurumIstNo: 18384, saatlikTahminIstNo: 0, gunlukTahminIstNo: 91604, tempC: 9.8, rh: 75, windKmh: 7, windDir: 50, snowCm: null, hadise: "PB" },
    { merkezId: 91603, ilPlaka: 16, il: "Bursa", ilce: "Gürsu", enlem: 40.2153, boylam: 29.1886, yukseklik: 105, sondurumIstNo: 18745, saatlikTahminIstNo: 0, gunlukTahminIstNo: 91603, tempC: 10.7, rh: 74, windKmh: 8, windDir: 45, snowCm: null, hadise: "PB" },
    { merkezId: 91610, ilPlaka: 16, il: "Bursa", ilce: "Mudanya", enlem: 40.3753, boylam: 28.8822, yukseklik: 15, sondurumIstNo: 18385, saatlikTahminIstNo: 18385, gunlukTahminIstNo: 91610, tempC: 13.5, rh: 78, windKmh: 16, windDir: 25, snowCm: null, hadise: "PB" },
    { merkezId: 91605, ilPlaka: 16, il: "Bursa", ilce: "Gemlik", enlem: 40.4325, boylam: 29.1564, yukseklik: 15, sondurumIstNo: 17663, saatlikTahminIstNo: 17663, gunlukTahminIstNo: 91605, tempC: 13.2, rh: 77, windKmh: 14, windDir: 30, snowCm: null, hadise: "PB" },
    { merkezId: 91618, ilPlaka: 16, il: "Bursa", ilce: "Uludağ Kayak Merkezi", enlem: 40.1069, boylam: 29.1292, yukseklik: 1877, sondurumIstNo: 17676, saatlikTahminIstNo: 17676, gunlukTahminIstNo: 17676, tempC: -3.2, rh: 88, windKmh: 26, windDir: 30, snowCm: 48, hadise: "CB" },
    { merkezId: 91608, ilPlaka: 16, il: "Bursa", ilce: "Karacabey", enlem: 40.1319, boylam: 28.332, yukseklik: 15, sondurumIstNo: 17673, saatlikTahminIstNo: 17673, gunlukTahminIstNo: 91608, tempC: 12.6, rh: 76, windKmh: 18, windDir: 30, snowCm: null, hadise: "PB" },
    { merkezId: 91611, ilPlaka: 16, il: "Bursa", ilce: "Mustafakemalpaşa", enlem: 40.0425, boylam: 28.3995, yukseklik: 60, sondurumIstNo: 17675, saatlikTahminIstNo: 17675, gunlukTahminIstNo: 91611, tempC: 11.9, rh: 74, windKmh: 12, windDir: 35, snowCm: null, hadise: "PB" },
    { merkezId: 91612, ilPlaka: 16, il: "Bursa", ilce: "Orhaneli", enlem: 39.8967, boylam: 28.9925, yukseklik: 522, sondurumIstNo: 18083, saatlikTahminIstNo: 18083, gunlukTahminIstNo: 91612, tempC: 7.4, rh: 72, windKmh: 11, windDir: 40, snowCm: null, hadise: "PB" },
    { merkezId: 91609, ilPlaka: 16, il: "Bursa", ilce: "Keles", enlem: 39.915, boylam: 29.2313, yukseklik: 1063, sondurumIstNo: 17695, saatlikTahminIstNo: 17695, gunlukTahminIstNo: 91609, tempC: 3.4, rh: 79, windKmh: 13, windDir: 35, snowCm: 4, hadise: "CB" },
    { merkezId: 91615, ilPlaka: 16, il: "Bursa", ilce: "Büyükorhan", enlem: 39.77, boylam: 28.9014, yukseklik: 770, sondurumIstNo: 18382, saatlikTahminIstNo: 18382, gunlukTahminIstNo: 91615, tempC: 5.5, rh: 76, windKmh: 12, windDir: 35, snowCm: null, hadise: "PB" },
    { merkezId: 91616, ilPlaka: 16, il: "Bursa", ilce: "Harmancık", enlem: 39.6783, boylam: 29.1458, yukseklik: 667, sondurumIstNo: 18383, saatlikTahminIstNo: 18383, gunlukTahminIstNo: 91616, tempC: 6.2, rh: 74, windKmh: 10, windDir: 40, snowCm: null, hadise: "PB" },
    { merkezId: 91613, ilPlaka: 16, il: "Bursa", ilce: "Orhangazi", enlem: 40.4911, boylam: 29.3278, yukseklik: 96, sondurumIstNo: 18387, saatlikTahminIstNo: 18387, gunlukTahminIstNo: 91613, tempC: 11.6, rh: 75, windKmh: 13, windDir: 35, snowCm: null, hadise: "PB" },
    { merkezId: 91606, ilPlaka: 16, il: "Bursa", ilce: "İnegöl", enlem: 40.0781, boylam: 29.5133, yukseklik: 295, sondurumIstNo: 17984, saatlikTahminIstNo: 17984, gunlukTahminIstNo: 91606, tempC: 6.1, rh: 88, windKmh: 4, windDir: 90, snowCm: null, hadise: "PUS" },
    { merkezId: 91607, ilPlaka: 16, il: "Bursa", ilce: "İznik", enlem: 40.4267, boylam: 29.7302, yukseklik: 90, sondurumIstNo: 17661, saatlikTahminIstNo: 17661, gunlukTahminIstNo: 91607, tempC: 10.4, rh: 80, windKmh: 6, windDir: 70, snowCm: null, hadise: "PB" },
    { merkezId: 91614, ilPlaka: 16, il: "Bursa", ilce: "Bursa/Yenişehir", enlem: 40.2552, boylam: 29.5624, yukseklik: 238, sondurumIstNo: 19279, saatlikTahminIstNo: 17118, gunlukTahminIstNo: 91614, tempC: 5.6, rh: 90, windKmh: 4, windDir: 80, snowCm: null, hadise: "PUS" },
    { merkezId: 91619, ilPlaka: 16, il: "Bursa", ilce: "Yenişehir Havalimanı", enlem: 40.2552, boylam: 29.5624, yukseklik: 238, sondurumIstNo: 17118, saatlikTahminIstNo: 17118, gunlukTahminIstNo: 91614, tempC: 5.4, rh: 91, windKmh: 4, windDir: 80, snowCm: null, hadise: "PUS" }
  ];

  const byMerkezId = new Map(mgmCenters.map((c) => [c.merkezId, c]));
  const byIstNo = new Map(mgmCenters.map((c) => [c.sondurumIstNo, c]));
  const byGunlukId = new Map(mgmCenters.map((c) => [c.gunlukTahminIstNo, c]));

  const computeBaseTempForCoords = (lat: number, lon: number, elevM: number): number => {
    const seaLevelBase = 13.4 - (lon - 28.85) * 0.65 + (lat - 40.2) * 0.5;
    const coldBasinAnomaly =
      lon >= 29.42 && lat >= 40.0 && lat <= 40.32 && elevM <= 400 ? -2.8 : 0;
    return Number((seaLevelBase - (elevM / 1000) * 6.4 + coldBasinAnomaly).toFixed(2));
  };

  return vi.fn(async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (recordedUrls) recordedUrls.push(rawUrl);
    const parsed = new URL(rawUrl);

    // 1. RainViewer radar metadata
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

    // 2. OpenSenseMap PWS (includes hostile cross-bay TR-77 Armutlu PWS to verify perimeter stripping)
    if (parsed.hostname.includes("opensensemap.org")) {
      return new Response(
        JSON.stringify([
          {
            _id: "pws_armutlu_hostile_tr77",
            name: "Armutlu Cross-Bay Hostile PWS",
            currentLocation: { coordinates: [28.8408, 40.5478, 25] },
            sensors: [
              { title: "Temperature", lastMeasurement: { value: 24.9, createdAt: nowIso } },
              { title: "Humidity", lastMeasurement: { value: 55, createdAt: nowIso } }
            ]
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 3. Copernicus / Open-Meteo Marine SST API
    if (parsed.hostname.includes("marine-api.open-meteo.com")) {
      const mTimes = buildHourlyIsoSeries(baseFloorUtcMs, 192, 0);
      return new Response(
        JSON.stringify({
          current: { sea_surface_temperature: 13.4 },
          hourly: {
            time: mTimes,
            sea_surface_temperature: mTimes.map(() => 13.4)
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 4. AviationWeather METAR API (includes hostile LTFJ Istanbul & LTBG Bandirma + cold-basin LTBR!)
    if (parsed.hostname.includes("aviationweather.gov")) {
      const idsParam = (parsed.searchParams.get("ids") ?? "").toUpperCase();
      const metars = [
        {
          icaoId: "LTBR",
          name: "Bursa Yenisehir",
          lat: 40.2553,
          lon: 29.5625,
          elev: 233,
          obsTime: obsEpochSec,
          reportTime: nowIso,
          temp: 5.4,
          dewp: 4.1,
          wdir: 80,
          wspd: 3,
          altim: 1020.4,
          rawOb: "LTBR 291150Z 08003KT 6000 FEW025 05/04 Q1020 T00540041"
        },
        {
          icaoId: "LTFJ",
          name: "Istanbul Sabiha Gokcen",
          lat: 40.8986,
          lon: 29.3092,
          elev: 95,
          obsTime: obsEpochSec,
          reportTime: nowIso,
          temp: 18.8,
          dewp: 9.0,
          wdir: 30,
          wspd: 15,
          altim: 1018.1,
          rawOb: "LTFJ 291150Z 03015KT 9999 SCT030 19/09 Q1018"
        },
        {
          icaoId: "LTBG",
          name: "Bandirma",
          lat: 40.318,
          lon: 27.9777,
          elev: 52,
          obsTime: obsEpochSec,
          reportTime: nowIso,
          temp: 17.5,
          dewp: 8.5,
          wdir: 35,
          wspd: 17,
          altim: 1018.4,
          rawOb: "LTBG 291150Z 03517KT 9999 SCT035 18/09 Q1018"
        }
      ];
      if (parsed.searchParams.has("bbox")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      const reqSet = new Set(
        idsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      );
      return new Response(
        JSON.stringify(metars.filter((r) => reqSet.has(r.icaoId))),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 5. Official MGM Servis API (`servis.mgm.gov.tr`)
    if (parsed.hostname.includes("servis.mgm.gov.tr")) {
      const pName = parsed.pathname;

      if (pName.endsWith("/sondurumlar/kar")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 17676,
              istAd: "Uludağ Zirve",
              il: "Bursa",
              ilce: "Osmangazi",
              enlem: 40.1069,
              boylam: 29.1292,
              karYukseklik: 48,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/sondurumlar/denizler")) {
        return new Response(
          JSON.stringify([
            {
              istNo: 18385,
              istAd: "Mudanya İskele",
              il: "Bursa",
              ilce: "Mudanya",
              enlem: 40.3753,
              boylam: 28.8822,
              denizSicaklik: 13.4,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/merkezler/ililcesi")) {
        const ilParam = (parsed.searchParams.get("il") ?? "").toLocaleLowerCase("tr-TR");
        return new Response(
          JSON.stringify(ilParam === "bursa" ? mgmCenters : []),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/sondurumlar")) {
        const merkezId = Number(parsed.searchParams.get("merkezid") ?? 0);
        const istNo = Number(
          parsed.searchParams.get("istno") ?? parsed.searchParams.get("istNo") ?? 0
        );
        const found =
          (merkezId > 0 ? byMerkezId.get(merkezId) : undefined) ??
          (istNo > 0 ? byIstNo.get(istNo) : undefined);
        if (!found) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(
          JSON.stringify([
            {
              istNo: found.sondurumIstNo,
              sicaklik: found.tempC,
              nem: found.rh,
              aktuelBasinc: Number((1019.6 - found.yukseklik * 0.115).toFixed(1)),
              denizeIndirgenmisBasinc: 1019.6,
              ruzgarHiz: found.windKmh,
              ruzgarYon: found.windDir,
              yagis00Now: 0,
              yagis10Dk: 0,
              yagis1Saat: 0,
              ...(found.snowCm !== null ? { karYukseklik: found.snowCm } : {}),
              hadiseKodu: found.hadise,
              veriZamani: nowIso
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (pName.endsWith("/tahminler/saatlik")) {
        const istNo = Number(
          parsed.searchParams.get("istno") ?? parsed.searchParams.get("istNo") ?? 17116
        );
        const matched = byIstNo.get(istNo);
        const baseT = matched ? matched.tempC : 11.2;
        const tahmin = Array.from({ length: 16 }, (_, idx) => ({
          tarih: new Date(baseFloorUtcMs + idx * 3 * 3600_000).toISOString(),
          sicaklik: Number((baseT + Math.sin(idx / 3) * 1.8).toFixed(1)),
          hissedilenSicaklik: Number((baseT - 0.8 + Math.sin(idx / 3) * 1.8).toFixed(1)),
          nem: matched?.rh ?? 72,
          ruzgarYonu: matched?.windDir ?? 35,
          ruzgarHizi: matched?.windKmh ?? 10,
          maksimumRuzgarHizi: (matched?.windKmh ?? 10) + 8,
          hadise: matched?.hadise ?? "PB"
        }));
        return new Response(JSON.stringify([{ merkezId: istNo, tahmin }]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (pName.endsWith("/tahminler/gunluk")) {
        const gunlukId = Number(
          parsed.searchParams.get("istno") ?? parsed.searchParams.get("istNo") ?? 91601
        );
        const matched = byGunlukId.get(gunlukId) ?? mgmCenters[0];
        const row: Record<string, unknown> = { merkezId: gunlukId };
        for (let d = 0; d <= 5; d++) {
          const ymd = new Date(baseFloorUtcMs + d * 86400_000)
            .toISOString()
            .slice(0, 10);
          row[`tarihGun${d}`] = ymd;
          row[`enDusukGun${d}`] = Number((matched.tempC - 4.2).toFixed(1));
          row[`enYuksekGun${d}`] = Number((matched.tempC + 3.1).toFixed(1));
          row[`enDusukNemGun${d}`] = 52;
          row[`enYuksekNemGun${d}`] = 88;
          row[`ruzgarHizGun${d}`] = matched.windKmh;
          row[`ruzgarYonGun${d}`] = matched.windDir;
          row[`hadiseGun${d}`] = "PB";
        }
        return new Response(JSON.stringify([row]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 6. Open-Meteo Air Quality
    if (parsed.hostname.includes("air-quality-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          current: {
            european_aqi: 22,
            pm2_5: 7.8,
            pm10: 14.2,
            ozone: 44,
            nitrogen_dioxide: 10.6,
            sulphur_dioxide: 1.9,
            dust: 3
          }
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // 7. Open-Meteo Seasonal / Subseasonal API
    if (parsed.hostname.includes("seasonal-api.open-meteo.com")) {
      const dates = Array.from({ length: 34 }, (_, d) =>
        new Date(baseFloorUtcMs + d * 86400_000).toISOString().slice(0, 10)
      );
      const daily: Record<string, unknown> = { time: dates };
      for (let m = 1; m <= 6; m++) {
        daily[`temperature_2m_max_member0${m}`] = dates.map(() => 11 + m * 0.2);
        daily[`temperature_2m_min_member0${m}`] = dates.map(() => 3 + m * 0.2);
        daily[`precipitation_sum_member0${m}`] = dates.map(() => 0.2);
      }
      return new Response(JSON.stringify({ daily }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 8. Open-Meteo Previous Runs (dProg/dt) API
    if (parsed.hostname.includes("previous-runs-api.open-meteo.com")) {
      return new Response(JSON.stringify({ hourly: { time: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 9. Open-Meteo 212-Member Ensemble API
    if (parsed.hostname.includes("ensemble-api.open-meteo.com")) {
      const lat = Number(parsed.searchParams.get("latitude") ?? 40.2308);
      const lon = Number(parsed.searchParams.get("longitude") ?? 29.0133);
      const elev = Number(parsed.searchParams.get("elevation") ?? 100);
      const baseTemp = computeBaseTempForCoords(lat, lon, elev);
      const eTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 0);
      const hourly: Record<string, unknown> = { time: eTimes };
      for (let m = 1; m <= 16; m++) {
        const tag = String(m).padStart(2, "0");
        hourly[`temperature_2m_ecmwf_ifs025_member${tag}`] = eTimes.map((_, h) =>
          Number((baseTemp + Math.sin(h / 4) * 2.1 + (m - 8) * 0.08).toFixed(2))
        );
        hourly[`precipitation_ecmwf_ifs025_member${tag}`] = eTimes.map(() => 0.0);
        hourly[`wind_gusts_10m_ecmwf_ifs025_member${tag}`] = eTimes.map(() =>
          elev >= 1500 ? 38 : 20
        );
        hourly[`cape_ecmwf_ifs025_member${tag}`] = eTimes.map(() => 25);
      }
      return new Response(JSON.stringify({ hourly }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 10. Open-Meteo 9-Point Bursa Spatial Stencil (`latitude` has comma-separated coordinates)
    const rawLatParam = parsed.searchParams.get("latitude") ?? "40.2308";
    const rawLonParam = parsed.searchParams.get("longitude") ?? "29.0133";
    if (rawLatParam.includes(",")) {
      const lats = rawLatParam.split(",").map(Number);
      const lons = rawLonParam.split(",").map(Number);
      const elevs = (parsed.searchParams.get("elevation") ?? "")
        .split(",")
        .map((v) => (v ? Number(v) : 100));
      const sTimes = buildHourlyIsoSeries(baseFloorUtcMs, 192, 0);
      const arr = lats.map((ptLat, idx) => {
        const ptLon = lons[idx] ?? 29.0133;
        const ptElev = Number.isFinite(elevs[idx]) ? elevs[idx] : 100;
        const tBase = computeBaseTempForCoords(ptLat, ptLon, ptElev);
        return {
          hourly: {
            time: sTimes,
            temperature_2m: sTimes.map((_, h) =>
              Number((tBase + Math.sin(h / 4) * 1.8).toFixed(2))
            ),
            precipitation: sTimes.map(() => 0.0),
            relative_humidity_850hPa: sTimes.map(() => 64)
          }
        };
      });
      return new Response(JSON.stringify(arr), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // 11. Open-Meteo Forecast & 10-Model Hybrid API (`api.open-meteo.com/v1/forecast`)
    const lat = Number(rawLatParam);
    const lon = Number(rawLonParam);
    const elev = Number(parsed.searchParams.get("elevation") ?? 100);
    const modelsParam = parsed.searchParams.get("models");
    const baseCityTemp = computeBaseTempForCoords(lat, lon, elev);
    const isEastColdWedge = lon >= 29.42 && lat >= 40.0 && lat <= 40.32 && elev <= 400;
    const baseWindSpeed = elev >= 1500 ? 26 : isEastColdWedge ? 5 : 12;
    const baseWindGust = elev >= 1500 ? 44 : isEastColdWedge ? 9 : 20;
    const baseWindDir = isEastColdWedge ? 85 : 35;

    if (modelsParam) {
      const isGmt = parsed.searchParams.get("timezone") === "GMT";
      const pastDays = Number(parsed.searchParams.get("past_days") ?? 0);
      const totalH = (pastDays + 16) * 24;
      const startMs = baseFloorUtcMs - pastDays * 86400_000;
      const uTimes = buildHourlyIsoSeries(startMs, totalH, isGmt ? 0 : 3);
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
      for (const mKey of apiModels) {
        hourly[`temperature_2m_${mKey}`] = uTimes.map((_, h) =>
          Number((baseCityTemp + Math.sin(h / 4) * 2.0).toFixed(2))
        );
        hourly[`dew_point_2m_${mKey}`] = uTimes.map((_, h) =>
          Number((baseCityTemp - 3.1 + Math.sin(h / 4) * 1.4).toFixed(2))
        );
        hourly[`precipitation_${mKey}`] = uTimes.map(() => 0.0);
        hourly[`snowfall_${mKey}`] = uTimes.map(() => 0.0);
        hourly[`weather_code_${mKey}`] = uTimes.map(() => 1);
        hourly[`wind_speed_10m_${mKey}`] = uTimes.map(() => baseWindSpeed);
        hourly[`wind_gusts_10m_${mKey}`] = uTimes.map(() => baseWindGust);
        hourly[`wind_direction_10m_${mKey}`] = uTimes.map(() => baseWindDir);
        hourly[`pressure_msl_${mKey}`] = uTimes.map(() => 1019.6);
        hourly[`cloud_cover_${mKey}`] = uTimes.map(() => 28);
        hourly[`shortwave_radiation_${mKey}`] = uTimes.map((_, h) =>
          h % 24 >= 8 && h % 24 <= 16 ? 275 : 0
        );
        hourly[`temperature_850hPa_${mKey}`] = uTimes.map(() => 2.4);
        hourly[`cape_${mKey}`] = uTimes.map(() => 25);
        hourly[`lifted_index_${mKey}`] = uTimes.map(() => 2.8);
      }

      return new Response(
        JSON.stringify({
          elevation: elev,
          timezone: isGmt ? "GMT" : "Europe/Istanbul",
          utc_offset_seconds: isGmt ? 0 : 10800,
          current: {
            time: uTimes[pastDays * 24],
            temperature_2m: baseCityTemp
          },
          hourly
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Single-model vertical sounding & 16-day local forecast
    const utcOffsetSec = 10800;
    const localTimes = buildHourlyIsoSeries(baseFloorUtcMs, 384, 3);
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

    const pLevels = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300];
    const stdGph: Record<number, number> = {
      1000: 120,
      975: 330,
      950: 550,
      925: 780,
      900: 1010,
      850: 1490,
      800: 1980,
      700: 3020,
      600: 4220,
      500: 5580,
      400: 7220,
      300: 9180
    };

    const hourlyPayload: Record<string, unknown> = {
      time: localTimes,
      temperature_2m: localTimes.map((_, h) =>
        Number((baseCityTemp + Math.sin(h / 4) * 2.0).toFixed(2))
      ),
      apparent_temperature: localTimes.map((_, h) =>
        Number((baseCityTemp - 1.4 + Math.sin(h / 4) * 2.0).toFixed(2))
      ),
      relative_humidity_2m: localTimes.map(() => (isEastColdWedge ? 86 : 70)),
      dew_point_2m: localTimes.map(() =>
        Number((baseCityTemp - (isEastColdWedge ? 1.8 : 3.1)).toFixed(2))
      ),
      pressure_msl: localTimes.map(() => 1019.6),
      cloud_cover: localTimes.map(() => 28),
      shortwave_radiation: localTimes.map((_, h) =>
        h % 24 >= 8 && h % 24 <= 16 ? 270 : 0
      ),
      visibility: localTimes.map(() => (isEastColdWedge ? 7500 : 18000)),
      uv_index: localTimes.map((_, h) => (h % 24 >= 10 && h % 24 <= 14 ? 3 : 0)),
      wind_speed_10m: localTimes.map(() => baseWindSpeed),
      wind_gusts_10m: localTimes.map(() => baseWindGust),
      wind_direction_10m: localTimes.map(() => baseWindDir),
      precipitation: localTimes.map(() => 0.0),
      precipitation_probability: localTimes.map(() => 8),
      rain: localTimes.map(() => 0.0),
      snowfall: localTimes.map(() => 0.0),
      weather_code: localTimes.map(() => 1),
      cape: localTimes.map(() => 25),
      lifted_index: localTimes.map(() => 2.8),
      convective_inhibition: localTimes.map(() => -18),
      freezing_level_height: localTimes.map(() => 1750)
    };

    for (const hpa of pLevels) {
      const gph = stdGph[hpa];
      const tLvl =
        hpa === 850
          ? 2.4
          : Number((13.2 - (gph / 1000) * 6.2).toFixed(1));
      hourlyPayload[`temperature_${hpa}hPa`] = localTimes.map(() => tLvl);
      hourlyPayload[`relative_humidity_${hpa}hPa`] = localTimes.map(() => 66);
      hourlyPayload[`wind_speed_${hpa}hPa`] = localTimes.map(() => 22);
      hourlyPayload[`wind_direction_${hpa}hPa`] = localTimes.map(() => 35);
      hourlyPayload[`geopotential_height_${hpa}hPa`] = localTimes.map(() => gph);
    }

    return new Response(
      JSON.stringify({
        elevation: elev,
        timezone: "Europe/Istanbul",
        utc_offset_seconds: utcOffsetSec,
        current: {
          time: localTimes[0],
          temperature_2m: baseCityTemp,
          apparent_temperature: Number((baseCityTemp - 1.4).toFixed(2)),
          relative_humidity_2m: isEastColdWedge ? 86 : 70,
          dew_point_2m: Number((baseCityTemp - 3.1).toFixed(2)),
          pressure_msl: 1019.6,
          cloud_cover: 28,
          wind_speed_10m: baseWindSpeed,
          wind_gusts_10m: baseWindGust,
          wind_direction_10m: baseWindDir,
          precipitation: 0,
          rain: 0,
          snowfall: 0,
          weather_code: 1,
          is_day: 1
        },
        minutely_15: {
          time: min15Times,
          temperature_2m: min15Times.map(() => baseCityTemp),
          precipitation: min15Times.map(() => 0),
          rain: min15Times.map(() => 0),
          snowfall: min15Times.map(() => 0),
          weather_code: min15Times.map(() => 1),
          wind_gusts_10m: min15Times.map(() => baseWindGust),
          lightning_potential: min15Times.map(() => 0),
          cape: min15Times.map(() => 25)
        },
        hourly: hourlyPayload,
        daily: {
          time: dailyDates,
          weather_code: dailyDates.map(() => 1),
          temperature_2m_max: dailyDates.map(() => Number((baseCityTemp + 3.2).toFixed(1))),
          temperature_2m_min: dailyDates.map(() => Number((baseCityTemp - 3.8).toFixed(1))),
          precipitation_sum: dailyDates.map(() => 0),
          precipitation_probability_max: dailyDates.map(() => 10),
          wind_speed_10m_max: dailyDates.map(() => baseWindGust),
          uv_index_max: dailyDates.map(() => 3),
          sunrise: dailyDates.map((d) => `${d}T08:02`),
          sunset: dailyDates.map((d) => `${d}T17:38`)
        }
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

describe("RED-01 (Dalga 6A) — Kanonik `bursa-tr` Altın Sıfır-Sapma vs 19 Bursa Alt-Lokasyonu / İlçesi Çapraz-Kontaminasyon Saldırı Testi", () => {
  let tmpDataDir: string;

  beforeEach(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "atmos-red01-tr16-"));
    process.env.ATMOS_DATA_DIR = tmpDataDir;
    delete process.env.ATMOS_LEDGER_PATH;
    delete process.env.ATMOS_SNAPSHOT_PATH;

    vi.useFakeTimers();
    vi.setSystemTime(new Date(AUDIT_FIXED_NOW_MS));

    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    evictSnapshotMemoryForTests();
    evictStateLedgerMemoryForTests();
    clearClientForecastSessionForTests();
  });

  afterEach(() => {
    clearClientForecastSessionForTests();
    resetWeatherRuntimeCachesForTests();
    resetSnapshotStoreForTests();
    resetStateLedgerForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete process.env.ATMOS_DATA_DIR;
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  });

  it("1. 11 Donmuş Bursa Dosyası SHA-256 Kriptografik Bütünlüğü ve 19 `TR-16` Katalog Kaydının Tam Topografik/ADM1 Kapsaması", () => {
    // 1A. 11 Donmuş Bursa dosyasının hem manifest fonksiyonu hem de doğrudan disk SHA-256 doğrulaması
    const manifestReport = verifyBursaImmutabilityManifest(process.cwd());
    expect(manifestReport.checkedCount).toBe(11);
    expect(manifestReport.violations).toEqual([]);
    expect(manifestReport.ok).toBe(true);

    const frozenEntries = Object.entries(BURSA_FROZEN_SHA256_MANIFEST);
    expect(frozenEntries).toHaveLength(11);
    for (const [relPath, expectedHash] of frozenEntries) {
      const fullPath = path.join(process.cwd(), relPath);
      expect(fs.existsSync(fullPath), `Frozen file missing: ${relPath}`).toBe(true);
      const diskHash = sha256Hex(fs.readFileSync(fullPath));
      expect(diskHash, `SHA-256 mismatch on ${relPath}`).toBe(expectedHash);
    }

    // 1B. TR_NATIONAL_CATALOG içinde plateNumber === 16 (`TR-16`) tam 19 kayıt (1 Merkez + 17 İlçe + 1 Uludağ Zirve)
    const tr16FromCatalog = TR_NATIONAL_CATALOG.filter((e) => e.plateNumber === 16);
    const tr16ByHelper = getTrCatalogByProvince("TR-16");
    expect(tr16FromCatalog).toHaveLength(19);
    expect(tr16ByHelper).toHaveLength(19);

    const centers = tr16FromCatalog.filter((e) => e.kind === "province_center");
    const districts = tr16FromCatalog.filter((e) => e.kind === "district");
    const summits = tr16FromCatalog.filter((e) => e.kind === "summit_ski");

    expect(centers).toHaveLength(1);
    expect(districts).toHaveLength(17);
    expect(summits).toHaveLength(1);

    // Kanonik Bursa Merkez (`bursa-tr` · WMO 17116) kilidi
    const bursaCenter = centers[0];
    expect(bursaCenter.id).toBe("bursa-tr");
    expect(getTrProvinceCenterEntry("TR-16")?.id).toBe("bursa-tr");
    expect(bursaCenter.name).toBe("Bursa");
    expect(bursaCenter.lat).toBeCloseTo(BURSA_CANONICAL_WMO_17116.lat, 4);
    expect(bursaCenter.lon).toBeCloseTo(BURSA_CANONICAL_WMO_17116.lon, 4);
    expect(bursaCenter.elevationM).toBe(100);
    expect(bursaCenter.wmoId).toBe("17116");
    expect(bursaCenter.mgmMerkezId).toBe(91601);
    expect(bursaCenter.mgmSondurumIstNo).toBe(17116);
    expect(bursaCenter.mgmSaatlikIstNo).toBe(17116);
    expect(bursaCenter.mgmGunlukIstNo).toBe(91601);

    // 17 resmi Bursa ilçesinin eksiksiz küme eşitliği
    expect(districts.map((d) => d.name).sort((a, b) => a.localeCompare(b, "tr-TR"))).toEqual(
      [...OFFICIAL_17_BURSA_DISTRICT_NAMES].sort((a, b) => a.localeCompare(b, "tr-TR"))
    );

    // Uludağ Zirve (`bursa-uludag-tr` · WMO 17676 · 1850 m) kilidi
    const uludag = summits[0];
    expect(uludag.id).toBe("bursa-uludag-tr");
    expect(uludag.elevationM).toBe(1850);
    expect(uludag.wmoId).toBe("17676");
    expect(uludag.mgmSondurumIstNo).toBe(17676);

    // Tekil kimlik, geçerli MGM istasyon/merkez ID, rakım sınırları ve topolojik ADM1 poligon doğruluğu
    const seenIds = new Set<string>();
    const seenSlugs = new Set<string>();
    const seenCoords = new Set<string>();

    for (const entry of tr16FromCatalog) {
      expect(entry.provinceCode).toBe("TR-16");
      expect(entry.provinceName).toBe("Bursa");
      expect(seenIds.has(entry.id), `Duplicate ID: ${entry.id}`).toBe(false);
      seenIds.add(entry.id);
      expect(seenSlugs.has(entry.slug), `Duplicate slug: ${entry.slug}`).toBe(false);
      seenSlugs.add(entry.slug);
      expect(getTrCatalogEntryById(entry.id)).toEqual(entry);

      const coordSig = `${entry.lat.toFixed(4)},${entry.lon.toFixed(4)}:${entry.elevationM}`;
      expect(seenCoords.has(coordSig), `Duplicate 3D coord: ${coordSig}`).toBe(false);
      seenCoords.add(coordSig);

      expect(entry.elevationM).toBeGreaterThanOrEqual(10);
      expect(entry.elevationM).toBeLessThanOrEqual(2543);
      expect(entry.mgmMerkezId).toBeGreaterThanOrEqual(91601);
      expect(entry.mgmSondurumIstNo).toBeGreaterThan(0);
      expect(entry.mgmGunlukIstNo).toBeGreaterThan(0);

      // Topolojik ADM1 poligon doğrulaması: Her 19 kayıt da kesinlikle TR-16 poligonu içinde kalmalıdır
      const adm1 = resolveProvinceCode({ lat: entry.lat, lon: entry.lon });
      expect(adm1.provinceCode, `${entry.id} (${entry.name}) fell outside TR-16 ADM1`).toBe(
        "TR-16"
      );

      // Yalnızca `bursa-tr` kanonik WMO 17116 merkezidir; diğer 18 kayıt ilçe/zirve moduna yönlenir
      const isCanon = isCanonicalBursaWmoOrigin({
        id: entry.id,
        name: entry.name,
        district: entry.kind === "province_center" ? undefined : entry.name,
        lat: entry.lat,
        lon: entry.lon,
        elevation: entry.elevationM
      });
      expect(isCanon, `Unexpected canonical flag for ${entry.id}`).toBe(
        entry.id === "bursa-tr"
      );
    }

    // Çekirge (550 m) poligon & kanonik ayrım kontrolü + Bursa Merkez [15, 100, 550, 1850] hipsometrik değişmezi
    expect(
      resolveProvinceCode({
        lat: BURSA_CEKIRGE_FOOTHILL_LOC.lat,
        lon: BURSA_CEKIRGE_FOOTHILL_LOC.lon
      }).provinceCode
    ).toBe("TR-16");
    expect(isCanonicalBursaWmoOrigin(BURSA_CEKIRGE_FOOTHILL_LOC)).toBe(false);
    expect(
      resolveBursaDistrictHypsometricBands({
        id: "bursa-tr",
        lat: 40.2308,
        lon: 29.0133,
        elevation: 100
      }).map((b) => b.elevationM)
    ).toEqual([15, 100, 550, 1850]);
  });

  it(
    "2. Ardışık & Eşzamanlı `bursa-tr` <-> 18 Alt-Lokasyon + Çekirge Sandviç Saldırısı (`Bit-Identical Zero-Drift` & `.data/bursa-tr16/ledger.json` %0.00 Kirlenme Kanıtı)",
    async () => {
      vi.stubGlobal("fetch", createDeterministicBursaChaosFetch(AUDIT_FIXED_NOW_MS));

      // Adım 1: Kanonik `bursa-tr` (40.2308, 29.0133, 100 m) referans paketi (`baselineBundle`), sıcak önbellek referansı ve defter mührü
      const baselineBundle = await fetchWeatherBundle({ ...BURSA_CANONICAL_CENTER_LOC });
      const baselineWarmCacheBundle = await fetchWeatherBundle({
        ...BURSA_CANONICAL_CENTER_LOC
      });
      flushAllPendingLedgersSync();
      flushAllPendingSnapshotsSync();

      expect(baselineBundle.location.id).toBe("bursa-tr");
      expect(baselineBundle.location.provinceCode).toBe("TR-16");
      expect(baselineBundle.location.lat).toBeCloseTo(40.2308, 4);
      expect(baselineBundle.location.lon).toBeCloseTo(29.0133, 4);
      expect(baselineBundle.location.elevation).toBe(100);
      expect(baselineBundle.provinceSummary?.calibrationTier).toBe("TIER_0_BURSA");
      expect(baselineBundle.hybrid.engineVersion).toBe(
        "ATMOS-Core v5.0 (Bursa Zero-Drift · 17472s EMOS · 212-Üye)"
      );
      expect(baselineBundle.hybrid.engineMeta?.calibrationTier).toBe("BURSA_FROZEN_V5");

      const canonicalLedgerPath = resolveLedgerShardPath("TR-16");
      const districtLedgerPath = resolveBursaDistrictLedgerShardPath();
      expect(canonicalLedgerPath).not.toBe(districtLedgerPath);
      expect(canonicalLedgerPath).toContain(path.join("bursa-tr16", "ledger.json"));
      expect(districtLedgerPath).toContain(
        path.join("bursa-tr16", "district-stations-ledger.json")
      );
      expect(fs.existsSync(canonicalLedgerPath)).toBe(true);

      const baselineCanonicalLedgerRaw = fs.readFileSync(canonicalLedgerPath, "utf8");
      const baselineCanonicalLedgerSha256 = sha256Hex(baselineCanonicalLedgerRaw);
      const baselineCanonicalLedgerJson = JSON.parse(baselineCanonicalLedgerRaw) as {
        stations: Record<string, unknown>;
        targetHistory: Record<string, unknown>;
        calibratedRuns: Record<string, unknown>;
      };
      const baselineLedgerStationPts = getStationHistoryFromLedger(
        undefined,
        72,
        AUDIT_FIXED_NOW_MS
      );
      expect(baselineLedgerStationPts.length).toBeGreaterThan(0);

      // Adım 2A: AYNI ÇALIŞMA ZAMANINDA 7 Birincil Saldırı Hedefini EŞZAMANLI (`Promise.all`) Koştur!
      const primaryChaosWaveLocations: GeoLocation[] = [
        {
          id: "bursa-uludag-tr",
          name: "Uludağ (Oteller / Zirve)",
          district: "Uludağ",
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: 40.1069,
          lon: 29.1292,
          elevation: 1850
        },
        {
          id: "tr-16-inegol",
          name: "İnegöl",
          district: "İnegöl",
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: 40.0781,
          lon: 29.5133,
          elevation: 295
        },
        {
          id: "tr-16-mudanya",
          name: "Mudanya",
          district: "Mudanya",
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: 40.3753,
          lon: 28.8822,
          elevation: 15
        },
        {
          id: "tr-16-keles",
          name: "Keles",
          district: "Keles",
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: 39.915,
          lon: 29.2313,
          elevation: 1063
        },
        {
          id: "tr-16-karacabey",
          name: "Karacabey",
          district: "Karacabey",
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: 40.1319,
          lon: 28.332,
          elevation: 15
        },
        {
          id: "tr-16-iznik",
          name: "İznik",
          district: "İznik",
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: 40.4267,
          lon: 29.7302,
          elevation: 90
        },
        { ...BURSA_CEKIRGE_FOOTHILL_LOC }
      ];

      const concurrentWaveBundles = await Promise.all(
        primaryChaosWaveLocations.map((loc) => fetchWeatherBundle(loc))
      );
      expect(concurrentWaveBundles).toHaveLength(7);

      // Adım 2B: Katalogdaki TÜM 18 merkez-dışı `TR-16` alt-lokasyonunu + `bursa-cekirge-tr` (550 m) ARDIŞIK koştur!
      const all18CatalogSubLocations: GeoLocation[] = getTrCatalogByProvince("TR-16")
        .filter((e) => e.id !== "bursa-tr")
        .map((e) => ({
          id: e.id,
          name: e.name,
          district: e.kind === "summit_ski" ? "Uludağ" : e.name,
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: e.lat,
          lon: e.lon,
          elevation: e.elevationM
        }));
      expect(all18CatalogSubLocations).toHaveLength(18);

      for (const subLoc of [...primaryChaosWaveLocations, ...all18CatalogSubLocations]) {
        const subBundle = await fetchWeatherBundle(subLoc);
        expect(subBundle.location.provinceCode).toBe("TR-16");
        expect(subBundle.hybrid.engineVersion).not.toBe(
          "ATMOS-Core v5.0 (Bursa Zero-Drift · 17472s EMOS · 212-Üye)"
        );
      }

      flushAllPendingLedgersSync();
      flushAllPendingSnapshotsSync();

      // Adım 3: `.data/bursa-tr16/ledger.json` %0.00 Kirlenme Kanıtı (Byte-Identical SHA-256!)
      const afterStormCanonicalLedgerRaw = fs.readFileSync(canonicalLedgerPath, "utf8");
      const afterStormCanonicalLedgerJson = JSON.parse(afterStormCanonicalLedgerRaw) as {
        stations: Record<string, unknown>;
        targetHistory: Record<string, unknown>;
        calibratedRuns: Record<string, unknown>;
      };

      expect(sha256Hex(afterStormCanonicalLedgerRaw)).toBe(baselineCanonicalLedgerSha256);
      expect(afterStormCanonicalLedgerJson.stations).toEqual(
        baselineCanonicalLedgerJson.stations
      );
      expect(afterStormCanonicalLedgerJson.targetHistory).toEqual(
        baselineCanonicalLedgerJson.targetHistory
      );
      expect(afterStormCanonicalLedgerJson.calibratedRuns).toEqual(
        baselineCanonicalLedgerJson.calibratedRuns
      );

      // Kanonik defterde ASLA `TR-16-DIST::` anahtarı, Yenişehir/İnegöl (`19279`, `17984`, `LTBR`, `17118`) veya komşu METAR (`LTFJ`, `LTBG`) bulunamaz!
      for (const k of [
        ...Object.keys(afterStormCanonicalLedgerJson.targetHistory),
        ...Object.keys(afterStormCanonicalLedgerJson.calibratedRuns)
      ]) {
        expect(k.startsWith(BURSA_DISTRICT_LEDGER_KEY_PREFIX)).toBe(false);
      }
      const canonicalStationKeys = Object.keys(afterStormCanonicalLedgerJson.stations);
      for (const banned of [
        "19279",
        "MGM_19279",
        "17984",
        "MGM_17984",
        "LTBR",
        "ICAO_LTBR",
        "17118",
        "LTFJ",
        "ICAO_LTFJ",
        "LTBG",
        "ICAO_LTBG"
      ]) {
        expect(canonicalStationKeys).not.toContain(banned);
      }

      // Buna karşılık tüm ilçe gözlemleri ve `TR-16-DIST::` kayıtları YALNIZCA `district-stations-ledger.json` dosyasına gitmiştir!
      expect(fs.existsSync(districtLedgerPath)).toBe(true);
      const districtLedgerJson = JSON.parse(fs.readFileSync(districtLedgerPath, "utf8")) as {
        stations: Record<string, unknown>;
        targetHistory: Record<string, unknown>;
        calibratedRuns: Record<string, unknown>;
      };
      const distTargetKeys = Object.keys(districtLedgerJson.targetHistory);
      const distRunKeys = Object.keys(districtLedgerJson.calibratedRuns);
      expect(distTargetKeys.length).toBeGreaterThanOrEqual(18);
      expect(distRunKeys.length).toBeGreaterThanOrEqual(18);
      expect(
        distTargetKeys.every((k) => k.startsWith(BURSA_DISTRICT_LEDGER_KEY_PREFIX))
      ).toBe(true);
      expect(
        distRunKeys.every((k) => k.startsWith(BURSA_DISTRICT_LEDGER_KEY_PREFIX))
      ).toBe(true);
      const distHistoryPts = getBursaDistrictStationHistoryFromLedger(
        undefined,
        72,
        AUDIT_FIXED_NOW_MS
      );
      expect(distHistoryPts.length).toBeGreaterThan(0);

      // Adım 4A: `resetWeatherRuntimeCachesForTests()` ÖNCESİ `afterChaosBeforeReset` -> Kaos öncesi sıcak önbellek ile %100.00 bit-özdeş!
      const afterChaosBeforeReset = await fetchWeatherBundle({
        ...BURSA_CANONICAL_CENTER_LOC
      });
      expect(afterChaosBeforeReset).toEqual(baselineWarmCacheBundle);
      expect(afterChaosBeforeReset.current).toEqual(baselineBundle.current);
      expect(afterChaosBeforeReset.hourly).toEqual(baselineBundle.hourly);
      expect(afterChaosBeforeReset.daily).toEqual(baselineBundle.daily);
      expect(afterChaosBeforeReset.hybrid).toEqual(baselineBundle.hybrid);
      expect(afterChaosBeforeReset.provinceSummary).toEqual(baselineBundle.provinceSummary);
      expect(afterChaosBeforeReset.provinceSummary?.calibrationTier).toBe("TIER_0_BURSA");

      // Adım 4B: `resetWeatherRuntimeCachesForTests()` SONRASI (tam boru hattı yeniden hesaplama, disk defterleri aktif!) -> `baselineBundle` ile %100.00 bit-özdeş!
      resetWeatherRuntimeCachesForTests();
      const afterChaosAfterReset = await fetchWeatherBundle({
        ...BURSA_CANONICAL_CENTER_LOC
      });

      expect(afterChaosAfterReset.current.temperature).toBe(
        baselineBundle.current.temperature
      );
      expect(afterChaosAfterReset.current.precipitation).toBe(
        baselineBundle.current.precipitation
      );
      expect(afterChaosAfterReset.current.windSpeed).toBe(baselineBundle.current.windSpeed);
      expect(afterChaosAfterReset.current.windGusts).toBe(baselineBundle.current.windGusts);
      expect(afterChaosAfterReset.current.windDirection).toBe(
        baselineBundle.current.windDirection
      );
      expect(afterChaosAfterReset.current.pressure).toBe(baselineBundle.current.pressure);
      expect(afterChaosAfterReset.hybrid.engineVersion).toBe(
        "ATMOS-Core v5.0 (Bursa Zero-Drift · 17472s EMOS · 212-Üye)"
      );
      expect(afterChaosAfterReset.provinceSummary?.calibrationTier).toBe("TIER_0_BURSA");
      expect(afterChaosAfterReset.hourly).toEqual(baselineBundle.hourly);
      expect(afterChaosAfterReset.daily).toEqual(baselineBundle.daily);
      expect(afterChaosAfterReset).toEqual(baselineBundle);
    },
    30_000
  );

  it(
    "3. Bursa İç/Dağ/Kıyı Fiziksel Ayrışma (`hybridUrl`, `attributions`, `activeWaterBodies`) ve L1/L2/L3 Önbellek Yalıtımı (`client-forecast-cache` & `snapshot-store`)",
    async () => {
      const targetSpecs: ReadonlyArray<{
        key: "bursa" | "uludag" | "inegol" | "mudanya" | "cekirge";
        loc: GeoLocation;
        expectedLat: string;
        expectedLon: string;
        expectedElev: number;
        expectsMarmaraSst: boolean;
      }> = [
        {
          key: "bursa",
          loc: { ...BURSA_CANONICAL_CENTER_LOC },
          expectedLat: "40.2308",
          expectedLon: "29.0133",
          expectedElev: 100,
          expectsMarmaraSst: true
        },
        {
          key: "uludag",
          loc: {
            id: "bursa-uludag-tr",
            name: "Uludağ (Oteller / Zirve)",
            district: "Uludağ",
            provinceCode: "TR-16",
            country: "Türkiye",
            lat: 40.1069,
            lon: 29.1292,
            elevation: 1850
          },
          expectedLat: "40.1069",
          expectedLon: "29.1292",
          expectedElev: 1850,
          expectsMarmaraSst: false
        },
        {
          key: "inegol",
          loc: {
            id: "tr-16-inegol",
            name: "İnegöl",
            district: "İnegöl",
            provinceCode: "TR-16",
            country: "Türkiye",
            lat: 40.0781,
            lon: 29.5133,
            elevation: 295
          },
          expectedLat: "40.0781",
          expectedLon: "29.5133",
          expectedElev: 295,
          expectsMarmaraSst: false
        },
        {
          key: "mudanya",
          loc: {
            id: "tr-16-mudanya",
            name: "Mudanya",
            district: "Mudanya",
            provinceCode: "TR-16",
            country: "Türkiye",
            lat: 40.3753,
            lon: 28.8822,
            elevation: 15
          },
          expectedLat: "40.3753",
          expectedLon: "28.8822",
          expectedElev: 15,
          expectsMarmaraSst: true
        },
        {
          key: "cekirge",
          loc: { ...BURSA_CEKIRGE_FOOTHILL_LOC },
          expectedLat: "40.1855",
          expectedLon: "29.0185",
          expectedElev: 550,
          expectsMarmaraSst: true
        }
      ];

      const bundlesByKey = new Map<
        (typeof targetSpecs)[number]["key"],
        Awaited<ReturnType<typeof fetchWeatherBundle>>
      >();
      const modelsByKey = new Map<
        (typeof targetSpecs)[number]["key"],
        Awaited<ReturnType<typeof fetchMultiModelBundle>>
      >();

      // 3A. Her alt-lokasyon kendi `(lat, lon, elevation)` `hybridUrl` parametrelerini kullanır
      for (const spec of targetSpecs) {
        const capturedUrls: string[] = [];
        vi.stubGlobal(
          "fetch",
          createDeterministicBursaChaosFetch(AUDIT_FIXED_NOW_MS, capturedUrls)
        );

        const bundle = await fetchWeatherBundle(spec.loc);
        const models = await fetchMultiModelBundle(spec.loc);
        bundlesByKey.set(spec.key, bundle);
        modelsByKey.set(spec.key, models);

        const hybridCalls = capturedUrls.filter((raw) => {
          const u = new URL(raw);
          return (
            u.hostname === "api.open-meteo.com" &&
            u.pathname.endsWith("/forecast") &&
            u.searchParams.has("models") &&
            u.searchParams.get("timezone") === "GMT"
          );
        });
        expect(hybridCalls.length, `Missing hybridUrl for ${spec.key}`).toBeGreaterThanOrEqual(
          1
        );

        const hUrl = new URL(hybridCalls[0]);
        expect(hUrl.searchParams.get("latitude")).toBe(spec.expectedLat);
        expect(hUrl.searchParams.get("longitude")).toBe(spec.expectedLon);
        expect(Number(hUrl.searchParams.get("elevation"))).toBe(spec.expectedElev);

        if (spec.key !== "bursa") {
          expect(
            hybridCalls.some(
              (u) => u.includes("latitude=40.2308") || u.includes("longitude=29.0133")
            )
          ).toBe(false);
        }
      }

      const bursaBundle = bundlesByKey.get("bursa")!;
      const uludagBundle = bundlesByKey.get("uludag")!;
      const inegolBundle = bundlesByKey.get("inegol")!;
      const mudanyaBundle = bundlesByKey.get("mudanya")!;
      const cekirgeBundle = bundlesByKey.get("cekirge")!;

      // 3B. Fiziksel Dikey / Kıyı / İç-Havza Ayrışması
      expect(mudanyaBundle.location.elevation).toBe(15);
      expect(bursaBundle.location.elevation).toBe(100);
      expect(inegolBundle.location.elevation).toBe(295);
      expect(cekirgeBundle.location.elevation).toBe(550);
      expect(uludagBundle.location.elevation).toBe(1850);

      // Kıyı (15 m) > Merkez Ova (100 m) > Çekirge Yamaç (550 m) > Uludağ Zirve (1850 m, sıfır altı + 48 cm kar örtüsü)
      expect(mudanyaBundle.current.temperature).toBeGreaterThan(
        cekirgeBundle.current.temperature + 2.0
      );
      expect(bursaBundle.current.temperature).toBeGreaterThan(
        cekirgeBundle.current.temperature + 1.2
      );
      expect(cekirgeBundle.current.temperature).toBeGreaterThan(
        uludagBundle.current.temperature + 6.0
      );
      expect(uludagBundle.current.temperature).toBeLessThan(0);
      expect(uludagBundle.current.snowpackDepthCm).toBeGreaterThanOrEqual(45);
      expect(inegolBundle.current.temperature).toBeLessThan(
        bursaBundle.current.temperature - 2.0
      );

      // 3C. Bariyer arkası iç havza İnegöl'de %0.00 Marmara SST sızıntısı;
      //     Uludağ (1850 m) Cryosphere v6.2 Karar 1A gereği Alpin Çift-Deniz DEK (MARMARA_SEA) taşır.
      expect(
        inegolBundle.provinceSummary?.activeWaterBodies,
        "İnegöl (295 m) leaked activeWaterBodies"
      ).toEqual([]);
      const inegolAttrSerialized = JSON.stringify(inegolBundle.hybrid.attributions);
      expect(inegolAttrSerialized, "İnegöl (295 m) attributions leaked Marmara").not.toContain(
        "Marmara"
      );
      expect(inegolAttrSerialized, "İnegöl (295 m) attributions leaked SST").not.toContain("SST");
      expect(inegolBundle.hybrid.engineMeta?.marmaraSstC).toBeNull();
      expect(inegolBundle.hybrid.engineMeta?.seaOrLakeTempC).toBeNull();
      expect(inegolBundle.hybrid.engineMeta?.waterBodyLabelTr).toBeNull();
      expect(inegolBundle.hybrid.engineMeta?.activeMicroclimateTags).not.toContain(
        "MARMARA_SST_COUPLED"
      );
      expect(inegolBundle.snowAndLightning?.dekStatus15d).toBe("none");

      expect(uludagBundle.provinceSummary?.activeWaterBodies[0]?.id).toBe("MARMARA_BURSA_COAST");
      expect(uludagBundle.hybrid.engineVersion).toContain("Sinoptik+Orografik");
      expect(uludagBundle.hybrid.engineVersion).not.toContain("17472s");

      // Kıyı/Ova kontrolü: Mudanya, Çekirge ve Bursa Merkez'de Marmara SST meşru olarak aktiftir
      for (const marineBundle of [mudanyaBundle, cekirgeBundle, bursaBundle]) {
        expect(marineBundle.provinceSummary?.activeWaterBodies[0]?.id).toBe(
          "MARMARA_BURSA_COAST"
        );
        expect(marineBundle.provinceSummary?.activeWaterBodies[0]?.liveTempC).toBeCloseTo(
          13.4,
          1
        );
        expect(marineBundle.hybrid.engineMeta?.marmaraSstC).toBeCloseTo(13.4, 1);
      }

      // 3D. L1 (Bellek) + L2 (`localStorage`) + L3 (`snapshot-store` Disk) Çapraz Önbellek Yalıtımı
      const l2Storage = createMemoryStorageMock();

      for (const spec of targetSpecs) {
        const b = bundlesByKey.get(spec.key)!;
        const m = modelsByKey.get(spec.key)!;
        writeCachedWeatherBundle(b, AUDIT_FIXED_NOW_MS);
        writeCachedModelsBundle(m, AUDIT_FIXED_NOW_MS);
        writeCachedWeatherBundle(b, AUDIT_FIXED_NOW_MS, l2Storage);
        writeCachedModelsBundle(m, AUDIT_FIXED_NOW_MS, l2Storage);
      }
      flushPendingClientCacheWritesSync();
      flushAllPendingSnapshotsSync();

      // 20 x 20 tam Bursa lokasyon uyumluluk matrisi (19 katalog + Çekirge): köşegen dışı 380 çiftin TAMAMI `false`!
      const all20BursaLocations: GeoLocation[] = [
        ...getTrCatalogByProvince("TR-16").map((e) => ({
          id: e.id,
          name: e.name,
          district: e.kind === "province_center" ? undefined : e.name,
          provinceCode: "TR-16",
          country: "Türkiye",
          lat: e.lat,
          lon: e.lon,
          elevation: e.elevationM
        })),
        { ...BURSA_CEKIRGE_FOOTHILL_LOC }
      ];
      expect(all20BursaLocations).toHaveLength(20);
      for (let i = 0; i < all20BursaLocations.length; i++) {
        for (let j = 0; j < all20BursaLocations.length; j++) {
          const compat = isClientCacheLocationCompatible(
            all20BursaLocations[i],
            all20BursaLocations[j],
            "TR-16"
          );
          expect(
            compat,
            `Cross-cache collision between ${all20BursaLocations[i].id} and ${all20BursaLocations[j].id}`
          ).toBe(i === j);
        }
      }

      // L1 bellekten eşzamanlı geri okuma: Her lokasyon YALNIZCA kendi paketini döndürür
      for (const spec of targetSpecs) {
        const expectedBundle = bundlesByKey.get(spec.key)!;
        const expectedModels = modelsByKey.get(spec.key)!;

        const l1Hit = readCachedWeatherBundleSync(spec.loc, AUDIT_FIXED_NOW_MS);
        expect(l1Hit).not.toBeNull();
        expect(l1Hit!.location.id).toBe(spec.loc.id);
        expect(l1Hit!.location.elevation).toBe(spec.expectedElev);
        expect(l1Hit!.current.temperature).toBe(expectedBundle.current.temperature);
        expect(l1Hit!.hybrid.engineVersion).toBe(expectedBundle.hybrid.engineVersion);

        const l1ModelHit = readCachedModelsBundleSync(
          spec.loc.lat,
          spec.loc.lon,
          AUDIT_FIXED_NOW_MS,
          {
            id: spec.loc.id,
            district: spec.loc.district,
            name: spec.loc.name,
            provinceCode: "TR-16",
            elevation: spec.expectedElev
          }
        );
        expect(l1ModelHit).not.toBeNull();
        expect(l1ModelHit!.elevation).toBe(spec.expectedElev);
        expect(l1ModelHit!.temp2m[0]?.ecmwfIfs).toBe(expectedModels.temp2m[0]?.ecmwfIfs);
      }

      // L1 oturumu tamamen temizle -> L2 `localStorage` kasasından soğuk hidrasyon kontrolü
      clearClientForecastSessionForTests();
      for (const spec of targetSpecs) {
        const expectedBundle = bundlesByKey.get(spec.key)!;
        const l2Hit = readCachedWeatherBundleSync(spec.loc, AUDIT_FIXED_NOW_MS, {
          storage: l2Storage
        });
        expect(l2Hit).not.toBeNull();
        expect(l2Hit!.location.id).toBe(spec.loc.id);
        expect(l2Hit!.location.elevation).toBe(spec.expectedElev);
        expect(l2Hit!.current.temperature).toBe(expectedBundle.current.temperature);
        expect(l2Hit!.hybrid.engineVersion).toBe(expectedBundle.hybrid.engineVersion);
      }

      // L3 Sunucu Disk Kasası (`snapshot-store` `.data/bursa-tr16/snapshots.json`) soğuk yeniden başlatma kontrolü
      expect(fs.existsSync(resolveSnapshotVaultShardPath("TR-16"))).toBe(true);
      evictSnapshotMemoryForTests();

      for (const spec of targetSpecs) {
        const expectedBundle = bundlesByKey.get(spec.key)!;
        const expectedModels = modelsByKey.get(spec.key)!;

        const diskWeatherHit = getWeatherSnapshotFromDisk(
          spec.loc.lat,
          spec.loc.lon,
          AUDIT_FIXED_NOW_MS,
          {
            provinceCode: "TR-16",
            elevationM: spec.expectedElev,
            id: spec.loc.id,
            district: spec.key === "bursa" ? undefined : spec.loc.district
          }
        );
        expect(diskWeatherHit, `Missing L3 snapshot for ${spec.key}`).not.toBeNull();
        expect(diskWeatherHit!.bundle.location.elevation).toBe(spec.expectedElev);
        expect(diskWeatherHit!.bundle.current.temperature).toBe(
          expectedBundle.current.temperature
        );
        expect(diskWeatherHit!.bundle.hybrid.engineVersion).toBe(
          expectedBundle.hybrid.engineVersion
        );
        if (spec.key === "bursa") {
          expect(diskWeatherHit!.pinned).toBe(true);
        }

        const diskModelHit = getModelsSnapshotFromDisk(
          spec.loc.lat,
          spec.loc.lon,
          AUDIT_FIXED_NOW_MS,
          {
            provinceCode: "TR-16",
            elevationM: spec.expectedElev,
            id: spec.loc.id,
            district: spec.key === "bursa" ? undefined : spec.loc.district
          }
        );
        expect(diskModelHit, `Missing L3 models snapshot for ${spec.key}`).not.toBeNull();
        expect(diskModelHit!.models.elevation).toBe(spec.expectedElev);
        expect(diskModelHit!.models.temp2m[0]?.ecmwfIfs).toBe(
          expectedModels.temp2m[0]?.ecmwfIfs
        );

        // Düşmanca çapraz-rakım / çapraz-kimlik yoklaması: Aynı koordinatta yanlış rakım veya yanlış ilçe ID'si ASLA eşleşmez!
        const wrongElevProbe = getWeatherSnapshotFromDisk(
          spec.loc.lat,
          spec.loc.lon,
          AUDIT_FIXED_NOW_MS,
          {
            provinceCode: "TR-16",
            elevationM: spec.expectedElev + 250,
            id: spec.loc.id,
            district: spec.key === "bursa" ? undefined : spec.loc.district
          }
        );
        expect(wrongElevProbe).toBeNull();

        const wrongIdProbe = readCachedWeatherBundleSync(
          {
            ...spec.loc,
            id: spec.key === "uludag" ? "bursa-tr" : "bursa-uludag-tr",
            elevation: spec.key === "uludag" ? 100 : 1850
          },
          AUDIT_FIXED_NOW_MS,
          { storage: l2Storage }
        );
        expect(wrongIdProbe).toBeNull();
      }

      // 3E. `resolveBursaDistrictProfile` doğrulaması: İç/Dış halka ve su kütlesi sözleşmeleri
      //     (Uludağ 1850 m: Cryosphere v6.2 Karar 1A Alpin Çift-Deniz DEK; İnegöl/Keles strictly [])
      expect(resolveBursaDistrictProfile("bursa-uludag-tr").waterBodies).toEqual([
        "MARMARA_SEA"
      ]);
      expect(resolveBursaDistrictProfile("tr-16-inegol").waterBodies).toEqual([]);
      expect(resolveBursaDistrictProfile("tr-16-keles").waterBodies).toEqual([]);
      expect(resolveBursaDistrictProfile("tr-16-mudanya").waterBodies).toEqual([
        "MARMARA_SEA"
      ]);
      expect(resolveBursaDistrictProfile("bursa-cekirge-tr").ring).toBe("INNER_EMOS");
      expect(resolveBursaDistrictProfile("bursa-uludag-tr").ring).toBe("OUTER_SYNOPTIC");
      expect(resolveBursaDistrictProfile("tr-16-inegol").ring).toBe("OUTER_SYNOPTIC");
    },
    30_000
  );

  it("4. Red-Team Adli Sınır Vaka Kanıtları: `reanchorWeatherBundleToNow` Kuru-Gün Kar Sınırı Asimetrisi (`lib/forecast-resilience.ts:322`) & Ters-Geocode `name=Bursa + district=Yıldırım` Kutu Kenetlemesi (`lib/weather-client.ts:257`)", async () => {
    vi.stubGlobal("fetch", createDeterministicBursaChaosFetch(AUDIT_FIXED_NOW_MS));

    // Adli Kanıt A: `lib/weather.ts:7368-7381` kuru günde `isSnowLinePhysicallyRelevant` kapısıyla `lowest15dSnowLineM === null` üretirken,
    // `lib/forecast-resilience.ts:322-325` (`rebuildSnowAndLightningSummary`) kapıyı atlayarak kuru `minSnowLineM` değerini döndürür.
    const liveDryBundle = await fetchWeatherBundle({ ...BURSA_CANONICAL_CENTER_LOC });
    expect(liveDryBundle.snowAndLightning?.hasAnySnow15d).toBe(false);
    expect(liveDryBundle.snowAndLightning?.lowest15dSnowLineM).toBeNull();

    const reanchoredSameInstant = reanchorWeatherBundleToNow(
      liveDryBundle,
      AUDIT_FIXED_NOW_MS,
      {
        status: "live",
        sourceTier: "live",
        cachedAtMs: AUDIT_FIXED_NOW_MS,
        modelsRespondedCount: liveDryBundle.hybrid.activeModels.length
      }
    );
    const hasDryExtendedSnowLine = liveDryBundle.daily.some(
      (d) => d.minSnowLineM !== null && d.minSnowLineM !== undefined
    );
    expect(hasDryExtendedSnowLine).toBe(true);
    expect(reanchoredSameInstant.snowAndLightning?.lowest15dSnowLineM).toBeNull();

    // Adli Kanıt B (Kapatıldı): Hem katalog ID'li `bursa-yildirim-tr` hem de ters-geocode kaynaklı
    // `id: ""` + `name: "Bursa"` + `district: "Yıldırım"` (`40.1919, 29.1086, 147 m`) / `district: "Osmangazi"` (`205 m`)
    // girdileri kendi gerçek koordinat ve rakımını %100 korur (WMO 17116 100 m kutusuna kenetlenmez!).
    const curatedYildirim = normalizeCanonicalBursaLocation({
      id: "bursa-yildirim-tr",
      name: "Yıldırım",
      district: "Yıldırım",
      country: "Türkiye",
      lat: 40.1919,
      lon: 29.1086,
      elevation: 147
    });
    expect(curatedYildirim.lat).toBeCloseTo(40.1919, 4);
    expect(curatedYildirim.elevation).toBe(147);

    const reverseGeocodedYildirim = normalizeCanonicalBursaLocation({
      id: "",
      name: "Bursa",
      district: "Yıldırım",
      country: "Türkiye",
      lat: 40.1919,
      lon: 29.1086,
      elevation: 147
    });
    expect(reverseGeocodedYildirim.lat).toBeCloseTo(40.1919, 4);
    expect(reverseGeocodedYildirim.elevation).toBe(147);
    expect(reverseGeocodedYildirim.district).toBe("Yıldırım");
  });
});
