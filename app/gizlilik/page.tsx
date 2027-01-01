import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Gizlilik ve konum verisi | ATMOS",
  description: "ATMOS hangi konum verisini saklar, ne kadar süreyle ve nasıl silersiniz."
};

export default function GizlilikPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-10 text-sm leading-7 text-ink-secondary sm:px-6">
      <h1 className="text-2xl font-semibold text-ink-primary">Gizlilik ve konum verisi</h1>
      <section className="space-y-2">
        <h2 className="text-lg font-medium text-ink-primary">Ne saklanır?</h2>
        <p>
          Seçtiğiniz konum, tarayıcınızda <code>atmos_loc</code> çerezi ve yerel depolama
          olarak tutulur. Koordinatlar yaklaşık 11 metre hassasiyetle (dört ondalık) kaydedilir.
        </p>
        <p>
          &quot;Konumumu kullan&quot; seçeneğinde tarayıcının verdiği koordinatlar hava durumu
          sorgusu için kullanılır ve seçtiğiniz konumla birlikte yukarıdaki şekilde kaydedilir.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-medium text-ink-primary">Saklama süresi</h2>
        <p>Konum çerezi bir yıl boyunca geçerlidir; tarayıcı ayarlarınızdan veya aşağıdaki yoldan silebilirsiniz.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg font-medium text-ink-primary">Nasıl silinir?</h2>
        <p>Tarayıcınızın site verilerini temizleyerek <code>atmos_loc</code> çerezini ve yerel depolamayı silebilirsiniz.</p>
      </section>
    </main>
  );
}
