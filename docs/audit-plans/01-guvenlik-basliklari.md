# Paket 01 — HTTP güvenlik başlıkları ve çerez güvenliği

**Öncelik:** P0 · **Bölüm:** Denetim 10 (Güvenlik) · **Durum:** Plan

## Bulgular

| # | Bulgu | Durum | Kanıt |
|---|---|---|---|
| 1.1 | Content-Security-Policy yok | [C] | Canlı başlıklar |
| 1.2 | X-Frame-Options yok | [C] | Canlı başlıklar |
| 1.3 | X-Content-Type-Options yok | [C] | Canlı başlıklar |
| 1.4 | Referrer-Policy yok (URL'deki lat/lon sızıntısı) | [C] | Canlı başlıklar |
| 1.5 | Permissions-Policy yok | [C] | Canlı başlıklar |
| 1.6 | `X-Powered-By: Next.js` açık | [C] | Canlı başlıklar |
| 1.7 | `atmos_loc` çerezinde `Secure` yok | [K] | `lib/location-url.ts:486` — `document.cookie = ...; path=/; max-age=...; SameSite=Lax` (Secure yok) |

**Kod durumu:** `next.config.mjs` içinde `headers()` ve `poweredByHeader` tanımı yok. `proxy.ts` yalnızca `x-atmos-*` istek başlıklarını yazıyor, yanıt başlığı eklemiyor.

**Not:** Denetimde HSTS (`max-age=63072000; includeSubDomains; preload`) ve HTTP→HTTPS 308 aktif olarak doğrulandı. Bunlara dokunulmayacak.

## Hedef

- Tüm yanıtlarda temel güvenlik başlıkları.
- `X-Powered-By` kaldırılmış.
- `atmos_loc` çerezi HTTPS'te `Secure` ile yazılıyor.
- CSP uygulama kırmadan devreye alınmış.

## Kod doğrulama sonucu

| Madde | Sonuç | Kanıt |
|---|---|---|
| Güvenlik başlıkları `next.config.mjs` içinde yok | Doğrulandı | `headers()` ve `poweredByHeader` tanımı yok |
| `proxy.ts` yanıt başlığı eklemiyor | Doğrulandı | Yalnızca `x-atmos-*` istek başlıklarını yazıyor |
| `atmos_loc` çerezinde `Secure` yok | Doğrulandı | `lib/location-url.ts:486`: `path=/; max-age=…; SameSite=Lax` |
| Yerel üretim sunucusunda başlıklar | Doğrulandı | `curl -sI http://localhost:3006/`: yalnızca `X-Powered-By: Next.js` var; CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy yok |
| Canlı başlık değerleri | Doğrulandı (canlı curl, tek ölçüm) | `curl -sI https://atmos-meteoroloji.vercel.app/`: `Strict-Transport-Security` ve `X-Powered-By: Next.js` var; CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy yok. `X-Vercel-Cache: MISS` |
| CSP `'unsafe-eval'` gereksinimi | Doğrulanmadı | Three.js/Turbopack üretim davranışı Report-Only ile test edilmeli |

## Uygulama adımları

1. **Başlangıç durumu:** `next.config.mjs` dosyasının WIP değişikliği var mı kontrol et (`git diff next.config.mjs`). Varsa kullanıcıya sor.
2. **`next.config.mjs`:**
   - `poweredByHeader: false` ekle.
   - `async headers()` ile tüm yollar (`source: "/:path*"`) için:
     - `X-Frame-Options: DENY`
     - `X-Content-Type-Options: nosniff`
     - `Referrer-Policy: strict-origin-when-cross-origin`
     - `Permissions-Policy: camera=(), microphone=(), geolocation=(self)`
3. **CSP:**
   - Önce `Content-Security-Policy-Report-Only` ile başla. Direktifler: `default-src 'self'`, `img-src 'self' data: blob: https:` (harita tile'ları için), `connect-src 'self'` + kullanılan harici tile/radar host'ları, `worker-src 'self' blob:`, `style-src 'self' 'unsafe-inline'` (Tailwind/Next gereği).
   - Script kaynakları: Next.js inline RSC betikleri için `'unsafe-inline'` ya da nonce gerekir. Nonce yaklaşımı `proxy.ts` içinde üretilip `headers` ile aktarılmalı. Bu, 02 ve 12 ile birlikte düşünülmeli.
   - Three.js ve Turbopack `eval` kullanıyorsa `'unsafe-eval'` gerekebilir; bunun canlıda test edilmesi gerekir.
   - Rapor ihlalleri `/` ve `/play` rotalarında konsolda incelenir; ihlal kalmayınca `Report-Only` → `Content-Security-Policy` geçişi yapılır.
4. **Çerez (`lib/location-url.ts:486`):**
   - Yazma satırına `const secure = typeof window !== "undefined" && window.location.protocol === "https:" ? "; Secure" : "";` eklenip `document.cookie` sonuna eklenmeli.
   - Okuma tarafında (`lib/location-url.ts:300`) değişiklik gerekmez.
5. **Kapsam dışı:** `proxy.ts` matcher'ı `api` ve `_next/static` yollarını dışlıyor; başlıklar `headers()` ile tüm yollara uygulanır, proxy'e eklenmez.

## Kabul kriterleri

- [ ] `curl -I https://<preview>/` yanıtında 4 güvenlik başlığı ve `X-Powered-By` yok.
- [ ] `/`, `/world`, `/dashboard`, `/lab`, `/play` rotalarında CSP ihlali yok (Report-Only döneminde).
- [ ] HTTPS ortamında `atmos_loc` çerezi `Secure` ile yazılıyor (tarayıcı geliştirici araçlarında doğrula).
- [ ] HTTP'de çerez yazımı bozulmuyor (localhost testi).
- [ ] Bursa kilidi: `node scripts/verify-bursa-immutability.mjs` → `[SHA256-OK]`.
- [ ] `npm run build` ve `npx vitest run --config vitest.config.mts` geçiyor.

## Riskler

- CSP fazla sıkı olursa harita, radar veya 3D sahne sessizce kırılabilir. Bu yüzden Report-Only ile başlanır.
- `frame-ancestors` yerine `X-Frame-Options` kullanılıyor; iframe ile gömme kullanılmıyorsa sorun yok, kullanılıyorsa sor.

## Doğrulama komutları

```powershell
curl.exe -I https://atmos-meteoroloji.vercel.app/
npm run build
npx vitest run --config vitest.config.mts
node scripts/verify-bursa-immutability.mjs
```

## Bağlantılar

- Bağımlılık: 02 (nonce/CSP ortak kullanım), 13 (Referrer-Policy tekrar değil, burada uygulanır).
