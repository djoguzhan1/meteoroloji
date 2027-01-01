# Paket 11 — Türkçe metin, birimler ve çeviri

**Öncelik:** P2 · **Bölüm:** Denetim 8 (Türkçe) ve P2 yol haritası · **Durum:** Plan

## Bulgular

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 11.1 | Rüzgar birimi `km/s` (kilometre/saniye) olmalı `km/sa`; yağışta `mm/sa` doğru | [K] | `lib/weather-client.ts:1153, 1165`, `components/CapeLabView.tsx:818, 1523` |
| 11.2 | Saat kısaltması tutarsız: `0.0 hPa/3s` ve `9s 22dk` (s) ile `sa` karışık | [C] | Canlı |
| 11.3 | Ondalık ayracı `toFixed()` nedeniyle nokta (.) basılıyor; Türkçe virgül (,) olmalı | [C] | Canlı; `components/` içinde 120 `toFixed` kullanımı (sayım) |
| 11.4 | `/world` harita altlığı İngilizce (Black Sea, Aegean Sea, TURKEY, GREECE) ve güncel olmayan "THE FORMER YUGOSLAV REPUBLIC OF MACEDONIA" | [C] | Canlı |
| 11.5 | `/dashboard` ve `/lab`'de ham enum kodları: `TIER_0_BURSA`, `LODOS_DRY_FOEHN`, `MARMARA_SST_COUPLED` (`/lab`'de iki kez tekrar) | [C] | Canlı |
| 11.6 | Arayüzde teknik/İngilizce ifadeler: "BURSA CRYOSPHERE v6.3", "Ensemble", "Marmara SST", "SLR", "T / Tw", "Canlı CAMS", "Kuantum kar ufku" (aria-label), "tarayıcı kasası", "Güneyli Lodos" (anlam yinelemesi) | [C] | Canlı |
| 11.7 | Aynı olay için üç terim: "Çiseleyen Yağmur", "Hafif Çiseleme", "çisenti"; "Oraj" ve "Gök Gürültülü Sağanak" karışık | [C] | Canlı; `lib/precip-intensity.ts` |
| 11.8 | Geocode/şehir adları için `toLocaleLowerCase("tr-TR")` kullanımı tutarsız | [K] | Bkz. 05 |

## Hedef

- Birimler Türkçe standartta: `km/sa`, `hPa`, `°C`, `mm/sa`.
- Sayılar `Intl.NumberFormat("tr-TR")` ile: ondalık virgül, binlik nokta.
- Hiçbir ham enum kodu kullanıcıya görünmez; her kodun Türkçe etiketi sözlükten gelir.
- Harita altlığı Türkçe ve güncel ülke adları.
- Her olay için tek bir Türkçe terim.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 11.1 `km/s` (yanlış birim) | Doğrulandı | `lib/weather-client.ts:1153, 1165`, `components/CapeLabView.tsx:818, 1523`. Ek yerler: `lib/cumulus-engine.ts:1047`, `lib/cumulus-renderer.ts:2048-2049` (önceki planda yoktu) |
| 11.2 `s` / `sa` karışımı | Doğrulanmadı | Kısaltma kullanımları taranmadı |
| 11.3 `toFixed` ile nokta ondalık | Doğrulandı (sayım) | `components/` içinde 120 `toFixed(` |
| 11.4 Harita İngilizce | Doğrulanmadı | `WorldView.tsx` tile/etiket kaynağı okunmadı |
| 11.5 `TIER_0_BURSA` ham gösterim | Doğrulandı | `components/CapeLabView.tsx:936` `{tierBadge.code} · …`; `components/DashboardView.tsx:2001` `{…tierBadge.code}` |
| 11.5 `LODOS_DRY_FOEHN`, `MARMARA_SST_COUPLED` | Doğrulanmadı | `components/*.tsx` içinde bu iki kod yok; `lib`/`app` içinde gösterim yolu incelenmedi |
| 11.6 "Ensemble", "Marmara SST", "SLR", "T / Tw", "Kuantum kar ufku", "Güneyli Lodos", "tarayıcı kasası" | Doğrulandı | `components/SnowAndLightningObservatory.tsx:1821, 1833, 2914, 2009, 3606, 2099, 1887, 1857`; `context/WeatherContext.tsx:1597` |
| 11.6 "BURSA CRYOSPHERE v6.3" | Kısmen | Kod `v{cryosphere.version}` gösteriyor (`SnowAndLightningObservatory.tsx:1817, 2909`); "6.3" çalışma zamanı verisi |
| 11.6 "Canlı CAMS" | Yanlış (kodda yok) | `components/*.tsx` içinde "CAMS" geçmiyor |
| 11.4 /world harita altlığı İngilizce | Doğrulanmadı | `components/WorldView.tsx` içinde tile/harita stili/dil parametresi yok; etiketler dış varlıktan geliyor olabilir, kaynak incelenmeli |
| 11.7 "Çiseleyen Yağmur" | Doğrulandı | `lib/weather-client.ts:862` |
| 11.7 "Hafif/Yoğun Çiseleme" | Doğrulandı | `lib/precip-intensity.ts:312-313, 619-620` |
| 11.7 "çisenti" görünen etiket | Yanlış (yalnız regex) | `lib/temporal-view.ts:226`, `components/ExtendedDailyForecastPanel.tsx:962` yalnızca regex karakter kalıbında |
| 11.7 "Oraj" / "Gök Gürültülü Sağanak" | Doğrulandı | `components/ExtendedDailyForecastPanel.tsx:381-408` |
| 11.8 Tutarsız `tr-TR` | Doğrulandı | Bkz. 05 |

## Uygulama adımları

1. **Birimler (11.1, 11.2):**
   - `lib/weather-client.ts:1153, 1165` ve `components/CapeLabView.tsx:818, 1523`: `km/s` → `km/sa`.
   - Saat kısaltması için merkezi sözlük: `lib/tr-units.ts` içinde `UNIT = { hour: "sa", minute: "dk", second: "sn" }`. `3s` gibi kullanımlar `3 sa` veya `3 sn` olarak ayrılır (hangisi kastedildiği kontrol edilir).
2. **Sayı formatı (11.3):**
   - `lib/tr-format.ts`: `formatNumber(value, digits)` → `new Intl.NumberFormat("tr-TR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value)`.
   - `components/` içindeki `toFixed` kullanımları kademeli değiştirilir; önce kullanıcıya görünen en yüksek etkili alanlar (sıcaklık, basınç, rüzgar).
   - 120 kullanım tek seferde değiştirilmez; her dosya ayrı commit'te.
3. **Harita altlığı (11.4):**
   - `components/WorldView.tsx`: tile sağlayıcısının dil parametresi (`lang=tr` gibi) kontrol edilir; sağlayıcı desteklemiyorsa kendi etiket katmanı.
   - Ülke adları için ISO kodlarından Türkçe isim: `Intl.DisplayNames(["tr"], { type: "region" })`. "Makedonya" otomatik gelir.
4. **Enum etiketleri (11.5):**
   - `lib/labels-tr.ts`: `TIER_0_BURSA → "Tier 0 · Bursa"`, `LODOS_DRY_FOEHN → "Kuru lodos (föhn)"`, `MARMARA_SST_COUPLED → "Marmara deniz yüzeyi sıcaklığı ile bağlı"` gibi sözlük.
   - Eşleşmeyen kod için fallback: kod gösterilmez, "Bilinmeyen durum".
5. **Teknik terimler (11.6):**
   - Her terim için kısa Türkçe açıklama veya tooltip. Örnek: "Ensemble" → "Topluluk tahmini", "SLR" → "Sıcaklık kayma oranı (SLR)", "T / Tw" → "Sıcaklık / Yaş termometre".
   - "Güneyli Lodos" → "Güney lodosu" (anlam yinelemesi giderilir).
   - "Kuantum kar ufku" aria-label → "Kar sınırı görünümü".
6. **Yağış terimleri (11.7):** `lib/precip-intensity.ts` içinde tek sözlük: "Hafif çiseleme" (tüm kullanımlar), "Çiseleyen yağmur" kaldırılır, "çisenti" kaldırılır.
7. **Tutarlılık:** Tüm etiketler için tek bir kaynak (`lib/labels-tr.ts`). Her değişiklik için `rg` ile eski metin aranır.

## Kabul kriterleri

- [ ] `rg "km/s"` → yalnızca `km/sa` dönüyor (eski yok).
- [ ] `rg "TIER_0_BURSA|LODOS_DRY_FOEHN|MARMARA_SST_COUPLED"` kullanıcı arayüzünde görünmüyor (yalnızca kod/test).
- [ ] Sıcaklık ondalığı Türkçe virgül: `12,5 °C`.
- [ ] `/world` harita etiketleri Türkçe; "Makedonya" görünür.
- [ ] "Çisenti" ve "Çiseleyen Yağmur" yok.
- [ ] Sözlükte olmayan enum kodu kullanıcıya ham görünmüyor.
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- Bursa metin katmanları (`BURSA_FROZEN_METADATA`, Bursa kart metinleri) kilitli dosyalarda ise değiştirilemez; önce kullanıcıya sorulur (bkz. Kararlar).
- `toFixed` → `Intl` değişimi testlerde beklenen string'leri bozabilir; test güncellemesi gerekir.
- Tile sağlayıcısının Türkçe destek durumu doğrulanmalı.

## Kararlar

- **Bursa sayfa başlığı** (`app/layout.tsx` içindeki `BURSA_FROZEN_METADATA`): "ATMOS v5.0 — Sıfır-Sapma Hibrit Meteoroloji" başlığı kalsın mı, yoksa 10-model/212-üye başlığıyla hizalansın mı? Önerilen: tek bir başlık, Türkçe ve tutarlı.
- **Teknik terimler:** Tamamen Türkçeleştirme mi, yoksa ilk kullanımda parantez içinde İngilizce? Önerilen: parantezli.

## Doğrulama komutları

```powershell
rg -n "km/s" components lib app
rg -n "toFixed" components | Measure-Object -Line
npx vitest run --config vitest.config.mts
```

## Bağlantılar

- 05 (Türkçe karşılaştırma), 09 (birimler ve veri), 04 (dashboard etiketleri), 06 (aria-label metinleri), 12 (başlık ve meta).
