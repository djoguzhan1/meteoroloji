# Paket 13 — Gizlilik, sunucu sırlarının istemciye sızması ve konum verisi

**Öncelik:** P2 (sırlar ve Referrer için P0 ile aynı pencerede) · **Bölüm:** Denetim 10 (Gizlilik) · **Durum:** Plan · **Kararlar gerekli**

## Bulgular

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 13.1 | Sunucuya ait MGM `Origin/Referer/User-Agent` başlık nesnesi istemci bundle'ına dahil (`cbc49d907aed76ce.js`) | [C] | Canlı bundle; `server-only` olmalı |
| 13.2 | `atmos_loc` çerezi ~11 m hassasiyetli koordinat, 1 yıl ömürlü, `Secure` yok | [K] | `lib/location-url.ts:486` (`max-age`, `SameSite=Lax`, Secure yok) |
| 13.3 | GPS çağrısı `enableHighAccuracy: true` (hava durumu için gereksiz hassasiyet) | [K] | `context/WeatherContext.tsx:1902` |
| 13.4 | Görünür KVKK / Gizlilik bağlantısı yok | [C] | Canlı |
| 13.5 | URL'deki `lat/lon` Referrer üzerinden sızabilir (Referrer-Policy yok) | [C] | Canlı başlıklar; Paket 01 ile uygulanır |

## Hedef

- Sunucu sabitleri ve kimlik bilgisi benzeri değerler istemci bundle'ında yok.
- Konum verisi gereken kadar hassasiyette saklanır.
- Kullanıcı konum izni ve gizlilik bilgisi görebilir.
- URL'deki konum Referrer'a sızmaz.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 13.1 MGM başlık sabitleri kaynakta | Doğrulandı | `lib/provinces/mgm-national-live.ts:35-36` (`Origin`, `Referer`) |
| 13.1 Sabitler istemci bundle'ında | Doğrulandı (yerel build) | `.next/static/chunks/cbc49d907aed76ce.js` içinde `Origin:"https://www.mgm.gov.tr"` ve `Google-Agent` birlikte |
| 13.1 İstemci import zinciri | Çelişkili (zincir çözülemedi) | Doğrulanan değer importları: `context/WeatherContext.tsx:31`, `components/CapeLabView.tsx:24`, `DashboardView.tsx:44`, `WorldView.tsx:44` → `lib/forecast-resilience.ts:17-23` → `lib/snow-and-lightning-engine.ts:9-12` → `lib/provinces/bursa-district-engine.ts`. `mgm-national-live.ts` yalnızca `lib/prewarm-engine.ts:19` ve `lib/weather.ts:222` ile değer olarak import ediliyor. Yani önceki plandaki "bursa-mesh üzerinden" zinciri kanıtlanmadı; MGM sabitlerinin istemci chunk'ına hangi yoldan girdiği belirlenmedi |
| 13.1 `server-only` kullanımı | Doğrulandı (yok) | `server-only` importu yok |
| 13.2 Çerez `Secure` yok | Doğrulandı | `lib/location-url.ts:486` |
| 13.2 Çerez ömrü 1 yıl | Doğrulandı | `maxAgeSec = 365 * 24 * 60 * 60` |
| 13.2 "~11 m" koordinat hassasiyeti | Doğrulanmadı | `serializeLocationCookieValue` (`lib/location-url.ts:267`) lat/lon yuvarlamasını okumak gerekli |
| 13.3 `enableHighAccuracy: true` | Doğrulandı | `context/WeatherContext.tsx:1902` |
| 13.4 Gizlilik/KVKK bağlantısı yok | Doğrulandı | Depoda `gizlilik|kvkk|privacy` araması yalnızca dokümanlarda ve bir yorumda (`lib/location-url.ts:498`) sonuç verdi; `app/gizlilik` veya footer bağlantısı yok |
| 13.2 "~11 m" | Doğrulandı | `lib/location-url.ts:267-294`: lat/lon 4 ondalığa yuvarlanıyor (enlem ≈11.1 m, boylam ≈8.5 m @40°) |

## Uygulama adımları

1. **MGM başlıkları (13.1):**
   - `lib/provinces/mgm-national-live.ts` ve MGM başlıklarını taşıyan modül başına `import "server-only";` eklenir (paket `server-only` kurulu değilse eklenir).
   - İstemci bileşenleri bu modülü import etmez (RED-05 kuralı). Bulundu: hangi istemci dosyası import ediyor → `rg -n "mgm-national-live" components context` ile kontrol.
   - Başlık nesnesi yalnızca `app/api/**` route'larında kullanılır.
   - Doğrulama: `npm run build` sonrası `.next/static` içinde `Origin`, `Referer`, `User-Agent` sabitleri aranır; yoksa tamam.
2. **Çerez hassasiyeti (13.2):**
   - Çerez yazılırken koordinatlar 3 ondalık basamağa yuvarlanır (~111 m hassasiyet) veya şehir/ilçe kimliği saklanır (koordinat yerine). **KARAR.**
   - Önerilen: ilçe kimliği (`ilce_id`) + yuvarlatılmış koordinat. Böylece konum yeniden oluşturulabilir.
   - `max-age` 1 yıl yerine 30 gün (karar).
   - `Secure` bayrağı HTTPS'te (bkz. Paket 01 adım 4).
3. **GPS hassasiyeti (13.3):** `enableHighAccuracy: false` hava durumu için yeterli; yalnızca kullanıcı "hassas konum" seçerse `true`. Varsayılan `false`.
4. **Gizlilik sayfası (13.4):**
   - `app/gizlilik/page.tsx` (Türkçe): hangi verinin (konum, çerez) ne için toplandığı, saklama süresi, nasıl silineceği.
   - Footer'da bağlantı (`AppShell.tsx`).
   - İçerik hukuk incelemesi gerektirir; uygulama taslağı hazırlanır, yayından önce kullanıcı onaylar.
   - **KARAR:** Gizlilik metni kim onaylayacak?
5. **Referrer (13.5):** Paket 01'de `Referrer-Policy: strict-origin-when-cross-origin` uygulanır; burada yalnızca doğrulama yapılır.
6. **Çerez silme:** Gizlilik sayfasından "Konumumu sil" butonu; `document.cookie` ile `max-age=0`.

## Kabul kriterleri

- [ ] Build çıktısında MGM başlık sabitleri `static` içinde yok.
- [ ] `server-only` import istemci tarafında hata veriyor (tasarım doğrulaması).
- [ ] `atmos_loc` çerezi yuvarlatılmış koordinat veya ilçe kimliği içeriyor.
- [ ] Çerez `Secure` (HTTPS) ve `max-age` kararla uyumlu.
- [ ] Varsayılan GPS `enableHighAccuracy: false`.
- [ ] `/gizlilik` sayfası 200 ve Türkçe; footer'da bağlantı var.
- [ ] "Konumumu sil" çalışıyor (çerez silinir, varsayılan konuma dönülür).
- [ ] Referrer başlığı canlıda doğrulanmış (Paket 01 ile).
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- `server-only` eklemek, istemcide bir bileşen o modülü import ediyorsa build'i kırar; bağımlılık haritası önce çıkarılmalı.
- Koordinat yuvarlatma, hava durumu doğruluğunu etkilemez (API'ye gönderilen koordinat ayrıca yönetilir); ancak çerezden okunan konumun başka bir yerde kullanılıp kullanılmadığı kontrol edilmeli.
- Gizlilik metni hukuki bir belge; teknik taslak yeterli değil.

## Kararlar

- **Çerez hassasiyeti:** Koordinat 3 ondalık mı, ilçe kimliği mi, ikisi birden mi? Öneri: ilçe kimliği + 3 ondalık koordinat.
- **Çerez ömrü:** 1 yıl mı, 30 gün mü? Öneri: 30 gün.
- **Gizlilik metni:** Kim onaylayacak?

## Doğrulama komutları

```powershell
rg -n "mgm-national-live|Origin|Referer" components context
npm run build
rg -n "User-Agent|Referer" .next/static
```

## Bağlantılar

- 01 (Referrer ve Secure), 03 (konum doğrulama), 09 (konum verisi), RED-05 (istemci yalıtımı).
