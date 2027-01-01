import { ATMOS_HTTP_USER_AGENT } from "./bursa-mesh";
import { areLocationsEquivalent } from "./forecast-resilience";
import {
  parseLocationCookieValue,
  parseLocationFromSearchParams
} from "./location-url";
import {
  findNearestTrCatalogEntry,
  foldTrCatalog,
  getTrCatalogByProvince,
  getTrCatalogEntryById,
  searchTrNationalCatalog,
  TR_NATIONAL_CATALOG
} from "./provinces/catalog-1102";
import {
  resolveProvinceCode,
  TR_PROVINCE_NAMES_BY_CODE
} from "./provinces/geo-adm1-resolver";
import {
  isTrProvinceCode,
  isValidProvinceCode,
  type CatalogLocationEntry
} from "./provinces/types";
import {
  BURSA_CURATED_LOCATIONS,
  canonicalizeStationIdentity,
  DEFAULT_LOCATION,
  GLOBE_CITIES
} from "./weather-client";
import type { GeoLocation } from "./weather-types";

type CacheItem = {
  results: GeoLocation[];
  expiresAt: number;
  staleUntil: number;
};

const MAX_GEO_CACHE_ENTRIES = 512;
const geoCache = new Map<string, CacheItem>();
export const GEO_TTL_MS = 60 * 60 * 1000; // 1 hour
export const GEO_STALE_MS = 48 * 60 * 60 * 1000; // 48 hours

const BURSA_CURATED_BY_ID: ReadonlyMap<string, GeoLocation> = new Map(
  BURSA_CURATED_LOCATIONS.map((loc) => [loc.id, loc])
);

function padPlate(plate: number): string {
  return plate < 10 ? `0${plate}` : String(plate);
}

function slugifyCatalogToken(raw: string): string {
  return foldTrCatalog(raw).replace(/\s+/g, "-");
}

/**
 * Fast O(1) lookup table over the 1,102-entry national catalog supporting both canonical IDs
 * (`tr-41-gebze`, `tr-38-erciyes-zirve`, `bursa-uludag-tr`) and deterministic alias slugs
 * (such as `tr-38-erciyes-kayak` -> Tekir Kapı 2,215 m / Erciyes Kayak Merkezi).
 */
const TR_CATALOG_BY_EXTENDED_ID: ReadonlyMap<string, CatalogLocationEntry> = (() => {
  const map = new Map<string, CatalogLocationEntry>();

  for (let i = 0; i < TR_NATIONAL_CATALOG.length; i++) {
    const entry = TR_NATIONAL_CATALOG[i];
    map.set(entry.id.toLowerCase(), entry);
  }

  // Curated Tekir Kapı ski-gate alias (`tr-38-erciyes-kayak`, 2215 m per TR-38 physical spec)
  const erciyesBase = getTrCatalogEntryById("tr-38-erciyes-zirve");
  if (erciyesBase) {
    map.set(
      "tr-38-erciyes-kayak",
      Object.freeze({
        ...erciyesBase,
        id: "tr-38-erciyes-kayak",
        elevationM: 2215
      })
    );
  }

  for (let i = 0; i < TR_NATIONAL_CATALOG.length; i++) {
    const entry = TR_NATIONAL_CATALOG[i];
    const platePadded = padPlate(entry.plateNumber);
    const naturalSlug = slugifyCatalogToken(entry.name);
    if (naturalSlug) {
      const naturalId = `tr-${platePadded}-${naturalSlug}`;
      if (!map.has(naturalId)) {
        map.set(naturalId, entry);
      }
      if (entry.kind === "province_center") {
        const centerMerkezId = `tr-${platePadded}-${naturalSlug}-merkez`;
        if (!map.has(centerMerkezId)) {
          map.set(centerMerkezId, entry);
        }
        const legacyTrId = `${naturalSlug}-tr`;
        if (!map.has(legacyTrId)) {
          map.set(legacyTrId, entry);
        }
      }
    }
    if (entry.aliases) {
      for (let a = 0; a < entry.aliases.length; a++) {
        const rawAlias = entry.aliases[a].trim();
        if (!rawAlias) continue;
        const lowerAlias = rawAlias.toLowerCase();
        if (
          (lowerAlias.startsWith("tr-") ||
            lowerAlias.startsWith("bursa-") ||
            (entry.kind === "province_center" && lowerAlias.endsWith("-tr"))) &&
          !map.has(lowerAlias)
        ) {
          map.set(lowerAlias, entry);
        }
        const aliasSlug = slugifyCatalogToken(rawAlias);
        if (aliasSlug) {
          const aliasId = `tr-${platePadded}-${aliasSlug}`;
          if (!map.has(aliasId)) {
            map.set(aliasId, entry);
          }
        }
      }
    }
  }

  return map;
})();

export function resolveTrCatalogEntryById(
  id: string | null | undefined
): CatalogLocationEntry | undefined {
  if (!id || typeof id !== "string") return undefined;
  const trimmed = id.trim();
  if (!trimmed) return undefined;
  return (
    getTrCatalogEntryById(trimmed) ??
    TR_CATALOG_BY_EXTENDED_ID.get(trimmed.toLowerCase())
  );
}

export function resetGeocodeCacheForTests(): void {
  geoCache.clear();
}

function setGeoCacheBounded(key: string, value: CacheItem): void {
  if (geoCache.has(key)) {
    geoCache.delete(key);
  } else if (geoCache.size >= MAX_GEO_CACHE_ENTRIES) {
    const oldestKey = geoCache.keys().next().value;
    if (oldestKey !== undefined) {
      geoCache.delete(oldestKey);
    }
  }
  geoCache.set(key, value);
}

function normQuery(s: string): string {
  return foldTrCatalog(s);
}

function isTurkishOrEmptyCountryHint(hintNorm: string): boolean {
  if (!hintNorm) return true;
  return (
    hintNorm === "tr" ||
    hintNorm === "tur" ||
    hintNorm === "turkiye" ||
    hintNorm === "turkey"
  );
}

function matchesCountryHint(loc: GeoLocation, hintNorm: string): boolean {
  if (!hintNorm) return true;
  const cc = normQuery(loc.countryCode ?? "");
  const country = normQuery(loc.country ?? "");
  if (hintNorm.length === 2) {
    return cc === hintNorm;
  }
  return country.includes(hintNorm) || cc === hintNorm;
}

function stampLocationProvinceCode(loc: GeoLocation): GeoLocation {
  if (loc.provinceCode && isValidProvinceCode(loc.provinceCode)) {
    const resolved = resolveProvinceCode({
      lat: loc.lat,
      lon: loc.lon,
      admin1: loc.admin1,
      countryCode: loc.countryCode,
      explicitProvinceCode: loc.provinceCode
    });
    return {
      ...loc,
      provinceCode: resolved.provinceCode
    };
  }
  const resolved = resolveProvinceCode({
    lat: loc.lat,
    lon: loc.lon,
    admin1: loc.admin1,
    countryCode: loc.countryCode
  });
  return {
    ...loc,
    provinceCode: resolved.provinceCode
  };
}

interface PreindexedGeoItem {
  readonly location: GeoLocation;
  readonly nameNorm: string;
  readonly admin1Norm: string;
  readonly countryNorm: string;
  readonly ccNorm: string;
  readonly idHeadNorm: string;
}

const PREINDEXED_BURSA_CURATED: readonly PreindexedGeoItem[] =
  BURSA_CURATED_LOCATIONS.map((raw) => {
    const location: GeoLocation = {
      ...canonicalizeStationIdentity(raw),
      provinceCode: "TR-16"
    };
    return {
      location,
      nameNorm: normQuery(location.name),
      admin1Norm: normQuery(location.admin1 ?? ""),
      countryNorm: "turkiye",
      ccNorm: "tr",
      idHeadNorm: normQuery(location.id.split("-")[0] ?? "")
    };
  });

const PREINDEXED_GLOBE_CITIES: readonly PreindexedGeoItem[] = GLOBE_CITIES.map(
  (raw) => {
    const canonical = canonicalizeStationIdentity(raw);
    const ccUpper = (canonical.countryCode ?? "").toUpperCase();
    const location: GeoLocation =
      ccUpper && ccUpper !== "TR"
        ? { ...canonical, provinceCode: "GLOBAL" }
        : stampLocationProvinceCode(canonical);
    return {
      location,
      nameNorm: normQuery(location.name),
      admin1Norm: normQuery(location.admin1 ?? ""),
      countryNorm: normQuery(location.country ?? ""),
      ccNorm: normQuery(location.countryCode ?? ""),
      idHeadNorm: normQuery(location.id.split("-")[0] ?? "")
    };
  }
);

function catalogEntryToGeoLocation(entry: CatalogLocationEntry): GeoLocation {
  const curatedBursa = BURSA_CURATED_BY_ID.get(entry.id);
  if (curatedBursa) {
    return {
      ...curatedBursa,
      provinceCode: "TR-16",
      ...(entry.kind !== "province_center" ? { district: entry.name } : {})
    };
  }

  let admin1: string;
  if (entry.kind === "province_center") {
    admin1 = entry.wmoId
      ? `${entry.provinceName} · Merkez (WMO ${entry.wmoId})`
      : `${entry.provinceName} · Merkez`;
  } else if (entry.kind === "summit_ski") {
    admin1 = entry.mgmSondurumIstNo
      ? `${entry.provinceName} · Zirve / Kayak (MGM ${entry.mgmSondurumIstNo})`
      : `${entry.provinceName} · Zirve / Kayak`;
  } else {
    admin1 = entry.mgmSondurumIstNo
      ? `${entry.provinceName} (MGM ${entry.mgmSondurumIstNo})`
      : entry.provinceName;
  }

  return {
    id: entry.id,
    name: entry.name,
    admin1,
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

function isGenericCoordinateId(id: string | undefined): boolean {
  if (!id) return true;
  const trimmed = id.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("coord_")) return true;
  return /^-?\d+(?:\.\d+)?_-?\d+(?:\.\d+)?$/.test(trimmed);
}

/**
 * Enriches URL (`?lat=...&lon=...`) and `atmos_loc` cookie locations against the 1,102-entry
 * national catalog without mutating explicit user coordinates or foreign (`GLOBAL`) locations:
 * 1) Known catalog ID (`tr-XX-*` or `bursa-*`) within the same province (`|Δlat| <= 0.05 && |Δlon| <= 0.05`):
 *    backfills missing `elevation`, `district`, `admin1`, `country`, `countryCode`, and `timezone`.
 * 2) Generic coordinate ID (`40.19_29.06`, `coord_*`, etc.) inside `TR-01..TR-81` with missing `elevation`:
 *    backfills `elevationM` and `district` when a verified catalog entry lies within `<= 2.0 km` in the same province.
 */
export function enrichGeoLocationWithTrCatalog(rawLoc: GeoLocation): GeoLocation {
  const stamped = stampLocationProvinceCode(rawLoc);
  if (!stamped.provinceCode || !isTrProvinceCode(stamped.provinceCode)) {
    return stamped;
  }

  const trCode = stamped.provinceCode;
  const hasValidElev =
    typeof stamped.elevation === "number" && Number.isFinite(stamped.elevation);

  const catalogById = resolveTrCatalogEntryById(stamped.id);
  if (
    catalogById &&
    catalogById.provinceCode === trCode &&
    Math.abs(stamped.lat - catalogById.lat) <= 0.05 &&
    Math.abs(stamped.lon - catalogById.lon) <= 0.05
  ) {
    const canonicalEntryLoc = catalogEntryToGeoLocation(catalogById);
    const hasCoordinatePlaceholderName =
      !stamped.name || stamped.name.includes("°");
    return {
      ...stamped,
      name: hasCoordinatePlaceholderName ? canonicalEntryLoc.name : stamped.name,
      admin1: stamped.admin1 || canonicalEntryLoc.admin1,
      ...(stamped.district
        ? { district: stamped.district }
        : canonicalEntryLoc.district
          ? { district: canonicalEntryLoc.district }
          : {}),
      provinceCode: trCode,
      country: stamped.country || "Türkiye",
      countryCode: stamped.countryCode || "TR",
      elevation: hasValidElev ? Math.round(stamped.elevation!) : catalogById.elevationM,
      timezone: stamped.timezone || "Europe/Istanbul"
    };
  }

  if (isGenericCoordinateId(stamped.id)) {
    const toRad = Math.PI / 180;
    const haversineDistKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
      const dLat = (lat2 - lat1) * toRad;
      const dLon = (lon2 - lon1) * toRad;
      const sinLat = Math.sin(dLat * 0.5);
      const sinLon = Math.sin(dLon * 0.5);
      const a =
        sinLat * sinLat +
        Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLon * sinLon;
      return 2 * 6371 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };

    const normStampDistrict = stamped.district ? foldTrCatalog(stamped.district) : "";
    const normStampName =
      stamped.name && !stamped.name.includes("°") ? foldTrCatalog(stamped.name) : "";
    const provinceEntries = getTrCatalogByProvince(trCode);

    let closeCandidates = provinceEntries.filter((entry) => {
      const distKm = haversineDistKm(stamped.lat, stamped.lon, entry.lat, entry.lon);
      if (distKm > 0.5) return false;
      if (hasValidElev && Math.abs(stamped.elevation! - entry.elevationM) > 25) {
        return false;
      }
      if (normStampDistrict) {
        const entryNameNorm = foldTrCatalog(entry.name);
        const aliasMatch = (entry.aliases ?? []).some(
          (al) => foldTrCatalog(al) === normStampDistrict
        );
        if (entry.kind === "province_center") {
          return (
            normStampDistrict === "merkez" ||
            normStampDistrict === foldTrCatalog(entry.provinceName)
          );
        }
        return entryNameNorm === normStampDistrict || aliasMatch;
      }
      return true;
    });

    if (closeCandidates.length > 1 && normStampName) {
      const exactByName = closeCandidates.filter((entry) => {
        const entryNameNorm = foldTrCatalog(entry.name);
        if (normStampDistrict) {
          return entry.kind !== "province_center" && entryNameNorm === normStampName;
        }
        if (entry.kind === "province_center" && foldTrCatalog(entry.provinceName) === normStampName) {
          return true;
        }
        return entryNameNorm === normStampName;
      });
      if (exactByName.length === 1) {
        closeCandidates = exactByName;
      } else if (!normStampDistrict) {
        const centerOnly = exactByName.filter((e) => e.kind === "province_center");
        if (centerOnly.length === 1) {
          closeCandidates = centerOnly;
        }
      }
    }

    if (closeCandidates.length === 1) {
      const nearest = closeCandidates[0];
      const canonicalNear = catalogEntryToGeoLocation(nearest);
      const hasCoordinatePlaceholderName = !stamped.name || stamped.name.includes("°");
      const restoredDistrict =
        stamped.district ||
        (nearest.kind !== "province_center" ? canonicalNear.district ?? nearest.name : undefined);
      return {
        ...stamped,
        id: nearest.id,
        name: hasCoordinatePlaceholderName ? canonicalNear.name : stamped.name,
        admin1:
          stamped.admin1 ||
          canonicalNear.admin1 ||
          TR_PROVINCE_NAMES_BY_CODE[trCode],
        ...(restoredDistrict ? { district: restoredDistrict } : {}),
        provinceCode: trCode,
        country: stamped.country || "Türkiye",
        countryCode: stamped.countryCode || "TR",
        elevation: hasValidElev ? stamped.elevation : nearest.elevationM,
        timezone: stamped.timezone || "Europe/Istanbul"
      };
    }

    if (!hasValidElev) {
      const nearest = findNearestTrCatalogEntry(stamped.lat, stamped.lon, {
        provinceCode: trCode,
        maxDistKm: 2.0
      });
      if (nearest) {
        const canonicalNear = catalogEntryToGeoLocation(nearest);
        const fallbackDistrict =
          stamped.district ||
          (nearest.kind !== "province_center" ? nearest.name : undefined);
        return {
          ...stamped,
          admin1:
            stamped.admin1 ||
            canonicalNear.admin1 ||
            TR_PROVINCE_NAMES_BY_CODE[trCode],
          ...(fallbackDistrict ? { district: fallbackDistrict } : {}),
          provinceCode: trCode,
          country: stamped.country || "Türkiye",
          countryCode: stamped.countryCode || "TR",
          elevation: nearest.elevationM,
          timezone: stamped.timezone || "Europe/Istanbul"
        };
      }
    }
  }

  return stamped;
}

function hasStrongTurkishAnchor(
  query: string,
  entries: readonly CatalogLocationEntry[]
): boolean {
  if (entries.length === 0) return false;
  const qFolded = foldTrCatalog(query);
  if (!qFolded) return false;
  const qTokens = qFolded.split(" ").filter(Boolean);

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const nameFolded = foldTrCatalog(e.name);
    const provFolded = foldTrCatalog(e.provinceName);
    const platePadded = e.plateNumber < 10 ? `0${e.plateNumber}` : String(e.plateNumber);
    const nameWords = nameFolded.split(" ").filter(Boolean);
    const aliasesFolded = (e.aliases ?? []).map(foldTrCatalog);

    const anyPrefixOrExact = qTokens.some(
      (tok) =>
        tok === platePadded ||
        tok === String(e.plateNumber) ||
        nameFolded.startsWith(tok) ||
        provFolded.startsWith(tok) ||
        nameWords.some((w) => w.startsWith(tok)) ||
        aliasesFolded.some((a) => a.startsWith(tok) || a.split(" ").some((aw) => aw.startsWith(tok)))
    );
    if (anyPrefixOrExact) return true;
  }
  return false;
}

function isExactOrCompoundTrCatalogHit(
  query: string,
  entries: readonly CatalogLocationEntry[]
): boolean {
  if (entries.length === 0) return false;
  const qFolded = foldTrCatalog(query);
  if (!qFolded) return false;
  const qTokens = qFolded.split(" ").filter(Boolean);
  const top = entries[0];
  const topName = foldTrCatalog(top.name);
  const topProv = foldTrCatalog(top.provinceName);
  const platePadded = top.plateNumber < 10 ? `0${top.plateNumber}` : String(top.plateNumber);
  const aliases = (top.aliases ?? []).map(foldTrCatalog);

  if (
    qFolded === topName ||
    qFolded === topProv ||
    qFolded === `${topProv} ${topName}` ||
    qFolded === `${platePadded} ${topName}` ||
    qFolded === `${top.plateNumber} ${topName}` ||
    aliases.includes(qFolded)
  ) {
    return true;
  }

  if (qTokens.length >= 1) {
    const topWordPool = new Set<string>([
      ...topName.split(" "),
      ...topProv.split(" "),
      platePadded,
      String(top.plateNumber),
      `tr${platePadded}`,
      "kayak",
      "zirve",
      "merkez",
      ...aliases.flatMap((a) => a.split(" "))
    ]);
    if (qTokens.every((t) => topWordPool.has(t))) {
      return true;
    }
  }

  return false;
}

function matchCuratedBursaLocations(qNorm: string, hintNorm: string): GeoLocation[] {
  if (!qNorm || !isTurkishOrEmptyCountryHint(hintNorm)) return [];
  if (qNorm === "bursa" || qNorm === "bursa merkez") {
    const out: GeoLocation[] = [];
    const lim = Math.min(6, PREINDEXED_BURSA_CURATED.length);
    for (let i = 0; i < lim; i++) {
      out.push(PREINDEXED_BURSA_CURATED[i].location);
    }
    return out;
  }
  const out: GeoLocation[] = [];
  for (let i = 0; i < PREINDEXED_BURSA_CURATED.length; i++) {
    const item = PREINDEXED_BURSA_CURATED[i];
    if (item.nameNorm.includes(qNorm) || item.admin1Norm.includes(qNorm)) {
      out.push(item.location);
    }
  }
  return out;
}

function matchGlobeCities(qNorm: string, hintNorm: string): GeoLocation[] {
  if (!qNorm) return [];
  const out: GeoLocation[] = [];
  for (let i = 0; i < PREINDEXED_GLOBE_CITIES.length; i++) {
    const item = PREINDEXED_GLOBE_CITIES[i];
    if (hintNorm) {
      const hintMatch =
        hintNorm.length === 2
          ? item.ccNorm === hintNorm
          : item.countryNorm.includes(hintNorm) || item.ccNorm === hintNorm;
      if (!hintMatch) continue;
    }
    if (
      item.nameNorm.includes(qNorm) ||
      item.countryNorm.includes(qNorm) ||
      item.idHeadNorm.includes(qNorm)
    ) {
      out.push(item.location);
    }
  }
  return out;
}

function isCuratedTurkishCatalogId(id: string | undefined): boolean {
  if (!id) return false;
  return id.startsWith("bursa-") || id.startsWith("tr-");
}

function deduplicateLocations(list: GeoLocation[]): GeoLocation[] {
  const out: GeoLocation[] = [];
  for (const item of list) {
    const dup = out.some((existing) => {
      if (existing.id && item.id && existing.id === item.id) {
        return true;
      }
      if (
        existing.provinceCode &&
        item.provinceCode &&
        existing.provinceCode !== item.provinceCode
      ) {
        return false;
      }
      if (
        existing.id &&
        item.id &&
        existing.id.startsWith("bursa-") &&
        item.id.startsWith("bursa-") &&
        existing.id !== item.id
      ) {
        return false;
      }
      if (
        isCuratedTurkishCatalogId(existing.id) &&
        isCuratedTurkishCatalogId(item.id) &&
        existing.id !== item.id &&
        !existing.id.endsWith("-merkez") &&
        !item.id.endsWith("-merkez") &&
        normQuery(existing.name) !== normQuery(item.name)
      ) {
        return false;
      }
      if (
        typeof existing.elevation === "number" &&
        typeof item.elevation === "number" &&
        Number.isFinite(existing.elevation) &&
        Number.isFinite(item.elevation) &&
        Math.abs(existing.elevation - item.elevation) >= 65
      ) {
        return false;
      }
      return areLocationsEquivalent(existing, item, 0.018);
    });
    if (!dup) out.push(item);
  }
  return out;
}

function prioritizeCountryHint(
  list: GeoLocation[],
  hintNorm: string
): GeoLocation[] {
  if (!hintNorm) return list;
  const preferred: GeoLocation[] = [];
  const rest: GeoLocation[] = [];
  for (const item of list) {
    if (matchesCountryHint(item, hintNorm)) {
      preferred.push(item);
    } else {
      rest.push(item);
    }
  }
  return [...preferred, ...rest];
}

export async function resolveGeocodeQuery(
  query: string,
  countryHint?: string
): Promise<GeoLocation[]> {
  const q = (query ?? "").trim();
  if (q.length < 2) {
    return PREINDEXED_GLOBE_CITIES.slice(0, 6).map((c) => c.location);
  }

  const qNorm = normQuery(q);
  const hintNorm = countryHint ? normQuery(countryHint) : "";
  const cacheKey = hintNorm ? `${qNorm}|${hintNorm}` : qNorm;

  const cached = geoCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  const trEligible = isTurkishOrEmptyCountryHint(hintNorm);
  const curatedMatches = trEligible
    ? matchCuratedBursaLocations(qNorm, hintNorm)
    : [];

  const rawTrCatalogEntries = trEligible
    ? searchTrNationalCatalog(q, { limit: 12 })
    : [];
  const trCatalogMatches = rawTrCatalogEntries.map(catalogEntryToGeoLocation);
  const globeMatches = matchGlobeCities(qNorm, hintNorm);

  // Exact / compound Turkish province, district, plate+district or ski summit match -> < 0.5 ms deterministic resolution
  if (trEligible && isExactOrCompoundTrCatalogHit(q, rawTrCatalogEntries)) {
    const isBursaRootQuery = qNorm === "bursa" || qNorm === "bursa merkez";
    const fastMerged = deduplicateLocations(
      isBursaRootQuery
        ? [...curatedMatches, ...trCatalogMatches, ...globeMatches]
        : [...trCatalogMatches, ...curatedMatches, ...globeMatches]
    ).slice(0, 12);

    const nowMs = Date.now();
    setGeoCacheBounded(cacheKey, {
      results: fastMerged,
      expiresAt: nowMs + GEO_TTL_MS,
      staleUntil: nowMs + GEO_STALE_MS
    });
    return fastMerged;
  }

  const strongTrAnchor = hasStrongTurkishAnchor(q, rawTrCatalogEntries);

  try {
    const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
    url.searchParams.set("name", q);
    url.searchParams.set("count", "8");
    url.searchParams.set("language", "tr");
    url.searchParams.set("format", "json");
    // Ülke ipucu biliniyorsa sonuçları o ülkeyle sınırla (ör. URL'de cc=TR).
    if (countryHint && /^[A-Za-z]{2}$/.test(countryHint.trim())) {
      url.searchParams.set("countryCode", countryHint.trim().toUpperCase());
    }

    const res = await fetch(url.toString(), {
      headers: {
        "User-Agent": ATMOS_HTTP_USER_AGENT,
        Accept: "application/json"
      },
      cache: "no-store",
      signal: AbortSignal.timeout(6000)
    });

    if (!res.ok) {
      throw new Error(`Geocode HTTP ${res.status}`);
    }

    const data = await res.json();
    const raw = Array.isArray(data?.results) ? data.results : [];
    const apiResults: GeoLocation[] = raw.map(
      (item: {
        id?: number;
        name?: string;
        admin1?: string;
        country?: string;
        country_code?: string;
        latitude: number;
        longitude: number;
        elevation?: number;
        timezone?: string;
      }) => {
        const candidate: GeoLocation = {
          id: `${item.id ?? `${item.latitude.toFixed(2)}_${item.longitude.toFixed(2)}`}`,
          name: String(item.name ?? q),
          admin1: item.admin1 ? String(item.admin1) : undefined,
          country: String(item.country ?? ""),
          countryCode: item.country_code
            ? String(item.country_code).toUpperCase()
            : undefined,
          lat: Number(item.latitude),
          lon: Number(item.longitude),
          elevation:
            typeof item.elevation === "number" && Number.isFinite(item.elevation)
              ? Math.round(item.elevation)
              : undefined,
          timezone: item.timezone ? String(item.timezone) : undefined
        };
        const resolved = resolveProvinceCode({
          lat: candidate.lat,
          lon: candidate.lon,
          admin1: candidate.admin1,
          countryCode: candidate.countryCode
        });
        const normalized =
          resolved.provinceCode === "TR-16"
            ? canonicalizeStationIdentity(candidate)
            : candidate;
        return enrichGeoLocationWithTrCatalog({
          ...normalized,
          provinceCode: resolved.provinceCode
        });
      }
    );

    const prioritizedApi = prioritizeCountryHint(apiResults, hintNorm);
    const orderedCandidates = strongTrAnchor
      ? [...curatedMatches, ...trCatalogMatches, ...prioritizedApi, ...globeMatches]
      : [...curatedMatches, ...prioritizedApi, ...trCatalogMatches, ...globeMatches];

    const merged = deduplicateLocations(orderedCandidates).slice(0, 12);

    const nowMs = Date.now();
    setGeoCacheBounded(cacheKey, {
      results: merged,
      expiresAt: nowMs + GEO_TTL_MS,
      staleUntil: nowMs + GEO_STALE_MS
    });
    return merged;
  } catch {
    if (cached && cached.staleUntil > Date.now()) {
      return cached.results;
    }
    const isBursaRootQuery = qNorm === "bursa" || qNorm === "bursa merkez";
    return deduplicateLocations(
      isBursaRootQuery
        ? [...curatedMatches, ...trCatalogMatches, ...globeMatches]
        : [...trCatalogMatches, ...curatedMatches, ...globeMatches]
    ).slice(0, 12);
  }
}

export async function resolveInitialServerLocation(input: {
  searchStr?: string | null;
  cookieVal?: string | null;
}): Promise<{ location: GeoLocation; fromUrl: boolean }> {
  const parsedUrl = parseLocationFromSearchParams(input.searchStr ?? "");

  if (parsedUrl.kind === "coords") {
    return {
      location: enrichGeoLocationWithTrCatalog(parsedUrl.location),
      fromUrl: true
    };
  }

  // lat/lon present but invalid: do NOT geocode the city name (it can resolve to a
  // foreign place, e.g. "Test" -> Indonesia). Fall back to the default location.
  const hasCoordParams = /(^|[?&])(lat|lon)=/.test(input.searchStr ?? "");
  if (parsedUrl.kind === "city-only" && hasCoordParams) {
    return {
      location: stampLocationProvinceCode(DEFAULT_LOCATION),
      fromUrl: true
    };
  }

  if (parsedUrl.kind === "city-only") {
    const matches = await resolveGeocodeQuery(
      parsedUrl.cityQuery,
      parsedUrl.countryHint
    );
    if (matches[0]) {
      const top = matches[0];
      const canonical = isCuratedTurkishCatalogId(top.id)
        ? enrichGeoLocationWithTrCatalog(top)
        : enrichGeoLocationWithTrCatalog(canonicalizeStationIdentity(top));
      return {
        location: canonical,
        fromUrl: true
      };
    }
    return {
      location: stampLocationProvinceCode(DEFAULT_LOCATION),
      fromUrl: true
    };
  }

  const cookieLoc = parseLocationCookieValue(input.cookieVal);
  if (cookieLoc) {
    return {
      location: enrichGeoLocationWithTrCatalog(cookieLoc),
      fromUrl: false
    };
  }

  return {
    location: stampLocationProvinceCode(DEFAULT_LOCATION),
    fromUrl: false
  };
}
