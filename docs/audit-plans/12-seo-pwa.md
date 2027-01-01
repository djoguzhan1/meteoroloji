# Paket 12 — SEO, meta etiketleri ve PWA

**Öncelik:** P2 · **Bölüm:** Denetim 1 (Teknik SEO & Meta, PWA) · **Durum:** Plan

## Bulgular

### SEO ve meta

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 12.1 | `robots.txt` yok | [K] | `public/` ve `app/` içinde yok |
| 12.2 | `sitemap.xml` yok | [K] | Aynı |
| 12.3 | `canonical` yok | [C] | Canlı HTML |
| 12.4 | `og:image` ve `twitter:image` yok | [C] | Canlı HTML |
| 12.5 | `og:url` yok | [C] | Canlı HTML |
| 12.6 | JSON-LD yok | [C] | Canlı HTML |
| 12.7 | Kök URL, parametreli hedef URL ve `/world`, `/dashboard`, `/lab` aynı `<title>` kullanıyor: "ATMOS v5.0 — Sıfır-Sapma Hibrit Meteoroloji, 19-İlçe MGM & Radar" | [C] | Canlı |
| 12.8 | `og:title` ("10-Model + 212-Üye...") ile `<title>` ve ana sayfa alt modül sürümü ("BURSA CRYOSPHERE V6.3") çelişiyor | [C] | Canlı |

**Kod durumu:** `app/layout.tsx` içinde `BURSA_FROZEN_METADATA` (title, description, openGraph) tanımlı; `buildMetadataForLocation` ile il bazlı metadata üretiliyor. Çelişki bu iki yapı arasında.

### PWA

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 12.9 | `<link rel="manifest">` yok | [C] | Canlı |
| 12.10 | `<meta name="theme-color">` yok | [C] | Canlı |
| 12.11 | `apple-touch-icon` yok | [C] | Canlı |
| 12.12 | Service Worker yok (`/sw.js`, `/service-worker.js`) | [C] | Canlı |
| 12.13 | Uygulama kurulabilir değil; soğuk çevrimdışı açılamıyor | [C] | Canlı |

**Not:** Çevrimdışı banner ("Şimdi Güncelle") zaten var (04 ve 08 ile ilişkili); istemci tarafı çevrimdışı farkındalığı mevcut.

## Hedef

- Her rota için doğru `<title>` ve açıklama.
- `canonical`, `og:url`, `og:image`, `twitter:image` dolu.
- JSON-LD (`WebSite` ve gerekiyorsa `WebApplication`).
- `robots.txt` ve `sitemap.xml` sunuluyor (02 paketinde oluşturulur).
- Manifest, theme-color, apple-touch-icon; kurulabilir PWA.
- Service Worker: statik varlıklar önbelleğe alınır, API yanıtları önbelleğe alınmaz (veya kısa süreli), çevrimdışıysa son bilinen veri gösterilir.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 12.1 robots.txt yok | Doğrulandı | `app/` ve `public/` içinde yok |
| 12.2 sitemap.xml yok | Doğrulandı | Aynı |
| 12.3 canonical yok | Doğrulandı | `app/` içinde canonical/alternates tanımı yok |
| 12.4 og:image yok | Doğrulandı (openGraph'ta `images` yok; app/ içinde `twitter` yok) | `openGraph` tanımları var (`app/layout.tsx:39, 91, 108`); `images` alanı olup olmadığı okunmadı |
| 12.5 og:url yok | Doğrulandı (üç openGraph nesnesinde url yok; `metadataBase` yok) | `openGraph` nesnelerinde `url` alanı okunmadı |
| 12.6 JSON-LD yok | Doğrulandı | `application/ld+json` yok |
| 12.7 Aynı title | Kısmen | Kök layout `generateMetadata` ile konuma göre başlık üretiyor (`app/layout.tsx:81-86`); rotalar ayrı metadata tanımlamıyor |
| 12.8 og:title ile title çelişkisi | Doğrulandı | `BURSA_FROZEN_METADATA.title` ("ATMOS v5.0 — Sıfır-Sapma…") ve `openGraph.title` ("ATMOS v5.0 — 10-Model + 212-Üye…") ayrı tanımlı (`app/layout.tsx:39-47`) |
| 12.9 manifest yok | Doğrulandı | `app/manifest.*` yok |
| 12.10 theme-color yok | Doğrulandı | `themeColor` tanımı yok |
| 12.11 apple-touch-icon yok | Doğrulandı | Dosya yok |
| 12.12 Service Worker yok | Doğrulandı | `serviceWorker` referansı yok; `public/` yalnızca `audio`, `geo` |

## Uygulama adımları

1. **Başlık ve açıklama çelişkisi (12.7, 12.8):**
   - Her rota için `metadata` ayrı: `/world` → "Dünya Radar Görünümü | ATMOS", `/dashboard` → "Gösterge Paneli | ATMOS", `/lab` → "Lab | ATMOS", `/play` → "Oyun | ATMOS".
   - Kök: "ATMOS — Hibrit Meteoroloji, Bursa ve Türkiye". `og:title` ile `title` aynı kaynaktan.
   - Bursa başlığı (`BURSA_FROZEN_METADATA`) kararı kullanıcıdan alınır (bkz. 11).
   - Alt modül sürümü ("BURSA CRYOSPHERE V6.3") başlıkta değil, yalnızca arayüzde.
2. **Canonical ve og:url (12.3, 12.5):**
   - `metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://atmos-meteoroloji.vercel.app")`.
   - Canonical: parametresiz yol (`/`). `?lat=…&lon=…` parametreleri canonical'a girmez (tekrar içerik önlenir).
3. **OG/Twitter görseli (12.4):**
   - `app/opengraph-image.tsx` (Next.js dosya tabanlı OG) veya statik `public/og.png` (1200×630).
   - Görsel kaynağı kararı: bkz. Kararlar.
4. **JSON-LD (12.6):**
   - Kök layout içinde `<script type="application/ld+json">` ile `WebSite` ve `Organization` yapısı. Kullanıcı verisi içermez (gizlilik).
5. **Robots ve sitemap:** 02 paketinde oluşturulur; burada yalnızca sitemap'e yeni rotalar eklenir.
6. **Manifest (12.9):** `app/manifest.ts`: `name: "ATMOS Hava"`, `short_name: "ATMOS"`, `start_url: "/"`, `display: "standalone"`, `theme_color` ve `background_color` koyu tema tonu, ikonlar 192/512 px.
7. **Theme-color ve apple-touch-icon (12.10, 12.11):** `metadata.themeColor` ve `app/apple-icon.png` (180×180). 02'de oluşturulan ikon varlıkları kullanılır.
8. **Service Worker (12.12, 12.13):**
   - `public/sw.js` veya `app/sw.ts` yerine Serwist/Workbox tercih edilir. Kurulum kararı: bkz. Kararlar.
   - Önbellek stratejileri:
     - Statik varlıklar (`/_next/static/`, fontlar, ikonlar): cache-first.
     - `/api/*`: network-first, 10 sn timeout, başarısızsa son önbellek (çevrimdışı gösterim).
     - Sayfa HTML'i: network-first.
   - Önbellek boyut sınırı ve sürüm anahtarı (`atmos-v5-<hash>`).
   - Sürüm değişince eski önbellek temizlenir.
9. **Çevrimdışı deneyim:** Mevcut çevrimdışı banner'ı SW önbelleğiyle uyumlu olmalı ("Son bilinen veri" etiketi).

## Kabul kriterleri

- [ ] Her rotanın `<title>` değeri farklı ve rotaya uygun.
- [ ] `og:title` ve `<title>` çelişmiyor.
- [ ] `canonical` ve `og:url` dolu, parametresiz.
- [ ] `og:image` ve `twitter:image` 200 dönüyor, 1200×630.
- [ ] JSON-LD geçerli (Google Rich Results test).
- [ ] `/manifest.webmanifest` 200 dönüyor; Lighthouse "installable" geçiyor.
- [ ] `theme-color` meta ve apple-touch-icon mevcut.
- [ ] SW kayıtlı; çevrimdışıyken ana sayfa açılıyor ve son veri gösteriliyor.
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- SW yanlış yapılandırılırsa eski sürüm kullanıcıda takılabilir; sürüm değişimi ve `skipWaiting` dikkatli yapılmalı.
- API yanıtlarının SW ile önbelleğe alınması, 10 (önbellek) ile çakışabilir; `no-store` yanıtlar SW'de önbelleğe alınmamalı.
- CSP (01) ile SW ve worker kuralları uyumlu olmalı (`worker-src 'self' blob:`).

## Kararlar

- **OG görseli:** Hazır bir görsel var mı, yoksa oluşturulsun mu?
- **Service Worker aracı:** Serwist (önerilen) veya elle yazılmış `sw.js`?
- **Başlık:** Bkz. 11.

## Doğrulama komutları

```powershell
curl.exe -s https://atmos-meteoroloji.vercel.app/ | Select-String "canonical|og:image|application/ld\+json"
curl.exe -I https://atmos-meteoroloji.vercel.app/manifest.webmanifest
npm run build
```
Lighthouse: PWA ve SEO kategorileri.

## Bağlantılar

- 02 (robots, sitemap, ikonlar), 01 (CSP worker-src), 10 (önbellek), 11 (başlık kararı).
