# Paket 06 — Erişilebilirlik (WCAG AA), kontrast, odak ve semantik

**Öncelik:** P1 · **Bölüm:** Denetim 5 (Kontrast, Tema, Erişilebilirlik) · **Durum:** Plan

## Bulgular

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 6.1 | 74 butonun 0'ında ve 11 linkin 0'ında `focus-visible` sınıfı var | [C] | Canlı DOM taraması |
| 6.2 | 21 saatlik `role="option"` butonu ve 2 arama combobox input'u `focus:outline-none` kullanıyor, odak halkası tanımlı değil | [C] | Canlı DOM |
| 6.3 | "İçeriğe atla" (skip link) yok | [C] | Canlı DOM |
| 6.4 | `text-ink-muted` (#6D7D96) 181 öğede; 96'sı ≤12 px; cam yüzeylerde kontrast 2.85:1–4.10:1 (eşik 4.5:1) | [C] | Canlı hesaplama |
| 6.5 | Önerilen taban #8A9BB5 | [C] | Denetim önerisi |
| 6.6 | `text-white/20` ayırıcılar (1.73:1–1.92:1) `aria-hidden` taşımıyor | [C] | Canlı DOM |
| 6.7 | 210 metin öğesi <12 px (30× 9 px, 116× 10 px, 64× 11 px) | [C] | Canlı DOM |
| 6.8 | Rolling counter DOM'da `0 1 2 … 9` dizisini 16 kez tekrarlıyor | [C] | Canlı DOM |
| 6.9 | 123 SVG'nin 64'ünde `aria-hidden`, `aria-label` veya `<title>` yok | [C] | Canlı DOM |
| 6.10 | Ana saatlik grafik SVG'si (14112×308) `aria-hidden="true"`; veri ekran okuyucuya sunulmuyor | [C] | Canlı DOM |
| 6.11 | Aktif `<nav>` linklerinde `aria-current="page"` yok | [C] | Canlı DOM |
| 6.12 | 11 `role="tab"` öğesinde `aria-controls` yok | [C] | Canlı DOM |
| 6.13 | Yalnızca koyu tema var; `prefers-color-scheme: light` desteği yok | [C] | Canlı |
| 6.14 | `prefers-reduced-motion: reduce` bloğu `.animate-pulse`, `.animate-spin`, `scroll-behavior: smooth` kapsamıyor | [C] | Canlı CSS |

**Kod durumu:** `tailwind.config.ts` ve `app/globals.css` içinde `ink-muted` tanımı kontrol edilmeli. `focus:outline-none` kullanımının tam listesi henüz çıkarılmadı; uygulama adımında `rg -n "focus:outline-none" components app` ile çıkarılacak. Denetimdeki sayılar (21 buton, 2 input) canlı DOM taramasından geliyor.

## Hedef

- Tüm etkileşimli öğelerde görünür odak halkası.
- Metin kontrastı WCAG AA (normal metin 4.5:1, büyük metin 3:1).
- Metin boyutu: alt sınır 12 px (istisnalar dekoratif).
- Ekran okuyucu için anlamlı SVG etiketleri ve tekrarlayan gürültünün gizlenmesi.
- Navigasyonda `aria-current`, sekmelerde `aria-controls`.
- Hareket azaltma tercihine tam uyum.
- Açık tema kararı netleşmiş olmalı (bkz. karar listesi).

## Kod doğrulama sonucu (rg ile sayım)

| Madde | Sonuç | Kanıt |
|---|---|---|
| 6.1 `focus-visible` az kullanılmış | Doğrulandı | `focus-visible` yalnızca 4 dosyada geçiyor |
| 6.2 `focus:outline-none` | Kısmen (sayı doğrulanmadı) | 11 kullanım, 6 dosya: `CitySearch.tsx:645`, `CommandPalette.tsx:673` (arama input'ları, odak göstergesi yok — doğrulandı); `DashboardView.tsx:2810-2883` kenar değişimi var; `HourlyForecastStrip.tsx:1277` `focus-visible:ring` içeriyor. "21 buton" sayısı canlı DOM'dan, kodla eşleşmiyor |
| 6.3 Skip link yok | Doğrulandı | "İçeriğe atla" metni yok; `AppShell.tsx` yalnızca `skipSkyBackdrop` prop'u içeriyor |
| 6.4 `ink-muted` = `#6d7d96` | Doğrulandı | `tailwind.config.ts` (ink.muted) |
| 6.4 181 öğe kullanımı | Kısmen | Kodda 258 kullanım; canlı DOM sayımı (181) farklı ölçüm |
| 6.7 Metin <12 px | Ölçüldü (canlı, 360 px, yöntem farklı) | Leaf öğe sayımında 414 öğe <12 px (denetim 210 dedi; sayım yöntemi farklı, sayı kesin değil) |
| 6.2' Odak göstergesi olmayan input/option | Ölçüldü (canlı, 360 px) | `outline-style: none` olan 15 input/option (denetim 21 buton + 2 input dedi; yöntem farklı) |
| 6.6, 6.8, 6.9, 6.10 | Doğrulanmadı | Bu turda canlı DOM'da aria-hidden, rolling counter ve SVG etiket sayımı yapılmadı |
| 6.11 `aria-current` yok | Doğrulandı | Kodda 0 kullanım |
| 6.12 `aria-controls` yok | Doğrulandı | Kodda 0 kullanım; `role="tab"` 10 yerde var |
| 6.13 Açık tema yok | Doğrulanmadı | Tema desteği bu turda taranmadı |
| 6.14 reduced-motion kapsamı | Doğrulandı | `app/globals.css:626-656` bloğunda `animate-pulse`, `animate-spin`, `scroll-behavior` yok |

## Uygulama adımları

1. **Odak halkası (6.1, 6.2):**
   - `app/globals.css` içinde genel kural: `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`.
   - `focus:outline-none` kullanan yerlerde `focus-visible:ring-2 focus-visible:ring-sky-400` ekle veya sınıfı kaldır.
   - Arama combobox input'ları için `focus-visible:ring-2` ve `aria-expanded`, `aria-controls` (combobox ARIA deseni).
2. **Skip link (6.3):** `app/layout.tsx` içinde ilk öğe olarak `<a href="#main" class="sr-only focus:not-sr-only …">İçeriğe atla</a>`. `<main id="main">` hedefi ekle.
3. **Kontrast (6.4, 6.5):**
   - `tailwind.config.ts` içinde `ink-muted` değerini `#8A9BB5` yap.
   - Cam yüzeyinde kontrast yeniden ölçülmeli (`#151B29`–`#2E3747` arka planına karşı). Gerekirse `#9AABC4`.
   - Ölçüm aracı: `axe` veya tarayıcı DevTools.
4. **Ayırıcılar (6.6):** `text-white/20` ayırıcılara `aria-hidden="true"` ekle veya `role="presentation"`.
5. **Metin boyutu (6.7):** 9 px ve 10 px metinler 11 px'e çıkarılır; en az 12 px hedef. Dekoratif etiketler istisna olabilir (`aria-hidden`).
6. **Rolling counter (6.8):** Animasyonun her basamağı `aria-hidden="true"` ve tek bir `aria-live` olmayan gerçek değer (`sr-only`) ile sunulur.
7. **SVG etiketleri (6.9, 6.10):**
   - Anlamlı grafiklerde `role="img"` + `aria-label` (özet) + gerekiyorsa `<title>`.
   - Ana saatlik grafik için `aria-label` ile özet (sıcaklık aralığı, yağış saati) ve gizli tablo alternatifi (`sr-only`).
   - Dekoratif SVG'lerde `aria-hidden="true"` zorunlu.
8. **Navigasyon (6.11):** Aktif link için `aria-current="page"` (`app/` içindeki nav bileşeninde, muhtemelen `AppShell.tsx`).
9. **Sekmeler (6.12):** `role="tab"` öğelerinde `aria-controls={panelId}`, panelde `role="tabpanel"` ve `aria-labelledby`.
10. **Açık tema (6.13) — KARAR:** Bu madde kapsamdan çıkarılabilir; karar verilene kadar "koyu tema yalnızca" olarak kalır. Açık tema eklenirse ayrı bir pakete dönüşür (token sistemi gerekir).
11. **Hareket azaltma (6.14):** `globals.css` içindeki `prefers-reduced-motion` bloğuna `.animate-pulse { animation: none; }`, `.animate-spin { animation: none; }`, `html { scroll-behavior: auto; }` ekle.

## Kabul kriterleri

- [ ] Klavye ile Tab gezilirken her etkileşimli öğede görünür odak halkası var (ekran görüntüsü).
- [ ] "İçeriğe atla" linki Tab ile ilk odakta görünüyor ve `#main`'e gidiyor.
- [ ] axe taramasında kontrast ihlali 0 (ana rotalar).
- [ ] 12 px altı metin sayısı dekoratif olanlar hariç 0.
- [ ] Ekran okuyucu (NVDA veya VoiceOver) ile ana grafiğin özeti okunuyor.
- [ ] `aria-current` ve `aria-controls` doğru.
- [ ] `prefers-reduced-motion` açıkken spin/pulse durur.
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- Kontrast değişikliği tüm koyu temayı etkiler; ekran görüntüsü karşılaştırması gerekir.
- `aria-hidden` yanlış uygulanırsa içerik ekran okuyuculardan tamamen kaybolur; her istisna tek tek gözden geçirilmeli.

## Doğrulama komutları

```powershell
npx eslint .
rg -n "focus:outline-none" components app
```
Canlı doğrulama: tarayıcıda axe DevTools ve klavye testi.

## Bağlantılar

- 04 (kaydırma ipucu), 07 (dokunma hedefi boyutları), 11 (metin etiketleri), 12 (SEO başlık ve dil).
