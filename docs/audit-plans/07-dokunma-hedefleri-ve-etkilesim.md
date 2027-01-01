# Paket 07 — Dokunma hedefleri, etkileşim ve navigasyon

**Öncelik:** P1 · **Bölüm:** Denetim 6 (Etkileşim) · **Durum:** Plan

## Bulgular

### Yüksek

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 7.1 | 30 buton 44×44 px altında: GPS "Konumumu kullan" 24×24; Favori/Yenile/Paylaş/Modal Kapat/Saat Kaydırma 28×28; Ortam Sesi/Komut Merkezi 36 px; °C/°F 36×40; filtre çipleri ~18–24 px | [C] | Canlı DOM ölçümü |
| 7.2 | Komut Merkezi (Ctrl+K) açma butonu `hidden md:flex` → <768 px'de erişilemiyor | [K] | `components/AppShell.tsx:748`: `className="atmos-btn hidden md:flex …"` |
| 7.3 | Komut Merkezi açıkken body scroll kilidi ve `overscroll-y-contain` yok; arka plan kayıyor | [C] | Canlı |

### Orta

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 7.4 | "Verileri güncelle" yüklenirken dönüyor ama `disabled` değil; üst üste istek atılabiliyor | [C] | Canlı |
| 7.5 | "Konum bağlantısını paylaş" yalnızca `navigator.clipboard.writeText` kullanıyor; `navigator.share` yedeği yok; `catch{}` sessiz; `clearTimeout` yok | [C] | Canlı + kod araması |
| 7.6 | `/dashboard` → `/lab` geçişinde sayfa en üste kaydırılmıyor; üst başlık sabit header altında kesik | [C] | Canlı |
| 7.7 | `/play` üst çubukta ses kapalıyken oyun içi buton "Fırtına Sesi · Açık" gösteriyor | [C] | Canlı |
| 7.8 | °F seçiliyken birim butonu aktif birimi vurgulamıyor, "°C" yazıyor | [C] | Canlı |

## Hedef

- Etkileşimli öğelerin dokunma alanı en az 44×44 px (görsel boyut küçük olsa da `::before` ile genişletme kabul edilir).
- Komut Merkezi tüm ekran boyutlarında erişilebilir.
- Modal açıkken arka plan kaymaz.
- Çift tıklama ve tekrar istek engellenir.
- Paylaşım ve kopyalama başarısız olduğunda kullanıcıya bildirim gösterilir.
- Sayfa geçişinde scroll sıfırlanır.
- Ses ve birim durumları görsel olarak doğru yansıtılır.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 7.1 Buton boyutları (24/28/36 px) | Doğrulandı (canlı, 360 px) | 69 etkileşimli öğeden 28'i 44×44 altında. Örnekler: "Konumumu kullan" 24×24, "Favorilerden çıkar" 28×28, "Ortam sesini aç" 36×36, "Sıcaklık birimi" 40×36. Sayı denetimdeki 30'a yakın |
| 7.2 Komut Merkezi butonu `hidden md:flex` | Doğrulandı | `components/AppShell.tsx:748` |
| 7.3 Modal açıkken body scroll kilidi yok | Doğrulandı (bu bileşen) | `CommandPalette.tsx` ve `AppShell.tsx` içinde `body.style` / `document.body` yok |
| 7.4 "Verileri güncelle" disabled değil | Doğrulandı | `components/HeroSceneView.tsx:1294-1300`, `disabled` yok |
| 7.5 Paylaş yalnızca clipboard | Kısmen | `navigator.clipboard.writeText` `components/HeroSceneView.tsx:1208`; `navigator.share` yok; `catch` içeriği okunmadı |
| 7.6 Sayfa geçişinde scroll sıfırlanmıyor | Kısmen | Kodda sayfa geçişinde `scrollTo` yok; `scrollTo` yalnızca `HourlyForecastStrip.tsx`'te |
| 7.7 `/play` ses durumu | Çelişkili | Üst çubuk ve oyun içi buton aynı state'i kullanıyor: `CumulusGameView.tsx:874` (`sfxEnabled`), buton `:2124`. Kodda "ses kapalı iken Açık" gösteren ayrı bir etiket bulunmadı; canlı görüntü gerekli |
| 7.8 °F birim vurgusu | Çelişkili | `AppShell.tsx:774-798`: `unit === "imperial"` iken ikinci satır `°F` gösteriyor; sabit `°C` yok. Canlıdaki gözlem için görsel kontrol gerekli |

Not: 7.5 için önceki plandaki "AppShell" yerine dosya `HeroSceneView.tsx`.

## Uygulama adımları

1. **Dokunma hedefleri (7.1):**
   - Ortak sınıf: `.touch-target { min-height: 44px; min-width: 44px; }` (`globals.css`).
   - 24 px ve 28 px butonlara `relative` ile `before:absolute before:inset-[-8px]` ile dokunma alanı genişlet (görsel boyut değişmez).
   - Filtre çipleri için `py-2.5 px-3` ve `min-h-[44px]`.
2. **Komut Merkezi (7.2):**
   - `AppShell.tsx:748` içinde `hidden md:flex` yerine `flex` ve mobilde ikon-only (`md:` ile metin).
   - Ctrl+K klavye kısayolu mobilde işlevsiz olabilir; mobilde yalnızca buton açılır.
3. **Scroll kilidi (7.3):** Modal açılınca `document.body.style.overflow = "hidden"` (kapanınca geri al); modal içeriğinde `overscroll-y-contain`.
4. **Disabled (7.4):** Yenile butonuna `disabled={isLoading}` ve `aria-busy={isLoading}`.
5. **Paylaş (7.5):**
   - Önce `navigator.share` dene (destekleniyorsa), değilse `navigator.clipboard.writeText`.
   - `catch` bloğunda kullanıcıya kısa hata mesajı (toast).
   - `clearTimeout` ile "Kopyalandı" zamanlayıcısını temizle.
6. **Scroll sıfırlama (7.6):** Sayfa değişiminde `window.scrollTo(0, 0)` veya Next.js `router` davranışı; `/lab` ve `/dashboard` için `useEffect` ile pathname değişiminde.
7. **Ses durumu (7.7):** `/play` üst çubuk ve oyun içi buton aynı `soundEnabled` state'ini kullanmalı (`components/PlayPageClient.tsx`).
8. **Birim (7.8):** Birim seçimi aktif değerini yansıtmalı (`aria-pressed` ve görsel vurgu); °F seçiliyken sembol `°F`.

## Kabul kriterleri

- [ ] Tüm etkileşimli öğeler 44×44 px dokunma alanı (ölçüm script'i veya DevTools).
- [ ] 360 px'de Komut Merkezi açılıyor ve kapanıyor.
- [ ] Modal açıkken arka plan kaymıyor.
- [ ] "Verileri güncelle" yüklenirken tıklanamıyor.
- [ ] Paylaş: `navigator.share` yoksa kopyalama çalışıyor, hata varsa mesaj çıkıyor.
- [ ] `/dashboard` → `/lab` geçişinde sayfa en üstte.
- [ ] `/play` ses durumu her iki yerde aynı.
- [ ] °F seçiliyken birim butonu doğru.
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- 44 px genişletme bazı kompakt başlıkları bozabilir; ekran görüntüsü karşılaştırması gerekir (04 ile uyumlu).
- Scroll kilidi iOS Safari'de farklı davranabilir; fiziksel cihaz testi önerilir.

## Doğrulama komutları

```powershell
rg -n "hidden md:flex" components
npx tsc --noEmit
```
Canlı: 360 px ve 1440 px ekran görüntüsü.

## Bağlantılar

- 04 (buton düzeni), 06 (odak ve ARIA), 08 (paylaş hata yönetimi), 10 (scroll performansı).
