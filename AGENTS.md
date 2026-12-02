# ATMOS v5 — Proje Kuralları & Kalıcı Denetim Protokolü

## Zorunlu İş Sonu İzinli A'dan Z'ye Denetim & Düzeltme Döngüsü (Kalıcı Kurucu Kuralı)

Her iş, paket, faz veya geliştirme adımı tamamlandığında — hiçbir istisna olmadan — aşağıdaki kapalı döngüyü uygula:

1. **İzin İste:** Bir iş/paket tamamlandığında yeni işe geçmeden önce kullanıcıdan açıkça denetim izni iste (*"Bu işi tamamladım; planda istenen her maddenin A'dan Z'ye kesin gerçekleştiğini doğrulamak için bağımsız denetim yapmama izin veriyor musun?"*).
2. **A'dan Z'ye Sıfır-Varsayım Denetimi Yap:** Kullanıcı izin verdiğinde plandaki **her tekil maddeyi** gerçek kod, dosya satırları, canlı sistem durumu, güvenlik/politika sınırları, uç durumlar ve doğrulama komut çıktılarıyla madde madde kontrol et (`TAM` / `EKSİK` / `HATALI` kanıt tablosuyla raporla). Beyana, işçinin kendi raporuna veya hafızaya asla güvenme.
3. **Eksik veya Hata Varsa Düzeltme Planı + Düzeltme:** En ufak bir eksik, yarım kalan nokta veya hata yakalanırsa işi "tamamlandı" sayma; önce net bir **düzeltme planı** çıkar, düzeltmeleri uygula ve tüm doğrulama kapılarını yeniden çalıştır.
4. **Döngüyü Tekrarla:** Her düzeltme turundan sonra **Adım 1'e dön** — kullanıcıdan tekrar denetim izni iste ve yeniden A'dan Z'ye denetle.
5. **Kapanış Şartı:** Yalnızca A'dan Z'ye denetimde **%100 eksiksiz (`0` açık madde · `0` hata · `0` atlanan şart)** gerçek kanıtla doğrulandığında o iş/paket **KAPANDI** sayılır ve sıradaki işe geçilir.

## ATMOS v5 Değişmez Mühendislik Kırmızı Çizgileri

1. **11 SHA-256 Kilitli Bursa Dosyası (`lib/provinces/bursa-vault-guard.ts`):** Tek bayt değiştirilemez; her değişiklik sonrası `node scripts/verify-bursa-immutability.mjs` çıktısı `[SHA256-OK]` olmalıdır.
2. **`RED-05` İstemci Yalıtımı:** `components/**` ve `context/**` dosyaları sunucu modüllerini (`cloud-kv`, `synoptic-cube`, `open-meteo-client`, `prewarm-engine`, `province-stencil`, `snapshot-store`, `state-ledger`, `specs/`, `emos-weights`, `catalog-1102`, `mgm-national-live`, `registry`) asla import edemez.
3. **81 İl / 973 İlçe İzolasyonu:** Çapraz il, ilçe veya `|Δelev| > 65 m` rakım sızıntısı kesinlikle yasaktır.
4. **Zorunlu Doğrulama Kapıları:**
   - `node scripts/verify-bursa-immutability.mjs`
   - `npx tsc --noEmit`
   - `npx vitest run --config vitest.config.mts`
   - `npm run build`
