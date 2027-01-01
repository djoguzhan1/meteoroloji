"use client";

import { useState } from "react";

// Shown when the URL carried lat/lon that are invalid; the app then opens the default
// location (Bursa) instead of geocoding the city name.
export default function CoordinateWarning() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-0 z-[70] flex items-center justify-center gap-3 border-b border-amber-400/30 bg-[#1a1405]/95 px-4 py-2 text-xs text-amber-200"
    >
      <span>Bağlantıdaki konum bilgisi geçersiz; varsayılan konum gösteriliyor.</span>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="rounded-md border border-amber-300/40 px-2 py-0.5 hover:bg-amber-300/10"
      >
        Kapat
      </button>
    </div>
  );
}
