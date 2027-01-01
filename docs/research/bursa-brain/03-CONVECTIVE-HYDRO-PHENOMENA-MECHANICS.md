# Volume 03 — Convective & Hydrological Phenomena Mechanics & Storm System Structures

This volume documents the formation mechanics, vertical thermodynamics, radar signatures, and Bursa-specific topographic modulation for the **3 convective/hydrological target phenomena individually** (`extreme_rainfall`, `flash_extreme_rainfall`, `thunderstorm_lightning`), followed by a complete **Storm System Structures Taxonomy**.

---

## 1. Phenomenon 5: Extreme Rainfall (`extreme_rainfall` — Şiddetli Yağış)

### 1.1 Ingredients-Based Mechanics (`Doswell et al. 1996`) `[LITERATURE]`
Total accumulated rainfall $R$ at a catchment or point is governed by:
$$R = \overline{E \cdot I} \cdot D$$
where:
- **$I$ (Instantaneous Rainfall Rate):** Proportional to vertical moisture flux $w \cdot q$ (updraft velocity $w$ × low-level specific humidity $q$, or Integrated Vapor Transport `IVT` / `PWAT`).
- **$E$ (Precipitation Efficiency):** Ratio of surface rainfall mass to incoming water vapor flux (maximized when environmental vertical wind shear is moderate-to-low relative to deep moisture, RH in the sub-cloud layer is high so evaporative losses are small, and warm-rain depth is large).
- **$D$ (Duration):** Residence time of the precipitating system over Bursa (prolonged by slow frontal translation, quasi-stationary coastal/orographic convergence, or back-building cells).

### 1.2 Warm-Rain Collision-Coalescence vs. Orographic Seeder-Feeder `[LITERATURE]` + `[REPO-VERIFIED]`
1. **Warm-Rain Collision-Coalescence:** When the freezing level (`0°C` isotherm) is high (`>= 2500–3500 m`) and cloud depth below `0°C` is thick and humid (e.g., autumn/spring Mediterranean cyclones and Lodos warm-sector plumes), droplets grow rapidly by gravitational collision-coalescence without needing deep glaciation, producing high rain rates at moderate reflectivity (`41–48 dBZ`).
2. **Orographic Windward Enhancement over Uludağ & Samanlı Ridges (`lib/provinces/bursa-district-engine.ts:3148-3167`):**
   - Under moist southerly Lodos (`150°–250°`), **Orhaneli (522 m), Keles (1063 m), Büyükorhan (810 m), Harmancık (700 m)** sit on the windward southern flank (`lodosFoehnSign = -1`). Forced mechanical ascent yields **`UPSLOPE_OROGRAPHIC` (`1.12–1.45×`)** precipitation enhancement.
   - Under moist northerly Poyraz/Karayel (`315°–65°`), **Çekirge (550 m) and Uludağ north slopes** experience `POYRAZ_UPSLOPE_ENHANCEMENT` (`1.06–1.24×`) and **seeder-feeder** scavenging (`1.0–1.42×`), where synoptic mid-level clouds ("seeder") drop hydrometeors through dense orographic stratus ("feeder") hugging Uludağ's flank.

### 1.3 Z–R Relations, MGM Warning Tiers & `SPEC.md` Thresholds `[LITERATURE]` + `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]`
- **Radar $Z$–$R$ Conversion (`lib/radar-palette.ts:177-184`):** `[LITERATURE]` + `[REPO-VERIFIED]`
  - Stratiform ($< 38\text{ dBZ}$): $Z = 200 \, R^{1.6}$ (`Marshall & Palmer 1948`) $\Rightarrow 41\text{ dBZ} \approx 13.3\text{ mm h}^{-1}$ (or $17.1\text{ mm h}^{-1}$ in convective).
  - Convective ($\ge 38\text{ dBZ}$): $Z = 300 \, R^{1.4}$ (`Fulton et al. 1998`, capped at `85 mm/h` in `radar-palette.ts`).
- **MGM 24-Hour Operational Scale (`lib/precip-intensity.ts:370-401`):** `[REPO-VERIFIED]`
  - `< 5 mm` Hafif · `5–20 mm` Orta Şiddette · `20–50 mm` **Kuvvetli** (`heavy`) · `50–75 mm` **Çok Kuvvetli** (`very_heavy`) · `75–100 mm` **Şiddetli** (`violent`) · `>= 100 mm` **Aşırı Şiddetli** (`extreme`).
- **Hourly Intensity Tiers (`lib/precip-intensity.ts:319-367`):** `>= 7.5 mm/h` Kuvvetli, `>= 15.0 mm/h` Şiddetli (`violent`), `>= 30.0 mm/h` Aşırı Şiddetli (`extreme`).
- **`SPEC.md` §4.2 Physics Gate `[ENGINEERING-THRESHOLD]`:** `wetBulbC > 1.2` AND (`precipMmHr >= 10.0` OR `precip3hAccumMm >= 22.0` OR `radarDbz >= 41`); trigger `probability >= 0.60` AND `confidence >= 0.58`.

---

## 2. Phenomenon 6: Flash Extreme Rainfall / Convective Burst (`flash_extreme_rainfall` — Ani Ekstrem Sağanak)

### 2.1 Microphysical & Mesoscale Burst Mechanics `[LITERATURE]` + `[REPO-VERIFIED]`
1. **High Precipitation Efficiency & Warm-Cloud Depth:**
   - Convective bursts occur when deep, moist instability (`CAPE >= 250–1000+ J/kg`, `K-Index >= 26–35`, weak `CIN`) combines with weak-to-moderate mid-level dry intrusion or high tropical-like moisture (`LCL < 1000 m`), yielding rapid condensation and minimal sub-cloud evaporation.
2. **Slow Cell Motion, Back-Building & Echo-Training (`Doswell et al. 1996`):** `[LITERATURE]`
   - Cell motion vector $\vec{V}_{\text{cell}}$ is balanced by upstream **outflow-boundary / topographic propagation** $\vec{V}_{\text{prop}}$ ($\vec{V}_{\text{system}} = \vec{V}_{\text{cell}} + \vec{V}_{\text{prop}} \approx 0$), causing successive convective cores to regenerate upwind (e.g., over Uluabat/Karacabey or Gemlik Gulf) and pass repeatedly over the exact same urban corridor ("echo training").
3. **Wet Microburst / Precipitation Loading & DCAPE (`lib/thermo-cape.ts:457, 1658`, `lib/storm-engine.ts:279-280`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   - Heavy hydrometeor mass loading in the updraft core collapses rapidly once updraft buoyancy weakens or mid-level entrainment chills the core (`DCAPE`), accelerating downward (`downburst`) and dumping extreme instantaneous rain rates (`>= 18–50+ mm/h`) over minutes.
4. **Rapid Lagrangian Echo Growth (`dDbz/dt`, `lib/radar-nowcast.ts:626-641`):** `[REPO-VERIFIED]`
   - Explosive convective intensification manifests on 5–10 min radar frames as positive Lagrangian growth along the motion vector (`radarGrowthDbzPerMin >= 0.08 dBZ/min`, bounded `[-0.18, +0.14]` in `radar-nowcast.ts:639` after `0.45` smoothing).
   - Rosenfeld / convective $Z$–$R$ regimes (`Z = 300 R^1.4` or tropical/maritime `Z = 250 R^1.2`) reflect high concentrations of large raindrops (`46–58 dBZ`).

### 2.2 Bursa Urban & Steep-Catchment Flash Response `[REPO-VERIFIED]`
- **Steep Piedmont Alluvial Fans (Osmangazi – Yıldırım – Kestel – Çekirge):**
  - Short, high-gradient mountain streams descending Uludağ's north flank (**Gökdere**, **Cilimboz**, **Setbaşı**, **Değirmendere**, **Deliçay**) have sub-hour hydrological concentration times; a `>= 18 mm/h` burst on Çekirge (`550 m`) or Uludağ slopes funnels directly into dense urban districts (`uhiFactor 0.80–0.92`, impervious surfaces).
- **Nilüfer & İnegöl Plain Convergence:**
  - Warm-season sea-breeze convergence (`MARMARA_SEA_BREEZE`) colliding with Uludağ's thermal slope upslope triggers stationary afternoon convective bursts over Nilüfer, Osmangazi, and İnegöl.
- **`SPEC.md` §4.2 Physics Gate `[ENGINEERING-THRESHOLD]`:** `wetBulbC > 1.5` AND (`precipMmHr >= 18.0` OR `radarDbz >= 46` OR (`radarDbz >= 42` AND `radarGrowthDbzPerMin >= 0.08`)) AND (`capeJkg >= 250` OR `kIndex >= 26`); trigger `probability >= 0.64` AND `confidence >= 0.60`.

---

## 3. Phenomenon 7: Thunderstorm & Lightning (`thunderstorm_lightning` — Oraj ve Şimşek/Yıldırım)

### 3.1 Non-Inductive Electrification Mechanics (`Takahashi 1978`, `Saunders et al. 1991`) `[LITERATURE]`
1. **Mixed-Phase Charging Zone (`-10°C` to `-20°C`):**
   - Lightning requires **three simultaneous microphysical ingredients** inside the `-10°C` to `-20°C` (extended `-8°C` to `-24°C`) layer:
     1. **Graupel pellets** (large, riming, fast-falling ice particles),
     2. **Vapor-grown ice crystals / snow** (small, slow-falling particles), and
     3. **Supercooled Liquid Water Content (SLWC)** sustained by an updraft.
   - Rebounding collisions between riming graupel and ice crystals transfer charge (**non-inductive charge separation**). Sign reversal depends on temperature and effective SLWC (`Saunders et al. 1991`): typically below the reversal temperature (`~ -10°C..-15°C`), graupel charges negatively and ice crystals charge positively.
   - Differential sedimentation separates positive upper cloud-anvil charge from negative mid-level charge, creating breakdown electric fields (`~100–400 kV/m` inside cloud).
2. **Cold-Top Glaciation Gate (`lib/snow-and-lightning-engine.ts:3284-3297`):** `[REPO-VERIFIED]`
   - Warm-top clouds with `coldestCloudTempC >= -4.5°C` lack ice-graupel collisions and CANNOT generate lightning regardless of shallow rain rate (`glaciationScale = smoothstep(-5.5, -10.5, coldestCloudTempC)`).

### 3.2 Lightning Potential Index (`Yair et al. 2010`) & Thermodynamic Indices `[LITERATURE]` + `[REPO-VERIFIED]`
1. **LPI (`Yair et al. 2010`):** `[LITERATURE]`
   - Integrates vertical updraft kinetic energy $w^2$ weighted by the co-existence of supercooled liquid water and mixed-phase ice/graupel mass mixing ratios across `0°C` to `-20°C` (`J kg⁻¹`, ingested from DWD ICON or synthesized from `rawProb`, `CAPE`, and `precipMmHr` in `lib/snow-and-lightning-engine.ts:3395-3405`).
2. **Core Sounding Indices (`lib/thermo-cape.ts:1275-1659`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   - **SBCAPE / MLCAPE / MUCAPE:** Integrated positive buoyancy from LFC to EL (`J kg⁻¹`, invariant `MUCAPE >= max(SBCAPE, MLCAPE)`).
   - **CIN:** Convective inhibition below LFC (`CIN < -120..-140 J/kg` suppresses unforced initiation unless active storm/forcing breaks the cap, `lib/storm-engine.ts:230-231`).
   - **Lifted Index (`LI = T_500,env - T_500,parcel`):** `< 0` unstable, `< -4` high, `< -6` extreme.
   - **K-Index (`(T_850 - T_500) + Td_850 - (T_700 - Td_700)`):** Moisture-weighted convective/heavy-rain index (`>= 26` active, `> 30` high, `> 35` severe; high-altitude `K_mod` used when $P_{\text{sfc}} < 860\text{ hPa}$).
   - **0–6 km Bulk Wind Shear (`kt`):** Organizes updraft-downdraft separation (`>= 32–35 kt` supports organized multicells/supercells).
   - **Bunkers SRH (`0–1 km`, `0–3 km`), SCP (`(MUCAPE/1000)*(SRH03/50)*shearTerm*cinTerm`), STP:** Quantify mesocyclone and supercell rotation potential.

### 3.3 Warm-Season Thunderstorms vs. Cold-Season DEK/Orographic Thundersnow `[REPO-VERIFIED]`
- **Warm-Season Convective Storms (`T_2m > 3.5°C`):**
  - Polar convective radar threshold **`>= 36–38 dBZ`** (`minConvectiveDbz = 36` in `snow-and-lightning-engine.ts:3484`, `>= 38 dBZ` in `SPEC.md` §4.2).
  - CG fraction `16%–44%` (intracloud flashes dominate in high-flash-rate summer storms).
- **Cold-Season Thundersnow (`isThundersnow`, `lib/snow-and-lightning-engine.ts:3298-3440, 3478-3484`):**
  - Occurs during intense **Marmara + West Black Sea DEK** ($\Delta T_{\text{SST}-850} \ge 12.5\text{–}18^\circ\text{C}$) or steep mid-level lapse rates (`>= 6.6–7.4 °C/km`) / strong orographic lift over Uludağ when $T_{700} \le -12.0^\circ\text{C}$ and convective snow bands reach **`>= 29 dBZ`** (`minConvectiveDbz = 29`).
  - Shallower charge dipole lowers cloud-to-ground ratio: **CG fraction rises to `36%–58%`** (`clamp(48 - Tw*3, 36, 58)`), creating elevated lightning strike hazard on exposed Uludağ slopes/lifts despite lower flash rate (`<= 3.8 flashes/min`).
- **3-Ring Proximity Reconciliation (`0–15 km`, `15–40 km`, `40–100 km`, `lib/snow-and-lightning-engine.ts:3635-3869`):**
  - Combines live Doppler polar cells (`scanPolarConvectiveCells`) and METAR `TS` flags (`LTBR`, `LTBG`, `LTFJ`) with `SPEC.md` §4.2 gate: (`lpiJkg >= 0.25` OR `capeJkg >= 180` OR `radarDbz >= 38` OR (`dekActive` AND `temp700Eff <= -12.0` AND `radarDbz >= 29`)) AND (`temp700Eff <= -6.0` OR `temp500Eff <= -16.0`); trigger `probability >= 0.58` AND `confidence >= 0.55`.

---

## 4. Storm System Structures Taxonomy (Bursa & Marmara)

Each convective or organized precipitation system entering the 2×2 Zoom-7 Bursa radar domain exhibits distinct kinematics, reflectivity morphology, and hazard profiles `[LITERATURE]` + `[REPO-VERIFIED]`:

| Structure Type | Driving Dynamics & Shear | Radar Morphology & Kinematics | Dominant Bursa Target Phenomena |
|---|---|---|---|
| **1. Single-Cell Pulse** | Moderate/high CAPE, weak `0–6 km` shear (`< 20 kt`). | Isolated compact core (`5–15 km`), rapid growth (`dDbz/dt > 0`) followed by collapse (`30–60 min` lifecycle) as rain-cooled downdraft chokes updraft. | Localized `flash_extreme_rainfall`, brief wet microbursts (`DCAPE`), `thunderstorm_lightning` over summer Ova/Uludağ foothills. |
| **2. Multicell Cluster & Back-Building / Echo-Training** | Moderate CAPE + moderate shear (`20–35 kt`); new cells initiate along gust front or topographic convergence. | Clusters of cells at varying lifecycle stages; quasi-stationary if propagation balances steering wind. | `extreme_rainfall` (3h/24h totals), `flash_extreme_rainfall` (echo-training over Gökdere/Nilüfer/İnegöl), sustained `thunderstorm_lightning`. |
| **3. Supercell** | High CAPE + strong `0–6 km` shear (`>= 35–40 kt`) + curved hodograph (`SRH_03 >= 150 m²/s²`, `SCP >= 1.0`). | Persistent rotating updraft (mesocyclone), hook/bounded weak echo region (`>= 50–60+ dBZ`), deviant right-mover propagation (`Bunkers`). | Severe `thunderstorm_lightning`, `flash_extreme_rainfall`, large hail (`sigSevere >= 25,000`), severe wind gusts across western Marmara/Karacabey/Ova. |
| **4. QLCS / Squall Line** | Strong synoptic cold front + linear forcing + strong `0–3 km` shear perpendicular to line. | Linear convective band (`50–250+ km` length, `>= 45–55 dBZ` leading line + trailing stratiform `20–35 dBZ` shield), fast advection (`45–75 km/h`). | Fast-moving `thunderstorm_lightning`, damaging gust fronts (`windGustsKmh >= 72`), `extreme_rainfall` and intense cold-front `graupel` / `snow` transitions. |
| **5. Sea-Effect Convective Bands (DEK)** | Arctic/polar air over warm Marmara & West Black Sea ($\Delta T \ge 12.5\text{–}16^\circ\text{C}$), shallow-to-moderate capping inversion (`1.4–2.5+ km`), low directional shear (`<= 30°`). | **Wind-parallel streets** (multi-band) or **single shore-parallel convergence band** (`26–42 dBZ`) streaming SE/SSW from Karacabey–Mudanya–Gemlik into Uludağ. | `snow` (high-SLR dendrites), `graupel` (rimed cores `>= 30 dBZ`), `heavy_large_flake_snow` at coastal `0°C` boundary, cold-season `thundersnow` (`>= 29 dBZ`, `T700 <= -12°C`). |
| **6. Orographic Seeder-Feeder & Stationary Convergence Bands** | Strong cross-barrier flow (`Fr >= 0.42`) or coastal/gulf topographic convergence (Gemlik/Mudanya/Uludağ north flank). | Anchored quasi-stationary reflectivity ribbons (`22–42 dBZ`) renewing continuously over windward slopes (`Orhaneli–Keles` on Lodos; `Çekirge–Uludağ` on Poyraz). | Multi-hour `extreme_rainfall` (`1.12–1.45×` windward boost), `heavy_large_flake_snow` isothermal lock (`0°C`), and `blizzard` on Uludağ/Domaniç/Mezitler passes. |
