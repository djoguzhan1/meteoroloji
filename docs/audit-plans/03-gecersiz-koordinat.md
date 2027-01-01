# Paket 03 — Geçersiz koordinat ve Endonezya yönlendirmesi

**Öncelik:** P0 · **Bölüm:** Denetim 7 (Uç durumlar) ve P0 yol haritası · **Durum:** Plan · **Karar gerekli:** Evet

## Bulgular

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 3.1 | `/?city=Test&lat=999&lon=999` sessizce Blukbuk, Endonezya'ya gidiyor (HTTP 200) | [C] | Canlı: `(-6.10528, 106.41833)` |
| 3.2 | `/?city=Test&lat=abc&lon=xyz` aynı şekilde Endonezya'ya gidiyor | [C] | Canlı |
| 3.3 | Geçersiz lat/lon'da kullanıcıya uyarı yok | [C] | Canlı |
| 3.4 | `/api/weather?lat=999&lon=999` → 400 "Geçersiz koordinat parametreleri." | [C] | Canlı |
| 3.5 | `/api/models` ve `/api/reverse-geocode` → "Geçersiz koordinat." (mesaj farklı) | [C] | Canlı (mesaj tutarsızlığı 08'de ele alınır) |

## Kök neden (kod okundu)

`resolveInitialServerLocation` (`lib/geocode-server.ts`) URL'deki `lat/lon` geçersizse `city`-only dalına düşüyor. `city=Test` için geocode araması bir sonuç döndürüyor (Endonezya'da "Test" adlı bir yer) ve bu sonuç kullanılıyor.

**Kod durumu (okundu):**
- `lib/location-url.ts:173-…` `parseLocationFromSearchParams`: `lat`/`lon` sayısal değilse veya aralık dışındaysa `coords` dalı atlanır; `city` varsa `kind: "city-only"` döner (satır 258).
- `lib/geocode-server.ts:791-837` `resolveInitialServerLocation`: `city-only` dalında `resolveGeocodeQuery(parsedUrl.cityQuery, parsedUrl.countryHint)` çağrılır. `countryHint` URL'de `cc` yoksa `undefined` olur ve sorgu ülke ile kısıtlanmaz; `matches[0]` ülkeden bağımsız kabul edilir. Endonezya sonucunun bu yoldan geldiği koddan çıkıyor.
- Doğrulanmadı: `resolveGeocodeQuery("Test")` sonucunun yerelde Endonezya döndürdüğü (canlıda gözlendi, yerelde çalıştırılmadı) ve `DEFAULT_LOCATION` değeri (Bursa mı, başka mı).

## Hedef

- Geçersiz koordinat → kullanıcıya açık uyarı ("Konum bilgisi geçersiz; varsayılan konum gösteriliyor").
- Varsayılan konum güvenli ve öngörülebilir (karar bekleniyor).
- `city`-only girişlerde sonuç ülke/il doğrulamasından geçmeli; yanlış ülkeye düşmemeli.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| Geçersiz lat/lon `city-only` dalına düşüyor | Doğrulandı | `lib/location-url.ts:173`, satır 258 |
| `countryHint` yoksa ülke kısıtı yok | Doğrulandı | `lib/geocode-server.ts:805-807` |
| `/api/weather` hata mesajı "Geçersiz koordinat parametreleri." | Doğrulandı | `app/api/weather/route.ts:106` |
| `/api/radar` aynı mesajı döndürüyor | Doğrulandı | `app/api/radar/route.ts:196` |
| `/api/models` "Geçersiz koordinat." | Doğrulandı | `app/api/models/route.ts:65` |
| `/api/reverse-geocode` "Geçersiz koordinat." | Doğrulandı | `app/api/reverse-geocode/route.ts:379, 393` |
| Endonezya sonucu | Doğrulandı (yerel) | `/?city=Test&lat=999&lon=999` yerel üretimde HTML'de "Blukbuk" (30) ve "Endonezya" (27) geçiyor |
| `/?lat=999&lon=999` (city yok) | Ölçüldü | 200, 1,190,372 B; Endonezya ifadesi aranmadı |
| Varsayılan konum Bursa | Doğrulandı | `lib/weather-client.ts:59-62` (`envCity` varsayılanı "Bursa"), `:72-83` `DEFAULT_LOCATION` (`bursa-tr`, `TR-16`, 40.2308/29.0133); `lib/geocode-server.ts:819-822, 833-836` bu değeri döndürür. Ortam değişkenleri `DEFAULT_CITY`, `DEFAULT_LAT`, `DEFAULT_LON` ile değişebilir |

## Uygulama adımları

1. **Parse ve doğrulama (yeni yardımcı):**
   - `lib/location-url.ts` içinde `parseLatLon(lat, lon)` fonksiyonu: sayısal mı, `-90..90` ve `-180..180` aralığında mı kontrol eder.
   - Geçersizse `null` döner; `"abc"` ve `"999"` bu yolla reddedilir.
2. **`resolveInitialServerLocation` (`lib/geocode-server.ts`):**
   - Önce `parseLatLon`. Geçersizse `{ invalidCoordinates: true }` bayrağı ile birlikte `city` dalına girme; bunun yerine varsayılan konuma dön.
   - `city`-only girişte geocode sonucu varsa `countryCode === "TR"` şartı eklenir (veya kullanıcı ülkesi). Yabancı sonuç döndüyse Bursa'ya dön ve uyarı bayrağı bırak.
3. **`app/layout.tsx`:** `resolveInitialServerLocation` bayrağını okuyup istemciye `initialLocation.warning` olarak geçir.
4. **UI uyarısı:** `components/AppShell.tsx` içinde kısa, kapatılabilir bir banner: "Girilen konum geçersiz; varsayılan konum gösteriliyor." Renk ve odak 06 ile uyumlu olmalı.
5. **API tutarlılığı:** `/api/weather`, `/api/models`, `/api/reverse-geocode` aynı hata mesajını ve aynı HTTP kodunu (400) kullanır. Bu, 08 paketiyle birlikte yapılır.
6. **Varsayılan konum:** **KARAR** — Bursa (TR-16, Osmangazi) mı olsun? Öneri: evet, çünkü uygulamanın ana odağı Bursa.

## Kabul kriterleri

- [ ] `/?lat=999&lon=999` → Bursa gösteriliyor + uyarı banner'ı.
- [ ] `/?lat=abc&lon=xyz` → aynı.
- [ ] `/?city=Test` → Endonezya sonucu kullanılmıyor; TR dışıysa Bursa + uyarı.
- [ ] Geçerli `lat/lon` (örn. `40.18&lon=29.06`) değişmeden çalışıyor.
- [ ] `/api/weather?lat=999&lon=999` → 400 ve aynı mesaj formatı.
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- `resolveInitialServerLocation` birçok çağıran tarafından kullanılıyor; değişiklik `tests/shell-and-routing-invariants.test.ts` (test 6: SSR konum önceliği) ile uyumlu kalmalı. Bu test güncellenmeden değişiklik yapılmamalı.
- Geocode servisinin yanıt kalitesi (Yenibağlar çakışması, 09) bu paketi etkiler; iki paket birlikte planlanmalı.

## Doğrulama komutları

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" "https://atmos-meteoroloji.vercel.app/api/weather?lat=999&lon=999"
npx vitest run --config vitest.config.mts tests/shell-and-routing-invariants.test.ts
```

## Bağlantılar

- 08 (API mesaj tutarlılığı), 09 (geocode çakışması), 06 (uyarı banner erişilebilirliği).
