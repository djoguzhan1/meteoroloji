# Volume 01 — Bursa Geography, Topography, Hydrography & Microclimates (`TR-16`)

**Provenance Note:** All station numbers, coordinates, elevations, sub-basin definitions, land masks, and 1991–2020 monthly normals in this volume are `[REPO-VERIFIED]` directly from `lib/bursa-mesh.ts`, `lib/provinces/bursa-district-engine.ts`, `lib/bursa-cryosphere-faz0.ts`, `lib/bursa-cryosphere-physics.ts`, `lib/bursa-cryosphere-tomography.ts`, `lib/bursa-microgrid-2d.ts`, `lib/vertical-physics.ts`, and `lib/topographic-cressman.ts`.

---

## 1. Provincial Domain & Bounding Geometries

1. **Core Bursa Domain (`isWithinBursaDomain`, `lib/bursa-mesh.ts:424-426`):** `[REPO-VERIFIED]`
   - Latitude: `39.65°N .. 40.65°N`
   - Longitude: `28.20°E .. 29.85°E`
2. **Bursa Brain & Adaptive Radar TR-16 Execution Envelope (`SPEC.md` §1.3 & §5 M3):** `[ENGINEERING-THRESHOLD]`
   - Latitude: `39.55°N .. 40.75°N`
   - Longitude: `27.95°E .. 29.95°E`
   - Plus upwind advection trajectories within the dynamic 2×2 Zoom-7 stitched sector (`tx ∈ {73, 74}, ty ∈ {47, 48}` or `{48, 49}`) projecting onto any of the 22 Bursa points with `etaMinutes <= 120`.
3. **Canonical WMO 17116 Origin (`BURSA_CANONICAL_WMO_17116`, `lib/provinces/bursa-district-engine.ts:78-88`):** `[REPO-VERIFIED]`
   - `id: "bursa-tr"`, `wmoId: "17116"`, `mgmIstNo: 17116`, `mgmMerkezId: 91601`
   - Coordinates: `40.2308°N, 29.0133°E`, Reference Elevation: `100 m`
   - Canonical radius gate: `<= 3.5 km` and `|Δz| <= 35 m` (strictly preserves `[15, 100, 550, 1850] m` hypsometric bands).
4. **Physical Peak Ceiling (`BURSA_MAX_PHYSICAL_PEAK_M`, `lib/provinces/bursa-district-engine.ts:457`):** `[REPO-VERIFIED]`
   - Uludağ summit physical ceiling: **`2543 m`** (while operational meteorological reference stations sit at **1850 m** Oteller and **1877 m** MGM Zirve `17676`, and Teleferik `19915` at **1810 m**).

---

## 2. Verified Observation Meshes & 22-Point Cryosphere Inventory

### 2.1 Official 22-Point Bursa Cryosphere Mesh (`BURSA_CRYOSPHERE_22_POINTS`, `lib/bursa-cryosphere-tomography.ts:47-130`) `[REPO-VERIFIED]`
Consists of **17 official districts + Çekirge foothill + Uludağ summit (19 district/elevation profiles) + 3 critical winter highway passes**:

| # | `pointId` (`canonicalId`) | `districtKey` | `nameTr` | Kind | `subBasin` | Lat (°N) | Lon (°E) | Elev (m) | `mgmIstNo` |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `bursa-osmangazi-etek-tr` | `osmangazi` | Osmangazi | `district` | `CENTRAL_OVA_FOOTHILL` | `40.1965` | `29.0385` | `205` | `17116` |
| 2 | `bursa-yildirim-tr` | `yildirim` | Yıldırım | `district` | `CENTRAL_OVA_FOOTHILL` | `40.1919` | `29.1086` | `147` | `18746` |
| 3 | `bursa-nilufer-tr` | `nilufer` | Nilüfer | `district` | `CENTRAL_OVA_FOOTHILL` | `40.2286` | `28.8585` | `105` | `18386` |
| 4 | `bursa-gursu-tr` | `gursu` | Gürsu | `district` | `CENTRAL_OVA_FOOTHILL` | `40.2153` | `29.1886` | `105` | `18745` |
| 5 | `bursa-kestel-tr` | `kestel` | Kestel | `district` | `CENTRAL_OVA_FOOTHILL` | `40.1861` | `29.2106` | `230` | `18384` |
| 6 | `bursa-mudanya-tr` | `mudanya` | Mudanya | `district` | `MARMARA_COAST_GULF` | `40.3753` | `28.8822` | `15` | `18385` |
| 7 | `bursa-gemlik-tr` | `gemlik` | Gemlik | `district` | `MARMARA_COAST_GULF` | `40.4325` | `29.1564` | `15` | `17663` |
| 8 | `tr-16-karacabey` | `karacabey` | Karacabey | `district` | `WEST_ULUABAT_CORRIDOR` | `40.1319` | `28.3320` | `15` | `17673` |
| 9 | `tr-16-mustafakemalpasa` | `mustafakemalpasa` | Mustafakemalpaşa | `district` | `WEST_ULUABAT_CORRIDOR` | `40.0425` | `28.3995` | `60` | `17675` |
| 10 | `tr-16-iznik` | `iznik` | İznik | `district` | `NORTH_IZNIK_GRABEN` | `40.4267` | `29.7302` | `90` | `17661` |
| 11 | `tr-16-orhangazi` | `orhangazi` | Orhangazi | `district` | `NORTH_IZNIK_GRABEN` | `40.4911` | `29.3278` | `96` | `18387` |
| 12 | `tr-16-yenisehir` | `yenisehir` | Yenişehir | `district` | `EAST_YENISEHIR_INEGOL` | `40.2552` | `29.5624` | `238` | `19279` |
| 13 | `bursa-inegol-tr` | `inegol` | İnegöl | `district` | `EAST_YENISEHIR_INEGOL` | `40.0781` | `29.5133` | `295` | `17984` |
| 14 | `tr-16-orhaneli` | `orhaneli` | Orhaneli | `district` | `SOUTH_ULUDAG_MOUNTAIN` | `39.8967` | `28.9925` | `522` | `18083` |
| 15 | `tr-16-keles` | `keles` | Keles | `district` | `SOUTH_ULUDAG_MOUNTAIN` | `39.9150` | `29.2313` | `1063` | `17695` |
| 16 | `tr-16-buyukorhan` | `buyukorhan` | Büyükorhan | `district` | `SOUTH_ULUDAG_MOUNTAIN` | `39.7700` | `28.9014` | `810` | `18382` |
| 17 | `tr-16-harmancik` | `harmancik` | Harmancık | `district` | `SOUTH_ULUDAG_MOUNTAIN` | `39.6783` | `29.1458` | `700` | `18383` |
| 18 | `bursa-cekirge-tr` | `cekirge` | Çekirge | `foothill` | `CENTRAL_OVA_FOOTHILL` | `40.1855` | `29.0185` | `550` | `17116` |
| 19 | `bursa-uludag-tr` | `uludag` | Uludağ (Oteller / Zirve) | `summit` | `SOUTH_ULUDAG_MOUNTAIN` | `40.1069` | `29.1292` | `1850` | `17676` |
| 20 | `bursa-pass-mezitler-d200` | `mezitler-d200` | Mezitler Geçidi (D200) | `pass` | `EAST_YENISEHIR_INEGOL` | `40.0050` | `29.6620` | `850` | `17984` |
| 21 | `bursa-pass-domanic` | `domanic-gecidi` | Domaniç Geçidi (Kocayayla) | `pass` | `SOUTH_ULUDAG_MOUNTAIN` | `39.8850` | `29.5400` | `1500` | `17695` |
| 22 | `bursa-pass-durdane-gemlik` | `durdane-gemlik-gecidi` | Dürdane / Gemlik Geçidi | `pass` | `MARMARA_COAST_GULF` | `40.3280` | `29.1150` | `450` | `17663` |

*(Highway routes from `APPROVED_BURSA_WINTER_PASSES`: Mezitler `D200 Bursa – İnegöl – Bozüyük`; Domaniç `D595 İnegöl – Domaniç – Kütahya`; Dürdane/Gemlik `D575 / O-5 Bursa – Gemlik – İstanbul`.)*

### 2.2 Critical Reference, Snow & Perimeter METAR Stations `[REPO-VERIFIED]`
- **Canonical City Station (`WMO_17116`, `lib/bursa-mesh.ts:179-196`):** Osmangazi Ova (`40.2308°N, 29.0133°E, 100 m`, `urbanFraction: 0.86`, `coldPoolSusceptibility: 0.22`).
- **Osmangazi Foothill (`MGM_OSMANGAZI_FOOTHILL`):** Şehreküstü Etek (`40.1885°N, 29.0610°E, 155 m`, `urbanFraction: 0.90`).
- **Uludağ Summit (`WMO_17676_ULUDAG`):** `40.1075°N, 29.1292°E, 1877 m`, `mgmMerkezId: 91618`, `zone: "alpine_ridge"`.
- **Uludağ Teleferik Snow Station (`19915`, `lib/bursa-cryosphere-faz0.ts:289-296`):** `40.1116°N, 29.1421°E, 1810 m`, mapped explicitly to `SOUTH_ULUDAG_MOUNTAIN` because live MGM `/sondurumlar/kar` reports it under `ilce: "Osmangazi"` without `yukseklik`!
- **Uludağ Sarıalan (`MGM_ULUDAG_SARIALAN`):** `40.1380°N, 29.1080°E, 1620 m`.
- **The "LTBR Yenişehir Trap" (`ICAO_LTBR`, `WMO 17118`, `lib/bursa-mesh.ts:365-382`):** `40.2553°N, 29.5625°E, 233 m`, `zone: "rural_closed_basin"`, `barrierGroup: "YENISEHIR_BASIN"`, `urbanFraction: 0.04`, `coldPoolSusceptibility: 0.96` (~47 km east of central Bursa in a closed frost hollow; must NEVER contaminate Bursa urban/coastal temperatures).
- **Perimeter METARs (`lib/bursa-mesh.ts:383-409`):**
  - `ICAO_LTBG` (Bandırma, WMO `17114`): `40.3180°N, 27.9777°E, 52 m` (western Marmara upwind sentinel).
  - `ICAO_LTFJ` (İstanbul Sabiha Gökçen): `40.8986°N, 29.3092°E, 95 m` (northern Marmara sentinel).

### 2.3 Auxiliary Spatial Grids (`BURSA_9POINT_STENCIL` & `BURSA_MICROGRID_16_NODES`) `[REPO-VERIFIED]`
- **`BURSA_9POINT_STENCIL` (`lib/vertical-physics.ts:38-111`):** 9 nodes capturing `center_osmangazi` (155 m), `nilufer_west` (105 m), `mudanya_sea` (12 m), `uludag_north_slope` (1120 m), `uludag_summit` (1877 m), `kestel_east` (230 m), `karacabey_inflow` (25 m), `gemlik_bay` (10 m), and `orhaneli_windward_south` (`522 m`, `role: "foehn_windward"` providing windward `RH_850` for Lodos Foehn detection).
- **`BURSA_MICROGRID_16_NODES` (`lib/bursa-microgrid-2d.ts:36-53`):** 16 strategic nodes queried in a single batched `ICON-EU 7 km (0.58) + ECMWF IFS 9 km (0.42)` call covering all 6 sub-basins and 3 passes (`osmangazi-ova` through `uludag-zirve`).

---

## 3. Six Physical Sub-Basins & 1991–2020 Climatological Normals

Verified from `BURSA_DISTRICT_SEEDS` (`lib/provinces/bursa-district-engine.ts:627-1285`) `[REPO-VERIFIED]`:

| Sub-Basin (`BursaSubBasinId`) | Ring Mode | Districts / Nodes | Water Bodies | Key Microclimate Mechanics |
|---|---|---|---|---|
| `CENTRAL_OVA_FOOTHILL` | `INNER_EMOS` | Bursa Merkez (17116), Osmangazi (205 m), Yıldırım (147 m), Nilüfer (105 m), Gürsu (105 m), Kestel (230 m), Çekirge (550 m) | `MARMARA_SEA` | Urban Heat Island (`uhiFactor 0.38–0.92`), Gökdere valley split (`29.075°E`), nocturnal cooling toward Nilüfer west (`-1.25°C` max) & Kestel/Gürsu east (`-1.65°C` max), Lodos lee Foehn (`lodosFoehnSign = +1`), north-slope Poyraz upslope (`z >= 350 m`: `1.06–1.24×`). |
| `MARMARA_COAST_GULF` | `INNER_EMOS` | Mudanya (15 m), Gemlik (15 m), Dürdane/Gemlik Geçidi (450 m) | `MARMARA_SEA` | High maritimity (`0.90–0.94`), negligible cold pool (`0.05–0.08`), mildest winter lows (`Jan mean low +3.3..+3.6°C`), open-Marmara DEK convergence (`295°–355°`, `1.08–1.28×`). |
| `WEST_ULUABAT_CORRIDOR` | `OUTER_SYNOPTIC` | Karacabey (15 m), Mustafakemalpaşa (60 m) | `MARMARA_SEA`, `ULUABAT_LAKE` | Open western alluvial corridor (`elevation 15–60 m`); **Karacabey Boğazı Venturi gap acceleration** under `340°–55°` flow (`1.08–1.26×` wind, `1.12–1.34×` gusts); open West Marmara DEK inflow (`295°–15°`). |
| `NORTH_IZNIK_GRABEN` | `OUTER_SYNOPTIC` | İznik (90 m), Orhangazi (96 m) | `IZNIK_LAKE` (+ `MARMARA_SEA` at Orhangazi) | Tectonic lake graben framed by Samanlı/Katırlı ridges (`480–1280 m`); cold-pool susceptibility (`0.52–0.64`) enabling `COLD_WEDGE_GUARD`; İznik Lake gives thermal/fog moderation but **0 km DEK sea fetch**. |
| `EAST_YENISEHIR_INEGOL` | `OUTER_SYNOPTIC` | Yenişehir (238 m), İnegöl (295 m), Mezitler D200 (850 m) | `[]` (Empty!) | Closed eastern intermontane basins with extreme cold-pool strength (`0.86–0.94`, Jan mean lows `-1.1°C` to `-1.2°C`). `COLD_WEDGE_GUARD` (`-0.55°C` to `-3.2°C`) blocks warm Lodos overrun under calm inversions (`< 14 km/h`). Zero DEK (`waterBodies: []`). |
| `SOUTH_ULUDAG_MOUNTAIN` | `OUTER_SYNOPTIC` | Orhaneli (522 m), Keles (1063 m), Büyükorhan (810 m), Harmancık (700 m), Domaniç (1500 m), Uludağ (1850 m) | `[]` (Except Uludağ 1850 m Alpine DEK `MARMARA_SEA`) | Southern districts (`lodosFoehnSign = -1`): **Windward Lodos upslope** (`150°–250°` → cancels lee Foehn, applies `1.12–1.45×` precip & `-0.2..-0.9°C` cooling); **Northerly Poyraz rain shadow** (`330°–60°` → `0.72–0.88×` precip, zero DEK). **Uludağ 1850 m (`lodosFoehnSign = 0`):** Alpine Dual-Sea DEK enabled via `T700` rule. |

### 3.1 Verified 1991–2020 Monthly Climatology Extremes (`Jan / Jul / Annual Precip`) `[REPO-VERIFIED]`
- **Bursa Merkez (`17116`, 100 m):** Jan `1.9 / 9.6°C`, Jul `19.3 / 31.8°C`, monthly precip `16.2 mm` (Aug) to `96.5 mm` (Dec).
- **Mudanya (15 m):** Jan `3.6 / 9.8°C` (warmest winter lows in TR-16), Jul `20.2 / 29.8°C`, Dec `86.8 mm`.
- **İnegöl (295 m) / Yenişehir (238 m):** Jan `-1.2 / 7.8°C` (İnegöl) & `-1.1 / 8.1°C` (Yenişehir) — coldest winter valley floors; drier annual regime (Jan `64.8–68.4 mm`, Dec `70.2–74.6 mm`).
- **Keles (1063 m):** Jan `-3.8 / 3.6°C`, Jul `12.9 / 26.5°C`, Dec `114.8 mm`.
- **Uludağ (1850 m):** Jan `-7.4 / -1.2°C`, Jul `9.8 / 19.8°C`, Jan `168.4 mm` / Dec `182.4 mm` (orographic snow/rain peak).

---

## 4. Topographic Barriers, Land Masks & Hydrography

### 4.1 Mountain Barriers & Valley Dividers `[REPO-VERIFIED]`
1. **Uludağ Massif (`ULUDAG_MASSIF`):**
   - NW–SE trending crystalline massif rising abruptly from the `100 m` Bursa plain to `2543 m` (`BURSA_MAX_PHYSICAL_PEAK_M`).
   - Modeled aerodynamic barrier height `H_uludag = 2200 m` (`lib/vertical-physics.ts:299`), south windward normal `210°`, north slope normal `30°`.
   - Creates dramatic lee/windward asymmetry: southern Lodos flow produces wet orographic ascent over Orhaneli–Keles–Büyükorhan–Harmancık and dry downslope Foehn warming/virga over Osmangazi–Yıldırım–Nilüfer; northerly Poyraz flow produces upslope enhancement on Çekirge–Uludağ north slopes and rain shadowing over the southern plateau.
2. **Samanlı & Katırlı Coastal Ridges:**
   - Frame the northern flank of the Bursa Ova and İznik Graben (`foothill 480 m`, `summit 1280 m` in `IZNIK_GRABEN_HYPSO_ANCHORS`), channeling Gemlik Gulf inflow through the Dürdane Pass (`450 m`) and isolating the İznik basin from open Marmara fetches.
3. **Gökdere Valley Boundary (`29.075°E`, `lib/bursa-mesh.ts:790-796`):**
   - Separates western/central Osmangazi (`17116`) from eastern Yıldırım (`18746`), preventing station cross-assignment across urban foothill micro-zones.
4. **Anisotropic Barrier Coupling (`BARRIER_COUPLING`, `lib/topographic-cressman.ts:74-123`):**
   - `BURSA_OVA ↔ YENISEHIR_BASIN` coupling is only `0.08` (near-total topographic decoupling), whereas `BURSA_OVA ↔ WEST_CORRIDOR` is `0.55–0.58` and `MARMARA_COAST ↔ NORTH_MARMARA` is `0.60`.

### 4.2 Explicit Marmara Peninsula & Island Land Masks (`lib/bursa-cryosphere-physics.ts:50-154`) `[REPO-VERIFIED]`
To prevent false sea-effect fetch calculation over land peninsulas north of Bursa, the 2D ray-cast solver enforces hard land masks:
- **Armutlu Peninsula:** `40.44°–40.66°N, 28.76°–29.42°E` (tapered tip near Bozburun `40.53°N, 28.76°E` widening east toward Yalova–Gemlik). Crucially blocks **N–NNE (`0°–35°`)** Marmara fetch for Osmangazi (`17116`).
- **Kapıdağ Peninsula (Erdek/Bandırma):** `40.37°–40.53°N, 27.72°–28.08°E`.
- **Marmara Island & Avşa/Paşalimanı:** `40.57°–40.68°N, 27.52°–27.78°E` and `40.47°–40.56°N, 27.48°–27.68°E`.
- **İmralı Island:** `40.51°–40.56°N, 28.50°–28.57°E`.
- **Overland ENE/NE/ESE Exclusion (`25°–135°` at 850 hPa):** Accounts for `+22.4°` Ekman veering; trajectories from `25°–135°` cross `> 160 km` of Sakarya/Kocaeli/İznik landmass and CANNOT sustain DEK convective bands (`lib/bursa-cryosphere-physics.ts:353-356`).

### 4.3 Dual-Sea Fetch, Buoy SST Anchoring & Lake Isolation `[REPO-VERIFIED]`
1. **2D Ray-Cast Dual-Sea Fetch (`computeBursaDualSeaFetchKm`, `lib/bursa-cryosphere-physics.ts:170-222`):**
   - Casts `2.5 km` steps up to `280 km` (`112` steps) upwind along `wind850DirDeg`:
   - `effectiveDualSeaFetchKm = marmaraFetchKm + min(180, westBlackSeaFetchKm) * 0.55` (representing ~55% moisture survival across the narrow ~55 km Kocaeli ridge when cold air charges over West Black Sea and recharges over Marmara).
2. **Huber/MAD Live Buoy SST Anchoring (`lib/bursa-cryosphere-faz0.ts:46-259`):**
   - Open-Meteo Marine exhibits a `+3.4..+4.6°C` warm bias in Marmara (`lib/bursa-cryosphere-faz0.ts:10`).
   - Primary Marmara buoys: `17489` Mudanya Güzelyalı (weight `2.4`), `18385` Mudanya (`2.0`), `17454` Kumkapı (`1.2`), `17451` Marmaraereğlisi (`1.0`), `17452` Yalova (`1.0`), `17388` Silivri (`0.7`, rejected if `|T - median| > 2.0°C`).
   - West Black Sea buoys: `17455` Rumeli Feneri (`1.6`), `17449` Kefken (`1.6`), plus 06Z stations (`17015`, `17059`, `17498`, `0.8`).
3. **İznik Lake Isolation Lock (`RED-03:1679`, `lib/bursa-cryosphere-physics.ts:78-81`):**
   - `40.39°–40.48°N, 29.32°–29.71°E` — strictly excluded from DEK sea fetch (`iznikLakeModerationKm` tracked separately for coastal fog/thermal moderation only).

---

## 5. Wind-Topography Interactions & 3-Layer Vertical Physics

1. **Mountain Froude Number & Brunt-Väisälä Frequency (`lib/vertical-physics.ts:377-396`):** `[LITERATURE]` + `[REPO-VERIFIED]`
   - $N = \sqrt{\frac{g}{\bar{\theta}}\frac{\Delta \theta}{\Delta z}}$ computed between `1000 hPa` and `850 hPa`.
   - $Fr = \frac{U_{\perp}}{N \cdot H_{\text{uludağ}}}$, with $H_{\text{uludağ}} = 2200\text{ m}$.
   - When southerly cross-barrier flow $U_{\perp, 850} \ge 7.5\text{ m/s}$ and $Fr \ge 0.42$ at northern/lee elevations $\le 550\text{ m}$: **`LODOS_DRY_FOEHN`** activates (`tempDeltaC` `+0.3..+3.4°C`, sub-cloud virga evaporation when `LCL >= 850 m AGL`).
2. **3-Layer Piecewise Hydrostatic Column (`lib/bursa-mesh.ts:1178-1197`):** `[REPO-VERIFIED]`
   - Integrates separate lapse rates across **Ova (`0–550 m`)**, **Mid-Slope (`550–1300 m`)**, and **Alpine (`1300–2200 m`)** layers to detect `STRONG_INVERSION`, `SHALLOW_INVERSION`, `LODOS_FOEHN`, `MOIST_OROGRAPHIC`, and `STANDARD_MIXED`.
   - Nocturnal radiative cold pools in `BURSA_OVA` (`<= 320 m`, `crossSpeed < 5 m/s`) depress Ova temperatures by up to `-2.2°C` while `COLD_WEDGE_GUARD` in `EAST_YENISEHIR_INEGOL` / `NORTH_IZNIK_GRABEN` protects valley cold air up to `-3.2°C` against warm Lodos overrun.
3. **Karayel & Poyraz Dual-Corridor Snow/Storm Dynamics:** `[REPO-VERIFIED]`
   - **Karayel (`295°–320°`):** Bypasses the Armutlu Peninsula shadow directly across the open Sea of Marmara into Bandırma (`LTBG`), Karacabey Boğazı, Mudanya, Nilüfer, Osmangazi, and up the north slope of Uludağ (`MARMARA_SEA_EFFECT_DEK`, e.g., Jan 2022 `320°` and Feb 2025 `315°` events noted in `lib/vertical-physics.ts:454-455`).
   - **Poyraz (`330°–60°`):** Channels through Karacabey Boğazı (`VENTURI_CORRIDOR`, `1.08–1.26×` wind, `1.12–1.34×` gusts), drives `POYRAZ_UPSLOPE_ENHANCEMENT` on north-facing Uludağ slopes (`1.04–1.24×`), and induces `RAIN_SHADOW` (`0.72–0.88×`) over Orhaneli–Keles–Büyükorhan–Harmancık.
