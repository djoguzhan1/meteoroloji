"use client";

export default function ErrorPage({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  console.error(error);
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-semibold text-ink-primary">Bir sorun oluştu</h1>
      <p className="max-w-md text-sm text-ink-secondary">
        Sayfa yüklenirken beklenmeyen bir hata oluştu.
      </p>
      <button
        type="button"
        onClick={() => reset()}
        className="rounded-xl border border-white/15 bg-white/[0.08] px-4 py-2 text-sm text-ink-primary hover:bg-white/[0.14]"
      >
        Yeniden dene
      </button>
    </main>
  );
}
