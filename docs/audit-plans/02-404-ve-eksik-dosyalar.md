# Paket 02 — 404 sızıntısı ve eksik uygulama dosyaları

**Öncelik:** P0 · **Bölüm:** Denetim 1 (Mimari, SEO, 404, PWA) · **Durum:** Plan

## Bulgular

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 2.1 | 404 yanıtları ~991 KB uygulama verisi (initialBundle) dönüyor | [C] | Canlı: `/robots.txt`, `/sitemap.xml`, `/manifest.json`, `/sw.js`, `/favicon.ico`, `/apple-touch-icon.png`, olmayan rotalar |
| 2.2 | Kök layout her istekte meteoroloji verisini çekiyor | [K] | `app/layout.tsx` içinde `fetchWeatherBundle` import ve çağrı |
| 2.3 | `app/not-found.tsx` yok | [K] | `ls app/not-found.tsx` → yok |
| 2.4 | `app/error.tsx` ve `app/global-error.tsx` yok | [K] | `ls app/error.tsx app/global-error.tsx` → yok |
| 2.5 | `robots.txt`, `sitemap.xml`, `manifest` yok | [K] | `public/` yalnızca `audio` ve `geo` içeriyor; `app/` içinde `robots`/`sitemap` dosyası yok |
| 2.6 | `favicon.ico` ve `apple-touch-icon.png` yok (yalnızca `app/icon.svg`) | [K] | `app/` içinde yalnızca `icon.svg` |
| 2.7 | 404 sayfası `cache-control: no-store`, `x-vercel-cache: MISS` | [C] | Canlı başlıklar |

## Kök neden

Kod tarafı doğrulandı: `app/layout.tsx:144` içinde `fetchWeatherBundle(initialLocation)` koşulsuz çağrılıyor ve sonucu `initialBundle` olarak HTML'e geçiyor.

Doğrulanmayan kısım: 404 yanıtlarının bu kök layout'u çalıştırıp çalıştırmadığı. Bu, Next.js'in eşleşmeyen yollarda kök layout'u render etmesine dayanan bir açıklama; bu projede yerel `npm run build` + `npm run start` ile 404 HTML boyutu ölçülmeden kesinleşmiş sayılmaz. İlk adım bu ölçüm olmalı.

## Hedef

- 404 yanıtı birkaç KB (yalnızca Türkçe hata sayfası).
- Tüm standart dosyalar (`robots.txt`, `sitemap.xml`, `manifest`, `favicon.ico`, `apple-touch-icon`) 200 dönüyor.
- Ana sayfa ve mevcut rotalar davranışında değişiklik yok.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| `fetchWeatherBundle` kök layout'ta koşulsuz çağrılıyor | Doğrulandı | `app/layout.tsx:144` |
| `app/not-found.tsx` yok | Doğrulandı | Dosya yok |
| `app/error.tsx`, `app/global-error.tsx` yok | Doğrulandı | Dosya yok |
| `robots`, `sitemap`, `manifest` yok | Doğrulandı | `app/` ve `public/` içinde yok (`public/`: `audio`, `geo`) |
| `favicon.ico`, `apple-touch-icon.png` yok | Doğrulandı | `app/` içinde yalnızca `icon.svg` |
| 404'te ~991 KB sızıntı | Doğrulandı (yerel üretim build'i) | `npm run build` + `next start -p 3006`: `/olmayan-rota` 404, 1,010,319 B; `/robots.txt`, `/sitemap.xml`, `/manifest.json`, `/sw.js`, `/favicon.ico`, `/apple-touch-icon.png` 404, ~1,010,3xx B. 404 gövdesinde `initialBundle` (4 geçiş) ve `hourlySoundings` bulundu |
| 404'te kök layout'un çalışması | Doğrulandı (sonuç) | Aynı boyutta gövde; kök layout veriyi 404'e taşıyor |
| Ana sayfa HTML | Ölçüldü | `/` 1,190,280 B (canlıda 1.15 MB ile uyumlu) |
| Gzip | Ölçüldü | 404 gzip ile 79,387 B; uygulamada sıkıştırma var ama ham boyut 1 MB |
| Canlı 404 | Ölçüldü (canlı, tek ölçüm) | `https://atmos-meteoroloji.vercel.app/olmayan-rota`: 404, 974,804 B. Canlı ana sayfa: 200, 1,152,877 B (yerel 1,190,280 B ile aynı büyüklük) |

## Uygulama adımları

1. **Veri çekimini kökten çıkar:**
   - `app/layout.tsx` yalnızca shell (fontlar, `AppShell`, temel metadata) yapsın.
   - `fetchWeatherBundle` çağrısını `app/page.tsx`, `app/world/`, `app/dashboard/`, `app/lab/`, `app/play/` rotalarındaki kendi layout/page dosyalarına taşı. Bu, `WeatherProvider`'ın da nereye konacağını belirler.
   - Alternatif (daha az kırıcı): `app/layout.tsx` içinde çağrıyı sadece rota eşleşmesi varsa yap. Bu, `headers()` üzerinden `x-atmos-pathname` okunarak yapılabilir; ancak önce 2-3 rotada test edilmeli.
   - **Karar:** Hangi yaklaşım? Öneri: rota bazlı layout (daha temiz).
2. **`app/not-found.tsx`:** Türkçe metin, ana sayfaya link, veri çekmeyen hafif bileşen.
3. **`app/error.tsx` ve `app/global-error.tsx`:**
   - `"use client"` ile, Türkçe mesaj, "Yeniden dene" (`reset`) butonu.
   - `global-error.tsx` kendi `<html><body>` yapısını taşımalı.
   - Bu dosyalar 08 (ErrorBoundary) paketiyle ortak tanımlanır.
4. **`app/robots.ts`:** `allow: "/"`, `sitemap: "https://atmos-meteoroloji.vercel.app/sitemap.xml"` (alan adı Vercel ortamına göre ortam değişkeninden alınmalı).
5. **`app/sitemap.ts`:** Statik rotalar (`/`, `/world`, `/dashboard`, `/lab`, `/play`). Dinamik il/ilçe sayfaları yoksa eklenmez.
6. **`app/manifest.ts`:** Ad, kısa ad, `start_url`, `display: standalone`, ikonlar. 12 ile birlikte tamamlanır.
7. **Favicon ve apple-touch-icon:**
   - `app/favicon.ico` ve `app/apple-touch-icon.png` eklenebilir; Next.js bunları otomatik servis eder.
   - İkon dosyaları yoksa `icon.svg` PNG'ye dönüştürülür (ImageMagick veya benzeri).
   - Bu varlıklar için ayrı bir kaynak gerekiyor: **Karar:** mevcut logodan mı üretilsin?

## Kabul kriterleri

- [ ] `curl -s -o /dev/null -w "%{size_download}" https://<preview>/olmayan-rota` → birkaç KB (< 20 KB hedef).
- [ ] `/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest` (veya `/manifest`) 200 dönüyor.
- [ ] `/favicon.ico` ve `/apple-touch-icon.png` 200 dönüyor.
- [ ] Ana sayfa `/`, `/world`, `/dashboard`, `/lab`, `/play` davranışı değişmedi (canlı karşılaştırma).
- [ ] Hata sayfası Türkçe, "Ana sayfaya dön" linki çalışıyor.
- [ ] `npm run build` geçiyor; tüm sayfalar statik/dinamik olarak derleniyor.
- [ ] Bursa kilidi ve diğer kapılar geçiyor.

## Riskler

- Veri çekimini taşımak `WeatherProvider` hiyerarşisini değiştirir; `components/**` ve `context/**` dosyalarına dokunulmadan yapılmalı (RED-05).
- Bursa metadata'sı (`BURSA_FROZEN_METADATA`) kök layout'ta; 11 kilitli dosya bu değildir, ama başlık davranışı korunmalı (bkz. 11).

## Doğrulama komutları

```powershell
curl.exe -s -o NUL -w "%{size_download}`n" https://atmos-meteoroloji.vercel.app/olmayan-rota
curl.exe -I https://atmos-meteoroloji.vercel.app/robots.txt
npm run build
```

## Bağlantılar

- 01 (CSP nonce), 08 (error.tsx), 12 (manifest ve ikonlar), 10 (payload küçültme).
