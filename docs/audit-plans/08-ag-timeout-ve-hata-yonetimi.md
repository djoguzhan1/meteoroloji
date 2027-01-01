# Paket 08 — Ağ timeout, ErrorBoundary ve hata yönetimi

**Öncelik:** P1 · **Bölüm:** Denetim 2 (API) ve 7 (Uç durumlar) · **Durum:** Plan

## Bulgular

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 8.1 | `/api/weather`, `/api/models`, `/api/geocode` istemci çağrılarında `AbortSignal.timeout` yok; asılı ağda yükleme süresiz | [C] | Denetim; kod araması yapılacak |
| 8.2 | Uygulama seviyesinde ErrorBoundary / `error.tsx` yok | [K] | `app/error.tsx` yok (02 ile ortak) |
| 8.3 | `/api/geocode` 500/429 yanıtında `catch{}` hatayı sessizce yutuyor | [C] | Denetim |
| 8.4 | URL'deki `city` parametresinde uzunluk sınırı ve temizleme yok; `<script>alert(1)</script>` doğrudan `initialLocation.name` olarak kabul ediliyor (XSS çalışmıyor, JSON-escaped) | [C] | Denetim |
| 8.5 | `/api/weather`, `/api/models` ve `/api/reverse-geocode` hata mesajları farklı ("Geçersiz koordinat parametreleri." vs "Geçersiz koordinat.") | [C] | Canlı |
| 8.6 | Güçlü yön (korunacak): hızlı şehir değiştirmede `AbortController` + epoch doğrulaması; localStorage stale fallback; geri sayımlı "Yeniden Dene" | [C] | Denetim (olumlu) |

**Kod durumu (okundu):** `lib/bursa-mesh.ts` ve `lib/bursa-microgrid-2d.ts` sunucu tarafında `AbortSignal.timeout(timeoutMs)` kullanıyor. İstemci tarafındaki `context/WeatherContext.tsx` ve `components/*` fetch çağrılarında `AbortController` iptali var, ancak `AbortSignal.timeout` ve zaman aşımına bağlı `setTimeout`→`abort` yok (doğrulandı: `WeatherContext.tsx` içinde yalnızca yeniden deneme ve rozet zamanlayıcıları var).

## Hedef

- Her dış/iç istekte zaman aşımı (`AbortSignal.timeout`).
- Render hatasında Türkçe kurtarma ekranı (ErrorBoundary).
- Sessiz hata yok: kullanıcı hatayı ve yeniden denemeyi görür.
- Tüm API uç noktaları aynı hata şeklini döner.
- `city` girdisi temizlenmiş ve sınırlı.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 8.1 İstemci fetch'lerinde timeout yok | Doğrulandı | `AbortSignal.timeout` ve timeout `setTimeout` yok (`context/WeatherContext.tsx`, `components/*`) |
| 8.2 `error.tsx` yok | Doğrulandı | Dosya yok |
| 8.2 Uygulama geneli ErrorBoundary yok | Çelişkili (kapsamlı) | `components/StormScene.tsx:19-26` `WebGLErrorBoundary` (yalnızca WebGL sahnesi), kullanım `:817, :853`. Uygulama geneli bir sınır ve `components/ErrorBoundary.tsx` yok |
| 8.3 Sessiz geocode hatası | Doğrulandı | `components/CitySearch.tsx:425` `if (!res.ok) return;` — HTTP 429/500'de mesaj gösterilmeden çıkılıyor; `catch {}` `CitySearch.tsx:431-432`, `CommandPalette.tsx:448-449` yalnızca iptal/ağ hatası. `app/api/geocode/route.ts` içinde `catch` yok |
| 8.4 `city` için sanitizasyon yok | Doğrulandı | `lib/location-url.ts:196` yalnızca `.trim()` |
| 8.4 XSS çalışmıyor | Kısmen | React metni kaçırır; denetimdeki JSON-escape gözlemi canlıda alındı |
| 8.5 Farklı hata mesajları | Doğrulandı | 03 dosyasındaki tabloya bakın |
| 8.6 AbortController + epoch | Doğrulandı | `context/WeatherContext.tsx:666, 702, 1052, 1265` |

## Uygulama adımları

1. **Timeout (8.1):**
   - İstemci fetch'lerini bul: `rg -n "fetch\(" context lib components`.
   - Her çağrıya `signal: AbortSignal.timeout(TIMEOUT_MS)` ekle. Önerilen değerler: `/api/weather` 15 sn, `/api/models` 12 sn, `/api/geocode` 8 sn.
   - `AbortError` (timeout) ile normal hata ayrımı: timeout'ta "Bağlantı yavaş; yeniden denenecek" mesajı.
   - Sabitler `lib/client-timeouts.ts` gibi tek yerde.
2. **ErrorBoundary (8.2):**
   - `app/error.tsx` ve `app/global-error.tsx` (02 paketinde oluşturulur): Türkçe metin, `reset` butonu.
   - Ek olarak bölüm bazlı sınır (ör. radar, 3D sahne) için `components/ErrorBoundary.tsx` (client component, class tabanlı). 3D sahne crash'i tüm sayfayı düşürmesin.
3. **Sessiz geocode hatası (8.3):**
   - `catch{}` yerine `catch (err)` ile durum kodu ayır: 429 → "Çok fazla istek; biraz sonra deneyin"; 500 → "Konum servisi geçici olarak kullanılamıyor".
   - Kullanıcıya küçük bir uyarı (toast veya inline).
4. **City temizleme (8.4):**
   - `lib/location-url.ts` içinde `sanitizeCityQuery(input)`: en fazla 80 karakter, kontrol karakterleri ve `<>` çıkarılır, trim edilir.
   - Sunucu tarafında (`resolveInitialServerLocation`) aynı fonksiyon uygulanır.
   - React zaten metni kaçırdığı için XSS riski yok; yine de uzunluk ve temizlik gerekli.
5. **Hata şekli (8.5):** Ortak `lib/api-errors.ts`: `{ error: { code, message } }` yapısı ve tek Türkçe mesaj sözlüğü. Üç API route bunu kullanır. 03 paketiyle birlikte uygulanır.

## Kabul kriterleri

- [ ] Ağ kesilince (DevTools'ta "Offline" veya yavaş ağ) yükleme 15 sn içinde hata/yeniden deneme durumuna geçiyor.
- [ ] Render hatası bilinçli tetiklenince Türkçe kurtarma ekranı görünüyor ve "Yeniden dene" çalışıyor.
- [ ] 3D sahne hatası sayfanın geri kalanını düşürmüyor.
- [ ] 429/500 geocode yanıtında kullanıcı mesaj görüyor.
- [ ] `city` 80 karakterden uzunsa kesiliyor; `<script>` içeriği metin olarak kalıyor.
- [ ] Üç API'nin geçersiz koordinat mesajı aynı.
- [ ] Bursa kilidi, `tsc`, vitest, build geçiyor.

## Riskler

- Timeout değerleri çok kısa olursa yavaş ağda (mobil) normal yanıtlar kesilebilir; değerler ölçümle belirlenmeli (`/api/weather` ortalama 240 ms, ama soğuk başlangıç daha uzun olabilir).
- ErrorBoundary hataları gizlememeli; `console.error` ile loglanmalı.

## Doğrulama komutları

```powershell
rg -n "fetch\(" context lib components
npx vitest run --config vitest.config.mts
```

## Bağlantılar

- 02 (error.tsx), 03 (mesaj tutarlılığı), 10 (timeout ve önbellek), 07 (paylaş hatası).
