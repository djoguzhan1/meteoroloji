# Paket 04 — Bozuk arayüz düzeni ve görsel kırılmalar

**Öncelik:** P0 (kritik maddeler) / P1 (orta-düşük) · **Bölüm:** Denetim 4 (Görsel Düzen & Responsive) · **Durum:** Plan

## Bulgular

### Kritik

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 4.1 | "3-Halkalı Şimşek Radarını Aç" açılınca Bursa Cryosphere V6.3 sol yarıya sıkışıyor, sağda boş siyah alan, tablo hücreleri (24S/72S KAR, T/TW, Duyarlılık 0.0 cm/°C) alt satıra kırılıyor | [C] | Canlı tarayıcı, masaüstü |
| 4.2 | `/play` şehir arama dropdown'ı şeffaf; CUMULUS ve "Fırtına Sesi · Açık" yazıları üst üste biniyor | [C] | Canlı |
| 4.3 | 360/390 px mobilde çevrimdışı banner'ı ("Şimdi Güncelle" yanında) 11–13 satıra sarıyor, ana sıcaklığı ekranın altına itiyor | [C] | Canlı |

### Yüksek

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 4.4 | 1280 ve 1440 px'de "Anlık Gözlem Telemetrisi > Rüzgar" kartında "B · Hamle 17 km/s" 74 px'e sıkışıp "B · Hamle 1…" olarak kırpılıyor | [C] | Canlı |

### Orta / Düşük

| # | Bulgu | Durum | Kanıt / Dosya |
|---|---|---|---|
| 4.5 | Arama placeholder'ı "81 il, 973 ilçe, plaka (38 Erc..." GPS ikonunun altında kesiliyor | [C] | Canlı, tüm çözünürlükler |
| 4.6 | Konum rozeti "TR-16 Yeniba... 155 m" alt rotalarda kırpılıyor | [C] | Canlı |
| 4.7 | 22-Nokta Kar Matrisi (600 px) mobilde 262–292 px alanda, yatay kaydırma ipucu yok; "T / T" kesiliyor | [C] | Canlı |
| 4.8 | Saatlik kar akışı grafiğinin X ekseninde "21:00" etiketi iki kez | [C] | Canlı |
| 4.9 | `/world` haritasında "11 dBZ" etiketi "İzmir" yazısının üstüne biniyor; "DOPPLER + RÜZGAR" rozeti kesiliyor | [C] | Canlı |
| 4.10 | `/dashboard` 4 sütunlu ızgarada 5 istasyon var; 2. satırda 3 boş sütun; "Yağış Brier" sütunu 8 modelde "–" | [C] | Canlı |
| 4.11 | Alt şimşek çubuğunda iki şimşek ikonu yan yana (SVG + emoji) | [C] | Canlı |
| 4.12 | "Paz 10 Oca" kartı satır atlayarak diğerlerinden yüksek duruyor | [C] | Canlı |
| 4.13 | Yatay taşma: 5 çözünürlükte `scrollWidth === clientWidth` (+0 px), kırık görsel 0 | [C] | Denetim olumlu bulgu; regresyon kontrolü için tutulur |

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| 4.1 Radar açma butonu "3-Halkalı Şimşek Radarını Aç" | Doğrulandı | `components/SnowAndLightningObservatory.tsx:3959` |
| 4.1 Tablo kırılmasının CSS nedeni | Doğrulanmadı | Canlı DOM ve tarayıcıda ölçülmeli |
| 4.2 /play dropdown şeffaf | Yanlış (bu bileşen) | `CitySearch.tsx:680` `bg-[#070c18]/98` (%98 opak). `PlayPageClient.tsx` CitySearch'ü import etmiyor; CitySearch `AppShell.tsx:738/806` ve `DashboardView.tsx:1968`'de. Üst üste binen yazıların kaynağı kodda belirlenemedi (canlı DOM gerekli) |
| 4.3 "Şimdi Güncelle" AppShell'de | Yanlış (konum) | Metin yalnızca `components/ForecastFreshnessBanner.tsx:242`'de |
| 4.10 boş değer işareti | Düzeltme | Kodda "—" (em dash, `DashboardView.tsx:2359-2362`), "–" değil; grid sınıfı belirlenemedi |
| 4.11 çift şimşek ikonu | Doğrulanmadı | Emoji ⚡ `SnowAndLightningObservatory.tsx:2985, 3924, 3945`, `TimeScrubber.tsx:813`; SVG+emoji yan yana öğe kodda bulunamadı |
| 4.12 "Paz 10 Oca" kartı | Doğrulanmadı | Kart hizası için canlı ekran gerekli |
| 4.3 Banner "Şimdi Güncelle" | Kısmen | Metin `components/ForecastFreshnessBanner.tsx:242`; kırılmanın CSS nedeni doğrulanmadı |
| 4.4 "· Hamle" rüzgar metni | Kısmen | `components/HeroSceneView.tsx:1444`; kırpma nedeni doğrulanmadı |
| 4.5 Arama placeholder'ı | Kısmen | Metin `components/CitySearch.tsx:10`; kesilme nedeni doğrulanmadı |
| 4.6–4.12 | Doğrulanmadı | Yalnızca canlı DOM/ekran görüntüsüyle doğrulanabilir |
| 4.9 "DOPPLER + RÜZGAR" rozeti | Metin var | `components/LiveRadarMap.tsx:4214`; kesilme doğrulanmadı |
| 4.10 "Brier" sütunu | Metin var | `components/DashboardView.tsx`; "–" nedeni doğrulanmadı |
| 4.13 Yatay taşma yok | Doğrulandı (canlı, 360 px) | Canlı sitede 360 px: `scrollWidth` 360 = `clientWidth` 360. Diğer genişlikler ölçülmedi |
| 4.3' Banner sıkışması | Doğrulanmadı | 360 px'de banner metni ölçülmedi |
| 4.7' Dokunma hedefi sayımı (360 px, canlı) | Ölçüldü | 69 etkileşimli öğeden 28'i 44×44 altında (ör. "Konumumu kullan" 24×24, "Favorilerden çıkar" 28×28, "Ortam sesini aç" 36×36, °C/°F 40×36). Denetimdeki 30 sayısı ile yakın, ölçüm yöntemi farklı |

## Uygulama adımları

### 4.1 Radar açılınca kırılma
1. Radar panelinin bileşenini bul: `components/SnowAndLightningObservatory.tsx` ve `components/AppShell.tsx` içinde "Şimşek Radarı" tetikleyicisi.
2. Tablo için `overflow-x-auto` sarmalayıcı ve hücrelerde `whitespace-nowrap`.
3. Sol/sağ boşluk: kök grid'in `grid-cols-*` değerini kontrol et; sağ boş alan genellikle kapalı bir panelin yer tutucusudur.
4. Masaüstü (`lg`) ve tablet (`md`) kırılım noktalarını 1280 ve 1440 px'de test et.

### 4.2 /play dropdown şeffaflığı (düzeltildi: önceki plan yanlıştı)
Kod kontrolü: `components/CitySearch.tsx:680` sonuç panelinin arka planı `bg-[#070c18]/98 … backdrop-blur-2xl` — %98 opak. Önceki plandaki "yarı saydam" varsayımı bu bileşen için doğru değil.
1. Canlıda `/play` şehir arama kutusunun hangi bileşeni açtığını tespit et (`PlayPageClient.tsx` ve bu dosyadaki arama kullanımları). Denetimdeki şeffaflık bu bileşenden değil, başka bir panelden gelmiş olabilir.
2. Gerçek bileşen bulunduktan sonra arka plan ve `z-index` düzeltmesi yapılır.
3. Bulunamazsa bu madde "doğrulanmadı" olarak kalır; tahminle değişiklik yapılmaz.

### 4.3 Mobil çevrimdışı banner
1. Banner bileşeni `components/ForecastFreshnessBanner.tsx` (metin satır 242'de; `AppShell.tsx` içinde "Şimdi Güncelle" YOK — önceki plan yanlıştı).
2. Dar ekranda `flex-col` ve butona `w-full` ver; metin `min-w-0 flex-1`.
3. 360 px ve 390 px ile test et; sıcaklık alanının görünür kalması şart.

### 4.4 Rüzgar kartı kırpması
1. "Anlık Gözlem Telemetrisi" rüzgar kartında hamle metni için `whitespace-nowrap` ve `min-w-[max-content]` yerine, kartın içeriği iki satıra bölünebilir olmalı.
2. Öneri: hamlenin ayrı satırda gösterilmesi (`B` ve `Hamle 17 km/s` ayrı satır).

### 4.5 ve 4.6 Placeholder ve konum rozeti
1. Arama girişinde placeholder kısaltması: uzunluğu 32 karakterle sınırla veya mobilde kısa metin kullan.
2. Konum rozetinde `truncate` + `title` özelliği; tam metin üzerine gelince görünsün.

### 4.7 22-nokta kar matrisi
1. Matris kapsayıcısına `overflow-x-auto` ve kaydırma ipucu (ok ikonu veya gölge).
2. Hücre içeriğinde `T / T` gibi sembolleri okunur metinle değiştir (06 ile uyumlu).

### 4.8 Grafik etiketi tekrarı
1. Saatlik kar grafiğinde eksen etiket üretimi: tekrarlanan `21:00` noktası için etiket aralığı (`tickCount`) ve dedupe kontrolü.
2. Kaynak: muhtemelen `components/HourlyForecastStrip.tsx` veya kar grafik bileşeni.

### 4.9 /world haritası
1. "11 dBZ" etiketini `İzmir` konumundan uzaklaştır (label offset).
2. "DOPPLER + RÜZGAR" rozeti için `flex-wrap` veya kısa metin varyantı.

### 4.10 /dashboard ızgara
1. İstasyon sayısına göre `grid-cols` dinamik değil; `auto-fit` veya `minmax(220px, 1fr)` kullan.
2. "Yağış Brier" boş sütunu: veri yoksa sütunu gizle; veya "Veri yok" metni yerine sütun başlığını kaldır.
3. Veri kaynağı (Brier skoru) için 09 ile ilişki kontrol edilmeli.

### 4.11 Çift şimşek ikonu
1. Alt çubukta hem SVG hem emoji varsa birini kaldır. Öneri: SVG (tutarlılık).

### 4.12 Kart hizası
1. "Paz 10 Oca" kartında ekstra satır: kart yüksekliği `h-full` ve içerik hizası `flex flex-col`.

## Kabul kriterleri

- [ ] 1280, 1440 px: radar açılınca tablo kırılmıyor, sağ boşluk yok (ekran görüntüsü).
- [ ] `/play` dropdown opak, metinler okunur (ekran görüntüsü).
- [ ] 360 ve 390 px: banner en fazla 2 satır; sıcaklık görünür.
- [ ] Rüzgar kartında "Hamle" tam okunuyor.
- [ ] Placeholder ve konum rozeti kesilmiyor veya tooltip ile tam metin var.
- [ ] Kar matrisi mobilde kaydırılabilir ve ipucu var.
- [ ] "21:00" tekrarı yok.
- [ ] `/world` "11 dBZ" ve "İzmir" çakışmıyor.
- [ ] `/dashboard` boş sütun yok.
- [ ] Çift şimşek ikonu yok.
- [ ] 5 çözünürlükte `scrollWidth === clientWidth` korunuyor (regresyon yok).
- [ ] Bursa kilidi ve kapılar geçiyor.

## Riskler

- `AppShell.tsx` büyük bir dosya ve birçok bileşenin üst kabuğu; değişiklik geniş alana yayılabilir. Küçük adımlarla, her adımda ekran görüntüsüyle ilerlenmeli.
- Radar tablosunda sayısal veri (T/TW, Duyarlılık) korunmalı; kırpma veri kaybına yol açmamalı.

## Doğrulama

- Her çözünürlük için ekran görüntüsü: 360, 390, 768, 1024, 1280, 1440 px.
- Canlı tarayıcı ile karşılaştırma ve `scrollWidth` ölçümü.

## Bağlantılar

- 06 (kaydırma ipucu erişilebilirliği), 07 (dokunma hedefleri), 11 (etiket metinleri), 09 (dashboard veri kaynağı).
