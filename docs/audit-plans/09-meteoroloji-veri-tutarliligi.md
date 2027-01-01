# Paket 09 — Meteoroloji veri tutarlılığı ve API doğruluğu

**Öncelik:** P1 · **Bölüm:** Denetim 2 (API) ve 3 (Veri doğruluğu) · **Durum:** Plan · **Kritik kısıt:** Bursa SHA kilidi

## Kilit kısıtı (önce okunmalı)

`lib/provinces/bursa-vault-guard.ts` ve diğer 10 kilitli dosya tek bayt değiştirilemez. Bu pakette Bursa ile ilgili düzeltmeler bu dosyalara dokunmadan yapılmalı. Gerekirse değişiklik kilitli dosyaların **dışındaki** çağıran katmanda yapılır ve önce kullanıcıya sorulur.

Başlangıç durumu: `verify-bursa-immutability.mjs` → `[SHA256-OK]` (11/11).

## Bulgular

### Doğrulanan (olumlu, korunacak)

| # | Bulgu | Durum |
|---|---|---|
| 9.1 | 21:30 TRT çiy noktası 5.8 °C (Bolton 5.85) | [C] doğru |
| 9.2 | Yaş termometre 7.9 °C (Stull 7.90) | [C] doğru |
| 9.3 | Güneş yüksekliği −41.5° (NOAA −41.52) | [C] doğru |
| 9.4 | Gün doğumu/batımı 08:26 / 17:48 TRT | [C] doğru |
| 9.5 | Birim dönüşüm katsayıları doğru | [C] doğru |

### Hatalı

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 9.6 | `daily[0]` P10/P90 gün sonunda yalnızca kalan saatleri yansıtıyor: `tempMax 15.7` vs `tempMaxP90 13.0`; `tempMin 0.9` vs `tempMinP10 8.1` | [C] | `lib/weather.ts` (olasılık bantları) |
| 9.7 | `daily[0]` `weatherCode: 3` ("Çok Bulutlu"), `precipPhase: none`, `precipProbabilityMax: 0` iken "Hafif Çiseleme · 0.1 mm" yazıyor | [C] | `lib/precip-intensity.ts` (etiket), `lib/weather.ts` |
| 9.8 | Uludağ Oteller / Zirve (1850 m): yağış 0 ve kar 0 iken `snowQualityTr: "Ağır Islak Kar"` | [C] | `lib/snow-and-lightning-engine.ts` |
| 9.9 | Ana sayfada kar yokken "En Düşük Kar Sınırı: 0 m" | [C] | Ana sayfa kar kartı (`SnowAndLightningObservatory.tsx`) |
| 9.10 | `elev=2000` → sıcaklık 10.9 → 0.0 °C, ama `current.pressure` 1016.4 → 1019.7 hPa (+3.3). MSLP sabit kalmalı veya istasyon basıncı ~795 hPa'ya düşmeli | [C] | `lib/weather.ts` (basınç hesabı) |
| 9.11 | Osmangazi rakımı tutarsız: 22-nokta matriste 205 m, `/dashboard` kartında 100 m, URL'de 155 m | [C] | `lib/provinces/catalog-1102.ts` ve çağıran katmanlar |
| 9.12 | Frontend'de `elev` sınır kontrolü (clamp) yok; `tz` IANA doğrulaması yok (geçersizse UTC fallback riski) | [C] | `context/WeatherContext.tsx`, `lib/location-url.ts` |
| 9.13 | Rüzgar dönüştürücüde m/s ve knot desteği yok | [C] | `lib/weather-client.ts` (dönüştürücü) |
| 9.14 | `/api/models`: `icon` (35.7 → 35.7), `ukmo` (12.9 → 12.9), `meteofrance` (2.2 → 2.2) için `precip168h` ve `precip360h` birebir aynı; 15 günlük karşılaştırma yanıltıcı | [C] | `app/api/models/route.ts` |
| 9.15 | `/api/geocode?q=Yenibağlar&cc=TR` yalnızca Denizli / Yenibağlar döndürüyor; Bursa / Osmangazi / Yenibağlar sonuçta yok | [C] | `lib/geocode-server.ts` |
| 9.16 | `/dashboard` "Yağış Brier" sütunu 8 modelde "–" (veri yok) | [C] | 04 ile ilişkili |

## Hedef

- Günlük P10/P90 bantları tüm günü kapsar ve günlük değerleri içerir (`tempMax` bandın içinde).
- Hava durumu kodu ile yağış etiketi ve olasılığı aynı kaynaktan türetilir; çelişki olamaz.
- Kar sınırı ve kar kalitesi fiziksel eşiklere uyar (yağış 0 iken kar kalitesi yok).
- Basınç, rakıma göre tutarlı (hipsometrik veya istasyon basıncı formülü).
- Rakım tek kaynaktan gelir ve her yerde aynı.
- Kümülatif yağış modelleri birbirinden ayrı değer üretir veya veri yok olarak işaretlenir.
- Geocode Yenibağlar/Osmangazi için doğru ilçe döner.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 9.6 P10/P90 alanları | Kısmen | `lib/weather.ts:9307-9308` alanları üretiyor; "yalnızca kalan saatler" penceresi mantığı okunmadı |
| 9.7 Yağış etiketi olasılıktan bağımsız | Doğrulandı | `lib/precip-intensity.ts:305-313`: `isDrizzleRegime = precipMm < 0.4 || …`; etiket yalnızca miktara göre |
| 9.8 "Ağır Islak Kar" yağış yokken | Doğrulandı (neden) | `computeDynamicSnowLiquidRatio` (`lib/snow-and-lightning-engine.ts:812-822`) yağış miktarı almıyor; "Yok" yalnızca `precipPhase` kar/sulu değilse VE ıslak termometre > 2.0 °C iken dönüyor; aksi halde `:922-923` `else` dalı "Ağır Islak Kar" üretiyor || 9.9 "0 m" kar sınırı | Doğrulanmadı | Kar sınırı hesabı okunmadı |
| 9.10 Basınç | Kısmen | `lib/weather.ts:3395` `current.pressure` = `pressure_msl` (deniz seviyesi basıncı); rakıma göre düzeltme bulunamadı. +3.3 hPa'nın nedeni doğrulanmadı |
| 9.11 Rakım tutarsızlığı | Doğrulanmadı | Üç değerin kaynakları izlenmedi |
| 9.12 `tz` doğrulaması yok | Doğrulandı | `lib/location-url.ts:203-223`: yalnızca `.trim()` |
| 9.12 `elev` sınır kontrolü yok | Doğrulandı | `lib/location-url.ts:198-201`: yalnızca `Number.isFinite` ve `Math.round` |
| 9.13 m/s ve knot yok | Doğrulanmadı | Dönüştürücü okunmadı |
| 9.14 `precip168h` kopyası | Kısmen | İki ayrı hesap var: `lib/forecast-resilience.ts:1676`, `lib/weather.ts:11155`; kopyanın kaynağı doğrulanmadı |
| 9.15 Geocode Yenibağlar | Kısmen | `lib/geocode-server.ts:698-702`: Open-Meteo isteğinde `cc` ülke filtresi gönderilmiyor. `Yenibağlar` metni `lib/` içinde hiç yok; TR kataloğunda Bursa Yenibağlar kaydı yok. Denizli sonucunun kaynağı doğrulanmadı |
| 9.16 Brier "–" | Doğrulanmadı | Veri yolu izlenmedi |
| Olumlu fizik değerleri (9.1–9.5) | Canlıda gözlendi | Yerelde yeniden hesaplanmadı |

## Uygulama adımları

1. **P10/P90 (9.6):**
   - `lib/weather.ts` içinde günlük bant hesabı: gün başından gün sonuna (00–23 saat) tüm saatleri kapsayacak şekilde.
   - Kalan saat yerine `dayIndex` ile filtre.
   - Test: `tempMax` her zaman `[tempMinP10, tempMaxP90]` aralığında olmalı; bu bir invariant testi olarak eklenir (`tests/daily-invariants.test.ts`).
2. **Kod–etiket çelişkisi (9.7):**
   - `weatherCode` ve `precipProbabilityMax` birlikte değerlendirilip tek bir `precipLabel` üretilen fonksiyon.
   - `weatherCode ∈ {0..3}` ve `precipProbabilityMax == 0` ise yağış etiketi gösterilmez.
   - Invariant testi: kuru kodda yağış etiketi yok.
3. **Kar kalitesi (9.8, 9.9):**
   - `snowQualityTr` yalnızca `precipMm > 0` ve `tempC ≤ eşik` iken hesaplanır; aksi halde `null`.
   - Kar sınırı için "kar yok" durumunda metin: "Kar beklenmiyor" (0 m gösterme).
   - `lib/snow-and-lightning-engine.ts` içinde koşul eklenir.
4. **Basınç (9.10):**
   - Hangi alanın istasyon basıncı, hangisinin MSLP olduğu netleştirilmeli.
   - Formül: `P_station = P_msl · (1 − 2.25577e-5 · h)^5.25588` (yükseklik artınca basınç düşer).
   - `elev` değiştiğinde `current.pressure` istasyon basıncına göre yeniden hesaplanmalı.
   - Test: `h=2000` için basınç ~795 hPa civarı.
5. **Rakım tutarlılığı (9.11):**
   - `catalog-1102.ts` tek kaynak; `/dashboard` ve 22-nokta matriste bu kaynaktan oku.
   - URL'deki `elev` parametresi ayrıca belirtilmedikçe katalog değerini kullanır.
6. **Elev ve tz doğrulama (9.12):**
   - `parseElevation`: `-500..5000` m aralığında clamp ve uyarı.
   - `tz`: `Intl.supportedValuesOf("timeZone")` ile doğrula; geçersizse `Europe/Istanbul` (UTC değil).
7. **Rüzgar birimleri (9.13):** `lib/weather-client.ts` dönüştürücüye `m/s`, `knot` ve `mph` ekle; kullanıcı ayarına bağla.
8. **Kümülatif düzleşme (9.14):**
   - `/api/models` içinde `precip168h` hesabı: model kaynaklı zaman serisi değil, aynı veri kopyalanıyorsa veri kaynağı kontrol edilir.
   - Veri yoksa `null` döndür ve UI'da "Veri yok" göster (tekrar eden değer yerine).
9. **Geocode (9.15):**
   - `lib/geocode-server.ts` sıralamasında `admin1`/il eşleşmesi ağırlığını artır; `cc=TR` ile `Bursa` il adı eşleşmesini öne al.
   - Test: `Yenibağlar` + `Bursa` → Osmangazi ilçesi.
10. **Brier (9.16):** Veri kaynağı yoksa sütunu gizle (04 ile uyumlu).

## Kabul kriterleri

- [ ] Invariant testi: `tempMax ∈ [tempMinP10..tempMaxP90]`, `tempMin ∈ [tempMinP10..tempMaxP90]`.
- [ ] Kuru kodda yağış etiketi görünmüyor.
- [ ] Kar yok iken kar kalitesi `null`, kar sınırı metni "Kar beklenmiyor".
- [ ] `elev=2000` → basınç ~795 hPa civarı (hesap ile karşılaştırma).
- [ ] Osmangazi rakımı her yerde aynı.
- [ ] `tz` geçersizken `Europe/Istanbul` fallback.
- [ ] Geocode Yenibağlar + Bursa → Osmangazi.
- [ ] Kilitli 11 Bursa dosyası `[SHA256-OK]`.
- [ ] `tsc`, vitest, build geçiyor.

## Riskler

- Basınç formülü değişikliği tüm hava durumu kartlarını etkiler; bağımsız doğrulama için `scripts/verify-forecast-accuracy.mjs` (`npm run verify:live`) çalıştırılmalı.
- Bursa ile ilgili tahmin mantığı kilitli dosyalarda ise bu pakette değiştirilemez; ayrı karar gerekir.
- P10/P90 hesabı tüm illeri etkiler; tek bir Bursa testi yetmez.

## Doğrulama komutları

```powershell
npm run verify:live
npx vitest run --config vitest.config.mts
node scripts/verify-bursa-immutability.mjs
```

## Bağlantılar

- 03 (geocode ve konum), 04 (dashboard boş sütun), 11 (birim ve çeviri), 10 (önbellek).
