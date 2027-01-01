import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="font-mono text-sm text-slate-300">404</p>
      <h1 className="text-2xl font-semibold text-ink-primary">Sayfa bulunamadı</h1>
      <p className="max-w-md text-sm text-ink-secondary">
        Aradığınız adres mevcut değil ya da taşınmış olabilir.
      </p>
      <Link
        href="/"
        className="rounded-xl border border-white/15 bg-white/[0.08] px-4 py-2 text-sm text-ink-primary hover:bg-white/[0.14]"
      >
        Ana sayfaya dön
      </Link>
    </main>
  );
}
