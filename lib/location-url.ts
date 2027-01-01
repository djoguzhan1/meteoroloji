import { ATMOS_STORAGE_KEYS, canonicalizeStationIdentity } from "./weather-client";
import type { GeoLocation } from "./weather-types";

export const ATMOS_LOCATION_COOKIE = "atmos_loc" as const;

export type SearchParamsLike =
  | URLSearchParams
  | {
      get(name: string): string | null;
      has?(name: string): boolean;
      toString?(): string;
    }
  | string
  | null
  | undefined;

export type ParsedUrlLocation =
  | {
      kind: "coords";
      location: GeoLocation;
      needsCanonicalRewrite: boolean;
    }
  | {
      kind: "city-only";
      cityQuery: string;
      countryHint?: string;
    }
  | {
      kind: "none";
    };

const VALID_PROVINCE_CODE_RE = /^(?:TR-(?:0[1-9]|[1-7][0-9]|8[01])|GLOBAL)$/i;

function normalizeProvinceCode(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toUpperCase();
  return VALID_PROVINCE_CODE_RE.test(trimmed) ? trimmed : undefined;
}

const ALL_LOCATION_PARAM_KEYS = [
  "city",
  "name",
  "lat",
  "lon",
  "country",
  "cc",
  "countryCode",
  "admin1",
  "district",
  "elev",
  "elevation",
  "tz",
  "timezone",
  "id",
  "pc",
  "provinceCode"
] as const;

/**
 * Browser address bar canonical query keys.
 * NOTE: `pc` (`provinceCode`) is intentionally NEVER serialized into the browser URL!
 */
const CANONICAL_LOCATION_PARAM_KEYS = [
  "city",
  "lat",
  "lon",
  "country",
  "cc",
  "admin1",
  "district",
  "elev",
  "tz"
] as const;

const LAB_DEEP_LINK_PARAM_KEYS = [
  "labHour",
  "labSource",
  "labMass",
  "labLayer"
] as const;

const LEGACY_LOCATION_PARAM_KEYS = [
  "name",
  "elevation",
  "countryCode",
  "timezone",
  "id",
  "pc",
  "provinceCode"
] as const;

function toURLSearchParams(input?: SearchParamsLike): URLSearchParams {
  if (!input) return new URLSearchParams();
  if (input instanceof URLSearchParams) {
    return new URLSearchParams(input.toString());
  }
  if (typeof input === "string") {
    return new URLSearchParams(input.startsWith("?") ? input.slice(1) : input);
  }
  if (typeof input.toString === "function" && input.toString !== Object.prototype.toString) {
    const str = input.toString();
    return new URLSearchParams(str.startsWith("?") ? str.slice(1) : str);
  }
  const out = new URLSearchParams();
  for (const key of ALL_LOCATION_PARAM_KEYS) {
    const val = input.get(key);
    if (val !== null) out.set(key, val);
  }
  return out;
}

export function serializeLocationSearchParams(
  loc: GeoLocation,
  baseSearch?: string | URLSearchParams
): URLSearchParams {
  const c = canonicalizeStationIdentity(loc);
  const resolvedDistrict = (c.district ?? loc.district)?.trim();
  const next = toURLSearchParams(baseSearch);

  for (const key of ALL_LOCATION_PARAM_KEYS) {
    next.delete(key);
  }

  next.set("city", c.name || `${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`);
  next.set("lat", c.lat.toFixed(4));
  next.set("lon", c.lon.toFixed(4));
  if (c.country) {
    next.set("country", c.country);
  }
  if (c.countryCode) {
    next.set("cc", c.countryCode);
  }
  if (c.admin1) {
    next.set("admin1", c.admin1);
  }
  if (resolvedDistrict) {
    next.set("district", resolvedDistrict);
  }
  if (typeof c.elevation === "number" && Number.isFinite(c.elevation)) {
    next.set("elev", String(Math.round(c.elevation)));
  }
  if (c.timezone) {
    next.set("tz", c.timezone);
  }

  return next;
}

export const buildLocationSearchParams = serializeLocationSearchParams;

export function buildLocationHref(
  pathname: string,
  loc: GeoLocation,
  opts?: { hash?: string; baseSearch?: string | URLSearchParams }
): string {
  const cleanPath = pathname
    ? pathname.startsWith("/")
      ? pathname
      : `/${pathname}`
    : "/";
  const qs = serializeLocationSearchParams(loc, opts?.baseSearch).toString();
  const rawHash = opts?.hash ? opts.hash.trim() : "";
  const hashSuffix = rawHash
    ? rawHash.startsWith("#")
      ? rawHash
      : `#${rawHash}`
    : "";
  return `${cleanPath}${qs ? `?${qs}` : ""}${hashSuffix}`;
}

export const buildLocationUrl = buildLocationHref;

function isValidIanaTimezone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseLocationFromSearchParams(
  params: SearchParamsLike
): ParsedUrlLocation {
  const sp = toURLSearchParams(params);
  const latRaw = sp.get("lat")?.trim();
  const lonRaw = sp.get("lon")?.trim();

  if (
    latRaw !== undefined &&
    latRaw !== "" &&
    lonRaw !== undefined &&
    lonRaw !== ""
  ) {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= -90 &&
      lat <= 90 &&
      lon >= -180 &&
      lon <= 180
    ) {
      const cityRaw = (sp.get("city") ?? sp.get("name") ?? "").trim();
      const elevRaw = (sp.get("elev") ?? sp.get("elevation") ?? "").trim();
      // Elevation is clamped to a physical range (Turkey: -500 … 5000 m); garbage → undefined.
      const parsedElev =
        elevRaw !== "" && Number.isFinite(Number(elevRaw))
          ? Math.min(5000, Math.max(-500, Math.round(Number(elevRaw))))
          : undefined;
      const ccRaw = (sp.get("cc") ?? sp.get("countryCode") ?? "").trim();
      // IANA timezone must be valid; otherwise fall back to the app region instead of UTC.
      const tzCandidate = (sp.get("tz") ?? sp.get("timezone") ?? "").trim();
      const tzRaw = isValidIanaTimezone(tzCandidate) ? tzCandidate : "Europe/Istanbul";
      const admin1Raw = (sp.get("admin1") ?? "").trim();
      const districtRaw = (sp.get("district") ?? "").trim();
      const countryRaw = (sp.get("country") ?? "").trim();
      const idRaw = (sp.get("id") ?? "").trim();
      const pcRaw = normalizeProvinceCode(
        sp.get("pc") ?? sp.get("provinceCode")
      );

      const rawLoc: GeoLocation = {
        id: idRaw || `${lat.toFixed(4)}_${lon.toFixed(4)}`,
        name: cityRaw || `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
        admin1: admin1Raw || undefined,
        ...(districtRaw ? { district: districtRaw } : {}),
        ...(pcRaw ? { provinceCode: pcRaw } : {}),
        country: countryRaw,
        countryCode: ccRaw ? ccRaw.toUpperCase() : undefined,
        lat,
        lon,
        elevation: parsedElev,
        timezone: tzRaw || undefined
      };

      const canonical = canonicalizeStationIdentity(rawLoc);
      const location: GeoLocation = {
        ...canonical,
        ...(districtRaw && !canonical.district ? { district: districtRaw } : {}),
        ...(pcRaw && !canonical.provinceCode ? { provinceCode: pcRaw } : {})
      };
      const canonicalSp = serializeLocationSearchParams(location);

      const hasLegacyKeys = LEGACY_LOCATION_PARAM_KEYS.some(
        (key) => sp.get(key) !== null
      );
      const hasCanonicalDiff = CANONICAL_LOCATION_PARAM_KEYS.some(
        (key) => (sp.get(key) ?? null) !== (canonicalSp.get(key) ?? null)
      );

      return {
        kind: "coords",
        location,
        needsCanonicalRewrite: hasLegacyKeys || hasCanonicalDiff
      };
    }
  }

  const cityOnlyRaw = (sp.get("city") ?? sp.get("name") ?? "").trim();
  if (cityOnlyRaw.length >= 2) {
    const hintRaw = (
      sp.get("cc") ??
      sp.get("countryCode") ??
      sp.get("country") ??
      ""
    ).trim();
    return {
      kind: "city-only",
      cityQuery: cityOnlyRaw,
      ...(hintRaw ? { countryHint: hintRaw } : {})
    };
  }

  return { kind: "none" };
}

export function serializeLocationCookieValue(loc: GeoLocation): string {
  const c = canonicalizeStationIdentity(loc);
  const resolvedId =
    (c.id || loc.id || "").trim() || `${c.lat.toFixed(4)}_${c.lon.toFixed(4)}`;
  const resolvedDistrict = (c.district ?? loc.district)?.trim();
  const resolvedPc = normalizeProvinceCode(c.provinceCode ?? loc.provinceCode);
  const resolvedElev =
    typeof c.elevation === "number" && Number.isFinite(c.elevation)
      ? Math.round(c.elevation)
      : typeof loc.elevation === "number" && Number.isFinite(loc.elevation)
        ? Math.round(loc.elevation)
        : undefined;

  const compact: GeoLocation = {
    id: resolvedId,
    name: c.name,
    ...(c.admin1 ? { admin1: c.admin1 } : {}),
    ...(resolvedDistrict ? { district: resolvedDistrict } : {}),
    ...(resolvedPc ? { provinceCode: resolvedPc } : {}),
    country: c.country ?? "",
    ...(c.countryCode ? { countryCode: c.countryCode } : {}),
    // 3 ondalık (≈111 m): çerez konumun hassas değil yaklaşık yerini saklar (gizlilik).
    lat: Number(c.lat.toFixed(3)),
    lon: Number(c.lon.toFixed(3)),
    ...(resolvedElev !== undefined ? { elevation: resolvedElev } : {}),
    ...(c.timezone ? { timezone: c.timezone } : {})
  };
  return encodeURIComponent(JSON.stringify(compact));
}

export const serializeLocationCookie = serializeLocationCookieValue;

function extractCookieToken(rawCookie: string): string {
  const trimmed = rawCookie.trim();
  const prefix = `${ATMOS_LOCATION_COOKIE}=`;
  if (trimmed.includes(prefix)) {
    const parts = trimmed.split(";");
    for (const part of parts) {
      const p = part.trim();
      if (p.startsWith(prefix)) {
        return p.slice(prefix.length).trim();
      }
    }
  }
  return trimmed;
}

type CookieLocationPayload = Partial<GeoLocation> & {
  city?: unknown;
  elev?: unknown;
  pc?: unknown;
  cc?: unknown;
  tz?: unknown;
};

export function parseLocationCookieValue(
  rawCookie?: string | null
): GeoLocation | null {
  if (!rawCookie || typeof rawCookie !== "string") return null;
  const token = extractCookieToken(rawCookie);
  if (!token) return null;

  let decoded = token;
  try {
    decoded = decodeURIComponent(token);
  } catch {
    decoded = token;
  }

  try {
    const parsed = JSON.parse(decoded) as CookieLocationPayload | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.lat !== "number" ||
      !Number.isFinite(parsed.lat) ||
      parsed.lat < -90 ||
      parsed.lat > 90 ||
      typeof parsed.lon !== "number" ||
      !Number.isFinite(parsed.lon) ||
      parsed.lon < -180 ||
      parsed.lon > 180
    ) {
      return null;
    }

    const nameCandidate =
      typeof parsed.name === "string" && parsed.name.trim().length > 0
        ? parsed.name.trim()
        : typeof parsed.city === "string" && parsed.city.trim().length > 0
          ? parsed.city.trim()
          : "";
    if (!nameCandidate) {
      return null;
    }

    const rawElevVal =
      typeof parsed.elevation === "number" && Number.isFinite(parsed.elevation)
        ? parsed.elevation
        : typeof parsed.elev === "number" && Number.isFinite(parsed.elev)
          ? parsed.elev
          : undefined;
    const elev = rawElevVal !== undefined ? Math.round(rawElevVal) : undefined;

    const district =
      typeof parsed.district === "string" && parsed.district.trim()
        ? parsed.district.trim()
        : undefined;

    const provinceCode = normalizeProvinceCode(
      typeof parsed.provinceCode === "string"
        ? parsed.provinceCode
        : typeof parsed.pc === "string"
          ? parsed.pc
          : undefined
    );

    const ccRaw =
      typeof parsed.countryCode === "string" && parsed.countryCode.trim()
        ? parsed.countryCode.trim().toUpperCase()
        : typeof parsed.cc === "string" && parsed.cc.trim()
          ? parsed.cc.trim().toUpperCase()
          : undefined;

    const tzRaw =
      typeof parsed.timezone === "string" && parsed.timezone.trim()
        ? parsed.timezone.trim()
        : typeof parsed.tz === "string" && parsed.tz.trim()
          ? parsed.tz.trim()
          : undefined;

    const canonical = canonicalizeStationIdentity({
      id:
        typeof parsed.id === "string" && parsed.id.trim()
          ? parsed.id.trim()
          : `${parsed.lat.toFixed(4)}_${parsed.lon.toFixed(4)}`,
      name: nameCandidate,
      admin1:
        typeof parsed.admin1 === "string" && parsed.admin1.trim()
          ? parsed.admin1.trim()
          : undefined,
      ...(district ? { district } : {}),
      ...(provinceCode ? { provinceCode } : {}),
      country: typeof parsed.country === "string" ? parsed.country.trim() : "",
      countryCode: ccRaw,
      lat: parsed.lat,
      lon: parsed.lon,
      elevation: elev,
      timezone: tzRaw
    });

    return {
      ...canonical,
      ...(district && !canonical.district ? { district } : {}),
      ...(provinceCode && !canonical.provinceCode ? { provinceCode } : {})
    };
  } catch {
    return null;
  }
}

export const parseLocationCookie = parseLocationCookieValue;

export function syncLocationToBrowserUrlAndCookie(loc: GeoLocation): void {
  const canonical = canonicalizeStationIdentity(loc);
  const merged: GeoLocation = {
    ...canonical,
    ...(loc.district?.trim() && !canonical.district
      ? { district: loc.district.trim() }
      : {}),
    ...(normalizeProvinceCode(loc.provinceCode) && !canonical.provinceCode
      ? { provinceCode: normalizeProvinceCode(loc.provinceCode) }
      : {})
  };
  if (typeof window === "undefined") return;

  try {
    const prevParsed = parseLocationFromSearchParams(window.location.search);
    const baseSearch = toURLSearchParams(window.location.search);
    if (prevParsed.kind === "coords") {
      const prevLoc = prevParsed.location;
      const coordDelta = Math.hypot(
        prevLoc.lat - merged.lat,
        prevLoc.lon - merged.lon
      );
      const prevPc = normalizeProvinceCode(prevLoc.provinceCode);
      const mergedPc = normalizeProvinceCode(merged.provinceCode);
      const provinceMismatch = Boolean(prevPc && mergedPc && prevPc !== mergedPc);
      const elevMismatch =
        typeof prevLoc.elevation === "number" &&
        Number.isFinite(prevLoc.elevation) &&
        typeof merged.elevation === "number" &&
        Number.isFinite(merged.elevation) &&
        Math.abs(prevLoc.elevation - merged.elevation) > 65;

      if (
        !Number.isFinite(coordDelta) ||
        coordDelta > 0.04 ||
        provinceMismatch ||
        elevMismatch
      ) {
        for (const key of LAB_DEEP_LINK_PARAM_KEYS) {
          baseSearch.delete(key);
        }
      }
    }

    const nextHref = buildLocationHref(window.location.pathname, merged, {
      baseSearch,
      hash: window.location.hash
    });
    window.history.replaceState(window.history.state, "", nextHref);
  } catch {
    // ignore History API restrictions
  }

  try {
    if (typeof document !== "undefined") {
      const encoded = serializeLocationCookieValue(merged);
      const maxAgeSec = 365 * 24 * 60 * 60;
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${ATMOS_LOCATION_COOKIE}=${encoded}; path=/; max-age=${maxAgeSec}; SameSite=Lax${secure}`;
    }
  } catch {
    // ignore cookie restrictions
  }

  try {
    window.localStorage?.setItem(
      ATMOS_STORAGE_KEYS.location,
      JSON.stringify(merged)
    );
  } catch {
    // ignore storage quota/privacy errors
  }
}
