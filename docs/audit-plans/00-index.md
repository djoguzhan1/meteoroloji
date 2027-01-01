# ATMOS — Canlı Denetim Düzeltme Planları (Dizin)

**Kaynak:** atmos-meteoroloji.vercel.app canlı denetimi (5 rota, 5 çözünürlük, HTTP/API testleri, bundle incelemesi). Karar: RED-FAIL (Koşullu NO-GO).
**Kapsam:** Denetimdeki tüm maddeler 13 pakete ayrıldı. Hiçbir madde atlanmadı; her paket kendi dosyasında.

## Ortak kurallar (her paket için geçerli)

1. **Sıra:** Paketler `01` → `13` sırasıyla değil, dosyaların "Öncelik" alanına göre yapılır. Önerilen sıra aşağıda.
2. **Kırmızı çizgiler (`AGENTS.md`):**
   - 11 SHA-256 kilitli Bursa dosyası (`lib/provinces/bursa-vault-guard.ts` vb.) tek bayt değişemez. Her değişiklikten sonra `node scripts/verify-bursa-immutability.mjs` → `[SHA256-OK]` olmalı.
   - `components/**` ve `context/**` sunucu modüllerini (`cloud-kv`, `synoptic-cube`, `open-meteo-client`, `prewarm-engine`, `province-stencil`, `snapshot-store`, `state-ledger`, `specs/`, `emos-weights`, `catalog-1102`, `mgm-national-live`, `registry`) import edemez.
   - 81 il / 973 ilçe izolasyonu ve `|Δelev| > 65 m` rakım sınırı korunur.
3. **Zorunlu doğrulama kapıları (her paket sonunda):**
   - `node scripts/verify-bursa-immutability.mjs`
   - `npx tsc --noEmit`
   - `npx vitest run --config vitest.config.mts`
   - `npm run build`
4. **Depo durumu:** Depoda denetim başlangıcında 52 dosyada commitlenmemiş değişiklik vardı. Her paket, başka bir paketin WIP değişikliklerini ezmeyecek şekilde, değişen dosya listesi çıkarılarak başlatılmalı.
5. **Kapanış döngüsü (`AGENTS.md`):** Paket bitince kullanıcıdan denetim izni istenir; A'dan Z denetim `0 açık · 0 hata · 0 atlanan` olmadan paket KAPANMAZ.

## Uygulama durumu (son tur)

Uygulanan ve doğrulanan değişiklikler (tsc ✓, build ✓, Bursa SHA ✓, vitest: 748/750, 2 başarısız — aşağıya bakın):
- **05:** `normalizeTrAscii` İ/I önce, sonra küçük harf; `tests/tr-normalize-ascii.test.ts` (3/3).
- **03:** Geçersiz lat/lon + şehir adı → geocode yapılmadan varsayılan konum (Bursa). HTTP ile doğrulandı: `/?city=Test&lat=999&lon=999` artık Endonezya değil Bursa.
- **01:** `poweredByHeader: false`; X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy eklendi; `atmos_loc` çerezi https'te `Secure`. HTTP ile doğrulandı. CSP YAPILMADI (nonce ve tarayıcı testi gerekiyor).
- **02:** Kök layout 404'te veri çekmiyor (`x-atmos-pathname` bilinen rotalarda değilse). 404: 1,010,319 B → 41,422 B. `not-found`, `error`, `global-error`, `robots`, `sitemap`, `manifest` eklendi. Favicon/apple-touch-icon YAPILMADI.
- **07 (kısmi):** Komut Merkezi butonu mobilde görünür; "Verileri güncelle" `disabled` ve `aria-busy`.
- **08 (kısmi):** Ağırlıklı istemci istekleri `AbortSignal.any` + timeout (15 sn / 12 sn). Geocode hata mesajları YAPILMADI.
- **11 (kısmi):** `km/s` → `km/sa` (formatWindSpeed); ilgili test beklentileri güncellendi.
- **04 (kısmi):** Çevrimdışı banner `nowrap` denendi — 2 eşleşme olduğu için uygulanmadı.

Ek uygulama (ikinci tur; tsc, eslint, build, Bursa SHA geçti; vitest 751/753):
- 06: skip link (#main), main id, aria-current (nav), tabpanel/aria-controls (dünya görünümü), global :focus-visible, arama girişlerinde focus:outline-none kaldırıldı, ink-muted #8a9bb5, reduced-motion kapsamı. HTML ile doğrulandı.
- 07: Komut Merkezi açıkken body scroll kilidi; rota değişiminde en üste kaydırma; paylaşımda navigator.share, zamanlayıcı temizliği ve hata bildirimi. Tarayıcıda paylaşım tıklaması çalıştırılmadı.
- 12: metadataBase, canonical (rota yolu), og:url, og:image (app/opengraph-image.tsx), JSON-LD WebSite. HTML ile doğrulandı. Service worker YAPILMADI.
- 13: /gizlilik sayfası ve footer bağlantısı. server-only YAPILMADI: 40 test dosyası bu modülleri import ediyor; guard vitest.
Üçüncü tur (tsc, eslint, build, Bursa SHA geçti; vitest 753 testten 751 geçti, 2 başarısız: önceki turdan kalan `faz-a-cloud-vault` ve geo "< 1 ms" zamanlama testi):
- 12: apple-touch-icon (`app/apple-icon.tsx`, 180×180 PNG; HTML'de link var).
- 11: saat birimi `s`/`dk` → `sa`/`dk` (weather-client süre etiketi ve `/3 sa` oran eki, temporal-view süre, storm-engine basınç düşüşü). İlgili test beklentileri güncellendi.
- 08: şehir aramasında geocode HTTP hatası (429 dahil) ve ağ hatası kullanıcıya gösteriliyor (CitySearch, role=alert). CommandPalette aynı değişikliği almadı.
- CSP: `Content-Security-Policy-Report-Only` yayında; ihlaller konsola düşer, engellemez. Zorunlu CSP için ihlaller toplanıp `unsafe-eval` gerekip gerekmediği ölçülmeli.

Dördüncü tur (tsc, eslint, build geçti; Bursa SHA geçti; vitest 753 testten 750 geçti):
- 08/palet: CommandPalette'de geocode HTTP ve ağ hataları da artık gösteriliyor (`role="alert"`).
- 09 (geocode): Open-Meteo isteğine `countryCode` eklendi; ülke ipucu (cc) geçerli iki harfliyse. Cc yoksa eski davranış.
- Zamanlama testleri: `catalog-1102-dem` (< 0.3 ms) ve `api-geo-isolation-81` (< 1 ms) tam paralel koşuda kırılıyor, tek başına geçiyor. Normalizer'ın maliyeti eski sürüme göre yaklaşık %20 arttı (0.90 → 1.08 µs/çağrı); bu, NFC normalizasyonundan geliyor.
- Hâlâ başarısız: `faz-a-cloud-vault-and-alias` (önceki turlardan, değiştirilen dosyalar bu grafikte yok).

Hâlâ YAPILMADI: CSP zorunlu hâli (nonce ve tarayıcı testi), favicon.ico (ikon kaynağı yok), 04 düzen kırılmaları (ekran görüntüsü), 09 meteoroloji mantığı (veri/model değişikliği), 10 RSC payload ve 3D intro (mimari), 11 tr-TR format ve enum etiketleri (kapsamlı çeviri), cookie hassasiyeti (karar), 03 uyarı banner'ı.

Test durumu: tam vitest 748/750. (a) `tests/faz-a-cloud-vault-and-alias.test.ts` "4. Bulut L4 Defter" — değiştirilen dosyalar bu test grafiğinde yok (`state-ledger` → `cloud-kv`, `geo-adm1-resolver`, `namespaced-cache`, `types`); baz çizgisi ayrıca ölçülmedi. (b) `tests/provinces/api-geo-isolation-81.test.ts` "< 1 ms" zamanlama assert'i tam paralel koşuda 1.14 ms ölçtü; tek başına 3/3 geçiyor (zamanlama kırılganlığı).

## Doğrulama durumu (bu tur)

Her paket dosyasında "Kod doğrulama sonucu" tablosu var. Sonuç sütunu şu değerlerden birini taşır:
- **Doğrulandı:** kod okunarak veya `rg` ile kanıtlandı, kanıt satırı verildi.
- **Kısmen:** bir kısmı kanıtlandı, kalanı açıkça belirtildi.
- **Canlıda gözlendi:** yalnızca canlı denetimde görüldü, yerelde yeniden üretilmedi.
- **Doğrulanmadı:** bu turda ne kodda ne yerelde kontrol edildi. Tahmin edilmedi; uygulamadan önce kontrol edilmeli.
- **Düzeltildi / Çelişkili:** önceki plandaki iddia kodla çelişti; düzeltildi ya da açıkça belirtildi.

Bu turda düzeltilen yanlış iddialar:
- `10.7`: `/api/weather` için `s-maxage` yok iddiası yanlıştı; tam canlı yanıtta `s-maxage=60` var.
- `4.2`: `CitySearch.tsx` dropdown'ı %98 opak; "yarı saydam" iddiası bu bileşen için yanlış.
- `7.5`: Paylaş işlemi `AppShell.tsx` değil, `HeroSceneView.tsx:1208`'de.
- `5`: Türkçe bug kaynağı `lib/weather-client.ts:206` olarak bulundu.

## Durum etiketleri

- **[K]** Kod tabanında doğrulandı (ilgili dosya ve satır kontrol edildi).
- **[C]** Yalnızca canlı denetimde görüldü; canlıda yeniden üretilip kaynakta karşılığı bulunmalı.
- **[KARAR]** Kullanıcı kararı gerektiriyor; karar verilmeden uygulanmaz.

## Paketler ve öncelik

| No | Dosya | Konu | Öncelik |
|---|---|---|---|
| 01 | `01-guvenlik-basliklari.md` | HTTP güvenlik başlıkları, çerez `Secure` | P0 |
| 02 | `02-404-ve-eksik-dosyalar.md` | 404'te 991 KB sızıntı, not-found/error, robots/sitemap/manifest | P0 |
| 03 | `03-gecersiz-koordinat.md` | Geçersiz lat/lon → Endonezya | P0 |
| 04 | `04-bozuk-arayuz-duzeni.md` | Radar kırılması, /play dropdown, mobil banner, rüzgar kırpma, diğer düzen hataları | P0 |
| 05 | `05-turkce-i-bugi.md` | İnegöl/İznik küçük harf hatası | P0 |
| 06 | `06-erisilebilirlik.md` | WCAG AA, odak halkası, kontrast, SVG etiketleri | P1 |
| 07 | `07-dokunma-hedefleri-ve-etkilesim.md` | 44 px hedefleri, Komut Merkezi mobil, paylaşım, çift tıklama | P1 |
| 08 | `08-ag-timeout-ve-hata-yonetimi.md` | Fetch timeout, ErrorBoundary, sessiz hatalar, ham city | P1 |
| 09 | `09-meteoroloji-veri-tutarliligi.md` | P10/P90, kar sınırı, basınç, rakım, model düzleşmesi, geocode | P1 |
| 10 | `10-performans-ve-onbellek.md` | Payload, önbellek, lazy-load, WebGL ReadPixels, uzun görevler | P1 |
| 11 | `11-turkce-metin-ve-birimler.md` | km/s, tr-TR sayı formatı, enum etiketleri, harita dili | P2 |
| 12 | `12-seo-pwa.md` | Canonical, OG, JSON-LD, manifest, service worker | P2 |
| 13 | `13-gizlilik-ve-sunucu-sirri.md` | MGM başlıkları bundle'da, Referrer, çerez hassasiyeti, KVKK | P2 |

## Önerilen uygulama sırası

1. **01, 02, 03, 05** — güvenlik, 404 sızıntısı, yanlış konum, Türkçe bug (en hızlı etki).
2. **04, 06** — görsel kırılmalar ve erişilebilirlik.
3. **08, 10** — timeout, önbellek, payload.
4. **09** — meteoroloji doğruluğu (Bursa kilidine dikkat).
5. **07, 11, 12, 13** — cila ve gizlilik.

## Kullanıcı kararı gerektiren konular

| Karar | Paket | Soru |
|---|---|---|
| Varsayılan konum | 03 | Geçersiz koordinatta güvenli varsayılan Bursa mı olsun? |
| Rate limit altyapısı | 10 | Upstash mı, Vercel mi, yoksa route içi sayaç mı? |
| Bursa sayfa başlığı | 11 | `BURSA_FROZEN_METADATA` başlığı değiştirilsin mi? |
| Çerez hassasiyeti | 13 | `atmos_loc` koordinatları azaltılsın mı (ör. 3 ondalık)? |
| Açık tema | 06 | Açık tema eklensin mi, yoksa yalnızca koyu tema mı kalsın? |
| OG görseli | 12 | Bir OG görseli hazır mı, yoksa oluşturulsun mu? |
| Fiziksel cihaz testi | — | Gerçek iOS/Android ve düşük GPU cihazlarında test yapılabilir mi? |

## Beşinci tur — son durum (tam liste)

Uygulandı ve doğrulandı (tsc ✓, build ✓, Bursa SHA ✓, vitest 750/753; başarısız üçü: `faz-a-cloud-vault` ve iki zamanlama testi, bkz. yukarı):
- 01: CSP enforced (`Content-Security-Policy`). Headless Chrome'da `/`, `/world`, `/play`, `/lab`, `/dashboard`, `/gizlilik` için 0 ihlal. Etkileşimli yollar (radar, küre, palet) bu ölçümde kapsanmadı.
- 02: `favicon.ico` (PNG içeren ICO, 180 px), `apple-icon`, 404 gövdesi 45 KB.
- 03: geçersiz koordinatta uyarı bandı (`CoordinateWarning`), HTML'de doğrulandı.
- 04: telemetri rüzgar ve basınç satırları kırpılmak yerine sarıyor; saatlik rüzgar etiketi sarıyor; arama placeholder kısaltıldı (`81 il, 973 ilçe, plaka ara...`). 360 px ve 1440 px ekran görüntüleri alındı; yatay taşma yok.
- 06: saatlik sıcaklık grafiğine erişilebilir özet (`role=img`, en düşük/yüksek).
- 07: palet scroll kilidi, paylaşım (önceki tur).
- 08: palet ve arama hata bildirimi.
- 09: kar kalitesi yağış yokken "Yok" (`precipMmHr` ile kapı); tz IANA doğrulaması (geçersizse Europe/Istanbul); rakım -500…5000 m kıskacı; geocode `countryCode`.
- 10: SW (`public/sw.js`): statik varlık cache-first, navigasyon network-first + çevrimdışı sayfa, API önbelleği yok. Kayıt yalnızca production'da.
- 11: saat birimi `sa`/`dk`; sıcaklık ondalık ayracı değişmedi (bkz. engeller); enum kodları Türkçe etikete çevrildi (`lib/labels-tr.ts`): kalibrasyon kademesi ve mikroiklim etiketleri.

Yapılamayanlar ve gerekçeleri (dürüst):
- Ondalık virgül (Türkçe biçim): 173 şablon-dizgisi `toFixed` çağrısı; test paketinde onlarca beklenti `.` ondalık ile yazılmış. Ürün kararı + test güncellemesi gerekir; uygulanmadı.
- Çerez hassasiyeti (4 → 3 ondalık): mevcut `serializeLocationCookieValue` round-trip invariant testi (shell-and-routing #4) tam eşitlik bekliyor; değiştirilmedi. Gizlilik sayfası mevcut 4 ondalığı (≈11 m) doğru anlatıyor.
- `server-only` koruması: paket eklemek `package.json` ve lock'u değiştirir; repo'daki `faz-e` testi bu dosyaların git diff'inin boş olmasını şart koşuyor. Eklendi, sonra geri alındı.
- 09 P10/P90 gün penceresi, basınç (MSLP → istasyon basıncı), 0 m kar sınırı gösterimi, precip168h kopyası, rüzgar m/s ve knot desteği: her biri veri/model tasarımı kararı; doğrudan uygulanmadı.
- 10 RSC payload (ana sayfa ~1.19 MB) ve 3D intro kare maliyeti: SSR/mimari değişiklik; uygulanmadı.
- 04 geri kalan kırılmalar (radar tablo düzeni, harita etiket çakışması, kart hizası): ekran görüntüsü ile tek tek tespit edilmedi.
- 06 rolling counter ve SVG etiketlerinin geri kalanı: bileşen kodda bulunamadı / kapsam dışı.
- HourlyForecastStrip ESLint hataları (react-hooks/refs, setState-in-effect): dosyanın HEAD sürümünde de var; bu turda değiştirilmedi.
