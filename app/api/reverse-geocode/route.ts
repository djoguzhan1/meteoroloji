import { NextRequest, NextResponse } from "next/server";
import { ATMOS_HTTP_USER_AGENT } from "@/lib/bursa-mesh";
import {
  findNearestTrCatalogEntry,
  foldTrCatalog,
  getTrProvinceCenterEntry
} from "@/lib/provinces/catalog-1102";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "@/lib/provinces/geo-adm1-resolver";
import type {
  CatalogLocationEntry,
  ProvinceCode,
  TrProvinceCode
} from "@/lib/provinces/types";
import { BURSA_CURATED_LOCATIONS } from "@/lib/weather-client";
import type { GeoLocation } from "@/lib/weather-types";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 256;
const DEM_TIMEOUT_MS = 3500;
const BDC_TR_TIMEOUT_MS = 3500;
const BDC_GLOBAL_TIMEOUT_MS = 5000;
const CURATED_SNAP_MAX_KM = 2.2;
const CURATED_DEM_MAX_DELTA_M = 90;

export interface ReverseGeocodePayload {
  id?: string;
  name: string;
  admin1?: string;
  district?: string;
  provinceCode?: ProvinceCode;
  country: string;
  countryCode?: string;
  elevation?: number;
  timezone?: string;
}

const BURSA_CURATED_BY_ID: ReadonlyMap<string, GeoLocation> = new Map(
  BURSA_CURATED_LOCATIONS.map((loc) => [loc.id, loc])
);

const REJECTED_TR_REGION_LABELS = new Set<string>([
  "marmara",
  "marmara bolgesi",
  "marmara region",
  "ege",
  "ege bolgesi",
  "aegean",
  "aegean region",
  "akdeniz",
  "akdeniz bolgesi",
  "mediterranean",
  "mediterranean region",
  "ic anadolu",
  "ic anadolu bolgesi",
  "central anatolia",
  "central anatolia region",
  "karadeniz",
  "karadeniz bolgesi",
  "black sea",
  "black sea region",
  "dogu anadolu",
  "dogu anadolu bolgesi",
  "eastern anatolia",
  "eastern anatolia region",
  "guneydogu anadolu",
  "guneydogu anadolu bolgesi",
  "southeastern anatolia",
  "southeastern anatolia region",
  "trakya",
  "thrace",
  "anadolu",
  "anatolia",
  "turkiye",
  "turkey"
]);

const reverseGeocodeCache = new Map<
  string,
  { value: ReverseGeocodePayload; expiresAt: number }
>();

export function resetReverseGeocodeCacheForTests(): void {
  reverseGeocodeCache.clear();
}

export function readReverseGeocodeCache(
  lat: number,
  lon: number,
  nowMs = Date.now()
): ReverseGeocodePayload | null {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const hit = reverseGeocodeCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= nowMs) {
    reverseGeocodeCache.delete(key);
    return null;
  }
  // Refresh LRU order
  reverseGeocodeCache.delete(key);
  reverseGeocodeCache.set(key, hit);
  return hit.value;
}

export function writeReverseGeocodeCache(
  lat: number,
  lon: number,
  value: ReverseGeocodePayload,
  nowMs = Date.now()
): void {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (reverseGeocodeCache.has(key)) {
    reverseGeocodeCache.delete(key);
  } else if (reverseGeocodeCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = reverseGeocodeCache.keys().next().value;
    if (oldestKey !== undefined) reverseGeocodeCache.delete(oldestKey);
  }
  reverseGeocodeCache.set(key, {
    value,
    expiresAt: nowMs + CACHE_TTL_MS
  });
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const sinLat = Math.sin(dLat * 0.5);
  const sinLon = Math.sin(dLon * 0.5);
  const a =
    sinLat * sinLat +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLon * sinLon;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchGlo90DemElevationM(
  lat: number,
  lon: number
): Promise<number | null> {
  try {
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": ATMOS_HTTP_USER_AGENT
      },
      cache: "no-store",
      signal: AbortSignal.timeout(DEM_TIMEOUT_MS)
    });
    if (!res.ok) return null;
    const data = await res.json();
    const rawVal = Array.isArray(data?.elevation)
      ? data.elevation[0]
      : data?.elevation;
    if (
      typeof rawVal === "number" &&
      Number.isFinite(rawVal) &&
      rawVal >= -500 &&
      rawVal <= 9000
    ) {
      return Math.round(rawVal);
    }
    return null;
  } catch {
    return null;
  }
}

interface BigDataCloudReverseResult {
  city?: string;
  locality?: string;
  principalSubdivision?: string;
  countryName?: string;
  countryCode?: string;
}

async function fetchBigDataCloudReverse(
  lat: number,
  lon: number,
  timeoutMs: number
): Promise<BigDataCloudReverseResult | null> {
  try {
    const url = new URL(
      "https://api.bigdatacloud.net/data/reverse-geocode-client"
    );
    url.searchParams.set("latitude", lat.toFixed(4));
    url.searchParams.set("longitude", lon.toFixed(4));
    url.searchParams.set("localityLanguage", "tr");

    const res = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        "User-Agent": ATMOS_HTTP_USER_AGENT
      },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object") return null;
    return data as BigDataCloudReverseResult;
  } catch {
    return null;
  }
}

interface NearestCuratedMatch {
  id: string;
  name: string;
  rawEntryName: string;
  admin1: string;
  district?: string;
  elevationM: number;
  kind: CatalogLocationEntry["kind"];
  distKm: number;
}

function findNearestProvinceCatalogCandidate(
  lat: number,
  lon: number,
  provinceCode: TrProvinceCode
): NearestCuratedMatch | null {
  const provinceName = TR_PROVINCE_NAMES_BY_CODE[provinceCode];
  const entry = findNearestTrCatalogEntry(lat, lon, {
    provinceCode,
    maxDistKm: 35
  });

  let best: NearestCuratedMatch | null = null;
  if (entry) {
    const distKm = haversineKm(lat, lon, entry.lat, entry.lon);
    const curatedBursa =
      provinceCode === "TR-16" ? BURSA_CURATED_BY_ID.get(entry.id) : undefined;
    if (curatedBursa) {
      best = {
        id: curatedBursa.id,
        name: curatedBursa.name,
        rawEntryName: entry.name,
        admin1: curatedBursa.admin1 ?? provinceName,
        district:
          curatedBursa.district ??
          (entry.kind !== "province_center" ? entry.name : undefined),
        elevationM: curatedBursa.elevation ?? entry.elevationM,
        kind: entry.kind,
        distKm
      };
    } else {
      best = {
        id: entry.id,
        name: entry.name,
        rawEntryName: entry.name,
        admin1: provinceName,
        district: entry.kind !== "province_center" ? entry.name : undefined,
        elevationM: entry.elevationM,
        kind: entry.kind,
        distKm
      };
    }
  }

  if (provinceCode === "TR-16") {
    for (let i = 0; i < BURSA_CURATED_LOCATIONS.length; i++) {
      const c = BURSA_CURATED_LOCATIONS[i];
      const d = haversineKm(lat, lon, c.lat, c.lon);
      if (d <= 35 && (best === null || d < best.distKm)) {
        best = {
          id: c.id,
          name: c.name,
          rawEntryName: c.district ?? c.name,
          admin1: c.admin1 ?? "Bursa",
          district: c.district,
          elevationM: c.elevation ?? 100,
          kind:
            c.id === "bursa-tr"
              ? "province_center"
              : c.id === "bursa-uludag-tr"
                ? "summit_ski"
                : "district",
          distKm: d
        };
      }
    }
  }

  return best;
}

function cleanTurkishLocalityCandidate(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/\b(?:Province|İli|Valiliği|Merkez\s+İlçesi)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.includes("°")) return null;
  const folded = foldTrCatalog(cleaned);
  if (
    !folded ||
    REJECTED_TR_REGION_LABELS.has(folded) ||
    /\b(?:bolgesi|region)\b/.test(folded)
  ) {
    return null;
  }
  return cleaned;
}

function buildOffCenterTurkishName(opts: {
  provinceName: string;
  nearest: NearestCuratedMatch | null;
  bdc: BigDataCloudReverseResult | null;
  demElev: number | null;
  lat: number;
  lon: number;
}): string {
  const { provinceName, nearest, bdc, demElev, lat, lon } = opts;
  const provFolded = foldTrCatalog(provinceName);
  const bdcLocality = cleanTurkishLocalityCandidate(bdc?.locality);
  const bdcCity = cleanTurkishLocalityCandidate(bdc?.city);
  const bdcCandidate = bdcLocality ?? bdcCity;

  const isHighSlopeDivergence =
    nearest !== null &&
    demElev !== null &&
    Math.abs(demElev - nearest.elevationM) > CURATED_DEM_MAX_DELTA_M;

  if (bdcCandidate) {
    const candFolded = foldTrCatalog(bdcCandidate);
    const matchesProvinceCenter = candFolded === provFolded;
    const matchesNearestCenter =
      nearest !== null &&
      (candFolded === foldTrCatalog(nearest.rawEntryName) ||
        candFolded === foldTrCatalog(nearest.name));

    if (!matchesProvinceCenter && (!matchesNearestCenter || !isHighSlopeDivergence)) {
      return bdcCandidate;
    }
  }

  if (nearest) {
    const cleanBase = nearest.rawEntryName.replace(/\s*\(.*?\)\s*/g, "").trim();
    if (nearest.kind === "summit_ski") {
      return `${cleanBase} Yamacı`;
    }
    if (
      demElev !== null &&
      demElev - nearest.elevationM >= 200
    ) {
      return `${cleanBase} Yüksek Kesim`;
    }
    if (nearest.kind === "district") {
      return `${cleanBase} Çevresi`;
    }
    return `${provinceName} Çevresi`;
  }

  return `${provinceName} (${lat.toFixed(2)}°, ${lon.toFixed(2)}°)`;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const latRaw = searchParams.get("lat");
  const lonRaw = searchParams.get("lon");

  if (
    latRaw === null ||
    latRaw.trim() === "" ||
    lonRaw === null ||
    lonRaw.trim() === ""
  ) {
    return NextResponse.json({ error: "Geçersiz koordinat." }, { status: 400 });
  }

  const lat = Number(latRaw);
  const lon = Number(lonRaw);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return NextResponse.json({ error: "Geçersiz koordinat." }, { status: 400 });
  }

  const cached = readReverseGeocodeCache(lat, lon);
  if (cached) {
    const headers: Record<string, string> = {
      "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600",
      "X-Atmos-Cache": "HIT"
    };
    if (cached.provinceCode) {
      headers["X-Atmos-Province"] = cached.provinceCode;
    }
    return NextResponse.json(cached, { headers });
  }

  const resolved = resolveProvinceCode({ lat, lon });

  // 1) Türkiye içi (TR-01 .. TR-81): 1,102 Ulusal Katalog + GLO-90 DEM + Sıfır Merkez Çarpışması
  if (resolved.provinceCode !== "GLOBAL") {
    const trCode = resolved.provinceCode;
    const provinceName = TR_PROVINCE_NAMES_BY_CODE[trCode];
    const nearest = findNearestProvinceCatalogCandidate(lat, lon, trCode);
    const isCloseToCurated =
      nearest !== null && nearest.distKm <= CURATED_SNAP_MAX_KM;

    if (isCloseToCurated && nearest !== null) {
      const demElev = await fetchGlo90DemElevationM(lat, lon);
      const withinDemGate =
        demElev === null ||
        Math.abs(demElev - nearest.elevationM) <= CURATED_DEM_MAX_DELTA_M;

      if (withinDemGate) {
        const curatedPayload: ReverseGeocodePayload = {
          id: nearest.id,
          name: nearest.name,
          admin1: nearest.admin1,
          ...(nearest.district ? { district: nearest.district } : {}),
          provinceCode: trCode,
          country: "Türkiye",
          countryCode: "TR",
          elevation: nearest.elevationM,
          timezone: "Europe/Istanbul"
        };

        writeReverseGeocodeCache(lat, lon, curatedPayload);
        return NextResponse.json(curatedPayload, {
          headers: {
            "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600",
            "X-Atmos-Cache": "MISS",
            "X-Atmos-Province": trCode
          }
        });
      }

      // Steep terrain divergence within <= 2.2 km (|demElev - entry.elevationM| > 90 m)
      const bdc = await fetchBigDataCloudReverse(lat, lon, BDC_TR_TIMEOUT_MS);
      const slopePayload: ReverseGeocodePayload = {
        id: `coord_${lat.toFixed(3)}_${lon.toFixed(3)}`,
        name: buildOffCenterTurkishName({
          provinceName,
          nearest,
          bdc,
          demElev,
          lat,
          lon
        }),
        admin1: provinceName,
        ...(nearest.district ? { district: nearest.district } : {}),
        provinceCode: trCode,
        country: "Türkiye",
        countryCode: "TR",
        elevation: demElev,
        timezone: "Europe/Istanbul"
      };

      writeReverseGeocodeCache(lat, lon, slopePayload);
      return NextResponse.json(slopePayload, {
        headers: {
          "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600",
          "X-Atmos-Cache": "MISS",
          "X-Atmos-Province": trCode
        }
      });
    }

    // Off-center / mountain flank / plateau / rural click (> 2.2 km or no entry within 35 km)
    const [demElev, bdc] = await Promise.all([
      fetchGlo90DemElevationM(lat, lon),
      fetchBigDataCloudReverse(lat, lon, BDC_TR_TIMEOUT_MS)
    ]);

    const fallbackCatalogElev =
      nearest?.elevationM ?? getTrProvinceCenterEntry(trCode)?.elevationM;
    const finalElevation = demElev !== null ? demElev : fallbackCatalogElev;
    const bdcCleanDistrict = cleanTurkishLocalityCandidate(bdc?.city);
    const resolvedDistrict =
      nearest?.district ??
      (bdcCleanDistrict &&
      foldTrCatalog(bdcCleanDistrict) !== foldTrCatalog(provinceName)
        ? bdcCleanDistrict
        : undefined);

    const ruralPayload: ReverseGeocodePayload = {
      id: `coord_${lat.toFixed(3)}_${lon.toFixed(3)}`,
      name: buildOffCenterTurkishName({
        provinceName,
        nearest,
        bdc,
        demElev,
        lat,
        lon
      }),
      admin1: provinceName,
      ...(resolvedDistrict ? { district: resolvedDistrict } : {}),
      provinceCode: trCode,
      country: "Türkiye",
      countryCode: "TR",
      ...(finalElevation !== undefined ? { elevation: finalElevation } : {}),
      timezone: "Europe/Istanbul"
    };

    if (demElev !== null) {
      writeReverseGeocodeCache(lat, lon, ruralPayload);
    }

    return NextResponse.json(ruralPayload, {
      headers: {
        "Cache-Control":
          demElev !== null
            ? "public, s-maxage=900, stale-while-revalidate=3600"
            : "no-store",
        "X-Atmos-Cache": "MISS",
        "X-Atmos-Province": trCode
      }
    });
  }

  // 2) GLOBAL: BigDataCloud + paralel GLO-90 DEM zenginleştirmesi
  const [bdc, demElev] = await Promise.all([
    fetchBigDataCloudReverse(lat, lon, BDC_GLOBAL_TIMEOUT_MS),
    fetchGlo90DemElevationM(lat, lon)
  ]);

  if (bdc) {
    const city =
      bdc.city ||
      bdc.locality ||
      bdc.principalSubdivision ||
      bdc.countryName ||
      `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
    const country = bdc.countryName || (city.includes("°") ? "Açık Deniz" : "");

    const payload: ReverseGeocodePayload = {
      id: `coord_${lat.toFixed(3)}_${lon.toFixed(3)}`,
      name: String(city),
      admin1: bdc.principalSubdivision
        ? String(bdc.principalSubdivision)
        : undefined,
      provinceCode: "GLOBAL",
      country: String(country),
      countryCode: bdc.countryCode
        ? String(bdc.countryCode).toUpperCase()
        : undefined,
      ...(demElev !== null ? { elevation: demElev } : {})
    };

    writeReverseGeocodeCache(lat, lon, payload);

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=3600",
        "X-Atmos-Cache": "MISS",
        "X-Atmos-Province": "GLOBAL"
      }
    });
  }

  return NextResponse.json(
    {
      id: `coord_${lat.toFixed(3)}_${lon.toFixed(3)}`,
      name: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
      provinceCode: "GLOBAL",
      country: "Koordinat",
      ...(demElev !== null ? { elevation: demElev } : {})
    } satisfies ReverseGeocodePayload,
    {
      headers: {
        "Cache-Control": "no-store",
        "X-Atmos-Province": "GLOBAL"
      }
    }
  );
}
