# Paket 05 — Türkçe İ küçük harf hatası (ilçe eşleşmesi)

**Öncelik:** P0 · **Bölüm:** Denetim 8 (Türkçe) · **Durum:** Plan

## Bulgular

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 5.1 | "İnegöl", "İznik" gibi ilçe adları eşleşmiyor | [C] | Canlı: `041caedc405ecd94.js` içindeki `s(e)` fonksiyonu |
| 5.2 | Fonksiyon sırası: `.trim().toLowerCase()` → `/ı/g→i` → `/İ/g→i`; `toLowerCase` "İ"yi `i̇` (i + birleşik nokta) yaptığı için `/İ/g` eşleşmiyor | [C] | Denetim analizi |
| 5.3 | `toLocaleUpperCase("tr-TR")` 6 chunk'ta hiç kullanılmamış | [C] | Bundle taraması |

## Kod durumu

- Kaynakta doğru desen zaten var: `app/layout.tsx:83`, `components/AppShell.tsx:541`, `components/CapeLabView.tsx:539-541` ve `786-787` `toLocaleLowerCase("tr-TR")` kullanıyor.
- `components/CumulusGameView.tsx:229-231` önce `İ→i`, sonra `I→ı`, sonra `toLocaleLowerCase("tr-TR")` yapıyor (doğru sıra).
- Buna karşın `.trim().toLowerCase()` deseni 20+ dosyada var (örneğin `components/DashboardView.tsx:128, 201`, `components/SnowAndLightningObservatory.tsx:294`, `lib/client-forecast-cache.ts:130`, `lib/provinces/isolation/namespaced-cache.ts:278`). Bunların çoğu ASCII id üzerinde; yine de Türkçe metin alan ilçe/il adlarında risk var.
- **Kaynak bulundu:** `lib/weather-client.ts:206` `normalizeTrAscii` fonksiyonu, bundle'daki `s(e)` ile birebir aynı zincire sahip: `.toLowerCase()` önce, sonra `replace(/ı/g,"i")`, `replace(/İ/g,"i")`, ardından ş/ğ/ü/ö/ç. Aynı dosyada `"yildirim"` ilçe listesi de bulunuyor (satır 221) ve bundle'daki listeyle örtüşüyor. Kullanım yerleri ayrıca doğrulanmalı.
- Neden hatalı: JavaScript'te `"İ".toLowerCase()` sonucu `i̇` (i + birleşik nokta, U+0307) üretir. Sonradan `/İ/g` aranırsa bulunamaz, eşleşme bozulur. Bu JS dil davranışıdır; çalışma zamanında test edilmedi (bkz. "Doğrulanmadı").
- Karşılaştırma: `components/SnowAndLightningObservatory.tsx:139`, `components/LiveRadarMap.tsx:748`, `components/WorldView.tsx:236` normalizasyonu İ/I dönüşümünü önce yapıyor; bu yardımcılarda sıra doğru, fakat `WorldView.tsx:254` dosyanın sonunda düz `.toLowerCase()` kullanıyor.

## Hedef

- Türkçe ad karşılaştırmaları tek bir yardımcıdan geçer: `normalizeTrName(s)`.
- "İnegöl", "İznik", "ISPARTA", "ışıklar", "Iğdır" gibi girdiler doğru eşleşir.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| `s(e)` bundle'da `toLowerCase` önce, `ı`/`İ` sonra | Doğrulandı | `.next/static/chunks/041caedc405ecd94.js` (yerel build) |
| Kaynak fonksiyon | Doğrulandı | `lib/weather-client.ts:206` |
| `i̇` (birleşik nokta) davranışı | Doğrulandı (node) | `"İnegöl".trim().toLowerCase()` = `i̇negol` (kod noktaları 69 307 6e…); `"İznik"` → `i̇znik`; ikisi de `inegol`/`iznik` katalog anahtarıyla eşleşmiyor |
| Düzeltilmiş zincir | Doğrulandı (node) | `İ→i`, `I→ı`, `toLocaleLowerCase("tr-TR")`, sonra ASCII dönüşüm: `İnegöl`→`inegol`, `İznik`→`iznik` |
| `toLocaleUpperCase("tr-TR")` 6 chunk'ta 0 kez | Doğrulanmadı | Bundle sayımı build çıktısında yeniden yapılmadı |
| `normalizeTrAscii` kullanım yerleri | Doğrulandı | Fonksiyon modül içinde (`lib/weather-client.ts:206`, dışa aktarılmıyor); kullanım `lib/weather-client.ts:258-260, 447-450` |
| `CumulusGameView.tsx:229-231` doğru sıra | Doğrulandı | Dosya okundu |

## Uygulama adımları

1. **Yardımcı fonksiyon:** `lib/tr-text.ts` (yeni dosya):
   ```ts
   export function normalizeTrName(input: string): string {
     return input
       .trim()
       .replace(/İ/g, "i")
       .replace(/I/g, "ı")
       .toLocaleLowerCase("tr-TR")
       .replace(/ı/g, "i").replace(/ş/g, "s").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c");
   }
   ```
   - `normalize("NFC")` birleşik noktayı (`i̇`) tekleştirir.
   - Sıra önemli: önce büyük İ/I işlenir, sonra tr-TR küçük harf.
2. **Kaynak:** Bulundu — `lib/weather-client.ts:206` `normalizeTrAscii` (bkz. "Kod doğrulama sonucu"). Ek olarak bu fonksiyonun çağıran yerleri `rg -n "normalizeTrAscii" lib components context app` ile çıkarılmalı.
3. **Düzeltme:** `normalizeTrAscii` içinde `.toLowerCase()` çağrısı, İ/I/ı dönüşümlerinden sonra ve `toLocaleLowerCase("tr-TR")` ile yapılmalı. Ayrıca `normalize("NFC")` eklenmeli (birleşik nokta sorununu önlemek için).
4. **Yaygın desen:** Türkçe metin alanlarında `.trim().toLowerCase()` kullanan yerler listelenip (`rg "toLowerCase\(\)"`) her biri için karar verilir:
   - Türkçe ad ise → `normalizeTrName`.
   - Teknik id (ASCII) ise → olduğu gibi kalır.
5. **Kabul testi:** `tests/` altına yeni birim testi: `tests/tr-text.test.ts`.

## Kabul kriterleri

- [ ] `normalizeTrName("İnegöl") === "inegol"` ve `normalizeTrName("İznik") === "iznik"` (katalog anahtarları ASCII; node ile doğrulandı).
- [ ] `normalizeTrName("ISPARTA") === "isparta"`, `normalizeTrName("Iğdır") === "igdir"`.
- [ ] Eski fonksiyon (`toLowerCase` önce) için kanıt: `"İnegöl".trim().toLowerCase()` → `i̇negol` (U+0307), katalogdaki `inegol` ile eşleşmez.
- [ ] Canlıda "İnegöl" ve "İznik" arandığında ilçe listesi eşleşiyor.
- [ ] Teknik id kullanan yerlerde davranış değişmedi.
- [ ] `npx vitest run --config vitest.config.mts` geçiyor.
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- `lib/provinces/**` altındaki ilçe katalogları (`catalog-1102.ts`) bazı Bursa dosyalarıyla ilişkili. Bu paket yalnızca normalizasyon yardımcısını ve çağıran tarafı değiştirmeli; kilitli Bursa dosyalarına dokunulmaz.
- `components/**` içinden `lib/tr-text.ts` kullanımı RED-05 kuralını ihlal etmez (istemci yardımcısıdır, sunucu modülü değildir) — yine de `lib/` altına konduğunda import kuralları kontrol edilmeli.

## Doğrulama komutları

```powershell
npm run build
rg -n "toLowerCase\(\)" components lib app context
npx vitest run --config vitest.config.mts tests/tr-text.test.ts
```

## Bağlantılar

- 11 (tr-TR genel kuralı), 09 (ilçe eşleşmesi ve geocode).
