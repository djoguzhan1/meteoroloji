# Volume 02 — Cryosphere Phenomena Formation Mechanics (Snow, Graupel, Heavy Large-Flake Snow & Blizzard)

This volume documents the exact thermodynamic, microphysical, radar-polarimetric/reflectivity, surface energy-balance, and Bursa-specific topographic mechanics for each of the **4 cryospheric target phenomena individually** (`snow`, `graupel`, `heavy_large_flake_snow`, `blizzard`).

---

## 1. Shared Column Thermodynamics & Phase-Transition Foundation

Every frozen hydrometeor phenomenon in Bursa is governed by a common vertical thermodynamic framework `[LITERATURE]` + `[REPO-VERIFIED]`:

1. **Saturation Vapor Pressure (`Bolton 1980, Eq. 10`, `lib/thermo-cape.ts:46-49`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   $$e_s(T) = 6.112 \exp\left(\frac{17.67 \, T}{T + 243.5}\right) \quad [\text{hPa}], \quad T \in [-30^\circ\text{C}, +35^\circ\text{C}]$$
   Ice saturation vapor pressure (`lib/snow-and-lightning-engine.ts:805`):
   $$e_{s,\text{ice}}(T) = 6.1115 \exp\left(\frac{22.452 \, T}{T + 272.55}\right) \quad [\text{hPa}]$$

2. **Wet-Bulb Temperature (`Stull 2011, Eq. 1`, `lib/thermo-cape.ts:76-86`, `lib/bursa-cryosphere-tomography.ts:203-212`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   $$T_w = T \arctan\left(0.151977\sqrt{RH + 8.313659}\right) + \arctan(T + RH) - \arctan(RH - 1.676331) + 0.00391838 \, RH^{3/2} \arctan(0.023101 \, RH) - 4.686035$$
   clamped to $T_w \le T$. Determines evaporative cooling capacity as hydrometeors fall into sub-saturated boundary layers (crucial during dry Poyraz/continental inflow into Bursa Ova).

3. **Subterranean Isobar Purge (`lib/snow-and-lightning-engine.ts:108-143`):** `[REPO-VERIFIED]`
   - For high-elevation Bursa stations (Keles `1063 m`, Domaniç `1500 m`, Sarıalan `1620 m`, Uludağ `1850–1877 m`), standard `1000 / 925 / 850 hPa` pressure levels are subterranean Shuell extrapolations.
   - Levels with $z < z_{\text{sfc}} - 20\text{ m}$ or $P > P_{\text{sfc,std}} + 3\text{ hPa}$ (where $P_{\text{sfc,std}} = 1013.25 (1 - z/44330)^{5.255}$) are strictly purged before computing column melting energy or lapse rates.

4. **Bourgouin (2000) Positive Melting Energy & Refreezing Discriminant (`lib/snow-and-lightning-engine.ts:511-608`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   - Hydrostatic melting integral over positive wet-bulb layers ($T_w > 0^\circ\text{C}$):
     $$A^+ = \frac{g_0}{273.15} \int_{T_w > 0} T_w(z) \, dz \approx 0.03590 \sum_i \overline{T_{w,i}} \, \Delta z_i \quad [\text{J kg}^{-1}]$$
   - Analytical quadratic snow-line height $z_{\text{snow}}$ solves $A^+(z_{\text{snow}}) = 13.2\text{ J kg}^{-1}$ (plus diabatic credit).
   - **Phase Regimes:**
     - **Snow:** $A^+_{\text{net}} \le 5.6\text{ J kg}^{-1}$ and $T_{w,\text{sfc}} \le 1.25^\circ\text{C}$.
     - **Sleet / Ice Pellets:** $A^+_{\text{net}} > 13.2\text{ J kg}^{-1}$ with deep sub-freezing wedge $A^- \le -(46 + 0.66 A^+_{\text{net}})$, OR marginal warm-layer $A^+_{\text{net}} \in (5.6, 13.8]\text{ J kg}^{-1}$ and $T_{w,\text{sfc}} \le 1.75^\circ\text{C}$.
     - **Freezing Rain (FZRA):** $A^+_{\text{net}} > 13.2\text{ J kg}^{-1}$ and $-14 \ge A^- > -(46 + 0.66 A^+_{\text{net}})$ with $T_{w,\text{sfc}} \le 0.1^\circ\text{C}$.
   - Strict ordering invariant: $0 \le z_{\text{snow}} \le z_{T_w=0} \le z_{T=0}$.

5. **Unified Closed-Form $L_v + L_f$ Diabatic $0^\circ\text{C}$ Collapse (`solveUnifiedDiabaticCollapse`, `lib/bursa-cryosphere-physics.ts:517-606`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   - **Ice-Nucleation Gate:** Diabatic melting collapse cannot occur in warm rain lacking ice aloft; gated strictly by $T_{700} \le -8.0^\circ\text{C}$ OR $T_{850} \le -1.5^\circ\text{C}$ OR $T_{w,\text{sfc}} \le 1.2^\circ\text{C}$.
   - With latent heat of fusion $L_f = 334{,}000\text{ J kg}^{-1}$ and vaporization $L_v = 2{,}500{,}000\text{ J kg}^{-1}$ ($L_v / L_f \approx 7.485$), evaporative mass fraction $f_{\text{evap}} = \text{clamp}((T - T_d)\cdot 0.028, 0, 0.18)$:
     $$L_{\text{eff}} = L_f + f_{\text{evap}} L_v, \qquad \Delta T_{\text{diab}} = \frac{P_{\text{mm}} \cdot L_{\text{eff}}}{\rho_{\text{air}} \, c_p \, H_{\text{layer}}} \cdot w_{\text{nose}}$$
     where $H_{\text{layer}} \in [320, 950]\text{ m}$ and $w_{\text{nose}}$ damps collapse when an elevated warm nose exceeds $+1.5^\circ\text{C}$.
   - **Rain-to-Snow Flip SWE (`sweFlipMm`):** Cumulative liquid-equivalent precipitation needed to diabatically chill the melting layer to $T_w = 0.35^\circ\text{C}$, converting valley rain over Osmangazi/Nilüfer into snow during heavy frontal bursts.

---

## 2. Phenomenon 1: Snow (`snow` — Kar)

### 2.1 Microphysical Formation Mechanics
1. **Ice Nucleation & Wegener-Bergeron-Findeisen (WBF) Process `[LITERATURE]`:**
   - At sub-zero temperatures ($T < 0^\circ\text{C}$), heterogeneous ice nuclei activate strongly below $-8^\circ\text{C}$ to $-12^\circ\text{C}$. Because $e_{s,\text{water}}(T) > e_{s,\text{ice}}(T)$ (peaking around $-12^\circ\text{C}$ to $-15^\circ\text{C}$), supercooled liquid cloud droplets evaporate while ice crystals grow rapidly by vapor deposition.
2. **Dendritic Growth Zone (DGZ: $-12^\circ\text{C}$ to $-18^\circ\text{C}$) `[LITERATURE]` + `[REPO-VERIFIED]`:**
   - Vapor depositional growth maximizes branched stellar dendrites (`crystalFallSpeedMs = 0.65 m/s` in `lib/bursa-cryosphere-physics.ts:334`, typical SLR `14:1–22:1` in `lib/bursa-quantum-snow.ts:412`).
   - When synoptic/orographic ascent $w_{700} > 0.02\text{ m s}^{-1}$ intersects the DGZ ($T_{700} \in [-9, -22]^\circ\text{C}$), `dgzAscentFactor` scales up to `1.35×` (`lib/bursa-cryosphere-physics.ts:322-329`).
3. **Kuchera + Cobb-Waldstreicher Dynamic SLR (`computeDynamicSnowLiquidRatio`, `lib/snow-and-lightning-engine.ts:809-931`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   - Base SLR anchored on column maximum temperature $T_{\max,\text{col}}$ (Kuchera piecewise slope around $271.16\text{ K}$), multiplied by DGZ ice-supersaturation bonus (`1.15–1.26×` when $RH_{\text{ice}} \ge 96\%$), damped by surface wet-bulb melting ($T_w > -0.5^\circ\text{C}$) and mechanical wind fragmentation ($U_{10\text{m}} > 26\text{ km h}^{-1}$), bounded `[3.5, 22.0]`.

### 2.2 Dual-Sea DEK (Sea-Effect Snow) & Seeder-Feeder in Bursa `[REPO-VERIFIED]`
- **Thermodynamic Instability Threshold (`lib/snow-and-lightning-engine.ts:1324-1376` & `lib/bursa-cryosphere-physics.ts:380-413`):**
  - Low/Mid elevations (`< 1300 m`): $\Delta T_{\text{SST}-850} = \text{SST}_{\text{Marmara}} - T_{850} \ge 11.5^\circ\text{C}$ (watch), $\ge 13.0^\circ\text{C}$ (moderate), $\ge 16.0^\circ\text{C}$ (heavy, with $T_{2\text{m}} \le 2.5^\circ\text{C}$ and $U \ge 13\text{ km h}^{-1}$). Dual-sea ray-cast solver requires $\Delta T_{\text{Marmara}-850} \ge 12.5^\circ\text{C}$ with `marmaraFetchKm >= 25 km` and/or $\Delta T_{\text{BlackSea}-850} \ge 13.0^\circ\text{C}$ with `westBlackSeaFetchKm >= 60 km`.
  - High elevations (`>= 1300 m`, e.g. Uludağ 1850 m, Domaniç 1500 m): `850 hPa` is near/below terrain, so instability switches to **700 hPa** ($\text{SST} - T_{700} \ge 18.0^\circ\text{C}$ watch, $\ge 19.5^\circ\text{C}$ moderate, $\ge 22.5^\circ\text{C}$ heavy).
- **Capping Inversion & Directional Shear (`lib/bursa-cryosphere-physics.ts:268-379`):**
  - Deeper capping inversion $z_{\text{inv}} \ge 2200\text{ m}$ yields `1.18×` enhancement; shallow lids $< 1400\text{ m}$ choke bands (`0.48×`).
  - Directional wind shear $\Delta\theta_{850-700} \le 30^\circ$ preserves organized cloud streets (`1.0×`); shear $> 65^\circ$ disrupts bands (`0.25×`).
- **Hydrometeor Advection Drift (`x_drift = u_mid * H / v_t`, `lib/bursa-cryosphere-physics.ts:331-348`):**
  - Slow-falling dendrites (`0.65 m/s`) drift `12–45 km` inland from Marmara/Uludağ slopes across Osmangazi, Yıldırım, and Kestel, amplifying north-slope Seeder-Feeder (`1.0–1.42×`).

### 2.3 Radar Signature & Coupled Surface Accumulation `[LITERATURE]` + `[REPO-VERIFIED]`
- **Dry-Snow $Z$–$S$ Calibration (`Sekhon & Srivastava 1970` / `lib/bursa-radar-2d.ts:241-256`):**
  - Standard rain $Z = 200 R^{1.6}$ underestimates dry ice crystal liquid-equivalent rate because ice dielectric factor $|K_{\text{ice}}|^2 \approx 0.197$ vs water $|K_{\text{water}}|^2 \approx 0.93$.
  - When `phase === "snow"` and $T_w \le -0.3^\circ\text{C}$, the repo converts via $Z = 75 S^{2.0}$ (bounded `[0.95, 1.55]×` Marshall-Palmer rate).
- **2-Surface Energy Balance (`lib/snow-and-lightning-engine.ts:1712-1959`):** Distinguishes soil/grass (albedo `0.24 -> 0.52 -> 0.74`, heat capacity `40.3 Wh/(m² K)`) from asphalt/road (albedo `0.12 -> 0.42 -> 0.66`, heat capacity `54.2 Wh/(m² K)` + traffic/ground flux `3.5–4.5 W/m²`).
- **`SPEC.md` §4.2 Physics Gate `[ENGINEERING-THRESHOLD]`:** `wetBulbC <= 1.2` AND `meltingEnergyJkg <= 12.5` AND (`precipMmHr >= 0.15` OR `radarDbz >= 16`); trigger `probability >= 0.58` AND `confidence >= 0.55`.

---

## 3. Phenomenon 2: Graupel (`graupel` — Bulgur Kar / Konvektif Kar Peleti)

### 3.1 Microphysical Formation Mechanics (`[LITERATURE]` + `[REPO-VERIFIED]`)
1. **Riming (Accretion) vs. Vapor Deposition/Aggregation:**
   - Unlike delicate dendritic snowflakes formed via vapor deposition, **graupel** forms when ice crystals or small snow embryos fall through a cloud layer rich in **Supercooled Liquid Water Content (SLWC)** within a convective or forced-orographic updraft (`-5°C` to `-20°C`).
   - Supercooled cloud droplets collide with and freeze instantaneously onto the ice embryo (dry/wet riming), encasing the crystal lattice into opaque, crisp, conical or rounded pellets (`2–5 mm` diameter, bulk density `0.1–0.8 g cm⁻³` `[LITERATURE]`).
2. **Updraft & Instability Drivers in Bursa:**
   - Requires positive buoyancy or strong mechanical lift to sustain SLWC in the mixed-phase zone: shallow winter convection (`CAPE >= 45–110 J/kg`), cold-air advection over warm Marmara/West Black Sea waters (`DEK` bands with $w_{700} \ge 0.12\text{–}0.15\text{ m s}^{-1}$), or steep mid-level lapse rates ($T_{700} \le -7.0^\circ\text{C}$).
   - Verified in `lib/bursa-quantum-snow.ts:388-397` (`capeJkg >= 80 && wetBulbC <= 1.2` or `isDekActive && w700 >= 0.15 && wetBulbC <= 0.5`) and `lib/snow-and-lightning-engine.ts:889-894` (`capeJkg >= 110 || (isDekActive && capeJkg >= 45)`).

### 3.2 Fall Speed, Melting Resistance & Radar Signature
1. **Terminal Fall Velocity & Compact Density `[LITERATURE]` + `[REPO-VERIFIED]`:**
   - Rimed graupel pellets have lower drag-to-mass ratios than dendrites: terminal fall speed **`1.0–3.0 m s⁻¹`** (`[LITERATURE]`), parameterized at `2.05 m/s` in `lib/bursa-cryosphere-physics.ts:339`, yielding compact SLR **`6:1–10:1`** (`lib/bursa-quantum-snow.ts:395`).
2. **Survival Through Marginal Warm Surface Layers:**
   - Because graupel falls 2–4× faster than unrimed dendrites (`2.05 m/s` vs `0.65 m/s`) and has smaller surface-area-to-mass ratio, it spends far less residence time in shallow above-freezing boundary layers and can reach Bursa Ova (`100–230 m`) or Mudanya coast (`15 m`) intact even when $T_w$ reaches **`+1.5°C` to `+2.2°C`** during brisk convective showers.
3. **Radar Signature:**
   - High liquid-equivalent mass flux and compact spherical/conical ice cores produce localized convective reflectivity spikes **`>= 30 dBZ`** (often `32–45 dBZ` in compact `0.5–2 km` DEK/cold-front cores noted in `lib/radar-nowcast.ts:494`).
4. **Bursa Spatial Modulation:**
   - Peaks along **Karacabey Boğazı – Mudanya – Gemlik** during Karayel/Poyraz DEK showers, and along **Orhaneli – Keles – Çekirge – Uludağ** during spring/autumn cold-core troughs (`mart/nisan kar peleti`).
5. **`SPEC.md` §4.2 Physics Gate `[ENGINEERING-THRESHOLD]`:** `wetBulbC <= 2.2` AND (`capeJkg >= 45` OR `radarDbz >= 30` OR `(verticalVelocity700Ms ?? 0) >= 0.12`) AND `temp700Eff <= -7.0`; trigger `probability >= 0.56` AND `confidence >= 0.55`.

---

## 4. Phenomenon 3: Heavy Large-Flake Snow (`heavy_large_flake_snow` — Lapa Lapa Kar)

### 4.1 Microphysical Formation Mechanics (`[LITERATURE]` + `[REPO-VERIFIED]`)
1. **Isothermal / Near-Freezing Melting Boundary (`-1.2°C <= Tw <= +1.1°C`) `[LITERATURE]` + `[REPO-VERIFIED]`:**
   - Large-flake "lapa lapa" snow occurs when snow crystals pass through a shallow near-$0^\circ\text{C}$ layer ($T \approx 0^\circ\text{C}$ to $+1.5^\circ\text{C}$, $T_w \in [-1.2^\circ\text{C}, +1.1^\circ\text{C}]$, $ME \le 10.5\text{ J kg}^{-1}$) that initiates incipient surface melting without complete droplet collapse.
2. **Quasi-Liquid Surface Film & Hydrodynamic Aggregation `[LITERATURE]`:**
   - Above $-2^\circ\text{C}$, ice crystal surfaces develop a thin **quasi-liquid water layer**; right around $-0.5^\circ\text{C}$ to $+1.0^\circ\text{C}$, capillary adhesion increases **sticking efficiency** ($E_{\text{stick}}$) dramatically relative to cold dendritic collisions.
   - Differential terminal velocities between slightly rimed/wet crystals and dendrites drive rapid **collision-aggregation**, binding dozens to hundreds of crystals into heavy **`1–5 cm` aggregate snowflakes** (`habit: "wet_aggregate"` in `lib/bursa-quantum-snow.ts:399-405`).
3. **High Moisture Flux & Latent Diabatic Locking:**
   - Requires strong low-level moisture convergence (`precipMmHr >= 2.0` or `snowfallCmHr >= 2.0` or `radarDbz >= 26`). Latent heat extraction ($L_f = 334\text{ kJ kg}^{-1}$) from partial melting continuously cools the column toward a deep **`0°C` isothermal layer**, sustaining heavy large-flake snowfall for hours.

### 4.2 Wet-Snow Structural Load & Radar Bright-Band Physics (`[REPO-VERIFIED]`)
1. **Low SLR & Structural Load (`computeWetSnowStructuralLoadKgM2`, `lib/bursa-quantum-snow.ts:433-458`):**
   - Wet aggregates pack densely with SLR **`5:1–9:1`** (`typicalSlrRange: [5, 9]`).
   - Liquid water retained inside the snow matrix adds `+22%` density when $T_w \ge -0.2^\circ\text{C}$ (`+10%` for $-1.2 \le T_w < -0.2^\circ\text{C}$):
     $$\text{Load}\ [\text{kg m}^{-2}] = \frac{\text{depth}_{\text{cm}} \times 10}{\text{SLR}} \times f_{\text{liq}}$$
     triggering `high` (`>= 35 kg/m²`) and `critical` (`>= 60 kg/m²`) roof/greenhouse/powerline collapse risk across Gürsu/Kestel/Yenişehir agricultural greenhouses and Bursa urban canopies.
2. **Radar Bright Band Inflation & G/R Coordination (`calibrateBursaCryoRadarRateMmHr`, `lib/bursa-radar-2d.ts:258-308`):**
   - Water-coated `1–5 cm` wet aggregates have the radar scattering cross-section of giant raindrops ($|K_{\text{water}}|^2 / |K_{\text{ice}}|^2 \approx 4.7$), creating an artificial **Bright Band** reflectivity peak (`26–42 dBZ`) centered around $T_w = +0.6^\circ\text{C}$ within $\pm 280\text{ m}$ of `snowLineM`.
   - The repo attenuates bright-band inflation (`0.58–0.92×`, coordinated with MGM G/R multiplier with hard floor `>= 0.48×`) while using the elevated dBZ + marginal $T_w$ band as a prime signature of `heavy_large_flake_snow`.
3. **Bursa Geographic Hotspots:**
   - **Osmangazi – Yıldırım – Nilüfer – Kestel – Gürsu (`100–230 m`)** and **Mudanya/Gemlik (`15 m`)** during Mediterranean/Aegean frontal cyclones or warm-sector/cold-front occlusions when Marmara moisture feeds an isothermal $0^\circ\text{C}$ boundary layer banked against Uludağ's north slope.
4. **`SPEC.md` §4.2 Physics Gate `[ENGINEERING-THRESHOLD]`:** `wetBulbC >= -1.2 && wetBulbC <= 1.1` AND `meltingEnergyJkg <= 10.5` AND (`precipMmHr >= 2.0` OR `snowfallCmHr >= 2.0` OR `radarDbz >= 26`); trigger `probability >= 0.60` AND `confidence >= 0.58`.

---

## 5. Phenomenon 4: Blizzard (`blizzard` — Tipi)

### 5.1 Operational Definitions: WMO/NWS vs. Repository Li & Pomeroy (1997) Criteria
- **Standard WMO / NWS Operational Blizzard Definition `[LITERATURE]`:** Sustained wind or frequent gusts $\ge 56\text{ km h}^{-1}$ (`35 mph` / `30 kt`), falling or blowing snow reducing visibility to $\le 400\text{ m}$ (`0.25 mi`), persisting for $\ge 3\text{ hours}$.
- **Repository & Turkish Mountain/Pass Operational Adaptation (`lib/snow-and-lightning-engine.ts:3093-3107` & `SPEC.md` §4.2) `[REPO-VERIFIED]` + `[ENGINEERING-THRESHOLD]`:**
  - Because severe highway whiteouts on Bursa passes (Mezitler D200, Domaniç) and Uludağ occur below $56\text{ km h}^{-1}$ sustained wind when loose dendritic snow is falling, the codebase implements:
    - `blowingSnowRisk = "blizzard"` when loose snow is present (`rawAirSnowCm >= 0.25` or `snowpackDepthCm >= 1.5 && T_2m <= 0.4°C`) AND `windGustsKmh >= 52` AND (`rawAirSnowCm >= 0.8` OR `windSpeedKmh >= 34`).
    - `SPEC.md` §4.2 gate: `wetBulbC <= 0.6` AND (`windSpeedKmh >= 34` OR `windGustKmh >= 52`) AND (`snowfallCmHr >= 0.8` OR `precipMmHr >= 1.0` OR `radarDbz >= 22`); trigger `probability >= 0.62` AND `confidence >= 0.58`.

### 5.2 Li & Pomeroy (1997) Snow Transport Mechanics `[LITERATURE]`
1. **Threshold Wind Speed $U_t$ vs. Temperature & Snow Age:**
   - Dry, cold snow ($T < -5^\circ\text{C}$) has weak inter-particle sintering bonds, yielding low 10 m threshold wind speeds ($U_t \approx 4\text{–}7\text{ m s}^{-1}$, `15–25 km/h` for fresh loose snow).
   - As air temperature approaches $0^\circ\text{C}$ or snow ages/sinters, cohesive bonds strengthen exponentially, raising $U_t$ toward `9–12+ m/s` (`32–43+ km/h`).
2. **Saltation & Turbulent Suspension Flux:**
   - Above $U_t$, wind shear ($\tau_0 = \rho u_*^2$) dislodges ice grains into a shallow **saltation layer** (`0–0.1 m` AGL). Impacting grains eject additional particles, feeding **turbulent suspension** up to tens of meters above the surface, obliterating horizontal contrast even if precipitation aloft weakens ("ground blizzard").
3. **Visibility Collapse & Wind-Crust Compaction (`lib/vertical-physics.ts:351-358`, `lib/bursa-quantum-snow.ts:496-498`):** `[REPO-VERIFIED]`
   - Snow visibility relation: $\text{vis}_{\text{km}} = \min(\text{vis}_{\text{amb}}, \max(0.15, 3.2 \, R^{-0.68}))$, collapsing below `150–400 m` under heavy wind-driven snowfall.
   - Mechanical wind fragmentation reduces SLR (`fragFactor = clamp(1 - (U - 26) * 0.0055, 0.78, 1)`) and creates dense wind-slab crusts (`windPenalty` for `U > 42 km/h`).
   - Windchill acceleration (`T_wc`) compounds hypothermia and icing hazards.

### 5.3 Bursa Blizzard & Whiteout Corridors `[REPO-VERIFIED]`
- **Uludağ Oteller / Zirve (`1850–1877 m`):** Exposed alpine ridge experiencing strong synoptic gradient winds (`> 50–80 km/h` gusts) + sub-zero powder ($T_w \le -3^\circ\text{C}$).
- **Domaniç Geçidi (`1500 m`, D595) & Keles (`1063 m`):** Mountain plateau saddles exposed to both southerly Lodos pre-frontal snow-squalls and northerly Karayel/Poyraz surges.
- **Mezitler Geçidi (`850 m`, D200):** Steep canyon funneling E–NE/W–SW flows between İnegöl (`295 m`) and Bozüyük, notorious for rapid snow-drift road closures.
- **Dürdane / Gemlik Geçidi (`450 m`, D575/O-5) & Karacabey Boğazı (`15 m`):** Northerly Poyraz Venturi acceleration (`1.12–1.34×` gusts) triggering localized coastal/pass drifting snow during severe cold outbreaks.
