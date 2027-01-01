import { ImageResponse } from "next/og";

export const alt = "ATMOS — Hibrit Meteoroloji, Bursa ve Türkiye";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 80,
          background: "#050912",
          color: "#f3f6fb",
          fontFamily: "sans-serif"
        }}
      >
        <div style={{ fontSize: 28, color: "#38bdf8", letterSpacing: 4 }}>ATMOS</div>
        <div style={{ fontSize: 72, fontWeight: 700, marginTop: 16 }}>Hibrit Meteoroloji</div>
        <div style={{ fontSize: 32, color: "#a7b4c8", marginTop: 16 }}>
          MGM istasyonları, çoklu model tahmini ve radar — Bursa ve Türkiye
        </div>
      </div>
    ),
    size
  );
}
