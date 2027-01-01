"use client";

import { useEffect } from "react";

// Registers /sw.js in production builds only (dev server hot reload would fight the cache).
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // registration can fail in private modes; the app works without it
    });
  }, []);
  return null;
}
