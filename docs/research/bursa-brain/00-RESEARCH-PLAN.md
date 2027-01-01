# Volume 00 — Bursa Meteorological Brain: Exhaustive Research Master Plan & Provenance Registry

**Project:** ATMOS v5 — Bursa Self-Learning Meteorological Brain & 24h Adaptive Radar System  
**Target Region:** Bursa Province (`TR-16`, `39.55°N–40.75°N, 27.95°E–29.95°E`) & Upwind Advection Margin  
**Status:** Milestone 1 (`M1` / Requirement `R1`) — Mandatory Pre-Implementation Research Gate  
**Last Verified Against Codebase:** `scripts/verify-bursa-immutability.mjs` (`[SHA256-OK]`, 11 frozen files intact)

---

## 1. Zero-Hallucination & Provenance Protocol ("Sallama İhtimali 0")

Every physical law, geographic coordinate, elevation, climatological normal, radar equation, and operational threshold documented across Volumes 00–04 MUST carry an explicit provenance tag. Unverified local claims, fabricated station numbers, ungrounded real-world empirical accuracy figures, and guessed coordinates are strictly prohibited.

### 1.1 Provenance Taxonomy

| Tag | Meaning & Verification Standard |
|---|---|
| `[LITERATURE]` | Established atmospheric physics, thermodynamics, cloud microphysics, radar meteorology, or WMO/MGM standard with explicit author/year/equation citation (e.g., Bolton 1980; Stull 2011; Bourgouin 2000; Takahashi 1978; Saunders et al. 1991; Doswell et al. 1996; Li & Pomeroy 1997; Marshall & Palmer 1948; Yair et al. 2010; Fulton et al. 1998; Cobb & Waldstreicher 2005). |
| `[REPO-VERIFIED]` | Exact coordinate, elevation, station ID, climatological 1991–2020 normal, physical constant, or equation verified directly by line-by-line inspection of `C:\Users\salat\Projects\meteoroloji` source modules (`lib/bursa-mesh.ts`, `lib/provinces/bursa-district-engine.ts`, `lib/bursa-cryosphere-faz0.ts`, `lib/bursa-cryosphere-physics.ts`, `lib/bursa-cryosphere-tomography.ts`, `lib/bursa-microgrid-2d.ts`, `lib/bursa-quantum-snow.ts`, `lib/snow-and-lightning-engine.ts`, `lib/vertical-physics.ts`, `lib/thermo-cape.ts`, `lib/storm-engine.ts`, `lib/precip-intensity.ts`, `lib/topographic-cressman.ts`, `lib/radar-palette.ts`, `lib/radar-nowcast.ts`, `lib/bursa-radar-2d.ts`). |
| `[ENGINEERING-THRESHOLD]` | Explicitly bounded design parameter, neural-head decision threshold, Platt calibration bound, confidence weighting, or online RLS/Bayesian adaptation bound defined in `SPEC.md` (`§3`–`§5`) for M2–M4 implementation. Clearly distinguished from physical constants so downstream training/evaluation never confuses engineering gates with natural laws. |

### 1.2 Explicit Non-Fabrication Guardrails
1. **No Synthetic Real-World Accuracy Claims:** PyTorch models trained in M2 on physics-constrained synthetic data MUST report ROC-AUC, Brier Score, and ECE explicitly as *physics-constrained synthetic benchmark metrics*, never as observed historical field skill.
2. **No Invented Stations or Coordinates:** Every Bursa station (`mgmIstNo`, `mgmMerkezId`, `wmoId`, `icaoId`), buoy (`17489`, `17455`, `17449`, etc.), microgrid node, and highway pass is copied verbatim from the inspected repository files.
3. **No `era5_land` / `archive-api.open-meteo.com` Leakage (`AUD-03`):** Research and implementation remain strictly compliant with `tests/audits/aud-03-calibration-leakage.test.ts`.
4. **Immutability Compliance (`R4`):** All 11 SHA-256 frozen files remain byte-identical throughout M1–M4.

---

## 2. Exhaustive Research Master Checklist (Topics, Sub-Topics & Cross-References)

### Domain A — Bursa Geography, Mesoscale Topography & Microclimates (`01-BURSA-GEOGRAPHY-MICROCLIMATES.md`)

| ID | Topic & Line-Item Sub-Topics | Provenance | Volume & Section |
|---|---|---|---|
| A1 | **Provincial Domain & Coordinate Bounds:** `isWithinBursaDomain` (`39.65°–40.65°N, 28.20°–29.85°E`) vs Brain/Radar TR-16 bounding box (`39.55°–40.75°N, 27.95°E–29.95°E`) plus upwind 2×2 Zoom-7 sector. | `[REPO-VERIFIED]` / `[ENGINEERING-THRESHOLD]` | Vol 01 §1 |
| A2 | **22-Point Cryosphere Inventory (`BURSA_CRYOSPHERE_22_POINTS`):** 17 official districts + Çekirge (550 m) + Uludağ (1850 m) + 3 winter highway passes (Mezitler D200 850 m, Domaniç 1500 m, Dürdane/Gemlik 450 m). | `[REPO-VERIFIED]` | Vol 01 §2.1 |
| A3 | **19-Station MGM Live Mesh & Perimeter METARs (`BURSA_REFERENCE_STATIONS`, `FALLBACK_BURSA_MGM_CENTERS`, `BURSA_KNOWN_SNOW_STATION_META`):** Exact `istNo`, `merkezId`, `gunlukIstNo`, `lat/lon`, `elevationM`, including `17116` Osmangazi, `17676` Uludağ Zirve (1877 m), `19915` Uludağ Teleferik (1810 m), `17118`/`LTBR` Yenişehir Trap, `LTBG` Bandırma, `LTFJ` Sabiha Gökçen. | `[REPO-VERIFIED]` | Vol 01 §2.2–2.3 |
| A4 | **6 Physical Sub-Basins & Ring Architecture (`BursaSubBasinId`):** `CENTRAL_OVA_FOOTHILL`, `MARMARA_COAST_GULF`, `WEST_ULUABAT_CORRIDOR`, `NORTH_IZNIK_GRABEN`, `EAST_YENISEHIR_INEGOL`, `SOUTH_ULUDAG_MOUNTAIN`; `INNER_EMOS` vs `OUTER_SYNOPTIC`; `w_emos` Gaussian decay; 1991–2020 12-month climatology normals. | `[REPO-VERIFIED]` | Vol 01 §3 |
| A5 | **Orographic Barriers, Peninsulas & Land Masks:** Uludağ massif (`2543 m` peak, `2200 m` barrier height, `210°` south / `30°` north normals), Gökdere valley boundary (`29.075°E`), Armutlu Peninsula (`40.44°–40.66°N, 28.76°–29.42°E`), Kapıdağ Peninsula, Marmara & İmralı islands, Kocaeli/Samanlı ridge (~55 km). | `[REPO-VERIFIED]` | Vol 01 §4 |
| A6 | **Hydrography & Buoy Anchoring:** Marmara Sea (`17489` Mudanya primary buoy, Huber/MAD outlier guard against `17388` Silivri), West Black Sea (`17455` Rumeli Feneri, `17449` Kefken), İznik Lake (`40.39°–40.48°N, 29.32°–29.71°E`, zero DEK sea fetch lock), Uluabat Lake corridor. | `[REPO-VERIFIED]` | Vol 01 §4.3 |
| A7 | **Synoptic Wind-Topography Regimes:** 6 regimes (`LODOS_FOEHN`, `POYRAZ_KARAYEL_ADV`, `OVA_INVERSION_CALM`, `MARMARA_SEA_BREEZE`, `CONVECTIVE_UNSTABLE`, `SYNOPTIC_TRANSITION`), Froude number `Fr`, 3-layer piecewise lapse (`0–550 m`, `550–1300 m`, `1300–2200 m`), `COLD_WEDGE_GUARD`, `VENTURI_CORRIDOR`, `RAIN_SHADOW`, `UPSLOPE_OROGRAPHIC`. | `[LITERATURE]` + `[REPO-VERIFIED]` | Vol 01 §5 |

### Domain B — Cryospheric Phenomena Formation Mechanics (`02-CRYOSPHERE-PHENOMENA-MECHANICS.md`)

| ID | Topic & Line-Item Sub-Topics | Provenance | Volume & Section |
|---|---|---|---|
| B1 | **Column Thermodynamics Foundation:** Bolton (1980) `e_s(T)`, `T_LCL`, `θ_e`; Magnus dew point; Stull (2011) `T_w`; Barometric subterranean isobar purge (`z < z_sfc - 20 m` or `P > P_sfc + 3 hPa`); Bourgouin (2000) `A^+` / `A^-` melting & refreezing integrals (`0.03590 J/(kg·K·m)`, `13.2 J/kg` threshold, sleet vs FZRA discriminant); Unified `L_v + L_f` diabatic `0°C` collapse (`SWE_flip`). | `[LITERATURE]` + `[REPO-VERIFIED]` | Vol 02 §1 |
| B2 | **Phenomenon 1 — Snow (`snow` / Kar):** Wegener-Bergeron-Findeisen (WBF) vapor-pressure differential (`e_s,water > e_s,ice`), DGZ (`-12°C` to `-18°C`), Kuchera & Cobb-Waldstreicher SLR, dual-sea DEK (`SST - T850 >= 11.5–13.0°C`, `T700` rule `>= 1300 m`, `Δθ_850_700` shear, `z_inv` lid, `x_drift = u*H/v_t`), `Z = 75 S^2.0` dry-snow radar relation, coupled 2-surface energy balance (soil vs asphalt). | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 02 §2 |
| B3 | **Phenomenon 2 — Graupel (`graupel` / Bulgur Kar):** Accretion/riming of supercooled cloud droplets onto ice embryos in mixed-phase `-5°C` to `-20°C` updrafts; SLWC vs aggregation; terminal velocity `1–3 m/s` (`2.05 m/s` in repo); bulk density `0.1–0.8 g/cm³`; compact SLR `6:1–10:1`; radar signature (`>= 30 dBZ`); shallow warm-layer survival (`Tw <= +2.2°C`, `T700 <= -7.0°C`). | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 02 §3 |
| B4 | **Phenomenon 3 — Heavy Large-Flake Snow (`heavy_large_flake_snow` / Lapa Lapa Kar):** Near-isothermal `0°C` melting boundary (`Tw ∈ [-1.2°C, +1.1°C]`, `ME <= 10.5 J/kg`); quasi-liquid surface film enhancing sticking efficiency (`E_stick -> 1`); hydrodynamic differential-fall aggregation (`1–5 cm` flakes); low SLR (`5:1–9:1`); structural wet-snow load (`kg/m²` with `+22%` liquid retention); bright-band radar inflation (`-0.3 < Tw <= 2.6°C`) & G/R-coordinated attenuation (`>= 0.48×`). | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 02 §4 |
| B5 | **Phenomenon 4 — Blizzard (`blizzard` / Tipi):** WMO/NWS criteria (`>= 56 km/h`, `<= 400 m` visibility, `>= 3 h`) vs repo's Li & Pomeroy (1997) adapted operational gate (`Tw <= 0.6°C`, `windSpeed >= 34 km/h` or `windGust >= 52 km/h`, `snowfall >= 0.8 cm/h` or `precip >= 1.0 mm/h` or `dBZ >= 22`); threshold wind speed `U_t` vs air temperature & snow age; saltation + suspension flux; visibility collapse (`3.2 R^-0.68`); pass/alpine channeling (Uludağ, Mezitler, Domaniç, Karacabey). | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 02 §5 |

### Domain C — Convective, Hydrological Phenomena & Storm Structures (`03-CONVECTIVE-HYDRO-PHENOMENA-MECHANICS.md`)

| ID | Topic & Line-Item Sub-Topics | Provenance | Volume & Section |
|---|---|---|---|
| C1 | **Phenomenon 5 — Extreme Rainfall (`extreme_rainfall` / Şiddetli Yağış):** Doswell et al. (1996) `R = E * I * D`; warm-rain collision-coalescence vs cold-cloud melting; Lodos/frontal atmospheric river moisture transport; windward Uludağ/Samanlı orographic enhancement (`1.12–1.45×`); Marshall-Palmer (`Z = 200 R^1.6`) vs convective (`Z = 300 R^1.4`); MGM 24h warning tiers (`20–50`, `50–75`, `75–100`, `>= 100 mm`); `SPEC.md` gate (`Tw > 1.2°C`, `precip >= 10 mm/h` or `3h >= 22 mm` or `dBZ >= 41`). | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 03 §1 |
| C2 | **Phenomenon 6 — Flash Extreme Rainfall (`flash_extreme_rainfall` / Ani Ekstrem Sağanak):** Precipitation efficiency `E`; quasi-stationary / back-building / echo-training (`v_cell` vs `v_prop`); DCAPE-driven wet microburst/downburst; rapid echo growth (`dDbz/dt >= 0.08 dBZ/min`); steep-catchment urban flash response (Gökdere, Nilüfer, Setbaşı, Kestel, İnegöl fans); `SPEC.md` gate (`Tw > 1.5°C`, `precip >= 18 mm/h` or `dBZ >= 46` or (`dBZ >= 42` & `dDbz/dt >= 0.08`), `CAPE >= 250` or `K >= 26`). | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 03 §2 |
| C3 | **Phenomenon 7 — Thunderstorm & Lightning (`thunderstorm_lightning` / Oraj ve Şimşek):** Takahashi (1978) & Saunders et al. (1991) non-inductive graupel-ice charge separation in `-10°C..-20°C` SLWC; Yair et al. (2010) LPI; SBCAPE/MLCAPE/MUCAPE, CIN, LI, SI, K-Index, TT, SWEAT, `0–6 km` shear, Bunkers SRH, SCP, STP; cold-top glaciation gate (`-5.5°C..-10.5°C`); cold-season DEK/orographic thundersnow (`T700 <= -12°C`, `dBZ >= 29`); CG fraction & 3-ring (`15 / 40 / 100 km`) reconciliation. | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 03 §3 |
| C4 | **Storm System Structures Taxonomy:** Single-cell pulse, multicell cluster & back-building/echo-training, supercell (`0–6 km` shear `>= 35–40 kt`, `SCP >= 1.0`), QLCS / squall line, sea-effect convective bands (DEK single-band vs multi-band streets), and orographic seeder-feeder / stationary convergence bands. | `[LITERATURE]` + `[REPO-VERIFIED]` | Vol 03 §4 |

### Domain D — Brain Learning, Colab Pipeline, 24h Adaptive Radar & Symbol Architecture (`04-ADAPTIVE-RADAR-AND-COLAB-ARCHITECTURE.md`)

| ID | Topic & Line-Item Sub-Topics | Provenance | Volume & Section |
|---|---|---|---|
| D1 | **40-Feature Schema & Deterministic Null Imputation:** Exact indices `[0..39]`, 9 nullable imputation formulas, z-score standardization, Python `torch` ↔ TypeScript `< 1e-4` numerical parity contract. | `[ENGINEERING-THRESHOLD]` + `[REPO-VERIFIED]` | Vol 04 §1 |
| D2 | **7 Independent PyTorch Phenomenon Heads & Colab Pipeline:** Per-phenomenon MLP (`LayerNorm + SiLU + linear skip + Platt temperature calibration`), physics-constrained synthetic corpus anchored in `BURSA_DISTRICT_PROFILES`, dependency lock (`torch`, `numpy`, `scipy` only). | `[ENGINEERING-THRESHOLD]` | Vol 04 §2 |
| D3 | **24h Adaptive Radar Engine & 2×2 Zoom-7 Advection:** RainViewer Scheme 2 `RGB555` LUT, 2×2 Zoom-7 quads (`NORTHERLY_DEK` vs `SOUTHERLY_LODOS`), SAD optical flow, immediate entry (`>= 18 dBZ` over `>= 6` core px OR upwind `>= 24 dBZ` over `>= 4` px with `eta <= 120 min`), online RLS/Bayesian `learnedZrMultiplier ∈ [0.55, 1.85]` & `learnedZsMultiplier ∈ [0.75, 1.65]`, `learningConfidence`, 90-min dry reset, 24h TTL. | `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]` | Vol 04 §3 |
| D4 | **Combined Confidence, Physics Gates & Symbol Emission:** `confidence = 0.45 * adaptive + 0.35 * physics + 0.20 * signal`, exact §4.2 gates, dry/clear suppression invariant, 22-point warning payload, `RED-05` client isolation, `TR-16` zero leakage, 11-file SHA-256 lock. | `[ENGINEERING-THRESHOLD]` + `[REPO-VERIFIED]` | Vol 04 §4–5 |

---

## 3. Master Bibliography & Verifiable Sources

### 3.1 Peer-Reviewed Meteorological Literature (`[LITERATURE]`)
1. **Bolton, D. (1980):** *The Computation of Equivalent Potential Temperature.* Monthly Weather Review, 108(7), 1046–1053. (Eq. 10 saturation vapor pressure; Eq. 22 `T_LCL`; Eq. 43 `θ_e`).
2. **Bourgouin, P. (2000):** *A Method to Determine Precipitation Types.* Weather and Forecasting, 15(5), 583–592. (Positive/negative area integration `PA_pos` / `PA_neg` and sleet vs freezing rain discriminant).
3. **Cobb, D. K., & Waldstreicher, J. S. (2005):** *A Simple Physically Based Snowfall Algorithm.* 21st Conf. on Weather Analysis and Forecasting, AMS. (Layer-weighted SLR with Dendritic Growth Zone `-12°C..-18°C` vertical motion scaling).
4. **Doswell, C. A., Brooks, H. E., & Maddox, R. A. (1996):** *Flash Flood Forecasting: An Ingredients-Based Methodology.* Weather and Forecasting, 11(4), 560–581. (`R = E * I * D`).
5. **Fulton, R. A., Breidenbach, J. P., Seo, D.-J., Miller, D. A., & O'Bannon, T. (1998):** *The WSR-88D Rainfall Algorithm.* Weather and Forecasting, 13(2), 377–395. (Gauge-Radar `G/R` bias calibration & convective `Z = 300 R^1.4`).
6. **Li, L., & Pomeroy, J. W. (1997):** *Estimates of Threshold Wind Speeds for Snow Transport Using Meteorological Data.* Journal of Applied Meteorology, 36(3), 205–213. (Threshold wind speed for saltation/blowing snow as a function of air temperature and snowpack aging).
7. **Marshall, J. S., & Palmer, W. M. K. (1948):** *The Distribution of Raindrops with Size.* Journal of Meteorology, 5(4), 165–166. (Stratiform `Z = 200 R^1.6`).
8. **Ramer, J. (1993):** *An Empirical Technique for Diagnosing Precipitation Type from Model Output.* 5th Int. Conf. on Aviation Weather Systems, AMS, 227–230.
9. **Rosenfeld, D., Wolff, D. B., & Atlas, D. (1993):** *General Probability-Matched Relations between Radar Reflectivity and Rain Rate.* Journal of Applied Meteorology, 32, 50–72.
10. **Saunders, C. P. R., Keith, W. D., & Mitzeva, R. P. (1991):** *The Effect of Liquid Water on Thunderstorm Charging.* Journal of Geophysical Research, 96(D6), 11007–11017. (Non-inductive graupel-crystal charge reversal temperature & SLWC dependence).
11. **Sekhon, R. S., & Srivastava, R. C. (1970):** *Snow Size Spectra and Radar Reflectivity.* Journal of the Atmospheric Sciences, 27(2), 299–307. (Dry-snow `Z-S` reflectivity relations).
12. **Stull, R. (2011):** *Wet-Bulb Temperature from Relative Humidity and Air Temperature.* Journal of Applied Meteorology and Climatology, 50(11), 2267–2269. (Eq. 1 closed-form `Tw`).
13. **Takahashi, T. (1978):** *Riming Electrification as a Charge Generation Mechanism in Thunderstorms.* Journal of the Atmospheric Sciences, 35(8), 1536–1548. (`-10°C..-20°C` mixed-phase charging).
14. **Yair, Y., Lynn, B., Price, C., Kotroni, V., Lagouvardos, K., Morin, E., Mugnai, A., & Llasat, M. C. (2010):** *Predicting the Potential for Lightning Activity in Mediterranean Storms Based on the Weather Research and Forecasting (WRF) Model Dynamic and Microphysical Fields.* Journal of Geophysical Research, 115, D04205. (Lightning Potential Index `LPI`).

### 3.2 Operational Standards & Verified Repository Sources (`[REPO-VERIFIED]`)
- **Turkish State Meteorological Service (MGM) 24h Rainfall Severity Tiers** (as codified in `lib/precip-intensity.ts:370-401`): `< 5 mm` Light, `5–20 mm` Moderate, `20–50 mm` Heavy, `50–75 mm` Very Heavy, `75–100 mm` Violent, `>= 100 mm` Extreme.
- **Frozen Bursa Core Files (11 SHA-256 protected):** `lib/bursa-mesh.ts`, `lib/bursa-trained-emos.ts`, `lib/topographic-cressman.ts`, `lib/vertical-physics.ts`, `lib/emos-precip-fusion.ts`, `lib/precip-engine.ts`, `lib/radar-nowcast.ts`, `scripts/benchmark-bursa-365d.mjs`, `reports/bursa-365d-benchmark.json`, `tests/bursa-mesh-cressman.test.ts`, `tests/atmos-v5-zero-drift.test.ts`.
- **Cryosphere v6.2/6.3 & District Engine Modules:** `lib/provinces/bursa-district-engine.ts`, `lib/bursa-cryosphere-faz0.ts`, `lib/bursa-cryosphere-physics.ts`, `lib/bursa-cryosphere-tomography.ts`, `lib/bursa-microgrid-2d.ts`, `lib/bursa-quantum-snow.ts`, `lib/bursa-radar-2d.ts`, `lib/snow-and-lightning-engine.ts`, `lib/thermo-cape.ts`, `lib/storm-engine.ts`, `lib/precip-intensity.ts`, `lib/radar-palette.ts`.

---

## 4. Milestone Gate Map (R1 → M1 → M2 → M3 → M4)

| Gate | Requirement | Deliverable Verification |
|---|---|---|
| **M1 (Current)** | `R1` Zero-Hallucination Research | Volumes 00–04 complete under `docs/research/bursa-brain/`, every threshold/coordinate/equation tagged `[LITERATURE]` / `[REPO-VERIFIED]` / `[ENGINEERING-THRESHOLD]`, `verify-bursa-immutability.mjs` `[SHA256-OK]`. |
| **M2** | `R2` Learning Brain & Colab | `ml/bursa-brain/train_bursa_brain.py`, `bursa_brain_colab.ipynb`, `lib/bursa-brain-weights.json`, `lib/bursa-brain-engine.ts`, exact 40-feature parity `< 1e-4`, 7 individual heads. |
| **M3** | `R3 + R4` 24h Adaptive Radar | `lib/bursa-radar-2d.ts` additive grid export, `lib/bursa-radar-adaptive.ts`, `lib/bursa-radar-adaptive-store.ts`, `weather.ts` + `/api/radar?province=TR-16` wiring, Cloud KV `atmos:v5:radar24:bursa-tr16`. |
| **M4** | `R3 + R4` Live Radar Warning UI | `lib/bursa-radar-warning-ui.ts`, `LiveRadarMap.tsx`, `WorldView.tsx`, 7 distinct glyphs, `RED-05` AST isolation, zero TR-16 leakage, full `tsc` + `vitest` + `next build` pass. |
