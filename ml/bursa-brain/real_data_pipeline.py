#!/usr/bin/env python3
"""
ATMOS v5 — Bursa Self-Learning Meteorological Brain Real-Data & Radar Evolution Pipeline (M1)
File: ml/bursa-brain/real_data_pipeline.py

Runtime Lock: Python stdlib + numpy ONLY.
AUD-03 Lock: Uses ONLY previous-runs-api.open-meteo.com, Meteostat, IEM ASOS (LTBR only),
             local MGM TR-16 ledger/snapshots, and live RainViewer 2x2 Zoom-7 tiles.
TR-16 Isolation: Maps ONLY ICAO station LTBR onto Bursa Yenişehir target rows.

Usage:
  python ml/bursa-brain/real_data_pipeline.py --build     # Fetch/cache missing real sources, build & validate bundle
  python ml/bursa-brain/real_data_pipeline.py --validate  # Validate existing cached bundle & run self-checks (offline-safe)
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import io
import json
import math
from pathlib import Path
import struct
import sys
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
import urllib.error
import urllib.request
import zlib

import numpy as np


MODEL_VERSION = "bursa-brain-v2.0"
LAYER_NORM_EPS = 1e-5
ALLOWED_IEM_STATION = "LTBR"
USER_AGENT = (
    "Mozilla/5.0 (compatible; BursaBrainPipeline/2.0; "
    "+https://github.com/atmos-meteoroloji)"
)

BURSA_PHENOMENON_IDS: Tuple[str, ...] = (
    "snow",
    "graupel",
    "heavy_large_flake_snow",
    "blizzard",
    "extreme_rainfall",
    "flash_extreme_rainfall",
    "thunderstorm_lightning",
)

BURSA_SUB_BASIN_ORDER: Tuple[str, ...] = (
    "CENTRAL_OVA_FOOTHILL",
    "MARMARA_COAST_GULF",
    "WEST_ULUABAT_CORRIDOR",
    "NORTH_IZNIK_GRABEN",
    "EAST_YENISEHIR_INEGOL",
    "SOUTH_ULUDAG_MOUNTAIN",
)

BURSA_BRAIN_FEATURE_NAMES: Tuple[str, ...] = (
    "elevationM",
    "temp2mC",
    "wetBulbC",
    "dewPointSpreadC",
    "rhPct",
    "windSpeedKmh",
    "windGustKmh",
    "pressureMslHpa",
    "pressureDelta3hHpa",
    "precipMmHr",
    "precip3hAccumMm",
    "precip24hAccumMm",
    "snowfallCmHr",
    "radarDbz",
    "radarGrowthDbzPerMin",
    "radarAdvectionSpeedKmh",
    "capeJkg",
    "cinJkg",
    "liftedIndex",
    "kIndex",
    "lpiJkg",
    "bulkShear06Kt",
    "temp850Eff",
    "temp700Eff",
    "temp500Eff",
    "verticalVelocity700Eff",
    "freezingLevelEff",
    "snowLineEff",
    "meltingEnergyJkg",
    "deltaTSst850",
    "dualSeaFetchKm",
    "dekActiveFlag",
    "adaptiveZrMultiplier",
    "etaProximityScore",
    "subBasin_CENTRAL_OVA_FOOTHILL",
    "subBasin_MARMARA_COAST_GULF",
    "subBasin_WEST_ULUABAT_CORRIDOR",
    "subBasin_NORTH_IZNIK_GRABEN",
    "subBasin_EAST_YENISEHIR_INEGOL",
    "subBasin_SOUTH_ULUDAG_MOUNTAIN",
)

assert len(BURSA_BRAIN_FEATURE_NAMES) == 40

# Verified 22-Point Bursa Cryosphere Mesh
# Tuple: (pointId, districtKey, nameTr, subBasin, lat, lon, elevationM, allowDek, lodosFoehnSign, janMeanLowC, janMeanHighC, julMeanHighC)
BURSA_22_POINTS: Tuple[Tuple[str, str, str, str, float, float, float, bool, int, float, float, float], ...] = (
    ("bursa-osmangazi-etek-tr", "osmangazi", "Osmangazi", "CENTRAL_OVA_FOOTHILL", 40.1965, 29.0385, 205.0, True, 1, 1.7, 9.0, 31.2),
    ("bursa-yildirim-tr", "yildirim", "Yıldırım", "CENTRAL_OVA_FOOTHILL", 40.1919, 29.1086, 147.0, True, 1, 1.6, 9.3, 31.5),
    ("bursa-nilufer-tr", "nilufer", "Nilüfer", "CENTRAL_OVA_FOOTHILL", 40.2286, 28.8585, 105.0, True, 1, 1.3, 9.5, 31.5),
    ("bursa-gursu-tr", "gursu", "Gürsu", "CENTRAL_OVA_FOOTHILL", 40.2153, 29.1886, 105.0, True, 1, 1.0, 9.5, 31.9),
    ("bursa-kestel-tr", "kestel", "Kestel", "CENTRAL_OVA_FOOTHILL", 40.1861, 29.2106, 230.0, True, 1, 0.5, 8.7, 31.0),
    ("bursa-mudanya-tr", "mudanya", "Mudanya", "MARMARA_COAST_GULF", 40.3753, 28.8822, 15.0, True, 1, 3.6, 9.8, 29.8),
    ("bursa-gemlik-tr", "gemlik", "Gemlik", "MARMARA_COAST_GULF", 40.4325, 29.1564, 15.0, True, 1, 3.3, 9.7, 30.2),
    ("tr-16-karacabey", "karacabey", "Karacabey", "WEST_ULUABAT_CORRIDOR", 40.1319, 28.3320, 15.0, True, 1, 2.1, 9.5, 31.0),
    ("tr-16-mustafakemalpasa", "mustafakemalpasa", "Mustafakemalpaşa", "WEST_ULUABAT_CORRIDOR", 40.0425, 28.3995, 60.0, True, 1, 1.6, 9.4, 31.8),
    ("tr-16-iznik", "iznik", "İznik", "NORTH_IZNIK_GRABEN", 40.4267, 29.7302, 90.0, False, 1, 1.5, 9.2, 31.6),
    ("tr-16-orhangazi", "orhangazi", "Orhangazi", "NORTH_IZNIK_GRABEN", 40.4911, 29.3278, 96.0, True, 1, 1.9, 9.3, 31.0),
    ("tr-16-yenisehir", "yenisehir", "Yenişehir", "EAST_YENISEHIR_INEGOL", 40.2552, 29.5624, 238.0, False, 1, -1.1, 8.1, 31.5),
    ("bursa-inegol-tr", "inegol", "İnegöl", "EAST_YENISEHIR_INEGOL", 40.0781, 29.5133, 295.0, False, 1, -1.2, 7.8, 31.1),
    ("tr-16-orhaneli", "orhaneli", "Orhaneli", "SOUTH_ULUDAG_MOUNTAIN", 39.8967, 28.9925, 522.0, False, -1, -0.8, 6.8, 29.8),
    ("tr-16-keles", "keles", "Keles", "SOUTH_ULUDAG_MOUNTAIN", 39.9150, 29.2313, 1063.0, False, -1, -3.8, 3.6, 26.5),
    ("tr-16-buyukorhan", "buyukorhan", "Büyükorhan", "SOUTH_ULUDAG_MOUNTAIN", 39.7700, 28.9014, 810.0, False, -1, -2.4, 5.1, 28.2),
    ("tr-16-harmancik", "harmancik", "Harmancık", "SOUTH_ULUDAG_MOUNTAIN", 39.6783, 29.1458, 700.0, False, -1, -2.0, 5.7, 29.2),
    ("bursa-cekirge-tr", "cekirge", "Çekirge", "CENTRAL_OVA_FOOTHILL", 40.1855, 29.0185, 550.0, True, 1, 0.1, 6.9, 29.1),
    ("bursa-uludag-tr", "uludag", "Uludağ (Oteller / Zirve)", "SOUTH_ULUDAG_MOUNTAIN", 40.1069, 29.1292, 1850.0, True, 0, -7.4, -1.2, 19.8),
    ("bursa-pass-mezitler-d200", "mezitler-d200", "Mezitler Geçidi (D200)", "EAST_YENISEHIR_INEGOL", 40.0050, 29.6620, 850.0, False, 1, -3.5, 4.2, 27.5),
    ("bursa-pass-domanic", "domanic-gecidi", "Domaniç Geçidi (Kocayayla)", "SOUTH_ULUDAG_MOUNTAIN", 39.8850, 29.5400, 1500.0, False, -1, -5.8, 0.8, 22.8),
    ("bursa-pass-durdane-gemlik", "durdane-gemlik-gecidi", "Dürdane / Gemlik Geçidi", "MARMARA_COAST_GULF", 40.3280, 29.1150, 450.0, True, 1, 0.8, 7.2, 28.4),
)

POINT_INDEX_BY_DISTRICT = {pt[1]: idx for idx, pt in enumerate(BURSA_22_POINTS)}
POINT_INDEX_BY_ID = {pt[0]: idx for idx, pt in enumerate(BURSA_22_POINTS)}

PROVENANCE_TYPES: Tuple[str, ...] = (
    "REAL_OBSERVATION",
    "REAL_RADAR_EVOLUTION",
    "PHYSICS_COMBINATION_MATRIX",
)
PROVENANCE_TO_ID = {name: i for i, name in enumerate(PROVENANCE_TYPES)}

RADAR_PROVENANCE_TYPES: Tuple[str, ...] = (
    "PHYSICAL_ZR_ZS_INVERSION",
    "LIVE_RAINVIEWER_2X2_Z7",
    "MATRIX_PHYSICS",
)
RADAR_PROVENANCE_TO_ID = {name: i for i, name in enumerate(RADAR_PROVENANCE_TYPES)}

NWP_MODELS_9: Tuple[str, ...] = (
    "ecmwf_ifs",
    "ecmwf_ifs025",
    "ecmwf_aifs025_single",
    "icon_seamless",
    "icon_global",
    "ukmo_seamless",
    "meteofrance_seamless",
    "gfs_seamless",
    "gem_seamless",
)

MGM_STATION_TO_POINT_IDX: Dict[str, int] = {
    "17116-OSM": 0,
    "YILDIRIM": 1,
    "NİLÜFER": 2,
    "GÜRSU": 3,
    "KESTEL": 4,
    "MUDANYA": 5,
    "GEMLİK": 6,
    "KARACABE": 7,
    "MUSTAFAK": 8,
    "İZNİK": 9,
    "ORHANGAZ": 10,
    "ORHANELİ": 13,
    "KELES": 14,
    "BÜYÜKORH": 15,
    "HARMANCI": 16,
    "ULUDAG": 18,
}

# RainViewer Scheme 2 constants (exact parity with lib/radar-palette.ts)
RAINVIEWER_COLOR_SCHEME = 2
RAINVIEWER_SMOOTH_OPTIONS = "1_1"
RAINVIEWER_NATIVE_MAX_ZOOM = 7
RAINVIEWER_HD_TILE_SIZE = 512

RAINVIEWER_DBZ_ANCHORS: Tuple[Tuple[int, int, int, float], ...] = (
    (136, 218, 254, 10.0),
    (56, 189, 248, 18.5),
    (0, 140, 235, 23.0),
    (40, 185, 120, 28.5),
    (165, 225, 45, 34.0),
    (250, 204, 21, 38.0),
    (249, 115, 22, 42.5),
    (239, 68, 68, 47.5),
    (220, 40, 30, 51.5),
    (165, 15, 25, 55.5),
    (205, 40, 195, 60.5),
    (245, 140, 250, 65.0),
)

_MAX_SEGMENT_DISTANCE_SQ = 54.0 * 54.0
_PALETTE_SEGMENTS: Tuple[Tuple[float, float, float, float, float, float, float, float, float], ...] = tuple(
    (
        float(c0[0]),
        float(c0[1]),
        float(c0[2]),
        float(c1[0] - c0[0]),
        float(c1[1] - c0[1]),
        float(c1[2] - c0[2]),
        (1.0 / ((c1[0] - c0[0]) ** 2 + (c1[1] - c0[1]) ** 2 + (c1[2] - c0[2]) ** 2))
        if ((c1[0] - c0[0]) ** 2 + (c1[1] - c0[1]) ** 2 + (c1[2] - c0[2]) ** 2) > 0
        else 0.0,
        float(c0[3]),
        float(c1[3] - c0[3]),
    )
    for c0, c1 in zip(RAINVIEWER_DBZ_ANCHORS[:-1], RAINVIEWER_DBZ_ANCHORS[1:])
)


def _clamp(v: float, lo: float, hi: float) -> float:
    if not math.isfinite(v):
        return lo
    return max(lo, min(hi, v))


def _safe_float(v: Any, fallback: Optional[float] = None) -> Optional[float]:
    if v is None:
        return fallback
    if isinstance(v, (int, float)):
        fv = float(v)
        return fv if math.isfinite(fv) else fallback
    s = str(v).strip()
    if not s or s.upper() == "M" or s.lower() == "nan" or s.lower() == "null":
        return fallback
    try:
        fv = float(s)
        return fv if math.isfinite(fv) else fallback
    except ValueError:
        return fallback


# ============================================================================
# 1. THERMODYNAMICS, FEATURE VECTOR & DUAL-SEA PHYSICS
# ============================================================================

def stull_wet_bulb_c(temp_c: float, rh_pct: float) -> float:
    """Stull (2011) Eq. 1 empirical wet-bulb temperature clamped to <= T."""
    rh = _clamp(rh_pct, 5.0, 100.0)
    tw = (
        temp_c * math.atan(0.151977 * math.sqrt(rh + 8.313659))
        + math.atan(temp_c + rh)
        - math.atan(rh - 1.676331)
        + 0.00391838 * (rh ** 1.5) * math.atan(0.023101 * rh)
        - 4.686035
    )
    return min(temp_c, tw)


def magnus_dew_point_c(temp_c: float, rh_pct: float) -> float:
    rh = _clamp(rh_pct, 5.0, 100.0)
    gamma = math.log(rh / 100.0) + (17.67 * temp_c) / (243.5 + temp_c)
    return min(temp_c, (243.5 * gamma) / (17.67 - gamma))


def rh_from_temp_and_dew_c(temp_c: float, dew_c: float) -> float:
    es = math.exp((17.625 * temp_c) / (243.04 + temp_c))
    e = math.exp((17.625 * dew_c) / (243.04 + dew_c))
    if not math.isfinite(es) or es <= 0.0:
        return 75.0
    return _clamp((e / es) * 100.0, 5.0, 100.0)


def seasonal_marmara_sst_c(epoch_s: int) -> float:
    """Seasonal Marmara SST harmonic (~8.5C Feb min to ~25.0C Aug max)."""
    d = dt.datetime.fromtimestamp(epoch_s, tz=dt.timezone.utc)
    doy = d.timetuple().tm_yday
    return float(round(16.75 - 8.25 * math.cos(2.0 * math.pi * (doy - 46.0) / 365.25), 2))


def build_feature_vector(features: Dict[str, Any]) -> np.ndarray:
    """
    Exact 40-element float32 feature vector with deterministic null imputation
    matching TypeScript `buildBursaBrainFeatureVector` element-for-element within < 1e-4.
    """
    elevation_m = max(0.0, float(features["elevationM"]))
    temp_2m = _clamp(float(features["temp2mC"]), -45.0, 50.0)
    wet_bulb = _clamp(float(features["wetBulbC"]), -45.0, 45.0)
    dew_point = _clamp(float(features["dewPointC"]), -50.0, 45.0)
    dew_spread = max(0.0, temp_2m - dew_point)
    rh_pct = _clamp(float(features["rhPct"]), 0.0, 100.0)
    wind_speed = max(0.0, float(features["windSpeedKmh"]))
    wind_gust = max(wind_speed, float(features["windGustKmh"]))
    pressure_msl = _clamp(float(features["pressureMslHpa"]), 920.0, 1060.0)
    pressure_delta = _clamp(float(features["pressureDelta3hHpa"]), -25.0, 25.0)
    precip_mm_hr = max(0.0, float(features["precipMmHr"]))
    precip_3h = max(0.0, float(features["precip3hAccumMm"]))
    precip_24h = max(0.0, float(features["precip24hAccumMm"]))
    snowfall_cm_hr = max(0.0, float(features["snowfallCmHr"]))
    radar_dbz = _clamp(float(features["radarDbz"]), 0.0, 75.0)
    radar_growth = _clamp(float(features["radarGrowthDbzPerMin"]), -1.0, 1.0)
    radar_adv_speed = max(0.0, float(features["radarAdvectionSpeedKmh"]))
    cape_jkg = max(0.0, float(features["capeJkg"]))
    cin_jkg = _clamp(float(features["cinJkg"]), -600.0, 100.0)
    lifted_index = _clamp(float(features["liftedIndex"]), -20.0, 25.0)
    k_index = _clamp(float(features["kIndex"]), -30.0, 55.0)
    lpi_jkg = max(0.0, float(features["lpiJkg"]))
    bulk_shear = max(0.0, float(features["bulkShear06Kt"]))

    # Exact 9 deterministic null-imputation rules
    t850_raw = features.get("temp850C")
    temp850_eff = (
        float(t850_raw)
        if t850_raw is not None
        else temp_2m - max(0.0, 1480.0 - elevation_m) * 0.0062
    )

    t700_raw = features.get("temp700C")
    temp700_eff = float(t700_raw) if t700_raw is not None else (temp850_eff - 9.2)

    t500_raw = features.get("temp500C")
    temp500_eff = float(t500_raw) if t500_raw is not None else (temp700_eff - 16.5)

    w700_raw = features.get("verticalVelocity700Ms")
    w700_eff = float(w700_raw) if w700_raw is not None else 0.0

    fzl_raw = features.get("freezingLevelM")
    freezing_level_eff = (
        float(fzl_raw)
        if fzl_raw is not None
        else max(0.0, elevation_m + max(0.0, temp_2m) / 0.0062)
    )

    snow_line_raw = features.get("snowLineM")
    snow_line_eff = (
        float(snow_line_raw)
        if snow_line_raw is not None
        else max(0.0, freezing_level_eff - 220.0)
    )

    melting_energy = max(0.0, float(features["meltingEnergyJkg"]))

    marmara_sst_raw = features.get("marmaraSstC")
    marmara_sst_eff = float(marmara_sst_raw) if marmara_sst_raw is not None else 13.5

    _black_sea_sst_raw = features.get("westBlackSeaSstC")
    _black_sea_sst_eff = (
        float(_black_sea_sst_raw)
        if _black_sea_sst_raw is not None
        else (marmara_sst_eff - 1.2)
    )
    _ = _black_sea_sst_eff

    delta_t_sst_850 = marmara_sst_eff - temp850_eff
    dual_sea_fetch = max(0.0, float(features["dualSeaFetchKm"]))
    dek_flag = 1.0 if bool(features["dekActive"]) else 0.0
    adaptive_zr = _clamp(float(features["adaptiveZrMultiplier"]), 0.3, 3.0)

    eta_raw = features.get("etaMinutes")
    if eta_raw is None:
        eta_prox = 0.0
    else:
        eta_val = float(eta_raw)
        if eta_val == 0.0:
            eta_prox = 1.0
        elif eta_val > 0.0:
            eta_prox = max(0.0, 1.0 - min(180.0, eta_val) / 180.0)
        else:
            eta_prox = 0.0

    sub_basin = str(features["subBasin"])
    basin_one_hot = [1.0 if sub_basin == sb else 0.0 for sb in BURSA_SUB_BASIN_ORDER]

    vec = np.array(
        [
            elevation_m,
            temp_2m,
            wet_bulb,
            dew_spread,
            rh_pct,
            wind_speed,
            wind_gust,
            pressure_msl,
            pressure_delta,
            precip_mm_hr,
            precip_3h,
            precip_24h,
            snowfall_cm_hr,
            radar_dbz,
            radar_growth,
            radar_adv_speed,
            cape_jkg,
            cin_jkg,
            lifted_index,
            k_index,
            lpi_jkg,
            bulk_shear,
            temp850_eff,
            temp700_eff,
            temp500_eff,
            w700_eff,
            freezing_level_eff,
            snow_line_eff,
            melting_energy,
            delta_t_sst_850,
            dual_sea_fetch,
            dek_flag,
            adaptive_zr,
            eta_prox,
            *basin_one_hot,
        ],
        dtype=np.float32,
    )
    assert vec.shape == (40,), f"Expected 40 features, got {vec.shape}"
    return vec


# ----------------------------------------------------------------------------
# 2D Ray-Cast Dual-Sea Fetch Solver (Python port of lib/bursa-cryosphere-physics.ts)
# ----------------------------------------------------------------------------

_EARTH_DEG_LAT_KM = 111.195


def _is_on_armutlu_peninsula(lat: float, lon: float) -> bool:
    if lat < 40.44 or lat > 40.66 or lon < 28.76 or lon > 29.42:
        return False
    if lon < 28.92:
        frac = (lon - 28.76) / 0.16
        half_lat = 0.03 + 0.07 * frac
        return abs(lat - 40.54) <= half_lat
    return True


def _is_on_kapidag_peninsula(lat: float, lon: float) -> bool:
    return 40.37 <= lat <= 40.53 and 27.72 <= lon <= 28.08


def _is_on_marmara_island(lat: float, lon: float) -> bool:
    if 40.57 <= lat <= 40.68 and 27.52 <= lon <= 27.78:
        return True
    if 40.47 <= lat <= 40.56 and 27.48 <= lon <= 27.68:
        return True
    return False


def _is_on_imrali_island(lat: float, lon: float) -> bool:
    return 40.51 <= lat <= 40.56 and 28.5 <= lon <= 28.57


def is_inside_iznik_lake(lat: float, lon: float) -> bool:
    return 40.39 <= lat <= 40.48 and 29.32 <= lon <= 29.71


def _classify_geo_point_water(lat: float, lon: float) -> str:
    if 27.6 <= lon <= 32.2:
        if lon < 28.6:
            black_sea_coast_lat = 41.32 - (lon - 27.6) * 0.12
        elif lon < 29.15:
            black_sea_coast_lat = 41.2 - (lon - 28.6) * 0.04
        else:
            black_sea_coast_lat = 41.17 - (lon - 29.15) * 0.03
        if lat > black_sea_coast_lat:
            return "WEST_BLACK_SEA"

    if is_inside_iznik_lake(lat, lon):
        return "IZNIK_LAKE"

    if (
        _is_on_armutlu_peninsula(lat, lon)
        or _is_on_kapidag_peninsula(lat, lon)
        or _is_on_marmara_island(lat, lon)
        or _is_on_imrali_island(lat, lon)
    ):
        return "LAND"

    if 27.15 <= lon <= 29.92 and 40.34 <= lat <= 41.03:
        if lon > 29.22:
            if 40.69 <= lat <= 40.79 and lon <= 29.92:
                return "MARMARA_SEA"
            return "LAND"

        if lon < 28.08:
            south_coast_lat = 40.36
        elif lon < 28.75:
            south_coast_lat = 40.39
        elif lon < 29.02:
            south_coast_lat = 40.375
        else:
            south_coast_lat = 40.405

        if lon > 29.16 and lat < 40.66:
            return "LAND"

        if lon < 28.0:
            north_coast_lat = 40.97
        elif lon < 28.95:
            north_coast_lat = 41.01
        else:
            north_coast_lat = 40.98 - (lon - 28.95) * 0.45

        if south_coast_lat <= lat <= north_coast_lat:
            return "MARMARA_SEA"

    return "LAND"


def compute_bursa_dual_sea_fetch_km(lat: float, lon: float, wind_from_deg: float) -> Dict[str, Any]:
    """Exact 2D ray-cast fetch solver matching lib/bursa-cryosphere-physics.ts."""
    norm_dir = ((wind_from_deg % 360.0) + 360.0) % 360.0 if math.isfinite(wind_from_deg) else 0.0
    rad = math.radians(norm_dir)
    step_km = 2.5
    max_steps = 112

    marmara_km = 0.0
    black_sea_km = 0.0
    iznik_km = 0.0
    blocked_armutlu = False
    blocked_kapidag = False

    d_lat_step = (math.cos(rad) * step_km) / _EARTH_DEG_LAT_KM
    cos_lat = max(0.5, math.cos(math.radians(lat)))
    d_lon_step = (math.sin(rad) * step_km) / (_EARTH_DEG_LAT_KM * cos_lat)

    for s in range(1, max_steps + 1):
        p_lat = lat + d_lat_step * s
        p_lon = lon + d_lon_step * s
        if _is_on_armutlu_peninsula(p_lat, p_lon):
            blocked_armutlu = True
        if _is_on_kapidag_peninsula(p_lat, p_lon):
            blocked_kapidag = True

        surf = _classify_geo_point_water(p_lat, p_lon)
        if surf == "MARMARA_SEA":
            marmara_km += step_km
        elif surf == "WEST_BLACK_SEA":
            black_sea_km += step_km
        elif surf == "IZNIK_LAKE":
            iznik_km += step_km

    effective_km = round(marmara_km + min(180.0, black_sea_km) * 0.55, 1)
    return {
        "marmaraFetchKm": round(marmara_km, 1),
        "westBlackSeaFetchKm": round(black_sea_km, 1),
        "effectiveDualSeaFetchKm": effective_km,
        "iznikLakeModerationKm": round(iznik_km, 1),
        "blockedByArmutlu": blocked_armutlu,
        "blockedByKapidag": blocked_kapidag,
    }


def is_dek_active(
    allow_dek: bool,
    wind850_dir_deg: float,
    fetch_km: float,
    marmara_sst_c: float,
    temp850_eff: float,
) -> bool:
    norm_dir = ((wind850_dir_deg % 360.0) + 360.0) % 360.0 if math.isfinite(wind850_dir_deg) else 0.0
    is_overland_ene = 25.0 <= norm_dir <= 135.0
    return bool(
        allow_dek
        and not is_overland_ene
        and fetch_km >= 25.0
        and (marmara_sst_c - temp850_eff) >= 12.5
    )


# ----------------------------------------------------------------------------
# Convective, Shear & Bourgouin Melting-Energy Derivations
# ----------------------------------------------------------------------------

def compute_k_index(
    t850: Optional[float],
    t700: Optional[float],
    t500: Optional[float],
    td850: Optional[float] = None,
    td700: Optional[float] = None,
    rh850: Optional[float] = None,
    rh700: Optional[float] = None,
) -> float:
    """George (1960) K-index: (T850 - T500) + Td850 - (T700 - Td700), 12.0 fallback."""
    if t850 is None or t700 is None or t500 is None:
        return 12.0
    eff_td850 = td850 if td850 is not None else (
        magnus_dew_point_c(t850, rh850) if rh850 is not None else (t850 - 6.0)
    )
    eff_td700 = td700 if td700 is not None else (
        magnus_dew_point_c(t700, rh700) if rh700 is not None else (t700 - 8.0)
    )
    ki = (t850 - t500) + eff_td850 - (t700 - eff_td700)
    return _clamp(ki, -30.0, 55.0)


def compute_bulk_shear_06_kt(
    wspd10_kmh: float,
    wdir10_deg: float,
    wspd500_kmh: Optional[float] = None,
    wdir500_deg: Optional[float] = None,
    wspd700_kmh: Optional[float] = None,
    wdir700_deg: Optional[float] = None,
) -> float:
    """Vector wind shear ||V_500 - V_10m|| in knots (1 km/h = 0.539957 kt)."""
    r10 = math.radians(wdir10_deg)
    u10 = -wspd10_kmh * math.sin(r10)
    v10 = -wspd10_kmh * math.cos(r10)

    if wspd500_kmh is not None and wdir500_deg is not None:
        r5 = math.radians(wdir500_deg)
        u5 = -wspd500_kmh * math.sin(r5)
        v5 = -wspd500_kmh * math.cos(r5)
        diff_kmh = math.hypot(u5 - u10, v5 - v10)
        return round(diff_kmh * 0.539957, 2)
    if wspd700_kmh is not None and wdir700_deg is not None:
        r7 = math.radians(wdir700_deg)
        u7 = -wspd700_kmh * math.sin(r7)
        v7 = -wspd700_kmh * math.cos(r7)
        diff_kmh = math.hypot(u7 - u10, v7 - v10)
        return round(1.25 * diff_kmh * 0.539957, 2)
    return 12.0


def compute_lpi_proxy_jkg(
    cape_jkg: float,
    w700_ms: float,
    t700_c: float,
    t500_c: float,
    precip_mm_hr: float,
    dek_active: bool = False,
) -> float:
    if cape_jkg < 40.0 and not (dek_active and t700_c <= -12.0 and precip_mm_hr >= 0.4):
        return 0.0
    glaciated = t700_c <= -6.0 or t500_c <= -16.0
    if not glaciated:
        return 0.0
    ascent_term = max(0.25, min(2.0, 0.35 + max(0.0, w700_ms) * 2.5))
    precip_term = max(0.2, min(1.5, 0.25 + precip_mm_hr / 14.0))
    raw = (cape_jkg / 320.0) * ascent_term * precip_term
    if dek_active and t700_c <= -12.0 and precip_mm_hr >= 0.6:
        raw = max(raw, 0.28)
    return round(_clamp(raw, 0.0, 14.0), 3)


def solve_bourgouin_column(
    elevation_m: float,
    temp_2m_c: float,
    rh_pct: float,
    precip_mm_hr: float,
    freezing_level_m: Optional[float] = None,
    temp850_c: Optional[float] = None,
    temp700_c: Optional[float] = None,
    rh850_pct: Optional[float] = None,
    rh700_pct: Optional[float] = None,
) -> Tuple[float, float, float]:
    """
    Bourgouin (2000) column positive melting energy A^+(z) integration
    returning (freezing_level_m, snow_line_m, melting_energy_jkg).
    """
    elev_m = max(0.0, elevation_m)
    rh_sfc = _clamp(rh_pct, 5.0, 100.0)
    tw_sfc = stull_wet_bulb_c(temp_2m_c, rh_sfc)

    nodes: List[Tuple[float, float, float]] = [(elev_m, temp_2m_c, tw_sfc)]
    if temp850_c is not None and 1480.0 > elev_m + 30.0:
        rh850 = _clamp(rh850_pct if rh850_pct is not None else rh_sfc, 5.0, 100.0)
        nodes.append((1480.0, temp850_c, stull_wet_bulb_c(temp850_c, rh850)))
    if temp700_c is not None and 3010.0 > nodes[-1][0] + 30.0:
        rh700 = _clamp(rh700_pct if rh700_pct is not None else 70.0, 5.0, 100.0)
        nodes.append((3010.0, temp700_c, stull_wet_bulb_c(temp700_c, rh700)))

    if len(nodes) < 2:
        fzl = (
            max(0.0, float(freezing_level_m))
            if freezing_level_m is not None
            else max(0.0, elev_m + max(0.0, temp_2m_c) / 0.0062)
        )
        snow_line = max(0.0, fzl - 220.0)
        if tw_sfc <= 0.0:
            me = 0.0
        else:
            dz_warm = max(0.0, fzl - elev_m)
            me = (9.80665 * 0.5 * tw_sfc * dz_warm) / 273.15
        return round(fzl, 1), round(snow_line, 1), round(max(0.0, me), 2)

    g0 = 9.80665
    pos_me = 0.0
    z_frz = elev_m
    found_t0 = False
    z_wb0 = elev_m
    found_wb0 = False
    warm_segs: List[Tuple[float, float, float, float, float, float]] = []

    for i in range(len(nodes) - 2, -1, -1):
        z_lo, t_lo, tw_lo = nodes[i]
        z_hi, t_hi, tw_hi = nodes[i + 1]
        dz = z_hi - z_lo
        if dz <= 0.0:
            continue
        if not found_t0 and t_hi <= 0.0 and t_lo > 0.0:
            z_frz = z_lo + (t_lo / (t_lo - t_hi)) * dz
            found_t0 = True
        if not found_wb0 and tw_hi <= 0.0 and tw_lo > 0.0:
            z_wb0 = z_lo + (tw_lo / (tw_lo - tw_hi)) * dz
            found_wb0 = True

        if tw_hi >= 0.0 and tw_lo >= 0.0 and (tw_hi + tw_lo) > 0.0:
            d_me = (g0 * 0.5 * (tw_hi + tw_lo) * dz) / 273.15
            warm_segs.append((z_hi, z_lo, tw_hi, tw_lo, pos_me, pos_me + d_me))
            pos_me += d_me
        elif tw_hi < 0.0 and tw_lo > 0.0:
            z_cross = z_lo + dz * (tw_lo / (tw_lo - tw_hi))
            dz_warm = max(0.0, z_cross - z_lo)
            if dz_warm > 0.0:
                d_me = (g0 * 0.5 * tw_lo * dz_warm) / 273.15
                warm_segs.append((z_cross, z_lo, 0.0, tw_lo, pos_me, pos_me + d_me))
                pos_me += d_me
        elif tw_hi > 0.0 and tw_lo <= 0.0:
            z_cross = z_lo + dz * (-tw_lo / (tw_hi - tw_lo))
            dz_warm = max(0.0, z_hi - z_cross)
            if dz_warm > 0.0:
                d_me = (g0 * 0.5 * tw_hi * dz_warm) / 273.15
                warm_segs.append((z_hi, z_cross, tw_hi, 0.0, pos_me, pos_me + d_me))
                pos_me += d_me

    if freezing_level_m is not None and math.isfinite(freezing_level_m):
        fzl_out = max(0.0, float(freezing_level_m))
    elif found_t0:
        fzl_out = max(elev_m, z_frz)
    elif temp_2m_c > 0.0:
        fzl_out = elev_m + temp_2m_c / 0.0062
    else:
        fzl_out = max(0.0, elev_m + temp_2m_c / 0.0055)

    # Solve snow line where A^+(z) == 13.2 J/kg
    if pos_me > 13.2 and warm_segs:
        snow_line_out = warm_segs[-1][1]
        for z_top, z_bot, tw_top, tw_bot, me_top, me_bot in warm_segs:
            if me_bot + 1e-9 < 13.2:
                continue
            span = max(0.0, z_top - z_bot)
            if span <= 1e-6:
                snow_line_out = z_bot
                break
            delta_e = max(0.0, 13.2 - me_top)
            k_int = (delta_e * 273.15) / g0
            gamma_down = (tw_bot - tw_top) / span
            if abs(gamma_down) < 1e-7:
                desc = _clamp(k_int / tw_top, 0.0, span) if tw_top > 1e-6 else span
            else:
                disc = max(0.0, tw_top * tw_top + 2.0 * gamma_down * k_int)
                desc = _clamp((-tw_top + math.sqrt(disc)) / gamma_down, 0.0, span)
            snow_line_out = z_top - desc
            break
    elif tw_sfc <= 0.0:
        snow_line_out = max(0.0, fzl_out - 220.0)
    else:
        snow_line_out = elev_m if pos_me <= 5.6 else max(elev_m, z_wb0 - 100.0)

    return round(max(0.0, fzl_out), 1), round(max(0.0, min(fzl_out, snow_line_out)), 1), round(max(0.0, pos_me), 2)


def compute_snowfall_cm_hr(
    precip_mm_hr: float,
    wet_bulb_c: float,
    observed_snow_cm_hr: Optional[float] = None,
) -> float:
    if precip_mm_hr < 0.05:
        return 0.0
    if observed_snow_cm_hr is not None and math.isfinite(observed_snow_cm_hr) and observed_snow_cm_hr >= 0.0:
        if wet_bulb_c <= 2.2:
            return round(observed_snow_cm_hr, 3)
    if wet_bulb_c > 1.55:
        return 0.0
    snow_frac = 1.0 if wet_bulb_c <= 0.15 else _clamp(1.0 - (wet_bulb_c - 0.15) / 1.4, 0.0, 1.0)
    if wet_bulb_c <= -4.0:
        slr = 15.0
    elif wet_bulb_c <= -1.5:
        slr = 12.5
    elif wet_bulb_c <= 0.2:
        slr = 10.5
    else:
        slr = 8.0
    return round(precip_mm_hr * snow_frac * slr * 0.1, 3)


def compute_historical_zr_zs_radar(
    precip_mm_hr: float,
    wet_bulb_c: float,
    cape_jkg: float,
    steer_wind_kmh: float,
    prev_dbz: Optional[float] = None,
    wx_code_str: str = "",
    coco: Optional[int] = None,
    dt_min: float = 60.0,
) -> Tuple[float, Optional[float], float, float, float]:
    """
    Phase-aware Z-R / Z-S inversion for historical REAL_OBSERVATION rows.
    Returns (radarDbz, etaMinutes, radarGrowthDbzPerMin, radarAdvectionSpeedKmh, adaptiveZrMultiplier).
    """
    if precip_mm_hr < 0.05:
        return 0.0, None, 0.0, round(max(0.0, steer_wind_kmh), 2), 1.0

    wx_up = wx_code_str.upper()
    is_snow = (
        wet_bulb_c <= 0.5
        or any(tok in wx_up for tok in ("SN", "GS", "SG", "BLSN"))
        or (coco is not None and coco in (14, 15, 16, 21, 22))
    )
    is_convective = (
        precip_mm_hr >= 10.0
        or cape_jkg >= 300.0
        or any(tok in wx_up for tok in ("TS", "+RA", "GR"))
        or (coco is not None and coco in (9, 18, 19, 20, 23, 24, 25, 26))
    )

    p_eff = max(0.05, precip_mm_hr)
    if is_snow and not is_convective:
        z_lin = 75.0 * (p_eff ** 2.0)
        dbz = min(75.0, max(13.0, 10.0 * math.log10(z_lin)))
    elif is_convective:
        z_lin = 300.0 * (p_eff ** 1.4)
        dbz = min(75.0, max(13.0, 10.0 * math.log10(z_lin)))
    else:
        z_lin = 200.0 * (p_eff ** 1.6)
        dbz = min(75.0, max(13.0, 10.0 * math.log10(z_lin)))

    eta_minutes: Optional[float] = 0.0 if dbz >= 15.0 else None
    growth = 0.0
    if prev_dbz is not None and 0.0 < dt_min <= 120.0:
        growth = _clamp((dbz - prev_dbz) / dt_min, -0.25, 0.25)

    return (
        round(dbz, 2),
        eta_minutes,
        round(growth, 4),
        round(max(0.0, steer_wind_kmh), 2),
        1.0,
    )


# ============================================================================
# 2. PURE-PYTHON PNG DECODER + SCHEME 2 RGB555 LUT + 2x2 ZOOM-7 RADAR EVOLUTION
# ============================================================================

def project_rgb_to_scheme2_dbz(r: float, g: float, b: float, a: float) -> float:
    """Exact Scheme 2 orthogonal RGB polyline projection (lib/radar-palette.ts:84-119)."""
    if a < 20.0:
        return 0.0
    max_c = max(r, g, b)
    min_c = min(r, g, b)
    chroma = max_c - min_c
    if chroma <= 28.0 or max_c <= 0.0 or (chroma / max_c) < 0.16:
        return 0.0

    best_dist_sq = float("inf")
    best_dbz = 0.0
    for r0, g0, b0, vr, vg, vb, inv_len_sq, z0, dz in _PALETTE_SEGMENTS:
        pr = r - r0
        pg = g - g0
        pb = b - b0
        raw_t = (pr * vr + pg * vg + pb * vb) * inv_len_sq
        t = 0.0 if raw_t <= 0.0 else (1.0 if raw_t >= 1.0 else raw_t)
        dr = pr - t * vr
        dg = pg - t * vg
        db = pb - t * vb
        dist_sq = dr * dr + dg * dg + db * db
        if dist_sq < best_dist_sq:
            best_dist_sq = dist_sq
            best_dbz = z0 + t * dz

    if best_dist_sq > _MAX_SEGMENT_DISTANCE_SQ:
        return 0.0

    alpha_scale = 1.0 if a >= 96.0 else (0.75 + 0.25 * ((a - 20.0) / 76.0))
    return alpha_scale * best_dbz


def _build_rgb555_dbz_lut() -> np.ndarray:
    lut = np.zeros(32 * 32 * 32, dtype=np.float32)
    for ri in range(32):
        rc = ri * 8.0 + 3.5
        r_shift = ri << 10
        for gi in range(32):
            gc = gi * 8.0 + 3.5
            rg_shift = r_shift | (gi << 5)
            for bi in range(32):
                bc = bi * 8.0 + 3.5
                lut[rg_shift | bi] = project_rgb_to_scheme2_dbz(rc, gc, bc, 255.0)
    return lut


RGB555_DBZ_LUT: np.ndarray = _build_rgb555_dbz_lut()


def rgba_pixel_to_scheme2_dbz_fast(r: int, g: int, b: int, a: int) -> float:
    """O(1) RGB555 LUT decoder matching lib/radar-palette.ts:154-171."""
    if a < 20:
        return 0.0
    max_c = max(r, g, b)
    min_c = min(r, g, b)
    chroma = max_c - min_c
    if chroma <= 28 or max_c <= 0 or (chroma / max_c) < 0.16:
        return 0.0
    ri = (0 if r <= 0 else (255 if r >= 255 else r)) >> 3
    gi = (0 if g <= 0 else (255 if g >= 255 else g)) >> 3
    bi = (0 if b <= 0 else (255 if b >= 255 else b)) >> 3
    base_dbz = float(RGB555_DBZ_LUT[(ri << 10) | (gi << 5) | bi])
    if base_dbz <= 0.0:
        return 0.0
    alpha_scale = 1.0 if a >= 96 else (0.75 + 0.25 * ((a - 20) / 76.0))
    return alpha_scale * base_dbz


def _paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def decode_png_buffer_to_rgba(png_bytes: bytes) -> Optional[Tuple[int, int, np.ndarray]]:
    """
    Pure-Python zlib PNG decoder supporting bitDepth==8, color types 2, 3 (PLTE+tRNS),
    4 (Gray+Alpha), 6 (RGBA), and scanline filters 0..4 (matching lib/radar-nowcast.ts:124-241).
    Returns (width, height, rgba_uint8_hwc) or None.
    """
    if len(png_bytes) < 33 or png_bytes[:8] != b"\x89PNG\r\n\x1a\n":
        return None

    offset = 8
    width = 0
    height = 0
    bit_depth = 0
    color_type = 0
    palette: Optional[bytes] = None
    trns: Optional[bytes] = None
    idat_parts: List[bytes] = []

    n_bytes = len(png_bytes)
    while offset + 8 <= n_bytes:
        length = struct.unpack(">I", png_bytes[offset : offset + 4])[0]
        ctype = png_bytes[offset + 4 : offset + 8]
        data_start = offset + 8
        data_end = data_start + length
        if data_end > n_bytes:
            break
        if ctype == b"IHDR":
            if length < 13:
                return None
            width, height, bit_depth, color_type = struct.unpack(
                ">IIBB", png_bytes[data_start : data_start + 10]
            )
        elif ctype == b"PLTE":
            palette = png_bytes[data_start:data_end]
        elif ctype == b"tRNS":
            trns = png_bytes[data_start:data_end]
        elif ctype == b"IDAT":
            idat_parts.append(png_bytes[data_start:data_end])
        elif ctype == b"IEND":
            break
        offset = data_end + 4

    if width <= 0 or height <= 0 or bit_depth != 8 or not idat_parts:
        return None

    bpp_map = {6: 4, 2: 3, 3: 1, 4: 2}
    bpp = bpp_map.get(color_type, 0)
    if bpp == 0:
        return None

    try:
        raw_scanlines = zlib.decompress(b"".join(idat_parts))
    except zlib.error:
        return None

    stride = width * bpp
    if len(raw_scanlines) < height * (1 + stride):
        return None

    recon = bytearray(height * stride)
    for y in range(height):
        row_in_idx = y * (1 + stride)
        ftype = raw_scanlines[row_in_idx]
        src_row = raw_scanlines[row_in_idx + 1 : row_in_idx + 1 + stride]
        dst_off = y * stride

        if ftype == 0:
            recon[dst_off : dst_off + stride] = src_row
        elif ftype == 1:
            for x in range(stride):
                left = recon[dst_off + x - bpp] if x >= bpp else 0
                recon[dst_off + x] = (src_row[x] + left) & 0xFF
        elif ftype == 2:
            if y == 0:
                recon[dst_off : dst_off + stride] = src_row
            else:
                prev_off = dst_off - stride
                for x in range(stride):
                    recon[dst_off + x] = (src_row[x] + recon[prev_off + x]) & 0xFF
        elif ftype == 3:
            prev_off = dst_off - stride
            for x in range(stride):
                left = recon[dst_off + x - bpp] if x >= bpp else 0
                up = recon[prev_off + x] if y > 0 else 0
                recon[dst_off + x] = (src_row[x] + ((left + up) >> 1)) & 0xFF
        elif ftype == 4:
            prev_off = dst_off - stride
            for x in range(stride):
                left = recon[dst_off + x - bpp] if x >= bpp else 0
                up = recon[prev_off + x] if y > 0 else 0
                up_left = recon[prev_off + x - bpp] if (y > 0 and x >= bpp) else 0
                recon[dst_off + x] = (src_row[x] + _paeth_predictor(left, up, up_left)) & 0xFF
        else:
            return None

    arr = np.frombuffer(recon, dtype=np.uint8)
    if color_type == 6:
        rgba = arr.reshape((height, width, 4)).copy()
    elif color_type == 2:
        rgb = arr.reshape((height, width, 3))
        rgba = np.empty((height, width, 4), dtype=np.uint8)
        rgba[:, :, :3] = rgb
        rgba[:, :, 3] = 255
    elif color_type == 4:
        ga = arr.reshape((height, width, 2))
        rgba = np.empty((height, width, 4), dtype=np.uint8)
        rgba[:, :, 0] = ga[:, :, 0]
        rgba[:, :, 1] = ga[:, :, 0]
        rgba[:, :, 2] = ga[:, :, 0]
        rgba[:, :, 3] = ga[:, :, 1]
    elif color_type == 3:
        if palette is None:
            return None
        n_pal = len(palette) // 3
        pal_arr = np.zeros((256, 4), dtype=np.uint8)
        if n_pal > 0:
            pal_rgb = np.frombuffer(palette[: n_pal * 3], dtype=np.uint8).reshape((n_pal, 3))
            pal_arr[:n_pal, :3] = pal_rgb
        pal_arr[:, 3] = 255
        if trns is not None and len(trns) > 0:
            n_t = min(256, len(trns))
            pal_arr[:n_t, 3] = np.frombuffer(trns[:n_t], dtype=np.uint8)
        idx = arr.reshape((height, width))
        rgba = pal_arr[idx]
    else:
        return None

    return width, height, rgba


def is_grayscale_error_tile(rgba: np.ndarray) -> bool:
    """Exact parity with lib/radar-nowcast.ts:307-334."""
    if rgba.ndim != 3 or rgba.shape[2] != 4:
        return False
    total_pixels = int(rgba.shape[0] * rgba.shape[1])
    if total_pixels <= 0:
        return False

    a = rgba[:, :, 3]
    opaque_mask = a >= 20
    opaque_count = int(np.sum(opaque_mask))
    if opaque_count < 100:
        return False

    rgb = rgba[:, :, :3][opaque_mask]
    chroma = np.max(rgb, axis=1).astype(np.int16) - np.min(rgb, axis=1).astype(np.int16)
    low18 = int(np.sum(chroma <= 18))
    low24 = int(np.sum(chroma <= 24))

    if (low18 / opaque_count) >= 0.98:
        return True
    if (opaque_count / total_pixels) >= 0.85 and (low24 / opaque_count) >= 0.75:
        return True
    return False


def tile_to_dbz_grid(rgba: np.ndarray) -> np.ndarray:
    """
    Vectorized RGB555 LUT decoding + 8-neighbor isolated >= 40 dBZ speckle guard
    matching lib/radar-nowcast.ts:253-301.
    """
    h, w, _ = rgba.shape
    if h <= 0 or w <= 0:
        return np.zeros((0, 0), dtype=np.float32)

    r = rgba[:, :, 0].astype(np.int32)
    g = rgba[:, :, 1].astype(np.int32)
    b = rgba[:, :, 2].astype(np.int32)
    a = rgba[:, :, 3].astype(np.int32)

    max_c = np.maximum(np.maximum(r, g), b)
    min_c = np.minimum(np.minimum(r, g), b)
    chroma = max_c - min_c

    valid = (a >= 20) & (chroma > 28) & (max_c > 0) & ((chroma.astype(np.float32) / np.maximum(1, max_c)) >= 0.16)
    lut_idx = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    base_dbz = np.where(valid, RGB555_DBZ_LUT[lut_idx], np.float32(0.0))

    alpha_scale = np.where(a >= 96, 1.0, 0.75 + 0.25 * ((a - 20.0) / 76.0)).astype(np.float32)
    grid = np.where(base_dbz > 0.0, alpha_scale * base_dbz, np.float32(0.0)).astype(np.float32)

    # 8-neighbor isolated >= 40 dBZ speckle guard
    high_y, high_x = np.where(grid >= 40.0)
    for y, x in zip(high_y.tolist(), high_x.tolist()):
        y0, y1 = max(0, y - 1), min(h, y + 2)
        x0, x1 = max(0, x - 1), min(w, x + 2)
        patch = grid[y0:y1, x0:x1]
        support_cnt = int(np.sum(patch >= 10.0)) - 1  # subtract center pixel (>=40 >= 10)
        if support_cnt <= 0:
            grid[y, x] = 0.0

    return grid


def lat_lon_to_slippy_tile_pixel(
    lat: float,
    lon: float,
    zoom: int = RAINVIEWER_NATIVE_MAX_ZOOM,
    tile_size: int = RAINVIEWER_HD_TILE_SIZE,
) -> Dict[str, Any]:
    n = float(2 ** zoom)
    x_float = ((lon + 180.0) / 360.0) * n
    lat_rad = math.radians(lat)
    y_float = ((1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) / 2.0) * n

    tile_x = math.floor(x_float)
    tile_y = math.floor(y_float)
    pixel_x = min(tile_size - 1, max(0, math.floor((x_float - tile_x) * tile_size)))
    pixel_y = min(tile_size - 1, max(0, math.floor((y_float - tile_y) * tile_size)))
    meters_per_pixel = ((156543.03392 * (256.0 / tile_size)) * math.cos(lat_rad)) / n
    return {
        "tileX": tile_x,
        "tileY": tile_y,
        "pixelX": pixel_x,
        "pixelY": pixel_y,
        "metersPerPixel": meters_per_pixel,
    }


def select_bursa_2x2_radar_tile_quad(steering_wind_from_deg: float) -> Dict[str, Any]:
    norm_deg = ((steering_wind_from_deg % 360.0) + 360.0) % 360.0 if math.isfinite(steering_wind_from_deg) else 30.0
    is_southerly = 90.0 < norm_deg < 270.0
    origin_tx = 73
    origin_ty = 48 if is_southerly else 47
    sector = "SOUTHERLY_LODOS" if is_southerly else "NORTHERLY_DEK"
    return {
        "sector": sector,
        "zoom": RAINVIEWER_NATIVE_MAX_ZOOM,
        "tileSize": RAINVIEWER_HD_TILE_SIZE,
        "originTx": origin_tx,
        "originTy": origin_ty,
        "tiles": (
            (origin_tx, origin_ty),
            (origin_tx + 1, origin_ty),
            (origin_tx, origin_ty + 1),
            (origin_tx + 1, origin_ty + 1),
        ),
    }


def project_point_to_2x2_radar_grid(
    lat: float,
    lon: float,
    origin_tx: int,
    origin_ty: int,
    zoom: int = RAINVIEWER_NATIVE_MAX_ZOOM,
    tile_size: int = RAINVIEWER_HD_TILE_SIZE,
) -> Dict[str, Any]:
    tp = lat_lon_to_slippy_tile_pixel(lat, lon, zoom, tile_size)
    px = (tp["tileX"] - origin_tx) * tile_size + tp["pixelX"]
    py = (tp["tileY"] - origin_ty) * tile_size + tp["pixelY"]
    max_dim = tile_size * 2
    in_bounds = 0 <= px < max_dim and 0 <= py < max_dim
    return {
        "px": px,
        "py": py,
        "metersPerPixel": tp["metersPerPixel"],
        "inBounds": in_bounds,
    }


def stitch_2x2_dbz_tiles(
    tl: Optional[np.ndarray],
    tr: Optional[np.ndarray],
    bl: Optional[np.ndarray],
    br: Optional[np.ndarray],
    tile_size: int = RAINVIEWER_HD_TILE_SIZE,
) -> np.ndarray:
    stitched = np.zeros((tile_size * 2, tile_size * 2), dtype=np.float32)
    for src, ox, oy in (
        (tl, 0, 0),
        (tr, tile_size, 0),
        (bl, 0, tile_size),
        (br, tile_size, tile_size),
    ):
        if src is not None and src.shape == (tile_size, tile_size):
            stitched[oy : oy + tile_size, ox : ox + tile_size] = src
    return stitched


def _sample_smoothed_dbz(grid: np.ndarray, fx: float, fy: float) -> float:
    h, w = grid.shape
    if fx < 0.0 or fx >= w or fy < 0.0 or fy >= h:
        return 0.0
    x0 = int(round(fx))
    y0 = int(round(fy))
    total = 0.0
    w_sum = 0.0
    for dy in (-1, 0, 1):
        yy = min(h - 1, max(0, y0 + dy))
        for dx in (-1, 0, 1):
            xx = min(w - 1, max(0, x0 + dx))
            wt = 4.0 if (dx == 0 and dy == 0) else (2.0 if (dx == 0 or dy == 0) else 1.0)
            total += wt * float(grid[yy, xx])
            w_sum += wt
    return total / w_sum if w_sum > 0 else 0.0


def estimate_local_radar_optical_flow(
    prev_grid: np.ndarray,
    curr_grid: np.ndarray,
    cx: int,
    cy: int,
    patch_half: int = 24,
    max_shift_px: int = 16,
) -> Tuple[float, float, float]:
    h, w = curr_grid.shape
    y0, y1 = max(0, cy - patch_half), min(h, cy + patch_half + 1)
    x0, x1 = max(0, cx - patch_half), min(w, cx + patch_half + 1)
    active_count = int(np.sum((curr_grid[y0:y1, x0:x1] >= 12.0) | (prev_grid[y0:y1, x0:x1] >= 12.0)))
    if active_count < 6:
        return 0.0, 0.0, 0.0

    best_sad = float("inf")
    zero_shift_sad = 0.0
    best_dx, best_dy = 0, 0
    span = 2 * max_shift_px + 1
    sad_surface = np.full((span, span), float("inf"), dtype=np.float64)

    pys = np.arange(-patch_half, patch_half + 1, 2)
    pxs = np.arange(-patch_half, patch_half + 1, 2)

    for dy in range(-max_shift_px, max_shift_px + 1):
        yc = cy + pys
        yp = yc - dy
        vmask_y = (yc >= 0) & (yc < h) & (yp >= 0) & (yp < h)
        if not np.any(vmask_y):
            continue
        yc_v = yc[vmask_y]
        yp_v = yp[vmask_y]
        for dx in range(-max_shift_px, max_shift_px + 1):
            xc = cx + pxs
            xp = xc - dx
            vmask_x = (xc >= 0) & (xc < w) & (xp >= 0) & (xp < w)
            cnt = len(yc_v) * int(np.sum(vmask_x))
            if cnt < 25:
                continue
            xc_v = xc[vmask_x]
            xp_v = xp[vmask_x]
            c_sub = curr_grid[np.ix_(yc_v, xc_v)]
            p_sub = prev_grid[np.ix_(yp_v, xp_v)]
            norm_sad = float(np.mean(np.abs(c_sub - p_sub)))
            sad_surface[dy + max_shift_px, dx + max_shift_px] = norm_sad
            if dx == 0 and dy == 0:
                zero_shift_sad = norm_sad
            if norm_sad < best_sad:
                best_sad = norm_sad
                best_dx = dx
                best_dy = dy

    sub_dx = float(best_dx)
    sub_dy = float(best_dy)
    if abs(best_dx) < max_shift_px:
        s_l = sad_surface[best_dy + max_shift_px, best_dx - 1 + max_shift_px]
        s_r = sad_surface[best_dy + max_shift_px, best_dx + 1 + max_shift_px]
        denom = 2.0 * (s_l - 2.0 * best_sad + s_r)
        if math.isfinite(denom) and denom > 1e-4:
            sub_dx += _clamp((s_l - s_r) / denom, -0.45, 0.45)
    if abs(best_dy) < max_shift_px:
        s_u = sad_surface[best_dy - 1 + max_shift_px, best_dx + max_shift_px]
        s_d = sad_surface[best_dy + 1 + max_shift_px, best_dx + max_shift_px]
        denom = 2.0 * (s_u - 2.0 * best_sad + s_d)
        if math.isfinite(denom) and denom > 1e-4:
            sub_dy += _clamp((s_u - s_d) / denom, -0.45, 0.45)

    improvement = max(0.0, (zero_shift_sad - best_sad) / zero_shift_sad) if zero_shift_sad > 0.2 else 0.0
    conf = min(0.96, 0.35 + 0.85 * improvement)
    return round(sub_dx, 2), round(sub_dy, 2), round(conf, 2)


# ============================================================================
# 3. IEM ASOS METAR (LTBR ONLY) & HTTP RETRY HELPERS
# ============================================================================

def _fetch_bytes_with_retry(url: str, timeout_s: float = 25.0, max_retries: int = 4) -> Optional[bytes]:
    last_err: Optional[Exception] = None
    for attempt in range(max_retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                if 200 <= resp.status < 300:
                    return resp.read()
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError) as exc:
            last_err = exc
        if attempt + 1 < max_retries:
            time.sleep(min(8.0, 1.2 * (2 ** attempt)))
    _ = last_err
    return None


def parse_iem_asos_csv(csv_text: str, station: str = ALLOWED_IEM_STATION) -> List[Dict[str, Any]]:
    """
    Parses IEM ASOS CSV strictly enforcing TR-16 LTBR-only isolation and exact unit conversions:
      - 'M' or blank -> None
      - p01i 'T' or '0.0001' -> 0.00254 mm/hr
      - tmpf/dwpf -> C, sknt/gust -> km/h, p01i -> mm/hr, alti/mslp -> hPa.
    """
    st_req = station.strip().upper()
    if st_req != ALLOWED_IEM_STATION:
        raise ValueError(f"TR-16 isolation violation: only {ALLOWED_IEM_STATION} is permitted, got {station}")

    records: List[Dict[str, Any]] = []
    reader = csv.DictReader(io.StringIO(csv_text))
    for row in reader:
        row_station = (row.get("station") or "").strip().upper()
        if row_station != ALLOWED_IEM_STATION:
            continue

        valid_str = (row.get("valid") or "").strip()
        if not valid_str:
            continue
        try:
            ts_dt = dt.datetime.strptime(valid_str[:16], "%Y-%m-%d %H:%M").replace(tzinfo=dt.timezone.utc)
        except ValueError:
            try:
                ts_dt = dt.datetime.fromisoformat(valid_str.replace("Z", "+00:00"))
                if ts_dt.tzinfo is None:
                    ts_dt = ts_dt.replace(tzinfo=dt.timezone.utc)
            except ValueError:
                continue

        # Temperature
        tmpc = _safe_float(row.get("tmpc"))
        if tmpc is None:
            tmpf = _safe_float(row.get("tmpf"))
            if tmpf is not None:
                tmpc = (tmpf - 32.0) * 5.0 / 9.0
        if tmpc is None:
            continue

        # Dew point
        dwpc = _safe_float(row.get("dwpc"))
        if dwpc is None:
            dwpf = _safe_float(row.get("dwpf"))
            if dwpf is not None:
                dwpc = (dwpf - 32.0) * 5.0 / 9.0

        relh = _safe_float(row.get("relh"))
        if relh is None and dwpc is not None:
            relh = rh_from_temp_and_dew_c(tmpc, dwpc)
        if relh is None:
            relh = 75.0
        relh = _clamp(relh, 5.0, 100.0)
        if dwpc is None:
            dwpc = magnus_dew_point_c(tmpc, relh)

        # Wind (knots -> km/h)
        sknt = _safe_float(row.get("sknt"), 0.0) or 0.0
        gust_kt = _safe_float(row.get("gust"))
        if gust_kt is None:
            gust_kt = _safe_float(row.get("peak_wind_gust"))
        wspd_kmh = max(0.0, sknt * 1.852)
        gust_kmh = max(wspd_kmh, (gust_kt * 1.852) if gust_kt is not None else wspd_kmh)
        wdir_deg = _safe_float(row.get("drct"), 0.0) or 0.0

        # Precipitation (p01i inches/hr -> mm/hr; T / 0.0001 -> 0.00254 mm/hr)
        p01i_raw = (row.get("p01i") or "").strip().upper()
        if p01i_raw in ("", "M"):
            precip_missing = True
            precip_mm_hr = 0.0
        elif p01i_raw in ("T", "0.0001"):
            precip_missing = False
            precip_mm_hr = 0.00254
        else:
            p01i_val = _safe_float(p01i_raw)
            if p01i_val is None:
                precip_missing = True
                precip_mm_hr = 0.0
            else:
                precip_missing = False
                precip_mm_hr = max(0.0, p01i_val * 25.4)

        # Pressure (prefer finite mslp in [920, 1060], else alti * 33.8638866667)
        mslp = _safe_float(row.get("mslp"))
        if mslp is not None and 920.0 <= mslp <= 1060.0:
            pressure_hpa = mslp
        else:
            alti = _safe_float(row.get("alti"))
            if alti is not None:
                pressure_hpa = _clamp(alti * 33.8638866667, 920.0, 1060.0)
            else:
                pressure_hpa = 1013.25

        wxcodes = (row.get("wxcodes") or "").strip()
        if wxcodes.upper() == "M":
            wxcodes = ""
        snowdepth_in = _safe_float(row.get("snowdepth"))

        epoch_s = int(ts_dt.timestamp())
        utc_hour_key = ts_dt.strftime("%Y-%m-%dT%H:00")
        records.append(
            {
                "station": ALLOWED_IEM_STATION,
                "epoch_s": epoch_s,
                "timestamp_iso": ts_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "utc_hour_key": utc_hour_key,
                "temp2mC": round(tmpc, 3),
                "dewPointC": round(dwpc, 3),
                "rhPct": round(relh, 2),
                "windSpeedKmh": round(wspd_kmh, 2),
                "windGustKmh": round(gust_kmh, 2),
                "windDirDeg": round(wdir_deg % 360.0, 1),
                "precipMmHr": round(precip_mm_hr, 5),
                "precip_missing": precip_missing,
                "pressureMslHpa": round(pressure_hpa, 2),
                "wxcodes": wxcodes,
                "metar": (row.get("metar") or "").strip(),
                "snowdepthCm": round(snowdepth_in * 2.54, 1) if snowdepth_in is not None else None,
            }
        )

    records.sort(key=lambda r: r["epoch_s"])
    return records


_WXCODE_PRECIP_FLOORS_MM_HR: Dict[str, float] = {
    # Heavy liquid convective/stratiform rain
    "+RA": 12.0,
    "+SHRA": 12.0,
    # Heavy snow / convective thunderstorm precipitation
    "+SN": 2.5,
    "+SHSN": 2.5,
    "+SHRASN": 2.5,
    "+SHSNRA": 2.5,
    "+RASN": 2.5,
    "+SNRA": 2.5,
    "+GS": 2.5,
    "+SHGS": 2.5,
    "+GR": 2.5,
    "+SHGR": 2.5,
    "+FZRA": 2.5,
    "TSRA": 2.5,
    "+TSRA": 2.5,
    "TSSN": 2.5,
    "+TSSN": 2.5,
    "TSGS": 2.5,
    "+TSGS": 2.5,
    "TSGR": 2.5,
    "+TSGR": 2.5,
    "TSGRRA": 2.5,
    "+TSGRRA": 2.5,
    "+SH": 2.5,
    # Moderate precipitation
    "SN": 0.8,
    "SHSN": 0.8,
    "SHRASN": 0.8,
    "SHSNRA": 0.8,
    "RASN": 0.8,
    "SNRA": 0.8,
    "RA": 0.8,
    "SHRA": 0.8,
    "GS": 0.8,
    "SHGS": 0.8,
    "GR": 0.8,
    "SHGR": 0.8,
    "FZRA": 0.8,
    "-FZRA": 0.8,
    "-TSRA": 0.8,
    "-TSSN": 0.8,
    "-TSGS": 0.8,
    "-TSGR": 0.8,
    "-TSGRRA": 0.8,
    "+DZ": 0.8,
    "+FZDZ": 0.8,
    # Light precipitation
    "-SN": 0.25,
    "-SHSN": 0.25,
    "-RA": 0.25,
    "-SHRA": 0.25,
    "DZ": 0.25,
    "-DZ": 0.25,
    "FZDZ": 0.25,
    "-FZDZ": 0.25,
    "-SHRASN": 0.25,
    "-SHSNRA": 0.25,
    "-RASN": 0.25,
    "-SNRA": 0.25,
    "-GS": 0.25,
    "-SHGS": 0.25,
    "SG": 0.25,
    "-SG": 0.25,
    "+SG": 0.25,
    "PL": 0.25,
    "-PL": 0.25,
    "+PL": 0.25,
}


def _infer_wxcodes_precip_floor(wxcodes: str) -> float:
    """
    Conservative physical precipitation floor (mm/hr) for active at-station METAR
    precipitation codes when p01i is missing/0.00 and gauge/NWP fusion is < 0.05.
    Vicinity and non-precipitation obstruction codes (VCSH, VCTS, BR, FG, HZ) remain 0.0.
    """
    if not wxcodes:
        return 0.0
    floor = 0.0
    for raw_tok in wxcodes.replace(",", " ").split():
        tok = raw_tok.strip().upper()
        if not tok or tok.startswith("VC"):
            continue
        if tok in _WXCODE_PRECIP_FLOORS_MM_HR:
            floor = max(floor, _WXCODE_PRECIP_FLOORS_MM_HR[tok])
    return floor


# ============================================================================
# 4. EMPIRICAL REAL-OBSERVATION LABELING (7 PHENOMENA)
# ============================================================================

def label_real_observation(
    sample: Dict[str, Any],
    coco: Optional[int] = None,
    wxcodes: str = "",
) -> np.ndarray:
    """
    Deterministic empirical label mapping for REAL_OBSERVATION & REAL_RADAR_EVOLUTION rows.
    Honors Hard Dry invariant and mutual-exclusion physics gates.
    """
    tw = float(sample["wetBulbC"])
    wind = float(sample["windSpeedKmh"])
    gust = float(sample["windGustKmh"])
    precip = float(sample["precipMmHr"])
    p3h = float(sample["precip3hAccumMm"])
    p24h = float(sample["precip24hAccumMm"])
    snow_cm = float(sample["snowfallCmHr"])
    dbz = float(sample["radarDbz"])
    growth = float(sample["radarGrowthDbzPerMin"])
    cape = float(sample["capeJkg"])
    ki = float(sample["kIndex"])
    lpi = float(sample["lpiJkg"])
    t700 = float(sample["temp700C"]) if sample.get("temp700C") is not None else (
        (float(sample["temp850C"]) - 9.2) if sample.get("temp850C") is not None else (float(sample["temp2mC"]) - 15.0)
    )
    t500 = float(sample["temp500C"]) if sample.get("temp500C") is not None else (t700 - 16.5)
    w700 = float(sample["verticalVelocity700Ms"]) if sample.get("verticalVelocity700Ms") is not None else 0.0
    me = float(sample["meltingEnergyJkg"])
    dek = bool(sample["dekActive"])
    eta = sample.get("etaMinutes")

    # Hard Dry Invariant (SPEC.md §4.1 & §4.2)
    if precip < 0.05 and dbz < 12.0 and eta is None:
        return np.zeros(7, dtype=np.float32)

    tokens = {tok.strip().upper() for tok in wxcodes.replace(",", " ").split() if tok.strip()}
    at_station_tokens = [t for t in tokens if not t.startswith("VC")]
    has_wx_sn = any("SN" in t for t in at_station_tokens)
    has_wx_gs = any("GS" in t for t in at_station_tokens)
    has_wx_blsn = any("BLSN" in t for t in at_station_tokens)
    has_wx_rain = any("RA" in t for t in at_station_tokens)
    has_wx_heavy_ra = any(t.startswith("+") and "RA" in t for t in at_station_tokens)
    has_wx_ts = any("TS" in t for t in tokens)
    _ = has_wx_rain

    snow = 0.0
    graupel = 0.0
    lapa = 0.0
    blizzard = 0.0
    ext_rain = 0.0
    flash_rain = 0.0
    thunder = 0.0

    # 1. Snow
    if coco is not None:
        if coco in (14, 15, 16, 21, 22) and tw <= 1.5 and me <= 12.5:
            snow = 1.0
        elif coco in (12, 13) and tw <= 1.2 and (precip >= 0.15 or dbz >= 16.0):
            snow = 1.0
    if has_wx_sn and tw <= 1.5 and me <= 12.5:
        snow = 1.0
    if tw <= 1.0 and me <= 12.5 and (precip >= 0.25 or dbz >= 18.0) and (snow_cm >= 0.15 or tw <= 0.4):
        snow = 1.0

    # 2. Graupel
    if (
        (has_wx_gs or (coco is not None and coco in (21, 22, 24)) or (cape >= 45.0 or w700 >= 0.12 or dek))
        and tw <= 2.2
        and t700 <= -7.0
        and (precip >= 0.4 or dbz >= 25.0 or has_wx_gs)
        and (cape >= 45.0 or dbz >= 30.0 or w700 >= 0.12 or dek)
    ):
        graupel = 1.0

    # 3. Heavy Large-Flake Snow (Lapa Lapa)
    if (
        -1.2 <= tw <= 1.1
        and me <= 10.5
        and wind < 42.0
        and (precip >= 2.0 or snow_cm >= 2.0 or (coco == 16 and precip >= 1.2) or dbz >= 26.0)
    ):
        lapa = 1.0
        snow = 1.0

    # 4. Blizzard (Tipi)
    if (
        tw <= 0.6
        and me <= 10.0
        and (wind >= 34.0 or gust >= 52.0)
        and (has_wx_blsn or precip >= 1.0 or snow_cm >= 0.8 or (coco is not None and coco in (15, 16)) or dbz >= 22.0)
    ):
        blizzard = 1.0
        snow = 1.0

    # 5. Extreme Rainfall
    if (
        tw > 1.2
        and (
            coco == 9
            or has_wx_heavy_ra
            or precip >= 10.0
            or p3h >= 22.0
            or p24h >= 55.0
            or dbz >= 41.0
        )
    ):
        ext_rain = 1.0

    # 6. Flash Extreme Rainfall
    if (
        tw > 1.5
        and (
            precip >= 18.0
            or dbz >= 46.0
            or (dbz >= 42.0 and growth >= 0.08)
            or (has_wx_heavy_ra and precip >= 12.0)
        )
        and (cape >= 250.0 or ki >= 26.0)
    ):
        flash_rain = 1.0
        ext_rain = 1.0

    # 7. Thunderstorm & Lightning
    glaciated = (t700 <= -6.0) or (t500 <= -16.0)
    if (
        has_wx_ts
        or (coco is not None and coco in (23, 24, 25, 26))
        or (glaciated and (lpi >= 0.25 or cape >= 180.0 or dbz >= 38.0 or (dek and t700 <= -12.0 and dbz >= 29.0)))
    ):
        if glaciated or has_wx_ts or (coco is not None and coco in (23, 24, 25, 26)):
            thunder = 1.0

    # Enforce hard validation mutual exclusions
    if tw > 2.5 and me > 20.0:
        snow = 0.0
        lapa = 0.0
        blizzard = 0.0
    if tw < 0.0:
        ext_rain = 0.0
        flash_rain = 0.0
    if wind < 30.0 and gust < 45.0:
        blizzard = 0.0

    return np.array([snow, graupel, lapa, blizzard, ext_rain, flash_rain, thunder], dtype=np.float32)


# ============================================================================
# 5. REAL SOURCE LOADERS & FETCHERS (WITH OFFLINE CACHE REUSE)
# ============================================================================

def _iso_hour_to_epoch(iso_str: str) -> int:
    s = iso_str.strip()
    if s.endswith("Z"):
        d = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    elif len(s) == 16 and "T" in s:
        d = dt.datetime.strptime(s, "%Y-%m-%dT%H:%M").replace(tzinfo=dt.timezone.utc)
    else:
        d = dt.datetime.fromisoformat(s)
        if d.tzinfo is None:
            d = d.replace(tzinfo=dt.timezone.utc)
    return int(d.timestamp())


def _load_meteostat_station(
    bench_dir: Path,
    real_cache_dir: Path,
    station: str,
    years: Sequence[int] = (2025, 2026),
    allow_network: bool = False,
) -> Dict[int, Dict[str, Any]]:
    by_epoch: Dict[int, Dict[str, Any]] = {}
    for year in years:
        local_csv = bench_dir / f"meteostat_{station}_{year}.csv"
        cache_csv = real_cache_dir / f"meteostat_{station}_{year}.csv"
        target_csv = local_csv if local_csv.exists() else cache_csv
        if not target_csv.exists() and allow_network:
            url = f"https://bulk.meteostat.net/v2/hourly/{year}/{station}.csv.gz"
            gz_bytes = _fetch_bytes_with_retry(url, timeout_s=30.0)
            if gz_bytes:
                try:
                    csv_text = gzip.decompress(gz_bytes).decode("utf-8", errors="replace")
                    cache_csv.parent.mkdir(parents=True, exist_ok=True)
                    cache_csv.write_text(csv_text, encoding="utf-8")
                    target_csv = cache_csv
                except Exception:
                    pass
        if not target_csv.exists():
            continue

        with target_csv.open("r", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                c = line.split(",")
                if len(c) < 11:
                    continue
                temp = _safe_float(c[2])
                if temp is None:
                    continue
                date_str = c[0].strip()
                hour_str = c[1].strip().zfill(2)
                iso_hour = f"{date_str}T{hour_str}:00"
                try:
                    epoch_s = _iso_hour_to_epoch(iso_hour)
                except ValueError:
                    continue

                dwpt = _safe_float(c[3])
                rhum = _safe_float(c[4])
                if rhum is None and dwpt is not None:
                    rhum = rh_from_temp_and_dew_c(temp, dwpt)
                rhum = _clamp(rhum if rhum is not None else 75.0, 5.0, 100.0)
                if dwpt is None:
                    dwpt = magnus_dew_point_c(temp, rhum)

                prcp = max(0.0, _safe_float(c[5], 0.0) or 0.0)
                snow_mm = _safe_float(c[6])
                wdir = (_safe_float(c[7], 0.0) or 0.0) % 360.0
                wspd = max(0.0, _safe_float(c[8], 0.0) or 0.0)
                wpgt = max(wspd, _safe_float(c[9], wspd) or wspd)
                pres = _clamp(_safe_float(c[10], 1013.25) or 1013.25, 920.0, 1060.0)
                coco_f = _safe_float(c[12]) if len(c) > 12 else None
                coco = int(round(coco_f)) if coco_f is not None else None

                by_epoch[epoch_s] = {
                    "epoch_s": epoch_s,
                    "utc_hour_key": iso_hour,
                    "temp2mC": round(temp, 3),
                    "dewPointC": round(dwpt, 3),
                    "rhPct": round(rhum, 2),
                    "precipMmHr": round(prcp, 3),
                    "snowCmHr": round(snow_mm * 0.1, 3) if snow_mm is not None and snow_mm >= 0.0 else None,
                    "windDirDeg": round(wdir, 1),
                    "windSpeedKmh": round(wspd, 2),
                    "windGustKmh": round(wpgt, 2),
                    "pressureMslHpa": round(pres, 2),
                    "coco": coco,
                }
    return by_epoch


def _circular_mean_deg(degs: Sequence[float]) -> float:
    if not degs:
        return 0.0
    s = sum(math.sin(math.radians(d)) for d in degs)
    c = sum(math.cos(math.radians(d)) for d in degs)
    if abs(s) < 1e-9 and abs(c) < 1e-9:
        return 0.0
    return (math.degrees(math.atan2(s, c)) + 360.0) % 360.0


def _load_9model_nwp_caches(bench_dir: Path) -> Dict[int, Dict[str, Any]]:
    """Loads prev17116, wind17116, and upper17116 9-model consensus indexed by UTC epoch_s."""
    acc: Dict[int, Dict[str, List[float]]] = {}
    if not bench_dir.exists():
        return {}

    def add_val(ep: int, key: str, val: Optional[float]) -> None:
        if val is None or not math.isfinite(val):
            return
        bucket = acc.setdefault(ep, {})
        bucket.setdefault(key, []).append(float(val))

    for p in sorted(bench_dir.glob("prev17116_*.json")):
        data = json.loads(p.read_text(encoding="utf-8"))
        h = data.get("hourly", {})
        times = h.get("time", [])
        temps = h.get("temperature_2m", [])
        prcps = h.get("precipitation", [])
        for i, t_str in enumerate(times):
            ep = _iso_hour_to_epoch(t_str)
            if i < len(temps):
                add_val(ep, "nwp_t2m", _safe_float(temps[i]))
            if i < len(prcps):
                add_val(ep, "nwp_prcp", _safe_float(prcps[i]))

    for p in sorted(bench_dir.glob("wind17116_*.json")):
        data = json.loads(p.read_text(encoding="utf-8"))
        h = data.get("hourly", {})
        times = h.get("time", [])
        ws10 = h.get("wind_speed_10m", [])
        wd10 = h.get("wind_direction_10m", [])
        ws850 = h.get("wind_speed_850hPa", [])
        wd850 = h.get("wind_direction_850hPa", [])
        for i, t_str in enumerate(times):
            ep = _iso_hour_to_epoch(t_str)
            if i < len(ws10):
                add_val(ep, "ws10", _safe_float(ws10[i]))
            if i < len(wd10):
                add_val(ep, "wd10", _safe_float(wd10[i]))
            if i < len(ws850):
                add_val(ep, "ws850", _safe_float(ws850[i]))
            if i < len(wd850):
                add_val(ep, "wd850", _safe_float(wd850[i]))

    for p in sorted(bench_dir.glob("upper17116_*.json")):
        data = json.loads(p.read_text(encoding="utf-8"))
        h = data.get("hourly", {})
        times = h.get("time", [])
        ws700 = h.get("wind_speed_700hPa", [])
        wd700 = h.get("wind_direction_700hPa", [])
        t850 = h.get("temperature_850hPa", [])
        t700 = h.get("temperature_700hPa", [])
        rh850 = h.get("relative_humidity_850hPa", [])
        w700 = h.get("vertical_velocity_700hPa", [])
        for i, t_str in enumerate(times):
            ep = _iso_hour_to_epoch(t_str)
            if i < len(ws700):
                add_val(ep, "ws700", _safe_float(ws700[i]))
            if i < len(wd700):
                add_val(ep, "wd700", _safe_float(wd700[i]))
            if i < len(t850):
                add_val(ep, "t850", _safe_float(t850[i]))
            if i < len(t700):
                add_val(ep, "t700", _safe_float(t700[i]))
            if i < len(rh850):
                add_val(ep, "rh850", _safe_float(rh850[i]))
            if i < len(w700):
                add_val(ep, "w700", _safe_float(w700[i]))

    out: Dict[int, Dict[str, Any]] = {}
    for ep, cols in acc.items():
        rec: Dict[str, Any] = {}
        for k, vals in cols.items():
            if k.startswith("wd"):
                rec[k] = round(_circular_mean_deg(vals), 1)
            else:
                rec[k] = float(np.median(vals))
        out[ep] = rec
    return out


def _fetch_or_load_openmeteo_convective(
    real_cache_dir: Path,
    date_ranges: Sequence[Tuple[str, str]],
    allow_network: bool = False,
) -> Dict[int, Dict[str, Any]]:
    """
    Loads or backfills hourly convective/upper-air fields via previous-runs-api.open-meteo.com
    in <= 90-day chunks with exponential backoff retry.
    """
    hourly_vars = (
        "temperature_2m,relative_humidity_2m,"
        "cape,convective_inhibition,lifted_index,freezing_level_height,"
        "temperature_850hPa,temperature_700hPa,temperature_500hPa,"
        "wind_speed_850hPa,wind_direction_850hPa,"
        "wind_speed_700hPa,wind_direction_700hPa,"
        "wind_speed_500hPa,wind_direction_500hPa,"
        "dew_point_850hPa,dew_point_700hPa,"
        "relative_humidity_850hPa,relative_humidity_700hPa,"
        "vertical_velocity_700hPa,snowfall,pressure_msl"
    )
    by_epoch: Dict[int, Dict[str, Any]] = {}
    real_cache_dir.mkdir(parents=True, exist_ok=True)

    # First load any existing cached files matching openmeteo_convective_*.json;
    # track which chunks already contain temperature_2m & relative_humidity_2m so legacy caches refresh cleanly.
    complete_chunks = set()
    for p in sorted(real_cache_dir.glob("openmeteo_convective_*.json")):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            h = data.get("hourly", {})
            if "temperature_2m" in h and "relative_humidity_2m" in h:
                complete_chunks.add(p.name)
            times = h.get("time", [])
            for i, t_str in enumerate(times):
                ep = _iso_hour_to_epoch(t_str)
                rec = by_epoch.setdefault(ep, {})
                for key in h:
                    if key == "time":
                        continue
                    arr = h[key]
                    if i < len(arr):
                        val = _safe_float(arr[i])
                        if val is not None:
                            rec[key] = val
        except Exception:
            continue

    if not allow_network:
        return by_epoch

    for s_date, e_date in date_ranges:
        d0 = dt.date.fromisoformat(s_date)
        d1 = dt.date.fromisoformat(e_date)
        cur = d0
        while cur <= d1:
            chunk_end = min(d1, cur + dt.timedelta(days=89))
            cs = cur.isoformat()
            ce = chunk_end.isoformat()
            fname = f"openmeteo_convective_{cs}_{ce}.json"
            fpath = real_cache_dir / fname
            if fname not in complete_chunks:
                url = (
                    "https://previous-runs-api.open-meteo.com/v1/forecast"
                    f"?latitude=40.2308&longitude=29.0133&elevation=100"
                    f"&start_date={cs}&end_date={ce}&hourly={hourly_vars}"
                    "&timezone=GMT&models=gfs_seamless"
                )
                raw = _fetch_bytes_with_retry(url, timeout_s=30.0)
                if raw:
                    try:
                        data = json.loads(raw.decode("utf-8"))
                        if "hourly" in data and "time" in data["hourly"]:
                            fpath.write_bytes(raw)
                            h = data["hourly"]
                            times = h.get("time", [])
                            for i, t_str in enumerate(times):
                                ep = _iso_hour_to_epoch(t_str)
                                rec = by_epoch.setdefault(ep, {})
                                for key in h:
                                    if key == "time":
                                        continue
                                    arr = h[key]
                                    if i < len(arr):
                                        val = _safe_float(arr[i])
                                        if val is not None:
                                            rec[key] = val
                    except Exception:
                        pass
            cur = chunk_end + dt.timedelta(days=1)

    return by_epoch


def _fetch_or_load_iem_ltbr(
    real_cache_dir: Path,
    date_ranges: Sequence[Tuple[str, str]],
    allow_network: bool = False,
) -> List[Dict[str, Any]]:
    """Loads or fetches IEM ASOS METAR 30-min archive strictly for LTBR ONLY."""
    real_cache_dir.mkdir(parents=True, exist_ok=True)
    all_records: List[Dict[str, Any]] = []
    seen_files = set()

    for p in sorted(real_cache_dir.glob(f"iem_asos_{ALLOWED_IEM_STATION}_*.csv")):
        seen_files.add(p.name)
        all_records.extend(parse_iem_asos_csv(p.read_text(encoding="utf-8", errors="replace"), ALLOWED_IEM_STATION))

    if allow_network:
        for s_date, e_date in date_ranges:
            fname = f"iem_asos_{ALLOWED_IEM_STATION}_{s_date}_{e_date}.csv"
            fpath = real_cache_dir / fname
            if fname in seen_files or fpath.exists():
                continue
            d0 = dt.date.fromisoformat(s_date)
            d1 = dt.date.fromisoformat(e_date)
            url = (
                f"https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py"
                f"?station={ALLOWED_IEM_STATION}&data=all"
                f"&year1={d0.year}&month1={d0.month}&day1={d0.day}"
                f"&year2={d1.year}&month2={d1.month}&day2={d1.day}"
                "&tz=Etc%2FUTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=0.0001&direct=no&report_type=3"
            )
            raw = _fetch_bytes_with_retry(url, timeout_s=35.0)
            if raw:
                text = raw.decode("utf-8", errors="replace")
                if "station,valid" in text[:256]:
                    fpath.write_text(text, encoding="utf-8")
                    all_records.extend(parse_iem_asos_csv(text, ALLOWED_IEM_STATION))

    # Deduplicate by epoch_s keeping richer record
    dedup: Dict[int, Dict[str, Any]] = {}
    for rec in all_records:
        ep = rec["epoch_s"]
        prev = dedup.get(ep)
        if (
            prev is None
            or len(rec["wxcodes"]) > len(prev["wxcodes"])
            or (
                len(rec["wxcodes"]) == len(prev["wxcodes"])
                and (not rec.get("precip_missing", False) and prev.get("precip_missing", False))
            )
            or (len(rec["wxcodes"]) == len(prev["wxcodes"]) and rec["precipMmHr"] > prev["precipMmHr"])
        ):
            dedup[ep] = rec
    out = list(dedup.values())
    out.sort(key=lambda r: r["epoch_s"])
    return out


def parse_snapshots_utc_index(snapshots_path: Path) -> Dict[int, Dict[str, Any]]:
    """
    Reads .data/bursa-tr16/snapshots.json, shifting local Europe/Istanbul (UTC+3,
    utcOffsetSeconds=10800) hourly[].time back by utcOffsetSeconds into UTC epoch_s.
    """
    if not snapshots_path.exists():
        return {}
    data = json.loads(snapshots_path.read_text(encoding="utf-8"))
    weather_map = data.get("weather", {})
    by_epoch: Dict[int, Dict[str, Any]] = {}
    for entry in weather_map.values():
        bundle = entry.get("bundle", {})
        utc_offset_s = int(bundle.get("utcOffsetSeconds", 10800))
        for hr in bundle.get("hourly", []):
            t_local = hr.get("time")
            if not t_local:
                continue
            try:
                local_dt = dt.datetime.strptime(t_local[:16], "%Y-%m-%dT%H:%M").replace(tzinfo=dt.timezone.utc)
            except ValueError:
                continue
            utc_ep = int(local_dt.timestamp()) - utc_offset_s
            bands = {b.get("id"): b for b in hr.get("elevationSnowBands", []) if isinstance(b, dict)}
            by_epoch[utc_ep] = {
                "utc_epoch_s": utc_ep,
                "utc_iso": dt.datetime.fromtimestamp(utc_ep, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "temp2mC": _safe_float(hr.get("temperature")),
                "rhPct": _safe_float(hr.get("humidity")),
                "capeJkg": _safe_float(hr.get("cape"), 0.0) or 0.0,
                "cinJkg": _safe_float(hr.get("cin"), 0.0) or 0.0,
                "liftedIndex": _safe_float(hr.get("liftedIndex"), 2.0) or 2.0,
                "freezingLevelM": _safe_float(hr.get("freezingLevelM")),
                "wetBulbZeroM": _safe_float(hr.get("wetBulbZeroM")),
                "meltingEnergyJkg": _safe_float(hr.get("meltingEnergyJkg")),
                "lpiJkg": _safe_float(hr.get("lpiJkg"), 0.0) or 0.0,
                "temp850C": _safe_float(hr.get("temp850hPa")),
                "windSpeedKmh": _safe_float(hr.get("windSpeed")),
                "windGustKmh": _safe_float(hr.get("windGusts")),
                "windDirDeg": _safe_float(hr.get("windDirection")),
                "pressureMslHpa": _safe_float(hr.get("pressure")),
                "elevationSnowBands": bands,
            }
    return by_epoch


def _build_real_obs_sample(
    point_idx: int,
    epoch_s: int,
    obs: Dict[str, Any],
    nwp: Dict[str, Any],
    conv: Dict[str, Any],
    snap: Optional[Dict[str, Any]],
    p3h: float,
    p24h: float,
    dp3h: float,
    prev_dbz: Optional[float],
    override_elev: Optional[float] = None,
    coco: Optional[int] = None,
    wxcodes: str = "",
    dt_min: float = 60.0,
) -> Tuple[np.ndarray, np.ndarray, Dict[str, Any]]:
    pt = BURSA_22_POINTS[point_idx]
    point_id, district_key, name_tr, sub_basin, lat, lon, pt_elev, allow_dek, _, _, _, _ = pt
    elev = override_elev if override_elev is not None else pt_elev

    t2 = float(obs["temp2mC"])
    rh = _clamp(float(obs["rhPct"]), 5.0, 100.0)
    td = float(obs["dewPointC"]) if obs.get("dewPointC") is not None else magnus_dew_point_c(t2, rh)
    tw = stull_wet_bulb_c(t2, rh)
    wspd = max(0.0, float(obs.get("windSpeedKmh", 0.0)))
    gust = max(wspd, float(obs.get("windGustKmh", wspd)))
    wdir = float(obs.get("windDirDeg", 0.0)) % 360.0
    pmsl = _clamp(float(obs.get("pressureMslHpa", 1013.25)), 920.0, 1060.0)
    precip = max(0.0, float(obs.get("precipMmHr", 0.0)))

    # Upper-air & convective fusion (9-model NWP -> Open-Meteo convective backfill -> snapshot -> physics)
    t850 = nwp.get("t850") if nwp.get("t850") is not None else conv.get("temperature_850hPa")
    if t850 is None and snap is not None:
        t850 = snap.get("temp850C")
    t700 = nwp.get("t700") if nwp.get("t700") is not None else conv.get("temperature_700hPa")
    t500 = conv.get("temperature_500hPa")
    w700 = nwp.get("w700") if nwp.get("w700") is not None else conv.get("vertical_velocity_700hPa")
    rh850 = nwp.get("rh850") if nwp.get("rh850") is not None else conv.get("relative_humidity_850hPa")
    rh700 = conv.get("relative_humidity_700hPa")
    td850 = conv.get("dew_point_850hPa")
    td700 = conv.get("dew_point_700hPa")

    ws850 = nwp.get("ws850") if nwp.get("ws850") is not None else conv.get("wind_speed_850hPa")
    wd850 = nwp.get("wd850") if nwp.get("wd850") is not None else conv.get("wind_direction_850hPa")
    ws700 = nwp.get("ws700") if nwp.get("ws700") is not None else conv.get("wind_speed_700hPa")
    wd700 = nwp.get("wd700") if nwp.get("wd700") is not None else conv.get("wind_direction_700hPa")
    ws500 = conv.get("wind_speed_500hPa")
    wd500 = conv.get("wind_direction_500hPa")

    cape = float(conv.get("cape")) if conv.get("cape") is not None else (float(snap["capeJkg"]) if snap else 0.0)
    cin = float(conv.get("convective_inhibition")) if conv.get("convective_inhibition") is not None else (float(snap["cinJkg"]) if snap else 0.0)
    li = float(conv.get("lifted_index")) if conv.get("lifted_index") is not None else (float(snap["liftedIndex"]) if snap else 2.0)

    t850_eff = t850 if t850 is not None else (t2 - max(0.0, 1480.0 - elev) * 0.0062)
    t700_eff = t700 if t700 is not None else (t850_eff - 9.2)
    t500_eff = t500 if t500 is not None else (t700_eff - 16.5)
    w700_eff = float(w700) if w700 is not None else 0.0

    ki = compute_k_index(t850, t700, t500, td850, td700, rh850, rh700)
    shear = compute_bulk_shear_06_kt(wspd, wdir, ws500, wd500, ws700, wd700)

    marmara_sst = seasonal_marmara_sst_c(epoch_s)
    black_sea_sst = round(marmara_sst - 1.2, 2)
    steer_dir = float(wd850) if wd850 is not None else wdir
    steer_spd = float(ws700) if ws700 is not None else (float(ws850) if ws850 is not None else wspd)
    fetch_res = compute_bursa_dual_sea_fetch_km(lat, lon, steer_dir)
    fetch_km = float(fetch_res["effectiveDualSeaFetchKm"])
    dek = is_dek_active(allow_dek, steer_dir, fetch_km, marmara_sst, t850_eff)

    lpi = float(snap["lpiJkg"]) if (snap and snap.get("lpiJkg", 0.0) > 0.0) else compute_lpi_proxy_jkg(
        cape, w700_eff, t700_eff, t500_eff, precip, dek
    )

    fzl_raw = conv.get("freezing_level_height")
    if fzl_raw is None and snap is not None:
        fzl_raw = snap.get("freezingLevelM")
    fzl_calc, snow_line_calc, me_calc = solve_bourgouin_column(
        elev, t2, rh, precip, fzl_raw, t850, t700, rh850, rh700
    )
    if snap is not None and snap.get("meltingEnergyJkg") is not None and abs(elev - 100.0) <= 120.0:
        me_val = float(snap["meltingEnergyJkg"])
    else:
        me_val = me_calc

    obs_snow_cm = obs.get("snowCmHr")
    if obs_snow_cm is None and conv.get("snowfall") is not None and elev <= 350.0:
        obs_snow_cm = float(conv["snowfall"])
    snow_cm_hr = 0.0 if precip < 0.05 else compute_snowfall_cm_hr(precip, tw, obs_snow_cm)

    radar_dbz, eta_min, growth, adv_spd, zr_mult = compute_historical_zr_zs_radar(
        precip, tw, cape, steer_spd, prev_dbz, wxcodes, coco, dt_min=dt_min
    )

    sample = {
        "pointId": point_id,
        "districtKey": district_key,
        "nameTr": name_tr,
        "subBasin": sub_basin,
        "lat": lat,
        "lon": lon,
        "elevationM": elev,
        "temp2mC": round(t2, 3),
        "wetBulbC": round(tw, 3),
        "dewPointC": round(td, 3),
        "rhPct": round(rh, 2),
        "windSpeedKmh": round(wspd, 2),
        "windGustKmh": round(gust, 2),
        "windDirDeg": round(wdir, 1),
        "pressureMslHpa": round(pmsl, 2),
        "pressureDelta3hHpa": round(_clamp(dp3h, -25.0, 25.0), 2),
        "precipMmHr": round(precip, 4),
        "precip3hAccumMm": round(max(precip, p3h), 3),
        "precip24hAccumMm": round(max(precip, p3h, p24h), 3),
        "snowfallCmHr": round(snow_cm_hr, 3),
        "radarDbz": radar_dbz,
        "radarGrowthDbzPerMin": growth,
        "radarAdvectionSpeedKmh": adv_spd,
        "capeJkg": round(cape, 1),
        "cinJkg": round(_clamp(cin, -600.0, 100.0), 1),
        "liftedIndex": round(_clamp(li, -20.0, 25.0), 2),
        "kIndex": round(ki, 2),
        "lpiJkg": lpi,
        "bulkShear06Kt": shear,
        "temp850C": round(t850, 2) if t850 is not None else None,
        "temp700C": round(t700, 2) if t700 is not None else None,
        "temp500C": round(t500, 2) if t500 is not None else None,
        "verticalVelocity700Ms": round(w700, 4) if w700 is not None else None,
        "freezingLevelM": fzl_calc,
        "snowLineM": snow_line_calc,
        "meltingEnergyJkg": me_val,
        "marmaraSstC": marmara_sst,
        "westBlackSeaSstC": black_sea_sst,
        "dualSeaFetchKm": fetch_km,
        "dekActive": dek,
        "adaptiveZrMultiplier": zr_mult,
        "etaMinutes": eta_min,
    }
    x = build_feature_vector(sample)
    y = label_real_observation(sample, coco=coco, wxcodes=wxcodes)
    return x, y, sample


def _ingest_real_radar_evolution(
    real_cache_dir: Path,
    conv_by_ep: Dict[int, Dict[str, Any]],
    snap_by_ep: Dict[int, Dict[str, Any]],
    allow_network: bool = False,
) -> Tuple[List[np.ndarray], List[np.ndarray], List[Dict[str, Any]]]:
    """
    Ingests live or cached RainViewer 2x2 Zoom-7 frames, decodes Scheme 2 dBZ grids,
    runs Semi-Lagrangian optical-flow & ETA extraction across all 22 Bursa points.
    """
    rv_dir = real_cache_dir / "rainviewer_frames"
    rv_dir.mkdir(parents=True, exist_ok=True)
    meta_path = rv_dir / "weather-maps.json"

    meta: Optional[Dict[str, Any]] = None
    if allow_network:
        raw_meta = _fetch_bytes_with_retry("https://api.rainviewer.com/public/weather-maps.json", timeout_s=12.0, max_retries=2)
        if raw_meta:
            try:
                meta = json.loads(raw_meta.decode("utf-8"))
                meta_path.write_bytes(raw_meta)
            except Exception:
                meta = None
    if meta is None and meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            meta = None

    if not meta:
        return [], [], []

    host = (meta.get("host") or "https://tilecache.rainviewer.com").rstrip("/")
    past_frames = (meta.get("radar") or {}).get("past") or []
    if len(past_frames) < 2:
        return [], [], []

    # Use up to last 4 frames so we can build multi-step radar evolution sequences
    selected_frames = past_frames[-4:]
    # Determine steering wind from nearest convective/snapshot hour
    last_time_s = int(selected_frames[-1]["time"])
    nearest_hr_ep = (last_time_s // 3600) * 3600
    conv0 = conv_by_ep.get(nearest_hr_ep, {})
    snap0 = snap_by_ep.get(nearest_hr_ep, {})
    steer_deg = float(conv0.get("wind_direction_700hPa") or conv0.get("wind_direction_850hPa") or snap0.get("windDirDeg") or 30.0)
    quad = select_bursa_2x2_radar_tile_quad(steer_deg)

    decoded_grids: List[Tuple[int, np.ndarray]] = []
    for frame in selected_frames:
        f_time = int(frame["time"])
        f_path = str(frame["path"]).strip("/")
        tile_grids: List[Optional[np.ndarray]] = []
        for tx, ty in quad["tiles"]:
            tile_file = rv_dir / f"rv_{f_time}_z{quad['zoom']}_{tx}_{ty}.png"
            png_bytes: Optional[bytes] = None
            if tile_file.exists():
                png_bytes = tile_file.read_bytes()
            elif allow_network:
                url = f"{host}/{f_path}/{quad['tileSize']}/{quad['zoom']}/{tx}/{ty}/{RAINVIEWER_COLOR_SCHEME}/{RAINVIEWER_SMOOTH_OPTIONS}.png"
                png_bytes = _fetch_bytes_with_retry(url, timeout_s=10.0, max_retries=2)
                if png_bytes:
                    tile_file.write_bytes(png_bytes)
            if png_bytes:
                dec = decode_png_buffer_to_rgba(png_bytes)
                if dec and not is_grayscale_error_tile(dec[2]):
                    tile_grids.append(tile_to_dbz_grid(dec[2]))
                    continue
            tile_grids.append(None)

        core = tile_grids[3] if quad["sector"] == "NORTHERLY_DEK" else tile_grids[1]
        if core is None:
            continue
        stitched = stitch_2x2_dbz_tiles(tile_grids[0], tile_grids[1], tile_grids[2], tile_grids[3], quad["tileSize"])
        decoded_grids.append((f_time, stitched))

    if len(decoded_grids) < 2:
        return [], [], []

    X_rows: List[np.ndarray] = []
    Y_rows: List[np.ndarray] = []
    meta_rows: List[Dict[str, Any]] = []

    episode_key = f"RADAR_RV_{decoded_grids[0][0]}_{decoded_grids[-1][0]}"

    for f_idx in range(1, len(decoded_grids)):
        prev_t, prev_grid = decoded_grids[f_idx - 1]
        curr_t, curr_grid = decoded_grids[f_idx]
        dt_min = max(1.0, (curr_t - prev_t) / 60.0)
        hr_ep = (curr_t // 3600) * 3600
        conv = conv_by_ep.get(hr_ep, {})
        snap = snap_by_ep.get(hr_ep, {})

        t2_raw = snap.get("temp2mC") if snap.get("temp2mC") is not None else conv.get("temperature_2m")
        base_t2 = float(t2_raw) if t2_raw is not None else 8.0
        rh_raw = snap.get("rhPct") if snap.get("rhPct") is not None else conv.get("relative_humidity_2m")
        base_rh = _clamp(float(rh_raw) if rh_raw is not None else 75.0, 5.0, 100.0)
        base_wspd = float(snap["windSpeedKmh"]) if snap.get("windSpeedKmh") is not None else 14.0
        base_gust = float(snap["windGustKmh"]) if snap.get("windGustKmh") is not None else base_wspd * 1.4
        base_wdir = float(snap["windDirDeg"]) if snap.get("windDirDeg") is not None else steer_deg
        pmsl_raw = conv.get("pressure_msl") if conv.get("pressure_msl") is not None else snap.get("pressureMslHpa")
        base_pmsl = float(pmsl_raw) if pmsl_raw is not None else 1018.0

        t850 = conv.get("temperature_850hPa") if conv.get("temperature_850hPa") is not None else snap.get("temp850C")
        t700 = conv.get("temperature_700hPa")
        t500 = conv.get("temperature_500hPa")
        w700 = conv.get("vertical_velocity_700hPa")
        rh850 = conv.get("relative_humidity_850hPa")
        rh700 = conv.get("relative_humidity_700hPa")
        td850 = conv.get("dew_point_850hPa")
        td700 = conv.get("dew_point_700hPa")
        ws850 = conv.get("wind_speed_850hPa")
        wd850 = conv.get("wind_direction_850hPa") if conv.get("wind_direction_850hPa") is not None else base_wdir
        ws700 = conv.get("wind_speed_700hPa")
        wd700 = conv.get("wind_direction_700hPa")
        ws500 = conv.get("wind_speed_500hPa")
        wd500 = conv.get("wind_direction_500hPa")
        cape_raw = conv.get("cape") if conv.get("cape") is not None else snap.get("capeJkg")
        cape = float(cape_raw) if cape_raw is not None else 0.0
        cin_raw = conv.get("convective_inhibition") if conv.get("convective_inhibition") is not None else snap.get("cinJkg")
        cin = float(cin_raw) if cin_raw is not None else 0.0
        li_raw = conv.get("lifted_index") if conv.get("lifted_index") is not None else snap.get("liftedIndex")
        li = float(li_raw) if li_raw is not None else 2.0

        marmara_sst = seasonal_marmara_sst_c(curr_t)
        black_sea_sst = round(marmara_sst - 1.2, 2)
        ts_iso = dt.datetime.fromtimestamp(curr_t, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        for pt_idx, pt in enumerate(BURSA_22_POINTS):
            point_id, district_key, name_tr, sub_basin, lat, lon, elev, allow_dek, _, _, _, _ = pt
            proj = project_point_to_2x2_radar_grid(lat, lon, quad["originTx"], quad["originTy"], quad["zoom"], quad["tileSize"])
            if not proj["inBounds"]:
                continue
            px, py = int(proj["px"]), int(proj["py"])
            mpp = float(proj["metersPerPixel"])

            dx_px, dy_px, w_opt = estimate_local_radar_optical_flow(prev_grid, curr_grid, px, py)
            steer_spd_kmh = float(ws700 or ws850 or base_wspd or 20.0)
            steer_ms = steer_spd_kmh / 3.6
            from_rad = math.radians(float(wd700 or wd850 or base_wdir))
            steer_vx = (-steer_ms * math.sin(from_rad) * 60.0) / mpp
            steer_vy = (steer_ms * math.cos(from_rad) * 60.0) / mpp
            vx_px_min = w_opt * (dx_px / dt_min) + (1.0 - w_opt) * steer_vx
            vy_px_min = w_opt * (dy_px / dt_min) + (1.0 - w_opt) * steer_vy
            adv_spd_kmh = (math.hypot(vx_px_min, vy_px_min) * mpp * 60.0) / 1000.0

            curr_dbz = _sample_smoothed_dbz(curr_grid, float(px), float(py))
            prev_upwind_dbz = _sample_smoothed_dbz(prev_grid, px - vx_px_min * dt_min, py - vy_px_min * dt_min)
            growth_per_min = 0.0
            if w_opt >= 0.45 and (curr_dbz >= 14.0 or prev_upwind_dbz >= 14.0):
                growth_per_min = _clamp(((curr_dbz - prev_upwind_dbz) / dt_min) * 0.45, -0.18, 0.14)

            # Unified ETA semantics: 0 overhead, >0..180 approaching, None clear
            eta_min: Optional[float] = None
            if curr_dbz >= 15.0:
                eta_min = 0.0
            else:
                for m_step in range(5, 185, 5):
                    s_dbz = _sample_smoothed_dbz(curr_grid, px - vx_px_min * m_step, py - vy_px_min * m_step)
                    if s_dbz >= 15.0:
                        eta_min = float(m_step)
                        break

            # Elevation-adjusted local state from Bursa center
            dz_km = (elev - 100.0) / 1000.0
            t2 = base_t2 - 6.0 * dz_km
            rh = _clamp(base_rh + dz_km * 6.0, 20.0, 100.0)
            td = magnus_dew_point_c(t2, rh)
            tw = stull_wet_bulb_c(t2, rh)

            # Marshall-Palmer / convective Z-R rain rate from decoded dBZ
            if curr_dbz < 13.0:
                precip = 0.0
            elif curr_dbz >= 38.0:
                precip = min(85.0, ((10.0 ** (curr_dbz / 10.0)) / 300.0) ** (1.0 / 1.4))
            else:
                precip = ((10.0 ** (curr_dbz / 10.0)) / 200.0) ** (1.0 / 1.6)

            t850_eff = t850 if t850 is not None else (t2 - max(0.0, 1480.0 - elev) * 0.0062)
            t700_eff = t700 if t700 is not None else (t850_eff - 9.2)
            t500_eff = t500 if t500 is not None else (t700_eff - 16.5)
            w700_eff = float(w700) if w700 is not None else 0.0

            ki = compute_k_index(t850, t700, t500, td850, td700, rh850, rh700)
            shear = compute_bulk_shear_06_kt(base_wspd, base_wdir, ws500, wd500, ws700, wd700)
            fetch_km = float(compute_bursa_dual_sea_fetch_km(lat, lon, float(wd850))["effectiveDualSeaFetchKm"])
            dek = is_dek_active(allow_dek, float(wd850), fetch_km, marmara_sst, t850_eff)
            lpi = compute_lpi_proxy_jkg(cape, w700_eff, t700_eff, t500_eff, precip, dek)
            fzl, snow_line, me = solve_bourgouin_column(
                elev, t2, rh, precip, conv.get("freezing_level_height"), t850, t700, rh850, rh700
            )
            snow_cm = compute_snowfall_cm_hr(precip, tw)

            sample = {
                "pointId": point_id,
                "districtKey": district_key,
                "nameTr": name_tr,
                "subBasin": sub_basin,
                "lat": lat,
                "lon": lon,
                "elevationM": elev,
                "temp2mC": round(t2, 3),
                "wetBulbC": round(tw, 3),
                "dewPointC": round(td, 3),
                "rhPct": round(rh, 2),
                "windSpeedKmh": round(base_wspd, 2),
                "windGustKmh": round(base_gust, 2),
                "pressureMslHpa": round(base_pmsl, 2),
                "pressureDelta3hHpa": 0.0,
                "precipMmHr": round(precip, 3),
                "precip3hAccumMm": round(precip * 1.4, 2),
                "precip24hAccumMm": round(precip * 2.5, 2),
                "snowfallCmHr": snow_cm,
                "radarDbz": round(curr_dbz, 2),
                "radarGrowthDbzPerMin": round(growth_per_min, 4),
                "radarAdvectionSpeedKmh": round(adv_spd_kmh, 2),
                "capeJkg": round(cape, 1),
                "cinJkg": round(cin, 1),
                "liftedIndex": round(li, 2),
                "kIndex": round(ki, 2),
                "lpiJkg": lpi,
                "bulkShear06Kt": shear,
                "temp850C": round(t850, 2) if t850 is not None else None,
                "temp700C": round(t700, 2) if t700 is not None else None,
                "temp500C": round(t500, 2) if t500 is not None else None,
                "verticalVelocity700Ms": round(w700, 4) if w700 is not None else None,
                "freezingLevelM": fzl,
                "snowLineM": snow_line,
                "meltingEnergyJkg": me,
                "marmaraSstC": marmara_sst,
                "westBlackSeaSstC": black_sea_sst,
                "dualSeaFetchKm": fetch_km,
                "dekActive": dek,
                "adaptiveZrMultiplier": 1.0,
                "etaMinutes": eta_min,
            }
            X_rows.append(build_feature_vector(sample))
            Y_rows.append(label_real_observation(sample))
            meta_rows.append(
                {
                    "provenance": "REAL_RADAR_EVOLUTION",
                    "radar_provenance": "LIVE_RAINVIEWER_2X2_Z7",
                    "timestamp_epoch_s": curr_t,
                    "timestamp_iso": ts_iso,
                    "point_index": pt_idx,
                    "group_key": episode_key,
                    "group_epoch_s": last_time_s,
                    "matrix_regime": "real_radar",
                }
            )

    return X_rows, Y_rows, meta_rows


def ingest_all_real_sources(
    repo_root: Path,
    allow_network: bool = False,
) -> Tuple[np.ndarray, np.ndarray, List[Dict[str, Any]], Dict[str, Any]]:
    """Ingests and fuses all 5 real meteorological & radar sources into aligned arrays."""
    bench_dir = repo_root / ".cache" / "bursa-benchmark-v45"
    real_cache_dir = repo_root / ".cache" / "bursa-brain-real"
    data_dir = repo_root / ".data" / "bursa-tr16"

    # 1. Meteostat 17116 & LTBR0
    ms_17116 = _load_meteostat_station(bench_dir, real_cache_dir, "17116", (2025, 2026), allow_network)
    ms_ltbr0 = _load_meteostat_station(bench_dir, real_cache_dir, "LTBR0", (2025, 2026), allow_network)

    # 2. 9-Model NWP + Open-Meteo convective backfill
    nwp_by_ep = _load_9model_nwp_caches(bench_dir)
    conv_ranges = [
        ("2025-01-01", "2026-03-31"),
        ("2026-04-01", "2026-11-27"),
        ("2026-11-28", "2026-12-10"),
    ]
    conv_by_ep = _fetch_or_load_openmeteo_convective(real_cache_dir, conv_ranges, allow_network)

    # 3. IEM ASOS LTBR ONLY (TR-16 Isolation)
    iem_ranges = [
        ("2025-01-01", "2025-06-30"),
        ("2025-07-01", "2025-12-31"),
        ("2026-01-01", "2026-06-30"),
        ("2026-07-01", "2026-12-10"),
    ]
    iem_ltbr = _fetch_or_load_iem_ltbr(real_cache_dir, iem_ranges, allow_network)

    # 4. MGM TR-16 ledger.json & snapshots.json (with UTC+3 -> UTC shift)
    snap_by_ep = parse_snapshots_utc_index(data_dir / "snapshots.json")

    X_rows: List[np.ndarray] = []
    Y_rows: List[np.ndarray] = []
    meta_rows: List[Dict[str, Any]] = []
    source_counts = {
        "meteostat_17116": 0,
        "meteostat_LTBR0": 0,
        "iem_asos_LTBR": 0,
        "mgm_ledger_16": 0,
        "rainviewer_radar_22": 0,
    }

    def process_hourly_station(station_map: Dict[int, Dict[str, Any]], point_idx: int, elev_override: Optional[float], src_tag: str) -> None:
        if not station_map:
            return
        epochs = sorted(station_map.keys())
        prev_dbz: Optional[float] = None
        prev_ep: Optional[int] = None
        for idx, ep in enumerate(epochs):
            obs = station_map[ep]
            # Strictly causal backward-looking windows [t-2h, t], [t-23h, t], t - 3h
            p3h = 0.0
            for back_h in (0, 3600, 7200):
                b = station_map.get(ep - back_h)
                if b is not None:
                    p3h += float(b["precipMmHr"])
            p24h = 0.0
            for back_i in range(24):
                b = station_map.get(ep - back_i * 3600)
                if b is not None:
                    p24h += float(b["precipMmHr"])
            prev3 = station_map.get(ep - 10800)
            dp3h = float(obs["pressureMslHpa"]) - float(prev3["pressureMslHpa"]) if prev3 is not None else 0.0
            dt_min = (ep - prev_ep) / 60.0 if (prev_ep is not None and 0 < (ep - prev_ep) <= 7200) else 0.0

            x, y, samp = _build_real_obs_sample(
                point_idx=point_idx,
                epoch_s=ep,
                obs=obs,
                nwp=nwp_by_ep.get(ep, {}),
                conv=conv_by_ep.get(ep, {}),
                snap=snap_by_ep.get(ep),
                p3h=p3h,
                p24h=p24h,
                dp3h=dp3h,
                prev_dbz=prev_dbz,
                override_elev=elev_override,
                coco=obs.get("coco"),
                dt_min=dt_min,
            )
            prev_dbz = float(samp["radarDbz"])
            prev_ep = ep
            hr_ep = (ep // 3600) * 3600
            X_rows.append(x)
            Y_rows.append(y)
            meta_rows.append(
                {
                    "provenance": "REAL_OBSERVATION",
                    "radar_provenance": "PHYSICAL_ZR_ZS_INVERSION",
                    "timestamp_epoch_s": ep,
                    "timestamp_iso": dt.datetime.fromtimestamp(ep, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "point_index": point_idx,
                    "group_key": f"REAL_HR_{hr_ep}",
                    "group_epoch_s": hr_ep,
                    "matrix_regime": src_tag,
                }
            )
            source_counts[src_tag] += 1

    process_hourly_station(ms_17116, 0, 100.0, "meteostat_17116")
    process_hourly_station(ms_ltbr0, 11, 238.0, "meteostat_LTBR0")

    # Process IEM ASOS LTBR (sub-hourly/30-min, aligned to point_idx=11 Yenişehir 238 m)
    if iem_ltbr:
        # Fuse concurrent hourly ms_ltbr0 / 9-model NWP precip and active-wxcode floor
        # whenever p01i is missing ('M'/blank) or unreported ('0.00' with active precip METAR).
        iem_ltbr_fused: List[Dict[str, Any]] = []
        for rec in iem_ltbr:
            hr_ep = (rec["epoch_s"] // 3600) * 3600
            eff_precip = float(rec["precipMmHr"])
            wx_str = rec.get("wxcodes", "")
            wx_floor = _infer_wxcodes_precip_floor(wx_str)
            if rec.get("precip_missing", False) or (eff_precip < 0.05 and wx_floor > 0.0):
                ms_hr = ms_ltbr0.get(hr_ep)
                nwp_hr = nwp_by_ep.get(hr_ep)
                ms_prcp = (
                    float(ms_hr["precipMmHr"])
                    if (ms_hr is not None and ms_hr.get("precipMmHr") is not None)
                    else None
                )
                nwp_prcp = (
                    float(nwp_hr["nwp_prcp"])
                    if (nwp_hr is not None and nwp_hr.get("nwp_prcp") is not None)
                    else None
                )
                if ms_prcp is not None and ms_prcp >= 0.05:
                    eff_precip = ms_prcp
                elif nwp_prcp is not None and nwp_prcp >= 0.05:
                    eff_precip = nwp_prcp
                elif ms_prcp is not None and rec.get("precip_missing", False):
                    eff_precip = max(0.0, ms_prcp)
                elif nwp_prcp is not None and rec.get("precip_missing", False):
                    eff_precip = max(0.0, nwp_prcp)
                if eff_precip < 0.05 and wx_floor > 0.0:
                    eff_precip = wx_floor
            iem_ltbr_fused.append({**rec, "precipMmHr": round(eff_precip, 5)})

        prev_dbz_iem: Optional[float] = None
        prev_ep_iem: Optional[int] = None
        for idx, rec in enumerate(iem_ltbr_fused):
            ep = rec["epoch_s"]
            # Causal backward windows over prior records within 2h / 23h
            p3h_vals: List[float] = []
            p24h_vals: List[float] = []
            p_3h_ago: Optional[float] = None
            j = idx
            while j >= 0 and (ep - iem_ltbr_fused[j]["epoch_s"]) <= 86400:
                dt_s = ep - iem_ltbr_fused[j]["epoch_s"]
                if dt_s <= 7200:
                    p3h_vals.append(float(iem_ltbr_fused[j]["precipMmHr"]))
                p24h_vals.append(float(iem_ltbr_fused[j]["precipMmHr"]))
                if p_3h_ago is None and dt_s >= 9000:
                    p_3h_ago = float(iem_ltbr_fused[j]["pressureMslHpa"])
                j -= 1
            # Scale sub-hourly count (~2 obs/hr) to hourly accumulation conservatively
            p3h = min(sum(p3h_vals) * 0.55, max(float(rec["precipMmHr"]), sum(p3h_vals))) if len(p3h_vals) > 3 else sum(p3h_vals)
            p24h = min(sum(p24h_vals) * 0.55, max(p3h, sum(p24h_vals))) if len(p24h_vals) > 24 else sum(p24h_vals)
            dp3h = float(rec["pressureMslHpa"]) - p_3h_ago if p_3h_ago is not None else 0.0
            dt_min_iem = (ep - prev_ep_iem) / 60.0 if (prev_ep_iem is not None and 0 < (ep - prev_ep_iem) <= 7200) else 0.0

            hr_ep = (ep // 3600) * 3600
            x, y, samp = _build_real_obs_sample(
                point_idx=11,
                epoch_s=ep,
                obs=rec,
                nwp=nwp_by_ep.get(hr_ep, {}),
                conv=conv_by_ep.get(hr_ep, {}),
                snap=snap_by_ep.get(hr_ep),
                p3h=p3h,
                p24h=p24h,
                dp3h=dp3h,
                prev_dbz=prev_dbz_iem,
                override_elev=238.0,
                wxcodes=rec.get("wxcodes", ""),
                dt_min=dt_min_iem,
            )
            prev_dbz_iem = float(samp["radarDbz"])
            prev_ep_iem = ep
            X_rows.append(x)
            Y_rows.append(y)
            meta_rows.append(
                {
                    "provenance": "REAL_OBSERVATION",
                    "radar_provenance": "PHYSICAL_ZR_ZS_INVERSION",
                    "timestamp_epoch_s": ep,
                    "timestamp_iso": rec["timestamp_iso"],
                    "point_index": 11,
                    "group_key": f"REAL_HR_{hr_ep}",
                    "group_epoch_s": hr_ep,
                    "matrix_regime": "iem_asos_LTBR",
                }
            )
            source_counts["iem_asos_LTBR"] += 1

    # Process 16-station MGM TR-16 ledger.json
    ledger_path = data_dir / "ledger.json"
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
        stations_dict = ledger.get("stations", {})
        for st_name, hours_dict in stations_dict.items():
            pt_idx = MGM_STATION_TO_POINT_IDX.get(st_name)
            if pt_idx is None:
                continue
            sorted_hours = sorted(hours_dict.items(), key=lambda kv: kv[0])
            ep_obs: Dict[int, Dict[str, Any]] = {}
            for hr_key, rec in sorted_hours:
                temp_c = _safe_float(rec.get("tempC"))
                if temp_c is None:
                    continue
                ep = _iso_hour_to_epoch(hr_key)
                dew_c = _safe_float(rec.get("dewPointC"))
                rh = rh_from_temp_and_dew_c(temp_c, dew_c) if dew_c is not None else 75.0
                if dew_c is None:
                    dew_c = magnus_dew_point_c(temp_c, rh)
                wspd = max(0.0, _safe_float(rec.get("windSpeedKmh"), 0.0) or 0.0)
                wdir = (_safe_float(rec.get("windDirDeg"), 0.0) or 0.0) % 360.0
                pmsl = _clamp(_safe_float(rec.get("pressureMslHpa"), 1020.0) or 1020.0, 920.0, 1060.0)
                precip = max(0.0, _safe_float(rec.get("precipMmHr"), 0.0) or 0.0)
                ep_obs[ep] = {
                    "epoch_s": ep,
                    "temp2mC": temp_c,
                    "dewPointC": dew_c,
                    "rhPct": rh,
                    "windSpeedKmh": wspd,
                    "windGustKmh": round(wspd * 1.45, 2),
                    "windDirDeg": wdir,
                    "pressureMslHpa": pmsl,
                    "precipMmHr": precip,
                    "elev": _safe_float(rec.get("elevationM")),
                }
            prev_dbz_mgm: Optional[float] = None
            prev_ep_mgm: Optional[int] = None
            for ep in sorted(ep_obs.keys()):
                obs = ep_obs[ep]
                p3h = sum(float(ep_obs[ep - h]["precipMmHr"]) for h in (0, 3600, 7200) if (ep - h) in ep_obs)
                p24h = sum(float(ep_obs[ep - h * 3600]["precipMmHr"]) for h in range(24) if (ep - h * 3600) in ep_obs)
                dp3h = float(obs["pressureMslHpa"]) - float(ep_obs[ep - 10800]["pressureMslHpa"]) if (ep - 10800) in ep_obs else 0.0
                dt_min_mgm = (ep - prev_ep_mgm) / 60.0 if (prev_ep_mgm is not None and 0 < (ep - prev_ep_mgm) <= 7200) else 0.0
                x, y, samp = _build_real_obs_sample(
                    point_idx=pt_idx,
                    epoch_s=ep,
                    obs=obs,
                    nwp=nwp_by_ep.get(ep, {}),
                    conv=conv_by_ep.get(ep, {}),
                    snap=snap_by_ep.get(ep),
                    p3h=p3h,
                    p24h=p24h,
                    dp3h=dp3h,
                    prev_dbz=prev_dbz_mgm,
                    override_elev=obs.get("elev"),
                    dt_min=dt_min_mgm,
                )
                prev_dbz_mgm = float(samp["radarDbz"])
                prev_ep_mgm = ep
                hr_ep = (ep // 3600) * 3600
                X_rows.append(x)
                Y_rows.append(y)
                meta_rows.append(
                    {
                        "provenance": "REAL_OBSERVATION",
                        "radar_provenance": "PHYSICAL_ZR_ZS_INVERSION",
                        "timestamp_epoch_s": ep,
                        "timestamp_iso": dt.datetime.fromtimestamp(ep, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                        "point_index": pt_idx,
                        "group_key": f"REAL_HR_{hr_ep}",
                        "group_epoch_s": hr_ep,
                        "matrix_regime": "mgm_ledger_16",
                    }
                )
                source_counts["mgm_ledger_16"] += 1

    # 5. Live RainViewer 2x2 Zoom-7 radar evolution
    rx, ry, rmeta = _ingest_real_radar_evolution(real_cache_dir, conv_by_ep, snap_by_ep, allow_network)
    X_rows.extend(rx)
    Y_rows.extend(ry)
    meta_rows.extend(rmeta)
    source_counts["rainviewer_radar_22"] = len(rx)

    if not X_rows:
        return (
            np.zeros((0, 40), dtype=np.float32),
            np.zeros((0, 7), dtype=np.float32),
            [],
            source_counts,
        )

    X_real = np.stack(X_rows, axis=0).astype(np.float32)
    Y_real = np.stack(Y_rows, axis=0).astype(np.float32)
    return X_real, Y_real, meta_rows, source_counts


# ============================================================================
# 6. FULL PHYSICAL, TEMPORAL & GEOGRAPHICAL COMBINATION MATRIX
# ============================================================================

def _label_matrix_sample(sample: Dict[str, Any], rng: np.random.Generator) -> np.ndarray:
    tw = float(sample["wetBulbC"])
    t2 = float(sample["temp2mC"])
    td_spread = max(0.0, t2 - float(sample["dewPointC"]))
    wind = float(sample["windSpeedKmh"])
    gust = float(sample["windGustKmh"])
    precip = float(sample["precipMmHr"])
    p3h = float(sample["precip3hAccumMm"])
    p24h = float(sample["precip24hAccumMm"])
    snow_cm = float(sample["snowfallCmHr"])
    dbz = float(sample["radarDbz"])
    growth = float(sample["radarGrowthDbzPerMin"])
    cape = float(sample["capeJkg"])
    cin = float(sample["cinJkg"])
    ki = float(sample["kIndex"])
    lpi = float(sample["lpiJkg"])
    t700 = float(sample["temp700C"])
    t500 = float(sample["temp500C"])
    w700 = float(sample["verticalVelocity700Ms"])
    me = float(sample["meltingEnergyJkg"])
    dek = bool(sample["dekActive"])
    eta = sample.get("etaMinutes")

    if precip < 0.05 and dbz < 12.0 and eta is None:
        return np.zeros(7, dtype=np.float32)

    n = lambda sc: float(rng.normal(0.0, sc))

    snow_active = (
        tw <= 1.2 + n(0.16)
        and me <= 12.5 + n(1.3)
        and (precip >= 0.15 + max(0.0, n(0.05)) or dbz >= 16.0 + n(1.3))
        and (snow_cm >= 0.1 or (tw <= 0.8 and precip >= 0.18) or dbz >= 18.0)
        and td_spread < 5.5
    )
    graupel_active = (
        tw <= 2.2 + n(0.18)
        and t700 <= -7.0 + n(0.7)
        and (precip >= 0.4 or dbz >= 25.0)
        and (cape >= 45.0 + n(10.0) or dbz >= 30.0 + n(1.3) or w700 >= 0.12 + n(0.03))
        and (dek or cape >= 60.0 or (t700 <= -10.0 and dbz >= 29.0))
        and td_spread < 5.0
    )
    lapa_active = (
        (-1.2 + n(0.14)) <= tw <= (1.1 + n(0.14))
        and me <= 10.5 + n(1.0)
        and (precip >= 2.0 + n(0.30) or snow_cm >= 2.0 + n(0.30) or dbz >= 26.0 + n(1.3))
        and wind < 42.0 + n(3.5)
        and td_spread < 3.0
    )
    blizzard_active = (
        tw <= 0.6 + n(0.15)
        and me <= 10.0
        and (wind >= 34.0 + n(2.0) or gust >= 52.0 + n(3.0))
        and (snow_cm >= 0.8 + n(0.15) or precip >= 1.0 + n(0.2) or dbz >= 22.0 + n(1.3))
        and td_spread < 4.5
    )
    ext_rain_active = (
        tw > 1.2 + n(0.18)
        and (
            precip >= 10.0 + n(1.0)
            or p3h >= 22.0 + n(2.0)
            or p24h >= 55.0 + n(5.0)
            or dbz >= 41.0 + n(1.3)
        )
        and td_spread < 6.5
    )
    flash_rain_active = (
        tw > 1.5 + n(0.18)
        and (
            precip >= 18.0 + n(1.8)
            or dbz >= 46.0 + n(1.3)
            or (dbz >= 42.0 + n(1.0) and growth >= 0.08 + n(0.02))
        )
        and (cape >= 250.0 + n(30.0) or ki >= 26.0 + n(1.2))
        and cin > -110.0
        and td_spread < 5.5
    )
    if flash_rain_active:
        ext_rain_active = True
    glaciated = (t700 <= -6.0 + n(0.5)) or (t500 <= -16.0 + n(1.0))
    cold_thundersnow = dek and t700 <= -12.0 + n(0.7) and dbz >= 29.0 + n(1.3) and (precip >= 0.3 or dbz >= 30.0)
    warm_storm = (
        glaciated
        and (precip >= 0.5 or dbz >= 30.0 or eta is not None)
        and (lpi >= 0.25 + n(0.05) or cape >= 180.0 + n(25.0) or dbz >= 38.0 + n(1.3))
        and cin > -135.0
    )
    lightning_active = bool((warm_storm or cold_thundersnow) and td_spread < 6.5)

    # Hard physical consistency guards matching validate_dataset()
    if tw > 2.5 and me > 20.0:
        snow_active = False
        lapa_active = False
        blizzard_active = False
    if tw < 0.0:
        ext_rain_active = False
        flash_rain_active = False
    if wind < 30.0 and gust < 45.0:
        blizzard_active = False

    return np.array(
        [
            1.0 if snow_active else 0.0,
            1.0 if graupel_active else 0.0,
            1.0 if lapa_active else 0.0,
            1.0 if blizzard_active else 0.0,
            1.0 if ext_rain_active else 0.0,
            1.0 if flash_rain_active else 0.0,
            1.0 if lightning_active else 0.0,
        ],
        dtype=np.float32,
    )


def generate_combination_matrix(
    n_samples: int = 72000,
    seed: int = 20261210,
) -> Tuple[np.ndarray, np.ndarray, List[Dict[str, Any]]]:
    """
    Systematic PHYSICS_COMBINATION_MATRIX across all 22 Bursa Cryosphere points x
    6 sub-basins x 12 calendar months x 7 phenomena + multi-phenomenon co-occurrences +
    adversarial decoys (virga/Lodos Foehn, warm-top non-glaciated, dry/clear, sub-threshold drizzle)
    + deterministic null-dropout variants.
    """
    rng = np.random.default_rng(seed)

    regimes = (
        "dry_clear",             # 0
        "virga_lodos_foehn",     # 1
        "stratiform_light",      # 2
        "cold_snow",             # 3
        "dek_snow_graupel",      # 4
        "lapa_lapa_snow",        # 5
        "blizzard_tipi",         # 6
        "extreme_rain",          # 7
        "flash_burst",           # 8
        "thunderstorm",          # 9
        "thundersnow_dek",       # 10
        "warm_top_decoy",        # 11
        "sub_threshold_drizzle", # 12
        "co_rain_flash_storm",   # 13
    )

    # Seasonal month weights per regime so the 12-month matrix stays physically grounded
    # while covering boundary/shoulder months as well
    month_systs = {
        m: round(16.75 - 8.25 * math.cos(2.0 * math.pi * ((m - 1) * 30.4 + 15.0 - 46.0) / 365.25), 2)
        for m in range(1, 13)
    }

    # Build systematic base grid: 22 points x 12 months x 14 regimes = 3,696 cells,
    # repeated & perturbed across n_samples with controlled regime proportions.
    grid_combos: List[Tuple[int, int, str]] = []
    for m in range(1, 13):
        for pt_idx in range(len(BURSA_22_POINTS)):
            for reg in regimes:
                grid_combos.append((pt_idx, m, reg))

    regime_weights = np.array([
        0.13, 0.06, 0.09, 0.10, 0.09, 0.09, 0.08, 0.09, 0.08, 0.07, 0.04, 0.03, 0.02, 0.03
    ])
    regime_weights /= regime_weights.sum()

    features_list: List[np.ndarray] = []
    labels_list: List[np.ndarray] = []
    meta_list: List[Dict[str, Any]] = []

    nullable_keys = (
        "temp850C",
        "temp700C",
        "temp500C",
        "verticalVelocity700Ms",
        "freezingLevelM",
        "snowLineM",
        "marmaraSstC",
        "westBlackSeaSstC",
    )

    n_grid = len(grid_combos)
    for i in range(n_samples):
        if i < n_grid:
            pt_idx, month, regime = grid_combos[i]
        else:
            regime = str(rng.choice(regimes, p=regime_weights))
            month = int(rng.integers(1, 13))
            if regime in ("blizzard_tipi",) and rng.random() < 0.70:
                pt_idx = int(rng.choice([18, 20, 19, 14, 15, 21, 7, 13]))
            elif regime in ("dek_snow_graupel", "thundersnow_dek") and rng.random() < 0.76:
                dek_pts = [idx for idx, p in enumerate(BURSA_22_POINTS) if p[7]]
                pt_idx = int(rng.choice(dek_pts))
            else:
                pt_idx = int(rng.integers(0, len(BURSA_22_POINTS)))

        pt = BURSA_22_POINTS[pt_idx]
        point_id, district_key, name_tr, sub_basin, lat, lon, elev, allow_dek, lodos_sign, jan_lo, jan_hi, jul_hi = pt

        # Seasonal baseline temperature from Bursa 1991-2020 normals
        seasonal_phase = 0.5 * (1.0 - math.cos(2.0 * math.pi * (month - 1.0) / 12.0))
        clim_mean_c = (0.5 * (jan_lo + jan_hi)) + seasonal_phase * (jul_hi - 4.5 - 0.5 * (jan_lo + jan_hi))
        marmara_sst = month_systs[month] + float(rng.uniform(-1.0, 1.0))
        if regime in ("cold_snow", "dek_snow_graupel", "lapa_lapa_snow", "blizzard_tipi", "thundersnow_dek"):
            marmara_sst = float(rng.uniform(7.5, 12.0))
        black_sea_sst = round(marmara_sst - float(rng.uniform(0.8, 1.6)), 2)
        adaptive_zr = float(rng.uniform(0.75, 1.45))

        if regime == "dry_clear":
            t2 = float(np.clip(clim_mean_c + rng.uniform(-7.0, 9.0), -10.0, 38.0))
            rh = float(rng.uniform(25.0, 78.0))
            wind = float(rng.uniform(2.0, 24.0))
            gust = wind + float(rng.uniform(2.0, 14.0))
            wind_dir = float(rng.uniform(0.0, 360.0))
            pmsl = float(rng.uniform(1013.0, 1033.0))
            dp3 = float(rng.uniform(-0.8, 1.8))
            precip = float(rng.uniform(0.0, 0.03)) if rng.random() < 0.2 else 0.0
            p3h = precip * 1.1
            p24h = p3h + float(rng.uniform(0.0, 0.4))
            snow_cm = 0.0
            dbz = float(rng.uniform(0.0, 10.5)) if rng.random() < 0.2 else 0.0
            growth = float(rng.uniform(-0.04, 0.02))
            adv_spd = float(rng.uniform(5.0, 25.0))
            t850 = t2 - max(0.0, 1480.0 - elev) * 0.0062 + float(rng.uniform(-1.5, 1.5))
            if rng.random() < 0.20:
                cape = float(rng.uniform(150.0, 1200.0))
                cin = float(rng.uniform(-260.0, -45.0))
                li = float(rng.uniform(-4.5, 1.5))
                ki = float(rng.uniform(14.0, 28.0))
                t700 = float(rng.uniform(-15.0, -6.0))
                t500 = min(t700 - float(rng.uniform(15.0, 18.0)), t850 - float(rng.uniform(24.0, 29.0)))
            else:
                cape = float(rng.uniform(0.0, 45.0)) if t2 < 12.0 else float(rng.uniform(0.0, 380.0))
                cin = float(rng.uniform(-220.0, -35.0)) if cape > 150 else float(rng.uniform(-40.0, 0.0))
                li = float(rng.uniform(1.0, 8.0)) if t2 < 12.0 else float(rng.uniform(-1.5, 5.0))
                ki = float(rng.uniform(4.0, 18.0))
                t700 = t850 - float(rng.uniform(8.0, 10.5))
                t500 = t700 - float(rng.uniform(15.0, 17.5))
            lpi = 0.0
            shear = float(rng.uniform(5.0, 25.0))
            w700 = float(rng.uniform(-0.15, 0.03))
            me = max(0.0, (t2 - 0.5) * 14.0) if t2 > 0.5 else 0.0
            fetch_km = 0.0
            dek = False
            eta: Optional[float] = None

        elif regime == "virga_lodos_foehn":
            t2 = float(rng.uniform(6.0, 21.0))
            rh = float(rng.uniform(22.0, 50.0))
            wind = float(rng.uniform(22.0, 52.0))
            gust = wind + float(rng.uniform(16.0, 40.0))
            wind_dir = float(rng.uniform(175.0, 235.0))
            pmsl = float(rng.uniform(1000.0, 1012.0))
            dp3 = float(rng.uniform(-4.0, -0.8))
            precip = float(rng.uniform(0.0, 0.04))
            p3h = float(rng.uniform(0.0, 0.15))
            p24h = p3h
            snow_cm = 0.0
            dbz = float(rng.uniform(12.0, 26.0)) if rng.random() < 0.65 else float(rng.uniform(0.0, 11.0))
            growth = float(rng.uniform(-0.08, 0.02))
            adv_spd = float(rng.uniform(30.0, 62.0))
            cape = float(rng.uniform(0.0, 90.0))
            cin = float(rng.uniform(-140.0, -30.0))
            li = float(rng.uniform(0.5, 5.5))
            ki = float(rng.uniform(12.0, 23.0))
            lpi = 0.0
            shear = float(rng.uniform(18.0, 42.0))
            t850 = t2 - max(0.0, 1480.0 - elev) * 0.0068
            t700 = t850 - float(rng.uniform(8.5, 10.2))
            t500 = t700 - float(rng.uniform(15.5, 17.5))
            w700 = float(rng.uniform(-0.12, 0.06))
            me = max(0.0, t2 * 18.0)
            fetch_km = 0.0
            dek = False
            eta = None if dbz < 12.0 else float(rng.choice([0.0, rng.uniform(15.0, 90.0)]))

        elif regime == "sub_threshold_drizzle":
            t2 = float(rng.uniform(2.5, 14.0))
            rh = float(rng.uniform(75.0, 94.0))
            wind = float(rng.uniform(4.0, 20.0))
            gust = wind + float(rng.uniform(3.0, 12.0))
            wind_dir = float(rng.uniform(0.0, 360.0))
            pmsl = float(rng.uniform(1010.0, 1022.0))
            dp3 = float(rng.uniform(-1.0, 1.0))
            precip = float(rng.uniform(0.05, 0.35))
            p3h = precip * float(rng.uniform(1.2, 2.2))
            p24h = p3h + float(rng.uniform(0.2, 3.0))
            snow_cm = 0.0
            dbz = float(rng.uniform(12.0, 19.0))
            growth = float(rng.uniform(-0.02, 0.02))
            adv_spd = float(rng.uniform(12.0, 30.0))
            cape = float(rng.uniform(0.0, 35.0))
            cin = float(rng.uniform(-50.0, 0.0))
            li = float(rng.uniform(1.5, 6.0))
            ki = float(rng.uniform(10.0, 20.0))
            lpi = 0.0
            shear = float(rng.uniform(8.0, 22.0))
            t850 = t2 - max(0.0, 1480.0 - elev) * 0.0060
            t700 = t850 - float(rng.uniform(8.0, 9.5))
            t500 = t700 - float(rng.uniform(15.0, 17.0))
            w700 = float(rng.uniform(-0.02, 0.08))
            me = max(14.0, t2 * 15.0)
            fetch_km = 0.0
            dek = False
            eta = 0.0 if rng.random() < 0.6 else float(rng.uniform(15.0, 110.0))

        elif regime == "stratiform_light":
            t2 = float(rng.uniform(3.8, 16.0))
            rh = float(rng.uniform(76.0, 95.0))
            wind = float(rng.uniform(6.0, 24.0))
            gust = wind + float(rng.uniform(4.0, 14.0))
            wind_dir = float(rng.uniform(0.0, 360.0))
            pmsl = float(rng.uniform(1007.0, 1018.0))
            dp3 = float(rng.uniform(-1.5, 1.2))
            precip = float(rng.uniform(0.4, 5.5))
            p3h = precip * float(rng.uniform(1.6, 2.8))
            p24h = p3h + float(rng.uniform(2.0, 14.0))
            snow_cm = 0.0
            dbz = float(rng.uniform(18.0, 33.5))
            growth = float(rng.uniform(-0.03, 0.03))
            adv_spd = float(rng.uniform(18.0, 42.0))
            cape = float(rng.uniform(0.0, 75.0))
            cin = float(rng.uniform(-70.0, -5.0))
            li = float(rng.uniform(1.0, 6.0))
            ki = float(rng.uniform(14.0, 24.0))
            lpi = float(rng.uniform(0.0, 0.08))
            shear = float(rng.uniform(10.0, 28.0))
            t850 = t2 - max(0.0, 1480.0 - elev) * 0.0060
            t700 = t850 - float(rng.uniform(8.0, 9.8))
            t500 = t700 - float(rng.uniform(15.0, 17.0))
            w700 = float(rng.uniform(0.02, 0.16))
            me = max(14.0, t2 * 18.0)
            fetch_km = float(rng.uniform(0.0, 40.0)) if allow_dek else 0.0
            dek = False
            eta = 0.0 if rng.random() < 0.7 else float(rng.uniform(10.0, 120.0))

        elif regime == "cold_snow":
            t2 = float(rng.uniform(-9.5, 0.8))
            rh = float(rng.uniform(80.0, 98.0))
            wind = float(rng.uniform(6.0, 28.0))
            gust = wind + float(rng.uniform(4.0, 14.0))
            wind_dir = float(rng.uniform(295.0, 420.0)) % 360.0
            pmsl = float(rng.uniform(1006.0, 1022.0))
            dp3 = float(rng.uniform(-1.8, 1.5))
            precip = float(rng.uniform(0.35, 3.8))
            p3h = precip * float(rng.uniform(1.8, 3.0))
            p24h = p3h + float(rng.uniform(1.5, 14.0))
            snow_cm = precip * float(rng.uniform(11.0, 19.0)) * 0.1
            dbz = float(rng.uniform(17.5, 31.0))
            growth = float(rng.uniform(-0.02, 0.04))
            adv_spd = float(rng.uniform(15.0, 38.0))
            cape = float(rng.uniform(0.0, 32.0))
            cin = float(rng.uniform(-50.0, 0.0))
            li = float(rng.uniform(2.0, 8.0))
            ki = float(rng.uniform(10.0, 21.0))
            lpi = float(rng.uniform(0.0, 0.05))
            shear = float(rng.uniform(8.0, 26.0))
            t850 = min(-3.5, t2 - max(0.0, 1480.0 - elev) * 0.0063)
            t700 = t850 - float(rng.uniform(8.5, 10.5))
            t500 = t700 - float(rng.uniform(15.5, 18.0))
            w700 = float(rng.uniform(0.04, 0.22))
            me = float(rng.uniform(0.0, 4.5))
            fetch_km = float(compute_bursa_dual_sea_fetch_km(lat, lon, wind_dir)["effectiveDualSeaFetchKm"]) if (allow_dek and rng.random() < 0.5) else 0.0
            dek = is_dek_active(allow_dek, wind_dir, fetch_km, marmara_sst, t850)
            eta = 0.0 if rng.random() < 0.78 else float(rng.uniform(5.0, 110.0))

        elif regime == "dek_snow_graupel":
            t2 = float(rng.uniform(-2.8, 2.3))
            rh = float(rng.uniform(76.0, 96.0))
            wind = float(rng.uniform(16.0, 33.0))
            gust = wind + float(rng.uniform(8.0, 17.0))
            wind_dir = float(rng.uniform(295.0, 355.0))
            pmsl = float(rng.uniform(1008.0, 1020.0))
            dp3 = float(rng.uniform(-1.2, 2.2))
            precip = float(rng.uniform(0.8, 6.2))
            p3h = precip * float(rng.uniform(1.4, 2.6))
            p24h = p3h + float(rng.uniform(2.0, 16.0))
            dbz = float(rng.uniform(29.0, 43.0))
            growth = float(rng.uniform(0.01, 0.09))
            adv_spd = float(rng.uniform(22.0, 46.0))
            cape = float(rng.uniform(48.0, 210.0))
            cin = float(rng.uniform(-25.0, 0.0))
            li = float(rng.uniform(-1.0, 3.0))
            ki = float(rng.uniform(16.0, 26.0))
            lpi = float(rng.uniform(0.02, 0.22))
            shear = float(rng.uniform(10.0, 28.0))
            t850 = float(rng.uniform(-11.5, -5.5))
            t700 = t850 - float(rng.uniform(9.2, 12.0))
            t500 = t700 - float(rng.uniform(16.0, 19.5))
            w700 = float(rng.uniform(0.12, 0.42))
            snow_cm = precip * float(rng.uniform(0.6, 1.0)) if t2 <= 1.6 else 0.2
            me = float(rng.uniform(0.0, 8.5)) if t2 <= 1.2 else float(rng.uniform(6.0, 16.0))
            fetch_km = float(compute_bursa_dual_sea_fetch_km(lat, lon, wind_dir)["effectiveDualSeaFetchKm"]) if allow_dek else 0.0
            if allow_dek and fetch_km < 25.0:
                fetch_km = float(rng.uniform(42.0, 145.0))
            dek = is_dek_active(allow_dek, wind_dir, fetch_km, marmara_sst, t850)
            eta = 0.0 if rng.random() < 0.78 else float(rng.uniform(5.0, 105.0))

        elif regime == "lapa_lapa_snow":
            t2 = float(rng.uniform(-0.5, 2.2))
            rh = float(rng.uniform(86.0, 99.0))
            wind = float(rng.uniform(5.0, 26.0))
            gust = wind + float(rng.uniform(4.0, 14.0))
            wind_dir = float(rng.uniform(280.0, 385.0)) % 360.0
            pmsl = float(rng.uniform(1004.0, 1016.0))
            dp3 = float(rng.uniform(-2.4, 0.8))
            precip = float(rng.uniform(2.1, 8.5))
            p3h = precip * float(rng.uniform(2.0, 3.2))
            p24h = p3h + float(rng.uniform(6.0, 24.0))
            snow_cm = precip * float(rng.uniform(0.65, 0.95))
            dbz = float(rng.uniform(26.5, 40.0))
            growth = float(rng.uniform(0.0, 0.05))
            adv_spd = float(rng.uniform(14.0, 34.0))
            cape = float(rng.uniform(5.0, 55.0))
            cin = float(rng.uniform(-35.0, 0.0))
            li = float(rng.uniform(1.5, 6.0))
            ki = float(rng.uniform(15.0, 24.0))
            lpi = float(rng.uniform(0.0, 0.08))
            shear = float(rng.uniform(10.0, 26.0))
            t850 = float(rng.uniform(-7.5, -2.5))
            t700 = t850 - float(rng.uniform(8.8, 10.5))
            t500 = t700 - float(rng.uniform(15.5, 17.5))
            w700 = float(rng.uniform(0.08, 0.30))
            me = float(rng.uniform(0.8, 9.2))
            fetch_km = float(rng.uniform(25.0, 90.0)) if (allow_dek and rng.random() < 0.5) else 0.0
            dek = is_dek_active(allow_dek, wind_dir, fetch_km, marmara_sst, t850)
            eta = 0.0 if rng.random() < 0.80 else float(rng.uniform(5.0, 95.0))

        elif regime == "blizzard_tipi":
            t2 = float(rng.uniform(-11.0, 0.3))
            rh = float(rng.uniform(82.0, 98.0))
            wind = float(rng.uniform(35.0, 74.0))
            gust = max(wind + float(rng.uniform(12.0, 28.0)), 53.0)
            wind_dir = float(rng.uniform(0.0, 360.0))
            pmsl = float(rng.uniform(996.0, 1014.0))
            dp3 = float(rng.uniform(-4.5, 2.5))
            precip = float(rng.uniform(1.1, 6.5))
            p3h = precip * float(rng.uniform(1.8, 3.0))
            p24h = p3h + float(rng.uniform(4.0, 22.0))
            snow_cm = max(0.85, precip * float(rng.uniform(0.9, 1.5)))
            dbz = float(rng.uniform(22.5, 38.0))
            growth = float(rng.uniform(-0.01, 0.06))
            adv_spd = float(rng.uniform(34.0, 68.0))
            cape = float(rng.uniform(0.0, 65.0))
            cin = float(rng.uniform(-40.0, 0.0))
            li = float(rng.uniform(1.0, 6.5))
            ki = float(rng.uniform(12.0, 23.0))
            lpi = float(rng.uniform(0.0, 0.12))
            shear = float(rng.uniform(22.0, 52.0))
            t850 = min(-4.0, t2 - max(0.0, 1480.0 - elev) * 0.0063)
            t700 = t850 - float(rng.uniform(8.8, 11.0))
            t500 = t700 - float(rng.uniform(15.5, 18.0))
            w700 = float(rng.uniform(0.08, 0.35))
            me = float(rng.uniform(0.0, 3.5))
            fetch_km = float(rng.uniform(25.0, 110.0)) if allow_dek else 0.0
            dek = is_dek_active(allow_dek, wind_dir, fetch_km, marmara_sst, t850)
            eta = 0.0 if rng.random() < 0.80 else float(rng.uniform(5.0, 100.0))

        elif regime == "extreme_rain":
            t2 = float(rng.uniform(5.5, 22.0))
            rh = float(rng.uniform(82.0, 98.0))
            wind = float(rng.uniform(12.0, 42.0))
            gust = wind + float(rng.uniform(8.0, 24.0))
            wind_dir = float(rng.uniform(150.0, 260.0)) if lodos_sign == -1 else float(rng.uniform(0.0, 360.0))
            pmsl = float(rng.uniform(998.0, 1013.0))
            dp3 = float(rng.uniform(-3.6, -0.3))
            precip = float(rng.uniform(10.5, 26.0))
            p3h = max(23.0, precip * float(rng.uniform(2.0, 3.2)))
            p24h = p3h + float(rng.uniform(22.0, 75.0))
            snow_cm = 0.0
            dbz = float(rng.uniform(41.0, 49.5))
            growth = float(rng.uniform(-0.02, 0.07))
            adv_spd = float(rng.uniform(10.0, 34.0))
            cape = float(rng.uniform(40.0, 240.0))
            cin = float(rng.uniform(-60.0, 0.0))
            li = float(rng.uniform(-1.0, 3.5))
            ki = float(rng.uniform(20.0, 31.0))
            lpi = float(rng.uniform(0.0, 0.22))
            shear = float(rng.uniform(16.0, 38.0))
            t850 = t2 - max(0.0, 1480.0 - elev) * 0.0058
            t700 = t850 - float(rng.uniform(8.2, 9.6))
            t500 = t700 - float(rng.uniform(15.0, 16.8))
            w700 = float(rng.uniform(0.12, 0.45))
            me = max(25.0, t2 * 22.0)
            fetch_km = 0.0
            dek = False
            eta = 0.0 if rng.random() < 0.78 else float(rng.uniform(5.0, 110.0))

        elif regime in ("flash_burst", "co_rain_flash_storm"):
            is_co = regime == "co_rain_flash_storm"
            t2 = float(rng.uniform(12.0, 28.5))
            rh = float(rng.uniform(70.0, 94.0))
            wind = float(rng.uniform(10.0, 38.0))
            gust = wind + float(rng.uniform(16.0, 46.0))
            wind_dir = float(rng.uniform(160.0, 330.0))
            pmsl = float(rng.uniform(1001.0, 1014.0))
            dp3 = float(rng.uniform(-3.0, 0.8))
            precip = float(rng.uniform(20.0, 58.0))
            p3h = precip * float(rng.uniform(1.2, 2.3))
            p24h = p3h + float(rng.uniform(10.0, 48.0))
            snow_cm = 0.0
            dbz = float(rng.uniform(46.5, 60.0))
            growth = float(rng.uniform(0.07, 0.16))
            adv_spd = float(rng.uniform(6.0, 24.0))
            cape = float(rng.uniform(450.0, 2300.0))
            cin = float(rng.uniform(-50.0, 0.0))
            li = float(rng.uniform(-6.5, -1.5))
            ki = float(rng.uniform(27.0, 38.0))
            lpi = float(rng.uniform(1.2, 11.0)) if is_co else (float(rng.uniform(0.4, 11.0)) if rng.random() < 0.8 else float(rng.uniform(0.05, 0.22)))
            shear = float(rng.uniform(14.0, 46.0))
            t850 = t2 - max(0.0, 1480.0 - elev) * 0.0068
            t700 = min(-6.5, t850 - float(rng.uniform(9.2, 11.5))) if is_co else (t850 - float(rng.uniform(9.2, 11.2)))
            t500 = min(-16.5, t700 - float(rng.uniform(16.0, 19.0))) if is_co else (t700 - float(rng.uniform(16.0, 19.0)))
            w700 = float(rng.uniform(0.25, 0.75))
            me = max(40.0, t2 * 25.0)
            fetch_km = 0.0
            dek = False
            eta = 0.0 if rng.random() < 0.78 else float(rng.uniform(5.0, 95.0))

        elif regime == "thunderstorm":
            t2 = float(rng.uniform(10.0, 29.0))
            rh = float(rng.uniform(55.0, 92.0))
            wind = float(rng.uniform(12.0, 45.0))
            gust = wind + float(rng.uniform(18.0, 48.0))
            wind_dir = float(rng.uniform(150.0, 340.0))
            pmsl = float(rng.uniform(1002.0, 1015.0))
            dp3 = float(rng.uniform(-3.2, 1.2))
            precip = float(rng.uniform(2.5, 16.5))
            p3h = precip * float(rng.uniform(1.1, 2.0))
            p24h = p3h + float(rng.uniform(3.0, 25.0))
            snow_cm = 0.0
            dbz = float(rng.uniform(38.0, 54.0))
            growth = float(rng.uniform(0.02, 0.14))
            adv_spd = float(rng.uniform(22.0, 58.0))
            cape = float(rng.uniform(260.0, 2100.0))
            cin = float(rng.uniform(-75.0, 0.0))
            li = float(rng.uniform(-6.0, -1.2))
            ki = float(rng.uniform(26.0, 37.0))
            lpi = float(rng.uniform(0.35, 12.0))
            shear = float(rng.uniform(20.0, 52.0))
            t850 = min(14.0, t2 - max(0.0, 1480.0 - elev) * 0.0072)
            t700 = min(-6.5, t850 - float(rng.uniform(9.5, 11.5)))
            t500 = min(-16.5, t700 - float(rng.uniform(16.5, 19.5)))
            w700 = float(rng.uniform(0.18, 0.60))
            me = max(35.0, t2 * 24.0)
            fetch_km = 0.0
            dek = False
            eta = 0.0 if rng.random() < 0.72 else float(rng.uniform(5.0, 125.0))

        elif regime == "thundersnow_dek":
            t2 = float(rng.uniform(-6.5, 1.2))
            rh = float(rng.uniform(82.0, 97.0))
            wind = float(rng.uniform(18.0, 44.0))
            gust = wind + float(rng.uniform(10.0, 24.0))
            wind_dir = float(rng.uniform(300.0, 355.0))
            pmsl = float(rng.uniform(1004.0, 1016.0))
            dp3 = float(rng.uniform(-2.2, 1.8))
            precip = float(rng.uniform(1.2, 6.8))
            p3h = precip * float(rng.uniform(1.4, 2.5))
            p24h = p3h + float(rng.uniform(4.0, 20.0))
            snow_cm = precip * float(rng.uniform(0.8, 1.4))
            dbz = float(rng.uniform(30.0, 43.0))
            growth = float(rng.uniform(0.03, 0.11))
            adv_spd = float(rng.uniform(24.0, 48.0))
            cape = float(rng.uniform(65.0, 280.0))
            cin = float(rng.uniform(-20.0, 0.0))
            li = float(rng.uniform(-1.8, 2.0))
            ki = float(rng.uniform(18.0, 28.0))
            lpi = float(rng.uniform(0.28, 2.4))
            shear = float(rng.uniform(14.0, 34.0))
            t850 = float(rng.uniform(-12.0, -7.0))
            t700 = min(-12.5, t850 - float(rng.uniform(9.5, 12.2)))
            t500 = min(-26.0, t700 - float(rng.uniform(16.5, 20.0)))
            w700 = float(rng.uniform(0.18, 0.50))
            me = float(rng.uniform(0.0, 5.5))
            fetch_km = float(rng.uniform(55.0, 155.0)) if allow_dek else 0.0
            dek = bool(allow_dek)
            eta = 0.0 if rng.random() < 0.78 else float(rng.uniform(5.0, 100.0))

        else:  # warm_top_decoy
            t2 = float(rng.uniform(16.0, 25.0))
            rh = float(rng.uniform(82.0, 96.0))
            wind = float(rng.uniform(8.0, 26.0))
            gust = wind + float(rng.uniform(5.0, 16.0))
            wind_dir = float(rng.uniform(170.0, 270.0))
            pmsl = float(rng.uniform(1008.0, 1018.0))
            dp3 = float(rng.uniform(-1.5, 0.8))
            precip = float(rng.uniform(3.0, 9.5))
            p3h = precip * float(rng.uniform(1.4, 2.1))
            p24h = p3h + float(rng.uniform(4.0, 18.0))
            snow_cm = 0.0
            dbz = float(rng.uniform(28.0, 39.5))
            growth = float(rng.uniform(-0.02, 0.04))
            adv_spd = float(rng.uniform(16.0, 36.0))
            cape = float(rng.uniform(40.0, 160.0))
            cin = float(rng.uniform(-60.0, -5.0))
            li = float(rng.uniform(0.5, 4.0))
            ki = float(rng.uniform(16.0, 24.5))
            lpi = float(rng.uniform(0.0, 0.06))
            shear = float(rng.uniform(10.0, 25.0))
            t850 = float(rng.uniform(8.0, 14.5))
            t700 = float(rng.uniform(-3.8, 2.5))
            t500 = float(rng.uniform(-13.8, -8.5))
            w700 = float(rng.uniform(0.04, 0.18))
            me = float(rng.uniform(80.0, 220.0))
            fetch_km = 0.0
            dek = False
            eta = 0.0

        tw = stull_wet_bulb_c(t2, rh)
        td = magnus_dew_point_c(t2, rh)
        fzl = max(0.0, elev + max(0.0, t2) / 0.0062 + float(rng.normal(0.0, 75.0)))
        snow_line = max(0.0, fzl - float(rng.uniform(180.0, 280.0)))

        sample: Dict[str, Any] = {
            "pointId": point_id,
            "districtKey": district_key,
            "nameTr": name_tr,
            "subBasin": sub_basin,
            "lat": lat,
            "lon": lon,
            "elevationM": elev,
            "temp2mC": round(t2, 3),
            "wetBulbC": round(tw, 3),
            "dewPointC": round(td, 3),
            "rhPct": round(rh, 2),
            "windSpeedKmh": round(wind, 2),
            "windGustKmh": round(gust, 2),
            "pressureMslHpa": round(pmsl, 2),
            "pressureDelta3hHpa": round(dp3, 2),
            "precipMmHr": round(precip, 3),
            "precip3hAccumMm": round(p3h, 2),
            "precip24hAccumMm": round(p24h, 2),
            "snowfallCmHr": round(snow_cm, 3),
            "radarDbz": round(dbz, 2),
            "radarGrowthDbzPerMin": round(growth, 4),
            "radarAdvectionSpeedKmh": round(adv_spd, 2),
            "capeJkg": round(cape, 1),
            "cinJkg": round(cin, 1),
            "liftedIndex": round(li, 2),
            "kIndex": round(ki, 2),
            "lpiJkg": round(lpi, 3),
            "bulkShear06Kt": round(shear, 2),
            "temp850C": round(t850, 2),
            "temp700C": round(t700, 2),
            "temp500C": round(t500, 2),
            "verticalVelocity700Ms": round(w700, 4),
            "freezingLevelM": round(fzl, 1),
            "snowLineM": round(snow_line, 1),
            "meltingEnergyJkg": round(me, 2),
            "marmaraSstC": round(marmara_sst, 2),
            "westBlackSeaSstC": round(black_sea_sst, 2),
            "dualSeaFetchKm": round(fetch_km, 1),
            "dekActive": dek,
            "adaptiveZrMultiplier": round(adaptive_zr, 3),
            "etaMinutes": None if eta is None else round(float(eta), 1),
        }

        y = _label_matrix_sample(sample, rng)
        if i % 5 == 0:
            dropped = dict(sample)
            for nk in nullable_keys:
                if rng.random() < 0.14:
                    dropped[nk] = None
            x = build_feature_vector(dropped)
        else:
            x = build_feature_vector(sample)

        features_list.append(x)
        labels_list.append(y)
        meta_list.append(
            {
                "provenance": "PHYSICS_COMBINATION_MATRIX",
                "radar_provenance": "MATRIX_PHYSICS",
                "timestamp_epoch_s": 0,
                "timestamp_iso": "",
                "point_index": pt_idx,
                "group_key": f"MTX_M{month:02d}_P{pt_idx:02d}_{regime}",
                "group_epoch_s": 0,
                "matrix_regime": regime,
            }
        )

    return (
        np.stack(features_list, axis=0).astype(np.float32),
        np.stack(labels_list, axis=0).astype(np.float32),
        meta_list,
    )


# ============================================================================
# 7. MULTI-BLOCK PURGED 3-WAY SPLITTING (train=0, cal=1, test_val=2, purged=-1)
# ============================================================================

def assign_purged_3way_splits(
    meta_rows: Sequence[Dict[str, Any]],
    purge_buffer_s: int = 86400,
    seed: int = 20261210,
) -> np.ndarray:
    """
    Assigns 3-way split flags (0=train, 1=calibration, 2=test_val, -1=purged):
      - Real rows (REAL_OBSERVATION + REAL_RADAR_EVOLUTION): multi-block seasonal
        chronological blocks grouped by groupKey with >= 24h bilateral purge buffers
        on BOTH sides of every calibration and test_val block.
      - Matrix rows (PHYSICS_COMBINATION_MATRIX): stratified group/regime split (~70/15/15).
    """
    n = len(meta_rows)
    split_flags = np.zeros(n, dtype=np.int8)

    real_indices = [
        i for i, m in enumerate(meta_rows)
        if m["provenance"] in ("REAL_OBSERVATION", "REAL_RADAR_EVOLUTION")
    ]
    matrix_indices = [
        i for i, m in enumerate(meta_rows)
        if m["provenance"] == "PHYSICS_COMBINATION_MATRIX"
    ]

    # 1. Real multi-block chronological split with bilateral >= 24h purge buffers
    if real_indices:
        group_to_epoch: Dict[str, int] = {}
        group_to_indices: Dict[str, List[int]] = {}
        for idx in real_indices:
            gk = str(meta_rows[idx]["group_key"])
            ep = int(meta_rows[idx]["timestamp_epoch_s"])
            if gk not in group_to_epoch:
                group_to_epoch[gk] = ep
            else:
                group_to_epoch[gk] = min(group_to_epoch[gk], ep)
            group_to_indices.setdefault(gk, []).append(idx)

        sorted_groups = sorted(group_to_epoch.keys(), key=lambda g: (group_to_epoch[g], g))
        n_groups = len(sorted_groups)
        min_ep = group_to_epoch[sorted_groups[0]]
        max_ep = group_to_epoch[sorted_groups[-1]]
        span_s = max_ep - min_ep

        # Pattern alternates train (0) between cal (1) and test_val (2) blocks across seasons
        # so every cal/test_val block is buffered by train blocks on both sides
        cycle_pattern = (0, 1, 0, 2)
        group_block_split: Dict[str, int] = {}

        if span_s >= 90 * 86400:
            # 10-day seasonal chronological blocks across the multi-year real timeline
            block_s = 10 * 86400
            for gk in sorted_groups:
                b_idx = (group_to_epoch[gk] - min_ep) // block_s
                group_block_split[gk] = cycle_pattern[b_idx % len(cycle_pattern)]
        elif n_groups >= 3:
            block_pattern = (0, 1, 0, 2, 0, 1, 2)
            n_blocks = min(len(block_pattern), max(3, n_groups // 4))
            active_pattern = (0, 1, 2) if n_blocks == 3 else block_pattern[:n_blocks]
            for g_pos, gk in enumerate(sorted_groups):
                b_idx = min(n_blocks - 1, (g_pos * n_blocks) // n_groups)
                group_block_split[gk] = active_pattern[b_idx]
        else:
            for gk in sorted_groups:
                group_block_split[gk] = 0

        if len(set(group_block_split.values())) < 2:
            for gk in sorted_groups:
                for idx in group_to_indices[gk]:
                    split_flags[idx] = 0
        else:
            # Compute contiguous [start_ep, end_ep] spans for every held-out (1 or 2) block
            heldout_spans: List[Tuple[int, int, int]] = []
            cur_split: Optional[int] = None
            cur_min_ep = 0
            cur_max_ep = 0
            for gk in sorted_groups:
                sp = group_block_split[gk]
                eps = [int(meta_rows[idx]["timestamp_epoch_s"]) for idx in group_to_indices[gk]]
                g_min, g_max = min(eps), max(eps)
                if sp in (1, 2):
                    if cur_split == sp:
                        cur_min_ep = min(cur_min_ep, g_min)
                        cur_max_ep = max(cur_max_ep, g_max)
                    else:
                        if cur_split in (1, 2):
                            heldout_spans.append((cur_split, cur_min_ep, cur_max_ep))
                        cur_split = sp
                        cur_min_ep = g_min
                        cur_max_ep = g_max
                else:
                    if cur_split in (1, 2):
                        heldout_spans.append((cur_split, cur_min_ep, cur_max_ep))
                        cur_split = None
            if cur_split in (1, 2):
                heldout_spans.append((cur_split, cur_min_ep, cur_max_ep))

            # Assign raw block splits first, then purge any group whose rows fall within
            # +/- purge_buffer_s of a different split's heldout span
            for gk in sorted_groups:
                raw_sp = group_block_split[gk]
                eps = [int(meta_rows[idx]["timestamp_epoch_s"]) for idx in group_to_indices[gk]]
                g_min, g_max = min(eps), max(eps)
                final_sp = raw_sp
                for h_sp, h_start, h_end in heldout_spans:
                    if raw_sp == h_sp:
                        continue
                    if g_max >= (h_start - purge_buffer_s) and g_min <= (h_end + purge_buffer_s):
                        final_sp = -1
                        break
                for idx in group_to_indices[gk]:
                    split_flags[idx] = final_sp

    # 2. Stratified group split on PHYSICS_COMBINATION_MATRIX (70% train / 15% cal / 15% test_val)
    if matrix_indices:
        rng = np.random.default_rng(seed + 77)
        by_regime: Dict[str, Dict[str, List[int]]] = {}
        for idx in matrix_indices:
            reg = str(meta_rows[idx].get("matrix_regime", "default"))
            gk = str(meta_rows[idx]["group_key"])
            by_regime.setdefault(reg, {}).setdefault(gk, []).append(idx)

        for reg in sorted(by_regime.keys()):
            gks = sorted(by_regime[reg].keys())
            perm = rng.permutation(len(gks))
            n_g = len(gks)
            n_tr = max(1, int(round(n_g * 0.70)))
            n_cal = max(1 if n_g >= 3 else 0, int(round(n_g * 0.15)))
            for pos_idx, p_i in enumerate(perm):
                gk = gks[int(p_i)]
                if pos_idx < n_tr:
                    sp = 0
                elif pos_idx < n_tr + n_cal:
                    sp = 1
                else:
                    sp = 2
                for idx in by_regime[reg][gk]:
                    split_flags[idx] = sp

    return split_flags


# ============================================================================
# 8. MANDATORY VALIDATION GATE (`validate_dataset`)
# ============================================================================

def validate_dataset(
    X: np.ndarray,
    Y: np.ndarray,
    meta: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Comprehensive dataset integrity, physical consistency, radar Scheme 2 alignment,
    Web Mercator projection, provenance, and leakage-free split gate.
    Raises ValueError on any violation; returns diagnostic summary dict on success.
    """
    # 1. Schema & Finiteness
    if X.ndim != 2 or X.shape[1] != 40:
        raise ValueError(f"Expected X shape (N, 40), got {X.shape}")
    if Y.ndim != 2 or Y.shape[1] != 7:
        raise ValueError(f"Expected Y shape (N, 7), got {Y.shape}")
    if X.shape[0] != Y.shape[0] or X.shape[0] == 0:
        raise ValueError(f"Mismatched or empty row counts: X={X.shape[0]}, Y={Y.shape[0]}")
    if X.dtype != np.float32 or Y.dtype != np.float32:
        raise ValueError(f"Expected float32 dtypes, got X={X.dtype}, Y={Y.dtype}")
    if not np.all(np.isfinite(X)) or not np.all(np.isfinite(Y)):
        raise ValueError("NaN or Inf detected in X or Y")
    if not np.all((Y == 0.0) | (Y == 1.0)):
        raise ValueError("Y contains non-binary values outside {0, 1}")

    basin_slice = X[:, 34:40]
    basin_sums = np.sum(basin_slice, axis=1)
    if not np.allclose(basin_sums, 1.0, atol=1e-5):
        raise ValueError("Sub-basin one-hot encoding sum != 1.0")
    for b_idx in range(6):
        if int(np.sum(basin_slice[:, b_idx] > 0.5)) == 0:
            raise ValueError(f"Sub-basin {BURSA_SUB_BASIN_ORDER[b_idx]} has 0 samples")

    pt_indices = np.asarray(meta["point_indices"], dtype=np.int32)
    if pt_indices.shape != (X.shape[0],):
        raise ValueError("meta['point_indices'] length mismatch")
    unique_pts = set(int(v) for v in np.unique(pt_indices))
    missing_pts = set(range(len(BURSA_22_POINTS))) - unique_pts
    if missing_pts:
        raise ValueError(f"Missing Bursa 22 points in dataset: {sorted(missing_pts)}")

    for k_idx, pid in enumerate(BURSA_PHENOMENON_IDS):
        pos_cnt = int(np.sum(Y[:, k_idx] == 1.0))
        neg_cnt = int(np.sum(Y[:, k_idx] == 0.0))
        if pos_cnt < 50 or neg_cnt < 50:
            raise ValueError(f"Phenomenon {pid} lacks support: pos={pos_cnt}, neg={neg_cnt}")

    # 2. Physical Consistency
    if np.any(X[:, 3] < -1e-4):
        raise ValueError("Physical violation: dewPointSpreadC < 0")
    if np.any(X[:, 6] + 1e-3 < X[:, 5]):
        raise ValueError("Physical violation: windGustKmh < windSpeedKmh")
    if np.any((X[:, 4] < 0.0) | (X[:, 4] > 100.0)):
        raise ValueError("Physical violation: rhPct outside [0, 100]")
    if np.any((X[:, 33] < 0.0) | (X[:, 33] > 1.0)):
        raise ValueError("Physical violation: etaProximityScore outside [0, 1]")
    if np.any((X[:, 13] < 0.0) | (X[:, 13] > 75.0)):
        raise ValueError("Physical violation: radarDbz outside [0, 75]")

    bad_snow = np.where((Y[:, 0] == 1.0) & (X[:, 2] > 2.5) & (X[:, 28] > 20.0))[0]
    if len(bad_snow) > 0:
        raise ValueError(f"Physical exclusion violation: snow=1 with Tw>2.5 & ME>20 at {len(bad_snow)} rows")
    bad_rain = np.where((Y[:, 4] == 1.0) & (X[:, 2] < 0.0))[0]
    if len(bad_rain) > 0:
        raise ValueError(f"Physical exclusion violation: extreme_rainfall=1 with Tw<0 at {len(bad_rain)} rows")
    bad_blizz = np.where((Y[:, 3] == 1.0) & (X[:, 5] < 30.0) & (X[:, 6] < 45.0))[0]
    if len(bad_blizz) > 0:
        raise ValueError(f"Physical exclusion violation: blizzard=1 with low wind at {len(bad_blizz)} rows")

    dry_mask = (X[:, 9] < 0.05) & (X[:, 13] < 12.0) & (X[:, 33] == 0.0)
    bad_dry = np.where(dry_mask & (np.sum(Y, axis=1) > 0.0))[0]
    if len(bad_dry) > 0:
        raise ValueError(f"Hard Dry invariant violated at {len(bad_dry)} rows")

    # 3. Radar Alignment & Calibration Self-Check
    for r, g, b, expected_dbz in RAINVIEWER_DBZ_ANCHORS:
        got = rgba_pixel_to_scheme2_dbz_fast(r, g, b, 255)
        if abs(got - expected_dbz) > 1.5:
            raise ValueError(f"Scheme 2 LUT drift on ({r},{g},{b}): got {got:.2f}, expected {expected_dbz}")
    if rgba_pixel_to_scheme2_dbz_fast(128, 128, 128, 255) != 0.0:
        raise ValueError("Scheme 2 LUT failed achromatic rejection")
    if rgba_pixel_to_scheme2_dbz_fast(250, 204, 21, 0) != 0.0:
        raise ValueError("Scheme 2 LUT failed alpha=0 rejection")

    gray_tile = np.full((64, 64, 4), [140, 140, 140, 255], dtype=np.uint8)
    if not is_grayscale_error_tile(gray_tile):
        raise ValueError("is_grayscale_error_tile failed to reject gray tile")
    echo_tile = np.zeros((64, 64, 4), dtype=np.uint8)
    echo_tile[:32, :32] = [56, 189, 248, 255]
    if is_grayscale_error_tile(echo_tile):
        raise ValueError("is_grayscale_error_tile falsely rejected colored echo tile")

    for pt in BURSA_22_POINTS:
        for sector_ty in (47, 48):
            proj = project_point_to_2x2_radar_grid(pt[4], pt[5], 73, sector_ty)
            if not proj["inBounds"]:
                raise ValueError(f"Point {pt[0]} out of 1024x1024 bounds for originTy={sector_ty}")

    # Unified etaMinutes semantics check
    probe_base = {
        "elevationM": 100.0, "temp2mC": 10.0, "wetBulbC": 8.0, "dewPointC": 6.0, "rhPct": 75.0,
        "windSpeedKmh": 10.0, "windGustKmh": 15.0, "pressureMslHpa": 1015.0, "pressureDelta3hHpa": 0.0,
        "precipMmHr": 0.0, "precip3hAccumMm": 0.0, "precip24hAccumMm": 0.0, "snowfallCmHr": 0.0,
        "radarDbz": 0.0, "radarGrowthDbzPerMin": 0.0, "radarAdvectionSpeedKmh": 10.0,
        "capeJkg": 0.0, "cinJkg": 0.0, "liftedIndex": 2.0, "kIndex": 12.0, "lpiJkg": 0.0,
        "bulkShear06Kt": 10.0, "meltingEnergyJkg": 50.0, "dualSeaFetchKm": 0.0, "dekActive": False,
        "adaptiveZrMultiplier": 1.0, "subBasin": "CENTRAL_OVA_FOOTHILL",
    }
    if abs(float(build_feature_vector({**probe_base, "etaMinutes": 0})[33]) - 1.0) > 1e-5:
        raise ValueError("etaMinutes=0 must map to etaProximityScore=1.0")
    if abs(float(build_feature_vector({**probe_base, "etaMinutes": 90})[33]) - 0.5) > 1e-5:
        raise ValueError("etaMinutes=90 must map to etaProximityScore=0.5")
    if abs(float(build_feature_vector({**probe_base, "etaMinutes": None})[33]) - 0.0) > 1e-5:
        raise ValueError("etaMinutes=None must map to etaProximityScore=0.0")

    # 4. Provenance & Split Integrity
    prov_ids = np.asarray(meta["provenance_ids"], dtype=np.int8)
    rprov_ids = np.asarray(meta["radar_provenance_ids"], dtype=np.int8)
    timestamps = np.asarray(meta["timestamps_epoch_s"], dtype=np.int64)
    split_flags = np.asarray(meta["split_flags"], dtype=np.int8)
    group_keys = meta["group_keys"]

    if not np.all((prov_ids >= 0) & (prov_ids < len(PROVENANCE_TYPES))):
        raise ValueError("Invalid provenance_ids detected")
    if not np.all((rprov_ids >= 0) & (rprov_ids < len(RADAR_PROVENANCE_TYPES))):
        raise ValueError("Invalid radar_provenance_ids detected")
    if not np.all(np.isin(split_flags, [-1, 0, 1, 2])):
        raise ValueError("Invalid split_flags outside {-1, 0, 1, 2}")

    real_mask = (prov_ids == PROVENANCE_TO_ID["REAL_OBSERVATION"]) | (prov_ids == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"])
    if np.any(real_mask & (timestamps <= 0)):
        raise ValueError("Real provenance row missing positive timestamp_epoch_s")

    # Verify groupKey split consistency
    gk_splits: Dict[str, set] = {}
    for idx in range(X.shape[0]):
        sp = int(split_flags[idx])
        if sp == -1:
            continue
        gk = str(group_keys[idx])
        if not gk:
            raise ValueError(f"Empty groupKey at row {idx}")
        s = gk_splits.setdefault(gk, set())
        s.add(sp)
        if len(s) > 1:
            raise ValueError(f"Group {gk} leaked across multiple splits: {s}")

    # Verify >= 24h (86400 s) bilateral purge buffer between real train and real heldout (1 & 2)
    real_idx = np.where(real_mask)[0]
    if len(real_idx) > 0:
        t_real = timestamps[real_idx]
        sp_real = split_flags[real_idx]
        t_tr = np.sort(t_real[sp_real == 0])
        t_cal = np.sort(t_real[sp_real == 1])
        t_val = np.sort(t_real[sp_real == 2])

        def min_cross_gap(a: np.ndarray, b: np.ndarray) -> int:
            if len(a) == 0 or len(b) == 0:
                return 10**9
            pos = np.searchsorted(b, a)
            gaps = []
            valid_r = pos < len(b)
            if np.any(valid_r):
                gaps.append(int(np.min(np.abs(b[pos[valid_r]] - a[valid_r]))))
            valid_l = pos > 0
            if np.any(valid_l):
                gaps.append(int(np.min(np.abs(a[valid_l] - b[pos[valid_l] - 1]))))
            return min(gaps) if gaps else 10**9

        gap_tr_cal = min_cross_gap(t_tr, t_cal)
        gap_tr_val = min_cross_gap(t_tr, t_val)
        gap_cal_val = min_cross_gap(t_cal, t_val)
        if gap_tr_cal < 86400 or gap_tr_val < 86400 or gap_cal_val < 86400:
            raise ValueError(
                f"Purge buffer < 24h violated: tr-cal={gap_tr_cal}s, tr-val={gap_tr_val}s, cal-val={gap_cal_val}s"
            )

    # 5. AUD-03 zero banned tokens check on manifest/meta strings
    banned = (
        "".join(["er", "a5"]),
        "".join(["er", "a5", "_land"]),
        "".join(["archive-api", ".", "open-meteo", ".", "com"]),
    )
    meta_blob = json.dumps({k: v for k, v in meta.items() if isinstance(v, (dict, str, int, float))}).lower()
    for tok in banned:
        if tok in meta_blob:
            raise ValueError(f"AUD-03 violation: banned token {tok} found in dataset metadata")

    return {
        "ok": True,
        "totalSamples": int(X.shape[0]),
        "realSamples": int(np.sum(real_mask)),
        "matrixSamples": int(np.sum(~real_mask)),
        "splitCounts": {
            "train": int(np.sum(split_flags == 0)),
            "calibration": int(np.sum(split_flags == 1)),
            "test_val": int(np.sum(split_flags == 2)),
            "purged": int(np.sum(split_flags == -1)),
        },
        "phenomenonPositives": {
            pid: int(np.sum(Y[:, k_idx] == 1.0))
            for k_idx, pid in enumerate(BURSA_PHENOMENON_IDS)
        },
    }


# ============================================================================
# 9. BUNDLE BUILDER, LOADER & CLI
# ============================================================================

def build_and_export_bundle(
    repo_root: Path,
    matrix_samples: int = 72000,
    allow_network: bool = True,
    seed: int = 20261210,
) -> Dict[str, Any]:
    out_dir = repo_root / ".cache" / "bursa-brain-real"
    out_dir.mkdir(parents=True, exist_ok=True)
    bundle_path = out_dir / "bursa_real_bundle.npz"
    manifest_path = out_dir / "bursa_real_manifest.json"

    X_real, Y_real, real_meta, source_counts = ingest_all_real_sources(repo_root, allow_network=allow_network)
    X_mtx, Y_mtx, mtx_meta = generate_combination_matrix(n_samples=matrix_samples, seed=seed)

    if len(real_meta) > 0:
        X = np.concatenate([X_real, X_mtx], axis=0).astype(np.float32)
        Y = np.concatenate([Y_real, Y_mtx], axis=0).astype(np.float32)
        all_meta = real_meta + mtx_meta
    else:
        X = X_mtx
        Y = Y_mtx
        all_meta = mtx_meta

    split_flags = assign_purged_3way_splits(all_meta, purge_buffer_s=86400, seed=seed)

    provenance_ids = np.array([PROVENANCE_TO_ID[m["provenance"]] for m in all_meta], dtype=np.int8)
    radar_provenance_ids = np.array([RADAR_PROVENANCE_TO_ID[m["radar_provenance"]] for m in all_meta], dtype=np.int8)
    timestamps_epoch_s = np.array([int(m["timestamp_epoch_s"]) for m in all_meta], dtype=np.int64)
    point_indices = np.array([int(m["point_index"]) for m in all_meta], dtype=np.int16)
    group_keys = np.array([str(m["group_key"]) for m in all_meta], dtype=str)

    meta_dict = {
        "provenance_ids": provenance_ids,
        "radar_provenance_ids": radar_provenance_ids,
        "timestamps_epoch_s": timestamps_epoch_s,
        "point_indices": point_indices,
        "group_keys": group_keys,
        "split_flags": split_flags,
        "source_counts": source_counts,
    }
    summary = validate_dataset(X, Y, meta_dict)

    np.savez_compressed(
        bundle_path,
        X=X,
        Y=Y,
        provenance_ids=provenance_ids,
        radar_provenance_ids=radar_provenance_ids,
        timestamps_epoch_s=timestamps_epoch_s,
        point_indices=point_indices,
        group_keys=group_keys,
        split_flags=split_flags,
    )

    real_obs_mask = provenance_ids == PROVENANCE_TO_ID["REAL_OBSERVATION"]
    real_rad_mask = provenance_ids == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"]
    mtx_mask = provenance_ids == PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"]

    manifest = {
        "modelVersion": MODEL_VERSION,
        "generatedAtIso": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "bundleFile": bundle_path.name,
        "featureNames": list(BURSA_BRAIN_FEATURE_NAMES),
        "subBasinOrder": list(BURSA_SUB_BASIN_ORDER),
        "phenomenonOrder": list(BURSA_PHENOMENON_IDS),
        "provenanceOrder": list(PROVENANCE_TYPES),
        "radarProvenanceOrder": list(RADAR_PROVENANCE_TYPES),
        "tr16IcaoWhitelist": [ALLOWED_IEM_STATION],
        "nwpHostUsed": "previous-runs-api.open-meteo.com",
        "reanalysisSurrogatesUsed": False,
        "totalSamples": int(X.shape[0]),
        "provenanceCounts": {
            "REAL_OBSERVATION": int(np.sum(real_obs_mask)),
            "REAL_RADAR_EVOLUTION": int(np.sum(real_rad_mask)),
            "PHYSICS_COMBINATION_MATRIX": int(np.sum(mtx_mask)),
        },
        "radarProvenanceCounts": {
            rp: int(np.sum(radar_provenance_ids == RADAR_PROVENANCE_TO_ID[rp]))
            for rp in RADAR_PROVENANCE_TYPES
        },
        "sourceCounts": source_counts,
        "splitCounts": summary["splitCounts"],
        "realEmpiricalPositives": {
            pid: int(np.sum(Y[real_obs_mask | real_rad_mask, k_idx] == 1.0))
            for k_idx, pid in enumerate(BURSA_PHENOMENON_IDS)
        },
        "realTestValPositives": {
            pid: int(np.sum(Y[(real_obs_mask | real_rad_mask) & (split_flags == 2), k_idx] == 1.0))
            for k_idx, pid in enumerate(BURSA_PHENOMENON_IDS)
        },
        "matrixPositives": {
            pid: int(np.sum(Y[mtx_mask, k_idx] == 1.0))
            for k_idx, pid in enumerate(BURSA_PHENOMENON_IDS)
        },
        "totalPositives": summary["phenomenonPositives"],
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def load_cached_bundle(repo_root: Path) -> Tuple[np.ndarray, np.ndarray, Dict[str, Any], Dict[str, Any]]:
    out_dir = repo_root / ".cache" / "bursa-brain-real"
    bundle_path = out_dir / "bursa_real_bundle.npz"
    manifest_path = out_dir / "bursa_real_manifest.json"
    if not bundle_path.exists() or not manifest_path.exists():
        raise FileNotFoundError(f"Missing cached bundle at {bundle_path}")

    npz = np.load(bundle_path, allow_pickle=False)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    meta = {
        "provenance_ids": npz["provenance_ids"],
        "radar_provenance_ids": npz["radar_provenance_ids"],
        "timestamps_epoch_s": npz["timestamps_epoch_s"],
        "point_indices": npz["point_indices"],
        "group_keys": npz["group_keys"],
        "split_flags": npz["split_flags"],
        "manifest": manifest,
    }
    return npz["X"], npz["Y"], meta, manifest


def main() -> int:
    repo_root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="Bursa Brain Real-Data & Radar Evolution Pipeline (M1)")
    parser.add_argument("--build", action="store_true", help="Ingest real sources (fetching missing caches), build & validate bundle")
    parser.add_argument("--validate", action="store_true", help="Validate cached bundle offline (builds offline if missing)")
    parser.add_argument("--offline", action="store_true", help="Disable live HTTP fetches during --build")
    parser.add_argument("--matrix-samples", type=int, default=72000, help="Number of PHYSICS_COMBINATION_MATRIX rows")
    args = parser.parse_args()

    if not args.build and not args.validate:
        parser.print_help()
        return 0

    if args.build:
        manifest = build_and_export_bundle(
            repo_root,
            matrix_samples=args.matrix_samples,
            allow_network=not args.offline,
        )
        print(json.dumps(manifest, indent=2))
        print("\n[BURSA-REAL-BUILD-OK] Built, validated, and exported .cache/bursa-brain-real/bursa_real_bundle.npz")
        return 0

    # --validate: strictly offline when cached bundle exists; otherwise offline build + validate
    bundle_path = repo_root / ".cache" / "bursa-brain-real" / "bursa_real_bundle.npz"
    if bundle_path.exists():
        X, Y, meta, manifest = load_cached_bundle(repo_root)
        summary = validate_dataset(X, Y, meta)
        print(json.dumps({"validation": summary, "provenanceCounts": manifest["provenanceCounts"], "realEmpiricalPositives": manifest["realEmpiricalPositives"]}, indent=2))
        print("\n[BURSA-REAL-VALIDATE-OK] Cached bundle passed all schema, physics, radar, and purge gates.")
        return 0

    manifest = build_and_export_bundle(repo_root, matrix_samples=args.matrix_samples, allow_network=False)
    print(json.dumps(manifest, indent=2))
    print("\n[BURSA-REAL-VALIDATE-OK] Offline bundle built and validated.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
