"use client";

export default function GlobalError({
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="tr">
      <body style={{ background: "#050912", color: "#f3f6fb", fontFamily: "sans-serif" }}>
        <main style={{ minHeight: "60vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, padding: 24, textAlign: "center" }}>
          <h1 style={{ fontSize: 24 }}>Bir sorun oluştu</h1>
          <p style={{ maxWidth: 420, fontSize: 14, color: "#a7b4c8" }}>Uygulama beklenmeyen bir hatayla karşılaştı.</p>
          <button type="button" onClick={() => reset()} style={{ padding: "8px 16px", borderRadius: 12, border: "1px solid #ffffff26", background: "#ffffff14", color: "#f3f6fb" }}>
            Yeniden dene
          </button>
        </main>
      </body>
    </html>
  );
}
