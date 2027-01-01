"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, type ComponentProps } from "react";

// The storm sky is a three.js scene (~680 KB). It is mounted only after the browser is idle
// so first paint and input handling are not competing with the WebGL bundle.
const StormScene = dynamic(() => import("./StormScene"), {
  ssr: false,
  loading: () => <div className="fixed inset-0 z-0 bg-obsidian-950" />
});

type Props = ComponentProps<typeof StormScene>;

export default function DeferredStormScene(props: Props) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => setReady(true), { timeout: 2500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(() => setReady(true), 1500);
    return () => window.clearTimeout(t);
  }, []);

  if (!ready) return <div className="fixed inset-0 z-0 bg-obsidian-950" />;
  return <StormScene {...props} />;
}
