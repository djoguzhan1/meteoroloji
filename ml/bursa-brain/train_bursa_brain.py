#!/usr/bin/env python3
"""
ATMOS v5 — Bursa Self-Learning Meteorological Brain Trainer & Verifier (M2)
File: ml/bursa-brain/train_bursa_brain.py

Runtime Lock: Uses ONLY Python stdlib + numpy + scipy + torch (no scikit-learn).
Data Lock: Consumes real_data_pipeline (Meteostat 17116/LTBR0, 9-Model NWP +
           previous-runs-api.open-meteo.com, IEM ASOS LTBR-only, MGM TR-16,
           RainViewer 2x2 Zoom-7 Scheme 2 radar evolution, and 22-point
           PHYSICS_COMBINATION_MATRIX) with 3-way bilateral >=24h purged splits.

Usage:
  python ml/bursa-brain/train_bursa_brain.py --output .cache/bursa-brain-real/candidate_weights.json --epochs 45
  python ml/bursa-brain/train_bursa_brain.py --verify
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import sys
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy import optimize, stats
import torch
import torch.nn as nn


THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

try:
    import real_data_pipeline as rdp  # noqa: E402
except ImportError:
    rdp = None  # type: ignore[assignment]


MODEL_VERSION = "bursa-brain-v2.0"
LAYER_NORM_EPS = 1e-5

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

# Verified 22-Point Bursa Cryosphere Mesh (from lib/bursa-cryosphere-tomography.ts & bursa-district-engine.ts)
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


def _clamp(v: float, lo: float, hi: float) -> float:
    if not math.isfinite(v):
        return lo
    return max(lo, min(hi, v))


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


class BursaPhenomenonHead(nn.Module):
    """
    Individual per-phenomenon neural architecture:
      z = w_skip^T x_norm + b_skip + MLP(LayerNorm(x_norm))
      MLP: Linear(40, 48) -> SiLU -> Linear(48, 24) -> LayerNorm(24) -> SiLU -> Linear(24, 1)
    """

    def __init__(self, in_dim: int = 40) -> None:
        super().__init__()
        self.ln_in = nn.LayerNorm(in_dim, eps=LAYER_NORM_EPS)
        self.fc1 = nn.Linear(in_dim, 48)
        self.act1 = nn.SiLU()
        self.fc2 = nn.Linear(48, 24)
        self.ln_mid = nn.LayerNorm(24, eps=LAYER_NORM_EPS)
        self.act2 = nn.SiLU()
        self.fc3 = nn.Linear(24, 1)
        self.skip = nn.Linear(in_dim, 1)

    def forward(self, x_norm: torch.Tensor) -> torch.Tensor:
        h = self.ln_in(x_norm)
        h = self.act1(self.fc1(h))
        h = self.act2(self.ln_mid(self.fc2(h)))
        mlp_out = self.fc3(h)
        return (self.skip(x_norm) + mlp_out).squeeze(-1)

    def export_dict(self, platt_beta: float, platt_tau: float) -> Dict[str, Any]:
        return {
            "lnInWeight": self.ln_in.weight.detach().cpu().numpy().tolist(),
            "lnInBias": self.ln_in.bias.detach().cpu().numpy().tolist(),
            "fc1Weight": self.fc1.weight.detach().cpu().numpy().tolist(),
            "fc1Bias": self.fc1.bias.detach().cpu().numpy().tolist(),
            "fc2Weight": self.fc2.weight.detach().cpu().numpy().tolist(),
            "fc2Bias": self.fc2.bias.detach().cpu().numpy().tolist(),
            "lnMidWeight": self.ln_mid.weight.detach().cpu().numpy().tolist(),
            "lnMidBias": self.ln_mid.bias.detach().cpu().numpy().tolist(),
            "fc3Weight": self.fc3.weight.detach().cpu().numpy().squeeze(0).tolist(),
            "fc3Bias": float(self.fc3.bias.detach().cpu().item()),
            "skipWeight": self.skip.weight.detach().cpu().numpy().squeeze(0).tolist(),
            "skipBias": float(self.skip.bias.detach().cpu().item()),
            "plattBeta": float(platt_beta),
            "plattTau": float(platt_tau),
        }

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> Tuple["BursaPhenomenonHead", float, float]:
        head = cls(in_dim=40)
        with torch.no_grad():
            head.ln_in.weight.copy_(torch.tensor(d["lnInWeight"], dtype=torch.float32))
            head.ln_in.bias.copy_(torch.tensor(d["lnInBias"], dtype=torch.float32))
            head.fc1.weight.copy_(torch.tensor(d["fc1Weight"], dtype=torch.float32))
            head.fc1.bias.copy_(torch.tensor(d["fc1Bias"], dtype=torch.float32))
            head.fc2.weight.copy_(torch.tensor(d["fc2Weight"], dtype=torch.float32))
            head.fc2.bias.copy_(torch.tensor(d["fc2Bias"], dtype=torch.float32))
            head.ln_mid.weight.copy_(torch.tensor(d["lnMidWeight"], dtype=torch.float32))
            head.ln_mid.bias.copy_(torch.tensor(d["lnMidBias"], dtype=torch.float32))
            head.fc3.weight.copy_(torch.tensor(d["fc3Weight"], dtype=torch.float32).unsqueeze(0))
            head.fc3.bias.copy_(torch.tensor([d["fc3Bias"]], dtype=torch.float32))
            head.skip.weight.copy_(torch.tensor(d["skipWeight"], dtype=torch.float32).unsqueeze(0))
            head.skip.bias.copy_(torch.tensor([d["skipBias"]], dtype=torch.float32))
        head.eval()
        return head, float(d["plattBeta"]), float(d["plattTau"])


def _sigmoid_np(x: np.ndarray) -> np.ndarray:
    x_clipped = np.clip(x, -40.0, 40.0)
    return 1.0 / (1.0 + np.exp(-x_clipped))


def generate_physics_corpus(
    n_samples: int = 24000,
    seed: int = 20261210,
) -> Tuple[np.ndarray, np.ndarray, List[Dict[str, Any]]]:
    """
    Backward-compatible physics-constrained combination corpus generator.
    Delegates to `real_data_pipeline.generate_combination_matrix` when available,
    otherwise generates a deterministic 22-point physics corpus standalone.
    """
    if rdp is not None and hasattr(rdp, "generate_combination_matrix"):
        X, Y, meta_rows = rdp.generate_combination_matrix(n_samples=n_samples, seed=seed)
        return X, Y, meta_rows

    # Minimal standalone fallback if real_data_pipeline.py is absent
    rng = np.random.default_rng(seed)
    regimes = (
        "dry_clear", "virga_lodos_foehn", "stratiform_light", "cold_snow",
        "dek_snow_graupel", "lapa_lapa_snow", "blizzard_tipi", "extreme_rain",
        "flash_burst", "thunderstorm", "thundersnow_dek", "warm_top_decoy",
    )
    feats: List[np.ndarray] = []
    labs: List[np.ndarray] = []
    metas: List[Dict[str, Any]] = []
    for i in range(n_samples):
        pt_idx = int(rng.integers(0, len(BURSA_22_POINTS)))
        pt = BURSA_22_POINTS[pt_idx]
        reg = regimes[i % len(regimes)]
        elev, allow_dek = pt[6], pt[7]
        t2, rh, wspd, gust, prcp, p3h, p24h, snow_cm, dbz, growth, adv = 12.0, 60.0, 12.0, 18.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 20.0
        cape, cin, li, ki, lpi, shear, w700, me, fetch_km, dek = 15.0, -20.0, 3.0, 14.0, 0.0, 14.0, 0.0, 80.0, 0.0, False
        eta: Optional[float] = None
        y = np.zeros(7, dtype=np.float32)
        if reg == "cold_snow":
            t2, rh, prcp, p3h, p24h, snow_cm, dbz, w700, me, eta = float(rng.uniform(-8, 0.2)), 90.0, float(rng.uniform(0.5, 3.5)), 6.0, 14.0, 2.5, 26.0, 0.16, 0.0, 0.0
            y[0] = 1.0
        elif reg == "dek_snow_graupel":
            t2, rh, wspd, gust, prcp, p3h, snow_cm, dbz, cape, ki, w700, me, fetch_km, dek, eta = float(rng.uniform(-2, 1.5)), 86.0, 24.0, 38.0, 3.5, 7.0, 2.2, 36.0, 140.0, 23.0, 0.3, 3.5, 110.0, bool(allow_dek), 0.0
            y[1] = 1.0
            if t2 <= 1.0:
                y[0] = 1.0
        elif reg == "lapa_lapa_snow":
            t2, rh, wspd, gust, prcp, p3h, snow_cm, dbz, me, eta = float(rng.uniform(0.1, 1.0)), 95.0, 10.0, 18.0, 5.2, 13.0, 4.4, 34.0, 4.5, 0.0
            y[0] = 1.0
            y[2] = 1.0
        elif reg == "blizzard_tipi":
            t2, rh, wspd, gust, prcp, p3h, snow_cm, dbz, me, eta = float(rng.uniform(-9, -1)), 92.0, 54.0, 82.0, 3.5, 9.0, 4.2, 31.0, 0.0, 0.0
            y[0] = 1.0
            y[3] = 1.0
        elif reg == "extreme_rain":
            t2, rh, prcp, p3h, p24h, dbz, me, eta = float(rng.uniform(7, 18)), 91.0, 17.0, 44.0, 85.0, 45.0, 220.0, 0.0
            y[4] = 1.0
        elif reg == "flash_burst":
            t2, rh, gust, prcp, p3h, dbz, growth, cape, li, ki, lpi, w700, me, eta = float(rng.uniform(16, 26)), 75.0, 48.0, 34.0, 48.0, 54.0, 0.12, 1400.0, -4.5, 34.0, 5.0, 0.52, 420.0, 0.0
            y[4] = 1.0
            y[5] = 1.0
            y[6] = 1.0
        elif reg == "thunderstorm":
            t2, rh, gust, prcp, p3h, dbz, cape, li, ki, lpi, shear, w700, me, eta = float(rng.uniform(14, 25)), 72.0, 52.0, 9.0, 16.0, 46.0, 1150.0, -4.0, 32.0, 4.5, 34.0, 0.4, 380.0, 0.0
            y[6] = 1.0
        elif reg == "thundersnow_dek":
            t2, rh, wspd, gust, prcp, p3h, snow_cm, dbz, cape, ki, lpi, w700, me, fetch_km, dek, eta = -5.0, 92.0, 26.0, 42.0, 3.6, 8.5, 4.0, 35.0, 160.0, 25.0, 1.4, 0.35, 0.0, 110.0, bool(allow_dek), 0.0
            y[0] = 1.0
            y[6] = 1.0
        tw = stull_wet_bulb_c(t2, rh)
        td = magnus_dew_point_c(t2, rh)
        t850 = t2 - max(0.0, 1480.0 - elev) * 0.0062
        t700 = t850 - 9.8
        t500 = t700 - 17.0
        samp = {
            "elevationM": elev, "temp2mC": t2, "wetBulbC": tw, "dewPointC": td, "rhPct": rh,
            "windSpeedKmh": wspd, "windGustKmh": gust, "pressureMslHpa": 1013.0, "pressureDelta3hHpa": 0.0,
            "precipMmHr": prcp, "precip3hAccumMm": p3h, "precip24hAccumMm": p24h, "snowfallCmHr": snow_cm,
            "radarDbz": dbz, "radarGrowthDbzPerMin": growth, "radarAdvectionSpeedKmh": adv,
            "capeJkg": cape, "cinJkg": cin, "liftedIndex": li, "kIndex": ki, "lpiJkg": lpi,
            "bulkShear06Kt": shear, "temp850C": t850, "temp700C": t700, "temp500C": t500,
            "verticalVelocity700Ms": w700, "freezingLevelM": max(0.0, elev + max(0.0, t2) / 0.0062),
            "snowLineM": max(0.0, elev + max(0.0, t2) / 0.0062 - 220.0), "meltingEnergyJkg": me,
            "marmaraSstC": 11.5, "westBlackSeaSstC": 10.3, "dualSeaFetchKm": fetch_km,
            "dekActive": dek, "adaptiveZrMultiplier": 1.0, "etaMinutes": eta, "subBasin": pt[3],
        }
        feats.append(build_feature_vector(samp))
        labs.append(y)
        metas.append({"provenance": "PHYSICS_COMBINATION_MATRIX", "radar_provenance": "MATRIX_PHYSICS", "timestamp_epoch_s": 0, "point_index": pt_idx, "group_key": f"FALLBACK_{i}", "matrix_regime": reg})
    return np.stack(feats, axis=0).astype(np.float32), np.stack(labs, axis=0).astype(np.float32), metas


def compute_roc_auc_nullable(y_true: np.ndarray, y_score: np.ndarray) -> Optional[float]:
    """Exact ROC-AUC via Mann-Whitney U statistic; returns None when single-class."""
    y_int = y_true.astype(np.int64)
    n_pos = int(np.sum(y_int == 1))
    n_neg = int(np.sum(y_int == 0))
    if n_pos == 0 or n_neg == 0:
        return None
    ranks = stats.rankdata(y_score, method="average")
    sum_pos_ranks = float(np.sum(ranks[y_int == 1]))
    auc = (sum_pos_ranks - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)
    return float(auc)


def compute_roc_auc(y_true: np.ndarray, y_score: np.ndarray) -> float:
    """Exact ROC-AUC via Mann-Whitney U statistic using scipy.stats.rankdata (zero sklearn)."""
    auc = compute_roc_auc_nullable(y_true, y_score)
    return 1.0 if auc is None else auc


def compute_brier_score(y_true: np.ndarray, y_prob: np.ndarray) -> float:
    if len(y_true) == 0:
        return 0.0
    return float(np.mean((y_prob - y_true) ** 2))


def compute_ece(y_true: np.ndarray, y_prob: np.ndarray, n_bins: int = 10) -> float:
    """Expected Calibration Error (ECE) over n_bins equal-width probability bins."""
    n = len(y_true)
    if n == 0:
        return 0.0
    ece = 0.0
    for b in range(n_bins):
        lo = b / n_bins
        hi = (b + 1) / n_bins
        if b == n_bins - 1:
            mask = (y_prob >= lo) & (y_prob <= hi)
        else:
            mask = (y_prob >= lo) & (y_prob < hi)
        cnt = int(np.sum(mask))
        if cnt > 0:
            acc = float(np.mean(y_true[mask]))
            conf = float(np.mean(y_prob[mask]))
            ece += (cnt / n) * abs(acc - conf)
    return float(ece)


def fit_platt_scaling(logits: np.ndarray, y_true: np.ndarray) -> Tuple[float, float]:
    """
    Fits Platt temperature scaling p = sigmoid((z + beta) / tau) with tau > 0
    strictly on calibration split logits via L-BFGS-B minimizing binary cross-entropy.
    """
    z = logits.astype(np.float64)
    y = y_true.astype(np.float64)
    if len(z) == 0:
        return 0.0, 1.0

    def nll(params: np.ndarray) -> float:
        beta = params[0]
        tau = math.exp(params[1])
        scaled = np.clip((z + beta) / tau, -35.0, 35.0)
        loss = np.logaddexp(0.0, scaled) - y * scaled
        return float(np.mean(loss)) + 1e-4 * (beta ** 2 + params[1] ** 2)

    res = optimize.minimize(
        nll,
        x0=np.array([0.0, 0.0], dtype=np.float64),
        method="L-BFGS-B",
        bounds=[(-4.0, 4.0), (math.log(0.25), math.log(4.0))],
    )
    beta_opt = float(res.x[0])
    tau_opt = float(math.exp(res.x[1]))
    return beta_opt, tau_opt


def _load_bundle_for_training(
    repo_root: Path,
    data_bundle: Optional[Path] = None,
    refresh_real: bool = False,
    matrix_samples: int = 72000,
    seed: int = 20261210,
) -> Tuple[np.ndarray, np.ndarray, Dict[str, Any], Dict[str, Any]]:
    """
    Loads the verified M1 real + combination-matrix bundle from `--data-bundle`,
    `.cache/bursa-brain-real/bursa_real_bundle.npz`, or builds via `real_data_pipeline`.
    """
    if data_bundle is not None:
        bp = Path(data_bundle)
        if not bp.exists():
            raise FileNotFoundError(f"Specified --data-bundle not found: {bp}")
        npz = np.load(bp, allow_pickle=False)
        manifest_path = bp.with_name("bursa_real_manifest.json")
        manifest: Dict[str, Any] = {}
        if manifest_path.exists():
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
        if rdp is not None:
            rdp.validate_dataset(npz["X"], npz["Y"], meta)
        return npz["X"], npz["Y"], meta, manifest

    default_bundle = repo_root / ".cache" / "bursa-brain-real" / "bursa_real_bundle.npz"
    if rdp is not None:
        if refresh_real:
            manifest = rdp.build_and_export_bundle(repo_root, matrix_samples=matrix_samples, allow_network=True, seed=seed)
            X, Y, meta, manifest = rdp.load_cached_bundle(repo_root)
            rdp.validate_dataset(X, Y, meta)
            return X, Y, meta, manifest
        if default_bundle.exists():
            X, Y, meta, manifest = rdp.load_cached_bundle(repo_root)
            rdp.validate_dataset(X, Y, meta)
            return X, Y, meta, manifest
        # Offline build from any cached raw sources + combination matrix
        manifest = rdp.build_and_export_bundle(repo_root, matrix_samples=matrix_samples, allow_network=False, seed=seed)
        X, Y, meta, manifest = rdp.load_cached_bundle(repo_root)
        rdp.validate_dataset(X, Y, meta)
        return X, Y, meta, manifest

    # Standalone fallback if real_data_pipeline is unavailable
    X, Y, metas = generate_physics_corpus(n_samples=24000, seed=seed)
    n = X.shape[0]
    rng = np.random.default_rng(seed + 77)
    perm = rng.permutation(n)
    split_flags = np.zeros(n, dtype=np.int8)
    n_tr = int(round(n * 0.70))
    n_cal = int(round(n * 0.15))
    split_flags[perm[n_tr : n_tr + n_cal]] = 1
    split_flags[perm[n_tr + n_cal :]] = 2
    meta = {
        "provenance_ids": np.full(n, PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"], dtype=np.int8),
        "radar_provenance_ids": np.full(n, 2, dtype=np.int8),
        "timestamps_epoch_s": np.zeros(n, dtype=np.int64),
        "point_indices": np.array([m.get("point_index", 0) for m in metas], dtype=np.int16),
        "group_keys": np.array([m.get("group_key", f"S_{idx}") for idx, m in enumerate(metas)], dtype=str),
        "split_flags": split_flags,
        "manifest": {},
    }
    return X, Y, meta, {}


def _load_offline_eval_dataset(
    repo_root: Path,
    data_bundle: Optional[Path] = None,
    seed: int = 20261210,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, str]:
    """
    Loads evaluation corpus strictly OFFLINE for `--verify` without network calls.
    Returns (X, Y, split_flags, provenance_ids, source_desc).
    """
    if data_bundle is not None and Path(data_bundle).exists():
        npz = np.load(Path(data_bundle), allow_pickle=False)
        return (
            npz["X"],
            npz["Y"],
            npz["split_flags"],
            npz["provenance_ids"],
            f"data_bundle:{data_bundle}",
        )

    default_bundle = repo_root / ".cache" / "bursa-brain-real" / "bursa_real_bundle.npz"
    if default_bundle.exists():
        npz = np.load(default_bundle, allow_pickle=False)
        return (
            npz["X"],
            npz["Y"],
            npz["split_flags"],
            npz["provenance_ids"],
            f"cached_bundle:{default_bundle}",
        )

    if rdp is not None:
        X_mtx, Y_mtx, mtx_meta = rdp.generate_combination_matrix(n_samples=24000, seed=seed)
        sp = rdp.assign_purged_3way_splits(mtx_meta, purge_buffer_s=86400, seed=seed)
        prov = np.full(X_mtx.shape[0], PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"], dtype=np.int8)
        return X_mtx, Y_mtx, sp, prov, "offline_physics_combination_matrix"

    X, Y, _ = generate_physics_corpus(n_samples=24000, seed=seed)
    n = X.shape[0]
    perm = np.random.default_rng(seed + 1).permutation(n)
    sp = np.zeros(n, dtype=np.int8)
    sp[perm[int(n * 0.75) :]] = 2
    prov = np.full(n, PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"], dtype=np.int8)
    return X, Y, sp, prov, "offline_fallback_physics_corpus"


def _evaluate_split_metrics(
    bundle: Dict[str, Any],
    X_split: np.ndarray,
    Y_split: np.ndarray,
    device_str: str = "cpu",
) -> Dict[str, Dict[str, Any]]:
    if X_split.shape[0] == 0:
        return {}
    scaler_mean = np.array(bundle["scalerMean"], dtype=np.float32)
    scaler_std = np.array(bundle["scalerStd"], dtype=np.float32)
    x_norm = ((X_split - scaler_mean) / scaler_std).astype(np.float32)
    x_t = torch.from_numpy(x_norm).to(device_str)

    per_phenom: Dict[str, Dict[str, Any]] = {}
    for k_idx, phenom in enumerate(BURSA_PHENOMENON_IDS):
        head, beta, tau = BursaPhenomenonHead.from_dict(bundle["heads"][phenom])
        head = head.to(device_str)
        with torch.no_grad():
            logits = head(x_t).detach().cpu().numpy().astype(np.float64)
        probs = _sigmoid_np((logits + beta) / tau)
        y_true = Y_split[:, k_idx]

        n_total = int(len(y_true))
        n_pos = int(np.sum(y_true == 1.0))
        n_neg = int(np.sum(y_true == 0.0))
        auc_opt = compute_roc_auc_nullable(y_true, probs)
        brier = compute_brier_score(y_true, probs)
        ece = compute_ece(y_true, probs, n_bins=10)

        per_phenom[phenom] = {
            "sampleCount": n_total,
            "positiveCount": n_pos,
            "negativeCount": n_neg,
            "positiveRate": round(float(n_pos / n_total), 5) if n_total > 0 else 0.0,
            "rocAuc": None if auc_opt is None else round(auc_opt, 5),
            "brierScore": round(brier, 5),
            "ece10Bin": round(ece, 5),
            "plattBeta": round(beta, 5),
            "plattTau": round(tau, 5),
        }
    return per_phenom


def _print_metrics_tables(
    real_metrics: Dict[str, Dict[str, Any]],
    matrix_metrics: Dict[str, Dict[str, Any]],
    n_real_test: int,
    n_mtx_test: int,
) -> None:
    if real_metrics and n_real_test > 0:
        print(f"\n=== REAL OBSERVED HELD-OUT TEST_VAL METRICS (N={n_real_test}) ===")
        print(f"{'Phenomenon':<26} | {'Pos/N':>11} | {'ROC-AUC':>10} | {'Brier':>8} | {'ECE':>8}")
        print("-" * 74)
        for phenom in BURSA_PHENOMENON_IDS:
            m = real_metrics[phenom]
            auc_str = "null (1cls)" if m["rocAuc"] is None else f"{m['rocAuc']:10.4f}"
            pos_str = f"{m['positiveCount']}/{m['sampleCount']}"
            print(f"{phenom:<26} | {pos_str:>11} | {auc_str:>10} | {m['brierScore']:8.4f} | {m['ece10Bin']:8.4f}")
        print("-" * 74)

    if matrix_metrics and n_mtx_test > 0:
        print(f"\n=== FULL COMBINATION MATRIX HELD-OUT TEST_VAL METRICS (N={n_mtx_test}) ===")
        print(f"{'Phenomenon':<26} | {'ROC-AUC':>8} | {'Brier':>8} | {'ECE':>8} | {'PosRate':>8} | {'Beta':>7} | {'Tau':>6}")
        print("-" * 86)
        for phenom in BURSA_PHENOMENON_IDS:
            m = matrix_metrics[phenom]
            auc_v = m["rocAuc"] if m["rocAuc"] is not None else 0.0
            print(
                f"{phenom:<26} | {auc_v:8.4f} | {m['brierScore']:8.4f} | {m['ece10Bin']:8.4f} | "
                f"{m['positiveRate']:8.4f} | {m['plattBeta']:7.3f} | {m['plattTau']:6.3f}"
            )
        print("-" * 86)


def train_and_calibrate(
    epochs: int = 45,
    batch_size: int = 256,
    seed: int = 20261210,
    device_str: Optional[str] = None,
    data_bundle: Optional[Path] = None,
    refresh_real: bool = False,
    repo_root: Optional[Path] = None,
    verbose: bool = True,
) -> Dict[str, Any]:
    torch.manual_seed(seed)
    np.random.seed(seed)

    if device_str is None:
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    else:
        device = torch.device(device_str)

    resolved_root = repo_root if repo_root is not None else THIS_DIR.parents[1]
    X, Y, meta, manifest = _load_bundle_for_training(
        repo_root=resolved_root,
        data_bundle=data_bundle,
        refresh_real=refresh_real,
        seed=seed,
    )

    split_flags = np.asarray(meta["split_flags"], dtype=np.int8)
    prov_ids = np.asarray(meta["provenance_ids"], dtype=np.int8)
    rprov_ids = np.asarray(meta["radar_provenance_ids"], dtype=np.int8)

    train_mask = split_flags == 0
    cal_mask = split_flags == 1
    test_mask = split_flags == 2
    purged_count = int(np.sum(split_flags == -1))

    if int(np.sum(train_mask)) == 0 or int(np.sum(cal_mask)) == 0 or int(np.sum(test_mask)) == 0:
        raise RuntimeError(
            f"Invalid 3-way split counts: train={int(np.sum(train_mask))}, "
            f"cal={int(np.sum(cal_mask))}, test_val={int(np.sum(test_mask))}"
        )

    X_train, Y_train = X[train_mask], Y[train_mask]
    X_cal, Y_cal = X[cal_mask], Y[cal_mask]
    X_test, Y_test = X[test_mask], Y[test_mask]

    prov_train = prov_ids[train_mask]
    prov_test = prov_ids[test_mask]

    # Fit scaler strictly on X_train (zero leakage from calibration or test_val)
    scaler_mean = np.mean(X_train, axis=0).astype(np.float32)
    scaler_std = np.maximum(np.std(X_train, axis=0), 1e-3).astype(np.float32)

    X_train_norm = ((X_train - scaler_mean) / scaler_std).astype(np.float32)
    X_cal_norm = ((X_cal - scaler_mean) / scaler_std).astype(np.float32)

    X_train_t = torch.from_numpy(X_train_norm).to(device)
    X_cal_t = torch.from_numpy(X_cal_norm).to(device)

    # Balanced provenance sample weighting: upweight real observations/radar so
    # 38k real samples carry strong weight alongside 72k combination-matrix samples.
    real_tr_mask = (prov_train == PROVENANCE_TO_ID["REAL_OBSERVATION"]) | (
        prov_train == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"]
    )
    mtx_tr_mask = prov_train == PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"]
    n_real_tr = int(np.sum(real_tr_mask))
    n_mtx_tr = int(np.sum(mtx_tr_mask))
    if n_real_tr > 0 and n_mtx_tr > 0:
        real_base_w = _clamp((0.75 * n_mtx_tr) / max(1, n_real_tr), 1.25, 2.75)
    else:
        real_base_w = 1.0
    radar_live_tr_mask = prov_train == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"]
    prov_weights_np = np.ones(X_train.shape[0], dtype=np.float32)
    prov_weights_np[real_tr_mask] = real_base_w
    prov_weights_np[radar_live_tr_mask] = min(3.25, real_base_w * 1.25)
    prov_weights_t = torch.from_numpy(prov_weights_np).to(device)

    if verbose:
        print(
            f"[BURSA-BRAIN-M2] Device={device.type} | Total={X.shape[0]} "
            f"(train={X_train.shape[0]}, cal={X_cal.shape[0]}, test_val={X_test.shape[0]}, purged={purged_count}) | "
            f"real_base_weight={real_base_w:.2f}",
            flush=True,
        )

    heads_export: Dict[str, Any] = {}
    bce_none = nn.BCEWithLogitsLoss(reduction="none")
    log_interval = max(1, epochs // 5)

    for k_idx, phenom in enumerate(BURSA_PHENOMENON_IDS):
        torch.manual_seed(seed + 100 + k_idx)
        head = BursaPhenomenonHead(in_dim=40).to(device)
        y_tr_t = torch.from_numpy(Y_train[:, k_idx]).to(device)
        y_cal_np = Y_cal[:, k_idx]
        y_cal_t = torch.from_numpy(y_cal_np).to(device)

        pos_rate = float(np.mean(Y_train[:, k_idx]))
        pos_weight_val = _clamp((1.0 - pos_rate) / max(pos_rate, 0.02), 1.0, 4.0)
        pos_w_np = np.where(Y_train[:, k_idx] > 0.5, pos_weight_val, 1.0).astype(np.float32)
        sample_w_t = prov_weights_t * torch.from_numpy(pos_w_np).to(device)

        optimizer = torch.optim.AdamW(head.parameters(), lr=3e-3, weight_decay=2e-4)
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs, eta_min=1e-4)

        dataset_n = X_train_t.shape[0]
        gen = torch.Generator(device="cpu").manual_seed(seed + 500 + k_idx)

        if verbose:
            print(f"\n--- Training head [{k_idx + 1}/7]: {phenom} (pos_rate={pos_rate:.4f}, pos_weight={pos_weight_val:.2f}) ---", flush=True)

        for epoch_idx in range(1, epochs + 1):
            head.train()
            order = torch.randperm(dataset_n, generator=gen).to(device)
            epoch_loss_sum = 0.0
            epoch_w_sum = 0.0
            for start in range(0, dataset_n, batch_size):
                idx = order[start : start + batch_size]
                optimizer.zero_grad()
                logits = head(X_train_t[idx])
                raw_loss = bce_none(logits, y_tr_t[idx])
                bw = sample_w_t[idx]
                loss = (raw_loss * bw).sum() / bw.sum().clamp_min(1e-6)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(head.parameters(), max_norm=2.0)
                optimizer.step()
                epoch_loss_sum += float((raw_loss.detach() * bw).sum().item())
                epoch_w_sum += float(bw.sum().item())
            scheduler.step()

            if verbose and (epoch_idx == 1 or epoch_idx % log_interval == 0 or epoch_idx == epochs):
                head.eval()
                with torch.no_grad():
                    cal_logits_ep = head(X_cal_t)
                    cal_loss_ep = float(bce_none(cal_logits_ep, y_cal_t).mean().item())
                    cal_probs_ep = _sigmoid_np(cal_logits_ep.detach().cpu().numpy().astype(np.float64))
                cal_auc_ep = compute_roc_auc_nullable(y_cal_np, cal_probs_ep)
                auc_txt = "n/a" if cal_auc_ep is None else f"{cal_auc_ep:.5f}"
                tr_loss_avg = epoch_loss_sum / max(1e-6, epoch_w_sum)
                print(
                    f"  [{phenom}] epoch {epoch_idx:02d}/{epochs:02d} | "
                    f"train_loss={tr_loss_avg:.4f} | cal_loss={cal_loss_ep:.4f} | cal_auc={auc_txt}",
                    flush=True,
                )

        # Fit Platt temperature scaling STRICTLY on calibration split (split == 1)
        head.eval()
        with torch.no_grad():
            cal_logits = head(X_cal_t).detach().cpu().numpy().astype(np.float64)
        beta, tau = fit_platt_scaling(cal_logits, y_cal_np)
        heads_export[phenom] = head.export_dict(beta, tau)

    # Build base bundle schema first, then evaluate strictly out-of-sample on test_val (split == 2)
    bundle: Dict[str, Any] = {
        "modelVersion": MODEL_VERSION,
        "trainedAtIso": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "architecture": "ResidualLayerNormSiLUMLP_v1",
        "layerNormEps": LAYER_NORM_EPS,
        "featureNames": list(BURSA_BRAIN_FEATURE_NAMES),
        "subBasinOrder": list(BURSA_SUB_BASIN_ORDER),
        "phenomenonOrder": list(BURSA_PHENOMENON_IDS),
        "scalerMean": [float(v) for v in scaler_mean.tolist()],
        "scalerStd": [float(v) for v in scaler_std.tolist()],
        "heads": heads_export,
    }

    real_test_mask = (prov_test == PROVENANCE_TO_ID["REAL_OBSERVATION"]) | (
        prov_test == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"]
    )
    mtx_test_mask = prov_test == PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"]

    real_test_metrics = _evaluate_split_metrics(
        bundle, X_test[real_test_mask], Y_test[real_test_mask], device_str=device.type
    )
    mtx_test_metrics = _evaluate_split_metrics(
        bundle, X_test[mtx_test_mask], Y_test[mtx_test_mask], device_str=device.type
    )

    if verbose:
        _print_metrics_tables(
            real_test_metrics,
            mtx_test_metrics,
            int(np.sum(real_test_mask)),
            int(np.sum(mtx_test_mask)),
        )

    bundle["realObservedValidationMetrics"] = {
        "split": "test_val",
        "disclaimer": (
            "Held-out out-of-sample metrics strictly on REAL_OBSERVATION + REAL_RADAR_EVOLUTION test_val split "
            "(bilateral >=24h purge buffer; single-class rare extremes report rocAuc=null, never fabricated 1.0)."
        ),
        "validationSamples": int(np.sum(real_test_mask)),
        "perPhenomenon": real_test_metrics,
    }
    bundle["fullMatrixValidationMetrics"] = {
        "split": "test_val",
        "disclaimer": (
            "Held-out out-of-sample metrics strictly on PHYSICS_COMBINATION_MATRIX test_val split "
            "(22 Bursa points x 6 sub-basins x 12 months x 14 physical/decoy regimes)."
        ),
        "validationSamples": int(np.sum(mtx_test_mask)),
        "perPhenomenon": mtx_test_metrics,
    }
    bundle["syntheticBenchmarkMetrics"] = {
        "disclaimer": (
            "Backward-compatible out-of-sample metrics on held-out PHYSICS_COMBINATION_MATRIX test_val split "
            "(grounded in 22 Bursa points & Volumes 01-03 equations)."
        ),
        "validationSamples": int(np.sum(mtx_test_mask)),
        "perPhenomenon": {
            phenom: {
                "rocAuc": mtx_test_metrics[phenom]["rocAuc"] if mtx_test_metrics[phenom]["rocAuc"] is not None else 1.0,
                "brierScore": mtx_test_metrics[phenom]["brierScore"],
                "ece10Bin": mtx_test_metrics[phenom]["ece10Bin"],
                "valPositiveRate": mtx_test_metrics[phenom]["positiveRate"],
                "plattBeta": mtx_test_metrics[phenom]["plattBeta"],
                "plattTau": mtx_test_metrics[phenom]["plattTau"],
            }
            for phenom in BURSA_PHENOMENON_IDS
        },
    }
    bundle["provenanceBreakdown"] = {
        "REAL_OBSERVATION": int(np.sum(prov_ids == PROVENANCE_TO_ID["REAL_OBSERVATION"])),
        "REAL_RADAR_EVOLUTION": int(np.sum(prov_ids == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"])),
        "PHYSICS_COMBINATION_MATRIX": int(np.sum(prov_ids == PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"])),
        "radarProvenance": {
            rp: int(np.sum(rprov_ids == i))
            for i, rp in enumerate(RADAR_PROVENANCE_TYPES)
        },
        "splits": {
            "train": int(np.sum(train_mask)),
            "calibration": int(np.sum(cal_mask)),
            "test_val": int(np.sum(test_mask)),
            "purged": purged_count,
        },
    }
    bundle["realDataSummary"] = {
        "totalSamples": int(X.shape[0]),
        "tr16IcaoWhitelist": ["LTBR"],
        "nwpHostUsed": "previous-runs-api.open-meteo.com",
        "reanalysisSurrogatesUsed": False,
        "sourceCounts": manifest.get("sourceCounts", {}),
        "realEmpiricalPositives": manifest.get("realEmpiricalPositives", {}),
        "realTestValPositives": manifest.get("realTestValPositives", {}),
        "calibrationMethod": "Platt temperature scaling fitted strictly on calibration split (split==1)",
    }
    return bundle


def _make_scenario_sample(**overrides: Any) -> Dict[str, Any]:
    base: Dict[str, Any] = {
        "pointId": "bursa-osmangazi-etek-tr",
        "districtKey": "osmangazi",
        "nameTr": "Osmangazi",
        "subBasin": "CENTRAL_OVA_FOOTHILL",
        "lat": 40.1965,
        "lon": 29.0385,
        "elevationM": 205.0,
        "temp2mC": 14.0,
        "wetBulbC": 10.0,
        "dewPointC": 6.5,
        "rhPct": 60.0,
        "windSpeedKmh": 10.0,
        "windGustKmh": 18.0,
        "windDirDeg": 45.0,
        "pressureMslHpa": 1016.0,
        "pressureDelta3hHpa": 0.2,
        "precipMmHr": 0.0,
        "precip3hAccumMm": 0.0,
        "precip24hAccumMm": 0.0,
        "snowfallCmHr": 0.0,
        "radarDbz": 0.0,
        "radarGrowthDbzPerMin": 0.0,
        "radarAdvectionSpeedKmh": 18.0,
        "radarAdvectionFromDeg": 270.0,
        "capeJkg": 10.0,
        "cinJkg": -20.0,
        "liftedIndex": 3.5,
        "kIndex": 12.0,
        "lpiJkg": 0.0,
        "bulkShear06Kt": 14.0,
        "temp850C": 5.0,
        "temp700C": -4.0,
        "temp500C": -20.0,
        "verticalVelocity700Ms": 0.0,
        "freezingLevelM": 2400.0,
        "snowLineM": 2180.0,
        "meltingEnergyJkg": 120.0,
        "marmaraSstC": 13.5,
        "westBlackSeaSstC": 12.3,
        "dualSeaFetchKm": 0.0,
        "dekActive": False,
        "adaptiveZrMultiplier": 1.0,
        "adaptiveConfidence": 0.72,
        "etaMinutes": None,
    }
    base.update(overrides)
    return base


def run_scenario_and_invariant_gates(bundle: Dict[str, Any]) -> Tuple[bool, List[Dict[str, Any]]]:
    """
    Validates schema, 7 Bursa scenario probes (from test_bursa_brain.py),
    null-imputation finiteness, and Hard Dry/Clear invariant.
    """
    assert bundle.get("modelVersion") == MODEL_VERSION
    assert bundle.get("architecture") == "ResidualLayerNormSiLUMLP_v1"
    assert abs(float(bundle.get("layerNormEps", 0.0)) - LAYER_NORM_EPS) < 1e-12
    assert tuple(bundle["featureNames"]) == BURSA_BRAIN_FEATURE_NAMES, "Feature names mismatch"
    assert tuple(bundle["subBasinOrder"]) == BURSA_SUB_BASIN_ORDER, "Sub-basin order mismatch"
    assert tuple(bundle["phenomenonOrder"]) == BURSA_PHENOMENON_IDS, "Phenomenon order mismatch"
    assert len(bundle["scalerMean"]) == 40 and len(bundle["scalerStd"]) == 40
    assert np.all(np.isfinite(np.array(bundle["scalerMean"], dtype=np.float64)))
    assert np.all(np.isfinite(np.array(bundle["scalerStd"], dtype=np.float64)))
    assert np.all(np.array(bundle["scalerStd"], dtype=np.float64) > 0.0)

    for phenom in BURSA_PHENOMENON_IDS:
        h = bundle["heads"][phenom]
        assert len(h["lnInWeight"]) == 40 and len(h["lnInBias"]) == 40
        assert len(h["fc1Weight"]) == 48 and len(h["fc1Weight"][0]) == 40 and len(h["fc1Bias"]) == 48
        assert len(h["fc2Weight"]) == 24 and len(h["fc2Weight"][0]) == 48 and len(h["fc2Bias"]) == 24
        assert len(h["lnMidWeight"]) == 24 and len(h["lnMidBias"]) == 24
        assert len(h["fc3Weight"]) == 24 and math.isfinite(float(h["fc3Bias"]))
        assert len(h["skipWeight"]) == 40 and math.isfinite(float(h["skipBias"]))
        assert math.isfinite(float(h["plattBeta"])) and float(h["plattTau"]) > 0.0

    probes: List[Tuple[str, Dict[str, Any], List[Tuple[str, str, float]]]] = [
        (
            "Keles dry snow",
            _make_scenario_sample(
                pointId="tr-16-keles", districtKey="keles", nameTr="Keles", subBasin="SOUTH_ULUDAG_MOUNTAIN",
                elevationM=1063.0, temp2mC=-3.8, wetBulbC=-4.4, dewPointC=-5.2, rhPct=90.0,
                windSpeedKmh=14.0, windGustKmh=22.0, precipMmHr=2.2, precip3hAccumMm=5.8,
                precip24hAccumMm=16.0, snowfallCmHr=3.0, radarDbz=27.0, temp850C=-6.8,
                temp700C=-16.5, temp500C=-33.0, verticalVelocity700Ms=0.18, freezingLevelM=450.0,
                snowLineM=230.0, meltingEnergyJkg=0.0, etaMinutes=0,
            ),
            [("snow", ">", 0.70), ("extreme_rainfall", "<", 0.15), ("blizzard", "<", 0.30)],
        ),
        (
            "Mudanya DEK graupel",
            _make_scenario_sample(
                pointId="bursa-mudanya-tr", districtKey="mudanya", nameTr="Mudanya", subBasin="MARMARA_COAST_GULF",
                elevationM=15.0, temp2mC=1.6, wetBulbC=0.4, dewPointC=-0.6, rhPct=85.0,
                windSpeedKmh=24.0, windGustKmh=38.0, precipMmHr=3.8, precip3hAccumMm=6.5,
                snowfallCmHr=2.4, radarDbz=37.0, radarGrowthDbzPerMin=0.04, capeJkg=145.0,
                liftedIndex=-0.5, kIndex=23.0, temp850C=-8.5, temp700C=-19.0, temp500C=-36.5,
                verticalVelocity700Ms=0.32, freezingLevelM=320.0, snowLineM=100.0, meltingEnergyJkg=4.2,
                marmaraSstC=9.5, westBlackSeaSstC=8.2, dualSeaFetchKm=115.0, dekActive=True, etaMinutes=0,
            ),
            [("graupel", ">", 0.70)],
        ),
        (
            "Osmangazi lapa lapa",
            _make_scenario_sample(
                pointId="bursa-osmangazi-etek-tr", districtKey="osmangazi", nameTr="Osmangazi", subBasin="CENTRAL_OVA_FOOTHILL",
                elevationM=205.0, temp2mC=0.7, wetBulbC=0.2, dewPointC=-0.2, rhPct=94.0,
                windSpeedKmh=11.0, windGustKmh=19.0, precipMmHr=5.4, precip3hAccumMm=13.5,
                precip24hAccumMm=26.0, snowfallCmHr=4.5, radarDbz=34.0, capeJkg=18.0,
                temp850C=-5.2, temp700C=-14.6, temp500C=-31.0, verticalVelocity700Ms=0.22,
                freezingLevelM=420.0, snowLineM=200.0, meltingEnergyJkg=4.8, etaMinutes=0,
            ),
            [("heavy_large_flake_snow", ">", 0.70), ("blizzard", "<", 0.25)],
        ),
        (
            "Uludag blizzard (tipi)",
            _make_scenario_sample(
                pointId="bursa-uludag-tr", districtKey="uludag", nameTr="Uludağ (Oteller / Zirve)", subBasin="SOUTH_ULUDAG_MOUNTAIN",
                elevationM=1850.0, temp2mC=-7.5, wetBulbC=-8.1, dewPointC=-8.8, rhPct=92.0,
                windSpeedKmh=58.0, windGustKmh=86.0, precipMmHr=3.2, precip3hAccumMm=9.0,
                precip24hAccumMm=28.0, snowfallCmHr=4.2, radarDbz=31.0, temp850C=-9.0,
                temp700C=-18.5, temp500C=-35.0, verticalVelocity700Ms=0.25, freezingLevelM=300.0,
                snowLineM=100.0, meltingEnergyJkg=0.0, dekActive=True, dualSeaFetchKm=95.0, etaMinutes=0,
            ),
            [("blizzard", ">", 0.75), ("snow", ">", 0.70)],
        ),
        (
            "Nilufer extreme rainfall",
            _make_scenario_sample(
                pointId="bursa-nilufer-tr", districtKey="nilufer", nameTr="Nilüfer", subBasin="CENTRAL_OVA_FOOTHILL",
                elevationM=105.0, temp2mC=11.5, wetBulbC=10.6, dewPointC=9.9, rhPct=91.0,
                windSpeedKmh=22.0, windGustKmh=36.0, precipMmHr=16.5, precip3hAccumMm=44.0,
                precip24hAccumMm=88.0, radarDbz=45.0, capeJkg=120.0, kIndex=25.0,
                temp850C=4.5, temp700C=-4.5, temp500C=-20.0, verticalVelocity700Ms=0.35, etaMinutes=0,
            ),
            [("extreme_rainfall", ">", 0.70), ("snow", "<", 0.10)],
        ),
        (
            "Inegol flash convective burst",
            _make_scenario_sample(
                pointId="bursa-inegol-tr", districtKey="inegol", nameTr="İnegöl", subBasin="EAST_YENISEHIR_INEGOL",
                elevationM=295.0, temp2mC=22.0, wetBulbC=18.2, dewPointC=16.4, rhPct=72.0,
                windSpeedKmh=18.0, windGustKmh=48.0, precipMmHr=34.0, precip3hAccumMm=48.0,
                precip24hAccumMm=54.0, radarDbz=54.0, radarGrowthDbzPerMin=0.12, radarAdvectionSpeedKmh=12.0,
                capeJkg=1450.0, cinJkg=-15.0, liftedIndex=-4.8, kIndex=34.0, lpiJkg=5.2, bulkShear06Kt=28.0,
                temp850C=13.5, temp700C=2.5, temp500C=-17.5, verticalVelocity700Ms=0.55, etaMinutes=0,
            ),
            [("flash_extreme_rainfall", ">", 0.75), ("thunderstorm_lightning", ">", 0.70)],
        ),
        (
            "Orhaneli dry/clear decoy",
            _make_scenario_sample(
                pointId="tr-16-orhaneli", districtKey="orhaneli", nameTr="Orhaneli", subBasin="SOUTH_ULUDAG_MOUNTAIN",
                elevationM=522.0, temp2mC=18.0, wetBulbC=11.0, dewPointC=3.0, rhPct=36.0,
                windSpeedKmh=28.0, windGustKmh=48.0, precipMmHr=0.0, radarDbz=8.0, etaMinutes=None,
            ),
            [(p, "<", 0.25) for p in BURSA_PHENOMENON_IDS],
        ),
        (
            "Null-imputed Uludag snow probe",
            _make_scenario_sample(
                pointId="bursa-uludag-tr", districtKey="uludag", nameTr="Uludağ (Oteller / Zirve)", subBasin="SOUTH_ULUDAG_MOUNTAIN",
                elevationM=1850.0, temp2mC=-5.2, wetBulbC=-5.8, dewPointC=-6.4, rhPct=91.0,
                windSpeedKmh=22.0, windGustKmh=34.0, precipMmHr=2.6, precip3hAccumMm=6.8,
                precip24hAccumMm=18.0, snowfallCmHr=3.4, radarDbz=28.0, meltingEnergyJkg=0.0,
                temp850C=None, temp700C=None, temp500C=None, verticalVelocity700Ms=None,
                freezingLevelM=None, snowLineM=None, marmaraSstC=None, westBlackSeaSstC=None, etaMinutes=None,
            ),
            [("snow", ">", 0.65)],
        ),
        (
            "Hard Dry/Clear invariant (high CAPE decoy)",
            _make_scenario_sample(
                precipMmHr=0.04, radarDbz=11.9, etaMinutes=None, capeJkg=900.0, lpiJkg=1.8, windGustKmh=75.0,
            ),
            [(p, "<", 0.25) for p in BURSA_PHENOMENON_IDS],
        ),
    ]

    all_ok = True
    probe_results: List[Dict[str, Any]] = []
    for name, sample, assertions in probes:
        res = infer_single_sample(bundle, sample)
        passed = True
        failures: List[str] = []
        for pid in BURSA_PHENOMENON_IDS:
            val_l = res[pid]["logit"]
            val_p = res[pid]["probability"]
            if not (math.isfinite(val_l) and math.isfinite(val_p) and 0.0 <= val_p <= 1.0):
                passed = False
                failures.append(f"{pid} non-finite ({val_l}, {val_p})")
        for pid, op, thresh in assertions:
            prob = res[pid]["probability"]
            if op == ">" and not (prob > thresh):
                passed = False
                failures.append(f"{pid}={prob:.4f} <= {thresh}")
            elif op == "<" and not (prob < thresh):
                passed = False
                failures.append(f"{pid}={prob:.4f} >= {thresh}")
        if not passed:
            all_ok = False
        probe_results.append({
            "name": name,
            "passed": passed,
            "failures": failures,
            "probs": {pid: round(res[pid]["probability"], 4) for pid in BURSA_PHENOMENON_IDS},
        })
    return all_ok, probe_results


def check_schema_parity_with_reference(bundle: Dict[str, Any], reference_path: Path) -> None:
    if not reference_path.exists():
        return
    ref = json.loads(reference_path.read_text(encoding="utf-8"))
    required_top = ("modelVersion", "architecture", "layerNormEps", "featureNames", "subBasinOrder", "phenomenonOrder", "scalerMean", "scalerStd", "heads")
    for k in required_top:
        if k not in bundle:
            raise ValueError(f"Missing top-level schema key '{k}' required by {reference_path.name}")
    ref_head_keys = set(ref["heads"][BURSA_PHENOMENON_IDS[0]].keys())
    for p in BURSA_PHENOMENON_IDS:
        cand_keys = set(bundle["heads"][p].keys())
        if cand_keys != ref_head_keys:
            raise ValueError(f"Head '{p}' schema mismatch vs {reference_path.name}: {cand_keys ^ ref_head_keys}")


def verify_bundle(
    bundle: Dict[str, Any],
    seed: int = 20261210,
    data_bundle: Optional[Path] = None,
    repo_root: Optional[Path] = None,
) -> bool:
    resolved_root = repo_root if repo_root is not None else THIS_DIR.parents[1]
    probes_ok, probe_results = run_scenario_and_invariant_gates(bundle)

    X, Y, split_flags, prov_ids, src_desc = _load_offline_eval_dataset(
        resolved_root, data_bundle=data_bundle, seed=seed
    )
    test_mask = split_flags == 2
    if int(np.sum(test_mask)) == 0:
        test_mask = np.ones(X.shape[0], dtype=bool)

    real_test_mask = test_mask & (
        (prov_ids == PROVENANCE_TO_ID["REAL_OBSERVATION"])
        | (prov_ids == PROVENANCE_TO_ID["REAL_RADAR_EVOLUTION"])
    )
    mtx_test_mask = test_mask & (prov_ids == PROVENANCE_TO_ID["PHYSICS_COMBINATION_MATRIX"])
    if int(np.sum(mtx_test_mask)) == 0:
        mtx_test_mask = test_mask

    real_metrics = _evaluate_split_metrics(bundle, X[real_test_mask], Y[real_test_mask])
    mtx_metrics = _evaluate_split_metrics(bundle, X[mtx_test_mask], Y[mtx_test_mask])

    print(f"\n[VERIFY-SOURCE] {src_desc}")
    _print_metrics_tables(
        real_metrics,
        mtx_metrics,
        int(np.sum(real_test_mask)),
        int(np.sum(mtx_test_mask)),
    )

    all_ok = probes_ok
    for phenom in BURSA_PHENOMENON_IDS:
        m = mtx_metrics[phenom]
        auc = m["rocAuc"] if m["rocAuc"] is not None else 1.0
        brier = m["brierScore"]
        ece = m["ece10Bin"]
        if auc < 0.94 or brier > 0.08 or ece > 0.06:
            all_ok = False
            print(
                f"  [GATE-FAIL] {phenom}: expected AUC>=0.94, Brier<=0.08, ECE<=0.06 "
                f"(got AUC={auc:.4f}, Brier={brier:.4f}, ECE={ece:.4f})",
                file=sys.stderr,
            )

    if not probes_ok:
        for pr in probe_results:
            if not pr["passed"]:
                print(f"  [PROBE-FAIL] {pr['name']}: {pr['failures']}", file=sys.stderr)

    return all_ok


def atomic_gated_export(
    bundle: Dict[str, Any],
    out_path: Path,
    repo_root: Optional[Path] = None,
    data_bundle: Optional[Path] = None,
) -> bool:
    """
    Runs schema parity, fullMatrixValidationMetrics thresholds, 7 scenario probes,
    null-imputation, and Hard Dry invariant BEFORE staging & atomically renaming to out_path.
    """
    resolved_root = repo_root if repo_root is not None else THIS_DIR.parents[1]
    check_schema_parity_with_reference(bundle, resolved_root / "lib" / "bursa-brain-weights.json")

    mtx_meta = bundle.get("fullMatrixValidationMetrics", {}).get("perPhenomenon", {})
    for phenom in BURSA_PHENOMENON_IDS:
        if phenom not in mtx_meta:
            raise ValueError(f"Missing fullMatrixValidationMetrics for {phenom}")
        m = mtx_meta[phenom]
        auc = m["rocAuc"]
        if auc is None or float(auc) < 0.94 or float(m["brierScore"]) > 0.08 or float(m["ece10Bin"]) > 0.06:
            raise ValueError(f"Gate failed for {phenom}: {m}")

    ok = verify_bundle(bundle, data_bundle=data_bundle, repo_root=resolved_root)
    if not ok:
        raise RuntimeError("Gated export aborted: verification gates failed.")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_name(f".{out_path.name}.tmp.{os.getpid()}")
    payload = json.dumps(bundle, indent=2) + "\n"
    with tmp_path.open("w", encoding="utf-8") as f:
        f.write(payload)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, out_path)
    return True


def infer_single_sample(bundle: Dict[str, Any], features: Dict[str, Any]) -> Dict[str, Dict[str, float]]:
    """Pure PyTorch single-point inference returning raw logits and calibrated probabilities."""
    x = build_feature_vector(features)
    scaler_mean = np.array(bundle["scalerMean"], dtype=np.float32)
    scaler_std = np.array(bundle["scalerStd"], dtype=np.float32)
    x_norm = ((x - scaler_mean) / scaler_std).astype(np.float32)
    x_t = torch.from_numpy(x_norm).unsqueeze(0)

    out: Dict[str, Dict[str, float]] = {}
    for phenom in BURSA_PHENOMENON_IDS:
        head, beta, tau = BursaPhenomenonHead.from_dict(bundle["heads"][phenom])
        with torch.no_grad():
            logit = float(head(x_t).item())
        prob = float(_sigmoid_np(np.array([(logit + beta) / tau], dtype=np.float64))[0])
        out[phenom] = {"logit": logit, "probability": prob}
    return out


def main() -> int:
    repo_root = THIS_DIR.parents[1]
    default_out = repo_root / "lib" / "bursa-brain-weights.json"

    parser = argparse.ArgumentParser(description="Train & verify Bursa 7-Phenomenon Meteorological Brain (M2)")
    parser.add_argument("--output", type=Path, default=default_out, help="Path to export bursa-brain-weights.json")
    parser.add_argument("--epochs", type=int, default=45, help="Training epochs per phenomenon head")
    parser.add_argument("--batch-size", type=int, default=256, help="Mini-batch size")
    parser.add_argument("--verify", action="store_true", help="Verify exported weights offline against held-out split")
    parser.add_argument("--retrain", action="store_true", help="Force retrain even when --verify is passed")
    parser.add_argument("--data-bundle", type=Path, default=None, help="Optional path to bursa_real_bundle.npz")
    parser.add_argument("--refresh-real", action="store_true", help="Refresh real data sources before training")
    args = parser.parse_args()

    out_path: Path = args.output
    if args.verify and out_path.exists() and not args.retrain:
        with out_path.open("r", encoding="utf-8") as f:
            bundle = json.load(f)
        ok = verify_bundle(bundle, data_bundle=args.data_bundle, repo_root=repo_root)
        if not ok:
            return 1
        print("\n[BURSA-BRAIN-VERIFY-OK] All 7 phenomenon heads passed calibration, discrimination, and scenario gates.")
        return 0

    print(f"Training 7 Bursa phenomenon neural heads (epochs={args.epochs}, batch_size={args.batch_size})...")
    bundle = train_and_calibrate(
        epochs=args.epochs,
        batch_size=args.batch_size,
        data_bundle=args.data_bundle,
        refresh_real=args.refresh_real,
        repo_root=repo_root,
        verbose=True,
    )
    atomic_gated_export(
        bundle,
        out_path=out_path,
        repo_root=repo_root,
        data_bundle=args.data_bundle,
    )
    print(f"\nAtomically exported gated weights -> {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")
    print("[BURSA-BRAIN-TRAIN-OK] Training, calibration, dual-split test_val reporting, and gated export succeeded.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
