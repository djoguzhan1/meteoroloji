# Volume 04 — Adaptive 24h Radar Learning, PyTorch Brain & Colab Architecture

This volume translates the geographic, thermodynamic, microphysical, and storm-structure physics established in Volumes 01–03 into the exact mathematical and software architecture for **Milestones 2, 3, and 4** (`SPEC.md` §3–§5), enforcing zero drift against the 11 SHA-256 frozen files and `RED-05` / `AUD-03` / `TR-16` isolation invariants.

---

## 1. Exact 40-Feature Schema & Deterministic Null Imputation (`M2`)

Both `ml/bursa-brain/train_bursa_brain.py` (Python) and `lib/bursa-brain-engine.ts` (TypeScript) MUST construct the identical **40-element `float32` feature vector** (`BURSA_BRAIN_FEATURE_NAMES`, length `40`) with identical deterministic `null` imputation prior to z-score standardization $(x_i - \mu_i) / \sigma_i$, guaranteeing Python `torch` ↔ TypeScript numerical parity within **`< 1e-4`** `[ENGINEERING-THRESHOLD]`.

### 1.1 Deterministic Null-Imputation Rules (9 Nullable Inputs) `[ENGINEERING-THRESHOLD]`
1. `temp850Eff = temp850C ?? (temp2mC - Math.max(0, 1480 - elevationM) * 0.0062)` *(respects Uludağ `1850 m` / Domaniç `1500 m` where 850 hPa ~1480 m is subterranean)*
2. `temp700Eff = temp700C ?? (temp850Eff - 9.2)`
3. `temp500Eff = temp500C ?? (temp700Eff - 16.5)`
4. `verticalVelocity700Eff = verticalVelocity700Ms ?? 0.0`
5. `freezingLevelEff = freezingLevelM ?? Math.max(0, elevationM + Math.max(0, temp2mC) / 0.0062)`
6. `snowLineEff = snowLineM ?? Math.max(0, freezingLevelEff - 220)` *(220 m analytic Bourgouin melting thickness below $T_w = 0^\circ\text{C}$, Vol 02 §1)*
7. `marmaraSstEff = marmaraSstC ?? 13.5` *(Marmara Sea baseline)*
8. `westBlackSeaSstEff = westBlackSeaSstC ?? (marmaraSstEff - 1.2)` *(West Black Sea cooler offset, matching `lib/bursa-cryosphere-physics.ts:312`)*
9. `etaProximityScore`:
   $$\text{etaProximityScore} = \begin{cases} 1.0 & \text{if } \text{etaMinutes} = 0 \text{ (active overhead)} \\ \max\left(0, 1.0 - \frac{\min(180, \text{etaMinutes})}{180}\right) & \text{if } \text{etaMinutes} > 0 \text{ (approaching } \le 180\text{ min)} \\ 0.0 & \text{if } \text{etaMinutes} = \text{null} \end{cases}$$

### 1.2 Ordered 40-Element Feature Vector (`[0..39]`) `[ENGINEERING-THRESHOLD]`

| Index | Feature Name | Physical Grounding |
|---|---|---|
| `0` | `elevationM` | Topographic elevation across 22 TR-16 points (`15..1850 m`) |
| `1` | `temp2mC` | Surface 2 m dry-bulb temperature (`°C`) |
| `2` | `wetBulbC` | Stull (2011) surface wet-bulb temperature (`°C`, Vol 02 §1) |
| `3` | `dewPointSpreadC` | `Math.max(0, temp2mC - dewPointC)` — LCL & virga evaporation proxy |
| `4` | `rhPct` | Surface relative humidity (`%`) |
| `5` | `windSpeedKmh` | 10 m sustained wind (`km/h`) — blizzard saltation & Venturi corridor |
| `6` | `windGustKmh` | 10 m peak gust (`km/h`) — Li & Pomeroy blizzard & downbursts |
| `7` | `pressureMslHpa` | Mean sea-level pressure (`hPa`) |
| `8` | `pressureDelta3hHpa` | 3-hour barometric tendency (`hPa/3h`, synoptic front/cyclone deepening) |
| `9` | `precipMmHr` | Current/calibrated liquid-equivalent precipitation rate (`mm/h`) |
| `10` | `precip3hAccumMm` | 3-hour precipitation accumulation (`mm`) — extreme rainfall |
| `11` | `precip24hAccumMm` | 24-hour precipitation accumulation (`mm`) — MGM 24h tiers |
| `12` | `snowfallCmHr` | Snowfall rate (`cm/h`) — Kuchera/DGZ SLR coupled |
| `13` | `radarDbz` | RainViewer Scheme 2 reflectivity (`dBZ`) — core intensity |
| `14` | `radarGrowthDbzPerMin` | Lagrangian `d(dBZ)/dt` (`dBZ/min`) — convective burst growth |
| `15` | `radarAdvectionSpeedKmh` | Semi-Lagrangian storm translation speed (`km/h`) — training/residence |
| `16` | `capeJkg` | Convective Available Potential Energy (`J/kg`) — graupel, burst, lightning |
| `17` | `cinJkg` | Convective Inhibition (`J/kg`) — convective cap suppression |
| `18` | `liftedIndex` | Lifted Index (`°C`) — parcel buoyancy at 500 hPa |
| `19` | `kIndex` | K-Index (`°C`) — warm-season heavy rain & thunderstorm moisture |
| `20` | `lpiJkg` | Lightning Potential Index (`J/kg`, Yair et al. 2010) |
| `21` | `bulkShear06Kt` | 0–6 km bulk wind shear (`kt`) — multicell/supercell organization |
| `22` | `temp850Eff` | Imputed 850 hPa temperature (`°C`) |
| `23` | `temp700Eff` | Imputed 700 hPa temperature (`°C`) — DGZ, graupel, thundersnow gate |
| `24` | `temp500Eff` | Imputed 500 hPa temperature (`°C`) — mid-level cold core / glaciation |
| `25` | `verticalVelocity700Eff` | Imputed 700 hPa vertical velocity (`m/s`, `+` = ascent in DGZ) |
| `26` | `freezingLevelEff` | Imputed `0°C` freezing level (`m MSL`) |
| `27` | `snowLineEff` | Imputed Bourgouin snow line (`m MSL`) |
| `28` | `meltingEnergyJkg` | Bourgouin positive melting energy `A^+` (`J/kg`) |
| `29` | `deltaTSst850` | `marmaraSstEff - temp850Eff` (`°C`) — DEK air-sea instability |
| `30` | `dualSeaFetchKm` | 2D ray-cast Marmara + `0.55×` West Black Sea fetch (`km`) |
| `31` | `dekActiveFlag` | Binary flag (`0` or `1`) for active Marmara/Black Sea DEK |
| `32` | `adaptiveZrMultiplier` | Online 24h radar `learnedZrMultiplier` (`neutral = 1.0`) |
| `33` | `etaProximityScore` | Approaching-cell temporal proximity in `[0..1]` |
| `34..39` | `subBasinOneHot[0..5]` | 6 one-hot flags ordered by `BURSA_SUB_BASIN_ORDER` |

---

## 2. 7 Independent PyTorch Phenomenon Heads & Google Colab Pipeline (`M2`)

### 2.1 Individual Per-Phenomenon Architecture `[ENGINEERING-THRESHOLD]`
Per `ORIGINAL_REQUEST.md` (`R2`) and `SPEC.md` (`§1.5, §5 M2`), each of the **7 target phenomena** is modeled by its own dedicated neural classifier head rather than a collapsed multi-class softmax (since phenomena physically co-occur, e.g., `snow + blizzard`, `graupel + thunderstorm_lightning`, `extreme_rainfall + flash_extreme_rainfall + thunderstorm_lightning`):
1. `snow`
2. `graupel`
3. `heavy_large_flake_snow`
4. `blizzard`
5. `extreme_rainfall`
6. `flash_extreme_rainfall`
7. `thunderstorm_lightning`

Each head $k \in \{1..7\}$ maps the standardized vector $\tilde{\mathbf{x}} \in \mathbb{R}^{40}$ to a raw logit $z_k$:
$$z_k = \mathbf{w}_{\text{skip},k}^\top \tilde{\mathbf{x}} + b_{\text{skip},k} + \text{MLP}_k(\text{LayerNorm}(\tilde{\mathbf{x}}))$$
where $\text{MLP}_k$ uses `Linear -> LayerNorm -> SiLU -> Linear` residual blocks, followed by **Platt temperature scaling** learned on a held-out validation split:
$$p_k = \sigma\left(\frac{z_k + \beta_k}{\tau_k}\right), \qquad \tau_k > 0$$

### 2.2 Physics-Constrained Synthetic Corpus & Colab Dependencies `[ENGINEERING-THRESHOLD]`
- **Runtime Lock (`SPEC.md` §1.7):** `ml/bursa-brain/train_bursa_brain.py` and `ml/bursa-brain/bursa_brain_colab.ipynb` use **strictly `torch`, `numpy`, `scipy`, and Python stdlib** (`scikit-learn` is NOT installed locally), ensuring identical local and Google Colab execution.
- **Physics-Constrained Corpus Generation:** Sampled over the 22 Bursa points (`BURSA_CRYOSPHERE_22_POINTS`) anchored to the verified 1991–2020 monthly normals (`BURSA_DISTRICT_PROFILES`), applying physical coupling from Volumes 01–03 (e.g., Stull $T_w$, Bourgouin `ME`, DEK fetch/Lodos Foehn/Cold-Wedge sign, Z-R/Z-S relations, Takahashi-Saunders glaciation, Li & Pomeroy wind thresholds, plus realistic label noise/boundary cases and null-dropout augmentation matching inference).
- **Honest Verification Reporting:** `--verify` outputs per-phenomenon ROC-AUC, Brier Score, and Expected Calibration Error (ECE) explicitly labeled as **physics-constrained synthetic benchmark metrics**.

---

## 3. 24-Hour Live Adaptive Radar Engine (`M3`)

### 3.1 RainViewer Scheme 2 Decoding & Dynamic 2×2 Zoom-7 Quads `[REPO-VERIFIED]`
- **Tile Geometry (`lib/bursa-radar-2d.ts:109-131`):** RainViewer native max zoom `7`, HD `512 × 512` tiles (`~466 m/px`), stitched into a **`1024 × 1024` dBZ grid**:
  - `NORTHERLY_DEK` (`windFromDeg >= 270 || windFromDeg <= 90`): `tx ∈ {73, 74}, ty ∈ {47, 48}` (captures Marmara + West Black Sea upwind approach).
  - `SOUTHERLY_LODOS` (`90 < windFromDeg < 270`): `tx ∈ {73, 74}, ty ∈ {48, 49}` (captures Aegean / Southern Marmara / Susurluk Lodos approach).
  - Provides **~295–330 km upwind tracking margin** (`3h` advection at `45–50 km/h`).
- **Color Decoding (`lib/radar-palette.ts`):** `RGB555` 32,768-entry LUT mapping Scheme 2 Universal Blue RGBA (`10.0..65.0 dBZ`) while rejecting grayscale error banners (`isGrayscaleErrorTile`) and isolated single-pixel decoding speckles (`>= 40 dBZ` with 0 neighbors `>= 10 dBZ`).

### 3.2 Immediate System Entry, Upwind Projection & 24h Rolling State `[ENGINEERING-THRESHOLD]`
1. **Immediate Entry Detection (`SPEC.md` §5 M3):**
   - Triggers immediately on frame 1 when `currGrid` detects **either**:
     - Active core inside Bursa (`39.55°N..40.75°N, 27.95°E..29.95°E`): `>= 18 dBZ` over `>= 6` clustered pixels; **OR**
     - Upwind approach in full 2×2 stitched grid: `>= 24 dBZ` over `>= 4` pixels whose semi-Lagrangian optical-flow trajectory (`runSemiLagrangianRadarNowcast`) projects onto any of the 22 Bursa points with `etaMinutes !== null && etaMinutes <= 120`.
2. **Regime Classification (`BursaAdaptiveRadarSystemState["regime"]`):**
   - `"CONVECTIVE"` | `"CRYOSPHERE_DEK"` | `"STRATIFORM_FRONTAL"` | `"MIXED_TRANSITION"`.
3. **Online Adaptive Parameter Updates (24-Hour Sliding Window):**
   - **Online RLS / Bayesian Gain Calibration:** Compares radar-implied Z-R / Z-S rate (`dbzToRainRateMmHr` / `calibrateBursaCryoRadarRateMmHr`) against concurrent MGM 10-min / 1-hr surface gauges (`liveGaugeRainMmHr`) and microgrid consensus, updating:
     - `learnedZrMultiplier` bounded **`[0.55, 1.85]`** (captures convective vs warm-rain tropical Z-R shifts),
     - `learnedZsMultiplier` bounded **`[0.75, 1.65]`** (captures dry-dendrite vs wet-aggregate bright-band bias),
     - `emaGrowthDbzPerMin` (exponential moving average of Lagrangian cell intensification),
     - `pointAdaptiveBias` per district/point (`emaRatio`, `sampleCount`, `lastDbz`).
   - **Window & Reset Policy:** Maintains `recentSystems24h` pruned strictly to `24 * 3600_000 ms`; clears `activeSystem` after **`> 90 min`** of dry radar.
   - **Isolated Persistence:** Stored in `<dataDir>/bursa-tr16/radar-adaptive-24h.json` and Cloud KV `atmos:v5:radar24:bursa-tr16` (with 3h bounded-TTL `thermoBaseline22` for `/api/radar?province=TR-16` cold starts). Never touches `.data/bursa-tr16/ledger.json` or `cryo-ledger.json`.

---

## 4. Confidence Formulation, Physics Gating & Threshold Symbol Emission (`M3` + `M4`)

### 4.1 Exact Confidence Equations `[ENGINEERING-THRESHOLD]`
1. **Online Radar Learning Confidence (`lib/bursa-radar-adaptive.ts`):**
   $$\text{sampleScore} = 1 - \exp\left(-\frac{\text{sampleCount}}{3.0}\right), \qquad \text{intensityCoherence} = \text{clamp}\left(\frac{\text{peakSectorDbz} - 18}{28}, 0, 1\right)$$
   $$\text{learningConfidence} = \text{clamp}\left(0.42 + 0.42 \cdot \text{sampleScore} + 0.14 \cdot \text{intensityCoherence},\ 0.42,\ 0.98\right)$$
   - Frame 1 strong `>= 46 dBZ` storm → `0.679` (no cold-start deadlock); weak `20 dBZ` echo → `0.549` until confirming frames arrive.
2. **Combined Per-Phenomenon Confidence (`lib/bursa-brain-engine.ts`):**
   $$\text{modelSignalStrength} = \text{clamp}(|p_k - 0.5| \times 2,\ 0,\ 1), \qquad \text{physicsSupport} = \begin{cases} 0.85 & \text{if } \text{physicsGatePassed}_k \\ 0.20 & \text{otherwise} \end{cases}$$
   $$\text{confidence}_k = \text{clamp}\left(0.45 \cdot \text{adaptiveConfidence} + 0.35 \cdot \text{physicsSupport} + 0.20 \cdot \text{modelSignalStrength},\ 0,\ 0.99\right)$$

### 4.2 Per-Phenomenon Mandatory Physics Gates & Firing Thresholds (`SPEC.md` §4.2) `[ENGINEERING-THRESHOLD]`

| Phenomenon (`BursaPhenomenonId`) | Mandatory Physics Gate (`physicsGatePassed`) | Decision Threshold (`thresholdCrossed`) |
|---|---|---|
| `snow` | `wetBulbC <= 1.2` AND `meltingEnergyJkg <= 12.5` AND (`precipMmHr >= 0.15` OR `radarDbz >= 16`) | `probability >= 0.58` AND `confidence >= 0.55` |
| `graupel` | `wetBulbC <= 2.2` AND (`capeJkg >= 45` OR `radarDbz >= 30` OR `verticalVelocity700Eff >= 0.12`) AND `temp700Eff <= -7.0` | `probability >= 0.56` AND `confidence >= 0.55` |
| `heavy_large_flake_snow` | `wetBulbC ∈ [-1.2, +1.1]` AND `meltingEnergyJkg <= 10.5` AND (`precipMmHr >= 2.0` OR `snowfallCmHr >= 2.0` OR `radarDbz >= 26`) | `probability >= 0.60` AND `confidence >= 0.58` |
| `blizzard` | `wetBulbC <= 0.6` AND (`windSpeedKmh >= 34` OR `windGustKmh >= 52`) AND (`snowfallCmHr >= 0.8` OR `precipMmHr >= 1.0` OR `radarDbz >= 22`) | `probability >= 0.62` AND `confidence >= 0.58` |
| `extreme_rainfall` | `wetBulbC > 1.2` AND (`precipMmHr >= 10.0` OR `precip3hAccumMm >= 22.0` OR `radarDbz >= 41`) | `probability >= 0.60` AND `confidence >= 0.58` |
| `flash_extreme_rainfall` | `wetBulbC > 1.5` AND (`precipMmHr >= 18.0` OR `radarDbz >= 46` OR (`radarDbz >= 42` AND `radarGrowthDbzPerMin >= 0.08`)) AND (`capeJkg >= 250` OR `kIndex >= 26`) | `probability >= 0.64` AND `confidence >= 0.60` |
| `thunderstorm_lightning` | (`lpiJkg >= 0.25` OR `capeJkg >= 180` OR `radarDbz >= 38` OR (`dekActive` AND `temp700Eff <= -12.0` AND `radarDbz >= 29`)) AND (`temp700Eff <= -6.0` OR `temp500Eff <= -16.0`) | `probability >= 0.58` AND `confidence >= 0.55` |

- **Hard Dry / Clear Suppression Invariant:** If `precipMmHr < 0.05` AND `radarDbz < 12` AND `etaMinutes === null`, ALL 7 phenomena MUST return `thresholdCrossed = false` and `warningTier = "none"`.
- **Unified ETA Semantics:** `etaMinutes === 0` (`status: "active"`), `etaMinutes > 0` up to `180` (`status: "approaching"`), `etaMinutes === null` (neither active nor approaching).

---

## 5. Architectural Integrity, Client Isolation & Immutability Locks

1. **11 SHA-256 Frozen Files:** `lib/bursa-mesh.ts`, `lib/bursa-trained-emos.ts`, `lib/topographic-cressman.ts`, `lib/vertical-physics.ts`, `lib/emos-precip-fusion.ts`, `lib/precip-engine.ts`, `lib/radar-nowcast.ts`, `scripts/benchmark-bursa-365d.mjs`, `reports/bursa-365d-benchmark.json`, `tests/bursa-mesh-cressman.test.ts`, `tests/atmos-v5-zero-drift.test.ts` — verified via `node scripts/verify-bursa-immutability.mjs` -> `[SHA256-OK]`.
2. **`RED-05` Client Bundle Isolation (`M4`):** `lib/bursa-radar-warning-ui.ts` and `components/LiveRadarMap.tsx` use strictly `import type` from `lib/weather-types.ts`, with zero runtime imports of `lib/bursa-brain-engine.ts`, `lib/bursa-brain-weights.json`, `lib/bursa-radar-adaptive.ts`, `lib/bursa-radar-adaptive-store.ts`, or any `node:*` built-in.
3. **`TR-16` Zero Cross-Province Leakage:** `bursaBrainWarnings` and `bursaWarnings` execute and render strictly for `TR-16`. Non-Bursa queries (`TR-34`, `TR-06`, `TR-38`, `GLOBAL`) receive `undefined` and render zero Bursa markers; `cryosphere.version === "6.3"` in `lib/weather.ts` remains preserved.
4. **Live Radar Map Layout Lock (`M4`):** `components/LiveRadarMap.tsx` preserves the exact HUD wrapper class `"inset-x-3 top-3 z-20 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"`, `{ passive: false }`, `180_000`, and `computeRadarTileLayout`.
