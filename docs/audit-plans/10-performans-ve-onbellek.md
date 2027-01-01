# Paket 10 — Performans, payload, önbellek ve çalışma zamanı

**Öncelik:** P1 · **Bölüm:** Denetim 1 (RSC payload), 2 (API payload), 9 (Performans) · **Durum:** Plan

## Bulgular

### SSR ve RSC payload

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 10.1 | İlk HTML ham 1.15 MB (br 86.6 KB); 939.7 KB inline `self.__next_f.push` RSC verisi (hourly 645 KB, hourlySoundings 135.6 KB) | [C] | Canlı |
| 10.2 | `/play` dahil alt rotalar ~965 KB–1.02 MB HTML indiriyor | [C] | Canlı |
| 10.3 | `<body>` başında `BAILOUT_TO_CLIENT_SIDE_RENDERING` şablonu ve 21 adet `$undefined` RSC belirteci | [C] | Canlı |

### API

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 10.4 | `/api/weather` ham 981 KB (br 62.6 KB, 240 ms) | [C] | Canlı |
| 10.5 | `/api/models` ham 243 KB (198 ms) | [C] | Canlı |
| 10.6 | HTTP/1.1 istemcilerinde (urllib) büyük yanıtlar `IncompleteRead` ile kesiliyor; curl HTTP/2 ile tam alındı | [C] | Denetim |
| 10.7 | `/api/weather` için `s-maxage` yok (DÜZELTİLDİ: koşullu) | [K] | `app/api/weather/route.ts:245-247`: tam canlı yanıt `public, s-maxage=60, stale-while-revalidate=120`; değilse `no-store`. `X-RateLimit-*` başlığı ve rate-limit mekanizması bulunamadı |
| 10.8 | `/api/*` uç noktalarında `Cache-Control: public` var ama `s-maxage`/`max-age` yok | [C] | Canlı |

**Kod durumu:** `app/api/geocode/route.ts:26` ve `app/api/models/route.ts:202` `s-maxage` kullanıyor. `app/api/models/route.ts:24` ve `app/api/radar/route.ts:67` `no-store`. Yani önbellek politikası tutarsız; `/api/weather` için `rg -n "Cache-Control" app/api/weather` ile doğrulanmalı.

### İstemci

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 10.9 | WebGL `ReadPixels` darboğazı: 10 sn'de 45 uzun görev (>50 ms), en uzun 476 ms, toplam blokaj 6.713 ms, 4× GPU stall, 2× yazılımsal WebGL uyarısı | [C] | Canlı CDP |
| 10.10 | Lazy tanımlı `69acab22d893aab0.js` (665.4 KB raw Three.js) ve `10320262366bbb4f.js` (176.7 KB raw R3F) açılışta indiriliyor | [C] | Canlı |
| 10.11 | İlk 10 sn'de 26 istek, 889.5 KB br (~3.35 MB ham); 6 adet `.woff2` (224.6 KB) zorla preload | [C] | Canlı |
| 10.12 | FCP 876 ms, LCP 1524 ms, CLS 0.050 (iyi), TTFB 388 ms, JS heap 14.96 MB, 0 ağ hatası | [C] | Canlı (olumlu; korunacak) |

## Hedef

- HTML ve RSC payload'ı ilk ekranın ihtiyacı kadar (hedef: < 300 KB ham HTML).
- API yanıtları gerekli alanlar ve önbellek başlığıyla (`s-maxage`).
- Three.js ve R3F yalnızca 3D sahne görüldüğünde yüklenir.
- Fontlar yalnızca kullanılan ağırlıklar, zorla preload yok.
- WebGL döngüsü 10 sn'de 10 uzun görevin altına iner.
- Mevcut LCP/CLS/FCP korunur (regresyon yok).

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 10.7 `/api/weather` s-maxage | Düzeltildi | Koşullu: tam canlıysa `s-maxage=60` var (`route.ts:246`) |
| 10.8 Önbellek politikası tutarsız | Doğrulandı | `app/api/geocode/route.ts:26` s-maxage; `app/api/models/route.ts:24` no-store; `app/api/radar/route.ts:67` no-store |
| Rate limit yok | Doğrulandı | Rate-limit başlığı ve mekanizması bulunamadı |
| 10.9 Kodda readPixels | Doğrulandı | Repo genelinde (node_modules, .next, docs hariç) `readPixels` yok; `LiveRadarMap.tsx` ve `WorldView.tsx` dahil. Darboğazın kaynağı bağımlılıkta olabilir; profiler izi gerekli |
| 10.9 ReadPixels darboğazı | Tekrar üretilemedi (bu makine) | Kodda `readPixels` çağrısı yok (`components/`, `lib/`). Tarayıcıda WebGL prototipine sayaç eklenip 10 sn ölçüldü: `/world` (Radar sekmesi ve 3D Küre sekmesi) ve `/` için `readPixels` = 0, uzun görev (>50 ms) = 0. Ekran kartı: ANGLE / Intel UHD (Direct3D11), WebGL 2.0. Frame: `/` 261, `/world` 269 (10 sn). Denetimdeki 45 uzun görev ve ReadPixels stall'u yazılımsal WebGL ortamında görülmüş olabilir; bu ortam denetimde kullanılan yazılımsal GL'i taklit etmedi |
| 10.9b Yazılımsal WebGL (SwiftShader) ölçümü | Kısmen tekrar üretildi | Headless Chrome 159, `--use-angle=swiftshader --enable-unsafe-swiftshader`, renderer: `SwiftShader Device (Subzero)`. 10 sn: `/` 91 frame, `/world` 54, `/dashboard` 93, `/lab` 94, `/play` 4 frame. Her sayfada readPixels = 0 ve uzun görev (>50 ms) = 0. Yani frame düşüşü (özellikle `/play`) var ama bu, ana iş parçacığında uzun görev olarak `PerformanceObserver`'da görünmüyor ve readPixels ile ilişkilendirilemedi. Denetimdeki 45 uzun görev ve 6.713 ms blokaj yeniden üretilmedi |
| 10.9c `/play` yazılımsal GL'de kare hızı | Ölçüldü (yerel, SwiftShader) | 10 sn'de 4 kare |
| 10.9d `/play` kare hızının kodda kaynağı | Kod doğrulandı (nedensellik ölçülmedi) | `components/CumulusGameView.tsx:871, 789`: `initialShowIntro` varsayılanı `true`, yani /play açılışta 3D intro ile başlar. Intro aktifken 2D oyun döngüsü durur (`:1248`), ama `components/CumulusIntro3D.tsx:1420, 1708, 1711`'deki THREE `animate` döngüsü her kare `composer.render(dt)` çağırır (bloom ve efekt geçişleri, `:1203-1227`). Intro tamamlanması yalnızca dalış dizisinin sonunda (`:1509`) `onComplete` ile olur, yani kullanıcı ilerletene kadar bu döngü boşta da tam maliyetle çalışır. Yazılımsal WebGL'de 4 kare ile uyumlu. Bu, koddan çıkan olasılıklı açıklama; intro'yu atlayıp ölçümle doğrulanmadı (atlama parametresi yok) |
| 10.10 Three/R3F açılışta iniyor | Doğrulandı (tarayıcı, yerel build) | Ana sayfa yüklemesinde `69acab22d893aab0.js` 681,406 B decoded / 170,356 B transfer ve `10320262366bbb4f.js` 180,905 B decoded / 57,221 B transfer, başlangıç 536 ms'de `initiatorType: script` ile yükleniyor (kullanıcı etkileşimi yok). Yani denetimin "açılışta iniyor" gözlemi doğru |
| 10.10a Ana sayfa JS toplamı (tarayıcı) | Ölçüldü | Sayfa yüklemesindeki JS ve CSS dosyaları toplam ~1.2 MB decoded; 10.10'daki iki chunk bunun yaklaşık yarısı |
| 10.11 Zorla `.woff2` preload | Yanlış (kodda elle preload yok; `link` başlatıcısı `next/font` olabilir) | 6 woff2 `initiatorType: link` ile yükleniyor, toplam 224,224 B decoded (denetimle aynı). Kaynak kodda `<link rel=preload>` yok; `link` başlatıcısı `next/font` çıktısı olabilir, bu kesinleşmedi |
| 10.1 Ana sayfa HTML boyutu | Ölçüldü (yerel) | `/` 1,190,280 B ham; canlıda 1.15 MB ile uyumlu |
| 10.2 Alt rotalar | Ölçüldü (yerel) | `/world` 1,047,915 B; `/dashboard` 1,055,472 B; `/lab` 1,030,853 B; `/play` 998,783 B |
| 10.3 Bailout şablonu, `$undefined` | Doğrulanmadı (kaynakta yok, üretilen HTML'de aranmalı) | `BAILOUT_TO_CLIENT` kaynakta geçmiyor; `ssr:false` dinamik importlar `AppShell.tsx:43-48`, `WorldView.tsx:107-116`, `CapeLabView.tsx:60`, `CumulusGameView.tsx:83`, `PlayPageClient.tsx:6`'da. Üretilen HTML incelemesi gerekli |
| 10.4 `/api/weather` ham boyut | Ölçüldü (yerel) | 1,004,883 B (denetimdeki 981 KB ile aynı büyüklük). İlk istek 9.4 sn (soğuk), sonraki iki istek 0.02–0.04 sn. Canlı (tek ölçüm): 1,017,932 B, 9.7 sn |
| 10.4a `/api/weather` gzip | Ölçüldü (yerel) | `Accept-Encoding: gzip` ile boyut değişmedi (1,004,883 B). Bu yanıt sıkıştırılmamış geliyor; Vercel tarafında br sıkıştırması ayrıca doğrulanmalı |
| 10.4b `/api/weather` önbellek başlığı | Ölçüldü (yerel) | `x-atmos-freshness: degraded` ve `cache-control: no-store, must-revalidate`. Yani yerelde yanıt "degraded" olduğu için `s-maxage` verilmiyor. `s-maxage` yalnızca tam canlı (`isFullyLive`) yanıtta var |
| 10.5 `/api/models` ham boyut | Ölçüldü (yerel) | 243,233 B; 0.11 sn; `cache-control: public, s-maxage=120, stale-while-revalidate=240`; gzip ile boyut değişmedi |
| 10.5a `/api/geocode` | Ölçüldü (yerel) | 2,884 B |
| 10.5b `/api/reverse-geocode` | Ölçüldü (yerel) | 204 B |
| 10.6 HTTP/1.1 kesilme | Doğrulanmadı | Bu turda HTTP/1.1 istemcisi ile tekrar test edilmedi |
| 404 gövdesi aynı veriyi taşıyor | Doğrulandı (yerel) | 404 gövdesinde `initialBundle` ve `hourlySoundings` var (bkz. 02) |
| 10.12 LCP/FCP/CLS | Canlıda gözlendi | Korunacak, değişiklik sonrası yeniden ölçülecek |

## Uygulama adımları

1. **RSC payload (10.1–10.3):**
   - Büyük verileri (`hourly`, `hourlySoundings`) istemciye sunucu bileşeninden doğrudan geçirmek yerine ilk render'da yalnızca özet (`current`, `daily` ilk 7 gün) gönder.
   - Saatlik ve sondaj verisini istemci tarafında `/api/weather` ile lazy çek (`useEffect` veya SWR tarzı).
   - `$undefined` belirteçleri: serileştirilemeyen değerler (`undefined` alanlar) `null` ile değiştirilir veya alan çıkarılır.
   - Bu, 02 paketindeki kök layout değişikliğiyle birlikte yapılır.
2. **API payload (10.4, 10.5):**
   - `/api/weather` yanıtında kullanılmayan alanları (debug, ham model çıktıları) kaldır; bir `?fields=` parametresi veya iki ayrı uç nokta (`/api/weather/summary`, `/api/weather/hourly`) düşünülebilir.
   - Hedef: ham 981 KB → 300 KB altı. Ölçüm için `rg` ile yanıt alanlarının kullanım oranı çıkarılır.
3. **Önbellek (10.7, 10.8):**
   - `/api/weather` için `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` (`app/api/weather/route.ts`).
   - `/api/models` ve `/api/radar` için `no-store` yerine `s-maxage` (canlı veri değilse).
   - Tüm `/api/*` için tutarlı başlık politikası tek yardımcıda: `lib/api-cache.ts`.
4. **HTTP/1.1 uyumluluğu (10.6):** Büyük yanıt boyutu küçültülünce sorun azalır. Ayrıca `Content-Length` ve `Content-Encoding: br` doğru gönderildiği curl ile kontrol edilir.
5. **Three.js lazy (10.10):**
   - 3D sahne bileşenleri (`components/HeroSceneView.tsx`, `components/GlobeScene.tsx`) için `next/dynamic(() => import(...), { ssr: false, loading: ... })`.
   - Sahne yalnızca görünür alanda mount edilir (IntersectionObserver).
6. **Font preload (10.11):** `next/font` zaten `display: swap` kullanıyor. Elle eklenen `Link` preload başlıkları kaldırılır; yalnızca ilk ekranda kullanılan 1–2 ağırlık preload edilir.
7. **WebGL ReadPixels (10.9):**
   - `components/LiveRadarMap.tsx` ve `components/WorldView.tsx` içinde `readPixels` çağrılarını `requestAnimationFrame` yerine en fazla 4 Hz ile throttle et.
   - Yazılımsal WebGL tespitinde (`WEBGL_debug_renderer_info` renderer "SwiftShader" veya "llvmpipe") statik fallback.
8. **Korunacak değerler (10.12):** Her değişiklik sonrası LCP, FCP, CLS ölçümü tekrarlanır; regresyon varsa geri alınır.

## Kabul kriterleri

- [ ] İlk HTML ham boyutu < 300 KB (hedef), `curl` ile ölçüm.
- [ ] `/api/weather` ham yanıt < 300 KB.
- [ ] `/api/weather` yanıtında `Cache-Control` içinde `s-maxage` var.
- [ ] Three.js chunk'ı açılışta yüklenmiyor (DevTools ağ paneli).
- [ ] Zorla preload olan font sayısı ≤ 2.
- [ ] 10 sn CDP ölçümünde uzun görev ≤ 10, toplam blokaj < 1.500 ms.
- [ ] LCP ≤ 1.600 ms, CLS ≤ 0.1 (mevcut değerler korunur).
- [ ] Bursa kilidi, tsc, vitest, build geçiyor.

## Riskler

- RSC payload değişikliği 02 ve 08 ile çakışabilir; sıra önemli.
- Yanıt alanlarını kaldırmak, istemci tarafı bileşenlerini kırabilir; alan kullanım taraması yapılmadan kaldırılmamalı.
- Önbellek `s-maxage` canlı veri gecikmesi yaratabilir; 60 sn'lik değer kullanıcıya bildirilmeli (karar).

## Karar

- **Rate limit:** Upstash mı, Vercel mi, route içi sayaç mı? (Projede Upstash izleri var: "atmos-v5-faz-a-upstash-bulut-kasa".) Öneri: Upstash.

## Doğrulama komutları

```powershell
curl.exe -s -o NUL -w "%{size_download}`n" https://atmos-meteoroloji.vercel.app/
curl.exe -s -o NUL -w "%{size_download}`n" https://atmos-meteoroloji.vercel.app/api/weather?lat=40.18&lon=29.06
npm run build
npm run verify:live
```

## Bağlantılar

- 02 (kök layout), 08 (timeout), 09 (verinin kendisi), 12 (manifest ve SW önbelleği).
